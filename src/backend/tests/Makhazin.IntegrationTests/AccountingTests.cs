using System.Diagnostics;
using System.Net.Http.Headers;
using System.Text.Json;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Application;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity;
using Makhazin.SharedKernel;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P5: the general ledger on real SQL Server: manual journals through their lifecycle, the posting contract's
/// checks, closed periods, recurring and auto-reversing jobs, templates, statements and the year-end close,
/// FX revaluation, opening balances from Excel, module gating, tenant isolation and the 100-line budget.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class AccountingTests(ApiHostFixture host, ITestOutputHelper output)
{
    private const string Journals = "/api/accounting/journals";
    private const string JournalDocs = "/api/documents/gl.journal";
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Signup_applies_the_country_template_with_posting_defaults_currencies_and_the_fiscal_year()
    {
        var eg = await Gl.SetupAsync(Factory);
        Assert.True(eg.Accounts.Count > 80);
        var customers = await eg.Tenant.Owner.GetAsync($"/api/accounting/accounts/{eg.Account("120301")}").OkJson();
        Assert.True(customers.GetProperty("isControl").GetBoolean());
        Assert.Equal("receivable", customers.GetProperty("systemRole").GetString());

        // Template roles fill the company defaults of the posting setup.
        var sales = await eg.Tenant.Owner.GetAsync($"/api/accounting/posting-setup/resolve?companyId={eg.CompanyId}&purpose=sales").OkJson();
        Assert.Equal("410101", sales.GetProperty("accountCode").GetString());
        var rules = await eg.Tenant.Owner.GetAsync($"/api/accounting/posting-setup?companyId={eg.CompanyId}").OkJson();
        Assert.Contains(rules.EnumerateArray(), r => r.GetProperty("purpose").GetString() == "tableTax");
        Assert.Contains((await eg.Tenant.Owner.GetAsync("/api/accounting/currencies").OkJson()).EnumerateArray(), c => c.GetProperty("code").GetString() == "USD");

        var years = await eg.Tenant.Owner.GetAsync($"/api/accounting/fiscal-years?companyId={eg.CompanyId}").OkJson();
        var year = Assert.Single(years.EnumerateArray());
        Assert.Equal(12, year.GetProperty("periods").GetArrayLength());
        Assert.Equal("Open", year.GetProperty("status").GetString());

        var sa = await Gl.SetupAsync(Factory, "SA");
        var zakat = sa.Accounts.Keys.Single(c => c == "220303");
        Assert.Equal("مخصص الزكاة", (await sa.Tenant.Owner.GetAsync($"/api/accounting/accounts/{sa.Account(zakat)}").OkJson()).GetProperty("nameAr").GetString());
        Assert.DoesNotContain("220306", sa.Accounts.Keys);

        // A company added later gets a template on request, once.
        var second = await eg.Tenant.Owner.PostJson("/api/companies", new
        {
            code = "C2", nameAr = "شركة سعودية", nameEn = "Saudi Co", country = "SA", baseCurrency = "SAR", fiscalYearStartMonth = 1,
        }).OkJson();
        var companyId = second.GetProperty("id").GetGuid();
        var applied = await eg.Tenant.Owner.PostJson("/api/accounting/templates/sa/apply", new { companyId }).OkJson();
        Assert.True(applied.GetProperty("accounts").GetInt32() > 80);
        await eg.Tenant.Owner.PostJson("/api/accounting/templates/sa/apply", new { companyId }).ExpectError(409, "GL_CHART_NOT_EMPTY");
        var resolved = await eg.Tenant.Owner.GetAsync($"/api/accounting/posting-setup/resolve?companyId={companyId}&purpose=outputVat").OkJson();
        Assert.Equal("220301", resolved.GetProperty("accountCode").GetString());
    }

    [Fact]
    public async Task An_old_chart_gets_the_accounts_of_its_unmapped_purposes()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        var suggestions = $"/api/accounting/posting-setup/suggestions?companyId={gl.CompanyId}";
        Assert.Empty((await owner.GetAsync(suggestions).OkJson()).EnumerateArray());

        // A chart from before P11 and P13: no price-variance account at all, and a card-clearing account nothing maps.
        var rules = (await owner.GetAsync($"/api/accounting/posting-setup?companyId={gl.CompanyId}").OkJson()).EnumerateArray()
            .ToDictionary(r => r.GetProperty("purpose").GetString()!, r => r.GetProperty("id").GetGuid());
        foreach (var purpose in new[] { "purchasePriceVariance", "cardClearing" })
        {
            await (await owner.DeleteAsync($"/api/accounting/posting-setup/{rules[purpose]}")).EnsureOk();
        }

        await (await owner.DeleteAsync($"/api/accounting/accounts/{gl.Account("510104")}")).EnsureOk();
        var missing = (await owner.GetAsync(suggestions).OkJson()).EnumerateArray().ToDictionary(s => s.GetProperty("purpose").GetString()!);
        Assert.Equal(["cardClearing", "purchasePriceVariance"], missing.Keys.Order());
        Assert.Equal(gl.Account("120291"), missing["cardClearing"].GetProperty("accountId").GetGuid());
        // In the recycle bin the code is still taken: the next one after it.
        Assert.Equal(("510105", "5101", JsonValueKind.Null), (missing["purchasePriceVariance"].GetProperty("code").GetString(),
            missing["purchasePriceVariance"].GetProperty("parentCode").GetString(), missing["purchasePriceVariance"].GetProperty("accountId").ValueKind));
        await (await owner.DeleteAsync($"/api/recycle-bin/gl.account/{gl.Account("510104")}")).EnsureOk();
        Assert.Equal("510104", (await owner.GetAsync(suggestions).OkJson()).EnumerateArray().Single(s => s.GetProperty("purpose").GetString() == "purchasePriceVariance")
            .GetProperty("code").GetString());

        // The setup permission alone does not create accounts; an unknown purpose is refused.
        var role = await owner.PostJson("/api/roles", new { nameAr = "ضابط ترحيل", nameEn = "Posting officer", requiresTwoFactor = false,
            permissions = new[] { "gl.postingSetup.view", "gl.postingSetup.edit" } }).OkJson();
        using (var officer = await InviteAsync(gl.Tenant, role.GetProperty("id").GetGuid()))
        {
            await officer.GetAsync(suggestions).OkJson();
            await officer.PostJson("/api/accounting/posting-setup/suggestions", new { companyId = gl.CompanyId }).ExpectError(403, "PERMISSION_DENIED");
        }

        await owner.PostJson("/api/accounting/posting-setup/suggestions", new { companyId = gl.CompanyId, purposes = new[] { "nope" } }).ExpectError(400, "VALIDATION_FAILED");
        var one = await owner.PostJson("/api/accounting/posting-setup/suggestions", new { companyId = gl.CompanyId, purposes = new[] { "purchasePriceVariance" } }).OkJson();
        Assert.Equal(["purchasePriceVariance"], one.EnumerateArray().Select(p => p.GetString()));
        var created = await owner.GetAsync($"/api/accounting/posting-setup/resolve?companyId={gl.CompanyId}&purpose=purchasePriceVariance").OkJson();
        Assert.Equal("510104", created.GetProperty("accountCode").GetString());
        var account = await owner.GetAsync($"/api/accounting/accounts/{created.GetProperty("accountId").GetGuid()}").OkJson();
        Assert.Equal(("CostOfSales", "purchasePriceVariance", 4), (account.GetProperty("category").GetString(), account.GetProperty("systemRole").GetString(),
            account.GetProperty("level").GetInt32()));
        await owner.PostJson("/api/accounting/posting-setup/suggestions", new { companyId = gl.CompanyId }).OkJson();
        Assert.Empty((await owner.GetAsync(suggestions).OkJson()).EnumerateArray());

        // Another tenant reaches neither.
        var other = await Gl.SetupAsync(Factory);
        await other.Tenant.Owner.GetAsync(suggestions).ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await other.Tenant.Owner.PostJson("/api/accounting/posting-setup/suggestions", new { companyId = gl.CompanyId }).ExpectError(404, "GL_COMPANY_NOT_FOUND");
    }

    [Fact]
    public async Task A_manual_journal_posts_with_its_number_and_cancels_with_a_mirror_entry()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        var id = await gl.DraftAsync("2026-11-10", (gl.Account("520201"), 1200m, 0m), (gl.Account("120101"), 0m, 1200m));
        var draft = await owner.GetAsync($"{Journals}/{id}").OkJson();
        Assert.Equal("Draft", draft.GetProperty("status").GetString());
        Assert.Equal(1200m, draft.GetProperty("totalDebit").GetDecimal());

        // A draft can change until it is posted.
        await owner.PutJson($"{Journals}/{id}", gl.Body("2026-11-10", (gl.Account("520201"), 1500m, 0m), (gl.Account("120101"), 0m, 1500m))).OkJson();
        var posted = await owner.PostJson($"{JournalDocs}/{id}/post").OkJson();
        Assert.Equal("Posted", posted.GetProperty("status").GetString());
        Assert.Equal("JV-2026-00001", posted.GetProperty("displayNumber").GetString());

        var journal = await owner.GetAsync($"{Journals}/{id}").OkJson();
        var entry = Assert.Single(journal.GetProperty("ledgerEntries").EnumerateArray());
        Assert.Equal(1500m, entry.GetProperty("totalDebitBase").GetDecimal());
        await owner.PutJson($"{Journals}/{id}", gl.Body("2026-11-10", (gl.Account("520201"), 1m, 0m), (gl.Account("120101"), 0m, 1m)))
            .ExpectError(409, "DOCUMENT_NOT_EDITABLE");
        Assert.Equal(-1500m, await gl.BalanceAsync("120101", "2026-11-30"));

        var printed = await owner.GetAsync($"/api/print/gl.journal/{id}");
        await printed.EnsureOk();
        Assert.Equal("application/pdf", printed.Content.Headers.ContentType?.MediaType);

        var cancelled = await owner.PostJson($"{JournalDocs}/{id}/cancel", new { reason = "Wrong amount" }).OkJson();
        var reversalId = cancelled.GetProperty("reversalId").GetGuid();
        var reversal = await owner.GetAsync($"{Journals}/{reversalId}").OkJson();
        Assert.Equal("JV-2026-00002", reversal.GetProperty("number").GetString());
        var mirror = Assert.Single(reversal.GetProperty("ledgerEntries").EnumerateArray());
        Assert.Equal(entry.GetProperty("entryId").GetGuid(), mirror.GetProperty("reversalOfEntryId").GetGuid());
        Assert.Equal(0m, await gl.BalanceAsync("120101", "2026-11-30"));

        // The entry of the original document is still there, with its source.
        var bySource = await owner.GetAsync($"/api/accounting/entries?sourceType=gl.journal&sourceId={id}").OkJson();
        Assert.Equal(id, Assert.Single(bySource.EnumerateArray()).GetProperty("sourceId").GetGuid());
        await gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Unbalanced_entries_and_invalid_lines_are_never_saved()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        await owner.PostJson(Journals, gl.Body("2026-11-10", (gl.Account("520201"), 100m, 0m), (gl.Account("120101"), 0m, 90m)))
            .ExpectError(400, "GL_UNBALANCED");
        await owner.PostJson(Journals, gl.Body("2026-11-10", (gl.Account("5202"), 100m, 0m), (gl.Account("120101"), 0m, 100m)))
            .ExpectError(400, "GL_ACCOUNT_NOT_POSTABLE");
        await owner.PostJson(Journals, gl.Body("2026-11-10", (gl.Account("520201"), 100m, 0m)))
            .ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson(Journals, new
        {
            documentDate = "2026-11-10", branchId = gl.BranchId, description = "USD without a rate",
            lines = new object[]
            {
                new { accountId = gl.Account("520201"), debit = 100m, credit = 0m, currencyCode = "USD" },
                new { accountId = gl.Account("120101"), debit = 0m, credit = 5000m },
            },
        }).ExpectError(409, "GL_RATE_MISSING");
        Assert.Equal(0, (await owner.GetAsync(Journals).OkJson()).GetArrayLength());

        // The posting contract itself, as P6–P13 call it.
        await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "EGP", 1m, gl.Line("520201", 100m, 0m), gl.Line("120101", 0m, 100m) with { BranchId = Guid.Empty })
            .ExpectApiError("GL_BRANCH_REQUIRED");
        await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "USD", 0m, gl.Line("520201", 100m, 0m), gl.Line("120101", 0m, 100m))
            .ExpectApiError("GL_RATE_REQUIRED");
        await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "", 1m, gl.Line("520201", 100m, 0m), gl.Line("120101", 0m, 100m))
            .ExpectApiError("GL_CURRENCY_REQUIRED");
        await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "EGP", 1m, gl.Line("520201", 100m, 0m), gl.Line("120101", 0m, 99.99m))
            .ExpectApiError("GL_UNBALANCED");

        // In one foreign currency both sides must balance in that currency; per-line rounding to base is absorbed:
        // 0.50 × 50.01 rounds to 25.01 twice (50.02) while 1.00 × 50.01 is 50.01.
        var rounded = await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "USD", 50.01m,
            gl.Line("520201", 0.50m, 0m), gl.Line("520202", 0.50m, 0m), gl.Line("120101", 0m, 1.00m));
        Assert.Equal(50.02m, rounded.TotalDebitBase);
        Assert.Equal(50.02m, rounded.TotalCreditBase);
        await gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Control_accounts_refuse_manual_journals_but_take_system_postings_once()
    {
        var gl = await Gl.SetupAsync(Factory);
        await gl.Tenant.Owner.PostJson(Journals, gl.Body("2026-11-10", (gl.Account("120301"), 500m, 0m), (gl.Account("410101"), 0m, 500m)))
            .ExpectError(400, "GL_CONTROL_ACCOUNT");

        // A sales invoice (P12) posts to the receivable control account through the contract.
        var invoice = Guid.NewGuid();
        var posted = await gl.PostSystemAsync(invoice, "2026-11-10", "EGP", 1m, gl.Line("120301", 1140m, 0m), gl.Line("410101", 0m, 1000m), gl.Line("220301", 0m, 140m));
        Assert.Equal(1140m, posted.TotalDebitBase);
        Assert.Equal(1140m, await gl.BalanceAsync("120301", "2026-11-30"));
        await gl.PostSystemAsync(invoice, "2026-11-10", "EGP", 1m, gl.Line("120301", 1140m, 0m), gl.Line("410101", 0m, 1140m))
            .ExpectApiError("GL_ALREADY_POSTED");

        // The credit note reverses it at the original amounts.
        await using (var scope = await gl.ScopeAsync())
        {
            var poster = scope.ServiceProvider.GetRequiredService<IJournalPoster>();
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = "sales.invoice", SourceId = invoice, Date = new DateOnly(2026, 11, 12), ReversalSourceType = "sales.creditNote", ReversalSourceId = Guid.NewGuid(),
            });
            await Assert.ThrowsAsync<ApiException>(() => poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = "sales.invoice", SourceId = invoice, Date = new DateOnly(2026, 11, 12),
            }));
        }

        Assert.Equal(0m, await gl.BalanceAsync("120301", "2026-11-30"));
    }

    [Fact]
    public async Task A_closed_period_blocks_posting_until_the_user_holds_the_permission()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        string[] permissions = ["gl.journals.view", "gl.journals.create", "gl.journals.edit", "gl.journals.post"];
        var role = await owner.PostJson("/api/roles", new { nameAr = "محاسب", nameEn = "Bookkeeper", requiresTwoFactor = false, permissions }).OkJson();
        using var accountant = await InviteAsync(gl.Tenant, role.GetProperty("id").GetGuid());

        var october = await gl.PeriodAsync("2026-10-01");
        var closed = await owner.PostJson($"/api/accounting/periods/{october}/close").OkJson();
        Assert.Equal("Closed", closed.GetProperty("status").GetString());
        // Closing needs gl.periods.edit, which the accountant does not have.
        await accountant.PostJson($"/api/accounting/periods/{october}/reopen").ExpectError(403, "PERMISSION_DENIED");

        var draft = (await accountant.PostJson(Journals, gl.Body("2026-10-15", (gl.Account("520201"), 300m, 0m), (gl.Account("120101"), 0m, 300m))).OkJson())
            .GetProperty("id").GetGuid();
        await accountant.PostJson($"{JournalDocs}/{draft}/post").ExpectError(409, "GL_PERIOD_CLOSED");
        Assert.Equal("Draft", (await accountant.GetAsync($"{Journals}/{draft}").OkJson()).GetProperty("status").GetString());

        await owner.PutJson($"/api/roles/{role.GetProperty("id").GetGuid()}", new
        {
            nameAr = "محاسب", nameEn = "Bookkeeper", requiresTwoFactor = false, permissions = permissions.Append(Permissions.PostClosedPeriod).ToArray(),
        }).OkJson();
        var posted = await accountant.PostJson($"{JournalDocs}/{draft}/post").OkJson();
        Assert.Equal("Posted", posted.GetProperty("status").GetString());
        Assert.Equal(-300m, await gl.BalanceAsync("120101", "2026-10-31"));

        // Reopened, anybody who can post may post into it again.
        await owner.PostJson($"/api/accounting/periods/{october}/reopen").OkJson();
        var second = await gl.DraftAsync("2026-10-20", (gl.Account("520201"), 10m, 0m), (gl.Account("120101"), 0m, 10m));
        await owner.PostJson($"{JournalDocs}/{second}/post").OkJson();
    }

    [Fact]
    public async Task Recurring_entries_and_automatic_reversals_run_as_background_jobs()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        var recurring = await owner.PostJson("/api/accounting/recurring-entries", new
        {
            branchId = gl.BranchId, nameAr = "إيجار المكتب", nameEn = "Office rent", frequency = "Monthly", startDate = "2026-09-01",
            lines = new object[]
            {
                new { accountId = gl.Account("520201"), debit = 5000m, credit = 0m },
                new { accountId = gl.Account("120201"), debit = 0m, credit = 5000m },
            },
        }).OkJson();
        Assert.Equal("2026-09-01", recurring.GetProperty("nextRunDate").GetString());

        await using var jobs = Factory.Services.CreateAsyncScope();
        var job = jobs.ServiceProvider.GetRequiredService<RecurringJournalJob>();
        Assert.Equal(3, await job.RunForTenantAsync(gl.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        Assert.Equal(0, await job.RunForTenantAsync(gl.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        var after = await owner.GetAsync($"/api/accounting/recurring-entries/{recurring.GetProperty("id").GetGuid()}").OkJson();
        Assert.Equal("2026-12-01", after.GetProperty("nextRunDate").GetString());
        Assert.Equal(3, after.GetProperty("runCount").GetInt32());
        var generated = (await owner.GetAsync(Journals).OkJson()).EnumerateArray().ToList();
        Assert.Equal(3, generated.Count(j => j.GetProperty("status").GetString() == "Posted"));
        Assert.Equal(-15000m, await gl.BalanceAsync("120201", "2026-11-30"));

        // An accrual at month end, reversed on the first day of the next period.
        var accrual = await gl.DraftAsync("2026-10-31", new { autoReverse = true }, (gl.Account("520202"), 800m, 0m), (gl.Account("220202"), 0m, 800m));
        await owner.PostJson($"{JournalDocs}/{accrual}/post").OkJson();
        var reversals = jobs.ServiceProvider.GetRequiredService<AutoReversalJob>();
        Assert.Equal(0, await reversals.RunForTenantAsync(gl.Tenant.TenantId, new DateOnly(2026, 10, 31), CancellationToken.None));
        Assert.Equal(1, await reversals.RunForTenantAsync(gl.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        Assert.Equal(0, await reversals.RunForTenantAsync(gl.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        Assert.Equal(-800m, await gl.BalanceAsync("220202", "2026-10-31"));
        Assert.Equal(0m, await gl.BalanceAsync("220202", "2026-11-01"));

        var reversal = (await owner.GetAsync(Journals).OkJson()).EnumerateArray()
            .Single(j => j.GetProperty("documentDate").GetString() == "2026-11-01" && j.GetProperty("totalDebit").GetDecimal() == 800m);
        Assert.Equal("Posted", reversal.GetProperty("status").GetString());
        var links = await owner.GetAsync($"{JournalDocs}/{accrual}/links").OkJson();
        Assert.Equal("Related", links[0].GetProperty("items")[0].GetProperty("kind").GetString());

        // The accrual was reversed once already: cancelling it would reverse it twice.
        await owner.PostJson($"{JournalDocs}/{accrual}/cancel", new { reason = "Twice" }).ExpectError(409, "GL_AUTO_REVERSAL_POSTED");
        await gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Statements_balance_and_the_year_end_close_matches_the_income_statement()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        var admin = await gl.CostCenterAsync("ADM");
        var selling = await gl.CostCenterAsync("SAL");
        await gl.PostManualAsync("2026-01-10", (gl.Account("120101"), 100_000m, 0m), (gl.Account("310101"), 0m, 100_000m));
        await gl.PostManualAsync("2026-03-15", (gl.Account("120101"), 50_000m, 0m), (gl.Account("410101"), 0m, 50_000m));
        var rent = await owner.PostJson(Journals, new
        {
            documentDate = "2026-04-01", branchId = gl.BranchId, description = "Rent",
            lines = new object[]
            {
                new { accountId = gl.Account("520201"), debit = 10_000m, credit = 0m, costCenterSplit = new[] { new { costCenterId = admin, percent = 60m }, new { costCenterId = selling, percent = 40m } } },
                new { accountId = gl.Account("120101"), debit = 0m, credit = 10_000m },
            },
        }).OkJson();
        await owner.PostJson($"{JournalDocs}/{rent.GetProperty("id").GetGuid()}/post").OkJson();
        await gl.PostManualAsync("2026-05-01", (gl.Account("520101"), 5_000m, 0m), (gl.Account("120101"), 0m, 5_000m));

        var year = await gl.YearAsync();
        var range = $"companyId={gl.CompanyId}&fiscalYearId={year}";
        var tb = await owner.GetAsync($"/api/accounting/reports/trial-balance?{range}").OkJson();
        Assert.Equal(0m, tb.GetProperty("totals").GetProperty("difference").GetDecimal());
        Assert.Equal(150_000m, tb.GetProperty("totals").GetProperty("closingDebit").GetDecimal());
        var cashGroup = tb.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("code").GetString() == "12");
        Assert.Equal(135_000m, cashGroup.GetProperty("closingDebit").GetDecimal());

        var income = await owner.GetAsync($"/api/accounting/reports/income-statement?{range}&compare=PreviousYear").OkJson();
        Assert.Equal(35_000m, income.GetProperty("result").GetDecimal());
        Assert.Equal(0m, income.GetProperty("compareResult").GetDecimal());
        var adminOnly = await owner.GetAsync($"/api/accounting/reports/income-statement?{range}&costCenterId={admin}").OkJson();
        Assert.Equal(6_000m, Line(adminOnly, "operatingExpenses.total"));

        var balance = await owner.GetAsync($"/api/accounting/reports/balance-sheet?companyId={gl.CompanyId}&to=2026-12-31").OkJson();
        Assert.True(balance.GetProperty("balanced").GetBoolean());
        Assert.Equal(135_000m, balance.GetProperty("result").GetDecimal());
        Assert.Equal(35_000m, Line(balance, "currentProfit"));

        var cash = await owner.GetAsync($"/api/accounting/reports/cash-flow?{range}").OkJson();
        Assert.True(cash.GetProperty("balanced").GetBoolean());
        Assert.Equal(135_000m, cash.GetProperty("result").GetDecimal());
        Assert.Equal(35_000m, Line(cash, "netOperating"));
        Assert.Equal(100_000m, Line(cash, "netFinancing"));

        var ledger = await owner.GetAsync($"/api/accounting/reports/general-ledger?{range}&accountId={gl.Account("120101")}").OkJson();
        var cashAccount = Assert.Single(ledger.GetProperty("accounts").EnumerateArray());
        Assert.Equal(135_000m, cashAccount.GetProperty("closingBalance").GetDecimal());
        Assert.Equal(4, cashAccount.GetProperty("lines").GetArrayLength());
        var journal = await owner.GetAsync($"/api/accounting/reports/journal?{range}").OkJson();
        Assert.Equal(4, journal.GetProperty("total").GetInt32());

        // Year-end close: the closing entry carries exactly the income statement's profit to retained earnings.
        var preview = await owner.GetAsync($"/api/accounting/fiscal-years/{year}/closing-preview").OkJson();
        Assert.Equal(35_000m, preview.GetProperty("netProfit").GetDecimal());
        var closing = await owner.PostJson($"/api/accounting/fiscal-years/{year}/close").OkJson();
        Assert.Equal(income.GetProperty("result").GetDecimal(), closing.GetProperty("netProfit").GetDecimal());
        var retainedLine = closing.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("accountCode").GetString() == "320101");
        Assert.Equal(35_000m, retainedLine.GetProperty("credit").GetDecimal());
        Assert.Equal(35_000m, (await owner.GetAsync($"/api/accounting/reports/income-statement?{range}").OkJson()).GetProperty("result").GetDecimal());

        var afterClose = await owner.GetAsync($"/api/accounting/reports/balance-sheet?companyId={gl.CompanyId}&to=2026-12-31").OkJson();
        Assert.True(afterClose.GetProperty("balanced").GetBoolean());
        Assert.Equal(0m, Line(afterClose, "currentProfit"));
        Assert.Equal(35_000m, Line(afterClose, "equity.320101"));
        var closedTb = await owner.GetAsync($"/api/accounting/reports/trial-balance?{range}").OkJson();
        Assert.Equal(0m, closedTb.GetProperty("totals").GetProperty("difference").GetDecimal());
        Assert.DoesNotContain(closedTb.GetProperty("rows").EnumerateArray(), r => r.GetProperty("code").GetString() == "410101" && r.GetProperty("closingCredit").GetDecimal() != 0);

        // Balance-sheet accounts carry into the new year; profit and loss start from zero.
        var nextYear = await owner.GetAsync($"/api/accounting/reports/trial-balance?companyId={gl.CompanyId}&from=2027-01-01&to=2027-01-31&includeZero=false").OkJson();
        Assert.Equal(135_000m, nextYear.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("code").GetString() == "120101").GetProperty("openingDebit").GetDecimal());
        Assert.DoesNotContain(nextYear.GetProperty("rows").EnumerateArray(), r => r.GetProperty("code").GetString() == "410101");

        var years = await owner.GetAsync($"/api/accounting/fiscal-years?companyId={gl.CompanyId}").OkJson();
        var closedYear = years.EnumerateArray().Single(y => y.GetProperty("id").GetGuid() == year);
        Assert.Equal("Closed", closedYear.GetProperty("status").GetString());
        Assert.All(closedYear.GetProperty("periods").EnumerateArray(), p => Assert.Equal("Closed", p.GetProperty("status").GetString()));
        await owner.PostJson($"/api/accounting/fiscal-years/{year}/close").ExpectError(409, "GL_NOTHING_TO_CLOSE");

        // Reopening reverses the closing entry; closing again posts a new one.
        await owner.PostJson($"/api/accounting/fiscal-years/{year}/reopen").OkJsonOrEmpty();
        Assert.Equal(35_000m, Line(await owner.GetAsync($"/api/accounting/reports/balance-sheet?companyId={gl.CompanyId}&to=2026-12-31").OkJson(), "currentProfit"));
        Assert.Equal(35_000m, (await owner.PostJson($"/api/accounting/fiscal-years/{year}/close").OkJson()).GetProperty("netProfit").GetDecimal());

        foreach (var (report, format, type) in new[]
                 {
                     ("trial-balance", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), ("trial-balance", "pdf", "application/pdf"),
                     ("income-statement", "pdf", "application/pdf"), ("general-ledger", "xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
                 })
        {
            var file = await owner.GetAsync($"/api/accounting/reports/{report}/export?{range}&format={format}&lang=ar");
            await file.EnsureOk();
            Assert.Equal(type, file.Content.Headers.ContentType?.MediaType);
            if (format == "xlsx" && report == "trial-balance")
            {
                using var workbook = new XLWorkbook(await file.Content.ReadAsStreamAsync());
                Assert.Equal("رقم الحساب", workbook.Worksheets.First().Cell(1, 1).GetString());
            }
        }
    }

    [Fact]
    public async Task Fx_revaluation_adjusts_foreign_currency_accounts_and_cancels_cleanly()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        var usdBank = (await owner.PostJson("/api/accounting/accounts", new
        {
            companyId = gl.CompanyId, code = "120202", nameAr = "بنك - دولار", nameEn = "Bank - USD", parentId = gl.Account("1202"), type = "Asset", currencyCode = "USD",
        }).OkJson()).GetProperty("id").GetGuid();
        await owner.PutJson("/api/accounting/rates", new { companyId = gl.CompanyId, currencyCode = "USD", date = "2026-10-01", rate = 50m }).OkJson();
        await owner.PutJson("/api/accounting/rates", new { companyId = gl.CompanyId, currencyCode = "USD", date = "2026-10-31", rate = 52m }).OkJson();
        var lookup = await owner.GetAsync($"/api/accounting/rates/lookup?companyId={gl.CompanyId}&currencyCode=USD&date=2026-10-15").OkJson();
        Assert.Equal(50m, lookup.GetProperty("rate").GetDecimal());

        var deposit = await owner.PostJson(Journals, new
        {
            documentDate = "2026-10-05", branchId = gl.BranchId, description = "USD capital",
            lines = new object[]
            {
                new { accountId = usdBank, debit = 1000m, credit = 0m, currencyCode = "USD" },
                new { accountId = gl.Account("310101"), debit = 0m, credit = 50_000m },
            },
        }).OkJson();
        Assert.Equal(50m, deposit.GetProperty("lines")[0].GetProperty("exchangeRate").GetDecimal());
        await owner.PostJson($"{JournalDocs}/{deposit.GetProperty("id").GetGuid()}/post").OkJson();

        var preview = await owner.PostJson("/api/accounting/fx-revaluations/preview", new { companyId = gl.CompanyId, date = "2026-10-31" }).OkJson();
        Assert.Equal(2000m, Assert.Single(preview.GetProperty("lines").EnumerateArray()).GetProperty("difference").GetDecimal());
        var run = await owner.PostJson("/api/accounting/fx-revaluations", new { companyId = gl.CompanyId, date = "2026-10-31" }).OkJson();
        Assert.Equal(2000m, run.GetProperty("totalGain").GetDecimal());
        await owner.PostJson("/api/accounting/fx-revaluations", new { companyId = gl.CompanyId, date = "2026-10-31" }).ExpectError(409, "GL_REVALUATION_EXISTS");
        Assert.Equal(52_000m, await gl.BalanceAsync(usdBank, "2026-10-31"));
        Assert.Equal(-2000m, await gl.BalanceAsync("420102", "2026-10-31"));
        await gl.AssertTrialBalanceIsZeroAsync();

        var runId = run.GetProperty("runId").GetGuid();
        await owner.PostJson($"/api/accounting/fx-revaluations/{runId}/cancel").OkJsonOrEmpty();
        Assert.Equal(50_000m, await gl.BalanceAsync(usdBank, "2026-10-31"));
        await owner.PostJson($"/api/accounting/fx-revaluations/{runId}/cancel").ExpectError(409, "GL_ALREADY_REVERSED");

        // The realized difference at settlement (P6): a receivable of USD 100 booked at 50, collected at 52.
        var realized = FxMath.Realized(100m, 50m, 52m, FxExposure.Asset);
        await using var scope = await gl.ScopeAsync();
        var line = await scope.ServiceProvider.GetRequiredService<IExchangeRates>().RealizedDifferenceLineAsync(gl.CompanyId, gl.BranchId, realized.Difference);
        Assert.Equal(gl.Account("420101"), line!.AccountId);
        Assert.Equal(200m, line.CreditBase);
    }

    [Fact]
    public async Task Opening_balances_import_from_excel_into_a_draft_opening_journal()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        string[] headers = ["Date", "Branch code", "Account code", "Debit", "Credit"];
        var bad = Workbook(headers, ["2026-01-01", "MAIN", "120101", "10000", "0"], ["2026-01-01", "MAIN", "120301", "500", "0"]);
        var badJob = (await Upload(owner, "gl.openingBalances", bad).OkJson()).GetProperty("id").GetGuid();
        var validation = await owner.PostJson($"/api/imports/jobs/{badJob}/validate").OkJson();
        Assert.Contains(validation.GetProperty("errors").EnumerateArray(), e => e.GetProperty("rowNumber").GetInt32() == 3 && e.GetProperty("code").GetString() == "GL_CONTROL_ACCOUNT");

        var good = Workbook(headers, ["2026-01-01", "MAIN", "120101", "10000", "0"], ["2026-01-01", "MAIN", "310101", "0", "8000"]);
        var job = (await Upload(owner, "gl.openingBalances", good).OkJson()).GetProperty("id").GetGuid();
        var done = await owner.PostJson($"/api/imports/jobs/{job}/commit").OkJson();
        Assert.Equal(2, done.GetProperty("importedRows").GetInt32());

        var draft = Assert.Single((await owner.GetAsync(Journals).OkJson()).EnumerateArray());
        Assert.Equal("Opening", draft.GetProperty("kind").GetString());
        var detail = await owner.GetAsync($"{Journals}/{draft.GetProperty("id").GetGuid()}").OkJson();
        var balancing = detail.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("accountCode").GetString() == "320103");
        Assert.Equal(2000m, balancing.GetProperty("credit").GetDecimal());
        await owner.PostJson($"{JournalDocs}/{draft.GetProperty("id").GetGuid()}/post").OkJson();
        Assert.Equal(10_000m, await gl.BalanceAsync("120101", "2026-01-31"));

        // Exchange rates and accounts import the same way.
        var rates = Workbook(["Company code", "Currency", "Date", "Rate"], ["C1", "USD", "2026-11-01", "48.5"], ["C1", "EUR", "2026-11-01", "52.25"]);
        var ratesJob = (await Upload(owner, "gl.rates", rates).OkJson()).GetProperty("id").GetGuid();
        Assert.Equal(2, (await owner.PostJson($"/api/imports/jobs/{ratesJob}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var accounts = Workbook(["Company code", "Account code", "Arabic name", "English name", "Parent code", "Type"],
            ["C1", "520291", "مصروفات نظافة", "Cleaning", "5202", "Expense"], ["C1", "520292", "مصروفات أمن", "Security", "5202", "مصروفات"]);
        var accountsJob = (await Upload(owner, "gl.accounts", accounts).OkJson()).GetProperty("id").GetGuid();
        Assert.Equal(2, (await owner.PostJson($"/api/imports/jobs/{accountsJob}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var list = await owner.PostJson("/api/lists/gl.accounts/query", new { search = "52029" }).OkJson();
        Assert.Equal(2, list.GetProperty("total").GetInt32());
        var search = await owner.GetAsync($"/api/search?q={Uri.EscapeDataString("نظافة")}").OkJson();
        Assert.Contains(search.EnumerateArray(), g => g.GetProperty("key").GetString() == "gl.accounts");
        Assert.Equal(1, (await owner.PostJson("/api/lists/gl.journals/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(2, (await owner.PostJson("/api/lists/gl.rates/query", new { }).OkJson()).GetProperty("total").GetInt32());
    }

    [Fact]
    public async Task Turning_accounting_off_hides_its_api_but_the_posting_contract_keeps_working()
    {
        var gl = await Gl.SetupAsync(Factory);
        using var admin = await PlatformAdminAsync();
        var planKey = $"no-gl-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "بدون حسابات", nameEn = "No accounting", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100,
            trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules = Array.Empty<string>(),
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{gl.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() })
            .OkJsonOrEmpty();

        await gl.Tenant.Owner.GetAsync($"/api/accounting/accounts?companyId={gl.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await gl.Tenant.Owner.GetAsync($"/api/accounting/reports/trial-balance?companyId={gl.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await gl.Tenant.Owner.PostJson("/api/lists/gl.journals/query", new { }).ExpectError(403, "MODULE_DISABLED");

        // Rule R5: every posted document still creates its entry.
        await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-10", "EGP", 1m, gl.Line("120101", 250m, 0m), gl.Line("410101", 0m, 250m));
        await using var scope = await gl.ScopeAsync();
        var balance = await scope.ServiceProvider.GetRequiredService<IGeneralLedger>().BalanceAsync(gl.CompanyId, gl.Account("120101"), new DateOnly(2026, 11, 30));
        Assert.Equal(250m, balance.BalanceBase);
    }

    [Fact]
    public async Task Every_accounting_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Gl.SetupAsync(Factory);
        var b = await Gl.SetupAsync(Factory);
        var ownerA = a.Tenant.Owner;
        var ownerB = b.Tenant.Owner;

        var journal = await a.PostManualAsync("2026-11-10", (a.Account("520201"), 100m, 0m), (a.Account("120101"), 0m, 100m));
        var entryId = (await ownerA.GetAsync($"{Journals}/{journal}").OkJson()).GetProperty("ledgerEntries")[0].GetProperty("entryId").GetGuid();
        var costCenter = await a.CostCenterAsync("ISO");
        var rate = (await ownerA.PutJson("/api/accounting/rates", new { companyId = a.CompanyId, currencyCode = "USD", date = "2026-11-01", rate = 49m }).OkJson())
            .GetProperty("id").GetGuid();
        var recurring = (await ownerA.PostJson("/api/accounting/recurring-entries", new
        {
            branchId = a.BranchId, nameAr = "ق", nameEn = "R", frequency = "Monthly", startDate = "2026-12-01",
            lines = new object[] { new { accountId = a.Account("520201"), debit = 1m, credit = 0m }, new { accountId = a.Account("120101"), debit = 0m, credit = 1m } },
        }).OkJson()).GetProperty("id").GetGuid();
        var rule = (await ownerA.PutJson("/api/accounting/posting-setup", new { companyId = a.CompanyId, purpose = "sales", accountId = a.Account("410104"), itemGroupId = (await ownerA.PostJson("/api/inventory/groups", new { code = "ISO", nameAr = "مجموعة معزولة" }).OkJson()).GetProperty("id").GetGuid() })
            .OkJson()).GetProperty("id").GetGuid();
        var period = await a.PeriodAsync("2026-11-01");
        var year = await a.YearAsync();

        // B's token never reaches A's rows: unknown ids, unknown company.
        await ownerB.GetAsync($"{Journals}/{journal}").ExpectError(404, "NOT_FOUND");
        await ownerB.PutJson($"{Journals}/{journal}", b.Body("2026-11-10", (b.Account("520201"), 1m, 0m), (b.Account("120101"), 0m, 1m))).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"{JournalDocs}/{journal}/post").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/accounts/{a.Account("120101")}").ExpectError(404, "GL_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/accounts?companyId={a.CompanyId}").ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/entries/{entryId}").ExpectError(404, "NOT_FOUND");
        Assert.Equal(0, (await ownerB.GetAsync($"/api/accounting/entries?sourceType=gl.journal&sourceId={journal}").OkJson()).GetArrayLength());
        await ownerB.PutJson($"/api/accounting/dimension-values/{costCenter}", new { code = "X", nameAr = "س", nameEn = "X" }).ExpectError(404, "NOT_FOUND");
        await ownerB.DeleteAsync($"/api/accounting/rates/{rate}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/rates?companyId={a.CompanyId}").ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/recurring-entries/{recurring}").ExpectError(404, "NOT_FOUND");
        await ownerB.DeleteAsync($"/api/accounting/posting-setup/{rule}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/posting-setup?companyId={a.CompanyId}").ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/fiscal-years?companyId={a.CompanyId}").ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await ownerB.PostJson($"/api/accounting/periods/{period}/close").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/accounting/fiscal-years/{year}/close").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/accounting/fiscal-years/{year}/closing-preview").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson("/api/accounting/fx-revaluations/preview", new { companyId = a.CompanyId, date = "2026-11-30" }).ExpectError(404, "GL_COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/print/gl.journal/{journal}").ExpectError(404, "NOT_FOUND");
        foreach (var report in new[] { "journal", "general-ledger", "trial-balance", "income-statement", "balance-sheet", "cash-flow" })
        {
            await ownerB.GetAsync($"/api/accounting/reports/{report}?companyId={a.CompanyId}").ExpectError(404, "GL_COMPANY_NOT_FOUND");
        }

        await ownerB.PostJson($"/api/accounting/journals", a.Body("2026-11-10", (a.Account("520201"), 1m, 0m), (a.Account("120101"), 0m, 1m)))
            .ExpectError(400, "VALIDATION_FAILED");

        // B's lists, search and dimension values hold only B's rows.
        foreach (var list in new[] { "gl.accounts", "gl.journals", "gl.rates" })
        {
            var rows = await ownerB.PostJson($"/api/lists/{list}/query", new { pageSize = 200 }).OkJson();
            Assert.DoesNotContain(rows.GetProperty("items").EnumerateArray(), r => r.TryGetProperty("companyId", out var c) && c.GetGuid() == a.CompanyId);
        }

        Assert.Empty((await ownerB.GetAsync("/api/accounting/dimensions/CostCenter/values").OkJson()).EnumerateArray());
        Assert.Empty((await ownerB.GetAsync("/api/accounting/recurring-entries").OkJson()).EnumerateArray());
        Assert.Equal(0m, (await ownerB.GetAsync($"/api/accounting/reports/trial-balance?companyId={b.CompanyId}&from=2026-01-01&to=2026-12-31").OkJson())
            .GetProperty("totals").GetProperty("closingDebit").GetDecimal());

        // A's data is untouched.
        Assert.Equal(-100m, await a.BalanceAsync("120101", "2026-11-30"));
    }

    [Fact]
    public async Task Posting_a_100_line_entry_takes_under_three_seconds()
    {
        var gl = await Gl.SetupAsync(Factory);
        var owner = gl.Tenant.Owner;
        await gl.PostManualAsync("2026-11-01", (gl.Account("520201"), 1m, 0m), (gl.Account("120101"), 0m, 1m)); // warms the caches and plans

        var lines = Enumerable.Range(0, 50).Select(i => (object)new { accountId = gl.Account("520101"), debit = 100m + i, credit = 0m, description = $"Salary {i}" })
            .Concat(Enumerable.Range(0, 50).Select(i => (object)new { accountId = gl.Account("120101"), debit = 0m, credit = 100m + i, description = $"Paid {i}" }))
            .ToArray();
        var draft = await owner.PostJson(Journals, new { documentDate = "2026-11-15", branchId = gl.BranchId, description = "Payroll", lines }).OkJson();
        var watch = Stopwatch.StartNew();
        await owner.PostJson($"{JournalDocs}/{draft.GetProperty("id").GetGuid()}/post").OkJson();
        watch.Stop();
        output.WriteLine($"100-line manual journal posted in {watch.Elapsed.TotalMilliseconds:0} ms");
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(3), $"Posting 100 lines took {watch.Elapsed.TotalMilliseconds:0} ms.");

        // The same budget through the contract, as a 100-line invoice from P12 would post.
        var system = Enumerable.Range(0, 99).Select(i => gl.Line("410101", 0m, 10m + i)).Prepend(gl.Line("120301", Enumerable.Range(0, 99).Sum(i => 10m + i), 0m)).ToArray();
        watch.Restart();
        var posted = await gl.PostSystemAsync(Guid.NewGuid(), "2026-11-15", "EGP", 1m, system);
        watch.Stop();
        Assert.Equal(100, posted.LineCount);
        output.WriteLine($"100-line system entry posted in {watch.Elapsed.TotalMilliseconds:0} ms");
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(3), $"Posting 100 lines through the contract took {watch.Elapsed.TotalMilliseconds:0} ms.");
    }

    // ---------------------------------------------------------------------------------------------

    private static decimal Line(JsonElement statement, string key) =>
        statement.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("key").GetString() == key).GetProperty("amount").GetDecimal();

    private async Task<HttpClient> InviteAsync(TestTenant tenant, Guid roleId)
    {
        var email = $"gl-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds = new[] { roleId }, allBranches = true }).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "GL" })
            .OkJsonOrEmpty();
        return await Factory.LoginAsync(email, "Member12345", tenant.Slug);
    }

    private async Task<HttpClient> PlatformAdminAsync()
    {
        var email = $"admin-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = Factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Platform Admin", reset: false);
        return await Factory.LoginAsync(email, password);
    }

    private static byte[] Workbook(string[] headers, params string[][] rows)
    {
        using var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Data");
        for (var c = 0; c < headers.Length; c++)
        {
            sheet.Cell(1, c + 1).Value = headers[c];
        }

        for (var r = 0; r < rows.Length; r++)
        {
            for (var c = 0; c < rows[r].Length; c++)
            {
                sheet.Cell(r + 2, c + 1).Value = rows[r][c];
            }
        }

        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    private static Task<HttpResponseMessage> Upload(HttpClient client, string key, byte[] content)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        form.Add(file, "file", "data.xlsx");
        return client.PostAsync($"/api/imports/{key}/upload", form);
    }

    private static class Permissions
    {
        public const string PostClosedPeriod = Makhazin.BuildingBlocks.Security.Permissions.Sensitive.PostClosedPeriod;
    }
}

/// <summary>A signed-up tenant with its first company, main branch and chart of accounts.</summary>
internal sealed record Gl(ApiFactory Factory, TestTenant Tenant, Guid CompanyId, Guid BranchId, IReadOnlyDictionary<string, Guid> Accounts)
{
    public static async Task<Gl> SetupAsync(ApiFactory factory, string country = "EG")
    {
        var tenant = await factory.SignupAsync(country: country);
        var company = (await tenant.Owner.GetAsync("/api/companies").OkJson())[0].GetProperty("id").GetGuid();
        var branch = (await tenant.Owner.GetAsync("/api/branches").OkJson())[0].GetProperty("id").GetGuid();
        var accounts = (await tenant.Owner.GetAsync($"/api/accounting/accounts?companyId={company}").OkJson()).EnumerateArray()
            .ToDictionary(a => a.GetProperty("code").GetString()!, a => a.GetProperty("id").GetGuid());
        return new Gl(factory, tenant, company, branch, accounts);
    }

    public Guid Account(string code) => Accounts[code];

    public object Body(string date, params (Guid Account, decimal Debit, decimal Credit)[] lines) => new
    {
        documentDate = date, branchId = BranchId, description = "Test journal",
        lines = lines.Select(l => new { accountId = l.Account, debit = l.Debit, credit = l.Credit }).ToArray(),
    };

    public Task<Guid> DraftAsync(string date, params (Guid Account, decimal Debit, decimal Credit)[] lines) => DraftAsync(date, null, lines);

    public async Task<Guid> DraftAsync(string date, object? extra, params (Guid Account, decimal Debit, decimal Credit)[] lines)
    {
        var body = JsonSerializer.SerializeToNode(Body(date, lines), TestApi.JsonOptions)!.AsObject();
        if (extra is not null)
        {
            foreach (var (key, value) in JsonSerializer.SerializeToNode(extra, TestApi.JsonOptions)!.AsObject().ToList())
            {
                body[key] = value?.DeepClone();
            }
        }

        return (await Tenant.Owner.PostJson("/api/accounting/journals", body).OkJson()).GetProperty("id").GetGuid();
    }

    public async Task<Guid> PostManualAsync(string date, params (Guid Account, decimal Debit, decimal Credit)[] lines)
    {
        var id = await DraftAsync(date, lines);
        await Tenant.Owner.PostJson($"/api/documents/gl.journal/{id}/post").OkJson();
        return id;
    }

    public JournalLineRequest Line(string code, decimal debit, decimal credit) => new() { AccountId = Account(code), BranchId = BranchId, Debit = debit, Credit = credit };

    public Task<AsyncServiceScope> ScopeAsync() =>
        Factory.Services.GetRequiredService<ITenantScopeFactory>().CreateAsync(Tenant.TenantId, Tenant.OwnerId);

    /// <summary>A system posting through <see cref="IJournalPoster"/>, as a P6–P13 document would make it.</summary>
    public async Task<PostedJournal> PostSystemAsync(Guid sourceId, string date, string currency, decimal rate, params JournalLineRequest[] lines)
    {
        await using var scope = await ScopeAsync();
        return await scope.ServiceProvider.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
        {
            CompanyId = CompanyId, Date = DateOnly.Parse(date), SourceType = "sales.invoice", SourceId = sourceId, SourceNumber = "INV-TEST",
            CurrencyCode = currency, ExchangeRate = rate, Lines = lines,
        });
    }

    public Task<decimal> BalanceAsync(string code, string asOf) => BalanceAsync(Account(code), asOf);

    public async Task<decimal> BalanceAsync(Guid accountId, string asOf)
    {
        var ledger = await Tenant.Owner.GetAsync($"/api/accounting/reports/general-ledger?companyId={CompanyId}&from=2000-01-01&to={asOf}&accountId={accountId}").OkJson();
        var accounts = ledger.GetProperty("accounts").EnumerateArray().ToList();
        return accounts.Count == 0 ? 0 : accounts[0].GetProperty("closingBalance").GetDecimal();
    }

    public async Task AssertTrialBalanceIsZeroAsync()
    {
        var tb = await Tenant.Owner.GetAsync($"/api/accounting/reports/trial-balance?companyId={CompanyId}&from=2026-01-01&to=2027-12-31").OkJson();
        Assert.Equal(0m, tb.GetProperty("totals").GetProperty("difference").GetDecimal());
    }

    public async Task<Guid> CostCenterAsync(string code) =>
        (await Tenant.Owner.PostJson("/api/accounting/dimensions/CostCenter/values", new { code, nameAr = "مركز " + code, nameEn = "Center " + code }).OkJson())
        .GetProperty("id").GetGuid();

    public async Task<Guid> YearAsync() =>
        (await Tenant.Owner.GetAsync($"/api/accounting/fiscal-years?companyId={CompanyId}").OkJson()).EnumerateArray()
        .Single(y => y.GetProperty("startDate").GetString() == "2026-01-01").GetProperty("id").GetGuid();

    public async Task<Guid> PeriodAsync(string start) =>
        (await Tenant.Owner.GetAsync($"/api/accounting/fiscal-years?companyId={CompanyId}").OkJson()).EnumerateArray()
        .SelectMany(y => y.GetProperty("periods").EnumerateArray())
        .Single(p => p.GetProperty("startDate").GetString() == start).GetProperty("id").GetGuid();
}

internal static class ApiErrorAssertions
{
    /// <summary>Asserts that a direct call into the module fails with the coded <see cref="ApiException"/>.</summary>
    public static async Task ExpectApiError(this Task task, string code)
    {
        var e = await Assert.ThrowsAsync<ApiException>(() => task);
        Assert.Equal(code, e.Code);
    }
}
