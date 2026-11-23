using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Purchasing.Application;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Purchasing.Api;

public sealed class SaveRequestBodyValidator : AbstractValidator<SaveRequestBody>
{
    public SaveRequestBodyValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= RequestService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l => l.RuleFor(x => x.Quantity).GreaterThan(0));
    }
}

public sealed class SaveOrderBodyValidator : AbstractValidator<SaveOrderBody>
{
    public SaveOrderBodyValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.VendorId).NotEmpty();
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= OrderService.MaxLines }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.Quantity).GreaterThan(0);
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
    }
}

public sealed record RequestLineDto(Guid Id, int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal BaseQuantity, Guid? SuggestedVendorId,
    Guid? WarehouseId, DateOnly? NeededBy, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? EstimatedUnitPrice, Guid? SuggestionId, decimal Taken,
    decimal Remaining);

public sealed record RequestDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, Guid? RequesterId,
    Guid? CostCenterId, Guid? WarehouseId, DateOnly? NeededBy, RequestOrigin Origin, string? Description, string? Reference, string? Notes, decimal TotalQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? EstimatedAmount, Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<RequestLineDto> Lines,
    string RowVersion);

public sealed record RfqLineDto(Guid Id, int LineNo, Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal BaseQuantity, DateOnly? NeededBy, Guid? WarehouseId,
    Guid? RequestLineId, decimal Ordered, decimal Remaining);

public sealed record RfqQuoteDto(Guid Id, Guid RfqLineId, [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice, string CurrencyCode,
    int? LeadTimeDays, decimal? MinQuantity, DateOnly? ValidUntil, string? Notes, decimal AwardedQuantity, Guid? OrderId);

public sealed record RfqVendorDto(Guid Id, Guid PartnerId, string? Email, RfqVendorStatus Status, DateTimeOffset? SentAt, DateTimeOffset? RespondedAt, string? CurrencyCode,
    Guid? PaymentTermId, int PaymentDays, int? LeadTimeDays, DateOnly? ValidUntil, string? Notes, string Source, IReadOnlyList<RfqQuoteDto> Quotes);

public sealed record RfqDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId, DateOnly? ResponseDueDate,
    Guid? RequestId, string? Description, string? Reference, string? Notes, Guid? ReversalOfId, Guid? ReversedById, IReadOnlyList<RfqLineDto> Lines,
    IReadOnlyList<RfqVendorDto> Vendors, string RowVersion);

public sealed record OrderLineDto(
    Guid Id,
    int LineNo,
    Guid RootLineId,
    Guid? ItemId,
    string? Description,
    Guid? AccountId,
    Guid? UnitId,
    decimal Quantity,
    decimal BaseQuantity,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? UnitPrice,
    decimal? DiscountPercent,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxAmount,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? WithholdingAmount,
    Guid? TaxCategoryId,
    IReadOnlyList<Guid>? TaxCodeIds,
    Guid? WithholdingTaxCodeId,
    bool NoWithholding,
    Guid? WarehouseId,
    DateOnly? ExpectedDate,
    bool IsStock,
    PriceSource PriceSource,
    Guid? RequestLineId,
    Guid? RfqLineId,
    Guid? CostCenterId,
    Guid? ProjectId,
    OrderLineProgressDto Progress);

public sealed record OrderDto(
    Guid Id,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    Guid VendorId,
    string CurrencyCode,
    decimal ExchangeRate,
    Guid? WarehouseId,
    Guid? PaymentTermId,
    DateOnly? ExpectedDate,
    string? VendorReference,
    bool PricesIncludeTax,
    string? Description,
    string? Reference,
    string? Notes,
    int Revision,
    Guid RootOrderId,
    Guid? RevisionOfId,
    Guid? RequestId,
    Guid? RfqId,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? NetTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TaxTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? WithholdingTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? Total,
    [property: SensitiveField(Permissions.Sensitive.ViewPurchasePrice)] decimal? TotalBase,
    bool IsOpen,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    IReadOnlyList<OrderLineDto> Lines,
    IReadOnlyList<OrderConfirmation> Confirmations,
    string RowVersion);

public sealed record ConfirmationBody(DateOnly ConfirmedDeliveryDate, string? VendorReference = null, string? Notes = null);

/// <summary>
/// Purchase requests (SPEC §6 step 1): drafts of any department, released through <c>/api/documents/pu.request/{id}/submit|approve|post</c>,
/// then copied into an RFQ or an order up to what remains of each line.
/// </summary>
[ApiController]
[Route("api/purchasing/requests")]
public sealed class PurchaseRequestsController(
    PurchasingDbContext db,
    PurchasingAccess access,
    RequestService requests,
    RfqService rfqs,
    OrderService orders,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    ICurrentUser user,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.Requests, PermissionAction.Create)]
    public async Task<RequestDto> Create(SaveRequestBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new PurchaseRequest { TypeKey = PurchasingDocumentTypes.Request, RequesterId = user.UserId };
            await requests.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Requests.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Requests, PermissionAction.View)]
    public Task<RequestDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Requests, PermissionAction.Edit)]
    public async Task<RequestDto> Update(Guid id, SaveRequestBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.Requests.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await requests.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    [HttpGet("{id:guid}/remaining")]
    [HasPermission(PurchasingModule.Requests, PermissionAction.View)]
    public async Task<IReadOnlyList<RemainingLine>> Remaining(Guid id, CancellationToken ct) => await requests.RemainingAsync(await FindAsync(id, ct), null, ct);

    /// <summary>An RFQ draft from a released request (Copy From) for the given vendors (none: the lines' suggested vendors).</summary>
    [HttpPost("{id:guid}/rfq")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.Create)]
    public async Task<object> ToRfq(Guid id, RfqFromRequestBody body, CancellationToken ct)
    {
        var source = await FindAsync(id, ct);
        var rfq = await database.InTransactionAsync(async () =>
        {
            var r = await rfqs.FromRequestAsync(source, body, requests, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return new { id = rfq.Id, draftReference = rfq.DraftReference, lines = rfq.Lines.Count };
    }

    /// <summary>An order draft from a released request (Copy From) for a vendor, priced from its price list.</summary>
    [HttpPost("{id:guid}/order")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Create)]
    public async Task<object> ToOrder(Guid id, OrderFromRequestBody body, CancellationToken ct)
    {
        var source = await FindAsync(id, ct);
        var order = await database.InTransactionAsync(async () =>
        {
            var o = await orders.FromRequestAsync(source, body, requests, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return o;
        }, ct: ct);
        return new { id = order.Id, draftReference = order.DraftReference, lines = order.Lines.Count };
    }

    private async Task<PurchaseRequest> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Requests.AsNoTracking().Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<RequestDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var remaining = (await requests.RemainingAsync(d, null, ct)).ToDictionary(r => r.LineId);
        return new RequestDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.RequesterId, d.CostCenterId, d.WarehouseId, d.NeededBy, d.Origin,
            d.Description, d.Reference, d.Notes, d.TotalQuantity, d.EstimatedAmount, d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new RequestLineDto(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, l.SuggestedVendorId,
                l.WarehouseId, l.NeededBy, l.EstimatedUnitPrice, l.SuggestionId, remaining[l.Id].Taken, remaining[l.Id].Remaining)).ToList(), Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>
/// RFQs (SPEC §6 step 2): drafts to several vendors, released through <c>/api/documents/pu.rfq/{id}/post</c>, sent by email (a PDF each), the
/// vendors' answers, the comparison and the award into order drafts.
/// </summary>
[ApiController]
[Route("api/purchasing/rfqs")]
public sealed class RfqsController(PurchasingDbContext db, PurchasingAccess access, RfqService rfqs, IDocumentNumbering numbering, IDocumentLinks links, TenantDatabase database)
    : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.Create)]
    public async Task<RfqDto> Create(SaveRfqBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new Rfq { TypeKey = PurchasingDocumentTypes.Rfq };
            await rfqs.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Rfqs.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.View)]
    public Task<RfqDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.Edit)]
    public async Task<RfqDto> Update(Guid id, SaveRfqBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.Rfqs.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await rfqs.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A vendor's answer typed by the buyer: currency, terms and a price per line (or a decline). Replaces an earlier answer.</summary>
    [HttpPut("{id:guid}/vendors/{vendorId:guid}/response")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.Edit)]
    public async Task<RfqDto> Respond(Guid id, Guid vendorId, SaveRfqResponseBody body, CancellationToken ct)
    {
        if (!await access.SeesPricesAsync(ct))
        {
            throw new ApiException(403, ErrorCodes.PermissionDenied, details: new { permission = Permissions.Sensitive.ViewPurchasePrice });
        }

        await database.InTransactionAsync(async () => await rfqs.RecordResponseAsync(await FindAsync(id, ct), vendorId, body, "buyer", ct), ct);
        return await GetAsync(id, ct);
    }

    [HttpGet("{id:guid}/comparison")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.View)]
    public async Task<RfqComparisonDto> Comparison(Guid id, [FromQuery] decimal? priceWeight, [FromQuery] decimal? leadTimeWeight, [FromQuery] decimal? paymentTermsWeight,
        CancellationToken ct) => await rfqs.CompareAsync(await FindAsync(id, ct), priceWeight, leadTimeWeight, paymentTermsWeight, ct);

    /// <summary>Awards lines (or every line a vendor quoted) and makes an order draft per vendor.</summary>
    [HttpPost("{id:guid}/award")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Create)]
    public async Task<IReadOnlyList<object>> Award(Guid id, AwardBody body, CancellationToken ct)
    {
        var rfq = await FindAsync(id, ct);
        var orders = await database.InTransactionAsync(async () =>
        {
            var created = await rfqs.AwardAsync(rfq, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return created;
        }, ct: ct);
        return orders.Select(o => (object)new { id = o.Id, draftReference = o.DraftReference, vendorId = o.VendorId, currencyCode = o.CurrencyCode, lines = o.Lines.Count }).ToList();
    }

    /// <summary>Emails the released RFQ to its vendors (or the given ones), one PDF each.</summary>
    [HttpPost("{id:guid}/send")]
    [HasPermission(PurchasingModule.Rfqs, PermissionAction.Print)]
    public async Task<object> Send(Guid id, SendRfqBody body, CancellationToken ct)
    {
        var rfq = await db.Rfqs.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        await access.EnsureBranchAsync(rfq.BranchId, ct);
        return new { sent = await rfqs.SendAsync(rfq, body, ct) };
    }

    private async Task<Rfq> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Rfqs.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<RfqDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Rfqs.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        var remaining = (await rfqs.RemainingAsync(d, ct)).ToDictionary(r => r.LineId);
        var vendors = await db.RfqVendors.AsNoTracking().Where(v => v.RfqId == d.Id).ToListAsync(ct);
        var quotes = await db.RfqQuotes.AsNoTracking().Where(q => q.RfqId == d.Id).ToListAsync(ct);
        return new RfqDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.ResponseDueDate, d.RequestId, d.Description, d.Reference, d.Notes,
            d.ReversalOfId, d.ReversedById,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new RfqLineDto(l.Id, l.LineNo, l.ItemId, l.Description, l.UnitId, l.Quantity, l.BaseQuantity, l.NeededBy, l.WarehouseId,
                l.RequestLineId, remaining[l.Id].Taken, remaining[l.Id].Remaining)).ToList(),
            vendors.Select(v => new RfqVendorDto(v.Id, v.PartnerId, v.Email, v.Status, v.SentAt, v.RespondedAt, v.CurrencyCode, v.PaymentTermId, v.PaymentDays, v.LeadTimeDays,
                v.ValidUntil, v.Notes, v.Source, quotes.Where(q => q.RfqVendorId == v.Id).Select(q => new RfqQuoteDto(q.Id, q.RfqLineId, q.UnitPrice, q.CurrencyCode, q.LeadTimeDays,
                    q.MinQuantity, q.ValidUntil, q.Notes, q.AwardedQuantity, q.OrderId)).ToList())).ToList(),
            Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>
/// Purchase orders (SPEC §6 step 3): drafts in the vendor's currency, approved and released through <c>/api/documents/pu.order/{id}/submit|approve|post</c>;
/// reopened (approved, not released) or revised (released: an <c>-R{n}</c> version approved again); closed short; copied into receipts and bills.
/// </summary>
[ApiController]
[Route("api/purchasing/orders")]
public sealed class PurchaseOrdersController(
    PurchasingDbContext db,
    PurchasingAccess access,
    PurchasingLookups lookups,
    OrderService orders,
    ReceiptService receipts,
    BillService bills,
    PaymentService payments,
    VendorPriceService prices,
    IPurchaseOrders contract,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Create)]
    public async Task<OrderDto> Create(SaveOrderBody body, CancellationToken ct)
    {
        var doc = await database.InTransactionAsync(async () =>
        {
            var d = new PurchaseOrder { TypeKey = PurchasingDocumentTypes.Order };
            await orders.ApplyAsync(d, body, ct);
            d.DraftReference = await numbering.NextDraftReferenceAsync(d.TypeKey, ct);
            db.Orders.Add(d);
            await db.SaveChangesAsync(ct);
            return d;
        }, ct: ct);
        return await GetAsync(doc.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.View)]
    public Task<OrderDto> Get(Guid id, CancellationToken ct) => GetAsync(id, ct);

    [HttpPut("{id:guid}")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Edit)]
    public async Task<OrderDto> Update(Guid id, SaveOrderBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var doc = await (await access.FilterAsync(db.Orders.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();
            doc.EnsureEditable();
            Concurrency.Check(db, doc, body.RowVersion);
            await orders.ApplyAsync(doc, body, ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(id, ct);
    }

    /// <summary>The default price of an item from a vendor (price list on the date, else the last price), in the order's currency and unit.</summary>
    [HttpGet("price")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.View)]
    public async Task<ActionResult<PriceDefault>> Price([FromQuery] Guid vendorId, [FromQuery] Guid itemId, [FromQuery] string currency, [FromQuery] DateOnly date,
        [FromQuery] Guid? unitId, [FromQuery] decimal quantity = 1, CancellationToken ct = default)
    {
        await access.DemandAsync(Permissions.Sensitive.ViewPurchasePrice, ct);
        var items = await lookups.ItemsAsync([itemId], ct);
        var item = PurchasingLookups.Purchasable(items, itemId, "itemId");
        var unit = item.Unit(unitId ?? item.PurchaseUnitId) ?? item.BaseUnit;
        return await prices.DefaultAsync(vendorId, item, unit.UnitId, currency.ToUpperInvariant(), quantity, date, ct) is { } found ? found : NoContent();
    }

    [HttpPost("{id:guid}/reopen")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Edit)]
    public async Task<OrderDto> Reopen(Guid id, CancellationToken ct)
    {
        await database.InTransactionAsync(async () => await orders.ReopenAsync(await TrackedAsync(id, ct), ct), ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A revision draft of a released order (same number, <c>-R{n}</c>): edit it, then submit and post it to supersede this version.</summary>
    [HttpPost("{id:guid}/revise")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Edit)]
    public async Task<OrderDto> Revise(Guid id, CancellationToken ct)
    {
        var revision = await database.InTransactionAsync(async () =>
        {
            var r = await orders.ReviseAsync(await TrackedAsync(id, ct), ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return await GetAsync(revision.Id, ct);
    }

    [HttpPost("{id:guid}/close")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Edit)]
    public async Task<OrderDto> Close(Guid id, CloseOrderBody body, CancellationToken ct)
    {
        await database.InTransactionAsync(async () => await orders.CloseAsync(await TrackedAsync(id, ct), body, ct), ct);
        return await GetAsync(id, ct);
    }

    /// <summary>A receipt draft from the released order (Copy From): the lines of one warehouse with what remains of them.</summary>
    [HttpPost("{id:guid}/receipt")]
    [HasPermission(PurchasingModule.Receipts, PermissionAction.Create)]
    public async Task<object> Receive(Guid id, ReceiptFromOrderBody body, CancellationToken ct)
    {
        var order = await FindAsync(id, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var r = await receipts.FromOrderAsync(order, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return r;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    /// <summary>A bill draft from the released order: its receipts' unbilled lines and the rest of its other lines (or the given order lines).</summary>
    [HttpPost("{id:guid}/bill")]
    [HasPermission(PurchasingModule.Bills, PermissionAction.Create)]
    public async Task<object> Bill(Guid id, BillFromOrderBody body, CancellationToken ct)
    {
        var order = await FindAsync(id, ct);
        var doc = await database.InTransactionAsync(async () =>
        {
            var b = await bills.FromOrderAsync(order, body, ct);
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
            return b;
        }, ct: ct);
        return new { id = doc.Id, draftReference = doc.DraftReference, lines = doc.Lines.Count };
    }

    /// <summary>An advance to the order's vendor through a P7 payment voucher (treasury permissions and limits apply).</summary>
    [HttpPost("{id:guid}/advance")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.View)]
    public async Task<PaymentResult> Advance(Guid id, AdvanceBody body, CancellationToken ct) => await payments.AdvanceAsync(await FindAsync(id, ct), body, ct);

    /// <summary>The vendor's confirmation of the delivery date, entered by the buyer (P23 brings the portal's).</summary>
    [HttpPost("{id:guid}/confirmation")]
    [HasPermission(PurchasingModule.Orders, PermissionAction.Edit)]
    public async Task<OrderDto> Confirm(Guid id, ConfirmationBody body, CancellationToken ct)
    {
        var order = await FindAsync(id, ct);
        await contract.RecordConfirmationAsync(new OrderConfirmation(order.Id, body.ConfirmedDeliveryDate, body.VendorReference, body.Notes, "buyer"), ct);
        return await GetAsync(id, ct);
    }

    private async Task<PurchaseOrder> TrackedAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Orders.Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<PurchaseOrder> FindAsync(Guid id, CancellationToken ct) =>
        await (await access.FilterAsync(db.Orders.AsNoTracking().Include(d => d.Lines), ct)).FirstOrDefaultAsync(d => d.Id == id, ct) ?? throw ApiException.NotFound();

    private async Task<OrderDto> GetAsync(Guid id, CancellationToken ct)
    {
        var d = await FindAsync(id, ct);
        var progress = await orders.ProgressAsync(d, ct);
        var confirmations = await db.Confirmations.AsNoTracking().Where(c => c.RootOrderId == d.RootOrderId).OrderBy(c => c.CreatedAt)
            .Select(c => new OrderConfirmation(c.OrderId, c.ConfirmedDeliveryDate, c.VendorReference, c.Notes, c.Source)).ToListAsync(ct);
        return new OrderDto(d.Id, d.Number, d.DraftReference, d.Status, d.DocumentDate, d.CompanyId, d.BranchId, d.VendorId, d.CurrencyCode, d.ExchangeRate, d.WarehouseId,
            d.PaymentTermId, d.ExpectedDate, d.VendorReference, d.PricesIncludeTax, d.Description, d.Reference, d.Notes, d.Revision, d.RootOrderId, d.RevisionOfId, d.RequestId,
            d.RfqId, d.NetTotal, d.TaxTotal, d.WithholdingTotal, d.Total, d.TotalBase, d.Status == DocumentStatus.Posted && progress.Values.Any(p => p.Remaining > 0),
            d.ReversalOfId, d.ReversedById, d.CancellationReason,
            d.Lines.OrderBy(l => l.LineNo).Select(l => new OrderLineDto(l.Id, l.LineNo, l.RootLineId, l.ItemId, l.Description, l.AccountId, l.UnitId, l.Quantity, l.BaseQuantity,
                l.UnitPrice, l.DiscountPercent, l.NetAmount, l.TaxAmount, l.WithholdingAmount, l.TaxCategoryId, DocumentLines.Codes(l.TaxCodeIds), l.WithholdingTaxCodeId,
                l.NoWithholding, l.WarehouseId, l.ExpectedDate, l.IsStock, l.PriceSource, l.RequestLineId, l.RfqLineId, l.CostCenterId, l.ProjectId, progress[l.Id])).ToList(),
            confirmations, Convert.ToBase64String(d.RowVersion));
    }
}

/// <summary>Optimistic concurrency on draft updates: the client sends the row version it read.</summary>
internal static class Concurrency
{
    public static void Check<T>(DbContext db, T doc, string? rowVersion) where T : Document
    {
        if (!string.IsNullOrEmpty(rowVersion))
        {
            db.Entry(doc).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(rowVersion);
        }
    }
}
