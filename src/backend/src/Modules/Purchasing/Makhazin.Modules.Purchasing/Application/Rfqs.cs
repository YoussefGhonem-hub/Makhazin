using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

public sealed record SaveRfqLine(decimal Quantity, Guid? ItemId = null, string? Description = null, Guid? UnitId = null, DateOnly? NeededBy = null, Guid? WarehouseId = null,
    Guid? Id = null);

public sealed record SaveRfqBody(
    DateOnly DocumentDate,
    Guid BranchId,
    IReadOnlyList<SaveRfqLine> Lines,
    IReadOnlyList<Guid> VendorIds,
    DateOnly? ResponseDueDate = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed record RfqFromRequestBody(DateOnly DocumentDate, IReadOnlyList<Guid> VendorIds, IReadOnlyList<CopyLine>? Lines = null, DateOnly? ResponseDueDate = null,
    string? Description = null);

/// <summary>A vendor's answer typed by the buyer (P23 brings the portal's): its currency and terms, a price per line; or a decline.</summary>
public sealed record SaveRfqResponseBody(string CurrencyCode, IReadOnlyList<RfqQuoteInput> Quotes, Guid? PaymentTermId = null, int? PaymentDays = null,
    int? LeadTimeDays = null, DateOnly? ValidUntil = null, string? Notes = null, bool Declined = false);

/// <summary>An award: a line to a vendor (and how much; null: what remains of the line).</summary>
public sealed record AwardLine(Guid RfqLineId, Guid VendorId, decimal? Quantity = null);

/// <summary>Awards lines (or, with <see cref="VendorId"/> only, every line the vendor quoted) and makes one order draft per vendor.</summary>
public sealed record AwardBody(DateOnly DocumentDate, IReadOnlyList<AwardLine>? Lines = null, Guid? VendorId = null, Guid? WarehouseId = null, DateOnly? ExpectedDate = null);

public sealed record SendRfqBody(IReadOnlyList<Guid>? VendorIds = null, string? Subject = null, string? Message = null, Guid? TemplateId = null);

public sealed record ComparisonQuoteDto(Guid QuoteId, Guid VendorId, string VendorCode, string VendorName, string CurrencyCode,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal UnitPrice, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal PriceBase,
    int LeadTimeDays, int PaymentDays, decimal? MinQuantity, DateOnly? ValidUntil, decimal PriceScore, decimal LeadTimeScore, decimal TermsScore, decimal Score, int Rank,
    bool Expired, bool MinQuantityAboveRequested, decimal AwardedQuantity);

public sealed record ComparisonLineDto(Guid LineId, int LineNo, Guid? ItemId, string? Description, decimal Quantity, decimal Remaining, Guid? BestVendorId,
    IReadOnlyList<ComparisonQuoteDto> Quotes);

public sealed record ComparisonVendorDto(Guid VendorId, string VendorCode, string VendorName, int LinesQuoted, int Lines,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal TotalBase, decimal Score, int Rank, int LinesBest,
    RfqVendorStatus Status);

public sealed record RfqComparisonDto(Guid RfqId, string BaseCurrency, decimal PriceWeight, decimal LeadTimeWeight, decimal PaymentTermsWeight, IReadOnlyList<ComparisonLineDto> Lines,
    IReadOnlyList<ComparisonVendorDto> Vendors);

/// <summary>
/// Requests for quotation (SPEC §6 "يتبعت لأكتر من مورد، وشاشة مقارنة بالسعر ومدة التوريد وشروط الدفع"): lines asked of several vendors, released
/// (posted) to be sent by email with a PDF; each vendor's answer (currency, terms, a price per line); the comparison ranked by price in base
/// currency, lead time and payment terms with the company's weights; the award per line or whole, which makes an order draft per vendor.
/// </summary>
public sealed class RfqService(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingLookups lookups,
    PurchasingSettingsService settings,
    OrderService orders,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    IPartnerDirectory partners,
    IPrintRenderer printer,
    IEmailSender email,
    IActivityLog activity,
    TimeProvider time)
{
    public const string InvitationPrintable = "pu.rfqInvitation";

    public async Task ApplyAsync(Rfq doc, SaveRfqBody r, CancellationToken ct)
    {
        await access.EnsureBranchAsync(r.BranchId, ct);
        var (company, branch) = await lookups.BranchAsync(r.BranchId, ct);
        if (r.Lines is not { Count: > 0 } || r.Lines.Count > RequestService.MaxLines)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        if (r.VendorIds is not { Count: > 0 })
        {
            throw ApiException.Validation("vendorIds", PurchasingErrorCodes.RfqVendorsRequired);
        }

        doc.CompanyId = company.Id;
        doc.BranchId = branch.Id;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = company.BaseCurrency;
        doc.ExchangeRate = 1m;
        doc.ResponseDueDate = r.ResponseDueDate;
        doc.Description = PurchasingText.Trim(r.Description, 500);
        doc.Reference = PurchasingText.Trim(r.Reference, 100);
        doc.Notes = PurchasingText.Trim(r.Notes, 2000);
        var items = await lookups.ItemsAsync(r.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var stored = doc.Lines.ToDictionary(l => l.Id);
        db.RfqLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var item = l.ItemId is { } itemId ? PurchasingLookups.Purchasable(items, itemId, Field("itemId")) : null;
            if (item is null && string.IsNullOrWhiteSpace(l.Description))
            {
                throw ApiException.Validation(Field("description"), "REQUIRED");
            }

            var (unitId, _, baseQuantity) = PurchasingLookups.Unit(item, l.UnitId, l.Quantity, Field("unitId"));
            var previous = l.Id is { } keep && stored.TryGetValue(keep, out var old) ? old : null;
            var line = new RfqLine
            {
                Id = previous?.Id ?? NewId.Next(), DocumentId = doc.Id, LineNo = i + 1, ItemId = item?.Id, Description = PurchasingText.Trim(l.Description, 300), UnitId = unitId,
                Quantity = l.Quantity, BaseQuantity = baseQuantity, NeededBy = l.NeededBy, WarehouseId = l.WarehouseId, RequestLineId = previous?.RequestLineId,
            };
            doc.Lines.Add(line);
            db.RfqLines.Add(line);
        }

        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        var vendors = await db.RfqVendors.Where(v => v.RfqId == doc.Id).ToListAsync(ct);
        foreach (var vendorId in r.VendorIds.Distinct())
        {
            var vendor = await lookups.VendorAsync(vendorId, ct, "vendorIds");
            if (vendors.All(v => v.PartnerId != vendorId))
            {
                db.RfqVendors.Add(new RfqVendor { RfqId = doc.Id, PartnerId = vendorId, Email = vendor.Email, Status = RfqVendorStatus.Invited });
            }
        }

        db.RfqVendors.RemoveRange(vendors.Where(v => !r.VendorIds.Contains(v.PartnerId)));
    }

    public async Task<IReadOnlyList<RemainingLine>> RemainingAsync(Rfq rfq, CancellationToken ct)
    {
        var taken = await links.TakenQuantitiesAsync(PurchasingDocumentTypes.Rfq, rfq.Lines.Select(l => l.Id).ToList(), null, ct);
        return rfq.Lines.OrderBy(l => l.LineNo).Select(l => new RemainingLine(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity,
            taken.GetValueOrDefault(l.Id), QuantityChain.Remaining(l.BaseQuantity, taken.GetValueOrDefault(l.Id)))).ToList();
    }

    /// <summary>An RFQ draft from a released request (Copy From), for the given vendors.</summary>
    public async Task<Rfq> FromRequestAsync(PurchaseRequest request, RfqFromRequestBody r, RequestService requests, CancellationToken ct)
    {
        RequestService.EnsureReleased(request);
        var remaining = await requests.RemainingAsync(request, null, ct);
        var items = await lookups.ItemsAsync(request.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var picked = RequestService.Pick(remaining, r.Lines, id => request.Lines.First(l => l.Id == id),
            l => l.ItemId is { } id && items.TryGetValue(id, out var item) ? item.Unit(l.UnitId)?.Factor ?? 1m : 1m);
        var vendorIds = r.VendorIds is { Count: > 0 } ? r.VendorIds
            : picked.Where(p => p.Line.SuggestedVendorId is not null).Select(p => p.Line.SuggestedVendorId!.Value).Distinct().ToList();
        var doc = new Rfq { TypeKey = PurchasingDocumentTypes.Rfq, RequestId = request.Id };
        await ApplyAsync(doc, new SaveRfqBody(r.DocumentDate, request.BranchId,
            picked.Select(p => new SaveRfqLine(p.Quantity, p.Line.ItemId, p.Line.Description, p.Line.UnitId, p.Line.NeededBy ?? request.NeededBy, p.Line.WarehouseId ?? request.WarehouseId))
                .ToList(), vendorIds, r.ResponseDueDate, r.Description ?? request.Description, request.Number), ct);
        for (var i = 0; i < doc.Lines.Count; i++)
        {
            doc.Lines[i].RequestLineId = picked[i].Line.Id;
            links.LinkLine(PurchasingDocumentTypes.Request, request.Id, picked[i].Line.Id, doc.TypeKey, doc.Id, doc.Lines[i].Id, picked[i].BaseQuantity);
        }

        links.Link(PurchasingDocumentTypes.Request, request.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Rfqs.Add(doc);
        return doc;
    }

    /// <summary>Records (or replaces) a vendor's answer on a released RFQ: its currency and terms, a price per line it quotes; or a decline.</summary>
    public async Task RecordResponseAsync(Rfq rfq, Guid vendorId, SaveRfqResponseBody r, string source, CancellationToken ct)
    {
        RequestService.EnsureReleased(rfq);
        var vendor = await db.RfqVendors.FirstOrDefaultAsync(v => v.RfqId == rfq.Id && v.PartnerId == vendorId, ct)
                     ?? throw ApiException.NotFound(PurchasingErrorCodes.RfqVendorNotFound);
        if (vendor.Status == RfqVendorStatus.Awarded || await db.RfqQuotes.AnyAsync(q => q.RfqVendorId == vendor.Id && q.AwardedQuantity > 0, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.AlreadyAwarded);
        }

        var currency = string.IsNullOrWhiteSpace(r.CurrencyCode) ? rfq.CurrencyCode : r.CurrencyCode.Trim().ToUpperInvariant();
        await lookups.DecimalsAsync(currency, ct);
        db.RfqQuotes.RemoveRange(await db.RfqQuotes.Where(q => q.RfqVendorId == vendor.Id).ToListAsync(ct));
        vendor.Status = r.Declined ? RfqVendorStatus.Declined : RfqVendorStatus.Responded;
        vendor.RespondedAt = time.GetUtcNow();
        vendor.CurrencyCode = currency;
        vendor.PaymentTermId = r.PaymentTermId;
        vendor.PaymentDays = Math.Max(r.PaymentDays ?? 0, 0);
        vendor.LeadTimeDays = r.LeadTimeDays;
        vendor.ValidUntil = r.ValidUntil;
        vendor.Notes = PurchasingText.Trim(r.Notes, 1000);
        vendor.Source = source;
        if (!r.Declined)
        {
            if (r.Quotes is not { Count: > 0 })
            {
                throw ApiException.Validation("quotes", "REQUIRED");
            }

            foreach (var (q, i) in r.Quotes.Select((q, i) => (q, i)))
            {
                if (rfq.Lines.All(l => l.Id != q.RfqLineId) || r.Quotes.Count(x => x.RfqLineId == q.RfqLineId) > 1)
                {
                    throw ApiException.Validation($"quotes[{i}].rfqLineId", PurchasingErrorCodes.LineNotFound);
                }

                if (q.UnitPrice < 0 || q.MinQuantity is < 0 || q.LeadTimeDays is < 0)
                {
                    throw ApiException.Validation($"quotes[{i}].unitPrice", PurchasingErrorCodes.InvalidPrice);
                }

                db.RfqQuotes.Add(new RfqQuote
                {
                    RfqId = rfq.Id, RfqVendorId = vendor.Id, RfqLineId = q.RfqLineId, UnitPrice = q.UnitPrice, CurrencyCode = currency, LeadTimeDays = q.LeadTimeDays,
                    MinQuantity = q.MinQuantity, ValidUntil = q.ValidUntil ?? r.ValidUntil, Notes = PurchasingText.Trim(q.Notes, 500),
                });
            }
        }

        await db.SaveChangesAsync(ct);
        await activity.AddAsync(rfq.TypeKey, rfq.Id, r.Declined ? "rfqDeclined" : "rfqAnswered", new { vendorId, source, quotes = r.Quotes?.Count ?? 0 }, ct);
    }

    /// <summary>The comparison: each quote's price in base currency (the quote currency at the rate of the day), scored and ranked per line and per vendor.</summary>
    public async Task<RfqComparisonDto> CompareAsync(Rfq rfq, decimal? priceWeight, decimal? leadTimeWeight, decimal? termsWeight, CancellationToken ct)
    {
        var company = await lookups.CompanyAsync(rfq.CompanyId, ct) ?? throw ApiException.NotFound();
        var today = PurchasingText.Today(time, company.TimeZone);
        var s = await settings.GetAsync(rfq.CompanyId, ct);
        var weights = new ComparisonWeights(priceWeight ?? s.PriceWeight, leadTimeWeight ?? s.LeadTimeWeight, termsWeight ?? s.PaymentTermsWeight);
        var vendors = await db.RfqVendors.AsNoTracking().Where(v => v.RfqId == rfq.Id).ToListAsync(ct);
        var quotes = await db.RfqQuotes.AsNoTracking().Where(q => q.RfqId == rfq.Id).ToListAsync(ct);
        var rates = new Dictionary<string, decimal>();
        foreach (var currency in quotes.Select(q => q.CurrencyCode).Distinct())
        {
            rates[currency] = currency == company.BaseCurrency ? 1m : await lookups.FindRateAsync(rfq.CompanyId, currency, today, ct) ?? 0m;
        }

        var inputs = quotes.Select(q =>
        {
            var v = vendors.First(x => x.Id == q.RfqVendorId);
            return new QuoteInput(q.Id, v.PartnerId, q.RfqLineId, Math.Round(q.UnitPrice * rates[q.CurrencyCode], 6, MidpointRounding.AwayFromZero),
                q.LeadTimeDays ?? v.LeadTimeDays ?? 0, v.PaymentDays, q.MinQuantity, q.ValidUntil ?? v.ValidUntil);
        }).ToList();
        var result = RfqComparison.Compare(rfq.Lines.OrderBy(l => l.LineNo).Select(l => (l.Id, l.Quantity)).ToList(), inputs, weights, today);
        var names = await partners.FindManyAsync(vendors.Select(v => v.PartnerId), ct);
        var remaining = (await RemainingAsync(rfq, ct)).ToDictionary(x => x.LineId);
        return new RfqComparisonDto(rfq.Id, company.BaseCurrency, weights.Price, weights.LeadTime, weights.PaymentTerms,
            result.Lines.Select(c =>
            {
                var line = rfq.Lines.First(l => l.Id == c.LineId);
                return new ComparisonLineDto(c.LineId, line.LineNo, line.ItemId, line.Description, line.Quantity, remaining[c.LineId].Remaining, c.BestVendorId,
                    c.Quotes.Select(q =>
                    {
                        var quote = quotes.First(x => x.Id == q.QuoteId);
                        var partner = names.GetValueOrDefault(q.VendorId);
                        return new ComparisonQuoteDto(q.QuoteId, q.VendorId, partner?.Code ?? "", partner?.NameAr ?? "", quote.CurrencyCode, quote.UnitPrice, q.PriceBase,
                            q.LeadTimeDays, q.PaymentDays, quote.MinQuantity, quote.ValidUntil, q.PriceScore, q.LeadTimeScore, q.TermsScore, q.Score, q.Rank, q.Expired,
                            q.MinQuantityAboveRequested, quote.AwardedQuantity);
                    }).ToList());
            }).ToList(),
            result.Vendors.Select(v => new ComparisonVendorDto(v.VendorId, names.GetValueOrDefault(v.VendorId)?.Code ?? "", names.GetValueOrDefault(v.VendorId)?.NameAr ?? "",
                v.LinesQuoted, v.Lines, v.TotalBase, v.Score, v.Rank, v.LinesBest, vendors.First(x => x.PartnerId == v.VendorId).Status)).ToList());
    }

    /// <summary>
    /// Awards lines and makes one order draft per vendor in the quote's currency at the quoted prices, each line linked to its RFQ line (and the
    /// RFQ line's request line through the RFQ). Never more than remains of a line.
    /// </summary>
    public async Task<IReadOnlyList<PurchaseOrder>> AwardAsync(Rfq rfq, AwardBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(rfq);
        var vendors = await db.RfqVendors.Where(v => v.RfqId == rfq.Id).ToListAsync(ct);
        var quotes = await db.RfqQuotes.Where(q => q.RfqId == rfq.Id).ToListAsync(ct);
        var remaining = (await RemainingAsync(rfq, ct)).ToDictionary(x => x.LineId);
        var company = await lookups.CompanyAsync(rfq.CompanyId, ct) ?? throw ApiException.NotFound();
        var today = PurchasingText.Today(time, company.TimeZone);
        var awards = r.Lines ?? (r.VendorId is { } whole
            ? quotes.Where(q => vendors.First(v => v.Id == q.RfqVendorId).PartnerId == whole).Select(q => new AwardLine(q.RfqLineId, whole)).ToList()
            : throw ApiException.Validation("lines", "REQUIRED"));
        if (awards.Count == 0)
        {
            throw ApiException.NotFound(PurchasingErrorCodes.QuoteNotFound);
        }

        var items = await lookups.ItemsAsync(rfq.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var created = new List<PurchaseOrder>();
        foreach (var group in awards.GroupBy(a => a.VendorId))
        {
            var vendor = vendors.FirstOrDefault(v => v.PartnerId == group.Key) ?? throw ApiException.NotFound(PurchasingErrorCodes.RfqVendorNotFound);
            var picked = new List<(RfqLine Line, RfqQuote Quote, decimal Quantity, decimal BaseQuantity)>();
            foreach (var a in group)
            {
                var line = rfq.Lines.FirstOrDefault(l => l.Id == a.RfqLineId) ?? throw ApiException.Validation("lines", PurchasingErrorCodes.LineNotFound);
                var quote = quotes.FirstOrDefault(q => q.RfqVendorId == vendor.Id && q.RfqLineId == line.Id) ?? throw ApiException.NotFound(PurchasingErrorCodes.QuoteNotFound);
                if ((quote.ValidUntil ?? vendor.ValidUntil) is { } valid && valid < today)
                {
                    throw ApiException.Conflict(PurchasingErrorCodes.QuoteExpired, details: new { line = line.LineNo, valid });
                }

                var factor = line.ItemId is { } itemId && items.TryGetValue(itemId, out var item) ? item.Unit(line.UnitId)?.Factor ?? 1m : 1m;
                var left = remaining[line.Id].Remaining - picked.Where(p => p.Line.Id == line.Id).Sum(p => p.BaseQuantity);
                var quantity = a.Quantity ?? UnitConversion.FromBase(left, factor);
                var baseQuantity = Math.Round(quantity * factor, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero);
                if (quantity <= 0 || baseQuantity > left)
                {
                    throw ApiException.Conflict(CoreErrorCodes.QuantityExceedsRemaining, details: new { line = line.LineNo, remaining = UnitConversion.FromBase(left, factor) });
                }

                picked.Add((line, quote, quantity, baseQuantity));
            }

            var order = new PurchaseOrder { TypeKey = PurchasingDocumentTypes.Order, RfqId = rfq.Id, RequestId = rfq.RequestId };
            await orders.ApplyAsync(order, new SaveOrderBody(r.DocumentDate, vendor.PartnerId, rfq.BranchId,
                picked.Select(p => new SaveOrderLine(p.Quantity, p.Line.ItemId, p.Line.Description, p.Line.UnitId, p.Quote.UnitPrice, WarehouseId: p.Line.WarehouseId ?? r.WarehouseId,
                    ExpectedDate: r.ExpectedDate ?? p.Line.NeededBy ?? ((vendor.LeadTimeDays ?? p.Quote.LeadTimeDays) is { } days ? (DateOnly?)r.DocumentDate.AddDays(days) : null)))
                    .ToList(), vendor.CurrencyCode, null, r.WarehouseId, vendor.PaymentTermId, r.ExpectedDate, Description: rfq.Description, Reference: rfq.Number), ct);
            for (var i = 0; i < order.Lines.Count; i++)
            {
                var (line, quote, _, baseQuantity) = picked[i];
                order.Lines[i].RfqLineId = line.Id;
                order.Lines[i].RfqQuoteId = quote.Id;
                order.Lines[i].RequestLineId = line.RequestLineId;
                order.Lines[i].PriceSource = PriceSource.Rfq;
                quote.AwardedQuantity += baseQuantity;
                quote.OrderId = order.Id;
                links.LinkLine(PurchasingDocumentTypes.Rfq, rfq.Id, line.Id, order.TypeKey, order.Id, order.Lines[i].Id, baseQuantity);
            }

            vendor.Status = RfqVendorStatus.Awarded;
            links.Link(PurchasingDocumentTypes.Rfq, rfq.Id, order.TypeKey, order.Id, DocumentLinkKind.CopiedFrom);
            order.DraftReference = await numbering.NextDraftReferenceAsync(order.TypeKey, ct);
            db.Orders.Add(order);
            created.Add(order);
        }

        return created;
    }

    /// <summary>Emails the RFQ as a PDF to each vendor (one message per vendor, so none sees the others), from its released number.</summary>
    public async Task<IReadOnlyList<Guid>> SendAsync(Rfq rfq, SendRfqBody r, CancellationToken ct)
    {
        RequestService.EnsureReleased(rfq);
        var vendors = await db.RfqVendors.Where(v => v.RfqId == rfq.Id && (r.VendorIds == null || r.VendorIds.Contains(v.PartnerId))).ToListAsync(ct);
        var names = await partners.FindManyAsync(vendors.Select(v => v.PartnerId), ct);
        var items = await lookups.ItemsAsync(rfq.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var sent = new List<Guid>();
        foreach (var vendor in vendors)
        {
            var partner = names.GetValueOrDefault(vendor.PartnerId);
            var to = vendor.Email ?? partner?.Email;
            if (string.IsNullOrWhiteSpace(to))
            {
                if (r.VendorIds is not null)
                {
                    throw ApiException.BadRequest(PurchasingErrorCodes.RfqNoEmail, details: new { vendor = partner?.Code });
                }

                continue;
            }

            var model = Invitation(rfq, partner, items);
            var pdf = await printer.RenderAsync(InvitationPrintable, model, r.TemplateId, ct);
            var subject = r.Subject ?? $"طلب عرض أسعار {rfq.Number} | Request for quotation {rfq.Number}";
            var body = System.Net.WebUtility.HtmlEncode(r.Message ?? "نرجو موافاتنا بعرض أسعاركم للأصناف المرفقة.\nPlease send us your quotation for the attached items.").Replace("\n", "<br>");
            await email.SendAsync(new EmailMessage([to], subject, $"<div dir=\"auto\" style=\"font-family:Segoe UI,Tahoma,sans-serif\">{body}</div>",
                Attachments: [new EmailAttachment(pdf.FileName, pdf.ContentType, pdf.Content)]), ct);
            vendor.Email = to;
            vendor.SentAt = time.GetUtcNow();
            if (vendor.Status == RfqVendorStatus.Invited)
            {
                vendor.Status = RfqVendorStatus.Sent;
            }

            sent.Add(vendor.PartnerId);
        }

        await db.SaveChangesAsync(ct);
        await activity.AddAsync(rfq.TypeKey, rfq.Id, "emailed", new { vendors = sent }, ct);
        return sent;
    }

    /// <summary>The RFQ as a vendor receives it: their name in the header, the lines without any price.</summary>
    public static PrintModel Invitation(Rfq rfq, PartnerInfo? vendor, IReadOnlyDictionary<Guid, ItemInfo> items) => new(
        "طلب عرض أسعار", "Request for quotation", rfq.DisplayNumber, rfq.DocumentDate, rfq.CompanyId, rfq.BranchId, rfq.CurrencyCode,
        [
            new("vendor", "السادة", "To", vendor is null ? null : $"{vendor.NameAr} | {vendor.NameEn}"),
            new("due", "آخر موعد للرد", "Reply by", rfq.ResponseDueDate?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)),
            new("description", "البيان", "Description", rfq.Description),
        ],
        [new("line", "#", "#", Numeric: true), new("item", "الصنف", "Item"), new("quantity", "الكمية", "Quantity", Numeric: true), new("neededBy", "مطلوب في", "Needed by")],
        rfq.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
            ["item"] = l.ItemId is { } id && items.TryGetValue(id, out var i) ? $"{i.Code} · {i.NameAr}" + (l.Description is null ? "" : $" ({l.Description})") : l.Description ?? "",
            ["quantity"] = l.Quantity.ToString("#,##0.######", CultureInfo.InvariantCulture),
            ["neededBy"] = l.NeededBy?.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) ?? "",
        }).ToList(),
        [], null, rfq.Notes, rfq.Status.ToString());
}

/// <summary>P23's contract: a vendor's answer to a released RFQ (<see cref="IRfqResponses"/>).</summary>
internal sealed class RfqResponsesContract(PurchasingDbContext db, RfqService rfqs, IFeatureChecker features, TenantDatabase database) : IRfqResponses
{
    public async Task RecordAsync(RfqResponseRequest response, CancellationToken ct = default)
    {
        if (!await features.IsEnabledAsync(PurchasingModule.Key, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await database.InTransactionAsync(async () =>
        {
            var rfq = await db.Rfqs.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == response.RfqId, ct) ?? throw ApiException.NotFound();
            await rfqs.RecordResponseAsync(rfq, response.VendorId, new SaveRfqResponseBody(response.CurrencyCode, response.Quotes, response.PaymentTermId, response.PaymentDays,
                response.LeadTimeDays, response.ValidUntil, response.Notes), response.Source, ct);
        }, ct);
    }
}
