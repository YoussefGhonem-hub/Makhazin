using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>
/// The cheque lifecycle (SPEC §8.4, ADR 0008). Each step checks the state machine (<see cref="ChequeRules"/>), posts its entry
/// under the cheque as source with the step key (so a step posts once), at the cheque's own base amount, and records the event.
/// A bounce, and the cancellation of an outgoing cheque, give the amount back to the payer or payee: a partner item of its own
/// that re-opens their balance (P6), or the voucher's single account.
/// </summary>
public sealed class ChequeService(
    TreasuryDbContext db,
    TreasuryAccess access,
    TreasuryPostingService postings,
    IJournalPoster poster,
    IPartnerLedger partnerLedger,
    IPostingSetup setup,
    TenantDatabase database)
{
    /// <summary>Deposits cheques from the safe at a bank for collection (a deposit slip): one entry per cheque.</summary>
    public Task<IReadOnlyList<IncomingCheque>> DepositAsync(IReadOnlyList<Guid> chequeIds, Guid bankAccountId, DateOnly date, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            if (chequeIds.Count is 0 or > 200)
            {
                throw ApiException.Validation("chequeIds", "REQUIRED");
            }

            var bank = await access.RequireVisibleAsync(bankAccountId, ct);
            if (bank.Kind != TreasuryAccountKind.BankAccount || !bank.IsActive)
            {
                throw ApiException.Validation("bankAccountId", TreasuryErrorCodes.WrongAccountKind);
            }

            await access.DemandAsync(bank, TreasuryDirection.Receipt, 0, ct);
            var result = new List<IncomingCheque>();
            foreach (var id in chequeIds.Distinct())
            {
                var cheque = await IncomingAsync(id, ct);
                var status = ChequeRules.Next(cheque.Status, IncomingChequeAction.Deposit);
                if (cheque.CompanyId != bank.CompanyId || !string.Equals(cheque.CurrencyCode, bank.CurrencyCode, StringComparison.OrdinalIgnoreCase))
                {
                    throw ApiException.Conflict(TreasuryErrorCodes.CurrencyMismatch, "A cheque is deposited at a bank account of its currency.", new { cheque = cheque.Number });
                }

                EnsureDate(date, cheque.ReceivedOn);
                var underCollection = await setup.ResolveAsync(cheque.CompanyId, PostingPurposes.ChequesUnderCollection, ct: ct);
                var posted = await poster.PostAsync(Journal(cheque, ChequeSteps.Deposited, date,
                [
                    Line(cheque, underCollection, cheque.BranchId, debit: true, "إيداع شيك للتحصيل", "Cheque deposited for collection"),
                    Line(cheque, cheque.NotesReceivableAccountId, cheque.BranchId, debit: false, "إيداع شيك للتحصيل", "Cheque deposited for collection"),
                ]), ct);
                db.ChequeEvents.Add(postings.Event(cheque.Id, TreasuryDirection.Receipt, cheque.Status.ToString(), status.ToString(), date, bank.Id, posted.EntryId, null));
                cheque.Status = status;
                cheque.DepositAccountId = bank.Id;
                cheque.UnderCollectionAccountId = underCollection;
                cheque.DepositedOn = date;
                result.Add(cheque);
            }

            await db.SaveChangesAsync(ct);
            return (IReadOnlyList<IncomingCheque>)result;
        }, ct: ct);

    /// <summary>The bank collected the cheque: the money is in the bank.</summary>
    public Task<IncomingCheque> CollectAsync(Guid chequeId, DateOnly date, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var cheque = await IncomingAsync(chequeId, ct);
            var status = ChequeRules.Next(cheque.Status, IncomingChequeAction.Collect);
            EnsureDate(date, cheque.DepositedOn!.Value);
            var bank = await postings.LockAsync(cheque.DepositAccountId!.Value, ct);
            var posted = await poster.PostAsync(Journal(cheque, ChequeSteps.Collected, date,
            [
                Line(cheque, bank.GlAccountId, bank.BranchId, debit: true, "تحصيل شيك", "Cheque collected"),
                Line(cheque, cheque.UnderCollectionAccountId!.Value, cheque.BranchId, debit: false, "تحصيل شيك", "Cheque collected"),
            ]), ct);
            db.ChequeEvents.Add(postings.Event(cheque.Id, TreasuryDirection.Receipt, cheque.Status.ToString(), status.ToString(), date, bank.Id, posted.EntryId, null));
            cheque.Status = status;
            cheque.CollectedOn = date;
            await postings.RecordAsync([Movement(cheque.CompanyId, cheque.BranchId, bank, TreasuryDirection.Receipt, date, TreasurySourceTypes.IncomingCheque, cheque.Id,
                cheque.Number, ChequeSteps.Collected, cheque.CurrencyCode, cheque.ExchangeRate, cheque.Amount, cheque.AmountBase, cheque.PartnerId)], ct);
            return cheque;
        }, ct: ct);

    /// <summary>
    /// The bank returned the cheque unpaid: the payer owes the amount again. With a partner, a debit item of its own (a debit note
    /// due today) re-opens their balance; the receipt and the invoices it settled stay as they were.
    /// </summary>
    public Task<IncomingCheque> BounceAsync(Guid chequeId, DateOnly date, string? reason, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var cheque = await IncomingAsync(chequeId, ct);
            var status = ChequeRules.Next(cheque.Status, IncomingChequeAction.Bounce);
            EnsureDate(date, cheque.DepositedOn!.Value);
            var description = $"شيك مرتد {cheque.Number} | Bounced cheque {cheque.Number}";
            var credit = Line(cheque, cheque.UnderCollectionAccountId!.Value, cheque.BranchId, debit: false, "شيك مرتد", "Bounced cheque");
            Guid entryId;
            if (cheque.PartnerId is { } partnerId)
            {
                var result = await partnerLedger.PostAsync(Journal(cheque, ChequeSteps.Bounced, date, [credit]),
                [
                    new PartnerItemRequest
                    {
                        CompanyId = cheque.CompanyId, BranchId = cheque.BranchId, PartnerId = partnerId, Role = cheque.PartnerRole!.Value, Kind = PartnerEntryKind.DebitNote,
                        SourceType = TreasurySourceTypes.IncomingCheque, SourceId = cheque.Id, SourceNumber = cheque.Number, Step = ChequeSteps.Bounced, Date = date,
                        DueDate = date, CurrencyCode = cheque.CurrencyCode, ExchangeRate = cheque.ExchangeRate, Debit = cheque.Amount, AmountBase = cheque.AmountBase,
                        Description = description, Reference = cheque.SourceNumber,
                    },
                ], ct);
                entryId = result.Journal.EntryId;
            }
            else
            {
                entryId = (await poster.PostAsync(Journal(cheque, ChequeSteps.Bounced, date,
                    [Line(cheque, cheque.CounterAccountId!.Value, cheque.BranchId, debit: true, "شيك مرتد", "Bounced cheque"), credit]), ct)).EntryId;
            }

            db.ChequeEvents.Add(postings.Event(cheque.Id, TreasuryDirection.Receipt, cheque.Status.ToString(), status.ToString(), date, cheque.DepositAccountId, entryId, reason));
            cheque.Status = status;
            cheque.BouncedOn = date;
            cheque.BounceReason = TreasuryClock.Trim(reason, 500);
            await db.SaveChangesAsync(ct);
            return cheque;
        }, ct: ct);

    /// <summary>The cheque was paid by the bank: the liability leaves notes payable and the money leaves the bank.</summary>
    public Task<OutgoingCheque> ClearAsync(Guid chequeId, DateOnly date, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var cheque = await OutgoingAsync(chequeId, ct);
            var status = ChequeRules.Next(cheque.Status, OutgoingChequeAction.Clear);
            EnsureDate(date, cheque.IssuedOn);
            var bank = await postings.LockAsync(cheque.BankAccountId, ct);
            var posted = await poster.PostAsync(Journal(cheque, ChequeSteps.Cleared, date,
            [
                Line(cheque, cheque.NotesPayableAccountId, cheque.BranchId, debit: true, "صرف شيك", "Cheque cleared"),
                Line(cheque, bank.GlAccountId, bank.BranchId, debit: false, "صرف شيك", "Cheque cleared"),
            ]), ct);
            db.ChequeEvents.Add(postings.Event(cheque.Id, TreasuryDirection.Payment, cheque.Status.ToString(), status.ToString(), date, bank.Id, posted.EntryId, null));
            cheque.Status = status;
            cheque.ClearedOn = date;
            await postings.RecordAsync([Movement(cheque.CompanyId, cheque.BranchId, bank, TreasuryDirection.Payment, date, TreasurySourceTypes.OutgoingCheque, cheque.Id,
                cheque.Number, ChequeSteps.Cleared, cheque.CurrencyCode, cheque.ExchangeRate, cheque.Amount, cheque.AmountBase, cheque.PartnerId)], ct);
            await postings.EnsureNotNegativeAsync(bank, ct);
            return cheque;
        }, ct: ct);

    /// <summary>An issued cheque is voided (lost, replaced, not handed over): the payee is owed the amount again.</summary>
    public Task<OutgoingCheque> CancelAsync(Guid chequeId, DateOnly date, string? reason, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var cheque = await OutgoingAsync(chequeId, ct);
            var status = ChequeRules.Next(cheque.Status, OutgoingChequeAction.Cancel);
            EnsureDate(date, cheque.IssuedOn);
            var debit = Line(cheque, cheque.NotesPayableAccountId, cheque.BranchId, debit: true, "إلغاء شيك", "Cheque cancelled");
            Guid entryId;
            if (cheque.PartnerId is { } partnerId)
            {
                var result = await partnerLedger.PostAsync(Journal(cheque, ChequeSteps.Cancelled, date, [debit]),
                [
                    new PartnerItemRequest
                    {
                        CompanyId = cheque.CompanyId, BranchId = cheque.BranchId, PartnerId = partnerId, Role = cheque.PartnerRole!.Value, Kind = PartnerEntryKind.Other,
                        SourceType = TreasurySourceTypes.OutgoingCheque, SourceId = cheque.Id, SourceNumber = cheque.Number, Step = ChequeSteps.Cancelled, Date = date,
                        DueDate = date, CurrencyCode = cheque.CurrencyCode, ExchangeRate = cheque.ExchangeRate, Credit = cheque.Amount, AmountBase = cheque.AmountBase,
                        Description = $"إلغاء شيك {cheque.Number} | Cheque {cheque.Number} cancelled", Reference = cheque.SourceNumber,
                    },
                ], ct);
                entryId = result.Journal.EntryId;
            }
            else
            {
                entryId = (await poster.PostAsync(Journal(cheque, ChequeSteps.Cancelled, date,
                    [debit, Line(cheque, cheque.CounterAccountId!.Value, cheque.BranchId, debit: false, "إلغاء شيك", "Cheque cancelled")]), ct)).EntryId;
            }

            db.ChequeEvents.Add(postings.Event(cheque.Id, TreasuryDirection.Payment, cheque.Status.ToString(), status.ToString(), date, null, entryId, reason));
            cheque.Status = status;
            cheque.CancelledOn = date;
            cheque.CancelReason = TreasuryClock.Trim(reason, 500);
            await db.SaveChangesAsync(ct);
            return cheque;
        }, ct: ct);

    /// <summary>An incoming cheque the user may see (its holding box or deposit bank), locked for the transaction.</summary>
    private async Task<IncomingCheque> IncomingAsync(Guid id, CancellationToken ct)
    {
        var cheque = await db.IncomingCheques.FromSqlInterpolated($"SELECT * FROM [tr].[IncomingCheques] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {id}")
            .FirstOrDefaultAsync(ct);
        var visible = await access.VisibleIdsAsync(ct);
        if (cheque is null || !await visible.AnyAsync(v => v == cheque.HoldingAccountId || v == cheque.DepositAccountId, ct))
        {
            throw ApiException.NotFound(TreasuryErrorCodes.ChequeNotFound);
        }

        return cheque;
    }

    private async Task<OutgoingCheque> OutgoingAsync(Guid id, CancellationToken ct)
    {
        var cheque = await db.OutgoingCheques.FromSqlInterpolated($"SELECT * FROM [tr].[OutgoingCheques] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {id}")
            .FirstOrDefaultAsync(ct);
        var visible = await access.VisibleIdsAsync(ct);
        if (cheque is null || !await visible.ContainsAsync(cheque.BankAccountId, ct))
        {
            throw ApiException.NotFound(TreasuryErrorCodes.ChequeNotFound);
        }

        return cheque;
    }

    private static void EnsureDate(DateOnly date, DateOnly earliest)
    {
        if (date < earliest)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.ChequeDate, details: new { earliest });
        }
    }

    private static JournalRequest Journal(IncomingCheque c, string step, DateOnly date, IReadOnlyList<JournalLineRequest> lines) => new()
    {
        CompanyId = c.CompanyId, Date = date, SourceType = TreasurySourceTypes.IncomingCheque, SourceId = c.Id, SourceNumber = c.Number, Step = step,
        Description = $"شيك وارد {c.Number} | Cheque in {c.Number}", Reference = c.SourceNumber, CurrencyCode = c.CurrencyCode, ExchangeRate = c.ExchangeRate,
        Origin = JournalOrigin.System, Lines = lines,
    };

    private static JournalRequest Journal(OutgoingCheque c, string step, DateOnly date, IReadOnlyList<JournalLineRequest> lines) => new()
    {
        CompanyId = c.CompanyId, Date = date, SourceType = TreasurySourceTypes.OutgoingCheque, SourceId = c.Id, SourceNumber = c.Number, Step = step,
        Description = $"شيك صادر {c.Number} | Cheque out {c.Number}", Reference = c.SourceNumber, CurrencyCode = c.CurrencyCode, ExchangeRate = c.ExchangeRate,
        Origin = JournalOrigin.System, Lines = lines,
    };

    /// <summary>A line at the cheque's own base amount, so no step of a cheque ever creates an FX difference.</summary>
    private static JournalLineRequest Line(IncomingCheque c, Guid account, Guid branch, bool debit, string ar, string en) =>
        Line(account, branch, debit, c.Amount, c.AmountBase, c.CurrencyCode, c.ExchangeRate, $"{ar} {c.Number} | {en} {c.Number}", c.Number);

    private static JournalLineRequest Line(OutgoingCheque c, Guid account, Guid branch, bool debit, string ar, string en) =>
        Line(account, branch, debit, c.Amount, c.AmountBase, c.CurrencyCode, c.ExchangeRate, $"{ar} {c.Number} | {en} {c.Number}", c.Number);

    private static JournalLineRequest Line(Guid account, Guid branch, bool debit, decimal amount, decimal amountBase, string currency, decimal rate, string description,
        string reference) => new()
    {
        AccountId = account, BranchId = branch, Debit = debit ? amount : 0, Credit = debit ? 0 : amount, DebitBase = debit ? amountBase : null,
        CreditBase = debit ? null : amountBase, CurrencyCode = currency, ExchangeRate = rate, Description = description, Reference = reference,
    };

    internal static PreparedTreasuryMovement Movement(Guid companyId, Guid branchId, TreasuryAccount account, TreasuryDirection direction, DateOnly date,
        string sourceType, Guid sourceId, string? sourceNumber, string step, string currency, decimal rate, decimal amount, decimal amountBase, Guid? partnerId) =>
        new(new TreasuryMovementRequest
            {
                AccountId = account.Id, Direction = direction, Method = PaymentMethod.Cheque, CompanyId = companyId, BranchId = branchId, Date = date,
                SourceType = sourceType, SourceId = sourceId, SourceNumber = sourceNumber, Step = step, CurrencyCode = currency, ExchangeRate = rate, Amount = amount,
                AmountBase = amountBase, PartnerId = partnerId,
            },
            [], amountBase, amount, rate, []);
}

/// <summary>
/// Open foreign-currency cheques for the period-end revaluation (ADR 0006 §4): cheques in the safe (notes receivable), under
/// collection, and issued but not cleared (notes payable), at the base amounts they are carried at. The revaluation entry is
/// reversed the next day, so later steps still post at the cheque's own base amount.
/// </summary>
internal sealed class ChequeRevaluationSource(TreasuryDbContext db, IExchangeRates rates) : IFxRevaluationSource
{
    public string Key => "tr.cheques";

    public async Task<IReadOnlyList<FxOpenItem>> OpenItemsAsync(Guid companyId, DateOnly asOf, CancellationToken ct)
    {
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var items = new List<FxOpenItem>();
        var incoming = await db.IncomingCheques.AsNoTracking()
            .Where(c => c.CompanyId == companyId && c.CurrencyCode != baseCurrency && c.ReceivedOn <= asOf).ToListAsync(ct);
        foreach (var c in incoming)
        {
            var closed = c.CollectedOn ?? c.BouncedOn ?? c.CancelledOn;
            switch (ChequeRules.StatusOn(asOf, c.ReceivedOn, c.DepositedOn, closed))
            {
                case IncomingChequeStatus.InSafe:
                    items.Add(new FxOpenItem(c.NotesReceivableAccountId, c.BranchId, c.CurrencyCode, c.Amount, c.AmountBase, c.Number));
                    break;
                case IncomingChequeStatus.Deposited:
                    items.Add(new FxOpenItem(c.UnderCollectionAccountId!.Value, c.BranchId, c.CurrencyCode, c.Amount, c.AmountBase, c.Number));
                    break;
            }
        }

        var outgoing = await db.OutgoingCheques.AsNoTracking()
            .Where(c => c.CompanyId == companyId && c.CurrencyCode != baseCurrency && c.IssuedOn <= asOf).ToListAsync(ct);
        items.AddRange(outgoing.Where(c => ChequeRules.OutstandingOn(asOf, c.IssuedOn, c.ClearedOn ?? c.CancelledOn))
            .Select(c => new FxOpenItem(c.NotesPayableAccountId, c.BranchId, c.CurrencyCode, -c.Amount, -c.AmountBase, c.Number)));
        return items;
    }
}
