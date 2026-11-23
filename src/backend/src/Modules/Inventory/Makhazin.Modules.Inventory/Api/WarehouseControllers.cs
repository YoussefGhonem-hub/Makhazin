using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Inventory.Application;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Makhazin.Modules.Inventory.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Inventory.Api;

public sealed class SaveWarehouseRequestValidator : AbstractValidator<SaveWarehouseRequest>
{
    public SaveWarehouseRequestValidator()
    {
        RuleFor(x => x.Code).MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.Address).MaximumLength(500);
        RuleFor(x => x.Notes).MaximumLength(1000);
        RuleFor(x => x.ReceiptSteps).InclusiveBetween(1, 3);
        RuleFor(x => x.DeliverySteps).InclusiveBetween(1, 3);
        RuleFor(x => x.IssuePolicy).IsInEnum().When(x => x.IssuePolicy is not null);
    }
}

public sealed class SaveLocationRequestValidator : AbstractValidator<SaveLocationRequest>
{
    public SaveLocationRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Kind).IsInEnum();
    }
}

public sealed record WarehouseDto(Guid Id, string Code, string NameAr, string NameEn, Guid CompanyId, Guid BranchId, bool UsesBins, bool? AllowNegativeStock, bool IsActive,
    string? Address, string? Notes, int ReceiptSteps, int DeliverySteps, bool TransitTransfers, IssuePolicy? IssuePolicy, IReadOnlyList<LocationInfo> Locations,
    string RowVersion);

/// <summary>Warehouses of the user's branches (data scope) and their locations (SPEC §5.2).</summary>
[ApiController]
[Route("api/inventory")]
public sealed class WarehousesController(InventoryDbContext db, InventoryAccess access, WarehouseService service, TenantDatabase database) : ControllerBase
{
    [HttpGet("warehouses")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.View)]
    public async Task<IReadOnlyList<WarehouseDto>> List([FromQuery] Guid? companyId, [FromQuery] Guid? branchId, [FromQuery] bool includeInactive, CancellationToken ct)
    {
        var query = await access.WarehousesAsync(db.Warehouses.AsNoTracking(), ct);
        if (companyId is { } c)
        {
            query = query.Where(w => w.CompanyId == c);
        }

        if (branchId is { } b)
        {
            query = query.Where(w => w.BranchId == b);
        }

        if (!includeInactive)
        {
            query = query.Where(w => w.IsActive);
        }

        var warehouses = await query.OrderBy(w => w.Code).Take(500).ToListAsync(ct);
        var ids = warehouses.Select(w => w.Id).ToList();
        var locations = (await db.Locations.AsNoTracking().Where(l => ids.Contains(l.WarehouseId)).OrderBy(l => l.Kind).ThenBy(l => l.Code).ToListAsync(ct)).ToLookup(l => l.WarehouseId);
        return warehouses.Select(w => ToDto(w, locations[w.Id])).ToList();
    }

    [HttpGet("warehouses/{id:guid}")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.View)]
    public async Task<WarehouseDto> Get(Guid id, CancellationToken ct) => await DtoAsync(await access.RequireVisibleAsync(id, ct), ct);

    [HttpPost("warehouses")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Create)]
    public async Task<WarehouseDto> Create(SaveWarehouseRequest request, CancellationToken ct)
    {
        await access.EnsureBranchAsync(request.BranchId, ct);
        var warehouse = await database.InTransactionAsync(() => service.CreateAsync(request, ct), ct: ct);
        return await DtoAsync(warehouse, ct);
    }

    [HttpPut("warehouses/{id:guid}")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Edit)]
    public async Task<WarehouseDto> Update(Guid id, SaveWarehouseRequest request, CancellationToken ct)
    {
        await access.EnsureBranchAsync(request.BranchId, ct);
        var warehouse = await access.RequireVisibleAsync(id, ct, tracking: true);
        await database.InTransactionAsync(() => service.UpdateAsync(warehouse, request, ct), ct: ct);
        return await DtoAsync(warehouse, ct);
    }

    /// <summary>Moves a warehouse without movements or documents to the recycle bin.</summary>
    [HttpDelete("warehouses/{id:guid}")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await service.DeleteAsync(await access.RequireVisibleAsync(id, ct, tracking: true), ct);
        return NoContent();
    }

    /// <summary>Adds a bin (aisle / rack / bin) or a sales rep's custody location.</summary>
    [HttpPost("warehouses/{id:guid}/locations")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Edit)]
    public async Task<LocationInfo> AddLocation(Guid id, SaveLocationRequest request, CancellationToken ct) =>
        (await service.AddLocationAsync(await access.RequireVisibleAsync(id, ct), request, ct)).ToInfo();

    [HttpPut("locations/{id:guid}")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Edit)]
    public async Task<LocationInfo> UpdateLocation(Guid id, SaveLocationRequest request, CancellationToken ct) =>
        (await service.UpdateLocationAsync(await LocationAsync(id, ct), request, ct)).ToInfo();

    [HttpDelete("locations/{id:guid}")]
    [HasPermission(InventoryModule.Warehouses, PermissionAction.Edit)]
    public async Task<IActionResult> DeleteLocation(Guid id, CancellationToken ct)
    {
        await service.DeleteLocationAsync(await LocationAsync(id, ct), ct);
        return NoContent();
    }

    private async Task<StockLocation> LocationAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.Locations.FirstOrDefaultAsync(l => l.Id == id && visible.Contains(l.WarehouseId), ct) ?? throw ApiException.NotFound(InventoryErrorCodes.LocationNotFound);
    }

    private async Task<WarehouseDto> DtoAsync(Warehouse w, CancellationToken ct) =>
        ToDto(w, await db.Locations.AsNoTracking().Where(l => l.WarehouseId == w.Id).OrderBy(l => l.Kind).ThenBy(l => l.Code).ToListAsync(ct));

    private static WarehouseDto ToDto(Warehouse w, IEnumerable<StockLocation> locations) => new(w.Id, w.Code, w.NameAr, w.NameEn, w.CompanyId, w.BranchId, w.UsesBins,
        w.AllowNegativeStock, w.IsActive, w.Address, w.Notes, w.ReceiptSteps, w.DeliverySteps, w.TransitTransfers, w.IssuePolicy, locations.Select(l => l.ToInfo()).ToList(),
        Convert.ToBase64String(w.RowVersion));
}
