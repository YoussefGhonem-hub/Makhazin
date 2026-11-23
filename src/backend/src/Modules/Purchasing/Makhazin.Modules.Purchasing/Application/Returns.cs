using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

/// <summary>A return line: the receipt line, the quantity in its unit, and (tracked items) the batch or the serials sent back.</summary>
public sealed record SaveReturnLine(Guid ReceiptLineId, decimal Quantity, string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null, string? Description = null,
    Guid? Id = null);

public sealed record SaveReturnBody(DateOnly DocumentDate, IReadOnlyList<SaveReturnLine> Lines, string? Reason = null, string? Reference = null, string? Notes = null,
    string? RowVersion = null);

public sealed record ReturnFromReceiptBody(DateOnly DocumentDate, IReadOnlyList<CopyLine>? Lines = null, string? Reason = null);

/// <summary>
/// Purchase returns (SPEC §6 "مرتجع مشتريات مرتبط باستلام سابق، بيطلع إذن صرف وإشعار خصم من المورد"): goods of one posted receipt, never more than
/// was received less earlier returns (drafts included), specific batches and serials.
/// </summary>
public sealed class ReturnService(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, IDocumentLinks links, IDocumentNumbering numbering)
{
    public async Task<PurchaseReturn> FromReceiptAsync(GoodsReceipt receipt, ReturnFromReceiptBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(receipt);
        var returned = await ReturnedAsync(receipt.Lines.Select(l => l.Id).ToList(), null, ct);
        var lines = new List<SaveReturnLine>();
        foreach (var w in r.Lines ?? receipt.Lines.Where(l => l.IsStock).Select(l => new CopyLine(l.Id)).ToList())
        {
            var line = receipt.Lines.FirstOrDefault(l => l.Id == w.LineId) ?? throw ApiException.Validation("lines", PurchasingErrorCodes.LineNotFound);
            var left = ReturnRules.Returnable(line.BaseQuantity, returned.GetValueOrDefault(line.Id));
            var quantity = w.Quantity > 0 ? w.Quantity : line.BaseQuantity == 0 ? 0 : Math.Round(left * line.Quantity / line.BaseQuantity, UnitConversion.QuantityDecimals,
                MidpointRounding.AwayFromZero);
            if (quantity > 0)
            {
                lines.Add(new SaveReturnLine(line.Id, quantity));
            }
        }

        if (lines.Count == 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingRemaining);
        }

        var doc = new PurchaseReturn { TypeKey = PurchasingDocumentTypes.Return };
        await ApplyAsync(doc, receipt, new SaveReturnBody(r.DocumentDate, lines, r.Reason, receipt.Number), ct, requireTracking: false);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Returns.Add(doc);
        links.Link(receipt.TypeKey, receipt.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        return doc;
    }

    /// <summary>Returned of receipt lines by returns that are not cancelled (drafts included), base units.</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> ReturnedAsync(IReadOnlyCollection<Guid> receiptLineIds, Guid? excluding, CancellationToken ct)
    {
        var ids = receiptLineIds.ToList();
        return await (from l in db.ReturnLines.AsNoTracking()
                      join r in db.Returns.AsNoTracking() on l.DocumentId equals r.Id
                      where ids.Contains(l.ReceiptLineId) && r.Status != DocumentStatus.Cancelled && r.ReversalOfId == null && r.Id != excluding
                      group l by l.ReceiptLineId into g
                      select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
    }

    public async Task ApplyAsync(PurchaseReturn doc, GoodsReceipt receipt, SaveReturnBody r, CancellationToken ct, bool requireTracking = true)
    {
        RequestService.EnsureReleased(receipt);
        if (receipt.ReversalOfId is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.SourceNotReleased);
        }

        await access.EnsureBranchAsync(receipt.BranchId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        doc.ReceiptId = receipt.Id;
        doc.VendorId = receipt.VendorId;
        doc.PartnerGroupId = receipt.PartnerGroupId;
        doc.WarehouseId = receipt.WarehouseId;
        doc.CompanyId = receipt.CompanyId;
        doc.BranchId = receipt.BranchId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = receipt.CurrencyCode;
        doc.ExchangeRate = receipt.ExchangeRate;
        doc.Reason = PurchasingText.Trim(r.Reason, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100) ?? receipt.Number;
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        var items = await lookups.ItemsAsync(receipt.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var returned = await ReturnedAsync(receipt.Lines.Select(l => l.Id).ToList(), doc.Id, ct);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.ReturnLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var line = receipt.Lines.FirstOrDefault(x => x.Id == l.ReceiptLineId) ?? throw ApiException.Validation(Field("receiptLineId"), PurchasingErrorCodes.LineNotFound);
            if (!line.IsStock || line.ItemId is null)
            {
                throw ApiException.Validation(Field("receiptLineId"), InventoryErrorCodes.ItemNotStockable);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var item = items[line.ItemId.Value];
            var factor = item.Unit(line.UnitId)?.Factor ?? 1m;
            var baseQuantity = UnitConversion.ToBase(l.Quantity, factor, item.BaseUnit.Decimals);
            var taken = returned.GetValueOrDefault(line.Id) + doc.Lines.Where(x => x.ReceiptLineId == line.Id).Sum(x => x.BaseQuantity);
            if (baseQuantity > ReturnRules.Returnable(line.BaseQuantity, taken))
            {
                throw ApiException.Conflict(PurchasingErrorCodes.ReturnExceedsReceived, details: new { line = line.LineNo, returnable = ReturnRules.Returnable(line.BaseQuantity, taken) });
            }

            var batch = TrackingNumbers.Normalize(l.BatchNumber);
            if (batch is not null && item.Tracking != ItemTracking.Batch)
            {
                throw ApiException.Validation(Field("batchNumber"), InventoryErrorCodes.TrackingNotAllowed);
            }

            var serials = item.Tracking == ItemTracking.Serial && (requireTracking || l.SerialNumbers is { Count: > 0 })
                ? TrackingNumbers.CheckSerials(item.Tracking, baseQuantity, l.SerialNumbers)
                : [];
            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var returnLine = new PurchaseReturnLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, ReceiptLineId = line.Id, ItemId = line.ItemId.Value, UnitId = line.UnitId ?? item.BaseUnitId,
                Quantity = l.Quantity, BaseQuantity = baseQuantity, BatchNumber = batch, SerialNumbers = serials.Count == 0 ? null : string.Join('\n', serials),
                Description = PurchasingText.Trim(l.Description, 300) ?? line.Description, UnitPrice = line.UnitPrice,
            };
            doc.Lines.Add(returnLine);
            db.ReturnLines.Add(returnLine);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
    }
}

/// <summary>
/// Posting and cancelling returns. The goods leave through a one-step outbound flow at the receipt entries' cost (fixed application, the batch and
/// serials returned): GRNI against Inventory under the return's identity. What was not billed yet only lowers GRNI (the bill will be for less);
/// what was billed gets a debit note draft for the vendor (its price from the bill, its taxes from the P8 engine), linked to the return.
/// </summary>
public sealed class ReturnPosting(
    PurchasingDbContext db,
    PurchasingProgress progress,
    ReturnService returns,
    DebitNoteService debitNotes,
    PurchasingLookups lookups,
    IStockLedger stock,
    IWarehouseFlows flows,
    IDocumentLinks links,
    IDocumentNumbering numbering)
{
    public async Task PostAsync(PurchaseReturn doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        var receipt = await db.Receipts.AsNoTracking().Include(r => r.Lines).FirstAsync(r => r.Id == doc.ReceiptId, ct);
        RequestService.EnsureReleased(receipt);
        var items = await lookups.ItemsAsync(doc.Lines.Select(l => l.ItemId), ct);
        var receiptState = await progress.ReceiptLinesAsync(doc.Lines.Select(l => l.ReceiptLineId).ToList(), doc.Id, ct);
        var returnedOthers = await returns.ReturnedAsync(doc.Lines.Select(l => l.ReceiptLineId).ToList(), doc.Id, ct);

        // The receipt's stock entries (one per batch, one per serial) and what earlier returns already applied to each.
        var entries = (await stock.EntriesForSourceAsync(receipt.TypeKey, receipt.Id, ct)).Where(e => e.Quantity > 0 && e.ReversalOfId == null).OrderBy(e => e.EntryNumber).ToList();
        var priorReturns = await db.Returns.AsNoTracking().Where(r => r.ReceiptId == receipt.Id && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.Id != doc.Id)
            .Select(r => r.Id).ToListAsync(ct);
        var applied = new Dictionary<Guid, decimal>();
        foreach (var id in priorReturns)
        {
            foreach (var e in await stock.EntriesForSourceAsync(PurchasingDocumentTypes.Return, id, ct))
            {
                if (e.AppliesToEntryId is { } target && e.ReversalOfId == null)
                {
                    applied[target] = applied.GetValueOrDefault(target) - e.Quantity;
                }
            }
        }

        var flowLines = new List<FlowLineRequest>();
        foreach (var line in doc.Lines.OrderBy(l => l.LineNo))
        {
            var receiptLine = receipt.Lines.First(l => l.Id == line.ReceiptLineId);
            var state = receiptState.GetValueOrDefault(line.ReceiptLineId) ?? ReceiptLineProgress.None;
            var split = ReturnRules.Split(line.BaseQuantity, receiptLine.BaseQuantity, state.Billed, state.ReturnedUnbilled, returnedOthers.GetValueOrDefault(line.ReceiptLineId));
            line.UnbilledBaseQuantity = split.Unbilled;
            line.BilledBaseQuantity = split.Billed;
            line.CostBase = 0;
            var key = receiptLine.Id.ToString();
            var candidates = entries.Where(e => e.SourceLineKey == key || (e.SourceLineKey?.StartsWith(key + "#", StringComparison.Ordinal) ?? false))
                .Where(e => line.BatchNumber is null || e.BatchNumber == line.BatchNumber)
                .Where(e => line.Serials.Count == 0 || (e.SerialNumber is not null && line.Serials.Contains(e.SerialNumber))).ToList();
            var left = line.BaseQuantity;
            var n = 0;
            foreach (var e in candidates)
            {
                var available = e.Quantity - applied.GetValueOrDefault(e.Id);
                var take = Math.Min(left, available);
                if (take <= 0)
                {
                    continue;
                }

                applied[e.Id] = applied.GetValueOrDefault(e.Id) + take;
                left -= take;
                flowLines.Add(new FlowLineRequest
                {
                    SourceLineKey = $"{line.Id:N}.{++n}", ItemId = line.ItemId, Quantity = take, BatchNumber = e.BatchNumber,
                    SerialNumbers = e.SerialNumber is null ? null : [e.SerialNumber], AppliesToEntryId = e.Id, Kind = StockMovementKind.PurchaseReturn,
                    CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced, PartnerGroupId = doc.PartnerGroupId, Description = line.Description,
                });
                if (left == 0)
                {
                    break;
                }
            }

            if (left > 0)
            {
                throw ApiException.Conflict(PurchasingErrorCodes.ReturnExceedsReceived, details: new { line = line.LineNo, batch = line.BatchNumber, missing = left });
            }
        }

        // One step: the goods go back to the vendor now, at the receipt entries' cost (the listener records each line's cost).
        var flow = await flows.CreateOutboundAsync(new FlowRequest
        {
            WarehouseId = doc.WarehouseId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, BranchId = doc.BranchId, PartnerId = doc.VendorId, Steps = 1,
            CompleteOn = doc.DocumentDate, Description = doc.Reason ?? $"مرتجع {doc.Number} | Return {doc.Number}", Lines = flowLines,
        }, ct);
        doc.FlowId = flow.Id;
        var decimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        foreach (var line in doc.Lines)
        {
            line.UnbilledCostBase = line.BaseQuantity == 0 ? 0 : PurchasingText.Round(line.CostBase * line.UnbilledBaseQuantity / line.BaseQuantity, decimals);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalCostBase = doc.Lines.Sum(l => l.CostBase);
        if (doc.Lines.Any(l => l.BilledBaseQuantity > 0))
        {
            var note = await debitNotes.FromReturnAsync(doc, receipt, items, ct);
            note.DraftReference = await numbering.NextDraftReferenceAsync(note.TypeKey, ct);
            db.DebitNotes.Add(note);
            doc.DebitNoteId = note.Id;
            links.Link(doc.TypeKey, doc.Id, note.TypeKey, note.Id, DocumentLinkKind.CopiedFrom);
        }
    }

    private async Task ReverseAsync(PurchaseReturn reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Returns.AsNoTracking().FirstAsync(r => r.Id == originalId, ct);
        if (original.DebitNoteId is { } noteId)
        {
            var note = await db.DebitNotes.FirstOrDefaultAsync(n => n.Id == noteId, ct);
            if (note is { Status: DocumentStatus.Posted or DocumentStatus.PendingApproval or DocumentStatus.Approved })
            {
                throw ApiException.Conflict(CoreErrorCodes.DocumentPosted, "The return's debit note was posted: cancel it first.", new { debitNote = note.Number });
            }

            if (note is { Status: DocumentStatus.Draft })
            {
                db.DebitNotes.Remove(note);
            }
        }

        if (original.FlowId is { } flowId)
        {
            await flows.CancelAsync(flowId, $"إلغاء {original.Number} | Cancellation of {original.Number}", reversal.DocumentDate, reverseDone: true, ct);
        }

        reversal.TotalCostBase = original.TotalCostBase;
    }
}

public sealed record SaveDebitNoteLine(decimal Quantity, decimal UnitPrice, DebitNoteLineKind Kind = DebitNoteLineKind.Account, Guid? BillLineId = null, Guid? AccountId = null,
    string? Description = null, Guid? TaxCategoryId = null, IReadOnlyList<Guid>? TaxCodeIds = null, bool NoWithholding = false, Guid? CostCenterId = null, Guid? Id = null);

/// <summary>
/// A debit note draft: a price difference on lines of a bill (<see cref="DebitNoteLineKind.PriceDifference"/>: the quantity and the price
/// reduction per unit) or a credit to an account; in the bill's currency. A note made by a return keeps its lines (only the header changes).
/// </summary>
public sealed record SaveDebitNoteBody(DateOnly DocumentDate, Guid VendorId, Guid BranchId, IReadOnlyList<SaveDebitNoteLine> Lines, Guid? BillId = null, string? CurrencyCode = null,
    decimal? ExchangeRate = null, string? VendorReference = null, string? Reason = null, string? Reference = null, string? Notes = null, string? RowVersion = null);

/// <summary>Vendor debit notes (إشعار خصم): returns after billing and price differences, input VAT and withholding reversed (P8 credit note).</summary>
public sealed class DebitNoteService(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, PurchaseTaxes taxes, IDocumentLinks links)
{
    public async Task ApplyAsync(DebitNote doc, SaveDebitNoteBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        doc.VendorReference = PurchasingText.Trim(r.VendorReference, 60);
        doc.Reason = PurchasingText.Trim(r.Reason, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        doc.DocumentDate = r.DocumentDate;
        if (doc.ReturnId is not null)
        {
            // A return's note: its lines come from the return.
            await CalculateAsync(doc, ct);
            return;
        }

        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        var vendor = await lookups.VendorAsync(r.VendorId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        VendorBill? bill = null;
        if (r.BillId is { } billId)
        {
            bill = await db.Bills.AsNoTracking().Include(b => b.Lines).FirstOrDefaultAsync(b => b.Id == billId, ct) ?? throw ApiException.Validation("billId", PurchasingErrorCodes.LineNotFound);
            RequestService.EnsureReleased(bill);
            if (bill.VendorId != vendor.Id || bill.CompanyId != company.Id)
            {
                throw ApiException.BadRequest(PurchasingErrorCodes.VendorMismatch);
            }
        }

        var (currency, rate) = await lookups.CurrencyAsync(company.Id, bill?.CurrencyCode ?? r.CurrencyCode ?? vendor.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.VendorId = vendor.Id;
        doc.PartnerGroupId = vendor.PartnerGroupId;
        doc.BillId = bill?.Id;
        doc.CurrencyCode = currency;
        doc.ExchangeRate = rate;
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.DebitNoteLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (l.Quantity <= 0 || l.UnitPrice < 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var line = new DebitNoteLine
            {
                Id = l.Id is { } keep && stored.ContainsKey(keep) ? keep : NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, Kind = l.Kind, Quantity = l.Quantity,
                UnitPrice = l.UnitPrice, Description = PurchasingText.Trim(l.Description, 300), TaxCategoryId = l.TaxCategoryId, TaxCodeIds = DocumentLines.Codes(l.TaxCodeIds),
                NoWithholding = l.NoWithholding, CostCenterId = l.CostCenterId, AccountId = l.AccountId,
            };
            switch (l.Kind)
            {
                case DebitNoteLineKind.PriceDifference:
                    var billLine = bill?.Lines.FirstOrDefault(x => x.Id == l.BillLineId) ?? throw ApiException.Validation(Field("billLineId"), PurchasingErrorCodes.LineNotFound);
                    if (l.Quantity > billLine.Quantity || l.Quantity * l.UnitPrice > billLine.NetAmount)
                    {
                        throw ApiException.Conflict(PurchasingErrorCodes.DebitNoteExceedsBill, details: new { line = billLine.LineNo, billLine.Quantity, billLine.NetAmount });
                    }

                    line.BillLineId = billLine.Id;
                    line.ReceiptLineId = billLine.ReceiptLineId;
                    line.ItemId = billLine.ItemId;
                    line.AccountId = billLine.AccountId;
                    line.Description ??= billLine.Description;
                    line.TaxCategoryId ??= billLine.TaxCategoryId;
                    line.TaxCodeIds ??= billLine.TaxCodeIds;
                    line.WithholdingTaxCodeId = billLine.WithholdingTaxCodeId;
                    line.NoWithholding |= billLine.NoWithholding;
                    break;
                case DebitNoteLineKind.Account:
                    line.AccountId = await lookups.AccountAsync(l.AccountId ?? throw ApiException.Validation(Field("accountId"), PurchasingErrorCodes.AccountRequired), company.Id, ct,
                        Field("accountId"));
                    if (line.Description is null)
                    {
                        throw ApiException.Validation(Field("description"), "REQUIRED");
                    }

                    break;
                default:
                    throw ApiException.Validation(Field("kind"), "NOT_ALLOWED");
            }

            doc.Lines.Add(line);
            db.DebitNoteLines.Add(line);
        }

        await CalculateAsync(doc, ct);
        if (bill is not null)
        {
            await links.ClearLineLinksAsync(doc.Id, ct);
            links.Link(bill.TypeKey, bill.Id, doc.TypeKey, doc.Id, DocumentLinkKind.Related);
        }
    }

    public async Task<TaxDocumentResult> CalculateAsync(DebitNote doc, CancellationToken ct)
    {
        var (result, taxed) = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.VendorId, false,
            doc.Lines.Select(l => new TaxableLine(l.Id.ToString(), l.Quantity, l.UnitPrice, null, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds), l.WithholdingTaxCodeId,
                l.NoWithholding, null, l.Kind == DebitNoteLineKind.Account)).ToList(), true, ct);
        foreach (var l in doc.Lines)
        {
            var t = taxed[l.Id.ToString()];
            l.NetAmount = t.Net + t.NonRecoverable;
            l.TaxAmount = t.Tax - t.NonRecoverable;
            l.WithholdingAmount = t.Withholding;
        }

        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        doc.Payable = result.Payable;
        var decimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Payable, doc.ExchangeRate, decimals);
        return result;
    }

    /// <summary>A return's debit note draft: the billed part of each line at its bill's price, with its cost (credited to GRNI) and its bill's taxes.</summary>
    public async Task<DebitNote> FromReturnAsync(PurchaseReturn ret, GoodsReceipt receipt, IReadOnlyDictionary<Guid, ItemInfo> items, CancellationToken ct)
    {
        var receiptLineIds = ret.Lines.Select(l => l.ReceiptLineId).ToList();
        var billLines = await (from l in db.BillLines.AsNoTracking()
                               join b in db.Bills.AsNoTracking() on l.DocumentId equals b.Id
                               where l.ReceiptLineId != null && receiptLineIds.Contains(l.ReceiptLineId.Value) && b.Status == DocumentStatus.Posted && b.ReversalOfId == null
                               orderby b.DocumentDate descending
                               select new { Line = l, Bill = b }).ToListAsync(ct);
        var latest = billLines.FirstOrDefault();
        var note = new DebitNote
        {
            TypeKey = PurchasingDocumentTypes.DebitNote, VendorId = ret.VendorId, PartnerGroupId = ret.PartnerGroupId, CompanyId = ret.CompanyId, BranchId = ret.BranchId,
            DocumentDate = ret.DocumentDate, ReturnId = ret.Id, BillId = latest?.Bill.Id, CurrencyCode = latest?.Bill.CurrencyCode ?? receipt.CurrencyCode,
            ExchangeRate = latest?.Bill.ExchangeRate ?? receipt.ExchangeRate, Reason = ret.Reason, Reference = ret.Number,
        };
        var n = 0;
        foreach (var line in ret.Lines.Where(l => l.BilledBaseQuantity > 0).OrderBy(l => l.LineNo))
        {
            var source = billLines.FirstOrDefault(x => x.Line.ReceiptLineId == line.ReceiptLineId)?.Line;
            var item = items.GetValueOrDefault(line.ItemId);
            var factor = item?.Unit(line.UnitId)?.Factor ?? 1m;
            var quantity = Math.Round(line.BilledBaseQuantity / factor, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero);
            var price = source is null || source.Quantity == 0 ? line.UnitPrice : Math.Round(source.NetAmount / source.Quantity, 6, MidpointRounding.AwayFromZero);
            note.Lines.Add(new DebitNoteLine
            {
                DocumentId = note.Id, LineNo = ++n, Kind = DebitNoteLineKind.Return, ReturnLineId = line.Id, ReceiptLineId = line.ReceiptLineId, BillLineId = source?.Id,
                ItemId = line.ItemId, Description = line.Description, Quantity = quantity, UnitPrice = price, TaxCategoryId = source?.TaxCategoryId, TaxCodeIds = source?.TaxCodeIds,
                WithholdingTaxCodeId = source?.WithholdingTaxCodeId, NoWithholding = source?.NoWithholding ?? false,
                CostBase = line.CostBase - line.UnbilledCostBase,
            });
        }

        await CalculateAsync(note, ct);
        return note;
    }
}

/// <summary>
/// Posting and cancelling debit notes (the P11 table "Purchase return + debit note: Vendor / Inventory + Input VAT"). One entry against the vendor's
/// debit item: a return's lines credit GRNI at their cost (the bill price's difference to the purchase price variance), a price difference credits
/// the stock (a negative late cost: what was sold comes off COGS) or the bill line's expense, an account line its account; input VAT and withholding
/// reversed (P8 credit note). A note on a bill on hold resolves the hold and settles against the bill.
/// </summary>
public sealed class DebitNotePosting(
    PurchasingDbContext db,
    DebitNoteService notes,
    BillPosting bills,
    HoldService holdService,
    PurchasingLookups lookups,
    IPartnerLedger partnerLedger,
    IStockLedger stock,
    ITaxLedger taxLedger)
{
    public async Task PostAsync(DebitNote doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var decimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rate = doc.CurrencyCode == baseCurrency ? 1m : doc.ExchangeRate;
        var result = await notes.CalculateAsync(doc, ct);
        var billLineIds = doc.Lines.Where(l => l.BillLineId is not null).Select(l => l.BillLineId!.Value).ToList();
        var billLines = await db.BillLines.AsNoTracking().Where(l => billLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, ct);
        var receiptLineIds = billLines.Values.Where(l => l.ReceiptLineId is not null).Select(l => l.ReceiptLineId!.Value).ToList();
        var receipts = await db.ReceiptLines.AsNoTracking().Where(l => receiptLineIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.DocumentId, ct);
        var items = await lookups.ItemsAsync(doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var journal = new List<JournalLineRequest>();
        var adjustments = new List<CostAdjustmentLine>();
        JournalLineRequest Document(Guid account, decimal amount, decimal amountBase, string? description, Guid? costCenter = null) => new()
        {
            AccountId = account, BranchId = doc.BranchId, Debit = amount >= 0 ? amount : 0, Credit = amount < 0 ? -amount : 0, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate,
            DebitBase = amountBase >= 0 ? amountBase : null, CreditBase = amountBase < 0 ? -amountBase : null, Description = description ?? Title(doc), CostCenterId = costCenter,
            PartnerId = doc.VendorId, Reference = doc.VendorReference ?? doc.Number,
        };
        JournalLineRequest Base(Guid account, decimal amountBase, string? description) => new()
        {
            AccountId = account, BranchId = doc.BranchId, Debit = amountBase >= 0 ? amountBase : 0, Credit = amountBase < 0 ? -amountBase : 0, CurrencyCode = baseCurrency,
            ExchangeRate = 1m, Description = description ?? Title(doc), PartnerId = doc.VendorId, Reference = doc.Number,
        };

        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            var group = l.ItemId is { } itemId && items.TryGetValue(itemId, out var item) ? item.GroupId : null;
            var netBase = FxMath.ToBase(l.NetAmount, rate, decimals);
            var billLine = l.BillLineId is { } bl ? billLines.GetValueOrDefault(bl) : null;
            switch (l.Kind)
            {
                case DebitNoteLineKind.Return:
                    // GRNI back at the goods' cost; the bill price's difference from it to the purchase price variance.
                    var grni = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.GoodsReceivedNotInvoiced, group, doc.PartnerGroupId, ct);
                    journal.Add(Base(grni, -l.CostBase, l.Description));
                    if (netBase != l.CostBase)
                    {
                        var variance = await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.PurchasePriceVariance, group, doc.PartnerGroupId, ct);
                        journal.Add(Base(variance, l.CostBase - netBase, l.Description));
                    }

                    break;
                case DebitNoteLineKind.PriceDifference when billLine is { IsStock: true, Kind: BillLineKind.Receipt, ReceiptLineId: { } receiptLineId }:
                    adjustments.Add(new CostAdjustmentLine
                    {
                        Key = l.Id.ToString(), ReceiptSourceType = PurchasingDocumentTypes.Receipt, ReceiptSourceId = receipts[receiptLineId], ReceiptLineKey = receiptLineId.ToString(),
                        Amount = -netBase, Description = $"فرق سعر {doc.Number} | Price difference {doc.Number}",
                    });
                    break;
                case DebitNoteLineKind.PriceDifference when billLine is { IsStock: true }:
                    journal.Add(Base(await lookups.PurposeAsync(doc.CompanyId, PostingPurposes.GoodsReceivedNotInvoiced, group, doc.PartnerGroupId, ct), -netBase, l.Description));
                    break;
                case DebitNoteLineKind.PriceDifference:
                    journal.Add(Document(await lookups.ExpenseAccountAsync(doc.CompanyId, l.AccountId, group, doc.PartnerGroupId, ct), -l.NetAmount, -netBase, l.Description,
                        l.CostCenterId ?? billLine?.CostCenterId));
                    break;
                default:
                    journal.Add(Document(l.AccountId!.Value, -l.NetAmount, -netBase, l.Description, l.CostCenterId));
                    break;
            }
        }

        var tax = result.Taxes.Count == 0 ? null : await taxLedger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Direction = TaxDirection.Input, Kind = TaxDocumentKind.CreditNote, SourceType = doc.TypeKey, SourceId = doc.Id,
            SourceNumber = doc.Number, Date = doc.DocumentDate, CurrencyCode = doc.CurrencyCode, ExchangeRate = rate, PartnerId = doc.VendorId, PartnerGroupId = doc.PartnerGroupId,
            Reference = doc.VendorReference, Lines = TaxPostingLine.From(result),
        }, ct);
        journal.AddRange(tax?.JournalLines ?? []);
        PreparedStockPosting? late = null;
        if (adjustments.Count > 0)
        {
            late = await stock.PrepareCostAdjustmentAsync(new CostAdjustmentRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
                Description = Title(doc), Lines = adjustments,
            }, ct);
            journal.AddRange(late.JournalLines);
        }

        var (amount, amountBase) = await bills.PostWithVendorAsync(doc.CompanyId, doc.BranchId, doc.TypeKey, doc.Id, doc.Number, doc.DocumentDate, doc.DocumentDate, doc.CurrencyCode,
            rate, doc.VendorId, PartnerEntryKind.DebitNote, doc.DocumentDate, null, doc.VendorReference ?? doc.Reference, Title(doc), doc.Reason, journal, baseCurrency, doc.Payable, ct);
        doc.Payable = amount;
        doc.TotalBase = amountBase;
        if (late is not null)
        {
            await stock.RecordAsync(late, ct);
        }

        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        if (doc.BillId is { } billId)
        {
            // The note answers its bill: a hold on it is resolved, and the note settles what the bill still owes.
            await holdService.ResolveAsync(billId, doc.Id, doc.Number, ct);
            var own = (await partnerLedger.ItemsForSourceAsync(doc.TypeKey, doc.Id, ct)).Where(i => i.IsOpen && i.Remaining > 0 && i.ReversalOfEntryId == null).ToList();
            var owed = (await partnerLedger.ItemsForSourceAsync(PurchasingDocumentTypes.Bill, billId, ct))
                .Where(i => i.IsOpen && i.Remaining < 0 && i.ReversalOfEntryId == null && i.CurrencyCode == doc.CurrencyCode).OrderBy(i => i.DueDate).ToList();
            var settle = Math.Min(own.Sum(i => i.Remaining), owed.Sum(i => -i.Remaining));
            if (settle > 0)
            {
                var allocations = new List<SettlementAllocation>();
                foreach (var (list, sign) in new[] { (own, 1m), (owed, -1m) })
                {
                    var left = settle;
                    foreach (var item in list)
                    {
                        var take = Math.Min(left, sign * item.Remaining);
                        if (take > 0)
                        {
                            allocations.Add(new SettlementAllocation(item.Id, take));
                            left -= take;
                        }
                    }
                }

                await partnerLedger.SettleAsync(new SettlementRequest
                {
                    Date = doc.DocumentDate, Allocations = allocations, BranchId = doc.BranchId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
                }, ct);
            }
        }
    }

    private async Task ReverseAsync(DebitNote reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.DebitNotes.AsNoTracking().FirstAsync(n => n.Id == originalId, ct);
        reversal.TotalBase = original.TotalBase;
        reversal.Payable = original.Payable;
        await partnerLedger.ReverseAsync(new PartnerReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number, Description = $"إلغاء {original.Number} | Reversal of {original.Number}", UnapplySettlements = true, ReverseJournal = true,
        }, ct);
        await stock.ReverseAsync(new StockReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
        await taxLedger.ReverseAsync(new TaxReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
    }

    public static string Title(DebitNote doc) => $"إشعار خصم مورد {doc.DisplayNumber} | Vendor debit note {doc.DisplayNumber}";
}
