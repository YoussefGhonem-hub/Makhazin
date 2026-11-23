using System.Linq.Expressions;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

internal static class SalesText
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
/// The data scope of sales (SPEC §4.1): a user sees the documents of their branches, and with "own customers only" (the sales rep) only the
/// documents of their customers — the customers whose sales profile names a rep that is them (<see cref="SalesOwnershipScope"/>). Cost and
/// margin need <c>sensitive.viewCost</c> and <c>sensitive.viewMargin</c>.
/// </summary>
public sealed class SalesAccess(IDataScopeProvider scopes, IPermissionChecker permissions, ICurrentUser user, IPartnerOwnershipScope ownership)
{
    private IReadOnlyCollection<Guid>? _own;
    private bool _resolved;

    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    public async Task<bool> HasAsync(string permission, CancellationToken ct) => user.IsSystem || await permissions.HasAsync(permission, ct);

    public Task<bool> SeesCostAsync(CancellationToken ct) => HasAsync(Permissions.Sensitive.ViewCost, ct);

    public Task<bool> SeesMarginAsync(CancellationToken ct) => HasAsync(Permissions.Sensitive.ViewMargin, ct);

    public async Task DemandAsync(string permission, CancellationToken ct)
    {
        if (!await HasAsync(permission, ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission });
        }
    }

    public async Task EnsureBranchAsync(Guid branchId, CancellationToken ct)
    {
        if (!user.IsSystem && !(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }
    }

    /// <summary>The customers the user may see (null: all of them).</summary>
    public async Task<IReadOnlyCollection<Guid>?> OwnCustomersAsync(CancellationToken ct)
    {
        if (!_resolved)
        {
            _own = !user.IsSystem && (await scopes.GetAsync(ct)).OwnCustomersOnly ? await ownership.OwnPartnerIdsAsync(ct) : null;
            _resolved = true;
        }

        return _own;
    }

    /// <summary>A customer a document may use: one the user sees (the rep's own), else <c>SA_CUSTOMER_NOT_FOUND</c>.</summary>
    public async Task EnsureCustomerAsync(Guid? customerId, CancellationToken ct, string field = "customerId")
    {
        if (await OwnCustomersAsync(ct) is { } own && (customerId is null || !own.Contains(customerId.Value)))
        {
            throw ApiException.Validation(field, SalesErrorCodes.CustomerNotFound);
        }
    }

    /// <summary>The documents of <paramref name="query"/> in the user's branches and, for "own customers only", of the user's customers.</summary>
    public async Task<IQueryable<T>> FilterAsync<T>(IQueryable<T> query, Expression<Func<T, Guid?>> customerOf, CancellationToken ct) where T : Document
    {
        if (user.IsSystem)
        {
            return query;
        }

        var scope = await scopes.GetAsync(ct);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(d => branches.Contains(d.BranchId));
        }

        if (await OwnCustomersAsync(ct) is { } own)
        {
            var holder = new IdList(own.Select(i => (Guid?)i).ToList());
            var contains = Expression.Call(typeof(Enumerable), nameof(Enumerable.Contains), [typeof(Guid?)],
                Expression.Property(Expression.Constant(holder), nameof(IdList.Ids)), customerOf.Body);
            query = query.Where(Expression.Lambda<Func<T, bool>>(contains, customerOf.Parameters[0]));
        }

        return query;
    }

    private sealed record IdList(List<Guid?> Ids);
}

/// <summary>Master data the documents check: customers, companies and branches, currencies, items and units, warehouses and accounts.</summary>
public sealed class SalesLookups(
    IPartnerDirectory partners,
    IItemCatalog items,
    IWarehouseDirectory warehouses,
    IExchangeRates rates,
    IOrganizationDirectory organization,
    IPostingSetup setup)
{
    private readonly Dictionary<Guid, ItemInfo> _items = [];

    public async Task<PartnerInfo> CustomerAsync(Guid customerId, CancellationToken ct, string field = "customerId")
    {
        var customer = await partners.FindAsync(customerId, ct) ?? throw ApiException.Validation(field, SalesErrorCodes.CustomerNotFound);
        if (!customer.IsCustomer)
        {
            throw ApiException.BadRequest(SalesErrorCodes.NotACustomer, details: new { customer = customer.Code });
        }

        if (!customer.IsActive)
        {
            throw ApiException.BadRequest(SalesErrorCodes.CustomerInactive, details: new { customer = customer.Code });
        }

        return customer;
    }

    public Task<PartnerInfo?> FindPartnerAsync(Guid id, CancellationToken ct) => partners.FindAsync(id, ct);

    public Task<IReadOnlyDictionary<Guid, PartnerInfo>> PartnersAsync(IEnumerable<Guid> ids, CancellationToken ct) => partners.FindManyAsync(ids.Distinct(), ct);

    public async Task<(CompanyInfo Company, BranchInfo Branch)> BranchAsync(Guid branchId, CancellationToken ct)
    {
        var branch = await organization.FindBranchAsync(branchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var company = await organization.FindCompanyAsync(branch.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        return (company, branch);
    }

    public Task<CompanyInfo?> CompanyAsync(Guid companyId, CancellationToken ct) => organization.FindCompanyAsync(companyId, ct);

    public Task<IReadOnlyList<CompanyInfo>> CompaniesAsync(CancellationToken ct) => organization.ListCompaniesAsync(ct);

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

    /// <summary>
    /// The items, read once per request: a document's pricing, calculation, posting and e-invoice check ask for the same items (sales never
    /// changes an item). An item not found is asked for again.
    /// </summary>
    public async Task<IReadOnlyDictionary<Guid, ItemInfo>> ItemsAsync(IEnumerable<Guid> ids, CancellationToken ct)
    {
        var wanted = ids.Distinct().ToList();
        var missing = wanted.Where(id => !_items.ContainsKey(id)).ToList();
        if (missing.Count > 0)
        {
            foreach (var (id, item) in await items.FindManyAsync(missing, ct))
            {
                _items[id] = item;
            }
        }

        return wanted.Where(_items.ContainsKey).ToDictionary(id => id, id => _items[id]);
    }

    public async Task<WarehouseInfo> WarehouseAsync(Guid warehouseId, Guid companyId, CancellationToken ct, string field = "warehouseId")
    {
        var warehouse = await warehouses.FindAsync(warehouseId, ct) ?? throw ApiException.Validation(field, SalesErrorCodes.WarehouseNotFound);
        if (warehouse.CompanyId != companyId)
        {
            throw ApiException.BadRequest(SalesErrorCodes.CompanyMismatch, details: new { warehouse = warehouse.Code });
        }

        return warehouse;
    }

    public Task<WarehouseInfo?> FindWarehouseAsync(Guid warehouseId, CancellationToken ct) => warehouses.FindAsync(warehouseId, ct);

    public Task<Guid> PurposeAsync(Guid companyId, string purpose, Guid? itemGroupId, Guid? partnerGroupId, CancellationToken ct) =>
        setup.ResolveAsync(companyId, purpose, itemGroupId, partnerGroupId, ct);

    /// <summary>A line's unit (null: the item's sales unit, else its base unit) and its base quantity. Free-text lines have no unit.</summary>
    public static (Guid? UnitId, decimal Factor, decimal BaseQuantity) Unit(ItemInfo? item, Guid? unitId, decimal quantity, string field)
    {
        if (item is null)
        {
            return (null, 1m, quantity);
        }

        var unit = item.Unit(unitId ?? item.SalesUnitId) ?? (unitId is null ? item.BaseUnit : null) ?? throw ApiException.Validation(field, SalesErrorCodes.UnitNotAllowed);
        return (unit.UnitId, unit.Factor, UnitConversion.ToBase(quantity, unit.Factor, item.BaseUnit.Decimals));
    }

    /// <summary>An item a document may sell: it exists, is active and not blocked for sale.</summary>
    public static ItemInfo Sellable(IReadOnlyDictionary<Guid, ItemInfo> items, Guid itemId, string field)
    {
        if (!items.TryGetValue(itemId, out var item))
        {
            throw ApiException.Validation(field, SalesErrorCodes.ItemNotFound);
        }

        if (!item.CanSell)
        {
            throw ApiException.BadRequest(SalesErrorCodes.ItemBlocked, details: new { item = item.Code });
        }

        return item;
    }

    public static decimal Factor(IReadOnlyDictionary<Guid, ItemInfo> items, Guid? itemId, Guid? unitId) =>
        itemId is { } id && items.TryGetValue(id, out var item) ? item.Unit(unitId)?.Factor ?? 1m : 1m;
}

/// <summary>The settings of a company (the defaults until saved).</summary>
public sealed class SalesSettingsService(SalesDbContext db)
{
    private readonly Dictionary<Guid, SalesSettings> _cache = [];

    public async Task<SalesSettings> GetAsync(Guid companyId, CancellationToken ct)
    {
        if (!_cache.TryGetValue(companyId, out var settings))
        {
            settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new SalesSettings { CompanyId = companyId };
            _cache[companyId] = settings;
        }

        return settings;
    }

    public void Forget(Guid companyId) => _cache.Remove(companyId);
}

/// <summary>Customer sales profiles and the credit policy they give.</summary>
public sealed class CustomerProfileService(SalesDbContext db, SalesSettingsService settings, SalesLookups lookups)
{
    private readonly Dictionary<Guid, CustomerProfile?> _cache = [];

    public async Task<CustomerProfile?> FindAsync(Guid? partnerId, CancellationToken ct)
    {
        if (partnerId is not { } id)
        {
            return null;
        }

        if (!_cache.TryGetValue(id, out var profile))
        {
            profile = await db.CustomerProfiles.AsNoTracking().FirstOrDefaultAsync(p => p.PartnerId == id, ct);
            _cache[id] = profile;
        }

        return profile;
    }

    /// <summary>
    /// The customer's credit policy in a company: the profile's control (else the company's), its limit converted to the base currency on the
    /// date (a limit in another currency at the day's rate), and its days limit (else the company's default).
    /// </summary>
    public async Task<CreditPolicy> PolicyAsync(Guid companyId, Guid customerId, DateOnly date, CancellationToken ct)
    {
        var s = await settings.GetAsync(companyId, ct);
        var p = await FindAsync(customerId, ct);
        var mode = p?.CreditControl switch
        {
            CustomerCreditControl.None => CreditControlMode.None,
            CustomerCreditControl.Block => CreditControlMode.Block,
            CustomerCreditControl.Approval => CreditControlMode.Approval,
            _ => s.CreditControl,
        };
        decimal? limit = null;
        if (p?.CreditLimit is { } amount)
        {
            var baseCurrency = await lookups.BaseCurrencyAsync(companyId, ct);
            limit = p.CreditLimitCurrency is null || p.CreditLimitCurrency == baseCurrency
                ? amount
                : SalesText.Round(amount * (await lookups.FindRateAsync(companyId, p.CreditLimitCurrency, date, ct) ?? 1m), await lookups.DecimalsAsync(baseCurrency, ct));
        }

        return new CreditPolicy(mode, limit, p?.MaxOverdueDays ?? s.DefaultMaxOverdueDays);
    }

    public void Forget(Guid partnerId) => _cache.Remove(partnerId);
}

/// <summary>A document line as the tax engine sees it.</summary>
public sealed record SalesTaxLine(string Key, decimal Quantity, decimal UnitPrice, decimal? DiscountPercent, decimal? DiscountAmount, Guid? TaxCategoryId,
    IReadOnlyList<Guid>? TaxCodeIds, Guid? ItemGroupId, bool IsService);

/// <summary>Output taxes (P8): VAT (and table tax) from the items' categories and the customer's profile, withholding the customer takes.</summary>
public sealed class SalesTaxes(ITaxEngine engine)
{
    public async Task<TaxDocumentResult> CalculateAsync(Guid companyId, Guid branchId, DateOnly date, string currency, Guid? customerId, bool pricesIncludeTax,
        IReadOnlyList<SalesTaxLine> lines, decimal? documentDiscountPercent, bool checkOverride, CancellationToken ct) =>
        await engine.CalculateAsync(new TaxDocumentRequest
        {
            CompanyId = companyId, BranchId = branchId, Date = date, Direction = TaxDirection.Output, CurrencyCode = currency, PartnerId = customerId,
            PricesIncludeTax = pricesIncludeTax, ApplyWithholding = customerId is not null, CheckOverridePermission = checkOverride,
            DocumentDiscount = documentDiscountPercent is > 0 ? new TaxDiscount(documentDiscountPercent) : null,
            Lines = lines.Select(l => new TaxLineRequest
            {
                Key = l.Key, Quantity = l.Quantity, UnitPrice = l.UnitPrice, DiscountPercent = l.DiscountPercent, DiscountAmount = l.DiscountAmount,
                TaxCategoryId = l.TaxCategoryId, TaxCodeIds = l.TaxCodeIds, ItemGroupId = l.ItemGroupId,
                Supply = l.IsService ? TaxSupplyKind.Services : TaxSupplyKind.Goods,
            }).ToList(),
        }, ct);
}

/// <summary>What happened to an order line (base units): delivered, invoiced, closed.</summary>
public sealed record OrderLineProgress(decimal Delivered, decimal Invoiced, decimal Closed)
{
    public static readonly OrderLineProgress None = new(0, 0, 0);
}

/// <summary>What happened to an invoice line (base units): returned, and the amounts credited (document currency).</summary>
public sealed record InvoiceLineProgress(decimal Returned, decimal Credited, decimal CreditedAmount)
{
    public static readonly InvoiceLineProgress None = new(0, 0, 0);
}

/// <summary>
/// Progress along the chain, from the module's own documents (cancelled ones, reversals and the recycle bin left out). <c>postedOnly</c> counts
/// posted documents (reports, credit exposure); otherwise drafts count too, so two drafts cannot take the same remaining quantity (Copy From).
/// </summary>
public sealed class SalesProgress(SalesDbContext db)
{
    public async Task<IReadOnlyDictionary<Guid, OrderLineProgress>> OrderLinesAsync(IReadOnlyCollection<Guid> lineIds, bool postedOnly, Guid? excluding = null,
        CancellationToken ct = default)
    {
        var ids = lineIds.Distinct().ToList();
        var delivered = await (from l in db.DeliveryLines.AsNoTracking()
                               join d in db.Deliveries.AsNoTracking() on l.DocumentId equals d.Id
                               where ids.Contains(l.OrderLineId) && d.ReversalOfId == null && d.Id != excluding && d.Status != DocumentStatus.Cancelled
                                     && (!postedOnly || d.Status == DocumentStatus.Posted)
                               group l by l.OrderLineId into g
                               select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        var invoiced = await (from l in db.InvoiceLines.AsNoTracking()
                              join i in db.Invoices.AsNoTracking() on l.DocumentId equals i.Id
                              where l.OrderLineId != null && ids.Contains(l.OrderLineId.Value) && i.ReversalOfId == null && i.Id != excluding
                                    && i.Status != DocumentStatus.Cancelled && (!postedOnly || i.Status == DocumentStatus.Posted)
                              group l by l.OrderLineId into g
                              select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key!.Value, x => x.Quantity, ct);
        var closed = await db.Closures.AsNoTracking().Where(c => ids.Contains(c.OrderLineId)).GroupBy(c => c.OrderLineId)
            .Select(g => new { g.Key, Quantity = g.Sum(c => c.ClosedBaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        return ids.ToDictionary(id => id, id => new OrderLineProgress(delivered.GetValueOrDefault(id), invoiced.GetValueOrDefault(id), closed.GetValueOrDefault(id)));
    }

    /// <summary>The quantity of delivery lines already invoiced (base units).</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> DeliveryLinesInvoicedAsync(IReadOnlyCollection<Guid> lineIds, bool postedOnly, Guid? excluding = null,
        CancellationToken ct = default)
    {
        var ids = lineIds.Distinct().ToList();
        return await (from l in db.InvoiceLines.AsNoTracking()
                      join i in db.Invoices.AsNoTracking() on l.DocumentId equals i.Id
                      where l.DeliveryLineId != null && ids.Contains(l.DeliveryLineId.Value) && i.ReversalOfId == null && i.Id != excluding
                            && i.Status != DocumentStatus.Cancelled && (!postedOnly || i.Status == DocumentStatus.Posted)
                      group l by l.DeliveryLineId into g
                      select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key!.Value, x => x.Quantity, ct);
    }

    public async Task<IReadOnlyDictionary<Guid, InvoiceLineProgress>> InvoiceLinesAsync(IReadOnlyCollection<Guid> lineIds, bool postedOnly, Guid? excluding = null,
        CancellationToken ct = default)
    {
        var ids = lineIds.Distinct().ToList();
        var returned = await (from l in db.ReturnLines.AsNoTracking()
                              join r in db.Returns.AsNoTracking() on l.DocumentId equals r.Id
                              where ids.Contains(l.InvoiceLineId) && r.ReversalOfId == null && r.Id != excluding && r.Status != DocumentStatus.Cancelled
                                    && (!postedOnly || r.Status == DocumentStatus.Posted)
                              group l by l.InvoiceLineId into g
                              select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        var credited = await (from l in db.CreditNoteLines.AsNoTracking()
                              join n in db.CreditNotes.AsNoTracking() on l.DocumentId equals n.Id
                              where l.InvoiceLineId != null && ids.Contains(l.InvoiceLineId.Value) && n.ReversalOfId == null && n.Id != excluding
                                    && n.Status != DocumentStatus.Cancelled && (!postedOnly || n.Status == DocumentStatus.Posted)
                              group l by l.InvoiceLineId into g
                              select new
                              {
                                  g.Key, Quantity = g.Where(x => x.Kind == CreditNoteLineKind.Return).Sum(x => x.BaseQuantity), Amount = g.Sum(x => x.NetAmount),
                              }).ToDictionaryAsync(x => x.Key!.Value, ct);
        return ids.ToDictionary(id => id, id => new InvoiceLineProgress(returned.GetValueOrDefault(id), credited.GetValueOrDefault(id)?.Quantity ?? 0,
            credited.GetValueOrDefault(id)?.Amount ?? 0));
    }

    /// <summary>
    /// A customer's released orders not invoiced yet, in base currency (credit exposure): per open line, the quantity still to invoice (ordered −
    /// invoiced − closed) at the line's total per unit at the order's rate.
    /// </summary>
    public async Task<decimal> OpenOrdersBaseAsync(Guid companyId, Guid customerId, Guid? excludingOrderId, CancellationToken ct)
    {
        var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
            .Where(o => o.CompanyId == companyId && o.CustomerId == customerId && o.Status == DocumentStatus.Posted && o.ReversalOfId == null && o.ReversedById == null
                        && o.Id != excludingOrderId)
            .ToListAsync(ct);
        if (orders.Count == 0)
        {
            return 0;
        }

        var state = await OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.Id).ToList(), postedOnly: true, ct: ct);
        var total = 0m;
        foreach (var order in orders)
        {
            foreach (var l in order.Lines.Where(l => l.BaseQuantity > 0))
            {
                var p = state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None;
                var open = Math.Max(l.BaseQuantity - p.Invoiced - p.Closed, 0);
                total += open * l.LineTotal / l.BaseQuantity * order.ExchangeRate;
            }
        }

        return SalesText.Round(total);
    }
}
