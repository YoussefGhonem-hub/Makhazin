using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Api;
using Makhazin.Modules.Core.Application;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Core;

/// <summary>P3: the document framework (numbering, lifecycle, approvals, links, audit, timeline, attachments, posting).</summary>
public sealed class CoreModule : IModule
{
    public const string NumberSeries = "core.numberSeries";
    public const string ApprovalRules = "core.approvalRules";
    public const string Audit = "core.audit";
    public const string Attachments = "core.attachments";

    public ModuleInfo Info { get; } = new(ModuleKeys.Core, "المستندات", "Documents", IsSystem: true);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        // First in the migration order: it creates the shared audit and outbox tables.
        services.AddTenantDbContext<CoreDbContext>(CoreDbContext.SchemaName, order: 1);
        services.AddSingleton<DocumentRegistry>();
        services.AddScoped<ISaveChangesGuard, PostedDocumentGuard>();
        services.AddScoped<NumberingService>();
        services.AddScoped<IDocumentNumbering>(sp => sp.GetRequiredService<NumberingService>());
        services.AddScoped<ApprovalEngine>();
        services.AddScoped<ApprovalQueries>();
        services.AddScoped<DelegationService>();
        services.AddScoped<TimelineWriter>();
        services.AddScoped<IActivityLog, ActivityLog>();
        services.AddScoped<DocumentLinks>();
        services.AddScoped<IDocumentLinks>(sp => sp.GetRequiredService<DocumentLinks>());
        services.AddScoped<DocumentLifecycle>();
        services.AddScoped<IDocumentLifecycle>(sp => sp.GetRequiredService<DocumentLifecycle>());
        services.AddScoped<EntityAccess>();
        services.AddScoped<TimelineService>();
        services.AddScoped<AttachmentService>();
        services.AddRecyclable<AttachmentRecyclable>();
        services.AddScoped<ITenantSeeder, CoreSeeder>();
        // After the roles exist (Identity's seeder, order 20): the default approval rules other modules register (P12).
        services.AddScoped<ITenantSeeder, DefaultApprovalRulesSeeder>();
        services.AddScoped<OutboxDispatcherJob>();
        services.AddScoped<ApprovalEscalationJob>();
        services.AddNullNotifications();
        services.AddSingleton<IStartupTask, RecurringJobsTask>();

        services.AddPermissions(
            new PermissionResource(NumberSeries, ModuleKeys.Core, "الإعدادات", "Settings", "مسلسلات الترقيم", "Number series",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(ApprovalRules, ModuleKeys.Core, "الإعدادات", "Settings", "قواعد الاعتماد", "Approval rules",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Attachments, ModuleKeys.Core, "الإعدادات", "Settings", "المرفقات المحذوفة", "Removed attachments",
                [PermissionAction.Edit]),
            new PermissionResource(Audit, ModuleKeys.Core, "الإعدادات", "Settings", "سجل التدقيق", "Audit log",
                [PermissionAction.View, PermissionAction.Export]));
        // SPEC §4.1 matrix: document settings are the managers'; approval rules (payment approval) are also a financial setting.
        services.AddResourceAreas(
            ResourceArea.In(NumberSeries, AccessArea.Settings),
            ResourceArea.In(ApprovalRules, AccessArea.Settings, AccessFacets.Financial),
            ResourceArea.In(Attachments, AccessArea.Settings),
            ResourceArea.In(Audit, AccessArea.Settings));
        services.AddDefaultRoleGrants(SystemRoles.Accountant, Permissions.Key(Audit, PermissionAction.View));
        // The auditor reads the audit log (SPEC §4.1 "سجل التدقيق"); the finance manager reviews it too.
        services.AddDefaultRoleGrants(SystemRoles.Auditor, Permissions.Key(Audit, PermissionAction.View), Permissions.Key(Audit, PermissionAction.Export));
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, Permissions.Key(Audit, PermissionAction.View), Permissions.Key(Audit, PermissionAction.Export));
        services.AddAlerts(
            new AlertDefinition(ApprovalEngine.RequestedAlert, ModuleKeys.Core, "مستند ينتظر اعتمادك", "A document is waiting for your approval",
                [NotificationChannel.InApp, NotificationChannel.Email]),
            new AlertDefinition(ApprovalEngine.DecidedAlert, ModuleKeys.Core, "تم اعتماد أو رفض مستندك", "Your document was approved or rejected",
                [NotificationChannel.InApp]),
            new AlertDefinition(TimelineService.MentionAlert, ModuleKeys.Core, "تمت الإشارة إليك", "You were mentioned", [NotificationChannel.InApp, NotificationChannel.Email]));
    }

    /// <summary>Registers the recurring jobs when the host runs Hangfire (<c>Jobs:Enabled</c>).</summary>
    private sealed class RecurringJobsTask(IConfiguration configuration) : IStartupTask
    {
        public int Order => 200;

        public Task RunAsync(IServiceProvider services, CancellationToken ct)
        {
            if (!configuration.GetValue("Jobs:Enabled", true) || services.GetService<IRecurringJobManager>() is not { } jobs)
            {
                return Task.CompletedTask;
            }

            jobs.AddOrUpdate<OutboxDispatcherJob>("core:outbox", j => j.RunAsync(CancellationToken.None), Cron.Minutely());
            jobs.AddOrUpdate<ApprovalEscalationJob>("core:approval-escalation", j => j.RunAsync(CancellationToken.None), "*/15 * * * *");
            return Task.CompletedTask;
        }
    }
}
