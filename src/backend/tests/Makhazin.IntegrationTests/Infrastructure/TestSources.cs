using System.Collections.Concurrent;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.SharedKernel;

namespace Makhazin.IntegrationTests.Infrastructure;

/// <summary>
/// The test source documents of the P10 warehouse flows (source types starting with <c>test.</c>), standing in for P11's goods receipt and
/// P12's delivery: it records every notification per source document, and refuses a step of a source it is told to refuse.
/// </summary>
public sealed class TestFlowListener : IWarehouseFlowListener
{
    public ConcurrentDictionary<Guid, ConcurrentQueue<WarehouseFlowStepCompleted>> Steps { get; } = new();

    public ConcurrentDictionary<Guid, WarehouseFlowCompleted> Completed { get; } = new();

    public ConcurrentDictionary<Guid, WarehouseFlowCancelled> Cancelled { get; } = new();

    public ConcurrentDictionary<Guid, bool> Refuse { get; } = new();

    public bool Handles(string sourceType) => sourceType.StartsWith("test.", StringComparison.Ordinal);

    public Task OnStepCompletedAsync(WarehouseFlowStepCompleted step, CancellationToken ct)
    {
        if (Refuse.ContainsKey(step.SourceId))
        {
            throw ApiException.Conflict("TEST_SOURCE_REFUSED", "The test source refuses the step.");
        }

        Steps.GetOrAdd(step.SourceId, _ => new ConcurrentQueue<WarehouseFlowStepCompleted>()).Enqueue(step);
        return Task.CompletedTask;
    }

    public Task OnFlowCompletedAsync(WarehouseFlowCompleted flow, CancellationToken ct)
    {
        Completed[flow.SourceId] = flow;
        return Task.CompletedTask;
    }

    public Task OnFlowCancelledAsync(WarehouseFlowCancelled flow, CancellationToken ct)
    {
        Cancelled[flow.SourceId] = flow;
        return Task.CompletedTask;
    }

    public IReadOnlyList<WarehouseFlowStepCompleted> StepsOf(Guid sourceId) => Steps.TryGetValue(sourceId, out var q) ? q.ToList() : [];
}
