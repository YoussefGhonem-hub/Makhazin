using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.SharedKernel;

namespace Makhazin.Modules.Platform.Domain;

/// <summary>A customer account (SPEC §3: Tenant -> Companies -> Branches). Its data lives in its own database (ADR 0001).</summary>
public sealed class Tenant : Entity, IHasTimestamps
{
    public string Slug { get; set; } = "";
    public string Name { get; set; } = "";
    public TenantStatus Status { get; set; } = TenantStatus.Provisioning;
    public string DatabaseName { get; set; } = "";

    /// <summary>Set when a large tenant moves to its own server.</summary>
    [AuditMask]
    public string? ConnectionStringOverride { get; set; }

    /// <summary>EG or SA.</summary>
    public string Country { get; set; } = "EG";

    /// <summary>
    /// The region the tenant is pinned to (ADR 0002): set at sign-up from the company's country (<c>Hosting:CountryRegions</c>), filled from the
    /// country for tenants created before regions, and changed only by the move runbook. A stamp serves only its own region's tenants.
    /// </summary>
    public string Region { get; set; } = "";
    public DateTimeOffset? ActivatedAt { get; set; }
    public DateTimeOffset? SuspendedAt { get; set; }
    public string? SuspensionReason { get; set; }
    public string? ProvisioningError { get; set; }

    /// <summary>Kept so a failed provisioning can be retried with the same starting data.</summary>
    public string? SeedData { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>A price plan: which business modules it includes and its limits.</summary>
public sealed class Plan : Entity, IHasTimestamps
{
    public string Key { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public string? DescriptionAr { get; set; }
    public string? DescriptionEn { get; set; }
    public int MaxUsers { get; set; } = 5;
    public int MaxAttachmentMb { get; set; } = 10;
    public long StorageQuotaMb { get; set; } = 1024;
    public int TrialDays { get; set; } = 14;

    /// <summary>Offered at sign-up and on the pricing page.</summary>
    public bool IsPublic { get; set; } = true;
    public bool IsActive { get; set; } = true;
    public int SortOrder { get; set; }
    public List<PlanModule> Modules { get; set; } = [];

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

public sealed class PlanModule
{
    public Guid PlanId { get; set; }
    public string ModuleKey { get; set; } = "";
}

public enum SubscriptionStatus
{
    Trial,
    Active,
    PastDue,
    Suspended,
    Cancelled,
}

/// <summary>A tenant's current plan. Fees are collected manually (activation by a platform admin) until P49.</summary>
public sealed class Subscription : Entity, IHasTimestamps
{
    public Guid TenantId { get; set; }
    public Guid PlanId { get; set; }
    public Plan? Plan { get; set; }
    public SubscriptionStatus Status { get; set; } = SubscriptionStatus.Trial;
    public DateTimeOffset? TrialEndsAt { get; set; }
    public DateTimeOffset? CurrentPeriodEnd { get; set; }

    /// <summary>Replaces the plan's user limit for this tenant.</summary>
    public int? UserLimitOverride { get; set; }

    /// <summary>Business modules bought on top of the plan.</summary>
    public List<string> AddOnModules { get; set; } = [];
    public string? Notes { get; set; }

    public DateTimeOffset CreatedAt { get; set; }
    public Guid? CreatedBy { get; set; }
    public DateTimeOffset? UpdatedAt { get; set; }
    public Guid? UpdatedBy { get; set; }
}

/// <summary>The owner's consent for Makhazin support to enter the tenant, for a limited time (P1).</summary>
public sealed class SupportAccessGrant : Entity
{
    public Guid TenantId { get; set; }
    public Guid GrantedByUserId { get; set; }
    public DateTimeOffset GrantedAt { get; set; }
    public DateTimeOffset ExpiresAt { get; set; }
    public DateTimeOffset? RevokedAt { get; set; }
    public string? Reason { get; set; }

    /// <summary>The owner also allowed support to change data; without it support sessions are read-only (P1).</summary>
    public bool AllowChanges { get; set; }

    public bool IsActiveAt(DateTimeOffset now) => RevokedAt is null && ExpiresAt > now;
}
