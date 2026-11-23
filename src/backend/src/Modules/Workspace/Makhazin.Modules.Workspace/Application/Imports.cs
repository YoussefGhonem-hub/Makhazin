using System.Globalization;
using ClosedXML.Excel;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.Modules.Workspace.Domain;
using Makhazin.Modules.Workspace.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Workspace.Application;

public sealed record ImportDefinitionDto(string Key, string ModuleKey, string NameAr, string NameEn, IReadOnlyList<ImportColumn> Columns,
    IReadOnlyList<ImportParameter> Parameters);

public sealed record ImportJobDto(Guid Id, string DefinitionKey, string FileName, ImportStatus Status, IReadOnlyList<string> Headers,
    IReadOnlyDictionary<string, string> Mapping, int TotalRows, int ErrorRows, int ImportedRows, DateTimeOffset CreatedAt, DateTimeOffset? CompletedAt,
    IReadOnlyDictionary<string, string> Parameters);

public sealed record ImportValidationDto(ImportJobDto Job, IReadOnlyList<ImportRowError> Errors, IReadOnlyList<IReadOnlyDictionary<string, string?>> Preview);

/// <summary>The upload's parameter values for the definition being validated or imported (scoped).</summary>
internal sealed class ImportContext : IImportContext
{
    public IReadOnlyDictionary<string, string> Parameters { get; set; } = new Dictionary<string, string>();
}

/// <summary>
/// The import flow (SPEC §4.6): template, upload of an Excel or CSV file (with the definition's parameters), column
/// mapping (suggested from the headers in Arabic or English), validation with a per-row error report, then an
/// all-or-nothing import.
/// </summary>
public sealed class ImportService(
    WorkspaceDbContext db,
    IEnumerable<IImportDefinition> definitions,
    IPermissionChecker permissions,
    IFeatureChecker features,
    IFileStorage files,
    ITenantContext tenant,
    ICurrentUser user,
    TenantDatabase database,
    IAuditLogger audit,
    IServiceProvider services,
    IImportContext importContext,
    TimeProvider time)
{
    public const int MaxRows = 10_000;
    public const long MaxBytes = 10 * 1024 * 1024;

    private enum FileFormat
    {
        Excel,
        Csv,
    }

    public async Task<IReadOnlyList<ImportDefinitionDto>> ListAsync(CancellationToken ct)
    {
        var granted = await permissions.GetAsync(ct);
        var enabled = await features.EnabledModulesAsync(ct);
        return definitions.Where(d => granted.Contains(d.Permission) && enabled.Contains(d.ModuleKey))
            .Select(d => new ImportDefinitionDto(d.Key, d.ModuleKey, d.NameAr, d.NameEn, d.Columns, d.Parameters)).ToList();
    }

    public async Task<byte[]> TemplateAsync(string key, string language, CancellationToken ct)
    {
        var definition = await DefinitionAsync(key, ct);
        var arabic = language == "ar";
        using var workbook = new XLWorkbook();
        var data = workbook.Worksheets.Add(arabic ? "البيانات" : "Data");
        data.RightToLeft = arabic;
        for (var i = 0; i < definition.Columns.Count; i++)
        {
            var column = definition.Columns[i];
            var header = data.Cell(1, i + 1);
            header.Value = arabic ? column.LabelAr : column.LabelEn;
            header.Style.Font.Bold = true;
            header.Style.Fill.BackgroundColor = XLColor.FromHtml(column.Required ? "#CFE7DF" : "#F4FAF7");
            data.Cell(2, i + 1).Value = column.Example ?? "";
        }

        data.Columns().AdjustToContents();
        var help = workbook.Worksheets.Add(arabic ? "التعليمات" : "Instructions");
        help.RightToLeft = arabic;
        help.Cell(1, 1).Value = arabic ? "العمود" : "Column";
        help.Cell(1, 2).Value = arabic ? "إجباري" : "Required";
        help.Cell(1, 3).Value = arabic ? "النوع" : "Type";
        help.Row(1).Style.Font.Bold = true;
        for (var i = 0; i < definition.Columns.Count; i++)
        {
            var column = definition.Columns[i];
            help.Cell(i + 2, 1).Value = arabic ? column.LabelAr : column.LabelEn;
            help.Cell(i + 2, 2).Value = column.Required ? (arabic ? "نعم" : "Yes") : (arabic ? "لا" : "No");
            help.Cell(i + 2, 3).Value = column.Type switch
            {
                ImportColumnType.Number => arabic ? "رقم" : "Number",
                ImportColumnType.Date => arabic ? "تاريخ (yyyy-mm-dd)" : "Date (yyyy-mm-dd)",
                ImportColumnType.Boolean => arabic ? "نعم / لا" : "Yes / No",
                _ => arabic ? "نص" : "Text",
            };
        }

        help.Columns().AdjustToContents();
        using var stream = new MemoryStream();
        workbook.SaveAs(stream);
        return stream.ToArray();
    }

    public Task<ImportJobDto> UploadAsync(string key, string fileName, Stream content, long length, CancellationToken ct) =>
        UploadAsync(key, fileName, content, length, null, ct);

    /// <summary>Stores an Excel (.xlsx) or CSV (.csv) file with the definition's parameters, and suggests the column mapping.</summary>
    public async Task<ImportJobDto> UploadAsync(string key, string fileName, Stream content, long length, IReadOnlyDictionary<string, string>? parameters,
        CancellationToken ct)
    {
        var definition = await DefinitionAsync(key, ct);
        if (length is <= 0 or > MaxBytes || FormatOf(fileName) is not { } format)
        {
            throw ApiException.BadRequest("INVALID_IMPORT_FILE");
        }

        var values = CheckParameters(definition, parameters);
        using var buffer = new MemoryStream();
        await content.CopyToAsync(buffer, ct);
        List<string> headers;
        try
        {
            buffer.Position = 0;
            headers = ReadHeaders(buffer, format);
        }
        catch (Exception e) when (e is not ApiException)
        {
            throw ApiException.BadRequest("INVALID_IMPORT_FILE", e is FormatException ? e.Message : null);
        }

        buffer.Position = 0;
        var job = new ImportJob
        {
            DefinitionKey = key,
            FileName = Path.GetFileName(fileName),
            StorageKey = await files.SaveAsync(tenant.Tenant.Id, "imports", fileName, buffer, ct),
            Headers = headers,
            Mapping = SuggestMapping(definition, headers),
            Parameters = values,
            CreatedBy = user.UserId,
            CreatedAt = time.GetUtcNow(),
        };
        db.ImportJobs.Add(job);
        await db.SaveChangesAsync(ct);
        return ToDto(job);
    }

    public async Task<ImportJobDto> GetAsync(Guid jobId, CancellationToken ct) => ToDto(await JobAsync(jobId, ct));

    public async Task<ImportJobDto> SetMappingAsync(Guid jobId, IReadOnlyDictionary<string, string> mapping, CancellationToken ct)
    {
        var job = await JobAsync(jobId, ct);
        var definition = await DefinitionAsync(job.DefinitionKey, ct);
        if (mapping.Any(m => definition.Columns.All(c => c.Key != m.Key) || !job.Headers.Contains(m.Value)))
        {
            throw ApiException.Validation("mapping", "INVALID_MAPPING");
        }

        job.Mapping = mapping.ToDictionary();
        job.Status = ImportStatus.Uploaded;
        await db.SaveChangesAsync(ct);
        return ToDto(job);
    }

    public async Task<ImportValidationDto> ValidateAsync(Guid jobId, CancellationToken ct)
    {
        var job = await JobAsync(jobId, ct);
        var definition = await DefinitionAsync(job.DefinitionKey, ct);
        var (rows, errors) = await ReadAndCheckAsync(job, definition, ct);
        await db.ImportJobErrors.Where(e => e.JobId == job.Id).ExecuteDeleteAsync(ct);
        db.ImportJobErrors.AddRange(errors.Take(5000).Select(e => new ImportJobError { JobId = job.Id, RowNumber = e.RowNumber, Column = e.Column, Code = e.Code }));
        job.TotalRows = rows.Count;
        job.ErrorRows = errors.Select(e => e.RowNumber).Distinct().Count();
        job.Status = ImportStatus.Validated;
        await db.SaveChangesAsync(ct);
        return new ImportValidationDto(ToDto(job), errors.Take(200).ToList(), rows.Take(20).Select(r => r.Values).ToList());
    }

    /// <summary>Imports every row in one transaction, only when no row has an error.</summary>
    public async Task<ImportJobDto> CommitAsync(Guid jobId, CancellationToken ct)
    {
        var job = await JobAsync(jobId, ct);
        if (job.Status == ImportStatus.Completed)
        {
            throw ApiException.Conflict("IMPORT_ALREADY_DONE");
        }

        var definition = await DefinitionAsync(job.DefinitionKey, ct);
        var (rows, errors) = await ReadAndCheckAsync(job, definition, ct);
        if (errors.Count > 0)
        {
            throw ApiException.Conflict("IMPORT_HAS_ERRORS", details: new { errorRows = errors.Select(e => e.RowNumber).Distinct().Count() });
        }

        var imported = await database.InTransactionAsync(async () =>
        {
            SetParameters(job);
            var count = await definition.ImportAsync(rows, services, ct);
            job.Status = ImportStatus.Completed;
            job.ImportedRows = count;
            job.TotalRows = rows.Count;
            job.ErrorRows = 0;
            job.CompletedAt = time.GetUtcNow();
            audit.Log(db, "Imported", "Import", job.DefinitionKey, $"{count} rows from {job.FileName}");
            await db.SaveChangesAsync(ct);
            return count;
        }, ct: ct);
        return ToDto(job) with { ImportedRows = imported };
    }

    /// <summary>The uploaded rows with an Errors column, for fixing in Excel (a CSV file comes back as a workbook).</summary>
    public async Task<byte[]> ErrorReportAsync(Guid jobId, string language, CancellationToken ct)
    {
        var job = await JobAsync(jobId, ct);
        var errors = await db.ImportJobErrors.AsNoTracking().Where(e => e.JobId == jobId).ToListAsync(ct);
        var bytes = await ReadFileAsync(job, ct);
        using var workbook = FormatOf(job.FileName) == FileFormat.Csv ? CsvWorkbook(bytes) : new XLWorkbook(new MemoryStream(bytes));
        var sheet = workbook.Worksheets.First();
        var errorColumn = Math.Max(job.Headers.Count, sheet.Row(1).LastCellUsed()?.Address.ColumnNumber ?? 0) + 1;
        sheet.Cell(1, errorColumn).Value = language == "ar" ? "الأخطاء" : "Errors";
        sheet.Cell(1, errorColumn).Style.Font.Bold = true;
        foreach (var group in errors.GroupBy(e => e.RowNumber))
        {
            var cell = sheet.Cell(group.Key, errorColumn);
            cell.Value = string.Join("; ", group.Select(e => e.Column is null ? e.Code : $"{e.Column}: {e.Code}"));
            cell.Style.Font.FontColor = XLColor.FromHtml("#BA1A1A");
        }

        using var output = new MemoryStream();
        workbook.SaveAs(output);
        return output.ToArray();
    }

    private static FileFormat? FormatOf(string fileName) =>
        fileName.EndsWith(".xlsx", StringComparison.OrdinalIgnoreCase) ? FileFormat.Excel
        : fileName.EndsWith(".csv", StringComparison.OrdinalIgnoreCase) ? FileFormat.Csv
        : null;

    private void SetParameters(ImportJob job)
    {
        if (importContext is ImportContext context)
        {
            context.Parameters = job.Parameters;
        }
    }

    /// <summary>Required parameters must be given; unknown ones are dropped; numbers and dates are checked like cells.</summary>
    private static Dictionary<string, string> CheckParameters(IImportDefinition definition, IReadOnlyDictionary<string, string>? given)
    {
        var values = new Dictionary<string, string>();
        var errors = new Dictionary<string, string[]>();
        foreach (var parameter in definition.Parameters)
        {
            var raw = given is not null && given.TryGetValue(parameter.Key, out var v) ? ImportValues.FromText(v, parameter.Type) : null;
            if (raw is null)
            {
                if (parameter.Required)
                {
                    errors[parameter.Key] = ["REQUIRED"];
                }

                continue;
            }

            var probe = new ImportRow(0, new Dictionary<string, string?> { [parameter.Key] = raw });
            var ok = parameter.Type switch
            {
                ImportColumnType.Number => probe.Number(parameter.Key) is not null,
                ImportColumnType.Date => probe.Date(parameter.Key) is not null,
                ImportColumnType.Boolean => probe.Boolean(parameter.Key) is not null,
                _ => raw.Length <= parameter.MaxLength,
            };
            if (!ok)
            {
                errors[parameter.Key] = [parameter.Type == ImportColumnType.Text ? "TOO_LONG" : "INVALID_VALUE"];
                continue;
            }

            values[parameter.Key] = raw;
        }

        return errors.Count > 0 ? throw ApiException.Validation(errors) : values;
    }

    private static List<string> ReadHeaders(MemoryStream buffer, FileFormat format)
    {
        if (format == FileFormat.Csv)
        {
            var table = CsvReader.Parse(buffer.ToArray());
            return table.Records.Count == 0 ? [] : table.Records[0].Select(h => h.Trim()).Where(h => h.Length > 0).Distinct().ToList();
        }

        using var workbook = new XLWorkbook(buffer);
        var sheet = workbook.Worksheets.First();
        return sheet.Row(1).CellsUsed().Select(c => c.GetFormattedString().Trim()).Where(h => h.Length > 0).ToList();
    }

    private static XLWorkbook CsvWorkbook(byte[] bytes)
    {
        var workbook = new XLWorkbook();
        var sheet = workbook.Worksheets.Add("Data");
        var records = CsvReader.Parse(bytes).Records;
        for (var r = 0; r < records.Count; r++)
        {
            for (var c = 0; c < records[r].Length; c++)
            {
                sheet.Cell(r + 1, c + 1).Value = records[r][c];
            }
        }

        return workbook;
    }

    private async Task<byte[]> ReadFileAsync(ImportJob job, CancellationToken ct)
    {
        await using var source = await files.OpenReadAsync(job.StorageKey, ct);
        using var buffer = new MemoryStream();
        await source.CopyToAsync(buffer, ct);
        return buffer.ToArray();
    }

    private async Task<(List<ImportRow> Rows, List<ImportRowError> Errors)> ReadAndCheckAsync(ImportJob job, IImportDefinition definition, CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        foreach (var column in definition.Columns.Where(c => c.Required && !job.Mapping.ContainsKey(c.Key)))
        {
            errors.Add(new ImportRowError(1, column.Key, "COLUMN_NOT_MAPPED"));
        }

        if (errors.Count > 0)
        {
            return ([], errors);
        }

        var bytes = await ReadFileAsync(job, ct);
        var rows = new List<ImportRow>();

        // Adds one data row; false once the row limit is reached.
        bool Add(int rowNumber, Func<int, ImportColumnType, string?> read, IReadOnlyDictionary<string, int> headerIndex)
        {
            if (rows.Count >= MaxRows)
            {
                errors.Add(new ImportRowError(rowNumber, null, "TOO_MANY_ROWS"));
                return false;
            }

            var values = new Dictionary<string, string?>();
            foreach (var column in definition.Columns)
            {
                if (job.Mapping.TryGetValue(column.Key, out var header) && headerIndex.TryGetValue(header, out var index))
                {
                    values[column.Key] = read(index, column.Type);
                }
            }

            if (values.Values.All(string.IsNullOrWhiteSpace))
            {
                return true;
            }

            var importRow = new ImportRow(rowNumber, values);
            errors.AddRange(TypeCheck(importRow, definition.Columns));
            rows.Add(importRow);
            return true;
        }

        if (FormatOf(job.FileName) == FileFormat.Csv)
        {
            var records = CsvReader.Parse(bytes).Records;
            var headerIndex = new Dictionary<string, int>();
            for (var i = 0; records.Count > 0 && i < records[0].Length; i++)
            {
                if (records[0][i].Trim() is { Length: > 0 } name)
                {
                    headerIndex.TryAdd(name, i);
                }
            }

            for (var r = 1; r < records.Count; r++)
            {
                var record = records[r];
                if (!Add(r + 1, (index, type) => index < record.Length ? ImportValues.FromText(record[index], type) : null, headerIndex))
                {
                    break;
                }
            }
        }
        else
        {
            using var workbook = new XLWorkbook(new MemoryStream(bytes));
            var sheet = workbook.Worksheets.First();
            var headerIndex = sheet.Row(1).CellsUsed().ToDictionary(c => c.GetFormattedString().Trim(), c => c.Address.ColumnNumber);
            foreach (var row in sheet.RowsUsed().Where(r => r.RowNumber() > 1))
            {
                if (!Add(row.RowNumber(), (index, type) => Read(row.Cell(index), type), headerIndex))
                {
                    break;
                }
            }
        }

        if (rows.Count == 0)
        {
            errors.Add(new ImportRowError(2, null, "NO_ROWS"));
        }

        var typeErrorRows = errors.Select(e => e.RowNumber).ToHashSet();
        var clean = rows.Where(r => !typeErrorRows.Contains(r.RowNumber)).ToList();
        if (clean.Count > 0)
        {
            SetParameters(job);
            errors.AddRange(await definition.ValidateAsync(clean, services, ct));
        }

        return (rows, errors.OrderBy(e => e.RowNumber).ToList());
    }

    private static string? Read(IXLCell cell, ImportColumnType type)
    {
        if (cell.IsEmpty())
        {
            return null;
        }

        return type switch
        {
            ImportColumnType.Date when cell.DataType == XLDataType.DateTime => DateOnly.FromDateTime(cell.GetDateTime()).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
            ImportColumnType.Number when cell.DataType == XLDataType.Number => cell.GetDouble().ToString(CultureInfo.InvariantCulture),
            ImportColumnType.Boolean when cell.DataType == XLDataType.Boolean => cell.GetBoolean() ? "true" : "false",
            ImportColumnType.Number or ImportColumnType.Date => ArabicText.Normalize(cell.GetFormattedString()),
            _ => cell.GetFormattedString().Trim(),
        };
    }

    private static IEnumerable<ImportRowError> TypeCheck(ImportRow row, IReadOnlyList<ImportColumn> columns)
    {
        foreach (var column in columns)
        {
            var text = row.Text(column.Key);
            if (text is null)
            {
                if (column.Required)
                {
                    yield return new ImportRowError(row.RowNumber, column.Key, "REQUIRED");
                }

                continue;
            }

            var ok = column.Type switch
            {
                ImportColumnType.Number => row.Number(column.Key) is not null,
                ImportColumnType.Date => row.Date(column.Key) is not null,
                ImportColumnType.Boolean => row.Boolean(column.Key) is not null,
                _ => text.Length <= column.MaxLength,
            };
            if (!ok)
            {
                yield return new ImportRowError(row.RowNumber, column.Key, column.Type == ImportColumnType.Text ? "TOO_LONG" : "INVALID_VALUE");
            }
        }
    }

    private static Dictionary<string, string> SuggestMapping(IImportDefinition definition, IReadOnlyList<string> headers)
    {
        static string Key(string s) => new(ArabicText.Normalize(s).Where(char.IsLetterOrDigit).ToArray());
        var byKey = headers.GroupBy(Key).ToDictionary(g => g.Key, g => g.First());
        var mapping = new Dictionary<string, string>();
        foreach (var column in definition.Columns)
        {
            var names = new[] { column.Key, column.LabelAr, column.LabelEn }.Concat(column.Aliases ?? []);
            if (names.Select(Key).FirstOrDefault(byKey.ContainsKey) is { } match)
            {
                mapping[column.Key] = byKey[match];
            }
        }

        return mapping;
    }

    private async Task<IImportDefinition> DefinitionAsync(string key, CancellationToken ct)
    {
        var definition = definitions.FirstOrDefault(d => d.Key == key) ?? throw ApiException.NotFound("IMPORT_NOT_FOUND");
        if (!await features.IsEnabledAsync(definition.ModuleKey, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await permissions.DemandAsync(definition.Permission, ct);
        return definition;
    }

    private async Task<ImportJob> JobAsync(Guid id, CancellationToken ct) =>
        await db.ImportJobs.FirstOrDefaultAsync(j => j.Id == id && j.CreatedBy == user.UserId, ct) ?? throw ApiException.NotFound();

    private static ImportJobDto ToDto(ImportJob j) => new(j.Id, j.DefinitionKey, j.FileName, j.Status, j.Headers, j.Mapping, j.TotalRows, j.ErrorRows,
        j.ImportedRows, j.CreatedAt, j.CompletedAt, j.Parameters);
}
