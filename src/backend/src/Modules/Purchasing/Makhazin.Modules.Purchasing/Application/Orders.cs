using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record SaveOrderLine(
    decimal Quantity,
    Guid? ItemId = null,
    string? Description = null,
    Guid? UnitId = null,
    decimal? UnitPrice = null,
    decimal? DiscountPercent = null,
    Guid? AccountId = null,
    Guid? TaxCategoryId = null,
    IReadOnlyList<Guid>? TaxCodeIds = null,
    Guid? WithholdingTaxCodeId = null,
    bool NoWithholding = false,
    Guid? WarehouseId = null,
    DateOnly? ExpectedDate = null,
    Guid? CostCenterId = null,
    Guid? ProjectId = null,
    Guid? Id = null);

/// <summary>A purchase order draft in the vendor's currency (null: the vendor's currency, else the base currency) at the given or the day's rate.</summary>
public sealed record SaveOrderBody(
    DateOnly DocumentDate,
    Guid VendorId,
    Guid BranchId,
    IReadOnlyList<SaveOrderLine> Lines,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? WarehouseId = null,
    Guid? PaymentTermId = null,
    DateOnly? ExpectedDate = null,
    string? VendorReference = null,
    bool PricesIncludeTax = false,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed record OrderFromRequestBody(DateOnly DocumentDate, Guid VendorId, IReadOnlyList<CopyLine>? Lines = null, string? CurrencyCode = null, decimal? ExchangeRate = null,
    Guid? WarehouseId = null, DateOnly? ExpectedDate = null, string? Description = null);

/// <summary>Closes released order lines short (all lines when <see cref="LineIds"/> is null): nothing more is expected from them.</summary>
public sealed record CloseOrderBody(string Reason, IReadOnlyList<Guid>? LineIds = null);

/// <summary>An order line's progress (base units): ordered, received (net of returns), billed, closed short, still expected.</summary>
public sealed record OrderLineProgressDto(Guid LineId, Guid RootLineId, int LineNo, decimal Ordered, decimal Received, decimal Rejected, decimal Returned, decimal Billed,
    decimal Closed, decimal Remaining, bool IsLate);

/// <summary>
/// Purchase orders (SPEC §6 "أمر شراء بعملة المورد، وبيمر على الاعتماد لو فوق الحد"): drafts in the vendor's currency, priced from the vendor's
/// price list (else the last price), taxed by the P8 engine, approved through the P3 rules on <c>amountBase</c> and released by posting. A
/// released order changes through a revision that is approved again; lines close short with a reason.
/// </summary>
public sealed class OrderService(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingLookups lookups,
    PurchaseTaxes taxes,
    VendorPriceService prices,
    PurchasingProgress progress,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    IStockCommitments commitments,
    IActivityLog activity,
    TimeProvider time,
    ICurrentUser user)
{
    public const int MaxLines = 500;

    public async Task ApplyAsync(PurchaseOrder doc, SaveOrderBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        var vendor = await lookups.VendorAsync(r.VendorId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        if (r.WarehouseId is { } warehouseId)
        {
            await lookups.WarehouseAsync(warehouseId, company.Id, ct);
        }

        var (currency, rate) = await lookups.CurrencyAsync(company.Id, r.CurrencyCode ?? vendor.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.VendorId = vendor.Id;
        doc.PartnerGroupId = vendor.PartnerGroupId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = currency;
        doc.ExchangeRate = rate;
        doc.WarehouseId = r.WarehouseId;
        doc.PaymentTermId = r.PaymentTermId ?? vendor.VendorPaymentTermId;
        doc.ExpectedDate = r.ExpectedDate;
        doc.VendorReference = PurchasingText.Trim(r.VendorReference, 100);
        doc.PricesIncludeTax = r.PricesIncludeTax;
        doc.Description = PurchasingText.Trim(r.Description, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        if (doc.RootOrderId == Guid.Empty)
        {
            doc.RootOrderId = doc.Id;
        }

        var items = await lookups.ItemsAsync(r.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.OrderLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var item = l.ItemId is { } itemId ? PurchasingLookups.Purchasable(items, itemId, Field("itemId")) : null;
            if (item is null && string.IsNullOrWhiteSpace(l.Description))
            {
                throw ApiException.Validation(Field("description"), "REQUIRED");
            }

            var (unitId, _, baseQuantity) = PurchasingLookups.Unit(item, l.UnitId, l.Quantity, Field("unitId"));
            var isStock = item?.IsStockable == true;
            var warehouse = l.WarehouseId ?? r.WarehouseId;
            if (isStock && warehouse is null)
            {
                throw ApiException.Validation(Field("warehouseId"), PurchasingErrorCodes.WarehouseRequired);
            }

            if (l.WarehouseId is { } lineWarehouse && lineWarehouse != r.WarehouseId)
            {
                await lookups.WarehouseAsync(lineWarehouse, company.Id, ct, Field("warehouseId"));
            }

            if (l.AccountId is { } accountId)
            {
                await lookups.AccountAsync(accountId, company.Id, ct, Field("accountId"));
            }

            if (l.DiscountPercent is < 0 or > 100)
            {
                throw ApiException.Validation(Field("discountPercent"), "OUT_OF_RANGE");
            }

            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var price = await access.WritablePriceAsync(l.UnitPrice, previous?.UnitPrice, Field("unitPrice"), ct);
            var source = previous?.PriceSource ?? PriceSource.Manual;
            if (price is null && item is not null && await prices.DefaultAsync(vendor.Id, item, unitId!.Value, currency, l.Quantity, r.DocumentDate, ct) is { } found)
            {
                price = found.UnitPrice;
                source = found.Source;
            }
            else if (l.UnitPrice is not null && previous?.UnitPrice != l.UnitPrice)
            {
                source = PriceSource.Manual;
            }

            if (price is null or < 0)
            {
                throw ApiException.Validation(Field("unitPrice"), price is null ? "REQUIRED" : PurchasingErrorCodes.InvalidPrice);
            }

            var line = new PurchaseOrderLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, ItemId = item?.Id, Description = PurchasingText.Trim(l.Description, 300),
                AccountId = l.AccountId, UnitId = unitId, Quantity = l.Quantity, BaseQuantity = baseQuantity, UnitPrice = price.Value, DiscountPercent = l.DiscountPercent,
                TaxCategoryId = l.TaxCategoryId ?? item?.TaxCategoryId, TaxCodeIds = DocumentLines.Codes(l.TaxCodeIds), WithholdingTaxCodeId = l.WithholdingTaxCodeId,
                NoWithholding = l.NoWithholding, WarehouseId = isStock ? warehouse : l.WarehouseId, ExpectedDate = l.ExpectedDate ?? r.ExpectedDate, IsStock = isStock,
                PriceSource = source, CostCenterId = l.CostCenterId, ProjectId = l.ProjectId,
                RootLineId = previous?.RootLineId ?? Guid.Empty, RequestLineId = previous?.RequestLineId, RfqLineId = previous?.RfqLineId, RfqQuoteId = previous?.RfqQuoteId,
            };
            if (line.RootLineId == Guid.Empty)
            {
                line.RootLineId = line.Id;
            }

            doc.Lines.Add(line);
            db.OrderLines.Add(line);
        }

        await CalculateAsync(doc, items, ct);
    }

    /// <summary>Taxes, line nets and totals (document currency), and the total in base currency for the approval rules.</summary>
    public async Task CalculateAsync(PurchaseOrder doc, IReadOnlyDictionary<Guid, ItemInfo> items, CancellationToken ct)
    {
        var (result, taxed) = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.VendorId, doc.PricesIncludeTax,
            doc.Lines.Select(l => new TaxableLine(l.Id.ToString(), l.Quantity, l.UnitPrice, l.DiscountPercent, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds),
                l.WithholdingTaxCodeId, l.NoWithholding, l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, !l.IsStock)).ToList(), true, ct);
        foreach (var l in doc.Lines)
        {
            var t = taxed[l.Id.ToString()];
            l.NetAmount = t.Net;
            l.TaxAmount = t.Tax;
            l.WithholdingAmount = t.Withholding;
        }

        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        var decimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Total, doc.ExchangeRate, decimals);
    }

    /// <summary>A draft order from a released request (Copy From), its lines linked to the request's.</summary>
    public async Task<PurchaseOrder> FromRequestAsync(PurchaseRequest request, OrderFromRequestBody r, RequestService requests, CancellationToken ct)
    {
        RequestService.EnsureReleased(request);
        var remaining = await requests.RemainingAsync(request, null, ct);
        var items = await lookups.ItemsAsync(request.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var picked = RequestService.Pick(remaining, r.Lines, id => request.Lines.First(l => l.Id == id),
            l => l.ItemId is { } id && items.TryGetValue(id, out var item) ? item.Unit(l.UnitId)?.Factor ?? 1m : 1m);
        var doc = new PurchaseOrder { TypeKey = PurchasingDocumentTypes.Order, RequestId = request.Id };
        await ApplyAsync(doc, new SaveOrderBody(r.DocumentDate, r.VendorId, request.BranchId,
            picked.Select(p => new SaveOrderLine(p.Quantity, p.Line.ItemId, p.Line.Description, p.Line.UnitId, WarehouseId: p.Line.WarehouseId ?? request.WarehouseId,
                ExpectedDate: p.Line.NeededBy ?? request.NeededBy, CostCenterId: request.CostCenterId)).ToList(),
            r.CurrencyCode, r.ExchangeRate, r.WarehouseId ?? request.WarehouseId, ExpectedDate: r.ExpectedDate ?? request.NeededBy,
            Description: r.Description ?? request.Description, Reference: request.Number), ct);
        for (var i = 0; i < doc.Lines.Count; i++)
        {
            doc.Lines[i].RequestLineId = picked[i].Line.Id;
            if (picked[i].Line.EstimatedUnitPrice is not null && doc.Lines[i].PriceSource == PriceSource.Manual)
            {
                doc.Lines[i].PriceSource = PriceSource.Request;
            }

            links.LinkLine(PurchasingDocumentTypes.Request, request.Id, picked[i].Line.Id, doc.TypeKey, doc.Id, doc.Lines[i].Id, picked[i].BaseQuantity);
        }

        links.Link(PurchasingDocumentTypes.Request, request.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Orders.Add(doc);
        return doc;
    }

    public async Task<IReadOnlyDictionary<Guid, OrderLineProgressDto>> ProgressAsync(PurchaseOrder doc, CancellationToken ct)
    {
        var p = await progress.OrderLinesAsync(doc.Lines.Select(l => l.RootLineId).ToList(), ct: ct);
        var company = await lookups.CompanyAsync(doc.CompanyId, ct);
        var today = PurchasingText.Today(time, company?.TimeZone);
        return doc.Lines.ToDictionary(l => l.Id, l =>
        {
            var x = p.GetValueOrDefault(l.RootLineId) ?? LineProgress.None;
            var remaining = doc.Status == DocumentStatus.Posted ? QuantityChain.Remaining(l.BaseQuantity, x.NetReceived, x.Closed) : 0;
            return new OrderLineProgressDto(l.Id, l.RootLineId, l.LineNo, l.BaseQuantity, x.NetReceived, x.Rejected, x.Returned, x.Billed, x.Closed, remaining,
                remaining > 0 && l.ExpectedDate is { } expected && expected < today);
        });
    }

    /// <summary>An approved order that was not released goes back to draft: whatever changes, it is approved again (P3 rules).</summary>
    public async Task ReopenAsync(PurchaseOrder doc, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Approved)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "reopen" });
        }

        doc.Status = DocumentStatus.Draft;
        doc.SubmittedBy = doc.ApprovedBy = null;
        doc.SubmittedAt = doc.ApprovedAt = null;
        await db.SaveChangesAsync(ct);
        await activity.AddAsync(doc.TypeKey, doc.Id, "reopened", new { by = user.UserId }, ct);
    }

    /// <summary>
    /// A released order changes through a revision: a draft copy with the same number and an <c>-R{n}</c> suffix, edited, approved again and
    /// posted, which supersedes this version. Only one revision may be pending at a time.
    /// </summary>
    public async Task<PurchaseOrder> ReviseAsync(PurchaseOrder doc, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "revise" });
        }

        if (await db.Orders.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(o => o.RevisionOfId == doc.Id && o.DeletedAt == null && o.Status != DocumentStatus.Cancelled
                                                                                      && o.Status != DocumentStatus.Posted, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.RevisionPending);
        }

        var root = doc.RootOrderId == doc.Id ? doc : await db.Orders.AsNoTracking().FirstAsync(o => o.Id == doc.RootOrderId, ct);
        var count = await db.Orders.IgnoreQueryFilters([QueryFilters.SoftDelete]).CountAsync(o => o.RootOrderId == doc.RootOrderId && o.Id != doc.RootOrderId, ct);
        var revision = new PurchaseOrder
        {
            TypeKey = doc.TypeKey, Number = $"{root.Number}-R{count + 1}", Revision = doc.Revision + 1, RootOrderId = doc.RootOrderId, RevisionOfId = doc.Id,
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, VendorId = doc.VendorId, PartnerGroupId = doc.PartnerGroupId, DocumentDate = doc.DocumentDate,
            CurrencyCode = doc.CurrencyCode, ExchangeRate = doc.ExchangeRate, WarehouseId = doc.WarehouseId, PaymentTermId = doc.PaymentTermId, ExpectedDate = doc.ExpectedDate,
            VendorReference = doc.VendorReference, PricesIncludeTax = doc.PricesIncludeTax, Description = doc.Description, RequestId = doc.RequestId, RfqId = doc.RfqId,
            Reference = doc.Reference, Notes = doc.Notes, NetTotal = doc.NetTotal, TaxTotal = doc.TaxTotal, WithholdingTotal = doc.WithholdingTotal, Total = doc.Total,
            TotalBase = doc.TotalBase,
        };
        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            revision.Lines.Add(new PurchaseOrderLine
            {
                DocumentId = revision.Id, LineNo = l.LineNo, RootLineId = l.RootLineId, ItemId = l.ItemId, Description = l.Description, AccountId = l.AccountId, UnitId = l.UnitId,
                Quantity = l.Quantity, BaseQuantity = l.BaseQuantity, UnitPrice = l.UnitPrice, DiscountPercent = l.DiscountPercent, NetAmount = l.NetAmount, TaxAmount = l.TaxAmount,
                WithholdingAmount = l.WithholdingAmount, TaxCategoryId = l.TaxCategoryId, TaxCodeIds = l.TaxCodeIds, WithholdingTaxCodeId = l.WithholdingTaxCodeId,
                NoWithholding = l.NoWithholding, WarehouseId = l.WarehouseId, ExpectedDate = l.ExpectedDate, IsStock = l.IsStock, PriceSource = l.PriceSource,
                RequestLineId = l.RequestLineId, RfqLineId = l.RfqLineId, RfqQuoteId = l.RfqQuoteId, CostCenterId = l.CostCenterId, ProjectId = l.ProjectId,
            });
        }

        revision.DraftReference = await numbering.NextDraftReferenceAsync(revision.TypeKey, ct);
        db.Orders.Add(revision);
        links.Link(doc.TypeKey, doc.Id, revision.TypeKey, revision.Id, DocumentLinkKind.Related);
        return revision;
    }

    /// <summary>Closes released lines short with a reason: what is still expected of them is released (P10 expected receipts).</summary>
    public async Task CloseAsync(PurchaseOrder doc, CloseOrderBody r, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "close" });
        }

        if (string.IsNullOrWhiteSpace(r.Reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        var lines = r.LineIds is null ? doc.Lines.ToList() : r.LineIds.Select(id => doc.Lines.FirstOrDefault(l => l.Id == id) ?? throw ApiException.Validation("lineIds", PurchasingErrorCodes.LineNotFound)).ToList();
        var state = await ProgressAsync(doc, ct);
        var closed = 0;
        foreach (var l in lines)
        {
            var left = state[l.Id].Remaining;
            if (left <= 0)
            {
                continue;
            }

            db.Closures.Add(new OrderLineClosure { RootOrderId = doc.RootOrderId, RootLineId = l.RootLineId, ClosedBaseQuantity = left, Reason = PurchasingText.Trim(r.Reason, 500) });
            if (l.IsStock)
            {
                await commitments.ReleaseAsync(PurchasingDocumentTypes.Order, doc.RootOrderId, l.RootLineId.ToString(), ct);
            }

            closed++;
        }

        if (closed == 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingRemaining);
        }

        await db.SaveChangesAsync(ct);
        await activity.AddAsync(doc.TypeKey, doc.Id, "closed", new { reason = r.Reason.Trim(), lines = closed }, ct);
    }
}

/// <summary>
/// Releasing and cancelling orders. Releasing registers each stock line's expected receipt (P10, keyed by the first version's line so receipts of
/// any revision consume it); a revision supersedes the version it revises (cancelled with the reason, its request and RFQ links moved over) and
/// re-sets what is still expected. Cancelling a released order (no receipt or bill on it) releases what was expected.
/// </summary>
public sealed class OrderPosting(PurchasingDbContext db, PurchasingProgress progress, IStockCommitments commitments, IDocumentLinks links, ICurrentUser user, TimeProvider time)
{
    public async Task PostAsync(PurchaseOrder doc, CancellationToken ct)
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

        var state = await progress.OrderLinesAsync(doc.Lines.Select(l => l.RootLineId).ToList(), ct: ct);
        if (doc.RevisionOfId is { } previousId)
        {
            var previous = await db.Orders.Include(o => o.Lines).FirstAsync(o => o.Id == previousId, ct);
            if (previous.Status != DocumentStatus.Posted)
            {
                throw ApiException.Conflict(PurchasingErrorCodes.OrderSuperseded, details: new { order = previous.DisplayNumber, status = previous.Status.ToString() });
            }

            // A revision may not order less than was received or billed, nor drop a line that was.
            foreach (var old in previous.Lines)
            {
                var p = state.GetValueOrDefault(old.RootLineId) ?? LineProgress.None;
                var line = doc.Lines.FirstOrDefault(l => l.RootLineId == old.RootLineId);
                var used = Math.Max(p.NetReceived, p.Billed);
                if ((line?.BaseQuantity ?? 0) < used)
                {
                    throw ApiException.Conflict(PurchasingErrorCodes.OrderHasReceipts, details: new { line = old.LineNo, received = p.NetReceived, billed = p.Billed });
                }
            }

            previous.Status = DocumentStatus.Cancelled;
            previous.CancelledAt = time.GetUtcNow();
            previous.CancelledBy = user.UserId;
            previous.CancellationReason = $"عُدِّل بـ {doc.Number} | Revised by {doc.Number}";
            foreach (var removed in previous.Lines.Where(o => doc.Lines.All(l => l.RootLineId != o.RootLineId)))
            {
                await commitments.ReleaseAsync(PurchasingDocumentTypes.Order, doc.RootOrderId, removed.RootLineId.ToString(), ct);
            }

            // The request and RFQ lines it was copied from now count against the revision.
            await links.ClearLineLinksAsync(previous.Id, ct);
            foreach (var l in doc.Lines)
            {
                if (l.RequestLineId is { } requestLine && doc.RequestId is { } requestId)
                {
                    links.LinkLine(PurchasingDocumentTypes.Request, requestId, requestLine, doc.TypeKey, doc.Id, l.Id, l.BaseQuantity);
                }

                if (l.RfqLineId is { } rfqLine && doc.RfqId is { } rfqId)
                {
                    links.LinkLine(PurchasingDocumentTypes.Rfq, rfqId, rfqLine, doc.TypeKey, doc.Id, l.Id, l.BaseQuantity);
                }
            }

            if (doc.RequestId is { } request)
            {
                links.Link(PurchasingDocumentTypes.Request, request, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
            }

            if (doc.RfqId is { } rfq)
            {
                links.Link(PurchasingDocumentTypes.Rfq, rfq, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
            }
        }

        foreach (var l in doc.Lines.Where(l => l.IsStock && l.ItemId is not null))
        {
            var closed = (state.GetValueOrDefault(l.RootLineId) ?? LineProgress.None).Closed;
            await commitments.ExpectAsync(new CommitmentRequest
            {
                ItemId = l.ItemId!.Value, WarehouseId = l.WarehouseId!.Value, SourceType = PurchasingDocumentTypes.Order, SourceId = doc.RootOrderId,
                SourceLineKey = l.RootLineId.ToString(), SourceNumber = doc.Number, Quantity = Math.Max(l.BaseQuantity - closed, 0), Date = l.ExpectedDate ?? doc.ExpectedDate,
            }, ct);
        }
    }

    private async Task ReverseAsync(PurchaseOrder reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == originalId, ct);
        var state = await progress.OrderLinesAsync(original.Lines.Select(l => l.RootLineId).ToList(), ct: ct);
        if (state.Values.Any(p => p.Received > 0 || p.Billed > 0)
            || await db.Receipts.AnyAsync(r => r.RootOrderId == original.RootOrderId && r.Status != DocumentStatus.Cancelled && r.DeletedAt == null && r.ReversalOfId == null, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.OrderHasReceipts, "Receipts or bills were made from the order: cancel them first, or close the order short.");
        }

        await commitments.ReleaseAsync(PurchasingDocumentTypes.Order, original.RootOrderId, ct: ct);
    }
}
