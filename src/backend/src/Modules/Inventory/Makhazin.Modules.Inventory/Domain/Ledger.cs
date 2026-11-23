using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>
/// A stock entry (item ledger entry): a quantity in or out of a location, in the base unit, signed (out is negative). The ledger is the
/// only source of truth for stock (rule R1): append-only (trigger and save guard), never changed. Its cost lives in its value entries.
/// The accounts and dimensions it posted with are kept so a later cost adjustment posts to the same accounts.
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class StockEntry : Entity
{
    public const string AppendOnlyTrigger = "TR_StockEntries_AppendOnly";

    /// <summary>The posting order (from the <c>inv.StockEntryNumbers</c> sequence, a range per posting): within a date, entries are costed in this order.</summary>
    public long EntryNumber { get; set; }

    public Guid CompanyId { get; set; }

    /// <summary>The warehouse's branch (rule R6).</summary>
    public Guid BranchId { get; set; }

    /// <summary>The document's branch, when it differs (a branch posting into another branch's warehouse).</summary>
    public Guid DocumentBranchId { get; set; }

    public Guid ItemId { get; set; }
    public Guid? ItemGroupId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid LocationId { get; set; }
    public Guid? BatchId { get; set; }
    public Guid? SerialId { get; set; }
    public DateOnly PostingDate { get; set; }
    public StockMovementKind Kind { get; set; }

    /// <summary>Base units, signed.</summary>
    public decimal Quantity { get; set; }

    /// <summary>The document's unit and quantity (positive), for display.</summary>
    public Guid UnitId { get; set; }

    public decimal DocumentQuantity { get; set; }

    /// <summary>The fixed cost application (a return at its delivery's cost, a reversal at the original cost, a transfer-in at its transfer-out).</summary>
    public Guid? AppliesToEntryId { get; set; }

    /// <summary>On a mirror entry: the entry it reverses.</summary>
    public Guid? ReversalOfId { get; set; }

    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string? SourceLineKey { get; set; }
    public string Step { get; set; } = "";
    public Guid InventoryAccountId { get; set; }
    public Guid? CounterAccountId { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
    public Guid? PartnerId { get; set; }
    public string? Description { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}

/// <summary>
/// A value entry: a cost amount of a stock entry in base currency, signed from the inventory's side (an issue's direct cost is negative).
/// Kept apart from the quantities so a cost can change later without touching them (late costs, adjustments). Every value entry is in
/// the general ledger at the same date and amount, which is why the valuation equals the inventory accounts. Append-only.
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class ValueEntry : Entity
{
    public const string AppendOnlyTrigger = "TR_ValueEntries_AppendOnly";

    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid ItemId { get; set; }
    public Guid? ItemGroupId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid StockEntryId { get; set; }

    /// <summary>The stock entry's date: the cost replay orders by it.</summary>
    public DateOnly EntryDate { get; set; }

    /// <summary>The general-ledger date of this amount.</summary>
    public DateOnly PostingDate { get; set; }

    public ValueEntryType Type { get; set; }

    /// <summary>The stock entry's quantity for the direct cost; zero for later amounts.</summary>
    public decimal Quantity { get; set; }

    public decimal CostAmount { get; set; }
    public Guid InventoryAccountId { get; set; }
    public Guid? CounterAccountId { get; set; }

    /// <summary>The journal source that carries the amount (the document, or the cost adjustment).</summary>
    public string SourceType { get; set; } = "";

    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public string Step { get; set; } = "";
    public Guid? ReversalOfId { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}

/// <summary>A batch / lot of an item (SPEC §5.1), with its production and expiry dates. The expiry alert remembers what it told.</summary>
public sealed class Batch : Entity, IHasTimestamps
{
    public Guid ItemId { get; set; }
    public string Number { get; set; } = "";
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public string? VendorBatchNumber { get; set; }
    public Guid? FirstEntryId { get; set; }

    /// <summary>The expiry alert sent for the batch: <see cref="ExpiryAlertLevel.Soon"/> once, <see cref="ExpiryAlertLevel.Expired"/> once.</summary>
    public ExpiryAlertLevel AlertLevel { get; set; }

    public DateOnly? AlertedOn { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public enum ExpiryAlertLevel
{
    None,
    Soon,
    Expired,
}

/// <summary>
/// A serial number of an item: one unit (SPEC §5.1). Where it is now is derived from the ledger (its last entry): it cannot be received
/// while in stock, nor issued when not. Rebuildable from the stock entries.
/// </summary>
[NotAudited]
public sealed class SerialNumber : Entity
{
    public Guid ItemId { get; set; }
    public string Number { get; set; } = "";
    public SerialStatus Status { get; set; }
    public Guid? CompanyId { get; set; }
    public Guid? WarehouseId { get; set; }
    public Guid? LocationId { get; set; }
    public Guid? BatchId { get; set; }
    public Guid? LastEntryId { get; set; }
    public DateOnly? ReceivedOn { get; set; }
    public DateOnly? IssuedOn { get; set; }
    public DateTimeOffset CreatedAt { get; set; }

    public SerialInfo ToInfo() => new(Id, ItemId, Number, Status, CompanyId, WarehouseId, LocationId, BatchId, LastEntryId, ReceivedOn, IssuedOn);
}

/// <summary>
/// The quantity on hand per location, item and batch: derived from the stock entries for speed, updated in the posting transaction and
/// rebuildable from the ledger (the integrity check compares them).
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class StockBalance : Entity
{
    public Guid CompanyId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid LocationId { get; set; }
    public Guid ItemId { get; set; }
    public Guid? BatchId { get; set; }
    public decimal Quantity { get; set; }
    public DateOnly LastDate { get; set; }
}

/// <summary>
/// The cost state of an item in a company (cost is per company, not per warehouse, in v1): the pool of the weighted average (or the
/// FIFO layers' total), the last unit cost (for issues below zero), and where the ledger stands. Derived and rebuildable; its row is the
/// lock every posting of the item takes, so postings of one item run one after the other.
/// </summary>
[NotAudited]
[SetBasedWrites]
public sealed class ItemCost : Entity
{
    public Guid CompanyId { get; set; }
    public Guid ItemId { get; set; }
    public CostingMethod Method { get; set; }

    /// <summary>What is in the pool (never below zero): the stock not owed to earlier issues.</summary>
    public decimal Quantity { get; set; }

    public decimal Value { get; set; }
    public decimal LastUnitCost { get; set; }
    public DateOnly? LastDate { get; set; }
    public long LastEntryNumber { get; set; }

    /// <summary>How many layers and deficits the item has in <see cref="CostLayer"/> (zero: the pool alone, no read needed).</summary>
    public int SliceCount { get; set; }

    /// <summary>Incremented on each change: a prepared posting made on an older version is refused.</summary>
    public long Version { get; set; }
}

public enum CostLayerKind
{
    /// <summary>A FIFO layer: what is left of a receipt.</summary>
    Layer,

    /// <summary>An issue that took the stock below zero, waiting for stock to cost it (its provisional value).</summary>
    Deficit,
}

/// <summary>The open FIFO layers and deficits of an item in a company, in order (derived, rebuildable by the cost replay).</summary>
[NotAudited]
[SetBasedWrites]
public sealed class CostLayer : Entity
{
    public Guid CompanyId { get; set; }
    public Guid ItemId { get; set; }
    public CostLayerKind Kind { get; set; }
    public int Sequence { get; set; }
    public Guid EntryId { get; set; }
    public decimal Quantity { get; set; }
    public decimal Value { get; set; }
}
