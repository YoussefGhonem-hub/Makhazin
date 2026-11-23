using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>
/// The batch-expiry alert (SPEC §4.5, §5.1), daily over every tenant (Hangfire): batches with stock that expire within the item's alert
/// days (or the company's), and batches that expired. Each batch alerts once per threshold (soon, then expired); the notification goes per
/// warehouse to the users who may see stock and that warehouse's branch.
/// </summary>
public sealed class ExpiryAlertJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<ExpiryAlertJob> logger)
{
    public const string Alert = "inv.batchExpiry";

    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, null, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "Batch-expiry alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <param name="today">The run date for every company; null means each company's own today.</param>
    /// <returns>How many batches were alerted.</returns>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateOnly? today, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<ExpiryAlerts>().RunAsync(today, ct);
    }
}

internal sealed class ExpiryAlerts(
    InventoryDbContext db,
    IFeatureChecker features,
    IOrganizationDirectory organization,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TimeProvider time)
{
    public async Task<int> RunAsync(DateOnly? today, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(ModuleKeys.Inventory, ct))
        {
            return 0;
        }

        var recipients = await users.UsersWithPermissionAsync(Permissions.Key(InventoryModule.Stock, PermissionAction.View), ct);
        var branchAccess = new Dictionary<(Guid User, Guid Branch), bool>();
        var alerted = new HashSet<Guid>();
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            var date = today ?? InventoryText.Today(time, company.TimeZone);
            var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == company.Id, ct) ?? new InventorySettings();
            var stock = await (from b in db.Balances.AsNoTracking()
                               join batch in db.Batches.AsNoTracking() on b.BatchId equals batch.Id
                               join i in db.Items.AsNoTracking() on b.ItemId equals i.Id
                               where b.CompanyId == company.Id && b.Quantity > 0 && batch.ExpiryDate != null && batch.AlertLevel != ExpiryAlertLevel.Expired
                               group b by new { BatchId = batch.Id, batch.Number, batch.ExpiryDate, batch.AlertLevel, ItemCode = i.Code, i.NameAr, i.ExpiryAlertDays, b.WarehouseId }
                               into g
                               select new { g.Key, Quantity = g.Sum(x => x.Quantity) }).ToListAsync(ct);
            var due = stock.Select(s => new
                {
                    s.Key, s.Quantity, Days = s.Key.ExpiryDate!.Value.DayNumber - date.DayNumber,
                    Level = s.Key.ExpiryDate!.Value < date ? ExpiryAlertLevel.Expired : ExpiryAlertLevel.Soon,
                })
                .Where(s => s.Days <= (s.Key.ExpiryAlertDays ?? settings.ExpiryAlertDays) && s.Level > s.Key.AlertLevel)
                .ToList();
            if (due.Count == 0)
            {
                continue;
            }

            var warehouseIds = due.Select(d => d.Key.WarehouseId).Distinct().ToList();
            var warehouses = await db.Warehouses.AsNoTracking().Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, ct);
            foreach (var group in due.Where(d => warehouses.ContainsKey(d.Key.WarehouseId)).GroupBy(d => (d.Key.WarehouseId, d.Level)))
            {
                var warehouse = warehouses[group.Key.WarehouseId];
                var to = new List<Guid>();
                foreach (var user in recipients)
                {
                    if (!branchAccess.TryGetValue((user, warehouse.BranchId), out var can))
                    {
                        can = await users.CanAccessBranchAsync(user, warehouse.BranchId, ct);
                        branchAccess[(user, warehouse.BranchId)] = can;
                    }

                    if (can)
                    {
                        to.Add(user);
                    }
                }

                var items = group.OrderBy(d => d.Key.ExpiryDate).ToList();
                await notifications.SendAsync(new NotificationRequest(to, ExpiryAlertJob.Alert, new Dictionary<string, string>
                {
                    ["level"] = group.Key.Level == ExpiryAlertLevel.Expired ? "expired" : "soon",
                    ["warehouse"] = warehouse.Code,
                    ["count"] = items.Count.ToString(CultureInfo.InvariantCulture),
                    ["firstExpiry"] = items[0].Key.ExpiryDate!.Value.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                    ["batches"] = string.Join(", ", items.Take(10).Select(i => $"{i.Key.ItemCode} {i.Key.Number}")),
                }, $"/inventory/reports/expiring?warehouseId={warehouse.Id}", "inv.batch", items.Count == 1 ? items[0].Key.BatchId.ToString() : null), ct);
            }

            foreach (var byBatch in due.GroupBy(d => d.Key.BatchId))
            {
                var level = byBatch.Max(d => d.Level);
                if (alerted.Add(byBatch.Key) && await db.Batches.FirstOrDefaultAsync(b => b.Id == byBatch.Key, ct) is { } batch && batch.AlertLevel < level)
                {
                    batch.AlertLevel = level;
                    batch.AlertedOn = date;
                }
            }

            await db.SaveChangesAsync(ct);
        }

        return alerted.Count;
    }
}

/// <summary>
/// The starting inventory of a tenant (and, idempotently, of every tenant at start-up): the units of measure (the codes the Tax module maps
/// to the authorities' unit codes), the settings of every company, a main warehouse on each company's first branch, and the usual
/// supermarket scale-label format. It runs after the general ledger's and the tax module's seeders.
/// </summary>
internal sealed class InventorySeeder : ITenantSeeder
{
    public int Order => 90;

    /// <summary>Code, names, decimals, base units per kilogram for weights.</summary>
    private static readonly (string Code, string Ar, string En, int Decimals, decimal? PerKg)[] Units =
    [
        ("PCS", "قطعة", "Piece", 0, null),
        ("KG", "كيلوجرام", "Kilogram", 3, 1m),
        ("G", "جرام", "Gram", 0, 1000m),
        ("TON", "طن", "Tonne", 3, 0.001m),
        ("L", "لتر", "Litre", 3, null),
        ("ML", "ملليلتر", "Millilitre", 0, null),
        ("M", "متر", "Metre", 2, null),
        ("CM", "سنتيمتر", "Centimetre", 0, null),
        ("M2", "متر مربع", "Square metre", 2, null),
        ("M3", "متر مكعب", "Cubic metre", 3, null),
        ("BOX", "علبة", "Box", 0, null),
        ("CTN", "كرتونة", "Carton", 0, null),
        ("PACK", "عبوة", "Pack", 0, null),
        ("BAG", "كيس", "Bag", 0, null),
        ("BOTTLE", "زجاجة", "Bottle", 0, null),
        ("DOZEN", "دستة", "Dozen", 0, null),
        ("SET", "طقم", "Set", 0, null),
        ("PAIR", "زوج", "Pair", 0, null),
        ("ROLL", "لفة", "Roll", 0, null),
        ("HOUR", "ساعة", "Hour", 2, null),
        ("DAY", "يوم", "Day", 0, null),
        ("MONTH", "شهر", "Month", 0, null),
    ];

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<InventoryDbContext>();
        var known = (await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).Select(u => u.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var u in Units.Where(u => !known.Contains(u.Code)))
        {
            db.Units.Add(new UnitOfMeasure { Code = u.Code, NameAr = u.Ar, NameEn = u.En, Decimals = u.Decimals, IsWeight = u.PerKg is not null, PerKilogram = u.PerKg });
        }

        if (!await db.ScaleFormats.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(ct))
        {
            db.ScaleFormats.Add(new ScaleBarcodeFormat
            {
                Code = "EAN13-W", NameAr = "ملصق ميزان بالوزن (2 + 6 + 5)", NameEn = "Weight label (2 + 6 + 5)", Prefix = "2", ItemCodeLength = 6,
                ValueKind = ScaleValueKind.Weight, ValueLength = 5, ValueDecimals = 3, HasCheckDigit = true, TotalLength = 13, WeightUnitCode = "KG",
            });
        }

        var organization = services.GetRequiredService<IOrganizationDirectory>();
        var branches = await organization.ListBranchesAsync(ct);
        var warehouses = services.GetRequiredService<WarehouseService>();
        var seq = await db.Warehouses.IgnoreQueryFilters([QueryFilters.SoftDelete]).CountAsync(ct);
        foreach (var company in await organization.ListCompaniesAsync(ct))
        {
            if (!await db.Settings.AnyAsync(s => s.CompanyId == company.Id, ct))
            {
                db.Settings.Add(new InventorySettings { CompanyId = company.Id });
            }

            var branch = branches.Where(b => b.CompanyId == company.Id && b.IsActive).OrderBy(b => b.Code).FirstOrDefault();
            if (branch is null || await db.Warehouses.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(w => w.CompanyId == company.Id, ct))
            {
                continue;
            }

            seq++;
            var code = $"WH-{company.Code}-{seq:00}";
            var warehouse = new Warehouse
            {
                Code = code.Length > 30 ? code[..30] : code, NameAr = "المخزن الرئيسي", NameEn = "Main warehouse", CompanyId = company.Id, BranchId = branch.Id,
            };
            db.Warehouses.Add(warehouse);
            warehouses.AddAutomaticLocations(warehouse.Id);
        }

        // P10: warehouses created before it get the packing zone and the output dock; the tenant gets its label templates and barcode settings.
        foreach (var warehouseId in await db.Warehouses.IgnoreQueryFilters([QueryFilters.SoftDelete]).Select(w => w.Id).ToListAsync(ct))
        {
            await WarehouseService.EnsureLocationsAsync(db, warehouseId, ct);
        }

        if (!await db.BarcodeSettings.AnyAsync(ct))
        {
            db.BarcodeSettings.Add(new BarcodeSettings());
        }

        if (!await db.LabelTemplates.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(ct))
        {
            db.LabelTemplates.AddRange(
                new LabelTemplate
                {
                    Code = "T50X25", NameAr = "ملصق حراري 50×25 باركود", NameEn = "Thermal 50×25 barcode", Media = LabelMedia.Thermal, WidthMm = 50, HeightMm = 25, PageWidthMm = 50,
                    PageHeightMm = 25, CodeKind = LabelCode.Code128, ShowPrice = true, IsDefault = true,
                },
                new LabelTemplate
                {
                    Code = "T40X30", NameAr = "ملصق حراري 40×30 EAN-13", NameEn = "Thermal 40×30 EAN-13", Media = LabelMedia.Thermal, WidthMm = 40, HeightMm = 30, PageWidthMm = 40,
                    PageHeightMm = 30, CodeKind = LabelCode.Ean13, ShowPrice = true,
                },
                new LabelTemplate
                {
                    Code = "T58X40", NameAr = "ملصق حراري 58×40 QR بالتشغيلة", NameEn = "Thermal 58×40 QR with batch", Media = LabelMedia.Thermal, WidthMm = 58, HeightMm = 40,
                    PageWidthMm = 58, PageHeightMm = 40, CodeKind = LabelCode.Qr, ShowPrice = false, ShowBatch = true, ShowExpiry = true, ShowSerial = true, ShowItemCode = true,
                },
                new LabelTemplate
                {
                    Code = "A4-3X8", NameAr = "ورقة A4 ‏3×8 (70×37)", NameEn = "A4 sheet 3×8 (70×37)", Media = LabelMedia.Sheet, WidthMm = 70, HeightMm = 37, PageWidthMm = 210,
                    PageHeightMm = 297, Columns = 3, Rows = 8, MarginTopMm = 0.5m, MarginLeftMm = 0, CodeKind = LabelCode.Code128, ShowPrice = true, NameMode = LabelNameMode.Both,
                    FontSize = 8,
                });
        }

        await db.SaveChangesAsync(ct);
    }
}
