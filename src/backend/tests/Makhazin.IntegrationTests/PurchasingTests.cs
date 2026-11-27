using System.Text.Json;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Application;
using Makhazin.Modules.Purchasing.Contracts;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P11 on real SQL Server: the exit criteria (request → RFQ → order → partial receipt → bill → payment with the GL, GRNI, the vendor's balance,
/// stock and cost checked at each step; the three-way-match hold blocking a payment until it is released; landed cost before and after a partial
/// sale), and the 3-step receipt, replenishment, returns with debit notes, expense bills, advances, withholding, segregation of duties, hidden
/// purchase prices, module gating, tenant isolation and branch scope.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class PurchasingTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string MainCash = "120101";
    private const string Inventory = "120401";
    private const string VendorAdvances = "120502";
    private const string InputVat = "120504";
    private const string Vendors = "220101";
    private const string Grni = "220103";
    private const string WithholdingPayable = "220303";
    private const string Cogs = "510101";
    private const string Rent = "520201";
    private const string Later = "2026-12-31";

    // ---------------------------------------------------------------------------------------------
    // Exit criteria
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Request_to_rfq_to_order_to_partial_receipt_to_bill_to_payment_keeps_the_ledger_grni_vendor_stock_and_cost_in_step()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        await pu.Tr.RateAsync("USD", "2026-01-01", 50m);
        await pu.Tr.RateAsync("USD", "2026-11-10", 51m);
        await pu.SettingsAsync(matchPricePercent: 10);
        var item = await pu.Inv.ItemAsync("PU-A", "صنف مستورد", tracking: "Batch", hasExpiry: true);
        var v1 = await pu.VendorAsync("مورد دولار", currency: "USD", email: "v1@vendor.test");
        var v2 = await pu.VendorAsync("مورد محلي", email: "v2@vendor.test");

        // 1. A purchase request, released.
        var request = Pu.Id(await owner.PostJson("/api/purchasing/requests", new
        {
            documentDate = "2026-11-02", branchId = pu.BranchId, warehouseId = pu.WarehouseId,
            lines = new[] { new { itemId = item, quantity = 100m, suggestedVendorId = v1 } },
        }).OkJson());
        await pu.PostAsync("pu.request", request);

        // 2. An RFQ to two vendors from it (Copy From), released and emailed (one PDF each), their answers and the comparison.
        var rfq = Pu.Id(await owner.PostJson($"/api/purchasing/requests/{request}/rfq", new { documentDate = "2026-11-02", vendorIds = new[] { v1, v2 } }).OkJson());
        Assert.Equal(0m, (await owner.GetAsync($"/api/purchasing/requests/{request}").OkJson()).GetProperty("lines")[0].GetProperty("remaining").GetDecimal());
        await owner.PostJson($"/api/purchasing/rfqs/{rfq}/send", new { }).ExpectError(409, PurchasingErrorCodes.SourceNotReleased);
        await pu.PostAsync("pu.rfq", rfq);
        var sent = await owner.PostJson($"/api/purchasing/rfqs/{rfq}/send", new { }).OkJson();
        Assert.Equal(2, sent.GetProperty("sent").GetArrayLength());
        var email = Factory.Emails.Last("v1@vendor.test");
        Assert.Equal("application/pdf", Assert.Single(email.Attachments!).ContentType);
        var rfqLine = (await owner.GetAsync($"/api/purchasing/rfqs/{rfq}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();
        await owner.PutJson($"/api/purchasing/rfqs/{rfq}/vendors/{v1}/response", new
        {
            currencyCode = "USD", paymentDays = 30, quotes = new[] { new { rfqLineId = rfqLine, unitPrice = 10m, leadTimeDays = 7 } },
        }).OkJson();
        await owner.PutJson($"/api/purchasing/rfqs/{rfq}/vendors/{v2}/response", new
        {
            currencyCode = "EGP", paymentDays = 0, quotes = new[] { new { rfqLineId = rfqLine, unitPrice = 520m, leadTimeDays = 3 } },
        }).OkJson();
        var comparison = await owner.GetAsync($"/api/purchasing/rfqs/{rfq}/comparison").OkJson();
        var ranked = comparison.GetProperty("lines")[0].GetProperty("quotes").EnumerateArray().ToList();
        Assert.Equal(v1, ranked[0].GetProperty("vendorId").GetGuid());
        Assert.Equal(510m, ranked[0].GetProperty("priceBase").GetDecimal()); // 10 USD at today's rate (51)
        Assert.Equal(v1, comparison.GetProperty("vendors")[0].GetProperty("vendorId").GetGuid());
        // With lead time weighing most, the local vendor wins.
        Assert.Equal(v2, (await owner.GetAsync($"/api/purchasing/rfqs/{rfq}/comparison?priceWeight=10&leadTimeWeight=90&paymentTermsWeight=0").OkJson())
            .GetProperty("lines")[0].GetProperty("bestVendorId").GetGuid());

        // 3. The award: an order draft in the vendor's currency at the day's rate, approved above 10,000 (base currency), released.
        var award = await owner.PostJson($"/api/purchasing/rfqs/{rfq}/award", new { documentDate = "2026-11-03", vendorId = v1, warehouseId = pu.WarehouseId }).OkJson();
        var order = Assert.Single(award.EnumerateArray()).GetProperty("id").GetGuid();
        var draft = await owner.GetAsync($"/api/purchasing/orders/{order}").OkJson();
        Assert.Equal(("USD", 50m, 1_000m, 140m, 1_140m, 57_000m), (draft.GetProperty("currencyCode").GetString(), draft.GetProperty("exchangeRate").GetDecimal(),
            draft.GetProperty("netTotal").GetDecimal(), draft.GetProperty("taxTotal").GetDecimal(), draft.GetProperty("total").GetDecimal(), draft.GetProperty("totalBase").GetDecimal()));
        Assert.Equal("Rfq", draft.GetProperty("lines")[0].GetProperty("priceSource").GetString());
        await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "pu.order", nameAr = "أوامر كبيرة", nameEn = "Large orders", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = new[] { new { fact = "amountBase", @operator = "GreaterThan", value = 10_000m } },
            steps = new object[] { new { order = 1, approverUserId = pu.Tr.Bp.Tenant.OwnerId } },
        }).OkJson();
        await owner.PostJson($"/api/documents/pu.order/{order}/post").ExpectError(409, "APPROVAL_REQUIRED");
        Assert.Equal("PendingApproval", (await owner.PostJson($"/api/documents/pu.order/{order}/submit").OkJson()).GetProperty("status").GetString());
        Assert.Equal("Approved", (await owner.PostJson($"/api/documents/pu.order/{order}/approve", new { comment = "ok" }).OkJson()).GetProperty("status").GetString());
        await pu.PostAsync("pu.order", order);
        var released = await owner.GetAsync($"/api/purchasing/orders/{order}").OkJson();
        Assert.StartsWith("PO-2026-", released.GetProperty("number").GetString());
        Assert.Equal(100m, await pu.ExpectedAsync(order));
        Assert.Equal(0m, (await owner.GetAsync($"/api/purchasing/rfqs/{rfq}").OkJson()).GetProperty("lines")[0].GetProperty("remaining").GetDecimal());

        // 4. A partial receipt in two batches at the receipt date's rate (50): Inventory against GRNI at the order's price.
        var receipt = await pu.ReceiveAsync(order, "2026-11-05", (60m, [(40m, "B1", "2027-06-30"), (20m, "B2", "2027-07-31")]));
        await pu.AssertBalancesAsync("2026-11-05", (Inventory, 30_000m), (Grni, -30_000m), (Vendors, 0m));
        Assert.Equal(60m, await pu.Inv.OnHandAsync(item));
        Assert.Equal(40m, await pu.ExpectedAsync(order));
        var received = await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson();
        Assert.Equal(30_000m, received.GetProperty("totalValueBase").GetDecimal());
        Assert.Equal(["B1", "B2"], received.GetProperty("lines")[0].GetProperty("lots").EnumerateArray().Select(l => l.GetProperty("batchNumber").GetString()));
        var lastPrice = (await owner.GetAsync($"/api/inventory/items/{item}/vendors").OkJson()).EnumerateArray().Single(v => v.GetProperty("partnerId").GetGuid() == v1);
        Assert.Equal((10m, "USD"), (lastPrice.GetProperty("lastPurchasePrice").GetDecimal(), lastPrice.GetProperty("lastPurchaseCurrency").GetString()));
        var progress = (await owner.GetAsync($"/api/purchasing/orders/{order}").OkJson()).GetProperty("lines")[0].GetProperty("progress");
        Assert.Equal((60m, 40m), (progress.GetProperty("received").GetDecimal(), progress.GetProperty("remaining").GetDecimal()));

        // 5. The bill from the receipt at the vendor's price (10.5 USD, within the 10% price tolerance) at the bill date's rate (51): GRNI cleared at
        // the receipt's 30,000, the difference (price and rate) to the stock, input VAT, the vendor's payable.
        var bill = Pu.Id(await owner.PostJson("/api/purchasing/bills/from-receipts", new
        {
            documentDate = "2026-11-10", receiptIds = new[] { receipt }, vendorInvoiceNumber = "INV-USD-1", vendorInvoiceDate = "2026-11-09",
        }).OkJson());
        await pu.SetBillPriceAsync(bill, 10.5m);
        await pu.PostAsync("pu.bill", bill);
        var posted = await owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson();
        Assert.Equal(("Matched", 630m, 88.2m, 718.2m, 36_628.2m), (posted.GetProperty("matchStatus").GetString(), posted.GetProperty("netTotal").GetDecimal(),
            posted.GetProperty("taxTotal").GetDecimal(), posted.GetProperty("payable").GetDecimal(), posted.GetProperty("totalBase").GetDecimal()));
        var line = posted.GetProperty("lines")[0];
        Assert.Equal((30_000m, 2_130m, 630m), (line.GetProperty("grniBase").GetDecimal(), line.GetProperty("priceDifferenceBase").GetDecimal(),
            line.GetProperty("fxDifferenceBase").GetDecimal()));
        await pu.AssertBalancesAsync("2026-11-10", (Inventory, 32_130m), (Grni, 0m), (InputVat, 4_498.2m), (Vendors, -36_628.2m));
        Assert.Equal(-36_628.2m, await pu.VendorBalanceAsync(v1));
        Assert.Equal(535.5m, (await pu.CostAsync(item)).UnitCost);
        await owner.PostJson("/api/purchasing/bills/from-receipts", new
        {
            documentDate = "2026-11-10", receiptIds = new[] { receipt }, vendorInvoiceNumber = "INV-USD-2", vendorInvoiceDate = "2026-11-09",
        }).ExpectError(409, PurchasingErrorCodes.NothingRemaining);
        await owner.PostJson("/api/purchasing/bills", new
        {
            documentDate = "2026-11-10", vendorId = v1, branchId = pu.BranchId, vendorInvoiceNumber = "INV-USD-1", vendorInvoiceDate = "2026-11-09",
            lines = new[] { new { quantity = 1m, unitPrice = 1m, accountId = pu.Account(Rent), description = "x" } },
        }).ExpectError(409, PurchasingErrorCodes.DuplicateVendorInvoice);

        // 6. The payment: a P7 voucher allocated to the bill (dollars from the pound box, at 51: no FX).
        await pu.Tr.FundBoxAsync(40_000m, "2026-11-01");
        var payment = await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-15", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } }).OkJson();
        Assert.Equal(("tr.payment", "Posted", 718.2m), (payment.GetProperty("voucher").GetProperty("typeKey").GetString(), payment.GetProperty("voucher").GetProperty("status").GetString(),
            payment.GetProperty("voucher").GetProperty("amount").GetDecimal()));
        Assert.Empty(payment.GetProperty("warnings").EnumerateArray());
        await pu.AssertBalancesAsync("2026-11-15", (Vendors, 0m), (MainCash, 40_000m - 36_628.2m), (Inventory, 32_130m), (Grni, 0m));
        Assert.Equal(0m, await pu.VendorBalanceAsync(v1));
        await pu.Inv.AssertReconciledAsync(Later, 32_130m);
        await pu.Tr.Bp.AssertReconciledAsync(Later);
        var grni = await owner.GetAsync($"/api/purchasing/reports/grni?companyId={pu.CompanyId}&asOf={Later}").OkJson();
        Assert.True(grni.GetProperty("isReconciled").GetBoolean());
        Assert.Equal(0m, grni.GetProperty("total").GetDecimal());

        // The chain's links: request → RFQ → order → receipt → bill → payment.
        var links = (await owner.GetAsync($"/api/documents/pu.order/{order}/links").OkJson()).ToString();
        Assert.Contains(receipt.ToString(), links);
        Assert.Contains(rfq.ToString(), links);
        Assert.Contains(payment.GetProperty("voucher").GetProperty("id").GetGuid().ToString(), (await owner.GetAsync($"/api/documents/pu.bill/{bill}/links").OkJson()).ToString());

        // The open and late orders: 40 still expected.
        var open = await owner.GetAsync($"/api/purchasing/reports/open-orders?companyId={pu.CompanyId}&asOf=2026-11-20").OkJson();
        Assert.Equal(40m, Assert.Single(open.GetProperty("rows").EnumerateArray()).GetProperty("remaining").GetDecimal());
    }

    [Fact]
    public async Task A_three_way_match_difference_holds_the_bill_and_blocks_its_payment_until_released_or_resolved_by_a_debit_note()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-H", "صنف المطابقة");
        var vendor = await pu.VendorAsync("مورد المطابقة");
        await pu.Tr.FundBoxAsync(10_000m, "2026-11-01");

        // Ordered and received 10 at 100; billed at 120 (20% above the order, no tolerance): the bill posts and is held.
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 10m, 100m));
        await pu.ReceiveAsync(order, "2026-11-03", (10m, []));
        var bill = await pu.BillFromOrderAsync(order, "2026-11-04", "H-1", 120m);
        var held = await owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson();
        Assert.Equal(("Exceptions", "Active"), (held.GetProperty("matchStatus").GetString(), held.GetProperty("hold").GetProperty("status").GetString()));
        var exception = Assert.Single(held.GetProperty("exceptions").EnumerateArray());
        Assert.Equal(("Price", 20m, 200m), (exception.GetProperty("kind").GetString(), exception.GetProperty("differencePercent").GetDecimal(),
            exception.GetProperty("differenceBase").GetDecimal()));
        Assert.True(Assert.Single(held.GetProperty("openItems").EnumerateArray()).GetProperty("onHold").GetBoolean());
        await pu.AssertBalancesAsync("2026-11-04", (Inventory, 1_200m), (Grni, 0m), (InputVat, 168m), (Vendors, -1_368m));
        var holds = await owner.GetAsync($"/api/purchasing/reports/holds?companyId={pu.CompanyId}").OkJson();
        Assert.Equal(bill, Assert.Single(holds.EnumerateArray()).GetProperty("billId").GetGuid());
        Assert.Contains((await owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray(), n => n.GetProperty("alertKey").GetString() == "pu.billOnHold");

        // Payment refused: from purchasing, and from the treasury screen allocating to the held bill (the subledger refuses it too).
        await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-05", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } })
            .ExpectError(409, PurchasingErrorCodes.BillOnHold);
        var item1 = Assert.Single(held.GetProperty("openItems").EnumerateArray()).GetProperty("id").GetGuid();
        await owner.PostJson("/api/treasury/payments", new
        {
            documentDate = "2026-11-05", treasuryAccountId = pu.Tr.CashBox,
            lines = new[] { new { kind = "Partner", amount = 1_368m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = item1, amount = 1_368m } } } },
        }).ExpectError(409, PartnersErrorCodes.ItemOnHold);
        var direct = Pu.Id(await owner.PostJson("/api/treasury/payments", new
        {
            documentDate = "2026-11-05", treasuryAccountId = pu.Tr.CashBox, lines = new[] { new { kind = "Partner", amount = 100m, partnerId = vendor, role = "Vendor", autoApply = true } },
        }).OkJson());
        await owner.PostJson($"/api/documents/tr.payment/{direct}/post").OkJson();
        Assert.Equal(-1_368m, (await pu.OpenItemsAsync(vendor)).Single(i => i.GetProperty("sourceType").GetString() == "pu.bill").GetProperty("remaining").GetDecimal());

        // Releasing needs pu.bills.releaseHold (not the purchasing officer's): the owner releases it with a reason; then it is paid.
        using var buyer = await pu.Inv.InviteAsync(SystemRoles.PurchasingOfficer);
        await buyer.PostJson($"/api/purchasing/bills/{bill}/release-hold", new { reason = "x" }).ExpectError(403, "PERMISSION_DENIED");
        await owner.PostJson($"/api/purchasing/bills/{bill}/release-hold", new { reason = "" }).ExpectError(400, "VALIDATION_FAILED");
        var released = await owner.PostJson($"/api/purchasing/bills/{bill}/release-hold", new { reason = "السعر الجديد متفق عليه" }).OkJson();
        Assert.Equal("Released", released.GetProperty("status").GetString());
        await owner.PostJson($"/api/purchasing/bills/{bill}/release-hold", new { reason = "again" }).ExpectError(409, PurchasingErrorCodes.NotOnHold);
        Assert.Contains((await owner.GetAsync($"/api/timeline/pu.bill/{bill}").OkJson()).EnumerateArray(), a => a.GetProperty("body").GetString() == "holdReleased");
        Assert.NotEmpty((await owner.GetAsync($"/api/audit?entityId={released.GetProperty("id").GetGuid()}").OkJson()).GetProperty("items").EnumerateArray());
        await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-06", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } }).OkJson();
        Assert.Equal(100m, await pu.VendorBalanceAsync(vendor)); // the earlier 100 payment is an unapplied debit

        // A second bill held for its price is resolved by a debit note for the difference: the hold ends, the note settles the bill, the stock
        // cost comes down by the difference.
        var order2 = await pu.OrderAsync(vendor, "2026-11-07", (item, 5m, 100m));
        await pu.ReceiveAsync(order2, "2026-11-07", (5m, []));
        var bill2 = await pu.BillFromOrderAsync(order2, "2026-11-08", "H-2", 110m);
        var bill2Dto = await owner.GetAsync($"/api/purchasing/bills/{bill2}").OkJson();
        Assert.Equal(("Active", 627m), (bill2Dto.GetProperty("hold").GetProperty("status").GetString(), bill2Dto.GetProperty("payable").GetDecimal()));
        var note = Pu.Id(await owner.PostJson("/api/purchasing/debit-notes", new
        {
            documentDate = "2026-11-09", vendorId = vendor, branchId = pu.BranchId, billId = bill2, vendorReference = "CN-77",
            lines = new[] { new { kind = "PriceDifference", billLineId = bill2Dto.GetProperty("lines")[0].GetProperty("id").GetGuid(), quantity = 5m, unitPrice = 10m } },
        }).OkJson());
        await pu.PostAsync("pu.debitNote", note);
        var resolved = await owner.GetAsync($"/api/purchasing/bills/{bill2}").OkJson();
        Assert.Equal("Resolved", resolved.GetProperty("hold").GetProperty("status").GetString());
        Assert.Equal(-570m, resolved.GetProperty("openItems").EnumerateArray().Single(i => i.GetProperty("reversalOfEntryId").ValueKind == JsonValueKind.Null)
            .GetProperty("remaining").GetDecimal());
        await pu.AssertBalancesAsync("2026-11-09", (Inventory, 1_200m + 550m - 50m), (InputVat, 168m + 77m - 7m), (Grni, 0m));
        await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-10", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill2 } } }).OkJson();
        Assert.Equal(100m, await pu.VendorBalanceAsync(vendor));
        await pu.Inv.AssertReconciledAsync(Later, 1_700m);
        await pu.Tr.Bp.AssertReconciledAsync(Later);
    }

    [Fact]
    public async Task Landed_cost_goes_to_the_stock_before_a_sale_and_is_split_between_stock_and_cogs_after_a_partial_sale()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var l = await pu.Inv.ItemAsync("PU-L", "صنف الشحن");
        var m = await pu.Inv.ItemAsync("PU-M", "صنف الجمارك");
        var vendor = await pu.VendorAsync("مورد البضاعة");
        var freight = await pu.VendorAsync("شركة الشحن");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (l, 100m, 10m), (m, 50m, 20m));
        var receipt = await pu.ReceiveAsync(order, "2026-11-02", (100m, []), (50m, []));
        var lines = (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("lines").EnumerateArray().Select(x => x.GetProperty("id").GetGuid()).ToList();
        await pu.AssertBalancesAsync("2026-11-02", (Inventory, 2_000m), (Grni, -2_000m));

        // Before any sale: 200 of freight by value (1,000 each) goes to the stock: 100 per line.
        var first = Pu.Id(await owner.PostJson("/api/purchasing/landed-costs", new
        {
            documentDate = "2026-11-03", vendorId = freight, branchId = pu.BranchId, vendorInvoiceNumber = "FR-1", vendorInvoiceDate = "2026-11-03", method = "Value",
            charges = new[] { new { description = "شحن", amount = 200m, kind = "Freight" } },
            targets = lines.Select(id => new { receiptLineId = id }).ToArray(),
        }).OkJson());
        var preview = (await owner.GetAsync($"/api/purchasing/landed-costs/{first}/preview").OkJson()).EnumerateArray().ToList();
        Assert.Equal([100m, 100m], preview.Select(p => p.GetProperty("allocatedBase").GetDecimal()));
        Assert.Equal((10m, 11m, 10m), (preview[0].GetProperty("unitCostBefore").GetDecimal(), preview[0].GetProperty("unitCostAfter").GetDecimal(),
            preview[0].GetProperty("percentOfValue").GetDecimal()));
        await pu.PostAsync("pu.landedCost", first);
        await pu.AssertBalancesAsync("2026-11-03", (Inventory, 2_200m), (Cogs, 0m), (InputVat, 28m), (Vendors, -228m));
        Assert.Equal((11m, 22m), ((await pu.CostAsync(l)).UnitCost, (await pu.CostAsync(m)).UnitCost));

        // A sale of 40 of L (as P12 will post it, through the stock ledger) at 11.
        await pu.Inv.MoveAsync("2026-11-05", "test.delivery", "DLV-1", pu.Inv.Line(l, StockDirection.Out, 40, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        await pu.AssertBalancesAsync("2026-11-05", (Inventory, 1_760m), (Cogs, 440m));

        // After it: 300 of customs on L by quantity: 60% stays in the stock (180), 40% goes to COGS (120).
        var second = Pu.Id(await owner.PostJson("/api/purchasing/landed-costs", new
        {
            documentDate = "2026-11-06", vendorId = freight, branchId = pu.BranchId, vendorInvoiceNumber = "FR-2", vendorInvoiceDate = "2026-11-06", method = "Quantity",
            charges = new[] { new { description = "جمارك", amount = 300m, kind = "Customs" } },
            targets = new[] { new { receiptLineId = lines[0] } },
        }).OkJson());
        await pu.PostAsync("pu.landedCost", second);
        await pu.AssertBalancesAsync("2026-11-06", (Inventory, 1_940m), (Cogs, 560m), (InputVat, 28m + 42m), (Vendors, -228m - 342m));
        Assert.Equal(14m, (await pu.CostAsync(l)).UnitCost);
        await pu.Inv.AssertReconciledAsync(Later, 1_940m);
        await pu.Tr.Bp.AssertReconciledAsync(Later);

        // Manual amounts must add up to the charges.
        await owner.PostJson("/api/purchasing/landed-costs", new
        {
            documentDate = "2026-11-07", vendorId = freight, branchId = pu.BranchId, vendorInvoiceNumber = "FR-3", vendorInvoiceDate = "2026-11-07", method = "Manual",
            charges = new[] { new { description = "تأمين", amount = 100m, kind = "Insurance" } },
            targets = new[] { new { receiptLineId = lines[0], manualAmount = (decimal?)60m }, new { receiptLineId = lines[1], manualAmount = (decimal?)30m } },
        }).ExpectError(400, PurchasingErrorCodes.AllocationInvalid);
    }

    // ---------------------------------------------------------------------------------------------
    // Warehouse flows, replenishment, returns
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_receipt_of_a_three_step_warehouse_is_completed_and_posted_by_its_flow_with_what_really_came()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var ops = new Ops(pu.Inv);
        await ops.StepsAsync(pu.WarehouseId, receipt: 3, delivery: 1);
        var item = await pu.Inv.ItemAsync("PU-3", "صنف الفحص", tracking: "Batch", hasExpiry: true);
        var vendor = await pu.VendorAsync("مورد الفحص");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 30m, 5m));
        var receipt = Pu.Id(await owner.PostJson($"/api/purchasing/orders/{order}/receipt", new { documentDate = "2026-11-04" }).OkJson());
        await owner.PostJson($"/api/documents/pu.receipt/{receipt}/post").ExpectError(409, PurchasingErrorCodes.ReceiptInWarehouseFlow);
        var flow = await owner.PostJson($"/api/purchasing/receipts/{receipt}/start-flow").OkJson();
        Assert.Equal(3, flow.GetProperty("steps").GetInt32());
        var flowId = Pu.Id(flow);
        var lineId = (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();
        await owner.PutJson($"/api/purchasing/receipts/{receipt}", new { documentDate = "2026-11-04", lines = new[] { new { orderLineId = Guid.Empty, quantity = 1m } } })
            .ExpectError(409, PurchasingErrorCodes.FlowStarted);

        // The storekeeper cannot receive beyond the order (no tolerance): the receipt refuses the step.
        using var keeper = await pu.Inv.InviteAsync(SystemRoles.Storekeeper);
        await keeper.PostJson($"/api/inventory/flows/{flowId}/steps", new
        {
            step = "Receive", date = "2026-11-04", lines = new[] { new { sourceLineKey = lineId.ToString(), quantity = 31m, batchNumber = "F1", expiryDate = "2027-05-01" } },
        }).ExpectError(409, PurchasingErrorCodes.OverTolerance);
        Assert.Equal(0m, (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("lines")[0].GetProperty("baseQuantity").GetDecimal());

        // Receive (with the batch), inspect (2 rejected to Damaged), put away: the receipt is told each step and posts when the flow is done.
        await ops.StepAsync(flowId, new { step = "Receive", date = "2026-11-04", lines = new[] { new { sourceLineKey = lineId.ToString(), quantity = 30m, batchNumber = "F1", expiryDate = "2027-05-01" } } });
        var draft = await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson();
        Assert.Equal(("Draft", 30m, 150m), (draft.GetProperty("status").GetString(), draft.GetProperty("lines")[0].GetProperty("baseQuantity").GetDecimal(),
            draft.GetProperty("totalValueBase").GetDecimal()));
        await pu.AssertBalancesAsync("2026-11-04", (Inventory, 150m), (Grni, -150m));
        await ops.StepAsync(flowId, new { step = "Inspect", date = "2026-11-04", lines = new[] { new { sourceLineKey = lineId.ToString(), quantity = 28m, rejectedQuantity = 2m } } });
        await keeper.PostJson($"/api/inventory/flows/{flowId}/steps", new { step = "PutAway", date = "2026-11-05" }).OkJson(); // the storekeeper's step posts the receipt
        var done = await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson();
        Assert.Equal("Posted", done.GetProperty("status").GetString());
        Assert.StartsWith("GRN-2026-", done.GetProperty("number").GetString());
        var line = done.GetProperty("lines")[0];
        Assert.Equal((30m, 2m, 150m), (line.GetProperty("baseQuantity").GetDecimal(), line.GetProperty("rejectedBaseQuantity").GetDecimal(), line.GetProperty("valueBase").GetDecimal()));
        Assert.Equal("F1", Assert.Single(line.GetProperty("lots").EnumerateArray()).GetProperty("batchNumber").GetString());
        var locations = await ops.LocationsAsync(pu.WarehouseId);
        Assert.Equal((28m, 2m), (await ops.QtyAsync(item, locations["Default"], "F1"), await ops.QtyAsync(item, locations["Damaged"], "F1")));
        Assert.Equal(0m, await pu.ExpectedAsync(order));
        await pu.AssertBalancesAsync(Later, (Inventory, 150m), (Grni, -150m));
        await pu.Inv.AssertReconciledAsync(Later, 150m);
        Assert.True((await owner.GetAsync($"/api/purchasing/reports/grni?companyId={pu.CompanyId}").OkJson()).GetProperty("isReconciled").GetBoolean());
    }

    [Fact]
    public async Task Replenishment_suggestions_to_buy_become_purchase_request_drafts()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-R", "صنف إعادة الطلب");
        var vendor = await pu.VendorAsync("المورد المفضل");
        await owner.PostJson("/api/inventory/replenishment/rules", new { warehouseId = pu.WarehouseId, itemId = item, minQuantity = 10m, maxQuantity = 50m, preferredVendorId = vendor })
            .OkJson();
        await owner.PostJson("/api/inventory/replenishment/run", new { companyId = pu.CompanyId }).OkJson();
        var suggestion = Assert.Single((await owner.PostJson("/api/lists/inv.replenishment/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        var converted = await owner.PostJson("/api/inventory/replenishment/suggestions/convert", new { suggestionIds = new[] { Pu.Id(suggestion) } }).OkJson();
        var document = Assert.Single(converted.GetProperty("documents").EnumerateArray());
        Assert.Equal("pu.request", document.GetProperty("documentType").GetString());
        Assert.Empty(converted.GetProperty("recorded").EnumerateArray());
        var request = await owner.GetAsync($"/api/purchasing/requests/{document.GetProperty("documentId").GetGuid()}").OkJson();
        Assert.Equal(("Replenishment", "Draft"), (request.GetProperty("origin").GetString(), request.GetProperty("status").GetString()));
        var line = Assert.Single(request.GetProperty("lines").EnumerateArray());
        Assert.Equal((item, 50m, vendor), (line.GetProperty("itemId").GetGuid(), line.GetProperty("quantity").GetDecimal(), line.GetProperty("suggestedVendorId").GetGuid()));
    }

    [Fact]
    public async Task A_return_leaves_at_its_receipt_cost_lowers_grni_before_billing_and_gets_a_debit_note_after()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-RT", "صنف المرتجع", tracking: "Batch");
        var vendor = await pu.VendorAsync("مورد المرتجع");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 30m, 50m));
        var receipt = await pu.ReceiveAsync(order, "2026-11-03", (30m, [(20m, "R1", null), (10m, "R2", null)]));
        var receiptLine = (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();

        // Before any bill: 4 of batch R2 go back; GRNI comes down by their cost (200), no debit note.
        var early = Pu.Id(await owner.PostJson($"/api/purchasing/receipts/{receipt}/return", new { documentDate = "2026-11-04", lines = new[] { new { lineId = receiptLine, quantity = 4m } } })
            .OkJson());
        await owner.PutJson($"/api/purchasing/returns/{early}", new
        {
            documentDate = "2026-11-04", reason = "تالف", lines = new[] { new { receiptLineId = receiptLine, quantity = 4m, batchNumber = "R2" } },
        }).OkJson();
        await pu.PostAsync("pu.return", early);
        var earlyDto = await owner.GetAsync($"/api/purchasing/returns/{early}").OkJson();
        Assert.Equal((200m, 4m, 0m), (earlyDto.GetProperty("totalCostBase").GetDecimal(), earlyDto.GetProperty("lines")[0].GetProperty("unbilledBaseQuantity").GetDecimal(),
            earlyDto.GetProperty("lines")[0].GetProperty("billedBaseQuantity").GetDecimal()));
        Assert.Equal(JsonValueKind.Null, earlyDto.GetProperty("debitNoteId").ValueKind);
        await pu.AssertBalancesAsync("2026-11-04", (Inventory, 1_300m), (Grni, -1_300m));
        Assert.Equal(26m, await pu.Inv.OnHandAsync(item));

        // The bill takes what is left (26); then 5 more go back: they were billed, so the return makes a debit note draft at the bill's price.
        var bill = Pu.Id(await owner.PostJson("/api/purchasing/bills/from-receipts", new
        {
            documentDate = "2026-11-05", receiptIds = new[] { receipt }, vendorInvoiceNumber = "RT-1", vendorInvoiceDate = "2026-11-05",
        }).OkJson());
        Assert.Equal(26m, (await owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson()).GetProperty("lines")[0].GetProperty("quantity").GetDecimal());
        await pu.PostAsync("pu.bill", bill);
        await pu.AssertBalancesAsync("2026-11-05", (Grni, 0m), (Vendors, -1_482m)); // 26 × 50 = 1,300 + 14% VAT
        var late = Pu.Id(await owner.PostJson($"/api/purchasing/receipts/{receipt}/return", new { documentDate = "2026-11-06", lines = new[] { new { lineId = receiptLine, quantity = 5m } } })
            .OkJson());
        await owner.PutJson($"/api/purchasing/returns/{late}", new
        {
            documentDate = "2026-11-06", lines = new[] { new { receiptLineId = receiptLine, quantity = 5m, batchNumber = "R1" } },
        }).OkJson();
        await owner.PutJson($"/api/purchasing/returns/{late}", new
        {
            documentDate = "2026-11-06", lines = new[] { new { receiptLineId = receiptLine, quantity = 27m } },
        }).ExpectError(409, PurchasingErrorCodes.ReturnExceedsReceived);
        await pu.PostAsync("pu.return", late);
        var lateDto = await owner.GetAsync($"/api/purchasing/returns/{late}").OkJson();
        Assert.Equal((250m, 5m), (lateDto.GetProperty("totalCostBase").GetDecimal(), lateDto.GetProperty("lines")[0].GetProperty("billedBaseQuantity").GetDecimal()));
        await pu.AssertBalancesAsync("2026-11-06", (Inventory, 1_050m), (Grni, 250m));
        var note = lateDto.GetProperty("debitNoteId").GetGuid();
        var noteDto = await owner.GetAsync($"/api/purchasing/debit-notes/{note}").OkJson();
        Assert.Equal(("Draft", 250m, 35m, 285m), (noteDto.GetProperty("status").GetString(), noteDto.GetProperty("netTotal").GetDecimal(), noteDto.GetProperty("taxTotal").GetDecimal(),
            noteDto.GetProperty("payable").GetDecimal()));
        await pu.PostAsync("pu.debitNote", note);
        // The note: Vendor 285 / GRNI 250 (the goods' cost) / input VAT 35; it settles the bill.
        await pu.AssertBalancesAsync("2026-11-06", (Grni, 0m), (Vendors, -1_197m), (InputVat, 182m - 35m), (Inventory, 1_050m));
        Assert.Equal(-1_197m, await pu.VendorBalanceAsync(vendor));
        Assert.Equal(21m, await pu.Inv.OnHandAsync(item));
        await pu.Inv.AssertReconciledAsync(Later, 1_050m);
        await pu.Tr.Bp.AssertReconciledAsync(Later);
        Assert.True((await owner.GetAsync($"/api/purchasing/reports/grni?companyId={pu.CompanyId}").OkJson()).GetProperty("isReconciled").GetBoolean());
        var rating = Assert.Single((await owner.GetAsync($"/api/purchasing/reports/vendor-rating?companyId={pu.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson()).EnumerateArray());
        Assert.Equal((30m, 9m, 30m), (rating.GetProperty("receivedQuantity").GetDecimal(), rating.GetProperty("returnedQuantity").GetDecimal(), rating.GetProperty("returnRatePercent").GetDecimal()));
    }

    // ---------------------------------------------------------------------------------------------
    // Expense bills, withholding, advances
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task An_expense_bill_posts_the_expense_input_vat_and_the_tax_withheld_from_the_vendors_profile()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var codes = (await owner.GetAsync("/api/tax/codes?country=EG").OkJson()).EnumerateArray().ToDictionary(c => c.GetProperty("code").GetString()!, Pu.Id);
        var landlord = await pu.VendorAsync("مؤجر المخزن");
        await owner.PutJson($"/api/tax/partners/{landlord}/profile", new { purchaseWithholdingCodeId = codes["WHT-W004"] }).OkJson();

        // Rent of 1,000: 14% VAT (the company's default category), 3% withheld (W004 on the vendor's profile): the vendor is owed 1,110.
        var bill = Pu.Id(await owner.PostJson("/api/purchasing/bills", new
        {
            documentDate = "2026-11-05", vendorId = landlord, branchId = pu.BranchId, vendorInvoiceNumber = "RENT-2611", vendorInvoiceDate = "2026-11-01", dueDate = "2026-11-20",
            lines = new[] { new { quantity = 1m, unitPrice = 1_000m, accountId = pu.Account(Rent), description = "إيجار نوفمبر" } },
        }).OkJson());
        var draft = await owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson();
        Assert.Equal(("Expense", 140m, 30m, 1_110m), (draft.GetProperty("lines")[0].GetProperty("kind").GetString(), draft.GetProperty("taxTotal").GetDecimal(),
            draft.GetProperty("withholdingTotal").GetDecimal(), draft.GetProperty("payable").GetDecimal()));
        await pu.PostAsync("pu.bill", bill);
        await pu.AssertBalancesAsync("2026-11-05", (Rent, 1_000m), (InputVat, 140m), (WithholdingPayable, -30m), (Vendors, -1_110m));
        var posted = await owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson();
        Assert.Equal(("NotApplicable", "2026-11-20"), (posted.GetProperty("matchStatus").GetString(), posted.GetProperty("dueDate").GetString()));

        // Found by the vendor's invoice number; then paid.
        Assert.Contains((await owner.GetAsync("/api/search?q=RENT-2611").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "pu.bills");
        await pu.Tr.FundBoxAsync(2_000m, "2026-11-01");
        var paid = await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-06", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } }).OkJson();
        Assert.Equal(1_110m, paid.GetProperty("voucher").GetProperty("amount").GetDecimal());
        await pu.AssertBalancesAsync("2026-11-06", (Vendors, 0m), (MainCash, 890m), (WithholdingPayable, -30m));
        await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-06", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } })
            .ExpectError(409, PurchasingErrorCodes.NothingToPay);
        await pu.Tr.Bp.AssertReconciledAsync(Later);
    }

    [Fact]
    public async Task An_advance_on_an_order_goes_to_vendor_advances_and_is_applied_to_the_orders_bill()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-AD", "صنف الدفعة المقدمة");
        var vendor = await pu.VendorAsync("مورد الدفعة المقدمة");
        await pu.Tr.FundBoxAsync(5_000m, "2026-11-01");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 10m, 100m));
        var advance = await owner.PostJson($"/api/purchasing/orders/{order}/advance", new { date = "2026-11-02", treasuryAccountId = pu.Tr.CashBox, amount = 500m }).OkJson();
        Assert.Equal(("Posted", 500m), (advance.GetProperty("voucher").GetProperty("status").GetString(), advance.GetProperty("voucher").GetProperty("amount").GetDecimal()));
        await pu.AssertBalancesAsync("2026-11-02", (VendorAdvances, 500m), (MainCash, 4_500m), (Vendors, 0m));

        await pu.ReceiveAsync(order, "2026-11-03", (10m, []));
        var bill = await pu.BillFromOrderAsync(order, "2026-11-04", "AD-1", 100m);
        await pu.AssertBalancesAsync("2026-11-04", (Vendors, -1_140m), (VendorAdvances, 500m));
        await owner.PostJson($"/api/purchasing/bills/{bill}/apply-advances", new { date = "2026-11-05" }).OkJson();
        await pu.AssertBalancesAsync("2026-11-05", (VendorAdvances, 0m), (Vendors, -640m));
        await owner.PostJson($"/api/purchasing/bills/{bill}/apply-advances", new { date = "2026-11-05" }).ExpectError(409, PurchasingErrorCodes.NothingToApply);
        var paid = await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-06", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill } } }).OkJson();
        Assert.Equal(640m, paid.GetProperty("voucher").GetProperty("amount").GetDecimal());
        await pu.AssertBalancesAsync("2026-11-06", (Vendors, 0m), (VendorAdvances, 0m), (MainCash, 3_860m));
        Assert.Equal(0m, await pu.VendorBalanceAsync(vendor));
        await pu.Tr.Bp.AssertReconciledAsync(Later);
    }

    // ---------------------------------------------------------------------------------------------
    // Segregation of duties, hidden prices
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task The_creator_of_an_order_paying_its_vendor_is_warned_and_audited_or_refused_by_the_companys_policy()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-SD", "صنف الفصل");
        var vendor = await pu.VendorAsync("مورد الفصل");
        await pu.Tr.FundBoxAsync(10_000m, "2026-11-01");
        var role = Pu.Id(await owner.PostJson("/api/roles", new
        {
            nameAr = "مشتريات وخزينة", nameEn = "Buyer and payer", requiresTwoFactor = false,
            permissions = new[]
            {
                "pu.orders.view", "pu.orders.create", "pu.orders.edit", "pu.orders.post", "pu.bills.view", "tr.payments.view", "tr.payments.create", "tr.payments.post",
                "tr.accounts.view", "sensitive.allTreasuryAccounts", "sensitive.viewPurchasePrice",
            },
        }).OkJson());
        using var buyer = await pu.Inv.InviteAsync(role, new { allBranches = true });

        async Task<(Guid Order, Guid Bill)> BoughtByTheBuyerAsync(string invoice)
        {
            var order = Pu.Id(await buyer.PostJson("/api/purchasing/orders", new
            {
                documentDate = "2026-11-02", vendorId = vendor, branchId = pu.BranchId, warehouseId = pu.WarehouseId, lines = new[] { new { itemId = item, quantity = 10m, unitPrice = 50m } },
            }).OkJson());
            await pu.PostAsync("pu.order", order, buyer);
            await pu.ReceiveAsync(order, "2026-11-03", (10m, []));
            return (order, await pu.BillFromOrderAsync(order, "2026-11-04", invoice, 50m));
        }

        // Warn (the default): the payment goes through with a warning, in the audit log and on the bill's timeline.
        var (order1, bill1) = await BoughtByTheBuyerAsync("SD-1");
        var paid = await buyer.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-05", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill1 } } }).OkJson();
        var number = (await owner.GetAsync($"/api/purchasing/orders/{order1}").OkJson()).GetProperty("number").GetString()!;
        Assert.Contains(number, Assert.Single(paid.GetProperty("warnings").EnumerateArray()).GetString());
        Assert.Equal("Posted", paid.GetProperty("voucher").GetProperty("status").GetString());
        Assert.Contains((await owner.GetAsync("/api/audit?action=CreatorPaidVendor").OkJson()).GetProperty("items").EnumerateArray(),
            a => a.GetProperty("entityId").GetString() == paid.GetProperty("voucher").GetProperty("id").GetGuid().ToString());
        Assert.Contains((await owner.GetAsync($"/api/timeline/pu.bill/{bill1}").OkJson()).EnumerateArray(), a => a.GetProperty("body").GetString() == "creatorPaid");

        // Refuse: neither the purchasing screen nor the treasury screen lets the creator pay; someone else pays without a warning.
        await pu.SettingsAsync(creatorPayment: "Refuse");
        var (_, bill2) = await BoughtByTheBuyerAsync("SD-2");
        await buyer.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-05", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill2 } } })
            .ExpectError(409, PurchasingErrorCodes.CreatorCannotPay);
        var open = (await pu.OpenItemsAsync(vendor)).Single(i => i.GetProperty("sourceId").GetGuid() == bill2);
        var direct = Pu.Id(await buyer.PostJson("/api/treasury/payments", new
        {
            documentDate = "2026-11-05", treasuryAccountId = pu.Tr.CashBox,
            lines = new[] { new { kind = "Partner", amount = 570m, partnerId = vendor, role = "Vendor", allocations = new[] { new { entryId = Pu.Id(open), amount = 570m } } } },
        }).OkJson());
        await buyer.PostJson($"/api/documents/tr.payment/{direct}/post").ExpectError(409, PurchasingErrorCodes.CreatorCannotPay);
        Assert.Equal(-570m, (await pu.OpenItemsAsync(vendor)).Single(i => i.GetProperty("sourceId").GetGuid() == bill2).GetProperty("remaining").GetDecimal());
        var byOwner = await owner.PostJson("/api/purchasing/bills/pay", new { date = "2026-11-06", treasuryAccountId = pu.Tr.CashBox, bills = new[] { new { billId = bill2 } } }).OkJson();
        Assert.Empty(byOwner.GetProperty("warnings").EnumerateArray());
        Assert.Equal(0m, await pu.VendorBalanceAsync(vendor));
    }

    [Fact]
    public async Task Purchase_prices_are_hidden_without_the_permission_in_documents_list_exports_and_reports_and_cannot_be_typed()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-HP", "صنف السعر المخفي");
        var vendor = await pu.VendorAsync("مورد السعر");
        await owner.PostJson("/api/purchasing/price-lists", new { partnerId = vendor, itemId = item, unitPrice = 42m, currencyCode = "EGP", validFrom = "2026-01-01" }).OkJson();
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 10m, 40m));
        var role = Pu.Id(await owner.PostJson("/api/roles", new
        {
            nameAr = "مشتريات بدون أسعار", nameEn = "Buyer without prices", requiresTwoFactor = false,
            permissions = new[] { "pu.orders.view", "pu.orders.create", "pu.orders.edit", "pu.orders.export", "pu.reports.view", "pu.reports.export" },
        }).OkJson());
        using var clerk = await pu.Inv.InviteAsync(role, new { allBranches = true });

        // The document: quantities yes, prices and amounts no.
        var seen = await clerk.GetAsync($"/api/purchasing/orders/{order}").OkJson();
        Assert.Equal(10m, seen.GetProperty("lines")[0].GetProperty("quantity").GetDecimal());
        Assert.All(new[] { (seen, "total"), (seen, "netTotal"), (seen.GetProperty("lines")[0], "unitPrice"), (seen.GetProperty("lines")[0], "netAmount") },
            x => Assert.False(x.Item1.TryGetProperty(x.Item2, out var v) && v.ValueKind != JsonValueKind.Null, x.Item2));
        Assert.Equal(400m, (await owner.GetAsync($"/api/purchasing/orders/{order}").OkJson()).GetProperty("netTotal").GetDecimal());

        // The list export and the report export drop the amount columns.
        Assert.DoesNotContain("Total", await Pu.HeadersAsync(clerk, "/api/lists/pu.orders/export?format=xlsx&lang=en", post: true));
        Assert.Contains("Total", await Pu.HeadersAsync(owner, "/api/lists/pu.orders/export?format=xlsx&lang=en", post: true));
        var report = $"/api/purchasing/reports/open-orders/export?companyId={pu.CompanyId}&format=xlsx&lang=en";
        Assert.DoesNotContain("Remaining amount", await Pu.HeadersAsync(clerk, report));
        Assert.Contains("Remaining amount", await Pu.HeadersAsync(owner, report));
        Assert.Contains("Remaining", await Pu.HeadersAsync(clerk, report));

        // Writing: a typed price is refused; without one the vendor's price list prices the line.
        object Body(decimal? price) => new
        {
            documentDate = "2026-11-02", vendorId = vendor, branchId = pu.BranchId, warehouseId = pu.WarehouseId, lines = new[] { new { itemId = item, quantity = 5m, unitPrice = price } },
        };
        await clerk.PostJson("/api/purchasing/orders", Body(1m)).ExpectError(403, "PERMISSION_DENIED");
        var draft = Pu.Id(await clerk.PostJson("/api/purchasing/orders", Body(null)).OkJson());
        var priced = (await owner.GetAsync($"/api/purchasing/orders/{draft}").OkJson()).GetProperty("lines")[0];
        Assert.Equal((42m, "PriceList"), (priced.GetProperty("unitPrice").GetDecimal(), priced.GetProperty("priceSource").GetString()));
        await clerk.GetAsync($"/api/purchasing/orders/price?vendorId={vendor}&itemId={item}&currency=EGP&date=2026-11-02").ExpectError(403, "PERMISSION_DENIED");
        Assert.Equal(42m, (await owner.GetAsync($"/api/purchasing/orders/price?vendorId={vendor}&itemId={item}&currency=EGP&date=2026-11-02").OkJson())
            .GetProperty("unitPrice").GetDecimal());
    }

    [Fact]
    public async Task The_journal_of_a_posted_receipt_and_bill_is_shown_only_to_users_who_may_see_purchase_prices()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var item = await pu.Inv.ItemAsync("PU-JR", "صنف القيد المخفي");
        var vendor = await pu.VendorAsync("مورد القيد");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 10m, 40m));
        var receipt = await pu.ReceiveAsync(order, "2026-11-03", (10m, []));
        var bill = await pu.BillFromOrderAsync(order, "2026-11-04", "JR-1", 40m);
        string[] view = ["pu.receipts.view", "pu.bills.view"];
        async Task<HttpClient> ClerkAsync(string name, params string[] permissions) =>
            await pu.Inv.InviteAsync(Pu.Id(await owner.PostJson("/api/roles", new { nameAr = name, nameEn = name, requiresTwoFactor = false, permissions }).OkJson()),
                new { allBranches = true });
        async Task<int> JournalAsync(HttpClient client, string url) => (await client.GetAsync(url).OkJson()).GetProperty("ledgerEntries").GetArrayLength();

        // The storekeeper receives without prices: the receipt's journal (its value) stays hidden, as on its lines.
        using var keeper = await pu.Inv.InviteAsync(SystemRoles.Storekeeper);
        Assert.Equal(0, await JournalAsync(keeper, $"/api/purchasing/receipts/{receipt}"));
        using var blind = await ClerkAsync("قيد بدون أسعار", view);
        Assert.Equal(0, await JournalAsync(blind, $"/api/purchasing/receipts/{receipt}"));
        Assert.Equal(0, await JournalAsync(blind, $"/api/purchasing/bills/{bill}"));

        // With the permission (and for the owner) the journal is there.
        using var seeing = await ClerkAsync("قيد بالأسعار", [.. view, Permissions.Sensitive.ViewPurchasePrice]);
        Assert.True(await JournalAsync(seeing, $"/api/purchasing/receipts/{receipt}") > 0);
        Assert.True(await JournalAsync(seeing, $"/api/purchasing/bills/{bill}") > 0);
        Assert.True(await JournalAsync(owner, $"/api/purchasing/receipts/{receipt}") > 0);
        Assert.True(await JournalAsync(owner, $"/api/purchasing/bills/{bill}") > 0);
    }

    // ---------------------------------------------------------------------------------------------
    // Module gating, tenants, branches
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Turning_purchasing_off_hides_its_api_but_a_receipt_flow_in_progress_and_the_contracts_keep_working()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var ops = new Ops(pu.Inv);
        await ops.StepsAsync(pu.WarehouseId, receipt: 2, delivery: 1);
        var item = await pu.Inv.ItemAsync("PU-OFF", "صنف الإيقاف");
        var vendor = await pu.VendorAsync("مورد الإيقاف");
        var order = await pu.OrderAsync(vendor, "2026-11-02", (item, 8m, 25m));
        var receipt = Pu.Id(await owner.PostJson($"/api/purchasing/orders/{order}/receipt", new { documentDate = "2026-11-03" }).OkJson());
        var flowId = Pu.Id(await owner.PostJson($"/api/purchasing/receipts/{receipt}/start-flow").OkJson());
        var lineId = (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();

        await pu.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory"]);
        await owner.GetAsync($"/api/purchasing/orders/{order}").ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/purchasing/requests", new { }).ExpectError(403, "MODULE_DISABLED");
        await owner.GetAsync($"/api/purchasing/reports/grni?companyId={pu.CompanyId}").ExpectError(403, "MODULE_DISABLED");

        // The warehouse finishes the receipt: the GRN posts.
        await ops.StepAsync(flowId, new { step = "Receive", date = "2026-11-03", lines = new[] { new { sourceLineKey = lineId.ToString(), quantity = 8m } } });
        await ops.StepAsync(flowId, new { step = "PutAway", date = "2026-11-03" });
        await pu.AssertBalancesAsync(Later, (Inventory, 200m), (Grni, -200m));
        Assert.Equal(8m, await pu.Inv.OnHandAsync(item));

        // The contracts other modules use still answer.
        var info = await ops.ScopeAsync(sp => sp.GetRequiredService<IPurchaseOrders>().FindAsync(order));
        Assert.Equal((8m, 0m), (info!.Lines[0].ReceivedBaseQuantity, info.Lines[0].RemainingBaseQuantity));
        var lines = await ops.ScopeAsync(sp => sp.GetRequiredService<ILandedCosts>().ReceiptLinesAsync([order]));
        Assert.Equal((item, 8m, 200m), (Assert.Single(lines).ItemId, lines[0].BaseQuantity, lines[0].ValueBase));
        await ops.ScopeAsync(async sp =>
        {
            await sp.GetRequiredService<IPurchaseOrders>().RecordConfirmationAsync(new OrderConfirmation(order, new DateOnly(2026, 11, 10), "VC-1"));
            return true;
        });

        // Back on: the receipt is posted and the confirmation recorded.
        await pu.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing"]);
        Assert.Equal("Posted", (await owner.GetAsync($"/api/purchasing/receipts/{receipt}").OkJson()).GetProperty("status").GetString());
        Assert.Equal("VC-1", Assert.Single((await owner.GetAsync($"/api/purchasing/orders/{order}").OkJson()).GetProperty("confirmations").EnumerateArray())
            .GetProperty("vendorReference").GetString());
    }

    [Fact]
    public async Task Another_tenant_sees_nothing_of_a_tenants_purchasing_and_cannot_use_its_vendors()
    {
        var a = await Pu.SetupAsync(Factory);
        var b = await Pu.SetupAsync(Factory);
        var item = await a.Inv.ItemAsync("PU-T", "صنف المستأجر");
        var vendor = await a.VendorAsync("مورد المستأجر");
        var order = await a.OrderAsync(vendor, "2026-11-02", (item, 1m, 10m));
        var receipt = await a.ReceiveAsync(order, "2026-11-02", (1m, []));
        var bill = await a.BillFromOrderAsync(order, "2026-11-03", "TENANT-A-1", 10m);

        var other = b.Owner;
        await other.GetAsync($"/api/purchasing/orders/{order}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/purchasing/receipts/{receipt}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/purchasing/bills/{bill}").ExpectError(404, "NOT_FOUND");
        await other.PostJson($"/api/documents/pu.order/{order}/cancel", new { reason = "x" }).ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/print/pu.bill/{bill}").ExpectError(404, "NOT_FOUND");
        Assert.Empty((await other.PostJson("/api/lists/pu.bills/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        Assert.DoesNotContain((await other.GetAsync("/api/search?q=TENANT-A-1").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "pu.bills");
        await other.PostJson("/api/purchasing/orders", new
        {
            documentDate = "2026-11-02", vendorId = vendor, branchId = b.BranchId, warehouseId = b.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m, unitPrice = 1m } },
        }).ExpectError(400, "VALIDATION_FAILED");
        Assert.Equal(0m, (await other.GetAsync($"/api/purchasing/reports/grni?companyId={b.CompanyId}").OkJson()).GetProperty("total").GetDecimal());
        Assert.Single((await a.Owner.PostJson("/api/lists/pu.bills/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
    }

    [Fact]
    public async Task A_buyer_limited_to_a_branch_sees_and_creates_only_that_branchs_purchasing_documents()
    {
        var pu = await Pu.SetupAsync(Factory);
        var owner = pu.Owner;
        var ops = new Ops(pu.Inv);
        var alex = await ops.BranchAsync("ALX");
        var alexWarehouse = await ops.WarehouseAsync(alex, "مخزن إسكندرية");
        var item = await pu.Inv.ItemAsync("PU-BR", "صنف الفروع");
        var vendor = await pu.VendorAsync("مورد الفروع");
        object Body(Guid branch, Guid warehouse) => new
        {
            documentDate = "2026-11-02", vendorId = vendor, branchId = branch, warehouseId = warehouse, lines = new[] { new { itemId = item, quantity = 1m, unitPrice = 10m } },
        };
        var cairo = Pu.Id(await owner.PostJson("/api/purchasing/orders", Body(pu.BranchId, pu.WarehouseId)).OkJson());
        var alexandria = Pu.Id(await owner.PostJson("/api/purchasing/orders", Body(alex, alexWarehouse)).OkJson());
        var roles = await owner.GetAsync("/api/roles").OkJson();
        var officer = roles.EnumerateArray().Single(r => r.TryGetProperty("key", out var k) && k.GetString() == SystemRoles.PurchasingOfficer).GetProperty("id").GetGuid();
        using var buyer = await pu.Inv.InviteAsync(officer, new { allBranches = false, branchIds = new[] { pu.BranchId }, ownCustomersOnly = false });

        await buyer.GetAsync($"/api/purchasing/orders/{cairo}").OkJson();
        await buyer.GetAsync($"/api/purchasing/orders/{alexandria}").ExpectError(404, "NOT_FOUND");
        Assert.Equal([cairo], (await buyer.PostJson("/api/lists/pu.orders/query", new { }).OkJson()).GetProperty("items").EnumerateArray().Select(Pu.Id));
        await buyer.PostJson("/api/purchasing/orders", Body(alex, alexWarehouse)).ExpectError(403, "BRANCH_OUT_OF_SCOPE");
        await buyer.PostJson("/api/purchasing/orders", Body(pu.BranchId, pu.WarehouseId)).OkJson();
        await buyer.PostJson($"/api/documents/pu.order/{alexandria}/post").ExpectError(404, "NOT_FOUND");
    }

    [Fact]
    public async Task A_100_line_receipt_and_a_100_line_bill_with_price_differences_post_within_the_budget()
    {
        var pu = await Pu.SetupAsync(Factory);
        await pu.SettingsAsync(matchPricePercent: 50);
        var vendor = await pu.VendorAsync("مورد الأداء");
        var items = new List<Guid>();
        for (var i = 0; i < 100; i++)
        {
            items.Add(await pu.Inv.ItemAsync($"PP-{i:000}", $"صنف {i}"));
        }

        // Warm-up: one line through the whole chain.
        var warm = await pu.OrderAsync(vendor, "2026-11-01", (items[0], 1m, 1m));
        await pu.ReceiveAsync(warm, "2026-11-01", (1m, []));
        await pu.BillFromOrderAsync(warm, "2026-11-01", "PERF-0", 1m);

        var order = await pu.OrderAsync(vendor, "2026-11-02", items.Select((id, i) => (id, 10m + i, 2m)).ToArray());
        var receipt = Pu.Id(await pu.Owner.PostJson($"/api/purchasing/orders/{order}/receipt", new { documentDate = "2026-11-03" }).OkJson());
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await pu.PostAsync("pu.receipt", receipt);
        var receiptTime = watch.Elapsed;

        var bill = Pu.Id(await pu.Owner.PostJson("/api/purchasing/bills/from-receipts", new
        {
            documentDate = "2026-11-04", receiptIds = new[] { receipt }, vendorInvoiceNumber = "PERF-100", vendorInvoiceDate = "2026-11-04",
        }).OkJson());
        await pu.SetBillPriceAsync(bill, 2.5m);
        watch.Restart();
        await pu.PostAsync("pu.bill", bill);
        var billTime = watch.Elapsed;

        var quantity = items.Select((_, i) => 10m + i).Sum();
        await pu.AssertBalancesAsync(Later, (Inventory, 1m + quantity * 2.5m), (Grni, 0m));
        await pu.Inv.AssertReconciledAsync(Later, 1m + quantity * 2.5m);
        var times = $"Posting a 100-line receipt took {receiptTime.TotalMilliseconds:0} ms, a 100-line bill {billTime.TotalMilliseconds:0} ms.";
        // The receipt includes its one-step warehouse flow (P10 budgets the 100-line receive step alone at 5 s), the expected receipts and the last prices.
        Assert.True(receiptTime < TimeSpan.FromSeconds(8) && billTime < TimeSpan.FromSeconds(5), times);
    }
}

/// <summary>A signed-up tenant with its chart, treasury accounts, main warehouse and units, and the purchasing helpers.</summary>
internal sealed record Pu(Tr Tr, Inv Inv)
{
    public HttpClient Owner => Tr.Owner;
    public Guid CompanyId => Tr.CompanyId;
    public Guid BranchId => Tr.BranchId;
    public Guid WarehouseId => Inv.WarehouseId;

    public static async Task<Pu> SetupAsync(ApiFactory factory, string country = "EG")
    {
        var tr = await Tr.SetupAsync(factory, country);
        var warehouse = Assert.Single((await tr.Owner.GetAsync("/api/inventory/warehouses").OkJson()).EnumerateArray());
        var units = (await tr.Owner.GetAsync("/api/inventory/units").OkJson()).EnumerateArray().ToDictionary(u => u.GetProperty("code").GetString()!, u => u.GetProperty("id").GetGuid());
        return new Pu(tr, new Inv(tr.Bp, warehouse.GetProperty("id").GetGuid(), warehouse.GetProperty("code").GetString()!, units));
    }

    public static Guid Id(JsonElement e) => e.GetProperty("id").GetGuid();

    public Guid Account(string code) => Tr.Bp.Account(code);

    public async Task<Guid> VendorAsync(string name, string? currency = null, string? email = null) =>
        Id(await Owner.PostJson("/api/partners", new { nameAr = name, nameEn = name, type = "Business", roles = new[] { new { role = "Vendor" } }, currencyCode = currency, email })
            .OkJson());

    public Task SettingsAsync(decimal overReceipt = 0, decimal underReceipt = 0, decimal matchQuantityPercent = 0, decimal matchPricePercent = 0, decimal matchAmount = 0,
        string creatorPayment = "Warn") =>
        Owner.PutJson($"/api/purchasing/settings?companyId={CompanyId}", new
        {
            companyId = CompanyId, overReceiptPercent = overReceipt, underReceiptPercent = underReceipt, matchQuantityPercent, matchPricePercent, matchAmountTolerance = matchAmount,
            billFxDifference = "Inventory", creatorPayment, priceWeight = 60m, leadTimeWeight = 25m, paymentTermsWeight = 15m, lateOrderGraceDays = 0, billDueAlertDays = 3,
        }).OkJson();

    public async Task PostAsync(string type, Guid id, HttpClient? client = null) => await (client ?? Owner).PostJson($"/api/documents/{type}/{id}/post").OkJson();

    /// <summary>A released order (posted) of stock lines in the main warehouse, priced in the base currency.</summary>
    public async Task<Guid> OrderAsync(Guid vendor, string date, params (Guid Item, decimal Quantity, decimal Price)[] lines)
    {
        var id = Id(await Owner.PostJson("/api/purchasing/orders", new
        {
            documentDate = date, vendorId = vendor, branchId = BranchId, warehouseId = WarehouseId,
            lines = lines.Select(l => new { itemId = l.Item, quantity = l.Quantity, unitPrice = l.Price }).ToArray(),
        }).OkJson());
        await PostAsync("pu.order", id);
        return id;
    }

    /// <summary>A posted receipt of an order: per order line its quantity and lots (batch, expiry).</summary>
    public async Task<Guid> ReceiveAsync(Guid order, string date, params (decimal Quantity, (decimal Quantity, string Batch, string? Expiry)[] Lots)[] lines)
    {
        var id = Id(await Owner.PostJson($"/api/purchasing/orders/{order}/receipt", new { documentDate = date }).OkJson());
        var draft = await Owner.GetAsync($"/api/purchasing/receipts/{id}").OkJson();
        var draftLines = draft.GetProperty("lines").EnumerateArray().ToList();
        await Owner.PutJson($"/api/purchasing/receipts/{id}", new
        {
            documentDate = date,
            lines = lines.Select((l, i) => new
            {
                orderLineId = draftLines[i].GetProperty("orderLineId").GetGuid(), quantity = l.Quantity,
                lots = l.Lots.Length == 0 ? null : l.Lots.Select(x => new { quantity = x.Quantity, batchNumber = x.Batch, expiryDate = x.Expiry }).ToArray(),
            }).ToArray(),
        }).OkJson();
        await PostAsync("pu.receipt", id);
        return id;
    }

    /// <summary>A posted bill copied from an order, every line at <paramref name="price"/>.</summary>
    public async Task<Guid> BillFromOrderAsync(Guid order, string date, string invoice, decimal price)
    {
        var id = Id(await Owner.PostJson($"/api/purchasing/orders/{order}/bill", new { documentDate = date, vendorInvoiceNumber = invoice, vendorInvoiceDate = date }).OkJson());
        await SetBillPriceAsync(id, price);
        await PostAsync("pu.bill", id);
        return id;
    }

    public async Task SetBillPriceAsync(Guid bill, decimal price)
    {
        var dto = await Owner.GetAsync($"/api/purchasing/bills/{bill}").OkJson();
        await Owner.PutJson($"/api/purchasing/bills/{bill}", new
        {
            documentDate = dto.GetProperty("documentDate").GetString(), vendorId = dto.GetProperty("vendorId").GetGuid(), branchId = dto.GetProperty("branchId").GetGuid(),
            vendorInvoiceNumber = dto.GetProperty("vendorInvoiceNumber").GetString(), vendorInvoiceDate = dto.GetProperty("vendorInvoiceDate").GetString(),
            currencyCode = dto.GetProperty("currencyCode").GetString(), exchangeRate = dto.GetProperty("exchangeRate").GetDecimal(),
            lines = dto.GetProperty("lines").EnumerateArray().Select(l => new
            {
                id = l.GetProperty("id").GetGuid(), quantity = l.GetProperty("quantity").GetDecimal(), unitPrice = price,
                receiptLineId = l.GetProperty("receiptLineId").ValueKind == JsonValueKind.Null ? (Guid?)null : l.GetProperty("receiptLineId").GetGuid(),
                orderLineId = l.GetProperty("orderLineId").ValueKind == JsonValueKind.Null ? (Guid?)null : l.GetProperty("orderLineId").GetGuid(),
            }).ToArray(),
        }).OkJson();
    }

    public async Task<decimal> ExpectedAsync(Guid order)
    {
        var root = (await Owner.GetAsync($"/api/purchasing/orders/{order}").OkJson()).GetProperty("rootOrderId").GetGuid();
        return (await Owner.GetAsync($"/api/inventory/commitments?sourceType=pu.order&sourceId={root}").OkJson()).EnumerateArray()
            .Where(c => c.GetProperty("status").GetString() == "Open").Sum(c => c.GetProperty("quantity").GetDecimal());
    }

    public async Task<decimal> VendorBalanceAsync(Guid vendor) =>
        (await Owner.GetAsync($"/api/partners/{vendor}/balance?companyId={CompanyId}&role=Vendor").OkJson()).GetProperty("balanceBase").GetDecimal();

    public async Task<IReadOnlyList<JsonElement>> OpenItemsAsync(Guid vendor) => await Tr.Bp.OpenItemsAsync(vendor, "Vendor");

    public async Task<ItemCostInfo> CostAsync(Guid item)
    {
        await using var scope = await Tr.Gl.ScopeAsync();
        return await scope.ServiceProvider.GetRequiredService<IStockQueries>().CostAsync(CompanyId, item);
    }

    public async Task AssertBalancesAsync(string asOf, params (string Code, decimal Expected)[] balances)
    {
        foreach (var (code, expected) in balances)
        {
            var actual = await Tr.Gl.BalanceAsync(code, asOf);
            Assert.True(expected == actual, $"{code} at {asOf}: expected {expected}, got {actual}");
        }
    }

    public static async Task<IReadOnlyList<string>> HeadersAsync(HttpClient client, string url, bool post = false)
    {
        var response = post ? await client.PostJson(url, new { }) : await client.GetAsync(url);
        await response.EnsureOk();
        using var workbook = new XLWorkbook(await response.Content.ReadAsStreamAsync());
        return workbook.Worksheets.First().Row(1).CellsUsed().Select(c => c.GetString()).ToList();
    }
}
