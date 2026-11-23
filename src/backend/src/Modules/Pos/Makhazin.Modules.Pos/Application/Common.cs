using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

internal static class PosText
{
    public static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();

    public static string Required(string? value, int max, string field) => Trim(value, max) ?? throw ApiException.Validation(field, "REQUIRED");

    public static decimal Round(decimal value, int decimals = 2) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);

    /// <summary>The local date and time in the company's zone (UTC for an unknown zone).</summary>
    public static DateTimeOffset Local(DateTimeOffset instant, string? timeZone)
    {
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                return TimeZoneInfo.ConvertTime(instant, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return instant.ToUniversalTime();
    }

    public static DateOnly Date(DateTimeOffset instant, string? timeZone) => DateOnly.FromDateTime(Local(instant, timeZone).DateTime);

    public static string? Flags(IEnumerable<string> flags) => flags.Distinct(StringComparer.Ordinal).ToList() is { Count: > 0 } list ? string.Join(',', list) : null;

    public static string Join(params string?[] parts) => string.Join(" ", parts.Where(p => !string.IsNullOrWhiteSpace(p)));

    /// <summary>
    /// The hash of a sync item's content: its kind and payload as canonical JSON (properties in order, numbers written without trailing zeros),
    /// so a resend of the same content matches whatever the client's formatting.
    /// </summary>
    public static string Hash(PosSyncKind kind, object? payload)
    {
        var node = JsonSerializer.SerializeToNode(payload, PosJson.Options);
        var text = $"{kind}:{Canonical(node)}";
        return Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
    }

    private static string Canonical(JsonNode? node) => node switch
    {
        null => "null",
        JsonObject o => "{" + string.Join(",", o.OrderBy(p => p.Key, StringComparer.Ordinal).Select(p => $"\"{p.Key}\":{Canonical(p.Value)}")) + "}",
        JsonArray a => "[" + string.Join(",", a.Select(Canonical)) + "]",
        JsonValue v when v.TryGetValue<decimal>(out var d) => (d / 1.000000000000000000000000000000000m).ToString(CultureInfo.InvariantCulture),
        _ => node.ToJsonString(),
    };
}

internal static class PosJson
{
    public static readonly JsonSerializerOptions Options = new(JsonSerializerDefaults.Web) { Converters = { new System.Text.Json.Serialization.JsonStringEnumConverter() } };
}

/// <summary>
/// The data scope of the point of sale (SPEC §4.1): the branches of the user, and for a cashier ("ورديته بس") only their own shifts, receipts and
/// cash movements — anyone without <see cref="PosPermissions.AllShifts"/> sees what they made.
/// </summary>
public sealed class PosAccess(IPermissionChecker permissions, IDataScopeProvider scopes, ICurrentUser user)
{
    private bool? _all;

    public Guid UserId => user.UserId ?? Guid.Empty;

    public async Task<bool> HasAsync(string permission, CancellationToken ct) => user.IsSystem || await permissions.HasAsync(permission, ct);

    public async Task DemandAsync(string permission, CancellationToken ct)
    {
        if (!await HasAsync(permission, ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission });
        }
    }

    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    public async Task EnsureBranchAsync(Guid branchId, CancellationToken ct)
    {
        if (!user.IsSystem && !(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }
    }

    public async Task<bool> SeesAllShiftsAsync(CancellationToken ct) => _all ??= await HasAsync(PosPermissions.AllShifts, ct);

    public async Task<IQueryable<Shift>> ShiftsAsync(IQueryable<Shift> query, CancellationToken ct)
    {
        query = await BranchesAsync(query, s => s.BranchId, ct);
        var me = UserId;
        return await SeesAllShiftsAsync(ct) ? query : query.Where(s => s.CashierId == me);
    }

    public async Task<IQueryable<Receipt>> ReceiptsAsync(IQueryable<Receipt> query, CancellationToken ct)
    {
        query = await BranchesAsync(query, r => r.BranchId, ct);
        var me = UserId;
        return await SeesAllShiftsAsync(ct) ? query : query.Where(r => r.CashierId == me);
    }

    public async Task<IQueryable<CashMovement>> CashMovementsAsync(IQueryable<CashMovement> query, CancellationToken ct)
    {
        query = await BranchesAsync(query, m => m.BranchId, ct);
        var me = UserId;
        return await SeesAllShiftsAsync(ct) ? query : query.Where(m => m.CashierId == me);
    }

    public async Task<IQueryable<T>> BranchesAsync<T>(IQueryable<T> query, System.Linq.Expressions.Expression<Func<T, Guid>> branchOf, CancellationToken ct)
    {
        if (user.IsSystem)
        {
            return query;
        }

        var scope = await scopes.GetAsync(ct);
        if (scope.AllBranches)
        {
            return query;
        }

        var branches = scope.BranchIds.ToList();
        var parameter = branchOf.Parameters[0];
        var contains = System.Linq.Expressions.Expression.Call(typeof(Enumerable), nameof(Enumerable.Contains), [typeof(Guid)],
            System.Linq.Expressions.Expression.Constant(branches), branchOf.Body);
        return query.Where(System.Linq.Expressions.Expression.Lambda<Func<T, bool>>(contains, parameter));
    }
}

/// <summary>A company's settings (the defaults until saved), cached for the scope.</summary>
public sealed class PosSettingsService(PosDbContext db)
{
    private readonly Dictionary<Guid, PosSettings> _cache = [];

    public async Task<PosSettings> GetAsync(Guid companyId, CancellationToken ct)
    {
        if (!_cache.TryGetValue(companyId, out var settings))
        {
            settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new PosSettings { CompanyId = companyId };
            _cache[companyId] = settings;
        }

        return settings;
    }

    public void Forget(Guid companyId) => _cache.Remove(companyId);
}

/// <summary>Supervisor PINs (PBKDF2-SHA256, 100k iterations, a 16-byte salt). Five wrong PINs lock it for 15 minutes.</summary>
public sealed class PinService(PosDbContext db, TimeProvider time)
{
    public const int MaxAttempts = 5;

    public static bool IsValidPin(string? pin) => pin is { Length: >= 4 and <= 8 } && pin.All(char.IsAsciiDigit);

    public async Task SetAsync(Guid userId, string pin, CancellationToken ct)
    {
        if (!IsValidPin(pin))
        {
            throw ApiException.Validation("pin", PosErrorCodes.PinInvalid);
        }

        var salt = RandomNumberGenerator.GetBytes(16);
        var row = await db.Pins.FirstOrDefaultAsync(p => p.UserId == userId, ct);
        if (row is null)
        {
            row = new PosPin { UserId = userId };
            db.Pins.Add(row);
        }

        row.Salt = Convert.ToBase64String(salt);
        row.Hash = Convert.ToBase64String(Derive(pin, salt));
        row.FailedAttempts = 0;
        row.LockedUntil = null;
        await db.SaveChangesAsync(ct);
    }

    /// <summary>Whether the PIN is the user's. With <paramref name="countFailure"/> (a PIN typed now, online) a wrong one counts towards the lock.</summary>
    public async Task<bool> VerifyAsync(Guid userId, string? pin, bool countFailure, CancellationToken ct)
    {
        var row = await db.Pins.FirstOrDefaultAsync(p => p.UserId == userId, ct);
        if (row is null || string.IsNullOrEmpty(pin) || (countFailure && row.LockedUntil > time.GetUtcNow()))
        {
            return false;
        }

        var ok = CryptographicOperations.FixedTimeEquals(Derive(pin, Convert.FromBase64String(row.Salt)), Convert.FromBase64String(row.Hash));
        if (countFailure)
        {
            row.FailedAttempts = ok ? 0 : row.FailedAttempts + 1;
            row.LockedUntil = row.FailedAttempts >= MaxAttempts ? time.GetUtcNow().AddMinutes(15) : row.LockedUntil;
            await db.SaveChangesAsync(ct);
        }

        return ok;
    }

    public Task<bool> HasPinAsync(Guid userId, CancellationToken ct) => db.Pins.AnyAsync(p => p.UserId == userId, ct);

    private static byte[] Derive(string pin, byte[] salt) => Rfc2898DeriveBytes.Pbkdf2(Encoding.UTF8.GetBytes(pin), salt, 100_000, HashAlgorithmName.SHA256, 32);
}

/// <summary>A supervisor's approval at the till, checked: their PIN, <see cref="PosPermissions.Override"/>, the permission the act needs, their branch and their own limit.</summary>
public sealed record OverrideCheck(bool Given, bool Valid, Guid? SupervisorId, string? Reason)
{
    public static readonly OverrideCheck None = new(false, false, null, null);
}

public sealed class OverrideVerifier(PinService pins, IUserPermissions permissions, IRoleLimits limits, ITenantUserDirectory users)
{
    /// <param name="permission">What the act itself needs (<c>pos.returns.create</c>), or null.</param>
    /// <param name="withinLimit">The supervisor's own limit allows it (a discount, a payout), or null for no limit.</param>
    public async Task<OverrideCheck> CheckAsync(Guid? supervisorId, string? pin, Guid branchId, string? permission, Func<UserLimits, bool>? withinLimit,
        string? limitPermission, bool countFailure, CancellationToken ct)
    {
        if (supervisorId is not { } id)
        {
            return OverrideCheck.None;
        }

        if (!await users.IsActiveAsync(id, ct))
        {
            return new OverrideCheck(true, false, id, "inactive");
        }

        if (!await pins.VerifyAsync(id, pin, countFailure, ct))
        {
            return new OverrideCheck(true, false, id, "pin");
        }

        var granted = await permissions.EffectiveAsync(id, ct);
        if (!granted.Contains(PosPermissions.Override) || (permission is not null && !granted.Contains(permission)))
        {
            return new OverrideCheck(true, false, id, "permission");
        }

        if (!await users.CanAccessBranchAsync(id, branchId, ct))
        {
            return new OverrideCheck(true, false, id, "branch");
        }

        if (withinLimit is not null && !withinLimit(await limits.ForUserAsync(id, ct)) && (limitPermission is null || !granted.Contains(limitPermission)))
        {
            return new OverrideCheck(true, false, id, "limit");
        }

        return new OverrideCheck(true, true, id, null);
    }
}

/// <summary>How a tender's treasury movement is booked: cash in a box; a card or a transfer in a bank (P7 rules the method by the account's kind).</summary>
internal static class PosMethods
{
    public static PaymentMethod For(PosPaymentKind kind, TreasuryAccountKind account) => account == TreasuryAccountKind.CashBox
        ? PaymentMethod.Cash
        : kind == PosPaymentKind.Card ? PaymentMethod.Card : PaymentMethod.BankTransfer;
}
