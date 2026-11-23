using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record OpenOrderRow(Guid OrderId, string Number, DateOnly Date, Guid VendorId, string VendorCode, string VendorName, Guid LineId, int LineNo, Guid? ItemId,
    string? Description, decimal Ordered, decimal Received, decimal Closed, decimal Remaining, DateOnly? ExpectedDate, int DaysLate, string CurrencyCode,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? RemainingAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? RemainingBase);

public sealed record OpenOrdersReport(Guid CompanyId, DateOnly AsOf, bool LateOnly, IReadOnlyList<OpenOrderRow> Rows, int Orders, int LateLines);

public sealed record PurchasesRow(Guid Key, string Code, string Name, decimal Quantity, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetBase,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxBase, int Documents);

public sealed record PurchasesReport(Guid CompanyId, DateOnly From, DateOnly To, string GroupBy, string BaseCurrency, IReadOnlyList<PurchasesRow> Rows,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TotalBase);

public sealed record PriceHistoryRow(DateOnly Date, string SourceType, Guid SourceId, string Number, Guid VendorId, string VendorName, Guid ItemId, decimal Quantity, Guid? UnitId,
    string CurrencyCode, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitCostBase);

public sealed record GrniRow(Guid VendorId, string VendorCode, string VendorName, Guid OrderId, string OrderNumber, decimal Received, decimal Billed, decimal Returned,
    decimal DebitNotes, decimal Open);

/// <summary>Goods received not invoiced at a date, per vendor and order, reconciled with the GRNI accounts of the ledger (amounts are base currency, costs: view cost).</summary>
public sealed record GrniReport(Guid CompanyId, DateOnly AsOf, string BaseCurrency, IReadOnlyList<GrniRow> Rows, decimal Total, decimal Ledger, decimal Difference, bool IsReconciled);

public sealed record HoldRow(Guid BillId, string Number, string VendorInvoiceNumber, Guid VendorId, string VendorName, DateOnly Date, string CurrencyCode,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Payable, HoldStatus Status, string Reason, DateTimeOffset PlacedAt, DateTimeOffset? ReleasedAt,
    string? ReleaseReason, IReadOnlyList<MatchExceptionDto> Exceptions);

public sealed record MatchExceptionDto(Guid BillLineId, MatchExceptionKind Kind, decimal Expected, decimal Actual, decimal DifferencePercent, decimal DifferenceBase,
    decimal TolerancePercent, decimal ToleranceAmount);

/// <summary>
/// The purchasing reports (SPEC §6 "أوامر شراء مفتوحة ومتأخرة، مشتريات حسب المورد والصنف، تاريخ أسعار الشراء"; vendor payables by age are P6's aging
/// with the vendor role, <c>/api/partners/reports/aging?role=Vendor</c>), plus GRNI reconciled with the ledger and the three-way-match exceptions.
/// Amounts are purchase prices: hidden without <c>sensitive.viewPurchasePrice</c> in JSON and exports.
/// </summary>
public sealed class PurchasingReports(PurchasingDbContext db, PurchasingAccess access, PurchasingLookups lookups, PurchasingProgress progress, PurchasingSettingsService settings,
    IGeneralLedger ledger, IPostingSetup setup, TimeProvider time)
{
    public async Task<OpenOrdersReport> OpenOrdersAsync(Guid companyId, DateOnly? asOf, Guid? vendorId, bool lateOnly, CancellationToken ct)
    {
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var date = asOf ?? PurchasingText.Today(time, company.TimeZone);
        var grace = (await settings.GetAsync(companyId, ct)).LateOrderGraceDays;
        var orders = await (await access.FilterAsync(db.Orders.AsNoTracking().Include(o => o.Lines), ct))
            .Where(o => o.CompanyId == companyId && o.Status == DocumentStatus.Posted && o.ReversalOfId == null && (vendorId == null || o.VendorId == vendorId))
            .OrderBy(o => o.DocumentDate).ToListAsync(ct);
        var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.RootLineId).ToList(), ct: ct);
        var vendors = await lookups.PartnersAsync(orders.Select(o => o.VendorId).Distinct(), ct);
        var baseCurrency = company.BaseCurrency;
        var decimals = await lookups.DecimalsAsync(baseCurrency, ct);
        var rows = new List<OpenOrderRow>();
        foreach (var o in orders)
        {
            foreach (var l in o.Lines.OrderBy(l => l.LineNo))
            {
                var p = state.GetValueOrDefault(l.RootLineId) ?? LineProgress.None;
                var remaining = QuantityChain.Remaining(l.BaseQuantity, p.NetReceived, p.Closed);
                if (remaining <= 0)
                {
                    continue;
                }

                var expected = l.ExpectedDate ?? o.ExpectedDate;
                var late = expected is { } e && e.AddDays(grace) < date ? date.DayNumber - e.DayNumber : 0;
                if (lateOnly && late == 0)
                {
                    continue;
                }

                var amount = l.BaseQuantity == 0 ? 0 : PurchasingText.Round(l.NetAmount * remaining / l.BaseQuantity);
                var vendor = vendors.GetValueOrDefault(o.VendorId);
                rows.Add(new OpenOrderRow(o.Id, o.DisplayNumber, o.DocumentDate, o.VendorId, vendor?.Code ?? "", vendor?.NameAr ?? "", l.Id, l.LineNo, l.ItemId, l.Description,
                    l.BaseQuantity, p.NetReceived, p.Closed, remaining, expected, late, o.CurrencyCode, amount, FxMath.ToBase(amount, o.ExchangeRate, decimals)));
            }
        }

        return new OpenOrdersReport(companyId, date, lateOnly, rows, rows.Select(r => r.OrderId).Distinct().Count(), rows.Count(r => r.DaysLate > 0));
    }

    public async Task<PurchasesReport> PurchasesAsync(Guid companyId, DateOnly from, DateOnly to, string groupBy, CancellationToken ct)
    {
        var (fromDate, toDate) = (from, to);
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var byItem = string.Equals(groupBy, "item", StringComparison.OrdinalIgnoreCase);
        var bills = await access.FilterAsync(db.Bills.AsNoTracking(), ct);
        var decimals = await lookups.DecimalsAsync(company.BaseCurrency, ct);
        var lines = await (from l in db.BillLines.AsNoTracking()
                           join b in bills on l.DocumentId equals b.Id
                           where b.CompanyId == companyId && b.Status == DocumentStatus.Posted && b.ReversalOfId == null && b.DocumentDate >= fromDate && b.DocumentDate <= toDate
                           select new { b.Id, b.VendorId, l.ItemId, l.BaseQuantity, l.NetBase, l.TaxAmount, b.ExchangeRate }).ToListAsync(ct);
        var notes = await (await access.FilterAsync(db.DebitNotes.AsNoTracking(), ct))
            .Where(n => n.CompanyId == companyId && n.Status == DocumentStatus.Posted && n.ReversalOfId == null && n.DocumentDate >= from && n.DocumentDate <= to)
            .Include(n => n.Lines).ToListAsync(ct);
        var facts = lines.Select(l => (Key: byItem ? l.ItemId ?? Guid.Empty : l.VendorId, Document: l.Id, Quantity: l.BaseQuantity, Net: l.NetBase,
                Tax: FxMath.ToBase(l.TaxAmount, l.ExchangeRate, decimals)))
            .Concat(notes.SelectMany(n => n.Lines.Select(l => (Key: byItem ? l.ItemId ?? Guid.Empty : n.VendorId, Document: n.Id,
                Quantity: l.Kind == DebitNoteLineKind.Return ? -l.Quantity : 0m, Net: -FxMath.ToBase(l.NetAmount, n.ExchangeRate, decimals),
                Tax: -FxMath.ToBase(l.TaxAmount, n.ExchangeRate, decimals)))))
            .ToList();
        var names = byItem
            ? (await lookups.ItemsAsync(facts.Select(f => f.Key).Where(k => k != Guid.Empty), ct)).ToDictionary(x => x.Key, x => (x.Value.Code, x.Value.NameAr))
            : (await lookups.PartnersAsync(facts.Select(f => f.Key), ct)).ToDictionary(x => x.Key, x => (x.Value.Code, x.Value.NameAr));
        var rows = facts.GroupBy(f => f.Key).Select(g => new PurchasesRow(g.Key, names.TryGetValue(g.Key, out var n) ? n.Code : "", names.TryGetValue(g.Key, out var m) ? m.NameAr : "مصروفات | Expenses",
                g.Sum(x => x.Quantity), g.Sum(x => x.Net), g.Sum(x => x.Tax), g.Select(x => x.Document).Distinct().Count()))
            .OrderByDescending(r => r.NetBase).ToList();
        return new PurchasesReport(companyId, from, to, byItem ? "item" : "vendor", company.BaseCurrency, rows, rows.Sum(r => r.NetBase));
    }

    public async Task<IReadOnlyList<PriceHistoryRow>> PriceHistoryAsync(Guid itemId, Guid? vendorId, DateOnly? from, DateOnly? to, CancellationToken ct)
    {
        var (fromDate, toDate) = (from, to);
        var receipts = await access.FilterAsync(db.Receipts.AsNoTracking(), ct);
        var received = await (from l in db.ReceiptLines.AsNoTracking()
                              join r in receipts on l.DocumentId equals r.Id
                              where l.ItemId == itemId && r.Status == DocumentStatus.Posted && r.ReversalOfId == null && (vendorId == null || r.VendorId == vendorId)
                                    && (fromDate == null || r.DocumentDate >= fromDate) && (toDate == null || r.DocumentDate <= toDate)
                              select new { r.DocumentDate, r.TypeKey, r.Id, r.Number, r.VendorId, l.BaseQuantity, l.UnitId, r.CurrencyCode, l.UnitPrice, l.UnitCostBase })
            .ToListAsync(ct);
        var bills = await access.FilterAsync(db.Bills.AsNoTracking(), ct);
        var billed = await (from l in db.BillLines.AsNoTracking()
                            join b in bills on l.DocumentId equals b.Id
                            where l.ItemId == itemId && b.Status == DocumentStatus.Posted && b.ReversalOfId == null && (vendorId == null || b.VendorId == vendorId)
                                  && (fromDate == null || b.DocumentDate >= fromDate) && (toDate == null || b.DocumentDate <= toDate)
                            select new { b.DocumentDate, b.TypeKey, b.Id, b.Number, b.VendorId, l.BaseQuantity, l.Quantity, l.UnitId, b.CurrencyCode, l.NetAmount, l.NetBase })
            .ToListAsync(ct);
        var vendors = await lookups.PartnersAsync(received.Select(r => r.VendorId).Concat(billed.Select(b => b.VendorId)).Distinct(), ct);
        return received.Select(r => new PriceHistoryRow(r.DocumentDate, r.TypeKey, r.Id, r.Number ?? "", r.VendorId, vendors.GetValueOrDefault(r.VendorId)?.NameAr ?? "", itemId,
                r.BaseQuantity, r.UnitId, r.CurrencyCode, r.UnitPrice, r.UnitCostBase))
            .Concat(billed.Select(b => new PriceHistoryRow(b.DocumentDate, b.TypeKey, b.Id, b.Number ?? "", b.VendorId, vendors.GetValueOrDefault(b.VendorId)?.NameAr ?? "", itemId,
                b.BaseQuantity, b.UnitId, b.CurrencyCode, b.Quantity == 0 ? 0 : Math.Round(b.NetAmount / b.Quantity, 6, MidpointRounding.AwayFromZero),
                b.Quantity == 0 ? 0 : Math.Round(b.NetBase / b.Quantity, 6, MidpointRounding.AwayFromZero))))
            .OrderBy(r => r.Date).ThenBy(r => r.Number).ToList();
    }

    /// <summary>
    /// GRNI at a date from the documents (receipts credit it at their value; bills clear the receipt value and debit what they billed before it
    /// arrived; returns debit it at their cost; debit notes of returns credit it back), per vendor and order, against the ledger's GRNI accounts.
    /// Needs every branch: GRNI is reconciled for the whole company.
    /// </summary>
    public async Task<GrniReport> GrniAsync(Guid companyId, DateOnly? asOf, CancellationToken ct)
    {
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        if (!(await access.ScopeAsync(ct)).AllBranches)
        {
            throw ApiException.Forbidden("PU_ALL_BRANCHES_REQUIRED");
        }

        var date = asOf ?? PurchasingText.Today(time, company.TimeZone);
        var received = await (from l in db.ReceiptLines.AsNoTracking()
                              join r in db.Receipts.AsNoTracking() on l.DocumentId equals r.Id
                              where r.CompanyId == companyId && l.IsStock && r.DocumentDate <= date && r.ReversalOfId == null
                                    && (r.Status == DocumentStatus.Posted || (r.Status == DocumentStatus.Draft && r.FlowId != null))
                              select new { r.VendorId, r.RootOrderId, r.OrderId, l.ValueBase, l.ItemId }).ToListAsync(ct);
        var billed = await (from l in db.BillLines.AsNoTracking()
                            join b in db.Bills.AsNoTracking() on l.DocumentId equals b.Id
                            where b.CompanyId == companyId && l.IsStock && b.DocumentDate <= date && b.Status == DocumentStatus.Posted && b.ReversalOfId == null && l.OrderId != null
                            select new { b.VendorId, OrderId = l.OrderId!.Value, Amount = l.GrniBase + l.ExcessBase, l.ItemId }).ToListAsync(ct);
        var returned = await (from l in db.ReturnLines.AsNoTracking()
                              join r in db.Returns.AsNoTracking() on l.DocumentId equals r.Id
                              join g in db.Receipts.AsNoTracking() on r.ReceiptId equals g.Id
                              where r.CompanyId == companyId && r.DocumentDate <= date && r.Status == DocumentStatus.Posted && r.ReversalOfId == null
                              select new { r.VendorId, g.RootOrderId, g.OrderId, l.CostBase, ItemId = (Guid?)l.ItemId }).ToListAsync(ct);
        var credited = await (from l in db.DebitNoteLines.AsNoTracking()
                              join n in db.DebitNotes.AsNoTracking() on l.DocumentId equals n.Id
                              join r in db.Returns.AsNoTracking() on n.ReturnId equals r.Id
                              join g in db.Receipts.AsNoTracking() on r.ReceiptId equals g.Id
                              where n.CompanyId == companyId && n.DocumentDate <= date && n.Status == DocumentStatus.Posted && n.ReversalOfId == null && l.Kind == DebitNoteLineKind.Return
                              select new { n.VendorId, g.RootOrderId, g.OrderId, l.CostBase, l.ItemId }).ToListAsync(ct);
        var roots = await db.Orders.AsNoTracking().Where(o => o.CompanyId == companyId).Select(o => new { o.Id, o.RootOrderId }).ToDictionaryAsync(o => o.Id, o => o.RootOrderId, ct);
        var movements = received.Select(x => (x.VendorId, Root: x.RootOrderId, Received: x.ValueBase, Billed: 0m, Returned: 0m, Notes: 0m, x.ItemId))
            .Concat(billed.Select(x => (x.VendorId, Root: roots.GetValueOrDefault(x.OrderId, x.OrderId), Received: 0m, Billed: x.Amount, Returned: 0m, Notes: 0m, x.ItemId)))
            .Concat(returned.Select(x => (x.VendorId, Root: x.RootOrderId, Received: 0m, Billed: 0m, Returned: x.CostBase, Notes: 0m, x.ItemId)))
            .Concat(credited.Select(x => (x.VendorId, Root: x.RootOrderId, Received: 0m, Billed: 0m, Returned: 0m, Notes: x.CostBase, x.ItemId)))
            .ToList();
        var numbers = await db.Orders.AsNoTracking().Where(o => movements.Select(m => m.Root).Contains(o.Id)).ToDictionaryAsync(o => o.Id, o => o.Number ?? o.DraftReference, ct);
        var vendors = await lookups.PartnersAsync(movements.Select(m => m.VendorId).Distinct(), ct);
        var rows = movements.GroupBy(m => (m.VendorId, m.Root)).Select(g =>
        {
            var vendor = vendors.GetValueOrDefault(g.Key.VendorId);
            var open = g.Sum(m => m.Received) - g.Sum(m => m.Billed) - g.Sum(m => m.Returned) + g.Sum(m => m.Notes);
            return new GrniRow(g.Key.VendorId, vendor?.Code ?? "", vendor?.NameAr ?? "", g.Key.Root, numbers.GetValueOrDefault(g.Key.Root) ?? "", g.Sum(m => m.Received),
                g.Sum(m => m.Billed), g.Sum(m => m.Returned), g.Sum(m => m.Notes), open);
        }).Where(r => r.Open != 0).OrderBy(r => r.VendorCode).ThenBy(r => r.OrderNumber).ToList();

        // The GRNI accounts: the company default and those of the item groups the documents used.
        var itemIds = movements.Where(m => m.ItemId is not null).Select(m => m.ItemId!.Value).Distinct().ToList();
        var groups = (await lookups.ItemsAsync(itemIds, ct)).Values.Select(i => i.GroupId).Distinct().ToList();
        var accounts = new HashSet<Guid> { await setup.ResolveAsync(companyId, PostingPurposes.GoodsReceivedNotInvoiced, ct: ct) };
        foreach (var group in groups.Where(g => g is not null))
        {
            accounts.Add(await setup.ResolveAsync(companyId, PostingPurposes.GoodsReceivedNotInvoiced, group, ct: ct));
        }

        var total = rows.Sum(r => r.Open);
        var ledgerTotal = 0m;
        foreach (var account in accounts)
        {
            ledgerTotal -= (await ledger.BalanceAsync(companyId, account, date, ct: ct)).BalanceBase;
        }

        return new GrniReport(companyId, date, company.BaseCurrency, rows, total, ledgerTotal, ledgerTotal - total, ledgerTotal == total);
    }

    public async Task<IReadOnlyList<HoldRow>> HoldsAsync(Guid? companyId, bool activeOnly, CancellationToken ct)
    {
        var bills = await access.FilterAsync(db.Bills.AsNoTracking(), ct);
        var holds = await (from h in db.Holds.AsNoTracking()
                           join b in bills on h.BillId equals b.Id
                           where (companyId == null || h.CompanyId == companyId) && (!activeOnly || h.Status == HoldStatus.Active)
                           orderby h.PlacedAt descending
                           select new { Hold = h, Bill = b }).ToListAsync(ct);
        var ids = holds.Select(h => h.Bill.Id).ToList();
        var exceptions = await db.MatchExceptions.AsNoTracking().Where(e => ids.Contains(e.BillId)).ToListAsync(ct);
        var vendors = await lookups.PartnersAsync(holds.Select(h => h.Bill.VendorId).Distinct(), ct);
        return holds.Select(x => new HoldRow(x.Bill.Id, x.Bill.DisplayNumber, x.Bill.VendorInvoiceNumber, x.Bill.VendorId, vendors.GetValueOrDefault(x.Bill.VendorId)?.NameAr ?? "",
            x.Bill.DocumentDate, x.Bill.CurrencyCode, x.Bill.Payable, x.Hold.Status, x.Hold.Reason, x.Hold.PlacedAt, x.Hold.ReleasedAt, x.Hold.ReleaseReason,
            exceptions.Where(e => e.BillId == x.Bill.Id).Select(ToDto).ToList())).ToList();
    }

    public static MatchExceptionDto ToDto(BillMatchException e) =>
        new(e.BillLineId, e.Kind, e.Expected, e.Actual, e.DifferencePercent, e.DifferenceBase, e.TolerancePercent, e.ToleranceAmount);
}

/// <summary>The reports as tables for Excel and PDF; purchase prices and amounts carry <c>sensitive.viewPurchasePrice</c> so the exporter drops them.</summary>
public static class PurchasingReportTables
{
    private const string Price = Permissions.Sensitive.ViewPurchasePrice;

    private static IReadOnlyDictionary<string, object?> Row(params (string Key, object? Value)[] cells) => cells.ToDictionary(c => c.Key, c => c.Value);

    public static ExportTable OpenOrders(OpenOrdersReport r) => new("pu.openOrders", r.LateOnly ? "أوامر الشراء المتأخرة" : "أوامر الشراء المفتوحة",
        r.LateOnly ? "Late purchase orders" : "Open purchase orders",
        [
            new("number", "أمر الشراء", "Order"), new("date", "التاريخ", "Date", ListFieldType.Date), new("vendor", "المورد", "Vendor"), new("line", "#", "#", ListFieldType.Number),
            new("description", "الصنف / البيان", "Item / description"), new("ordered", "المطلوب", "Ordered", ListFieldType.Number),
            new("received", "المستلم", "Received", ListFieldType.Number), new("remaining", "المتبقي", "Remaining", ListFieldType.Number),
            new("expected", "موعد التوريد", "Expected", ListFieldType.Date), new("daysLate", "أيام التأخير", "Days late", ListFieldType.Number),
            new("currency", "العملة", "Currency"), new("amount", "قيمة المتبقي", "Remaining amount", ListFieldType.Money, Price),
        ],
        r.Rows.Select(x => Row(("number", x.Number), ("date", x.Date), ("vendor", $"{x.VendorCode} · {x.VendorName}"), ("line", x.LineNo), ("description", x.Description),
            ("ordered", x.Ordered), ("received", x.Received), ("remaining", x.Remaining), ("expected", x.ExpectedDate), ("daysLate", x.DaysLate), ("currency", x.CurrencyCode),
            ("amount", x.RemainingAmount))).ToList(), $"حتى {r.AsOf:yyyy-MM-dd}", $"As of {r.AsOf:yyyy-MM-dd}");

    public static ExportTable Purchases(PurchasesReport r) => new("pu.purchases", r.GroupBy == "item" ? "المشتريات حسب الصنف" : "المشتريات حسب المورد",
        r.GroupBy == "item" ? "Purchases by item" : "Purchases by vendor",
        [
            new("code", "الكود", "Code"), new("name", "الاسم", "Name"), new("quantity", "الكمية", "Quantity", ListFieldType.Number),
            new("net", "الصافي", "Net", ListFieldType.Money, Price), new("tax", "الضريبة", "Tax", ListFieldType.Money, Price), new("documents", "المستندات", "Documents", ListFieldType.Number),
        ],
        r.Rows.Select(x => Row(("code", x.Code), ("name", x.Name), ("quantity", x.Quantity), ("net", x.NetBase), ("tax", x.TaxBase), ("documents", x.Documents))).ToList(),
        $"من {r.From:yyyy-MM-dd} إلى {r.To:yyyy-MM-dd} ({r.BaseCurrency})", $"{r.From:yyyy-MM-dd} to {r.To:yyyy-MM-dd} ({r.BaseCurrency})");

    public static ExportTable PriceHistory(IReadOnlyList<PriceHistoryRow> rows) => new("pu.priceHistory", "تاريخ أسعار الشراء", "Purchase price history",
        [
            new("date", "التاريخ", "Date", ListFieldType.Date), new("number", "المستند", "Document"), new("vendor", "المورد", "Vendor"),
            new("quantity", "الكمية", "Quantity", ListFieldType.Number), new("currency", "العملة", "Currency"), new("price", "سعر الوحدة", "Unit price", ListFieldType.Money, Price),
            new("cost", "التكلفة بالعملة الأساسية", "Unit cost (base)", ListFieldType.Money, Price),
        ],
        rows.Select(x => Row(("date", x.Date), ("number", x.Number), ("vendor", x.VendorName), ("quantity", x.Quantity), ("currency", x.CurrencyCode), ("price", x.UnitPrice),
            ("cost", x.UnitCostBase))).ToList());

    public static ExportTable Grni(GrniReport r) => new("pu.grni", "بضاعة مستلمة لم تُفوتر", "Goods received not invoiced",
        [
            new("vendor", "المورد", "Vendor"), new("order", "أمر الشراء", "Order"), new("received", "المستلم", "Received", ListFieldType.Money, Permissions.Sensitive.ViewCost),
            new("billed", "المفوتر", "Billed", ListFieldType.Money, Permissions.Sensitive.ViewCost), new("returned", "المرتجع", "Returned", ListFieldType.Money, Permissions.Sensitive.ViewCost),
            new("notes", "إشعارات الخصم", "Debit notes", ListFieldType.Money, Permissions.Sensitive.ViewCost),
            new("open", "الرصيد", "Open", ListFieldType.Money, Permissions.Sensitive.ViewCost),
        ],
        r.Rows.Select(x => Row(("vendor", $"{x.VendorCode} · {x.VendorName}"), ("order", x.OrderNumber), ("received", x.Received), ("billed", x.Billed), ("returned", x.Returned),
            ("notes", x.DebitNotes), ("open", x.Open))).ToList(), $"حتى {r.AsOf:yyyy-MM-dd} (الدفتر {r.Ledger:0.00})", $"As of {r.AsOf:yyyy-MM-dd} (ledger {r.Ledger:0.00})");

    public static ExportTable Holds(IReadOnlyList<HoldRow> rows) => new("pu.holds", "فواتير موقوفة عن الدفع", "Bills on payment hold",
        [
            new("number", "الفاتورة", "Bill"), new("invoice", "فاتورة المورد", "Vendor invoice"), new("vendor", "المورد", "Vendor"), new("date", "التاريخ", "Date", ListFieldType.Date),
            new("payable", "المستحق", "Payable", ListFieldType.Money, Price), new("status", "الحالة", "Status"), new("reason", "السبب", "Reason"),
        ],
        rows.Select(x => Row(("number", x.Number), ("invoice", x.VendorInvoiceNumber), ("vendor", x.VendorName), ("date", x.Date), ("payable", x.Payable), ("status", x.Status.ToString()),
            ("reason", x.Reason))).ToList());
}
