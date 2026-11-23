using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

// ------------------------------------------------------------------------------------------------
// The P3 stores of the eight purchasing documents. The lifecycle applies the permissions and the branch scope; each store loads its
// document with an update lock, gives the approval facts (amounts in base currency) and builds the reversal of a posted document.
// ------------------------------------------------------------------------------------------------

internal sealed class RequestStore(PurchasingDbContext db) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Request;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<PurchaseRequest>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Requests.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (PurchaseRequest)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.EstimatedAmount, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) =>
        ((PurchaseRequest)document).Lines.Count == 0 ? throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired) : Task.CompletedTask;

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (PurchaseRequest)original;
        var reversal = new PurchaseRequest
        {
            TypeKey = source.TypeKey, Origin = source.Origin, WarehouseId = source.WarehouseId, CostCenterId = source.CostCenterId, RequesterId = source.RequesterId,
            NeededBy = source.NeededBy, TotalQuantity = source.TotalQuantity, EstimatedAmount = source.EstimatedAmount,
            Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new PurchaseRequestLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ItemId = l.ItemId, Description = l.Description, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity,
            });
        }

        db.Requests.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Requests.Remove((PurchaseRequest)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class RfqStore(PurchasingDbContext db) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Rfq;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<Rfq>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Rfqs.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (Rfq)document;
        return new Dictionary<string, decimal> { ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public async Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var doc = (Rfq)document;
        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", PurchasingErrorCodes.LinesRequired);
        }

        if (!await db.RfqVendors.AnyAsync(v => v.RfqId == doc.Id, ct))
        {
            throw ApiException.Validation("vendorIds", PurchasingErrorCodes.RfqVendorsRequired);
        }
    }

    public async Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (Rfq)original;
        if (await db.RfqQuotes.AnyAsync(q => q.RfqId == source.Id && q.AwardedQuantity > 0, ct))
        {
            throw ApiException.Conflict(PurchasingErrorCodes.AlreadyAwarded, "Orders were made from the RFQ: cancel them first.");
        }

        var reversal = new Rfq { TypeKey = source.TypeKey, RequestId = source.RequestId, TotalQuantity = source.TotalQuantity, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}" };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new RfqLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ItemId = l.ItemId, Description = l.Description, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity,
            });
        }

        db.Rfqs.Add(reversal);
        return reversal;
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Rfqs.Remove((Rfq)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class OrderStore(PurchasingDbContext db, OrderPosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Order;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<PurchaseOrder>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Orders.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    /// <summary><c>amount</c> and <c>amountBase</c> are the total in base currency (approval limits and the creator rule compare them); <c>amountDocument</c> in the order's currency.</summary>
    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (PurchaseOrder)document;
        return new Dictionary<string, decimal>
        {
            ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["amountDocument"] = doc.Total, ["lines"] = doc.Lines.Count, ["revision"] = doc.Revision,
        };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((PurchaseOrder)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (PurchaseOrder)original;
        var reversal = new PurchaseOrder
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, WarehouseId = source.WarehouseId, RootOrderId = source.RootOrderId,
            Revision = source.Revision, NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, WithholdingTotal = source.WithholdingTotal, Total = source.Total,
            TotalBase = source.TotalBase, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new PurchaseOrderLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, RootLineId = l.RootLineId, ItemId = l.ItemId, Description = l.Description, UnitId = l.UnitId, Quantity = l.Quantity,
                BaseQuantity = l.BaseQuantity, UnitPrice = l.UnitPrice, NetAmount = l.NetAmount, TaxAmount = l.TaxAmount, IsStock = l.IsStock, WarehouseId = l.WarehouseId,
            });
        }

        db.Orders.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Orders.Remove((PurchaseOrder)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class ReceiptStore(PurchasingDbContext db, ReceiptPosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Receipt;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<GoodsReceipt>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
            await db.Entry(doc).Collection(d => d.Lots).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Receipts.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (GoodsReceipt)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalValueBase, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((GoodsReceipt)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (GoodsReceipt)original;
        var reversal = new GoodsReceipt
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, OrderId = source.OrderId, RootOrderId = source.RootOrderId,
            WarehouseId = source.WarehouseId, FlowSteps = source.FlowSteps, TotalQuantity = source.TotalQuantity, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new GoodsReceiptLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, OrderLineId = l.OrderLineId, OrderRootLineId = l.OrderRootLineId, ItemId = l.ItemId, UnitId = l.UnitId, IsStock = l.IsStock,
                Quantity = l.Quantity, BaseQuantity = l.BaseQuantity, UnitPrice = l.UnitPrice, UnitCostBase = l.UnitCostBase, ValueBase = l.ValueBase, Description = l.Description,
            });
        }

        db.Receipts.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        var doc = (GoodsReceipt)document;
        if (doc.FlowId is not null)
        {
            throw ApiException.Conflict(PurchasingErrorCodes.FlowStarted, "The receipt is in the warehouse: cancel its flow first.");
        }

        db.Receipts.Remove(doc);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class BillStore(PurchasingDbContext db, BillPosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Bill;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<VendorBill>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Bills.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (VendorBill)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["amountDocument"] = doc.Payable, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((VendorBill)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (VendorBill)original;
        var reversal = new VendorBill
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, VendorInvoiceNumber = source.VendorInvoiceNumber,
            VendorInvoiceDate = source.VendorInvoiceDate, OrderId = source.OrderId, NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, WithholdingTotal = source.WithholdingTotal,
            Total = source.Total, Payable = source.Payable, TotalBase = source.TotalBase, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new VendorBillLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, Kind = l.Kind, ItemId = l.ItemId, Description = l.Description, UnitId = l.UnitId, Quantity = l.Quantity,
                BaseQuantity = l.BaseQuantity, UnitPrice = l.UnitPrice, NetAmount = l.NetAmount, TaxAmount = l.TaxAmount, IsStock = l.IsStock,
            });
        }

        db.Bills.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Bills.Remove((VendorBill)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class ReturnStore(PurchasingDbContext db, ReturnPosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.Return;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<PurchaseReturn>(id, ct);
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
        var doc = (PurchaseReturn)document;
        var value = doc.Lines.Sum(l => Math.Round(l.Quantity * l.UnitPrice * doc.ExchangeRate, 2, MidpointRounding.AwayFromZero));
        return new Dictionary<string, decimal> { ["amount"] = value, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((PurchaseReturn)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (PurchaseReturn)original;
        var reversal = new PurchaseReturn
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, ReceiptId = source.ReceiptId, WarehouseId = source.WarehouseId,
            TotalQuantity = source.TotalQuantity, Reason = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new PurchaseReturnLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ReceiptLineId = l.ReceiptLineId, ItemId = l.ItemId, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity,
                BatchNumber = l.BatchNumber, SerialNumbers = l.SerialNumbers, UnitPrice = l.UnitPrice, CostBase = l.CostBase,
            });
        }

        db.Returns.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Returns.Remove((PurchaseReturn)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class DebitNoteStore(PurchasingDbContext db, DebitNotePosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.DebitNote;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<DebitNote>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.DebitNotes.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Payable)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (DebitNote)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((DebitNote)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (DebitNote)original;
        var reversal = new DebitNote
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, BillId = source.BillId, ReturnId = source.ReturnId,
            NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, Total = source.Total, Payable = source.Payable, TotalBase = source.TotalBase,
            Reason = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new DebitNoteLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, Kind = l.Kind, ItemId = l.ItemId, AccountId = l.AccountId, Description = l.Description, Quantity = l.Quantity,
                UnitPrice = l.UnitPrice, NetAmount = l.NetAmount, TaxAmount = l.TaxAmount, CostBase = l.CostBase,
            });
        }

        db.DebitNotes.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.DebitNotes.Remove((DebitNote)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class LandedCostStore(PurchasingDbContext db, LandedCostPosting posting) : IDocumentStore
{
    public string TypeKey => PurchasingDocumentTypes.LandedCost;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<LandedCost>(id, ct);
        if (doc is not null)
        {
            await db.Entry(doc).Collection(d => d.Charges).LoadAsync(ct);
            await db.Entry(doc).Collection(d => d.Targets).LoadAsync(ct);
        }

        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.LandedCosts.AsNoTracking().Where(d => ids.Contains(d.Id))
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.Total)).ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (LandedCost)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalBase, ["amountBase"] = doc.TotalBase, ["lines"] = doc.Charges.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((LandedCost)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (LandedCost)original;
        var reversal = new LandedCost
        {
            TypeKey = source.TypeKey, VendorId = source.VendorId, PartnerGroupId = source.PartnerGroupId, VendorInvoiceNumber = source.VendorInvoiceNumber,
            VendorInvoiceDate = source.VendorInvoiceDate, Method = source.Method, NetTotal = source.NetTotal, TaxTotal = source.TaxTotal, Total = source.Total,
            Payable = source.Payable, TotalBase = source.TotalBase, Description = $"إلغاء {source.Number} | Cancellation of {source.Number}",
        };
        foreach (var c in source.Charges.OrderBy(c => c.LineNo))
        {
            reversal.Charges.Add(new LandedCostCharge { DocumentId = reversal.Id, LineNo = c.LineNo, Kind = c.Kind, Description = c.Description, Amount = c.Amount });
        }

        db.LandedCosts.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.LandedCosts.Remove((LandedCost)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
