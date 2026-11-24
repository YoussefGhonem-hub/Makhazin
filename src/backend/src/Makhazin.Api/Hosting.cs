using System.Diagnostics;
using System.Text.RegularExpressions;
using Azure.Core;
using Azure.Monitor.OpenTelemetry.AspNetCore;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Web;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.StaticFiles;
using Microsoft.Extensions.FileProviders;
using OpenTelemetry.Instrumentation.AspNetCore;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;
using StackExchange.Redis;

namespace Makhazin.Api;

/// <summary>
/// The cloud-ready settings of a stamp (ADR 0002). Each is switched on only when configured, so development and the tests run as before:
/// <list type="bullet">
/// <item><c>KeyVault:Uri</c>: secrets from Key Vault through the configuration (secret <c>Jwt--SigningKey</c> is <c>Jwt:SigningKey</c>);</item>
/// <item><c>DataProtection:BlobUri</c> (+ <c>DataProtection:KeyVaultKeyId</c>): the key ring in a blob, wrapped by a Key Vault key, shared by
/// every instance; else <c>DataProtection:KeysPath</c> or <c>App_Data/keys</c> on disk;</item>
/// <item><c>Redis:ConnectionString</c>: the SignalR backplane, for more than one instance;</item>
/// <item><c>APPLICATIONINSIGHTS_CONNECTION_STRING</c> (or <c>AzureMonitor:ConnectionString</c>): traces and metrics to Application Insights,
/// personal data scrubbed; <c>OpenTelemetry:Endpoint</c>: the same to any OTLP collector.</item>
/// </list>
/// Azure is reached with the managed identity (<see cref="AzureCredentials"/>); no key of these services is ever configured.
/// </summary>
internal static class CloudSetup
{
    public static void AddKeyVaultSecrets(this WebApplicationBuilder builder, Lazy<TokenCredential> credential)
    {
        if (builder.Configuration["KeyVault:Uri"] is { Length: > 0 } vault)
        {
            builder.Configuration.AddAzureKeyVault(new Uri(vault), credential.Value);
        }
    }

    public static void AddMakhazinDataProtection(this WebApplicationBuilder builder, Lazy<TokenCredential> credential)
    {
        var configuration = builder.Configuration;
        var protection = builder.Services.AddDataProtection().SetApplicationName("makhazin");
        if (configuration["DataProtection:BlobUri"] is { Length: > 0 } blob)
        {
            protection.PersistKeysToAzureBlobStorage(new Uri(blob), credential.Value);
            if (configuration["DataProtection:KeyVaultKeyId"] is { Length: > 0 } key)
            {
                protection.ProtectKeysWithAzureKeyVault(new Uri(key), credential.Value);
            }

            return;
        }

        var path = configuration["DataProtection:KeysPath"] is { Length: > 0 } p ? p : Path.Combine(builder.Environment.ContentRootPath, "App_Data", "keys");
        protection.PersistKeysToFileSystem(new DirectoryInfo(path));
    }

    public static void AddSignalRBackplane(this IServiceCollection services, IConfiguration configuration)
    {
        if (configuration["Redis:ConnectionString"] is { Length: > 0 } redis)
        {
            services.AddSignalR().AddStackExchangeRedis(redis, o => o.Configuration.ChannelPrefix = RedisChannel.Literal("makhazin"));
        }
    }

    public static void AddMakhazinTelemetry(this IServiceCollection services, IConfiguration configuration)
    {
        var azureMonitor = configuration["APPLICATIONINSIGHTS_CONNECTION_STRING"] is { Length: > 0 } cs ? cs : configuration["AzureMonitor:ConnectionString"];
        var otlp = configuration["OpenTelemetry:Endpoint"];
        if (string.IsNullOrWhiteSpace(azureMonitor) && string.IsNullOrWhiteSpace(otlp))
        {
            return;
        }

        // Personal data stays out of telemetry: no request bodies (never collected), no query strings (tokens, emails, search terms), no health probes.
        services.Configure<AspNetCoreTraceInstrumentationOptions>(o =>
        {
            o.RecordException = false;
            o.Filter = http => !http.Request.Path.StartsWithSegments("/health");
            o.EnrichWithHttpRequest = (activity, _) => Telemetry.Scrub(activity);
        });
        var telemetry = services.AddOpenTelemetry();
        if (!string.IsNullOrWhiteSpace(azureMonitor))
        {
            telemetry.UseAzureMonitor(o => o.ConnectionString = azureMonitor);
        }

        if (!string.IsNullOrWhiteSpace(otlp))
        {
            telemetry
                .WithTracing(t => t.AddAspNetCoreInstrumentation().AddOtlpExporter(e => e.Endpoint = new Uri(otlp)))
                .WithMetrics(m => m.AddAspNetCoreInstrumentation().AddOtlpExporter(e => e.Endpoint = new Uri(otlp)));
        }
    }
}

/// <summary>What a request span may carry (ADR 0002: personal data scrubbed before it leaves the stamp).</summary>
internal static class Telemetry
{
    /// <summary>Tags that can hold a query string (access tokens of SignalR, emails, search terms) or a full URL.</summary>
    public static readonly string[] Dropped = ["url.query", "url.full", "http.url", "http.target"];

    public static void Scrub(Activity activity)
    {
        foreach (var tag in Dropped)
        {
            activity.SetTag(tag, null);
        }
    }
}

/// <summary>
/// The PWA from the same origin as the API (ADR 0002): when the image carries the Angular build in <c>wwwroot</c>, the API serves its files and
/// answers every other non-API path with <c>index.html</c>, so the client keeps calling <c>/api</c> and <c>/hubs</c> without CORS, a second host
/// name or a proxy hop in front of the rate limiter. Hashed bundles are cached for a year; <c>index.html</c>, the service worker and its
/// manifest never are. Without <c>wwwroot/index.html</c> (development, the tests) nothing changes.
/// </summary>
internal static partial class WebClient
{
    private static readonly string[] ServerPaths = ["/api", "/hubs", "/openapi", "/health", "/hangfire", "/scalar"];

    public static bool IsPresent(IWebHostEnvironment environment) =>
        !string.IsNullOrEmpty(environment.WebRootPath) && File.Exists(Path.Combine(environment.WebRootPath, "index.html"));

    public static void UseMakhazinWebClient(this WebApplication app)
    {
        if (!IsPresent(app.Environment))
        {
            return;
        }

        var types = new FileExtensionContentTypeProvider();
        types.Mappings[".webmanifest"] = "application/manifest+json";
        app.UseStaticFiles(new StaticFileOptions
        {
            ContentTypeProvider = types,
            OnPrepareResponse = context => Headers(context.Context.Response, context.File.Name),
        });
    }

    public static void MapMakhazinWebClient(this WebApplication app)
    {
        if (!IsPresent(app.Environment))
        {
            return;
        }

        var index = app.Environment.WebRootFileProvider.GetFileInfo("index.html");
        app.MapFallback(async http =>
        {
            if (ServerPaths.Any(p => http.Request.Path.StartsWithSegments(p, StringComparison.OrdinalIgnoreCase)))
            {
                await Problems.WriteAsync(http, StatusCodes.Status404NotFound, SharedKernel.ErrorCodes.NotFound);
                return;
            }

            http.Response.ContentType = "text/html; charset=utf-8";
            Headers(http.Response, index.Name);
            await http.Response.SendFileAsync(index);
        }).AllowAnonymous();
    }

    /// <summary>A year for content-hashed files (<c>main-ABCD1234.js</c>, <c>media/…</c>), no caching for the rest.</summary>
    internal static string CacheControl(string fileName) => Hashed().IsMatch(fileName) ? "public, max-age=31536000, immutable" : "no-cache";

    private static void Headers(HttpResponse response, string fileName)
    {
        response.Headers.CacheControl = CacheControl(fileName);
        response.Headers.XContentTypeOptions = "nosniff";
        response.Headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
    }

    [GeneratedRegex(@"-[A-Z0-9]{8,}\.[a-z0-9]+$")]
    private static partial Regex Hashed();
}
