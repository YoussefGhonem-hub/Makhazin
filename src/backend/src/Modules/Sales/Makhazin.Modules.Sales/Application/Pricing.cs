using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>A line of a quotation, order or invoice draft. A price left out takes the resolved price; another price needs <c>sensitive.editPrice</c>.</summary>
public sealed record SaveSalesLine(
    decimal Quantity,
    Guid? ItemId = null,
    string? Description = null,
    Guid? UnitId = null,
    decimal? UnitPrice = null,
    decimal? DiscountPercent = null,
    Guid? TaxCategoryId = null,
    IReadOnlyList<Guid>? TaxCodeIds = null,
    Guid? WarehouseId = null,
    Guid? CostCenterId = null,
    DateOnly? ExpectedDate = null,
    string? BatchNumber = null,
    IReadOnlyList<string>? SerialNumbers = null,
    Guid? Id = null,
    decimal? RuleDiscountPercent = null,
    decimal? RuleDiscountAmount = null,
    IReadOnlyList<Guid>? DiscountRuleIds = null,
    bool IsFree = false);

/// <summary>A payment taken with a direct invoice (cash, transfer, card recorded).</summary>
public sealed record SavePaymentLine(Guid TreasuryAccountId, decimal Amount, PaymentMethod Method = PaymentMethod.Cash, string? Reference = null);

/// <summary>
/// A quotation, order or invoice draft. The customer's profile gives the defaults (rep, price list, terms); the price list gives the price basis
/// (tax included or not). Fields a type does not use are ignored (validity for quotations, expected date for orders, payments for invoices).
/// </summary>
public sealed record SaveSalesBody(
    DateOnly DocumentDate,
    Guid BranchId,
    IReadOnlyList<SaveSalesLine> Lines,
    Guid? CustomerId = null,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? WarehouseId = null,
    Guid? SalesRepId = null,
    Guid? PriceListId = null,
    Guid? PaymentTermId = null,
    bool? PricesIncludeTax = null,
    decimal? DocumentDiscountPercent = null,
    DateOnly? ValidUntil = null,
    DateOnly? ExpectedDate = null,
    DateOnly? DueDate = null,
    string? CustomerReference = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    IReadOnlyList<SavePaymentLine>? Payments = null,
    string? BuyerName = null,
    string? BuyerTaxNumber = null,
    bool Direct = false,
    string? RowVersion = null);

public sealed record PricingData(IReadOnlyList<PriceListInfo> Lists, IReadOnlyList<ItemPriceInfo> ItemPrices, IReadOnlyList<DiscountRuleInfo> Rules);

/// <summary>Loads the pricing rows a document needs (lists with the lines of its items, item prices, active rules) and implements <see cref="ISalesPricing"/>.</summary>
public sealed class PricingService(SalesDbContext db, SalesLookups lookups, CustomerProfileService profiles, IPartnerDirectory partners, TimeProvider time) : ISalesPricing
{
    public async Task<PricingData> LoadAsync(IReadOnlyCollection<Guid> itemIds, CancellationToken ct)
    {
        var ids = itemIds.Distinct().ToList();
        var lists = await db.PriceLists.AsNoTracking().Where(l => l.IsActive).ToListAsync(ct);
        var lines = ids.Count == 0 ? [] : await db.PriceListLines.AsNoTracking().Where(l => ids.Contains(l.ItemId)).ToListAsync(ct);
        var prices = ids.Count == 0 ? [] : await db.ItemPrices.AsNoTracking().Where(p => ids.Contains(p.ItemId)).ToListAsync(ct);
        var rules = await db.DiscountRules.AsNoTracking().Where(r => r.IsActive).ToListAsync(ct);
        return new PricingData(
            lists.Select(l => new PriceListInfo(l.Id, l.Code, l.NameAr, l.NameEn, l.Kind, l.CurrencyCode, l.PricesIncludeTax, l.IsDefault, l.CompanyId, l.ValidFrom, l.ValidTo,
                l.IsActive, lines.Where(x => x.PriceListId == l.Id).Select(x => x.ToInfo()).ToList())).ToList(),
            prices.Select(p => p.ToInfo()).ToList(), rules.Select(r => r.ToInfo()).ToList());
    }

    public async Task<ResolvedPrice> ResolveAsync(PriceRequest r, CancellationToken ct = default)
    {
        var items = await lookups.ItemsAsync([r.ItemId], ct);
        var item = items.GetValueOrDefault(r.ItemId) ?? throw ApiException.Validation("itemId", SalesErrorCodes.ItemNotFound);
        var unit = item.Unit(r.UnitId ?? item.SalesUnitId) ?? (r.UnitId is null ? item.BaseUnit : null) ?? throw ApiException.Validation("unitId", SalesErrorCodes.UnitNotAllowed);
        var (currency, rate) = await lookups.CurrencyAsync(r.CompanyId, r.CurrencyCode, r.ExchangeRate, r.Date, ct);
        var profile = await profiles.FindAsync(r.CustomerId, ct);
        var customer = r.CustomerId is { } id ? await partners.FindAsync(id, ct) : null;
        var data = await LoadAsync([item.Id], ct);
        var snapshot = new PricingSnapshot(time.GetUtcNow(), r.CompanyId, await lookups.BaseCurrencyAsync(r.CompanyId, ct), r.Date, data.Lists, data.ItemPrices, data.Rules,
            r.CustomerId is { } c ? [new CustomerPricingInfo(c, profile?.PriceListId, customer?.PartnerGroupId, profile?.SalesRepId)] : []);
        var result = PricingRules.Resolve(snapshot, new SalesPriceQuery(item.Id, item.GroupId, unit.UnitId, item.BaseUnitId, unit.Factor, r.Quantity, r.Date, currency, rate,
            r.CustomerId, r.PriceListId));
        return new ResolvedPrice(item.Id, unit.UnitId, r.Quantity, currency, result.Price.UnitPrice, result.Price.Source, result.Price.PriceListId,
            result.Price.PricesIncludeTax, result.Price.MinimumPrice, result.Discount.Percent, result.Discount.AmountPerUnit, result.NetUnitPrice, result.Discount.RuleIds,
            result.Discount.FreeBaseQuantity, result.Discount.FreeItemId);
    }

    public async Task<PricingSnapshot> SnapshotAsync(Guid companyId, DateOnly? date = null, CancellationToken ct = default)
    {
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var day = date ?? SalesText.Today(time, company.TimeZone);
        var lists = await db.PriceLists.AsNoTracking().Include(l => l.Lines)
            .Where(l => l.IsActive && (l.CompanyId == null || l.CompanyId == companyId) && (l.ValidTo == null || l.ValidTo >= day)).ToListAsync(ct);
        var prices = await db.ItemPrices.AsNoTracking().ToListAsync(ct);
        var rules = await db.DiscountRules.AsNoTracking()
            .Where(r => r.IsActive && (r.CompanyId == null || r.CompanyId == companyId) && (r.ValidTo == null || r.ValidTo >= day)).ToListAsync(ct);
        var profiles = await db.CustomerProfiles.AsNoTracking().Where(p => p.PriceListId != null || p.SalesRepId != null).ToListAsync(ct);
        var customers = await partners.FindManyAsync(profiles.Select(p => p.PartnerId), ct);
        return new PricingSnapshot(time.GetUtcNow(), companyId, company.BaseCurrency, day,
            lists.Select(l => new PriceListInfo(l.Id, l.Code, l.NameAr, l.NameEn, l.Kind, l.CurrencyCode, l.PricesIncludeTax, l.IsDefault, l.CompanyId, l.ValidFrom, l.ValidTo,
                l.IsActive, l.Lines.Where(x => x.ValidTo == null || x.ValidTo >= day).Select(x => x.ToInfo()).ToList())).ToList(),
            prices.Select(p => p.ToInfo()).ToList(), rules.Select(r => r.ToInfo()).ToList(),
            profiles.Select(p => new CustomerPricingInfo(p.PartnerId, p.PriceListId, customers.GetValueOrDefault(p.PartnerId)?.PartnerGroupId, p.SalesRepId)).ToList());
    }
}

/// <summary>
/// The pricing pipeline of quotations, orders and invoices (ADR 0014 §3–§5): the header from the customer's profile, each line's price from the
/// resolution (another price needs <c>sensitive.editPrice</c>), the discount rules with their free lines, the manual discounts, the taxes, and
/// the exceptions: a manual discount above the user's role limit (<c>IRoleLimits</c>) and a price below the minimum, refused or sent to approval
/// per the company's settings unless the user holds <c>sensitive.discountAboveLimit</c> / <c>sensitive.sellBelowMinimum</c>.
/// </summary>
public sealed class SalesDocumentPricer(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    PricingService pricing,
    SalesTaxes taxes,
    SalesSettingsService settings,
    CustomerProfileService profiles,
    IRoleLimits limits)
{
    public const int MaxLines = 500;

    /// <param name="TrustPrices">The prices (and their discounts) come from a till that priced them itself (P13): no list check, no rules applied again;
    /// the rule discounts and free lines the till applied are taken as sent.</param>
    /// <param name="Lenient">A sale made offline and synced later (P13): an item blocked for sale or a customer made inactive since does not refuse it.</param>
    public sealed record Options(bool RequireWarehouse, bool AllowWalkIn = false, bool CheckTaxOverride = true, bool TrustPrices = false, bool Lenient = false);

    public async Task<PartnerInfo?> ApplyHeaderAsync(PricedDocument doc, SaveSalesBody r, Options o, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        PartnerInfo? customer = null;
        if (r.CustomerId is { } customerId)
        {
            customer = o.Lenient
                ? await lookups.FindPartnerAsync(customerId, ct) is { IsCustomer: true } known ? known : throw ApiException.Validation("customerId", SalesErrorCodes.CustomerNotFound)
                : await lookups.CustomerAsync(customerId, ct);
            await access.EnsureCustomerAsync(customerId, ct);
        }
        else if (!o.AllowWalkIn)
        {
            throw ApiException.Validation("customerId", SalesErrorCodes.CustomerRequired);
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        if (r.DocumentDiscountPercent is < 0 or > 100)
        {
            throw ApiException.Validation("documentDiscountPercent", SalesErrorCodes.InvalidDiscount);
        }

        var profile = await profiles.FindAsync(customer?.Id, ct);
        var (currency, rate) = await lookups.CurrencyAsync(company.Id, r.CurrencyCode ?? customer?.CurrencyCode, r.ExchangeRate, r.DocumentDate, ct);
        if (r.WarehouseId is { } warehouseId)
        {
            await lookups.WarehouseAsync(warehouseId, company.Id, ct);
        }

        var priceListId = r.PriceListId ?? profile?.PriceListId;
        PriceList? list = null;
        if (priceListId is { } listId)
        {
            list = await db.PriceLists.AsNoTracking().FirstOrDefaultAsync(l => l.Id == listId, ct)
                   ?? throw ApiException.Validation("priceListId", SalesErrorCodes.PriceListNotFound);
        }

        var repId = r.SalesRepId ?? profile?.SalesRepId;
        if (repId is { } rep && !await db.Reps.AnyAsync(x => x.Id == rep && x.IsActive, ct))
        {
            throw ApiException.Validation("salesRepId", SalesErrorCodes.RepNotFound);
        }

        var s = await settings.GetAsync(company.Id, ct);
        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.CustomerId = customer?.Id;
        doc.PartnerGroupId = customer?.PartnerGroupId;
        doc.SalesRepId = repId;
        doc.PriceListId = list?.Id;
        doc.PaymentTermId = r.PaymentTermId ?? customer?.CustomerPaymentTermId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = currency;
        doc.ExchangeRate = rate;
        doc.WarehouseId = r.WarehouseId;
        doc.PricesIncludeTax = r.PricesIncludeTax ?? list?.PricesIncludeTax ?? s.PricesIncludeTax;
        doc.DocumentDiscountPercent = r.DocumentDiscountPercent is > 0 ? r.DocumentDiscountPercent : null;
        doc.CustomerReference = SalesText.Trim(r.CustomerReference, 100);
        doc.Description = SalesText.Trim(r.Description, 500);
        doc.Reference = SalesText.Trim(r.Reference, 100);
        doc.Notes = SalesText.Trim(r.Notes, 2000);
        return customer;
    }

    /// <summary>
    /// Replaces the document's lines with the input: prices resolved or checked, rule discounts and their free lines (regenerated on every save),
    /// lines copied from another document keep their price and discounts.
    /// </summary>
    public async Task ApplyLinesAsync<TLine>(PricedDocument doc, List<TLine> lines, IReadOnlyList<SaveSalesLine> input, Options o, Action<TLine, SaveSalesLine, TLine?>? extra,
        CancellationToken ct) where TLine : PricedLine, new()
    {
        var itemIds = input.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value).ToList();
        var rulesFree = await db.DiscountRules.AsNoTracking().Where(r => r.IsActive && r.FreeItemId != null).Select(r => r.FreeItemId!.Value).ToListAsync(ct);
        var items = await lookups.ItemsAsync(itemIds.Concat(rulesFree), ct);
        var data = await pricing.LoadAsync(itemIds.Concat(rulesFree).ToList(), ct);
        var baseCurrency = await lookups.BaseCurrencyAsync(doc.CompanyId, ct);
        var canEditPrice = await access.HasAsync(Permissions.Sensitive.EditPrice, ct);
        var stored = lines.ToDictionary(l => l.Id);
        db.Set<TLine>().RemoveRange(lines);
        lines.Clear();
        for (var i = 0; i < input.Count; i++)
        {
            var l = input[i];
            string Field(string name) => $"lines[{i}].{name}";
            var previous = l.Id is { } keepId && stored.TryGetValue(keepId, out var old) ? old : null;
            if (previous is { IsFree: true, PriceSource: PriceSource.Free })
            {
                continue; // a rule's free line: made again below from its line
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            if (l.DiscountPercent is < 0 or > 100)
            {
                throw ApiException.Validation(Field("discountPercent"), SalesErrorCodes.InvalidDiscount);
            }

            var item = l.ItemId is { } itemId
                ? o.Lenient && items.TryGetValue(itemId, out var known) ? known : SalesLookups.Sellable(items, itemId, Field("itemId"))
                : null;
            if (item is null && string.IsNullOrWhiteSpace(l.Description))
            {
                throw ApiException.Validation(Field("description"), "REQUIRED");
            }

            var (unitId, factor, baseQuantity) = SalesLookups.Unit(item, l.UnitId, l.Quantity, Field("unitId"));
            var isStock = item?.IsStockable == true;
            var warehouse = l.WarehouseId ?? doc.WarehouseId;
            if (o.RequireWarehouse && isStock && warehouse is null)
            {
                throw ApiException.Validation(Field("warehouseId"), SalesErrorCodes.WarehouseRequired);
            }

            if (l.WarehouseId is { } lineWarehouse && lineWarehouse != doc.WarehouseId)
            {
                await lookups.WarehouseAsync(lineWarehouse, doc.CompanyId, ct, Field("warehouseId"));
            }

            var line = new TLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = lines.Count + 1, ItemId = item?.Id, Description = SalesText.Trim(l.Description, 300),
                UnitId = unitId, Quantity = l.Quantity, BaseQuantity = baseQuantity, IsStock = isStock, WarehouseId = isStock ? warehouse : l.WarehouseId,
                CostCenterId = l.CostCenterId, TaxCategoryId = l.TaxCategoryId ?? item?.TaxCategoryId, TaxCodeIds = DocumentLines.Codes(l.TaxCodeIds),
                DiscountPercent = l.DiscountPercent is > 0 ? l.DiscountPercent : null,
            };
            DiscountResult? deal = null;
            if (previous is { PriceSource: PriceSource.Copied } && (l.UnitPrice is null || l.UnitPrice == previous.UnitPrice))
            {
                // Copied from the quotation or the order: the customer was promised that price and those discounts.
                CopyPricing(previous, line);
            }
            else
            {
                var resolved = item is null
                    ? PriceResult.None(doc.CurrencyCode)
                    : PriceResolver.Resolve(data.Lists, data.ItemPrices, new PriceQuery(item.Id, unitId!.Value, item.BaseUnitId, factor, l.Quantity, doc.DocumentDate,
                        doc.CurrencyCode, baseCurrency, doc.ExchangeRate, doc.PriceListId, doc.CompanyId));
                decimal price;
                PriceSource source;
                if (l.UnitPrice is null)
                {
                    price = resolved.UnitPrice ?? throw ApiException.Validation(Field("unitPrice"), SalesErrorCodes.PriceRequired);
                    source = resolved.Source;
                }
                else if (o.TrustPrices)
                {
                    price = l.UnitPrice.Value < 0 ? throw ApiException.Validation(Field("unitPrice"), SalesErrorCodes.InvalidPrice) : l.UnitPrice.Value;
                    source = resolved.UnitPrice == price ? resolved.Source : PriceSource.Manual;
                }
                else if (previous is not null && l.UnitPrice == previous.UnitPrice && previous.ItemId == line.ItemId && previous.UnitId == line.UnitId)
                {
                    price = previous.UnitPrice;
                    source = previous.PriceSource;
                }
                else
                {
                    if (l.UnitPrice < 0)
                    {
                        throw ApiException.Validation(Field("unitPrice"), SalesErrorCodes.InvalidPrice);
                    }

                    if (resolved.UnitPrice is { } listPrice && l.UnitPrice != listPrice && !canEditPrice)
                    {
                        throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = Permissions.Sensitive.EditPrice, field = Field("unitPrice"), listPrice });
                    }

                    price = l.UnitPrice.Value;
                    source = resolved.UnitPrice == price ? resolved.Source : PriceSource.Manual;
                }

                line.UnitPrice = price;
                line.ListPrice = resolved.UnitPrice;
                line.PriceSource = source;
                line.PriceListId = resolved.PriceListId;
                line.MinimumPrice = resolved.MinimumPrice;
                if (item is not null && !o.TrustPrices)
                {
                    deal = DiscountResolver.Resolve(data.Rules, new DiscountQuery(item.Id, item.GroupId, doc.CustomerId, doc.PartnerGroupId, baseQuantity, factor,
                        doc.DocumentDate, doc.CurrencyCode, doc.CompanyId));
                    line.RuleDiscountPercent = deal.Percent;
                    line.RuleDiscountAmount = deal.AmountPerUnit;
                    line.DiscountRuleIds = deal.RuleIds.Count > 0 ? string.Join(',', deal.RuleIds) : null;
                }
                else if (o.TrustPrices && l.UnitPrice is not null)
                {
                    // P13: the till applied the rules (or a deal's free line) offline with the same resolvers; they are kept as sent.
                    if (l.RuleDiscountPercent is < 0 or > 100 || l.RuleDiscountAmount is < 0)
                    {
                        throw ApiException.Validation(Field("ruleDiscountPercent"), SalesErrorCodes.InvalidDiscount);
                    }

                    line.RuleDiscountPercent = l.IsFree ? 100 : l.RuleDiscountPercent ?? 0;
                    line.RuleDiscountAmount = l.IsFree ? 0 : l.RuleDiscountAmount ?? 0;
                    line.DiscountRuleIds = l.DiscountRuleIds is { Count: > 0 } ruleIds ? string.Join(',', ruleIds.Distinct()) : null;
                    if (l.IsFree)
                    {
                        line.IsFree = true;
                        line.PriceSource = PriceSource.Free;
                        line.DiscountPercent = null;
                    }
                }
            }

            if (previous is { IsFree: true })
            {
                line.IsFree = true;
                line.FreeOfLineId = previous.FreeOfLineId;
                line.FreeRuleId = previous.FreeRuleId;
                line.DiscountPercent = null;
            }

            extra?.Invoke(line, l, previous);
            lines.Add(line);
            db.Set<TLine>().Add(line);

            if (deal is { FreeBaseQuantity: > 0 } && item is not null)
            {
                var freeItem = deal.FreeItemId is { } freeId ? SalesLookups.Sellable(items, freeId, Field("itemId")) : item;
                var freePrice = PriceResolver.Resolve(data.Lists, data.ItemPrices, new PriceQuery(freeItem.Id, freeItem.BaseUnitId, freeItem.BaseUnitId, 1m, deal.FreeBaseQuantity,
                    doc.DocumentDate, doc.CurrencyCode, baseCurrency, doc.ExchangeRate, doc.PriceListId, doc.CompanyId));
                var free = new TLine
                {
                    Id = NewId.Next(), DocumentId = doc.Id, LineNo = lines.Count + 1, ItemId = freeItem.Id, Description = line.Description, UnitId = freeItem.BaseUnitId,
                    Quantity = deal.FreeBaseQuantity, BaseQuantity = deal.FreeBaseQuantity, IsStock = freeItem.IsStockable, WarehouseId = freeItem.IsStockable ? line.WarehouseId : null,
                    TaxCategoryId = freeItem.TaxCategoryId, UnitPrice = freePrice.UnitPrice ?? 0, ListPrice = freePrice.UnitPrice, PriceSource = PriceSource.Free,
                    PriceListId = freePrice.PriceListId, RuleDiscountPercent = 100, DiscountRuleIds = deal.FreeRuleId?.ToString(), IsFree = true, FreeOfLineId = line.Id,
                    FreeRuleId = deal.FreeRuleId, CostCenterId = line.CostCenterId,
                };
                if (o.RequireWarehouse && free.IsStock && free.WarehouseId is null)
                {
                    throw ApiException.Validation(Field("warehouseId"), SalesErrorCodes.WarehouseRequired);
                }

                lines.Add(free);
                db.Set<TLine>().Add(free);
            }
        }
    }

    public static void CopyPricing(PricedLine from, PricedLine to)
    {
        to.UnitPrice = from.UnitPrice;
        to.ListPrice = from.ListPrice;
        to.PriceSource = from.PriceSource is PriceSource.Free ? PriceSource.Free : PriceSource.Copied;
        to.PriceListId = from.PriceListId;
        to.MinimumPrice = from.MinimumPrice;
        to.RuleDiscountPercent = from.RuleDiscountPercent;
        to.RuleDiscountAmount = from.RuleDiscountAmount;
        to.DiscountRuleIds = from.DiscountRuleIds;
        to.DiscountPercent = from.DiscountPercent;
        to.IsFree = from.IsFree;
        to.FreeRuleId = from.FreeRuleId;
        to.TaxCategoryId = from.TaxCategoryId;
        to.TaxCodeIds = from.TaxCodeIds;
    }

    /// <summary>
    /// Taxes, line values (the ETA 5-decimal ones included), totals in the document and base currencies, and the exceptions. With
    /// <paramref name="enforce"/> a refused exception throws.
    /// </summary>
    public async Task<TaxDocumentResult> CalculateAsync<TLine>(PricedDocument doc, IReadOnlyList<TLine> lines, bool enforce, bool checkOverride, CancellationToken ct)
        where TLine : PricedLine
    {
        if (lines.Count == 0)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        var items = await lookups.ItemsAsync(lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var result = await taxes.CalculateAsync(doc.CompanyId, doc.BranchId, doc.DocumentDate, doc.CurrencyCode, doc.CustomerId, doc.PricesIncludeTax,
            lines.Select(l => new SalesTaxLine(l.Id.ToString(), l.Quantity, l.UnitPrice, LinePercent(l), LineAmount(l), l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds),
                l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.GroupId : null, !l.IsStock)).ToList(), doc.DocumentDiscountPercent, checkOverride, ct);
        var decimals = result.Rules.CurrencyDecimals;
        var byKey = result.Lines.ToDictionary(l => l.Key!);
        foreach (var l in lines)
        {
            var t = byKey[l.Id.ToString()];
            l.EtaSalesTotal = t.SalesTotal;
            l.EtaDiscount = t.Discount;
            l.EtaNetTotal = t.Net;
            l.EtaTotal = t.Total;
            l.NetAmount = t.PostingNet;
            l.TaxAmount = SalesText.Round(t.TaxTotal, decimals);
            l.WithholdingAmount = SalesText.Round(t.WithholdingTotal, decimals);
            l.LineTotal = l.NetAmount + l.TaxAmount;
            l.DiscountAmount = SalesText.Round(t.Discount, decimals);
            l.ManualDiscountPercent = l.IsFree ? 0 : SalesLineMath.ManualPercent(l.DiscountPercent, doc.DocumentDiscountPercent);
            l.BelowMinimum = !l.IsFree && l.MinimumPrice is { } minimum
                             && SalesLineMath.EffectiveUnitPrice(l.UnitPrice, l.RuleDiscountPercent, l.RuleDiscountAmount, l.DiscountPercent, doc.DocumentDiscountPercent) < minimum;
        }

        doc.GrossTotal = SalesText.Round(result.SalesTotal, decimals);
        doc.DiscountTotal = SalesText.Round(result.DiscountTotal, decimals);
        doc.NetTotal = result.NetTotal;
        doc.TaxTotal = result.TaxTotal;
        doc.WithholdingTotal = result.WithholdingTotal;
        doc.Total = result.Total;
        doc.Payable = result.Payable;
        var baseDecimals = await lookups.DecimalsAsync(await lookups.BaseCurrencyAsync(doc.CompanyId, ct), ct);
        doc.TotalBase = FxMath.ToBase(doc.Total, doc.ExchangeRate, baseDecimals);
        await EvaluateExceptionsAsync(doc, lines, enforce, ct);
        return result;
    }

    /// <summary>
    /// The exceptions of the current user (who saves or submits): a manual discount above their role limit, a price below the minimum. Refused
    /// at once when the company refuses (<paramref name="enforce"/>); with the approval setting the document must be approved.
    /// </summary>
    public async Task EvaluateExceptionsAsync<TLine>(PricedDocument doc, IReadOnlyList<TLine> lines, bool enforce, CancellationToken ct) where TLine : PricedLine
    {
        var userLimits = await limits.ForCurrentUserAsync(ct);
        // Lines copied from a quotation or an order were checked (and approved) there: their discounts and prices are not the current user's.
        var own = lines.Where(l => !l.IsFree && l.PriceSource != PriceSource.Copied).ToList();
        doc.MaxManualDiscountPercent = own.Select(l => l.ManualDiscountPercent).DefaultIfEmpty(0).Max();
        doc.DiscountAboveLimit = !userLimits.AllowsDiscount(doc.MaxManualDiscountPercent) && !await access.HasAsync(Permissions.Sensitive.DiscountAboveLimit, ct);
        doc.BelowMinimum = own.Any(l => l.BelowMinimum) && !await access.HasAsync(SalesPermissions.SellBelowMinimum, ct);
        var s = await settings.GetAsync(doc.CompanyId, ct);
        if (enforce && doc.DiscountAboveLimit && s.DiscountLimitAction == ExceptionAction.Refuse)
        {
            throw new ApiException(403, SalesErrorCodes.DiscountAboveLimit, "The discount is above the user's limit.", details:
                new { limit = userLimits.MaxDiscountPercent, discount = doc.MaxManualDiscountPercent });
        }

        if (enforce && doc.BelowMinimum && s.BelowMinimumAction == ExceptionAction.Refuse)
        {
            throw new ApiException(403, SalesErrorCodes.BelowMinimumPrice, "A line is priced below its minimum price.", details:
                new { lines = lines.Where(l => l.BelowMinimum).Select(l => new { line = l.LineNo, minimum = l.MinimumPrice, price = l.UnitPrice }).ToList() });
        }

        doc.ApprovalRequired = (doc.DiscountAboveLimit && s.DiscountLimitAction == ExceptionAction.Approval)
                               || (doc.BelowMinimum && s.BelowMinimumAction == ExceptionAction.Approval)
                               || doc.CreditStatus == CreditStatus.ApprovalRequired;
    }

    /// <summary>The line discount the tax engine takes: 100% for a free line, the manual percent alone, or the amount of the rules and the manual percent.</summary>
    private static decimal? LinePercent(PricedLine l) =>
        l.IsFree ? 100m : l.RuleDiscountPercent == 0 && l.RuleDiscountAmount == 0 ? l.DiscountPercent : null;

    private static decimal? LineAmount(PricedLine l) =>
        l.IsFree || (l.RuleDiscountPercent == 0 && l.RuleDiscountAmount == 0)
            ? null
            : SalesLineMath.LineDiscount(l.Quantity, l.UnitPrice, l.RuleDiscountPercent, l.RuleDiscountAmount, l.DiscountPercent ?? 0) is > 0 and var amount ? amount : null;

    /// <summary>The approval facts of a priced document: amounts in base currency, the largest manual discount and the exceptions found.</summary>
    public static IReadOnlyDictionary<string, decimal> Facts(PricedDocument doc, int lineCount) => new Dictionary<string, decimal>
    {
        ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["amountDocument"] = doc.Total, ["discountPercent"] = doc.MaxManualDiscountPercent,
        ["discountAboveLimit"] = doc.DiscountAboveLimit ? 1 : 0, ["belowMinimum"] = doc.BelowMinimum ? 1 : 0,
        ["creditExceeded"] = doc.CreditStatus == CreditStatus.ApprovalRequired ? 1 : 0, ["lines"] = lineCount,
        [IDocumentStore.ApprovalRequiredFact] = doc.ApprovalRequired ? 1 : 0,
    };
}

/// <summary>
/// Credit control (SPEC §7, ADR 0014 §6): the limit by amount (balance + released orders not invoiced + this document, in base currency) and by
/// days overdue (the oldest overdue item). Checked at submit (block, approval, or the permission <c>sensitive.exceedCreditLimit</c>), and again at
/// posting under an application lock on the customer, so two orders or invoices posted at once cannot both use the last of the limit.
/// </summary>
public sealed class CreditService(
    SalesDbContext db,
    CustomerProfileService profiles,
    SalesProgress progress,
    SalesLookups lookups,
    SalesAccess access,
    IPartnerLedger ledger,
    IAuditLogger audit,
    TimeProvider time)
{
    /// <summary>Orders, and invoices that do not come from an order (an order's invoice was checked with its order).</summary>
    public static bool Applies(PricedDocument doc) => doc.CustomerId is not null && doc.ReversalOfId is null && (doc is SalesOrder || doc is SalesInvoice { OrderId: null });

    public async Task<(CreditPolicy Policy, CreditCheckResult? Result)> EvaluateAsync(PricedDocument doc, CancellationToken ct)
    {
        var customerId = doc.CustomerId!.Value;
        var company = await lookups.CompanyAsync(doc.CompanyId, ct);
        var today = SalesText.Today(time, company?.TimeZone);
        var policy = await profiles.PolicyAsync(doc.CompanyId, customerId, today, ct);
        if (policy.Mode == CreditControlMode.None || (policy.LimitBase is null && policy.MaxOverdueDays is null))
        {
            return (policy, null);
        }

        var exposure = await ledger.CreditExposureAsync(doc.CompanyId, customerId, today, ct);
        var openOrders = await progress.OpenOrdersBaseAsync(doc.CompanyId, customerId, doc is SalesOrder ? doc.Id : null, ct);
        var documentBase = doc.TotalBase;
        if (doc is SalesInvoice invoice && invoice.PaidAmount > 0)
        {
            documentBase = Math.Max(0, documentBase - FxMath.ToBase(invoice.PaidAmount, invoice.ExchangeRate));
        }

        var result = CreditCheck.Evaluate(policy, new CreditPosition(exposure.BalanceBase, openOrders, documentBase, exposure.OldestOverdueDays, exposure.OverdueBase));
        doc.CreditExposureBase = result.ExposureBase;
        doc.CreditLimitBase = result.LimitBase;
        doc.CreditOverdueDays = result.OldestOverdueDays;
        return (policy, result);
    }

    /// <summary>At submit: Ok, approval needed, passed by the permission (audited), or refused.</summary>
    public async Task CheckAtSubmitAsync(PricedDocument doc, CancellationToken ct)
    {
        if (!Applies(doc))
        {
            doc.CreditStatus = CreditStatus.NotChecked;
            return;
        }

        var (policy, result) = await EvaluateAsync(doc, ct);
        if (result is not { Exceeded: true })
        {
            doc.CreditStatus = CreditStatus.Ok;
            return;
        }

        if (await access.HasAsync(Permissions.Sensitive.ExceedCreditLimit, ct))
        {
            Override(doc, result);
            return;
        }

        if (policy.Mode == CreditControlMode.Approval)
        {
            doc.CreditStatus = CreditStatus.ApprovalRequired;
            return;
        }

        throw Exceeded(result);
    }

    /// <summary>At posting, in the posting transaction and under the customer's lock: the position again (an approval stands for its own excess).</summary>
    public async Task EnforceAtPostingAsync(PricedDocument doc, CancellationToken ct)
    {
        if (!Applies(doc))
        {
            return;
        }

        await LockAsync(doc.CompanyId, doc.CustomerId!.Value, ct);
        var (_, result) = await EvaluateAsync(doc, ct);
        if (result is not { Exceeded: true })
        {
            if (doc.CreditStatus == CreditStatus.NotChecked)
            {
                doc.CreditStatus = CreditStatus.Ok;
            }

            return;
        }

        if (doc.CreditStatus is CreditStatus.ApprovalRequired or CreditStatus.Overridden)
        {
            return;
        }

        if (await access.HasAsync(Permissions.Sensitive.ExceedCreditLimit, ct))
        {
            Override(doc, result);
            return;
        }

        throw Exceeded(result);
    }

    /// <summary>Serializes credit checks of one customer of a company until the transaction ends.</summary>
    private Task LockAsync(Guid companyId, Guid customerId, CancellationToken ct) =>
        db.Database.ExecuteSqlRawAsync(
            "DECLARE @r int; EXEC @r = sp_getapplock @Resource = {0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000; " +
            "IF @r < 0 THROW 51000, 'The customer''s credit check is busy.', 1;", [$"sa.credit:{companyId:N}:{customerId:N}"], ct);

    private void Override(PricedDocument doc, CreditCheckResult result)
    {
        doc.CreditStatus = CreditStatus.Overridden;
        audit.Log(db, "CreditLimitOverridden", doc.TypeKey, doc.Id.ToString(),
            $"Credit limit exceeded on {doc.DisplayNumber} and passed by the user's permission", new { result.ExposureBase, result.LimitBase, result.OldestOverdueDays, result.MaxOverdueDays });
    }

    private static ApiException Exceeded(CreditCheckResult r) =>
        new(409, SalesErrorCodes.CreditLimitExceeded, "The customer's credit limit is exceeded.", details: new
        {
            exceedsAmount = r.ExceedsAmount, exceedsDays = r.ExceedsDays, exposure = r.ExposureBase, limit = r.LimitBase, available = r.AvailableBase,
            overdueDays = r.OldestOverdueDays, maxOverdueDays = r.MaxOverdueDays,
        });
}
