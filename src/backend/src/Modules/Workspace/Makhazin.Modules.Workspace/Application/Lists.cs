using System.Linq.Expressions;
using System.Reflection;
using System.Text.Json;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Workspace.Application;

/// <summary>One condition. <see cref="Op"/>: eq, neq, contains, startsWith, gt, gte, lt, lte, between, in, isNull, isNotNull.</summary>
public sealed record ListFilter(string Field, string Op, JsonElement? Value = null, JsonElement? Value2 = null);

public sealed record ListSort(string Field, bool Desc = false);

/// <summary>A list query: the same shape is stored in saved filters and sent to export.</summary>
public sealed record ListRequest(
    int Page = 1,
    int PageSize = 25,
    string? Search = null,
    IReadOnlyList<ListFilter>? Filters = null,
    IReadOnlyList<ListSort>? Sort = null,
    string? GroupBy = null,
    IReadOnlyList<string>? Columns = null,
    bool IncludeCustomFields = false);

public sealed record ListGroup(object? Key, int Count, IReadOnlyDictionary<string, decimal> Sums);

public sealed record ListResult(IReadOnlyList<IReadOnlyDictionary<string, object?>> Items, int Total, int Page, int PageSize, IReadOnlyList<ListGroup>? Groups);

public sealed record ListFieldDto(string Key, string LabelAr, string LabelEn, ListFieldType Type, bool Filterable, bool Sortable, bool Groupable, bool Searchable,
    bool Hidden, IReadOnlyList<ListOption>? Options, bool IsCustom);

public sealed record ListDefinitionDto(string Key, string? CustomFieldEntityType, string DefaultSort, bool CanExport, IReadOnlyList<ListFieldDto> Fields);

/// <summary>
/// The list engine behind every grid (SPEC §4.6): filters, search, sort, paging, group-by with totals,
/// custom-field columns and filters, and the same query for Excel and PDF export.
/// Everything runs in SQL through EF Core on the source module's own context.
/// </summary>
public sealed class ListEngine(
    IEnumerable<IListSource> sources,
    IPermissionChecker permissions,
    IFeatureChecker features,
    ICustomFields customFields,
    WorkspaceDbContext ws,
    IServiceProvider services)
{
    public const int MaxPageSize = 200;
    public const int MaxExportRows = 50_000;

    private static readonly MethodInfo RunMethod = typeof(ListEngine).GetMethod(nameof(RunAsync), BindingFlags.NonPublic | BindingFlags.Instance)!;

    public async Task<IListSource> SourceAsync(string key, bool export, CancellationToken ct)
    {
        var source = sources.FirstOrDefault(s => s.Key == key) ?? throw ApiException.NotFound("LIST_NOT_FOUND");
        if (!await features.IsEnabledAsync(source.ModuleKey, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await permissions.DemandAsync(export ? source.ExportPermission : source.ViewPermission, ct);
        return source;
    }

    public async Task<ListDefinitionDto> DefinitionAsync(string key, CancellationToken ct)
    {
        var source = await SourceAsync(key, export: false, ct);
        var granted = await permissions.GetAsync(ct);
        var fields = source.Fields.Where(f => f.SensitivePermission is null || granted.Contains(f.SensitivePermission))
            .Select(f => new ListFieldDto(f.Key, f.LabelAr, f.LabelEn, f.Type, f.Filterable, f.Sortable, f.Groupable, f.Searchable, f.Hidden, f.Options, false))
            .ToList();
        if (source.CustomFieldEntityType is { } entity)
        {
            foreach (var cf in await customFields.DefinitionsAsync(entity, ct))
            {
                fields.Add(new ListFieldDto($"cf.{cf.Key}", cf.LabelAr, cf.LabelEn, ToListType(cf.Type), cf.ShowInFilters, false, false, false, !cf.ShowInList,
                    cf.Type == CustomFieldType.Select ? cf.Options.Select(o => new ListOption(o.Value, o.LabelAr, o.LabelEn)).ToList() : null, true));
            }
        }

        return new ListDefinitionDto(source.Key, source.CustomFieldEntityType, source.DefaultSort, granted.Contains(source.ExportPermission), fields);
    }

    public async Task<ListResult> QueryAsync(string key, ListRequest request, bool export, CancellationToken ct)
    {
        var source = await SourceAsync(key, export, ct);
        var query = await source.QueryAsync(services, ct);
        var run = RunMethod.MakeGenericMethod(source.RowType);
        return await (Task<ListResult>)run.Invoke(this, [source, query, request, export, ct])!;
    }

    private async Task<ListResult> RunAsync<TRow>(IListSource source, IQueryable query, ListRequest request, bool export, CancellationToken ct) where TRow : class
    {
        var rows = (IQueryable<TRow>)query;
        var fields = source.Fields.ToDictionary(f => f.Key, StringComparer.OrdinalIgnoreCase);
        var granted = await permissions.GetAsync(ct);

        if (!string.IsNullOrWhiteSpace(request.Search))
        {
            rows = Search(rows, request.Search.Trim(), source.Fields.Where(f => f.Searchable && f.Type == ListFieldType.Text).Select(f => f.Key));
        }

        foreach (var filter in request.Filters ?? [])
        {
            if (filter.Field.StartsWith("cf.", StringComparison.Ordinal))
            {
                if (source.CustomFieldEntityType is null)
                {
                    throw ApiException.Validation("filters", "UNKNOWN_FIELD");
                }

                var ids = await CustomFieldMatchesAsync(source.CustomFieldEntityType, filter, ct);
                rows = rows.Where(IdIn<TRow>(ids));
                continue;
            }

            if (!fields.TryGetValue(filter.Field, out var field) || !field.Filterable
                || (field.SensitivePermission is not null && !granted.Contains(field.SensitivePermission)))
            {
                throw ApiException.Validation("filters", "UNKNOWN_FIELD");
            }

            rows = rows.Where(Condition<TRow>(field, filter));
        }

        var total = await rows.CountAsync(ct);
        IReadOnlyList<ListGroup>? groups = null;
        if (!string.IsNullOrWhiteSpace(request.GroupBy))
        {
            if (!fields.TryGetValue(request.GroupBy, out var groupField) || !groupField.Groupable)
            {
                throw ApiException.Validation("groupBy", "UNKNOWN_FIELD");
            }

            groups = await GroupAsync(rows, groupField, source.Fields.Where(f => f.Type is ListFieldType.Money or ListFieldType.Number
                && (f.SensitivePermission is null || granted.Contains(f.SensitivePermission))).Take(3).ToList(), ct);
        }

        rows = Order(rows, request.Sort is { Count: > 0 } sort ? sort : [new ListSort(source.DefaultSort, source.DefaultSort == "id")], fields);
        var pageSize = export ? MaxExportRows : Math.Clamp(request.PageSize, 1, MaxPageSize);
        var page = export ? 1 : Math.Max(1, request.Page);
        var list = await rows.Skip((page - 1) * pageSize).Take(pageSize).AsNoTracking().ToListAsync(ct);

        var visible = source.Fields.Where(f => f.SensitivePermission is null || granted.Contains(f.SensitivePermission)).ToList();
        var items = list.Select(r => ToDictionary(r, visible)).ToList();
        if ((request.IncludeCustomFields || export) && source.CustomFieldEntityType is { } entity && items.Count > 0)
        {
            var ids = items.Select(i => (Guid)i["id"]!).ToList();
            var values = await customFields.GetManyAsync(entity, ids, ct);
            foreach (var item in items)
            {
                if (values.TryGetValue((Guid)item["id"]!, out var own))
                {
                    foreach (var (k, v) in own)
                    {
                        item[$"cf.{k}"] = v;
                    }
                }
            }
        }

        return new ListResult(items, total, page, pageSize, groups);
    }

    private static IQueryable<TRow> Search<TRow>(IQueryable<TRow> rows, string term, IEnumerable<string> keys)
    {
        var row = Expression.Parameter(typeof(TRow), "r");
        Expression? any = null;
        var contains = typeof(string).GetMethod(nameof(string.Contains), [typeof(string)])!;
        foreach (var key in keys)
        {
            var member = Member(row, key);
            var test = Expression.AndAlso(Expression.NotEqual(member, Expression.Constant(null, typeof(string))),
                Expression.Call(member, contains, Expression.Constant(term)));
            any = any is null ? test : Expression.OrElse(any, test);
        }

        return any is null ? rows : rows.Where(Expression.Lambda<Func<TRow, bool>>(any, row));
    }

    private static Expression<Func<TRow, bool>> Condition<TRow>(ListField field, ListFilter filter)
    {
        var row = Expression.Parameter(typeof(TRow), "r");
        var member = Member(row, field.Key);
        var type = member.Type;
        var underlying = Nullable.GetUnderlyingType(type) ?? type;
        Expression Value(JsonElement? json) => Expression.Constant(Convert(json, underlying, field), type);

        Expression body = filter.Op switch
        {
            "eq" => Expression.Equal(member, Value(filter.Value)),
            "neq" => Expression.NotEqual(member, Value(filter.Value)),
            "gt" => Expression.GreaterThan(member, Value(filter.Value)),
            "gte" => Expression.GreaterThanOrEqual(member, Value(filter.Value)),
            "lt" => Expression.LessThan(member, Value(filter.Value)),
            "lte" => Expression.LessThanOrEqual(member, Value(filter.Value)),
            "between" => Expression.AndAlso(Expression.GreaterThanOrEqual(member, Value(filter.Value)), Expression.LessThanOrEqual(member, Value(filter.Value2))),
            "isNull" => Expression.Equal(member, Expression.Constant(null, type)),
            "isNotNull" => Expression.NotEqual(member, Expression.Constant(null, type)),
            "contains" when type == typeof(string) => Expression.AndAlso(Expression.NotEqual(member, Expression.Constant(null, type)),
                Expression.Call(member, typeof(string).GetMethod(nameof(string.Contains), [typeof(string)])!, Value(filter.Value))),
            "startsWith" when type == typeof(string) => Expression.AndAlso(Expression.NotEqual(member, Expression.Constant(null, type)),
                Expression.Call(member, typeof(string).GetMethod(nameof(string.StartsWith), [typeof(string)])!, Value(filter.Value))),
            "in" => In(member, filter.Value, underlying, field),
            _ => throw ApiException.Validation("filters", "UNKNOWN_OPERATOR"),
        };
        return Expression.Lambda<Func<TRow, bool>>(body, row);
    }

    private static Expression In(MemberExpression member, JsonElement? json, Type underlying, ListField field)
    {
        if (json is not { ValueKind: JsonValueKind.Array } array)
        {
            throw ApiException.Validation("filters", "INVALID_VALUE");
        }

        var listType = typeof(List<>).MakeGenericType(member.Type);
        var list = (System.Collections.IList)Activator.CreateInstance(listType)!;
        foreach (var item in array.EnumerateArray())
        {
            list.Add(Convert(item, underlying, field));
        }

        return Expression.Call(Expression.Constant(list), listType.GetMethod("Contains")!, member);
    }

    private static object? Convert(JsonElement? json, Type type, ListField field)
    {
        if (json is null || json.Value.ValueKind is JsonValueKind.Null or JsonValueKind.Undefined)
        {
            return null;
        }

        var value = json.Value;
        try
        {
            if (type == typeof(string))
            {
                return value.ValueKind == JsonValueKind.String ? value.GetString() : value.ToString();
            }

            if (type.IsEnum)
            {
                return Enum.Parse(type, value.GetString()!, ignoreCase: true);
            }

            if (type == typeof(Guid))
            {
                return value.GetGuid();
            }

            if (type == typeof(bool))
            {
                return value.GetBoolean();
            }

            if (type == typeof(DateOnly))
            {
                return DateOnly.Parse(value.GetString()!, System.Globalization.CultureInfo.InvariantCulture);
            }

            if (type == typeof(DateTimeOffset))
            {
                return value.GetDateTimeOffset();
            }

            if (type == typeof(DateTime))
            {
                return value.GetDateTime();
            }

            return System.Convert.ChangeType(value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText(), type, System.Globalization.CultureInfo.InvariantCulture);
        }
        catch (Exception e) when (e is FormatException or InvalidOperationException or ArgumentException or OverflowException)
        {
            throw ApiException.Validation("filters", "INVALID_VALUE");
        }
    }

    private static IQueryable<TRow> Order<TRow>(IQueryable<TRow> rows, IReadOnlyList<ListSort> sort, IReadOnlyDictionary<string, ListField> fields)
    {
        var ordered = false;
        foreach (var s in sort)
        {
            if (!fields.TryGetValue(s.Field, out var field) || !field.Sortable)
            {
                if (!string.Equals(s.Field, "id", StringComparison.OrdinalIgnoreCase))
                {
                    throw ApiException.Validation("sort", "UNKNOWN_FIELD");
                }
            }

            var row = Expression.Parameter(typeof(TRow), "r");
            var member = Member(row, s.Field);
            var lambda = Expression.Lambda(member, row);
            var name = (ordered ? "ThenBy" : "OrderBy") + (s.Desc ? "Descending" : "");
            rows = (IQueryable<TRow>)rows.Provider.CreateQuery(Expression.Call(typeof(Queryable), name, [typeof(TRow), member.Type], rows.Expression, Expression.Quote(lambda)));
            ordered = true;
        }

        return rows;
    }

    private static async Task<IReadOnlyList<ListGroup>> GroupAsync<TRow>(IQueryable<TRow> rows, ListField groupField, IReadOnlyList<ListField> sums, CancellationToken ct)
    {
        var row = Expression.Parameter(typeof(TRow), "r");
        var key = Member(row, groupField.Key);
        var method = typeof(ListEngine).GetMethod(nameof(GroupTypedAsync), BindingFlags.NonPublic | BindingFlags.Static)!.MakeGenericMethod(typeof(TRow), key.Type);
        return await (Task<IReadOnlyList<ListGroup>>)method.Invoke(null, [rows, Expression.Lambda(key, row), sums, ct])!;
    }

    private static async Task<IReadOnlyList<ListGroup>> GroupTypedAsync<TRow, TKey>(IQueryable<TRow> rows, Expression<Func<TRow, TKey>> key, IReadOnlyList<ListField> sums, CancellationToken ct)
    {
        var group = Expression.Parameter(typeof(IGrouping<TKey, TRow>), "g");
        var bindings = new List<MemberBinding>
        {
            Expression.Bind(typeof(GroupAggregate<TKey>).GetProperty(nameof(GroupAggregate<TKey>.Key))!, Expression.Property(group, "Key")),
            Expression.Bind(typeof(GroupAggregate<TKey>).GetProperty(nameof(GroupAggregate<TKey>.Count))!,
                Expression.Call(typeof(Enumerable), nameof(Enumerable.Count), [typeof(TRow)], group)),
        };
        for (var i = 0; i < sums.Count; i++)
        {
            var row = Expression.Parameter(typeof(TRow), "r");
            var member = Member(row, sums[i].Key);
            Expression selector = member.Type == typeof(decimal) ? member : Expression.Convert(member, typeof(decimal?));
            var sum = Expression.Call(typeof(Enumerable), nameof(Enumerable.Sum), [typeof(TRow)], group, Expression.Lambda(selector, row));
            Expression asNullable = sum.Type == typeof(decimal) ? Expression.Convert(sum, typeof(decimal?)) : sum;
            bindings.Add(Expression.Bind(typeof(GroupAggregate<TKey>).GetProperty($"S{i}")!, asNullable));
        }

        var projection = Expression.Lambda<Func<IGrouping<TKey, TRow>, GroupAggregate<TKey>>>(
            Expression.MemberInit(Expression.New(typeof(GroupAggregate<TKey>)), bindings), group);
        var result = await rows.GroupBy(key).Select(projection).OrderByDescending(g => g.Count).Take(200).ToListAsync(ct);
        return result.Select(g => new ListGroup(g.Key, g.Count, sums.Select((f, i) => (f.Key, Value: i switch { 0 => g.S0, 1 => g.S1, _ => g.S2 } ?? 0))
            .ToDictionary(x => x.Key, x => x.Value))).ToList();
    }

    private async Task<List<Guid>> CustomFieldMatchesAsync(string entityType, ListFilter filter, CancellationToken ct)
    {
        var key = filter.Field[3..];
        var definition = (await customFields.DefinitionsAsync(entityType, ct)).FirstOrDefault(d => d.Key == key)
                         ?? throw ApiException.Validation("filters", "UNKNOWN_FIELD");
        var values = ws.CustomFieldValues.AsNoTracking().Where(v => v.EntityType == entityType && v.FieldKey == key);
        string? text = filter.Value is { ValueKind: JsonValueKind.String } s ? s.GetString() : filter.Value?.ToString();
        values = (definition.Type, filter.Op) switch
        {
            (CustomFieldType.Number, "eq") => values.Where(v => v.ValueNumber == decimal.Parse(text!)),
            (CustomFieldType.Number, "gt") => values.Where(v => v.ValueNumber > decimal.Parse(text!)),
            (CustomFieldType.Number, "gte") => values.Where(v => v.ValueNumber >= decimal.Parse(text!)),
            (CustomFieldType.Number, "lt") => values.Where(v => v.ValueNumber < decimal.Parse(text!)),
            (CustomFieldType.Number, "lte") => values.Where(v => v.ValueNumber <= decimal.Parse(text!)),
            (CustomFieldType.Date, "eq") => values.Where(v => v.ValueDate == DateOnly.Parse(text!)),
            (CustomFieldType.Date, "gte") => values.Where(v => v.ValueDate >= DateOnly.Parse(text!)),
            (CustomFieldType.Date, "lte") => values.Where(v => v.ValueDate <= DateOnly.Parse(text!)),
            (CustomFieldType.Boolean, "eq") => values.Where(v => v.ValueBoolean == (text == "true" || text == "True")),
            (_, "contains") => values.Where(v => v.ValueText != null && v.ValueText.Contains(text!)),
            (_, "eq") => values.Where(v => v.ValueText == text),
            _ => throw ApiException.Validation("filters", "UNKNOWN_OPERATOR"),
        };
        return await values.Select(v => v.EntityId).Distinct().Take(10_000).ToListAsync(ct);
    }

    private static Expression<Func<TRow, bool>> IdIn<TRow>(List<Guid> ids)
    {
        var row = Expression.Parameter(typeof(TRow), "r");
        var body = Expression.Call(Expression.Constant(ids), typeof(List<Guid>).GetMethod("Contains")!, Member(row, "id"));
        return Expression.Lambda<Func<TRow, bool>>(body, row);
    }

    private static MemberExpression Member(ParameterExpression row, string key)
    {
        var property = row.Type.GetProperty(key, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)
                       ?? throw new InvalidOperationException($"{row.Type.Name} has no property {key}.");
        return Expression.Property(row, property);
    }

    private static Dictionary<string, object?> ToDictionary<TRow>(TRow row, IReadOnlyList<ListField> visible)
    {
        var item = new Dictionary<string, object?>(StringComparer.Ordinal);
        var type = typeof(TRow);
        item["id"] = type.GetProperty("Id")!.GetValue(row);
        foreach (var field in visible)
        {
            var value = type.GetProperty(field.Key, BindingFlags.Public | BindingFlags.Instance | BindingFlags.IgnoreCase)?.GetValue(row);
            item[field.Key] = value is Enum e ? e.ToString() : value;
        }

        return item;
    }

    private static ListFieldType ToListType(CustomFieldType type) => type switch
    {
        CustomFieldType.Number => ListFieldType.Number,
        CustomFieldType.Date => ListFieldType.Date,
        CustomFieldType.Boolean => ListFieldType.Boolean,
        CustomFieldType.Select => ListFieldType.Enum,
        _ => ListFieldType.Text,
    };
}

/// <summary>Group-by result row (EF Core projects into it).</summary>
public sealed class GroupAggregate<TKey>
{
    public TKey Key { get; set; } = default!;
    public int Count { get; set; }
    public decimal? S0 { get; set; }
    public decimal? S1 { get; set; }
    public decimal? S2 { get; set; }
}
