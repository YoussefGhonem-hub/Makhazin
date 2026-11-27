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
/// The contract holds documents for their own module; users hold an open item from the partner screens (<see cref="PaymentHold.IsManual"/>),
/// and neither releases the other's.
/// </summary>
public sealed class PaymentHoldService(PartnersDbContext db, TenantDatabase database, ICurrentUser user, TimeProvider time) : IPaymentHolds
{
    public Task<PaymentHoldInfo> PlaceAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", "REQUIRED");
        }

        var active = await db.PaymentHolds.FirstOrDefaultAsync(h => h.SourceType == sourceType && h.SourceId == sourceId && !h.IsManual && h.ReleasedAt == null, ct);
        if (active is not null)
        {
            return active.ToInfo();
        }

        var item = await db.LedgerEntries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId && e.ReversalOfEntryId == null)
                       .OrderBy(e => e.EntryNumber).FirstOrDefaultAsync(ct)
                   ?? throw ApiException.NotFound(PartnersErrorCodes.ItemsNotFound);
        var hold = NewHold(item, reason, manual: false);
        db.PaymentHolds.Add(hold);
        await db.SaveChangesAsync(ct);
        return hold.ToInfo();
    }, ct: ct);

    /// <summary>A user holds an open item: its document is neither paid nor matched until the hold is released (idempotent).</summary>
    public Task PlaceManualAsync(PartnerLedgerEntry item, string reason, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        if (!item.IsOpen)
        {
            throw ApiException.Conflict(PartnersErrorCodes.EntryClosed);
        }

        if (await db.PaymentHolds.AnyAsync(h => h.SourceType == item.SourceType && h.SourceId == item.SourceId && h.IsManual && h.ReleasedAt == null, ct))
        {
            return;
        }

        db.PaymentHolds.Add(NewHold(item, reason, manual: true));
        await db.SaveChangesAsync(ct);
    }, ct);

    /// <summary>Releases the hold users placed on the item. A document's own hold (three-way match) is released on the document.</summary>
    public Task ReleaseManualAsync(PartnerLedgerEntry item, string reason, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var active = await db.PaymentHolds.Where(h => h.SourceType == item.SourceType && h.SourceId == item.SourceId && h.ReleasedAt == null).ToListAsync(ct);
        var hold = active.FirstOrDefault(h => h.IsManual);
        if (hold is null)
        {
            throw active.Count == 0
                ? ApiException.Conflict(PartnersErrorCodes.NotOnHold)
                : ApiException.Conflict(PartnersErrorCodes.HoldOfDocument, details: new { source = item.SourceType, sourceId = item.SourceId, number = item.SourceNumber });
        }

        Release(hold, reason);
        await db.SaveChangesAsync(ct);
    }, ct);

    public Task<PaymentHoldInfo?> ReleaseAsync(string sourceType, Guid sourceId, string reason, CancellationToken ct = default) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", "REQUIRED");
        }

        var hold = await db.PaymentHolds.FirstOrDefaultAsync(h => h.SourceType == sourceType && h.SourceId == sourceId && !h.IsManual && h.ReleasedAt == null, ct);
        if (hold is null)
        {
            return null;
        }

        Release(hold, reason);
        await db.SaveChangesAsync(ct);
        return (PaymentHoldInfo?)hold.ToInfo();
    }, ct: ct);

    public async Task<IReadOnlyList<PaymentHoldInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.PaymentHolds.AsNoTracking().Where(h => h.SourceType == sourceType && h.SourceId == sourceId).ToListAsync(ct))
        .OrderBy(h => h.ReleasedAt is null ? 0 : 1).ThenByDescending(h => h.PlacedAt).Select(h => h.ToInfo()).ToList();

    private PaymentHold NewHold(PartnerLedgerEntry item, string reason, bool manual) => new()
    {
        CompanyId = item.CompanyId, PartnerId = item.PartnerId, SourceType = item.SourceType, SourceId = item.SourceId, SourceNumber = item.SourceNumber,
        IsManual = manual, Reason = Trim(reason), PlacedAt = time.GetUtcNow(), PlacedBy = user.UserId,
    };

    private void Release(PaymentHold hold, string reason)
    {
        hold.ReleasedAt = time.GetUtcNow();
        hold.ReleasedBy = user.UserId;
        hold.ReleaseReason = Trim(reason);
    }

    private static string Trim(string reason) => reason.Trim().Length > 500 ? reason.Trim()[..500] : reason.Trim();
}
