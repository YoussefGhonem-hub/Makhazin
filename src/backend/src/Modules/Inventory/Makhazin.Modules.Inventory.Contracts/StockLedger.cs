using Makhazin.Modules.Accounting.Contracts;

namespace Makhazin.Modules.Inventory.Contracts;

// ------------------------------------------------------------------------------------------------
// The stock ledger (SPEC §5, ADR 0010): append-only stock entries (quantities) and value entries (cost amounts, the Business
// Central model). Every stock change goes through IStockLedger inside the posting document's transaction (rule R4), in the
// prepare / record / reverse style of IPartnerLedger, ITreasuryPostings and ITaxLedger.
// ------------------------------------------------------------------------------------------------

public enum StockDirection
{
    In,
    Out,
}

/// <summary>What a movement is, for reports (SPEC §5.3). The direction and the cost come from the request, not from the kind.</summary>
public enum StockMovementKind
{
    Opening,
    Purchase,
    PurchaseReturn,
    Sale,
    SaleReturn,
    Transfer,
    CountAdjustment,
    Scrap,
    InternalIssue,
    Adjustment,
    Production,
    Consumption,
    Pos,
}

/// <summary>The kinds of cost amount of a stock entry (value entries).</summary>
public enum ValueEntryType
{
    /// <summary>The cost the entry was posted with.</summary>
    Direct,

    /// <summary>A vendor bill, freight or customs cost that arrived after the receipt (P11 landed cost).</summary>
    LateCost,

    /// <summary>A change of the value of stock on hand (reserved for an inventory revaluation document).</summary>
    Revaluation,

    /// <summary>The cost adjustment: an issue revalued after a back-dated posting, a late cost, a negative-stock resolution or a cancellation.</summary>
    Adjustment,

    /// <summary>What is left when the quantity reaches zero, so valuation and the ledger agree to the piaster.</summary>
    Rounding,
}

/// <summary>How a posting treats stock going below zero (rule R8).</summary>
public enum NegativeStockPolicy
{
    /// <summary>Blocked, unless the warehouse (or the company) allows negative stock and the current user holds <c>sensitive.sellNegativeStock</c>.</summary>
    Default,

    /// <summary>Allowed whatever the settings: a system posting that must not fail (P13 offline sales synced later).</summary>
    Allow,

    /// <summary>Always blocked.</summary>
    Block,
}

/// <summary>One stock movement of a document line. Quantities are positive; <see cref="Direction"/> says in or out.</summary>
public sealed record StockLineRequest
{
    /// <summary>The caller's line id, returned on the prepared line and the entries.</summary>
    public string? Key { get; init; }

    public required Guid ItemId { get; init; }
    public required Guid WarehouseId { get; init; }

    /// <summary>Null: the warehouse's default location.</summary>
    public Guid? LocationId { get; init; }

    public required StockDirection Direction { get; init; }

    /// <summary>In <see cref="UnitId"/> (positive).</summary>
    public required decimal Quantity { get; init; }

    /// <summary>The document's unit; null is the base unit.</summary>
    public Guid? UnitId { get; init; }

    public StockMovementKind Kind { get; init; } = StockMovementKind.Adjustment;

    /// <summary>Batch items: the batch. A new number on an inbound line creates the batch with the dates below.</summary>
    public string? BatchNumber { get; init; }

    public DateOnly? ProductionDate { get; init; }
    public DateOnly? ExpiryDate { get; init; }

    /// <summary>Serial items: one serial per base unit.</summary>
    public IReadOnlyList<string>? SerialNumbers { get; init; }

    /// <summary>Inbound at a given cost: per <see cref="UnitId"/>, in base currency (convert foreign prices at the document rate). Or <see cref="TotalCost"/>.</summary>
    public decimal? UnitCost { get; init; }

    /// <summary>Inbound at a given cost: the line's total in base currency (exact; preferred over <see cref="UnitCost"/>).</summary>
    public decimal? TotalCost { get; init; }

    /// <summary>
    /// Fixed cost application to an earlier stock entry: a sales return comes back at its delivery's cost, a purchase return leaves at
    /// its receipt's cost. Without it an outbound line leaves at the current cost (weighted average or FIFO layers).
    /// </summary>
    public Guid? AppliesToEntryId { get; init; }

    /// <summary>An inbound line valued at an outbound line of the same request (a transfer or a move between locations: no value change).</summary>
    public string? CostFromLineKey { get; init; }

    /// <summary>
    /// The counter account's purpose (<c>grni</c> for a receipt, <c>cogs</c> for a delivery, <c>scrap</c>...), resolved by the item's group;
    /// or <see cref="CounterAccountId"/>. With neither, the prepared posting carries only the inventory lines and the caller balances them.
    /// </summary>
    public string? CounterPurpose { get; init; }

    public Guid? CounterAccountId { get; init; }
    public Guid? PartnerGroupId { get; init; }
    public Guid? CostCenterId { get; init; }
    public Guid? ProjectId { get; init; }
    public Guid? SalesRepId { get; init; }

    /// <summary>The vendor or customer, kept on the entry for traceability (batch recall, P10).</summary>
    public Guid? PartnerId { get; init; }

    public string? Description { get; init; }

    /// <summary>Allows issuing an expired batch (scrap of expired goods, a return to the vendor).</summary>
    public bool AllowExpiredBatch { get; init; }
}

public sealed record StockPostingRequest
{
    public required Guid CompanyId { get; init; }

    /// <summary>The document's branch (rule R6); each line's entries carry their warehouse's branch.</summary>
    public required Guid BranchId { get; init; }

    public required DateOnly Date { get; init; }
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }
    public string? SourceNumber { get; init; }

    /// <summary>One source records each step once (a 3-step receipt posts receive, inspect and put away separately, P10).</summary>
    public string Step { get; init; } = "";

    public string? Description { get; init; }
    public required IReadOnlyList<StockLineRequest> Lines { get; init; }
    public NegativeStockPolicy NegativeStock { get; init; } = NegativeStockPolicy.Default;
}

/// <summary>A stock entry a prepared line will write (a serial line writes one per serial).</summary>
public sealed record PreparedStockEntry(Guid EntryId, Guid? BatchId, string? BatchNumber, string? SerialNumber, decimal Quantity, decimal CostAmount);

/// <summary>
/// A prepared line. <see cref="CostAmount"/> is positive, in base currency; <see cref="ShortQuantity"/> is the part of an outbound line that
/// took the stock below zero, valued at the last cost until stock arrives (then adjusted, ADR 0010).
/// </summary>
public sealed record PreparedStockLine(
    string? Key,
    Guid ItemId,
    Guid? ItemGroupId,
    Guid WarehouseId,
    Guid LocationId,
    Guid BranchId,
    StockDirection Direction,
    StockMovementKind Kind,
    Guid UnitId,
    decimal Quantity,
    decimal BaseQuantity,
    decimal CostAmount,
    decimal UnitCost,
    Guid InventoryAccountId,
    Guid? CounterAccountId,
    decimal ShortQuantity,
    IReadOnlyList<PreparedStockEntry> Entries);

/// <summary>
/// A posting ready to record: add <see cref="JournalLines"/> to the document's entry (Inventory against the counter accounts; only the
/// inventory side for lines without a counter, balanced by the caller with <see cref="CounterNetBase"/>), post it, then call
/// <see cref="IStockLedger.RecordAsync"/> in the same transaction. The item costs stay locked until the transaction ends.
/// </summary>
public sealed record PreparedStockPosting(StockPostingRequest Request, IReadOnlyList<PreparedStockLine> Lines, IReadOnlyList<JournalLineRequest> JournalLines)
{
    /// <summary>The inventory accounts' net change, debit-positive, in base currency.</summary>
    public decimal InventoryNetBase => Lines.Sum(l => l.Direction == StockDirection.In ? l.CostAmount : -l.CostAmount) + LateCosts.Sum(l => l.Amount);

    /// <summary>What the caller must post on its own counter lines (debit-positive) for the lines without a counter account.</summary>
    public decimal CounterNetBase => -Lines.Where(l => l.CounterAccountId is null).Sum(l => l.Direction == StockDirection.In ? l.CostAmount : -l.CostAmount)
                                     - LateCosts.Where(l => l.CounterAccountId is null).Sum(l => l.Amount);

    /// <summary>The cost of the outbound lines (a delivery's COGS), positive.</summary>
    public decimal OutboundCost => Lines.Where(l => l.Direction == StockDirection.Out).Sum(l => l.CostAmount);

    /// <summary>Internal: the item cost versions the plan was made on (a stale plan is refused).</summary>
    public IReadOnlyDictionary<Guid, long> Versions { get; init; } = new Dictionary<Guid, long>();

    /// <summary>Internal: late-cost lines of a cost-adjustment posting (empty for stock movements).</summary>
    public IReadOnlyList<PreparedLateCost> LateCosts { get; init; } = [];
}

/// <summary>A late cost spread on one inbound entry.</summary>
public sealed record PreparedLateCost(string? Key, Guid EntryId, Guid ItemId, Guid BranchId, decimal Amount, Guid InventoryAccountId, Guid? CounterAccountId);

/// <summary>One stock entry, as the ledger keeps it. <see cref="Quantity"/> and <see cref="CostAmount"/> are signed (out is negative).</summary>
public sealed record StockEntryInfo(
    Guid Id,
    long EntryNumber,
    DateOnly Date,
    Guid CompanyId,
    Guid BranchId,
    Guid ItemId,
    Guid WarehouseId,
    Guid LocationId,
    Guid? BatchId,
    string? BatchNumber,
    Guid? SerialId,
    string? SerialNumber,
    StockMovementKind Kind,
    decimal Quantity,
    Guid UnitId,
    decimal DocumentQuantity,
    decimal CostAmount,
    string SourceType,
    Guid SourceId,
    string? SourceNumber,
    string? SourceLineKey,
    string Step,
    Guid? AppliesToEntryId,
    Guid? ReversalOfId);

/// <summary>A cost adjustment the ledger posted itself (its own journal entry, source <see cref="InventorySourceTypes.CostAdjustment"/>).</summary>
public sealed record CostAdjustmentInfo(Guid StockEntryId, Guid ItemId, DateOnly Date, ValueEntryType Type, decimal Amount, Guid JournalSourceId);

public sealed record StockPostingResult(IReadOnlyList<StockEntryInfo> Entries, IReadOnlyList<CostAdjustmentInfo> Adjustments);

/// <summary>The source's stock entries are being cancelled (the caller reverses its own journal first).</summary>
public sealed record StockReversalRequest
{
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }

    /// <summary>One step only; null reverses every step not reversed yet.</summary>
    public string? Step { get; init; }

    public required DateOnly Date { get; init; }

    /// <summary>The reversing document, as passed to <see cref="IJournalPoster.ReverseAsync"/> (its mirror entry is checked).</summary>
    public string? ReversalSourceType { get; init; }

    public Guid? ReversalSourceId { get; init; }
    public string? ReversalSourceNumber { get; init; }
}

/// <summary>A late cost on received stock (P11: a bill above the receipt price, freight, customs). Positive increases the cost.</summary>
public sealed record CostAdjustmentLine
{
    public string? Key { get; init; }

    /// <summary>The receipt's stock entry; or the receipt by <see cref="ReceiptSourceType"/>, <see cref="ReceiptSourceId"/> and <see cref="ReceiptLineKey"/>.</summary>
    public Guid? EntryId { get; init; }

    public string? ReceiptSourceType { get; init; }
    public Guid? ReceiptSourceId { get; init; }
    public string? ReceiptLineKey { get; init; }

    /// <summary>In base currency, signed; spread over the receipt line's entries by quantity.</summary>
    public required decimal Amount { get; init; }

    /// <summary>The counter side (<c>grni</c>, a freight vendor's account...); with neither the caller balances the inventory line.</summary>
    public string? CounterPurpose { get; init; }

    public Guid? CounterAccountId { get; init; }
    public string? Description { get; init; }
}

public sealed record CostAdjustmentRequest
{
    public required Guid CompanyId { get; init; }
    public required Guid BranchId { get; init; }
    public required DateOnly Date { get; init; }
    public required string SourceType { get; init; }
    public required Guid SourceId { get; init; }
    public string? SourceNumber { get; init; }
    public string Step { get; init; } = "";
    public string? Description { get; init; }
    public required IReadOnlyList<CostAdjustmentLine> Lines { get; init; }
}

/// <summary>
/// The stock ledger. Call it inside the document's posting transaction (rule R4). Like the posting engine, it works whatever the plan.
/// Postings of one item in one company run one after the other (its cost row is locked from prepare to commit), so two issues cannot
/// both pass the stock check or corrupt the average cost.
/// </summary>
public interface IStockLedger
{
    /// <summary>
    /// Checks the lines (stockable active items, warehouse and location of the company, units and their decimals, batches and expiry,
    /// serials once in and once out, stock not below zero (rule R8, <c>INV_NEGATIVE_STOCK</c>)) and costs them: inbound at the given
    /// cost, outbound at the current cost (weighted average or FIFO layers, per company), fixed applications at the applied entry's cost.
    /// Builds the journal lines: Inventory (the item group's account) against the counter account of each line.
    /// </summary>
    Task<PreparedStockPosting> PrepareAsync(StockPostingRequest request, CancellationToken ct = default);

    /// <summary>
    /// A late cost on received stock: the inventory line (Inventory against the counter). When recorded, the part of the receipt already
    /// issued moves from Inventory to the issues' accounts (COGS for sales) in the cost adjustment entry, so Inventory carries the part
    /// still in stock (the P9 accounting table).
    /// </summary>
    Task<PreparedStockPosting> PrepareCostAdjustmentAsync(CostAdjustmentRequest request, CancellationToken ct = default);

    /// <summary>
    /// After the journal is posted: checks the entry against the prepared inventory lines (<c>INV_LEDGER_MISMATCH</c>), writes the stock and
    /// value entries, the batches and serials, the balances, and posts the cost adjustments the posting causes (back-dated, negative stock
    /// resolved, late cost) in their own entries. A source step records once (<c>INV_ALREADY_RECORDED</c>).
    /// </summary>
    Task<StockPostingResult> RecordAsync(PreparedStockPosting prepared, CancellationToken ct = default);

    /// <summary>
    /// The source is being cancelled: mirror entries at the original cost (fixed application), checked against the caller's reversed journal;
    /// reversing a receipt needs its stock (and its serials) still on hand. Cost differences since (adjustments, late costs) are posted in a
    /// cost adjustment entry.
    /// </summary>
    Task<StockPostingResult> ReverseAsync(StockReversalRequest request, CancellationToken ct = default);

    Task<IReadOnlyList<StockEntryInfo>> EntriesForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default);
}

public sealed record StockQuery
{
    public Guid? CompanyId { get; init; }
    public Guid? ItemId { get; init; }

    /// <summary>Several items in one query (P13: the items of a receipt); with <see cref="ItemId"/> both apply.</summary>
    public IReadOnlyCollection<Guid>? ItemIds { get; init; }

    public Guid? WarehouseId { get; init; }
    public Guid? LocationId { get; init; }
    public Guid? BatchId { get; init; }

    /// <summary>Null: now (from the balances); a date: from the ledger, up to and including it.</summary>
    public DateOnly? AsOf { get; init; }

    /// <summary>Only locations whose stock can be issued (default and bins).</summary>
    public bool AvailableOnly { get; init; }

    public bool IncludeZero { get; init; }
}

public sealed record StockBalanceInfo(Guid CompanyId, Guid ItemId, Guid WarehouseId, Guid LocationId, LocationKind LocationKind, Guid? BatchId, string? BatchNumber,
    DateOnly? ExpiryDate, decimal Quantity);

public sealed record BatchInfo(Guid Id, Guid ItemId, string Number, DateOnly? ProductionDate, DateOnly? ExpiryDate, string? VendorBatchNumber, decimal OnHand);

public enum SerialStatus
{
    InStock,
    Issued,
}

public sealed record SerialInfo(Guid Id, Guid ItemId, string Number, SerialStatus Status, Guid? CompanyId, Guid? WarehouseId, Guid? LocationId, Guid? BatchId,
    Guid? LastEntryId, DateOnly? ReceivedOn, DateOnly? IssuedOn);

/// <summary>An item's cost in a company (the weighted average, or the FIFO layers' total), from the value entries. A cost: show it with <c>sensitive.viewCost</c>.</summary>
public sealed record ItemCostInfo(Guid CompanyId, Guid ItemId, CostingMethod Method, decimal Quantity, decimal Value, decimal UnitCost, DateOnly? AsOf);

/// <summary>Stock on hand, batches, serials and costs for other modules (P10 counts and replenishment, P12 availability and margins).</summary>
public interface IStockQueries
{
    Task<IReadOnlyList<StockBalanceInfo>> OnHandAsync(StockQuery query, CancellationToken ct = default);

    /// <summary>
    /// Available in base units (SPEC §5.6, P10): on hand in the default and bin locations − open reservations + expected receipts (without them
    /// when <paramref name="includeIncoming"/> is false). For one location or batch: its stock less the reservations of that batch (no receipts).
    /// </summary>
    Task<decimal> AvailableAsync(Guid itemId, Guid warehouseId, Guid? locationId = null, Guid? batchId = null, bool includeIncoming = true, CancellationToken ct = default);

    Task<IReadOnlyList<BatchInfo>> BatchesAsync(Guid itemId, Guid? warehouseId = null, bool inStockOnly = false, CancellationToken ct = default);

    Task<BatchInfo?> FindBatchAsync(Guid itemId, string number, CancellationToken ct = default);

    Task<SerialInfo?> FindSerialAsync(Guid itemId, string number, CancellationToken ct = default);

    Task<IReadOnlyList<SerialInfo>> SerialsAsync(Guid itemId, Guid? warehouseId = null, bool inStockOnly = true, CancellationToken ct = default);

    /// <summary>FEFO: the batches of a warehouse to issue a base quantity from, on <paramref name="date"/> (expired ones skipped).</summary>
    Task<(IReadOnlyList<BatchAllocation> Allocations, decimal Short)> SuggestBatchesAsync(Guid itemId, Guid warehouseId, decimal baseQuantity, DateOnly date,
        Guid? locationId = null, CancellationToken ct = default);

    /// <summary>The item's cost in the company now (null) or as of a date.</summary>
    Task<ItemCostInfo> CostAsync(Guid companyId, Guid itemId, DateOnly? asOf = null, CancellationToken ct = default);
}
