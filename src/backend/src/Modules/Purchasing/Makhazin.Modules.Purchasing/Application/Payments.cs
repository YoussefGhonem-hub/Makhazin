using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record ReleaseHoldBody(string Reason);

public sealed record PayBillLine(Guid BillId, decimal? Amount = null);

/// <summary>Pays bills of one vendor and currency with one P7 payment voucher (cash, transfer or cheque), allocated to their open items.</summary>
public sealed record PayBillsBody(DateOnly Date, Guid TreasuryAccountId, IReadOnlyList<PayBillLine> Bills, PaymentMethod? Method = null, IReadOnlyList<ChequeDetails>? Cheques = null,
    string? Reference = null, string? Description = null);

/// <summary>An advance to the vendor of an order (vendor advances, applied to its bills later).</summary>
public sealed record AdvanceBody(DateOnly Date, Guid TreasuryAccountId, decimal Amount, PaymentMethod? Method = null, IReadOnlyList<ChequeDetails>? Cheques = null,
    string? Reference = null, string? Description = null);

public sealed record ApplyAdvancesBody(DateOnly Date, decimal? Amount = null);

/// <summary>The voucher, and the segregation-of-duties warnings (the payer created an order of these bills, and the company only warns).</summary>
public sealed record PaymentResult(VoucherInfo Voucher, IReadOnlyList<string> Warnings);

public sealed record HoldDto(Guid Id, Guid BillId, HoldStatus Status, string Reason, DateTimeOffset PlacedAt, DateTimeOffset? ReleasedAt, Guid? ReleasedBy, string? ReleaseReason,
    Guid? DebitNoteId);

/// <summary>
/// Payment holds of bills (SPEC §6 "الفاتورة تتوقف عن الدفع لحد ما تتراجع"): placed by the three-way match, released with a reason by a holder
/// of <c>pu.bills.releaseHold</c> (audited, on the bill's timeline), or resolved by a debit note for the difference.
/// </summary>
public sealed class HoldService(PurchasingDbContext db, IPaymentHolds holds, IActivityLog activity, ICurrentUser user, TimeProvider time)
{
    public async Task<BillHold> ReleaseAsync(VendorBill bill, string reason, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        var hold = await db.Holds.FirstOrDefaultAsync(h => h.BillId == bill.Id && h.Status == HoldStatus.Active, ct) ?? throw ApiException.Conflict(PurchasingErrorCodes.NotOnHold);
        hold.Status = HoldStatus.Released;
        hold.ReleasedAt = time.GetUtcNow();
        hold.ReleasedBy = user.UserId;
        hold.ReleaseReason = PurchasingText.Trim(reason, 500);
        await holds.ReleaseAsync(bill.TypeKey, bill.Id, reason.Trim(), ct);
        await db.SaveChangesAsync(ct);
        await activity.AddAsync(bill.TypeKey, bill.Id, "holdReleased", new { reason = hold.ReleaseReason, by = user.UserId }, ct);
        return hold;
    }

    /// <summary>A debit note for the difference resolves the bill's hold (its item can then be settled with the debit note).</summary>
    public async Task ResolveAsync(Guid billId, Guid debitNoteId, string? number, CancellationToken ct)
    {
        var hold = await db.Holds.FirstOrDefaultAsync(h => h.BillId == billId && h.Status == HoldStatus.Active, ct);
        if (hold is null)
        {
            return;
        }

        hold.Status = HoldStatus.Resolved;
        hold.ReleasedAt = time.GetUtcNow();
        hold.ReleasedBy = user.UserId;
        hold.ReleaseReason = $"إشعار خصم {number} | Debit note {number}";
        hold.DebitNoteId = debitNoteId;
        await holds.ReleaseAsync(PurchasingDocumentTypes.Bill, billId, hold.ReleaseReason, ct);
    }

    public static HoldDto ToDto(BillHold h) => new(h.Id, h.BillId, h.Status, h.Reason, h.PlacedAt, h.ReleasedAt, h.ReleasedBy, h.ReleaseReason, h.DebitNoteId);
}

/// <summary>
/// The segregation of duties of SPEC §4.1 "اللي يعمل أمر الشراء مايدفعش للمورد" at the document (D18): when the person paying a vendor created a
/// purchase order behind the bills paid (or the order an advance is for) and the tenant's rule <c>pu.orders.create</c> × <c>tr.payments.post</c>
/// is active for them, the company's policy applies: a warning (the default: the audit log and the bills' timeline record it) or a refusal
/// (<c>PU_CREATOR_CANNOT_PAY</c>). P7 calls it for every vendor payment voucher, whichever screen made it.
/// </summary>
public sealed class CreatorPaymentPolicyCheck(
    PurchasingDbContext db,
    PurchasingSettingsService settings,
    IDutyConflicts duties,
    IAuditLogger audit,
    IActivityLog activity) : IVendorPaymentPolicy
{
    public const string RuleA = "pu.orders.create";
    public const string RuleB = "tr.payments.post";

    /// <summary>The orders behind the given bills and orders whose creator is <paramref name="payer"/>, when the rule applies to them.</summary>
    public async Task<IReadOnlyList<string>> ConflictsAsync(Guid? payer, IReadOnlyCollection<Guid> billIds, IReadOnlyCollection<Guid> orderIds, CancellationToken ct)
    {
        if (payer is not { } userId)
        {
            return [];
        }

        var fromBills = await db.BillLines.AsNoTracking().Where(l => billIds.Contains(l.DocumentId) && l.OrderId != null).Select(l => l.OrderId!.Value).Distinct().ToListAsync(ct);
        var ids = fromBills.Concat(orderIds).Distinct().ToList();
        if (ids.Count == 0)
        {
            return [];
        }

        var roots = await db.Orders.AsNoTracking().Where(o => ids.Contains(o.Id)).Select(o => o.RootOrderId).Distinct().ToListAsync(ct);
        var mine = await db.Orders.AsNoTracking().Where(o => roots.Contains(o.RootOrderId) && o.CreatedBy == userId).Select(o => o.Number ?? o.DraftReference).ToListAsync(ct);
        if (mine.Count == 0)
        {
            return [];
        }

        var rules = await duties.ForUserAsync(userId, ct);
        return rules.Any(r => (r.PermissionA == RuleA && r.PermissionB == RuleB) || (r.PermissionA == RuleB && r.PermissionB == RuleA)) ? mine.Distinct().ToList() : [];
    }

    public async Task CheckAsync(VendorPaymentContext payment, CancellationToken ct = default)
    {
        var bills = payment.Settled.Where(s => s.SourceType == PurchasingDocumentTypes.Bill).Select(s => s.SourceId).ToList();
        var orders = payment.SourceType == PurchasingDocumentTypes.Order && payment.SourceId is { } orderId ? [orderId] : new List<Guid>();
        var conflicts = await ConflictsAsync(payment.PaidBy, bills, orders, ct);
        if (conflicts.Count == 0)
        {
            return;
        }

        var policy = (await settings.GetAsync(payment.CompanyId, ct)).CreatorPayment;
        if (policy == CreatorPaymentPolicy.Refuse)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.CreatorCannotPay, "The person who created the purchase order does not pay its vendor.", new { orders = conflicts });
        }

        audit.Log(db, "CreatorPaidVendor", TreasuryDocumentTypes.Payment, payment.VoucherId.ToString(),
            $"The creator of {string.Join(", ", conflicts)} paid the vendor ({payment.VoucherNumber})", new { orders = conflicts, bills, payment.PaidBy });
        await db.SaveChangesAsync(ct);
        foreach (var bill in bills)
        {
            await activity.AddAsync(PurchasingDocumentTypes.Bill, bill, "creatorPaid", new { voucher = payment.VoucherNumber, orders = conflicts }, ct);
        }
    }
}

/// <summary>
/// Payments (SPEC §6 "دفع: نقدي، تحويل، أو شيك، ويتربط بالفاتورة أو يبقى دفعة مقدمة"): bills paid through a P7 payment voucher allocated to their open
/// items (held bills refused), advances to the vendor of an order, and advances applied to a bill. The treasury contract applies its own rules
/// (box rights, payment and cash payout limits, approval rules); the vendor payment policy applies segregation of duties.
/// </summary>
public sealed class PaymentService(
    PurchasingDbContext db,
    PurchasingAccess access,
    IPartnerLedger partnerLedger,
    ITreasuryVouchers vouchers,
    IDocumentLinks links,
    CreatorPaymentPolicyCheck policy,
    PurchasingSettingsService settings,
    ICurrentUser user,
    TenantDatabase database)
{
    public async Task<PaymentResult> PayAsync(PayBillsBody r, CancellationToken ct)
    {
        if (r.Bills is not { Count: > 0 })
        {
            throw ApiException.Validation("bills", "REQUIRED");
        }

        var ids = r.Bills.Select(b => b.BillId).Distinct().ToList();
        var bills = await (await access.FilterAsync(db.Bills.AsNoTracking(), ct)).Where(b => ids.Contains(b.Id)).ToListAsync(ct);
        if (bills.Count != ids.Count)
        {
            throw ApiException.NotFound();
        }

        if (bills.Any(b => b.Status != DocumentStatus.Posted || b.ReversalOfId is not null))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.SourceNotReleased);
        }

        if (bills.Select(b => (b.VendorId, b.CompanyId)).Distinct().Count() > 1)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.VendorMismatch);
        }

        if (bills.Select(b => b.CurrencyCode).Distinct().Count() > 1)
        {
            throw ApiException.BadRequest(PurchasingErrorCodes.CurrencyMismatch);
        }

        var held = await db.Holds.AsNoTracking().Where(h => ids.Contains(h.BillId) && h.Status == HoldStatus.Active).Select(h => h.BillId).ToListAsync(ct);
        if (held.Count > 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.BillOnHold, "A bill is on payment hold (three-way match): release the hold or resolve it with a debit note.",
                new { bills = bills.Where(b => held.Contains(b.Id)).Select(b => b.Number).ToList() });
        }

        var allocations = new List<SettlementAllocation>();
        foreach (var line in r.Bills)
        {
            var open = (await partnerLedger.ItemsForSourceAsync(PurchasingDocumentTypes.Bill, line.BillId, ct))
                .Where(i => i.IsOpen && i.Remaining < 0 && i.ReversalOfEntryId == null).OrderBy(i => i.DueDate).ThenBy(i => i.Sequence).ToList();
            var left = line.Amount ?? open.Sum(i => -i.Remaining);
            if (left <= 0 || left > open.Sum(i => -i.Remaining))
            {
                throw ApiException.Conflict(PurchasingErrorCodes.NothingToPay, details: new { bill = bills.First(b => b.Id == line.BillId).Number, open = open.Sum(i => -i.Remaining) });
            }

            foreach (var item in open)
            {
                var take = Math.Min(left, -item.Remaining);
                if (take > 0)
                {
                    allocations.Add(new SettlementAllocation(item.Id, take));
                    left -= take;
                }
            }
        }

        var first = bills[0];
        var warnings = await WarningsAsync(first.CompanyId, ids, [], ct);
        var voucher = await database.InTransactionAsync(async () =>
        {
            var created = await vouchers.CreateAsync(new VoucherDraftRequest
            {
                TypeKey = TreasuryDocumentTypes.Payment, TreasuryAccountId = r.TreasuryAccountId, Method = r.Method, Date = r.Date, BranchId = first.BranchId,
                CurrencyCode = first.CurrencyCode, Cheques = r.Cheques, Reference = r.Reference, Description = r.Description ?? string.Join(", ", bills.Select(b => b.VendorInvoiceNumber)),
                SourceType = PurchasingDocumentTypes.Bill, SourceId = first.Id, SourceNumber = first.Number,
                Lines =
                [
                    new VoucherLineDraft
                    {
                        Kind = VoucherLineKind.Partner, Amount = allocations.Sum(a => a.Amount), PartnerId = first.VendorId, Role = PartnerRole.Vendor, Allocations = allocations,
                    },
                ],
            }, post: true, ct);
            foreach (var bill in bills.Skip(1))
            {
                links.Link(PurchasingDocumentTypes.Bill, bill.Id, created.TypeKey, created.Id, DocumentLinkKind.Related);
            }

            await links.SaveChangesAsync(ct);
            return created;
        }, ct: ct);
        return new PaymentResult(voucher, warnings);
    }

    public async Task<PaymentResult> AdvanceAsync(PurchaseOrder order, AdvanceBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(order);
        if (r.Amount <= 0)
        {
            throw ApiException.Validation("amount", "MUST_BE_POSITIVE");
        }

        var warnings = await WarningsAsync(order.CompanyId, [], [order.Id], ct);
        var voucher = await vouchers.CreateAsync(new VoucherDraftRequest
        {
            TypeKey = TreasuryDocumentTypes.Payment, TreasuryAccountId = r.TreasuryAccountId, Method = r.Method, Date = r.Date, BranchId = order.BranchId,
            CurrencyCode = order.CurrencyCode, Cheques = r.Cheques, Reference = r.Reference, Description = r.Description ?? $"دفعة مقدمة {order.Number} | Advance {order.Number}",
            SourceType = order.TypeKey, SourceId = order.Id, SourceNumber = order.Number,
            Lines = [new VoucherLineDraft { Kind = VoucherLineKind.Partner, Amount = r.Amount, PartnerId = order.VendorId, Role = PartnerRole.Vendor, IsAdvance = true }],
        }, post: true, ct);
        return new PaymentResult(voucher, warnings);
    }

    /// <summary>The vendor's unapplied advances (same currency) settle the bill's open items, oldest first, up to the amount (P6 moves them from vendor advances to the payable).</summary>
    public async Task<SettlementInfo> ApplyAdvancesAsync(VendorBill bill, ApplyAdvancesBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(bill);
        if (await db.Holds.AnyAsync(h => h.BillId == bill.Id && h.Status == HoldStatus.Active, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.BillOnHold, details: new { bill = bill.Number });
        }

        var items = await partnerLedger.OpenItemsAsync(bill.CompanyId, bill.VendorId, PartnerRole.Vendor, ct: ct);
        var owed = items.Where(i => i.SourceType == bill.TypeKey && i.SourceId == bill.Id && i.Remaining < 0).OrderBy(i => i.DueDate).ToList();
        var advances = items.Where(i => i.Kind == PartnerEntryKind.Advance && i.Remaining > 0 && i.CurrencyCode == bill.CurrencyCode).OrderBy(i => i.Date).ThenBy(i => i.EntryNumber).ToList();
        var amount = Math.Min(r.Amount ?? decimal.MaxValue, Math.Min(owed.Sum(i => -i.Remaining), advances.Sum(i => i.Remaining)));
        if (amount <= 0)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.NothingToApply);
        }

        var allocations = new List<SettlementAllocation>();
        foreach (var (list, sign) in new[] { (owed, -1m), (advances, 1m) })
        {
            var left = amount;
            foreach (var item in list)
            {
                var take = Math.Min(left, sign * item.Remaining);
                if (take > 0)
                {
                    allocations.Add(new SettlementAllocation(item.Id, take));
                    left -= take;
                }
            }
        }

        return await partnerLedger.SettleAsync(new SettlementRequest
        {
            Date = r.Date, Allocations = allocations, BranchId = bill.BranchId, SourceType = bill.TypeKey, SourceId = bill.Id, SourceNumber = bill.Number,
            Notes = "دفعات مقدمة | Advances applied",
        }, ct);
    }

    /// <summary>The warning of the segregation of duties (refused here at once when the company refuses).</summary>
    private async Task<IReadOnlyList<string>> WarningsAsync(Guid companyId, IReadOnlyCollection<Guid> bills, IReadOnlyCollection<Guid> orders, CancellationToken ct)
    {
        var conflicts = await policy.ConflictsAsync(user.UserId, bills, orders, ct);
        if (conflicts.Count == 0)
        {
            return [];
        }

        if ((await settings.GetAsync(companyId, ct)).CreatorPayment == CreatorPaymentPolicy.Refuse)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.CreatorCannotPay, "The person who created the purchase order does not pay its vendor.", new { orders = conflicts });
        }

        return [$"{PurchasingErrorCodes.CreatorCannotPay}: {string.Join(", ", conflicts)}"];
    }
}
