using System.Net.Http.Headers;
using System.Text.Json;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Partners.Application;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.SharedKernel;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P6: partners and their subledger on real SQL Server. No business documents exist yet, so the tests post documents
/// through the subledger contract the way P7, P11 and P12 will (<see cref="Bp.PostAsync"/>).
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class PartnersTests(ApiHostFixture host)
{
    private const string Settlements = "/api/partners/settlements";
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Partners_are_checked_per_country_warn_on_duplicates_and_are_found_by_search_lists_and_import()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;

        // Egyptian tax registration numbers have 9 digits; dashes and Arabic digits are fine.
        var bad = await owner.PostJson("/api/partners", new { nameAr = "شركة", type = "Business", roles = new[] { new { role = "Customer" } }, taxNumber = "12345" });
        var problem = await bad.Json();
        Assert.Equal(400, (int)bad.StatusCode);
        Assert.Equal("BP_INVALID_TAX_NUMBER", problem.GetProperty("errors").GetProperty("taxNumber")[0].GetString());
        await owner.PostJson("/api/partners", new { nameAr = "بلا دور", type = "Business", roles = Array.Empty<object>() }).ExpectError(400, "VALIDATION_FAILED");

        var groups = await owner.GetAsync("/api/partners/groups").OkJson();
        var general = Assert.Single(groups.EnumerateArray());
        Assert.Equal("GENERAL", general.GetProperty("code").GetString());
        var terms = await owner.GetAsync("/api/partners/payment-terms").OkJson();
        var net30 = terms.EnumerateArray().Single(t => t.GetProperty("code").GetString() == "NET30").GetProperty("id").GetGuid();

        var first = await owner.PostJson("/api/partners", new
        {
            nameAr = "شركة الأمل للتجارة", nameEn = "Al Amal Trading", type = "Business", roles = new[] { new { role = "Customer" }, new { role = "Vendor" } },
            taxNumber = "١٢٣-٤٥٦-٧٨٩", commercialRegistration = "55123", mobile = "01012345678", email = "amal@example.com", region = "القاهرة",
            partnerGroupId = general.GetProperty("id").GetGuid(), paymentTermId = net30,
            addresses = new[] { new { kind = "Billing", street = "شارع التحرير", buildingNumber = "12", city = "الدقي", governorate = "الجيزة", isDefault = true } },
            contacts = new[] { new { name = "منى", jobTitle = "محاسبة", mobile = "01198765432", isPrimary = true } },
            bankAccounts = new[] { new { bankName = "البنك الأهلي", iban = "EG38 0019 0005 0000 0000 2631 8000 2", currencyCode = "EGP", isDefault = true } },
        }).OkJson();
        Assert.Equal("P-00001", first.GetProperty("code").GetString());
        Assert.Equal("123456789", first.GetProperty("taxNumber").GetString());
        Assert.True(first.GetProperty("isCustomer").GetBoolean() && first.GetProperty("isVendor").GetBoolean());
        Assert.Empty(first.GetProperty("warnings").EnumerateArray());
        var firstId = first.GetProperty("id").GetGuid();

        // Same tax number and the same mobile written another way: saved, with warnings.
        var check = await owner.PostJson("/api/partners/check", new { type = "Business", taxNumber = "123456789", mobile = "+20 101 234 5678" }).OkJson();
        Assert.Equal(2, check.GetProperty("duplicates").GetArrayLength());
        var second = await owner.PostJson("/api/partners", new
        {
            code = "C-200", nameAr = "الامل فرع اسكندرية", type = "Business", roles = new[] { new { role = "Customer" } }, taxNumber = "123456789",
            phone = "+20 101 234 5678",
        }).OkJson();
        var warnings = second.GetProperty("warnings").EnumerateArray().ToList();
        Assert.Contains(warnings, w => w.GetProperty("field").GetString() == "taxNumber" && w.GetProperty("partnerId").GetGuid() == firstId);
        Assert.Contains(warnings, w => w.GetProperty("field").GetString() == "phone" && w.GetProperty("partnerId").GetGuid() == firstId);
        await owner.PostJson("/api/partners", new { code = "C-200", nameAr = "مكرر", type = "Business", roles = new[] { new { role = "Customer" } } })
            .ExpectError(409, "DUPLICATE_CODE");

        // Saudi VAT numbers: 15 digits starting and ending with 3.
        await owner.PostJson("/api/partners", new { nameAr = "مؤسسة", type = "Business", country = "SA", roles = new[] { new { role = "Vendor" } }, taxNumber = "300000000000001" })
            .ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson("/api/partners", new { nameAr = "مؤسسة الرياض", type = "Business", country = "SA", roles = new[] { new { role = "Vendor" } }, taxNumber = "300000000000003" })
            .OkJson();

        // Search ignores hamza forms and matches phones in any format.
        var search = await owner.GetAsync($"/api/search?q={Uri.EscapeDataString("الامل")}").OkJson();
        var hits = search.EnumerateArray().Single(g => g.GetProperty("key").GetString() == "bp.partners").GetProperty("hits");
        Assert.Equal(2, hits.GetArrayLength());
        var byPhone = await owner.GetAsync($"/api/partners/lookup?q={Uri.EscapeDataString("0101 234 5678")}").OkJson();
        Assert.Equal(2, byPhone.GetArrayLength());
        Assert.Single((await owner.GetAsync("/api/partners/lookup?q=123456&role=Vendor").OkJson()).EnumerateArray());

        // Lists with custom fields, group-by and export.
        await owner.PostJson("/api/custom-fields", new
        {
            entityType = "bp.partner", key = "segment", labelAr = "الشريحة", labelEn = "Segment", type = "Text", options = Array.Empty<object>(),
            isRequired = false, showInList = true, showInPrint = false, showInFilters = true, sortOrder = 1,
        }).OkJson();
        await owner.PutJson($"/api/custom-fields/values/bp.partner/{firstId}", new { segment = "جملة" }).OkJsonOrEmpty();
        var list = await owner.PostJson("/api/lists/bp.partners/query", new { includeCustomFields = true, groupBy = "isVendor" }).OkJson();
        Assert.Equal(3, list.GetProperty("total").GetInt32());
        Assert.Equal(2, list.GetProperty("groups").GetArrayLength());
        Assert.Contains(list.GetProperty("items").EnumerateArray(), r => r.TryGetProperty("cf.segment", out var s) && s.GetString() == "جملة");
        var export = await owner.PostJson("/api/lists/bp.partners/export?format=xlsx", new { });
        await export.EnsureOk();

        // Updating keeps the children by id; removing a role is fine while it has no entries.
        var detail = await owner.GetAsync($"/api/partners/{firstId}").OkJson();
        var addressId = detail.GetProperty("addresses")[0].GetProperty("id").GetGuid();
        var updated = await owner.PutJson($"/api/partners/{firstId}", new
        {
            nameAr = "شركة الأمل للتجارة", nameEn = "Al Amal Trading Co.", type = "Business", roles = new[] { new { role = "Customer" } }, taxNumber = "123456789",
            mobile = "01012345678", addresses = new[] { new { id = addressId, kind = "Billing", street = "شارع التحرير", city = "الدقي", governorate = "الجيزة", isDefault = true } },
            rowVersion = detail.GetProperty("rowVersion").GetString(),
        }).OkJson();
        Assert.False(updated.GetProperty("isVendor").GetBoolean());
        Assert.Equal(addressId, updated.GetProperty("addresses")[0].GetProperty("id").GetGuid());
        Assert.Empty(updated.GetProperty("bankAccounts").EnumerateArray());

        // A partner with ledger entries cannot be deleted; one without goes to the recycle bin and comes back.
        await bp.PostAsync(firstId, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-11-01");
        await owner.DeleteAsync($"/api/partners/{firstId}").ExpectError(409, "BP_PARTNER_HAS_ENTRIES");
        await owner.PutJson($"/api/partners/{firstId}", new { nameAr = "شركة الأمل للتجارة", type = "Business", roles = new[] { new { role = "Vendor" } } })
            .ExpectError(409, "BP_ROLE_HAS_ENTRIES");
        var secondId = second.GetProperty("id").GetGuid();
        await (await owner.DeleteAsync($"/api/partners/{secondId}")).EnsureOk();
        await owner.GetAsync($"/api/partners/{secondId}").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == secondId);
        await owner.PostJson($"/api/recycle-bin/bp.partner/{secondId}/restore").OkJsonOrEmpty();
        await owner.GetAsync($"/api/partners/{secondId}").OkJson();

        // Partners from Excel, with the same format checks.
        var badFile = Workbook(["Arabic name", "Role", "Tax number"], ["مورد جديد", "vendor", "12"]);
        var badJob = (await Upload(owner, "bp.partners", badFile).OkJson()).GetProperty("id").GetGuid();
        var validation = await owner.PostJson($"/api/imports/jobs/{badJob}/validate").OkJson();
        Assert.Contains(validation.GetProperty("errors").EnumerateArray(), e => e.GetProperty("code").GetString() == "BP_INVALID_TAX_NUMBER");
        var file = Workbook(["Code", "Arabic name", "English name", "Role", "Type", "Mobile", "Group code", "Payment terms code"],
            ["V-100", "مورد الخامات", "Raw materials", "vendor", "business", "01055555555", "GENERAL", "NET60"],
            ["C-300", "أحمد علي", "Ahmed Ali", "both", "person", "01066666666", "", ""]);
        var job = (await Upload(owner, "bp.partners", file).OkJson()).GetProperty("id").GetGuid();
        Assert.Equal(2, (await owner.PostJson($"/api/imports/jobs/{job}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var imported = await owner.GetAsync("/api/partners/lookup?q=V-100").OkJson();
        Assert.True(Assert.Single(imported.EnumerateArray()).GetProperty("isVendor").GetBoolean());

        // The posting setup lists the partner groups by name and refuses unknown ones.
        var postingGroups = await owner.GetAsync("/api/accounting/posting-setup/groups").OkJson();
        Assert.Contains(postingGroups.GetProperty("partnerGroups").EnumerateArray(), g => g.GetProperty("code").GetString() == "GENERAL");
        await owner.PutJson("/api/accounting/posting-setup", new { companyId = bp.CompanyId, purpose = "receivable", accountId = bp.Account("120301"), partnerGroupId = Guid.NewGuid() })
            .ExpectError(400, "VALIDATION_FAILED");
    }

    [Fact]
    public async Task A_partial_payment_and_a_multi_invoice_match_settle_the_invoices_and_the_ledger_follows()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var customer = await bp.PartnerAsync("عميل التسويات", "Customer");
        var a = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1000m, "2026-10-01", number: "INV-A");
        var b = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 600m, "2026-10-05", number: "INV-B");
        Assert.Equal(new DateOnly(2026, 10, 1), a.DueDate); // no terms: due on the document date
        Assert.Equal(1600m, await bp.Gl.BalanceAsync("120301", "2026-12-31"));

        // One receipt pays invoice A in full and B in part (one-to-many).
        var r1 = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 1200m, "2026-10-10", number: "RCT-1");
        var settlement = await owner.PostJson(Settlements, new
        {
            date = "2026-10-10", allocations = new object[] { new { entryId = a.Id, amount = 1000m }, new { entryId = b.Id, amount = 200m }, new { entryId = r1.Id, amount = 1200m } },
        }).OkJson();
        Assert.Equal(1200m, settlement.GetProperty("amount").GetDecimal());
        Assert.Equal(JsonValueKind.Null, settlement.GetProperty("journalEntryId").ValueKind); // same account, base currency: nothing to post
        var open = await bp.OpenItemsAsync(customer);
        var left = Assert.Single(open);
        Assert.Equal(b.Id, left.GetProperty("id").GetGuid());
        Assert.Equal(400m, left.GetProperty("remaining").GetDecimal());

        // A second, partial receipt applies itself to the oldest open invoice.
        var r2 = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 300m, "2026-10-12", number: "RCT-2");
        var auto = await owner.PostJson($"{Settlements}/auto-apply", new { entryId = r2.Id, date = "2026-10-12" }).OkJson();
        Assert.Equal(300m, auto.GetProperty("amount").GetDecimal());
        Assert.Equal(100m, Assert.Single(await bp.OpenItemsAsync(customer)).GetProperty("remaining").GetDecimal());
        Assert.Equal(204, (int)(await owner.PostJson($"{Settlements}/auto-apply", new { entryId = r2.Id, date = "2026-10-12" })).StatusCode);

        // Over-applying, mixing partners and settling before an item's date are refused.
        var other = await bp.PartnerAsync("عميل آخر", "Customer");
        var foreign = await bp.PostAsync(other, PartnerRole.Customer, PartnerEntryKind.Payment, 50m, "2026-10-12");
        await owner.PostJson(Settlements, new { date = "2026-10-12", allocations = new object[] { new { entryId = b.Id, amount = 50m }, new { entryId = foreign.Id, amount = 50m } } })
            .ExpectError(400, "BP_MIXED_SETTLEMENT");
        var r3 = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 500m, "2026-10-20");
        await owner.PostJson(Settlements, new { date = "2026-10-20", allocations = new object[] { new { entryId = b.Id, amount = 150m }, new { entryId = r3.Id, amount = 150m } } })
            .ExpectError(409, "BP_OVER_APPLIED");
        await owner.PostJson(Settlements, new { date = "2026-10-15", allocations = new object[] { new { entryId = b.Id, amount = 100m }, new { entryId = r3.Id, amount = 100m } } })
            .ExpectError(400, "BP_SETTLEMENT_DATE");

        // Many-to-many: two invoices against two receipts in one match.
        var x = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 500m, "2026-10-21");
        var y = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 700m, "2026-10-22");
        var p = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 900m, "2026-10-23");
        var many = await owner.PostJson(Settlements, new
        {
            date = "2026-10-25",
            allocations = new object[]
            {
                new { entryId = b.Id, amount = 100m }, new { entryId = x.Id, amount = 500m }, new { entryId = y.Id, amount = 700m },
                new { entryId = r3.Id, amount = 400m }, new { entryId = p.Id, amount = 900m },
            },
        }).OkJson();
        Assert.Equal(1300m, many.GetProperty("amount").GetDecimal());
        var remaining = await bp.OpenItemsAsync(customer);
        Assert.Equal(-100m, Assert.Single(remaining).GetProperty("remaining").GetDecimal()); // 100 of receipt 3 is still unapplied

        // The subledger is the sum of its items, and it equals the control account at every date.
        var balance = await owner.GetAsync($"/api/partners/{customer}/balance?companyId={bp.CompanyId}&role=Customer").OkJson();
        Assert.Equal(-100m, balance.GetProperty("balanceBase").GetDecimal());
        var asOfOctober11 = await owner.GetAsync($"/api/partners/{customer}/balance?companyId={bp.CompanyId}&role=Customer&asOf=2026-10-11").OkJson();
        Assert.Equal(400m, asOfOctober11.GetProperty("balanceBase").GetDecimal());
        Assert.Equal(-100m - 50m, await bp.Gl.BalanceAsync("120301", "2026-12-31"));
        await bp.AssertReconciledAsync("2026-10-11");
        await bp.AssertReconciledAsync("2026-12-31");

        var settlements = await owner.PostJson("/api/lists/bp.settlements/query", new { }).OkJson();
        Assert.Equal(3, settlements.GetProperty("total").GetInt32());
        var detail = await owner.GetAsync($"/api/partners/ledger-entries/{b.Id}").OkJson();
        Assert.Equal(3, detail.GetProperty("settlements").GetArrayLength());
    }

    [Fact]
    public async Task An_advance_stays_unapplied_until_it_is_matched_and_then_moves_to_the_receivable()
    {
        var bp = await Bp.SetupAsync(Factory);
        var customer = await bp.PartnerAsync("عميل الدفعة المقدمة", "Customer");
        var advance = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Advance, 1000m, "2026-11-01", number: "ADV-1");
        Assert.Equal(bp.Account("220201"), advance.AccountId);
        Assert.Equal(-1000m, await bp.Gl.BalanceAsync("220201", "2026-11-30"));

        // Unapplied: it shows apart from the aging buckets, and suggestions have nothing to match yet.
        var aging = await bp.Owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-05").OkJson();
        var row = Assert.Single(aging.GetProperty("rows").EnumerateArray());
        Assert.Equal(-1000m, row.GetProperty("advances").GetDecimal());
        Assert.Equal(0m, row.GetProperty("total").GetDecimal());
        var none = await bp.Owner.PostJson($"{Settlements}/suggest", new { companyId = bp.CompanyId, partnerId = customer, role = "Customer", currencyCode = "EGP" }).OkJson();
        Assert.Empty(none.GetProperty("matches").EnumerateArray());

        var invoice = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1140m, "2026-11-10", number: "INV-1");
        var suggestion = await bp.Owner.PostJson($"{Settlements}/suggest", new { companyId = bp.CompanyId, partnerId = customer, role = "Customer", currencyCode = "EGP" }).OkJson();
        var match = Assert.Single(suggestion.GetProperty("matches").EnumerateArray());
        Assert.Equal(1000m, match.GetProperty("amount").GetDecimal());
        var settled = await bp.Owner.PostJson(Settlements, new { date = "2026-11-10", allocations = suggestion.GetProperty("allocations") }).OkJson();

        // Matching moved the advance from its own account to the receivable: a System entry with the settlement as source.
        Assert.NotEqual(JsonValueKind.Null, settled.GetProperty("journalEntryId").ValueKind);
        Assert.Equal(0m, await bp.Gl.BalanceAsync("220201", "2026-11-30"));
        Assert.Equal(140m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));
        var entries = await bp.Owner.GetAsync($"/api/accounting/entries?sourceType=bp.settlement&sourceId={settled.GetProperty("id").GetGuid()}").OkJson();
        Assert.Single(entries.EnumerateArray());
        Assert.Equal(140m, Assert.Single(await bp.OpenItemsAsync(customer)).GetProperty("remaining").GetDecimal());
        Assert.Equal(invoice.Id, Assert.Single(await bp.OpenItemsAsync(customer)).GetProperty("id").GetGuid());
        await bp.AssertReconciledAsync("2026-11-30");
        await bp.AssertReconciledAsync("2026-11-05");
        await bp.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task A_foreign_currency_settlement_posts_the_realized_gain_or_loss_and_unapplying_reverses_it()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var customer = await bp.PartnerAsync("عميل بالدولار", "Customer");
        var vendor = await bp.PartnerAsync("مورد بالدولار", "Vendor");

        // A receivable of USD 100 booked at 50 and collected at 52: a realized gain of 200.
        var invoice = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-11-01", "USD", 50m);
        var receipt = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 100m, "2026-11-15", "USD", 52m);
        Assert.Equal(-200m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));
        var gain = await owner.PostJson(Settlements, new
        {
            date = "2026-11-15", allocations = new object[] { new { entryId = invoice.Id, amount = 100m }, new { entryId = receipt.Id, amount = 100m } },
        }).OkJson();
        Assert.Equal(200m, gain.GetProperty("fxDifference").GetDecimal());
        Assert.Equal(-200m, await bp.Gl.BalanceAsync("420101", "2026-11-30"));
        Assert.Equal(0m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));
        Assert.Empty(await bp.OpenItemsAsync(customer));
        await bp.AssertReconciledAsync("2026-11-30");

        // A payable of USD 100 booked at 50 and paid at 52: a realized loss of 200, settled in part first.
        var bill = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 100m, "2026-11-02", "USD", 50m);
        var payment = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Payment, 40m, "2026-11-16", "USD", 52m);
        var loss = await owner.PostJson(Settlements, new
        {
            date = "2026-11-16", allocations = new object[] { new { entryId = bill.Id, amount = 40m }, new { entryId = payment.Id, amount = 40m } },
        }).OkJson();
        Assert.Equal(-80m, loss.GetProperty("fxDifference").GetDecimal());
        Assert.Equal(80m, await bp.Gl.BalanceAsync("540101", "2026-11-30"));
        var open = Assert.Single(await bp.OpenItemsAsync(vendor, "Vendor"));
        Assert.Equal(-60m, open.GetProperty("remaining").GetDecimal());
        Assert.Equal(-3000m, open.GetProperty("remainingBase").GetDecimal());
        await bp.AssertReconciledAsync("2026-11-30");

        // Unapplying puts both items back and reverses the FX entry on the unapply date.
        var unapplied = await owner.PostJson($"{Settlements}/{gain.GetProperty("id").GetGuid()}/unapply", new { date = "2026-11-20", reason = "Wrong invoice" }).OkJson();
        Assert.Equal("Unapplied", unapplied.GetProperty("status").GetString());
        Assert.Equal(0m, await bp.Gl.BalanceAsync("420101", "2026-11-30"));
        Assert.Equal(-200m, await bp.Gl.BalanceAsync("420101", "2026-11-19"));
        Assert.Equal(-200m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));
        Assert.Equal(2, (await bp.OpenItemsAsync(customer)).Count);
        Assert.Empty(await bp.OpenItemsAsync(customer, asOf: "2026-11-17")); // history keeps the match while it was applied
        await owner.PostJson($"{Settlements}/{gain.GetProperty("id").GetGuid()}/unapply", new { date = "2026-11-21" }).ExpectError(409, "BP_ALREADY_UNAPPLIED");
        await owner.PostJson(Settlements, new { date = "2026-11-19", allocations = new object[] { new { entryId = invoice.Id, amount = 100m }, new { entryId = receipt.Id, amount = 100m } } })
            .ExpectError(400, "BP_SETTLEMENT_DATE");
        await bp.AssertReconciledAsync("2026-11-17");
        await bp.AssertReconciledAsync("2026-11-30");

        // The open foreign items feed the period-end revaluation, reversed the next day.
        await owner.PutJson("/api/accounting/rates", new { companyId = bp.CompanyId, currencyCode = "USD", date = "2026-11-30", rate = 55m }).OkJson();
        var preview = await owner.PostJson("/api/accounting/fx-revaluations/preview", new { companyId = bp.CompanyId, date = "2026-11-30" }).OkJson();
        Assert.True(preview.GetProperty("lines").GetArrayLength() >= 2);
        await owner.PostJson("/api/accounting/fx-revaluations", new { companyId = bp.CompanyId, date = "2026-11-30" }).OkJson();
        var reconciliation = await bp.ReconciliationAsync("2026-11-30");
        var receivable = reconciliation.GetProperty("accounts").EnumerateArray().Single(r => r.GetProperty("accountCode").GetString() == "120301");
        Assert.NotEqual(0m, receivable.GetProperty("revaluation").GetDecimal());
        Assert.Equal(0m, receivable.GetProperty("difference").GetDecimal());
        await bp.AssertReconciledAsync("2026-12-01");
        await bp.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Aging_buckets_by_due_date_and_reconciles_with_the_receivable_and_payable_control_accounts()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var terms = await owner.GetAsync("/api/partners/payment-terms").OkJson();
        var net30 = terms.EnumerateArray().Single(t => t.GetProperty("code").GetString() == "NET30").GetProperty("id").GetGuid();
        var c1 = await bp.PartnerAsync("عميل أول", "Customer");
        var c2 = await bp.PartnerAsync("عميل ثان", "Customer");
        var v1 = await bp.PartnerAsync("مورد أول", "Vendor");

        // Due dates come from the terms: 30 days after the document date.
        var termed = await bp.PostAsync(c1, PartnerRole.Customer, PartnerEntryKind.Invoice, 1000m, "2026-10-01", paymentTermId: net30);
        Assert.Equal(new DateOnly(2026, 10, 31), termed.DueDate);
        await bp.PostAsync(c1, PartnerRole.Customer, PartnerEntryKind.Invoice, 2000m, "2026-08-01", due: "2026-08-01"); // 113 days at Nov 22
        await bp.PostAsync(c1, PartnerRole.Customer, PartnerEntryKind.Invoice, 300m, "2026-11-20", due: "2026-12-20"); // not due
        await bp.PostAsync(c2, PartnerRole.Customer, PartnerEntryKind.Invoice, 500m, "2026-09-01", due: "2026-09-10"); // 73 days
        var receipt = await bp.PostAsync(c2, PartnerRole.Customer, PartnerEntryKind.Payment, 200m, "2026-11-01"); // unapplied, 21 days
        await bp.PostAsync(c2, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-08-15", "USD", 48m, due: "2026-09-20"); // 63 days
        await bp.PostAsync(v1, PartnerRole.Vendor, PartnerEntryKind.Invoice, 700m, "2026-10-10", due: "2026-10-10"); // 43 days
        await bp.PostAsync(v1, PartnerRole.Vendor, PartnerEntryKind.Advance, 100m, "2026-10-12");

        var aging = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-22").OkJson();
        var first = aging.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("partnerId").GetGuid() == c1);
        Assert.Equal(300m, first.GetProperty("notDue").GetDecimal());
        Assert.Equal(1000m, first.GetProperty("days0To30").GetDecimal());
        Assert.Equal(2000m, first.GetProperty("over90").GetDecimal());
        var second = aging.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("partnerId").GetGuid() == c2);
        Assert.Equal(-200m, second.GetProperty("days0To30").GetDecimal());
        Assert.Equal(500m + 4800m, second.GetProperty("days61To90").GetDecimal());
        var totals = aging.GetProperty("totals");
        Assert.Equal(1000m + 2000m + 300m + 500m - 200m + 4800m, totals.GetProperty("total").GetDecimal());
        Assert.Equal(totals.GetProperty("total").GetDecimal(), await bp.Gl.BalanceAsync("120301", "2026-11-22"));

        // In the item currency, and per currency.
        var usd = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-22&currency=USD").OkJson();
        Assert.Equal(100m, usd.GetProperty("totals").GetProperty("days61To90").GetDecimal());
        var byCurrency = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-22&groupBy=Currency").OkJson();
        Assert.Equal(2, byCurrency.GetProperty("rows").GetArrayLength());
        var byGroup = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-22&groupBy=Group").OkJson();
        Assert.Single(byGroup.GetProperty("rows").EnumerateArray());

        // Vendors age what the company owes, as positive amounts; the advance stands apart.
        var payables = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Vendor&asOf=2026-11-22").OkJson();
        Assert.Equal(700m, payables.GetProperty("totals").GetProperty("days31To60").GetDecimal());
        Assert.Equal(-100m, payables.GetProperty("totals").GetProperty("advances").GetDecimal());
        Assert.Equal(-700m, await bp.Gl.BalanceAsync("220101", "2026-11-22"));

        // As of an earlier date the aging and the ledger agree too.
        var october = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-10-15").OkJson();
        Assert.Equal(await bp.Gl.BalanceAsync("120301", "2026-10-15"), october.GetProperty("totals").GetProperty("total").GetDecimal());

        var reconciliation = await bp.AssertReconciledAsync("2026-11-22");
        Assert.Contains(reconciliation.GetProperty("accounts").EnumerateArray(), r => r.GetProperty("accountCode").GetString() == "220101");
        Assert.Contains(reconciliation.GetProperty("accounts").EnumerateArray(), r => r.GetProperty("accountCode").GetString() == "120502");
        await bp.AssertReconciledAsync("2026-09-01");

        // A posting to the control account that skips the subledger shows as a difference, down to the partner.
        await bp.Gl.PostSystemAsync(Guid.NewGuid(), "2026-11-21", "EGP", 1m,
            bp.Gl.Line("120301", 75m, 0m) with { PartnerId = c1 }, bp.Gl.Line("410101", 0m, 75m));
        var broken = await bp.ReconciliationAsync("2026-11-22");
        Assert.False(broken.GetProperty("isReconciled").GetBoolean());
        var row = broken.GetProperty("accounts").EnumerateArray().Single(r => r.GetProperty("accountCode").GetString() == "120301");
        Assert.Equal(75m, row.GetProperty("difference").GetDecimal());
        var difference = Assert.Single(broken.GetProperty("differences").EnumerateArray());
        Assert.Equal(c1, difference.GetProperty("partnerId").GetGuid());

        // The reports export to Excel and PDF.
        foreach (var url in new[] { "aging/export?role=Customer&format=xlsx", "aging/export?role=Vendor&format=pdf&lang=en", "reconciliation/export?format=pdf" })
        {
            var file = await owner.GetAsync($"/api/partners/reports/{url}&companyId={bp.CompanyId}&asOf=2026-11-22");
            await file.EnsureOk();
            Assert.True((await file.Content.ReadAsByteArrayAsync()).Length > 100);
        }

        Assert.Equal(-200m, receipt.Amount);
    }

    [Fact]
    public async Task Opening_balances_import_creates_the_open_items_and_a_system_opening_entry()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var customer = (await owner.PostJson("/api/partners", new { code = "C-1", nameAr = "عميل افتتاحي", type = "Business", roles = new[] { new { role = "Customer" } } }).OkJson())
            .GetProperty("id").GetGuid();
        var vendor = (await owner.PostJson("/api/partners", new { code = "V-1", nameAr = "مورد افتتاحي", type = "Business", roles = new[] { new { role = "Vendor" } } }).OkJson())
            .GetProperty("id").GetGuid();
        string[] headers = ["Opening date", "Branch code", "Partner code", "Ledger", "Document kind", "Document number", "Document date", "Due date", "Open amount", "Currency", "Exchange rate"];

        var bad = Workbook(headers, ["2026-01-01", "MAIN", "NOPE", "", "", "X-1", "", "", "10", "", ""], ["2026-01-01", "MAIN", "V-1", "customer", "", "X-2", "", "", "10", "", ""],
            ["2026-01-01", "MAIN", "C-1", "", "", "X-3", "", "", "10", "USD", ""]);
        var badJob = (await Upload(owner, "bp.openingBalances", bad).OkJson()).GetProperty("id").GetGuid();
        var errors = (await owner.PostJson($"/api/imports/jobs/{badJob}/validate").OkJson()).GetProperty("errors").EnumerateArray().ToList();
        Assert.Contains(errors, e => e.GetProperty("rowNumber").GetInt32() == 2 && e.GetProperty("code").GetString() == "BP_PARTNER_NOT_FOUND");
        Assert.Contains(errors, e => e.GetProperty("rowNumber").GetInt32() == 3 && e.GetProperty("code").GetString() == "BP_ROLE_MISSING");
        Assert.Contains(errors, e => e.GetProperty("rowNumber").GetInt32() == 4 && e.GetProperty("code").GetString() == "GL_RATE_MISSING");

        var file = Workbook(headers,
            ["2026-01-01", "MAIN", "C-1", "", "invoice", "INV-2025-045", "2025-11-15", "2025-12-15", "15000", "", ""],
            ["2026-01-01", "MAIN", "C-1", "", "advance", "ADV-2025-002", "2025-12-20", "", "500", "", ""],
            ["2026-01-01", "MAIN", "V-1", "", "فاتورة", "BILL-77", "2025-12-01", "2026-01-30", "1000", "USD", "48"]);
        var job = (await Upload(owner, "bp.openingBalances", file).OkJson()).GetProperty("id").GetGuid();
        Assert.Equal(3, (await owner.PostJson($"/api/imports/jobs/{job}/commit").OkJson()).GetProperty("importedRows").GetInt32());

        // The items keep their documents' dates for aging; the ledger gets one System opening entry on the opening date.
        var invoice = Assert.Single(await bp.OpenItemsAsync(customer), i => i.GetProperty("kind").GetString() == "Invoice");
        Assert.Equal("2025-11-15", invoice.GetProperty("documentDate").GetString());
        Assert.Equal("2025-12-15", invoice.GetProperty("dueDate").GetString());
        Assert.Equal("2026-01-01", invoice.GetProperty("date").GetString());
        var bill = Assert.Single(await bp.OpenItemsAsync(vendor, "Vendor"));
        Assert.Equal(-48_000m, bill.GetProperty("amountBase").GetDecimal());
        Assert.Equal(15_000m, await bp.Gl.BalanceAsync("120301", "2026-01-01"));
        Assert.Equal(-500m, await bp.Gl.BalanceAsync("220201", "2026-01-01"));
        Assert.Equal(-48_000m, await bp.Gl.BalanceAsync("220101", "2026-01-01"));
        Assert.Equal(48_000m - 15_000m + 500m, await bp.Gl.BalanceAsync("320103", "2026-01-01"));
        var source = invoice.GetProperty("sourceId").GetGuid();
        var entry = Assert.Single((await owner.GetAsync($"/api/accounting/entries?sourceType=bp.openingBalance&sourceId={source}").OkJson()).EnumerateArray());
        Assert.Equal("Opening", entry.GetProperty("kind").GetString());
        await bp.AssertReconciledAsync("2026-01-01");
        await bp.AssertReconciledAsync("2025-12-31");

        var aging = await owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-01-01").OkJson();
        Assert.Equal(15_000m, aging.GetProperty("totals").GetProperty("days0To30").GetDecimal());
        Assert.Equal(-500m, aging.GetProperty("totals").GetProperty("advances").GetDecimal());
    }

    [Fact]
    public async Task The_statement_shows_opening_movements_and_running_balance_prints_as_pdf_and_goes_out_by_email()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var customer = (await owner.PostJson("/api/partners", new
        {
            nameAr = "عميل الكشف", nameEn = "Statement customer", type = "Business", roles = new[] { new { role = "Customer" } }, email = "statements@customer.test",
        }).OkJson()).GetProperty("id").GetGuid();
        await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1000m, "2026-09-15", number: "INV-9");
        var invoice = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-10-05", "USD", 50m, number: "INV-10");
        var receipt = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 100m, "2026-10-20", "USD", 51m, number: "RCT-10");
        await bp.Owner.PostJson(Settlements, new { date = "2026-10-20", allocations = new object[] { new { entryId = invoice.Id, amount = 100m }, new { entryId = receipt.Id, amount = 100m } } })
            .OkJson();
        await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.CreditNote, 200m, "2026-10-25", number: "CN-1");

        var url = $"/api/partners/{customer}/statement?companyId={bp.CompanyId}&role=Customer&from=2026-10-01&to=2026-10-31";
        var statement = await owner.GetAsync(url).OkJson();
        Assert.Equal(1000m, statement.GetProperty("openingBalance").GetDecimal());
        var lines = statement.GetProperty("lines").EnumerateArray().ToList();
        Assert.Equal(["INV-10", "RCT-10", "STL-1", "CN-1"], lines.Select(l => l.GetProperty("sourceNumber").GetString()));
        Assert.Equal(6000m, lines[0].GetProperty("balance").GetDecimal());
        Assert.Equal(900m, lines[1].GetProperty("balance").GetDecimal());
        Assert.Equal(100m, lines[2].GetProperty("debit").GetDecimal()); // the realized gain of the settlement
        Assert.Equal(800m, statement.GetProperty("closingBalance").GetDecimal());
        var balance = await owner.GetAsync($"/api/partners/{customer}/balance?companyId={bp.CompanyId}&role=Customer&asOf=2026-10-31").OkJson();
        Assert.Equal(statement.GetProperty("closingBalance").GetDecimal(), balance.GetProperty("balanceBase").GetDecimal());

        // In the partner's currency only that currency's movements show.
        var usd = await owner.GetAsync(url + "&currency=USD").OkJson();
        Assert.Equal(0m, usd.GetProperty("openingBalance").GetDecimal());
        Assert.Equal(2, usd.GetProperty("lines").GetArrayLength());
        Assert.Equal(0m, usd.GetProperty("closingBalance").GetDecimal());

        var pdf = await owner.GetAsync($"/api/partners/{customer}/statement/pdf?companyId={bp.CompanyId}&role=Customer&from=2026-10-01&to=2026-10-31");
        await pdf.EnsureOk();
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);
        Assert.StartsWith("%PDF", System.Text.Encoding.ASCII.GetString((await pdf.Content.ReadAsByteArrayAsync())[..4]));
        var excel = await owner.GetAsync($"/api/partners/{customer}/statement/export?companyId={bp.CompanyId}&role=Customer&format=xlsx&lang=en");
        await excel.EnsureOk();
        Assert.Contains(((await owner.GetAsync("/api/print-templates?documentType=bp.statement").OkJson())).EnumerateArray(), t => t.GetProperty("isDefault").GetBoolean());

        await owner.PostJson($"/api/partners/{customer}/statement/email", new
        {
            companyId = bp.CompanyId, role = "Customer", from = "2026-10-01", to = "2026-10-31", cc = new[] { "accounts@company.test" }, message = "مرفق كشف الحساب",
        }).OkJsonOrEmpty();
        var email = Factory.Emails.Last("statements@customer.test");
        var attachment = Assert.Single(email.Attachments!);
        Assert.Equal("application/pdf", attachment.ContentType);
        Assert.Contains("accounts@company.test", email.Cc!);
        var timeline = await owner.GetAsync($"/api/timeline/bp.partner/{customer}").OkJson();
        Assert.Contains(timeline.EnumerateArray(), e => e.GetProperty("body").GetString() == "statementEmailed");

        var silent = await bp.PartnerAsync("بلا بريد", "Customer");
        await owner.PostJson($"/api/partners/{silent}/statement/email", new { companyId = bp.CompanyId, role = "Customer" }).ExpectError(400, "VALIDATION_FAILED");
    }

    [Fact]
    public async Task The_overdue_invoice_alert_runs_daily_and_tells_each_invoice_once()
    {
        var bp = await Bp.SetupAsync(Factory);
        var customer = await bp.PartnerAsync("عميل متأخر", "Customer");
        var vendor = await bp.PartnerAsync("مورد مستحق", "Vendor");
        await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 500m, "2026-10-01", due: "2026-10-31", number: "INV-LATE-1");
        await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 250m, "2026-10-05", due: "2026-11-04", number: "INV-LATE-2");
        await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 900m, "2026-11-20", due: "2026-12-20", number: "INV-NOT-YET");
        var paid = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-09-01", due: "2026-09-01");
        var receipt = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 100m, "2026-09-02");
        await bp.Owner.PostJson(Settlements, new { date = "2026-09-02", allocations = new object[] { new { entryId = paid.Id, amount = 100m }, new { entryId = receipt.Id, amount = 100m } } })
            .OkJson();
        await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 300m, "2026-10-01", due: "2026-10-15", number: "BILL-DUE");

        var before = Factory.Emails.Sent.Count(m => m.To.Contains(bp.Tenant.OwnerEmail));
        await using var jobs = Factory.Services.CreateAsyncScope();
        var job = jobs.ServiceProvider.GetRequiredService<OverdueInvoiceJob>();
        Assert.Equal(3, await job.RunForTenantAsync(bp.Tenant.TenantId, new DateOnly(2026, 11, 22), CancellationToken.None));
        Assert.Equal(0, await job.RunForTenantAsync(bp.Tenant.TenantId, new DateOnly(2026, 11, 23), CancellationToken.None));

        var notifications = (await bp.Owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray()
            .Where(n => n.GetProperty("alertKey").GetString() == "bp.overdueInvoice").ToList();
        Assert.Equal(2, notifications.Count);
        var late = notifications.Single(n => n.GetProperty("params").GetProperty("role").GetString() == "Customer");
        Assert.Equal("2", late.GetProperty("params").GetProperty("count").GetString());
        Assert.Equal("750.00", late.GetProperty("params").GetProperty("amount").GetString());
        Assert.Equal($"/partners/{customer}?tab=ledger", late.GetProperty("link").GetString());
        Assert.Equal(before + 2, Factory.Emails.Sent.Count(m => m.To.Contains(bp.Tenant.OwnerEmail)));
    }

    [Fact]
    public async Task Installment_terms_split_an_invoice_and_cancelling_it_mirrors_every_item()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var term = await owner.PostJson("/api/partners/payment-terms", new
        {
            code = "HALF", nameAr = "نصف ونصف", nameEn = "Half and half", kind = "Installments",
            installments = new[] { new { sequence = 1, percent = 50m, days = 0 }, new { sequence = 2, percent = 50m, days = 30 } },
        }).OkJson();
        var termId = term.GetProperty("id").GetGuid();
        await owner.PostJson("/api/partners/payment-terms", new
        {
            code = "BAD", nameAr = "خطأ", nameEn = "Bad", kind = "Installments", installments = new[] { new { sequence = 1, percent = 60m, days = 0 } },
        }).ExpectError(400, "VALIDATION_FAILED");
        var schedule = await owner.GetAsync($"/api/partners/payment-terms/{termId}/schedule?date=2026-11-10&amount=1000.01&currency=EGP").OkJson();
        Assert.Equal([500.01m, 500.00m], schedule.EnumerateArray().Select(s => s.GetProperty("amount").GetDecimal()));

        // A customer group with its own receivable account (posting setup by partner group).
        var group = await owner.PostJson("/api/partners/groups", new { code = "EXPORT", nameAr = "عملاء التصدير", nameEn = "Export customers" }).OkJson();
        var groupId = group.GetProperty("id").GetGuid();
        var exportAccount = (await owner.PostJson("/api/accounting/accounts", new
        {
            companyId = bp.CompanyId, code = "120304", nameAr = "عملاء التصدير", nameEn = "Export customers", parentId = bp.Account("1203"), type = "Asset", isControl = true,
        }).OkJson()).GetProperty("id").GetGuid();
        await owner.PutJson("/api/accounting/posting-setup", new { companyId = bp.CompanyId, purpose = "receivable", accountId = exportAccount, partnerGroupId = groupId }).OkJson();
        var customer = (await owner.PostJson("/api/partners", new
        {
            nameAr = "عميل تصدير", type = "Foreign", country = "DE", taxNumber = "DE123456789", roles = new[] { new { role = "Customer", paymentTermId = termId } },
            partnerGroupId = groupId,
        }).OkJson()).GetProperty("id").GetGuid();

        var items = await bp.PostAllAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1000.01m, "2026-11-10", number: "INV-HALF");
        Assert.Equal(2, items.Count);
        Assert.Equal([new DateOnly(2026, 11, 10), new DateOnly(2026, 12, 10)], items.Select(i => i.DueDate));
        Assert.All(items, i => Assert.Equal(exportAccount, i.AccountId));
        Assert.Equal(1000.01m, await bp.BalanceAsync(exportAccount, "2026-11-30"));

        var exposure = await owner.GetAsync($"/api/partners/{customer}/credit-exposure?companyId={bp.CompanyId}&asOf=2026-11-22").OkJson();
        Assert.Equal(1000.01m, exposure.GetProperty("balanceBase").GetDecimal());
        Assert.Equal(500.01m, exposure.GetProperty("overdueBase").GetDecimal());
        Assert.Equal(12, exposure.GetProperty("oldestOverdueDays").GetInt32());

        // Cancelling: a settled item stops it unless its settlements are unapplied first.
        var receipt = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 200m, "2026-11-12");
        await owner.PostJson($"{Settlements}/auto-apply", new { entryId = receipt.Id, date = "2026-11-12" }).OkJson();
        await using (var scope = await bp.Gl.ScopeAsync())
        {
            var ledger = scope.ServiceProvider.GetRequiredService<IPartnerLedger>();
            var request = new PartnerReversalRequest
            {
                SourceType = items[0].SourceType, SourceId = items[0].SourceId, Date = new DateOnly(2026, 11, 15), ReversalSourceType = "test.cancellation",
                ReversalSourceId = Guid.NewGuid(), ReversalSourceNumber = "CAN-1",
            };
            await ledger.ReverseAsync(request).ExpectApiError("BP_ITEM_SETTLED");
            var mirrors = await ledger.ReverseAsync(request with { UnapplySettlements = true });
            Assert.Equal(2, mirrors.Count);
            Assert.All(mirrors, m => Assert.False(m.IsOpen));
            await ledger.ReverseAsync(request with { UnapplySettlements = true }).ExpectApiError("BP_ALREADY_REVERSED");
            var history = await ledger.ItemsForSourceAsync(items[0].SourceType, items[0].SourceId);
            Assert.Equal(4, history.Count);
        }

        Assert.Equal(-200m, await bp.BalanceAsync(exportAccount, "2026-11-30")); // the receipt (same group account) is all that is left
        var open = Assert.Single(await bp.OpenItemsAsync(customer));
        Assert.Equal(receipt.Id, open.GetProperty("id").GetGuid()); // the receipt is unapplied again
        await bp.AssertReconciledAsync("2026-11-30");
        await bp.AssertReconciledAsync("2026-11-13");
        var cancelled = await owner.PostJson("/api/lists/bp.settlements/query", new { filters = new[] { new { field = "kind", op = "eq", value = "Reversal" } } }).OkJson();
        Assert.Equal(1, cancelled.GetProperty("total").GetInt32());
        var reversal = cancelled.GetProperty("items")[0].GetProperty("id").GetGuid();
        await owner.PostJson($"{Settlements}/{reversal}/unapply", new { date = "2026-11-30" }).ExpectError(409, "BP_SETTLEMENT_LOCKED");
    }

    [Fact]
    public async Task The_subledger_refuses_items_that_do_not_match_their_journal_entry_and_never_changes_them_in_place()
    {
        var bp = await Bp.SetupAsync(Factory);
        var customer = await bp.PartnerAsync("عميل الفحص", "Customer");
        var vendor = await bp.PartnerAsync("مورد الفحص", "Vendor");
        await using var scope = await bp.Gl.ScopeAsync();
        var ledger = scope.ServiceProvider.GetRequiredService<IPartnerLedger>();
        var poster = scope.ServiceProvider.GetRequiredService<IJournalPoster>();
        PartnerItemRequest Item(Guid source, Guid partner, PartnerRole role, PartnerEntryKind kind, decimal debit, decimal credit) => new()
        {
            CompanyId = bp.CompanyId, BranchId = bp.BranchId, PartnerId = partner, Role = role, Kind = kind, SourceType = "test.check", SourceId = source,
            Date = new DateOnly(2026, 11, 10), CurrencyCode = "EGP", ExchangeRate = 1m, Debit = debit, Credit = credit,
        };

        // Wrong role, wrong direction.
        await ledger.PrepareAsync(Item(Guid.NewGuid(), vendor, PartnerRole.Customer, PartnerEntryKind.Invoice, 10m, 0m)).ExpectApiError("BP_ROLE_MISSING");
        await ledger.PrepareAsync(Item(Guid.NewGuid(), customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 0m, 10m)).ExpectApiError("BP_WRONG_DIRECTION");

        // An item whose journal entry carries another amount is refused, and nothing of it stays.
        var source = Guid.NewGuid();
        var prepared = await ledger.PrepareAsync(Item(source, customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, 0m));
        Assert.Equal(bp.Account("120301"), prepared.Line.AccountId);
        Assert.Equal(customer, prepared.Line.PartnerId);
        Assert.Equal(100m, prepared.Line.DebitBase);
        var database = scope.ServiceProvider.GetRequiredService<Makhazin.BuildingBlocks.Data.TenantDatabase>();
        await database.InTransactionAsync(async () =>
        {
            await poster.PostAsync(new JournalRequest
            {
                CompanyId = bp.CompanyId, Date = new DateOnly(2026, 11, 10), SourceType = "test.check", SourceId = source, CurrencyCode = "EGP", ExchangeRate = 1m,
                Lines = [prepared.Line with { Debit = 90m, DebitBase = 90m }, bp.Gl.Line("410101", 0m, 90m)],
            });
            await ledger.RecordAsync([prepared.Item]);
        }).ExpectApiError("BP_LEDGER_MISMATCH");
        Assert.Empty(await ledger.ItemsForSourceAsync("test.check", source));
        Assert.Equal(0m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));

        // Posted the right way, the same source records once.
        var posted = await ledger.PostAsync(new JournalRequest
        {
            CompanyId = bp.CompanyId, Date = new DateOnly(2026, 11, 10), SourceType = "test.check", SourceId = source, CurrencyCode = "EGP", ExchangeRate = 1m,
            Lines = [bp.Gl.Line("410101", 0m, 100m)],
        }, [Item(source, customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, 0m)]);
        Assert.Equal(2, posted.Journal.LineCount);
        await ledger.RecordAsync([Item(source, customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, 0m)]).ExpectApiError("BP_ALREADY_RECORDED");

        // A foreign invoice whose sales lines round to one minor unit more than the receivable: the sales side absorbs it,
        // the receivable keeps the base amount its open item has (1.00 × 50.01 = 50.01, while 2 × 0.50 × 50.01 = 50.02).
        var usd = Guid.NewGuid();
        var split = await ledger.PostAsync(new JournalRequest
        {
            CompanyId = bp.CompanyId, Date = new DateOnly(2026, 11, 10), SourceType = "test.check", SourceId = usd, CurrencyCode = "USD", ExchangeRate = 50.01m,
            Lines = [bp.Gl.Line("410101", 0m, 0.50m), bp.Gl.Line("410102", 0m, 0.50m)],
        }, [Item(usd, customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1.00m, 0m) with { CurrencyCode = "USD", ExchangeRate = 50.01m }]);
        Assert.Equal(50.01m, split.Journal.TotalDebitBase);
        Assert.Equal(50.01m, split.Items[0].AmountBase);

        // The table refuses any change but the remaining amount, whoever runs it.
        var db = scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Partners.Infrastructure.PartnersDbContext>();
        var id = posted.Items[0].Id;
        await Assert.ThrowsAnyAsync<Exception>(() => Microsoft.EntityFrameworkCore.RelationalDatabaseFacadeExtensions.ExecuteSqlInterpolatedAsync(db.Database,
            $"UPDATE [bp].[LedgerEntries] SET [Amount] = 1 WHERE [Id] = {id}"));
        await Assert.ThrowsAnyAsync<Exception>(() => Microsoft.EntityFrameworkCore.RelationalDatabaseFacadeExtensions.ExecuteSqlInterpolatedAsync(db.Database,
            $"DELETE FROM [bp].[LedgerEntries] WHERE [Id] = {id}"));
        var entry = await Microsoft.EntityFrameworkCore.EntityFrameworkQueryableExtensions.FirstAsync(db.LedgerEntries, e => e.Id == id);
        entry.Amount = 1m;
        await Assert.ThrowsAsync<ApiException>(() => db.SaveChangesAsync());
    }

    [Fact]
    public async Task Turning_partners_off_hides_their_api_but_the_subledger_contract_keeps_working()
    {
        var bp = await Bp.SetupAsync(Factory);
        var customer = await bp.PartnerAsync("عميل", "Customer");
        using var admin = await PlatformAdminAsync();
        var planKey = $"no-bp-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "بدون عملاء", nameEn = "No partners", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100,
            trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules = new[] { "accounting" },
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{bp.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() })
            .OkJsonOrEmpty();

        await bp.Owner.GetAsync("/api/partners/lookup").ExpectError(403, "MODULE_DISABLED");
        await bp.Owner.GetAsync($"/api/partners/{customer}").ExpectError(403, "MODULE_DISABLED");
        await bp.Owner.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer").ExpectError(403, "MODULE_DISABLED");
        await bp.Owner.PostJson("/api/lists/bp.openItems/query", new { }).ExpectError(403, "MODULE_DISABLED");
        Assert.DoesNotContain((await bp.Owner.GetAsync("/api/search?q=%D8%B9%D9%85%D9%8A%D9%84").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "bp.partners");

        // The contract still records every posted document's open item (P12 invoices post whatever the plan).
        var item = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 250m, "2026-11-10");
        Assert.True(item.IsOpen);
        Assert.Equal(250m, await bp.Gl.BalanceAsync("120301", "2026-11-30"));
        await using var jobs = Factory.Services.CreateAsyncScope();
        Assert.Equal(0, await jobs.ServiceProvider.GetRequiredService<OverdueInvoiceJob>().RunForTenantAsync(bp.Tenant.TenantId, new DateOnly(2026, 12, 31), CancellationToken.None));
    }

    [Fact]
    public async Task Ledger_rows_follow_the_users_branches_and_own_customers_only_shows_their_own_partners()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var alexandria = (await owner.PostJson("/api/branches", new { companyId = bp.CompanyId, code = "ALX", nameAr = "الإسكندرية", nameEn = "Alexandria" }).OkJson())
            .GetProperty("id").GetGuid();
        var customer = await bp.PartnerAsync("عميل الفرعين", "Customer");
        var cairo = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 1000m, "2026-11-01");
        var alex = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Invoice, 500m, "2026-11-02", branchId: alexandria);
        var alexReceipt = await bp.PostAsync(customer, PartnerRole.Customer, PartnerEntryKind.Payment, 500m, "2026-11-03", branchId: alexandria);
        string[] permissions = ["bp.partners.view", "bp.partners.create", "bp.ledger.view", "bp.settlements.view", "bp.settlements.create", "bp.reports.view"];
        var role = (await owner.PostJson("/api/roles", new { nameAr = "محصل", nameEn = "Collector", requiresTwoFactor = false, permissions }).OkJson()).GetProperty("id").GetGuid();

        using var clerk = await InviteAsync(bp.Tenant, role, new { allBranches = false, branchIds = new[] { alexandria }, ownCustomersOnly = false });
        var open = (await clerk.GetAsync($"/api/partners/{customer}/open-items?companyId={bp.CompanyId}&role=Customer").OkJson()).EnumerateArray().ToList();
        Assert.Equal(new[] { alex.Id, alexReceipt.Id }.Order(), open.Select(i => i.GetProperty("id").GetGuid()).Order());
        Assert.Equal(0m, (await clerk.GetAsync($"/api/partners/{customer}/balance?companyId={bp.CompanyId}&role=Customer").OkJson()).GetProperty("balanceBase").GetDecimal());
        Assert.Equal(2, (await clerk.PostJson("/api/lists/bp.openItems/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await clerk.GetAsync($"/api/partners/ledger-entries/{cairo.Id}").ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await clerk.PostJson(Settlements, new { date = "2026-11-03", allocations = new object[] { new { entryId = cairo.Id, amount = 500m }, new { entryId = alexReceipt.Id, amount = 500m } } })
            .ExpectError(403, "BRANCH_OUT_OF_SCOPE");
        await clerk.PostJson(Settlements, new { date = "2026-11-03", allocations = new object[] { new { entryId = alex.Id, amount = 500m }, new { entryId = alexReceipt.Id, amount = 500m } } })
            .OkJson();
        await clerk.GetAsync($"/api/partners/reports/reconciliation?companyId={bp.CompanyId}").ExpectError(403, "BP_ALL_BRANCHES_REQUIRED");
        var aging = await clerk.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer&asOf=2026-11-22").OkJson();
        Assert.Equal(0m, aging.GetProperty("totals").GetProperty("total").GetDecimal());
        await clerk.GetAsync($"/api/partners/{customer}/statement/pdf?companyId={bp.CompanyId}&role=Customer").ExpectError(403, "PERMISSION_DENIED");

        // "Own customers only" (sales reps): until P12 sets the rep on the customer, a rep sees the partners they added.
        using var rep = await InviteAsync(bp.Tenant, role, new { allBranches = true, ownCustomersOnly = true });
        var mine = (await rep.PostJson("/api/partners", new { nameAr = "عميل المندوب", type = "Person", roles = new[] { new { role = "Customer" } } }).OkJson())
            .GetProperty("id").GetGuid();
        Assert.Equal(mine, Assert.Single((await rep.GetAsync("/api/partners/lookup").OkJson()).EnumerateArray()).GetProperty("id").GetGuid());
        await rep.GetAsync($"/api/partners/{customer}").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await rep.GetAsync($"/api/partners/{customer}/open-items?companyId={bp.CompanyId}&role=Customer").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        Assert.Equal(1, (await rep.PostJson("/api/lists/bp.partners/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(0, (await rep.PostJson("/api/lists/bp.openItems/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Empty((await rep.GetAsync($"/api/partners/reports/aging?companyId={bp.CompanyId}&role=Customer").OkJson()).GetProperty("rows").EnumerateArray());
        await bp.AssertReconciledAsync("2026-11-30");
    }

    [Fact]
    public async Task A_user_holds_an_open_item_from_payment_with_a_reason_and_releases_it_apart_from_the_documents_own_hold()
    {
        var bp = await Bp.SetupAsync(Factory);
        var owner = bp.Owner;
        var vendor = await bp.PartnerAsync("مورد", "Vendor");
        var bill = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 1000m, "2026-11-01", number: "BILL-1");
        var payment = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Payment, 400m, "2026-11-05", number: "PV-1");

        // A hold needs a reason; it marks the item everywhere, with who placed it.
        await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/hold", new { reason = " " }).ExpectError(400, "VALIDATION_FAILED");
        var held = await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/hold", new { reason = "خلاف على السعر" }).OkJson();
        var hold = Assert.Single(held.EnumerateArray());
        Assert.True(hold.GetProperty("isManual").GetBoolean());
        Assert.Equal("خلاف على السعر", hold.GetProperty("reason").GetString());
        Assert.False(string.IsNullOrEmpty(hold.GetProperty("placedByName").GetString()));
        Assert.Single((await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/hold", new { reason = "مرة تانية" }).OkJson()).EnumerateArray());
        Assert.True((await bp.OpenItemsAsync(vendor, "Vendor")).Single(i => i.GetProperty("id").GetGuid() == bill.Id).GetProperty("onHold").GetBoolean());
        var rows = (await owner.PostJson("/api/lists/bp.openItems/query", new { filters = new[] { new { field = "onHold", op = "eq", value = true } } }).OkJson())
            .GetProperty("items").EnumerateArray().ToList();
        Assert.Equal(bill.Id, Assert.Single(rows).GetProperty("id").GetGuid());
        var detail = await owner.GetAsync($"/api/partners/ledger-entries/{bill.Id}").OkJson();
        Assert.True(detail.GetProperty("item").GetProperty("onHold").GetBoolean());
        Assert.Single(detail.GetProperty("holds").EnumerateArray());

        // Held: neither matched nor suggested.
        var match = new { date = "2026-11-06", allocations = new object[] { new { entryId = bill.Id, amount = 400m }, new { entryId = payment.Id, amount = 400m } } };
        await owner.PostJson(Settlements, match).ExpectError(409, "BP_ITEM_ON_HOLD");
        Assert.Equal(0m, (await owner.PostJson($"{Settlements}/suggest", new { companyId = bp.CompanyId, partnerId = vendor, role = "Vendor", currencyCode = "EGP" }).OkJson())
            .GetProperty("amount").GetDecimal());

        // The document's own hold (three-way match) is another one: neither release touches the other.
        await using (var scope = await bp.Gl.ScopeAsync())
        {
            var contract = scope.ServiceProvider.GetRequiredService<IPaymentHolds>();
            await contract.PlaceAsync(bill.SourceType, bill.SourceId, "three-way match");
            Assert.Equal(2, (await contract.ForSourceAsync(bill.SourceType, bill.SourceId)).Count(h => h.IsActive));
        }

        await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/release-hold", new { reason = "اتفقنا" }).OkJson();
        await owner.PostJson(Settlements, match).ExpectError(409, "BP_ITEM_ON_HOLD");
        await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/release-hold", new { reason = "اتفقنا" }).ExpectError(409, "BP_HOLD_OF_DOCUMENT");
        await using (var scope = await bp.Gl.ScopeAsync())
        {
            await scope.ServiceProvider.GetRequiredService<IPaymentHolds>().ReleaseAsync(bill.SourceType, bill.SourceId, "matched");
        }

        await owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/release-hold", new { reason = "اتفقنا" }).ExpectError(409, "BP_NOT_ON_HOLD");
        var settlement = (await owner.PostJson(Settlements, match).OkJson()).GetProperty("id").GetGuid();
        var history = (await owner.GetAsync($"/api/partners/ledger-entries/{bill.Id}").OkJson());
        Assert.Equal(2, history.GetProperty("holds").GetArrayLength());
        Assert.All(history.GetProperty("holds").EnumerateArray(), h => Assert.False(string.IsNullOrEmpty(h.GetProperty("releaseReason").GetString())));
        Assert.Equal(payment.Id, Assert.Single(history.GetProperty("relatedItems").EnumerateArray()).GetProperty("id").GetGuid());

        // The settlement's detail names the documents of both sides.
        var shown = await owner.GetAsync($"{Settlements}/{settlement}/detail").OkJson();
        Assert.Equal(new[] { "BILL-1", "PV-1" }, shown.GetProperty("items").EnumerateArray().Select(i => i.GetProperty("sourceNumber").GetString()!).Order());

        // A closed item is not held.
        var closed = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Invoice, 50m, "2026-11-07");
        var paid = await bp.PostAsync(vendor, PartnerRole.Vendor, PartnerEntryKind.Payment, 50m, "2026-11-07");
        await owner.PostJson(Settlements, new { date = "2026-11-07", allocations = new object[] { new { entryId = closed.Id, amount = 50m }, new { entryId = paid.Id, amount = 50m } } })
            .OkJson();
        await owner.PostJson($"/api/partners/ledger-entries/{closed.Id}/hold", new { reason = "x" }).ExpectError(409, "BP_ENTRY_CLOSED");

        // Placing needs matching, releasing needs undoing it; another tenant sees nothing.
        var role = (await owner.PostJson("/api/roles", new { nameAr = "مطالع", nameEn = "Viewer", requiresTwoFactor = false, permissions = new[] { "bp.ledger.view", "bp.settlements.create" } })
            .OkJson()).GetProperty("id").GetGuid();
        using var clerk = await InviteAsync(bp.Tenant, role, new { allBranches = true, ownCustomersOnly = false });
        await clerk.PostJson($"/api/partners/ledger-entries/{bill.Id}/hold", new { reason = "مراجعة" }).OkJson();
        await clerk.PostJson($"/api/partners/ledger-entries/{bill.Id}/release-hold", new { reason = "x" }).ExpectError(403, "PERMISSION_DENIED");
        var other = await Bp.SetupAsync(Factory);
        await other.Owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/hold", new { reason = "x" }).ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await other.Owner.PostJson($"/api/partners/ledger-entries/{bill.Id}/release-hold", new { reason = "x" }).ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await other.Owner.GetAsync($"{Settlements}/{settlement}/detail").ExpectError(404, "BP_SETTLEMENT_NOT_FOUND");
    }

    [Fact]
    public async Task Every_partner_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Bp.SetupAsync(Factory);
        var b = await Bp.SetupAsync(Factory);
        var ownerB = b.Owner;
        var partner = await a.PartnerAsync("عميل أ", "Customer", "Vendor");
        var group = (await a.Owner.PostJson("/api/partners/groups", new { code = "A-ONLY", nameAr = "مجموعة أ", nameEn = "A group" }).OkJson()).GetProperty("id").GetGuid();
        var term = (await a.Owner.PostJson("/api/partners/payment-terms", new { code = "A45", nameAr = "45", nameEn = "45", kind = "Net", days = 45 }).OkJson())
            .GetProperty("id").GetGuid();
        var invoice = await a.PostAsync(partner, PartnerRole.Customer, PartnerEntryKind.Invoice, 100m, "2026-11-01");
        var receipt = await a.PostAsync(partner, PartnerRole.Customer, PartnerEntryKind.Payment, 60m, "2026-11-02");
        var settlement = (await a.Owner.PostJson(Settlements, new
        {
            date = "2026-11-02", allocations = new object[] { new { entryId = invoice.Id, amount = 60m }, new { entryId = receipt.Id, amount = 60m } },
        }).OkJson()).GetProperty("id").GetGuid();
        var body = new { nameAr = "x", type = "Business", roles = new[] { new { role = "Customer" } } };

        await ownerB.GetAsync($"/api/partners/{partner}").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.PutJson($"/api/partners/{partner}", body).ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/partners/{partner}").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/due-schedule?role=Customer&date=2026-11-01&amount=10&currency=EGP").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.PutJson($"/api/partners/groups/{group}", new { code = "X", nameAr = "x", nameEn = "x" }).ExpectError(404, "BP_GROUP_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/partners/groups/{group}").ExpectError(404, "BP_GROUP_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/payment-terms/{term}").ExpectError(404, "BP_PAYMENT_TERM_NOT_FOUND");
        await ownerB.PutJson($"/api/partners/payment-terms/{term}", new { code = "X", nameAr = "x", nameEn = "x", kind = "Net" }).ExpectError(404, "BP_PAYMENT_TERM_NOT_FOUND");
        await ownerB.DeleteAsync($"/api/partners/payment-terms/{term}").ExpectError(404, "BP_PAYMENT_TERM_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/payment-terms/{term}/schedule?date=2026-11-01&amount=10").ExpectError(404, "BP_PAYMENT_TERM_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/open-items?companyId={a.CompanyId}&role=Customer").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/open-items?companyId={b.CompanyId}&role=Customer").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/balance?companyId={a.CompanyId}&role=Customer").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/credit-exposure?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/ledger-entries/{invoice.Id}").ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await ownerB.GetAsync($"{Settlements}/{settlement}").ExpectError(404, "BP_SETTLEMENT_NOT_FOUND");
        await ownerB.PostJson($"{Settlements}/{settlement}/unapply", new { date = "2026-11-30" }).ExpectError(404, "BP_SETTLEMENT_NOT_FOUND");
        await ownerB.PostJson(Settlements, new { date = "2026-11-30", allocations = new object[] { new { entryId = invoice.Id, amount = 1m }, new { entryId = receipt.Id, amount = 1m } } })
            .ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await ownerB.PostJson($"{Settlements}/auto-apply", new { entryId = invoice.Id, date = "2026-11-30" }).ExpectError(404, "BP_ENTRY_NOT_FOUND");
        await ownerB.PostJson($"{Settlements}/suggest", new { companyId = a.CompanyId, partnerId = partner, role = "Customer", currencyCode = "EGP" })
            .ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/statement?companyId={a.CompanyId}&role=Customer").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/statement?companyId={b.CompanyId}&role=Customer").ExpectError(404, "BP_PARTNER_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/{partner}/statement/pdf?companyId={a.CompanyId}&role=Customer").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.PostJson($"/api/partners/{partner}/statement/email", new { companyId = a.CompanyId, role = "Customer", recipients = new[] { "x@y.test" } })
            .ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/reports/aging?companyId={a.CompanyId}&role=Customer").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/partners/reports/reconciliation?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        Assert.Empty((await ownerB.GetAsync($"/api/timeline/bp.partner/{partner}").OkJson()).EnumerateArray());
        Assert.Empty((await ownerB.GetAsync($"/api/custom-fields/values/bp.partner/{partner}").OkJson()).EnumerateObject());

        // B's lists, search, lookup, groups, terms and posting groups hold only B's rows.
        foreach (var list in new[] { "bp.partners", "bp.openItems", "bp.settlements" })
        {
            Assert.Equal(0, (await ownerB.PostJson($"/api/lists/{list}/query", new { }).OkJson()).GetProperty("total").GetInt32());
        }

        Assert.Empty((await ownerB.GetAsync("/api/partners/lookup").OkJson()).EnumerateArray());
        Assert.DoesNotContain((await ownerB.GetAsync("/api/partners/groups").OkJson()).EnumerateArray(), g => g.GetProperty("id").GetGuid() == group);
        Assert.DoesNotContain((await ownerB.GetAsync("/api/partners/payment-terms").OkJson()).EnumerateArray(), t => t.GetProperty("id").GetGuid() == term);
        Assert.DoesNotContain((await ownerB.GetAsync("/api/accounting/posting-setup/groups").OkJson()).GetProperty("partnerGroups").EnumerateArray(),
            g => g.GetProperty("id").GetGuid() == group);
        var search = await ownerB.GetAsync($"/api/search?q={Uri.EscapeDataString("عميل أ")}").OkJson();
        Assert.DoesNotContain(search.EnumerateArray(), g => g.GetProperty("key").GetString() == "bp.partners");
        Assert.Equal(0m, (await ownerB.GetAsync($"/api/partners/reports/aging?companyId={b.CompanyId}&role=Customer").OkJson()).GetProperty("totals").GetProperty("total").GetDecimal());

        // A's data is untouched.
        Assert.Equal(40m, Assert.Single(await a.OpenItemsAsync(partner)).GetProperty("remaining").GetDecimal());
        await a.AssertReconciledAsync("2026-11-30");
    }

    // ---------------------------------------------------------------------------------------------

    private async Task<HttpClient> InviteAsync(TestTenant tenant, Guid roleId, object scope)
    {
        var email = $"bp-{Guid.NewGuid():N}@example.com";
        var body = JsonSerializer.SerializeToNode(scope, TestApi.JsonOptions)!.AsObject();
        body["email"] = email;
        body["roleIds"] = JsonSerializer.SerializeToNode(new[] { roleId });
        await tenant.Owner.PostJson("/api/users/invitations", body).OkJson();
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "BP" })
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
}

/// <summary>A signed-up tenant with its chart of accounts, and documents posted through the subledger contract as P7, P11 and P12 will.</summary>
internal sealed record Bp(Gl Gl)
{
    private int _number;

    public TestTenant Tenant => Gl.Tenant;
    public HttpClient Owner => Gl.Tenant.Owner;
    public Guid CompanyId => Gl.CompanyId;
    public Guid BranchId => Gl.BranchId;

    public static async Task<Bp> SetupAsync(ApiFactory factory, string country = "EG") => new(await Gl.SetupAsync(factory, country));

    public Guid Account(string code) => Gl.Account(code);

    public async Task<Guid> PartnerAsync(string name, params string[] roles) =>
        (await Owner.PostJson("/api/partners", new { nameAr = name, nameEn = name, type = "Business", roles = roles.Select(r => new { role = r }).ToArray() }).OkJson())
        .GetProperty("id").GetGuid();

    public async Task<PartnerItemInfo> PostAsync(Guid partnerId, PartnerRole role, PartnerEntryKind kind, decimal amount, string date, string currency = "EGP",
        decimal rate = 1m, string? due = null, string? number = null, Guid? paymentTermId = null, Guid? branchId = null) =>
        (await PostAllAsync(partnerId, role, kind, amount, date, currency, rate, due, number, paymentTermId, branchId))[0];

    /// <summary>
    /// A document posted the way the later phases will: its own lines (sales, expense or cash) plus the partner amount,
    /// through <see cref="IPartnerLedger.PostAsync"/>, which adds the control line and records the open items.
    /// </summary>
    public async Task<IReadOnlyList<PartnerItemInfo>> PostAllAsync(Guid partnerId, PartnerRole role, PartnerEntryKind kind, decimal amount, string date,
        string currency = "EGP", decimal rate = 1m, string? due = null, string? number = null, Guid? paymentTermId = null, Guid? branchId = null)
    {
        var debit = PartnerEntryKinds.IsDebit(role, kind) == true;
        var counter = kind is PartnerEntryKind.Invoice or PartnerEntryKind.CreditNote or PartnerEntryKind.DebitNote
            ? role == PartnerRole.Customer ? "410101" : "520201"
            : "120101";
        var sourceType = $"test.{kind}".ToLowerInvariant();
        var sourceId = Guid.NewGuid();
        number ??= $"{kind}-{Interlocked.Increment(ref _number)}";
        await using var scope = await Gl.ScopeAsync();
        var result = await scope.ServiceProvider.GetRequiredService<IPartnerLedger>().PostAsync(new JournalRequest
        {
            CompanyId = CompanyId, Date = DateOnly.Parse(date), SourceType = sourceType, SourceId = sourceId, SourceNumber = number, CurrencyCode = currency,
            ExchangeRate = rate,
            Lines = [new JournalLineRequest { AccountId = Account(counter), BranchId = branchId ?? BranchId, Debit = debit ? 0 : amount, Credit = debit ? amount : 0 }],
        },
        [
            new PartnerItemRequest
            {
                CompanyId = CompanyId, BranchId = branchId ?? BranchId, PartnerId = partnerId, Role = role, Kind = kind, SourceType = sourceType, SourceId = sourceId,
                SourceNumber = number, Date = DateOnly.Parse(date), DueDate = due is null ? null : DateOnly.Parse(due), PaymentTermId = paymentTermId,
                CurrencyCode = currency, ExchangeRate = rate, Debit = debit ? amount : 0, Credit = debit ? 0 : amount,
            },
        ]);
        return result.Items;
    }

    public async Task<IReadOnlyList<JsonElement>> OpenItemsAsync(Guid partnerId, string role = "Customer", string? asOf = null) =>
        (await Owner.GetAsync($"/api/partners/{partnerId}/open-items?companyId={CompanyId}&role={role}{(asOf is null ? "" : "&asOf=" + asOf)}").OkJson())
        .EnumerateArray().ToList();

    public Task<JsonElement> ReconciliationAsync(string asOf) => Owner.GetAsync($"/api/partners/reports/reconciliation?companyId={CompanyId}&asOf={asOf}").OkJson();

    /// <summary>The exit criterion of P6: every control account and every partner on it agree with the general ledger.</summary>
    public async Task<JsonElement> AssertReconciledAsync(string asOf)
    {
        var report = await ReconciliationAsync(asOf);
        Assert.True(report.GetProperty("isReconciled").GetBoolean(), $"Not reconciled at {asOf}: {report}");
        return report;
    }

    public Task<decimal> BalanceAsync(Guid accountId, string asOf) => Gl.BalanceAsync(accountId, asOf);
}
