using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Samples.Domain;
using Makhazin.Modules.Samples.Infrastructure;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Samples.Application;

internal sealed class SampleRequestStore(SamplesDbContext db) : IDocumentStore
{
    public string TypeKey => SampleRequest.Type;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var request = await db.FindForUpdateAsync<SampleRequest>(id, ct);
        if (request is not null)
        {
            await db.Entry(request).Collection(r => r.Lines).LoadAsync(ct);
        }

        return request;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Requests.AsNoTracking().Where(r => ids.Contains(r.Id))
            .Select(r => new DocumentSummary(r.Id, r.TypeKey, r.Number, r.DraftReference, r.Status, r.DocumentDate, r.BranchId, r.TotalAmount))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var request = (SampleRequest)document;
        return new Dictionary<string, decimal> { ["amount"] = request.TotalAmount, ["discountPercent"] = request.MaxDiscountPercent };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var request = (SampleRequest)document;
        if (request.Lines.Count == 0 && request.ReversalOfId is null)
        {
            throw SharedKernel.ApiException.Validation("lines", "REQUIRED");
        }

        return Task.CompletedTask;
    }

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SampleRequest)original;
        var reversal = new SampleRequest
        {
            TypeKey = SampleRequest.Type,
            PartnerName = source.PartnerName,
            Notes = $"Reversal of {source.Number}",
            Lines = source.Lines.Select(l => new SampleRequestLine
            {
                Description = l.Description,
                Quantity = -l.Quantity,
                UnitPrice = l.UnitPrice,
                DiscountPercent = l.DiscountPercent,
                UnitCost = l.UnitCost,
            }).ToList(),
        };
        foreach (var line in reversal.Lines)
        {
            line.DocumentId = reversal.Id;
        }

        reversal.Recalculate();
        db.Requests.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Requests.Remove((SampleRequest)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class SampleFulfilmentStore(SamplesDbContext db) : IDocumentStore
{
    public string TypeKey => SampleFulfilment.Type;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var fulfilment = await db.FindForUpdateAsync<SampleFulfilment>(id, ct);
        if (fulfilment is not null)
        {
            await db.Entry(fulfilment).Collection(r => r.Lines).LoadAsync(ct);
        }

        return fulfilment;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Fulfilments.AsNoTracking().Where(r => ids.Contains(r.Id))
            .Select(r => new DocumentSummary(r.Id, r.TypeKey, r.Number, r.DraftReference, r.Status, r.DocumentDate, r.BranchId, null))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document) =>
        new Dictionary<string, decimal> { ["quantity"] = ((SampleFulfilment)document).Lines.Sum(l => l.Quantity) };

    public Task OnPostingAsync(Document document, CancellationToken ct) => Task.CompletedTask;

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (SampleFulfilment)original;
        var reversal = new SampleFulfilment { TypeKey = SampleFulfilment.Type, SourceRequestId = source.SourceRequestId };
        reversal.Lines = source.Lines.Select(l => new SampleFulfilmentLine
        {
            DocumentId = reversal.Id,
            LineNo = l.LineNo,
            Description = l.Description,
            Quantity = -l.Quantity,
        }).ToList();
        db.Fulfilments.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Fulfilments.Remove((SampleFulfilment)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
