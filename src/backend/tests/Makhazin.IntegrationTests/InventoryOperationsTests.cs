using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P10: warehouse flows (the exit criteria: a 3-step receipt and a 3-step delivery driven through the contract by a test source document,
/// FEFO picking and expired batches refused), blind counts with their adjustments and GL, transfers (direct, in transit with partial receipts,
/// a shortage and the branch reclassification), transfer requests with approval, reservations under parallel requests, replenishment with its
/// alert, scanning, labels, the reports, and the P4 services, cost hiding, module gating, tenant isolation and branch scope.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class InventoryOperationsTests(ApiHostFixture host)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string Inventory = "120401";
    private const string Grni = "220103";
    private const string Cogs = "510101";
    private const string Differences = "510102";
    private const string Later = "2099-12-31";

    // ---------------------------------------------------------------------------------------------
    // Exit criteria
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_three_step_receipt_receives_inspects_and_puts_away_and_tells_the_source_the_exact_quantities()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        await ops.StepsAsync(ops.WarehouseId, receipt: 3, delivery: 1);
        var bin = await ops.BinAsync(ops.WarehouseId, "R-01");
        var plain = await ops.Inv.ItemAsync("RC-PLAIN", "صنف عادي");
        var lot = await ops.Inv.ItemAsync("RC-LOT", "دواء", tracking: "Batch", hasExpiry: true);
        var serial = await ops.Inv.ItemAsync("RC-SER", "جهاز", tracking: "Serial");
        var vendor = await ops.Inv.Bp.PartnerAsync("مورد الاستلام", "Vendor");
        var source = Guid.NewGuid();
        var flow = await ops.InboundAsync(source, "GRN-3S", vendor, null, null,
            new FlowLineRequest { SourceLineKey = "L1", ItemId = plain, Quantity = 10, UnitCost = 5, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced, LocationId = bin },
            new FlowLineRequest { SourceLineKey = "L2", ItemId = lot, Quantity = 6, UnitCost = 2, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced },
            new FlowLineRequest { SourceLineKey = "L3", ItemId = serial, Quantity = 2, UnitCost = 100, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        Assert.Equal(3, flow.Steps);
        Assert.Equal([FlowStep.Receive, FlowStep.Inspect, FlowStep.PutAway], flow.StepList);
        Assert.StartsWith("WR-", flow.Number);
        var steps = $"/api/inventory/flows/{flow.Id}/steps";

        // Steps out of the flow and more than expected are refused; the same source cannot start a second open flow in the warehouse.
        await owner.PostJson(steps, new { step = "Pick", date = "2026-11-10" }).ExpectError(409, InventoryErrorCodes.FlowStepNotAllowed);
        await owner.PostJson(steps, new { step = "Receive", date = "2026-11-10", lines = new[] { new { sourceLineKey = "L1", quantity = 11m } } })
            .ExpectError(409, InventoryErrorCodes.FlowOverQuantity);
        await owner.PostJson(steps, new { step = "Receive", date = "2026-11-10", lines = new[] { new { sourceLineKey = "L2", quantity = 1m } } })
            .ExpectError(400, InventoryErrorCodes.BatchRequired);
        await ops.InboundAsync(source, "GRN-3S", vendor, null, null, new FlowLineRequest { SourceLineKey = "X", ItemId = plain, Quantity = 1, UnitCost = 1, CounterPurpose = "grni" })
            .ExpectApiError(InventoryErrorCodes.FlowExists);

        // Receive: into Receiving, the batches and serials captured; Inventory against GRNI under the source document.
        var received = await owner.PostJson(steps, new
        {
            step = "Receive", date = "2026-11-10",
            lines = new object[]
            {
                new { sourceLineKey = "L1", quantity = 10m }, new { sourceLineKey = "L2", quantity = 4m, batchNumber = "LOT-A", expiryDate = "2027-01-31" },
                new { sourceLineKey = "L2", quantity = 2m, batchNumber = "LOT-B", expiryDate = "2027-03-01" }, new { sourceLineKey = "L3", quantity = 2m, serialNumbers = new[] { "SN-1", "SN-2" } },
            },
        }).OkJson();
        Assert.True(received.GetProperty("isExternal").GetBoolean());
        var locations = await ops.LocationsAsync(ops.WarehouseId);
        Assert.Equal(10m, await ops.QtyAsync(plain, locations["Receiving"]));
        Assert.Equal(4m, await ops.QtyAsync(lot, locations["Receiving"], "LOT-A"));
        Assert.Equal(2m, await ops.QtyAsync(lot, locations["Receiving"], "LOT-B"));
        Assert.Equal(2m, await ops.QtyAsync(serial, locations["Receiving"]));
        await ops.Inv.AssertBalancesAsync("2026-11-10", (Inventory, 262m), (Grni, -262m));
        var receive = Assert.Single(Factory.FlowListener.StepsOf(source));
        Assert.Equal(FlowStep.Receive, receive.Step);
        Assert.True(receive.IsExternal);
        Assert.Equal("test.receipt", receive.StockSourceType);
        Assert.Equal(source, receive.StockSourceId);
        Assert.Equal(18m, receive.Lines.Sum(l => l.BaseQuantity));
        Assert.Equal(262m, receive.Lines.Sum(l => l.CostAmount));
        Assert.Equal(["LOT-A", "LOT-B"], receive.Lines.Where(l => l.SourceLineKey == "L2").Select(l => l.BatchNumber));
        Assert.Equal(["SN-1", "SN-2"], receive.Lines.Single(l => l.SourceLineKey == "L3").SerialNumbers);
        var sourceEntries = await ops.ScopeAsync(sp => sp.GetRequiredService<IStockLedger>().EntriesForSourceAsync("test.receipt", source));
        Assert.Equal(5, sourceEntries.Count); // one plain, two batches, two serials
        Assert.All(sourceEntries, e => Assert.Equal(receive.StockStep, e.Step));
        Assert.Contains(sourceEntries, e => e.SourceLineKey == "L2#2"); // the second batch of a line: a late cost by line key L2 finds both

        // Inspect: 9 of the plain accepted and 1 rejected, LOT-A accepted and LOT-B rejected, SN-1 accepted and SN-2 rejected (to Damaged).
        await owner.PostJson(steps, new
        {
            step = "Inspect", date = "2026-11-11",
            lines = new object[]
            {
                new { sourceLineKey = "L1", quantity = 9m, rejectedQuantity = 1m }, new { sourceLineKey = "L2", quantity = 4m, batchNumber = "LOT-A" },
                new { sourceLineKey = "L2", quantity = 0m, rejectedQuantity = 2m, batchNumber = "LOT-B" },
                new { sourceLineKey = "L3", quantity = 1m, serialNumbers = new[] { "SN-1" }, rejectedQuantity = 1m, rejectedSerials = new[] { "SN-2" } },
            },
        }).OkJson();
        Assert.Equal(9m, await ops.QtyAsync(plain, locations["Quality"]));
        Assert.Equal(1m, await ops.QtyAsync(plain, locations["Damaged"]));
        Assert.Equal(4m, await ops.QtyAsync(lot, locations["Quality"], "LOT-A"));
        Assert.Equal(2m, await ops.QtyAsync(lot, locations["Damaged"], "LOT-B"));
        Assert.Equal(1m, await ops.QtyAsync(serial, locations["Quality"]));
        Assert.Equal(0m, await ops.QtyAsync(plain, locations["Receiving"]));
        await ops.Inv.AssertBalancesAsync("2026-11-11", (Inventory, 262m), (Grni, -262m));

        // Put away everything waiting: the plain item to its bin, the others to the default location. The flow is done.
        var putAway = await owner.PostJson(steps, new { step = "PutAway", date = "2026-11-12" }).OkJson();
        Assert.True(putAway.GetProperty("flowCompleted").GetBoolean());
        Assert.Equal("Done", putAway.GetProperty("flow").GetProperty("status").GetString());
        Assert.Equal(9m, await ops.QtyAsync(plain, bin));
        Assert.Equal(4m, await ops.QtyAsync(lot, locations["Default"], "LOT-A"));
        Assert.Equal(1m, await ops.QtyAsync(serial, locations["Default"]));
        Assert.Equal(0m, await ops.QtyAsync(plain, locations["Quality"]));
        var serialRow = Assert.Single((await owner.GetAsync($"/api/inventory/serials?itemId={serial}&number=SN-1").OkJson()).EnumerateArray());
        Assert.Equal(locations["Default"], serialRow.GetProperty("locationId").GetGuid());

        // The source heard every step and the completion with the exact quantities.
        Assert.Equal([FlowStep.Receive, FlowStep.Inspect, FlowStep.PutAway], Factory.FlowListener.StepsOf(source).Select(s => s.Step));
        var done = Factory.FlowListener.Completed[source];
        Assert.Equal((10m, 10m, 1m, 9m), Line(done, "L1"));
        Assert.Equal((6m, 6m, 2m, 4m), Line(done, "L2"));
        Assert.Equal((2m, 2m, 1m, 1m), Line(done, "L3"));
        Assert.Equal(0m, Factory.FlowListener.StepsOf(source)[1].Lines.Sum(l => l.CostAmount)); // inside the warehouse: no value

        // A source that refuses a step rolls it back: nothing moves.
        var refused = Guid.NewGuid();
        Factory.FlowListener.Refuse[refused] = true;
        var other = await ops.InboundAsync(refused, "GRN-NO", vendor, null, null,
            new FlowLineRequest { SourceLineKey = "L1", ItemId = plain, Quantity = 3, UnitCost = 5, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        await owner.PostJson($"/api/inventory/flows/{other.Id}/steps", new { step = "Receive", date = "2026-11-12" }).ExpectError(409, "TEST_SOURCE_REFUSED");
        Assert.Equal(0m, await ops.QtyAsync(plain, locations["Receiving"]));
        await ops.Inv.AssertReconciledAsync(Later, 262m);
        Assert.Empty((await owner.GetAsync("/api/inventory/maintenance/check").OkJson()).EnumerateArray());

        static (decimal, decimal, decimal, decimal) Line(WarehouseFlowCompleted c, string key)
        {
            var l = c.Lines.Single(x => x.SourceLineKey == key);
            return (l.ExpectedBaseQuantity, l.ReceivedOrShippedBaseQuantity, l.RejectedBaseQuantity, l.StoredBaseQuantity);
        }
    }

    [Fact]
    public async Task A_three_step_delivery_picks_by_fefo_across_bins_refuses_expired_batches_packs_and_ships_posting_cogs()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        await ops.StepsAsync(ops.WarehouseId, receipt: 1, delivery: 3);
        var binA = await ops.BinAsync(ops.WarehouseId, "A-01");
        var binB = await ops.BinAsync(ops.WarehouseId, "B-01");
        var med = await ops.Inv.ItemAsync("DL-MED", "دواء", tracking: "Batch", hasExpiry: true);
        var phone = await ops.Inv.ItemAsync("DL-PH", "هاتف", tracking: "Serial");
        var plain = await ops.Inv.ItemAsync("DL-PL", "صنف");
        await ops.OpeningAsync(ops.WarehouseId, "2026-10-01",
            new { itemId = med, quantity = 5m, unitCost = 1m, locationId = binA, batchNumber = "LOT-OLD", expiryDate = "2026-11-01" },
            new { itemId = med, quantity = 4m, unitCost = 2m, locationId = binA, batchNumber = "LOT-SOON", expiryDate = "2026-12-01" },
            new { itemId = med, quantity = 2m, unitCost = 2m, locationId = binB, batchNumber = "LOT-SOON", expiryDate = "2026-12-01" },
            new { itemId = med, quantity = 10m, unitCost = 3m, batchNumber = "LOT-LATE", expiryDate = "2027-03-01" },
            new { itemId = phone, quantity = 3m, unitCost = 100m, serialNumbers = new[] { "P-1", "P-2", "P-3" } },
            new { itemId = plain, quantity = 20m, unitCost = 4m });
        var customer = await ops.Inv.Bp.PartnerAsync("عميل التسليم", "Customer");

        // A sales order (P12) reserves; the delivery consumes the reservation as it ships.
        var order = Guid.NewGuid();
        await ops.ScopeAsync(async sp =>
        {
            var commitments = sp.GetRequiredService<IStockCommitments>();
            await commitments.ReserveAsync(new CommitmentRequest { ItemId = med, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = "O1", Quantity = 7 });
            await commitments.ReserveAsync(new CommitmentRequest { ItemId = plain, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = "O3", Quantity = 5 });
            return 0;
        });
        var availability = await owner.GetAsync($"/api/inventory/availability?itemId={plain}&warehouseId={ops.WarehouseId}").OkJson();
        Assert.Equal(5m, availability.GetProperty("reserved").GetDecimal());
        Assert.Equal(15m, availability.GetProperty("available").GetDecimal());

        // The issue rules on a second delivery: an expired batch is refused; a later batch than FEFO's needs the override permission.
        using var keeper = await ops.Inv.InviteAsync(SystemRoles.Storekeeper);
        var probe = await ops.OutboundAsync(Guid.NewGuid(), "DLV-PROBE", customer, null, null,
            new FlowLineRequest { SourceLineKey = "P1", ItemId = med, Quantity = 1, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        var probeSteps = $"/api/inventory/flows/{probe.Id}/steps";
        await keeper.PostJson(probeSteps, new { step = "Pick", date = "2026-11-20", lines = new[] { new { sourceLineKey = "P1", quantity = 1m, batchNumber = "LOT-OLD" } } })
            .ExpectError(409, InventoryErrorCodes.BatchExpired);
        await keeper.PostJson(probeSteps, new { step = "Pick", date = "2026-11-20", lines = new[] { new { sourceLineKey = "P1", quantity = 1m, batchNumber = "LOT-LATE" } } })
            .ExpectError(409, InventoryErrorCodes.IssueRule);
        await owner.PostJson($"/api/inventory/flows/{probe.Id}/cancel", new { reason = "تجربة", date = "2026-11-20" }).OkJson();

        var source = Guid.NewGuid();
        var flow = await ops.OutboundAsync(source, "DLV-3S", customer, null, null,
            new FlowLineRequest { SourceLineKey = "D1", ItemId = med, Quantity = 7, CounterPurpose = PostingPurposes.CostOfGoodsSold, Commitment = new CommitmentRef("test.order", order, "O1") },
            new FlowLineRequest { SourceLineKey = "D2", ItemId = phone, Quantity = 2, CounterPurpose = PostingPurposes.CostOfGoodsSold },
            new FlowLineRequest { SourceLineKey = "D3", ItemId = plain, Quantity = 5, CounterPurpose = PostingPurposes.CostOfGoodsSold, Commitment = new CommitmentRef("test.order", order, "O3") });
        Assert.Equal([FlowStep.Pick, FlowStep.Pack, FlowStep.Ship], flow.StepList);
        Assert.StartsWith("WS-", flow.Number);
        var steps = $"/api/inventory/flows/{flow.Id}/steps";
        await owner.PostJson(steps, new { step = "Ship", date = "2026-11-20" }).ExpectError(409, InventoryErrorCodes.FlowNothingToMove);

        // The pick list shows the FEFO suggestion; picking everything takes LOT-SOON from both bins (the larger first) then LOT-LATE, never LOT-OLD.
        var pickList = await owner.GetAsync($"/api/inventory/flows/{flow.Id}/pick-list?date=2026-11-20");
        await pickList.EnsureOk();
        Assert.Equal("application/pdf", pickList.Content.Headers.ContentType?.MediaType);
        var pick = await keeper.PostJson(steps, new { step = "Pick", date = "2026-11-20" }).OkJson();
        var medMoves = pick.GetProperty("lines").EnumerateArray().Where(l => l.GetProperty("sourceLineKey").GetString() == "D1").ToList();
        Assert.Equal([("LOT-SOON", binA, 4m), ("LOT-SOON", binB, 2m), ("LOT-LATE", ops.Default, 1m)],
            medMoves.Select(m => (m.GetProperty("batchNumber").GetString(), m.GetProperty("fromLocationId").GetGuid(), m.GetProperty("baseQuantity").GetDecimal())));
        Assert.False(medMoves[0].TryGetProperty("costAmount", out _)); // the storekeeper sees no cost
        Assert.Equal(["P-1", "P-2"], pick.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("sourceLineKey").GetString() == "D2")
            .GetProperty("serialNumbers").EnumerateArray().Select(s => s.GetString()));
        var locations = await ops.LocationsAsync(ops.WarehouseId);
        Assert.Equal(6m, await ops.QtyAsync(med, locations["Packing"], "LOT-SOON"));
        Assert.Equal(1m, await ops.QtyAsync(med, locations["Packing"], "LOT-LATE"));
        Assert.Equal(5m, await ops.QtyAsync(med, binA, "LOT-OLD"));
        Assert.Equal(0m, await ops.QtyAsync(med, binA, "LOT-SOON"));
        Assert.Equal(2m, await ops.QtyAsync(phone, locations["Packing"]));
        Assert.Equal(5m, await ops.QtyAsync(plain, locations["Packing"]));
        await ops.Inv.AssertBalancesAsync("2026-11-20", (Cogs, 0m));

        // Pack, then ship: COGS against Inventory at the average cost, under the delivery; the reservations are consumed.
        await keeper.PostJson(steps, new { step = "Pack", date = "2026-11-20" }).OkJson();
        Assert.Equal(7m, await ops.QtyAsync(med, locations["Output"], "LOT-SOON") + await ops.QtyAsync(med, locations["Output"], "LOT-LATE"));
        var shipped = await keeper.PostJson(steps, new { step = "Ship", date = "2026-11-21" }).OkJson();
        Assert.True(shipped.GetProperty("flowCompleted").GetBoolean());
        Assert.Equal(0m, await ops.QtyAsync(med, locations["Output"], "LOT-SOON"));
        var ship = Factory.FlowListener.StepsOf(source).Last();
        Assert.Equal(FlowStep.Ship, ship.Step);
        Assert.Equal(14m, ship.Lines.Sum(l => l.BaseQuantity));
        Assert.Equal(235.67m, ship.Lines.Sum(l => l.CostAmount)); // 7 × 47 / 21 + 2 × 100 + 5 × 4
        await ops.Inv.AssertBalancesAsync("2026-11-21", (Cogs, 235.67m));
        var completed = Factory.FlowListener.Completed[source];
        Assert.Equal([7m, 2m, 5m], completed.Lines.Select(l => l.ReceivedOrShippedBaseQuantity));
        var reservations = await ops.ScopeAsync(sp => sp.GetRequiredService<IStockCommitments>().ForSourceAsync("test.order", order));
        Assert.All(reservations, r => Assert.Equal((CommitmentStatus.Consumed, 0m), (r.Status, r.Quantity)));
        var serials = (await owner.GetAsync($"/api/inventory/serials?itemId={phone}").OkJson()).EnumerateArray().Where(s => s.GetProperty("status").GetString() == "InStock").Select(s => s.GetProperty("number").GetString()).ToList();
        Assert.Equal(["P-3"], serials);
        await ops.Inv.AssertReconciledAsync(Later, 47m - 15.67m + 300m - 200m + 80m - 20m);
        Assert.Empty((await owner.GetAsync("/api/inventory/maintenance/check").OkJson()).EnumerateArray());
    }

    [Fact]
    public async Task A_blind_count_hides_the_book_quantity_from_its_counters_and_posts_the_right_adjustments_and_gl()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var bin = await ops.BinAsync(ops.WarehouseId, "C-01");
        var a = await ops.Inv.ItemAsync("CN-A", "صنف أ");
        var b = await ops.Inv.ItemAsync("CN-LOT", "صنف بتشغيلة", tracking: "Batch", hasExpiry: true);
        var s = await ops.Inv.ItemAsync("CN-SER", "جهاز", tracking: "Serial");
        var c = await ops.Inv.ItemAsync("CN-C", "صنف ج");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01",
            new { itemId = a, quantity = 10m, unitCost = 5m },
            new { itemId = b, quantity = 8m, unitCost = 2m, batchNumber = "LOT-1", expiryDate = "2027-01-31" },
            new { itemId = b, quantity = 5m, unitCost = 2m, batchNumber = "LOT-2", expiryDate = "2027-02-28" },
            new { itemId = s, quantity = 3m, unitCost = 100m, serialNumbers = new[] { "S-1", "S-2", "S-3" } },
            new { itemId = c, quantity = 4m, unitCost = 1m, locationId = bin });

        // The supervisor plans and starts a blind full count; the counter is a storekeeper.
        var created = await owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-22", warehouseId = ops.WarehouseId, scope = "Full", isBlind = true }).OkJson();
        var id = Inv.Id(created);
        var started = await owner.PostJson($"/api/inventory/counts/{id}/start").OkJson();
        Assert.Equal("Counting", started.GetProperty("stage").GetString());
        Assert.Equal(5, started.GetProperty("lineCount").GetInt32()); // A, LOT-1, LOT-2, the serials' location, C in its bin
        using var counter = await ops.Inv.InviteAsync(SystemRoles.Storekeeper);
        static void Blind(string json)
        {
            foreach (var hidden in new[] { "bookQuantity", "bookSerials", "expectedQuantity", "varianceQuantity", "varianceValue", "shortageQuantity", "surplusQuantity" })
            {
                Assert.DoesNotContain(hidden, json, StringComparison.OrdinalIgnoreCase);
            }
        }

        Blind(await (await counter.GetAsync($"/api/inventory/counts/{id}")).Content.ReadAsStringAsync());

        // Counting: a barcode set by hand, QR payloads of batches (one the books never had), serials scanned (S-2 missing, S-9 unknown).
        var barcodeOfA = (await owner.GetAsync($"/api/inventory/items/{a}").OkJson()).GetProperty("barcodes")[0].GetProperty("barcode").GetString()!;
        var entry = await counter.PostJson($"/api/inventory/counts/{id}/scan", new { code = barcodeOfA, quantity = 8m, mode = "Set" });
        Blind(await entry.Content.ReadAsStringAsync());
        await entry.EnsureOk();
        await ops.Inv.MoveAsync("2026-11-22", "test.delivery", "AFTER-A", ops.Inv.Line(a, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold));
        var qr1 = QrPayloads.Build(QrPayloadKind.ItemBatch, "CN-LOT", null, batchNumber: "LOT-1", expiryDate: new DateOnly(2027, 1, 31));
        for (var i = 0; i < 9; i++)
        {
            await counter.PostJson($"/api/inventory/counts/{id}/scan", new { code = qr1 }).OkJson();
        }

        await counter.PostJson($"/api/inventory/counts/{id}/entries", new { itemId = b, batchNumber = "LOT-2", quantity = 5m, mode = "Set" }).OkJson();
        var qr3 = QrPayloads.Build(QrPayloadKind.ItemBatch, "CN-LOT", null, batchNumber: "LOT-3", expiryDate: new DateOnly(2027, 5, 1));
        var newBatch = await counter.PostJson($"/api/inventory/counts/{id}/scan", new { code = qr3, quantity = 2m }).OkJson();
        Assert.False(newBatch.GetProperty("line").GetProperty("inSnapshot").GetBoolean());
        await counter.PostJson($"/api/inventory/counts/{id}/scan", new { code = "(91)MK1:CN-LOT" }).ExpectError(400, InventoryErrorCodes.BatchRequired);
        foreach (var serial in new[] { "S-1", "S-3", "S-9" })
        {
            await counter.PostJson($"/api/inventory/counts/{id}/scan", new { code = QrPayloads.Build(QrPayloadKind.ItemSerial, "CN-SER", null, serialNumber: serial) }).OkJson();
        }

        // C is sold after the snapshot and before it is counted: the counter finds 3, which is what is expected.
        await ops.Inv.MoveAsync("2026-11-22", "test.delivery", "BEFORE-C",
            ops.Inv.Line(c, StockDirection.Out, 1, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { LocationId = bin });
        await Task.Delay(20);
        await counter.PostJson($"/api/inventory/counts/{id}/entries", new { itemId = c, locationId = bin, quantity = 2m }).OkJson();
        var recount = (await owner.GetAsync($"/api/inventory/counts/{id}").OkJson()).GetProperty("lines").EnumerateArray()
            .Single(l => l.GetProperty("itemId").GetGuid() == c).GetProperty("id").GetGuid();
        await counter.PostJson($"/api/inventory/counts/{id}/lines/{recount}/recount").OkJson();
        await counter.PostJson($"/api/inventory/counts/{id}/entries", new { lineId = recount, quantity = 3m, mode = "Set" }).OkJson();

        // Counters close counting but never see the variance of a blind count; the supervisor does.
        Blind(await (await counter.PostJson($"/api/inventory/counts/{id}/close")).Content.ReadAsStringAsync());
        await counter.GetAsync($"/api/inventory/counts/{id}/variance").ExpectError(403, "PERMISSION_DENIED");
        var variance = await owner.GetAsync($"/api/inventory/counts/{id}/variance").OkJson();
        decimal V(Guid item, string? batch = null) => variance.GetProperty("lines").EnumerateArray()
            .Single(l => l.GetProperty("itemId").GetGuid() == item && (batch is null || l.GetProperty("batchNumber").GetString() == batch)).GetProperty("varianceQuantity").GetDecimal();
        Assert.Equal(-2m, V(a));
        Assert.Equal(1m, V(b, "LOT-1"));
        Assert.Equal(0m, V(b, "LOT-2"));
        Assert.Equal(2m, V(b, "LOT-3"));
        Assert.Equal(0m, V(c));
        var serialLine = variance.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("itemId").GetGuid() == s);
        Assert.Equal(["S-2"], serialLine.GetProperty("missingSerials").EnumerateArray().Select(x => x.GetString()));
        Assert.Equal(["S-9"], serialLine.GetProperty("extraSerials").EnumerateArray().Select(x => x.GetString()));
        var cLine = variance.GetProperty("lines").EnumerateArray().Single(l => l.GetProperty("itemId").GetGuid() == c);
        Assert.Equal(-1m, cLine.GetProperty("movementsSinceSnapshot").GetDecimal());
        Assert.Equal(3m, variance.GetProperty("shortageQuantity").GetDecimal()); // A 2 + S-2
        Assert.Equal(4m, variance.GetProperty("surplusQuantity").GetDecimal()); // LOT-1 1 + LOT-3 2 + S-9
        Assert.Equal(110m, variance.GetProperty("shortageValue").GetDecimal());
        Assert.Equal(106m, variance.GetProperty("surplusValue").GetDecimal());
        var sheet = await counter.GetAsync($"/api/print/inv.count/{id}");
        await sheet.EnsureOk();

        // The adjustment goes through the approval rule: the counter can neither approve nor post it.
        await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "inv.count", nameAr = "اعتماد الجرد", nameEn = "Count approval", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(), steps = new object[] { new { order = 1, approverUserId = ops.Inv.Bp.Tenant.OwnerId } },
        }).OkJson();
        await counter.PostJson($"/api/documents/inv.count/{id}/post").ExpectError(403, "PERMISSION_DENIED");
        await owner.PostJson($"/api/documents/inv.count/{id}/post").ExpectError(409, "APPROVAL_REQUIRED");
        await counter.PostJson($"/api/documents/inv.count/{id}/submit").OkJson();
        await owner.PostJson($"/api/documents/inv.count/{id}/approve", new { comment = "ok" }).OkJson();
        await owner.PostJson($"/api/documents/inv.count/{id}/post").OkJson();

        // The stock is what was counted plus what moved after the count; the differences account carries the net variance.
        var locations = await ops.LocationsAsync(ops.WarehouseId);
        Assert.Equal(7m, await ops.QtyAsync(a, locations["Default"]));
        Assert.Equal(9m, await ops.QtyAsync(b, locations["Default"], "LOT-1"));
        Assert.Equal(5m, await ops.QtyAsync(b, locations["Default"], "LOT-2"));
        Assert.Equal(2m, await ops.QtyAsync(b, locations["Default"], "LOT-3"));
        Assert.Equal(3m, await ops.QtyAsync(c, bin));
        var inStock = (await owner.GetAsync($"/api/inventory/serials?itemId={s}").OkJson()).EnumerateArray().Where(x => x.GetProperty("status").GetString() == "InStock").Select(x => x.GetProperty("number").GetString()).ToList();
        Assert.Equal(["S-1", "S-3", "S-9"], inStock);
        await ops.Inv.AssertBalancesAsync(Later, (Differences, 4m), (Cogs, 6m));
        await ops.Inv.AssertReconciledAsync(Later, 380m - 6m - 4m);
        var posted = await owner.GetAsync($"/api/inventory/counts/{id}").OkJson();
        Assert.Equal("Posted", posted.GetProperty("status").GetString());
        Assert.NotEmpty(posted.GetProperty("stockEntries").EnumerateArray());
        Assert.Empty((await owner.GetAsync("/api/inventory/maintenance/check").OkJson()).EnumerateArray());

        // Cancelling posts the mirror at the original cost.
        await owner.PostJson($"/api/documents/inv.count/{id}/cancel", new { reason = "إعادة الجرد" }).OkJson();
        Assert.Equal(9m, await ops.QtyAsync(a, locations["Default"]));
        await ops.Inv.AssertBalancesAsync(Later, (Differences, 0m));
        await ops.Inv.AssertReconciledAsync(Later, 380m - 6m);
    }

    // ---------------------------------------------------------------------------------------------
    // Flows: one step, closing short, cancelling with the reversal
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task One_step_flows_complete_in_one_call_and_flows_close_short_or_are_reversed()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var item = await ops.Inv.ItemAsync("ONE-1", "صنف");
        var vendor = await ops.Inv.Bp.PartnerAsync("مورد", "Vendor");
        var day = new DateOnly(2026, 11, 5);

        // One call: a one-step receipt and a one-step delivery are created and done.
        var receiptSource = Guid.NewGuid();
        var receipt = await ops.InboundAsync(receiptSource, "GRN-1S", vendor, 1, day,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 5, UnitCost = 10, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        Assert.Equal(FlowStatus.Done, receipt.Status);
        Assert.Equal(5m, await ops.QtyAsync(item, ops.Default));
        Assert.True(Factory.FlowListener.Completed.ContainsKey(receiptSource));
        var delivery = await ops.OutboundAsync(Guid.NewGuid(), "DLV-1S", null, 1, day,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 2, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        Assert.Equal(FlowStatus.Done, delivery.Status);
        await ops.Inv.AssertBalancesAsync("2026-11-05", (Inventory, 30m), (Grni, -50m), (Cogs, 20m));
        await ops.InboundAsync(Guid.NewGuid(), "GRN-3X", vendor, 3, day,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 1, UnitCost = 1, CounterPurpose = "grni" }).ExpectApiError(InventoryErrorCodes.FlowStepNotAllowed);

        // A two-step receipt closed short: 3 of 5 received, the rest dropped; with the tolerance a line takes up to 10% more.
        var shortSource = Guid.NewGuid();
        var twoStep = await ops.InboundAsync(shortSource, "GRN-2S", vendor, 2, null,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 5, UnitCost = 10, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        await ops.StepAsync(twoStep.Id, new { step = "Receive", date = "2026-11-06", lines = new[] { new { sourceLineKey = "1", quantity = 3m } }, close = true });
        await ops.StepAsync(twoStep.Id, new { step = "PutAway", date = "2026-11-06" });
        var closed = Factory.FlowListener.Completed[shortSource].Lines.Single();
        Assert.True(closed.WasClosedShort);
        Assert.Equal(3m, closed.ReceivedOrShippedBaseQuantity);
        var tolerant = await ops.ScopeAsync(sp => sp.GetRequiredService<IWarehouseFlows>().CreateInboundAsync(new FlowRequest
        {
            WarehouseId = ops.WarehouseId, SourceType = "test.receipt", SourceId = Guid.NewGuid(), SourceNumber = "GRN-TOL", Steps = 1, OverReceiptPercent = 10,
            Lines = [new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 10, UnitCost = 1, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced }],
        }));
        await owner.PostJson($"/api/inventory/flows/{tolerant.Id}/steps", new { step = "Receive", date = "2026-11-06", lines = new[] { new { sourceLineKey = "1", quantity = 12m } } })
            .ExpectError(409, InventoryErrorCodes.FlowOverQuantity);
        await ops.StepAsync(tolerant.Id, new { step = "Receive", date = "2026-11-06", lines = new[] { new { sourceLineKey = "1", quantity = 11m } } });

        // Cancelling a flow with goods between steps needs the reversal: every step goes back, the receipt's entry is mirrored.
        var reversedSource = Guid.NewGuid();
        var reversed = await ops.InboundAsync(reversedSource, "GRN-REV", vendor, 2, null,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 4, UnitCost = 10, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        await ops.StepAsync(reversed.Id, new { step = "Receive", date = "2026-11-07" });
        await ops.StepAsync(reversed.Id, new { step = "PutAway", date = "2026-11-07", lines = new[] { new { sourceLineKey = "1", quantity = 2m } } });
        await owner.PostJson($"/api/inventory/flows/{reversed.Id}/cancel", new { reason = "خطأ", date = "2026-11-07" }).ExpectError(409, InventoryErrorCodes.FlowNotWaiting);
        var before = await ops.Inv.Bp.Gl.BalanceAsync(Grni, Later);
        var cancelled = await owner.PostJson($"/api/inventory/flows/{reversed.Id}/cancel", new { reason = "خطأ", date = "2026-11-07", reverse = true }).OkJson();
        Assert.Equal("Cancelled", cancelled.GetProperty("status").GetString());
        Assert.True(Factory.FlowListener.Cancelled[reversedSource].Reversed);
        Assert.Equal(before + 40m, await ops.Inv.Bp.Gl.BalanceAsync(Grni, Later));
        var locations = await ops.LocationsAsync(ops.WarehouseId);
        Assert.Equal(0m, await ops.QtyAsync(item, locations["Receiving"]));
        await owner.PostJson($"/api/inventory/flows/{reversed.Id}/steps", new { step = "Receive", date = "2026-11-08" }).ExpectError(409, InventoryErrorCodes.FlowClosed);

        // A flow is found from its source; the list and the search show it.
        var found = (await owner.GetAsync($"/api/inventory/flows?sourceType=test.receipt&sourceId={receiptSource}").OkJson()).EnumerateArray().Single();
        Assert.Equal(receipt.Number, found.GetProperty("number").GetString());
        Assert.Contains((await owner.PostJson("/api/lists/inv.flows/query", new { }).OkJson()).GetProperty("items").EnumerateArray(),
            r => r.GetProperty("number").GetString() == receipt.Number);
        Assert.Contains((await owner.GetAsync($"/api/search?q={receipt.Number}").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "inv.flows");
        await ops.Inv.AssertReconciledAsync(Later, null);
    }

    // ---------------------------------------------------------------------------------------------
    // Transfers and transfer requests
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Transfers_go_direct_or_through_in_transit_with_partial_receipts_a_shortage_and_the_branch_reclassification()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var alex = await ops.BranchAsync("ALX");
        var w2 = await ops.WarehouseAsync(alex, "مخزن الإسكندرية");
        var w3 = await ops.WarehouseAsync(ops.Inv.BranchId, "مخزن القاهرة 2");
        var item = await ops.Inv.ItemAsync("TR-1", "صنف التحويل");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 20m, unitCost = 10m });

        // Direct inside one branch: no journal entry; the same company only, never the same warehouse.
        var direct = await ops.TransferAsync(ops.WarehouseId, w3, item, 5m);
        var directDoc = await owner.GetAsync($"/api/inventory/transfers/{direct}").OkJson();
        Assert.False(directDoc.GetProperty("useInTransit").GetBoolean());
        Assert.True(directDoc.GetProperty("closed").GetBoolean());
        Assert.Empty(directDoc.GetProperty("ledgerEntries").EnumerateArray());
        Assert.Equal(5m, await ops.QtyAsync(item, await ops.DefaultOfAsync(w3)));
        await owner.PostJson("/api/inventory/transfers", new { documentDate = "2026-11-02", fromWarehouseId = ops.WarehouseId, toWarehouseId = ops.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m } } })
            .ExpectError(400, "VALIDATION_FAILED");

        // To another branch: through the source's In Transit location, expected at the destination, nothing posted yet.
        var transit = await ops.TransferAsync(ops.WarehouseId, w2, item, 10m, "2026-11-03");
        var shipped = await owner.GetAsync($"/api/inventory/transfers/{transit}").OkJson();
        Assert.True(shipped.GetProperty("useInTransit").GetBoolean());
        Assert.False(shipped.GetProperty("closed").GetBoolean());
        var lineId = shipped.GetProperty("lines")[0].GetProperty("id").GetGuid();
        Assert.Equal(10m, shipped.GetProperty("lines")[0].GetProperty("inTransit").GetDecimal());
        var w1Locations = await ops.LocationsAsync(ops.WarehouseId);
        Assert.Equal(10m, await ops.QtyAsync(item, w1Locations["InTransit"]));
        var incoming = await owner.GetAsync($"/api/inventory/availability?itemId={item}&warehouseId={w2}").OkJson();
        Assert.Equal((0m, 10m, 10m), (incoming.GetProperty("onHand").GetDecimal(), incoming.GetProperty("incoming").GetDecimal(), incoming.GetProperty("available").GetDecimal()));
        var report = await owner.GetAsync($"/api/inventory/reports/in-transit?companyId={ops.Inv.CompanyId}").OkJson();
        var row = Assert.Single(report.GetProperty("rows").EnumerateArray());
        Assert.Equal((10m, 100m), (row.GetProperty("inTransit").GetDecimal(), row.GetProperty("value").GetDecimal()));
        await ops.AssertBranchAsync(Inventory, ops.Inv.BranchId, 200m);

        // A partial receipt in the other branch: the inventory account moves from one branch to the other.
        var first = await owner.PostJson($"/api/inventory/transfers/{transit}/receive", new { date = "2026-11-05", lines = new[] { new { lineId, quantity = 6m } } }).OkJson();
        Assert.Equal(6m, first.GetProperty("lines")[0].GetProperty("received").GetDecimal());
        Assert.Equal(6m, await ops.QtyAsync(item, await ops.DefaultOfAsync(w2)));
        await ops.AssertBranchAsync(Inventory, alex, 60m);
        await ops.AssertBranchAsync(Inventory, ops.Inv.BranchId, 140m);
        await owner.PostJson($"/api/inventory/transfers/{transit}/receive", new { date = "2026-11-06", lines = new[] { new { lineId, quantity = 5m } } })
            .ExpectError(409, InventoryErrorCodes.OverReceipt);

        // The last receipt closes it: 1 more arrived, the 3 missing are written off to inventory differences.
        var last = await owner.PostJson($"/api/inventory/transfers/{transit}/receive", new { date = "2026-11-06", lines = new[] { new { lineId, quantity = 1m } }, close = true }).OkJson();
        Assert.True(last.GetProperty("closed").GetBoolean());
        Assert.Equal((7m, 3m, 0m), (last.GetProperty("lines")[0].GetProperty("received").GetDecimal(), last.GetProperty("lines")[0].GetProperty("short").GetDecimal(),
            last.GetProperty("lines")[0].GetProperty("inTransit").GetDecimal()));
        await ops.AssertBranchAsync(Inventory, alex, 70m);
        await ops.AssertBranchAsync(Inventory, ops.Inv.BranchId, 100m);
        await ops.Inv.AssertBalancesAsync(Later, (Differences, 30m));
        Assert.Empty((await owner.GetAsync($"/api/inventory/reports/in-transit?companyId={ops.Inv.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());
        Assert.Equal(0m, (await owner.GetAsync($"/api/inventory/availability?itemId={item}&warehouseId={w2}").OkJson()).GetProperty("incoming").GetDecimal());
        await owner.PostJson($"/api/inventory/transfers/{transit}/receive", new { date = "2026-11-07", lines = new[] { new { lineId, quantity = 1m } } })
            .ExpectError(409, InventoryErrorCodes.NotInTransit);

        // A received transfer is not cancelled; an unreceived one and a direct one are, at their cost.
        await owner.PostJson($"/api/documents/inv.transfer/{transit}/cancel", new { reason = "خطأ" }).ExpectError(409, InventoryErrorCodes.TransferReceived);
        var pending = await ops.TransferAsync(ops.WarehouseId, w2, item, 2m, "2026-11-08");
        await owner.PostJson($"/api/documents/inv.transfer/{pending}/cancel", new { reason = "لم يشحن" }).OkJson();
        await owner.PostJson($"/api/documents/inv.transfer/{direct}/cancel", new { reason = "خطأ" }).OkJson();
        Assert.Equal(0m, await ops.QtyAsync(item, w1Locations["InTransit"]));
        Assert.Equal(0m, await ops.QtyAsync(item, await ops.DefaultOfAsync(w3)));
        Assert.Equal(10m, await ops.QtyAsync(item, ops.Default));
        Assert.Empty((await owner.GetAsync($"/api/inventory/reports/in-transit?companyId={ops.Inv.CompanyId}").OkJson()).GetProperty("rows").EnumerateArray());
        await ops.Inv.AssertReconciledAsync(Later, 170m);
        await ops.Inv.Bp.Gl.AssertTrialBalanceIsZeroAsync();
        var xlsx = await owner.GetAsync($"/api/inventory/reports/in-transit/export?companyId={ops.Inv.CompanyId}&format=xlsx");
        await xlsx.EnsureOk();
    }

    [Fact]
    public async Task A_transfer_request_goes_through_approval_and_becomes_transfers_up_to_what_remains()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var alex = await ops.BranchAsync("ALX");
        var w2 = await ops.WarehouseAsync(alex, "مخزن الإسكندرية");
        var item = await ops.Inv.ItemAsync("TRQ-1", "صنف الطلب");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 20m, unitCost = 10m });
        var request = Inv.Id(await owner.PostJson("/api/inventory/transfer-requests", new
        {
            documentDate = "2026-11-02", fromWarehouseId = ops.WarehouseId, toWarehouseId = w2, reason = "نقص في الفرع", lines = new[] { new { itemId = item, quantity = 8m } },
        }).OkJson());
        await owner.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03" }).ExpectError(409, "INVALID_TRANSITION");
        await owner.PostJson("/api/approval-rules", new
        {
            documentTypeKey = "inv.transferRequest", nameAr = "اعتماد طلبات التحويل", nameEn = "Transfer request approval", priority = 1, isActive = true, allowSelfApproval = true,
            conditions = Array.Empty<object>(), steps = new object[] { new { order = 1, approverUserId = ops.Inv.Bp.Tenant.OwnerId } },
        }).OkJson();
        await owner.PostJson($"/api/documents/inv.transferRequest/{request}/post").ExpectError(409, "APPROVAL_REQUIRED");
        await owner.PostJson($"/api/documents/inv.transferRequest/{request}/submit").OkJson();
        await owner.PostJson($"/api/documents/inv.transferRequest/{request}/approve", new { comment = "ok" }).OkJson();
        var released = await owner.PostJson($"/api/documents/inv.transferRequest/{request}/post").OkJson();
        Assert.StartsWith("TRQ-", released.GetProperty("displayNumber").GetString());

        // Copy From: 5 first, then what remains (3); nothing is left after that.
        var requestLine = (await owner.GetAsync($"/api/inventory/transfer-requests/{request}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();
        var t1 = (await owner.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03", lines = new[] { new { requestLineId = requestLine, quantity = 5m } } })
            .OkJson()).GetProperty("id").GetGuid();
        await owner.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03", lines = new[] { new { requestLineId = requestLine, quantity = 4m } } })
            .ExpectError(409, "QUANTITY_EXCEEDS_REMAINING");
        var t2 = (await owner.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03" }).OkJson()).GetProperty("id").GetGuid();
        var remaining = (await owner.GetAsync($"/api/inventory/transfer-requests/{request}/remaining").OkJson())[0];
        Assert.Equal((8m, 0m), (remaining.GetProperty("transferred").GetDecimal(), remaining.GetProperty("remaining").GetDecimal()));
        await owner.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03", lines = new[] { new { requestLineId = requestLine, quantity = 1m } } })
            .ExpectError(409, "QUANTITY_EXCEEDS_REMAINING");
        var copied = await owner.GetAsync($"/api/inventory/transfers/{t2}").OkJson();
        Assert.Equal(3m, copied.GetProperty("lines")[0].GetProperty("quantity").GetDecimal());
        Assert.Equal(request, copied.GetProperty("transferRequestId").GetGuid());
        await owner.PostJson($"/api/documents/inv.transfer/{t1}/post").OkJson();
        Assert.Contains((await owner.GetAsync($"/api/documents/inv.transferRequest/{request}/links").OkJson()).EnumerateArray(),
            l => l.ToString().Contains(t1.ToString(), StringComparison.OrdinalIgnoreCase));

        // A draft deleted frees its quantity (the recycle bin keeps it); printing and the lists show the documents.
        await owner.DeleteAsync($"/api/documents/inv.transfer/{t2}").EnsureNoContentOrOk();
        Assert.Equal(3m, (await owner.GetAsync($"/api/inventory/transfer-requests/{request}/remaining").OkJson())[0].GetProperty("remaining").GetDecimal());
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == t2);
        var print = await owner.GetAsync($"/api/print/inv.transferRequest/{request}");
        await print.EnsureOk();
        var transferPrint = await owner.GetAsync($"/api/print/inv.transfer/{t1}");
        await transferPrint.EnsureOk();
        Assert.Equal(1, (await owner.PostJson("/api/lists/inv.transferRequests/query", new { }).OkJson()).GetProperty("total").GetInt32());
        var number = (await owner.GetAsync($"/api/inventory/transfers/{t1}").OkJson()).GetProperty("number").GetString()!;
        Assert.Contains((await owner.GetAsync($"/api/search?q={number}").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "inv.transfers");
    }

    // ---------------------------------------------------------------------------------------------
    // Reservations and replenishment
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Parallel_reservations_of_the_last_units_never_reserve_more_than_is_available()
    {
        var ops = await Ops.SetupAsync(Factory);
        var item = await ops.Inv.ItemAsync("RES-1", "صنف محجوز");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 5m, unitCost = 10m });
        var order = Guid.NewGuid();
        var results = await Task.WhenAll(Enumerable.Range(0, 10).Select(i => ops.ScopeAsync(async sp =>
        {
            try
            {
                await sp.GetRequiredService<IStockCommitments>().ReserveAsync(new CommitmentRequest
                {
                    ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = $"L{i}", Quantity = 1,
                });
                return "ok";
            }
            catch (ApiException e)
            {
                return e.Code;
            }
        })));
        Assert.Equal(5, results.Count(r => r == "ok"));
        Assert.Equal(5, results.Count(r => r == InventoryErrorCodes.InsufficientAvailable));

        await ops.ScopeAsync(async sp =>
        {
            var commitments = sp.GetRequiredService<IStockCommitments>();
            var queries = sp.GetRequiredService<IStockQueries>();
            var availability = await commitments.AvailabilityAsync(item, ops.WarehouseId);
            Assert.Equal((5m, 5m, 0m, 0m), (availability.OnHand, availability.Reserved, availability.Incoming, availability.Available));
            Assert.Equal(0m, await queries.AvailableAsync(item, ops.WarehouseId));

            // Idempotent per source line (a second call sets, it does not add); expected receipts count unless excluded.
            var reserved = (await commitments.ForSourceAsync("test.order", order)).First(c => c.Status == CommitmentStatus.Open);
            await commitments.ReserveAsync(new CommitmentRequest { ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = reserved.SourceLineKey, Quantity = 1 });
            Assert.Equal(5m, (await commitments.AvailabilityAsync(item, ops.WarehouseId)).Reserved);
            var po = Guid.NewGuid();
            await commitments.ExpectAsync(new CommitmentRequest { ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.po", SourceId = po, SourceLineKey = "1", Quantity = 3 });
            Assert.Equal(3m, await queries.AvailableAsync(item, ops.WarehouseId));
            Assert.Equal(0m, await queries.AvailableAsync(item, ops.WarehouseId, includeIncoming: false));
            await Assert.ThrowsAsync<ApiException>(() => commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = Guid.NewGuid(), SourceLineKey = "X", Quantity = 2,
            }));
            var backorder = await commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = Guid.NewGuid(), SourceLineKey = "B", Quantity = 2, AgainstIncoming = true,
            });
            Assert.Equal(2m, backorder.Quantity);
            var partial = await commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = Guid.NewGuid(), SourceLineKey = "P", Quantity = 4, AllowPartial = true, AgainstIncoming = true,
            });
            Assert.Equal(1m, partial.Quantity);

            // Consumed by a delivery, released when the order is cancelled.
            var consumed = await commitments.ConsumeAsync(CommitmentKind.Reservation, "test.order", order, reserved.SourceLineKey, 1);
            Assert.Equal(CommitmentStatus.Consumed, consumed!.Status);
            Assert.Equal(4, await commitments.ReleaseAsync("test.order", order));
            Assert.Equal(3m, (await commitments.AvailabilityAsync(item, ops.WarehouseId)).Reserved);
            return 0;
        });
        Assert.Contains((await ops.Owner.GetAsync($"/api/inventory/commitments?sourceType=test.order&sourceId={order}").OkJson()).EnumerateArray(),
            c => c.GetProperty("status").GetString() == "Released");
    }

    [Fact]
    public async Task Replenishment_suggests_a_transfer_request_or_a_purchase_and_alerts_once_below_the_reorder_point()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var alex = await ops.BranchAsync("ALX");
        var w2 = await ops.WarehouseAsync(alex, "فرع إسكندرية");
        var item = await ops.Inv.ItemAsync("RP-1", "صنف الطلب");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 50m, unitCost = 2m });
        await ops.OpeningAsync(w2, "2026-11-01", new { itemId = item, quantity = 4m, unitCost = 2m });
        await owner.PostJson("/api/inventory/replenishment/rules", new { warehouseId = w2, itemId = item, minQuantity = 10m, maxQuantity = 5m })
            .ExpectError(400, InventoryErrorCodes.InvalidReorderRule);
        var transferRule = Inv.Id(await owner.PostJson("/api/inventory/replenishment/rules",
            new { warehouseId = w2, itemId = item, minQuantity = 10m, maxQuantity = 30m, sourceWarehouseId = ops.WarehouseId }).OkJson());
        await owner.PostJson("/api/inventory/replenishment/rules", new { warehouseId = w2, itemId = item, minQuantity = 1m }).ExpectError(409, "DUPLICATE_CODE");

        // Min / max per warehouse from a file: the main warehouse buys (no source warehouse).
        var job = await Inv.UploadAsync(owner, "inv.reorderRules", $"warehouseCode,itemCode,minQuantity,maxQuantity\n{ops.Inv.WarehouseCode},RP-1,60,100\nNOPE,RP-1,1,2\n");
        Assert.Contains((await owner.PostJson($"/api/imports/jobs/{job}/validate").OkJson()).GetProperty("errors").EnumerateArray(),
            e => e.GetProperty("code").GetString() == InventoryErrorCodes.WarehouseNotFound);
        job = await Inv.UploadAsync(owner, "inv.reorderRules", $"warehouseCode,itemCode,minQuantity,maxQuantity\n{ops.Inv.WarehouseCode},RP-1,60,100\n");
        Assert.Equal(1, (await owner.PostJson($"/api/imports/jobs/{job}/commit").OkJson()).GetProperty("importedRows").GetInt32());

        // A reservation counts against what is available: 50 − 10 = 40 in the main warehouse.
        await ops.ScopeAsync(sp => sp.GetRequiredService<IStockCommitments>().ReserveAsync(new CommitmentRequest
        {
            ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = Guid.NewGuid(), SourceLineKey = "1", Quantity = 10,
        }));
        var run = await owner.PostJson("/api/inventory/replenishment/run", new { companyId = ops.Inv.CompanyId }).OkJson();
        Assert.Equal((2, 2, 2), (run.GetProperty("rules").GetInt32(), run.GetProperty("below").GetInt32(), run.GetProperty("alerted").GetInt32()));
        Assert.Equal(0, (await owner.PostJson("/api/inventory/replenishment/run", new { companyId = ops.Inv.CompanyId }).OkJson()).GetProperty("alerted").GetInt32());
        var suggestions = (await owner.PostJson("/api/lists/inv.replenishment/query", new { }).OkJson()).GetProperty("items").EnumerateArray().ToList();
        var toTransfer = suggestions.Single(s => s.GetProperty("method").GetString() == "Transfer");
        var toBuy = suggestions.Single(s => s.GetProperty("method").GetString() == "Purchase");
        Assert.Equal((4m, 26m), (toTransfer.GetProperty("available").GetDecimal(), toTransfer.GetProperty("suggestedQuantity").GetDecimal()));
        Assert.Equal((40m, 60m), (toBuy.GetProperty("available").GetDecimal(), toBuy.GetProperty("suggestedQuantity").GetDecimal()));
        var alerts = (await owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray().Where(n => n.GetProperty("alertKey").GetString() == "inv.belowReorder").ToList();
        Assert.Equal(2, alerts.Count);

        // Converted: the transfer suggestion becomes a transfer request draft; without purchasing the purchase one stays recorded, then P11 takes it
        // (a purchase request draft) once the plan has purchasing.
        await ops.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory"]);
        var converted = await owner.PostJson("/api/inventory/replenishment/suggestions/convert", new { suggestionIds = new[] { Inv.Id(toTransfer), Inv.Id(toBuy) } }).OkJson();
        var document = Assert.Single(converted.GetProperty("documents").EnumerateArray());
        Assert.Equal("inv.transferRequest", document.GetProperty("documentType").GetString());
        Assert.Equal([Inv.Id(toBuy)], converted.GetProperty("recorded").EnumerateArray().Select(x => x.GetGuid()));
        var request = await owner.GetAsync($"/api/inventory/transfer-requests/{document.GetProperty("documentId").GetGuid()}").OkJson();
        Assert.Equal(("Replenishment", 26m), (request.GetProperty("origin").GetString(), request.GetProperty("lines")[0].GetProperty("quantity").GetDecimal()));
        await ops.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing"]);
        var bought = await owner.PostJson("/api/inventory/replenishment/suggestions/convert", new { suggestionIds = new[] { Inv.Id(toBuy) } }).OkJson();
        var purchaseRequest = Assert.Single(bought.GetProperty("documents").EnumerateArray());
        Assert.Equal("pu.request", purchaseRequest.GetProperty("documentType").GetString());
        var line = Assert.Single((await owner.GetAsync($"/api/purchasing/requests/{purchaseRequest.GetProperty("documentId").GetGuid()}").OkJson()).GetProperty("lines").EnumerateArray());
        Assert.Equal((item, 60m, ops.WarehouseId), (line.GetProperty("itemId").GetGuid(), line.GetProperty("quantity").GetDecimal(), line.GetProperty("warehouseId").GetGuid()));
        await owner.PostJson("/api/inventory/replenishment/suggestions/convert", new { suggestionIds = new[] { Inv.Id(toBuy) } }).ExpectError(409, "INVALID_TRANSITION");

        // The item recovers in the branch, then drops again: the alert comes back once.
        await ops.OpeningAsync(w2, "2026-11-10", new { itemId = item, quantity = 30m, unitCost = 2m });
        Assert.Equal(0, (await owner.PostJson("/api/inventory/replenishment/run", new { warehouseId = w2 }).OkJson()).GetProperty("below").GetInt32());
        Assert.False((await owner.GetAsync($"/api/inventory/replenishment/rules?warehouseId={w2}").OkJson())[0].GetProperty("isBelow").GetBoolean());
        await ops.Inv.MoveAsync("2026-11-11", "test.delivery", "DROP", ops.Inv.Line(item, StockDirection.Out, 30, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { WarehouseId = w2 });
        await using (var jobs = Factory.Services.CreateAsyncScope())
        {
            var result = await jobs.ServiceProvider.GetRequiredService<ReplenishmentJob>().RunForTenantAsync(ops.Inv.Bp.Tenant.TenantId, CancellationToken.None);
            Assert.Equal(1, result.Alerted);
        }

        Assert.Equal(3, (await owner.GetAsync("/api/notifications").OkJson()).GetProperty("items").EnumerateArray().Count(n => n.GetProperty("alertKey").GetString() == "inv.belowReorder"));
        await owner.DeleteAsync($"/api/inventory/replenishment/rules/{transferRule}").EnsureNoContentOrOk();
    }

    // ---------------------------------------------------------------------------------------------
    // Scanning, barcodes and labels
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Scanning_resolves_barcodes_scale_labels_gs1_strings_and_qr_payloads_on_flows_transfers_and_counts()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var ean = "622987654321" + Gtin.CheckDigit("622987654321");
        var carton = "622987654322" + Gtin.CheckDigit("622987654322");
        var plain = Inv.Id(await owner.PostJson("/api/inventory/items", new
        {
            code = "SC-PLAIN", nameAr = "عصير", baseUnitId = ops.Inv.Units["PCS"], units = new[] { new { unitId = ops.Inv.Units["CTN"], factor = 12m } },
            barcodes = new object[] { new { barcode = ean }, new { barcode = carton, unitId = ops.Inv.Units["CTN"] } },
        }).OkJson());
        var lot = await ops.Inv.ItemAsync("SC-LOT", "زبادي", tracking: "Batch", hasExpiry: true);
        var phone = await ops.Inv.ItemAsync("SC-PH", "هاتف", tracking: "Serial");
        var meat = Inv.Id(await owner.PostJson("/api/inventory/items", new { code = "SC-KG", nameAr = "لحم", baseUnitId = ops.Inv.Units["KG"], isWeighed = true, scaleCode = "777" }).OkJson());
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01",
            new { itemId = plain, quantity = 48m, unitCost = 1m },
            new { itemId = lot, quantity = 5m, unitCost = 1m, batchNumber = "Y-1", expiryDate = "2027-01-15" },
            new { itemId = phone, quantity = 1m, unitCost = 1m, serialNumbers = new[] { "IMEI-77" } });

        async Task<JsonElement> Scan(string code) => await owner.PostJson("/api/inventory/scan", new { code }).OkJson();
        Assert.Equal(("Barcode", "PCS", 1m), (await Scan(ean)).Triple("match", "unitCode", "baseQuantity"));
        Assert.Equal(("Barcode", "CTN", 12m), (await Scan(carton)).Triple("match", "unitCode", "baseQuantity"));
        Assert.Equal(("Barcode", "PCS", 1m), (await Scan("0" + ean)).Triple("match", "unitCode", "baseQuantity")); // GTIN-14
        Assert.Equal(("Gs1", "CTN", 24m), (await Scan($"(01)0{carton}(30)2")).Triple("match", "unitCode", "baseQuantity"));
        var payload = (await owner.GetAsync($"/api/inventory/qr-payload?itemId={lot}&batchNumber=Y-1").OkJson()).GetProperty("payload").GetString()!;
        Assert.StartsWith("(", payload);
        var batchScan = await Scan(payload);
        Assert.Equal(("Gs1", "Y-1", "2027-01-15"), (batchScan.GetProperty("match").GetString(), batchScan.GetProperty("batchNumber").GetString(), batchScan.GetProperty("expiryDate").GetString()));
        var serialScan = await Scan("imei-77");
        Assert.Equal(("SerialNumber", phone), (serialScan.GetProperty("match").GetString(), serialScan.GetProperty("itemId").GetGuid()));
        Assert.Equal("ItemCode", (await Scan("SC-PLAIN")).GetProperty("match").GetString());
        var format = (await owner.GetAsync("/api/inventory/scale-formats").OkJson())[0];
        var label = ScaleBarcodes.Build(JsonSerializer.Deserialize<ScaleBarcodeFormatInfo>(format.GetRawText(), TestApi.JsonOptions)!, "777", 0.875m);
        var scale = await Scan(label);
        Assert.Equal(("ScaleLabel", meat, 0.875m), (scale.GetProperty("match").GetString(), scale.GetProperty("itemId").GetGuid(), scale.GetProperty("baseQuantity").GetDecimal()));
        await owner.PostJson("/api/inventory/scan", new { code = "NO-SUCH-CODE" }).ExpectError(404, InventoryErrorCodes.ScanNotFound);

        // In-store barcodes: generated on creation with the restricted-circulation prefix; never one the scales could read as a label.
        var inStore = (await owner.GetAsync($"/api/inventory/items/{lot}").OkJson()).GetProperty("barcodes")[0].GetProperty("barcode").GetString()!;
        Assert.True(inStore.StartsWith("04", StringComparison.Ordinal) && Gtin.IsValid(inStore), inStore);
        Assert.Equal(lot, (await Scan(inStore)).GetProperty("itemId").GetGuid());
        await owner.PutJson("/api/inventory/barcode-settings", new { inStorePrefix = "21", autoGenerate = true }).ExpectError(409, InventoryErrorCodes.BarcodePrefixConflict);
        await owner.PutJson("/api/inventory/barcode-settings", new { inStorePrefix = "30", autoGenerate = true }).ExpectError(400, "VALIDATION_FAILED");
        await owner.PutJson("/api/inventory/barcode-settings", new { inStorePrefix = "045", autoGenerate = false }).OkJson();
        var bare = Inv.Id(await owner.PostJson("/api/inventory/items", new
        {
            code = "SC-BARE", nameAr = "بدون باركود", baseUnitId = ops.Inv.Units["PCS"], units = new[] { new { unitId = ops.Inv.Units["BOX"], factor = 6m } },
        }).OkJson());
        Assert.Empty((await owner.GetAsync($"/api/inventory/items/{bare}").OkJson()).GetProperty("barcodes").EnumerateArray());
        var generated = (await owner.PostJson("/api/inventory/barcodes/generate", new { itemIds = new[] { bare }, includeUnits = true }).OkJson()).EnumerateArray().ToList();
        Assert.Equal(2, generated.Count);
        Assert.All(generated, g => Assert.StartsWith("045", g.GetProperty("barcode").GetString()));
        Assert.Equal("BOX", (await Scan(generated.Single(g => g.GetProperty("unitId").ValueKind != JsonValueKind.Null).GetProperty("barcode").GetString()!)).GetProperty("unitCode").GetString());

        // Scale formats per scale brand: checked lengths, conflicting prefixes, a weight unit of the tenant.
        var brand = new { code = "BRAND-P", nameAr = "ميزان بالسعر", prefix = "22", itemCodeLength = 5, valueKind = "Price", valueLength = 5, valueDecimals = 2, hasCheckDigit = true, totalLength = 13 };
        var created = Inv.Id(await owner.PostJson("/api/inventory/scale-formats", brand).OkJson());
        Assert.Equal("22", (await owner.GetAsync($"/api/inventory/scale-formats/{created}").OkJson()).GetProperty("prefix").GetString());
        await owner.PostJson("/api/inventory/scale-formats", brand with { code = "BRAND-Q" }).ExpectError(409, InventoryErrorCodes.ScaleFormatConflict);
        await owner.PostJson("/api/inventory/scale-formats", brand with { code = "BRAND-R", prefix = "04" }).ExpectError(409, InventoryErrorCodes.BarcodePrefixConflict);
        await owner.PostJson("/api/inventory/scale-formats", new { code = "LB", nameAr = "رطل", prefix = "23", itemCodeLength = 5, valueKind = "Weight", valueLength = 5, valueDecimals = 3, weightUnitCode = "LB" })
            .ExpectError(400, "VALIDATION_FAILED");
        await owner.PostJson("/api/inventory/scale-formats", brand with { code = "BAD", itemCodeLength = 6 }).ExpectError(400, InventoryErrorCodes.InvalidScaleFormat);

        // On a flow: the line a code belongs to, in the line's unit; a code of another item is refused clearly.
        var flow = await ops.OutboundAsync(Guid.NewGuid(), "DLV-SCAN", null, 1, null,
            new FlowLineRequest { SourceLineKey = "1", ItemId = plain, UnitId = ops.Inv.Units["CTN"], Quantity = 2, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        var onFlow = await owner.PostJson($"/api/inventory/flows/{flow.Id}/scan", new { code = carton, step = "Ship" }).OkJson();
        Assert.Equal((1m, 2m), (onFlow.GetProperty("quantity").GetDecimal(), onFlow.GetProperty("remaining").GetDecimal()));
        Assert.Equal(UnitConversion.FromBase(1, 12), (await owner.PostJson($"/api/inventory/flows/{flow.Id}/scan", new { code = ean, step = "Ship" }).OkJson()).GetProperty("quantity").GetDecimal());
        await owner.PostJson($"/api/inventory/flows/{flow.Id}/scan", new { code = payload, step = "Ship" }).ExpectError(409, InventoryErrorCodes.ScanNotInTask);

        // On a transfer draft and in a count: the line of the scanned item.
        var w3 = await ops.WarehouseAsync(ops.Inv.BranchId, "مخزن آخر");
        var transfer = Inv.Id(await owner.PostJson("/api/inventory/transfers", new
        {
            documentDate = "2026-11-02", fromWarehouseId = ops.WarehouseId, toWarehouseId = w3, lines = new object[] { new { itemId = lot, quantity = 2m, batchNumber = "Y-1" } },
        }).OkJson());
        Assert.Equal(lot, (await owner.PostJson($"/api/inventory/transfers/{transfer}/scan", new { code = payload }).OkJson()).GetProperty("itemId").GetGuid());
        await owner.PostJson($"/api/inventory/transfers/{transfer}/scan", new { code = ean }).ExpectError(409, InventoryErrorCodes.ScanNotInTask);
        var count = Inv.Id(await owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = ops.WarehouseId, scope = "Items", scopeIds = new[] { plain } }).OkJson());
        await owner.PostJson($"/api/inventory/counts/{count}/scan", new { code = ean }).ExpectError(409, InventoryErrorCodes.CountStage);
        await owner.PostJson($"/api/inventory/counts/{count}/start").OkJson();
        var counted = await owner.PostJson($"/api/inventory/counts/{count}/scan", new { code = carton }).OkJson();
        Assert.Equal(12m, counted.GetProperty("line").GetProperty("counted").GetDecimal());
        await owner.PostJson($"/api/inventory/counts/{count}/scan", new { code = "IMEI-77" }).ExpectError(400, InventoryErrorCodes.CountScope);
        await owner.PostJson($"/api/inventory/counts/{count}/scan", new { code = inStore }).ExpectError(400, InventoryErrorCodes.BatchRequired);

        // Count lines from a file set the count of their lines.
        var csv = $"itemCode,quantity,unitCode\nSC-PLAIN,3,CTN\n";
        var import = await Inv.UploadAsync(owner, "inv.countLines", csv, ("countId", count.ToString()));
        Assert.Equal(1, (await owner.PostJson($"/api/imports/jobs/{import}/commit").OkJson()).GetProperty("importedRows").GetInt32());
        var line = (await owner.GetAsync($"/api/inventory/counts/{count}").OkJson()).GetProperty("lines")[0];
        Assert.Equal((36m, 48m), (line.GetProperty("counted").GetDecimal(), line.GetProperty("bookQuantity").GetDecimal()));
    }

    [Fact]
    public async Task Labels_print_as_many_as_a_source_received_and_in_bulk_as_pdf_with_the_price_source()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var templates = (await owner.GetAsync("/api/inventory/label-templates").OkJson()).EnumerateArray().ToList();
        Assert.Equal(4, templates.Count);
        var sheet = templates.Single(t => t.GetProperty("code").GetString() == "A4-3X8");
        Assert.Equal(24, sheet.GetProperty("perPage").GetInt32());
        var qr = templates.Single(t => t.GetProperty("code").GetString() == "T58X40");
        var ean13 = templates.Single(t => t.GetProperty("code").GetString() == "T40X30");
        await owner.PostJson("/api/inventory/label-templates", new { code = "BAD", nameAr = "لا يتسع", media = "Sheet", widthMm = 80m, heightMm = 30m, columns = 3, rows = 8 })
            .ExpectError(400, InventoryErrorCodes.InvalidLabelTemplate);
        var custom = Inv.Id(await owner.PostJson("/api/inventory/label-templates", new
        {
            code = "SHELF", nameAr = "رف 2×10", media = "Sheet", widthMm = 100m, heightMm = 28m, columns = 2, rows = 10, marginTopMm = 5m, marginLeftMm = 5m, codeKind = "Ean13", showPrice = true,
        }).OkJson());

        var item = await ops.Inv.ItemAsync("LB-1", "شاي بالنعناع");
        var lot = await ops.Inv.ItemAsync("LB-LOT", "لبن", tracking: "Batch", hasExpiry: true);
        var phone = await ops.Inv.ItemAsync("LB-PH", "هاتف", tracking: "Serial");
        var pcs = ops.Inv.Units["PCS"];
        // The price source is P12's: the company's default price list.
        await owner.PostJson("/api/sales/price-lists", new
        {
            code = "LBL", nameAr = "قطاعي", currencyCode = "EGP", isDefault = true, pricesIncludeTax = true, lines = new[] { new { itemId = item, unitPrice = 12.5m, unitId = pcs } },
        }).OkJson();

        // Bulk: 30 labels on a 24-label sheet are two pages; a price given wins over the source; too many are refused.
        var bulk = await owner.PostJson("/api/inventory/labels", new { templateId = Inv.Id(sheet), lines = new object[] { new { itemId = item, copies = 25 }, new { itemId = lot, copies = 5, price = 3m } } });
        await bulk.EnsureOk();
        Assert.Equal("application/pdf", bulk.Content.Headers.ContentType?.MediaType);
        Assert.Equal(("30", "2"), (bulk.Headers.GetValues("X-Label-Count").Single(), bulk.Headers.GetValues("X-Page-Count").Single()));
        await owner.PostJson("/api/inventory/labels", new { lines = new[] { new { itemId = item, copies = 2500 } } }).ExpectError(400, InventoryErrorCodes.TooManyLabels);
        var skipped = await owner.PostJson("/api/inventory/labels", new { templateId = custom, lines = new[] { new { itemId = item, copies = 3 } }, skip = 19 });
        await skipped.EnsureOk();
        Assert.Equal("2", skipped.Headers.GetValues("X-Page-Count").Single()); // 20 per sheet, the first 19 used
        var eanLabels = await owner.PostJson("/api/inventory/labels", new { templateId = Inv.Id(ean13), lines = new[] { new { itemId = item, copies = 1 } } });
        await eanLabels.EnsureOk();

        // By source: a receipt of 3 pieces, 2 of a batch and 2 serials gives 3 + 2 + 2 labels, with the batch's QR code.
        var source = Guid.NewGuid();
        var flow = await ops.InboundAsync(source, "GRN-LBL", null, 1, null,
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 3, UnitCost = 1, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced },
            new FlowLineRequest { SourceLineKey = "2", ItemId = lot, Quantity = 2, UnitCost = 1, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced },
            new FlowLineRequest { SourceLineKey = "3", ItemId = phone, Quantity = 2, UnitCost = 1, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced });
        await ops.StepAsync(flow.Id, new
        {
            step = "Receive", date = "2026-11-05",
            lines = new object[]
            {
                new { sourceLineKey = "1", quantity = 3m }, new { sourceLineKey = "2", quantity = 2m, batchNumber = "M-9", expiryDate = "2026-12-31" },
                new { sourceLineKey = "3", quantity = 2m, serialNumbers = new[] { "X1", "X2" } },
            },
        });
        foreach (var (type, id) in new[] { ("test.receipt", source), ("inv.whReceipt", flow.Id) })
        {
            var labels = await owner.PostJson("/api/inventory/labels/by-source", new { sourceType = type, sourceId = id, templateId = Inv.Id(qr) });
            await labels.EnsureOk();
            Assert.Equal("7", labels.Headers.GetValues("X-Label-Count").Single());
        }

        // By a transfer: what arrived.
        var w3 = await ops.WarehouseAsync(ops.Inv.BranchId, "مخزن الملصقات");
        var transfer = await ops.TransferAsync(ops.WarehouseId, w3, item, 2m, "2026-11-06");
        var byTransfer = await owner.PostJson("/api/inventory/labels/by-source", new { sourceType = "inv.transfer", sourceId = transfer });
        Assert.Equal("2", byTransfer.Headers.GetValues("X-Label-Count").Single());
        await owner.PostJson("/api/inventory/labels/by-source", new { sourceType = "inv.transfer", sourceId = Guid.NewGuid() }).ExpectError(404, "NOT_FOUND");
        await owner.DeleteAsync($"/api/inventory/label-templates/{custom}").EnsureNoContentOrOk();
        Assert.Contains((await owner.GetAsync("/api/recycle-bin").OkJson()).EnumerateArray(), i => i.GetProperty("id").GetGuid() == custom);
    }

    // ---------------------------------------------------------------------------------------------
    // Reports
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Batch_traceability_follows_a_batch_from_its_vendor_to_its_customers_and_the_aging_and_slow_moving_reports_read_the_ledger()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var w3 = await ops.WarehouseAsync(ops.Inv.BranchId, "مخزن فرعي");
        var lot = await ops.Inv.ItemAsync("TC-LOT", "زيت", tracking: "Batch", hasExpiry: true);
        var idle = await ops.Inv.ItemAsync("TC-IDLE", "صنف راكد");
        var vendor = await ops.Inv.Bp.PartnerAsync("مورد الزيت", "Vendor");
        var c1 = await ops.Inv.Bp.PartnerAsync("عميل 1", "Customer");
        var c2 = await ops.Inv.Bp.PartnerAsync("عميل 2", "Customer");

        // From the vendor (a one-step receipt), 4 transferred, 3 delivered to C1, 2 to C2 from the other warehouse, 1 returned by C1.
        await ops.InboundAsync(Guid.NewGuid(), "GRN-T", vendor, 1, new DateOnly(2026, 10, 1),
            new FlowLineRequest { SourceLineKey = "1", ItemId = lot, Quantity = 10, UnitCost = 5, CounterPurpose = PostingPurposes.GoodsReceivedNotInvoiced, BatchNumber = "OIL-1", ExpiryDate = new DateOnly(2027, 6, 30) });
        await ops.TransferAsync(ops.WarehouseId, w3, lot, 4m, "2026-10-05", batch: "OIL-1");
        await ops.OutboundAsync(Guid.NewGuid(), "DLV-C1", c1, 1, new DateOnly(2026, 10, 10),
            new FlowLineRequest { SourceLineKey = "1", ItemId = lot, Quantity = 3, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        await ops.Inv.MoveAsync("2026-10-12", "test.delivery", "DLV-C2",
            ops.Inv.Line(lot, StockDirection.Out, 2, StockMovementKind.Sale, PostingPurposes.CostOfGoodsSold) with { WarehouseId = w3, BatchNumber = "OIL-1", PartnerId = c2 });
        await ops.Inv.MoveAsync("2026-10-15", "test.return", "RET-C1",
            ops.Inv.Line(lot, StockDirection.In, 1, StockMovementKind.SaleReturn, PostingPurposes.CostOfGoodsSold) with { BatchNumber = "OIL-1", PartnerId = c1, TotalCost = 5m });
        var trace = await owner.GetAsync($"/api/inventory/reports/traceability?itemId={lot}&batchNumber=oil-1").OkJson();
        var vendors = trace.GetProperty("vendors").EnumerateArray().ToList();
        Assert.Equal((vendor, 10m), (Assert.Single(vendors).GetProperty("partnerId").GetGuid(), vendors[0].GetProperty("quantity").GetDecimal()));
        var customers = trace.GetProperty("customers").EnumerateArray().ToDictionary(c => c.GetProperty("partnerId").GetGuid(), c => c.GetProperty("quantity").GetDecimal());
        Assert.Equal(2m, customers[c1]); // 3 delivered, 1 returned
        Assert.Equal(2m, customers[c2]);
        var onHand = trace.GetProperty("onHand").EnumerateArray().ToDictionary(x => x.GetProperty("warehouseId").GetGuid(), x => x.GetProperty("quantity").GetDecimal());
        Assert.Equal((4m, 2m), (onHand[ops.WarehouseId], onHand[w3]));
        Assert.Contains(trace.GetProperty("movements").EnumerateArray(), m => m.GetProperty("partnerName").GetString() == "مورد الزيت");
        var pdf = await owner.GetAsync($"/api/inventory/reports/traceability/export?itemId={lot}&batchNumber=OIL-1&format=pdf");
        await pdf.EnsureOk();
        await owner.GetAsync($"/api/inventory/reports/traceability?itemId={lot}&batchNumber=NOPE").ExpectError(404, InventoryErrorCodes.BatchNotFound);

        // Slow-moving: the idle item has no outbound movement; the oil left within the window.
        await ops.OpeningAsync(ops.WarehouseId, "2026-06-01", new { itemId = idle, quantity = 7m, unitCost = 3m });
        var slow = await owner.GetAsync($"/api/inventory/reports/slow-moving?companyId={ops.Inv.CompanyId}&days=30&asOf=2026-10-20").OkJson();
        var rows = slow.GetProperty("rows").EnumerateArray().ToList();
        Assert.Contains(rows, r => r.GetProperty("itemId").GetGuid() == idle && r.GetProperty("value").GetDecimal() == 21m);
        Assert.DoesNotContain(rows, r => r.GetProperty("itemId").GetGuid() == lot);
        Assert.Contains(slow.GetProperty("rows").EnumerateArray(), r => r.GetProperty("itemId").GetGuid() == idle && r.GetProperty("lastOutbound").ValueKind == JsonValueKind.Null);

        // Aging: the idle item's 7 units are 141 days old on 2026-10-20 (the 91–180 bucket); the oil's 5 left are from its October receipt and the return.
        var aging = await owner.GetAsync($"/api/inventory/reports/stock-aging?companyId={ops.Inv.CompanyId}&asOf=2026-10-20").OkJson();
        var buckets = aging.GetProperty("buckets").EnumerateArray().Select(b => b.GetProperty("key").GetString()).ToList();
        Assert.Equal(["0-30", "31-60", "61-90", "91-180", "181-365", "366+"], buckets);
        var idleRow = aging.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("itemId").GetGuid() == idle);
        Assert.Equal(7m, idleRow.GetProperty("quantities")[3].GetDecimal());
        var oilRow = aging.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("itemId").GetGuid() == lot);
        Assert.Equal((6m, 6m), (oilRow.GetProperty("quantity").GetDecimal(), oilRow.GetProperty("quantities")[0].GetDecimal()));
        var custom = await owner.GetAsync($"/api/inventory/reports/stock-aging?companyId={ops.Inv.CompanyId}&asOf=2026-10-20&buckets=150").OkJson();
        Assert.Equal(7m, custom.GetProperty("rows").EnumerateArray().Single(r => r.GetProperty("itemId").GetGuid() == idle).GetProperty("quantities")[0].GetDecimal());
        var xlsx = await owner.GetAsync($"/api/inventory/reports/stock-aging/export?companyId={ops.Inv.CompanyId}&format=xlsx");
        await xlsx.EnsureOk();
        var slowPdf = await owner.GetAsync($"/api/inventory/reports/slow-moving/export?companyId={ops.Inv.CompanyId}&format=pdf");
        await slowPdf.EnsureOk();
    }

    // ---------------------------------------------------------------------------------------------
    // Cost hiding, module gating, tenant isolation, branch scope, the posting budget
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Cost_fields_of_the_operations_are_hidden_from_users_without_view_cost()
    {
        var ops = await Ops.SetupAsync(Factory);
        var item = await ops.Inv.ItemAsync("HC-1", "صنف");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 7m });
        var alex = await ops.BranchAsync("ALX");
        var w2 = await ops.WarehouseAsync(alex, "فرع");
        var transfer = await ops.TransferAsync(ops.WarehouseId, w2, item, 2m, "2026-11-02");
        using var keeper = await ops.Inv.InviteAsync(SystemRoles.Storekeeper);
        var doc = await keeper.GetAsync($"/api/inventory/transfers/{transfer}").OkJson();
        Assert.False(doc.TryGetProperty("totalCost", out _));
        Assert.False(doc.GetProperty("stockEntries")[0].TryGetProperty("costAmount", out _));
        Assert.True((await ops.Owner.GetAsync($"/api/inventory/transfers/{transfer}").OkJson()).TryGetProperty("totalCost", out _));
        Assert.False((await keeper.PostJson("/api/lists/inv.transfers/query", new { }).OkJson()).GetProperty("items")[0].TryGetProperty("totalCost", out _));
        var inTransit = await keeper.GetAsync($"/api/inventory/reports/in-transit?companyId={ops.Inv.CompanyId}").OkJson();
        Assert.False(inTransit.GetProperty("rows")[0].TryGetProperty("value", out _));
        Assert.False(inTransit.TryGetProperty("totalValue", out _));
        var slow = await keeper.GetAsync($"/api/inventory/reports/slow-moving?companyId={ops.Inv.CompanyId}&days=1&asOf=2026-11-30").OkJson();
        Assert.False(slow.GetProperty("rows")[0].TryGetProperty("value", out _));
        var aging = await keeper.GetAsync($"/api/inventory/reports/stock-aging?companyId={ops.Inv.CompanyId}").OkJson();
        Assert.False(aging.GetProperty("rows")[0].TryGetProperty("values", out _));

        // A count that is not blind shows the book quantity to its counter, never its values.
        var count = Inv.Id(await ops.Owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = ops.WarehouseId }).OkJson());
        await ops.Owner.PostJson($"/api/inventory/counts/{count}/start").OkJson();
        await keeper.PostJson($"/api/inventory/counts/{count}/entries", new { itemId = item, quantity = 7m, mode = "Set" }).OkJson();
        var closed = await keeper.PostJson($"/api/inventory/counts/{count}/close").OkJson();
        var line = closed.GetProperty("lines")[0];
        Assert.Equal((8m, -1m), (line.GetProperty("bookQuantity").GetDecimal(), line.GetProperty("varianceQuantity").GetDecimal()));
        Assert.False(line.TryGetProperty("varianceValue", out _));
        Assert.False(closed.TryGetProperty("shortageValue", out _));
        var variance = await keeper.GetAsync($"/api/inventory/counts/{count}/variance").OkJson();
        Assert.False(variance.GetProperty("lines")[0].TryGetProperty("unitCost", out _));
        Assert.Equal(7m, (await ops.Owner.GetAsync($"/api/inventory/counts/{count}/variance").OkJson()).GetProperty("lines")[0].GetProperty("unitCost").GetDecimal());

        // A flow step's moved lines carry their cost for the owner only.
        var flow = await ops.OutboundAsync(Guid.NewGuid(), "DLV-HC", null, 1, null, new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 1, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        var step = await keeper.PostJson($"/api/inventory/flows/{flow.Id}/steps", new { step = "Ship", date = "2026-11-04" }).OkJson();
        Assert.False(step.GetProperty("lines")[0].TryGetProperty("costAmount", out _));
    }

    [Fact]
    public async Task Turning_inventory_off_hides_the_operations_api_but_the_flow_reservation_scan_and_issue_contracts_keep_working()
    {
        var ops = await Ops.SetupAsync(Factory);
        var item = await ops.Inv.ItemAsync("OFF-OP", "صنف", tracking: "Batch", hasExpiry: true);
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 5m, unitCost = 2m, batchNumber = "OF-1", expiryDate = "2027-01-01" });
        var barcode = (await ops.Owner.GetAsync($"/api/inventory/items/{item}").OkJson()).GetProperty("barcodes")[0].GetProperty("barcode").GetString()!;
        await ops.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax"]);
        var owner = ops.Owner;
        await owner.GetAsync($"/api/inventory/flows?sourceType=x&sourceId={Guid.NewGuid()}").ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/inventory/transfers", new { }).ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/inventory/counts", new { }).ExpectError(403, "MODULE_DISABLED");
        await owner.GetAsync("/api/inventory/replenishment/rules").ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/inventory/scan", new { code = barcode }).ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/inventory/labels", new { }).ExpectError(403, "MODULE_DISABLED");
        await owner.GetAsync($"/api/inventory/reports/slow-moving?companyId={ops.Inv.CompanyId}").ExpectError(403, "MODULE_DISABLED");
        await owner.PostJson("/api/lists/inv.transfers/query", new { }).ExpectError(403, "MODULE_DISABLED");

        // P11–P13 run their flows, reservations, scans and issue rules whatever the plan.
        var flow = await ops.OutboundAsync(Guid.NewGuid(), "DLV-OFF", null, 1, new DateOnly(2026, 11, 2),
            new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 2, CounterPurpose = PostingPurposes.CostOfGoodsSold });
        Assert.Equal(FlowStatus.Done, flow.Status);
        await ops.ScopeAsync(async sp =>
        {
            var reserved = await sp.GetRequiredService<IStockCommitments>().ReserveAsync(new CommitmentRequest
            {
                ItemId = item, WarehouseId = ops.WarehouseId, SourceType = "test.order", SourceId = Guid.NewGuid(), SourceLineKey = "1", Quantity = 3,
            });
            Assert.Equal(3m, reserved.Quantity);
            Assert.Equal(item, (await sp.GetRequiredService<IScanResolver>().ResolveAsync(barcode))!.Item.Id);
            var plan = await sp.GetRequiredService<IIssueRules>().AllocateAsync(item, ops.WarehouseId, 2, new DateOnly(2026, 11, 3));
            Assert.Equal(("OF-1", 2m), (plan.Slices.Single().BatchNumber, plan.Slices.Single().Quantity));
            return 0;
        });
        await using var jobs = Factory.Services.CreateAsyncScope();
        Assert.Equal(0, (await jobs.ServiceProvider.GetRequiredService<ReplenishmentJob>().RunForTenantAsync(ops.Inv.Bp.Tenant.TenantId, CancellationToken.None)).Rules);
    }

    [Fact]
    public async Task Every_operations_table_and_endpoint_is_isolated_per_tenant()
    {
        var a = await Ops.SetupAsync(Factory);
        var b = await Ops.SetupAsync(Factory);
        var ownerB = b.Owner;
        var item = await a.Inv.ItemAsync("ISO-OP", "صنف معزول");
        await a.OpeningAsync(a.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 2m });
        var alex = await a.BranchAsync("ALX");
        var w2 = await a.WarehouseAsync(alex, "فرع معزول");
        var source = Guid.NewGuid();
        var flow = await a.InboundAsync(source, "GRN-ISO", null, 2, null, new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 1, UnitCost = 1, CounterPurpose = "grni" });
        var transfer = await a.TransferAsync(a.WarehouseId, w2, item, 1m, "2026-11-02");
        var request = Inv.Id(await a.Owner.PostJson("/api/inventory/transfer-requests", new
        {
            documentDate = "2026-11-02", fromWarehouseId = a.WarehouseId, toWarehouseId = w2, lines = new[] { new { itemId = item, quantity = 1m } },
        }).OkJson());
        var count = Inv.Id(await a.Owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = a.WarehouseId }).OkJson());
        var rule = Inv.Id(await a.Owner.PostJson("/api/inventory/replenishment/rules", new { warehouseId = a.WarehouseId, itemId = item, minQuantity = 50m }).OkJson());
        await a.Owner.PostJson("/api/inventory/replenishment/run", new { }).OkJson();
        var suggestion = Inv.Id((await a.Owner.PostJson("/api/lists/inv.replenishment/query", new { }).OkJson()).GetProperty("items")[0]);
        var template = Inv.Id((await a.Owner.GetAsync("/api/inventory/label-templates").OkJson())[0]);
        var order = Guid.NewGuid();
        await a.ScopeAsync(sp => sp.GetRequiredService<IStockCommitments>().ReserveAsync(new CommitmentRequest
        {
            ItemId = item, WarehouseId = a.WarehouseId, SourceType = "test.order", SourceId = order, SourceLineKey = "1", Quantity = 1,
        }));
        var barcode = (await a.Owner.GetAsync($"/api/inventory/items/{item}").OkJson()).GetProperty("barcodes")[0].GetProperty("barcode").GetString()!;

        await ownerB.GetAsync($"/api/inventory/flows/{flow.Id}").ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await ownerB.PostJson($"/api/inventory/flows/{flow.Id}/steps", new { step = "Receive", date = "2026-11-02" }).ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await ownerB.PostJson($"/api/inventory/flows/{flow.Id}/cancel", new { reason = "x", date = "2026-11-02" }).ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await ownerB.PostJson($"/api/inventory/flows/{flow.Id}/scan", new { code = barcode, step = "Receive" }).ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await ownerB.GetAsync($"/api/inventory/flows/{flow.Id}/pick-list").ExpectError(404, InventoryErrorCodes.FlowNotFound);
        Assert.Empty((await ownerB.GetAsync($"/api/inventory/flows?sourceType=test.receipt&sourceId={source}").OkJson()).EnumerateArray());
        await ownerB.GetAsync($"/api/inventory/transfers/{transfer}").ExpectError(404, "NOT_FOUND");
        await ownerB.PutJson($"/api/inventory/transfers/{transfer}", new { documentDate = "2026-11-02", fromWarehouseId = b.WarehouseId, toWarehouseId = b.WarehouseId, lines = new[] { new { itemId = item, quantity = 1m } } })
            .ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/transfers/{transfer}/receive", new { date = "2026-11-03", lines = Array.Empty<object>(), close = true }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/transfers/{transfer}/scan", new { code = barcode }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/documents/inv.transfer/{transfer}/cancel", new { reason = "x" }).ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/print/inv.transfer/{transfer}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/transfer-requests/{request}").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/transfer-requests/{request}/remaining").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/transfer-requests/{request}/transfer", new { documentDate = "2026-11-03" }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/documents/inv.transferRequest/{request}/submit").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/counts/{count}").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/counts/{count}/start").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/counts/{count}/entries", new { itemId = item, quantity = 1m }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/counts/{count}/close").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/counts/{count}/variance").ExpectError(404, "NOT_FOUND");
        await ownerB.GetAsync($"/api/print/inv.count/{count}").ExpectError(404, "NOT_FOUND");
        await ownerB.PutJson($"/api/inventory/replenishment/rules/{rule}", new { warehouseId = b.WarehouseId, itemId = item, minQuantity = 1m }).ExpectError(404, "NOT_FOUND");
        await ownerB.DeleteAsync($"/api/inventory/replenishment/rules/{rule}").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson($"/api/inventory/replenishment/suggestions/{suggestion}/dismiss").ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson("/api/inventory/replenishment/suggestions/convert", new { suggestionIds = new[] { suggestion } }).ExpectError(409, "INVALID_TRANSITION");
        await ownerB.GetAsync($"/api/inventory/label-templates/{template}").ExpectError(404, InventoryErrorCodes.InvalidLabelTemplate);
        await ownerB.DeleteAsync($"/api/inventory/label-templates/{template}").ExpectError(404, InventoryErrorCodes.InvalidLabelTemplate);
        await ownerB.PostJson("/api/inventory/labels/by-source", new { sourceType = "test.receipt", sourceId = source }).ExpectError(404, "NOT_FOUND");
        await ownerB.PostJson("/api/inventory/labels", new { lines = new[] { new { itemId = item, copies = 1 } } }).ExpectError(400, "VALIDATION_FAILED");
        await ownerB.GetAsync($"/api/inventory/availability?itemId={item}&warehouseId={a.WarehouseId}").ExpectError(404, InventoryErrorCodes.WarehouseNotFound);
        Assert.Empty((await ownerB.GetAsync($"/api/inventory/commitments?sourceType=test.order&sourceId={order}").OkJson()).EnumerateArray());
        await ownerB.PostJson("/api/inventory/scan", new { code = barcode }).ExpectError(404, InventoryErrorCodes.ScanNotFound);
        await ownerB.GetAsync($"/api/inventory/qr-payload?itemId={item}").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        await ownerB.GetAsync($"/api/inventory/reports/in-transit?companyId={a.Inv.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/reports/slow-moving?companyId={a.Inv.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/reports/stock-aging?companyId={a.Inv.CompanyId}").ExpectError(404, "COMPANY_NOT_FOUND");
        await ownerB.GetAsync($"/api/inventory/reports/traceability?itemId={item}&batchNumber=X").ExpectError(404, InventoryErrorCodes.ItemNotFound);
        foreach (var list in new[] { "inv.transfers", "inv.transferRequests", "inv.counts", "inv.flows", "inv.reorderRules", "inv.replenishment" })
        {
            Assert.Equal(0, (await ownerB.PostJson($"/api/lists/{list}/query", new { }).OkJson()).GetProperty("total").GetInt32());
        }

        var number = (await a.Owner.GetAsync($"/api/inventory/transfers/{transfer}").OkJson()).GetProperty("number").GetString()!;
        foreach (var q in new[] { number, flow.Number })
        {
            Assert.DoesNotContain((await ownerB.GetAsync($"/api/search?q={q}").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString()!.StartsWith("inv.", StringComparison.Ordinal));
        }

        // A's data is untouched.
        Assert.Equal(9m, await a.QtyAsync(item, a.Default));
    }

    [Fact]
    public async Task The_operations_follow_the_users_branches()
    {
        var ops = await Ops.SetupAsync(Factory);
        var owner = ops.Owner;
        var item = await ops.Inv.ItemAsync("BR-OP", "صنف الفروع");
        await ops.OpeningAsync(ops.WarehouseId, "2026-11-01", new { itemId = item, quantity = 10m, unitCost = 1m });
        var alex = await ops.BranchAsync("ALX");
        var w2 = await ops.WarehouseAsync(alex, "مخزن الإسكندرية");
        await ops.OpeningAsync(w2, "2026-11-01", new { itemId = item, quantity = 3m, unitCost = 1m });
        var transfer = await ops.TransferAsync(ops.WarehouseId, w2, item, 2m, "2026-11-02");
        var alexFlow = await ops.InboundAsync(Guid.NewGuid(), "GRN-ALX", null, 2, null, new FlowLineRequest { SourceLineKey = "1", ItemId = item, Quantity = 1, UnitCost = 1, CounterPurpose = "grni" },
            warehouseId: w2);
        var alexCount = Inv.Id(await owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = w2 }).OkJson());

        string[] permissions = ["inv.flows.view", "inv.flows.edit", "inv.transfers.view", "inv.transfers.post", "inv.counts.view", "inv.counts.edit", "inv.warehouses.view", "inv.items.view"];
        var role = Inv.Id(await owner.PostJson("/api/roles", new { nameAr = "أمين القاهرة", nameEn = "Cairo keeper", requiresTwoFactor = false, permissions }).OkJson());
        using var clerk = await ops.Inv.InviteAsync(role, new { allBranches = false, branchIds = new[] { ops.Inv.BranchId }, ownCustomersOnly = false });
        await clerk.GetAsync($"/api/inventory/flows/{alexFlow.Id}").ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await clerk.PostJson($"/api/inventory/flows/{alexFlow.Id}/steps", new { step = "Receive", date = "2026-11-03" }).ExpectError(404, InventoryErrorCodes.FlowNotFound);
        await clerk.GetAsync($"/api/inventory/counts/{alexCount}").ExpectError(404, "NOT_FOUND");

        // The shipping side sees its transfer; receiving it is the other branch's.
        Assert.Equal(transfer, Inv.Id(await clerk.GetAsync($"/api/inventory/transfers/{transfer}").OkJson()));
        var lineId = (await owner.GetAsync($"/api/inventory/transfers/{transfer}").OkJson()).GetProperty("lines")[0].GetProperty("id").GetGuid();
        await clerk.PostJson($"/api/inventory/transfers/{transfer}/receive", new { date = "2026-11-03", lines = new[] { new { lineId, quantity = 1m } } }).ExpectError(404, "NOT_FOUND");
        Assert.Equal(0, (await clerk.PostJson("/api/lists/inv.flows/query", new { }).OkJson()).GetProperty("total").GetInt32());
        Assert.Equal(0, (await clerk.PostJson("/api/lists/inv.counts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await clerk.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = w2 }).ExpectError(403, "PERMISSION_DENIED");
        await owner.PostJson($"/api/inventory/transfers/{transfer}/receive", new { date = "2026-11-03", lines = new[] { new { lineId, quantity = 2m } }, close = true }).OkJson();
    }

    [Fact]
    public async Task A_100_line_flow_step_and_a_100_line_count_adjustment_post_within_the_budget()
    {
        var ops = await Ops.SetupAsync(Factory);
        var items = new List<Guid>();
        for (var i = 0; i < 100; i++)
        {
            items.Add(await ops.Inv.ItemAsync($"PF-{i:000}", $"صنف {i}"));
        }

        var warm = await ops.InboundAsync(Guid.NewGuid(), "GRN-WARM", null, 1, new DateOnly(2026, 11, 1),
            new FlowLineRequest { SourceLineKey = "w", ItemId = items[0], Quantity = 1, UnitCost = 1, CounterPurpose = "grni" });
        Assert.Equal(FlowStatus.Done, warm.Status);
        var flow = await ops.InboundAsync(Guid.NewGuid(), "GRN-100", null, 1, null,
            items.Select((id, i) => new FlowLineRequest { SourceLineKey = $"L{i}", ItemId = id, Quantity = 10 + i, UnitCost = 2, CounterPurpose = "grni" }).ToArray());
        var watch = System.Diagnostics.Stopwatch.StartNew();
        await ops.StepAsync(flow.Id, new { step = "Receive", date = "2026-11-02" });
        var receiveTime = watch.Elapsed;

        var count = Inv.Id(await ops.Owner.PostJson("/api/inventory/counts", new { documentDate = "2026-11-03", warehouseId = ops.WarehouseId, uncountedAsZero = true }).OkJson());
        await ops.Owner.PostJson($"/api/inventory/counts/{count}/start").OkJson();
        await ops.Owner.PostJson($"/api/inventory/counts/{count}/close").OkJson(); // nothing counted: every line is short
        watch.Restart();
        await ops.Owner.PostJson($"/api/documents/inv.count/{count}/post").OkJson();
        var countTime = watch.Elapsed;
        Assert.True(receiveTime < TimeSpan.FromSeconds(5), $"Receiving 100 lines took {receiveTime.TotalMilliseconds:0} ms.");
        Assert.True(countTime < TimeSpan.FromSeconds(5), $"Posting a 100-line count took {countTime.TotalMilliseconds:0} ms.");
        await ops.Inv.AssertReconciledAsync(Later, 0m);
    }
}

/// <summary>A tenant with its warehouse, and the helpers the P10 tests drive the API and the contracts with.</summary>
internal sealed record Ops(Inv Inv)
{
    public HttpClient Owner => Inv.Owner;
    public Guid WarehouseId => Inv.WarehouseId;
    public Guid Default { get; private init; }

    public static async Task<Ops> SetupAsync(ApiFactory factory)
    {
        var inv = await Inv.SetupAsync(factory);
        var ops = new Ops(inv);
        return ops with { Default = (await ops.LocationsAsync(inv.WarehouseId))["Default"] };
    }

    public async Task<T> ScopeAsync<T>(Func<IServiceProvider, Task<T>> work)
    {
        await using var scope = await Inv.Bp.Gl.ScopeAsync();
        return await work(scope.ServiceProvider);
    }

    public async Task<Dictionary<string, Guid>> LocationsAsync(Guid warehouseId) =>
        (await Owner.GetAsync($"/api/inventory/warehouses/{warehouseId}").OkJson()).GetProperty("locations").EnumerateArray()
        .GroupBy(l => l.GetProperty("kind").GetString()!).ToDictionary(g => g.Key, g => g.First().GetProperty("id").GetGuid());

    public async Task<Guid> DefaultOfAsync(Guid warehouseId) => (await LocationsAsync(warehouseId))["Default"];

    public async Task<Guid> BinAsync(Guid warehouseId, string code) =>
        Inv.Id(await Owner.PostJson($"/api/inventory/warehouses/{warehouseId}/locations", new { code, nameAr = "خانة " + code }).OkJson());

    public async Task StepsAsync(Guid warehouseId, int receipt, int delivery)
    {
        var w = await Owner.GetAsync($"/api/inventory/warehouses/{warehouseId}").OkJson();
        await Owner.PutJson($"/api/inventory/warehouses/{warehouseId}", new
        {
            nameAr = w.GetProperty("nameAr").GetString(), branchId = w.GetProperty("branchId").GetGuid(), usesBins = true, receiptSteps = receipt, deliverySteps = delivery,
        }).OkJson();
    }

    public async Task<Guid> BranchAsync(string code) =>
        Inv.Id(await Owner.PostJson("/api/branches", new { companyId = Inv.CompanyId, code, nameAr = "فرع " + code, nameEn = "Branch " + code }).OkJson());

    public async Task<Guid> WarehouseAsync(Guid branchId, string name) =>
        Inv.Id(await Owner.PostJson("/api/inventory/warehouses", new { nameAr = name, branchId }).OkJson());

    public Task OpeningAsync(Guid warehouseId, string date, params object[] lines) =>
        Inv.PostDocumentAsync("openings", "inv.opening", new { documentDate = date, warehouseId, lines });

    public async Task<decimal> QtyAsync(Guid item, Guid location, string? batch = null) =>
        (await Owner.GetAsync($"/api/inventory/items/{item}/stock").OkJson()).EnumerateArray()
        .Where(b => b.GetProperty("locationId").GetGuid() == location && (batch is null || b.GetProperty("batchNumber").GetString() == batch))
        .Sum(b => b.GetProperty("quantity").GetDecimal());

    public Task<FlowInfo> InboundAsync(Guid sourceId, string number, Guid? partner, int? steps, DateOnly? completeOn, params FlowLineRequest[] lines) =>
        InboundAsync(sourceId, number, partner, steps, completeOn, lines, WarehouseId);

    public Task<FlowInfo> InboundAsync(Guid sourceId, string number, Guid? partner, int? steps, DateOnly? completeOn, FlowLineRequest line, Guid warehouseId) =>
        InboundAsync(sourceId, number, partner, steps, completeOn, [line], warehouseId);

    private Task<FlowInfo> InboundAsync(Guid sourceId, string number, Guid? partner, int? steps, DateOnly? completeOn, FlowLineRequest[] lines, Guid warehouseId) =>
        ScopeAsync(sp => sp.GetRequiredService<IWarehouseFlows>().CreateInboundAsync(new FlowRequest
        {
            WarehouseId = warehouseId, SourceType = "test.receipt", SourceId = sourceId, SourceNumber = number, PartnerId = partner, Steps = steps, CompleteOn = completeOn, Lines = lines,
        }));

    public Task<FlowInfo> OutboundAsync(Guid sourceId, string number, Guid? partner, int? steps, DateOnly? completeOn, params FlowLineRequest[] lines) =>
        ScopeAsync(sp => sp.GetRequiredService<IWarehouseFlows>().CreateOutboundAsync(new FlowRequest
        {
            WarehouseId = WarehouseId, SourceType = "test.delivery", SourceId = sourceId, SourceNumber = number, PartnerId = partner, Steps = steps, CompleteOn = completeOn, Lines = lines,
        }));

    public Task<JsonElement> StepAsync(Guid flowId, object body) => Owner.PostJson($"/api/inventory/flows/{flowId}/steps", body).OkJson();

    /// <summary>Creates and posts a transfer of one line; returns its id.</summary>
    public async Task<Guid> TransferAsync(Guid from, Guid to, Guid item, decimal quantity, string date = "2026-11-02", string? batch = null)
    {
        var id = Inv.Id(await Owner.PostJson("/api/inventory/transfers", new
        {
            documentDate = date, fromWarehouseId = from, toWarehouseId = to, lines = new[] { new { itemId = item, quantity, batchNumber = batch } },
        }).OkJson());
        await Owner.PostJson($"/api/documents/inv.transfer/{id}/post").OkJson();
        return id;
    }

    /// <summary>An account's balance in one branch (the branch dimension of the ledger lines).</summary>
    public async Task AssertBranchAsync(string accountCode, Guid branchId, decimal expected)
    {
        var balance = await ScopeAsync(sp => sp.GetRequiredService<IGeneralLedger>().BalanceAsync(Inv.CompanyId, Inv.Bp.Account(accountCode), new DateOnly(2099, 12, 31), branchId));
        Assert.True(expected == balance.BalanceBase, $"{accountCode} in branch {branchId}: expected {expected}, got {balance.BalanceBase}");
    }
}

internal static class OperationsTestExtensions
{
    public static (string?, string?, decimal) Triple(this JsonElement e, string a, string b, string c) =>
        (e.GetProperty(a).GetString(), e.GetProperty(b).GetString(), e.GetProperty(c).GetDecimal());

    public static async Task EnsureNoContentOrOk(this Task<HttpResponseMessage> call) => await (await call).EnsureOk();

    /// <summary>Moves the tenant to a plan of these modules only (the platform admin's API).</summary>
    public static async Task SwitchPlanAsync(this Inv inv, ApiFactory factory, string[] modules)
    {
        var email = $"admin-{Guid.NewGuid():N}@makhazin.test";
        await using var scope = factory.Services.CreateAsyncScope();
        var (_, password) = await scope.ServiceProvider.GetRequiredService<Makhazin.Modules.Identity.PlatformAdminSeeder>().SeedAsync(email, "Platform Admin", reset: false);
        using var admin = await factory.LoginAsync(email, password);
        var planKey = $"p-{Guid.NewGuid():N}"[..12];
        await admin.PostJson("/api/platform/plans", new
        {
            key = planKey, nameAr = "خطة", nameEn = "Plan", maxUsers = 5, maxAttachmentMb = 10, storageQuotaMb = 100, trialDays = 0, isPublic = false, isActive = true, sortOrder = 50, modules,
        }).OkJson();
        await admin.PutJson($"/api/platform/tenants/{inv.Bp.Tenant.TenantId}/subscription", new { planKey, status = "Active", addOnModules = Array.Empty<string>() }).OkJsonOrEmpty();
    }
}
