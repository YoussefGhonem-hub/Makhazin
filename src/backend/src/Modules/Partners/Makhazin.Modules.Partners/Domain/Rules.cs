using System.Text;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Partners.Domain;

// ------------------------------------------------------------------------------------------------
// Tax numbers, national IDs and commercial registrations (format checks per country)
// ------------------------------------------------------------------------------------------------

public sealed record IdError(string Field, string Code);

public static class TaxIds
{
    /// <summary>Digits only: Arabic-Indic digits become 0-9; spaces, dashes, dots and slashes go. Null when nothing is left.</summary>
    public static string? Digits(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
        {
            return null;
        }

        var sb = new StringBuilder(value.Length);
        foreach (var c in value)
        {
            switch (c)
            {
                case >= '0' and <= '9':
                    sb.Append(c);
                    break;
                case >= '٠' and <= '٩':
                    sb.Append((char)('0' + (c - '٠')));
                    break;
                case >= '۰' and <= '۹':
                    sb.Append((char)('0' + (c - '۰')));
                    break;
                case ' ' or '-' or '.' or '/' or '_' or '\t':
                    break;
                default:
                    sb.Append(c); // kept, so a letter makes the format check fail
                    break;
            }
        }

        return sb.Length == 0 ? null : sb.ToString();
    }

    /// <summary>
    /// The stored form of a tax id: digits for Egypt and Saudi Arabia (so 123-456-789 and ١٢٣٤٥٦٧٨٩ are the same),
    /// the trimmed text for foreign partners.
    /// </summary>
    public static string? Normalize(string? value, string country, PartnerType type) =>
        string.IsNullOrWhiteSpace(value) ? null
        : type == PartnerType.Foreign || country is not ("EG" or "SA") ? value.Trim().ToUpperInvariant()
        : Digits(value);

    /// <summary>
    /// Format checks (SPEC §6, §7; e-invoicing needs them right):
    /// Egypt — tax registration number 9 digits; national ID 14 digits starting with 2 or 3 (the century) followed by a valid birth date.
    /// Saudi Arabia — VAT number 15 digits starting and ending with 3; national or iqama ID 10 digits starting with 1 or 2; commercial registration 10 digits.
    /// Foreign partners and other countries are not checked.
    /// </summary>
    public static IReadOnlyList<IdError> Check(string country, PartnerType type, string? taxNumber, string? nationalId, string? commercialRegistration)
    {
        var errors = new List<IdError>();
        if (type == PartnerType.Foreign)
        {
            return errors;
        }

        var tax = Digits(taxNumber);
        var id = Digits(nationalId);
        var cr = Digits(commercialRegistration);
        switch (country)
        {
            case "EG":
                if (tax is not null && !IsEgyptianTaxNumber(tax))
                {
                    errors.Add(new IdError("taxNumber", PartnersErrorCodes.InvalidTaxNumber));
                }

                if (id is not null && !IsEgyptianNationalId(id))
                {
                    errors.Add(new IdError("nationalId", PartnersErrorCodes.InvalidNationalId));
                }

                if (cr is not null && (cr.Length > 20 || !AllDigits(cr)))
                {
                    errors.Add(new IdError("commercialRegistration", PartnersErrorCodes.InvalidCommercialRegistration));
                }

                break;
            case "SA":
                if (tax is not null && !IsSaudiVatNumber(tax))
                {
                    errors.Add(new IdError("taxNumber", PartnersErrorCodes.InvalidTaxNumber));
                }

                if (id is not null && !IsSaudiNationalId(id))
                {
                    errors.Add(new IdError("nationalId", PartnersErrorCodes.InvalidNationalId));
                }

                if (cr is not null && (cr.Length != 10 || !AllDigits(cr)))
                {
                    errors.Add(new IdError("commercialRegistration", PartnersErrorCodes.InvalidCommercialRegistration));
                }

                break;
        }

        return errors;
    }

    /// <summary>The Egyptian Tax Authority's tax registration number: 9 digits.</summary>
    public static bool IsEgyptianTaxNumber(string digits) => digits.Length == 9 && AllDigits(digits);

    /// <summary>The Egyptian national ID: 14 digits, a century digit (2 = 1900s, 3 = 2000s), then YYMMDD of a real date.</summary>
    public static bool IsEgyptianNationalId(string digits)
    {
        if (digits.Length != 14 || !AllDigits(digits) || digits[0] is not ('2' or '3'))
        {
            return false;
        }

        var year = (digits[0] == '2' ? 1900 : 2000) + int.Parse(digits.AsSpan(1, 2));
        var month = int.Parse(digits.AsSpan(3, 2));
        var day = int.Parse(digits.AsSpan(5, 2));
        return month is >= 1 and <= 12 && day >= 1 && day <= DateTime.DaysInMonth(year, month);
    }

    /// <summary>ZATCA's VAT registration number: 15 digits, beginning and ending with 3.</summary>
    public static bool IsSaudiVatNumber(string digits) => digits.Length == 15 && AllDigits(digits) && digits[0] == '3' && digits[^1] == '3';

    /// <summary>A Saudi national ID (starts with 1) or resident iqama (starts with 2): 10 digits.</summary>
    public static bool IsSaudiNationalId(string digits) => digits.Length == 10 && AllDigits(digits) && digits[0] is '1' or '2';

    private static bool AllDigits(string s) => s.All(c => c is >= '0' and <= '9');
}

public static class PhoneKeys
{
    /// <summary>
    /// The key two phone numbers share when they are the same line: digits only, international prefix and the
    /// country code (20 for Egypt, 966 for Saudi Arabia) dropped, then the trunk zero. 010 1234 5678, +20 10 1234 5678
    /// and 00201012345678 all become 1012345678.
    /// </summary>
    public static string? Normalize(string? phone)
    {
        var digits = TaxIds.Digits(phone?.Replace("+", ""));
        if (digits is null || !digits.All(char.IsAsciiDigit))
        {
            return null;
        }

        if (digits.StartsWith("00", StringComparison.Ordinal))
        {
            digits = digits[2..];
        }

        if (digits.StartsWith("20", StringComparison.Ordinal) && digits.Length >= 11)
        {
            digits = digits[2..];
        }
        else if (digits.StartsWith("966", StringComparison.Ordinal) && digits.Length >= 11)
        {
            digits = digits[3..];
        }

        digits = digits.TrimStart('0');
        return digits.Length < 6 ? null : digits;
    }
}

// ------------------------------------------------------------------------------------------------
// Payment terms: due dates from the document date
// ------------------------------------------------------------------------------------------------

public sealed record InstallmentRule(int Sequence, decimal Percent, int Days);

public static class PaymentSchedule
{
    /// <summary>
    /// The due dates of <paramref name="amount"/> (positive) under the terms:
    /// <list type="bullet">
    /// <item>Net: the document date + days (0 = cash).</item>
    /// <item>End of month: the last day of the document's month + days.</item>
    /// <item>Installments: each installment's share of the amount, due its own days after the document date; shares are
    /// rounded to the currency and the last one takes the remainder.</item>
    /// </list>
    /// </summary>
    public static IReadOnlyList<DueInstallment> Compute(PaymentTermKind kind, int days, IReadOnlyList<InstallmentRule> installments, DateOnly documentDate,
        decimal amount, int decimals)
    {
        switch (kind)
        {
            case PaymentTermKind.Net:
                return [new DueInstallment(1, documentDate.AddDays(days), amount)];
            case PaymentTermKind.EndOfMonth:
                var monthEnd = new DateOnly(documentDate.Year, documentDate.Month, DateTime.DaysInMonth(documentDate.Year, documentDate.Month));
                return [new DueInstallment(1, monthEnd.AddDays(days), amount)];
            default:
                if (installments.Count == 0)
                {
                    return [new DueInstallment(1, documentDate, amount)];
                }

                var ordered = installments.OrderBy(i => i.Sequence).ToList();
                var result = new List<DueInstallment>(ordered.Count);
                var left = amount;
                for (var i = 0; i < ordered.Count; i++)
                {
                    var share = i == ordered.Count - 1 ? left : Math.Round(amount * ordered[i].Percent / 100m, decimals, MidpointRounding.AwayFromZero);
                    left -= share;
                    result.Add(new DueInstallment(i + 1, documentDate.AddDays(ordered[i].Days), share));
                }

                return result;
        }
    }

    /// <summary>Installment percentages must be positive and add up to 100, and days must not go backwards.</summary>
    public static bool AreValid(IReadOnlyList<InstallmentRule> installments) =>
        installments.Count > 0 && installments.All(i => i.Percent > 0 && i.Days >= 0) && installments.Sum(i => i.Percent) == 100m
        && installments.OrderBy(i => i.Sequence).Select(i => i.Days).Zip(installments.OrderBy(i => i.Sequence).Select(i => i.Days).Skip(1)).All(p => p.First <= p.Second);

    /// <summary>
    /// Splits a base amount over a schedule in proportion to the installment amounts; the last installment takes the
    /// remainder, so the base parts add up exactly.
    /// </summary>
    public static IReadOnlyList<decimal> SplitBase(IReadOnlyList<decimal> amounts, decimal amountBase, int baseDecimals)
    {
        var total = amounts.Sum();
        var result = new List<decimal>(amounts.Count);
        var left = amountBase;
        for (var i = 0; i < amounts.Count; i++)
        {
            var part = i == amounts.Count - 1 || total == 0 ? left : Math.Round(amountBase * amounts[i] / total, baseDecimals, MidpointRounding.AwayFromZero);
            left -= part;
            result.Add(part);
        }

        return result;
    }
}

// ------------------------------------------------------------------------------------------------
// Settlement: what each item gives, and what the general ledger must post so it stays in step
// ------------------------------------------------------------------------------------------------

/// <summary>An open item as settlement sees it. <see cref="Remaining"/> and <see cref="RemainingBase"/> are debit-positive.</summary>
public sealed record OpenItem(Guid Id, Guid AccountId, decimal Remaining, decimal RemainingBase, DateOnly Date, DateOnly DueDate, long Number);

/// <summary>What a settlement takes from an item, with the item's sign.</summary>
public sealed record Consumption(Guid EntryId, Guid AccountId, decimal Amount, decimal AmountBase);

/// <summary>
/// How the subledger balance of a control account changes (debit-positive): the general ledger posts the same
/// movement on that account, so both always hold the same amounts.
/// </summary>
public sealed record AccountDelta(Guid AccountId, decimal Amount, decimal AmountBase);

/// <param name="FxDifference">The realized difference: positive is a gain, negative a loss. It equals the sum of the base deltas.</param>
public sealed record SettlementResult(IReadOnlyList<Consumption> Lines, IReadOnlyList<AccountDelta> Deltas, decimal Amount, decimal FxDifference);

/// <summary>One control-account line of a settlement's entry: amounts in the item currency, explicit base amounts.</summary>
public sealed record ControlLine(Guid AccountId, decimal Debit, decimal Credit, decimal DebitBase, decimal CreditBase);

public static class SettlementMath
{
    /// <summary>
    /// Applies the allocations (positive amounts in the items' currency) to the items.
    /// <list type="bullet">
    /// <item>An item gives at most its remaining amount; the debit side and the credit side give the same total.</item>
    /// <item>The base amount an item gives is its remaining base in proportion (rounded), or all of it when it closes, so a
    /// closed item leaves at exactly its booked base amount.</item>
    /// <item>The subledger change per control account is minus what its items gave; the GL posts it. Between items of one
    /// account at different rates the change is the realized FX difference; between accounts (an advance applied to an
    /// invoice) it moves the amount from one control account to the other.</item>
    /// </list>
    /// </summary>
    public static SettlementResult Settle(IReadOnlyList<OpenItem> items, IReadOnlyList<SettlementAllocation> allocations, int baseDecimals)
    {
        if (allocations.Count < 2 || allocations.Select(a => a.EntryId).Distinct().Count() != allocations.Count)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.InvalidAllocation, "A settlement matches at least two different items, each once.");
        }

        var byId = items.ToDictionary(i => i.Id);
        var lines = new List<Consumption>(allocations.Count);
        decimal debitSide = 0, creditSide = 0;
        foreach (var allocation in allocations)
        {
            if (!byId.TryGetValue(allocation.EntryId, out var item))
            {
                throw ApiException.NotFound(PartnersErrorCodes.EntryNotFound);
            }

            if (item.Remaining == 0)
            {
                throw ApiException.Conflict(PartnersErrorCodes.EntryClosed, details: new { entryId = item.Id });
            }

            var amount = allocation.Amount;
            if (amount <= 0)
            {
                throw ApiException.BadRequest(PartnersErrorCodes.InvalidAllocation, details: new { entryId = item.Id, amount });
            }

            var open = Math.Abs(item.Remaining);
            if (amount > open)
            {
                throw ApiException.Conflict(PartnersErrorCodes.OverApplied, details: new { entryId = item.Id, amount, remaining = open });
            }

            var sign = Math.Sign(item.Remaining);
            var amountBase = amount == open
                ? item.RemainingBase
                : Math.Round(item.RemainingBase * amount / open, baseDecimals, MidpointRounding.AwayFromZero);
            lines.Add(new Consumption(item.Id, item.AccountId, sign * amount, amountBase));
            if (sign > 0)
            {
                debitSide += amount;
            }
            else
            {
                creditSide += amount;
            }
        }

        if (debitSide != creditSide || debitSide == 0)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.UnbalancedSettlement, "The debit and credit sides must match.",
                new { debit = debitSide, credit = creditSide });
        }

        var deltas = lines.GroupBy(l => l.AccountId)
            .Select(g => new AccountDelta(g.Key, -g.Sum(l => l.Amount), -g.Sum(l => l.AmountBase)))
            .Where(d => d.Amount != 0 || d.AmountBase != 0)
            .ToList();
        return new SettlementResult(lines, deltas, debitSide, deltas.Sum(d => d.AmountBase));
    }

    /// <summary>
    /// The control-account lines that post <paramref name="deltas"/>. A delta whose amount and base amount point the
    /// same way is one line; when they point opposite ways (items at very different rates), the amount and the base
    /// difference go on two lines, because a journal line is either a debit or a credit.
    /// </summary>
    public static IReadOnlyList<ControlLine> ControlLines(IReadOnlyList<AccountDelta> deltas)
    {
        var lines = new List<ControlLine>();
        foreach (var d in deltas)
        {
            if (d.Amount >= 0 && d.AmountBase >= 0)
            {
                lines.Add(new ControlLine(d.AccountId, d.Amount, 0, d.AmountBase, 0));
            }
            else if (d.Amount <= 0 && d.AmountBase <= 0)
            {
                lines.Add(new ControlLine(d.AccountId, 0, -d.Amount, 0, -d.AmountBase));
            }
            else
            {
                lines.Add(d.Amount > 0 ? new ControlLine(d.AccountId, d.Amount, 0, 0, 0) : new ControlLine(d.AccountId, 0, -d.Amount, 0, 0));
                lines.Add(d.AmountBase > 0 ? new ControlLine(d.AccountId, 0, 0, d.AmountBase, 0) : new ControlLine(d.AccountId, 0, 0, 0, -d.AmountBase));
            }
        }

        return lines;
    }

    /// <summary>The same difference as <see cref="FxMath.Realized"/> gives for one invoice and one payment of the same amount.</summary>
    public static RealizedFx RealizedFor(decimal amount, decimal invoiceRate, decimal paymentRate, PartnerRole role, int baseDecimals) =>
        FxMath.Realized(amount, invoiceRate, paymentRate, role == PartnerRole.Customer ? FxExposure.Asset : FxExposure.Liability, baseDecimals);
}

// ------------------------------------------------------------------------------------------------
// Automatic matching: oldest first
// ------------------------------------------------------------------------------------------------

public static class AutoMatch
{
    /// <summary>
    /// Pairs open debit items with open credit items, both oldest due first (then oldest date, then number), each time
    /// taking the smaller remaining amount: payments go to the oldest invoices. With <paramref name="focus"/>, only that
    /// item is matched against the other side.
    /// </summary>
    public static IReadOnlyList<SuggestedMatch> Suggest(IReadOnlyList<OpenItem> items, Guid? focus = null)
    {
        static IEnumerable<OpenItem> Oldest(IEnumerable<OpenItem> side) => side.OrderBy(i => i.DueDate).ThenBy(i => i.Date).ThenBy(i => i.Number);

        var debits = Oldest(items.Where(i => i.Remaining > 0)).Select(i => (Item: i, Left: i.Remaining)).ToList();
        var credits = Oldest(items.Where(i => i.Remaining < 0)).Select(i => (Item: i, Left: -i.Remaining)).ToList();
        if (focus is { } id)
        {
            var target = items.FirstOrDefault(i => i.Id == id);
            if (target is null || target.Remaining == 0)
            {
                return [];
            }

            if (target.Remaining > 0)
            {
                debits = [(target, target.Remaining)];
            }
            else
            {
                credits = [(target, -target.Remaining)];
            }
        }

        var matches = new List<SuggestedMatch>();
        int d = 0, c = 0;
        while (d < debits.Count && c < credits.Count)
        {
            var amount = Math.Min(debits[d].Left, credits[c].Left);
            matches.Add(new SuggestedMatch(debits[d].Item.Id, credits[c].Item.Id, amount));
            debits[d] = (debits[d].Item, debits[d].Left - amount);
            credits[c] = (credits[c].Item, credits[c].Left - amount);
            if (debits[d].Left == 0)
            {
                d++;
            }

            if (credits[c].Left == 0)
            {
                c++;
            }
        }

        return matches;
    }

    /// <summary>The allocations of <paramref name="matches"/>: per item, the sum of its matches.</summary>
    public static IReadOnlyList<SettlementAllocation> Allocations(IReadOnlyList<SuggestedMatch> matches) =>
        matches.SelectMany(m => new[] { (Id: m.DebitEntryId, m.Amount), (Id: m.CreditEntryId, m.Amount) })
            .GroupBy(x => x.Id).Select(g => new SettlementAllocation(g.Key, g.Sum(x => x.Amount))).ToList();
}

// ------------------------------------------------------------------------------------------------
// Aging (SPEC §8.3): 30 / 60 / 90 / over 90 days by due date
// ------------------------------------------------------------------------------------------------

public enum AgingBucket
{
    /// <summary>Not due yet at the aging date.</summary>
    NotDue,

    /// <summary>0 to 30 days past due (due on the aging date counts as 0).</summary>
    Days0To30,
    Days31To60,
    Days61To90,
    Over90,
}

public static class Aging
{
    public static int DaysOverdue(DateOnly dueDate, DateOnly asOf) => asOf.DayNumber - dueDate.DayNumber;

    public static AgingBucket Bucket(DateOnly dueDate, DateOnly asOf) => DaysOverdue(dueDate, asOf) switch
    {
        < 0 => AgingBucket.NotDue,
        <= 30 => AgingBucket.Days0To30,
        <= 60 => AgingBucket.Days31To60,
        <= 90 => AgingBucket.Days61To90,
        _ => AgingBucket.Over90,
    };
}
