using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

public sealed record StockReportQuery(Guid CompanyId, Guid? WarehouseId = null, Guid? ItemId = null, Guid? GroupId = null, Guid? CategoryId = null, DateOnly? AsOf = null,
    bool ByLocation = true, bool ByBatch = true, bool IncludeZero = false);

public sealed record StockReportRow(
    Guid WarehouseId,
    string WarehouseCode,
    string WarehouseName,
    Guid? LocationId,
    string? LocationCode,
    LocationKind? LocationKind,
    Guid ItemId,
    string ItemCode,
    string ItemNameAr,
    string ItemNameEn,
    string UnitCode,
    Guid? BatchId,
    string? BatchNumber,
    DateOnly? ExpiryDate,
    decimal Quantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? UnitCost,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? Value);

/// <summary>Stock by warehouse, location and batch (SPEC §5.7): now (the balances) or as of a past date (the ledger).</summary>
public sealed record StockReport(Guid CompanyId, DateOnly? AsOf, IReadOnlyList<StockReportRow> Rows, decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalValue);

public sealed record ItemCardLine(
    long EntryNumber,
    DateOnly Date,
    StockMovementKind Kind,
    string SourceType,
    string? SourceNumber,
    string WarehouseCode,
    string LocationCode,
    string? BatchNumber,
    string? SerialNumber,
    decimal QuantityIn,
    decimal QuantityOut,
    decimal Balance,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? Cost,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? BalanceValue);

/// <summary>The item card: every movement of an item in a period with the running quantity and value.</summary>
public sealed record ItemCard(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, string UnitCode, Guid CompanyId, Guid? WarehouseId, DateOnly From, DateOnly To,
    decimal OpeningQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? OpeningValue, IReadOnlyList<ItemCardLine> Lines, decimal ClosingQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? ClosingValue);

public enum ValuationGrouping
{
    Item,
    Warehouse,
    Group,
}

public sealed record ValuationRow(string Key, string Code, string NameAr, string NameEn, decimal Quantity, decimal Value, decimal UnitCost);

/// <summary>An inventory account: the valuation's value entries posted there against the account's ledger balance (the P9 exit criterion).</summary>
public sealed record ValuationReconciliationRow(Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, decimal Valuation, decimal Ledger, decimal Difference);

public sealed record ValuationReconciliation(IReadOnlyList<ValuationReconciliationRow> Accounts, decimal Valuation, decimal Ledger, decimal Difference, bool IsReconciled);

/// <summary>The inventory valuation as of a date (SPEC §5.7), per item, warehouse or item group, and its reconciliation with the inventory accounts.</summary>
public sealed record ValuationReport(Guid CompanyId, DateOnly AsOf, string BaseCurrency, ValuationGrouping GroupBy, IReadOnlyList<ValuationRow> Rows, decimal TotalQuantity,
    decimal TotalValue, ValuationReconciliation? Reconciliation);

public sealed record ExpiringBatchRow(Guid BatchId, Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, string BatchNumber, DateOnly? ExpiryDate, int DaysLeft,
    bool IsExpired, Guid WarehouseId, string WarehouseCode, decimal Quantity);

public sealed record ExpiringBatchesReport(Guid CompanyId, DateOnly AsOf, int Days, IReadOnlyList<ExpiringBatchRow> Rows);

/// <summary>The inventory reports (SPEC §5.7, PHASES P9), in the user's warehouses; costs only with <c>sensitive.viewCost</c>.</summary>
public sealed class InventoryReports(
    InventoryDbContext db,
    InventoryAccess access,
    IGeneralLedger ledger,
    IPostingSetup setup,
    IExchangeRates rates,
    IOrganizationDirectory organization,
    TimeProvider time)
{
    public async Task<CompanyInfo> CompanyAsync(Guid companyId, CancellationToken ct) =>
        await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);

    public async Task<DateOnly> TodayAsync(Guid companyId, CancellationToken ct) => InventoryText.Today(time, (await CompanyAsync(companyId, ct)).TimeZone);

    public async Task<StockReport> StockAsync(StockReportQuery q, CancellationToken ct)
    {
        var company = await CompanyAsync(q.CompanyId, ct);
        var warehouses = await (await access.WarehousesAsync(db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]), ct))
            .Where(w => w.CompanyId == company.Id && (q.WarehouseId == null || w.Id == q.WarehouseId)).ToDictionaryAsync(w => w.Id, ct);
        var ids = warehouses.Keys.ToList();
        var items = db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete])
            .Where(i => (q.ItemId == null || i.Id == q.ItemId) && (q.GroupId == null || i.GroupId == q.GroupId) && (q.CategoryId == null || i.CategoryId == q.CategoryId));
        List<(Guid WarehouseId, Guid LocationId, Guid ItemId, Guid? BatchId, decimal Quantity)> detail;
        if (q.AsOf is { } asOf)
        {
            var sums = await (from e in db.StockEntries.AsNoTracking()
                              join i in items on e.ItemId equals i.Id
                              where ids.Contains(e.WarehouseId) && e.PostingDate <= asOf
                              group e by new { e.WarehouseId, e.LocationId, e.ItemId, e.BatchId }
                              into g
                              select new { g.Key.WarehouseId, g.Key.LocationId, g.Key.ItemId, g.Key.BatchId, Quantity = g.Sum(e => e.Quantity) }).ToListAsync(ct);
            detail = sums.Select(s => (s.WarehouseId, s.LocationId, s.ItemId, s.BatchId, s.Quantity)).ToList();
        }
        else
        {
            var sums = await (from b in db.Balances.AsNoTracking()
                              join i in items on b.ItemId equals i.Id
                              where ids.Contains(b.WarehouseId)
                              select new { b.WarehouseId, b.LocationId, b.ItemId, b.BatchId, b.Quantity }).ToListAsync(ct);
            detail = sums.Select(s => (s.WarehouseId, s.LocationId, s.ItemId, s.BatchId, s.Quantity)).ToList();
        }

        // By location and batch, or summed up to the warehouse and item.
        var rows = detail.GroupBy(d => (d.WarehouseId, LocationId: q.ByLocation ? d.LocationId : (Guid?)null, d.ItemId, BatchId: q.ByBatch ? d.BatchId : null))
            .Select(g => (g.Key.WarehouseId, g.Key.LocationId, g.Key.ItemId, g.Key.BatchId, Quantity: g.Sum(d => d.Quantity)))
            .Where(r => q.IncludeZero || r.Quantity != 0).ToList();
        var itemIds = rows.Select(r => r.ItemId).Distinct().ToList();
        var itemInfo = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var unitCodes = await db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).ToDictionaryAsync(u => u.Id, u => u.Code, ct);
        var locationIds = rows.Where(r => r.LocationId is not null).Select(r => r.LocationId!.Value).Distinct().ToList();
        var locations = await db.Locations.AsNoTracking().Where(l => locationIds.Contains(l.Id)).ToDictionaryAsync(l => l.Id, ct);
        var batchIds = rows.Where(r => r.BatchId is not null).Select(r => r.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, ct);
        var costs = await UnitCostsAsync(company.Id, itemIds, q.AsOf, ct);
        var seesCost = await access.SeesCostAsync(ct);
        var decimals = await rates.DecimalsAsync(company.BaseCurrency, ct);
        var result = rows.Select(r =>
        {
            var w = warehouses[r.WarehouseId];
            var i = itemInfo[r.ItemId];
            var l = r.LocationId is { } lid ? locations.GetValueOrDefault(lid) : null;
            var b = r.BatchId is { } bid ? batches.GetValueOrDefault(bid) : null;
            var unitCost = costs.GetValueOrDefault(r.ItemId);
            return new StockReportRow(w.Id, w.Code, w.NameAr, l?.Id, l?.Code, l?.Kind, i.Id, i.Code, i.NameAr, i.NameEn, unitCodes.GetValueOrDefault(i.BaseUnitId) ?? "", b?.Id, b?.Number,
                b?.ExpiryDate, r.Quantity, seesCost ? unitCost : null, seesCost ? Math.Round(unitCost * r.Quantity, decimals, MidpointRounding.AwayFromZero) : null);
        }).OrderBy(r => r.WarehouseCode).ThenBy(r => r.ItemCode).ThenBy(r => r.LocationCode).ThenBy(r => r.ExpiryDate).ToList();
        return new StockReport(company.Id, q.AsOf, result, result.Sum(r => r.Quantity), seesCost ? result.Sum(r => r.Value ?? 0) : null);
    }

    public async Task<ItemCard> ItemCardAsync(Guid itemId, Guid companyId, Guid? warehouseId, DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        var company = await CompanyAsync(companyId, ct);
        var item = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(i => i.Id == itemId, ct)
                   ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        if (warehouseId is { } w)
        {
            await access.RequireVisibleAsync(w, ct);
        }

        var visible = await access.VisibleIdsAsync(ct);
        var end = to ?? InventoryText.Today(time, company.TimeZone);
        var start = from ?? new DateOnly(end.Year, 1, 1);
        if (start > end)
        {
            throw ApiException.Validation("from", "AFTER_TO");
        }

        var entries = db.StockEntries.AsNoTracking().Where(e => e.ItemId == item.Id && e.CompanyId == company.Id && visible.Contains(e.WarehouseId)
                                                                && (warehouseId == null || e.WarehouseId == warehouseId));
        var openingQuantity = await entries.Where(e => e.PostingDate < start).SumAsync(e => (decimal?)e.Quantity, ct) ?? 0;
        var openingValue = await (from v in db.ValueEntries.AsNoTracking()
                                  join e in entries on v.StockEntryId equals e.Id
                                  where e.PostingDate < start
                                  select (decimal?)v.CostAmount).SumAsync(ct) ?? 0;
        var list = await entries.Where(e => e.PostingDate >= start && e.PostingDate <= end).OrderBy(e => e.PostingDate).ThenBy(e => e.EntryNumber).Take(50_000).ToListAsync(ct);
        var ids = list.Select(e => e.Id).ToList();
        var costs = await db.ValueEntries.AsNoTracking().Where(v => ids.Contains(v.StockEntryId)).GroupBy(v => v.StockEntryId)
            .Select(g => new { g.Key, Total = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Total, ct);
        var warehouseIds = list.Select(e => e.WarehouseId).Distinct().ToList();
        var warehouses = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(x => warehouseIds.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Code, ct);
        var locationIds = list.Select(e => e.LocationId).Distinct().ToList();
        var locations = await db.Locations.AsNoTracking().Where(x => locationIds.Contains(x.Id)).ToDictionaryAsync(x => x.Id, x => x.Code, ct);
        var batchIds = list.Where(e => e.BatchId is not null).Select(e => e.BatchId!.Value).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, b => b.Number, ct);
        var serialIds = list.Where(e => e.SerialId is not null).Select(e => e.SerialId!.Value).Distinct().ToList();
        var serials = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        var seesCost = await access.SeesCostAsync(ct);
        var balance = openingQuantity;
        var value = openingValue;
        var lines = new List<ItemCardLine>(list.Count);
        foreach (var e in list)
        {
            balance += e.Quantity;
            var cost = costs.GetValueOrDefault(e.Id);
            value += cost;
            lines.Add(new ItemCardLine(e.EntryNumber, e.PostingDate, e.Kind, e.SourceType, e.SourceNumber, warehouses.GetValueOrDefault(e.WarehouseId) ?? "",
                locations.GetValueOrDefault(e.LocationId) ?? "", e.BatchId is { } b ? batches.GetValueOrDefault(b) : null, e.SerialId is { } s ? serials.GetValueOrDefault(s) : null,
                e.Quantity > 0 ? e.Quantity : 0, e.Quantity < 0 ? -e.Quantity : 0, balance, seesCost ? cost : null, seesCost ? value : null));
        }

        var unit = await db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(u => u.Id == item.BaseUnitId).Select(u => u.Code).FirstOrDefaultAsync(ct) ?? "";
        return new ItemCard(item.Id, item.Code, item.NameAr, item.NameEn, unit, company.Id, warehouseId, start, end, openingQuantity, seesCost ? openingValue : null, lines, balance,
            seesCost ? value : null);
    }

    /// <summary>
    /// The valuation as of a date: quantities from the stock entries and values from the value entries posted up to it (the same amounts and
    /// dates as the general ledger). With every branch in scope it reconciles each inventory account with its ledger balance.
    /// </summary>
    public async Task<ValuationReport> ValuationAsync(Guid companyId, DateOnly? asOf, ValuationGrouping groupBy, Guid? warehouseId, CancellationToken ct)
    {
        var company = await CompanyAsync(companyId, ct);
        var date = asOf ?? InventoryText.Today(time, company.TimeZone);
        var scope = await access.ScopeAsync(ct);
        var visible = (await (await access.WarehousesAsync(db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]), ct))
            .Where(w => w.CompanyId == company.Id).Select(w => w.Id).ToListAsync(ct)).ToHashSet();
        if (warehouseId is { } wid && !visible.Contains(wid))
        {
            throw ApiException.NotFound(InventoryErrorCodes.WarehouseNotFound);
        }

        var whole = scope.AllBranches && warehouseId is null;
        var ids = warehouseId is { } only ? [only] : visible.ToList();
        var quantities = await db.StockEntries.AsNoTracking().Where(e => e.CompanyId == company.Id && e.PostingDate <= date && (whole || ids.Contains(e.WarehouseId)))
            .GroupBy(e => new { e.ItemId, e.WarehouseId }).Select(g => new { g.Key.ItemId, g.Key.WarehouseId, Quantity = g.Sum(e => e.Quantity) }).ToListAsync(ct);
        var values = await db.ValueEntries.AsNoTracking().Where(v => v.CompanyId == company.Id && v.PostingDate <= date && (whole || ids.Contains(v.WarehouseId)))
            .GroupBy(v => new { v.ItemId, v.WarehouseId, v.InventoryAccountId }).Select(g => new { g.Key.ItemId, g.Key.WarehouseId, g.Key.InventoryAccountId, Value = g.Sum(v => v.CostAmount) })
            .ToListAsync(ct);
        var itemIds = quantities.Select(q => q.ItemId).Concat(values.Select(v => v.ItemId)).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var decimals = await rates.DecimalsAsync(company.BaseCurrency, ct);
        IEnumerable<ValuationRow> rows;
        switch (groupBy)
        {
            case ValuationGrouping.Warehouse:
            {
                var warehouseIds = quantities.Select(q => q.WarehouseId).Concat(values.Select(v => v.WarehouseId)).Distinct().ToList();
                var warehouses = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, ct);
                rows = warehouseIds.Select(id => Row(id.ToString(), warehouses[id].Code, warehouses[id].NameAr, warehouses[id].NameEn,
                    quantities.Where(q => q.WarehouseId == id).Sum(q => q.Quantity), values.Where(v => v.WarehouseId == id).Sum(v => v.Value), decimals));
                break;
            }

            case ValuationGrouping.Group:
            {
                var groups = await db.Groups.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).ToDictionaryAsync(g => g.Id, ct);
                rows = items.Values.GroupBy(i => i.GroupId).Select(g =>
                {
                    var members = g.Select(i => i.Id).ToHashSet();
                    var group = g.Key is { } k ? groups.GetValueOrDefault(k) : null;
                    return Row(g.Key?.ToString() ?? "", group?.Code ?? "", group?.NameAr ?? "بدون مجموعة", group?.NameEn ?? "No group",
                        quantities.Where(q => members.Contains(q.ItemId)).Sum(q => q.Quantity), values.Where(v => members.Contains(v.ItemId)).Sum(v => v.Value), decimals);
                });
                break;
            }

            default:
                rows = items.Values.Select(i => Row(i.Id.ToString(), i.Code, i.NameAr, i.NameEn, quantities.Where(q => q.ItemId == i.Id).Sum(q => q.Quantity),
                    values.Where(v => v.ItemId == i.Id).Sum(v => v.Value), decimals));
                break;
        }

        var list = rows.Where(r => r.Quantity != 0 || r.Value != 0).OrderBy(r => r.Code).ToList();
        ValuationReconciliation? reconciliation = null;
        if (whole)
        {
            reconciliation = await ReconcileAsync(company.Id, date, values.GroupBy(v => v.InventoryAccountId).ToDictionary(g => g.Key, g => g.Sum(v => v.Value)), ct);
        }

        return new ValuationReport(company.Id, date, company.BaseCurrency, groupBy, list, list.Sum(r => r.Quantity), list.Sum(r => r.Value), reconciliation);
    }

    public async Task<ExpiringBatchesReport> ExpiringAsync(Guid companyId, int? days, DateOnly? asOf, CancellationToken ct)
    {
        var company = await CompanyAsync(companyId, ct);
        var today = asOf ?? InventoryText.Today(time, company.TimeZone);
        var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == company.Id, ct) ?? new InventorySettings();
        var horizon = days ?? settings.ExpiryAlertDays;
        var visible = await access.VisibleIdsAsync(ct);
        var rows = await (from b in db.Balances.AsNoTracking()
                          join batch in db.Batches.AsNoTracking() on b.BatchId equals batch.Id
                          join w in db.Warehouses.AsNoTracking() on b.WarehouseId equals w.Id
                          join i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on b.ItemId equals i.Id
                          where b.CompanyId == company.Id && visible.Contains(b.WarehouseId) && b.Quantity > 0 && batch.ExpiryDate != null
                          group b by new { BatchId = batch.Id, batch.Number, batch.ExpiryDate, i.Id, i.Code, i.NameAr, i.NameEn, i.ExpiryAlertDays, WarehouseId = w.Id, WarehouseCode = w.Code }
                          into g
                          select new { g.Key, Quantity = g.Sum(x => x.Quantity) }).ToListAsync(ct);
        var result = rows.Select(r => new { r.Key, r.Quantity, Days = r.Key.ExpiryDate!.Value.DayNumber - today.DayNumber })
            .Where(r => r.Days <= (days ?? r.Key.ExpiryAlertDays ?? horizon))
            .Select(r => new ExpiringBatchRow(r.Key.BatchId, r.Key.Id, r.Key.Code, r.Key.NameAr, r.Key.NameEn, r.Key.Number, r.Key.ExpiryDate, r.Days, r.Days < 0, r.Key.WarehouseId,
                r.Key.WarehouseCode, r.Quantity))
            .OrderBy(r => r.ExpiryDate).ThenBy(r => r.ItemCode).ToList();
        return new ExpiringBatchesReport(company.Id, today, horizon, result);
    }

    /// <summary>
    /// The exit criterion: per inventory account (the company default, every item group's rule and every account a value entry posted to),
    /// the valuation's value against the ledger balance at the date. A manual or foreign posting on an inventory account shows as a difference.
    /// </summary>
    private async Task<ValuationReconciliation> ReconcileAsync(Guid companyId, DateOnly date, IReadOnlyDictionary<Guid, decimal> valuation,
        CancellationToken ct)
    {
        var accounts = valuation.Keys.ToHashSet();
        if (await setup.TryResolveAsync(companyId, PostingPurposes.Inventory, ct: ct) is { } fallback)
        {
            accounts.Add(fallback);
        }

        foreach (var groupId in await db.Groups.AsNoTracking().Select(g => g.Id).ToListAsync(ct))
        {
            if (await setup.TryResolveAsync(companyId, PostingPurposes.Inventory, groupId, ct: ct) is { } account)
            {
                accounts.Add(account);
            }
        }

        var rows = new List<ValuationReconciliationRow>();
        foreach (var accountId in accounts)
        {
            var info = await ledger.FindAccountAsync(accountId, ct);
            var balance = (await ledger.BalanceAsync(companyId, accountId, date, ct: ct)).BalanceBase;
            var value = valuation.GetValueOrDefault(accountId);
            rows.Add(new ValuationReconciliationRow(accountId, info?.Code ?? "", info?.NameAr ?? "", info?.NameEn ?? "", value, balance, value - balance));
        }

        rows = rows.OrderBy(r => r.AccountCode).ToList();
        var total = rows.Sum(r => r.Valuation);
        var gl = rows.Sum(r => r.Ledger);
        return new ValuationReconciliation(rows, total, gl, total - gl, rows.All(r => r.Difference == 0));
    }

    private async Task<Dictionary<Guid, decimal>> UnitCostsAsync(Guid companyId, IReadOnlyList<Guid> itemIds, DateOnly? asOf, CancellationToken ct)
    {
        var entries = db.StockEntries.AsNoTracking().Where(e => e.CompanyId == companyId && itemIds.Contains(e.ItemId));
        var values = db.ValueEntries.AsNoTracking().Where(v => v.CompanyId == companyId && itemIds.Contains(v.ItemId));
        if (asOf is { } date)
        {
            entries = entries.Where(e => e.PostingDate <= date);
            values = values.Where(v => v.PostingDate <= date);
        }

        var quantities = await entries.GroupBy(e => e.ItemId).Select(g => new { g.Key, Quantity = g.Sum(e => e.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        var totals = await values.GroupBy(v => v.ItemId).Select(g => new { g.Key, Value = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Value, ct);
        return itemIds.ToDictionary(id => id, id => quantities.GetValueOrDefault(id) is var q && q > 0
            ? Math.Round(totals.GetValueOrDefault(id) / q, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero)
            : 0m);
    }

    private static ValuationRow Row(string key, string code, string ar, string en, decimal quantity, decimal value, int decimals) =>
        new(key, code, ar, en, quantity, value, quantity > 0 ? Math.Round(value / quantity, CostEngine.UnitCostDecimals, MidpointRounding.AwayFromZero) : 0);
}

/// <summary>The inventory reports as export tables (Excel and PDF through <see cref="ITableExporter"/>). Costs only when the user may see them.</summary>
internal static class InventoryReportTables
{
    private static string T(bool arabic, string ar, string en) => arabic ? ar : en;

    public static ExportTable Stock(StockReport r, bool arabic, bool costs) => new("inv.stock", r.AsOf is null ? "رصيد المخزون الحالي" : "رصيد المخزون في تاريخ",
        r.AsOf is null ? "Stock on hand" : "Stock as of a date",
        [
            new("warehouse", "المخزن", "Warehouse"),
            new("location", "الموقع", "Location"),
            new("item", "الصنف", "Item"),
            new("batch", "التشغيلة", "Batch"),
            new("expiry", "الصلاحية", "Expiry", ListFieldType.Date),
            new("quantity", "الكمية", "Quantity", ListFieldType.Number),
            new("unit", "الوحدة", "Unit"),
            .. costs ? new ExportColumn[] { new("unitCost", "تكلفة الوحدة", "Unit cost", ListFieldType.Money), new("value", "القيمة", "Value", ListFieldType.Money) } : [],
        ],
        [
            .. r.Rows.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["warehouse"] = x.WarehouseCode, ["location"] = x.LocationCode, ["item"] = $"{x.ItemCode} · {(arabic ? x.ItemNameAr : x.ItemNameEn)}", ["batch"] = x.BatchNumber,
                ["expiry"] = x.ExpiryDate, ["quantity"] = x.Quantity, ["unit"] = x.UnitCode, ["unitCost"] = costs ? x.UnitCost : null, ["value"] = costs ? x.Value : null,
            }),
            new Dictionary<string, object?> { ["item"] = T(arabic, "الإجمالي", "Total"), ["quantity"] = r.TotalQuantity, ["value"] = costs ? r.TotalValue : null },
        ],
        r.AsOf is { } d ? d.ToString("yyyy-MM-dd") : null, r.AsOf is { } e ? e.ToString("yyyy-MM-dd") : null);

    public static ExportTable Card(ItemCard c, bool arabic, bool costs) => new("inv.itemCard", "كارت الصنف", "Item card",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date),
            new("document", "المستند", "Document"),
            new("warehouse", "المخزن", "Warehouse"),
            new("batch", "التشغيلة / المسلسل", "Batch / serial"),
            new("in", "وارد", "In", ListFieldType.Number),
            new("out", "منصرف", "Out", ListFieldType.Number),
            new("balance", "الرصيد", "Balance", ListFieldType.Number),
            .. costs ? new ExportColumn[] { new("cost", "التكلفة", "Cost", ListFieldType.Money), new("value", "القيمة", "Value", ListFieldType.Money) } : [],
        ],
        [
            new Dictionary<string, object?> { ["document"] = T(arabic, "رصيد أول المدة", "Opening balance"), ["balance"] = c.OpeningQuantity, ["value"] = costs ? c.OpeningValue : null },
            .. c.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["date"] = l.Date, ["document"] = l.SourceNumber, ["warehouse"] = $"{l.WarehouseCode} / {l.LocationCode}", ["batch"] = l.SerialNumber ?? l.BatchNumber,
                ["in"] = l.QuantityIn, ["out"] = l.QuantityOut, ["balance"] = l.Balance, ["cost"] = costs ? l.Cost : null, ["value"] = costs ? l.BalanceValue : null,
            }),
        ],
        $"{c.ItemCode} · {c.ItemNameAr} · {c.From:yyyy-MM-dd} → {c.To:yyyy-MM-dd}", $"{c.ItemCode} · {c.ItemNameEn} · {c.From:yyyy-MM-dd} → {c.To:yyyy-MM-dd}");

    public static ExportTable Valuation(ValuationReport r, bool arabic) => new("inv.valuation", "تقييم المخزون", "Inventory valuation",
        [
            new("code", "الكود", "Code"),
            new("name", "الاسم", "Name"),
            new("quantity", "الكمية", "Quantity", ListFieldType.Number),
            new("unitCost", "متوسط التكلفة", "Unit cost", ListFieldType.Money),
            new("value", "القيمة", "Value", ListFieldType.Money),
        ],
        [
            .. r.Rows.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["code"] = x.Code, ["name"] = arabic ? x.NameAr : x.NameEn, ["quantity"] = x.Quantity, ["unitCost"] = x.UnitCost, ["value"] = x.Value,
            }),
            new Dictionary<string, object?> { ["name"] = T(arabic, "الإجمالي", "Total"), ["quantity"] = r.TotalQuantity, ["value"] = r.TotalValue },
            .. (r.Reconciliation?.Accounts ?? []).Select(a => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["code"] = a.AccountCode, ["name"] = T(arabic, $"الحساب {a.AccountNameAr}: الدفتر {a.Ledger:0.00} الفرق {a.Difference:0.00}",
                    $"Account {a.AccountNameEn}: ledger {a.Ledger:0.00} difference {a.Difference:0.00}"), ["value"] = a.Valuation,
            }),
        ],
        $"{r.AsOf:yyyy-MM-dd} · {r.BaseCurrency}", $"{r.AsOf:yyyy-MM-dd} · {r.BaseCurrency}");

    public static ExportTable Expiring(ExpiringBatchesReport r, bool arabic) => new("inv.expiring", "تشغيلات قربت تنتهي", "Batches close to expiry",
        [
            new("item", "الصنف", "Item"),
            new("batch", "التشغيلة", "Batch"),
            new("expiry", "تاريخ الانتهاء", "Expiry", ListFieldType.Date),
            new("days", "الأيام المتبقية", "Days left", ListFieldType.Number),
            new("warehouse", "المخزن", "Warehouse"),
            new("quantity", "الكمية", "Quantity", ListFieldType.Number),
        ],
        r.Rows.Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["item"] = $"{x.ItemCode} · {(arabic ? x.ItemNameAr : x.ItemNameEn)}", ["batch"] = x.BatchNumber, ["expiry"] = x.ExpiryDate, ["days"] = x.DaysLeft,
            ["warehouse"] = x.WarehouseCode, ["quantity"] = x.Quantity,
        }).ToList(),
        $"{r.AsOf:yyyy-MM-dd} · {r.Days}", $"{r.AsOf:yyyy-MM-dd} · {r.Days}");
}
