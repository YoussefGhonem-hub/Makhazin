using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Tax.Domain;

/// <summary>
/// A tax code of a country (SPEC §10.1): VAT, zero-rated, exempt, out of scope, table tax, withholding or another tax. Its rates
/// are effective-dated rows (rule R9). Master data: temporal table, recycle bin while nothing uses it, custom fields. Once a
/// document recorded it, its calculation fields and its past rates never change; a new rate is a new period.
/// </summary>
public sealed class TaxCode : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "tax.code";

    /// <summary>ISO 3166 alpha-2 (EG, SA).</summary>
    public string Country { get; set; } = "";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public TaxKind Kind { get; set; }
    public TaxRateKind RateKind { get; set; } = TaxRateKind.Percent;
    public int CalculationOrder { get; set; } = 100;
    public bool CompoundBase { get; set; }
    public bool IncludedInLaterBases { get; set; }
    public string? OutputPurpose { get; set; }
    public string? InputPurpose { get; set; }
    public string? AuthorityTaxType { get; set; }
    public string? AuthoritySubtype { get; set; }
    public string? Category { get; set; }
    public string? ExemptionReasonCode { get; set; }
    public string? ExemptionReasonAr { get; set; }
    public string? ExemptionReasonEn { get; set; }
    public bool IsExport { get; set; }
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }
    public List<TaxRate> Rates { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public TaxCodeSnapshot ToSnapshot() => new()
    {
        Id = Id, Code = Code, NameAr = NameAr, NameEn = NameEn, Kind = Kind, RateKind = RateKind, CalculationOrder = CalculationOrder, CompoundBase = CompoundBase,
        IncludedInLaterBases = IncludedInLaterBases, OutputPurpose = OutputPurpose, InputPurpose = InputPurpose, AuthorityTaxType = AuthorityTaxType,
        AuthoritySubtype = AuthoritySubtype, Category = Category, ExemptionReasonCode = ExemptionReasonCode, ExemptionReasonAr = ExemptionReasonAr,
        ExemptionReasonEn = ExemptionReasonEn, IsExport = IsExport,
    };

    public TaxCodeInfo ToInfo() => new(Id, Country, IsActive, ToSnapshot(),
        Rates.OrderBy(r => r.ValidFrom).Select(r => new TaxRatePeriod(r.Id, r.ValidFrom, r.ValidTo, r.Rate)).ToList());
}

/// <summary>One effective-dated rate of a code: a percentage, or an amount per unit for <see cref="TaxRateKind.AmountPerUnit"/> codes.</summary>
public sealed class TaxRate : Entity, IHasTimestamps
{
    public Guid TaxCodeId { get; set; }
    public DateOnly ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public decimal Rate { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>
/// A tax category (the item-level default, SPEC §10.1): "standard", "exempt", "table tax goods"... It lists the codes it applies per
/// country (a code belongs to one country) and direction. Tenant-wide, like items (P9).
/// </summary>
public sealed class TaxCategory : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "tax.category";

    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }
    public List<TaxCategoryCode> Codes { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A code a category applies; <see cref="Direction"/> null means sales and purchases.</summary>
public sealed class TaxCategoryCode : Entity
{
    public Guid CategoryId { get; set; }
    public Guid TaxCodeId { get; set; }
    public TaxDirection? Direction { get; set; }
}

/// <summary>
/// The tax settings of a company: the default category of lines without one, the codes the partner treatments resolve to, the
/// e-invoicing adapter, and the Egyptian threshold above which a person buyer needs a national ID.
/// </summary>
public sealed class TaxSettings : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public Guid? DefaultCategoryId { get; set; }
    public Guid? ExemptCodeId { get; set; }
    public Guid? ZeroRatedCodeId { get; set; }
    public Guid? ExportCodeId { get; set; }
    public Guid? OutOfScopeCodeId { get; set; }

    /// <summary>The <see cref="ITaxAuthorityAdapter.Key"/> of the company; <c>manual</c> until P44/P45.</summary>
    public string EInvoicingAdapter { get; set; } = "manual";

    /// <summary>ETA: a person buyer's national ID is required from this total (base currency) up. Set by the ETA; configurable.</summary>
    public decimal PersonIdThreshold { get; set; } = 25_000m;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public Guid? CodeFor(TaxTreatment treatment) => treatment switch
    {
        TaxTreatment.Exempt => ExemptCodeId,
        TaxTreatment.ZeroRated => ZeroRatedCodeId,
        TaxTreatment.Export => ExportCodeId ?? ZeroRatedCodeId,
        TaxTreatment.OutOfScope => OutOfScopeCodeId,
        _ => null,
    };
}

/// <summary>
/// A company's ETA e-receipt settings (D11, ADR 0015 §14): on from a date, the taxpayer's RIN and activity code (a branch's own activity code
/// wins; its ETA branch code and address are the branch's, P1), the environment and the portal of the QR code, the buyer-id threshold of receipt
/// v1.2 (150,000 EGP in the ETA's example), and the ERP-channel client id and secret P44 exchanges for a token, encrypted with ASP.NET Data
/// Protection (never returned, masked in the audit). Egyptian companies only.
/// </summary>
public sealed class EtaReceiptSettings : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public bool Enabled { get; set; }

    /// <summary>Receipts dated from this day are e-receipts; null: from the day it is enabled.</summary>
    public DateOnly? EnabledFrom { get; set; }

    public EtaEnvironment Environment { get; set; } = EtaEnvironment.Production;

    /// <summary>The portal base URL of the QR code; null: the environment's (<see cref="EtaReceiptQr.Portal"/>).</summary>
    public string? PortalUrl { get; set; }

    /// <summary>The taxpayer's registration number; null: the branch's registration, else the company's tax number.</summary>
    public string? Rin { get; set; }

    /// <summary>The activity code of branches without their own.</summary>
    public string? ActivityCode { get; set; }

    public decimal BuyerIdThreshold { get; set; } = 150_000m;

    [AuditMask]
    public string? ClientIdProtected { get; set; }

    [AuditMask]
    public string? ClientSecretProtected { get; set; }

    /// <summary>The client id's first and last characters, for the settings screen.</summary>
    public string? ClientIdHint { get; set; }

    public DateTimeOffset? CredentialsUpdatedAt { get; set; }
    public Guid? CredentialsUpdatedBy { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// A partner's tax profile (ADR 0009 §2): the treatment or code that replaces the items' taxes on its sales or purchases, and the
/// withholding that applies. It lives in the Tax module, keyed by the partner, because it points at tax codes; the partner's
/// identity for e-invoicing (type B/P/F, tax number, national ID, address) stays on the partner (P6).
/// </summary>
public sealed class PartnerTaxProfile : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid PartnerId { get; set; }
    public TaxTreatment SalesTreatment { get; set; } = TaxTreatment.Standard;

    /// <summary>A specific code for sales to this customer; wins over <see cref="SalesTreatment"/>.</summary>
    public Guid? SalesTaxCodeId { get; set; }

    public TaxTreatment PurchaseTreatment { get; set; } = TaxTreatment.Standard;
    public Guid? PurchaseTaxCodeId { get; set; }

    /// <summary>The withholding we deduct from this vendor (Egypt Form 41 transaction type).</summary>
    public Guid? PurchaseWithholdingCodeId { get; set; }

    /// <summary>The withholding this customer deducts from us (recorded as receivable).</summary>
    public Guid? SalesWithholdingCodeId { get; set; }

    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public (TaxTreatment Treatment, Guid? CodeId) For(TaxDirection direction) =>
        direction == TaxDirection.Output ? (SalesTreatment, SalesTaxCodeId) : (PurchaseTreatment, PurchaseTaxCodeId);

    public Guid? WithholdingFor(TaxDirection direction) => direction == TaxDirection.Output ? SalesWithholdingCodeId : PurchaseWithholdingCodeId;
}

/// <summary>A Makhazin unit code and the authority's unit code in a country (ETA unit types; UN/ECE Rec 20 for ZATCA).</summary>
public sealed class UnitCodeMapping : Entity, IHasTimestamps
{
    public string Country { get; set; } = "";
    public string UnitCode { get; set; } = "";
    public string AuthorityCode { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}
