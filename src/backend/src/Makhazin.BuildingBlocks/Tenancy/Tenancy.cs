using Makhazin.SharedKernel;

namespace Makhazin.BuildingBlocks.Tenancy;

public enum TenantStatus
{
    Provisioning,
    Active,
    Suspended,
    Failed,
    Closed,
}

/// <summary>What a request needs to know about its tenant. Read from the catalog and cached.</summary>
/// <param name="Region">The region the tenant is pinned to (ADR 0002, <see cref="TenantRegions"/>); a stamp serves only its own region's tenants.</param>
public sealed record TenantInfo(
    Guid Id,
    string Slug,
    string Name,
    TenantStatus Status,
    string ConnectionString,
    string Country,
    string Region = "");

/// <summary>The tenant of the current scope (request or background job).</summary>
public interface ITenantContext
{
    bool HasTenant { get; }

    /// <summary>The current tenant; throws <c>TENANT_REQUIRED</c> when the scope has none.</summary>
    TenantInfo Tenant { get; }

    Guid TenantId => Tenant.Id;
}

public sealed class TenantContext : ITenantContext
{
    private TenantInfo? _tenant;

    public bool HasTenant => _tenant is not null;

    public TenantInfo Tenant => _tenant ?? throw ApiException.BadRequest(ErrorCodes.TenantRequired, "This request needs a tenant.");

    public void Set(TenantInfo tenant)
    {
        if (_tenant is not null && _tenant.Id != tenant.Id)
        {
            throw new InvalidOperationException("The tenant of a scope cannot change.");
        }

        _tenant = tenant;
    }
}

/// <summary>Looks tenants up in the catalog (implemented and cached by the Platform module).</summary>
public interface ITenantStore
{
    Task<TenantInfo?> FindByIdAsync(Guid id, CancellationToken ct = default);
    Task<TenantInfo?> FindBySlugAsync(string slug, CancellationToken ct = default);
    Task<IReadOnlyList<TenantInfo>> ListActiveAsync(CancellationToken ct = default);
    void Invalidate(Guid id);
}
