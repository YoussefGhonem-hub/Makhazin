using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Pos.Application;

// ------------------------------------------------------------------------------------------------
// Lists (P4): shifts, receipts, cash movements and terminals, in the user's scope (a cashier: their own shifts).
// ------------------------------------------------------------------------------------------------

public sealed class ShiftRow
{
    public Guid Id { get; set; }
    public string Number { get; set; } = "";
    public Guid TerminalId { get; set; }
    public Guid DeviceId { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CashierId { get; set; }
    public PosShiftStatus Status { get; set; }
    public PosGlMode GlMode { get; set; }
    public DateTimeOffset OpenedAt { get; set; }
    public DateTimeOffset? ClosedAt { get; set; }
    public decimal OpeningFloat { get; set; }
    public decimal CashVariance { get; set; }
    public bool OpenedOffline { get; set; }
    public bool Forced { get; set; }
}

internal sealed class ShiftsList : ListSource<ShiftRow>
{
    public override string Key => "pos.shifts";
    public override string ModuleKey => PosModule.Key;
    public override string ViewPermission => Permissions.Key(PosModule.Shifts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PosModule.Shifts, PermissionAction.Export);
    public override string DefaultSort => "openedAt";

    private static readonly IReadOnlyList<ListOption> Statuses = Enum.GetNames<PosShiftStatus>().Select(n => new ListOption(n, n, n)).ToList();

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الوردية", "Shift", ListFieldType.Text, Searchable: true),
        new("terminalId", "نقطة البيع", "Terminal", ListFieldType.Id, Groupable: true),
        new("deviceId", "الجهاز", "Device", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("cashierId", "الكاشير", "Cashier", ListFieldType.Id, Groupable: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: Statuses),
        new("openedAt", "الفتح", "Opened", ListFieldType.DateTime),
        new("closedAt", "الإقفال", "Closed", ListFieldType.DateTime),
        new("openingFloat", "رصيد الافتتاح", "Opening float", ListFieldType.Money),
        new("cashVariance", "فرق النقدية", "Cash variance", ListFieldType.Money),
        new("openedOffline", "فُتحت أوفلاين", "Opened offline", ListFieldType.Boolean, Hidden: true),
        new("forced", "أقفلها مشرف", "Forced close", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<ShiftRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PosDbContext>();
        return (await services.GetRequiredService<PosAccess>().ShiftsAsync(db.Shifts.AsNoTracking(), ct)).Select(s => new ShiftRow
        {
            Id = s.Id, Number = s.Number, TerminalId = s.TerminalId, DeviceId = s.DeviceId, CompanyId = s.CompanyId, BranchId = s.BranchId, CashierId = s.CashierId,
            Status = s.Status, GlMode = s.GlMode, OpenedAt = s.OpenedAt, ClosedAt = s.ClosedAt, OpeningFloat = s.OpeningFloat, CashVariance = s.CashVariance,
            OpenedOffline = s.OpenedOffline, Forced = s.Forced,
        });
    }
}

public sealed class ReceiptRow
{
    public Guid Id { get; set; }
    public PosReceiptKind Kind { get; set; }
    public string Number { get; set; } = "";
    public DateOnly Date { get; set; }
    public DateTimeOffset MadeAt { get; set; }
    public Guid ShiftId { get; set; }
    public Guid TerminalId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CashierId { get; set; }
    public Guid? CustomerId { get; set; }
    public string? CustomerMobile { get; set; }
    public decimal Total { get; set; }
    public decimal Tax { get; set; }
    public decimal Paid { get; set; }
    public bool Offline { get; set; }
    public string? Flags { get; set; }
    public EInvoiceStatus EInvoiceStatus { get; set; }
}

internal sealed class ReceiptsList : ListSource<ReceiptRow>
{
    public override string Key => "pos.receipts";
    public override string ModuleKey => PosModule.Key;
    public override string ViewPermission => Permissions.Key(PosModule.Sales, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PosModule.Sales, PermissionAction.Export);
    public override string DefaultSort => "madeAt";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الإيصال", "Receipt", ListFieldType.Text, Searchable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: Enum.GetNames<PosReceiptKind>().Select(n => new ListOption(n, n, n)).ToList()),
        new("date", "التاريخ", "Date", ListFieldType.Date),
        new("madeAt", "الوقت", "Time", ListFieldType.DateTime),
        new("shiftId", "الوردية", "Shift", ListFieldType.Id, Groupable: true),
        new("terminalId", "نقطة البيع", "Terminal", ListFieldType.Id, Groupable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("cashierId", "الكاشير", "Cashier", ListFieldType.Id, Groupable: true),
        new("customerMobile", "موبايل العميل", "Customer mobile", ListFieldType.Text, Searchable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money),
        new("tax", "الضريبة", "Tax", ListFieldType.Money, Hidden: true),
        new("paid", "المدفوع / المردود", "Paid / refunded", ListFieldType.Money),
        new("offline", "أوفلاين", "Offline", ListFieldType.Boolean, Groupable: true),
        new("flags", "ملاحظات المزامنة", "Sync flags", ListFieldType.Text, Searchable: true),
        new("eInvoiceStatus", "الإيصال الإلكتروني", "E-receipt", ListFieldType.Enum, Groupable: true,
            Options: Enum.GetNames<EInvoiceStatus>().Select(n => new ListOption(n, n, n)).ToList()),
    ];

    public override async Task<IQueryable<ReceiptRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PosDbContext>();
        return (await services.GetRequiredService<PosAccess>().ReceiptsAsync(db.Receipts.AsNoTracking(), ct)).Select(r => new ReceiptRow
        {
            Id = r.Id, Kind = r.Kind, Number = r.Number, Date = r.Date, MadeAt = r.MadeAt, ShiftId = r.ShiftId, TerminalId = r.TerminalId, BranchId = r.BranchId,
            CashierId = r.CashierId, CustomerId = r.CustomerId, CustomerMobile = r.CustomerMobile, Total = r.Total, Tax = r.Tax, Paid = r.Paid, Offline = r.Offline,
            Flags = r.Flags, EInvoiceStatus = r.EInvoiceStatus,
        });
    }
}

public sealed class CashMovementRow
{
    public Guid Id { get; set; }
    public string Number { get; set; } = "";
    public Guid ShiftId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CashierId { get; set; }
    public PosCashDirection Direction { get; set; }
    public Guid ReasonId { get; set; }
    public decimal Amount { get; set; }
    public DateOnly Date { get; set; }
    public DateTimeOffset MadeAt { get; set; }
    public bool Posted { get; set; }
    public string? Flags { get; set; }
    public string? Notes { get; set; }
}

internal sealed class CashMovementsList : ListSource<CashMovementRow>
{
    public override string Key => "pos.cashMovements";
    public override string ModuleKey => PosModule.Key;
    public override string ViewPermission => Permissions.Key(PosModule.CashMovements, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PosModule.CashMovements, PermissionAction.Export);
    public override string DefaultSort => "madeAt";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("shiftId", "الوردية", "Shift", ListFieldType.Id, Groupable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("cashierId", "الكاشير", "Cashier", ListFieldType.Id, Groupable: true),
        new("direction", "الاتجاه", "Direction", ListFieldType.Enum, Groupable: true, Options: Enum.GetNames<PosCashDirection>().Select(n => new ListOption(n, n, n)).ToList()),
        new("reasonId", "السبب", "Reason", ListFieldType.Id, Groupable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("date", "التاريخ", "Date", ListFieldType.Date),
        new("madeAt", "الوقت", "Time", ListFieldType.DateTime),
        new("posted", "مرحّل", "Posted", ListFieldType.Boolean),
        new("flags", "ملاحظات المزامنة", "Sync flags", ListFieldType.Text),
        new("notes", "ملاحظات", "Notes", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<CashMovementRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PosDbContext>();
        return (await services.GetRequiredService<PosAccess>().CashMovementsAsync(db.CashMovements.AsNoTracking(), ct)).Select(m => new CashMovementRow
        {
            Id = m.Id, Number = m.Number, ShiftId = m.ShiftId, BranchId = m.BranchId, CashierId = m.CashierId, Direction = m.Direction, ReasonId = m.ReasonId,
            Amount = m.Amount, Date = m.Date, MadeAt = m.MadeAt, Posted = m.Posted, Flags = m.Flags, Notes = m.Notes,
        });
    }
}

public sealed class TerminalRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid BranchId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid CashBoxId { get; set; }
    public bool RequiresTrustedDevice { get; set; }
    public bool IsActive { get; set; }
    public int Devices { get; set; }
}

internal sealed class TerminalsList : ListSource<TerminalRow>
{
    public override string Key => "pos.terminals";
    public override string ModuleKey => PosModule.Key;
    public override string ViewPermission => Permissions.Key(PosModule.Terminals, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PosModule.Terminals, PermissionAction.Export);
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم", "Name (Arabic)", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزية", "Name", ListFieldType.Text, Searchable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true),
        new("cashBoxId", "الخزينة", "Cash box", ListFieldType.Id),
        new("requiresTrustedDevice", "جهاز موثوق", "Trusted device", ListFieldType.Boolean),
        new("isActive", "نشطة", "Active", ListFieldType.Boolean, Groupable: true),
        new("devices", "الأجهزة", "Devices", ListFieldType.Number),
    ];

    public override async Task<IQueryable<TerminalRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PosDbContext>();
        return (await services.GetRequiredService<PosAccess>().BranchesAsync(db.Terminals.AsNoTracking(), t => t.BranchId, ct)).Select(t => new TerminalRow
        {
            Id = t.Id, Code = t.Code, NameAr = t.NameAr, NameEn = t.NameEn, BranchId = t.BranchId, WarehouseId = t.WarehouseId, CashBoxId = t.CashBoxId,
            RequiresTrustedDevice = t.RequiresTrustedDevice, IsActive = t.IsActive, Devices = db.Devices.Count(d => d.TerminalId == t.Id && d.RevokedAt == null),
        });
    }
}

/// <summary>Global search: receipts by number (the device's or the server's) and by the customer's mobile, and shifts by number.</summary>
internal sealed class PosSearch(PosDbContext db, PosAccess access, IPermissionChecker permissions) : ISearchProvider
{
    public string Key => "pos.receipts";
    public string ModuleKey => PosModule.Key;
    public string GroupAr => "إيصالات نقاط البيع";
    public string GroupEn => "POS receipts";
    public string Permission => Permissions.Key(PosModule.Sales, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var digits = new string(term.Where(char.IsAsciiDigit).ToArray());
        var mobile = digits.Length >= 6 ? digits.TrimStart('0') : null;
        var hits = await (await access.ReceiptsAsync(db.Receipts.AsNoTracking(), ct))
            .Where(r => r.Number.Contains(term) || (r.DeviceNumber != null && r.DeviceNumber.Contains(term))
                        || (mobile != null && r.CustomerMobile != null && r.CustomerMobile.Contains(mobile)))
            .OrderByDescending(r => r.MadeAt).Take(take)
            .Select(r => new SearchHit(r.Id, r.Number, r.CustomerMobile ?? r.Total.ToString(), "/pos/receipts/" + r.Id)).ToListAsync(ct);
        if (hits.Count < take && await permissions.HasAsync(Permissions.Key(PosModule.Shifts, PermissionAction.View), ct))
        {
            hits.AddRange(await (await access.ShiftsAsync(db.Shifts.AsNoTracking(), ct)).Where(s => s.Number.Contains(term)).OrderByDescending(s => s.OpenedAt)
                .Take(take - hits.Count).Select(s => new SearchHit(s.Id, s.Number, s.Status.ToString(), "/pos/shifts/" + s.Id)).ToListAsync(ct));
        }

        return hits;
    }
}

internal sealed class TerminalRecyclable(PosDbContext db) : SoftDeleteRecyclable<PosDbContext, Terminal>(db)
{
    public override string EntityType => Terminal.EntityType;
    public override string ModuleKey => PosModule.Key;
    public override string NameAr => "نقطة بيع";
    public override string NameEn => "POS terminal";
    public override string Permission => Permissions.Key(PosModule.Terminals, PermissionAction.Edit);

    protected override string TitleOf(Terminal entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class CashReasonRecyclable(PosDbContext db) : SoftDeleteRecyclable<PosDbContext, CashReason>(db)
{
    public override string EntityType => CashReason.EntityType;
    public override string ModuleKey => PosModule.Key;
    public override string NameAr => "سبب حركة نقدية";
    public override string NameEn => "Cash movement reason";
    public override string Permission => Permissions.Key(PosModule.Setup, PermissionAction.Edit);

    protected override string TitleOf(CashReason entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Alerts (P4): a shift left open too long, a large variance at a close, a sync item the server could not post.
// ------------------------------------------------------------------------------------------------

public sealed class PosAlerts(
    PosDbContext db,
    PosSettingsService settings,
    IFeatureChecker features,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TimeProvider time)
{
    public const string ShiftOpenTooLong = "pos.shiftOpenTooLong";
    public const string LargeVariance = "pos.largeVariance";
    public const string SyncFailed = "pos.syncFailed";

    /// <summary>The supervisors of a branch: who sees every shift there (and the cashier when they are told of their own shift).</summary>
    private async Task<List<Guid>> SupervisorsAsync(Guid branchId, CancellationToken ct)
    {
        var to = new List<Guid>();
        foreach (var id in await users.UsersWithPermissionAsync(PosPermissions.AllShifts, ct))
        {
            if (await users.CanAccessBranchAsync(id, branchId, ct))
            {
                to.Add(id);
            }
        }

        return to;
    }

    public async Task LargeVarianceAsync(Shift shift, CancellationToken ct)
    {
        var to = await SupervisorsAsync(shift.BranchId, ct);
        if (to.Count > 0)
        {
            await notifications.SendAsync(new NotificationRequest(to, LargeVariance, new Dictionary<string, string>
            {
                ["shift"] = shift.Number, ["variance"] = shift.CashVariance.ToString("0.00", CultureInfo.InvariantCulture), ["currency"] = shift.CurrencyCode,
            }, $"/pos/shifts/{shift.Id}", Shift.EntityType, shift.Id.ToString()), ct);
        }
    }

    public async Task SyncFailedAsync(DeviceContext device, SyncItem item, string code, CancellationToken ct)
    {
        var to = await SupervisorsAsync(device.Terminal.BranchId, ct);
        if (to.Count > 0)
        {
            await notifications.SendAsync(new NotificationRequest(to, SyncFailed, new Dictionary<string, string>
            {
                ["device"] = device.Device.Code, ["kind"] = item.Kind.ToString(), ["code"] = code, ["clientId"] = item.ClientId.ToString(),
            }, $"/pos/terminals/{device.Terminal.Id}", Terminal.EntityType, device.Terminal.Id.ToString()), ct);
        }
    }

    /// <summary>Shifts open longer than the company's hours: their supervisors and their cashier, once per shift.</summary>
    public async Task<int> RunAsync(CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(PosModule.Key, ct))
        {
            return 0;
        }

        var now = time.GetUtcNow();
        var sent = 0;
        foreach (var shift in await db.Shifts.Where(s => s.Status == PosShiftStatus.Open && s.OpenAlertSentAt == null).ToListAsync(ct))
        {
            var s = await settings.GetAsync(shift.CompanyId, ct);
            if (shift.OpenedAt.AddHours(s.ShiftAlertHours) > now)
            {
                continue;
            }

            var to = await SupervisorsAsync(shift.BranchId, ct);
            to.Add(shift.CashierId);
            await notifications.SendAsync(new NotificationRequest(to.Distinct().ToList(), ShiftOpenTooLong, new Dictionary<string, string>
            {
                ["shift"] = shift.Number, ["openedAt"] = shift.OpenedAt.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture),
                ["hours"] = ((int)(now - shift.OpenedAt).TotalHours).ToString(CultureInfo.InvariantCulture),
            }, $"/pos/shifts/{shift.Id}", Shift.EntityType, shift.Id.ToString()), ct);
            shift.OpenAlertSentAt = now;
            sent++;
        }

        await db.SaveChangesAsync(ct);
        return sent;
    }
}

/// <summary>Hourly: the "shift left open" alert in every tenant.</summary>
public sealed class PosAlertsJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<PosAlertsJob> logger)
{
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "POS alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    public async Task<int> RunForTenantAsync(Guid tenantId, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<PosAlerts>().RunAsync(ct);
    }
}
