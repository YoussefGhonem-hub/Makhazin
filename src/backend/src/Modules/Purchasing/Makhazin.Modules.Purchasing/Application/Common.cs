using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

internal static class PurchasingText
{
    public static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();

    /// <summary>Today in the company's time zone (UTC for an unknown zone).</summary>
    public static DateOnly Today(TimeProvider time, string? timeZone)
    {
        var now = time.GetUtcNow();
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                now = TimeZoneInfo.ConvertTime(now, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return DateOnly.FromDateTime(now.DateTime);
    }

    public static decimal Round(decimal value, int decimals = 2) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);

    public static string Title(string ar, string en, Document doc) => $"{ar} {doc.DisplayNumber} | {en} {doc.DisplayNumber}";
}

/// <summary>
/// The data scope of purchasing (SPEC §4.1): a user sees the documents of their branches. Purchase prices and receipt values need
/// <c>sensitive.viewPurchasePrice</c> (the storekeeper receives without them).
/// </summary>
public sealed class PurchasingAccess(IDataScopeProvider scopes, IPermissionChecker permissions, ICurrentUser user)
{
    private bool? _prices;

    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    public async Task<bool> SeesPricesAsync(CancellationToken ct) =>
        _prices ??= user.IsSystem || await permissions.HasAsync(Permissions.Sensitive.ViewPurchasePrice, ct);

    public async Task<bool> HasAsync(string permission, CancellationToken ct) => user.IsSystem || await permissions.HasAsync(permission, ct);

    public async Task DemandAsync(string permission, CancellationToken ct)
    {
        if (!await HasAsync(permission, ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission });
        }
    }

    public async Task EnsureBranchAsync(Guid branchId, CancellationToken ct)
    {
        if (!(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }
    }

    /// <summary>The documents of <paramref name="query"/> in the user's branches.</summary>
    public async Task<IQueryable<T>> FilterAsync<T>(IQueryable<T> query, CancellationToken ct) where T : Document
    {
        var scope = await scopes.GetAsync(ct);
        if (scope.AllBranches)
        {
            return query;
        }

        var branches = scope.BranchIds.ToList();
        return query.Where(d => branches.Contains(d.BranchId));
    }

    /// <summary>A price the user typed is kept only when they may see prices (the write rule of hidden fields).</summary>
    public async Task<decimal?> WritablePriceAsync(decimal? requested, decimal? stored, string field, CancellationToken ct)
    {
        if (await SeesPricesAsync(ct))
        {
            return requested;
        }

        if (requested is not null && requested != stored)
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = Permissions.Sensitive.ViewPurchasePrice, field });
        }

        return stored;
    }
}

/// <summary>Master data the documents check: vendors, companies and branches, currencies, items and units, warehouses and accounts.</summary>
public sealed class PurchasingLookups(
    IPartnerDirectory partners,
    IItemCatalog items,
    IWarehouseDirectory warehouses,
    IExchangeRates rates,
    IOrganizationDirectory organization,
    IGeneralLedger ledger,
    IPostingSetup setup)
{
    public async Task<PartnerInfo> VendorAsync(Guid vendorId, CancellationToken ct, string field = "vendorId")
    {
        var vendor = await partners.FindAsync(vendorId, ct) ?? throw ApiException.Validation(field, PurchasingErrorCodes.VendorNotFound);
        if (!vendor.IsVendor)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.NotAVendor, details: new { vendor = vendor.Code });
        }

        if (!vendor.IsActive)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.VendorInactive, details: new { vendor = vendor.Code });
        }

        return vendor;
    }

    public Task<IReadOnlyDictionary<Guid, PartnerInfo>> PartnersAsync(IEnumerable<Guid> ids, CancellationToken ct) => partners.FindManyAsync(ids, ct);

    public async Task<(CompanyInfo Company, BranchInfo Branch)> BranchAsync(Guid branchId, CancellationToken ct)
    {
        var branch = await organization.FindBranchAsync(branchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var company = await organization.FindCompanyAsync(branch.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        return (company, branch);
    }

    public Task<CompanyInfo?> CompanyAsync(Guid companyId, CancellationToken ct) => organization.FindCompanyAsync(companyId, ct);

    /// <summary>The document currency and rate (rule R7): the given rate, else the rate table on the date; 1 for the base currency.</summary>
    public async Task<(string Currency, decimal Rate)> CurrencyAsync(Guid companyId, string? currency, decimal? rate, DateOnly date, CancellationToken ct)
    {
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var code = string.IsNullOrWhiteSpace(currency) ? baseCurrency : currency.Trim().ToUpperInvariant();
        if (code == baseCurrency)
        {
            return (code, 1m);
        }

        if (rate is { } given)
        {
            return given > 0 ? (code, given) : throw ApiException.Validation("exchangeRate", "MUST_BE_POSITIVE");
        }

        return (code, await rates.GetRateAsync(companyId, code, date, ct));
    }

    public Task<string> BaseCurrencyAsync(Guid companyId, CancellationToken ct) => rates.BaseCurrencyAsync(companyId, ct);

    public Task<int> DecimalsAsync(string currency, CancellationToken ct) => rates.DecimalsAsync(currency, ct);

    public Task<decimal?> FindRateAsync(Guid companyId, string currency, DateOnly date, CancellationToken ct) => rates.FindRateAsync(companyId, currency, date, ct);

    public Task<IReadOnlyDictionary<Guid, ItemInfo>> ItemsAsync(IEnumerable<Guid> ids, CancellationToken ct) => items.FindManyAsync(ids.Distinct(), ct);

    public async Task<WarehouseInfo> WarehouseAsync(Guid warehouseId, Guid companyId, CancellationToken ct, string field = "warehouseId")
    {
        var warehouse = await warehouses.FindAsync(warehouseId, ct) ?? throw ApiException.Validation(field, PurchasingErrorCodes.WarehouseNotFound);
        if (warehouse.CompanyId != companyId)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.CompanyMismatch, details: new { warehouse = warehouse.Code });
        }

        return warehouse;
    }

    public Task<WarehouseInfo?> FindWarehouseAsync(Guid warehouseId, CancellationToken ct) => warehouses.FindAsync(warehouseId, ct);

    /// <summary>An expense or other account a line posts to: a leaf, active, not a control account, of the company.</summary>
    public async Task<Guid> AccountAsync(Guid accountId, Guid companyId, CancellationToken ct, string field = "accountId")
    {
        var account = await ledger.FindAccountAsync(accountId, ct);
        if (account is null || account.CompanyId != companyId || account.IsGroup || !account.IsActive || account.IsControl)
        {
            throw ApiException.Validation(field, PurchasingErrorCodes.InvalidAccount);
        }

        return accountId;
    }

    /// <summary>The account of a line that is not received into stock: its own, else the item group's purchase expense, else the company default.</summary>
    public async Task<Guid> ExpenseAccountAsync(Guid companyId, Guid? accountId, Guid? itemGroupId, Guid? partnerGroupId, CancellationToken ct) =>
        accountId ?? await setup.ResolveAsync(companyId, PostingPurposes.PurchaseExpense, itemGroupId, partnerGroupId, ct);

    public Task<Guid> PurposeAsync(Guid companyId, string purpose, Guid? itemGroupId, Guid? partnerGroupId, CancellationToken ct) =>
        setup.ResolveAsync(companyId, purpose, itemGroupId, partnerGroupId, ct);

    /// <summary>
    /// A line's unit (null: the item's purchase unit, else its base unit) and its base quantity. Free-text lines have no unit: their base
    /// quantity is the quantity.
    /// </summary>
    public static (Guid? UnitId, decimal Factor, decimal BaseQuantity) Unit(ItemInfo? item, Guid? unitId, decimal quantity, string field)
    {
        if (item is null)
        {
            return (null, 1m, quantity);
        }

        var unit = item.Unit(unitId ?? item.PurchaseUnitId) ?? (unitId is null ? item.BaseUnit : null)
                   ?? throw ApiException.Validation(field, PurchasingErrorCodes.UnitNotAllowed);
        return (unit.UnitId, unit.Factor, UnitConversion.ToBase(quantity, unit.Factor, item.BaseUnit.Decimals));
    }

    /// <summary>An item a document may buy: it exists, is purchasable and active.</summary>
    public static ItemInfo Purchasable(IReadOnlyDictionary<Guid, ItemInfo> items, Guid itemId, string field)
    {
        if (!items.TryGetValue(itemId, out var item))
        {
            throw ApiException.Validation(field, PurchasingErrorCodes.ItemNotFound);
        }

        if (!item.CanPurchase)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.ItemBlocked, details: new { item = item.Code });
        }

        return item;
    }
}

/// <summary>A document line as the tax engine sees it.</summary>
public sealed record TaxableLine(string Key, decimal Quantity, decimal UnitPrice, decimal? DiscountPercent, Guid? TaxCategoryId, IReadOnlyList<Guid>? TaxCodeIds,
    Guid? WithholdingTaxCodeId, bool NoWithholding, Guid? ItemGroupId, bool IsService);

/// <summary>A line's posting figures in the document currency: net, recoverable and non-recoverable taxes, withholding.</summary>
public sealed record TaxedLine(string Key, decimal Net, decimal Tax, decimal NonRecoverable, decimal Withholding);

/// <summary>Purchase taxes (P8): the engine computes input VAT, withholding (on the bill, per the vendor's profile) and taxes that stay in the cost.</summary>
public sealed class PurchaseTaxes(ITaxEngine engine)
{
    public async Task<(TaxDocumentResult Result, IReadOnlyDictionary<string, TaxedLine> Lines)> CalculateAsync(Guid companyId, Guid branchId, DateOnly date, string currency,
        Guid? vendorId, bool pricesIncludeTax, IReadOnlyList<TaxableLine> lines, bool applyWithholding, CancellationToken ct)
    {
        var result = await engine.CalculateAsync(new TaxDocumentRequest
        {
            CompanyId = companyId, BranchId = branchId, Date = date, Direction = TaxDirection.Input, CurrencyCode = currency, PartnerId = vendorId,
            PricesIncludeTax = pricesIncludeTax, ApplyWithholding = applyWithholding,
            Lines = lines.Select(l => new TaxLineRequest
            {
                Key = l.Key, Quantity = l.Quantity, UnitPrice = l.UnitPrice, DiscountPercent = l.DiscountPercent, TaxCategoryId = l.TaxCategoryId,
                TaxCodeIds = l.TaxCodeIds, WithholdingTaxCodeId = l.WithholdingTaxCodeId, NoWithholding = l.NoWithholding, ItemGroupId = l.ItemGroupId,
                Supply = l.IsService ? TaxSupplyKind.Services : TaxSupplyKind.Goods,
            }).ToList(),
        }, ct);
        var decimals = result.Rules.CurrencyDecimals;
        var taxed = result.Lines.ToDictionary(l => l.Key!, l =>
        {
            var vat = l.Taxes.Where(t => !t.IsWithholding).ToList();
            var nonRecoverable = vat.Where(t => t.Code.InputPurpose is null).Sum(t => t.Amount);
            return new TaxedLine(l.Key!, l.PostingNet, PurchasingText.Round(vat.Sum(t => t.Amount), decimals), PurchasingText.Round(nonRecoverable, decimals),
                PurchasingText.Round(l.WithholdingTotal, decimals));
        });
        return (result, taxed);
    }
}

/// <summary>What happened so far to an order line (base units), counted on its first version's id across revisions.</summary>
public sealed record LineProgress(decimal Received, decimal Rejected, decimal Billed, decimal Returned, decimal Closed)
{
    public static readonly LineProgress None = new(0, 0, 0, 0, 0);

    /// <summary>Received net of returns: what may be billed.</summary>
    public decimal NetReceived => Received - Returned;
}

/// <summary>What happened so far to a receipt line (base units, base currency).</summary>
public sealed record ReceiptLineProgress(decimal Billed, decimal Returned, decimal ReturnedUnbilled, decimal GrniCleared, decimal ReturnedUnbilledCost)
{
    public static readonly ReceiptLineProgress None = new(0, 0, 0, 0, 0);
}

/// <summary>Order and receipt progress from the posted documents of the module (cancelled ones and their reversals left out).</summary>
public sealed class PurchasingProgress(PurchasingDbContext db)
{
    public async Task<IReadOnlyDictionary<Guid, LineProgress>> OrderLinesAsync(IReadOnlyCollection<Guid> rootLineIds, Guid? excludingDocumentId = null, CancellationToken ct = default)
    {
        var ids = rootLineIds.Distinct().ToList();
        var received = await (from l in db.ReceiptLines.AsNoTracking()
                              join r in db.Receipts.AsNoTracking() on l.DocumentId equals r.Id
                              where ids.Contains(l.OrderRootLineId) && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.Id != excludingDocumentId
                              group l by l.OrderRootLineId into g
                              select new { g.Key, Received = g.Sum(x => x.BaseQuantity), Rejected = g.Sum(x => x.RejectedBaseQuantity) }).ToListAsync(ct);
        var billed = await (from l in db.BillLines.AsNoTracking()
                            join b in db.Bills.AsNoTracking() on l.DocumentId equals b.Id
                            where l.OrderRootLineId != null && ids.Contains(l.OrderRootLineId.Value) && b.Status == DocumentStatus.Posted && b.ReversalOfId == null
                                  && b.Id != excludingDocumentId
                            group l by l.OrderRootLineId into g
                            select new { g.Key, Billed = g.Sum(x => x.BaseQuantity) }).ToListAsync(ct);
        var returned = await (from l in db.ReturnLines.AsNoTracking()
                              join r in db.Returns.AsNoTracking() on l.DocumentId equals r.Id
                              join rl in db.ReceiptLines.AsNoTracking() on l.ReceiptLineId equals rl.Id
                              where ids.Contains(rl.OrderRootLineId) && r.Status == DocumentStatus.Posted && r.ReversalOfId == null
                              group l by rl.OrderRootLineId into g
                              select new { g.Key, Returned = g.Sum(x => x.BaseQuantity) }).ToListAsync(ct);
        var closed = await db.Closures.AsNoTracking().Where(c => ids.Contains(c.RootLineId)).GroupBy(c => c.RootLineId)
            .Select(g => new { g.Key, Closed = g.Sum(c => c.ClosedBaseQuantity) }).ToListAsync(ct);
        return ids.ToDictionary(id => id, id => new LineProgress(
            received.FirstOrDefault(x => x.Key == id)?.Received ?? 0, received.FirstOrDefault(x => x.Key == id)?.Rejected ?? 0,
            billed.FirstOrDefault(x => x.Key == id)?.Billed ?? 0, returned.FirstOrDefault(x => x.Key == id)?.Returned ?? 0,
            closed.FirstOrDefault(x => x.Key == id)?.Closed ?? 0));
    }

    public async Task<IReadOnlyDictionary<Guid, ReceiptLineProgress>> ReceiptLinesAsync(IReadOnlyCollection<Guid> receiptLineIds, Guid? excludingDocumentId = null,
        CancellationToken ct = default)
    {
        var ids = receiptLineIds.Distinct().ToList();
        var billed = await (from l in db.BillLines.AsNoTracking()
                            join b in db.Bills.AsNoTracking() on l.DocumentId equals b.Id
                            where l.ReceiptLineId != null && ids.Contains(l.ReceiptLineId.Value) && b.Status == DocumentStatus.Posted && b.ReversalOfId == null
                                  && b.Id != excludingDocumentId
                            group l by l.ReceiptLineId into g
                            select new { g.Key, Billed = g.Sum(x => x.MatchedBaseQuantity), Grni = g.Sum(x => x.GrniBase) })
            .ToListAsync(ct);
        var returned = await (from l in db.ReturnLines.AsNoTracking()
                              join r in db.Returns.AsNoTracking() on l.DocumentId equals r.Id
                              where ids.Contains(l.ReceiptLineId) && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.Id != excludingDocumentId
                              group l by l.ReceiptLineId into g
                              select new { g.Key, Returned = g.Sum(x => x.BaseQuantity), Unbilled = g.Sum(x => x.UnbilledBaseQuantity), Cost = g.Sum(x => x.UnbilledCostBase) })
            .ToListAsync(ct);
        return ids.ToDictionary(id => id, id =>
        {
            var b = billed.FirstOrDefault(x => x.Key == id);
            var r = returned.FirstOrDefault(x => x.Key == id);
            return new ReceiptLineProgress(b?.Billed ?? 0, r?.Returned ?? 0, r?.Unbilled ?? 0, b?.Grni ?? 0, r?.Cost ?? 0);
        });
    }
}

/// <summary>The settings of a company (created with the defaults on first use) and the tolerance overrides.</summary>
public sealed class PurchasingSettingsService(PurchasingDbContext db)
{
    public async Task<PurchasingSettings> GetAsync(Guid companyId, CancellationToken ct) =>
        await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new PurchasingSettings { CompanyId = companyId };

    public async Task<Tolerances> TolerancesAsync(Guid companyId, Guid vendorId, Guid? itemId, CancellationToken ct)
    {
        var settings = await GetAsync(companyId, ct);
        var overrides = await db.Tolerances.AsNoTracking()
            .Where(t => (t.PartnerId == vendorId && (t.ItemId == null || t.ItemId == itemId)) || (t.PartnerId == null && t.ItemId == itemId && itemId != null))
            .ToListAsync(ct);
        return Tolerances.Resolve(settings, overrides, vendorId, itemId);
    }

    public async Task<Func<Guid?, Tolerances>> TolerancesForAsync(Guid companyId, Guid vendorId, IReadOnlyCollection<Guid> itemIds, CancellationToken ct)
    {
        var settings = await GetAsync(companyId, ct);
        var items = itemIds.ToList();
        var overrides = await db.Tolerances.AsNoTracking()
            .Where(t => t.PartnerId == vendorId || (t.PartnerId == null && t.ItemId != null && items.Contains(t.ItemId.Value)))
            .ToListAsync(ct);
        return itemId => Tolerances.Resolve(settings, overrides, vendorId, itemId);
    }
}
