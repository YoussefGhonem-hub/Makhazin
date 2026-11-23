using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>What a scrap document does with the goods.</summary>
public enum ScrapMode
{
    /// <summary>Written off: Scrap expense against Inventory.</summary>
    WriteOff,

    /// <summary>Moved to the warehouse's Damaged location (no value change), to be written off or returned later.</summary>
    MoveToDamaged,
}

/// <summary>Why stock is issued internally (SPEC §5.3 "صرف داخلي وعينات").</summary>
public enum InternalIssueKind
{
    InternalUse,
    Samples,
}

/// <summary>
/// A manual inventory document (P3): opening stock, scrap / damage, or internal issue and samples, one document type each. The lines
/// name items, units and quantities in one warehouse; posting goes through the stock ledger like every later stock document, and
/// cancelling posts the reversal at the original cost (ADR 0010).
/// </summary>
public sealed class InventoryDocument : Document
{
    public Guid WarehouseId { get; set; }
    public string? Description { get; set; }

    /// <summary>Scrap: write off or move to the Damaged location.</summary>
    public ScrapMode? ScrapMode { get; set; }

    public string? Reason { get; set; }

    /// <summary>Internal issue: why, the cost center (required, per line or here) and the expense account (null: the <c>internalConsumption</c> purpose).</summary>
    public InternalIssueKind? IssueKind { get; set; }

    public Guid? CostCenterId { get; set; }
    public Guid? ExpenseAccountId { get; set; }
    public Guid? ProjectId { get; set; }
    public string? RecipientName { get; set; }

    /// <summary>The cost posted (positive, base currency): a sensitive field.</summary>
    public decimal TotalCost { get; set; }

    public decimal TotalQuantity { get; set; }

    public List<InventoryDocumentLine> Lines { get; set; } = [];

    public void Renumber()
    {
        for (var i = 0; i < Lines.Count; i++)
        {
            Lines[i].LineNo = i + 1;
        }
    }
}

/// <summary>A line of a manual inventory document. Serial numbers are one per line of <see cref="SerialNumbers"/> (newline separated).</summary>
public sealed class InventoryDocumentLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid ItemId { get; set; }
    public Guid? LocationId { get; set; }
    public Guid UnitId { get; set; }
    public decimal Quantity { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }
    public string? SerialNumbers { get; set; }

    /// <summary>Opening stock: the cost per unit of the line, in base currency. Sensitive: only users with <c>sensitive.viewCost</c> see or set it.</summary>
    public decimal UnitCost { get; set; }

    public Guid? CostCenterId { get; set; }
    public Guid? ExpenseAccountId { get; set; }
    public string? Description { get; set; }

    public IReadOnlyList<string> Serials => (SerialNumbers ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public static class InventoryDocumentRules
{
    public static readonly string[] Types = [InventoryDocumentTypes.Opening, InventoryDocumentTypes.Scrap, InventoryDocumentTypes.InternalIssue];

    public static StockDirection Direction(string typeKey, ScrapMode? mode) => typeKey == InventoryDocumentTypes.Opening ? StockDirection.In : StockDirection.Out;

    public static StockMovementKind Kind(string typeKey) => typeKey switch
    {
        InventoryDocumentTypes.Opening => StockMovementKind.Opening,
        InventoryDocumentTypes.Scrap => StockMovementKind.Scrap,
        _ => StockMovementKind.InternalIssue,
    };

    /// <summary>
    /// The approval rule check of a scrap (SPEC §5.3 "باعتماد"): a document no rule stopped is approved in the same instant it was submitted
    /// (one-step posting, or a submit that found no rule); an approval rule's decision always comes later.
    /// </summary>
    public static bool WentThroughApproval(Document document) =>
        document.ApprovedAt is { } approved && document.SubmittedAt is { } submitted && approved > submitted;
}
