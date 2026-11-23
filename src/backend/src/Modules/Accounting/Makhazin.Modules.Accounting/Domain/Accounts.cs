using Makhazin.Modules.Accounting.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Accounting.Domain;

public enum NormalBalance
{
    Debit,
    Credit,
}

/// <summary>Where an account appears in the financial statements.</summary>
public enum AccountCategory
{
    // Balance sheet: assets
    CashAndEquivalents,
    Receivables,
    Inventory,
    OtherCurrentAssets,
    FixedAssets,
    OtherNonCurrentAssets,

    // Balance sheet: liabilities and equity
    CurrentLiabilities,
    NonCurrentLiabilities,
    Equity,

    // Income statement
    Revenue,
    CostOfSales,
    OperatingExpenses,
    OtherIncome,
    OtherExpenses,
    IncomeTax,
}

/// <summary>Where an account's movement goes in the indirect cash-flow statement.</summary>
public enum CashFlowActivity
{
    /// <summary>Income statement accounts: they make up the net profit.</summary>
    None,

    /// <summary>Cash and cash equivalents: the statement explains their change.</summary>
    Cash,
    Operating,
    Investing,
    Financing,
}

public static class AccountRules
{
    public static NormalBalance DefaultNormalBalance(AccountType type) =>
        type is AccountType.Asset or AccountType.Expense ? NormalBalance.Debit : NormalBalance.Credit;

    public static AccountCategory DefaultCategory(AccountType type) => type switch
    {
        AccountType.Asset => AccountCategory.OtherCurrentAssets,
        AccountType.Liability => AccountCategory.CurrentLiabilities,
        AccountType.Equity => AccountCategory.Equity,
        AccountType.Revenue => AccountCategory.Revenue,
        _ => AccountCategory.OperatingExpenses,
    };

    public static CashFlowActivity DefaultCashFlow(AccountCategory category) => category switch
    {
        AccountCategory.CashAndEquivalents => CashFlowActivity.Cash,
        AccountCategory.Receivables or AccountCategory.Inventory or AccountCategory.OtherCurrentAssets or AccountCategory.CurrentLiabilities => CashFlowActivity.Operating,
        AccountCategory.FixedAssets or AccountCategory.OtherNonCurrentAssets => CashFlowActivity.Investing,
        AccountCategory.NonCurrentLiabilities or AccountCategory.Equity => CashFlowActivity.Financing,
        _ => CashFlowActivity.None,
    };

    public static bool IsBalanceSheet(AccountType type) => type is AccountType.Asset or AccountType.Liability or AccountType.Equity;

    /// <summary>The categories an account type may use.</summary>
    public static bool Fits(AccountType type, AccountCategory category) => type switch
    {
        AccountType.Asset => category <= AccountCategory.OtherNonCurrentAssets,
        AccountType.Liability => category is AccountCategory.CurrentLiabilities or AccountCategory.NonCurrentLiabilities,
        AccountType.Equity => category == AccountCategory.Equity,
        AccountType.Revenue => category is AccountCategory.Revenue or AccountCategory.OtherIncome,
        _ => category is AccountCategory.CostOfSales or AccountCategory.OperatingExpenses or AccountCategory.OtherExpenses or AccountCategory.IncomeTax,
    };
}

/// <summary>
/// An account of a company's chart (SPEC §8.1): a tree whose leaves take postings. Group accounts only sum
/// their children. Control accounts (receivables, payables, inventory, GRNI) take system postings only.
/// </summary>
public sealed class Account : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public Guid CompanyId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? ParentId { get; set; }

    /// <summary>1 for a root account.</summary>
    public int Level { get; set; } = 1;
    public AccountType Type { get; set; }
    public NormalBalance NormalBalance { get; set; }
    public AccountCategory Category { get; set; }
    public CashFlowActivity CashFlow { get; set; }

    /// <summary>A heading that sums its children; postings go to leaves only.</summary>
    public bool IsGroup { get; set; }

    /// <summary>Refuses manual journal lines: only the subledger documents post here.</summary>
    public bool IsControl { get; set; }
    public bool IsActive { get; set; } = true;

    /// <summary>A foreign-currency account (a USD bank): its lines are in this currency and it is revalued at period end.</summary>
    public string? CurrencyCode { get; set; }

    /// <summary>The posting purpose this account filled when the chart came from a template.</summary>
    public string? SystemRole { get; set; }
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public AccountInfo ToInfo() => new(Id, CompanyId, Code, NameAr, NameEn, Type, IsGroup, IsControl, IsActive, CurrencyCode, SystemRole);
}

/// <summary>A dimension (cost center, project, sales rep): its names and whether it is used.</summary>
public sealed class Dimension : Entity, IHasTimestamps, IHasRowVersion, IBilingualName
{
    public DimensionKind Kind { get; set; }
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>One value of a dimension, for example the cost center "Marketing". Values can form a tree.</summary>
public sealed class DimensionValue : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public DimensionKind Kind { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? ParentId { get; set; }

    /// <summary>Null: usable by every company of the tenant.</summary>
    public Guid? CompanyId { get; set; }

    /// <summary>The record of another module this value mirrors (a P12 sales rep, a P28 project).</summary>
    public Guid? ExternalId { get; set; }
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A currency the tenant uses (ISO 4217).</summary>
public sealed class Currency : Entity, IHasTimestamps, IHasRowVersion, IBilingualName
{
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string Symbol { get; set; } = "";

    /// <summary>Minor-unit decimals: base amounts are rounded to them.</summary>
    public int Decimals { get; set; } = 2;
    public bool IsActive { get; set; } = true;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>A daily rate, entered by hand (an external feed comes in P54): base units per one unit of the currency.</summary>
public sealed class ExchangeRate : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public DateOnly Date { get; set; }
    public decimal Rate { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// One posting-setup rule: the account for a purpose, optionally only for an item group (P9) and/or a
/// partner group (P6). A rule with neither is the company default.
/// </summary>
public sealed class PostingSetupRule : Entity, IHasTimestamps, IHasRowVersion
{
    public Guid CompanyId { get; set; }
    public string Purpose { get; set; } = "";
    public Guid? ItemGroupId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public Guid AccountId { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}
