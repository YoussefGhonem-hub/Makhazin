using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

/// <summary>
/// Sales and returns of a sync (ADR 0015 §3–§4). A sale posts through P12's <see cref="IPosSales"/> with the device's number, the till's prices
/// and rule discounts as sent, the tenders less the change, never refused for stock when made offline, deferred to the shift summary when the
/// ledger is summarized per shift; POS keeps its receipt (lines, tenders, taxes, flags) and the items it took below zero. A return names its
/// sale's receipt and lines, posts its stock back and its credit note with the refund at once (the cashier's permission or a supervisor).
/// </summary>
public sealed class SaleProcessor(
    PosDbContext db,
    IPosSales sales,
    IPartnerDirectory partners,
    IRoleLimits limits,
    IUserPermissions permissions,
    OverrideVerifier overrides,
    IStockQueries stock,
    ITreasuryAccounts treasury,
    ShiftService shifts,
    EReceiptProcessor eReceipts,
    TimeProvider time)
{
    public const int MaxLines = 500;

    private sealed record Tender(TenderItem Item, TerminalPaymentMethod Method, TreasuryAccountKind AccountKind);

    public async Task<SyncItemResult> SaleAsync(ItemContext x, SaleItem s, CancellationToken ct)
    {
        var shift = await shifts.LockAsync(x, s.ShiftId, ct);
        var closed = shift.Status == PosShiftStatus.Closed;
        if (closed)
        {
            x.Flags.Add(PosFlags.AfterShiftClose);
        }

        if (!DeviceNumbering.Belongs(s.Number?.Trim(), x.Device.Code, PosNumberKind.Receipt, out var sequence))
        {
            throw ApiException.BadRequest(PosErrorCodes.NumberInvalid, details: new { number = s.Number, prefix = x.Device.Code });
        }

        if (s.Lines is not { Count: > 0 and <= MaxLines } || s.Tenders is null || s.Total < 0 || s.DocumentDiscountPercent is < 0 or > 100 || s.VoidedLines < 0
            || s.Lines.Any(l => l.Quantity <= 0 || l.UnitPrice < 0 || l.DiscountPercent is < 0 or > 100 || l.RuleDiscountPercent is < 0 or > 100 || l.RuleDiscountAmount < 0))
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { kind = "sale" });
        }

        string? number = s.Number!.Trim();
        string? deviceNumber = null;
        if (await db.Receipts.AnyAsync(r => r.Kind == PosReceiptKind.Sale && r.Number == number, ct))
        {
            // The device's number is already a receipt's (a till that lost its counter): the sale keeps its money and goods, the server numbers it.
            x.Flags.Add(PosFlags.NumberReassigned);
            deviceNumber = number;
            number = null;
        }

        var tenders = await TendersAsync(x, s.Tenders, ct);
        var customerId = await CustomerAsync(s.CustomerId, s.CustomerMobile, ct);

        // The cashier's discount limit (SPEC §4.1 "الخصم بإذن المشرف"): the largest manual discount of a line with the receipt's.
        var manual = s.Lines.Where(l => !l.IsFree).Select(l => SalesLineMath.ManualPercent(l.DiscountPercent, s.DocumentDiscountPercent)).DefaultIfEmpty(0).Max();
        var check = OverrideCheck.None;
        string? overrideKind = null;
        if (manual > 0 && !await DiscountAllowedAsync(shift.CashierId, manual, ct))
        {
            overrideKind = "discount";
            x.Flags.Add(PosFlags.DiscountAboveLimit);
            check = await overrides.CheckAsync(s.Override?.SupervisorId, s.Override?.Pin, x.Terminal.BranchId, null, l => l.AllowsDiscount(manual),
                Permissions.Sensitive.DiscountAboveLimit, countFailure: !x.Offline, ct);
            Approve(x, check, PosErrorCodes.DiscountAboveLimit, new { discount = manual });
        }

        var settle = PosTender.Settle(s.Total, tenders.Select(t => new TenderInput(t.Method.Key, t.Method.Kind, t.Item.Amount)).ToList(), requireFull: customerId is null);
        if (!settle.IsValid)
        {
            throw x.Offline
                ? ApiException.BadRequest(PosErrorCodes.Malformed, details: new { tenders = settle.Reason })
                : ApiException.Conflict(PosErrorCodes.TenderInvalid, details: new { reason = settle.Reason, due = s.Total, tendered = settle.Tendered });
        }

        var payments = settle.Lines.Select((line, i) => (Line: line, Tender: tenders[i])).Where(p => p.Line.Applied > 0)
            .Select(p => new PosPayment(p.Tender.Method.TreasuryAccountId, p.Line.Applied, PosMethods.For(p.Tender.Method.Kind, p.Tender.AccountKind), p.Tender.Item.Reference))
            .ToList();
        var deferred = shift.GlMode == PosGlMode.PerShift && !closed;
        var result = await sales.PostSaleAsync(new PosSaleRequest(x.Item.ClientId, x.Terminal.BranchId, x.Terminal.WarehouseId, s.Date,
            s.Lines.Select(l => new PosSaleLine(l.ItemId, l.Quantity, l.UnitPrice, l.UnitId, l.DiscountPercent is > 0 ? l.DiscountPercent : null, l.BatchNumber,
                l.SerialNumbers, null, l.Description, l.RuleDiscountPercent, l.RuleDiscountAmount, l.DiscountRuleIds, l.IsFree)).ToList(),
            payments, customerId, PosText.Trim(s.BuyerName, 200), PosText.Trim(s.BuyerTaxNumber, 30), s.PricesIncludeTax,
            s.DocumentDiscountPercent is > 0 ? s.DocumentDiscountPercent : null, ClientReference: deviceNumber ?? number, DeviceId: x.Device.Code,
            IssuedAt: x.Item.CreatedAt, Notes: PosText.Trim(s.Notes, 2000), Number: number, PosShiftId: shift.Id, DeferJournal: deferred, AllowNegativeStock: x.Offline,
            AdjustToPayable: true), ct);
        if (result.AlreadyPosted || result.Detail is not { } detail)
        {
            // Sales already has a document with this id that POS never recorded: the id is someone else's.
            throw ApiException.Conflict(PosErrorCodes.ClientIdConflict, details: new { document = result.Number });
        }

        if (detail.PaymentAdjustment != 0)
        {
            x.Flags.Add(PosFlags.TotalAdjusted);
        }

        var receipt = new Receipt
        {
            Id = x.Item.ClientId, Kind = PosReceiptKind.Sale, Number = result.Number, DeviceNumber = deviceNumber, ShiftId = shift.Id, DeviceId = x.Device.Id,
            TerminalId = x.Terminal.Id, CompanyId = x.Terminal.CompanyId, BranchId = x.Terminal.BranchId, WarehouseId = x.Terminal.WarehouseId, CashierId = shift.CashierId,
            CustomerId = customerId, CustomerMobile = PosText.Trim(s.CustomerMobile, 30), BuyerName = PosText.Trim(s.BuyerName, 200),
            BuyerTaxNumber = PosText.Trim(s.BuyerTaxNumber, 30), Date = s.Date, MadeAt = x.Item.CreatedAt, Offline = x.Offline, CurrencyCode = detail.CurrencyCode,
            Gross = detail.GrossTotal, Discount = detail.DiscountTotal, DocumentDiscountPercent = s.DocumentDiscountPercent is > 0 ? s.DocumentDiscountPercent : null,
            Net = detail.NetTotal, Tax = detail.TaxTotal, Total = detail.Total, Tendered = settle.Tendered, Change = settle.Change, Paid = result.Paid,
            DeviceTotal = detail.PaymentAdjustment != 0 ? s.Total : null, JournalDeferred = detail.JournalDeferred, EInvoiceStatus = result.EInvoiceStatus,
            OverrideBy = check.SupervisorId, OverrideKind = overrideKind, OverrideVerified = check.Valid, VoidedLines = s.VoidedLines, VoidedAmount = s.VoidedAmount,
        };
        for (var i = 0; i < s.Lines.Count; i++)
        {
            var input = s.Lines[i];
            var posted = detail.Lines.FirstOrDefault(l => l.LineNo == i + 1) ?? throw ApiException.Conflict(PosErrorCodes.SyncFailed, details: new { line = i + 1 });
            var manualPercent = input.IsFree ? 0 : SalesLineMath.ManualPercent(input.DiscountPercent, s.DocumentDiscountPercent);
            var priceChanged = !input.IsFree && posted.ListPrice is { } list && list != input.UnitPrice;
            if (priceChanged)
            {
                x.Flags.Add(PosFlags.PriceChanged);
            }

            receipt.Lines.Add(new ReceiptLine
            {
                ReceiptId = receipt.Id, LineNo = i + 1, SalesLineId = posted.LineId, ItemId = input.ItemId, UnitId = posted.UnitId, Quantity = posted.Quantity,
                BaseQuantity = posted.BaseQuantity, UnitPrice = input.UnitPrice, ListPrice = posted.ListPrice, RuleDiscountPercent = input.RuleDiscountPercent,
                RuleDiscountAmount = input.RuleDiscountAmount, ManualDiscountPercent = input.DiscountPercent is > 0 ? input.DiscountPercent : null,
                DiscountAmount = posted.DiscountAmount, Net = posted.NetAmount, Tax = posted.TaxAmount, Total = posted.LineTotal, IsFree = input.IsFree,
                Barcode = PosText.Trim(input.Barcode, 100), ScaleWeight = input.ScaleWeight, PriceChanged = priceChanged,
            });
            receipt.ManualDiscount += PosText.Round(posted.Quantity * SalesLineMath.AfterRules(input.UnitPrice, input.RuleDiscountPercent, input.RuleDiscountAmount)
                                                    * manualPercent / 100m);
        }

        var postedPayments = detail.Payments ?? payments;
        var applied = settle.Lines.Select((line, i) => (Line: line, Tender: tenders[i])).ToList();
        for (var i = 0; i < applied.Count; i++)
        {
            var (line, tender) = applied[i];
            receipt.Payments.Add(new ReceiptPayment
            {
                ReceiptId = receipt.Id, LineNo = i + 1, MethodKey = tender.Method.Key, Kind = tender.Method.Kind, TreasuryAccountId = tender.Method.TreasuryAccountId,
                Tendered = line.Tendered, Amount = line.Applied, Reference = PosText.Trim(tender.Item.Reference, 100),
            });
        }

        if (detail.PaymentAdjustment != 0)
        {
            // The server's payable decided: the tenders as posted (the cash took the difference).
            Reconcile(receipt.Payments, postedPayments);
        }

        AddTaxes(receipt, detail.Taxes);
        receipt.Flags = PosText.Flags(x.Flags);
        db.Receipts.Add(receipt);

        // D11: the device's ETA e-receipt, checked against what was just posted (refused online, flagged offline) and stored as sent.
        var eReceipt = await eReceipts.RecordAsync(x, receipt, s.EReceipt, detail.TaxResult, sequence, null, ct);
        if (eReceipt is not null)
        {
            receipt.EInvoiceStatus = EInvoiceStatus.Pending;
        }

        var negative = await NegativeStockAsync(x, receipt, shift, ct);
        await DeviceCounters.ReceiptAsync(db, x.Device.Id, sequence, ct);
        receipt.Flags = PosText.Flags(x.Flags);
        await db.SaveChangesAsync(ct);
        return PosItemProcessor.Accepted(x, new SaleResultData(receipt.Id, receipt.Number, receipt.Total, receipt.Tax, receipt.Paid, receipt.Tendered, receipt.Change,
            detail.PaymentAdjustment, receipt.JournalDeferred, receipt.EInvoiceStatus, negative, eReceipt is null ? null : EReceiptProcessor.Result(eReceipt)));
    }

    public async Task<SyncItemResult> ReturnAsync(ItemContext x, ReturnItem r, CancellationToken ct)
    {
        var shift = await shifts.LockAsync(x, r.ShiftId, ct);
        var closed = shift.Status == PosShiftStatus.Closed;
        if (closed)
        {
            x.Flags.Add(PosFlags.AfterShiftClose);
        }

        if (!DeviceNumbering.Belongs(r.Number?.Trim(), x.Device.Code, PosNumberKind.Receipt, out var sequence))
        {
            throw ApiException.BadRequest(PosErrorCodes.NumberInvalid, details: new { number = r.Number, prefix = x.Device.Code });
        }

        if (r.Lines is not { Count: > 0 and <= MaxLines } || r.Lines.Any(l => l.Quantity <= 0) || r.Refunds is null || r.Refunds.Any(t => t.Amount <= 0) || r.Total < 0)
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { kind = "return" });
        }

        string? number = r.Number!.Trim();
        string? deviceNumber = null;
        if (await db.Receipts.AnyAsync(x2 => x2.Kind == PosReceiptKind.Return && x2.Number == number, ct))
        {
            x.Flags.Add(PosFlags.NumberReassigned);
            deviceNumber = number;
            number = null;
        }

        var original = await db.Receipts.Include(o => o.Lines)
                           .FirstOrDefaultAsync(o => o.Id == r.OriginalReceiptId && o.Kind == PosReceiptKind.Sale && o.CompanyId == x.Terminal.CompanyId, ct)
                       ?? throw (x.Offline
                           // A return of a sale the till made offline and has not synced (or that failed): kept and sent again after it (D11).
                           ? ApiException.Conflict(PosErrorCodes.OriginalNotSynced, details: new { receiptId = r.OriginalReceiptId })
                           : ApiException.BadRequest(PosErrorCodes.ReceiptNotFound, details: new { receiptId = r.OriginalReceiptId }));
        var lines = r.Lines.Select((l, i) => (Input: l, Line: original.Lines.FirstOrDefault(o => o.LineNo == l.LineNo)
                                                           ?? throw ApiException.BadRequest(PosErrorCodes.LineNotFound, details: new { line = i, l.LineNo }))).ToList();
        if (original.CustomerId is null && r.Refunds.Count == 0)
        {
            throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { refunds = "required" });
        }

        // Returns need the permission, or the supervisor's (SPEC §4.1 "المرتجع بإذن المشرف").
        var returnKey = Permissions.Key(PosModule.Returns, PermissionAction.Create);
        var check = OverrideCheck.None;
        string? overrideKind = null;
        if (!await permissions.HasAsync(shift.CashierId, returnKey, ct))
        {
            overrideKind = "return";
            x.Flags.Add(PosFlags.ReturnWithoutPermission);
            check = await overrides.CheckAsync(r.Override?.SupervisorId, r.Override?.Pin, x.Terminal.BranchId, returnKey, null, null, countFailure: !x.Offline, ct);
            Approve(x, check, PosErrorCodes.ReturnNotAllowed, new { permission = returnKey });
        }

        var tenders = await TendersAsync(x, r.Refunds, ct);
        var refunds = tenders.Select(t => new PosPayment(t.Method.TreasuryAccountId, t.Item.Amount, PosMethods.For(t.Method.Kind, t.AccountKind), t.Item.Reference)).ToList();
        var result = await sales.PostReturnAsync(new PosReturnRequest(x.Item.ClientId, original.Id, r.Date,
            lines.Select(l => new PosReturnLine(l.Line.SalesLineId, l.Input.Quantity, l.Input.BatchNumber, l.Input.SerialNumbers)).ToList(), PosText.Trim(r.Reason, 500),
            refunds, number, shift.Id, x.Terminal.WarehouseId, PostCreditNote: true, DeferJournal: shift.GlMode == PosGlMode.PerShift && !closed,
            IssuedAt: x.Item.CreatedAt), ct);
        if (result.AlreadyPosted)
        {
            throw ApiException.Conflict(PosErrorCodes.ClientIdConflict, details: new { document = result.Number });
        }

        if (result.RefundAdjustment != 0)
        {
            x.Flags.Add(PosFlags.TotalAdjusted);
        }

        var receipt = new Receipt
        {
            Id = x.Item.ClientId, Kind = PosReceiptKind.Return, Number = result.Number, DeviceNumber = deviceNumber, ShiftId = shift.Id, DeviceId = x.Device.Id,
            TerminalId = x.Terminal.Id, CompanyId = x.Terminal.CompanyId, BranchId = x.Terminal.BranchId, WarehouseId = x.Terminal.WarehouseId, CashierId = shift.CashierId,
            CustomerId = original.CustomerId, CustomerMobile = original.CustomerMobile, BuyerName = original.BuyerName, BuyerTaxNumber = original.BuyerTaxNumber,
            OriginalReceiptId = original.Id, CreditNoteId = result.CreditNoteId, CreditNoteNumber = result.CreditNoteNumber, Date = r.Date, MadeAt = x.Item.CreatedAt,
            Offline = x.Offline, CurrencyCode = original.CurrencyCode, Gross = result.NetTotal, Net = result.NetTotal, Tax = result.TaxTotal, Total = result.Total,
            Tendered = r.Refunds.Sum(t => t.Amount), Paid = result.Refunded, DeviceTotal = result.RefundAdjustment != 0 ? r.Total : null,
            JournalDeferred = result.JournalDeferred, EInvoiceStatus = result.EInvoiceStatus, OverrideBy = check.SupervisorId, OverrideKind = overrideKind,
            OverrideVerified = check.Valid, Reason = PosText.Trim(r.Reason, 500),
        };
        var credited = result.Lines ?? [];
        var lineNo = 0;
        foreach (var (input, line) in lines)
        {
            var credit = credited.FirstOrDefault(c => c.InvoiceLineId == line.SalesLineId);
            receipt.Lines.Add(new ReceiptLine
            {
                ReceiptId = receipt.Id, LineNo = ++lineNo, SalesLineId = line.SalesLineId, OriginalLineId = line.Id, ItemId = line.ItemId, UnitId = line.UnitId,
                Quantity = input.Quantity, BaseQuantity = credit?.BaseQuantity ?? line.BaseQuantity * input.Quantity / line.Quantity, UnitPrice = line.UnitPrice,
                ListPrice = line.ListPrice, Net = credit?.NetAmount ?? 0, Tax = credit?.TaxAmount ?? 0, Total = credit?.LineTotal ?? 0, IsFree = line.IsFree,
            });
        }

        for (var i = 0; i < tenders.Count; i++)
        {
            receipt.Payments.Add(new ReceiptPayment
            {
                ReceiptId = receipt.Id, LineNo = i + 1, MethodKey = tenders[i].Method.Key, Kind = tenders[i].Method.Kind, TreasuryAccountId = tenders[i].Method.TreasuryAccountId,
                Tendered = tenders[i].Item.Amount, Amount = tenders[i].Item.Amount, Reference = PosText.Trim(tenders[i].Item.Reference, 100),
            });
        }

        if (result.RefundAdjustment != 0 && result.Refunds is { } posted)
        {
            Reconcile(receipt.Payments, posted);
        }

        AddTaxes(receipt, result.Taxes ?? []);
        receipt.Flags = PosText.Flags(x.Flags);
        db.Receipts.Add(receipt);

        // D11: the return receipt (same chain as the sales; its referenceUUID is the sale's UUID).
        var eReceipt = await eReceipts.RecordAsync(x, receipt, r.EReceipt, result.TaxResult, sequence, original, ct);
        if (eReceipt is not null)
        {
            receipt.EInvoiceStatus = EInvoiceStatus.Pending;
        }

        await DeviceCounters.ReceiptAsync(db, x.Device.Id, sequence, ct);
        receipt.Flags = PosText.Flags(x.Flags);
        await db.SaveChangesAsync(ct);
        return PosItemProcessor.Accepted(x, new ReturnResultData(receipt.Id, receipt.Number, result.CreditNoteId, result.CreditNoteNumber, receipt.Total, receipt.Tax,
            receipt.Paid, result.RefundAdjustment, receipt.EInvoiceStatus, eReceipt is null ? null : EReceiptProcessor.Result(eReceipt)));
    }

    /// <summary>A supervisor's approval: valid passes (flagged), otherwise an online item is refused and an offline one flagged.</summary>
    internal static void Approve(ItemContext x, OverrideCheck check, string code, object details)
    {
        if (check.Valid)
        {
            x.Flags.Add(PosFlags.Overridden);
            return;
        }

        if (!x.Offline)
        {
            throw new ApiException(403, check.Given ? PosErrorCodes.OverrideInvalid : code, details: new { rule = details, reason = check.Reason });
        }

        if (check.Given)
        {
            x.Flags.Add(PosFlags.OverrideUnverified);
        }
    }

    private async Task<bool> DiscountAllowedAsync(Guid cashierId, decimal percent, CancellationToken ct) =>
        (await limits.ForUserAsync(cashierId, ct)).AllowsDiscount(percent) || await permissions.HasAsync(cashierId, Permissions.Sensitive.DiscountAboveLimit, ct);

    /// <summary>The tenders by the terminal's payment methods (a key the terminal never had is structural; a method made inactive since still takes it).</summary>
    private async Task<List<Tender>> TendersAsync(ItemContext x, IReadOnlyList<TenderItem> items, CancellationToken ct)
    {
        var result = new List<Tender>();
        var kinds = new Dictionary<Guid, TreasuryAccountKind>();
        foreach (var t in items)
        {
            var method = x.Terminal.PaymentMethods.FirstOrDefault(m => string.Equals(m.Key, t.MethodKey?.Trim(), StringComparison.OrdinalIgnoreCase))
                         ?? throw ApiException.BadRequest(PosErrorCodes.PaymentMethodUnknown, details: new { methodKey = t.MethodKey });
            if (!kinds.TryGetValue(method.TreasuryAccountId, out var kind))
            {
                kind = (await treasury.FindAsync(method.TreasuryAccountId, ct))?.Kind ?? TreasuryAccountKind.CashBox;
                kinds[method.TreasuryAccountId] = kind;
            }

            result.Add(new Tender(t, method, kind));
        }

        return result;
    }

    /// <summary>A customer named by the sale: a customer item's client id is mapped to the customer it made; a mobile alone finds its customer.</summary>
    private async Task<Guid?> CustomerAsync(Guid? id, string? mobile, CancellationToken ct)
    {
        if (id is { } given)
        {
            var made = await db.SyncRecords.AsNoTracking().Where(r => r.ClientId == given && r.Kind == PosSyncKind.Customer && r.Status == PosItemStatus.Accepted)
                .Select(r => r.Result).FirstOrDefaultAsync(ct);
            if (made is not null && JsonSerializer.Deserialize<SyncItemResult>(made, PosJson.Options)?.Data is { } data
                && data.Deserialize<CustomerResultData>(PosJson.Options) is { } customer)
            {
                return customer.CustomerId;
            }

            return given;
        }

        if (PosText.Trim(mobile, 30) is { } number && (await partners.FindCustomersByPhoneAsync(number, 5, ct)).FirstOrDefault(p => p.IsActive) is { } found)
        {
            return found.Id;
        }

        return null;
    }

    /// <summary>The tenders as posted after the server moved them to its payable (the cash ones take the difference, the last first).</summary>
    private static void Reconcile(List<ReceiptPayment> rows, IReadOnlyList<PosPayment> posted)
    {
        var left = posted.GroupBy(p => p.TreasuryAccountId).ToDictionary(g => g.Key, g => g.Sum(p => p.Amount));
        foreach (var row in rows)
        {
            var available = left.GetValueOrDefault(row.TreasuryAccountId);
            var take = Math.Min(row.Amount, available);
            row.Amount = take;
            left[row.TreasuryAccountId] = available - take;
        }

        foreach (var (account, rest) in left.Where(l => l.Value > 0))
        {
            if (rows.LastOrDefault(r => r.TreasuryAccountId == account) is { } last)
            {
                last.Amount += rest;
            }
        }
    }

    private static void AddTaxes(Receipt receipt, IReadOnlyList<PosTaxTotal> taxes)
    {
        foreach (var t in taxes)
        {
            receipt.Taxes.Add(new ReceiptTax
            {
                ReceiptId = receipt.Id, TaxCodeId = t.TaxCodeId, Code = t.Code, Rate = t.Rate, BaseAmount = t.BaseAmount, TaxAmount = t.TaxAmount,
            });
        }
    }

    /// <summary>
    /// The items the sale left below zero in its warehouse (SPEC §3 "لو البيع أوفلاين نزّل رصيد صنف بالسالب، بيظهر في تقرير فروقات بعد المزامنة"): the
    /// stock right after it (the server is the source of truth) and the part of the receipt that was not there.
    /// </summary>
    private async Task<int> NegativeStockAsync(ItemContext x, Receipt receipt, Shift shift, CancellationToken ct)
    {
        var count = 0;
        var items = receipt.Lines.Select(l => l.ItemId).Distinct().ToList();
        var balances = (await stock.OnHandAsync(new StockQuery { ItemIds = items, WarehouseId = receipt.WarehouseId, AvailableOnly = true }, ct))
            .GroupBy(b => b.ItemId).ToDictionary(g => g.Key, g => g.Sum(b => b.Quantity));
        foreach (var group in receipt.Lines.GroupBy(l => l.ItemId))
        {
            var onHand = balances.GetValueOrDefault(group.Key);
            if (onHand >= 0)
            {
                continue;
            }

            var quantity = group.Sum(l => l.BaseQuantity);
            db.NegativeStockEvents.Add(new NegativeStockEvent
            {
                ReceiptId = receipt.Id, ReceiptNumber = receipt.Number, ShiftId = shift.Id, DeviceId = x.Device.Id, TerminalId = x.Terminal.Id, CompanyId = receipt.CompanyId,
                BranchId = receipt.BranchId, WarehouseId = receipt.WarehouseId, ItemId = group.Key, Quantity = quantity, OnHandAfter = onHand,
                ShortQuantity = Math.Min(quantity, -onHand), Offline = x.Offline, Date = receipt.Date, MadeAt = receipt.MadeAt, SyncedAt = time.GetUtcNow(),
            });
            count++;
        }

        if (count > 0)
        {
            x.Flags.Add(PosFlags.NegativeStock);
        }

        return count;
    }
}
