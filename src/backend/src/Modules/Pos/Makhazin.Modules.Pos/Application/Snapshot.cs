using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

/// <summary>The terminal as the till runs it: its warehouse and cash box, and the tenders it takes.</summary>
public sealed record SnapshotTerminal(Guid Id, string Code, string NameAr, string NameEn, Guid CompanyId, Guid BranchId, Guid WarehouseId, Guid CashBoxId,
    bool RequiresTrustedDevice, bool OneShiftAtATime, IReadOnlyList<PaymentMethodDto> PaymentMethods);

public sealed record SnapshotCompany(Guid Id, string Code, string NameAr, string NameEn, string Country, string BaseCurrency, int CurrencyDecimals, string TimeZone);

/// <summary>The seller as the receipt prints it (ZATCA: the seller name and VAT number go in the QR code; ETA: the branch's registration).</summary>
public sealed record SnapshotSeller(string NameAr, string NameEn, string? VatNumber, string? CommercialRegistration, string BranchCode, string BranchNameAr,
    string BranchNameEn, string? ActivityCode, string? TaxBranchCode, string? Street, string? BuildingNumber, string? District, string? City, string? Region,
    string? PostalCode);

/// <summary>The signed-in cashier: their limits (null: none) and the POS permissions the till enforces offline.</summary>
public sealed record SnapshotCashier(Guid UserId, string DisplayName, decimal? MaxDiscountPercent, decimal? CashPayoutLimit, bool CanReturn, bool CanDiscountAboveLimit,
    bool CanOverride, bool SeesAllShifts, IReadOnlyList<string> Permissions);

/// <summary>A user who may approve at the till with their PIN (no PIN data leaves the server: the PIN typed at the till is checked at the sync).</summary>
public sealed record SnapshotSupervisor(Guid UserId, string DisplayName);

public sealed record SnapshotCustomer(Guid Id, string Code, string NameAr, string NameEn, string? Mobile, string? Phone, string? TaxNumber, Guid? PartnerGroupId, bool IsActive);

/// <summary>What the offline tax calculator needs (ADR 0009 §3): the rounding rules, the rates of the day, the categories with their sales codes, the default.</summary>
public sealed record SnapshotTaxes(TaxRoundingRules Rules, IReadOnlyList<TaxCalculationTax> Rates, IReadOnlyList<TaxCategoryInfo> Categories, Guid? DefaultCategoryId);

public sealed record SnapshotShift(Guid Id, string Number, Guid CashierId, DateTimeOffset OpenedAt, decimal OpeningFloat, PosShiftStatus Status, PosGlMode GlMode);

public sealed record SnapshotReceiptSettings(string? HeaderAr, string? HeaderEn, string? FooterAr, string? FooterEn);

public sealed record SnapshotSettings(PosGlMode GlMode, bool AllowOffline, int ShiftAlertHours, SnapshotReceiptSettings Receipt);

/// <summary>A tax code of the day with its ETA type and subtype (what a receipt line's <c>taxableItems</c> carry).</summary>
public sealed record SnapshotEtaTaxType(Guid? TaxCodeId, string Code, string? TaxType, string? SubType);

/// <summary>
/// What the till needs to build, hash and print Egyptian e-receipts offline (D11, ADR 0015 §14): the seller as the receipt carries it (RIN, trade
/// name, ETA branch code and address, activity code, and this device's serial), the receipt version, the portal of the QR, the buyer-id threshold,
/// the deadlines and alert hours, the ETA unit types by Makhazin unit code, the payment method codes by tender kind, the tax types of the day's codes
/// (the items' GS1/EGS codes are on <c>catalog.changed[].taxCode</c>) and what the seller misses. Null when the company issues no e-receipts.
/// </summary>
public sealed record SnapshotEReceipt(string TypeVersion, EtaEnvironment Environment, string PortalUrl, DateOnly? EnabledFrom, EtaReceiptSeller Seller, EtaPosState PosState,
    string CurrencyCode, decimal BuyerIdThreshold, int SubmissionHours, int CorrectionHours, IReadOnlyList<int> AlertHours, IReadOnlyDictionary<string, string> UnitTypes,
    IReadOnlyDictionary<string, string> PaymentMethods, IReadOnlyList<SnapshotEtaTaxType> TaxTypes, IReadOnlyList<EtaReceiptIssue> Issues);

/// <summary>
/// The offline bootstrap of a device (or a delta of it). In a delta a section that did not change is null (<c>catalog.changed</c> and
/// <c>customers</c> then hold only what changed since the cursor; an item or customer with <c>isActive: false</c> is dropped by the till).
/// D11: <see cref="ServerTime"/> (the till keeps its clock corrected by it), <see cref="EReceipt"/> (a configuration section: when the others
/// came and it is null, the company issues no e-receipts) and <see cref="ChainHead"/> (always: the device's last e-receipt on the server).
/// </summary>
public sealed record PosSnapshotDto(
    DateTimeOffset GeneratedAt,
    string Cursor,
    bool IsDelta,
    DeviceDto Device,
    DeviceNumbersDto Numbers,
    SnapshotTerminal? Terminal,
    SnapshotCompany? Company,
    SnapshotSeller? Seller,
    SnapshotSettings? Settings,
    SnapshotCashier? Cashier,
    IReadOnlyList<SnapshotSupervisor>? Supervisors,
    IReadOnlyList<CashReasonDto>? CashReasons,
    SnapshotShift? OpenShift,
    CatalogSnapshot Catalog,
    PricingSnapshot? Pricing,
    SnapshotTaxes? Taxes,
    IReadOnlyList<SnapshotCustomer> Customers,
    bool CustomersTruncated,
    DateTimeOffset ServerTime,
    SnapshotEReceipt? EReceipt,
    SnapshotChainHead? ChainHead);

/// <summary>The delta cursor: what the device has (opaque to the client, base64url JSON).</summary>
internal sealed record PosCursor(int V, DateTimeOffset Catalog, DateTimeOffset? Customers, string Pricing, string Taxes, string Config)
{
    public string Encode() => Convert.ToBase64String(JsonSerializer.SerializeToUtf8Bytes(this, PosJson.Options)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    public static PosCursor? Decode(string? text)
    {
        if (string.IsNullOrWhiteSpace(text))
        {
            return null;
        }

        try
        {
            var b64 = text.Replace('-', '+').Replace('_', '/');
            b64 += new string('=', (4 - b64.Length % 4) % 4);
            return JsonSerializer.Deserialize<PosCursor>(Convert.FromBase64String(b64), PosJson.Options) is { V: 1 } cursor ? cursor : null;
        }
        catch (Exception e) when (e is FormatException or JsonException)
        {
            return null;
        }
    }
}

/// <summary>
/// The offline bootstrap and delta of a device (ADR 0015 §5): items, barcodes, units and scale formats (P9/P10 <see cref="IInventoryCatalogSnapshot"/>),
/// prices and discount rules (P12 <see cref="ISalesPricing.SnapshotAsync"/>), tax rates and categories (P8), customers (bounded, the rest found
/// online by mobile), the terminal and its tenders, cash reasons, receipt settings, the cashier's limits and permissions, the supervisors, the
/// device's number series and its open shift. The cursor carries the catalog's and customers' times and the hashes of the other sections.
/// </summary>
public sealed class SnapshotService(
    PosDbContext db,
    PosSettingsService settings,
    IInventoryCatalogSnapshot catalog,
    ISalesPricing pricing,
    ITaxEngine taxes,
    ITaxCategories categories,
    IPartnerDirectory partners,
    IOrganizationDirectory organization,
    IRoleLimits limits,
    IPermissionChecker permissions,
    ITenantUserDirectory users,
    ICurrentUser user,
    IExchangeRates rates,
    IEtaReceiptSettings eReceipts,
    IUnitCodeMappings unitCodes,
    TimeProvider time)
{
    public async Task<PosSnapshotDto> BuildAsync(DeviceContext device, string? cursorText, CancellationToken ct)
    {
        var cursor = PosCursor.Decode(cursorText);
        var now = time.GetUtcNow();
        var company = device.Company;
        var today = PosText.Date(now, company.TimeZone);
        var s = await settings.GetAsync(company.Id, ct);

        var catalogSnapshot = await catalog.SnapshotAsync(cursor?.Catalog, ct);
        var pricingSnapshot = await pricing.SnapshotAsync(company.Id, today, ct);
        var pricingHash = Hash(pricingSnapshot with { GeneratedAt = default });
        var categoryList = (await categories.ListAsync(activeOnly: true, ct))
            .Select(c => c with { Codes = c.Codes.Where(x => x.Country == company.Country && x.Direction is null or TaxDirection.Output).ToList() }).ToList();
        var taxSnapshot = new SnapshotTaxes(await taxes.RulesAsync(company.Id, null, ct), await taxes.RatesOnAsync(company.Id, today, ct), categoryList,
            await taxes.DefaultCategoryAsync(company.Id, ct));
        var taxHash = Hash(taxSnapshot);

        var terminal = device.Terminal;
        var snapshotTerminal = new SnapshotTerminal(terminal.Id, terminal.Code, terminal.NameAr, terminal.NameEn, terminal.CompanyId, terminal.BranchId, terminal.WarehouseId,
            terminal.CashBoxId, terminal.RequiresTrustedDevice, terminal.OneShiftAtATime,
            terminal.PaymentMethods.Where(p => p.IsActive).OrderBy(p => p.SortOrder).ThenBy(p => p.Key).Select(PosSetupService.ToDto).ToList());
        var snapshotCompany = new SnapshotCompany(company.Id, company.Code, company.NameAr, company.NameEn, company.Country, company.BaseCurrency,
            await rates.DecimalsAsync(company.BaseCurrency, ct), company.TimeZone);
        var profile = await organization.TaxProfileAsync(terminal.BranchId, ct);
        var seller = profile is null ? null : new SnapshotSeller(profile.CompanyNameAr, profile.CompanyNameEn, profile.RegistrationNumber, profile.CommercialRegistration,
            profile.BranchCode, profile.BranchNameAr, profile.BranchNameEn, profile.ActivityCode, profile.TaxBranchCode, profile.Street, profile.BuildingNumber,
            profile.District, profile.City, profile.Region, profile.PostalCode);
        var snapshotSettings = new SnapshotSettings(s.GlMode, s.AllowOffline, s.ShiftAlertHours,
            new SnapshotReceiptSettings(s.ReceiptHeaderAr, s.ReceiptHeaderEn, s.ReceiptFooterAr, s.ReceiptFooterEn));
        var cashier = await CashierAsync(ct);
        var supervisors = await SupervisorsAsync(terminal.BranchId, ct);
        var reasons = (await db.CashReasons.AsNoTracking().Where(r => r.CompanyId == company.Id && r.IsActive).OrderBy(r => r.Code).ToListAsync(ct))
            .Select(PosSetupService.ToDto).ToList();
        var eReceipt = await EReceiptAsync(device, taxSnapshot, ct);
        var configHash = Hash(new object?[] { snapshotTerminal, snapshotCompany, seller, snapshotSettings, cashier, supervisors, reasons, eReceipt });

        var limit = Math.Max(0, s.CustomerCacheLimit);
        var customers = limit == 0 ? [] : await partners.CustomersChangedAsync(cursor?.Customers, limit + 1, ct);
        var truncated = customers.Count > limit;
        customers = customers.Take(limit).ToList();
        var customersSince = customers.Count > 0 ? customers.Max(c => c.ChangedAt) : cursor?.Customers;

        var open = await db.Shifts.AsNoTracking().Where(x => x.DeviceId == device.Device.Id && x.Status == PosShiftStatus.Open)
            .Select(x => new SnapshotShift(x.Id, x.Number, x.CashierId, x.OpenedAt, x.OpeningFloat, x.Status, x.GlMode)).FirstOrDefaultAsync(ct);
        var next = new PosCursor(1, catalogSnapshot.GeneratedAt.AddSeconds(-5), customersSince, pricingHash, taxHash, configHash);
        var configChanged = cursor is null || cursor.Config != configHash;
        return new PosSnapshotDto(now, next.Encode(), cursor is not null, PosSetupService.ToDto(device.Device, open is not null), DeviceService.Numbers(device.Device),
            configChanged ? snapshotTerminal : null, configChanged ? snapshotCompany : null, configChanged ? seller : null, configChanged ? snapshotSettings : null,
            configChanged ? cashier : null, configChanged ? supervisors : null, configChanged ? reasons : null, open, catalogSnapshot,
            cursor is null || cursor.Pricing != pricingHash ? pricingSnapshot : null, cursor is null || cursor.Taxes != taxHash ? taxSnapshot : null,
            customers.Select(c => new SnapshotCustomer(c.Partner.Id, c.Partner.Code, c.Partner.NameAr, c.Partner.NameEn, c.Partner.Mobile, c.Partner.Phone,
                c.Partner.TaxNumber, c.Partner.PartnerGroupId, c.Partner.IsActive)).ToList(), truncated, now, configChanged ? eReceipt : null,
            await EReceiptProcessor.ChainHeadAsync(db, device.Device.Id, ct));
    }

    /// <summary>The e-receipt section (D11): only for an Egyptian company that issues e-receipts.</summary>
    private async Task<SnapshotEReceipt?> EReceiptAsync(DeviceContext device, SnapshotTaxes taxes, CancellationToken ct)
    {
        if (!string.Equals(device.Company.Country, "EG", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var profile = await eReceipts.ProfileAsync(device.Terminal.CompanyId, device.Terminal.BranchId, ct);
        if (!profile.Applies)
        {
            return null;
        }

        var units = await unitCodes.ForCountryAsync("EG", ct);
        return new SnapshotEReceipt(EtaReceiptTypes.Version, profile.Environment, profile.PortalUrl, profile.EnabledFrom,
            profile.Seller with { DeviceSerialNumber = device.Device.EtaSerial }, device.Device.EtaState, profile.CurrencyCode, profile.BuyerIdThreshold,
            (int)EtaReceiptDeadlines.SubmissionWindow.TotalHours, (int)EtaReceiptDeadlines.CorrectionWindow.TotalHours, EtaReceiptDeadlines.AlertHours,
            new SortedDictionary<string, string>(units.ToDictionary(u => u.Key, u => u.Value), StringComparer.Ordinal),
            new SortedDictionary<string, string>(EtaReceiptTypes.PaymentMethods.ToDictionary(p => p.Key, p => p.Value), StringComparer.Ordinal),
            taxes.Rates.Select(r => new SnapshotEtaTaxType(r.Code.Id, r.Code.Code, r.Code.AuthorityTaxType, r.Code.AuthoritySubtype)).DistinctBy(t => t.Code)
                .OrderBy(t => t.Code, StringComparer.Ordinal).ToList(),
            profile.Issues);
    }

    private async Task<SnapshotCashier> CashierAsync(CancellationToken ct)
    {
        var granted = await permissions.GetAsync(ct);
        var own = await limits.ForCurrentUserAsync(ct);
        var keys = granted.Where(k => k.StartsWith("pos.", StringComparison.Ordinal) || k is PosPermissions.Override or PosPermissions.AllShifts
            || k == Permissions.Sensitive.DiscountAboveLimit || k == Permissions.Sensitive.SellNegativeStock).OrderBy(k => k, StringComparer.Ordinal).ToList();
        return new SnapshotCashier(user.RequireUserId(), user.DisplayName ?? "", own.MaxDiscountPercent, own.CashPayoutLimit,
            granted.Contains(Permissions.Key(PosModule.Returns, PermissionAction.Create)), granted.Contains(Permissions.Sensitive.DiscountAboveLimit),
            granted.Contains(PosPermissions.Override), granted.Contains(PosPermissions.AllShifts), keys);
    }

    private async Task<IReadOnlyList<SnapshotSupervisor>> SupervisorsAsync(Guid branchId, CancellationToken ct)
    {
        var holders = await users.UsersWithPermissionAsync(PosPermissions.Override, ct);
        var withPin = await db.Pins.AsNoTracking().Where(p => holders.Contains(p.UserId)).Select(p => p.UserId).ToListAsync(ct);
        var result = new List<Guid>();
        foreach (var id in withPin)
        {
            if (await users.CanAccessBranchAsync(id, branchId, ct))
            {
                result.Add(id);
            }
        }

        var names = await users.DisplayNamesAsync(result, ct);
        return result.Select(id => new SnapshotSupervisor(id, names.GetValueOrDefault(id) ?? "")).OrderBy(s => s.DisplayName, StringComparer.Ordinal).ToList();
    }

    private static string Hash(object value) =>
        Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(value, PosJson.Options))))[..32];
}
