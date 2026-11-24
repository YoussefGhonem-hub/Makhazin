using System.Globalization;
using System.Text.Json;
using Hangfire;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Makhazin.Modules.Pos.Infrastructure;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;

namespace Makhazin.Modules.Pos.Application;

// ------------------------------------------------------------------------------------------------
// Egyptian e-receipts issued offline (D11, ADR 0015 §14). The device builds the ETA receipt, hashes it into its UUID chained to its previous
// receipt, prints the UUID and the QR, and sends the JSON exactly as hashed with its sale or return. The server checks it, stores it unchanged
// and hands it to P44 (outbox event, IPosEReceipts); an offline sale is never refused for it: it posts, flagged, its e-receipt NeedsCorrection.
// ------------------------------------------------------------------------------------------------

/// <summary>A sale's or return's ETA receipt as the device built it: the JSON text exactly as hashed, its UUID and the QR string it printed.</summary>
public sealed record EReceiptItem(string Json, string Uuid, string? Qr = null);

/// <summary>The device's queue: receipts made and not synced yet, and the oldest one's <c>dateTimeIssued</c> (the deadline alerts are measured from it).</summary>
public sealed record PosQueueStatus(int Pending, DateTimeOffset? OldestIssuedAt);

/// <summary>A device's heartbeat: its queue and what it reports as the ETA's POS model / framework and OS version.</summary>
public sealed record DeviceHeartbeatRequest(int Pending, DateTimeOffset? OldestIssuedAt, string? PosModelFramework = null, string? PosOsVersion = null, string? AppVersion = null);

/// <param name="AlertLevel">0, 12, 20 or 24: the hours since the oldest unsynced receipt (24 = its deadline passed: use another connection now).</param>
/// <param name="SubmitBy">The oldest unsynced receipt's deadline.</param>
public sealed record DeviceHeartbeatResponse(DateTimeOffset ServerTime, bool Revoked, string EtaSerial, EtaPosState EtaState, int AlertLevel, DateTimeOffset? SubmitBy,
    SnapshotChainHead? ChainHead);

/// <summary>The device's last e-receipt the server has (by receipt number): a reinstalled till continues its chain from it.</summary>
public sealed record SnapshotChainHead(string Uuid, string ReceiptNumber, long Sequence, DateTimeOffset DateTimeIssued);

/// <summary>An accepted sale's or return's e-receipt, in the sync result.</summary>
public sealed record EReceiptResultData(Guid Id, string? Uuid, EReceiptState State, EReceiptChainStatus ChainStatus, DateTimeOffset SubmitBy, IReadOnlyList<string> Issues);

public sealed record EReceiptDto(Guid Id, Guid ReceiptId, PosReceiptKind Kind, string SalesDocumentType, Guid SalesDocumentId, Guid CompanyId, Guid BranchId, Guid TerminalId,
    Guid DeviceId, string PosSerial, string ReceiptNumber, long? ChainSequence, string? Uuid, string? PreviousUuid, string? ReferenceUuid, string? ReferenceOldUuid,
    DateTimeOffset DateTimeIssued, DateTimeOffset ReceivedAt, DateTimeOffset SubmitBy, DateTimeOffset CorrectBy, bool ArrivedLate, EReceiptState State,
    EReceiptChainStatus ChainStatus, IReadOnlyList<string> Issues, string? QrPayload, decimal? TotalAmount, int Attempts, string? SubmissionUuid, string? StatusMessage,
    Guid? CorrectionOfId, Guid? CorrectedById, string? RawJson);

/// <summary>
/// Checks and stores the e-receipt of a sale or return inside its sync item's transaction (ADR 0015 §14.4): the UUID recomputed from the JSON, the
/// mandatory fields (and the buyer above the threshold), the serial, number, RIN and branch, the return's reference, the totals and taxes against
/// what Sales posted, and the chain (its <c>previousUUID</c> against the device's receipt before it by number, again when a missing one arrives).
/// A problem refuses an online item and flags an offline one (NeedsCorrection); a receipt past its deadline is Late.
/// </summary>
public sealed class EReceiptProcessor(PosDbContext db, IEtaReceiptSettings settings, ISalesEInvoices einvoices, IRequestInfo request, TimeProvider time)
{
    /// <summary>The company's profile when the receipt (by its date) is an e-receipt, else null (another country, not enabled, before its date).</summary>
    public async Task<EtaReceiptProfile?> ApplicableAsync(ItemContext x, DateOnly date, CancellationToken ct)
    {
        if (!string.Equals(x.Company.Country, "EG", StringComparison.OrdinalIgnoreCase))
        {
            return null;
        }

        var profile = await settings.ProfileAsync(x.Terminal.CompanyId, x.Terminal.BranchId, ct);
        return profile.AppliesOn(date) ? profile : null;
    }

    /// <param name="sequence">The receipt's sequence in the device's number series (its place in the chain).</param>
    /// <param name="original">A return: its sale's receipt.</param>
    public async Task<EReceipt?> RecordAsync(ItemContext x, Receipt receipt, EReceiptItem? item, TaxDocumentResult? taxes, long sequence, Receipt? original,
        CancellationToken ct)
    {
        if (await ApplicableAsync(x, receipt.Date, ct) is not { } profile)
        {
            return null;
        }

        // One device's receipts are checked against its chain one at a time (two copies of a batch at once).
        await PosLocks.AcquireAsync(db, $"pos.chain:{x.Device.Id:N}", ct);
        var now = time.GetUtcNow();
        var row = new EReceipt
        {
            Id = receipt.Id, ReceiptId = receipt.Id, Kind = receipt.Kind,
            SalesDocumentType = receipt.Kind == PosReceiptKind.Sale ? SalesDocumentTypes.PosSale : SalesDocumentTypes.CreditNote,
            SalesDocumentId = receipt.Kind == PosReceiptKind.Sale ? receipt.Id : receipt.CreditNoteId ?? receipt.Id, CompanyId = receipt.CompanyId, BranchId = receipt.BranchId,
            TerminalId = receipt.TerminalId, DeviceId = x.Device.Id, PosSerial = x.Device.EtaSerial, ReceiptNumber = receipt.DeviceNumber ?? receipt.Number,
            ChainSequence = sequence, DateTimeIssued = x.Item.CreatedAt.ToUniversalTime(), ReceivedAt = now, ChainStatus = EReceiptChainStatus.Unverified,
        };
        var issues = new List<string>();
        if (item is null)
        {
            // No e-receipt: nothing was hashed, nothing can be submitted as it is (P44 issues one from the posting).
            x.Rule(PosFlags.EReceiptMissing, PosErrorCodes.EReceiptRequired);
            issues.Add("missing");
            row.ChainSequence = null;
            return await SaveAsync(x, row, EReceiptState.NeedsCorrection, issues, ct);
        }

        row.RawJson = string.IsNullOrWhiteSpace(item.Json) ? null : item.Json;
        row.Uuid = PosText.Trim(item.Uuid, 64);
        EtaReceipt? parsed = null;
        string? computed = null;
        var invalid = new List<string>();
        try
        {
            computed = EtaReceiptUuid.Compute(row.RawJson ?? "");
            parsed = EtaReceiptJson.Read(row.RawJson ?? "");
        }
        catch (ApiException e) when (e.Code.StartsWith("TAX_ETA_", StringComparison.Ordinal))
        {
            invalid.Add($"json:{e.Code}");
        }

        if (parsed is not null)
        {
            var h = parsed.Header;
            if (EtaReceiptJson.TryParseTime(h?.DateTimeIssued, out var issued))
            {
                row.DateTimeIssued = issued;
            }

            row.PreviousUuid = h?.PreviousUuid;
            row.ReferenceUuid = h?.ReferenceUuid;
            row.ReferenceOldUuid = h?.ReferenceOldUuid;
            row.TotalAmount = parsed.TotalAmount;
            invalid.AddRange(EtaReceiptValidator.Validate(parsed, profile.BuyerIdThreshold).Select(i => $"field:{i.Field}:{i.Code}"));
            if (parsed.Seller?.DeviceSerialNumber != x.Device.EtaSerial)
            {
                invalid.Add("serialMismatch");
            }

            if (h?.ReceiptNumber != row.ReceiptNumber)
            {
                invalid.Add("numberMismatch");
            }

            if (profile.Seller.Rin is { } rin && parsed.Seller?.Rin is { } givenRin && givenRin != rin)
            {
                invalid.Add("rinMismatch");
            }

            if (profile.Seller.BranchCode is { } branch && parsed.Seller?.BranchCode is { } givenBranch && givenBranch != branch)
            {
                invalid.Add("branchMismatch");
            }

            if (parsed.IsReturn != (receipt.Kind == PosReceiptKind.Return))
            {
                invalid.Add("typeMismatch");
            }

            if (original is not null && await FirstUuidAsync(original.Id, ct) is { } saleUuid && h?.ReferenceUuid != saleUuid)
            {
                // A return names the UUID printed on its sale.
                invalid.Add("referenceMismatch");
            }
        }

        if (row.Uuid is not null && await db.EReceipts.AnyAsync(e => e.DeviceId == row.DeviceId && e.Uuid == row.Uuid && e.Id != row.Id, ct))
        {
            invalid.Add("uuidDuplicate");
        }

        // The UUID sent is the hash of the JSON (its header.uuid blank) and the one the JSON itself carries.
        var uuidMatches = computed is not null && string.Equals(computed, row.Uuid, StringComparison.Ordinal)
                          && string.Equals(parsed?.Header?.Uuid, row.Uuid, StringComparison.Ordinal);
        var differences = parsed is null || taxes is null ? [] : EtaReceiptBuilder.Compare(parsed, taxes);
        row.ChainStatus = row.Uuid is null ? EReceiptChainStatus.Unverified : await VerifyLinkAsync(row.DeviceId, sequence, row.PreviousUuid ?? "", row.Id, ct);

        // Business rules (SyncConflicts): refused online (the till builds it again while the customer waits), flagged offline.
        if (invalid.Count > 0)
        {
            x.Rule(PosFlags.EReceiptInvalid, PosErrorCodes.EReceiptInvalid, new { issues = invalid });
            issues.AddRange(invalid);
        }

        if (!uuidMatches)
        {
            x.Rule(PosFlags.EReceiptUuidMismatch, PosErrorCodes.EReceiptUuidMismatch, new { given = row.Uuid, computed });
            issues.Add("uuidMismatch");
        }

        if (differences.Count > 0)
        {
            x.Rule(PosFlags.EReceiptTotalsMismatch, PosErrorCodes.EReceiptTotalsMismatch, new { differences });
            issues.AddRange(differences.Select(d => $"totals:{d.Field}"));
        }

        if (row.ChainStatus == EReceiptChainStatus.Broken)
        {
            x.Rule(PosFlags.EReceiptChainBroken, PosErrorCodes.EReceiptChainBroken, new { previousUuid = row.PreviousUuid, sequence });
            issues.Add("chainBroken");
        }

        var blocking = issues.Count > 0;
        if (EtaReceiptDeadlines.IsAhead(row.DateTimeIssued, now))
        {
            // The ETA refuses a time in the future: P44 waits until it has passed (the device's clock was ahead).
            issues.Add("clockAhead");
        }

        var qr = row.Uuid is null || parsed is null ? null : EtaReceiptQr.FromJson(profile.PortalUrl, item.Json);
        row.QrPayload = PosText.Trim(item.Qr, 500) ?? qr;
        if (item.Qr is not null && qr is not null && item.Qr.Trim() != qr)
        {
            issues.Add("qrMismatch");
        }

        row.ArrivedLate = EtaReceiptDeadlines.IsLate(row.DateTimeIssued, now);
        if (row.ArrivedLate)
        {
            x.Flags.Add(PosFlags.EReceiptLate);
        }

        var saved = await SaveAsync(x, row, blocking ? EReceiptState.NeedsCorrection : row.ArrivedLate ? EReceiptState.Late : EReceiptState.Pending, issues, ct);
        if (row.Uuid is not null && row.ChainSequence is { } at)
        {
            await RecheckNextAsync(row.DeviceId, at, ct);
        }

        return saved;
    }

    private async Task<EReceipt> SaveAsync(ItemContext x, EReceipt row, EReceiptState state, List<string> issues, CancellationToken ct)
    {
        row.State = state;
        row.SubmitBy = EtaReceiptDeadlines.SubmitBy(row.DateTimeIssued);
        row.Issues = issues.Count == 0 ? null : JsonSerializer.Serialize(issues.Distinct(StringComparer.Ordinal).Take(40).ToList());
        if (row.Issues is { Length: > 2000 })
        {
            row.Issues = JsonSerializer.Serialize(issues.Distinct(StringComparer.Ordinal).Take(10).ToList());
        }

        db.EReceipts.Add(row);
        db.Publish(Event(row), time.GetUtcNow(), request.CorrelationId);
        await db.SaveChangesAsync(ct);
        try
        {
            // The P12 document carries the e-receipt's UUID and QR (its print, ISalesEInvoices) and waits for P44.
            await einvoices.RecordStatusAsync(row.SalesDocumentType, row.SalesDocumentId,
                new EInvoiceStatusUpdate(EInvoiceStatus.Pending, row.Uuid, row.QrPayload, $"e-receipt {row.State}"), ct);
        }
        catch (ApiException e) when (e.Status == 404)
        {
            // A document without an e-invoice state (none is made for it): the e-receipt itself is what P44 reads.
        }

        return row;
    }

    /// <summary>
    /// Whether a receipt's <c>previousUUID</c> names its device's receipt before it (ADR 0015 §14.4). The chain follows the device's receipt numbers
    /// (sales and returns share them), not the order receipts arrive in: a receipt naming one the server has not received yet is Unverified until it
    /// comes; one naming a receipt that is not the nearest before it, a later one, or "" while earlier ones exist, is Broken.
    /// </summary>
    public async Task<EReceiptChainStatus> VerifyLinkAsync(Guid deviceId, long sequence, string previous, Guid selfId, CancellationToken ct)
    {
        var chain = db.EReceipts.AsNoTracking().Where(e => e.DeviceId == deviceId && e.CorrectionOfId == null && e.ChainSequence != null && e.Uuid != null && e.Id != selfId);
        var lower = await chain.Where(e => e.ChainSequence < sequence).OrderByDescending(e => e.ChainSequence)
            .Select(e => new { Sequence = e.ChainSequence!.Value, e.Uuid }).FirstOrDefaultAsync(ct);
        if (previous.Length == 0)
        {
            return lower is null ? EReceiptChainStatus.Verified : EReceiptChainStatus.Broken;
        }

        if (lower is not null && lower.Uuid == previous)
        {
            return EReceiptChainStatus.Verified;
        }

        if (await chain.AnyAsync(e => e.Uuid == previous, ct) || lower?.Sequence == sequence - 1)
        {
            return EReceiptChainStatus.Broken;
        }

        return EReceiptChainStatus.Unverified;
    }

    /// <summary>A receipt took its place in the chain: the device's next one is checked again (Unverified may become Verified, or Broken).</summary>
    private async Task RecheckNextAsync(Guid deviceId, long sequence, CancellationToken ct)
    {
        var next = await db.EReceipts.Where(e => e.DeviceId == deviceId && e.CorrectionOfId == null && e.ChainSequence > sequence && e.Uuid != null)
            .OrderBy(e => e.ChainSequence).FirstOrDefaultAsync(ct);
        if (next is null)
        {
            return;
        }

        var status = await VerifyLinkAsync(deviceId, next.ChainSequence!.Value, next.PreviousUuid ?? "", next.Id, ct);
        if (status == next.ChainStatus)
        {
            return;
        }

        next.ChainStatus = status;
        if (status == EReceiptChainStatus.Broken)
        {
            next.Issues = JsonSerializer.Serialize(next.IssueCodes.Append("chainBroken").Distinct(StringComparer.Ordinal).ToList());
            if (next.State is EReceiptState.Pending or EReceiptState.Late)
            {
                next.State = EReceiptState.NeedsCorrection;
            }

            if (await db.Receipts.FirstOrDefaultAsync(r => r.Id == next.ReceiptId, ct) is { } receipt)
            {
                receipt.Flags = PosText.Flags(receipt.FlagList.Append(PosFlags.EReceiptChainBroken));
            }
        }

        await db.SaveChangesAsync(ct);
    }

    /// <summary>The UUID first printed for a receipt (its own e-receipt's, whatever corrected it later).</summary>
    private Task<string?> FirstUuidAsync(Guid receiptId, CancellationToken ct) =>
        db.EReceipts.AsNoTracking().Where(e => e.ReceiptId == receiptId && e.CorrectionOfId == null).Select(e => e.Uuid).FirstOrDefaultAsync(ct);

    public static PosEReceiptIssued Event(EReceipt e) => new(e.Id, e.ReceiptId, e.Kind, e.SalesDocumentType, e.SalesDocumentId, e.CompanyId, e.BranchId, e.DeviceId, e.PosSerial,
        e.ReceiptNumber, e.Uuid, e.PreviousUuid, e.ReferenceUuid, e.ReferenceOldUuid, e.DateTimeIssued, e.ReceivedAt, e.SubmitBy, e.State.ToString(), e.IssueCodes, e.RawJson,
        e.CorrectionOfId);

    public static EReceiptResultData Result(EReceipt e) => new(e.Id, e.Uuid, e.State, e.ChainStatus, e.SubmitBy, e.IssueCodes);

    /// <summary>The device's last e-receipt by receipt number (the chain's head), for a till that lost its own (a reinstall).</summary>
    public static async Task<SnapshotChainHead?> ChainHeadAsync(PosDbContext db, Guid deviceId, CancellationToken ct) =>
        await db.EReceipts.AsNoTracking().Where(e => e.DeviceId == deviceId && e.CorrectionOfId == null && e.ChainSequence != null && e.Uuid != null)
            .OrderByDescending(e => e.ChainSequence).Select(e => new SnapshotChainHead(e.Uuid!, e.ReceiptNumber, e.ChainSequence!.Value, e.DateTimeIssued))
            .FirstOrDefaultAsync(ct);

    /// <summary>The device's queue report (a heartbeat or a sync), moved with one statement (never through a tracked device row).</summary>
    public static Task QueueAsync(PosDbContext db, Guid deviceId, PosQueueStatus queue, DateTimeOffset now, string? model, string? os, CancellationToken ct)
    {
        var pending = Math.Max(0, queue.Pending);
        DateTimeOffset? oldest = pending > 0 ? queue.OldestIssuedAt?.ToUniversalTime() : null;
        return db.Devices.Where(d => d.Id == deviceId).ExecuteUpdateAsync(s => s
            .SetProperty(d => d.HeartbeatAt, now)
            .SetProperty(d => d.PendingReceipts, pending)
            .SetProperty(d => d.OldestPendingIssuedAt, oldest)
            .SetProperty(d => d.EtaModel, d => model ?? d.EtaModel)
            .SetProperty(d => d.EtaOsVersion, d => os ?? d.EtaOsVersion), ct);
    }
}

/// <summary>The stored e-receipts: the screens (branch scope, a cashier's own) and P44's contract (<see cref="IPosEReceipts"/>, as the system).</summary>
public sealed class EReceiptService(PosDbContext db, PosAccess access, IRequestInfo request, TimeProvider time) : IPosEReceipts
{
    public async Task<IReadOnlyList<EReceiptDto>> ListAsync(Guid companyId, EReceiptState? state, Guid? deviceId, DateTimeOffset? from, DateTimeOffset? to, int take,
        CancellationToken ct)
    {
        var query = await VisibleAsync(ct);
        query = query.Where(e => e.CompanyId == companyId && (state == null || e.State == state) && (deviceId == null || e.DeviceId == deviceId)
                                 && (from == null || e.DateTimeIssued >= from) && (to == null || e.DateTimeIssued <= to));
        return (await query.OrderBy(e => e.DateTimeIssued).Take(Math.Clamp(take, 1, 1000)).ToListAsync(ct)).Select(e => ToDto(e, includeJson: false)).ToList();
    }

    /// <summary>What needs a correction: NeedsCorrection and ETA-Invalid e-receipts, the most urgent (their 96-hour deadline) first.</summary>
    public async Task<IReadOnlyList<EReceiptDto>> NeedingCorrectionAsync(Guid companyId, CancellationToken ct)
    {
        var query = await VisibleAsync(ct);
        return (await query.Where(e => e.CompanyId == companyId && (e.State == EReceiptState.NeedsCorrection || e.State == EReceiptState.Invalid))
                .OrderBy(e => e.DateTimeIssued).Take(1000).ToListAsync(ct))
            .Select(e => ToDto(e, includeJson: false)).ToList();
    }

    public async Task<EReceiptDto> GetAsync(Guid id, CancellationToken ct) =>
        ToDto(await (await VisibleAsync(ct)).FirstOrDefaultAsync(e => e.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.EReceiptNotFound), includeJson: true);

    /// <summary>The e-receipt a receipt printed (its own, not a correction), or null.</summary>
    public Task<EReceipt?> ForReceiptAsync(Guid receiptId, CancellationToken ct) =>
        db.EReceipts.AsNoTracking().Where(e => e.ReceiptId == receiptId && e.CorrectionOfId == null).FirstOrDefaultAsync(ct);

    /// <summary>The branches in scope, and a cashier's own receipts (the receipts' scope, ADR 0015 §10).</summary>
    private async Task<IQueryable<EReceipt>> VisibleAsync(CancellationToken ct)
    {
        var query = await access.BranchesAsync(db.EReceipts.AsNoTracking(), e => e.BranchId, ct);
        if (await access.SeesAllShiftsAsync(ct))
        {
            return query;
        }

        var me = access.UserId;
        var mine = db.Receipts.Where(r => r.CashierId == me).Select(r => r.Id);
        return query.Where(e => mine.Contains(e.ReceiptId));
    }

    public static EReceiptDto ToDto(EReceipt e, bool includeJson) => new(e.Id, e.ReceiptId, e.Kind, e.SalesDocumentType, e.SalesDocumentId, e.CompanyId, e.BranchId,
        e.TerminalId, e.DeviceId, e.PosSerial, e.ReceiptNumber, e.ChainSequence, e.Uuid, e.PreviousUuid, e.ReferenceUuid, e.ReferenceOldUuid, e.DateTimeIssued, e.ReceivedAt,
        e.SubmitBy, EtaReceiptDeadlines.CorrectBy(e.DateTimeIssued), e.ArrivedLate, e.State, e.ChainStatus, e.IssueCodes, e.QrPayload, e.TotalAmount, e.Attempts,
        e.SubmissionUuid, e.StatusMessage, e.CorrectionOfId, e.CorrectedById, includeJson ? e.RawJson : null);

    // --------------------------------------------------------------------------------------------
    // IPosEReceipts (P44)
    // --------------------------------------------------------------------------------------------

    public async Task<IReadOnlyList<PosEReceiptInfo>> ListAsync(PosEReceiptQuery q, CancellationToken ct = default)
    {
        var states = q.States?.ToList();
        var rows = await db.EReceipts.AsNoTracking()
            .Where(e => e.CompanyId == q.CompanyId && (states == null || states.Contains(e.State)) && (q.DeviceId == null || e.DeviceId == q.DeviceId)
                        && (q.IssuedFrom == null || e.DateTimeIssued >= q.IssuedFrom) && (q.IssuedTo == null || e.DateTimeIssued <= q.IssuedTo))
            .OrderBy(e => e.DateTimeIssued).ThenBy(e => e.ChainSequence).Take(Math.Clamp(q.Take, 1, 5000)).ToListAsync(ct);
        return await InfosAsync(rows, q.IncludeJson, ct);
    }

    public async Task<PosEReceiptInfo?> FindAsync(Guid id, CancellationToken ct = default) =>
        await db.EReceipts.AsNoTracking().FirstOrDefaultAsync(e => e.Id == id, ct) is { } row ? (await InfosAsync([row], true, ct))[0] : null;

    public async Task RecordSubmissionAsync(Guid id, PosEReceiptSubmission s, CancellationToken ct = default)
    {
        var row = await db.EReceipts.FirstOrDefaultAsync(e => e.Id == id, ct) ?? throw ApiException.NotFound(PosErrorCodes.EReceiptNotFound);
        row.State = s.State;
        row.Attempts++;
        row.LastAttemptAt = time.GetUtcNow();
        row.SubmissionUuid = PosText.Trim(s.SubmissionUuid, 60) ?? row.SubmissionUuid;
        row.LongId = PosText.Trim(s.LongId, 100) ?? row.LongId;
        row.StatusMessage = PosText.Trim(s.Message, 2000);
        await db.SaveChangesAsync(ct);
    }

    public async Task<PosEReceiptInfo> RecordCorrectionAsync(Guid originalId, string rawJson, CancellationToken ct = default)
    {
        var original = await db.EReceipts.FirstOrDefaultAsync(e => e.Id == originalId, ct) ?? throw ApiException.NotFound(PosErrorCodes.EReceiptNotFound);
        var first = original.CorrectionOfId is null ? original.Uuid : original.ReferenceOldUuid;
        string uuid;
        EtaReceipt parsed;
        try
        {
            uuid = EtaReceiptUuid.Compute(rawJson);
            parsed = EtaReceiptJson.Read(rawJson);
        }
        catch (ApiException e) when (e.Code.StartsWith("TAX_ETA_", StringComparison.Ordinal))
        {
            throw ApiException.BadRequest(PosErrorCodes.EReceiptInvalid, details: new { json = e.Code });
        }

        var h = parsed.Header;
        if (h?.Uuid != uuid || (h.PreviousUuid ?? "") != (original.PreviousUuid ?? "") || first is null || h.ReferenceOldUuid != first)
        {
            // A correction keeps its original's place in the chain and names the first UUID printed for the consumer.
            throw ApiException.BadRequest(PosErrorCodes.EReceiptInvalid, details: new { uuid = h?.Uuid == uuid, previousUuid = original.PreviousUuid, referenceOldUuid = first });
        }

        _ = EtaReceiptJson.TryParseTime(h.DateTimeIssued, out var issued);
        var now = time.GetUtcNow();
        var row = new EReceipt
        {
            ReceiptId = original.ReceiptId, Kind = original.Kind, SalesDocumentType = original.SalesDocumentType, SalesDocumentId = original.SalesDocumentId,
            CompanyId = original.CompanyId, BranchId = original.BranchId, TerminalId = original.TerminalId, DeviceId = original.DeviceId, PosSerial = original.PosSerial,
            ReceiptNumber = PosText.Trim(h.ReceiptNumber, 60) ?? original.ReceiptNumber, Uuid = uuid, PreviousUuid = h.PreviousUuid, ReferenceUuid = h.ReferenceUuid,
            ReferenceOldUuid = h.ReferenceOldUuid, DateTimeIssued = issued == default ? original.DateTimeIssued : issued, ReceivedAt = now, State = EReceiptState.Pending,
            ChainStatus = original.ChainStatus, TotalAmount = parsed.TotalAmount, RawJson = rawJson, CorrectionOfId = original.Id,
        };
        row.SubmitBy = EtaReceiptDeadlines.CorrectBy(row.DateTimeIssued);
        original.State = EReceiptState.Corrected;
        original.CorrectedById = row.Id;
        db.EReceipts.Add(row);
        db.Publish(EReceiptProcessor.Event(row), now, request.CorrelationId);
        await db.SaveChangesAsync(ct);
        return (await InfosAsync([row], true, ct))[0];
    }

    private async Task<IReadOnlyList<PosEReceiptInfo>> InfosAsync(IReadOnlyList<EReceipt> rows, bool json, CancellationToken ct)
    {
        var ids = rows.Select(r => r.DeviceId).Distinct().ToList();
        var states = await db.Devices.AsNoTracking().Where(d => ids.Contains(d.Id)).ToDictionaryAsync(d => d.Id, d => d.EtaState, ct);
        return rows.Select(e => new PosEReceiptInfo(e.Id, e.ReceiptId, e.Kind, e.SalesDocumentType, e.SalesDocumentId, e.CompanyId, e.BranchId, e.DeviceId, e.PosSerial,
            states.GetValueOrDefault(e.DeviceId), e.ReceiptNumber, e.ChainSequence, e.Uuid, e.PreviousUuid, e.ReferenceUuid, e.ReferenceOldUuid, e.DateTimeIssued, e.ReceivedAt,
            e.SubmitBy, EtaReceiptDeadlines.CorrectBy(e.DateTimeIssued), e.ArrivedLate, e.State, e.ChainStatus, e.IssueCodes, e.QrPayload, e.Attempts, e.SubmissionUuid,
            e.StatusMessage, e.CorrectionOfId, e.CorrectedById, json ? e.RawJson : null)).ToList();
    }
}

/// <summary>
/// The e-receipt alerts (ADR 0015 §14.6), to the branch's supervisors (holders of <c>sensitive.posAllShifts</c> there: the branch manager) and the
/// account owners: a device's oldest unsynced receipt reaching 12, 20 and 24 hours (the deadline) — by its last queue report, or by its silence
/// when it has a shift open; receipts that reached the server after their deadline (a portal Late Submission Request is needed); and receipts that
/// need a correction within a day of their 96-hour limit. Each once.
/// </summary>
public sealed class EReceiptAlerts(
    PosDbContext db,
    IEtaReceiptSettings settings,
    IFeatureChecker features,
    ITenantUserDirectory users,
    INotificationSender notifications)
{
    public const string Deadline = "pos.eReceiptDeadline";
    public const string Late = "pos.eReceiptLate";
    public const string CorrectionDue = "pos.eReceiptCorrectionDue";

    private static readonly TimeSpan CorrectionWarning = TimeSpan.FromHours(24);

    private readonly Dictionary<(Guid, Guid), bool> _applies = [];

    public async Task<int> RunAsync(DateTimeOffset now, CancellationToken ct)
    {
        if (!await features.IsEnabledAsync(PosModule.Key, ct))
        {
            return 0;
        }

        var sent = 0;
        var devices = await (from d in db.Devices.AsNoTracking()
                             join t in db.Terminals.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]) on d.TerminalId equals t.Id
                             where d.RevokedAt == null
                             select new { Device = d, t.CompanyId, t.BranchId, Terminal = t.Code }).ToListAsync(ct);
        var open = (await db.Shifts.AsNoTracking().Where(s => s.Status == PosShiftStatus.Open).Select(s => s.DeviceId).ToListAsync(ct)).ToHashSet();
        foreach (var x in devices)
        {
            if (!await AppliesAsync(x.CompanyId, x.BranchId, ct))
            {
                continue;
            }

            var d = x.Device;
            var silent = d.PendingReceipts == 0 && open.Contains(d.Id);
            DateTimeOffset? basis = d.PendingReceipts > 0 ? d.OldestPendingIssuedAt : silent ? d.LastSeenAt : null;
            if (basis is not { } since)
            {
                continue;
            }

            var level = EtaReceiptDeadlines.AlertLevel(since, now);
            var already = d.EReceiptAlertBasis == since ? d.EReceiptAlertLevel : 0;
            if (level <= already)
            {
                continue;
            }

            var to = await RecipientsAsync(x.BranchId, ct);
            if (to.Count > 0)
            {
                await notifications.SendAsync(new NotificationRequest(to, Deadline, new Dictionary<string, string>
                {
                    ["device"] = d.Code, ["terminal"] = x.Terminal, ["hours"] = level.ToString(CultureInfo.InvariantCulture),
                    ["pending"] = d.PendingReceipts.ToString(CultureInfo.InvariantCulture), ["oldest"] = since.ToString("yyyy-MM-dd HH:mm 'UTC'", CultureInfo.InvariantCulture),
                    ["deadline"] = EtaReceiptDeadlines.SubmitBy(since).ToString("yyyy-MM-dd HH:mm 'UTC'", CultureInfo.InvariantCulture), ["silent"] = silent ? "true" : "false",
                }, $"/pos/devices/{d.Id}", "pos.device", d.Id.ToString()), ct);
                sent++;
            }

            await db.Devices.Where(v => v.Id == d.Id).ExecuteUpdateAsync(s => s.SetProperty(v => v.EReceiptAlertLevel, level).SetProperty(v => v.EReceiptAlertBasis, since), ct);
        }

        // Receipts that arrived after their deadline: they need a portal Late Submission Request (≤ 30 days old) before P44 sends them.
        foreach (var group in (await db.EReceipts.AsNoTracking().Where(e => e.ArrivedLate && e.LateAlertSentAt == null && e.CorrectionOfId == null).ToListAsync(ct))
                 .GroupBy(e => (e.DeviceId, e.BranchId, e.CompanyId)))
        {
            if (!await AppliesAsync(group.Key.CompanyId, group.Key.BranchId, ct))
            {
                continue;
            }

            var to = await RecipientsAsync(group.Key.BranchId, ct);
            var oldest = group.Min(e => e.DateTimeIssued);
            if (to.Count > 0)
            {
                await notifications.SendAsync(new NotificationRequest(to, Late, new Dictionary<string, string>
                {
                    ["count"] = group.Count().ToString(CultureInfo.InvariantCulture), ["oldest"] = oldest.ToString("yyyy-MM-dd HH:mm 'UTC'", CultureInfo.InvariantCulture),
                    ["lateRequestUntil"] = (oldest + EtaReceiptDeadlines.LateRequestMaxAge).ToString("yyyy-MM-dd", CultureInfo.InvariantCulture),
                }, "/pos/e-receipts?state=Late", "pos.device", group.Key.DeviceId.ToString()), ct);
                sent++;
            }

            var ids = group.Select(e => e.Id).ToList();
            await db.EReceipts.Where(e => ids.Contains(e.Id)).ExecuteUpdateAsync(s => s.SetProperty(e => e.LateAlertSentAt, now), ct);
        }

        // Corrections within a day of their 96-hour limit.
        var warnFrom = now + CorrectionWarning - EtaReceiptDeadlines.CorrectionWindow;
        foreach (var group in (await db.EReceipts.AsNoTracking()
                     .Where(e => (e.State == EReceiptState.NeedsCorrection || e.State == EReceiptState.Invalid) && e.CorrectionAlertSentAt == null && e.DateTimeIssued <= warnFrom)
                     .ToListAsync(ct)).GroupBy(e => (e.BranchId, e.CompanyId)))
        {
            if (!await AppliesAsync(group.Key.CompanyId, group.Key.BranchId, ct))
            {
                continue;
            }

            var to = await RecipientsAsync(group.Key.BranchId, ct);
            if (to.Count > 0)
            {
                await notifications.SendAsync(new NotificationRequest(to, CorrectionDue, new Dictionary<string, string>
                {
                    ["count"] = group.Count().ToString(CultureInfo.InvariantCulture),
                    ["deadline"] = EtaReceiptDeadlines.CorrectBy(group.Min(e => e.DateTimeIssued)).ToString("yyyy-MM-dd HH:mm 'UTC'", CultureInfo.InvariantCulture),
                }, "/pos/e-receipts/needs-correction", "pos.branch", group.Key.BranchId.ToString()), ct);
                sent++;
            }

            var ids = group.Select(e => e.Id).ToList();
            await db.EReceipts.Where(e => ids.Contains(e.Id)).ExecuteUpdateAsync(s => s.SetProperty(e => e.CorrectionAlertSentAt, now), ct);
        }

        return sent;
    }

    private async Task<bool> AppliesAsync(Guid companyId, Guid branchId, CancellationToken ct)
    {
        if (!_applies.TryGetValue((companyId, branchId), out var applies))
        {
            applies = (await settings.ProfileAsync(companyId, branchId, ct)).Applies;
            _applies[(companyId, branchId)] = applies;
        }

        return applies;
    }

    /// <summary>The branch manager (who sees every shift of the branch) and the account owners.</summary>
    private async Task<List<Guid>> RecipientsAsync(Guid branchId, CancellationToken ct)
    {
        var to = new List<Guid>(await users.OwnerIdsAsync(ct));
        foreach (var id in await users.UsersWithPermissionAsync(PosPermissions.AllShifts, ct))
        {
            if (await users.CanAccessBranchAsync(id, branchId, ct))
            {
                to.Add(id);
            }
        }

        return to.Distinct().ToList();
    }
}

/// <summary>Every 15 minutes: the e-receipt deadline, late-arrival and correction alerts in every tenant.</summary>
public sealed class EReceiptAlertsJob(ITenantStore tenants, ITenantScopeFactory scopes, TimeProvider time, ILogger<EReceiptAlertsJob> logger)
{
    [DisableConcurrentExecution(timeoutInSeconds: 600)]
    public async Task RunAsync(CancellationToken ct)
    {
        foreach (var tenant in await tenants.ListActiveAsync(ct))
        {
            try
            {
                await RunForTenantAsync(tenant.Id, time.GetUtcNow(), ct);
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                logger.LogError(ex, "E-receipt alerts failed in tenant {TenantId}", tenant.Id);
            }
        }
    }

    /// <param name="now">The time the deadlines are measured at (the tests' clock).</param>
    public async Task<int> RunForTenantAsync(Guid tenantId, DateTimeOffset now, CancellationToken ct)
    {
        await using var scope = await scopes.CreateAsync(tenantId, null, ct);
        return await scope.ServiceProvider.GetRequiredService<EReceiptAlerts>().RunAsync(now, ct);
    }
}
