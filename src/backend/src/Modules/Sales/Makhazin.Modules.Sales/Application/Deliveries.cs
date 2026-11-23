using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>A delivery line: the order line it delivers, the quantity in the order line's unit, a batch or serials chosen by hand, the bin to pick from.</summary>
public sealed record SaveDeliveryLine(Guid OrderLineId, decimal Quantity, string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null, Guid? LocationId = null,
    Guid? Id = null);

public sealed record SaveDeliveryBody(DateOnly DocumentDate, IReadOnlyList<SaveDeliveryLine> Lines, string? ShippingAddress = null, string? Carrier = null,
    string? Description = null, string? Reference = null, string? Notes = null, string? RowVersion = null);

/// <summary>Copy From an order: its stock lines of one warehouse with what remains to deliver (or the given quantities, in the order line's unit).</summary>
public sealed record DeliveryFromOrderBody(DateOnly DocumentDate, Guid? WarehouseId = null, IReadOnlyList<CopyLine>? Lines = null, string? ShippingAddress = null,
    string? Carrier = null);

/// <summary>
/// Deliveries (SPEC §7 step 3 "كلي أو جزئي، والتشغيلات بتتاخد بـ FEFO"): copied from a released order up to what remains of each stock line,
/// in the order line's unit; batches are picked by FEFO by the warehouse flow (a batch chosen by hand is checked against the rule, expired ones
/// refused), serials as given or the oldest in stock. A delivery carries no prices (the storekeeper's document).
/// </summary>
public sealed class DeliveryService(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    SalesProgress progress,
    SalesReps reps,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    IWarehouseFlows flows,
    IStockCommitments commitments)
{
    public static void EnsureReleased(SalesOrder order)
    {
        if (order.Status != DocumentStatus.Posted || order.ReversalOfId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.SourceNotReleased, details: new { status = order.Status.ToString() });
        }
    }

    public async Task<Delivery> FromOrderAsync(SalesOrder order, DeliveryFromOrderBody r, CancellationToken ct)
    {
        EnsureReleased(order);
        var warehouse = r.WarehouseId ?? order.WarehouseId ?? order.Lines.FirstOrDefault(l => l.IsStock)?.WarehouseId
                        ?? throw ApiException.Validation("warehouseId", SalesErrorCodes.WarehouseRequired);
        var state = await progress.OrderLinesAsync(order.Lines.Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var items = await lookups.ItemsAsync(order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var picked = OrderService.Pick(order.Lines.Where(l => l.IsStock && l.WarehouseId == warehouse),
            l => l.BaseQuantity - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Delivered - (state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None).Closed,
            r.Lines, items);
        var doc = new Delivery { TypeKey = SalesDocumentTypes.Delivery, OrderId = order.Id, WarehouseId = warehouse };
        await ApplyAsync(doc, order, new SaveDeliveryBody(r.DocumentDate, picked.Select(p => new SaveDeliveryLine(p.Line.Id, p.Quantity)).ToList(), r.ShippingAddress, r.Carrier,
            Reference: order.Number), ct);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Deliveries.Add(doc);
        return doc;
    }

    public async Task ApplyAsync(Delivery doc, SalesOrder order, SaveDeliveryBody r, CancellationToken ct)
    {
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted);
        }

        EnsureReleased(order);
        await access.EnsureBranchAsync(order.BranchId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > SalesDocumentPricer.MaxLines)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        var items = await lookups.ItemsAsync(order.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        if (doc.WarehouseId == Guid.Empty)
        {
            doc.WarehouseId = order.Lines.FirstOrDefault(l => l.Id == r.Lines[0].OrderLineId)?.WarehouseId ?? order.WarehouseId ?? Guid.Empty;
        }

        var warehouse = await lookups.WarehouseAsync(doc.WarehouseId, order.CompanyId, ct);
        doc.FlowSteps = warehouse.DeliverySteps;
        doc.OrderId = order.Id;
        doc.CustomerId = order.CustomerId!.Value;
        doc.PartnerGroupId = order.PartnerGroupId;
        doc.SalesRepId = order.SalesRepId;
        doc.CompanyId = order.CompanyId;
        doc.BranchId = order.BranchId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = order.CurrencyCode;
        doc.ExchangeRate = order.ExchangeRate;
        doc.ShippingAddress = SalesText.Trim(r.ShippingAddress, 500);
        doc.Carrier = SalesText.Trim(r.Carrier, 200);
        doc.Description = SalesText.Trim(r.Description, 500) ?? order.Description;
        doc.Reference = SalesText.Trim(r.Reference, 100) ?? order.Number;
        doc.Notes = SalesText.Trim(r.Notes, 2000);

        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.DeliveryLines.RemoveRange(doc.Lines);
        db.DeliveryLots.RemoveRange(doc.Lots);
        doc.Lines = [];
        doc.Lots = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            var orderLine = order.Lines.FirstOrDefault(o => o.Id == l.OrderLineId) ?? throw ApiException.Validation(Field("orderLineId"), SalesErrorCodes.LineNotFound);
            if (!orderLine.IsStock || orderLine.ItemId is null)
            {
                throw ApiException.Validation(Field("orderLineId"), SalesErrorCodes.NotReturnable);
            }

            if (orderLine.WarehouseId != doc.WarehouseId)
            {
                throw ApiException.Validation(Field("orderLineId"), SalesErrorCodes.WarehouseNotFound);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var item = items[orderLine.ItemId.Value];
            var factor = item.Unit(orderLine.UnitId)?.Factor ?? 1m;
            var line = new DeliveryLine
            {
                Id = l.Id is { } keep && stored.ContainsKey(keep) ? keep : NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, OrderLineId = orderLine.Id, ItemId = item.Id,
                UnitId = orderLine.UnitId, Description = orderLine.Description, Quantity = l.Quantity, BaseQuantity = UnitConversion.ToBase(l.Quantity, factor, item.BaseUnit.Decimals),
                BatchNumber = TrackingNumbers.Normalize(l.BatchNumber), SerialNumbers = DocumentLines.Join(l.SerialNumbers), LocationId = l.LocationId,
            };
            if (line.BatchNumber is not null && item.Tracking != ItemTracking.Batch)
            {
                throw ApiException.Validation(Field("batchNumber"), InventoryErrorCodes.TrackingNotAllowed);
            }

            if (line.SerialNumbers is not null)
            {
                TrackingNumbers.CheckSerials(item.Tracking, line.BaseQuantity, line.Serials);
            }

            doc.Lines.Add(line);
            db.DeliveryLines.Add(line);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        await CheckRemainingAsync(doc, order, ct);
        await links.ClearLineLinksAsync(doc.Id, ct);
        foreach (var line in doc.Lines)
        {
            links.LinkLine(SalesDocumentTypes.Order, order.Id, line.OrderLineId, doc.TypeKey, doc.Id, line.Id, line.BaseQuantity);
        }

        links.Link(SalesDocumentTypes.Order, order.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
    }

    /// <summary>A line may take what remains of its order line: ordered − other deliveries (drafts too) − closed.</summary>
    public async Task CheckRemainingAsync(Delivery doc, SalesOrder order, CancellationToken ct)
    {
        var state = await progress.OrderLinesAsync(doc.Lines.Select(l => l.OrderLineId).ToList(), postedOnly: false, doc.Id, ct);
        foreach (var group in doc.Lines.GroupBy(l => l.OrderLineId))
        {
            var orderLine = order.Lines.First(l => l.Id == group.Key);
            var p = state.GetValueOrDefault(group.Key) ?? OrderLineProgress.None;
            var remaining = orderLine.BaseQuantity - p.Delivered - p.Closed;
            if (group.Sum(l => l.BaseQuantity) > remaining)
            {
                throw ApiException.Conflict(SalesErrorCodes.ExceedsRemaining, details: new { line = orderLine.LineNo, remaining, asked = group.Sum(l => l.BaseQuantity) });
            }
        }
    }

    /// <summary>
    /// What others reserved is not delivered (P10 reservations are advisory): each item's quantity must fit in on hand less the reservations of
    /// other documents. A short on hand itself is the stock ledger's to refuse (negative stock).
    /// </summary>
    public async Task CheckAvailableAsync(Guid orderId, Guid warehouseId, IEnumerable<(Guid ItemId, Guid OrderLineId, decimal BaseQuantity)> lines, CancellationToken ct)
    {
        var own = (await commitments.ForSourceAsync(SalesDocumentTypes.Order, orderId, ct)).Where(c => c.Kind == CommitmentKind.Reservation && c.Status == CommitmentStatus.Open)
            .GroupBy(c => c.ItemId).ToDictionary(g => g.Key, g => g.Sum(c => c.Quantity - c.Consumed));
        var byItem = lines.GroupBy(l => l.ItemId).ToList();
        var available = await commitments.AvailabilityManyAsync(byItem.Select(g => g.Key).ToList(), warehouseId, ct);
        foreach (var item in byItem)
        {
            var availability = available[item.Key];
            var others = availability.Reserved - own.GetValueOrDefault(item.Key);
            var need = item.Sum(l => l.BaseQuantity);
            if (others > 0 && need > availability.OnHand - others)
            {
                throw ApiException.Conflict(SalesErrorCodes.InsufficientAvailable, details: new { item = item.Key, need, onHand = availability.OnHand, reservedByOthers = others });
            }
        }
    }

    /// <summary>Sends a draft delivery of a 2- or 3-step warehouse to the warehouse: pick (FEFO), pack and ship; the flow posts it when it ships.</summary>
    public async Task<FlowInfo> StartFlowAsync(Delivery doc, CancellationToken ct)
    {
        doc.EnsureEditable();
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted);
        }

        if (doc.FlowSteps <= 1)
        {
            throw ApiException.Conflict(SalesErrorCodes.NotMultiStep, details: new { steps = doc.FlowSteps });
        }

        var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
        await CheckRemainingAsync(doc, order, ct);
        await CheckAvailableAsync(order.Id, doc.WarehouseId, doc.Lines.Select(l => (l.ItemId, l.OrderLineId, l.BaseQuantity)), ct);
        var flow = await flows.CreateOutboundAsync(await RequestAsync(doc, order, null, ct), ct);
        doc.FlowId = flow.Id;
        await db.SaveChangesAsync(ct);
        return flow;
    }

    /// <summary>The outbound flow of a delivery: each line consumes its order line's reservation as it ships; COGS against Inventory at the issue cost.</summary>
    public async Task<FlowRequest> RequestAsync(Delivery doc, SalesOrder order, DateOnly? completeOn, CancellationToken ct)
    {
        var dimension = await reps.DimensionOfAsync(doc.SalesRepId, ct);
        return new FlowRequest
        {
            WarehouseId = doc.WarehouseId, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.DisplayNumber, BranchId = doc.BranchId, PartnerId = doc.CustomerId,
            ScheduledDate = doc.DocumentDate, Steps = completeOn is null ? null : 1, CompleteOn = completeOn, Description = doc.Description,
            Lines = doc.Lines.OrderBy(l => l.LineNo).Select(l => new FlowLineRequest
            {
                SourceLineKey = l.Id.ToString(), ItemId = l.ItemId, UnitId = l.UnitId, Quantity = l.Quantity, BatchNumber = l.BatchNumber,
                SerialNumbers = l.Serials.Count == 0 ? null : l.Serials, LocationId = l.LocationId, Kind = StockMovementKind.Sale, CounterPurpose = PostingPurposes.CostOfGoodsSold,
                PartnerGroupId = doc.PartnerGroupId, SalesRepId = dimension, CostCenterId = order.Lines.FirstOrDefault(o => o.Id == l.OrderLineId)?.CostCenterId,
                Commitment = new CommitmentRef(SalesDocumentTypes.Order, order.Id, l.OrderLineId.ToString()), Description = l.Description,
            }).ToList(),
        };
    }
}

/// <summary>
/// Posting and cancelling deliveries. One step: the delivery ships through a one-step outbound flow (COGS against Inventory under the delivery's
/// identity, the reservations consumed); more steps: it posts when its flow completes, with what really shipped. Cancelling reverses the flow
/// (no invoice may be on it) and reserves the order's lines again.
/// </summary>
public sealed class DeliveryPosting(
    SalesDbContext db,
    DeliveryService deliveries,
    SalesSettingsService settings,
    SalesProgress progress,
    IWarehouseFlows flows,
    IStockCommitments commitments)
{
    public async Task PostAsync(Delivery doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
        DeliveryService.EnsureReleased(order);
        if (doc.FlowId is { } flowId)
        {
            var flow = await flows.FindAsync(flowId, ct);
            if (flow is not { Status: FlowStatus.Done })
            {
                throw ApiException.Conflict(SalesErrorCodes.DeliveryInWarehouseFlow, details: new { flow = flow?.Number, status = flow?.Status.ToString() });
            }
        }
        else
        {
            if (doc.FlowSteps > 1)
            {
                throw ApiException.Conflict(SalesErrorCodes.DeliveryInWarehouseFlow, "Send the delivery to the warehouse: its flow posts it when the goods ship.",
                    new { steps = doc.FlowSteps });
            }

            await deliveries.CheckRemainingAsync(doc, order, ct);
            await deliveries.CheckAvailableAsync(order.Id, doc.WarehouseId, doc.Lines.Select(l => (l.ItemId, l.OrderLineId, l.BaseQuantity)), ct);
            foreach (var line in doc.Lines)
            {
                line.CostBase = 0;
            }

            // One step: everything ships now (FEFO batches, the oldest serials); the listener records each line's cost and lots.
            var flow = await flows.CreateOutboundAsync(await deliveries.RequestAsync(doc, order, doc.DocumentDate, ct), ct);
            doc.FlowId = flow.Id;
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalCostBase = doc.Lines.Sum(l => l.CostBase);
    }

    private async Task ReverseAsync(Delivery reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Deliveries.AsNoTracking().Include(d => d.Lines).FirstAsync(d => d.Id == originalId, ct);
        var lineIds = original.Lines.Select(l => l.Id).ToList();
        if (await db.InvoiceLines.AnyAsync(l => l.DeliveryLineId != null && lineIds.Contains(l.DeliveryLineId.Value)
                                                  && db.Invoices.Any(i => i.Id == l.DocumentId && i.Status != DocumentStatus.Cancelled && i.ReversalOfId == null), ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.DeliveryInvoiced, "An invoice was made from the delivery: cancel it first.");
        }

        if (original.FlowId is { } flowId)
        {
            await flows.CancelAsync(flowId, $"إلغاء {original.Number} | Cancellation of {original.Number}", reversal.DocumentDate, reverseDone: true, ct);
        }

        reversal.TotalCostBase = original.TotalCostBase;

        // The goods are back on the shelf: the order's lines are reserved again for what remains to deliver.
        var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == original.OrderId, ct);
        if (order.Status != DocumentStatus.Posted || (await settings.GetAsync(order.CompanyId, ct)).Reservation == ReservationPolicy.None)
        {
            return;
        }

        var state = await progress.OrderLinesAsync(original.Lines.Select(l => l.OrderLineId).ToList(), postedOnly: true, original.Id, ct);
        foreach (var line in order.Lines.Where(l => original.Lines.Any(d => d.OrderLineId == l.Id)))
        {
            var p = state.GetValueOrDefault(line.Id) ?? OrderLineProgress.None;
            await commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = line.ItemId!.Value, WarehouseId = line.WarehouseId!.Value, SourceType = SalesDocumentTypes.Order, SourceId = order.Id, SourceLineKey = line.Id.ToString(),
                SourceNumber = order.Number, Quantity = Math.Max(line.BaseQuantity - p.Delivered - p.Closed, 0), AllowPartial = true,
            }, ct);
        }
    }
}

/// <summary>
/// The warehouse flows of deliveries, direct invoices and returns tell their documents what moved (P10 listener, inside the step's
/// transaction): a delivery's lines get their cost and lots, a multi-step one posts when its flow completes with what shipped; a direct invoice's
/// lines their cost; a return's lines the cost they came back at (the delivery's) and what inspection rejected, a multi-step one posting when done.
/// </summary>
internal sealed class SalesFlowListener(SalesDbContext db, IDocumentLifecycle lifecycle, IItemCatalog catalog) : IWarehouseFlowListener
{
    public bool Handles(string sourceType) =>
        sourceType is SalesDocumentTypes.Delivery or SalesDocumentTypes.Invoice or SalesDocumentTypes.PosSale or SalesDocumentTypes.Return;

    public async Task OnStepCompletedAsync(WarehouseFlowStepCompleted step, CancellationToken ct)
    {
        switch (step.SourceType)
        {
            case SalesDocumentTypes.Delivery:
                await DeliveryStepAsync(step, ct);
                break;
            case SalesDocumentTypes.Return:
                await ReturnStepAsync(step, ct);
                break;
            default:
                if (step.IsExternal && await db.Invoices.Include(i => i.Lines).FirstOrDefaultAsync(i => i.Id == step.SourceId, ct) is { } invoice)
                {
                    foreach (var moved in step.Lines)
                    {
                        if (invoice.Lines.FirstOrDefault(l => l.Id.ToString() == moved.SourceLineKey) is { } line)
                        {
                            line.CostBase += moved.CostAmount;
                            line.BatchNumber ??= moved.BatchNumber;
                            if (moved.SerialNumbers.Count > 0 && line.SerialNumbers is null)
                            {
                                line.SerialNumbers = string.Join('\n', moved.SerialNumbers);
                            }
                        }
                    }
                }

                break;
        }
    }

    private async Task DeliveryStepAsync(WarehouseFlowStepCompleted step, CancellationToken ct)
    {
        if (!step.IsExternal || await db.Deliveries.Include(d => d.Lines).Include(d => d.Lots).FirstOrDefaultAsync(d => d.Id == step.SourceId, ct) is not { } doc)
        {
            return;
        }

        foreach (var moved in step.Lines)
        {
            if (doc.Lines.FirstOrDefault(l => l.Id.ToString() == moved.SourceLineKey) is not { } line)
            {
                continue;
            }

            line.CostBase += moved.CostAmount;
            var lot = new DeliveryLot
            {
                DocumentId = doc.Id, LineId = line.Id, BatchNumber = moved.BatchNumber, ExpiryDate = moved.ExpiryDate,
                SerialNumbers = moved.SerialNumbers.Count == 0 ? null : string.Join('\n', moved.SerialNumbers), BaseQuantity = moved.BaseQuantity, CostBase = moved.CostAmount,
            };
            doc.Lots.Add(lot);
            db.DeliveryLots.Add(lot);
        }

        doc.TotalCostBase = doc.Lines.Sum(l => l.CostBase);
        if (doc.Status == DocumentStatus.Draft)
        {
            await db.SaveChangesAsync(ct);
        }
    }

    private async Task ReturnStepAsync(WarehouseFlowStepCompleted step, CancellationToken ct)
    {
        if (await db.Returns.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == step.SourceId, ct) is not { } doc)
        {
            return;
        }

        foreach (var moved in step.Lines)
        {
            var lineId = moved.SourceLineKey.Split('.')[0];
            if (doc.Lines.FirstOrDefault(l => l.Id.ToString("N") == lineId) is not { } line)
            {
                continue;
            }

            if (step.Step == FlowStep.Inspect)
            {
                line.RejectedBaseQuantity += moved.RejectedBaseQuantity;
            }
            else if (step.IsExternal)
            {
                line.CostBase += moved.CostAmount;
            }
        }

        doc.TotalCostBase = doc.Lines.Sum(l => l.CostBase);
        if (doc.Status == DocumentStatus.Draft)
        {
            await db.SaveChangesAsync(ct);
        }
    }

    public async Task OnFlowCompletedAsync(WarehouseFlowCompleted flow, CancellationToken ct)
    {
        if (flow.SourceType == SalesDocumentTypes.Delivery)
        {
            var doc = await db.Deliveries.Include(d => d.Lines).FirstOrDefaultAsync(d => d.Id == flow.SourceId, ct);
            if (doc is not { Status: DocumentStatus.Draft } || doc.FlowId != flow.FlowId)
            {
                return;
            }

            // What really shipped (a short pick closes a line): the delivery posts with it.
            var items = await catalog.FindManyAsync(doc.Lines.Select(l => l.ItemId), ct);
            foreach (var line in doc.Lines)
            {
                var done = flow.Lines.Where(l => l.SourceLineKey == line.Id.ToString()).Sum(l => l.ReceivedOrShippedBaseQuantity);
                var factor = items.TryGetValue(line.ItemId, out var item) ? item.Unit(line.UnitId)?.Factor ?? 1m : 1m;
                line.BaseQuantity = done;
                line.Quantity = Math.Round(done / factor, 6, MidpointRounding.AwayFromZero);
            }

            await db.SaveChangesAsync(ct);
            await lifecycle.PostForProcessAsync(doc.TypeKey, doc.Id, ct);
        }
        else if (flow.SourceType == SalesDocumentTypes.Return)
        {
            var doc = await db.Returns.AsNoTracking().FirstOrDefaultAsync(r => r.Id == flow.SourceId, ct);
            if (doc is { Status: DocumentStatus.Draft } && doc.FlowId == flow.FlowId)
            {
                // Inspected and put away (or set aside as damaged): the return posts and makes its credit note.
                await lifecycle.PostForProcessAsync(doc.TypeKey, doc.Id, ct);
            }
        }
    }

    public async Task OnFlowCancelledAsync(WarehouseFlowCancelled flow, CancellationToken ct)
    {
        if (flow.SourceType == SalesDocumentTypes.Delivery
            && await db.Deliveries.Include(d => d.Lines).Include(d => d.Lots).FirstOrDefaultAsync(d => d.Id == flow.SourceId, ct) is { Status: DocumentStatus.Draft } delivery
            && delivery.FlowId == flow.FlowId)
        {
            // The warehouse cancelled the flow of a draft: it can be edited and sent again.
            delivery.FlowId = null;
            foreach (var line in delivery.Lines)
            {
                line.CostBase = 0;
            }

            db.DeliveryLots.RemoveRange(delivery.Lots);
            await db.SaveChangesAsync(ct);
        }
        else if (flow.SourceType == SalesDocumentTypes.Return
                 && await db.Returns.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == flow.SourceId, ct) is { Status: DocumentStatus.Draft } ret
                 && ret.FlowId == flow.FlowId)
        {
            ret.FlowId = null;
            foreach (var line in ret.Lines)
            {
                line.CostBase = line.RejectedBaseQuantity = 0;
            }

            await db.SaveChangesAsync(ct);
        }
    }
}
