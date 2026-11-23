using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Samples.Domain;
using Makhazin.Modules.Samples.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Samples.Api;

public sealed record SampleLineDto(
    Guid? Id,
    string Description,
    decimal Quantity,
    decimal UnitPrice,
    decimal DiscountPercent,
    [property: SensitiveField(Permissions.Sensitive.ViewCost)] decimal? UnitCost,
    decimal LineTotal,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? Margin = null);

public sealed record SampleRequestDto(
    Guid Id,
    string TypeKey,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    string CurrencyCode,
    string PartnerName,
    string? Reference,
    string? Notes,
    decimal TotalAmount,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    IReadOnlyList<SampleLineDto> Lines,
    string RowVersion,
    [property: SensitiveField(Permissions.Sensitive.ViewMargin)] decimal? TotalMargin = null);

/// <summary>
/// A line to save. <see cref="Id"/> is the existing line's id when editing. <see cref="UnitCost"/> is a
/// sensitive field: users without <c>sensitive.viewCost</c> cannot set it, so the line keeps its stored cost.
/// </summary>
public sealed record SaveSampleLine(string Description, decimal Quantity, decimal UnitPrice, decimal DiscountPercent, decimal? UnitCost = null, Guid? Id = null);

public sealed record SaveSampleRequest(DateOnly DocumentDate, Guid BranchId, string PartnerName, string? Reference, string? Notes,
    IReadOnlyList<SaveSampleLine> Lines, string? RowVersion = null);

public sealed class SaveSampleRequestValidator : AbstractValidator<SaveSampleRequest>
{
    public SaveSampleRequestValidator()
    {
        RuleFor(x => x.BranchId).NotEmpty();
        RuleFor(x => x.PartnerName).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleFor(x => x.Lines).NotNull();
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.Description).NotEmpty().MaximumLength(300);
            l.RuleFor(x => x.Quantity).GreaterThan(0);
            l.RuleFor(x => x.UnitPrice).GreaterThanOrEqualTo(0);
            l.RuleFor(x => x.DiscountPercent).InclusiveBetween(0, 100);
            l.RuleFor(x => x.UnitCost).GreaterThanOrEqualTo(0);
        });
    }
}

public sealed record SampleRequestListItem(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid BranchId,
    string PartnerName, decimal TotalAmount);

[ApiController]
[Route("api/samples/requests")]
public sealed class SampleRequestsController(SamplesDbContext db, IDocumentNumbering numbering, IOrganizationDirectory organization, IDataScopeProvider scopes,
        IPermissionChecker permissions)
    : ControllerBase
{
    [HttpGet]
    [HasPermission(SamplesModule.Requests, PermissionAction.View)]
    public async Task<IReadOnlyList<SampleRequestListItem>> List([FromQuery] DocumentStatus? status, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var query = db.Requests.AsNoTracking();
        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(r => allowed.Contains(r.BranchId));
        }

        if (status is not null)
        {
            query = query.Where(r => r.Status == status);
        }

        return await query.OrderByDescending(r => r.CreatedAt).Take(500)
            .Select(r => new SampleRequestListItem(r.Id, r.Number, r.DraftReference, r.Status, r.DocumentDate, r.BranchId, r.PartnerName, r.TotalAmount))
            .ToListAsync(ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(SamplesModule.Requests, PermissionAction.View)]
    public async Task<SampleRequestDto> Get(Guid id, CancellationToken ct) => ToDto(await FindAsync(id, tracking: false, ct));

    [HttpPost]
    [HasPermission(SamplesModule.Requests, PermissionAction.Create)]
    public async Task<SampleRequestDto> Create(SaveSampleRequest request, CancellationToken ct)
    {
        var branch = await RequireBranchAsync(request.BranchId, ct);
        var company = await organization.FindCompanyAsync(branch.CompanyId, ct);
        var document = new SampleRequest
        {
            TypeKey = SampleRequest.Type,
            CompanyId = branch.CompanyId,
            CurrencyCode = company?.BaseCurrency ?? "EGP",
            DraftReference = await numbering.NextDraftReferenceAsync(SampleRequest.Type, ct),
        };
        Apply(document, request, await permissions.HasAsync(Permissions.Sensitive.ViewCost, ct), new Dictionary<Guid, decimal>());
        db.Requests.Add(document);
        await db.SaveChangesAsync(ct);
        return ToDto(document);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(SamplesModule.Requests, PermissionAction.Edit)]
    public async Task<SampleRequestDto> Update(Guid id, SaveSampleRequest request, CancellationToken ct)
    {
        var document = await FindAsync(id, tracking: true, ct);
        document.EnsureEditable();
        var branch = await RequireBranchAsync(request.BranchId, ct);
        document.CompanyId = branch.CompanyId;
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(document).Property(d => d.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        var storedCosts = document.Lines.ToDictionary(l => l.Id, l => l.UnitCost);
        db.RequestLines.RemoveRange(document.Lines);
        document.Lines.Clear();
        Apply(document, request, await permissions.HasAsync(Permissions.Sensitive.ViewCost, ct), storedCosts);
        await db.SaveChangesAsync(ct);
        return ToDto(document);
    }

    private async Task<BranchInfo> RequireBranchAsync(Guid branchId, CancellationToken ct)
    {
        var branch = await organization.FindBranchAsync(branchId, ct);
        if (branch is null || !(await scopes.GetAsync(ct)).Allows(branchId))
        {
            throw ApiException.Validation("branchId", "UNKNOWN_BRANCH");
        }

        return branch;
    }

    private async Task<SampleRequest> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.Requests : db.Requests.AsNoTracking();
        var document = await query.Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(document.BranchId))
        {
            throw ApiException.NotFound();
        }

        return document;
    }

    /// <summary>
    /// Users who may not see costs may not set them either: such a user's lines keep the cost stored on
    /// the line with the same id (zero for a new line). Users who may see costs keep the stored one by
    /// leaving <c>unitCost</c> out.
    /// </summary>
    private void Apply(SampleRequest document, SaveSampleRequest request, bool canSetCost, IReadOnlyDictionary<Guid, decimal> storedCosts)
    {
        document.DocumentDate = request.DocumentDate;
        document.BranchId = request.BranchId;
        document.PartnerName = request.PartnerName.Trim();
        document.Reference = request.Reference;
        document.Notes = request.Notes;
        foreach (var line in request.Lines)
        {
            decimal? stored = line.Id is { } id && storedCosts.TryGetValue(id, out var cost) ? cost : null;
            var entity = new SampleRequestLine
            {
                DocumentId = document.Id,
                Description = line.Description.Trim(),
                Quantity = line.Quantity,
                UnitPrice = line.UnitPrice,
                DiscountPercent = line.DiscountPercent,
                UnitCost = (canSetCost ? line.UnitCost : null) ?? stored ?? 0,
            };
            document.Lines.Add(entity);
            db.RequestLines.Add(entity);
        }

        document.Recalculate();
    }

    /// <summary>
    /// The lines as Excel or PDF. Cost and margin are sensitive columns: the exporter leaves them out for users without "view cost"
    /// and "view margin", exactly as the JSON does (SPEC §4.1: screens, reports and exports).
    /// </summary>
    [HttpGet("{id:guid}/lines/export")]
    [HasPermission(SamplesModule.Requests, PermissionAction.Export)]
    public async Task<IActionResult> ExportLines(Guid id, [FromServices] ITableExporter exporter, [FromQuery] string format = "xlsx", [FromQuery] string lang = "ar",
        CancellationToken ct = default)
    {
        var document = await FindAsync(id, tracking: false, ct);
        var table = new ExportTable("samples.requestLines", "سطور الطلب", "Request lines",
        [
            new ExportColumn("description", "البيان", "Description"),
            new ExportColumn("quantity", "الكمية", "Quantity", ListFieldType.Number),
            new ExportColumn("unitPrice", "السعر", "Unit price", ListFieldType.Money),
            new ExportColumn("unitCost", "التكلفة", "Unit cost", ListFieldType.Money, Permissions.Sensitive.ViewCost),
            new ExportColumn("lineTotal", "الإجمالي", "Total", ListFieldType.Money),
            new ExportColumn("margin", "هامش الربح", "Margin", ListFieldType.Money, Permissions.Sensitive.ViewMargin),
        ],
        document.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, object?>)new Dictionary<string, object?>
        {
            ["description"] = l.Description, ["quantity"] = l.Quantity, ["unitPrice"] = l.UnitPrice, ["unitCost"] = l.UnitCost, ["lineTotal"] = l.LineTotal,
            ["margin"] = Margin(l),
        }).ToList(), document.DisplayNumber, document.DisplayNumber);
        var file = await exporter.ExportAsync(table, format, lang, ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    /// <summary>Price after discount minus cost: hidden without <c>sensitive.viewMargin</c>.</summary>
    internal static decimal Margin(SampleRequestLine l) => l.LineTotal - Math.Round(l.Quantity * l.UnitCost, 2, MidpointRounding.AwayFromZero);

    internal static SampleRequestDto ToDto(SampleRequest r) => new(r.Id, r.TypeKey, r.Number, r.DraftReference, r.Status, r.DocumentDate, r.CompanyId, r.BranchId,
        r.CurrencyCode, r.PartnerName, r.Reference, r.Notes, r.TotalAmount, r.ReversalOfId, r.ReversedById, r.CancellationReason,
        r.Lines.OrderBy(l => l.LineNo).Select(l => new SampleLineDto(l.Id, l.Description, l.Quantity, l.UnitPrice, l.DiscountPercent, l.UnitCost, l.LineTotal, Margin(l)))
            .ToList(),
        Convert.ToBase64String(r.RowVersion), r.Lines.Sum(Margin));
}

public sealed record FulfilmentLineDto(Guid Id, Guid? SourceLineId, string Description, decimal Quantity);

public sealed record SampleFulfilmentDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid BranchId,
    Guid? SourceRequestId, IReadOnlyList<FulfilmentLineDto> Lines, string RowVersion);

public sealed record CopyLine(Guid SourceLineId, decimal Quantity);

public sealed record CopyFromRequest(Guid SourceRequestId, DateOnly DocumentDate, IReadOnlyList<CopyLine> Lines);

public sealed record RemainingLineDto(Guid SourceLineId, string Description, decimal Ordered, decimal Taken, decimal Remaining);

[ApiController]
[Route("api/samples/fulfilments")]
public sealed class SampleFulfilmentsController(
    SamplesDbContext db,
    Makhazin.BuildingBlocks.Data.TenantDatabase database,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    IDataScopeProvider scopes) : ControllerBase
{
    [HttpGet("{id:guid}")]
    [HasPermission(SamplesModule.Fulfilments, PermissionAction.View)]
    public async Task<SampleFulfilmentDto> Get(Guid id, CancellationToken ct)
    {
        var f = await db.Fulfilments.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(f.BranchId))
        {
            throw ApiException.NotFound();
        }

        return ToDto(f);
    }

    /// <summary>What is left to fulfil on each line of a posted request (Copy From).</summary>
    [HttpGet("remaining/{requestId:guid}")]
    [HasPermission(SamplesModule.Fulfilments, PermissionAction.Create)]
    public async Task<IReadOnlyList<RemainingLineDto>> Remaining(Guid requestId, CancellationToken ct)
    {
        var request = await db.Requests.AsNoTracking().Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == requestId, ct) ?? throw ApiException.NotFound();
        var taken = await links.TakenQuantitiesAsync(SampleRequest.Type, request.Lines.Select(l => l.Id).ToList(), null, ct);
        return request.Lines.OrderBy(l => l.LineNo)
            .Select(l => new RemainingLineDto(l.Id, l.Description, l.Quantity, taken.GetValueOrDefault(l.Id), l.Quantity - taken.GetValueOrDefault(l.Id))).ToList();
    }

    /// <summary>Creates a fulfilment draft from a posted request, never taking more than remains on a line.</summary>
    [HttpPost("copy-from")]
    [HasPermission(SamplesModule.Fulfilments, PermissionAction.Create)]
    public async Task<SampleFulfilmentDto> CopyFrom(CopyFromRequest request, CancellationToken ct)
    {
        var source = await db.Requests.AsNoTracking().Include(r => r.Lines).FirstOrDefaultAsync(r => r.Id == request.SourceRequestId, ct)
                     ?? throw ApiException.NotFound();
        if (source.Status != DocumentStatus.Posted)
        {
            throw ApiException.Conflict(CoreErrorCodes.InvalidTransition, details: new { status = source.Status.ToString(), action = "copy" });
        }

        if (!(await scopes.GetAsync(ct)).Allows(source.BranchId))
        {
            throw ApiException.NotFound();
        }

        var taken = await links.TakenQuantitiesAsync(SampleRequest.Type, source.Lines.Select(l => l.Id).ToList(), null, ct);
        var fulfilment = new SampleFulfilment
        {
            TypeKey = SampleFulfilment.Type,
            SourceRequestId = source.Id,
            DocumentDate = request.DocumentDate,
            CompanyId = source.CompanyId,
            BranchId = source.BranchId,
            CurrencyCode = source.CurrencyCode,
            DraftReference = await numbering.NextDraftReferenceAsync(SampleFulfilment.Type, ct),
        };
        foreach (var copy in request.Lines.Where(l => l.Quantity > 0))
        {
            var line = source.Lines.FirstOrDefault(l => l.Id == copy.SourceLineId) ?? throw ApiException.Validation("lines", "UNKNOWN_LINE");
            var remaining = line.Quantity - taken.GetValueOrDefault(line.Id);
            if (copy.Quantity > remaining)
            {
                throw ApiException.Conflict(CoreErrorCodes.QuantityExceedsRemaining, details: new { line = line.Id, remaining });
            }

            var target = new SampleFulfilmentLine
            {
                DocumentId = fulfilment.Id,
                LineNo = fulfilment.Lines.Count + 1,
                SourceLineId = line.Id,
                Description = line.Description,
                Quantity = copy.Quantity,
            };
            fulfilment.Lines.Add(target);
            links.LinkLine(SampleRequest.Type, source.Id, line.Id, SampleFulfilment.Type, fulfilment.Id, target.Id, copy.Quantity);
        }

        if (fulfilment.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", "REQUIRED");
        }

        links.Link(SampleRequest.Type, source.Id, SampleFulfilment.Type, fulfilment.Id, DocumentLinkKind.CopiedFrom);
        db.Fulfilments.Add(fulfilment);

        // The draft and its links commit together on the scope's shared connection.
        await database.InTransactionAsync(async () =>
        {
            await db.SaveChangesAsync(ct);
            await links.SaveChangesAsync(ct);
        }, ct);
        return ToDto(fulfilment);
    }

    private static SampleFulfilmentDto ToDto(SampleFulfilment f) => new(f.Id, f.Number, f.DraftReference, f.Status, f.DocumentDate, f.BranchId, f.SourceRequestId,
        f.Lines.OrderBy(l => l.LineNo).Select(l => new FulfilmentLineDto(l.Id, l.SourceLineId, l.Description, l.Quantity)).ToList(), Convert.ToBase64String(f.RowVersion));
}
