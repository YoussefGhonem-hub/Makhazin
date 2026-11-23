using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>A line of a source document to copy, with the quantity to take in the source line's unit (null: what remains).</summary>
public sealed record CopyLine(Guid LineId, decimal? Quantity = null);

public sealed record OrderFromQuotationBody(DateOnly DocumentDate, Guid? WarehouseId = null, IReadOnlyList<CopyLine>? Lines = null, DateOnly? ExpectedDate = null,
    string? CustomerReference = null);

/// <summary>A customer's answer recorded by a user (by phone, by email), as the share link records one.</summary>
public sealed record QuotationResponseBody(bool Accepted, string Name, string? Comment = null);

public sealed record CloseOrderBody(string Reason, IReadOnlyList<Guid>? LineIds = null);

/// <summary>An order line's progress in base units: ordered, delivered, invoiced, closed short, still to deliver and to invoice, reserved now.</summary>
public sealed record OrderLineProgressDto(Guid LineId, int LineNo, decimal Ordered, decimal Delivered, decimal Invoiced, decimal Closed, decimal RemainingToDeliver,
    decimal RemainingToInvoice, decimal Reserved, bool IsLate);

/// <summary>
/// Quotations (SPEC §7 step 1): priced drafts with a validity date, released (posted) to send them as a PDF or a share link; the customer's
/// answer is recorded (link or user); a released quotation is changed by a revision (<c>-R{n}</c>, approved again) and copied into orders.
/// </summary>
public sealed class QuotationService(
    SalesDbContext db,
    SalesDocumentPricer pricer,
    SalesSettingsService settings,
    SalesLookups lookups,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    IActivityLog activity,
    SalesAlerts alerts,
    ICurrentUser user,
    TimeProvider time)
{
    public async Task ApplyAsync(SalesQuotation doc, SaveSalesBody r, CancellationToken ct)
    {
        var options = new SalesDocumentPricer.Options(RequireWarehouse: false);
        await pricer.ApplyHeaderAsync(doc, r, options, ct);
        var s = await settings.GetAsync(doc.CompanyId, ct);
        doc.ValidUntil = r.ValidUntil ?? r.DocumentDate.AddDays(s.QuotationValidityDays);
        if (doc.ValidUntil < doc.DocumentDate)
        {
            throw ApiException.Validation("validUntil", "BEFORE_DOCUMENT_DATE");
        }

        if (doc.RootQuotationId == Guid.Empty)
        {
            doc.RootQuotationId = doc.Id;
        }

        await pricer.ApplyLinesAsync(doc, doc.Lines, r.Lines, options, null, ct);
        await pricer.CalculateAsync(doc, doc.Lines, enforce: true, checkOverride: true, ct);
    }

    public async Task<QuotationResponse?> ResponseAsync(Guid quotationId, CancellationToken ct) =>
        await db.QuotationResponses.AsNoTracking().Where(r => r.QuotationId == quotationId).OrderByDescending(r => r.RespondedAt).FirstOrDefaultAsync(ct);

    /// <summary>
    /// Records a customer's answer: the quotation must be released, current (not superseded by a revision), unanswered and — to accept it — still
    /// valid in the company's time zone (SPEC §7: an expired quotation cannot be accepted).
    /// </summary>
    public async Task<QuotationResponse> RecordResponseAsync(SalesQuotation doc, bool accepted, string name, string? comment, string? ip, string? agent, Guid? linkId,
        string source, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(doc.Status == DocumentStatus.Cancelled ? SalesErrorCodes.QuotationSuperseded : SalesErrorCodes.SourceNotReleased,
                details: new { status = doc.Status.ToString() });
        }

        if (await ResponseAsync(doc.Id, ct) is { } earlier)
        {
            throw ApiException.Conflict(SalesErrorCodes.QuotationAnswered, details: new { accepted = earlier.Accepted, at = earlier.RespondedAt });
        }

        var company = await lookups.CompanyAsync(doc.CompanyId, ct);
        if (accepted && SalesText.Today(time, company?.TimeZone) > doc.ValidUntil)
        {
            throw new ApiException(410, SalesErrorCodes.QuotationExpired, "The quotation expired: it can no longer be accepted.", details: new { validUntil = doc.ValidUntil });
        }

        var response = new QuotationResponse
        {
            QuotationId = doc.Id, Accepted = accepted, Name = SalesText.Trim(name, 120) ?? "-", Comment = SalesText.Trim(comment, 1000), IpAddress = ip, UserAgent = agent,
            RespondedAt = time.GetUtcNow(), ShareLinkId = linkId, Source = source,
        };
        db.QuotationResponses.Add(response);
        await db.SaveChangesAsync(ct);
        if (source == "user")
        {
            await activity.AddAsync(doc.TypeKey, doc.Id, accepted ? "quotation:accepted" : "quotation:rejected", new { by = response.Name, comment = response.Comment, user = user.UserId },
                ct);
        }

        await alerts.QuotationAnsweredAsync(doc, response, ct);
        return response;
    }

    /// <summary>A revision draft of a released quotation (same number, <c>-R{n}</c>); posting it supersedes this version. Not once it became an order.</summary>
    public async Task<SalesQuotation> ReviseAsync(SalesQuotation doc, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "revise" });
        }

        var lineIds = doc.Lines.Select(l => l.Id).ToList();
        if (await db.OrderLines.AnyAsync(l => l.QuotationLineId != null && lineIds.Contains(l.QuotationLineId.Value)
                                              && db.Orders.Any(o => o.Id == l.DocumentId && o.Status != DocumentStatus.Cancelled), ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.QuotationConverted);
        }

        if (await db.Quotations.AnyAsync(q => q.RevisionOfId == doc.Id && q.Status != DocumentStatus.Cancelled && q.Status != DocumentStatus.Posted, ct))
        {
            throw ApiException.Conflict(SalesErrorCodes.RevisionPending);
        }

        var root = doc.RootQuotationId == doc.Id ? doc : await db.Quotations.AsNoTracking().FirstAsync(q => q.Id == doc.RootQuotationId, ct);
        var count = await db.Quotations.IgnoreQueryFilters([QueryFilters.SoftDelete]).CountAsync(q => q.RootQuotationId == doc.RootQuotationId && q.Id != doc.RootQuotationId, ct);
        var s = await settings.GetAsync(doc.CompanyId, ct);
        var revision = new SalesQuotation
        {
            TypeKey = doc.TypeKey, Number = $"{root.Number}-R{count + 1}", Revision = doc.Revision + 1, RootQuotationId = doc.RootQuotationId, RevisionOfId = doc.Id,
        };
        CopyHeader(doc, revision);
        revision.ValidUntil = SalesText.Today(time, (await lookups.CompanyAsync(doc.CompanyId, ct))?.TimeZone).AddDays(s.QuotationValidityDays);
        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            var line = new QuotationLine { DocumentId = revision.Id };
            CopyLine(l, line, l.Quantity, l.BaseQuantity);
            line.PriceSource = l.PriceSource;
            revision.Lines.Add(line);
        }

        revision.DraftReference = await numbering.NextDraftReferenceAsync(revision.TypeKey, ct);
        db.Quotations.Add(revision);
        links.Link(doc.TypeKey, doc.Id, revision.TypeKey, revision.Id, DocumentLinkKind.Related);
        return revision;
    }

    /// <summary>What each line of a quotation can still give to orders (base units): its quantity less the order lines made from it (drafts too).</summary>
    public async Task<IReadOnlyDictionary<Guid, decimal>> OrderedAsync(SalesQuotation doc, Guid? excluding, CancellationToken ct)
    {
        var ids = doc.Lines.Select(l => l.Id).ToList();
        return await (from l in db.OrderLines.AsNoTracking()
                      join o in db.Orders.AsNoTracking() on l.DocumentId equals o.Id
                      where l.QuotationLineId != null && ids.Contains(l.QuotationLineId.Value) && o.Status != DocumentStatus.Cancelled && o.ReversalOfId == null && o.Id != excluding
                      group l by l.QuotationLineId into g
                      select new { g.Key, Quantity = g.Sum(x => x.BaseQuantity) }).ToDictionaryAsync(x => x.Key!.Value, x => x.Quantity, ct);
    }

    public static void CopyHeader(PricedDocument from, PricedDocument to)
    {
        to.CompanyId = from.CompanyId;
        to.BranchId = from.BranchId;
        to.CustomerId = from.CustomerId;
        to.PartnerGroupId = from.PartnerGroupId;
        to.SalesRepId = from.SalesRepId;
        to.PriceListId = from.PriceListId;
        to.PaymentTermId = from.PaymentTermId;
        to.WarehouseId = from.WarehouseId;
        to.PricesIncludeTax = from.PricesIncludeTax;
        to.DocumentDiscountPercent = from.DocumentDiscountPercent;
        to.CustomerReference = from.CustomerReference;
        to.Description = from.Description;
        to.DocumentDate = from.DocumentDate;
        to.CurrencyCode = from.CurrencyCode;
        to.ExchangeRate = from.ExchangeRate;
        to.Notes = from.Notes;
    }

    /// <summary>Copies a priced line (its price and discounts as promised) with a quantity.</summary>
    public static void CopyLine(PricedLine from, PricedLine to, decimal quantity, decimal baseQuantity)
    {
        to.LineNo = from.LineNo;
        to.ItemId = from.ItemId;
        to.Description = from.Description;
        to.UnitId = from.UnitId;
        to.Quantity = quantity;
        to.BaseQuantity = baseQuantity;
        to.IsStock = from.IsStock;
        to.WarehouseId = from.WarehouseId;
        to.CostCenterId = from.CostCenterId;
        to.FreeOfLineId = from.FreeOfLineId;
        SalesDocumentPricer.CopyPricing(from, to);
    }
}

/// <summary>
/// Sales orders (SPEC §7 step 2): priced drafts, credit-checked at submit (block, approval or the permission) and again at release under the
/// customer's lock, released by posting (reservations of the stock lines, P10), closed short, copied into deliveries and invoices.
/// </summary>
public sealed class OrderService(
    SalesDbContext db,
    SalesDocumentPricer pricer,
    QuotationService quotations,
    SalesProgress progress,
    SalesLookups lookups,
    SalesSettingsService settings,
    IStockCommitments commitments,
    IDocumentLinks links,
    IDocumentNumbering numbering,
    IActivityLog activity,
    ICurrentUser user,
    TimeProvider time)
{
    public async Task ApplyAsync(SalesOrder doc, SaveSalesBody r, CancellationToken ct)
    {
        var options = new SalesDocumentPricer.Options(RequireWarehouse: true);
        await pricer.ApplyHeaderAsync(doc, r, options, ct);
        doc.ExpectedDate = r.ExpectedDate;
        await pricer.ApplyLinesAsync(doc, doc.Lines, r.Lines, options, (line, input, previous) =>
        {
            line.ExpectedDate = input.ExpectedDate ?? r.ExpectedDate;
            line.QuotationLineId = previous?.QuotationLineId;
        }, ct);
        await pricer.CalculateAsync(doc, doc.Lines, enforce: true, checkOverride: true, ct);
    }

    /// <summary>An order draft from a released quotation (Copy From): what remains of its lines, at the quoted prices and discounts.</summary>
    public async Task<SalesOrder> FromQuotationAsync(SalesQuotation quotation, OrderFromQuotationBody r, CancellationToken ct)
    {
        if (quotation.Status != DocumentStatus.Posted || quotation.ReversalOfId is not null)
        {
            throw ApiException.Conflict(quotation.Status == DocumentStatus.Cancelled ? SalesErrorCodes.QuotationSuperseded : SalesErrorCodes.SourceNotReleased,
                details: new { status = quotation.Status.ToString() });
        }

        var response = await quotations.ResponseAsync(quotation.Id, ct);
        if (response is { Accepted: false })
        {
            throw ApiException.Conflict(SalesErrorCodes.QuotationRejected, details: new { by = response.Name });
        }

        var company = await lookups.CompanyAsync(quotation.CompanyId, ct);
        if (response is null && SalesText.Today(time, company?.TimeZone) > quotation.ValidUntil)
        {
            throw new ApiException(410, SalesErrorCodes.QuotationExpired, details: new { validUntil = quotation.ValidUntil });
        }

        var ordered = await quotations.OrderedAsync(quotation, null, ct);
        var items = await lookups.ItemsAsync(quotation.Lines.Where(l => l.ItemId is not null).Select(l => l.ItemId!.Value), ct);
        var doc = new SalesOrder { TypeKey = SalesDocumentTypes.Order, QuotationId = quotation.Id };
        QuotationService.CopyHeader(quotation, doc);
        doc.DocumentDate = r.DocumentDate;
        doc.WarehouseId = r.WarehouseId ?? quotation.WarehouseId;
        doc.ExpectedDate = r.ExpectedDate;
        doc.CustomerReference = r.CustomerReference ?? quotation.CustomerReference;
        doc.Reference = quotation.Number;
        foreach (var (source, quantity, baseQuantity) in Pick(quotation.Lines, l => l.BaseQuantity - ordered.GetValueOrDefault(l.Id), r.Lines, items))
        {
            var line = new SalesOrderLine { DocumentId = doc.Id, QuotationLineId = source.Id, ExpectedDate = r.ExpectedDate };
            QuotationService.CopyLine(source, line, quantity, baseQuantity);
            line.LineNo = doc.Lines.Count + 1;
            if (line.IsStock)
            {
                line.WarehouseId ??= doc.WarehouseId ?? throw ApiException.Validation("warehouseId", SalesErrorCodes.WarehouseRequired);
            }

            doc.Lines.Add(line);
            links.LinkLine(quotation.TypeKey, quotation.Id, source.Id, doc.TypeKey, doc.Id, line.Id, baseQuantity);
        }

        ReLink(doc.Lines);
        await pricer.CalculateAsync(doc, doc.Lines, enforce: true, checkOverride: false, ct);
        links.Link(quotation.TypeKey, quotation.Id, doc.TypeKey, doc.Id, DocumentLinkKind.CopiedFrom);
        doc.DraftReference = await numbering.NextDraftReferenceAsync(doc.TypeKey, ct);
        db.Orders.Add(doc);
        return doc;
    }

    /// <summary>Free lines copied from a source point at their copied line.</summary>
    public static void ReLink<TLine>(IReadOnlyList<TLine> lines) where TLine : PricedLine
    {
        foreach (var free in lines.Where(l => l.IsFree && l.FreeOfLineId is not null))
        {
            free.FreeOfLineId = lines.FirstOrDefault(l => !l.IsFree && l.LineNo < free.LineNo)?.Id ?? free.FreeOfLineId;
        }
    }

    /// <summary>
    /// The lines to copy: every line with something remaining (the given ones with their quantities in the source unit, checked against what
    /// remains), as (line, quantity in its unit, base quantity).
    /// </summary>
    public static List<(TLine Line, decimal Quantity, decimal BaseQuantity)> Pick<TLine>(IEnumerable<TLine> source, Func<TLine, decimal> remainingBase,
        IReadOnlyList<CopyLine>? picked, IReadOnlyDictionary<Guid, Inventory.Contracts.ItemInfo> items) where TLine : PricedLine
    {
        var all = source.OrderBy(l => l.LineNo).ToList();
        var result = new List<(TLine, decimal, decimal)>();
        foreach (var line in picked is null ? all : picked.Select(p => all.FirstOrDefault(l => l.Id == p.LineId) ?? throw ApiException.Validation("lines", SalesErrorCodes.LineNotFound)))
        {
            var factor = SalesLookups.Factor(items, line.ItemId, line.UnitId);
            var left = Math.Max(remainingBase(line), 0);
            var asked = picked?.FirstOrDefault(p => p.LineId == line.Id)?.Quantity;
            var baseQuantity = asked is { } q ? Math.Round(q * factor, 6, MidpointRounding.AwayFromZero) : left;
            if (asked is <= 0 || baseQuantity > left)
            {
                throw ApiException.Conflict(SalesErrorCodes.ExceedsRemaining, details: new { line = line.LineNo, remaining = left, asked = baseQuantity });
            }

            if (baseQuantity > 0)
            {
                result.Add((line, asked ?? Math.Round(baseQuantity / factor, 6, MidpointRounding.AwayFromZero), baseQuantity));
            }
        }

        if (result.Count == 0)
        {
            throw ApiException.Conflict(SalesErrorCodes.NothingRemaining);
        }

        return result;
    }

    public async Task<IReadOnlyDictionary<Guid, OrderLineProgressDto>> ProgressAsync(SalesOrder doc, CancellationToken ct)
    {
        var p = await progress.OrderLinesAsync(doc.Lines.Select(l => l.Id).ToList(), postedOnly: true, ct: ct);
        var reserved = doc.Status == DocumentStatus.Posted
            ? (await commitments.ForSourceAsync(SalesDocumentTypes.Order, doc.Id, ct)).Where(c => c.Kind == CommitmentKind.Reservation && c.Status == CommitmentStatus.Open)
            .GroupBy(c => c.SourceLineKey).ToDictionary(g => g.Key, g => g.Sum(c => c.Quantity - c.Consumed))
            : [];
        var company = await lookups.CompanyAsync(doc.CompanyId, ct);
        var today = SalesText.Today(time, company?.TimeZone);
        var invoiceStockEarly = (await settings.GetAsync(doc.CompanyId, ct)).InvoiceBeforeDelivery;
        return doc.Lines.ToDictionary(l => l.Id, l =>
        {
            var x = p.GetValueOrDefault(l.Id) ?? OrderLineProgress.None;
            var released = doc.Status == DocumentStatus.Posted && doc.ReversalOfId is null;
            var toDeliver = released && l.IsStock ? Math.Max(l.BaseQuantity - x.Delivered - x.Closed, 0) : 0;
            var invoiceable = l.IsStock && !invoiceStockEarly ? x.Delivered : l.BaseQuantity - x.Closed;
            var toInvoice = released ? Math.Max(invoiceable - x.Invoiced, 0) : 0;
            return new OrderLineProgressDto(l.Id, l.LineNo, l.BaseQuantity, x.Delivered, x.Invoiced, x.Closed, toDeliver, toInvoice, reserved.GetValueOrDefault(l.Id.ToString()),
                toDeliver > 0 && (l.ExpectedDate ?? doc.ExpectedDate) is { } expected && expected < today);
        });
    }

    /// <summary>An approved order not released yet goes back to draft: whatever changes, it is checked and approved again.</summary>
    public async Task ReopenAsync(SalesOrder doc, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Approved)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "reopen" });
        }

        doc.Status = DocumentStatus.Draft;
        doc.SubmittedBy = doc.ApprovedBy = null;
        doc.SubmittedAt = doc.ApprovedAt = null;
        doc.CreditStatus = CreditStatus.NotChecked;
        doc.ApprovalRequired = false;
        await db.SaveChangesAsync(ct);
        await activity.AddAsync(doc.TypeKey, doc.Id, "reopened", new { by = user.UserId }, ct);
    }

    /// <summary>Closes released lines short with a reason: nothing more is delivered or invoiced of them, and their reservation is released.</summary>
    public async Task CloseAsync(SalesOrder doc, CloseOrderBody r, CancellationToken ct)
    {
        if (doc.Status != DocumentStatus.Posted || doc.ReversalOfId is not null)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = doc.Status.ToString(), action = "close" });
        }

        if (string.IsNullOrWhiteSpace(r.Reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        var lines = r.LineIds is null
            ? doc.Lines.ToList()
            : r.LineIds.Select(id => doc.Lines.FirstOrDefault(l => l.Id == id) ?? throw ApiException.Validation("lineIds", SalesErrorCodes.LineNotFound)).ToList();
        var state = await progress.OrderLinesAsync(lines.Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var closed = 0;
        foreach (var l in lines)
        {
            var x = state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None;
            var left = l.BaseQuantity - Math.Max(l.IsStock ? x.Delivered : 0, x.Invoiced) - x.Closed;
            if (left <= 0)
            {
                continue;
            }

            db.Closures.Add(new OrderLineClosure { OrderId = doc.Id, OrderLineId = l.Id, ClosedBaseQuantity = left, Reason = SalesText.Trim(r.Reason, 500) });
            if (l.IsStock)
            {
                await commitments.ReleaseAsync(SalesDocumentTypes.Order, doc.Id, l.Id.ToString(), ct);
            }

            closed++;
        }

        if (closed == 0)
        {
            throw ApiException.Conflict(SalesErrorCodes.NothingRemaining);
        }

        await db.SaveChangesAsync(ct);
        await activity.AddAsync(doc.TypeKey, doc.Id, "closed", new { reason = r.Reason.Trim(), lines = closed }, ct);
    }
}

/// <summary>
/// Releasing and cancelling orders: the credit check again under the customer's lock (ADR 0014 §6), then the reservations of the stock lines
/// (strict, partial with backorders, or none, per the company), keyed by the order line. Cancelling (no delivery or invoice on it) releases them.
/// </summary>
public sealed class OrderPosting(SalesDbContext db, CreditService credit, SalesSettingsService settings, IStockCommitments commitments)
{
    public async Task PostAsync(SalesOrder doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            var original = await db.Orders.AsNoTracking().FirstAsync(o => o.Id == originalId, ct);
            var lineIds = await db.OrderLines.AsNoTracking().Where(l => l.DocumentId == originalId).Select(l => l.Id).ToListAsync(ct);
            if (await db.DeliveryLines.AnyAsync(l => lineIds.Contains(l.OrderLineId) && db.Deliveries.Any(d => d.Id == l.DocumentId && d.Status != DocumentStatus.Cancelled
                                                       && d.ReversalOfId == null), ct)
                || await db.InvoiceLines.AnyAsync(l => l.OrderLineId != null && lineIds.Contains(l.OrderLineId.Value)
                                                         && db.Invoices.Any(i => i.Id == l.DocumentId && i.Status != DocumentStatus.Cancelled && i.ReversalOfId == null), ct))
            {
                throw ApiException.Conflict(SalesErrorCodes.OrderHasDocuments, "Deliveries or invoices were made from the order: cancel them first, or close the order.");
            }

            await commitments.ReleaseAsync(SalesDocumentTypes.Order, original.Id, ct: ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        await credit.EnforceAtPostingAsync(doc, ct);
        var policy = (await settings.GetAsync(doc.CompanyId, ct)).Reservation;
        if (policy == ReservationPolicy.None)
        {
            return;
        }

        foreach (var l in doc.Lines.Where(l => l.IsStock && l.ItemId is not null && l.BaseQuantity > 0))
        {
            await commitments.ReserveAsync(new CommitmentRequest
            {
                ItemId = l.ItemId!.Value, WarehouseId = l.WarehouseId!.Value, SourceType = SalesDocumentTypes.Order, SourceId = doc.Id, SourceLineKey = l.Id.ToString(),
                SourceNumber = doc.Number, Quantity = l.BaseQuantity, Date = l.ExpectedDate ?? doc.ExpectedDate, AllowPartial = policy == ReservationPolicy.Partial,
                AgainstIncoming = policy == ReservationPolicy.Partial,
            }, ct);
        }
    }
}
