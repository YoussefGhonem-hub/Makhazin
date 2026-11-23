using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Api;

public sealed class SaveTreasuryAccountRequestValidator : AbstractValidator<SaveTreasuryAccountRequest>
{
    public SaveTreasuryAccountRequestValidator()
    {
        RuleFor(x => x.Kind).IsInEnum();
        RuleFor(x => x.Code).MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.GlAccountId).NotEmpty();
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.Iban).MaximumLength(40);
        RuleFor(x => x.Notes).MaximumLength(1000);
        RuleForEach(x => x.Users).ChildRules(u =>
        {
            u.RuleFor(x => x.UserId).NotEmpty();
            u.RuleFor(x => x.PaymentLimit).GreaterThanOrEqualTo(0).When(x => x.PaymentLimit is not null);
        });
    }
}

public sealed record TreasuryAccountDto(
    Guid Id,
    TreasuryAccountKind Kind,
    string Code,
    string NameAr,
    string NameEn,
    Guid CompanyId,
    Guid BranchId,
    string CurrencyCode,
    Guid GlAccountId,
    string? GlAccountCode,
    bool AllowNegativeBalance,
    bool IsActive,
    string? BankName,
    string? BankBranch,
    string? AccountNumber,
    string? Iban,
    string? SwiftCode,
    string? Notes,
    IReadOnlyList<AccountUserDto> Users,
    bool CanReceive,
    bool CanPay,
    decimal? PaymentLimit,
    [property: SensitiveField(TreasuryPermissions.ViewBalances)] decimal? Balance,
    [property: SensitiveField(TreasuryPermissions.ViewBalances)] decimal? BalanceBase,
    string RowVersion);

public sealed record ChequeBookDto(Guid Id, Guid BankAccountId, string Code, string FirstNumber, string LastNumber, string? NextNumber, long Remaining, bool IsActive,
    string? Notes);

public sealed record AddChequeBookRequest(string FirstNumber, int Leaves, string? Code = null, string? Notes = null);

public sealed record UpdateChequeBookRequest(bool IsActive, string? Notes = null);

public sealed record SetAccountUsersRequest(IReadOnlyList<AccountUserDto> Users);

/// <summary>Cash boxes and bank accounts (SPEC §8.4): several of each per branch, in any currency, each with its users and its ledger account.</summary>
[ApiController]
[Route("api/treasury/accounts")]
public sealed class TreasuryAccountsController(
    TreasuryDbContext db,
    TreasuryAccess access,
    TreasuryAccountService service,
    IGeneralLedger ledger,
    IExchangeRates rates,
    TenantDatabase database) : ControllerBase
{
    [HttpGet]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.View)]
    public async Task<IReadOnlyList<TreasuryAccountDto>> List([FromQuery] Guid? companyId, [FromQuery] TreasuryAccountKind? kind, [FromQuery] bool includeInactive,
        CancellationToken ct)
    {
        var query = await access.AccountsAsync(db.Accounts.AsNoTracking().Include(a => a.Users), ct);
        if (companyId is { } company)
        {
            query = query.Where(a => a.CompanyId == company);
        }

        if (kind is { } k)
        {
            query = query.Where(a => a.Kind == k);
        }

        if (!includeInactive)
        {
            query = query.Where(a => a.IsActive);
        }

        var accounts = await query.OrderBy(a => a.Code).Take(500).ToListAsync(ct);
        var result = new List<TreasuryAccountDto>(accounts.Count);
        foreach (var account in accounts)
        {
            result.Add(await ToDtoAsync(account, ct));
        }

        return result;
    }

    [HttpGet("{id:guid}")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.View)]
    public async Task<TreasuryAccountDto> Get(Guid id, CancellationToken ct) => await ToDtoAsync(await LoadAsync(id, tracking: false, ct), ct);

    [HttpPost]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Create)]
    public async Task<TreasuryAccountDto> Create(SaveTreasuryAccountRequest request, CancellationToken ct)
    {
        await access.EnsureBranchAsync(request.BranchId, ct);
        var account = await database.InTransactionAsync(() => service.CreateAsync(request, ct), ct: ct);
        return await ToDtoAsync(await LoadAsync(account.Id, tracking: false, ct), ct);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Edit)]
    public async Task<TreasuryAccountDto> Update(Guid id, SaveTreasuryAccountRequest request, CancellationToken ct)
    {
        await access.EnsureBranchAsync(request.BranchId, ct);
        var account = await LoadAsync(id, tracking: true, ct);
        await database.InTransactionAsync(() => service.UpdateAsync(account, request, ct), ct: ct);
        return await ToDtoAsync(await LoadAsync(id, tracking: false, ct), ct);
    }

    /// <summary>Moves an account without postings to the recycle bin.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var account = await LoadAsync(id, tracking: true, ct);
        if (await service.HasActivityAsync(account.Id, ct))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AccountInUse);
        }

        db.Accounts.Remove(account);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpPut("{id:guid}/users")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Edit)]
    public async Task<TreasuryAccountDto> SetUsers(Guid id, SetAccountUsersRequest request, CancellationToken ct)
    {
        var account = await LoadAsync(id, tracking: true, ct);
        await service.SetUsersAsync(account, request.Users, ct);
        await db.SaveChangesAsync(ct);
        return await ToDtoAsync(await LoadAsync(id, tracking: false, ct), ct);
    }

    /// <summary>The balance at <c>asOf</c> (default: everything posted), in the account's currency and in base. Needs <c>sensitive.viewTreasuryBalances</c>.</summary>
    [HttpGet("{id:guid}/balance")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.View)]
    [HasPermission(TreasuryPermissions.ViewBalances)]
    public async Task<TreasuryBalance> Balance(Guid id, [FromQuery] DateOnly? asOf, CancellationToken ct) =>
        await TreasuryBalances.OfAsync(ledger, rates, await LoadAsync(id, tracking: false, ct), asOf, ct);

    [HttpGet("{id:guid}/cheque-books")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.View)]
    public async Task<IReadOnlyList<ChequeBookDto>> ChequeBooks(Guid id, CancellationToken ct)
    {
        var account = await LoadAsync(id, tracking: false, ct);
        return (await db.ChequeBooks.AsNoTracking().Where(b => b.BankAccountId == account.Id).OrderBy(b => b.FirstNumber).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpPost("{id:guid}/cheque-books")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Edit)]
    public async Task<ChequeBookDto> AddChequeBook(Guid id, AddChequeBookRequest request, CancellationToken ct)
    {
        var account = await LoadAsync(id, tracking: false, ct);
        return ToDto(await service.AddChequeBookAsync(account, request.Code, request.FirstNumber, request.Leaves, request.Notes, ct));
    }

    [HttpPut("cheque-books/{bookId:guid}")]
    [HasPermission(TreasuryModule.Accounts, PermissionAction.Edit)]
    public async Task<ChequeBookDto> UpdateChequeBook(Guid bookId, UpdateChequeBookRequest request, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var book = await db.ChequeBooks.FirstOrDefaultAsync(b => b.Id == bookId && visible.Contains(b.BankAccountId), ct)
                   ?? throw ApiException.NotFound(TreasuryErrorCodes.ChequeBookNotFound);
        book.IsActive = request.IsActive;
        book.Notes = TreasuryClock.Trim(request.Notes, 500);
        await db.SaveChangesAsync(ct);
        return ToDto(book);
    }

    private async Task<TreasuryAccount> LoadAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var account = await access.RequireVisibleAsync(id, ct, tracking);
        if (!tracking)
        {
            account.Users = await db.AccountUsers.AsNoTracking().Where(u => u.AccountId == id).ToListAsync(ct);
        }

        return account;
    }

    private async Task<TreasuryAccountDto> ToDtoAsync(TreasuryAccount a, CancellationToken ct)
    {
        var gl = await ledger.FindAccountAsync(a.GlAccountId, ct);
        var rights = await access.AccessAsync(a, ct);
        var balance = await access.SeesBalancesAsync(ct) ? await TreasuryBalances.OfAsync(ledger, rates, a, null, ct) : null;
        return new TreasuryAccountDto(a.Id, a.Kind, a.Code, a.NameAr, a.NameEn, a.CompanyId, a.BranchId, a.CurrencyCode, a.GlAccountId, gl?.Code, a.AllowNegativeBalance,
            a.IsActive, a.BankName, a.BankBranch, a.AccountNumber, a.Iban, a.SwiftCode, a.Notes,
            a.Users.Select(u => new AccountUserDto(u.UserId, u.IsCustodian, u.CanReceive, u.CanPay, u.PaymentLimit)).ToList(),
            rights.CanReceive, rights.CanPay, rights.PaymentLimit, balance?.Balance, balance?.BalanceBase, Convert.ToBase64String(a.RowVersion));
    }

    private static ChequeBookDto ToDto(ChequeBook b) => new(b.Id, b.BankAccountId, b.Code, b.Format(b.FirstNumber), b.Format(b.LastNumber),
        b.NextNumber <= b.LastNumber ? b.Format(b.NextNumber) : null, b.Remaining, b.IsActive, b.Notes);
}

/// <summary>Expense categories, custodians and treasury settings.</summary>
[ApiController]
[Route("api/treasury")]
public sealed class TreasurySetupController(TreasuryDbContext db, TreasurySetupService setup, CustodyLedger custody, TreasuryAccess access) : ControllerBase
{
    public sealed record ExpenseCategoryDto(Guid Id, Guid CompanyId, string Code, string NameAr, string NameEn, Guid AccountId, Guid? CostCenterId, bool IsActive,
        string? Notes, string RowVersion);

    public sealed record CustodianDto(Guid Id, Guid CompanyId, Guid? BranchId, string Code, string NameAr, string NameEn, Guid? UserId, string? JobTitle, string? Phone,
        bool IsActive, string? Notes, string RowVersion);

    public sealed record CustodyEntryDto(Guid Id, DateOnly Date, string CurrencyCode, decimal Amount, decimal AmountBase, string SourceType, Guid SourceId,
        string? SourceNumber, string? Description);

    public sealed record CustodyBalanceDto(string CurrencyCode, decimal Balance);

    public sealed record CustodyDto(CustodianDto Custodian, IReadOnlyList<CustodyBalanceDto> Balances, IReadOnlyList<CustodyEntryDto> Entries);

    public sealed record SettingsDto(Guid CompanyId, int ChequeDueAlertDays, int MatchDateWindowDays);

    public sealed record SaveSettingsRequest(Guid CompanyId, int ChequeDueAlertDays = 3, int MatchDateWindowDays = 3);

    [HttpGet("expense-categories")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<ExpenseCategoryDto>> Categories([FromQuery] Guid? companyId, CancellationToken ct) =>
        (await db.ExpenseCategories.AsNoTracking().Where(c => companyId == null || c.CompanyId == companyId).OrderBy(c => c.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpPost("expense-categories")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.Create)]
    public async Task<ExpenseCategoryDto> CreateCategory(SaveExpenseCategoryRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveCategoryAsync(null, request, ct));

    [HttpPut("expense-categories/{id:guid}")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.Edit)]
    public async Task<ExpenseCategoryDto> UpdateCategory(Guid id, SaveExpenseCategoryRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveCategoryAsync(await db.ExpenseCategories.FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.CategoryNotFound),
            request, ct));

    [HttpDelete("expense-categories/{id:guid}")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteCategory(Guid id, CancellationToken ct)
    {
        var category = await db.ExpenseCategories.FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.CategoryNotFound);
        db.ExpenseCategories.Remove(category);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("custodians")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.View)]
    public async Task<IReadOnlyList<CustodianDto>> Custodians([FromQuery] Guid? companyId, CancellationToken ct) =>
        (await (await CustodiansAsync(ct)).Where(c => companyId == null || c.CompanyId == companyId).OrderBy(c => c.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpPost("custodians")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.Create)]
    public async Task<CustodianDto> CreateCustodian(SaveCustodianRequest request, CancellationToken ct) => ToDto(await setup.SaveCustodianAsync(null, request, ct));

    [HttpPut("custodians/{id:guid}")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.Edit)]
    public async Task<CustodianDto> UpdateCustodian(Guid id, SaveCustodianRequest request, CancellationToken ct) =>
        ToDto(await setup.SaveCustodianAsync(await (await CustodiansAsync(ct, tracking: true)).FirstOrDefaultAsync(c => c.Id == id, ct)
                                             ?? throw ApiException.NotFound(TreasuryErrorCodes.CustodianNotFound), request, ct));

    [HttpDelete("custodians/{id:guid}")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteCustodian(Guid id, CancellationToken ct)
    {
        var custodian = await (await CustodiansAsync(ct, tracking: true)).FirstOrDefaultAsync(c => c.Id == id, ct)
                        ?? throw ApiException.NotFound(TreasuryErrorCodes.CustodianNotFound);
        if (await db.CustodyEntries.AnyAsync(e => e.CustodianId == id, ct))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AccountInUse, "The custodian has custody entries.");
        }

        db.Custodians.Remove(custodian);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>A custodian's open custody per currency and their custody entries (advances positive, settlements negative).</summary>
    [HttpGet("custodians/{id:guid}/custody")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.View)]
    public async Task<CustodyDto> Custody(Guid id, CancellationToken ct)
    {
        var custodian = await (await CustodiansAsync(ct)).FirstOrDefaultAsync(c => c.Id == id, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.CustodianNotFound);
        var entries = await db.CustodyEntries.AsNoTracking().Where(e => e.CustodianId == id).OrderBy(e => e.Date).ThenBy(e => e.CreatedAt).ToListAsync(ct);
        var balances = new List<CustodyBalanceDto>();
        foreach (var currency in entries.Select(e => e.CurrencyCode).Distinct())
        {
            balances.Add(new CustodyBalanceDto(currency, await custody.BalanceAsync(id, currency, null, ct)));
        }

        return new CustodyDto(ToDto(custodian), balances,
            entries.Select(e => new CustodyEntryDto(e.Id, e.Date, e.CurrencyCode, e.Amount, e.AmountBase, e.SourceType, e.SourceId, e.SourceNumber, e.Description)).ToList());
    }

    [HttpGet("settings")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.View)]
    public async Task<SettingsDto> Settings([FromQuery] Guid companyId, CancellationToken ct)
    {
        var s = await setup.SettingsAsync(companyId, ct);
        return new SettingsDto(companyId, s.ChequeDueAlertDays, s.MatchDateWindowDays);
    }

    [HttpPut("settings")]
    [HasPermission(TreasuryModule.Setup, PermissionAction.Edit)]
    public async Task<SettingsDto> SaveSettings(SaveSettingsRequest request, CancellationToken ct)
    {
        if (request.ChequeDueAlertDays is < 0 or > 90 || request.MatchDateWindowDays is < 0 or > 31)
        {
            throw ApiException.Validation("chequeDueAlertDays", "OUT_OF_RANGE");
        }

        var s = await setup.SaveSettingsAsync(request.CompanyId, request.ChequeDueAlertDays, request.MatchDateWindowDays, ct);
        return new SettingsDto(s.CompanyId, s.ChequeDueAlertDays, s.MatchDateWindowDays);
    }

    /// <summary>Custodians of the user's branches (a custodian without a branch is visible to every branch).</summary>
    private async Task<IQueryable<Custodian>> CustodiansAsync(CancellationToken ct, bool tracking = false)
    {
        var scope = await access.ScopeAsync(ct);
        var query = tracking ? db.Custodians : db.Custodians.AsNoTracking();
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(c => c.BranchId == null || branches.Contains(c.BranchId.Value));
        }

        return query;
    }

    private static ExpenseCategoryDto ToDto(ExpenseCategory c) =>
        new(c.Id, c.CompanyId, c.Code, c.NameAr, c.NameEn, c.AccountId, c.CostCenterId, c.IsActive, c.Notes, Convert.ToBase64String(c.RowVersion));

    private static CustodianDto ToDto(Custodian c) =>
        new(c.Id, c.CompanyId, c.BranchId, c.Code, c.NameAr, c.NameEn, c.UserId, c.JobTitle, c.Phone, c.IsActive, c.Notes, Convert.ToBase64String(c.RowVersion));
}
