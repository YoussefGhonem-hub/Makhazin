using System.Security.Cryptography;
using System.Text;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

/// <param name="PosModelFramework">What the device reports as the ETA's <c>posmodelframework</c> (the PWA and its browser), and <paramref name="PosOsVersion"/> its <c>pososversion</c>.</param>
public sealed record RegisterDeviceRequest(string Name, string? AuthoritySerial = null, string? PosModelFramework = null, string? PosOsVersion = null);

/// <summary>A registered device and its key: the key is shown once (the PWA keeps it with the device id and sends both with every device call).</summary>
public sealed record RegisteredDeviceDto(DeviceDto Device, string DeviceKey, DeviceNumbersDto Numbers);

/// <param name="AcceptUntil">Items the device made (by its clock) up to this time still sync; null: up to now.</param>
public sealed record RevokeDeviceRequest(string Reason, DateTimeOffset? AcceptUntil = null);

/// <summary>A device's number series: its prefix, and the next number of each kind the server has seen (the till continues from the higher one).</summary>
public sealed record DeviceNumbersDto(string Prefix, long NextReceipt, long NextShift, long NextCashMovement, string ReceiptFormat, string ShiftFormat, string CashMovementFormat);

/// <summary>The device a call comes from, authenticated by its key, with its terminal and company.</summary>
public sealed record DeviceContext(Device Device, Terminal Terminal, CompanyInfo Company);

/// <summary>
/// Devices (ADR 0015 §2): registered to a terminal by a manager with <c>pos.terminals.edit</c>, on a trusted device of the branch when the
/// terminal requires it; a key (shown once, kept hashed) authenticates every device call (headers <c>X-Pos-Device</c> and <c>X-Pos-Key</c>);
/// a revoked device's calls are refused except the sync of items made before its accept-until time.
/// </summary>
public sealed class DeviceService(
    PosDbContext db,
    PosAccess access,
    IOrganizationDirectory organization,
    ITrustedDevices trusted,
    ICurrentUser user,
    TenantDatabase database,
    TimeProvider time)
{
    public const string DeviceHeader = "X-Pos-Device";
    public const string KeyHeader = "X-Pos-Key";
    public const int MaxDevicesPerTerminal = 99;

    public static DeviceNumbersDto Numbers(Device d) => new(d.Code, d.LastReceiptSeq + 1, d.LastShiftSeq + 1, d.LastCashSeq + 1,
        DeviceNumbering.Format(d.Code, PosNumberKind.Receipt, 1).Replace("000001", "{seq:000000}", StringComparison.Ordinal),
        DeviceNumbering.Format(d.Code, PosNumberKind.Shift, 1).Replace("S0001", "S{seq:0000}", StringComparison.Ordinal),
        DeviceNumbering.Format(d.Code, PosNumberKind.CashMovement, 1).Replace("C0001", "C{seq:0000}", StringComparison.Ordinal));

    public async Task<RegisteredDeviceDto> RegisterAsync(Guid terminalId, RegisterDeviceRequest r, CancellationToken ct)
    {
        var key = Base64Url(RandomNumberGenerator.GetBytes(32));
        var device = await database.InTransactionAsync(async () =>
        {
            var terminal = await db.Terminals.FirstOrDefaultAsync(t => t.Id == terminalId, ct) ?? throw ApiException.NotFound(PosErrorCodes.TerminalNotFound);
            await access.EnsureBranchAsync(terminal.BranchId, ct);
            if (!terminal.IsActive)
            {
                throw ApiException.Conflict(PosErrorCodes.TerminalInactive);
            }

            Guid? trustedId = null;
            if (terminal.RequiresTrustedDevice)
            {
                trustedId = (await TrustedAsync(terminal, null, ct)).Id;
            }

            await LockAsync($"pos.terminal:{terminal.Id:N}", ct);
            var sequence = (await db.Devices.Where(d => d.TerminalId == terminal.Id).MaxAsync(d => (int?)d.Sequence, ct) ?? 0) + 1;
            if (sequence > MaxDevicesPerTerminal)
            {
                throw ApiException.Conflict(PosErrorCodes.TooManyDevices);
            }

            var now = time.GetUtcNow();
            var row = new Device
            {
                TerminalId = terminal.Id, Sequence = sequence, Code = DeviceNumbering.Prefix(terminal.Code, sequence), Name = PosText.Required(r.Name, 200, "name"),
                KeyHash = HashKey(key), TrustedDeviceId = trustedId, AuthoritySerial = PosText.Trim(r.AuthoritySerial, 100), RegisteredAt = now, RegisteredBy = user.UserId,
                EtaSerial = await NewEtaSerialAsync(ct), EtaModel = PosText.Trim(r.PosModelFramework, 100), EtaOsVersion = PosText.Trim(r.PosOsVersion, 100),
            };
            db.Devices.Add(row);
            await db.SaveChangesAsync(ct);
            return row;
        }, ct: ct);
        return new RegisteredDeviceDto(PosSetupService.ToDto(device, false), key, Numbers(device));
    }

    public async Task<DeviceDto> RevokeAsync(Guid deviceId, RevokeDeviceRequest r, CancellationToken ct)
    {
        var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == deviceId, ct) ?? throw ApiException.NotFound(PosErrorCodes.DeviceNotFound);
        var terminal = await db.Terminals.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == device.TerminalId, ct);
        await access.EnsureBranchAsync(terminal.BranchId, ct);
        var now = time.GetUtcNow();
        device.RevokedAt ??= now;
        device.RevokedBy ??= user.UserId;
        device.RevokeReason = PosText.Required(r.Reason, 500, "reason");
        device.AcceptUntil = r.AcceptUntil is { } until && until < now ? until : now;

        // The ETA POS goes with it: deactivated, its serial kept (never reused; another device gets another serial).
        device.EtaState = EtaPosState.Deactivated;
        device.EtaDeactivatedAt ??= now;
        await db.SaveChangesAsync(ct);
        return PosSetupService.ToDto(device, await db.Shifts.AnyAsync(s => s.DeviceId == device.Id && s.Status == PosShiftStatus.Open, ct));
    }

    /// <summary>
    /// Marks the device's ETA POS active (D11): an administrator does it once the POS is activated on the ETA portal; P44 will do it through the
    /// ETA's Authenticate POS call. A revoked device cannot be activated again (its serial is retired).
    /// </summary>
    public async Task<DeviceDto> ActivateEtaAsync(Guid deviceId, CancellationToken ct)
    {
        var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == deviceId, ct) ?? throw ApiException.NotFound(PosErrorCodes.DeviceNotFound);
        var terminal = await db.Terminals.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == device.TerminalId, ct);
        await access.EnsureBranchAsync(terminal.BranchId, ct);
        if (device.IsRevoked)
        {
            throw ApiException.Conflict(PosErrorCodes.DeviceRevoked, details: new { device.RevokedAt, device.EtaSerial });
        }

        if (device.EtaState != EtaPosState.Active)
        {
            device.EtaState = EtaPosState.Active;
            device.EtaActivatedAt = time.GetUtcNow();
            device.EtaActivatedBy = user.UserId;
            await db.SaveChangesAsync(ct);
        }

        return PosSetupService.ToDto(device, await db.Shifts.AnyAsync(s => s.DeviceId == device.Id && s.Status == PosShiftStatus.Open, ct));
    }

    /// <summary>The device's heartbeat (D11): its queue and its model / OS; answers the server time, the deadline level of its oldest receipt and its chain head.</summary>
    public async Task<DeviceHeartbeatResponse> HeartbeatAsync(DeviceContext device, DeviceHeartbeatRequest r, CancellationToken ct)
    {
        var now = time.GetUtcNow();
        var queue = new PosQueueStatus(r.Pending, r.OldestIssuedAt);
        await EReceiptProcessor.QueueAsync(db, device.Device.Id, queue, now, PosText.Trim(r.PosModelFramework, 100), PosText.Trim(r.PosOsVersion, 100), ct);
        var oldest = r.Pending > 0 ? r.OldestIssuedAt : null;
        return new DeviceHeartbeatResponse(now, device.Device.IsRevoked, device.Device.EtaSerial, device.Device.EtaState,
            oldest is { } o ? EtaReceiptDeadlines.AlertLevel(o, now) : 0, oldest is { } due ? EtaReceiptDeadlines.SubmitBy(due) : null,
            await EReceiptProcessor.ChainHeadAsync(db, device.Device.Id, ct));
    }

    /// <summary>A new ETA POS serial: <c>MKZ-</c> and 16 random hex digits, unique in the tenant (a revoked device keeps its own).</summary>
    private async Task<string> NewEtaSerialAsync(CancellationToken ct)
    {
        for (var attempt = 0; ; attempt++)
        {
            var serial = "MKZ-" + Convert.ToHexString(RandomNumberGenerator.GetBytes(8));
            if (attempt >= 4 || !await db.Devices.AnyAsync(d => d.EtaSerial == serial, ct))
            {
                return serial;
            }
        }
    }

    /// <summary>
    /// The device of a device call: its id and key from the headers, its terminal active and in the user's branches, the trusted device when the
    /// terminal requires one. A revoked device passes only for the sync (<paramref name="allowRevoked"/>), which checks each item's time.
    /// </summary>
    public async Task<DeviceContext> ResolveAsync(HttpRequest request, bool allowRevoked, CancellationToken ct)
    {
        if (!Guid.TryParse(request.Headers[DeviceHeader].ToString(), out var deviceId) || string.IsNullOrWhiteSpace(request.Headers[KeyHeader].ToString()))
        {
            throw ApiException.BadRequest(PosErrorCodes.DeviceRequired);
        }

        var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == deviceId, ct) ?? throw new ApiException(403, PosErrorCodes.DeviceNotFound);
        var given = Encoding.ASCII.GetBytes(HashKey(request.Headers[KeyHeader].ToString().Trim()));
        if (!CryptographicOperations.FixedTimeEquals(given, Encoding.ASCII.GetBytes(device.KeyHash)))
        {
            throw new ApiException(403, PosErrorCodes.DeviceKeyInvalid);
        }

        if (device.IsRevoked && !allowRevoked)
        {
            throw new ApiException(403, PosErrorCodes.DeviceRevoked, details: new { device.RevokedAt, device.AcceptUntil });
        }

        var terminal = await db.Terminals.AsNoTracking().Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete])
            .FirstAsync(t => t.Id == device.TerminalId, ct);
        if (!terminal.IsActive || terminal.DeletedAt is not null)
        {
            throw new ApiException(403, PosErrorCodes.TerminalInactive);
        }

        await access.EnsureBranchAsync(terminal.BranchId, ct);
        if (terminal.RequiresTrustedDevice)
        {
            await TrustedAsync(terminal, device.TrustedDeviceId, ct);
        }

        var company = await organization.FindCompanyAsync(terminal.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var now = time.GetUtcNow();
        await db.Devices.Where(d => d.Id == device.Id).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastSeenAt, now), ct);
        device.LastSeenAt = now;
        db.Entry(device).State = EntityState.Detached;
        return new DeviceContext(device, terminal, company);
    }

    /// <summary>The trusted device of the session: one of the terminal's branch, and the one the POS device was registered on when it was.</summary>
    private async Task<TrustedDeviceInfo> TrustedAsync(Terminal terminal, Guid? boundTo, CancellationToken ct)
    {
        var current = await trusted.CurrentAsync(ct);
        if (current is null || current.BranchId != terminal.BranchId || (boundTo is { } bound && bound != current.Id))
        {
            throw new ApiException(403, PosErrorCodes.TrustedDeviceRequired, details: new { terminal = terminal.Code, branchId = terminal.BranchId });
        }

        return current;
    }

    private Task LockAsync(string resource, CancellationToken ct) => PosLocks.AcquireAsync(db, resource, ct);

    public static string HashKey(string key) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(key)));

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}

/// <summary>
/// A device's highest numbers and its last sync, moved forward with one statement each (never back, whoever writes first): a device sending
/// the same batch twice at once must not lose a number.
/// </summary>
internal static class DeviceCounters
{
    public static Task ReceiptAsync(PosDbContext db, Guid deviceId, long sequence, CancellationToken ct) =>
        db.Devices.Where(d => d.Id == deviceId && d.LastReceiptSeq < sequence).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastReceiptSeq, sequence), ct);

    public static Task ShiftAsync(PosDbContext db, Guid deviceId, long sequence, CancellationToken ct) =>
        db.Devices.Where(d => d.Id == deviceId && d.LastShiftSeq < sequence).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastShiftSeq, sequence), ct);

    public static Task CashAsync(PosDbContext db, Guid deviceId, long sequence, CancellationToken ct) =>
        db.Devices.Where(d => d.Id == deviceId && d.LastCashSeq < sequence).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastCashSeq, sequence), ct);

    public static Task SyncedAsync(PosDbContext db, Guid deviceId, DateTimeOffset at, CancellationToken ct) =>
        db.Devices.Where(d => d.Id == deviceId).ExecuteUpdateAsync(s => s.SetProperty(d => d.LastSyncAt, at), ct);
}

internal static class PosLocks
{
    /// <summary>An exclusive application lock held until the transaction ends (the caller must be in one).</summary>
    public static Task AcquireAsync(DbContext db, string resource, CancellationToken ct) =>
        db.Database.ExecuteSqlRawAsync(
            "DECLARE @r int; EXEC @r = sp_getapplock @Resource = {0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000; " +
            "IF @r < 0 THROW 51000, 'The point-of-sale lock is busy.', 1;", [resource], ct);
}
