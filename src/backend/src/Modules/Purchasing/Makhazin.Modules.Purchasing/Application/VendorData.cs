using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record SaveVendorPriceRequest(
    Guid PartnerId,
    Guid ItemId,
    decimal UnitPrice,
    string CurrencyCode,
    Guid? UnitId = null,
    decimal MinQuantity = 0,
    DateOnly? ValidFrom = null,
    DateOnly? ValidTo = null,
    string? VendorItemCode = null,
    int? LeadTimeDays = null,
    string? Notes = null,
    bool IsActive = true);

/// <summary>A default price for an order line and where it came from.</summary>
public sealed record PriceDefault(decimal UnitPrice, PriceSource Source, Guid? VendorPriceId, int? LeadTimeDays);

/// <summary>
/// Vendor price lists (SPEC §6 "قوائم أسعار الموردين بمدة صلاحية وحد أدنى للكمية"): an item's price from a vendor per unit and currency, with a
/// minimum quantity and validity dates. Orders default their prices from them, else from the vendor's last purchase price (P9 approved vendors).
/// </summary>
public sealed class VendorPriceService(PurchasingDbContext db, PurchasingLookups lookups, IItemVendors vendors)
{
    public async Task<VendorPrice> SaveAsync(VendorPrice? price, SaveVendorPriceRequest r, CancellationToken ct)
    {
        await lookups.VendorAsync(r.PartnerId, ct, "partnerId");
        var items = await lookups.ItemsAsync([r.ItemId], ct);
        var item = PurchasingLookups.Purchasable(items, r.ItemId, "itemId");
        var unit = item.Unit(r.UnitId ?? item.PurchaseUnitId) ?? (r.UnitId is null ? item.BaseUnit : null) ?? throw ApiException.Validation("unitId", PurchasingErrorCodes.UnitNotAllowed);
        if (r.UnitPrice < 0 || r.MinQuantity < 0)
        {
            throw ApiException.Validation("unitPrice", PurchasingErrorCodes.InvalidPrice);
        }

        if (r.ValidFrom is { } from && r.ValidTo is { } to && to < from)
        {
            throw ApiException.Validation("validTo", "BEFORE_VALID_FROM");
        }

        price ??= new VendorPrice();
        var currency = r.CurrencyCode.Trim().ToUpperInvariant();
        var candidate = new PriceCandidate(price.Id, unit.UnitId, currency, r.UnitPrice, r.MinQuantity, r.ValidFrom, r.ValidTo, r.IsActive);
        var others = await db.VendorPrices.AsNoTracking().Where(p => p.PartnerId == r.PartnerId && p.ItemId == r.ItemId && p.Id != price.Id && p.IsActive).ToListAsync(ct);
        if (r.IsActive && others.Select(Candidate).Any(o => PriceListRules.Overlaps(o, candidate)))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.DuplicatePrice, details: new { r.MinQuantity, r.ValidFrom, r.ValidTo });
        }

        price.PartnerId = r.PartnerId;
        price.ItemId = r.ItemId;
        price.UnitId = unit.UnitId;
        price.CurrencyCode = currency;
        price.UnitPrice = r.UnitPrice;
        price.MinQuantity = r.MinQuantity;
        price.ValidFrom = r.ValidFrom;
        price.ValidTo = r.ValidTo;
        price.VendorItemCode = PurchasingText.Trim(r.VendorItemCode, 60);
        price.LeadTimeDays = r.LeadTimeDays;
        price.Notes = PurchasingText.Trim(r.Notes, 500);
        price.IsActive = r.IsActive;
        if (db.Entry(price).State == EntityState.Detached)
        {
            db.VendorPrices.Add(price);
        }

        return price;
    }

    public static PriceCandidate Candidate(VendorPrice p) => new(p.Id, p.UnitId, p.CurrencyCode, p.UnitPrice, p.MinQuantity, p.ValidFrom, p.ValidTo, p.IsActive);

    /// <summary>The price list's price on the date (the line's unit and the order currency), else the vendor's last price in that currency (converted to the unit).</summary>
    public async Task<PriceDefault?> DefaultAsync(Guid vendorId, ItemInfo item, Guid unitId, string currency, decimal quantity, DateOnly date, CancellationToken ct)
    {
        var prices = await db.VendorPrices.AsNoTracking().Where(p => p.PartnerId == vendorId && p.ItemId == item.Id).ToListAsync(ct);
        if (PriceListRules.Pick(prices.Select(Candidate), unitId, currency, quantity, date) is { } pick)
        {
            return new PriceDefault(pick.UnitPrice, PriceSource.PriceList, pick.Id, prices.First(p => p.Id == pick.Id).LeadTimeDays);
        }

        var last = (await vendors.ForItemAsync(item.Id, ct)).FirstOrDefault(v => v.PartnerId == vendorId);
        if (last is { LastPurchasePrice: { } lastPrice } && string.Equals(last.LastPurchaseCurrency, currency, StringComparison.OrdinalIgnoreCase))
        {
            var from = item.Unit(last.LastPurchaseUnitId)?.Factor ?? 1m;
            var to = item.Unit(unitId)?.Factor ?? 1m;
            return new PriceDefault(Math.Round(lastPrice / from * to, 6, MidpointRounding.AwayFromZero), PriceSource.LastPrice, null, last.LeadTimeDays);
        }

        return null;
    }
}

public sealed record VendorRatingDto(Guid VendorId, string VendorCode, string VendorName, DateOnly From, DateOnly To, decimal OnTimePercent, decimal ReturnRatePercent,
    decimal PriceVariancePercent, decimal Score, decimal ReceivedQuantity, decimal ReturnedQuantity, int Deliveries);

/// <summary>
/// The vendor rating per period (SPEC §6 "تقييم المورد: الالتزام بالمواعيد، نسبة المرتجعات، وفروق الأسعار"), computed from the posted receipts and
/// returns of the period: on time against each order line's expected date, returns against receipts, and the receipt price against the price list
/// on the order date (else the vendor's previous receipt price of the item).
/// </summary>
public sealed class VendorRatingService(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, PurchasingSettingsService settings)
{
    public async Task<IReadOnlyList<VendorRatingDto>> RateAsync(Guid companyId, DateOnly from, DateOnly to, Guid? vendorId, CancellationToken ct)
    {
        var (fromDate, toDate) = (from, to);
        var receipts = await access.FilterAsync(db.Receipts.AsNoTracking(), ct);
        var rows = await (from l in db.ReceiptLines.AsNoTracking()
                          join r in receipts on l.DocumentId equals r.Id
                          where r.CompanyId == companyId && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.DocumentDate >= fromDate && r.DocumentDate <= toDate
                                && (vendorId == null || r.VendorId == vendorId)
                          select new { r.VendorId, r.DocumentDate, r.ExchangeRate, l.Id, l.ItemId, l.UnitId, l.ExpectedDate, l.BaseQuantity, l.Quantity, l.UnitPrice, l.OrderLineId })
            .ToListAsync(ct);
        var returns = await access.FilterAsync(db.Returns.AsNoTracking(), ct);
        var returned = await (from l in db.ReturnLines.AsNoTracking()
                              join r in returns on l.DocumentId equals r.Id
                              where r.CompanyId == companyId && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.DocumentDate >= fromDate && r.DocumentDate <= toDate
                                    && (vendorId == null || r.VendorId == vendorId)
                              group l by r.VendorId into g
                              select new { VendorId = g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToListAsync(ct);
        var orderLineIds = rows.Select(r => r.OrderLineId).Distinct().ToList();
        var orderDates = await (from l in db.OrderLines.AsNoTracking()
                                join o in db.Orders.AsNoTracking() on l.DocumentId equals o.Id
                                where orderLineIds.Contains(l.Id)
                                select new { l.Id, o.DocumentDate, o.CurrencyCode }).ToDictionaryAsync(x => x.Id, ct);
        var vendorIds = rows.Select(r => r.VendorId).Concat(returned.Select(r => r.VendorId)).Distinct().ToList();
        var prices = await db.VendorPrices.AsNoTracking().Where(p => vendorIds.Contains(p.PartnerId)).ToListAsync(ct);
        var history = await (from l in db.ReceiptLines.AsNoTracking()
                             join r in db.Receipts.AsNoTracking() on l.DocumentId equals r.Id
                             where r.CompanyId == companyId && vendorIds.Contains(r.VendorId) && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && r.DocumentDate < fromDate
                             select new { r.VendorId, l.ItemId, l.UnitId, l.UnitPrice, r.DocumentDate }).ToListAsync(ct);
        var grace = (await settings.GetAsync(companyId, ct)).LateOrderGraceDays;
        var partners = await lookups.PartnersAsync(vendorIds, ct);
        var result = new List<VendorRatingDto>();
        foreach (var vendor in vendorIds)
        {
            var mine = rows.Where(r => r.VendorId == vendor).OrderBy(r => r.DocumentDate).ToList();
            var deliveries = mine.Select(r => new DeliveryFact(r.ExpectedDate, r.DocumentDate, r.BaseQuantity)).ToList();
            var priceFacts = new List<PriceFact>();
            var previous = history.Where(h => h.VendorId == vendor).OrderBy(h => h.DocumentDate).ToList();
            foreach (var r in mine.Where(r => r.ItemId is not null && r.Quantity > 0))
            {
                var orderDate = orderDates.TryGetValue(r.OrderLineId, out var o) ? o.DocumentDate : r.DocumentDate;
                var currency = orderDates.TryGetValue(r.OrderLineId, out var oc) ? oc.CurrencyCode : "";
                var listed = PriceListRules.Pick(prices.Where(p => p.PartnerId == vendor && p.ItemId == r.ItemId).Select(VendorPriceService.Candidate), r.UnitId ?? Guid.Empty,
                    currency, r.Quantity, orderDate);
                var reference = listed?.UnitPrice ?? previous.LastOrDefault(h => h.ItemId == r.ItemId && h.UnitId == r.UnitId)?.UnitPrice;
                if (reference is { } refPrice && refPrice > 0)
                {
                    priceFacts.Add(new PriceFact(r.UnitPrice, refPrice, r.Quantity));
                }

                previous.Add(new { r.VendorId, r.ItemId, r.UnitId, r.UnitPrice, r.DocumentDate });
            }

            var rating = VendorRatingMath.Compute(deliveries, returned.FirstOrDefault(x => x.VendorId == vendor)?.Quantity ?? 0, priceFacts, grace);
            var partner = partners.GetValueOrDefault(vendor);
            result.Add(new VendorRatingDto(vendor, partner?.Code ?? "", partner?.NameAr ?? "", from, to, rating.OnTimePercent, rating.ReturnRatePercent, rating.PriceVariancePercent,
                rating.Score, rating.ReceivedQuantity, rating.ReturnedQuantity, rating.Deliveries));
        }

        return result.OrderByDescending(r => r.Score).ThenBy(r => r.VendorCode).ToList();
    }
}
