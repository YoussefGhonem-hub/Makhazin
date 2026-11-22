using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>An integration event type the outbox dispatcher knows how to deserialize.</summary>
public sealed record IntegrationEventType(Type Type);

public static class IntegrationEventRegistration
{
    /// <summary>Subscribes <typeparamref name="THandler"/> to <typeparamref name="TEvent"/> from the tenant outbox.</summary>
    public static IServiceCollection AddIntegrationEventHandler<TEvent, THandler>(this IServiceCollection services)
        where TEvent : IIntegrationEvent
        where THandler : class, IIntegrationEventHandler<TEvent>
    {
        services.AddScoped<IIntegrationEventHandler<TEvent>, THandler>();
        services.AddSingleton(new IntegrationEventType(typeof(TEvent)));
        return services;
    }
}
