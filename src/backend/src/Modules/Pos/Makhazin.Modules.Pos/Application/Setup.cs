using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

public sealed record PosSettingsDto(Guid CompanyId, PosGlMode GlMode, bool AllowOffline, int ShiftAlertHours, decimal VarianceAlertAmount, int CustomerCacheLimit,
    string? ReceiptHeaderAr, string? ReceiptHeaderEn, string? ReceiptFooterAr, string? ReceiptFooterEn);

public sealed record SavePosSettingsRequest(PosGlMode GlMode = PosGlMode.PerReceipt, bool AllowOffline = true, int ShiftAlertHours = 12, decimal VarianceAlertAmount = 50m,
    int CustomerCacheLimit = 5000, string? ReceiptHeaderAr = null, string? ReceiptHeaderEn = null, string? ReceiptFooterAr = null, string? ReceiptFooterEn = null);

/// <summary>A tender of a terminal: its key (sent by the till), kind, names and the treasury account it lands on.</summary>
public sealed record PaymentMethodBody(string Key, PosPaymentKind Kind, string NameAr, Guid TreasuryAccountId, string? NameEn = null, int SortOrder = 0, bool IsActive = true);

/// <param name="PaymentMethods">Null: cash only, into the cash box (key <c>cash</c>).</param>
public sealed record SaveTerminalRequest(string Code, string NameAr, Guid BranchId, Guid WarehouseId, Guid CashBoxId, string? NameEn = null,
    IReadOnlyList<PaymentMethodBody>? PaymentMethods = null, bool RequiresTrustedDevice = false, bool OneShiftAtATime = true, bool IsActive = true, string? Notes = null,
    string? RowVersion = null);

public sealed record PaymentMethodDto(string Key, PosPaymentKind Kind, string NameAr, string NameEn, Guid TreasuryAccountId, int SortOrder, bool IsActive);

public sealed record DeviceDto(Guid Id, Guid TerminalId, string Code, string Name, int Sequence, DateTimeOffset RegisteredAt, Guid? RegisteredBy, DateTimeOffset? RevokedAt,
    string? RevokeReason, DateTimeOffset? AcceptUntil, DateTimeOffset? LastSeenAt, DateTimeOffset? LastSyncAt, long LastReceiptSeq, long LastShiftSeq, long LastCashSeq,
    Guid? TrustedDeviceId, string? AuthoritySerial, bool HasOpenShift, string EtaSerial, string? EtaModel, string? EtaOsVersion, EtaPosState EtaState,
    DateTimeOffset? EtaActivatedAt, DateTimeOffset? HeartbeatAt, int PendingReceipts, DateTimeOffset? OldestPendingIssuedAt);

public sealed record TerminalDto(Guid Id, string Code, string NameAr, string NameEn, Guid CompanyId, Guid BranchId, Guid WarehouseId, Guid CashBoxId,
    bool RequiresTrustedDevice, bool OneShiftAtATime, bool IsActive, string? Notes, IReadOnlyList<PaymentMethodDto> PaymentMethods, IReadOnlyList<DeviceDto> Devices,
    string RowVersion);

public sealed record CashReasonDto(Guid Id, string Code, string NameAr, string NameEn, Guid CompanyId, PosCashDirection? Direction, CashCounterKind CounterKind,
    Guid CounterAccountId, bool IsActive, string RowVersion);

/// <param name="Direction">In, Out, or null for both.</param>
/// <param name="CounterAccountId">A cash box or bank (<see cref="CashCounterKind.TreasuryAccount"/>) or a GL account of the company.</param>
public sealed record SaveCashReasonRequest(string Code, string NameAr, Guid CompanyId, CashCounterKind CounterKind, Guid CounterAccountId, PosCashDirection? Direction = null,
    string? NameEn = null, bool IsActive = true, string? RowVersion = null);

/// <summary>Settings, terminals and cash reasons (the POS setup screens).</summary>
public sealed class PosSetupService(
    PosDbContext db,
    PosSettingsService settings,
    IOrganizationDirectory organization,
    IWarehouseDirectory warehouses,
    ITreasuryAccounts treasury,
    IGeneralLedger ledger)
{
    public static PosSettingsDto ToDto(PosSettings s) => new(s.CompanyId, s.GlMode, s.AllowOffline, s.ShiftAlertHours, s.VarianceAlertAmount, s.CustomerCacheLimit,
        s.ReceiptHeaderAr, s.ReceiptHeaderEn, s.ReceiptFooterAr, s.ReceiptFooterEn);

    public async Task<PosSettingsDto> SaveSettingsAsync(Guid companyId, SavePosSettingsRequest r, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.Validation("companyId", OrganizationErrorCodes.CompanyNotFound);
        if (r.ShiftAlertHours is < 1 or > 168 || r.VarianceAlertAmount < 0 || r.CustomerCacheLimit is < 0 or > 20_000)
        {
            throw ApiException.Validation("settings", "OUT_OF_RANGE");
        }

        var row = await db.Settings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (row is null)
        {
            row = new PosSettings { CompanyId = companyId };
            db.Settings.Add(row);
        }

        row.GlMode = r.GlMode;
        row.AllowOffline = r.AllowOffline;
        row.ShiftAlertHours = r.ShiftAlertHours;
        row.VarianceAlertAmount = r.VarianceAlertAmount;
        row.CustomerCacheLimit = r.CustomerCacheLimit;
        row.ReceiptHeaderAr = PosText.Trim(r.ReceiptHeaderAr, 500);
        row.ReceiptHeaderEn = PosText.Trim(r.ReceiptHeaderEn, 500);
        row.ReceiptFooterAr = PosText.Trim(r.ReceiptFooterAr, 500);
        row.ReceiptFooterEn = PosText.Trim(r.ReceiptFooterEn, 500);
        await db.SaveChangesAsync(ct);
        settings.Forget(companyId);
        return ToDto(row);
    }

    public async Task ApplyTerminalAsync(Terminal t, SaveTerminalRequest r, CancellationToken ct)
    {
        var code = PosText.Required(r.Code, DeviceNumbering.MaxTerminalCode, "code").ToUpperInvariant();
        if (!DeviceNumbering.IsValidTerminalCode(code))
        {
            throw ApiException.Validation("code", PosErrorCodes.InvalidCode);
        }

        if (t.Code != code && await db.Devices.AnyAsync(d => d.TerminalId == t.Id, ct))
        {
            // Its devices' number prefixes start with the code: it cannot change once a device is registered.
            throw ApiException.Conflict(PosErrorCodes.TerminalInUse, details: new { code = t.Code });
        }

        if (await db.Terminals.AnyAsync(x => x.Code == code && x.Id != t.Id, ct))
        {
            throw ApiException.Conflict(PosErrorCodes.DuplicateCode, details: new { code });
        }

        var branch = await organization.FindBranchAsync(r.BranchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var warehouse = await warehouses.FindAsync(r.WarehouseId, ct) ?? throw ApiException.Validation("warehouseId", InventoryErrorCodes.WarehouseNotFound);
        if (warehouse.CompanyId != branch.CompanyId || warehouse.BranchId != branch.Id)
        {
            throw ApiException.BadRequest(PosErrorCodes.WarehouseMismatch, details: new { warehouse = warehouse.Code });
        }

        var box = await treasury.FindAsync(r.CashBoxId, ct);
        if (box is not { Kind: TreasuryAccountKind.CashBox, IsActive: true } || box.CompanyId != branch.CompanyId)
        {
            throw ApiException.Validation("cashBoxId", PosErrorCodes.CashBoxRequired);
        }

        var methods = r.PaymentMethods is { Count: > 0 } given ? given : [new PaymentMethodBody("cash", PosPaymentKind.Cash, "نقدي", box.Id, "Cash")];
        var keys = new HashSet<string>(StringComparer.Ordinal);
        for (var i = 0; i < methods.Count; i++)
        {
            var m = methods[i];
            var key = PosText.Trim(m.Key, 30)?.ToLowerInvariant();
            if (key is null || !key.All(c => char.IsAsciiLetterLower(c) || char.IsAsciiDigit(c) || c is '-' or '_') || !keys.Add(key))
            {
                throw ApiException.Validation($"paymentMethods[{i}].key", PosErrorCodes.PaymentMethodsInvalid);
            }

            var account = await treasury.FindAsync(m.TreasuryAccountId, ct);
            if (account is not { IsActive: true } || account.CompanyId != branch.CompanyId
                || (m.Kind == PosPaymentKind.Cash && account.Id != box.Id) || (m.Kind == PosPaymentKind.Card && account.Kind != TreasuryAccountKind.BankAccount))
            {
                throw ApiException.Validation($"paymentMethods[{i}].treasuryAccountId", PosErrorCodes.PaymentMethodsInvalid);
            }
        }

        if (methods.Count(m => m.Kind == PosPaymentKind.Cash && m.IsActive) != 1)
        {
            throw ApiException.Validation("paymentMethods", PosErrorCodes.PaymentMethodsInvalid);
        }

        t.Code = code;
        t.NameAr = PosText.Required(r.NameAr, 200, "nameAr");
        t.NameEn = PosText.Trim(r.NameEn, 200) ?? t.NameAr;
        t.CompanyId = branch.CompanyId;
        t.BranchId = branch.Id;
        t.WarehouseId = warehouse.Id;
        t.CashBoxId = box.Id;
        t.RequiresTrustedDevice = r.RequiresTrustedDevice;
        t.OneShiftAtATime = r.OneShiftAtATime;
        t.IsActive = r.IsActive;
        t.Notes = PosText.Trim(r.Notes, 500);

        // Methods keep their rows by key (receipts name them by key).
        foreach (var gone in t.PaymentMethods.Where(p => methods.All(m => !string.Equals(m.Key.Trim(), p.Key, StringComparison.OrdinalIgnoreCase))).ToList())
        {
            gone.IsActive = false;
        }

        foreach (var m in methods)
        {
            var key = m.Key.Trim().ToLowerInvariant();
            var row = t.PaymentMethods.FirstOrDefault(p => p.Key == key);
            if (row is null)
            {
                row = new TerminalPaymentMethod { TerminalId = t.Id, Key = key };
                t.PaymentMethods.Add(row);
                db.PaymentMethods.Add(row);
            }

            row.Kind = m.Kind;
            row.NameAr = PosText.Required(m.NameAr, 100, "paymentMethods.nameAr");
            row.NameEn = PosText.Trim(m.NameEn, 100) ?? row.NameAr;
            row.TreasuryAccountId = m.TreasuryAccountId;
            row.SortOrder = m.SortOrder;
            row.IsActive = m.IsActive;
        }
    }

    public async Task<TerminalDto> TerminalDtoAsync(Guid id, CancellationToken ct)
    {
        var t = await db.Terminals.AsNoTracking().Include(x => x.PaymentMethods).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        var devices = await db.Devices.AsNoTracking().Where(d => d.TerminalId == id).OrderBy(d => d.Sequence).ToListAsync(ct);
        var open = await db.Shifts.AsNoTracking().Where(s => s.TerminalId == id && s.Status == PosShiftStatus.Open).Select(s => s.DeviceId).ToListAsync(ct);
        return new TerminalDto(t.Id, t.Code, t.NameAr, t.NameEn, t.CompanyId, t.BranchId, t.WarehouseId, t.CashBoxId, t.RequiresTrustedDevice, t.OneShiftAtATime, t.IsActive,
            t.Notes, t.PaymentMethods.OrderBy(p => p.SortOrder).ThenBy(p => p.Key).Select(ToDto).ToList(),
            devices.Select(d => ToDto(d, open.Contains(d.Id))).ToList(), Convert.ToBase64String(t.RowVersion));
    }

    public static PaymentMethodDto ToDto(TerminalPaymentMethod p) => new(p.Key, p.Kind, p.NameAr, p.NameEn, p.TreasuryAccountId, p.SortOrder, p.IsActive);

    public static DeviceDto ToDto(Device d, bool hasOpenShift) => new(d.Id, d.TerminalId, d.Code, d.Name, d.Sequence, d.RegisteredAt, d.RegisteredBy, d.RevokedAt,
        d.RevokeReason, d.AcceptUntil, d.LastSeenAt, d.LastSyncAt, d.LastReceiptSeq, d.LastShiftSeq, d.LastCashSeq, d.TrustedDeviceId, d.AuthoritySerial, hasOpenShift, d.EtaSerial,
        d.EtaModel, d.EtaOsVersion, d.EtaState, d.EtaActivatedAt, d.HeartbeatAt, d.PendingReceipts, d.OldestPendingIssuedAt);

    public async Task ApplyReasonAsync(CashReason reason, SaveCashReasonRequest r, CancellationToken ct)
    {
        var code = PosText.Required(r.Code, 30, "code").ToUpperInvariant();
        _ = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.Validation("companyId", OrganizationErrorCodes.CompanyNotFound);
        if (await db.CashReasons.AnyAsync(x => x.CompanyId == r.CompanyId && x.Code == code && x.Id != reason.Id, ct))
        {
            throw ApiException.Conflict(PosErrorCodes.DuplicateCode, details: new { code });
        }

        if (r.CounterKind == CashCounterKind.TreasuryAccount)
        {
            var account = await treasury.FindAsync(r.CounterAccountId, ct);
            if (account is not { IsActive: true } || account.CompanyId != r.CompanyId)
            {
                throw ApiException.Validation("counterAccountId", PosErrorCodes.InvalidCashReason);
            }
        }
        else
        {
            var account = await ledger.FindAccountAsync(r.CounterAccountId, ct);
            if (account is null || account.CompanyId != r.CompanyId || account.IsGroup || account.IsControl || !account.IsActive)
            {
                throw ApiException.Validation("counterAccountId", PosErrorCodes.InvalidCashReason);
            }
        }

        reason.Code = code;
        reason.NameAr = PosText.Required(r.NameAr, 200, "nameAr");
        reason.NameEn = PosText.Trim(r.NameEn, 200) ?? reason.NameAr;
        reason.CompanyId = r.CompanyId;
        reason.Direction = r.Direction;
        reason.CounterKind = r.CounterKind;
        reason.CounterAccountId = r.CounterAccountId;
        reason.IsActive = r.IsActive;
    }

    public static CashReasonDto ToDto(CashReason r) => new(r.Id, r.Code, r.NameAr, r.NameEn, r.CompanyId, r.Direction, r.CounterKind, r.CounterAccountId, r.IsActive,
        Convert.ToBase64String(r.RowVersion));
}
