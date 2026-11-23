using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>
/// A transfer draft. <paramref name="ToAmount"/> is what arrives when the accounts' currencies differ (null converts at the two
/// rates); <paramref name="UseInTransit"/> null means through cash in transit when the accounts are in different branches.
/// </summary>
public sealed record SaveTransferRequest(
    DateOnly DocumentDate,
    Guid FromAccountId,
    Guid ToAccountId,
    decimal Amount,
    decimal? ToAmount = null,
    decimal? ExchangeRate = null,
    decimal? ToRate = null,
    bool? UseInTransit = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed class TransferService(
    TreasuryDbContext db,
    TreasuryAccess access,
    TreasuryPostingService postings,
    IJournalPoster poster,
    IPostingSetup setup,
    IExchangeRates rates,
    TenantDatabase database)
{
    public async Task ApplyAsync(Transfer transfer, SaveTransferRequest r, CancellationToken ct)
    {
        if (r.FromAccountId == r.ToAccountId)
        {
            throw ApiException.Validation("toAccountId", TreasuryErrorCodes.SameAccount);
        }

        var from = await access.RequireVisibleAsync(r.FromAccountId, ct);
        var to = await access.RequireVisibleAsync(r.ToAccountId, ct);
        if (!from.IsActive || !to.IsActive)
        {
            throw ApiException.Validation(from.IsActive ? "toAccountId" : "fromAccountId", TreasuryErrorCodes.AccountInactive);
        }

        if (from.CompanyId != to.CompanyId)
        {
            throw ApiException.Validation("toAccountId", TreasuryErrorCodes.AccountNotFound);
        }

        var baseCurrency = await rates.BaseCurrencyAsync(from.CompanyId, ct);
        var fromRate = await RateAsync(from.CompanyId, from.CurrencyCode, baseCurrency, r.ExchangeRate, r.DocumentDate, ct);
        var toRate = from.CurrencyCode == to.CurrencyCode ? fromRate : await RateAsync(from.CompanyId, to.CurrencyCode, baseCurrency, r.ToRate, r.DocumentDate, ct);
        var amounts = TransferMath.Compute(r.Amount, fromRate, from.CurrencyCode, r.ToAmount, toRate, to.CurrencyCode, await rates.DecimalsAsync(to.CurrencyCode, ct),
            await rates.DecimalsAsync(baseCurrency, ct));

        transfer.CompanyId = from.CompanyId;
        transfer.BranchId = from.BranchId;
        transfer.ToBranchId = to.BranchId;
        transfer.DocumentDate = r.DocumentDate;
        transfer.FromAccountId = from.Id;
        transfer.ToAccountId = to.Id;
        transfer.CurrencyCode = from.CurrencyCode;
        transfer.ExchangeRate = fromRate;
        transfer.Amount = amounts.Amount;
        transfer.AmountBase = amounts.AmountBase;
        transfer.ToCurrencyCode = to.CurrencyCode;
        transfer.ToAmount = amounts.ToAmount;
        transfer.ToRate = amounts.ToRate;
        transfer.ToAmountBase = amounts.ToAmountBase;
        transfer.FxDifference = amounts.Difference;
        transfer.UseInTransit = r.UseInTransit ?? from.BranchId != to.BranchId;
        transfer.Description = TreasuryClock.Trim(r.Description, 500);
        transfer.Reference = TreasuryClock.Trim(r.Reference, 100);
        transfer.Notes = TreasuryClock.Trim(r.Notes, 2000);
    }

    /// <summary>The arrival of an in-transit transfer: the second entry, from cash in transit into the target account.</summary>
    public Task<TransferReceipt> ReceiveAsync(Guid transferId, DateOnly date, string? notes, CancellationToken ct) =>
        database.InTransactionAsync(async () =>
        {
            var transfer = await db.FindForUpdateAsync<Transfer>(transferId, ct);
            var visible = await access.VisibleIdsAsync(ct);
            if (transfer is null || !await visible.ContainsAsync(transfer.ToAccountId, ct))
            {
                throw ApiException.NotFound();
            }

            if (transfer.Status != DocumentStatus.Posted || !transfer.UseInTransit || await db.TransferReceipts.AnyAsync(x => x.TransferId == transfer.Id, ct))
            {
                throw ApiException.Conflict(TreasuryErrorCodes.NotInTransit, details: new { status = transfer.Status.ToString() });
            }

            if (date < transfer.DocumentDate)
            {
                throw ApiException.Validation("date", TreasuryErrorCodes.ChequeDate);
            }

            var to = await postings.LockAsync(transfer.ToAccountId, ct);
            await access.DemandAsync(to, TreasuryDirection.Receipt, transfer.ToAmount, ct);
            var transit = await setup.ResolveAsync(transfer.CompanyId, PostingPurposes.CashInTransit, ct: ct);
            var lines = new List<JournalLineRequest>
            {
                new()
                {
                    AccountId = transit, BranchId = transfer.BranchId, Credit = transfer.Amount, CurrencyCode = transfer.CurrencyCode, ExchangeRate = transfer.ExchangeRate,
                    CreditBase = transfer.AmountBase, Description = Describe(transfer), Reference = transfer.Number,
                },
                ToLine(transfer, to),
            };
            if (await rates.RealizedDifferenceLineAsync(transfer.CompanyId, transfer.ToBranchId, transfer.FxDifference, ct) is { } fx)
            {
                lines.Add(fx with { Description = $"فروق عملة تحويل {transfer.Number} | FX on transfer {transfer.Number}" });
            }

            await poster.PostAsync(Journal(transfer, TransferSteps.Received, date, lines), ct);
            var receipt = new TransferReceipt { TransferId = transfer.Id, Date = date, Notes = TreasuryClock.Trim(notes, 500) };
            db.TransferReceipts.Add(receipt);
            await postings.RecordAsync([Movement(transfer, to, TreasuryDirection.Receipt, TransferSteps.Received, date)], ct);
            return receipt;
        }, ct: ct);

    internal static string Describe(Transfer t) => t.Description ?? $"تحويل {t.Number} | Transfer {t.Number}";

    internal static JournalLineRequest ToLine(Transfer t, TreasuryAccount to) => new()
    {
        AccountId = to.GlAccountId, BranchId = to.BranchId, Debit = t.ToAmount, CurrencyCode = t.ToCurrencyCode, ExchangeRate = t.ToRate, DebitBase = t.ToAmountBase,
        Description = Describe(t), Reference = t.Number,
    };

    internal static JournalRequest Journal(Transfer t, string step, DateOnly date, IReadOnlyList<JournalLineRequest> lines) => new()
    {
        CompanyId = t.CompanyId, Date = date, SourceType = TreasuryDocumentTypes.Transfer, SourceId = t.Id, SourceNumber = t.Number, Step = step,
        Description = Describe(t), Reference = t.Reference, CurrencyCode = t.CurrencyCode, ExchangeRate = t.ExchangeRate, Origin = JournalOrigin.System, Lines = lines,
    };

    /// <summary>The movement of one side, already prepared as its journal line (built here, so no second line is made).</summary>
    internal static PreparedTreasuryMovement Movement(Transfer t, TreasuryAccount account, TreasuryDirection direction, string step, DateOnly date)
    {
        var receipt = direction == TreasuryDirection.Receipt;
        return new PreparedTreasuryMovement(new TreasuryMovementRequest
            {
                AccountId = account.Id, Direction = direction, Method = account.Kind == TreasuryAccountKind.CashBox ? PaymentMethod.Cash : PaymentMethod.BankTransfer,
                CompanyId = t.CompanyId, BranchId = receipt ? t.ToBranchId : t.BranchId, Date = date, SourceType = TreasuryDocumentTypes.Transfer, SourceId = t.Id,
                SourceNumber = t.Number, Step = step, CurrencyCode = receipt ? t.ToCurrencyCode : t.CurrencyCode, ExchangeRate = receipt ? t.ToRate : t.ExchangeRate,
                Amount = receipt ? t.ToAmount : t.Amount, AmountBase = receipt ? t.ToAmountBase : t.AmountBase, Description = Describe(t),
            },
            [], receipt ? t.ToAmountBase : t.AmountBase, receipt ? t.ToAmount : t.Amount, receipt ? t.ToRate : t.ExchangeRate, []);
    }

    private async Task<decimal> RateAsync(Guid companyId, string currency, string baseCurrency, decimal? given, DateOnly date, CancellationToken ct) =>
        currency == baseCurrency ? 1m : given is > 0 ? given.Value : await rates.GetRateAsync(companyId, currency, date, ct);
}

/// <summary>
/// The P3 store of <c>tr.transfer</c>. Posting takes the money out of the source account into the target (one entry), or into
/// cash in transit (the receipt brings it in later). Each side posts at its own rate; the base difference is realized FX.
/// Cancelling reverses every entry of the transfer, the receipt's too.
/// </summary>
internal sealed class TransferStore(
    TreasuryDbContext db,
    TreasuryAccess access,
    TreasuryPostingService postings,
    IJournalPoster poster,
    IPostingSetup setup,
    IExchangeRates rates) : IDocumentStore
{
    public string TypeKey => TreasuryDocumentTypes.Transfer;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var transfer = await db.FindForUpdateAsync<Transfer>(id, ct);
        if (transfer is null)
        {
            return null;
        }

        var visible = await access.VisibleIdsAsync(ct);
        return await visible.ContainsAsync(transfer.FromAccountId, ct) ? transfer : null;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Transfers.AsNoTracking().Where(t => ids.Contains(t.Id))
            .Select(t => new DocumentSummary(t.Id, t.TypeKey, t.Number, t.DraftReference, t.Status, t.DocumentDate, t.BranchId, t.Amount))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document) =>
        new Dictionary<string, decimal> { ["amount"] = ((Transfer)document).AmountBase };

    public async Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var t = (Transfer)document;
        if (t.ReversalOfId is { } originalId)
        {
            var original = await db.Transfers.AsNoTracking().FirstAsync(x => x.Id == originalId, ct);
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = TypeKey, SourceId = original.Id, Date = t.DocumentDate, ReversalSourceType = TypeKey, ReversalSourceId = t.Id,
                ReversalSourceNumber = t.Number, Description = $"إلغاء {original.Number} | Reversal of {original.Number}",
            }, ct);
            await postings.ReverseAsync(TypeKey, original.Id, t.DocumentDate, ct);
            return;
        }

        var from = await postings.LockAsync(t.FromAccountId, ct);
        var to = await db.Accounts.FirstAsync(a => a.Id == t.ToAccountId, ct);
        if (!from.IsActive || !to.IsActive)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AccountInactive);
        }

        await access.DemandAsync(from, TreasuryDirection.Payment, t.Amount, ct);
        var lines = new List<JournalLineRequest>
        {
            new()
            {
                AccountId = from.GlAccountId, BranchId = from.BranchId, Credit = t.Amount, CurrencyCode = t.CurrencyCode, ExchangeRate = t.ExchangeRate,
                CreditBase = t.AmountBase, Description = TransferService.Describe(t), Reference = t.Number,
            },
        };
        var movements = new List<PreparedTreasuryMovement> { TransferService.Movement(t, from, TreasuryDirection.Payment, "", t.DocumentDate) };
        if (t.UseInTransit)
        {
            lines.Add(new JournalLineRequest
            {
                AccountId = await setup.ResolveAsync(t.CompanyId, PostingPurposes.CashInTransit, ct: ct), BranchId = t.BranchId, Debit = t.Amount,
                CurrencyCode = t.CurrencyCode, ExchangeRate = t.ExchangeRate, DebitBase = t.AmountBase, Description = TransferService.Describe(t), Reference = t.Number,
            });
        }
        else
        {
            await access.DemandAsync(to, TreasuryDirection.Receipt, t.ToAmount, ct);
            lines.Add(TransferService.ToLine(t, to));
            if (await rates.RealizedDifferenceLineAsync(t.CompanyId, t.BranchId, t.FxDifference, ct) is { } fx)
            {
                lines.Add(fx with { Description = $"فروق عملة تحويل {t.Number} | FX on transfer {t.Number}" });
            }

            movements.Add(TransferService.Movement(t, to, TreasuryDirection.Receipt, "", t.DocumentDate));
        }

        await poster.PostAsync(TransferService.Journal(t, "", t.DocumentDate, lines), ct);
        await postings.RecordAsync(movements, ct);
    }

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var s = (Transfer)original;
        var reversal = new Transfer
        {
            TypeKey = TypeKey, FromAccountId = s.FromAccountId, ToAccountId = s.ToAccountId, Amount = s.Amount, AmountBase = s.AmountBase,
            ToCurrencyCode = s.ToCurrencyCode, ToAmount = s.ToAmount, ToRate = s.ToRate, ToAmountBase = s.ToAmountBase, FxDifference = s.FxDifference,
            UseInTransit = s.UseInTransit, ToBranchId = s.ToBranchId, Description = $"إلغاء {s.Number} | Reversal of {s.Number}",
        };
        db.Transfers.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Transfers.Remove((Transfer)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
