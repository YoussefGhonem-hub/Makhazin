using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Application;

public sealed record DelegationDto(Guid Id, Guid FromUserId, string? FromUserName, Guid ToUserId, string? ToUserName, DateTimeOffset StartsAt, DateTimeOffset EndsAt,
    string? DocumentTypeKey, string? Reason, DateTimeOffset? RevokedAt, bool IsActive);

/// <param name="FromUserId">The approver handing over (the current user when omitted).</param>
/// <param name="StartsAt">When the delegation starts (now when omitted).</param>
public sealed record CreateDelegationRequest(Guid ToUserId, DateTimeOffset EndsAt, DateTimeOffset? StartsAt = null, Guid? FromUserId = null,
    string? DocumentTypeKey = null, string? Reason = null);

public sealed class CreateDelegationRequestValidator : AbstractValidator<CreateDelegationRequest>
{
    public CreateDelegationRequestValidator()
    {
        RuleFor(x => x.ToUserId).NotEmpty();
        RuleFor(x => x.Reason).MaximumLength(500);
        RuleFor(x => x.EndsAt).Must((r, end) => end > (r.StartsAt ?? DateTimeOffset.MinValue)).WithErrorCode("ENDS_BEFORE_START");
    }
}

/// <summary>Temporary delegation of approvals (P3, SPEC §4.1). Changes are audited.</summary>
public sealed class DelegationService(
    CoreDbContext db,
    ApprovalEngine engine,
    DocumentRegistry registry,
    ITenantUserDirectory users,
    IPermissionChecker permissions,
    ICurrentUser user,
    IAuditLogger audit,
    TimeProvider time)
{
    private static readonly TimeSpan MaxLength = TimeSpan.FromDays(366);

    public async Task<IReadOnlyList<DelegationDto>> ListAsync(bool all, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var query = db.ApprovalDelegations.AsNoTracking();
        if (!all || !await permissions.HasAsync(Permissions.Key(CoreModule.ApprovalRules, PermissionAction.View), ct))
        {
            query = query.Where(d => d.FromUserId == me || d.ToUserId == me);
        }

        var list = await query.OrderByDescending(d => d.StartsAt).Take(200).ToListAsync(ct);
        var names = await users.DisplayNamesAsync(list.SelectMany(d => new[] { d.FromUserId, d.ToUserId }), ct);
        var now = time.GetUtcNow();
        return list.Select(d => ToDto(d, names, now)).ToList();
    }

    public async Task<DelegationDto> CreateAsync(CreateDelegationRequest request, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var from = request.FromUserId ?? me;
        if (from != me && !await permissions.HasAsync(Permissions.Key(CoreModule.ApprovalRules, PermissionAction.Edit), ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = Permissions.Key(CoreModule.ApprovalRules, PermissionAction.Edit) });
        }

        var now = time.GetUtcNow();
        var starts = request.StartsAt ?? now;
        if (request.ToUserId == from)
        {
            throw ApiException.Validation("toUserId", "SAME_USER");
        }

        if (!await users.IsActiveAsync(request.ToUserId, ct) || !await users.IsActiveAsync(from, ct))
        {
            throw ApiException.Validation("toUserId", "INACTIVE_USER");
        }

        if (request.EndsAt <= now || request.EndsAt <= starts || request.EndsAt - starts > MaxLength)
        {
            throw ApiException.Validation("endsAt", "OUT_OF_RANGE");
        }

        if (request.DocumentTypeKey is { } type && (!registry.IsDocument(type) || !registry.Get(type).SupportsApproval))
        {
            throw ApiException.Validation("documentTypeKey", "UNKNOWN_DOCUMENT_TYPE");
        }

        var delegation = new ApprovalDelegation
        {
            FromUserId = from,
            ToUserId = request.ToUserId,
            StartsAt = starts,
            EndsAt = request.EndsAt,
            DocumentTypeKey = request.DocumentTypeKey,
            Reason = request.Reason?.Trim(),
        };
        db.ApprovalDelegations.Add(delegation);
        var names = await users.DisplayNamesAsync([from, request.ToUserId], ct);
        audit.Log(db, "ApprovalsDelegated", nameof(ApprovalDelegation), delegation.Id.ToString(),
            $"{names.GetValueOrDefault(from)} delegated approvals ({delegation.DocumentTypeKey ?? "all documents"}) to {names.GetValueOrDefault(request.ToUserId)} "
            + $"from {starts:yyyy-MM-dd HH:mm} to {request.EndsAt:yyyy-MM-dd HH:mm} UTC");
        await db.SaveChangesAsync(ct);
        if (delegation.IsActiveAt(now))
        {
            await engine.NotifyDelegateOfPendingAsync(delegation, registry, ct);
        }

        return ToDto(delegation, names, now);
    }

    /// <summary>Ends a delegation early: its approver, its delegate or an approval-rules editor.</summary>
    public async Task RevokeAsync(Guid id, CancellationToken ct)
    {
        var me = user.RequireUserId();
        var delegation = await db.ApprovalDelegations.FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
        if (delegation.FromUserId != me && delegation.ToUserId != me
            && !await permissions.HasAsync(Permissions.Key(CoreModule.ApprovalRules, PermissionAction.Edit), ct))
        {
            throw ApiException.NotFound();
        }

        if (delegation.RevokedAt is null)
        {
            delegation.RevokedAt = time.GetUtcNow();
            delegation.RevokedBy = me;
            audit.Log(db, "DelegationRevoked", nameof(ApprovalDelegation), delegation.Id.ToString(), "Delegation ended early");
            await db.SaveChangesAsync(ct);
        }
    }

    private static DelegationDto ToDto(ApprovalDelegation d, IReadOnlyDictionary<Guid, string> names, DateTimeOffset now) =>
        new(d.Id, d.FromUserId, names.GetValueOrDefault(d.FromUserId), d.ToUserId, names.GetValueOrDefault(d.ToUserId), d.StartsAt, d.EndsAt, d.DocumentTypeKey,
            d.Reason, d.RevokedAt, d.IsActiveAt(now));
}
