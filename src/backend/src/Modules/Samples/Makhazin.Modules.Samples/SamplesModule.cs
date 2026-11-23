using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Samples.Application;
using Makhazin.Modules.Samples.Domain;
using Makhazin.Modules.Samples.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Samples;

/// <summary>
/// The demo business module (P0 "hello module"). Enabled only by plans that list it, such as the
/// development plan, so production tenants never see it. It exercises the P3/P4 frameworks.
/// </summary>
public sealed class SamplesModule : IModule
{
    public const string Requests = "samples.requests";
    public const string Fulfilments = "samples.fulfilments";

    public ModuleInfo Info { get; } = new(ModuleKeys.Samples, "نماذج تجريبية", "Samples", IsSystem: false);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddTenantDbContext<SamplesDbContext>(SamplesDbContext.SchemaName, order: 500);
        services.AddDocumentType<SampleRequestStore>(new DocumentTypeDefinition(
            SampleRequest.Type, ModuleKeys.Samples, "طلب تجريبي", "Sample request", Requests, "SR", "/samples/requests/{id}"));
        services.AddDocumentType<SampleFulfilmentStore>(new DocumentTypeDefinition(
            SampleFulfilment.Type, ModuleKeys.Samples, "تنفيذ تجريبي", "Sample fulfilment", Fulfilments, "SF", "/samples/fulfilments/{id}",
            SupportsApproval: false));
        services.AddListSource<SampleRequestsList>();
        services.AddPrintModel<SampleRequestPrint>();
        services.AddSearchProvider<SampleRequestSearch>();
        services.AddRecyclable<SampleRequestRecyclable>();
        services.AddImportDefinition<SampleRequestsImport>();
        services.AddCustomizableEntity(new CustomizableEntity(SampleRequest.Type, ModuleKeys.Samples, "الطلبات التجريبية", "Sample requests",
            Permissions.Key(Requests, PermissionAction.View), Permissions.Key(Requests, PermissionAction.Edit)));
        services.AddPermissions(
            new PermissionResource(Requests, ModuleKeys.Samples, "نماذج تجريبية", "Samples", "الطلبات التجريبية", "Sample requests", Permissions.AllDocumentActions),
            new PermissionResource(Fulfilments, ModuleKeys.Samples, "نماذج تجريبية", "Samples", "التنفيذ التجريبي", "Sample fulfilments", Permissions.AllDocumentActions));
        // The demo module stands for a sales document and its delivery in the matrix.
        services.AddResourceAreas(
            ResourceArea.In(Requests, AccessArea.Sales),
            ResourceArea.In(Fulfilments, AccessArea.Inventory),
            ResourceArea.In(Fulfilments, AccessArea.Sales, AccessFacets.Delivery));
    }
}
