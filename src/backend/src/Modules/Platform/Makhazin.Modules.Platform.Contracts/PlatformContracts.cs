namespace Makhazin.Modules.Platform.Contracts;

/// <summary>The limits of a tenant's plan (user count, attachment size, storage).</summary>
public sealed record PlanLimits(string PlanKey, int MaxUsers, int MaxAttachmentMb, long StorageQuotaMb);

public interface IPlanLimits
{
    Task<PlanLimits> GetAsync(Guid tenantId, CancellationToken ct = default);
}

/// <summary>Tells the Platform module that a tenant's subscription changed, so cached feature flags refresh.</summary>
public interface IFeatureCache
{
    void Invalidate(Guid tenantId);
}

public static class PlatformErrorCodes
{
    public const string SlugTaken = "SLUG_TAKEN";
    public const string PlanNotFound = "PLAN_NOT_FOUND";
    public const string ProvisioningFailed = "TENANT_PROVISIONING_FAILED";
    public const string NoSupportAccess = "NO_SUPPORT_ACCESS";
    public const string OwnerOnly = "OWNER_ONLY";
    public const string UnknownModule = "UNKNOWN_MODULE";

    /// <summary>The company's country belongs to another region's stamp (409; <c>details</c> carry the <c>region</c> and that stamp's <c>url</c>, ADR 0002).</summary>
    public const string SignupInOtherRegion = "SIGNUP_IN_OTHER_REGION";
}
