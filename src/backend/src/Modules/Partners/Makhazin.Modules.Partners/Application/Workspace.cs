using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Partners.Application;

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class PartnerRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public PartnerType Type { get; set; }
    public bool IsCustomer { get; set; }
    public bool IsVendor { get; set; }
    public string Country { get; set; } = "";
    public string? TaxNumber { get; set; }
    public string? NationalId { get; set; }
    public string? CommercialRegistration { get; set; }
    public string? Region { get; set; }
    public string? CurrencyCode { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public string? GroupName { get; set; }
    public Guid? PaymentTermId { get; set; }
    public string? Phone { get; set; }
    public string? Mobile { get; set; }
    public string? Email { get; set; }
    public bool IsActive { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

internal sealed class PartnersList : ListSource<PartnerRow>
{
    public override string Key => "bp.partners";
    public override string ModuleKey => ModuleKeys.Partners;
    public override string ViewPermission => Permissions.Key(PartnersModule.Partners, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PartnersModule.Partners, PermissionAction.Export);
    public override string? CustomFieldEntityType => Partner.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("type", "النوع", "Type", ListFieldType.Enum, Groupable: true, Options:
            [new("Business", "منشأة", "Business"), new("Person", "فرد", "Person"), new("Foreign", "أجنبي", "Foreign")]),
        new("isCustomer", "عميل", "Customer", ListFieldType.Boolean, Groupable: true),
        new("isVendor", "مورد", "Vendor", ListFieldType.Boolean, Groupable: true),
        new("country", "الدولة", "Country", ListFieldType.Text, Groupable: true),
        new("taxNumber", "الرقم الضريبي", "Tax number", ListFieldType.Text, Searchable: true),
        new("nationalId", "الرقم القومي", "National ID", ListFieldType.Text, Searchable: true, Hidden: true),
        new("commercialRegistration", "السجل التجاري", "Commercial registration", ListFieldType.Text, Searchable: true, Hidden: true),
        new("region", "المنطقة", "Region", ListFieldType.Text, Groupable: true, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("partnerGroupId", "المجموعة", "Group", ListFieldType.Id, Groupable: true, Hidden: true),
        new("groupName", "المجموعة", "Group", ListFieldType.Text, Groupable: true),
        new("paymentTermId", "شروط الدفع", "Payment terms", ListFieldType.Id, Hidden: true),
        new("phone", "الهاتف", "Phone", ListFieldType.Text, Searchable: true),
        new("mobile", "الموبايل", "Mobile", ListFieldType.Text, Searchable: true),
        new("email", "البريد الإلكتروني", "Email", ListFieldType.Text, Searchable: true, Hidden: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("createdAt", "تاريخ الإضافة", "Added", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<PartnerRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var partners = await services.GetRequiredService<PartnerAccess>().PartnersAsync(db.Partners, ct);
        return from p in partners
               join g in db.PartnerGroups on p.PartnerGroupId equals g.Id into gg
               from g in gg.DefaultIfEmpty()
               select new PartnerRow
               {
                   Id = p.Id, Code = p.Code, NameAr = p.NameAr, NameEn = p.NameEn, Type = p.Type,
                   IsCustomer = p.Roles.Any(r => r.Role == PartnerRole.Customer), IsVendor = p.Roles.Any(r => r.Role == PartnerRole.Vendor),
                   Country = p.Country, TaxNumber = p.TaxNumber, NationalId = p.NationalId, CommercialRegistration = p.CommercialRegistration, Region = p.Region,
                   CurrencyCode = p.CurrencyCode, PartnerGroupId = p.PartnerGroupId, GroupName = g == null ? null : g.NameAr, PaymentTermId = p.PaymentTermId,
                   Phone = p.Phone, Mobile = p.Mobile, Email = p.Email, IsActive = p.IsActive, CreatedAt = p.CreatedAt,
               };
    }
}

public sealed class OpenItemRow
{
    public Guid Id { get; set; }
    public long EntryNumber { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid PartnerId { get; set; }
    public string PartnerCode { get; set; } = "";
    public string PartnerName { get; set; } = "";
    public PartnerRole Role { get; set; }
    public PartnerEntryKind Kind { get; set; }
    public string SourceType { get; set; } = "";
    public string? SourceNumber { get; set; }
    public DateOnly Date { get; set; }
    public DateOnly DueDate { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal ExchangeRate { get; set; }
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
    public decimal Remaining { get; set; }
    public decimal RemainingBase { get; set; }
    public bool IsOpen { get; set; }
    public bool IsReversal { get; set; }
    public bool OnHold { get; set; }
    public Guid SourceId { get; set; }
    public Guid AccountId { get; set; }
}

/// <summary>Every subledger item (open and closed), in the user's branches.</summary>
internal sealed class OpenItemsList : ListSource<OpenItemRow>
{
    public override string Key => "bp.openItems";
    public override string ModuleKey => ModuleKeys.Partners;
    public override string ViewPermission => Permissions.Key(PartnersModule.Ledger, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PartnersModule.Ledger, PermissionAction.Export);
    public override string DefaultSort => "dueDate";

    private static readonly IReadOnlyList<ListOption> Kinds = Enum.GetNames<PartnerEntryKind>().Select(n => new ListOption(n, n, n)).ToList();

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("entryNumber", "رقم الحركة", "Entry no.", ListFieldType.Number),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerId", "الطرف", "Partner", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerCode", "كود الطرف", "Partner code", ListFieldType.Text, Searchable: true),
        new("partnerName", "اسم الطرف", "Partner", ListFieldType.Text, Groupable: true, Searchable: true),
        new("role", "الدفتر", "Ledger", ListFieldType.Enum, Groupable: true, Options: [new("Customer", "العملاء", "Customers"), new("Vendor", "الموردون", "Vendors")]),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: Kinds),
        new("sourceType", "نوع المستند", "Document type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("sourceNumber", "رقم المستند", "Document no.", ListFieldType.Text, Searchable: true),
        new("date", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("dueDate", "تاريخ الاستحقاق", "Due date", ListFieldType.Date, Groupable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("exchangeRate", "سعر الصرف", "Rate", ListFieldType.Number, Hidden: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("amountBase", "المبلغ بالعملة الأساسية", "Base amount", ListFieldType.Money, Hidden: true),
        new("remaining", "المتبقي", "Remaining", ListFieldType.Money),
        new("remainingBase", "المتبقي بالعملة الأساسية", "Remaining (base)", ListFieldType.Money),
        new("isOpen", "مفتوح", "Open", ListFieldType.Boolean, Groupable: true),
        new("isReversal", "إلغاء", "Cancellation", ListFieldType.Boolean, Hidden: true),
        new("onHold", "موقوف عن السداد", "On hold", ListFieldType.Boolean, Groupable: true),
        new("sourceId", "المستند", "Document", ListFieldType.Id, Hidden: true),
        new("accountId", "الحساب", "Account", ListFieldType.Id, Groupable: true, Hidden: true),
    ];

    public override async Task<IQueryable<OpenItemRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var entries = await services.GetRequiredService<PartnerAccess>().EntriesAsync(db.LedgerEntries, ct);
        return from e in entries
               join p in db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]) on e.PartnerId equals p.Id
               select new OpenItemRow
               {
                   Id = e.Id, EntryNumber = e.EntryNumber, CompanyId = e.CompanyId, BranchId = e.BranchId, PartnerId = e.PartnerId, PartnerCode = p.Code, PartnerName = p.NameAr,
                   Role = e.Role, Kind = e.Kind, SourceType = e.SourceType, SourceNumber = e.SourceNumber, Date = e.Date, DueDate = e.DueDate, CurrencyCode = e.CurrencyCode,
                   ExchangeRate = e.ExchangeRate, Amount = e.Amount, AmountBase = e.AmountBase, Remaining = e.Remaining, RemainingBase = e.RemainingBase, IsOpen = e.IsOpen,
                   IsReversal = e.ReversalOfEntryId != null, SourceId = e.SourceId, AccountId = e.AccountId,
                   OnHold = e.IsOpen && db.PaymentHolds.Any(h => h.ReleasedAt == null && h.SourceType == e.SourceType && h.SourceId == e.SourceId),
               };
    }
}

public sealed class SettlementRow
{
    public Guid Id { get; set; }
    public long Number { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid PartnerId { get; set; }
    public string PartnerName { get; set; } = "";
    public PartnerRole Role { get; set; }
    public string CurrencyCode { get; set; } = "";
    public DateOnly Date { get; set; }
    public SettlementKind Kind { get; set; }
    public SettlementStatus Status { get; set; }
    public decimal Amount { get; set; }
    public decimal FxDifference { get; set; }
    public string? SourceNumber { get; set; }
    public DateOnly? UnappliedOn { get; set; }
}

internal sealed class SettlementsList : ListSource<SettlementRow>
{
    public override string Key => "bp.settlements";
    public override string ModuleKey => ModuleKeys.Partners;
    public override string ViewPermission => Permissions.Key(PartnersModule.Settlements, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PartnersModule.Settlements, PermissionAction.Export);
    public override string DefaultSort => "date";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "رقم التسوية", "Settlement no.", ListFieldType.Number),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerId", "الطرف", "Partner", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerName", "اسم الطرف", "Partner", ListFieldType.Text, Groupable: true, Searchable: true),
        new("role", "الدفتر", "Ledger", ListFieldType.Enum, Groupable: true, Options: [new("Customer", "العملاء", "Customers"), new("Vendor", "الموردون", "Vendors")]),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("date", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options:
            [new("Manual", "يدوية", "Manual"), new("Document", "من مستند", "From a document"), new("Reversal", "إلغاء", "Cancellation")]),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options:
            [new("Applied", "مطبقة", "Applied"), new("Unapplied", "ملغاة", "Unapplied")]),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("fxDifference", "فروق العملة", "FX difference", ListFieldType.Money),
        new("sourceNumber", "المستند", "Document", ListFieldType.Text, Searchable: true),
        new("unappliedOn", "تاريخ الإلغاء", "Unapplied on", ListFieldType.Date, Hidden: true),
    ];

    public override async Task<IQueryable<SettlementRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var settlements = await services.GetRequiredService<PartnerAccess>().SettlementsAsync(db.Settlements, ct);
        return from s in settlements
               join p in db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]) on s.PartnerId equals p.Id
               select new SettlementRow
               {
                   Id = s.Id, Number = s.Number, CompanyId = s.CompanyId, BranchId = s.BranchId, PartnerId = s.PartnerId, PartnerName = p.NameAr, Role = s.Role,
                   CurrencyCode = s.CurrencyCode, Date = s.Date, Kind = s.Kind, Status = s.Status, Amount = s.Amount, FxDifference = s.FxDifference,
                   SourceNumber = s.SourceNumber, UnappliedOn = s.UnappliedOn,
               };
    }
}

// ------------------------------------------------------------------------------------------------
// Search: name, code, tax number, phone (Arabic-normalized)
// ------------------------------------------------------------------------------------------------

internal sealed class PartnerSearch(PartnersDbContext db, PartnerAccess access) : ISearchProvider
{
    public string Key => "bp.partners";
    public string ModuleKey => ModuleKeys.Partners;
    public string GroupAr => "العملاء والموردون";
    public string GroupEn => "Customers and vendors";
    public string Permission => Permissions.Key(PartnersModule.Partners, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var digits = PhoneKeys.Normalize(term) ?? TaxIds.Digits(term);
        var partners = await access.PartnersAsync(db.Partners.AsNoTracking(), ct);
        return await partners
            .Where(p => p.SearchText.Contains(normalized) || p.Code.StartsWith(term)
                        || (digits != null && (p.TaxKey!.StartsWith(digits) || p.PhoneKey!.Contains(digits) || p.MobileKey!.Contains(digits))))
            .OrderBy(p => p.Code).Take(take)
            .Select(p => new SearchHit(p.Id, p.Code + " · " + p.NameAr, p.NameEn, "/partners/" + p.Id))
            .ToListAsync(ct);
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: partners without ledger entries
// ------------------------------------------------------------------------------------------------

internal sealed class PartnerRecyclable(PartnersDbContext db) : SoftDeleteRecyclable<PartnersDbContext, Partner>(db)
{
    public override string EntityType => Partner.EntityType;
    public override string ModuleKey => ModuleKeys.Partners;
    public override string NameAr => "عميل / مورد";
    public override string NameEn => "Customer / vendor";
    public override string Permission => Permissions.Key(PartnersModule.Partners, PermissionAction.Edit);

    protected override string TitleOf(Partner entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Posting groups for the general ledger's posting setup
// ------------------------------------------------------------------------------------------------

internal sealed class PartnerGroupSource(PartnersDbContext db) : IPostingGroupSource
{
    public PostingGroupKind Kind => PostingGroupKind.Partner;

    public async Task<IReadOnlyList<PostingGroupInfo>> ListAsync(CancellationToken ct = default) =>
        await db.PartnerGroups.AsNoTracking().OrderBy(g => g.Code).Select(g => new PostingGroupInfo(g.Id, g.Code, g.NameAr, g.NameEn, g.IsActive)).ToListAsync(ct);
}

// ------------------------------------------------------------------------------------------------
// Period-end FX revaluation of open foreign-currency items (ADR 0006 §4)
// ------------------------------------------------------------------------------------------------

/// <summary>
/// The open foreign-currency receivables, payables and advances at the revaluation date, per control account, branch,
/// currency and partner, at the base amounts they are carried at.
/// </summary>
internal sealed class PartnerRevaluationSource(PartnersDbContext db, LedgerQueries queries, IExchangeRates rates) : IFxRevaluationSource
{
    public string Key => "bp.openItems";

    public async Task<IReadOnlyList<FxOpenItem>> OpenItemsAsync(Guid companyId, DateOnly asOf, CancellationToken ct)
    {
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var open = await queries.OpenAtAsync(companyId, db.LedgerEntries.Where(e => e.CompanyId == companyId && e.CurrencyCode != baseCurrency), asOf, ct);
        return open.GroupBy(o => (o.Entry.AccountId, o.Entry.BranchId, o.Entry.CurrencyCode, o.Entry.PartnerId))
            .Select(g => new FxOpenItem(g.Key.AccountId, g.Key.BranchId, g.Key.CurrencyCode, g.Sum(o => o.Remaining), g.Sum(o => o.RemainingBase), null, g.Key.PartnerId))
            .Where(i => i.Amount != 0 || i.CarryingBase != 0)
            .ToList();
    }
}

// ------------------------------------------------------------------------------------------------
// Excel imports (SPEC §4.6): partners, and opening open items with their opening entry
// ------------------------------------------------------------------------------------------------

internal static class ImportParsing
{
    public static IReadOnlyList<PartnerRole>? Roles(string? text) => text?.Trim().ToLowerInvariant() switch
    {
        null or "" or "customer" or "عميل" or "عملاء" => [PartnerRole.Customer],
        "vendor" or "supplier" or "مورد" or "موردين" => [PartnerRole.Vendor],
        "both" or "customer,vendor" or "عميل ومورد" or "الاثنين" => [PartnerRole.Customer, PartnerRole.Vendor],
        _ => null,
    };

    public static PartnerType? Type(string? text) => text?.Trim().ToLowerInvariant() switch
    {
        null or "" or "business" or "company" or "منشأة" or "شركة" => PartnerType.Business,
        "person" or "individual" or "فرد" or "شخص" => PartnerType.Person,
        "foreign" or "أجنبي" or "اجنبي" => PartnerType.Foreign,
        _ => null,
    };

    public static PartnerEntryKind? Kind(string? text) => text?.Trim().ToLowerInvariant() switch
    {
        null or "" or "invoice" or "bill" or "فاتورة" => PartnerEntryKind.Invoice,
        "creditnote" or "credit note" or "credit" or "إشعار دائن" or "اشعار دائن" => PartnerEntryKind.CreditNote,
        "debitnote" or "debit note" or "debit" or "إشعار مدين" or "اشعار مدين" => PartnerEntryKind.DebitNote,
        "payment" or "receipt" or "دفعة" or "سداد" or "تحصيل" => PartnerEntryKind.Payment,
        "advance" or "دفعة مقدمة" or "مقدم" => PartnerEntryKind.Advance,
        _ => null,
    };
}

/// <summary>Partners from Excel. Codes must be new; tax numbers are checked against the country's format.</summary>
internal sealed class PartnersImport : IImportDefinition
{
    public string Key => "bp.partners";
    public string ModuleKey => ModuleKeys.Partners;
    public string NameAr => "العملاء والموردون";
    public string NameEn => "Customers and vendors";
    public string Permission => Permissions.Key(PartnersModule.Partners, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("code", "الكود", "Code", ImportColumnType.Text, false, "C-1001", MaxLength: 30),
        new("nameAr", "الاسم بالعربي", "Arabic name", ImportColumnType.Text, true, "شركة النور للتجارة"),
        new("nameEn", "الاسم بالإنجليزي", "English name", ImportColumnType.Text, false, "Al Nour Trading"),
        new("roles", "الدور", "Role", ImportColumnType.Text, false, "عميل"),
        new("type", "النوع", "Type", ImportColumnType.Text, false, "منشأة"),
        new("country", "الدولة", "Country", ImportColumnType.Text, false, "EG", MaxLength: 2),
        new("taxNumber", "الرقم الضريبي", "Tax number", ImportColumnType.Text, false, "123456789", MaxLength: 30),
        new("nationalId", "الرقم القومي", "National ID", ImportColumnType.Text, false, "", MaxLength: 30),
        new("commercialRegistration", "السجل التجاري", "Commercial registration", ImportColumnType.Text, false, "", MaxLength: 30),
        new("phone", "الهاتف", "Phone", ImportColumnType.Text, false, "0223456789", MaxLength: 30),
        new("mobile", "الموبايل", "Mobile", ImportColumnType.Text, false, "01012345678", MaxLength: 30),
        new("email", "البريد الإلكتروني", "Email", ImportColumnType.Text, false, ""),
        new("region", "المنطقة", "Region", ImportColumnType.Text, false, "القاهرة", MaxLength: 100),
        new("city", "المدينة", "City", ImportColumnType.Text, false, "مدينة نصر", MaxLength: 100),
        new("street", "العنوان", "Street", ImportColumnType.Text, false, "", MaxLength: 300),
        new("currency", "العملة", "Currency", ImportColumnType.Text, false, "", MaxLength: 3),
        new("groupCode", "كود المجموعة", "Group code", ImportColumnType.Text, false, "GENERAL", MaxLength: 30),
        new("paymentTermCode", "كود شروط الدفع", "Payment terms code", ImportColumnType.Text, false, "NET30", MaxLength: 30),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var tenant = services.GetRequiredService<BuildingBlocks.Tenancy.ITenantContext>();
        var codes = (await db.Partners.AsNoTracking().Select(p => p.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var groups = (await db.PartnerGroups.AsNoTracking().Select(g => g.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var terms = (await db.PaymentTerms.AsNoTracking().Select(t => t.Code).ToListAsync(ct)).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var errors = new List<ImportRowError>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var row in rows)
        {
            if (row.Text("code") is { } code && (codes.Contains(code) || !seen.Add(code)))
            {
                errors.Add(new ImportRowError(row.RowNumber, "code", ErrorCodes.DuplicateCode));
            }

            if (ImportParsing.Roles(row.Text("roles")) is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "roles", "INVALID_OPTION"));
            }

            var type = ImportParsing.Type(row.Text("type"));
            if (type is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "type", "INVALID_OPTION"));
            }
            else
            {
                var country = (row.Text("country") ?? tenant.Tenant.Country).ToUpperInvariant();
                errors.AddRange(TaxIds.Check(country, type.Value, row.Text("taxNumber"), row.Text("nationalId"), row.Text("commercialRegistration"))
                    .Select(e => new ImportRowError(row.RowNumber, e.Field, e.Code)));
            }

            if (row.Text("groupCode") is { } group && !groups.Contains(group))
            {
                errors.Add(new ImportRowError(row.RowNumber, "groupCode", PartnersErrorCodes.GroupNotFound));
            }

            if (row.Text("paymentTermCode") is { } term && !terms.Contains(term))
            {
                errors.Add(new ImportRowError(row.RowNumber, "paymentTermCode", PartnersErrorCodes.PaymentTermNotFound));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var master = services.GetRequiredService<PartnerMasterService>();
        var groups = await db.PartnerGroups.AsNoTracking().ToDictionaryAsync(g => g.Code, g => g.Id, StringComparer.OrdinalIgnoreCase, ct);
        var terms = await db.PaymentTerms.AsNoTracking().ToDictionaryAsync(t => t.Code, t => t.Id, StringComparer.OrdinalIgnoreCase, ct);
        foreach (var row in rows)
        {
            var addresses = row.Text("street") is null && row.Text("city") is null
                ? null
                : new[] { new PartnerAddressDto(null, AddressKind.Billing, row.Text("street"), null, null, row.Text("city"), row.Text("region"), null, null, row.Text("country"), true) };
            await master.CreateAsync(new SavePartnerRequest(row.Text("code"), row.Text("nameAr")!, row.Text("nameEn"), ImportParsing.Type(row.Text("type"))!.Value,
                ImportParsing.Roles(row.Text("roles"))!.Select(r => new PartnerRoleDto(r)).ToList(), row.Text("country"), row.Text("taxNumber"), row.Text("nationalId"),
                row.Text("commercialRegistration"), row.Text("region"), row.Text("currency"),
                row.Text("groupCode") is { } g ? groups[g] : null, row.Text("paymentTermCode") is { } t ? terms[t] : null,
                row.Text("email"), row.Text("phone"), row.Text("mobile"), Addresses: addresses), ct);
        }

        return rows.Count;
    }
}

/// <summary>
/// Opening open items from Excel (SPEC §4.6, P15 migration): each row is an open invoice, credit note, payment or advance
/// of a partner. Items keep their document date and due date for aging; the opening entry posts on the opening date, one
/// System-origin entry per company and date: each control account against the opening-balances account (per branch).
/// </summary>
internal sealed class OpeningBalancesImport : IImportDefinition
{
    public string Key => "bp.openingBalances";
    public string ModuleKey => ModuleKeys.Partners;
    public string NameAr => "الأرصدة الافتتاحية للعملاء والموردين";
    public string NameEn => "Customer and vendor opening balances";
    public string Permission => Permissions.Key(PartnersModule.Ledger, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("openingDate", "تاريخ الرصيد الافتتاحي", "Opening date", ImportColumnType.Date, true, "2026-01-01"),
        new("branchCode", "كود الفرع", "Branch code", ImportColumnType.Text, true, "MAIN"),
        new("partnerCode", "كود العميل / المورد", "Partner code", ImportColumnType.Text, true, "C-1001", MaxLength: 30),
        new("role", "الدفتر", "Ledger", ImportColumnType.Text, false, "عميل"),
        new("kind", "نوع المستند", "Document kind", ImportColumnType.Text, false, "فاتورة"),
        new("documentNumber", "رقم المستند", "Document number", ImportColumnType.Text, true, "INV-2025-0045", MaxLength: 60),
        new("documentDate", "تاريخ المستند", "Document date", ImportColumnType.Date, false, "2025-11-15"),
        new("dueDate", "تاريخ الاستحقاق", "Due date", ImportColumnType.Date, false, "2025-12-15"),
        new("amount", "المبلغ المتبقي", "Open amount", ImportColumnType.Number, true, "15000"),
        new("currency", "العملة", "Currency", ImportColumnType.Text, false, "", MaxLength: 3),
        new("rate", "سعر الصرف", "Exchange rate", ImportColumnType.Number, false, ""),
        new("description", "البيان", "Description", ImportColumnType.Text, false, "", MaxLength: 300),
    ];

    private sealed record Line(ImportRow Row, CompanyInfo Company, BranchInfo Branch, Partner Partner, PartnerRole Role, PartnerEntryKind Kind, string Currency, decimal Rate,
        decimal Amount);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (lines, _) = await ReadAsync(rows, services, ct);
        var ledger = services.GetRequiredService<IPartnerLedger>();
        var setup = services.GetRequiredService<IPostingSetup>();
        var rates = services.GetRequiredService<IExchangeRates>();
        foreach (var batch in lines.GroupBy(l => (l.Company.Id, Date: l.Row.Date("openingDate")!.Value)))
        {
            var sourceId = NewId.Next();
            var company = batch.First().Company;
            var items = batch.Select(l => new PartnerItemRequest
            {
                CompanyId = company.Id,
                BranchId = l.Branch.Id,
                PartnerId = l.Partner.Id,
                Role = l.Role,
                Kind = l.Kind,
                SourceType = PartnerSourceTypes.OpeningBalance,
                SourceId = sourceId,
                SourceNumber = l.Row.Text("documentNumber"),
                Date = batch.Key.Date,
                DocumentDate = l.Row.Date("documentDate") ?? batch.Key.Date,
                DueDate = l.Row.Date("dueDate"),
                CurrencyCode = l.Currency,
                ExchangeRate = l.Rate,
                Debit = PartnerEntryKinds.IsDebit(l.Role, l.Kind) == true ? l.Amount : 0,
                Credit = PartnerEntryKinds.IsDebit(l.Role, l.Kind) == true ? 0 : l.Amount,
                Description = l.Row.Text("description") ?? "رصيد افتتاحي | Opening balance",
            }).ToList();

            // The opening entry: the control lines (built by the ledger) and, per branch, the opening-balances account for the difference.
            var prepared = new List<PreparedPartnerItem>(items.Count);
            foreach (var item in items)
            {
                prepared.Add(await ledger.PrepareAsync(item, ct));
            }

            var opening = await setup.ResolveAsync(company.Id, PostingPurposes.OpeningBalances, ct: ct);
            var journalLines = prepared.Select(p => p.Line).ToList();
            foreach (var branch in prepared.GroupBy(p => p.Line.BranchId))
            {
                var net = branch.Sum(p => (p.Line.DebitBase ?? 0) - (p.Line.CreditBase ?? 0));
                if (net != 0)
                {
                    journalLines.Add(new JournalLineRequest
                    {
                        AccountId = opening, BranchId = branch.Key, Debit = net < 0 ? -net : 0, Credit = net > 0 ? net : 0,
                        CurrencyCode = company.BaseCurrency, ExchangeRate = 1m, Description = "أرصدة افتتاحية للعملاء والموردين | Partner opening balances",
                    });
                }
            }

            await services.GetRequiredService<IJournalPoster>().PostAsync(new JournalRequest
            {
                CompanyId = company.Id,
                Date = batch.Key.Date,
                SourceType = PartnerSourceTypes.OpeningBalance,
                SourceId = sourceId,
                SourceNumber = $"OB-{batch.Key.Date:yyyyMMdd}",
                Description = "أرصدة افتتاحية للعملاء والموردين | Partner opening balances",
                CurrencyCode = await rates.BaseCurrencyAsync(company.Id, ct),
                ExchangeRate = 1m,
                Origin = JournalOrigin.System,
                Kind = JournalEntryKind.Opening,
                Lines = journalLines,
            }, ct);
            await ledger.RecordAsync(prepared.Select(p => p.Item).ToList(), ct);
        }

        return rows.Count;
    }

    private static async Task<(List<Line> Lines, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PartnersDbContext>();
        var rates = services.GetRequiredService<IExchangeRates>();
        var setup = services.GetRequiredService<IPostingSetup>();
        var organization = services.GetRequiredService<IOrganizationDirectory>();
        var branches = (await organization.ListBranchesAsync(ct)).ToDictionary(b => b.Code, StringComparer.OrdinalIgnoreCase);
        var companies = (await organization.ListCompaniesAsync(ct)).ToDictionary(c => c.Id);
        var codes = rows.Select(r => r.Text("partnerCode")).Where(c => c is not null).Distinct().ToList();
        var partners = await db.Partners.AsNoTracking().Include(p => p.Roles).Where(p => codes.Contains(p.Code))
            .ToDictionaryAsync(p => p.Code, StringComparer.OrdinalIgnoreCase, ct);
        var errors = new List<ImportRowError>();
        var lines = new List<Line>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            if (!branches.TryGetValue(row.Text("branchCode")!, out var branch) || !companies.TryGetValue(branch.CompanyId, out var company))
            {
                errors.Add(new ImportRowError(row.RowNumber, "branchCode", OrganizationErrorCodes.BranchNotFound));
                continue;
            }

            if (!partners.TryGetValue(row.Text("partnerCode")!, out var partner))
            {
                errors.Add(new ImportRowError(row.RowNumber, "partnerCode", PartnersErrorCodes.PartnerNotFound));
                continue;
            }

            var role = row.Text("role") is { } roleText
                ? ImportParsing.Roles(roleText) is [var only] ? only : (PartnerRole?)null
                : partner.Roles.Count == 1 ? partner.Roles[0].Role : null;
            if (role is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "role", "INVALID_OPTION"));
                continue;
            }

            if (!partner.Has(role.Value))
            {
                errors.Add(new ImportRowError(row.RowNumber, "role", PartnersErrorCodes.RoleMissing));
            }

            var kind = ImportParsing.Kind(row.Text("kind"));
            if (kind is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "kind", "INVALID_OPTION"));
            }

            var amount = row.Number("amount") ?? 0;
            if (amount <= 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "amount", "MUST_BE_POSITIVE"));
            }

            var openingDate = row.Date("openingDate")!.Value;
            if (row.Date("documentDate") is { } documentDate && documentDate > openingDate)
            {
                errors.Add(new ImportRowError(row.RowNumber, "documentDate", "AFTER_OPENING_DATE"));
            }

            var currency = (row.Text("currency") ?? partner.CurrencyCode ?? company.BaseCurrency).ToUpperInvariant();
            var rate = 1m;
            if (currency != company.BaseCurrency)
            {
                var found = row.Number("rate") is > 0 and var given ? given : await rates.FindRateAsync(company.Id, currency, openingDate, ct);
                if (found is null)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "rate", AccountingErrorCodes.RateMissing));
                }
                else
                {
                    rate = found.Value;
                }
            }

            if (kind is not null && await setup.TryResolveAsync(company.Id, PartnerEntryKinds.Purpose(role.Value, kind.Value), partnerGroupId: partner.PartnerGroupId, ct: ct) is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, null, AccountingErrorCodes.PostingSetupMissing));
            }

            if (errors.Count == before)
            {
                lines.Add(new Line(row, company, branch, partner, role.Value, kind!.Value, currency, rate, amount));
            }
        }

        foreach (var company in lines.Select(l => l.Company).DistinctBy(c => c.Id))
        {
            if (await setup.TryResolveAsync(company.Id, PostingPurposes.OpeningBalances, ct: ct) is null)
            {
                errors.Add(new ImportRowError(lines.First(l => l.Company.Id == company.Id).Row.RowNumber, null, AccountingErrorCodes.PostingSetupMissing));
            }
        }

        return (lines, errors);
    }
}
