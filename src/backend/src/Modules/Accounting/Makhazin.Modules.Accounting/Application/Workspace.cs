using System.Globalization;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Accounting.Infrastructure;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Accounting.Application;

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class AccountRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? ParentId { get; set; }
    public int Level { get; set; }
    public AccountType Type { get; set; }
    public AccountCategory Category { get; set; }
    public bool IsGroup { get; set; }
    public bool IsControl { get; set; }
    public bool IsActive { get; set; }
    public string? CurrencyCode { get; set; }
    public string? SystemRole { get; set; }
}

internal sealed class AccountsList : ListSource<AccountRow>
{
    public override string Key => "gl.accounts";
    public override string ModuleKey => ModuleKeys.Accounting;
    public override string ViewPermission => Permissions.Key(AccountingModule.Accounts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(AccountingModule.Accounts, PermissionAction.Export);
    public override string? CustomFieldEntityType => AccountingModule.AccountEntity;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("parentId", "الحساب الرئيسي", "Parent", ListFieldType.Id, Hidden: true),
        new("level", "المستوى", "Level", ListFieldType.Number, Groupable: true),
        new("type", "النوع", "Type", ListFieldType.Enum, Groupable: true, Options:
        [
            new("Asset", "أصول", "Asset"), new("Liability", "خصوم", "Liability"), new("Equity", "حقوق ملكية", "Equity"),
            new("Revenue", "إيرادات", "Revenue"), new("Expense", "مصروفات", "Expense"),
        ]),
        new("category", "التصنيف", "Category", ListFieldType.Enum, Groupable: true,
            Options: Enum.GetNames<AccountCategory>().Select(n => new ListOption(n, n, n)).ToList()),
        new("isGroup", "حساب رئيسي", "Group", ListFieldType.Boolean, Groupable: true),
        new("isControl", "حساب مراقبة", "Control", ListFieldType.Boolean, Groupable: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("systemRole", "الدور", "Role", ListFieldType.Text, Hidden: true),
    ];

    public override Task<IQueryable<AccountRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<AccountingDbContext>().Accounts.Select(a => new AccountRow
        {
            Id = a.Id, CompanyId = a.CompanyId, Code = a.Code, NameAr = a.NameAr, NameEn = a.NameEn, ParentId = a.ParentId, Level = a.Level, Type = a.Type,
            Category = a.Category, IsGroup = a.IsGroup, IsControl = a.IsControl, IsActive = a.IsActive, CurrencyCode = a.CurrencyCode, SystemRole = a.SystemRole,
        }));
}

public sealed class JournalRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public JournalEntryKind Kind { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal TotalDebit { get; set; }
    public bool AutoReverse { get; set; }
    public Guid? RecurringEntryId { get; set; }
}

internal sealed class JournalsList : ListSource<JournalRow>
{
    public override string Key => "gl.journals";
    public override string ModuleKey => ModuleKeys.Accounting;
    public override string ViewPermission => Permissions.Key(AccountingModule.Journals, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(AccountingModule.Journals, PermissionAction.Export);
    public override string? CustomFieldEntityType => ManualJournal.Type;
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
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options:
            [new("Standard", "قيد عادي", "Standard"), new("Opening", "قيد افتتاحي", "Opening")]),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
        new("reference", "المرجع", "Reference", ListFieldType.Text, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("totalDebit", "الإجمالي", "Total", ListFieldType.Money),
        new("autoReverse", "عكس تلقائي", "Auto-reversing", ListFieldType.Boolean, Groupable: true),
        new("recurringEntryId", "قيد متكرر", "Recurring entry", ListFieldType.Id, Hidden: true),
    ];

    public override async Task<IQueryable<JournalRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var scope = await services.GetRequiredService<IDataScopeProvider>().GetAsync(ct);
        var query = services.GetRequiredService<AccountingDbContext>().ManualJournals.AsQueryable();
        if (!scope.AllBranches)
        {
            var allowed = scope.BranchIds.ToList();
            query = query.Where(j => allowed.Contains(j.BranchId));
        }

        return query.Select(j => new JournalRow
        {
            Id = j.Id, Number = j.Number, DraftReference = j.DraftReference, Status = j.Status, DocumentDate = j.DocumentDate, CompanyId = j.CompanyId,
            BranchId = j.BranchId, Kind = j.Kind, Description = j.Description, Reference = j.Reference, CurrencyCode = j.CurrencyCode, TotalDebit = j.TotalDebit,
            AutoReverse = j.AutoReverse, RecurringEntryId = j.RecurringEntryId,
        });
    }
}

public sealed class RateRow
{
    public Guid Id { get; set; }
    public Guid CompanyId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public DateOnly Date { get; set; }
    public decimal Rate { get; set; }
}

internal sealed class RatesList : ListSource<RateRow>
{
    public override string Key => "gl.rates";
    public override string ModuleKey => ModuleKeys.Accounting;
    public override string ViewPermission => Permissions.Key(AccountingModule.Currencies, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(AccountingModule.Currencies, PermissionAction.Export);
    public override string DefaultSort => "date";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true, Searchable: true),
        new("date", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("rate", "السعر", "Rate", ListFieldType.Number),
    ];

    public override Task<IQueryable<RateRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<AccountingDbContext>().ExchangeRates.Select(r => new RateRow
        {
            Id = r.Id, CompanyId = r.CompanyId, CurrencyCode = r.CurrencyCode, Date = r.Date, Rate = r.Rate,
        }));
}

// ------------------------------------------------------------------------------------------------
// Search
// ------------------------------------------------------------------------------------------------

internal sealed class AccountSearch(AccountingDbContext db) : ISearchProvider
{
    public string Key => "gl.accounts";
    public string ModuleKey => ModuleKeys.Accounting;
    public string GroupAr => "الحسابات";
    public string GroupEn => "Accounts";
    public string Permission => Permissions.Key(AccountingModule.Accounts, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct) =>
        await db.Accounts.AsNoTracking()
            .Where(a => a.Code.StartsWith(term) || EF.Functions.Collate(a.NameAr, "Arabic_CI_AI").Contains(term) || a.NameEn.Contains(term))
            .OrderBy(a => a.Code).Take(take)
            .Select(a => new SearchHit(a.Id, a.Code + " · " + a.NameAr, a.NameEn, "/accounting/accounts/" + a.Id))
            .ToListAsync(ct);
}

// ------------------------------------------------------------------------------------------------
// Printing: the journal voucher (سند قيد)
// ------------------------------------------------------------------------------------------------

internal sealed class JournalVoucherPrint(AccountingDbContext db, IDataScopeProvider scopes, IOrganizationDirectory organization) : IPrintModelProvider
{
    public string DocumentTypeKey => ManualJournal.Type;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var j = await db.ManualJournals.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        if (!(await scopes.GetAsync(ct)).Allows(j.BranchId))
        {
            throw ApiException.NotFound();
        }

        var ids = j.Lines.Select(l => l.AccountId).Distinct().ToList();
        var accounts = await db.Accounts.AsNoTracking().IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete])
            .Where(a => ids.Contains(a.Id)).ToDictionaryAsync(a => a.Id, ct);
        var branches = (await organization.ListBranchesAsync(ct)).ToDictionary(b => b.Id);
        string Money(decimal v) => v == 0 ? "" : v.ToString("#,##0.00", CultureInfo.InvariantCulture);
        return new PrintModel("قيد يومية", "Journal voucher", j.DisplayNumber, j.DocumentDate, j.CompanyId, j.BranchId, j.CurrencyCode,
            [
                new PrintField("description", "البيان", "Description", j.Description),
                new PrintField("reference", "المرجع", "Reference", j.Reference),
                new PrintField("kind", "النوع", "Kind", j.Kind == JournalEntryKind.Opening ? "قيد افتتاحي | Opening" : "قيد عادي | Standard"),
            ],
            [
                new PrintColumn("line", "#", "#", Numeric: true),
                new PrintColumn("code", "رقم الحساب", "Account no.", Numeric: true),
                new PrintColumn("account", "اسم الحساب", "Account"),
                new PrintColumn("branch", "الفرع", "Branch"),
                new PrintColumn("description", "البيان", "Description"),
                new PrintColumn("debit", "مدين", "Debit", Numeric: true),
                new PrintColumn("credit", "دائن", "Credit", Numeric: true),
            ],
            j.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
            {
                ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
                ["code"] = accounts.GetValueOrDefault(l.AccountId)?.Code ?? "",
                ["account"] = accounts.TryGetValue(l.AccountId, out var a) ? $"{a.NameAr} | {a.NameEn}" : "",
                ["branch"] = branches.GetValueOrDefault(l.BranchId)?.Code ?? "",
                ["description"] = l.Description ?? "",
                ["debit"] = Money(l.DebitBase),
                ["credit"] = Money(l.CreditBase),
            }).ToList(),
            [
                new PrintField("totalDebit", "إجمالي المدين", "Total debit", Money(j.TotalDebit)),
                new PrintField("totalCredit", "إجمالي الدائن", "Total credit", Money(j.TotalCredit)),
            ],
            j.TotalDebit, j.Notes, j.Status.ToString());
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin
// ------------------------------------------------------------------------------------------------

internal sealed class JournalRecyclable(AccountingDbContext db) : SoftDeleteRecyclable<AccountingDbContext, ManualJournal>(db)
{
    public override string EntityType => ManualJournal.Type;
    public override string ModuleKey => ModuleKeys.Accounting;
    public override string NameAr => "قيد يومية";
    public override string NameEn => "Journal";
    public override string Permission => Permissions.Key(AccountingModule.Journals, PermissionAction.Edit);

    protected override IQueryable<ManualJournal> Deleted(IQueryable<ManualJournal> query) => query.Where(j => j.Status == DocumentStatus.Draft);

    protected override string TitleOf(ManualJournal entity) => $"{entity.DraftReference} · {entity.Description}";
}

internal sealed class AccountRecyclable(AccountingDbContext db) : SoftDeleteRecyclable<AccountingDbContext, Account>(db)
{
    public override string EntityType => AccountingModule.AccountEntity;
    public override string ModuleKey => ModuleKeys.Accounting;
    public override string NameAr => "حساب";
    public override string NameEn => "Account";
    public override string Permission => Permissions.Key(AccountingModule.Accounts, PermissionAction.Edit);

    protected override string TitleOf(Account entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Excel imports (SPEC §4.6): accounts, opening balances, exchange rates
// ------------------------------------------------------------------------------------------------

internal static class ImportParsing
{
    public static AccountType? Type(string? text) => text?.Trim().ToLowerInvariant() switch
    {
        "asset" or "assets" or "أصول" or "اصول" or "أصل" => AccountType.Asset,
        "liability" or "liabilities" or "خصوم" or "التزامات" or "مطلوبات" => AccountType.Liability,
        "equity" or "حقوق ملكية" or "حقوق الملكية" => AccountType.Equity,
        "revenue" or "income" or "إيرادات" or "ايرادات" => AccountType.Revenue,
        "expense" or "expenses" or "مصروفات" or "مصروف" => AccountType.Expense,
        _ => null,
    };

    public static async Task<Dictionary<string, CompanyInfo>> CompaniesByCodeAsync(IServiceProvider services, CancellationToken ct) =>
        (await services.GetRequiredService<IOrganizationDirectory>().ListCompaniesAsync(ct)).ToDictionary(c => c.Code, StringComparer.OrdinalIgnoreCase);
}

/// <summary>Accounts from Excel. Parents may be earlier or later in the file, or already in the chart.</summary>
internal sealed class AccountsImport : IImportDefinition
{
    public string Key => "gl.accounts";
    public string ModuleKey => ModuleKeys.Accounting;
    public string NameAr => "دليل الحسابات";
    public string NameEn => "Chart of accounts";
    public string Permission => Permissions.Key(AccountingModule.Accounts, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("companyCode", "كود الشركة", "Company code", ImportColumnType.Text, true, "C1"),
        new("code", "رقم الحساب", "Account code", ImportColumnType.Text, true, "520210", MaxLength: 30),
        new("nameAr", "الاسم بالعربي", "Arabic name", ImportColumnType.Text, true, "مصروفات نظافة"),
        new("nameEn", "الاسم بالإنجليزي", "English name", ImportColumnType.Text, true, "Cleaning expenses"),
        new("parentCode", "الحساب الرئيسي", "Parent code", ImportColumnType.Text, false, "5202", MaxLength: 30),
        new("type", "النوع", "Type", ImportColumnType.Text, true, "Expense"),
        new("isGroup", "حساب رئيسي", "Group account", ImportColumnType.Boolean, false, "لا"),
        new("currency", "العملة", "Currency", ImportColumnType.Text, false, "", MaxLength: 3),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<AccountingDbContext>();
        var companies = await ImportParsing.CompaniesByCodeAsync(services, ct);
        var existing = (await db.Accounts.AsNoTracking().Select(a => new { a.CompanyId, a.Code, a.Type }).ToListAsync(ct))
            .ToDictionary(a => (a.CompanyId, a.Code), a => a.Type);
        var currencies = await db.Currencies.AsNoTracking().Select(c => c.Code).ToListAsync(ct);
        var inFile = rows.Where(r => companies.ContainsKey(r.Text("companyCode") ?? "")).GroupBy(r => (companies[r.Text("companyCode")!].Id, r.Text("code")!))
            .ToDictionary(g => g.Key, g => g.First());
        var errors = new List<ImportRowError>();
        var seen = new HashSet<(Guid, string)>();
        foreach (var row in rows)
        {
            if (!companies.TryGetValue(row.Text("companyCode")!, out var company))
            {
                errors.Add(new ImportRowError(row.RowNumber, "companyCode", "UNKNOWN_COMPANY"));
                continue;
            }

            var code = row.Text("code")!;
            if (existing.ContainsKey((company.Id, code)) || !seen.Add((company.Id, code)))
            {
                errors.Add(new ImportRowError(row.RowNumber, "code", ErrorCodes.DuplicateCode));
            }

            var type = ImportParsing.Type(row.Text("type"));
            if (type is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "type", "INVALID_OPTION"));
            }

            if (row.Text("parentCode") is { } parent)
            {
                var parentType = existing.TryGetValue((company.Id, parent), out var t) ? t
                    : inFile.TryGetValue((company.Id, parent), out var p) ? ImportParsing.Type(p.Text("type")) : null;
                if (parentType is null || (type is not null && parentType != type) || parent == code)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "parentCode", AccountingErrorCodes.InvalidParent));
                }
            }

            if (row.Text("currency") is { } currency && !currencies.Contains(currency.ToUpperInvariant()))
            {
                errors.Add(new ImportRowError(row.RowNumber, "currency", AccountingErrorCodes.UnknownCurrency));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<AccountingDbContext>();
        var chart = services.GetRequiredService<ChartService>();
        var companies = await ImportParsing.CompaniesByCodeAsync(services, ct);
        var pending = rows.ToList();
        var guard = pending.Count + 1;
        while (pending.Count > 0 && guard-- > 0)
        {
            foreach (var row in pending.ToList())
            {
                var company = companies[row.Text("companyCode")!];
                var parentCode = row.Text("parentCode");
                var parent = parentCode is null ? null : await db.Accounts.FirstOrDefaultAsync(a => a.CompanyId == company.Id && a.Code == parentCode, ct);
                if (parentCode is not null && parent is null)
                {
                    continue; // Its parent comes later in the file.
                }

                var type = ImportParsing.Type(row.Text("type"))!.Value;
                var category = parent?.Category ?? AccountRules.DefaultCategory(type);
                var account = new Account
                {
                    CompanyId = company.Id,
                    Code = row.Text("code")!,
                    NameAr = row.Text("nameAr")!,
                    NameEn = row.Text("nameEn")!,
                    Type = type,
                    NormalBalance = AccountRules.DefaultNormalBalance(type),
                    Category = category,
                    CashFlow = AccountRules.DefaultCashFlow(category),
                    IsGroup = row.Boolean("isGroup") ?? false,
                    CurrencyCode = row.Text("currency")?.ToUpperInvariant(),
                };
                account.Level = await chart.PlaceUnderAsync(account, parent?.Id, ct);
                account.ParentId = parent?.Id;
                db.Accounts.Add(account);
                await db.SaveChangesAsync(ct);
                pending.Remove(row);
            }
        }

        return rows.Count;
    }
}

/// <summary>
/// GL opening balances from Excel (SPEC §8, P15 migration). Each company and date becomes one draft opening
/// journal to review and post. Any difference goes to the opening-balances account; control accounts are
/// refused (their balances come from the subledger imports of P6 and P9).
/// </summary>
internal sealed class OpeningBalancesImport : IImportDefinition
{
    public string Key => "gl.openingBalances";
    public string ModuleKey => ModuleKeys.Accounting;
    public string NameAr => "الأرصدة الافتتاحية";
    public string NameEn => "Opening balances";
    public string Permission => Permissions.Key(AccountingModule.Journals, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("date", "التاريخ", "Date", ImportColumnType.Date, true, "2026-01-01"),
        new("branchCode", "كود الفرع", "Branch code", ImportColumnType.Text, true, "MAIN"),
        new("accountCode", "رقم الحساب", "Account code", ImportColumnType.Text, true, "120101", MaxLength: 30),
        new("debit", "مدين", "Debit", ImportColumnType.Number, false, "10000"),
        new("credit", "دائن", "Credit", ImportColumnType.Number, false, "0"),
        new("currency", "العملة", "Currency", ImportColumnType.Text, false, "", MaxLength: 3),
        new("rate", "سعر الصرف", "Exchange rate", ImportColumnType.Number, false, ""),
        new("costCenterCode", "مركز التكلفة", "Cost center", ImportColumnType.Text, false, "", MaxLength: 30),
        new("description", "البيان", "Description", ImportColumnType.Text, false, "رصيد افتتاحي", MaxLength: 300),
    ];

    private sealed record Line(ImportRow Row, CompanyInfo Company, BranchInfo Branch, Account Account, string Currency, decimal Rate, decimal Debit, decimal Credit, Guid? CostCenterId);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (_, errors) = await ReadAsync(rows, services, ct);
        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (lines, _) = await ReadAsync(rows, services, ct);
        var db = services.GetRequiredService<AccountingDbContext>();
        var journals = services.GetRequiredService<ManualJournalService>();
        var numbering = services.GetRequiredService<IDocumentNumbering>();
        var setup = services.GetRequiredService<IPostingSetup>();
        var cache = services.GetRequiredService<AccountingCache>();
        foreach (var group in lines.GroupBy(l => (l.Company.Id, l.Row.Date("date")!.Value)))
        {
            var first = group.First();
            var decimals = await cache.DecimalsAsync(first.Company.BaseCurrency, ct);
            var draftLines = group.Select(l => new JournalDraftLine(l.Account.Id, l.Branch.Id, l.Row.Text("description"), l.Debit, l.Credit,
                l.Currency, l.Rate, l.CostCenterId)).ToList();
            var difference = group.Sum(l => LedgerMath.Round(l.Debit * l.Rate, decimals) - LedgerMath.Round(l.Credit * l.Rate, decimals));
            if (difference != 0)
            {
                var balancing = await setup.ResolveAsync(first.Company.Id, PostingPurposes.OpeningBalances, ct: ct);
                draftLines.Add(new JournalDraftLine(balancing, first.Branch.Id, "فرق الأرصدة الافتتاحية | Opening balance difference",
                    difference < 0 ? -difference : 0, difference > 0 ? difference : 0, first.Company.BaseCurrency));
            }

            var journal = new ManualJournal
            {
                TypeKey = ManualJournal.Type,
                CompanyId = first.Company.Id,
                DraftReference = await numbering.NextDraftReferenceAsync(ManualJournal.Type, ct),
            };
            await journals.ApplyAsync(journal, new JournalDraft(group.Key.Item2, first.Branch.Id, "أرصدة افتتاحية | Opening balances", null, null,
                first.Company.BaseCurrency, null, JournalEntryKind.Opening, false, null, draftLines), ct);
            db.ManualJournals.Add(journal);
        }

        await db.SaveChangesAsync(ct);
        return rows.Count;
    }

    private static async Task<(List<Line> Lines, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<AccountingDbContext>();
        var rates = services.GetRequiredService<IExchangeRates>();
        var organization = services.GetRequiredService<IOrganizationDirectory>();
        var branches = (await organization.ListBranchesAsync(ct)).ToDictionary(b => b.Code, StringComparer.OrdinalIgnoreCase);
        var companies = (await organization.ListCompaniesAsync(ct)).ToDictionary(c => c.Id);
        var accounts = (await db.Accounts.AsNoTracking().ToListAsync(ct)).ToDictionary(a => (a.CompanyId, a.Code));
        var currencies = await db.Currencies.AsNoTracking().Where(c => c.IsActive).Select(c => c.Code).ToListAsync(ct);
        var costCenters = (await db.DimensionValues.AsNoTracking().Where(v => v.Kind == DimensionKind.CostCenter).ToListAsync(ct))
            .ToDictionary(v => v.Code, StringComparer.OrdinalIgnoreCase);
        var errors = new List<ImportRowError>();
        var lines = new List<Line>();
        foreach (var row in rows)
        {
            if (!branches.TryGetValue(row.Text("branchCode")!, out var branch) || !companies.TryGetValue(branch.CompanyId, out var company))
            {
                errors.Add(new ImportRowError(row.RowNumber, "branchCode", "UNKNOWN_BRANCH"));
                continue;
            }

            if (!accounts.TryGetValue((company.Id, row.Text("accountCode")!), out var account))
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", AccountingErrorCodes.AccountNotFound));
                continue;
            }

            var before = errors.Count;
            if (account.IsGroup)
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", AccountingErrorCodes.AccountNotPostable));
            }
            else if (account.IsControl)
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", AccountingErrorCodes.ControlAccount));
            }
            else if (!account.IsActive)
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", AccountingErrorCodes.AccountInactive));
            }

            var debit = row.Number("debit") ?? 0;
            var credit = row.Number("credit") ?? 0;
            if (debit < 0 || credit < 0 || (debit > 0) == (credit > 0))
            {
                errors.Add(new ImportRowError(row.RowNumber, "debit", AccountingErrorCodes.InvalidLine));
            }

            var currency = (row.Text("currency") ?? account.CurrencyCode ?? company.BaseCurrency).ToUpperInvariant();
            var rate = 1m;
            if (!currencies.Contains(currency))
            {
                errors.Add(new ImportRowError(row.RowNumber, "currency", AccountingErrorCodes.UnknownCurrency));
            }
            else if (currency != company.BaseCurrency)
            {
                var found = row.Number("rate") is > 0 and var given ? given : await rates.FindRateAsync(company.Id, currency, row.Date("date")!.Value, ct);
                if (found is null)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "rate", AccountingErrorCodes.RateMissing));
                }
                else
                {
                    rate = found.Value;
                }
            }

            Guid? costCenter = null;
            if (row.Text("costCenterCode") is { } cc)
            {
                if (costCenters.TryGetValue(cc, out var value))
                {
                    costCenter = value.Id;
                }
                else
                {
                    errors.Add(new ImportRowError(row.RowNumber, "costCenterCode", AccountingErrorCodes.UnknownDimension));
                }
            }

            if (errors.Count == before)
            {
                lines.Add(new Line(row, company, branch, account, currency, rate, debit, credit, costCenter));
            }
        }

        // The balancing line needs the opening-balances account of every company in the file.
        var setup = services.GetRequiredService<IPostingSetup>();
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

/// <summary>Daily exchange rates from Excel: a row for an existing company, currency and date replaces its rate.</summary>
internal sealed class RatesImport : IImportDefinition
{
    public string Key => "gl.rates";
    public string ModuleKey => ModuleKeys.Accounting;
    public string NameAr => "أسعار الصرف";
    public string NameEn => "Exchange rates";
    public string Permission => Permissions.Key(AccountingModule.Currencies, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("companyCode", "كود الشركة", "Company code", ImportColumnType.Text, true, "C1"),
        new("currency", "العملة", "Currency", ImportColumnType.Text, true, "USD", MaxLength: 3),
        new("date", "التاريخ", "Date", ImportColumnType.Date, true, "2026-11-22"),
        new("rate", "السعر", "Rate", ImportColumnType.Number, true, "48.75"),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var companies = await ImportParsing.CompaniesByCodeAsync(services, ct);
        var currencies = await services.GetRequiredService<AccountingDbContext>().Currencies.AsNoTracking().Select(c => c.Code).ToListAsync(ct);
        var errors = new List<ImportRowError>();
        var seen = new HashSet<(string, string, DateOnly)>();
        foreach (var row in rows)
        {
            if (!companies.TryGetValue(row.Text("companyCode")!, out var company))
            {
                errors.Add(new ImportRowError(row.RowNumber, "companyCode", "UNKNOWN_COMPANY"));
                continue;
            }

            var currency = row.Text("currency")!.ToUpperInvariant();
            if (!currencies.Contains(currency) || currency == company.BaseCurrency)
            {
                errors.Add(new ImportRowError(row.RowNumber, "currency", AccountingErrorCodes.UnknownCurrency));
            }

            if (row.Number("rate") is not > 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "rate", "MUST_BE_POSITIVE"));
            }

            if (!seen.Add((company.Code, currency, row.Date("date")!.Value)))
            {
                errors.Add(new ImportRowError(row.RowNumber, "date", ErrorCodes.DuplicateCode));
            }
        }

        return errors;
    }

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<AccountingDbContext>();
        var companies = await ImportParsing.CompaniesByCodeAsync(services, ct);
        foreach (var row in rows)
        {
            var company = companies[row.Text("companyCode")!];
            var currency = row.Text("currency")!.ToUpperInvariant();
            var date = row.Date("date")!.Value;
            var rate = await db.ExchangeRates.FirstOrDefaultAsync(r => r.CompanyId == company.Id && r.CurrencyCode == currency && r.Date == date, ct);
            if (rate is null)
            {
                db.ExchangeRates.Add(new ExchangeRate { CompanyId = company.Id, CurrencyCode = currency, Date = date, Rate = row.Number("rate")!.Value });
            }
            else
            {
                rate.Rate = row.Number("rate")!.Value;
            }
        }

        await db.SaveChangesAsync(ct);
        return rows.Count;
    }
}
