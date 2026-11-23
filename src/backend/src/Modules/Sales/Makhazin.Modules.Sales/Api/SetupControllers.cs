using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Application;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Api;

public sealed class SavePriceListRequestValidator : AbstractValidator<SavePriceListRequest>
{
    public SavePriceListRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.CurrencyCode).NotEmpty().Length(3);
    }
}

public sealed class SaveDiscountRuleRequestValidator : AbstractValidator<SaveDiscountRuleRequest>
{
    public SaveDiscountRuleRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
    }
}

public sealed class SaveRepRequestValidator : AbstractValidator<SaveRepRequest>
{
    public SaveRepRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
    }
}

public sealed record PriceListDto(Guid Id, string Code, string NameAr, string NameEn, PriceListKind Kind, string CurrencyCode, bool PricesIncludeTax, bool IsDefault,
    Guid? CompanyId, DateOnly? ValidFrom, DateOnly? ValidTo, bool IsActive, string? Notes, IReadOnlyList<PriceListLineInfo> Lines, string RowVersion);

public sealed record DiscountRuleDto(Guid Id, string Code, string NameAr, string NameEn, DiscountKind Kind, decimal Value, Guid? ItemId, Guid? ItemGroupId, Guid? CustomerId,
    Guid? PartnerGroupId, decimal MinQuantity, decimal BuyQuantity, decimal FreeQuantity, Guid? FreeItemId, string? CurrencyCode, DateOnly? ValidFrom, DateOnly? ValidTo,
    int Priority, bool Stackable, Guid? CompanyId, bool IsActive, string? Notes, string RowVersion);

public sealed record RepDto(Guid Id, string Code, string NameAr, string NameEn, Guid? UserId, Guid? BranchId, string? Email, string? Phone, CommissionBasis CommissionBasis,
    decimal CommissionPercent, Guid? DimensionValueId, bool IsActive, IReadOnlyList<RepRateBody> Rates, string RowVersion);

public sealed record TargetDto(Guid CompanyId, int Year, int Month, decimal Amount);

public sealed record CustomerProfileDto(Guid PartnerId, Guid? SalesRepId, Guid? PriceListId, decimal? CreditLimit, string? CreditLimitCurrency, int? MaxOverdueDays,
    CustomerCreditControl CreditControl, string? Notes, string? RowVersion);

/// <summary>A customer's credit position in a company now: the policy and, when it applies, the check of an order of <c>amount</c>.</summary>
public sealed record CustomerCreditDto(CreditPolicy Policy, CreditExposure Exposure, decimal OpenOrdersBase, CreditCheckResult Check);

/// <summary>Price lists (SPEC §7 "قوائم أسعار متعددة: جملة، قطاعي، موزعين، لكل عملة، وبفترة صلاحية"): per unit, with quantity breaks and minimum prices.</summary>
[ApiController]
[Route("api/sales/price-lists")]
public sealed class PriceListsController(SalesDbContext db, PricingAdmin admin, TenantDatabase database) : ControllerBase
{
    [HttpGet]
    [HasPermission(SalesModule.PriceLists, PermissionAction.View)]
    public async Task<IReadOnlyList<PriceListDto>> List(CancellationToken ct) =>
        (await db.PriceLists.AsNoTracking().OrderBy(l => l.Code).ToListAsync(ct)).Select(l => ToDto(l, [])).ToList();

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.View)]
    public async Task<PriceListDto> Get(Guid id, CancellationToken ct)
    {
        var list = await db.PriceLists.AsNoTracking().Include(l => l.Lines).FirstOrDefaultAsync(l => l.Id == id, ct) ?? throw ApiException.NotFound();
        return ToDto(list, list.Lines.OrderBy(l => l.ItemId).ThenBy(l => l.MinQuantity).Select(l => l.ToInfo()).ToList());
    }

    [HttpPost]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Create)]
    public async Task<PriceListDto> Create(SavePriceListRequest body, CancellationToken ct)
    {
        var list = new PriceList();
        await database.InTransactionAsync(async () =>
        {
            db.PriceLists.Add(list);
            await admin.ApplyAsync(list, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await Get(list.Id, ct);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Edit)]
    public async Task<PriceListDto> Update(Guid id, SavePriceListRequest body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var list = await db.PriceLists.Include(l => l.Lines).FirstOrDefaultAsync(l => l.Id == id, ct) ?? throw ApiException.NotFound();
            if (!string.IsNullOrEmpty(body.RowVersion))
            {
                db.Entry(list).Property(l => l.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
            }

            await admin.ApplyAsync(list, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await Get(id, ct);
    }

    /// <summary>Adds prices to a list (a price of the same item, unit, minimum quantity and start replaces the existing one).</summary>
    [HttpPost("{id:guid}/lines")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Edit)]
    public async Task<PriceListDto> AddLines(Guid id, IReadOnlyList<PriceListLineBody> lines, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var list = await db.PriceLists.Include(l => l.Lines).FirstOrDefaultAsync(l => l.Id == id, ct) ?? throw ApiException.NotFound();
            await admin.AddLinesAsync(list, lines, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await Get(id, ct);
    }

    /// <summary>Moves the list to the recycle bin.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var list = await db.PriceLists.FirstOrDefaultAsync(l => l.Id == id, ct) ?? throw ApiException.NotFound();
        db.PriceLists.Remove(list);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private static PriceListDto ToDto(PriceList l, IReadOnlyList<PriceListLineInfo> lines) => new(l.Id, l.Code, l.NameAr, l.NameEn, l.Kind, l.CurrencyCode, l.PricesIncludeTax,
        l.IsDefault, l.CompanyId, l.ValidFrom, l.ValidTo, l.IsActive, l.Notes, lines, Convert.ToBase64String(l.RowVersion));
}

/// <summary>Items' own sales prices and minimum prices per currency and unit (the last fallback of the resolution).</summary>
[ApiController]
[Route("api/sales/item-prices")]
public sealed class ItemPricesController(SalesDbContext db, PricingAdmin admin) : ControllerBase
{
    [HttpGet]
    [HasPermission(SalesModule.PriceLists, PermissionAction.View)]
    public async Task<IReadOnlyList<ItemPriceInfo>> List([FromQuery] Guid? itemId, CancellationToken ct) =>
        (await db.ItemPrices.AsNoTracking().Where(p => itemId == null || p.ItemId == itemId).OrderBy(p => p.ItemId).ThenBy(p => p.CurrencyCode).Take(5000).ToListAsync(ct))
        .Select(p => p.ToInfo()).ToList();

    [HttpPut]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Edit)]
    public async Task<ItemPriceInfo> Save(SaveItemPriceRequest body, CancellationToken ct)
    {
        var row = await admin.SaveItemPriceAsync(body, ct);
        await db.SaveChangesAsync(ct);
        return row.ToInfo();
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        db.ItemPrices.Remove(await db.ItemPrices.FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound());
        await db.SaveChangesAsync(ct);
        return NoContent();
    }
}

/// <summary>Discount rules (percent, amount, buy X get Y; per item, item group, customer or customer group; priority and stacking, ADR 0014 §4).</summary>
[ApiController]
[Route("api/sales/discount-rules")]
public sealed class DiscountRulesController(SalesDbContext db, PricingAdmin admin) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Discounts, PermissionAction.View)]
    public async Task<DiscountRuleDto> Get(Guid id, CancellationToken ct) =>
        ToDto(await db.DiscountRules.AsNoTracking().FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound());

    [HttpPost]
    [HasPermission(SalesModule.Discounts, PermissionAction.Create)]
    public async Task<DiscountRuleDto> Create(SaveDiscountRuleRequest body, CancellationToken ct)
    {
        var rule = new DiscountRule();
        await admin.ApplyAsync(rule, body, ct);
        db.DiscountRules.Add(rule);
        await db.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Discounts, PermissionAction.Edit)]
    public async Task<DiscountRuleDto> Update(Guid id, SaveDiscountRuleRequest body, CancellationToken ct)
    {
        var rule = await db.DiscountRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (!string.IsNullOrEmpty(body.RowVersion))
        {
            db.Entry(rule).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
        }

        await admin.ApplyAsync(rule, body, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(rule);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(SalesModule.Discounts, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        db.DiscountRules.Remove(await db.DiscountRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound());
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private static DiscountRuleDto ToDto(DiscountRule r) => new(r.Id, r.Code, r.NameAr, r.NameEn, r.Kind, r.Value, r.ItemId, r.ItemGroupId, r.CustomerId, r.PartnerGroupId,
        r.MinQuantity, r.BuyQuantity, r.FreeQuantity, r.FreeItemId, r.CurrencyCode, r.ValidFrom, r.ValidTo, r.Priority, r.Stackable, r.CompanyId, r.IsActive, r.Notes,
        Convert.ToBase64String(r.RowVersion));
}

/// <summary>Price resolution for a line (list price, rule discounts, minimum, free goods) and the offline snapshot P13 caches.</summary>
[ApiController]
[Route("api/sales/pricing")]
public sealed class PricingController(ISalesPricing pricing, SalesAccess access) : ControllerBase
{
    [HttpGet("resolve")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.View)]
    public async Task<ResolvedPrice> Resolve([FromQuery] Guid companyId, [FromQuery] Guid itemId, [FromQuery] DateOnly date, [FromQuery] decimal quantity = 1,
        [FromQuery] Guid? unitId = null, [FromQuery] string? currency = null, [FromQuery] Guid? customerId = null, [FromQuery] Guid? priceListId = null,
        [FromQuery] decimal? exchangeRate = null, CancellationToken ct = default)
    {
        if (customerId is { } customer)
        {
            await access.EnsureCustomerAsync(customer, ct);
        }

        return await pricing.ResolveAsync(new PriceRequest(companyId, itemId, quantity, date, unitId, currency, customerId, exchangeRate, priceListId), ct);
    }

    [HttpGet("snapshot")]
    [HasPermission(SalesModule.PriceLists, PermissionAction.View)]
    public Task<PricingSnapshot> Snapshot([FromQuery] Guid companyId, [FromQuery] DateOnly? date, CancellationToken ct) => pricing.SnapshotAsync(companyId, date, ct);
}

/// <summary>Sales reps (mirrored into the ledger's sales-rep dimension), their item-group commission rates and monthly targets.</summary>
[ApiController]
[Route("api/sales/reps")]
public sealed class RepsController(SalesDbContext db, SalesReps reps, TenantDatabase database) : ControllerBase
{
    [HttpGet]
    [HasPermission(SalesModule.Reps, PermissionAction.View)]
    public async Task<IReadOnlyList<RepDto>> List(CancellationToken ct) =>
        (await db.Reps.AsNoTracking().Include(r => r.Rates).OrderBy(r => r.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Reps, PermissionAction.View)]
    public async Task<RepDto> Get(Guid id, CancellationToken ct) =>
        ToDto(await db.Reps.AsNoTracking().Include(r => r.Rates).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound());

    [HttpPost]
    [HasPermission(SalesModule.Reps, PermissionAction.Create)]
    public async Task<RepDto> Create(SaveRepRequest body, CancellationToken ct)
    {
        var rep = new SalesRep();
        await database.InTransactionAsync(async () =>
        {
            db.Reps.Add(rep);
            await reps.ApplyAsync(rep, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await Get(rep.Id, ct);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Reps, PermissionAction.Edit)]
    public async Task<RepDto> Update(Guid id, SaveRepRequest body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var rep = await db.Reps.Include(r => r.Rates).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
            if (!string.IsNullOrEmpty(body.RowVersion))
            {
                db.Entry(rep).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
            }

            await reps.ApplyAsync(rep, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await Get(id, ct);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(SalesModule.Reps, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        db.Reps.Remove(await db.Reps.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound());
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("{id:guid}/targets")]
    [HasPermission(SalesModule.Reps, PermissionAction.View)]
    public async Task<IReadOnlyList<TargetDto>> Targets(Guid id, [FromQuery] int? year, CancellationToken ct) =>
        await db.Targets.AsNoTracking().Where(t => t.RepId == id && (year == null || t.Year == year)).OrderBy(t => t.Year).ThenBy(t => t.Month)
            .Select(t => new TargetDto(t.CompanyId, t.Year, t.Month, t.Amount)).ToListAsync(ct);

    /// <summary>Sets monthly targets (an amount of zero removes the month).</summary>
    [HttpPut("{id:guid}/targets")]
    [HasPermission(SalesModule.Reps, PermissionAction.Edit)]
    public async Task<IReadOnlyList<TargetDto>> SetTargets(Guid id, IReadOnlyList<TargetBody> body, CancellationToken ct)
    {
        var rep = await db.Reps.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        await reps.SetTargetsAsync(rep, body, ct);
        await db.SaveChangesAsync(ct);
        return await Targets(id, null, ct);
    }

    private static RepDto ToDto(SalesRep r) => new(r.Id, r.Code, r.NameAr, r.NameEn, r.UserId, r.BranchId, r.Email, r.Phone, r.CommissionBasis, r.CommissionPercent,
        r.DimensionValueId, r.IsActive, r.Rates.Select(x => new RepRateBody(x.ItemGroupId, x.Percent)).ToList(), Convert.ToBase64String(r.RowVersion));
}

/// <summary>
/// The sales profile of a customer (rep, price list, credit limit by amount and days, block or approval) and its credit position. The region,
/// terms and contacts stay on the partner (P6); the statement is P6's (<c>/api/partners/{id}/statement/email</c>), scoped to the rep's customers.
/// </summary>
[ApiController]
[Route("api/sales/customers/{partnerId:guid}")]
public sealed class CustomerProfilesController(SalesDbContext db, SalesAccess access, SalesLookups lookups, CustomerProfileService profiles, SalesProgress progress,
    IPartnerLedger ledger, TimeProvider time) : ControllerBase
{
    [HttpGet("profile")]
    [HasPermission(SalesModule.Setup, PermissionAction.View)]
    public async Task<CustomerProfileDto> Get(Guid partnerId, CancellationToken ct)
    {
        await lookups.CustomerAsync(partnerId, ct, "partnerId");
        await access.EnsureCustomerAsync(partnerId, ct, "partnerId");
        var p = await db.CustomerProfiles.AsNoTracking().FirstOrDefaultAsync(x => x.PartnerId == partnerId, ct);
        return p is null
            ? new CustomerProfileDto(partnerId, null, null, null, null, null, CustomerCreditControl.Inherit, null, null)
            : new CustomerProfileDto(partnerId, p.SalesRepId, p.PriceListId, p.CreditLimit, p.CreditLimitCurrency, p.MaxOverdueDays, p.CreditControl, p.Notes,
                Convert.ToBase64String(p.RowVersion));
    }

    [HttpPut("profile")]
    [HasPermission(SalesModule.Setup, PermissionAction.Edit)]
    public async Task<CustomerProfileDto> Save(Guid partnerId, SaveCustomerProfileRequest body, CancellationToken ct)
    {
        await lookups.CustomerAsync(partnerId, ct, "partnerId");
        await access.EnsureCustomerAsync(partnerId, ct, "partnerId");
        if (body.SalesRepId is { } rep && !await db.Reps.AnyAsync(r => r.Id == rep, ct))
        {
            throw ApiException.Validation("salesRepId", SalesErrorCodes.RepNotFound);
        }

        if (body.PriceListId is { } list && !await db.PriceLists.AnyAsync(l => l.Id == list, ct))
        {
            throw ApiException.Validation("priceListId", SalesErrorCodes.PriceListNotFound);
        }

        if (body.CreditLimit < 0 || body.MaxOverdueDays < 0)
        {
            throw ApiException.Validation("creditLimit", "MUST_BE_POSITIVE");
        }

        var p = await db.CustomerProfiles.FirstOrDefaultAsync(x => x.PartnerId == partnerId, ct);
        if (p is null)
        {
            p = new CustomerProfile { PartnerId = partnerId };
            db.CustomerProfiles.Add(p);
        }
        else if (!string.IsNullOrEmpty(body.RowVersion))
        {
            db.Entry(p).Property(x => x.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
        }

        p.SalesRepId = body.SalesRepId;
        p.PriceListId = body.PriceListId;
        p.CreditLimit = body.CreditLimit;
        p.CreditLimitCurrency = string.IsNullOrWhiteSpace(body.CreditLimitCurrency) ? null : body.CreditLimitCurrency.Trim().ToUpperInvariant();
        p.MaxOverdueDays = body.MaxOverdueDays;
        p.CreditControl = body.CreditControl;
        p.Notes = SalesText.Trim(body.Notes, 500);
        await db.SaveChangesAsync(ct);
        profiles.Forget(partnerId);
        return await Get(partnerId, ct);
    }

    /// <summary>The customer's credit in a company now, and what an order of <c>amount</c> (base currency) would do to it.</summary>
    [HttpGet("credit")]
    [HasPermission(SalesModule.Orders, PermissionAction.View)]
    public async Task<CustomerCreditDto> Credit(Guid partnerId, [FromQuery] Guid companyId, [FromQuery] decimal amount = 0, CancellationToken ct = default)
    {
        await lookups.CustomerAsync(partnerId, ct, "partnerId");
        await access.EnsureCustomerAsync(partnerId, ct, "partnerId");
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var today = SalesText.Today(time, company.TimeZone);
        var policy = await profiles.PolicyAsync(companyId, partnerId, today, ct);
        var exposure = await ledger.CreditExposureAsync(companyId, partnerId, today, ct);
        var open = await progress.OpenOrdersBaseAsync(companyId, partnerId, null, ct);
        return new CustomerCreditDto(policy, exposure, open,
            CreditCheck.Evaluate(policy, new CreditPosition(exposure.BalanceBase, open, amount, exposure.OldestOverdueDays, exposure.OverdueBase)));
    }
}

/// <summary>The sales settings of a company (credit control, the actions on discounts above the limit and prices below the minimum, reservations...).</summary>
[ApiController]
[Route("api/sales/settings")]
public sealed class SalesSettingsController(SalesDbContext db, SalesSettingsService settings, SalesLookups lookups) : ControllerBase
{
    [HttpGet]
    [HasPermission(SalesModule.Setup, PermissionAction.View)]
    public Task<SalesSettings> Get([FromQuery] Guid companyId, CancellationToken ct) => settings.GetAsync(companyId, ct);

    [HttpPut]
    [HasPermission(SalesModule.Setup, PermissionAction.Edit)]
    public async Task<SalesSettings> Save([FromQuery] Guid companyId, SaveSettingsRequest body, CancellationToken ct)
    {
        _ = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        if (body.QuotationValidityDays is < 0 or > 3650 || body.QuotationExpiryAlertDays < 0 || body.LateDeliveryGraceDays < 0 || body.DefaultMaxOverdueDays < 0)
        {
            throw ApiException.Validation("quotationValidityDays", "OUT_OF_RANGE");
        }

        var s = await db.Settings.FirstOrDefaultAsync(x => x.CompanyId == companyId, ct);
        if (s is null)
        {
            s = new SalesSettings { CompanyId = companyId };
            db.Settings.Add(s);
        }

        s.CreditControl = body.CreditControl;
        s.DefaultMaxOverdueDays = body.DefaultMaxOverdueDays;
        s.DiscountLimitAction = body.DiscountLimitAction;
        s.BelowMinimumAction = body.BelowMinimumAction;
        s.InvoiceBeforeDelivery = body.InvoiceBeforeDelivery;
        s.Reservation = body.Reservation;
        s.PostDiscountsSeparately = body.PostDiscountsSeparately;
        s.PricesIncludeTax = body.PricesIncludeTax;
        s.QuotationValidityDays = body.QuotationValidityDays;
        s.QuotationExpiryAlertDays = body.QuotationExpiryAlertDays;
        s.LateDeliveryGraceDays = body.LateDeliveryGraceDays;
        s.ReturnsToInspection = body.ReturnsToInspection;
        await db.SaveChangesAsync(ct);
        settings.Forget(companyId);
        return s;
    }
}

/// <summary>
/// The sales reports as JSON, Excel and PDF (cost and margin hidden without their permissions, in exports too). Receivables aging is P6's report
/// (<c>/api/partners/reports/aging?role=Customer</c>), the statement P6's (<c>/api/partners/{id}/statement</c>, also by email).
/// </summary>
[ApiController]
[Route("api/sales/reports")]
public sealed class SalesReportsController(SalesReports reports, ITableExporter exporter) : ControllerBase
{
    /// <summary>Sales by customer, item, item group, rep, region or branch (<c>groupBy</c>).</summary>
    [HttpGet("sales")]
    [HasPermission(SalesModule.Reports, PermissionAction.View)]
    public Task<SalesAnalysisReport> Sales([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] string? groupBy, CancellationToken ct) =>
        reports.AnalysisAsync(companyId, from, to, groupBy ?? "customer", ct);

    [HttpGet("sales/export")]
    [HasPermission(SalesModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> SalesExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] string? groupBy,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(SalesReportTables.Analysis(await reports.AnalysisAsync(companyId, from, to, groupBy ?? "customer", ct)), format, lang, ct);

    [HttpGet("invoice-margins")]
    [HasPermission(SalesModule.Reports, PermissionAction.View)]
    public Task<IReadOnlyList<InvoiceMarginRow>> InvoiceMargins([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, CancellationToken ct) =>
        reports.InvoiceMarginsAsync(companyId, from, to, ct);

    [HttpGet("invoice-margins/export")]
    [HasPermission(SalesModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> InvoiceMarginsExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] string format,
        [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(SalesReportTables.InvoiceMargins(await reports.InvoiceMarginsAsync(companyId, from, to, ct)), format, lang, ct);

    [HttpGet("open-orders")]
    [HasPermission(SalesModule.Reports, PermissionAction.View)]
    public Task<OpenOrdersReport> OpenOrders([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? customerId, [FromQuery] bool lateOnly,
        CancellationToken ct) => reports.OpenOrdersAsync(companyId, asOf, customerId, lateOnly, ct);

    [HttpGet("open-orders/export")]
    [HasPermission(SalesModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> OpenOrdersExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? customerId, [FromQuery] bool lateOnly,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(SalesReportTables.OpenOrders(await reports.OpenOrdersAsync(companyId, asOf, customerId, lateOnly, ct)), format, lang, ct);

    [HttpGet("commissions")]
    [HasPermission(SalesModule.Reports, PermissionAction.View)]
    public Task<CommissionReport> Commissions([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? repId, CancellationToken ct) =>
        reports.CommissionsAsync(companyId, from, to, repId, ct);

    [HttpGet("commissions/export")]
    [HasPermission(SalesModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> CommissionsExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? repId,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(SalesReportTables.Commissions(await reports.CommissionsAsync(companyId, from, to, repId, ct)), format, lang, ct);

    private async Task<IActionResult> FileAsync(ExportTable table, string format, string? lang, CancellationToken ct)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var arabic = (lang ?? "ar") == "ar";
        var file = await exporter.ExportAsync(table, format, arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}
