using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Api;

public sealed class SaveTerminalRequestValidator : AbstractValidator<SaveTerminalRequest>
{
    public SaveTerminalRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(DeviceNumbering.MaxTerminalCode);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.WarehouseId).NotEmpty();
        RuleFor(x => x.CashBoxId).NotEmpty();
    }
}

public sealed class SaveCashReasonRequestValidator : AbstractValidator<SaveCashReasonRequest>
{
    public SaveCashReasonRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleFor(x => x.CounterAccountId).NotEmpty();
    }
}

public sealed class RegisterDeviceRequestValidator : AbstractValidator<RegisterDeviceRequest>
{
    public RegisterDeviceRequestValidator() => RuleFor(x => x.Name).NotEmpty().MaximumLength(200);
}

public sealed record ShiftCountDto(string MethodKey, PosPaymentKind Kind, Guid TreasuryAccountId, decimal Expected, decimal Counted, decimal Variance);

public sealed record ShiftDto(Guid Id, string Number, Guid TerminalId, Guid DeviceId, Guid CompanyId, Guid BranchId, Guid CashierId, PosShiftStatus Status, PosGlMode GlMode,
    string CurrencyCode, decimal OpeningFloat, DateTimeOffset OpenedAt, DateTimeOffset OpenSyncedAt, bool OpenedOffline, DateTimeOffset? ClosedAt,
    DateTimeOffset? FinalizedAt, Guid? ClosedBy, bool Forced, decimal CashVariance, IReadOnlyList<Guid> MissingItems, IReadOnlyList<ShiftCountDto> Counts, string? Notes,
    string? CloseNotes, IReadOnlyList<string> Flags);

/// <summary>A device's status: its series, the receipt numbers missing below its highest one (made but never synced), the last sync outcomes.</summary>
public sealed record DeviceStatusDto(DeviceDto Device, DeviceNumbersDto Numbers, IReadOnlyList<long> ReceiptGaps, IReadOnlyList<SyncRecordDto> Recent);

public sealed record SyncRecordDto(Guid ClientId, PosSyncKind Kind, PosItemStatus Status, string? Code, int Attempts, bool Offline, DateTimeOffset FirstReceivedAt,
    DateTimeOffset LastReceivedAt);

public sealed record SetPinRequest(string Pin);

public sealed record VerifyOverrideRequest(Guid SupervisorId, string Pin, string Action, decimal? Amount = null);

public sealed record VerifyOverrideResult(bool Valid, string? Reason);

public sealed record QuickCustomerBody(string Name, string? Mobile = null, Guid? ClientId = null);

public sealed record CustomerLookupDto(Guid Id, string Code, string NameAr, string NameEn, string? Mobile, string? Phone, string? TaxNumber, bool IsActive);

/// <summary>A sale receipt found for a return at a till (any device of the company): its lines with what is left to return.</summary>
public sealed record ReturnableReceiptDto(ReceiptDto Receipt, IReadOnlyList<ReturnableLineDto> Lines);

public sealed record ReturnableLineDto(Guid LineId, int LineNo, Guid ItemId, decimal Quantity, decimal Returned, decimal Remaining, decimal UnitTotal);

/// <summary>Company settings and the cash reasons (SPEC §7 POS).</summary>
[ApiController]
[Route("api/pos")]
public sealed class PosSetupController(PosDbContext db, PosSettingsService settings, PosSetupService setup) : ControllerBase
{
    [HttpGet("settings")]
    [HasPermission(PosModule.Setup, PermissionAction.View)]
    public async Task<PosSettingsDto> Settings(Guid companyId, CancellationToken ct) => PosSetupService.ToDto(await settings.GetAsync(companyId, ct));

    [HttpPut("settings")]
    [HasPermission(PosModule.Setup, PermissionAction.Edit)]
    public Task<PosSettingsDto> SaveSettings(Guid companyId, SavePosSettingsRequest body, CancellationToken ct) => setup.SaveSettingsAsync(companyId, body, ct);

    [HttpGet("cash-reasons")]
    [HasPermission(PosModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<CashReasonDto>> Reasons(Guid? companyId, CancellationToken ct) =>
        (await db.CashReasons.AsNoTracking().Where(r => companyId == null || r.CompanyId == companyId).OrderBy(r => r.Code).ToListAsync(ct)).Select(PosSetupService.ToDto).ToList();

    [HttpPost("cash-reasons")]
    [HasPermission(PosModule.Setup, PermissionAction.Edit)]
    public async Task<CashReasonDto> CreateReason(SaveCashReasonRequest body, CancellationToken ct)
    {
        var reason = new CashReason();
        await setup.ApplyReasonAsync(reason, body, ct);
        db.CashReasons.Add(reason);
        await db.SaveChangesAsync(ct);
        return PosSetupService.ToDto(reason);
    }

    [HttpPut("cash-reasons/{id:guid}")]
    [HasPermission(PosModule.Setup, PermissionAction.Edit)]
    public async Task<CashReasonDto> UpdateReason(Guid id, SaveCashReasonRequest body, CancellationToken ct)
    {
        var reason = await db.CashReasons.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.CashReasonNotFound);
        if (!string.IsNullOrEmpty(body.RowVersion))
        {
            db.Entry(reason).Property(r => r.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
        }

        await setup.ApplyReasonAsync(reason, body, ct);
        await db.SaveChangesAsync(ct);
        return PosSetupService.ToDto(reason);
    }

    /// <summary>Moves the reason to the recycle bin (movements keep naming it).</summary>
    [HttpDelete("cash-reasons/{id:guid}")]
    [HasPermission(PosModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteReason(Guid id, CancellationToken ct)
    {
        var reason = await db.CashReasons.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.CashReasonNotFound);
        db.CashReasons.Remove(reason);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }
}

/// <summary>Terminals, their tenders and their devices (registration with its key, revocation, status and sync log).</summary>
[ApiController]
[Route("api/pos")]
public sealed class PosTerminalsController(PosDbContext db, PosAccess access, PosSetupService setup, DeviceService devices, TenantDatabase database) : ControllerBase
{
    [HttpGet("terminals")]
    [HasPermission(PosModule.Terminals, PermissionAction.View)]
    public async Task<IReadOnlyList<TerminalDto>> List(Guid? branchId, CancellationToken ct)
    {
        var ids = await (await access.BranchesAsync(db.Terminals.AsNoTracking(), t => t.BranchId, ct)).Where(t => branchId == null || t.BranchId == branchId)
            .OrderBy(t => t.Code).Select(t => t.Id).ToListAsync(ct);
        var result = new List<TerminalDto>();
        foreach (var id in ids)
        {
            result.Add(await setup.TerminalDtoAsync(id, ct));
        }

        return result;
    }

    [HttpGet("terminals/{id:guid}")]
    [HasPermission(PosModule.Terminals, PermissionAction.View)]
    public async Task<TerminalDto> Get(Guid id, CancellationToken ct)
    {
        await EnsureVisibleAsync(id, ct);
        return await setup.TerminalDtoAsync(id, ct);
    }

    [HttpPost("terminals")]
    [HasPermission(PosModule.Terminals, PermissionAction.Create)]
    public async Task<TerminalDto> Create(SaveTerminalRequest body, CancellationToken ct)
    {
        var terminal = new Terminal();
        await access.EnsureBranchAsync(body.BranchId, ct);
        await database.InTransactionAsync(async () =>
        {
            await setup.ApplyTerminalAsync(terminal, body, ct);
            db.Terminals.Add(terminal);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await setup.TerminalDtoAsync(terminal.Id, ct);
    }

    [HttpPut("terminals/{id:guid}")]
    [HasPermission(PosModule.Terminals, PermissionAction.Edit)]
    public async Task<TerminalDto> Update(Guid id, SaveTerminalRequest body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var terminal = await db.Terminals.Include(t => t.PaymentMethods).FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.TerminalNotFound);
            await access.EnsureBranchAsync(terminal.BranchId, ct);
            await access.EnsureBranchAsync(body.BranchId, ct);
            if (!string.IsNullOrEmpty(body.RowVersion))
            {
                db.Entry(terminal).Property(t => t.RowVersion).OriginalValue = Convert.FromBase64String(body.RowVersion);
            }

            if (terminal.CompanyId != Guid.Empty && body.BranchId != terminal.BranchId && await db.Shifts.AnyAsync(s => s.TerminalId == id, ct))
            {
                // Its shifts and receipts belong to its branch: a terminal that has sold does not move.
                throw ApiException.Conflict(PosErrorCodes.TerminalInUse);
            }

            await setup.ApplyTerminalAsync(terminal, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await setup.TerminalDtoAsync(id, ct);
    }

    /// <summary>Moves a terminal that never opened a shift to the recycle bin (one that sold is made inactive instead).</summary>
    [HttpDelete("terminals/{id:guid}")]
    [HasPermission(PosModule.Terminals, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var terminal = await db.Terminals.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.TerminalNotFound);
        await access.EnsureBranchAsync(terminal.BranchId, ct);
        if (await db.Shifts.AnyAsync(s => s.TerminalId == id, ct))
        {
            throw ApiException.Conflict(PosErrorCodes.TerminalInUse);
        }

        db.Terminals.Remove(terminal);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>Registers the device the request comes from to the terminal; the answer carries its key, once.</summary>
    [HttpPost("terminals/{id:guid}/devices")]
    [HasPermission(PosModule.Terminals, PermissionAction.Edit)]
    public Task<RegisteredDeviceDto> Register(Guid id, RegisterDeviceRequest body, CancellationToken ct) => devices.RegisterAsync(id, body, ct);

    [HttpGet("devices/{id:guid}")]
    [HasPermission(PosModule.Terminals, PermissionAction.View)]
    public async Task<DeviceStatusDto> Device(Guid id, CancellationToken ct)
    {
        var device = await db.Devices.AsNoTracking().FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.DeviceNotFound);
        await EnsureVisibleAsync(device.TerminalId, ct);
        var numbers = await db.Receipts.AsNoTracking().Where(r => r.DeviceId == id).Select(r => r.DeviceNumber ?? r.Number).ToListAsync(ct);
        var used = numbers.Select(n => DeviceNumbering.Belongs(n, device.Code, PosNumberKind.Receipt, out var seq) ? seq : 0).Where(s => s > 0).ToList();
        var recent = await db.SyncRecords.AsNoTracking().Where(r => r.DeviceId == id).OrderByDescending(r => r.LastReceivedAt).Take(50)
            .Select(r => new SyncRecordDto(r.ClientId, r.Kind, r.Status, r.Code, r.Attempts, r.Offline, r.FirstReceivedAt, r.LastReceivedAt)).ToListAsync(ct);
        var open = await db.Shifts.AnyAsync(s => s.DeviceId == id && s.Status == PosShiftStatus.Open, ct);
        return new DeviceStatusDto(PosSetupService.ToDto(device, open), DeviceService.Numbers(device), DeviceNumbering.Gaps(used), recent);
    }

    /// <summary>Revokes a device: its later calls are refused; what it made before the accept-until time still syncs.</summary>
    [HttpPost("devices/{id:guid}/revoke")]
    [HasPermission(PosModule.Terminals, PermissionAction.Edit)]
    public Task<DeviceDto> Revoke(Guid id, RevokeDeviceRequest body, CancellationToken ct) => devices.RevokeAsync(id, body, ct);

    /// <summary>Marks the device's ETA POS (its serial) active once it is activated on the ETA portal (D11; P44 will do it through the ETA).</summary>
    [HttpPost("devices/{id:guid}/eta/activate")]
    [HasPermission(PosModule.Terminals, PermissionAction.Edit)]
    public Task<DeviceDto> ActivateEta(Guid id, CancellationToken ct) => devices.ActivateEtaAsync(id, ct);

    private async Task EnsureVisibleAsync(Guid terminalId, CancellationToken ct)
    {
        if (!await (await access.BranchesAsync(db.Terminals.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]), t => t.BranchId, ct)).AnyAsync(t => t.Id == terminalId, ct))
        {
            throw ApiException.NotFound(PosErrorCodes.TerminalNotFound);
        }
    }
}

/// <summary>
/// What a till calls (ADR 0015 §5): the bootstrap snapshot, the delta since a cursor, the sync of its offline items, customer lookup and quick
/// creation, a receipt to return, and a supervisor's PIN check. Every call names the device and its key (<c>X-Pos-Device</c>, <c>X-Pos-Key</c>).
/// </summary>
[ApiController]
[Route("api/pos/device")]
public sealed class PosDeviceController(
    DeviceService devices,
    SnapshotService snapshots,
    SyncService sync,
    PosReports reports,
    PosDbContext db,
    OverrideVerifier overrides,
    IPartnerDirectory partners,
    IQuickCustomers customers) : ControllerBase
{
    [HttpGet("bootstrap")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<PosSnapshotDto> Bootstrap(CancellationToken ct) => await snapshots.BuildAsync(await devices.ResolveAsync(Request, allowRevoked: false, ct), null, ct);

    [HttpGet("delta")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<PosSnapshotDto> Delta(string? cursor, CancellationToken ct) =>
        await snapshots.BuildAsync(await devices.ResolveAsync(Request, allowRevoked: false, ct), cursor, ct);

    [HttpPost("sync")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<SyncResponse> Sync(SyncRequest body, CancellationToken ct) => await sync.SyncAsync(await devices.ResolveAsync(Request, allowRevoked: true, ct), body, ct);

    /// <summary>
    /// The till's queue (D11): how many receipts it still holds and the oldest one's issue time, its ETA model and OS. Answers the server time, the
    /// deadline level of that oldest receipt (12, 20, 24 hours) and the chain head. A revoked device may still report (it has a queue to drain).
    /// </summary>
    [HttpPost("heartbeat")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<DeviceHeartbeatResponse> Heartbeat(DeviceHeartbeatRequest body, CancellationToken ct) =>
        await devices.HeartbeatAsync(await devices.ResolveAsync(Request, allowRevoked: true, ct), body, ct);

    [HttpGet("customers")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<IReadOnlyList<CustomerLookupDto>> Customers(string phone, CancellationToken ct)
    {
        await devices.ResolveAsync(Request, allowRevoked: false, ct);
        return (await partners.FindCustomersByPhoneAsync(phone, 10, ct)).Select(p => new CustomerLookupDto(p.Id, p.Code, p.NameAr, p.NameEn, p.Mobile, p.Phone, p.TaxNumber,
            p.IsActive)).ToList();
    }

    [HttpPost("customers")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<CustomerLookupDto> CreateCustomer(QuickCustomerBody body, CancellationToken ct)
    {
        var device = await devices.ResolveAsync(Request, allowRevoked: false, ct);
        var p = await customers.CreateAsync(new QuickCustomerRequest(body.ClientId ?? NewId.Next(), body.Name, body.Mobile, device.Company.Country), ct);
        return new CustomerLookupDto(p.Id, p.Code, p.NameAr, p.NameEn, p.Mobile, p.Phone, p.TaxNumber, p.IsActive);
    }

    /// <summary>A sale receipt of the company by number (the device's or the server's), with what is left to return on each line.</summary>
    [HttpGet("receipts/lookup")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<ReturnableReceiptDto> Lookup(string number, CancellationToken ct)
    {
        var device = await devices.ResolveAsync(Request, allowRevoked: false, ct);
        var id = await db.Receipts.AsNoTracking()
                     .Where(r => r.Kind == PosReceiptKind.Sale && r.CompanyId == device.Terminal.CompanyId && (r.Number == number || r.DeviceNumber == number))
                     .Select(r => (Guid?)r.Id).FirstOrDefaultAsync(ct) ?? throw ApiException.NotFound(PosErrorCodes.ReceiptNotFound);
        var receipt = await reports.ReceiptAsync(id, ct);
        return new ReturnableReceiptDto(receipt, receipt.Lines.Select(l => new ReturnableLineDto(l.Id, l.LineNo, l.ItemId, l.Quantity, l.Returned, Math.Max(0, l.Quantity - l.Returned),
            l.Quantity == 0 ? 0 : Math.Round(l.Total / l.Quantity, 4, MidpointRounding.AwayFromZero))).ToList());
    }

    /// <summary>Checks a supervisor's PIN for an act at the till now (a discount, a return, a cash out of an amount); wrong PINs lock it after five.</summary>
    [HttpPost("supervisor/verify")]
    [HasPermission(PosModule.Sales, PermissionAction.Create)]
    public async Task<VerifyOverrideResult> Verify(VerifyOverrideRequest body, CancellationToken ct)
    {
        var device = await devices.ResolveAsync(Request, allowRevoked: false, ct);
        var amount = body.Amount ?? 0;
        var check = body.Action switch
        {
            "return" => await overrides.CheckAsync(body.SupervisorId, body.Pin, device.Terminal.BranchId, Permissions.Key(PosModule.Returns, PermissionAction.Create), null,
                null, true, ct),
            "cashOut" => await overrides.CheckAsync(body.SupervisorId, body.Pin, device.Terminal.BranchId, null, l => l.AllowsCashPayout(amount), null, true, ct),
            _ => await overrides.CheckAsync(body.SupervisorId, body.Pin, device.Terminal.BranchId, null, l => l.AllowsDiscount(amount),
                Permissions.Sensitive.DiscountAboveLimit, true, ct),
        };
        return new VerifyOverrideResult(check.Valid, check.Reason);
    }
}

/// <summary>A user's own POS PIN (supervisors approve at a till with it).</summary>
[ApiController]
[Route("api/pos/pin")]
public sealed class PosPinController(PinService pins, PosAccess access) : ControllerBase
{
    [HttpPut]
    [TenantMember]
    public async Task<IActionResult> Set(SetPinRequest body, CancellationToken ct)
    {
        await access.DemandAsync(PosPermissions.Override, ct);
        await pins.SetAsync(access.UserId, body.Pin, ct);
        return NoContent();
    }
}

/// <summary>Shifts: detail, the X / Z report (JSON, 80 mm print, Excel / PDF), and a supervisor's forced close.</summary>
[ApiController]
[Route("api/pos/shifts")]
public sealed class PosShiftsController(PosDbContext db, PosReports reports, ShiftService shifts, PosAccess access, TenantDatabase database) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(PosModule.Shifts, PermissionAction.View)]
    public async Task<ShiftDto> Get(Guid id, CancellationToken ct) => await ToDtoAsync(await reports.ShiftAsync(id, ct), ct);

    [HttpGet("{id:guid}/report")]
    [HasPermission(PosModule.Shifts, PermissionAction.View)]
    public Task<ShiftReportDto> Report(Guid id, CancellationToken ct) => reports.ShiftReportAsync(id, ct);

    [HttpGet("{id:guid}/report/print")]
    [HasPermission(PosModule.Shifts, PermissionAction.Print)]
    public async Task<IActionResult> Print(Guid id, Guid? templateId, CancellationToken ct)
    {
        var file = await reports.PrintShiftAsync(id, templateId, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    [HttpGet("{id:guid}/report/export")]
    [HasPermission(PosModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> Export(Guid id, string format = "xlsx", string lang = "ar", CancellationToken ct = default)
    {
        var file = await reports.ExportShiftAsync(id, format, lang, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    [HttpPost("{id:guid}/force-close")]
    [HasPermission(PosModule.Shifts, PermissionAction.Approve)]
    public async Task<ShiftDto> ForceClose(Guid id, ForceCloseRequest body, CancellationToken ct)
    {
        var visible = await reports.ShiftAsync(id, ct);
        await access.EnsureBranchAsync(visible.BranchId, ct);
        var shift = await database.InTransactionAsync(() => shifts.ForceAsync(id, body, ct), ct: ct);
        return await ToDtoAsync(shift, ct);
    }

    private async Task<ShiftDto> ToDtoAsync(Shift s, CancellationToken ct)
    {
        var counts = await db.ShiftCounts.AsNoTracking().Where(c => c.ShiftId == s.Id).OrderBy(c => c.Kind).ThenBy(c => c.MethodKey)
            .Select(c => new ShiftCountDto(c.MethodKey, c.Kind, c.TreasuryAccountId, c.Expected, c.Counted, c.Variance)).ToListAsync(ct);
        var missing = System.Text.Json.JsonSerializer.Deserialize<List<Guid>>(s.MissingItems ?? "[]") ?? [];
        return new ShiftDto(s.Id, s.Number, s.TerminalId, s.DeviceId, s.CompanyId, s.BranchId, s.CashierId, s.Status, s.GlMode, s.CurrencyCode, s.OpeningFloat, s.OpenedAt,
            s.OpenSyncedAt, s.OpenedOffline, s.ClosedAt, s.FinalizedAt, s.ClosedBy, s.Forced, s.CashVariance, missing, counts, s.Notes, s.CloseNotes,
            (s.Flags ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries));
    }
}

/// <summary>Receipts: detail, the 80 mm print model the till prints from, and the PDF reprint.</summary>
[ApiController]
[Route("api/pos/receipts")]
public sealed class PosReceiptsController(PosReports reports) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(PosModule.Sales, PermissionAction.View)]
    public Task<ReceiptDto> Get(Guid id, CancellationToken ct) => reports.ReceiptAsync(id, ct);

    [HttpGet("{id:guid}/print-model")]
    [HasPermission(PosModule.Sales, PermissionAction.Print)]
    public Task<ReceiptPrintModelDto> PrintModel(Guid id, CancellationToken ct) => reports.ReceiptPrintModelAsync(id, ct);

    [HttpGet("{id:guid}/print")]
    [HasPermission(PosModule.Sales, PermissionAction.Print)]
    public async Task<IActionResult> Print(Guid id, Guid? templateId, CancellationToken ct)
    {
        var file = await reports.PrintReceiptAsync(id, templateId, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}

/// <summary>
/// Egyptian e-receipts (D11, ADR 0015 §14): the stored ETA receipts of a company (oldest first, by state, device and issue time), the ones that need a
/// correction (and ETA-invalid ones), and one with the device's JSON as it came. Branch scope; a cashier sees the e-receipts of their own receipts.
/// </summary>
[ApiController]
[Route("api/pos/e-receipts")]
public sealed class PosEReceiptsController(EReceiptService eReceipts) : ControllerBase
{
    [HttpGet]
    [HasPermission(PosModule.Sales, PermissionAction.View)]
    public Task<IReadOnlyList<EReceiptDto>> List(Guid companyId, EReceiptState? state, Guid? deviceId, DateTimeOffset? from, DateTimeOffset? to, int take = 200,
        CancellationToken ct = default) => eReceipts.ListAsync(companyId, state, deviceId, from, to, take, ct);

    [HttpGet("needs-correction")]
    [HasPermission(PosModule.Sales, PermissionAction.View)]
    public Task<IReadOnlyList<EReceiptDto>> NeedingCorrection(Guid companyId, CancellationToken ct) => eReceipts.NeedingCorrectionAsync(companyId, ct);

    [HttpGet("{id:guid}")]
    [HasPermission(PosModule.Sales, PermissionAction.View)]
    public Task<EReceiptDto> Get(Guid id, CancellationToken ct) => eReceipts.GetAsync(id, ct);
}

/// <summary>The post-sync negative-stock report (SPEC §3).</summary>
[ApiController]
[Route("api/pos/reports")]
public sealed class PosReportsController(PosReports reports) : ControllerBase
{
    [HttpGet("negative-stock")]
    [HasPermission(PosModule.Reports, PermissionAction.View)]
    public Task<NegativeStockReportDto> NegativeStock(Guid companyId, DateOnly from, DateOnly to, Guid? terminalId, Guid? itemId, bool offlineOnly = true,
        CancellationToken ct = default) => reports.NegativeStockAsync(companyId, from, to, terminalId, itemId, offlineOnly, ct);

    [HttpGet("negative-stock/export")]
    [HasPermission(PosModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ExportNegativeStock(Guid companyId, DateOnly from, DateOnly to, Guid? terminalId, Guid? itemId, bool offlineOnly = true,
        string format = "xlsx", string lang = "ar", CancellationToken ct = default)
    {
        var file = await reports.ExportNegativeStockAsync(await reports.NegativeStockAsync(companyId, from, to, terminalId, itemId, offlineOnly, ct), format, lang, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}
