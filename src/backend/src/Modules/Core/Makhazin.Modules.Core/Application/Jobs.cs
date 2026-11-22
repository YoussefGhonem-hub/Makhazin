using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Core.Application;

/// <summary>
/// Delivers each tenant's outbox to the in-process handlers (<see cref="IIntegrationEventHandler{TEvent}"/>).
/// Failures retry with backoff (1, 2, 4... minutes, up to an hour) and stop after 10 attempts.
/// Part B integrations subscribe here without changing the code that raises the events.
/// </summary>
public sealed class OutboxDispatcherJob(ITenantStore tenants, ITenantScopeFactory scopes, IEnumerable<IntegrationEventType> types, TimeProvider time, ILogger<OutboxDispatcherJob> logger)
{
    private const int MaxAttempts = 10;
    private readonly Dictionary<string, Type> _types = types.GroupBy(t => t.Type.FullName!).ToDictionary(g => g.Key, g => g.First().Type);

    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            await RunForTenantAsync(tenant.Id, ct);
        }
    }

    public async Task<int> RunForTenantAsync(Guid tenantId, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        var db = scope.ServiceProvider.GetRequiredService<CoreDbContext>();
        var now = time.GetUtcNow();
        var batch = await db.Set<OutboxMessage>()
            .Where(m => m.ProcessedAt == null && m.NextAttemptAt <= now && m.Attempts < MaxAttempts)
            .OrderBy(m => m.OccurredAt).Take(200).ToListAsync(ct);
        foreach (var message in batch)
        {
            try
            {
                if (_types.TryGetValue(message.Type, out var type))
                {
                    var @event = JsonSerializer.Deserialize(message.Payload, type, OutboxExtensions.Json)!;
                    var handlerType = typeof(IIntegrationEventHandler<>).MakeGenericType(type);
                    foreach (var handler in scope.ServiceProvider.GetServices(handlerType))
                    {
                        await (Task)handlerType.GetMethod("HandleAsync")!.Invoke(handler, [@event, ct])!;
                    }
                }

                message.ProcessedAt = time.GetUtcNow();
                message.LastError = null;
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                message.Attempts++;
                message.LastError = ex.ToString()[..Math.Min(ex.ToString().Length, 2000)];
                message.NextAttemptAt = time.GetUtcNow().AddMinutes(Math.Min(60, Math.Pow(2, message.Attempts - 1)));
                logger.LogWarning(ex, "Outbox message {Id} ({Type}) failed, attempt {Attempt}", message.Id, message.Type, message.Attempts);
            }
        }

        await db.SaveChangesAsync(ct);
        return batch.Count;
    }
}

/// <summary>Escalates overdue approval steps and reassigns steps whose approver left, in every tenant.</summary>
public sealed class ApprovalEscalationJob(ITenantStore tenants, ITenantScopeFactory scopes)
{
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            await using var scope = await scopes.CreateAsync(tenant.Id, null, ct);
            await scope.ServiceProvider.GetRequiredService<ApprovalEngine>().EscalateAsync(ct);
        }
    }
}

/// <summary>A default number series for every registered document type that has none yet.</summary>
internal sealed class CoreSeeder(DocumentRegistry registry) : ITenantSeeder
{
    public int Order => 30;

    public async Task SeedAsync(TenantSeedContext context, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<CoreDbContext>();
        var existing = await db.NumberSeries.Select(s => s.DocumentTypeKey).Distinct().ToListAsync(ct);
        foreach (var type in registry.Types.Where(t => t.SupportsPosting && !existing.Contains(t.Key)))
        {
            db.NumberSeries.Add(new NumberSeries
            {
                DocumentTypeKey = type.Key,
                NameAr = type.NameAr,
                NameEn = type.NameEn,
                Prefix = type.DefaultPrefix,
                Pattern = "{PREFIX}-{YYYY}-{SEQ}",
                Padding = 5,
                ResetYearly = true,
            });
        }

        await db.SaveChangesAsync(ct);
    }
}
