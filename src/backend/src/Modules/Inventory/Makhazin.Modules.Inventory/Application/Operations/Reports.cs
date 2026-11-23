using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

public sealed record SlowMovingRow(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, string UnitCode, decimal Quantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? Value, DateOnly? LastOutbound, int? DaysSinceOutbound, DateOnly? LastReceipt);

/// <summary>Items with stock and no outbound movement (sales, POS, internal use, consumption) for <see cref="Days"/> days (SPEC §5.7 "أصناف راكدة").</summary>
public sealed record SlowMovingReport(Guid CompanyId, DateOnly AsOf, int Days, Guid? WarehouseId, IReadOnlyList<SlowMovingRow> Rows, decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalValue);

public sealed record AgingBucket(string Key, int FromDays, int? ToDays);

public sealed record StockAgingRow(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, decimal Quantity, IReadOnlyList<decimal> Quantities,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] IReadOnlyList<decimal>? Values, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? Value,
    DateOnly? OldestReceipt);

/// <summary>
/// Stock aging (SPEC §5.7 "أعمار المخزون"): the quantity on hand at a date is matched to the latest receipts going back in time (quantities in FIFO
/// order whatever the costing method, per batch for batch items), and each part is aged from its receipt's date into the buckets. Values are
/// the quantities at the item's average cost at the date (ADR 0011 §7).
/// </summary>
public sealed record StockAgingReport(Guid CompanyId, DateOnly AsOf, Guid? WarehouseId, IReadOnlyList<AgingBucket> Buckets, IReadOnlyList<StockAgingRow> Rows,
    IReadOnlyList<decimal> TotalQuantities, [property: SensitiveField(Permissions.Sensitive.ViewCost)] IReadOnlyList<decimal>? TotalValues);

public sealed record InTransitRow(Guid TransferId, string? Number, DateOnly ShippedOn, int Days, Guid FromWarehouseId, string FromWarehouseCode, Guid ToWarehouseId,
    string ToWarehouseCode, Guid ItemId, string ItemCode, string ItemName, string? BatchNumber, string? SerialNumber, decimal Shipped, decimal Arrived, decimal InTransit,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? Value);

/// <summary>Transfers shipped through In Transit and not (fully) received at a date (SPEC §5.7), with their exact value in transit.</summary>
public sealed record InTransitReport(Guid CompanyId, DateOnly AsOf, IReadOnlyList<InTransitRow> Rows, decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalValue);

public sealed record TraceMovement(long EntryNumber, DateOnly Date, StockMovementKind Kind, decimal Quantity, Guid WarehouseId, string WarehouseCode, string LocationCode,
    string SourceType, Guid SourceId, string? SourceNumber, Guid? PartnerId, string? PartnerName, string? SerialNumber, bool IsReversal);

public sealed record TraceParty(Guid PartnerId, string Code, string NameAr, string NameEn, decimal Quantity, DateOnly FirstDate, DateOnly LastDate, IReadOnlyList<string> Documents);

public sealed record TraceStock(Guid WarehouseId, string WarehouseCode, Guid LocationId, string LocationCode, LocationKind LocationKind, string? SerialNumber, decimal Quantity);

/// <summary>
/// Batch (or serial) traceability, vendor to customer (SPEC §5.7 "تتبع تشغيلة من المورد للعميل", recalls): every movement of the batch with its
/// document and partner, the vendors it came from, the customers it went to (returns netted), and where it is now.
/// </summary>
public sealed record TraceabilityReport(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, string? BatchNumber, DateOnly? ExpiryDate, string? SerialNumber,
    decimal Received, decimal Delivered, IReadOnlyList<TraceParty> Vendors, IReadOnlyList<TraceParty> Customers, IReadOnlyList<TraceStock> OnHand,
    IReadOnlyList<TraceMovement> Movements);

/// <summary>The P10 inventory reports (SPEC §5.7), in the user's warehouses, with costs only for <c>sensitive.viewCost</c>.</summary>
public sealed class OperationsReports(InventoryDbContext db, InventoryAccess access, IPartnerDirectory partners, IOrganizationDirectory organization, TimeProvider time)
{
    private static readonly StockMovementKind[] Demand = [StockMovementKind.Sale, StockMovementKind.Pos, StockMovementKind.InternalIssue, StockMovementKind.Consumption];

    private static readonly StockMovementKind[] Arrivals =
        [StockMovementKind.Purchase, StockMovementKind.Opening, StockMovementKind.Production, StockMovementKind.SaleReturn, StockMovementKind.CountAdjustment, StockMovementKind.Adjustment];

    public static readonly int[] DefaultBuckets = [30, 60, 90, 180, 365];

    private async Task<(CompanyInfo Company, List<Guid> Warehouses)> ScopeAsync(Guid companyId, Guid? warehouseId, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        if (warehouseId is { } w)
        {
            var warehouse = await access.RequireVisibleAsync(w, ct);
            return warehouse.CompanyId == company.Id ? (company, [warehouse.Id]) : throw ApiException.NotFound(InventoryErrorCodes.WarehouseNotFound);
        }

        var ids = await (await access.WarehousesAsync(db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]), ct)).Where(x => x.CompanyId == company.Id)
            .Select(x => x.Id).ToListAsync(ct);
        return (company, ids);
    }

    private async Task<Dictionary<Guid, decimal>> UnitCostsAsync(Guid companyId, IReadOnlyCollection<Guid> itemIds, DateOnly asOf, CancellationToken ct)
    {
        var quantities = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == companyId && itemIds.Contains(e.ItemId) && e.PostingDate <= asOf)
            .GroupBy(e => e.ItemId).Select(g => new { g.Key, Q = g.Sum(e => e.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Q, ct);
        var values = await db.ValueEntries.AsNoTracking().Where(v => v.CompanyId == companyId && itemIds.Contains(v.ItemId) && v.PostingDate <= asOf)
            .GroupBy(v => v.ItemId).Select(g => new { g.Key, V = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.V, ct);
        return itemIds.ToDictionary(i => i, i => quantities.GetValueOrDefault(i) is var q && q > 0
            ? Math.Round(values.GetValueOrDefault(i) / q, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : 0m);
    }

    public async Task<SlowMovingReport> SlowMovingAsync(Guid companyId, int? days, DateOnly? asOf, Guid? warehouseId, CancellationToken ct)
    {
        var (company, warehouses) = await ScopeAsync(companyId, warehouseId, ct);
        var date = asOf ?? InventoryText.Today(time, company.TimeZone);
        var horizon = Math.Clamp(days ?? 90, 1, 3650);
        var onHand = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == company.Id && warehouses.Contains(e.WarehouseId) && e.PostingDate <= date)
            .GroupBy(e => e.ItemId).Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).Where(x => x.Quantity > 0).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        var itemIds = onHand.Keys.ToList();
        var lastOut = await db.StockEntries.AsNoTracking()
            .Where(e => e.CompanyId == company.Id && warehouses.Contains(e.WarehouseId) && itemIds.Contains(e.ItemId) && e.Quantity < 0 && e.PostingDate <= date
                        && Demand.Contains(e.Kind) && e.ReversalOfId == null)
            .GroupBy(e => e.ItemId).Select(g => new { g.Key, Last = g.Max(e => e.PostingDate) }).ToDictionaryAsync(x => x.Key, x => x.Last, ct);
        var lastIn = await db.StockEntries.AsNoTracking()
            .Where(e => e.CompanyId == company.Id && warehouses.Contains(e.WarehouseId) && itemIds.Contains(e.ItemId) && e.Quantity > 0 && e.PostingDate <= date && Arrivals.Contains(e.Kind))
            .GroupBy(e => e.ItemId).Select(g => new { g.Key, Last = g.Max(e => e.PostingDate) }).ToDictionaryAsync(x => x.Key, x => x.Last, ct);
        var slow = itemIds.Where(i => !lastOut.TryGetValue(i, out var last) || date.DayNumber - last.DayNumber > horizon).ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => slow.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var units = await db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).ToDictionaryAsync(u => u.Id, u => u.Code, ct);
        var seesCost = await access.SeesCostAsync(ct);
        var costs = seesCost ? await UnitCostsAsync(company.Id, slow, date, ct) : new Dictionary<Guid, decimal>();
        var rows = slow.Select(i =>
            {
                var item = items[i];
                var last = lastOut.TryGetValue(i, out var l) ? l : (DateOnly?)null;
                return new SlowMovingRow(i, item.Code, item.NameAr, item.NameEn, units.GetValueOrDefault(item.BaseUnitId) ?? "", onHand[i],
                    seesCost ? Math.Round(onHand[i] * costs.GetValueOrDefault(i), 2, MidpointRounding.AwayFromZero) : null, last, last is { } d ? date.DayNumber - d.DayNumber : null,
                    lastIn.TryGetValue(i, out var r) ? r : null);
            })
            .OrderBy(r => r.LastOutbound is null ? 0 : 1).ThenBy(r => r.LastOutbound).ThenBy(r => r.ItemCode).ToList();
        return new SlowMovingReport(company.Id, date, horizon, warehouseId, rows, rows.Sum(r => r.Quantity), seesCost ? rows.Sum(r => r.Value ?? 0) : null);
    }

    public async Task<StockAgingReport> AgingAsync(Guid companyId, DateOnly? asOf, Guid? warehouseId, IReadOnlyList<int>? bucketDays, CancellationToken ct)
    {
        var (company, warehouses) = await ScopeAsync(companyId, warehouseId, ct);
        var date = asOf ?? InventoryText.Today(time, company.TimeZone);
        var limits = (bucketDays is { Count: > 0 } ? bucketDays : DefaultBuckets).Where(d => d > 0).Distinct().Order().Take(10).ToList();
        var buckets = new List<AgingBucket>();
        var from = 0;
        foreach (var limit in limits)
        {
            buckets.Add(new AgingBucket($"{from}-{limit}", from, limit));
            from = limit + 1;
        }

        buckets.Add(new AgingBucket($"{from}+", from, null));
        var onHand = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == company.Id && warehouses.Contains(e.WarehouseId) && e.PostingDate <= date)
            .GroupBy(e => new { e.ItemId, e.BatchId }).Select(g => new { g.Key.ItemId, g.Key.BatchId, Quantity = g.Sum(e => e.Quantity) }).Where(x => x.Quantity > 0).ToListAsync(ct);
        var itemIds = onHand.Select(x => x.ItemId).Distinct().Take(50_000).ToList();

        // Arrivals into the scope; transfers count only when one warehouse is asked for (into it, from another warehouse).
        var single = warehouseId is not null;
        var receipts = await db.StockEntries.AsNoTracking()
            .Where(e => e.CompanyId == company.Id && warehouses.Contains(e.WarehouseId) && itemIds.Contains(e.ItemId) && e.Quantity > 0 && e.PostingDate <= date
                        && e.ReversalOfId == null && (Arrivals.Contains(e.Kind) || (single && e.Kind == StockMovementKind.Transfer)))
            .Select(e => new { e.ItemId, e.BatchId, e.PostingDate, e.Quantity, e.EntryNumber }).ToListAsync(ct);
        var byKey = receipts.ToLookup(r => (r.ItemId, r.BatchId));
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var seesCost = await access.SeesCostAsync(ct);
        var costs = seesCost ? await UnitCostsAsync(company.Id, itemIds, date, ct) : new Dictionary<Guid, decimal>();
        var rows = new List<StockAgingRow>();
        foreach (var byItem in onHand.Where(x => items.ContainsKey(x.ItemId)).GroupBy(x => x.ItemId))
        {
            var quantities = new decimal[buckets.Count];
            DateOnly? oldest = null;
            foreach (var part in byItem)
            {
                var left = part.Quantity;
                foreach (var r in byKey[(part.ItemId, part.BatchId)].OrderByDescending(r => r.PostingDate).ThenByDescending(r => r.EntryNumber))
                {
                    if (left <= 0)
                    {
                        break;
                    }

                    var take = Math.Min(left, r.Quantity);
                    quantities[Bucket(buckets, date.DayNumber - r.PostingDate.DayNumber)] += take;
                    oldest = oldest is { } o && o < r.PostingDate ? o : r.PostingDate;
                    left -= take;
                }

                if (left > 0)
                {
                    // More on hand than its arrivals show (stock moved in by a transfer, or a back-dated history): the oldest bucket.
                    quantities[^1] += left;
                }
            }

            var item = items[byItem.Key];
            var unitCost = costs.GetValueOrDefault(byItem.Key);
            var values = seesCost ? quantities.Select(q => Math.Round(q * unitCost, 2, MidpointRounding.AwayFromZero)).ToList() : null;
            rows.Add(new StockAgingRow(item.Id, item.Code, item.NameAr, item.NameEn, quantities.Sum(), quantities, values, values?.Sum(), oldest));
        }

        rows = rows.OrderBy(r => r.ItemCode).ToList();
        var totals = Enumerable.Range(0, buckets.Count).Select(i => rows.Sum(r => r.Quantities[i])).ToList();
        return new StockAgingReport(company.Id, date, warehouseId, buckets, rows, totals, seesCost ? Enumerable.Range(0, buckets.Count).Select(i => rows.Sum(r => r.Values![i])).ToList() : null);
    }

    private static int Bucket(IReadOnlyList<AgingBucket> buckets, int age)
    {
        for (var i = 0; i < buckets.Count; i++)
        {
            if (buckets[i].ToDays is null || age <= buckets[i].ToDays)
            {
                return i;
            }
        }

        return buckets.Count - 1;
    }

    public async Task<InTransitReport> InTransitAsync(Guid companyId, DateOnly? asOf, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var date = asOf ?? InventoryText.Today(time, company.TimeZone);
        var visible = await access.VisibleIdsAsync(ct);
        var transfers = await db.Transfers.AsNoTracking()
            .Where(t => t.CompanyId == company.Id && t.UseInTransit && t.ReversalOfId == null && (t.Status == DocumentStatus.Posted || t.Status == DocumentStatus.Cancelled)
                        && (visible.Contains(t.FromWarehouseId) || visible.Contains(t.ToWarehouseId)))
            .ToListAsync(ct);
        var ids = transfers.Select(t => t.Id).ToList();
        var transit = await db.Locations.AsNoTracking().Where(l => l.Kind == LocationKind.InTransit).Select(l => l.Id).ToListAsync(ct);
        var entries = await db.StockEntries.AsNoTracking()
            .Where(e => e.SourceType == InventoryDocumentTypes.Transfer && ids.Contains(e.SourceId) && transit.Contains(e.LocationId) && e.PostingDate <= date)
            .Select(e => new { e.Id, e.SourceId, e.ItemId, e.BatchId, e.SerialId, e.Quantity }).ToListAsync(ct);
        // A cancelled transfer's mirror entries are under its reversal: its own net goes back to zero only with them.
        var reversals = await db.Transfers.AsNoTracking().Where(t => t.ReversalOfId != null && ids.Contains(t.ReversalOfId.Value)).ToDictionaryAsync(t => t.Id, t => t.ReversalOfId!.Value, ct);
        var reversalIds = reversals.Keys.ToList();
        var mirrors = await db.StockEntries.AsNoTracking()
            .Where(e => e.SourceType == InventoryDocumentTypes.Transfer && reversalIds.Contains(e.SourceId) && transit.Contains(e.LocationId) && e.PostingDate <= date)
            .Select(e => new { e.Id, SourceId = e.SourceId, e.ItemId, e.BatchId, e.SerialId, e.Quantity }).ToListAsync(ct);
        var all = entries.Concat(mirrors.Select(m => new { m.Id, SourceId = reversals[m.SourceId], m.ItemId, m.BatchId, m.SerialId, m.Quantity })).ToList();
        var entryIds = all.Select(e => e.Id).ToList();
        var seesCost = await access.SeesCostAsync(ct);
        var values = seesCost
            ? await db.ValueEntries.AsNoTracking().Where(v => entryIds.Contains(v.StockEntryId) && v.PostingDate <= date).GroupBy(v => v.StockEntryId)
                .Select(g => new { g.Key, V = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.V, ct)
            : new Dictionary<Guid, decimal>();
        var warehouseIds = transfers.SelectMany(t => new[] { t.FromWarehouseId, t.ToWarehouseId }).Distinct().ToList();
        var warehouses = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, w => w.Code, ct);
        var itemIds = all.Select(e => e.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var batchIds = all.Where(e => e.BatchId != null).Select(e => e.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Number, ct);
        var serialIds = all.Where(e => e.SerialId != null).Select(e => e.SerialId!.Value).Distinct().ToList();
        var serials = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        var byTransfer = transfers.ToDictionary(t => t.Id);
        var rows = all.GroupBy(e => (e.SourceId, e.ItemId, e.BatchId, e.SerialId))
            .Select(g =>
            {
                var t = byTransfer[g.Key.SourceId];
                var inTransit = g.Sum(e => e.Quantity);
                return new InTransitRow(t.Id, t.Number, t.DocumentDate, date.DayNumber - t.DocumentDate.DayNumber, t.FromWarehouseId, warehouses.GetValueOrDefault(t.FromWarehouseId) ?? "",
                    t.ToWarehouseId, warehouses.GetValueOrDefault(t.ToWarehouseId) ?? "", g.Key.ItemId, items[g.Key.ItemId].Code, items[g.Key.ItemId].NameAr,
                    g.Key.BatchId is { } b ? batches.GetValueOrDefault(b) : null, g.Key.SerialId is { } s ? serials.GetValueOrDefault(s) : null,
                    g.Where(e => e.Quantity > 0).Sum(e => e.Quantity), -g.Where(e => e.Quantity < 0).Sum(e => e.Quantity), inTransit,
                    seesCost ? g.Sum(e => values.GetValueOrDefault(e.Id)) : null);
            })
            .Where(r => r.InTransit > 0).OrderBy(r => r.ShippedOn).ThenBy(r => r.Number).ThenBy(r => r.ItemCode).ToList();
        return new InTransitReport(company.Id, date, rows, rows.Sum(r => r.InTransit), seesCost ? rows.Sum(r => r.Value ?? 0) : null);
    }

    public async Task<TraceabilityReport> TraceAsync(Guid itemId, string? batchNumber, string? serialNumber, CancellationToken ct)
    {
        var item = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(i => i.Id == itemId, ct)
                   ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        var visible = await access.VisibleIdsAsync(ct);
        IQueryable<StockEntry> query;
        Batch? batch = null;
        SerialNumber? serial = null;
        if (TrackingNumbers.Normalize(serialNumber) is { } s)
        {
            serial = await db.Serials.AsNoTracking().FirstOrDefaultAsync(x => x.ItemId == item.Id && x.Number == s, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.SerialNotInStock);
            query = db.StockEntries.AsNoTracking().Where(e => e.SerialId == serial.Id);
            batch = serial.BatchId is { } b ? await db.Batches.AsNoTracking().FirstOrDefaultAsync(x => x.Id == b, ct) : null;
        }
        else if (TrackingNumbers.Normalize(batchNumber) is { } n)
        {
            batch = await db.Batches.AsNoTracking().FirstOrDefaultAsync(x => x.ItemId == item.Id && x.Number == n, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.BatchNotFound);
            query = db.StockEntries.AsNoTracking().Where(e => e.BatchId == batch.Id);
        }
        else
        {
            throw ApiException.Validation("batchNumber", "REQUIRED");
        }

        var entries = await query.Where(e => e.ItemId == item.Id && visible.Contains(e.WarehouseId)).OrderBy(e => e.PostingDate).ThenBy(e => e.EntryNumber).Take(20_000).ToListAsync(ct);
        if (entries.Count == 0)
        {
            throw ApiException.NotFound(batch is null ? InventoryErrorCodes.SerialNotInStock : InventoryErrorCodes.BatchNotFound);
        }

        var partnerIds = entries.Where(e => e.PartnerId != null).Select(e => e.PartnerId!.Value).Distinct().ToList();
        var parties = partnerIds.Count > 0 ? await partners.FindManyAsync(partnerIds, ct) : new Dictionary<Guid, PartnerInfo>();
        var warehouseIds = entries.Select(e => e.WarehouseId).Distinct().ToList();
        var warehouses = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, w => w.Code, ct);
        var locationIds = entries.Select(e => e.LocationId).Distinct().ToList();
        var locations = await db.Locations.AsNoTracking().Where(l => locationIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, ct);
        var serialIds = entries.Where(e => e.SerialId != null).Select(e => e.SerialId!.Value).Distinct().ToList();
        var serials = await db.Serials.AsNoTracking().Where(x => serialIds.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Number, ct);
        var movements = entries.Select(e => new TraceMovement(e.EntryNumber, e.PostingDate, e.Kind, e.Quantity, e.WarehouseId, warehouses.GetValueOrDefault(e.WarehouseId) ?? "",
            locations.TryGetValue(e.LocationId, out var l) ? l.Code : "", e.SourceType, e.SourceId, e.SourceNumber, e.PartnerId,
            e.PartnerId is { } p && parties.TryGetValue(p, out var party) ? party.NameAr : null, e.SerialId is { } sid ? serials.GetValueOrDefault(sid) : null,
            e.ReversalOfId is not null)).ToList();

        // Vendors: what was received from them (less what went back); customers: what was delivered to them (less their returns).
        List<TraceParty> Parties(StockMovementKind[] kinds, int sign) => entries
            .Where(e => e.PartnerId is not null && kinds.Contains(e.Kind))
            .GroupBy(e => e.PartnerId!.Value)
            .Select(g =>
            {
                var info = parties.GetValueOrDefault(g.Key);
                return new TraceParty(g.Key, info?.Code ?? "", info?.NameAr ?? "", info?.NameEn ?? "", sign * g.Sum(e => e.Quantity), g.Min(e => e.PostingDate), g.Max(e => e.PostingDate),
                    g.Select(e => e.SourceNumber ?? e.SourceType).Distinct().Take(50).ToList());
            })
            .Where(x => x.Quantity != 0).OrderBy(x => x.FirstDate).ToList();

        var vendors = Parties([StockMovementKind.Purchase, StockMovementKind.PurchaseReturn], 1);
        var customers = Parties([StockMovementKind.Sale, StockMovementKind.Pos, StockMovementKind.SaleReturn], -1);
        var onHand = entries.GroupBy(e => (e.WarehouseId, e.LocationId, e.SerialId)).Select(g => (g.Key, Quantity: g.Sum(e => e.Quantity))).Where(x => x.Quantity > 0)
            .Select(x => new TraceStock(x.Key.WarehouseId, warehouses.GetValueOrDefault(x.Key.WarehouseId) ?? "", x.Key.LocationId,
                locations.TryGetValue(x.Key.LocationId, out var loc) ? loc.Code : "", locations.TryGetValue(x.Key.LocationId, out var k) ? k.Kind : LocationKind.Default,
                x.Key.SerialId is { } sid ? serials.GetValueOrDefault(sid) : null, x.Quantity)).ToList();
        return new TraceabilityReport(item.Id, item.Code, item.NameAr, item.NameEn, batch?.Number, batch?.ExpiryDate, serial?.Number,
            entries.Where(e => e.Kind is StockMovementKind.Purchase or StockMovementKind.Opening or StockMovementKind.Production).Sum(e => e.Quantity),
            -entries.Where(e => e.Kind is StockMovementKind.Sale or StockMovementKind.Pos or StockMovementKind.SaleReturn).Sum(e => e.Quantity),
            vendors, customers, onHand, movements);
    }
}

/// <summary>The P10 reports as export tables (Excel and PDF).</summary>
internal static class OperationsReportTables
{
    private static string T(bool arabic, string ar, string en) => arabic ? ar : en;

    public static ExportTable SlowMoving(SlowMovingReport r, bool arabic, bool costs) => new("inv.slowMoving", "الأصناف الراكدة", "Slow-moving items",
        [
            new("item", "الصنف", "Item"), new("quantity", "الكمية", "Quantity", ListFieldType.Number), new("unit", "الوحدة", "Unit"),
            new("lastOutbound", "آخر صرف", "Last outbound", ListFieldType.Date), new("days", "أيام بلا حركة", "Days idle", ListFieldType.Number),
            new("lastReceipt", "آخر وارد", "Last receipt", ListFieldType.Date),
            .. costs ? new ExportColumn[] { new("value", "القيمة", "Value", ListFieldType.Money) } : [],
        ],
        r.Rows.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["item"] = $"{x.ItemCode} · {(arabic ? x.ItemNameAr : x.ItemNameEn)}", ["quantity"] = x.Quantity, ["unit"] = x.UnitCode, ["lastOutbound"] = x.LastOutbound,
            ["days"] = x.DaysSinceOutbound, ["lastReceipt"] = x.LastReceipt, ["value"] = costs ? x.Value : null,
        }).ToList(),
        $"{r.AsOf:yyyy-MM-dd} · {r.Days}", $"{r.AsOf:yyyy-MM-dd} · {r.Days}");

    public static ExportTable Aging(StockAgingReport r, bool arabic, bool costs) => new("inv.stockAging", "أعمار المخزون", "Stock aging",
        [
            new("item", "الصنف", "Item"), new("quantity", "الكمية", "Quantity", ListFieldType.Number),
            .. r.Buckets.Select(b => new ExportColumn("b" + b.Key, b.Key + T(arabic, " يوم", " days"), b.Key + " days", ListFieldType.Number)),
            .. costs ? new ExportColumn[] { new("value", "القيمة", "Value", ListFieldType.Money) } : [],
        ],
        r.Rows.Select(x =>
        {
            var row = new Dictionary<string, object?> { ["item"] = $"{x.ItemCode} · {(arabic ? x.ItemNameAr : x.ItemNameEn)}", ["quantity"] = x.Quantity, ["value"] = costs ? x.Value : null };
            for (var i = 0; i < r.Buckets.Count; i++)
            {
                row["b" + r.Buckets[i].Key] = x.Quantities[i];
            }

            return (IReadOnlyDictionary<string, object?>)row;
        }).ToList(),
        $"{r.AsOf:yyyy-MM-dd}", $"{r.AsOf:yyyy-MM-dd}");

    public static ExportTable InTransit(InTransitReport r, bool arabic, bool costs) => new("inv.inTransit", "تحويلات في الطريق", "Transfers in transit",
        [
            new("number", "التحويل", "Transfer"), new("shipped", "تاريخ الشحن", "Shipped", ListFieldType.Date), new("days", "الأيام", "Days", ListFieldType.Number),
            new("route", "من ← إلى", "From → to"), new("item", "الصنف", "Item"), new("batch", "التشغيلة / المسلسل", "Batch / serial"),
            new("inTransit", "في الطريق", "In transit", ListFieldType.Number),
            .. costs ? new ExportColumn[] { new("value", "القيمة", "Value", ListFieldType.Money) } : [],
        ],
        r.Rows.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["number"] = x.Number, ["shipped"] = x.ShippedOn, ["days"] = x.Days, ["route"] = $"{x.FromWarehouseCode} → {x.ToWarehouseCode}", ["item"] = $"{x.ItemCode} · {x.ItemName}",
            ["batch"] = x.SerialNumber ?? x.BatchNumber, ["inTransit"] = x.InTransit, ["value"] = costs ? x.Value : null,
        }).ToList(),
        $"{r.AsOf:yyyy-MM-dd}", $"{r.AsOf:yyyy-MM-dd}");

    public static ExportTable Trace(TraceabilityReport r, bool arabic) => new("inv.traceability", "تتبع التشغيلة", "Batch traceability",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date), new("document", "المستند", "Document"), new("kind", "الحركة", "Movement"),
            new("warehouse", "المخزن", "Warehouse"), new("partner", "العميل / المورد", "Customer / vendor"), new("serial", "المسلسل", "Serial"),
            new("quantity", "الكمية", "Quantity", ListFieldType.Number),
        ],
        r.Movements.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["date"] = x.Date, ["document"] = x.SourceNumber ?? x.SourceType, ["kind"] = x.Kind.ToString(), ["warehouse"] = $"{x.WarehouseCode} / {x.LocationCode}",
            ["partner"] = x.PartnerName, ["serial"] = x.SerialNumber, ["quantity"] = x.Quantity,
        }).ToList(),
        $"{r.ItemCode} · {r.BatchNumber ?? r.SerialNumber}", $"{r.ItemCode} · {r.BatchNumber ?? r.SerialNumber}");
}
