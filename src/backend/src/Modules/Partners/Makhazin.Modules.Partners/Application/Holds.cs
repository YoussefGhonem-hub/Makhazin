using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Partners.Application;

/// <summary>
/// Payment holds (P11, ADR 0013): a source document's items stay out of every settlement while its hold is active. The subledger refuses
/// <see cref="IPartnerLedger.SettleAsync"/> on them and skips them in oldest-first application and suggestions; every change is audited.
/// </summary>
internal sealed class PaymentHoldService(PartnersDbContext db, TenantDatabase database, ICurrentUser user, TimeProvider time) : IPaymentHolds
{
    public Task<PaymentHoldInfo> PlaceAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", "REQUIRED");
        }

        var active = await db.PaymentHolds.FirstOrDefaultAsync(h => h.SourceType == sourceType && h.SourceId == sourceId && h.ReleasedAt == null, ct);
        if (active is not null)
        {
            return active.ToInfo();
        }

        var item = await db.LedgerEntries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId && e.ReversalOfEntryId == null)
                       .OrderBy(e => e.EntryNumber).FirstOrDefaultAsync(ct)
                   ?? throw ApiException.NotFound(PartnersErrorCodes.ItemsNotFound);
        var hold = new PaymentHold
        {
            CompanyId = item.CompanyId, PartnerId = item.PartnerId, SourceType = sourceType, SourceId = sourceId, SourceNumber = item.SourceNumber,
            Reason = reason.Trim().Length > 500 ? reason.Trim()[..500] : reason.Trim(), PlacedAt = time.GetUtcNow(), PlacedBy = user.UserId,
        };
        db.PaymentHolds.Add(hold);
        await db.SaveChangesAsync(ct);
        return hold.ToInfo();
    }, ct: ct);

    public Task<PaymentHoldInfo?> ReleaseAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", "REQUIRED");
        }

        var hold = await db.PaymentHolds.FirstOrDefaultAsync(h => h.SourceType == sourceType && h.SourceId == sourceId && h.ReleasedAt == null, ct);
        if (hold is null)
        {
            return null;
        }

        hold.ReleasedAt = time.GetUtcNow();
        hold.ReleasedBy = user.UserId;
        hold.ReleaseReason = reason.Trim().Length > 500 ? reason.Trim()[..500] : reason.Trim();
        await db.SaveChangesAsync(ct);
        return (PaymentHoldInfo?)hold.ToInfo();
    }, ct: ct);

    public async Task<IReadOnlyList<PaymentHoldInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.PaymentHolds.AsNoTracking().Where(h => h.SourceType == sourceType && h.SourceId == sourceId).ToListAsync(ct))
        .OrderBy(h => h.ReleasedAt is null ? 0 : 1).ThenByDescending(h => h.PlacedAt).Select(h => h.ToInfo()).ToList();
}
