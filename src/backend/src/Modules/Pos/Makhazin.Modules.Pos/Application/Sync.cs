using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Pos.Application;

// ------------------------------------------------------------------------------------------------
// The sync contract of the PWA (ADR 0015 §5): a batch of items made on the device, each with the client's id.
// ------------------------------------------------------------------------------------------------

/// <summary>A customer made at the till (offline) by name and mobile: the sale names it by this item's client id.</summary>
public sealed record CustomerItem(string Name, string? Mobile = null);

/// <param name="CashierId">The user who opened it (null: the user syncing).</param>
public sealed record ShiftOpenItem(string Number, decimal OpeningFloat, Guid? CashierId = null, string? Notes = null);

/// <summary>
/// A sale line as the till priced it with <c>PricingRules.Resolve</c>: <see cref="UnitPrice"/> is the list price, then the rule discounts, the
/// cashier's manual <see cref="DiscountPercent"/>, a deal's free line (<see cref="IsFree"/>), the scanned barcode and a scale label's weight.
/// </summary>
public sealed record SaleLineItem(Guid ItemId, decimal Quantity, decimal UnitPrice, Guid? UnitId = null, decimal RuleDiscountPercent = 0, decimal RuleDiscountAmount = 0,
    IReadOnlyList<Guid>? DiscountRuleIds = null, decimal? DiscountPercent = null, bool IsFree = false, string? Barcode = null, decimal? ScaleWeight = null,
    string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null, string? Description = null);

/// <summary>A tender (a sale) or a refund (a return): a payment method key of the terminal and the amount handed over (cash before change).</summary>
public sealed record TenderItem(string MethodKey, decimal Amount, string? Reference = null);

/// <summary>A supervisor's approval typed at the till: who and their PIN (checked at the sync; the PIN is never stored).</summary>
public sealed record OverrideItem(Guid SupervisorId, string Pin);

/// <param name="Total">The till's payable (tax included): the change is the tenders less it.</param>
/// <param name="CustomerId">A customer (or a customer item's client id); <see cref="CustomerMobile"/> alone links the customer with that mobile.</param>
/// <param name="VoidedLines">Lines the cashier removed before the tender (the Z report shows them).</param>
public sealed record SaleItem(Guid ShiftId, string Number, DateOnly Date, IReadOnlyList<SaleLineItem> Lines, IReadOnlyList<TenderItem> Tenders, decimal Total,
    bool PricesIncludeTax = true, decimal? DocumentDiscountPercent = null, Guid? CustomerId = null, string? CustomerMobile = null, string? BuyerName = null,
    string? BuyerTaxNumber = null, OverrideItem? Override = null, int VoidedLines = 0, decimal VoidedAmount = 0, string? Notes = null, EReceiptItem? EReceipt = null);

/// <param name="LineNo">The line number on the sale's receipt (the till knows it for a sale it made offline and has not synced yet).</param>
public sealed record ReturnLineItem(int LineNo, decimal Quantity, string? BatchNumber = null, IReadOnlyList<string>? SerialNumbers = null);

/// <param name="Total">The till's refund total: the refunds are moved to the server's credit when they differ.</param>
public sealed record ReturnItem(Guid ShiftId, string Number, DateOnly Date, Guid OriginalReceiptId, IReadOnlyList<ReturnLineItem> Lines, IReadOnlyList<TenderItem> Refunds,
    decimal Total, string? Reason = null, OverrideItem? Override = null, EReceiptItem? EReceipt = null);

public sealed record CashMovementItem(Guid ShiftId, string Number, PosCashDirection Direction, Guid ReasonId, decimal Amount, DateOnly? Date = null, string? Notes = null,
    OverrideItem? Override = null);

public sealed record CountItem(string MethodKey, decimal Counted);

/// <param name="Counts">The count of each tender (the cash one is required; a tender not counted is taken as expected).</param>
/// <param name="ReceiptIds">Every sale and return the till made in the shift, and <paramref name="CashMovementIds"/> its cash movements: the close
/// finishes only when the server has all of them (else it is pending).</param>
public sealed record ShiftCloseItem(Guid ShiftId, IReadOnlyList<CountItem> Counts, IReadOnlyList<Guid>? ReceiptIds = null, IReadOnlyList<Guid>? CashMovementIds = null,
    int VoidedReceipts = 0, decimal VoidedAmount = 0, string? Notes = null);

/// <summary>
/// One item of a sync batch: its kind, the client's id (a sequential GUID made on the device; the document's id), the device's time and
/// sequence, whether it was made offline, and the payload of its kind.
/// </summary>
/// <param name="Offline">Made while disconnected: never refused for a business rule (posted and flagged). An online item (false) is refused
/// with the rule's code so the till can fix it while the customer waits.</param>
public sealed record SyncItem(PosSyncKind Kind, Guid ClientId, DateTimeOffset CreatedAt, long Sequence = 0, bool Offline = true, CustomerItem? Customer = null,
    ShiftOpenItem? ShiftOpen = null, SaleItem? Sale = null, ReturnItem? Return = null, CashMovementItem? CashMovement = null, ShiftCloseItem? ShiftClose = null);

/// <param name="Queue">The queue the till still holds after this batch (D11: the e-receipt deadline alerts are measured from its oldest receipt).</param>
public sealed record SyncRequest(IReadOnlyList<SyncItem> Items, PosQueueStatus? Queue = null);

/// <summary>The outcome of one item, in the order the items were sent. <see cref="Data"/> is the kind's result (see ADR 0015 §5.4).</summary>
public sealed record SyncItemResult(Guid ClientId, PosSyncKind Kind, PosItemStatus Status, string? Code = null, string? Message = null, JsonElement? Details = null,
    IReadOnlyList<string>? Flags = null, JsonElement? Data = null);

/// <param name="Numbers">The device's series after the batch (the till continues from the higher of these and its own).</param>
/// <param name="ChainHead">D11: the device's last e-receipt the server holds (by receipt number), null when none.</param>
public sealed record SyncResponse(DateTimeOffset ServerTime, IReadOnlyList<SyncItemResult> Results, DeviceNumbersDto Numbers, bool Revoked, SnapshotChainHead? ChainHead = null);

// Data of an accepted item.
public sealed record SaleResultData(Guid ReceiptId, string Number, decimal Total, decimal Tax, decimal Paid, decimal Tendered, decimal Change, decimal PaymentAdjustment,
    bool JournalDeferred, EInvoiceStatus EInvoiceStatus, int NegativeStockItems, EReceiptResultData? EReceipt = null);

public sealed record ReturnResultData(Guid ReceiptId, string Number, Guid? CreditNoteId, string? CreditNoteNumber, decimal Total, decimal Tax, decimal Refunded,
    decimal RefundAdjustment, EInvoiceStatus EInvoiceStatus, EReceiptResultData? EReceipt = null);

public sealed record ShiftOpenResultData(Guid ShiftId, string Number, PosGlMode GlMode, decimal OpeningFloat);

public sealed record ShiftCloseResultData(Guid ShiftId, string Number, PosShiftStatus Status, decimal? CashExpected, decimal? CashCounted, decimal? CashVariance,
    IReadOnlyList<Guid> Missing);

public sealed record CashMovementResultData(Guid Id, string Number, bool Posted);

public sealed record CustomerResultData(Guid CustomerId, string Code, string NameAr, bool Existing);

/// <summary>What a processor of one item works with: the item, its device, terminal, company and settings, and the flags it collects.</summary>
public sealed record ItemContext(SyncItem Item, Device Device, Terminal Terminal, CompanyInfo Company, PosSettings Settings, List<string> Flags)
{
    public bool Offline => Item.Offline;

    /// <summary>A business rule: refuses an online item, flags an offline one.</summary>
    public void Rule(string flag, string code, object? details = null, int status = 409)
    {
        if (!Offline)
        {
            throw new ApiException(status, code, details: details);
        }

        Flags.Add(flag);
    }
}

/// <summary>
/// The sync of a batch (ADR 0015 §5): the items are put in their processing order (<see cref="SyncOrdering"/>) and each is processed alone, in
/// a scope and a tenant transaction of its own, so one failure never touches another; the results come back in the order sent.
/// </summary>
public sealed class SyncService(
    IServiceScopeFactory scopes,
    ITenantContext tenant,
    TimeProvider time,
    ILogger<SyncService> logger)
{
    public const int MaxItems = 500;

    public async Task<SyncResponse> SyncAsync(DeviceContext device, SyncRequest request, CancellationToken ct)
    {
        if (request.Items is not { Count: > 0 })
        {
            await using var scope = scopes.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenant.Tenant);
            var db = scope.ServiceProvider.GetRequiredService<PosDbContext>();
            if (request.Queue is { } queue)
            {
                await EReceiptProcessor.QueueAsync(db, device.Device.Id, queue, time.GetUtcNow(), null, null, ct);
            }

            return new SyncResponse(time.GetUtcNow(), [], DeviceService.Numbers(device.Device), device.Device.IsRevoked,
                await EReceiptProcessor.ChainHeadAsync(db, device.Device.Id, ct));
        }

        if (request.Items.Count > MaxItems)
        {
            throw ApiException.BadRequest(PosErrorCodes.BatchTooLarge, details: new { max = MaxItems });
        }

        var order = SyncOrdering.Order(request.Items.Select((item, index) => new SyncItemRef(index, item.Kind, ShiftOf(item), item.CreatedAt, item.Sequence)).ToList());
        var results = new SyncItemResult[request.Items.Count];
        foreach (var index in order)
        {
            var item = request.Items[index];
            await using var scope = scopes.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenant.Tenant);
            var result = await scope.ServiceProvider.GetRequiredService<PosItemProcessor>().ProcessAsync(device.Device.Id, item, ct);
            if (result.Status is PosItemStatus.Rejected or PosItemStatus.Refused or PosItemStatus.Failed)
            {
                await RecordOutcomeAsync(device, item, result, ct);
            }

            results[index] = result;
        }

        await using (var scope = scopes.CreateAsyncScope())
        {
            scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenant.Tenant);
            var db = scope.ServiceProvider.GetRequiredService<PosDbContext>();
            await DeviceCounters.SyncedAsync(db, device.Device.Id, time.GetUtcNow(), ct);
            if (request.Queue is { } queue)
            {
                await EReceiptProcessor.QueueAsync(db, device.Device.Id, queue, time.GetUtcNow(), null, null, ct);
            }

            var fresh = await db.Devices.AsNoTracking().FirstAsync(d => d.Id == device.Device.Id, ct);
            return new SyncResponse(time.GetUtcNow(), results, DeviceService.Numbers(fresh), fresh.IsRevoked, await EReceiptProcessor.ChainHeadAsync(db, device.Device.Id, ct));
        }
    }

    public static Guid? ShiftOf(SyncItem item) => item.Kind switch
    {
        PosSyncKind.ShiftOpen => item.ClientId,
        PosSyncKind.Sale => item.Sale?.ShiftId,
        PosSyncKind.Return => item.Return?.ShiftId,
        PosSyncKind.CashMovement => item.CashMovement?.ShiftId,
        PosSyncKind.ShiftClose => item.ShiftClose?.ShiftId,
        _ => null,
    };

    /// <summary>A refused, rejected or failed item is logged (never over an accepted one), and a failure alerts the branch's supervisors once.</summary>
    private async Task RecordOutcomeAsync(DeviceContext device, SyncItem item, SyncItemResult result, CancellationToken ct)
    {
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenant.Tenant);
            var db = scope.ServiceProvider.GetRequiredService<PosDbContext>();
            var now = time.GetUtcNow();
            var record = await db.SyncRecords.FirstOrDefaultAsync(r => r.ClientId == item.ClientId, ct);
            if (record is { Status: PosItemStatus.Accepted or PosItemStatus.Pending })
            {
                return;
            }

            var first = record is null || record.Status != PosItemStatus.Failed;
            if (record is null)
            {
                record = new SyncRecord { ClientId = item.ClientId, FirstReceivedAt = now };
                db.SyncRecords.Add(record);
            }

            record.Kind = item.Kind;
            record.DeviceId = device.Device.Id;
            record.ShiftId = ShiftOf(item);
            record.Hash = "";
            record.Status = result.Status;
            record.Code = PosText.Trim(result.Code, 60);
            record.Result = JsonSerializer.Serialize(result, PosJson.Options);
            record.Attempts++;
            record.Offline = item.Offline;
            record.LastReceivedAt = now;
            record.ReceivedBy = scope.ServiceProvider.GetRequiredService<ICurrentUser>().UserId;
            await db.SaveChangesAsync(ct);
            if (result.Status == PosItemStatus.Failed && first)
            {
                await scope.ServiceProvider.GetRequiredService<PosAlerts>().SyncFailedAsync(device, item, result.Code ?? PosErrorCodes.SyncFailed, ct);
            }
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logger.LogWarning(e, "Could not log the POS sync outcome of {ClientId}", item.ClientId);
        }
    }
}

/// <summary>
/// One sync item in its own scope and transaction (ADR 0015 §5.3): an application lock on its client id (the same batch sent twice at once
/// waits, then replays), the sync log (same content: the stored result, nothing posted again; other content under the same id: rejected), the
/// device's revocation against the item's time, then the kind's processor. A business rule refuses an online item and flags an offline one.
/// </summary>
public sealed class PosItemProcessor(
    PosDbContext db,
    TenantDatabase database,
    PosSettingsService settings,
    IOrganizationDirectory organization,
    SaleProcessor sales,
    ShiftService shifts,
    IQuickCustomers customers,
    ICurrentUser user,
    TimeProvider time,
    ILogger<PosItemProcessor> logger)
{
    public async Task<SyncItemResult> ProcessAsync(Guid deviceId, SyncItem item, CancellationToken ct)
    {
        try
        {
            var payload = Payload(item) ?? throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { kind = item.Kind.ToString(), missing = "payload" });
            if (item.ClientId == Guid.Empty)
            {
                throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { missing = "clientId" });
            }

            var hash = PosText.Hash(item.Kind, new { item.ClientId, item.CreatedAt, payload });
            return await database.InTransactionAsync(async () =>
            {
                await PosLocks.AcquireAsync(db, $"pos.item:{item.ClientId:N}", ct);
                var now = time.GetUtcNow();
                var record = await db.SyncRecords.FirstOrDefaultAsync(r => r.ClientId == item.ClientId, ct);
                if (record is { Status: PosItemStatus.Accepted or PosItemStatus.Pending })
                {
                    if (record.Hash != hash || record.Kind != item.Kind)
                    {
                        throw ApiException.Conflict(PosErrorCodes.ClientIdConflict, details: new { kind = record.Kind.ToString() });
                    }

                    record.Attempts++;
                    record.LastReceivedAt = now;
                    var stored = JsonSerializer.Deserialize<SyncItemResult>(record.Result!, PosJson.Options)!;
                    if (record.Status == PosItemStatus.Pending && item.ShiftClose is { } pending)
                    {
                        // A pending close sent again: it may finish now that its items arrived.
                        var again = await shifts.CloseStatusAsync(item, pending.ShiftId, ct);
                        record.Status = again.Status;
                        record.Result = JsonSerializer.Serialize(again, PosJson.Options);
                        await db.SaveChangesAsync(ct);
                        return again with { Status = again.Status == PosItemStatus.Accepted ? PosItemStatus.Duplicate : again.Status };
                    }

                    await db.SaveChangesAsync(ct);
                    return stored with { Status = PosItemStatus.Duplicate };
                }

                var device = await db.Devices.FirstOrDefaultAsync(d => d.Id == deviceId, ct) ?? throw new ApiException(403, PosErrorCodes.DeviceNotFound);
                var flags = new List<string>();
                if (device.IsRevoked)
                {
                    if (item.CreatedAt > (device.AcceptUntil ?? device.RevokedAt))
                    {
                        throw new ApiException(403, PosErrorCodes.DeviceRevoked, details: new { device.RevokedAt, device.AcceptUntil });
                    }

                    flags.Add(PosFlags.DeviceRevoked);
                }

                var terminal = await db.Terminals.Include(t => t.PaymentMethods).IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(t => t.Id == device.TerminalId, ct);
                var company = await organization.FindCompanyAsync(terminal.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
                var x = new ItemContext(item, device, terminal, company, await settings.GetAsync(company.Id, ct), flags);
                var result = item.Kind switch
                {
                    PosSyncKind.Customer => await CustomerAsync(x, item.Customer!, ct),
                    PosSyncKind.ShiftOpen => await shifts.OpenAsync(x, item.ShiftOpen!, ct),
                    PosSyncKind.Sale => await sales.SaleAsync(x, item.Sale!, ct),
                    PosSyncKind.Return => await sales.ReturnAsync(x, item.Return!, ct),
                    PosSyncKind.CashMovement => await shifts.CashMovementAsync(x, item.CashMovement!, ct),
                    PosSyncKind.ShiftClose => await shifts.CloseAsync(x, item.ShiftClose!, ct),
                    _ => throw ApiException.BadRequest(PosErrorCodes.Malformed),
                };

                if (record is null)
                {
                    record = new SyncRecord { ClientId = item.ClientId, FirstReceivedAt = now };
                    db.SyncRecords.Add(record);
                }

                record.Kind = item.Kind;
                record.DeviceId = device.Id;
                record.ShiftId = SyncService.ShiftOf(item);
                record.Hash = hash;
                record.Status = result.Status;
                record.Code = result.Code;
                record.Result = JsonSerializer.Serialize(result, PosJson.Options);
                record.Attempts++;
                record.Offline = item.Offline;
                record.LastReceivedAt = now;
                record.ReceivedBy = user.UserId;
                await db.SaveChangesAsync(ct);

                // A late item of a shift whose close waits for it may finish the close.
                if (item.Kind is PosSyncKind.Sale or PosSyncKind.Return or PosSyncKind.CashMovement && SyncService.ShiftOf(item) is { } shiftId)
                {
                    await shifts.TryFinishAsync(shiftId, ct);
                }

                return result;
            }, ct: ct);
        }
        catch (ApiException e)
        {
            return Refused(item, e);
        }
        catch (Exception e) when (e is DbUpdateException or System.Data.Common.DbException && !ct.IsCancellationRequested)
        {
            // A deadlock victim, a lock or command timeout, a constraint raced by another batch: nothing of the item was kept; it is sent again.
            logger.LogWarning(e, "POS sync item {ClientId} failed to save", item.ClientId);
            return new SyncItemResult(item.ClientId, item.Kind, PosItemStatus.Failed, PosErrorCodes.SyncFailed, "The item could not be saved; send it again.");
        }
    }

    private static SyncItemResult Refused(SyncItem item, ApiException e)
    {
        var details = e.Details is null && e.Errors is null ? (JsonElement?)null : JsonSerializer.SerializeToElement(e.Details ?? e.Errors, PosJson.Options);
        return new SyncItemResult(item.ClientId, item.Kind, SyncConflicts.Classify(e.Code, item.Offline), e.Code, e.Message, details);
    }

    private static object? Payload(SyncItem item) => item.Kind switch
    {
        PosSyncKind.Customer => item.Customer,
        PosSyncKind.ShiftOpen => item.ShiftOpen,
        PosSyncKind.Sale => item.Sale,
        PosSyncKind.Return => item.Return,
        PosSyncKind.CashMovement => item.CashMovement,
        PosSyncKind.ShiftClose => item.ShiftClose,
        _ => null,
    };

    /// <summary>A customer made at the till: created (or the customer that already has the mobile), by the item's client id.</summary>
    private async Task<SyncItemResult> CustomerAsync(ItemContext x, CustomerItem c, CancellationToken ct)
    {
        var name = PosText.Trim(c.Name, 200) ?? throw ApiException.BadRequest(PosErrorCodes.Malformed, details: new { missing = "name" });
        var info = await customers.CreateAsync(new QuickCustomerRequest(x.Item.ClientId, name, PosText.Trim(c.Mobile, 30), x.Company.Country), ct);
        return Accepted(x, new CustomerResultData(info.Id, info.Code, info.NameAr, info.Id != x.Item.ClientId));
    }

    public static SyncItemResult Accepted(ItemContext x, object data, PosItemStatus status = PosItemStatus.Accepted) =>
        new(x.Item.ClientId, x.Item.Kind, status, Flags: x.Flags.Distinct(StringComparer.Ordinal).ToList(), Data: JsonSerializer.SerializeToElement(data, PosJson.Options));
}
