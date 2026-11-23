using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Sales.Application;

public sealed record RepRateBody(Guid ItemGroupId, decimal Percent);

public sealed record SaveRepRequest(string Code, string NameAr, string? NameEn = null, Guid? UserId = null, Guid? BranchId = null, string? Email = null, string? Phone = null,
    CommissionBasis CommissionBasis = CommissionBasis.Sales, decimal CommissionPercent = 0, bool IsActive = true, IReadOnlyList<RepRateBody>? Rates = null,
    string? RowVersion = null);

public sealed record TargetBody(Guid CompanyId, int Year, int Month, decimal Amount);

public sealed record PriceListLineBody(Guid ItemId, decimal UnitPrice, Guid? UnitId = null, decimal MinQuantity = 0, decimal? MinimumPrice = null, DateOnly? ValidFrom = null,
    DateOnly? ValidTo = null);

/// <summary>A price list; with <see cref="Lines"/> its lines are replaced (null keeps them).</summary>
public sealed record SavePriceListRequest(string Code, string NameAr, string CurrencyCode, string? NameEn = null, PriceListKind Kind = PriceListKind.Retail,
    bool PricesIncludeTax = false, bool IsDefault = false, Guid? CompanyId = null, DateOnly? ValidFrom = null, DateOnly? ValidTo = null, bool IsActive = true,
    string? Notes = null, IReadOnlyList<PriceListLineBody>? Lines = null, string? RowVersion = null);

public sealed record SaveItemPriceRequest(Guid ItemId, string CurrencyCode, decimal Price, Guid? UnitId = null, decimal? MinimumPrice = null, bool PricesIncludeTax = false);

public sealed record SaveDiscountRuleRequest(string Code, string NameAr, DiscountKind Kind, decimal Value = 0, string? NameEn = null, Guid? ItemId = null,
    Guid? ItemGroupId = null, Guid? CustomerId = null, Guid? PartnerGroupId = null, decimal MinQuantity = 0, decimal BuyQuantity = 0, decimal FreeQuantity = 0,
    Guid? FreeItemId = null, string? CurrencyCode = null, DateOnly? ValidFrom = null, DateOnly? ValidTo = null, int Priority = 100, bool Stackable = false,
    Guid? CompanyId = null, bool IsActive = true, string? Notes = null, string? RowVersion = null);

public sealed record SaveCustomerProfileRequest(Guid? SalesRepId = null, Guid? PriceListId = null, decimal? CreditLimit = null, string? CreditLimitCurrency = null,
    int? MaxOverdueDays = null, CustomerCreditControl CreditControl = CustomerCreditControl.Inherit, string? Notes = null, string? RowVersion = null);

public sealed record SaveSettingsRequest(
    CreditControlMode CreditControl = CreditControlMode.Block,
    int? DefaultMaxOverdueDays = null,
    ExceptionAction DiscountLimitAction = ExceptionAction.Refuse,
    ExceptionAction BelowMinimumAction = ExceptionAction.Refuse,
    bool InvoiceBeforeDelivery = false,
    ReservationPolicy Reservation = ReservationPolicy.Strict,
    bool PostDiscountsSeparately = false,
    bool PricesIncludeTax = false,
    int QuotationValidityDays = 14,
    int QuotationExpiryAlertDays = 3,
    int LateDeliveryGraceDays = 0,
    bool ReturnsToInspection = false);

/// <summary>Sales reps: the master data (mirrored into the sales-rep dimension of the ledger), their item-group rates and monthly targets.</summary>
public sealed class SalesReps(SalesDbContext db, IDimensionDirectory dimensions)
{
    private readonly Dictionary<Guid, Guid?> _dimensions = [];

    /// <summary>The rep's sales-rep dimension value (journal lines carry it), or null.</summary>
    public async Task<Guid?> DimensionOfAsync(Guid? repId, CancellationToken ct)
    {
        if (repId is not { } id)
        {
            return null;
        }

        if (!_dimensions.TryGetValue(id, out var value))
        {
            value = await db.Reps.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(r => r.Id == id).Select(r => r.DimensionValueId).FirstOrDefaultAsync(ct);
            _dimensions[id] = value;
        }

        return value;
    }

    public async Task ApplyAsync(SalesRep rep, SaveRepRequest r, CancellationToken ct)
    {
        var code = r.Code.Trim().ToUpperInvariant();
        if (await db.Reps.AnyAsync(x => x.Code == code && x.Id != rep.Id, ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.DuplicateCode, details: new { code });
        }

        if (r.CommissionPercent is < 0 or > 100 || r.Rates?.Any(x => x.Percent is < 0 or > 100) == true)
        {
            throw ApiException.Validation("commissionPercent", SalesErrorCodes.InvalidCommission);
        }

        rep.Code = code;
        rep.NameAr = r.NameAr.Trim();
        rep.NameEn = SalesText.Trim(r.NameEn, 200) ?? rep.NameAr;
        rep.UserId = r.UserId;
        rep.BranchId = r.BranchId;
        rep.Email = SalesText.Trim(r.Email, 200);
        rep.Phone = SalesText.Trim(r.Phone, 30);
        rep.CommissionBasis = r.CommissionBasis;
        rep.CommissionPercent = r.CommissionPercent;
        rep.IsActive = r.IsActive;
        if (r.Rates is not null)
        {
            db.RepRates.RemoveRange(rep.Rates);
            rep.Rates = r.Rates.GroupBy(x => x.ItemGroupId).Select(g => new RepCommissionRate { RepId = rep.Id, ItemGroupId = g.Key, Percent = g.Last().Percent }).ToList();
            db.RepRates.AddRange(rep.Rates);
        }

        rep.DimensionValueId = await dimensions.EnsureValueAsync(DimensionKind.SalesRep, rep.Id, rep.Code, rep.NameAr, rep.NameEn, ct);
        _dimensions[rep.Id] = rep.DimensionValueId;
    }

    /// <summary>Sets a rep's monthly targets (a target of zero removes the month's).</summary>
    public async Task SetTargetsAsync(SalesRep rep, IReadOnlyList<TargetBody> targets, CancellationToken ct)
    {
        foreach (var t in targets)
        {
            if (t.Month is < 1 or > 12 || t.Year is < 2000 or > 2200 || t.Amount < 0)
            {
                throw ApiException.Validation("targets", SalesErrorCodes.InvalidTarget);
            }

            var row = await db.Targets.FirstOrDefaultAsync(x => x.RepId == rep.Id && x.CompanyId == t.CompanyId && x.Year == t.Year && x.Month == t.Month, ct);
            if (t.Amount == 0)
            {
                if (row is not null)
                {
                    db.Targets.Remove(row);
                }

                continue;
            }

            if (row is null)
            {
                db.Targets.Add(new RepTarget { RepId = rep.Id, CompanyId = t.CompanyId, Year = t.Year, Month = t.Month, Amount = t.Amount });
            }
            else
            {
                row.Amount = t.Amount;
            }
        }
    }
}

/// <summary>Price lists (with their lines), item sales prices and discount rules: checked and saved.</summary>
public sealed class PricingAdmin(SalesDbContext db, SalesLookups lookups)
{
    public async Task ApplyAsync(PriceList list, SavePriceListRequest r, CancellationToken ct)
    {
        var code = r.Code.Trim().ToUpperInvariant();
        if (await db.PriceLists.AnyAsync(x => x.Code == code && x.Id != list.Id, ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.DuplicateCode, details: new { code });
        }

        if (r.ValidFrom is { } from && r.ValidTo is { } to && to < from)
        {
            throw ApiException.Validation("validTo", "BEFORE_VALID_FROM");
        }

        list.Code = code;
        list.NameAr = r.NameAr.Trim();
        list.NameEn = SalesText.Trim(r.NameEn, 200) ?? list.NameAr;
        list.Kind = r.Kind;
        list.CurrencyCode = r.CurrencyCode.Trim().ToUpperInvariant();
        list.PricesIncludeTax = r.PricesIncludeTax;
        list.IsDefault = r.IsDefault;
        list.CompanyId = r.CompanyId;
        list.ValidFrom = r.ValidFrom;
        list.ValidTo = r.ValidTo;
        list.IsActive = r.IsActive;
        list.Notes = SalesText.Trim(r.Notes, 500);
        if (r.IsDefault)
        {
            // One default list per currency and company.
            foreach (var other in await db.PriceLists.Where(x => x.Id != list.Id && x.IsDefault && x.CurrencyCode == list.CurrencyCode && x.CompanyId == list.CompanyId)
                         .ToListAsync(ct))
            {
                other.IsDefault = false;
            }
        }

        if (r.Lines is not null)
        {
            db.PriceListLines.RemoveRange(list.Lines);
            list.Lines = [];
            await AddLinesAsync(list, r.Lines, ct);
        }
    }

    /// <summary>Adds (or replaces, same item, unit, minimum quantity and start) lines of a list after checking items, units and prices.</summary>
    public async Task AddLinesAsync(PriceList list, IReadOnlyList<PriceListLineBody> lines, CancellationToken ct)
    {
        var items = await lookups.ItemsAsync(lines.Select(l => l.ItemId), ct);
        for (var i = 0; i < lines.Count; i++)
        {
            var l = lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (!items.TryGetValue(l.ItemId, out var item))
            {
                throw ApiException.Validation(Field("itemId"), SalesErrorCodes.ItemNotFound);
            }

            if (l.UnitId is { } unitId && item.Unit(unitId) is null)
            {
                throw ApiException.Validation(Field("unitId"), SalesErrorCodes.UnitNotAllowed);
            }

            if (l.UnitPrice < 0 || l.MinQuantity < 0 || l.MinimumPrice < 0)
            {
                throw ApiException.Validation(Field("unitPrice"), SalesErrorCodes.InvalidPrice);
            }

            var unit = l.UnitId == item.BaseUnitId ? null : l.UnitId;
            var same = list.Lines.FirstOrDefault(x => x.ItemId == l.ItemId && x.UnitId == unit && x.MinQuantity == l.MinQuantity && x.ValidFrom == l.ValidFrom);
            if (same is not null)
            {
                same.UnitPrice = l.UnitPrice;
                same.MinimumPrice = l.MinimumPrice;
                same.ValidTo = l.ValidTo;
                continue;
            }

            var line = new PriceListLine
            {
                PriceListId = list.Id, ItemId = l.ItemId, UnitId = unit, MinQuantity = l.MinQuantity, UnitPrice = l.UnitPrice, MinimumPrice = l.MinimumPrice,
                ValidFrom = l.ValidFrom, ValidTo = l.ValidTo,
            };
            list.Lines.Add(line);
            db.PriceListLines.Add(line);
        }
    }

    public async Task<ItemSalesPrice> SaveItemPriceAsync(SaveItemPriceRequest r, CancellationToken ct)
    {
        var items = await lookups.ItemsAsync([r.ItemId], ct);
        var item = items.GetValueOrDefault(r.ItemId) ?? throw ApiException.Validation("itemId", SalesErrorCodes.ItemNotFound);
        if (r.UnitId is { } unitId && item.Unit(unitId) is null)
        {
            throw ApiException.Validation("unitId", SalesErrorCodes.UnitNotAllowed);
        }

        if (r.Price < 0 || r.MinimumPrice < 0)
        {
            throw ApiException.Validation("price", SalesErrorCodes.InvalidPrice);
        }

        var currency = r.CurrencyCode.Trim().ToUpperInvariant();
        var unit = r.UnitId == item.BaseUnitId ? null : r.UnitId;
        var row = await db.ItemPrices.FirstOrDefaultAsync(p => p.ItemId == r.ItemId && p.CurrencyCode == currency && p.UnitId == unit, ct);
        if (row is null)
        {
            row = new ItemSalesPrice { ItemId = r.ItemId, CurrencyCode = currency, UnitId = unit };
            db.ItemPrices.Add(row);
        }

        row.Price = r.Price;
        row.MinimumPrice = r.MinimumPrice;
        row.PricesIncludeTax = r.PricesIncludeTax;
        return row;
    }

    public async Task ApplyAsync(DiscountRule rule, SaveDiscountRuleRequest r, CancellationToken ct)
    {
        var code = r.Code.Trim().ToUpperInvariant();
        if (await db.DiscountRules.AnyAsync(x => x.Code == code && x.Id != rule.Id, ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.DuplicateCode, details: new { code });
        }

        var invalid = r.Kind switch
        {
            DiscountKind.Percent => r.Value is <= 0 or > 100,
            DiscountKind.Amount => r.Value <= 0 || string.IsNullOrWhiteSpace(r.CurrencyCode),
            _ => r.BuyQuantity <= 0 || r.FreeQuantity <= 0,
        };
        if (invalid || (r.ItemId is not null && r.ItemGroupId is not null) || (r.CustomerId is not null && r.PartnerGroupId is not null) || r.MinQuantity < 0
            || (r.ValidFrom is { } from && r.ValidTo is { } to && to < from))
        {
            throw ApiException.Validation("kind", SalesErrorCodes.InvalidDiscountRule);
        }

        var ids = new[] { r.ItemId, r.FreeItemId }.Where(x => x is not null).Select(x => x!.Value).ToList();
        var items = await lookups.ItemsAsync(ids, ct);
        if (ids.Any(id => !items.ContainsKey(id)))
        {
            throw ApiException.Validation("itemId", SalesErrorCodes.ItemNotFound);
        }

        if (r.CustomerId is { } customer)
        {
            await lookups.CustomerAsync(customer, ct);
        }

        rule.Code = code;
        rule.NameAr = r.NameAr.Trim();
        rule.NameEn = SalesText.Trim(r.NameEn, 200) ?? rule.NameAr;
        rule.Kind = r.Kind;
        rule.Value = r.Kind == DiscountKind.FreeGoods ? 0 : r.Value;
        rule.ItemId = r.ItemId;
        rule.ItemGroupId = r.ItemGroupId;
        rule.CustomerId = r.CustomerId;
        rule.PartnerGroupId = r.PartnerGroupId;
        rule.MinQuantity = r.MinQuantity;
        rule.BuyQuantity = r.Kind == DiscountKind.FreeGoods ? r.BuyQuantity : 0;
        rule.FreeQuantity = r.Kind == DiscountKind.FreeGoods ? r.FreeQuantity : 0;
        rule.FreeItemId = r.Kind == DiscountKind.FreeGoods ? r.FreeItemId : null;
        rule.CurrencyCode = r.Kind == DiscountKind.Amount ? r.CurrencyCode!.Trim().ToUpperInvariant() : null;
        rule.ValidFrom = r.ValidFrom;
        rule.ValidTo = r.ValidTo;
        rule.Priority = r.Priority;
        rule.Stackable = r.Stackable;
        rule.CompanyId = r.CompanyId;
        rule.IsActive = r.IsActive;
        rule.Notes = SalesText.Trim(r.Notes, 500);
    }
}

/// <summary>
/// The "own customers" scope of sales reps (SPEC §4.1 "المندوب يشوف عملاءه بس"), replacing P6's default: the customers whose sales profile names
/// a rep that is the user, plus the partners the user created that no other rep was given. While sales is off, P6's default applies.
/// </summary>
internal sealed class SalesOwnershipScope(SalesDbContext db, ICurrentUser user, IFeatureChecker features, IServiceProvider services) : IPartnerOwnershipScope
{
    public async Task<IReadOnlyCollection<Guid>> OwnPartnerIdsAsync(CancellationToken ct = default)
    {
        var fallback = services.GetServices<IPartnerOwnershipScope>().FirstOrDefault(s => s is not SalesOwnershipScope);
        var created = fallback is null ? [] : (await fallback.OwnPartnerIdsAsync(ct)).ToList();
        if (user.UserId is not { } me || !await features.IsEnabledAsync(ModuleKeys.Sales, ct))
        {
            return created;
        }

        var reps = await db.Reps.AsNoTracking().Where(r => r.UserId == me).Select(r => r.Id).ToListAsync(ct);
        var mine = reps.Count == 0
            ? []
            : await db.CustomerProfiles.AsNoTracking().Where(p => p.SalesRepId != null && reps.Contains(p.SalesRepId.Value)).Select(p => p.PartnerId).ToListAsync(ct);
        var givenAway = created.Count == 0
            ? []
            : await db.CustomerProfiles.AsNoTracking().Where(p => created.Contains(p.PartnerId) && p.SalesRepId != null && !reps.Contains(p.SalesRepId.Value))
                .Select(p => p.PartnerId).ToListAsync(ct);
        return mine.Union(created.Except(givenAway)).ToHashSet();
    }
}

public sealed record CollectionInvoice(Guid InvoiceId, decimal? Amount = null);

/// <summary>
/// A collection (SPEC §7 step 5 "نقدي، تحويل، شيك، أو بطاقة"): one P7 receipt voucher of a customer, allocated to invoices (their oldest open
/// items first), applied oldest-first to whatever is open, or kept as an advance. Cash, transfer, cheque (into the safe) or card (recorded).
/// </summary>
public sealed record CollectBody(Guid CustomerId, DateOnly Date, Guid TreasuryAccountId, IReadOnlyList<CollectionInvoice>? Invoices = null, decimal? Amount = null,
    bool OldestFirst = false, bool Advance = false, PaymentMethod? Method = null, IReadOnlyList<ChequeDetails>? Cheques = null, string? CurrencyCode = null,
    string? Reference = null, string? Description = null);

public sealed class CollectionService(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    IPartnerLedger ledger,
    ITreasuryVouchers vouchers,
    IDocumentLinks links,
    TenantDatabase database)
{
    public async Task<VoucherInfo> CollectAsync(CollectBody r, CancellationToken ct)
    {
        var customer = await lookups.CustomerAsync(r.CustomerId, ct);
        await access.EnsureCustomerAsync(customer.Id, ct);
        var allocations = new List<SettlementAllocation>();
        var invoices = new List<SalesInvoice>();
        if (r.Invoices is { Count: > 0 })
        {
            var ids = r.Invoices.Select(i => i.InvoiceId).Distinct().ToList();
            invoices = await (await access.FilterAsync(db.Invoices.AsNoTracking(), d => d.CustomerId, ct)).Where(i => ids.Contains(i.Id)).ToListAsync(ct);
            if (invoices.Count != ids.Count)
            {
                throw ApiException.NotFound();
            }

            if (invoices.Any(i => i.Status != DocumentStatus.Posted || i.ReversalOfId is not null || i.CustomerId != customer.Id))
            {
                throw ApiException.Conflict(SalesErrorCodes.SourceNotReleased);
            }

            if (invoices.Select(i => i.CurrencyCode).Distinct().Count() > 1)
            {
                throw ApiException.BadRequest(SalesErrorCodes.CurrencyMismatch);
            }

            foreach (var asked in r.Invoices)
            {
                var invoice = invoices.First(i => i.Id == asked.InvoiceId);
                var open = (await ledger.ItemsForSourceAsync(invoice.TypeKey, invoice.Id, ct))
                    .Where(i => i.IsOpen && i.Remaining > 0 && i.ReversalOfEntryId == null).OrderBy(i => i.DueDate).ThenBy(i => i.Sequence).ToList();
                var left = asked.Amount ?? open.Sum(i => i.Remaining);
                if (left <= 0 || left > open.Sum(i => i.Remaining))
                {
                    throw ApiException.Conflict(SalesErrorCodes.NothingToCollect, details: new { invoice = invoice.Number, open = open.Sum(i => i.Remaining) });
                }

                foreach (var item in open)
                {
                    var take = Math.Min(left, item.Remaining);
                    if (take > 0)
                    {
                        allocations.Add(new SettlementAllocation(item.Id, take));
                        left -= take;
                    }
                }
            }
        }
        else if (!r.OldestFirst && !r.Advance)
        {
            throw ApiException.Validation("invoices", "REQUIRED");
        }

        var amount = allocations.Count > 0 ? allocations.Sum(a => a.Amount) : r.Amount ?? throw ApiException.Validation("amount", "REQUIRED");
        if (amount <= 0)
        {
            throw ApiException.Validation("amount", "MUST_BE_POSITIVE");
        }

        var first = invoices.FirstOrDefault();
        return await database.InTransactionAsync(async () =>
        {
            var voucher = await vouchers.CreateAsync(new VoucherDraftRequest
            {
                TypeKey = TreasuryDocumentTypes.Receipt, TreasuryAccountId = r.TreasuryAccountId, Method = r.Method, Date = r.Date, BranchId = first?.BranchId,
                CurrencyCode = first?.CurrencyCode ?? r.CurrencyCode, Cheques = r.Cheques, Reference = r.Reference,
                Description = r.Description ?? (invoices.Count > 0 ? string.Join(", ", invoices.Select(i => i.Number)) : null), PartyName = customer.NameAr,
                SourceType = first?.TypeKey, SourceId = first?.Id, SourceNumber = first?.Number,
                Lines =
                [
                    new VoucherLineDraft
                    {
                        Kind = VoucherLineKind.Partner, Amount = amount, PartnerId = customer.Id, Role = PartnerRole.Customer, IsAdvance = r.Advance && allocations.Count == 0,
                        Allocations = allocations.Count > 0 ? allocations : null, AutoApply = r.OldestFirst && allocations.Count == 0,
                    },
                ],
            }, post: true, ct);
            foreach (var invoice in invoices.Skip(1))
            {
                links.Link(invoice.TypeKey, invoice.Id, voucher.TypeKey, voucher.Id, DocumentLinkKind.Related);
            }

            await links.SaveChangesAsync(ct);
            return voucher;
        }, ct: ct);
    }
}
