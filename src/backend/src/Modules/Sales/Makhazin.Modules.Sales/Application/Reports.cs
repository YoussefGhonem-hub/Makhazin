using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>A group of sales: net sales, tax, cost and margin in base currency (invoices less credit notes). Cost and margin are sensitive.</summary>
public sealed record SalesAnalysisRow(
    Guid? Key,
    string Code,
    string Name,
    decimal Quantity,
    decimal NetBase,
    decimal TaxBase,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? MarginBase,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? MarginPercent,
    int Documents);

public sealed record SalesAnalysisReport(Guid CompanyId, DateOnly From, DateOnly To, string GroupBy, string BaseCurrency, IReadOnlyList<SalesAnalysisRow> Rows,
    decimal TotalNetBase, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCostBase,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? TotalMarginBase);

public sealed record InvoiceMarginRow(Guid InvoiceId, string Number, DateOnly Date, Guid? CustomerId, string Customer, decimal NetBase, decimal CreditedBase,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase, [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? MarginBase,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? MarginPercent);

public sealed record OpenOrderRow(Guid OrderId, string Number, DateOnly Date, Guid? CustomerId, string Customer, Guid LineId, int LineNo, Guid? ItemId, string? Item,
    decimal Ordered, decimal Delivered, decimal Closed, decimal Remaining, DateOnly? ExpectedDate, int DaysLate, string CurrencyCode, decimal RemainingAmount);

public sealed record OpenOrdersReport(Guid CompanyId, DateOnly AsOf, bool LateOnly, IReadOnlyList<OpenOrderRow> Rows, int Orders, int LateLines);

/// <summary>A rep's commission and target achievement for a period (calculation only: the payout is HR's, P38).</summary>
public sealed record CommissionRow(Guid RepId, string Code, string Name, CommissionBasis Basis, decimal Percent, decimal NetSalesBase, decimal CollectedBase,
    decimal CommissionBase, decimal Commission, decimal TargetBase, decimal AchievementPercent);

public sealed record CommissionReport(Guid CompanyId, DateOnly From, DateOnly To, string BaseCurrency, IReadOnlyList<CommissionRow> Rows, decimal TotalCommission);

/// <summary>
/// The sales reports (SPEC §7 "مبيعات حسب العميل والصنف والمندوب والمنطقة، هامش الربح لكل فاتورة ولكل صنف، أعمار المديونيات، وأوامر بيع لسه
/// ماتسلمتش"; receivables aging is P6's, <c>/api/partners/reports/aging?role=Customer</c>, scoped to the rep's customers the same way), plus
/// commissions and targets. The data scope of the user applies (branches, own customers); cost and margin need their permissions.
/// </summary>
public sealed class SalesReports(
    SalesDbContext db,
    SalesAccess access,
    SalesLookups lookups,
    SalesProgress progress,
    IPartnerLedger ledger,
    IEnumerable<IPostingGroupSource> groups,
    ICurrentUser user,
    TimeProvider time)
{
    private sealed record Fact(Guid DocumentId, string Number, DateOnly Date, Guid BranchId, Guid? CustomerId, Guid? RepId, Guid? ItemId, string? Description, decimal Quantity,
        decimal NetBase, decimal TaxBase, decimal CostBase, bool IsCredit);

    /// <summary>Invoice and credit-note lines of the period, in base currency, credit notes negative.</summary>
    private async Task<List<Fact>> FactsAsync(Guid companyId, DateOnly from, DateOnly to, CancellationToken ct)
    {
        var invoices = await (await access.FilterAsync(db.Invoices.AsNoTracking().Include(i => i.Lines), d => d.CustomerId, ct))
            .Where(i => i.CompanyId == companyId && i.Status == DocumentStatus.Posted && i.ReversalOfId == null && i.DocumentDate >= from && i.DocumentDate <= to)
            .ToListAsync(ct);
        var notes = await (await access.FilterAsync(db.CreditNotes.AsNoTracking().Include(i => i.Lines), d => d.CustomerId, ct))
            .Where(i => i.CompanyId == companyId && i.Status == DocumentStatus.Posted && i.ReversalOfId == null && i.DocumentDate >= from && i.DocumentDate <= to)
            .ToListAsync(ct);
        var facts = invoices.SelectMany(i => i.Lines.Select(l => new Fact(i.Id, i.Number!, i.DocumentDate, i.BranchId, i.CustomerId, i.SalesRepId, l.ItemId, l.Description,
            l.BaseQuantity, SalesText.Round(l.NetAmount * i.ExchangeRate), SalesText.Round(l.TaxAmount * i.ExchangeRate), l.CostBase, false))).ToList();
        facts.AddRange(notes.SelectMany(n => n.Lines.Select(l => new Fact(n.InvoiceId ?? n.Id, n.Number!, n.DocumentDate, n.BranchId, n.CustomerId, n.SalesRepId, l.ItemId,
            l.Description, l.Kind == CreditNoteLineKind.Return ? -l.BaseQuantity : 0, -SalesText.Round(l.NetAmount * n.ExchangeRate),
            -SalesText.Round(l.TaxAmount * n.ExchangeRate), -l.CostBase, true))));
        return facts;
    }

    public async Task<SalesAnalysisReport> AnalysisAsync(Guid companyId, DateOnly from, DateOnly to, string groupBy, CancellationToken ct)
    {
        var baseCurrency = await lookups.BaseCurrencyAsync(companyId, ct);
        var facts = await FactsAsync(companyId, from, to, ct);
        var cost = await access.SeesCostAsync(ct);
        var margin = await access.SeesMarginAsync(ct);
        var items = await lookups.ItemsAsync(facts.Where(f => f.ItemId is not null).Select(f => f.ItemId!.Value), ct);
        var partners = await lookups.PartnersAsync(facts.Where(f => f.CustomerId is not null).Select(f => f.CustomerId!.Value), ct);
        var reps = await db.Reps.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).ToDictionaryAsync(r => r.Id, ct);
        var itemGroups = (await (groups.FirstOrDefault(g => g.Kind == PostingGroupKind.Item)?.ListAsync(ct) ?? Task.FromResult<IReadOnlyList<PostingGroupInfo>>([])))
            .ToDictionary(g => g.Id);
        var key = groupBy.ToLowerInvariant();
        IEnumerable<IGrouping<(Guid? Id, string Code, string Name), Fact>> grouped = key switch
        {
            "item" => facts.GroupBy(f => (f.ItemId, f.ItemId is { } i && items.TryGetValue(i, out var it) ? it.Code : "-",
                f.ItemId is { } j && items.TryGetValue(j, out var jt) ? jt.NameAr : f.Description ?? "-")),
            "itemgroup" => facts.GroupBy(f =>
            {
                var g = f.ItemId is { } i && items.TryGetValue(i, out var it) ? it.GroupId : null;
                return (g, g is { } x && itemGroups.TryGetValue(x, out var info) ? info.Code : "-", g is { } y && itemGroups.TryGetValue(y, out var info2) ? info2.NameAr : "-");
            }),
            "rep" => facts.GroupBy(f => (f.RepId, f.RepId is { } r && reps.TryGetValue(r, out var rep) ? rep.Code : "-",
                f.RepId is { } s && reps.TryGetValue(s, out var rep2) ? rep2.NameAr : "بدون مندوب | No rep")),
            "region" => facts.GroupBy(f =>
            {
                var region = f.CustomerId is { } c && partners.TryGetValue(c, out var p) ? p.Region : null;
                return ((Guid?)null, region ?? "-", region ?? "بدون منطقة | No region");
            }),
            "branch" => facts.GroupBy(f => ((Guid?)f.BranchId, f.BranchId.ToString()[..8], f.BranchId.ToString())),
            _ => facts.GroupBy(f => (f.CustomerId, f.CustomerId is { } c && partners.TryGetValue(c, out var p) ? p.Code : "-",
                f.CustomerId is { } d && partners.TryGetValue(d, out var q) ? q.NameAr : "عميل نقدي | Walk-in")),
        };
        var rows = grouped.Select(g =>
        {
            var net = g.Sum(f => f.NetBase);
            var c = g.Sum(f => f.CostBase);
            return new SalesAnalysisRow(g.Key.Id, g.Key.Code, g.Key.Name, g.Sum(f => f.Quantity), net, g.Sum(f => f.TaxBase), cost ? c : null, margin ? net - c : null,
                margin && net != 0 ? SalesText.Round((net - c) / net * 100) : null, g.Select(f => f.DocumentId).Distinct().Count());
        }).OrderByDescending(r => r.NetBase).ToList();
        var totalNet = rows.Sum(r => r.NetBase);
        var totalCost = facts.Sum(f => f.CostBase);
        return new SalesAnalysisReport(companyId, from, to, key, baseCurrency, rows, totalNet, cost ? totalCost : null, margin ? totalNet - totalCost : null);
    }

    public async Task<IReadOnlyList<InvoiceMarginRow>> InvoiceMarginsAsync(Guid companyId, DateOnly from, DateOnly to, CancellationToken ct)
    {
        var facts = await FactsAsync(companyId, from, to, ct);
        var cost = await access.SeesCostAsync(ct);
        var margin = await access.SeesMarginAsync(ct);
        var partners = await lookups.PartnersAsync(facts.Where(f => f.CustomerId is not null).Select(f => f.CustomerId!.Value), ct);
        return facts.GroupBy(f => f.DocumentId).Select(g =>
        {
            var invoice = g.FirstOrDefault(f => !f.IsCredit) ?? g.First();
            var net = g.Where(f => !f.IsCredit).Sum(f => f.NetBase);
            var credited = -g.Where(f => f.IsCredit).Sum(f => f.NetBase);
            var c = g.Sum(f => f.CostBase);
            var m = net - credited - c;
            return new InvoiceMarginRow(g.Key, invoice.Number, invoice.Date, invoice.CustomerId,
                invoice.CustomerId is { } id && partners.TryGetValue(id, out var p) ? $"{p.Code} · {p.NameAr}" : "عميل نقدي | Walk-in", net, credited, cost ? c : null,
                margin ? m : null, margin && net - credited != 0 ? SalesText.Round(m / (net - credited) * 100) : null);
        }).OrderBy(r => r.Date).ThenBy(r => r.Number).ToList();
    }

    public async Task<OpenOrdersReport> OpenOrdersAsync(Guid companyId, DateOnly? asOf, Guid? customerId, bool lateOnly, CancellationToken ct)
    {
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var date = asOf ?? SalesText.Today(time, company.TimeZone);
        var orders = await (await access.FilterAsync(db.Orders.AsNoTracking().Include(o => o.Lines), d => d.CustomerId, ct))
            .Where(o => o.CompanyId == companyId && o.Status == DocumentStatus.Posted && o.ReversalOfId == null && (customerId == null || o.CustomerId == customerId))
            .OrderBy(o => o.DocumentDate).ToListAsync(ct);
        var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.Id).ToList(), postedOnly: true, ct: ct);
        var partners = await lookups.PartnersAsync(orders.Where(o => o.CustomerId is not null).Select(o => o.CustomerId!.Value), ct);
        var items = await lookups.ItemsAsync(orders.SelectMany(o => o.Lines).Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var rows = new List<OpenOrderRow>();
        foreach (var order in orders)
        {
            foreach (var l in order.Lines.Where(l => l.IsStock).OrderBy(l => l.LineNo))
            {
                var p = state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None;
                var remaining = Math.Max(l.BaseQuantity - p.Delivered - p.Closed, 0);
                if (remaining <= 0)
                {
                    continue;
                }

                var expected = l.ExpectedDate ?? order.ExpectedDate;
                var late = expected is { } e && e < date ? date.DayNumber - e.DayNumber : 0;
                if (lateOnly && late == 0)
                {
                    continue;
                }

                rows.Add(new OpenOrderRow(order.Id, order.Number!, order.DocumentDate, order.CustomerId,
                    order.CustomerId is { } c && partners.TryGetValue(c, out var partner) ? $"{partner.Code} · {partner.NameAr}" : "-", l.Id, l.LineNo, l.ItemId,
                    l.ItemId is { } i && items.TryGetValue(i, out var item) ? $"{item.Code} · {item.NameAr}" : l.Description, l.BaseQuantity, p.Delivered, p.Closed, remaining,
                    expected, late, order.CurrencyCode, l.BaseQuantity == 0 ? 0 : SalesText.Round(l.LineTotal * remaining / l.BaseQuantity)));
            }
        }

        return new OpenOrdersReport(companyId, date, lateOnly, rows, rows.Select(r => r.OrderId).Distinct().Count(), rows.Count(r => r.DaysLate > 0));
    }

    /// <summary>
    /// Commission and targets per rep: on sales, the net sales of the period (invoices less credit notes, before tax) at the rep's item-group rate
    /// or its own; on collections, what was collected in the period on the rep's invoices (P6 settlements against payments) at the rep's rate.
    /// A rep with "own customers only" sees only themselves.
    /// </summary>
    public async Task<CommissionReport> CommissionsAsync(Guid companyId, DateOnly from, DateOnly to, Guid? repId, CancellationToken ct)
    {
        var baseCurrency = await lookups.BaseCurrencyAsync(companyId, ct);
        var reps = await db.Reps.AsNoTracking().Include(r => r.Rates).Where(r => repId == null || r.Id == repId).OrderBy(r => r.Code).ToListAsync(ct);
        if (await access.OwnCustomersAsync(ct) is not null)
        {
            reps = reps.Where(r => r.UserId == user.UserId).ToList();
        }

        var facts = await FactsAsync(companyId, from, to, ct);
        var items = await lookups.ItemsAsync(facts.Where(f => f.ItemId is not null).Select(f => f.ItemId!.Value), ct);
        var collections = new List<SourceCollection>();
        foreach (var type in new[] { SalesDocumentTypes.Invoice, SalesDocumentTypes.PosSale })
        {
            collections.AddRange(await ledger.CollectionsAsync(companyId, type, from, to, ct));
        }

        var invoiceIds = collections.Select(c => c.SourceId).Distinct().ToList();
        var invoiceReps = await db.Invoices.AsNoTracking().Where(i => invoiceIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => i.SalesRepId, ct);
        var targets = await db.Targets.AsNoTracking().Where(t => t.CompanyId == companyId).ToListAsync(ct);
        var rows = new List<CommissionRow>();
        foreach (var rep in reps)
        {
            var mine = facts.Where(f => f.RepId == rep.Id).ToList();
            var net = mine.Sum(f => f.NetBase);
            var collected = collections.Where(c => (c.SalesRepId ?? invoiceReps.GetValueOrDefault(c.SourceId)) == rep.Id).Sum(c => c.AmountBase);
            var rates = rep.Rates.ToDictionary(r => r.ItemGroupId, r => r.Percent);
            decimal commission;
            if (rep.CommissionBasis == CommissionBasis.Sales)
            {
                commission = mine.Sum(f => CommissionMath.Commission(f.NetBase, CommissionMath.RateFor(rep.CommissionPercent, rates,
                    f.ItemId is { } i && items.TryGetValue(i, out var item) ? item.GroupId : null)));
            }
            else
            {
                commission = CommissionMath.Commission(collected, rep.CommissionPercent);
            }

            var target = targets.Where(t => t.RepId == rep.Id && InPeriod(t.Year, t.Month, from, to)).Sum(t => t.Amount);
            rows.Add(new CommissionRow(rep.Id, rep.Code, rep.NameAr, rep.CommissionBasis, rep.CommissionPercent, net, collected,
                rep.CommissionBasis == CommissionBasis.Sales ? net : collected, commission, target, CommissionMath.Achievement(net, target)));
        }

        return new CommissionReport(companyId, from, to, baseCurrency, rows, rows.Sum(r => r.Commission));
    }

    private static bool InPeriod(int year, int month, DateOnly from, DateOnly to)
    {
        var start = new DateOnly(year, month, 1);
        return start <= to && start.AddMonths(1).AddDays(-1) >= from;
    }
}

/// <summary>The reports as tables for Excel and PDF: cost and margin columns carry their permissions so the exporter drops them.</summary>
public static class SalesReportTables
{
    private const string Cost = Permissions.Sensitive.ViewCost;
    private const string Margin = Permissions.Sensitive.ViewMargin;

    private static IReadOnlyDictionary<string, object?> Row(params (string Key, object? Value)[] cells) => cells.ToDictionary(c => c.Key, c => c.Value);

    public static ExportTable Analysis(SalesAnalysisReport r) => new($"sa.sales.{r.GroupBy}", "تحليل المبيعات", "Sales analysis",
        [
            new("code", "الكود", "Code"), new("name", "الاسم", "Name"), new("quantity", "الكمية", "Quantity", ListFieldType.Number),
            new("net", "صافي المبيعات", "Net sales", ListFieldType.Money), new("tax", "الضريبة", "Tax", ListFieldType.Money),
            new("cost", "التكلفة", "Cost", ListFieldType.Money, Cost), new("margin", "هامش الربح", "Margin", ListFieldType.Money, Margin),
            new("marginPercent", "هامش %", "Margin %", ListFieldType.Number, Margin), new("documents", "المستندات", "Documents", ListFieldType.Number),
        ],
        r.Rows.Select(x => Row(("code", x.Code), ("name", x.Name), ("quantity", x.Quantity), ("net", x.NetBase), ("tax", x.TaxBase), ("cost", x.CostBase), ("margin", x.MarginBase),
            ("marginPercent", x.MarginPercent), ("documents", x.Documents))).ToList(),
        $"حسب {r.GroupBy} من {r.From:yyyy-MM-dd} إلى {r.To:yyyy-MM-dd} ({r.BaseCurrency})", $"By {r.GroupBy}, {r.From:yyyy-MM-dd} to {r.To:yyyy-MM-dd} ({r.BaseCurrency})");

    public static ExportTable InvoiceMargins(IReadOnlyList<InvoiceMarginRow> rows) => new("sa.invoiceMargins", "هامش الربح لكل فاتورة", "Margin per invoice",
        [
            new("number", "الفاتورة", "Invoice"), new("date", "التاريخ", "Date", ListFieldType.Date), new("customer", "العميل", "Customer"),
            new("net", "الصافي", "Net", ListFieldType.Money), new("credited", "المرتجع والخصم", "Credited", ListFieldType.Money),
            new("cost", "التكلفة", "Cost", ListFieldType.Money, Cost), new("margin", "هامش الربح", "Margin", ListFieldType.Money, Margin),
            new("marginPercent", "هامش %", "Margin %", ListFieldType.Number, Margin),
        ],
        rows.Select(x => Row(("number", x.Number), ("date", x.Date), ("customer", x.Customer), ("net", x.NetBase), ("credited", x.CreditedBase), ("cost", x.CostBase),
            ("margin", x.MarginBase), ("marginPercent", x.MarginPercent))).ToList());

    public static ExportTable OpenOrders(OpenOrdersReport r) => new("sa.openOrders", r.LateOnly ? "أوامر بيع متأخرة التسليم" : "أوامر بيع لم تُسلَّم",
        r.LateOnly ? "Late sales orders" : "Sales orders not delivered",
        [
            new("number", "أمر البيع", "Order"), new("date", "التاريخ", "Date", ListFieldType.Date), new("customer", "العميل", "Customer"), new("line", "#", "#", ListFieldType.Number),
            new("item", "الصنف", "Item"), new("ordered", "المطلوب", "Ordered", ListFieldType.Number), new("delivered", "المسلّم", "Delivered", ListFieldType.Number),
            new("remaining", "المتبقي", "Remaining", ListFieldType.Number), new("expected", "موعد التسليم", "Expected", ListFieldType.Date),
            new("daysLate", "أيام التأخير", "Days late", ListFieldType.Number), new("currency", "العملة", "Currency"), new("amount", "قيمة المتبقي", "Remaining amount", ListFieldType.Money),
        ],
        r.Rows.Select(x => Row(("number", x.Number), ("date", x.Date), ("customer", x.Customer), ("line", x.LineNo), ("item", x.Item), ("ordered", x.Ordered),
            ("delivered", x.Delivered), ("remaining", x.Remaining), ("expected", x.ExpectedDate), ("daysLate", x.DaysLate), ("currency", x.CurrencyCode),
            ("amount", x.RemainingAmount))).ToList(), $"حتى {r.AsOf:yyyy-MM-dd}", $"As of {r.AsOf:yyyy-MM-dd}");

    public static ExportTable Commissions(CommissionReport r) => new("sa.commissions", "عمولات المندوبين والتارجت", "Rep commissions and targets",
        [
            new("code", "الكود", "Code"), new("name", "المندوب", "Rep"), new("basis", "الأساس", "Basis"), new("percent", "النسبة", "Rate %", ListFieldType.Number),
            new("net", "صافي المبيعات", "Net sales", ListFieldType.Money), new("collected", "المحصّل", "Collected", ListFieldType.Money),
            new("commission", "العمولة", "Commission", ListFieldType.Money), new("target", "التارجت", "Target", ListFieldType.Money),
            new("achievement", "نسبة التحقيق %", "Achievement %", ListFieldType.Number),
        ],
        r.Rows.Select(x => Row(("code", x.Code), ("name", x.Name), ("basis", x.Basis.ToString()), ("percent", x.Percent), ("net", x.NetSalesBase), ("collected", x.CollectedBase),
            ("commission", x.Commission), ("target", x.TargetBase), ("achievement", x.AchievementPercent))).ToList(),
        $"من {r.From:yyyy-MM-dd} إلى {r.To:yyyy-MM-dd} ({r.BaseCurrency})", $"{r.From:yyyy-MM-dd} to {r.To:yyyy-MM-dd} ({r.BaseCurrency})");
}
