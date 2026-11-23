using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

public sealed record SaveTransferLine(
    Guid ItemId,
    decimal Quantity,
    Guid? UnitId = null,
    Guid? FromLocationId = null,
    Guid? ToLocationId = null,
    string? BatchNumber = null,
    IReadOnlyList<string>? SerialNumbers = null,
    string? Description = null,
    Guid? Id = null);

/// <summary>A transfer draft. <see cref="UseInTransit"/> null: through In Transit when the warehouses are in two branches or one of them is set to transit transfers.</summary>
public sealed record SaveStockTransferRequest(
    DateOnly DocumentDate,
    Guid FromWarehouseId,
    Guid ToWarehouseId,
    IReadOnlyList<SaveTransferLine> Lines,
    bool? UseInTransit = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>A receipt of an in-transit transfer: a quantity per line in the line's unit (serials for serial items), optionally its bin.</summary>
public sealed record ReceiveTransferLine(Guid LineId, decimal Quantity, IReadOnlyList<string>? SerialNumbers = null, Guid? ToLocationId = null);

/// <summary><see cref="Close"/>: the last receipt; what is still in transit did not arrive (written off or moved to Damaged, per the company setting).</summary>
public sealed record ReceiveTransferRequest(DateOnly Date, IReadOnlyList<ReceiveTransferLine> Lines, bool Close = false, string? Notes = null);

public sealed record SaveTransferRequestLine(Guid ItemId, decimal Quantity, Guid? UnitId = null, string? Description = null, Guid? Id = null);

public sealed record SaveTransferRequestBody(
    DateOnly DocumentDate,
    Guid FromWarehouseId,
    Guid ToWarehouseId,
    IReadOnlyList<SaveTransferRequestLine> Lines,
    DateOnly? NeededBy = null,
    string? Reason = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed record TransferFromRequestLine(Guid RequestLineId, decimal Quantity);

/// <summary>A transfer draft from a released request (Copy From): all that remains when <see cref="Lines"/> is null; quantities in the request line's unit.</summary>
public sealed record CreateTransferFromRequest(DateOnly DocumentDate, IReadOnlyList<TransferFromRequestLine>? Lines = null, bool? UseInTransit = null, string? Description = null);

/// <summary>What is left of a request line to transfer (base units and the line's unit).</summary>
public sealed record RemainingRequestLine(Guid RequestLineId, Guid ItemId, Guid UnitId, decimal Quantity, decimal Transferred, decimal Remaining);

/// <summary>
/// Transfer drafts (P10, SPEC §5.3): two warehouses of one company, lines with their units, optional source and destination bins, batches (by
/// the issue rule when not given) and serials (the oldest in stock when not given). Lines copied from a request keep its link and may not take
/// more than remains of it.
/// </summary>
public sealed class TransferService(InventoryDbContext db, InventoryAccess access, IDocumentLinks links, IExchangeRates rates)
{
    public const int MaxLines = 500;

    public async Task ApplyAsync(StockTransfer doc, SaveStockTransferRequest r, CancellationToken ct)
    {
        var from = await access.RequireVisibleAsync(r.FromWarehouseId, ct);
        var to = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(w => w.Id == r.ToWarehouseId, ct) ?? throw ApiException.Validation("toWarehouseId", InventoryErrorCodes.WarehouseNotFound);
        CheckPair(from, to);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        doc.FromWarehouseId = from.Id;
        doc.ToWarehouseId = to.Id;
        doc.CompanyId = from.CompanyId;
        doc.BranchId = from.BranchId;
        doc.ToBranchId = to.BranchId;
        doc.UseInTransit = r.UseInTransit ?? (from.BranchId != to.BranchId || from.TransitTransfers || to.TransitTransfers);
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = await rates.BaseCurrencyAsync(from.CompanyId, ct);
        doc.ExchangeRate = 1m;
        doc.Description = InventoryText.Trim(r.Description, 500);
        doc.Reference = InventoryText.Trim(r.Reference, 100);
        doc.Notes = InventoryText.Trim(r.Notes, 2000);

        var stored = doc.Lines.ToDictionary(l => l.Id);
        var itemIds = r.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var decimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == from.Id || l.WarehouseId == to.Id).ToListAsync(ct);
        db.TransferLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (!items.TryGetValue(l.ItemId, out var item))
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemNotFound);
            }

            if (!item.IsStockable || !item.IsActive)
            {
                throw ApiException.Validation(Field("itemId"), item.IsTemplate ? InventoryErrorCodes.ItemIsTemplate : item.IsActive ? InventoryErrorCodes.ItemNotStockable : InventoryErrorCodes.ItemInactive);
            }

            var unit = l.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
            if (unit is null)
            {
                throw ApiException.Validation(Field("unitId"), InventoryErrorCodes.UnitNotAllowed);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var baseQuantity = UnitConversion.ToBase(l.Quantity, unit.Factor, decimals.GetValueOrDefault(item.BaseUnitId));
            if (l.FromLocationId is { } fromLocation && !locations.Any(x => x.Id == fromLocation && x.WarehouseId == from.Id && LocationKinds.IsAvailable(x.Kind)))
            {
                throw ApiException.Validation(Field("fromLocationId"), InventoryErrorCodes.LocationNotFound);
            }

            if (l.ToLocationId is { } toLocation && !locations.Any(x => x.Id == toLocation && x.WarehouseId == to.Id && LocationKinds.IsAvailable(x.Kind)))
            {
                throw ApiException.Validation(Field("toLocationId"), InventoryErrorCodes.LocationNotFound);
            }

            var serials = l.SerialNumbers is { Count: > 0 } ? TrackingNumbers.CheckSerials(item.Tracking, baseQuantity, l.SerialNumbers) : [];
            var batch = TrackingNumbers.Normalize(l.BatchNumber);
            if (batch is not null && item.Tracking != ItemTracking.Batch)
            {
                throw ApiException.Validation(Field("batchNumber"), InventoryErrorCodes.TrackingNotAllowed);
            }

            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new StockTransferLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, ItemId = item.Id, UnitId = unit.UnitId, Quantity = l.Quantity, BaseQuantity = baseQuantity,
                FromLocationId = l.FromLocationId, ToLocationId = l.ToLocationId, BatchNumber = batch, SerialNumbers = serials.Count == 0 ? null : string.Join('\n', serials),
                RequestLineId = previous?.RequestLineId, Description = InventoryText.Trim(l.Description, 300),
            };
            doc.Lines.Add(line);
            db.TransferLines.Add(line);
        }

        doc.Renumber();
        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalCost = await EstimateAsync(doc.CompanyId, doc.CurrencyCode, doc.Lines.Select(l => (l.ItemId, l.BaseQuantity)), ct);
        // An edited transfer of a request keeps its links in step (a new one is linked by FromRequestAsync once its lines know their request lines).
        if (doc.TransferRequestId is not null && db.Entry(doc).State != EntityState.Detached)
        {
            await RelinkAsync(doc, ct);
        }
    }

    /// <summary>The lines copied from a request keep their link, never taking more than remains of the request line.</summary>
    private async Task RelinkAsync(StockTransfer doc, CancellationToken ct)
    {
        if (doc.TransferRequestId is not { } requestId)
        {
            return;
        }

        var requestLines = await db.TransferRequestLines.AsNoTracking().Where(l => l.DocumentId == requestId).ToDictionaryAsync(l => l.Id, ct);
        var linked = doc.Lines.Where(l => l.RequestLineId is { } id && requestLines.ContainsKey(id)).ToList();
        var taken = await links.TakenQuantitiesAsync(InventoryDocumentTypes.TransferRequest, linked.Select(l => l.RequestLineId!.Value).ToList(), doc.Id, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        foreach (var group in linked.GroupBy(l => l.RequestLineId!.Value))
        {
            var remaining = requestLines[group.Key].BaseQuantity - taken.GetValueOrDefault(group.Key);
            if (group.Sum(l => l.BaseQuantity) > remaining)
            {
                throw ApiException.Conflict(CoreErrorCodes.QuantityExceedsRemaining, details: new { line = group.Key, remaining });
            }

            foreach (var l in group)
            {
                links.LinkLine(InventoryDocumentTypes.TransferRequest, requestId, group.Key, InventoryDocumentTypes.Transfer, doc.Id, l.Id, l.BaseQuantity);
            }
        }

        links.Link(InventoryDocumentTypes.TransferRequest, requestId, InventoryDocumentTypes.Transfer, doc.Id, DocumentLinkKind.CopiedFrom);
    }

    public static void CheckPair(Warehouse from, Warehouse to)
    {
        if (from.Id == to.Id)
        {
            throw ApiException.Validation("toWarehouseId", InventoryErrorCodes.SameWarehouse);
        }

        if (from.CompanyId != to.CompanyId)
        {
            // Cost is per company (ADR 0010): goods going to another company are a sale and a purchase (P37 inter-company).
            throw ApiException.BadRequest(InventoryErrorCodes.CompanyMismatch, details: new { from = from.Code, to = to.Code });
        }

        if (!from.IsActive || !to.IsActive)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.WarehouseInactive, details: new { warehouse = from.IsActive ? to.Code : from.Code });
        }
    }

    /// <summary>The value at the items' current cost (for approval rules and the draft's totals).</summary>
    public async Task<decimal> EstimateAsync(Guid companyId, string currency, IEnumerable<(Guid ItemId, decimal BaseQuantity)> lines, CancellationToken ct)
    {
        var list = lines.ToList();
        var decimals = await rates.DecimalsAsync(currency, ct);
        var itemIds = list.Select(l => l.ItemId).Distinct().ToList();
        var costs = await db.ItemCosts.AsNoTracking().Where(c => c.CompanyId == companyId && itemIds.Contains(c.ItemId))
            .ToDictionaryAsync(c => c.ItemId, c => c.Quantity > 0 ? c.Value / c.Quantity : c.LastUnitCost, ct);
        return list.Sum(l => Math.Round(l.BaseQuantity * costs.GetValueOrDefault(l.ItemId), decimals, MidpointRounding.AwayFromZero));
    }

    /// <summary>Copy From: a transfer draft from a released (posted) request, never more than remains on a line.</summary>
    public async Task<StockTransfer> FromRequestAsync(TransferRequest request, CreateTransferFromRequest r, IDocumentNumbering numbering, CancellationToken ct)
    {
        if (request.Status != DocumentStatus.Posted)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = request.Status.ToString(), action = "transfer" });
        }

        var remaining = await RemainingAsync(request, ct);
        var wanted = r.Lines ?? remaining.Where(x => x.Remaining > 0).Select(x => new TransferFromRequestLine(x.RequestLineId, 0)).ToList();
        var lines = new List<SaveTransferLine>();
        var sources = new List<Guid>();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => request.Lines.Select(l => l.ItemId).Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        foreach (var w in wanted)
        {
            var left = remaining.FirstOrDefault(x => x.RequestLineId == w.RequestLineId) ?? throw ApiException.Validation("lines", "UNKNOWN_LINE");
            var requestLine = request.Lines.First(l => l.Id == w.RequestLineId);
            var factor = items[requestLine.ItemId].Units.First(u => u.UnitId == requestLine.UnitId).Factor;
            var quantity = w.Quantity > 0 ? w.Quantity : UnitConversion.FromBase(left.Remaining, factor);
            if (quantity * factor > left.Remaining)
            {
                throw ApiException.Conflict(CoreErrorCodes.QuantityExceedsRemaining, details: new { line = w.RequestLineId, remaining = UnitConversion.FromBase(left.Remaining, factor) });
            }

            if (quantity > 0)
            {
                lines.Add(new SaveTransferLine(requestLine.ItemId, quantity, requestLine.UnitId, Description: requestLine.Description));
                sources.Add(requestLine.Id);
            }
        }

        if (lines.Count == 0)
        {
            throw ApiException.Validation("lines", CoreErrorCodes.QuantityExceedsRemaining);
        }

        var transfer = new StockTransfer { TypeKey = InventoryDocumentTypes.Transfer, TransferRequestId = request.Id };
        await ApplyAsync(transfer, new SaveStockTransferRequest(r.DocumentDate, request.FromWarehouseId, request.ToWarehouseId, lines, r.UseInTransit,
            r.Description ?? request.Description, request.Number), ct);
        for (var i = 0; i < transfer.Lines.Count; i++)
        {
            transfer.Lines[i].RequestLineId = sources[i];
        }

        await RelinkAsync(transfer, ct);
        transfer.DraftReference = await numbering.NextDraftReferenceAsync(InventoryDocumentTypes.Transfer, ct);
        db.Transfers.Add(transfer);
        return transfer;
    }

    public async Task<IReadOnlyList<RemainingRequestLine>> RemainingAsync(TransferRequest request, CancellationToken ct)
    {
        var taken = await links.TakenQuantitiesAsync(InventoryDocumentTypes.TransferRequest, request.Lines.Select(l => l.Id).ToList(), null, ct);
        return request.Lines.OrderBy(l => l.LineNo).Select(l => new RemainingRequestLine(l.Id, l.ItemId, l.UnitId, l.BaseQuantity, taken.GetValueOrDefault(l.Id),
            Math.Max(l.BaseQuantity - taken.GetValueOrDefault(l.Id), 0))).ToList();
    }

    /// <summary>Transfer request drafts: the requesting warehouse (the user's) asks the supplying one; lines in any unit of the item.</summary>
    public async Task ApplyRequestAsync(TransferRequest doc, SaveTransferRequestBody r, CancellationToken ct)
    {
        var to = await access.RequireVisibleAsync(r.ToWarehouseId, ct);
        var from = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(w => w.Id == r.FromWarehouseId, ct) ?? throw ApiException.Validation("fromWarehouseId", InventoryErrorCodes.WarehouseNotFound);
        CheckPair(from, to);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        doc.FromWarehouseId = from.Id;
        doc.ToWarehouseId = to.Id;
        doc.CompanyId = to.CompanyId;
        doc.BranchId = to.BranchId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = await rates.BaseCurrencyAsync(to.CompanyId, ct);
        doc.ExchangeRate = 1m;
        doc.NeededBy = r.NeededBy;
        doc.Reason = InventoryText.Trim(r.Reason, 500);
        doc.Description = InventoryText.Trim(r.Description, 500);
        doc.Reference = InventoryText.Trim(r.Reference, 100);
        doc.Notes = InventoryText.Trim(r.Notes, 2000);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        var itemIds = r.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var decimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        db.TransferRequestLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            if (!items.TryGetValue(l.ItemId, out var item) || !item.IsStockable)
            {
                throw ApiException.Validation($"lines[{i}].itemId", item is null ? InventoryErrorCodes.ItemNotFound : InventoryErrorCodes.ItemNotStockable);
            }

            var unit = l.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
            if (unit is null)
            {
                throw ApiException.Validation($"lines[{i}].unitId", InventoryErrorCodes.UnitNotAllowed);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation($"lines[{i}].quantity", "MUST_BE_POSITIVE");
            }

            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new TransferRequestLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, ItemId = item.Id, UnitId = unit.UnitId, Quantity = l.Quantity,
                BaseQuantity = UnitConversion.ToBase(l.Quantity, unit.Factor, decimals.GetValueOrDefault(item.BaseUnitId)), SuggestionId = previous?.SuggestionId,
                Description = InventoryText.Trim(l.Description, 300),
            };
            doc.Lines.Add(line);
            db.TransferRequestLines.Add(line);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.EstimatedCost = await EstimateAsync(doc.CompanyId, doc.CurrencyCode, doc.Lines.Select(l => (l.ItemId, l.BaseQuantity)), ct);
    }
}

/// <summary>
/// Posting, receiving and cancelling transfers (P10, ADR 0011 §2). Posting ships: out of the source warehouse's locations (batches and serials
/// by the issue rules) into the destination, or into the source's In Transit location for a distant transfer (an expected receipt is
/// registered at the destination). Value does not change (cost is per company: each pair is valued at its out line); warehouses of two
/// branches post the inventory account's branch reclassification (Inventory branch B against Inventory branch A) when the goods arrive.
/// </summary>
public sealed class TransferPosting(
    InventoryDbContext db,
    IStockLedger stock,
    IJournalPoster poster,
    IGeneralLedger ledger,
    IssueRulesService rules,
    StockCommitmentService commitments,
    InventoryAccess access,
    TenantDatabase database,
    Makhazin.BuildingBlocks.Security.ICurrentUser user,
    TimeProvider time)
{
    public const string ShipStep = "ship";

    public async Task PostAsync(StockTransfer doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        var from = await db.Warehouses.AsNoTracking().FirstAsync(w => w.Id == doc.FromWarehouseId, ct);
        var to = await db.Warehouses.AsNoTracking().FirstAsync(w => w.Id == doc.ToWarehouseId, ct);
        TransferService.CheckPair(from, to);
        var fromLocations = await WarehouseService.EnsureLocationsAsync(db, from.Id, ct);
        var toLocations = await WarehouseService.EnsureLocationsAsync(db, to.Id, ct);
        var transit = fromLocations.First(l => l.Kind == LocationKind.InTransit).Id;
        var toDefault = toLocations.First(l => l.Kind == LocationKind.Default).Id;
        var itemIds = doc.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var picker = new Picker(db, rules, from.Id, doc.DocumentDate, fromLocations);
        await picker.LoadAsync(itemIds, ct);
        var lines = new List<StockLineRequest>();
        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            var item = items[l.ItemId];
            var slices = await picker.TakeAsync(item, l.BaseQuantity, l.BatchNumber, l.Serials.Count > 0 ? l.Serials : null, l.FromLocationId, ct);
            var n = 0;
            foreach (var slice in slices)
            {
                var key = $"{l.Id}#{++n}";
                var outLine = new StockLineRequest
                {
                    Key = key, ItemId = l.ItemId, WarehouseId = from.Id, LocationId = slice.LocationId, Direction = StockDirection.Out, Quantity = slice.Quantity,
                    Kind = StockMovementKind.Transfer, BatchNumber = slice.Batch, SerialNumbers = slice.Serials.Count == 0 ? null : slice.Serials,
                    Description = l.Description ?? doc.Description,
                };
                lines.Add(outLine);
                lines.Add(outLine with
                {
                    Key = key + ":in", Direction = StockDirection.In, WarehouseId = doc.UseInTransit ? from.Id : to.Id,
                    LocationId = doc.UseInTransit ? transit : l.ToLocationId ?? toDefault, CostFromLineKey = key,
                });
            }
        }

        var prepared = await stock.PrepareAsync(new StockPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = ShipStep,
            Description = doc.Description ?? Title(doc), Lines = lines,
        }, ct);
        doc.TotalCost = prepared.OutboundCost;
        if (prepared.JournalLines.Count > 0)
        {
            // Two branches without transit: the branch reclassification of the inventory account, at the transfer's date.
            await poster.PostAsync(Journal(doc, ShipStep, doc.DocumentDate, prepared.JournalLines), ct);
        }

        await stock.RecordAsync(prepared, ct);
        if (doc.UseInTransit)
        {
            foreach (var l in doc.Lines)
            {
                await commitments.ExpectAsync(new CommitmentRequest
                {
                    ItemId = l.ItemId, WarehouseId = to.Id, SourceType = doc.TypeKey, SourceId = doc.Id, SourceLineKey = l.Id.ToString(), SourceNumber = doc.Number,
                    Quantity = l.BaseQuantity, Date = doc.DocumentDate,
                }, ct);
            }
        }
    }

    public static JournalRequest Journal(StockTransfer doc, string step, DateOnly date, IReadOnlyList<JournalLineRequest> lines) => new()
    {
        CompanyId = doc.CompanyId, Date = date, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step, Description = doc.Description ?? Title(doc),
        Reference = doc.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = 1m, Origin = JournalOrigin.System, Lines = lines,
    };

    public static string Title(StockTransfer doc) => $"تحويل مخزني | Stock transfer {doc.Number ?? doc.DraftReference}";

    /// <summary>A line's goods still in transit, per batch and serial (base units).</summary>
    public sealed record TransitPosition(Guid LineId, string? BatchNumber, string? Serial, decimal Quantity);

    /// <summary>What of each line is still in transit: the transfer's stock in the source's In Transit location, per batch and serial, in shipping order.</summary>
    public async Task<List<TransitPosition>> InTransitAsync(StockTransfer doc, CancellationToken ct)
    {
        var transit = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == doc.FromWarehouseId && l.Kind == LocationKind.InTransit).Select(l => l.Id).ToListAsync(ct);
        var entries = await db.StockEntries.AsNoTracking().Where(e => e.SourceType == doc.TypeKey && e.SourceId == doc.Id && transit.Contains(e.LocationId))
            .Select(e => new { e.SourceLineKey, e.BatchId, e.SerialId, e.Quantity, e.EntryNumber }).ToListAsync(ct);
        var batchIds = entries.Where(e => e.BatchId != null).Select(e => e.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Number, ct);
        var serialIds = entries.Where(e => e.SerialId != null).Select(e => e.SerialId!.Value).Distinct().ToList();
        var serials = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        return entries.Where(e => e.SourceLineKey != null && Guid.TryParse(e.SourceLineKey.Split('#')[0], out _))
            .GroupBy(e => (LineId: Guid.Parse(e.SourceLineKey!.Split('#')[0]), e.BatchId, e.SerialId))
            .Select(g => new
            {
                Position = new TransitPosition(g.Key.LineId, g.Key.BatchId is { } b ? batches.GetValueOrDefault(b) : null, g.Key.SerialId is { } s ? serials.GetValueOrDefault(s) : null,
                    g.Sum(e => e.Quantity)),
                First = g.Min(e => e.EntryNumber),
            })
            .Where(x => x.Position.Quantity > 0).OrderBy(x => x.First).Select(x => x.Position).ToList();
    }

    /// <summary>
    /// A receipt of an in-transit transfer at its destination: out of In Transit into the destination's location (the branch reclassification
    /// when the branches differ), the expected receipt consumed. The closing receipt deals with what never arrived (the company setting).
    /// </summary>
    public Task<TransferReceipt> ReceiveAsync(Guid transferId, ReceiveTransferRequest r, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var doc = await db.FindForUpdateAsync<StockTransfer>(transferId, ct);
        var visible = await access.VisibleIdsAsync(ct);
        if (doc is null || !await visible.ContainsAsync(doc.ToWarehouseId, ct))
        {
            throw ApiException.NotFound();
        }

        await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        if (doc.Status != DocumentStatus.Posted || !doc.UseInTransit || await db.TransferReceipts.AnyAsync(x => x.TransferId == doc.Id && x.ClosesTransfer, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.NotInTransit, details: new { status = doc.Status.ToString() });
        }

        if (r.Date < doc.DocumentDate)
        {
            throw ApiException.Validation("date", "BEFORE_SHIPMENT");
        }

        if ((r.Lines ?? []).Count == 0 && !r.Close)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == doc.CompanyId, ct) ?? new InventorySettings();
        var toLocations = await WarehouseService.EnsureLocationsAsync(db, doc.ToWarehouseId, ct);
        var transit = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == doc.FromWarehouseId && l.Kind == LocationKind.InTransit).Select(l => l.Id).FirstAsync(ct);
        var positions = await InTransitAsync(doc, ct);
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => doc.Lines.Select(l => l.ItemId).Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var decimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        var sequence = await db.TransferReceipts.CountAsync(x => x.TransferId == doc.Id, ct) + 1;
        var receipt = new TransferReceipt
        {
            TransferId = doc.Id, Sequence = sequence, Date = r.Date, ClosesTransfer = r.Close, ShortageMode = r.Close ? settings.TransitShortage : null, Notes = InventoryText.Trim(r.Notes, 500),
        };
        var lines = new List<StockLineRequest>();
        var k = 0;

        void Move(StockTransferLine line, string? batch, IReadOnlyList<string> serials, decimal quantity, Guid target, string prefix)
        {
            var key = $"{line.Id}#{prefix}{sequence}.{++k}";
            var outLine = new StockLineRequest
            {
                Key = key, ItemId = line.ItemId, WarehouseId = doc.FromWarehouseId, LocationId = transit, Direction = StockDirection.Out, Quantity = quantity,
                Kind = StockMovementKind.Transfer, BatchNumber = batch, SerialNumbers = serials.Count == 0 ? null : serials, AllowExpiredBatch = true,
                Description = line.Description ?? doc.Description,
            };
            lines.Add(outLine);
            lines.Add(outLine with { Key = key + ":in", Direction = StockDirection.In, WarehouseId = doc.ToWarehouseId, LocationId = target, CostFromLineKey = key });
        }

        foreach (var l in r.Lines ?? [])
        {
            var line = doc.Lines.FirstOrDefault(x => x.Id == l.LineId) ?? throw ApiException.Validation("lines", "UNKNOWN_LINE");
            var item = items[line.ItemId];
            var factor = item.Units.First(u => u.UnitId == line.UnitId).Factor;
            var quantity = UnitConversion.ToBase(l.Quantity, factor, decimals.GetValueOrDefault(item.BaseUnitId));
            if (quantity <= 0)
            {
                continue;
            }

            var waiting = positions.Where(p => p.LineId == line.Id && p.Quantity > 0).ToList();
            if (quantity > waiting.Sum(p => p.Quantity))
            {
                throw ApiException.Conflict(InventoryErrorCodes.OverReceipt, details: new { line = line.LineNo, inTransit = waiting.Sum(p => p.Quantity), quantity });
            }

            var target = l.ToLocationId ?? line.ToLocationId ?? toLocations.First(x => x.Kind == LocationKind.Default).Id;
            if (!toLocations.Any(x => x.Id == target && LocationKinds.IsAvailable(x.Kind)))
            {
                throw ApiException.Validation("toLocationId", InventoryErrorCodes.LocationNotFound);
            }

            var receivedSerials = new List<string>();
            if (item.Tracking == ItemTracking.Serial)
            {
                var wanted = l.SerialNumbers is { Count: > 0 } ? TrackingNumbers.CheckSerials(item.Tracking, quantity, l.SerialNumbers) : waiting.Take((int)quantity).Select(p => p.Serial!).ToList();
                foreach (var serial in wanted)
                {
                    var index = positions.FindIndex(p => p.LineId == line.Id && p.Serial == serial && p.Quantity > 0);
                    if (index < 0)
                    {
                        throw ApiException.Conflict(InventoryErrorCodes.SerialNotInStock, details: new { serial });
                    }

                    positions[index] = positions[index] with { Quantity = 0 };
                    receivedSerials.Add(serial);
                }

                Move(line, null, receivedSerials, quantity, target, "r");
            }
            else
            {
                var left = quantity;
                for (var i = 0; i < positions.Count && left > 0; i++)
                {
                    if (positions[i].LineId != line.Id || positions[i].Quantity <= 0)
                    {
                        continue;
                    }

                    var take = Math.Min(left, positions[i].Quantity);
                    Move(line, positions[i].BatchNumber, [], take, target, "r");
                    positions[i] = positions[i] with { Quantity = positions[i].Quantity - take };
                    left -= take;
                }
            }

            receipt.Lines.Add(new TransferReceiptLine
            {
                ReceiptId = receipt.Id, TransferLineId = line.Id, BaseQuantity = quantity, SerialNumbers = receivedSerials.Count == 0 ? null : string.Join('\n', receivedSerials),
                ToLocationId = target,
            });
        }

        if (r.Close)
        {
            var damaged = toLocations.First(x => x.Kind == LocationKind.Damaged).Id;
            foreach (var short_ in positions.Where(p => p.Quantity > 0).GroupBy(p => p.LineId))
            {
                var line = doc.Lines.First(x => x.Id == short_.Key);
                foreach (var p in short_)
                {
                    if (settings.TransitShortage == TransitShortageMode.MoveToDamaged)
                    {
                        Move(line, p.BatchNumber, p.Serial is null ? [] : [p.Serial], p.Quantity, damaged, "c");
                    }
                    else
                    {
                        lines.Add(new StockLineRequest
                        {
                            Key = $"{line.Id}#c{sequence}.{++k}", ItemId = line.ItemId, WarehouseId = doc.FromWarehouseId, LocationId = transit, Direction = StockDirection.Out,
                            Quantity = p.Quantity, Kind = StockMovementKind.Adjustment, BatchNumber = p.BatchNumber, SerialNumbers = p.Serial is null ? null : [p.Serial],
                            AllowExpiredBatch = true, CounterPurpose = PostingPurposes.InventoryDifferences,
                            Description = $"عجز تحويل {doc.Number} | Transfer shortage {doc.Number}",
                        });
                    }
                }

                var existing = receipt.Lines.FirstOrDefault(x => x.TransferLineId == line.Id);
                if (existing is null)
                {
                    receipt.Lines.Add(new TransferReceiptLine { ReceiptId = receipt.Id, TransferLineId = line.Id, ShortBaseQuantity = short_.Sum(p => p.Quantity) });
                }
                else
                {
                    existing.ShortBaseQuantity = short_.Sum(p => p.Quantity);
                }
            }
        }

        var step = $"receive:{sequence}";
        if (lines.Count > 0)
        {
            var prepared = await stock.PrepareAsync(new StockPostingRequest
            {
                CompanyId = doc.CompanyId, BranchId = doc.ToBranchId, Date = r.Date, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number, Step = step,
                Description = doc.Description ?? Title(doc), Lines = lines,
            }, ct);
            if (prepared.JournalLines.Count > 0)
            {
                await poster.PostAsync(Journal(doc, step, r.Date, prepared.JournalLines), ct);
            }

            await stock.RecordAsync(prepared, ct);
        }

        receipt.CreatedAt = time.GetUtcNow();
        receipt.CreatedBy = user.UserId;
        db.TransferReceipts.Add(receipt);
        await db.SaveChangesAsync(ct);
        foreach (var line in receipt.Lines.Where(x => x.BaseQuantity > 0))
        {
            await commitments.ConsumeAsync(CommitmentKind.Incoming, doc.TypeKey, doc.Id, line.TransferLineId.ToString(), line.BaseQuantity, ct);
        }

        if (r.Close)
        {
            await commitments.ReleaseAsync(doc.TypeKey, doc.Id, ct: ct);
        }

        return receipt;
    }, ct: ct);

    /// <summary>The cancellation of a transfer nothing was received of: the goods go back at their cost (and the reclassification is mirrored).</summary>
    private async Task ReverseAsync(StockTransfer reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Transfers.AsNoTracking().FirstAsync(d => d.Id == originalId, ct);
        reversal.TotalCost = original.TotalCost;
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
        await commitments.ReleaseAsync(original.TypeKey, original.Id, ct: ct);
    }
}

/// <summary>The P3 store of transfers: the user sees those of their warehouses (shipping or receiving); the lifecycle acts on the shipping side.</summary>
internal sealed class TransferStore(InventoryDbContext db, InventoryAccess access, TransferPosting posting) : IDocumentStore
{
    public string TypeKey => InventoryDocumentTypes.Transfer;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<StockTransfer>(id, ct);
        if (doc is null || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(doc.FromWarehouseId, ct))
        {
            return null;
        }

        await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Transfers.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (StockTransfer)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalCost, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((StockTransfer)document, ct);

    public async Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (StockTransfer)original;
        if (await db.TransferReceipts.AnyAsync(r => r.TransferId == source.Id, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.TransferReceived, "Goods of the transfer were received: transfer them back instead.");
        }

        var reversal = new StockTransfer
        {
            TypeKey = source.TypeKey, FromWarehouseId = source.FromWarehouseId, ToWarehouseId = source.ToWarehouseId, ToBranchId = source.ToBranchId, UseInTransit = source.UseInTransit,
            TransferRequestId = source.TransferRequestId, TotalQuantity = source.TotalQuantity, Description = $"إلغاء {source.Number} | Reversal of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new StockTransferLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ItemId = l.ItemId, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity, FromLocationId = l.FromLocationId,
                ToLocationId = l.ToLocationId, BatchNumber = l.BatchNumber, SerialNumbers = l.SerialNumbers, Description = l.Description,
            });
        }

        db.Transfers.Add(reversal);
        return reversal;
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Transfers.Remove((StockTransfer)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

/// <summary>The P3 store of transfer requests (the requesting warehouse's side). Posting releases a request: it moves no stock.</summary>
internal sealed class TransferRequestStore(InventoryDbContext db, InventoryAccess access) : IDocumentStore
{
    public string TypeKey => InventoryDocumentTypes.TransferRequest;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<TransferRequest>(id, ct);
        if (doc is null || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(doc.ToWarehouseId, ct))
        {
            return null;
        }

        await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.TransferRequests.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (TransferRequest)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.EstimatedCost, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) =>
        ((TransferRequest)document).Lines.Count == 0 ? throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired) : Task.CompletedTask;

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (TransferRequest)original;
        var reversal = new TransferRequest
        {
            TypeKey = source.TypeKey, FromWarehouseId = source.FromWarehouseId, ToWarehouseId = source.ToWarehouseId, NeededBy = source.NeededBy, Origin = source.Origin,
            TotalQuantity = source.TotalQuantity, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new TransferRequestLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ItemId = l.ItemId, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity, Description = l.Description,
            });
        }

        db.TransferRequests.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.TransferRequests.Remove((TransferRequest)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
