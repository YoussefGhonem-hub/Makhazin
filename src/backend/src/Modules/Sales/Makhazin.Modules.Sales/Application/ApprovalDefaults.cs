using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Sales.Contracts;

namespace Makhazin.Modules.Sales.Application;

/// <summary>
/// The approval rules every tenant starts with for the exceptions P12 can send for approval (ADR 0014 §17): the credit limit
/// (<c>creditExceeded</c>), a discount above the user's role limit (<c>discountAboveLimit</c>) and a price below the minimum
/// (<c>belowMinimum</c>), on every type whose facts raise them: quotations (discount, minimum price) and orders and invoices (all three).
/// <list type="bullet">
/// <item>SPEC §4.1: the Sales Manager approves (price lists, discounts, sales orders); an overdue step goes after 24 hours to the General
/// Manager, who approves documents above the limits, else to the account owner.</item>
/// <item>Priorities 10–12 win over the tenant's own rules (100 by default), such as amount thresholds.</item>
/// <item>The submitter never approves their own exception: a second person decides.</item>
/// <item>The company's settings still decide whether an exception is refused or sent for approval; these rules only route the approval.</item>
/// </list>
/// </summary>
internal static class SalesApprovalDefaults
{
    public const string CreditExceeded = "creditExceeded";
    public const string BelowMinimum = "belowMinimum";
    public const string DiscountAboveLimit = "discountAboveLimit";
    public const int EscalateAfterHours = 24;

    public static DefaultApprovalRule[] Rules { get; } =
    [
        Rule(SalesDocumentTypes.Quotation, BelowMinimum),
        Rule(SalesDocumentTypes.Quotation, DiscountAboveLimit),
        Rule(SalesDocumentTypes.Order, CreditExceeded),
        Rule(SalesDocumentTypes.Order, BelowMinimum),
        Rule(SalesDocumentTypes.Order, DiscountAboveLimit),
        Rule(SalesDocumentTypes.Invoice, CreditExceeded),
        Rule(SalesDocumentTypes.Invoice, BelowMinimum),
        Rule(SalesDocumentTypes.Invoice, DiscountAboveLimit),
    ];

    private static DefaultApprovalRule Rule(string type, string fact)
    {
        var (ar, en, priority) = fact switch
        {
            CreditExceeded => ("تجاوز حد الائتمان", "Credit limit exceeded", 10),
            BelowMinimum => ("سعر أقل من الحد الأدنى", "Price below the minimum", 11),
            _ => ("خصم فوق حد الدور", "Discount above the role's limit", 12),
        };
        return new DefaultApprovalRule($"{type}:{fact}", type, ar, en, fact, priority, SystemRoles.SalesManager, EscalateAfterHours, SystemRoles.GeneralManager);
    }
}
