using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Tax.Application;

internal static class TaxListOptions
{
    public static readonly IReadOnlyList<ListOption> Kinds =
    [
        new("Vat", "ضريبة قيمة مضافة", "VAT"), new("ZeroRated", "سعر صفر", "Zero rated"), new("Exempt", "معفى", "Exempt"),
        new("OutOfScope", "غير خاضع", "Out of scope"), new("TableTax", "ضريبة جدول", "Table tax"), new("Withholding", "خصم تحت الحساب", "Withholding"),
        new("Other", "ضرائب ورسوم أخرى", "Other taxes and fees"),
    ];

    public static readonly IReadOnlyList<ListOption> Directions = [new("Output", "مخرجات (مبيعات)", "Output (sales)"), new("Input", "مدخلات (مشتريات)", "Input (purchases)")];
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class TaxCodeRow
{
    public Guid Id { get; set; }
    public string Country { get; set; } = "";
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public TaxKind Kind { get; set; }
    public decimal? CurrentRate { get; set; }
    public string? AuthorityTaxType { get; set; }
    public string? AuthoritySubtype { get; set; }
    public string? Category { get; set; }
    public string? ExemptionReasonCode { get; set; }
    public bool IsActive { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

internal sealed class TaxCodesList : ListSource<TaxCodeRow>
{
    public override string Key => "tax.codes";
    public override string ModuleKey => ModuleKeys.Tax;
    public override string ViewPermission => Permissions.Key(TaxModule.Codes, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TaxModule.Codes, PermissionAction.Export);
    public override string? CustomFieldEntityType => TaxCode.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("country", "الدولة", "Country", ListFieldType.Text, Groupable: true),
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: TaxListOptions.Kinds),
        new("currentRate", "النسبة الحالية", "Current rate", ListFieldType.Number, Filterable: false, Sortable: false),
        new("authorityTaxType", "نوع الضريبة (المنظومة)", "ETA tax type", ListFieldType.Text, Groupable: true),
        new("authoritySubtype", "النوع الفرعي", "ETA subtype", ListFieldType.Text),
        new("category", "فئة ضريبة القيمة المضافة", "VAT category", ListFieldType.Text, Groupable: true),
        new("exemptionReasonCode", "سبب الإعفاء", "Exemption reason", ListFieldType.Text, Hidden: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("createdAt", "تاريخ الإضافة", "Added", ListFieldType.DateTime, Hidden: true),
    ];

    public override Task<IQueryable<TaxCodeRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TaxDbContext>();
        var today = DateOnly.FromDateTime(services.GetRequiredService<TimeProvider>().GetUtcNow().UtcDateTime);
        return Task.FromResult(db.Codes.AsNoTracking().Select(c => new TaxCodeRow
        {
            Id = c.Id, Country = c.Country, Code = c.Code, NameAr = c.NameAr, NameEn = c.NameEn, Kind = c.Kind,
            CurrentRate = db.Rates.Where(r => r.TaxCodeId == c.Id && r.ValidFrom <= today && (r.ValidTo == null || r.ValidTo >= today)).Select(r => (decimal?)r.Rate).FirstOrDefault(),
            AuthorityTaxType = c.AuthorityTaxType, AuthoritySubtype = c.AuthoritySubtype, Category = c.Category, ExemptionReasonCode = c.ExemptionReasonCode,
            IsActive = c.IsActive, CreatedAt = c.CreatedAt,
        }));
    }
}

public sealed class TaxCategoryRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public int CodeCount { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class TaxCategoriesList : ListSource<TaxCategoryRow>
{
    public override string Key => "tax.categories";
    public override string ModuleKey => ModuleKeys.Tax;
    public override string ViewPermission => Permissions.Key(TaxModule.Categories, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TaxModule.Categories, PermissionAction.Export);
    public override string? CustomFieldEntityType => TaxCategory.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("codeCount", "عدد الضرائب", "Taxes", ListFieldType.Number),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override Task<IQueryable<TaxCategoryRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TaxDbContext>();
        return Task.FromResult(db.Categories.AsNoTracking().Select(c => new TaxCategoryRow
        {
            Id = c.Id, Code = c.Code, NameAr = c.NameAr, NameEn = c.NameEn, CodeCount = c.Codes.Count, IsActive = c.IsActive,
        }));
    }
}

public sealed class TaxEntryRow
{
    public Guid Id { get; set; }
    public DateOnly Date { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string? TaxRegistrationNumber { get; set; }
    public TaxDirection Direction { get; set; }
    public TaxDocumentKind Kind { get; set; }
    public string SourceType { get; set; } = "";
    public Guid SourceId { get; set; }
    public string? SourceNumber { get; set; }
    public Guid? PartnerId { get; set; }
    public string? PartyName { get; set; }
    public string? PartyTaxNumber { get; set; }
    public string Code { get; set; } = "";
    public TaxKind TaxKind { get; set; }
    public decimal Rate { get; set; }
    public string Category { get; set; } = "";
    public string CurrencyCode { get; set; } = "";
    public decimal BaseAmount { get; set; }
    public decimal TaxAmount { get; set; }
    public decimal BaseAmountBase { get; set; }
    public decimal TaxAmountBase { get; set; }
    public bool IsReversal { get; set; }
}

/// <summary>The tax register, in the user's branches.</summary>
internal sealed class TaxEntriesList : ListSource<TaxEntryRow>
{
    public override string Key => "tax.entries";
    public override string ModuleKey => ModuleKeys.Tax;
    public override string ViewPermission => Permissions.Key(TaxModule.Ledger, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TaxModule.Ledger, PermissionAction.Export);
    public override string DefaultSort => "date";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("date", "التاريخ", "Date", ListFieldType.Date),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("taxRegistrationNumber", "التسجيل الضريبي", "Tax registration", ListFieldType.Text, Groupable: true, Hidden: true),
        new("direction", "الاتجاه", "Direction", ListFieldType.Enum, Groupable: true, Options: TaxListOptions.Directions),
        new("kind", "نوع المستند", "Document kind", ListFieldType.Enum, Groupable: true,
            Options: [new("Invoice", "فاتورة", "Invoice"), new("SimplifiedInvoice", "فاتورة مبسطة", "Simplified invoice"), new("CreditNote", "إشعار دائن", "Credit note"),
                new("DebitNote", "إشعار مدين", "Debit note")]),
        new("sourceType", "نوع المصدر", "Source type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("sourceId", "المصدر", "Source", ListFieldType.Id, Hidden: true),
        new("sourceNumber", "رقم المستند", "Document no.", ListFieldType.Text, Searchable: true),
        new("partnerId", "الشريك", "Partner", ListFieldType.Id, Hidden: true),
        new("partyName", "الطرف", "Party", ListFieldType.Text, Searchable: true),
        new("partyTaxNumber", "الرقم الضريبي للطرف", "Party tax no.", ListFieldType.Text, Searchable: true),
        new("code", "كود الضريبة", "Tax code", ListFieldType.Text, Groupable: true),
        new("taxKind", "نوع الضريبة", "Tax kind", ListFieldType.Enum, Groupable: true, Options: TaxListOptions.Kinds),
        new("rate", "النسبة", "Rate", ListFieldType.Number),
        new("category", "الفئة", "Category", ListFieldType.Text, Groupable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true, Hidden: true),
        new("baseAmount", "الوعاء", "Base", ListFieldType.Money, Hidden: true),
        new("taxAmount", "الضريبة", "Tax", ListFieldType.Money, Hidden: true),
        new("baseAmountBase", "الوعاء (عملة الأساس)", "Base (base currency)", ListFieldType.Money),
        new("taxAmountBase", "الضريبة (عملة الأساس)", "Tax (base currency)", ListFieldType.Money),
        new("isReversal", "عكس", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<TaxEntryRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TaxDbContext>();
        var scope = await services.GetRequiredService<IDataScopeProvider>().GetAsync(ct);
        var entries = db.Entries.AsNoTracking();
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            entries = entries.Where(e => branches.Contains(e.BranchId));
        }

        return entries.Select(e => new TaxEntryRow
        {
            Id = e.Id, Date = e.Date, CompanyId = e.CompanyId, BranchId = e.BranchId, TaxRegistrationNumber = e.TaxRegistrationNumber, Direction = e.Direction, Kind = e.Kind,
            SourceType = e.SourceType, SourceId = e.SourceId, SourceNumber = e.SourceNumber, PartnerId = e.PartnerId, PartyName = e.PartyName, PartyTaxNumber = e.PartyTaxNumber,
            Code = e.Code, TaxKind = e.TaxKind, Rate = e.Rate, Category = e.Category, CurrencyCode = e.CurrencyCode, BaseAmount = e.BaseAmount, TaxAmount = e.TaxAmount,
            BaseAmountBase = e.BaseAmountBase, TaxAmountBase = e.TaxAmountBase, IsReversal = e.ReversalOfId != null,
        });
    }
}

// ------------------------------------------------------------------------------------------------
// Search
// ------------------------------------------------------------------------------------------------

internal sealed class TaxCodeSearch(TaxDbContext db) : ISearchProvider
{
    public string Key => "tax.codes";
    public string ModuleKey => ModuleKeys.Tax;
    public string GroupAr => "أكواد الضرائب";
    public string GroupEn => "Tax codes";
    public string Permission => Permissions.Key(TaxModule.Codes, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct) =>
        await db.Codes.AsNoTracking()
            .Where(c => c.Code.Contains(term) || EF.Functions.Collate(c.NameAr, "Arabic_CI_AI").Contains(term) || c.NameEn.Contains(term)
                        || (c.AuthoritySubtype != null && c.AuthoritySubtype.Contains(term)) || (c.ExemptionReasonCode != null && c.ExemptionReasonCode.Contains(term)))
            .OrderBy(c => c.Code).Take(take)
            .Select(c => new SearchHit(c.Id, c.Code + " · " + c.NameAr, c.Country + " · " + c.NameEn, "/tax/codes/" + c.Id))
            .ToListAsync(ct);
}

internal sealed class TaxCategorySearch(TaxDbContext db) : ISearchProvider
{
    public string Key => "tax.categories";
    public string ModuleKey => ModuleKeys.Tax;
    public string GroupAr => "فئات الضرائب";
    public string GroupEn => "Tax categories";
    public string Permission => Permissions.Key(TaxModule.Categories, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct) =>
        await db.Categories.AsNoTracking()
            .Where(c => c.Code.Contains(term) || EF.Functions.Collate(c.NameAr, "Arabic_CI_AI").Contains(term) || c.NameEn.Contains(term))
            .OrderBy(c => c.Code).Take(take)
            .Select(c => new SearchHit(c.Id, c.Code + " · " + c.NameAr, c.NameEn, "/tax/categories/" + c.Id))
            .ToListAsync(ct);
}

// ------------------------------------------------------------------------------------------------
// Recycle bin
// ------------------------------------------------------------------------------------------------

internal sealed class TaxCodeRecyclable(TaxDbContext db) : SoftDeleteRecyclable<TaxDbContext, TaxCode>(db)
{
    public override string EntityType => TaxCode.EntityType;
    public override string ModuleKey => ModuleKeys.Tax;
    public override string NameAr => "كود ضريبة";
    public override string NameEn => "Tax code";
    public override string Permission => Permissions.Key(TaxModule.Codes, PermissionAction.Edit);

    protected override string TitleOf(TaxCode entity) => $"{entity.Country} · {entity.Code} · {entity.NameAr}";
}

internal sealed class TaxCategoryRecyclable(TaxDbContext db) : SoftDeleteRecyclable<TaxDbContext, TaxCategory>(db)
{
    public override string EntityType => TaxCategory.EntityType;
    public override string ModuleKey => ModuleKeys.Tax;
    public override string NameAr => "فئة ضريبة";
    public override string NameEn => "Tax category";
    public override string Permission => Permissions.Key(TaxModule.Categories, PermissionAction.Edit);

    protected override string TitleOf(TaxCategory entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Import
// ------------------------------------------------------------------------------------------------

/// <summary>New tax codes from Excel or CSV, each with its first rate.</summary>
internal sealed class TaxCodesImport : IImportDefinition
{
    public string Key => "tax.codes";
    public string ModuleKey => ModuleKeys.Tax;
    public string NameAr => "أكواد الضرائب";
    public string NameEn => "Tax codes";
    public string Permission => Permissions.Key(TaxModule.Codes, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("country", "الدولة", "Country", ImportColumnType.Text, true, "EG", MaxLength: 2),
        new("code", "الكود", "Code", ImportColumnType.Text, true, "VAT14", MaxLength: 30),
        new("nameAr", "الاسم بالعربي", "Arabic name", ImportColumnType.Text, true, "ضريبة القيمة المضافة 14%"),
        new("nameEn", "الاسم بالإنجليزي", "English name", ImportColumnType.Text, false, "VAT 14%"),
        new("kind", "النوع", "Kind", ImportColumnType.Text, true, "Vat", MaxLength: 20),
        new("rate", "النسبة", "Rate", ImportColumnType.Number, true, "14"),
        new("validFrom", "سارية من", "Valid from", ImportColumnType.Date, true, "2017-07-01"),
        new("authorityTaxType", "نوع الضريبة (المنظومة)", "ETA tax type", ImportColumnType.Text, false, "T1", MaxLength: 10),
        new("authoritySubtype", "النوع الفرعي", "ETA subtype", ImportColumnType.Text, false, "V009", MaxLength: 20),
        new("category", "فئة ضريبة القيمة المضافة", "VAT category", ImportColumnType.Text, false, "S", MaxLength: 2),
        new("exemptionReasonCode", "سبب الإعفاء", "Exemption reason", ImportColumnType.Text, false, "", MaxLength: 30),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TaxDbContext>();
        var existing = (await db.Codes.AsNoTracking().Select(c => c.Country + "|" + c.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var errors = new List<ImportRowError>();
        foreach (var row in rows)
        {
            var key = $"{row.Text("country")}|{row.Text("code")}";
            if (existing.Contains(key) || !seen.Add(key))
            {
                errors.Add(new ImportRowError(row.RowNumber, "code", "DUPLICATE_CODE"));
            }

            if (!Enum.TryParse<TaxKind>(row.Text("kind"), true, out _))
            {
                errors.Add(new ImportRowError(row.RowNumber, "kind", "INVALID"));
            }

            if (row.Number("rate") is < 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "rate", "MUST_BE_POSITIVE"));
            }

            if (row.Text("country") is not { Length: 2 } country || !country.All(char.IsAsciiLetter))
            {
                errors.Add(new ImportRowError(row.RowNumber, "country", "INVALID"));
            }

            if (row.Text("category") is { } category && category.ToUpperInvariant() is not ("S" or "Z" or "E" or "O"))
            {
                errors.Add(new ImportRowError(row.RowNumber, "category", "INVALID"));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var codes = services.GetRequiredService<TaxCodeService>();
        foreach (var row in rows)
        {
            await codes.SaveAsync(null, new SaveTaxCodeRequest(row.Text("country")!, row.Text("code")!, row.Text("nameAr")!, row.Text("nameEn"),
                Enum.Parse<TaxKind>(row.Text("kind")!, true), AuthorityTaxType: row.Text("authorityTaxType"), AuthoritySubtype: row.Text("authoritySubtype"),
                Category: row.Text("category"), ExemptionReasonCode: row.Text("exemptionReasonCode"), Rate: row.Number("rate"), ValidFrom: row.Date("validFrom")), ct);
        }

        return rows.Count;
    }
}
