using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using QuestPDF.Fluent;
using QuestPDF.Infrastructure;
using PdfDocument = QuestPDF.Fluent.Document;

namespace Makhazin.Modules.Inventory.Application;

public sealed record SaveLabelTemplateRequest(
    string Code,
    string NameAr,
    string? NameEn = null,
    LabelMedia Media = LabelMedia.Thermal,
    decimal WidthMm = 50,
    decimal HeightMm = 25,
    decimal PageWidthMm = 210,
    decimal PageHeightMm = 297,
    int Columns = 1,
    int Rows = 1,
    decimal MarginTopMm = 0,
    decimal MarginLeftMm = 0,
    decimal GapXMm = 0,
    decimal GapYMm = 0,
    LabelNameMode NameMode = LabelNameMode.Arabic,
    LabelCode CodeKind = LabelCode.Code128,
    bool ShowCodeText = true,
    bool ShowItemCode = false,
    bool ShowPrice = true,
    bool ShowBatch = false,
    bool ShowExpiry = false,
    bool ShowSerial = false,
    bool ShowVariant = true,
    bool ShowUnit = false,
    bool ShowBranch = false,
    decimal FontSize = 7,
    bool IsDefault = false,
    bool IsActive = true,
    string? RowVersion = null);

/// <summary>Labels of one item (in a unit), optionally with its batch, expiry or serial and a price (else the price source's, else none).</summary>
public sealed record LabelLine(Guid ItemId, int Copies = 1, Guid? UnitId = null, string? BatchNumber = null, DateOnly? ExpiryDate = null, string? SerialNumber = null,
    decimal? Price = null, string? CurrencyCode = null);

/// <summary><see cref="Skip"/>: slots of the first sheet already used. <see cref="BranchId"/>: the branch name printed and the price list's branch.</summary>
public sealed record LabelPrintRequest(IReadOnlyList<LabelLine> Lines, Guid? TemplateId = null, Guid? BranchId = null, int Skip = 0, string? Language = null);

/// <summary>As many labels as a document brought in: a receipt (any source with stock entries: a P11 goods receipt, a transfer, a flow) or a P10 flow by id.</summary>
public sealed record LabelSourceRequest(string SourceType, Guid SourceId, Guid? TemplateId = null, Guid? BranchId = null, int Skip = 0, string? Language = null);

public sealed record LabelLayoutInfo(LabelMedia Media, decimal PageWidthMm, decimal PageHeightMm, int PerPage, bool Fits);

/// <summary>
/// The label designer (P10, SPEC §5.9): templates in millimetres for thermal rolls or A4 sheets, and labels rendered to PDF with QuestPDF — the
/// item's name, variant, price (P12's <see cref="ILabelPriceSource"/>, the request's, or none), an EAN-13 or Code 128 drawn as vectors or a QR
/// code (the Makhazin GS1 payload, through the Tax module's QR renderer), batch, expiry, serial and the branch's name. ZPL output is not built.
/// </summary>
public sealed class LabelService(
    InventoryDbContext db,
    InventoryAccess access,
    ItemCatalog catalog,
    IOrganizationDirectory organization,
    ITaxQrRenderer qr,
    IServiceProvider services,
    TimeProvider time)
{
    public const int MaxLabels = 2000;

    public static readonly string[] Fonts = ["Noto Sans Arabic", "Alexandria"];

    public async Task<LabelTemplate> SaveTemplateAsync(LabelTemplate? template, SaveLabelTemplateRequest r, CancellationToken ct)
    {
        var code = (r.Code ?? "").Trim();
        if (code.Length is 0 or > 30 || string.IsNullOrWhiteSpace(r.NameAr))
        {
            throw ApiException.Validation("code", "REQUIRED");
        }

        if (await db.LabelTemplates.AnyAsync(t => t.Code == code && (template == null || t.Id != template.Id), ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "code" });
        }

        if (template is null)
        {
            template = new LabelTemplate();
            db.LabelTemplates.Add(template);
        }
        else if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(template).Property(x => x.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        template.Code = code;
        template.NameAr = r.NameAr.Trim();
        template.NameEn = InventoryText.Trim(r.NameEn, 200) ?? template.NameAr;
        template.Media = r.Media;
        template.WidthMm = r.WidthMm;
        template.HeightMm = r.HeightMm;
        template.PageWidthMm = r.Media == LabelMedia.Sheet ? r.PageWidthMm : r.WidthMm;
        template.PageHeightMm = r.Media == LabelMedia.Sheet ? r.PageHeightMm : r.HeightMm;
        template.Columns = r.Media == LabelMedia.Sheet ? r.Columns : 1;
        template.Rows = r.Media == LabelMedia.Sheet ? r.Rows : 1;
        template.MarginTopMm = r.Media == LabelMedia.Sheet ? r.MarginTopMm : 0;
        template.MarginLeftMm = r.Media == LabelMedia.Sheet ? r.MarginLeftMm : 0;
        template.GapXMm = r.Media == LabelMedia.Sheet ? r.GapXMm : 0;
        template.GapYMm = r.Media == LabelMedia.Sheet ? r.GapYMm : 0;
        template.NameMode = r.NameMode;
        template.CodeKind = r.CodeKind;
        template.ShowCodeText = r.ShowCodeText;
        template.ShowItemCode = r.ShowItemCode;
        template.ShowPrice = r.ShowPrice;
        template.ShowBatch = r.ShowBatch;
        template.ShowExpiry = r.ShowExpiry;
        template.ShowSerial = r.ShowSerial;
        template.ShowVariant = r.ShowVariant;
        template.ShowUnit = r.ShowUnit;
        template.ShowBranch = r.ShowBranch;
        template.FontSize = r.FontSize;
        template.IsActive = r.IsActive;
        if (!LabelLayout.Fits(template))
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidLabelTemplate, "The labels, margins and gaps do not fit the page.",
                new { template.WidthMm, template.HeightMm, template.Columns, template.Rows, template.PageWidthMm, template.PageHeightMm });
        }

        if (r.IsDefault)
        {
            foreach (var other in await db.LabelTemplates.Where(t => t.IsDefault && t.Id != template.Id).ToListAsync(ct))
            {
                other.IsDefault = false;
            }
        }

        template.IsDefault = r.IsDefault;
        await db.SaveChangesAsync(ct);
        return template;
    }

    public async Task<LabelTemplate> TemplateAsync(Guid? id, CancellationToken ct) =>
        id is { } templateId
            ? await db.LabelTemplates.AsNoTracking().FirstOrDefaultAsync(t => t.Id == templateId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.InvalidLabelTemplate)
            : await db.LabelTemplates.AsNoTracking().Where(t => t.IsActive).OrderByDescending(t => t.IsDefault).ThenBy(t => t.Code).FirstOrDefaultAsync(ct)
              ?? throw ApiException.NotFound(InventoryErrorCodes.InvalidLabelTemplate);

    public async Task<ExportedLabels> PrintAsync(LabelPrintRequest r, CancellationToken ct)
    {
        var template = await TemplateAsync(r.TemplateId, ct);
        var lines = r.Lines ?? [];
        if (lines.Count == 0)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        if (lines.Any(l => l.Copies is < 1 or > MaxLabels) || lines.Sum(l => l.Copies) > MaxLabels)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.TooManyLabels, details: new { max = MaxLabels });
        }

        var items = await catalog.FindManyAsync(lines.Select(l => l.ItemId), ct);
        if (lines.FirstOrDefault(l => !items.ContainsKey(l.ItemId)) is { } missing)
        {
            throw ApiException.Validation("itemId", InventoryErrorCodes.ItemNotFound);
        }

        BranchInfo? branch = null;
        if (r.BranchId is { } branchId)
        {
            await access.EnsureBranchAsync(branchId, ct);
            branch = await organization.FindBranchAsync(branchId, ct) ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        }

        var companyId = branch?.CompanyId ?? (await organization.ListCompaniesAsync(ct)).First().Id;
        var company = await organization.FindCompanyAsync(companyId, ct);
        var prices = new Dictionary<LabelPriceKey, LabelPrice>();
        if (template.ShowPrice && lines.Any(l => l.Price is null))
        {
            var keys = lines.Where(l => l.Price is null).Select(l => new LabelPriceKey(l.ItemId, l.UnitId ?? items[l.ItemId].BaseUnitId)).Distinct().ToList();
            foreach (var source in services.GetServices<ILabelPriceSource>())
            {
                foreach (var (key, price) in await source.PricesAsync(new LabelPriceRequest(companyId, branch?.Id, DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime), keys), ct))
                {
                    prices.TryAdd(key, price);
                }
            }
        }

        var arabic = (r.Language ?? "ar") == "ar";
        var labels = new List<LabelRenderer.Label>();
        foreach (var l in lines)
        {
            var item = items[l.ItemId];
            var unit = item.Unit(l.UnitId) ?? throw ApiException.Validation("unitId", InventoryErrorCodes.UnitNotAllowed);
            var price = l.Price is { } given ? new LabelPrice(given, l.CurrencyCode ?? company?.BaseCurrency ?? "") : prices.GetValueOrDefault(new LabelPriceKey(item.Id, unit.UnitId));
            var label = Build(template, item, unit, TrackingNumbers.Normalize(l.BatchNumber), l.ExpiryDate, TrackingNumbers.Normalize(l.SerialNumber), price, branch, arabic);
            labels.AddRange(Enumerable.Repeat(label, l.Copies));
        }

        return new ExportedLabels(LabelRenderer.Render(template, labels, r.Skip, arabic), labels.Count, LabelLayout.Pages(template, labels.Count, r.Skip));
    }

    /// <summary>
    /// As many labels as a source brought in, in the unit it was received in (one per serial; a weighed or fractional line gets one label): the
    /// inbound stock entries of the source that are not reversed (a P11 receipt, a transfer's arrivals), or the receive step of a P10 flow.
    /// </summary>
    public async Task<ExportedLabels> BySourceAsync(LabelSourceRequest r, CancellationToken ct)
    {
        var visible = (await (await access.VisibleIdsAsync(ct)).ToListAsync(ct)).ToHashSet();
        var lines = new List<LabelLine>();
        if (r.SourceType is InventorySourceTypes.WarehouseReceipt or InventorySourceTypes.WarehouseShipment)
        {
            var flow = await db.Flows.AsNoTracking().Include(f => f.Lines).FirstOrDefaultAsync(f => f.Id == r.SourceId && visible.Contains(f.WarehouseId), ct)
                       ?? throw ApiException.NotFound(InventoryErrorCodes.FlowNotFound);
            var moves = await db.FlowMoves.AsNoTracking().Where(m => m.FlowId == flow.Id && (m.FromLocationId == null || m.ToLocationId == null)).ToListAsync(ct);
            foreach (var g in moves.GroupBy(m => (m.LineId, m.BatchNumber, m.ExpiryDate, m.SerialNumber)))
            {
                var line = flow.Lines.First(l => l.Id == g.Key.LineId);
                lines.Add(new LabelLine(line.ItemId, Copies(g.Sum(m => m.BaseQuantity) / line.Factor, g.Key.SerialNumber), line.UnitId, g.Key.BatchNumber, g.Key.ExpiryDate,
                    g.Key.SerialNumber));
            }
        }
        else
        {
            var transit = await db.Locations.AsNoTracking().Where(l => l.Kind == LocationKind.InTransit).Select(l => l.Id).ToListAsync(ct);
            var entries = await db.StockEntries.AsNoTracking()
                .Where(e => e.SourceType == r.SourceType && e.SourceId == r.SourceId && e.Quantity > 0 && e.ReversalOfId == null && !transit.Contains(e.LocationId)
                            && !db.StockEntries.Any(m => m.ReversalOfId == e.Id))
                .ToListAsync(ct);
            if (entries.Count == 0 || entries.Any(e => !visible.Contains(e.WarehouseId)))
            {
                throw ApiException.NotFound();
            }

            var batchIds = entries.Where(e => e.BatchId != null).Select(e => e.BatchId!.Value).Distinct().ToList();
            var batches = await db.Batches.AsNoTracking().Where(b => batchIds.Contains(b.Id)).ToDictionaryAsync(b => b.Id, ct);
            var serialIds = entries.Where(e => e.SerialId != null).Select(e => e.SerialId!.Value).Distinct().ToList();
            var serials = await db.Serials.AsNoTracking().Where(s => serialIds.Contains(s.Id)).ToDictionaryAsync(s => s.Id, s => s.Number, ct);
            var factors = await db.ItemUnits.AsNoTracking().Where(u => entries.Select(e => e.ItemId).Contains(u.ItemId)).ToDictionaryAsync(u => (u.ItemId, u.UnitId), u => u.Factor, ct);
            foreach (var g in entries.GroupBy(e => (e.ItemId, e.UnitId, e.BatchId, e.SerialId)))
            {
                var batch = g.Key.BatchId is { } b ? batches.GetValueOrDefault(b) : null;
                var serial = g.Key.SerialId is { } s ? serials.GetValueOrDefault(s) : null;
                var factor = factors.GetValueOrDefault((g.Key.ItemId, g.Key.UnitId), 1m);
                lines.Add(new LabelLine(g.Key.ItemId, Copies(g.Sum(e => e.Quantity) / factor, serial), g.Key.UnitId, batch?.Number, batch?.ExpiryDate, serial));
            }
        }

        return await PrintAsync(new LabelPrintRequest(lines, r.TemplateId, r.BranchId, r.Skip, r.Language), ct);
    }

    private static int Copies(decimal quantity, string? serial) =>
        serial is not null ? 1 : quantity == Math.Floor(quantity) && quantity >= 1 ? (int)Math.Min(quantity, MaxLabels) : 1;

    private LabelRenderer.Label Build(LabelTemplate t, ItemInfo item, ItemUnitInfo unit, string? batch, DateOnly? expiry, string? serial, LabelPrice? price, BranchInfo? branch,
        bool arabic)
    {
        var name = t.NameMode switch
        {
            LabelNameMode.English => item.NameEn,
            LabelNameMode.Both => item.NameAr == item.NameEn ? item.NameAr : $"{item.NameAr}\n{item.NameEn}",
            _ => item.NameAr,
        };
        var variant = t.ShowVariant ? string.Join(" / ", new[] { item.Size, item.Color, item.PackSize }.Where(v => !string.IsNullOrWhiteSpace(v))) : null;
        var barcode = item.Barcodes.FirstOrDefault(b => b.UnitId == unit.UnitId || (unit.IsBase && b.UnitId is null && b.IsPrimary))?.Barcode
                      ?? item.Barcodes.FirstOrDefault(b => unit.IsBase && b.UnitId is null)?.Barcode;
        string? codeText = null;
        string? svg = null;
        byte[]? png = null;
        var kind = t.CodeKind;
        if (kind == LabelCode.Ean13 && (barcode is not { Length: 13 } || !Gtin.IsValid(barcode)))
        {
            // Not an EAN-13: printed as Code 128 rather than not at all.
            kind = LabelCode.Code128;
        }

        switch (kind)
        {
            case LabelCode.Ean13:
                codeText = barcode;
                svg = BarcodeSymbols.Svg(BarcodeSymbols.Ean13Modules(barcode!), quiet: 9);
                break;
            case LabelCode.Code128:
                codeText = serial ?? barcode ?? item.Code;
                svg = BarcodeSymbols.Svg(BarcodeSymbols.Code128Modules(codeText), quiet: 10);
                break;
            case LabelCode.Qr:
                var payload = QrPayloads.Build(serial is not null ? QrPayloadKind.ItemSerial : batch is not null ? QrPayloadKind.ItemBatch : QrPayloadKind.Item, item.Code,
                    barcode is not null && Gtin.IsValid(barcode) ? barcode : null, unit.IsBase ? null : unit.Code, batch, expiry, serial);
                png = qr.Png(payload, 6);
                codeText = barcode ?? item.Code;
                break;
        }

        string T(string ar, string en) => arabic ? ar : en;
        return new LabelRenderer.Label(name, string.IsNullOrWhiteSpace(variant) ? null : variant,
            t.ShowPrice && price is not null ? $"{price.Price.ToString("#,##0.00", CultureInfo.InvariantCulture)} {price.CurrencyCode}" : null,
            t.ShowItemCode ? item.Code : null, t.ShowBatch && batch is not null ? $"{T("تشغيلة", "Lot")} {batch}" : null,
            t.ShowExpiry && expiry is { } e ? $"{T("انتهاء", "Exp")} {e:yyyy-MM-dd}" : null, t.ShowSerial && serial is not null ? $"S/N {serial}" : null,
            t.ShowUnit ? (arabic ? unit.NameAr : unit.NameEn) : null, t.ShowBranch && branch is not null ? (arabic ? branch.NameAr : branch.NameEn) : null, kind,
            t.ShowCodeText ? codeText : null, svg, png);
    }
}

public sealed record ExportedLabels(byte[] Pdf, int Labels, int Pages);

/// <summary>QuestPDF layout of labels: one page per label on a thermal roll, a grid of the template's rows and columns on a sheet (positions from <see cref="LabelLayout"/>).</summary>
internal static class LabelRenderer
{
    public sealed record Label(string Name, string? Variant, string? Price, string? ItemCode, string? Batch, string? Expiry, string? Serial, string? Unit, string? Branch,
        LabelCode Code, string? CodeText, string? CodeSvg, byte[]? Qr);

    public static byte[] Render(LabelTemplate t, IReadOnlyList<Label> labels, int skip, bool rtl)
    {
        // The QuestPDF licence is set once at start-up (Workspace's PdfLicensing, Pdf:License; ADR 0005).
        var slots = LabelLayout.Slots(t, labels.Count, skip);
        var font = (float)t.FontSize;
        var document = PdfDocument.Create(c =>
        {
            if (t.Media == LabelMedia.Thermal)
            {
                foreach (var label in labels)
                {
                    c.Page(p =>
                    {
                        p.Size((float)t.WidthMm, (float)t.HeightMm, Unit.Millimetre);
                        p.Margin(1.2f, Unit.Millimetre);
                        p.DefaultTextStyle(s => s.FontFamily(LabelService.Fonts).FontSize(font));
                        p.Content().Element(e => Compose(e, t, label, rtl));
                    });
                }

                return;
            }

            foreach (var page in slots.Select((slot, index) => (slot, index)).GroupBy(x => x.slot.Page))
            {
                c.Page(p =>
                {
                    p.Size((float)t.PageWidthMm, (float)t.PageHeightMm, Unit.Millimetre);
                    p.MarginTop((float)t.MarginTopMm, Unit.Millimetre);
                    p.MarginLeft((float)t.MarginLeftMm, Unit.Millimetre);
                    p.MarginRight(0);
                    p.MarginBottom(0);
                    p.DefaultTextStyle(s => s.FontFamily(LabelService.Fonts).FontSize(font));
                    p.Content().Column(col =>
                    {
                        col.Spacing((float)t.GapYMm, Unit.Millimetre);
                        var rows = page.Max(x => x.slot.Row) + 1;
                        for (var row = 0; row < rows; row++)
                        {
                            var r = row;
                            col.Item().Height((float)t.HeightMm, Unit.Millimetre).Row(line =>
                            {
                                line.Spacing((float)t.GapXMm, Unit.Millimetre);
                                for (var column = 0; column < t.Columns; column++)
                                {
                                    var cell = line.ConstantItem((float)t.WidthMm, Unit.Millimetre).Padding(1.2f, Unit.Millimetre);
                                    var hit = page.FirstOrDefault(x => x.slot.Row == r && x.slot.Column == column);
                                    if (hit.slot is not null)
                                    {
                                        cell.Element(e => Compose(e, t, labels[hit.index], rtl));
                                    }
                                }
                            });
                        }
                    });
                });
            }
        });
        return document.GeneratePdf();
    }

    private static void Compose(IContainer container, LabelTemplate t, Label label, bool rtl)
    {
        var box = rtl ? container.ContentFromRightToLeft() : container;
        box.ScaleToFit().Column(col =>
        {
            col.Spacing(0.6f, Unit.Millimetre);
            if (label.Branch is not null)
            {
                col.Item().AlignCenter().Text(label.Branch).FontSize((float)t.FontSize - 1);
            }

            col.Item().AlignCenter().Text(label.Name).SemiBold().ClampLines(2);
            if (label.Variant is not null || label.Unit is not null)
            {
                col.Item().AlignCenter().Text(string.Join(" · ", new[] { label.Variant, label.Unit }.Where(x => x is not null))).FontSize((float)t.FontSize - 1);
            }

            var details = string.Join("  ", new[] { label.ItemCode, label.Batch, label.Expiry, label.Serial }.Where(x => x is not null));
            if (label.Code == LabelCode.Qr && label.Qr is not null)
            {
                col.Item().Row(row =>
                {
                    row.ConstantItem((float)Math.Min(t.HeightMm * 0.55m, t.WidthMm * 0.4m), Unit.Millimetre).AspectRatio(1).Image(label.Qr).FitArea();
                    row.RelativeItem().PaddingHorizontal(1, Unit.Millimetre).Column(text =>
                    {
                        if (label.Price is not null)
                        {
                            text.Item().Text(label.Price).Bold().FontSize((float)t.FontSize + 2);
                        }

                        if (details.Length > 0)
                        {
                            text.Item().Text(details).FontSize((float)t.FontSize - 1);
                        }

                        if (label.CodeText is not null)
                        {
                            text.Item().Text(label.CodeText).FontSize((float)t.FontSize - 1);
                        }
                    });
                });
                return;
            }

            if (label.Price is not null)
            {
                col.Item().AlignCenter().Text(label.Price).Bold().FontSize((float)t.FontSize + 2);
            }

            if (details.Length > 0)
            {
                col.Item().AlignCenter().Text(details).FontSize((float)t.FontSize - 1);
            }

            if (label.CodeSvg is not null)
            {
                // Barcodes are always drawn left to right.
                col.Item().ContentFromLeftToRight().Height((float)Math.Max(t.HeightMm * 0.3m, 5m), Unit.Millimetre).Svg(label.CodeSvg);
            }

            if (label.CodeText is not null)
            {
                col.Item().ContentFromLeftToRight().AlignCenter().Text(label.CodeText).FontSize((float)t.FontSize - 1).LetterSpacing(0.05f);
            }
        });
    }
}
