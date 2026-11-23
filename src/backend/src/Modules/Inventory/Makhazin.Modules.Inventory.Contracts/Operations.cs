namespace Makhazin.Modules.Inventory.Contracts;

// ------------------------------------------------------------------------------------------------
// P10 (ADR 0011): the contracts of the inventory operations for P11 (purchasing), P12 (sales) and P13 (POS).
//   IWarehouseFlows        multi-step receipts and deliveries driven by a source document, with IWarehouseFlowListener callbacks
//   IStockCommitments      reservations (sales orders) and expected receipts (purchase orders, transfers in transit)
//   IIssueRules            FEFO / FIFO batch allocation for every outflow, expired batches blocked
//   IScanResolver          one scan (EAN/UPC, in-store barcode, scale label, GS1 element string, QR payload) to item, unit, batch, serial
//   IReplenishmentTarget   implemented by P11: replenishment suggestions become purchase requests
//   ILabelPriceSource      implemented by P12: the price printed on shelf labels
// Inventory knows nothing of the source modules: they call these contracts and register the listeners and targets.
// ------------------------------------------------------------------------------------------------

/// <summary>Which way a warehouse flow moves goods.</summary>
public enum FlowDirection
{
    /// <summary>A receipt: Receive (into Receiving) → Inspect (Receiving → Quality, rejects to Damaged) → Put away (to stock).</summary>
    Inbound,

    /// <summary>A delivery: Pick (stock → Packing or Output) → Pack (Packing → Output) → Ship (out).</summary>
    Outbound,
}

/// <summary>The steps of the flows (SPEC §5.2 "استلام ← فحص ← تخزين، أو تجهيز ← تغليف ← شحن").</summary>
public enum FlowStep
{
    Receive,
    Inspect,
    PutAway,
    Pick,
    Pack,
    Ship,
}

public enum FlowStatus
{
    /// <summary>Created, nothing moved yet.</summary>
    Open,

    InProgress,

    /// <summary>Every line received (or shipped) in full or closed, and nothing waiting between steps.</summary>
    Done,

    Cancelled,
}

/// <summary>The steps of a flow and the locations each one moves between.</summary>
public static class FlowSteps
{
    public static IReadOnlyList<FlowStep> For(FlowDirection direction, int steps) => (direction, Math.Clamp(steps, 1, 3)) switch
    {
        (FlowDirection.Inbound, 1) => [FlowStep.Receive],
        (FlowDirection.Inbound, 2) => [FlowStep.Receive, FlowStep.PutAway],
        (FlowDirection.Inbound, _) => [FlowStep.Receive, FlowStep.Inspect, FlowStep.PutAway],
        (FlowDirection.Outbound, 1) => [FlowStep.Ship],
        (FlowDirection.Outbound, 2) => [FlowStep.Pick, FlowStep.Ship],
        _ => [FlowStep.Pick, FlowStep.Pack, FlowStep.Ship],
    };

    /// <summary>The steps that move goods in from outside or out to the customer: they carry the value (and the source's journal entry).</summary>
    public static bool IsExternal(FlowStep step) => step is FlowStep.Receive or FlowStep.Ship;

    /// <summary>
    /// Where a step takes goods from and puts them (null: outside the warehouse, or the stock locations — default and bins).
    /// </summary>
    public static (LocationKind? From, LocationKind? To) Locations(FlowDirection direction, int steps, FlowStep step) => (direction, Math.Clamp(steps, 1, 3), step) switch
    {
        (FlowDirection.Inbound, 1, FlowStep.Receive) => (null, null),
        (FlowDirection.Inbound, _, FlowStep.Receive) => (null, LocationKind.Receiving),
        (FlowDirection.Inbound, 3, FlowStep.Inspect) => (LocationKind.Receiving, LocationKind.Quality),
        (FlowDirection.Inbound, 2, FlowStep.PutAway) => (LocationKind.Receiving, null),
        (FlowDirection.Inbound, 3, FlowStep.PutAway) => (LocationKind.Quality, null),
        (FlowDirection.Outbound, 1, FlowStep.Ship) => (null, null),
        (FlowDirection.Outbound, 2, FlowStep.Pick) => (null, LocationKind.Output),
        (FlowDirection.Outbound, 3, FlowStep.Pick) => (null, LocationKind.Packing),
        (FlowDirection.Outbound, 3, FlowStep.Pack) => (LocationKind.Packing, LocationKind.Output),
        (FlowDirection.Outbound, _, FlowStep.Ship) => (LocationKind.Output, null),
        _ => throw new ArgumentOutOfRangeException(nameof(step), step, "The step is not part of this flow."),
    };
}

/// <summary>A reservation or an expected receipt of another document's line (P12 sales order line, P11 purchase order line).</summary>
public sealed record CommitmentRef(string SourceType, Guid SourceId, string SourceLineKey);

/// <summary>One line of a flow: what the source expects to receive or ship, and how the external step values and posts it.</summary>
public sealed record FlowLineRequest
{
    /// <summary>The source's line id; the listener's notifications and the stock entries carry it.</summary>
    public required string SourceLineKey { get; init; }

    public required Guid ItemId { get; init; }

    /// <summary>The source line's unit; null is the base unit.</summary>
    public Guid? UnitId { get; init; }

    /// <summary>The expected quantity in <see cref="UnitId"/>.</summary>
    public required decimal Quantity { get; init; }

    /// <summary>Known in advance (a vendor's advance shipping notice, a return of a known batch); otherwise captured at the receive or pick step.</summary>
    public string? BatchNumber { get; init; }

    public DateOnly? ProductionDate { get; init; }
    public DateOnly? ExpiryDate { get; init; }
    public IReadOnlyList<string>? SerialNumbers { get; init; }

    /// <summary>Inbound: the bin to put away to (null: the default location). Outbound: the location to pick from (null: by the issue rule).</summary>
    public Guid? LocationId { get; init; }

    /// <summary>Inbound: the cost per <see cref="UnitId"/> in base currency (convert foreign prices at the document's rate). Not needed with <see cref="AppliesToEntryId"/>.</summary>
    public decimal? UnitCost { get; init; }

    /// <summary>Null: <c>Purchase</c> inbound, <c>Sale</c> outbound (a P12 return is <c>SaleReturn</c> inbound, a P11 return <c>PurchaseReturn</c> outbound).</summary>
    public StockMovementKind? Kind { get; init; }

    /// <summary>A return at the cost of an earlier entry (the delivery, the receipt).</summary>
    public Guid? AppliesToEntryId { get; init; }

    /// <summary>The counter account of the external step (<c>grni</c> for a receipt, <c>cogs</c> for a delivery), or <see cref="CounterAccountId"/>.</summary>
    public string? CounterPurpose { get; init; }

    public Guid? CounterAccountId { get; init; }
    public Guid? PartnerGroupId { get; init; }
    public Guid? CostCenterId { get; init; }
    public Guid? ProjectId { get; init; }
    public Guid? SalesRepId { get; init; }

    /// <summary>Outbound: the reservation consumed as the line ships. Inbound: the expected receipt consumed as it is received.</summary>
    public CommitmentRef? Commitment { get; init; }

    public string? Description { get; init; }
}

/// <summary>A flow a source document starts (P11 goods receipt, P12 delivery, returns).</summary>
public sealed record FlowRequest
{
    public required Guid WarehouseId { get; init; }
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }
    public string? SourceNumber { get; init; }

    /// <summary>The source document's branch (rule R6): the counter lines of the external step post there. Null: the warehouse's branch.</summary>
    public Guid? BranchId { get; init; }

    /// <summary>The vendor or customer: on every stock entry of the external step (batch traceability, recalls).</summary>
    public Guid? PartnerId { get; init; }

    public DateOnly? ScheduledDate { get; init; }

    /// <summary>1, 2 or 3; null takes the warehouse's receipt or delivery steps.</summary>
    public int? Steps { get; init; }

    /// <summary>How much more than expected may be received, in percent (P11's over-receipt tolerance).</summary>
    public decimal OverReceiptPercent { get; init; }

    public string? Description { get; init; }
    public required IReadOnlyList<FlowLineRequest> Lines { get; init; }

    /// <summary>
    /// One call for a one-step flow: create it and receive (or ship) every line in full on this date, with the lines' batches and serials
    /// (FEFO for batches not given on a delivery). Refused for a flow of more steps.
    /// </summary>
    public DateOnly? CompleteOn { get; init; }

    /// <summary>
    /// The rule R8 policy of the step that <see cref="CompleteOn"/> runs. <see cref="NegativeStockPolicy.Allow"/> (P13: a sale made offline and
    /// synced later is never refused for stock) ships what is short from the default location, and a batch item's shortage from the batch asked
    /// for, else the last batch FEFO took, else the item's latest batch; serials must still be in stock.
    /// </summary>
    public NegativeStockPolicy NegativeStock { get; init; } = NegativeStockPolicy.Default;
}

/// <summary>What one step moves for a line. The quantity is in the line's unit.</summary>
public sealed record FlowStepLine
{
    /// <summary>The flow line, or the source's line key.</summary>
    public Guid? LineId { get; init; }

    public string? SourceLineKey { get; init; }

    /// <summary>The quantity moved (for an inspection: the accepted quantity).</summary>
    public required decimal Quantity { get; init; }

    /// <summary>Inspect only: the quantity rejected, moved to the Damaged location.</summary>
    public decimal RejectedQuantity { get; init; }

    /// <summary>Receive: the batch received (with its dates when it is new). Later steps: which batch to move (null: in the order received).</summary>
    public string? BatchNumber { get; init; }

    public DateOnly? ProductionDate { get; init; }
    public DateOnly? ExpiryDate { get; init; }

    /// <summary>Serial items: the serials moved (null on later steps: in the order received or picked).</summary>
    public IReadOnlyList<string>? SerialNumbers { get; init; }

    /// <summary>Inspect only: the serials rejected.</summary>
    public IReadOnlyList<string>? RejectedSerials { get; init; }

    /// <summary>Put away: the bin (null: the line's or the default location). Pick and one-step ship: the location to take from (null: by the issue rule).</summary>
    public Guid? LocationId { get; init; }
}

public sealed record FlowStepRequest
{
    public required Guid FlowId { get; init; }
    public required FlowStep Step { get; init; }
    public required DateOnly Date { get; init; }

    /// <summary>Null: everything waiting for the step (receive: what is still expected, with the lines' batches and serials; pick: by the issue rule).</summary>
    public IReadOnlyList<FlowStepLine>? Lines { get; init; }

    /// <summary>The first step only: nothing more will come (a short receipt or delivery). The rest of each line is dropped.</summary>
    public bool Close { get; init; }

    public string? Notes { get; init; }
}

/// <summary>Where goods of a line are between steps.</summary>
public sealed record FlowPosition(Guid LocationId, LocationKind LocationKind, string? BatchNumber, DateOnly? ExpiryDate, string? SerialNumber, decimal BaseQuantity);

/// <summary>A line of a flow and how far it went, in base units.</summary>
public sealed record FlowLineInfo(
    Guid Id,
    int LineNo,
    string SourceLineKey,
    Guid ItemId,
    Guid UnitId,
    decimal Quantity,
    decimal BaseQuantity,
    string? BatchNumber,
    DateOnly? ExpiryDate,
    IReadOnlyList<string> SerialNumbers,
    decimal Received,
    decimal Accepted,
    decimal Rejected,
    decimal Stored,
    decimal Picked,
    decimal Packed,
    decimal Shipped,
    bool IsClosed,
    IReadOnlyList<FlowPosition> Positions);

public sealed record FlowInfo(
    Guid Id,
    string Number,
    FlowDirection Direction,
    FlowStatus Status,
    Guid CompanyId,
    Guid BranchId,
    Guid WarehouseId,
    int Steps,
    IReadOnlyList<FlowStep> StepList,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    Guid? PartnerId,
    DateOnly? ScheduledDate,
    string? Description,
    IReadOnlyList<FlowLineInfo> Lines,
    DateTimeOffset CreatedAt,
    DateTimeOffset? CompletedAt);

/// <summary>What a step moved for one line: base units, the line's unit, batches, serials, locations and (external steps) the cost.</summary>
public sealed record FlowMovedLine(
    Guid LineId,
    string SourceLineKey,
    Guid ItemId,
    Guid UnitId,
    decimal BaseQuantity,
    decimal Quantity,
    decimal RejectedBaseQuantity,
    string? BatchNumber,
    DateOnly? ExpiryDate,
    IReadOnlyList<string> SerialNumbers,
    Guid? FromLocationId,
    Guid? ToLocationId,
    decimal CostAmount,
    IReadOnlyList<Guid> EntryIds);

/// <summary>
/// A step was done. On Receive and Ship (<see cref="IsExternal"/>) the stock entries and the journal entry were posted under the source's
/// identity (source type, id and number, step <see cref="StockStep"/>): Inventory against the line's counter purpose (<c>grni</c>,
/// <c>cogs</c>). The other steps move stock inside the warehouse under the flow's identity, with no value change.
/// </summary>
public sealed record WarehouseFlowStepCompleted(
    Guid FlowId,
    string FlowNumber,
    FlowDirection Direction,
    FlowStep Step,
    int Sequence,
    DateOnly Date,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    Guid WarehouseId,
    bool IsExternal,
    string StockSourceType,
    Guid StockSourceId,
    string StockStep,
    IReadOnlyList<FlowMovedLine> Lines,
    bool FlowCompleted);

/// <summary>A line's final quantities when its flow is done (base units).</summary>
public sealed record FlowCompletedLine(string SourceLineKey, Guid ItemId, decimal ExpectedBaseQuantity, decimal ReceivedOrShippedBaseQuantity, decimal RejectedBaseQuantity,
    decimal StoredBaseQuantity, bool WasClosedShort);

public sealed record WarehouseFlowCompleted(Guid FlowId, string FlowNumber, FlowDirection Direction, string SourceType, Guid SourceId, string? SourceNumber, DateOnly Date,
    IReadOnlyList<FlowCompletedLine> Lines);

public sealed record WarehouseFlowCancelled(Guid FlowId, string FlowNumber, FlowDirection Direction, string SourceType, Guid SourceId, string? SourceNumber, bool Reversed);

/// <summary>
/// The warehouse flow engine (SPEC §5.2, ADR 0011). A source document creates a flow through it; storekeepers run the steps (screens,
/// scanners); every movement goes through the stock ledger. Each call runs in the caller's transaction when there is one, else in its own.
/// Works whatever the plan, like the stock ledger.
/// </summary>
public interface IWarehouseFlows
{
    /// <summary>A receipt flow in the warehouse's receipt steps (or <see cref="FlowRequest.Steps"/>). Fails with <c>INV_FLOW_EXISTS</c> for a source that has an open flow in the warehouse.</summary>
    Task<FlowInfo> CreateInboundAsync(FlowRequest request, CancellationToken ct = default);

    /// <summary>A delivery flow in the warehouse's delivery steps (or <see cref="FlowRequest.Steps"/>).</summary>
    Task<FlowInfo> CreateOutboundAsync(FlowRequest request, CancellationToken ct = default);

    /// <summary>
    /// Runs one step: checks it is the flow's, that the quantities are waiting for it, batches and serials (FEFO and expired batches on the
    /// way out), posts the movements and notifies the source's listener in the same transaction.
    /// </summary>
    Task<WarehouseFlowStepCompleted> ExecuteAsync(FlowStepRequest request, CancellationToken ct = default);

    Task<FlowInfo?> FindAsync(Guid flowId, CancellationToken ct = default);

    Task<IReadOnlyList<FlowInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);

    /// <summary>
    /// Cancels a flow: what was not moved is dropped. With <paramref name="reverseDone"/> every step done is reversed (latest first: the goods
    /// go back where they came from, the external step's journal and stock entries are mirrored) — what a source calls when it is cancelled.
    /// </summary>
    Task<FlowInfo> CancelAsync(Guid flowId, string reason, DateOnly date, bool reverseDone, CancellationToken ct = default);
}

/// <summary>
/// Implemented by a source module (P11, P12) and registered in its DI (<c>services.AddScoped&lt;IWarehouseFlowListener, ...&gt;()</c>). Called inside
/// the step's transaction: throwing refuses the step. Inventory never references the source module.
/// </summary>
public interface IWarehouseFlowListener
{
    bool Handles(string sourceType);

    Task OnStepCompletedAsync(WarehouseFlowStepCompleted step, CancellationToken ct);

    Task OnFlowCompletedAsync(WarehouseFlowCompleted flow, CancellationToken ct);

    Task OnFlowCancelledAsync(WarehouseFlowCancelled flow, CancellationToken ct) => Task.CompletedTask;
}

// ------------------------------------------------------------------------------------------------
// Reservations and expected receipts (SPEC §5.6: available = on hand − reserved + expected)
// ------------------------------------------------------------------------------------------------

public enum CommitmentKind
{
    /// <summary>Stock promised to a document (a P12 sales order line), consumed by its delivery.</summary>
    Reservation,

    /// <summary>Stock expected in (a P11 purchase order line, a transfer in transit), consumed by its receipt.</summary>
    Incoming,
}

public enum CommitmentStatus
{
    Open,
    Consumed,
    Released,
}

public sealed record CommitmentRequest
{
    public required Guid ItemId { get; init; }
    public required Guid WarehouseId { get; init; }
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }
    public required string SourceLineKey { get; init; }
    public string? SourceNumber { get; init; }

    /// <summary>The quantity the line commits in <see cref="UnitId"/> (null: base unit). Calling again sets it (idempotent per source line), it does not add.</summary>
    public required decimal Quantity { get; init; }

    public Guid? UnitId { get; init; }

    /// <summary>A reservation of one batch (null: any).</summary>
    public string? BatchNumber { get; init; }

    /// <summary>The expected or needed date.</summary>
    public DateOnly? Date { get; init; }

    /// <summary>Reservation: reserve what is available when it is less than asked (instead of failing with <c>INV_INSUFFICIENT_AVAILABLE</c>).</summary>
    public bool AllowPartial { get; init; }

    /// <summary>Reservation: count expected receipts as available (a backorder against a purchase order).</summary>
    public bool AgainstIncoming { get; init; }
}

public sealed record CommitmentInfo(Guid Id, CommitmentKind Kind, Guid CompanyId, Guid ItemId, Guid WarehouseId, Guid? BatchId, string SourceType, Guid SourceId,
    string SourceLineKey, string? SourceNumber, decimal Requested, decimal Quantity, decimal Consumed, CommitmentStatus Status, DateOnly? Date);

/// <summary>An item's availability in a warehouse, in base units: on hand in the default and bin locations, the open reservations and expected receipts.</summary>
public sealed record StockAvailability(Guid ItemId, Guid WarehouseId, decimal OnHand, decimal Reserved, decimal Incoming)
{
    /// <summary>On hand − reserved + incoming (SPEC §5.6).</summary>
    public decimal Available => OnHand - Reserved + Incoming;

    /// <summary>What can be promised from the shelf now: on hand − reserved.</summary>
    public decimal AvailableNow => OnHand - Reserved;
}

/// <summary>
/// The reservation and expectation register for P11 and P12. Reservations are checked against what is available under the item's lock
/// (the stock ledger's), so two orders cannot both reserve the last units. Saved at once, in the caller's transaction when there is one.
/// </summary>
public interface IStockCommitments
{
    /// <summary>Reserves (or re-sets) a line's quantity. Fails with <c>INV_INSUFFICIENT_AVAILABLE</c> unless <see cref="CommitmentRequest.AllowPartial"/>.</summary>
    Task<CommitmentInfo> ReserveAsync(CommitmentRequest request, CancellationToken ct = default);

    /// <summary>Records (or re-sets) a line's expected receipt.</summary>
    Task<CommitmentInfo> ExpectAsync(CommitmentRequest request, CancellationToken ct = default);

    /// <summary>Consumes part of a line's reservation or expectation (a delivery, a receipt); the rest stays open. Null when the line has none.</summary>
    Task<CommitmentInfo?> ConsumeAsync(CommitmentKind kind, string sourceType, Guid sourceId, string sourceLineKey, decimal baseQuantity, CancellationToken ct = default);

    /// <summary>Releases what is left of a source's commitments (one line, or all of them): the source was cancelled or closed.</summary>
    Task<int> ReleaseAsync(string sourceType, Guid sourceId, string? sourceLineKey = null, CancellationToken ct = default);

    Task<IReadOnlyList<CommitmentInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);

    Task<StockAvailability> AvailabilityAsync(Guid itemId, Guid warehouseId, CancellationToken ct = default);

    /// <summary>The availability of several items in a warehouse, read in one pass (a long document's lines); every item asked for is in the result.</summary>
    Task<IReadOnlyDictionary<Guid, StockAvailability>> AvailabilityManyAsync(IReadOnlyCollection<Guid> itemIds, Guid warehouseId, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Issue rules (SPEC §5.6: FEFO by default for items with expiry, expired batches never issued)
// ------------------------------------------------------------------------------------------------

/// <summary>Which batches leave first.</summary>
public enum IssuePolicy
{
    /// <summary>First expired, first out (the default for items with expiry).</summary>
    Fefo,

    /// <summary>First in, first out: the oldest batch (and bin stock) first (the default for other items).</summary>
    Fifo,
}

/// <summary>A part of an issue: a location and (batch items) a batch.</summary>
public sealed record IssueSlice(Guid LocationId, Guid? BatchId, string? BatchNumber, DateOnly? ExpiryDate, decimal Quantity);

public sealed record IssuePlan(IssuePolicy Policy, IReadOnlyList<IssueSlice> Slices, decimal Short);

/// <summary>
/// The issue rules of every outflow (picks, transfers, P12 deliveries, P13 sales): the item's policy (else the warehouse's, else FEFO for
/// items with expiry and FIFO for the others), expired batches skipped. A batch chosen by hand that the rule would not pick first needs
/// <c>sensitive.overrideIssueRule</c>.
/// </summary>
public interface IIssueRules
{
    Task<IssuePolicy> PolicyAsync(Guid itemId, Guid warehouseId, CancellationToken ct = default);

    /// <summary>The locations and batches to issue a base quantity from on <paramref name="date"/>, across the default and bin locations (or one location).</summary>
    Task<IssuePlan> AllocateAsync(Guid itemId, Guid warehouseId, decimal baseQuantity, DateOnly date, Guid? locationId = null, CancellationToken ct = default);

    /// <summary>
    /// Checks batches chosen by hand: not expired (<c>INV_BATCH_EXPIRED</c>), and the ones the rule would take first unless the user may
    /// override it (<c>INV_ISSUE_RULE</c>).
    /// </summary>
    Task CheckChoiceAsync(Guid itemId, Guid warehouseId, IReadOnlyList<(string BatchNumber, decimal BaseQuantity)> chosen, DateOnly date, Guid? locationId = null,
        CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Scanning (SPEC §5.9 "المسح شغال في كل مكان")
// ------------------------------------------------------------------------------------------------

/// <summary>What a scanned code matched, in the order the resolver tries them.</summary>
public enum ScanMatch
{
    /// <summary>A GS1 element string or a Makhazin QR payload: item (by GTIN or code) with batch, expiry, serial, count or weight.</summary>
    Gs1,

    /// <summary>A barcode of an item or one of its units (factory or in-store).</summary>
    Barcode,

    /// <summary>A scale label with an embedded weight or price (§5.8).</summary>
    ScaleLabel,

    /// <summary>The item's code typed or printed.</summary>
    ItemCode,

    /// <summary>A serial number on its own (an IMEI sticker).</summary>
    SerialNumber,
}

/// <summary>Narrows a scan: a serial or batch alone is looked up for this item.</summary>
public sealed record ScanContext(Guid? ItemId = null, Guid? WarehouseId = null);

/// <summary>
/// A resolved scan. <see cref="Quantity"/> is in <see cref="Unit"/> (1, or a GS1 count); <see cref="BaseQuantity"/> in the base unit (a
/// carton's 12 pieces, a label's weight; null for a price-embedded scale label, whose quantity P13 derives from the price).
/// <see cref="Price"/> is a price embedded in a scale label or a GS1 string.
/// </summary>
public sealed record ScanResult(
    ItemInfo Item,
    ItemUnitInfo Unit,
    string Code,
    ScanMatch Match,
    decimal Quantity,
    decimal? BaseQuantity,
    decimal? Price,
    string? BatchNumber,
    DateOnly? ExpiryDate,
    DateOnly? ProductionDate,
    string? SerialNumber,
    ScaleBarcodeReading? Scale,
    Gs1Reading? Gs1);

public interface IScanResolver
{
    /// <summary>Resolves a scanned or typed code; null when nothing matches. See <see cref="ScanMatch"/> for the order.</summary>
    Task<ScanResult?> ResolveAsync(string code, ScanContext? context = null, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Hooks the later phases implement
// ------------------------------------------------------------------------------------------------

/// <summary>A replenishment suggestion turned into demand for another module (P11 purchase requests).</summary>
public sealed record ReplenishmentDemand(Guid SuggestionId, Guid CompanyId, Guid BranchId, Guid WarehouseId, Guid ItemId, Guid UnitId, decimal BaseQuantity,
    Guid? PreferredVendorId, DateOnly? NeededBy);

public sealed record ReplenishmentTargetDocument(string DocumentType, Guid DocumentId, string? Number, IReadOnlyList<Guid> SuggestionIds);

/// <summary>
/// Implemented by P11: replenishment suggestions to buy become purchase requests (in the caller's transaction). Without an implementation
/// the suggestions stay recorded for a buyer to act on.
/// </summary>
public interface IReplenishmentTarget
{
    Task<IReadOnlyList<ReplenishmentTargetDocument>> CreatePurchaseRequestsAsync(IReadOnlyList<ReplenishmentDemand> demands, CancellationToken ct = default);
}

public sealed record LabelPriceKey(Guid ItemId, Guid UnitId);

public sealed record LabelPrice(decimal Price, string CurrencyCode, bool TaxInclusive = true);

public sealed record LabelPriceRequest(Guid CompanyId, Guid? BranchId, DateOnly Date, IReadOnlyList<LabelPriceKey> Items);

/// <summary>Implemented by P12 (price lists): the price a shelf label prints. Without one, labels print the price given with the request, or none.</summary>
public interface ILabelPriceSource
{
    Task<IReadOnlyDictionary<LabelPriceKey, LabelPrice>> PricesAsync(LabelPriceRequest request, CancellationToken ct = default);
}
