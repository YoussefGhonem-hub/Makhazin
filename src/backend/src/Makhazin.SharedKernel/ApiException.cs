namespace Makhazin.SharedKernel;

/// <summary>
/// The one way to fail a request on purpose. The host turns it into a ProblemDetails response with a
/// machine-readable <see cref="Code"/> that the frontend translates (same convention as Doctory).
/// </summary>
public sealed class ApiException : Exception
{
    public ApiException(int status, string code, string? message = null,
        IReadOnlyDictionary<string, string[]>? errors = null, object? details = null)
        : base(message ?? code)
    {
        Status = status;
        Code = code;
        Errors = errors;
        Details = details;
    }

    public int Status { get; }
    public string Code { get; }
    public IReadOnlyDictionary<string, string[]>? Errors { get; }
    public object? Details { get; }

    public static ApiException BadRequest(string code, string? message = null, object? details = null) => new(400, code, message, details: details);
    public static ApiException Unauthorized(string code = ErrorCodes.Unauthorized, string? message = null) => new(401, code, message);
    public static ApiException Forbidden(string code = ErrorCodes.Forbidden, string? message = null) => new(403, code, message);
    public static ApiException NotFound(string code = ErrorCodes.NotFound, string? message = null) => new(404, code, message);
    public static ApiException Conflict(string code, string? message = null, object? details = null) => new(409, code, message, details: details);
    public static ApiException Validation(IReadOnlyDictionary<string, string[]> errors) => new(400, ErrorCodes.ValidationFailed, "Validation failed", errors);
    public static ApiException Validation(string field, string error) => Validation(new Dictionary<string, string[]> { [field] = [error] });
    public static ApiException TooManyRequests(string code = ErrorCodes.RateLimited) => new(429, code);
}

/// <summary>Error codes shared by every module. Modules add their own in their own classes.</summary>
public static class ErrorCodes
{
    public const string ValidationFailed = "VALIDATION_FAILED";
    public const string NotFound = "NOT_FOUND";
    public const string Unauthorized = "UNAUTHORIZED";
    public const string Forbidden = "FORBIDDEN";
    public const string PermissionDenied = "PERMISSION_DENIED";
    public const string ModuleDisabled = "MODULE_DISABLED";
    public const string TenantRequired = "TENANT_REQUIRED";
    public const string TenantNotFound = "TENANT_NOT_FOUND";
    public const string TenantSuspended = "TENANT_SUSPENDED";
    public const string TenantNotReady = "TENANT_NOT_READY";

    /// <summary>The tenant is pinned to another region's stamp (409; <c>details</c> carry its <c>region</c> and that stamp's <c>url</c>, ADR 0002).</summary>
    public const string TenantInOtherRegion = "TENANT_IN_OTHER_REGION";
    public const string ConcurrencyConflict = "CONCURRENCY_CONFLICT";
    public const string RateLimited = "RATE_LIMITED";
    public const string Internal = "INTERNAL_ERROR";
    public const string DuplicateCode = "DUPLICATE_CODE";
    public const string InUse = "IN_USE";
}
