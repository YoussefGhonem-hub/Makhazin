using System.Diagnostics;
using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Authorization.Policy;
using Microsoft.AspNetCore.Diagnostics;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.BuildingBlocks.Web;

/// <summary>Writes every error as ProblemDetails with a <c>code</c> field (the Doctory convention).</summary>
public static class Problems
{
    public static async Task WriteAsync(HttpContext http, int status, string code, string? title = null,
        IReadOnlyDictionary<string, string[]>? errors = null, object? details = null)
    {
        var problem = new ProblemDetails
        {
            Status = status,
            Title = title ?? code,
            Type = $"https://makhazin.app/errors/{code.ToLowerInvariant().Replace('_', '-')}",
        };
        problem.Extensions["code"] = code;
        problem.Extensions["traceId"] = Activity.Current?.Id ?? http.TraceIdentifier;
        if (errors is not null)
        {
            problem.Extensions["errors"] = errors;
        }

        if (details is not null)
        {
            problem.Extensions["details"] = details;
        }

        http.Response.StatusCode = status;
        await http.Response.WriteAsJsonAsync(problem, (System.Text.Json.JsonSerializerOptions?)null, "application/problem+json");
    }
}

public sealed class ApiExceptionHandler(ILogger<ApiExceptionHandler> logger) : IExceptionHandler
{
    public async ValueTask<bool> TryHandleAsync(HttpContext http, Exception exception, CancellationToken ct)
    {
        switch (exception)
        {
            case ApiException api:
                await Problems.WriteAsync(http, api.Status, api.Code, api.Message, api.Errors, api.Details);
                return true;
            case DbUpdateConcurrencyException:
                await Problems.WriteAsync(http, 409, ErrorCodes.ConcurrencyConflict, "The record was changed by someone else. Reload and try again.");
                return true;
            case OperationCanceledException when http.RequestAborted.IsCancellationRequested:
                http.Response.StatusCode = 499;
                return true;
            default:
                logger.LogError(exception, "Unhandled error on {Method} {Path}", http.Request.Method, http.Request.Path);
                await Problems.WriteAsync(http, 500, ErrorCodes.Internal, "Something went wrong.");
                return true;
        }
    }
}

/// <summary>
/// Runs the FluentValidation validator of every action argument and answers 400
/// <c>VALIDATION_FAILED</c> with the failing fields (same as Doctory).
/// </summary>
public sealed class FluentValidationFilter(IServiceProvider services) : IAsyncActionFilter
{
    public async Task OnActionExecutionAsync(ActionExecutingContext context, ActionExecutionDelegate next)
    {
        foreach (var argument in context.ActionArguments.Values)
        {
            if (argument is null)
            {
                continue;
            }

            var validatorType = typeof(IValidator<>).MakeGenericType(argument.GetType());
            if (services.GetService(validatorType) is not IValidator validator)
            {
                continue;
            }

            var result = await validator.ValidateAsync(new ValidationContext<object>(argument), context.HttpContext.RequestAborted);
            if (!result.IsValid)
            {
                var errors = result.Errors
                    .GroupBy(e => ToCamelCase(e.PropertyName))
                    .ToDictionary(g => g.Key, g => g.Select(e => CodeOf(e.ErrorCode)).Distinct().ToArray());
                throw ApiException.Validation(errors);
            }
        }

        await next();
    }

    /// <summary>
    /// Field errors are always machine codes the frontend translates: a rule's own code
    /// (<c>WithErrorCode("INVALID_SLUG")</c>), or the code of the built-in FluentValidation rule.
    /// </summary>
    internal static string CodeOf(string? errorCode) => errorCode switch
    {
        { Length: > 0 } own when own.All(c => char.IsUpper(c) || char.IsDigit(c) || c == '_') => own,
        "NotEmptyValidator" or "NotNullValidator" => "REQUIRED",
        "EmailValidator" => "INVALID_EMAIL",
        "MaximumLengthValidator" => "TOO_LONG",
        "MinimumLengthValidator" => "TOO_SHORT",
        "LengthValidator" or "ExactLengthValidator" => "INVALID_LENGTH",
        "InclusiveBetweenValidator" or "ExclusiveBetweenValidator" or "GreaterThanValidator" or "GreaterThanOrEqualValidator"
            or "LessThanValidator" or "LessThanOrEqualValidator" => "OUT_OF_RANGE",
        "RegularExpressionValidator" => "INVALID_FORMAT",
        "EnumValidator" or "StringEnumValidator" => "INVALID_OPTION",
        _ => "INVALID_VALUE",
    };

    private static string ToCamelCase(string name) =>
        string.Join('.', name.Split('.').Select(part => part.Length == 0 ? part : char.ToLowerInvariant(part[0]) + part[1..]));
}

/// <summary>Turns authorization failures into ProblemDetails with the failure's code.</summary>
public sealed class CodedAuthorizationResultHandler : IAuthorizationMiddlewareResultHandler
{
    private readonly AuthorizationMiddlewareResultHandler _default = new();

    public async Task HandleAsync(RequestDelegate next, HttpContext context, AuthorizationPolicy policy, PolicyAuthorizationResult result)
    {
        if (result.Challenged)
        {
            await Problems.WriteAsync(context, 401, ErrorCodes.Unauthorized, "Sign in first.");
            return;
        }

        if (result.Forbidden)
        {
            var failure = result.AuthorizationFailure?.FailureReasons.OfType<CodedFailure>().FirstOrDefault();
            await Problems.WriteAsync(context, 403, failure?.Code ?? ErrorCodes.Forbidden, details: failure?.Details);
            return;
        }

        await _default.HandleAsync(next, context, policy, result);
    }
}

/// <summary>Lets an endpoint run while the tenant is suspended (the owner can still see the subscription).</summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method)]
public sealed class AllowSuspendedTenantAttribute : Attribute;

/// <summary>
/// Puts the request's tenant into <see cref="ITenantContext"/>. Signed-in requests use the token's
/// <c>tid</c> claim; anonymous ones may name the tenant with the <c>X-Tenant</c> header (slug or id).
/// A tenant pinned to another region gets 409 <c>TENANT_IN_OTHER_REGION</c> with that region's URL (ADR 0002);
/// a suspended tenant gets 403 <c>TENANT_SUSPENDED</c>; one still being created gets 503.
/// </summary>
public sealed class TenantResolutionMiddleware(RequestDelegate next)
{
    public async Task InvokeAsync(HttpContext http, TenantContext tenantContext, ICurrentUser user, ITenantStore store)
    {
        TenantInfo? tenant = null;
        if (user.TenantId is { } tenantId)
        {
            tenant = await store.FindByIdAsync(tenantId, http.RequestAborted);
            if (tenant is null)
            {
                await Problems.WriteAsync(http, 401, ErrorCodes.TenantNotFound);
                return;
            }
        }
        else if (http.Request.Headers.TryGetValue("X-Tenant", out var header) && header.ToString() is { Length: > 0 } value)
        {
            tenant = Guid.TryParse(value, out var id)
                ? await store.FindByIdAsync(id, http.RequestAborted)
                : await store.FindBySlugAsync(value, http.RequestAborted);
        }
        else if (SubdomainSlug(http) is { } slug)
        {
            tenant = await store.FindBySlugAsync(slug, http.RequestAborted);
        }

        if (tenant is not null)
        {
            // ADR 0002: a stamp serves only its own region's tenants; the answer names the region and its stamp's URL.
            var configuration = http.RequestServices.GetRequiredService<Microsoft.Extensions.Configuration.IConfiguration>();
            if (!TenantRegions.Serves(configuration, tenant.Region))
            {
                await Problems.WriteAsync(http, 409, ErrorCodes.TenantInOtherRegion, "This account is served from another region.",
                    details: new { region = tenant.Region, url = TenantRegions.UrlOf(configuration, tenant.Region) });
                return;
            }

            var endpoint = http.GetEndpoint();
            if (tenant.Status == TenantStatus.Provisioning)
            {
                await Problems.WriteAsync(http, 503, ErrorCodes.TenantNotReady);
                return;
            }

            if (tenant.Status is TenantStatus.Suspended or TenantStatus.Closed or TenantStatus.Failed
                && endpoint?.Metadata.GetMetadata<AllowSuspendedTenantAttribute>() is null
                && !user.IsPlatformAdmin && !user.IsSupport)
            {
                await Problems.WriteAsync(http, 403, ErrorCodes.TenantSuspended, details: new { status = tenant.Status.ToString() });
                return;
            }

            tenantContext.Set(tenant);
        }

        await next(http);
    }

    /// <summary>"nour" from "nour.makhazin.app" when <c>Tenancy:BaseDomain</c> is "makhazin.app".</summary>
    private static string? SubdomainSlug(HttpContext http)
    {
        var baseDomain = http.RequestServices.GetService<Microsoft.Extensions.Configuration.IConfiguration>()?["Tenancy:BaseDomain"];
        var host = http.Request.Host.Host;
        if (string.IsNullOrWhiteSpace(baseDomain) || !host.EndsWith("." + baseDomain, StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var slug = host[..^(baseDomain.Length + 1)];
        return slug.Contains('.') || slug is "www" or "app" or "api" ? null : slug.ToLowerInvariant();
    }
}

public static class WebRegistration
{
    public static IServiceCollection AddMakhazinWeb(this IServiceCollection services)
    {
        services.AddHttpContextAccessor();
        services.AddScoped<CurrentUser>();
        services.AddScoped<ICurrentUser>(sp => sp.GetRequiredService<CurrentUser>());
        services.AddScoped<IRequestInfo, HttpRequestInfo>();
        services.AddSingleton<PermissionCatalog>();
        services.AddSingleton<IAuthorizationPolicyProvider, PermissionPolicyProvider>();
        services.AddScoped<IAuthorizationHandler, PermissionHandler>();
        services.AddScoped<IAuthorizationHandler, TenantMemberHandler>();
        services.AddScoped<IAuthorizationHandler, PlatformAdminHandler>();
        services.AddScoped<IAuthorizationHandler, PlatformRoleHandler>();
        services.AddSingleton<DefaultGrantResolver>();
        services.AddSingleton<IAuthorizationMiddlewareResultHandler, CodedAuthorizationResultHandler>();
        services.AddExceptionHandler<ApiExceptionHandler>();
        services.AddProblemDetails();
        services.AddScoped<FluentValidationFilter>();
        services.AddAuthorizationBuilder()
            .AddPolicy(TenantMemberAttribute.PolicyName, p => p.RequireAuthenticatedUser().AddRequirements(new TenantMemberRequirement()))
            .AddPolicy(PlatformAdminAttribute.PolicyName, p => p.RequireAuthenticatedUser().AddRequirements(new PlatformAdminRequirement()))
            // Deny by default: endpoints without [AllowAnonymous] need a signed-in user.
            .SetFallbackPolicy(new AuthorizationPolicyBuilder().RequireAuthenticatedUser().Build());
        return services;
    }
}
