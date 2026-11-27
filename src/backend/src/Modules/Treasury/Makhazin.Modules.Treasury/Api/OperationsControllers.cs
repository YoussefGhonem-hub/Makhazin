using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Api;

// ------------------------------------------------------------------------------------------------
// Transfers
// ------------------------------------------------------------------------------------------------

public sealed class SaveTransferRequestValidator : AbstractValidator<SaveTransferRequest>
{
    public SaveTransferRequestValidator()
    {
        RuleFor(x => x.FromAccountId).NotEmpty();
        RuleFor(x => x.ToAccountId).NotEmpty();
        RuleFor(x => x.Amount).GreaterThan(0);
        RuleFor(x => x.ToAmount).GreaterThan(0).When(x => x.ToAmount is not null);
        RuleFor(x => x.ExchangeRate).GreaterThan(0).When(x => x.ExchangeRate is not null);
        RuleFor(x => x.ToRate).GreaterThan(0).When(x => x.ToRate is not null);
        RuleFor(x => x.Description).MaximumLength(500);
    }
}

public sealed record TransferDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid FromAccountId, Guid ToAccountId, string CurrencyCode, decimal ExchangeRate, decimal Amount, decimal AmountBase, string ToCurrencyCode, decimal ToAmount,
    decimal ToRate, decimal ToAmountBase, decimal FxDifference, bool UseInTransit, DateOnly? ReceivedOn, string? Description, string? Reference, string? Notes,
    Guid? ReversalOfId, IReadOnlyList<LedgerEntryInfo> LedgerEntries, string RowVersion, string? CancellationReason = null);

public sealed record ReceiveTransferRequest(DateOnly Date, string? Notes = null);

/// <summary>Transfers between cash boxes and banks (SPEC §8.4). The lifecycle runs on <c>/api/documents/tr.transfer/{id}/…</c>.</summary>
[ApiController]
[Route("api/treasury/transfers")]
public sealed class TransfersController(TreasuryDbContext db, TransferService transfers, TreasuryAccess access, IDocumentNumbering numbering, IGeneralLedger ledger,
    TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(TreasuryModule.Transfers, PermissionAction.Create)]
    public async Task<TransferDto> Create(SaveTransferRequest request, CancellationToken ct)
    {
        var transfer = await database.InTransactionAsync(async () =>
        {
            var t = new Transfer { TypeKey = TreasuryDocumentTypes.Transfer };
            await transfers.ApplyAsync(t, request, ct);
            t.DraftReference = await numbering.NextDraftReferenceAsync(t.TypeKey, ct);
            db.Transfers.Add(t);
            await db.SaveChangesAsync(ct);
            return t;
        }, ct: ct);
        return await Get(transfer.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(TreasuryModule.Transfers, PermissionAction.View)]
    public async Task<TransferDto> Get(Guid id, CancellationToken ct)
    {
        var t = await FindAsync(id, tracking: false, ct);
        var receipt = await db.TransferReceipts.AsNoTracking().FirstOrDefaultAsync(r => r.TransferId == id, ct);
        var entries = t.Status is DocumentStatus.Posted or DocumentStatus.Cancelled ? await ledger.EntriesForSourceAsync(t.TypeKey, t.Id, ct) : [];
        return new TransferDto(t.Id, t.Number, t.DraftReference, t.Status, t.DocumentDate, t.CompanyId, t.BranchId, t.FromAccountId, t.ToAccountId, t.CurrencyCode,
            t.ExchangeRate, t.Amount, t.AmountBase, t.ToCurrencyCode, t.ToAmount, t.ToRate, t.ToAmountBase, t.FxDifference, t.UseInTransit, receipt?.Date, t.Description,
            t.Reference, t.Notes, t.ReversalOfId, entries, Convert.ToBase64String(t.RowVersion), t.CancellationReason);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(TreasuryModule.Transfers, PermissionAction.Edit)]
    public async Task<TransferDto> Update(Guid id, SaveTransferRequest request, CancellationToken ct)
    {
        var transfer = await FindAsync(id, tracking: true, ct);
        transfer.EnsureEditable();
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(transfer).Property(t => t.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await transfers.ApplyAsync(transfer, request, ct);
        await db.SaveChangesAsync(ct);
        return await Get(id, ct);
    }

    /// <summary>The money of an in-transit transfer arrived: the second entry, from cash in transit into the target account.</summary>
    [HttpPost("{id:guid}/receive")]
    [HasPermission(TreasuryModule.Transfers, PermissionAction.Post)]
    public async Task<TransferDto> Receive(Guid id, ReceiveTransferRequest request, CancellationToken ct)
    {
        await transfers.ReceiveAsync(id, request.Date, request.Notes, ct);
        return await Get(id, ct);
    }

    private async Task<Transfer> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var query = tracking ? db.Transfers : db.Transfers.AsNoTracking();
        return await query.FirstOrDefaultAsync(t => t.Id == id && (visible.Contains(t.FromAccountId) || visible.Contains(t.ToAccountId)), ct)
               ?? throw ApiException.NotFound();
    }
}

// ------------------------------------------------------------------------------------------------
// Custody settlements
// ------------------------------------------------------------------------------------------------

public sealed class SaveCustodySettlementRequestValidator : AbstractValidator<SaveCustodySettlementRequest>
{
    public SaveCustodySettlementRequestValidator()
    {
        RuleFor(x => x.CustodianId).NotEmpty();
        RuleFor(x => x.Lines).NotNull();
        RuleFor(x => x.ReturnedAmount).GreaterThanOrEqualTo(0);
        RuleFor(x => x.ReimbursedAmount).GreaterThanOrEqualTo(0);
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.Amount).GreaterThan(0);
            l.RuleFor(x => x.Description).MaximumLength(300);
        });
    }
}

public sealed record CustodyLineDto(Guid Id, int LineNo, Guid? ExpenseCategoryId, Guid AccountId, decimal Amount, decimal TaxAmount, Guid? CostCenterId,
    string? Description, string? SupplierName, string? InvoiceNumber, Guid? TaxCodeId = null);

public sealed record CustodySettlementDto(Guid Id, string? Number, string DraftReference, DocumentStatus Status, DateOnly DocumentDate, Guid CompanyId, Guid BranchId,
    Guid CustodianId, Guid? TreasuryAccountId, string CurrencyCode, decimal ExchangeRate, decimal ExpensesTotal, decimal ReturnedAmount, decimal ReimbursedAmount,
    decimal CustodyAmount, decimal OpenBefore, string? Description, Guid? ReversalOfId, IReadOnlyList<CustodyLineDto> Lines, IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    string RowVersion, string? Reference = null, string? Notes = null, string? CancellationReason = null);

/// <summary>Custody settlements (SPEC §8.4): expenses spent from an employee's custody and the unused cash given back.</summary>
[ApiController]
[Route("api/treasury/custody-settlements")]
public sealed class CustodySettlementsController(TreasuryDbContext db, CustodySettlementService settlements, TreasuryAccess access, IDocumentNumbering numbering,
    IGeneralLedger ledger, TenantDatabase database) : ControllerBase
{
    [HttpPost]
    [HasPermission(TreasuryModule.Custody, PermissionAction.Create)]
    public async Task<CustodySettlementDto> Create(SaveCustodySettlementRequest request, CancellationToken ct)
    {
        var settlement = await database.InTransactionAsync(async () =>
        {
            var s = new CustodySettlement { TypeKey = TreasuryDocumentTypes.CustodySettlement };
            await settlements.ApplyAsync(s, request, ct);
            s.DraftReference = await numbering.NextDraftReferenceAsync(s.TypeKey, ct);
            db.CustodySettlements.Add(s);
            await db.SaveChangesAsync(ct);
            return s;
        }, ct: ct);
        return await Get(settlement.Id, ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.View)]
    public async Task<CustodySettlementDto> Get(Guid id, CancellationToken ct)
    {
        var s = await FindAsync(id, tracking: false, ct);
        var entries = s.Status is DocumentStatus.Posted or DocumentStatus.Cancelled ? await ledger.EntriesForSourceAsync(s.TypeKey, s.Id, ct) : [];
        return new CustodySettlementDto(s.Id, s.Number, s.DraftReference, s.Status, s.DocumentDate, s.CompanyId, s.BranchId, s.CustodianId, s.TreasuryAccountId,
            s.CurrencyCode, s.ExchangeRate, s.ExpensesTotal, s.ReturnedAmount, s.ReimbursedAmount, s.CustodyAmount, s.OpenBefore, s.Description, s.ReversalOfId,
            s.Lines.OrderBy(l => l.LineNo).Select(l => new CustodyLineDto(l.Id, l.LineNo, l.ExpenseCategoryId, l.AccountId, l.Amount, l.TaxAmount, l.CostCenterId,
                l.Description, l.SupplierName, l.InvoiceNumber, l.TaxCodeId)).ToList(),
            entries, Convert.ToBase64String(s.RowVersion), s.Reference, s.Notes, s.CancellationReason);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(TreasuryModule.Custody, PermissionAction.Edit)]
    public async Task<CustodySettlementDto> Update(Guid id, SaveCustodySettlementRequest request, CancellationToken ct)
    {
        var settlement = await FindAsync(id, tracking: true, ct);
        settlement.EnsureEditable();
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(settlement).Property(s => s.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await settlements.ApplyAsync(settlement, request, ct);
        await db.SaveChangesAsync(ct);
        return await Get(id, ct);
    }

    private async Task<CustodySettlement> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.CustodySettlements : db.CustodySettlements.AsNoTracking();
        var s = await query.Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == id, ct) ?? throw ApiException.NotFound();
        if (!(await access.ScopeAsync(ct)).Allows(s.BranchId))
        {
            throw ApiException.NotFound();
        }

        return s;
    }
}

// ------------------------------------------------------------------------------------------------
// Cheques
// ------------------------------------------------------------------------------------------------

public sealed record ChequeEventDto(string? FromStatus, string ToStatus, DateOnly Date, Guid? AccountId, Guid? JournalEntryId, string? Reason, DateTimeOffset CreatedAt);

public sealed record IncomingChequeDto(Guid Id, Guid CompanyId, Guid BranchId, string Number, string? BankName, string? Drawer, string? Endorsement, DateOnly DueDate,
    DateOnly ReceivedOn, decimal Amount, string CurrencyCode, decimal ExchangeRate, decimal AmountBase, Guid? PartnerId, string? PartnerRole, Guid HoldingAccountId,
    Guid? DepositAccountId, string SourceType, Guid SourceId, string? SourceNumber, IncomingChequeStatus Status, DateOnly? DepositedOn, DateOnly? CollectedOn,
    DateOnly? BouncedOn, string? BounceReason, DateOnly? CancelledOn, IReadOnlyList<ChequeEventDto> Events, IReadOnlyList<LedgerEntryInfo> LedgerEntries);

public sealed record OutgoingChequeDto(Guid Id, Guid CompanyId, Guid BranchId, Guid BankAccountId, Guid? ChequeBookId, string Number, string? Payee, DateOnly DueDate,
    DateOnly IssuedOn, decimal Amount, string CurrencyCode, decimal ExchangeRate, decimal AmountBase, Guid? PartnerId, string? PartnerRole, string SourceType,
    Guid SourceId, string? SourceNumber, OutgoingChequeStatus Status, DateOnly? ClearedOn, DateOnly? CancelledOn, string? CancelReason,
    IReadOnlyList<ChequeEventDto> Events, IReadOnlyList<LedgerEntryInfo> LedgerEntries);

public sealed record DepositChequesRequest(IReadOnlyList<Guid> ChequeIds, Guid BankAccountId, DateOnly Date);

public sealed record ChequeStepRequest(DateOnly Date, string? Reason = null);

/// <summary>
/// The cheque register and lifecycle (SPEC §8.4): incoming cheques In Safe → Deposited → Collected or Bounced, outgoing ones
/// Issued → Cleared or Cancelled; every step posts its entry (PHASES P7 accounting table).
/// </summary>
[ApiController]
[Route("api/treasury/cheques")]
public sealed class ChequesController(TreasuryDbContext db, ChequeService cheques, TreasuryAccess access, IGeneralLedger ledger, IPrintRenderer printer)
    : ControllerBase
{
    [HttpGet("incoming/{id:guid}")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.View)]
    public async Task<IncomingChequeDto> Incoming(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var c = await db.IncomingCheques.AsNoTracking()
                    .FirstOrDefaultAsync(x => x.Id == id && (visible.Contains(x.HoldingAccountId) || (x.DepositAccountId != null && visible.Contains(x.DepositAccountId.Value))), ct)
                ?? throw ApiException.NotFound(TreasuryErrorCodes.ChequeNotFound);
        return new IncomingChequeDto(c.Id, c.CompanyId, c.BranchId, c.Number, c.BankName, c.Drawer, c.Endorsement, c.DueDate, c.ReceivedOn, c.Amount, c.CurrencyCode,
            c.ExchangeRate, c.AmountBase, c.PartnerId, c.PartnerRole?.ToString(), c.HoldingAccountId, c.DepositAccountId, c.SourceType, c.SourceId, c.SourceNumber,
            c.Status, c.DepositedOn, c.CollectedOn, c.BouncedOn, c.BounceReason, c.CancelledOn, await EventsAsync(id, ct),
            await ledger.EntriesForSourceAsync(TreasurySourceTypes.IncomingCheque, id, ct));
    }

    [HttpPost("incoming/deposit")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Post)]
    public async Task<IReadOnlyList<IncomingChequeDto>> Deposit(DepositChequesRequest request, CancellationToken ct)
    {
        var deposited = await cheques.DepositAsync(request.ChequeIds ?? [], request.BankAccountId, request.Date, ct);
        var result = new List<IncomingChequeDto>();
        foreach (var c in deposited)
        {
            result.Add(await Incoming(c.Id, ct));
        }

        return result;
    }

    [HttpPost("incoming/{id:guid}/collect")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Post)]
    public async Task<IncomingChequeDto> Collect(Guid id, ChequeStepRequest request, CancellationToken ct)
    {
        await cheques.CollectAsync(id, request.Date, ct);
        return await Incoming(id, ct);
    }

    [HttpPost("incoming/{id:guid}/bounce")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Post)]
    public async Task<IncomingChequeDto> Bounce(Guid id, ChequeStepRequest request, CancellationToken ct)
    {
        await cheques.BounceAsync(id, request.Date, request.Reason, ct);
        return await Incoming(id, ct);
    }

    [HttpGet("outgoing/{id:guid}")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.View)]
    public async Task<OutgoingChequeDto> Outgoing(Guid id, CancellationToken ct)
    {
        var c = await OutgoingAsync(id, ct);
        return new OutgoingChequeDto(c.Id, c.CompanyId, c.BranchId, c.BankAccountId, c.ChequeBookId, c.Number, c.Payee, c.DueDate, c.IssuedOn, c.Amount, c.CurrencyCode,
            c.ExchangeRate, c.AmountBase, c.PartnerId, c.PartnerRole?.ToString(), c.SourceType, c.SourceId, c.SourceNumber, c.Status, c.ClearedOn, c.CancelledOn,
            c.CancelReason, await EventsAsync(id, ct), await ledger.EntriesForSourceAsync(TreasurySourceTypes.OutgoingCheque, id, ct));
    }

    [HttpPost("outgoing/{id:guid}/clear")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Post)]
    public async Task<OutgoingChequeDto> Clear(Guid id, ChequeStepRequest request, CancellationToken ct)
    {
        await cheques.ClearAsync(id, request.Date, ct);
        return await Outgoing(id, ct);
    }

    [HttpPost("outgoing/{id:guid}/cancel")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Cancel)]
    public async Task<OutgoingChequeDto> Cancel(Guid id, ChequeStepRequest request, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(request.Reason))
        {
            throw ApiException.Validation("reason", CoreErrorCodes.ReasonRequired);
        }

        await cheques.CancelAsync(id, request.Date, request.Reason, ct);
        return await Outgoing(id, ct);
    }

    /// <summary>The cheque printed with the tenant's <c>tr.cheque</c> print template (or <c>templateId</c>).</summary>
    [HttpGet("outgoing/{id:guid}/print")]
    [HasPermission(TreasuryModule.Cheques, PermissionAction.Print)]
    public async Task<IActionResult> Print(Guid id, [FromQuery] Guid? templateId, CancellationToken ct)
    {
        var cheque = await OutgoingAsync(id, ct);
        var bank = await db.Accounts.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(a => a.Id == cheque.BankAccountId, ct);
        var file = await printer.RenderAsync(TreasuryModule.ChequePrintable, ChequePrint.Build(cheque, bank), templateId, ct);
        return File(file.Content, file.ContentType, $"cheque-{cheque.Number}.pdf");
    }

    private async Task<OutgoingCheque> OutgoingAsync(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        return await db.OutgoingCheques.AsNoTracking().FirstOrDefaultAsync(x => x.Id == id && visible.Contains(x.BankAccountId), ct)
               ?? throw ApiException.NotFound(TreasuryErrorCodes.ChequeNotFound);
    }

    private async Task<IReadOnlyList<ChequeEventDto>> EventsAsync(Guid chequeId, CancellationToken ct) =>
        (await db.ChequeEvents.AsNoTracking().Where(e => e.ChequeId == chequeId).OrderBy(e => e.CreatedAt).ToListAsync(ct))
        .Select(e => new ChequeEventDto(e.FromStatus, e.ToStatus, e.Date, e.AccountId, e.JournalEntryId, e.Reason, e.CreatedAt)).ToList();
}

// ------------------------------------------------------------------------------------------------
// Bank statements and reconciliation
// ------------------------------------------------------------------------------------------------

public sealed record StatementDto(Guid Id, Guid BankAccountId, string? Reference, string? FileName, DateOnly FromDate, DateOnly ToDate, decimal? OpeningBalance,
    decimal? ClosingBalance, int LineCount, decimal TotalDeposits, decimal TotalWithdrawals, DateTimeOffset CreatedAt);

public sealed record StatementLineDto(Guid Id, int LineNo, DateOnly Date, DateOnly? ValueDate, string? Description, string? Reference, decimal Amount, decimal? Balance,
    Guid? MatchId, Guid? JournalEntryId);

public sealed record StatementDetailDto(StatementDto Statement, IReadOnlyList<StatementLineDto> Lines);

public sealed record ReconciliationSummaryDto(Guid Id, DateOnly Date, ReconciliationStatus Status, decimal StatementBalance, decimal BookBalance, decimal Difference,
    int MatchedCount, int UnmatchedStatementCount, int UnmatchedBookCount, DateTimeOffset? ClosedAt);

public sealed record CreateReconciliationRequest(DateOnly Date, decimal? StatementBalance = null, DateOnly? StartDate = null, string? Notes = null);

public sealed record MatchRequest(IReadOnlyList<Guid>? StatementLineIds, IReadOnlyList<Guid>? LedgerLineIds);

public sealed record SuggestedPair(Guid StatementLineId, Guid LedgerLineId);

public sealed record AcceptSuggestionsRequest(IReadOnlyList<SuggestedPair>? Pairs = null, int? WindowDays = null);

public sealed record StatementEntryRequest(StatementEntryKind Kind, Guid? AccountId = null, string? Description = null, Guid? CostCenterId = null);

/// <summary>
/// Bank statements (imported on <c>/api/imports/tr.bankStatement/upload</c> with the <c>bankAccountId</c> parameter) and the
/// reconciliation screen: suggestions, manual match and unmatch, entries from statement lines, and closing.
/// </summary>
[ApiController]
[Route("api/treasury")]
public sealed class ReconciliationsController(TreasuryDbContext db, ReconciliationService reconciliations, TreasuryAccess access) : ControllerBase
{
    [HttpGet("bank-accounts/{id:guid}/statements")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.View)]
    public async Task<IReadOnlyList<StatementDto>> Statements(Guid id, CancellationToken ct)
    {
        var bank = await access.RequireVisibleAsync(id, ct);
        return (await db.Statements.AsNoTracking().Where(s => s.BankAccountId == bank.Id).OrderByDescending(s => s.ToDate).Take(200).ToListAsync(ct)).Select(ToDto).ToList();
    }

    [HttpGet("statements/{id:guid}")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.View)]
    public async Task<StatementDetailDto> Statement(Guid id, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var statement = await db.Statements.AsNoTracking().FirstOrDefaultAsync(s => s.Id == id && visible.Contains(s.BankAccountId), ct)
                        ?? throw ApiException.NotFound(TreasuryErrorCodes.StatementNotFound);
        var lines = await db.StatementLines.AsNoTracking().Where(l => l.StatementId == id).OrderBy(l => l.LineNo).ToListAsync(ct);
        return new StatementDetailDto(ToDto(statement),
            lines.Select(l => new StatementLineDto(l.Id, l.LineNo, l.Date, l.ValueDate, l.Description, l.Reference, l.Amount, l.Balance, l.MatchId, l.JournalEntryId)).ToList());
    }

    [HttpGet("bank-accounts/{id:guid}/reconciliations")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.View)]
    public async Task<IReadOnlyList<ReconciliationSummaryDto>> Reconciliations(Guid id, CancellationToken ct)
    {
        var bank = await access.RequireVisibleAsync(id, ct);
        return await db.Reconciliations.AsNoTracking().Where(r => r.BankAccountId == bank.Id).OrderByDescending(r => r.Date)
            .Select(r => new ReconciliationSummaryDto(r.Id, r.Date, r.Status, r.StatementBalance, r.BookBalance, r.Difference, r.MatchedCount, r.UnmatchedStatementCount,
                r.UnmatchedBookCount, r.ClosedAt))
            .ToListAsync(ct);
    }

    /// <summary>Starts a reconciliation at <c>date</c> (one open per bank account). The statement balance defaults to the bank's running balance on the last line up to the date.</summary>
    [HttpPost("bank-accounts/{id:guid}/reconciliations")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Create)]
    public async Task<ReconciliationDto> Create(Guid id, CreateReconciliationRequest request, CancellationToken ct)
    {
        var reconciliation = await reconciliations.CreateAsync(id, request.Date, request.StatementBalance, request.StartDate, request.Notes, ct);
        return await reconciliations.GetAsync(reconciliation.Id, ct);
    }

    [HttpGet("reconciliations/{id:guid}")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.View)]
    public Task<ReconciliationDto> Get(Guid id, CancellationToken ct) => reconciliations.GetAsync(id, ct);

    [HttpDelete("reconciliations/{id:guid}")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Create)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await reconciliations.DeleteAsync(id, ct);
        return NoContent();
    }

    /// <summary>Rule-based suggestions: same amount with a matching reference, or within <c>windowDays</c> of each other.</summary>
    [HttpGet("reconciliations/{id:guid}/suggestions")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.View)]
    public Task<IReadOnlyList<MatchSuggestionDto>> Suggestions(Guid id, [FromQuery] int? windowDays, CancellationToken ct) =>
        reconciliations.SuggestAsync(id, windowDays, ct);

    [HttpPost("reconciliations/{id:guid}/matches")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Create)]
    public async Task<ReconciliationDto> Match(Guid id, MatchRequest request, CancellationToken ct)
    {
        await reconciliations.MatchAsync(id, request.StatementLineIds ?? [], request.LedgerLineIds ?? [], BankMatchKind.Manual, null, ct);
        return await reconciliations.GetAsync(id, ct);
    }

    [HttpPost("reconciliations/{id:guid}/matches/accept")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Create)]
    public async Task<ReconciliationDto> Accept(Guid id, AcceptSuggestionsRequest request, CancellationToken ct)
    {
        await reconciliations.AcceptAsync(id, request.Pairs?.Select(p => (p.StatementLineId, p.LedgerLineId)).ToList(), request.WindowDays, ct);
        return await reconciliations.GetAsync(id, ct);
    }

    [HttpDelete("reconciliations/{id:guid}/matches/{matchId:guid}")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Create)]
    public async Task<ReconciliationDto> Unmatch(Guid id, Guid matchId, CancellationToken ct)
    {
        await reconciliations.UnmatchAsync(id, matchId, ct);
        return await reconciliations.GetAsync(id, ct);
    }

    /// <summary>Books a statement line the books do not have (bank charges, interest, another account) and matches it.</summary>
    [HttpPost("reconciliations/{id:guid}/statement-lines/{lineId:guid}/entry")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Post)]
    public async Task<ReconciliationDto> Entry(Guid id, Guid lineId, StatementEntryRequest request, CancellationToken ct)
    {
        await reconciliations.CreateEntryAsync(id, lineId, request.Kind, request.AccountId, request.Description, request.CostCenterId, ct);
        return await reconciliations.GetAsync(id, ct);
    }

    /// <summary>Closes the reconciliation when the statement and the books agree once the unmatched lines are taken into account.</summary>
    [HttpPost("reconciliations/{id:guid}/close")]
    [HasPermission(TreasuryModule.Reconciliation, PermissionAction.Approve)]
    public async Task<ReconciliationDto> Close(Guid id, CancellationToken ct)
    {
        await reconciliations.CloseAsync(id, ct);
        return await reconciliations.GetAsync(id, ct);
    }

    private static StatementDto ToDto(BankStatement s) => new(s.Id, s.BankAccountId, s.Reference, s.FileName, s.FromDate, s.ToDate, s.OpeningBalance, s.ClosingBalance,
        s.LineCount, s.TotalDeposits, s.TotalWithdrawals, s.CreatedAt);
}

// ------------------------------------------------------------------------------------------------
// Reports
// ------------------------------------------------------------------------------------------------

/// <summary>The treasury reports as JSON, Excel or PDF.</summary>
[ApiController]
[Route("api/treasury/reports")]
public sealed class TreasuryReportsController(TreasuryReports reports, ITableExporter exporter) : ControllerBase
{
    /// <summary>The cash or bank book: opening balance, every movement with a running balance, closing balance. Needs <c>sensitive.viewTreasuryBalances</c>.</summary>
    [HttpGet("book")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.View)]
    [HasPermission(TreasuryPermissions.ViewBalances)]
    public Task<CashBookDto> Book([FromQuery] Guid accountId, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to, CancellationToken ct) =>
        reports.BookAsync(accountId, from, to, ct);

    [HttpGet("book/export")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.Export)]
    [HasPermission(TreasuryPermissions.ViewBalances)]
    public async Task<IActionResult> BookExport([FromQuery] Guid accountId, [FromQuery] DateOnly? from, [FromQuery] DateOnly? to, [FromQuery] string format,
        [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(TreasuryReportTables.Book(await reports.BookAsync(accountId, from, to, ct), arabic), Format(format), arabic ? "ar" : "en", ct));
    }

    [HttpGet("cheques")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.View)]
    public Task<ChequeReport> Cheques([FromQuery] ChequeReportQuery query, CancellationToken ct) => reports.ChequesAsync(query, ct);

    [HttpGet("cheques/export")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ChequesExport([FromQuery] ChequeReportQuery query, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(TreasuryReportTables.Cheques(await reports.ChequesAsync(query, ct), arabic), Format(format), arabic ? "ar" : "en", ct));
    }

    [HttpGet("custody")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.View)]
    public Task<CustodyReport> Custody([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, CancellationToken ct) => reports.CustodyAsync(companyId, asOf, ct);

    [HttpGet("custody/export")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> CustodyExport([FromQuery] Guid companyId, [FromQuery] DateOnly? asOf, [FromQuery] string format, [FromQuery] string? lang,
        CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(TreasuryReportTables.Custody(await reports.CustodyAsync(companyId, asOf, ct), arabic), Format(format), arabic ? "ar" : "en", ct));
    }

    [HttpGet("reconciliation-status")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.View)]
    public Task<IReadOnlyList<ReconciliationStatusRow>> ReconciliationStatus([FromQuery] Guid companyId, CancellationToken ct) =>
        reports.ReconciliationStatusAsync(companyId, ct);

    [HttpGet("reconciliation-status/export")]
    [HasPermission(TreasuryModule.Reports, PermissionAction.Export)]
    public async Task<IActionResult> ReconciliationStatusExport([FromQuery] Guid companyId, [FromQuery] string format, [FromQuery] string? lang, CancellationToken ct)
    {
        var arabic = (lang ?? "ar") == "ar";
        return File(await exporter.ExportAsync(TreasuryReportTables.Reconciliation(await reports.ReconciliationStatusAsync(companyId, ct), arabic), Format(format),
            arabic ? "ar" : "en", ct));
    }

    private FileContentResult File(ExportedFile file) => base.File(file.Content, file.ContentType, file.FileName);

    private static string Format(string format) => format is "xlsx" or "pdf" ? format : throw ApiException.Validation("format", "UNSUPPORTED_FORMAT");
}
