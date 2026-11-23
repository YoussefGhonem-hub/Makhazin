using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

/// <summary>P44/P45: the e-invoice documents of posted invoices, POS sales and credit notes, and the status the authority answered.</summary>
internal sealed class SalesEInvoicesContract(SalesDbContext db, IPartnerDirectory partners, SalesEInvoicing einvoicing, TimeProvider time) : ISalesEInvoices
{
    public async Task<SalesEInvoiceDocument?> FindAsync(string typeKey, Guid id, CancellationToken ct = default)
    {
        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == id && s.DocumentType == typeKey, ct);
        if (state is null)
        {
            return null;
        }

        if (SalesDocumentTypes.IsInvoice(typeKey))
        {
            var doc = await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstAsync(i => i.Id == id, ct);
            var lines = doc.Lines.OrderBy(l => l.LineNo).ToList();
            return await DocumentAsync(typeKey, id, doc.Number!, doc.TaxKind, doc.DocumentDate, doc.IssuedAt ?? doc.PostedAt ?? time.GetUtcNow(), doc.CompanyId, doc.BranchId,
                doc.CustomerId, doc.CustomerId is null ? InvoicePosting.Buyer(doc, "EG") : null, doc.CurrencyCode, doc.ExchangeRate, doc.TaxSnapshot,
                lines.Select(l => (l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, l.EtaSalesTotal, l.EtaDiscount, l.EtaNetTotal, l.TaxAmount, l.EtaTotal,
                    DocumentLines.Codes(l.TaxCodeIds))).ToList(), null, null, state, ct);
        }

        if (typeKey == SalesDocumentTypes.CreditNote)
        {
            var doc = await db.CreditNotes.AsNoTracking().Include(n => n.Lines).FirstAsync(n => n.Id == id, ct);
            var invoice = doc.InvoiceId is { } invoiceId ? await db.Invoices.AsNoTracking().FirstOrDefaultAsync(i => i.Id == invoiceId, ct) : null;
            return await DocumentAsync(typeKey, id, doc.Number!, TaxDocumentKind.CreditNote, doc.DocumentDate, doc.IssuedAt ?? doc.PostedAt ?? time.GetUtcNow(), doc.CompanyId,
                doc.BranchId, doc.CustomerId, null, doc.CurrencyCode, doc.ExchangeRate, doc.TaxSnapshot,
                doc.Lines.OrderBy(l => l.LineNo).Select(l => (l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, l.EtaSalesTotal, l.EtaDiscount, l.EtaNetTotal,
                    l.TaxAmount, l.EtaTotal, DocumentLines.Codes(l.TaxCodeIds))).ToList(), invoice?.Id, invoice?.Number, state, ct);
        }

        return null;
    }

    private async Task<SalesEInvoiceDocument> DocumentAsync(string typeKey, Guid id, string number, TaxDocumentKind kind, DateOnly date, DateTimeOffset issuedAt, Guid companyId,
        Guid branchId, Guid? customerId, EInvoiceParty? buyer, string currency, decimal rate, string? snapshot,
        IReadOnlyList<(int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal UnitPrice, decimal SalesTotal, decimal Discount, decimal Net,
            decimal Tax, decimal Total, IReadOnlyList<Guid>? Codes)> lines, Guid? originalId, string? originalNumber, EInvoiceState state, CancellationToken ct)
    {
        if (customerId is { } partnerId && await partners.FindAsync(partnerId, ct) is { } p)
        {
            buyer = new EInvoiceParty(p.Type, p.NameAr, p.TaxNumber, p.NationalId, p.Country, p.Address);
        }

        var readiness = await einvoicing.ReadinessLinesAsync(companyId,
            lines.Select(l => new PricedLineView(l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, l.Codes ?? [])).ToList(), ct);
        var taxes = snapshot is null ? null : JsonSerializer.Deserialize<TaxDocumentResult>(snapshot, OutboxExtensions.Json);
        return new SalesEInvoiceDocument(typeKey, id, number, kind, date, issuedAt, companyId, branchId, customerId, buyer, currency, rate,
            lines.Select((l, i) => new SalesEInvoiceLine(l.LineNo, l.ItemId, readiness[i].Description ?? "", readiness[i].ItemCodeType, readiness[i].ItemCode, readiness[i].UnitCode,
                l.Quantity, l.UnitPrice, l.SalesTotal, l.Discount, l.Net, l.Tax, l.Total)).ToList(),
            taxes!, originalId, originalNumber, state.Status, state.AuthorityId, state.QrPayload, state.Message);
    }

    public async Task RecordStatusAsync(string typeKey, Guid id, EInvoiceStatusUpdate update, CancellationToken ct = default)
    {
        var state = await db.EInvoiceStates.FirstOrDefaultAsync(s => s.DocumentId == id && s.DocumentType == typeKey, ct) ?? throw ApiException.NotFound();
        state.Status = update.Status;
        state.AuthorityId = update.AuthorityId ?? state.AuthorityId;
        state.QrPayload = update.QrPayload ?? state.QrPayload;
        state.Message = SalesText.Trim(update.Message, 2000);
        state.RawResponse = update.RawResponse ?? state.RawResponse;
        await db.SaveChangesAsync(ct);
    }

    public async Task<IReadOnlyList<SalesEInvoiceRef>> InStatusAsync(Guid companyId, EInvoiceStatus status, int take = 200, CancellationToken ct = default)
    {
        var states = await db.EInvoiceStates.AsNoTracking().Where(s => s.CompanyId == companyId && s.Status == status).OrderBy(s => s.CreatedAt).Take(take).ToListAsync(ct);
        var ids = states.Select(s => s.DocumentId).ToList();
        var invoices = await db.Invoices.AsNoTracking().Where(i => ids.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => (i.Number, i.DocumentDate), ct);
        var notes = await db.CreditNotes.AsNoTracking().Where(i => ids.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => (i.Number, i.DocumentDate), ct);
        return states.Select(s =>
        {
            var (number, date) = invoices.TryGetValue(s.DocumentId, out var i) ? i : notes.GetValueOrDefault(s.DocumentId);
            return new SalesEInvoiceRef(s.DocumentType, s.DocumentId, number ?? "", s.Kind, date, s.Status, s.Message);
        }).ToList();
    }
}

/// <summary>P20, P21, P46: posted invoices and POS sales with their lines.</summary>
internal sealed class SalesInvoicesContract(SalesDbContext db) : ISalesInvoices
{
    public async Task<SalesInvoiceInfo?> FindAsync(Guid invoiceId, CancellationToken ct = default) =>
        await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstOrDefaultAsync(i => i.Id == invoiceId, ct) is { } doc ? ToInfo(doc) : null;

    public async Task<IReadOnlyList<SalesInvoiceInfo>> ForCustomerAsync(Guid customerId, DateOnly? from = null, DateOnly? to = null, CancellationToken ct = default) =>
        (await db.Invoices.AsNoTracking().Include(i => i.Lines)
            .Where(i => i.CustomerId == customerId && i.Status == DocumentStatus.Posted && i.ReversalOfId == null && (from == null || i.DocumentDate >= from)
                        && (to == null || i.DocumentDate <= to))
            .OrderBy(i => i.DocumentDate).ToListAsync(ct)).Select(ToInfo).ToList();

    private static SalesInvoiceInfo ToInfo(SalesInvoice d) => new(d.Id, d.TypeKey, d.DisplayNumber, d.Number, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.CustomerId,
        d.SalesRepId, d.CurrencyCode, d.ExchangeRate, d.NetTotal, d.TaxTotal, d.Total, d.Payable, d.TotalBase, d.PaidAmount, d.DueDate, d.TaxKind,
        d.Lines.OrderBy(l => l.LineNo).Select(l => new SalesInvoiceLineInfo(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, l.UnitPrice,
            l.NetAmount, l.TaxAmount, l.LineTotal, l.IsFree)).ToList());
}

/// <summary>
/// P10's label price hook: a shelf label prints the price a walk-in customer pays — the company's default price list of its base currency (the
/// branch's company), else the item's own sales price — in the label's unit, tax included as the list states it.
/// </summary>
internal sealed class LabelPriceSource(PricingService pricing, SalesLookups lookups, IItemCatalog catalog) : ILabelPriceSource
{
    public async Task<IReadOnlyDictionary<LabelPriceKey, LabelPrice>> PricesAsync(LabelPriceRequest request, CancellationToken ct = default)
    {
        var result = new Dictionary<LabelPriceKey, LabelPrice>();
        if (request.Items.Count == 0)
        {
            return result;
        }

        var currency = await lookups.BaseCurrencyAsync(request.CompanyId, ct);
        var items = await catalog.FindManyAsync(request.Items.Select(i => i.ItemId).Distinct(), ct);
        var data = await pricing.LoadAsync(items.Keys.ToList(), ct);
        foreach (var key in request.Items.Distinct())
        {
            if (!items.TryGetValue(key.ItemId, out var item) || item.Unit(key.UnitId) is not { } unit)
            {
                continue;
            }

            var price = PriceResolver.Resolve(data.Lists, data.ItemPrices, new PriceQuery(item.Id, unit.UnitId, item.BaseUnitId, unit.Factor, 1, request.Date, currency, currency, 1m,
                null, request.CompanyId));
            if (price.UnitPrice is { } value)
            {
                result[key] = new LabelPrice(value, currency, price.PricesIncludeTax);
            }
        }

        return result;
    }
}

/// <summary>
/// The customer's answer to a quotation through its share link (P4): recorded on the quotation with who, when and from which address; an
/// expired, superseded or already answered quotation refuses it (the link stays unanswered).
/// </summary>
internal sealed class QuotationShareHandler(SalesDbContext db, QuotationService quotations) : IShareLinkResponseHandler
{
    public bool Handles(string entityType) => entityType == SalesDocumentTypes.Quotation;

    public async Task OnRespondedAsync(ShareLinkResponse response, CancellationToken ct)
    {
        var doc = await db.Quotations.FirstOrDefaultAsync(q => q.Id == response.EntityId, ct) ?? throw ApiException.NotFound("LINK_NOT_FOUND");
        await quotations.RecordResponseAsync(doc, response.Accepted, response.Name, response.Comment, response.IpAddress, response.UserAgent, response.LinkId, "link", ct);
    }
}

/// <summary>Tax codes and categories on sales lines stay in use (they cannot be deleted while a line names them).</summary>
internal sealed class SalesTaxReferences(SalesDbContext db) : ITaxReferenceChecker
{
    public async Task<bool> UsesTaxCodeAsync(Guid taxCodeId, CancellationToken ct = default)
    {
        var code = taxCodeId.ToString();
        return await db.QuotationLines.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct)
               || await db.OrderLines.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct)
               || await db.InvoiceLines.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct)
               || await db.CreditNoteLines.AnyAsync(l => l.TaxCodeIds != null && l.TaxCodeIds.Contains(code), ct);
    }

    public async Task<bool> UsesTaxCategoryAsync(Guid taxCategoryId, CancellationToken ct = default) =>
        await db.QuotationLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct) || await db.OrderLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct)
        || await db.InvoiceLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct) || await db.CreditNoteLines.AnyAsync(l => l.TaxCategoryId == taxCategoryId, ct);
}
