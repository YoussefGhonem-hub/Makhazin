using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>
/// The warehouse flow engine (P10, SPEC §5.2, ADR 0011 §1). A source creates a flow; each step moves the goods between the flow's locations
/// through the stock ledger:
/// <list type="bullet">
/// <item>the external step (receive, ship) posts under the source's identity (its type, id and number, step <c>{flow}:{step}:{n}</c>) with its
/// journal entry: Inventory against the line's counter purpose (<c>grni</c>, <c>cogs</c>), valued at the source's cost on the way in and at the
/// current cost on the way out;</item>
/// <item>the steps inside the warehouse (inspect, put away, pick, pack) are transfer pairs under the flow's identity: no value change and no
/// journal entry (one warehouse, one branch).</item>
/// </list>
/// The source's <see cref="IWarehouseFlowListener"/> is told in the same transaction, with the exact quantities, batches, serials and costs.
/// </summary>
internal sealed class WarehouseFlowService(
    InventoryDbContext db,
    IStockLedger ledger,
    IJournalPoster poster,
    IGeneralLedger generalLedger,
    IExchangeRates rates,
    IssueRulesService issueRules,
    StockCommitmentService commitments,
    IOrganizationDirectory organization,
    TenantDatabase database,
    IServiceProvider services,
    ICurrentUser user,
    TimeProvider time) : IWarehouseFlows
{
    public const int MaxLines = 500;

    /// <summary>A part of a line a step moves (a serial item: its serials; a batch item: one batch).</summary>
    private sealed record Planned(WarehouseFlowLine Line, Guid? From, Guid? To, string? Batch, DateOnly? Production, DateOnly? Expiry, IReadOnlyList<string> Serials,
        decimal BaseQuantity, bool Rejected);

    /// <summary>What creating a one-step flow has just read (its items with their units, the unit decimals, the locations), for its step.</summary>
    private sealed record Preloaded(Dictionary<Guid, Item> Items, Dictionary<Guid, int> Decimals, List<StockLocation> Locations);

    /// <summary>Goods of a line waiting in a location between steps.</summary>
    private sealed class Position
    {
        public required Guid LineId { get; init; }
        public required Guid LocationId { get; init; }
        public string? Batch { get; init; }
        public DateOnly? Expiry { get; init; }
        public DateOnly? Production { get; init; }
        public string? Serial { get; init; }
        public decimal Quantity { get; set; }
    }

    public Task<FlowInfo> CreateInboundAsync(FlowRequest request, CancellationToken ct = default) => CreateAsync(FlowDirection.Inbound, request, ct);

    public Task<FlowInfo> CreateOutboundAsync(FlowRequest request, CancellationToken ct = default) => CreateAsync(FlowDirection.Outbound, request, ct);

    public Task<WarehouseFlowStepCompleted> ExecuteAsync(FlowStepRequest request, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        var flow = await LockAsync(request.FlowId, ct);
        return await ExecuteCoreAsync(flow, request, ct);
    }, ct: ct);

    public async Task<FlowInfo?> FindAsync(Guid flowId, CancellationToken ct = default)
    {
        var flow = await db.Flows.AsNoTracking().Include(f => f.Lines).FirstOrDefaultAsync(f => f.Id == flowId, ct);
        return flow is null ? null : await InfoAsync(flow, ct);
    }

    public async Task<IReadOnlyList<FlowInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default)
    {
        var flows = await db.Flows.AsNoTracking().Include(f => f.Lines).Where(f => f.SourceType == sourceType && f.SourceId == sourceId).OrderBy(f => f.CreatedAt).ToListAsync(ct);
        var result = new List<FlowInfo>(flows.Count);
        foreach (var flow in flows)
        {
            result.Add(await InfoAsync(flow, ct));
        }

        return result;
    }

    public Task<FlowInfo> CancelAsync(Guid flowId, string reason, DateOnly date, bool reverseDone, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", "REQUIRED");
        }

        var flow = await LockAsync(flowId, ct);
        if (flow.Status == FlowStatus.Cancelled || (flow.Status == FlowStatus.Done && !reverseDone))
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowClosed, details: new { status = flow.Status.ToString() });
        }

        var executions = await db.FlowExecutions.Where(e => e.FlowId == flow.Id).OrderByDescending(e => e.Sequence).ToListAsync(ct);
        var reversed = false;
        if (reverseDone)
        {
            var moves = await db.FlowMoves.AsNoTracking().Where(m => m.FlowId == flow.Id).ToListAsync(ct);
            var journal = await generalLedger.EntriesForSourceAsync(flow.SourceType, flow.SourceId, ct);
            foreach (var e in executions.Where(e => !e.IsReversal))
            {
                if (FlowSteps.IsExternal(e.Step) && journal.Any(j => j.Step == e.StockStep && j.ReversalOfEntryId == null))
                {
                    await poster.ReverseAsync(new JournalReversalRequest
                    {
                        SourceType = flow.SourceType, SourceId = flow.SourceId, Step = e.StockStep, Date = date,
                        Description = $"إلغاء {flow.Number} | Reversal of {flow.Number}",
                    }, ct);
                }

                var stock = await ledger.ReverseAsync(new StockReversalRequest { SourceType = e.StockSourceType, SourceId = e.StockSourceId, Step = e.StockStep, Date = date }, ct);
                reversed |= stock.Entries.Count > 0;
                if (FlowSteps.IsExternal(e.Step))
                {
                    foreach (var byLine in moves.Where(m => m.Sequence == e.Sequence).GroupBy(m => m.LineId))
                    {
                        var line = flow.Lines.First(l => l.Id == byLine.Key);
                        if (line.CommitmentSourceType is { } type && line.CommitmentSourceId is { } id && line.CommitmentLineKey is { } key)
                        {
                            await commitments.ConsumeAsync(flow.Direction == FlowDirection.Inbound ? CommitmentKind.Incoming : CommitmentKind.Reservation, type, id, key,
                                -byLine.Sum(m => m.BaseQuantity), ct);
                        }
                    }
                }

                db.FlowExecutions.Add(new WarehouseFlowExecution
                {
                    FlowId = flow.Id, Sequence = flow.NextSequence++, Step = e.Step, Date = date, StockSourceType = e.StockSourceType, StockSourceId = e.StockSourceId,
                    StockStep = e.StockStep, IsReversal = true, Notes = InventoryText.Trim(reason, 500), CreatedAt = time.GetUtcNow(), CreatedBy = user.UserId,
                });
            }

            foreach (var line in flow.Lines)
            {
                line.Received = line.Accepted = line.Rejected = line.Stored = line.Picked = line.Packed = line.Shipped = 0;
            }
        }
        else if (executions.Count > 0 && flow.Status == FlowStatus.InProgress && await HasGoodsBetweenStepsAsync(flow, ct))
        {
            // Goods are waiting between steps: they must be moved on, or the flow reversed.
            throw ApiException.Conflict(InventoryErrorCodes.FlowNotWaiting, "Goods of the flow are between steps: reverse it, or finish the steps first.");
        }

        flow.Status = FlowStatus.Cancelled;
        flow.CancelledAt = time.GetUtcNow();
        flow.CancellationReason = InventoryText.Trim(reason, 500);
        await db.SaveChangesAsync(ct);
        var cancelled = new WarehouseFlowCancelled(flow.Id, flow.Number, flow.Direction, flow.SourceType, flow.SourceId, flow.SourceNumber, reversed);
        foreach (var listener in Listeners(flow.SourceType))
        {
            await listener.OnFlowCancelledAsync(cancelled, ct);
        }

        return await InfoAsync(flow, ct);
    }, ct: ct);

    // ---------------------------------------------------------------------------------------------

    private Task<FlowInfo> CreateAsync(FlowDirection direction, FlowRequest r, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        if (r.OverReceiptPercent is < 0 or > 100)
        {
            throw ApiException.Validation("overReceiptPercent", "OUT_OF_RANGE");
        }

        var warehouse = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(w => w.Id == r.WarehouseId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.WarehouseNotFound);
        if (!warehouse.IsActive)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.WarehouseInactive, details: new { warehouse = warehouse.Code });
        }

        if (await db.Flows.AnyAsync(f => f.SourceType == r.SourceType && f.SourceId == r.SourceId && f.WarehouseId == warehouse.Id && f.Direction == direction
                                         && f.Status != FlowStatus.Cancelled && f.Status != FlowStatus.Done, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowExists, details: new { r.SourceType, r.SourceId });
        }

        var steps = r.Steps ?? (direction == FlowDirection.Inbound ? warehouse.ReceiptSteps : warehouse.DeliverySteps);
        if (steps is < 1 or > 3)
        {
            throw ApiException.Validation("steps", "OUT_OF_RANGE");
        }

        var branchId = warehouse.BranchId;
        if (r.BranchId is { } requested && requested != warehouse.BranchId)
        {
            var branch = await organization.FindBranchAsync(requested, ct);
            if (branch is null || branch.CompanyId != warehouse.CompanyId)
            {
                throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
            }

            branchId = branch.Id;
        }

        var itemIds = r.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var decimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        var locations = await WarehouseService.EnsureLocationsAsync(db, warehouse.Id, ct);
        var number = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [inv].[FlowNumbers] AS [Value]").ToListAsync(ct))[0];
        var now = time.GetUtcNow();
        var flow = new WarehouseFlow
        {
            Number = $"{(direction == FlowDirection.Inbound ? "WR" : "WS")}-{number:000000}", Direction = direction, Status = FlowStatus.Open, CompanyId = warehouse.CompanyId,
            BranchId = branchId, WarehouseId = warehouse.Id, Steps = steps, SourceType = r.SourceType.Trim(), SourceId = r.SourceId,
            SourceNumber = InventoryText.Trim(r.SourceNumber, 60), PartnerId = r.PartnerId, ScheduledDate = r.ScheduledDate, OverReceiptPercent = r.OverReceiptPercent,
            Description = InventoryText.Trim(r.Description, 500),
        };
        var keys = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var key = InventoryText.Trim(l.SourceLineKey, 50) ?? throw ApiException.Validation(Field("sourceLineKey"), "REQUIRED");
            if (!keys.Add(key))
            {
                throw ApiException.Validation(Field("sourceLineKey"), "DUPLICATE_KEY");
            }

            if (!items.TryGetValue(l.ItemId, out var item))
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemNotFound);
            }

            if (!item.IsStockable)
            {
                throw ApiException.BadRequest(item.IsTemplate ? InventoryErrorCodes.ItemIsTemplate : InventoryErrorCodes.ItemNotStockable, details: new { line = i, item = item.Code });
            }

            var unit = l.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
            if (unit is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed, details: new { line = i, item = item.Code });
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var baseQuantity = UnitConversion.ToBase(l.Quantity, unit.Factor, decimals.GetValueOrDefault(item.BaseUnitId));
            var serials = l.SerialNumbers is { Count: > 0 } ? TrackingNumbers.CheckSerials(item.Tracking, baseQuantity, l.SerialNumbers) : [];
            var batch = TrackingNumbers.Normalize(l.BatchNumber);
            if (batch is not null && item.Tracking != ItemTracking.Batch)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { line = i, batch });
            }

            if (l.LocationId is { } locationId && locations.All(x => x.Id != locationId || !LocationKinds.IsAvailable(x.Kind)))
            {
                throw ApiException.Validation(Field("locationId"), InventoryErrorCodes.LocationNotFound);
            }

            if (direction == FlowDirection.Inbound && l.AppliesToEntryId is null && l.UnitCost is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.CostRequired, details: new { line = i, item = item.Code });
            }

            if (l.UnitCost is < 0)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.InvalidCost, details: new { line = i });
            }

            if (string.IsNullOrWhiteSpace(l.CounterPurpose) && l.CounterAccountId is null)
            {
                throw ApiException.Validation(Field("counterPurpose"), "REQUIRED");
            }

            flow.Lines.Add(new WarehouseFlowLine
            {
                FlowId = flow.Id, LineNo = i + 1, SourceLineKey = key, ItemId = item.Id, UnitId = unit.UnitId, Factor = unit.Factor, Quantity = l.Quantity,
                BaseQuantity = baseQuantity, BatchNumber = batch, ProductionDate = l.ProductionDate, ExpiryDate = l.ExpiryDate,
                SerialNumbers = serials.Count == 0 ? null : string.Join('\n', serials), LocationId = l.LocationId, UnitCost = l.UnitCost,
                Kind = l.Kind ?? (direction == FlowDirection.Inbound ? StockMovementKind.Purchase : StockMovementKind.Sale), AppliesToEntryId = l.AppliesToEntryId,
                CounterPurpose = InventoryText.Trim(l.CounterPurpose, 60), CounterAccountId = l.CounterAccountId, PartnerGroupId = l.PartnerGroupId, CostCenterId = l.CostCenterId,
                ProjectId = l.ProjectId, SalesRepId = l.SalesRepId, CommitmentSourceType = InventoryText.Trim(l.Commitment?.SourceType, 60),
                CommitmentSourceId = l.Commitment?.SourceId, CommitmentLineKey = InventoryText.Trim(l.Commitment?.SourceLineKey, 60), Description = InventoryText.Trim(l.Description, 300),
            });
        }

        flow.CreatedAt = now;
        db.Flows.Add(flow);
        await db.SaveChangesAsync(ct);
        if (r.CompleteOn is { } date)
        {
            if (steps != 1)
            {
                throw ApiException.Conflict(InventoryErrorCodes.FlowStepNotAllowed, "Only a one-step flow completes in the call that creates it.", new { steps });
            }

            // The items, units and locations just read for the lines serve the step too.
            await ExecuteCoreAsync(flow, new FlowStepRequest { FlowId = flow.Id, Step = direction == FlowDirection.Inbound ? FlowStep.Receive : FlowStep.Ship, Date = date }, ct,
                r.NegativeStock, new Preloaded(items, decimals, locations));
        }

        return await InfoAsync(flow, ct);
    }, ct: ct);

    private async Task<WarehouseFlow> LockAsync(Guid flowId, CancellationToken ct)
    {
        var flow = await db.Flows.FromSqlRaw("SELECT * FROM [inv].[Flows] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {0}", flowId).FirstOrDefaultAsync(ct)
                   ?? throw ApiException.NotFound(InventoryErrorCodes.FlowNotFound);
        await db.Entry(flow).Collection(f => f.Lines).LoadAsync(ct);
        return flow;
    }

    private async Task<WarehouseFlowStepCompleted> ExecuteCoreAsync(WarehouseFlow flow, FlowStepRequest r, CancellationToken ct,
        NegativeStockPolicy negativeStock = NegativeStockPolicy.Default, Preloaded? preloaded = null)
    {
        if (flow.Status is FlowStatus.Done or FlowStatus.Cancelled)
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowClosed, details: new { status = flow.Status.ToString() });
        }

        var stepList = flow.StepList;
        if (!stepList.Contains(r.Step))
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowStepNotAllowed, details: new { step = r.Step.ToString(), steps = stepList.Select(s => s.ToString()) });
        }

        if (r.Close && stepList[0] != r.Step)
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowStepNotAllowed, "Only the first step closes a flow short.", new { step = r.Step.ToString() });
        }

        var locations = preloaded?.Locations ?? await WarehouseService.EnsureLocationsAsync(db, flow.WarehouseId, ct);
        Guid Of(LocationKind kind) => locations.Where(l => l.Kind == kind).OrderBy(l => l.Code).First().Id;
        var defaultLocation = Of(LocationKind.Default);
        var (fromKind, toKind) = FlowSteps.Locations(flow.Direction, flow.Steps, r.Step);
        var itemIds = flow.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = preloaded?.Items ?? await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Include(i => i.Units).Where(i => itemIds.Contains(i.Id))
            .ToDictionaryAsync(i => i.Id, ct);
        var decimals = preloaded?.Decimals ?? await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        var moves = await db.FlowMoves.AsNoTracking().Where(m => m.FlowId == flow.Id).OrderBy(m => m.Sequence).ThenBy(m => m.CreatedAt).ToListAsync(ct);
        var positions = Positions(moves, locations);
        var planned = new List<Planned>();

        WarehouseFlowLine Line(FlowStepLine s)
        {
            var line = s.LineId is { } id ? flow.Lines.FirstOrDefault(l => l.Id == id) : flow.Lines.FirstOrDefault(l => l.SourceLineKey == s.SourceLineKey);
            return line ?? throw ApiException.BadRequest(InventoryErrorCodes.FlowLineNotFound, details: new { s.LineId, s.SourceLineKey });
        }

        decimal Base(WarehouseFlowLine line, decimal quantity, string field)
        {
            if (quantity < 0)
            {
                throw ApiException.Validation(field, "MUST_BE_POSITIVE");
            }

            return UnitConversion.ToBase(quantity, line.Factor, decimals.GetValueOrDefault(items[line.ItemId].BaseUnitId));
        }

        Guid StorageTarget(WarehouseFlowLine line, Guid? requested)
        {
            var id = requested ?? line.LocationId ?? defaultLocation;
            return locations.Any(l => l.Id == id && LocationKinds.IsAvailable(l.Kind)) ? id : throw ApiException.Validation("locationId", InventoryErrorCodes.LocationNotFound);
        }

        var requestLines = r.Lines;
        switch (r.Step)
        {
            case FlowStep.Receive:
            {
                var to = flow.Steps == 1 ? (Guid?)null : Of(LocationKind.Receiving);
                List<(WarehouseFlowLine Line, FlowStepLine? Step)> lines = requestLines is null
                    ? flow.Lines.Where(l => !l.IsClosed && l.BaseQuantity > l.Received).Select(l => (l, (FlowStepLine?)null)).ToList()
                    : requestLines.Select(s => (Line(s), (FlowStepLine?)s)).ToList();
                var received = moves.Where(m => m.FromLocationId == null && m.SerialNumber != null).Select(m => (m.LineId, m.SerialNumber!)).ToHashSet();
                foreach (var (line, s) in lines)
                {
                    var item = items[line.ItemId];
                    if (line.IsClosed)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.FlowClosed, details: new { line = line.SourceLineKey });
                    }

                    var quantity = s is null ? line.BaseQuantity - line.Received : Base(line, s.Quantity, "quantity");
                    if (quantity <= 0)
                    {
                        continue;
                    }

                    var limit = line.BaseQuantity * (1 + flow.OverReceiptPercent / 100m) - line.Received - planned.Where(p => p.Line == line).Sum(p => p.BaseQuantity);
                    if (quantity > limit)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.FlowOverQuantity, details: new { line = line.SourceLineKey, expected = line.BaseQuantity, line.Received, quantity });
                    }

                    var batch = TrackingNumbers.Normalize(s?.BatchNumber) ?? line.BatchNumber;
                    if (item.Tracking == ItemTracking.Batch && batch is null)
                    {
                        throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired, details: new { line = line.SourceLineKey, item = item.Code });
                    }

                    if (item.Tracking != ItemTracking.Batch && batch is not null)
                    {
                        throw ApiException.BadRequest(InventoryErrorCodes.TrackingNotAllowed, details: new { line = line.SourceLineKey, batch });
                    }

                    var given = s?.SerialNumbers ?? (item.Tracking == ItemTracking.Serial
                        ? line.Serials.Where(x => !received.Contains((line.Id, x))).Take((int)quantity).ToList()
                        : null);
                    var serials = TrackingNumbers.CheckSerials(item.Tracking, quantity, given);
                    var target = flow.Steps == 1 ? StorageTarget(line, s?.LocationId) : to;
                    planned.Add(new Planned(line, null, target, batch, s?.ProductionDate ?? line.ProductionDate, s?.ExpiryDate ?? line.ExpiryDate, serials, quantity, false));
                }

                break;
            }

            case FlowStep.Inspect or FlowStep.PutAway or FlowStep.Pack or FlowStep.Ship when fromKind is not null:
            {
                var from = Of(fromKind.Value);
                if (requestLines is null)
                {
                    foreach (var p in positions.Where(p => p.LocationId == from && p.Quantity > 0).ToList())
                    {
                        var line = flow.Lines.First(l => l.Id == p.LineId);
                        var to = r.Step == FlowStep.PutAway ? StorageTarget(line, null) : toKind is { } k ? Of(k) : (Guid?)null;
                        planned.Add(new Planned(line, from, to, p.Batch, p.Production, p.Expiry, p.Serial is null ? [] : [p.Serial], p.Quantity, false));
                        p.Quantity = 0;
                    }
                }
                else
                {
                    foreach (var s in requestLines)
                    {
                        var line = Line(s);
                        var to = r.Step == FlowStep.PutAway ? StorageTarget(line, s.LocationId) : toKind is { } k ? Of(k) : (Guid?)null;
                        planned.AddRange(Take(positions, line, items[line.ItemId], from, to, Base(line, s.Quantity, "quantity"), s.BatchNumber, s.SerialNumbers, false));
                        if (r.Step == FlowStep.Inspect && s.RejectedQuantity > 0)
                        {
                            planned.AddRange(Take(positions, line, items[line.ItemId], from, Of(LocationKind.Damaged), Base(line, s.RejectedQuantity, "rejectedQuantity"),
                                s.BatchNumber, s.RejectedSerials, true));
                        }
                    }
                }

                break;
            }

            default:
            {
                // Pick, or the ship of a one-step delivery: out of the stock locations by the issue rules.
                var to = toKind is { } k ? Of(k) : (Guid?)null;
                List<(WarehouseFlowLine Line, FlowStepLine? Step)> lines = requestLines is null
                    ? flow.Lines.Where(l => !l.IsClosed && l.BaseQuantity > (flow.Steps == 1 ? l.Shipped : l.Picked)).Select(l => (l, (FlowStepLine?)null)).ToList()
                    : requestLines.Select(s => (Line(s), (FlowStepLine?)s)).ToList();
                var picker = new Picker(db, issueRules, flow.WarehouseId, r.Date, locations, negativeStock == NegativeStockPolicy.Allow);
                await picker.LoadAsync(lines.Select(l => l.Line.ItemId), ct);
                foreach (var (line, s) in lines)
                {
                    if (line.IsClosed)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.FlowClosed, details: new { line = line.SourceLineKey });
                    }

                    var done = flow.Steps == 1 ? line.Shipped : line.Picked;
                    var remaining = line.BaseQuantity - done - planned.Where(p => p.Line == line).Sum(p => p.BaseQuantity);
                    var quantity = s is null ? remaining : Base(line, s.Quantity, "quantity");
                    if (quantity <= 0)
                    {
                        continue;
                    }

                    if (quantity > remaining)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.FlowOverQuantity, details: new { line = line.SourceLineKey, expected = line.BaseQuantity, done, quantity });
                    }

                    var item = items[line.ItemId];
                    var batch = TrackingNumbers.Normalize(s?.BatchNumber) ?? line.BatchNumber;
                    var serials = s?.SerialNumbers ?? (line.Serials.Count > 0 ? line.Serials.Take((int)quantity).ToList() : null);
                    foreach (var slice in await picker.TakeAsync(item, quantity, batch, serials, s?.LocationId ?? line.LocationId, ct))
                    {
                        planned.Add(new Planned(line, slice.LocationId, to, slice.Batch, null, slice.Expiry, slice.Serials, slice.Quantity, false));
                    }
                }

                break;
            }
        }

        if (planned.Count == 0 && !r.Close)
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowNothingToMove, details: new { step = r.Step.ToString() });
        }

        // The stock ledger posting of the step.
        var sequence = flow.NextSequence++;
        var external = FlowSteps.IsExternal(r.Step);
        var stepKey = r.Step.ToString().ToLowerInvariant();
        var stockStep = external ? $"{flow.Number}:{stepKey}:{sequence}" : $"{stepKey}:{sequence}";
        var sourceType = external ? flow.SourceType : flow.StockSourceType;
        var sourceId = external ? flow.SourceId : flow.Id;
        var sourceNumber = external ? flow.SourceNumber ?? flow.Number : flow.Number;
        var stockLines = new List<StockLineRequest>();
        var keyOf = new Dictionary<Planned, string>();
        var parts = new Dictionary<Guid, int>();
        for (var i = 0; i < planned.Count; i++)
        {
            var p = planned[i];
            var line = p.Line;
            if (external)
            {
                var part = parts[line.Id] = parts.GetValueOrDefault(line.Id) + 1;
                var key = part == 1 ? line.SourceLineKey : $"{line.SourceLineKey}#{part}";
                keyOf[p] = key;
                var inbound = flow.Direction == FlowDirection.Inbound;
                stockLines.Add(new StockLineRequest
                {
                    Key = key, ItemId = line.ItemId, WarehouseId = flow.WarehouseId, LocationId = inbound ? p.To : p.From,
                    Direction = inbound ? StockDirection.In : StockDirection.Out, Quantity = p.BaseQuantity, Kind = line.Kind, BatchNumber = p.Batch,
                    ProductionDate = inbound ? p.Production : null, ExpiryDate = inbound ? p.Expiry : null, SerialNumbers = p.Serials.Count == 0 ? null : p.Serials,
                    TotalCost = inbound && line.AppliesToEntryId is null ? (line.UnitCost ?? 0) * p.BaseQuantity / line.Factor : null, AppliesToEntryId = line.AppliesToEntryId,
                    CounterPurpose = line.CounterPurpose, CounterAccountId = line.CounterAccountId, PartnerGroupId = line.PartnerGroupId, CostCenterId = line.CostCenterId,
                    ProjectId = line.ProjectId, SalesRepId = line.SalesRepId, PartnerId = flow.PartnerId, Description = line.Description ?? flow.Description,
                });
            }
            else
            {
                var key = $"m{i + 1}";
                keyOf[p] = key;
                var move = new StockLineRequest
                {
                    Key = key, ItemId = line.ItemId, WarehouseId = flow.WarehouseId, LocationId = p.From, Direction = StockDirection.Out, Quantity = p.BaseQuantity,
                    Kind = StockMovementKind.Transfer, BatchNumber = p.Batch, SerialNumbers = p.Serials.Count == 0 ? null : p.Serials, AllowExpiredBatch = p.Rejected,
                    PartnerId = flow.PartnerId, Description = $"{flow.Number} {stepKey}",
                };
                stockLines.Add(move);
                stockLines.Add(move with { Key = key + ":in", Direction = StockDirection.In, LocationId = p.To, CostFromLineKey = key, AllowExpiredBatch = false });
            }
        }

        StockPostingResult? result = null;
        if (stockLines.Count > 0)
        {
            var prepared = await ledger.PrepareAsync(new StockPostingRequest
            {
                CompanyId = flow.CompanyId, BranchId = flow.BranchId, Date = r.Date, SourceType = sourceType, SourceId = sourceId, SourceNumber = sourceNumber, Step = stockStep,
                Description = flow.Description ?? $"{flow.Number} | {stepKey}", Lines = stockLines, NegativeStock = negativeStock,
            }, ct);
            if (prepared.JournalLines.Count > 0)
            {
                await poster.PostAsync(new JournalRequest
                {
                    CompanyId = flow.CompanyId, Date = r.Date, SourceType = sourceType, SourceId = sourceId, SourceNumber = sourceNumber, Step = stockStep,
                    Description = flow.Description ?? $"{flow.Number} | {stepKey}", CurrencyCode = await rates.BaseCurrencyAsync(flow.CompanyId, ct), ExchangeRate = 1m,
                    Origin = JournalOrigin.System, Lines = prepared.JournalLines,
                }, ct);
            }

            result = await ledger.RecordAsync(prepared, ct);
        }

        // The flow's own record of the moves, its progress and the commitments it consumes.
        var now = time.GetUtcNow();
        foreach (var p in planned)
        {
            IEnumerable<(string? Serial, decimal Quantity)> rows = p.Serials.Count > 0 ? p.Serials.Select(s => ((string?)s, 1m)) : [((string?)null, p.BaseQuantity)];
            foreach (var (serial, quantity) in rows)
            {
                db.FlowMoves.Add(new WarehouseFlowMove
                {
                    FlowId = flow.Id, LineId = p.Line.Id, Sequence = sequence, Step = r.Step, FromLocationId = p.From, ToLocationId = p.To, BatchNumber = p.Batch,
                    ProductionDate = p.Production, ExpiryDate = p.Expiry, SerialNumber = serial, BaseQuantity = quantity, Date = r.Date, CreatedAt = now, CreatedBy = user.UserId,
                });
            }

            var line = p.Line;
            switch (r.Step)
            {
                case FlowStep.Receive:
                    line.Received += p.BaseQuantity;
                    if (flow.Steps == 1)
                    {
                        line.Stored += p.BaseQuantity;
                    }

                    break;
                case FlowStep.Inspect when p.Rejected:
                    line.Rejected += p.BaseQuantity;
                    break;
                case FlowStep.Inspect:
                    line.Accepted += p.BaseQuantity;
                    break;
                case FlowStep.PutAway:
                    line.Stored += p.BaseQuantity;
                    break;
                case FlowStep.Pick:
                    line.Picked += p.BaseQuantity;
                    break;
                case FlowStep.Pack:
                    line.Packed += p.BaseQuantity;
                    break;
                case FlowStep.Ship:
                    line.Shipped += p.BaseQuantity;
                    if (flow.Steps == 1)
                    {
                        line.Picked += p.BaseQuantity;
                    }

                    break;
            }
        }

        if (external)
        {
            // One query for every line's commitment; saved with the step.
            await commitments.ConsumeManyAsync(flow.Direction == FlowDirection.Inbound ? CommitmentKind.Incoming : CommitmentKind.Reservation,
                planned.GroupBy(p => p.Line).Where(g => g.Key.CommitmentSourceType is not null && g.Key.CommitmentSourceId is not null && g.Key.CommitmentLineKey is not null)
                    .Select(g => (g.Key.CommitmentSourceType!, g.Key.CommitmentSourceId!.Value, g.Key.CommitmentLineKey!, g.Sum(p => p.BaseQuantity))).ToList(), ct);
        }

        if (r.Close)
        {
            foreach (var line in flow.Lines)
            {
                line.IsClosed = true;
            }
        }

        db.FlowExecutions.Add(new WarehouseFlowExecution
        {
            FlowId = flow.Id, Sequence = sequence, Step = r.Step, Date = r.Date, StockSourceType = sourceType, StockSourceId = sourceId, StockStep = stockStep, Closed = r.Close,
            Notes = InventoryText.Trim(r.Notes, 500), CreatedAt = now, CreatedBy = user.UserId,
        });
        var completed = flow.Lines.All(l => LineDone(flow, l));
        flow.Status = completed ? FlowStatus.Done : FlowStatus.InProgress;
        flow.CompletedAt = completed ? now : null;
        await db.SaveChangesAsync(ct);

        // The source hears of it in the same transaction (it may refuse by throwing).
        var entries = result?.Entries ?? [];
        var movedLines = planned.Select(p =>
        {
            var key = keyOf[p];
            var own = entries.Where(e => e.SourceLineKey == key).ToList();
            return new FlowMovedLine(p.Line.Id, p.Line.SourceLineKey, p.Line.ItemId, p.Line.UnitId, p.Rejected ? 0 : p.BaseQuantity,
                Math.Round((p.Rejected ? 0 : p.BaseQuantity) / p.Line.Factor, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero), p.Rejected ? p.BaseQuantity : 0, p.Batch,
                p.Expiry, p.Serials, p.From, p.To, external ? Math.Abs(own.Sum(e => e.CostAmount)) : 0, own.Select(e => e.Id).ToList());
        }).ToList();
        var step = new WarehouseFlowStepCompleted(flow.Id, flow.Number, flow.Direction, r.Step, sequence, r.Date, flow.SourceType, flow.SourceId, flow.SourceNumber, flow.WarehouseId,
            external, sourceType, sourceId, stockStep, movedLines, completed);
        var listeners = Listeners(flow.SourceType).ToList();
        foreach (var listener in listeners)
        {
            await listener.OnStepCompletedAsync(step, ct);
        }

        if (completed)
        {
            var done = new WarehouseFlowCompleted(flow.Id, flow.Number, flow.Direction, flow.SourceType, flow.SourceId, flow.SourceNumber, r.Date,
                flow.Lines.OrderBy(l => l.LineNo).Select(l => new FlowCompletedLine(l.SourceLineKey, l.ItemId, l.BaseQuantity,
                    flow.Direction == FlowDirection.Inbound ? l.Received : l.Shipped, l.Rejected, flow.Direction == FlowDirection.Inbound ? l.Stored : 0,
                    l.IsClosed && (flow.Direction == FlowDirection.Inbound ? l.Received : l.Shipped) < l.BaseQuantity)).ToList());
            foreach (var listener in listeners)
            {
                await listener.OnFlowCompletedAsync(done, ct);
            }
        }

        return step;
    }

    /// <summary>A line is done when nothing more is expected and nothing waits between steps.</summary>
    private static bool LineDone(WarehouseFlow flow, WarehouseFlowLine l)
    {
        if (flow.Direction == FlowDirection.Inbound)
        {
            var expected = l.IsClosed ? 0 : Math.Max(l.BaseQuantity - l.Received, 0);
            return expected == 0 && l.Received - l.Rejected - l.Stored <= 0;
        }

        var first = flow.Steps == 1 ? l.Shipped : l.Picked;
        var left = l.IsClosed ? 0 : Math.Max(l.BaseQuantity - first, 0);
        return left == 0 && l.Picked - l.Shipped <= 0;
    }

    private async Task<bool> HasGoodsBetweenStepsAsync(WarehouseFlow flow, CancellationToken ct)
    {
        var moves = await db.FlowMoves.AsNoTracking().Where(m => m.FlowId == flow.Id).ToListAsync(ct);
        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == flow.WarehouseId).ToListAsync(ct);
        return Positions(moves, locations).Any(p => p.Quantity > 0);
    }

    private IEnumerable<IWarehouseFlowListener> Listeners(string sourceType) =>
        services.GetServices<IWarehouseFlowListener>().Where(l => l.Handles(sourceType));

    /// <summary>Where each line's goods wait between steps: what moved into a location other than stock, less what moved out of it.</summary>
    private static List<Position> Positions(IEnumerable<WarehouseFlowMove> moves, IReadOnlyList<StockLocation> locations)
    {
        var between = locations.Where(l => l.Kind is LocationKind.Receiving or LocationKind.Quality or LocationKind.Packing or LocationKind.Output).Select(l => l.Id).ToHashSet();
        var result = new List<Position>();
        foreach (var m in moves)
        {
            if (m.ToLocationId is { } to && between.Contains(to))
            {
                var p = result.FirstOrDefault(x => x.LineId == m.LineId && x.LocationId == to && x.Batch == m.BatchNumber && x.Serial == m.SerialNumber);
                if (p is null)
                {
                    p = new Position { LineId = m.LineId, LocationId = to, Batch = m.BatchNumber, Expiry = m.ExpiryDate, Production = m.ProductionDate, Serial = m.SerialNumber };
                    result.Add(p);
                }

                p.Quantity += m.BaseQuantity;
            }

            if (m.FromLocationId is { } from && between.Contains(from))
            {
                var p = result.FirstOrDefault(x => x.LineId == m.LineId && x.LocationId == from && x.Batch == m.BatchNumber && x.Serial == m.SerialNumber);
                if (p is not null)
                {
                    p.Quantity -= m.BaseQuantity;
                }
            }
        }

        return result;
    }

    /// <summary>Takes a line's goods waiting in a location (in the order they arrived; one batch or the given serials when asked).</summary>
    private static List<Planned> Take(List<Position> positions, WarehouseFlowLine line, Item item, Guid from, Guid? to, decimal quantity, string? batchNumber,
        IReadOnlyList<string>? serials, bool rejected)
    {
        var result = new List<Planned>();
        if (quantity <= 0)
        {
            return result;
        }

        var batch = TrackingNumbers.Normalize(batchNumber);
        var waiting = positions.Where(p => p.LineId == line.Id && p.LocationId == from && p.Quantity > 0 && (batch == null || p.Batch == batch)).ToList();
        if (item.Tracking == ItemTracking.Serial)
        {
            var wanted = serials is { Count: > 0 } ? TrackingNumbers.CheckSerials(item.Tracking, quantity, serials) : waiting.Take((int)quantity).Select(p => p.Serial!).ToList();
            if (wanted.Count != quantity)
            {
                throw ApiException.Conflict(InventoryErrorCodes.FlowNotWaiting, details: new { line = line.SourceLineKey, waiting = waiting.Sum(p => p.Quantity), quantity });
            }

            foreach (var serial in wanted)
            {
                var p = waiting.FirstOrDefault(x => x.Serial == serial)
                        ?? throw ApiException.Conflict(InventoryErrorCodes.FlowNotWaiting, details: new { line = line.SourceLineKey, serial });
                p.Quantity = 0;
                result.Add(new Planned(line, from, to, p.Batch, p.Production, p.Expiry, [serial], 1, rejected));
            }

            return result;
        }

        var left = quantity;
        foreach (var p in waiting)
        {
            if (left <= 0)
            {
                break;
            }

            var take = Math.Min(left, p.Quantity);
            p.Quantity -= take;
            left -= take;
            result.Add(new Planned(line, from, to, p.Batch, p.Production, p.Expiry, [], take, rejected));
        }

        if (left > 0)
        {
            throw ApiException.Conflict(InventoryErrorCodes.FlowNotWaiting, details: new { line = line.SourceLineKey, waiting = quantity - left, quantity });
        }

        return result;
    }

    private async Task<FlowInfo> InfoAsync(WarehouseFlow flow, CancellationToken ct)
    {
        var moves = await db.FlowMoves.AsNoTracking().Where(m => m.FlowId == flow.Id).OrderBy(m => m.Sequence).ThenBy(m => m.CreatedAt).ToListAsync(ct);
        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == flow.WarehouseId).ToListAsync(ct);
        foreach (var local in db.Locations.Local.Where(l => l.WarehouseId == flow.WarehouseId && locations.All(x => x.Id != l.Id)))
        {
            locations.Add(local);
        }

        var positions = Positions(moves, locations).Where(p => p.Quantity > 0).ToList();
        var kinds = locations.ToDictionary(l => l.Id, l => l.Kind);
        return new FlowInfo(flow.Id, flow.Number, flow.Direction, flow.Status, flow.CompanyId, flow.BranchId, flow.WarehouseId, flow.Steps, flow.StepList, flow.SourceType,
            flow.SourceId, flow.SourceNumber, flow.PartnerId, flow.ScheduledDate, flow.Description,
            flow.Lines.OrderBy(l => l.LineNo).Select(l => new FlowLineInfo(l.Id, l.LineNo, l.SourceLineKey, l.ItemId, l.UnitId, l.Quantity, l.BaseQuantity, l.BatchNumber,
                l.ExpiryDate, l.Serials, l.Received, l.Accepted, l.Rejected, l.Stored, l.Picked, l.Packed, l.Shipped, l.IsClosed,
                positions.Where(p => p.LineId == l.Id).Select(p => new FlowPosition(p.LocationId, kinds.GetValueOrDefault(p.LocationId), p.Batch, p.Expiry, p.Serial, p.Quantity))
                    .ToList())).ToList(),
            flow.CreatedAt, flow.CompletedAt);
    }
}

/// <summary>
/// Picks stock out of a warehouse's default and bin locations for the outflows of P10 (flows, transfers): batches by the issue rules (FEFO for
/// items with expiry, a chosen batch checked against the rule), serials as given or the oldest in stock, untracked stock from the given
/// location or the default first. What one picker has taken is not offered again, so two lines of one item never take the same units. With
/// <paramref name="allowShort"/> (a P13 offline sale, <see cref="NegativeStockPolicy.Allow"/>) a batch item's shortage leaves from the batch asked
/// for, else the last batch FEFO took, else the item's latest batch, so the stock ledger takes that batch below zero instead of refusing.
/// </summary>
internal sealed class Picker(InventoryDbContext db, IssueRulesService rules, Guid warehouseId, DateOnly date, IReadOnlyList<StockLocation> locations,
    bool allowShort = false)
{
    public sealed record Slice(Guid LocationId, string? Batch, DateOnly? Expiry, IReadOnlyList<string> Serials, decimal Quantity);

    private readonly Dictionary<(Guid Location, Guid Item, Guid? Batch), decimal> _taken = [];
    private readonly HashSet<(Guid Item, string Serial)> _serials = [];
    private Dictionary<Guid, List<StockBalance>>? _balances;

    /// <summary>
    /// Reads the balances of every item the step will pick in one query (nothing writes balances between the picks of a step: the stock
    /// ledger posts them all afterwards); an item not loaded is read on its own.
    /// </summary>
    public async Task LoadAsync(IEnumerable<Guid> itemIds, CancellationToken ct)
    {
        var ids = itemIds.Distinct().ToList();
        var rows = await db.Balances.AsNoTracking().Where(b => ids.Contains(b.ItemId) && b.WarehouseId == warehouseId && b.Quantity > 0).ToListAsync(ct);
        _balances = ids.ToDictionary(id => id, _ => new List<StockBalance>());
        foreach (var row in rows)
        {
            _balances[row.ItemId].Add(row);
        }
    }

    public async Task<IReadOnlyList<Slice>> TakeAsync(Item item, decimal quantity, string? batchNumber, IReadOnlyList<string>? serials, Guid? locationId, CancellationToken ct)
    {
        var available = locations.Where(l => LocationKinds.IsAvailable(l.Kind) && (locationId == null || l.Id == locationId)).ToDictionary(l => l.Id);
        if (locationId is { } only && !available.ContainsKey(only))
        {
            throw ApiException.Validation("locationId", InventoryErrorCodes.LocationNotFound);
        }

        if (item.Tracking == ItemTracking.Serial)
        {
            List<SerialNumber> chosen;
            if (serials is { Count: > 0 })
            {
                var numbers = TrackingNumbers.CheckSerials(item.Tracking, quantity, serials);
                chosen = await db.Serials.AsNoTracking().Where(s => s.ItemId == item.Id && numbers.Contains(s.Number)).ToListAsync(ct);
                foreach (var n in numbers)
                {
                    var s = chosen.FirstOrDefault(x => x.Number == n);
                    if (s is not { Status: SerialStatus.InStock } || s.WarehouseId != warehouseId || s.LocationId is not { } at || !available.ContainsKey(at) || _serials.Contains((item.Id, n)))
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.SerialNotInStock, details: new { item = item.Code, serial = n });
                    }
                }
            }
            else
            {
                var ids = available.Keys.ToList();
                chosen = (await db.Serials.AsNoTracking()
                        .Where(s => s.ItemId == item.Id && s.Status == SerialStatus.InStock && s.WarehouseId == warehouseId && s.LocationId != null && ids.Contains(s.LocationId.Value))
                        .OrderBy(s => s.ReceivedOn).ThenBy(s => s.Number).Take((int)quantity + _serials.Count).ToListAsync(ct))
                    .Where(s => !_serials.Contains((item.Id, s.Number))).Take((int)quantity).ToList();
                if (chosen.Count < quantity)
                {
                    throw ApiException.Conflict(InventoryErrorCodes.NegativeStock, details: new { item = item.Code, available = chosen.Count, requested = quantity });
                }
            }

            foreach (var s in chosen)
            {
                _serials.Add((item.Id, s.Number));
            }

            return chosen.GroupBy(s => s.LocationId!.Value).Select(g => new Slice(g.Key, null, null, g.Select(s => s.Number).ToList(), g.Count())).ToList();
        }

        var balances = _balances?.GetValueOrDefault(item.Id)
                       ?? await db.Balances.AsNoTracking().Where(b => b.ItemId == item.Id && b.WarehouseId == warehouseId && b.Quantity > 0).ToListAsync(ct);
        decimal Free(StockBalance b) => b.Quantity - _taken.GetValueOrDefault((b.LocationId, b.ItemId, b.BatchId));
        var result = new List<Slice>();
        if (item.Tracking == ItemTracking.Batch)
        {
            var batches = await db.Batches.AsNoTracking().Where(b => b.ItemId == item.Id).ToDictionaryAsync(b => b.Id, ct);
            var candidates = balances.Where(b => b.BatchId is { } id && batches.ContainsKey(id) && available.ContainsKey(b.LocationId) && Free(b) > 0)
                .Select(b => new FefoCandidate(b.BatchId!.Value, batches[b.BatchId!.Value].Number, batches[b.BatchId!.Value].ExpiryDate, Free(b), b.LocationId,
                    DateOnly.FromDateTime(batches[b.BatchId!.Value].CreatedAt.UtcDateTime)))
                .ToList();
            var number = TrackingNumbers.Normalize(batchNumber);
            if (number is not null)
            {
                await rules.CheckChoiceAsync(item.Id, warehouseId, [(number, quantity)], date, locationId, ct);
                candidates = candidates.Where(c => c.Number == number).ToList();
            }

            var policy = await rules.PolicyAsync(item.Id, warehouseId, ct);
            var (allocations, shortQuantity) = Fefo.Allocate(candidates, quantity, date, policy);
            if (shortQuantity > 0 && !allowShort)
            {
                throw ApiException.Conflict(InventoryErrorCodes.NegativeStock, details: new { item = item.Code, batch = number, available = quantity - shortQuantity, requested = quantity });
            }

            foreach (var a in allocations)
            {
                _taken[(a.LocationId!.Value, item.Id, a.BatchId)] = _taken.GetValueOrDefault((a.LocationId!.Value, item.Id, a.BatchId)) + a.Quantity;
                result.Add(new Slice(a.LocationId!.Value, a.Number, a.ExpiryDate, [], a.Quantity));
            }

            if (shortQuantity > 0)
            {
                // Not enough of any batch: the rest goes below zero on the batch asked for, the last one taken, or the item's latest batch.
                var fallback = number ?? allocations.LastOrDefault()?.Number
                               ?? await db.Batches.AsNoTracking().Where(b => b.ItemId == item.Id).OrderByDescending(b => b.CreatedAt).Select(b => b.Number).FirstOrDefaultAsync(ct)
                               ?? throw ApiException.Conflict(InventoryErrorCodes.NegativeStock, details: new { item = item.Code, available = 0m, requested = quantity });
                var expiry = await db.Batches.AsNoTracking().Where(b => b.ItemId == item.Id && b.Number == fallback).Select(b => b.ExpiryDate).FirstOrDefaultAsync(ct);
                result.Add(new Slice(locationId ?? locations.First(l => l.Kind == LocationKind.Default).Id, fallback, expiry, [], shortQuantity));
            }

            return result;
        }

        var left = quantity;
        foreach (var b in balances.Where(b => b.BatchId == null && available.ContainsKey(b.LocationId)).OrderBy(b => available[b.LocationId].Kind).ThenBy(b => available[b.LocationId].Code))
        {
            if (left <= 0)
            {
                break;
            }

            var take = Math.Min(left, Free(b));
            if (take <= 0)
            {
                continue;
            }

            _taken[(b.LocationId, item.Id, null)] = _taken.GetValueOrDefault((b.LocationId, item.Id, null)) + take;
            result.Add(new Slice(b.LocationId, null, null, [], take));
            left -= take;
        }

        if (left > 0)
        {
            // Not enough on the shelves: the rest leaves from the default (or given) location, and the stock ledger applies rule R8.
            var fallback = locationId ?? locations.First(l => l.Kind == LocationKind.Default).Id;
            result.Add(new Slice(fallback, null, null, [], left));
        }

        return result;
    }
}
