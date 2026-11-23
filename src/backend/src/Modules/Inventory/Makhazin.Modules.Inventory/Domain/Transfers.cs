using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>What a transfer's closing receipt does with what never arrived (P10).</summary>
public enum TransitShortageMode
{
    /// <summary>Written off at its cost: Inventory differences against Inventory (the default).</summary>
    WriteOff,

    /// <summary>Moved to the destination's Damaged location (no value change) to be investigated or claimed from the carrier.</summary>
    MoveToDamaged,
}

/// <summary>
/// A transfer between two warehouses of one company (P10, SPEC §5.3 "تحويل بين مخزنين"). Posting ships it: directly into the destination, or into
/// the source warehouse's In Transit location when the warehouses are distant (another branch, or a warehouse set to transit transfers); the
/// destination then receives it in one or more receipts, the last of which may close it short. Cost is per company, so value never changes;
/// warehouses of two branches get a branch reclassification of the inventory account (ADR 0011 §2).
/// </summary>
public sealed class StockTransfer : Document
{
    public Guid FromWarehouseId { get; set; }
    public Guid ToWarehouseId { get; set; }

    /// <summary>The destination warehouse's branch (the receipt posts there).</summary>
    public Guid ToBranchId { get; set; }

    public bool UseInTransit { get; set; }

    /// <summary>The request it was made from (Copy From), if any.</summary>
    public Guid? TransferRequestId { get; set; }

    public string? Description { get; set; }
    public decimal TotalQuantity { get; set; }

    /// <summary>The cost shipped (positive, base currency): a sensitive field.</summary>
    public decimal TotalCost { get; set; }

    public List<StockTransferLine> Lines { get; set; } = [];

    public void Renumber()
    {
        for (var i = 0; i < Lines.Count; i++)
        {
            Lines[i].LineNo = i + 1;
        }
    }
}

public sealed class StockTransferLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }

    /// <summary>Null: by the issue rule (bins and batches, FEFO for items with expiry).</summary>
    public Guid? FromLocationId { get; set; }

    /// <summary>Null: the destination's default location.</summary>
    public Guid? ToLocationId { get; set; }

    /// <summary>Null on a batch item: by the issue rule.</summary>
    public string? BatchNumber { get; set; }

    public string? SerialNumbers { get; set; }

    /// <summary>The request line it was copied from.</summary>
    public Guid? RequestLineId { get; set; }

    public string? Description { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

/// <summary>A receipt of an in-transit transfer at its destination (several per transfer; the closing one ends it).</summary>
public sealed class TransferReceipt : Entity, IHasTimestamps
{
    public Guid TransferId { get; set; }
    public int Sequence { get; set; }
    public DateOnly Date { get; set; }

    /// <summary>The last receipt: what did not arrive was written off or moved to Damaged (<see cref="TransitShortageMode"/>).</summary>
    public bool ClosesTransfer { get; set; }

    public TransitShortageMode? ShortageMode { get; set; }
    public string? Notes { get; set; }
    public List<TransferReceiptLine> Lines { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public sealed class TransferReceiptLine : Entity
{
    public Guid ReceiptId { get; set; }
    public Guid TransferLineId { get; set; }

    /// <summary>Received (base units).</summary>
    public decimal BaseQuantity { get; set; }

    /// <summary>Never arrived, on the closing receipt (base units).</summary>
    public decimal ShortBaseQuantity { get; set; }

    public string? SerialNumbers { get; set; }
    public Guid? ToLocationId { get; set; }
}

/// <summary>Where a transfer request came from.</summary>
public enum TransferRequestOrigin
{
    Manual,

    /// <summary>A replenishment suggestion (P10 min / max).</summary>
    Replenishment,
}

/// <summary>
/// A transfer request (P10, SPEC §5.3 "طلب تحويل"): the requesting warehouse asks the supplying one for goods, through the P3 approval rules.
/// Posting releases it (numbered); transfers copy from released requests up to what remains of each line (document links).
/// </summary>
public sealed class TransferRequest : Document
{
    /// <summary>The supplying warehouse.</summary>
    public Guid FromWarehouseId { get; set; }

    /// <summary>The requesting warehouse (its branch is the request's).</summary>
    public Guid ToWarehouseId { get; set; }

    public DateOnly? NeededBy { get; set; }
    public string? Reason { get; set; }
    public string? Description { get; set; }
    public TransferRequestOrigin Origin { get; set; }
    public decimal TotalQuantity { get; set; }

    /// <summary>The value at the items' current cost, for approval rules (a sensitive field).</summary>
    public decimal EstimatedCost { get; set; }

    public List<TransferRequestLine> Lines { get; set; } = [];
}

public sealed class TransferRequestLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public Guid? SuggestionId { get; set; }
    public string? Description { get; set; }
}
