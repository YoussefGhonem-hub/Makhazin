using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>
/// A warehouse flow (P10, SPEC §5.2): the receipt or delivery task a source document (P11 goods receipt, P12 delivery, returns) starts in a
/// warehouse, run in 1, 2 or 3 steps by storekeepers. It is a warehouse task, not a P3 document: it is numbered from its own sequence
/// (<c>WR-</c> inbound, <c>WS-</c> outbound), changes while it runs, and every movement it makes is a stock ledger posting (ADR 0011 §1).
/// </summary>
public sealed class WarehouseFlow : Entity, IHasTimestamps, IHasRowVersion
{
    public const string ReceiptEntityType = InventorySourceTypes.WarehouseReceipt;
    public const string ShipmentEntityType = InventorySourceTypes.WarehouseShipment;

    public string Number { get; set; } = "";
    public FlowDirection Direction { get; set; }
    public FlowStatus Status { get; set; }
    public Guid CompanyId { get; set; }

    /// <summary>The source document's branch (the counter lines of the external step post there).</summary>
    public Guid BranchId { get; set; }

    public Guid WarehouseId { get; set; }

    /// <summary>1, 2 or 3, fixed when the flow is created.</summary>
    public int Steps { get; set; } = 1;

    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public Guid? PartnerId { get; set; }
    public DateOnly? ScheduledDate { get; set; }
    public decimal OverReceiptPercent { get; set; }
    public string? Description { get; set; }

    /// <summary>The next step execution's number (the stock ledger step of each execution is unique).</summary>
    public int NextSequence { get; set; } = 1;

    public DateTimeOffset? CompletedAt { get; set; }
    public DateTimeOffset? CancelledAt { get; set; }
    public string? CancellationReason { get; set; }

    public List<WarehouseFlowLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    /// <summary>The type key of the flow's own stock entries (the moves inside the warehouse).</summary>
    public string StockSourceType => Direction == FlowDirection.Inbound ? InventorySourceTypes.WarehouseReceipt : InventorySourceTypes.WarehouseShipment;

    public IReadOnlyList<FlowStep> StepList => FlowSteps.For(Direction, Steps);
}

/// <summary>
/// A line of a flow: what the source expects, how its external step is valued and posted, and how far it went (base units). The progress
/// columns are kept by the engine from the flow's moves.
/// </summary>
[SetBasedWrites]
public sealed class WarehouseFlowLine : Entity
{
    public Guid FlowId { get; set; }
    public int LineNo { get; set; }
    public string SourceLineKey { get; set; } = "";
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }

    /// <summary>Base units in one <see cref="UnitId"/>.</summary>
    public decimal Factor { get; set; } = 1m;

    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }

    /// <summary>Serials known in advance, one per line of text.</summary>
    public string? SerialNumbers { get; set; }

    public Guid? LocationId { get; set; }

    /// <summary>Inbound: the cost per <see cref="UnitId"/> in base currency (a sensitive field).</summary>
    public decimal? UnitCost { get; set; }

    public StockMovementKind Kind { get; set; }
    public Guid? AppliesToEntryId { get; set; }
    public string? CounterPurpose { get; set; }
    public Guid? CounterAccountId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid? CostCenterId { get; set; }
    public Guid? ProjectId { get; set; }
    public Guid? SalesRepId { get; set; }
    public string? CommitmentSourceType { get; set; }
    public Guid? CommitmentSourceId { get; set; }
    public string? CommitmentLineKey { get; set; }
    public string? Description { get; set; }

    // Progress (base units).
    public decimal Received { get; set; }
    public decimal Accepted { get; set; }
    public decimal Rejected { get; set; }
    public decimal Stored { get; set; }
    public decimal Picked { get; set; }
    public decimal Packed { get; set; }
    public decimal Shipped { get; set; }

    /// <summary>Closed short: nothing more will come for this line (the rest of its quantity is dropped).</summary>
    public bool IsClosed { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

/// <summary>
/// A move of a flow line between two of its stages (append-only): from outside (null) into Receiving, Receiving to Quality, Packing to Output,
/// to outside (null)... Where a line's goods are between steps is the sum of its moves into and out of each location; a serial moves on a row of
/// its own (quantity 1).
/// </summary>
[SetBasedWrites]
public sealed class WarehouseFlowMove : Entity
{
    public Guid FlowId { get; set; }
    public Guid LineId { get; set; }
    public int Sequence { get; set; }
    public FlowStep Step { get; set; }
    public Guid? FromLocationId { get; set; }
    public Guid? ToLocationId { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public string? SerialNumber { get; set; }
    public decimal BaseQuantity { get; set; }
    public DateOnly Date { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}

/// <summary>One execution of a step (its history): when, by whom, under which stock source and step it posted.</summary>
public sealed class WarehouseFlowExecution : Entity
{
    public Guid FlowId { get; set; }
    public int Sequence { get; set; }
    public FlowStep Step { get; set; }
    public DateOnly Date { get; set; }
    public string StockSourceType { get; set; } = "";
    public Guid StockSourceId { get; set; }
    public string StockStep { get; set; } = "";
    public bool Closed { get; set; }
    public bool IsReversal { get; set; }
    public string? Notes { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
}
