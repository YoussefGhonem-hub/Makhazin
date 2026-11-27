using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P7: cash boxes, banks, vouchers, transfers, expenses, custody, cheques and bank reconciliation on real SQL Server. Customer
/// invoices and vendor bills are posted through the P6 subledger contract, as the P6 tests do (no sales or purchase documents yet).
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class TreasuryTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string MainCash = "120101";
    private const string MainBank = "120201";
    private const string CashInTransit = "120290";
    private const string Receivables = "120301";
    private const string NotesReceivable = "120302";
    private const string ChequesUnderCollection = "120303";
    private const string EmployeeCustody = "120501";
    private const string Payables = "220101";
    private const string NotesPayable = "220102";
    private const string CustomerAdvances = "220201";
    private const string Capital = "310101";
    private const string FxGain = "420101";
    private const string FxLoss = "540101";
    private const string BankCharges = "520208";

    // A cancellation is dated today (the lifecycle dates the reversal), so what follows it is dated today and checked at a far date.
    private static readonly string Today = DateOnly.FromDateTime(DateTime.UtcNow).ToString("yyyy-MM-dd");
    private const string Later = "2099-12-31";

    [Fact]
    public async Task A_cheque_goes_through_safe_deposit_collection_and_bounce_with_the_ledger_and_the_customer_balance_right_after_each_step()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var customer = await tr.Bp.PartnerAsync("عميل الشيكات", "Customer");
        var invoice = await tr.Bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 10_000m, "2026-10-01", number: "INV-CHQ");

        // A receipt by two post-dated cheques settles the invoice; the cheques sit in the safe on notes receivable.
        var receipt = await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-10-05", treasuryAccountId = tr.CashBox, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 10_000m, partnerId = customer, role = "Customer", allocations = new[] { new { entryId = invoice.Id, amount = 10_000m } } } },
            cheques = new object[]
            {
                new { number = "1001", dueDate = "2026-11-05", amount = 6_000m, bankName = "البنك الأهلي", drawer = "شركة النور" },
                new { number = "1002", dueDate = "2026-12-05", amount = 4_000m, bankName = "بنك مصر", drawer = "أحمد علي", endorsement = "مظهّر من شركة النور" },
            },
        });
        var detail = await owner.GetAsync($"/api/treasury/receipts/{receipt}").OkJson();
        Assert.Equal("Posted", detail.GetProperty("status").GetString());
        var cheques = detail.GetProperty("cheques").EnumerateArray().ToList();
        Assert.All(cheques, c => Assert.Equal("InSafe", c.GetProperty("status").GetString()));
        var first = cheques.Single(c => c.GetProperty("number").GetString() == "1001").GetProperty("chequeId").GetGuid();
        var second = cheques.Single(c => c.GetProperty("number").GetString() == "1002").GetProperty("chequeId").GetGuid();
        await tr.AssertBalancesAsync("2026-10-31", (NotesReceivable, 10_000m), (Receivables, 0m), (MainCash, 0m), (ChequesUnderCollection, 0m));
        Assert.Empty(await tr.Bp.OpenItemsAsync(customer));
        Assert.Equal(0m, await tr.CustomerBalanceAsync(customer));

        // Deposited for collection at the bank: from notes receivable to cheques under collection.
        var deposited = await owner.PostJson("/api/treasury/cheques/incoming/deposit", new { chequeIds = new[] { first, second }, bankAccountId = tr.Bank, date = "2026-11-06" })
            .OkJson();
        Assert.All(deposited.EnumerateArray(), c => Assert.Equal("Deposited", c.GetProperty("status").GetString()));
        await tr.AssertBalancesAsync("2026-11-06", (NotesReceivable, 0m), (ChequesUnderCollection, 10_000m), (MainBank, 0m));

        // The first one is collected: the money is in the bank.
        var collected = await owner.PostJson($"/api/treasury/cheques/incoming/{first}/collect", new { date = "2026-11-08" }).OkJson();
        Assert.Equal("Collected", collected.GetProperty("status").GetString());
        await tr.AssertBalancesAsync("2026-11-08", (ChequesUnderCollection, 4_000m), (MainBank, 6_000m), (Receivables, 0m));

        // The second one bounces: the customer owes it again, as a debit item of its own; the receipt and the invoice stay settled.
        var bounced = await owner.PostJson($"/api/treasury/cheques/incoming/{second}/bounce", new { date = "2026-11-09", reason = "رصيد غير كافٍ" }).OkJson();
        Assert.Equal("Bounced", bounced.GetProperty("status").GetString());
        Assert.Equal(3, bounced.GetProperty("events").GetArrayLength());
        Assert.Equal(2, bounced.GetProperty("ledgerEntries").GetArrayLength());
        await tr.AssertBalancesAsync("2026-11-09", (ChequesUnderCollection, 0m), (MainBank, 6_000m), (Receivables, 4_000m), (NotesReceivable, 0m));
        var reopened = Assert.Single(await tr.Bp.OpenItemsAsync(customer));
        Assert.Equal("DebitNote", reopened.GetProperty("kind").GetString());
        Assert.Equal("tr.chequeIn", reopened.GetProperty("sourceType").GetString());
        Assert.Equal(4_000m, reopened.GetProperty("remaining").GetDecimal());
        Assert.Equal(4_000m, await tr.CustomerBalanceAsync(customer));

        // The state machine refuses the other moves; a receipt whose cheques left the safe cannot be cancelled.
        await owner.PostJson($"/api/treasury/cheques/incoming/{second}/collect", new { date = "2026-11-10" }).ExpectError(409, "TR_INVALID_CHEQUE_TRANSITION");
        await owner.PostJson($"/api/treasury/cheques/incoming/{first}/bounce", new { date = "2026-11-10" }).ExpectError(409, "TR_INVALID_CHEQUE_TRANSITION");
        await owner.PostJson("/api/treasury/cheques/incoming/deposit", new { chequeIds = new[] { first }, bankAccountId = tr.Bank, date = "2026-11-10" })
            .ExpectError(409, "TR_INVALID_CHEQUE_TRANSITION");
        await owner.PostJson($"/api/documents/tr.receipt/{receipt}/cancel", new { reason = "خطأ" }).ExpectError(409, "TR_CHEQUE_IN_PROCESS");

        // Outgoing cheques: issued on notes payable from the bank's cheque book, then cleared or cancelled.
        var vendor = await tr.Bp.PartnerAsync("مورد الشيكات", "Vendor");
        var bill1 = await tr.Bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 5_000m, "2026-11-01", number: "BILL-1");
        var bill2 = await tr.Bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 3_000m, "2026-11-02", number: "BILL-2");
        var book = await owner.PostJson($"/api/treasury/accounts/{tr.Bank}/cheque-books", new { firstNumber = "000101", leaves = 25 }).OkJson();
        Assert.Equal("000101", book.GetProperty("nextNumber").GetString());
        var payment = await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-10", treasuryAccountId = tr.Bank, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 5_000m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = bill1.Id, amount = 5_000m } } } },
            cheques = new[] { new { dueDate = "2026-12-15", amount = 5_000m, payee = "مورد الشيكات" } },
        });
        var issued = Assert.Single((await owner.GetAsync($"/api/treasury/payments/{payment}").OkJson()).GetProperty("cheques").EnumerateArray());
        Assert.Equal("000101", issued.GetProperty("number").GetString());
        Assert.Equal("Issued", issued.GetProperty("status").GetString());
        var outgoing = issued.GetProperty("chequeId").GetGuid();
        // The post-dated cheque's liability stays on notes payable: the bank is untouched until it clears.
        await tr.AssertBalancesAsync("2026-11-30", (NotesPayable, -5_000m), (Payables, -3_000m), (MainBank, 6_000m));
        var pdf = await owner.GetAsync($"/api/treasury/cheques/outgoing/{outgoing}/print");
        await pdf.EnsureOk();
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);

        var cleared = await owner.PostJson($"/api/treasury/cheques/outgoing/{outgoing}/clear", new { date = "2026-12-16" }).OkJson();
        Assert.Equal("Cleared", cleared.GetProperty("status").GetString());
        await tr.AssertBalancesAsync("2026-12-31", (NotesPayable, 0m), (MainBank, 1_000m));
        await owner.PostJson($"/api/treasury/cheques/outgoing/{outgoing}/cancel", new { date = "2026-12-17", reason = "x" }).ExpectError(409, "TR_INVALID_CHEQUE_TRANSITION");

        // A second cheque is voided: the vendor is owed again.
        var payment2 = await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-12", treasuryAccountId = tr.Bank, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 3_000m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = bill2.Id, amount = 3_000m } } } },
            cheques = new[] { new { dueDate = "2027-01-10", amount = 3_000m } },
        });
        var second2 = Assert.Single((await owner.GetAsync($"/api/treasury/payments/{payment2}").OkJson()).GetProperty("cheques").EnumerateArray());
        Assert.Equal("000102", second2.GetProperty("number").GetString());
        await tr.AssertBalancesAsync("2026-11-30", (Payables, 0m), (NotesPayable, -8_000m));
        await owner.PostJson($"/api/treasury/cheques/outgoing/{second2.GetProperty("chequeId").GetGuid()}/cancel", new { date = "2026-11-20" })
            .ExpectError(400, "VALIDATION_FAILED");
        var voided = await owner.PostJson($"/api/treasury/cheques/outgoing/{second2.GetProperty("chequeId").GetGuid()}/cancel", new { date = "2026-11-20", reason = "شيك تالف" })
            .OkJson();
        Assert.Equal("Cancelled", voided.GetProperty("status").GetString());
        await tr.AssertBalancesAsync("2026-11-30", (Payables, -3_000m), (NotesPayable, -5_000m));
        Assert.Equal(-3_000m, Assert.Single(await tr.Bp.OpenItemsAsync(vendor, "Vendor")).GetProperty("remaining").GetDecimal());

        // Reports: cheques by status and due date, as JSON and Excel.
        var report = await owner.GetAsync($"/api/treasury/reports/cheques?companyId={tr.CompanyId}&asOf=2026-11-30").OkJson();
        Assert.Equal(4, report.GetProperty("rows").GetArrayLength());
        Assert.Contains(report.GetProperty("byStatus").EnumerateArray(), s => s.GetProperty("status").GetString() == "Bounced" && s.GetProperty("count").GetInt32() == 1);
        await (await owner.GetAsync($"/api/treasury/reports/cheques/export?companyId={tr.CompanyId}&format=xlsx")).EnsureOk();
        Assert.Equal(2, (await owner.PostJson("/api/lists/tr.incomingCheques/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(2, (await owner.PostJson("/api/lists/tr.outgoingCheques/query", new { }).OkJson()).GetProperty("total").GetInt32());
        var search = await owner.GetAsync("/api/search?q=1002").OkJson();
        Assert.Contains(search.EnumerateArray(), g => g.GetProperty("key").GetString() == "tr.cheques");

        await tr.Bp.AssertReconciledAsync("2026-12-31");
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task A_bank_reconciliation_from_a_csv_statement_closes_with_matched_and_unmatched_lines()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var customer = await tr.Bp.PartnerAsync("عميل التحويلات", "Customer");
        var vendor = await tr.Bp.PartnerAsync("مورد التحويلات", "Vendor");

        // The books: a transfer in, a payment out, and a deposit the bank has not shown yet.
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.Bank, method = "BankTransfer", reference = "TRX-77881",
            lines = new[] { new { kind = "Partner", amount = 3_000m, partnerId = customer, role = "Customer" } },
        });
        await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-05", treasuryAccountId = tr.Bank, method = "BankTransfer",
            lines = new[] { new { kind = "Partner", amount = 1_200m, partnerId = vendor, role = "Vendor" } },
        });
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-20", treasuryAccountId = tr.Bank, method = "BankTransfer",
            lines = new[] { new { kind = "Partner", amount = 700m, partnerId = customer, role = "Customer" } },
        });

        // The statement: UTF-8 with a BOM, semicolons, an Arabic description quoted because it holds a semicolon, day-first dates.
        var csv = "﻿التاريخ;البيان;مدين;دائن;الرصيد\r\n"
                  + "02/11/2026;\"تحويل وارد; TRX-77881\";;3000;3000\r\n"
                  + "06/11/2026;تحويل صادر;1200;;1800\r\n"
                  + "15/11/2026;عمولة بنكية;25;;1775\r\n"
                  + "28/11/2026;فوائد دائنة;;40;1815\r\n";
        var job = await Upload(owner, "tr.bankStatement", Encoding.UTF8.GetBytes(csv), "statement.csv", ("bankAccountId", tr.Bank.ToString()));
        var jobId = job.GetProperty("id").GetGuid();
        Assert.Equal(5, job.GetProperty("headers").GetArrayLength());
        Assert.Equal(tr.Bank.ToString(), job.GetProperty("parameters").GetProperty("bankAccountId").GetString());
        var validation = await owner.PostJson($"/api/imports/jobs/{jobId}/validate").OkJson();
        Assert.Empty(validation.GetProperty("errors").EnumerateArray());
        Assert.Equal(4, (await owner.PostJson($"/api/imports/jobs/{jobId}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var statement = Assert.Single((await owner.GetAsync($"/api/treasury/bank-accounts/{tr.Bank}/statements").OkJson()).EnumerateArray());
        Assert.Equal(1_815m, statement.GetProperty("closingBalance").GetDecimal());
        Assert.Equal(0m, statement.GetProperty("openingBalance").GetDecimal());
        var lines = (await owner.GetAsync($"/api/treasury/statements/{statement.GetProperty("id").GetGuid()}").OkJson()).GetProperty("lines").EnumerateArray().ToList();
        Assert.Equal("تحويل وارد; TRX-77881", lines[0].GetProperty("description").GetString());
        Assert.Equal("2026-11-02", lines[0].GetProperty("date").GetString());
        Assert.Equal(-1_200m, lines[1].GetProperty("amount").GetDecimal());

        // A CSV with a bad row is refused with a per-row report, returned as a workbook.
        var bad = await Upload(owner, "tr.bankStatement", Encoding.UTF8.GetBytes("Date,Description,Amount\n2026-11-31,x,10\n2026-11-30,y,5\n"), "bad.csv",
            ("bankAccountId", tr.Bank.ToString()));
        var badValidation = await owner.PostJson($"/api/imports/jobs/{bad.GetProperty("id").GetGuid()}/validate").OkJson();
        var error = Assert.Single(badValidation.GetProperty("errors").EnumerateArray());
        Assert.Equal(2, error.GetProperty("rowNumber").GetInt32());
        Assert.Equal("INVALID_VALUE", error.GetProperty("code").GetString());
        var report = await owner.GetAsync($"/api/imports/jobs/{bad.GetProperty("id").GetGuid()}/errors?lang=en");
        await report.EnsureOk();
        Assert.True((await report.Content.ReadAsByteArrayAsync()).Length > 0);
        await owner.PostJson($"/api/imports/jobs/{bad.GetProperty("id").GetGuid()}/commit").ExpectError(409, "IMPORT_HAS_ERRORS");
        var noBank = new MultipartFormDataContent();
        noBank.Add(new ByteArrayContent(Encoding.UTF8.GetBytes("Date,Amount\n2026-11-01,1\n")), "file", "s.csv");
        await owner.PostAsync("/api/imports/tr.bankStatement/upload", noBank).ExpectError(400, "VALIDATION_FAILED");

        // A wrong statement balance does not close.
        var wrong = await owner.PostJson($"/api/treasury/bank-accounts/{tr.Bank}/reconciliations", new { date = "2026-11-30", statementBalance = 1_800m }).OkJson();
        await owner.PostJson($"/api/treasury/bank-accounts/{tr.Bank}/reconciliations", new { date = "2026-11-30" }).ExpectError(409, "TR_RECONCILIATION_OPEN");
        await owner.PostJson($"/api/treasury/reconciliations/{wrong.GetProperty("id").GetGuid()}/close").ExpectError(409, "TR_RECONCILIATION_DIFFERENCE");
        await (await owner.DeleteAsync($"/api/treasury/reconciliations/{wrong.GetProperty("id").GetGuid()}")).EnsureOk();

        // The balance comes from the bank's running balance on the last line up to the date.
        var reconciliation = await owner.PostJson($"/api/treasury/bank-accounts/{tr.Bank}/reconciliations", new { date = "2026-11-30" }).OkJson();
        var id = reconciliation.GetProperty("id").GetGuid();
        Assert.Equal(1_815m, reconciliation.GetProperty("statementBalance").GetDecimal());
        Assert.Equal(2_500m, reconciliation.GetProperty("bookBalance").GetDecimal());
        Assert.Equal(3, reconciliation.GetProperty("bookLines").GetArrayLength());

        // Suggestions: the transfer in by its reference, the payment by amount one day apart.
        var suggestions = (await owner.GetAsync($"/api/treasury/reconciliations/{id}/suggestions").OkJson()).EnumerateArray().ToList();
        Assert.Equal(2, suggestions.Count);
        Assert.Contains(suggestions, s => s.GetProperty("rule").GetString() == "AmountAndReference" && s.GetProperty("amount").GetDecimal() == 3_000m);
        Assert.Contains(suggestions, s => s.GetProperty("rule").GetString() == "AmountAndDate" && s.GetProperty("dayGap").GetInt32() == 1);
        var accepted = await owner.PostJson($"/api/treasury/reconciliations/{id}/matches/accept", new { }).OkJson();
        Assert.Equal(2, accepted.GetProperty("matches").GetArrayLength());

        // Unmatch one and match it again by hand; an unbalanced match is refused.
        var payMatch = accepted.GetProperty("matches").EnumerateArray().Single(m => m.GetProperty("amount").GetDecimal() == -1_200m);
        var unmatched = await (await owner.DeleteAsync($"/api/treasury/reconciliations/{id}/matches/{payMatch.GetProperty("id").GetGuid()}")).Json();
        Assert.Equal(1, unmatched.GetProperty("matches").GetArrayLength());
        var payLine = unmatched.GetProperty("statementLines").EnumerateArray().Single(l => l.GetProperty("amount").GetDecimal() == -1_200m).GetProperty("id").GetGuid();
        var payBook = unmatched.GetProperty("bookLines").EnumerateArray().Single(l => l.GetProperty("amount").GetDecimal() == -1_200m).GetProperty("id").GetGuid();
        var deposit = unmatched.GetProperty("bookLines").EnumerateArray().Single(l => l.GetProperty("amount").GetDecimal() == 700m).GetProperty("id").GetGuid();
        await owner.PostJson($"/api/treasury/reconciliations/{id}/matches", new { statementLineIds = new[] { payLine }, ledgerLineIds = new[] { deposit } })
            .ExpectError(400, "TR_MATCH_UNBALANCED");
        await owner.PostJson($"/api/treasury/reconciliations/{id}/matches", new { statementLineIds = new[] { payLine }, ledgerLineIds = new[] { payBook } }).OkJson();

        // The bank charges are booked straight from their statement line and matched; the interest stays on the statement only.
        var charges = unmatched.GetProperty("statementLines").EnumerateArray().Single(l => l.GetProperty("amount").GetDecimal() == -25m).GetProperty("id").GetGuid();
        var afterEntry = await owner.PostJson($"/api/treasury/reconciliations/{id}/statement-lines/{charges}/entry", new { kind = "BankCharges" }).OkJson();
        Assert.Equal(3, afterEntry.GetProperty("matches").GetArrayLength());
        Assert.Equal(2_475m, afterEntry.GetProperty("bookBalance").GetDecimal());
        Assert.Equal(25m, await tr.Gl.BalanceAsync(BankCharges, "2026-11-30"));

        // Closed with one statement line (interest) and one book line (the deposit in transit) still open; the difference is zero.
        var closed = await owner.PostJson($"/api/treasury/reconciliations/{id}/close").OkJson();
        Assert.Equal("Closed", closed.GetProperty("status").GetString());
        Assert.Equal(0m, closed.GetProperty("difference").GetDecimal());
        Assert.Equal(3, closed.GetProperty("matchedCount").GetInt32());
        Assert.Equal(1, closed.GetProperty("unmatchedStatementCount").GetInt32());
        Assert.Equal(1, closed.GetProperty("unmatchedBookCount").GetInt32());
        Assert.Equal(40m, closed.GetProperty("unmatchedStatementTotal").GetDecimal());
        Assert.Equal(700m, closed.GetProperty("unmatchedBookTotal").GetDecimal());
        Assert.Equal(2_515m, closed.GetProperty("reconciledBalance").GetDecimal());
        Assert.Equal(4, closed.GetProperty("statementLines").GetArrayLength());
        Assert.Equal(4, closed.GetProperty("bookLines").GetArrayLength());

        // Its matches are locked; the next reconciliation starts after it and still sees the open lines.
        await owner.DeleteAsync($"/api/treasury/reconciliations/{id}/matches/{closed.GetProperty("matches")[0].GetProperty("id").GetGuid()}")
            .ExpectError(409, "TR_RECONCILIATION_CLOSED");
        await owner.PostJson($"/api/treasury/bank-accounts/{tr.Bank}/reconciliations", new { date = "2026-11-15", statementBalance = 1m })
            .ExpectError(400, "VALIDATION_FAILED");
        var next = await owner.PostJson($"/api/treasury/bank-accounts/{tr.Bank}/reconciliations", new { date = "2026-12-31", statementBalance = 1_815m }).OkJson();
        Assert.Single(next.GetProperty("statementLines").EnumerateArray());
        Assert.Single(next.GetProperty("bookLines").EnumerateArray());

        var status = Assert.Single((await owner.GetAsync($"/api/treasury/reports/reconciliation-status?companyId={tr.CompanyId}").OkJson()).EnumerateArray());
        Assert.Equal("2026-11-30", status.GetProperty("lastReconciledOn").GetString());
        Assert.Equal(1, status.GetProperty("unmatchedStatementLines").GetInt32());
        await (await owner.GetAsync($"/api/treasury/reports/reconciliation-status/export?companyId={tr.CompanyId}&format=pdf")).EnsureOk();
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task A_receipt_settles_two_invoices_in_part_and_keeps_the_rest_as_an_advance()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var customer = await tr.Bp.PartnerAsync("عميل السداد الجزئي", "Customer");
        var a = await tr.Bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1_000m, "2026-11-01", number: "INV-A");
        var b = await tr.Bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 600m, "2026-11-03", number: "INV-B");

        var openItems = await owner.GetAsync($"/api/treasury/receipts/open-items?companyId={tr.CompanyId}&partnerId={customer}&currency=EGP").OkJson();
        Assert.Equal(2, openItems.GetArrayLength());
        var draft = await owner.PostJson("/api/treasury/receipts", new
        {
            documentDate = "2026-11-10", treasuryAccountId = tr.CashBox, method = "Cash",
            lines = new object[]
            {
                new { kind = "Partner", amount = 1_100m, partnerId = customer, role = "Customer", allocations = new[] { new { entryId = a.Id, amount = 800m }, new { entryId = b.Id, amount = 300m } } },
                new { kind = "Partner", amount = 400m, partnerId = customer, role = "Customer", isAdvance = true },
            },
        }).OkJson();
        Assert.Equal(1_500m, draft.GetProperty("amount").GetDecimal());
        Assert.Equal("عميل السداد الجزئي", draft.GetProperty("partyName").GetString());
        Assert.Equal(new[] { "INV-A", "INV-B" }, draft.GetProperty("lines")[0].GetProperty("allocationDetails").EnumerateArray().Select(d => d.GetProperty("number").GetString()!).Order());
        var id = draft.GetProperty("id").GetGuid();

        // Allocating more than is open, or an advance with allocations, is refused on the draft.
        await owner.PutJson($"/api/treasury/receipts/{id}", new
        {
            documentDate = "2026-11-10", treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Partner", amount = 1_100m, partnerId = customer, role = "Customer", allocations = new[] { new { entryId = a.Id, amount = 1_100m } } } },
        }).ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson("/api/treasury/receipts", new
        {
            documentDate = "2026-11-10", treasuryAccountId = tr.Bank, method = "Cash",
            lines = new[] { new { kind = "Partner", amount = 10m, partnerId = customer, role = "Customer" } },
        }).ExpectError(400, "VALIDATION_FAILED");

        var posted = await owner.PostJson($"/api/documents/tr.receipt/{id}/post").OkJson();
        var number = posted.GetProperty("displayNumber").GetString()!;
        Assert.StartsWith("RV-2026-", number);
        var open = await tr.Bp.OpenItemsAsync(customer);
        Assert.Equal(200m, open.Single(i => i.GetProperty("id").GetGuid() == a.Id).GetProperty("remaining").GetDecimal());
        Assert.Equal(300m, open.Single(i => i.GetProperty("id").GetGuid() == b.Id).GetProperty("remaining").GetDecimal());
        var advance = open.Single(i => i.GetProperty("kind").GetString() == "Advance");
        Assert.Equal(-400m, advance.GetProperty("remaining").GetDecimal());
        Assert.Equal(tr.Bp.Account(CustomerAdvances), advance.GetProperty("accountId").GetGuid());
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 1_500m), (Receivables, 500m), (CustomerAdvances, -400m));
        Assert.Equal(100m, await tr.CustomerBalanceAsync(customer));

        // A second receipt applies itself to the oldest open invoice.
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-12", treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Partner", amount = 150m, partnerId = customer, role = "Customer", autoApply = true } },
        });
        Assert.Equal(50m, (await tr.Bp.OpenItemsAsync(customer)).Single(i => i.GetProperty("id").GetGuid() == a.Id).GetProperty("remaining").GetDecimal());

        var detail = await owner.GetAsync($"/api/treasury/receipts/{id}").OkJson();
        Assert.Equal(1, detail.GetProperty("ledgerEntries").GetArrayLength());
        Assert.Equal(2, detail.GetProperty("partnerItems").GetArrayLength());
        // A draft goes to the recycle bin and comes back, with its lines.
        var draftToDelete = (await owner.PostJson("/api/treasury/receipts", new
        {
            documentDate = "2026-11-13", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Partner", amount = 10m, partnerId = customer, role = "Customer" } },
        }).OkJson()).GetProperty("id").GetGuid();
        await (await owner.DeleteAsync($"/api/documents/tr.receipt/{draftToDelete}")).EnsureOk();
        await owner.GetAsync($"/api/treasury/receipts/{draftToDelete}").ExpectError(404, "NOT_FOUND");
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == draftToDelete);
        await owner.PostJson($"/api/recycle-bin/tr.receipt/{draftToDelete}/restore").OkJsonOrEmpty();
        Assert.Single((await owner.GetAsync($"/api/treasury/receipts/{draftToDelete}").OkJson()).GetProperty("lines").EnumerateArray());

        var pdf = await owner.GetAsync($"/api/print/tr.receipt/{id}");
        await pdf.EnsureOk();
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
        Assert.Equal(3, (await owner.PostJson("/api/lists/tr.receipts/query", new { groupBy = "method" }).OkJson()).GetProperty("total").GetInt32());
        var search = await owner.GetAsync($"/api/search?q={Uri.EscapeDataString(number)}").OkJson();
        Assert.Contains(search.EnumerateArray(), g => g.GetProperty("key").GetString() == "tr.receipts");

        // Cash book: opening, running balance, closing.
        var book = await owner.GetAsync($"/api/treasury/reports/book?accountId={tr.CashBox}&from=2026-11-01&to=2026-11-30").OkJson();
        Assert.Equal(0m, book.GetProperty("openingBalance").GetDecimal());
        Assert.Equal(new[] { 1_500m, 1_650m }, book.GetProperty("lines").EnumerateArray().Select(l => l.GetProperty("balance").GetDecimal()));
        Assert.Equal(1_650m, book.GetProperty("closingBalance").GetDecimal());
        Assert.Equal(id, book.GetProperty("lines")[0].GetProperty("sourceId").GetGuid());
        var later = await owner.GetAsync($"/api/treasury/reports/book?accountId={tr.CashBox}&from=2026-11-11&to=2026-11-30").OkJson();
        Assert.Equal(1_500m, later.GetProperty("openingBalance").GetDecimal());
        await (await owner.GetAsync($"/api/treasury/reports/book/export?accountId={tr.CashBox}&from=2026-11-01&to=2026-11-30&format=pdf")).EnsureOk();
        await tr.Bp.AssertReconciledAsync("2026-11-30");
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task A_foreign_currency_payment_settles_a_bill_with_its_realized_fx_and_other_modules_can_pay_through_the_contract()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        await tr.RateAsync("USD", "2026-11-01", 48m);
        await tr.RateAsync("USD", "2026-11-20", 50m);
        var usdGl = await tr.GlAccountAsync("120210", "1202", "USD bank", "USD");
        var usdBank = await tr.TreasuryAccountAsync("BankAccount", "BK-USD", usdGl, "USD", bankName: "CIB");

        // A box or bank in a foreign currency posts to an account fixed to it.
        await owner.PostJson("/api/treasury/accounts", new { kind = "BankAccount", code = "BK-BAD", nameAr = "خطأ", branchId = tr.BranchId, currencyCode = "USD", glAccountId = tr.Bp.Account(MainCash) })
            .ExpectError(400, "VALIDATION_FAILED");

        var vendor = await tr.Bp.PartnerAsync("مورد بالدولار", "Vendor");
        var bill = await tr.Bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 1_000m, "2026-11-01", currency: "USD", rate: 48m, number: "BILL-USD");
        var payment = await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-20", treasuryAccountId = usdBank,
            lines = new[] { new { kind = "Partner", amount = 1_000m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = bill.Id, amount = 1_000m } } } },
        });
        var detail = await owner.GetAsync($"/api/treasury/payments/{payment}").OkJson();
        Assert.Equal("USD", detail.GetProperty("currencyCode").GetString());
        Assert.Equal(50m, detail.GetProperty("exchangeRate").GetDecimal());
        Assert.Equal(50_000m, detail.GetProperty("amountBase").GetDecimal());
        Assert.Equal("BankTransfer", detail.GetProperty("method").GetString());
        Assert.Empty(await tr.Bp.OpenItemsAsync(vendor, "Vendor"));
        // The bill was carried at 48: paying it at 50 is a realized loss of 2,000, booked by the settlement (P6).
        await tr.AssertBalancesAsync("2026-11-30", (Payables, 0m), (FxLoss, 2_000m), ("120210", -50_000m));
        var balance = await owner.GetAsync($"/api/treasury/accounts/{usdBank}/balance").OkJson();
        Assert.Equal(-1_000m, balance.GetProperty("balance").GetDecimal());
        Assert.Equal(-50_000m, balance.GetProperty("balanceBase").GetDecimal());

        // A USD bill paid in cash from the Egyptian-pound box: the voucher is in the bill's currency, the box gives the base amount.
        await tr.FundBoxAsync(20_000m, "2026-11-01");
        var bill2 = await tr.Bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 100m, "2026-11-01", currency: "USD", rate: 48m, number: "BILL-USD-2");
        var cash = await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-20", treasuryAccountId = tr.CashBox, currencyCode = "USD",
            lines = new[] { new { kind = "Partner", amount = 100m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = bill2.Id, amount = 100m } } } },
        });
        var cashDetail = await owner.GetAsync($"/api/treasury/payments/{cash}").OkJson();
        Assert.Equal(5_000m, cashDetail.GetProperty("accountAmount").GetDecimal());
        Assert.Equal("EGP", cashDetail.GetProperty("accountCurrencyCode").GetString());
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 15_000m), (FxLoss, 2_200m), (Payables, 0m));

        // P11 pays a bill through the contract: a voucher linked to the bill, posted, or submitted when an approval rule applies (P3).
        await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "tr.payment", nameAr = "مدفوعات كبيرة", nameEn = "Large payments", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = new[] { new { fact = "amount", @operator = "GreaterThan", value = 2_000m } },
            steps = new object[] { new { order = 1, approverUserId = tr.Bp.Tenant.OwnerId } },
        }).OkJson();
        var bill3 = await tr.Bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 2_500m, "2026-11-21", number: "BILL-P11");
        var billId = Guid.NewGuid();
        Guid contractVoucher;
        await using (var scope = await tr.Gl.ScopeAsync())
        {
            var vouchers = scope.ServiceProvider.GetRequiredService<ITreasuryVouchers>();
            var created = await vouchers.CreateAsync(new VoucherDraftRequest
            {
                TypeKey = TreasuryDocumentTypes.Payment, TreasuryAccountId = tr.CashBox, Date = new DateOnly(2026, 11, 22), SourceType = "purchasing.bill", SourceId = billId,
                SourceNumber = "BILL-P11",
                Lines = [new VoucherLineDraft { Kind = VoucherLineKind.Partner, Amount = 2_500m, PartnerId = vendor, Role = PartnerRole.Vendor, Allocations = [new SettlementAllocation(bill3.Id, 2_500m)] }],
            }, post: true);
            Assert.Equal(Makhazin.Modules.Core.Contracts.DocumentStatus.PendingApproval, created.Status);
            Assert.Single(await vouchers.ForSourceAsync("purchasing.bill", billId));
            contractVoucher = created.Id;
        }

        await owner.PostJson($"/api/documents/tr.payment/{contractVoucher}/approve", new { comment = "موافق" }).OkJson();
        Assert.Equal("Posted", (await owner.PostJson($"/api/documents/tr.payment/{contractVoucher}/post").OkJson()).GetProperty("status").GetString());

        Assert.Empty(await tr.Bp.OpenItemsAsync(vendor, "Vendor"));
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 12_500m));

        // A dollar cheque in the safe is an open foreign-currency item for the period-end revaluation (ADR 0006 §4).
        var customer = await tr.Bp.PartnerAsync("عميل بالدولار", "Customer");
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, method = "Cheque", currencyCode = "USD",
            lines = new[] { new { kind = "Partner", amount = 100m, partnerId = customer, role = "Customer" } },
            cheques = new[] { new { number = "US-1", dueDate = "2026-12-30", amount = 100m } },
        });
        await tr.AssertBalancesAsync("2026-11-30", (NotesReceivable, 4_800m));
        var revaluation = await owner.PostJson("/api/accounting/fx-revaluations/preview", new { companyId = tr.CompanyId, date = "2026-11-30" }).OkJson();
        var chequeLine = Assert.Single(revaluation.GetProperty("lines").EnumerateArray(), l => l.GetProperty("accountCode").GetString() == NotesReceivable);
        Assert.Equal(4_800m, chequeLine.GetProperty("carryingBase").GetDecimal());
        Assert.Equal(200m, chequeLine.GetProperty("difference").GetDecimal());
        await tr.Bp.AssertReconciledAsync("2026-11-30");
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Transfers_move_money_directly_through_cash_in_transit_and_between_currencies()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;

        // The box's opening balance comes from a CSV import: one System opening entry against the opening-balances account.
        var boxCode = (await owner.GetAsync($"/api/treasury/accounts/{tr.CashBox}").OkJson()).GetProperty("code").GetString();
        var opening = await Upload(owner, "tr.openingBalances", Encoding.UTF8.GetBytes($"Opening date;Cash box / bank code;Balance\n01/11/2026;{boxCode};20000\n"), "opening.csv");
        Assert.Equal(1, (await owner.PostJson($"/api/imports/jobs/{opening.GetProperty("id").GetGuid()}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        await tr.AssertBalancesAsync("2026-11-01", (MainCash, 20_000m), ("320103", -20_000m));

        // Direct, one currency.
        var direct = await tr.PostTransferAsync(new { documentDate = "2026-11-02", fromAccountId = tr.CashBox, toAccountId = tr.Bank, amount = 5_000m });
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 15_000m), (MainBank, 5_000m));

        // Through cash in transit: out on posting, in when it arrives.
        var transit = await tr.PostTransferAsync(new { documentDate = "2026-11-03", fromAccountId = tr.CashBox, toAccountId = tr.Bank, amount = 2_000m, useInTransit = true });
        await tr.AssertBalancesAsync("2026-11-03", (MainCash, 13_000m), (MainBank, 5_000m), (CashInTransit, 2_000m));
        await owner.PostJson($"/api/treasury/transfers/{transit}/receive", new { date = "2026-11-02" }).ExpectError(400, "VALIDATION_FAILED");
        var slip = await owner.GetAsync($"/api/print/tr.transfer/{transit}");
        await slip.EnsureOk();
        Assert.Equal("application/pdf", slip.Content.Headers.ContentType?.MediaType);
        var received = await owner.PostJson($"/api/treasury/transfers/{transit}/receive", new { date = "2026-11-04" }).OkJson();
        Assert.Equal("2026-11-04", received.GetProperty("receivedOn").GetString());
        Assert.Equal(2, received.GetProperty("ledgerEntries").GetArrayLength());
        await tr.AssertBalancesAsync("2026-11-04", (MainBank, 7_000m), (CashInTransit, 0m));
        await owner.PostJson($"/api/treasury/transfers/{transit}/receive", new { date = "2026-11-05" }).ExpectError(409, "TR_NOT_IN_TRANSIT");

        // Two currencies: 9,800 pounds buy 200 dollars at 50 (10,000): the 200 difference is a realized gain.
        await tr.RateAsync("USD", "2026-11-01", 50m);
        var usdBank = await tr.TreasuryAccountAsync("BankAccount", "BK-USD", await tr.GlAccountAsync("120210", "1202", "USD bank", "USD"), "USD");
        var exchange = await owner.PostJson("/api/treasury/transfers", new { documentDate = "2026-11-06", fromAccountId = tr.Bank, toAccountId = usdBank, amount = 9_800m, toAmount = 200m })
            .OkJson();
        Assert.Equal(50m, exchange.GetProperty("toRate").GetDecimal());
        Assert.Equal(200m, exchange.GetProperty("fxDifference").GetDecimal());
        await owner.PostJson($"/api/documents/tr.transfer/{exchange.GetProperty("id").GetGuid()}/post").OkJson();
        await tr.AssertBalancesAsync("2026-11-30", (MainBank, -2_800m), ("120210", 10_000m), (FxGain, -200m));

        // A cash box never goes below zero; the transfer is refused and nothing posts.
        var tooMuch = await owner.PostJson("/api/treasury/transfers", new { documentDate = "2026-11-07", fromAccountId = tr.CashBox, toAccountId = tr.Bank, amount = 50_000m }).OkJson();
        await owner.PostJson($"/api/documents/tr.transfer/{tooMuch.GetProperty("id").GetGuid()}/post").ExpectError(409, "TR_INSUFFICIENT_BALANCE");
        await owner.PostJson("/api/treasury/transfers", new { documentDate = "2026-11-07", fromAccountId = tr.CashBox, toAccountId = tr.CashBox, amount = 1m })
            .ExpectError(400, "VALIDATION_FAILED");

        // Cancelling the direct transfer posts its mirror.
        var cancelled = await owner.PostJson($"/api/documents/tr.transfer/{direct}/cancel", new { reason = "إلغاء" }).OkJson();
        Assert.Equal("Cancelled", cancelled.GetProperty("status").GetString());
        await tr.AssertBalancesAsync(Later, (MainCash, 18_000m), (MainBank, -7_800m));
        Assert.Equal(5, (await owner.PostJson("/api/lists/tr.transfers/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Expenses_go_to_their_category_accounts_and_custody_is_advanced_then_settled_with_the_unused_cash_returned()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        await tr.FundBoxAsync(10_000m, "2026-11-01");
        var categories = (await owner.GetAsync($"/api/treasury/expense-categories?companyId={tr.CompanyId}").OkJson()).EnumerateArray()
            .ToDictionary(c => c.GetProperty("code").GetString()!, c => c.GetProperty("id").GetGuid());
        Assert.Contains("RENT", categories.Keys);

        var expense = await tr.PostVoucherAsync("expenses", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, description = "مصروفات نوفمبر",
            lines = new[] { new { kind = "Expense", amount = 3_000m, expenseCategoryId = categories["RENT"] }, new { kind = "Expense", amount = 250m, expenseCategoryId = categories["STATIONERY"] } },
        });
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 6_750m), ("520201", 3_000m), ("520204", 250m));
        Assert.Equal(0m, (await owner.GetAsync($"/api/treasury/expenses/{expense}").OkJson()).GetProperty("lines")[0].GetProperty("taxAmount").GetDecimal());
        await owner.PostJson("/api/treasury/expenses", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Account", amount = 10m, accountId = tr.Bp.Account(Capital) } },
        }).ExpectError(400, "VALIDATION_FAILED");

        // Custody: an advance from the box, then a settlement with expense lines that closes it and gives the rest back.
        var custodian = (await owner.PostJson("/api/treasury/custodians", new { companyId = tr.CompanyId, nameAr = "محمود سعيد", nameEn = "Mahmoud Saeed", jobTitle = "مندوب مشتريات" })
            .OkJson()).GetProperty("id").GetGuid();
        await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-03", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Custody", amount = 2_000m, custodianId = custodian } },
        });
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 4_750m), (EmployeeCustody, 2_000m));
        var custody = await owner.GetAsync($"/api/treasury/custodians/{custodian}/custody").OkJson();
        Assert.Equal(2_000m, Assert.Single(custody.GetProperty("balances").EnumerateArray()).GetProperty("balance").GetDecimal());
        var report = await owner.GetAsync($"/api/treasury/reports/custody?companyId={tr.CompanyId}&asOf=2026-11-10").OkJson();
        var row = Assert.Single(report.GetProperty("rows").EnumerateArray());
        Assert.Equal(2_000m, row.GetProperty("balance").GetDecimal());
        Assert.Equal(7, row.GetProperty("daysOpen").GetInt32());
        Assert.Equal(2_000m, report.GetProperty("ledgerBalanceBase").GetDecimal());

        var settlement = await owner.PostJson("/api/treasury/custody-settlements", new
        {
            documentDate = "2026-11-08", custodianId = custodian, treasuryAccountId = tr.CashBox, closeCustody = true, reference = "REF-9", notes = "ملاحظة",
            lines = new object[]
            {
                new { amount = 900m, expenseCategoryId = categories["TRANSPORT"], supplierName = "شركة النقل", invoiceNumber = "T-55" },
                new { amount = 300m, expenseCategoryId = categories["MISC"] },
            },
        }).OkJson();
        Assert.Equal(800m, settlement.GetProperty("returnedAmount").GetDecimal());
        Assert.Equal(2_000m, settlement.GetProperty("custodyAmount").GetDecimal());
        Assert.Equal("REF-9", settlement.GetProperty("reference").GetString());
        Assert.Equal("ملاحظة", settlement.GetProperty("notes").GetString());
        await owner.PostJson($"/api/documents/tr.custodySettlement/{settlement.GetProperty("id").GetGuid()}/post").OkJson();
        var sheet = await owner.GetAsync($"/api/print/tr.custodySettlement/{settlement.GetProperty("id").GetGuid()}");
        await sheet.EnsureOk();
        Assert.Equal("application/pdf", sheet.Content.Headers.ContentType?.MediaType);
        await tr.AssertBalancesAsync("2026-11-30", (EmployeeCustody, 0m), (MainCash, 5_550m), ("530103", 900m), ("520209", 300m));

        // Spent more than the custody: the employee is paid the difference and the custody closes.
        await tr.PostVoucherAsync("payments", new { documentDate = "2026-11-10", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Custody", amount = 500m, custodianId = custodian } } });
        var over = await owner.PostJson("/api/treasury/custody-settlements", new
        {
            documentDate = "2026-11-12", custodianId = custodian, treasuryAccountId = tr.CashBox, closeCustody = true,
            lines = new[] { new { amount = 700m, expenseCategoryId = categories["MAINTENANCE"] } },
        }).OkJson();
        Assert.Equal(200m, over.GetProperty("reimbursedAmount").GetDecimal());
        await owner.PostJson($"/api/documents/tr.custodySettlement/{over.GetProperty("id").GetGuid()}/post").OkJson();
        await tr.AssertBalancesAsync("2026-11-30", (EmployeeCustody, 0m), (MainCash, 4_850m), ("520205", 700m));

        // A settlement can never take more than is open.
        await tr.PostVoucherAsync("payments", new { documentDate = "2026-11-14", treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Custody", amount = 100m, custodianId = custodian } } });
        await owner.PostJson("/api/treasury/custody-settlements", new
        {
            documentDate = "2026-11-15", custodianId = custodian, treasuryAccountId = tr.CashBox, returnedAmount = 100m, lines = new[] { new { amount = 50m, expenseCategoryId = categories["MISC"] } },
        }).ExpectError(409, "TR_CUSTODY_EXCEEDED");
        var open = Assert.Single((await owner.GetAsync($"/api/treasury/reports/custody?companyId={tr.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());
        Assert.Equal(100m, open.GetProperty("balance").GetDecimal());
        await (await owner.GetAsync($"/api/treasury/reports/custody/export?companyId={tr.CompanyId}&format=xlsx")).EnsureOk();
        Assert.Equal(2, (await owner.PostJson("/api/lists/tr.custodySettlements/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Cancelling_a_voucher_posts_its_reversal_reopens_the_invoices_and_cancels_its_cheques_in_the_safe()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var customer = await tr.Bp.PartnerAsync("عميل الإلغاء", "Customer");
        var invoice = await tr.Bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1_000m, "2026-11-01", number: "INV-X");
        var receipt = await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-02", treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Partner", amount = 1_000m, partnerId = customer, role = "Customer", allocations = new[] { new { entryId = invoice.Id, amount = 1_000m } } } },
        });
        Assert.Empty(await tr.Bp.OpenItemsAsync(customer));
        await tr.AssertBalancesAsync("2026-11-30", (MainCash, 1_000m), (Receivables, 0m));

        var cancelled = await owner.PostJson($"/api/documents/tr.receipt/{receipt}/cancel", new { reason = "قيد بالخطأ" }).OkJson();
        Assert.Equal("Cancelled", cancelled.GetProperty("status").GetString());
        var reversalId = cancelled.GetProperty("reversalId").GetGuid();
        var original = await owner.GetAsync($"/api/treasury/receipts/{receipt}").OkJson();
        Assert.Equal(reversalId, original.GetProperty("reversedById").GetGuid());
        Assert.Single(original.GetProperty("ledgerEntries").EnumerateArray());
        Assert.Equal(1_000m, Assert.Single(await tr.Bp.OpenItemsAsync(customer)).GetProperty("remaining").GetDecimal());
        await tr.AssertBalancesAsync(Later, (MainCash, 0m), (Receivables, 1_000m));
        var reversal = await owner.GetAsync($"/api/treasury/receipts/{reversalId}").OkJson();
        Assert.Equal(receipt, reversal.GetProperty("reversalOfId").GetGuid());
        Assert.Single(reversal.GetProperty("ledgerEntries").EnumerateArray());

        // A receipt by cheque cancelled while the cheque is still in the safe: the cheque is cancelled with it.
        var byCheque = await tr.PostVoucherAsync("receipts", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 1_000m, partnerId = customer, role = "Customer", allocations = new[] { new { entryId = invoice.Id, amount = 1_000m } } } },
            cheques = new[] { new { number = "5555", dueDate = "2026-12-01", amount = 1_000m, bankName = "QNB" } },
        });
        await owner.PostJson($"/api/documents/tr.receipt/{byCheque}/cancel", new { reason = "استبدال الشيك" }).OkJson();
        var cheque = Assert.Single((await owner.GetAsync($"/api/treasury/receipts/{byCheque}").OkJson()).GetProperty("cheques").EnumerateArray());
        Assert.Equal("Cancelled", cheque.GetProperty("status").GetString());
        await tr.AssertBalancesAsync(Later, (NotesReceivable, 0m), (Receivables, 1_000m));

        // A receipt whose cash was spent cannot be cancelled: the box would go below zero.
        var spent = await tr.PostVoucherAsync("receipts", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox, lines = new[] { new { kind = "Account", amount = 500m, accountId = tr.Bp.Account(Capital) } },
        });
        await tr.PostVoucherAsync("expenses", new
        {
            documentDate = Today, treasuryAccountId = tr.CashBox,
            lines = new[] { new { kind = "Expense", amount = 400m, expenseCategoryId = (await owner.GetAsync($"/api/treasury/expense-categories?companyId={tr.CompanyId}").OkJson())[0].GetProperty("id").GetGuid() } },
        });
        await owner.PostJson($"/api/documents/tr.receipt/{spent}/cancel", new { reason = "x" }).ExpectError(409, "TR_INSUFFICIENT_BALANCE");
        Assert.Equal("Posted", (await owner.GetAsync($"/api/treasury/receipts/{spent}").OkJson()).GetProperty("status").GetString());
        await tr.Bp.AssertReconciledAsync(Later);
        await tr.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task The_cheque_due_alert_runs_daily_and_tells_each_cheque_once()
    {
        var tr = await Tr.SetupAsync(Factory);
        var customer = await tr.Bp.PartnerAsync("عميل الاستحقاق", "Customer");
        var vendor = await tr.Bp.PartnerAsync("مورد الاستحقاق", "Vendor");
        await tr.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-01", treasuryAccountId = tr.CashBox, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 3_000m, partnerId = customer, role = "Customer" } },
            cheques = new[] { new { number = "7001", dueDate = "2026-11-24", amount = 1_000m }, new { number = "7002", dueDate = "2026-12-10", amount = 2_000m } },
        });
        await tr.Owner.PostJson($"/api/treasury/accounts/{tr.Bank}/cheque-books", new { firstNumber = "900", leaves = 5 }).OkJson();
        await tr.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-01", treasuryAccountId = tr.Bank, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 800m, partnerId = vendor, role = "Vendor" } },
            cheques = new[] { new { dueDate = "2026-11-23", amount = 800m } },
        });

        await using var jobs = Factory.Services.CreateAsyncScope();
        var job = jobs.ServiceProvider.GetRequiredService<ChequeDueJob>();
        Assert.Equal(2, await job.RunForTenantAsync(tr.Bp.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        Assert.Equal(0, await job.RunForTenantAsync(tr.Bp.Tenant.TenantId, new DateOnly(2026, 11, 23), CancellationToken.None));
        Assert.Equal(1, await job.RunForTenantAsync(tr.Bp.Tenant.TenantId, new DateOnly(2026, 12, 8), CancellationToken.None));

        var notifications = (await tr.Owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray()
            .Where(n => n.GetProperty("alertKey").GetString() == "tr.chequeDue").ToList();
        Assert.Equal(3, notifications.Count);
        var incoming = notifications.First(n => n.GetProperty("params").GetProperty("cheques").GetString() == "7001");
        Assert.Equal("incoming", incoming.GetProperty("params").GetProperty("direction").GetString());
        Assert.Equal("1000.00", incoming.GetProperty("params").GetProperty("amount").GetString());
        Assert.Contains(notifications, n => n.GetProperty("params").GetProperty("cheques").GetString() == "900");
    }

    [Fact]
    public async Task A_cashier_sees_and_uses_only_their_own_box_within_their_payment_limit()
    {
        var tr = await Tr.SetupAsync(Factory);
        var owner = tr.Owner;
        var box2 = await tr.TreasuryAccountAsync("CashBox", "CB-SHOP", await tr.GlAccountAsync("120102", "1201", "Shop cash box"), null);
        await tr.FundBoxAsync(1_000m, "2026-11-01", box2);
        await tr.FundBoxAsync(5_000m, "2026-11-01");

        // A box clerk holding what the cashier role held before the SPEC §4.1 matrix (since P2's added scope the cashier has no treasury
        // screens and the treasurer runs the vouchers): vouchers in their own boxes, without balances.
        string[] clerkPermissions =
        [
            .. new[] { "tr.receipts", "tr.payments", "tr.expenses" }.SelectMany(r => new[] { "view", "create", "edit", "post", "print" }.Select(a => $"{r}.{a}")),
            "tr.cheques.view", "tr.accounts.view",
        ];
        var cashierRole = (await owner.PostJson("/api/roles", new { nameAr = "أمين صندوق", nameEn = "Box clerk", requiresTwoFactor = false, permissions = clerkPermissions })
            .OkJson()).GetProperty("id").GetGuid();
        var (cashier, cashierId) = await InviteAsync(tr.Bp.Tenant, cashierRole);
        await owner.PutJson($"/api/treasury/accounts/{box2}/users", new { users = new[] { new { userId = cashierId, isCustodian = true, canReceive = true, canPay = true, paymentLimit = 500m } } })
            .OkJson();

        var visible = (await cashier.GetAsync("/api/treasury/accounts").OkJson()).EnumerateArray().ToList();
        var only = Assert.Single(visible);
        Assert.Equal(box2, only.GetProperty("id").GetGuid());
        Assert.False(only.TryGetProperty("balance", out _)); // no "view treasury balances"
        Assert.Equal(500m, only.GetProperty("paymentLimit").GetDecimal());
        await cashier.GetAsync($"/api/treasury/accounts/{tr.CashBox}").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await cashier.GetAsync($"/api/treasury/accounts/{box2}/balance").ExpectError(403, "PERMISSION_DENIED");
        await cashier.GetAsync($"/api/treasury/reports/book?accountId={box2}").ExpectError(403, "PERMISSION_DENIED");

        var lines = new[] { new { kind = "Account", amount = 200m, accountId = tr.Bp.Account("420105") } };
        await cashier.PostJson("/api/treasury/receipts", new { documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, lines }).ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        var mine = (await cashier.PostJson("/api/treasury/receipts", new { documentDate = "2026-11-02", treasuryAccountId = box2, lines }).OkJson()).GetProperty("id").GetGuid();
        await cashier.PostJson($"/api/documents/tr.receipt/{mine}/post").OkJson();
        var ownerReceipt = await tr.PostVoucherAsync("receipts", new { documentDate = "2026-11-02", treasuryAccountId = tr.CashBox, lines });
        await cashier.GetAsync($"/api/treasury/receipts/{ownerReceipt}").ExpectError(404, "NOT_FOUND");
        await cashier.PostJson($"/api/documents/tr.receipt/{ownerReceipt}/submit").ExpectError(404, "NOT_FOUND");
        Assert.Equal(2, (await cashier.PostJson("/api/lists/tr.receipts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(1, (await cashier.PostJson("/api/lists/tr.accounts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(4, (await owner.PostJson("/api/lists/tr.receipts/query", new { }).OkJson()).GetProperty("total").GetInt32());

        // The cash payment limit: 600 is above it, 400 is fine.
        var expenseLines = new[] { new { kind = "Account", amount = 600m, accountId = tr.Bp.Account("520209") } };
        var big = (await cashier.PostJson("/api/treasury/payments", new { documentDate = "2026-11-03", treasuryAccountId = box2, lines = expenseLines }).OkJson()).GetProperty("id").GetGuid();
        await cashier.PostJson($"/api/documents/tr.payment/{big}/post").ExpectError(403, "TR_PAYMENT_LIMIT");
        var small = (await cashier.PostJson("/api/treasury/payments", new
        {
            documentDate = "2026-11-03", treasuryAccountId = box2, lines = new[] { new { kind = "Account", amount = 400m, accountId = tr.Bp.Account("520209") } },
        }).OkJson()).GetProperty("id").GetGuid();
        await cashier.PostJson($"/api/documents/tr.payment/{small}/post").OkJson();
        await tr.AssertBalancesAsync("2026-11-30", ("120102", 800m), (MainCash, 5_200m));

        // A box that does not let them pay.
        await owner.PutJson($"/api/treasury/accounts/{box2}/users", new { users = new[] { new { userId = cashierId, isCustodian = false, canReceive = true, canPay = false } } }).OkJson();
        var blocked = (await cashier.PostJson("/api/treasury/payments", new
        {
            documentDate = "2026-11-04", treasuryAccountId = box2, lines = new[] { new { kind = "Account", amount = 10m, accountId = tr.Bp.Account("520209") } },
        }).OkJson()).GetProperty("id").GetGuid();
        await cashier.PostJson($"/api/documents/tr.payment/{blocked}/post").ExpectError(403, "TR_NO_ACCESS");
        await cashier.PostJson("/api/treasury/accounts", new { kind = "CashBox", nameAr = "x", branchId = tr.BranchId, glAccountId = tr.Bp.Account(MainCash) })
            .ExpectError(403, "PERMISSION_DENIED");
    }

    [Fact]
    public async Task Turning_treasury_off_hides_its_api_but_the_posting_contract_keeps_working()
    {
        var tr = await Tr.SetupAsync(Factory);
        using var admin = await PlatformAdminAsync();
        var planKey = $"no-tr-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "بدون خزينة", nameEn = "No treasury", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100,
            trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules = new[] { "accounting", "partners" },
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{tr.Bp.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() })
            .OkJsonOrEmpty();

        await tr.Owner.GetAsync("/api/treasury/accounts").ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.PostJson("/api/treasury/receipts", new { documentDate = "2026-11-01", treasuryAccountId = tr.CashBox, lines = Array.Empty<object>() })
            .ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.GetAsync($"/api/treasury/reports/cheques?companyId={tr.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await tr.Owner.PostJson("/api/lists/tr.receipts/query", new { }).ExpectError(403, "MODULE_DISABLED");
        Assert.DoesNotContain((await tr.Owner.GetAsync("/api/imports").OkJson()).EnumerateArray(), d => d.GetProperty("key").GetString() == "tr.bankStatement");

        // P12 collects cash inside its own posting whatever the plan.
        var sourceId = Guid.NewGuid();
        await using (var scope = await tr.Gl.ScopeAsync())
        {
            var postings = scope.ServiceProvider.GetRequiredService<ITreasuryPostings>();
            var accounts = scope.ServiceProvider.GetRequiredService<ITreasuryAccounts>();
            Assert.Equal(2, (await accounts.ListAsync(tr.CompanyId)).Count);
            var movement = await postings.PrepareAsync(new TreasuryMovementRequest
            {
                AccountId = tr.CashBox, Direction = TreasuryDirection.Receipt, CompanyId = tr.CompanyId, BranchId = tr.BranchId, Date = new DateOnly(2026, 11, 10),
                SourceType = "sales.invoice", SourceId = sourceId, SourceNumber = "INV-CASH-1", CurrencyCode = "EGP", ExchangeRate = 1m, Amount = 1_140m,
            });
            await scope.ServiceProvider.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
            {
                CompanyId = tr.CompanyId, Date = new DateOnly(2026, 11, 10), SourceType = "sales.invoice", SourceId = sourceId, SourceNumber = "INV-CASH-1",
                CurrencyCode = "EGP", ExchangeRate = 1m,
                Lines = [.. movement.Lines, tr.Gl.Line("410101", 0, 1_000m), tr.Gl.Line("220301", 0, 140m)],
            });
            await postings.RecordAsync([movement]);
            Assert.Equal(1_140m, (await accounts.BalanceAsync(tr.CashBox)).Balance);
        }

        Assert.Equal(1_140m, await tr.Gl.BalanceAsync(MainCash, "2026-11-30"));
        await using var jobs = Factory.Services.CreateAsyncScope();
        Assert.Equal(0, await jobs.ServiceProvider.GetRequiredService<ChequeDueJob>().RunForTenantAsync(tr.Bp.Tenant.TenantId, new DateOnly(2026, 12, 31), CancellationToken.None));
    }

    [Fact]
    public async Task Every_treasury_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Tr.SetupAsync(Factory);
        var b = await Tr.SetupAsync(Factory);
        var ownerB = b.Owner;
        await a.FundBoxAsync(5_000m, "2026-11-01");
        var customer = await a.Bp.PartnerAsync("عميل أ", "Customer");
        var receipt = await a.PostVoucherAsync("receipts", new
        {
            documentDate = "2026-11-02", treasuryAccountId = a.CashBox, method = "Cheque",
            lines = new[] { new { kind = "Partner", amount = 300m, partnerId = customer, role = "Customer" } },
            cheques = new[] { new { number = "4242", dueDate = "2026-12-01", amount = 300m } },
        });
        var chequeId = (await a.Owner.GetAsync($"/api/treasury/receipts/{receipt}").OkJson()).GetProperty("cheques")[0].GetProperty("chequeId").GetGuid();
        await a.Owner.PostJson($"/api/treasury/accounts/{a.Bank}/cheque-books", new { firstNumber = "300", leaves = 5 }).OkJson();
        var vendor = await a.Bp.PartnerAsync("مورد أ", "Vendor");
        var payment = await a.PostVoucherAsync("payments", new
        {
            documentDate = "2026-11-02", treasuryAccountId = a.Bank, method = "Cheque", lines = new[] { new { kind = "Partner", amount = 100m, partnerId = vendor, role = "Vendor" } },
            cheques = new[] { new { dueDate = "2026-12-01", amount = 100m } },
        });
        var outgoing = (await a.Owner.GetAsync($"/api/treasury/payments/{payment}").OkJson()).GetProperty("cheques")[0].GetProperty("chequeId").GetGuid();
        var categories = await a.Owner.GetAsync($"/api/treasury/expense-categories?companyId={a.CompanyId}").OkJson();
        var category = categories[0].GetProperty("id").GetGuid();
        var expense = await a.PostVoucherAsync("expenses", new { documentDate = "2026-11-03", treasuryAccountId = a.CashBox, lines = new[] { new { kind = "Expense", amount = 50m, expenseCategoryId = category } } });
        var transfer = await a.PostTransferAsync(new { documentDate = "2026-11-03", fromAccountId = a.CashBox, toAccountId = a.Bank, amount = 100m });
        var custodian = (await a.Owner.PostJson("/api/treasury/custodians", new { companyId = a.CompanyId, nameAr = "موظف أ" }).OkJson()).GetProperty("id").GetGuid();
        await a.PostVoucherAsync("payments", new { documentDate = "2026-11-03", treasuryAccountId = a.CashBox, lines = new[] { new { kind = "Custody", amount = 100m, custodianId = custodian } } });
        var settlement = (await a.Owner.PostJson("/api/treasury/custody-settlements", new
        {
            documentDate = "2026-11-04", custodianId = custodian, treasuryAccountId = a.CashBox, closeCustody = true, lines = new[] { new { amount = 60m, expenseCategoryId = category } },
        }).OkJson()).GetProperty("id").GetGuid();
        var job = await Upload(a.Owner, "tr.bankStatement", Encoding.UTF8.GetBytes("Date,Description,Amount,Balance\n2026-11-03,Deposit,100,100\n"), "s.csv",
            ("bankAccountId", a.Bank.ToString()));
        await a.Owner.PostJson($"/api/imports/jobs/{job.GetProperty("id").GetGuid()}/commit").OkJson();
        var statement = (await a.Owner.GetAsync($"/api/treasury/bank-accounts/{a.Bank}/statements").OkJson())[0].GetProperty("id").GetGuid();
        var reconciliation = (await a.Owner.PostJson($"/api/treasury/bank-accounts/{a.Bank}/reconciliations", new { date = "2026-11-30" }).OkJson()).GetProperty("id").GetGuid();
        var line = (await a.Owner.GetAsync($"/api/treasury/reconciliations/{reconciliation}").OkJson()).GetProperty("statementLines")[0].GetProperty("id").GetGuid();

        var account = new { kind = "CashBox", nameAr = "x", branchId = b.BranchId, glAccountId = b.Bp.Account(MainCash) };
        await ownerB.GetAsync($"/api/treasury/accounts/{a.CashBox}").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.PutJson($"/api/treasury/accounts/{a.CashBox}", account).ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/treasury/accounts/{a.CashBox}").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.PutJson($"/api/treasury/accounts/{a.CashBox}/users", new { users = Array.Empty<object>() }).ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/accounts/{a.CashBox}/balance").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/accounts/{a.Bank}/cheque-books").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/accounts/{a.Bank}/cheque-books", new { firstNumber = "1", leaves = 1 }).ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/receipts/{receipt}").ExpectError(404, "NOT_FOUND");
        await ownerB.PutJson($"/api/treasury/receipts/{receipt}", new { documentDate = "2026-11-02", treasuryAccountId = b.CashBox, lines = new[] { new { kind = "Account", amount = 1m, accountId = b.Bp.Account(Capital) } } })
            .ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/payments/{payment}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/expenses/{expense}").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/documents/tr.receipt/{receipt}/cancel", new { reason = "x" }).ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/print/tr.receipt/{receipt}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/transfers/{transfer}").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/transfers/{transfer}/receive", new { date = "2026-11-30" }).ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/custody-settlements/{settlement}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/custodians/{custodian}/custody").ExpectError(404, "TR_CUSTODIAN_NOT_FOUND");
        await ownerB.PutJson($"/api/treasury/custodians/{custodian}", new { companyId = b.CompanyId, nameAr = "x" }).ExpectError(404, "TR_CUSTODIAN_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/treasury/custodians/{custodian}").ExpectError(404, "TR_CUSTODIAN_NOT_FOUND");
        await ownerB.PutJson($"/api/treasury/expense-categories/{category}", new { companyId = b.CompanyId, code = "X", nameAr = "x", accountId = b.Bp.Account("520209") })
            .ExpectError(404, "TR_CATEGORY_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/treasury/expense-categories/{category}").ExpectError(404, "TR_CATEGORY_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/cheques/incoming/{chequeId}").ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/cheques/incoming/{chequeId}/collect", new { date = "2026-11-30" }).ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.PostJson("/api/treasury/cheques/incoming/deposit", new { chequeIds = new[] { chequeId }, bankAccountId = b.Bank, date = "2026-11-30" })
            .ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/cheques/outgoing/{outgoing}").ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/cheques/outgoing/{outgoing}/clear", new { date = "2026-11-30" }).ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/cheques/outgoing/{outgoing}/print").ExpectError(404, "TR_CHEQUE_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/bank-accounts/{a.Bank}/statements").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/statements/{statement}").ExpectError(404, "TR_STATEMENT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/reconciliations/{reconciliation}").ExpectError(404, "TR_RECONCILIATION_NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/reconciliations/{reconciliation}/close").ExpectError(404, "TR_RECONCILIATION_NOT_FOUND");
        await ownerB.PostJson($"/api/treasury/reconciliations/{reconciliation}/statement-lines/{line}/entry", new { kind = "BankCharges" })
            .ExpectError(404, "TR_RECONCILIATION_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/reports/book?accountId={a.CashBox}").ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/reports/cheques?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/reports/custody?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/treasury/reports/reconciliation-status?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.PostJson("/api/treasury/receipts", new { documentDate = "2026-11-02", treasuryAccountId = a.CashBox, lines = new[] { new { kind = "Account", amount = 1m, accountId = b.Bp.Account(Capital) } } })
            .ExpectError(404, "TR_ACCOUNT_NOT_FOUND");
        await ownerB.GetAsync($"/api/timeline/tr.receipt/{receipt}").ExpectError(404, "NOT_FOUND");
        Assert.Empty((await ownerB.GetAsync($"/api/custom-fields/values/tr.account/{a.CashBox}").OkJson()).EnumerateObject());

        // B's lists, search and reports hold only B's rows.
        foreach (var list in new[] { "tr.receipts", "tr.payments", "tr.expenses", "tr.transfers", "tr.custodySettlements", "tr.incomingCheques", "tr.outgoingCheques", "tr.statementLines" })
        {
            Assert.Equal(0, (await ownerB.PostJson($"/api/lists/{list}/query", new { }).OkJson()).GetProperty("total").GetInt32());
        }

        Assert.Equal(2, (await ownerB.PostJson("/api/lists/tr.accounts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.DoesNotContain((await ownerB.GetAsync("/api/search?q=4242").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "tr.cheques");
        Assert.Empty((await ownerB.GetAsync($"/api/treasury/reports/cheques?companyId={b.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());
        Assert.Empty((await ownerB.GetAsync("/api/treasury/custodians").OkJson()).EnumerateArray());

        // A's data is untouched.
        Assert.Equal("InSafe", (await a.Owner.GetAsync($"/api/treasury/cheques/incoming/{chequeId}").OkJson()).GetProperty("status").GetString());
        await a.Gl.AssertTrialBalanceIsZeroAsync();
    }

    // ---------------------------------------------------------------------------------------------

    private static async Task<JsonElement> Upload(HttpClient client, string key, byte[] content, string fileName, params (string Key, string Value)[] parameters)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(content);
        file.Headers.ContentType = new MediaTypeHeaderValue(fileName.EndsWith(".csv") ? "text/csv" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        form.Add(file, "file", fileName);
        foreach (var (k, v) in parameters)
        {
            form.Add(new StringContent(v), k);
        }

        return await client.PostAsync($"/api/imports/{key}/upload", form).OkJson();
    }

    private async Task<(HttpClient Client, Guid UserId)> InviteAsync(TestTenant tenant, Guid roleId)
    {
        var email = $"tr-{Guid.NewGuid():N}@example.com";
        await tenant.Owner.PostJson("/api/users/invitations", new { email, roleIds = new[] { roleId }, allBranches = true }).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "Cashier" })
            .OkJsonOrEmpty();
        var client = await Factory.LoginAsync(email, "Member12345", tenant.Slug);
        var me = await client.GetAsync("/api/me").OkJson();
        return (client, me.GetProperty("user").GetProperty("id").GetGuid());
    }

    private async Task<HttpClient> PlatformAdminAsync()
    {
        var email = $"admin-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = Factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Platform Admin", reset: false);
        return await Factory.LoginAsync(email, password);
    }
}

/// <summary>A signed-up tenant with its chart, its seeded main cash box and main bank account, and the P6 helpers.</summary>
internal sealed record Tr(Bp Bp, Guid CashBox, Guid Bank)
{
    public HttpClient Owner => Bp.Owner;
    public Gl Gl => Bp.Gl;
    public Guid CompanyId => Bp.CompanyId;
    public Guid BranchId => Bp.BranchId;

    public static async Task<Tr> SetupAsync(ApiFactory factory, string country = "EG")
    {
        var bp = await Bp.SetupAsync(factory, country);
        var accounts = (await bp.Owner.GetAsync("/api/treasury/accounts").OkJson()).EnumerateArray().ToList();
        return new Tr(bp,
            accounts.Single(a => a.GetProperty("kind").GetString() == "CashBox").GetProperty("id").GetGuid(),
            accounts.Single(a => a.GetProperty("kind").GetString() == "BankAccount").GetProperty("id").GetGuid());
    }

    private static string TypeOf(string kind) => kind switch
    {
        "receipts" => "tr.receipt",
        "payments" => "tr.payment",
        _ => "tr.expense",
    };

    /// <summary>Creates and posts a voucher; returns its id.</summary>
    public async Task<Guid> PostVoucherAsync(string kind, object body)
    {
        var id = (await Owner.PostJson($"/api/treasury/{kind}", body).OkJson()).GetProperty("id").GetGuid();
        await Owner.PostJson($"/api/documents/{TypeOf(kind)}/{id}/post").OkJson();
        return id;
    }

    public async Task<Guid> PostTransferAsync(object body)
    {
        var id = (await Owner.PostJson("/api/treasury/transfers", body).OkJson()).GetProperty("id").GetGuid();
        await Owner.PostJson($"/api/documents/tr.transfer/{id}/post").OkJson();
        return id;
    }

    /// <summary>Owner's capital paid into a box (an account line: credit capital, debit the box).</summary>
    public Task<Guid> FundBoxAsync(decimal amount, string date, Guid? box = null) => PostVoucherAsync("receipts", new
    {
        documentDate = date, treasuryAccountId = box ?? CashBox, description = "رأس مال",
        lines = new[] { new { kind = "Account", amount, accountId = Bp.Account("310101") } },
    });

    public async Task AssertBalancesAsync(string asOf, params (string Code, decimal Expected)[] balances)
    {
        foreach (var (code, expected) in balances)
        {
            Assert.True(expected == await Gl.BalanceAsync(code, asOf), $"{code} at {asOf}: expected {expected}, got {await Gl.BalanceAsync(code, asOf)}");
        }
    }

    public async Task<decimal> CustomerBalanceAsync(Guid partnerId) =>
        (await Owner.GetAsync($"/api/partners/{partnerId}/balance?companyId={CompanyId}&role=Customer").OkJson()).GetProperty("balanceBase").GetDecimal();

    public Task RateAsync(string currency, string date, decimal rate) =>
        Owner.PutJson("/api/accounting/rates", new { companyId = CompanyId, currencyCode = currency, date, rate }).OkJsonOrEmpty();

    /// <summary>A new leaf account of the chart under a group, optionally fixed to a currency; returns its id.</summary>
    public async Task<Guid> GlAccountAsync(string code, string parentCode, string name, string? currency = null)
    {
        var id = (await Owner.PostJson("/api/accounting/accounts", new
        {
            companyId = CompanyId, code, nameAr = name, nameEn = name, parentId = Bp.Account(parentCode), type = "Asset", currencyCode = currency,
        }).OkJson()).GetProperty("id").GetGuid();
        ((Dictionary<string, Guid>)Gl.Accounts)[code] = id;
        return id;
    }

    public async Task<Guid> TreasuryAccountAsync(string kind, string code, Guid glAccountId, string? currency, string? bankName = null) =>
        (await Owner.PostJson("/api/treasury/accounts", new { kind, code, nameAr = code, nameEn = code, branchId = BranchId, currencyCode = currency, glAccountId, bankName })
            .OkJson()).GetProperty("id").GetGuid();
}
