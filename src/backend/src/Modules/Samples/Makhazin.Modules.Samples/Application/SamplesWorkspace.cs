using System.Globalization;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Samples.Domain;
using Makhazin.Modules.Samples.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Samples.Application;

public sealed class SampleRequestRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid BranchId { get; set; }
    public string PartnerName { get; set; } = "";
    public decimal TotalAmount { get; set; }
    public decimal TotalMargin { get; set; }
}

/// <summary>The sample requests grid: every list feature (filters, group-by with totals, custom fields, export).</summary>
internal sealed class SampleRequestsList : ListSource<SampleRequestRow>
{
    public override string Key => "samples.requests";
    public override string ModuleKey => ModuleKeys.Samples;
    public override string ViewPermission => Permissions.Key(SamplesModule.Requests, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SamplesModule.Requests, PermissionAction.Export);
    public override string? CustomFieldEntityType => SampleRequest.Type;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options:
        [
            new("Draft", "مسودة", "Draft"), new("PendingApproval", "في انتظار الاعتماد", "Pending approval"), new("Approved", "معتمد", "Approved"),
            new("Posted", "مرحّل", "Posted"), new("Cancelled", "ملغي", "Cancelled"),
        ]),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerName", "الطرف", "Partner", ListFieldType.Text, Searchable: true, Groupable: true),
        new("totalAmount", "الإجمالي", "Total", ListFieldType.Money),
        // Field-level hiding: the margin column disappears from the grid and its exports without "view margin" (SPEC §4.1).
        new("totalMargin", "هامش الربح", "Margin", ListFieldType.Money, Filterable: false, SensitivePermission: Permissions.Sensitive.ViewMargin),
    ];

    public override async Task<IQueryable<SampleRequestRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var scope = await services.GetRequiredService<IDataScopeProvider>().GetAsync(ct);
        var query = services.GetRequiredService<SamplesDbContext>().Requests.AsQueryable();
        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(r => allowed.Contains(r.BranchId));
        }

        return query.Select(r => new SampleRequestRow
        {
            Id = r.Id, Number = r.Number, DraftReference = r.DraftReference, Status = r.Status, DocumentDate = r.DocumentDate, BranchId = r.BranchId,
            PartnerName = r.PartnerName, TotalAmount = r.TotalAmount,
            TotalMargin = r.TotalAmount - r.Lines.Sum(l => l.Quantity * l.UnitCost),
        });
    }
}

internal sealed class SampleRequestPrint(SamplesDbContext db, IDataScopeProvider scopes) : IPrintModelProvider
{
    public string DocumentTypeKey => SampleRequest.Type;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var r = await db.Requests.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(r.BranchId))
        {
            throw ApiException.NotFound();
        }

        string Money(decimal v) => v.ToString("#,##0.00", CultureInfo.InvariantCulture);
        return new PrintModel("طلب تجريبي", "Sample request", r.DisplayNumber, r.DocumentDate, r.CompanyId, r.BranchId, r.CurrencyCode,
            [
                new PrintField("partner", "الطرف", "Partner", r.PartnerName),
                new PrintField("reference", "المرجع", "Reference", r.Reference),
            ],
            [
                new PrintColumn("line", "#", "#", Numeric: true),
                new PrintColumn("description", "البيان", "Description"),
                new PrintColumn("quantity", "الكمية", "Qty", Numeric: true),
                new PrintColumn("price", "السعر", "Price", Numeric: true),
                new PrintColumn("discount", "الخصم %", "Disc. %", Numeric: true),
                new PrintColumn("total", "الإجمالي", "Total", Numeric: true),
            ],
            r.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
                ["description"] = l.Description,
                ["quantity"] = l.Quantity.ToString("0.###", CultureInfo.InvariantCulture),
                ["price"] = Money(l.UnitPrice),
                ["discount"] = l.DiscountPercent.ToString("0.##", CultureInfo.InvariantCulture),
                ["total"] = Money(l.LineTotal),
            }).ToList(),
            [new PrintField("total", "الإجمالي", "Total", $"{Money(r.TotalAmount)} {r.CurrencyCode}")],
            r.TotalAmount, r.Notes, r.Status.ToString());
    }
}

internal sealed class SampleRequestSearch(SamplesDbContext db, IDataScopeProvider scopes) : ISearchProvider
{
    public string Key => "samples.requests";
    public string ModuleKey => ModuleKeys.Samples;
    public string GroupAr => "الطلبات التجريبية";
    public string GroupEn => "Sample requests";
    public string Permission => Permissions.Key(SamplesModule.Requests, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        var allowed = scope.BranchIds.ToList();
        return await db.Requests.AsNoTracking()
            .Where(r => scope.AllBranches || allowed.Contains(r.BranchId))
            .Where(r => (r.Number != null && r.Number.Contains(term)) || r.DraftReference.Contains(term) || EF.Functions.Collate(r.PartnerName, "Arabic_CI_AI").Contains(term))
            .OrderByDescending(r => r.DocumentDate).Take(take)
            .Select(r => new SearchHit(r.Id, r.Number ?? r.DraftReference, r.PartnerName, "/samples/requests/" + r.Id))
            .ToListAsync(ct);
    }
}

/// <summary>Deleted draft requests (posted documents are never deleted).</summary>
internal sealed class SampleRequestRecyclable(SamplesDbContext db) : SoftDeleteRecyclable<SamplesDbContext, SampleRequest>(db)
{
    public override string EntityType => SampleRequest.Type;
    public override string ModuleKey => ModuleKeys.Samples;
    public override string NameAr => "طلب تجريبي";
    public override string NameEn => "Sample request";
    public override string Permission => Permissions.Key(SamplesModule.Requests, PermissionAction.Edit);

    protected override IQueryable<SampleRequest> Deleted(IQueryable<SampleRequest> query) => query.Where(r => r.Status == DocumentStatus.Draft);

    protected override string TitleOf(SampleRequest entity) => $"{entity.DraftReference} · {entity.PartnerName}";
}

/// <summary>Draft sample requests from Excel, one line each.</summary>
internal sealed class SampleRequestsImport : IImportDefinition
{
    public string Key => "samples.requests";
    public string ModuleKey => ModuleKeys.Samples;
    public string NameAr => "الطلبات التجريبية";
    public string NameEn => "Sample requests";
    public string Permission => Permissions.Key(SamplesModule.Requests, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("date", "التاريخ", "Date", ImportColumnType.Date, true, "2026-11-22"),
        new("branchCode", "كود الفرع", "Branch code", ImportColumnType.Text, true, "MAIN"),
        new("partner", "الطرف", "Partner", ImportColumnType.Text, true, "شركة النور"),
        new("description", "البيان", "Description", ImportColumnType.Text, true, "صنف"),
        new("quantity", "الكمية", "Quantity", ImportColumnType.Number, true, "1"),
        new("price", "السعر", "Price", ImportColumnType.Number, true, "100"),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var branches = (await services.GetRequiredService<IOrganizationDirectory>().ListBranchesAsync(ct)).Select(b => b.Code).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var errors = new List<ImportRowError>();
        foreach (var row in rows)
        {
            if (!branches.Contains(row.Text("branchCode")!))
            {
                errors.Add(new ImportRowError(row.RowNumber, "branchCode", "UNKNOWN_BRANCH"));
            }

            if (row.Number("quantity") <= 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "quantity", "MUST_BE_POSITIVE"));
            }

            if (row.Number("price") < 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "price", "MUST_NOT_BE_NEGATIVE"));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SamplesDbContext>();
        var numbering = services.GetRequiredService<IDocumentNumbering>();
        var branches = (await services.GetRequiredService<IOrganizationDirectory>().ListBranchesAsync(ct)).ToDictionary(b => b.Code, StringComparer.OrdinalIgnoreCase);
        var companies = (await services.GetRequiredService<IOrganizationDirectory>().ListCompaniesAsync(ct)).ToDictionary(c => c.Id);
        foreach (var row in rows)
        {
            var branch = branches[row.Text("branchCode")!];
            var request = new SampleRequest
            {
                TypeKey = SampleRequest.Type,
                DocumentDate = row.Date("date")!.Value,
                CompanyId = branch.CompanyId,
                BranchId = branch.Id,
                CurrencyCode = companies.GetValueOrDefault(branch.CompanyId)?.BaseCurrency ?? "EGP",
                PartnerName = row.Text("partner")!,
                DraftReference = await numbering.NextDraftReferenceAsync(SampleRequest.Type, ct),
            };
            request.Lines.Add(new SampleRequestLine
            {
                DocumentId = request.Id,
                Description = row.Text("description")!,
                Quantity = row.Number("quantity")!.Value,
                UnitPrice = row.Number("price")!.Value,
            });
            request.Recalculate();
            db.Requests.Add(request);
        }

        await db.SaveChangesAsync(ct);
        return rows.Count;
    }
}
