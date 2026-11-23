using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P9: items, warehouses, the stock ledger and costing on real SQL Server. Receipts, deliveries and late costs are posted through the
/// stock ledger contract as P11 and P12 will post them (no purchase or sales documents yet); the manual documents through the P3 lifecycle.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class InventoryTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string Inventory = "120401";
    private const string Grni = "220103";
    private const string OpeningBalances = "320103";
    private const string Cogs = "510101";
    private const string ScrapExpense = "510103";
    private const string Samples = "530104";
    private const string Later = "2099-12-31";

    [Fact]
    public async Task Valuation_reconciles_with_the_inventory_account_through_opening_receipts_issues_late_cost_negative_stock_scrap_internal_issue_and_cancellation()
    {
        var inv = await Inv.SetupAsync(Factory);
        var owner = inv.Owner;
        var a = await inv.ItemAsync("A-100", "صنف أ");
        var b = await inv.ItemAsync("B-200", "دواء ب", tracking: "Batch", hasExpiry: true);
        var s = await inv.ItemAsync("S-300", "جهاز س", tracking: "Serial");
        var fifo = (await owner.PostJson("/api/inventory/groups", new { code = "FIFO", nameAr = "مجموعة الوارد أولا", costingMethod = "Fifo" }).OkJson()).GetProperty("id").GetGuid();
        var c = await inv.ItemAsync("C-400", "صنف ج", groupId: fifo);

        // Opening stock from a CSV file, posted on import: Inventory against Opening balances.
        var csv = "warehouseCode,itemCode,quantity,unitCost,batchNumber,expiryDate,serialNumbers\n"
                  + $"{inv.WarehouseCode},A-100,100,10,,,\n"
                  + $"{inv.WarehouseCode},B-200,50,20,LOT-1,2027-01-31,\n"
                  + $"{inv.WarehouseCode},S-300,3,100,,,SN-1;SN-2;SN-3\n";
        var job = await Inv.UploadAsync(owner, "inv.openingStock", csv, ("openingDate", "2026-10-01"), ("post", "true"));
        var validation = await owner.PostJson($"/api/imports/jobs/{job}/validate").OkJson();
        Assert.Empty(validation.GetProperty("errors").EnumerateArray());
        Assert.Equal(3, (await owner.PostJson($"/api/imports/jobs/{job}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var opening = Assert.Single((await owner.PostJson("/api/lists/inv.openings/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        Assert.Equal("Posted", opening.GetProperty("status").GetString());
        Assert.Equal(2_300m, opening.GetProperty("totalCost").GetDecimal());
        await inv.AssertBalancesAsync("2026-10-01", (Inventory, 2_300m), (OpeningBalances, -2_300m));
        await inv.AssertReconciledAsync("2026-10-01", 2_300m);

        // A goods receipt (P11): Inventory against GRNI; then a delivery (P12) at the moving average: COGS against Inventory.
        var receipt = await inv.MoveAsync("2026-10-05", "test.receipt", "GRN-1",
            inv.Line(a, StockDirection.In, 50, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 600m) with { Key = "L1" });
        var delivery = await inv.MoveAsync("2026-10-10", "test.delivery", "DLV-1", inv.Line(a, StockDirection.Out, 60, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        Assert.Equal(640m, delivery.Prepared.OutboundCost); // 60 × 1600 / 150
        await inv.AssertBalancesAsync("2026-10-10", (Inventory, 2_260m), (Grni, -600m), (Cogs, 640m));
        var asOf = await owner.GetAsync($"/api/inventory/reports/stock?companyId={inv.CompanyId}&itemId={a}&asOf=2026-10-07&byLocation=false").OkJson();
        Assert.Equal(150m, asOf.GetProperty("totalQuantity").GetDecimal());
        Assert.Equal(1_600m, asOf.GetProperty("totalValue").GetDecimal());

        // The vendor bill costs 60 more than the receipt: 36 stays in stock (90 of the 150 units), 24 goes to the 60 units already sold.
        var late = await inv.LateCostAsync("2026-10-15", "test.bill", "BILL-1", new CostAdjustmentLine
        {
            ReceiptSourceType = "test.receipt", ReceiptSourceId = receipt.SourceId, ReceiptLineKey = "L1", Amount = 60m, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced,
        });
        Assert.Equal(-24m, Assert.Single(late.Result.Adjustments).Amount);
        await inv.AssertBalancesAsync("2026-10-15", (Inventory, 2_296m), (Grni, -660m), (Cogs, 664m));
        await inv.AssertReconciledAsync("2026-10-15", 2_296m);

        // Negative stock (rule R8): blocked by default, then allowed by the company setting for a user holding sensitive.sellNegativeStock.
        var tooMuch = inv.Line(a, StockDirection.Out, 100, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold);
        Assert.Equal(InventoryErrorCodes.NegativeStock, (await Assert.ThrowsAsync<ApiException>(() => inv.MoveAsync("2026-10-20", "test.delivery", "DLV-X", tooMuch))).Code);
        await inv.SettingsAsync(allowNegative: true);
        var below = await inv.MoveAsync("2026-10-20", "test.delivery", "DLV-2", tooMuch);
        Assert.Equal(10m, below.Prepared.Lines[0].ShortQuantity);
        Assert.Equal(1_106.67m, below.Prepared.OutboundCost); // 996 for the 90 on hand + 10 at the last unit cost (11.066667)
        Assert.Equal(-10m, await inv.OnHandAsync(a));
        await inv.AssertReconciledAsync("2026-10-20", 1_189.33m);

        // Stock arrives at 15: the 10 units owed are costed at it, and the delivery's cost is adjusted (COGS + 39.33) in its own entry.
        var arrival = await inv.MoveAsync("2026-10-25", "test.receipt", "GRN-2",
            inv.Line(a, StockDirection.In, 20, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 300m));
        var resolved = Assert.Single(arrival.Result.Adjustments);
        Assert.Equal(-39.33m, resolved.Amount);
        Assert.Equal(new DateOnly(2026, 10, 25), resolved.Date);
        await inv.AssertBalancesAsync("2026-10-25", (Inventory, 1_450m), (Cogs, 1_810m));
        await inv.AssertReconciledAsync("2026-10-25", 1_450m);

        // FIFO with a back-dated receipt: the older layer is replayed first and the later issue is revalued (COGS - 25).
        await inv.MoveAsync("2026-10-12", "test.receipt", "GRN-C1", inv.Line(c, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m));
        var cOut = await inv.MoveAsync("2026-10-14", "test.delivery", "DLV-C1", inv.Line(c, StockDirection.Out, 5, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        Assert.Equal(50m, cOut.Prepared.OutboundCost);
        var backDated = await inv.MoveAsync("2026-10-11", "test.receipt", "GRN-C0",
            inv.Line(c, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 50m));
        var revalued = Assert.Single(backDated.Result.Adjustments);
        Assert.Equal(25m, revalued.Amount);
        Assert.Equal(new DateOnly(2026, 10, 14), revalued.Date);
        await inv.AssertBalancesAsync("2026-10-31", (Inventory, 1_575m), (Cogs, 1_835m));

        // Scrap needs an approval rule; with one it goes through submit and approve, then posts Scrap expense against Inventory.
        var scrapBody = new
        {
            documentDate = "2026-10-26", warehouseId = inv.WarehouseId, reason = "كسر", lines = new[] { new { itemId = b, quantity = 5m, batchNumber = "LOT-1" } },
        };
        var unapproved = Inv.Id(await owner.PostJson("/api/inventory/scraps", scrapBody).OkJson());
        await owner.PostJson($"/api/documents/inv.scrap/{unapproved}/post").ExpectError(409, InventoryErrorCodes.ScrapApprovalRequired);
        await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "inv.scrap", nameAr = "اعتماد الإهلاك", nameEn = "Scrap approval", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(), steps = new object[] { new { order = 1, approverUserId = inv.Bp.Tenant.OwnerId } },
        }).OkJson();
        await owner.PostJson($"/api/documents/inv.scrap/{unapproved}/post").ExpectError(409, "APPROVAL_REQUIRED");
        Assert.Equal("PendingApproval", (await owner.PostJson($"/api/documents/inv.scrap/{unapproved}/submit").OkJson()).GetProperty("status").GetString());
        await owner.PostJson($"/api/documents/inv.scrap/{unapproved}/approve", new { comment = "ok" }).OkJson();
        await owner.PostJson($"/api/documents/inv.scrap/{unapproved}/post").OkJson();
        var scrap = await owner.GetAsync($"/api/inventory/scraps/{unapproved}").OkJson();
        Assert.Equal(100m, scrap.GetProperty("totalCost").GetDecimal());
        Assert.Single(scrap.GetProperty("stockEntries").EnumerateArray());
        await inv.AssertBalancesAsync("2026-10-31", (ScrapExpense, 100m), (Inventory, 1_475m));

        // An internal issue of samples with a cost center: the samples expense against Inventory; cancelling it posts the reversal at its cost.
        var center = await inv.Bp.Gl.CostCenterAsync("MKT");
        var issue = await inv.PostDocumentAsync("internal-issues", "inv.internalIssue", new
        {
            documentDate = "2026-10-27", warehouseId = inv.WarehouseId, issueKind = "Samples", costCenterId = center, recipientName = "معرض",
            lines = new[] { new { itemId = a, quantity = 4m } },
        });
        Assert.Equal(60m, (await owner.GetAsync($"/api/inventory/internal-issues/{issue}").OkJson()).GetProperty("totalCost").GetDecimal());
        await inv.AssertBalancesAsync("2026-10-31", (Samples, 60m), (Inventory, 1_415m));
        await inv.AssertReconciledAsync("2026-10-31", 1_415m);
        var cancelled = await owner.PostJson($"/api/documents/inv.internalIssue/{issue}/cancel", new { reason = "خطأ" }).OkJson();
        var reversal = await owner.GetAsync($"/api/inventory/internal-issues/{cancelled.GetProperty("reversalId").GetGuid()}").OkJson();
        Assert.Equal(4m, Assert.Single(reversal.GetProperty("stockEntries").EnumerateArray()).GetProperty("quantity").GetDecimal());
        await inv.AssertBalancesAsync(Later, (Samples, 0m), (Inventory, 1_475m));
        var final = await inv.AssertReconciledAsync(Later, 1_475m);
        Assert.Equal(1_475m, final.GetProperty("totalValue").GetDecimal());
        var byGroup = await owner.GetAsync($"/api/inventory/reports/valuation?companyId={inv.CompanyId}&asOf={Later}&groupBy=Group").OkJson();
        Assert.Equal(1_475m, byGroup.GetProperty("rows").EnumerateArray().Sum(r => r.GetProperty("value").GetDecimal()));
        Assert.Contains(byGroup.GetProperty("rows").EnumerateArray(), r => r.GetProperty("code").GetString() == "FIFO" && r.GetProperty("value").GetDecimal() == 125m);

        // The item card: every movement with the running quantity and value.
        var card = await owner.GetAsync($"/api/inventory/reports/item-card?itemId={a}&companyId={inv.CompanyId}&from=2026-10-01&to=2026-10-31").OkJson();
        Assert.Equal(6, card.GetProperty("lines").GetArrayLength());
        Assert.Equal(6m, card.GetProperty("closingQuantity").GetDecimal());
        Assert.Equal(90m, card.GetProperty("closingValue").GetDecimal());
        var xlsx = await owner.GetAsync($"/api/inventory/reports/valuation/export?companyId={inv.CompanyId}&format=xlsx");
        await xlsx.EnsureOk();
        var pdf = await owner.GetAsync($"/api/inventory/reports/item-card/export?itemId={a}&companyId={inv.CompanyId}&from=2026-10-01&to=2026-10-31&format=pdf");
        await pdf.EnsureOk();
        Assert.Equal("application/pdf", pdf.Content.Headers.ContentType?.MediaType);

        // The derived tables agree with the ledger, and rebuild from it to the same state.
        Assert.Empty((await owner.GetAsync("/api/inventory/maintenance/check").OkJson()).EnumerateArray());
        var rebuilt = await owner.PostJson("/api/inventory/maintenance/rebuild").OkJson();
        Assert.Empty(rebuilt.GetProperty("issues").EnumerateArray());
        Assert.Equal(10m, await inv.OnHandAsync(a));
        await inv.Bp.Gl.AssertTrialBalanceIsZeroAsync();
    }

    [Fact]
    public async Task Serials_are_received_and_issued_once_batches_need_their_number_and_expired_batches_are_not_issued()
    {
        var inv = await Inv.SetupAsync(Factory);
        var s = await inv.ItemAsync("SER-1", "هاتف", tracking: "Serial");
        var b = await inv.ItemAsync("BAT-1", "لبن", tracking: "Batch", hasExpiry: true);
        await inv.MoveAsync("2026-11-01", "test.receipt", "GRN-S",
            inv.Line(s, StockDirection.In, 2, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 2_000m) with { SerialNumbers = ["IMEI-1", "IMEI-2"] });

        async Task Fails(string code, StockLineRequest line) =>
            Assert.Equal(code, (await Assert.ThrowsAsync<ApiException>(() => inv.MoveAsync("2026-11-02", "test.x", "X", line))).Code);

        var receiveAgain = inv.Line(s, StockDirection.In, 1, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 1_000m) with { SerialNumbers = ["imei-1"] };
        await Fails(InventoryErrorCodes.SerialInStock, receiveAgain);
        await Fails(InventoryErrorCodes.SerialCount, inv.Line(s, StockDirection.Out, 2, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { SerialNumbers = ["IMEI-1"] });
        var sell = inv.Line(s, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { SerialNumbers = ["IMEI-1"] };
        var sold = await inv.MoveAsync("2026-11-03", "test.delivery", "DLV-S", sell);
        Assert.Equal(1_000m, sold.Prepared.OutboundCost);
        await Assert.ThrowsAsync<ApiException>(() => inv.MoveAsync("2026-11-04", "test.delivery", "DLV-S2", sell));
        await Fails(InventoryErrorCodes.SerialNotInStock, sell);

        // A sales return brings the serial back at its delivery's cost (a fixed application); then it can be sold again.
        var returned = await inv.MoveAsync("2026-11-05", "test.return", "RET-S",
            inv.Line(s, StockDirection.In, 1, StockMovementKind.SaleReturn, PostingPurposes.CostOfGoodsSold) with
            {
                SerialNumbers = ["IMEI-1"], AppliesToEntryId = Assert.Single(sold.Result.Entries).Id,
            });
        Assert.Equal(1_000m, returned.Prepared.Lines[0].CostAmount);
        var serial = Assert.Single((await inv.Owner.GetAsync($"/api/inventory/serials?itemId={s}&number=imei-1").OkJson()).EnumerateArray());
        Assert.Equal("InStock", serial.GetProperty("status").GetString());

        // Serials never go below zero, whatever the settings.
        await inv.SettingsAsync(allowNegative: true);
        await Fails(InventoryErrorCodes.SerialNotInStock, inv.Line(s, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { SerialNumbers = ["IMEI-9"] });

        // Batches: a number is required, a new one needs its expiry, and FEFO suggests the nearest expiry; an expired batch is not sold.
        await Fails(InventoryErrorCodes.BatchRequired, inv.Line(b, StockDirection.In, 5, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 50m));
        await Fails(InventoryErrorCodes.ExpiryRequired,
            inv.Line(b, StockDirection.In, 5, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 50m) with { BatchNumber = "L-NEW" });
        await inv.MoveAsync("2026-11-01", "test.receipt", "GRN-B",
            inv.Line(b, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m) with { BatchNumber = "L-OLD", ExpiryDate = new DateOnly(2026, 11, 10) },
            inv.Line(b, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 120m) with { BatchNumber = "L-LATE", ExpiryDate = new DateOnly(2027, 3, 1) },
            inv.Line(b, StockDirection.In, 5, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 50m) with { BatchNumber = "L-SOON", ExpiryDate = new DateOnly(2026, 12, 1) });
        var fefo = await inv.Owner.GetAsync($"/api/inventory/items/{b}/fefo?warehouseId={inv.WarehouseId}&quantity=12&date=2026-11-20").OkJson();
        Assert.Equal(["L-SOON", "L-LATE"], fefo.GetProperty("allocations").EnumerateArray().Select(x => x.GetProperty("number").GetString()));
        var expired = inv.Line(b, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { BatchNumber = "L-OLD" };
        Assert.Equal(InventoryErrorCodes.BatchExpired, (await Assert.ThrowsAsync<ApiException>(() => inv.MoveAsync("2026-11-20", "test.delivery", "D", expired))).Code);
        await inv.MoveAsync("2026-11-20", "test.scrap", "SC", expired with { Kind = StockMovementKind.Scrap, CounterPurpose = PostingPurposes.Scrap });
        Assert.Contains((await inv.Owner.PostJson("/api/lists/inv.batches/query", new { }).OkJson()).GetProperty("items").EnumerateArray(),
            r => r.GetProperty("number").GetString() == "L-OLD" && r.GetProperty("onHand").GetDecimal() == 9m);
        Assert.Contains((await inv.Owner.GetAsync("/api/search?q=IMEI").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "inv.serials");
        await inv.AssertReconciledAsync(Later, null);
    }

    [Fact]
    public async Task Negative_stock_is_blocked_without_the_permission_or_the_setting_and_a_warehouse_can_refuse_it()
    {
        var inv = await Inv.SetupAsync(Factory);
        var a = await inv.ItemAsync("N-1", "صنف");
        await inv.PostDocumentAsync("openings", "inv.opening", new { documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = a, quantity = 3m, unitCost = 10m } } });
        var issue = new { documentDate = "2026-11-02", warehouseId = inv.WarehouseId, costCenterId = await inv.Bp.Gl.CostCenterAsync("ADM"), lines = new[] { new { itemId = a, quantity = 5m } } };

        // The storekeeper may issue but does not hold sensitive.sellNegativeStock: blocked even with the setting on.
        await inv.SettingsAsync(allowNegative: true);
        using var keeper = await inv.InviteAsync(SystemRoles.Storekeeper);
        var draft = Inv.Id(await keeper.PostJson("/api/inventory/internal-issues", issue).OkJson());
        await keeper.PostJson($"/api/documents/inv.internalIssue/{draft}/post").ExpectError(409, InventoryErrorCodes.NegativeStock);

        // The owner holds it, but a warehouse that refuses negative stock overrides the company.
        var warehouse = await inv.Owner.GetAsync($"/api/inventory/warehouses/{inv.WarehouseId}").OkJson();
        await inv.Owner.PutJson($"/api/inventory/warehouses/{inv.WarehouseId}", new
        {
            nameAr = warehouse.GetProperty("nameAr").GetString(), branchId = inv.BranchId, allowNegativeStock = false,
        }).OkJson();
        await inv.Owner.PostJson($"/api/documents/inv.internalIssue/{draft}/post").ExpectError(409, InventoryErrorCodes.NegativeStock);
        await inv.Owner.PutJson($"/api/inventory/warehouses/{inv.WarehouseId}", new { nameAr = "المخزن الرئيسي", branchId = inv.BranchId }).OkJson();
        await inv.Owner.PostJson($"/api/documents/inv.internalIssue/{draft}/post").OkJson();
        Assert.Equal(-2m, await inv.OnHandAsync(a));

        // Without the setting, the owner is blocked too (rule R8: blocked by default).
        await inv.SettingsAsync(allowNegative: false);
        var second = Inv.Id(await inv.Owner.PostJson("/api/inventory/internal-issues", issue).OkJson());
        await inv.Owner.PostJson($"/api/documents/inv.internalIssue/{second}/post").ExpectError(409, InventoryErrorCodes.NegativeStock);
        await inv.AssertReconciledAsync(Later, -20m); // 30 in, 50 out: the 2 units owed are valued at the last cost until stock arrives
    }

    [Fact]
    public async Task Cost_fields_are_hidden_from_users_without_view_cost_and_they_cannot_set_them()
    {
        var inv = await Inv.SetupAsync(Factory);
        var a = await inv.ItemAsync("COST-1", "صنف التكلفة");
        using var keeper = await inv.InviteAsync(SystemRoles.Storekeeper);

        // The storekeeper types an opening balance with a cost: it is not kept (the write rule), and no cost comes back.
        var draft = await keeper.PostJson("/api/inventory/openings", new
        {
            documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = a, quantity = 10m, unitCost = 99m } },
        }).OkJson();
        var id = Inv.Id(draft);
        var line = draft.GetProperty("lines")[0];
        Assert.False(line.TryGetProperty("unitCost", out _));
        Assert.False(draft.TryGetProperty("totalCost", out _));
        Assert.Equal(0m, (await inv.Owner.GetAsync($"/api/inventory/openings/{id}").OkJson()).GetProperty("lines")[0].GetProperty("unitCost").GetDecimal());

        // The owner sets 7; the storekeeper's later edit of the same line keeps it.
        var lineId = line.GetProperty("id").GetGuid();
        await inv.Owner.PutJson($"/api/inventory/openings/{id}", new
        {
            documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { id = lineId, itemId = a, quantity = 10m, unitCost = 7m } },
        }).OkJson();
        await keeper.PutJson($"/api/inventory/openings/{id}", new
        {
            documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { id = lineId, itemId = a, quantity = 12m, unitCost = 999m } },
        }).OkJson();
        var stored = await inv.Owner.GetAsync($"/api/inventory/openings/{id}").OkJson();
        Assert.Equal(7m, stored.GetProperty("lines")[0].GetProperty("unitCost").GetDecimal());
        Assert.Equal(12m, stored.GetProperty("lines")[0].GetProperty("quantity").GetDecimal());
        await keeper.PostJson($"/api/documents/inv.opening/{id}/post").OkJson();

        // Items, movements, stock, the item card and the valuation show costs only to the owner.
        Assert.True((await inv.Owner.GetAsync($"/api/inventory/items/{a}").OkJson()).TryGetProperty("costs", out var costs));
        Assert.Equal(84m, costs[0].GetProperty("value").GetDecimal());
        Assert.False((await keeper.GetAsync($"/api/inventory/items/{a}").OkJson()).TryGetProperty("costs", out _));
        var movements = await keeper.PostJson("/api/lists/inv.movements/query", new { }).OkJson();
        Assert.False(movements.GetProperty("items")[0].TryGetProperty("costAmount", out _));
        Assert.True((await inv.Owner.PostJson("/api/lists/inv.movements/query", new { }).OkJson()).GetProperty("items")[0].TryGetProperty("costAmount", out _));
        var stock = await keeper.GetAsync($"/api/inventory/reports/stock?companyId={inv.CompanyId}").OkJson();
        Assert.False(stock.GetProperty("rows")[0].TryGetProperty("value", out _));
        Assert.False(stock.TryGetProperty("totalValue", out _));
        Assert.False((await keeper.GetAsync($"/api/inventory/reports/item-card?itemId={a}&companyId={inv.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson())
            .GetProperty("lines")[0].TryGetProperty("cost", out _));
        await keeper.GetAsync($"/api/inventory/reports/valuation?companyId={inv.CompanyId}").ExpectError(403, "PERMISSION_DENIED");
        var entries = await keeper.GetAsync($"/api/inventory/entries?sourceType=inv.opening&sourceId={id}").OkJson();
        Assert.False(entries[0].TryGetProperty("costAmount", out _));

        // Nor can the storekeeper import costs; the approved vendor's last price stays as the owner set it.
        var job = await Inv.UploadAsync(keeper, "inv.openingStock", $"warehouseCode,itemCode,quantity,unitCost\n{inv.WarehouseCode},COST-1,1,5\n", [("openingDate", "2026-11-02")]);
        var errors = (await keeper.PostJson($"/api/imports/jobs/{job}/validate").OkJson()).GetProperty("errors").EnumerateArray().ToList();
        Assert.Contains(errors, e => e.GetProperty("code").GetString() == "PERMISSION_DENIED");
        var vendor = await inv.Bp.PartnerAsync("مورد الصنف", "Vendor");
        await inv.Owner.PutJson($"/api/inventory/items/{a}/vendors", new { vendors = new[] { new { partnerId = vendor, isPreferred = true, lastPurchasePrice = 6.5m, lastPurchaseCurrency = "EGP" } } })
            .OkJson();
        var keepersView = await keeper.PutJson($"/api/inventory/items/{a}/vendors", new { vendors = new[] { new { partnerId = vendor, lastPurchasePrice = 1m } } }).OkJson();
        Assert.False(keepersView[0].TryGetProperty("lastPurchasePrice", out _));
        Assert.Equal(6.5m, (await inv.Owner.GetAsync($"/api/inventory/items/{a}/vendors").OkJson())[0].GetProperty("lastPurchasePrice").GetDecimal());
        await inv.AssertReconciledAsync(Later, 84m);
    }

    [Fact]
    public async Task Items_have_units_barcodes_variants_scale_labels_search_imports_vendors_and_only_unused_ones_are_deleted()
    {
        var inv = await Inv.SetupAsync(Factory);
        var owner = inv.Owner;
        var category = Inv.Id(await owner.PostJson("/api/inventory/categories", new { code = "FOOD", nameAr = "أغذية" }).OkJson());
        var child = Inv.Id(await owner.PostJson("/api/inventory/categories", new { code = "GRAIN", nameAr = "حبوب", parentId = category }).OkJson());
        await owner.PutJson($"/api/inventory/categories/{category}", new { code = "FOOD", nameAr = "أغذية", parentId = child }).ExpectError(400, "VALIDATION_FAILED");

        // A weighed item sold by the kilogram, bought by the 25 kg bag, with a barcode per unit and its e-invoice code (GS1, checked).
        var gtin = "622123456789" + ScaleBarcodes.CheckDigit("622123456789");
        var rice = await owner.PostJson("/api/inventory/items", new
        {
            code = "RICE", nameAr = "أرز مصري", nameEn = "Egyptian rice", baseUnitId = inv.Units["KG"], categoryId = child, isWeighed = true, scaleCode = "123",
            units = new[] { new { unitId = inv.Units["BAG"], factor = 25m } }, purchaseUnitId = inv.Units["BAG"], salesUnitId = inv.Units["KG"],
            barcodes = new object[] { new { barcode = "1000000000017", isPrimary = true }, new { barcode = "١٠٠٠٠٠٠٠٠٠٠٢٤", unitId = inv.Units["BAG"] } },
            taxCodeType = "GS1", taxItemCode = gtin, hsCode = "100630", countryOfOrigin = "EG",
        }).OkJson();
        var riceId = Inv.Id(rice);
        Assert.Equal(2, rice.GetProperty("units").GetArrayLength());
        await owner.PostJson("/api/inventory/items", new { code = "BAD", nameAr = "س", baseUnitId = inv.Units["PCS"], taxCodeType = "GS1", taxItemCode = "6221234567890" })
            .ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson("/api/inventory/items", new { code = "DUP", nameAr = "س", baseUnitId = inv.Units["PCS"], barcodes = new[] { new { barcode = "1000000000017" } } })
            .ExpectError(409, InventoryErrorCodes.BarcodeTaken);

        var bag = await owner.GetAsync("/api/inventory/items/lookup?code=1000000000024").OkJson();
        Assert.Equal(riceId, bag.GetProperty("item").GetProperty("id").GetGuid());
        Assert.Equal("BAG", bag.GetProperty("unit").GetProperty("code").GetString());
        Assert.Equal(25m, bag.GetProperty("baseQuantity").GetDecimal());
        var formats = (await owner.GetAsync("/api/inventory/scale-formats").OkJson()).EnumerateArray().ToList();
        var format = JsonSerializer.Deserialize<ScaleBarcodeFormatInfo>(formats.Single().GetRawText(), TestApi.JsonOptions)!;
        var label = ScaleBarcodes.Build(format, "123", 1.234m);
        var scanned = await owner.GetAsync($"/api/inventory/items/lookup?code={label}").OkJson();
        Assert.Equal(riceId, scanned.GetProperty("item").GetProperty("id").GetGuid());
        Assert.Equal(1.234m, scanned.GetProperty("baseQuantity").GetDecimal());
        Assert.Equal(1.234m, (await owner.PostJson("/api/inventory/scale-formats/parse", new { barcode = label }).OkJson()).GetProperty("baseQuantity").GetDecimal());

        // A template with two variants, each an item of its own (code, barcode, stock); a template holds no stock.
        var shirt = Inv.Id(await owner.PostJson("/api/inventory/items", new { code = "TSHIRT", nameAr = "تيشيرت", baseUnitId = inv.Units["PCS"], categoryId = category, isTemplate = true }).OkJson());
        var small = Inv.Id(await owner.PostJson($"/api/inventory/items/{shirt}/variants", new { size = "S", color = "أحمر", barcodes = new[] { new { barcode = "VAR-S-RED" } } }).OkJson());
        await owner.PostJson($"/api/inventory/items/{shirt}/variants", new { size = "M", color = "أحمر" }).OkJson();
        await owner.PostJson($"/api/inventory/items/{shirt}/variants", new { size = "S", color = "أحمر" }).ExpectError(409, "DUPLICATE_CODE");
        var variants = (await owner.GetAsync($"/api/inventory/items/{shirt}/variants").OkJson()).EnumerateArray().ToList();
        Assert.Equal(2, variants.Count);
        Assert.All(variants, v => Assert.Equal(category, v.GetProperty("categoryId").GetGuid()));
        await owner.PostJson("/api/inventory/openings", new { documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = shirt, quantity = 1m } } })
            .ExpectError(400, "VALIDATION_FAILED");
        await inv.PostDocumentAsync("openings", "inv.opening", new
        {
            documentDate = "2026-11-01", warehouseId = inv.WarehouseId,
            lines = new object[] { new { itemId = small, quantity = 4m, unitCost = 50m }, new { itemId = riceId, quantity = 2m, unitId = inv.Units["BAG"], unitCost = 500m } },
        });
        Assert.Equal(50m, await inv.OnHandAsync(riceId));

        // Search folds the Arabic forms and finds barcodes; the list shows a custom field.
        var hits = (await owner.GetAsync($"/api/search?q={Uri.EscapeDataString("ارز")}").OkJson()).EnumerateArray().Single(g => g.GetProperty("key").GetString() == "inv.items");
        Assert.Equal(riceId, hits.GetProperty("hits")[0].GetProperty("id").GetGuid());
        Assert.Contains((await owner.GetAsync("/api/search?q=VAR-S-RED").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "inv.items");
        await owner.PostJson("/api/custom-fields", new
        {
            entityType = "inv.item", key = "shelfLife", labelAr = "مدة الصلاحية", labelEn = "Shelf life", type = "Number", options = Array.Empty<object>(),
            isRequired = false, showInList = true, showInPrint = false, showInFilters = true, sortOrder = 1,
        }).OkJson();
        await owner.PutJson($"/api/custom-fields/values/inv.item/{riceId}", new { shelfLife = 365 }).OkJsonOrEmpty();
        var list = await owner.PostJson("/api/lists/inv.items/query", new { search = "RICE", includeCustomFields = true }).OkJson();
        Assert.Equal(365m, list.GetProperty("items")[0].GetProperty("cf.shelfLife").GetDecimal());

        // An item with movements is only blocked; an unused one goes to the recycle bin.
        await owner.DeleteAsync($"/api/inventory/items/{riceId}").ExpectError(409, InventoryErrorCodes.ItemInUse);
        var spare = Inv.Id(await owner.PostJson("/api/inventory/items", new { nameAr = "احتياطي", baseUnitId = inv.Units["PCS"] }).OkJson());
        Assert.Equal(204, (int)(await owner.DeleteAsync($"/api/inventory/items/{spare}")).StatusCode);
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == spare);
        await owner.PutJson($"/api/inventory/items/{riceId}", new { code = "RICE", nameAr = "أرز مصري", baseUnitId = inv.Units["PCS"] }).ExpectError(409, InventoryErrorCodes.ItemInUse);

        // Items from a CSV file with their units, barcode and category: a bad unit is reported, then the file imports.
        var bad = await Inv.UploadAsync(owner, "inv.items", "code,nameAr,baseUnit,purchaseUnit,purchaseFactor,barcode,categoryCode\nIMP-1,مستورد,XX,,,,FOOD\n");
        Assert.Contains((await owner.PostJson($"/api/imports/jobs/{bad}/validate").OkJson()).GetProperty("errors").EnumerateArray(),
            e => e.GetProperty("code").GetString() == InventoryErrorCodes.UnitNotFound);
        var good = await Inv.UploadAsync(owner, "inv.items", "code,nameAr,baseUnit,purchaseUnit,purchaseFactor,barcode,categoryCode\nIMP-1,مستورد,PCS,CTN,12,5550001,FOOD\nIMP-2,مستورد 2,KG,,,,\n");
        Assert.Equal(2, (await owner.PostJson($"/api/imports/jobs/{good}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var imported = await owner.GetAsync("/api/inventory/items/lookup?code=5550001").OkJson();
        Assert.Equal("IMP-1", imported.GetProperty("item").GetProperty("code").GetString());
        Assert.Contains(imported.GetProperty("item").GetProperty("units").EnumerateArray(), u => u.GetProperty("code").GetString() == "CTN" && u.GetProperty("factor").GetDecimal() == 12m);

        // P11 records the last purchase price (a newer date wins); P13's offline snapshot carries items, barcodes and scale formats.
        var vendor = await inv.Bp.PartnerAsync("مورد الأرز", "Vendor");
        await using (var scope = await inv.Bp.Gl.ScopeAsync())
        {
            var vendors = scope.ServiceProvider.GetRequiredService<IItemVendors>();
            await vendors.UpdateLastPurchasePriceAsync(new LastPurchasePriceRequest { ItemId = riceId, PartnerId = vendor, UnitPrice = 480m, CurrencyCode = "EGP", UnitId = inv.Units["BAG"], Date = new DateOnly(2026, 11, 5) });
            await vendors.UpdateLastPurchasePriceAsync(new LastPurchasePriceRequest { ItemId = riceId, PartnerId = vendor, UnitPrice = 450m, CurrencyCode = "EGP", Date = new DateOnly(2026, 11, 1) });
            Assert.Equal(480m, Assert.Single(await vendors.ForItemAsync(riceId)).LastPurchasePrice);
            var snapshot = await scope.ServiceProvider.GetRequiredService<IInventoryCatalogSnapshot>().SnapshotAsync();
            var cached = snapshot.Changed.Single(i => i.Id == riceId);
            Assert.Equal(2, cached.Barcodes.Count);
            Assert.True(cached.IsWeighed);
            Assert.Single(snapshot.ScaleFormats);
            Assert.Contains(snapshot.Units, u => u.Code == "KG" && u.IsWeight);
            Assert.DoesNotContain(snapshot.Changed, i => i.Id == shirt);
            var catalog = scope.ServiceProvider.GetRequiredService<IItemCatalog>();
            Assert.Equal(50m, await catalog.ToBaseAsync(riceId, 2, inv.Units["BAG"]));
            Assert.Equal(2m, await catalog.ConvertAsync(riceId, 50, inv.Units["KG"], inv.Units["BAG"]));
            Assert.Equal(InventoryErrorCodes.UnitNotAllowed, (await Assert.ThrowsAsync<ApiException>(() => catalog.ToBaseAsync(riceId, 1, inv.Units["CTN"]))).Code);
        }

        var image = new ByteArrayContent([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
        image.Headers.ContentType = new MediaTypeHeaderValue("image/png");
        var form = new MultipartFormDataContent { { image, "file", "rice.png" } };
        await (await owner.PutAsync($"/api/inventory/items/{riceId}/image", form)).EnsureOk();
        Assert.Equal("image/png", (await owner.GetAsync($"/api/inventory/items/{riceId}/image")).Content.Headers.ContentType?.MediaType);
        Assert.True((await owner.GetAsync($"/api/inventory/items/{riceId}").OkJson()).GetProperty("hasImage").GetBoolean());
    }

    [Fact]
    public async Task A_tax_category_used_by_an_item_cannot_be_deleted()
    {
        var inv = await Inv.SetupAsync(Factory);
        var vat = (await inv.Owner.GetAsync("/api/tax/codes?country=EG").OkJson()).EnumerateArray().Single(c => c.GetProperty("code").GetString() == "VAT14").GetProperty("id").GetGuid();
        var category = Inv.Id(await inv.Owner.PostJson("/api/tax/categories", new { code = "GOODS", nameAr = "سلع", codes = new[] { new { taxCodeId = vat } } }).OkJson());
        var item = await inv.ItemAsync("TAXED", "صنف خاضع", taxCategoryId: category);
        await inv.Owner.DeleteAsync($"/api/tax/categories/{category}").ExpectError(409, "TAX_CATEGORY_IN_USE");
        Assert.Equal(204, (int)(await inv.Owner.DeleteAsync($"/api/inventory/items/{item}")).StatusCode);
        // The item may come back from the recycle bin, so its category stays.
        await inv.Owner.DeleteAsync($"/api/tax/categories/{category}").ExpectError(409, "TAX_CATEGORY_IN_USE");
        await inv.Owner.PostJson("/api/inventory/items", new { code = "BAD-TAX", nameAr = "س", baseUnitId = inv.Units["PCS"], taxCategoryId = Guid.NewGuid() }).ExpectError(400, "VALIDATION_FAILED");
    }

    [Fact]
    public async Task Parallel_issues_of_one_item_never_both_pass_the_stock_check_or_corrupt_its_cost()
    {
        var inv = await Inv.SetupAsync(Factory);
        var a = await inv.ItemAsync("PAR-1", "صنف متزامن");
        await inv.MoveAsync("2026-11-01", "test.receipt", "GRN-P", inv.Line(a, StockDirection.In, 5, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 50m));
        var results = await Task.WhenAll(Enumerable.Range(0, 10).Select(async i =>
        {
            try
            {
                await inv.MoveAsync("2026-11-02", "test.delivery", $"P-{i}", inv.Line(a, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
                return "ok";
            }
            catch (ApiException e)
            {
                return e.Code;
            }
        }));
        Assert.Equal(5, results.Count(r => r == "ok"));
        Assert.Equal(5, results.Count(r => r == InventoryErrorCodes.NegativeStock));
        Assert.Equal(0m, await inv.OnHandAsync(a));
        await inv.AssertBalancesAsync(Later, (Cogs, 50m));
        await inv.AssertReconciledAsync(Later, 0m);
        Assert.Empty((await inv.Owner.GetAsync("/api/inventory/maintenance/check").OkJson()).EnumerateArray());
    }

    [Fact]
    public async Task Warehouses_follow_the_users_branches()
    {
        var inv = await Inv.SetupAsync(Factory);
        var owner = inv.Owner;
        var alex = Inv.Id(await owner.PostJson("/api/branches", new { companyId = inv.CompanyId, code = "ALX", nameAr = "الإسكندرية", nameEn = "Alexandria" }).OkJson());
        var w2 = await owner.PostJson("/api/inventory/warehouses", new { nameAr = "مخزن الإسكندرية", branchId = alex, usesBins = true }).OkJson();
        var w2Id = Inv.Id(w2);
        Assert.Contains(w2.GetProperty("locations").EnumerateArray(), l => l.GetProperty("kind").GetString() == "InTransit");
        var bin = Inv.Id(await owner.PostJson($"/api/inventory/warehouses/{w2Id}/locations", new { code = "A-01-1", nameAr = "خانة", aisle = "A", rack = "01", bin = "1" }).OkJson());
        var a = await inv.ItemAsync("BR-1", "صنف الفروع");
        var alexDoc = await inv.PostDocumentAsync("openings", "inv.opening", new
        {
            documentDate = "2026-11-01", warehouseId = w2Id, lines = new[] { new { itemId = a, quantity = 7m, unitCost = 3m, locationId = bin } },
        });

        string[] permissions = ["inv.items.view", "inv.warehouses.view", "inv.opening.view", "inv.opening.create", "inv.stock.view", "inv.reports.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "أمين مخزن القاهرة", nameEn = "Cairo keeper", requiresTwoFactor = false, permissions }).OkJson());
        using var clerk = await inv.InviteAsync(role, new { allBranches = false, branchIds = new[] { inv.BranchId }, ownCustomersOnly = false });
        Assert.Equal([inv.WarehouseId], (await clerk.GetAsync("/api/inventory/warehouses").OkJson()).EnumerateArray().Select(w => w.GetProperty("id").GetGuid()));
        await clerk.GetAsync($"/api/inventory/warehouses/{w2Id}").ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await clerk.GetAsync($"/api/inventory/openings/{alexDoc}").ExpectError(404, "NOT_FOUND");
        await clerk.PostJson("/api/inventory/openings", new { documentDate = "2026-11-02", warehouseId = w2Id, lines = new[] { new { itemId = a, quantity = 1m } } })
            .ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        Assert.Equal(0, (await clerk.PostJson("/api/lists/inv.stock/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(0, (await clerk.PostJson("/api/lists/inv.openings/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Empty((await clerk.GetAsync($"/api/inventory/items/{a}/stock").OkJson()).EnumerateArray());
        Assert.Equal(0m, (await clerk.GetAsync($"/api/inventory/items/{a}").OkJson()).GetProperty("onHand").GetDecimal());
        Assert.Empty((await clerk.GetAsync($"/api/inventory/reports/stock?companyId={inv.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());
        Assert.Equal(7m, await inv.OnHandAsync(a));
        var stock = Assert.Single((await owner.GetAsync($"/api/inventory/items/{a}/stock").OkJson()).EnumerateArray());
        Assert.Equal(bin, stock.GetProperty("locationId").GetGuid());
        await owner.DeleteAsync($"/api/inventory/locations/{bin}").ExpectError(409, InventoryErrorCodes.LocationInUse);
        await owner.DeleteAsync($"/api/inventory/warehouses/{w2Id}").ExpectError(409, InventoryErrorCodes.WarehouseInUse);

        // Damaged goods moved to the warehouse's Damaged location: no value change and no entry, and they are no longer available.
        await inv.SettingsAsync(allowNegative: false, scrapApproval: false);
        var moved = await inv.PostDocumentAsync("scraps", "inv.scrap", new
        {
            documentDate = "2026-11-04", warehouseId = w2Id, scrapMode = "MoveToDamaged", reason = "تلف أثناء التخزين", lines = new[] { new { itemId = a, quantity = 2m, locationId = bin } },
        });
        var w2Stock = (await owner.GetAsync($"/api/inventory/items/{a}/stock?warehouseId={w2Id}").OkJson()).EnumerateArray().ToList();
        Assert.Equal(5m, w2Stock.Single(x => x.GetProperty("locationId").GetGuid() == bin).GetProperty("quantity").GetDecimal());
        Assert.Equal(2m, w2Stock.Single(x => x.GetProperty("locationKind").GetString() == "Damaged").GetProperty("quantity").GetDecimal());
        Assert.Empty((await owner.GetAsync($"/api/inventory/scraps/{moved}").OkJson()).GetProperty("ledgerEntries").EnumerateArray());
        await using (var scope = await inv.Bp.Gl.ScopeAsync())
        {
            Assert.Equal(5m, await scope.ServiceProvider.GetRequiredService<IStockQueries>().AvailableAsync(a, w2Id));
        }

        var print = await owner.GetAsync($"/api/print/inv.scrap/{moved}");
        await print.EnsureOk();
        Assert.Equal("application/pdf", print.Content.Headers.ContentType?.MediaType);

        // An item group with its own inventory account (the posting setup by item group, P5): its stock posts there and reconciles there.
        var raw = Inv.Id(await owner.PostJson("/api/inventory/groups", new { code = "RAW", nameAr = "خامات" }).OkJson());
        Assert.Contains((await owner.GetAsync("/api/accounting/posting-setup/groups").OkJson()).GetProperty("itemGroups").EnumerateArray(), g => g.GetProperty("id").GetGuid() == raw);
        var rawAccount = Inv.Id(await owner.PostJson("/api/accounting/accounts", new
        {
            companyId = inv.CompanyId, code = "120402", nameAr = "مخزون الخامات", nameEn = "Raw materials", parentId = inv.Bp.Account("1204"), type = "Asset",
        }).OkJson());
        await owner.PutJson("/api/accounting/posting-setup", new { companyId = inv.CompanyId, purpose = "inventory", accountId = rawAccount, itemGroupId = raw }).OkJsonOrEmpty();
        var steel = await inv.ItemAsync("RAW-1", "حديد", groupId: raw);
        await inv.PostDocumentAsync("openings", "inv.opening", new { documentDate = "2026-11-03", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = steel, quantity = 10m, unitCost = 40m } } });
        Assert.Equal(400m, await inv.Bp.Gl.BalanceAsync(rawAccount, Later));
        var valuation = await inv.AssertReconciledAsync(Later, 421m);
        Assert.Contains(valuation.GetProperty("reconciliation").GetProperty("accounts").EnumerateArray(),
            x => x.GetProperty("accountId").GetGuid() == rawAccount && x.GetProperty("valuation").GetDecimal() == 400m);
    }

    [Fact]
    public async Task A_100_line_stock_document_posts_within_the_budget()
    {
        var inv = await Inv.SetupAsync(Factory);
        var items = new List<Guid>();
        for (var i = 0; i < 100; i++)
        {
            items.Add(await inv.ItemAsync($"BULK-{i:000}", $"صنف {i}"));
        }

        var warm = await inv.ItemAsync("WARM", "تسخين");
        await inv.PostDocumentAsync("openings", "inv.opening", new { documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = warm, quantity = 1m, unitCost = 1m } } });
        var opening = Inv.Id(await inv.Owner.PostJson("/api/inventory/openings", new
        {
            documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = items.Select((id, i) => new { itemId = id, quantity = 10m + i, unitCost = 1.5m }).ToArray(),
        }).OkJson());
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await inv.Owner.PostJson($"/api/documents/inv.opening/{opening}/post").OkJson();
        var openingTime = watch.Elapsed;

        var issue = Inv.Id(await inv.Owner.PostJson("/api/inventory/internal-issues", new
        {
            documentDate = "2026-11-02", warehouseId = inv.WarehouseId, costCenterId = await inv.Bp.Gl.CostCenterAsync("OPS"),
            lines = items.Select(id => new { itemId = id, quantity = 3m }).ToArray(),
        }).OkJson());
        watch.Restart();
        await inv.Owner.PostJson($"/api/documents/inv.internalIssue/{issue}/post").OkJson();
        var issueTime = watch.Elapsed;
        Assert.True(openingTime < TimeSpan.FromSeconds(3), $"Posting 100 receipt lines took {openingTime.TotalMilliseconds:0} ms.");
        Assert.True(issueTime < TimeSpan.FromSeconds(3), $"Posting 100 issue lines took {issueTime.TotalMilliseconds:0} ms.");
        await inv.AssertReconciledAsync(Later, 8_925m - 450m + 1m);
    }

    [Fact]
    public async Task The_batch_expiry_alert_runs_daily_and_tells_each_batch_once_per_threshold()
    {
        var inv = await Inv.SetupAsync(Factory);
        var milk = await inv.ItemAsync("MILK", "لبن", tracking: "Batch", hasExpiry: true, expiryAlertDays: 30);
        await inv.MoveAsync("2026-11-01", "test.receipt", "GRN-M",
            inv.Line(milk, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m) with { BatchNumber = "M-1", ExpiryDate = new DateOnly(2026, 11, 20) },
            inv.Line(milk, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m) with { BatchNumber = "M-2", ExpiryDate = new DateOnly(2026, 12, 10) },
            inv.Line(milk, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m) with { BatchNumber = "M-3", ExpiryDate = new DateOnly(2027, 6, 1) });

        await using var jobs = Factory.Services.CreateAsyncScope();
        var job = jobs.ServiceProvider.GetRequiredService<ExpiryAlertJob>();
        var tenant = inv.Bp.Tenant.TenantId;
        Assert.Equal(2, await job.RunForTenantAsync(tenant, new DateOnly(2026, 11, 15), CancellationToken.None)); // M-1 and M-2 within 30 days
        Assert.Equal(0, await job.RunForTenantAsync(tenant, new DateOnly(2026, 11, 16), CancellationToken.None));
        Assert.Equal(1, await job.RunForTenantAsync(tenant, new DateOnly(2026, 11, 21), CancellationToken.None)); // M-1 expired
        Assert.Equal(0, await job.RunForTenantAsync(tenant, new DateOnly(2026, 11, 22), CancellationToken.None));

        var notifications = (await inv.Owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray()
            .Where(n => n.GetProperty("alertKey").GetString() == "inv.batchExpiry").ToList();
        Assert.Equal(2, notifications.Count);
        Assert.Contains(notifications, n => n.GetProperty("params").GetProperty("level").GetString() == "expired" && n.GetProperty("params").GetProperty("batches").GetString()!.Contains("M-1"));
        var report = await inv.Owner.GetAsync($"/api/inventory/reports/expiring?companyId={inv.CompanyId}&asOf=2026-11-21").OkJson();
        Assert.Equal(["M-1", "M-2"], report.GetProperty("rows").EnumerateArray().Select(r => r.GetProperty("batchNumber").GetString()));
        Assert.True(report.GetProperty("rows")[0].GetProperty("isExpired").GetBoolean());
    }

    [Fact]
    public async Task Turning_inventory_off_hides_its_api_but_the_stock_ledger_and_the_catalogue_keep_working()
    {
        var inv = await Inv.SetupAsync(Factory);
        var a = await inv.ItemAsync("OFF-1", "صنف");
        using var admin = await PlatformAdminAsync();
        var planKey = $"no-inv-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "بدون مخازن", nameEn = "No inventory", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100,
            trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules = new[] { "accounting", "partners", "tax" },
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{inv.Bp.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() }).OkJsonOrEmpty();

        await inv.Owner.GetAsync("/api/inventory/items").ExpectError(403, "MODULE_DISABLED");
        await inv.Owner.GetAsync("/api/inventory/warehouses").ExpectError(403, "MODULE_DISABLED");
        await inv.Owner.PostJson("/api/inventory/openings", new { documentDate = "2026-11-01", warehouseId = inv.WarehouseId, lines = Array.Empty<object>() }).ExpectError(403, "MODULE_DISABLED");
        await inv.Owner.GetAsync($"/api/inventory/reports/stock?companyId={inv.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await inv.Owner.PostJson("/api/lists/inv.items/query", new { }).ExpectError(403, "MODULE_DISABLED");
        Assert.DoesNotContain((await inv.Owner.GetAsync("/api/imports").OkJson()).EnumerateArray(), d => d.GetProperty("key").GetString() == "inv.openingStock");

        // P12 and P13 post stock inside their own documents whatever the plan.
        var moved = await inv.MoveAsync("2026-11-02", "test.receipt", "GRN-OFF", inv.Line(a, StockDirection.In, 3, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 30m));
        Assert.Single(moved.Result.Entries);
        await using (var scope = await inv.Bp.Gl.ScopeAsync())
        {
            Assert.Equal("OFF-1", (await scope.ServiceProvider.GetRequiredService<IItemCatalog>().FindAsync(a))!.Code);
            Assert.Equal(3m, await scope.ServiceProvider.GetRequiredService<IStockQueries>().AvailableAsync(a, inv.WarehouseId));
            Assert.Equal(10m, (await scope.ServiceProvider.GetRequiredService<IStockQueries>().CostAsync(inv.CompanyId, a)).UnitCost);
        }

        await inv.AssertBalancesAsync(Later, (Inventory, 30m), (Grni, -30m));
        await using var jobs = Factory.Services.CreateAsyncScope();
        Assert.Equal(0, await jobs.ServiceProvider.GetRequiredService<ExpiryAlertJob>().RunForTenantAsync(inv.Bp.Tenant.TenantId, new DateOnly(2026, 12, 31), CancellationToken.None));
    }

    [Fact]
    public async Task Every_inventory_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Inv.SetupAsync(Factory);
        var b = await Inv.SetupAsync(Factory);
        var ownerB = b.Owner;
        var item = await a.ItemAsync("ISO-1", "صنف أ معزول", tracking: "Batch");
        var serialItem = await a.ItemAsync("ISO-S", "جهاز أ", tracking: "Serial");
        var category = Inv.Id(await a.Owner.PostJson("/api/inventory/categories", new { code = "ISO", nameAr = "معزول" }).OkJson());
        var group = Inv.Id(await a.Owner.PostJson("/api/inventory/groups", new { code = "ISO", nameAr = "معزول" }).OkJson());
        var brand = Inv.Id(await a.Owner.PostJson("/api/inventory/brands", new { code = "ISO", nameAr = "معزول" }).OkJson());
        var unit = Inv.Id(await a.Owner.PostJson("/api/inventory/units", new { code = "ISOU", nameAr = "وحدة" }).OkJson());
        var format = (await a.Owner.GetAsync("/api/inventory/scale-formats").OkJson())[0].GetProperty("id").GetGuid();
        var location = Inv.Id(await a.Owner.PostJson($"/api/inventory/warehouses/{a.WarehouseId}/locations", new { code = "ISO-BIN", nameAr = "خانة" }).OkJson());
        var doc = await a.PostDocumentAsync("openings", "inv.opening", new
        {
            documentDate = "2026-11-01", warehouseId = a.WarehouseId,
            lines = new object[] { new { itemId = item, quantity = 5m, unitCost = 2m, batchNumber = "ISO-LOT" }, new { itemId = serialItem, quantity = 1m, unitCost = 9m, serialNumbers = new[] { "ISO-SN" } } },
        });
        var batch = (await a.Owner.GetAsync($"/api/inventory/items/{item}/batches").OkJson())[0].GetProperty("id").GetGuid();
        var draft = Inv.Id(await a.Owner.PostJson("/api/inventory/scraps", new { documentDate = "2026-11-02", warehouseId = a.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m, batchNumber = "ISO-LOT" } } }).OkJson());

        var itemBody = new { code = "X", nameAr = "س", baseUnitId = b.Units["PCS"] };
        await ownerB.GetAsync($"/api/inventory/items/{item}").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.PutJson($"/api/inventory/items/{item}", itemBody).ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.DeleteAsync($"/api/inventory/items/{item}").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/items/{item}/variants").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/items/{item}/vendors").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/items/{item}/stock").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/items/{item}/batches").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/items/{item}/image").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync("/api/inventory/items/lookup?code=ISO-1").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.PutJson($"/api/inventory/categories/{category}", new { code = "X", nameAr = "س" }).ExpectError(404, InventoryErrorCodes.CategoryNotFound);
        await ownerB.DeleteAsync($"/api/inventory/groups/{group}").ExpectError(404, InventoryErrorCodes.GroupNotFound);
        await ownerB.DeleteAsync($"/api/inventory/brands/{brand}").ExpectError(404, InventoryErrorCodes.BrandNotFound);
        await ownerB.DeleteAsync($"/api/inventory/units/{unit}").ExpectError(404, InventoryErrorCodes.UnitNotFound);
        await ownerB.DeleteAsync($"/api/inventory/scale-formats/{format}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/warehouses/{a.WarehouseId}").ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await ownerB.PutJson($"/api/inventory/warehouses/{a.WarehouseId}", new { nameAr = "س", branchId = b.BranchId }).ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await ownerB.DeleteAsync($"/api/inventory/warehouses/{a.WarehouseId}").ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await ownerB.PostJson($"/api/inventory/warehouses/{a.WarehouseId}/locations", new { code = "X", nameAr = "س" }).ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await ownerB.DeleteAsync($"/api/inventory/locations/{location}").ExpectError(404, InventoryErrorCodes.LocationNotFound);
        await ownerB.GetAsync($"/api/inventory/openings/{doc}").ExpectError(404, "NOT_FOUND");
        await ownerB.PutJson($"/api/inventory/scraps/{draft}", new { documentDate = "2026-11-02", warehouseId = b.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m } } })
            .ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/documents/inv.opening/{doc}/cancel", new { reason = "x" }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/documents/inv.scrap/{draft}/submit").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/print/inv.opening/{doc}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/timeline/inv.opening/{doc}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/batches/{batch}").ExpectError(404, InventoryErrorCodes.BatchNotFound);
        await ownerB.PutJson($"/api/inventory/batches/{batch}", new { expiryDate = "2027-01-01" }).ExpectError(404, InventoryErrorCodes.BatchNotFound);
        await ownerB.PostJson("/api/inventory/openings", new { documentDate = "2026-11-02", warehouseId = a.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m } } })
            .ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        await ownerB.GetAsync($"/api/inventory/reports/stock?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/reports/valuation?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/reports/item-card?itemId={item}&companyId={b.CompanyId}").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/settings?companyId={a.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        Assert.Empty((await ownerB.GetAsync($"/api/inventory/serials?number=ISO-SN").OkJson()).EnumerateArray());
        Assert.Empty((await ownerB.GetAsync($"/api/inventory/entries?sourceType=inv.opening&sourceId={doc}").OkJson()).EnumerateArray());
        Assert.Empty((await ownerB.GetAsync($"/api/custom-fields/values/inv.item/{item}").OkJson()).EnumerateObject());

        foreach (var list in new[] { "inv.stock", "inv.movements", "inv.batches", "inv.serials", "inv.openings", "inv.scraps", "inv.internalIssues" })
        {
            Assert.Equal(0, (await ownerB.PostJson($"/api/lists/{list}/query", new { }).OkJson()).GetProperty("total").GetInt32());
        }

        Assert.Equal(1, (await ownerB.PostJson("/api/lists/inv.warehouses/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(0, (await ownerB.PostJson("/api/lists/inv.items/query", new { }).OkJson()).GetProperty("total").GetInt32());
        foreach (var q in new[] { "ISO-1", "ISO-LOT", "ISO-SN" })
        {
            Assert.DoesNotContain((await ownerB.GetAsync($"/api/search?q={q}").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString()!.StartsWith("inv.", StringComparison.Ordinal));
        }

        Assert.DoesNotContain((await ownerB.GetAsync("/api/inventory/categories").OkJson()).EnumerateArray(), c => c.GetProperty("id").GetGuid() == category);
        Assert.Empty((await ownerB.GetAsync($"/api/inventory/reports/stock?companyId={b.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());

        // A's data is untouched.
        Assert.Equal(5m, await a.OnHandAsync(item));
        await a.AssertReconciledAsync(Later, 19m);
    }

    private async Task<HttpClient> PlatformAdminAsync()
    {
        var email = $"admin-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = Factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>().SeedAsync(email, "Platform Admin", reset: false);
        return await Factory.LoginAsync(email, password);
    }
}

/// <summary>A signed-up tenant with its chart, its seeded main warehouse and units, and the P6 helpers.</summary>
internal sealed record Inv(Bp Bp, Guid WarehouseId, string WarehouseCode, IReadOnlyDictionary<string, Guid> Units)
{
    public HttpClient Owner => Bp.Owner;
    public Guid CompanyId => Bp.CompanyId;
    public Guid BranchId => Bp.BranchId;

    public static async Task<Inv> SetupAsync(ApiFactory factory, string country = "EG")
    {
        var bp = await Bp.SetupAsync(factory, country);
        var warehouse = Assert.Single((await bp.Owner.GetAsync("/api/inventory/warehouses").OkJson()).EnumerateArray());
        var units = (await bp.Owner.GetAsync("/api/inventory/units").OkJson()).EnumerateArray().ToDictionary(u => u.GetProperty("code").GetString()!, u => u.GetProperty("id").GetGuid());
        return new Inv(bp, warehouse.GetProperty("id").GetGuid(), warehouse.GetProperty("code").GetString()!, units);
    }

    public static Guid Id(JsonElement e) => e.GetProperty("id").GetGuid();

    public async Task<Guid> ItemAsync(string code, string name, string unit = "PCS", string tracking = "None", bool hasExpiry = false, Guid? groupId = null,
        int? expiryAlertDays = null, Guid? taxCategoryId = null) =>
        Id(await Owner.PostJson("/api/inventory/items", new
        {
            code, nameAr = name, nameEn = name, baseUnitId = Units[unit], tracking, hasExpiry, groupId, expiryAlertDays, taxCategoryId,
        }).OkJson());

    /// <summary>Creates and posts a manual document; returns its id.</summary>
    public async Task<Guid> PostDocumentAsync(string path, string type, object body)
    {
        var id = Id(await Owner.PostJson($"/api/inventory/{path}", body).OkJson());
        await Owner.PostJson($"/api/documents/{type}/{id}/post").OkJson();
        return id;
    }

    public StockLineRequest Line(Guid item, StockDirection direction, decimal quantity, StockMovementKind kind, string? counterPurpose, decimal? totalCost = null) => new()
    {
        ItemId = item, WarehouseId = WarehouseId, Direction = direction, Quantity = quantity, Kind = kind, CounterPurpose = counterPurpose, TotalCost = totalCost,
    };

    public sealed record Moved(Guid SourceId, PreparedStockPosting Prepared, StockPostingResult Result);

    /// <summary>A stock posting the way P11 and P12 will make it: prepare, post the journal with the prepared lines, record, in one transaction.</summary>
    public async Task<Moved> MoveAsync(string date, string sourceType, string? number, params StockLineRequest[] lines)
    {
        await using var scope = await Bp.Gl.ScopeAsync();
        var services = scope.ServiceProvider;
        var sourceId = Guid.NewGuid();
        var day = DateOnly.Parse(date);
        return await services.GetRequiredService<TenantDatabase>().InTransactionAsync(async () =>
        {
            var ledger = services.GetRequiredService<IStockLedger>();
            var prepared = await ledger.PrepareAsync(new StockPostingRequest
            {
                CompanyId = CompanyId, BranchId = BranchId, Date = day, SourceType = sourceType, SourceId = sourceId, SourceNumber = number, Lines = lines,
            });
            if (prepared.JournalLines.Count > 0)
            {
                await services.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
                {
                    CompanyId = CompanyId, Date = day, SourceType = sourceType, SourceId = sourceId, SourceNumber = number, CurrencyCode = "EGP", ExchangeRate = 1m,
                    Lines = prepared.JournalLines,
                });
            }

            return new Moved(sourceId, prepared, await ledger.RecordAsync(prepared));
        });
    }

    public async Task<Moved> LateCostAsync(string date, string sourceType, string number, params CostAdjustmentLine[] lines)
    {
        await using var scope = await Bp.Gl.ScopeAsync();
        var services = scope.ServiceProvider;
        var sourceId = Guid.NewGuid();
        var day = DateOnly.Parse(date);
        return await services.GetRequiredService<TenantDatabase>().InTransactionAsync(async () =>
        {
            var ledger = services.GetRequiredService<IStockLedger>();
            var prepared = await ledger.PrepareCostAdjustmentAsync(new CostAdjustmentRequest
            {
                CompanyId = CompanyId, BranchId = BranchId, Date = day, SourceType = sourceType, SourceId = sourceId, SourceNumber = number, Lines = lines,
            });
            await services.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
            {
                CompanyId = CompanyId, Date = day, SourceType = sourceType, SourceId = sourceId, SourceNumber = number, CurrencyCode = "EGP", ExchangeRate = 1m,
                Lines = prepared.JournalLines,
            });
            return new Moved(sourceId, prepared, await ledger.RecordAsync(prepared));
        });
    }

    public Task SettingsAsync(bool allowNegative, bool scrapApproval = true) =>
        Owner.PutJson($"/api/inventory/settings?companyId={CompanyId}", new { costingMethod = "Average", allowNegativeStock = allowNegative, expiryAlertDays = 30, scrapRequiresApproval = scrapApproval })
            .OkJsonOrEmpty();

    public async Task<decimal> OnHandAsync(Guid item) =>
        (await Owner.GetAsync($"/api/inventory/items/{item}/stock").OkJson()).EnumerateArray().Sum(b => b.GetProperty("quantity").GetDecimal());

    public async Task AssertBalancesAsync(string asOf, params (string Code, decimal Expected)[] balances)
    {
        foreach (var (code, expected) in balances)
        {
            var actual = await Bp.Gl.BalanceAsync(code, asOf);
            Assert.True(expected == actual, $"{code} at {asOf}: expected {expected}, got {actual}");
        }
    }

    /// <summary>The P9 exit criterion: the valuation equals every inventory account's ledger balance at the date.</summary>
    public async Task<JsonElement> AssertReconciledAsync(string asOf, decimal? total)
    {
        var report = await Owner.GetAsync($"/api/inventory/reports/valuation?companyId={CompanyId}&asOf={asOf}").OkJson();
        var reconciliation = report.GetProperty("reconciliation");
        Assert.True(reconciliation.GetProperty("isReconciled").GetBoolean(), $"Not reconciled at {asOf}: {reconciliation}");
        if (total is { } expected)
        {
            Assert.Equal(expected, report.GetProperty("totalValue").GetDecimal());
            Assert.Equal(expected, reconciliation.GetProperty("ledger").GetDecimal());
        }

        return report;
    }

    public async Task<HttpClient> InviteAsync(string systemRole)
    {
        var roles = await Owner.GetAsync("/api/roles").OkJson();
        var role = roles.EnumerateArray().Single(r => r.TryGetProperty("key", out var k) && k.GetString() == systemRole).GetProperty("id").GetGuid();
        return await InviteAsync(role, new { allBranches = true });
    }

    public async Task<HttpClient> InviteAsync(Guid roleId, object scope)
    {
        var email = $"inv-{Guid.NewGuid():N}@example.com";
        var body = JsonSerializer.SerializeToNode(scope, TestApi.JsonOptions)!.AsObject();
        body["email"] = email;
        body["roleIds"] = JsonSerializer.SerializeToNode(new[] { roleId });
        await Owner.PostJson("/api/users/invitations", body).OkJson();
        using var anonymous = Bp.Gl.Factory.CreateClient();
        await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Bp.Gl.Factory.Emails.Last(email), "/invite/")}/accept", new { password = "Member12345", displayName = "Keeper" })
            .OkJsonOrEmpty();
        return await Bp.Gl.Factory.LoginAsync(email, "Member12345", Bp.Tenant.Slug);
    }

    public static async Task<Guid> UploadAsync(HttpClient client, string key, string csv, params (string Key, string Value)[] parameters)
    {
        var form = new MultipartFormDataContent();
        var file = new ByteArrayContent(Encoding.UTF8.GetBytes(csv));
        file.Headers.ContentType = new MediaTypeHeaderValue("text/csv");
        form.Add(file, "file", "data.csv");
        foreach (var (k, v) in parameters)
        {
            form.Add(new StringContent(v), k);
        }

        return (await client.PostAsync($"/api/imports/{key}/upload", form).OkJson()).GetProperty("id").GetGuid();
    }
}
