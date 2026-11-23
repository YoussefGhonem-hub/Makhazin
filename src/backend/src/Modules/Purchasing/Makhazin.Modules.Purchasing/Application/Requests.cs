using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record SaveRequestLine(
    decimal Quantity,
    Guid? ItemId = null,
    string? Description = null,
    Guid? UnitId = null,
    Guid? SuggestedVendorId = null,
    Guid? WarehouseId = null,
    DateOnly? NeededBy = null,
    decimal? EstimatedUnitPrice = null,
    Guid? Id = null);

public sealed record SaveRequestBody(
    DateOnly DocumentDate,
    Guid BranchId,
    IReadOnlyList<SaveRequestLine> Lines,
    Guid? WarehouseId = null,
    DateOnly? NeededBy = null,
    Guid? CostCenterId = null,
    Guid? RequesterId = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>A line of a source document and what is left of it (base units: the item's base unit, or the line's quantity for free text).</summary>
public sealed record RemainingLine(Guid LineId, int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal BaseQuantity, decimal Taken,
    decimal Remaining);

/// <summary>Copy From: a line of the source and the quantity to take, in the source line's unit (0 or omitted: all that remains).</summary>
public sealed record CopyLine(Guid LineId, decimal Quantity = 0);

/// <summary>
/// Purchase requests (SPEC §6 "طلب شراء داخلي من أي قسم، أو تلقائي من حد إعادة الطلب"): lines of items (or free text) with a quantity, a unit,
/// a suggested vendor and a date. Released (posted) requests are copied into RFQs and orders, up to what remains of each line (Core links).
/// </summary>
public sealed class RequestService(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, IDocumentLinks links, IDocumentNumbering numbering)
{
    public const int MaxLines = 500;

    public async Task ApplyAsync(PurchaseRequest doc, SaveRequestBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        if (r.WarehouseId is { } warehouseId)
        {
            await lookups.WarehouseAsync(warehouseId, company.Id, ct);
        }

        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = company.BaseCurrency;
        doc.ExchangeRate = 1m;
        doc.WarehouseId = r.WarehouseId;
        doc.NeededBy = r.NeededBy;
        doc.CostCenterId = r.CostCenterId;
        doc.RequesterId = r.RequesterId ?? doc.RequesterId;
        doc.Description = PurchasingText.Trim(r.Description, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);

        var items = await lookups.ItemsAsync(r.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.RequestLines.RemoveRange(doc.Lines);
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
            if (l.SuggestedVendorId is { } vendorId)
            {
                await lookups.VendorAsync(vendorId, ct, Field("suggestedVendorId"));
            }

            if (l.WarehouseId is { } lineWarehouse && lineWarehouse != r.WarehouseId)
            {
                await lookups.WarehouseAsync(lineWarehouse, company.Id, ct, Field("warehouseId"));
            }

            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new PurchaseRequestLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, ItemId = item?.Id, Description = PurchasingText.Trim(l.Description, 300),
                UnitId = unitId, Quantity = l.Quantity, BaseQuantity = baseQuantity, SuggestedVendorId = l.SuggestedVendorId, WarehouseId = l.WarehouseId,
                NeededBy = l.NeededBy, SuggestionId = previous?.SuggestionId,
                EstimatedUnitPrice = await access.WritablePriceAsync(l.EstimatedUnitPrice, previous?.EstimatedUnitPrice, Field("estimatedUnitPrice"), ct),
            };
            doc.Lines.Add(line);
            db.RequestLines.Add(line);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.EstimatedAmount = PurchasingText.Round(doc.Lines.Sum(l => (l.EstimatedUnitPrice ?? 0) * l.Quantity));
    }

    /// <summary>What is left of each line: its quantity less what RFQs and orders took (drafts included, cancelled ones freed).</summary>
    public async Task<IReadOnlyList<RemainingLine>> RemainingAsync(PurchaseRequest request, Guid? excluding, CancellationToken ct)
    {
        var taken = await links.TakenQuantitiesAsync(PurchasingDocumentTypes.Request, request.Lines.Select(l => l.Id).ToList(), excluding, ct);
        return request.Lines.OrderBy(l => l.LineNo).Select(l => new RemainingLine(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity,
            taken.GetValueOrDefault(l.Id), QuantityChain.Remaining(l.BaseQuantity, taken.GetValueOrDefault(l.Id)))).ToList();
    }

    /// <summary>The lines to copy: the requested quantities (in the line's unit), else all that remains; never more than remains.</summary>
    public static IReadOnlyList<(T Line, decimal Quantity, decimal BaseQuantity)> Pick<T>(IReadOnlyList<RemainingLine> remaining, IReadOnlyList<CopyLine>? wanted,
        Func<Guid, T> line, Func<T, decimal> factor)
    {
        var result = new List<(T, decimal, decimal)>();
        foreach (var w in wanted ?? remaining.Where(x => x.Remaining > 0).Select(x => new CopyLine(x.LineId)).ToList())
        {
            var left = remaining.FirstOrDefault(x => x.LineId == w.LineId) ?? throw ApiException.Validation("lines", PurchasingErrorCodes.LineNotFound);
            var source = line(w.LineId);
            var f = factor(source);
            var quantity = w.Quantity > 0 ? w.Quantity : UnitConversion.FromBase(left.Remaining, f);
            var baseQuantity = Math.Round(quantity * f, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero);
            if (baseQuantity > left.Remaining)
            {
                throw ApiException.Conflict(CoreErrorCodes.QuantityExceedsRemaining, details: new { line = w.LineId, remaining = UnitConversion.FromBase(left.Remaining, f) });
            }

            if (quantity > 0)
            {
                result.Add((source, quantity, baseQuantity));
            }
        }

        if (result.Count == 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingRemaining);
        }

        return result;
    }

    public static void EnsureReleased(Document source)
    {
        if (source.Status != DocumentStatus.Posted)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.SourceNotReleased, details: new { status = source.Status.ToString(), number = source.DisplayNumber });
        }
    }

    /// <summary>Replenishment suggestions to buy (P10) become request drafts: one per company, branch and warehouse, origin Replenishment.</summary>
    public async Task<IReadOnlyList<ReplenishmentTargetDocument>> FromReplenishmentAsync(IReadOnlyList<ReplenishmentDemand> demands, CancellationToken ct)
    {
        var created = new List<ReplenishmentTargetDocument>();
        foreach (var group in demands.GroupBy(d => (d.CompanyId, d.BranchId, d.WarehouseId)))
        {
            var doc = new PurchaseRequest
            {
                TypeKey = PurchasingDocumentTypes.Request, Origin = RequestOrigin.Replenishment, CompanyId = group.Key.CompanyId, BranchId = group.Key.BranchId,
                WarehouseId = group.Key.WarehouseId, CurrencyCode = await lookups.BaseCurrencyAsync(group.Key.CompanyId, ct), ExchangeRate = 1m,
                DocumentDate = group.Max(d => d.NeededBy) ?? DateOnly.FromDateTime(DateTime.UtcNow), NeededBy = group.Min(d => d.NeededBy),
                Description = "إعادة الطلب | Replenishment",
            };
            var n = 0;
            foreach (var d in group)
            {
                doc.Lines.Add(new PurchaseRequestLine
                {
                    DocumentId = doc.Id, LineNo = ++n, ItemId = d.ItemId, UnitId = d.UnitId, Quantity = d.BaseQuantity, BaseQuantity = d.BaseQuantity,
                    SuggestedVendorId = d.PreferredVendorId, WarehouseId = d.WarehouseId, NeededBy = d.NeededBy, SuggestionId = d.SuggestionId,
                });
            }

            doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
            doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
            db.Requests.Add(doc);
            created.Add(new ReplenishmentTargetDocument(doc.TypeKey, doc.Id, doc.DraftReference, group.Select(d => d.SuggestionId).ToList()));
        }

        await db.SaveChangesAsync(ct);
        return created;
    }
}

/// <summary>
/// P10's hook (ADR 0011): replenishment suggestions to buy become purchase request drafts, in the caller's transaction. While the purchasing
/// module is off for the tenant nothing is created and the suggestions stay recorded.
/// </summary>
internal sealed class ReplenishmentTarget(RequestService requests, IFeatureChecker features) : IReplenishmentTarget
{
    public async Task<IReadOnlyList<ReplenishmentTargetDocument>> CreatePurchaseRequestsAsync(IReadOnlyList<ReplenishmentDemand> demands, CancellationToken ct = default) =>
        demands.Count == 0 || !await features.IsEnabledAsync(PurchasingModule.Key, ct) ? [] : await requests.FromReplenishmentAsync(demands, ct);
}

/// <summary>Other modules' demand (P12, P28, P32) as request drafts (<see cref="IPurchaseRequests"/>).</summary>
internal sealed class PurchaseRequestsContract(
    PurchasingDbContext db,
    RequestService requests,
    PurchasingAccess access,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    IFeatureChecker features,
    TenantDatabase database) : IPurchaseRequests
{
    public async Task<PurchaseDocumentRef> CreateDraftAsync(PurchaseRequestDraft draft, CancellationToken ct = default)
    {
        if (!await features.IsEnabledAsync(PurchasingModule.Key, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await access.DemandAsync(Permissions.Key(PurchasingModule.Requests, PermissionAction.Create), ct);
        return await database.InTransactionAsync(async () =>
        {
            var doc = new PurchaseRequest { TypeKey = PurchasingDocumentTypes.Request, Origin = RequestOrigin.Module, SourceType = draft.SourceType, SourceId = draft.SourceId };
            await requests.ApplyAsync(doc, new SaveRequestBody(draft.Date, draft.BranchId,
                draft.Lines.Select(l => new SaveRequestLine(l.Quantity, l.ItemId, l.Description, l.UnitId, l.SuggestedVendorId, l.WarehouseId, l.NeededBy)).ToList(),
                draft.WarehouseId, draft.NeededBy, draft.CostCenterId, Description: draft.Description, Reference: draft.SourceNumber), ct);
            doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
            db.Requests.Add(doc);
            await db.SaveChangesAsync(ct);
            if (draft.SourceType is { } type && draft.SourceId is { } id)
            {
                links.Link(type, id, doc.TypeKey, doc.Id, DocumentLinkKind.Related);
                await links.SaveChangesAsync(ct);
            }

            return new PurchaseDocumentRef(doc.TypeKey, doc.Id, doc.DisplayNumber, doc.Status);
        }, ct: ct);
    }
}
