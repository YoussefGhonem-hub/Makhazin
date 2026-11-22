using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace Makhazin.BuildingBlocks.Infrastructure;

/// <summary>
/// A notification for users of the current tenant (SPEC §4.5). <see cref="AlertKey"/> names a registered
/// <see cref="AlertDefinition"/>; the texts come from the frontend's translations using
/// <see cref="Params"/>. <see cref="Email"/> replaces the generic email when the alert needs its own
/// (an approval link, for example).
/// </summary>
public sealed record NotificationRequest(
    IReadOnlyCollection<Guid> UserIds,
    string AlertKey,
    IReadOnlyDictionary<string, string> Params,
    string? Link = null,
    string? EntityType = null,
    string? EntityId = null,
    EmailMessage? Email = null);

/// <summary>Delivers notifications in the app (SignalR), by email, and later by push and WhatsApp (Part B).</summary>
public interface INotificationSender
{
    Task SendAsync(NotificationRequest request, CancellationToken ct = default);
}

public enum NotificationChannel
{
    InApp,
    Email,
}

/// <summary>An alert a module can raise, with its default channels. Users change the channels in their preferences.</summary>
public sealed record AlertDefinition(string Key, string ModuleKey, string NameAr, string NameEn, IReadOnlyList<NotificationChannel> DefaultChannels);

public static class NotificationRegistration
{
    public static IServiceCollection AddAlerts(this IServiceCollection services, params AlertDefinition[] alerts)
    {
        foreach (var alert in alerts)
        {
            services.AddSingleton(alert);
        }

        return services;
    }

    /// <summary>Used until the Workspace module registers the real sender.</summary>
    public static IServiceCollection AddNullNotifications(this IServiceCollection services)
    {
        services.TryAddScoped<INotificationSender, NullNotificationSender>();
        return services;
    }

    private sealed class NullNotificationSender : INotificationSender
    {
        public Task SendAsync(NotificationRequest request, CancellationToken ct = default) => Task.CompletedTask;
    }
}
