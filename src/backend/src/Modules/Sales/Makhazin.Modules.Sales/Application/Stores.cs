using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Application;

// ------------------------------------------------------------------------------------------------
// The P3 stores of the sales documents. The lifecycle applies the permissions and the branch scope; each store loads its document with an
// update lock, gives the approval facts (amounts in base currency, the exceptions), checks at submit what depends on the submitting user and
// the moment (discount limit, minimum price, credit limit), and builds the reversal of a posted document.
// ------------------------------------------------------------------------------------------------

internal sealed class QuotationStore(SalesDbContext db, SalesDocumentPricer pricer, TimeProvider time) : IDocumentStore
{
    public string TypeKey => SalesDocumentTypes.Quotation;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<SalesQuotation>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Quotations.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (SalesQuotation)document;
        var facts = new Dictionary<string, decimal>(SalesDocumentPricer.Facts(doc, doc.Lines.Count)) { ["revision"] = doc.Revision };
        return facts;
    }

    public Task OnSubmittingAsync(Document document, CancellationToken ct)
    {
        var doc = (SalesQuotation)document;
        return pricer.EvaluateExceptionsAsync(doc, doc.Lines, enforce: true, ct);
    }

    public async Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var doc = (SalesQuotation)document;
        if (doc.ReversalOfId is not null)
        {
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", SalesErrorCodes.LinesRequired);
        }

        if (doc.RevisionOfId is { } previousId)
        {
            // A revision supersedes the version it revises (cancelled with the reason; it can no longer be answered or converted).
            var previous = await db.Quotations.FirstAsync(q => q.Id == previousId, ct);
            if (previous.Status != DocumentStatus.Posted)
            {
                throw ApiException.Conflict(SalesErrorCodes.QuotationSuperseded, details: new { quotation = previous.DisplayNumber, status = previous.Status.ToString() });
            }

            previous.Status = DocumentStatus.Cancelled;
            previous.CancelledAt = time.GetUtcNow();
            previous.CancelledBy = doc.PostedBy;
            previous.CancellationReason = $"عُدِّل بـ {doc.Number} | Revised by {doc.Number}";
        }
    }

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SalesQuotation)original;
        var reversal = new SalesQuotation
        {
            TypeKey = source.TypeKey, RootQuotationId = source.RootQuotationId, Revision = source.Revision, ValidUntil = source.ValidUntil, Total = source.Total,
            TotalBase = source.TotalBase, CustomerId = source.CustomerId, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        db.Quotations.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Quotations.Remove((SalesQuotation)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class OrderStore(SalesDbContext db, SalesDocumentPricer pricer, CreditService credit, OrderPosting posting) : IDocumentStore
{
    public string TypeKey => SalesDocumentTypes.Order;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<SalesOrder>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Orders.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (SalesOrder)document;
        return SalesDocumentPricer.Facts(doc, doc.Lines.Count);
    }

    /// <summary>The credit check (block, approval or the permission) and the submitter's discount limit and minimum prices.</summary>
    public async Task OnSubmittingAsync(Document document, CancellationToken ct)
    {
        var doc = (SalesOrder)document;
        await credit.CheckAtSubmitAsync(doc, ct);
        await pricer.EvaluateExceptionsAsync(doc, doc.Lines, enforce: true, ct);
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((SalesOrder)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SalesOrder)original;
        var reversal = new SalesOrder
        {
            TypeKey = source.TypeKey, CustomerId = source.CustomerId, PartnerGroupId = source.PartnerGroupId, SalesRepId = source.SalesRepId, WarehouseId = source.WarehouseId,
            NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, Total = source.Total, TotalBase = source.TotalBase, QuotationId = source.QuotationId,
            Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            var line = new SalesOrderLine { DocumentId = reversal.Id };
            QuotationService.CopyLine(l, line, l.Quantity, l.BaseQuantity);
            line.NetAmount = l.NetAmount;
            line.TaxAmount = l.TaxAmount;
            line.LineTotal = l.LineTotal;
            reversal.Lines.Add(line);
        }

        db.Orders.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Orders.Remove((SalesOrder)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class DeliveryStore(SalesDbContext db, DeliveryPosting posting) : IDocumentStore
{
    public string TypeKey => SalesDocumentTypes.Delivery;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<Delivery>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
            await db.Entry(doc).Collection(d => d.Lots).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Deliveries.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (Delivery)document;
        return new Dictionary<string, decimal> { ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((Delivery)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (Delivery)original;
        var reversal = new Delivery
        {
            TypeKey = source.TypeKey, CustomerId = source.CustomerId, PartnerGroupId = source.PartnerGroupId, SalesRepId = source.SalesRepId, OrderId = source.OrderId,
            WarehouseId = source.WarehouseId, FlowSteps = source.FlowSteps, TotalQuantity = source.TotalQuantity,
            Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new DeliveryLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, OrderLineId = l.OrderLineId, ItemId = l.ItemId, UnitId = l.UnitId, Description = l.Description, Quantity = l.Quantity,
                BaseQuantity = l.BaseQuantity, CostBase = l.CostBase,
            });
        }

        db.Deliveries.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        var doc = (Delivery)document;
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted, "The delivery is in the warehouse: cancel its flow first.");
        }

        db.Deliveries.Remove(doc);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

/// <summary>Invoices (<c>sa.invoice</c>) and POS sales (<c>sa.posSale</c>, no approval: the POS contract posts them as a process) share the store.</summary>
internal class InvoiceStoreBase(SalesDbContext db, SalesDocumentPricer pricer, CreditService credit, InvoicePosting posting, string typeKey) : IDocumentStore
{
    public string TypeKey => typeKey;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<SalesInvoice>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
            await db.Entry(doc).Collection(d => d.Payments).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Invoices.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (SalesInvoice)document;
        return new Dictionary<string, decimal>(SalesDocumentPricer.Facts(doc, doc.Lines.Count)) { ["direct"] = doc.Kind == InvoiceKind.Standard ? 0 : 1 };
    }

    public async Task OnSubmittingAsync(Document document, CancellationToken ct)
    {
        var doc = (SalesInvoice)document;
        await credit.CheckAtSubmitAsync(doc, ct);
        await pricer.EvaluateExceptionsAsync(doc, doc.Lines, enforce: true, ct);
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((SalesInvoice)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SalesInvoice)original;
        var reversal = new SalesInvoice
        {
            TypeKey = source.TypeKey, Kind = source.Kind, CustomerId = source.CustomerId, PartnerGroupId = source.PartnerGroupId, SalesRepId = source.SalesRepId,
            OrderId = source.OrderId, WarehouseId = source.WarehouseId, TaxKind = source.TaxKind, NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, Total = source.Total,
            Payable = source.Payable, TotalBase = source.TotalBase, CostTotalBase = source.CostTotalBase, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            var line = new SalesInvoiceLine { DocumentId = reversal.Id, OrderLineId = l.OrderLineId, DeliveryLineId = l.DeliveryLineId, CostBase = l.CostBase };
            QuotationService.CopyLine(l, line, l.Quantity, l.BaseQuantity);
            line.NetAmount = l.NetAmount;
            line.TaxAmount = l.TaxAmount;
            line.LineTotal = l.LineTotal;
            reversal.Lines.Add(line);
        }

        db.Invoices.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Invoices.Remove((SalesInvoice)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class InvoiceStore(SalesDbContext db, SalesDocumentPricer pricer, CreditService credit, InvoicePosting posting)
    : InvoiceStoreBase(db, pricer, credit, posting, SalesDocumentTypes.Invoice);

internal sealed class PosSaleStore(SalesDbContext db, SalesDocumentPricer pricer, CreditService credit, InvoicePosting posting)
    : InvoiceStoreBase(db, pricer, credit, posting, SalesDocumentTypes.PosSale);

internal sealed class ReturnStore(SalesDbContext db, ReturnPosting posting) : IDocumentStore
{
    public string TypeKey => SalesDocumentTypes.Return;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<SalesReturn>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Returns.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (SalesReturn)document;
        return new Dictionary<string, decimal> { ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((SalesReturn)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SalesReturn)original;
        var reversal = new SalesReturn
        {
            TypeKey = source.TypeKey, InvoiceId = source.InvoiceId, CustomerId = source.CustomerId, PartnerGroupId = source.PartnerGroupId, SalesRepId = source.SalesRepId,
            WarehouseId = source.WarehouseId, ToInspection = source.ToInspection, FlowSteps = source.FlowSteps, TotalQuantity = source.TotalQuantity,
            Reason = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new SalesReturnLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, InvoiceLineId = l.InvoiceLineId, ItemId = l.ItemId, UnitId = l.UnitId, Description = l.Description,
                Quantity = l.Quantity, BaseQuantity = l.BaseQuantity, CostBase = l.CostBase,
            });
        }

        db.Returns.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        var doc = (SalesReturn)document;
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(SalesErrorCodes.FlowStarted, "The return is in the warehouse: cancel its flow first.");
        }

        db.Returns.Remove(doc);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class CreditNoteStore(SalesDbContext db, CreditNotePosting posting) : IDocumentStore
{
    public string TypeKey => SalesDocumentTypes.CreditNote;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<CreditNote>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
            await db.Entry(doc).Collection(d => d.Refunds).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.CreditNotes.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (CreditNote)document;
        return new Dictionary<string, decimal>
        {
            ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["amountDocument"] = doc.Total, ["lines"] = doc.Lines.Count,
            ["return"] = doc.ReturnId is null ? 0 : 1,
        };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((CreditNote)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (CreditNote)original;
        var reversal = new CreditNote
        {
            TypeKey = source.TypeKey, CustomerId = source.CustomerId, PartnerGroupId = source.PartnerGroupId, SalesRepId = source.SalesRepId, InvoiceId = source.InvoiceId,
            ReturnId = source.ReturnId, NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, Total = source.Total, Payable = source.Payable, TotalBase = source.TotalBase,
            Reason = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        db.CreditNotes.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.CreditNotes.Remove((CreditNote)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
