using System.Net.Http.Json;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P12 on real SQL Server: the exit criteria (quotation accepted through its public link → order with its reservation and credit check → partial
/// delivery through a 3-step flow with FEFO → invoice with tax, the outbox event and the e-invoice status → collection through a P7 voucher, with
/// the GL, the customer's balance, stock, cost, reservations and the tax register checked at each step; the credit-limit block and approval;
/// selling below the minimum price), and the direct invoice paid in cash, a return through inspection with its credit note at the original
/// cost, the discount limit of a role, the rep's own customers and hidden cost, label prices, idempotent POS posting, module gating, tenant
/// isolation, branch scope and the 100-line budget.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class SalesTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string MainCash = "120101";
    private const string Customers = "120301";
    private const string Inventory = "120401";
    private const string OutputVat = "220301";
    private const string Sales = "410101";
    private const string SalesReturns = "410102";
    private const string Cogs = "510101";
    private const string Later = "2026-12-31";

    // ---------------------------------------------------------------------------------------------
    // Exit criteria
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Quotation_accepted_by_link_to_order_to_partial_three_step_delivery_to_invoice_to_collection_keeps_every_ledger_in_step()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        await sa.Ops.StepsAsync(sa.WarehouseId, receipt: 1, delivery: 3);
        var item = await sa.Inv.ItemAsync("SA-MED", "دواء", tracking: "Batch", hasExpiry: true);
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-10-01",
            new { itemId = item, quantity = 10m, unitCost = 9m, batchNumber = "LOT-X", expiryDate = "2026-11-01" },
            new { itemId = item, quantity = 30m, unitCost = 10m, batchNumber = "LOT-A", expiryDate = "2026-12-31" },
            new { itemId = item, quantity = 50m, unitCost = 12m, batchNumber = "LOT-B", expiryDate = "2027-06-30" });
        await sa.PriceListAsync("RETAIL", true, (item, 20m, 15m));
        var customer = await sa.CustomerAsync("صيدلية النور", new { creditLimit = 10_000m });

        // 1. A quotation at the default list's price, released and sent as a link the customer accepts.
        var quotation = Sa.Id(await owner.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, validUntil = "2027-12-31", customerReference = "PO-778",
            lines = new[] { new { itemId = item, quantity = 40m } },
        }).OkJson());
        var draft = await owner.GetAsync($"/api/sales/quotations/{quotation}").OkJson();
        Assert.Equal((800m, 112m, 912m, "DefaultPriceList"), (draft.GetProperty("netTotal").GetDecimal(), draft.GetProperty("taxTotal").GetDecimal(),
            draft.GetProperty("total").GetDecimal(), draft.GetProperty("lines")[0].GetProperty("priceSource").GetString()));
        await sa.PostAsync("sa.quotation", quotation);
        var token = await sa.ShareAsync("sa.quotation", quotation);
        using (var anonymous = Factory.CreateClient())
        {
            anonymous.DefaultRequestHeaders.UserAgent.ParseAdd("CustomerBrowser/1.0");
            Assert.Equal("Approval", (await anonymous.GetAsync($"/api/public/share/{token}").OkJson()).GetProperty("purpose").GetString());
            await (await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = true, name = "د. نور", comment = "موافق" })).EnsureOk();
            await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = false, name = "x" }).ExpectError(409, "ALREADY_RESPONDED");
        }

        var accepted = (await owner.GetAsync($"/api/sales/quotations/{quotation}").OkJson()).GetProperty("response");
        Assert.Equal((true, "د. نور", "link", "CustomerBrowser/1.0"), (accepted.GetProperty("accepted").GetBoolean(), accepted.GetProperty("name").GetString(),
            accepted.GetProperty("source").GetString(), accepted.GetProperty("userAgent").GetString()));

        // 2. The order from the quotation (Copy From), credit-checked and released: 40 reserved.
        var order = Sa.Id(await owner.PostJson($"/api/sales/quotations/{quotation}/order", new { documentDate = "2026-11-11", warehouseId = sa.WarehouseId }).OkJson());
        Assert.Equal("Approved", (await owner.PostJson($"/api/documents/sa.order/{order}/submit").OkJson()).GetProperty("status").GetString());
        await sa.PostAsync("sa.order", order);
        var released = await owner.GetAsync($"/api/sales/orders/{order}").OkJson();
        Assert.StartsWith("SO-2026-", released.GetProperty("number").GetString());
        Assert.Equal(("Ok", "PO-778", "Copied"), (released.GetProperty("creditStatus").GetString(), released.GetProperty("customerReference").GetString(),
            released.GetProperty("lines")[0].GetProperty("priceSource").GetString()));
        Assert.Equal(40m, await sa.ReservedAsync(order));
        Assert.Equal(40m, (await owner.GetAsync($"/api/inventory/availability?itemId={item}&warehouseId={sa.WarehouseId}").OkJson()).GetProperty("reserved").GetDecimal());

        // 3. A partial delivery of 25 through the 3-step warehouse: FEFO picks LOT-A (LOT-X expired), pack, ship: COGS at the average cost, posted by the flow.
        var orderLine = released.GetProperty("lines")[0].GetProperty("id").GetGuid();
        var delivery = Sa.Id(await owner.PostJson($"/api/sales/orders/{order}/delivery", new
        {
            documentDate = "2026-11-12", lines = new[] { new { lineId = orderLine, quantity = 25m } },
        }).OkJson());
        await sa.PostError("sa.delivery", delivery, 409, SalesErrorCodes.DeliveryInWarehouseFlow);
        using var keeper = await sa.Inv.InviteAsync(SystemRoles.Storekeeper);
        var flow = Sa.Id(await keeper.PostJson($"/api/sales/deliveries/{delivery}/start-flow").OkJson());
        var pending = (await keeper.GetAsync($"/api/sales/deliveries/{delivery}").OkJson());
        Assert.False(pending.GetProperty("lines")[0].TryGetProperty("costBase", out _)); // no cost for the storekeeper
        var pick = await keeper.PostJson($"/api/inventory/flows/{flow}/steps", new { step = "Pick", date = "2026-11-12" }).OkJson();
        Assert.Equal([("LOT-A", 25m)], pick.GetProperty("lines").EnumerateArray().Select(l => (l.GetProperty("batchNumber").GetString(), l.GetProperty("baseQuantity").GetDecimal())));
        await keeper.PostJson($"/api/inventory/flows/{flow}/steps", new { step = "Pack", date = "2026-11-12" }).OkJson();
        Assert.True((await keeper.PostJson($"/api/inventory/flows/{flow}/steps", new { step = "Ship", date = "2026-11-12" }).OkJson()).GetProperty("flowCompleted").GetBoolean());
        var shipped = await owner.GetAsync($"/api/sales/deliveries/{delivery}").OkJson();
        Assert.Equal(("Posted", 275m), (shipped.GetProperty("status").GetString(), shipped.GetProperty("totalCostBase").GetDecimal())); // 25 × (90 + 300 + 600) / 90
        Assert.StartsWith("DLV-2026-", shipped.GetProperty("number").GetString());
        Assert.Equal("LOT-A", shipped.GetProperty("lines")[0].GetProperty("lots")[0].GetProperty("batchNumber").GetString());
        Assert.Equal(15m, await sa.ReservedAsync(order));
        await sa.AssertBalancesAsync("2026-11-12", (Cogs, 275m), (Inventory, 990m - 275m), (Customers, 0m));
        Assert.Equal(15m, Assert.Single((await owner.GetAsync($"/api/sales/reports/open-orders?companyId={sa.CompanyId}&asOf=2026-11-20").OkJson())
            .GetProperty("rows").EnumerateArray()).GetProperty("remaining").GetDecimal());

        // 4. The invoice from the delivery: Customer against Sales and Output VAT, the tax register, the e-invoice status and the outbox event.
        var invoice = Sa.Id(await owner.PostJson("/api/sales/invoices/from-deliveries", new { documentDate = "2026-11-13", deliveryIds = new[] { delivery } }).OkJson());
        await sa.PostAsync("sa.invoice", invoice);
        var posted = await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson();
        Assert.StartsWith("INV-2026-", posted.GetProperty("number").GetString());
        Assert.Equal((500m, 70m, 570m, 275m, 225m, "NotRequired"), (posted.GetProperty("netTotal").GetDecimal(), posted.GetProperty("taxTotal").GetDecimal(),
            posted.GetProperty("total").GetDecimal(), posted.GetProperty("costTotalBase").GetDecimal(), posted.GetProperty("marginBase").GetDecimal(),
            posted.GetProperty("eInvoiceStatus").GetString()));
        Assert.Equal(5, posted.GetProperty("lines")[0].GetProperty("etaNetTotal").GetDecimal() is var eta && eta == 500m ? 5 : 0);
        await sa.AssertBalancesAsync("2026-11-13", (Customers, 570m), (Sales, -500m), (OutputVat, -70m), (Cogs, 275m));
        Assert.Equal(570m, await sa.Tr.CustomerBalanceAsync(customer));
        var taxRows = await sa.ScopeAsync(sp => sp.GetRequiredService<ITaxLedger>().ForSourceAsync("sa.invoice", invoice));
        Assert.Equal((70m, TaxDirection.Output), (Assert.Single(taxRows).TaxAmount, taxRows[0].Direction));
        var events = await sa.ScopeAsync(sp => sp.GetRequiredService<SalesDbContext>().Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == typeof(SalesDocumentIssued).FullName).ToListAsync());
        var issued = JsonSerializer.Deserialize<SalesDocumentIssued>(Assert.Single(events, e => e.Payload.Contains(invoice.ToString())).Payload, OutboxExtensions.Json)!;
        Assert.Equal((TaxDocumentKind.Invoice, 570m, 70m, EInvoiceStatus.NotRequired, "manual"), (issued.Kind, issued.Total, issued.TaxTotal, issued.Status, issued.Authority));
        var document = await sa.ScopeAsync(sp => sp.GetRequiredService<ISalesEInvoices>().FindAsync("sa.invoice", invoice));
        Assert.Equal((500m, 25m), (document!.Taxes.NetTotal, document.Lines[0].Quantity));
        var print = await owner.GetAsync($"/api/print/sa.invoice/{invoice}");
        await print.EnsureOk();
        Assert.Equal("application/pdf", print.Content.Headers.ContentType?.MediaType);

        // 5. The collection: a P7 receipt voucher allocated to the invoice.
        var voucher = await owner.PostJson("/api/sales/collections", new
        {
            customerId = customer, date = "2026-11-15", treasuryAccountId = sa.Tr.CashBox, invoices = new[] { new { invoiceId = invoice } },
        }).OkJson();
        Assert.Equal(("tr.receipt", "Posted", 570m), (voucher.GetProperty("typeKey").GetString(), voucher.GetProperty("status").GetString(), voucher.GetProperty("amount").GetDecimal()));
        await sa.AssertBalancesAsync("2026-11-15", (Customers, 0m), (MainCash, 570m), (Sales, -500m), (Inventory, 715m));
        Assert.Equal(0m, await sa.Tr.CustomerBalanceAsync(customer));
        Assert.Empty((await owner.GetAsync($"/api/sales/collections/open-invoices?customerId={customer}").OkJson()).EnumerateArray());
        await sa.Inv.AssertReconciledAsync(Later, 715m);
        await sa.Tr.Bp.AssertReconciledAsync(Later);

        // The chain's links, both ways.
        var links = (await owner.GetAsync($"/api/documents/sa.order/{order}/links").OkJson()).ToString();
        Assert.Contains(quotation.ToString(), links);
        Assert.Contains(delivery.ToString(), links);
        Assert.Contains(invoice.ToString(), links);
        Assert.Contains(voucher.GetProperty("id").GetGuid().ToString(), (await owner.GetAsync($"/api/documents/sa.invoice/{invoice}/links").OkJson()).ToString());
    }

    [Fact]
    public async Task Exceeding_the_credit_limit_blocks_the_order_or_sends_it_for_approval_and_the_permission_passes_it()
    {
        var sa = await Sa.SetupAsync(Factory);
        await sa.SettingsAsync(new { creditControl = "Block", reservation = "None" });
        var item = await sa.Inv.ItemAsync("SA-CR", "صنف الائتمان");
        await sa.PriceListAsync("CR", true, (item, 100m, null));
        var customer = await sa.CustomerAsync("عميل الحد", new { creditLimit = 1_000m });
        using var manager = await sa.Inv.InviteAsync(SystemRoles.SalesManager);

        // Block: 10 × 100 + 14% = 1,140 above 1,000.
        var big = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 10m, null));
        var refused = await manager.PostJson($"/api/documents/sa.order/{big}/submit");
        Assert.Equal(409, (int)refused.StatusCode);
        var problem = await refused.Json();
        Assert.Equal(SalesErrorCodes.CreditLimitExceeded, problem.GetProperty("code").GetString());

        // Within it: released; a second order would take the exposure (balance + open orders + it) above the limit.
        var first = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 5m, null));
        await sa.PostAsync("sa.order", first, manager);
        var second = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 5m, null));
        await manager.PostJson($"/api/documents/sa.order/{second}/submit").ExpectError(409, SalesErrorCodes.CreditLimitExceeded);
        var position = await manager.GetAsync($"/api/sales/customers/{customer}/credit?companyId={sa.CompanyId}&amount=570").OkJson();
        Assert.Equal((570m, true), (position.GetProperty("openOrdersBase").GetDecimal(), position.GetProperty("check").GetProperty("exceedsAmount").GetBoolean()));

        // Approval (the customer's setting): no rule refuses the submission; with one it goes to approval, then is released.
        await sa.ProfileAsync(customer, new { creditLimit = 1_000m, creditControl = "Approval" });
        await manager.PostJson($"/api/documents/sa.order/{second}/submit").ExpectError(409, "APPROVAL_RULE_REQUIRED");
        await sa.ApprovalRuleAsync("sa.order", "creditExceeded");
        Assert.Equal("PendingApproval", (await manager.PostJson($"/api/documents/sa.order/{second}/submit").OkJson()).GetProperty("status").GetString());
        Assert.Equal("ApprovalRequired", (await manager.GetAsync($"/api/sales/orders/{second}").OkJson()).GetProperty("creditStatus").GetString());
        await manager.PostJson($"/api/documents/sa.order/{second}/post").ExpectError(409, "INVALID_TRANSITION");
        Assert.Equal("Approved", (await sa.Owner.PostJson($"/api/documents/sa.order/{second}/approve", new { comment = "عميل قديم" }).OkJson()).GetProperty("status").GetString());
        await sa.PostAsync("sa.order", second, manager);

        // The permission sensitive.exceedCreditLimit passes it at once (audited), even when the company blocks.
        await sa.ProfileAsync(customer, new { creditLimit = 1_000m, creditControl = "Block" });
        var roleId = await sa.RoleAsync("بائع بصلاحية الائتمان", [.. Sa.Actions("sa.orders"), "bp.partners.view", Permissions.Sensitive.ExceedCreditLimit]);
        using var trusted = await sa.Inv.InviteAsync(roleId, new { allBranches = true });
        var third = await sa.OrderAsync(trusted, customer, "2026-11-11", (item, 5m, null));
        Assert.Equal("Approved", (await trusted.PostJson($"/api/documents/sa.order/{third}/submit").OkJson()).GetProperty("status").GetString());
        await sa.PostAsync("sa.order", third, trusted);
        Assert.Equal("Overridden", (await sa.Owner.GetAsync($"/api/sales/orders/{third}").OkJson()).GetProperty("creditStatus").GetString());
        var audit = (await sa.Owner.GetAsync($"/api/audit?entityType=sa.order&entityId={third}").OkJson()).ToString();
        Assert.Contains("CreditLimitOverridden", audit);

        // By days overdue: an invoice due two months ago blocks a customer held to 30 days.
        var late = await sa.CustomerAsync("عميل متأخر", new { maxOverdueDays = 30 });
        var old = Sa.Id(await sa.Owner.PostJson("/api/sales/invoices", new
        {
            documentDate = "2026-09-01", branchId = sa.BranchId, customerId = late, lines = new[] { new { description = "خدمة توريد", quantity = 1m, unitPrice = 50m } },
        }).OkJson());
        await sa.PostAsync("sa.invoice", old);
        var blocked = await sa.OrderAsync(manager, late, "2026-11-11", (item, 1m, null));
        var days = await manager.PostJson($"/api/documents/sa.order/{blocked}/submit");
        var body = await days.Json();
        Assert.Equal((409, SalesErrorCodes.CreditLimitExceeded, true), ((int)days.StatusCode, body.GetProperty("code").GetString(),
            body.GetProperty("details").GetProperty("exceedsDays").GetBoolean()));
    }

    [Fact]
    public async Task Two_orders_released_at_once_cannot_both_use_the_last_of_the_credit_limit()
    {
        var sa = await Sa.SetupAsync(Factory);
        await sa.SettingsAsync(new { creditControl = "Block", reservation = "None" });
        var item = await sa.Inv.ItemAsync("SA-RACE", "صنف السباق");
        await sa.PriceListAsync("RACE", true, (item, 100m, null));
        var customer = await sa.CustomerAsync("عميل السباق", new { creditLimit = 1_000m });
        using var manager = await sa.Inv.InviteAsync(SystemRoles.SalesManager);

        // Each fits alone (570); both submitted before either is released.
        var a = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 5m, null));
        var b = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 5m, null));
        await manager.PostJson($"/api/documents/sa.order/{a}/submit").OkJson();
        await manager.PostJson($"/api/documents/sa.order/{b}/submit").OkJson();
        var results = await Task.WhenAll(manager.PostJson($"/api/documents/sa.order/{a}/post"), manager.PostJson($"/api/documents/sa.order/{b}/post"));
        Assert.Equal(1, results.Count(r => r.IsSuccessStatusCode));
        var loser = results.Single(r => !r.IsSuccessStatusCode);
        Assert.Equal(SalesErrorCodes.CreditLimitExceeded, (await loser.Json()).GetProperty("code").GetString());
        var statuses = new[] { a, b }.Select(id => sa.Owner.GetAsync($"/api/sales/orders/{id}").OkJson().Result.GetProperty("status").GetString()).ToList();
        Assert.Equal(["Approved", "Posted"], statuses.Order());
    }

    [Fact]
    public async Task Selling_below_the_minimum_price_needs_the_permission_or_an_approval_when_the_company_says_so()
    {
        var sa = await Sa.SetupAsync(Factory);
        await sa.SettingsAsync(new { reservation = "None" });
        var item = await sa.Inv.ItemAsync("SA-MIN", "صنف بحد أدنى");
        await sa.PriceListAsync("MIN", true, (item, 100m, 80m));
        var (rep, repClient) = await sa.RepAsync("REP-MIN");
        var customer = await sa.CustomerAsync("عميل المندوب", new { salesRepId = rep });

        // 25% off 100 is 75, below 80: refused to the rep (no "sell below minimum"); 15% is fine. A typed lower price needs "edit price".
        await repClient.PostJson("/api/sales/orders", sa.OrderBody(customer, "2026-11-10", (item, 2m, 25m))).ExpectError(403, SalesErrorCodes.BelowMinimumPrice);
        await repClient.PostJson("/api/sales/orders", new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, warehouseId = sa.WarehouseId,
            lines = new[] { new { itemId = item, quantity = 1m, unitPrice = 90m } },
        }).ExpectError(403, "PERMISSION_DENIED");
        await sa.OrderAsync(repClient, customer, "2026-11-10", (item, 2m, 15m));

        // The sales manager holds it.
        using var manager = await sa.Inv.InviteAsync(SystemRoles.SalesManager);
        var managers = await sa.OrderAsync(manager, customer, "2026-11-10", (item, 2m, 25m));
        Assert.False((await manager.GetAsync($"/api/sales/orders/{managers}").OkJson()).GetProperty("belowMinimum").GetBoolean());

        // The approval path: the rep's order is saved, must be approved (a rule on belowMinimum), then released.
        await sa.SettingsAsync(new { reservation = "None", belowMinimumAction = "Approval" });
        var order = await sa.OrderAsync(repClient, customer, "2026-11-11", (item, 2m, 25m));
        var dto = await repClient.GetAsync($"/api/sales/orders/{order}").OkJson();
        Assert.Equal((true, true), (dto.GetProperty("belowMinimum").GetBoolean(), dto.GetProperty("approvalRequired").GetBoolean()));
        await repClient.PostJson($"/api/documents/sa.order/{order}/post").ExpectError(409, "APPROVAL_RULE_REQUIRED");
        await repClient.PostJson($"/api/documents/sa.order/{order}/submit").ExpectError(409, "APPROVAL_RULE_REQUIRED");
        await sa.ApprovalRuleAsync("sa.order", "belowMinimum");
        Assert.Equal("PendingApproval", (await repClient.PostJson($"/api/documents/sa.order/{order}/submit").OkJson()).GetProperty("status").GetString());
        await sa.Owner.PostJson($"/api/documents/sa.order/{order}/approve", new { comment = "عرض خاص" }).OkJson();
        await sa.PostAsync("sa.order", order, repClient);
    }

    // ---------------------------------------------------------------------------------------------
    // The rest of the scope
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_discount_above_the_roles_limit_is_refused_or_sent_for_approval()
    {
        var sa = await Sa.SetupAsync(Factory);
        await sa.SettingsAsync(new { reservation = "None" });
        var item = await sa.Inv.ItemAsync("SA-DSC", "صنف الخصم");
        await sa.PriceListAsync("DSC", true, (item, 100m, null));
        var roles = (await sa.Owner.GetAsync("/api/roles").OkJson()).EnumerateArray()
            .Single(r => r.TryGetProperty("key", out var k) && k.GetString() == SystemRoles.SalesRep).GetProperty("id").GetGuid();
        await sa.Owner.PutJson($"/api/roles/{roles}/limits", new { limits = new[] { new { kind = "discount", amount = 10m } } }).OkJson();
        var (rep, repClient) = await sa.RepAsync("REP-DSC");
        var customer = await sa.CustomerAsync("عميل الخصم", new { salesRepId = rep });
        Assert.Equal(10m, (await repClient.GetAsync("/api/me").OkJson()).GetProperty("limits").GetProperty("maxDiscountPercent").GetDecimal());

        // 10% is the limit; 15% (or 6% + a 5% document discount: 10.7%) is above it.
        await sa.OrderAsync(repClient, customer, "2026-11-10", (item, 1m, 10m));
        await repClient.PostJson("/api/sales/orders", sa.OrderBody(customer, "2026-11-10", (item, 1m, 15m))).ExpectError(403, SalesErrorCodes.DiscountAboveLimit);
        var combined = new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, warehouseId = sa.WarehouseId, documentDiscountPercent = 5m,
            lines = new[] { new { itemId = item, quantity = 1m, discountPercent = 6m } },
        };
        await repClient.PostJson("/api/sales/orders", combined).ExpectError(403, SalesErrorCodes.DiscountAboveLimit);

        // With the approval setting the order waits for an approval rule on discountAboveLimit.
        await sa.SettingsAsync(new { reservation = "None", discountLimitAction = "Approval" });
        var order = Sa.Id(await repClient.PostJson("/api/sales/orders", combined).OkJson());
        Assert.Equal(10.7m, (await repClient.GetAsync($"/api/sales/orders/{order}").OkJson()).GetProperty("maxManualDiscountPercent").GetDecimal());
        await sa.ApprovalRuleAsync("sa.order", "discountAboveLimit");
        Assert.Equal("PendingApproval", (await repClient.PostJson($"/api/documents/sa.order/{order}/submit").OkJson()).GetProperty("status").GetString());
    }

    [Fact]
    public async Task A_direct_invoice_paid_in_cash_posts_stock_sales_tax_and_the_cash_together_and_its_cancellation_mirrors_all_of_it()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var item = await sa.Inv.ItemAsync("SA-DIR", "صنف مباشر");
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 10m });
        await sa.PriceListAsync("DIR", true, (item, 20m, null));
        var customer = await sa.CustomerAsync("عميل نقدي");

        // Typed standard invoices do not carry goods.
        await owner.PostJson("/api/sales/invoices", new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, lines = new[] { new { itemId = item, quantity = 1m } },
        }).ExpectError(400, "VALIDATION_FAILED");

        var invoice = Sa.Id(await owner.PostJson("/api/sales/invoices", new
        {
            documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, warehouseId = sa.WarehouseId, direct = true,
            lines = new[] { new { itemId = item, quantity = 3m } }, payments = new[] { new { treasuryAccountId = sa.Tr.CashBox, amount = 68.4m, method = "Cash" } },
        }).OkJson());
        await sa.PostAsync("sa.invoice", invoice);
        var posted = await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson();
        Assert.Equal(("Direct", 68.4m, 30m), (posted.GetProperty("kind").GetString(), posted.GetProperty("paidAmount").GetDecimal(), posted.GetProperty("costTotalBase").GetDecimal()));
        await sa.AssertBalancesAsync("2026-11-10", (MainCash, 68.4m), (Customers, 0m), (Sales, -60m), (OutputVat, -8.4m), (Cogs, 30m), (Inventory, 70m));
        Assert.Equal(7m, await sa.Inv.OnHandAsync(item));
        Assert.Empty(await sa.Tr.Bp.OpenItemsAsync(customer));

        await owner.PostJson($"/api/documents/sa.invoice/{invoice}/cancel", new { reason = "خطأ في العميل" }).OkJson();
        await sa.AssertBalancesAsync(Later, (MainCash, 0m), (Customers, 0m), (Sales, 0m), (OutputVat, 0m), (Cogs, 0m), (Inventory, 100m));
        Assert.Equal(10m, await sa.Inv.OnHandAsync(item));
        await sa.Inv.AssertReconciledAsync(Later, 100m);
        await sa.Tr.Bp.AssertReconciledAsync(Later);
    }

    [Fact]
    public async Task A_return_through_inspection_comes_back_at_its_delivery_cost_and_its_credit_note_takes_back_sales_and_vat()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var item = await sa.Inv.ItemAsync("SA-RET", "صنف مرتجع");
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 10m });
        await sa.PriceListAsync("RET", true, (item, 20m, null));
        var customer = await sa.CustomerAsync("عميل المرتجع");
        var invoice = Sa.Id(await owner.PostJson("/api/sales/invoices", new
        {
            documentDate = "2026-11-05", branchId = sa.BranchId, customerId = customer, warehouseId = sa.WarehouseId, direct = true,
            lines = new[] { new { itemId = item, quantity = 10m } },
        }).OkJson());
        await sa.PostAsync("sa.invoice", invoice);
        // The average cost moves on: the return must not take it.
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-06", new { itemId = item, quantity = 10m, unitCost = 30m });

        var ret = Sa.Id(await owner.PostJson($"/api/sales/invoices/{invoice}/return", new
        {
            documentDate = "2026-11-08", toInspection = true, reason = "تالف جزئيًا",
            lines = new[] { new { lineId = (await owner.GetAsync($"/api/sales/invoices/{invoice}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid(), quantity = 4m } },
        }).OkJson());
        await owner.PostJson($"/api/sales/invoices/{invoice}/return", new { documentDate = "2026-11-08", lines = new[] { new { lineId = Guid.NewGuid(), quantity = 1m } } })
            .ExpectError(400, "VALIDATION_FAILED");
        await sa.PostError("sa.return", ret, 409, SalesErrorCodes.DeliveryInWarehouseFlow);
        var flow = Sa.Id(await owner.PostJson($"/api/sales/returns/{ret}/start-flow").OkJson());
        var key = (await sa.ScopeAsync(sp => sp.GetRequiredService<IWarehouseFlows>().FindAsync(flow)))!.Lines.Single().SourceLineKey;
        await sa.Ops.StepAsync(flow, new { step = "Receive", date = "2026-11-08" });
        await sa.AssertBalancesAsync("2026-11-08", (Cogs, 60m)); // 100 sold − 40 back at the delivery's 10
        await sa.Ops.StepAsync(flow, new { step = "Inspect", date = "2026-11-08", lines = new[] { new { sourceLineKey = key, quantity = 3m, rejectedQuantity = 1m } } });
        await sa.Ops.StepAsync(flow, new { step = "PutAway", date = "2026-11-08" });
        var returned = await owner.GetAsync($"/api/sales/returns/{ret}").OkJson();
        Assert.Equal(("Posted", 40m, 1m), (returned.GetProperty("status").GetString(), returned.GetProperty("totalCostBase").GetDecimal(),
            returned.GetProperty("lines")[0].GetProperty("rejectedBaseQuantity").GetDecimal()));
        var locations = await sa.Ops.LocationsAsync(sa.WarehouseId);
        Assert.Equal(1m, await sa.Ops.QtyAsync(item, locations["Damaged"]));
        Assert.Equal(13m, await sa.Ops.QtyAsync(item, locations["Default"]));
        await sa.Inv.AssertReconciledAsync(Later, 340m);

        // The credit note (made by the return): Sales returns and Output VAT against the customer, applied to the invoice.
        var note = returned.GetProperty("creditNoteId").GetGuid();
        var draft = await owner.GetAsync($"/api/sales/credit-notes/{note}").OkJson();
        Assert.Equal((80m, 11.2m, 91.2m), (draft.GetProperty("netTotal").GetDecimal(), draft.GetProperty("taxTotal").GetDecimal(), draft.GetProperty("total").GetDecimal()));
        await sa.PostAsync("sa.creditNote", note);
        await sa.AssertBalancesAsync(Later, (SalesReturns, 80m), (Sales, -200m), (OutputVat, -28m + 11.2m), (Customers, 228m - 91.2m));
        Assert.Equal(136.8m, await sa.Tr.CustomerBalanceAsync(customer));
        Assert.Equal(136.8m, Assert.Single(await sa.Tr.Bp.OpenItemsAsync(customer)).GetProperty("remaining").GetDecimal());
        Assert.Equal("NotRequired", (await owner.GetAsync($"/api/sales/credit-notes/{note}").OkJson()).GetProperty("eInvoiceStatus").GetString());
        await sa.Tr.Bp.AssertReconciledAsync(Later);
        await owner.PostJson($"/api/documents/sa.invoice/{invoice}/cancel", new { reason = "x" }).ExpectError(409, SalesErrorCodes.InvoiceHasReturns);
    }

    [Fact]
    public async Task A_sales_rep_sees_only_their_customers_documents_and_reports_and_never_cost_or_margin()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        var (rep, repClient) = await sa.RepAsync("REP-OWN");
        var mine = await sa.CustomerAsync("عميلي", new { salesRepId = rep });
        var other = await sa.CustomerAsync("عميل غيري");
        async Task<Guid> InvoiceAsync(Guid customer, string text)
        {
            var id = Sa.Id(await owner.PostJson("/api/sales/invoices", new
            {
                documentDate = "2026-11-10", branchId = sa.BranchId, customerId = customer, lines = new[] { new { description = text, quantity = 1m, unitPrice = 100m } },
            }).OkJson());
            await sa.PostAsync("sa.invoice", id);
            return id;
        }

        var myInvoice = await InvoiceAsync(mine, "خدمة لي");
        var otherInvoice = await InvoiceAsync(other, "خدمة لغيري");
        Assert.Equal([myInvoice], (await repClient.PostJson("/api/lists/sa.invoices/query", new { }).OkJson()).GetProperty("items").EnumerateArray().Select(Sa.Id));
        await repClient.GetAsync($"/api/sales/invoices/{otherInvoice}").ExpectError(404, "NOT_FOUND");
        await repClient.GetAsync($"/api/print/sa.invoice/{otherInvoice}").ExpectError(404, "NOT_FOUND");
        await repClient.PostJson("/api/sales/orders", sa.OrderBody(other, "2026-11-10")).ExpectError(400, "VALIDATION_FAILED");
        var partners = (await repClient.PostJson("/api/lists/bp.partners/query", new { }).OkJson()).ToString();
        Assert.Contains(mine.ToString(), partners);
        Assert.DoesNotContain(other.ToString(), partners);

        // No cost or margin for the rep, in the document, the list, the reports and their exports.
        var json = await (await repClient.GetAsync($"/api/sales/invoices/{myInvoice}")).Content.ReadAsStringAsync();
        Assert.DoesNotContain("costTotalBase", json);
        Assert.DoesNotContain("marginBase", json);
        Assert.Contains("costTotalBase", await (await owner.GetAsync($"/api/sales/invoices/{myInvoice}")).Content.ReadAsStringAsync());
        var report = await repClient.GetAsync($"/api/sales/reports/sales?companyId={sa.CompanyId}&from=2026-11-01&to=2026-11-30&groupBy=customer").OkJson();
        var row = Assert.Single(report.GetProperty("rows").EnumerateArray());
        Assert.Equal((mine, 100m), (row.GetProperty("key").GetGuid(), row.GetProperty("netBase").GetDecimal()));
        Assert.False(row.TryGetProperty("costBase", out _));
        Assert.False(row.TryGetProperty("marginBase", out _));
        var headers = await Pu.HeadersAsync(repClient, $"/api/sales/reports/sales/export?companyId={sa.CompanyId}&from=2026-11-01&to=2026-11-30&format=xlsx&lang=en");
        Assert.Contains("Net sales", headers);
        Assert.DoesNotContain("Cost", headers);
        Assert.DoesNotContain("Margin", headers);
        Assert.Contains("Margin", await Pu.HeadersAsync(owner, $"/api/sales/reports/sales/export?companyId={sa.CompanyId}&from=2026-11-01&to=2026-11-30&format=xlsx&lang=en"));
        Assert.DoesNotContain("Cost", await Pu.HeadersAsync(repClient, "/api/lists/sa.invoices/export?format=xlsx&lang=en", post: true));

        // The rep's own commission: 2% of their net sales against a target of 1,000.
        var repUser = (await owner.GetAsync($"/api/sales/reps/{rep}").OkJson()).GetProperty("userId").GetGuid();
        await owner.PutJson($"/api/sales/reps/{rep}", new { code = "REP-OWN", nameAr = "مندوب", userId = repUser, commissionBasis = "Sales", commissionPercent = 2m }).OkJson();
        await owner.PutJson($"/api/sales/reps/{rep}/targets", new[] { new { companyId = sa.CompanyId, year = 2026, month = 11, amount = 1_000m } }).OkJson();
        var commissions = await repClient.GetAsync($"/api/sales/reports/commissions?companyId={sa.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson();
        var mineRow = Assert.Single(commissions.GetProperty("rows").EnumerateArray());
        Assert.Equal((100m, 2m, 1_000m, 10m), (mineRow.GetProperty("netSalesBase").GetDecimal(), mineRow.GetProperty("commission").GetDecimal(),
            mineRow.GetProperty("targetBase").GetDecimal(), mineRow.GetProperty("achievementPercent").GetDecimal()));
    }

    [Fact]
    public async Task Labels_print_the_default_price_list_and_a_pos_sale_posted_twice_with_the_same_client_id_posts_once()
    {
        var sa = await Sa.SetupAsync(Factory);
        var item = await sa.Inv.ItemAsync("SA-POS", "عصير");
        var plain = await sa.Inv.ItemAsync("SA-NOP", "بدون سعر");
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 5m });
        await sa.Owner.PostJson("/api/sales/price-lists", new
        {
            code = "POS", nameAr = "قطاعي", currencyCode = "EGP", isDefault = true, pricesIncludeTax = true, lines = new[] { new { itemId = item, unitPrice = 11.4m } },
        }).OkJson();
        var pcs = sa.Inv.Units["PCS"];
        var labels = await sa.ScopeAsync(sp => sp.GetRequiredService<ILabelPriceSource>()
            .PricesAsync(new LabelPriceRequest(sa.CompanyId, null, new DateOnly(2026, 11, 10), [new LabelPriceKey(item, pcs), new LabelPriceKey(plain, pcs)])));
        Assert.Equal((11.4m, "EGP", true), (labels[new LabelPriceKey(item, pcs)].Price, labels[new LabelPriceKey(item, pcs)].CurrencyCode,
            labels[new LabelPriceKey(item, pcs)].TaxInclusive));
        Assert.False(labels.ContainsKey(new LabelPriceKey(plain, pcs)));

        // A walk-in POS sale, paid in cash, sent twice by the device's sync.
        var clientId = Guid.NewGuid();
        var request = new PosSaleRequest(clientId, sa.BranchId, sa.WarehouseId, new DateOnly(2026, 11, 10), [new PosSaleLine(item, 2, 11.4m)],
            [new PosPayment(sa.Tr.CashBox, 22.8m)], ClientReference: "T1-000123", DeviceId: "TILL-1");
        var first = await sa.ScopeAsync(sp => sp.GetRequiredService<IPosSales>().PostSaleAsync(request));
        var again = await sa.ScopeAsync(sp => sp.GetRequiredService<IPosSales>().PostSaleAsync(request));
        Assert.Equal((false, true, first.Number, clientId), (first.AlreadyPosted, again.AlreadyPosted, again.Number, again.InvoiceId));
        Assert.StartsWith("POS-", first.Number);
        Assert.Equal(8m, await sa.Inv.OnHandAsync(item));
        await sa.AssertBalancesAsync(Later, (MainCash, 22.8m), (Sales, -20m), (OutputVat, -2.8m), (Customers, 0m));
        var sale = await sa.Owner.GetAsync($"/api/sales/invoices/{clientId}").OkJson();
        Assert.Equal(("Pos", "SimplifiedInvoice", "T1-000123"), (sale.GetProperty("kind").GetString(), sale.GetProperty("taxKind").GetString(),
            sale.GetProperty("clientReference").GetString()));

        // Its return at the till, idempotent too: the stock is back once; the walk-in credit note carries the cash refund and waits for the supervisor.
        var lineId = sale.GetProperty("lines")[0].GetProperty("id").GetGuid();
        var returnId = Guid.NewGuid();
        var back = new PosReturnRequest(returnId, clientId, new DateOnly(2026, 11, 11), [new PosReturnLine(lineId, 1)], Refunds: [new PosPayment(sa.Tr.CashBox, 11.4m)]);
        var r1 = await sa.ScopeAsync(sp => sp.GetRequiredService<IPosSales>().PostReturnAsync(back));
        var r2 = await sa.ScopeAsync(sp => sp.GetRequiredService<IPosSales>().PostReturnAsync(back));
        Assert.Equal((false, true, r1.Number), (r1.AlreadyPosted, r2.AlreadyPosted, r2.Number));
        Assert.Equal(9m, await sa.Inv.OnHandAsync(item));
        var noteId = r1.CreditNoteId!.Value;
        var note = await sa.Owner.GetAsync($"/api/sales/credit-notes/{noteId}").OkJson();
        Assert.Equal((JsonValueKind.Null, 11.4m, 11.4m), (note.GetProperty("customerId").ValueKind, note.GetProperty("total").GetDecimal(),
            note.GetProperty("refunds")[0].GetProperty("amount").GetDecimal()));
        await sa.PostAsync("sa.creditNote", noteId);
        await sa.AssertBalancesAsync(Later, (MainCash, 11.4m), (Sales, -20m), (SalesReturns, 10m), (OutputVat, -1.4m), (Customers, 0m));
        await sa.Owner.PutJson($"/api/sales/credit-notes/{noteId}", new { documentDate = "2026-11-11", branchId = sa.BranchId, lines = new[] { new { quantity = 1m, unitPrice = 1m } } })
            .ExpectError(409, "DOCUMENT_NOT_EDITABLE");

        // The offline snapshot carries the list for P13.
        var snapshot = await sa.ScopeAsync(sp => sp.GetRequiredService<ISalesPricing>().SnapshotAsync(sa.CompanyId, new DateOnly(2026, 11, 10)));
        Assert.Equal(11.4m, PricingRules.Resolve(snapshot, new SalesPriceQuery(item, null, pcs, pcs, 1, 1, new DateOnly(2026, 11, 10), "EGP", 1, null)).Price.UnitPrice);
    }

    [Fact]
    public async Task Turning_sales_off_hides_its_api_while_a_delivery_flow_in_progress_and_the_contracts_keep_working()
    {
        var sa = await Sa.SetupAsync(Factory);
        var owner = sa.Owner;
        await sa.Ops.StepsAsync(sa.WarehouseId, receipt: 1, delivery: 2);
        var item = await sa.Inv.ItemAsync("SA-OFF", "صنف الإيقاف");
        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 4m });
        await sa.PriceListAsync("OFF", true, (item, 10m, null));
        var customer = await sa.CustomerAsync("عميل الإيقاف");
        var order = await sa.OrderAsync(owner, customer, "2026-11-02", (item, 4m, null));
        await sa.PostAsync("sa.order", order);
        var delivery = Sa.Id(await owner.PostJson($"/api/sales/orders/{order}/delivery", new { documentDate = "2026-11-03" }).OkJson());
        var flow = Sa.Id(await owner.PostJson($"/api/sales/deliveries/{delivery}/start-flow").OkJson());

        await sa.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing"]);
        await owner.GetAsync($"/api/sales/orders/{order}").ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/sales/quotations", new { }).ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson($"/api/documents/sa.order/{order}/cancel", new { reason = "x" }).ExpectError(403, "MODULE_DISABLED");

        // The warehouse finishes the delivery: it posts; the pricing contract and the label prices still answer.
        await sa.Ops.StepAsync(flow, new { step = "Pick", date = "2026-11-03" });
        await sa.Ops.StepAsync(flow, new { step = "Ship", date = "2026-11-03" });
        await sa.AssertBalancesAsync(Later, (Cogs, 16m));
        var price = await sa.ScopeAsync(sp => sp.GetRequiredService<ISalesPricing>().ResolveAsync(new PriceRequest(sa.CompanyId, item, 1, new DateOnly(2026, 11, 3))));
        Assert.Equal(10m, price.ListPrice);

        await sa.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing", "sales"]);
        Assert.Equal("Posted", (await owner.GetAsync($"/api/sales/deliveries/{delivery}").OkJson()).GetProperty("status").GetString());
    }

    [Fact]
    public async Task Another_tenant_sees_nothing_of_a_tenants_sales_and_a_branch_limited_user_only_their_branch()
    {
        var a = await Sa.SetupAsync(Factory);
        var b = await Sa.SetupAsync(Factory);
        var item = await a.Inv.ItemAsync("SA-T", "صنف المستأجر");
        var list = await a.PriceListAsync("TEN", true, (item, 10m, null));
        var customer = await a.CustomerAsync("عميل المستأجر");
        var quotation = Sa.Id(await a.Owner.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-02", branchId = a.BranchId, customerId = customer, customerReference = "TENANT-A-REF", lines = new[] { new { itemId = item, quantity = 1m } },
        }).OkJson());
        var invoice = Sa.Id(await a.Owner.PostJson("/api/sales/invoices", new
        {
            documentDate = "2026-11-02", branchId = a.BranchId, customerId = customer, lines = new[] { new { description = "خدمة", quantity = 1m, unitPrice = 5m } },
        }).OkJson());
        var (rep, _) = await a.RepAsync("REP-T");

        var other = b.Owner;
        await other.GetAsync($"/api/sales/quotations/{quotation}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/sales/invoices/{invoice}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/sales/price-lists/{list}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/sales/reps/{rep}").ExpectError(404, "NOT_FOUND");
        await other.PostJson($"/api/documents/sa.invoice/{invoice}/post").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/print/sa.quotation/{quotation}").ExpectError(404, "NOT_FOUND");
        foreach (var key in new[] { "sa.quotations", "sa.orders", "sa.deliveries", "sa.invoices", "sa.returns", "sa.creditNotes", "sa.priceLists", "sa.discounts", "sa.reps" })
        {
            Assert.Empty((await other.PostJson($"/api/lists/{key}/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        }

        Assert.DoesNotContain((await other.GetAsync("/api/search?q=TENANT-A-REF").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "sa.documents");
        Assert.Contains((await a.Owner.GetAsync("/api/search?q=TENANT-A-REF").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "sa.documents");
        await other.PostJson("/api/sales/quotations", new { documentDate = "2026-11-02", branchId = b.BranchId, customerId = customer, lines = new[] { new { description = "x", quantity = 1m, unitPrice = 1m } } })
            .ExpectError(400, "VALIDATION_FAILED");
        await other.GetAsync($"/api/sales/customers/{customer}/profile").ExpectError(400, "VALIDATION_FAILED");
        Assert.Equal(0m, (await other.GetAsync($"/api/sales/reports/sales?companyId={b.CompanyId}&from=2026-01-01&to=2026-12-31").OkJson()).GetProperty("totalNetBase").GetDecimal());

        // Branch scope: a sales manager of one branch.
        var alex = await a.Ops.BranchAsync("ALX");
        var cairoOrder = Sa.Id(await a.Owner.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-02", branchId = a.BranchId, customerId = customer, lines = new[] { new { description = "x", quantity = 1m, unitPrice = 1m } },
        }).OkJson());
        var alexOrder = Sa.Id(await a.Owner.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-02", branchId = alex, customerId = customer, lines = new[] { new { description = "x", quantity = 1m, unitPrice = 1m } },
        }).OkJson());
        var managerRole = (await a.Owner.GetAsync("/api/roles").OkJson()).EnumerateArray()
            .Single(r => r.TryGetProperty("key", out var k) && k.GetString() == SystemRoles.SalesManager).GetProperty("id").GetGuid();
        using var manager = await a.Inv.InviteAsync(managerRole, new { allBranches = false, branchIds = new[] { a.BranchId }, ownCustomersOnly = false });
        await manager.GetAsync($"/api/sales/quotations/{cairoOrder}").OkJson();
        await manager.GetAsync($"/api/sales/quotations/{alexOrder}").ExpectError(404, "NOT_FOUND");
        await manager.PostJson("/api/sales/quotations", new
        {
            documentDate = "2026-11-02", branchId = alex, customerId = customer, lines = new[] { new { description = "x", quantity = 1m, unitPrice = 1m } },
        }).ExpectError(403, "BRANCH_OUT_OF_SCOPE");
    }

    [Fact]
    public async Task A_quotation_expired_or_superseded_by_its_revision_cannot_be_accepted()
    {
        var sa = await Sa.SetupAsync(Factory);
        var customer = await sa.CustomerAsync("عميل العرض");
        object Body(string validUntil) => new
        {
            documentDate = "2026-10-01", branchId = sa.BranchId, customerId = customer, validUntil, lines = new[] { new { description = "تركيب", quantity = 1m, unitPrice = 500m } },
        };
        var expired = Sa.Id(await sa.Owner.PostJson("/api/sales/quotations", Body("2026-10-15")).OkJson());
        await sa.PostAsync("sa.quotation", expired);
        var token = await sa.ShareAsync("sa.quotation", expired);
        using var anonymous = Factory.CreateClient();
        await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = true, name = "عميل" }).ExpectError(410, SalesErrorCodes.QuotationExpired);
        await sa.Owner.PostJson($"/api/sales/quotations/{expired}/order", new { documentDate = "2026-11-01" }).ExpectError(410, SalesErrorCodes.QuotationExpired);
        await (await anonymous.PostJson($"/api/public/share/{token}/respond", new { accept = false, name = "عميل", comment = "السعر عالي" })).EnsureOk();
        Assert.False((await sa.Owner.GetAsync($"/api/sales/quotations/{expired}").OkJson()).GetProperty("response").GetProperty("accepted").GetBoolean());

        // A revision supersedes its quotation: R1 is released, the first version is cancelled and its link refuses an answer.
        var quotation = Sa.Id(await sa.Owner.PostJson("/api/sales/quotations", Body("2027-12-31")).OkJson());
        await sa.PostAsync("sa.quotation", quotation);
        var link = await sa.ShareAsync("sa.quotation", quotation);
        var revision = await sa.Owner.PostJson($"/api/sales/quotations/{quotation}/revise").OkJson();
        var revisionId = Sa.Id(revision);
        await sa.PostAsync("sa.quotation", revisionId);
        Assert.EndsWith("-R1", (await sa.Owner.GetAsync($"/api/sales/quotations/{revisionId}").OkJson()).GetProperty("number").GetString());
        Assert.Equal("Cancelled", (await sa.Owner.GetAsync($"/api/sales/quotations/{quotation}").OkJson()).GetProperty("status").GetString());
        await anonymous.PostJson($"/api/public/share/{link}/respond", new { accept = true, name = "عميل" }).ExpectError(409, SalesErrorCodes.QuotationSuperseded);
        await sa.Owner.PostJson($"/api/sales/quotations/{revisionId}/response", new { accepted = true, name = "بالتليفون" }).OkJson();
        Sa.Id(await sa.Owner.PostJson($"/api/sales/quotations/{revisionId}/order", new { documentDate = "2026-11-01" }).OkJson());
    }

    [Fact]
    public async Task A_100_line_delivery_and_its_100_line_invoice_post_within_the_budget()
    {
        var sa = await Sa.SetupAsync(Factory);
        await sa.SettingsAsync(new { reservation = "Strict" });
        var items = new List<Guid>();
        for (var i = 0; i < 100; i++)
        {
            items.Add(await sa.Inv.ItemAsync($"SP-{i:000}", $"صنف {i}"));
        }

        await sa.Ops.OpeningAsync(sa.WarehouseId, "2026-11-01", items.Select(id => (object)new { itemId = id, quantity = 500m, unitCost = 2m }).ToArray());
        await sa.PriceListAsync("PERF", true, items.Select(id => (id, 5m, (decimal?)null)).ToArray());
        var customer = await sa.CustomerAsync("عميل الأداء");

        // Warm-up: one line through the chain.
        var warm = await sa.OrderAsync(sa.Owner, customer, "2026-11-02", (items[0], 1m, null));
        await sa.PostAsync("sa.order", warm);
        var warmDelivery = Sa.Id(await sa.Owner.PostJson($"/api/sales/orders/{warm}/delivery", new { documentDate = "2026-11-02" }).OkJson());
        await sa.PostAsync("sa.delivery", warmDelivery);
        await sa.PostAsync("sa.invoice", Sa.Id(await sa.Owner.PostJson("/api/sales/invoices/from-deliveries", new { documentDate = "2026-11-02", deliveryIds = new[] { warmDelivery } }).OkJson()));

        var order = await sa.OrderAsync(sa.Owner, customer, "2026-11-03", items.Select((id, i) => (id, 10m + i, (decimal?)null)).ToArray());
        await sa.PostAsync("sa.order", order);
        var delivery = Sa.Id(await sa.Owner.PostJson($"/api/sales/orders/{order}/delivery", new { documentDate = "2026-11-03" }).OkJson());
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await sa.PostAsync("sa.delivery", delivery);
        var deliveryTime = watch.Elapsed;
        var invoice = Sa.Id(await sa.Owner.PostJson("/api/sales/invoices/from-deliveries", new { documentDate = "2026-11-04", deliveryIds = new[] { delivery } }).OkJson());
        watch.Restart();
        await sa.PostAsync("sa.invoice", invoice);
        var invoiceTime = watch.Elapsed;

        var quantity = items.Select((_, i) => 10m + i).Sum();
        await sa.AssertBalancesAsync(Later, (Cogs, 2m + quantity * 2m), (Sales, -(5m + quantity * 5m)));
        await sa.Inv.AssertReconciledAsync(Later, 100 * 500m * 2m - (2m + quantity * 2m));
        var times = $"Posting a 100-line delivery took {deliveryTime.TotalMilliseconds:0} ms, a 100-line invoice {invoiceTime.TotalMilliseconds:0} ms.";
        // The delivery includes its one-step warehouse flow and the reservations consumed (P10 budgets the 100-line step alone at 5 s, as P11's receipt).
        Assert.True(deliveryTime < TimeSpan.FromSeconds(8) && invoiceTime < TimeSpan.FromSeconds(3), times);
    }
}

/// <summary>A signed-up tenant with its chart, treasury, warehouse and units, and the sales helpers.</summary>
internal sealed record Sa(Pu Pu)
{
    public HttpClient Owner => Pu.Owner;
    public Tr Tr => Pu.Tr;
    public Inv Inv => Pu.Inv;
    public Ops Ops => new(Pu.Inv);
    public Guid CompanyId => Pu.CompanyId;
    public Guid BranchId => Pu.BranchId;
    public Guid WarehouseId => Pu.WarehouseId;

    public static async Task<Sa> SetupAsync(ApiFactory factory, string country = "EG") => new(await Pu.SetupAsync(factory, country));

    public static Guid Id(JsonElement e) => e.GetProperty("id").GetGuid();

    public static string[] Actions(string resource) => new[] { "view", "create", "edit", "post", "print" }.Select(a => $"{resource}.{a}").ToArray();

    public async Task<T> ScopeAsync<T>(Func<IServiceProvider, Task<T>> work)
    {
        await using var scope = await Tr.Gl.ScopeAsync();
        return await work(scope.ServiceProvider);
    }

    public Task SettingsAsync(object body) => Owner.PutJson($"/api/sales/settings?companyId={CompanyId}", body).OkJson();

    public async Task<Guid> CustomerAsync(string name, object? profile = null)
    {
        var id = Id(await Owner.PostJson("/api/partners", new { nameAr = name, nameEn = name, type = "Business", roles = new[] { new { role = "Customer" } } }).OkJson());
        if (profile is not null)
        {
            await ProfileAsync(id, profile);
        }

        return id;
    }

    public Task ProfileAsync(Guid customer, object profile) => Owner.PutJson($"/api/sales/customers/{customer}/profile", profile).OkJson();

    public async Task<Guid> PriceListAsync(string code, bool isDefault, params (Guid Item, decimal Price, decimal? Minimum)[] lines) =>
        Id(await Owner.PostJson("/api/sales/price-lists", new
        {
            code, nameAr = "قائمة " + code, currencyCode = "EGP", isDefault,
            lines = lines.Select(l => new { itemId = l.Item, unitPrice = l.Price, minimumPrice = l.Minimum }).ToArray(),
        }).OkJson());

    public object OrderBody(Guid customer, string date, params (Guid Item, decimal Quantity, decimal? Discount)[] lines) => new
    {
        documentDate = date, branchId = BranchId, customerId = customer, warehouseId = WarehouseId,
        lines = lines.Length == 0
            ? new object[] { new { description = "خدمة", quantity = 1m, unitPrice = 10m } }
            : lines.Select(l => (object)new { itemId = l.Item, quantity = l.Quantity, discountPercent = l.Discount }).ToArray(),
    };

    public async Task<Guid> OrderAsync(HttpClient client, Guid customer, string date, params (Guid Item, decimal Quantity, decimal? Discount)[] lines) =>
        Id(await client.PostJson("/api/sales/orders", OrderBody(customer, date, lines)).OkJson());

    public async Task PostAsync(string type, Guid id, HttpClient? client = null) => await (client ?? Owner).PostJson($"/api/documents/{type}/{id}/post").OkJson();

    public Task PostError(string type, Guid id, int status, string code) => Owner.PostJson($"/api/documents/{type}/{id}/post").ExpectError(status, code);

    /// <summary>An approval share link of a document; returns its token.</summary>
    public async Task<string> ShareAsync(string type, Guid id)
    {
        var url = (await Owner.PostJson("/api/share-links", new { entityType = type, entityId = id, purpose = "Approval", days = 14 }).OkJson()).GetProperty("url").GetString()!;
        return url[(url.IndexOf("/s/", StringComparison.Ordinal) + 3)..];
    }

    /// <summary>An approval rule of a type on a 0/1 fact, approved by the owner.</summary>
    public Task ApprovalRuleAsync(string type, string fact) => Owner.PostJson("/api/approval-rules", new
    {
        documentTypeKey = type, nameAr = fact, nameEn = fact, priority = 1, isActive = true, allowSelfApproval = true,
        conditions = new[] { new { fact, @operator = "GreaterThan", value = 0m } }, steps = new object[] { new { order = 1, approverUserId = Tr.Bp.Tenant.OwnerId } },
    }).OkJson();

    public async Task<Guid> RoleAsync(string name, string[] permissions) =>
        Id(await Owner.PostJson("/api/roles", new { nameAr = name, nameEn = name, requiresTwoFactor = false, permissions }).OkJson());

    /// <summary>A sales rep user (the Sales Rep role, own customers only) and their rep record.</summary>
    public async Task<(Guid RepId, HttpClient Client)> RepAsync(string code)
    {
        var role = (await Owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Single(r => r.TryGetProperty("key", out var k) && k.GetString() == SystemRoles.SalesRep)
            .GetProperty("id").GetGuid();
        var client = await Inv.InviteAsync(role, new { allBranches = true, ownCustomersOnly = true });
        var userId = (await client.GetAsync("/api/me").OkJson()).GetProperty("user").GetProperty("id").GetGuid();
        var rep = Id(await Owner.PostJson("/api/sales/reps", new { code, nameAr = "مندوب " + code, userId, commissionBasis = "Sales", commissionPercent = 1m }).OkJson());
        return (rep, client);
    }

    public async Task<decimal> ReservedAsync(Guid order) =>
        (await Owner.GetAsync($"/api/inventory/commitments?sourceType=sa.order&sourceId={order}").OkJson()).EnumerateArray()
        .Where(c => c.GetProperty("status").GetString() == "Open").Sum(c => c.GetProperty("quantity").GetDecimal()); // what is still reserved (consumption lowers it)

    public Task AssertBalancesAsync(string asOf, params (string Code, decimal Expected)[] balances) => Pu.AssertBalancesAsync(asOf, balances);
}
