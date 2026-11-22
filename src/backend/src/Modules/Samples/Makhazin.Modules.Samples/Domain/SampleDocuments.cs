using Makhazin.Modules.Core.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Samples.Domain;

/// <summary>
/// The demo document of the Samples module (P0 "hello module"): a request with priced lines. It uses
/// every part of the document framework (numbering, approvals by amount and discount, posting,
/// reversal, links, timeline, attachments) so the framework is tested before real modules exist.
/// </summary>
public sealed class SampleRequest : Document
{
    public const string Type = "samples.request";

    public string PartnerName { get; set; } = "";
    public decimal TotalAmount { get; set; }
    public decimal MaxDiscountPercent { get; set; }
    public List<SampleRequestLine> Lines { get; set; } = [];

    public void Recalculate()
    {
        for (var i = 0; i < Lines.Count; i++)
        {
            Lines[i].LineNo = i + 1;
            Lines[i].LineTotal = Math.Round(Lines[i].Quantity * Lines[i].UnitPrice * (1 - Lines[i].DiscountPercent / 100m), 2, MidpointRounding.AwayFromZero);
        }

        TotalAmount = Lines.Sum(l => l.LineTotal);
        MaxDiscountPercent = Lines.Count == 0 ? 0 : Lines.Max(l => l.DiscountPercent);
    }
}

public sealed class SampleRequestLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public string Description { get; set; } = "";
    public decimal Quantity { get; set; }
    public decimal UnitPrice { get; set; }
    public decimal DiscountPercent { get; set; }

    /// <summary>Only users with "view cost" see it (SPEC §4.1 field-level hiding).</summary>
    public decimal UnitCost { get; set; }
    public decimal LineTotal { get; set; }
}

/// <summary>Fulfils (part of) a request: made with Copy From, never taking more than what remains.</summary>
public sealed class SampleFulfilment : Document
{
    public const string Type = "samples.fulfilment";

    public Guid? SourceRequestId { get; set; }
    public List<SampleFulfilmentLine> Lines { get; set; } = [];
}

public sealed class SampleFulfilmentLine : Entity, IDocumentLine
{
    public Guid DocumentId { get; set; }
    public int LineNo { get; set; }
    public Guid? SourceLineId { get; set; }
    public string Description { get; set; } = "";
    public decimal Quantity { get; set; }
}
