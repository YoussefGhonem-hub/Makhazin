using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// What the inventory screens read beyond the P9 and P10 endpoints: the availability, commitments and cost-adjustment lists, names in both
/// languages, negative balances, the other end of a transfer, and the transit-shortage setting.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class InventoryScreensTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    [Fact]
    public async Task Availability_and_commitments_list_the_same_figures_as_the_contract_per_item_and_warehouse()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var item = await ops.Inv.ItemAsync("AV-1", "صنف متاح");
        var expectedOnly = await ops.Inv.ItemAsync("AV-2", "صنف متوقع");
        var bin = await ops.BinAsync(ops.WarehouseId, "A-01");
        var locations = await ops.LocationsAsync(ops.WarehouseId);
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 8m, unitCost = 2m }, new { itemId = item, quantity = 4m, unitCost = 2m, locationId = bin },
            new { itemId = item, quantity = 3m, unitCost = 2m, locationId = locations["Damaged"] });
        var order = Guid.NewGuid();
        await ops.ScopeAsync(async sp =>
        {
            var commitments = sp.GetRequiredService<IStockCommitments>();
            await commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = "1", SourceNumber = "SO-1", Quantity = 5, Date = new DateOnly(2026, 11, 20),
            });
            await commitments.ExpectAsync(new CommitmentRequest { ItemId = expectedOnly, WarehouseId = ops.WarehouseId, SourceType = "test.po", SourceId = Guid.NewGuid(), SourceLineKey = "1", Quantity = 6 });
            return 0;
        });

        var rows = Items(await owner.PostJson("/api/lists/inv.availability/query", new { }).OkJson());
        var row = rows.Single(r => r.GetProperty("itemId").GetGuid() == item);
        Assert.Equal((12m, 5m, 0m, 7m, 3m), Figures(row));
        Assert.Equal((0m, 0m, 6m, 6m, 0m), Figures(rows.Single(r => r.GetProperty("itemId").GetGuid() == expectedOnly)));
        Assert.Equal(rows.Count, rows.Select(r => r.GetProperty("id").GetGuid()).Distinct().Count());
        Assert.False(string.IsNullOrEmpty(row.GetProperty("itemNameEn").GetString()));
        var contract = await owner.GetAsync($"/api/inventory/availability?itemId={item}&warehouseId={ops.WarehouseId}").OkJson();
        Assert.Equal(row.GetProperty("available").GetDecimal(), contract.GetProperty("available").GetDecimal());
        var short7 = Items(await owner.PostJson("/api/lists/inv.availability/query", new { filters = new[] { new { field = "available", op = "lt", value = 7 } } }).OkJson());
        Assert.Equal(expectedOnly, Assert.Single(short7).GetProperty("itemId").GetGuid());

        var open = Items(await owner.PostJson("/api/lists/inv.commitments/query", new { filters = new object[] { new { field = "itemId", op = "eq", value = item } } }).OkJson());
        var reservation = Assert.Single(open);
        Assert.Equal(("Reservation", "Open", "SO-1", 5m), (reservation.GetProperty("kind").GetString(), reservation.GetProperty("status").GetString(),
            reservation.GetProperty("sourceNumber").GetString(), reservation.GetProperty("quantity").GetDecimal()));

        // Data scope: a user of another branch sees neither; without inv.stock.view both are refused.
        var alex = await ops.BranchAsync("ALX");
        string[] stock = ["inv.stock.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "مخزون الإسكندرية", nameEn = "Alexandria stock", requiresTwoFactor = false, permissions = stock }).OkJson());
        using var clerk = await ops.Inv.InviteAsync(role, new { allBranches = false, branchIds = new[] { alex }, ownCustomersOnly = false });
        Assert.Empty(Items(await clerk.PostJson("/api/lists/inv.availability/query", new { }).OkJson()));
        Assert.Empty(Items(await clerk.PostJson("/api/lists/inv.commitments/query", new { }).OkJson()));
        string[] itemsOnly = ["inv.items.view"];
        var viewer = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "الأصناف فقط", nameEn = "Items only", requiresTwoFactor = false, permissions = itemsOnly }).OkJson());
        using var noStock = await ops.Inv.InviteAsync(viewer, new { allBranches = true, branchIds = Array.Empty<Guid>(), ownCustomersOnly = false });
        await noStock.PostJson("/api/lists/inv.availability/query", new { }).ExpectError(403, "PERMISSION_DENIED");
        await noStock.PostJson("/api/lists/inv.commitments/query", new { }).ExpectError(403, "PERMISSION_DENIED");

        static (decimal, decimal, decimal, decimal, decimal) Figures(JsonElement r) => (r.GetProperty("onHand").GetDecimal(), r.GetProperty("reserved").GetDecimal(),
            r.GetProperty("incoming").GetDecimal(), r.GetProperty("available").GetDecimal(), r.GetProperty("otherLocations").GetDecimal());
    }

    [Fact]
    public async Task Cost_adjustments_and_negative_stock_are_listed_and_costs_need_the_cost_permission()
    {
        var inv = await Inv.SetupAsync(Factory);
        var item = await inv.ItemAsync("CA-1", "صنف التكلفة");
        var receipt = await inv.MoveAsync("2026-10-05", "test.receipt", "GRN-CA",
            inv.Line(item, StockDirection.In, 10, StockMovementKind.Purchase, PostingPurposes.GoodsReceivedNotInvoiced, totalCost: 100m) with { Key = "L1" });
        await inv.MoveAsync("2026-10-06", "test.delivery", "DLV-CA", inv.Line(item, StockDirection.Out, 4, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        await inv.LateCostAsync("2026-10-07", "test.bill", "BILL-CA", new CostAdjustmentLine
        {
            ReceiptSourceType = "test.receipt", ReceiptSourceId = receipt.SourceId, ReceiptLineKey = "L1", Amount = 20m, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced,
        });
        var rows = Items(await inv.Owner.PostJson("/api/lists/inv.costAdjustments/query", new { filters = new object[] { new { field = "itemId", op = "eq", value = item } } }).OkJson());
        Assert.Equal([("Adjustment", -8m), ("LateCost", 20m)],
            rows.Select(r => (r.GetProperty("type").GetString()!, r.GetProperty("costAmount").GetDecimal())).Order().ToArray());
        Assert.Contains(rows, r => r.GetProperty("movementSourceNumber").GetString() == "DLV-CA" && r.GetProperty("sourceNumber").GetString() == "BILL-CA");

        // A storekeeper reads the reports but never a cost: the list is refused, not shown with blanks.
        using var keeper = await inv.InviteAsync(SystemRoles.Storekeeper);
        await keeper.PostJson("/api/lists/inv.costAdjustments/query", new { }).ExpectError(403, "PERMISSION_DENIED");

        // Nor through a posted document's journal entry, whose total is its cost.
        var opening = await inv.PostDocumentAsync("openings", "inv.opening", new { documentDate = "2026-10-09", warehouseId = inv.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m, unitCost = 4m } } });
        Assert.NotEmpty((await inv.Owner.GetAsync($"/api/inventory/openings/{opening}").OkJson()).GetProperty("ledgerEntries").EnumerateArray());
        Assert.Empty((await keeper.GetAsync($"/api/inventory/openings/{opening}").OkJson()).GetProperty("ledgerEntries").EnumerateArray());

        await inv.SettingsAsync(allowNegative: true);
        await inv.MoveAsync("2026-10-08", "test.delivery", "DLV-NEG", inv.Line(item, StockDirection.Out, 9, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        var negative = Items(await inv.Owner.PostJson("/api/lists/inv.stock/query", new { filters = new object[] { new { field = "isNegative", op = "eq", value = true } } }).OkJson());
        var below = Assert.Single(negative);
        // 10 received, 4 delivered, 1 opened, 9 delivered: 2 below zero.
        Assert.Equal((-2m, "PCS"), (below.GetProperty("quantity").GetDecimal(), below.GetProperty("unitCode").GetString()));
        Assert.True(Assert.Single(Items(await inv.Owner.PostJson("/api/lists/inv.availability/query", new { }).OkJson())).GetProperty("isNegative").GetBoolean());
    }

    [Fact]
    public async Task A_storekeeper_of_one_branch_can_name_the_other_end_of_a_transfer_and_the_shortage_setting_is_kept()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var alex = await ops.BranchAsync("ALX");
        var other = await ops.WarehouseAsync(alex, "مخزن الإسكندرية");
        string[] permissions = ["inv.warehouses.view", "inv.transferRequests.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "طلبات", nameEn = "Requests", requiresTwoFactor = false, permissions }).OkJson());
        using var clerk = await ops.Inv.InviteAsync(role, new { allBranches = false, branchIds = new[] { alex }, ownCustomersOnly = false });
        Assert.Equal([other], (await clerk.GetAsync("/api/inventory/warehouses").OkJson()).EnumerateArray().Select(w => w.GetProperty("id").GetGuid()));
        var all = (await clerk.GetAsync("/api/inventory/transfer-warehouses").OkJson()).EnumerateArray().ToDictionary(w => w.GetProperty("id").GetGuid(), w => w.GetProperty("inScope").GetBoolean());
        Assert.True(all[other]);
        Assert.False(all[ops.WarehouseId]);
        string[] warehousesOnly = ["inv.warehouses.view"];
        var plain = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "المخازن فقط", nameEn = "Warehouses only", requiresTwoFactor = false, permissions = warehousesOnly }).OkJson());
        using var viewer = await ops.Inv.InviteAsync(plain, new { allBranches = true, branchIds = Array.Empty<Guid>(), ownCustomersOnly = false });
        await viewer.GetAsync("/api/inventory/transfer-warehouses").ExpectError(403, "PERMISSION_DENIED");

        var url = $"/api/inventory/settings?companyId={ops.Inv.CompanyId}";
        Assert.Equal("WriteOff", (await owner.GetAsync(url).OkJson()).GetProperty("transitShortage").GetString());
        var body = new { costingMethod = "Average", allowNegativeStock = false, expiryAlertDays = 30, scrapRequiresApproval = true };
        Assert.Equal("MoveToDamaged", (await owner.PutJson(url, new { body.costingMethod, body.allowNegativeStock, body.expiryAlertDays, body.scrapRequiresApproval, transitShortage = "MoveToDamaged" }).OkJson())
            .GetProperty("transitShortage").GetString());
        Assert.Equal("MoveToDamaged", (await owner.PutJson(url, body).OkJson()).GetProperty("transitShortage").GetString());
    }

    [Fact]
    public async Task Many_items_are_read_at_once_without_costs_and_a_serial_by_its_id_in_scope()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var a = await ops.Inv.ItemAsync("MN-1", "صنف أول");
        var s = await ops.Inv.ItemAsync("MN-2", "جهاز", tracking: "Serial");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = s, quantity = 1m, unitCost = 5m, serialNumbers = new[] { "SNX-1" } });
        var items = (await owner.PostJson("/api/inventory/items/by-ids", new { ids = new[] { a, s, Guid.NewGuid() } }).OkJson()).EnumerateArray().ToList();
        Assert.Equal(["MN-1", "MN-2"], items.Select(i => i.GetProperty("code").GetString()!));
        Assert.Equal("Serial", items[1].GetProperty("tracking").GetString());
        Assert.Equal("PCS", items[0].GetProperty("units")[0].GetProperty("code").GetString());
        Assert.False(items[0].TryGetProperty("costs", out _));
        await owner.PostJson("/api/inventory/items/by-ids", new { ids = Enumerable.Range(0, 1001).Select(_ => Guid.NewGuid()) }).ExpectError(400, "VALIDATION_FAILED");

        var serial = Assert.Single((await owner.GetAsync($"/api/inventory/items/{s}/serials").OkJson()).EnumerateArray()).GetProperty("id").GetGuid();
        Assert.Equal("SNX-1", (await owner.GetAsync($"/api/inventory/serials/{serial}").OkJson()).GetProperty("number").GetString());
        var alex = await ops.BranchAsync("ALX");
        string[] permissions = ["inv.stock.view", "inv.items.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "مخزون", nameEn = "Stock", requiresTwoFactor = false, permissions }).OkJson());
        using var clerk = await ops.Inv.InviteAsync(role, new { allBranches = false, branchIds = new[] { alex }, ownCustomersOnly = false });
        await clerk.GetAsync($"/api/inventory/serials/{serial}").ExpectError(404, InventoryErrorCodes.SerialNotInStock);
    }

    [Fact]
    public async Task Units_categories_groups_and_brands_are_lists_with_their_item_counts()
    {
        var inv = await Inv.SetupAsync(Factory);
        var owner = inv.Owner;
        var parent = Inv.Id(await owner.PostJson("/api/inventory/categories", new { code = "FOOD", nameAr = "أغذية", nameEn = "Food" }).OkJson());
        var child = Inv.Id(await owner.PostJson("/api/inventory/categories", new { code = "RICE", nameAr = "أرز", nameEn = "Rice", parentId = parent }).OkJson());
        var brand = Inv.Id(await owner.PostJson("/api/inventory/brands", new { code = "NIL", nameAr = "النيل", nameEn = "Nile" }).OkJson());
        await owner.PostJson("/api/inventory/items", new { nameAr = "أرز", baseUnitId = inv.Units["PCS"], categoryId = child, brandId = brand }).OkJson();
        var categories = Items(await owner.PostJson("/api/lists/inv.categories/query", new { }).OkJson());
        var rice = categories.Single(c => c.GetProperty("code").GetString() == "RICE");
        Assert.Equal(("أغذية", 2, 1), (rice.GetProperty("parentName").GetString(), rice.GetProperty("level").GetInt32(), rice.GetProperty("itemCount").GetInt32()));
        Assert.Equal(1, Items(await owner.PostJson("/api/lists/inv.brands/query", new { }).OkJson()).Single().GetProperty("itemCount").GetInt32());
        Assert.Contains(Items(await owner.PostJson("/api/lists/inv.units/query", new { }).OkJson()), u => u.GetProperty("code").GetString() == "PCS" && u.GetProperty("itemCount").GetInt32() == 1);
        Assert.All(Items(await owner.PostJson("/api/lists/inv.groups/query", new { }).OkJson()), g => Assert.True(g.TryGetProperty("itemCount", out _)));
        string[] none = ["inv.items.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "أصناف", nameEn = "Items", requiresTwoFactor = false, permissions = none }).OkJson());
        using var viewer = await inv.InviteAsync(role, new { allBranches = true, branchIds = Array.Empty<Guid>(), ownCustomersOnly = false });
        await viewer.PostJson("/api/lists/inv.brands/query", new { }).ExpectError(403, "PERMISSION_DENIED");
    }

    private static List<JsonElement> Items(JsonElement result) => result.GetProperty("items").EnumerateArray().ToList();
}
