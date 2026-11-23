using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Treasury.Domain;

// ------------------------------------------------------------------------------------------------
// The cheque state machine (ADR 0008)
// ------------------------------------------------------------------------------------------------

public enum IncomingChequeAction
{
    Deposit,
    Collect,
    Bounce,

    /// <summary>Only through the cancellation of the receipt that brought the cheque.</summary>
    Cancel,
}

public enum OutgoingChequeAction
{
    Clear,
    Cancel,
}

/// <summary>Which side of a cheque step's entry an account is on. <see cref="Counterpart"/> is the payer or payee (partner) or the voucher's account.</summary>
public enum ChequeLeg
{
    NotesReceivable,
    ChequesUnderCollection,
    Bank,
    NotesPayable,
    Counterpart,
}

/// <summary>The debit and credit of a cheque step (PHASES P7 accounting table), and the step key the entry is posted under.</summary>
public sealed record ChequeEntryRule(ChequeLeg Debit, ChequeLeg Credit, string Step);

public static class ChequeRules
{
    /// <summary>The status an incoming cheque moves to, or <c>TR_INVALID_CHEQUE_TRANSITION</c>.</summary>
    public static IncomingChequeStatus Next(IncomingChequeStatus from, IncomingChequeAction action) => (from, action) switch
    {
        (IncomingChequeStatus.InSafe, IncomingChequeAction.Deposit) => IncomingChequeStatus.Deposited,
        (IncomingChequeStatus.Deposited, IncomingChequeAction.Collect) => IncomingChequeStatus.Collected,
        (IncomingChequeStatus.Deposited, IncomingChequeAction.Bounce) => IncomingChequeStatus.Bounced,
        (IncomingChequeStatus.InSafe, IncomingChequeAction.Cancel) => IncomingChequeStatus.Cancelled,
        _ => throw Invalid(from.ToString(), action.ToString()),
    };

    public static OutgoingChequeStatus Next(OutgoingChequeStatus from, OutgoingChequeAction action) => (from, action) switch
    {
        (OutgoingChequeStatus.Issued, OutgoingChequeAction.Clear) => OutgoingChequeStatus.Cleared,
        (OutgoingChequeStatus.Issued, OutgoingChequeAction.Cancel) => OutgoingChequeStatus.Cancelled,
        _ => throw Invalid(from.ToString(), action.ToString()),
    };

    public static bool CanApply(IncomingChequeStatus from, IncomingChequeAction action)
    {
        try
        {
            Next(from, action);
            return true;
        }
        catch (ApiException)
        {
            return false;
        }
    }

    public static bool CanApply(OutgoingChequeStatus from, OutgoingChequeAction action)
    {
        try
        {
            Next(from, action);
            return true;
        }
        catch (ApiException)
        {
            return false;
        }
    }

    /// <summary>
    /// The entry of an incoming step. Cancelling posts nothing of its own: the receipt's reversal takes the cheque back off
    /// notes receivable.
    /// </summary>
    public static ChequeEntryRule? Entry(IncomingChequeAction action) => action switch
    {
        IncomingChequeAction.Deposit => new ChequeEntryRule(ChequeLeg.ChequesUnderCollection, ChequeLeg.NotesReceivable, ChequeSteps.Deposited),
        IncomingChequeAction.Collect => new ChequeEntryRule(ChequeLeg.Bank, ChequeLeg.ChequesUnderCollection, ChequeSteps.Collected),
        IncomingChequeAction.Bounce => new ChequeEntryRule(ChequeLeg.Counterpart, ChequeLeg.ChequesUnderCollection, ChequeSteps.Bounced),
        _ => null,
    };

    /// <summary>The entry of an outgoing step: clearing moves the liability from notes payable to the bank; cancelling gives it back to the payee.</summary>
    public static ChequeEntryRule Entry(OutgoingChequeAction action) => action switch
    {
        OutgoingChequeAction.Clear => new ChequeEntryRule(ChequeLeg.NotesPayable, ChequeLeg.Bank, ChequeSteps.Cleared),
        _ => new ChequeEntryRule(ChequeLeg.NotesPayable, ChequeLeg.Counterpart, ChequeSteps.Cancelled),
    };

    /// <summary>Where an incoming cheque stood at the end of <paramref name="date"/>: null when it was not held yet or already gone.</summary>
    public static IncomingChequeStatus? StatusOn(DateOnly date, DateOnly receivedOn, DateOnly? depositedOn, DateOnly? closedOn)
    {
        if (receivedOn > date || (closedOn is { } closed && closed <= date))
        {
            return null;
        }

        return depositedOn is { } deposited && deposited <= date ? IncomingChequeStatus.Deposited : IncomingChequeStatus.InSafe;
    }

    /// <summary>Whether an outgoing cheque was still issued (on notes payable) at the end of <paramref name="date"/>.</summary>
    public static bool OutstandingOn(DateOnly date, DateOnly issuedOn, DateOnly? closedOn) => issuedOn <= date && (closedOn is not { } closed || closed > date);

    private static ApiException Invalid(string from, string action) =>
        ApiException.Conflict(TreasuryErrorCodes.InvalidChequeTransition, details: new { status = from, action });
}

// ------------------------------------------------------------------------------------------------
// Vouchers: the account side in its own currency
// ------------------------------------------------------------------------------------------------

public static class VoucherMath
{
    /// <summary>
    /// What enters or leaves the account, in its currency, for counterparts worth <paramref name="amountBase"/>: the voucher amount
    /// when both share a currency, the base amount for a base-currency account, otherwise the amount given (with the rate it
    /// implies, base per unit of the account currency, rounded to 8 places).
    /// </summary>
    public static (decimal AccountAmount, decimal AccountRate) AccountSide(decimal amount, decimal amountBase, decimal voucherRate, string voucherCurrency,
        string accountCurrency, string baseCurrency, decimal? accountAmount)
    {
        if (string.Equals(voucherCurrency, accountCurrency, StringComparison.OrdinalIgnoreCase))
        {
            return (amount, voucherRate);
        }

        if (string.Equals(accountCurrency, baseCurrency, StringComparison.OrdinalIgnoreCase))
        {
            return (amountBase, 1m);
        }

        if (accountAmount is not > 0)
        {
            throw ApiException.Validation("accountAmount", "REQUIRED");
        }

        return (accountAmount.Value, Math.Round(amountBase / accountAmount.Value, 8, MidpointRounding.AwayFromZero));
    }
}

// ------------------------------------------------------------------------------------------------
// Transfers between accounts of different currencies
// ------------------------------------------------------------------------------------------------

/// <param name="Difference">To base minus from base: positive is a realized gain, negative a loss.</param>
public sealed record TransferAmounts(decimal Amount, decimal FromRate, decimal AmountBase, decimal ToAmount, decimal ToRate, decimal ToAmountBase, decimal Difference);

public static class TransferMath
{
    /// <summary>
    /// The two sides of a transfer. One currency: the same amount arrives at the same rate. Two currencies: the amount that arrives
    /// is the one given (what the bank paid out), or else the amount converted through base at the two rates; each side is booked
    /// at its own rate and the difference in base currency is the realized FX of the exchange.
    /// </summary>
    public static TransferAmounts Compute(decimal amount, decimal fromRate, string fromCurrency, decimal? toAmount, decimal toRate, string toCurrency,
        int toDecimals, int baseDecimals)
    {
        if (amount <= 0)
        {
            throw ApiException.Validation("amount", "MUST_BE_POSITIVE");
        }

        if (fromRate <= 0 || toRate <= 0)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.RateRequired);
        }

        var fromBase = FxMath.ToBase(amount, fromRate, baseDecimals);
        if (string.Equals(fromCurrency, toCurrency, StringComparison.OrdinalIgnoreCase))
        {
            if (toAmount is { } given && given != amount)
            {
                throw ApiException.Validation("toAmount", "MUST_EQUAL_AMOUNT");
            }

            return new TransferAmounts(amount, fromRate, fromBase, amount, fromRate, fromBase, 0m);
        }

        var arriving = toAmount ?? Math.Round(amount * fromRate / toRate, toDecimals, MidpointRounding.AwayFromZero);
        if (arriving <= 0)
        {
            throw ApiException.Validation("toAmount", "MUST_BE_POSITIVE");
        }

        var toBase = FxMath.ToBase(arriving, toRate, baseDecimals);
        return new TransferAmounts(amount, fromRate, fromBase, arriving, toRate, toBase, toBase - fromBase);
    }
}

// ------------------------------------------------------------------------------------------------
// Custody settlement
// ------------------------------------------------------------------------------------------------

/// <param name="CustodyCredit">What leaves the custody: expenses + returned - reimbursed.</param>
/// <param name="Remaining">The custody still open after the settlement.</param>
public sealed record CustodyResult(decimal Open, decimal Expenses, decimal Returned, decimal Reimbursed, decimal CustodyCredit, decimal Remaining);

public static class CustodyMath
{
    /// <summary>
    /// Settles <paramref name="expenses"/> against an open custody of <paramref name="open"/>, with cash <paramref name="returned"/>
    /// to a box or <paramref name="reimbursed"/> to the employee. Reimbursing is only for expenses above the custody, and then
    /// closes it exactly; the settlement can never take more than is open.
    /// </summary>
    public static CustodyResult Settle(decimal open, decimal expenses, decimal returned, decimal reimbursed)
    {
        if (expenses < 0 || returned < 0 || reimbursed < 0)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.InvalidCustodySettlement, "Amounts are never negative.");
        }

        if (returned > 0 && reimbursed > 0)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.InvalidCustodySettlement, "Cash is either given back or paid out, not both.");
        }

        var credit = expenses + returned - reimbursed;
        if (credit <= 0)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.InvalidCustodySettlement, "The settlement must take something off the custody.");
        }

        if (credit > open)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.CustodyExceeded, details: new { open, settled = credit });
        }

        if (reimbursed > 0 && credit != open)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.InvalidCustodySettlement, "Reimbursing the employee closes the custody: pay only what the expenses exceed it by.");
        }

        return new CustodyResult(open, expenses, returned, reimbursed, credit, open - credit);
    }

    /// <summary>Closes a custody: the unused cash comes back, or the employee is paid what they spent above it.</summary>
    public static (decimal Returned, decimal Reimbursed) Close(decimal open, decimal expenses) =>
        expenses <= open ? (open - expenses, 0m) : (0m, expenses - open);

    /// <summary>
    /// How long a custody has been open: the date of the oldest advance not yet covered, taking settlements first-in, first-out.
    /// Null when nothing is open.
    /// </summary>
    public static DateOnly? OldestOpenAdvance(IEnumerable<(DateOnly Date, decimal Amount)> entries)
    {
        var ordered = entries.OrderBy(e => e.Date).ToList();
        var settled = -ordered.Where(e => e.Amount < 0).Sum(e => e.Amount);
        foreach (var advance in ordered.Where(e => e.Amount > 0))
        {
            if (settled >= advance.Amount)
            {
                settled -= advance.Amount;
                continue;
            }

            return advance.Date;
        }

        return null;
    }
}

// ------------------------------------------------------------------------------------------------
// Bank reconciliation
// ------------------------------------------------------------------------------------------------

/// <summary>A statement line for matching: signed (deposit positive), in the account currency.</summary>
public sealed record StatementItem(Guid Id, DateOnly Date, decimal Amount, string? Reference, string? Description);

/// <summary>A book (ledger) line of the bank's account for matching: debit positive, in the account currency.</summary>
public sealed record BookItem(Guid Id, DateOnly Date, decimal Amount, string? Reference, string? SourceNumber, string? Description);

public sealed record MatchOptions(int DateWindowDays = 3, int ReferenceWindowDays = 31);

public enum MatchRule
{
    /// <summary>Same amount and a reference of one found in the other (a cheque number, a voucher number), within the reference window.</summary>
    AmountAndReference,

    /// <summary>Same amount within the date window, and no other line with the same claim.</summary>
    AmountAndDate,
}

public sealed record MatchSuggestion(Guid StatementLineId, Guid BookLineId, MatchRule Rule, int Score, int DayGap);

public static class MatchingRules
{
    /// <summary>
    /// Rule-based one-to-one suggestions. Every pair needs the same signed amount. A reference match wins within
    /// <see cref="MatchOptions.ReferenceWindowDays"/>; otherwise the dates must be within <see cref="MatchOptions.DateWindowDays"/>,
    /// and a pair is suggested only when no other unmatched line has an equal claim (two equal amounts on one day are left to the user).
    /// The best pairs go first (reference, then the closest dates); each line is used once.
    /// </summary>
    public static IReadOnlyList<MatchSuggestion> Suggest(IReadOnlyList<StatementItem> statement, IReadOnlyList<BookItem> book, MatchOptions? options = null)
    {
        options ??= new MatchOptions();
        var byAmount = book.ToLookup(b => b.Amount);
        var candidates = new List<MatchSuggestion>();
        foreach (var s in statement)
        {
            var statementText = Compact($"{s.Reference} {s.Description}");
            var statementRef = Compact(s.Reference);
            foreach (var b in byAmount[s.Amount])
            {
                var gap = Math.Abs(s.Date.DayNumber - b.Date.DayNumber);
                var referenced = References(b).Any(r => statementText.Contains(r, StringComparison.Ordinal))
                                 || (statementRef.Length >= MinReference && Compact($"{b.Reference} {b.SourceNumber} {b.Description}").Contains(statementRef, StringComparison.Ordinal));
                if (referenced && gap <= options.ReferenceWindowDays)
                {
                    candidates.Add(new MatchSuggestion(s.Id, b.Id, MatchRule.AmountAndReference, 1000 - gap, gap));
                }
                else if (gap <= options.DateWindowDays)
                {
                    candidates.Add(new MatchSuggestion(s.Id, b.Id, MatchRule.AmountAndDate, 100 - gap, gap));
                }
            }
        }

        var usedStatement = new HashSet<Guid>();
        var usedBook = new HashSet<Guid>();
        var result = new List<MatchSuggestion>();
        foreach (var c in candidates.OrderByDescending(c => c.Score).ThenBy(c => c.DayGap))
        {
            if (usedStatement.Contains(c.StatementLineId) || usedBook.Contains(c.BookLineId))
            {
                continue;
            }

            if (c.Rule == MatchRule.AmountAndDate && candidates.Any(o => o != c && o.Score == c.Score
                                                                    && ((o.StatementLineId == c.StatementLineId && !usedBook.Contains(o.BookLineId))
                                                                        || (o.BookLineId == c.BookLineId && !usedStatement.Contains(o.StatementLineId)))))
            {
                continue; // ambiguous: another line has the same claim
            }

            usedStatement.Add(c.StatementLineId);
            usedBook.Add(c.BookLineId);
            result.Add(c);
        }

        return result;
    }

    private const int MinReference = 4;

    private static IEnumerable<string> References(BookItem b) =>
        new[] { b.Reference, b.SourceNumber }.Select(Compact).Where(r => r.Length >= MinReference).Distinct();

    /// <summary>Upper-case letters and digits only (Arabic digits read as 0-9), so "CHQ-100234" contains "100234".</summary>
    public static string Compact(string? text) =>
        new(ArabicText.Normalize(text).ToUpperInvariant().Where(char.IsLetterOrDigit).ToArray());
}

/// <summary>The figures of a reconciliation.</summary>
public sealed record ReconciliationFigures(decimal StatementBalance, decimal BookBalance, decimal UnmatchedStatement, decimal UnmatchedBook,
    decimal AdjustedStatement, decimal AdjustedBook, decimal Difference);

public static class ReconciliationMath
{
    /// <summary>
    /// The statement balance plus the book lines the bank has not shown yet (deposits in transit, unpresented cheques) must equal the
    /// book balance plus the statement lines the books do not have yet (charges, interest). The difference is zero when reconciled.
    /// </summary>
    public static ReconciliationFigures Compute(decimal statementBalance, decimal bookBalance, decimal unmatchedStatement, decimal unmatchedBook)
    {
        var adjustedStatement = statementBalance + unmatchedBook;
        var adjustedBook = bookBalance + unmatchedStatement;
        return new ReconciliationFigures(statementBalance, bookBalance, unmatchedStatement, unmatchedBook, adjustedStatement, adjustedBook,
            adjustedStatement - adjustedBook);
    }
}
