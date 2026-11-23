using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>The sensitive permissions of the Treasury module (SPEC §4.1).</summary>
public static class TreasuryPermissions
{
    /// <summary>See and use every cash box and bank of the user's branches, not only the ones that list the user.</summary>
    public const string AllAccounts = "sensitive.allTreasuryAccounts";

    /// <summary>See box and bank balances: the balance fields, the cash and bank book, the reconciliation status.</summary>
    public const string ViewBalances = "sensitive.viewTreasuryBalances";
}

/// <summary>
/// The data scope of treasury screens (SPEC §4.1: "أمين خزينة: خزينته بس"). A user sees an account when its branch is in their
/// data scope and either they hold <see cref="TreasuryPermissions.AllAccounts"/> or the account lists them as a user; a cashier
/// therefore sees only their boxes. Receiving, paying and the payment limit come from that listing. Documents, cheques,
/// statements and reconciliations follow the accounts they belong to.
/// </summary>
public sealed class TreasuryAccess(TreasuryDbContext db, IDataScopeProvider scopes, IPermissionChecker permissions, ICurrentUser user, IRoleLimits limits)
{
    private bool? _all;

    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    /// <summary>The system (jobs) and holders of <see cref="TreasuryPermissions.AllAccounts"/> are not limited to their listed accounts.</summary>
    public async Task<bool> SeesAllAccountsAsync(CancellationToken ct) =>
        _all ??= user.IsSystem || await permissions.HasAsync(TreasuryPermissions.AllAccounts, ct);

    public async Task<bool> SeesBalancesAsync(CancellationToken ct) => user.IsSystem || await permissions.HasAsync(TreasuryPermissions.ViewBalances, ct);

    /// <summary>The accounts of <paramref name="query"/> the user may see.</summary>
    public async Task<IQueryable<TreasuryAccount>> AccountsAsync(IQueryable<TreasuryAccount> query, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(a => branches.Contains(a.BranchId));
        }

        if (!await SeesAllAccountsAsync(ct))
        {
            var userId = user.UserId ?? Guid.Empty;
            query = query.Where(a => db.AccountUsers.Any(u => u.AccountId == a.Id && u.UserId == userId));
        }

        return query;
    }

    /// <summary>
    /// The ids of the accounts the user may see, as a subquery. Only accounts without postings can be deleted, so the deleted ones
    /// have no history to show. (Ignoring the soft-delete filter here would switch it off for the whole query it is composed into.)
    /// </summary>
    public async Task<IQueryable<Guid>> VisibleIdsAsync(CancellationToken ct) => (await AccountsAsync(db.Accounts, ct)).Select(a => a.Id);

    public async Task<TreasuryAccountAccess> AccessAsync(TreasuryAccount account, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (!scope.Allows(account.BranchId))
        {
            return new TreasuryAccountAccess(account.Id, false, false, false, null, false);
        }

        var listed = user.UserId is { } userId
            ? await db.AccountUsers.AsNoTracking().FirstOrDefaultAsync(u => u.AccountId == account.Id && u.UserId == userId, ct)
            : null;
        if (await SeesAllAccountsAsync(ct))
        {
            return new TreasuryAccountAccess(account.Id, true, true, true, null, listed?.IsCustodian == true);
        }

        return listed is null
            ? new TreasuryAccountAccess(account.Id, false, false, false, null, false)
            : new TreasuryAccountAccess(account.Id, true, listed.CanReceive, listed.CanPay, listed.PaymentLimit, listed.IsCustodian);
    }

    /// <summary>The account, or 404 when it does not exist or the user may not see it.</summary>
    public async Task<TreasuryAccount> RequireVisibleAsync(Guid accountId, CancellationToken ct, bool tracking = false)
    {
        var query = tracking ? db.Accounts : db.Accounts.AsNoTracking();
        return await (await AccountsAsync(query, ct)).FirstOrDefaultAsync(a => a.Id == accountId, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
    }

    /// <summary>
    /// Checks that the user may receive into or pay from the account: 403 <c>TR_NO_ACCESS</c>, or 403 <c>TR_PAYMENT_LIMIT</c> for a
    /// payment above their limit. Two limits apply and the lower one binds (SPEC §4.1 "حد صرف نقدي"):
    /// <list type="bullet">
    /// <item>the account's own limit for the user (in the account currency), on every payment from it;</item>
    /// <item>the cash payout limit of the user's roles (in base currency, <paramref name="cashPayoutBase"/>), on a cash payment out of a
    /// cash box (vouchers, expenses, custody, P11–P13 through the contract); transfers between the company's own boxes and banks are not payouts.</item>
    /// </list>
    /// </summary>
    public async Task DemandAsync(TreasuryAccount account, TreasuryDirection direction, decimal accountAmount, CancellationToken ct, decimal? cashPayoutBase = null)
    {
        var access = await AccessAsync(account, ct);
        if (!access.CanView)
        {
            throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
        }

        if (direction == TreasuryDirection.Receipt ? !access.CanReceive : !access.CanPay)
        {
            throw new ApiException(403, TreasuryErrorCodes.NoAccess, details: new { accountId = account.Id, direction = direction.ToString() });
        }

        if (direction == TreasuryDirection.Payment && access.PaymentLimit is { } limit && accountAmount > limit)
        {
            throw new ApiException(403, TreasuryErrorCodes.PaymentLimit, details: new { accountId = account.Id, limit, amount = accountAmount, source = "account" });
        }

        if (direction == TreasuryDirection.Payment && account.Kind == TreasuryAccountKind.CashBox && cashPayoutBase is { } amountBase && !user.IsSystem
            && await limits.ForCurrentUserAsync(ct) is { CashPayoutLimit: { } roleLimit } && amountBase > roleLimit)
        {
            throw new ApiException(403, TreasuryErrorCodes.PaymentLimit, details: new { accountId = account.Id, limit = roleLimit, amount = amountBase, source = "role" });
        }
    }

    public async Task EnsureBranchAsync(Guid branchId, CancellationToken ct)
    {
        if (!(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }
    }
}
