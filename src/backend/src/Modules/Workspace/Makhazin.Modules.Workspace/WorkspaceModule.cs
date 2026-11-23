using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Workspace.Application;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Infrastructure;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Makhazin.Modules.Workspace;

/// <summary>P4: printing, email delivery, share links, notifications, import/export, lists, search, custom fields, recycle bin, terminology.</summary>
public sealed class WorkspaceModule : IModule, IEndpointModule
{
    public const string PrintTemplates = "workspace.printTemplates";
    public const string CustomFields = "workspace.customFields";
    public const string Terminology = "workspace.terminology";

    public ModuleInfo Info { get; } = new(ModuleKeys.Workspace, "مساحة العمل", "Workspace", IsSystem: true);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<WorkspaceDbContext>(WorkspaceDbContext.SchemaName, order: 40);
        services.AddSignalR();

        // Replaces the null sender the Core module registers.
        services.RemoveAll<INotificationSender>();
        services.AddScoped<INotificationSender, NotificationSender>();
        services.AddScoped<ICustomFields, CustomFieldService>();
        services.AddScoped<ListEngine>();
        services.AddScoped<ExportService>();
        services.AddScoped<ITableExporter, TableExporter>();
        services.AddScoped<ImportService>();
        services.AddScoped<IImportContext, ImportContext>();
        services.AddScoped<SearchService>();
        services.AddScoped<RecycleBinService>();
        services.AddScoped<PrintService>();
        services.AddScoped<IPrintRenderer>(sp => sp.GetRequiredService<PrintService>());
        services.AddScoped<ShareLinkService>();
        services.AddScoped<ITenantSeeder, WorkspaceSeeder>();
        services.AddScoped<RecycleBinPurgeJob>();
        services.AddSingleton<IStartupTask, WorkspaceJobsTask>();

        services.AddPermissions(
            new PermissionResource(PrintTemplates, ModuleKeys.Workspace, "الإعدادات", "Settings", "نماذج الطباعة", "Print templates",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(CustomFields, ModuleKeys.Workspace, "الإعدادات", "Settings", "الحقول الإضافية", "Custom fields",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Terminology, ModuleKeys.Workspace, "الإعدادات", "Settings", "المصطلحات", "Terminology",
                [PermissionAction.View, PermissionAction.Edit]));
        services.AddResourceAreas(
            ResourceArea.In(PrintTemplates, AccessArea.Settings),
            ResourceArea.In(CustomFields, AccessArea.Settings),
            ResourceArea.In(Terminology, AccessArea.Settings));
        services.AddAlerts(new AlertDefinition(ShareLinkService.RespondedAlert, ModuleKeys.Workspace, "رد العميل على رابط مستند", "A customer answered a shared document",
            [NotificationChannel.InApp, NotificationChannel.Email]));
    }

    public void MapEndpoints(IEndpointRouteBuilder endpoints) => endpoints.MapHub<NotificationsHub>("/hubs/notifications");

    private sealed class WorkspaceJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 210;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            PdfFonts.EnsureRegistered();
            if (configuration.GetValue("Jobs:Enabled", true) && services.GetService<IRecurringJobManager>() is { } jobs)
            {
                jobs.AddOrUpdate<RecycleBinPurgeJob>("workspace:recycle-bin-purge", j => j.RunAsync(CancellationToken.None), Cron.Daily(2));
            }

            return Task.CompletedTask;
        }
    }
}
