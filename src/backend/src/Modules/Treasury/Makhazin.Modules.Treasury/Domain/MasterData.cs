using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Treasury.Domain;

/// <summary>
/// A cash box or a bank account (SPEC §8.4): several of each, per branch, in any currency. Each one posts to its own leaf
/// account of the chart; a foreign-currency one to an account fixed to that currency, which the period-end revaluation
/// (P5) adjusts. Master data: temporal table, recycle bin while it has no postings, custom fields.
/// </summary>
public sealed class TreasuryAccount : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public const string EntityType = "tr.account";

    public TreasuryAccountKind Kind { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string CurrencyCode { get; set; } = "";

    /// <summary>The leaf account of the chart the box or bank posts to; one treasury account per ledger account.</summary>
    public Guid GlAccountId { get; set; }

    public bool IsActive { get; set; } = true;

    /// <summary>A payment may take the balance below zero (an overdraft). Off for cash boxes by default.</summary>
    public bool AllowNegativeBalance { get; set; }

    public string? BankName { get; set; }
    public string? BankBranch { get; set; }
    public string? AccountNumber { get; set; }
    public string? Iban { get; set; }
    public string? SwiftCode { get; set; }
    public string? Notes { get; set; }
    public List<TreasuryAccountUser> Users { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];

    public TreasuryAccountInfo ToInfo() =>
        new(Id, Kind, Code, NameAr, NameEn, CompanyId, BranchId, CurrencyCode, GlAccountId, IsActive, AllowNegativeBalance, BankName, AccountNumber, Iban);
}

/// <summary>
/// A user of a cash box or bank account: its custodian, or a cashier allowed to receive and pay through it, up to a cash
/// payment limit (SPEC §4.1 "حد صرف نقدي"). Users without <c>sensitive.allTreasuryAccounts</c> see only the accounts that list them.
/// </summary>
public sealed class TreasuryAccountUser : Entity
{
    public Guid AccountId { get; set; }
    public Guid UserId { get; set; }
    public bool IsCustodian { get; set; }
    public bool CanReceive { get; set; } = true;
    public bool CanPay { get; set; } = true;

    /// <summary>The largest single payment, in the account's currency; null means no limit.</summary>
    public decimal? PaymentLimit { get; set; }
}

/// <summary>A book of numbered cheque leaves of a bank account. Issuing a cheque without a number takes the next free leaf.</summary>
public sealed class ChequeBook : Entity, IHasTimestamps
{
    public Guid BankAccountId { get; set; }
    public string Code { get; set; } = "";
    public long FirstNumber { get; set; }
    public long LastNumber { get; set; }
    public long NextNumber { get; set; }

    /// <summary>Digits of a cheque number (leading zeros), from the first number as typed.</summary>
    public int Width { get; set; }

    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }

    public string Format(long number) => number.ToString(System.Globalization.CultureInfo.InvariantCulture).PadLeft(Width, '0');

    public long Remaining => Math.Max(0, LastNumber - NextNumber + 1);
}

/// <summary>
/// A category of simple expenses (SPEC §8.4, the Starter package): rent, electricity, stationery... mapped to an expense
/// account of its company. An expense line may carry a tax code (P8).
/// </summary>
public sealed class ExpenseCategory : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public Guid CompanyId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid AccountId { get; set; }
    public Guid? CostCenterId { get; set; }
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>
/// An employee who holds custody (عهدة). There is no HR module before P38, so the employee is this simple record (optionally
/// linked to a user); P38 will link it to the employee file. Custody balances are the sum of <see cref="CustodyEntry"/> rows.
/// </summary>
public sealed class Custodian : Entity, IHasTimestamps, IHasRowVersion, ISoftDeletable, IBilingualName
{
    public Guid CompanyId { get; set; }
    public Guid? BranchId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? UserId { get; set; }
    public string? JobTitle { get; set; }
    public string? Phone { get; set; }
    public bool IsActive { get; set; } = true;
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
    public DateTimeOffset? DeletedAt { get; set; }
    public Guid? DeletedBy { get; set; }
    public byte[] RowVersion { get; set; } = [];
}

/// <summary>Treasury settings of a company.</summary>
public sealed class TreasurySettings : Entity, IHasTimestamps
{
    public Guid CompanyId { get; set; }

    /// <summary>The cheque-due alert tells about cheques due within this many days (SPEC §4.5).</summary>
    public int ChequeDueAlertDays { get; set; } = 3;

    /// <summary>Days either side a statement line and a book line may differ by for an amount-and-date match suggestion.</summary>
    public int MatchDateWindowDays { get; set; } = 3;

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}
