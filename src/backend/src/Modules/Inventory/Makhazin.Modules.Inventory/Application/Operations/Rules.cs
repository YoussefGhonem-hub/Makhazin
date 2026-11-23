using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

/// <summary>
/// The issue rules (P10, SPEC §5.6, ADR 0011 §5): FEFO by default for items with expiry and FIFO for the others, set per item or warehouse;
/// every outflow of P10 allocates with them, P12 and P13 call them through <see cref="IIssueRules"/>. Expired batches are never allocated, and
/// the stock ledger refuses issuing them (scrap and returns to the vendor aside).
/// </summary>
public sealed class IssueRulesService(InventoryDbContext db, IPermissionChecker permissions, ICurrentUser user) : IIssueRules
{
    /// <summary>Choosing a batch the rule would not pick first (SPEC §5.6 "مع إمكانية التجاوز بصلاحية").</summary>
    public const string OverridePermission = "sensitive.overrideIssueRule";

    public async Task<IssuePolicy> PolicyAsync(Guid itemId, Guid warehouseId, CancellationToken ct = default)
    {
        var item = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => i.Id == itemId)
                       .Select(i => new { i.IssuePolicy, i.HasExpiry }).FirstOrDefaultAsync(ct)
                   ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        var warehouse = await db.Warehouses.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(w => w.Id == warehouseId)
            .Select(w => w.IssuePolicy).FirstOrDefaultAsync(ct);
        return item.IssuePolicy ?? warehouse ?? Fefo.DefaultPolicy(item.HasExpiry);
    }

    public async Task<IssuePlan> AllocateAsync(Guid itemId, Guid warehouseId, decimal baseQuantity, DateOnly date, Guid? locationId = null, CancellationToken ct = default)
    {
        var policy = await PolicyAsync(itemId, warehouseId, ct);
        var tracking = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => i.Id == itemId).Select(i => i.Tracking).FirstAsync(ct);
        if (tracking == ItemTracking.Batch)
        {
            var candidates = await CandidatesAsync(itemId, warehouseId, locationId, ct);
            var (allocations, shortQuantity) = Fefo.Allocate(candidates, baseQuantity, date, policy);
            return new IssuePlan(policy, allocations.Select(a => new IssueSlice(a.LocationId!.Value, a.BatchId, a.Number, a.ExpiryDate, a.Quantity)).ToList(), shortQuantity);
        }

        // Untracked (and serial) stock: the default location first, then the bins in code order.
        var rows = await (from b in db.Balances.AsNoTracking()
                          join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                          where b.ItemId == itemId && b.WarehouseId == warehouseId && b.Quantity > 0 && b.BatchId == null
                                && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin) && (locationId == null || b.LocationId == locationId)
                          select new { b.LocationId, b.Quantity, l.Kind, l.Code }).ToListAsync(ct);
        var left = baseQuantity;
        var slices = new List<IssueSlice>();
        foreach (var row in rows.OrderBy(r => r.Kind).ThenBy(r => r.Code, StringComparer.Ordinal))
        {
            if (left <= 0)
            {
                break;
            }

            var take = Math.Min(left, row.Quantity);
            slices.Add(new IssueSlice(row.LocationId, null, null, null, take));
            left -= take;
        }

        return new IssuePlan(policy, slices, Math.Max(left, 0));
    }

    public async Task CheckChoiceAsync(Guid itemId, Guid warehouseId, IReadOnlyList<(string BatchNumber, decimal BaseQuantity)> chosen, DateOnly date, Guid? locationId = null,
        CancellationToken ct = default)
    {
        if (chosen.Count == 0)
        {
            return;
        }

        var numbers = chosen.Select(c => TrackingNumbers.Normalize(c.BatchNumber)!).Distinct().ToList();
        var batches = await db.Batches.AsNoTracking().Where(b => b.ItemId == itemId && numbers.Contains(b.Number)).ToDictionaryAsync(b => b.Number, ct);
        foreach (var number in numbers)
        {
            if (!batches.TryGetValue(number, out var batch))
            {
                throw ApiException.BadRequest(InventoryErrorCodes.BatchNotFound, details: new { batch = number });
            }

            if (Fefo.IsExpired(batch.ExpiryDate, date))
            {
                throw ApiException.Conflict(InventoryErrorCodes.BatchExpired, details: new { batch = number, expiry = batch.ExpiryDate });
            }
        }

        // What the rule would take for the same quantity: a choice inside it follows the rule.
        var policy = await PolicyAsync(itemId, warehouseId, ct);
        var candidates = await CandidatesAsync(itemId, warehouseId, locationId, ct);
        var total = chosen.Sum(c => c.BaseQuantity);
        var (allocations, _) = Fefo.Allocate(candidates, total, date, policy);
        var byRule = allocations.GroupBy(a => a.Number).ToDictionary(g => g.Key, g => g.Sum(a => a.Quantity));
        var follows = chosen.GroupBy(c => TrackingNumbers.Normalize(c.BatchNumber)!).All(g => byRule.GetValueOrDefault(g.Key) >= g.Sum(c => c.BaseQuantity));
        if (!follows && !user.IsSystem && !await permissions.HasAsync(OverridePermission, ct))
        {
            throw ApiException.Conflict(InventoryErrorCodes.IssueRule, $"The {policy} rule issues other batches first.", new
            {
                policy = policy.ToString(), chosen = numbers, rule = allocations.Select(a => new { a.Number, a.ExpiryDate, a.Quantity }).ToList(),
            });
        }
    }

    private async Task<List<FefoCandidate>> CandidatesAsync(Guid itemId, Guid warehouseId, Guid? locationId, CancellationToken ct) =>
        (await (from b in db.Balances.AsNoTracking()
                join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                join batch in db.Batches.AsNoTracking() on b.BatchId equals batch.Id
                where b.ItemId == itemId && b.WarehouseId == warehouseId && b.Quantity > 0 && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                      && (locationId == null || b.LocationId == locationId)
                select new { batch.Id, batch.Number, batch.ExpiryDate, b.Quantity, b.LocationId, batch.CreatedAt }).ToListAsync(ct))
        .Select(r => new FefoCandidate(r.Id, r.Number, r.ExpiryDate, r.Quantity, r.LocationId, DateOnly.FromDateTime(r.CreatedAt.UtcDateTime))).ToList();
}

/// <summary>
/// The reservation and expectation register (P10, SPEC §5.6). A reservation is checked against what is available while the item's cost row
/// is locked (the lock every stock posting of the item takes), so parallel orders never reserve the same last units.
/// </summary>
public sealed class StockCommitmentService(InventoryDbContext db, CostingService costing, TenantDatabase database, ICurrentUser user, TimeProvider time) : IStockCommitments
{
    public Task<CommitmentInfo> ReserveAsync(CommitmentRequest request, CancellationToken ct = default) => SetAsync(CommitmentKind.Reservation, request, ct);

    public Task<CommitmentInfo> ExpectAsync(CommitmentRequest request, CancellationToken ct = default) => SetAsync(CommitmentKind.Incoming, request, ct);

    public async Task<CommitmentInfo?> ConsumeAsync(CommitmentKind kind, string sourceType, Guid sourceId, string sourceLineKey, decimal baseQuantity, CancellationToken ct = default)
    {
        var row = await db.Commitments.FirstOrDefaultAsync(c => c.Kind == kind && c.SourceType == sourceType && c.SourceId == sourceId && c.SourceLineKey == sourceLineKey, ct);
        if (row is null || row.Status == CommitmentStatus.Released)
        {
            return row?.ToInfo();
        }

        // A negative quantity puts back what a reversed delivery or receipt had consumed.
        var take = baseQuantity >= 0 ? Math.Min(baseQuantity, row.Quantity) : Math.Max(baseQuantity, -row.Consumed);
        row.Quantity -= take;
        row.Consumed += take;
        row.Status = row.Quantity > 0 ? CommitmentStatus.Open : CommitmentStatus.Consumed;
        Touch(row);
        await db.SaveChangesAsync(ct);
        return row.ToInfo();
    }

    /// <summary>
    /// Consumes several lines of one kind in one query; the caller saves (a flow step of many lines: no round trip and no save per line).
    /// </summary>
    internal async Task ConsumeManyAsync(CommitmentKind kind, IReadOnlyCollection<(string SourceType, Guid SourceId, string SourceLineKey, decimal BaseQuantity)> lines,
        CancellationToken ct)
    {
        if (lines.Count == 0)
        {
            return;
        }

        var sourceIds = lines.Select(l => l.SourceId).Distinct().ToList();
        var rows = (await db.Commitments.Where(c => c.Kind == kind && sourceIds.Contains(c.SourceId)).ToListAsync(ct))
            .ToDictionary(c => (c.SourceType, c.SourceId, c.SourceLineKey));
        foreach (var line in lines)
        {
            if (!rows.TryGetValue((line.SourceType, line.SourceId, line.SourceLineKey), out var row) || row.Status == CommitmentStatus.Released)
            {
                continue;
            }

            var take = line.BaseQuantity >= 0 ? Math.Min(line.BaseQuantity, row.Quantity) : Math.Max(line.BaseQuantity, -row.Consumed);
            row.Quantity -= take;
            row.Consumed += take;
            row.Status = row.Quantity > 0 ? CommitmentStatus.Open : CommitmentStatus.Consumed;
            Touch(row);
        }
    }

    public async Task<int> ReleaseAsync(string sourceType, Guid sourceId, string? sourceLineKey = null, CancellationToken ct = default)
    {
        var rows = await db.Commitments.Where(c => c.SourceType == sourceType && c.SourceId == sourceId && c.Status == CommitmentStatus.Open
                                                   && (sourceLineKey == null || c.SourceLineKey == sourceLineKey)).ToListAsync(ct);
        foreach (var row in rows)
        {
            row.Quantity = 0;
            row.Status = CommitmentStatus.Released;
            Touch(row);
        }

        await db.SaveChangesAsync(ct);
        return rows.Count;
    }

    public async Task<IReadOnlyList<CommitmentInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.Commitments.AsNoTracking().Where(c => c.SourceType == sourceType && c.SourceId == sourceId).OrderBy(c => c.Kind).ThenBy(c => c.SourceLineKey).ToListAsync(ct))
        .Select(c => c.ToInfo()).ToList();

    public async Task<StockAvailability> AvailabilityAsync(Guid itemId, Guid warehouseId, CancellationToken ct = default)
    {
        var (onHand, reserved, incoming) = await SumsAsync(itemId, warehouseId, null, null, ct);
        return new StockAvailability(itemId, warehouseId, onHand, reserved, incoming);
    }

    /// <summary>The sums of <see cref="SumsAsync"/> (any batch, nothing excluded) for several items: two queries, not two per item.</summary>
    public async Task<IReadOnlyDictionary<Guid, StockAvailability>> AvailabilityManyAsync(IReadOnlyCollection<Guid> itemIds, Guid warehouseId, CancellationToken ct = default)
    {
        var ids = itemIds.Distinct().ToList();
        var onHand = await (from b in db.Balances.AsNoTracking()
                            join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                            where ids.Contains(b.ItemId) && b.WarehouseId == warehouseId && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                            group b by b.ItemId into g
                            select new { g.Key, Quantity = g.Sum(b => b.Quantity) }).ToDictionaryAsync(x => x.Key, x => x.Quantity, ct);
        var open = await db.Commitments.AsNoTracking()
            .Where(c => ids.Contains(c.ItemId) && c.WarehouseId == warehouseId && c.Status == CommitmentStatus.Open)
            .GroupBy(c => new { c.ItemId, c.Kind }).Select(g => new { g.Key.ItemId, g.Key.Kind, Quantity = g.Sum(c => c.Quantity) }).ToListAsync(ct);
        return ids.ToDictionary(id => id, id => new StockAvailability(id, warehouseId, onHand.GetValueOrDefault(id),
            open.Where(o => o.ItemId == id && o.Kind == CommitmentKind.Reservation).Sum(o => o.Quantity),
            open.Where(o => o.ItemId == id && o.Kind == CommitmentKind.Incoming).Sum(o => o.Quantity)));
    }

    /// <summary>On hand in the default and bin locations, open reservations and expected receipts of an item in a warehouse (a batch, or without one row).</summary>
    public async Task<(decimal OnHand, decimal Reserved, decimal Incoming)> SumsAsync(Guid itemId, Guid warehouseId, Guid? batchId, Guid? excluding, CancellationToken ct)
    {
        var onHand = await (from b in db.Balances.AsNoTracking()
                            join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                            where b.ItemId == itemId && b.WarehouseId == warehouseId && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                                  && (batchId == null || b.BatchId == batchId)
                            select (decimal?)b.Quantity).SumAsync(ct) ?? 0;
        var open = await db.Commitments.AsNoTracking()
            .Where(c => c.ItemId == itemId && c.WarehouseId == warehouseId && c.Status == CommitmentStatus.Open && c.Id != excluding
                        && (batchId == null || c.Kind == CommitmentKind.Incoming || c.BatchId == batchId))
            .GroupBy(c => c.Kind).Select(g => new { g.Key, Quantity = g.Sum(c => c.Quantity) }).ToListAsync(ct);
        return (onHand, open.Where(o => o.Key == CommitmentKind.Reservation).Sum(o => o.Quantity), open.Where(o => o.Key == CommitmentKind.Incoming).Sum(o => o.Quantity));
    }

    private Task<CommitmentInfo> SetAsync(CommitmentKind kind, CommitmentRequest r, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty || string.IsNullOrWhiteSpace(r.SourceLineKey))
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Quantity < 0)
        {
            throw ApiException.Validation("quantity", "MUST_BE_POSITIVE");
        }

        var item = await db.Items.AsNoTracking().Include(i => i.Units).FirstOrDefaultAsync(i => i.Id == r.ItemId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.ItemNotFound);
        if (!item.IsStockable)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.ItemNotStockable, details: new { item = item.Code });
        }

        var warehouse = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(w => w.Id == r.WarehouseId, ct) ?? throw ApiException.NotFound(InventoryErrorCodes.WarehouseNotFound);
        var unit = r.UnitId is { } unitId ? item.Units.FirstOrDefault(u => u.UnitId == unitId) : item.Units.FirstOrDefault(u => u.UnitId == item.BaseUnitId);
        if (unit is null)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.UnitNotAllowed, details: new { item = item.Code });
        }

        var baseDecimals = await db.Units.IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(u => u.Id == item.BaseUnitId).Select(u => u.Decimals).FirstOrDefaultAsync(ct);
        var requested = UnitConversion.ToBase(r.Quantity, unit.Factor, baseDecimals);
        Guid? batchId = null;
        if (TrackingNumbers.Normalize(r.BatchNumber) is { } number)
        {
            batchId = await db.Batches.AsNoTracking().Where(b => b.ItemId == item.Id && b.Number == number).Select(b => (Guid?)b.Id).FirstOrDefaultAsync(ct)
                      ?? throw ApiException.BadRequest(InventoryErrorCodes.BatchNotFound, details: new { batch = number });
        }

        if (kind == CommitmentKind.Reservation)
        {
            // The item's cost row is the lock every posting and reservation of the item in the company takes (ADR 0010 §4).
            var settings = await db.Settings.AsNoTracking().FirstOrDefaultAsync(s => s.CompanyId == warehouse.CompanyId, ct) ?? new InventorySettings();
            var groupMethod = item.GroupId is { } g ? await db.Groups.IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(x => x.Id == g).Select(x => x.CostingMethod).FirstOrDefaultAsync(ct) : null;
            await costing.LockAsync(warehouse.CompanyId, [item.Id], _ => groupMethod ?? settings.CostingMethod, ct);
        }

        var row = await db.Commitments.FirstOrDefaultAsync(c => c.Kind == kind && c.SourceType == r.SourceType && c.SourceId == r.SourceId && c.SourceLineKey == r.SourceLineKey, ct);
        var consumed = row?.Consumed ?? 0;
        var open = Math.Max(requested - consumed, 0);
        if (kind == CommitmentKind.Reservation && open > 0)
        {
            var (onHand, reserved, incoming) = await SumsAsync(item.Id, warehouse.Id, batchId, row?.Id, ct);
            var available = onHand - reserved + (r.AgainstIncoming ? incoming : 0);
            if (open > available)
            {
                if (!r.AllowPartial)
                {
                    throw ApiException.Conflict(InventoryErrorCodes.InsufficientAvailable, details: new { item = item.Code, warehouse = warehouse.Code, available = Math.Max(available, 0), requested = open });
                }

                open = Math.Max(available, 0);
            }
        }

        if (row is null)
        {
            row = new StockCommitment
            {
                Kind = kind, CompanyId = warehouse.CompanyId, ItemId = item.Id, WarehouseId = warehouse.Id, SourceType = r.SourceType.Trim(), SourceId = r.SourceId,
                SourceLineKey = r.SourceLineKey.Trim(),
            };
            db.Commitments.Add(row);
        }
        else if (row.ItemId != item.Id || row.WarehouseId != warehouse.Id)
        {
            // The line moved to another item or warehouse: the commitment follows it.
            row.ItemId = item.Id;
            row.WarehouseId = warehouse.Id;
            row.CompanyId = warehouse.CompanyId;
        }

        row.BatchId = batchId;
        row.SourceNumber = InventoryText.Trim(r.SourceNumber, 60);
        row.Requested = requested;
        row.Quantity = open;
        row.Date = r.Date;
        row.Status = open > 0 ? CommitmentStatus.Open : consumed > 0 ? CommitmentStatus.Consumed : CommitmentStatus.Released;
        Touch(row);
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
        {
            throw ApiException.Conflict(InventoryErrorCodes.StalePosting, "The line was committed by another request at the same time.");
        }

        return row.ToInfo();
    }, ct: ct);

    private void Touch(StockCommitment row)
    {
        row.UpdatedAt = time.GetUtcNow();
        row.UpdatedBy = user.UserId;
    }
}

/// <summary>
/// One scan to item, unit, quantity, batch and serial (P10, SPEC §5.9). In order: a GS1 element string or Makhazin QR payload written as
/// such (brackets, group separators or a GS1 symbology identifier); a barcode of an item or unit (factory or in-store); a scale label; a
/// GTIN in another length (UPC-A, GTIN-14) stored as EAN-13; a raw GS1 string that names an item; the item's code; a serial number; a batch
/// number of the item in context.
/// </summary>
internal sealed class ScanResolver(InventoryDbContext db, ItemCatalog catalog) : IScanResolver
{
    public async Task<ScanResult?> ResolveAsync(string code, ScanContext? context = null, CancellationToken ct = default)
    {
        var text = ScanCodes.Normalize(code);
        if (text.Length == 0 || text.Length > 300)
        {
            return null;
        }

        if ((Gs1.LooksLikeElementString(text) || ScanCodes.HasGs1Identifier(code)) && Gs1.TryParse(text, out var explicitGs1) && explicitGs1 is not null)
        {
            return await FromGs1Async(text, explicitGs1, context, ct);
        }

        var compact = text.Replace(" ", "", StringComparison.Ordinal);
        if (await FromBarcodeAsync(compact, compact, ScanMatch.Barcode, ct) is { } barcode)
        {
            return barcode;
        }

        var lookup = await catalog.FindByBarcodeAsync(compact, ct);
        if (lookup?.Scale is { } scale)
        {
            var price = scale.ValueKind == ScaleValueKind.Price ? scale.Value : (decimal?)null;
            return new ScanResult(lookup.Item, lookup.Unit, compact, ScanMatch.ScaleLabel, 1, lookup.BaseQuantity, price, null, null, null, null, scale, null);
        }

        if (Gtin.ToGtin14(compact) is { } gtin14)
        {
            foreach (var form in Gtin.StoredForms(gtin14).Where(f => f != compact))
            {
                if (await FromBarcodeAsync(form, compact, ScanMatch.Barcode, ct) is { } other)
                {
                    return other;
                }
            }
        }

        if (Gs1.TryParse(compact, out var raw) && raw is { } rawGs1 && (rawGs1.Gtin is not null || rawGs1.InternalItemCode is not null)
            && await FromGs1Async(compact, rawGs1, context, ct) is { } fromRaw)
        {
            return fromRaw;
        }

        if (lookup is not null && string.Equals(lookup.Item.Code, compact, StringComparison.OrdinalIgnoreCase))
        {
            return new ScanResult(lookup.Item, lookup.Unit, compact, ScanMatch.ItemCode, 1, lookup.Unit.Factor, null, null, null, null, null, null, null);
        }

        var number = TrackingNumbers.Normalize(compact);
        var serials = await db.Serials.AsNoTracking().Where(s => s.Number == number && (context == null || context.ItemId == null || s.ItemId == context.ItemId))
            .Take(3).ToListAsync(ct);
        if (serials.Count > 1)
        {
            throw ApiException.Conflict(InventoryErrorCodes.ScanAmbiguous, details: new { code = compact, items = serials.Count });
        }

        if (serials.Count == 1 && await catalog.FindAsync(serials[0].ItemId, ct) is { } serialItem)
        {
            var batch = serials[0].BatchId is { } bid ? await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.Id == bid, ct) : null;
            return new ScanResult(serialItem, serialItem.BaseUnit, compact, ScanMatch.SerialNumber, 1, 1, null, batch?.Number, batch?.ExpiryDate, batch?.ProductionDate,
                serials[0].Number, null, null);
        }

        if (context?.ItemId is { } contextItem && await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.ItemId == contextItem && b.Number == number, ct) is { } contextBatch
            && await catalog.FindAsync(contextItem, ct) is { } batchItem)
        {
            return new ScanResult(batchItem, batchItem.BaseUnit, compact, ScanMatch.Gs1, 1, batchItem.BaseUnit.Factor, null, contextBatch.Number, contextBatch.ExpiryDate,
                contextBatch.ProductionDate, null, null, null);
        }

        return null;
    }

    private async Task<ScanResult?> FromBarcodeAsync(string barcode, string scanned, ScanMatch match, CancellationToken ct)
    {
        var normalized = ArabicText.Normalize(barcode);
        var row = await db.Barcodes.AsNoTracking().FirstOrDefaultAsync(b => b.Barcode == barcode || b.Barcode == normalized, ct);
        if (row is null || await catalog.FindAsync(row.ItemId, ct) is not { } item)
        {
            return null;
        }

        var unit = item.Unit(row.UnitId) ?? item.BaseUnit;
        return new ScanResult(item, unit, scanned, match, 1, unit.Factor, null, null, null, null, null, null, null);
    }

    private async Task<ScanResult?> FromGs1Async(string text, Gs1Reading gs1, ScanContext? context, CancellationToken ct)
    {
        ItemInfo? item = null;
        ItemUnitInfo? unit = null;
        if (gs1.Gtin is { } gtin)
        {
            foreach (var form in Gtin.StoredForms(gtin.PadLeft(14, '0')))
            {
                if (await FromBarcodeAsync(form, text, ScanMatch.Gs1, ct) is { } found)
                {
                    item = found.Item;
                    unit = found.Unit;
                    break;
                }
            }
        }
        else if (gs1.InternalItemCode is { } itemCode)
        {
            item = await catalog.FindByCodeAsync(itemCode, ct);
            if (item is not null)
            {
                unit = gs1.InternalUnitCode is { } unitCode ? item.Units.FirstOrDefault(u => string.Equals(u.Code, unitCode, StringComparison.OrdinalIgnoreCase)) : null;
                unit ??= item.BaseUnit;
            }
        }
        else if (context?.ItemId is { } contextItem)
        {
            item = await catalog.FindAsync(contextItem, ct);
            unit = item?.BaseUnit;
        }

        if (item is null || unit is null)
        {
            return null;
        }

        var quantity = gs1.Count ?? 1;
        decimal? baseQuantity = quantity * unit.Factor;
        if (gs1.NetWeightKg is { } kilograms && item.BaseUnit.IsWeight)
        {
            var units = await catalog.UnitsAsync(ct);
            var perKg = units.GetValueOrDefault(item.BaseUnitId)?.PerKilogram ?? 1m;
            baseQuantity = Math.Round(kilograms * perKg, UnitConversion.QuantityDecimals, MidpointRounding.AwayFromZero);
        }

        if (gs1.SerialNumber is not null && item.Tracking == ItemTracking.Serial)
        {
            quantity = 1;
            baseQuantity = 1;
        }

        DateOnly? expiry = gs1.EffectiveExpiry;
        DateOnly? production = gs1.ProductionDate;
        if (gs1.BatchNumber is { } number && await db.Batches.AsNoTracking().FirstOrDefaultAsync(b => b.ItemId == item.Id && b.Number == number, ct) is { } batch)
        {
            expiry ??= batch.ExpiryDate;
            production ??= batch.ProductionDate;
        }

        return new ScanResult(item, unit, text, ScanMatch.Gs1, quantity, baseQuantity, gs1.Price, gs1.BatchNumber, expiry, production, gs1.SerialNumber, null, gs1);
    }
}

/// <summary>
/// In-store barcodes (P10, SPEC §5.9 "السيستم بيولّد الكود تلقائي لو الصنف ملوش باركود من المصنع"): an EAN-13 with the tenant's restricted-circulation
/// prefix, a sequence and the check digit, for items (and units) without one, on creation or in bulk. The prefix never overlaps an active
/// scale-label format.
/// </summary>
public sealed class BarcodeService(InventoryDbContext db)
{
    public async Task<BarcodeSettings> SettingsAsync(CancellationToken ct) =>
        await db.BarcodeSettings.AsNoTracking().FirstOrDefaultAsync(ct) ?? new BarcodeSettings();

    public async Task<BarcodeSettings> SaveSettingsAsync(string prefix, bool autoGenerate, CancellationToken ct)
    {
        prefix = (prefix ?? "").Trim();
        if (!Gtin.IsInStorePrefix(prefix))
        {
            throw ApiException.Validation("inStorePrefix", InventoryErrorCodes.BarcodePrefix);
        }

        var formats = await db.ScaleFormats.AsNoTracking().Where(f => f.IsActive).Select(f => new { f.Code, f.Prefix }).ToListAsync(ct);
        if (formats.FirstOrDefault(f => Gtin.Overlaps(f.Prefix, prefix)) is { } clash)
        {
            throw ApiException.Conflict(InventoryErrorCodes.BarcodePrefixConflict, details: new { prefix, scaleFormat = clash.Code, scalePrefix = clash.Prefix });
        }

        var settings = await db.BarcodeSettings.FirstOrDefaultAsync(ct);
        if (settings is null)
        {
            settings = new BarcodeSettings();
            db.BarcodeSettings.Add(settings);
        }

        settings.InStorePrefix = prefix;
        settings.AutoGenerate = autoGenerate;
        await db.SaveChangesAsync(ct);
        return settings;
    }

    /// <summary>The next free in-store EAN-13 (codes typed by hand are skipped).</summary>
    public async Task<string> NextAsync(BarcodeSettings settings, ISet<string>? taken, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 1000; attempt++)
        {
            var next = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [inv].[InStoreBarcodes] AS [Value]").ToListAsync(ct))[0];
            var code = Gtin.InStoreEan13(settings.InStorePrefix, next);
            if ((taken is null || !taken.Contains(code)) && !await db.Barcodes.AnyAsync(b => b.Barcode == code, ct))
            {
                taken?.Add(code);
                return code;
            }
        }

        throw ApiException.Conflict(InventoryErrorCodes.BarcodeExhausted);
    }

    /// <summary>A new item without a barcode gets one when the setting is on (templates hold no stock and get none).</summary>
    public async Task AssignOnCreateAsync(Item item, CancellationToken ct)
    {
        if (item.IsTemplate || item.Barcodes.Count > 0)
        {
            return;
        }

        var settings = await SettingsAsync(ct);
        if (settings.AutoGenerate)
        {
            item.Barcodes.Add(new ItemBarcode { ItemId = item.Id, Barcode = await NextAsync(settings, null, ct), IsPrimary = true });
        }
    }

    public sealed record Generated(Guid ItemId, string ItemCode, Guid? UnitId, string Barcode);

    /// <summary>Barcodes for the items (all items without one when <paramref name="itemIds"/> is null), and for their other units with <paramref name="includeUnits"/>.</summary>
    public async Task<IReadOnlyList<Generated>> GenerateAsync(IReadOnlyCollection<Guid>? itemIds, bool includeUnits, CancellationToken ct)
    {
        var settings = await SettingsAsync(ct);
        var query = db.Items.Include(i => i.Units).Include(i => i.Barcodes).Where(i => !i.IsTemplate);
        if (itemIds is { Count: > 0 })
        {
            if (itemIds.Count > 5000)
            {
                throw ApiException.Validation("itemIds", "TOO_MANY");
            }

            query = query.Where(i => itemIds.Contains(i.Id));
        }
        else
        {
            query = query.Where(i => !i.Barcodes.Any() || (includeUnits && i.Units.Count > i.Barcodes.Count));
        }

        var items = await query.OrderBy(i => i.Code).Take(5000).ToListAsync(ct);
        var result = new List<Generated>();
        var taken = new HashSet<string>(StringComparer.Ordinal);
        foreach (var item in items)
        {
            var changed = false;
            if (!item.Barcodes.Any(b => b.UnitId is null))
            {
                var code = await NextAsync(settings, taken, ct);
                var row = new ItemBarcode { ItemId = item.Id, Barcode = code, IsPrimary = item.Barcodes.Count == 0 };
                item.Barcodes.Add(row);
                db.Barcodes.Add(row); // a new row with its key set, added explicitly (not taken for an existing one)
                result.Add(new Generated(item.Id, item.Code, null, code));
                changed = true;
            }

            if (includeUnits)
            {
                foreach (var unit in item.Units.Where(u => u.UnitId != item.BaseUnitId && item.Barcodes.All(b => b.UnitId != u.UnitId)))
                {
                    var code = await NextAsync(settings, taken, ct);
                    var row = new ItemBarcode { ItemId = item.Id, Barcode = code, UnitId = unit.UnitId };
                    item.Barcodes.Add(row);
                    db.Barcodes.Add(row);
                    result.Add(new Generated(item.Id, item.Code, unit.UnitId, code));
                    changed = true;
                }
            }

            if (changed)
            {
                // The POS sync follows the item's change time.
                db.Entry(item).State = EntityState.Modified;
            }
        }

        await db.SaveChangesAsync(ct);
        return result;
    }
}
