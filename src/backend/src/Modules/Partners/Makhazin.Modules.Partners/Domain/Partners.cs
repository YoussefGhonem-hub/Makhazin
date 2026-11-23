using Makhazin.Modules.Partners.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Partners.Domain;

/// <summary>
/// A customer, a vendor or both (SPEC §6, §7). Master data: temporal table, soft delete through the recycle
/// bin (only while it has no ledger entries), custom fields. Sales-only fields come with P12 and
/// purchasing-only fields with P11, on its <see cref="PartnerRoleProfile"/> rows.
/// </summary>
public sealed class Partner : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "bp.partner";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public PartnerType Type { get; set; } = PartnerType.Business;

    /// <summary>ISO 3166 alpha-2, for example EG or SA. It picks the tax-number format.</summary>
    public string Country { get; set; } = "EG";

    /// <summary>Tax registration number (Egypt, 9 digits) or VAT number (Saudi Arabia, 15 digits), stored as digits.</summary>
    public string? TaxNumber { get; set; }

    /// <summary>National ID (Egypt 14 digits; Saudi national or iqama ID, 10 digits), or a foreign ID.</summary>
    public string? NationalId { get; set; }

    public string? CommercialRegistration { get; set; }
    public string? Region { get; set; }

    /// <summary>The partner's usual currency; null means the company's base currency.</summary>
    public string? CurrencyCode { get; set; }

    /// <summary>The posting group (SPEC §8.2): the posting setup resolves its receivable or payable account by it.</summary>
    public Guid? PartnerGroupId { get; set; }

    /// <summary>The default payment terms of both roles; a role can override them.</summary>
    public Guid? PaymentTermId { get; set; }

    public string? Email { get; set; }
    public string? Phone { get; set; }
    public string? Mobile { get; set; }
    public string? Website { get; set; }
    public string? Notes { get; set; }
    public bool IsActive { get; set; } = true;

    /// <summary>Normalized keys for duplicate warnings and search (digits only, country code dropped).</summary>
    public string? TaxKey { get; set; }
    public string? PhoneKey { get; set; }
    public string? MobileKey { get; set; }

    /// <summary>Code, names, tax ids, phones and email, Arabic-normalized (<see cref="ArabicText.Normalize"/>), for search.</summary>
    public string SearchText { get; set; } = "";

    public List<PartnerRoleProfile> Roles { get; set; } = [];
    public List<PartnerAddress> Addresses { get; set; } = [];
    public List<PartnerContact> Contacts { get; set; } = [];
    public List<PartnerBankAccount> BankAccounts { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public bool Has(PartnerRole role) => Roles.Any(r => r.Role == role);

    public Guid? PaymentTermFor(PartnerRole role) => Roles.FirstOrDefault(r => r.Role == role)?.PaymentTermId ?? PaymentTermId;
}

/// <summary>
/// One role of a partner (customer or vendor), with what differs per role. P12 adds the sales fields here (sales
/// rep, price list, credit limit) and P11 the purchasing ones.
/// </summary>
public sealed class PartnerRoleProfile : Entity
{
    public Guid PartnerId { get; set; }
    public PartnerRole Role { get; set; }

    /// <summary>Overrides the partner's default terms for this role (a customer on 30 days who sells to us on 60).</summary>
    public Guid? PaymentTermId { get; set; }
}

public enum AddressKind
{
    Billing,
    Shipping,
    Other,
}

public sealed class PartnerAddress : Entity
{
    public Guid PartnerId { get; set; }
    public AddressKind Kind { get; set; }
    public string? Street { get; set; }
    public string? BuildingNumber { get; set; }
    public string? District { get; set; }
    public string? City { get; set; }

    /// <summary>Governorate (Egypt) or region / province.</summary>
    public string? Governorate { get; set; }
    public string? PostalCode { get; set; }

    /// <summary>The Saudi national address's additional number.</summary>
    public string? AdditionalNumber { get; set; }
    public string Country { get; set; } = "EG";
    public bool IsDefault { get; set; }
}

public sealed class PartnerContact : Entity
{
    public Guid PartnerId { get; set; }
    public string Name { get; set; } = "";
    public string? JobTitle { get; set; }
    public string? Phone { get; set; }
    public string? Mobile { get; set; }
    public string? Email { get; set; }
    public bool IsPrimary { get; set; }
}

public sealed class PartnerBankAccount : Entity
{
    public Guid PartnerId { get; set; }
    public string BankName { get; set; } = "";
    public string? AccountName { get; set; }
    public string? AccountNumber { get; set; }
    public string? Iban { get; set; }
    public string? SwiftCode { get; set; }
    public string? CurrencyCode { get; set; }
    public bool IsDefault { get; set; }
}

/// <summary>A customer or vendor group. It is the partner posting group of the posting setup (SPEC §8.2).</summary>
public sealed class PartnerGroup : Entity, IHasTimestamps, IHasRowVersion, IBilingualName
{
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? Notes { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public enum PaymentTermKind
{
    /// <summary>Due <see cref="PaymentTerm.Days"/> after the document date (0 = cash).</summary>
    Net,

    /// <summary>Due <see cref="PaymentTerm.Days"/> after the last day of the document's month.</summary>
    EndOfMonth,

    /// <summary>Split by percentage; each installment is due its own number of days after the document date.</summary>
    Installments,
}

public sealed class PaymentTerm : Entity, IHasTimestamps, IHasRowVersion, IBilingualName
{
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public PaymentTermKind Kind { get; set; }
    public int Days { get; set; }
    public bool IsActive { get; set; } = true;
    public List<PaymentTermInstallment> Installments { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

public sealed class PaymentTermInstallment : Entity
{
    public Guid PaymentTermId { get; set; }
    public int Sequence { get; set; }
    public decimal Percent { get; set; }
    public int Days { get; set; }
}
