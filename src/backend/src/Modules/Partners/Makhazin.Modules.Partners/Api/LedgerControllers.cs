using FluentValidation;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Application;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Partners.Api;

/// <param name="Settlements">Every settlement that touched the item.</param>
/// <param name="RelatedItems">The other items of those settlements, in the user's branches (the invoices a receipt paid).</param>
/// <param name="Holds">The payment holds of the item's document, the active ones first.</param>
public sealed record LedgerEntryDetailDto(PartnerItemInfo Item, IReadOnlyList<SettlementInfo> Settlements, IReadOnlyList<PartnerItemInfo> RelatedItems,
    IReadOnlyList<PaymentHoldDto> Holds);

/// <param name="IsManual">Placed by a user on the open item; a document's own hold (three-way match) is released on the document.</param>
public sealed record PaymentHoldDto(Guid Id, string SourceType, Guid SourceId, string? SourceNumber, bool IsManual, string Reason, DateTimeOffset PlacedAt, Guid? PlacedBy,
    string? PlacedByName, DateTimeOffset? ReleasedAt, Guid? ReleasedBy, string? ReleasedByName, string? ReleaseReason);

/// <summary>Why an item is held, or why its hold is released.</summary>
public sealed record PaymentHoldRequest(string Reason);

public sealed class PaymentHoldRequestValidator : AbstractValidator<PaymentHoldRequest>
{
    public PaymentHoldRequestValidator()
    {
        RuleFor(x => x.Reason).NotEmpty().WithErrorCode("REQUIRED").MaximumLength(500);
    }
}

/// <summary>A partner's subledger: open items, balance and credit exposure, in the user's branches.</summary>
[ApiController]
[Route("api/partners")]
public sealed class PartnerLedgerController(PartnersDbContext db, LedgerQueries queries, PartnerAccess access, PartnerReports reports, IPartnerLedger ledger,
    PaymentHoldService holds, ITenantUserDirectory users) : ControllerBase
{
    /// <summary>The items open at <c>asOf</c> (default: now), oldest due first, with their remaining amounts at that date.</summary>
    [HttpGet("{id:guid}/open-items")]
    [HasPermission(PartnersModule.Ledger, PermissionAction.View)]
    public async Task<IReadOnlyList<PartnerItemInfo>> OpenItems(Guid id, [FromQuery] Guid companyId, [FromQuery] PartnerRole role, [FromQuery] DateOnly? asOf,
        CancellationToken ct)
    {
        await reports.CompanyAsync(companyId, ct);
        await access.EnsureVisibleAsync(id, ct);
        var entries = await access.EntriesAsync(db.LedgerEntries.Where(e => e.CompanyId == companyId && e.PartnerId == id && e.Role == role), ct);
        return await queries.MarkHeldAsync((await queries.OpenAtAsync(companyId, entries, asOf, ct))
            .OrderBy(o => o.Entry.DueDate).ThenBy(o => o.Entry.Date).ThenBy(o => o.Entry.EntryNumber)
            .Select(o => o.Entry.ToInfo() with { Remaining = o.Remaining, RemainingBase = o.RemainingBase, IsOpen = o.Remaining != 0 })
            .ToList(), ct);
    }

    /// <summary>The balance at <c>asOf</c> (default: now) as the sum of the items, per currency and in base currency (debit-positive).</summary>
    [HttpGet("{id:guid}/balance")]
    [HasPermission(PartnersModule.Ledger, PermissionAction.View)]
    public async Task<PartnerBalance> Balance(Guid id, [FromQuery] Guid companyId, [FromQuery] PartnerRole role, [FromQuery] DateOnly? asOf, CancellationToken ct)
    {
        var company = await reports.CompanyAsync(companyId, ct);
        await access.EnsureVisibleAsync(id, ct);
        var entries = await access.EntriesAsync(db.LedgerEntries.Where(e => e.CompanyId == companyId && e.PartnerId == id && e.Role == role), ct);
        var byCurrency = (await queries.OpenAtAsync(companyId, entries, asOf, ct)).GroupBy(o => o.Entry.CurrencyCode)
            .Select(g => new CurrencyBalance(g.Key, g.Sum(o => o.Remaining), g.Sum(o => o.RemainingBase))).OrderBy(c => c.CurrencyCode, StringComparer.Ordinal).ToList();
        return new PartnerBalance(companyId, id, role, asOf, company.BaseCurrency, byCurrency.Sum(c => c.BalanceBase), byCurrency);
    }

    /// <summary>A customer's open balance with the overdue amount and days (the credit-limit check of P12).</summary>
    [HttpGet("{id:guid}/credit-exposure")]
    [HasPermission(PartnersModule.Ledger, PermissionAction.View)]
    public async Task<CreditExposure> CreditExposure(Guid id, [FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, CancellationToken ct)
    {
        await reports.CompanyAsync(companyId, ct);
        await access.EnsureVisibleAsync(id, ct);
        return await ledger.CreditExposureAsync(companyId, id, asOf ?? await reports.TodayAsync(companyId, ct), ct);
    }

    /// <summary>One item with every settlement that touched it, the other items of those settlements, and its document's payment holds.</summary>
    [HttpGet("ledger-entries/{entryId:guid}")]
    [HasPermission(PartnersModule.Ledger, PermissionAction.View)]
    public async Task<LedgerEntryDetailDto> Entry(Guid entryId, CancellationToken ct)
    {
        var entry = await FindAsync(entryId, ct);
        var settlementIds = db.SettlementLines.Where(l => l.EntryId == entryId).Select(l => l.SettlementId);
        var settlements = await db.Settlements.AsNoTracking().Include(s => s.Lines).Where(s => settlementIds.Contains(s.Id)).OrderBy(s => s.Number).ToListAsync(ct);
        var otherIds = settlements.SelectMany(s => s.Lines).Select(l => l.EntryId).Where(id => id != entryId).Distinct().ToList();
        var others = otherIds.Count == 0
            ? []
            : await (await access.EntriesAsync(db.LedgerEntries.AsNoTracking().Where(e => otherIds.Contains(e.Id)), ct)).OrderBy(e => e.EntryNumber).ToListAsync(ct);
        var marked = await queries.MarkHeldAsync([entry.ToInfo()], ct);
        return new LedgerEntryDetailDto(marked[0], settlements.Select(s => s.ToInfo()).ToList(), others.Select(e => e.ToInfo()).ToList(), await HoldsAsync(entry, ct));
    }

    /// <summary>Holds an open item from payment: its document cannot be paid, matched or applied until the hold is released.</summary>
    [HttpPost("ledger-entries/{entryId:guid}/hold")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.Create)]
    public async Task<IReadOnlyList<PaymentHoldDto>> Hold(Guid entryId, PaymentHoldRequest request, CancellationToken ct)
    {
        var entry = await FindAsync(entryId, ct);
        await holds.PlaceManualAsync(entry, request.Reason, ct);
        return await HoldsAsync(entry, ct);
    }

    /// <summary>
    /// Releases the hold a user placed on the item. 409 <c>BP_HOLD_OF_DOCUMENT</c> for a hold of the document itself (three-way match), which
    /// is released on the document.
    /// </summary>
    [HttpPost("ledger-entries/{entryId:guid}/release-hold")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.Cancel)]
    public async Task<IReadOnlyList<PaymentHoldDto>> ReleaseHold(Guid entryId, PaymentHoldRequest request, CancellationToken ct)
    {
        var entry = await FindAsync(entryId, ct);
        await holds.ReleaseManualAsync(entry, request.Reason, ct);
        return await HoldsAsync(entry, ct);
    }

    private async Task<PartnerLedgerEntry> FindAsync(Guid entryId, CancellationToken ct) =>
        await (await access.EntriesAsync(db.LedgerEntries.AsNoTracking(), ct)).FirstOrDefaultAsync(e => e.Id == entryId, ct)
        ?? throw ApiException.NotFound(PartnersErrorCodes.EntryNotFound);

    private async Task<IReadOnlyList<PaymentHoldDto>> HoldsAsync(PartnerLedgerEntry entry, CancellationToken ct)
    {
        var list = await holds.ForSourceAsync(entry.SourceType, entry.SourceId, ct);
        var names = list.Count == 0
            ? new Dictionary<Guid, string>()
            : await users.DisplayNamesAsync(list.SelectMany(h => new[] { h.PlacedBy, h.ReleasedBy }).Where(id => id is not null).Select(id => id!.Value).Distinct(), ct);
        string? Name(Guid? id) => id is { } known ? names.GetValueOrDefault(known) : null;
        return list.Select(h => new PaymentHoldDto(h.Id, h.SourceType, h.SourceId, h.SourceNumber, h.IsManual, h.Reason, h.PlacedAt, h.PlacedBy, Name(h.PlacedBy), h.ReleasedAt,
            h.ReleasedBy, Name(h.ReleasedBy), h.ReleaseReason)).ToList();
    }
}

public sealed record ManualSettlementRequest(DateOnly Date, IReadOnlyList<SettlementAllocation> Allocations, Guid? BranchId = null, string? Notes = null);

public sealed class ManualSettlementRequestValidator : AbstractValidator<ManualSettlementRequest>
{
    public ManualSettlementRequestValidator()
    {
        RuleFor(x => x.Allocations).NotNull().Must(a => a is { Count: >= 2 }).WithErrorCode(PartnersErrorCodes.InvalidAllocation);
        RuleForEach(x => x.Allocations).ChildRules(a =>
        {
            a.RuleFor(x => x.EntryId).NotEmpty();
            a.RuleFor(x => x.Amount).GreaterThan(0);
        });
        RuleFor(x => x.Notes).MaximumLength(500);
    }
}

public sealed record UnapplyRequest(DateOnly Date, string? Reason = null);

/// <summary>A settlement with the items it matched, in the user's branches, and its notes.</summary>
public sealed record SettlementDetailDto(SettlementInfo Settlement, IReadOnlyList<PartnerItemInfo> Items, string? Notes, string? UnapplyReason);

public sealed record AutoApplyRequest(Guid EntryId, DateOnly Date);

/// <summary>Matching payments, credit notes and advances with invoices (SPEC §8.3), and undoing a match.</summary>
[ApiController]
[Route("api/partners/settlements")]
public sealed class SettlementsController(PartnersDbContext db, IPartnerLedger ledger, PartnerAccess access) : ControllerBase
{
    /// <summary>Matches items in full or in part, one-to-many or many-to-many; the debit and credit sides must be equal.</summary>
    [HttpPost]
    [HasPermission(PartnersModule.Settlements, PermissionAction.Create)]
    public async Task<SettlementInfo> Create(ManualSettlementRequest request, CancellationToken ct)
    {
        await EnsureItemsInScopeAsync(request.Allocations.Select(a => a.EntryId).ToList(), ct);
        return await ledger.SettleAsync(new SettlementRequest { Date = request.Date, Allocations = request.Allocations, BranchId = request.BranchId, Notes = request.Notes }, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.View)]
    public async Task<SettlementInfo> Get(Guid id, CancellationToken ct) =>
        (await (await access.SettlementsAsync(db.Settlements.AsNoTracking().Include(s => s.Lines), ct)).FirstOrDefaultAsync(s => s.Id == id, ct)
         ?? throw ApiException.NotFound(PartnersErrorCodes.SettlementNotFound)).ToInfo();

    /// <summary>One settlement with the items it matched (the document of each side), its notes and why it was unapplied.</summary>
    [HttpGet("{id:guid}/detail")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.View)]
    public async Task<SettlementDetailDto> Detail(Guid id, CancellationToken ct)
    {
        var settlement = await (await access.SettlementsAsync(db.Settlements.AsNoTracking().Include(s => s.Lines), ct)).FirstOrDefaultAsync(s => s.Id == id, ct)
                         ?? throw ApiException.NotFound(PartnersErrorCodes.SettlementNotFound);
        var ids = settlement.Lines.Select(l => l.EntryId).ToList();
        var items = await (await access.EntriesAsync(db.LedgerEntries.AsNoTracking().Where(e => ids.Contains(e.Id)), ct)).OrderBy(e => e.EntryNumber).ToListAsync(ct);
        return new SettlementDetailDto(settlement.ToInfo(), items.Select(e => e.ToInfo()).ToList(), settlement.Notes, settlement.UnapplyReason);
    }

    /// <summary>Undoes a match: the items reopen and its journal entry (realized FX, reclassification) is reversed on <c>date</c>.</summary>
    [HttpPost("{id:guid}/unapply")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.Cancel)]
    public async Task<SettlementInfo> Unapply(Guid id, UnapplyRequest request, CancellationToken ct)
    {
        var settlement = await (await access.SettlementsAsync(db.Settlements.AsNoTracking().Include(s => s.Lines), ct)).FirstOrDefaultAsync(s => s.Id == id, ct)
                         ?? throw ApiException.NotFound(PartnersErrorCodes.SettlementNotFound);
        await EnsureItemsInScopeAsync(settlement.Lines.Select(l => l.EntryId).ToList(), ct);
        return await ledger.UnapplyAsync(id, request.Date, request.Reason, ct);
    }

    /// <summary>Suggested matches, oldest due first (all open items of the partner and currency, or one item against the others).</summary>
    [HttpPost("suggest")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.View)]
    public async Task<SettlementSuggestion> Suggest(SettlementSuggestionRequest request, CancellationToken ct)
    {
        await access.EnsureVisibleAsync(request.PartnerId, ct);
        var suggestion = await ledger.SuggestAsync(request, ct);
        var scope = await access.ScopeAsync(ct);
        if (scope.AllBranches)
        {
            return suggestion;
        }

        // Only items of the user's branches.
        var ids = suggestion.Allocations.Select(a => a.EntryId).ToList();
        var allowed = (await db.LedgerEntries.AsNoTracking().Where(e => ids.Contains(e.Id)).Select(e => new { e.Id, e.BranchId }).ToListAsync(ct))
            .Where(e => scope.Allows(e.BranchId)).Select(e => e.Id).ToHashSet();
        var matches = suggestion.Matches.Where(m => allowed.Contains(m.DebitEntryId) && allowed.Contains(m.CreditEntryId)).ToList();
        return new SettlementSuggestion(matches, AutoMatch.Allocations(matches), matches.Sum(m => m.Amount));
    }

    /// <summary>Applies one item to its partner's opposite open items, oldest due first. 204 when there is nothing to match.</summary>
    [HttpPost("auto-apply")]
    [HasPermission(PartnersModule.Settlements, PermissionAction.Create)]
    public async Task<IActionResult> AutoApply(AutoApplyRequest request, CancellationToken ct)
    {
        await EnsureItemsInScopeAsync([request.EntryId], ct);
        var settlement = await ledger.ApplyOldestFirstAsync(request.EntryId, request.Date, ct: ct);
        return settlement is null ? NoContent() : Ok(settlement);
    }

    private async Task EnsureItemsInScopeAsync(IReadOnlyList<Guid> entryIds, CancellationToken ct)
    {
        var entries = await db.LedgerEntries.AsNoTracking().Where(e => entryIds.Contains(e.Id)).Select(e => new { e.PartnerId, e.BranchId }).ToListAsync(ct);
        if (entries.Count == 0)
        {
            throw ApiException.NotFound(PartnersErrorCodes.EntryNotFound);
        }

        foreach (var partner in entries.Select(e => e.PartnerId).Distinct())
        {
            await access.EnsureVisibleAsync(partner, ct);
        }

        await access.EnsureBranchesAsync(entries.Select(e => e.BranchId).Distinct(), ct);
    }
}

/// <summary>Aging (SPEC §8.3: 30 / 60 / 90 / over 90 days) and its reconciliation with the control accounts, as JSON, Excel or PDF.</summary>
[ApiController]
[Route("api/partners/reports")]
public sealed class PartnerReportsController(PartnerReports reports, ITableExporter exporter) : ControllerBase
{
    [HttpGet("aging")]
    [HasPermission(PartnersModule.Reports, PermissionAction.View)]
    public Task<AgingReport> Aging([FromQuery] AgingQuery query, CancellationToken ct) => reports.AgingAsync(query, ct);

    [HttpGet("aging/export")]
    [HasPermission(PartnersModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> AgingExport([FromQuery] AgingQuery query, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(PartnerReportTables.Aging(await reports.AgingAsync(query, ct), arabic), Format(format), arabic ? "ar" : "en", ct));
    }

    /// <summary>The subledger against the receivable, payable and advances accounts at <c>asOf</c>, with every difference. Needs all branches.</summary>
    [HttpGet("reconciliation")]
    [HasPermission(PartnersModule.Reports, PermissionAction.View)]
    public Task<ReconciliationReport> Reconciliation([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, CancellationToken ct) =>
        reports.ReconciliationAsync(companyId, asOf, ct);

    [HttpGet("reconciliation/export")]
    [HasPermission(PartnersModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ReconciliationExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] string format, [FromQuery] string? lang,
        CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(PartnerReportTables.Reconciliation(await reports.ReconciliationAsync(companyId, asOf, ct), arabic), Format(format),
            arabic ? "ar" : "en", ct));
    }

    private FileContentResult File(ExportedFile file) => base.File(file.Content, file.ContentType, file.FileName);

    internal static string Format(string format) => format is "xlsx" or "pdf" ? format : throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
}

/// <summary>Emails a statement. Recipients default to the partner's email.</summary>
public sealed record EmailStatementRequest(Guid CompanyId, PartnerRole Role, DateOnly? From = null, DateOnly? To = null, string? Currency = null,
    IReadOnlyList<string>? Recipients = null, IReadOnlyList<string>? Cc = null, string? Subject = null, string? Message = null, Guid? TemplateId = null);

public sealed class EmailStatementRequestValidator : AbstractValidator<EmailStatementRequest>
{
    public EmailStatementRequestValidator()
    {
        RuleFor(x => x.CompanyId).NotEmpty();
        RuleForEach(x => x.Recipients).EmailAddress();
        RuleForEach(x => x.Cc).EmailAddress();
        RuleFor(x => x.Subject).MaximumLength(200);
        RuleFor(x => x.Message).MaximumLength(4000);
    }
}

/// <summary>The partner statement (SPEC §8.3: in any currency): JSON, Excel/PDF export, printed with the P4 templates, and sent by email.</summary>
[ApiController]
[Route("api/partners/{id:guid}/statement")]
public sealed class StatementController(PartnerReports reports, ITableExporter exporter, IPrintRenderer printer) : ControllerBase
{
    [HttpGet]
    [HasPermission(PartnersModule.Reports, PermissionAction.View)]
    public Task<StatementDto> Get(Guid id, [FromQuery] StatementQuery query, CancellationToken ct) => reports.StatementAsync(id, query, ct);

    [HttpGet("export")]
    [HasPermission(PartnersModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> Export(Guid id, [FromQuery] StatementQuery query, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        var file = await exporter.ExportAsync(PartnerReportTables.Statement(await reports.StatementAsync(id, query, ct), arabic),
            PartnerReportsController.Format(format), arabic ? "ar" : "en", ct);
        return File(file.Content, file.ContentType, file.FileName);
    }

    /// <summary>The statement as a PDF with the tenant's <c>bp.statement</c> print template (or <c>templateId</c>).</summary>
    [HttpGet("pdf")]
    [HasPermission(PartnersModule.Reports, PermissionAction.Print)]
    public async Task<IActionResult> Pdf(Guid id, [FromQuery] StatementQuery query, [FromQuery] Guid? templateId, CancellationToken ct)
    {
        var file = await printer.RenderAsync(PartnersModule.StatementPrintable, PartnerReportTables.StatementPrint(await reports.StatementAsync(id, query, ct)), templateId, ct);
        return File(file.Content, file.ContentType, $"statement-{file.FileName}");
    }

    /// <summary>Emails the statement as a PDF attachment and notes it on the partner's timeline.</summary>
    [HttpPost("email")]
    [HasPermission(PartnersModule.Reports, PermissionAction.Print)]
    public async Task<IActionResult> Email(Guid id, EmailStatementRequest request, [FromServices] IEmailSender email, [FromServices] IActivityLog activity,
        [FromServices] ITenantContext tenant, CancellationToken ct)
    {
        var statement = await reports.StatementAsync(id, new StatementQuery(request.CompanyId, request.Role, request.From, request.To, request.Currency), ct);
        IReadOnlyList<string> recipients = request.Recipients is { Count: > 0 } given ? given
            : statement.Email is { } partnerEmail ? [partnerEmail] : [];
        if (recipients.Count == 0)
        {
            throw ApiException.Validation("recipients", PartnersErrorCodes.NoEmail);
        }

        var file = await printer.RenderAsync(PartnersModule.StatementPrintable, PartnerReportTables.StatementPrint(statement), request.TemplateId, ct);
        var subject = string.IsNullOrWhiteSpace(request.Subject)
            ? $"كشف حساب {statement.PartnerNameAr} | Statement of account | {tenant.Tenant.Name}"
            : request.Subject;
        var body = System.Net.WebUtility.HtmlEncode(request.Message ?? "").Replace("\n", "<br>");
        await email.SendAsync(new EmailMessage(recipients, subject, $"<div dir=\"auto\" style=\"font-family:Segoe UI,Tahoma,sans-serif\">{body}</div>",
            Cc: request.Cc, Attachments: [new EmailAttachment($"statement-{statement.PartnerCode}-{statement.To:yyyyMMdd}.pdf", "application/pdf", file.Content)]), ct);
        await activity.AddAsync(Partner.EntityType, id, "statementEmailed", new { to = recipients, cc = request.Cc, subject, from = statement.From, until = statement.To,
            currency = statement.Currency }, ct);
        return NoContent();
    }
}
