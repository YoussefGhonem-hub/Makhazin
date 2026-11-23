using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>Rule R2 for the stock ledger: stock and value entries never change; a cancellation writes mirror entries.</summary>
internal sealed class StockGuard : ISaveChangesGuard
{
    public void Check(EntityEntry entry)
    {
        if (entry.Entity is StockEntry or ValueEntry && entry.State is EntityState.Modified or EntityState.Deleted)
        {
            throw ApiException.Conflict(InventoryErrorCodes.LedgerImmutable, "The stock ledger never changes: post a reversing document instead.");
        }
    }
}

/// <summary>
/// The stock ledger (ADR 0010): every stock change of every module goes through it. <see cref="PrepareAsync"/> checks and costs a posting
/// with the item cost rows locked; the caller posts its journal with the prepared lines; <see cref="RecordAsync"/> checks the journal,
/// writes the entries and posts the cost adjustments the posting causes. Prepare and record run in one scope and one transaction.
/// </summary>
internal sealed class StockLedgerService(
    InventoryDbContext db,
    CostingService costing,
    IPostingSetup setup,
    IExchangeRates rates,
    IGeneralLedger ledger,
    IPermissionChecker permissions,
    ICurrentUser user,
    TimeProvider time) : IStockLedger
{
    private const int MaxLines = 1000;

    /// <summary>What a prepare found, kept for its record (same scope).</summary>
    private sealed class Prepared
    {
        public required List<Line> Lines { get; init; }
        public required List<ItemPlan> Plans { get; init; }
        public required Dictionary<Guid, ItemCost> Rows { get; init; }
        public required string BaseCurrency { get; init; }
        public List<PreparedLateCost> LateCosts { get; init; } = [];
        public bool Recorded { get; set; }
    }

    private sealed class Line
    {
        public required int Index { get; init; }
        public required StockLineRequest Request { get; init; }
        public required Item Item { get; init; }
        public required Warehouse Warehouse { get; init; }
        public required StockLocation Location { get; init; }
        public required StockDirection Direction { get; init; }
        public Guid UnitId { get; set; }
        public decimal BaseQuantity { get; set; }
        public Batch? Batch { get; set; }
        public string? BatchNumber { get; set; }
        public DateOnly? ProductionDate { get; set; }
        public DateOnly? ExpiryDate { get; set; }
        public IReadOnlyList<string> Serials { get; set; } = [];
        public decimal? GivenValue { get; set; }
        public Line? CostFrom { get; set; }
        public bool Paired { get; set; }
        public Guid InventoryAccountId { get; set; }
        public Guid? CounterAccountId { get; set; }
        public List<(Guid EntryId, string? Serial, decimal Quantity, Guid? AppliesTo, decimal? Booked)> Entries { get; } = [];
        public decimal CostAmount { get; set; }
        public decimal ShortQuantity { get; set; }
    }

    private readonly Dictionary<PreparedStockPosting, Prepared> _prepared = new(ReferenceEqualityComparer.Instance);

    public async Task<PreparedStockPosting> PrepareAsync(StockPostingRequest r, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        var baseCurrency = await rates.BaseCurrencyAsync(r.CompanyId, ct);
        var decimals = await rates.DecimalsAsync(baseCurrency, ct);
        var settings = await SettingsAsync(r.CompanyId, ct);
        var itemIds = r.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var unitIds = items.Values.SelectMany(i => i.Units.Select(u => u.UnitId)).Distinct().ToList();
        var units = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(u => unitIds.Contains(u.Id)).ToDictionaryAsync(u => u.Id, ct);
        var warehouseIds = r.Lines.Select(l => l.WarehouseId).Distinct().ToList();
        var warehouses = await db.Warehouses.AsNoTracking().Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, ct);
        var locations = await db.Locations.AsNoTracking().Where(l => warehouseIds.Contains(l.WarehouseId)).ToListAsync(ct);
        var groupIds = items.Values.Where(i => i.GroupId is not null).Select(i => i.GroupId!.Value).Distinct().ToList();
        var groups = await db.Groups.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(g => groupIds.Contains(g.Id)).ToDictionaryAsync(g => g.Id, ct);

        var lines = new List<Line>(r.Lines.Count);
        var byKey = new Dictionary<string, Line>(StringComparer.Ordinal);
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (!items.TryGetValue(l.ItemId, out var item))
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemNotFound);
            }

            if (item.IsTemplate)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.ItemIsTemplate, details: new { line = i, item = item.Code });
            }

            if (item.Type != ItemType.Stockable)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.ItemNotStockable, details: new { line = i, item = item.Code });
            }

            if (!warehouses.TryGetValue(l.WarehouseId, out var warehouse))
            {
                throw ApiException.Validation(Field("warehouseId"), InventoryErrorCodes.WarehouseNotFound);
            }

            if (warehouse.CompanyId != r.CompanyId)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.CompanyMismatch, details: new { line = i, warehouse = warehouse.Code });
            }

            if (!warehouse.IsActive)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.WarehouseInactive, details: new { line = i, warehouse = warehouse.Code });
            }

            var location = l.LocationId is { } locationId
                ? locations.FirstOrDefault(x => x.Id == locationId && x.WarehouseId == warehouse.Id)
                : locations.FirstOrDefault(x => x.WarehouseId == warehouse.Id && x.Kind == LocationKind.Default);
            if (location is null)
            {
                throw ApiException.Validation(Field("locationId"), InventoryErrorCodes.LocationNotFound);
            }

            if (!location.IsActive)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.LocationInactive, details: new { line = i, location = location.Code });
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var itemUnit = l.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
            if (itemUnit is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed, details: new { line = i, item = item.Code });
            }

            var baseDecimals = units.TryGetValue(item.BaseUnitId, out var baseUnit) ? baseUnit.Decimals : 0;
            var line = new Line
            {
                Index = i, Request = l, Item = item, Warehouse = warehouse, Location = location, Direction = l.Direction, UnitId = itemUnit.UnitId,
                BaseQuantity = UnitConversion.ToBase(l.Quantity, itemUnit.Factor, baseDecimals),
            };
            if (line.BaseQuantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            await TrackingAsync(line, r, ct);

            // The cost: given on an inbound line, applied from an entry, or from an outbound line of the request (a transfer).
            if (l.CostFromLineKey is { } fromKey)
            {
                if (l.Direction != StockDirection.In || !byKey.TryGetValue(fromKey, out var from) || from.Direction != StockDirection.Out || from.Item.Id != item.Id
                    || from.BaseQuantity != line.BaseQuantity || from.Paired || !from.Serials.Order().SequenceEqual(line.Serials.Order()))
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.InvalidApplication, details: new { line = i, costFromLineKey = fromKey });
                }

                line.CostFrom = from;
                from.Paired = true;
            }
            else if (l.AppliesToEntryId is { } appliesTo)
            {
                var applied = await db.StockEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Id == appliesTo, ct);
                if (applied is null || applied.ItemId != item.Id || applied.CompanyId != r.CompanyId || applied.PostingDate > r.Date
                    || (applied.Quantity > 0) == (l.Direction == StockDirection.In))
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.InvalidApplication, details: new { line = i, appliesToEntryId = appliesTo });
                }
            }
            else if (l.Direction == StockDirection.In)
            {
                if (l.TotalCost is null && l.UnitCost is null)
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.CostRequired, details: new { line = i, item = item.Code });
                }

                if (l.TotalCost is < 0 || l.UnitCost is < 0)
                {
                    throw ApiException.BadRequest(InventoryErrorCodes.InvalidCost, details: new { line = i });
                }

                line.GivenValue = l.TotalCost is { } total
                    ? Math.Round(total, decimals, MidpointRounding.AwayFromZero)
                    : Math.Round(l.UnitCost!.Value * l.Quantity, decimals, MidpointRounding.AwayFromZero);
            }

            line.InventoryAccountId = await setup.ResolveAsync(r.CompanyId, PostingPurposes.Inventory, item.GroupId, ct: ct);
            lines.Add(line);
            if (l.Key is { } key && !byKey.TryAdd(key, line))
            {
                throw ApiException.Validation(Field("key"), "DUPLICATE_KEY");
            }
        }

        // Counter accounts: a transfer's two lines are each other's counter; an issue, a return and a reversal need one.
        foreach (var line in lines)
        {
            var l = line.Request;
            if (line.CostFrom is { } from)
            {
                line.CounterAccountId = from.InventoryAccountId;
                from.CounterAccountId = line.InventoryAccountId;
                continue;
            }

            if (line.Paired)
            {
                continue;
            }

            if (l.CounterAccountId is { } accountId)
            {
                var account = await ledger.FindAccountAsync(accountId, ct);
                if (account is null || account.CompanyId != r.CompanyId || account.IsGroup || !account.IsActive)
                {
                    throw ApiException.Validation($"lines[{line.Index}].counterAccountId", AccountingErrorCodes.AccountNotFound);
                }

                line.CounterAccountId = accountId;
            }
            else if (!string.IsNullOrWhiteSpace(l.CounterPurpose))
            {
                line.CounterAccountId = await setup.ResolveAsync(r.CompanyId, l.CounterPurpose, line.Item.GroupId, l.PartnerGroupId, ct);
            }
            else if (line.Direction == StockDirection.Out || l.AppliesToEntryId is not null)
            {
                throw ApiException.Validation($"lines[{line.Index}].counterPurpose", "REQUIRED");
            }
        }

        // Postings of these items in this company wait here for each other until the transaction ends.
        var rows = await costing.LockAsync(r.CompanyId, itemIds, id => MethodOf(items[id], groups, settings), ct);
        await CheckStockAsync(r, lines, settings, ct);

        // Entries: one per serial, else one per line; then the cost plan of each item.
        foreach (var line in lines)
        {
            var sign = line.Direction == StockDirection.In ? 1m : -1m;
            if (line.Item.Tracking == ItemTracking.Serial)
            {
                var shares = Split(line.GivenValue, line.Serials.Count, decimals);
                for (var s = 0; s < line.Serials.Count; s++)
                {
                    var appliesTo = line.CostFrom?.Entries.First(e => e.Serial == line.Serials[s]).EntryId ?? line.Request.AppliesToEntryId;
                    line.Entries.Add((NewId.Next(), line.Serials[s], sign, appliesTo, shares?[s]));
                }
            }
            else
            {
                line.Entries.Add((NewId.Next(), null, sign * line.BaseQuantity, line.CostFrom?.Entries[0].EntryId ?? line.Request.AppliesToEntryId, line.GivenValue));
            }
        }

        var byItem = lines.GroupBy(l => l.Item.Id).ToList();
        var plans = (await costing.PlanManyAsync(byItem.Select(itemLines => new PlanRequest(rows[itemLines.Key], MethodOf(items[itemLines.Key], groups, settings),
            itemLines.SelectMany(l => l.Entries.Select(e => new NewMove(e.EntryId, r.Date, e.Quantity, e.AppliesTo, e.Booked))).ToList(),
            new Dictionary<Guid, decimal>())).ToList(), decimals, ct)).ToList();
        for (var k = 0; k < byItem.Count; k++)
        {
            var itemLines = byItem[k];
            var plan = plans[k];
            var deficits = plan.Replay.End.Deficits.ToDictionary(d => d.EntryId, d => d.Quantity);
            foreach (var line in itemLines)
            {
                var total = line.Entries.Sum(e => plan.Replay.Total(e.EntryId));
                line.CostAmount = line.Direction == StockDirection.In ? total : -total;
                line.ShortQuantity = line.Entries.Sum(e => deficits.GetValueOrDefault(e.EntryId));
            }
        }

        var prepared = new PreparedStockPosting(r, lines.Select(l => new PreparedStockLine(l.Request.Key, l.Item.Id, l.Item.GroupId, l.Warehouse.Id, l.Location.Id,
                l.Warehouse.BranchId, l.Direction, l.Request.Kind, l.UnitId, l.Request.Quantity, l.BaseQuantity, l.CostAmount,
                l.BaseQuantity == 0 ? 0 : Math.Round(l.CostAmount / l.BaseQuantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero), l.InventoryAccountId,
                l.CounterAccountId, l.ShortQuantity,
                l.Entries.Select(e => new PreparedStockEntry(e.EntryId, l.Batch?.Id, l.BatchNumber, e.Serial, e.Quantity,
                    Math.Abs(plans.First(p => p.ItemId == l.Item.Id).Replay.Total(e.EntryId)))).ToList())).ToList(),
            JournalLines(r, lines, baseCurrency))
        {
            Versions = rows.ToDictionary(x => x.Key, x => x.Value.Version),
        };
        _prepared[prepared] = new Prepared { Lines = lines, Plans = plans, Rows = rows, BaseCurrency = baseCurrency };
        return prepared;
    }

    public async Task<PreparedStockPosting> PrepareCostAdjustmentAsync(CostAdjustmentRequest r, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        var baseCurrency = await rates.BaseCurrencyAsync(r.CompanyId, ct);
        var decimals = await rates.DecimalsAsync(baseCurrency, ct);
        var settings = await SettingsAsync(r.CompanyId, ct);
        // The entries the lines name, read once: by id, and the receipts' own entries (a bill's lines name one receipt each, often the same).
        var entryIds = r.Lines.Where(l => l.EntryId is not null).Select(l => l.EntryId!.Value).Distinct().ToList();
        var byId = new Dictionary<Guid, StockEntry>();
        if (entryIds.Count > 0)
        {
            byId = await db.StockEntries.AsNoTracking().Where(e => entryIds.Contains(e.Id)).ToDictionaryAsync(e => e.Id, ct);
        }

        var receipts = new Dictionary<(string Type, Guid Id), List<StockEntry>>();
        foreach (var (sourceType, sourceId) in r.Lines.Where(l => l.EntryId is null && l.ReceiptSourceType is not null && l.ReceiptSourceId is not null)
                     .Select(l => (l.ReceiptSourceType!, l.ReceiptSourceId!.Value)).Distinct())
        {
            receipts[(sourceType, sourceId)] = await db.StockEntries.AsNoTracking()
                .Where(e => e.SourceType == sourceType && e.SourceId == sourceId && e.ReversalOfId == null && e.Quantity > 0)
                .OrderBy(e => e.EntryNumber).ToListAsync(ct);
        }

        var late = new List<(int Index, CostAdjustmentLine Line, StockEntry Entry, decimal Amount)>();
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            List<StockEntry> targets;
            if (l.EntryId is { } entryId)
            {
                targets = byId.TryGetValue(entryId, out var entry) ? [entry] : [];
            }
            else if (l.ReceiptSourceType is { } sourceType && l.ReceiptSourceId is { } sourceId)
            {
                // A line received in several batches (a P10 flow) has the keys {key}, {key}#2, {key}#3... (compared as the database does).
                var key = l.ReceiptLineKey;
                targets = receipts[(sourceType, sourceId)]
                    .Where(e => key == null || string.Equals(e.SourceLineKey, key, StringComparison.OrdinalIgnoreCase)
                                || (e.SourceLineKey?.StartsWith(key + "#", StringComparison.OrdinalIgnoreCase) ?? false))
                    .ToList();
            }
            else
            {
                throw ApiException.Validation($"lines[{i}].entryId", "REQUIRED");
            }

            if (targets.Count == 0 || targets.Any(e => e.Quantity <= 0 || e.CompanyId != r.CompanyId || e.PostingDate > r.Date))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.EntryNotFound, details: new { line = i });
            }

            var totalQuantity = targets.Sum(e => e.Quantity);
            var left = l.Amount;
            for (var t = 0; t < targets.Count; t++)
            {
                var share = t == targets.Count - 1 ? left : Math.Round(l.Amount * targets[t].Quantity / totalQuantity, decimals, MidpointRounding.AwayFromZero);
                left -= share;
                late.Add((i, l, targets[t], share));
            }
        }

        var itemIds = late.Select(x => x.Entry.ItemId).Distinct().ToList();
        var items = await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var groupIds = items.Values.Where(i => i.GroupId is not null).Select(i => i.GroupId!.Value).Distinct().ToList();
        var groups = await db.Groups.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(g => groupIds.Contains(g.Id)).ToDictionaryAsync(g => g.Id, ct);
        var lateCosts = new List<PreparedLateCost>();
        foreach (var (index, l, entry, amount) in late)
        {
            Guid? counter = null;
            if (l.CounterAccountId is { } accountId)
            {
                var account = await ledger.FindAccountAsync(accountId, ct);
                if (account is null || account.CompanyId != r.CompanyId || account.IsGroup || !account.IsActive)
                {
                    throw ApiException.Validation($"lines[{index}].counterAccountId", AccountingErrorCodes.AccountNotFound);
                }

                counter = accountId;
            }
            else if (!string.IsNullOrWhiteSpace(l.CounterPurpose))
            {
                counter = await setup.ResolveAsync(r.CompanyId, l.CounterPurpose, entry.ItemGroupId, ct: ct);
            }

            lateCosts.Add(new PreparedLateCost(l.Key, entry.Id, entry.ItemId, entry.BranchId, amount, entry.InventoryAccountId, counter));
        }

        var rows = await costing.LockAsync(r.CompanyId, itemIds, id => MethodOf(items[id], groups, settings), ct);
        var plans = (await costing.PlanManyAsync(lateCosts.GroupBy(c => c.ItemId).Select(byItem => new PlanRequest(rows[byItem.Key], MethodOf(items[byItem.Key], groups, settings),
            [], byItem.GroupBy(c => c.EntryId).ToDictionary(g => g.Key, g => g.Sum(c => c.Amount)))).ToList(), decimals, ct)).ToList();

        var request = new StockPostingRequest
        {
            CompanyId = r.CompanyId, BranchId = r.BranchId, Date = r.Date, SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = r.SourceNumber, Step = r.Step,
            Description = r.Description, Lines = [],
        };
        var journal = new List<JournalLineRequest>();
        foreach (var c in lateCosts.Where(c => c.Amount != 0))
        {
            var description = r.Description ?? $"تكلفة لاحقة {r.SourceNumber} | Late cost {r.SourceNumber}";
            journal.Add(NewLine(c.InventoryAccountId, c.BranchId, c.Amount, baseCurrency, description));
            if (c.CounterAccountId is { } counter)
            {
                journal.Add(NewLine(counter, r.BranchId, -c.Amount, baseCurrency, description));
            }
        }

        var prepared = new PreparedStockPosting(request, [], Net(journal, baseCurrency))
        {
            Versions = rows.ToDictionary(x => x.Key, x => x.Value.Version),
            LateCosts = lateCosts,
        };
        _prepared[prepared] = new Prepared { Lines = [], Plans = plans, Rows = rows, BaseCurrency = baseCurrency, LateCosts = lateCosts };
        return prepared;
    }

    public async Task<StockPostingResult> RecordAsync(PreparedStockPosting prepared, CancellationToken ct = default)
    {
        if (!_prepared.TryGetValue(prepared, out var p))
        {
            throw ApiException.Conflict(InventoryErrorCodes.StalePosting, "Prepare and record a stock posting in the same scope and transaction.");
        }

        if (p.Recorded)
        {
            throw ApiException.Conflict(InventoryErrorCodes.AlreadyRecorded);
        }

        var r = prepared.Request;
        if (await db.StockEntries.AnyAsync(e => e.SourceType == r.SourceType && e.SourceId == r.SourceId && e.Step == r.Step && e.ReversalOfId == null, ct)
            || await db.ValueEntries.AnyAsync(v => v.SourceType == r.SourceType && v.SourceId == r.SourceId && v.Step == r.Step && v.ReversalOfId == null
                                                  && v.Type == ValueEntryType.LateCost, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.AlreadyRecorded, details: new { r.SourceType, r.SourceId, r.Step });
        }

        foreach (var (itemId, version) in prepared.Versions)
        {
            if (p.Rows[itemId].Version != version)
            {
                throw ApiException.Conflict(InventoryErrorCodes.StalePosting, details: new { itemId });
            }
        }

        // The journal must carry exactly the prepared inventory lines.
        var inventoryAccounts = p.Lines.Select(l => l.InventoryAccountId).Concat(p.LateCosts.Select(c => c.InventoryAccountId)).ToHashSet();
        await CheckJournalAsync(r.SourceType, r.SourceId, [r.Step], inventoryAccounts,
            prepared.JournalLines.Where(j => inventoryAccounts.Contains(j.AccountId)).GroupBy(j => j.AccountId)
                .ToDictionary(g => g.Key, g => g.Sum(j => (j.DebitBase ?? j.Debit) - (j.CreditBase ?? j.Credit))), ct);

        var now = time.GetUtcNow();
        var pending = new Dictionary<Guid, StockEntry>();
        var values = new List<ValueEntry>();
        var batches = new Dictionary<(Guid, string), Batch>();
        foreach (var line in p.Lines)
        {
            var l = line.Request;
            var plan = p.Plans.First(x => x.ItemId == line.Item.Id);
            Batch? batch = line.Batch;
            if (batch is null && line.BatchNumber is { } number)
            {
                if (!batches.TryGetValue((line.Item.Id, number), out batch))
                {
                    batch = new Batch { ItemId = line.Item.Id, Number = number, ProductionDate = line.ProductionDate, ExpiryDate = line.ExpiryDate, FirstEntryId = line.Entries[0].EntryId };
                    db.Batches.Add(batch);
                    batches[(line.Item.Id, number)] = batch;
                }
            }

            foreach (var (entryId, serial, quantity, appliesTo, booked) in line.Entries)
            {
                var entry = new StockEntry
                {
                    Id = entryId, CompanyId = r.CompanyId, BranchId = line.Warehouse.BranchId, DocumentBranchId = r.BranchId, ItemId = line.Item.Id,
                    ItemGroupId = line.Item.GroupId, WarehouseId = line.Warehouse.Id, LocationId = line.Location.Id, BatchId = batch?.Id, PostingDate = r.Date,
                    Kind = l.Kind, Quantity = quantity, UnitId = line.UnitId, DocumentQuantity = serial is null ? l.Quantity : 1, AppliesToEntryId = appliesTo,
                    SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = InventoryText.Trim(r.SourceNumber, 60), SourceLineKey = InventoryText.Trim(l.Key, 60),
                    Step = r.Step, InventoryAccountId = line.InventoryAccountId, CounterAccountId = line.CounterAccountId, CostCenterId = l.CostCenterId,
                    ProjectId = l.ProjectId, SalesRepId = l.SalesRepId, PartnerId = l.PartnerId, Description = InventoryText.Trim(l.Description ?? r.Description, 300),
                    CreatedAt = now, CreatedBy = user.UserId,
                };
                if (serial is not null)
                {
                    entry.SerialId = await SerialAsync(entry, serial, line.Direction, ct);
                }

                pending[entry.Id] = entry;
                db.StockEntries.Add(entry);
                var (direct, rounding) = booked is { } given ? (given, 0m) : plan.Own(entryId);
                values.Add(Value(entry, ValueEntryType.Direct, direct, r.Date, r.SourceType, r.SourceId, r.SourceNumber, r.Step, now));
                if (rounding != 0)
                {
                    values.Add(Value(entry, ValueEntryType.Rounding, rounding, r.Date, r.SourceType, r.SourceId, r.SourceNumber, r.Step, now));
                }
            }
        }

        if (p.LateCosts.Count > 0)
        {
            var ids = p.LateCosts.Select(c => c.EntryId).Distinct().ToList();
            var targets = await db.StockEntries.AsNoTracking().Where(e => ids.Contains(e.Id)).ToDictionaryAsync(e => e.Id, ct);
            foreach (var c in p.LateCosts.Where(c => c.Amount != 0))
            {
                var entry = targets[c.EntryId];
                values.Add(new ValueEntry
                {
                    CompanyId = entry.CompanyId, BranchId = entry.BranchId, ItemId = entry.ItemId, ItemGroupId = entry.ItemGroupId, WarehouseId = entry.WarehouseId,
                    StockEntryId = entry.Id, EntryDate = entry.PostingDate, PostingDate = r.Date, Type = ValueEntryType.LateCost, CostAmount = c.Amount,
                    InventoryAccountId = c.InventoryAccountId, CounterAccountId = c.CounterAccountId, SourceType = r.SourceType, SourceId = r.SourceId,
                    SourceNumber = InventoryText.Trim(r.SourceNumber, 60), Step = r.Step, CreatedAt = now, CreatedBy = user.UserId,
                });
            }
        }

        db.ValueEntries.AddRange(values);
        await NumberAsync(pending.Values.ToList(), ct);
        await BalancesAsync(pending.Values, ct);
        var adjustments = await costing.ApplyAsync(p.Plans, pending, r.CompanyId, r.Date, r.SourceNumber, p.BaseCurrency, ct);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
        {
            throw ApiException.Conflict(InventoryErrorCodes.StalePosting, "A batch or serial was recorded by another posting at the same time.");
        }

        p.Recorded = true;
        return new StockPostingResult(await InfoAsync(pending.Values.ToList(), ct), adjustments);
    }

    public async Task<StockPostingResult> ReverseAsync(StockReversalRequest r, CancellationToken ct = default)
    {
        var originals = await db.StockEntries
            .Where(e => e.SourceType == r.SourceType && e.SourceId == r.SourceId && e.ReversalOfId == null && (r.Step == null || e.Step == r.Step))
            .OrderBy(e => e.EntryNumber).ToListAsync(ct);
        var originalIds = originals.Select(e => e.Id).ToList();
        var mirrored = (await db.StockEntries.Where(e => e.ReversalOfId != null && originalIds.Contains(e.ReversalOfId.Value)).Select(e => e.ReversalOfId!.Value)
            .ToListAsync(ct)).ToHashSet();
        var lateValues = await db.ValueEntries
            .Where(v => v.SourceType == r.SourceType && v.SourceId == r.SourceId && v.Type == ValueEntryType.LateCost && v.ReversalOfId == null && (r.Step == null || v.Step == r.Step))
            .ToListAsync(ct);
        var lateIds = lateValues.Select(v => v.Id).ToList();
        var lateMirrored = (await db.ValueEntries.Where(v => v.ReversalOfId != null && lateIds.Contains(v.ReversalOfId.Value)).Select(v => v.ReversalOfId!.Value)
            .ToListAsync(ct)).ToHashSet();
        if (originals.Count == 0 && lateValues.Count == 0)
        {
            return new StockPostingResult([], []);
        }

        var toReverse = originals.Where(e => !mirrored.Contains(e.Id)).ToList();
        var lateToReverse = lateValues.Where(v => !lateMirrored.Contains(v.Id)).ToList();
        if (toReverse.Count == 0 && lateToReverse.Count == 0)
        {
            throw ApiException.Conflict(InventoryErrorCodes.AlreadyReversed, details: new { r.SourceType, r.SourceId });
        }

        var companyId = toReverse.Select(e => e.CompanyId).Concat(lateToReverse.Select(v => v.CompanyId)).First();
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var decimals = await rates.DecimalsAsync(baseCurrency, ct);
        var settings = await SettingsAsync(companyId, ct);
        var itemIds = toReverse.Select(e => e.ItemId).Concat(lateToReverse.Select(v => v.ItemId)).Distinct().ToList();
        var items = await db.Items.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var groupIds = items.Values.Where(i => i.GroupId is not null).Select(i => i.GroupId!.Value).Distinct().ToList();
        var groups = await db.Groups.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().Where(g => groupIds.Contains(g.Id)).ToDictionaryAsync(g => g.Id, ct);
        var rows = await costing.LockAsync(companyId, itemIds, id => MethodOf(items[id], groups, settings), ct);

        // What the source booked on its own entries (and its late costs): the caller's reversed journal mirrors exactly that.
        var ownIds = toReverse.Select(e => e.Id).ToList();
        var own = await db.ValueEntries.AsNoTracking()
            .Where(v => ownIds.Contains(v.StockEntryId) && v.SourceType == r.SourceType && v.SourceId == r.SourceId)
            .ToListAsync(ct);
        var expected = own.Concat(lateToReverse).GroupBy(v => v.InventoryAccountId).ToDictionary(g => g.Key, g => -g.Sum(v => v.CostAmount));
        var steps = toReverse.Select(e => e.Step).Concat(lateToReverse.Select(v => v.Step)).Distinct().ToList();
        if (r.ReversalSourceType is { } reversalType && r.ReversalSourceId is { } reversalId)
        {
            await CheckJournalAsync(reversalType, reversalId, steps, expected.Keys.ToHashSet(), expected, ct);
        }
        else
        {
            await CheckJournalAsync(r.SourceType, r.SourceId, steps, expected.Keys.ToHashSet(), expected.ToDictionary(x => x.Key, _ => 0m), ct);
        }

        // A receipt can be reversed only while its goods (and serials) are still there; an issue only while its serials are still out.
        var serialIds = toReverse.Where(e => e.SerialId is not null).Select(e => e.SerialId!.Value).ToList();
        var serials = await db.Serials.Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, ct);
        foreach (var e in toReverse.Where(e => e.SerialId is not null))
        {
            var s = serials[e.SerialId!.Value];
            var ok = e.Quantity > 0 ? s.Status == SerialStatus.InStock && s.LocationId == e.LocationId : s.Status == SerialStatus.Issued;
            if (!ok)
            {
                throw ApiException.Conflict(e.Quantity > 0 ? InventoryErrorCodes.SerialNotInStock : InventoryErrorCodes.SerialInStock, details: new { serial = s.Number });
            }
        }

        foreach (var g in toReverse.Where(e => e.Quantity > 0).GroupBy(e => (e.LocationId, e.ItemId, e.BatchId)))
        {
            var balance = await db.Balances.Where(b => b.LocationId == g.Key.LocationId && b.ItemId == g.Key.ItemId && b.BatchId == g.Key.BatchId)
                .Select(b => (decimal?)b.Quantity).FirstOrDefaultAsync(ct) ?? 0;
            var needed = g.Sum(e => e.Quantity);
            if (balance < needed)
            {
                throw ApiException.Conflict(InventoryErrorCodes.NegativeStock, "The goods of the document are no longer in stock.",
                    new { item = items[g.Key.ItemId].Code, available = balance, requested = needed });
            }
        }

        var now = time.GetUtcNow();
        var pending = new Dictionary<Guid, StockEntry>();
        var mirrors = new List<(StockEntry Mirror, decimal Booked)>();
        foreach (var e in toReverse)
        {
            var booked = -own.Where(v => v.StockEntryId == e.Id).Sum(v => v.CostAmount);
            var mirror = new StockEntry
            {
                CompanyId = e.CompanyId, BranchId = e.BranchId, DocumentBranchId = e.DocumentBranchId, ItemId = e.ItemId, ItemGroupId = e.ItemGroupId,
                WarehouseId = e.WarehouseId, LocationId = e.LocationId, BatchId = e.BatchId, SerialId = e.SerialId, PostingDate = r.Date, Kind = e.Kind,
                Quantity = -e.Quantity, UnitId = e.UnitId, DocumentQuantity = e.DocumentQuantity, AppliesToEntryId = e.Id, ReversalOfId = e.Id,
                SourceType = r.ReversalSourceType ?? e.SourceType, SourceId = r.ReversalSourceId ?? e.SourceId,
                SourceNumber = InventoryText.Trim(r.ReversalSourceNumber, 60) ?? e.SourceNumber, SourceLineKey = e.SourceLineKey, Step = e.Step,
                InventoryAccountId = e.InventoryAccountId, CounterAccountId = e.CounterAccountId, CostCenterId = e.CostCenterId, ProjectId = e.ProjectId,
                SalesRepId = e.SalesRepId, PartnerId = e.PartnerId, Description = e.Description, CreatedAt = now, CreatedBy = user.UserId,
            };
            pending[mirror.Id] = mirror;
            mirrors.Add((mirror, booked));
            db.StockEntries.Add(mirror);
        }

        var plans = (await costing.PlanManyAsync(itemIds.Select(itemId => new PlanRequest(rows[itemId], MethodOf(items[itemId], groups, settings),
                mirrors.Where(m => m.Mirror.ItemId == itemId).Select(m => new NewMove(m.Mirror.Id, r.Date, m.Mirror.Quantity, m.Mirror.AppliesToEntryId, m.Booked)).ToList(),
                lateToReverse.Where(v => v.ItemId == itemId).GroupBy(v => v.StockEntryId).ToDictionary(g => g.Key, g => -g.Sum(v => v.CostAmount)))).ToList(), decimals, ct))
            .ToList();

        var values = new List<ValueEntry>();
        foreach (var (mirror, _) in mirrors)
        {
            foreach (var v in own.Where(v => v.StockEntryId == mirror.ReversalOfId))
            {
                values.Add(new ValueEntry
                {
                    CompanyId = v.CompanyId, BranchId = v.BranchId, ItemId = v.ItemId, ItemGroupId = v.ItemGroupId, WarehouseId = v.WarehouseId, StockEntryId = mirror.Id,
                    EntryDate = r.Date, PostingDate = r.Date, Type = v.Type, Quantity = -v.Quantity, CostAmount = -v.CostAmount, InventoryAccountId = v.InventoryAccountId,
                    CounterAccountId = v.CounterAccountId, SourceType = mirror.SourceType, SourceId = mirror.SourceId, SourceNumber = mirror.SourceNumber, Step = v.Step,
                    ReversalOfId = v.Id, CreatedAt = now, CreatedBy = user.UserId,
                });
            }

            if (mirror.SerialId is { } serialId)
            {
                var s = serials[serialId];
                Move(s, mirror, mirror.Quantity > 0 ? StockDirection.In : StockDirection.Out);
            }
        }

        foreach (var v in lateToReverse)
        {
            values.Add(new ValueEntry
            {
                CompanyId = v.CompanyId, BranchId = v.BranchId, ItemId = v.ItemId, ItemGroupId = v.ItemGroupId, WarehouseId = v.WarehouseId, StockEntryId = v.StockEntryId,
                EntryDate = v.EntryDate, PostingDate = r.Date, Type = ValueEntryType.LateCost, CostAmount = -v.CostAmount, InventoryAccountId = v.InventoryAccountId,
                CounterAccountId = v.CounterAccountId, SourceType = r.ReversalSourceType ?? v.SourceType, SourceId = r.ReversalSourceId ?? v.SourceId,
                SourceNumber = InventoryText.Trim(r.ReversalSourceNumber, 60) ?? v.SourceNumber, Step = v.Step, ReversalOfId = v.Id, CreatedAt = now, CreatedBy = user.UserId,
            });
        }

        db.ValueEntries.AddRange(values);
        await NumberAsync(pending.Values.ToList(), ct);
        await BalancesAsync(pending.Values, ct);
        var adjustments = await costing.ApplyAsync(plans, pending, companyId, r.Date, r.ReversalSourceNumber ?? toReverse.FirstOrDefault()?.SourceNumber, baseCurrency, ct);
        await db.SaveChangesAsync(ct);
        return new StockPostingResult(await InfoAsync(pending.Values.ToList(), ct), adjustments);
    }

    public async Task<IReadOnlyList<StockEntryInfo>> EntriesForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        await InfoAsync(await db.StockEntries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId).OrderBy(e => e.EntryNumber).ToListAsync(ct), ct);

    // ---------------------------------------------------------------------------------------------

    /// <summary>The method of an item in the company: its group's, else the company's (D4).</summary>
    private static CostingMethod MethodOf(Item item, IReadOnlyDictionary<Guid, ItemGroup> groups, InventorySettings settings) =>
        item.GroupId is { } g && groups.TryGetValue(g, out var group) && group.CostingMethod is { } m ? m : settings.CostingMethod;

    private async Task<InventorySettings> SettingsAsync(Guid companyId, CancellationToken ct) =>
        await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new InventorySettings { CompanyId = companyId };

    /// <summary>Batch and serial rules of a line: batch items name a batch (a new one with its dates), serial items one serial per unit.</summary>
    private async Task TrackingAsync(Line line, StockPostingRequest r, CancellationToken ct)
    {
        var l = line.Request;
        var item = line.Item;
        line.Serials = TrackingNumbers.CheckSerials(item.Tracking, line.BaseQuantity, l.SerialNumbers);
        var number = TrackingNumbers.Normalize(l.BatchNumber);
        if (item.Tracking != ItemTracking.Batch)
        {
            if (number is not null && item.Tracking == ItemTracking.None)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { line = line.Index, batch = number });
            }

            if (number is null)
            {
                return;
            }
        }

        if (number is null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired, details: new { line = line.Index, item = item.Code });
        }

        line.BatchNumber = number;
        line.Batch = await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.ItemId == item.Id && b.Number == number, ct);
        if (line.Batch is { } batch)
        {
            if ((l.ExpiryDate is { } expiry && batch.ExpiryDate is { } known && expiry != known)
                || (l.ProductionDate is { } production && batch.ProductionDate is { } knownProduction && production != knownProduction))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchDates, details: new { line = line.Index, batch = number, expiry = batch.ExpiryDate });
            }

            line.ExpiryDate = batch.ExpiryDate;
            line.ProductionDate = batch.ProductionDate;
            if (line.Direction == StockDirection.Out && Fefo.IsExpired(batch.ExpiryDate, r.Date) && !l.AllowExpiredBatch && l.AppliesToEntryId is null
                && l.Kind is not (StockMovementKind.Scrap or StockMovementKind.PurchaseReturn))
            {
                throw ApiException.Conflict(InventoryErrorCodes.BatchExpired, details: new { line = line.Index, batch = number, expiry = batch.ExpiryDate });
            }
        }
        else
        {
            if (line.Direction == StockDirection.Out)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchNotFound, details: new { line = line.Index, batch = number });
            }

            if (item.HasExpiry && l.ExpiryDate is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.ExpiryRequired, details: new { line = line.Index, batch = number });
            }

            if (l.ExpiryDate is { } e && l.ProductionDate is { } p && e < p)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchDates, details: new { line = line.Index, batch = number });
            }

            line.ExpiryDate = l.ExpiryDate;
            line.ProductionDate = l.ProductionDate;
        }

    }

    /// <summary>
    /// Rule R8 per location, item and batch: a posting may not leave less than zero unless the policy allows it, or the warehouse (or company)
    /// allows negative stock and the user holds <c>sensitive.sellNegativeStock</c>. Serials, reversals and fixed applications never go below
    /// zero. Serials: received only when not in stock, issued only from where they are.
    /// </summary>
    private async Task CheckStockAsync(StockPostingRequest r, List<Line> lines, InventorySettings settings, CancellationToken ct)
    {
        var locationIds = lines.Select(l => l.Location.Id).Distinct().ToList();
        var itemIds = lines.Select(l => l.Item.Id).Distinct().ToList();
        var balances = await db.Balances.AsNoTracking().Where(b => locationIds.Contains(b.LocationId) && itemIds.Contains(b.ItemId))
            .ToDictionaryAsync(b => (b.LocationId, b.ItemId, b.BatchId), b => b.Quantity, ct);
        bool? userMay = null;
        foreach (var g in lines.GroupBy(l => (LocationId: l.Location.Id, ItemId: l.Item.Id, BatchId: l.Batch?.Id)))
        {
            var change = g.Sum(l => l.Direction == StockDirection.In ? l.BaseQuantity : -l.BaseQuantity);
            if (change >= 0)
            {
                continue;
            }

            var available = balances.GetValueOrDefault((g.Key.LocationId, g.Key.ItemId, g.Key.BatchId));
            if (available + change >= 0)
            {
                continue;
            }

            var first = g.First();
            var allowed = r.NegativeStock switch
            {
                NegativeStockPolicy.Allow => true,
                NegativeStockPolicy.Block => false,
                _ => (first.Warehouse.AllowNegativeStock ?? settings.AllowNegativeStock)
                     && (userMay ??= user.IsSystem || await permissions.HasAsync(Permissions.Sensitive.SellNegativeStock, ct)),
            };
            if (!allowed || g.Any(l => l.Item.Tracking == ItemTracking.Serial || l.Request.AppliesToEntryId is not null))
            {
                throw ApiException.Conflict(InventoryErrorCodes.NegativeStock, details: new
                {
                    item = first.Item.Code, warehouse = first.Warehouse.Code, location = first.Location.Code, batch = first.BatchNumber, available, requested = -change,
                });
            }
        }

        // Serials in request order (a move between locations takes a serial out, then in).
        var numbers = lines.SelectMany(l => l.Serials.Select(s => (l.Item.Id, s))).Distinct().ToList();
        if (numbers.Count == 0)
        {
            return;
        }

        var serialItems = numbers.Select(n => n.Id).Distinct().ToList();
        var serialNumbers = numbers.Select(n => n.s).Distinct().ToList();
        var known = await db.Serials.AsNoTracking().Where(s => serialItems.Contains(s.ItemId) && serialNumbers.Contains(s.Number))
            .ToDictionaryAsync(s => (s.ItemId, s.Number), ct);
        var state = known.ToDictionary(k => k.Key, k => (k.Value.Status, k.Value.LocationId));
        foreach (var line in lines)
        {
            foreach (var serial in line.Serials)
            {
                var key = (line.Item.Id, serial);
                var current = state.TryGetValue(key, out var s) ? s : ((SerialStatus Status, Guid? LocationId)?)null;
                if (line.Direction == StockDirection.In)
                {
                    if (current is { Status: SerialStatus.InStock })
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.SerialInStock, details: new { item = line.Item.Code, serial });
                    }

                    state[key] = (SerialStatus.InStock, line.Location.Id);
                }
                else
                {
                    if (current is not { Status: SerialStatus.InStock } c || c.LocationId != line.Location.Id)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.SerialNotInStock, details: new { item = line.Item.Code, serial });
                    }

                    state[key] = (SerialStatus.Issued, line.Location.Id);
                }
            }
        }
    }

    /// <summary>The serial's row, received or issued by the entry.</summary>
    private async Task<Guid> SerialAsync(StockEntry entry, string number, StockDirection direction, CancellationToken ct)
    {
        var serial = db.Serials.Local.FirstOrDefault(s => s.ItemId == entry.ItemId && s.Number == number)
                     ?? await db.Serials.FirstOrDefaultAsync(s => s.ItemId == entry.ItemId && s.Number == number, ct);
        if (serial is null)
        {
            serial = new SerialNumber { ItemId = entry.ItemId, Number = number, CreatedAt = entry.CreatedAt };
            db.Serials.Add(serial);
        }

        Move(serial, entry, direction);
        return serial.Id;
    }

    private static void Move(SerialNumber serial, StockEntry entry, StockDirection direction)
    {
        serial.Status = direction == StockDirection.In ? SerialStatus.InStock : SerialStatus.Issued;
        serial.CompanyId = entry.CompanyId;
        serial.WarehouseId = entry.WarehouseId;
        serial.LocationId = entry.LocationId;
        serial.BatchId = entry.BatchId;
        serial.LastEntryId = entry.Id;
        if (direction == StockDirection.In)
        {
            serial.ReceivedOn = entry.PostingDate;
        }
        else
        {
            serial.IssuedOn = entry.PostingDate;
        }
    }

    /// <summary>
    /// Numbers the new entries in posting order with one range of the sequence (the item locks are held, so an item's entries are numbered
    /// in the order they post; a rolled-back posting leaves a gap, which only orders, never counts).
    /// </summary>
    private async Task NumberAsync(IReadOnlyList<StockEntry> entries, CancellationToken ct)
    {
        if (entries.Count == 0)
        {
            return;
        }

        var first = (await db.Database.SqlQueryRaw<long>(
                "DECLARE @first sql_variant; EXEC sys.sp_sequence_get_range @sequence_name = N'[inv].[StockEntryNumbers]', @range_size = {0}, "
                + "@range_first_value = @first OUTPUT; SELECT CAST(@first AS bigint) AS [Value]", (long)entries.Count)
            .ToListAsync(ct))[0];
        for (var i = 0; i < entries.Count; i++)
        {
            entries[i].EntryNumber = first + i;
        }
    }

    /// <summary>The derived balances move with the entries (the item lock is held).</summary>
    private async Task BalancesAsync(IEnumerable<StockEntry> entries, CancellationToken ct)
    {
        var list = entries.ToList();
        if (list.Count == 0)
        {
            return;
        }

        var locationIds = list.Select(e => e.LocationId).Distinct().ToList();
        var itemIds = list.Select(e => e.ItemId).Distinct().ToList();
        var rows = await db.Balances.Where(b => locationIds.Contains(b.LocationId) && itemIds.Contains(b.ItemId)).ToListAsync(ct);
        var byKey = rows.ToDictionary(b => (b.LocationId, b.ItemId, b.BatchId));
        foreach (var e in list)
        {
            if (!byKey.TryGetValue((e.LocationId, e.ItemId, e.BatchId), out var row))
            {
                row = new StockBalance { CompanyId = e.CompanyId, WarehouseId = e.WarehouseId, LocationId = e.LocationId, ItemId = e.ItemId, BatchId = e.BatchId, LastDate = e.PostingDate };
                db.Balances.Add(row);
                byKey[(e.LocationId, e.ItemId, e.BatchId)] = row;
            }

            row.Quantity += e.Quantity;
            if (e.PostingDate > row.LastDate)
            {
                row.LastDate = e.PostingDate;
            }
        }
    }

    /// <summary>Per inventory account, the source steps' posted lines must equal what was prepared (or mirrored).</summary>
    private async Task CheckJournalAsync(string sourceType, Guid sourceId, IEnumerable<string> steps, IReadOnlySet<Guid> accounts, IReadOnlyDictionary<Guid, decimal> expected,
        CancellationToken ct)
    {
        var posted = new Dictionary<Guid, decimal>();
        foreach (var step in steps.Distinct())
        {
            foreach (var t in await ledger.SourceAccountTotalsAsync(sourceType, sourceId, step, ct))
            {
                posted[t.AccountId] = posted.GetValueOrDefault(t.AccountId) + t.NetBase;
            }
        }

        foreach (var account in accounts)
        {
            if (posted.GetValueOrDefault(account) != expected.GetValueOrDefault(account))
            {
                throw ApiException.Conflict(InventoryErrorCodes.LedgerMismatch, "The entry does not carry the inventory lines that were prepared.",
                    new { accountId = account, expected = expected.GetValueOrDefault(account), posted = posted.GetValueOrDefault(account) });
            }
        }
    }

    /// <summary>
    /// The journal lines of a posting: per line, Inventory (the warehouse's branch) against its counter account (the document's branch,
    /// with the line's dimensions); a transfer's two inventory lines balance each other. Netted per account, branch and dimensions.
    /// </summary>
    private static IReadOnlyList<JournalLineRequest> JournalLines(StockPostingRequest r, List<Line> lines, string baseCurrency)
    {
        var journal = new List<JournalLineRequest>();
        var description = r.Description ?? r.SourceNumber;
        foreach (var line in lines.Where(l => l.CostAmount != 0))
        {
            var amount = line.Direction == StockDirection.In ? line.CostAmount : -line.CostAmount;
            journal.Add(NewLine(line.InventoryAccountId, line.Warehouse.BranchId, amount, baseCurrency, description));
            if (line.CostFrom is null && !line.Paired && line.CounterAccountId is { } counter)
            {
                journal.Add(NewLine(counter, r.BranchId, -amount, baseCurrency, description) with
                {
                    CostCenterId = line.Request.CostCenterId, ProjectId = line.Request.ProjectId, SalesRepId = line.Request.SalesRepId,
                });
            }
        }

        return Net(journal, baseCurrency);
    }

    private static JournalLineRequest NewLine(Guid account, Guid branch, decimal amount, string baseCurrency, string? description) => new()
    {
        AccountId = account, BranchId = branch, Debit = amount > 0 ? amount : 0, Credit = amount < 0 ? -amount : 0, CurrencyCode = baseCurrency, ExchangeRate = 1m,
        DebitBase = amount > 0 ? amount : null, CreditBase = amount < 0 ? -amount : null, Description = description,
    };

    private static IReadOnlyList<JournalLineRequest> Net(List<JournalLineRequest> lines, string baseCurrency) =>
        lines.GroupBy(l => (l.AccountId, l.BranchId, l.CostCenterId, l.ProjectId, l.SalesRepId))
            .Select(g => (g.Key, Amount: g.Sum(l => l.Debit - l.Credit), Description: g.First().Description))
            .Where(x => x.Amount != 0)
            .Select(x => NewLine(x.Key.AccountId, x.Key.BranchId, x.Amount, baseCurrency, x.Description) with
            {
                CostCenterId = x.Key.CostCenterId, ProjectId = x.Key.ProjectId, SalesRepId = x.Key.SalesRepId,
            })
            .ToList();

    private ValueEntry Value(StockEntry entry, ValueEntryType type, decimal amount, DateOnly date, string sourceType, Guid sourceId, string? sourceNumber, string step,
        DateTimeOffset now) => new()
    {
        CompanyId = entry.CompanyId, BranchId = entry.BranchId, ItemId = entry.ItemId, ItemGroupId = entry.ItemGroupId, WarehouseId = entry.WarehouseId, StockEntryId = entry.Id,
        EntryDate = entry.PostingDate, PostingDate = date, Type = type, Quantity = type == ValueEntryType.Direct ? entry.Quantity : 0, CostAmount = amount,
        InventoryAccountId = entry.InventoryAccountId, CounterAccountId = entry.CounterAccountId, SourceType = sourceType, SourceId = sourceId,
        SourceNumber = InventoryText.Trim(sourceNumber, 60), Step = step, CreatedAt = now, CreatedBy = user.UserId,
    };

    /// <summary>A line's given value spread over its serials (the last takes the rounding).</summary>
    private static decimal[]? Split(decimal? total, int count, int decimals)
    {
        if (total is not { } value || count == 0)
        {
            return null;
        }

        var result = new decimal[count];
        var left = value;
        for (var i = 0; i < count; i++)
        {
            result[i] = i == count - 1 ? left : Math.Round(value / count, decimals, MidpointRounding.AwayFromZero);
            left -= result[i];
        }

        return result;
    }

    private async Task<IReadOnlyList<StockEntryInfo>> InfoAsync(IReadOnlyList<StockEntry> entries, CancellationToken ct)
    {
        if (entries.Count == 0)
        {
            return [];
        }

        var ids = entries.Select(e => e.Id).ToList();
        var costs = await db.ValueEntries.AsNoTracking().Where(v => ids.Contains(v.StockEntryId)).GroupBy(v => v.StockEntryId)
            .Select(g => new { g.Key, Total = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Total, ct);
        var batchIds = entries.Where(e => e.BatchId is not null).Select(e => e.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Number, ct);
        foreach (var b in db.Batches.Local.Where(b => batchIds.Contains(b.Id)))
        {
            batches[b.Id] = b.Number;
        }

        var serialIds = entries.Where(e => e.SerialId is not null).Select(e => e.SerialId!.Value).Distinct().ToList();
        var serials = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        return entries.Select(e => new StockEntryInfo(e.Id, e.EntryNumber, e.PostingDate, e.CompanyId, e.BranchId, e.ItemId, e.WarehouseId, e.LocationId, e.BatchId,
            e.BatchId is { } b ? batches.GetValueOrDefault(b) : null, e.SerialId, e.SerialId is { } s ? serials.GetValueOrDefault(s) : null, e.Kind, e.Quantity, e.UnitId,
            e.DocumentQuantity, costs.GetValueOrDefault(e.Id), e.SourceType, e.SourceId, e.SourceNumber, e.SourceLineKey, e.Step, e.AppliesToEntryId, e.ReversalOfId)).ToList();
    }
}
