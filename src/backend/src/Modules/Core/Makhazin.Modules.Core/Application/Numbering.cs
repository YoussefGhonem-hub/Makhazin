using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Core.Domain;
using Makhazin.Modules.Core.Infrastructure;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.SharedKernel;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Core.Application;

/// <summary>
/// Official numbers are taken inside the posting transaction from a locked counter row, so a
/// rolled-back posting gives its number back: invoice numbers have no gaps (SPEC §4.4).
/// </summary>
public sealed class NumberingService(CoreDbContext db, DocumentRegistry registry, IOrganizationDirectory organization) : IDocumentNumbering
{
    public async Task<string> NextDraftReferenceAsync(string typeKey, CancellationToken ct)
    {
        var definition = registry.Get(typeKey);
        var next = await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [core].[DraftNumbers] AS [Value]").ToListAsync(ct);
        return $"{definition.DefaultPrefix}-D{next[0]:000000}";
    }

    /// <summary>Picks the series and takes its next number. Must run inside the scope's transaction.</summary>
    public async Task<string> AssignAsync(Document document, string? deviceCode, CancellationToken ct)
    {
        var series = await ChooseAsync(document.TypeKey, document.CompanyId, document.BranchId, deviceCode, ct)
                     ?? throw ApiException.Conflict(CoreErrorCodes.NoNumberSeries, details: new { type = document.TypeKey });
        var period = series.ResetYearly ? document.DocumentDate.Year.ToString() : "*";
        var value = await TakeAsync(series.Id, period, ct);
        return await FormatAsync(series, document, deviceCode, value, ct);
    }

    /// <summary>The number the next posting would get, without taking it.</summary>
    public async Task<string> PreviewAsync(NumberSeries series, DateOnly date, Guid companyId, Guid branchId, CancellationToken ct)
    {
        var period = series.ResetYearly ? date.Year.ToString() : "*";
        var next = await db.NumberSeriesCounters.Where(c => c.SeriesId == series.Id && c.Period == period).Select(c => (long?)c.NextValue).FirstOrDefaultAsync(ct) ?? 1;
        var probe = new PreviewDocument { DocumentDate = date, CompanyId = companyId, BranchId = branchId };
        return await FormatAsync(series, probe, series.DeviceCode, next, ct);
    }

    internal async Task<NumberSeries?> ChooseAsync(string typeKey, Guid companyId, Guid branchId, string? deviceCode, CancellationToken ct)
    {
        var candidates = await db.NumberSeries.AsNoTracking()
            .Where(s => s.DocumentTypeKey == typeKey && s.IsActive
                        && (s.CompanyId == null || s.CompanyId == companyId)
                        && (s.BranchId == null || s.BranchId == branchId)
                        && (s.DeviceCode == null || s.DeviceCode == deviceCode))
            .ToListAsync(ct);
        return candidates
            .OrderByDescending(s => s.DeviceCode is not null)
            .ThenByDescending(s => s.BranchId is not null)
            .ThenByDescending(s => s.CompanyId is not null)
            .ThenBy(s => s.CreatedAt)
            .FirstOrDefault();
    }

    private async Task<long> TakeAsync(Guid seriesId, string period, CancellationToken ct)
    {
        for (var attempt = 0; attempt < 3; attempt++)
        {
            var taken = await db.Database.SqlQuery<long>(
                    $"UPDATE [core].[NumberSeriesCounters] SET [NextValue] = [NextValue] + 1 OUTPUT deleted.[NextValue] AS [Value] WHERE [SeriesId] = {seriesId} AND [Period] = {period}")
                .ToListAsync(ct);
            if (taken.Count == 1)
            {
                return taken[0];
            }

            try
            {
                await db.Database.ExecuteSqlAsync(
                    $"INSERT INTO [core].[NumberSeriesCounters] ([SeriesId], [Period], [NextValue]) VALUES ({seriesId}, {period}, 2)", ct);
                return 1;
            }
            catch (SqlException ex) when (ex.Number is 2627 or 2601)
            {
                // Another posting created the counter first: take from it.
            }
        }

        throw new InvalidOperationException("Could not take a number.");
    }

    private async Task<string> FormatAsync(NumberSeries series, Document document, string? deviceCode, long value, CancellationToken ct)
    {
        var pattern = series.Pattern;
        var branch = pattern.Contains("{BRANCH}") ? (await organization.FindBranchAsync(document.BranchId, ct))?.Code ?? "" : "";
        var company = pattern.Contains("{COMPANY}") ? (await organization.FindCompanyAsync(document.CompanyId, ct))?.Code ?? "" : "";
        return pattern
            .Replace("{PREFIX}", series.Prefix)
            .Replace("{COMPANY}", company)
            .Replace("{BRANCH}", branch)
            .Replace("{DEVICE}", deviceCode ?? series.DeviceCode ?? "")
            .Replace("{YYYY}", document.DocumentDate.Year.ToString("0000"))
            .Replace("{YY}", (document.DocumentDate.Year % 100).ToString("00"))
            .Replace("{MM}", document.DocumentDate.Month.ToString("00"))
            .Replace("{SEQ}", value.ToString().PadLeft(series.Padding, '0'));
    }

    private sealed class PreviewDocument : Document;
}
