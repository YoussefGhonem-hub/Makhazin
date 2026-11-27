namespace Makhazin.Modules.Partners.Contracts;

// ------------------------------------------------------------------------------------------------
// Business partners (SPEC §6, §7): customers and vendors. One partner can be both; each role has its
// own ledger (receivable or payable) per company. P11 and P12 add their purchasing and sales fields.
// ------------------------------------------------------------------------------------------------

/// <summary>
/// A partner's role, and which of its ledgers an open item belongs to: a customer's receivable (what the
/// company is owed) or a vendor's payable (what it owes).
/// </summary>
public enum PartnerRole
{
    Customer,
    Vendor,
}

/// <summary>The receiver types of e-invoicing (P8, P44/P45): B (business), P (person), F (foreign).</summary>
public enum PartnerType
{
    Business,
    Person,
    Foreign,
}

/// <summary>An address as e-invoices need it (ETA: governorate, city, street, building; ZATCA: district, postal code, additional number).</summary>
public sealed record PartnerAddressInfo(
    string? Street,
    string? BuildingNumber,
    string? District,
    string? City,
    string? Governorate,
    string? PostalCode,
    string? AdditionalNumber,
    string Country);

/// <param name="CustomerPaymentTermId">The terms of the customer role (its own, else the partner's default).</param>
/// <param name="VendorPaymentTermId">The terms of the vendor role (its own, else the partner's default).</param>
/// <param name="Address">The default billing address, if any.</param>
public sealed record PartnerInfo(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    PartnerType Type,
    bool IsCustomer,
    bool IsVendor,
    bool IsActive,
    string Country,
    string? TaxNumber,
    string? NationalId,
    string? CommercialRegistration,
    string? Region,
    string? CurrencyCode,
    Guid? PartnerGroupId,
    Guid? CustomerPaymentTermId,
    Guid? VendorPaymentTermId,
    string? Email,
    string? Phone,
    string? Mobile,
    PartnerAddressInfo? Address)
{
    public bool Has(PartnerRole role) => role == PartnerRole.Customer ? IsCustomer : IsVendor;

    public Guid? PaymentTermFor(PartnerRole role) => role == PartnerRole.Customer ? CustomerPaymentTermId : VendorPaymentTermId;
}

/// <summary>One due date of a document under its payment terms. Net and end-of-month terms have one; installment terms one per installment.</summary>
public sealed record DueInstallment(int Sequence, DateOnly DueDate, decimal Amount);

/// <summary>Partner master data for other modules (documents pick a partner; P8 reads its tax data).</summary>
public interface IPartnerDirectory
{
    Task<PartnerInfo?> FindAsync(Guid partnerId, CancellationToken ct = default);

    Task<IReadOnlyDictionary<Guid, PartnerInfo>> FindManyAsync(IEnumerable<Guid> partnerIds, CancellationToken ct = default);

    /// <summary>Partners by code (case-insensitive), for imports that name partners by code (P11 vendor price lists).</summary>
    Task<IReadOnlyDictionary<string, PartnerInfo>> FindByCodesAsync(IEnumerable<string> codes, CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyDictionary<string, PartnerInfo>>(new Dictionary<string, PartnerInfo>());

    /// <summary>
    /// The due dates of a document of <paramref name="amount"/> dated <paramref name="documentDate"/>, under
    /// <paramref name="paymentTermId"/> or, when null, the partner's terms for <paramref name="role"/>. No terms
    /// at all means due on the document date. Amounts are rounded to the currency; the last installment takes the remainder.
    /// </summary>
    Task<IReadOnlyList<DueInstallment>> DueScheduleAsync(Guid partnerId, PartnerRole role, DateOnly documentDate, decimal amount, string currencyCode,
        Guid? paymentTermId = null, CancellationToken ct = default);

    /// <summary>
    /// P13: the customers whose mobile or phone is <paramref name="phone"/> (compared by their normalized keys: international prefix, country code
    /// and trunk zero dropped, so 010…, +2010… and 002010… match), active ones first. Empty for a number too short to be one.
    /// </summary>
    Task<IReadOnlyList<PartnerInfo>> FindCustomersByPhoneAsync(string phone, int take = 10, CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<PartnerInfo>>([]);

    /// <summary>
    /// P13's offline cache: customers created or changed after <paramref name="changedSince"/> (all of them without it), the most recently changed
    /// first, at most <paramref name="take"/>, each with when it last changed (the till's delta cursor). Inactive ones are included so a till drops them.
    /// </summary>
    Task<IReadOnlyList<PartnerChange>> CustomersChangedAsync(DateTimeOffset? changedSince, int take, CancellationToken ct = default) =>
        Task.FromResult<IReadOnlyList<PartnerChange>>([]);
}

/// <summary>A partner and the time it was created or last changed.</summary>
public sealed record PartnerChange(PartnerInfo Partner, DateTimeOffset ChangedAt);

/// <summary>A customer made at a till (P13): a person with a name and a mobile, idempotent by <see cref="Id"/> (the till's own id for it).</summary>
public sealed record QuickCustomerRequest(Guid Id, string Name, string? Mobile, string? Country = null, string? NameEn = null);

/// <summary>
/// Quick creation of a walk-in customer at the till (P13). It acts on the caller's authority (POS checks its own permission): no partners
/// permission is checked, and it works whatever the plan.
/// </summary>
public interface IQuickCustomers
{
    /// <summary>
    /// Creates a person customer (the next <c>P-00001</c> code) unless a partner with <see cref="QuickCustomerRequest.Id"/> exists (it is returned)
    /// or a customer already has the mobile (that customer is returned, so a number is never registered twice). Fails with
    /// <c>VALIDATION_FAILED</c> without a name.
    /// </summary>
    Task<PartnerInfo> CreateAsync(QuickCustomerRequest request, CancellationToken ct = default);
}

/// <summary>
/// The "own customers only" data scope of sales reps (SPEC §4.1). The Partners module applies it to every
/// partner list, search and report. P12 replaces the default (the partners the user created) with the sales
/// rep on the customer profile by registering its own implementation after the Partners module.
/// </summary>
public interface IPartnerOwnershipScope
{
    /// <summary>The partners the current user may see when their data scope is "own customers only".</summary>
    Task<IReadOnlyCollection<Guid>> OwnPartnerIdsAsync(CancellationToken ct = default);
}

/// <summary>The error codes of the Partners module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class PartnersErrorCodes
{
    // Master data
    public const string PartnerNotFound = "BP_PARTNER_NOT_FOUND";
    public const string RoleRequired = "BP_ROLE_REQUIRED";
    public const string RoleMissing = "BP_ROLE_MISSING";
    public const string InvalidTaxNumber = "BP_INVALID_TAX_NUMBER";
    public const string InvalidNationalId = "BP_INVALID_NATIONAL_ID";
    public const string InvalidCommercialRegistration = "BP_INVALID_COMMERCIAL_REGISTRATION";
    public const string PartnerHasEntries = "BP_PARTNER_HAS_ENTRIES";
    public const string RoleHasEntries = "BP_ROLE_HAS_ENTRIES";
    public const string GroupNotFound = "BP_GROUP_NOT_FOUND";
    public const string GroupInUse = "BP_GROUP_IN_USE";
    public const string PaymentTermNotFound = "BP_PAYMENT_TERM_NOT_FOUND";
    public const string PaymentTermInUse = "BP_PAYMENT_TERM_IN_USE";
    public const string InvalidInstallments = "BP_INVALID_INSTALLMENTS";
    public const string NoEmail = "BP_NO_EMAIL";

    // Subledger
    public const string InvalidAmount = "BP_INVALID_AMOUNT";
    public const string WrongDirection = "BP_WRONG_DIRECTION";
    public const string InvalidSchedule = "BP_INVALID_SCHEDULE";
    public const string AlreadyRecorded = "BP_ALREADY_RECORDED";
    public const string SourceMismatch = "BP_SOURCE_MISMATCH";
    public const string LedgerMismatch = "BP_LEDGER_MISMATCH";
    public const string LedgerImmutable = "BP_LEDGER_IMMUTABLE";
    public const string ItemsNotFound = "BP_ITEMS_NOT_FOUND";
    public const string AlreadyReversed = "BP_ALREADY_REVERSED";
    public const string ItemSettled = "BP_ITEM_SETTLED";
    public const string EntryNotFound = "BP_ENTRY_NOT_FOUND";

    // Settlement
    public const string EntryClosed = "BP_ENTRY_CLOSED";
    public const string InvalidAllocation = "BP_INVALID_ALLOCATION";
    public const string OverApplied = "BP_OVER_APPLIED";
    public const string UnbalancedSettlement = "BP_UNBALANCED_SETTLEMENT";
    public const string MixedSettlement = "BP_MIXED_SETTLEMENT";
    public const string SettlementDate = "BP_SETTLEMENT_DATE";
    public const string SettlementNotFound = "BP_SETTLEMENT_NOT_FOUND";
    public const string AlreadyUnapplied = "BP_ALREADY_UNAPPLIED";
    public const string SettlementLocked = "BP_SETTLEMENT_LOCKED";

    /// <summary>The item's document is on payment hold (P11 three-way match): release the hold first.</summary>
    public const string ItemOnHold = "BP_ITEM_ON_HOLD";

    /// <summary>The item has no hold a user placed on it, so there is nothing to release.</summary>
    public const string NotOnHold = "BP_NOT_ON_HOLD";

    /// <summary>The hold belongs to the document (P11 three-way match): it is released on the document, with its own permission.</summary>
    public const string HoldOfDocument = "BP_HOLD_OF_DOCUMENT";

    // Reports
    public const string AllBranchesRequired = "BP_ALL_BRANCHES_REQUIRED";
}
