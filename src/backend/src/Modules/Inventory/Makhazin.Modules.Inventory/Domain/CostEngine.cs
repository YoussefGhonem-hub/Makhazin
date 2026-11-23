using Makhazin.Modules.Inventory.Contracts;

namespace Makhazin.Modules.Inventory.Domain;

/// <summary>
/// One stock entry for the cost replay. <see cref="Quantity"/> is signed (out is negative). <see cref="Booked"/> is what its value
/// entries hold (signed): it is the value of an inbound entry with its own cost (a receipt, an opening balance, with its late costs); for
/// the other entries the replay computes the value and the caller adjusts the difference.
/// </summary>
public sealed record CostMove(Guid EntryId, DateOnly Date, long Order, decimal Quantity, decimal Booked, Guid? AppliesTo = null);

/// <summary>A FIFO layer (what is left of a receipt) or a deficit (the uncovered part of an issue and its provisional value).</summary>
public sealed class CostSlice(Guid entryId, decimal quantity, decimal value)
{
    public Guid EntryId { get; } = entryId;
    public decimal Quantity { get; set; } = quantity;
    public decimal Value { get; set; } = value;

    public CostSlice Clone() => new(EntryId, Quantity, Value);
}

/// <summary>
/// An item's cost pool in a company: the quantity and value on hand (never below zero), the FIFO layers, the issues waiting for stock
/// (deficits), and the last unit cost (what an issue below zero is valued at until stock arrives).
/// </summary>
public sealed class CostPool
{
    public decimal Quantity { get; set; }
    public decimal Value { get; set; }
    public decimal LastUnitCost { get; set; }
    public List<CostSlice> Layers { get; init; } = [];
    public List<CostSlice> Deficits { get; init; } = [];

    /// <summary>The quantity on hand in the company: what is in the pool less what earlier issues still owe.</summary>
    public decimal NetQuantity => Quantity - Deficits.Sum(d => d.Quantity);

    public CostPool Clone() => new()
    {
        Quantity = Quantity, Value = Value, LastUnitCost = LastUnitCost, Layers = Layers.Select(l => l.Clone()).ToList(), Deficits = Deficits.Select(d => d.Clone()).ToList(),
    };
}

/// <summary>The result of a replay. Amounts are signed from the inventory's side (an issue's cost is negative).</summary>
public sealed class CostReplay
{
    /// <summary>The value of every replayed entry (without <see cref="Residual"/>).</summary>
    public Dictionary<Guid, decimal> Expected { get; } = [];

    /// <summary>What is left in the pool when its quantity reaches zero, given to the last issue (a rounding amount, or the trace of a fixed application).</summary>
    public Dictionary<Guid, decimal> Residual { get; } = [];

    /// <summary>Changes to entries before the replayed window: issues of the start pool that waited for stock and are now covered.</summary>
    public Dictionary<Guid, decimal> Deltas { get; } = [];

    public CostPool End { get; set; } = new();

    public decimal Total(Guid entryId) => Expected.GetValueOrDefault(entryId) + Residual.GetValueOrDefault(entryId);
}

/// <summary>
/// The costing algorithm (SPEC §5.4, D4, ADR 0010 §3), pure: replays an item's stock entries in date and posting order and says what each
/// one is worth.
/// <list type="bullet">
/// <item>Weighted average: a receipt adds its quantity and value to the pool (the moving average is value / quantity); an issue takes
/// value × quantity / pool quantity, rounded to the currency, and the issue that empties the pool takes all that is left, so the value
/// never drifts from the ledger.</item>
/// <item>FIFO: a receipt is a layer; an issue consumes the oldest layers first, each in proportion of its value.</item>
/// <item>An issue beyond the stock (negative stock, allowed by permission) takes what the pool has and values the rest at the last unit
/// cost; that part waits as a deficit, and the next receipts cover it first, which revalues the issue at their cost.</item>
/// <item>A fixed application (a return, a reversal, a transfer-in) is valued at the applied entry's cost.</item>
/// <item>A late cost is a change of a receipt's booked value: replaying from the receipt's date moves the part already issued to the issues.</item>
/// </list>
/// </summary>
public static class CostEngine
{
    public const int UnitCostDecimals = 6;

    /// <param name="outside">The quantity and value (both positive for an issue: its cost) of an entry before the window, for fixed applications.</param>
    public static CostReplay Run(CostingMethod method, CostPool start, IEnumerable<CostMove> moves, Func<Guid, (decimal Quantity, decimal Value)?>? outside = null,
        int decimals = 2)
    {
        var pool = start.Clone();
        var result = new CostReplay();
        var seen = new Dictionary<Guid, (decimal Quantity, decimal Value)>();
        Guid? lastFree = null;

        decimal Round(decimal value) => Math.Round(value, decimals, MidpointRounding.AwayFromZero);
        decimal Share(decimal value, decimal part, decimal whole) => part == whole ? value : whole == 0 ? 0 : Round(value * part / whole);
        (decimal Quantity, decimal Value)? Target(Guid id) => seen.TryGetValue(id, out var s) ? s : outside?.Invoke(id);

        void Change(Guid entryId, decimal delta)
        {
            if (delta == 0)
            {
                return;
            }

            if (result.Expected.ContainsKey(entryId))
            {
                result.Expected[entryId] += delta;
            }
            else
            {
                result.Deltas[entryId] = result.Deltas.GetValueOrDefault(entryId) + delta;
            }

            if (seen.TryGetValue(entryId, out var s))
            {
                // An issue's seen value is its cost (positive): a more negative amount is a higher cost.
                seen[entryId] = (s.Quantity, s.Value - delta);
            }
        }

        foreach (var m in moves)
        {
            if (m.Quantity > 0)
            {
                var q = m.Quantity;
                var value = m.AppliesTo is { } t && Target(t) is { } target ? Share(target.Value, q, target.Quantity) : m.Booked;
                result.Expected[m.EntryId] = value;
                seen[m.EntryId] = (q, value);
                var rq = q;
                var rv = value;
                while (rq > 0 && pool.Deficits.Count > 0)
                {
                    var d = pool.Deficits[0];
                    var take = Math.Min(rq, d.Quantity);
                    var share = Share(rv, take, rq);
                    var provisional = Share(d.Value, take, d.Quantity);
                    Change(d.EntryId, -(share - provisional));
                    d.Quantity -= take;
                    d.Value -= provisional;
                    if (d.Quantity == 0)
                    {
                        pool.Deficits.RemoveAt(0);
                    }

                    rq -= take;
                    rv -= share;
                }

                if (rq > 0)
                {
                    pool.Quantity += rq;
                    pool.Value += rv;
                    if (method == CostingMethod.Fifo)
                    {
                        pool.Layers.Add(new CostSlice(m.EntryId, rq, rv));
                    }
                }

                pool.LastUnitCost = Math.Round(value / q, UnitCostDecimals, MidpointRounding.AwayFromZero);
            }
            else if (m.Quantity < 0)
            {
                var q = -m.Quantity;
                var covered = Math.Min(q, pool.Quantity);
                decimal cost;
                decimal provisional;
                if (m.AppliesTo is { } t && Target(t) is { } target)
                {
                    // A fixed application: the applied entry's unit cost, whatever the pool says.
                    var fixedTotal = Share(target.Value, q, target.Quantity);
                    cost = Share(fixedTotal, covered, q);
                    RemoveFixed(pool, method, covered, cost, t, Share);
                    provisional = fixedTotal - cost;
                }
                else
                {
                    cost = covered == 0 ? 0 : Take(pool, method, covered, Share);
                    var unit = covered > 0 ? cost / covered : pool.LastUnitCost;
                    provisional = q > covered ? Round((q - covered) * unit) : 0;
                    lastFree = m.EntryId;
                }

                if (covered > 0)
                {
                    pool.LastUnitCost = Math.Round(cost / covered, UnitCostDecimals, MidpointRounding.AwayFromZero);
                }

                if (q > covered)
                {
                    pool.Deficits.Add(new CostSlice(m.EntryId, q - covered, provisional));
                }

                result.Expected[m.EntryId] = -(cost + provisional);
                seen[m.EntryId] = (q, cost + provisional);
            }
            else
            {
                result.Expected[m.EntryId] = m.Booked;
                continue;
            }

            // Nothing left in the pool but some value: it belongs to the last issue (the valuation must be zero with zero stock).
            if (pool.Quantity == 0 && pool.Value != 0)
            {
                var owner = lastFree ?? m.EntryId;
                result.Residual[owner] = result.Residual.GetValueOrDefault(owner) - pool.Value;
                if (seen.TryGetValue(owner, out var s))
                {
                    seen[owner] = (s.Quantity, owner == m.EntryId && m.Quantity > 0 ? s.Value - pool.Value : s.Value + pool.Value);
                }

                pool.Value = 0;
            }
        }

        result.End = pool;
        return result;
    }

    /// <summary>Takes a quantity from the pool at its cost: the average share, or the oldest FIFO layers.</summary>
    private static decimal Take(CostPool pool, CostingMethod method, decimal quantity, Func<decimal, decimal, decimal, decimal> share)
    {
        decimal cost;
        if (method == CostingMethod.Average)
        {
            cost = share(pool.Value, quantity, pool.Quantity);
        }
        else
        {
            cost = 0;
            var left = quantity;
            while (left > 0 && pool.Layers.Count > 0)
            {
                var layer = pool.Layers[0];
                var take = Math.Min(left, layer.Quantity);
                var value = share(layer.Value, take, layer.Quantity);
                cost += value;
                layer.Quantity -= take;
                layer.Value -= value;
                if (layer.Quantity == 0)
                {
                    pool.Layers.RemoveAt(0);
                }

                left -= take;
            }
        }

        pool.Quantity -= quantity;
        pool.Value -= cost;
        return cost;
    }

    /// <summary>
    /// Removes a quantity at a fixed cost. FIFO takes it from the applied layer first; the difference between the layers' value and the
    /// fixed cost stays with the oldest remaining layer (or, with nothing left, becomes the residual of the last issue).
    /// </summary>
    private static void RemoveFixed(CostPool pool, CostingMethod method, decimal quantity, decimal cost, Guid preferred,
        Func<decimal, decimal, decimal, decimal> share)
    {
        if (quantity == 0)
        {
            return;
        }

        if (method == CostingMethod.Fifo)
        {
            var removed = 0m;
            var left = quantity;
            foreach (var layer in pool.Layers.OrderBy(l => l.EntryId == preferred ? 0 : 1).ToList())
            {
                if (left <= 0)
                {
                    break;
                }

                var take = Math.Min(left, layer.Quantity);
                var value = share(layer.Value, take, layer.Quantity);
                removed += value;
                layer.Quantity -= take;
                layer.Value -= value;
                if (layer.Quantity == 0)
                {
                    pool.Layers.Remove(layer);
                }

                left -= take;
            }

            var difference = removed - cost;
            if (difference != 0 && pool.Layers.Count > 0)
            {
                pool.Layers[0].Value += difference;
            }
        }

        pool.Quantity -= quantity;
        pool.Value -= cost;
    }
}
