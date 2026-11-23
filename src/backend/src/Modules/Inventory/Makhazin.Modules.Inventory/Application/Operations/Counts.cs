using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

public sealed record SaveCountRequest(
    DateOnly DocumentDate,
    Guid WarehouseId,
    CountScope Scope = CountScope.Full,
    IReadOnlyList<Guid>? ScopeIds = null,
    bool IsBlind = false,
    bool UncountedAsZero = true,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>
/// A count entry: the line, or the location, item and batch found (a new line when the book had none there). The quantity is in
/// <see cref="UnitId"/> (null: base unit); serial items count one serial per entry.
/// </summary>
public sealed record CountEntryRequest(
    Guid? LineId = null,
    Guid? ItemId = null,
    Guid? LocationId = null,
    string? BatchNumber = null,
    DateOnly? ExpiryDate = null,
    DateOnly? ProductionDate = null,
    decimal Quantity = 1,
    Guid? UnitId = null,
    CountEntryMode Mode = CountEntryMode.Add,
    string? SerialNumber = null);

/// <summary>A scan while counting: the code (barcode, scale label, GS1 or QR payload with its batch or serial) in a location; the quantity defaults to what the code stands for.</summary>
public sealed record CountScanRequest(string Code, Guid? LocationId = null, decimal? Quantity = null, CountEntryMode Mode = CountEntryMode.Add);

/// <summary>
/// Count sessions (P10, SPEC §5.5, ADR 0011 §3): plan the scope, start (freeze the snapshot), count (scans and typed counts by several
/// counters, recounts), close (the variances), then the P3 approval and posting (the adjustment).
/// </summary>
public sealed class CountService(
    InventoryDbContext db,
    InventoryAccess access,
    CostingService costing,
    IScanResolver scanner,
    IExchangeRates rates,
    TenantDatabase database,
    ICurrentUser user,
    TimeProvider time)
{
    /// <summary>The locations a count covers: stock (default and bins), damaged goods and sales reps' custody. Staging and in-transit stock belongs to flows and transfers.</summary>
    public static readonly LocationKind[] Countable = [LocationKind.Default, LocationKind.Bin, LocationKind.Damaged, LocationKind.SalesRepCustody];

    public async Task ApplyAsync(StockCount count, SaveCountRequest r, CancellationToken ct)
    {
        if (count.Stage != CountStage.Planned)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        var warehouse = await access.RequireVisibleAsync(r.WarehouseId, ct);
        if (!warehouse.IsActive)
        {
            throw ApiException.Validation("warehouseId", InventoryErrorCodes.WarehouseInactive);
        }

        var ids = (r.ScopeIds ?? []).Distinct().ToList();
        if (r.Scope != CountScope.Full && ids.Count == 0)
        {
            throw ApiException.Validation("scopeIds", "REQUIRED");
        }

        var known = r.Scope switch
        {
            CountScope.ItemGroup => await db.Groups.CountAsync(g => ids.Contains(g.Id), ct),
            CountScope.Category => await db.Categories.CountAsync(c => ids.Contains(c.Id), ct),
            CountScope.Location => await db.Locations.CountAsync(l => ids.Contains(l.Id) && l.WarehouseId == warehouse.Id && Countable.Contains(l.Kind), ct),
            CountScope.Items => await db.Items.CountAsync(i => ids.Contains(i.Id), ct),
            _ => 0,
        };
        if (r.Scope != CountScope.Full && known != ids.Count)
        {
            throw ApiException.Validation("scopeIds", InventoryErrorCodes.CountScope);
        }

        if (ids.Count > 100)
        {
            throw ApiException.Validation("scopeIds", "TOO_MANY");
        }

        count.WarehouseId = warehouse.Id;
        count.CompanyId = warehouse.CompanyId;
        count.BranchId = warehouse.BranchId;
        count.DocumentDate = r.DocumentDate;
        count.CurrencyCode = await rates.BaseCurrencyAsync(warehouse.CompanyId, ct);
        count.ExchangeRate = 1m;
        count.Scope = r.Scope;
        count.ScopeIds = r.Scope == CountScope.Full ? null : string.Join(',', ids);
        count.IsBlind = r.IsBlind;
        count.UncountedAsZero = r.UncountedAsZero;
        count.Description = InventoryText.Trim(r.Description, 500);
        count.Reference = InventoryText.Trim(r.Reference, 100);
        count.Notes = InventoryText.Trim(r.Notes, 2000);
    }

    /// <summary>The items a count covers (null: every item; a location count covers every item in its locations).</summary>
    private async Task<HashSet<Guid>?> ScopeItemsAsync(StockCount count, CancellationToken ct)
    {
        var ids = count.ScopeIdList;
        switch (count.Scope)
        {
            case CountScope.ItemGroup:
                return (await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => i.GroupId != null && ids.Contains(i.GroupId.Value)).Select(i => i.Id).ToListAsync(ct)).ToHashSet();
            case CountScope.Category:
            {
                var all = await db.Categories.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Select(c => new { c.Id, c.ParentId }).ToListAsync(ct);
                var tree = ids.ToHashSet();
                for (var added = true; added;)
                {
                    added = false;
                    foreach (var c in all.Where(c => c.ParentId is { } p && tree.Contains(p) && !tree.Contains(c.Id)))
                    {
                        tree.Add(c.Id);
                        added = true;
                    }
                }

                return (await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => i.CategoryId != null && tree.Contains(i.CategoryId.Value)).Select(i => i.Id).ToListAsync(ct))
                    .ToHashSet();
            }

            case CountScope.Items:
                return ids.ToHashSet();
            default:
                return null;
        }
    }

    private async Task<List<StockLocation>> ScopeLocationsAsync(StockCount count, CancellationToken ct)
    {
        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == count.WarehouseId && Countable.Contains(l.Kind)).ToListAsync(ct);
        return count.Scope == CountScope.Location ? locations.Where(l => count.ScopeIdList.Contains(l.Id)).ToList() : locations;
    }

    /// <summary>
    /// Starts counting: the book quantity of every location, item and batch in scope (and the serials in each location) is frozen. The items'
    /// cost rows are locked while the snapshot is read, so no posting of them is half-way through it (ADR 0011 §3).
    /// </summary>
    public Task<StockCount> StartAsync(Guid countId, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var count = await LockAsync(countId, ct);
        count.EnsureEditable();
        if (count.Stage != CountStage.Planned)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        if (await db.Counts.AnyAsync(c => c.Id != count.Id && c.WarehouseId == count.WarehouseId && c.Status == DocumentStatus.Draft && c.Stage != CountStage.Planned
                                          && c.Scope == CountScope.Full, ct) && count.Scope == CountScope.Full)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountOpen, "A full count of the warehouse is already open.");
        }

        var items = await ScopeItemsAsync(count, ct);
        var locations = await ScopeLocationsAsync(count, ct);
        var locationIds = locations.Select(l => l.Id).ToList();
        var stocked = await db.Balances.AsNoTracking().Where(b => b.WarehouseId == count.WarehouseId && locationIds.Contains(b.LocationId) && b.Quantity != 0)
            .Select(b => b.ItemId).Distinct().ToListAsync(ct);
        var itemIds = stocked.Where(i => items is null || items.Contains(i)).ToList();
        if (itemIds.Count > 0)
        {
            var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == count.CompanyId, ct) ?? new InventorySettings();
            var groups = await db.Groups.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(g => g.CostingMethod != null).ToDictionaryAsync(g => g.Id, g => g.CostingMethod!.Value, ct);
            var groupOf = await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => i.GroupId, ct);
            await costing.LockAsync(count.CompanyId, itemIds, id => groupOf.GetValueOrDefault(id) is { } g && groups.TryGetValue(g, out var m) ? m : settings.CostingMethod, ct);
        }

        // Read under the locks: no posting of these items is in flight.
        var balances = await db.Balances.AsNoTracking().Where(b => b.WarehouseId == count.WarehouseId && locationIds.Contains(b.LocationId) && b.Quantity != 0 && itemIds.Contains(b.ItemId))
            .ToListAsync(ct);
        var serialItems = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id) && i.Tracking == ItemTracking.Serial)
            .Select(i => i.Id).ToListAsync(ct);
        var serials = await db.Serials.AsNoTracking().Where(s => serialItems.Contains(s.ItemId) && s.Status == SerialStatus.InStock && s.LocationId != null && locationIds.Contains(s.LocationId.Value))
            .ToListAsync(ct);
        var batchIds = balances.Where(b => b.BatchId != null).Select(b => b.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, ct);
        var codes = locations.ToDictionary(l => l.Id, l => l.Code);
        var n = 0;
        foreach (var b in balances.OrderBy(b => codes.GetValueOrDefault(b.LocationId)).ThenBy(b => b.ItemId))
        {
            var batch = b.BatchId is { } id ? batches.GetValueOrDefault(id) : null;
            var line = new StockCountLine
            {
                DocumentId = count.Id, LineNo = ++n, LocationId = b.LocationId, ItemId = b.ItemId, BatchId = b.BatchId, BatchNumber = batch?.Number, ExpiryDate = batch?.ExpiryDate,
                ProductionDate = batch?.ProductionDate, BookQuantity = b.Quantity, InSnapshot = true,
            };
            if (serialItems.Contains(b.ItemId))
            {
                line.BookSerials = string.Join('\n', serials.Where(s => s.ItemId == b.ItemId && s.LocationId == b.LocationId).Select(s => s.Number).Order(StringComparer.Ordinal));
            }

            count.Lines.Add(line);
            db.CountLines.Add(line);
        }

        count.Stage = CountStage.Counting;
        count.SnapshotAt = time.GetUtcNow();
        count.LineCount = count.Lines.Count;
        await db.SaveChangesAsync(ct);
        return count;
    }, ct: ct);

    /// <summary>Records a count of a line (a new line for an item, batch or location the snapshot did not have, inside the count's scope).</summary>
    public async Task<StockCountLine> AddEntryAsync(Guid countId, CountEntryRequest r, string source, string? code, CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            try
            {
                return await database.InTransactionAsync(() => AddEntryCoreAsync(countId, r, source, code, ct), ct: ct);
            }
            catch (DbUpdateException e) when (attempt == 0 && e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
            {
                // Two counters added the same new line at once: the second one counts on it.
                foreach (var entry in db.ChangeTracker.Entries().Where(x => x.State == EntityState.Added).ToList())
                {
                    entry.State = EntityState.Detached;
                }
            }
        }
    }

    private async Task<StockCountLine> AddEntryCoreAsync(Guid countId, CountEntryRequest r, string source, string? code, CancellationToken ct)
    {
        var count = await CountingAsync(countId, ct);
        StockCountLine? line;
        var item = r.LineId is { } lineId
            ? null
            : await db.Items.AsNoTracking().Include(i => i.Units).FirstOrDefaultAsync(i => i.Id == r.ItemId, ct) ?? throw ApiException.Validation("itemId", InventoryErrorCodes.ItemNotFound);
        if (r.LineId is { } id)
        {
            line = await db.CountLines.FirstOrDefaultAsync(l => l.Id == id && l.DocumentId == count.Id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.CountLineNotFound);
            item = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Include(i => i.Units).FirstAsync(i => i.Id == line.ItemId, ct);
        }
        else
        {
            if (!item!.IsStockable)
            {
                throw ApiException.Validation("itemId", InventoryErrorCodes.ItemNotStockable);
            }

            var scopeItems = await ScopeItemsAsync(count, ct);
            var locations = await ScopeLocationsAsync(count, ct);
            var locationId = r.LocationId ?? locations.FirstOrDefault(l => l.Kind == LocationKind.Default)?.Id;
            if (scopeItems is not null && !scopeItems.Contains(item.Id) || locationId is null || locations.All(l => l.Id != locationId))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.CountScope, details: new { item = item.Code, locationId = r.LocationId });
            }

            var number = TrackingNumbers.Normalize(r.BatchNumber);
            if (item.Tracking == ItemTracking.Batch && number is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired, details: new { item = item.Code });
            }

            if (item.Tracking != ItemTracking.Batch && number is not null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { batch = number });
            }

            Batch? batch = null;
            if (number is not null)
            {
                batch = await db.Batches.FirstOrDefaultAsync(b => b.ItemId == item.Id && b.Number == number, ct);
                if (batch is null)
                {
                    // A batch the books never had: created with its dates, so the surplus posts into it.
                    if (item.HasExpiry && r.ExpiryDate is null)
                    {
                        throw ApiException.BadRequest(InventoryErrorCodes.ExpiryRequired, details: new { batch = number });
                    }

                    batch = new Batch { ItemId = item.Id, Number = number, ExpiryDate = r.ExpiryDate, ProductionDate = r.ProductionDate };
                    db.Batches.Add(batch);
                }
            }

            var batchId = batch?.Id;
            line = await db.CountLines.FirstOrDefaultAsync(l => l.DocumentId == count.Id && l.LocationId == locationId && l.ItemId == item.Id && l.BatchId == batchId, ct);
            if (line is null)
            {
                line = new StockCountLine
                {
                    DocumentId = count.Id, LineNo = await db.CountLines.Where(l => l.DocumentId == count.Id).MaxAsync(l => (int?)l.LineNo, ct) + 1 ?? 1, LocationId = locationId.Value,
                    ItemId = item.Id, BatchId = batch?.Id, BatchNumber = batch?.Number, ExpiryDate = batch?.ExpiryDate, ProductionDate = batch?.ProductionDate, InSnapshot = false,
                };
                db.CountLines.Add(line);
                count.LineCount++;
            }
        }

        var unit = r.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
        if (unit is null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed, details: new { item = item.Code });
        }

        if (r.Quantity < 0 || (r.Mode == CountEntryMode.Add && r.Quantity == 0))
        {
            throw ApiException.Validation("quantity", "MUST_BE_POSITIVE");
        }

        var baseDecimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(u => u.Id == item.BaseUnitId).Select(u => u.Decimals).FirstAsync(ct);
        var quantity = UnitConversion.ToBase(r.Quantity, unit.Factor, baseDecimals);
        var serial = TrackingNumbers.Normalize(r.SerialNumber);
        if (item.Tracking == ItemTracking.Serial)
        {
            if (serial is null && !(r.Mode == CountEntryMode.Set && quantity == 0))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.SerialRequired, details: new { item = item.Code });
            }

            quantity = serial is null ? 0 : 1;
        }
        else if (serial is not null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { serial });
        }

        db.CountEntries.Add(new StockCountEntry
        {
            CountId = count.Id, LineId = line.Id, Round = line.Round, Mode = r.Mode, BaseQuantity = quantity, SerialNumber = serial, Code = InventoryText.Trim(code, 200),
            Source = source, CountedAt = time.GetUtcNow(), CountedBy = user.UserId,
        });
        await db.SaveChangesAsync(ct);
        return line;
    }

    /// <summary>A scan while counting: resolved to item, unit, quantity, batch and serial, then counted on its line.</summary>
    public async Task<(StockCountLine Line, ScanResult Scan)> ScanAsync(Guid countId, CountScanRequest r, CancellationToken ct)
    {
        var count = await CountingAsync(countId, ct);
        var scan = await scanner.ResolveAsync(r.Code, new ScanContext(WarehouseId: count.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ScanNotFound);
        if (scan.Item.Tracking == ItemTracking.Batch && scan.BatchNumber is null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired, "Scan the batch's QR code or label, or type the batch.", new { item = scan.Item.Code });
        }

        decimal quantity;
        Guid? unitId;
        if (r.Quantity is { } typed)
        {
            quantity = typed;
            unitId = scan.Unit.UnitId;
        }
        else
        {
            quantity = scan.BaseQuantity ?? throw ApiException.BadRequest(InventoryErrorCodes.InvalidQuantity, "A price label does not say the quantity: type it.");
            unitId = null;
        }

        var line = await AddEntryAsync(countId, new CountEntryRequest(ItemId: scan.Item.Id, LocationId: r.LocationId, BatchNumber: scan.BatchNumber, ExpiryDate: scan.ExpiryDate,
            ProductionDate: scan.ProductionDate, Quantity: quantity, UnitId: unitId, Mode: r.Mode, SerialNumber: scan.SerialNumber), "scan", r.Code, ct);
        return (line, scan);
    }

    /// <summary>A recount: the line's next round starts, and what was counted before no longer counts.</summary>
    public Task<StockCountLine> RecountAsync(Guid countId, Guid lineId, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var count = await LockAsync(countId, ct);
        count.EnsureEditable();
        if (count.Stage == CountStage.Counted)
        {
            count.Stage = CountStage.Counting;
            count.ClosedAt = null;
        }

        if (count.Stage != CountStage.Counting)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        var line = await db.CountLines.FirstOrDefaultAsync(l => l.Id == lineId && l.DocumentId == count.Id, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.CountLineNotFound);
        line.Round++;
        line.CountedQuantity = null;
        line.CountedAt = null;
        await db.SaveChangesAsync(ct);
        return line;
    }, ct: ct);

    /// <summary>
    /// Closes counting: per line, the counted quantity of its round, the expected quantity when it was counted (the snapshot plus the
    /// movements posted since, up to that moment) and the variance, valued at the current cost. Lines nobody counted are empty, or untouched.
    /// </summary>
    public Task<StockCount> CloseAsync(Guid countId, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var count = await LockAsync(countId, ct);
        count.EnsureEditable();
        if (count.Stage != CountStage.Counting)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        var now = time.GetUtcNow();
        var lines = await db.CountLines.Where(l => l.DocumentId == count.Id).ToListAsync(ct);
        var entries = (await db.CountEntries.AsNoTracking().Where(e => e.CountId == count.Id).ToListAsync(ct)).ToLookup(e => e.LineId);
        var snapshot = count.SnapshotAt ?? now;
        var movements = await db.StockEntries.AsNoTracking().Where(e => e.WarehouseId == count.WarehouseId && e.CreatedAt > snapshot)
            .Select(e => new { e.LocationId, e.ItemId, e.BatchId, e.SerialId, e.Quantity, e.CreatedAt }).ToListAsync(ct);
        var serialIds = movements.Where(m => m.SerialId != null).Select(m => m.SerialId!.Value).Distinct().ToList();
        var serialNumbers = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        var itemIds = lines.Select(l => l.ItemId).Distinct().ToList();
        var tracking = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => i.Tracking, ct);
        var costs = await UnitCostsAsync(count.CompanyId, itemIds, ct);
        var decimals = await rates.DecimalsAsync(count.CurrencyCode, ct);
        count.CountedLines = 0;
        count.ShortageQuantity = count.SurplusQuantity = count.ShortageValue = count.SurplusValue = 0;
        foreach (var line in lines)
        {
            var round = entries[line.Id].Where(e => e.Round == line.Round).ToList();
            var countedAt = round.Count > 0 ? round.Max(e => e.CountedAt) : now;
            var keyMoves = movements.Where(m => m.LocationId == line.LocationId && m.ItemId == line.ItemId && m.BatchId == line.BatchId).ToList();
            if (tracking.GetValueOrDefault(line.ItemId) == ItemTracking.Serial)
            {
                var serialMoves = keyMoves.Where(m => m.SerialId != null).Select(m => (serialNumbers.GetValueOrDefault(m.SerialId!.Value) ?? "", m.Quantity, m.CreatedAt)).ToList();
                var book = StockCountLine.Split(line.BookSerials);
                if (!line.InSnapshot)
                {
                    book = await SerialsAtAsync(line, snapshot, ct);
                }

                var expected = CountMath.ExpectedSerials(book, serialMoves, countedAt);
                IReadOnlyCollection<string>? counted = round.Count > 0
                    ? CountMath.CountedSerials(round.Select(e => (e.Mode, e.SerialNumber, e.CountedAt)))
                    : count.UncountedAsZero ? [] : null;
                line.ExpectedSerials = string.Join('\n', expected);
                line.ExpectedQuantity = expected.Count;
                line.CountedSerials = counted is null ? null : string.Join('\n', counted);
                line.CountedQuantity = counted?.Count;
            }
            else
            {
                var book = line.InSnapshot ? line.BookQuantity : await QuantityAtAsync(line, snapshot, ct);
                line.ExpectedQuantity = CountMath.Expected(book, keyMoves.Select(m => (m.Quantity, m.CreatedAt)), countedAt);
                line.CountedQuantity = CountMath.Counted(round.Select(e => (e.Mode, e.BaseQuantity, e.CountedAt))) ?? (count.UncountedAsZero ? 0 : null);
            }

            line.CountedAt = round.Count > 0 ? countedAt : null;
            line.VarianceQuantity = line.CountedQuantity is { } c ? c - line.ExpectedQuantity : 0;
            line.UnitCost = costs.GetValueOrDefault(line.ItemId);
            line.VarianceValue = Math.Round(line.VarianceQuantity * line.UnitCost, decimals, MidpointRounding.AwayFromZero);
            if (round.Count > 0)
            {
                count.CountedLines++;
            }

            // A serial line can swap serials with no net quantity: its missing ones are a shortage and its extra ones a surplus.
            decimal shortage, surplus;
            if (line.CountedSerials is not null)
            {
                var (missing, extra) = CountMath.SerialVariance(StockCountLine.Split(line.ExpectedSerials), StockCountLine.Split(line.CountedSerials));
                (shortage, surplus) = (missing.Count, extra.Count);
            }
            else
            {
                (shortage, surplus) = (Math.Max(-line.VarianceQuantity, 0), Math.Max(line.VarianceQuantity, 0));
            }

            count.ShortageQuantity += shortage;
            count.SurplusQuantity += surplus;
            count.ShortageValue += Math.Round(shortage * line.UnitCost, decimals, MidpointRounding.AwayFromZero);
            count.SurplusValue += Math.Round(surplus * line.UnitCost, decimals, MidpointRounding.AwayFromZero);
        }

        count.Stage = CountStage.Counted;
        count.ClosedAt = now;
        count.LineCount = lines.Count;
        await db.SaveChangesAsync(ct);
        return count;
    }, ct: ct);

    public Task<StockCount> ReopenAsync(Guid countId, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var count = await LockAsync(countId, ct);
        count.EnsureEditable();
        if (count.Stage != CountStage.Counted)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        count.Stage = CountStage.Counting;
        count.ClosedAt = null;
        await db.SaveChangesAsync(ct);
        return count;
    }, ct: ct);

    /// <summary>The current cost of the items in the company (the pool's average, else the last cost), per base unit.</summary>
    public async Task<Dictionary<Guid, decimal>> UnitCostsAsync(Guid companyId, IReadOnlyCollection<Guid> itemIds, CancellationToken ct) =>
        await db.ItemCosts.AsNoTracking().Where(c => c.CompanyId == companyId && itemIds.Contains(c.ItemId))
            .ToDictionaryAsync(c => c.ItemId, c => c.Quantity > 0 ? Math.Round(c.Value / c.Quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : c.LastUnitCost, ct);

    private async Task<decimal> QuantityAtAsync(StockCountLine line, DateTimeOffset at, CancellationToken ct) =>
        await db.StockEntries.AsNoTracking().Where(e => e.LocationId == line.LocationId && e.ItemId == line.ItemId && e.BatchId == line.BatchId && e.CreatedAt <= at)
            .SumAsync(e => (decimal?)e.Quantity, ct) ?? 0;

    private async Task<IReadOnlyList<string>> SerialsAtAsync(StockCountLine line, DateTimeOffset at, CancellationToken ct)
    {
        var rows = await db.StockEntries.AsNoTracking().Where(e => e.LocationId == line.LocationId && e.ItemId == line.ItemId && e.SerialId != null && e.CreatedAt <= at)
            .GroupBy(e => e.SerialId!.Value).Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).Where(x => x.Quantity > 0).Select(x => x.Key).ToListAsync(ct);
        return await db.Serials.AsNoTracking().Where(s => rows.Contains(s.Id)).Select(s => s.Number).OrderBy(s => s).ToListAsync(ct);
    }

    private async Task<StockCount> CountingAsync(Guid countId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var count = await db.Counts.FirstOrDefaultAsync(c => c.Id == countId && visible.Contains(c.WarehouseId), ct) ?? throw ApiException.NotFound();
        count.EnsureEditable();
        if (count.Stage != CountStage.Counting)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, details: new { stage = count.Stage.ToString() });
        }

        return count;
    }

    private async Task<StockCount> LockAsync(Guid countId, CancellationToken ct)
    {
        var count = await db.FindForUpdateAsync<StockCount>(countId, ct);
        if (count is null || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(count.WarehouseId, ct))
        {
            throw ApiException.NotFound();
        }

        await db.Entry(count).Collection(c => c.Lines).LoadAsync(ct);
        return count;
    }
}

/// <summary>
/// Posting a closed count (P10, ADR 0011 §3): per line, the variance becomes an adjustment through the stock ledger — a shortage leaves at the
/// current cost (Inventory differences against Inventory), a surplus comes in at the current cost (Inventory against Inventory differences);
/// a serial counted in the wrong location is moved there; a serial missing leaves (if it is still there). Large counts post in chunks of
/// steps <c>adjust:1</c>, <c>adjust:2</c>... Cancelling mirrors them at their cost.
/// </summary>
internal sealed class CountPosting(InventoryDbContext db, IStockLedger stock, IJournalPoster poster, IGeneralLedger ledger, CountService counts, IExchangeRates rates)
{
    private const int Chunk = 900;

    public async Task PostAsync(StockCount doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Stage != CountStage.Counted)
        {
            throw ApiException.Conflict(InventoryErrorCodes.CountStage, "Close the counting before posting the count.", new { stage = doc.Stage.ToString() });
        }

        var lines = doc.Lines.Where(HasVariance).OrderBy(l => l.LineNo).ToList();
        var itemIds = lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var costs = await counts.UnitCostsAsync(doc.CompanyId, itemIds, ct);
        var decimals = await rates.DecimalsAsync(doc.CurrencyCode, ct);
        var stockLines = new List<StockLineRequest>();
        foreach (var l in lines)
        {
            var item = items[l.ItemId];
            var key = l.Id.ToString();
            var common = new StockLineRequest
            {
                Key = key, ItemId = l.ItemId, WarehouseId = doc.WarehouseId, LocationId = l.LocationId, Direction = StockDirection.Out, Quantity = 1,
                Kind = StockMovementKind.CountAdjustment, BatchNumber = l.BatchNumber, CounterPurpose = PostingPurposes.InventoryDifferences, AllowExpiredBatch = true,
                Description = $"تسوية جرد {doc.Number} | Count adjustment {doc.Number}",
            };
            if (item.Tracking == ItemTracking.Serial)
            {
                var (missing, extra) = CountMath.SerialVariance(StockCountLine.Split(l.ExpectedSerials), StockCountLine.Split(l.CountedSerials));
                var known = await db.Serials.AsNoTracking().Where(s => s.ItemId == l.ItemId && (missing.Contains(s.Number) || extra.Contains(s.Number))).ToDictionaryAsync(s => s.Number, ct);

                // Missing: only those still in the location (a serial sold since the count has nothing left to adjust).
                var gone = missing.Where(s => known.TryGetValue(s, out var x) && x.Status == SerialStatus.InStock && x.LocationId == l.LocationId).ToList();
                if (gone.Count > 0)
                {
                    stockLines.Add(common with { Key = key + ":out", Quantity = gone.Count, SerialNumbers = gone });
                }

                var n = 0;
                foreach (var serial in extra)
                {
                    if (known.TryGetValue(serial, out var x) && x.Status == SerialStatus.InStock && x.CompanyId == doc.CompanyId && x.LocationId is { } at && at != l.LocationId)
                    {
                        // Found here but booked elsewhere: a move, no value change.
                        var moveKey = $"{key}:mv{++n}";
                        stockLines.Add(common with
                        {
                            Key = moveKey, WarehouseId = x.WarehouseId!.Value, LocationId = at, SerialNumbers = [serial], Kind = StockMovementKind.Transfer, CounterPurpose = null,
                        });
                        stockLines.Add(common with
                        {
                            Key = moveKey + ":in", Direction = StockDirection.In, SerialNumbers = [serial], Kind = StockMovementKind.Transfer, CounterPurpose = null, CostFromLineKey = moveKey,
                        });
                    }
                    else if (!(known.TryGetValue(serial, out var y) && y.Status == SerialStatus.InStock && y.LocationId == l.LocationId))
                    {
                        stockLines.Add(common with
                        {
                            Key = $"{key}:in{++n}", Direction = StockDirection.In, SerialNumbers = [serial], TotalCost = costs.GetValueOrDefault(l.ItemId), AllowExpiredBatch = false,
                        });
                    }
                }

                continue;
            }

            if (l.VarianceQuantity < 0)
            {
                stockLines.Add(common with { Quantity = -l.VarianceQuantity });
            }
            else
            {
                stockLines.Add(common with
                {
                    Direction = StockDirection.In, Quantity = l.VarianceQuantity, ExpiryDate = l.ExpiryDate, ProductionDate = l.ProductionDate, AllowExpiredBatch = false,
                    TotalCost = Math.Round(l.VarianceQuantity * costs.GetValueOrDefault(l.ItemId), decimals, MidpointRounding.AwayFromZero),
                });
            }
        }

        // A move pair never splits across two chunks.
        var chunks = new List<List<StockLineRequest>>();
        foreach (var line in stockLines)
        {
            if (chunks.Count == 0 || (chunks[^1].Count >= Chunk && line.CostFromLineKey is null))
            {
                chunks.Add([]);
            }

            chunks[^1].Add(line);
        }

        for (var c = 0; c < chunks.Count; c++)
        {
            var step = $"adjust:{c + 1}";
            var prepared = await stock.PrepareAsync(new StockPostingRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step,
                Description = $"تسوية جرد {doc.Number} | Count adjustment {doc.Number}", Lines = chunks[c],
            }, ct);
            if (prepared.JournalLines.Count > 0)
            {
                await poster.PostAsync(new JournalRequest
                {
                    CompanyId = doc.CompanyId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step,
                    Description = $"تسوية جرد {doc.Number} | Count adjustment {doc.Number}", Reference = doc.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = 1m,
                    Origin = JournalOrigin.System, Lines = prepared.JournalLines,
                }, ct);
            }

            await stock.RecordAsync(prepared, ct);
        }
    }

    /// <summary>A quantity variance, or (a serial line) serials counted that differ from those expected.</summary>
    public static bool HasVariance(StockCountLine l) => l.VarianceQuantity != 0 || (l.CountedSerials is not null && l.CountedSerials != l.ExpectedSerials);

    private async Task ReverseAsync(StockCount reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Counts.AsNoTracking().FirstAsync(d => d.Id == originalId, ct);
        if ((await ledger.EntriesForSourceAsync(original.TypeKey, original.Id, ct)).Count > 0)
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
                ReversalSourceNumber = reversal.Number, Description = $"إلغاء {original.Number} | Reversal of {original.Number}",
            }, ct);
        }

        await stock.ReverseAsync(new StockReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
    }
}

/// <summary>The P3 store of counts. Approval facts: the variance's value (shortage and surplus), its quantity and the lines with a variance.</summary>
internal sealed class CountStore(InventoryDbContext db, InventoryAccess access, CountPosting posting) : IDocumentStore
{
    public string TypeKey => InventoryDocumentTypes.Count;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<StockCount>(id, ct);
        if (doc is null || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(doc.WarehouseId, ct))
        {
            return null;
        }

        await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Counts.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.LineCount)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (StockCount)document;
        return new Dictionary<string, decimal>
        {
            ["amount"] = Math.Abs(doc.ShortageValue) + Math.Abs(doc.SurplusValue), ["shortage"] = Math.Abs(doc.ShortageValue), ["quantity"] = doc.ShortageQuantity + doc.SurplusQuantity,
            ["lines"] = doc.Lines.Count(CountPosting.HasVariance),
        };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((StockCount)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (StockCount)original;
        var reversal = new StockCount
        {
            TypeKey = source.TypeKey, WarehouseId = source.WarehouseId, Scope = source.Scope, ScopeIds = source.ScopeIds, IsBlind = source.IsBlind, Stage = CountStage.Counted,
            SnapshotAt = source.SnapshotAt, ClosedAt = source.ClosedAt, LineCount = source.LineCount, Description = $"إلغاء {source.Number} | Reversal of {source.Number}",
        };
        db.Counts.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Counts.Remove((StockCount)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
