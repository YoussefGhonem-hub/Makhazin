using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

internal static class TreasuryClock
{
    /// <summary>Today in the company's time zone (UTC for an unknown zone).</summary>
    public static DateOnly Today(TimeProvider time, string? timeZone)
    {
        var now = time.GetUtcNow();
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                now = TimeZoneInfo.ConvertTime(now, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return DateOnly.FromDateTime(now.DateTime);
    }

    public static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();
}

public sealed record AccountUserDto(Guid UserId, bool IsCustodian, bool CanReceive = true, bool CanPay = true, decimal? PaymentLimit = null);

/// <summary>A new or changed cash box or bank account. An empty code gets the next <c>CB-0001</c> / <c>BK-0001</c>.</summary>
public sealed record SaveTreasuryAccountRequest(
    TreasuryAccountKind Kind,
    string? Code,
    string NameAr,
    string? NameEn,
    Guid BranchId,
    string? CurrencyCode,
    Guid GlAccountId,
    bool? AllowNegativeBalance = null,
    bool IsActive = true,
    string? BankName = null,
    string? BankBranch = null,
    string? AccountNumber = null,
    string? Iban = null,
    string? SwiftCode = null,
    string? Notes = null,
    IReadOnlyList<AccountUserDto>? Users = null,
    string? RowVersion = null);

/// <summary>Cash boxes and bank accounts: their ledger account (a leaf asset account of the company, fixed to the currency when it is foreign), users and cheque books.</summary>
public sealed class TreasuryAccountService(
    TreasuryDbContext db,
    IGeneralLedger ledger,
    IExchangeRates rates,
    IOrganizationDirectory organization,
    ITenantUserDirectory users)
{
    public async Task<TreasuryAccount> CreateAsync(SaveTreasuryAccountRequest request, CancellationToken ct)
    {
        var account = new TreasuryAccount { Kind = request.Kind };
        await ApplyAsync(account, request, isNew: true, ct);
        account.Code = string.IsNullOrWhiteSpace(request.Code) ? await NextCodeAsync(request.Kind, ct) : request.Code.Trim();
        await EnsureFreeAsync(account, ct);
        db.Accounts.Add(account);
        await SetUsersAsync(account, request.Users ?? [], ct);
        await db.SaveChangesAsync(ct);
        return account;
    }

    public async Task<TreasuryAccount> UpdateAsync(TreasuryAccount account, SaveTreasuryAccountRequest request, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(account).Property(a => a.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        if (request.Kind != account.Kind)
        {
            throw ApiException.Validation("kind", "CANNOT_CHANGE");
        }

        await ApplyAsync(account, request, isNew: false, ct);
        if (!string.IsNullOrWhiteSpace(request.Code))
        {
            account.Code = request.Code.Trim();
        }

        await EnsureFreeAsync(account, ct);
        if (request.Users is not null)
        {
            await SetUsersAsync(account, request.Users, ct);
        }

        await db.SaveChangesAsync(ct);
        return account;
    }

    /// <summary>Replaces the account's users (custodians and cashiers with their rights and payment limits).</summary>
    public async Task SetUsersAsync(TreasuryAccount account, IReadOnlyList<AccountUserDto> wanted, CancellationToken ct)
    {
        if (wanted.Select(u => u.UserId).Distinct().Count() != wanted.Count)
        {
            throw ApiException.Validation("users", "DUPLICATE_USER");
        }

        foreach (var u in wanted)
        {
            if (!await users.IsActiveAsync(u.UserId, ct))
            {
                throw ApiException.Validation("users", "UNKNOWN_USER");
            }

            if (u.PaymentLimit is < 0)
            {
                throw ApiException.Validation("users", "MUST_BE_POSITIVE");
            }
        }

        var current = await db.AccountUsers.Where(u => u.AccountId == account.Id).ToListAsync(ct);
        db.AccountUsers.RemoveRange(current.Where(c => wanted.All(w => w.UserId != c.UserId)));
        foreach (var w in wanted)
        {
            var row = current.FirstOrDefault(c => c.UserId == w.UserId);
            if (row is null)
            {
                row = new TreasuryAccountUser { AccountId = account.Id, UserId = w.UserId };
                db.AccountUsers.Add(row);
            }

            row.IsCustodian = w.IsCustodian;
            row.CanReceive = w.CanReceive;
            row.CanPay = w.CanPay;
            row.PaymentLimit = w.PaymentLimit;
        }
    }

    /// <summary>Whether anything posted through the account: then its company, currency and ledger account stay as they are.</summary>
    public async Task<bool> HasActivityAsync(Guid accountId, CancellationToken ct) =>
        await db.Vouchers.AnyAsync(v => v.TreasuryAccountId == accountId && v.Status != DocumentStatus.Draft, ct)
        || await db.Transfers.AnyAsync(t => (t.FromAccountId == accountId || t.ToAccountId == accountId) && t.Status != DocumentStatus.Draft, ct)
        || await db.IncomingCheques.AnyAsync(c => c.HoldingAccountId == accountId || c.DepositAccountId == accountId, ct)
        || await db.OutgoingCheques.AnyAsync(c => c.BankAccountId == accountId, ct)
        || await db.CustodySettlements.AnyAsync(s => s.TreasuryAccountId == accountId && s.Status != DocumentStatus.Draft, ct)
        || await db.Statements.AnyAsync(s => s.BankAccountId == accountId, ct);

    private async Task ApplyAsync(TreasuryAccount account, SaveTreasuryAccountRequest r, bool isNew, CancellationToken ct)
    {
        var branch = await organization.FindBranchAsync(r.BranchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var baseCurrency = await rates.BaseCurrencyAsync(branch.CompanyId, ct);
        var currency = (r.CurrencyCode ?? baseCurrency).Trim().ToUpperInvariant();
        var changesBooks = isNew || account.CompanyId != branch.CompanyId || account.CurrencyCode != currency || account.GlAccountId != r.GlAccountId;
        if (!isNew && changesBooks && await HasActivityAsync(account.Id, ct))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AccountInUse, "The account has postings: its company, currency and ledger account cannot change.");
        }

        if (changesBooks)
        {
            await rates.DecimalsAsync(currency, ct);
            var gl = await ledger.FindAccountAsync(r.GlAccountId, ct);
            if (gl is null || gl.CompanyId != branch.CompanyId || gl.IsGroup || !gl.IsActive || gl.IsControl || gl.Type != AccountType.Asset)
            {
                throw ApiException.Validation("glAccountId", TreasuryErrorCodes.InvalidGlAccount);
            }

            // A foreign-currency box or bank posts to an account fixed to its currency, which the period-end revaluation adjusts (P5).
            var fixedCurrency = gl.CurrencyCode?.ToUpperInvariant();
            if (currency == baseCurrency ? fixedCurrency is not null && fixedCurrency != baseCurrency : fixedCurrency != currency)
            {
                throw ApiException.Validation("glAccountId", TreasuryErrorCodes.CurrencyMismatch);
            }
        }

        account.CompanyId = branch.CompanyId;
        account.BranchId = branch.Id;
        account.CurrencyCode = currency;
        account.GlAccountId = r.GlAccountId;
        account.NameAr = r.NameAr.Trim();
        account.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? account.NameAr : r.NameEn.Trim();
        account.AllowNegativeBalance = r.AllowNegativeBalance ?? (isNew ? account.Kind == TreasuryAccountKind.BankAccount : account.AllowNegativeBalance);
        account.IsActive = r.IsActive;
        account.BankName = TreasuryClock.Trim(r.BankName, 200);
        account.BankBranch = TreasuryClock.Trim(r.BankBranch, 200);
        account.AccountNumber = TreasuryClock.Trim(r.AccountNumber, 50);
        account.Iban = TreasuryClock.Trim(r.Iban?.Replace(" ", ""), 34);
        account.SwiftCode = TreasuryClock.Trim(r.SwiftCode, 11);
        account.Notes = TreasuryClock.Trim(r.Notes, 1000);
    }

    private async Task EnsureFreeAsync(TreasuryAccount account, CancellationToken ct)
    {
        if (await db.Accounts.AnyAsync(a => a.Code == account.Code && a.Id != account.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        if (await db.Accounts.AnyAsync(a => a.CompanyId == account.CompanyId && a.GlAccountId == account.GlAccountId && a.Id != account.Id, ct))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.GlAccountTaken, "Another cash box or bank already posts to this account.");
        }
    }

    private async Task<string> NextCodeAsync(TreasuryAccountKind kind, CancellationToken ct)
    {
        var prefix = kind == TreasuryAccountKind.CashBox ? "CB" : "BK";
        for (var attempt = 0; attempt < 20; attempt++)
        {
            var next = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [tr].[AccountCodes] AS [Value]").ToListAsync(ct))[0];
            var code = $"{prefix}-{next:0000}";
            if (!await db.Accounts.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(a => a.Code == code, ct))
            {
                return code;
            }
        }

        throw ApiException.Conflict(ErrorCodes.DuplicateCode);
    }

    // --------------------------------------------------------------------------------------------
    // Cheque books
    // --------------------------------------------------------------------------------------------

    public async Task<ChequeBook> AddChequeBookAsync(TreasuryAccount bank, string? code, string firstNumber, int leaves, string? notes, CancellationToken ct)
    {
        if (bank.Kind != TreasuryAccountKind.BankAccount)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.WrongAccountKind, "Cheque books belong to bank accounts.");
        }

        var digits = ArabicText.Normalize(firstNumber).Trim();
        if (digits.Length is 0 or > 18 || !digits.All(char.IsAsciiDigit) || leaves is < 1 or > 1000)
        {
            throw ApiException.Validation("firstNumber", "INVALID_VALUE");
        }

        var first = long.Parse(digits, System.Globalization.CultureInfo.InvariantCulture);
        var last = first + leaves - 1;
        var books = await db.ChequeBooks.Where(b => b.BankAccountId == bank.Id).ToListAsync(ct);
        if (books.Any(b => b.FirstNumber <= last && first <= b.LastNumber))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ChequeNumberTaken, "The leaves overlap another cheque book of the account.");
        }

        var book = new ChequeBook
        {
            BankAccountId = bank.Id,
            Code = string.IsNullOrWhiteSpace(code) ? $"CHB-{books.Count + 1:00}" : code.Trim(),
            FirstNumber = first,
            LastNumber = last,
            NextNumber = first,
            Width = digits.Length,
            Notes = TreasuryClock.Trim(notes, 500),
        };
        if (books.Any(b => b.Code == book.Code))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        db.ChequeBooks.Add(book);
        await db.SaveChangesAsync(ct);
        return book;
    }
}

public sealed record SaveExpenseCategoryRequest(Guid CompanyId, string Code, string NameAr, string? NameEn, Guid AccountId, Guid? CostCenterId = null,
    bool IsActive = true, string? Notes = null, string? RowVersion = null);

public sealed record SaveCustodianRequest(Guid CompanyId, string? Code, string NameAr, string? NameEn, Guid? BranchId = null, Guid? UserId = null,
    string? JobTitle = null, string? Phone = null, bool IsActive = true, string? Notes = null, string? RowVersion = null);

/// <summary>Expense categories, custodians and settings.</summary>
public sealed class TreasurySetupService(TreasuryDbContext db, IGeneralLedger ledger, IOrganizationDirectory organization, ITenantUserDirectory users)
{
    public async Task<ExpenseCategory> SaveCategoryAsync(ExpenseCategory? category, SaveExpenseCategoryRequest r, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.Validation("companyId", OrganizationErrorCodes.CompanyNotFound);
        var account = await ledger.FindAccountAsync(r.AccountId, ct);
        if (account is null || account.CompanyId != r.CompanyId || account.IsGroup || !account.IsActive || account.IsControl)
        {
            throw ApiException.Validation("accountId", TreasuryErrorCodes.InvalidGlAccount);
        }

        if (category is null)
        {
            category = new ExpenseCategory();
            db.ExpenseCategories.Add(category);
        }
        else if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(category).Property(c => c.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        category.CompanyId = r.CompanyId;
        category.Code = r.Code.Trim();
        category.NameAr = r.NameAr.Trim();
        category.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? category.NameAr : r.NameEn.Trim();
        category.AccountId = r.AccountId;
        category.CostCenterId = r.CostCenterId;
        category.IsActive = r.IsActive;
        category.Notes = TreasuryClock.Trim(r.Notes, 500);
        if (await db.ExpenseCategories.AnyAsync(c => c.CompanyId == category.CompanyId && c.Code == category.Code && c.Id != category.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        await db.SaveChangesAsync(ct);
        return category;
    }

    public async Task<Custodian> SaveCustodianAsync(Custodian? custodian, SaveCustodianRequest r, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.Validation("companyId", OrganizationErrorCodes.CompanyNotFound);
        if (r.BranchId is { } branchId && (await organization.FindBranchAsync(branchId, ct))?.CompanyId != r.CompanyId)
        {
            throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        }

        if (r.UserId is { } userId && !await users.IsActiveAsync(userId, ct))
        {
            throw ApiException.Validation("userId", "UNKNOWN_USER");
        }

        if (custodian is null)
        {
            custodian = new Custodian
            {
                Code = string.IsNullOrWhiteSpace(r.Code)
                    ? $"EMP-{(await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [tr].[CustodianCodes] AS [Value]").ToListAsync(ct))[0]:0000}"
                    : r.Code.Trim(),
            };
            db.Custodians.Add(custodian);
        }
        else
        {
            if (!string.IsNullOrEmpty(r.RowVersion))
            {
                db.Entry(custodian).Property(c => c.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
            }

            if (custodian.CompanyId != r.CompanyId && await db.CustodyEntries.AnyAsync(e => e.CustodianId == custodian.Id, ct))
            {
                throw ApiException.Conflict(TreasuryErrorCodes.AccountInUse, "The custodian has custody entries: the company cannot change.");
            }

            if (!string.IsNullOrWhiteSpace(r.Code))
            {
                custodian.Code = r.Code.Trim();
            }
        }

        custodian.CompanyId = r.CompanyId;
        custodian.BranchId = r.BranchId;
        custodian.NameAr = r.NameAr.Trim();
        custodian.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? custodian.NameAr : r.NameEn.Trim();
        custodian.UserId = r.UserId;
        custodian.JobTitle = TreasuryClock.Trim(r.JobTitle, 100);
        custodian.Phone = TreasuryClock.Trim(r.Phone, 30);
        custodian.IsActive = r.IsActive;
        custodian.Notes = TreasuryClock.Trim(r.Notes, 500);
        if (await db.Custodians.AnyAsync(c => c.Code == custodian.Code && c.Id != custodian.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        await db.SaveChangesAsync(ct);
        return custodian;
    }

    public async Task<TreasurySettings> SettingsAsync(Guid companyId, CancellationToken ct) =>
        await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == companyId, ct) ?? new TreasurySettings { CompanyId = companyId };

    public async Task<TreasurySettings> SaveSettingsAsync(Guid companyId, int chequeDueAlertDays, int matchDateWindowDays, CancellationToken ct)
    {
        _ = await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var settings = await db.Settings.FirstOrDefaultAsync(s => s.CompanyId == companyId, ct);
        if (settings is null)
        {
            settings = new TreasurySettings { CompanyId = companyId };
            db.Settings.Add(settings);
        }

        settings.ChequeDueAlertDays = chequeDueAlertDays;
        settings.MatchDateWindowDays = matchDateWindowDays;
        await db.SaveChangesAsync(ct);
        return settings;
    }
}

/// <summary>The account contract for P11, P12 and P13.</summary>
internal sealed class TreasuryAccountsContract(TreasuryDbContext db, TreasuryAccess access, IGeneralLedger ledger, IExchangeRates rates) : ITreasuryAccounts
{
    public async Task<TreasuryAccountInfo?> FindAsync(Guid accountId, CancellationToken ct = default) =>
        (await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == accountId, ct))?.ToInfo();

    public async Task<IReadOnlyList<TreasuryAccountInfo>> ListAsync(Guid? companyId = null, Guid? branchId = null, TreasuryAccountKind? kind = null,
        bool usableOnly = true, CancellationToken ct = default)
    {
        var query = db.Accounts.AsNoTracking().Where(a => a.IsActive);
        if (usableOnly)
        {
            query = await access.AccountsAsync(query, ct);
        }

        if (companyId is { } company)
        {
            query = query.Where(a => a.CompanyId == company);
        }

        if (branchId is { } branch)
        {
            query = query.Where(a => a.BranchId == branch);
        }

        if (kind is { } k)
        {
            query = query.Where(a => a.Kind == k);
        }

        return (await query.OrderBy(a => a.Code).ToListAsync(ct)).Select(a => a.ToInfo()).ToList();
    }

    public async Task<TreasuryAccountAccess> AccessAsync(Guid accountId, CancellationToken ct = default)
    {
        var account = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == accountId, ct) ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
        return await access.AccessAsync(account, ct);
    }

    public async Task<TreasuryBalance> BalanceAsync(Guid accountId, DateOnly? asOf = null, CancellationToken ct = default)
    {
        var account = await db.Accounts.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstOrDefaultAsync(a => a.Id == accountId, ct)
                      ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);
        return await TreasuryBalances.OfAsync(ledger, rates, account, asOf, ct);
    }
}

internal static class TreasuryBalances
{
    /// <summary>
    /// The account's ledger balance (rule R1) in its own currency and in base. A base-currency account's own balance is its base
    /// balance; a foreign one's is the sum of its lines in that currency (its revaluation lines are base-only).
    /// </summary>
    public static async Task<TreasuryBalance> OfAsync(IGeneralLedger ledger, IExchangeRates rates, TreasuryAccount account, DateOnly? asOf, CancellationToken ct)
    {
        var date = asOf ?? DateOnly.MaxValue;
        var all = await ledger.BalanceAsync(account.CompanyId, account.GlAccountId, date, ct: ct);
        if (string.Equals(await rates.BaseCurrencyAsync(account.CompanyId, ct), account.CurrencyCode, StringComparison.OrdinalIgnoreCase))
        {
            return new TreasuryBalance(account.Id, account.CurrencyCode, date, all.BalanceBase, all.BalanceBase);
        }

        var own = await ledger.BalanceAsync(account.CompanyId, account.GlAccountId, date, currencyCode: account.CurrencyCode, ct: ct);
        return new TreasuryBalance(account.Id, account.CurrencyCode, date, own.Balance, all.BalanceBase);
    }

    /// <summary>The signed amount of a ledger line in the account's currency (debit positive), or null for a base-only line of a foreign account.</summary>
    public static decimal? InAccountCurrency(AccountLineInfo line, string accountCurrency, bool accountIsBase)
    {
        if (string.Equals(line.CurrencyCode, accountCurrency, StringComparison.OrdinalIgnoreCase) && (line.Debit != 0 || line.Credit != 0))
        {
            return line.Debit - line.Credit;
        }

        return accountIsBase ? line.DebitBase - line.CreditBase : null;
    }
}
