using System.Globalization;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Partners.Application;

public enum AgingGroupBy
{
    Partner,
    Group,
    Currency,
}

/// <param name="AsOf">The aging date; null means today in the company's time zone.</param>
/// <param name="Currency">Only items in this currency, with amounts in it; null shows every item in base currency.</param>
public sealed record AgingQuery(Guid CompanyId, PartnerRole Role, DateOnly? AsOf = null, AgingGroupBy GroupBy = AgingGroupBy.Partner, string? Currency = null,
    Guid? PartnerId = null, Guid? PartnerGroupId = null, Guid? BranchId = null);

/// <summary>
/// One aging row. Amounts are what the customer owes, or what the company owes the vendor (positive). Buckets hold the
/// items on the receivable or payable account by due date; <see cref="Advances"/> holds unapplied advances (their own
/// accounts, negative), and <see cref="Net"/> is the two together.
/// </summary>
public sealed record AgingRow(
    string Key,
    Guid? PartnerId,
    Guid? PartnerGroupId,
    string Code,
    string NameAr,
    string NameEn,
    string? CurrencyCode,
    decimal NotDue,
    decimal Days0To30,
    decimal Days31To60,
    decimal Days61To90,
    decimal Over90,
    decimal Total,
    decimal Advances,
    decimal Net,
    decimal NetBase);

public sealed record AgingReport(Guid CompanyId, PartnerRole Role, DateOnly AsOf, string BaseCurrency, string Currency, AgingGroupBy GroupBy, IReadOnlyList<AgingRow> Rows,
    AgingRow Totals);

/// <param name="Currency">The partner's currency to show; null or the base currency shows every item in base currency.</param>
public sealed record StatementQuery(Guid CompanyId, PartnerRole Role, DateOnly? From = null, DateOnly? To = null, string? Currency = null);

/// <summary>A statement line: a document, or a settlement's realized FX difference (base-currency statements only).</summary>
public sealed record StatementLineDto(DateOnly Date, string Kind, string SourceType, string? SourceNumber, string? Description, DateOnly? DueDate, decimal Debit,
    decimal Credit, decimal Balance, Guid? EntryId, Guid? SettlementId);

/// <summary>A partner statement (SPEC §8.3: in any currency): balances are debit-positive (what a customer owes is positive).</summary>
public sealed record StatementDto(
    Guid PartnerId,
    string PartnerCode,
    string PartnerNameAr,
    string PartnerNameEn,
    string? TaxNumber,
    string? Email,
    Guid CompanyId,
    PartnerRole Role,
    DateOnly From,
    DateOnly To,
    string Currency,
    bool InBaseCurrency,
    decimal OpeningBalance,
    IReadOnlyList<StatementLineDto> Lines,
    decimal TotalDebit,
    decimal TotalCredit,
    decimal ClosingBalance);

public sealed record ReconciliationRow(Guid AccountId, string AccountCode, string AccountNameAr, string AccountNameEn, decimal LedgerBalance, decimal Revaluation,
    decimal Subledger, decimal Difference);

public sealed record PartnerDifferenceRow(Guid AccountId, string AccountCode, Guid? PartnerId, string? PartnerCode, string? PartnerName, decimal LedgerBalance,
    decimal Subledger, decimal Difference);

/// <summary>
/// The subledger against the general ledger at a date: per control account, the ledger balance (revaluation entries
/// apart), the open items' base amounts and the difference; per partner, every difference; and how many items have a
/// remaining amount that does not match their settlements.
/// </summary>
public sealed record ReconciliationReport(Guid CompanyId, DateOnly AsOf, string BaseCurrency, IReadOnlyList<ReconciliationRow> Accounts,
    IReadOnlyList<PartnerDifferenceRow> Differences, int InconsistentItems, bool IsReconciled);

public sealed class PartnerReports(
    PartnersDbContext db,
    LedgerQueries queries,
    PartnerAccess access,
    IGeneralLedger ledger,
    IPostingSetup setup,
    IOrganizationDirectory organization,
    TimeProvider time)
{
    public async Task<CompanyInfo> CompanyAsync(Guid companyId, CancellationToken ct) =>
        await organization.FindCompanyAsync(companyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);

    public async Task<DateOnly> TodayAsync(Guid companyId, CancellationToken ct) => PartnerClock.Today(time, (await CompanyAsync(companyId, ct)).TimeZone);

    // --------------------------------------------------------------------------------------------
    // Aging
    // --------------------------------------------------------------------------------------------

    public async Task<AgingReport> AgingAsync(AgingQuery q, CancellationToken ct)
    {
        var company = await CompanyAsync(q.CompanyId, ct);
        var asOf = q.AsOf ?? PartnerClock.Today(time, company.TimeZone);
        var currency = string.IsNullOrWhiteSpace(q.Currency) ? null : q.Currency.Trim().ToUpperInvariant();
        var entries = await access.EntriesAsync(db.LedgerEntries.Where(e => e.CompanyId == q.CompanyId && e.Role == q.Role), ct);
        if (currency is not null)
        {
            entries = entries.Where(e => e.CurrencyCode == currency);
        }

        if (q.PartnerId is { } partner)
        {
            entries = entries.Where(e => e.PartnerId == partner);
        }

        if (q.BranchId is { } branch)
        {
            entries = entries.Where(e => e.BranchId == branch);
        }

        if (q.PartnerGroupId is { } groupId)
        {
            var members = db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).Where(p => p.PartnerGroupId == groupId).Select(p => p.Id);
            entries = entries.Where(e => members.Contains(e.PartnerId));
        }

        var open = await queries.OpenAtAsync(q.CompanyId, entries, asOf, ct);
        var partners = await PartnerNamesAsync(open.Select(o => o.Entry.PartnerId), ct);
        var groups = await db.PartnerGroups.AsNoTracking().ToDictionaryAsync(g => g.Id, ct);
        var sign = q.Role == PartnerRole.Customer ? 1m : -1m;

        (string Key, Guid? PartnerId, Guid? GroupId, string Code, string Ar, string En, string? Currency) KeyOf(OpenAt o)
        {
            var p = partners.GetValueOrDefault(o.Entry.PartnerId);
            switch (q.GroupBy)
            {
                case AgingGroupBy.Group:
                    var g = p?.PartnerGroupId is { } gid ? groups.GetValueOrDefault(gid) : null;
                    return (g?.Id.ToString() ?? "-", null, g?.Id, g?.Code ?? "-", g?.NameAr ?? "بدون مجموعة", g?.NameEn ?? "No group", currency);
                case AgingGroupBy.Currency:
                    return (o.Entry.CurrencyCode, null, null, o.Entry.CurrencyCode, o.Entry.CurrencyCode, o.Entry.CurrencyCode, o.Entry.CurrencyCode);
                default:
                    return (o.Entry.PartnerId.ToString(), o.Entry.PartnerId, p?.PartnerGroupId, p?.Code ?? "", p?.NameAr ?? "", p?.NameEn ?? "", currency);
            }
        }

        AgingRow Row((string Key, Guid? PartnerId, Guid? GroupId, string Code, string Ar, string En, string? Currency) key, IReadOnlyCollection<OpenAt> items)
        {
            decimal Amount(OpenAt o) => sign * (currency is null ? o.RemainingBase : o.Remaining);
            var onAccount = items.Where(o => o.Entry.Kind != PartnerEntryKind.Advance).ToList();
            decimal In(AgingBucket bucket) => onAccount.Where(o => Aging.Bucket(o.Entry.DueDate, asOf) == bucket).Sum(Amount);
            var total = onAccount.Sum(Amount);
            var advances = items.Where(o => o.Entry.Kind == PartnerEntryKind.Advance).Sum(Amount);
            return new AgingRow(key.Key, key.PartnerId, key.GroupId, key.Code, key.Ar, key.En, key.Currency, In(AgingBucket.NotDue), In(AgingBucket.Days0To30),
                In(AgingBucket.Days31To60), In(AgingBucket.Days61To90), In(AgingBucket.Over90), total, advances, total + advances,
                sign * items.Sum(o => o.RemainingBase));
        }

        var rows = open.GroupBy(KeyOf).Select(g => Row(g.Key, g.ToList())).OrderBy(r => r.Code, StringComparer.OrdinalIgnoreCase).ToList();
        var totals = Row(("total", null, null, "", "الإجمالي", "Total", currency), open);
        return new AgingReport(q.CompanyId, q.Role, asOf, company.BaseCurrency, currency ?? company.BaseCurrency, q.GroupBy, rows, totals);
    }

    // --------------------------------------------------------------------------------------------
    // Statement
    // --------------------------------------------------------------------------------------------

    public async Task<StatementDto> StatementAsync(Guid partnerId, StatementQuery q, CancellationToken ct)
    {
        var company = await CompanyAsync(q.CompanyId, ct);
        await access.EnsureVisibleAsync(partnerId, ct);
        var partner = await db.Partners.AsNoTracking().FirstOrDefaultAsync(p => p.Id == partnerId, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        var to = q.To ?? PartnerClock.Today(time, company.TimeZone);
        var from = q.From ?? new DateOnly(to.Year, 1, 1);
        if (from > to)
        {
            throw ApiException.Validation("from", "FROM_AFTER_TO");
        }

        var currency = string.IsNullOrWhiteSpace(q.Currency) ? company.BaseCurrency : q.Currency.Trim().ToUpperInvariant();
        var inBase = string.Equals(currency, company.BaseCurrency, StringComparison.OrdinalIgnoreCase);
        var entries = await access.EntriesAsync(db.LedgerEntries.AsNoTracking().Where(e => e.CompanyId == q.CompanyId && e.PartnerId == partnerId && e.Role == q.Role), ct);
        if (!inBase)
        {
            entries = entries.Where(e => e.CurrencyCode == currency);
        }

        decimal opening;
        var lines = new List<(DateOnly Date, long Order, StatementLineDto Line)>();
        if (inBase)
        {
            var settlements = await access.SettlementsAsync(db.Settlements.AsNoTracking()
                .Where(s => s.CompanyId == q.CompanyId && s.PartnerId == partnerId && s.Role == q.Role && s.FxDifference != 0), ct);
            opening = await entries.Where(e => e.Date < from).SumAsync(e => e.AmountBase, ct)
                      + await settlements.Where(s => s.Date < from).SumAsync(s => s.FxDifference, ct)
                      - await settlements.Where(s => s.UnappliedOn < from).SumAsync(s => s.FxDifference, ct);
            foreach (var s in await settlements.Where(s => (s.Date >= from && s.Date <= to) || (s.UnappliedOn >= from && s.UnappliedOn <= to)).ToListAsync(ct))
            {
                if (s.Date >= from && s.Date <= to)
                {
                    lines.Add((s.Date, s.Number, FxLine(s, s.Date, s.FxDifference, "fxDifference")));
                }

                if (s.UnappliedOn is { } u && u >= from && u <= to)
                {
                    lines.Add((u, s.Number, FxLine(s, u, -s.FxDifference, "fxDifferenceReversed")));
                }
            }
        }
        else
        {
            opening = await entries.Where(e => e.Date < from).SumAsync(e => e.Amount, ct);
        }

        foreach (var e in await entries.Where(e => e.Date >= from && e.Date <= to).ToListAsync(ct))
        {
            var amount = inBase ? e.AmountBase : e.Amount;
            lines.Add((e.Date, e.EntryNumber, new StatementLineDto(e.Date, e.ReversalOfEntryId is null ? e.Kind.ToString() : "Reversal", e.SourceType, e.SourceNumber,
                e.Description, e.DueDate, amount > 0 ? amount : 0, amount < 0 ? -amount : 0, 0, e.Id, null)));
        }

        var balance = opening;
        var ordered = new List<StatementLineDto>(lines.Count);
        foreach (var (_, _, line) in lines.OrderBy(l => l.Date).ThenBy(l => l.Line.SettlementId is null ? 0 : 1).ThenBy(l => l.Order))
        {
            balance += line.Debit - line.Credit;
            ordered.Add(line with { Balance = balance });
        }

        return new StatementDto(partner.Id, partner.Code, partner.NameAr, partner.NameEn, partner.TaxNumber, partner.Email, q.CompanyId, q.Role, from, to, currency, inBase,
            opening, ordered, ordered.Sum(l => l.Debit), ordered.Sum(l => l.Credit), balance);

        static StatementLineDto FxLine(Settlement s, DateOnly date, decimal fx, string kind) =>
            new(date, kind, PartnerSourceTypes.Settlement, $"STL-{s.Number}", fx > 0 ? "فروق عملة محققة | Realized FX gain" : "فروق عملة محققة | Realized FX loss",
                null, fx > 0 ? fx : 0, fx < 0 ? -fx : 0, 0, null, s.Id);
    }

    // --------------------------------------------------------------------------------------------
    // Reconciliation with the control accounts
    // --------------------------------------------------------------------------------------------

    public async Task<ReconciliationReport> ReconciliationAsync(Guid companyId, DateOnly? asOfDate, CancellationToken ct)
    {
        var company = await CompanyAsync(companyId, ct);
        if (!(await access.ScopeAsync(ct)).AllBranches || await access.VisibleIdsAsync(ct) is not null)
        {
            throw ApiException.Forbidden(PartnersErrorCodes.AllBranchesRequired);
        }

        var asOf = asOfDate ?? PartnerClock.Today(time, company.TimeZone);
        var open = await queries.OpenAtAsync(companyId, db.LedgerEntries.Where(e => e.CompanyId == companyId), asOf, ct);
        var subledger = open.GroupBy(o => (o.Entry.AccountId, o.Entry.PartnerId)).ToDictionary(g => g.Key, g => g.Sum(o => o.RemainingBase));

        // Every account the items use, and every account the posting setup gives the four partner purposes.
        var accountIds = await db.LedgerEntries.AsNoTracking().Where(e => e.CompanyId == companyId).Select(e => e.AccountId).Distinct().ToListAsync(ct);
        var groups = await db.PartnerGroups.AsNoTracking().Select(g => (Guid?)g.Id).ToListAsync(ct);
        foreach (var purpose in new[] { PostingPurposes.Receivable, PostingPurposes.Payable, PostingPurposes.CustomerAdvances, PostingPurposes.VendorAdvances })
        {
            foreach (var group in groups.Prepend(null))
            {
                if (await setup.TryResolveAsync(companyId, purpose, partnerGroupId: group, ct: ct) is { } account)
                {
                    accountIds.Add(account);
                }
            }
        }

        var rows = new List<ReconciliationRow>();
        var differences = new List<(Guid AccountId, string Code, Guid? PartnerId, decimal Ledger, decimal Sub)>();
        foreach (var accountId in accountIds.Distinct())
        {
            var account = await ledger.FindAccountAsync(accountId, ct);
            var balances = await ledger.PartnerBalancesAsync(companyId, accountId, asOf, ct);
            var ledgerBalance = balances.Sum(b => b.BalanceBase);
            var revaluation = balances.Sum(b => b.RevaluationBase);
            var sub = subledger.Where(s => s.Key.AccountId == accountId).Sum(s => s.Value);
            rows.Add(new ReconciliationRow(accountId, account?.Code ?? "", account?.NameAr ?? "", account?.NameEn ?? "", ledgerBalance, revaluation, sub, ledgerBalance - sub));

            var partnerIds = balances.Select(b => b.PartnerId).Concat(subledger.Keys.Where(k => k.AccountId == accountId).Select(k => (Guid?)k.PartnerId)).Distinct();
            foreach (var partnerId in partnerIds)
            {
                var gl = balances.Where(b => b.PartnerId == partnerId).Sum(b => b.BalanceBase);
                var items = partnerId is { } p ? subledger.GetValueOrDefault((accountId, p)) : 0;
                if (gl != items)
                {
                    differences.Add((accountId, account?.Code ?? "", partnerId, gl, items));
                }
            }
        }

        var names = await PartnerNamesAsync(differences.Where(d => d.PartnerId is not null).Select(d => d.PartnerId!.Value), ct);
        var partnerRows = differences.Select(d =>
        {
            var p = d.PartnerId is { } id ? names.GetValueOrDefault(id) : null;
            return new PartnerDifferenceRow(d.AccountId, d.Code, d.PartnerId, p?.Code, p?.NameAr, d.Ledger, d.Sub, d.Ledger - d.Sub);
        }).ToList();

        // The stored remaining amounts against the settlements that are still applied.
        var applied = from l in db.SettlementLines
                      join s in db.Settlements on l.SettlementId equals s.Id
                      where s.CompanyId == companyId && s.Status == SettlementStatus.Applied
                      group l by l.EntryId
                      into g
                      select new { EntryId = g.Key, Amount = g.Sum(x => x.Amount), Base = g.Sum(x => x.AmountBase) };
        var inconsistent = await (from e in db.LedgerEntries.Where(e => e.CompanyId == companyId)
                                  join a in applied on e.Id equals a.EntryId into aa
                                  from a in aa.DefaultIfEmpty()
                                  where e.Remaining != e.Amount - ((decimal?)a.Amount ?? 0) || e.RemainingBase != e.AmountBase - ((decimal?)a.Base ?? 0)
                                  select e.Id).CountAsync(ct);

        var ordered = rows.OrderBy(r => r.AccountCode, StringComparer.Ordinal).ToList();
        return new ReconciliationReport(companyId, asOf, company.BaseCurrency, ordered, partnerRows, inconsistent,
            ordered.All(r => r.Difference == 0) && partnerRows.Count == 0 && inconsistent == 0);
    }

    private async Task<Dictionary<Guid, Partner>> PartnerNamesAsync(IEnumerable<Guid> ids, CancellationToken ct)
    {
        var list = ids.Distinct().ToList();
        return list.Count == 0
            ? []
            : await db.Partners.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).Where(p => list.Contains(p.Id)).ToDictionaryAsync(p => p.Id, ct);
    }
}

/// <summary>The reports as flat tables for Excel and PDF, and the statement as a print model.</summary>
internal static class PartnerReportTables
{
    private static string D(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string Money(decimal v) => v.ToString("#,##0.00", CultureInfo.InvariantCulture);

    private static (string Ar, string En) RoleName(PartnerRole role) => role == PartnerRole.Customer ? ("العملاء", "Customers") : ("الموردون", "Vendors");

    public static ExportTable Aging(AgingReport r, bool arabic)
    {
        var rows = r.Rows.Append(r.Totals).Select(x => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["code"] = x.Code, ["name"] = arabic ? x.NameAr : x.NameEn, ["notDue"] = x.NotDue, ["days0To30"] = x.Days0To30, ["days31To60"] = x.Days31To60,
            ["days61To90"] = x.Days61To90, ["over90"] = x.Over90, ["total"] = x.Total, ["advances"] = x.Advances, ["net"] = x.Net,
        }).ToList();
        var (roleAr, roleEn) = RoleName(r.Role);
        return new ExportTable("bp.aging", $"أعمار ديون {roleAr}", $"{roleEn} aging",
        [
            new("code", "الكود", "Code"), new("name", "الاسم", "Name"),
            new("notDue", "لم يستحق", "Not due", ListFieldType.Money), new("days0To30", "0 - 30 يوم", "0-30 days", ListFieldType.Money),
            new("days31To60", "31 - 60 يوم", "31-60 days", ListFieldType.Money), new("days61To90", "61 - 90 يوم", "61-90 days", ListFieldType.Money),
            new("over90", "أكثر من 90 يوم", "Over 90 days", ListFieldType.Money), new("total", "الإجمالي", "Total", ListFieldType.Money),
            new("advances", "دفعات مقدمة", "Advances", ListFieldType.Money), new("net", "الصافي", "Net", ListFieldType.Money),
        ], rows, $"حتى {D(r.AsOf)} - {r.Currency}", $"As of {D(r.AsOf)} - {r.Currency}");
    }

    public static ExportTable Statement(StatementDto s, bool arabic)
    {
        var rows = new List<IReadOnlyDictionary<string, object?>>
        {
            new Dictionary<string, object?> { ["date"] = D(s.From), ["document"] = "", ["description"] = arabic ? "رصيد أول المدة" : "Opening balance", ["balance"] = s.OpeningBalance },
        };
        rows.AddRange(s.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["date"] = D(l.Date), ["document"] = l.SourceNumber, ["description"] = l.Description ?? l.Kind, ["dueDate"] = l.DueDate is { } d ? D(d) : null,
            ["debit"] = l.Debit, ["credit"] = l.Credit, ["balance"] = l.Balance,
        }));
        rows.Add(new Dictionary<string, object?>
        {
            ["date"] = D(s.To), ["description"] = arabic ? "الرصيد الختامي" : "Closing balance", ["debit"] = s.TotalDebit, ["credit"] = s.TotalCredit, ["balance"] = s.ClosingBalance,
        });
        return new ExportTable("bp.statement", $"كشف حساب {s.PartnerNameAr}", $"Statement of {s.PartnerNameEn}",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date), new("document", "المستند", "Document"), new("description", "البيان", "Description"),
            new("dueDate", "الاستحقاق", "Due", ListFieldType.Date), new("debit", "مدين", "Debit", ListFieldType.Money), new("credit", "دائن", "Credit", ListFieldType.Money),
            new("balance", "الرصيد", "Balance", ListFieldType.Money),
        ], rows, $"{s.PartnerCode} - من {D(s.From)} إلى {D(s.To)} - {s.Currency}", $"{s.PartnerCode} - {D(s.From)} to {D(s.To)} - {s.Currency}");
    }

    public static ExportTable Reconciliation(ReconciliationReport r, bool arabic)
    {
        var rows = r.Accounts.Select(a => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["code"] = a.AccountCode, ["name"] = arabic ? a.AccountNameAr : a.AccountNameEn, ["ledger"] = a.LedgerBalance, ["revaluation"] = a.Revaluation,
            ["subledger"] = a.Subledger, ["difference"] = a.Difference,
        }).ToList();
        return new ExportTable("bp.reconciliation", "مطابقة الأستاذ المساعد مع حسابات المراقبة", "Subledger reconciliation",
        [
            new("code", "رقم الحساب", "Account no."), new("name", "اسم الحساب", "Account"),
            new("ledger", "رصيد الأستاذ العام", "General ledger", ListFieldType.Money), new("revaluation", "إعادة التقييم", "Revaluation", ListFieldType.Money),
            new("subledger", "الأستاذ المساعد", "Subledger", ListFieldType.Money), new("difference", "الفرق", "Difference", ListFieldType.Money),
        ], rows, $"حتى {D(r.AsOf)} - {r.BaseCurrency}", $"As of {D(r.AsOf)} - {r.BaseCurrency}");
    }

    public static PrintModel StatementPrint(StatementDto s)
    {
        var rows = s.Lines.Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["date"] = D(l.Date),
            ["document"] = l.SourceNumber ?? "",
            ["description"] = l.Description ?? KindName(l.Kind),
            ["dueDate"] = l.DueDate is { } d ? D(d) : "",
            ["debit"] = l.Debit == 0 ? "" : Money(l.Debit),
            ["credit"] = l.Credit == 0 ? "" : Money(l.Credit),
            ["balance"] = Money(l.Balance),
        }).ToList();
        return new PrintModel("كشف حساب", "Statement of account", s.PartnerCode, s.To, s.CompanyId, Guid.Empty, s.Currency,
            [
                new PrintField("partner", s.Role == PartnerRole.Customer ? "العميل" : "المورد", s.Role == PartnerRole.Customer ? "Customer" : "Vendor",
                    $"{s.PartnerNameAr} | {s.PartnerNameEn}"),
                new PrintField("taxNumber", "الرقم الضريبي", "Tax number", s.TaxNumber),
                new PrintField("period", "الفترة", "Period", $"{D(s.From)} - {D(s.To)}"),
                new PrintField("currency", "العملة", "Currency", s.Currency),
                new PrintField("opening", "رصيد أول المدة", "Opening balance", Money(s.OpeningBalance)),
            ],
            [
                new PrintColumn("date", "التاريخ", "Date"),
                new PrintColumn("document", "المستند", "Document"),
                new PrintColumn("description", "البيان", "Description"),
                new PrintColumn("dueDate", "الاستحقاق", "Due"),
                new PrintColumn("debit", "مدين", "Debit", Numeric: true),
                new PrintColumn("credit", "دائن", "Credit", Numeric: true),
                new PrintColumn("balance", "الرصيد", "Balance", Numeric: true),
            ],
            rows,
            [
                new PrintField("opening", "رصيد أول المدة", "Opening balance", Money(s.OpeningBalance)),
                new PrintField("debit", "إجمالي المدين", "Total debit", Money(s.TotalDebit)),
                new PrintField("credit", "إجمالي الدائن", "Total credit", Money(s.TotalCredit)),
                new PrintField("closing", "الرصيد الختامي", "Closing balance", Money(s.ClosingBalance)),
            ],
            null, null, "");
    }

    private static string KindName(string kind) => kind switch
    {
        nameof(PartnerEntryKind.Invoice) => "فاتورة | Invoice",
        nameof(PartnerEntryKind.CreditNote) => "إشعار دائن | Credit note",
        nameof(PartnerEntryKind.DebitNote) => "إشعار مدين | Debit note",
        nameof(PartnerEntryKind.Payment) => "سداد | Payment",
        nameof(PartnerEntryKind.Refund) => "رد مبلغ | Refund",
        nameof(PartnerEntryKind.Advance) => "دفعة مقدمة | Advance",
        "Reversal" => "إلغاء | Cancellation",
        _ => kind,
    };
}
