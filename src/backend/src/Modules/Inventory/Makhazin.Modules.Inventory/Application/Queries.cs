using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;

using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>
/// Stock queries for other modules and the screens. "Now" reads the derived balances (one indexed lookup); "as of a date" sums the stock
/// entries up to it (indexed by item, warehouse and date). No data scope is applied here: callers decide what to show.
/// </summary>
internal sealed class StockQueries(InventoryDbContext db) : IStockQueries
{
    public async Task<IReadOnlyList<StockBalanceInfo>> OnHandAsync(StockQuery q, CancellationToken ct = default)
    {

        if (q.AsOf is { } asOf)
        {
            var entries = db.StockEntries.AsNoTracking().Where(e => e.PostingDate <= asOf);
            if (q.CompanyId is { } c)
            {
                entries = entries.Where(e => e.CompanyId == c);
            }

            if (q.ItemId is { } i)
            {
                entries = entries.Where(e => e.ItemId == i);
            }

            if (q.ItemIds is { Count: > 0 } itemIds)
            {
                var ids = itemIds.Distinct().ToList();
                entries = entries.Where(e => ids.Contains(e.ItemId));
            }

            if (q.WarehouseId is { } w)
            {
                entries = entries.Where(e => e.WarehouseId == w);
            }

            if (q.LocationId is { } l)
            {
                entries = entries.Where(e => e.LocationId == l);
            }

            if (q.BatchId is { } b)
            {
                entries = entries.Where(e => e.BatchId == b);
            }

            var sums = await entries.GroupBy(e => new { e.CompanyId, e.ItemId, e.WarehouseId, e.LocationId, e.BatchId })
                .Select(g => new { g.Key.CompanyId, g.Key.ItemId, g.Key.WarehouseId, g.Key.LocationId, g.Key.BatchId, Quantity = g.Sum(e => e.Quantity) })
                .ToListAsync(ct);
            return await DecorateAsync(sums.Select(s => (s.CompanyId, s.ItemId, s.WarehouseId, s.LocationId, s.BatchId, s.Quantity)), q, ct);
        }

        var balances = db.Balances.AsNoTracking();
        if (q.CompanyId is { } company)
        {
            balances = balances.Where(b => b.CompanyId == company);
        }

        if (q.ItemId is { } item)
        {
            balances = balances.Where(b => b.ItemId == item);
        }

        if (q.ItemIds is { Count: > 0 } items)
        {
            var ids = items.Distinct().ToList();
            balances = balances.Where(b => ids.Contains(b.ItemId));
        }

        if (q.WarehouseId is { } warehouse)
        {
            balances = balances.Where(b => b.WarehouseId == warehouse);
        }

        if (q.LocationId is { } location)
        {
            balances = balances.Where(b => b.LocationId == location);
        }

        if (q.BatchId is { } batch)
        {
            balances = balances.Where(b => b.BatchId == batch);
        }

        var rows = await balances.Select(b => new { b.CompanyId, b.ItemId, b.WarehouseId, b.LocationId, b.BatchId, b.Quantity }).ToListAsync(ct);
        return await DecorateAsync(rows.Select(s => (s.CompanyId, s.ItemId, s.WarehouseId, s.LocationId, s.BatchId, s.Quantity)), q, ct);
    }

    public async Task<decimal> AvailableAsync(Guid itemId, Guid warehouseId, Guid? locationId = null, Guid? batchId = null, bool includeIncoming = true,
        CancellationToken ct = default)
    {
        var query = from b in db.Balances.AsNoTracking()
                    join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                    where b.ItemId == itemId && b.WarehouseId == warehouseId && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                    select b;
        if (locationId is { } location)
        {
            query = query.Where(b => b.LocationId == location);
        }

        if (batchId is { } batch)
        {
            query = query.Where(b => b.BatchId == batch);
        }

        var onHand = await query.SumAsync(b => (decimal?)b.Quantity, ct) ?? 0;

        // P10: less the open reservations (of that batch only, for a batch or a location), plus the expected receipts for the whole warehouse.
        var whole = locationId is null && batchId is null;
        var commitments = await db.Commitments.AsNoTracking()
            .Where(c => c.ItemId == itemId && c.WarehouseId == warehouseId && c.Status == CommitmentStatus.Open
                        && (whole ? c.Kind == CommitmentKind.Reservation || includeIncoming : c.Kind == CommitmentKind.Reservation && c.BatchId != null && c.BatchId == batchId))
            .GroupBy(c => c.Kind).Select(g => new { g.Key, Quantity = g.Sum(c => c.Quantity) }).ToListAsync(ct);
        return onHand - commitments.Where(c => c.Key == CommitmentKind.Reservation).Sum(c => c.Quantity)
                      + commitments.Where(c => c.Key == CommitmentKind.Incoming).Sum(c => c.Quantity);
    }

    public async Task<IReadOnlyList<BatchInfo>> BatchesAsync(Guid itemId, Guid? warehouseId = null, bool inStockOnly = false, CancellationToken ct = default)
    {
        var batches = await db.Batches.AsNoTracking().Where(b => b.ItemId == itemId).ToListAsync(ct);
        var onHand = await db.Balances.AsNoTracking().Where(b => b.ItemId == itemId && b.BatchId != null && (warehouseId == null || b.WarehouseId == warehouseId))
            .GroupBy(b => b.BatchId!.Value).Select(g => new { g.Key, Quantity = g.Sum(b => b.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        return batches.Select(b => ToInfo(b, onHand.GetValueOrDefault(b.Id))).Where(b => !inStockOnly || b.OnHand > 0)
            .OrderBy(b => b.ExpiryDate is null).ThenBy(b => b.ExpiryDate).ThenBy(b => b.Number).ToList();
    }

    public async Task<BatchInfo?> FindBatchAsync(Guid itemId, string number, CancellationToken ct = default)
    {
        var n = TrackingNumbers.Normalize(number);
        var batch = await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.ItemId == itemId && b.Number == n, ct);
        if (batch is null)
        {
            return null;
        }

        var onHand = await db.Balances.AsNoTracking().Where(b => b.BatchId == batch.Id).SumAsync(b => (decimal?)b.Quantity, ct) ?? 0;
        return ToInfo(batch, onHand);
    }

    public async Task<SerialInfo?> FindSerialAsync(Guid itemId, string number, CancellationToken ct = default)
    {
        var n = TrackingNumbers.Normalize(number);
        return (await db.Serials.AsNoTracking().FirstOrDefaultAsync(s => s.ItemId == itemId && s.Number == n, ct))?.ToInfo();
    }

    public async Task<IReadOnlyList<SerialInfo>> SerialsAsync(Guid itemId, Guid? warehouseId = null, bool inStockOnly = true, CancellationToken ct = default) =>
        (await db.Serials.AsNoTracking().Where(s => s.ItemId == itemId && (warehouseId == null || s.WarehouseId == warehouseId)
                                                    && (!inStockOnly || s.Status == SerialStatus.InStock)).OrderBy(s => s.Number).ToListAsync(ct))
        .Select(s => s.ToInfo()).ToList();

    public async Task<(IReadOnlyList<BatchAllocation> Allocations, decimal Short)> SuggestBatchesAsync(Guid itemId, Guid warehouseId, decimal baseQuantity, DateOnly date,
        Guid? locationId = null, CancellationToken ct = default)
    {
        var rows = await (from b in db.Balances.AsNoTracking()
                          join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                          join batch in db.Batches.AsNoTracking() on b.BatchId equals batch.Id
                          where b.ItemId == itemId && b.WarehouseId == warehouseId && b.Quantity > 0 && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                                && (locationId == null || b.LocationId == locationId)
                          select new FefoCandidate(batch.Id, batch.Number, batch.ExpiryDate, b.Quantity, b.LocationId)).ToListAsync(ct);
        return Fefo.Allocate(rows, baseQuantity, date);
    }

    public async Task<ItemCostInfo> CostAsync(Guid companyId, Guid itemId, DateOnly? asOf = null, CancellationToken ct = default)
    {
        var method = (await db.ItemCosts.AsNoTracking().Where(c => c.CompanyId == companyId && c.ItemId == itemId).Select(c => (CostingMethod?)c.Method).FirstOrDefaultAsync(ct))
                     ?? CostingMethod.Average;
        var entries = db.StockEntries.AsNoTracking().Where(e => e.CompanyId == companyId && e.ItemId == itemId);
        var values = db.ValueEntries.AsNoTracking().Where(v => v.CompanyId == companyId && v.ItemId == itemId);
        if (asOf is { } date)
        {
            entries = entries.Where(e => e.PostingDate <= date);
            values = values.Where(v => v.PostingDate <= date);
        }

        var quantity = await entries.SumAsync(e => (decimal?)e.Quantity, ct) ?? 0;
        var value = await values.SumAsync(v => (decimal?)v.CostAmount, ct) ?? 0;
        return new ItemCostInfo(companyId, itemId, method, quantity, value,
            quantity > 0 ? Math.Round(value / quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : 0, asOf);
    }

    private async Task<IReadOnlyList<StockBalanceInfo>> DecorateAsync(IEnumerable<(Guid CompanyId, Guid ItemId, Guid WarehouseId, Guid LocationId, Guid? BatchId, decimal Quantity)> rows,
        StockQuery q, CancellationToken ct)
    {
        var list = rows.Where(r => q.IncludeZero || r.Quantity != 0).ToList();
        var locationIds = list.Select(r => r.LocationId).Distinct().ToList();
        var kinds = await db.Locations.AsNoTracking().Where(l => locationIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, l => l.Kind, ct);
        var batchIds = list.Where(r => r.BatchId is not null).Select(r => r.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, ct);
        return list.Select(r =>
            {
                var batch = r.BatchId is { } b ? batches.GetValueOrDefault(b) : null;
                return new StockBalanceInfo(r.CompanyId, r.ItemId, r.WarehouseId, r.LocationId, kinds.GetValueOrDefault(r.LocationId), r.BatchId, batch?.Number, batch?.ExpiryDate,
                    r.Quantity);
            })
            .Where(r => !q.AvailableOnly || LocationKinds.IsAvailable(r.LocationKind))
            .ToList();
    }

    private static BatchInfo ToInfo(Batch b, decimal onHand) => new(b.Id, b.ItemId, b.Number, b.ProductionDate, b.ExpiryDate, b.VendorBatchNumber, onHand);
}

/// <summary>A difference between a derived table and the ledger.</summary>
public sealed record IntegrityIssue(string Table, Guid ItemId, Guid? LocationId, Guid? BatchId, decimal Ledger, decimal Derived);

/// <summary>
/// The derived tables are rebuildable from the ledger (ADR 0010 §2): the check compares balances, serials and item costs with the stock
/// and value entries; the rebuild recomputes them (the cost pool by a full replay of every item).
/// </summary>
public sealed class StockIntegrity(InventoryDbContext db, CostingService costing, IExchangeRates rates)
{
    public async Task<IReadOnlyList<IntegrityIssue>> CheckAsync(CancellationToken ct)
    {
        var issues = new List<IntegrityIssue>();
        var ledger = await db.StockEntries.AsNoTracking().GroupBy(e => new { e.LocationId, e.ItemId, e.BatchId })
            .Select(g => new { g.Key.LocationId, g.Key.ItemId, g.Key.BatchId, Quantity = g.Sum(e => e.Quantity) }).ToListAsync(ct);
        var derived = await db.Balances.AsNoTracking().ToListAsync(ct);
        var byKey = derived.ToDictionary(b => (b.LocationId, b.ItemId, b.BatchId), b => b.Quantity);
        foreach (var l in ledger)
        {
            var d = byKey.GetValueOrDefault((l.LocationId, l.ItemId, l.BatchId));
            if (d != l.Quantity)
            {
                issues.Add(new IntegrityIssue("Balances", l.ItemId, l.LocationId, l.BatchId, l.Quantity, d));
            }

            byKey.Remove((l.LocationId, l.ItemId, l.BatchId));
        }

        issues.AddRange(byKey.Where(x => x.Value != 0).Select(x => new IntegrityIssue("Balances", x.Key.ItemId, x.Key.LocationId, x.Key.BatchId, 0, x.Value)));

        // The cost pool holds the value entries, less what the issues waiting for stock were provisionally valued at.
        var values = await db.ValueEntries.AsNoTracking().GroupBy(v => new { v.CompanyId, v.ItemId }).Select(g => new { g.Key.CompanyId, g.Key.ItemId, Value = g.Sum(v => v.CostAmount) })
            .ToDictionaryAsync(x => (x.CompanyId, x.ItemId), x => x.Value, ct);
        var quantities = await db.StockEntries.AsNoTracking().GroupBy(e => new { e.CompanyId, e.ItemId }).Select(g => new { g.Key.CompanyId, g.Key.ItemId, Quantity = g.Sum(e => e.Quantity) })
            .ToDictionaryAsync(x => (x.CompanyId, x.ItemId), x => x.Quantity, ct);
        var deficits = await db.CostLayers.AsNoTracking().Where(l => l.Kind == CostLayerKind.Deficit).GroupBy(l => new { l.CompanyId, l.ItemId })
            .Select(g => new { g.Key.CompanyId, g.Key.ItemId, Quantity = g.Sum(l => l.Quantity), Value = g.Sum(l => l.Value) }).ToDictionaryAsync(x => (x.CompanyId, x.ItemId), ct);
        foreach (var c in await db.ItemCosts.AsNoTracking().ToListAsync(ct))
        {
            var deficit = deficits.GetValueOrDefault((c.CompanyId, c.ItemId));
            var quantity = quantities.GetValueOrDefault((c.CompanyId, c.ItemId));
            var value = values.GetValueOrDefault((c.CompanyId, c.ItemId));
            if (c.Quantity - (deficit?.Quantity ?? 0) != quantity)
            {
                issues.Add(new IntegrityIssue("ItemCosts.Quantity", c.ItemId, null, null, quantity, c.Quantity - (deficit?.Quantity ?? 0)));
            }

            if (c.Value - (deficit?.Value ?? 0) != value)
            {
                issues.Add(new IntegrityIssue("ItemCosts.Value", c.ItemId, null, null, value, c.Value - (deficit?.Value ?? 0)));
            }
        }

        var lastSerialEntries = await db.StockEntries.AsNoTracking().Where(e => e.SerialId != null).GroupBy(e => e.SerialId!.Value)
            .Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        foreach (var s in await db.Serials.AsNoTracking().ToListAsync(ct))
        {
            var inStock = lastSerialEntries.GetValueOrDefault(s.Id) > 0;
            if (inStock != (s.Status == SerialStatus.InStock))
            {
                issues.Add(new IntegrityIssue("Serials", s.ItemId, s.LocationId, s.BatchId, inStock ? 1 : 0, s.Status == SerialStatus.InStock ? 1 : 0));
            }
        }

        return issues;
    }

    /// <summary>Recomputes the balances, the serials' status and every item's cost pool from the ledger. Run in a transaction.</summary>
    public async Task<int> RebuildAsync(CancellationToken ct)
    {
        await db.Balances.ExecuteDeleteAsync(ct);
        var sums = await db.StockEntries.AsNoTracking().GroupBy(e => new { e.CompanyId, e.WarehouseId, e.LocationId, e.ItemId, e.BatchId })
            .Select(g => new { g.Key.CompanyId, g.Key.WarehouseId, g.Key.LocationId, g.Key.ItemId, g.Key.BatchId, Quantity = g.Sum(e => e.Quantity), Last = g.Max(e => e.PostingDate) })
            .ToListAsync(ct);
        foreach (var s in sums)
        {
            db.Balances.Add(new StockBalance
            {
                CompanyId = s.CompanyId, WarehouseId = s.WarehouseId, LocationId = s.LocationId, ItemId = s.ItemId, BatchId = s.BatchId, Quantity = s.Quantity, LastDate = s.Last,
            });
        }

        foreach (var serial in await db.Serials.ToListAsync(ct))
        {
            var last = await db.StockEntries.AsNoTracking().Where(e => e.SerialId == serial.Id).OrderByDescending(e => e.PostingDate).ThenByDescending(e => e.EntryNumber)
                .FirstOrDefaultAsync(ct);
            var inStock = await db.StockEntries.Where(e => e.SerialId == serial.Id).SumAsync(e => e.Quantity, ct) > 0;
            serial.Status = inStock ? SerialStatus.InStock : SerialStatus.Issued;
            if (last is not null)
            {
                serial.CompanyId = last.CompanyId;
                serial.WarehouseId = last.WarehouseId;
                serial.LocationId = last.LocationId;
                serial.LastEntryId = last.Id;
            }
        }

        await db.SaveChangesAsync(ct);
        var rebuilt = 0;
        foreach (var row in await db.ItemCosts.ToListAsync(ct))
        {
            var decimals = await rates.DecimalsAsync(await rates.BaseCurrencyAsync(row.CompanyId, ct), ct);
            row.Quantity = 0;
            row.Value = 0;
            row.LastUnitCost = 0;
            row.LastDate = null;
            row.SliceCount = 0;
            await db.CostLayers.Where(l => l.CompanyId == row.CompanyId && l.ItemId == row.ItemId).ExecuteDeleteAsync(ct);
            var first = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == row.CompanyId && e.ItemId == row.ItemId)
                .OrderBy(e => e.PostingDate).Select(e => (DateOnly?)e.PostingDate).FirstOrDefaultAsync(ct);
            if (first is null)
            {
                continue;
            }

            // A full replay (a late cost of zero on nothing forces the window): the plan's end pool is the ledger's.
            var plan = await costing.PlanAsync(row, row.Method, [], new Dictionary<Guid, decimal> { [Guid.Empty] = 0 }, decimals, ct);
            row.Quantity = plan.Replay.End.Quantity;
            row.Value = plan.Replay.End.Value;
            row.LastUnitCost = plan.Replay.End.LastUnitCost;
            row.LastDate = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == row.CompanyId && e.ItemId == row.ItemId).MaxAsync(e => e.PostingDate, ct);
            var seq = 0;
            foreach (var l in plan.Replay.End.Layers)
            {
                db.CostLayers.Add(new CostLayer { CompanyId = row.CompanyId, ItemId = row.ItemId, Kind = CostLayerKind.Layer, Sequence = seq++, EntryId = l.EntryId, Quantity = l.Quantity, Value = l.Value });
            }

            foreach (var d in plan.Replay.End.Deficits)
            {
                db.CostLayers.Add(new CostLayer { CompanyId = row.CompanyId, ItemId = row.ItemId, Kind = CostLayerKind.Deficit, Sequence = seq++, EntryId = d.EntryId, Quantity = d.Quantity, Value = d.Value });
            }

            row.SliceCount = plan.Replay.End.Layers.Count + plan.Replay.End.Deficits.Count;
            row.Version++;
            rebuilt++;
        }

        await db.SaveChangesAsync(ct);
        return rebuilt;
    }
}
