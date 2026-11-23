using Makhazin.SharedKernel;

namespace Makhazin.Modules.Organization.Domain;

/// <summary>A legal entity inside the tenant, with its own tax number, base currency and (P5) chart of accounts.</summary>
public sealed class Company : Entity, IHasTimestamps, ISoftDeletable, IHasRowVersion, IBilingualName
{
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? TaxNumber { get; set; }
    public string? CommercialRegistration { get; set; }

    /// <summary>EG or SA.</summary>
    public string Country { get; set; } = "EG";

    /// <summary>ISO 4217, for example EGP or SAR.</summary>
    public string BaseCurrency { get; set; } = "EGP";

    /// <summary>1 = January.</summary>
    public int FiscalYearStartMonth { get; set; } = 1;
    public string TimeZone { get; set; } = "Africa/Cairo";
    public string? Phone { get; set; }
    public string? Email { get; set; }
    public string? Address { get; set; }
    public string? LogoFileKey { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public static string TimeZoneFor(string country) => country == "SA" ? "Asia/Riyadh" : "Africa/Cairo";
}

/// <summary>A branch of a company. It is on every document and every journal line (rule R6).</summary>
public sealed class Branch : Entity, IHasTimestamps, ISoftDeletable, IHasRowVersion, IBilingualName
{
    public Guid CompanyId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? Address { get; set; }
    public string? City { get; set; }
    public string? Region { get; set; }
    public string? PostalCode { get; set; }
    public string? Phone { get; set; }

    /// <summary>Tax registration used by e-invoicing (P44/P45).</summary>
    public string? TaxRegistrationNumber { get; set; }
    public string? ActivityCode { get; set; }

    /// <summary>The address parts e-invoices need on top of <see cref="Address"/> (the street): ETA and ZATCA building number, ZATCA district.</summary>
    public string? BuildingNumber { get; set; }
    public string? District { get; set; }

    /// <summary>The branch's code at the tax authority (ETA <c>branchID</c>, "0" for the main branch).</summary>
    public string? TaxBranchCode { get; set; }

    /// <summary>Set once warehouses exist (P9).</summary>
    public Guid? DefaultWarehouseId { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}
