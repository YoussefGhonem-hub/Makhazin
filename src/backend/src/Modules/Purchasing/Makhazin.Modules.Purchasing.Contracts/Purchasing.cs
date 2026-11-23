using Makhazin.Modules.Core.Contracts;

namespace Makhazin.Modules.Purchasing.Contracts;

// ------------------------------------------------------------------------------------------------
// P11 purchasing (SPEC §6, ADR 0013): request → RFQ → order → receipt → bill → payment, with three-way match, landed cost, returns and
// debit notes. Other phases reach it only through this contract:
//   IPurchaseRequests    P12 back-to-back orders, P28 site requests, P32 shortages: demand becomes a purchase request
//   IPurchaseOrders      P23 vendor portal (a vendor's open orders, its confirmation), P24 shipment files (the orders of a shipment)
//   IRfqResponses        P23 vendor portal: a vendor answers an RFQ (recorded for the buyer to review)
//   ILandedCosts         P24 import files: shipment expenses allocated to the receipts of the shipment
// The pure rules (QuantityChain, LandedCostAllocation) are shared so P12 and P24 count and allocate the same way.
// ------------------------------------------------------------------------------------------------

/// <summary>The P3 document types of the Purchasing module.</summary>
public static class PurchasingDocumentTypes
{
    /// <summary>طلب شراء داخلي: a department asks for goods or services; released (posted) requests become RFQs or orders.</summary>
    public const string Request = "pu.request";

    /// <summary>طلب عروض أسعار: one request for quotation to several vendors, their quotes, the comparison and the award.</summary>
    public const string Rfq = "pu.rfq";

    /// <summary>أمر شراء: in the vendor's currency, approved above a threshold, released (posted) to the vendor; expected receipts registered.</summary>
    public const string Order = "pu.order";

    /// <summary>إذن استلام (GRN): goods received against an order, through the warehouse's inbound flow: Inventory against GRNI.</summary>
    public const string Receipt = "pu.receipt";

    /// <summary>فاتورة مورد: copied from receipts or an order, or an expense bill; three-way matched; the vendor's payable.</summary>
    public const string Bill = "pu.bill";

    /// <summary>مرتجع مشتريات: goods sent back to the vendor at their receipt cost.</summary>
    public const string Return = "pu.return";

    /// <summary>إشعار خصم مورد: a return's or a price difference's credit from the vendor, with the input VAT reversed.</summary>
    public const string DebitNote = "pu.debitNote";

    /// <summary>تكاليف الشحن والجمارك (landed cost): freight, customs or insurance allocated to receipts.</summary>
    public const string LandedCost = "pu.landedCost";

    public static readonly string[] All = [Request, Rfq, Order, Receipt, Bill, Return, DebitNote, LandedCost];
}

/// <summary>Permission keys outside the document matrix (SPEC §4.1 sensitive permissions of purchasing).</summary>
public static class PurchasingPermissions
{
    /// <summary>Releases a bill held by the three-way match (audited, with a reason).</summary>
    public const string ReleaseHold = "pu.bills.releaseHold";

    /// <summary>Receives more than the over-receipt tolerance allows.</summary>
    public const string ReceiveOverTolerance = "pu.receipts.overTolerance";
}

/// <summary>The error codes of the Purchasing module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class PurchasingErrorCodes
{
    // Master data and lines
    public const string VendorNotFound = "PU_VENDOR_NOT_FOUND";
    public const string NotAVendor = "PU_NOT_A_VENDOR";
    public const string VendorInactive = "PU_VENDOR_INACTIVE";
    public const string ItemNotFound = "PU_ITEM_NOT_FOUND";
    public const string ItemBlocked = "PU_ITEM_BLOCKED";
    public const string UnitNotAllowed = "PU_UNIT_NOT_ALLOWED";
    public const string LinesRequired = "PU_LINES_REQUIRED";
    public const string LineNotFound = "PU_LINE_NOT_FOUND";
    public const string WarehouseRequired = "PU_WAREHOUSE_REQUIRED";
    public const string WarehouseNotFound = "PU_WAREHOUSE_NOT_FOUND";
    public const string AccountRequired = "PU_ACCOUNT_REQUIRED";
    public const string InvalidAccount = "PU_INVALID_ACCOUNT";
    public const string CurrencyMismatch = "PU_CURRENCY_MISMATCH";
    public const string CompanyMismatch = "PU_COMPANY_MISMATCH";
    public const string VendorMismatch = "PU_VENDOR_MISMATCH";
    public const string InvalidTolerance = "PU_INVALID_TOLERANCE";
    public const string InvalidWeights = "PU_INVALID_WEIGHTS";
    public const string InvalidPrice = "PU_INVALID_PRICE";
    public const string DuplicatePrice = "PU_DUPLICATE_PRICE";

    // The chain
    public const string SourceNotReleased = "PU_SOURCE_NOT_RELEASED";
    public const string NothingRemaining = "PU_NOTHING_REMAINING";
    public const string OrderClosed = "PU_ORDER_CLOSED";
    public const string OrderSuperseded = "PU_ORDER_SUPERSEDED";
    public const string RevisionPending = "PU_REVISION_PENDING";
    public const string OrderHasReceipts = "PU_ORDER_HAS_RECEIPTS";

    // RFQs
    public const string RfqVendorsRequired = "PU_RFQ_VENDORS_REQUIRED";
    public const string RfqVendorNotFound = "PU_RFQ_VENDOR_NOT_FOUND";
    public const string RfqNoEmail = "PU_RFQ_NO_EMAIL";
    public const string QuoteNotFound = "PU_QUOTE_NOT_FOUND";
    public const string QuoteExpired = "PU_QUOTE_EXPIRED";
    public const string AlreadyAwarded = "PU_ALREADY_AWARDED";

    // Receipts
    public const string OverTolerance = "PU_OVER_TOLERANCE";
    public const string ReceiptInWarehouseFlow = "PU_RECEIPT_IN_WAREHOUSE_FLOW";
    public const string FlowStarted = "PU_FLOW_STARTED";
    public const string NotMultiStep = "PU_NOT_MULTI_STEP";
    public const string ReceiptBilled = "PU_RECEIPT_BILLED";
    public const string ReceiptReturned = "PU_RECEIPT_RETURNED";
    public const string LotsMismatch = "PU_LOTS_MISMATCH";

    // Bills, holds and payments
    public const string DuplicateVendorInvoice = "PU_DUPLICATE_VENDOR_INVOICE";
    public const string BillOnHold = "PU_BILL_ON_HOLD";
    public const string NotOnHold = "PU_NOT_ON_HOLD";
    public const string BillPaid = "PU_BILL_PAID";
    public const string NothingToPay = "PU_NOTHING_TO_PAY";
    public const string CreatorCannotPay = "PU_CREATOR_CANNOT_PAY";
    public const string NothingToApply = "PU_NOTHING_TO_APPLY";

    // Returns, debit notes and landed cost
    public const string ReturnExceedsReceived = "PU_RETURN_EXCEEDS_RECEIVED";
    public const string DebitNoteExceedsBill = "PU_DEBIT_NOTE_EXCEEDS_BILL";
    public const string TargetsRequired = "PU_TARGETS_REQUIRED";
    public const string AllocationInvalid = "PU_ALLOCATION_INVALID";
    public const string AllocationBasisZero = "PU_ALLOCATION_BASIS_ZERO";
}

// ------------------------------------------------------------------------------------------------
// Shared rules
// ------------------------------------------------------------------------------------------------

/// <summary>
/// Remaining quantities along a document chain (SPEC §6 "كل خطوة بتتنسخ من اللي قبلها"): what a source line still offers is its quantity
/// less what targets took and what was closed; tolerances let a target take a little more. P12 counts its order → delivery → invoice chain
/// the same way.
/// </summary>
public static class QuantityChain
{
    /// <summary>What is left of a line: quantity − taken − closed, never below zero.</summary>
    public static decimal Remaining(decimal quantity, decimal taken, decimal closed = 0) => Math.Max(quantity - taken - closed, 0);

    /// <summary>The most a target may take of a line with an over-delivery tolerance in percent: quantity × (1 + tolerance) − taken − closed.</summary>
    public static decimal Allowed(decimal quantity, decimal taken, decimal tolerancePercent, decimal closed = 0) =>
        Math.Max(Math.Round(quantity * (1 + tolerancePercent / 100m), 6, MidpointRounding.AwayFromZero) - taken - closed, 0);

    /// <summary>
    /// A line counts as complete once what is missing is within the under-delivery tolerance (a short delivery accepted as final): the rest is
    /// released instead of staying expected.
    /// </summary>
    public static bool CompleteWithin(decimal quantity, decimal taken, decimal underTolerancePercent) =>
        quantity <= 0 || taken >= quantity || quantity - taken <= Math.Round(quantity * underTolerancePercent / 100m, 6, MidpointRounding.AwayFromZero);
}

/// <summary>How a landed cost is spread over receipt lines.</summary>
public enum AllocationMethod
{
    /// <summary>By the receipt lines' value in base currency.</summary>
    Value,

    /// <summary>By base quantity.</summary>
    Quantity,

    /// <summary>By base quantity × the item's weight (P9).</summary>
    Weight,

    /// <summary>By base quantity × the item's volume (P9).</summary>
    Volume,

    /// <summary>Amounts given per line; they must add up to the total.</summary>
    Manual,
}

/// <summary>One receipt line a landed cost goes to, with what each method weighs it by.</summary>
public sealed record AllocationTarget(string Key, decimal Value, decimal Quantity, decimal Weight, decimal Volume, decimal? Manual = null);

/// <summary>
/// Spreads an amount over targets so the shares add up to it exactly (largest remainder at the currency's decimals). P24 uses it per expense
/// line (customs by HS code rate come in as <see cref="AllocationMethod.Manual"/> amounts).
/// </summary>
public static class LandedCostAllocation
{
    public static IReadOnlyList<decimal> Allocate(decimal amount, IReadOnlyList<AllocationTarget> targets, AllocationMethod method, int decimals = 2)
    {
        if (targets.Count == 0)
        {
            throw new SharedKernel.ApiException(400, PurchasingErrorCodes.TargetsRequired);
        }

        if (method == AllocationMethod.Manual)
        {
            if (targets.Any(t => t.Manual is null or < 0) || targets.Sum(t => t.Manual!.Value) != amount)
            {
                throw new SharedKernel.ApiException(400, PurchasingErrorCodes.AllocationInvalid, details: new { amount, given = targets.Sum(t => t.Manual ?? 0) });
            }

            return targets.Select(t => t.Manual!.Value).ToList();
        }

        var weights = targets.Select(t => method switch
        {
            AllocationMethod.Value => t.Value,
            AllocationMethod.Quantity => t.Quantity,
            AllocationMethod.Weight => t.Weight,
            _ => t.Volume,
        }).ToList();
        if (weights.Any(w => w < 0) || weights.Sum() <= 0)
        {
            throw new SharedKernel.ApiException(400, PurchasingErrorCodes.AllocationBasisZero, details: new { method = method.ToString() });
        }

        return Spread(amount, weights, decimals);
    }

    /// <summary>Largest remainder: each share rounded down to the decimals, the units left over go to the largest remainders (ties: the first line).</summary>
    public static IReadOnlyList<decimal> Spread(decimal amount, IReadOnlyList<decimal> weights, int decimals = 2)
    {
        var total = weights.Sum();
        var unit = 1m;
        for (var i = 0; i < decimals; i++)
        {
            unit /= 10m;
        }

        var sign = amount < 0 ? -1m : 1m;
        var absolute = Math.Abs(amount);
        var raw = weights.Select(w => total == 0 ? 0 : absolute * w / total).ToList();
        var shares = raw.Select(r => Math.Floor(r / unit) * unit).ToList();
        var left = (int)Math.Round((absolute - shares.Sum()) / unit, MidpointRounding.AwayFromZero);
        foreach (var index in raw.Select((r, i) => (Remainder: r - shares[i], Index: i)).OrderByDescending(x => x.Remainder).ThenBy(x => x.Index).Take(left)
                     .Select(x => x.Index).ToList())
        {
            shares[index] += unit;
        }

        return shares.Select(s => s * sign).ToList();
    }
}

// ------------------------------------------------------------------------------------------------
// Contracts for later phases
// ------------------------------------------------------------------------------------------------

/// <summary>A purchasing document made for another module.</summary>
public sealed record PurchaseDocumentRef(string TypeKey, Guid Id, string DisplayNumber, DocumentStatus Status);

/// <summary>A line of demand: an item (or free text), a quantity in a unit of the item, a suggested vendor, a date.</summary>
public sealed record PurchaseDemandLine(Guid? ItemId, decimal Quantity, Guid? UnitId = null, string? Description = null, Guid? SuggestedVendorId = null,
    Guid? WarehouseId = null, DateOnly? NeededBy = null);

/// <summary>A purchase request another module raises (P12 back-to-back order, P28 site request, P32 shortage). It starts as a draft of the branch.</summary>
public sealed record PurchaseRequestDraft(Guid BranchId, DateOnly Date, IReadOnlyList<PurchaseDemandLine> Lines, string? Description = null,
    Guid? WarehouseId = null, DateOnly? NeededBy = null, Guid? CostCenterId = null, string? SourceType = null, Guid? SourceId = null, string? SourceNumber = null);

public interface IPurchaseRequests
{
    /// <summary>Creates a draft request (as the current user, who needs <c>pu.requests.create</c>) linked to its source document.</summary>
    Task<PurchaseDocumentRef> CreateDraftAsync(PurchaseRequestDraft draft, CancellationToken ct = default);
}

/// <summary>A purchase order line and how far it went, in base units of the item.</summary>
public sealed record PurchaseOrderLineInfo(Guid LineId, Guid RootLineId, int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal BaseQuantity,
    decimal UnitPrice, decimal NetAmount, DateOnly? ExpectedDate, Guid? WarehouseId, decimal ReceivedBaseQuantity, decimal BilledBaseQuantity, decimal ClosedBaseQuantity,
    decimal RemainingBaseQuantity);

public sealed record PurchaseOrderInfo(Guid Id, Guid RootOrderId, int Revision, string DisplayNumber, string? Number, DocumentStatus Status, DateOnly Date, Guid CompanyId,
    Guid BranchId, Guid VendorId, string CurrencyCode, decimal ExchangeRate, decimal Total, decimal TotalBase, DateOnly? ExpectedDate, bool IsOpen,
    IReadOnlyList<PurchaseOrderLineInfo> Lines);

/// <summary>A vendor's confirmation of an order (P23 portal): the delivery date it commits to.</summary>
public sealed record OrderConfirmation(Guid OrderId, DateOnly ConfirmedDeliveryDate, string? VendorReference = null, string? Notes = null, string Source = "portal");

public interface IPurchaseOrders
{
    /// <summary>The order (its current revision when <paramref name="orderId"/> is an older one); no data scope is applied (portal callers check the vendor).</summary>
    Task<PurchaseOrderInfo?> FindAsync(Guid orderId, CancellationToken ct = default);

    /// <summary>A vendor's released orders (current revisions), open ones only unless <paramref name="openOnly"/> is false.</summary>
    Task<IReadOnlyList<PurchaseOrderInfo>> ForVendorAsync(Guid vendorId, bool openOnly = true, CancellationToken ct = default);

    /// <summary>Records a vendor's confirmation on the order's timeline (it never changes the posted order).</summary>
    Task RecordConfirmationAsync(OrderConfirmation confirmation, CancellationToken ct = default);
}

public sealed record RfqQuoteInput(Guid RfqLineId, decimal UnitPrice, int? LeadTimeDays = null, decimal? MinQuantity = null, DateOnly? ValidUntil = null, string? Notes = null);

/// <summary>A vendor's answer to an RFQ (P23 portal, or typed by the buyer): currency, terms and a price per line.</summary>
public sealed record RfqResponseRequest(Guid RfqId, Guid VendorId, string CurrencyCode, IReadOnlyList<RfqQuoteInput> Quotes, Guid? PaymentTermId = null,
    int? PaymentDays = null, int? LeadTimeDays = null, DateOnly? ValidUntil = null, string? Notes = null, string Source = "portal");

public interface IRfqResponses
{
    /// <summary>Records (or replaces) the vendor's quotes on a released RFQ. Portal answers are recorded as the vendor's, for the buyer to compare.</summary>
    Task RecordAsync(RfqResponseRequest response, CancellationToken ct = default);
}

/// <summary>A receipt line a landed cost can go to, with its value, base quantity, weight and volume (P24 shows them in the shipment file).</summary>
public sealed record ReceiptLineInfo(Guid ReceiptId, string ReceiptNumber, Guid LineId, Guid OrderId, Guid ItemId, decimal BaseQuantity, decimal ValueBase, decimal Weight,
    decimal Volume, DateOnly Date);

public sealed record LandedCostChargeInput(string Description, decimal Amount, string Kind = "Freight", Guid? TaxCategoryId = null, IReadOnlyList<Guid>? TaxCodeIds = null);

public sealed record LandedCostTargetInput(Guid ReceiptLineId, decimal? ManualAmount = null);

/// <summary>A landed cost draft: a freight, customs or insurance bill of a vendor, allocated to receipt lines (P24 shipment expenses).</summary>
public sealed record LandedCostDraftRequest(Guid VendorId, DateOnly Date, string VendorInvoiceNumber, DateOnly VendorInvoiceDate, AllocationMethod Method,
    IReadOnlyList<LandedCostChargeInput> Charges, IReadOnlyList<LandedCostTargetInput> Targets, string? CurrencyCode = null, decimal? ExchangeRate = null,
    Guid? BranchId = null, string? Description = null, string? SourceType = null, Guid? SourceId = null, string? SourceNumber = null);

/// <summary>A receipt line's unit cost before and after the landed cost (P24 preview: "unit cost before and after, expenses as % of value").</summary>
public sealed record LandedCostPreviewLine(Guid ReceiptLineId, Guid ItemId, decimal BaseQuantity, decimal ValueBase, decimal AllocatedBase, decimal UnitCostBefore,
    decimal UnitCostAfter, decimal PercentOfValue);

public interface ILandedCosts
{
    Task<IReadOnlyList<ReceiptLineInfo>> ReceiptLinesAsync(IReadOnlyCollection<Guid> orderIds, CancellationToken ct = default);

    /// <summary>Creates a landed cost draft (as the current user, who needs <c>pu.landedCosts.create</c>), linked to its source.</summary>
    Task<PurchaseDocumentRef> CreateDraftAsync(LandedCostDraftRequest request, CancellationToken ct = default);

    /// <summary>The allocation of a draft or posted landed cost, in base currency.</summary>
    Task<IReadOnlyList<LandedCostPreviewLine>> PreviewAsync(Guid landedCostId, CancellationToken ct = default);
}
