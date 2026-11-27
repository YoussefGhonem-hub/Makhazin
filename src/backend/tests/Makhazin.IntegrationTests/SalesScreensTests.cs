using System.Text.Json;
using Makhazin.IntegrationTests.Infrastructure;

namespace Makhazin.IntegrationTests;

/// <summary>
/// What the sales screens read beyond the P12 endpoints: an invoice's paid, credited and remaining amounts (its page and the Collect action), and
/// the invoices still to collect across the user's customers (the sales home), within the rep's own customers.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class SalesScreensTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task A_posted_invoice_shows_what_was_collected_credited_and_is_still_open()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var customer = await sa.CustomerAsync("عميل التحصيل");
        var invoice = await InvoiceAsync(sa, owner, customer, 200m, "2026-11-10", null);

        var draft = Sa.Id(await owner.PostJson("/api/sales/invoices", Body(sa, customer, 50m, "2026-11-10", null)).OkJson());
        var unposted = await owner.GetAsync($"/api/sales/invoices/{draft}").OkJson();
        Assert.Equal(JsonValueKind.Null, unposted.GetProperty("remainingAmount").ValueKind);

        var posted = await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson();
        var payable = posted.GetProperty("payable").GetDecimal();
        Assert.Equal((payable, 0m, 0m), Settlement(posted));

        // A part collected through a receipt voucher allocated to it.
        await owner.PostJson("/api/sales/collections", new
        {
            customerId = customer, date = "2026-11-12", treasuryAccountId = sa.Tr.CashBox, invoices = new[] { new { invoiceId = invoice, amount = 60m } },
        }).OkJson();
        Assert.Equal((payable - 60m, 0m, 60m), Settlement(await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson()));

        // A price adjustment credited on it.
        var line = posted.GetProperty("lines")[0].GetProperty("id").GetGuid();
        var note = Sa.Id(await owner.PostJson("/api/sales/credit-notes", new
        {
            documentDate = "2026-11-13", customerId = customer, branchId = sa.BranchId, invoiceId = invoice, reason = "خصم لاحق",
            lines = new[] { new { kind = "PriceAdjustment", invoiceLineId = line, quantity = 1m, unitPrice = 20m } },
        }).OkJson());
        await sa.PostAsync("sa.creditNote", note);
        var credited = (await owner.GetAsync($"/api/sales/credit-notes/{note}").OkJson()).GetProperty("payable").GetDecimal();
        Assert.True(credited > 0);
        Assert.Equal((payable - 60m - credited, credited, 60m), Settlement(await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson()));

        // Collected in full: nothing open, everything accounted for.
        await owner.PostJson("/api/sales/collections", new
        {
            customerId = customer, date = "2026-11-14", treasuryAccountId = sa.Tr.CashBox, invoices = new[] { new { invoiceId = invoice } },
        }).OkJson();
        Assert.Equal((0m, credited, payable - credited), Settlement(await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson()));

        static (decimal, decimal, decimal) Settlement(JsonElement d) => (d.GetProperty("remainingAmount").GetDecimal(), d.GetProperty("creditedAmount").GetDecimal(),
            d.GetProperty("collectedAmount").GetDecimal());
    }

    [Fact]
    public async Task The_invoices_to_collect_are_the_open_ones_of_the_users_customers_oldest_due_first()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var (rep, repClient) = await sa.RepAsync("REP-DUE");
        var mine = await sa.CustomerAsync("عميل المندوب", new { salesRepId = rep });
        var other = await sa.CustomerAsync("عميل آخر");
        var late = await InvoiceAsync(sa, owner, mine, 100m, "2026-11-01", "2026-11-05");
        var later = await InvoiceAsync(sa, owner, mine, 300m, "2026-11-02", "2030-12-31");
        var others = await InvoiceAsync(sa, owner, other, 500m, "2026-11-03", "2026-11-06");
        var paid = await InvoiceAsync(sa, owner, other, 40m, "2026-11-04", "2026-11-07");
        await owner.PostJson("/api/sales/collections", new
        {
            customerId = other, date = "2026-11-08", treasuryAccountId = sa.Tr.CashBox, invoices = new[] { new { invoiceId = paid } },
        }).OkJson();
        // A draft is not due yet.
        await owner.PostJson("/api/sales/invoices", Body(sa, mine, 70m, "2026-11-09", "2026-11-09")).OkJson();

        var due = await owner.GetAsync($"/api/sales/collections/due?companyId={sa.CompanyId}&take=2").OkJson();
        Assert.Equal((3, 2, false), (due.GetProperty("count").GetInt32(), due.GetProperty("overdueCount").GetInt32(), due.GetProperty("truncated").GetBoolean()));
        var payables = await PayablesAsync(owner, late, later, others);
        Assert.Equal(payables.Sum(), due.GetProperty("remainingBase").GetDecimal());
        Assert.Equal(payables[0] + payables[2], due.GetProperty("overdueBase").GetDecimal());
        var rows = due.GetProperty("rows").EnumerateArray().ToList();
        Assert.Equal([late, others], rows.Select(r => r.GetProperty("invoiceId").GetGuid()));
        Assert.Equal(("sa.invoice", mine, true), (rows[0].GetProperty("typeKey").GetString(), rows[0].GetProperty("customerId").GetGuid(), rows[0].GetProperty("overdue").GetBoolean()));

        // The rep reads only their own customers' invoices.
        var theirs = await repClient.GetAsync($"/api/sales/collections/due?companyId={sa.CompanyId}").OkJson();
        Assert.Equal([late, later], theirs.GetProperty("rows").EnumerateArray().Select(r => r.GetProperty("invoiceId").GetGuid()));
        Assert.Equal((2, 1), (theirs.GetProperty("count").GetInt32(), theirs.GetProperty("overdueCount").GetInt32()));

        // Without the collections permission the list is refused.
        var role = await sa.RoleAsync("فواتير فقط", ["sa.invoices.view"]);
        using var reader = await sa.Inv.InviteAsync(role, new { allBranches = true, branchIds = Array.Empty<Guid>(), ownCustomersOnly = false });
        await reader.GetAsync($"/api/sales/collections/due?companyId={sa.CompanyId}").ExpectError(403, "PERMISSION_DENIED");
    }

    private static object Body(Sa sa, Guid customer, decimal price, string date, string? dueDate) => new
    {
        documentDate = date, branchId = sa.BranchId, customerId = customer, dueDate, lines = new[] { new { description = "خدمة", quantity = 1m, unitPrice = price } },
    };

    private static async Task<Guid> InvoiceAsync(Sa sa, HttpClient owner, Guid customer, decimal price, string date, string? dueDate)
    {
        var id = Sa.Id(await owner.PostJson("/api/sales/invoices", Body(sa, customer, price, date, dueDate)).OkJson());
        await sa.PostAsync("sa.invoice", id);
        return id;
    }

    private static async Task<decimal[]> PayablesAsync(HttpClient client, params Guid[] invoices)
    {
        var result = new List<decimal>();
        foreach (var id in invoices)
        {
            result.Add((await client.GetAsync($"/api/sales/invoices/{id}").OkJson()).GetProperty("payable").GetDecimal());
        }

        return [.. result];
    }
}
