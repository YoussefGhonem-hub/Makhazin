using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Application;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Tax.Api;

// ------------------------------------------------------------------------------------------------
// Validators and DTOs
// ------------------------------------------------------------------------------------------------

public sealed class SaveTaxCodeRequestValidator : AbstractValidator<SaveTaxCodeRequest>
{
    public SaveTaxCodeRequestValidator()
    {
        RuleFor(x => x.Country).NotEmpty().Length(2);
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30).Matches("^[A-Za-z0-9_.-]+$").WithErrorCode("INVALID_CODE");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Kind).IsInEnum();
        RuleFor(x => x.RateKind).IsInEnum();
        RuleFor(x => x.CalculationOrder).InclusiveBetween(0, 1000).When(x => x.CalculationOrder is not null);
        RuleFor(x => x.Rate).InclusiveBetween(0, 1_000_000).When(x => x.Rate is not null);
        RuleFor(x => x.Notes).MaximumLength(1000);
    }
}

public sealed class SaveTaxRateRequestValidator : AbstractValidator<SaveTaxRateRequest>
{
    public SaveTaxRateRequestValidator()
    {
        RuleFor(x => x.Rate).InclusiveBetween(0, 1_000_000);
        RuleFor(x => x.ValidTo).GreaterThanOrEqualTo(x => x.ValidFrom).When(x => x.ValidTo is not null);
    }
}

public sealed class SaveTaxCategoryRequestValidator : AbstractValidator<SaveTaxCategoryRequest>
{
    public SaveTaxCategoryRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30).Matches("^[A-Za-z0-9_.-]+$").WithErrorCode("INVALID_CODE");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Codes).NotNull().Must(c => c is { Count: <= 20 }).WithErrorCode("TOO_MANY");
    }
}

public sealed class SaveTaxSettingsRequestValidator : AbstractValidator<SaveTaxSettingsRequest>
{
    public SaveTaxSettingsRequestValidator()
    {
        RuleFor(x => x.EInvoicingAdapter).NotEmpty().MaximumLength(30);
        RuleFor(x => x.PersonIdThreshold).GreaterThanOrEqualTo(0);
    }
}

public sealed class SaveEtaReceiptSettingsRequestValidator : AbstractValidator<SaveEtaReceiptSettingsRequest>
{
    public SaveEtaReceiptSettingsRequestValidator()
    {
        RuleFor(x => x.Environment).IsInEnum();
        RuleFor(x => x.Rin).Matches("^[0-9]{9}$").WithErrorCode(TaxErrorCodes.EtaSettingsInvalid).When(x => !string.IsNullOrWhiteSpace(x.Rin));
        RuleFor(x => x.ActivityCode).MaximumLength(10).Matches("^[0-9A-Za-z]+$").WithErrorCode(TaxErrorCodes.EtaSettingsInvalid)
            .When(x => !string.IsNullOrWhiteSpace(x.ActivityCode));
        RuleFor(x => x.PortalUrl).MaximumLength(200)
            .Must(u => Uri.TryCreate(u, UriKind.Absolute, out var uri) && uri.Scheme is "https" or "http").WithErrorCode(TaxErrorCodes.EtaSettingsInvalid)
            .When(x => !string.IsNullOrWhiteSpace(x.PortalUrl));
        RuleFor(x => x.BuyerIdThreshold).GreaterThanOrEqualTo(0).LessThanOrEqualTo(1_000_000_000m);
    }
}

public sealed class SaveEtaCredentialsRequestValidator : AbstractValidator<SaveEtaCredentialsRequest>
{
    public SaveEtaCredentialsRequestValidator()
    {
        RuleFor(x => x.ClientId).NotEmpty().MaximumLength(200);
        RuleFor(x => x.ClientSecret).NotEmpty().MaximumLength(500);
    }
}

public sealed class SaveUnitCodeRequestValidator : AbstractValidator<SaveUnitCodeRequest>
{
    public SaveUnitCodeRequestValidator()
    {
        RuleFor(x => x.Country).NotEmpty().Length(2);
        RuleFor(x => x.UnitCode).NotEmpty().MaximumLength(20);
        RuleFor(x => x.AuthorityCode).NotEmpty().MaximumLength(20);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
    }
}

public sealed record TaxCodeDto(
    Guid Id,
    string Country,
    string Code,
    string NameAr,
    string NameEn,
    TaxKind Kind,
    TaxRateKind RateKind,
    int CalculationOrder,
    bool CompoundBase,
    bool IncludedInLaterBases,
    string? OutputPurpose,
    string? InputPurpose,
    string? AuthorityTaxType,
    string? AuthoritySubtype,
    string? Category,
    string? ExemptionReasonCode,
    string? ExemptionReasonAr,
    string? ExemptionReasonEn,
    bool IsExport,
    bool IsActive,
    string? Notes,
    IReadOnlyList<TaxRatePeriod> Rates,
    bool InUse,
    string RowVersion);

public sealed record TaxCategoryDto(Guid Id, string Code, string NameAr, string NameEn, bool IsActive, string? Notes, IReadOnlyList<TaxCategoryCodeInfo> Codes,
    string RowVersion);

public sealed record TaxSettingsDto(Guid CompanyId, Guid? DefaultCategoryId, Guid? ExemptCodeId, Guid? ZeroRatedCodeId, Guid? ExportCodeId, Guid? OutOfScopeCodeId,
    string EInvoicingAdapter, decimal PersonIdThreshold, string Country, string RowVersion);

public sealed record PartnerTaxProfileDto(Guid PartnerId, TaxTreatment SalesTreatment, Guid? SalesTaxCodeId, TaxTreatment PurchaseTreatment, Guid? PurchaseTaxCodeId,
    Guid? PurchaseWithholdingCodeId, Guid? SalesWithholdingCodeId, string? Notes, string? RowVersion);

/// <summary>A partner whose documents do not simply take the items' taxes: its treatment, its own codes or its withholding.</summary>
public sealed record PartnerTaxProfileRow(Guid PartnerId, string PartnerCode, string PartnerNameAr, string PartnerNameEn, bool IsCustomer, bool IsVendor, string? TaxNumber,
    TaxTreatment SalesTreatment, Guid? SalesTaxCodeId, string? SalesTaxCode, TaxTreatment PurchaseTreatment, Guid? PurchaseTaxCodeId, string? PurchaseTaxCode,
    Guid? PurchaseWithholdingCodeId, string? PurchaseWithholdingCode, Guid? SalesWithholdingCodeId, string? SalesWithholdingCode, string? Notes);

public sealed record UnitCodeDto(Guid Id, string Country, string UnitCode, string AuthorityCode, string NameAr, string NameEn);

public sealed record TaxAdapterDto(string Key, string? Country, bool Submits);

public sealed record PreviewLine(string Description, decimal Quantity, decimal UnitPrice, decimal? DiscountPercent = null, decimal? DiscountAmount = null,
    Guid? TaxCategoryId = null, IReadOnlyList<Guid>? TaxCodeIds = null, string? ItemCode = null, string? UnitCode = null);

/// <summary>A synthetic document to preview the tax invoice template with (there are no sales invoices before P12).</summary>
public sealed record TaxInvoicePreviewRequest(
    Guid CompanyId,
    Guid BranchId,
    DateOnly Date,
    IReadOnlyList<PreviewLine> Lines,
    TaxDocumentKind Kind = TaxDocumentKind.Invoice,
    Guid? PartnerId = null,
    bool PricesIncludeTax = false,
    string Number = "PREVIEW-0001",
    string? CurrencyCode = null,
    Guid? TemplateId = null);

// ------------------------------------------------------------------------------------------------
// Tax codes and rates
// ------------------------------------------------------------------------------------------------

/// <summary>Tax codes and their effective-dated rates (SPEC §10.1, rule R9).</summary>
[ApiController]
[Route("api/tax/codes")]
public sealed class TaxCodesController(TaxDbContext db, TaxCodeService codes, TaxUsage usage) : ControllerBase
{
    [HttpGet]
    [HasPermission(TaxModule.Codes, PermissionAction.View)]
    public async Task<IReadOnlyList<TaxCodeDto>> List([FromQuery] string? country, [FromQuery] TaxKind? kind, [FromQuery] bool includeInactive = true,
        CancellationToken ct = default)
    {
        var query = db.Codes.AsNoTracking().Include(c => c.Rates).AsQueryable();
        if (!string.IsNullOrWhiteSpace(country))
        {
            var c = country.Trim().ToUpperInvariant();
            query = query.Where(x => x.Country == c);
        }

        if (kind is { } k)
        {
            query = query.Where(x => x.Kind == k);
        }

        if (!includeInactive)
        {
            query = query.Where(x => x.IsActive);
        }

        var list = await query.OrderBy(x => x.Country).ThenBy(x => x.CalculationOrder).ThenBy(x => x.Code).ToListAsync(ct);
        var used = (await db.Entries.Select(e => e.TaxCodeId).Distinct().ToListAsync(ct)).ToHashSet();
        return list.Select(x => ToDto(x, used.Contains(x.Id))).ToList();
    }

    [HttpGet("{id:guid}")]
    [HasPermission(TaxModule.Codes, PermissionAction.View)]
    public async Task<TaxCodeDto> Get(Guid id, CancellationToken ct)
    {
        var code = await FindAsync(id, tracking: false, ct);
        return ToDto(code, await usage.PostedAsync(id, ct));
    }

    [HttpPost]
    [HasPermission(TaxModule.Codes, PermissionAction.Create)]
    public async Task<TaxCodeDto> Create(SaveTaxCodeRequest request, CancellationToken ct) => ToDto(await codes.SaveAsync(null, request, ct), false);

    [HttpPut("{id:guid}")]
    [HasPermission(TaxModule.Codes, PermissionAction.Edit)]
    public async Task<TaxCodeDto> Update(Guid id, SaveTaxCodeRequest request, CancellationToken ct) =>
        ToDto(await codes.SaveAsync(await FindAsync(id, tracking: true, ct), request, ct), await usage.PostedAsync(id, ct));

    /// <summary>Moves an unused code to the recycle bin; a code used by documents, categories, profiles or settings stays (<c>TAX_CODE_IN_USE</c>).</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(TaxModule.Codes, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await codes.DeleteAsync(await FindAsync(id, tracking: true, ct), ct);
        return NoContent();
    }

    /// <summary>A new effective-dated rate; the open period before it ends the day before.</summary>
    [HttpPost("{id:guid}/rates")]
    [HasPermission(TaxModule.Codes, PermissionAction.Edit)]
    public async Task<TaxCodeDto> AddRate(Guid id, SaveTaxRateRequest request, CancellationToken ct) =>
        ToDto(await codes.AddRateAsync(await FindAsync(id, tracking: true, ct), request, ct), await usage.PostedAsync(id, ct));

    [HttpPut("{id:guid}/rates/{rateId:guid}")]
    [HasPermission(TaxModule.Codes, PermissionAction.Edit)]
    public async Task<TaxCodeDto> UpdateRate(Guid id, Guid rateId, SaveTaxRateRequest request, CancellationToken ct) =>
        ToDto(await codes.UpdateRateAsync(await FindAsync(id, tracking: true, ct), rateId, request, ct), await usage.PostedAsync(id, ct));

    [HttpDelete("{id:guid}/rates/{rateId:guid}")]
    [HasPermission(TaxModule.Codes, PermissionAction.Edit)]
    public async Task<TaxCodeDto> DeleteRate(Guid id, Guid rateId, CancellationToken ct) =>
        ToDto(await codes.DeleteRateAsync(await FindAsync(id, tracking: true, ct), rateId, ct), await usage.PostedAsync(id, ct));

    private async Task<TaxCode> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.Codes : db.Codes.AsNoTracking();
        return await query.Include(c => c.Rates).FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.CodeNotFound);
    }

    internal static TaxCodeDto ToDto(TaxCode c, bool inUse) => new(c.Id, c.Country, c.Code, c.NameAr, c.NameEn, c.Kind, c.RateKind, c.CalculationOrder, c.CompoundBase,
        c.IncludedInLaterBases, c.OutputPurpose, c.InputPurpose, c.AuthorityTaxType, c.AuthoritySubtype, c.Category, c.ExemptionReasonCode, c.ExemptionReasonAr,
        c.ExemptionReasonEn, c.IsExport, c.IsActive, c.Notes, c.ToInfo().Rates, inUse, Convert.ToBase64String(c.RowVersion));
}

// ------------------------------------------------------------------------------------------------
// Tax categories
// ------------------------------------------------------------------------------------------------

/// <summary>Tax categories: the item-level default of P9 (an item stores the category id).</summary>
[ApiController]
[Route("api/tax/categories")]
public sealed class TaxCategoriesController(TaxDbContext db, TaxSetupService setup, ITaxCategories categories) : ControllerBase
{
    [HttpGet]
    [HasPermission(TaxModule.Categories, PermissionAction.View)]
    public async Task<IReadOnlyList<TaxCategoryDto>> List(CancellationToken ct)
    {
        var infos = (await categories.ListAsync(false, ct)).ToDictionary(c => c.Id);
        var rows = await db.Categories.AsNoTracking().OrderBy(c => c.Code).ToListAsync(ct);
        return rows.Select(c => ToDto(c, infos.GetValueOrDefault(c.Id))).ToList();
    }

    [HttpGet("{id:guid}")]
    [HasPermission(TaxModule.Categories, PermissionAction.View)]
    public async Task<TaxCategoryDto> Get(Guid id, CancellationToken ct)
    {
        var category = await db.Categories.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.CategoryNotFound);
        return ToDto(category, await categories.FindAsync(id, ct));
    }

    [HttpPost]
    [HasPermission(TaxModule.Categories, PermissionAction.Create)]
    public async Task<TaxCategoryDto> Create(SaveTaxCategoryRequest request, CancellationToken ct)
    {
        var category = await setup.SaveCategoryAsync(null, request, ct);
        return ToDto(category, await categories.FindAsync(category.Id, ct));
    }

    [HttpPut("{id:guid}")]
    [HasPermission(TaxModule.Categories, PermissionAction.Edit)]
    public async Task<TaxCategoryDto> Update(Guid id, SaveTaxCategoryRequest request, CancellationToken ct)
    {
        var category = await db.Categories.Include(c => c.Codes).FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.CategoryNotFound);
        await setup.SaveCategoryAsync(category, request, ct);
        return ToDto(category, await categories.FindAsync(id, ct));
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(TaxModule.Categories, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var category = await db.Categories.FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.CategoryNotFound);
        await setup.DeleteCategoryAsync(category, ct);
        return NoContent();
    }

    private static TaxCategoryDto ToDto(TaxCategory c, TaxCategoryInfo? info) =>
        new(c.Id, c.Code, c.NameAr, c.NameEn, c.IsActive, c.Notes, info?.Codes ?? [], Convert.ToBase64String(c.RowVersion));
}

// ------------------------------------------------------------------------------------------------
// Setup: company settings, partner profiles, unit codes, adapters
// ------------------------------------------------------------------------------------------------

[ApiController]
[Route("api/tax")]
public sealed class TaxSetupController(
    TaxDbContext db,
    TaxSetupService setup,
    TaxCompanySetup companies,
    IOrganizationDirectory organization,
    IPartnerDirectory partners,
    ITaxAuthorityAdapters adapters) : ControllerBase
{
    /// <summary>A company's tax settings (created with its country's codes on first use).</summary>
    [HttpGet("settings")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public async Task<TaxSettingsDto> Settings([FromQuery] Guid companyId, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        return ToDto(await companies.EnsureAsync(company, ct), company.Country);
    }

    [HttpPut("settings")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<TaxSettingsDto> SaveSettings([FromQuery] Guid companyId, SaveTaxSettingsRequest request, CancellationToken ct)
    {
        var company = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        await companies.EnsureAsync(company, ct);
        return ToDto(await setup.SaveSettingsAsync(companyId, request, ct), company.Country);
    }

    /// <summary>The partners with a tax profile, by partner code.</summary>
    [HttpGet("partners/profiles")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<PartnerTaxProfileRow>> Profiles(CancellationToken ct)
    {
        var profiles = await db.PartnerProfiles.AsNoTracking().ToListAsync(ct);
        var found = await partners.FindManyAsync(profiles.Select(p => p.PartnerId), ct);
        var codes = await db.Codes.IgnoreQueryFilters().AsNoTracking().ToDictionaryAsync(c => c.Id, c => c.Code, ct);
        string? Code(Guid? id) => id is { } c ? codes.GetValueOrDefault(c) : null;
        return profiles.Where(p => found.ContainsKey(p.PartnerId)).Select(p =>
            {
                var partner = found[p.PartnerId];
                return new PartnerTaxProfileRow(p.PartnerId, partner.Code, partner.NameAr, partner.NameEn, partner.IsCustomer, partner.IsVendor, partner.TaxNumber, p.SalesTreatment,
                    p.SalesTaxCodeId, Code(p.SalesTaxCodeId), p.PurchaseTreatment, p.PurchaseTaxCodeId, Code(p.PurchaseTaxCodeId), p.PurchaseWithholdingCodeId,
                    Code(p.PurchaseWithholdingCodeId), p.SalesWithholdingCodeId, Code(p.SalesWithholdingCodeId), p.Notes);
            })
            .OrderBy(p => p.PartnerCode, StringComparer.OrdinalIgnoreCase).ToList();
    }

    [HttpGet("partners/{partnerId:guid}/profile")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public async Task<PartnerTaxProfileDto> Profile(Guid partnerId, CancellationToken ct)
    {
        _ = await partners.FindAsync(partnerId, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        var p = await db.PartnerProfiles.AsNoTracking().FirstOrDefaultAsync(x => x.PartnerId == partnerId, ct);
        return p is null
            ? new PartnerTaxProfileDto(partnerId, TaxTreatment.Standard, null, TaxTreatment.Standard, null, null, null, null, null)
            : ToDto(p);
    }

    [HttpPut("partners/{partnerId:guid}/profile")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<PartnerTaxProfileDto> SaveProfile(Guid partnerId, SavePartnerTaxProfileRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveProfileAsync(partnerId, request, ct));

    [HttpGet("unit-codes")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<UnitCodeDto>> Units([FromQuery] string? country, CancellationToken ct)
    {
        var query = db.UnitCodes.AsNoTracking();
        if (!string.IsNullOrWhiteSpace(country))
        {
            var c = country.Trim().ToUpperInvariant();
            query = query.Where(u => u.Country == c);
        }

        return (await query.OrderBy(u => u.Country).ThenBy(u => u.UnitCode).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpPost("unit-codes")]
    [HasPermission(TaxModule.Setup, PermissionAction.Create)]
    public async Task<UnitCodeDto> CreateUnit(SaveUnitCodeRequest request, CancellationToken ct) => ToDto(await setup.SaveUnitAsync(null, request, ct));

    [HttpPut("unit-codes/{id:guid}")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<UnitCodeDto> UpdateUnit(Guid id, SaveUnitCodeRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveUnitAsync(await db.UnitCodes.FirstOrDefaultAsync(u => u.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.UnitCodeNotFound), request, ct));

    [HttpDelete("unit-codes/{id:guid}")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteUnit(Guid id, CancellationToken ct)
    {
        var unit = await db.UnitCodes.FirstOrDefaultAsync(u => u.Id == id, ct) ?? throw ApiException.NotFound(TaxErrorCodes.UnitCodeNotFound);
        db.UnitCodes.Remove(unit);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("adapters")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public IReadOnlyList<TaxAdapterDto> Adapters() => adapters.All.Select(a => new TaxAdapterDto(a.Key, a.Country, a.Submits)).ToList();

    private static TaxSettingsDto ToDto(TaxSettings s, string country) => new(s.CompanyId, s.DefaultCategoryId, s.ExemptCodeId, s.ZeroRatedCodeId, s.ExportCodeId,
        s.OutOfScopeCodeId, s.EInvoicingAdapter, s.PersonIdThreshold, country, Convert.ToBase64String(s.RowVersion));

    private static PartnerTaxProfileDto ToDto(PartnerTaxProfile p) => new(p.PartnerId, p.SalesTreatment, p.SalesTaxCodeId, p.PurchaseTreatment, p.PurchaseTaxCodeId,
        p.PurchaseWithholdingCodeId, p.SalesWithholdingCodeId, p.Notes, Convert.ToBase64String(p.RowVersion));

    private static UnitCodeDto ToDto(UnitCodeMapping u) => new(u.Id, u.Country, u.UnitCode, u.AuthorityCode, u.NameAr, u.NameEn);
}

/// <summary>
/// The company's ETA e-receipt settings (D11, ADR 0015 §14): on from a date, the RIN and activity code, the environment and QR portal, the
/// buyer-id threshold, each branch's readiness, and the ERP-channel credentials (write-only, encrypted; P44 uses them).
/// </summary>
[ApiController]
[Route("api/tax/e-receipts")]
public sealed class TaxEReceiptsController(EtaReceiptSettingsService settings) : ControllerBase
{
    [HttpGet("settings")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public Task<EtaReceiptSettingsDto> Settings([FromQuery] Guid companyId, CancellationToken ct) => settings.GetAsync(companyId, ct);

    [HttpPut("settings")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public Task<EtaReceiptSettingsDto> Save([FromQuery] Guid companyId, SaveEtaReceiptSettingsRequest request, CancellationToken ct) =>
        settings.SaveAsync(companyId, request, ct);

    /// <summary>What a branch's tills put on their receipts (the seller, the portal, the threshold) and what it misses.</summary>
    [HttpGet("profile")]
    [HasPermission(TaxModule.Setup, PermissionAction.View)]
    public Task<EtaReceiptProfile> Profile([FromQuery] Guid companyId, [FromQuery] Guid branchId, CancellationToken ct) => settings.ProfileAsync(companyId, branchId, ct);

    [HttpPut("credentials")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> SaveCredentials([FromQuery] Guid companyId, SaveEtaCredentialsRequest request, CancellationToken ct)
    {
        await settings.SaveCredentialsAsync(companyId, request, ct);
        return NoContent();
    }

    [HttpDelete("credentials")]
    [HasPermission(TaxModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> ClearCredentials([FromQuery] Guid companyId, CancellationToken ct)
    {
        await settings.ClearCredentialsAsync(companyId, ct);
        return NoContent();
    }
}

// ------------------------------------------------------------------------------------------------
// The engine, readiness, register and printing
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The tax engine for document screens (any member of the tenant: sales reps, cashiers and purchasers type documents with tax). Like
/// the contract, it works whatever the plan.
/// </summary>
[ApiController]
[Route("api/tax")]
public sealed class TaxEngineController(ITaxEngine engine, IEInvoiceReadiness readiness, ITaxLedger ledger, ITaxInvoicePrint invoices, IPrintRenderer printer)
    : ControllerBase
{
    /// <summary>The taxes of a document, with each line's resolution path (category, partner, line) so the screen can explain them.</summary>
    [HttpPost("calculate")]
    [TenantMember]
    public Task<TaxDocumentResult> Calculate(TaxDocumentRequest request, CancellationToken ct) => engine.CalculateAsync(request, ct);

    [HttpGet("rules")]
    [TenantMember]
    public Task<TaxRoundingRules> Rules([FromQuery] Guid companyId, [FromQuery] string? currency, CancellationToken ct) => engine.RulesAsync(companyId, currency, ct);

    /// <summary>The active codes and their rates on a date: what the offline POS (P13) caches to calculate on its own.</summary>
    [HttpGet("rates")]
    [TenantMember]
    public Task<IReadOnlyList<TaxCalculationTax>> Rates([FromQuery] Guid companyId, [FromQuery] DateOnly date, CancellationToken ct) => engine.RatesOnAsync(companyId, date, ct);

    /// <summary>The mandatory e-invoice fields a document misses for its country. Nothing is sent.</summary>
    [HttpPost("einvoice/readiness")]
    [TenantMember]
    public Task<EInvoiceReadinessResult> Readiness(EInvoiceReadinessRequest request, CancellationToken ct) => readiness.CheckAsync(request, ct);

    [HttpGet("register/source")]
    [HasPermission(TaxModule.Ledger, PermissionAction.View)]
    public Task<IReadOnlyList<TaxEntryInfo>> Source([FromQuery] string sourceType, [FromQuery] Guid sourceId, CancellationToken ct) =>
        ledger.ForSourceAsync(sourceType, sourceId, ct);

    /// <summary>The country's tax invoice rendered for a synthetic document, to check the templates before P12 prints real invoices.</summary>
    [HttpPost("print/preview")]
    [HasPermission(TaxModule.Setup, PermissionAction.Print)]
    public async Task<IActionResult> Preview(TaxInvoicePreviewRequest r, CancellationToken ct)
    {
        var taxes = await engine.CalculateAsync(new TaxDocumentRequest
        {
            CompanyId = r.CompanyId, BranchId = r.BranchId, Date = r.Date, Direction = TaxDirection.Output, CurrencyCode = r.CurrencyCode, PartnerId = r.PartnerId,
            PricesIncludeTax = r.PricesIncludeTax, CheckOverridePermission = false,
            Lines = r.Lines.Select((l, i) => new TaxLineRequest
            {
                Key = (i + 1).ToString(System.Globalization.CultureInfo.InvariantCulture), Quantity = l.Quantity, UnitPrice = l.UnitPrice, DiscountPercent = l.DiscountPercent,
                DiscountAmount = l.DiscountAmount, TaxCategoryId = l.TaxCategoryId, TaxCodeIds = l.TaxCodeIds,
            }).ToList(),
        }, ct);
        var model = await invoices.BuildAsync(new TaxInvoicePrintRequest
        {
            CompanyId = r.CompanyId, BranchId = r.BranchId, Number = r.Number, Date = r.Date, Kind = r.Kind, PartnerId = r.PartnerId,
            Lines = r.Lines.Select(l => new TaxInvoicePrintLine(l.Description, l.ItemCode, l.UnitCode)).ToList(), Taxes = taxes, Status = "Preview",
        }, ct);
        var file = await printer.RenderAsync(ITaxInvoicePrint.PrintableKey, model, r.TemplateId, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}

/// <summary>The VAT return and the withholding report (drafts for the accountant) as JSON, Excel or PDF.</summary>
[ApiController]
[Route("api/tax/reports")]
public sealed class TaxReportsController(TaxReports reports, ITableExporter exporter) : ControllerBase
{
    [HttpGet("vat-return")]
    [HasPermission(TaxModule.Reports, PermissionAction.View)]
    public Task<VatReturnReport> VatReturn([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? branchId,
        [FromQuery] string? registration, CancellationToken ct) => reports.VatReturnAsync(companyId, from, to, branchId, registration, ct);

    [HttpGet("vat-return/export")]
    [HasPermission(TaxModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> VatReturnExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? branchId,
        [FromQuery] string? registration, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var arabic = (lang ?? "ar") == "ar";
        var file = await exporter.ExportAsync(TaxReportTables.VatReturn(await reports.VatReturnAsync(companyId, from, to, branchId, registration, ct), arabic), format,
            arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    /// <summary>Withholding by party and code: deducted from vendors (Input) and by customers (Output).</summary>
    [HttpGet("withholding")]
    [HasPermission(TaxModule.Reports, PermissionAction.View)]
    public Task<WithholdingReport> Withholding([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? branchId,
        [FromQuery] TaxDirection? direction, CancellationToken ct) => reports.WithholdingAsync(companyId, from, to, branchId, direction, ct);

    [HttpGet("withholding/export")]
    [HasPermission(TaxModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> WithholdingExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? branchId,
        [FromQuery] TaxDirection? direction, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var arabic = (lang ?? "ar") == "ar";
        var file = await exporter.ExportAsync(TaxReportTables.Withholding(await reports.WithholdingAsync(companyId, from, to, branchId, direction, ct), arabic), format,
            arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}
