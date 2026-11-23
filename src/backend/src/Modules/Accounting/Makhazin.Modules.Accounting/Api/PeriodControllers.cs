using System.Globalization;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Accounting.Api;

public sealed record FiscalPeriodDto(Guid Id, int Number, DateOnly StartDate, DateOnly EndDate, PeriodStatus Status, DateTimeOffset? ClosedAt, Guid? ClosedBy);

public sealed record FiscalYearDto(Guid Id, Guid CompanyId, string Name, DateOnly StartDate, DateOnly EndDate, PeriodStatus Status, DateTimeOffset? ClosedAt,
    Guid? ClosedBy, IReadOnlyList<FiscalPeriodDto> Periods)
{
    internal static FiscalYearDto From(FiscalYear y) => new(y.Id, y.CompanyId, y.Name, y.StartDate, y.EndDate, y.Status, y.ClosedAt, y.ClosedBy,
        y.Periods.OrderBy(p => p.Number).Select(p => new FiscalPeriodDto(p.Id, p.Number, p.StartDate, p.EndDate, p.Status, p.ClosedAt, p.ClosedBy)).ToList());
}

/// <param name="Date">Any date of the year to open; the company's fiscal start month gives its first day.</param>
public sealed record CreateFiscalYearRequest(Guid CompanyId, DateOnly Date);

public sealed record RevaluationRequest(Guid CompanyId, DateOnly Date);

public sealed record RevaluationRunDto(Guid Id, Guid CompanyId, DateOnly AsOfDate, RevaluationStatus Status, decimal TotalGain, decimal TotalLoss, int LineCount,
    DateTimeOffset CreatedAt);

/// <summary>
/// Fiscal years and periods (SPEC §8.6): open, close and reopen; year-end close; FX revaluation. Posting into a
/// closed period needs <c>sensitive.postClosedPeriod</c>.
/// </summary>
[ApiController]
[Route("api/accounting")]
public sealed class PeriodsController(AccountingDbContext db, AccountingCache cache, PeriodService periods, YearEndService yearEnd,
    FxRevaluationService revaluation) : ControllerBase
{
    [HttpGet("fiscal-years")]
    [HasPermission(AccountingModule.Periods, PermissionAction.View)]
    public async Task<IReadOnlyList<FiscalYearDto>> Years([FromQuery] Guid companyId, CancellationToken ct)
    {
        await cache.CompanyAsync(companyId, ct);
        return (await db.FiscalYears.AsNoTracking().Include(y => y.Periods).Where(y => y.CompanyId == companyId).OrderBy(y => y.StartDate).ToListAsync(ct))
            .Select(FiscalYearDto.From).ToList();
    }

    [HttpPost("fiscal-years")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Create)]
    public async Task<FiscalYearDto> CreateYear(CreateFiscalYearRequest request, CancellationToken ct) =>
        FiscalYearDto.From(await periods.CreateYearAsync(request.CompanyId, request.Date, ct));

    [HttpPost("periods/{id:guid}/close")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public async Task<FiscalPeriodDto> ClosePeriod(Guid id, CancellationToken ct) => ToDto(await periods.CloseAsync(id, ct));

    [HttpPost("periods/{id:guid}/reopen")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public async Task<FiscalPeriodDto> ReopenPeriod(Guid id, CancellationToken ct) => ToDto(await periods.ReopenAsync(id, ct));

    /// <summary>The closing entry the year-end close would post, and the year's net profit.</summary>
    [HttpGet("fiscal-years/{id:guid}/closing-preview")]
    [HasPermission(AccountingModule.Periods, PermissionAction.View)]
    public Task<ClosingPreview> ClosingPreview(Guid id, CancellationToken ct) => yearEnd.PreviewAsync(id, ct);

    /// <summary>Year-end close: profit and loss to retained earnings, the year and its periods closed.</summary>
    [HttpPost("fiscal-years/{id:guid}/close")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public Task<ClosingPreview> CloseYear(Guid id, CancellationToken ct) => yearEnd.CloseAsync(id, ct);

    [HttpPost("fiscal-years/{id:guid}/reopen")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public async Task<IActionResult> ReopenYear(Guid id, CancellationToken ct)
    {
        await yearEnd.ReopenAsync(id, ct);
        return NoContent();
    }

    [HttpGet("fx-revaluations")]
    [HasPermission(AccountingModule.Periods, PermissionAction.View)]
    public async Task<IReadOnlyList<RevaluationRunDto>> Revaluations([FromQuery] Guid companyId, CancellationToken ct) =>
        await db.FxRevaluationRuns.AsNoTracking().Where(r => r.CompanyId == companyId).OrderByDescending(r => r.AsOfDate)
            .Select(r => new RevaluationRunDto(r.Id, r.CompanyId, r.AsOfDate, r.Status, r.TotalGain, r.TotalLoss, r.LineCount, r.CreatedAt)).ToListAsync(ct);

    [HttpPost("fx-revaluations/preview")]
    [HasPermission(AccountingModule.Periods, PermissionAction.View)]
    public Task<RevaluationDto> PreviewRevaluation(RevaluationRequest request, CancellationToken ct) => revaluation.PreviewAsync(request.CompanyId, request.Date, ct);

    /// <summary>Revalues foreign-currency balances at the date's rates (unrealized FX).</summary>
    [HttpPost("fx-revaluations")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public Task<RevaluationDto> Revalue(RevaluationRequest request, CancellationToken ct) => revaluation.RunAsync(request.CompanyId, request.Date, ct);

    [HttpPost("fx-revaluations/{id:guid}/cancel")]
    [HasPermission(AccountingModule.Periods, PermissionAction.Edit)]
    public async Task<IActionResult> CancelRevaluation(Guid id, CancellationToken ct)
    {
        await revaluation.CancelAsync(id, ct);
        return NoContent();
    }

    private static FiscalPeriodDto ToDto(FiscalPeriod p) => new(p.Id, p.Number, p.StartDate, p.EndDate, p.Status, p.ClosedAt, p.ClosedBy);
}

/// <summary>
/// The financial reports (SPEC §8.6) as JSON, and as Excel or PDF through the P4 exporter. All take
/// <c>companyId</c>, <c>from</c>/<c>to</c> (or <c>periodId</c> / <c>fiscalYearId</c>), <c>branchId</c> and <c>costCenterId</c>.
/// </summary>
[ApiController]
[Route("api/accounting/reports")]
public sealed class ReportsController(ReportService reports, ITableExporter exporter) : ControllerBase
{
    [HttpGet("journal")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<JournalReportDto> Journal([FromQuery] ReportQuery query, CancellationToken ct) => reports.JournalAsync(query, ct);

    [HttpGet("general-ledger")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<GeneralLedgerDto> GeneralLedger([FromQuery] ReportQuery query, CancellationToken ct) => reports.GeneralLedgerAsync(query, ct);

    [HttpGet("trial-balance")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<TrialBalanceDto> TrialBalance([FromQuery] ReportQuery query, CancellationToken ct) => reports.TrialBalanceAsync(query, ct);

    /// <summary>Income statement; <c>compare=PreviousPeriod|PreviousYear</c> adds the comparison column.</summary>
    [HttpGet("income-statement")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<StatementDto> IncomeStatement([FromQuery] ReportQuery query, CancellationToken ct) => reports.IncomeStatementAsync(query, ct);

    /// <summary>Balance sheet at <c>to</c>.</summary>
    [HttpGet("balance-sheet")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<StatementDto> BalanceSheet([FromQuery] ReportQuery query, CancellationToken ct) => reports.BalanceSheetAsync(query, ct);

    [HttpGet("cash-flow")]
    [HasPermission(AccountingModule.Reports, PermissionAction.View)]
    public Task<StatementDto> CashFlow([FromQuery] ReportQuery query, CancellationToken ct) => reports.CashFlowAsync(query, ct);

    /// <summary>Any of the reports above as <c>format=xlsx|pdf</c>, in <c>lang=ar|en</c>.</summary>
    [HttpGet("{report}/export")]
    [HasPermission(AccountingModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> Export(string report, [FromQuery] ReportQuery query, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        if (format is not ("xlsx" or "pdf"))
        {
            throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
        }

        var arabic = (lang ?? "ar") == "ar";
        var table = report switch
        {
            "journal" => ReportTables.Journal(await reports.JournalAsync(query with { Page = 1, PageSize = 500 }, ct), arabic),
            "general-ledger" => ReportTables.GeneralLedger(await reports.GeneralLedgerAsync(query, ct), arabic),
            "trial-balance" => ReportTables.TrialBalance(await reports.TrialBalanceAsync(query, ct), arabic),
            "income-statement" => ReportTables.Statement(await reports.IncomeStatementAsync(query, ct), "قائمة الدخل", "Income statement", arabic),
            "balance-sheet" => ReportTables.Statement(await reports.BalanceSheetAsync(query, ct), "قائمة المركز المالي", "Balance sheet", arabic),
            "cash-flow" => ReportTables.Statement(await reports.CashFlowAsync(query, ct), "قائمة التدفقات النقدية", "Cash-flow statement", arabic),
            _ => throw ApiException.NotFound("REPORT_NOT_FOUND"),
        };
        var file = await exporter.ExportAsync(table, format, arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }
}

/// <summary>The reports as flat tables for export.</summary>
internal static class ReportTables
{
    private static string D(DateOnly d) => d.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static (string Ar, string En) Range(DateOnly from, DateOnly to) => ($"من {D(from)} إلى {D(to)}", $"From {D(from)} to {D(to)}");

    public static ExportTable TrialBalance(TrialBalanceDto tb, bool arabic)
    {
        var rows = tb.Rows.Select(r => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["code"] = r.Code, ["name"] = arabic ? r.NameAr : r.NameEn, ["openingDebit"] = r.OpeningDebit, ["openingCredit"] = r.OpeningCredit,
            ["periodDebit"] = r.PeriodDebit, ["periodCredit"] = r.PeriodCredit, ["closingDebit"] = r.ClosingDebit, ["closingCredit"] = r.ClosingCredit,
        }).ToList();
        rows.Add(new Dictionary<string, object?>
        {
            ["code"] = "", ["name"] = arabic ? "الإجمالي" : "Total", ["openingDebit"] = tb.Totals.OpeningDebit, ["openingCredit"] = tb.Totals.OpeningCredit,
            ["periodDebit"] = tb.Totals.PeriodDebit, ["periodCredit"] = tb.Totals.PeriodCredit, ["closingDebit"] = tb.Totals.ClosingDebit,
            ["closingCredit"] = tb.Totals.ClosingCredit,
        });
        var (ar, en) = Range(tb.From, tb.To);
        return new ExportTable("gl.trial-balance", "ميزان المراجعة", "Trial balance",
        [
            new("code", "رقم الحساب", "Account no."), new("name", "اسم الحساب", "Account"),
            new("openingDebit", "رصيد أول مدين", "Opening debit", ListFieldType.Money), new("openingCredit", "رصيد أول دائن", "Opening credit", ListFieldType.Money),
            new("periodDebit", "حركة مدين", "Period debit", ListFieldType.Money), new("periodCredit", "حركة دائن", "Period credit", ListFieldType.Money),
            new("closingDebit", "رصيد آخر مدين", "Closing debit", ListFieldType.Money), new("closingCredit", "رصيد آخر دائن", "Closing credit", ListFieldType.Money),
        ], rows, ar, en);
    }

    public static ExportTable GeneralLedger(GeneralLedgerDto gl, bool arabic)
    {
        var rows = new List<IReadOnlyDictionary<string, object?>>();
        foreach (var account in gl.Accounts)
        {
            var name = $"{account.Code} {(arabic ? account.NameAr : account.NameEn)}";
            rows.Add(new Dictionary<string, object?> { ["account"] = name, ["description"] = arabic ? "رصيد أول المدة" : "Opening balance", ["balance"] = account.OpeningBalance });
            foreach (var l in account.Lines)
            {
                rows.Add(new Dictionary<string, object?>
                {
                    ["date"] = l.Date, ["entry"] = l.EntryNumber, ["document"] = l.SourceNumber, ["account"] = name, ["description"] = l.Description,
                    ["debit"] = l.DebitBase, ["credit"] = l.CreditBase, ["balance"] = l.Balance,
                });
            }

            rows.Add(new Dictionary<string, object?>
            {
                ["account"] = name, ["description"] = arabic ? "رصيد آخر المدة" : "Closing balance", ["debit"] = account.TotalDebit, ["credit"] = account.TotalCredit,
                ["balance"] = account.ClosingBalance,
            });
        }

        var (ar, en) = Range(gl.From, gl.To);
        return new ExportTable("gl.general-ledger", "دفتر الأستاذ", "General ledger",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date), new("entry", "رقم القيد", "Entry no.", ListFieldType.Number), new("document", "المستند", "Document"),
            new("account", "الحساب", "Account"), new("description", "البيان", "Description"), new("debit", "مدين", "Debit", ListFieldType.Money),
            new("credit", "دائن", "Credit", ListFieldType.Money), new("balance", "الرصيد", "Balance", ListFieldType.Money),
        ], rows, ar, en);
    }

    public static ExportTable Journal(JournalReportDto journal, bool arabic)
    {
        var rows = journal.Entries.SelectMany(e => e.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["date"] = e.Date, ["entry"] = e.EntryNumber, ["document"] = e.SourceNumber, ["code"] = l.AccountCode, ["account"] = arabic ? l.AccountNameAr : l.AccountNameEn,
            ["description"] = l.Description ?? e.Description, ["debit"] = l.DebitBase, ["credit"] = l.CreditBase,
        })).ToList();
        var (ar, en) = Range(journal.From, journal.To);
        return new ExportTable("gl.journal", "دفتر اليومية", "Journal",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date), new("entry", "رقم القيد", "Entry no.", ListFieldType.Number), new("document", "المستند", "Document"),
            new("code", "رقم الحساب", "Account no."), new("account", "الحساب", "Account"), new("description", "البيان", "Description"),
            new("debit", "مدين", "Debit", ListFieldType.Money), new("credit", "دائن", "Credit", ListFieldType.Money),
        ], rows, ar, en);
    }

    public static ExportTable Statement(StatementDto statement, string titleAr, string titleEn, bool arabic)
    {
        var compare = statement.CompareFrom is not null;
        var rows = statement.Lines.Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["label"] = new string(' ', Math.Max(0, l.Level - 1) * 4) + (arabic ? l.LabelAr : l.LabelEn),
            ["amount"] = l.IsTotal || l.AccountId is not null || l.Amount != 0 ? l.Amount : null,
            ["compare"] = l.Compare,
            ["change"] = l.Change,
        }).ToList();
        var (ar, en) = statement.From == statement.To ? ($"في {D(statement.To)}", $"As of {D(statement.To)}") : Range(statement.From, statement.To);
        List<ExportColumn> columns = [new("label", "البند", "Item"), new("amount", "المبلغ", "Amount", ListFieldType.Money)];
        if (compare)
        {
            columns.Add(new("compare", "الفترة المقارنة", "Comparison", ListFieldType.Money));
            columns.Add(new("change", "التغير", "Change", ListFieldType.Money));
        }

        return new ExportTable($"gl.{statement.Report}", titleAr, titleEn, columns, rows, ar, en);
    }
}
