using System.Buffers;
using System.Collections.Concurrent;
using System.Data;
using System.Globalization;
using System.Reflection;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Makhazin.SharedKernel;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Metadata;

namespace Makhazin.BuildingBlocks.Data;

/// <summary>
/// Rows written with one statement per table and column set. The rows travel as one JSON parameter read with <c>OPENJSON</c>, so the
/// statement text never depends on how many rows there are and SQL Server compiles it once per database. EF's own batches (a 42-row
/// INSERT, 42 single-row UPDATEs, a MERGE per 42 audit rows) change text with every row count and column set, and compiling them costs
/// far more than running them: a 100-line posting spent most of its time in the SQL compiler.
/// </summary>
internal static class SetBasedSql
{
    /// <summary>
    /// The fewest rows (of one table and column set) written set-based. Below it EF's own statements are as cheap to compile and save a
    /// round trip, so a small document is saved exactly as before.
    /// </summary>
    public const int MinRows = 10;

    /// <summary>A column as the statement reads it: its JSON name is <c>p{index}</c> in the statement's column list.</summary>
    internal sealed record Column(IProperty Property, string Name, string ReadAs, Func<object?, object?>? ToProvider);

    /// <summary>A table the writer can fill: one entity type, every column written by the client, a single-column key.</summary>
    internal sealed record Table(IEntityType EntityType, string Name, IReadOnlyList<Column> Columns, Column? Key, IReadOnlySet<IProperty> Fixed);

    private static readonly Type[] Supported =
    [
        typeof(string), typeof(Guid), typeof(bool), typeof(byte), typeof(short), typeof(int), typeof(long), typeof(decimal), typeof(DateOnly),
        typeof(DateTime), typeof(DateTimeOffset),
    ];

    private static readonly ConcurrentDictionary<(IEntityType, bool), Table?> Tables = new();
    private static readonly ConcurrentDictionary<string, string> Statements = new(StringComparer.Ordinal);
    private static readonly JsonWriterOptions JsonOptions = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };

    /// <summary>
    /// The table of <paramref name="type"/>, or null when its rows need EF: owned or inherited types, shared or temporal tables, values
    /// the database generates or checks (defaults, computed columns, identity, row versions, concurrency tokens), unsupported value types.
    /// <paramref name="skipIdentityKey"/> leaves an identity key to the database (the audit log, whose ids nobody reads back).
    /// </summary>
    public static Table? Describe(IEntityType type, bool skipIdentityKey = false) => Tables.GetOrAdd((type, skipIdentityKey), static k => Build(k.Item1, k.Item2));

    private static Table? Build(IEntityType type, bool skipIdentityKey)
    {
        if (type.IsOwned() || type.BaseType is not null || type.GetDerivedTypes().Any() || type.GetComplexProperties().Any() || type.IsTemporal())
        {
            return null;
        }

        var tableName = type.GetTableName();
        if (tableName is null)
        {
            return null;
        }

        var schema = type.GetSchema();
        var mappings = type.GetTableMappings().ToList();
        if (mappings.Count != 1 || mappings[0].Table.EntityTypeMappings.Count() != 1)
        {
            return null;
        }

        var store = StoreObjectIdentifier.Table(tableName, schema);
        var columns = new List<Column>();
        Column? key = null;
        var primaryKey = type.FindPrimaryKey();
        foreach (var property in type.GetProperties())
        {
            var identity = property.GetValueGenerationStrategy() != Microsoft.EntityFrameworkCore.Metadata.SqlServerValueGenerationStrategy.None;
            if (identity && skipIdentityKey && property.IsPrimaryKey())
            {
                continue;
            }

            // A value the database makes (a default, a computed column) shows as generated on add or update, and is EF's to read back.
            if (identity || property.IsConcurrencyToken || property.ValueGenerated.HasFlag(ValueGenerated.OnUpdate)
                || (!property.IsPrimaryKey() && property.ValueGenerated != ValueGenerated.Never)
                || property.GetComputedColumnSql() is not null || property.GetDefaultValueSql() is not null
                || property.FindAnnotation(RelationalAnnotationNames.DefaultValue) is not null)
            {
                return null;
            }

            var name = property.GetColumnName(store);
            var mapping = property.FindRelationalTypeMapping();
            if (name is null || mapping is null)
            {
                return null;
            }

            var converter = mapping.Converter;
            var provider = Nullable.GetUnderlyingType(converter?.ProviderClrType ?? property.ClrType) ?? converter?.ProviderClrType ?? property.ClrType;
            if (!Supported.Contains(provider) || (provider == typeof(DateTime) && !mapping.StoreType.StartsWith("datetime2", StringComparison.OrdinalIgnoreCase)))
            {
                return null;
            }

            // A string is read one character longer than its column, so a value too long fails on assignment as EF's parameter would
            // (never silently cut).
            var readAs = provider != typeof(string) ? mapping.StoreType
                : mapping.Size is > 0 and var size && size < (mapping.IsUnicode ? 4000 : 8000) ? $"{(mapping.IsUnicode ? "nvarchar" : "varchar")}({size + 1})"
                : mapping.IsUnicode ? "nvarchar(max)" : "varchar(max)";
            var column = new Column(property, name, readAs, converter is null ? null : converter.ConvertToProvider);
            columns.Add(column);
            if (primaryKey is { Properties.Count: 1 } && primaryKey.Properties[0] == property)
            {
                key = column;
            }
        }

        // What a set-based update never writes: keys, foreign keys, unique-index columns, the soft-delete stamps and columns a filtered
        // unique index reads (their order against EF's own inserts and deletes of the same save would matter).
        var uniqueFilters = type.GetIndexes().Where(i => i.IsUnique && i.GetFilter() is not null).Select(i => i.GetFilter()!).ToList();
        var softDelete = typeof(ISoftDeletable).IsAssignableFrom(type.ClrType);
        var fixedColumns = type.GetProperties().Where(p => p.IsKey() || p.IsForeignKey() || p.GetContainingIndexes().Any(i => i.IsUnique)
                                                           || (softDelete && p.Name is nameof(ISoftDeletable.DeletedAt) or nameof(ISoftDeletable.DeletedBy))
                                                           || uniqueFilters.Any(f => f.Contains($"[{p.GetColumnName(store)}]", StringComparison.OrdinalIgnoreCase)))
            .ToHashSet();
        var quoted = schema is null ? $"[{tableName}]" : $"[{schema}].[{tableName}]";
        return new Table(type, quoted, columns, key, fixedColumns);
    }

    /// <summary>INSERT of every column of the rows.</summary>
    public static string Insert(Table table) => Statements.GetOrAdd($"I|{table.Name}", _ =>
    {
        var names = string.Join(", ", table.Columns.Select(c => $"[{c.Name}]"));
        var values = string.Join(", ", table.Columns.Select((_, i) => $"v.[p{i}]"));
        return $"INSERT INTO {table.Name} ({names}) SELECT {values} FROM OPENJSON(@rows) WITH ({With(table.Columns)}) AS v;";
    });

    /// <summary>
    /// UPDATE of <paramref name="columns"/> by key (the key is <c>p0</c>), returning the rows it found. The rows drive the join and each
    /// is sought by its key, as EF's single-row updates would (no scan of other rows, no other row locked).
    /// </summary>
    public static string Update(Table table, IReadOnlyList<Column> columns) => Statements.GetOrAdd($"U|{table.Name}|{string.Join(",", columns.Select(c => c.Name))}", _ =>
    {
        var read = new List<Column> { table.Key! };
        read.AddRange(columns);
        var set = string.Join(", ", columns.Select((c, i) => $"t.[{c.Name}] = v.[p{i + 1}]"));
        return $"SET NOCOUNT ON; UPDATE t SET {set} FROM OPENJSON(@rows) WITH ({With(read)}) AS v "
               + $"INNER LOOP JOIN {table.Name} AS t WITH (ROWLOCK, FORCESEEK) ON t.[{table.Key!.Name}] = v.[p0]; SELECT @@ROWCOUNT AS [Value];";
    });

    private static string With(IReadOnlyList<Column> columns) => string.Join(", ", columns.Select((c, i) => $"[p{i}] {c.ReadAs} '$.p{i}'"));

    /// <summary>The rows as a JSON array of objects <c>{"p0": ..., "p1": ...}</c> in the order of <paramref name="columns"/>.</summary>
    public static string Json<T>(IReadOnlyList<T> rows, IReadOnlyList<Column> columns, Func<T, IProperty, object?> value)
    {
        var buffer = new ArrayBufferWriter<byte>(Math.Max(256, rows.Count * columns.Count * 24));
        using (var w = new Utf8JsonWriter(buffer, JsonOptions))
        {
            w.WriteStartArray();
            foreach (var row in rows)
            {
                w.WriteStartObject();
                for (var i = 0; i < columns.Count; i++)
                {
                    var c = columns[i];
                    var v = value(row, c.Property);
                    w.WritePropertyName(Names[i]);
                    Write(w, v is not null && c.ToProvider is { } convert ? convert(v) : v);
                }

                w.WriteEndObject();
            }

            w.WriteEndArray();
        }

        return Encoding.UTF8.GetString(buffer.WrittenSpan);
    }

    private static readonly string[] Names = Enumerable.Range(0, 1024).Select(i => $"p{i}").ToArray();

    private static void Write(Utf8JsonWriter w, object? value)
    {
        switch (value)
        {
            case null:
                w.WriteNullValue();
                break;
            case string s:
                w.WriteStringValue(s);
                break;
            case Guid g:
                w.WriteStringValue(g);
                break;
            case bool b:
                w.WriteBooleanValue(b);
                break;
            case decimal d:
                // Read as the column's decimal type: rounded half away from zero, as SqlClient rounds a parameter to its scale.
                w.WriteNumberValue(d);
                break;
            case int i:
                w.WriteNumberValue(i);
                break;
            case long l:
                w.WriteNumberValue(l);
                break;
            case short sh:
                w.WriteNumberValue(sh);
                break;
            case byte by:
                w.WriteNumberValue(by);
                break;
            case DateOnly date:
                w.WriteStringValue(date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture));
                break;
            case DateTime dt:
                w.WriteStringValue(dt.ToString("yyyy-MM-dd'T'HH:mm:ss.fffffff", CultureInfo.InvariantCulture));
                break;
            case DateTimeOffset dto:
                w.WriteStringValue(dto.ToString("yyyy-MM-dd'T'HH:mm:ss.fffffffzzz", CultureInfo.InvariantCulture));
                break;
            default:
                throw new InvalidOperationException($"A set-based write cannot carry a {value.GetType().Name}.");
        }
    }

    /// <summary>Runs a statement in the context's transaction with the rows as its one parameter; an update returns the rows it found.</summary>
    public static async ValueTask<int> ExecuteAsync(DbContext context, string sql, string json, bool returnsCount, bool async, CancellationToken ct)
    {
        var rows = new SqlParameter("@rows", SqlDbType.NVarChar, -1) { Value = json };
        try
        {
            if (returnsCount)
            {
                var query = context.Database.SqlQueryRaw<int>(sql, rows);
                return async ? (await query.ToListAsync(ct)).Single() : query.AsEnumerable().Single();
            }

            return async ? await context.Database.ExecuteSqlRawAsync(sql, [rows], ct) : context.Database.ExecuteSqlRaw(sql, rows);
        }
        catch (SqlException e)
        {
            // As EF reports a failed save (callers map unique-key violations from the inner exception).
            throw new DbUpdateException("An error occurred while saving the entity changes. See the inner exception for details.", e);
        }
    }
}

/// <summary>
/// Writes the new and changed rows of <see cref="SetBasedWritesAttribute"/> entity types with <see cref="SetBasedSql"/> when a save runs
/// inside a transaction (every posting does). Registered after <see cref="AuditingInterceptor"/>: the guards, timestamps and audit rows
/// of those rows are made exactly as for any other row. The rows are taken from EF's save (marked saved) and written right after it in
/// the same transaction, new rows after the rows EF inserts (their documents), then the changes; a failed save gives them back to EF.
/// A row type something else in the same save points at (a foreign key EF writes) stays with EF, and an update never touches keys,
/// foreign keys or unique columns, so the order of the writes cannot matter.
/// </summary>
public sealed class SetBasedWritesInterceptor : SaveChangesInterceptor
{
    private static readonly ConcurrentDictionary<Type, bool> OptedIn = new();

    private sealed class Group(SetBasedSql.Table table, bool insert, IReadOnlyList<SetBasedSql.Column> columns)
    {
        public SetBasedSql.Table Table { get; } = table;
        public bool Insert { get; } = insert;
        public IReadOnlyList<SetBasedSql.Column> Columns { get; } = columns;
        public List<EntityEntry> Entries { get; } = [];
        public List<object?[]> Originals { get; } = [];
        public string Sql { get; set; } = "";
        public string Json { get; set; } = "";
        public bool Written { get; set; }
    }

    private readonly Dictionary<DbContext, List<Group>> _pending = new(ReferenceEqualityComparer.Instance);

    public override InterceptionResult<int> SavingChanges(DbContextEventData eventData, InterceptionResult<int> result)
    {
        Prepare(eventData.Context);
        return result;
    }

    public override ValueTask<InterceptionResult<int>> SavingChangesAsync(DbContextEventData eventData, InterceptionResult<int> result,
        CancellationToken cancellationToken = default)
    {
        Prepare(eventData.Context);
        return ValueTask.FromResult(result);
    }

    public override int SavedChanges(SaveChangesCompletedEventData eventData, int result)
    {
        WriteAsync(eventData.Context, async: false, CancellationToken.None).AsTask().GetAwaiter().GetResult();
        return result;
    }

    public override async ValueTask<int> SavedChangesAsync(SaveChangesCompletedEventData eventData, int result, CancellationToken cancellationToken = default)
    {
        await WriteAsync(eventData.Context, async: true, cancellationToken);
        return result;
    }

    public override void SaveChangesFailed(DbContextErrorEventData eventData) => GiveBack(eventData.Context);

    public override Task SaveChangesFailedAsync(DbContextErrorEventData eventData, CancellationToken cancellationToken = default)
    {
        GiveBack(eventData.Context);
        return Task.CompletedTask;
    }

    public override void SaveChangesCanceled(DbContextEventData eventData) => GiveBack(eventData.Context);

    public override Task SaveChangesCanceledAsync(DbContextEventData eventData, CancellationToken cancellationToken = default)
    {
        GiveBack(eventData.Context);
        return Task.CompletedTask;
    }

    /// <summary>Whether the rows of <paramref name="type"/> can be written set-based (an opted-in type that cannot is left to EF).</summary>
    public static bool CanWrite(IEntityType type, bool skipIdentityKey = false) => SetBasedSql.Describe(type, skipIdentityKey) is not null;

    private static bool IsOptedIn(Type type) => OptedIn.GetOrAdd(type, static t => t.GetCustomAttribute<SetBasedWritesAttribute>() is not null);

    private void Prepare(DbContext? context)
    {
        if (context is null)
        {
            return;
        }

        // A save that failed before EF saw it (a guard refused it) leaves nothing behind.
        GiveBack(context);
        if (context.Database.CurrentTransaction is null)
        {
            return;
        }

        // The timestamps the auditing interceptor has just set must count as changes.
        context.ChangeTracker.DetectChanges();
        var inserts = new Dictionary<IEntityType, Group>();
        var updates = new Dictionary<string, Group>(StringComparer.Ordinal);
        var others = new List<EntityEntry>();
        var deleted = new HashSet<(IEntityType, object?)>();
        foreach (var entry in context.ChangeTracker.Entries())
        {
            if (entry.State == EntityState.Deleted && SetBasedSql.Describe(entry.Metadata)?.Key is { } deletedKey)
            {
                deleted.Add((entry.Metadata, entry.Property(deletedKey.Property).CurrentValue));
            }

            if (entry.State is not (EntityState.Added or EntityState.Modified))
            {
                continue;
            }

            var table = IsOptedIn(entry.Metadata.ClrType) ? SetBasedSql.Describe(entry.Metadata) : null;
            if (table is null)
            {
                others.Add(entry);
                continue;
            }

            if (entry.State == EntityState.Added)
            {
                if (!inserts.TryGetValue(entry.Metadata, out var group))
                {
                    inserts[entry.Metadata] = group = new Group(table, insert: true, table.Columns);
                }

                group.Entries.Add(entry);
                continue;
            }

            var changed = table.Columns.Where(c => entry.Property(c.Property).IsModified).ToList();
            if (table.Key is null || changed.Count == 0 || changed.Any(c => table.Fixed.Contains(c.Property))
                || entry.Properties.Any(p => p.IsModified && table.Columns.All(c => c.Property != p.Metadata)))
            {
                others.Add(entry);
                continue;
            }

            var signature = $"{table.Name}|{string.Join(",", changed.Select(c => c.Name))}";
            if (!updates.TryGetValue(signature, out var updateGroup))
            {
                updates[signature] = updateGroup = new Group(table, insert: false, changed);
            }

            updateGroup.Entries.Add(entry);
        }

        // Small groups stay with EF (a small document is saved exactly as before), and so do new rows that take the key of a row deleted in
        // the same save (a draft's lines replaced by id: EF deletes before it inserts).
        foreach (var (key, group) in inserts.Where(x => x.Value.Entries.Count < SetBasedSql.MinRows
                                                       || (x.Value.Table.Key is { } k && x.Value.Entries.Any(e => deleted.Contains((x.Key, e.Property(k.Property).CurrentValue)))))
                     .ToList())
        {
            others.AddRange(group.Entries);
            inserts.Remove(key);
        }

        foreach (var (key, group) in updates.Where(x => x.Value.Entries.Count < SetBasedSql.MinRows).ToList())
        {
            others.AddRange(group.Entries);
            updates.Remove(key);
        }

        // New rows are written after EF's: a row type that rows EF writes point at stays with EF, and principals go before dependents.
        var stayWithEf = true;
        while (stayWithEf)
        {
            stayWithEf = false;
            foreach (var (type, group) in inserts.ToList())
            {
                if (type.GetReferencingForeignKeys().Select(fk => fk.DeclaringEntityType)
                    .Any(dependent => dependent == type || others.Any(o => dependent.IsAssignableFrom(o.Metadata))))
                {
                    others.AddRange(group.Entries);
                    inserts.Remove(type);
                    stayWithEf = true;
                }
            }
        }

        if (inserts.Count == 0 && updates.Count == 0)
        {
            return;
        }

        var ordered = Order(inserts);
        var groups = new List<Group>();
        groups.AddRange(ordered);
        groups.AddRange(updates.Values);
        foreach (var group in groups)
        {
            if (group.Insert)
            {
                group.Sql = SetBasedSql.Insert(group.Table);
                group.Json = SetBasedSql.Json(group.Entries, group.Columns, static (e, p) => e.CurrentValues[p]);
                foreach (var entry in group.Entries)
                {
                    entry.State = EntityState.Unchanged;
                }
            }
            else
            {
                var read = new List<SetBasedSql.Column> { group.Table.Key! };
                read.AddRange(group.Columns);
                group.Sql = SetBasedSql.Update(group.Table, group.Columns);
                group.Json = SetBasedSql.Json(group.Entries, read, static (e, p) => e.CurrentValues[p]);
                foreach (var entry in group.Entries)
                {
                    group.Originals.Add(group.Columns.Select(c => entry.OriginalValues[c.Property]).ToArray());
                    entry.OriginalValues.SetValues(entry.CurrentValues);
                    entry.State = EntityState.Unchanged;
                }
            }
        }

        _pending[context] = groups;
    }

    /// <summary>Insert groups with principals first; on a cycle every new row stays with EF (none of the opted-in types point at each other).</summary>
    private static List<Group> Order(Dictionary<IEntityType, Group> inserts)
    {
        var result = new List<Group>();
        var left = inserts.ToDictionary();
        while (left.Count > 0)
        {
            var ready = left.Where(x => x.Key.GetForeignKeys().All(fk => fk.PrincipalEntityType == x.Key || !left.ContainsKey(fk.PrincipalEntityType))).ToList();
            if (ready.Count == 0)
            {
                return [];
            }

            foreach (var (type, group) in ready)
            {
                result.Add(group);
                left.Remove(type);
            }
        }

        return result;
    }

    private async ValueTask WriteAsync(DbContext? context, bool async, CancellationToken ct)
    {
        if (context is null || !_pending.Remove(context, out var groups))
        {
            return;
        }

        try
        {
            foreach (var group in groups)
            {
                var found = await SetBasedSql.ExecuteAsync(context, group.Sql, group.Json, returnsCount: !group.Insert, async, ct);
                if (!group.Insert && found != group.Entries.Count)
                {
                    throw new DbUpdateConcurrencyException(
                        $"The database operation was expected to affect {group.Entries.Count} row(s), but actually affected {found} row(s); data may have been modified or deleted since entities were loaded.");
                }

                group.Written = true;
            }
        }
        catch
        {
            GiveBack(groups);
            throw;
        }
    }

    private void GiveBack(DbContext? context)
    {
        if (context is not null && _pending.Remove(context, out var groups))
        {
            GiveBack(groups);
        }
    }

    /// <summary>The rows not written go back to EF as they were (added, or changed with their original values).</summary>
    private static void GiveBack(List<Group> groups)
    {
        foreach (var group in groups.Where(g => !g.Written))
        {
            for (var i = 0; i < group.Entries.Count; i++)
            {
                var entry = group.Entries[i];
                if (group.Insert)
                {
                    entry.State = EntityState.Added;
                    continue;
                }

                for (var c = 0; c < group.Columns.Count; c++)
                {
                    entry.OriginalValues[group.Columns[c].Property] = group.Originals[i][c];
                    entry.Property(group.Columns[c].Property).IsModified = true;
                }
            }
        }
    }
}
