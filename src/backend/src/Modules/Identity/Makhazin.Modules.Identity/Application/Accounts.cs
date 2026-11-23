using System.Collections.Concurrent;
using System.Text.RegularExpressions;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace Makhazin.Modules.Identity.Application;

internal static partial class Phones
{
    [GeneratedRegex(@"[^\d+]")]
    private static partial Regex NotDigit();

    /// <summary>Keeps digits and a leading +, so the same number always matches.</summary>
    public static string? Normalize(string? phone)
    {
        if (string.IsNullOrWhiteSpace(phone))
        {
            return null;
        }

        var cleaned = NotDigit().Replace(phone.Trim(), "");
        return cleaned.Length == 0 ? null : cleaned;
    }
}

internal static class IdentityResults
{
    /// <summary>Turns ASP.NET Core Identity errors into Makhazin error codes.</summary>
    public static void ThrowIfFailed(IdentityResult result)
    {
        if (result.Succeeded)
        {
            return;
        }

        var codes = result.Errors.Select(e => e.Code).ToList();
        if (codes.Any(c => c is "DuplicateEmail" or "DuplicateUserName"))
        {
            throw ApiException.Conflict(IdentityErrorCodes.EmailTaken);
        }

        if (codes.Any(c => c.StartsWith("Password", StringComparison.Ordinal)))
        {
            throw ApiException.Validation(new Dictionary<string, string[]> { ["password"] = [IdentityErrorCodes.PasswordTooWeak, .. codes] });
        }

        if (codes.Contains("InvalidToken"))
        {
            throw ApiException.BadRequest(IdentityErrorCodes.InvalidToken);
        }

        throw ApiException.BadRequest("IDENTITY_ERROR", string.Join("; ", result.Errors.Select(e => e.Description)));
    }
}

internal sealed class UserAccounts(UserManager<User> users, IdentityDbContext db, TimeProvider time) : IUserAccounts
{
    public async Task<Guid> CreateAsync(NewUser request, CancellationToken ct = default)
    {
        var phone = Phones.Normalize(request.Phone);
        if (phone is not null && await db.Users.AnyAsync(u => u.PhoneNumber == phone, ct))
        {
            throw ApiException.Conflict(IdentityErrorCodes.PhoneTaken);
        }

        var user = new User
        {
            UserName = request.Email.Trim(),
            Email = request.Email.Trim(),
            EmailConfirmed = true,
            PhoneNumber = phone,
            DisplayName = request.DisplayName.Trim(),
            Locale = request.Locale,
            CreatedAt = time.GetUtcNow(),
        };
        IdentityResults.ThrowIfFailed(await users.CreateAsync(user, request.Password));
        return user.Id;
    }

    public async Task<UserSummary?> FindAsync(Guid userId, CancellationToken ct = default) =>
        await db.Users.AsNoTracking().Where(u => u.Id == userId)
            .Select(u => new UserSummary(u.Id, u.DisplayName, u.Email!, u.PhoneNumber, u.Status == UserStatus.Active))
            .FirstOrDefaultAsync(ct);

    public async Task<IReadOnlyDictionary<Guid, UserSummary>> FindManyAsync(IEnumerable<Guid> userIds, CancellationToken ct = default)
    {
        var ids = userIds.Distinct().ToList();
        return await db.Users.AsNoTracking().Where(u => ids.Contains(u.Id))
            .Select(u => new UserSummary(u.Id, u.DisplayName, u.Email!, u.PhoneNumber, u.Status == UserStatus.Active))
            .ToDictionaryAsync(u => u.Id, ct);
    }
}

internal sealed class TenantMemberships(IdentityDbContext db, TimeProvider time) : ITenantMemberships
{
    public async Task AddOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default)
    {
        db.Memberships.Add(new Membership { TenantId = tenantId, UserId = userId, IsOwner = true, JoinedAt = time.GetUtcNow() });
        await db.SaveChangesAsync(ct);
    }

    public Task<int> CountBillableAsync(Guid tenantId, CancellationToken ct = default) =>
        db.Memberships.CountAsync(m => m.TenantId == tenantId && m.Status == MembershipStatus.Active && m.Kind == MembershipKind.Member, ct);

    public async Task<DateTimeOffset?> LastActivityAsync(Guid tenantId, CancellationToken ct = default) =>
        await db.Sessions.Where(s => s.TenantId == tenantId && !s.IsSupport).MaxAsync(s => (DateTimeOffset?)s.LastSeenAt, ct);

    public Task<bool> IsOwnerAsync(Guid tenantId, Guid userId, CancellationToken ct = default) =>
        db.Memberships.AnyAsync(m => m.TenantId == tenantId && m.UserId == userId && m.IsOwner, ct);

    public async Task<IReadOnlyList<Guid>> ActiveMemberIdsAsync(Guid tenantId, CancellationToken ct = default) =>
        await db.Memberships.Where(m => m.TenantId == tenantId && m.Status == MembershipStatus.Active).Select(m => m.UserId).ToListAsync(ct);
}

