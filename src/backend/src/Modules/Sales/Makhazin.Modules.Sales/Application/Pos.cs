using System.Globalization;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>
/// What the POS contract tells the postings of one call (scoped): a sale made offline and synced later is never refused for stock
/// (<see cref="AllowNegativeStock"/>), an item blocked for sale or a customer made inactive since, or the credit limit (<see cref="Lenient"/>).
/// </summary>
public sealed class PosPostingContext
{
    public bool AllowNegativeStock { get; set; }

    public bool Lenient { get; set; }
}

/// <summary>
/// P13: POS sales posted idempotently by their client id (the document's id) and numbered by the device, returns at the till with their credit
/// note posted and refunded at once, and the shift summary of a ledger summarized per shift (ADR 0014 §10, ADR 0015).
/// </summary>
internal sealed class PosSalesContract(
    SalesDbContext db,
    InvoiceService invoices,
    ReturnService returns,
    CreditNoteService creditNotes,
    PosSummaryPosting summary,
    PosPostingContext context,
    IDocumentLifecycle lifecycle,
    IDocumentNumbering numbering,
    TenantDatabase database) : IPosSales
{
    public async Task<PosSaleResult> PostSaleAsync(PosSaleRequest r, CancellationToken ct = default)
    {
        if (await ExistingSaleAsync(r.ClientId, ct) is { } done)
        {
            return done;
        }

        var number = SalesText.Trim(r.Number, 60);
        try
        {
            return await database.InTransactionAsync(async () =>
            {
                if (number is not null && await db.Invoices.IgnoreQueryFilters([QueryFilters.SoftDelete])
                        .AnyAsync(i => i.TypeKey == SalesDocumentTypes.PosSale && i.Number == number && i.Id != r.ClientId, ct))
                {
                    throw ApiException.Conflict(SalesErrorCodes.NumberTaken, details: new { number });
                }

                context.AllowNegativeStock = r.AllowNegativeStock;
                context.Lenient = r.AllowNegativeStock;
                try
                {
                    var doc = new SalesInvoice
                    {
                        Id = r.ClientId, TypeKey = SalesDocumentTypes.PosSale, Kind = InvoiceKind.Pos, DeviceId = SalesText.Trim(r.DeviceId, 100),
                        ClientReference = SalesText.Trim(r.ClientReference, 60), IssuedAt = r.IssuedAt, PosShiftId = r.PosShiftId, JournalDeferred = r.DeferJournal,
                        Number = number,
                    };
                    var tenders = r.Payments.Select(p => new SavePaymentLine(p.TreasuryAccountId, p.Amount, p.Method, p.Reference)).ToList();
                    await invoices.ApplyAsync(doc, new SaveSalesBody(r.Date, r.BranchId,
                        r.Lines.Select(l => new SaveSalesLine(l.Quantity, l.ItemId, l.Description, l.UnitId, l.UnitPrice, l.DiscountPercent, TaxCodeIds: l.TaxCodeIds,
                            BatchNumber: l.BatchNumber, SerialNumbers: l.SerialNumbers, RuleDiscountPercent: l.RuleDiscountPercent, RuleDiscountAmount: l.RuleDiscountAmount,
                            DiscountRuleIds: l.DiscountRuleIds, IsFree: l.IsFree)).ToList(),
                        r.CustomerId, WarehouseId: r.WarehouseId, SalesRepId: r.SalesRepId, PricesIncludeTax: r.PricesIncludeTax, DocumentDiscountPercent: r.DocumentDiscountPercent,
                        Notes: r.Notes, Payments: r.AdjustToPayable ? [] : tenders, BuyerName: r.BuyerName, BuyerTaxNumber: r.BuyerTaxNumber, Direct: true), ct);
                    var adjustment = 0m;
                    if (r.AdjustToPayable)
                    {
                        // The till took what it computed; the server's payable decides, the first cash tender (else the last) absorbs the difference.
                        (tenders, adjustment) = Adjust(tenders, doc.Payable, doc.CustomerId is null);
                        await invoices.ApplyPaymentsAsync(doc, tenders, ct);
                    }
                    doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
                    db.Invoices.Add(doc);
                    await db.SaveChangesAsync(ct);
                    await lifecycle.PostForProcessAsync(doc.TypeKey, doc.Id, ct);
                    var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == doc.Id, ct);
                    return new PosSaleResult(doc.Id, doc.DisplayNumber, doc.Status, doc.Total, doc.PaidAmount, false, state?.Status ?? EInvoiceStatus.NotRequired,
                        Detail(doc) with
                        {
                            PaymentAdjustment = adjustment,
                            Payments = doc.Payments.OrderBy(p => p.LineNo).Select(p => new PosPayment(p.TreasuryAccountId, p.Amount, p.Method, p.Reference)).ToList(),
                        });
                }
                finally
                {
                    context.AllowNegativeStock = context.Lenient = false;
                }
            }, ct: ct);
        }
        catch (DbUpdateException)
        {
            // The same sale arrived twice at once (two sync attempts): the first one won.
            return await ExistingSaleAsync(r.ClientId, ct) ?? throw ApiException.Conflict(SalesErrorCodes.ClientIdConflict);
        }
    }

    public async Task<PosReturnResult> PostReturnAsync(PosReturnRequest r, CancellationToken ct = default)
    {
        if (await db.Returns.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(x => x.Id == r.ClientId, ct) is { } existing)
        {
            var note = existing.CreditNoteId is { } id ? await db.CreditNotes.AsNoTracking().FirstOrDefaultAsync(n => n.Id == id, ct) : null;
            return new PosReturnResult(existing.Id, existing.DisplayNumber, existing.CreditNoteId, true, note?.DisplayNumber, note?.Status, note?.Total ?? 0,
                note?.TaxTotal ?? 0, note?.NetTotal ?? 0, note?.RefundedAmount ?? 0, note?.JournalDeferred ?? false);
        }

        var number = SalesText.Trim(r.Number, 60);
        return await database.InTransactionAsync(async () =>
        {
            if (number is not null && (await db.Returns.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(x => x.Number == number, ct)
                                       || await db.CreditNotes.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(x => x.Number == number, ct)))
            {
                throw ApiException.Conflict(SalesErrorCodes.NumberTaken, details: new { number });
            }

            var invoice = await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstOrDefaultAsync(i => i.Id == r.InvoiceId, ct) ?? throw ApiException.NotFound();
            var doc = new SalesReturn { Id = r.ClientId, TypeKey = SalesDocumentTypes.Return, Number = number };
            await returns.ApplyAsync(doc, invoice, new SaveReturnBody(r.Date, r.Lines.Select(l => new SaveReturnLine(l.InvoiceLineId, l.Quantity, l.BatchNumber, l.SerialNumbers))
                .ToList(), r.WarehouseId, ToInspection: false, Reason: r.Reason), ct);
            doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
            db.Returns.Add(doc);
            await db.SaveChangesAsync(ct);
            var posted = await lifecycle.PostForProcessAsync(doc.TypeKey, doc.Id, ct);
            var saved = await db.Returns.AsNoTracking().FirstAsync(x => x.Id == doc.Id, ct);
            if (saved.CreditNoteId is not { } noteId)
            {
                return new PosReturnResult(doc.Id, posted.DisplayNumber, null, false);
            }

            // The till's refunds go on the credit note (a walk-in sale's, or a customer's paid back at once); posting it now books them.
            var note = await db.CreditNotes.Include(n => n.Refunds).Include(n => n.Lines).FirstAsync(n => n.Id == noteId, ct);
            note.TillRefund = r.PostCreditNote;
            note.PosShiftId = r.PosShiftId;
            note.JournalDeferred = r.DeferJournal;
            note.IssuedAt = r.IssuedAt;
            note.Number = number;
            var refundAdjustment = 0m;
            if (r.Refunds is { Count: > 0 })
            {
                var refunds = r.Refunds.Select(p => new SavePaymentLine(p.TreasuryAccountId, p.Amount, p.Method, p.Reference)).ToList();
                if (r.PostCreditNote)
                {
                    // The till refunded what it computed: a walk-in note is refunded in full, a customer's never above its credit.
                    (refunds, refundAdjustment) = Adjust(refunds, note.Payable, note.CustomerId is null);
                }

                creditNotes.SetRefunds(note, refunds);
            }

            await db.SaveChangesAsync(ct);
            if (r.PostCreditNote)
            {
                await lifecycle.PostApprovedByProcessAsync(note.TypeKey, note.Id, ct);
            }

            var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == note.Id, ct);
            var result = note.TaxSnapshot is null ? null : JsonSerializer.Deserialize<TaxDocumentResult>(note.TaxSnapshot, OutboxExtensions.Json);
            return new PosReturnResult(doc.Id, posted.DisplayNumber, note.Id, false, note.DisplayNumber, note.Status, note.Total, note.TaxTotal, note.NetTotal,
                note.RefundedAmount, note.JournalDeferred, state?.Status ?? EInvoiceStatus.NotRequired,
                note.Lines.OrderBy(l => l.LineNo).Where(l => l.InvoiceLineId is not null && l.ItemId is not null)
                    .Select(l => new PosReturnLineResult(l.InvoiceLineId!.Value, l.ItemId!.Value, l.UnitId, l.Quantity, l.BaseQuantity, l.NetAmount, l.TaxAmount, l.LineTotal))
                    .ToList(),
                Taxes(result), refundAdjustment, note.Refunds.OrderBy(p => p.LineNo).Select(p => new PosPayment(p.TreasuryAccountId, p.Amount, p.Method, p.Reference)).ToList(),
                result);
        }, ct: ct);
    }

    /// <summary>
    /// Moves tenders (or refunds) to a payable: in full (<paramref name="exact"/>, a walk-in document) or never above it (a customer's), on the
    /// cash lines (the last first), then the others; a line brought to zero is dropped. Returns the lines and what was added (negative: taken off).
    /// </summary>
    internal static (List<SavePaymentLine> Lines, decimal Adjustment) Adjust(List<SavePaymentLine> lines, decimal payable, bool exact)
    {
        var difference = payable - lines.Sum(l => l.Amount);
        if (difference == 0 || lines.Count == 0 || (!exact && difference > 0))
        {
            return (lines, 0);
        }

        var result = lines.ToList();
        var left = difference;
        foreach (var index in Enumerable.Range(0, result.Count).OrderBy(i => result[i].Method == PaymentMethod.Cash ? 0 : 1).ThenByDescending(i => i))
        {
            var moved = Math.Max(result[index].Amount + left, 0) - result[index].Amount;
            result[index] = result[index] with { Amount = result[index].Amount + moved };
            left -= moved;
            if (left == 0)
            {
                break;
            }
        }

        result.RemoveAll(l => l.Amount <= 0);
        return (result, difference - left);
    }

    public Task<PosSummaryResult> PostSummaryAsync(PosSummaryRequest request, CancellationToken ct = default) =>
        database.InTransactionAsync(() => summary.PostAsync(request, ct), ct: ct);

    private async Task<PosSaleResult?> ExistingSaleAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.Invoices.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(i => i.Id == id, ct);
        if (doc is null)
        {
            return null;
        }

        if (doc.TypeKey != SalesDocumentTypes.PosSale)
        {
            throw ApiException.Conflict(SalesErrorCodes.ClientIdConflict, details: new { typeKey = doc.TypeKey });
        }

        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == id, ct);
        return new PosSaleResult(doc.Id, doc.DisplayNumber, doc.Status, doc.Total, doc.PaidAmount, true, state?.Status ?? EInvoiceStatus.NotRequired);
    }

    private static PosSaleDetail Detail(SalesInvoice doc)
    {
        var result = doc.TaxSnapshot is null ? null : JsonSerializer.Deserialize<TaxDocumentResult>(doc.TaxSnapshot, OutboxExtensions.Json);
        return new PosSaleDetail(doc.CurrencyCode, doc.GrossTotal, doc.DiscountTotal, doc.NetTotal, doc.TaxTotal, doc.Total, doc.Payable, doc.JournalDeferred,
            doc.Lines.OrderBy(l => l.LineNo).Where(l => l.ItemId is not null)
                .Select(l => new PosSaleLineResult(l.Id, l.LineNo, l.ItemId!.Value, l.UnitId ?? Guid.Empty, l.Quantity, l.BaseQuantity, l.UnitPrice, l.ListPrice, l.DiscountAmount,
                    l.NetAmount, l.TaxAmount, l.LineTotal, l.IsFree)).ToList(),
            Taxes(result), TaxResult: result);
    }

    private static IReadOnlyList<PosTaxTotal> Taxes(TaxDocumentResult? result) =>
        result?.Taxes.Where(t => !t.IsWithholding).Select(t => new PosTaxTotal(t.Code.Id, t.Code.Code, t.Rate, t.Base, t.Amount)).ToList() ?? [];
}

/// <summary>
/// The shift summary of a POS ledger summarized per shift (P13, ADR 0015): the deferred walk-in sales and credit notes of a shift posted under
/// the shift's identity, one entry per document date and kind — Sales (by item group and cost center, gross with the discounts apart when the
/// company posts them so), Output VAT (the P8 register keeps one row per receipt and code, keyed by the receipt), the rounding, and the tenders
/// (one treasury movement per account and method) — so the general ledger carries a few lines per shift while every receipt keeps its stock,
/// tax and sales-register detail.
/// </summary>
internal sealed class PosSummaryPosting(
    SalesDbContext db,
    SalesLookups lookups,
    SalesSettingsService settings,
    IJournalPoster poster,
    ITaxLedger taxLedger,
    ITreasuryPostings treasury)
{
    public const string SalesKind = "sales";
    public const string ReturnsKind = "returns";

    public async Task<PosSummaryResult> PostAsync(PosSummaryRequest r, CancellationToken ct)
    {
        var entries = new List<PosSummaryEntry>();
        var sales = r.SaleIds.Count == 0
            ? []
            : await db.Invoices.AsNoTracking().Include(i => i.Lines).Include(i => i.Payments)
                .Where(i => r.SaleIds.Contains(i.Id) && i.TypeKey == SalesDocumentTypes.PosSale && i.JournalDeferred && i.Status == DocumentStatus.Posted)
                .ToListAsync(ct);
        foreach (var group in sales.GroupBy(i => (i.DocumentDate, i.BranchId, i.CompanyId, i.CurrencyCode)).OrderBy(g => g.Key.DocumentDate))
        {
            entries.Add(await SalesAsync(r, group.Key.CompanyId, group.Key.BranchId, group.Key.CurrencyCode, group.Key.DocumentDate, group.ToList(), ct));
        }

        var notes = r.CreditNoteIds.Count == 0
            ? []
            : await db.CreditNotes.AsNoTracking().Include(n => n.Lines).Include(n => n.Refunds)
                .Where(n => r.CreditNoteIds.Contains(n.Id) && n.JournalDeferred && n.Status == DocumentStatus.Posted).ToListAsync(ct);
        foreach (var group in notes.GroupBy(n => (n.DocumentDate, n.BranchId, n.CompanyId, n.CurrencyCode)).OrderBy(g => g.Key.DocumentDate))
        {
            entries.Add(await ReturnsAsync(r, group.Key.CompanyId, group.Key.BranchId, group.Key.CurrencyCode, group.Key.DocumentDate, group.ToList(), ct));
        }

        await db.SaveChangesAsync(ct);
        return new PosSummaryResult(entries);
    }

    private static string Step(string kind, DateOnly date) => $"{kind}:{date.ToString("yyyyMMdd", CultureInfo.InvariantCulture)}";

    private async Task<PosSummaryEntry> SalesAsync(PosSummaryRequest r, Guid companyId, Guid branchId, string currency, DateOnly date, List<SalesInvoice> docs,
        CancellationToken ct)
    {
        var step = Step(SalesKind, date);
        var baseCurrency = await lookups.BaseCurrencyAsync(companyId, ct);
        var baseDecimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = currency == baseCurrency ? 1m : docs[0].ExchangeRate;
        var s = await settings.GetAsync(companyId, ct);
        var items = await lookups.ItemsAsync(docs.SelectMany(d => d.Lines).Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var journal = new List<JournalLineRequest>();
        var taxLines = new List<TaxPostingLine>();
        var decimals = 2;
        foreach (var doc in docs)
        {
            var result = JsonSerializer.Deserialize<TaxDocumentResult>(doc.TaxSnapshot!, OutboxExtensions.Json)!;
            decimals = result.Rules.CurrencyDecimals;
            taxLines.AddRange(TaxPostingLine.From(result, doc.Lines.Any(l => l.IsStock) ? TaxSupplyKind.Goods : TaxSupplyKind.Services)
                .Select(t => t with { LineKey = doc.Id.ToString(), Reference = doc.Number, Description = doc.Number, PartyName = doc.BuyerName }));
        }

        foreach (var group in docs.SelectMany(d => d.Lines).GroupBy(l => (Group: l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, l.CostCenterId)))
        {
            var net = group.Sum(l => l.NetAmount);
            var gross = s.PostDiscountsSeparately ? group.Sum(l => SalesText.Round(l.EtaSalesTotal, decimals)) : net;
            var salesAccount = await lookups.PurposeAsync(companyId, PostingPurposes.Sales, group.Key.Group, null, ct);
            journal.Add(Line(r, branchId, currency, salesAccount, -gross, rate, baseDecimals, "مبيعات نقاط البيع | POS sales", group.Key.CostCenterId, null));
            if (gross != net)
            {
                var discounts = await lookups.PurposeAsync(companyId, PostingPurposes.SalesDiscounts, group.Key.Group, null, ct);
                journal.Add(Line(r, branchId, currency, discounts, gross - net, rate, baseDecimals, "خصم مسموح به | Sales discounts", group.Key.CostCenterId, null));
            }
        }

        var tax = taxLines.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = companyId, BranchId = branchId, Direction = TaxDirection.Output, Kind = TaxDocumentKind.SimplifiedInvoice, SourceType = r.SourceType, SourceId = r.SourceId,
            SourceNumber = r.SourceNumber, Step = step, Date = date, CurrencyCode = currency, ExchangeRate = rate, Lines = taxLines,
        }, ct);
        journal.AddRange(Merge(tax?.JournalLines ?? []));
        var payable = docs.Sum(d => d.Payable);
        await RoundingAsync(r, companyId, branchId, currency, journal, -(payable + journal.Sum(l => l.Debit - l.Credit)), rate, baseDecimals, ct);

        // The tenders: one movement per box or bank and method, on the shift's authority.
        var movements = new List<PreparedTreasuryMovement>();
        foreach (var tender in docs.SelectMany(d => d.Payments).GroupBy(p => (p.TreasuryAccountId, p.Method)))
        {
            var movement = await treasury.PrepareAsync(new TreasuryMovementRequest
            {
                AccountId = tender.Key.TreasuryAccountId, Direction = TreasuryDirection.Receipt, Method = tender.Key.Method, CompanyId = companyId, BranchId = branchId, Date = date,
                SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = r.SourceNumber, Step = step, CurrencyCode = currency, ExchangeRate = rate,
                Amount = tender.Sum(p => p.Amount), Description = r.Description ?? $"ملخص مبيعات {r.SourceNumber} | Sales summary of {r.SourceNumber}", SkipAccessCheck = true,
            }, ct);
            movements.Add(movement);
            journal.AddRange(movement.Lines);
        }

        await poster.PostAsync(Journal(r, companyId, date, step, currency, rate, journal, $"ملخص مبيعات {r.SourceNumber} | Sales summary of {r.SourceNumber}"), ct);
        await treasury.RecordAsync(movements, ct);
        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        // The receipts are posted documents (rule R2 refuses a tracked change): their summary state is set in place, in the same transaction.
        var ids = docs.Select(d => d.Id).ToList();
        await db.Invoices.Where(i => ids.Contains(i.Id))
            .ExecuteUpdateAsync(u => u.SetProperty(i => i.JournalDeferred, false).SetProperty(i => i.SummaryStep, step), ct);

        return new PosSummaryEntry(step, date, SalesKind, docs.Count, docs.Sum(d => d.NetTotal), docs.Sum(d => d.TaxTotal), docs.Sum(d => d.Total));
    }

    private async Task<PosSummaryEntry> ReturnsAsync(PosSummaryRequest r, Guid companyId, Guid branchId, string currency, DateOnly date, List<CreditNote> docs,
        CancellationToken ct)
    {
        var step = Step(ReturnsKind, date);
        var baseCurrency = await lookups.BaseCurrencyAsync(companyId, ct);
        var baseDecimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = currency == baseCurrency ? 1m : docs[0].ExchangeRate;
        var items = await lookups.ItemsAsync(docs.SelectMany(d => d.Lines).Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var journal = new List<JournalLineRequest>();
        var taxLines = new List<TaxPostingLine>();
        foreach (var doc in docs)
        {
            var result = JsonSerializer.Deserialize<TaxDocumentResult>(doc.TaxSnapshot!, OutboxExtensions.Json)!;
            taxLines.AddRange(TaxPostingLine.From(result, doc.Lines.Any(l => l.Kind == CreditNoteLineKind.Return) ? TaxSupplyKind.Goods : TaxSupplyKind.Services)
                .Select(t => t with { LineKey = doc.Id.ToString(), Reference = doc.Number, Description = doc.Number }));
        }

        foreach (var group in docs.SelectMany(d => d.Lines).GroupBy(l => (Group: l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, l.Kind)))
        {
            var purpose = group.Key.Kind == CreditNoteLineKind.Return ? PostingPurposes.SalesReturns : PostingPurposes.SalesDiscounts;
            var account = await lookups.PurposeAsync(companyId, purpose, group.Key.Group, null, ct);
            journal.Add(Line(r, branchId, currency, account, group.Sum(l => l.NetAmount), rate, baseDecimals,
                group.Key.Kind == CreditNoteLineKind.Return ? "مردودات نقاط البيع | POS returns" : "خصم مسموح به | Sales discounts", null, null));
        }

        var tax = taxLines.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = companyId, BranchId = branchId, Direction = TaxDirection.Output, Kind = TaxDocumentKind.CreditNote, SourceType = r.SourceType, SourceId = r.SourceId,
            SourceNumber = r.SourceNumber, Step = step, Date = date, CurrencyCode = currency, ExchangeRate = rate, Lines = taxLines,
        }, ct);
        journal.AddRange(Merge(tax?.JournalLines ?? []));
        await RoundingAsync(r, companyId, branchId, currency, journal, docs.Sum(d => d.Payable) - journal.Sum(l => l.Debit - l.Credit), rate, baseDecimals, ct);

        var movements = new List<PreparedTreasuryMovement>();
        foreach (var refund in docs.SelectMany(d => d.Refunds).GroupBy(p => (p.TreasuryAccountId, p.Method)))
        {
            var movement = await treasury.PrepareAsync(new TreasuryMovementRequest
            {
                AccountId = refund.Key.TreasuryAccountId, Direction = TreasuryDirection.Payment, Method = refund.Key.Method, CompanyId = companyId, BranchId = branchId, Date = date,
                SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = r.SourceNumber, Step = step, CurrencyCode = currency, ExchangeRate = rate,
                Amount = refund.Sum(p => p.Amount), Description = $"ملخص مردودات {r.SourceNumber} | Returns summary of {r.SourceNumber}", SkipAccessCheck = true,
            }, ct);
            movements.Add(movement);
            journal.AddRange(movement.Lines);
        }

        await poster.PostAsync(Journal(r, companyId, date, step, currency, rate, journal, $"ملخص مردودات {r.SourceNumber} | Returns summary of {r.SourceNumber}"), ct);
        await treasury.RecordAsync(movements, ct);
        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        var ids = docs.Select(d => d.Id).ToList();
        await db.CreditNotes.Where(n => ids.Contains(n.Id))
            .ExecuteUpdateAsync(u => u.SetProperty(n => n.JournalDeferred, false).SetProperty(n => n.SummaryStep, step), ct);

        return new PosSummaryEntry(step, date, ReturnsKind, docs.Count, docs.Sum(d => d.NetTotal), docs.Sum(d => d.TaxTotal), docs.Sum(d => d.Total));
    }

    /// <summary>The tax lines of every receipt merged per account and side, so the entry carries one line per tax account (the register keeps the detail).</summary>
    private static IEnumerable<JournalLineRequest> Merge(IReadOnlyList<JournalLineRequest> lines) =>
        lines.GroupBy(l => (l.AccountId, l.BranchId, l.CurrencyCode, l.ExchangeRate, Debit: l.Debit > 0 || l.DebitBase > 0))
            .Select(g => g.First() with
            {
                Debit = g.Sum(l => l.Debit), Credit = g.Sum(l => l.Credit),
                DebitBase = g.Any(l => l.DebitBase is not null) ? g.Sum(l => l.DebitBase ?? 0) : null,
                CreditBase = g.Any(l => l.CreditBase is not null) ? g.Sum(l => l.CreditBase ?? 0) : null,
                Reference = null, Description = g.First().Description,
            });

    private async Task RoundingAsync(PosSummaryRequest r, Guid companyId, Guid branchId, string currency, List<JournalLineRequest> journal, decimal difference, decimal rate,
        int baseDecimals, CancellationToken ct)
    {
        if (difference != 0)
        {
            var account = await lookups.PurposeAsync(companyId, PostingPurposes.Rounding, null, null, ct);
            journal.Add(Line(r, branchId, currency, account, difference, rate, baseDecimals, "فروق تقريب | Rounding", null, null));
        }
    }

    /// <summary>A summary line in the document currency with its base amount fixed (credit when <paramref name="amount"/> is negative).</summary>
    private static JournalLineRequest Line(PosSummaryRequest r, Guid branchId, string currency, Guid account, decimal amount, decimal rate, int baseDecimals,
        string description, Guid? costCenter, Guid? salesRep)
    {
        var amountBase = FxMath.ToBase(Math.Abs(amount), rate, baseDecimals);
        return new JournalLineRequest
        {
            AccountId = account, BranchId = branchId, Debit = amount > 0 ? amount : 0, Credit = amount < 0 ? -amount : 0, CurrencyCode = currency, ExchangeRate = rate,
            DebitBase = amount > 0 ? amountBase : null, CreditBase = amount < 0 ? amountBase : null, Description = description, CostCenterId = costCenter, SalesRepId = salesRep,
            Reference = r.SourceNumber,
        };
    }

    private static JournalRequest Journal(PosSummaryRequest r, Guid companyId, DateOnly date, string step, string currency, decimal rate, IReadOnlyList<JournalLineRequest> lines,
        string description) => new()
    {
        CompanyId = companyId, Date = date, SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = r.SourceNumber, Step = step, Description = description,
        CurrencyCode = currency, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = lines,
    };
}
