using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Application;

/// <summary>P23 and P24's view of orders (<see cref="IPurchaseOrders"/>): the current version of an order with each line's progress, and vendor confirmations.</summary>
internal sealed class PurchaseOrdersContract(PurchasingDbContext db, PurchasingProgress progress, IActivityLog activity) : IPurchaseOrders
{
    public async Task<PurchaseOrderInfo?> FindAsync(Guid orderId, CancellationToken ct = default)
    {
        var root = await db.Orders.AsNoTracking().Where(o => o.Id == orderId).Select(o => (Guid?)o.RootOrderId).FirstOrDefaultAsync(ct);
        if (root is null)
        {
            return null;
        }

        var current = await db.Orders.AsNoTracking().Include(o => o.Lines).Where(o => o.RootOrderId == root && o.ReversalOfId == null)
            .OrderByDescending(o => o.Status == DocumentStatus.Posted).ThenByDescending(o => o.Revision).FirstAsync(ct);
        return (await InfoAsync([current], ct))[0];
    }

    public async Task<IReadOnlyList<PurchaseOrderInfo>> ForVendorAsync(Guid vendorId, bool openOnly = true, CancellationToken ct = default)
    {
        var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
            .Where(o => o.VendorId == vendorId && o.Status == DocumentStatus.Posted && o.ReversalOfId == null).OrderBy(o => o.DocumentDate).ToListAsync(ct);
        var infos = await InfoAsync(orders, ct);
        return openOnly ? infos.Where(i => i.IsOpen).ToList() : infos;
    }

    public async Task RecordConfirmationAsync(OrderConfirmation confirmation, CancellationToken ct = default)
    {
        var order = await db.Orders.AsNoTracking().FirstOrDefaultAsync(o => o.Id == confirmation.OrderId, ct) ?? throw ApiException.NotFound();
        RequestService.EnsureReleased(order);
        db.Confirmations.Add(new OrderVendorConfirmation
        {
            RootOrderId = order.RootOrderId, OrderId = order.Id, ConfirmedDeliveryDate = confirmation.ConfirmedDeliveryDate, VendorReference = PurchasingText.Trim(confirmation.VendorReference, 100),
            Notes = PurchasingText.Trim(confirmation.Notes, 500), Source = PurchasingText.Trim(confirmation.Source, 20) ?? "portal",
        });
        await db.SaveChangesAsync(ct);
        await activity.AddAsync(order.TypeKey, order.Id, "vendorConfirmed", new { date = confirmation.ConfirmedDeliveryDate, confirmation.VendorReference, confirmation.Source }, ct);
    }

    private async Task<IReadOnlyList<PurchaseOrderInfo>> InfoAsync(IReadOnlyList<PurchaseOrder> orders, CancellationToken ct)
    {
        var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.RootLineId).ToList(), ct: ct);
        return orders.Select(o =>
        {
            var lines = o.Lines.OrderBy(l => l.LineNo).Select(l =>
            {
                var p = state.GetValueOrDefault(l.RootLineId) ?? LineProgress.None;
                return new PurchaseOrderLineInfo(l.Id, l.RootLineId, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, l.UnitPrice, l.NetAmount, l.ExpectedDate,
                    l.WarehouseId, p.NetReceived, p.Billed, p.Closed, o.Status == DocumentStatus.Posted ? QuantityChain.Remaining(l.BaseQuantity, p.NetReceived, p.Closed) : 0);
            }).ToList();
            return new PurchaseOrderInfo(o.Id, o.RootOrderId, o.Revision, o.DisplayNumber, o.Number, o.Status, o.DocumentDate, o.CompanyId, o.BranchId, o.VendorId, o.CurrencyCode,
                o.ExchangeRate, o.Total, o.TotalBase, o.ExpectedDate, o.Status == DocumentStatus.Posted && lines.Any(l => l.RemainingBaseQuantity > 0), lines);
        }).ToList();
    }
}
