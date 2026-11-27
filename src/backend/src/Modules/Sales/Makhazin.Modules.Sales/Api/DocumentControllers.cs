using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Application;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Sales.Api;

public sealed class SaveSalesBodyValidator : AbstractValidator<SaveSalesBody>
{
    public SaveSalesBodyValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= SalesDocumentPricer.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.Quantity).GreaterThan(0);
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
        RuleFor(x => x.CustomerReference).MaximumLength(100);
        RuleFor(x => x.Description).MaximumLength(500);
    }
}

/// <summary>A priced line, with what the reader may see: the cost and margin of an invoice line need their permissions.</summary>
public sealed record SalesLineDto(
    Guid Id,
    int LineNo,
    Guid? ItemId,
    string? Description,
    Guid? UnitId,
    decimal Quantity,
    decimal BaseQuantity,
    decimal UnitPrice,
    decimal? ListPrice,
    PriceSource PriceSource,
    Guid? PriceListId,
    decimal? MinimumPrice,
    decimal RuleDiscountPercent,
    decimal RuleDiscountAmount,
    IReadOnlyList<Guid> DiscountRuleIds,
    decimal? DiscountPercent,
    decimal ManualDiscountPercent,
    bool IsFree,
    Guid? FreeOfLineId,
    Guid? TaxCategoryId,
    IReadOnlyList<Guid>? TaxCodeIds,
    bool IsStock,
    Guid? WarehouseId,
    Guid? CostCenterId,
    decimal DiscountAmount,
    decimal NetAmount,
    decimal TaxAmount,
    decimal WithholdingAmount,
    decimal LineTotal,
    decimal EtaSalesTotal,
    decimal EtaDiscount,
    decimal EtaNetTotal,
    decimal EtaTotal,
    bool BelowMinimum)
{
    public Guid? QuotationLineId { get; init; }
    public Guid? OrderLineId { get; init; }
    public Guid? DeliveryLineId { get; init; }
    public DateOnly? ExpectedDate { get; init; }
    public string? BatchNumber { get; init; }
    public IReadOnlyList<string>? SerialNumbers { get; init; }

    [SensitiveField(Permissions.Sensitive.ViewCost)]
    public decimal? CostBase { get; init; }

    [SensitiveField(Permissions.Sensitive.ViewMargin)]
    public decimal? MarginBase { get; init; }

    public OrderLineProgressDto? Progress { get; init; }
    public InvoiceLineProgress? Returns { get; init; }

    public static SalesLineDto From(PricedLine l) => new(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, l.UnitPrice, l.ListPrice, l.PriceSource,
        l.PriceListId, l.MinimumPrice, l.RuleDiscountPercent, l.RuleDiscountAmount,
        (l.DiscountRuleIds ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries).Select(Guid.Parse).ToList(), l.DiscountPercent, l.ManualDiscountPercent, l.IsFree,
        l.FreeOfLineId, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds), l.IsStock, l.WarehouseId, l.CostCenterId, l.DiscountAmount, l.NetAmount, l.TaxAmount,
        l.WithholdingAmount, l.LineTotal, l.EtaSalesTotal, l.EtaDiscount, l.EtaNetTotal, l.EtaTotal, l.BelowMinimum);
}

public sealed record QuotationResponseDto(bool Accepted, string Name, string? Comment, string? IpAddress, string? UserAgent, DateTimeOffset RespondedAt, string Source,
    Guid? ShareLinkId);

public sealed record PaymentDto(int LineNo, Guid TreasuryAccountId, PaymentMethod Method, decimal Amount, string? Reference);

/// <summary>A quotation, order or invoice: the header, the totals, the exceptions and the credit check, the lines; the fields of its type below.</summary>
public sealed record SalesDocumentDto(
    Guid Id,
    string TypeKey,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    Guid? CustomerId,
    Guid? PartnerGroupId,
    Guid? SalesRepId,
    Guid? PriceListId,
    Guid? PaymentTermId,
    Guid? WarehouseId,
    string CurrencyCode,
    decimal ExchangeRate,
    bool PricesIncludeTax,
    decimal? DocumentDiscountPercent,
    string? CustomerReference,
    string? Description,
    string? Reference,
    string? Notes,
    decimal GrossTotal,
    decimal DiscountTotal,
    decimal NetTotal,
    decimal TaxTotal,
    decimal WithholdingTotal,
    decimal Total,
    decimal Payable,
    decimal TotalBase,
    decimal MaxManualDiscountPercent,
    bool DiscountAboveLimit,
    bool BelowMinimum,
    bool ApprovalRequired,
    CreditStatus CreditStatus,
    decimal? CreditExposureBase,
    decimal? CreditLimitBase,
    int CreditOverdueDays,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    IReadOnlyList<SalesLineDto> Lines,
    string RowVersion)
{
    public DateOnly? ValidUntil { get; init; }
    public int? Revision { get; init; }
    public Guid? RootQuotationId { get; init; }
    public Guid? RevisionOfId { get; init; }
    public QuotationResponseDto? Response { get; init; }
    public Guid? QuotationId { get; init; }
    public DateOnly? ExpectedDate { get; init; }
    public bool? IsOpen { get; init; }
    public InvoiceKind? Kind { get; init; }
    public Guid? OrderId { get; init; }
    public DateOnly? DueDate { get; init; }
    public TaxDocumentKind? TaxKind { get; init; }
    public string? BuyerName { get; init; }
    public string? BuyerTaxNumber { get; init; }
    public DateTimeOffset? IssuedAt { get; init; }
    public string? DeviceId { get; init; }
    public string? ClientReference { get; init; }
    public decimal? PaidAmount { get; init; }
    public IReadOnlyList<PaymentDto>? Payments { get; init; }
    public EInvoiceStatus? EInvoiceStatus { get; init; }

    /// <summary>A posted invoice of a customer: what is still open on it in the customer's ledger (document currency).</summary>
    public decimal? RemainingAmount { get; init; }

    /// <summary>A posted invoice of a customer: what its posted credit notes took off it (document currency).</summary>
    public decimal? CreditedAmount { get; init; }

    /// <summary>A posted invoice of a customer: what was paid on it, on the spot or collected later (payable − credited − remaining).</summary>
    public decimal? CollectedAmount { get; init; }

    [SensitiveField(Permissions.Sensitive.ViewCost)]
    public decimal? CostTotalBase { get; init; }

    [SensitiveField(Permissions.Sensitive.ViewMargin)]
    public decimal? MarginBase { get; init; }

    public static SalesDocumentDto From(PricedDocument d, IReadOnlyList<SalesLineDto> lines) => new(d.Id, d.TypeKey, d.Number, d.DraftReference, d.Status, d.DocumentDate,
        d.CompanyId, d.BranchId, d.CustomerId, d.PartnerGroupId, d.SalesRepId, d.PriceListId, d.PaymentTermId, d.WarehouseId, d.CurrencyCode, d.ExchangeRate,
        d.PricesIncludeTax, d.DocumentDiscountPercent, d.CustomerReference, d.Description, d.Reference, d.Notes, d.GrossTotal, d.DiscountTotal, d.NetTotal, d.TaxTotal,
        d.WithholdingTotal, d.Total, d.Payable, d.TotalBase, d.MaxManualDiscountPercent, d.DiscountAboveLimit, d.BelowMinimum, d.ApprovalRequired, d.CreditStatus,
        d.CreditExposureBase, d.CreditLimitBase, d.CreditOverdueDays, d.ReversalOfId, d.ReversedById, d.CancellationReason, lines, Convert.ToBase64String(d.RowVersion));
}

internal static class Drafts
{
    public static void Check<T>(DbContext db, T doc, string? rowVersion) where T : Document
    {
        if (!string.IsNullOrEmpty(rowVersion))
        {
            db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(rowVersion);
        }
    }
}

/// <summary>
/// Quotations (SPEC §7 step 1): priced drafts submitted, approved and released through <c>/api/documents/sa.quotation/{id}/submit|approve|post</c>;
/// sent by email (<c>/api/print/sa.quotation/{id}/email</c>) or as an approval share link (<c>/api/share-links</c>, purpose Approval) the customer
/// accepts or rejects; revised; copied into orders.
/// </summary>
[ApiController]
[Route("api/sales/quotations")]
public sealed class QuotationsController(SalesDbContext db, SalesAccess access, QuotationService quotations, OrderService orders, IDocumentNumbering numbering,
    IDocumentLinks links, TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(SalesModule.Quotations, PermissionAction.Create)]
    public async Task<SalesDocumentDto> Create(SaveSalesBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new SalesQuotation { TypeKey = SalesDocumentTypes.Quotation };
            await quotations.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Quotations.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Quotations, PermissionAction.View)]
    public Task<SalesDocumentDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Quotations, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Update(Guid id, SaveSalesBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            await quotations.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A revision draft of a released quotation (<c>-R{n}</c>): edit, submit and post it to supersede this version.</summary>
    [HttpPost("{id:guid}/revise")]
    [HasPermission(SalesModule.Quotations, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Revise(Guid id, CancellationToken ct)
    {
        var revision = await database.InTransactionAsync(async () =>
        {
            var r = await quotations.ReviseAsync(await TrackedAsync(id, ct), ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return await GetAsync(revision.Id, ct);
    }

    /// <summary>The customer's answer recorded by a user (by phone or email): an expired quotation cannot be accepted.</summary>
    [HttpPost("{id:guid}/response")]
    [HasPermission(SalesModule.Quotations, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Respond(Guid id, QuotationResponseBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            await quotations.RecordResponseAsync(await TrackedAsync(id, ct), body.Accepted, body.Name, body.Comment, null, null, null, "user", ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>An order draft from the released quotation (Copy From): what remains of its lines at the quoted prices.</summary>
    [HttpPost("{id:guid}/order")]
    [HasPermission(SalesModule.Orders, PermissionAction.Create)]
    public async Task<object> ToOrder(Guid id, OrderFromQuotationBody body, CancellationToken ct)
    {
        var quotation = await FindAsync(id, ct);
        var order = await database.InTransactionAsync(async () =>
        {
            var o = await orders.FromQuotationAsync(quotation, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return o;
        }, ct: ct);
        return new { id = order.Id, draftReference = order.DraftReference, lines = order.Lines.Count };
    }

    private async Task<SalesQuotation> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Quotations.Include(d => d.Lines), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<SalesQuotation> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Quotations.AsNoTracking().Include(d => d.Lines), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
        ?? throw ApiException.NotFound();

    private async Task<SalesDocumentDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var r = await quotations.ResponseAsync(d.Id, ct);
        return SalesDocumentDto.From(d, d.Lines.OrderBy(l => l.LineNo).Select(SalesLineDto.From).ToList()) with
        {
            ValidUntil = d.ValidUntil, Revision = d.Revision, RootQuotationId = d.RootQuotationId, RevisionOfId = d.RevisionOfId,
            Response = r is null ? null : new QuotationResponseDto(r.Accepted, r.Name, r.Comment, r.IpAddress, r.UserAgent, r.RespondedAt, r.Source, r.ShareLinkId),
        };
    }
}

/// <summary>
/// Sales orders (SPEC §7 step 2): priced drafts, credit-checked and approved through <c>/api/documents/sa.order/{id}/submit|approve|post</c>
/// (posting releases them and reserves their stock lines); reopened, closed short, copied into deliveries and invoices.
/// </summary>
[ApiController]
[Route("api/sales/orders")]
public sealed class SalesOrdersController(
    SalesDbContext db,
    SalesAccess access,
    OrderService orders,
    DeliveryService deliveries,
    InvoiceService invoices,
    CreditService credit,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(SalesModule.Orders, PermissionAction.Create)]
    public async Task<SalesDocumentDto> Create(SaveSalesBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new SalesOrder { TypeKey = SalesDocumentTypes.Order };
            await orders.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Orders.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Orders, PermissionAction.View)]
    public Task<SalesDocumentDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Orders, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Update(Guid id, SaveSalesBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            await orders.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>The customer's credit position for this order now (balance, released orders, this order; days overdue) against its limits.</summary>
    [HttpGet("{id:guid}/credit")]
    [HasPermission(SalesModule.Orders, PermissionAction.View)]
    public async Task<CreditCheckResult?> Credit(Guid id, CancellationToken ct) => (await credit.EvaluateAsync(await FindAsync(id, ct), ct)).Result;

    [HttpPost("{id:guid}/reopen")]
    [HasPermission(SalesModule.Orders, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Reopen(Guid id, CancellationToken ct)
    {
        await database.InTransactionAsync(async () => await orders.ReopenAsync(await TrackedAsync(id, ct), ct), ct);
        return await GetAsync(id, ct);
    }

    [HttpPost("{id:guid}/close")]
    [HasPermission(SalesModule.Orders, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Close(Guid id, CloseOrderBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () => await orders.CloseAsync(await TrackedAsync(id, ct), body, ct), ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A delivery draft from the released order (Copy From): its stock lines of one warehouse with what remains to deliver.</summary>
    [HttpPost("{id:guid}/delivery")]
    [HasPermission(SalesModule.Deliveries, PermissionAction.Create)]
    public async Task<object> Deliver(Guid id, DeliveryFromOrderBody body, CancellationToken ct)
    {
        var order = await FindAsync(id, ct, scoped: false);
        await access.EnsureBranchAsync(order.BranchId, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = await deliveries.FromOrderAsync(order, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    /// <summary>An invoice draft from the released order: its services (and stock lines when the company invoices before delivery).</summary>
    [HttpPost("{id:guid}/invoice")]
    [HasPermission(SalesModule.Invoices, PermissionAction.Create)]
    public async Task<object> Invoice(Guid id, InvoiceFromOrderBody body, CancellationToken ct)
    {
        var order = await FindAsync(id, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var i = await invoices.FromOrderAsync(order, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return i;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    private async Task<SalesOrder> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Orders.Include(d => d.Lines), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    /// <summary>The order in the user's scope (a storekeeper copying a delivery is held to branches only: they do not see customers).</summary>
    private async Task<SalesOrder> FindAsync(Guid id, CancellationToken ct, bool scoped = true) =>
        await (scoped ? await access.FilterAsync(db.Orders.AsNoTracking().Include(d => d.Lines), d => d.CustomerId, ct) : db.Orders.AsNoTracking().Include(d => d.Lines))
            .FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<SalesDocumentDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var progress = await orders.ProgressAsync(d, ct);
        return SalesDocumentDto.From(d, d.Lines.OrderBy(l => l.LineNo).Select(l => SalesLineDto.From(l) with
        {
            QuotationLineId = l.QuotationLineId, ExpectedDate = l.ExpectedDate, Progress = progress[l.Id],
        }).ToList()) with
        {
            QuotationId = d.QuotationId, ExpectedDate = d.ExpectedDate,
            IsOpen = d.Status == DocumentStatus.Posted && progress.Values.Any(p => p.RemainingToDeliver > 0 || p.RemainingToInvoice > 0),
        };
    }
}

public sealed record DeliveryLotDto(string? BatchNumber, DateOnly? ExpiryDate, IReadOnlyList<string> SerialNumbers, decimal BaseQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase);

public sealed record DeliveryLineDto(Guid Id, int LineNo, Guid OrderLineId, Guid ItemId, Guid? UnitId, string? Description, decimal Quantity, decimal BaseQuantity,
    string? BatchNumber, IReadOnlyList<string> SerialNumbers, Guid? LocationId, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase,
    IReadOnlyList<DeliveryLotDto> Lots);

/// <summary>A delivery note: no prices (the storekeeper's document), the cost only with <c>sensitive.viewCost</c>.</summary>
public sealed record DeliveryDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid CustomerId,
    Guid? SalesRepId, Guid OrderId, Guid WarehouseId, Guid? FlowId, int FlowSteps, string? ShippingAddress, string? Carrier, string? Description, string? Reference,
    string? Notes, decimal TotalQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCostBase, Guid? ReversalOfId, Guid? ReversedById,
    IReadOnlyList<DeliveryLineDto> Lines, string RowVersion);

/// <summary>An order line waiting to be delivered from a warehouse (no prices): what the storekeeper picks.</summary>
public sealed record PendingDeliveryDto(Guid OrderId, string OrderNumber, DateOnly OrderDate, Guid CustomerId, Guid LineId, int LineNo, Guid ItemId, Guid? UnitId,
    decimal Ordered, decimal Delivered, decimal Remaining, DateOnly? ExpectedDate, decimal Reserved);

/// <summary>
/// Deliveries (SPEC §7 step 3): copied from orders (<c>/api/sales/orders/{id}/delivery</c>), edited, then posted through
/// <c>/api/documents/sa.delivery/{id}/post</c> (one step) or sent to a 2/3-step warehouse with <c>start-flow</c> (the flow posts it when it ships).
/// </summary>
[ApiController]
[Route("api/sales/deliveries")]
public sealed class DeliveriesController(SalesDbContext db, SalesAccess access, DeliveryService deliveries, SalesProgress progress, IStockCommitments commitments,
    TenantDatabase database) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Deliveries, PermissionAction.View)]
    public Task<DeliveryDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Deliveries, PermissionAction.Edit)]
    public async Task<DeliveryDto> Update(Guid id, SaveDeliveryBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            var order = await db.Orders.AsNoTracking().Include(o => o.Lines).FirstAsync(o => o.Id == doc.OrderId, ct);
            await deliveries.ApplyAsync(doc, order, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>Sends the draft to its 2- or 3-step warehouse: pick (FEFO), pack and ship through <c>/api/inventory/flows/{flowId}/steps</c>.</summary>
    [HttpPost("{id:guid}/start-flow")]
    [HasPermission(SalesModule.Deliveries, PermissionAction.Edit)]
    public async Task<FlowInfo> StartFlow(Guid id, CancellationToken ct) =>
        await database.InTransactionAsync(async () => await deliveries.StartFlowAsync(await TrackedAsync(id, ct), ct), ct: ct);

    /// <summary>Order lines waiting to be delivered (no prices), for the storekeeper: released orders of the user's branches, optionally one warehouse.</summary>
    [HttpGet("pending")]
    [HasPermission(SalesModule.Deliveries, PermissionAction.View)]
    public async Task<IReadOnlyList<PendingDeliveryDto>> Pending([FromQuery] Guid? warehouseId, CancellationToken ct)
    {
        var scope = await access.ScopeAsync(ct);
        var orders = await db.Orders.AsNoTracking().Include(o => o.Lines)
            .Where(o => o.Status == DocumentStatus.Posted && o.ReversalOfId == null && o.Lines.Any(l => l.IsStock && (warehouseId == null || l.WarehouseId == warehouseId)))
            .OrderBy(o => o.ExpectedDate).ThenBy(o => o.DocumentDate).Take(500).ToListAsync(ct);
        orders = orders.Where(o => scope.Allows(o.BranchId)).ToList();
        var state = await progress.OrderLinesAsync(orders.SelectMany(o => o.Lines).Select(l => l.Id).ToList(), postedOnly: false, ct: ct);
        var result = new List<PendingDeliveryDto>();
        foreach (var order in orders)
        {
            var reserved = (await commitments.ForSourceAsync(SalesDocumentTypes.Order, order.Id, ct)).Where(c => c.Status == CommitmentStatus.Open)
                .ToDictionary(c => c.SourceLineKey, c => c.Quantity - c.Consumed);
            foreach (var l in order.Lines.Where(l => l.IsStock && l.ItemId is not null && (warehouseId == null || l.WarehouseId == warehouseId)).OrderBy(l => l.LineNo))
            {
                var p = state.GetValueOrDefault(l.Id) ?? OrderLineProgress.None;
                var remaining = l.BaseQuantity - p.Delivered - p.Closed;
                if (remaining > 0)
                {
                    result.Add(new PendingDeliveryDto(order.Id, order.Number!, order.DocumentDate, order.CustomerId!.Value, l.Id, l.LineNo, l.ItemId!.Value, l.UnitId, l.BaseQuantity,
                        p.Delivered, remaining, l.ExpectedDate ?? order.ExpectedDate, reserved.GetValueOrDefault(l.Id.ToString())));
                }
            }
        }

        return result;
    }

    private async Task<Delivery> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Deliveries.Include(d => d.Lines).Include(d => d.Lots), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
        ?? throw ApiException.NotFound();

    private async Task<DeliveryDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Deliveries.AsNoTracking().Include(x => x.Lines).Include(x => x.Lots), x => x.CustomerId, ct))
                    .FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        return new DeliveryDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.CustomerId, d.SalesRepId, d.OrderId, d.WarehouseId, d.FlowId,
            d.FlowSteps, d.ShippingAddress, d.Carrier, d.Description, d.Reference, d.Notes, d.TotalQuantity, d.TotalCostBase, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new DeliveryLineDto(l.Id, l.LineNo, l.OrderLineId, l.ItemId, l.UnitId, l.Description, l.Quantity, l.BaseQuantity,
                l.BatchNumber, l.Serials, l.LocationId, l.CostBase,
                d.Lots.Where(x => x.LineId == l.Id).Select(x => new DeliveryLotDto(x.BatchNumber, x.ExpiryDate, DocumentLines.Split(x.SerialNumbers), x.BaseQuantity, x.CostBase))
                    .ToList())).ToList(), Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>What the readiness check finds for the company's e-invoicing authority, and the document's state.</summary>
public sealed record EInvoiceDto(EInvoiceStatus? Status, string? Authority, string? AuthorityId, string? Message, EInvoiceReadinessResult Readiness);

/// <summary>
/// Sales invoices (SPEC §7 step 4): typed (services; direct with <c>direct = true</c>: warehouse lines and payments), copied from deliveries or
/// orders; approved and posted through <c>/api/documents/sa.invoice/{id}/submit|approve|post</c>; printed as a tax invoice
/// (<c>/api/print/sa.invoice/{id}</c>) and emailed; returned (<c>{id}/return</c>).
/// </summary>
[ApiController]
[Route("api/sales/invoices")]
public sealed class SalesInvoicesController(
    SalesDbContext db,
    SalesAccess access,
    InvoiceService invoices,
    ReturnService returns,
    SalesProgress progress,
    SalesEInvoicing einvoicing,
    IEInvoiceReadiness readiness,
    IPartnerLedger ledger,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(SalesModule.Invoices, PermissionAction.Create)]
    public async Task<SalesDocumentDto> Create(SaveSalesBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new SalesInvoice { TypeKey = SalesDocumentTypes.Invoice };
            await invoices.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Invoices.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Invoices, PermissionAction.View)]
    public Task<SalesDocumentDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Invoices, PermissionAction.Edit)]
    public async Task<SalesDocumentDto> Update(Guid id, SaveSalesBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            await invoices.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>An invoice draft from posted deliveries of one customer: what is not invoiced of their lines, at the order's prices.</summary>
    [HttpPost("from-deliveries")]
    [HasPermission(SalesModule.Invoices, PermissionAction.Create)]
    public async Task<object> FromDeliveries(InvoiceFromDeliveriesBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var i = await invoices.FromDeliveriesAsync(body, access, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return i;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    /// <summary>A return draft from the posted invoice (Copy From): its stock lines with what was not returned.</summary>
    [HttpPost("{id:guid}/return")]
    [HasPermission(SalesModule.Returns, PermissionAction.Create)]
    public async Task<object> Return(Guid id, ReturnFromInvoiceBody body, CancellationToken ct)
    {
        var invoice = await FindAsync(id, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var r = await returns.FromInvoiceAsync(invoice, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    /// <summary>The e-invoice: its state (posted) and what the company's authority still needs (seller, buyer, item and unit codes).</summary>
    [HttpGet("{id:guid}/einvoice")]
    [HasPermission(SalesModule.Invoices, PermissionAction.View)]
    public async Task<EInvoiceDto> EInvoice(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == d.Id, ct);
        var check = await readiness.CheckAsync(new EInvoiceReadinessRequest
        {
            CompanyId = d.CompanyId, BranchId = d.BranchId, Kind = d.TaxKind, PartnerId = d.CustomerId, TotalBase = d.TotalBase,
            Buyer = d.CustomerId is null ? InvoicePosting.Buyer(d, "EG") : null, Lines = await einvoicing.ReadinessLinesAsync(d.CompanyId, InvoicePosting.View(d.Lines), ct),
        }, ct);
        return new EInvoiceDto(state?.Status, state?.Authority, state?.AuthorityId, state?.Message, check);
    }

    private async Task<SalesInvoice> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Invoices.Include(d => d.Lines).Include(d => d.Payments), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
        ?? throw ApiException.NotFound();

    private async Task<SalesInvoice> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Invoices.AsNoTracking().Include(d => d.Lines).Include(d => d.Payments), d => d.CustomerId, ct))
            .FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<SalesDocumentDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == d.Id, ct);
        var returned = d.Status == DocumentStatus.Posted ? await progress.InvoiceLinesAsync(d.Lines.Select(l => l.Id).ToList(), postedOnly: true, ct: ct) : null;
        var posted = d.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var settlement = await SettlementAsync(d, ct);
        return SalesDocumentDto.From(d, d.Lines.OrderBy(l => l.LineNo).Select(l => SalesLineDto.From(l) with
        {
            OrderLineId = l.OrderLineId, DeliveryLineId = l.DeliveryLineId, BatchNumber = l.BatchNumber, SerialNumbers = l.Serials, CostBase = posted ? l.CostBase : null,
            MarginBase = posted ? SalesText.Round(l.NetAmount * d.ExchangeRate) - l.CostBase : null, Returns = returned?.GetValueOrDefault(l.Id),
        }).ToList()) with
        {
            Kind = d.Kind, OrderId = d.OrderId, DueDate = d.DueDate, TaxKind = d.TaxKind, BuyerName = d.BuyerName, BuyerTaxNumber = d.BuyerTaxNumber, IssuedAt = d.IssuedAt,
            DeviceId = d.DeviceId, ClientReference = d.ClientReference, PaidAmount = d.PaidAmount,
            Payments = d.Payments.OrderBy(p => p.LineNo).Select(p => new PaymentDto(p.LineNo, p.TreasuryAccountId, p.Method, p.Amount, p.Reference)).ToList(),
            EInvoiceStatus = state?.Status, CostTotalBase = posted ? d.CostTotalBase : null,
            MarginBase = posted ? SalesText.Round(d.NetTotal * d.ExchangeRate) - d.CostTotalBase : null,
            RemainingAmount = settlement?.Remaining, CreditedAmount = settlement?.Credited, CollectedAmount = settlement?.Collected,
        };
    }

    /// <summary>
    /// What became of a posted customer invoice: the open remainder of its invoice items in the customer's ledger, what its posted credit notes
    /// took off, and the rest of the payable as paid (on the spot or by receipts). Null for drafts, cancelled and walk-in invoices.
    /// </summary>
    private async Task<(decimal Remaining, decimal Credited, decimal Collected)?> SettlementAsync(SalesInvoice d, CancellationToken ct)
    {
        if (d.Status != DocumentStatus.Posted || d.CustomerId is null)
        {
            return null;
        }

        var items = await ledger.ItemsForSourceAsync(d.TypeKey, d.Id, ct);
        var remaining = items.Where(i => i.Kind == PartnerEntryKind.Invoice && i.ReversalOfEntryId == null && i.ReversedByEntryId == null).Sum(i => i.Remaining);
        var credited = await db.CreditNotes.AsNoTracking()
            .Where(c => c.InvoiceId == d.Id && c.Status == DocumentStatus.Posted && c.ReversalOfId == null)
            .SumAsync(c => (decimal?)c.Payable, ct) ?? 0;
        return (remaining, credited, Math.Max(0, d.Payable - credited - remaining));
    }
}

public sealed record ReturnLineDto(Guid Id, int LineNo, Guid InvoiceLineId, Guid ItemId, Guid? UnitId, string? Description, decimal Quantity, decimal BaseQuantity,
    string? BatchNumber, IReadOnlyList<string> SerialNumbers, decimal RejectedBaseQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase);

public sealed record ReturnDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid CustomerId,
    Guid? SalesRepId, Guid InvoiceId, Guid WarehouseId, bool ToInspection, Guid? FlowId, int FlowSteps, string? Reason, Guid? CreditNoteId, string? Reference, string? Notes,
    decimal TotalQuantity, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? TotalCostBase, Guid? ReversalOfId, Guid? ReversedById,
    IReadOnlyList<ReturnLineDto> Lines, string RowVersion);

/// <summary>
/// Sales returns: copied from invoices (<c>/api/sales/invoices/{id}/return</c>), edited, then posted (straight back to stock, one step) or sent to
/// inspection with <c>start-flow</c> (Receive → Inspect → Put away through <c>/api/inventory/flows/{flowId}/steps</c>; the flow posts it). Posting
/// makes the credit note draft.
/// </summary>
[ApiController]
[Route("api/sales/returns")]
public sealed class SalesReturnsController(SalesDbContext db, SalesAccess access, ReturnService returns, ReturnPosting posting, TenantDatabase database) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.Returns, PermissionAction.View)]
    public Task<ReturnDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.Returns, PermissionAction.Edit)]
    public async Task<ReturnDto> Update(Guid id, SaveReturnBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await TrackedAsync(id, ct);
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            var invoice = await db.Invoices.AsNoTracking().Include(i => i.Lines).FirstAsync(i => i.Id == doc.InvoiceId, ct);
            await returns.ApplyAsync(doc, invoice, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    [HttpPost("{id:guid}/start-flow")]
    [HasPermission(SalesModule.Returns, PermissionAction.Edit)]
    public async Task<FlowInfo> StartFlow(Guid id, CancellationToken ct) =>
        await database.InTransactionAsync(async () => await posting.StartFlowAsync(await TrackedAsync(id, ct), ct), ct: ct);

    private async Task<SalesReturn> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Returns.Include(d => d.Lines), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<ReturnDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Returns.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == id, ct)
                ?? throw ApiException.NotFound();
        return new ReturnDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.CustomerId, d.SalesRepId, d.InvoiceId, d.WarehouseId,
            d.ToInspection, d.FlowId, d.FlowSteps, d.Reason, d.CreditNoteId, d.Reference, d.Notes, d.TotalQuantity, d.TotalCostBase, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new ReturnLineDto(l.Id, l.LineNo, l.InvoiceLineId, l.ItemId, l.UnitId, l.Description, l.Quantity, l.BaseQuantity,
                l.BatchNumber, l.Serials, l.RejectedBaseQuantity, l.CostBase)).ToList(), Convert.ToBase64String(d.RowVersion));
    }
}

public sealed record CreditNoteLineDto(Guid Id, int LineNo, CreditNoteLineKind Kind, Guid? InvoiceLineId, Guid? ReturnLineId, Guid? ItemId, string? Description, Guid? UnitId,
    decimal Quantity, decimal BaseQuantity, decimal UnitPrice, Guid? TaxCategoryId, IReadOnlyList<Guid>? TaxCodeIds, decimal NetAmount, decimal TaxAmount, decimal LineTotal,
    decimal EtaSalesTotal, decimal EtaNetTotal, decimal EtaTotal, [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? CostBase);

public sealed record CreditNoteDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid? CustomerId, Guid? SalesRepId, Guid? InvoiceId, Guid? ReturnId, string CurrencyCode, decimal ExchangeRate, string? Reason, string? Reference, string? Notes,
    decimal NetTotal, decimal TaxTotal, decimal WithholdingTotal, decimal Total, decimal Payable, decimal TotalBase, EInvoiceStatus? EInvoiceStatus, Guid? ReversalOfId,
    Guid? ReversedById, IReadOnlyList<CreditNoteLineDto> Lines, string RowVersion, decimal RefundedAmount = 0, IReadOnlyList<PaymentDto>? Refunds = null);

/// <summary>Credit notes: made by returns, or typed for price adjustments on an invoice; approved and posted through <c>/api/documents/sa.creditNote/{id}/...</c>.</summary>
[ApiController]
[Route("api/sales/credit-notes")]
public sealed class CreditNotesController(SalesDbContext db, SalesAccess access, CreditNoteService notes, IDocumentNumbering numbering, TenantDatabase database)
    : ControllerBase
{
    [HttpPost]
    [HasPermission(SalesModule.CreditNotes, PermissionAction.Create)]
    public async Task<CreditNoteDto> Create(SaveCreditNoteBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new CreditNote { TypeKey = SalesDocumentTypes.CreditNote };
            await notes.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.CreditNotes.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(SalesModule.CreditNotes, PermissionAction.View)]
    public Task<CreditNoteDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(SalesModule.CreditNotes, PermissionAction.Edit)]
    public async Task<CreditNoteDto> Update(Guid id, SaveCreditNoteBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.CreditNotes.Include(d => d.Lines).Include(d => d.Refunds), d => d.CustomerId, ct)).FirstOrDefaultAsync(d => d.Id == id, ct)
                      ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Drafts.Check(db, doc, body.RowVersion);
            await notes.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    private async Task<CreditNoteDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.CreditNotes.AsNoTracking().Include(x => x.Lines).Include(x => x.Refunds), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == id, ct)
                ?? throw ApiException.NotFound();
        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == d.Id, ct);
        return new CreditNoteDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.CustomerId, d.SalesRepId, d.InvoiceId, d.ReturnId,
            d.CurrencyCode, d.ExchangeRate, d.Reason, d.Reference, d.Notes, d.NetTotal, d.TaxTotal, d.WithholdingTotal, d.Total, d.Payable, d.TotalBase, state?.Status,
            d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new CreditNoteLineDto(l.Id, l.LineNo, l.Kind, l.InvoiceLineId, l.ReturnLineId, l.ItemId, l.Description, l.UnitId,
                l.Quantity, l.BaseQuantity, l.UnitPrice, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds), l.NetAmount, l.TaxAmount, l.LineTotal, l.EtaSalesTotal,
                l.EtaNetTotal, l.EtaTotal, l.CostBase)).ToList(), Convert.ToBase64String(d.RowVersion), d.RefundedAmount,
            d.Refunds.OrderBy(r => r.LineNo).Select(r => new PaymentDto(r.LineNo, r.TreasuryAccountId, r.Method, r.Amount, r.Reference)).ToList());
    }
}

/// <summary>An open invoice of a customer to collect: its open items' remaining amount.</summary>
public sealed record OpenInvoiceDto(Guid InvoiceId, string Number, DateOnly Date, DateOnly? DueDate, string CurrencyCode, decimal Total, decimal Remaining, bool Overdue);

/// <summary>An open invoice to collect, of any of the user's customers: its type (the ledger's source type), customer and remainder in base currency too.</summary>
public sealed record DueInvoiceDto(Guid InvoiceId, string TypeKey, string Number, DateOnly Date, DateOnly DueDate, Guid CustomerId, string CurrencyCode, decimal Total,
    decimal Remaining, decimal RemainingBase, bool Overdue);

/// <summary>
/// The invoices of a company still to collect (the sales home): how many, how many overdue, the remainder in base currency, and the first rows by due
/// date. <c>Truncated</c> when the customers with open invoices were more than were read.
/// </summary>
public sealed record DueInvoicesDto(int Count, int OverdueCount, decimal RemainingBase, decimal OverdueBase, bool Truncated, IReadOnlyList<DueInvoiceDto> Rows);

/// <summary>
/// Collections (SPEC §7 step 5): a P7 receipt voucher of a customer (cash, transfer, cheque into the safe, card recorded) allocated to invoices,
/// oldest-first, or kept as an advance. Treasury rights, limits and approval rules apply (the voucher is the treasury's document).
/// </summary>
[ApiController]
[Route("api/sales/collections")]
public sealed class CollectionsController(SalesDbContext db, SalesAccess access, CollectionService collections, IPartnerLedger ledger, SalesLookups lookups,
    TimeProvider time) : ControllerBase
{
    /// <summary>The most customers whose open items one call reads (one ledger query each).</summary>
    internal const int MaxDueCustomers = 500;

    [HttpPost]
    [HasPermission(SalesModule.Collections, PermissionAction.Create)]
    public Task<VoucherInfo> Collect(CollectBody body, CancellationToken ct) => collections.CollectAsync(body, ct);

    /// <summary>
    /// The posted invoices still open in the customers' ledger (the user's customers and branches), oldest due first: the count, the overdue ones
    /// and the remainder in base currency, with the first <c>take</c> rows. Each row's <c>typeKey</c> is the source type of its ledger item.
    /// </summary>
    [HttpGet("due")]
    [HasPermission(SalesModule.Collections, PermissionAction.View)]
    public async Task<DueInvoicesDto> Due([FromQuery] Guid companyId, [FromQuery] int take = 10, CancellationToken ct = default)
    {
        var company = await lookups.CompanyAsync(companyId, ct) ?? throw ApiException.NotFound();
        var today = SalesText.Today(time, company.TimeZone);
        var candidates = await (await access.FilterAsync(db.Invoices.AsNoTracking(), d => d.CustomerId, ct))
            .Where(i => i.CompanyId == companyId && i.CustomerId != null && i.Status == DocumentStatus.Posted && i.ReversalOfId == null && i.PaidAmount < i.Payable)
            .OrderBy(i => i.DueDate ?? i.DocumentDate)
            .Select(i => new { i.Id, i.TypeKey, i.Number, i.DocumentDate, CustomerId = i.CustomerId!.Value, i.CurrencyCode, i.Total })
            .ToListAsync(ct);
        var invoices = candidates.ToDictionary(i => i.Id);
        var customers = candidates.Select(i => i.CustomerId).Distinct().ToList();
        var rows = new List<DueInvoiceDto>();
        foreach (var customer in customers.Take(MaxDueCustomers))
        {
            var open = (await ledger.OpenItemsAsync(companyId, customer, PartnerRole.Customer, null, ct))
                .Where(i => i.Kind == PartnerEntryKind.Invoice && i.Remaining > 0 && invoices.TryGetValue(i.SourceId, out var inv) && inv.TypeKey == i.SourceType);
            rows.AddRange(open.GroupBy(i => i.SourceId).Select(g =>
            {
                var inv = invoices[g.Key];
                var due = g.Min(i => i.DueDate);
                return new DueInvoiceDto(inv.Id, inv.TypeKey, inv.Number!, inv.DocumentDate, due, inv.CustomerId, inv.CurrencyCode, inv.Total, g.Sum(i => i.Remaining),
                    g.Sum(i => i.RemainingBase), g.Any(i => i.DueDate < today));
            }));
        }

        var ordered = rows.OrderBy(r => r.DueDate).ThenBy(r => r.Date).ToList();
        var overdue = ordered.Where(r => r.Overdue).ToList();
        return new DueInvoicesDto(ordered.Count, overdue.Count, ordered.Sum(r => r.RemainingBase), overdue.Sum(r => r.RemainingBase), customers.Count > MaxDueCustomers,
            ordered.Take(Math.Clamp(take, 0, 200)).ToList());
    }

    [HttpGet("open-invoices")]
    [HasPermission(SalesModule.Collections, PermissionAction.View)]
    public async Task<IReadOnlyList<OpenInvoiceDto>> OpenInvoices([FromQuery] Guid customerId, CancellationToken ct)
    {
        await access.EnsureCustomerAsync(customerId, ct);
        var invoices = await (await access.FilterAsync(db.Invoices.AsNoTracking(), d => d.CustomerId, ct))
            .Where(i => i.CustomerId == customerId && i.Status == DocumentStatus.Posted && i.ReversalOfId == null).OrderBy(i => i.DocumentDate).ToListAsync(ct);
        var today = DateOnly.FromDateTime(time.GetUtcNow().UtcDateTime);
        var result = new List<OpenInvoiceDto>();
        foreach (var invoice in invoices)
        {
            var open = (await ledger.ItemsForSourceAsync(invoice.TypeKey, invoice.Id, ct)).Where(i => i.IsOpen && i.Remaining > 0 && i.ReversalOfEntryId == null).ToList();
            if (open.Count > 0)
            {
                result.Add(new OpenInvoiceDto(invoice.Id, invoice.Number!, invoice.DocumentDate, open.Min(i => i.DueDate), invoice.CurrencyCode, invoice.Total,
                    open.Sum(i => i.Remaining), open.Min(i => i.DueDate) < today));
            }
        }

        return result;
    }
}
