using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>What a count covers (SPEC §5.5: a full count, or a cycle count of item groups or locations).</summary>
public enum CountScope
{
    Full,
    ItemGroup,
    Category,
    Location,
    Items,
}

/// <summary>Where a count session stands inside its P3 draft: planned, counting (the snapshot is frozen), counted (variances computed).</summary>
public enum CountStage
{
    Planned,
    Counting,
    Counted,
}

/// <summary>
/// A stock count session (P10, SPEC §5.5 "جلسة جرد"): the book quantity is frozen per location, item, batch and serial when it starts; counters
/// scan or type what they find (several at a time, a line can be recounted); closing it computes the variances against the snapshot plus the
/// movements posted before each line was counted (ADR 0011 §3); it then goes through the P3 approval rules and posts the adjustment
/// (shortage: Inventory differences against Inventory; surplus: the reverse). A blind count never shows the book quantity to the counters.
/// </summary>
public sealed class StockCount : Document
{
    public Guid WarehouseId { get; set; }
    public CountScope Scope { get; set; }

    /// <summary>The groups, categories, locations or items counted (comma-separated ids); empty for a full count.</summary>
    public string? ScopeIds { get; set; }

    public bool IsBlind { get; set; }

    /// <summary>Lines nobody counted are found empty (a shortage of their whole book quantity); otherwise they are left as they are.</summary>
    public bool UncountedAsZero { get; set; } = true;

    public CountStage Stage { get; set; }
    public DateTimeOffset? SnapshotAt { get; set; }
    public DateTimeOffset? ClosedAt { get; set; }
    public string? Description { get; set; }

    // Totals computed when counting closes (base units; values at the current cost, sensitive).
    public int LineCount { get; set; }
    public int CountedLines { get; set; }
    public decimal ShortageQuantity { get; set; }
    public decimal SurplusQuantity { get; set; }
    public decimal ShortageValue { get; set; }
    public decimal SurplusValue { get; set; }

    public List<StockCountLine> Lines { get; set; } = [];

    public IReadOnlyList<Guid> ScopeIdList =>
        (ScopeIds ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Select(Guid.Parse).ToList();
}

/// <summary>
/// A line of a count: one location, item and batch (a serial item: its serials). <see cref="BookQuantity"/> is the frozen snapshot; the
/// counted, expected and variance columns are written when counting closes.
/// </summary>
public sealed class StockCountLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid LocationId { get; set; }
    public Guid ItemId { get; set; }
    public Guid? BatchId { get; set; }
    public string? BatchNumber { get; set; }
    public DateOnly? ProductionDate { get; set; }
    public DateOnly? ExpiryDate { get; set; }

    /// <summary>The book quantity when the count started (base units).</summary>
    public decimal BookQuantity { get; set; }

    /// <summary>Serial items: the serials in the location when the count started, one per line of text.</summary>
    public string? BookSerials { get; set; }

    /// <summary>False for a line a counter added (an item or batch found where the book had none).</summary>
    public bool InSnapshot { get; set; } = true;

    /// <summary>The count round: a recount starts the next one and the earlier entries no longer count.</summary>
    public int Round { get; set; } = 1;

    // Written when counting closes.
    public decimal? CountedQuantity { get; set; }
    public string? CountedSerials { get; set; }
    public DateTimeOffset? CountedAt { get; set; }
    public decimal ExpectedQuantity { get; set; }
    public string? ExpectedSerials { get; set; }
    public decimal VarianceQuantity { get; set; }
    public decimal UnitCost { get; set; }
    public decimal VarianceValue { get; set; }

    public static IReadOnlyList<string> Split(string? serials) => (serials ?? "").Split('\n', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
}

public enum CountEntryMode
{
    /// <summary>Adds to the line (a scan, a counter's partial count).</summary>
    Add,

    /// <summary>Sets the line's quantity for the round (typed by hand, or imported); later additions add to it.</summary>
    Set,
}

/// <summary>
/// One count of a line by a counter (append-only): several counters add their scans to the same line without overwriting each other. A
/// line's count in a round is the last <see cref="CountEntryMode.Set"/> entry (or zero) plus the <see cref="CountEntryMode.Add"/> entries after it.
/// </summary>
public sealed class StockCountEntry : Entity
{
    public Guid CountId { get; set; }
    public Guid LineId { get; set; }
    public int Round { get; set; }
    public CountEntryMode Mode { get; set; }
    public decimal BaseQuantity { get; set; }
    public string? SerialNumber { get; set; }

    /// <summary>The code scanned, when it was.</summary>
    public string? Code { get; set; }

    /// <summary><c>scan</c>, <c>manual</c> or <c>import</c>.</summary>
    public string Source { get; set; } = "manual";

    public DateTimeOffset CountedAt { get; set; }
    public Guid? CountedBy { get; set; }
}
