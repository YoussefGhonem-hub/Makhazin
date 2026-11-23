using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>
/// A stock entry a posting is about to write, for the plan. <see cref="Booked"/> is the value it will be written with when it is known (an
/// inbound line's cost, a mirror's original cost); null means the plan says what it costs (an issue at the current cost).
/// </summary>
public sealed record NewMove(Guid EntryId, DateOnly Date, decimal Quantity, Guid? AppliesTo, decimal? Booked);

/// <summary>An item's plan to make: its locked cost row, its method, the posting's new entries and the late costs on existing ones.</summary>
public sealed record PlanRequest(ItemCost Row, CostingMethod Method, IReadOnlyList<NewMove> Moves, IReadOnlyDictionary<Guid, decimal> ValueChanges);

/// <summary>The cost plan of one item: the replay, what the replayed entries hold now, and whether it replayed a window of the ledger.</summary>
public sealed class ItemPlan(Guid itemId, CostingMethod method, ItemCost row, CostReplay replay, IReadOnlyDictionary<Guid, (decimal Total, decimal Rounding)> booked,
    IReadOnlyList<NewMove> moves)
{
    public Guid ItemId { get; } = itemId;
    public CostingMethod Method { get; } = method;
    public ItemCost Row { get; } = row;
    public CostReplay Replay { get; } = replay;

    /// <summary>The value entries of the replayed existing entries (with the late costs being added), and the rounding part of them.</summary>
    public IReadOnlyDictionary<Guid, (decimal Total, decimal Rounding)> Booked { get; } = booked;

    public IReadOnlyList<NewMove> Moves { get; } = moves;
    public long Version { get; } = row.Version;

    /// <summary>The cost of a new entry the plan prices (its direct cost, then its rounding share).</summary>
    public (decimal Direct, decimal Rounding) Own(Guid entryId) => (Replay.Expected.GetValueOrDefault(entryId), Replay.Residual.GetValueOrDefault(entryId));

    /// <summary>What every entry (existing, or new with a known value) must be adjusted by: (entry, adjustment, rounding).</summary>
    public IEnumerable<(Guid EntryId, decimal Adjustment, decimal Rounding)> Adjustments()
    {
        foreach (var (entryId, booked) in Booked)
        {
            var adjustment = Replay.Expected.GetValueOrDefault(entryId) - (booked.Total - booked.Rounding);
            var rounding = Replay.Residual.GetValueOrDefault(entryId) - booked.Rounding;
            if (adjustment != 0 || rounding != 0)
            {
                yield return (entryId, adjustment, rounding);
            }
        }

        foreach (var (entryId, delta) in Replay.Deltas.Where(d => d.Value != 0))
        {
            yield return (entryId, delta, 0);
        }

        foreach (var m in Moves.Where(m => m.Booked is not null && (m.AppliesTo is not null || m.Quantity < 0)))
        {
            var adjustment = Replay.Expected.GetValueOrDefault(m.EntryId) - m.Booked!.Value;
            var rounding = Replay.Residual.GetValueOrDefault(m.EntryId);
            if (adjustment != 0 || rounding != 0)
            {
                yield return (m.EntryId, adjustment, rounding);
            }
        }
    }
}

/// <summary>
/// The cost side of the stock ledger (ADR 0010 §3): locks an item's cost row, plans what a posting costs with <see cref="CostEngine"/>
/// (forward from the item's saved pool, or by replaying the ledger from the earliest date a back-dated entry or a late cost touches),
/// writes the cost adjustments the plan finds in their own journal entries, and saves the new pool.
/// </summary>
public sealed class CostingService(InventoryDbContext db, IJournalPoster poster, IPostingSetup setup, TimeProvider time, Makhazin.BuildingBlocks.Security.ICurrentUser user)
{
    /// <summary>
    /// Locks the cost rows of the items in the company, creating the missing ones (under a key-range lock, so two first postings of an item
    /// create one row). Every posting of an item holds this lock until its transaction ends, so postings of one item run one after the other.
    /// The items travel as one JSON parameter: two statements whose text is the same for 1 or 1,000 items (compiled once), each row sought
    /// by its key and locked alone.
    /// </summary>
    public async Task<Dictionary<Guid, ItemCost>> LockAsync(Guid companyId, IEnumerable<Guid> itemIds, Func<Guid, CostingMethod> method, CancellationToken ct)
    {
        var result = new Dictionary<Guid, ItemCost>();
        var wanted = itemIds.Distinct().ToList();
        await SelectLockedAsync(companyId, wanted, result, ct);
        var missing = wanted.Where(i => !result.ContainsKey(i)).ToList();
        if (missing.Count == 0)
        {
            return result;
        }

        var rows = Json(missing.Select(itemId => new { i = NewId.Next(), t = itemId, m = method(itemId).ToString() }));
        await db.Database.ExecuteSqlRawAsync(
            "INSERT INTO [inv].[ItemCosts] ([Id], [CompanyId], [ItemId], [Method], [Quantity], [Value], [LastUnitCost], [LastDate], [LastEntryNumber], [SliceCount], [Version]) "
            + "SELECT v.[Id], {0}, v.[ItemId], v.[Method], 0, 0, 0, NULL, 0, 0, 0 "
            + "FROM OPENJSON({1}) WITH ([Id] uniqueidentifier '$.i', [ItemId] uniqueidentifier '$.t', [Method] nvarchar(40) '$.m') AS v "
            + "WHERE NOT EXISTS (SELECT 1 FROM [inv].[ItemCosts] AS c WITH (UPDLOCK, HOLDLOCK) WHERE c.[CompanyId] = {0} AND c.[ItemId] = v.[ItemId]) "
            + "OPTION (LOOP JOIN)",
            [companyId, rows], ct);
        await SelectLockedAsync(companyId, missing, result, ct);
        return result;
    }

    private async Task SelectLockedAsync(Guid companyId, IReadOnlyList<Guid> itemIds, Dictionary<Guid, ItemCost> result, CancellationToken ct)
    {
        // The ids drive the join: each row is sought by (company, item) and locked alone, never a range of the company's rows.
        foreach (var row in await db.ItemCosts.FromSqlRaw(
                         "SELECT c.* FROM OPENJSON({1}) WITH ([ItemId] uniqueidentifier '$') AS v "
                         + "INNER LOOP JOIN [inv].[ItemCosts] AS c WITH (UPDLOCK, ROWLOCK, FORCESEEK) ON c.[CompanyId] = {0} AND c.[ItemId] = v.[ItemId]",
                         companyId, Json(itemIds))
                     .ToListAsync(ct))
        {
            result[row.ItemId] = row;
        }
    }

    /// <summary>A JSON parameter typed nvarchar(max) whatever its length, so the statement keeps one plan.</summary>
    private static Microsoft.Data.SqlClient.SqlParameter Json(object value) =>
        new() { SqlDbType = System.Data.SqlDbType.NVarChar, Size = -1, Value = System.Text.Json.JsonSerializer.Serialize(value) };

    /// <summary>
    /// Plans the cost of an item's new entries (and late costs on existing ones). Forward (every new entry on or after the item's last date,
    /// no late cost): from the saved pool, without reading the ledger. Otherwise: a replay from the earliest date touched; the weighted
    /// average starts from the sums before that date when the stock was not negative then, FIFO replays the item's whole history.
    /// </summary>
    public async Task<ItemPlan> PlanAsync(ItemCost row, CostingMethod method, IReadOnlyList<NewMove> moves, IReadOnlyDictionary<Guid, decimal> valueChanges, int decimals,
        CancellationToken ct) => (await PlanManyAsync([new PlanRequest(row, method, moves, valueChanges)], decimals, ct))[0];

    /// <summary>
    /// The plans of a posting's items (<see cref="PlanAsync"/> for each, in order), read together: the pools' layers, the history windows
    /// and their value sums, the sums before a window and the entries fixed applications point at take a few queries for the whole
    /// posting, not a few per item. Each item's replay is the same as on its own.
    /// </summary>
    public async Task<IReadOnlyList<ItemPlan>> PlanManyAsync(IReadOnlyList<PlanRequest> requests, int decimals, CancellationToken ct)
    {
        var plans = new ItemPlan[requests.Count];
        var forward = new List<int>();
        var replays = new List<int>();
        for (var i = 0; i < requests.Count; i++)
        {
            var (row, _, moves, changes) = requests[i];
            (changes.Count == 0 && (row.LastDate is null || moves.All(m => m.Date >= row.LastDate)) ? forward : replays).Add(i);
        }

        if (forward.Count > 0)
        {
            // From the saved pool, without reading the ledger.
            var layers = await LayersAsync(forward.Select(i => requests[i].Row).Where(r => r.SliceCount > 0), ct);
            var outside = await OutsideAsync(forward.SelectMany(i => OutsideOf(requests[i].Moves, requests[i].Moves.Select(m => m.EntryId).ToHashSet())), ct);
            foreach (var i in forward)
            {
                var (row, method, moves, _) = requests[i];
                var slices = row.SliceCount == 0 ? [] : layers.GetValueOrDefault((row.CompanyId, row.ItemId)) ?? [];
                var pool = new CostPool
                {
                    Quantity = row.Quantity, Value = row.Value, LastUnitCost = row.LastUnitCost,
                    Layers = slices.Where(s => s.Kind == CostLayerKind.Layer).Select(s => new CostSlice(s.EntryId, s.Quantity, s.Value)).ToList(),
                    Deficits = slices.Where(s => s.Kind == CostLayerKind.Deficit).Select(s => new CostSlice(s.EntryId, s.Quantity, s.Value)).ToList(),
                };
                var replay = CostEngine.Run(method, pool, News(moves).OrderBy(m => m.Date).ThenBy(m => m.Order),
                    Lookup(outside, OutsideOf(moves, moves.Select(m => m.EntryId).ToHashSet())), decimals);
                plans[i] = new ItemPlan(row.ItemId, method, row, replay, new Dictionary<Guid, (decimal, decimal)>(), moves);
            }
        }

        if (replays.Count > 0)
        {
            await ReplayAsync(requests, replays, plans, decimals, ct);
        }

        return plans;
    }

    /// <summary>
    /// The replays: from the earliest date a new entry or a late cost touches; the weighted average starts from the sums before that date
    /// when the stock was not negative then, FIFO replays the item's whole history.
    /// </summary>
    private async Task ReplayAsync(IReadOnlyList<PlanRequest> requests, IReadOnlyList<int> indexes, ItemPlan[] plans, int decimals, CancellationToken ct)
    {
        var changedIds = indexes.SelectMany(i => requests[i].ValueChanges.Keys).Distinct().ToList();
        var dates = changedIds.Count == 0 ? new Dictionary<Guid, DateOnly>()
            : await db.StockEntries.AsNoTracking().Where(e => changedIds.Contains(e.Id)).ToDictionaryAsync(e => e.Id, e => e.PostingDate, ct);
        var from = new Dictionary<int, DateOnly>();
        var starts = new Dictionary<int, CostPool>();
        foreach (var i in indexes)
        {
            var (row, method, moves, changes) = requests[i];
            from[i] = method == CostingMethod.Average
                ? moves.Select(m => m.Date).Concat(changes.Keys.Where(dates.ContainsKey).Select(id => dates[id])).DefaultIfEmpty(row.LastDate ?? DateOnly.MinValue).Min()
                : DateOnly.MinValue;
            starts[i] = new CostPool();
        }

        foreach (var group in indexes.Where(i => requests[i].Method == CostingMethod.Average).GroupBy(i => (requests[i].Row.CompanyId, Date: from[i])))
        {
            var (companyId, date) = group.Key;
            var itemIds = group.Select(i => requests[i].Row.ItemId).Distinct().ToList();
            var quantities = await db.StockEntries.Where(e => e.CompanyId == companyId && itemIds.Contains(e.ItemId) && e.PostingDate < date)
                .GroupBy(e => e.ItemId).Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
            var values = await db.ValueEntries.Where(v => v.CompanyId == companyId && itemIds.Contains(v.ItemId) && v.EntryDate < date)
                .GroupBy(v => v.ItemId).Select(g => new { g.Key, Value = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Value, ct);
            var lastCosts = await LastInboundUnitCostsAsync(companyId, itemIds.Where(id => quantities.GetValueOrDefault(id) == 0).ToList(), date, ct);
            foreach (var i in group)
            {
                var itemId = requests[i].Row.ItemId;
                var quantity = quantities.GetValueOrDefault(itemId);
                if (quantity >= 0)
                {
                    var value = values.GetValueOrDefault(itemId);
                    starts[i].Quantity = quantity;
                    starts[i].Value = value;
                    starts[i].LastUnitCost = quantity > 0 ? Math.Round(value / quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : lastCosts.GetValueOrDefault(itemId);
                }
                else
                {
                    from[i] = DateOnly.MinValue;
                }
            }
        }

        // The windows of the ledger, per start date: the entries in date and posting order, and what their value entries hold.
        var existing = new Dictionary<int, List<CostMove>>();
        var sums = new Dictionary<(Guid ItemId, Guid EntryId), (decimal Total, decimal Rounding)>();
        foreach (var group in indexes.GroupBy(i => (requests[i].Row.CompanyId, Date: from[i])))
        {
            var (companyId, date) = group.Key;
            var itemIds = group.Select(i => requests[i].Row.ItemId).Distinct().ToList();
            var entries = (await db.StockEntries.AsNoTracking()
                    .Where(e => e.CompanyId == companyId && itemIds.Contains(e.ItemId) && e.PostingDate >= date)
                    .Select(e => new { e.ItemId, e.Id, e.PostingDate, e.EntryNumber, e.Quantity, e.AppliesToEntryId })
                    .ToListAsync(ct))
                .ToLookup(e => e.ItemId);
            foreach (var s in await db.ValueEntries.AsNoTracking()
                         .Where(v => v.CompanyId == companyId && itemIds.Contains(v.ItemId) && v.EntryDate >= date)
                         .GroupBy(v => new { v.ItemId, v.StockEntryId })
                         .Select(g => new { g.Key.ItemId, g.Key.StockEntryId, Total = g.Sum(v => v.CostAmount), Rounding = g.Sum(v => v.Type == ValueEntryType.Rounding ? v.CostAmount : 0) })
                         .ToListAsync(ct))
            {
                sums[(s.ItemId, s.StockEntryId)] = (s.Total, s.Rounding);
            }

            foreach (var i in group)
            {
                existing[i] = entries[requests[i].Row.ItemId].OrderBy(e => e.PostingDate).ThenBy(e => e.EntryNumber)
                    .Select(e => new CostMove(e.Id, e.PostingDate, e.EntryNumber, e.Quantity, 0, e.AppliesToEntryId)).ToList();
            }
        }

        var windows = new Dictionary<int, (List<CostMove> Replayed, Dictionary<Guid, (decimal Total, decimal Rounding)> Booked)>();
        foreach (var i in indexes)
        {
            var (row, _, moves, changes) = requests[i];
            var booked = new Dictionary<Guid, (decimal Total, decimal Rounding)>();
            var replayed = new List<CostMove>(existing[i].Count + moves.Count);
            foreach (var e in existing[i])
            {
                var s = sums.TryGetValue((row.ItemId, e.EntryId), out var found) ? found : ((decimal Total, decimal Rounding)?)null;
                var total = (s?.Total ?? 0) + changes.GetValueOrDefault(e.EntryId);
                booked[e.EntryId] = (total, s?.Rounding ?? 0);
                replayed.Add(e with { Booked = total });
            }

            replayed.AddRange(News(moves));
            windows[i] = (replayed, booked);
        }

        var targets = await OutsideAsync(indexes.SelectMany(i => OutsideOf(windows[i].Replayed)), ct);
        foreach (var i in indexes)
        {
            var (row, method, moves, _) = requests[i];
            var (replayed, booked) = windows[i];
            var result = CostEngine.Run(method, starts[i], replayed.OrderBy(m => m.Date).ThenBy(m => m.Order), Lookup(targets, OutsideOf(replayed)), decimals);
            plans[i] = new ItemPlan(row.ItemId, method, row, result, booked, moves);
        }
    }

    /// <summary>The new entries as the engine orders them: after every existing entry of their date, in the request's order.</summary>
    private static List<CostMove> News(IReadOnlyList<NewMove> moves)
    {
        const long order = long.MaxValue / 2;
        return moves.Select((m, i) => new CostMove(m.EntryId, m.Date, order + i, m.Quantity, m.Booked ?? 0, m.AppliesTo)).ToList();
    }

    /// <summary>The entries new moves apply to that are not themselves new.</summary>
    private static IEnumerable<Guid> OutsideOf(IReadOnlyList<NewMove> moves, HashSet<Guid> newIds) =>
        moves.Where(m => m.AppliesTo is not null && !newIds.Contains(m.AppliesTo.Value)).Select(m => m.AppliesTo!.Value);

    /// <summary>The entries a replay applies to that are outside its window.</summary>
    private static IEnumerable<Guid> OutsideOf(List<CostMove> replayed)
    {
        var inWindow = replayed.Select(m => m.EntryId).ToHashSet();
        return replayed.Where(m => m.AppliesTo is not null && !inWindow.Contains(m.AppliesTo.Value)).Select(m => m.AppliesTo!.Value);
    }

    /// <summary>
    /// Writes a plan's cost adjustments as value entries and posts them, grouped by date, in cost adjustment entries (Inventory against the
    /// entry's own counter account, at the later of the entry's date and the trigger's), then saves the item's new pool.
    /// </summary>
    public async Task<IReadOnlyList<CostAdjustmentInfo>> ApplyAsync(IReadOnlyList<ItemPlan> plans, IReadOnlyDictionary<Guid, StockEntry> pending, Guid companyId,
        DateOnly triggerDate, string? triggerNumber, string baseCurrency, CancellationToken ct)
    {
        var adjustments = plans.SelectMany(p => p.Adjustments().Select(a => (Plan: p, a.EntryId, a.Adjustment, a.Rounding))).ToList();
        var result = new List<CostAdjustmentInfo>();
        if (adjustments.Count > 0)
        {
            var missing = adjustments.Select(a => a.EntryId).Where(id => !pending.ContainsKey(id)).Distinct().ToList();
            var entries = new Dictionary<Guid, StockEntry>(pending);
            foreach (var e in await db.StockEntries.AsNoTracking().Where(e => missing.Contains(e.Id)).ToListAsync(ct))
            {
                entries[e.Id] = e;
            }

            var runId = NewId.Next();
            var now = time.GetUtcNow();
            var values = new List<ValueEntry>();
            foreach (var (_, entryId, adjustment, rounding) in adjustments)
            {
                var entry = entries[entryId];
                var date = entry.PostingDate > triggerDate ? entry.PostingDate : triggerDate;
                foreach (var (type, amount) in new[] { (ValueEntryType.Adjustment, adjustment), (ValueEntryType.Rounding, rounding) })
                {
                    if (amount == 0)
                    {
                        continue;
                    }

                    var counter = entry.CounterAccountId ?? await setup.ResolveAsync(companyId, PostingPurposes.CostOfGoodsSold, entry.ItemGroupId, ct: ct);
                    values.Add(new ValueEntry
                    {
                        CompanyId = entry.CompanyId, BranchId = entry.BranchId, ItemId = entry.ItemId, ItemGroupId = entry.ItemGroupId, WarehouseId = entry.WarehouseId,
                        StockEntryId = entry.Id, EntryDate = entry.PostingDate, PostingDate = date, Type = type, CostAmount = amount,
                        InventoryAccountId = entry.InventoryAccountId, CounterAccountId = counter, SourceType = InventorySourceTypes.CostAdjustment, SourceId = runId,
                        SourceNumber = triggerNumber, Step = date.ToString("yyyyMMdd", System.Globalization.CultureInfo.InvariantCulture), CreatedAt = now, CreatedBy = user.UserId,
                    });
                    result.Add(new CostAdjustmentInfo(entry.Id, entry.ItemId, date, type, amount, runId));
                }
            }

            await PostAsync(values, entries, companyId, triggerDate, triggerNumber, baseCurrency, ct);
            db.ValueEntries.AddRange(values);
        }

        // The new pools are saved with the posting's own save (the rows are [SetBasedWrites]: one statement for a long document).
        var byItem = pending.Values.ToLookup(e => e.ItemId);
        foreach (var plan in plans)
        {
            await SaveStateAsync(plan, byItem[plan.ItemId], ct);
        }

        return result;
    }

    /// <summary>The cost adjustment entries, one per date (falling back to the trigger's date when that period is closed).</summary>
    private async Task PostAsync(List<ValueEntry> values, IReadOnlyDictionary<Guid, StockEntry> entries, Guid companyId, DateOnly triggerDate, string? triggerNumber,
        string baseCurrency, CancellationToken ct)
    {
        foreach (var byDate in values.GroupBy(v => v.PostingDate).ToList())
        {
            var lines = new List<JournalLineRequest>();
            foreach (var g in byDate.GroupBy(v => (v.InventoryAccountId, v.CounterAccountId, v.BranchId, entries[v.StockEntryId].CostCenterId, entries[v.StockEntryId].ProjectId,
                         entries[v.StockEntryId].SalesRepId, entries[v.StockEntryId].DocumentBranchId)))
            {
                var amount = g.Sum(v => v.CostAmount);
                if (amount == 0)
                {
                    continue;
                }

                var abs = Math.Abs(amount);
                var description = "تسوية تكلفة المخزون | Inventory cost adjustment" + (triggerNumber is null ? "" : $" · {triggerNumber}");
                lines.Add(new JournalLineRequest
                {
                    AccountId = g.Key.InventoryAccountId, BranchId = g.Key.BranchId, Debit = amount > 0 ? abs : 0, Credit = amount < 0 ? abs : 0, CurrencyCode = baseCurrency,
                    ExchangeRate = 1m, DebitBase = amount > 0 ? abs : null, CreditBase = amount < 0 ? abs : null, Description = description, Reference = triggerNumber,
                });
                lines.Add(new JournalLineRequest
                {
                    AccountId = g.Key.CounterAccountId!.Value, BranchId = g.Key.DocumentBranchId, Debit = amount < 0 ? abs : 0, Credit = amount > 0 ? abs : 0,
                    CurrencyCode = baseCurrency, ExchangeRate = 1m, DebitBase = amount < 0 ? abs : null, CreditBase = amount > 0 ? abs : null, Description = description,
                    CostCenterId = g.Key.CostCenterId, ProjectId = g.Key.ProjectId, SalesRepId = g.Key.SalesRepId, Reference = triggerNumber,
                });
            }

            if (lines.Count == 0)
            {
                continue;
            }

            var first = byDate.First();
            var request = new JournalRequest
            {
                CompanyId = companyId, Date = byDate.Key, SourceType = InventorySourceTypes.CostAdjustment, SourceId = first.SourceId, SourceNumber = triggerNumber,
                Step = first.Step, Description = "تسوية تكلفة المخزون | Inventory cost adjustment", CurrencyCode = baseCurrency, ExchangeRate = 1m,
                Origin = JournalOrigin.System, Lines = lines,
            };
            try
            {
                await poster.PostAsync(request, ct);
            }
            catch (ApiException e) when (e.Code == AccountingErrorCodes.PeriodClosed && byDate.Key != triggerDate)
            {
                // The issue's period is closed: the adjustment goes to the trigger's date, which is open (the trigger itself just posted there).
                var step = triggerDate.ToString("yyyyMMdd", System.Globalization.CultureInfo.InvariantCulture) + "c";
                foreach (var v in byDate)
                {
                    v.PostingDate = triggerDate;
                    v.Step = step;
                }

                await poster.PostAsync(request with { Date = triggerDate, Step = step }, ct);
            }
        }
    }

    /// <summary>Saves the plan's end pool on the item's cost row and its layers and deficits.</summary>
    private async Task SaveStateAsync(ItemPlan plan, IEnumerable<StockEntry> written, CancellationToken ct)
    {
        var row = plan.Row;
        var end = plan.Replay.End;
        if (row.SliceCount > 0)
        {
            await db.CostLayers.Where(l => l.CompanyId == row.CompanyId && l.ItemId == row.ItemId).ExecuteDeleteAsync(ct);
        }

        var seq = 0;
        foreach (var l in end.Layers)
        {
            db.CostLayers.Add(new CostLayer { CompanyId = row.CompanyId, ItemId = row.ItemId, Kind = CostLayerKind.Layer, Sequence = seq++, EntryId = l.EntryId, Quantity = l.Quantity, Value = l.Value });
        }

        foreach (var d in end.Deficits)
        {
            db.CostLayers.Add(new CostLayer { CompanyId = row.CompanyId, ItemId = row.ItemId, Kind = CostLayerKind.Deficit, Sequence = seq++, EntryId = d.EntryId, Quantity = d.Quantity, Value = d.Value });
        }

        row.Method = plan.Method;
        row.Quantity = end.Quantity;
        row.Value = end.Value;
        row.LastUnitCost = end.LastUnitCost;
        var last = written.Select(e => (DateOnly?)e.PostingDate).DefaultIfEmpty(null).Max();
        if (last is { } d1 && (row.LastDate is null || d1 > row.LastDate))
        {
            row.LastDate = d1;
        }

        row.SliceCount = end.Layers.Count + end.Deficits.Count;
        row.Version++;
    }

    /// <summary>The FIFO layers and deficits of the rows (that have some), in order, per company and item: one query per company.</summary>
    private async Task<Dictionary<(Guid CompanyId, Guid ItemId), List<CostLayer>>> LayersAsync(IEnumerable<ItemCost> rows, CancellationToken ct)
    {
        var result = new Dictionary<(Guid, Guid), List<CostLayer>>();
        foreach (var byCompany in rows.GroupBy(r => r.CompanyId))
        {
            var itemIds = byCompany.Select(r => r.ItemId).Distinct().ToList();
            foreach (var g in (await db.CostLayers.AsNoTracking().Where(l => l.CompanyId == byCompany.Key && itemIds.Contains(l.ItemId)).ToListAsync(ct)).GroupBy(l => l.ItemId))
            {
                result[(byCompany.Key, g.Key)] = g.OrderBy(l => l.Sequence).ToList();
            }
        }

        return result;
    }

    /// <summary>Entries before the window that a fixed application points at: their quantity and value (an issue's value is its cost, positive).</summary>
    private async Task<Dictionary<Guid, (decimal Quantity, decimal Value)>> OutsideAsync(IEnumerable<Guid> ids, CancellationToken ct)
    {
        var wanted = ids.Distinct().ToList();
        if (wanted.Count == 0)
        {
            return [];
        }

        var entries = await db.StockEntries.AsNoTracking().Where(e => wanted.Contains(e.Id)).Select(e => new { e.Id, e.Quantity }).ToListAsync(ct);
        var values = await db.ValueEntries.AsNoTracking().Where(v => wanted.Contains(v.StockEntryId)).GroupBy(v => v.StockEntryId)
            .Select(g => new { g.Key, Total = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Total, ct);
        return entries.ToDictionary(e => e.Id, e => (Math.Abs(e.Quantity), e.Quantity >= 0 ? values.GetValueOrDefault(e.Id) : -values.GetValueOrDefault(e.Id)));
    }

    /// <summary>The engine's lookup of one item's outside entries (only those its own moves name).</summary>
    private static Func<Guid, (decimal Quantity, decimal Value)?> Lookup(Dictionary<Guid, (decimal Quantity, decimal Value)> all, IEnumerable<Guid> ids)
    {
        var map = ids.Distinct().Where(all.ContainsKey).ToDictionary(id => id, id => all[id]);
        return id => map.TryGetValue(id, out var v) ? v : null;
    }

    /// <summary>The unit cost of each item's last receipt before a date (0 without one): what an issue from an empty pool is valued at.</summary>
    private async Task<Dictionary<Guid, decimal>> LastInboundUnitCostsAsync(Guid companyId, IReadOnlyList<Guid> itemIds, DateOnly before, CancellationToken ct)
    {
        if (itemIds.Count == 0)
        {
            return [];
        }

        var last = await db.StockEntries.AsNoTracking()
            .Where(e => e.CompanyId == companyId && itemIds.Contains(e.ItemId) && e.PostingDate < before && e.Quantity > 0)
            .GroupBy(e => e.ItemId)
            .Select(g => g.OrderByDescending(e => e.PostingDate).ThenByDescending(e => e.EntryNumber).First())
            .ToListAsync(ct);
        var ids = last.Select(e => e.Id).ToList();
        var values = ids.Count == 0 ? new Dictionary<Guid, decimal>()
            : await db.ValueEntries.Where(v => ids.Contains(v.StockEntryId)).GroupBy(v => v.StockEntryId)
                .Select(g => new { g.Key, Total = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Total, ct);
        return last.ToDictionary(e => e.ItemId, e => Math.Round(values.GetValueOrDefault(e.Id) / e.Quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero));
    }
}
