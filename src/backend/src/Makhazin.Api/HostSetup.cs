using System.Text.Json.Serialization;
using System.Text.Json.Serialization.Metadata;
using System.Threading.RateLimiting;
using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Web;
using Makhazin.Modules.Accounting;
using Makhazin.Modules.Core;
using Makhazin.Modules.Identity;
using Makhazin.Modules.Inventory;
using Makhazin.Modules.Organization;
using Makhazin.Modules.Partners;
using Makhazin.Modules.Platform;
using Makhazin.Modules.Pos;
using Makhazin.Modules.Purchasing;
using Makhazin.Modules.Sales;
using Makhazin.Modules.Samples;
using Makhazin.Modules.Tax;
using Makhazin.Modules.Treasury;
using Makhazin.Modules.Workspace;
using Hangfire;
using Hangfire.Dashboard;
using Hangfire.SqlServer;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using OpenTelemetry.Metrics;
using OpenTelemetry.Trace;
using Scalar.AspNetCore;
using Serilog;

namespace Makhazin.Api;

internal static class HostSetup
{
    /// <summary>The modules of this build, in registration order. A new module is added here.</summary>
    public static IModule[] Modules() =>
    [
        new PlatformModule(),
        new IdentityModule(),
        new OrganizationModule(),
        new CoreModule(),
        new WorkspaceModule(),
        new AccountingModule(),
        new PartnersModule(),
        new TreasuryModule(),
        new TaxModule(),
        new InventoryModule(),
        new PurchasingModule(),
        new SalesModule(),
        new PosModule(),
        new SamplesModule(),
    ];

    public static void AddMakhazin(this WebApplicationBuilder builder)
    {
        var services = builder.Services;
        var configuration = builder.Configuration;

        builder.Host.UseSerilog((context, sp, log) => log
            .ReadFrom.Configuration(context.Configuration)
            .Enrich.FromLogContext()
            .Enrich.WithMachineName()
            .WriteTo.Console());

        services.AddMakhazinData();
        services.AddMakhazinWeb();
        services.AddMakhazinInfrastructure();
        var modules = Modules();
        services.AddModules(configuration, modules);
        foreach (var assembly in modules.Select(m => m.GetType().Assembly).Distinct())
        {
            services.AddValidatorsFromAssembly(assembly, includeInternalTypes: true);
        }

        var mvc = services.AddControllers(o =>
        {
            o.Filters.AddService<FluentValidationFilter>();
            o.Filters.Add<PermissionSnapshotFilter>();
            o.Conventions.Add(new NoContentConvention());
        });
        foreach (var assembly in modules.Select(m => m.GetType().Assembly).Distinct())
        {
            mvc.AddApplicationPart(assembly);
        }

        services.AddScoped<PermissionSnapshotFilter>();
        // Controllers write JSON with these options; the OpenAPI generator reads the minimal-API options,
        // so both are set the same way: enums as strings, numbers as plain numbers.
        services.AddOptions<JsonOptions>().Configure<IHttpContextAccessor>((o, accessor) =>
        {
            o.JsonSerializerOptions.Converters.Add(new JsonStringEnumConverter());
            o.JsonSerializerOptions.NumberHandling = JsonNumberHandling.Strict;
            o.JsonSerializerOptions.TypeInfoResolver = new DefaultJsonTypeInfoResolver { Modifiers = { SensitiveFieldJson.Modifier(accessor) } };
        });
        services.ConfigureHttpJsonOptions(o =>
        {
            o.SerializerOptions.Converters.Add(new JsonStringEnumConverter());
            o.SerializerOptions.NumberHandling = JsonNumberHandling.Strict;
        });

        services.AddOpenApi(o => o.CreateSchemaReferenceId = SchemaIds.Create);
        services.AddHealthChecks();
        services.AddCors(o => o.AddDefaultPolicy(p => p
            .WithOrigins(configuration.GetSection("Cors:Origins").Get<string[]>() ?? ["http://localhost:4200"])
            .AllowAnyHeader()
            .AllowAnyMethod()
            .AllowCredentials()));

        var keys = configuration["DataProtection:KeysPath"] is { Length: > 0 } path
            ? path
            : Path.Combine(builder.Environment.ContentRootPath, "App_Data", "keys");
        services.AddDataProtection().SetApplicationName("makhazin").PersistKeysToFileSystem(new DirectoryInfo(keys));

        var limits = configuration.GetSection("RateLimits");
        services.AddRateLimiter(o =>
        {
            o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            o.OnRejected = async (context, ct) => await Problems.WriteAsync(context.HttpContext, 429, SharedKernel.ErrorCodes.RateLimited);
            o.AddPolicy("auth", http => RateLimitPartition.GetFixedWindowLimiter(
                http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => new FixedWindowRateLimiterOptions { PermitLimit = limits.GetValue("AuthPerMinute", 20), Window = TimeSpan.FromMinutes(1) }));
            o.AddPolicy("signup", http => RateLimitPartition.GetFixedWindowLimiter(
                http.Connection.RemoteIpAddress?.ToString() ?? "unknown",
                _ => new FixedWindowRateLimiterOptions { PermitLimit = limits.GetValue("SignupPerHour", 5), Window = TimeSpan.FromHours(1) }));
        });

        if (configuration.GetValue("Jobs:Enabled", true))
        {
            var catalog = configuration.GetConnectionString("Platform")!;
            services.AddHangfire(c => c
                .SetDataCompatibilityLevel(CompatibilityLevel.Version_180)
                .UseSimpleAssemblyNameTypeSerializer()
                .UseRecommendedSerializerSettings()
                .UseSqlServerStorage(() => new Microsoft.Data.SqlClient.SqlConnection(catalog), new SqlServerStorageOptions { SchemaName = "hangfire", PrepareSchemaIfNecessary = true }));
            services.AddHangfireServer(o => o.WorkerCount = configuration.GetValue("Jobs:Workers", 4));
        }

        if (configuration["OpenTelemetry:Endpoint"] is { Length: > 0 } otlp)
        {
            services.AddOpenTelemetry()
                .WithTracing(t => t.AddAspNetCoreInstrumentation().AddOtlpExporter(e => e.Endpoint = new Uri(otlp)))
                .WithMetrics(m => m.AddAspNetCoreInstrumentation().AddOtlpExporter(e => e.Endpoint = new Uri(otlp)));
        }
    }

    public static void UseMakhazin(this WebApplication app)
    {
        app.UseSerilogRequestLogging();
        app.UseExceptionHandler();
        app.UseRouting();
        app.UseCors();
        app.UseRateLimiter();
        app.UseAuthentication();
        app.UseMiddleware<TenantResolutionMiddleware>();
        app.UseAuthorization();

        app.MapControllers();
        foreach (var module in Modules().OfType<IEndpointModule>())
        {
            module.MapEndpoints(app);
        }
        app.MapHealthChecks("/health").AllowAnonymous();
        app.MapOpenApi().AllowAnonymous();
        if (app.Environment.IsDevelopment())
        {
            app.MapScalarApiReference().AllowAnonymous();
            if (app.Configuration.GetValue("Jobs:Enabled", true))
            {
                app.MapHangfireDashboard("/hangfire", new DashboardOptions { Authorization = [new LocalRequestsOnlyAuthorizationFilter()] }).AllowAnonymous();
            }
        }
    }

    /// <summary>Catalog migrations, then the modules' start-up tasks (plan seeding, tenant upgrades).</summary>
    public static async Task PrepareAsync(this WebApplication app, CancellationToken ct = default)
    {
        var configuration = app.Configuration;
        if (configuration.GetValue("Tenancy:MigrateOnStartup", true))
        {
            await app.Services.GetRequiredService<CatalogMigrator>()
                .MigrateAsync(configuration.GetConnectionString("Platform")!, ct);
        }

        foreach (var task in app.Services.GetServices<IStartupTask>().OrderBy(t => t.Order))
        {
            await using var scope = app.Services.CreateAsyncScope();
            await task.RunAsync(scope.ServiceProvider, ct);
        }
    }
}
