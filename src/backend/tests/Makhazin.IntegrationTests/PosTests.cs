using System.Diagnostics;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Xunit.Abstractions;

namespace Makhazin.IntegrationTests;

/// <summary>
/// P13 on real SQL Server (ADR 0015). The exit criteria: 32 sales made offline on two devices of one terminal synced in concurrent, repeated and
/// reordered batches with no duplicate number and every ledger in step; a shift that closes short with a float, cash, card and split sales, a
/// cash return through a supervisor, cash in and out — in both ledger modes; the negative-stock report after an offline sync. Then returns,
/// discount and payout limits, revoked and trusted devices, the cashier's own shifts and branch scope, scale labels, e-receipts and the outbox,
/// the delta cursor, module gating, tenant isolation, concurrent opens and the time budgets.
/// </summary>
[Collection(ApiCollection.Name)]
public sealed class PosTests(ApiHostFixture host, ITestOutputHelper output)
{
    private ApiFactory Factory => host.Factory;

    // Chart codes of the Egyptian template.
    private const string MainCash = "120101";
    private const string Till = "120110";
    private const string CardClearing = "120291";
    private const string Inventory = "120401";
    private const string OutputVat = "220301";
    private const string Sales = "410101";
    private const string SalesReturns = "410102";
    private const string Cogs = "510101";
    private const string Petty = "520209";
    private const string CashDifferences = "540103";
    private const string Later = "2026-12-31";

    // ---------------------------------------------------------------------------------------------
    // Exit criteria
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Thirty_two_offline_sales_on_two_devices_sync_with_no_duplicate_number_once_each_and_the_ledgers_and_shift_totals_add_up()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m, 1_000m, 6m);
        var milk = await pos.ItemAsync("MILK", 22.8m, 1_000m, 12m);
        var (_, _, cashierA) = await pos.UserAsync(SystemRoles.Cashier);
        var (_, _, cashierB) = await pos.UserAsync(SystemRoles.Cashier);
        var a = await pos.TillAsync(cashierA, "Till A");
        var b = await pos.TillAsync(cashierB, "Till B");
        Assert.Equal(("T01-01", "T01-02"), (a.Code, b.Code));
        await a.BootstrapAsync();
        await b.BootstrapAsync();

        // Offline, each device opens its shift and makes 16 sales: a third paid card + cash, some paid with change, every other one with milk.
        List<SyncItem> Day(Till till)
        {
            var items = new List<SyncItem> { till.Open(0) };
            for (var i = 1; i <= 16; i++)
            {
                var lines = new List<(Guid, decimal)> { (bread, 1 + i % 3) };
                if (i % 2 == 0)
                {
                    lines.Add((milk, 1));
                }

                Func<decimal, IReadOnlyList<TenderItem>> tenders = i % 3 == 0 ? t => [new TenderItem("card", 10m), new TenderItem("cash", t - 10m)]
                    : i % 5 == 0 ? t => [new TenderItem("cash", Math.Ceiling(t / 50m) * 50m)]
                    : t => [new TenderItem("cash", t)];
                items.Add(till.Sale(lines, tenders).Item);
            }

            return items;
        }

        var dayA = Day(a);
        var dayB = Day(b);
        var sales = dayA.Concat(dayB).Where(i => i.Sale is not null).Select(i => i.Sale!).ToList();
        Assert.Equal(32, sales.Count);

        // The two devices sync at once.
        var watch = Stopwatch.StartNew();
        var first = await Task.WhenAll(a.SyncAsync([.. dayA.Take(9)]), b.SyncAsync([.. dayB.Take(9)]));
        var firstTime = watch.Elapsed;
        Assert.All(first.SelectMany(r => r.Results), r => r.Accepted());

        // A resend of the same batch changes nothing and replays the results.
        var resend = await a.SyncAsync([.. dayA.Take(9)]);
        Assert.All(resend.Results, r => Assert.Equal(PosItemStatus.Duplicate, r.Status));
        Assert.Equal(first[0].Results.Select(r => r.Number()), resend.Results.Select(r => r.Number()));

        // The same batch sent twice at once, and the rest of A's day in reverse order (the server puts it back in order).
        var restB = dayB.Skip(9).OrderBy(i => i.ClientId).ToArray();
        var twice = await Task.WhenAll(b.SyncAsync(restB), b.SyncAsync(restB), a.SyncAsync([.. dayA.Skip(9).Reverse()]));
        foreach (var item in restB)
        {
            var outcomes = twice.Take(2).Select(r => r.Results.Single(x => x.ClientId == item.ClientId).Status).ToList();
            Assert.Contains(PosItemStatus.Accepted, outcomes);
            Assert.True(outcomes.All(s => s is PosItemStatus.Accepted or PosItemStatus.Duplicate), string.Join(",", outcomes));
            Assert.Single(outcomes, s => s == PosItemStatus.Accepted);
        }

        Assert.All(twice[2].Results, r => r.Accepted());
        output.WriteLine($"Two devices syncing 9 items each at once took {firstTime.TotalMilliseconds:0} ms.");

        // Every receipt posted once, under the device's own number; no number twice.
        var receipts = await pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().Receipts.AsNoTracking().ToListAsync());
        var invoices = await pos.ScopeAsync(sp => sp.GetRequiredService<SalesDbContext>().Invoices.AsNoTracking().Where(i => i.TypeKey == SalesDocumentTypes.PosSale).ToListAsync());
        Assert.Equal(32, receipts.Count);
        Assert.Equal(32, invoices.Count);
        Assert.Equal(32, invoices.Select(i => i.Number).Distinct().Count());
        Assert.Equal(sales.Select(s => s.Number).Order(), invoices.Select(i => i.Number!).Order());
        Assert.Equal(Enumerable.Range(1, 16).Select(n => DeviceNumbering.Format("T01-01", PosNumberKind.Receipt, n)),
            receipts.Where(r => r.DeviceId == a.DeviceId).Select(r => r.Number).Order());
        Assert.All(receipts, r => Assert.Null(r.Flags));

        // Stock, tax, GL.
        var breadSold = sales.Sum(s => s.Lines.Where(l => l.ItemId == bread).Sum(l => l.Quantity));
        var milkSold = sales.Sum(s => s.Lines.Where(l => l.ItemId == milk).Sum(l => l.Quantity));
        var total = sales.Sum(s => s.Total);
        var card = sales.Sum(s => s.Tenders.Where(t => t.MethodKey == "card").Sum(t => t.Amount));
        Assert.Equal(total, breadSold * 11.4m + milkSold * 22.8m);
        Assert.Equal(1_000m - breadSold, await pos.Sa.Inv.OnHandAsync(bread));
        Assert.Equal(1_000m - milkSold, await pos.Sa.Inv.OnHandAsync(milk));
        await pos.AssertBalancesAsync(Later, (Sales, -(breadSold * 10m + milkSold * 20m)), (OutputVat, -(breadSold * 1.4m + milkSold * 2.8m)), (Till, total - card),
            (CardClearing, card), (Cogs, breadSold * 6m + milkSold * 12m), (Inventory, 1_000m * 6m + 1_000m * 12m - breadSold * 6m - milkSold * 12m));
        var taxRows = await pos.ScopeAsync(async sp =>
        {
            var ledger = sp.GetRequiredService<ITaxLedger>();
            var rows = new List<TaxEntryInfo>();
            foreach (var r in receipts)
            {
                rows.AddRange(await ledger.ForSourceAsync(SalesDocumentTypes.PosSale, r.Id));
            }

            return rows;
        });
        Assert.Equal((32, breadSold * 1.4m + milkSold * 2.8m), (taxRows.Count, taxRows.Sum(t => t.TaxAmount)));
        Assert.All(taxRows, t => Assert.Equal(TaxDocumentKind.SimplifiedInvoice, t.Kind));

        // The per-shift totals (X report) and the close of both shifts at the expected amounts.
        foreach (var till in new[] { a, b })
        {
            var mine = sales.Where(s => s.ShiftId == till.ShiftId).ToList();
            var x = await till.Http.GetAsync($"/api/pos/shifts/{till.ShiftId}/report").OkJson();
            Assert.Equal(("X", 16, mine.Sum(s => s.Total)), (x.GetProperty("kind").GetString(), x.GetProperty("totals").GetProperty("sales").GetInt32(),
                x.GetProperty("totals").GetProperty("salesTotal").GetDecimal()));
            var cardTotal = mine.Sum(s => s.Tenders.Where(t => t.MethodKey == "card").Sum(t => t.Amount));
            var close = await till.SyncOneAsync(till.Close(("cash", mine.Sum(s => s.Total) - cardTotal), ("card", cardTotal)));
            close.Accepted();
            Assert.Equal((PosShiftStatus.Closed, 0m), (close.Data<ShiftCloseResultData>().Status, close.Data<ShiftCloseResultData>().CashVariance));
            var device = await pos.Owner.GetAsync($"/api/pos/devices/{till.DeviceId}").OkJson();
            Assert.Equal((16, 0), (device.GetProperty("device").GetProperty("lastReceiptSeq").GetInt32(), device.GetProperty("receiptGaps").GetArrayLength()));
            Assert.Equal(17, device.GetProperty("numbers").GetProperty("nextReceipt").GetInt32());
        }

        await pos.AssertBalancesAsync(Later, (CashDifferences, 0m));
        await pos.Sa.Inv.AssertReconciledAsync(Later, null);
    }

    [Theory]
    [InlineData("PerReceipt")]
    [InlineData("PerShift")]
    public async Task A_shift_with_a_float_cash_card_and_split_sales_a_cash_return_cash_in_and_out_closes_short_and_balances(string glMode)
    {
        var pos = await PosFx.SetupAsync(Factory, glMode: glMode, tillFloat: 500m);
        var bread = await pos.ItemAsync("BREAD", 11.4m, 100m, 6m);
        var milk = await pos.ItemAsync("MILK", 22.8m, 100m, 12m);
        var (cashierId, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var (supervisorId, _, supervisor) = await pos.UserAsync(SystemRoles.BranchManager);
        await supervisor.PutJson("/api/pos/pin", new { pin = "2468" }).OkJsonOrEmpty();
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();

        var open = await till.SyncOneAsync(till.Open(500m));
        open.Accepted();
        Assert.Equal(glMode, open.Data<ShiftOpenResultData>().GlMode.ToString());
        var (cashSale, cashTotal) = till.Sale([(bread, 10m)], t => [new TenderItem("cash", 200m)]);
        var (cardSale, cardTotal) = till.Sale([(milk, 10m)], t => [new TenderItem("card", t)]);
        var (splitSale, splitTotal) = till.Sale([(bread, 10m)], t => [new TenderItem("card", 64m), new TenderItem("cash", 50m)]);
        Assert.Equal((114m, 228m, 114m), (cashTotal, cardTotal, splitTotal));
        var sold = await till.SyncAsync(cashSale, cardSale, splitSale);
        Assert.All(sold.Results, r => r.Accepted());
        Assert.Equal((114m, 200m, 86m), (sold.Results[0].Data<SaleResultData>().Paid, sold.Results[0].Data<SaleResultData>().Tendered,
            sold.Results[0].Data<SaleResultData>().Change));

        // A cash return of 5 loaves of the first sale: the cashier has no return permission, the supervisor approves with the PIN.
        var back = await till.SyncOneAsync(till.Return(cashSale.ClientId, [(1, 5m)], 57m, offline: false, approval: PosTestExtensions.Pin(supervisorId, "2468")));
        back.Accepted(PosFlags.ReturnWithoutPermission, PosFlags.Overridden);
        Assert.Equal((57m, 57m), (back.Data<ReturnResultData>().Total, back.Data<ReturnResultData>().Refunded));
        var cash = await till.SyncAsync(till.Cash(PosCashDirection.In, pos.ReasonIn, 100m), till.Cash(PosCashDirection.Out, pos.ReasonOut, 30m));
        Assert.All(cash.Results, r => r.Accepted());

        if (glMode == "PerShift")
        {
            // Nothing reached the sales, tax or cash accounts yet: the goods and their cost did.
            await pos.AssertBalancesAsync(Later, (Sales, 0m), (OutputVat, 0m), (Till, 500m), (CardClearing, 0m), (MainCash, 5_000m), (Cogs, 210m));
            Assert.All(sold.Results, r => Assert.True(r.Data<SaleResultData>().JournalDeferred));
        }
        else
        {
            await pos.AssertBalancesAsync(Later, (Sales, -400m), (SalesReturns, 50m), (OutputVat, -49m), (Till, 677m), (CardClearing, 292m), (MainCash, 4_900m));
        }

        // The X report mid-shift, then the close: 672 counted against 677 expected, short by 5.
        var x = await cashier.GetAsync($"/api/pos/shifts/{till.ShiftId}/report").OkJson();
        Assert.Equal(("X", 677m), (x.GetProperty("kind").GetString(), x.GetProperty("totals").GetProperty("methods").EnumerateArray()
            .Single(m => m.GetProperty("methodKey").GetString() == "cash").GetProperty("expected").GetDecimal()));
        var close = await till.SyncOneAsync(till.Close(("cash", 672m), ("card", 292m)));
        close.Accepted();
        var closed = close.Data<ShiftCloseResultData>();
        Assert.Equal((PosShiftStatus.Closed, 677m, 672m, -5m), (closed.Status, closed.CashExpected, closed.CashCounted, closed.CashVariance));

        // The Z report.
        var z = await cashier.GetAsync($"/api/pos/shifts/{till.ShiftId}/report").OkJson();
        var totals = z.GetProperty("totals");
        Assert.Equal("Z", z.GetProperty("kind").GetString());
        Assert.Equal((3, 1, 456m, 57m, 399m, 56m, 7m, 100m, 30m), (totals.GetProperty("sales").GetInt32(), totals.GetProperty("returns").GetInt32(),
            totals.GetProperty("salesTotal").GetDecimal(), totals.GetProperty("returnsTotal").GetDecimal(), totals.GetProperty("netTotal").GetDecimal(),
            totals.GetProperty("salesTax").GetDecimal(), totals.GetProperty("returnsTax").GetDecimal(), totals.GetProperty("cashIn").GetDecimal(),
            totals.GetProperty("cashOut").GetDecimal()));
        var methods = totals.GetProperty("methods").EnumerateArray().ToDictionary(m => m.GetProperty("methodKey").GetString()!);
        Assert.Equal((500m, 164m, 57m, 677m, 672m, -5m), (methods["cash"].GetProperty("float").GetDecimal(), methods["cash"].GetProperty("sales").GetDecimal(),
            methods["cash"].GetProperty("refunds").GetDecimal(), methods["cash"].GetProperty("expected").GetDecimal(), methods["cash"].GetProperty("counted").GetDecimal(),
            methods["cash"].GetProperty("variance").GetDecimal()));
        Assert.Equal((292m, 0m), (methods["card"].GetProperty("expected").GetDecimal(), methods["card"].GetProperty("variance").GetDecimal()));
        Assert.Equal(1, totals.GetProperty("overrides").GetInt32());
        var top = z.GetProperty("topItems").EnumerateArray().ToList();
        Assert.Equal([("MILK", 10m, 200m), ("BREAD", 15m, 150m)], top.Select(t => (t.GetProperty("code").GetString(), t.GetProperty("quantity").GetDecimal(),
            t.GetProperty("netAmount").GetDecimal())));
        Assert.Equal(-5m, (await cashier.GetAsync($"/api/pos/shifts/{till.ShiftId}").OkJson()).GetProperty("cashVariance").GetDecimal());

        // The general ledger: the same whatever the mode.
        await pos.AssertBalancesAsync(Later, (Till, 672m), (CardClearing, 292m), (MainCash, 4_900m), (Sales, -400m), (SalesReturns, 50m), (OutputVat, -49m),
            (CashDifferences, 5m), (Petty, 30m), (Cogs, 210m), (Inventory, 600m + 1_200m - 210m));
        await pos.Sa.Inv.AssertReconciledAsync(Later, 600m + 1_200m - 210m);
        var shiftEntries = await pos.ScopeAsync(sp => sp.GetRequiredService<IGeneralLedger>().EntriesForSourceAsync(PosSourceTypes.Shift, till.ShiftId));
        var taxRows = await pos.ScopeAsync(sp => sp.GetRequiredService<ITaxLedger>().ForSourceAsync(PosSourceTypes.Shift, till.ShiftId));
        if (glMode == "PerShift")
        {
            Assert.Equal(["close", "returns:20261120", "sales:20261120"], shiftEntries.Select(e => e.Step).Order());
            Assert.Equal((4, 56m - 7m), (taxRows.Count, taxRows.Sum(t => t.TaxAmount)));
            var receipts = await pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().Receipts.AsNoTracking().ToListAsync());
            Assert.All(receipts, r => Assert.False(r.JournalDeferred));
            Assert.Empty(await pos.ScopeAsync(sp => sp.GetRequiredService<IGeneralLedger>().EntriesForSourceAsync(SalesDocumentTypes.PosSale, cashSale.ClientId))
                .ContinueWith(t => t.Result.Where(e => e.Step == "").ToList()));
            await pos.Owner.PostJson($"/api/documents/sa.posSale/{cashSale.ClientId}/cancel", new { reason = "x" }).ExpectError(409, SalesErrorCodes.PosSummarized);
        }
        else
        {
            Assert.Equal(["close"], shiftEntries.Select(e => e.Step));
            Assert.Empty(taxRows);
        }

        // The shift-closed event, the 80 mm Z print and its export.
        var events = await pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == typeof(PosShiftClosed).FullName).ToListAsync());
        var closedEvent = JsonSerializer.Deserialize<PosShiftClosed>(Assert.Single(events).Payload, OutboxExtensions.Json)!;
        Assert.Equal((till.ShiftId, cashierId, 3, 1, -5m), (closedEvent.ShiftId, closedEvent.CashierId, closedEvent.Sales, closedEvent.Returns, closedEvent.CashVariance));
        var print = await cashier.GetAsync($"/api/pos/shifts/{till.ShiftId}/report/print");
        await print.EnsureOk();
        Assert.Equal("application/pdf", print.Content.Headers.ContentType?.MediaType);
        await (await pos.Owner.GetAsync($"/api/pos/shifts/{till.ShiftId}/report/export?format=xlsx&lang=en")).EnsureOk();
    }

    [Fact]
    public async Task Offline_sales_that_take_an_item_below_zero_post_and_show_on_the_negative_stock_report()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var scarce = await pos.ItemAsync("SCARCE", 11.4m, 2m, 6m);
        var plenty = await pos.ItemAsync("PLENTY", 11.4m, 100m, 6m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(0));

        // Online the stock refuses (the company does not sell below zero); offline the sales happened and are posted.
        var (online, _) = till.Sale([(scarce, 3m)], offline: false);
        (await till.SyncOneAsync(online)).Is(PosItemStatus.Refused, InventoryErrorCodes.NegativeStock);
        var (first, _) = till.Sale([(scarce, 3m), (plenty, 1m)]);
        var (second, _) = till.Sale([(scarce, 1m)]);
        var synced = await till.SyncAsync(first, second);
        synced.Results[0].Accepted(PosFlags.NegativeStock);
        synced.Results[1].Accepted(PosFlags.NegativeStock);
        Assert.Equal(1, synced.Results[0].Data<SaleResultData>().NegativeStockItems);
        Assert.Equal(-2m, await pos.Sa.Inv.OnHandAsync(scarce));

        // The report: the item, its device, shift, receipts and the quantity that was not there; the stock now.
        var report = await pos.Owner.GetAsync($"/api/pos/reports/negative-stock?companyId={pos.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson();
        var rows = report.GetProperty("rows").EnumerateArray().ToList();
        Assert.Equal(2, rows.Count);
        Assert.All(rows, r => Assert.Equal(("SCARCE", "T01-01", true), (r.GetProperty("itemCode").GetString(), r.GetProperty("deviceCode").GetString(),
            r.GetProperty("offline").GetBoolean())));
        Assert.Equal([(first.Sale!.Number, 3m, -1m, 1m), (second.Sale!.Number, 1m, -2m, 1m)], rows.Select(r => (r.GetProperty("receiptNumber").GetString()!,
            r.GetProperty("quantity").GetDecimal(), r.GetProperty("onHandAfter").GetDecimal(), r.GetProperty("shortQuantity").GetDecimal())));
        Assert.All(rows, r => Assert.StartsWith("T01-01-S", r.GetProperty("shiftNumber").GetString()));
        var item = Assert.Single(report.GetProperty("items").EnumerateArray());
        Assert.Equal((2, 2m, -2m), (item.GetProperty("receipts").GetInt32(), item.GetProperty("shortQuantity").GetDecimal(), item.GetProperty("onHandNow").GetDecimal()));
        await (await pos.Owner.GetAsync($"/api/pos/reports/negative-stock/export?companyId={pos.CompanyId}&from=2026-11-01&to=2026-11-30&format=pdf")).EnsureOk();

        // Stock that arrives later resolves the cost (P9); the report keeps what happened.
        await pos.Sa.Ops.OpeningAsync(pos.WarehouseId, "2026-11-21", new { itemId = scarce, quantity = 10m, unitCost = 6m });
        Assert.Equal(8m, await pos.Sa.Inv.OnHandAsync(scarce));
        Assert.Equal(8m, Assert.Single((await pos.Owner.GetAsync($"/api/pos/reports/negative-stock?companyId={pos.CompanyId}&from=2026-11-01&to=2026-11-30").OkJson())
            .GetProperty("items").EnumerateArray()).GetProperty("onHandNow").GetDecimal());
        await pos.Sa.Inv.AssertReconciledAsync(Later, null);
    }

    // ---------------------------------------------------------------------------------------------
    // Returns, discounts, payouts
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_return_names_its_receipt_stays_within_what_is_left_and_needs_the_permission_or_a_supervisor()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var milk = await pos.ItemAsync("MILK", 22.8m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var (supervisorId, _, supervisor) = await pos.UserAsync(SystemRoles.BranchManager);
        await supervisor.PutJson("/api/pos/pin", new { pin = "1357" }).OkJsonOrEmpty();
        await cashier.PutJson("/api/pos/pin", new { pin = "1111" }).ExpectError(403, "PERMISSION_DENIED");
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(0));
        var (sale, total) = till.Sale([(bread, 3m), (milk, 1m)]);
        (await till.SyncOneAsync(sale)).Accepted();
        Assert.Equal(57m, total);

        // Online: refused without the supervisor, refused with a wrong PIN, accepted with the right one.
        (await till.SyncOneAsync(till.Return(sale.ClientId, [(1, 1m)], 11.4m, offline: false))).Is(PosItemStatus.Refused, PosErrorCodes.ReturnNotAllowed);
        (await till.SyncOneAsync(till.Return(sale.ClientId, [(1, 1m)], 11.4m, offline: false, approval: PosTestExtensions.Pin(supervisorId, "0000"))))
            .Is(PosItemStatus.Refused, PosErrorCodes.OverrideInvalid);
        var approved = await till.SyncOneAsync(till.Return(sale.ClientId, [(1, 1m)], 11.4m, offline: false, approval: PosTestExtensions.Pin(supervisorId, "1357")));
        approved.Accepted(PosFlags.ReturnWithoutPermission, PosFlags.Overridden);
        var verify = await till.Http.PostJson("/api/pos/device/supervisor/verify", new { supervisorId, pin = "1357", action = "return" }).OkJson();
        Assert.True(verify.GetProperty("valid").GetBoolean());

        // The receipt knows what is left: 2 loaves and the milk; more than that cannot come back.
        var lookup = await till.Http.GetAsync($"/api/pos/device/receipts/lookup?number={sale.Sale!.Number}").OkJson();
        Assert.Equal([2m, 1m], lookup.GetProperty("lines").EnumerateArray().Select(l => l.GetProperty("remaining").GetDecimal()));
        (await till.SyncOneAsync(till.Return(sale.ClientId, [(1, 3m)], 34.2m, approval: PosTestExtensions.Pin(supervisorId, "1357"))))
            .Is(PosItemStatus.Rejected, SalesErrorCodes.ReturnExceedsInvoiced);

        // Offline the return happened: posted and flagged, without a valid approval.
        var offline = await till.SyncOneAsync(till.Return(sale.ClientId, [(2, 1m)], 22.8m));
        offline.Accepted(PosFlags.ReturnWithoutPermission);
        var receipt = await pos.Owner.GetAsync($"/api/pos/receipts/{offline.Data<ReturnResultData>().ReceiptId}").OkJson();
        Assert.Equal((sale.ClientId, "Return", 22.8m), (receipt.GetProperty("originalReceiptId").GetGuid(), receipt.GetProperty("kind").GetString(),
            receipt.GetProperty("total").GetDecimal()));
        var note = await pos.Owner.GetAsync($"/api/sales/credit-notes/{receipt.GetProperty("creditNoteId").GetGuid()}").OkJson();
        Assert.Equal(("Posted", 22.8m), (note.GetProperty("status").GetString(), note.GetProperty("refunds")[0].GetProperty("amount").GetDecimal()));

        // A cashier given the permission returns alone.
        var role = await pos.Owner.GetAsync($"/api/roles/{pos.Roles[SystemRoles.Cashier]}").OkJson();
        var permissions = role.GetProperty("permissions").EnumerateArray().Select(p => p.GetString()!).Append("pos.returns.create").ToArray();
        await pos.Owner.PutJson($"/api/roles/{pos.Roles[SystemRoles.Cashier]}", new
        {
            nameAr = role.GetProperty("nameAr").GetString(), nameEn = role.GetProperty("nameEn").GetString(), requiresTwoFactor = false, permissions,
        }).OkJson();
        (await till.SyncOneAsync(till.Return(sale.ClientId, [(1, 1m)], 11.4m, offline: false))).Accepted();
        await pos.AssertBalancesAsync(Later, (Till, 57m - 11.4m - 22.8m - 11.4m), (SalesReturns, 10m + 20m + 10m));
        Assert.Equal(1_000m - 3m + 2m, await pos.Sa.Inv.OnHandAsync(bread));
    }

    [Fact]
    public async Task A_discount_above_the_cashiers_limit_is_refused_online_passed_by_a_supervisor_and_flagged_offline()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 100m);
        await pos.LimitsAsync(SystemRoles.Cashier, discount: 10m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var (supervisorId, _, supervisor) = await pos.UserAsync(SystemRoles.BranchManager);
        await supervisor.PutJson("/api/pos/pin", new { pin = "9753" }).OkJsonOrEmpty();
        var till = await pos.TillAsync(cashier);
        var snapshot = await till.BootstrapAsync();
        Assert.Equal((10m, false), (snapshot.Cashier!.MaxDiscountPercent, snapshot.Cashier.CanReturn));
        Assert.Contains(snapshot.Supervisors!, s => s.UserId == supervisorId);
        await till.SyncOneAsync(till.Open(0));

        (await till.SyncOneAsync(till.Sale([(bread, 1m)], offline: false, discount: 5m).Item)).Accepted();
        (await till.SyncOneAsync(till.Sale([(bread, 1m)], offline: false, discount: 20m).Item)).Is(PosItemStatus.Refused, PosErrorCodes.DiscountAboveLimit);
        var overridden = await till.SyncOneAsync(till.Sale([(bread, 1m)], offline: false, discount: 20m, approval: PosTestExtensions.Pin(supervisorId, "9753")).Item);
        overridden.Accepted(PosFlags.DiscountAboveLimit, PosFlags.Overridden);
        var (offlineSale, offlineTotal) = till.Sale([(bread, 1m)], discount: 20m);
        var offline = await till.SyncOneAsync(offlineSale);
        offline.Accepted(PosFlags.DiscountAboveLimit);
        Assert.Equal(80m, offlineTotal);
        var receipt = await pos.Owner.GetAsync($"/api/pos/receipts/{offlineSale.ClientId}").OkJson();
        Assert.Equal((80m, 20m, 20m), (receipt.GetProperty("total").GetDecimal(), receipt.GetProperty("manualDiscount").GetDecimal(),
            receipt.GetProperty("lines")[0].GetProperty("manualDiscountPercent").GetDecimal()));
        var invoice = await pos.Owner.GetAsync($"/api/sales/invoices/{offlineSale.ClientId}").OkJson();
        Assert.Equal(20m, invoice.GetProperty("lines")[0].GetProperty("discountPercent").GetDecimal());
        var approvedReceipt = await pos.Owner.GetAsync($"/api/pos/receipts/{overridden.ClientId}").OkJson();
        Assert.Equal((supervisorId, "discount", true), (approvedReceipt.GetProperty("overrideBy").GetGuid(), approvedReceipt.GetProperty("overrideKind").GetString(),
            approvedReceipt.GetProperty("overrideVerified").GetBoolean()));
    }

    [Fact]
    public async Task A_cash_out_above_the_cashiers_payout_limit_needs_a_supervisor_online_and_is_flagged_offline()
    {
        var pos = await PosFx.SetupAsync(Factory, tillFloat: 1_000m);
        await pos.LimitsAsync(SystemRoles.Cashier, payout: 100m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var (supervisorId, _, supervisor) = await pos.UserAsync(SystemRoles.BranchManager);
        await supervisor.PutJson("/api/pos/pin", new { pin = "4321" }).OkJsonOrEmpty();
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(1_000m));

        (await till.SyncOneAsync(till.Cash(PosCashDirection.Out, pos.ReasonOut, 50m, offline: false))).Accepted();
        (await till.SyncOneAsync(till.Cash(PosCashDirection.Out, pos.ReasonOut, 150m, offline: false))).Is(PosItemStatus.Refused, PosErrorCodes.CashPayoutLimit);
        (await till.SyncOneAsync(till.Cash(PosCashDirection.Out, pos.ReasonOut, 150m, offline: false, approval: PosTestExtensions.Pin(supervisorId, "4321"))))
            .Accepted(PosFlags.CashPayoutAboveLimit, PosFlags.Overridden);
        (await till.SyncOneAsync(till.Cash(PosCashDirection.Out, pos.ReasonOut, 150m))).Accepted(PosFlags.CashPayoutAboveLimit);
        (await till.SyncOneAsync(till.Cash(PosCashDirection.In, pos.ReasonOut, 10m))).Is(PosItemStatus.Rejected, PosErrorCodes.CashReasonNotFound);
        await pos.AssertBalancesAsync(Later, (Till, 1_000m - 350m), (Petty, 350m));
        var list = await pos.Owner.PostJson("/api/lists/pos.cashMovements/query", new { }).OkJson();
        Assert.Equal(3, list.GetProperty("total").GetInt32());
    }

    // ---------------------------------------------------------------------------------------------
    // Devices
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_revoked_device_still_syncs_what_it_made_before_and_nothing_made_after()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        till.Clock = DateTimeOffset.UtcNow.AddHours(-2);
        var open = till.Open(0);
        var (before, _) = till.Sale([(bread, 1m)]);

        // The device is lost while offline: a manager revokes it.
        var revoked = await pos.Owner.PostJson($"/api/pos/devices/{till.DeviceId}/revoke", new { reason = "Stolen" }).OkJson();
        Assert.NotEqual(JsonValueKind.Null, revoked.GetProperty("revokedAt").ValueKind);
        till.Clock = DateTimeOffset.UtcNow.AddMinutes(5);
        var (after, _) = till.Sale([(bread, 1m)]);
        var synced = await till.SyncAsync(open, before, after);
        synced.Results[0].Accepted(PosFlags.DeviceRevoked);
        synced.Results[1].Accepted(PosFlags.DeviceRevoked);
        synced.Results[2].Is(PosItemStatus.Rejected, PosErrorCodes.DeviceRevoked);
        Assert.True(synced.Revoked);
        await till.Http.GetAsync("/api/pos/device/bootstrap").ExpectError(403, PosErrorCodes.DeviceRevoked);
        Assert.Equal(999m, await pos.Sa.Inv.OnHandAsync(bread));

        // A wrong key or an unknown device is refused outright.
        using var forged = pos.DeviceClient(cashier, till.DeviceId, "not-the-key");
        await forged.GetAsync("/api/pos/device/bootstrap").ExpectError(403, PosErrorCodes.DeviceKeyInvalid);
        using var unknown = pos.DeviceClient(cashier, Guid.NewGuid(), till.Key);
        await unknown.GetAsync("/api/pos/device/bootstrap").ExpectError(403, PosErrorCodes.DeviceNotFound);
        await cashier.GetAsync("/api/pos/device/bootstrap").ExpectError(400, PosErrorCodes.DeviceRequired);
    }

    [Fact]
    public async Task A_terminal_that_requires_a_trusted_device_serves_only_sessions_opened_on_one_of_its_branch()
    {
        var pos = await PosFx.SetupAsync(Factory, requiresTrustedDevice: true);
        await pos.ItemAsync("BREAD", 11.4m);
        var (_, email, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        await pos.Owner.PostJson($"/api/pos/terminals/{pos.TerminalId}/devices", new { name = "Till" }).ExpectError(403, PosErrorCodes.TrustedDeviceRequired);

        // The branch's trusted device: the manager and the cashier sign in on it.
        var trusted = await pos.Owner.PostJson("/api/devices", new { branchId = pos.BranchId, name = "Counter PC" }).OkJson();
        var deviceKey = trusted.GetProperty("deviceKey").GetString()!;
        var tenant = pos.Sa.Pu.Tr.Bp.Tenant;
        async Task<HttpClient> OnDeviceAsync(string login, string password)
        {
            using var anonymous = Factory.CreateClient();
            var tokens = (await anonymous.PostJson("/api/auth/login", new { login, password, tenant = tenant.Slug, deviceKey }).OkJson()).GetProperty("tokens");
            return Factory.ClientWithToken(tokens.GetProperty("accessToken").GetString()!);
        }

        using var manager = await OnDeviceAsync(tenant.OwnerEmail, tenant.OwnerPassword);
        var till = await pos.TillAsync(cashier, registrar: manager);
        await till.Http.GetAsync("/api/pos/device/bootstrap").ExpectError(403, PosErrorCodes.TrustedDeviceRequired);
        using var onDevice = await OnDeviceAsync(email, PosFx.Password);
        using var http = pos.DeviceClient(onDevice, till.DeviceId, till.Key);
        Assert.Equal(till.DeviceId, (await http.GetAsync("/api/pos/device/bootstrap").OkJson()).GetProperty("device").GetProperty("id").GetGuid());
        var terminal = await pos.Owner.GetAsync($"/api/pos/terminals/{pos.TerminalId}").OkJson();
        Assert.Equal(trusted.GetProperty("device").GetProperty("id").GetGuid(), terminal.GetProperty("devices")[0].GetProperty("trustedDeviceId").GetGuid());
    }

    // ---------------------------------------------------------------------------------------------
    // Scope
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_cashier_sees_only_their_own_shifts_and_receipts_a_branch_manager_their_branch()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashierA) = await pos.UserAsync(SystemRoles.Cashier);
        var (_, _, cashierB) = await pos.UserAsync(SystemRoles.Cashier);
        var a = await pos.TillAsync(cashierA, "A");
        var b = await pos.TillAsync(cashierB, "B");
        await a.BootstrapAsync();
        await b.BootstrapAsync();
        await a.SyncAsync(a.Open(0), a.Sale([(bread, 1m)]).Item);
        await b.SyncAsync(b.Open(0), b.Sale([(bread, 2m)]).Item);

        var mine = await cashierA.PostJson("/api/lists/pos.shifts/query", new { }).OkJson();
        Assert.Equal(a.ShiftId, Assert.Single(mine.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
        Assert.Single((await cashierA.PostJson("/api/lists/pos.receipts/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        await cashierA.GetAsync($"/api/pos/shifts/{b.ShiftId}").ExpectError(404, "NOT_FOUND");
        await cashierA.GetAsync($"/api/pos/shifts/{b.ShiftId}/report").ExpectError(404, "NOT_FOUND");
        await cashierA.GetAsync($"/api/pos/receipts/{b.Receipts[0]}").ExpectError(404, PosErrorCodes.ReceiptNotFound);
        (await cashierA.GetAsync($"/api/pos/shifts/{a.ShiftId}").OkJson()).GetProperty("number").GetString();
        await cashierA.PostJson($"/api/pos/terminals", new { }).ExpectError(403, "PERMISSION_DENIED");
        await cashierA.GetAsync($"/api/pos/settings?companyId={pos.CompanyId}").OkJson();

        // The branch manager sees both; one of another branch sees neither, nor the terminal.
        var (_, _, manager) = await pos.UserAsync(SystemRoles.BranchManager);
        Assert.Equal(2, (await manager.PostJson("/api/lists/pos.shifts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        var alex = await pos.Sa.Ops.BranchAsync("ALX");
        var (_, _, away) = await pos.UserAsync(SystemRoles.BranchManager, allBranches: false, branchIds: [alex]);
        Assert.Equal(0, (await away.PostJson("/api/lists/pos.shifts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await away.GetAsync($"/api/pos/terminals/{pos.TerminalId}").ExpectError(404, PosErrorCodes.TerminalNotFound);
        await away.GetAsync($"/api/pos/shifts/{a.ShiftId}").ExpectError(404, "NOT_FOUND");
        await away.PostJson($"/api/pos/terminals/{pos.TerminalId}/devices", new { name = "X" }).ExpectError(403, "BRANCH_OUT_OF_SCOPE");
        using var awayTill = pos.DeviceClient(away, a.DeviceId, a.Key);
        await awayTill.GetAsync("/api/pos/device/bootstrap").ExpectError(403, "BRANCH_OUT_OF_SCOPE");

        // The auditor reads everything and changes nothing.
        var (_, _, auditor) = await pos.UserAsync(SystemRoles.Auditor);
        Assert.Equal(2, (await auditor.PostJson("/api/lists/pos.shifts/query", new { }).OkJson()).GetProperty("total").GetInt32());
        await auditor.PostJson($"/api/pos/shifts/{a.ShiftId}/force-close", new { reason = "x" }).ExpectError(403, "PERMISSION_DENIED");

        // A supervisor closes a shift left open from the back office.
        var forced = await manager.PostJson($"/api/pos/shifts/{b.ShiftId}/force-close", new { reason = "Device lost", counts = new[] { new { methodKey = "cash", counted = 22.8m } } })
            .OkJson();
        Assert.Equal(("Closed", true, 0m), (forced.GetProperty("status").GetString(), forced.GetProperty("forced").GetBoolean(), forced.GetProperty("cashVariance").GetDecimal()));
    }

    // ---------------------------------------------------------------------------------------------
    // Scale labels, customers, e-receipts and printing
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task A_scale_label_read_offline_sells_its_weight()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var cheese = await pos.ItemAsync("CHEESE", 80m, 10m, 50m, unit: "KG", scaleCode: "456");
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        var snapshot = await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(0));

        // The till reads the label with the snapshot's formats and finds the item by its scale code.
        var format = Assert.Single(snapshot.Catalog.ScaleFormats);
        var label = ScaleBarcodes.Build(format, "456", 0.75m);
        Assert.True(ScaleBarcodes.TryParse(label, snapshot.Catalog.ScaleFormats, out var reading));
        var item = snapshot.Catalog.Changed.Single(i => i.ScaleCode is { } code && code.TrimStart('0') == reading!.ItemCode.TrimStart('0'));
        Assert.Equal(cheese, item.Id);
        var (quantity, amount) = PosScale.Line(reading!.ValueKind == ScaleValueKind.Price, reading.Value, 80m);
        var (sale, total) = till.Sale([(cheese, quantity)], edit: (_, l) => l with { Barcode = label, ScaleWeight = reading.Value });
        Assert.Equal((0.75m, 60m, 60m), (quantity, amount, total));
        (await till.SyncOneAsync(sale)).Accepted();
        Assert.Equal(9.25m, await pos.Sa.Inv.OnHandAsync(cheese));
        var line = (await pos.Owner.GetAsync($"/api/pos/receipts/{sale.ClientId}").OkJson()).GetProperty("lines")[0];
        Assert.Equal((0.75m, label, 60m), (line.GetProperty("scaleWeight").GetDecimal(), line.GetProperty("barcode").GetString(), line.GetProperty("total").GetDecimal()));
    }

    [Fact]
    public async Task A_customer_made_offline_by_mobile_is_named_by_its_sale_and_found_again_by_the_mobile()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        var open = till.Open(0);
        var customer = till.Customer("أحمد علي", "01012345678");
        var (sale, _) = till.Sale([(bread, 1m)], customerId: customer.ClientId, mobile: "01012345678");
        var synced = await till.SyncAsync(open, sale, customer);
        Assert.All(synced.Results, r => r.Accepted());
        var made = synced.Results.Single(r => r.Kind == PosSyncKind.Customer).Data<CustomerResultData>();
        Assert.False(made.Existing);
        var receipt = await pos.Owner.GetAsync($"/api/pos/receipts/{sale.ClientId}").OkJson();
        Assert.Equal(made.CustomerId, receipt.GetProperty("customerId").GetGuid());
        Assert.Equal(made.CustomerId, Assert.Single((await till.Http.GetAsync("/api/pos/device/customers?phone=%2B201012345678").OkJson()).EnumerateArray())
            .GetProperty("id").GetGuid());

        // The same mobile again (another till, offline) is the same customer.
        var again = await till.SyncOneAsync(till.Customer("Ahmed", "00201012345678"));
        Assert.True(again.Data<CustomerResultData>().Existing);
        Assert.Equal(made.CustomerId, again.Data<CustomerResultData>().CustomerId);
        var search = await pos.Owner.GetAsync("/api/search?q=01012345678").OkJson();
        Assert.Contains(search.EnumerateArray(), g => g.GetProperty("key").GetString() == "pos.receipts");
    }

    [Fact]
    public async Task Every_receipt_carries_its_e_receipt_status_and_outbox_event_and_prints_on_the_80mm_roll()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(0));
        var (sale, _) = till.Sale([(bread, 2m)], t => [new TenderItem("cash", 50m)]);
        var result = await till.SyncOneAsync(sale);
        Assert.Equal(EInvoiceStatus.NotRequired, result.Data<SaleResultData>().EInvoiceStatus);
        var events = await pos.ScopeAsync(sp => sp.GetRequiredService<SalesDbContext>().Set<OutboxMessage>().AsNoTracking()
            .Where(m => m.Type == typeof(SalesDocumentIssued).FullName).ToListAsync());
        var issued = JsonSerializer.Deserialize<SalesDocumentIssued>(Assert.Single(events, e => e.Payload.Contains(sale.ClientId.ToString())).Payload, OutboxExtensions.Json)!;
        Assert.Equal((SalesDocumentTypes.PosSale, TaxDocumentKind.SimplifiedInvoice, 22.8m, sale.Sale!.Number), (issued.TypeKey, issued.Kind, issued.Total, issued.Number));
        var document = await pos.ScopeAsync(sp => sp.GetRequiredService<ISalesEInvoices>().FindAsync(SalesDocumentTypes.PosSale, sale.ClientId));
        Assert.Equal((2m, EInvoiceStatus.NotRequired), (document!.Lines[0].Quantity, document.Status));

        var model = await cashier.GetAsync($"/api/pos/receipts/{sale.ClientId}/print-model").OkJson();
        Assert.Equal(("إيصال بيع إلكتروني", "E-receipt", "EG", 50m, 27.2m), (model.GetProperty("titleAr").GetString(), model.GetProperty("titleEn").GetString(),
            model.GetProperty("country").GetString(), model.GetProperty("tendered").GetDecimal(), model.GetProperty("change").GetDecimal()));
        Assert.Equal(JsonValueKind.Null, model.GetProperty("zatcaQr").ValueKind);
        var pdf = await cashier.GetAsync($"/api/pos/receipts/{sale.ClientId}/print");
        await pdf.EnsureOk();
        Assert.Equal("%PDF", System.Text.Encoding.ASCII.GetString((await pdf.Content.ReadAsByteArrayAsync())[..4]));
        var templates = await pos.Owner.GetAsync("/api/print-templates").OkJson();
        Assert.Contains(templates.EnumerateArray(), t => t.GetProperty("documentTypeKey").GetString() == PosReports.ReceiptPrintable
                                                         && t.GetProperty("paper").GetString() == "Thermal80" && t.GetProperty("isDefault").GetBoolean());
    }

    [Fact]
    public async Task A_saudi_receipt_is_a_simplified_tax_invoice_with_the_zatca_qr()
    {
        var pos = await PosFx.SetupAsync(Factory, country: "SA");
        var branch = await pos.Owner.GetAsync($"/api/branches/{pos.BranchId}").OkJson();
        await pos.Owner.PutJson($"/api/branches/{pos.BranchId}", new
        {
            companyId = branch.GetProperty("companyId").GetGuid(), code = branch.GetProperty("code").GetString(), nameAr = branch.GetProperty("nameAr").GetString(),
            nameEn = branch.GetProperty("nameEn").GetString(), isActive = true, rowVersion = branch.GetProperty("rowVersion").GetString(), taxRegistrationNumber = "300000000000003",
        }).OkJson();
        var dates = await pos.ItemAsync("DATES", 23m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        var snapshot = await till.BootstrapAsync();
        Assert.Equal(("300000000000003", "SAR"), (snapshot.Seller!.VatNumber, snapshot.Company!.BaseCurrency));
        await till.SyncOneAsync(till.Open(0));
        var (sale, total) = till.Sale([(dates, 2m)]);
        Assert.Equal(46m, total);
        (await till.SyncOneAsync(sale)).Accepted();
        var model = await cashier.GetAsync($"/api/pos/receipts/{sale.ClientId}/print-model").OkJson();
        Assert.Equal(("فاتورة ضريبية مبسطة", "Simplified tax invoice", 6m), (model.GetProperty("titleAr").GetString(), model.GetProperty("titleEn").GetString(),
            model.GetProperty("tax").GetDecimal()));
        var tags = ZatcaQr.Decode(model.GetProperty("zatcaQr").GetString()!);
        Assert.Equal(("300000000000003", "46.00", "6.00"), (tags[2], tags[4], tags[5]));
        await (await cashier.GetAsync($"/api/pos/receipts/{sale.ClientId}/print")).EnsureOk();
    }

    // ---------------------------------------------------------------------------------------------
    // Offline data: bootstrap and delta
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task The_delta_returns_only_what_changed_since_the_cursor()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var customer = Sa.Id(await pos.Owner.PostJson("/api/partners", new
        {
            nameAr = "عميل دائم", nameEn = "Regular", type = "Person", mobile = "01099998888", roles = new[] { new { role = "Customer" } },
        }).OkJson());
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);

        // The cursor overlaps the catalog by 5 seconds (no change lost to a late commit): let the setup fall out of it.
        await Task.Delay(5_500);
        var full = await till.BootstrapAsync();
        Assert.False(full.IsDelta);
        Assert.Contains(full.Catalog.Changed, i => i.Id == bread);
        Assert.Contains(full.Customers, c => c.Id == customer);
        Assert.NotNull(full.Pricing);
        Assert.NotNull(full.Taxes);
        Assert.Equal(["card", "cash"], full.Terminal!.PaymentMethods.Select(p => p.Key).Order());
        Assert.Equal(2, full.CashReasons!.Count);
        Assert.Equal(("T01-01", 1L), (full.Numbers.Prefix, full.Numbers.NextReceipt));
        Assert.Equal("T01-01-{seq:000000}", full.Numbers.ReceiptFormat);

        // Nothing changed: an empty delta.
        var none = JsonSerializer.Deserialize<PosSnapshotDto>((await till.Http.GetAsync($"/api/pos/device/delta?cursor={full.Cursor}").OkJson()).GetRawText(), TestApi.JsonOptions)!;
        Assert.True(none.IsDelta);
        Assert.Empty(none.Catalog.Changed);
        Assert.Empty(none.Customers);
        Assert.Null(none.Pricing);
        Assert.Null(none.Taxes);
        Assert.Null(none.Terminal);

        // A new item with its price and a new customer: only those come back, with the prices (their hash changed).
        var milk = await pos.ItemAsync("MILK", 22.8m);
        var newcomer = Sa.Id(await pos.Owner.PostJson("/api/partners", new
        {
            nameAr = "عميل جديد", nameEn = "Newcomer", type = "Person", mobile = "01077776666", roles = new[] { new { role = "Customer" } },
        }).OkJson());
        var delta = JsonSerializer.Deserialize<PosSnapshotDto>((await till.Http.GetAsync($"/api/pos/device/delta?cursor={none.Cursor}").OkJson()).GetRawText(),
            TestApi.JsonOptions)!;
        Assert.Equal([milk], delta.Catalog.Changed.Select(i => i.Id));
        Assert.Equal([newcomer], delta.Customers.Select(c => c.Id));
        Assert.NotNull(delta.Pricing);
        Assert.Equal(22.8m, PricingRules.Resolve(delta.Pricing!, new SalesPriceQuery(milk, null, pos.Sa.Inv.Units["PCS"], pos.Sa.Inv.Units["PCS"], 1, 1, new DateOnly(2026, 11, 20),
            "EGP", 1, null)).Price.UnitPrice);
        Assert.Null(delta.Taxes);
        Assert.Null(delta.Terminal);

        // A garbage cursor starts over with a full snapshot.
        var restart = JsonSerializer.Deserialize<PosSnapshotDto>((await till.Http.GetAsync("/api/pos/device/delta?cursor=garbage").OkJson()).GetRawText(), TestApi.JsonOptions)!;
        Assert.False(restart.IsDelta);
        Assert.Equal(2, restart.Catalog.Changed.Count);
    }

    // ---------------------------------------------------------------------------------------------
    // Module gating, tenant isolation, concurrency, budgets
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public async Task Turning_pos_off_hides_its_api_while_the_sales_contract_still_posts_a_pos_sale()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await pos.Sa.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing", "sales"]);
        await till.Http.GetAsync("/api/pos/device/bootstrap").ExpectError(403, "MODULE_DISABLED");
        await pos.Owner.GetAsync("/api/pos/terminals").ExpectError(403, "MODULE_DISABLED");
        await pos.Owner.PostJson("/api/lists/pos.shifts/query", new { }).ExpectError(403, "MODULE_DISABLED");
        var result = await pos.ScopeAsync(sp => sp.GetRequiredService<IPosSales>().PostSaleAsync(new PosSaleRequest(Guid.NewGuid(), pos.BranchId, pos.WarehouseId,
            new DateOnly(2026, 11, 20), [new PosSaleLine(bread, 1m, 11.4m)], [new PosPayment(pos.TillBox, 11.4m)], Number: "EXT-000001")));
        Assert.Equal(("EXT-000001", false), (result.Number, result.AlreadyPosted));
        Assert.Equal(999m, await pos.Sa.Inv.OnHandAsync(bread));
        await pos.Sa.Inv.SwitchPlanAsync(Factory, ["accounting", "partners", "tax", "treasury", "inventory", "purchasing", "sales", "pos"]);
        await (await till.Http.GetAsync("/api/pos/device/bootstrap")).EnsureOk();
    }

    [Fact]
    public async Task Another_tenant_sees_nothing_of_a_tenants_pos()
    {
        var a = await PosFx.SetupAsync(Factory);
        var b = await PosFx.SetupAsync(Factory);
        var bread = await a.ItemAsync("BREAD", 11.4m);
        var (_, _, cashier) = await a.UserAsync(SystemRoles.Cashier);
        var till = await a.TillAsync(cashier);
        await till.BootstrapAsync();
        var (sale, _) = till.Sale([(bread, 1m)]);
        await till.SyncAsync(till.Open(0), sale, till.Cash(PosCashDirection.Out, a.ReasonOut, 1m));

        var other = b.Owner;
        await other.GetAsync($"/api/pos/terminals/{a.TerminalId}").ExpectError(404, PosErrorCodes.TerminalNotFound);
        await other.GetAsync($"/api/pos/devices/{till.DeviceId}").ExpectError(404, PosErrorCodes.DeviceNotFound);
        await other.GetAsync($"/api/pos/shifts/{till.ShiftId}").ExpectError(404, "NOT_FOUND");
        await other.GetAsync($"/api/pos/receipts/{sale.ClientId}").ExpectError(404, PosErrorCodes.ReceiptNotFound);
        await other.PostJson($"/api/pos/devices/{till.DeviceId}/revoke", new { reason = "x" }).ExpectError(404, PosErrorCodes.DeviceNotFound);
        await other.PutJson($"/api/pos/cash-reasons/{a.ReasonOut}", new { code = "X", nameAr = "س", companyId = b.CompanyId, counterKind = "GlAccount", counterAccountId = Guid.NewGuid() })
            .ExpectError(404, PosErrorCodes.CashReasonNotFound);
        Assert.Equal(2, (await other.GetAsync("/api/pos/cash-reasons").OkJson()).GetArrayLength());
        foreach (var key in new[] { "pos.shifts", "pos.receipts", "pos.cashMovements" })
        {
            Assert.Empty((await other.PostJson($"/api/lists/{key}/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        }

        Assert.Single((await other.PostJson("/api/lists/pos.terminals/query", new { }).OkJson()).GetProperty("items").EnumerateArray());
        Assert.DoesNotContain((await other.GetAsync($"/api/search?q={sale.Sale!.Number}").OkJson()).EnumerateArray(), g => g.GetProperty("key").GetString() == "pos.receipts");
        Assert.Empty((await other.GetAsync($"/api/pos/reports/negative-stock?companyId={b.CompanyId}&from=2026-01-01&to=2026-12-31").OkJson()).GetProperty("rows").EnumerateArray());

        // A's device headers with B's session find no device.
        var (_, _, cashierB) = await b.UserAsync(SystemRoles.Cashier);
        using var crossed = b.DeviceClient(cashierB, till.DeviceId, till.Key);
        await crossed.GetAsync("/api/pos/device/bootstrap").ExpectError(403, PosErrorCodes.DeviceNotFound);
        var refused = await crossed.PostJson("/api/pos/device/sync", new SyncRequest([sale]));
        Assert.Equal(403, (int)refused.StatusCode);
    }

    [Fact]
    public async Task Two_opens_at_once_leave_one_open_shift_per_device_and_per_terminal_and_a_pending_close_finishes_when_its_items_arrive()
    {
        var pos = await PosFx.SetupAsync(Factory, oneShift: true);
        var bread = await pos.ItemAsync("BREAD", 11.4m);
        var (_, _, cashierA) = await pos.UserAsync(SystemRoles.Cashier);
        var (_, _, cashierB) = await pos.UserAsync(SystemRoles.Cashier);
        var a = await pos.TillAsync(cashierA, "A");
        var b = await pos.TillAsync(cashierB, "B");
        await a.BootstrapAsync();
        await b.BootstrapAsync();

        // Two devices of a one-shift terminal open online at the same moment: one opens, the other is refused.
        var opens = await Task.WhenAll(a.SyncOneAsync(a.Open(0, offline: false)), b.SyncOneAsync(b.Open(0, offline: false)));
        Assert.Single(opens, r => r.Status == PosItemStatus.Accepted);
        Assert.Single(opens, r => r is { Status: PosItemStatus.Refused, Code: PosErrorCodes.TerminalShiftOpen });
        var (opened, waiting) = opens[0].Status == PosItemStatus.Accepted ? (a, b) : (b, a);

        // The same device opening twice at once (two shifts): one wins, the other is structural.
        var twice = await Task.WhenAll(opened.SyncOneAsync(opened.Open(0)), opened.SyncOneAsync(opened.Open(0)));
        Assert.All(twice, r => r.Is(PosItemStatus.Rejected, PosErrorCodes.ShiftAlreadyOpen));

        // Offline the waiting device opened anyway: accepted and flagged.
        var concurrent = await waiting.SyncOneAsync(waiting.Open(0));
        concurrent.Accepted(PosFlags.ConcurrentShift);

        // A close that arrives before its sale waits for it, then finishes on its own.
        var (late, total) = waiting.Sale([(bread, 1m)]);
        var close = waiting.Close(("cash", total));
        var pending = await waiting.SyncOneAsync(close);
        pending.Is(PosItemStatus.Pending, PosErrorCodes.CloseWaiting);
        Assert.Equal([late.ClientId], pending.Data<ShiftCloseResultData>().Missing);
        (await waiting.SyncOneAsync(late)).Accepted();
        var finished = await waiting.SyncOneAsync(close);
        Assert.Equal((PosItemStatus.Duplicate, PosShiftStatus.Closed, 0m), (finished.Status, finished.Data<ShiftCloseResultData>().Status,
            finished.Data<ShiftCloseResultData>().CashVariance));
        var shifts = await pos.ScopeAsync(sp => sp.GetRequiredService<PosDbContext>().Shifts.AsNoTracking().ToListAsync());
        Assert.Equal(1, shifts.Count(s => s.Status == PosShiftStatus.Open));
    }

    [Fact]
    public async Task A_100_line_receipt_posts_within_the_budget_and_30_receipts_sync_in_reasonable_time()
    {
        var pos = await PosFx.SetupAsync(Factory);
        var items = new List<Guid>();
        for (var i = 0; i < 100; i++)
        {
            items.Add(await pos.ItemAsync($"P{i:000}", 11.4m, 1_000m, 5m));
        }

        var (_, _, cashier) = await pos.UserAsync(SystemRoles.Cashier);
        var till = await pos.TillAsync(cashier);
        await till.BootstrapAsync();
        await till.SyncOneAsync(till.Open(0));
        (await till.SyncOneAsync(till.Sale([(items[0], 1m)]).Item)).Accepted();

        var (big, total) = till.Sale(items.Select(id => (id, 2m)).ToList());
        var watch = Stopwatch.StartNew();
        (await till.SyncOneAsync(big)).Accepted();
        var bigTime = watch.Elapsed;
        Assert.Equal(100 * 22.8m, total);

        var batch = Enumerable.Range(0, 30).Select(n => till.Sale([(items[n], 1m), (items[(n + 1) % 100], 2m), (items[(n + 2) % 100], 1m)]).Item).ToArray();
        watch.Restart();
        var synced = await till.SyncAsync(batch);
        var batchTime = watch.Elapsed;
        Assert.All(synced.Results, r => r.Accepted());
        var times = $"A 100-line receipt posted in {bigTime.TotalMilliseconds:0} ms; 30 receipts of 3 lines synced in {batchTime.TotalMilliseconds:0} ms "
                    + $"({batchTime.TotalMilliseconds / 30:0} ms each).";
        output.WriteLine(times);

        // A receipt is a P12 direct invoice that ships through a P10 one-step flow in the same transaction; PHASES §3.2 budgets a 100-line
        // invoice at 3 s. Measured here ~1.2 s on a development machine (it was ~5.5 s while its rows were saved in EF batches whose SQL
        // changed with the line count: README, rows a posting writes by the hundred).
        Assert.True(bigTime < TimeSpan.FromSeconds(3) && batchTime < TimeSpan.FromSeconds(30), times);
    }
}
