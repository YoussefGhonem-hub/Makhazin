using System.Text.Json;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Workspace.Contracts;

// ------------------------------------------------------------------------------------------------
// Lists: one engine for filters, search, sort, paging, group-by, saved filters and export (SPEC §4.6).
// ------------------------------------------------------------------------------------------------

public enum ListFieldType
{
    Text,
    Number,
    Money,
    Date,
    DateTime,
    Boolean,
    Enum,
    Id,
}

public sealed record ListOption(string Value, string LabelAr, string LabelEn);

/// <summary>A column of a list. <see cref="Key"/> is the camelCase name of a property of the row type.</summary>
public sealed record ListField(
    string Key,
    string LabelAr,
    string LabelEn,
    ListFieldType Type,
    bool Filterable = true,
    bool Sortable = true,
    bool Groupable = false,
    bool Searchable = false,
    bool Hidden = false,
    IReadOnlyList<ListOption>? Options = null,
    string? SensitivePermission = null);

/// <summary>
/// A list the generic engine can query and export. <typeparamref name="TRow"/> is a flat class with
/// settable properties, projected in <see cref="Query"/> so EF Core runs filters and sorting in SQL.
/// The row type needs a <c>Guid Id</c> property.
/// </summary>
public abstract class ListSource<TRow> : IListSource where TRow : class
{
    public abstract string Key { get; }
    public abstract string ModuleKey { get; }
    public abstract string ViewPermission { get; }
    public abstract string ExportPermission { get; }

    /// <summary>Set when the rows are entities with custom fields (the custom-field entity type).</summary>
    public virtual string? CustomFieldEntityType => null;

    /// <summary>The default sort when the request has none.</summary>
    public virtual string DefaultSort => "id";

    public abstract IReadOnlyList<ListField> Fields { get; }

    public Type RowType => typeof(TRow);

    /// <summary>The rows the current user may see (apply the data scope here).</summary>
    public abstract Task<IQueryable<TRow>> QueryAsync(IServiceProvider services, CancellationToken ct);

    async Task<IQueryable> IListSource.QueryAsync(IServiceProvider services, CancellationToken ct) => await QueryAsync(services, ct);
}

public interface IListSource
{
    string Key { get; }
    string ModuleKey { get; }
    string ViewPermission { get; }
    string ExportPermission { get; }
    string? CustomFieldEntityType { get; }
    string DefaultSort { get; }
    IReadOnlyList<ListField> Fields { get; }
    Type RowType { get; }

    Task<IQueryable> QueryAsync(IServiceProvider services, CancellationToken ct);
}

// ------------------------------------------------------------------------------------------------
// Report export (SPEC §4.6): any report a module computes itself, as Excel or PDF.
// ------------------------------------------------------------------------------------------------

/// <param name="SensitivePermission">
/// Like <c>[SensitiveField]</c> on a response: the exporter drops the column (and its values) for a user without this permission
/// (<c>sensitive.viewCost</c>, <c>sensitive.viewPurchasePrice</c>, <c>sensitive.viewMargin</c>), so an export never shows what the screen hides.
/// </param>
public sealed record ExportColumn(string Key, string LabelAr, string LabelEn, ListFieldType Type = ListFieldType.Text, string? SensitivePermission = null);

/// <summary>A computed report as a flat table. <see cref="Subtitle"/> holds the filters (company, period, branch).</summary>
public sealed record ExportTable(
    string Key,
    string TitleAr,
    string TitleEn,
    IReadOnlyList<ExportColumn> Columns,
    IReadOnlyList<IReadOnlyDictionary<string, object?>> Rows,
    string? SubtitleAr = null,
    string? SubtitleEn = null);

public sealed record ExportedFile(byte[] Content, string ContentType, string FileName);

/// <summary>Turns a module's report into Excel or PDF with the same layout as list exports. Every export is audited.</summary>
public interface ITableExporter
{
    /// <param name="format"><c>xlsx</c> or <c>pdf</c>.</param>
    /// <param name="language"><c>ar</c> (right to left) or <c>en</c>.</param>
    Task<ExportedFile> ExportAsync(ExportTable table, string format, string language, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Excel import (SPEC §4.6): template, column mapping, preview, per-row errors before anything is saved.
// ------------------------------------------------------------------------------------------------

public enum ImportColumnType
{
    Text,
    Number,
    Date,
    Boolean,
}

public sealed record ImportColumn(string Key, string LabelAr, string LabelEn, ImportColumnType Type, bool Required, string? Example = null,
    IReadOnlyList<string>? Aliases = null, int MaxLength = 200);

public sealed record ImportRow(int RowNumber, IReadOnlyDictionary<string, string?> Values)
{
    public string? Text(string key) => Values.TryGetValue(key, out var v) && !string.IsNullOrWhiteSpace(v) ? v.Trim() : null;

    public decimal? Number(string key) =>
        decimal.TryParse(Text(key), System.Globalization.NumberStyles.Number, System.Globalization.CultureInfo.InvariantCulture, out var n) ? n : null;

    public DateOnly? Date(string key) => DateOnly.TryParse(Text(key), System.Globalization.CultureInfo.InvariantCulture, out var d) ? d : null;

    public bool? Boolean(string key) => Text(key)?.ToLowerInvariant() switch
    {
        "1" or "true" or "yes" or "نعم" => true,
        "0" or "false" or "no" or "لا" => false,
        _ => null,
    };
}

public sealed record ImportRowError(int RowNumber, string? Column, string Code);

/// <summary>
/// A value given once for the whole file when it is uploaded, not per row: for example the bank account of a bank
/// statement. The client sends it as a form field (or query parameter) named <see cref="Key"/> with the file.
/// </summary>
public sealed record ImportParameter(string Key, string LabelAr, string LabelEn, ImportColumnType Type, bool Required, int MaxLength = 200);

/// <summary>
/// The upload's <see cref="ImportParameter"/> values, for a definition's <see cref="IImportDefinition.ValidateAsync"/> and
/// <see cref="IImportDefinition.ImportAsync"/> (resolve it from the services they receive).
/// </summary>
public interface IImportContext
{
    IReadOnlyDictionary<string, string> Parameters { get; }

    string? Parameter(string key) => Parameters.TryGetValue(key, out var value) && !string.IsNullOrWhiteSpace(value) ? value.Trim() : null;
}

/// <summary>
/// An importable data set, for example branches or opening balances. Modules register one per set. Files are Excel
/// (<c>.xlsx</c>, first sheet) or CSV (UTF-8 with or without a BOM, comma or semicolon separated); the first row holds the headers.
/// </summary>
public interface IImportDefinition
{
    string Key { get; }
    string ModuleKey { get; }
    string NameAr { get; }
    string NameEn { get; }

    /// <summary>The permission needed to run this import.</summary>
    string Permission { get; }
    IReadOnlyList<ImportColumn> Columns { get; }

    /// <summary>Values given once on upload (see <see cref="ImportParameter"/>); none by default.</summary>
    IReadOnlyList<ImportParameter> Parameters => [];

    /// <summary>
    /// Business checks on top of the column types (unknown codes, duplicates in the file or the
    /// database). Rows arrive already type-checked. Return one error per problem.
    /// </summary>
    Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct);

    /// <summary>Saves every row. Runs in one transaction, only when validation found no errors.</summary>
    Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct);
}

// ------------------------------------------------------------------------------------------------
// Global search (SPEC §4.6).
// ------------------------------------------------------------------------------------------------

public sealed record SearchHit(Guid Id, string Title, string? Subtitle, string Route);

public interface ISearchProvider
{
    string Key { get; }
    string ModuleKey { get; }
    string GroupAr { get; }
    string GroupEn { get; }
    string Permission { get; }

    /// <summary><paramref name="term"/> is trimmed; <paramref name="normalized"/> is <see cref="ArabicText.Normalize"/> of it.</summary>
    Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct);
}

// ------------------------------------------------------------------------------------------------
// Custom fields (SPEC §4.7).
// ------------------------------------------------------------------------------------------------

/// <summary>An entity type tenants may add custom fields to, with the permissions to read and write its values.</summary>
public sealed record CustomizableEntity(string EntityType, string ModuleKey, string NameAr, string NameEn, string ViewPermission, string EditPermission);

public enum CustomFieldType
{
    Text,
    Number,
    Date,
    Select,
    Boolean,
}

public sealed record CustomFieldOption(string Value, string LabelAr, string LabelEn);

public sealed record CustomFieldInfo(Guid Id, string EntityType, string Key, string LabelAr, string LabelEn, CustomFieldType Type,
    IReadOnlyList<CustomFieldOption> Options, bool IsRequired, bool ShowInList, bool ShowInPrint, bool ShowInFilters, int SortOrder);

/// <summary>Custom field values of any registered entity. Values travel as JSON: string, number, date (yyyy-MM-dd), boolean.</summary>
public interface ICustomFields
{
    Task<IReadOnlyList<CustomFieldInfo>> DefinitionsAsync(string entityType, CancellationToken ct = default);

    /// <summary>Checks types, required fields and select options; throws 400 VALIDATION_FAILED with <c>customFields.{key}</c> errors.</summary>
    Task ValidateAsync(string entityType, IReadOnlyDictionary<string, JsonElement>? values, CancellationToken ct = default);

    /// <summary>Replaces the entity's values (call in the same shared transaction as the entity's save).</summary>
    Task SaveAsync(string entityType, Guid entityId, IReadOnlyDictionary<string, JsonElement>? values, CancellationToken ct = default);

    Task<IReadOnlyDictionary<string, object?>> GetAsync(string entityType, Guid entityId, CancellationToken ct = default);

    Task<IReadOnlyDictionary<Guid, IReadOnlyDictionary<string, object?>>> GetManyAsync(string entityType, IReadOnlyCollection<Guid> entityIds, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Recycle bin (SPEC §4.9): soft-deleted drafts and master data, kept 30 days.
// ------------------------------------------------------------------------------------------------

public sealed record RecycledItem(string EntityType, Guid Id, string Title, DateTimeOffset DeletedAt, Guid? DeletedBy);

public interface IRecyclable
{
    string EntityType { get; }
    string ModuleKey { get; }
    string NameAr { get; }
    string NameEn { get; }

    /// <summary>Needed to see, restore or purge the type's deleted items.</summary>
    string Permission { get; }

    Task<IReadOnlyList<RecycledItem>> ListAsync(CancellationToken ct);

    Task RestoreAsync(Guid id, CancellationToken ct);

    Task PurgeAsync(Guid id, CancellationToken ct);

    /// <summary>Hard-deletes items deleted before <paramref name="cutoff"/>; returns how many.</summary>
    Task<int> PurgeOlderThanAsync(DateTimeOffset cutoff, CancellationToken ct);
}

/// <summary>A recycle-bin source for any <see cref="ISoftDeletable"/> entity of a module context.</summary>
public abstract class SoftDeleteRecyclable<TContext, TEntity>(TContext db) : IRecyclable
    where TContext : DbContext
    where TEntity : Entity, ISoftDeletable
{
    public abstract string EntityType { get; }
    public abstract string ModuleKey { get; }
    public abstract string NameAr { get; }
    public abstract string NameEn { get; }
    public abstract string Permission { get; }

    protected abstract string TitleOf(TEntity entity);

    /// <summary>Extra filter, for example only drafts for documents.</summary>
    protected virtual IQueryable<TEntity> Deleted(IQueryable<TEntity> query) => query;

    private IQueryable<TEntity> All => Deleted(db.Set<TEntity>().IgnoreQueryFilters(["SoftDelete"]).Where(e => e.DeletedAt != null));

    public async Task<IReadOnlyList<RecycledItem>> ListAsync(CancellationToken ct) =>
        (await All.AsNoTracking().OrderByDescending(e => e.DeletedAt).Take(500).ToListAsync(ct))
        .Select(e => new RecycledItem(EntityType, e.Id, TitleOf(e), e.DeletedAt!.Value, e.DeletedBy)).ToList();

    public async Task RestoreAsync(Guid id, CancellationToken ct)
    {
        var entity = await All.FirstOrDefaultAsync(e => e.Id == id, ct) ?? throw ApiException.NotFound();
        entity.DeletedAt = null;
        entity.DeletedBy = null;
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode);
        }
    }

    public async Task PurgeAsync(Guid id, CancellationToken ct)
    {
        var entity = await All.FirstOrDefaultAsync(e => e.Id == id, ct) ?? throw ApiException.NotFound();
        await HardDeleteAsync([entity], ct);
    }

    public async Task<int> PurgeOlderThanAsync(DateTimeOffset cutoff, CancellationToken ct)
    {
        var old = await All.Where(e => e.DeletedAt < cutoff).Take(1000).ToListAsync(ct);
        if (old.Count > 0)
        {
            await HardDeleteAsync(old, ct);
        }

        return old.Count;
    }

    protected virtual async Task HardDeleteAsync(IReadOnlyList<TEntity> entities, CancellationToken ct)
    {
        var context = db as ISupportsHardDelete ?? throw new InvalidOperationException($"{typeof(TContext).Name} cannot hard-delete.");
        context.HardDeleteMode = true;
        try
        {
            db.Set<TEntity>().RemoveRange(entities);
            await db.SaveChangesAsync(ct);
        }
        finally
        {
            context.HardDeleteMode = false;
        }
    }
}

// ------------------------------------------------------------------------------------------------
// Printing (SPEC §4.4): modules turn a document into a print model; templates decide the layout.
// ------------------------------------------------------------------------------------------------

public sealed record PrintField(string Key, string LabelAr, string LabelEn, string? Value);

public sealed record PrintColumn(string Key, string LabelAr, string LabelEn, bool Numeric = false);

/// <summary>A table printed after the lines and totals (a tax invoice's totals per VAT category, P8).</summary>
public sealed record PrintTable(string TitleAr, string TitleEn, IReadOnlyList<PrintColumn> Columns, IReadOnlyList<IReadOnlyDictionary<string, string>> Rows);

/// <param name="Tables">Extra tables after the totals.</param>
/// <param name="QrCode">A PNG printed at the end (the ZATCA QR code of a Saudi tax invoice, P8).</param>
public sealed record PrintModel(
    string TitleAr,
    string TitleEn,
    string Number,
    DateOnly Date,
    Guid CompanyId,
    Guid BranchId,
    string CurrencyCode,
    IReadOnlyList<PrintField> Header,
    IReadOnlyList<PrintColumn> Columns,
    IReadOnlyList<IReadOnlyDictionary<string, string>> Rows,
    IReadOnlyList<PrintField> Totals,
    decimal? AmountForWords,
    string? Notes,
    string Status,
    IReadOnlyList<PrintTable>? Tables = null,
    byte[]? QrCode = null);

public interface IPrintModelProvider
{
    string DocumentTypeKey { get; }

    Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct);
}

/// <summary>
/// Something printable that is not a document, such as a partner statement (P6): it has print templates of its
/// own (keyed by <see cref="Key"/>) and the module checks <see cref="PrintPermission"/> before rendering.
/// </summary>
/// <param name="Thermal">Its default template is the 80 mm thermal roll (P13: a POS receipt, a shift report); an A4 one is seeded beside it.</param>
public sealed record PrintableDefinition(string Key, string ModuleKey, string NameAr, string NameEn, string PrintPermission, bool Thermal = false);

/// <summary>Renders a print model the module built itself (a statement, a report) with the tenant's templates for a <see cref="PrintableDefinition"/>.</summary>
public interface IPrintRenderer
{
    /// <param name="templateId">A template of <paramref name="printableKey"/>; null picks the company's default, then the tenant's.</param>
    Task<ExportedFile> RenderAsync(string printableKey, PrintModel model, Guid? templateId = null, CancellationToken ct = default);
}

// ------------------------------------------------------------------------------------------------
// Share-link responses (SPEC §7 "عرض سعر ... رابط يوافق عليه العميل"): the module that owns a document hears the recipient's accept or reject.
// ------------------------------------------------------------------------------------------------

/// <summary>A recipient accepted or rejected a document through its approval share link: who (the name they typed), when, from which address.</summary>
public sealed record ShareLinkResponse(Guid LinkId, string EntityType, Guid EntityId, bool Accepted, string Name, string? Comment, string? IpAddress, string? UserAgent,
    DateTimeOffset RespondedAt);

/// <summary>
/// Implemented by the module of a document type that customers answer through a share link (P12 quotations). Called inside the response's
/// transaction before it is saved: throwing refuses the response (an expired quotation), and the link stays unanswered.
/// </summary>
public interface IShareLinkResponseHandler
{
    bool Handles(string entityType);

    Task OnRespondedAsync(ShareLinkResponse response, CancellationToken ct);
}

public static class WorkspaceRegistration
{
    public static IServiceCollection AddShareLinkResponseHandler<THandler>(this IServiceCollection services) where THandler : class, IShareLinkResponseHandler
    {
        services.AddScoped<IShareLinkResponseHandler, THandler>();
        return services;
    }

    public static IServiceCollection AddListSource<TSource>(this IServiceCollection services) where TSource : class, IListSource
    {
        services.AddSingleton<IListSource, TSource>();
        return services;
    }

    public static IServiceCollection AddImportDefinition<TDefinition>(this IServiceCollection services) where TDefinition : class, IImportDefinition
    {
        services.AddSingleton<IImportDefinition, TDefinition>();
        return services;
    }

    public static IServiceCollection AddSearchProvider<TProvider>(this IServiceCollection services) where TProvider : class, ISearchProvider
    {
        services.AddScoped<ISearchProvider, TProvider>();
        return services;
    }

    public static IServiceCollection AddRecyclable<TRecyclable>(this IServiceCollection services) where TRecyclable : class, IRecyclable
    {
        services.AddScoped<IRecyclable, TRecyclable>();
        return services;
    }

    public static IServiceCollection AddPrintModel<TProvider>(this IServiceCollection services) where TProvider : class, IPrintModelProvider
    {
        services.AddScoped<IPrintModelProvider, TProvider>();
        return services;
    }

    public static IServiceCollection AddCustomizableEntity(this IServiceCollection services, CustomizableEntity entity)
    {
        services.AddSingleton(entity);
        return services;
    }

    /// <summary>Registers a printable that is not a document; it gets default templates and can be rendered with <see cref="IPrintRenderer"/>.</summary>
    public static IServiceCollection AddPrintable(this IServiceCollection services, PrintableDefinition definition)
    {
        services.AddSingleton(definition);
        return services;
    }
}
