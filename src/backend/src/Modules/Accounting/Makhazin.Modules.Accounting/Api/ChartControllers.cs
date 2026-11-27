using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Api;

public sealed record AccountDto(Guid Id, Guid CompanyId, string Code, string NameAr, string NameEn, Guid? ParentId, int Level, AccountType Type,
    NormalBalance NormalBalance, AccountCategory Category, CashFlowActivity CashFlow, bool IsGroup, bool IsControl, bool IsActive, string? CurrencyCode,
    string? SystemRole, string? Notes, string RowVersion)
{
    internal static AccountDto From(Account a) => new(a.Id, a.CompanyId, a.Code, a.NameAr, a.NameEn, a.ParentId, a.Level, a.Type, a.NormalBalance, a.Category,
        a.CashFlow, a.IsGroup, a.IsControl, a.IsActive, a.CurrencyCode, a.SystemRole, a.Notes, Convert.ToBase64String(a.RowVersion));
}

/// <summary>A new or changed account. Category, normal balance and cash-flow activity default from the type (or the parent's category).</summary>
public sealed record SaveAccountRequest(
    Guid CompanyId,
    string Code,
    string NameAr,
    string NameEn,
    Guid? ParentId,
    AccountType Type,
    AccountCategory? Category = null,
    NormalBalance? NormalBalance = null,
    CashFlowActivity? CashFlow = null,
    bool IsGroup = false,
    bool IsControl = false,
    bool IsActive = true,
    string? CurrencyCode = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed class SaveAccountRequestValidator : AbstractValidator<SaveAccountRequest>
{
    public SaveAccountRequestValidator()
    {
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30).Matches("^[0-9A-Za-z.\\-]+$");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Type).IsInEnum();
        RuleFor(x => x.Category).Must((r, c) => c is null || AccountRules.Fits(r.Type, c.Value)).WithErrorCode("CATEGORY_DOES_NOT_FIT_TYPE");
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.Notes).MaximumLength(1000);
    }
}

public sealed record ChartTemplateDto(string Key, string Country, string NameAr, string NameEn, int AccountCount);

public sealed record ApplyTemplateRequest(Guid CompanyId);

public sealed record AppliedTemplateDto(string TemplateKey, Guid CompanyId, int Accounts);

/// <summary>The chart of accounts (SPEC §8.1): a tree per company, from an Egyptian or Saudi template.</summary>
[ApiController]
[Route("api/accounting")]
public sealed class AccountsController(AccountingDbContext db, ChartService chart, AccountingCache cache) : ControllerBase
{
    [HttpGet("accounts")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.View)]
    public async Task<IReadOnlyList<AccountDto>> List([FromQuery] Guid companyId, CancellationToken ct)
    {
        await cache.CompanyAsync(companyId, ct);
        return (await db.Accounts.AsNoTracking().Where(a => a.CompanyId == companyId).OrderBy(a => a.Code).ToListAsync(ct)).Select(AccountDto.From).ToList();
    }

    [HttpGet("accounts/{id:guid}")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.View)]
    public async Task<AccountDto> Get(Guid id, CancellationToken ct) =>
        AccountDto.From(await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == id, ct) ?? throw ApiException.NotFound(AccountingErrorCodes.AccountNotFound));

    [HttpPost("accounts")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.Create)]
    public async Task<AccountDto> Create(SaveAccountRequest request, CancellationToken ct)
    {
        await cache.CompanyAsync(request.CompanyId, ct);
        await EnsureCodeFreeAsync(request.CompanyId, request.Code, null, ct);
        await CheckCurrencyAsync(request.CurrencyCode, ct);
        var account = new Account { CompanyId = request.CompanyId, Type = request.Type };
        var parent = request.ParentId is { } p ? await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == p, ct) : null;
        account.Level = await chart.PlaceUnderAsync(account, request.ParentId, ct);
        account.ParentId = request.ParentId;
        Apply(account, request, parent?.Category);
        db.Accounts.Add(account);
        await db.SaveChangesAsync(ct);
        return AccountDto.From(account);
    }

    [HttpPut("accounts/{id:guid}")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.Edit)]
    public async Task<AccountDto> Update(Guid id, SaveAccountRequest request, CancellationToken ct)
    {
        var account = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id, ct) ?? throw ApiException.NotFound(AccountingErrorCodes.AccountNotFound);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(account).Property(a => a.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await EnsureCodeFreeAsync(account.CompanyId, request.Code, account.Id, ct);
        await CheckCurrencyAsync(request.CurrencyCode, ct);
        var hasEntries = await chart.HasEntriesAsync(account.Id, ct);
        if (hasEntries && (request.Type != account.Type || request.IsGroup != account.IsGroup
                           || !string.Equals(request.CurrencyCode, account.CurrencyCode, StringComparison.OrdinalIgnoreCase)))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountHasEntries, details: new { account = account.Code });
        }

        if (((account.IsGroup && !request.IsGroup) || request.Type != account.Type) && await db.Accounts.AnyAsync(a => a.ParentId == account.Id, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountHasChildren);
        }

        var moved = request.ParentId != account.ParentId || request.Type != account.Type;
        account.Type = request.Type;
        if (moved)
        {
            account.Level = await chart.PlaceUnderAsync(account, request.ParentId, ct);
            account.ParentId = request.ParentId;
            await chart.RelevelChildrenAsync(account, ct);
        }

        Apply(account, request, null);
        await db.SaveChangesAsync(ct);
        return AccountDto.From(account);
    }

    /// <summary>Moves an unused account to the recycle bin. Accounts with entries, children or a posting-setup rule stay.</summary>
    [HttpDelete("accounts/{id:guid}")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var account = await db.Accounts.FirstOrDefaultAsync(a => a.Id == id, ct) ?? throw ApiException.NotFound(AccountingErrorCodes.AccountNotFound);
        if (await db.Accounts.AnyAsync(a => a.ParentId == id, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountHasChildren);
        }

        if (await chart.HasEntriesAsync(id, ct) || await db.ManualJournalLines.AnyAsync(l => l.AccountId == id, ct)
                                               || await db.RecurringEntryLines.AnyAsync(l => l.AccountId == id, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountHasEntries);
        }

        if (await db.PostingSetupRules.AnyAsync(r => r.AccountId == id, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountInUse);
        }

        db.Accounts.Remove(account);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    [HttpGet("templates")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.View)]
    public IReadOnlyList<ChartTemplateDto> Templates() =>
        ChartTemplates.All.Select(t => new ChartTemplateDto(t.Key, t.Country, t.NameAr, t.NameEn, t.Accounts.Count)).ToList();

    /// <summary>Creates the chart of a company that has no accounts yet, and its posting-setup defaults.</summary>
    [HttpPost("templates/{key}/apply")]
    [HasPermission(AccountingModule.Accounts, PermissionAction.Create)]
    public async Task<AppliedTemplateDto> ApplyTemplate(string key, ApplyTemplateRequest request, CancellationToken ct) =>
        new(key, request.CompanyId, await chart.ApplyTemplateAsync(request.CompanyId, key, ct));

    private static void Apply(Account account, SaveAccountRequest r, AccountCategory? parentCategory)
    {
        account.Code = r.Code.Trim();
        account.NameAr = r.NameAr.Trim();
        account.NameEn = r.NameEn.Trim();
        account.Category = r.Category ?? (parentCategory is { } pc && AccountRules.Fits(r.Type, pc) ? pc : AccountRules.DefaultCategory(r.Type));
        account.NormalBalance = r.NormalBalance ?? AccountRules.DefaultNormalBalance(r.Type);
        account.CashFlow = AccountRules.IsBalanceSheet(r.Type) ? r.CashFlow ?? AccountRules.DefaultCashFlow(account.Category) : CashFlowActivity.None;
        account.IsGroup = r.IsGroup;
        account.IsControl = r.IsControl;
        account.IsActive = r.IsActive;
        account.CurrencyCode = r.CurrencyCode?.ToUpperInvariant();
        account.Notes = r.Notes;
    }

    private async Task EnsureCodeFreeAsync(Guid companyId, string code, Guid? except, CancellationToken ct)
    {
        if (await db.Accounts.AnyAsync(a => a.CompanyId == companyId && a.Code == code.Trim() && a.Id != except, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { code });
        }
    }

    private async Task CheckCurrencyAsync(string? code, CancellationToken ct)
    {
        if (code is not null && !(await cache.CurrenciesAsync(ct)).ContainsKey(code))
        {
            throw ApiException.Validation("currencyCode", AccountingErrorCodes.UnknownCurrency);
        }
    }
}

// ------------------------------------------------------------------------------------------------
// Dimensions
// ------------------------------------------------------------------------------------------------

public sealed record DimensionDto(DimensionKind Kind, string NameAr, string NameEn, bool IsActive);

public sealed record SaveDimensionRequest(string NameAr, string NameEn, bool IsActive);

public sealed class SaveDimensionRequestValidator : AbstractValidator<SaveDimensionRequest>
{
    public SaveDimensionRequestValidator()
    {
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
    }
}

public sealed record DimensionValueDto(Guid Id, DimensionKind Kind, string Code, string NameAr, string NameEn, Guid? ParentId, Guid? CompanyId, Guid? ExternalId,
    bool IsActive, string RowVersion);

public sealed record SaveDimensionValueRequest(string Code, string NameAr, string NameEn, Guid? ParentId = null, Guid? CompanyId = null, bool IsActive = true,
    string? RowVersion = null);

public sealed class SaveDimensionValueRequestValidator : AbstractValidator<SaveDimensionValueRequest>
{
    public SaveDimensionValueRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
    }
}

/// <summary>Dimensions (SPEC §8.1): cost centers, projects and sales reps on journal lines, next to the branch.</summary>
[ApiController]
[Route("api/accounting")]
public sealed class DimensionsController(AccountingDbContext db, AccountingCache cache) : ControllerBase
{
    [HttpGet("dimensions")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.View)]
    public async Task<IReadOnlyList<DimensionDto>> List(CancellationToken ct) =>
        await db.Dimensions.AsNoTracking().OrderBy(d => d.Kind).Select(d => new DimensionDto(d.Kind, d.NameAr, d.NameEn, d.IsActive)).ToListAsync(ct);

    [HttpPut("dimensions/{kind}")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.Edit)]
    public async Task<DimensionDto> Update(DimensionKind kind, SaveDimensionRequest request, CancellationToken ct)
    {
        var dimension = await db.Dimensions.FirstOrDefaultAsync(d => d.Kind == kind, ct) ?? throw ApiException.NotFound();
        dimension.NameAr = request.NameAr.Trim();
        dimension.NameEn = request.NameEn.Trim();
        dimension.IsActive = request.IsActive;
        await db.SaveChangesAsync(ct);
        return new DimensionDto(dimension.Kind, dimension.NameAr, dimension.NameEn, dimension.IsActive);
    }

    [HttpGet("dimensions/{kind}/values")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.View)]
    public async Task<IReadOnlyList<DimensionValueDto>> Values(DimensionKind kind, [FromQuery] Guid? companyId, CancellationToken ct) =>
        (await db.DimensionValues.AsNoTracking().Where(v => v.Kind == kind && (companyId == null || v.CompanyId == null || v.CompanyId == companyId))
            .OrderBy(v => v.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpPost("dimensions/{kind}/values")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.Create)]
    public async Task<DimensionValueDto> CreateValue(DimensionKind kind, SaveDimensionValueRequest request, CancellationToken ct)
    {
        var value = new DimensionValue { Kind = kind };
        await ApplyAsync(value, request, ct);
        db.DimensionValues.Add(value);
        await db.SaveChangesAsync(ct);
        return ToDto(value);
    }

    [HttpPut("dimension-values/{id:guid}")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.Edit)]
    public async Task<DimensionValueDto> UpdateValue(Guid id, SaveDimensionValueRequest request, CancellationToken ct)
    {
        var value = await db.DimensionValues.FirstOrDefaultAsync(v => v.Id == id, ct) ?? throw ApiException.NotFound();
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(value).Property(v => v.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await ApplyAsync(value, request, ct);
        await db.SaveChangesAsync(ct);
        return ToDto(value);
    }

    [HttpDelete("dimension-values/{id:guid}")]
    [HasPermission(AccountingModule.Dimensions, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteValue(Guid id, CancellationToken ct)
    {
        var value = await db.DimensionValues.FirstOrDefaultAsync(v => v.Id == id, ct) ?? throw ApiException.NotFound();
        if (await db.JournalLines.AnyAsync(l => l.CostCenterId == id || l.ProjectId == id || l.SalesRepId == id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.InUse);
        }

        db.DimensionValues.Remove(value);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task ApplyAsync(DimensionValue value, SaveDimensionValueRequest r, CancellationToken ct)
    {
        if (r.CompanyId is { } company)
        {
            await cache.CompanyAsync(company, ct);
        }

        if (await db.DimensionValues.AnyAsync(v => v.Kind == value.Kind && v.Code == r.Code.Trim() && v.Id != value.Id, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        if (r.ParentId is { } parent && (parent == value.Id || !await db.DimensionValues.AnyAsync(v => v.Id == parent && v.Kind == value.Kind, ct)))
        {
            throw ApiException.Validation("parentId", AccountingErrorCodes.InvalidParent);
        }

        value.Code = r.Code.Trim();
        value.NameAr = r.NameAr.Trim();
        value.NameEn = r.NameEn.Trim();
        value.ParentId = r.ParentId;
        value.CompanyId = r.CompanyId;
        value.IsActive = r.IsActive;
    }

    private static DimensionValueDto ToDto(DimensionValue v) =>
        new(v.Id, v.Kind, v.Code, v.NameAr, v.NameEn, v.ParentId, v.CompanyId, v.ExternalId, v.IsActive, Convert.ToBase64String(v.RowVersion));
}

// ------------------------------------------------------------------------------------------------
// Currencies and rates
// ------------------------------------------------------------------------------------------------

public sealed record CurrencyDto(string Code, string NameAr, string NameEn, string Symbol, int Decimals, bool IsActive);

public sealed record SaveCurrencyRequest(string Code, string NameAr, string NameEn, string Symbol, int Decimals, bool IsActive = true);

public sealed class SaveCurrencyRequestValidator : AbstractValidator<SaveCurrencyRequest>
{
    public SaveCurrencyRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().Length(3).Matches("^[A-Za-z]{3}$");
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(100);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(100);
        RuleFor(x => x.Symbol).MaximumLength(10);
        RuleFor(x => x.Decimals).InclusiveBetween(0, 4);
    }
}

public sealed record RateDto(Guid Id, Guid CompanyId, string CurrencyCode, DateOnly Date, decimal Rate);

public sealed record SaveRateRequest(Guid CompanyId, string CurrencyCode, DateOnly Date, decimal Rate);

public sealed class SaveRateRequestValidator : AbstractValidator<SaveRateRequest>
{
    public SaveRateRequestValidator()
    {
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleFor(x => x.CurrencyCode).NotEmpty().Length(3);
        RuleFor(x => x.Rate).GreaterThan(0).LessThan(10_000_000_000m);
    }
}

public sealed record RateLookupDto(Guid CompanyId, string CurrencyCode, DateOnly Date, decimal? Rate, string BaseCurrency);

/// <summary>Currencies and daily exchange rates (SPEC §8.5), entered by hand; an external feed comes in P54.</summary>
[ApiController]
[Route("api/accounting")]
public sealed class CurrenciesController(AccountingDbContext db, AccountingCache cache, IExchangeRates rates) : ControllerBase
{
    [HttpGet("currencies")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.View)]
    public async Task<IReadOnlyList<CurrencyDto>> List(CancellationToken ct) =>
        await db.Currencies.AsNoTracking().OrderBy(c => c.Code).Select(c => new CurrencyDto(c.Code, c.NameAr, c.NameEn, c.Symbol, c.Decimals, c.IsActive)).ToListAsync(ct);

    [HttpPost("currencies")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.Create)]
    public async Task<CurrencyDto> Create(SaveCurrencyRequest request, CancellationToken ct)
    {
        var code = request.Code.ToUpperInvariant();
        if (await db.Currencies.AnyAsync(c => c.Code == code, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }

        var currency = new Currency { Code = code };
        Apply(currency, request);
        db.Currencies.Add(currency);
        await db.SaveChangesAsync(ct);
        return ToDto(currency);
    }

    [HttpPut("currencies/{code}")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.Edit)]
    public async Task<CurrencyDto> Update(string code, SaveCurrencyRequest request, CancellationToken ct)
    {
        var currency = await db.Currencies.FirstOrDefaultAsync(c => c.Code == code.ToUpperInvariant(), ct) ?? throw ApiException.NotFound();
        if (request.Decimals != currency.Decimals && await db.JournalLines.AnyAsync(l => l.CurrencyCode == currency.Code, ct))
        {
            throw ApiException.Conflict(AccountingErrorCodes.AccountHasEntries, "The currency has entries: its decimals can no longer change.");
        }

        Apply(currency, request);
        await db.SaveChangesAsync(ct);
        return ToDto(currency);
    }

    [HttpGet("rates")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.View)]
    public async Task<IReadOnlyList<RateDto>> Rates([FromQuery] Guid companyId, [FromQuery] string? currencyCode, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to,
        CancellationToken ct)
    {
        await cache.CompanyAsync(companyId, ct);
        var query = db.ExchangeRates.AsNoTracking().Where(r => r.CompanyId == companyId);
        if (currencyCode is not null)
        {
            query = query.Where(r => r.CurrencyCode == currencyCode.ToUpper());
        }

        if (from is not null)
        {
            query = query.Where(r => r.Date >= from);
        }

        if (to is not null)
        {
            query = query.Where(r => r.Date <= to);
        }

        return await query.OrderByDescending(r => r.Date).ThenBy(r => r.CurrencyCode).Take(1000)
            .Select(r => new RateDto(r.Id, r.CompanyId, r.CurrencyCode, r.Date, r.Rate)).ToListAsync(ct);
    }

    /// <summary>Sets the rate of a currency on a date (replacing it when one exists).</summary>
    [HttpPut("rates")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.Create)]
    public async Task<RateDto> SaveRate(SaveRateRequest request, CancellationToken ct)
    {
        var company = await cache.CompanyAsync(request.CompanyId, ct);
        var code = request.CurrencyCode.ToUpperInvariant();
        if (!(await cache.CurrenciesAsync(ct)).ContainsKey(code) || code == company.BaseCurrency)
        {
            throw ApiException.Validation("currencyCode", AccountingErrorCodes.UnknownCurrency);
        }

        var rate = await db.ExchangeRates.FirstOrDefaultAsync(r => r.CompanyId == company.Id && r.CurrencyCode == code && r.Date == request.Date, ct);
        if (rate is null)
        {
            rate = new ExchangeRate { CompanyId = company.Id, CurrencyCode = code, Date = request.Date };
            db.ExchangeRates.Add(rate);
        }

        rate.Rate = request.Rate;
        await db.SaveChangesAsync(ct);
        return new RateDto(rate.Id, rate.CompanyId, rate.CurrencyCode, rate.Date, rate.Rate);
    }

    [HttpDelete("rates/{id:guid}")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteRate(Guid id, CancellationToken ct)
    {
        var rate = await db.ExchangeRates.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        db.ExchangeRates.Remove(rate);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>The rate a document dated <paramref name="date"/> would use: the latest one on or before it.</summary>
    [HttpGet("rates/lookup")]
    [HasPermission(AccountingModule.Currencies, PermissionAction.View)]
    public async Task<RateLookupDto> Lookup([FromQuery] Guid companyId, [FromQuery] string currencyCode, [FromQuery] DateOnly date, CancellationToken ct) =>
        new(companyId, currencyCode.ToUpperInvariant(), date, await rates.FindRateAsync(companyId, currencyCode, date, ct), await rates.BaseCurrencyAsync(companyId, ct));

    private static void Apply(Currency c, SaveCurrencyRequest r)
    {
        c.NameAr = r.NameAr.Trim();
        c.NameEn = r.NameEn.Trim();
        c.Symbol = r.Symbol.Trim();
        c.Decimals = r.Decimals;
        c.IsActive = r.IsActive;
    }

    private static CurrencyDto ToDto(Currency c) => new(c.Code, c.NameAr, c.NameEn, c.Symbol, c.Decimals, c.IsActive);
}

// ------------------------------------------------------------------------------------------------
// Posting setup
// ------------------------------------------------------------------------------------------------

public sealed record PostingPurposeDto(string Key, string ModuleKey, string GroupAr, string GroupEn, string NameAr, string NameEn, bool ByItemGroup, bool ByPartnerGroup);

public sealed record PostingRuleDto(Guid Id, Guid CompanyId, string Purpose, Guid? ItemGroupId, Guid? PartnerGroupId, Guid AccountId, string AccountCode,
    string AccountNameAr, string AccountNameEn);

public sealed record SavePostingRuleRequest(Guid CompanyId, string Purpose, Guid AccountId, Guid? ItemGroupId = null, Guid? PartnerGroupId = null);

public sealed class SavePostingRuleRequestValidator : AbstractValidator<SavePostingRuleRequest>
{
    public SavePostingRuleRequestValidator()
    {
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleFor(x => x.Purpose).NotEmpty().MaximumLength(60);
        RuleFor(x => x.AccountId).NotEmpty();
    }
}

public sealed record ResolvedAccountDto(string Purpose, Guid? ItemGroupId, Guid? PartnerGroupId, Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn);

/// <summary>Maps the purposes without an account to the country template's accounts (all of them when <see cref="Purposes"/> is empty).</summary>
public sealed record ApplyPostingSuggestionsRequest(Guid CompanyId, IReadOnlyList<string>? Purposes = null);

/// <summary>The groups a rule can be keyed by, from the modules that own them (P9 item groups, P6 partner groups).</summary>
public sealed record PostingGroupsDto(IReadOnlyList<PostingGroupInfo> ItemGroups, IReadOnlyList<PostingGroupInfo> PartnerGroups);

/// <summary>
/// The posting setup (SPEC §8.2): the account of each purpose by item group × partner group, with the company
/// default as fallback. P6–P13 resolve through <see cref="IPostingSetup"/>.
/// </summary>
[ApiController]
[Route("api/accounting/posting-setup")]
public sealed class PostingSetupController(AccountingDbContext db, AccountingCache cache, IEnumerable<PostingPurposeDefinition> purposes, IPostingSetup setup,
    IEnumerable<IPostingGroupSource> groupSources, ChartService chart)
    : ControllerBase
{
    [HttpGet("purposes")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.View)]
    public IReadOnlyList<PostingPurposeDto> Purposes() =>
        purposes.DistinctBy(p => p.Key).Select(p => new PostingPurposeDto(p.Key, p.ModuleKey, p.GroupAr, p.GroupEn, p.NameAr, p.NameEn, p.ByItemGroup, p.ByPartnerGroup))
            .ToList();

    /// <summary>The item and partner groups with their names, for the rule columns of the setup screen.</summary>
    [HttpGet("groups")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.View)]
    public async Task<PostingGroupsDto> Groups(CancellationToken ct) =>
        new(await GroupsAsync(PostingGroupKind.Item, ct) ?? [], await GroupsAsync(PostingGroupKind.Partner, ct) ?? []);

    /// <summary>The groups of a kind, or null when no module provides that kind yet (its ids are then taken as they are).</summary>
    private async Task<IReadOnlyList<PostingGroupInfo>?> GroupsAsync(PostingGroupKind kind, CancellationToken ct)
    {
        List<PostingGroupInfo>? all = null;
        foreach (var source in groupSources.Where(s => s.Kind == kind))
        {
            all ??= [];
            all.AddRange(await source.ListAsync(ct));
        }

        return all?.OrderBy(g => g.Code, StringComparer.OrdinalIgnoreCase).ToList();
    }

    private async Task CheckGroupAsync(PostingGroupKind kind, Guid? id, string field, CancellationToken ct)
    {
        if (id is { } groupId && await GroupsAsync(kind, ct) is { } known && known.All(g => g.Id != groupId))
        {
            throw ApiException.Validation(field, AccountingErrorCodes.UnknownPostingGroup);
        }
    }

    [HttpGet]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.View)]
    public async Task<IReadOnlyList<PostingRuleDto>> List([FromQuery] Guid companyId, CancellationToken ct)
    {
        await cache.CompanyAsync(companyId, ct);
        return await (from r in db.PostingSetupRules.AsNoTracking()
                      join a in db.Accounts.AsNoTracking() on r.AccountId equals a.Id
                      where r.CompanyId == companyId
                      orderby r.Purpose, r.ItemGroupId, r.PartnerGroupId
                      select new PostingRuleDto(r.Id, r.CompanyId, r.Purpose, r.ItemGroupId, r.PartnerGroupId, r.AccountId, a.Code, a.NameAr, a.NameEn))
            .ToListAsync(ct);
    }

    /// <summary>Sets the account of a purpose for an item group and/or partner group (both empty: the company default).</summary>
    [HttpPut]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.Edit)]
    public async Task<PostingRuleDto> Save(SavePostingRuleRequest request, CancellationToken ct)
    {
        await cache.CompanyAsync(request.CompanyId, ct);
        if (purposes.All(p => p.Key != request.Purpose))
        {
            throw ApiException.Validation("purpose", AccountingErrorCodes.UnknownPurpose);
        }

        await CheckGroupAsync(PostingGroupKind.Item, request.ItemGroupId, "itemGroupId", ct);
        await CheckGroupAsync(PostingGroupKind.Partner, request.PartnerGroupId, "partnerGroupId", ct);
        var account = await db.Accounts.AsNoTracking().FirstOrDefaultAsync(a => a.Id == request.AccountId && a.CompanyId == request.CompanyId, ct)
                      ?? throw ApiException.Validation("accountId", AccountingErrorCodes.AccountNotFound);
        if (account.IsGroup)
        {
            throw ApiException.Validation("accountId", AccountingErrorCodes.AccountNotPostable);
        }

        var rule = await db.PostingSetupRules.FirstOrDefaultAsync(r => r.CompanyId == request.CompanyId && r.Purpose == request.Purpose
                                                                       && r.ItemGroupId == request.ItemGroupId && r.PartnerGroupId == request.PartnerGroupId, ct);
        if (rule is null)
        {
            rule = new PostingSetupRule { CompanyId = request.CompanyId, Purpose = request.Purpose, ItemGroupId = request.ItemGroupId, PartnerGroupId = request.PartnerGroupId };
            db.PostingSetupRules.Add(rule);
        }

        rule.AccountId = account.Id;
        await db.SaveChangesAsync(ct);
        return new PostingRuleDto(rule.Id, rule.CompanyId, rule.Purpose, rule.ItemGroupId, rule.PartnerGroupId, account.Id, account.Code, account.NameAr, account.NameEn);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var rule = await db.PostingSetupRules.FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        db.PostingSetupRules.Remove(rule);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>
    /// The purposes without a company default, each with the account the country's chart template uses for it. A chart created before a
    /// later phase added its purposes lacks those accounts, and the documents that need them fail with <c>GL_POSTING_SETUP_MISSING</c>.
    /// </summary>
    [HttpGet("suggestions")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.View)]
    public Task<IReadOnlyList<PostingSuggestionDto>> Suggestions([FromQuery] Guid companyId, CancellationToken ct) =>
        chart.SuggestionsAsync(companyId, purposes.Select(p => p.Key), ct);

    /// <summary>Creates the missing template accounts and maps their purposes; returns the purposes mapped.</summary>
    [HttpPost("suggestions")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.Edit)]
    [HasPermission(AccountingModule.Accounts, PermissionAction.Create)]
    public Task<IReadOnlyList<string>> ApplySuggestions(ApplyPostingSuggestionsRequest request, CancellationToken ct)
    {
        var known = purposes.Select(p => p.Key).Distinct().ToList();
        if (request.Purposes?.FirstOrDefault(p => !known.Contains(p)) is not null)
        {
            throw ApiException.Validation("purposes", AccountingErrorCodes.UnknownPurpose);
        }

        return chart.ApplySuggestionsAsync(request.CompanyId, request.Purposes is { Count: > 0 } chosen ? chosen.ToList() : known, ct);
    }

    /// <summary>The account a document would post to: the most specific rule, then the company default.</summary>
    [HttpGet("resolve")]
    [HasPermission(AccountingModule.PostingSetup, PermissionAction.View)]
    public async Task<ResolvedAccountDto> Resolve([FromQuery] Guid companyId, [FromQuery] string purpose, [FromQuery] Guid? itemGroupId, [FromQuery] Guid? partnerGroupId,
        CancellationToken ct)
    {
        await cache.CompanyAsync(companyId, ct);
        var accountId = await setup.ResolveAsync(companyId, purpose, itemGroupId, partnerGroupId, ct);
        var account = await db.Accounts.AsNoTracking().FirstAsync(a => a.Id == accountId, ct);
        return new ResolvedAccountDto(purpose, itemGroupId, partnerGroupId, account.Id, account.Code, account.NameAr, account.NameEn);
    }
}
