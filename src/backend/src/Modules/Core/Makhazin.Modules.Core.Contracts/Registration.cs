using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Core.Contracts;

public static class DocumentRegistration
{
    /// <summary>Registers a document type, its store, and its timeline/attachments entity.</summary>
    public static IServiceCollection AddDocumentType<TStore>(this IServiceCollection services, DocumentTypeDefinition definition)
        where TStore : class, IDocumentStore
    {
        services.AddSingleton(definition);
        services.AddScoped<TStore>();
        services.AddScoped<IDocumentStore>(sp => sp.GetRequiredService<TStore>());
        services.AddSingleton(new TimelineEntityDefinition(definition.Key, $"{definition.PermissionResource}.view", $"{definition.PermissionResource}.edit"));
        return services;
    }

    /// <summary>Gives a non-document entity (a company, a branch) a timeline and attachments.</summary>
    public static IServiceCollection AddTimelineEntity(this IServiceCollection services, string entityType, string viewPermission, string editPermission)
    {
        services.AddSingleton(new TimelineEntityDefinition(entityType, viewPermission, editPermission));
        return services;
    }
}
