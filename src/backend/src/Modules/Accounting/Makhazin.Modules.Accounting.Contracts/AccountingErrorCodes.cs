namespace Makhazin.Modules.Accounting.Contracts;

/// <summary>The error codes of the general ledger. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class AccountingErrorCodes
{
    // Posting (IJournalPoster)
    public const string Unbalanced = "GL_UNBALANCED";
    public const string EmptyEntry = "GL_EMPTY_ENTRY";
    public const string InvalidLine = "GL_INVALID_LINE";
    public const string TooManyLines = "GL_TOO_MANY_LINES";
    public const string AccountNotFound = "GL_ACCOUNT_NOT_FOUND";
    public const string AccountNotPostable = "GL_ACCOUNT_NOT_POSTABLE";
    public const string AccountInactive = "GL_ACCOUNT_INACTIVE";
    public const string ControlAccount = "GL_CONTROL_ACCOUNT";
    public const string AccountCurrencyMismatch = "GL_ACCOUNT_CURRENCY_MISMATCH";
    public const string BranchRequired = "GL_BRANCH_REQUIRED";
    public const string UnknownBranch = "GL_UNKNOWN_BRANCH";
    public const string CurrencyRequired = "GL_CURRENCY_REQUIRED";
    public const string UnknownCurrency = "GL_UNKNOWN_CURRENCY";
    public const string RateRequired = "GL_RATE_REQUIRED";
    public const string RateMissing = "GL_RATE_MISSING";
    public const string PeriodClosed = "GL_PERIOD_CLOSED";
    public const string CompanyNotFound = "GL_COMPANY_NOT_FOUND";
    public const string UnknownDimension = "GL_UNKNOWN_DIMENSION";
    public const string InvalidSplit = "GL_INVALID_SPLIT";
    public const string AlreadyPosted = "GL_ALREADY_POSTED";
    public const string EntryNotFound = "GL_ENTRY_NOT_FOUND";
    public const string AlreadyReversed = "GL_ALREADY_REVERSED";
    public const string LedgerImmutable = "GL_LEDGER_IMMUTABLE";

    // Posting setup
    public const string PostingSetupMissing = "GL_POSTING_SETUP_MISSING";
    public const string UnknownPurpose = "GL_UNKNOWN_PURPOSE";
    public const string UnknownPostingGroup = "GL_UNKNOWN_POSTING_GROUP";

    // Chart of accounts
    public const string ChartNotEmpty = "GL_CHART_NOT_EMPTY";
    public const string UnknownTemplate = "GL_UNKNOWN_TEMPLATE";
    public const string AccountHasEntries = "GL_ACCOUNT_HAS_ENTRIES";
    public const string AccountHasChildren = "GL_ACCOUNT_HAS_CHILDREN";
    public const string AccountInUse = "GL_ACCOUNT_IN_USE";
    public const string InvalidParent = "GL_INVALID_PARENT";

    // Periods and year-end
    public const string YearExists = "GL_YEAR_EXISTS";
    public const string YearClosed = "GL_YEAR_CLOSED";
    public const string YearOpen = "GL_YEAR_OPEN";
    public const string PreviousYearOpen = "GL_PREVIOUS_YEAR_OPEN";
    public const string NextYearClosed = "GL_NEXT_YEAR_CLOSED";
    public const string NothingToClose = "GL_NOTHING_TO_CLOSE";

    // Journals
    public const string AutoReversalPosted = "GL_AUTO_REVERSAL_POSTED";
    public const string RevaluationExists = "GL_REVALUATION_EXISTS";
    public const string ReportTooLarge = "GL_REPORT_TOO_LARGE";
}
