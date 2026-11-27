using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Application;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P8: the tax engine, the register and the VAT return on real SQL Server. There are no sales or purchase documents before P11 and
/// P12, so taxed documents are P7 expenses, vouchers and custody settlements, and documents posted through the contracts the way
/// P11, P12 and P13 will post them.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class TaxTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian and Saudi templates.
    private const string MainCash = "120101";
    private const string InputVat = "120504";
    private const string OutputVat = "220301";
    private const string Rent = "520201";
    private const string Misc = "520209";
    private const string OtherIncome = "420105";
    private const string Sales = "410101";
    private const string Capital = "310101";

    private static readonly DateOnly TodayDate = DateOnly.FromDateTime(DateTime.UtcNow);
    private static readonly string Today = TodayDate.ToString("yyyy-MM-dd");

    [Fact]
    public async Task Signup_seeds_the_country_tax_codes_with_their_history_categories_settings_and_unit_codes_for_both_countries()
    {
        var eg = await Tr.SetupAsync(Factory);
        var codes = await CodesAsync(eg.Owner, "EG");
        var vat14 = codes["VAT14"];
        Assert.Equal("Vat", vat14.GetProperty("kind").GetString());
        Assert.Equal(("T1", "V009"), (vat14.GetProperty("authorityTaxType").GetString(), vat14.GetProperty("authoritySubtype").GetString()));
        Assert.Equal([13m, 14m], vat14.GetProperty("rates").EnumerateArray().Select(r => r.GetProperty("rate").GetDecimal()));
        Assert.Equal("2017-06-30", vat14.GetProperty("rates")[0].GetProperty("validTo").GetString());
        Assert.Equal("Z", codes["ZERO-EXPORT"].GetProperty("category").GetString());
        Assert.True(codes["ZERO-EXPORT"].GetProperty("isExport").GetBoolean());
        Assert.Equal(["WHT-W001", "WHT-W002", "WHT-W003", "WHT-W004", "WHT-W006", "WHT-W010"],
            codes.Values.Where(c => c.GetProperty("kind").GetString() == "Withholding").Select(c => c.GetProperty("code").GetString()).Order());
        Assert.Equal("T2", codes["TBL-8"].GetProperty("authorityTaxType").GetString());
        Assert.Null(codes["TBL-8"].GetProperty("inputPurpose").GetString());

        var categories = await CategoriesAsync(eg.Owner);
        Assert.Equal(["VAT14"], categories["STANDARD"].GetProperty("codes").EnumerateArray().Select(c => c.GetProperty("code").GetString()));
        Assert.Equal(["TBL-8", "VAT14"], categories["TABLE-8"].GetProperty("codes").EnumerateArray().Select(c => c.GetProperty("code").GetString()).Order());
        var settings = await eg.Owner.GetAsync($"/api/tax/settings?companyId={eg.CompanyId}").OkJson();
        Assert.Equal(categories["STANDARD"].GetProperty("id").GetGuid(), settings.GetProperty("defaultCategoryId").GetGuid());
        Assert.Equal(codes["EXEMPT"].GetProperty("id").GetGuid(), settings.GetProperty("exemptCodeId").GetGuid());
        Assert.Equal(codes["ZERO-EXPORT"].GetProperty("id").GetGuid(), settings.GetProperty("exportCodeId").GetGuid());
        Assert.Equal("manual", settings.GetProperty("eInvoicingAdapter").GetString());
        var units = (await eg.Owner.GetAsync("/api/tax/unit-codes?country=EG").OkJson()).EnumerateArray().ToDictionary(u => u.GetProperty("unitCode").GetString()!,
            u => u.GetProperty("authorityCode").GetString());
        Assert.Equal(("EA", "KGM", "M"), (units["PCS"], units["KG"], units["M"]));
        var rules = await eg.Owner.GetAsync($"/api/tax/rules?companyId={eg.CompanyId}").OkJson();
        Assert.Equal(("EgyptEta", 5), (rules.GetProperty("method").GetString(), rules.GetProperty("lineDecimals").GetInt32()));
        var rates2017 = (await eg.Owner.GetAsync($"/api/tax/rates?companyId={eg.CompanyId}&date=2017-06-30").OkJson()).EnumerateArray()
            .ToDictionary(r => r.GetProperty("code").GetProperty("code").GetString()!, r => r.GetProperty("rate").GetDecimal());
        Assert.Equal(13m, rates2017["VAT14"]);
        Assert.Contains((await eg.Owner.GetAsync("/api/search?q=VAT14").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "tax.codes");
        Assert.True((await eg.Owner.PostJson("/api/lists/tax.codes/query", new { }).OkJson()).GetProperty("total").GetInt32() >= 13);
        Assert.Contains((await eg.Owner.GetAsync("/api/tax/adapters").OkJson()).EnumerateArray(), a => a.GetProperty("key").GetString() == "manual");

        var sa = await Tr.SetupAsync(Factory, "SA");
        var saCodes = await CodesAsync(sa.Owner, "SA");
        Assert.Equal([5m, 15m], saCodes["VAT15"].GetProperty("rates").EnumerateArray().Select(r => r.GetProperty("rate").GetDecimal()));
        Assert.Equal("VATEX-SA-32", saCodes["ZERO-EXP-G"].GetProperty("exemptionReasonCode").GetString());
        Assert.Equal("E", saCodes["EXEMPT-FIN"].GetProperty("category").GetString());
        Assert.DoesNotContain(saCodes.Values, c => c.GetProperty("kind").GetString() == "TableTax");
        Assert.Equal("PCE", (await sa.Owner.GetAsync("/api/tax/unit-codes?country=SA").OkJson()).EnumerateArray()
            .Single(u => u.GetProperty("unitCode").GetString() == "PCS").GetProperty("authorityCode").GetString());
        Assert.Equal("SaudiZatca", (await sa.Owner.GetAsync($"/api/tax/rules?companyId={sa.CompanyId}").OkJson()).GetProperty("method").GetString());
        var before = await CalculateAsync(sa.Owner, sa.CompanyId, "2020-06-30", "Output", new { unitPrice = 100m });
        var after = await CalculateAsync(sa.Owner, sa.CompanyId, "2020-07-01", "Output", new { unitPrice = 100m });
        Assert.Equal((5m, 15m), (before.GetProperty("taxTotal").GetDecimal(), after.GetProperty("taxTotal").GetDecimal()));

        // A Saudi company added later to the Egyptian tenant: its country's codes come at the next start-up (the seeder), or on its first use.
        var second = (await eg.Owner.PostJson("/api/companies", new
        {
            code = "C2", nameAr = "شركة سعودية", nameEn = "Saudi Co", country = "SA", baseCurrency = "SAR", fiscalYearStartMonth = 1,
        }).OkJson()).GetProperty("id").GetGuid();
        Assert.Empty(await CodesAsync(eg.Owner, "SA"));
        await using (var scope = await eg.Gl.ScopeAsync())
        {
            await new TaxSeeder().SeedAsync(null!, scope.ServiceProvider, CancellationToken.None);
        }

        Assert.Contains("VAT15", (await CodesAsync(eg.Owner, "SA")).Keys);
        var secondSettings = await eg.Owner.GetAsync($"/api/tax/settings?companyId={second}").OkJson();
        Assert.Equal("SA", secondSettings.GetProperty("country").GetString());
        var standard = (await CategoriesAsync(eg.Owner))["STANDARD"];
        Assert.Equal(["EG", "SA"], standard.GetProperty("codes").EnumerateArray().Select(c => c.GetProperty("country").GetString()).Order());
        // Running it again changes nothing.
        await using (var scope = await eg.Gl.ScopeAsync())
        {
            await new TaxSeeder().SeedAsync(null!, scope.ServiceProvider, CancellationToken.None);
            var db = scope.ServiceProvider.GetRequiredService<TaxDbContext>();
            Assert.Equal(1, await db.Codes.CountAsync(c => c.Code == "VAT15"));
            Assert.Equal(2, await db.Settings.CountAsync());
        }
    }

    [Fact]
    public async Task A_treasury_expense_with_a_tax_code_posts_its_vat_to_the_codes_account_and_records_it_in_the_register()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        await tr.FundBoxAsync(20_000m, "2026-11-01");
        var codes = await CodesAsync(owner, "EG");
        var categories = await ExpenseCategoriesAsync(tr);

        // A receipt of 1,140 including 14% VAT: 1,000 rent and 140 input VAT.
        var expense = await tr.PostVoucherAsync("expenses", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, partyName = "مكتب العقارات", reference = "INV-77",
            lines = new[] { new { kind = "Expense", amount = 1_140m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["VAT14"]), amountIncludesTax = true } },
        });
        var line = (await owner.GetAsync($"/api/treasury/expenses/{expense}").OkJson()).GetProperty("lines")[0];
        Assert.Equal((1_000m, 140m, 1_140m), (line.GetProperty("amount").GetDecimal(), line.GetProperty("taxAmount").GetDecimal(), line.GetProperty("total").GetDecimal()));
        Assert.Equal(Id(codes["VAT14"]), line.GetProperty("taxCodeId").GetGuid());
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 18_860m), (Rent, 1_000m), (InputVat, 140m));
        var rows = (await owner.GetAsync($"/api/tax/register/source?sourceType=tr.expense&sourceId={expense}").OkJson()).EnumerateArray().ToList();
        var row = Assert.Single(rows);
        Assert.Equal(("Input", "VAT14", 14m), (row.GetProperty("direction").GetString(), row.GetProperty("code").GetString(), row.GetProperty("rate").GetDecimal()));
        Assert.Equal((1_000m, 140m, 140m), (row.GetProperty("baseAmount").GetDecimal(), row.GetProperty("taxAmount").GetDecimal(), row.GetProperty("ledgerAmountBase").GetDecimal()));
        Assert.Equal(("مكتب العقارات", "T1"), (row.GetProperty("partyName").GetString(), row.GetProperty("authorityTaxType").GetString()));
        Assert.Equal(tr.Gl.Account(InputVat), row.GetProperty("accountId").GetGuid());

        // The amount on the vendor's receipt wins over the computed one only when it matches the code; an exempt line has no tax but is recorded.
        var given = await tr.PostVoucherAsync("expenses", new
        {
            documentDate = "2026-11-03", treasuryAccountId = tr.CashBox,
            lines = new object[]
            {
                new { kind = "Expense", amount = 500m, expenseCategoryId = categories["STATIONERY"], taxCodeId = Id(codes["VAT14"]), taxAmount = 70m },
                new { kind = "Expense", amount = 300m, expenseCategoryId = categories["MISC"], taxCodeId = Id(codes["EXEMPT"]) },
            },
        });
        Assert.Equal(870m, (await owner.GetAsync($"/api/treasury/expenses/{given}").OkJson()).GetProperty("amount").GetDecimal());
        var givenRows = (await owner.GetAsync($"/api/tax/register/source?sourceType=tr.expense&sourceId={given}").OkJson()).EnumerateArray().ToList();
        Assert.Equal(2, givenRows.Count);
        Assert.Contains(givenRows, r => r.GetProperty("code").GetString() == "EXEMPT" && r.GetProperty("baseAmount").GetDecimal() == 300m
                                        && r.GetProperty("taxAmount").GetDecimal() == 0m && r.GetProperty("accountId").ValueKind == JsonValueKind.Null);
        await tr.AssertBalancesAsync("2026-11-30", (InputVat, 210m), ("520204", 500m), (Misc, 300m));
        Assert.Equal(3, (await owner.PostJson("/api/lists/tax.entries/query", new { }).OkJson()).GetProperty("total").GetInt32());

        // What the engine refuses: a receipt amount that does not match the code, a code of another country, a withholding code, a tax on a partner line.
        var body = (object line0) => new { documentDate = "2026-11-03", treasuryAccountId = tr.CashBox, lines = new[] { line0 } };
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["VAT14"]), taxAmount = 71m }))
            .ExpectError(400, TaxErrorCodes.AmountMismatch);
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 300m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["EXEMPT"]), taxAmount = 0.01m }))
            .ExpectError(400, TaxErrorCodes.AmountMismatch);
        // A vendor who rounded per item: within half a percent of the code's tax, its amount is kept.
        var rounded = await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["VAT14"]), taxAmount = 70.30m }))
            .OkJson();
        Assert.Equal(70.30m, rounded.GetProperty("lines")[0].GetProperty("taxAmount").GetDecimal());
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["WHT-W004"]) }))
            .ExpectError(400, TaxErrorCodes.CodeNotAllowed);
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxCodeId = Guid.NewGuid() }))
            .ExpectError(400, TaxErrorCodes.CodeNotFound);
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxAmount = 70m }))
            .ExpectError(400, "VALIDATION_FAILED");
        var customer = await tr.Bp.PartnerAsync("عميل", "Customer");
        await owner.PostJson("/api/treasury/receipts", new
        {
            documentDate = "2026-11-03", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Partner", amount = 100m, partnerId = customer, role = "Customer", taxCodeId = Id(codes["VAT14"]) } },
        }).ExpectError(400, "VALIDATION_FAILED");
        var sa = await Tr.SetupAsync(Factory, "SA");
        var vat15 = Id((await CodesAsync(sa.Owner, "SA"))["VAT15"]);
        await owner.PostJson("/api/treasury/expenses", body(new { kind = "Expense", amount = 500m, expenseCategoryId = categories["RENT"], taxCodeId = vat15 }))
            .ExpectError(400, TaxErrorCodes.CodeNotFound);

        // A custody expense with the supplier's receipt: the supplier and receipt number go on the register row.
        var custodian = (await owner.PostJson("/api/treasury/custodians", new { companyId = tr.CompanyId, nameAr = "سامي" }).OkJson()).GetProperty("id").GetGuid();
        await tr.PostVoucherAsync("payments", new { documentDate = "2026-11-04", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Custody", amount = 1_000m, custodianId = custodian } } });
        var settlement = (await owner.PostJson("/api/treasury/custody-settlements", new
        {
            documentDate = "2026-11-05", custodianId = custodian, treasuryAccountId = tr.CashBox, closeCustody = true,
            lines = new[] { new { amount = 228m, expenseCategoryId = categories["MAINTENANCE"], supplierName = "ورشة الأمل", invoiceNumber = "W-9", taxCodeId = Id(codes["VAT14"]), amountIncludesTax = true } },
        }).OkJson());
        var settlementLine = settlement.GetProperty("lines")[0];
        Assert.Equal((200m, 28m), (settlementLine.GetProperty("amount").GetDecimal(), settlementLine.GetProperty("taxAmount").GetDecimal()));
        Assert.Equal(772m, settlement.GetProperty("returnedAmount").GetDecimal());
        await owner.PostJson($"/api/documents/tr.custodySettlement/{settlement.GetProperty("id").GetGuid()}/post").OkJson();
        var custodyRow = Assert.Single((await owner.GetAsync($"/api/tax/register/source?sourceType=tr.custodySettlement&sourceId={settlement.GetProperty("id").GetGuid()}")
            .OkJson()).EnumerateArray());
        Assert.Equal(("ورشة الأمل", 28m), (custodyRow.GetProperty("partyName").GetString(), custodyRow.GetProperty("taxAmount").GetDecimal()));
        await tr.AssertBalancesAsync("2026-11-30", (InputVat, 238m), ("520205", 200m), ("120501", 0m));
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task The_vat_return_reconciles_with_the_tax_accounts_including_a_reversal_and_a_foreign_currency_document()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        await tr.FundBoxAsync(100_000m, Today);
        await tr.RateAsync("USD", Today, 50m);
        var codes = await CodesAsync(owner, "EG");
        var categories = await ExpenseCategoriesAsync(tr);

        // Input VAT: an expense (cancelled below), and a dollar expense paid from the pound box at 50.
        var cancelled = await tr.PostVoucherAsync("expenses", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Expense", amount = 1_000m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["VAT14"]) } },
        });
        var dollars = await tr.PostVoucherAsync("payments", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox, currencyCode = "USD", exchangeRate = 50m,
            lines = new[] { new { kind = "Expense", amount = 100m, expenseCategoryId = categories["MISC"], taxCodeId = Id(codes["VAT14"]) } },
        });
        var usdRow = Assert.Single((await owner.GetAsync($"/api/tax/register/source?sourceType=tr.payment&sourceId={dollars}").OkJson()).EnumerateArray());
        Assert.Equal(("USD", 14m, 700m, 5_000m), (usdRow.GetProperty("currencyCode").GetString(), usdRow.GetProperty("taxAmount").GetDecimal(),
            usdRow.GetProperty("taxAmountBase").GetDecimal(), usdRow.GetProperty("baseAmountBase").GetDecimal()));

        // Output VAT: income received with 14% VAT, and an exempt sale.
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Account", amount = 5_000m, accountId = tr.Bp.Account(OtherIncome), taxCodeId = Id(codes["VAT14"]) } },
        });
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Account", amount = 2_000m, accountId = tr.Bp.Account(OtherIncome), taxCodeId = Id(codes["EXEMPT"]) } },
        });

        // A sales invoice and its credit note posted the way P12 will: engine, then the register inside the document's own posting.
        var invoiceId = Guid.NewGuid();
        var creditId = Guid.NewGuid();
        await using (var scope = await tr.Gl.ScopeAsync())
        {
            var sp = scope.ServiceProvider;
            await PostSaleAsync(sp, tr, invoiceId, "INV-1", TaxDocumentKind.Invoice, 3_000m, codes);
            await PostSaleAsync(sp, tr, creditId, "CN-1", TaxDocumentKind.CreditNote, 1_000m, codes);
        }

        // The reversal: the cancellation records the mirror rows (dated as its reversal).
        await owner.PostJson($"/api/documents/tr.expense/{cancelled}/cancel", new { reason = "خطأ" }).OkJson();
        var cancelledRows = (await owner.GetAsync($"/api/tax/register/source?sourceType=tr.expense&sourceId={cancelled}").OkJson()).EnumerateArray().ToList();
        Assert.Single(cancelledRows);
        var reversal = await owner.PostJson("/api/lists/tax.entries/query", new { }).OkJson();
        Assert.Contains(reversal.GetProperty("items").EnumerateArray(), r => r.GetProperty("isReversal").GetBoolean() && r.GetProperty("taxAmountBase").GetDecimal() == -140m);

        var (from, to) = (TodayDate.AddDays(-5).ToString("yyyy-MM-dd"), TodayDate.AddDays(5).ToString("yyyy-MM-dd"));
        var report = await owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from={from}&to={to}").OkJson();
        var boxes = report.GetProperty("boxes").EnumerateArray().ToDictionary(b => b.GetProperty("key").GetString()!);
        // Sales: 5,000 + 3,000 − 1,000 at 14%; the exempt 2,000.
        Assert.Equal((7_000m, 980m), (boxes["sales.vat.14.goods"].GetProperty("amount").GetDecimal(), boxes["sales.vat.14.goods"].GetProperty("tax").GetDecimal()));
        Assert.Equal(2_000m, boxes["sales.exempt"].GetProperty("amount").GetDecimal());
        // Inputs: the dollar expense (5,000 EGP, 700 VAT); the cancelled one nets to zero.
        Assert.Equal((5_000m, 700m), (boxes["inputs.services.local"].GetProperty("amount").GetDecimal(), boxes["inputs.services.local"].GetProperty("tax").GetDecimal()));
        Assert.Equal((980m, 700m, 280m), (report.GetProperty("outputTax").GetDecimal(), report.GetProperty("inputTax").GetDecimal(), report.GetProperty("netTax").GetDecimal()));
        Assert.Equal(280m, boxes["summary.due"].GetProperty("tax").GetDecimal());
        Assert.True(report.GetProperty("isDraft").GetBoolean());

        // The exit criterion: the register reconciles with every tax account of the period.
        var reconciliation = report.GetProperty("reconciliation").EnumerateArray().ToDictionary(r => r.GetProperty("accountCode").GetString()!);
        Assert.True(report.GetProperty("isReconciled").GetBoolean(), report.GetProperty("reconciliation").ToString());
        Assert.Equal((700m, 700m), (reconciliation[InputVat].GetProperty("register").GetDecimal(), reconciliation[InputVat].GetProperty("ledger").GetDecimal()));
        Assert.Equal((-980m, -980m), (reconciliation[OutputVat].GetProperty("register").GetDecimal(), reconciliation[OutputVat].GetProperty("ledger").GetDecimal()));
        Assert.Contains("220303", reconciliation.Keys); // withholding payable, untouched
        Assert.Equal(700m, await tr.Gl.BalanceAsync(InputVat, to));

        // A manual journal on a tax account bypasses the register: the reconciliation shows it until it is cancelled.
        var manual = await tr.Gl.PostManualAsync(Today, (tr.Gl.Account(InputVat), 10m, 0m), (tr.Gl.Account(Capital), 0m, 10m));
        var drift = await owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from={from}&to={to}").OkJson();
        Assert.False(drift.GetProperty("isReconciled").GetBoolean());
        Assert.Equal(10m, drift.GetProperty("reconciliation").EnumerateArray().Single(r => r.GetProperty("accountCode").GetString() == InputVat).GetProperty("difference").GetDecimal());
        await owner.PostJson($"/api/documents/gl.journal/{manual}/cancel", new { reason = "خطأ" }).OkJson();
        Assert.True((await owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from={from}&to={to}").OkJson()).GetProperty("isReconciled").GetBoolean());

        foreach (var (format, type) in new[] { ("xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"), ("pdf", "application/pdf") })
        {
            var file = await owner.GetAsync($"/api/tax/reports/vat-return/export?companyId={tr.CompanyId}&from={from}&to={to}&format={format}");
            await file.EnsureOk();
            Assert.Equal(type, file.Content.Headers.ContentType?.MediaType);
        }

        // A branch-filtered return covers that branch only; a reversed register row cannot be reversed twice or changed in place.
        var branch = await owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from={from}&to={to}&branchId={tr.BranchId}").OkJson();
        Assert.True(branch.GetProperty("isReconciled").GetBoolean());
        await using (var scope = await tr.Gl.ScopeAsync())
        {
            var ledger = scope.ServiceProvider.GetRequiredService<ITaxLedger>();
            await ledger.ReverseAsync(new TaxReversalRequest { SourceType = "tr.expense", SourceId = cancelled, Date = TodayDate }).ExpectApiError(TaxErrorCodes.AlreadyReversed);
            var db = scope.ServiceProvider.GetRequiredService<TaxDbContext>();
            var entry = await db.Entries.FirstAsync(e => e.SourceId == invoiceId);
            entry.TaxAmount = 1;
            await db.SaveChangesAsync().ExpectApiError(TaxErrorCodes.RegisterImmutable);
        }

        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    /// <summary>A sale and its posting as P12 will make them: the engine, the tax lines from the register, the document's own lines, then the record.</summary>
    private static async Task PostSaleAsync(IServiceProvider sp, Tr tr, Guid id, string number, TaxDocumentKind kind, decimal amount, IReadOnlyDictionary<string, JsonElement> codes)
    {
        var engine = sp.GetRequiredService<ITaxEngine>();
        var ledger = sp.GetRequiredService<ITaxLedger>();
        var database = sp.GetRequiredService<TenantDatabase>();
        await database.InTransactionAsync(async () =>
        {
            var taxes = await engine.CalculateAsync(new TaxDocumentRequest
            {
                CompanyId = tr.CompanyId, BranchId = tr.BranchId, Date = TodayDate, Direction = TaxDirection.Output,
                Lines = [new TaxLineRequest { Quantity = 1, UnitPrice = amount }],
            });
            Assert.Equal("CompanyDefault", taxes.Lines[0].Resolution[0].Source.ToString());
            var prepared = await ledger.PrepareAsync(new TaxPostingRequest
            {
                CompanyId = tr.CompanyId, BranchId = tr.BranchId, Direction = TaxDirection.Output, Kind = kind, SourceType = "sales.invoice", SourceId = id, SourceNumber = number,
                Date = TodayDate, CurrencyCode = "EGP", ExchangeRate = 1m, Lines = TaxPostingLine.From(taxes),
            });
            var credit = kind == TaxDocumentKind.CreditNote;
            await sp.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
            {
                CompanyId = tr.CompanyId, Date = TodayDate, SourceType = "sales.invoice", SourceId = id, SourceNumber = number, CurrencyCode = "EGP", ExchangeRate = 1m,
                Lines =
                [
                    credit ? tr.Gl.Line(MainCash, 0, taxes.Total) : tr.Gl.Line(MainCash, taxes.Total, 0),
                    credit ? tr.Gl.Line(Sales, taxes.NetTotal, 0) : tr.Gl.Line(Sales, 0, taxes.NetTotal),
                    .. prepared.JournalLines,
                ],
            });
            await ledger.RecordAsync(prepared);
            await ledger.RecordAsync(prepared).ExpectApiError(TaxErrorCodes.AlreadyRecorded);
        });
    }

    [Fact]
    public async Task Withholding_is_reported_per_party_and_code_and_the_partners_with_a_profile_are_listed()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var codes = await CodesAsync(owner, "EG");
        var vendor = await tr.Bp.PartnerAsync("مقاول الدلتا", "Vendor");
        Assert.Empty((await owner.GetAsync("/api/tax/partners/profiles").OkJson()).EnumerateArray());
        await owner.PutJson($"/api/tax/partners/{vendor}/profile", new { purchaseWithholdingCodeId = Id(codes["WHT-W004"]), notes = "خدمات" }).OkJson();
        var profile = Assert.Single((await owner.GetAsync("/api/tax/partners/profiles").OkJson()).EnumerateArray());
        Assert.Equal((vendor, "WHT-W004", "Standard", "مقاول الدلتا"), (profile.GetProperty("partnerId").GetGuid(), profile.GetProperty("purchaseWithholdingCode").GetString(),
            profile.GetProperty("purchaseTreatment").GetString(), profile.GetProperty("partnerNameAr").GetString()));

        // Two bills of the vendor and a credit note that takes half of the first back, recorded the way P11 does.
        await using (var scope = await tr.Gl.ScopeAsync())
        {
            var sp = scope.ServiceProvider;
            var wht = (await sp.GetRequiredService<ITaxCodes>().FindByCodeAsync("EG", "WHT-W004"))!;
            foreach (var (number, kind, amount) in new[] { ("B-1", TaxDocumentKind.Invoice, 10_000m), ("B-2", TaxDocumentKind.Invoice, 2_000m), ("DN-1", TaxDocumentKind.CreditNote, 5_000m) })
            {
                var id = Guid.NewGuid();
                await sp.GetRequiredService<TenantDatabase>().InTransactionAsync(async () =>
                {
                    var prepared = await sp.GetRequiredService<ITaxLedger>().PrepareAsync(new TaxPostingRequest
                    {
                        CompanyId = tr.CompanyId, BranchId = tr.BranchId, Direction = TaxDirection.Input, Kind = kind, SourceType = "purchasing.bill", SourceId = id, SourceNumber = number,
                        Date = TodayDate, CurrencyCode = "EGP", ExchangeRate = 1m, PartnerId = vendor,
                        Lines = [new TaxPostingLine { Code = wht.Snapshot, Rate = 3m, BaseAmount = amount, TaxAmount = amount * 0.03m }],
                    });
                    var tax = amount * 0.03m;
                    await sp.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
                    {
                        CompanyId = tr.CompanyId, Date = TodayDate, SourceType = "purchasing.bill", SourceId = id, SourceNumber = number, CurrencyCode = "EGP", ExchangeRate = 1m,
                        Lines = [kind == TaxDocumentKind.CreditNote ? tr.Gl.Line(MainCash, 0, tax) : tr.Gl.Line(MainCash, tax, 0), .. prepared.JournalLines],
                    });
                    await sp.GetRequiredService<ITaxLedger>().RecordAsync(prepared);
                });
            }
        }

        var (from, to) = (TodayDate.AddDays(-5).ToString("yyyy-MM-dd"), TodayDate.AddDays(5).ToString("yyyy-MM-dd"));
        var url = $"/api/tax/reports/withholding?companyId={tr.CompanyId}&from={from}&to={to}";
        var report = await owner.GetAsync(url).OkJson();
        var row = Assert.Single(report.GetProperty("rows").EnumerateArray());
        Assert.Equal(("Input", "WHT-W004", 7_000m, 210m, 3), (row.GetProperty("direction").GetString(), row.GetProperty("code").GetString(), row.GetProperty("baseAmount").GetDecimal(),
            row.GetProperty("taxAmount").GetDecimal(), row.GetProperty("count").GetInt32()));
        Assert.Equal("مقاول الدلتا", row.GetProperty("partyName").GetString());
        Assert.Equal((210m, 0m), (report.GetProperty("deducted").GetDecimal(), report.GetProperty("suffered").GetDecimal()));
        Assert.Empty((await owner.GetAsync(url + "&direction=Output").OkJson()).GetProperty("rows").EnumerateArray());
        Assert.Single((await owner.GetAsync(url + $"&branchId={tr.BranchId}").OkJson()).GetProperty("rows").EnumerateArray());
        await owner.GetAsync($"/api/tax/reports/withholding?companyId={tr.CompanyId}&from={to}&to={from}").ExpectError(400, "VALIDATION_FAILED");
        foreach (var format in new[] { "xlsx", "pdf" })
        {
            await (await owner.GetAsync(url.Replace("withholding?", "withholding/export?") + $"&format={format}&lang=en")).EnsureOk();
        }

        // A sales rep sees neither; another tenant finds nothing of this one.
        var repRole = (await owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Single(r => r.TryGetProperty("key", out var k) && k.GetString() == "sales-rep").GetProperty("id").GetGuid();
        using var rep = await InviteAsync(tr.Bp.Tenant, repRole);
        await rep.GetAsync(url).ExpectError(403, "PERMISSION_DENIED");
        await rep.GetAsync("/api/tax/partners/profiles").ExpectError(403, "PERMISSION_DENIED");
        var other = await Tr.SetupAsync(Factory);
        await other.Owner.GetAsync(url).ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        Assert.Empty((await other.Owner.GetAsync("/api/tax/partners/profiles").OkJson()).EnumerateArray());
    }

    [Fact]
    public async Task The_register_refuses_rows_that_do_not_match_the_documents_entry()
    {
        var tr = await Tr.SetupAsync(Factory);
        var codes = await CodesAsync(tr.Owner, "EG");
        await using var scope = await tr.Gl.ScopeAsync();
        var sp = scope.ServiceProvider;
        var ledger = sp.GetRequiredService<ITaxLedger>();
        var vat = (await sp.GetRequiredService<ITaxCodes>().FindByCodeAsync("EG", "VAT14"))!;
        var id = Guid.NewGuid();
        var prepared = await ledger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = tr.CompanyId, BranchId = tr.BranchId, Direction = TaxDirection.Output, SourceType = "sales.invoice", SourceId = id, Date = new DateOnly(2026, 11, 10),
            CurrencyCode = "EGP", ExchangeRate = 1m, Lines = [new TaxPostingLine { Code = vat.Snapshot, Rate = 14m, BaseAmount = 1_000m, TaxAmount = 140m }],
        });
        var taxLine = Assert.Single(prepared.JournalLines);
        Assert.Equal((0m, 140m, tr.Gl.Account(OutputVat)), (taxLine.Debit, taxLine.Credit, taxLine.AccountId));

        // The entry posted without its tax line: recording the rows fails.
        await sp.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
        {
            CompanyId = tr.CompanyId, Date = new DateOnly(2026, 11, 10), SourceType = "sales.invoice", SourceId = id, CurrencyCode = "EGP", ExchangeRate = 1m,
            Lines = [tr.Gl.Line(MainCash, 1_000m, 0), tr.Gl.Line(Sales, 0, 1_000m)],
        });
        await ledger.RecordAsync(prepared).ExpectApiError(TaxErrorCodes.LedgerMismatch);

        // A zero-rated code cannot carry an amount, and a code of another country cannot be recorded.
        await ledger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = tr.CompanyId, BranchId = tr.BranchId, Direction = TaxDirection.Output, SourceType = "sales.invoice", SourceId = Guid.NewGuid(), Date = new DateOnly(2026, 11, 10),
            CurrencyCode = "EGP", ExchangeRate = 1m,
            Lines = [new TaxPostingLine { Code = (await sp.GetRequiredService<ITaxCodes>().FindByCodeAsync("EG", "EXEMPT"))!.Snapshot, Rate = 0, BaseAmount = 10, TaxAmount = 1 }],
        }).ExpectApiError(TaxErrorCodes.AmountMismatch);
        Assert.Empty(await ledger.ForSourceAsync("sales.invoice", id));
        Assert.NotEmpty(codes);
    }

    [Fact]
    public async Task A_partner_override_and_withholding_change_the_resolved_taxes_and_the_path_explains_each_line()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var codes = await CodesAsync(owner, "EG");
        var categories = await CategoriesAsync(owner);
        var standard = Id(categories["STANDARD"]);
        var exporter = await tr.Bp.PartnerAsync("عميل تصدير", "Customer");
        var special = await tr.Bp.PartnerAsync("عميل خاص", "Customer");
        var contractor = await tr.Bp.PartnerAsync("مورد خدمات", "Vendor");
        await owner.PutJson($"/api/tax/partners/{exporter}/profile", new { salesTreatment = "Export" }).OkJson();
        await owner.PutJson($"/api/tax/partners/{special}/profile", new { salesTaxCodeId = Id(codes["VAT5"]) }).OkJson();
        await owner.PutJson($"/api/tax/partners/{contractor}/profile", new { purchaseWithholdingCodeId = Id(codes["WHT-W004"]) }).OkJson();
        await owner.PutJson($"/api/tax/partners/{contractor}/profile", new { purchaseWithholdingCodeId = Id(codes["VAT14"]) }).ExpectError(400, "VALIDATION_FAILED");
        Assert.Equal("Export", (await owner.GetAsync($"/api/tax/partners/{exporter}/profile").OkJson()).GetProperty("salesTreatment").GetString());

        // No override: the item's category.
        var plain = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard });
        Assert.Equal(140m, plain.GetProperty("taxTotal").GetDecimal());
        var plainPath = plain.GetProperty("lines")[0].GetProperty("resolution").EnumerateArray().ToList();
        Assert.Equal("ItemCategory", Assert.Single(plainPath).GetProperty("source").GetString());

        // An export customer: zero-rated, with the path category → partner.
        var export = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard }, exporter);
        Assert.Equal(0m, export.GetProperty("taxTotal").GetDecimal());
        var path = export.GetProperty("lines")[0].GetProperty("resolution").EnumerateArray().ToList();
        Assert.Equal(["ItemCategory", "PartnerOverride"], path.Select(p => p.GetProperty("source").GetString()));
        Assert.Equal("Export", path[1].GetProperty("treatment").GetString());
        Assert.Equal("ZERO-EXPORT", path[1].GetProperty("codes")[0].GetString());
        Assert.Equal("Z", Assert.Single(export.GetProperty("categories").EnumerateArray()).GetProperty("category").GetString());

        // A specific code for a customer.
        var five = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard }, special);
        Assert.Equal(50m, five.GetProperty("taxTotal").GetDecimal());

        // The vendor's withholding: 3% on services, apart from the total; it lowers only what is paid.
        var wht = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Input", new { unitPrice = 10_000m }, contractor);
        Assert.Equal((1_400m, 300m, 11_400m, 11_100m), (wht.GetProperty("taxTotal").GetDecimal(), wht.GetProperty("withholdingTotal").GetDecimal(),
            wht.GetProperty("total").GetDecimal(), wht.GetProperty("payable").GetDecimal()));
        Assert.Equal(["CompanyDefault", "Withholding"], wht.GetProperty("lines")[0].GetProperty("resolution").EnumerateArray().Select(p => p.GetProperty("source").GetString()));
        Assert.Equal("withholdingTaxPayable", wht.GetProperty("taxes").EnumerateArray().Single(t => t.GetProperty("code").GetProperty("kind").GetString() == "Withholding")
            .GetProperty("postingPurpose").GetString());
        var noWht = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Input", new { unitPrice = 10_000m, noWithholding = true }, contractor);
        Assert.Equal(0m, noWht.GetProperty("withholdingTotal").GetDecimal());

        // A manual line code over the category's: allowed with the override permission (the owner), refused without it (a sales rep).
        var manual = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard, taxCodeIds = new[] { Id(codes["VAT5"]) } });
        Assert.Equal(50m, manual.GetProperty("taxTotal").GetDecimal());
        Assert.Equal("LineOverride", manual.GetProperty("lines")[0].GetProperty("resolution")[1].GetProperty("source").GetString());
        var roles = await owner.GetAsync("/api/roles").OkJson();
        var repRole = roles.EnumerateArray().Single(r => r.TryGetProperty("key", out var k) && k.GetString() == "sales-rep").GetProperty("id").GetGuid();
        var rep = await InviteAsync(tr.Bp.Tenant, repRole);
        await rep.PostJson("/api/tax/calculate", Doc(tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard, taxCodeIds = new[] { Id(codes["VAT5"]) } }))
            .ExpectError(403, "PERMISSION_DENIED");
        Assert.Equal(140m, (await rep.PostJson("/api/tax/calculate", Doc(tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 1_000m, taxCategoryId = standard })).OkJson())
            .GetProperty("taxTotal").GetDecimal());
        await rep.GetAsync("/api/tax/reports/vat-return?companyId=" + tr.CompanyId + "&from=2026-11-01&to=2026-11-30").ExpectError(403, "PERMISSION_DENIED");

        // The table-tax category: T2 inside the VAT base, per the ETA rules.
        var table = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Output", new { unitPrice = 100m, taxCategoryId = Id(categories["TABLE-8"]) });
        Assert.Equal((23.12m, 123.12m), (table.GetProperty("taxTotal").GetDecimal(), table.GetProperty("payable").GetDecimal()));
        Assert.Equal(["T1", "T2"], table.GetProperty("authorityTotals").EnumerateArray().Select(t => t.GetProperty("taxType").GetString()));
    }

    [Fact]
    public async Task A_rate_change_mid_period_applies_by_document_date_and_posted_history_cannot_be_rewritten()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        await tr.FundBoxAsync(50_000m, "2026-11-01");
        var categories = await ExpenseCategoriesAsync(tr);
        var code = await owner.PostJson("/api/tax/codes", new
        {
            country = "EG", code = "VATX", nameAr = "ضريبة تجريبية", nameEn = "Test VAT", kind = "Vat", rate = 10m, validFrom = "2026-01-01", authorityTaxType = "T1",
            authoritySubtype = "V010",
        }).OkJson();
        var codeId = Id(code);
        Assert.Equal(100, code.GetProperty("calculationOrder").GetInt32());
        Assert.Equal("inputVat", code.GetProperty("inputPurpose").GetString());
        await owner.PostJson("/api/tax/codes", new { country = "EG", code = "VATX", nameAr = "مكرر", kind = "Vat", rate = 1m, validFrom = "2026-01-01" }).ExpectError(409, "DUPLICATE_CODE");

        async Task<Guid> ExpenseAsync(string date) => await tr.PostVoucherAsync("expenses", new
        {
            documentDate = date, treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Expense", amount = 1_000m, expenseCategoryId = categories["RENT"], taxCodeId = codeId } },
        });

        var early = await ExpenseAsync("2026-11-10");
        Assert.Equal(100m, (await owner.GetAsync($"/api/treasury/expenses/{early}").OkJson()).GetProperty("lines")[0].GetProperty("taxAmount").GetDecimal());

        // 12% from the 15th: the open period closes on the 14th.
        var changed = await owner.PostJson($"/api/tax/codes/{codeId}/rates", new { validFrom = "2026-11-15", rate = 12m }).OkJson();
        var periods = changed.GetProperty("rates").EnumerateArray().ToList();
        Assert.Equal(("2026-11-14", 12m), (periods[0].GetProperty("validTo").GetString(), periods[1].GetProperty("rate").GetDecimal()));
        var late = await ExpenseAsync("2026-11-20");
        Assert.Equal(120m, (await owner.GetAsync($"/api/treasury/expenses/{late}").OkJson()).GetProperty("lines")[0].GetProperty("taxAmount").GetDecimal());
        Assert.Equal(100m, (await CalculateAsync(owner, tr.CompanyId, "2026-11-14", "Input", new { unitPrice = 1_000m, taxCodeIds = new[] { codeId } })).GetProperty("taxTotal").GetDecimal());

        // Posted documents fix their rates: a new rate starts after the last of them, the used periods never change, the calculation fields neither.
        await owner.PostJson($"/api/tax/codes/{codeId}/rates", new { validFrom = "2026-11-18", rate = 13m }).ExpectError(409, TaxErrorCodes.RatePastDated);
        await owner.PutJson($"/api/tax/codes/{codeId}/rates/{periods[0].GetProperty("id").GetGuid()}", new { validFrom = "2026-01-01", validTo = "2026-11-14", rate = 11m })
            .ExpectError(409, TaxErrorCodes.RateInUse);
        await owner.DeleteAsync($"/api/tax/codes/{codeId}/rates/{periods[1].GetProperty("id").GetGuid()}").ExpectError(409, TaxErrorCodes.RateInUse);
        await owner.PutJson($"/api/tax/codes/{codeId}", new { country = "EG", code = "VATX", nameAr = "ضريبة", kind = "Exempt" }).ExpectError(409, TaxErrorCodes.CodeInUse);
        var renamed = await owner.PutJson($"/api/tax/codes/{codeId}", new { country = "EG", code = "VATX", nameAr = "ضريبة تجريبية معدلة", nameEn = "Test VAT renamed", kind = "Vat",
            authorityTaxType = "T1", authoritySubtype = "V010" }).OkJson();
        Assert.True(renamed.GetProperty("inUse").GetBoolean());
        var future = await owner.PostJson($"/api/tax/codes/{codeId}/rates", new { validFrom = "2027-01-01", rate = 13m }).OkJson();
        var futureRate = future.GetProperty("rates").EnumerateArray().Last();
        // A future period nobody used yet can still change.
        await owner.PutJson($"/api/tax/codes/{codeId}/rates/{futureRate.GetProperty("id").GetGuid()}", new { validFrom = "2027-02-01", rate = 13.5m }).OkJson();

        // The VAT return shows the code at both rates.
        var report = await owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson();
        var rows = report.GetProperty("codes").EnumerateArray().Where(c => c.GetProperty("code").GetString() == "VATX").ToList();
        Assert.Equal([(10m, 100m), (12m, 120m)], rows.Select(r => (r.GetProperty("rate").GetDecimal(), r.GetProperty("taxAmount").GetDecimal())).OrderBy(r => r.Item1));
        Assert.True(report.GetProperty("isReconciled").GetBoolean());
    }

    [Fact]
    public async Task A_tax_code_in_use_cannot_be_deleted_and_unused_masters_go_to_the_recycle_bin()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var codes = await CodesAsync(owner, "EG");
        var categories = await CategoriesAsync(owner);

        // Used by a category and the settings; used by a draft expense; unused.
        await owner.DeleteAsync($"/api/tax/codes/{Id(codes["VAT14"])}").ExpectError(409, TaxErrorCodes.CodeInUse);
        var draftCode = Id(await owner.PostJson("/api/tax/codes", new { country = "EG", code = "DRAFT-VAT", nameAr = "مسودة", kind = "Vat", rate = 14m, validFrom = "2026-01-01" }).OkJson());
        var expenseCategories = await ExpenseCategoriesAsync(tr);
        await owner.PostJson("/api/treasury/expenses", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Expense", amount = 100m, expenseCategoryId = expenseCategories["RENT"], taxCodeId = draftCode } },
        }).OkJson();
        await owner.DeleteAsync($"/api/tax/codes/{draftCode}").ExpectError(409, TaxErrorCodes.CodeInUse);

        var unused = Id(await owner.PostJson("/api/tax/codes", new { country = "EG", code = "SPARE", nameAr = "احتياطي", kind = "Other", rate = 1m, validFrom = "2026-01-01" }).OkJson());
        var deleted = await owner.DeleteAsync($"/api/tax/codes/{unused}");
        Assert.Equal(204, (int)deleted.StatusCode);
        await owner.GetAsync($"/api/tax/codes/{unused}").ExpectError(404, TaxErrorCodes.CodeNotFound);
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == unused);
        await owner.PostJson($"/api/recycle-bin/tax.code/{unused}/restore").OkJsonOrEmpty();
        Assert.Equal("SPARE", (await owner.GetAsync($"/api/tax/codes/{unused}").OkJson()).GetProperty("code").GetString());

        // Categories: the default one stays; a new one goes. A category cannot apply two VAT treatments or a withholding code.
        await owner.DeleteAsync($"/api/tax/categories/{Id(categories["STANDARD"])}").ExpectError(409, TaxErrorCodes.CategoryInUse);
        await owner.PostJson("/api/tax/categories", new { code = "TWO", nameAr = "اثنين", codes = new[] { new { taxCodeId = Id(codes["VAT14"]) }, new { taxCodeId = Id(codes["VAT5"]) } } })
            .ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson("/api/tax/categories", new { code = "WHT", nameAr = "خصم", codes = new[] { new { taxCodeId = Id(codes["WHT-W001"]) } } }).ExpectError(400, "VALIDATION_FAILED");
        var services = await owner.PostJson("/api/tax/categories", new
        {
            code = "SERVICES", nameAr = "خدمات", codes = new object[] { new { taxCodeId = Id(codes["VAT14"]), direction = "Output" }, new { taxCodeId = Id(codes["EXEMPT"]), direction = "Input" } },
        }).OkJson();
        Assert.Equal(2, services.GetProperty("codes").GetArrayLength());
        var input = await CalculateAsync(owner, tr.CompanyId, "2026-11-10", "Input", new { unitPrice = 100m, taxCategoryId = Id(services) });
        Assert.Equal(0m, input.GetProperty("taxTotal").GetDecimal());
        Assert.Equal(204, (int)(await owner.DeleteAsync($"/api/tax/categories/{Id(services)}")).StatusCode);
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == Id(services));
        await owner.PostJson("/api/tax/calculate", Doc(tr.CompanyId, "2026-11-10", "Input", new { unitPrice = 100m, taxCategoryId = Id(services) }))
            .ExpectError(400, TaxErrorCodes.CategoryNotFound);
        Assert.Equal(5, (await owner.PostJson("/api/lists/tax.categories/query", new { }).OkJson()).GetProperty("total").GetInt32());

        // Codes from a CSV file, each with its first rate.
        var csv = "country,code,nameAr,nameEn,kind,rate,validFrom,authorityTaxType,authoritySubtype\n"
                  + "EG,STAMP,ضريبة دمغة,Stamp duty,Other,0.4,2026-01-01,T5,ST01\n"
                  + "EG,VAT14,مكرر,Duplicate,Vat,14,2026-01-01,T1,V009\n";
        var job = await UploadAsync(owner, "tax.codes", csv);
        var validation = await owner.PostJson($"/api/imports/jobs/{job}/validate").OkJson();
        Assert.Contains(validation.GetProperty("errors").EnumerateArray(), e => e.GetProperty("code").GetString() == "DUPLICATE_CODE");
        var good = await UploadAsync(owner, "tax.codes", "country,code,nameAr,nameEn,kind,rate,validFrom\nEG,STAMP,ضريبة دمغة,Stamp duty,Other,0.4,2026-01-01\n");
        Assert.Equal(1, (await owner.PostJson($"/api/imports/jobs/{good}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        Assert.Equal(0.4m, (await CodesAsync(owner, "EG"))["STAMP"].GetProperty("rates")[0].GetProperty("rate").GetDecimal());

        // Unit codes are editable per country.
        var unit = await owner.PostJson("/api/tax/unit-codes", new { country = "EG", unitCode = "drum", authorityCode = "DR", nameAr = "برميل" }).OkJson();
        Assert.Equal("DRUM", unit.GetProperty("unitCode").GetString());
        await owner.PostJson("/api/tax/unit-codes", new { country = "EG", unitCode = "DRUM", authorityCode = "DR", nameAr = "برميل" }).ExpectError(409, "DUPLICATE_CODE");
        Assert.Equal(204, (int)(await owner.DeleteAsync($"/api/tax/unit-codes/{Id(unit)}")).StatusCode);
    }

    [Fact]
    public async Task The_tax_invoice_prints_for_egypt_and_saudi_arabia_with_the_qr_code_and_readiness_lists_what_is_missing()
    {
        var sa = await Tr.SetupAsync(Factory, "SA");
        var owner = sa.Owner;
        var codes = await CodesAsync(owner, "SA");
        var vat = Id(codes["VAT15"]);
        var buyer = Id(await owner.PostJson("/api/partners", new
        {
            nameAr = "شركة المشتري", nameEn = "Buyer Co", type = "Business", country = "SA", taxNumber = "310122393500003", roles = new[] { new { role = "Customer" } },
            addresses = new[] { new { kind = "Billing", street = "طريق الملك فهد", buildingNumber = "2322", district = "العليا", city = "الرياض", postalCode = "12214", country = "SA", isDefault = true } },
        }).OkJson());

        var readinessBody = new
        {
            companyId = sa.CompanyId, branchId = sa.BranchId, kind = "Invoice", partnerId = buyer, totalBase = 230m,
            lines = new[] { new { description = "خدمة استشارية", quantity = 2m, unitPrice = 100m, taxCodeIds = new[] { vat }, unitCode = "PCS" } },
        };
        var missing = await owner.PostJson("/api/tax/einvoice/readiness", readinessBody).OkJson();
        Assert.False(missing.GetProperty("ready").GetBoolean());
        Assert.Equal(("ZATCA", "standard"), (missing.GetProperty("authority").GetString(), missing.GetProperty("invoiceType").GetString()));
        Assert.Contains(missing.GetProperty("missing").EnumerateArray(), m => m.GetProperty("field").GetString() == "branch.taxRegistrationNumber");

        // The seller's registration and national address on the branch (P8 adds building number, district and the authority's branch code).
        await UpdateBranchAsync(owner, sa.BranchId, new { taxRegistrationNumber = "300000000000003", address = "شارع العليا", city = "الرياض", region = "الرياض", postalCode = "12211",
            buildingNumber = "1234", district = "العليا" });
        var ready = await owner.PostJson("/api/tax/einvoice/readiness", readinessBody).OkJson();
        Assert.True(ready.GetProperty("ready").GetBoolean(), ready.GetProperty("missing").ToString());
        var branch = (await owner.GetAsync($"/api/branches/{sa.BranchId}").OkJson());
        Assert.Equal(("1234", "العليا"), (branch.GetProperty("buildingNumber").GetString(), branch.GetProperty("district").GetString()));

        // The print model: seller and buyer VAT numbers, a column per tax, the category breakdown and the Phase 1 QR code.
        await using (var scope = await sa.Gl.ScopeAsync())
        {
            var sp = scope.ServiceProvider;
            var taxes = await sp.GetRequiredService<ITaxEngine>().CalculateAsync(new TaxDocumentRequest
            {
                CompanyId = sa.CompanyId, BranchId = sa.BranchId, Date = new DateOnly(2026, 11, 10), Direction = TaxDirection.Output, PricesIncludeTax = true,
                Lines = [new TaxLineRequest { Quantity = 1, UnitPrice = 1_000m, TaxCodeIds = [vat] }, new TaxLineRequest { Quantity = 2, UnitPrice = 50m, TaxCodeIds = [Id(codes["ZERO-MED"])] }],
            });
            Assert.Equal((-0.01m, 1_100m), (taxes.RoundingAdjustment, taxes.Payable));
            var model = await sp.GetRequiredService<ITaxInvoicePrint>().BuildAsync(new TaxInvoicePrintRequest
            {
                CompanyId = sa.CompanyId, BranchId = sa.BranchId, Number = "INV-0001", Date = new DateOnly(2026, 11, 10), PartnerId = buyer,
                IssuedAt = new DateTimeOffset(2026, 11, 10, 9, 30, 0, TimeSpan.FromHours(3)),
                Lines = [new TaxInvoicePrintLine("جهاز", "SKU-1", "PCS"), new TaxInvoicePrintLine("دواء", "SKU-2", "BOX")], Taxes = taxes,
            });
            Assert.Equal(("فاتورة ضريبية", "Tax Invoice"), (model.TitleAr, model.TitleEn));
            Assert.Equal("300000000000003", model.Header.Single(h => h.Key == "seller.taxNumber").Value);
            Assert.Equal("310122393500003", model.Header.Single(h => h.Key == "buyer.taxNumber").Value);
            Assert.Contains(model.Columns, c => c.Key.StartsWith("tax:VAT15", StringComparison.Ordinal));
            Assert.Equal(["S", "Z"], model.Tables!.Single().Rows.Select(r => r["category"]).Order());
            Assert.Equal(new byte[] { 0x89, 0x50, 0x4E, 0x47 }, model.QrCode![..4]);
            var pdf = await sp.GetRequiredService<Makhazin.Modules.Workspace.Contracts.IPrintRenderer>().RenderAsync(ITaxInvoicePrint.PrintableKey, model);
            Assert.Equal("%PDF", System.Text.Encoding.ASCII.GetString(pdf.Content, 0, 4));

            // The QR payload is the Phase 1 TLV of the seller, VAT number, UTC time, total with VAT and VAT.
            var payload = ZatcaQr.Build("شركة الاختبار", "300000000000003", new DateTimeOffset(2026, 11, 10, 9, 30, 0, TimeSpan.FromHours(3)), taxes.AuthorityTotal, taxes.TaxTotal);
            var tags = ZatcaQr.Decode(payload);
            Assert.Equal(("2026-11-10T06:30:00Z", "1100.01", "130.44"), (tags[3], tags[4], tags[5]));
        }

        // The preview endpoint renders the template for a synthetic simplified invoice.
        var preview = await owner.PostJson("/api/tax/print/preview", new
        {
            companyId = sa.CompanyId, branchId = sa.BranchId, date = "2026-11-10", kind = "SimplifiedInvoice", pricesIncludeTax = true,
            lines = new[] { new { description = "قهوة", quantity = 2m, unitPrice = 11.5m, taxCodeIds = new[] { vat } } },
        });
        await preview.EnsureOk();
        Assert.Equal("application/pdf", preview.Content.Headers.ContentType?.MediaType);

        // Egypt: the ETA tax invoice with its tax types, after the readiness check lists the ETA fields.
        var eg = await Tr.SetupAsync(Factory);
        var egCodes = await CodesAsync(eg.Owner, "EG");
        var egReadiness = await eg.Owner.PostJson("/api/tax/einvoice/readiness", new
        {
            companyId = eg.CompanyId, branchId = eg.BranchId, kind = "Invoice", totalBase = 1_000m,
            lines = new[] { new { description = "صنف", quantity = 1m, unitPrice = 1_000m, taxCodeIds = new[] { Id(egCodes["VAT14"]) }, itemCodeType = "EGS", itemCode = "EG-123-1", unitCode = "PCS" } },
        }).OkJson();
        var egFields = egReadiness.GetProperty("missing").EnumerateArray().Select(m => m.GetProperty("field").GetString()).ToHashSet();
        Assert.Superset(new HashSet<string?> { "branch.taxRegistrationNumber", "branch.activityCode", "branch.taxBranchCode", "buyer", "lines[0].itemCode" }, egFields);
        await UpdateBranchAsync(eg.Owner, eg.BranchId, new { taxRegistrationNumber = "123456789", activityCode = "4690", taxBranchCode = "0" });
        var egPreview = await eg.Owner.PostJson("/api/tax/print/preview", new
        {
            companyId = eg.CompanyId, branchId = eg.BranchId, date = "2026-11-10",
            lines = new object[]
            {
                new { description = "سجائر", quantity = 10m, unitPrice = 50m, taxCategoryId = Id((await CategoriesAsync(eg.Owner))["TABLE-8"]), itemCode = "EG-123456789-1", unitCode = "PCS" },
                new { description = "خدمة", quantity = 1m, unitPrice = 500m },
            },
        });
        await egPreview.EnsureOk();
        Assert.Equal("application/pdf", egPreview.Content.Headers.ContentType?.MediaType);
    }

    [Fact]
    public async Task Turning_tax_off_hides_its_api_but_the_engine_and_the_register_keep_working()
    {
        var tr = await Tr.SetupAsync(Factory);
        var codes = await CodesAsync(tr.Owner, "EG");
        var categories = await ExpenseCategoriesAsync(tr);
        await tr.FundBoxAsync(5_000m, "2026-11-01");
        using var admin = await PlatformAdminAsync();
        var planKey = $"no-tax-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "بدون ضرائب", nameEn = "No tax", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100,
            trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules = new[] { "accounting", "partners", "treasury" },
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{tr.Bp.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() })
            .OkJsonOrEmpty();

        await tr.Owner.GetAsync("/api/tax/codes").ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.GetAsync($"/api/tax/settings?companyId={tr.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.GetAsync($"/api/tax/reports/vat-return?companyId={tr.CompanyId}&from=2026-11-01&to=2026-11-30").ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.PostJson("/api/lists/tax.entries/query", new { }).ExpectError(403, "MODULE_DISABLED");
        Assert.DoesNotContain((await tr.Owner.GetAsync("/api/imports").OkJson()).EnumerateArray(), d => d.GetProperty("key").GetString() == "tax.codes");

        // Every taxed document still gets its taxes and its register rows: the engine and the register follow no plan.
        var expense = await tr.PostVoucherAsync("expenses", new
        {
            documentDate = "2026-11-05", treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Expense", amount = 1_000m, expenseCategoryId = categories["RENT"], taxCodeId = Id(codes["VAT14"]) } },
        });
        await tr.AssertBalancesAsync("2026-11-30", (InputVat, 140m));
        Assert.Equal(140m, (await CalculateAsync(tr.Owner, tr.CompanyId, "2026-11-05", "Input", new { unitPrice = 1_000m })).GetProperty("taxTotal").GetDecimal());
        await using var scope = await tr.Gl.ScopeAsync();
        Assert.Single(await scope.ServiceProvider.GetRequiredService<ITaxLedger>().ForSourceAsync("tr.expense", expense));
    }

    [Fact]
    public async Task Every_tax_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Tr.SetupAsync(Factory);
        var b = await Tr.SetupAsync(Factory);
        var ownerB = b.Owner;
        var codesA = await CodesAsync(a.Owner, "EG");
        await a.FundBoxAsync(5_000m, "2026-11-01");
        var code = Id(await a.Owner.PostJson("/api/tax/codes", new { country = "EG", code = "ONLY-A", nameAr = "ضريبة أ فقط", kind = "Vat", rate = 7m, validFrom = "2026-01-01" }).OkJson());
        var rate = (await a.Owner.GetAsync($"/api/tax/codes/{code}").OkJson()).GetProperty("rates")[0].GetProperty("id").GetGuid();
        var category = Id(await a.Owner.PostJson("/api/tax/categories", new { code = "ONLY-A", nameAr = "فئة أ", codes = new[] { new { taxCodeId = code } } }).OkJson());
        var partner = await a.Bp.PartnerAsync("عميل أ", "Customer");
        await a.Owner.PutJson($"/api/tax/partners/{partner}/profile", new { salesTreatment = "Exempt" }).OkJson();
        var unit = Id(await a.Owner.PostJson("/api/tax/unit-codes", new { country = "EG", unitCode = "ONLYA", authorityCode = "XX", nameAr = "وحدة" }).OkJson());
        var expense = await a.PostVoucherAsync("expenses", new
        {
            documentDate = "2026-11-05", treasuryAccountId = a.CashBox,
            lines = new[] { new { kind = "Expense", amount = 1_000m, expenseCategoryId = (await ExpenseCategoriesAsync(a))["RENT"], taxCodeId = code } },
        });

        var codeBody = new { country = "EG", code = "X", nameAr = "x", kind = "Vat" };
        await ownerB.GetAsync($"/api/tax/codes/{code}").ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.PutJson($"/api/tax/codes/{code}", codeBody).ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.DeleteAsync($"/api/tax/codes/{code}").ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.PostJson($"/api/tax/codes/{code}/rates", new { validFrom = "2030-01-01", rate = 1m }).ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.PutJson($"/api/tax/codes/{code}/rates/{rate}", new { validFrom = "2030-01-01", rate = 1m }).ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.DeleteAsync($"/api/tax/codes/{code}/rates/{rate}").ExpectError(404, TaxErrorCodes.CodeNotFound);
        await ownerB.GetAsync($"/api/tax/categories/{category}").ExpectError(404, TaxErrorCodes.CategoryNotFound);
        await ownerB.PutJson($"/api/tax/categories/{category}", new { code = "X", nameAr = "x", codes = Array.Empty<object>() }).ExpectError(404, TaxErrorCodes.CategoryNotFound);
        await ownerB.DeleteAsync($"/api/tax/categories/{category}").ExpectError(404, TaxErrorCodes.CategoryNotFound);
        await ownerB.GetAsync($"/api/tax/settings?companyId={a.CompanyId}").ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.PutJson($"/api/tax/settings?companyId={a.CompanyId}", new { eInvoicingAdapter = "manual" }).ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.GetAsync($"/api/tax/partners/{partner}/profile").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.PutJson($"/api/tax/partners/{partner}/profile", new { salesTreatment = "Export" }).ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.PutJson($"/api/tax/unit-codes/{unit}", new { country = "EG", unitCode = "X", authorityCode = "X", nameAr = "x" }).ExpectError(404, TaxErrorCodes.UnitCodeNotFound);
        await ownerB.DeleteAsync($"/api/tax/unit-codes/{unit}").ExpectError(404, TaxErrorCodes.UnitCodeNotFound);
        await ownerB.GetAsync($"/api/tax/reports/vat-return?companyId={a.CompanyId}&from=2026-11-01&to=2026-11-30").ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.GetAsync($"/api/tax/reports/vat-return/export?companyId={a.CompanyId}&from=2026-11-01&to=2026-11-30&format=xlsx")
            .ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.PostJson("/api/tax/calculate", Doc(a.CompanyId, "2026-11-05", "Output", new { unitPrice = 1m })).ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.PostJson("/api/tax/calculate", Doc(b.CompanyId, "2026-11-05", "Output", new { unitPrice = 1m, taxCodeIds = new[] { code } }))
            .ExpectError(400, TaxErrorCodes.CodeNotFound);
        await ownerB.GetAsync($"/api/tax/rules?companyId={a.CompanyId}").ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.GetAsync($"/api/tax/rates?companyId={a.CompanyId}&date=2026-11-05").ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        await ownerB.PostJson("/api/tax/einvoice/readiness", new { companyId = a.CompanyId, branchId = a.BranchId, lines = Array.Empty<object>() })
            .ExpectError(404, OrganizationErrorCodes.BranchNotFound);
        await ownerB.PostJson("/api/tax/print/preview", new { companyId = a.CompanyId, branchId = a.BranchId, date = "2026-11-05", lines = new[] { new { description = "x", quantity = 1m, unitPrice = 1m } } })
            .ExpectError(404, OrganizationErrorCodes.CompanyNotFound);
        Assert.Empty((await ownerB.GetAsync($"/api/tax/register/source?sourceType=tr.expense&sourceId={expense}").OkJson()).EnumerateArray());
        Assert.Empty((await ownerB.GetAsync($"/api/custom-fields/values/tax.code/{code}").OkJson()).EnumerateObject());
        await ownerB.PostJson($"/api/recycle-bin/tax.code/{code}/restore").ExpectError(404, "NOT_FOUND");

        // B's lists and search hold only B's rows; B's own register is empty.
        Assert.Equal(0, (await ownerB.PostJson("/api/lists/tax.entries/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.DoesNotContain((await ownerB.PostJson("/api/lists/tax.codes/query", new { }).OkJson()).GetProperty("items").EnumerateArray(),
            r => r.GetProperty("code").GetString() == "ONLY-A");
        Assert.Equal(5, (await ownerB.PostJson("/api/lists/tax.categories/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.DoesNotContain((await ownerB.GetAsync("/api/search?q=ONLY-A").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() is "tax.codes" or "tax.categories");
        Assert.DoesNotContain((await ownerB.GetAsync("/api/tax/unit-codes?country=EG").OkJson()).EnumerateArray(), u => u.GetProperty("unitCode").GetString() == "ONLYA");
        Assert.Empty((await ownerB.GetAsync($"/api/tax/reports/vat-return?companyId={b.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson()).GetProperty("codes").EnumerateArray());

        // A's data is untouched.
        Assert.Equal(70m, Assert.Single((await a.Owner.GetAsync($"/api/tax/register/source?sourceType=tr.expense&sourceId={expense}").OkJson()).EnumerateArray())
            .GetProperty("taxAmount").GetDecimal());
        Assert.Equal("Exempt", (await a.Owner.GetAsync($"/api/tax/partners/{partner}/profile").OkJson()).GetProperty("salesTreatment").GetString());
        Assert.NotEmpty(codesA);
    }

    // ---------------------------------------------------------------------------------------------

    private static Guid Id(JsonElement e) => e.GetProperty("id").GetGuid();

    private static async Task<Dictionary<string, JsonElement>> CodesAsync(HttpClient client, string country) =>
        (await client.GetAsync($"/api/tax/codes?country={country}").OkJson()).EnumerateArray().ToDictionary(c => c.GetProperty("code").GetString()!);

    private static async Task<Dictionary<string, JsonElement>> CategoriesAsync(HttpClient client) =>
        (await client.GetAsync("/api/tax/categories").OkJson()).EnumerateArray().ToDictionary(c => c.GetProperty("code").GetString()!);

    private static async Task<Dictionary<string, Guid>> ExpenseCategoriesAsync(Tr tr) =>
        (await tr.Owner.GetAsync($"/api/treasury/expense-categories?companyId={tr.CompanyId}").OkJson()).EnumerateArray()
        .ToDictionary(c => c.GetProperty("code").GetString()!, c => c.GetProperty("id").GetGuid());

    private static object Doc(Guid companyId, string date, string direction, object line, Guid? partnerId = null) =>
        new { companyId, date, direction, partnerId, lines = new[] { line } };

    private static Task<JsonElement> CalculateAsync(HttpClient client, Guid companyId, string date, string direction, object line, Guid? partnerId = null) =>
        client.PostJson("/api/tax/calculate", Doc(companyId, date, direction, line, partnerId)).OkJson();

    private static async Task UpdateBranchAsync(HttpClient client, Guid branchId, object changes)
    {
        var current = await client.GetAsync($"/api/branches/{branchId}").OkJson();
        var body = JsonSerializer.SerializeToNode(new
        {
            companyId = current.GetProperty("companyId").GetGuid(), code = current.GetProperty("code").GetString(), nameAr = current.GetProperty("nameAr").GetString(),
            nameEn = current.GetProperty("nameEn").GetString(), isActive = true, rowVersion = current.GetProperty("rowVersion").GetString(),
        }, TestApi.JsonOptions)!.AsObject();
        foreach (var (key, value) in JsonSerializer.SerializeToNode(changes, TestApi.JsonOptions)!.AsObject().ToList())
        {
            body[key] = value?.DeepClone();
        }

        await client.PutJson($"/api/branches/{branchId}", body).OkJson();
    }

    private static async Task<Guid> UploadAsync(HttpClient client, string key, string csv)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(System.Text.Encoding.UTF8.GetBytes(csv));
        file.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("text/csv");
        form.Add(file, "file", "codes.csv");
        return (await client.PostAsync($"/api/imports/{key}/upload", form).OkJson()).GetProperty("id").GetGuid();
    }

    private async Task<HttpClient> InviteAsync(TestTenant tenant, Guid roleId)
    {
        var email = $"tax-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds = new[] { roleId }, allBranches = true }).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "Rep" })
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
}
