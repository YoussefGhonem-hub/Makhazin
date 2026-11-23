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

public sealed record ReceiptLotBody(decimal Quantity, string? BatchNumber = null, DateOnly? ProductionDate = null, DateOnly? ExpiryDate = null,
    IReadOnlyList<string>? SerialNumbers = null);

/// <summary>A receipt line: the order line it receives (its current revision's line), the quantity in the order line's unit, its batches or serials and bin.</summary>
public sealed record SaveReceiptLine(Guid OrderLineId, decimal Quantity, IReadOnlyList<ReceiptLotBody>? Lots = null, Guid? LocationId = null, Guid? Id = null);

public sealed record SaveReceiptBody(
    DateOnly DocumentDate,
    IReadOnlyList<SaveReceiptLine> Lines,
    string? VendorDeliveryNote = null,
    decimal? ExchangeRate = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>Copy From an order: the lines of one warehouse (and the lines that are not stock) with what remains of them, or the given quantities.</summary>
public sealed record ReceiptFromOrderBody(DateOnly DocumentDate, Guid? WarehouseId = null, IReadOnlyList<CopyLine>? Lines = null, string? VendorDeliveryNote = null,
    decimal? ExchangeRate = null);

/// <summary>
/// Goods receipts (SPEC §6 "استلام كلي أو جزئي، مع التشغيلات والصلاحية، ونسبة سماح للزيادة أو النقص"): copied from a released order, up to what
/// remains of each line plus the over-receipt tolerance (more needs <c>pu.receipts.overTolerance</c>), with batches (and their dates) or serials.
/// Lines are valued at the order's net price at the receipt's rate.
/// </summary>
public sealed class ReceiptService(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingLookups lookups,
    PurchasingSettingsService settings,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    IWarehouseFlows flows)
{
    public async Task<GoodsReceipt> FromOrderAsync(PurchaseOrder order, ReceiptFromOrderBody r, CancellationToken ct)
    {
        await EnsureCurrentAsync(order, ct);
        var taken = await links.TakenQuantitiesAsync(PurchasingDocumentTypes.Order, order.Lines.Select(l => l.RootLineId).ToList(), null, ct);
        var closed = await ClosedAsync(order, ct);
        var warehouse = r.WarehouseId ?? order.WarehouseId ?? order.Lines.FirstOrDefault(l => l.IsStock)?.WarehouseId;
        var items = await lookups.ItemsAsync(order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var remaining = order.Lines.OrderBy(l => l.LineNo)
            .Where(l => !l.IsStock || l.WarehouseId == warehouse)
            .Select(l => new RemainingLine(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, taken.GetValueOrDefault(l.RootLineId),
                QuantityChain.Remaining(l.BaseQuantity, taken.GetValueOrDefault(l.RootLineId), closed.GetValueOrDefault(l.RootLineId)))).ToList();
        var picked = RequestService.Pick(remaining, r.Lines, id => order.Lines.First(l => l.Id == id),
            l => l.ItemId is { } id && items.TryGetValue(id, out var item) ? item.Unit(l.UnitId)?.Factor ?? 1m : 1m);
        var doc = new GoodsReceipt { TypeKey = PurchasingDocumentTypes.Receipt, OrderId = order.Id, RootOrderId = order.RootOrderId, WarehouseId = warehouse ?? Guid.Empty };
        await ApplyAsync(doc, order, new SaveReceiptBody(r.DocumentDate, picked.Select(p => new SaveReceiptLine(p.Line.Id, p.Quantity)).ToList(), r.VendorDeliveryNote,
            r.ExchangeRate, Reference: order.Number), ct, validateLots: false);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Receipts.Add(doc);
        return doc;
    }

    /// <summary>The order must be the released, current version (a superseded one names its revision).</summary>
    public async Task EnsureCurrentAsync(PurchaseOrder order, CancellationToken ct)
    {
        if (order.Status == DocumentStatus.Cancelled && await db.Orders.AsNoTracking().Where(o => o.RevisionOfId == order.Id && o.Status == DocumentStatus.Posted)
                .Select(o => o.Number).FirstOrDefaultAsync(ct) is { } current)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.OrderSuperseded, details: new { order = order.Number, current });
        }

        RequestService.EnsureReleased(order);
        if (order.ReversalOfId is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.SourceNotReleased, details: new { status = "Reversal" });
        }
    }

    public async Task<IReadOnlyDictionary<Guid, decimal>> ClosedAsync(PurchaseOrder order, CancellationToken ct) =>
        await db.Closures.AsNoTracking().Where(c => c.RootOrderId == order.RootOrderId).GroupBy(c => c.RootLineId)
            .Select(g => new { g.Key, Closed = g.Sum(c => c.ClosedBaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Closed, ct);

    public async Task ApplyAsync(GoodsReceipt doc, PurchaseOrder order, SaveReceiptBody r, CancellationToken ct, bool validateLots = true)
    {
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.FlowStarted);
        }

        await EnsureCurrentAsync(order, ct);
        await access.EnsureBranchAsync(order.BranchId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > OrderService.MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        var items = await lookups.ItemsAsync(order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var stockLines = r.Lines.Select(l => order.Lines.FirstOrDefault(o => o.Id == l.OrderLineId)).Where(l => l?.IsStock == true).ToList();
        if (stockLines.Count > 0)
        {
            if (doc.WarehouseId == Guid.Empty)
            {
                doc.WarehouseId = stockLines[0]!.WarehouseId!.Value;
            }

            var warehouse = await lookups.WarehouseAsync(doc.WarehouseId, order.CompanyId, ct);
            doc.FlowSteps = warehouse.ReceiptSteps;
        }
        else if (doc.WarehouseId == Guid.Empty)
        {
            doc.WarehouseId = order.WarehouseId ?? Guid.Empty;
        }

        doc.OrderId = order.Id;
        doc.RootOrderId = order.RootOrderId;
        doc.VendorId = order.VendorId;
        doc.PartnerGroupId = order.PartnerGroupId;
        doc.CompanyId = order.CompanyId;
        doc.BranchId = order.BranchId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = order.CurrencyCode;
        var baseCurrency = await lookups.BaseCurrencyAsync(order.CompanyId, ct);
        doc.ExchangeRate = order.CurrencyCode == baseCurrency ? 1m
            : r.ExchangeRate ?? await lookups.FindRateAsync(order.CompanyId, order.CurrencyCode, r.DocumentDate, ct) ?? order.ExchangeRate;
        doc.VendorDeliveryNote = PurchasingText.Trim(r.VendorDeliveryNote, 100);
        doc.Description = PurchasingText.Trim(r.Description, 500) ?? order.Description;
        doc.Reference = PurchasingText.Trim(r.Reference, 100) ?? order.Number;
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);

        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.ReceiptLines.RemoveRange(doc.Lines);
        db.ReceiptLots.RemoveRange(doc.Lots);
        doc.Lines = [];
        doc.Lots = [];
        var baseDecimals = await lookups.DecimalsAsync(baseCurrency, ct);
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var orderLine = order.Lines.FirstOrDefault(o => o.Id == l.OrderLineId) ?? throw ApiException.Validation(Field("orderLineId"), PurchasingErrorCodes.LineNotFound);
            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            if (orderLine.IsStock && orderLine.WarehouseId != doc.WarehouseId)
            {
                throw ApiException.Validation(Field("orderLineId"), PurchasingErrorCodes.WarehouseNotFound);
            }

            var item = orderLine.ItemId is { } itemId ? items.GetValueOrDefault(itemId) : null;
            var factor = item?.Unit(orderLine.UnitId)?.Factor ?? 1m;
            var baseQuantity = item is null ? l.Quantity : UnitConversion.ToBase(l.Quantity, factor, item.BaseUnit.Decimals);
            var unitPrice = Math.Round(orderLine.NetUnitPrice, 6, MidpointRounding.AwayFromZero);
            var unitCost = Math.Round(unitPrice * doc.ExchangeRate, 6, MidpointRounding.AwayFromZero);
            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new GoodsReceiptLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, OrderLineId = orderLine.Id, OrderRootLineId = orderLine.RootLineId, ItemId = orderLine.ItemId,
                Description = orderLine.Description, UnitId = orderLine.UnitId, IsStock = orderLine.IsStock, Quantity = l.Quantity, BaseQuantity = baseQuantity,
                UnitPrice = unitPrice, UnitCostBase = unitCost, ValueBase = PurchasingText.Round(l.Quantity * unitCost, baseDecimals), LocationId = l.LocationId,
                ExpectedDate = orderLine.ExpectedDate ?? order.ExpectedDate, AccountId = orderLine.AccountId, CostCenterId = orderLine.CostCenterId,
            };
            doc.Lines.Add(line);
            db.ReceiptLines.Add(line);
            foreach (var lot in Lots(item, line, l.Lots, factor, Field("lots"), validateLots && doc.FlowSteps <= 1))
            {
                doc.Lots.Add(lot);
                db.ReceiptLots.Add(lot);
            }
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalValueBase = doc.Lines.Sum(l => l.ValueBase);
        await CheckToleranceAsync(doc, order, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        foreach (var line in doc.Lines)
        {
            links.LinkLine(PurchasingDocumentTypes.Order, order.Id, line.OrderRootLineId, doc.TypeKey, doc.Id, line.Id, line.BaseQuantity);
        }

        links.Link(PurchasingDocumentTypes.Order, order.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
    }

    /// <summary>The batches (with their dates) or serials of a stock line: they add up to the line (one step); a line of an untracked item has none.</summary>
    private static IEnumerable<ReceiptLot> Lots(ItemInfo? item, GoodsReceiptLine line, IReadOnlyList<ReceiptLotBody>? lots, decimal factor, string field, bool required)
    {
        if (item is null || !item.IsStockable || item.Tracking == ItemTracking.None)
        {
            if (lots is { Count: > 0 } && lots.Any(l => l.BatchNumber is not null || l.SerialNumbers is { Count: > 0 }))
            {
                throw ApiException.Validation(field, InventoryErrorCodes.TrackingNotAllowed);
            }

            yield break;
        }

        if (lots is not { Count: > 0 })
        {
            if (required)
            {
                throw ApiException.BadRequest(item.Tracking == ItemTracking.Batch ? InventoryErrorCodes.BatchRequired : InventoryErrorCodes.SerialRequired,
                    details: new { line = line.LineNo, item = item.Code });
            }

            yield break;
        }

        if (lots.Sum(l => l.Quantity) != line.Quantity)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.LotsMismatch, details: new { line = line.LineNo, quantity = line.Quantity, lots = lots.Sum(l => l.Quantity) });
        }

        foreach (var lot in lots)
        {
            var baseQuantity = UnitConversion.ToBase(lot.Quantity, factor, item.BaseUnit.Decimals);
            var batch = TrackingNumbers.Normalize(lot.BatchNumber);
            if (item.Tracking == ItemTracking.Batch && batch is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchRequired, details: new { line = line.LineNo, item = item.Code });
            }

            if (item.HasExpiry && item.Tracking == ItemTracking.Batch && lot.ExpiryDate is null)
            {
                throw ApiException.BadRequest(InventoryErrorCodes.ExpiryRequired, details: new { line = line.LineNo, batch });
            }

            var serials = item.Tracking == ItemTracking.Serial ? TrackingNumbers.CheckSerials(item.Tracking, baseQuantity, lot.SerialNumbers) : [];
            yield return new ReceiptLot
            {
                DocumentId = line.DocumentId, LineId = line.Id, BatchNumber = item.Tracking == ItemTracking.Batch ? batch : null, ProductionDate = lot.ProductionDate,
                ExpiryDate = lot.ExpiryDate, Quantity = lot.Quantity, BaseQuantity = baseQuantity, SerialNumbers = serials.Count == 0 ? null : string.Join('\n', serials),
            };
        }
    }

    /// <summary>
    /// A line may take what remains of its order line (others' receipts, drafts included, and closures counted) plus the over-receipt tolerance of
    /// the vendor and item; more needs <c>pu.receipts.overTolerance</c>.
    /// </summary>
    public async Task CheckToleranceAsync(GoodsReceipt doc, PurchaseOrder order, CancellationToken ct)
    {
        var taken = await links.TakenQuantitiesAsync(PurchasingDocumentTypes.Order, doc.Lines.Select(l => l.OrderRootLineId).ToList(), doc.Id, ct);
        var closed = await ClosedAsync(order, ct);
        var tolerances = await settings.TolerancesForAsync(order.CompanyId, order.VendorId, doc.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value).ToList(), ct);
        foreach (var group in doc.Lines.GroupBy(l => l.OrderRootLineId))
        {
            var orderLine = order.Lines.First(l => l.RootLineId == group.Key);
            var t = tolerances(orderLine.ItemId);
            var allowed = QuantityChain.Allowed(orderLine.BaseQuantity, taken.GetValueOrDefault(group.Key), t.OverReceiptPercent, closed.GetValueOrDefault(group.Key));
            var receiving = group.Sum(l => l.BaseQuantity);
            if (receiving > allowed && !await access.HasAsync(PurchasingPermissions.ReceiveOverTolerance, ct))
            {
                throw ApiException.Conflict(PurchasingErrorCodes.OverTolerance, details: new
                {
                    line = orderLine.LineNo, ordered = orderLine.BaseQuantity, taken = taken.GetValueOrDefault(group.Key), allowed, receiving, tolerance = t.OverReceiptPercent,
                });
            }
        }
    }

    /// <summary>
    /// Sends a draft receipt of a 2- or 3-step warehouse to the warehouse: an inbound flow of its stock lines. The storekeeper's steps then receive
    /// (with the batches and serials really received), inspect and put away; the flow's completion posts the receipt with what came in.
    /// </summary>
    public async Task<FlowInfo> StartFlowAsync(GoodsReceipt doc, CancellationToken ct)
    {
        doc.EnsureEditable();
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.FlowStarted);
        }

        var stock = doc.Lines.Where(l => l.IsStock).OrderBy(l => l.LineNo).ToList();
        if (stock.Count == 0 || doc.FlowSteps <= 1)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NotMultiStep, details: new { steps = doc.FlowSteps });
        }

        var flow = await flows.CreateInboundAsync(Request(doc, stock, null), ct);
        doc.FlowId = flow.Id;
        // What the receive steps bring is recorded on the lines (the expected quantities stay on the flow).
        foreach (var line in stock)
        {
            line.Quantity = line.BaseQuantity = line.ValueBase = line.RejectedBaseQuantity = 0;
        }

        db.ReceiptLots.RemoveRange(doc.Lots.Where(l => stock.Any(s => s.Id == l.LineId)));
        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalValueBase = doc.Lines.Sum(l => l.ValueBase);
        await db.SaveChangesAsync(ct);
        return flow;
    }

    /// <summary>The inbound flow of a receipt's stock lines: the order line's cost in base currency per unit, GRNI, the vendor and the expected receipt it consumes.</summary>
    public static FlowRequest Request(GoodsReceipt doc, IReadOnlyList<GoodsReceiptLine> lines, int? steps) => new()
    {
        WarehouseId = doc.WarehouseId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.DisplayNumber, BranchId = doc.BranchId, PartnerId = doc.VendorId,
        ScheduledDate = doc.DocumentDate, Steps = steps, OverReceiptPercent = 100, Description = doc.Description,
        Lines = lines.Select(l =>
        {
            var lots = doc.Lots.Where(x => x.LineId == l.Id).ToList();
            return new FlowLineRequest
            {
                SourceLineKey = l.Id.ToString(), ItemId = l.ItemId!.Value, UnitId = l.UnitId, Quantity = l.Quantity, UnitCost = l.UnitCostBase, LocationId = l.LocationId,
                BatchNumber = lots.Count == 1 ? lots[0].BatchNumber : null, ProductionDate = lots.Count == 1 ? lots[0].ProductionDate : null,
                ExpiryDate = lots.Count == 1 ? lots[0].ExpiryDate : null, Kind = StockMovementKind.Purchase, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced,
                PartnerGroupId = doc.PartnerGroupId, CostCenterId = l.CostCenterId, Commitment = new CommitmentRef(PurchasingDocumentTypes.Order, doc.RootOrderId, l.OrderRootLineId.ToString()),
                Description = l.Description,
            };
        }).ToList(),
    };
}

/// <summary>
/// Posting and cancelling receipts. One step: the receipt posts its stock through a one-step inbound flow (Inventory against GRNI under the
/// receipt's identity, the expected receipt consumed); more steps: it posts when its flow completes. Then the vendor's last purchase price of
/// each item, and lines short within the under-delivery tolerance close. Cancelling reverses the flow (no bill or return may be on it).
/// </summary>
public sealed class ReceiptPosting(
    PurchasingDbContext db,
    PurchasingSettingsService settings,
    PurchasingProgress progress,
    ReceiptService receipts,
    IWarehouseFlows flows,
    IStockCommitments commitments,
    IItemVendors vendors)
{
    public async Task PostAsync(GoodsReceipt doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
        await receipts.EnsureCurrentAsync(order, ct);
        var stock = doc.Lines.Where(l => l.IsStock && l.BaseQuantity > 0).OrderBy(l => l.LineNo).ToList();
        if (doc.FlowId is { } flowId)
        {
            var flow = await flows.FindAsync(flowId, ct);
            if (flow is not { Status: FlowStatus.Done })
            {
                throw ApiException.Conflict(PurchasingErrorCodes.ReceiptInWarehouseFlow, details: new { flow = flow?.Number, status = flow?.Status.ToString() });
            }
        }
        else if (doc.Lines.Any(l => l.IsStock))
        {
            if (doc.FlowSteps > 1)
            {
                throw ApiException.Conflict(PurchasingErrorCodes.ReceiptInWarehouseFlow, "Send the receipt to the warehouse: its flow posts it when the goods are put away.",
                    new { steps = doc.FlowSteps });
            }

            await receipts.CheckToleranceAsync(doc, order, ct);
            foreach (var line in stock)
            {
                line.ValueBase = 0;
            }

            // One step: receive every lot (batch, serials) of the stock lines now; the listener records each line's value.
            var flow = await flows.CreateInboundAsync(ReceiptService.Request(doc, stock, 1), ct);
            doc.FlowId = flow.Id;
            var stepLines = new List<FlowStepLine>();
            foreach (var line in stock)
            {
                var lots = doc.Lots.Where(l => l.LineId == line.Id).ToList();
                if (lots.Count == 0)
                {
                    stepLines.Add(new FlowStepLine { SourceLineKey = line.Id.ToString(), Quantity = line.Quantity, LocationId = line.LocationId });
                }

                stepLines.AddRange(lots.Select(lot => new FlowStepLine
                {
                    SourceLineKey = line.Id.ToString(), Quantity = lot.Quantity, BatchNumber = lot.BatchNumber, ProductionDate = lot.ProductionDate, ExpiryDate = lot.ExpiryDate,
                    SerialNumbers = lot.Serials.Count == 0 ? null : lot.Serials, LocationId = line.LocationId,
                }));
            }

            await flows.ExecuteAsync(new FlowStepRequest { FlowId = flow.Id, Step = FlowStep.Receive, Date = doc.DocumentDate, Lines = stepLines }, ct);
        }

        foreach (var line in doc.Lines.Where(l => !l.IsStock))
        {
            line.ValueBase = PurchasingText.Round(line.Quantity * line.UnitCostBase);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalValueBase = doc.Lines.Sum(l => l.ValueBase);

        // The last purchase price per vendor (P9 approved vendors), in the order currency and unit.
        await vendors.UpdateLastPurchasePricesAsync(doc.Lines.Where(l => l.ItemId is not null && l.BaseQuantity > 0).Select(line => new LastPurchasePriceRequest
        {
            ItemId = line.ItemId!.Value, PartnerId = doc.VendorId, UnitPrice = line.UnitPrice, CurrencyCode = doc.CurrencyCode, UnitId = line.UnitId, Date = doc.DocumentDate,
            SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
        }).ToList(), ct);

        // A line short by no more than the under-delivery tolerance is complete: the rest is no longer expected.
        var state = await progress.OrderLinesAsync(doc.Lines.Select(l => l.OrderRootLineId).ToList(), doc.Id, ct);
        var tolerances = await settings.TolerancesForAsync(order.CompanyId, order.VendorId, order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value).ToList(), ct);
        foreach (var group in doc.Lines.GroupBy(l => l.OrderRootLineId))
        {
            var orderLine = order.Lines.First(l => l.RootLineId == group.Key);
            var p = state.GetValueOrDefault(group.Key) ?? LineProgress.None;
            var received = p.NetReceived + group.Sum(l => l.BaseQuantity);
            var target = orderLine.BaseQuantity - p.Closed;
            if (received < target && QuantityChain.CompleteWithin(target, received, tolerances(orderLine.ItemId).UnderReceiptPercent))
            {
                db.Closures.Add(new OrderLineClosure
                {
                    RootOrderId = order.RootOrderId, RootLineId = group.Key, ClosedBaseQuantity = target - received, Automatic = true, ReceiptId = doc.Id,
                    Reason = $"ضمن نسبة السماح | Within the under-delivery tolerance ({doc.Number})",
                });
                if (orderLine.IsStock)
                {
                    await commitments.ReleaseAsync(PurchasingDocumentTypes.Order, order.RootOrderId, group.Key.ToString(), ct);
                }
            }
        }
    }

    private async Task ReverseAsync(GoodsReceipt reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Receipts.AsNoTracking().Include(r => r.Lines).FirstAsync(r => r.Id == originalId, ct);
        var state = await progress.ReceiptLinesAsync(original.Lines.Select(l => l.Id).ToList(), ct: ct);
        if (state.Values.Any(p => p.Billed > 0) || await db.BillLines.AnyAsync(l => l.ReceiptId == original.Id
                && db.Bills.Any(b => b.Id == l.DocumentId && b.Status != DocumentStatus.Cancelled && b.ReversalOfId == null && b.DeletedAt == null), ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.ReceiptBilled, "A bill was made from the receipt: cancel it first.");
        }

        if (state.Values.Any(p => p.Returned > 0))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.ReceiptReturned, "Goods of the receipt were returned: cancel the return first.");
        }

        if (original.FlowId is { } flowId)
        {
            await flows.CancelAsync(flowId, $"إلغاء {original.Number} | Cancellation of {original.Number}", reversal.DocumentDate, reverseDone: true, ct);
        }

        // Lines this receipt closed within the tolerance are expected again.
        var closures = await db.Closures.Where(c => c.ReceiptId == original.Id && c.Automatic).ToListAsync(ct);
        if (closures.Count > 0)
        {
            var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == original.OrderId, ct);
            var current = await db.Orders.AsNoTracking().Include(o => o.Lines)
                              .Where(o => o.RootOrderId == order.RootOrderId && o.Status == DocumentStatus.Posted && o.ReversalOfId == null).FirstOrDefaultAsync(ct) ?? order;
            db.Closures.RemoveRange(closures);
            var closedLeft = await db.Closures.AsNoTracking().Where(c => c.RootOrderId == order.RootOrderId && c.ReceiptId != original.Id).GroupBy(c => c.RootLineId)
                .Select(g => new { g.Key, Closed = g.Sum(c => c.ClosedBaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Closed, ct);
            foreach (var line in current.Lines.Where(l => l.IsStock && closures.Any(c => c.RootLineId == l.RootLineId)))
            {
                await commitments.ExpectAsync(new CommitmentRequest
                {
                    ItemId = line.ItemId!.Value, WarehouseId = line.WarehouseId!.Value, SourceType = PurchasingDocumentTypes.Order, SourceId = current.RootOrderId,
                    SourceLineKey = line.RootLineId.ToString(), SourceNumber = current.Number, Quantity = Math.Max(line.BaseQuantity - closedLeft.GetValueOrDefault(line.RootLineId), 0),
                    Date = line.ExpectedDate,
                }, ct);
            }
        }

        reversal.TotalValueBase = original.TotalValueBase;
    }
}

/// <summary>
/// The warehouse flows of receipts and returns tell their documents what moved (P10 listener, inside the step's transaction): a receipt's lines
/// get the quantities, batches, serials and values received (and rejected at inspection); a multi-step receipt posts when its flow completes; a
/// return's lines get the cost the goods left at.
/// </summary>
internal sealed class PurchasingFlowListener(PurchasingDbContext db, IDocumentLifecycle lifecycle, ReceiptService receipts) : IWarehouseFlowListener
{
    public bool Handles(string sourceType) => sourceType is PurchasingDocumentTypes.Receipt or PurchasingDocumentTypes.Return;

    public async Task OnStepCompletedAsync(WarehouseFlowStepCompleted step, CancellationToken ct)
    {
        if (step.SourceType == PurchasingDocumentTypes.Return)
        {
            var ret = await db.Returns.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == step.SourceId, ct);
            if (ret is null || !step.IsExternal)
            {
                return;
            }

            foreach (var moved in step.Lines)
            {
                var lineId = Guid.Parse(moved.SourceLineKey.Split('.')[0]);
                if (ret.Lines.FirstOrDefault(l => l.Id == lineId) is { } line)
                {
                    line.CostBase += moved.CostAmount;
                }
            }

            return;
        }

        var doc = await db.Receipts.Include(r => r.Lines).Include(r => r.Lots).FirstOrDefaultAsync(r => r.Id == step.SourceId, ct);
        if (doc is null)
        {
            return;
        }

        var posting = doc.Status == DocumentStatus.Posted;
        foreach (var moved in step.Lines)
        {
            if (doc.Lines.FirstOrDefault(l => l.Id.ToString() == moved.SourceLineKey) is not { } line)
            {
                continue;
            }

            if (step.Step == FlowStep.Inspect)
            {
                line.RejectedBaseQuantity += moved.RejectedBaseQuantity;
                continue;
            }

            if (!step.IsExternal)
            {
                continue;
            }

            line.ValueBase += moved.CostAmount;
            if (posting)
            {
                continue;
            }

            // A multi-step receipt: the receive step brings the real quantities, batches and serials.
            line.Quantity += moved.Quantity;
            line.BaseQuantity += moved.BaseQuantity;
            var lot = new ReceiptLot
            {
                DocumentId = doc.Id, LineId = line.Id, BatchNumber = moved.BatchNumber, ExpiryDate = moved.ExpiryDate, Quantity = moved.Quantity, BaseQuantity = moved.BaseQuantity,
                SerialNumbers = moved.SerialNumbers.Count == 0 ? null : string.Join('\n', moved.SerialNumbers),
            };
            if (moved.BatchNumber is not null || moved.SerialNumbers.Count > 0)
            {
                doc.Lots.Add(lot);
                db.ReceiptLots.Add(lot);
            }
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalValueBase = doc.Lines.Sum(l => l.ValueBase);
        if (!posting)
        {
            if (step.IsExternal)
            {
                // The flow accepts generously; the order's tolerance (or pu.receipts.overTolerance) decides, refusing the step.
                var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
                await receipts.CheckToleranceAsync(doc, order, ct);
            }

            await db.SaveChangesAsync(ct);
        }
    }

    public async Task OnFlowCompletedAsync(WarehouseFlowCompleted flow, CancellationToken ct)
    {
        if (flow.SourceType != PurchasingDocumentTypes.Receipt)
        {
            return;
        }

        var doc = await db.Receipts.AsNoTracking().FirstOrDefaultAsync(r => r.Id == flow.SourceId, ct);
        if (doc is { Status: DocumentStatus.Draft } && doc.FlowId == flow.FlowId)
        {
            // The goods are in: the receipt posts with what came (GRNI was posted by the receive steps under its identity).
            await lifecycle.PostForProcessAsync(doc.TypeKey, doc.Id, ct);
        }
    }

    public async Task OnFlowCancelledAsync(WarehouseFlowCancelled flow, CancellationToken ct)
    {
        if (flow.SourceType != PurchasingDocumentTypes.Receipt)
        {
            return;
        }

        var doc = await db.Receipts.Include(r => r.Lines).Include(r => r.Lots).FirstOrDefaultAsync(r => r.Id == flow.SourceId, ct);
        if (doc is { Status: DocumentStatus.Draft } && doc.FlowId == flow.FlowId)
        {
            // The warehouse cancelled the flow of a draft: it can be edited and sent again.
            doc.FlowId = null;
            foreach (var line in doc.Lines.Where(l => l.IsStock))
            {
                line.Quantity = line.BaseQuantity = line.ValueBase = line.RejectedBaseQuantity = 0;
            }

            db.ReceiptLots.RemoveRange(doc.Lots);
            await db.SaveChangesAsync(ct);
        }
    }
}
