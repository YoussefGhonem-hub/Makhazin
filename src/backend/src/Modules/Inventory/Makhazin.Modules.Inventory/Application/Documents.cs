using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>A line to save. <see cref="Id"/> is the existing line's id when editing (the write rule keeps its stored cost).</summary>
public sealed record SaveDocumentLine(
    Guid ItemId,
    decimal Quantity,
    Guid? UnitId = null,
    Guid? LocationId = null,
    string? BatchNumber = null,
    DateOnly? ProductionDate = null,
    DateOnly? ExpiryDate = null,
    IReadOnlyList<string>? SerialNumbers = null,
    decimal? UnitCost = null,
    Guid? CostCenterId = null,
    Guid? ExpenseAccountId = null,
    string? Description = null,
    Guid? Id = null);

public sealed record SaveDocumentRequest(
    DateOnly DocumentDate,
    Guid WarehouseId,
    IReadOnlyList<SaveDocumentLine> Lines,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    ScrapMode? ScrapMode = null,
    string? Reason = null,
    InternalIssueKind? IssueKind = null,
    Guid? CostCenterId = null,
    Guid? ExpenseAccountId = null,
    Guid? ProjectId = null,
    string? RecipientName = null,
    string? RowVersion = null);

/// <summary>
/// Drafts of the manual inventory documents: the warehouse the user may use, the items, units and quantities, batches and serials, and
/// for opening stock the cost (a sensitive field: users without <c>sensitive.viewCost</c> cannot set it and the line keeps its stored
/// cost). A draft is checked like a posting, so what is saved can be posted; the stock itself is checked at posting.
/// </summary>
public sealed class InventoryDocumentService(InventoryDbContext db, InventoryAccess access, IExchangeRates rates, IGeneralLedger ledger)
{
    public const int MaxLines = 500;

    public async Task ApplyAsync(InventoryDocument doc, SaveDocumentRequest r, CancellationToken ct)
    {
        var warehouse = await access.RequireVisibleAsync(r.WarehouseId, ct);
        if (!warehouse.IsActive)
        {
            throw ApiException.Validation("warehouseId", InventoryErrorCodes.WarehouseInactive);
        }

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > MaxLines)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        var canSetCost = await access.SeesCostAsync(ct);
        var stored = doc.Lines.ToDictionary(l => l.Id, l => l.UnitCost);
        doc.WarehouseId = warehouse.Id;
        doc.CompanyId = warehouse.CompanyId;
        doc.BranchId = warehouse.BranchId;
        doc.DocumentDate = r.DocumentDate;
        doc.CurrencyCode = await rates.BaseCurrencyAsync(warehouse.CompanyId, ct);
        doc.ExchangeRate = 1m;
        doc.Description = InventoryText.Trim(r.Description, 500);
        doc.Reference = InventoryText.Trim(r.Reference, 100);
        doc.Notes = InventoryText.Trim(r.Notes, 2000);
        doc.Reason = InventoryText.Trim(r.Reason, 500);
        doc.ScrapMode = doc.TypeKey == InventoryDocumentTypes.Scrap ? r.ScrapMode ?? ScrapMode.WriteOff : null;
        doc.IssueKind = doc.TypeKey == InventoryDocumentTypes.InternalIssue ? r.IssueKind ?? InternalIssueKind.InternalUse : null;
        doc.CostCenterId = doc.TypeKey == InventoryDocumentTypes.InternalIssue ? r.CostCenterId : null;
        doc.ProjectId = doc.TypeKey == InventoryDocumentTypes.InternalIssue ? r.ProjectId : null;
        doc.RecipientName = doc.TypeKey == InventoryDocumentTypes.InternalIssue ? InventoryText.Trim(r.RecipientName, 200) : null;
        doc.ExpenseAccountId = doc.TypeKey == InventoryDocumentTypes.InternalIssue && r.ExpenseAccountId is { } header
            ? await ExpenseAccountAsync(header, warehouse.CompanyId, "expenseAccountId", ct)
            : null;

        db.DocumentLines.RemoveRange(doc.Lines);
        doc.Lines = [];
        var itemIds = r.Lines.Select(l => l.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().Include(i => i.Units).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        var units = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).AsNoTracking().ToDictionaryAsync(u => u.Id, u => u.Decimals, ct);
        var locations = await db.Locations.AsNoTracking().Where(l => l.WarehouseId == warehouse.Id).ToListAsync(ct);
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            string Field(string name) => $"lines[{i}].{name}";
            if (!items.TryGetValue(l.ItemId, out var item))
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemNotFound);
            }

            if (item.IsTemplate)
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemIsTemplate);
            }

            if (item.Type != ItemType.Stockable)
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemNotStockable);
            }

            if (!item.IsActive)
            {
                throw ApiException.Validation(Field("itemId"), InventoryErrorCodes.ItemInactive);
            }

            var unit = l.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
            if (unit is null)
            {
                throw ApiException.Validation(Field("unitId"), InventoryErrorCodes.UnitNotAllowed);
            }

            if (l.Quantity <= 0)
            {
                throw ApiException.Validation(Field("quantity"), "MUST_BE_POSITIVE");
            }

            var baseQuantity = UnitConversion.ToBase(l.Quantity, unit.Factor, units.GetValueOrDefault(item.BaseUnitId));
            if (l.LocationId is { } locationId && locations.All(x => x.Id != locationId))
            {
                throw ApiException.Validation(Field("locationId"), InventoryErrorCodes.LocationNotFound);
            }

            var serials = TrackingNumbers.CheckSerials(item.Tracking, baseQuantity, l.SerialNumbers);
            var batch = TrackingNumbers.Normalize(l.BatchNumber);
            if (item.Tracking == ItemTracking.Batch && batch is null)
            {
                throw ApiException.Validation(Field("batchNumber"), InventoryErrorCodes.BatchRequired);
            }

            if (item.Tracking == ItemTracking.None && batch is not null)
            {
                throw ApiException.Validation(Field("batchNumber"), InventoryErrorCodes.TrackingNotAllowed);
            }

            if (doc.TypeKey == InventoryDocumentTypes.Opening && item.HasExpiry && l.ExpiryDate is null
                && !await db.Batches.AnyAsync(b => b.ItemId == item.Id && b.Number == batch && b.ExpiryDate != null, ct))
            {
                throw ApiException.Validation(Field("expiryDate"), InventoryErrorCodes.ExpiryRequired);
            }

            decimal unitCost = 0;
            if (doc.TypeKey == InventoryDocumentTypes.Opening)
            {
                // The write rule: a user who may not see costs may not set them; the line keeps its stored cost (zero for a new line).
                decimal? kept = l.Id is { } lineId && stored.TryGetValue(lineId, out var c) ? c : null;
                unitCost = (canSetCost ? l.UnitCost : null) ?? kept ?? 0;
                if (unitCost < 0)
                {
                    throw ApiException.Validation(Field("unitCost"), "MUST_BE_POSITIVE");
                }
            }

            Guid? expense = null;
            if (doc.TypeKey == InventoryDocumentTypes.InternalIssue)
            {
                if ((l.CostCenterId ?? r.CostCenterId) is null)
                {
                    throw ApiException.Validation(Field("costCenterId"), InventoryErrorCodes.CostCenterRequired);
                }

                if (l.ExpenseAccountId is { } account)
                {
                    expense = await ExpenseAccountAsync(account, warehouse.CompanyId, Field("expenseAccountId"), ct);
                }
            }

            var line = new InventoryDocumentLine
            {
                Id = l.Id is { } keep && stored.ContainsKey(keep) ? keep : NewId.Next(),
                DocumentId = doc.Id, ItemId = item.Id, LocationId = l.LocationId, UnitId = unit.UnitId, Quantity = l.Quantity, BaseQuantity = baseQuantity,
                BatchNumber = batch, ProductionDate = l.ProductionDate, ExpiryDate = l.ExpiryDate, SerialNumbers = serials.Count == 0 ? null : string.Join('\n', serials),
                UnitCost = unitCost, CostCenterId = doc.TypeKey == InventoryDocumentTypes.InternalIssue ? l.CostCenterId : null, ExpenseAccountId = expense,
                Description = InventoryText.Trim(l.Description, 300),
            };
            doc.Lines.Add(line);
            db.DocumentLines.Add(line);
        }

        doc.Renumber();
        doc.TotalQuantity = doc.Lines.Sum(l => l.BaseQuantity);
        doc.TotalCost = await EstimateAsync(doc, ct);
    }

    /// <summary>The draft's value for approval rules (fact <c>amount</c>): opening stock at its cost, issues at the items' current average.</summary>
    private async Task<decimal> EstimateAsync(InventoryDocument doc, CancellationToken ct)
    {
        var decimals = await rates.DecimalsAsync(doc.CurrencyCode, ct);
        if (doc.TypeKey == InventoryDocumentTypes.Opening)
        {
            return doc.Lines.Sum(l => Math.Round(l.UnitCost * l.Quantity, decimals, MidpointRounding.AwayFromZero));
        }

        var itemIds = doc.Lines.Select(l => l.ItemId).Distinct().ToList();
        var costs = await db.ItemCosts.AsNoTracking().Where(c => c.CompanyId == doc.CompanyId && itemIds.Contains(c.ItemId))
            .ToDictionaryAsync(c => c.ItemId, c => c.Quantity > 0 ? c.Value / c.Quantity : c.LastUnitCost, ct);
        return doc.Lines.Sum(l => Math.Round(l.BaseQuantity * costs.GetValueOrDefault(l.ItemId), decimals, MidpointRounding.AwayFromZero));
    }

    private async Task<Guid> ExpenseAccountAsync(Guid accountId, Guid companyId, string field, CancellationToken ct)
    {
        var account = await ledger.FindAccountAsync(accountId, ct);
        if (account is null || account.CompanyId != companyId || account.IsGroup || !account.IsActive || account.IsControl || account.Type != AccountType.Expense)
        {
            throw ApiException.Validation(field, InventoryErrorCodes.InvalidExpenseAccount);
        }

        return account.Id;
    }
}

/// <summary>
/// Posting and cancelling a manual inventory document (ADR 0010 §5). One journal entry from the stock ledger's lines: opening stock is
/// Inventory against Opening balances (an opening entry); scrap is Scrap expense against Inventory, or a move to the Damaged location;
/// an internal issue is the expense (with its cost center) against Inventory. Cancelling mirrors the entry and the stock at the original cost.
/// </summary>
internal sealed class InventoryDocumentPosting(InventoryDbContext db, IStockLedger stock, IJournalPoster poster, IGeneralLedger ledger, IExchangeRates rates)
{
    public async Task PostAsync(InventoryDocument doc, CancellationToken ct)
    {
        if (doc.ReversalOfId is { } originalId)
        {
            await ReverseAsync(doc, originalId, ct);
            return;
        }

        if (doc.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", InventoryErrorCodes.LinesRequired);
        }

        if (doc.TypeKey == InventoryDocumentTypes.Scrap)
        {
            var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == doc.CompanyId, ct) ?? new InventorySettings();
            if (settings.ScrapRequiresApproval && !InventoryDocumentRules.WentThroughApproval(doc))
            {
                throw ApiException.Conflict(InventoryErrorCodes.ScrapApprovalRequired, "Scrap needs an approval rule for inv.scrap (SPEC §5.3).");
            }
        }

        var damaged = doc.ScrapMode == ScrapMode.MoveToDamaged
            ? await db.Locations.AsNoTracking().FirstAsync(l => l.WarehouseId == doc.WarehouseId && l.Kind == LocationKind.Damaged, ct)
            : null;
        var lines = new List<StockLineRequest>();
        foreach (var l in doc.Lines.OrderBy(x => x.LineNo))
        {
            var key = l.Id.ToString();
            var line = new StockLineRequest
            {
                Key = key, ItemId = l.ItemId, WarehouseId = doc.WarehouseId, LocationId = l.LocationId, Quantity = l.Quantity, UnitId = l.UnitId,
                BatchNumber = l.BatchNumber, ProductionDate = l.ProductionDate, ExpiryDate = l.ExpiryDate, SerialNumbers = l.Serials,
                Kind = InventoryDocumentRules.Kind(doc.TypeKey), Description = l.Description ?? doc.Description,
                Direction = InventoryDocumentRules.Direction(doc.TypeKey, doc.ScrapMode),
            };
            switch (doc.TypeKey)
            {
                case InventoryDocumentTypes.Opening:
                    var decimals = await rates.DecimalsAsync(doc.CurrencyCode, ct);
                    lines.Add(line with { TotalCost = Math.Round(l.UnitCost * l.Quantity, decimals, MidpointRounding.AwayFromZero), CounterPurpose = PostingPurposes.OpeningBalances });
                    break;
                case InventoryDocumentTypes.Scrap when damaged is not null:
                    if (l.LocationId == damaged.Id)
                    {
                        throw ApiException.BadRequest(InventoryErrorCodes.SameLocation, details: new { line = l.LineNo });
                    }

                    lines.Add(line with { Kind = StockMovementKind.Transfer, AllowExpiredBatch = true });
                    lines.Add(line with { Key = key + ":in", Kind = StockMovementKind.Transfer, Direction = StockDirection.In, LocationId = damaged.Id, CostFromLineKey = key });
                    break;
                case InventoryDocumentTypes.Scrap:
                    lines.Add(line with { CounterPurpose = PostingPurposes.Scrap, AllowExpiredBatch = true });
                    break;
                default:
                    var account = l.ExpenseAccountId ?? doc.ExpenseAccountId;
                    lines.Add(line with
                    {
                        CounterAccountId = account, CounterPurpose = account is null ? PostingPurposes.InternalConsumption : null,
                        CostCenterId = l.CostCenterId ?? doc.CostCenterId, ProjectId = doc.ProjectId,
                    });
                    break;
            }
        }

        var prepared = await stock.PrepareAsync(new StockPostingRequest
        {
            CompanyId = doc.CompanyId, BranchId = doc.BranchId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
            Description = doc.Description ?? doc.Number, Lines = lines,
        }, ct);

        // Everything the document keeps is set before the ledger's first save: once saved as posted it never changes (PostedDocumentGuard).
        // The cost of each line stays in the ledger (its entries by line key), so posting 100 lines does not rewrite 100 lines.
        doc.TotalCost = prepared.Lines.Where(p => !(p.Key ?? "").EndsWith(":in", StringComparison.Ordinal)).Sum(p => p.CostAmount);
        if (prepared.JournalLines.Count > 0)
        {
            await poster.PostAsync(new JournalRequest
            {
                CompanyId = doc.CompanyId, Date = doc.DocumentDate, SourceType = doc.TypeKey, SourceId = doc.Id, SourceNumber = doc.Number,
                Description = doc.Description ?? Title(doc), Reference = doc.Reference, CurrencyCode = doc.CurrencyCode, ExchangeRate = 1m, Origin = JournalOrigin.System,
                Kind = doc.TypeKey == InventoryDocumentTypes.Opening ? JournalEntryKind.Opening : JournalEntryKind.Standard, Lines = prepared.JournalLines,
            }, ct);
        }

        await stock.RecordAsync(prepared, ct);
    }

    /// <summary>The cancellation: the mirror entry, then the stock back at the original cost (the ledger checks the mirror).</summary>
    private async Task ReverseAsync(InventoryDocument reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Documents.AsNoTracking().FirstAsync(d => d.Id == originalId, ct);
        reversal.TotalCost = original.TotalCost;
        if ((await ledger.EntriesForSourceAsync(original.TypeKey, original.Id, ct)).Count > 0)
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
                ReversalSourceNumber = reversal.Number, Description = $"إلغاء {original.Number} | Reversal of {original.Number}",
            }, ct);
        }

        await stock.ReverseAsync(new StockReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
    }

    public static string Title(InventoryDocument doc) => doc.TypeKey switch
    {
        InventoryDocumentTypes.Opening => $"رصيد أول المدة | Opening stock {doc.Number}",
        InventoryDocumentTypes.Scrap => $"إهلاك وتالف | Scrap {doc.Number}",
        _ => $"صرف داخلي | Internal issue {doc.Number}",
    };
}

/// <summary>The P3 store of the three document types (one class each).</summary>
internal abstract class InventoryDocumentStore(InventoryDbContext db, InventoryAccess access, InventoryDocumentPosting posting) : IDocumentStore
{
    public abstract string TypeKey { get; }

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var doc = await db.FindForUpdateAsync<InventoryDocument>(id, ct);
        if (doc is null || doc.TypeKey != TypeKey || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(doc.WarehouseId, ct))
        {
            return null;
        }

        await db.Entry(doc).Collection(d => d.Lines).LoadAsync(ct);
        return doc;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Documents.AsNoTracking().Where(d => ids.Contains(d.Id) && d.TypeKey == TypeKey)
            .Select(d => new DocumentSummary(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.BranchId, d.TotalQuantity))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var doc = (InventoryDocument)document;
        return new Dictionary<string, decimal> { ["amount"] = doc.TotalCost, ["quantity"] = doc.TotalQuantity, ["lines"] = doc.Lines.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((InventoryDocument)document, ct);

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (InventoryDocument)original;
        var reversal = new InventoryDocument
        {
            TypeKey = source.TypeKey, WarehouseId = source.WarehouseId, ScrapMode = source.ScrapMode, IssueKind = source.IssueKind, CostCenterId = source.CostCenterId,
            ExpenseAccountId = source.ExpenseAccountId, ProjectId = source.ProjectId, RecipientName = source.RecipientName, Reason = source.Reason,
            TotalQuantity = source.TotalQuantity, Description = $"إلغاء {source.Number} | Reversal of {source.Number}",
        };
        foreach (var l in source.Lines.OrderBy(l => l.LineNo))
        {
            reversal.Lines.Add(new InventoryDocumentLine
            {
                DocumentId = reversal.Id, LineNo = l.LineNo, ItemId = l.ItemId, LocationId = l.LocationId, UnitId = l.UnitId, Quantity = l.Quantity, BaseQuantity = l.BaseQuantity,
                BatchNumber = l.BatchNumber, ProductionDate = l.ProductionDate, ExpiryDate = l.ExpiryDate, SerialNumbers = l.SerialNumbers, UnitCost = l.UnitCost,
                CostCenterId = l.CostCenterId, ExpenseAccountId = l.ExpenseAccountId, Description = l.Description,
            });
        }

        db.Documents.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Documents.Remove((InventoryDocument)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class OpeningStore(InventoryDbContext db, InventoryAccess access, InventoryDocumentPosting posting) : InventoryDocumentStore(db, access, posting)
{
    public override string TypeKey => InventoryDocumentTypes.Opening;
}

internal sealed class ScrapStore(InventoryDbContext db, InventoryAccess access, InventoryDocumentPosting posting) : InventoryDocumentStore(db, access, posting)
{
    public override string TypeKey => InventoryDocumentTypes.Scrap;
}

internal sealed class InternalIssueStore(InventoryDbContext db, InventoryAccess access, InventoryDocumentPosting posting) : InventoryDocumentStore(db, access, posting)
{
    public override string TypeKey => InventoryDocumentTypes.InternalIssue;
}

/// <summary>The cost of each line of a posted document, from the ledger (its entries by line key; a reversal's by its original's lines).</summary>
internal static class DocumentCosts
{
    public static async Task<IReadOnlyDictionary<Guid, decimal>> ByLineAsync(InventoryDbContext db, InventoryDocument doc, CancellationToken ct)
    {
        if (doc.Status is not (DocumentStatus.Posted or DocumentStatus.Cancelled))
        {
            return new Dictionary<Guid, decimal>();
        }

        var entries = await db.StockEntries.AsNoTracking().Where(e => e.SourceType == doc.TypeKey && e.SourceId == doc.Id)
            .Select(e => new { e.Id, e.SourceLineKey }).ToListAsync(ct);
        var ids = entries.Select(e => e.Id).ToList();
        var values = await db.ValueEntries.AsNoTracking().Where(v => ids.Contains(v.StockEntryId)).GroupBy(v => v.StockEntryId)
            .Select(g => new { g.Key, Total = g.Sum(v => v.CostAmount) }).ToDictionaryAsync(x => x.Key, x => x.Total, ct);
        var byKey = entries.Where(e => e.SourceLineKey is not null && !e.SourceLineKey.EndsWith(":in", StringComparison.Ordinal))
            .GroupBy(e => e.SourceLineKey!).ToDictionary(g => g.Key, g => Math.Abs(g.Sum(e => values.GetValueOrDefault(e.Id))));
        var keyOf = doc.Lines.ToDictionary(l => l.Id, l => l.Id.ToString());
        if (doc.ReversalOfId is { } originalId)
        {
            var original = await db.DocumentLines.AsNoTracking().Where(l => l.DocumentId == originalId).ToDictionaryAsync(l => l.LineNo, l => l.Id.ToString(), ct);
            keyOf = doc.Lines.ToDictionary(l => l.Id, l => original.GetValueOrDefault(l.LineNo) ?? l.Id.ToString());
        }

        return doc.Lines.ToDictionary(l => l.Id, l => byKey.GetValueOrDefault(keyOf[l.Id]));
    }
}
