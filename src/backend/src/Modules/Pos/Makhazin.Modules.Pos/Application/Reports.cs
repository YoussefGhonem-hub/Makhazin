using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Pos.Application;

public sealed record ShiftReportItem(Guid ItemId, string Code, string NameAr, string NameEn, decimal Quantity, decimal NetAmount);

/// <summary>The X report (an open shift, nothing closed) or the Z report (a closed shift, with its counts and variances).</summary>
public sealed record ShiftReportDto(Guid ShiftId, string Number, string Kind, PosShiftStatus Status, Guid TerminalId, string TerminalCode, string TerminalNameAr,
    string TerminalNameEn, Guid DeviceId, string DeviceCode, Guid CashierId, string CashierName, Guid CompanyId, Guid BranchId, DateTimeOffset OpenedAt,
    DateTimeOffset? ClosedAt, DateTimeOffset? FinalizedAt, PosGlMode GlMode, string CurrencyCode, decimal OpeningFloat, ShiftTotals Totals,
    IReadOnlyList<ShiftReportItem> TopItems, IReadOnlyList<Guid> MissingItems, bool Forced, IReadOnlyList<string> Flags);

public sealed record ReceiptLineDto(Guid Id, int LineNo, Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, Guid UnitId, decimal Quantity, decimal BaseQuantity,
    decimal UnitPrice, decimal? ListPrice, decimal RuleDiscountPercent, decimal RuleDiscountAmount, decimal? ManualDiscountPercent, decimal DiscountAmount, decimal Net,
    decimal Tax, decimal Total, bool IsFree, string? Barcode, decimal? ScaleWeight, Guid? OriginalLineId, bool PriceChanged, decimal Returned);

public sealed record ReceiptPaymentDto(string MethodKey, PosPaymentKind Kind, Guid TreasuryAccountId, decimal Tendered, decimal Amount, string? Reference);

public sealed record ReceiptTaxDto(Guid? TaxCodeId, string Code, decimal Rate, decimal BaseAmount, decimal TaxAmount);

public sealed record ReceiptDto(Guid Id, PosReceiptKind Kind, string Number, string? DeviceNumber, Guid ShiftId, string? ShiftNumber, Guid DeviceId, Guid TerminalId,
    Guid CompanyId, Guid BranchId, Guid WarehouseId, Guid CashierId, Guid? CustomerId, string? CustomerMobile, string? BuyerName, string? BuyerTaxNumber,
    Guid? OriginalReceiptId, Guid? CreditNoteId, string? CreditNoteNumber, DateOnly Date, DateTimeOffset MadeAt, DateTimeOffset SyncedAt, bool Offline, string CurrencyCode,
    decimal Gross, decimal Discount, decimal ManualDiscount, decimal Net, decimal Tax, decimal Total, decimal Tendered, decimal Change, decimal Paid, decimal? DeviceTotal,
    bool JournalDeferred, EInvoiceStatus EInvoiceStatus, IReadOnlyList<string> Flags, Guid? OverrideBy, string? OverrideKind, bool OverrideVerified, int VoidedLines,
    decimal VoidedAmount, string? Reason, IReadOnlyList<ReceiptLineDto> Lines, IReadOnlyList<ReceiptPaymentDto> Payments, IReadOnlyList<ReceiptTaxDto> Taxes,
    EReceiptDto? EReceipt = null);

/// <summary>
/// The Egyptian e-receipt fields of the 80 mm receipt (D11), from what the device printed (its stored JSON): the UUID and its QR, the POS serial,
/// the receipt number and UTC time, the seller's RIN, branch code, activity code and address, the buyer's id and name (from the threshold up).
/// </summary>
public sealed record EReceiptPrintDto(string? Uuid, string? Qr, string PosSerial, string ReceiptNumber, DateTimeOffset DateTimeIssued, string? Rin, string? CompanyTradeName,
    string? BranchCode, string? ActivityCode, string? Address, string? BuyerId, string? BuyerName, string? PaymentMethod, EReceiptState State, string? ReferenceUuid);

public sealed record ReceiptPrintLine(string NameAr, string NameEn, string? UnitCode, decimal Quantity, decimal UnitPrice, decimal Discount, decimal Total, decimal? Weight,
    bool IsFree);

public sealed record ReceiptPrintTender(string MethodKey, string NameAr, string NameEn, decimal Tendered, decimal Amount);

/// <summary>
/// The 80 mm receipt as a model (ADR 0015 §3.4): what the till prints offline from its snapshot and what the server gives for a reprint —
/// bilingual titles (a simplified tax invoice in Saudi Arabia, an e-receipt in Egypt), the seller, the lines, the taxes, the tenders and the change,
/// the receipt texts, the ZATCA QR (tags 1–5) for Saudi Arabia and the e-receipt's state, id and QR for Egypt (P44 fills them once sent).
/// </summary>
public sealed record ReceiptPrintModelDto(string TitleAr, string TitleEn, PosReceiptKind Kind, string Number, DateOnly Date, DateTimeOffset IssuedAt, string Country,
    string CurrencyCode, SnapshotSeller? Seller, string TerminalCode, string CashierName, string? CustomerName, string? CustomerMobile, string? BuyerTaxNumber,
    string? OriginalNumber, string? CreditNoteNumber, IReadOnlyList<ReceiptPrintLine> Lines, decimal Gross, decimal Discount, decimal Net, decimal Tax, decimal Total,
    IReadOnlyList<ReceiptTaxDto> Taxes, IReadOnlyList<ReceiptPrintTender> Tenders, decimal Tendered, decimal Change, string? HeaderAr, string? HeaderEn,
    string? FooterAr, string? FooterEn, string? ZatcaQr, EInvoiceStatus EInvoiceStatus, string? AuthorityId, string? AuthorityQr, IReadOnlyList<string> Flags,
    EReceiptPrintDto? EReceipt = null);

public sealed record NegativeStockRow(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, Guid WarehouseId, Guid TerminalId, string? TerminalCode,
    Guid DeviceId, string? DeviceCode, Guid ShiftId, string? ShiftNumber, Guid ReceiptId, string ReceiptNumber, DateOnly Date, DateTimeOffset MadeAt, DateTimeOffset SyncedAt,
    decimal Quantity, decimal OnHandAfter, decimal ShortQuantity, bool Offline);

public sealed record NegativeStockItem(Guid ItemId, string ItemCode, string ItemNameAr, string ItemNameEn, Guid WarehouseId, int Receipts, decimal ShortQuantity,
    decimal OnHandNow);

/// <summary>The post-sync negative-stock report: every receipt that took an item below zero, and per item and warehouse the total short and the stock now.</summary>
public sealed record NegativeStockReportDto(Guid CompanyId, DateOnly From, DateOnly To, bool OfflineOnly, IReadOnlyList<NegativeStockRow> Rows,
    IReadOnlyList<NegativeStockItem> Items);

/// <summary>Shift reports, receipts and the negative-stock report (ADR 0015 §7).</summary>
public sealed class PosReports(
    PosDbContext db,
    PosAccess access,
    PosSettingsService settings,
    IItemCatalog catalog,
    IStockQueries stock,
    IOrganizationDirectory organization,
    IPartnerDirectory partners,
    ITenantUserDirectory users,
    ISalesEInvoices einvoices,
    ITaxQrRenderer qr,
    IPrintRenderer renderer,
    ITableExporter exporter)
{
    public const string ReceiptPrintable = "pos.receipt";
    public const string ShiftPrintable = "pos.shiftReport";

    // --------------------------------------------------------------------------------------------
    // Shifts
    // --------------------------------------------------------------------------------------------

    public async Task<Shift> ShiftAsync(Guid id, CancellationToken ct) =>
        await (await access.ShiftsAsync(db.Shifts.AsNoTracking(), ct)).FirstOrDefaultAsync(s => s.Id == id, ct) ?? throw ApiException.NotFound();

    public async Task<ShiftReportDto> ShiftReportAsync(Guid id, CancellationToken ct)
    {
        var shift = await ShiftAsync(id, ct);
        var terminal = await db.Terminals.AsNoTracking().Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == shift.TerminalId, ct);
        var device = await db.Devices.AsNoTracking().FirstAsync(d => d.Id == shift.DeviceId, ct);
        var receipts = await db.Receipts.AsNoTracking().Include(r => r.Payments).Where(r => r.ShiftId == id).ToListAsync(ct);
        var ids = receipts.Select(r => r.Id).ToList();
        var lines = await db.ReceiptLines.AsNoTracking().Where(l => ids.Contains(l.ReceiptId)).ToListAsync(ct);
        var taxes = await db.ReceiptTaxes.AsNoTracking().Where(t => ids.Contains(t.ReceiptId)).ToListAsync(ct);
        var movements = await db.CashMovements.AsNoTracking().Where(m => m.ShiftId == id).ToListAsync(ct);
        IReadOnlyDictionary<string, decimal>? counts;
        if (shift.Status == PosShiftStatus.Closed)
        {
            counts = await db.ShiftCounts.AsNoTracking().Where(c => c.ShiftId == id).ToDictionaryAsync(c => c.MethodKey, c => c.Counted, ct);
        }
        else
        {
            counts = shift.DeclaredCounts is null ? null : System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, decimal>>(shift.DeclaredCounts, PosJson.Options);
        }

        var totals = ShiftService.Totals(shift, terminal, receipts, movements, counts, lines, taxes);
        var items = await catalog.FindManyAsync(totals.TopItems.Select(i => i.ItemId), ct);
        var names = await users.DisplayNamesAsync([shift.CashierId], ct);
        var missing = System.Text.Json.JsonSerializer.Deserialize<List<Guid>>(shift.MissingItems ?? "[]", PosJson.Options) ?? [];
        return new ShiftReportDto(shift.Id, shift.Number, shift.Status == PosShiftStatus.Closed ? "Z" : "X", shift.Status, terminal.Id, terminal.Code, terminal.NameAr,
            terminal.NameEn, device.Id, device.Code, shift.CashierId, names.GetValueOrDefault(shift.CashierId) ?? "", shift.CompanyId, shift.BranchId, shift.OpenedAt,
            shift.ClosedAt, shift.FinalizedAt, shift.GlMode, shift.CurrencyCode, shift.OpeningFloat, totals,
            totals.TopItems.Select(i => new ShiftReportItem(i.ItemId, items.GetValueOrDefault(i.ItemId)?.Code ?? "", items.GetValueOrDefault(i.ItemId)?.NameAr ?? "",
                items.GetValueOrDefault(i.ItemId)?.NameEn ?? "", i.Quantity, i.NetAmount)).ToList(),
            missing, shift.Forced, (shift.Flags ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries));
    }

    /// <summary>The shift report on the 80 mm roll (or the tenant's A4 template).</summary>
    public async Task<ExportedFile> PrintShiftAsync(Guid id, Guid? templateId, CancellationToken ct)
    {
        var r = await ShiftReportAsync(id, ct);
        var t = r.Totals;
        string M(decimal v) => v.ToString("N2", CultureInfo.InvariantCulture);
        var model = new PrintModel(r.Kind == "Z" ? "تقرير Z - إقفال وردية" : "تقرير X - وردية مفتوحة", r.Kind == "Z" ? "Z report - shift close" : "X report - open shift",
            r.Number, DateOnly.FromDateTime((r.ClosedAt ?? r.OpenedAt).UtcDateTime), r.CompanyId, r.BranchId, r.CurrencyCode,
            [
                new("terminal", "نقطة البيع", "Terminal", $"{r.TerminalCode} · {r.DeviceCode}"), new("cashier", "الكاشير", "Cashier", r.CashierName),
                new("opened", "الفتح", "Opened", r.OpenedAt.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)),
                new("closed", "الإقفال", "Closed", r.ClosedAt?.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)),
                new("ledger", "القيد", "Ledger", r.GlMode == PosGlMode.PerShift ? "ملخص الوردية | Per shift" : "لكل إيصال | Per receipt"),
            ],
            [
                new PrintColumn("method", "طريقة الدفع", "Tender"), new PrintColumn("expected", "المتوقع", "Expected", true), new PrintColumn("counted", "الفعلي", "Counted", true),
                new PrintColumn("variance", "الفرق", "Variance", true),
            ],
            t.Methods.Select(m => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["method"] = $"{m.NameAr} | {m.NameEn}", ["expected"] = M(m.Expected), ["counted"] = m.Counted is { } c ? M(c) : "-", ["variance"] = m.Variance is { } v ? M(v) : "-",
            }).ToList(),
            [
                new("sales", "المبيعات", "Sales", $"{t.Sales} · {M(t.SalesTotal)}"), new("returns", "المرتجعات", "Returns", $"{t.Returns} · {M(t.ReturnsTotal)}"),
                new("discounts", "الخصومات", "Discounts", M(t.Discounts)), new("tax", "الضريبة", "Tax", M(t.SalesTax - t.ReturnsTax)),
                new("net", "صافي المبيعات", "Net total", M(t.NetTotal)), new("float", "رصيد الافتتاح", "Opening float", M(r.OpeningFloat)),
                new("cashIn", "إيداع نقدي", "Cash in", M(t.CashIn)), new("cashOut", "صرف نقدي", "Cash out", M(t.CashOut)),
                new("voids", "الملغي", "Voids", $"{t.VoidedLines + t.VoidedReceipts} · {M(t.VoidedLinesAmount + t.VoidedReceiptsAmount)}"),
            ],
            null, null, r.Status.ToString(),
            [
                new PrintTable("الضرائب", "Taxes", [new PrintColumn("code", "الكود", "Code"), new PrintColumn("rate", "النسبة", "Rate", true), new PrintColumn("tax", "الضريبة", "Tax", true)],
                    t.Taxes.Select(x => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
                    {
                        ["code"] = x.Code, ["rate"] = x.Rate.ToString("0.##", CultureInfo.InvariantCulture), ["tax"] = M(x.NetTax),
                    }).ToList()),
                new PrintTable("الأكثر مبيعًا", "Top items", [new PrintColumn("item", "الصنف", "Item"), new PrintColumn("quantity", "الكمية", "Quantity", true),
                        new PrintColumn("net", "الصافي", "Net", true)],
                    r.TopItems.Select(i => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
                    {
                        ["item"] = $"{i.Code} {i.NameAr}", ["quantity"] = i.Quantity.ToString("0.###", CultureInfo.InvariantCulture), ["net"] = M(i.NetAmount),
                    }).ToList()),
            ]);
        return await renderer.RenderAsync(ShiftPrintable, model, templateId, ct);
    }

    /// <summary>The shift report as Excel or PDF (sections and figures).</summary>
    public async Task<ExportedFile> ExportShiftAsync(Guid id, string format, string language, CancellationToken ct)
    {
        var r = await ShiftReportAsync(id, ct);
        var t = r.Totals;
        var rows = new List<IReadOnlyDictionary<string, object?>>();
        void Row(string section, string item, decimal? value, string? text = null) =>
            rows.Add(new Dictionary<string, object?> { ["section"] = section, ["item"] = item, ["value"] = value, ["text"] = text });
        Row("Sales", "Receipts", t.Sales);
        Row("Sales", "Gross", t.GrossSales);
        Row("Sales", "Discounts", t.Discounts);
        Row("Sales", "Manual discounts", t.ManualDiscounts);
        Row("Sales", "Net", t.NetSales);
        Row("Sales", "Tax", t.SalesTax);
        Row("Sales", "Total", t.SalesTotal);
        Row("Returns", "Receipts", t.Returns);
        Row("Returns", "Net", t.ReturnsNet);
        Row("Returns", "Tax", t.ReturnsTax);
        Row("Returns", "Total", t.ReturnsTotal);
        Row("Cash", "Opening float", r.OpeningFloat);
        Row("Cash", "Cash in", t.CashIn);
        Row("Cash", "Cash out", t.CashOut);
        foreach (var m in t.Methods)
        {
            Row("Tenders", m.NameEn, m.Expected, $"expected; counted {m.Counted?.ToString(CultureInfo.InvariantCulture) ?? "-"}; variance {m.Variance?.ToString(CultureInfo.InvariantCulture) ?? "-"}");
        }

        foreach (var x in t.Taxes)
        {
            Row("Taxes", $"{x.Code} {x.Rate.ToString("0.##", CultureInfo.InvariantCulture)}%", x.NetTax);
        }

        foreach (var i in r.TopItems)
        {
            Row("Top items", $"{i.Code} {i.NameEn}", i.NetAmount, i.Quantity.ToString(CultureInfo.InvariantCulture));
        }

        Row("Voids", "Lines", t.VoidedLines, t.VoidedLinesAmount.ToString(CultureInfo.InvariantCulture));
        Row("Voids", "Receipts", t.VoidedReceipts, t.VoidedReceiptsAmount.ToString(CultureInfo.InvariantCulture));
        var table = new ExportTable("pos.shiftReport", $"تقرير {r.Kind} {r.Number}", $"{r.Kind} report {r.Number}",
            [
                new ExportColumn("section", "القسم", "Section"), new ExportColumn("item", "البند", "Item"), new ExportColumn("value", "القيمة", "Value", ListFieldType.Money),
                new ExportColumn("text", "ملاحظة", "Note"),
            ], rows, $"{r.TerminalCode} · {r.CashierName}", $"{r.TerminalCode} · {r.CashierName}");
        return await exporter.ExportAsync(table, format, language, ct);
    }

    // --------------------------------------------------------------------------------------------
    // Receipts
    // --------------------------------------------------------------------------------------------

    public async Task<Receipt> ReceiptEntityAsync(Guid id, CancellationToken ct) =>
        await (await access.ReceiptsAsync(db.Receipts.AsNoTracking().Include(r => r.Lines).Include(r => r.Payments).Include(r => r.Taxes), ct))
            .FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.ReceiptNotFound);

    public async Task<ReceiptDto> ReceiptAsync(Guid id, CancellationToken ct)
    {
        var r = await ReceiptEntityAsync(id, ct);
        var items = await catalog.FindManyAsync(r.Lines.Select(l => l.ItemId), ct);
        var lineIds = r.Lines.Select(l => l.Id).ToList();
        var returned = await db.ReceiptLines.AsNoTracking().Where(l => l.OriginalLineId != null && lineIds.Contains(l.OriginalLineId.Value))
            .GroupBy(l => l.OriginalLineId!.Value).Select(g => new { g.Key, Quantity = g.Sum(l => l.Quantity) }).ToDictionaryAsync(g => g.Key, g => g.Quantity, ct);
        var shiftNumber = await db.Shifts.AsNoTracking().Where(s => s.Id == r.ShiftId).Select(s => s.Number).FirstOrDefaultAsync(ct);
        var eReceipt = await EReceiptAsync(r.Id, ct);
        return new ReceiptDto(r.Id, r.Kind, r.Number, r.DeviceNumber, r.ShiftId, shiftNumber, r.DeviceId, r.TerminalId, r.CompanyId, r.BranchId, r.WarehouseId, r.CashierId,
            r.CustomerId, r.CustomerMobile, r.BuyerName, r.BuyerTaxNumber, r.OriginalReceiptId, r.CreditNoteId, r.CreditNoteNumber, r.Date, r.MadeAt, r.CreatedAt, r.Offline,
            r.CurrencyCode, r.Gross, r.Discount, r.ManualDiscount, r.Net, r.Tax, r.Total, r.Tendered, r.Change, r.Paid, r.DeviceTotal, r.JournalDeferred, r.EInvoiceStatus,
            r.FlagList, r.OverrideBy, r.OverrideKind, r.OverrideVerified, r.VoidedLines, r.VoidedAmount, r.Reason,
            r.Lines.OrderBy(l => l.LineNo).Select(l => new ReceiptLineDto(l.Id, l.LineNo, l.ItemId, items.GetValueOrDefault(l.ItemId)?.Code ?? "",
                items.GetValueOrDefault(l.ItemId)?.NameAr ?? "", items.GetValueOrDefault(l.ItemId)?.NameEn ?? "", l.UnitId, l.Quantity, l.BaseQuantity, l.UnitPrice,
                l.ListPrice, l.RuleDiscountPercent, l.RuleDiscountAmount, l.ManualDiscountPercent, l.DiscountAmount, l.Net, l.Tax, l.Total, l.IsFree, l.Barcode,
                l.ScaleWeight, l.OriginalLineId, l.PriceChanged, returned.GetValueOrDefault(l.Id))).ToList(),
            r.Payments.OrderBy(p => p.LineNo).Select(p => new ReceiptPaymentDto(p.MethodKey, p.Kind, p.TreasuryAccountId, p.Tendered, p.Amount, p.Reference)).ToList(),
            r.Taxes.OrderBy(t => t.Code).Select(t => new ReceiptTaxDto(t.TaxCodeId, t.Code, t.Rate, t.BaseAmount, t.TaxAmount)).ToList(),
            eReceipt is null ? null : EReceiptService.ToDto(eReceipt, includeJson: false));
    }

    /// <summary>The e-receipt the receipt printed (D11): its own, never a correction issued later.</summary>
    private Task<EReceipt?> EReceiptAsync(Guid receiptId, CancellationToken ct) =>
        db.EReceipts.AsNoTracking().Where(e => e.ReceiptId == receiptId && e.CorrectionOfId == null).FirstOrDefaultAsync(ct);

    /// <summary>The printed e-receipt fields from the stored JSON (what the device printed), or null for another kind of receipt.</summary>
    private static EReceiptPrintDto? EReceiptPrint(EReceipt? e)
    {
        if (e is null)
        {
            return null;
        }

        EtaReceipt? json = null;
        try
        {
            json = e.RawJson is null ? null : EtaReceiptJson.Read(e.RawJson);
        }
        catch (ApiException)
        {
            // An e-receipt that is not readable prints what the server knows of it.
        }

        var a = json?.Seller?.BranchAddress;
        var address = a is null ? null : PosText.Join(a.Street, a.BuildingNumber, a.RegionCity, a.Governate);
        return new EReceiptPrintDto(e.Uuid, e.QrPayload, e.PosSerial, e.ReceiptNumber, e.DateTimeIssued, json?.Seller?.Rin, json?.Seller?.CompanyTradeName,
            json?.Seller?.BranchCode, json?.Seller?.ActivityCode, string.IsNullOrEmpty(address) ? null : address, json?.Buyer?.Id, json?.Buyer?.Name, json?.PaymentMethod,
            e.State, e.ReferenceUuid);
    }

    public async Task<ReceiptPrintModelDto> ReceiptPrintModelAsync(Guid id, CancellationToken ct)
    {
        var r = await ReceiptEntityAsync(id, ct);
        var company = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var profile = await organization.TaxProfileAsync(r.BranchId, ct);
        var seller = profile is null ? null : new SnapshotSeller(profile.CompanyNameAr, profile.CompanyNameEn, profile.RegistrationNumber, profile.CommercialRegistration,
            profile.BranchCode, profile.BranchNameAr, profile.BranchNameEn, profile.ActivityCode, profile.TaxBranchCode, profile.Street, profile.BuildingNumber,
            profile.District, profile.City, profile.Region, profile.PostalCode);
        var s = await settings.GetAsync(r.CompanyId, ct);
        var terminal = await db.Terminals.AsNoTracking().Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == r.TerminalId, ct);
        var items = await catalog.FindManyAsync(r.Lines.Select(l => l.ItemId), ct);
        var cashier = (await users.DisplayNamesAsync([r.CashierId], ct)).GetValueOrDefault(r.CashierId) ?? "";
        var customer = r.CustomerId is { } customerId ? await partners.FindAsync(customerId, ct) : null;
        var original = r.OriginalReceiptId is { } originalId ? await db.Receipts.AsNoTracking().Where(o => o.Id == originalId).Select(o => o.Number).FirstOrDefaultAsync(ct) : null;
        var saudi = company.Country == "SA";
        var (titleAr, titleEn) = (r.Kind, saudi) switch
        {
            (PosReceiptKind.Sale, true) => ("فاتورة ضريبية مبسطة", "Simplified tax invoice"),
            (PosReceiptKind.Sale, false) => ("إيصال بيع إلكتروني", "E-receipt"),
            (_, true) => ("إشعار دائن مبسط", "Simplified credit note"),
            _ => ("إيصال مرتجع", "Return receipt"),
        };
        string? zatca = null;
        if (saudi && seller?.VatNumber is { } vat)
        {
            zatca = ZatcaQr.Build(seller.NameAr, vat, r.MadeAt, r.Total, r.Tax);
        }

        string? authorityId = null, authorityQr = null;
        var eReceipt = await EReceiptAsync(r.Id, ct);
        if (eReceipt is not null)
        {
            // D11: the UUID and the QR the device printed (a reprint shows the same).
            authorityId = eReceipt.Uuid;
            authorityQr = eReceipt.QrPayload;
        }
        else if (r.EInvoiceStatus is EInvoiceStatus.Submitted or EInvoiceStatus.Accepted
                 && await einvoices.FindAsync(r.Kind == PosReceiptKind.Sale ? SalesDocumentTypes.PosSale : SalesDocumentTypes.CreditNote,
                     r.Kind == PosReceiptKind.Sale ? r.Id : r.CreditNoteId ?? r.Id, ct) is { } document)
        {
            authorityId = document.AuthorityId;
            authorityQr = document.QrPayload;
        }

        return new ReceiptPrintModelDto(titleAr, titleEn, r.Kind, r.Number, r.Date, r.MadeAt, company.Country, r.CurrencyCode, seller, terminal.Code, cashier,
            customer?.NameAr ?? r.BuyerName, r.CustomerMobile ?? customer?.Mobile, r.BuyerTaxNumber ?? customer?.TaxNumber, original, r.CreditNoteNumber,
            r.Lines.OrderBy(l => l.LineNo).Select(l =>
            {
                var item = items.GetValueOrDefault(l.ItemId);
                return new ReceiptPrintLine(item?.NameAr ?? "", item?.NameEn ?? "", item?.Unit(l.UnitId)?.Code, l.Quantity, l.UnitPrice, l.DiscountAmount, l.Total, l.ScaleWeight,
                    l.IsFree);
            }).ToList(),
            r.Gross, r.Discount, r.Net, r.Tax, r.Total, r.Taxes.OrderBy(t => t.Code).Select(t => new ReceiptTaxDto(t.TaxCodeId, t.Code, t.Rate, t.BaseAmount, t.TaxAmount)).ToList(),
            r.Payments.OrderBy(p => p.LineNo).Select(p =>
            {
                var method = terminal.PaymentMethods.FirstOrDefault(m => m.Key == p.MethodKey);
                return new ReceiptPrintTender(p.MethodKey, method?.NameAr ?? p.MethodKey, method?.NameEn ?? p.MethodKey, p.Tendered, p.Amount);
            }).ToList(),
            r.Tendered, r.Change, s.ReceiptHeaderAr, s.ReceiptHeaderEn, s.ReceiptFooterAr, s.ReceiptFooterEn, zatca, r.EInvoiceStatus, authorityId, authorityQr, r.FlagList,
            EReceiptPrint(eReceipt));
    }

    /// <summary>The receipt as an 80 mm PDF (a reprint), with the ZATCA QR image in Saudi Arabia.</summary>
    public async Task<ExportedFile> PrintReceiptAsync(Guid id, Guid? templateId, CancellationToken ct)
    {
        var m = await ReceiptPrintModelAsync(id, ct);
        var r = await ReceiptEntityAsync(id, ct);
        string M(decimal v) => v.ToString("N2", CultureInfo.InvariantCulture);
        var header = new List<PrintField>
        {
            new("seller", "البائع", "Seller", m.Seller is null ? null : $"{m.Seller.NameAr} | {m.Seller.NameEn}"),
            new("vat", "الرقم الضريبي", "VAT number", m.Seller?.VatNumber), new("branch", "الفرع", "Branch", m.Seller?.BranchNameAr),
            new("terminal", "نقطة البيع", "Terminal", m.TerminalCode), new("cashier", "الكاشير", "Cashier", m.CashierName),
            new("issued", "الوقت", "Issued", m.IssuedAt.ToString("yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture)),
        };
        if (m.CustomerName is not null || m.CustomerMobile is not null)
        {
            header.Add(new PrintField("customer", "العميل", "Customer", PosText.Join(m.CustomerName, m.CustomerMobile)));
        }

        if (m.OriginalNumber is not null)
        {
            header.Add(new PrintField("original", "الإيصال الأصلي", "Original receipt", m.OriginalNumber));
        }

        if (m.EReceipt is { } e)
        {
            // The ETA's e-receipt (D11): the mandatory fields as the device printed them, the UUID, and the QR image below.
            header.Add(new PrintField("eta.rin", "رقم التسجيل الضريبي", "Tax registration (RIN)", e.Rin));
            header.Add(new PrintField("eta.address", "العنوان", "Address", e.Address));
            header.Add(new PrintField("eta.branchCode", "كود الفرع", "Branch code", e.BranchCode));
            header.Add(new PrintField("eta.activityCode", "كود النشاط", "Activity code", e.ActivityCode));
            header.Add(new PrintField("eta.posSerial", "مسلسل نقطة البيع", "POS serial", e.PosSerial));
            header.Add(new PrintField("eta.receiptNumber", "رقم الإيصال", "Receipt number", e.ReceiptNumber));
            header.Add(new PrintField("eta.issued", "وقت الإصدار (UTC)", "Issued (UTC)", EtaReceiptJson.Time(e.DateTimeIssued)));
            if (e.BuyerId is not null || e.BuyerName is not null)
            {
                header.Add(new PrintField("eta.buyer", "المشتري", "Buyer", PosText.Join(e.BuyerName, e.BuyerId)));
            }

            if (e.ReferenceUuid is not null)
            {
                header.Add(new PrintField("eta.referenceUuid", "رقم الإيصال الأصلي (UUID)", "Original receipt UUID", e.ReferenceUuid));
            }

            header.Add(new PrintField("eta.uuid", "الرقم الإلكتروني (UUID)", "E-receipt UUID", e.Uuid));
        }

        var totals = new List<PrintField>
        {
            new("gross", "الإجمالي", "Subtotal", M(m.Gross)), new("discount", "الخصم", "Discount", M(m.Discount)), new("tax", "الضريبة", "Tax", M(m.Tax)),
            new("total", "الإجمالي شامل الضريبة", "Total incl. tax", M(m.Total)),
        };
        totals.AddRange(m.Tenders.Select(t => new PrintField("tender-" + t.MethodKey, t.NameAr, t.NameEn, M(t.Tendered))));
        if (m.Change > 0)
        {
            totals.Add(new PrintField("change", "الباقي", "Change", M(m.Change)));
        }

        var model = new PrintModel(m.TitleAr, m.TitleEn, m.Number, m.Date, r.CompanyId, r.BranchId, m.CurrencyCode, header,
            [
                new PrintColumn("item", "الصنف", "Item"), new PrintColumn("quantity", "الكمية", "Qty", true), new PrintColumn("price", "السعر", "Price", true),
                new PrintColumn("total", "الإجمالي", "Total", true),
            ],
            m.Lines.Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["item"] = l.IsFree ? $"{l.NameAr} (مجاني | free)" : l.NameAr, ["quantity"] = l.Quantity.ToString("0.###", CultureInfo.InvariantCulture),
                ["price"] = M(l.UnitPrice), ["total"] = M(l.Total),
            }).ToList(),
            totals, null, PosText.Join(m.FooterAr, m.FooterEn), "Posted",
            [
                new PrintTable("الضرائب", "Taxes", [new PrintColumn("code", "الكود", "Code"), new PrintColumn("base", "الوعاء", "Base", true), new PrintColumn("tax", "الضريبة", "Tax", true)],
                    m.Taxes.Select(t => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
                    {
                        ["code"] = $"{t.Code} {t.Rate.ToString("0.##", CultureInfo.InvariantCulture)}%", ["base"] = M(t.BaseAmount), ["tax"] = M(t.TaxAmount),
                    }).ToList()),
            ],
            m.ZatcaQr is { } payload ? qr.Png(payload) : m.AuthorityQr is { } authority ? qr.Png(authority) : null);
        return await renderer.RenderAsync(ReceiptPrintable, model, templateId, ct);
    }

    // --------------------------------------------------------------------------------------------
    // Negative stock after the sync
    // --------------------------------------------------------------------------------------------

    public async Task<NegativeStockReportDto> NegativeStockAsync(Guid companyId, DateOnly from, DateOnly to, Guid? terminalId, Guid? itemId, bool offlineOnly,
        CancellationToken ct)
    {
        var query = await access.BranchesAsync(db.NegativeStockEvents.AsNoTracking().Where(e => e.CompanyId == companyId && e.Date >= from && e.Date <= to), e => e.BranchId, ct);
        if (terminalId is { } terminal)
        {
            query = query.Where(e => e.TerminalId == terminal);
        }

        if (itemId is { } item)
        {
            query = query.Where(e => e.ItemId == item);
        }

        if (offlineOnly)
        {
            query = query.Where(e => e.Offline);
        }

        var events = await query.OrderBy(e => e.Date).ThenBy(e => e.MadeAt).Take(20_000).ToListAsync(ct);
        var items = await catalog.FindManyAsync(events.Select(e => e.ItemId), ct);
        var terminalIds = events.Select(e => e.TerminalId).Distinct().ToList();
        var deviceIds = events.Select(e => e.DeviceId).Distinct().ToList();
        var shiftIds = events.Select(e => e.ShiftId).Distinct().ToList();
        var terminals = await db.Terminals.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(t => terminalIds.Contains(t.Id)).ToDictionaryAsync(t => t.Id, t => t.Code, ct);
        var devices = await db.Devices.AsNoTracking().Where(d => deviceIds.Contains(d.Id)).ToDictionaryAsync(d => d.Id, d => d.Code, ct);
        var shifts = await db.Shifts.AsNoTracking().Where(s => shiftIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
        var rows = events.Select(e => new NegativeStockRow(e.ItemId, items.GetValueOrDefault(e.ItemId)?.Code ?? "", items.GetValueOrDefault(e.ItemId)?.NameAr ?? "",
            items.GetValueOrDefault(e.ItemId)?.NameEn ?? "", e.WarehouseId, e.TerminalId, terminals.GetValueOrDefault(e.TerminalId), e.DeviceId, devices.GetValueOrDefault(e.DeviceId),
            e.ShiftId, shifts.GetValueOrDefault(e.ShiftId), e.ReceiptId, e.ReceiptNumber, e.Date, e.MadeAt, e.SyncedAt, e.Quantity, e.OnHandAfter, e.ShortQuantity, e.Offline)).ToList();
        var summary = new List<NegativeStockItem>();
        foreach (var g in rows.GroupBy(x => (x.ItemId, x.WarehouseId)))
        {
            var now = (await stock.OnHandAsync(new StockQuery { ItemId = g.Key.ItemId, WarehouseId = g.Key.WarehouseId, AvailableOnly = true, IncludeZero = true }, ct))
                .Sum(b => b.Quantity);
            var first = g.First();
            summary.Add(new NegativeStockItem(g.Key.ItemId, first.ItemCode, first.ItemNameAr, first.ItemNameEn, g.Key.WarehouseId, g.Select(x => x.ReceiptId).Distinct().Count(),
                g.Sum(x => x.ShortQuantity), now));
        }

        return new NegativeStockReportDto(companyId, from, to, offlineOnly, rows, summary.OrderByDescending(s => s.ShortQuantity).ToList());
    }

    public async Task<ExportedFile> ExportNegativeStockAsync(NegativeStockReportDto report, string format, string language, CancellationToken ct)
    {
        var table = new ExportTable("pos.negativeStock", "الأصناف بالسالب بعد المزامنة", "Items negative after sync",
            [
                new ExportColumn("date", "التاريخ", "Date", ListFieldType.Date), new ExportColumn("item", "الصنف", "Item"), new ExportColumn("terminal", "نقطة البيع", "Terminal"),
                new ExportColumn("device", "الجهاز", "Device"), new ExportColumn("shift", "الوردية", "Shift"), new ExportColumn("receipt", "الإيصال", "Receipt"),
                new ExportColumn("quantity", "الكمية", "Quantity", ListFieldType.Number), new ExportColumn("onHandAfter", "الرصيد بعده", "On hand after", ListFieldType.Number),
                new ExportColumn("short", "العجز", "Short", ListFieldType.Number),
            ],
            report.Rows.Select(r => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
            {
                ["date"] = r.Date, ["item"] = $"{r.ItemCode} {(language == "en" ? r.ItemNameEn : r.ItemNameAr)}", ["terminal"] = r.TerminalCode, ["device"] = r.DeviceCode,
                ["shift"] = r.ShiftNumber, ["receipt"] = r.ReceiptNumber, ["quantity"] = r.Quantity, ["onHandAfter"] = r.OnHandAfter, ["short"] = r.ShortQuantity,
            }).ToList(),
            $"{report.From:yyyy-MM-dd} – {report.To:yyyy-MM-dd}", $"{report.From:yyyy-MM-dd} – {report.To:yyyy-MM-dd}");
        return await exporter.ExportAsync(table, format, language, ct);
    }
}
