using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Application;

internal static class InventoryText
{
    public static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();

    /// <summary>Today in the company's time zone (UTC for an unknown zone).</summary>
    public static DateOnly Today(TimeProvider time, string? timeZone)
    {
        var now = time.GetUtcNow();
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                now = TimeZoneInfo.ConvertTime(now, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return DateOnly.FromDateTime(now.DateTime);
    }
}

/// <summary>
/// The data scope of inventory (SPEC §4.1 "مخازنه بس"): a user sees the warehouses of their branches, and the documents, stock, batches
/// and movements of those warehouses. Cost fields need <c>sensitive.viewCost</c>.
/// </summary>
public sealed class InventoryAccess(InventoryDbContext db, IDataScopeProvider scopes, IPermissionChecker permissions, ICurrentUser user)
{
    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    public async Task<bool> SeesCostAsync(CancellationToken ct) => user.IsSystem || await permissions.HasAsync(Permissions.Sensitive.ViewCost, ct);

    /// <summary>Purchase prices (a vendor's last price) need <c>sensitive.viewPurchasePrice</c>, like costs need "view cost".</summary>
    public async Task<bool> SeesPurchasePriceAsync(CancellationToken ct) => user.IsSystem || await permissions.HasAsync(Permissions.Sensitive.ViewPurchasePrice, ct);

    /// <summary>The warehouses of <paramref name="query"/> in the user's branches.</summary>
    public async Task<IQueryable<Warehouse>> WarehousesAsync(IQueryable<Warehouse> query, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(w => branches.Contains(w.BranchId));
        }

        return query;
    }

    /// <summary>The ids of the warehouses the user may see, as a subquery.</summary>
    public async Task<IQueryable<Guid>> VisibleIdsAsync(CancellationToken ct) => (await WarehousesAsync(db.Warehouses, ct)).Select(w => w.Id);

    /// <summary>The warehouse, or 404 when it does not exist or is outside the user's branches.</summary>
    public async Task<Warehouse> RequireVisibleAsync(Guid warehouseId, CancellationToken ct, bool tracking = false)
    {
        var query = tracking ? db.Warehouses : db.Warehouses.AsNoTracking();
        return await (await WarehousesAsync(query, ct)).FirstOrDefaultAsync(w => w.Id == warehouseId, ct)
               ?? throw ApiException.NotFound(InventoryErrorCodes.WarehouseNotFound);
    }

    public async Task EnsureBranchAsync(Guid branchId, CancellationToken ct)
    {
        if (!(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Forbidden(Makhazin.Modules.Organization.Contracts.OrganizationErrorCodes.BranchOutOfScope);
        }
    }
}
