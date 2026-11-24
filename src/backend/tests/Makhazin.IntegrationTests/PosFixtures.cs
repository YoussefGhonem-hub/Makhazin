using System.Net.Http.Json;
using System.Text.Json;
using Makhazin.BuildingBlocks.Security;
using Makhazin.IntegrationTests.Infrastructure;
using Makhazin.Modules.Pos.Application;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;

namespace Makhazin.IntegrationTests;

/// <summary>
/// A tenant set up for the point of sale: a till cash box (its own GL account under 1201) funded with the float, a card-clearing bank account on
/// 120291, a terminal taking cash and card, a cash-in reason (from the main box) and a cash-out reason (petty expenses), and the role keys.
/// </summary>
internal sealed class PosFx
{
    public const string Password = "Member12345";

    public required ApiFactory Factory { get; init; }
    public required Sa Sa { get; init; }
    public required Guid TerminalId { get; init; }
    public required string TerminalCode { get; init; }
    public required Guid TillBox { get; init; }
    public required Guid CardClearing { get; init; }
    public required Guid ReasonIn { get; init; }
    public required Guid ReasonOut { get; init; }
    public required Dictionary<string, Guid> Roles { get; init; }
    public required string Currency { get; init; }

    private Guid? _priceList;

    public HttpClient Owner => Sa.Owner;
    public Guid CompanyId => Sa.CompanyId;
    public Guid BranchId => Sa.BranchId;
    public Guid WarehouseId => Sa.WarehouseId;

    public static async Task<PosFx> SetupAsync(ApiFactory factory, string country = "EG", bool oneShift = false, bool requiresTrustedDevice = false, string glMode = "PerReceipt",
        decimal tillFloat = 0m)
    {
        var sa = await Sa.SetupAsync(factory, country);
        await sa.Tr.FundBoxAsync(5_000m, "2026-11-01");
        var tillGl = await sa.Tr.GlAccountAsync("120110", "1201", "درج الكاشير");
        var till = await sa.Tr.TreasuryAccountAsync("CashBox", "TILL1", tillGl, null);
        if (tillFloat > 0)
        {
            await sa.Tr.FundBoxAsync(tillFloat, "2026-11-01", till);
        }

        var card = await sa.Tr.TreasuryAccountAsync("BankAccount", "CARDS", sa.Pu.Account("120291"), null, "Card acquirer");
        var terminal = Sa.Id(await sa.Owner.PostJson("/api/pos/terminals", new
        {
            code = "T01", nameAr = "كاشير 1", nameEn = "Till 1", branchId = sa.BranchId, warehouseId = sa.WarehouseId, cashBoxId = till, oneShiftAtATime = oneShift,
            requiresTrustedDevice,
            paymentMethods = new object[]
            {
                new { key = "cash", kind = "Cash", nameAr = "نقدي", nameEn = "Cash", treasuryAccountId = till },
                new { key = "card", kind = "Card", nameAr = "بطاقة", nameEn = "Card", treasuryAccountId = card, sortOrder = 1 },
            },
        }).OkJson());
        var reasonIn = Sa.Id(await sa.Owner.PostJson("/api/pos/cash-reasons", new
        {
            code = "FLOAT", nameAr = "تزويد الدرج", nameEn = "Float top-up", companyId = sa.CompanyId, direction = "In", counterKind = "TreasuryAccount", counterAccountId = sa.Tr.CashBox,
        }).OkJson());
        var reasonOut = Sa.Id(await sa.Owner.PostJson("/api/pos/cash-reasons", new
        {
            code = "PETTY", nameAr = "مصروف نثري", nameEn = "Petty expense", companyId = sa.CompanyId, direction = "Out", counterKind = "GlAccount",
            counterAccountId = sa.Pu.Account("520209"),
        }).OkJson());
        if (glMode != "PerReceipt")
        {
            await sa.Owner.PutJson($"/api/pos/settings?companyId={sa.CompanyId}", new { glMode }).OkJson();
        }

        var roles = (await sa.Owner.GetAsync("/api/roles").OkJson()).EnumerateArray().Where(r => r.GetProperty("key").ValueKind == JsonValueKind.String)
            .ToDictionary(r => r.GetProperty("key").GetString()!, Sa.Id);
        return new PosFx
        {
            Factory = factory, Sa = sa, TerminalId = terminal, TerminalCode = "T01", TillBox = till, CardClearing = card, ReasonIn = reasonIn, ReasonOut = reasonOut,
            Roles = roles, Currency = country == "SA" ? "SAR" : "EGP",
        };
    }

    public Task<T> ScopeAsync<T>(Func<IServiceProvider, Task<T>> work) => Sa.ScopeAsync(work);

    /// <summary>An item sold by the default tax-inclusive price list, with opening stock at a cost (and its EGS code for e-receipts).</summary>
    public async Task<Guid> ItemAsync(string code, decimal price, decimal stock = 1_000m, decimal cost = 5m, string unit = "PCS", string? scaleCode = null, string? egs = null)
    {
        var id = Sa.Id(await Owner.PostJson("/api/inventory/items", new
        {
            code, nameAr = "صنف " + code, nameEn = "Item " + code, baseUnitId = Sa.Inv.Units[unit], isWeighed = scaleCode is not null, scaleCode,
            taxCodeType = egs is null ? null : "EGS", taxItemCode = egs,
        }).OkJson());
        if (stock > 0)
        {
            await Sa.Ops.OpeningAsync(WarehouseId, "2026-11-01", new { itemId = id, quantity = stock, unitCost = cost });
        }

        if (_priceList is { } list)
        {
            await Owner.PostJson($"/api/sales/price-lists/{list}/lines", new[] { new { itemId = id, unitPrice = price } }).OkJson();
        }
        else
        {
            _priceList = Sa.Id(await Owner.PostJson("/api/sales/price-lists", new
            {
                code = "RETAIL", nameAr = "قطاعي", currencyCode = Currency, isDefault = true, pricesIncludeTax = true, lines = new[] { new { itemId = id, unitPrice = price } },
            }).OkJson());
        }

        return id;
    }

    /// <summary>A member with one core role (the scope: every branch, or the ones given), signed in.</summary>
    public async Task<(Guid Id, string Email, HttpClient Client)> UserAsync(string role, bool allBranches = true, Guid[]? branchIds = null)
    {
        var email = $"pos-{Guid.NewGuid():N}@example.com";
        await Owner.PostJson("/api/users/invitations", new { email, roleIds = new[] { Roles[role] }, allBranches, branchIds, ownCustomersOnly = false }).OkJson();
        using (var anonymous = Factory.CreateClient())
        {
            await anonymous.PostJson($"/api/invitations/{TestApi.LinkToken(Factory.Emails.Last(email), "/invite/")}/accept", new { password = Password, displayName = "POS " + role })
                .OkJsonOrEmpty();
        }

        var client = await Factory.LoginAsync(email, Password, Sa.Pu.Tr.Bp.Tenant.Slug);
        var id = (await client.GetAsync("/api/me").OkJson()).GetProperty("user").GetProperty("id").GetGuid();
        return (id, email, client);
    }

    public Task LimitsAsync(string role, decimal? discount = null, decimal? payout = null)
    {
        var limits = new List<object>();
        if (discount is { } d)
        {
            limits.Add(new { kind = "discount", amount = (decimal?)d });
        }

        if (payout is { } p)
        {
            limits.Add(new { kind = "cashPayout", amount = (decimal?)p });
        }

        return Owner.PutJson($"/api/roles/{Roles[role]}/limits", new { limits }).OkJson();
    }

    /// <summary>A device of the terminal registered by <paramref name="registrar"/> (the owner by default), used by <paramref name="user"/>.</summary>
    public async Task<Till> TillAsync(HttpClient user, string name = "Till", HttpClient? registrar = null, Guid? terminalId = null)
    {
        var registered = await (registrar ?? Owner).PostJson($"/api/pos/terminals/{terminalId ?? TerminalId}/devices", new { name }).OkJson();
        var device = registered.GetProperty("device");
        var key = registered.GetProperty("deviceKey").GetString()!;
        return new Till(this, DeviceClient(user, device.GetProperty("id").GetGuid(), key), device.GetProperty("id").GetGuid(), device.GetProperty("code").GetString()!, key);
    }

    public HttpClient DeviceClient(HttpClient user, Guid deviceId, string key)
    {
        var http = Factory.CreateClient();
        http.Timeout = TimeSpan.FromMinutes(5);
        http.DefaultRequestHeaders.Authorization = user.DefaultRequestHeaders.Authorization;
        http.DefaultRequestHeaders.Add(DeviceService.DeviceHeader, deviceId.ToString());
        http.DefaultRequestHeaders.Add(DeviceService.KeyHeader, key);
        return http;
    }

    /// <summary>
    /// D11: the branch's ETA seller data (RIN, activity and branch codes, address) and the company's e-receipt settings on from 2026-11-01 in the
    /// ETA's pre-production environment.
    /// </summary>
    public async Task EnableEReceiptsAsync(decimal threshold = 150_000m)
    {
        var current = await Owner.GetAsync($"/api/branches/{BranchId}").OkJson();
        await Owner.PutJson($"/api/branches/{BranchId}", new
        {
            companyId = current.GetProperty("companyId").GetGuid(), code = current.GetProperty("code").GetString(), nameAr = current.GetProperty("nameAr").GetString(),
            nameEn = current.GetProperty("nameEn").GetString(), isActive = true, rowVersion = current.GetProperty("rowVersion").GetString(), taxRegistrationNumber = "123456789",
            activityCode = "4711", taxBranchCode = "0", address = "عباس العقاد", buildingNumber = "12", city = "مدينة نصر", region = "القاهرة", postalCode = "11371",
        }).OkJson();
        await Owner.PutJson($"/api/tax/e-receipts/settings?companyId={CompanyId}", new
        {
            enabled = true, enabledFrom = "2026-11-01", environment = "PreProduction", buyerIdThreshold = threshold,
        }).OkJson();
    }

    public Task AssertBalancesAsync(string asOf, params (string Code, decimal Expected)[] balances) => Sa.AssertBalancesAsync(asOf, balances);

    public async Task<decimal> TillBalanceAsync(string asOf = "2026-12-31") => await Sa.Tr.Gl.BalanceAsync("120110", asOf);
}

/// <summary>
/// The PWA client as the tests drive it: the bootstrap snapshot, items priced and taxed offline with the pure resolvers (P12 <c>PricingRules</c>,
/// P8 <c>TaxCalculator</c>), the device's own number series, and the sync items it queues.
/// </summary>
internal sealed class Till(PosFx fx, HttpClient http, Guid deviceId, string code, string key)
{
    private long _receipt;
    private long _shift;
    private long _cash;
    private long _sequence;

    public HttpClient Http { get; } = http;
    public Guid DeviceId { get; } = deviceId;
    public string Code { get; } = code;
    public string Key { get; } = key;
    public PosSnapshotDto Snapshot { get; private set; } = null!;
    public Guid ShiftId { get; private set; }
    public List<Guid> Receipts { get; } = [];
    public List<Guid> CashMovements { get; } = [];
    public DateOnly Today { get; set; } = new(2026, 11, 20);
    public DateTimeOffset Clock { get; set; } = new(2026, 11, 20, 8, 0, 0, TimeSpan.FromHours(2));

    /// <summary>D11: the till's corrected clock for <c>dateTimeIssued</c> (the deadlines run on the server's real time), and its chain head.</summary>
    public DateTimeOffset EtaClock { get; set; } = DateTimeOffset.UtcNow.AddHours(-2);

    public string PreviousUuid { get; set; } = "";

    /// <summary>The e-receipts the till issued, by receipt id: what a return names, and what the tests compare with the server's copy.</summary>
    public Dictionary<Guid, IssuedEReceipt> Issued { get; } = [];

    private DateTimeOffset Tick() => Clock = Clock.AddMinutes(3);

    /// <summary>A till that restarted (a reinstall) carries on with the open shift its bootstrap gave.</summary>
    public void Resume(SnapshotShift shift) => ShiftId = shift.Id;

    private DateTimeOffset EtaTick() => EtaClock = EtaClock.AddMinutes(1);

    public async Task<PosSnapshotDto> BootstrapAsync()
    {
        var response = await Http.GetAsync("/api/pos/device/bootstrap");
        await response.EnsureOk();
        Snapshot = JsonSerializer.Deserialize<PosSnapshotDto>(await response.Content.ReadAsStringAsync(), TestApi.JsonOptions)!;
        _receipt = Math.Max(_receipt, Snapshot.Numbers.NextReceipt - 1);
        _shift = Math.Max(_shift, Snapshot.Numbers.NextShift - 1);
        _cash = Math.Max(_cash, Snapshot.Numbers.NextCashMovement - 1);

        // A till that lost its chain (a reinstall) continues from the server's head.
        if (PreviousUuid.Length == 0 && Snapshot.ChainHead is { } head)
        {
            PreviousUuid = head.Uuid;
        }

        return Snapshot;
    }

    public SyncItem Open(decimal openingFloat, bool offline = true, Guid? cashier = null)
    {
        ShiftId = Guid.NewGuid();
        Receipts.Clear();
        CashMovements.Clear();
        return new SyncItem(PosSyncKind.ShiftOpen, ShiftId, Tick(), ++_sequence, offline,
            ShiftOpen: new ShiftOpenItem(DeviceNumbering.Format(Code, PosNumberKind.Shift, ++_shift), openingFloat, cashier));
    }

    /// <summary>
    /// A sale priced offline: the list price and rule discounts from the snapshot, the manual discount given, the tax engine's payable. When the company
    /// issues e-receipts (D11) the till builds the ETA receipt from the same calculation, chains it to its last one and hashes it; <paramref name="eta"/>
    /// changes the receipt before it is hashed, <paramref name="sent"/> what is sent after (a tampered copy), <paramref name="etaPriceDelta"/> builds
    /// it from other prices than the sale's (a stale snapshot), <paramref name="eReceipt"/> false sends none.
    /// </summary>
    public (SyncItem Item, decimal Total) Sale(IReadOnlyList<(Guid Item, decimal Quantity)> lines, Func<decimal, IReadOnlyList<TenderItem>>? tenders = null, bool offline = true,
        decimal? discount = null, OverrideItem? approval = null, Guid? customerId = null, string? mobile = null, Func<int, SaleLineItem, SaleLineItem>? edit = null,
        Func<EtaReceipt, EtaReceipt>? eta = null, Func<EReceiptItem, EReceiptItem>? sent = null, decimal etaPriceDelta = 0, bool eReceipt = true)
    {
        var (items, result) = PriceResult(lines, discount);
        var total = result.Payable;
        if (edit is not null)
        {
            items = items.Select((l, i) => edit(i, l)).ToList();
        }

        var id = Guid.NewGuid();
        Receipts.Add(id);
        var number = DeviceNumbering.Format(Code, PosNumberKind.Receipt, ++_receipt);
        EReceiptItem? receipt = null;
        if (eReceipt && Snapshot.EReceipt is { } config)
        {
            var taxes = etaPriceDelta == 0 ? result : PriceResult(lines, discount, etaPriceDelta).Result;
            receipt = Build(config, number, EtaReceiptTypes.Sale, taxes, lines.Select(l => l.Item).ToList(), null, null, eta, out var issued);
            Issued[id] = new IssuedEReceipt(receipt, issued, lines.Select((l, i) => new IssuedLine(l.Item, l.Quantity, result.Lines[i].PostingNet,
                result.Lines[i].Taxes.Select(t => new TaxCalculationTax(t.Code, t.Rate)).ToList())).ToList());
            receipt = sent?.Invoke(receipt) ?? receipt;
        }

        var sale = new SaleItem(ShiftId, number, Today, items, tenders?.Invoke(total) ?? [new TenderItem("cash", total)], total, Override: approval, CustomerId: customerId,
            CustomerMobile: mobile, EReceipt: receipt);
        return (new SyncItem(PosSyncKind.Sale, id, Tick(), ++_sequence, offline, Sale: sale), total);
    }

    /// <summary>The ETA receipt as the PWA builds it (ADR 0015 §14.2): the seller from the snapshot, the lines from the tax calculation, sealed.</summary>
    private EReceiptItem Build(SnapshotEReceipt config, string number, string type, TaxDocumentResult taxes, IReadOnlyList<Guid> items, string? referenceUuid,
        string? salesIssued, Func<EtaReceipt, EtaReceipt>? edit, out string issued)
    {
        issued = EtaReceiptJson.Time(EtaTick());
        var identities = items.Select(itemId =>
        {
            var item = Snapshot.Catalog.Changed.Single(i => i.Id == itemId);
            var unit = Snapshot.Catalog.Units.Single(u => u.Id == (item.SalesUnitId ?? item.BaseUnitId));
            return new EtaReceiptLineIdentity(item.Code, item.NameAr, item.TaxCode?.Type.ToString() ?? "EGS", item.TaxCode?.Code ?? "",
                config.UnitTypes.GetValueOrDefault(unit.Code) ?? unit.Code);
        }).ToList();
        var receipt = EtaReceiptBuilder.Build(
            new EtaReceiptHeader
            {
                DateTimeIssued = issued, ReceiptNumber = number, Uuid = "", PreviousUuid = PreviousUuid, ReferenceUuid = referenceUuid, SalesIssuedDateTime = salesIssued,
                Currency = config.CurrencyCode,
            },
            new EtaReceiptDocumentType { ReceiptType = type, TypeVersion = config.TypeVersion }, config.Seller, new EtaReceiptBuyer { Type = EtaReceiptTypes.BuyerPerson },
            identities, taxes, config.PaymentMethods["Cash"]);
        receipt = edit?.Invoke(receipt) ?? receipt;
        var sealedReceipt = EtaReceiptUuid.Seal(receipt);
        PreviousUuid = sealedReceipt.Uuid;
        return new EReceiptItem(sealedReceipt.Json, sealedReceipt.Uuid, EtaReceiptQr.FromJson(config.PortalUrl, sealedReceipt.Json));
    }

    public (IReadOnlyList<SaleLineItem> Lines, decimal Total) Price(IReadOnlyList<(Guid Item, decimal Quantity)> lines, decimal? manual = null)
    {
        var (items, result) = PriceResult(lines, manual);
        return (items, result.Payable);
    }

    public (IReadOnlyList<SaleLineItem> Lines, TaxDocumentResult Result) PriceResult(IReadOnlyList<(Guid Item, decimal Quantity)> lines, decimal? manual = null,
        decimal priceDelta = 0)
    {
        var pricing = Snapshot.Pricing!;
        var taxes = Snapshot.Taxes!;
        var items = new List<SaleLineItem>();
        var calc = new List<TaxCalculationLine>();
        foreach (var (itemId, quantity) in lines)
        {
            var item = Snapshot.Catalog.Changed.Single(i => i.Id == itemId);
            var unit = item.SalesUnitId ?? item.BaseUnitId;
            var r = PricingRules.Resolve(pricing, new SalesPriceQuery(item.Id, item.GroupId, unit, item.BaseUnitId, 1m, quantity, Today, fx.Currency, 1m, null));
            var price = r.Price.UnitPrice!.Value;
            items.Add(new SaleLineItem(item.Id, quantity, price, unit, r.Discount.Percent, r.Discount.AmountPerUnit, r.Discount.RuleIds, manual));
            var category = item.TaxCategoryId ?? taxes.DefaultCategoryId;
            var codes = taxes.Categories.Single(c => c.Id == category).Codes.Select(c => c.TaxCodeId).ToHashSet();
            var rules = r.Discount.Percent != 0 || r.Discount.AmountPerUnit != 0;
            calc.Add(new TaxCalculationLine
            {
                Key = calc.Count.ToString(System.Globalization.CultureInfo.InvariantCulture), Quantity = quantity, UnitPrice = price + priceDelta,
                DiscountPercent = rules ? null : manual,
                DiscountAmount = rules ? SalesLineMath.LineDiscount(quantity, price + priceDelta, r.Discount.Percent, r.Discount.AmountPerUnit, manual ?? 0) : null,
                Taxes = taxes.Rates.Where(t => t.Code.Id is { } c && codes.Contains(c)).ToList(),
            });
        }

        return (items, TaxCalculator.Calculate(new TaxCalculationInput { Rules = taxes.Rules, PricesIncludeTax = true, Lines = calc }));
    }

    /// <summary>
    /// A return of a sale's lines. D11: its ETA return receipt credits each line as P12's credit note does (the sale line's net per unit, before tax),
    /// names the sale's UUID (<c>referenceUUID</c>) and takes the next place in the device's chain.
    /// </summary>
    public SyncItem Return(Guid originalReceiptId, IReadOnlyList<(int LineNo, decimal Quantity)> lines, decimal refund, bool offline = true, OverrideItem? approval = null,
        string method = "cash", Func<EtaReceipt, EtaReceipt>? eta = null, bool eReceipt = true)
    {
        var id = Guid.NewGuid();
        Receipts.Add(id);
        var number = DeviceNumbering.Format(Code, PosNumberKind.Receipt, ++_receipt);
        EReceiptItem? receipt = null;
        if (eReceipt && Snapshot.EReceipt is { } config && Issued.TryGetValue(originalReceiptId, out var sale))
        {
            var sold = lines.Select(l => (Line: sale.Lines[l.LineNo - 1], l.Quantity)).ToList();
            var taxes = TaxCalculator.Calculate(new TaxCalculationInput
            {
                Rules = Snapshot.Taxes!.Rules, PricesIncludeTax = false,
                Lines = sold.Select(s => new TaxCalculationLine
                {
                    Quantity = s.Quantity, UnitPrice = Math.Round(s.Line.PostingNet / s.Line.Quantity, 6, MidpointRounding.AwayFromZero), Taxes = s.Line.Taxes,
                }).ToList(),
            });
            receipt = Build(config, number, EtaReceiptTypes.Return, taxes, sold.Select(s => s.Line.ItemId).ToList(), sale.Receipt.Uuid, sale.IssuedAt, eta, out var issued);
            Issued[id] = new IssuedEReceipt(receipt, issued, []);
        }

        return new SyncItem(PosSyncKind.Return, id, Tick(), ++_sequence, offline, Return: new ReturnItem(ShiftId, number, Today, originalReceiptId,
            lines.Select(l => new ReturnLineItem(l.LineNo, l.Quantity)).ToList(), [new TenderItem(method, refund)], refund, "Changed mind", approval, receipt));
    }

    /// <summary>The till's queue report (D11): how many receipts it holds and the oldest one's issue time.</summary>
    public async Task<DeviceHeartbeatResponse> HeartbeatAsync(int pending, DateTimeOffset? oldest, string? model = null, string? os = null)
    {
        var response = await Http.PostAsJsonAsync("/api/pos/device/heartbeat", new DeviceHeartbeatRequest(pending, oldest, model, os), TestApi.JsonOptions);
        await response.EnsureOk();
        return JsonSerializer.Deserialize<DeviceHeartbeatResponse>(await response.Content.ReadAsStringAsync(), TestApi.JsonOptions)!;
    }

    public SyncItem Cash(PosCashDirection direction, Guid reason, decimal amount, bool offline = true, OverrideItem? approval = null)
    {
        var id = Guid.NewGuid();
        CashMovements.Add(id);
        return new SyncItem(PosSyncKind.CashMovement, id, Tick(), ++_sequence, offline,
            CashMovement: new CashMovementItem(ShiftId, DeviceNumbering.Format(Code, PosNumberKind.CashMovement, ++_cash), direction, reason, amount, Today, null, approval));
    }

    public SyncItem Close(params (string Key, decimal Counted)[] counts) =>
        new(PosSyncKind.ShiftClose, Guid.NewGuid(), Tick(), ++_sequence, true,
            ShiftClose: new ShiftCloseItem(ShiftId, counts.Select(c => new CountItem(c.Key, c.Counted)).ToList(), Receipts.ToList(), CashMovements.ToList()));

    public SyncItem Customer(string name, string mobile) =>
        new(PosSyncKind.Customer, Guid.NewGuid(), Tick(), ++_sequence, true, Customer: new CustomerItem(name, mobile));

    public Task<SyncResponse> SyncAsync(params SyncItem[] items) => SyncAsync(null, items);

    public async Task<SyncResponse> SyncAsync(PosQueueStatus? queue, params SyncItem[] items)
    {
        var response = await Http.PostAsJsonAsync("/api/pos/device/sync", new SyncRequest(items, queue), TestApi.JsonOptions);
        await response.EnsureOk();
        return JsonSerializer.Deserialize<SyncResponse>(await response.Content.ReadAsStringAsync(), TestApi.JsonOptions)!;
    }

    public async Task<SyncItemResult> SyncOneAsync(SyncItem item) => (await SyncAsync(item)).Results.Single();
}

/// <summary>An e-receipt the till issued: what it sent, its issue time, and its lines (a return credits them).</summary>
internal sealed record IssuedEReceipt(EReceiptItem Receipt, string IssuedAt, IReadOnlyList<IssuedLine> Lines);

internal sealed record IssuedLine(Guid ItemId, decimal Quantity, decimal PostingNet, IReadOnlyList<TaxCalculationTax> Taxes);

internal static class PosTestExtensions
{
    public static T Data<T>(this SyncItemResult result) => result.Data!.Value.Deserialize<T>(TestApi.JsonOptions)!;

    public static void Accepted(this SyncItemResult result, params string[] flags)
    {
        Assert.True(result.Status == PosItemStatus.Accepted, $"{result.Kind} {result.ClientId}: {result.Status} {result.Code} {result.Message} {result.Details}");
        Assert.Equal(flags.Order(), (result.Flags ?? []).Order());
    }

    public static void Is(this SyncItemResult result, PosItemStatus status, string code)
    {
        Assert.True(result.Status == status && result.Code == code, $"Expected {status} {code}, got {result.Status} {result.Code} {result.Message} {result.Details}");
    }

    public static OverrideItem Pin(Guid supervisor, string pin) => new(supervisor, pin);

    public static string Number(this SyncItemResult result) => result.Data!.Value.GetProperty("number").GetString()!;
}
