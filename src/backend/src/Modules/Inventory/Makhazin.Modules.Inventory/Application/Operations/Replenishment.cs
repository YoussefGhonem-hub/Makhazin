using System.Globalization;
using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Inventory.Application;

public sealed record SaveReorderRuleRequest(
    Guid WarehouseId,
    Guid ItemId,
    decimal MinQuantity,
    decimal? MaxQuantity = null,
    decimal? ReorderPoint = null,
    decimal? OrderMultiple = null,
    Guid? SourceWarehouseId = null,
    Guid? PreferredVendorId = null,
    bool IsActive = true,
    string? RowVersion = null);

public sealed record ReplenishmentRunResult(int Rules, int Below, int Suggestions, int Alerted);

public sealed record ConvertSuggestionsRequest(IReadOnlyList<Guid> SuggestionIds, DateOnly? DocumentDate = null);

/// <param name="Recorded">Purchase suggestions with no purchasing module to take them (P11 implements <see cref="IReplenishmentTarget"/>): they stay open.</param>
public sealed record ConvertSuggestionsResult(IReadOnlyList<ReplenishmentTargetDocument> Documents, IReadOnlyList<Guid> Recorded);

/// <summary>
/// Replenishment (P10, SPEC §5.6): a minimum and maximum per item and warehouse; a run (on demand, and daily over every tenant) compares what is
/// available (on hand − reserved + expected) with the reorder point and keeps one open suggestion per rule; suggestions become transfer
/// requests (from the rule's source warehouse) or purchase requests (P11, <see cref="IReplenishmentTarget"/>). The below-reorder alert goes
/// once per drop, again only after the item has recovered (SPEC §4.5).
/// </summary>
public sealed class ReplenishmentService(
    InventoryDbContext db,
    InventoryAccess access,
    TransferService transfers,
    IDocumentNumbering numbering,
    IServiceProvider services,
    IFeatureChecker features,
    ITenantUserDirectory users,
    INotificationSender notifications,
    TenantDatabase database,
    TimeProvider time)
{
    public const string Alert = "inv.belowReorder";

    public async Task<ReorderRule> SaveRuleAsync(ReorderRule? rule, SaveReorderRuleRequest r, CancellationToken ct)
    {
        var warehouse = await access.RequireVisibleAsync(r.WarehouseId, ct);
        var item = await db.Items.AsNoTracking().FirstOrDefaultAsync(i => i.Id == r.ItemId, ct) ?? throw ApiException.Validation("itemId", InventoryErrorCodes.ItemNotFound);
        if (!item.IsStockable)
        {
            throw ApiException.Validation("itemId", InventoryErrorCodes.ItemNotStockable);
        }

        if (r.MinQuantity < 0 || r.MaxQuantity is { } max && max < r.MinQuantity || r.ReorderPoint is < 0 || r.ReorderPoint is { } point && r.MaxQuantity is { } top && point > top
            || r.OrderMultiple is <= 0)
        {
            throw ApiException.BadRequest(InventoryErrorCodes.InvalidReorderRule, details: new { r.MinQuantity, r.MaxQuantity, r.ReorderPoint, r.OrderMultiple });
        }

        if (r.SourceWarehouseId is { } sourceId)
        {
            var source = await db.Warehouses.AsNoTracking().FirstOrDefaultAsync(w => w.Id == sourceId, ct) ?? throw ApiException.Validation("sourceWarehouseId", InventoryErrorCodes.WarehouseNotFound);
            TransferService.CheckPair(source, warehouse);
        }

        if (await db.ReorderRules.AnyAsync(x => x.WarehouseId == warehouse.Id && x.ItemId == item.Id && (rule == null || x.Id != rule.Id), ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { field = "itemId" });
        }

        if (rule is null)
        {
            rule = new ReorderRule();
            db.ReorderRules.Add(rule);
        }
        else if (!string.IsNullOrEmpty(r.RowVersion))
        {
            db.Entry(rule).Property(x => x.RowVersion).OriginalValue = Convert.FromBase64String(r.RowVersion);
        }

        rule.CompanyId = warehouse.CompanyId;
        rule.WarehouseId = warehouse.Id;
        rule.ItemId = item.Id;
        rule.MinQuantity = r.MinQuantity;
        rule.MaxQuantity = r.MaxQuantity;
        rule.ReorderPoint = r.ReorderPoint;
        rule.OrderMultiple = r.OrderMultiple;
        rule.SourceWarehouseId = r.SourceWarehouseId;
        rule.PreferredVendorId = r.PreferredVendorId;
        rule.IsActive = r.IsActive;
        await db.SaveChangesAsync(ct);
        return rule;
    }

    /// <summary>Runs the rules of the user's warehouses (a company, or one warehouse); with <paramref name="notify"/> the below-reorder alerts are sent.</summary>
    public Task<ReplenishmentRunResult> RunAsync(Guid? companyId, Guid? warehouseId, bool notify, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var visible = await access.VisibleIdsAsync(ct);
        var rules = await db.ReorderRules.Where(r => r.IsActive && visible.Contains(r.WarehouseId) && (companyId == null || r.CompanyId == companyId)
                                                     && (warehouseId == null || r.WarehouseId == warehouseId)).ToListAsync(ct);
        if (rules.Count == 0)
        {
            return new ReplenishmentRunResult(0, 0, 0, 0);
        }

        var warehouseIds = rules.Select(r => r.WarehouseId).Distinct().ToList();
        var itemIds = rules.Select(r => r.ItemId).Distinct().ToList();
        var onHand = await (from b in db.Balances.AsNoTracking()
                            join l in db.Locations.AsNoTracking() on b.LocationId equals l.Id
                            where warehouseIds.Contains(b.WarehouseId) && itemIds.Contains(b.ItemId) && (l.Kind == LocationKind.Default || l.Kind == LocationKind.Bin)
                            group b by new { b.ItemId, b.WarehouseId } into g
                            select new { g.Key.ItemId, g.Key.WarehouseId, Quantity = g.Sum(b => b.Quantity) }).ToDictionaryAsync(x => (x.ItemId, x.WarehouseId), x => x.Quantity, ct);
        var open = await db.Commitments.AsNoTracking().Where(c => c.Status == CommitmentStatus.Open && warehouseIds.Contains(c.WarehouseId) && itemIds.Contains(c.ItemId))
            .GroupBy(c => new { c.ItemId, c.WarehouseId, c.Kind }).Select(g => new { g.Key.ItemId, g.Key.WarehouseId, g.Key.Kind, Quantity = g.Sum(c => c.Quantity) })
            .ToDictionaryAsync(x => (x.ItemId, x.WarehouseId, x.Kind), x => x.Quantity, ct);
        var decimals = await (from i in db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete])
                              join u in db.Units.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on i.BaseUnitId equals u.Id
                              where itemIds.Contains(i.Id)
                              select new { i.Id, u.Decimals }).ToDictionaryAsync(x => x.Id, x => x.Decimals, ct);
        var ruleIds = rules.Select(r => r.Id).ToList();
        var suggestions = await db.Suggestions.Where(s => ruleIds.Contains(s.RuleId) && s.Status == SuggestionStatus.Open).ToListAsync(ct);
        var now = time.GetUtcNow();
        var below = 0;
        var alerts = new List<ReorderRule>();
        foreach (var rule in rules)
        {
            var key = (rule.ItemId, rule.WarehouseId);
            var reserved = open.GetValueOrDefault((rule.ItemId, rule.WarehouseId, CommitmentKind.Reservation));
            var incoming = open.GetValueOrDefault((rule.ItemId, rule.WarehouseId, CommitmentKind.Incoming));
            var result = ReplenishmentMath.Suggest(onHand.GetValueOrDefault(key), reserved, incoming, rule.MinQuantity, rule.MaxQuantity, rule.ReorderPoint, rule.OrderMultiple,
                decimals.GetValueOrDefault(rule.ItemId));
            var suggestion = suggestions.FirstOrDefault(s => s.RuleId == rule.Id);
            if (result.IsBelow)
            {
                below++;
                if (suggestion is null)
                {
                    suggestion = new ReplenishmentSuggestion { RuleId = rule.Id, Status = SuggestionStatus.Open };
                    db.Suggestions.Add(suggestion);
                    suggestions.Add(suggestion);
                }

                suggestion.CompanyId = rule.CompanyId;
                suggestion.WarehouseId = rule.WarehouseId;
                suggestion.ItemId = rule.ItemId;
                suggestion.Method = rule.SourceWarehouseId is null ? ReplenishmentMethod.Purchase : ReplenishmentMethod.Transfer;
                suggestion.SourceWarehouseId = rule.SourceWarehouseId;
                suggestion.OnHand = onHand.GetValueOrDefault(key);
                suggestion.Reserved = reserved;
                suggestion.Incoming = incoming;
                suggestion.Available = result.Available;
                suggestion.ReorderPoint = result.ReorderPoint;
                suggestion.Target = result.Target;
                suggestion.SuggestedQuantity = result.Quantity;
                suggestion.CalculatedAt = now;
                if (!rule.IsBelow)
                {
                    rule.IsBelow = true;
                    rule.AlertedAt = now;
                    alerts.Add(rule);
                }
            }
            else
            {
                if (suggestion is not null)
                {
                    suggestion.Status = SuggestionStatus.Dismissed;
                    suggestion.CalculatedAt = now;
                }

                rule.IsBelow = false;
            }
        }

        await db.SaveChangesAsync(ct);
        if (notify && alerts.Count > 0 && await features.IsEnabledAsync(ModuleKeys.Inventory, ct))
        {
            await NotifyAsync(alerts, ct);
        }

        return new ReplenishmentRunResult(rules.Count, below, suggestions.Count(s => s.Status == SuggestionStatus.Open), alerts.Count);
    }, ct: ct);

    private async Task NotifyAsync(IReadOnlyList<ReorderRule> alerts, CancellationToken ct)
    {
        var recipients = (await users.UsersWithPermissionAsync(Permissions.Key(InventoryModule.Replenishment, PermissionAction.View), ct))
            .Union(await users.UsersWithPermissionAsync(Permissions.Key(InventoryModule.Stock, PermissionAction.View), ct)).Distinct().ToList();
        var warehouseIds = alerts.Select(a => a.WarehouseId).Distinct().ToList();
        var warehouses = await db.Warehouses.AsNoTracking().Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, ct);
        var itemIds = alerts.Select(a => a.ItemId).Distinct().ToList();
        var items = await db.Items.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, ct);
        foreach (var group in alerts.GroupBy(a => a.WarehouseId))
        {
            var warehouse = warehouses[group.Key];
            var to = new List<Guid>();
            foreach (var userId in recipients)
            {
                if (await users.CanAccessBranchAsync(userId, warehouse.BranchId, ct))
                {
                    to.Add(userId);
                }
            }

            var list = group.ToList();
            await notifications.SendAsync(new NotificationRequest(to, Alert, new Dictionary<string, string>
            {
                ["warehouse"] = warehouse.Code,
                ["count"] = list.Count.ToString(CultureInfo.InvariantCulture),
                ["items"] = string.Join(", ", list.Take(10).Select(r => items.TryGetValue(r.ItemId, out var i) ? i.Code : r.ItemId.ToString())),
            }, $"/inventory/replenishment?warehouseId={warehouse.Id}", "inv.reorderRule", list.Count == 1 ? list[0].Id.ToString() : null), ct);
        }
    }

    /// <summary>Open suggestions become transfer request drafts (per source and destination warehouse) or purchase requests (P11).</summary>
    public Task<ConvertSuggestionsResult> ConvertAsync(ConvertSuggestionsRequest r, CancellationToken ct) => database.InTransactionAsync(async () =>
    {
        var visible = await access.VisibleIdsAsync(ct);
        var ids = (r.SuggestionIds ?? []).Distinct().ToList();
        var list = await db.Suggestions.Where(s => ids.Contains(s.Id) && visible.Contains(s.WarehouseId)).ToListAsync(ct);
        if (list.Count != ids.Count || list.Any(s => s.Status != SuggestionStatus.Open))
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { action = "convert" });
        }

        var documents = new List<ReplenishmentTargetDocument>();
        var date = r.DocumentDate ?? DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        foreach (var group in list.Where(s => s.Method == ReplenishmentMethod.Transfer).GroupBy(s => (Source: s.SourceWarehouseId!.Value, s.WarehouseId)))
        {
            var request = new TransferRequest { TypeKey = InventoryDocumentTypes.TransferRequest, Origin = TransferRequestOrigin.Replenishment };
            await transfers.ApplyRequestAsync(request, new SaveTransferRequestBody(date, group.Key.Source, group.Key.WarehouseId,
                group.Select(s => new SaveTransferRequestLine(s.ItemId, s.SuggestedQuantity)).ToList(), Reason: "إعادة الطلب | Replenishment"), ct);
            var byItem = group.ToList();
            for (var i = 0; i < request.Lines.Count; i++)
            {
                request.Lines[i].SuggestionId = byItem[i].Id;
            }

            request.DraftReference = await numbering.NextDraftReferenceAsync(request.TypeKey, ct);
            db.TransferRequests.Add(request);
            foreach (var s in byItem)
            {
                s.Status = SuggestionStatus.Converted;
                s.TargetType = request.TypeKey;
                s.TargetId = request.Id;
                s.TargetNumber = request.DraftReference;
            }

            documents.Add(new ReplenishmentTargetDocument(request.TypeKey, request.Id, request.DraftReference, byItem.Select(s => s.Id).ToList()));
        }

        var recorded = new List<Guid>();
        var purchases = list.Where(s => s.Method == ReplenishmentMethod.Purchase).ToList();
        if (purchases.Count > 0)
        {
            var target = services.GetServices<IReplenishmentTarget>().FirstOrDefault();
            if (target is null)
            {
                recorded.AddRange(purchases.Select(s => s.Id));
            }
            else
            {
                var rules = await db.ReorderRules.AsNoTracking().Where(x => purchases.Select(s => s.RuleId).Contains(x.Id)).ToDictionaryAsync(x => x.Id, ct);
                var warehouseIds = purchases.Select(s => s.WarehouseId).Distinct().ToList();
                var branches = await db.Warehouses.AsNoTracking().Where(w => warehouseIds.Contains(w.Id)).ToDictionaryAsync(w => w.Id, w => w.BranchId, ct);
                var itemIds = purchases.Select(s => s.ItemId).Distinct().ToList();
                var units = await db.Items.AsNoTracking().Where(i => itemIds.Contains(i.Id)).ToDictionaryAsync(i => i.Id, i => i.BaseUnitId, ct);
                var created = await target.CreatePurchaseRequestsAsync(purchases.Select(s => new ReplenishmentDemand(s.Id, s.CompanyId, branches[s.WarehouseId], s.WarehouseId, s.ItemId,
                    units[s.ItemId], s.SuggestedQuantity, rules.GetValueOrDefault(s.RuleId)?.PreferredVendorId, date)).ToList(), ct);
                foreach (var document in created)
                {
                    foreach (var s in purchases.Where(p => document.SuggestionIds.Contains(p.Id)))
                    {
                        s.Status = SuggestionStatus.Converted;
                        s.TargetType = document.DocumentType;
                        s.TargetId = document.DocumentId;
                        s.TargetNumber = InventoryText.Trim(document.Number, 60);
                    }
                }

                documents.AddRange(created);
                recorded.AddRange(purchases.Where(p => p.Status == SuggestionStatus.Open).Select(p => p.Id));
            }
        }

        await db.SaveChangesAsync(ct);
        return new ConvertSuggestionsResult(documents, recorded);
    }, ct: ct);

    public async Task DismissAsync(Guid suggestionId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var s = await db.Suggestions.FirstOrDefaultAsync(x => x.Id == suggestionId && visible.Contains(x.WarehouseId), ct) ?? throw ApiException.NotFound();
        if (s.Status != SuggestionStatus.Open)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = s.Status.ToString() });
        }

        s.Status = SuggestionStatus.Dismissed;
        await db.SaveChangesAsync(ct);
    }
}

/// <summary>The daily replenishment run over every tenant (Hangfire), with the below-reorder alert.</summary>
public sealed class ReplenishmentJob(ITenantStore tenants, ITenantScopeFactory scopes, ILogger<ReplenishmentJob> logger)
{
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "The replenishment run failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    public async Task<ReplenishmentRunResult> RunForTenantAsync(Guid tenantId, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        if (!await scope.ServiceProvider.GetRequiredService<IFeatureChecker>().IsEnabledAsync(ModuleKeys.Inventory, ct))
        {
            return new ReplenishmentRunResult(0, 0, 0, 0);
        }

        return await scope.ServiceProvider.GetRequiredService<ReplenishmentService>().RunAsync(null, null, notify: true, ct);
    }
}
