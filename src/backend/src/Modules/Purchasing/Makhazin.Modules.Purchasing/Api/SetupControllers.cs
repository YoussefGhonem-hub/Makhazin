using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Purchasing.Application;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Api;

public sealed record PurchasingSettingsDto(Guid CompanyId, decimal OverReceiptPercent, decimal UnderReceiptPercent, decimal MatchQuantityPercent, decimal MatchPricePercent,
    decimal MatchAmountTolerance, BillFxTreatment BillFxDifference, CreatorPaymentPolicy CreatorPayment, decimal PriceWeight, decimal LeadTimeWeight, decimal PaymentTermsWeight,
    int LateOrderGraceDays, int BillDueAlertDays);

public sealed record ToleranceDto(Guid Id, Guid? PartnerId, Guid? ItemId, decimal? OverReceiptPercent, decimal? UnderReceiptPercent, decimal? MatchQuantityPercent,
    decimal? MatchPricePercent);

public sealed record SaveToleranceRequest(Guid? PartnerId, Guid? ItemId, decimal? OverReceiptPercent = null, decimal? UnderReceiptPercent = null,
    decimal? MatchQuantityPercent = null, decimal? MatchPricePercent = null);

public sealed record VendorPriceDto(Guid Id, Guid PartnerId, Guid ItemId, Guid UnitId, string CurrencyCode,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice, decimal MinQuantity, DateOnly? ValidFrom, DateOnly? ValidTo, string? VendorItemCode,
    int? LeadTimeDays, string? Notes, bool IsActive);

/// <summary>The purchasing settings of a company (tolerances, the three-way match, FX on bills, the creator-pays policy, RFQ weights, alerts) and the tolerance overrides.</summary>
[ApiController]
[Route("api/purchasing")]
public sealed class PurchasingSetupController(PurchasingDbContext db, PurchasingSettingsService settings, PurchasingLookups lookups) : ControllerBase
{
    [HttpGet("settings")]
    [HasPermission(PurchasingModule.Setup, PermissionAction.View)]
    public async Task<PurchasingSettingsDto> Get([FromQuery] Guid companyId, CancellationToken ct) => ToDto(await settings.GetAsync(companyId, ct));

    [HttpPut("settings")]
    [HasPermission(PurchasingModule.Setup, PermissionAction.Edit)]
    public async Task<PurchasingSettingsDto> Save([FromQuery] Guid companyId, PurchasingSettingsDto body, CancellationToken ct)
    {
        _ = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        if (new[] { body.OverReceiptPercent, body.UnderReceiptPercent, body.MatchQuantityPercent, body.MatchPricePercent }.Any(p => !Domain.Tolerances.IsValidPercent(p))
            || body.MatchAmountTolerance < 0 || body.LateOrderGraceDays < 0 || body.BillDueAlertDays < 0)
        {
            throw ApiException.Validation("tolerances", PurchasingErrorCodes.InvalidTolerance);
        }

        if (!new ComparisonWeights(body.PriceWeight, body.LeadTimeWeight, body.PaymentTermsWeight).IsValid)
        {
            throw ApiException.Validation("priceWeight", PurchasingErrorCodes.InvalidWeights);
        }

        var s = await db.Settings.FirstOrDefaultAsync(x => x.CompanyId == companyId, ct);
        if (s is null)
        {
            s = new PurchasingSettings { CompanyId = companyId };
            db.Settings.Add(s);
        }

        s.OverReceiptPercent = body.OverReceiptPercent;
        s.UnderReceiptPercent = body.UnderReceiptPercent;
        s.MatchQuantityPercent = body.MatchQuantityPercent;
        s.MatchPricePercent = body.MatchPricePercent;
        s.MatchAmountTolerance = body.MatchAmountTolerance;
        s.BillFxDifference = body.BillFxDifference;
        s.CreatorPayment = body.CreatorPayment;
        s.PriceWeight = body.PriceWeight;
        s.LeadTimeWeight = body.LeadTimeWeight;
        s.PaymentTermsWeight = body.PaymentTermsWeight;
        s.LateOrderGraceDays = body.LateOrderGraceDays;
        s.BillDueAlertDays = body.BillDueAlertDays;
        await db.SaveChangesAsync(ct);
        return ToDto(s);
    }

    [HttpGet("tolerances")]
    [HasPermission(PurchasingModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<ToleranceDto>> Tolerances([FromQuery] Guid? partnerId, [FromQuery] Guid? itemId, CancellationToken ct) =>
        await db.Tolerances.AsNoTracking().Where(t => (partnerId == null || t.PartnerId == partnerId) && (itemId == null || t.ItemId == itemId))
            .Select(t => new ToleranceDto(t.Id, t.PartnerId, t.ItemId, t.OverReceiptPercent, t.UnderReceiptPercent, t.MatchQuantityPercent, t.MatchPricePercent)).ToListAsync(ct);

    /// <summary>Sets the override of a vendor, an item or a vendor's item (one per pair; null fields keep the company's).</summary>
    [HttpPut("tolerances")]
    [HasPermission(PurchasingModule.Setup, PermissionAction.Edit)]
    public async Task<ToleranceDto> SaveTolerance(SaveToleranceRequest body, CancellationToken ct)
    {
        if (body.PartnerId is null && body.ItemId is null
            || new[] { body.OverReceiptPercent, body.UnderReceiptPercent, body.MatchQuantityPercent, body.MatchPricePercent }.Any(p => !Domain.Tolerances.IsValidPercent(p)))
        {
            throw ApiException.Validation("partnerId", PurchasingErrorCodes.InvalidTolerance);
        }

        if (body.PartnerId is { } vendorId)
        {
            await lookups.VendorAsync(vendorId, ct, "partnerId");
        }

        if (body.ItemId is { } itemId)
        {
            PurchasingLookups.Purchasable(await lookups.ItemsAsync([itemId], ct), itemId, "itemId");
        }

        var t = await db.Tolerances.FirstOrDefaultAsync(x => x.PartnerId == body.PartnerId && x.ItemId == body.ItemId, ct);
        if (t is null)
        {
            t = new ToleranceOverride { PartnerId = body.PartnerId, ItemId = body.ItemId };
            db.Tolerances.Add(t);
        }

        t.OverReceiptPercent = body.OverReceiptPercent;
        t.UnderReceiptPercent = body.UnderReceiptPercent;
        t.MatchQuantityPercent = body.MatchQuantityPercent;
        t.MatchPricePercent = body.MatchPricePercent;
        await db.SaveChangesAsync(ct);
        return new ToleranceDto(t.Id, t.PartnerId, t.ItemId, t.OverReceiptPercent, t.UnderReceiptPercent, t.MatchQuantityPercent, t.MatchPricePercent);
    }

    [HttpDelete("tolerances/{id:guid}")]
    [HasPermission(PurchasingModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteTolerance(Guid id, CancellationToken ct)
    {
        var t = await db.Tolerances.FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        db.Tolerances.Remove(t);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private static PurchasingSettingsDto ToDto(PurchasingSettings s) => new(s.CompanyId, s.OverReceiptPercent, s.UnderReceiptPercent, s.MatchQuantityPercent, s.MatchPricePercent,
        s.MatchAmountTolerance, s.BillFxDifference, s.CreatorPayment, s.PriceWeight, s.LeadTimeWeight, s.PaymentTermsWeight, s.LateOrderGraceDays, s.BillDueAlertDays);
}

/// <summary>Vendor price lists (the list is <c>/api/lists/pu.priceLists</c>, the import <c>pu.priceLists</c>); prices need "view purchase price" to read and write.</summary>
[ApiController]
[Route("api/purchasing/price-lists")]
public sealed class VendorPricesController(PurchasingDbContext db, PurchasingAccess access, VendorPriceService prices) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.PriceLists, PermissionAction.Create)]
    public async Task<VendorPriceDto> Create(SaveVendorPriceRequest body, CancellationToken ct)
    {
        await access.DemandAsync(Permissions.Sensitive.ViewPurchasePrice, ct);
        var price = await prices.SaveAsync(null, body, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(price);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.PriceLists, PermissionAction.View)]
    public async Task<VendorPriceDto> Get(Guid id, CancellationToken ct) =>
        ToDto(await db.VendorPrices.AsNoTracking().FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound());

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.PriceLists, PermissionAction.Edit)]
    public async Task<VendorPriceDto> Update(Guid id, SaveVendorPriceRequest body, CancellationToken ct)
    {
        await access.DemandAsync(Permissions.Sensitive.ViewPurchasePrice, ct);
        var price = await db.VendorPrices.FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound();
        await prices.SaveAsync(price, body, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(price);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(PurchasingModule.PriceLists, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var price = await db.VendorPrices.FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound();
        db.VendorPrices.Remove(price);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private static VendorPriceDto ToDto(VendorPrice p) => new(p.Id, p.PartnerId, p.ItemId, p.UnitId, p.CurrencyCode, p.UnitPrice, p.MinQuantity, p.ValidFrom, p.ValidTo,
        p.VendorItemCode, p.LeadTimeDays, p.Notes, p.IsActive);
}

/// <summary>
/// The purchasing reports as JSON, Excel or PDF (<c>/export?format=xlsx|pdf&amp;lang=ar|en</c>). Vendor payables by age are P6's aging with the vendor
/// role: <c>/api/partners/reports/aging?companyId=…&amp;role=Vendor</c>.
/// </summary>
[ApiController]
[Route("api/purchasing/reports")]
public sealed class PurchasingReportsController(PurchasingReports reports, VendorRatingService ratings, ITableExporter exporter) : ControllerBase
{
    [HttpGet("open-orders")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<OpenOrdersReport> OpenOrders([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? vendorId, [FromQuery] bool lateOnly, CancellationToken ct) =>
        reports.OpenOrdersAsync(companyId, asOf, vendorId, lateOnly, ct);

    [HttpGet("open-orders/export")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> OpenOrdersExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] Guid? vendorId, [FromQuery] bool lateOnly,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(PurchasingReportTables.OpenOrders(await reports.OpenOrdersAsync(companyId, asOf, vendorId, lateOnly, ct)), format, lang, ct);

    [HttpGet("purchases")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<PurchasesReport> Purchases([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] string? groupBy, CancellationToken ct) =>
        reports.PurchasesAsync(companyId, from, to, groupBy ?? "vendor", ct);

    [HttpGet("purchases/export")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> PurchasesExport([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] string? groupBy,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(PurchasingReportTables.Purchases(await reports.PurchasesAsync(companyId, from, to, groupBy ?? "vendor", ct)), format, lang, ct);

    [HttpGet("price-history")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<IReadOnlyList<PriceHistoryRow>> PriceHistory([FromQuery] Guid itemId, [FromQuery] Guid? vendorId, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to,
        CancellationToken ct) => reports.PriceHistoryAsync(itemId, vendorId, from, to, ct);

    [HttpGet("price-history/export")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> PriceHistoryExport([FromQuery] Guid itemId, [FromQuery] Guid? vendorId, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to,
        [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(PurchasingReportTables.PriceHistory(await reports.PriceHistoryAsync(itemId, vendorId, from, to, ct)), format, lang, ct);

    /// <summary>Goods received not invoiced at a date, reconciled with the GRNI accounts (needs every branch; amounts are costs).</summary>
    [HttpGet("grni")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<GrniReport> Grni([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, CancellationToken ct) => reports.GrniAsync(companyId, asOf, ct);

    [HttpGet("grni/export")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> GrniExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct) =>
        await FileAsync(PurchasingReportTables.Grni(await reports.GrniAsync(companyId, asOf, ct)), format, lang, ct);

    /// <summary>Three-way-match exceptions: bills on payment hold (all holds with <c>activeOnly=false</c>).</summary>
    [HttpGet("holds")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<IReadOnlyList<HoldRow>> Holds([FromQuery] Guid? companyId, [FromQuery] bool activeOnly = true, CancellationToken ct = default) =>
        reports.HoldsAsync(companyId, activeOnly, ct);

    [HttpGet("holds/export")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> HoldsExport([FromQuery] Guid? companyId, [FromQuery] string format, [FromQuery] string? lang, [FromQuery] bool activeOnly = true,
        CancellationToken ct = default) => await FileAsync(PurchasingReportTables.Holds(await reports.HoldsAsync(companyId, activeOnly, ct)), format, lang, ct);

    /// <summary>The vendor rating of a period: on time, return rate, price variance and the score.</summary>
    [HttpGet("vendor-rating")]
    [HasPermission(PurchasingModule.Reports, PermissionAction.View)]
    public Task<IReadOnlyList<VendorRatingDto>> VendorRating([FromQuery] Guid companyId, [FromQuery] DateOnly from, [FromQuery] DateOnly to, [FromQuery] Guid? vendorId,
        CancellationToken ct) => ratings.RateAsync(companyId, from, to, vendorId, ct);

    private async Task<IActionResult> FileAsync(ExportTable table, string format, string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var file = await exporter.ExportAsync(table, string.Equals(format, "pdf", StringComparison.OrdinalIgnoreCase) ? "pdf" : "xlsx", arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}
