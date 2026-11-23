using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>Rule R2 for the treasury registers: history rows never change, cheques change only their status fields.</summary>
internal sealed class TreasuryGuard : ISaveChangesGuard
{
    public void Check(EntityEntry entry)
    {
        var refused = entry.Entity switch
        {
            CustodyEntry or ChequeEvent => entry.State is EntityState.Modified or EntityState.Deleted,
            IncomingCheque => entry.State == EntityState.Deleted
                              || (entry.State == EntityState.Modified && entry.Properties.Any(p => p.IsModified && !IncomingCheque.Mutable.Contains(p.Metadata.Name))),
            OutgoingCheque => entry.State == EntityState.Deleted
                              || (entry.State == EntityState.Modified && entry.Properties.Any(p => p.IsModified && !OutgoingCheque.Mutable.Contains(p.Metadata.Name))),
            TreasuryMovement => entry.State == EntityState.Deleted
                                || (entry.State == EntityState.Modified && entry.Properties.Any(p => p.IsModified && p.Metadata.Name != nameof(TreasuryMovement.ReversedOn))),
            _ => false,
        };
        if (refused)
        {
            throw ApiException.Conflict("TR_REGISTER_IMMUTABLE", "Treasury history never changes: post a reversing document instead.");
        }
    }
}

/// <summary>
/// The treasury side of every posting (ADR 0008): vouchers, transfers and custody settlements use it, and so do P11, P12 and P13
/// through <see cref="ITreasuryPostings"/>. It builds the account's journal line (in the account's currency, at the counterpart's
/// base amount) or the cheques' notes lines, registers the cheques and the movement, and keeps cash boxes from going below zero.
/// </summary>
public sealed class TreasuryPostingService(
    TreasuryDbContext db,
    TreasuryAccess access,
    IPostingSetup setup,
    IExchangeRates rates,
    IGeneralLedger ledger,
    ICurrentUser user,
    TimeProvider time) : ITreasuryPostings
{
    public async Task<PreparedTreasuryMovement> PrepareAsync(TreasuryMovementRequest r, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Amount <= 0 || r.AmountBase is < 0)
        {
            throw ApiException.Validation("amount", "MUST_BE_POSITIVE");
        }

        var account = await LockAsync(r.AccountId, ct);
        if (account.CompanyId != r.CompanyId)
        {
            throw ApiException.BadRequest(TreasuryErrorCodes.AccountNotFound, "The account belongs to another company.");
        }

        if (!account.IsActive)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.AccountInactive);
        }

        var baseCurrency = await rates.BaseCurrencyAsync(r.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var currency = r.CurrencyCode.Trim().ToUpperInvariant();
        var rate = currency == baseCurrency ? 1m : r.ExchangeRate;
        if (rate <= 0)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.RateRequired, "A foreign-currency movement carries its rate (rule R7).");
        }

        var amountBase = r.AmountBase ?? FxMath.ToBase(r.Amount, rate, baseDecimals);
        var request = r with { CurrencyCode = currency, ExchangeRate = rate, AmountBase = amountBase };
        var description = r.Description ?? r.SourceNumber;
        var lines = new List<JournalLineRequest>();
        var cheques = new List<ChequeDetails>();
        decimal accountAmount, accountRate;

        if (r.Method == PaymentMethod.Cheque)
        {
            if (r.Cheques is not { Count: > 0 })
            {
                throw ApiException.BadRequest(TreasuryErrorCodes.ChequesRequired);
            }

            if (r.Cheques.Any(c => c.Amount <= 0) || r.Cheques.Sum(c => c.Amount) != r.Amount)
            {
                throw ApiException.BadRequest(TreasuryErrorCodes.ChequeTotal, details: new { amount = r.Amount, cheques = r.Cheques.Sum(c => c.Amount) });
            }

            if (r.PartnerId is null && r.CounterAccountId is null)
            {
                throw ApiException.BadRequest(TreasuryErrorCodes.ChequeCounterpart, "A cheque needs the payer or payee (or the account) a bounce or cancellation goes back to.");
            }

            if (!r.SkipAccessCheck)
            {
                await access.DemandAsync(account, r.Direction, r.Amount, ct);
            }

            var bases = SplitBase(r.Cheques.Select(c => c.Amount).ToList(), amountBase, r.Amount, baseDecimals);
            if (r.Direction == TreasuryDirection.Receipt)
            {
                var notes = await setup.ResolveAsync(r.CompanyId, PostingPurposes.NotesReceivable, ct: ct);
                for (var i = 0; i < r.Cheques.Count; i++)
                {
                    var c = r.Cheques[i];
                    if (string.IsNullOrWhiteSpace(c.Number))
                    {
                        throw ApiException.Validation($"cheques[{i}].number", "REQUIRED");
                    }

                    cheques.Add(c with { Number = c.Number.Trim() });
                    lines.Add(new JournalLineRequest
                    {
                        AccountId = notes, BranchId = r.BranchId, Debit = c.Amount, CurrencyCode = currency, ExchangeRate = rate, DebitBase = bases[i],
                        Description = $"شيك وارد {c.Number} | Cheque in {c.Number}", Reference = c.Number.Trim(),
                    });
                }
            }
            else
            {
                if (account.Kind != TreasuryAccountKind.BankAccount)
                {
                    throw ApiException.BadRequest(TreasuryErrorCodes.WrongAccountKind, "Cheques are drawn on a bank account.");
                }

                if (account.CurrencyCode != currency)
                {
                    throw ApiException.BadRequest(TreasuryErrorCodes.CurrencyMismatch, "A cheque is in its bank account's currency.");
                }

                var notes = await setup.ResolveAsync(r.CompanyId, PostingPurposes.NotesPayable, ct: ct);
                var numbered = await NumberAsync(account, r.Cheques, ct);
                for (var i = 0; i < numbered.Count; i++)
                {
                    var c = numbered[i];
                    cheques.Add(c);
                    lines.Add(new JournalLineRequest
                    {
                        AccountId = notes, BranchId = r.BranchId, Credit = c.Amount, CurrencyCode = currency, ExchangeRate = rate, CreditBase = bases[i],
                        Description = $"شيك صادر {c.Number} | Cheque out {c.Number}", Reference = c.Number,
                    });
                }
            }

            accountAmount = r.Amount;
            accountRate = rate;
        }
        else
        {
            if (r.Cheques is { Count: > 0 })
            {
                throw ApiException.BadRequest(TreasuryErrorCodes.InvalidMethod, "Cheques go with the cheque payment method.");
            }

            if ((r.Method == PaymentMethod.Cash && account.Kind != TreasuryAccountKind.CashBox)
                || (r.Method == PaymentMethod.BankTransfer && account.Kind != TreasuryAccountKind.BankAccount))
            {
                throw ApiException.BadRequest(TreasuryErrorCodes.InvalidMethod, details: new { method = r.Method.ToString(), kind = account.Kind.ToString() });
            }

            (accountAmount, accountRate) = VoucherMath.AccountSide(r.Amount, amountBase, rate, currency, account.CurrencyCode, baseCurrency, r.AccountAmount);
            if (!r.SkipAccessCheck)
            {
                await access.DemandAsync(account, r.Direction, accountAmount, ct, cashPayoutBase: amountBase);
            }

            var receipt = r.Direction == TreasuryDirection.Receipt;
            lines.Add(new JournalLineRequest
            {
                AccountId = account.GlAccountId,
                BranchId = account.BranchId,
                Debit = receipt ? accountAmount : 0,
                Credit = receipt ? 0 : accountAmount,
                CurrencyCode = account.CurrencyCode,
                ExchangeRate = accountRate,
                DebitBase = receipt ? amountBase : null,
                CreditBase = receipt ? null : amountBase,
                Description = description,
                Reference = r.Reference ?? r.SourceNumber,
            });
        }

        return new PreparedTreasuryMovement(request, lines, amountBase, accountAmount, accountRate, cheques);
    }

    public async Task<IReadOnlyList<RecordedCheque>> RecordAsync(IReadOnlyList<PreparedTreasuryMovement> movements, CancellationToken ct = default)
    {
        var recorded = new List<RecordedCheque>();
        var paidFrom = new List<TreasuryAccount>();
        var now = time.GetUtcNow();
        foreach (var m in movements)
        {
            var r = m.Request;
            var account = await db.Accounts.FirstAsync(a => a.Id == r.AccountId, ct);
            db.Movements.Add(new TreasuryMovement
            {
                CompanyId = r.CompanyId, BranchId = r.BranchId, AccountId = account.Id, Direction = r.Direction, Method = r.Method, Date = r.Date,
                SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = TreasuryClock.Trim(r.SourceNumber, 60), Step = r.Step,
                CurrencyCode = r.Method == PaymentMethod.Cheque ? r.CurrencyCode : account.CurrencyCode, Amount = m.AccountAmount, AmountBase = m.AmountBase,
                PartnerId = r.PartnerId, Description = TreasuryClock.Trim(r.Description, 300), CreatedAt = now, CreatedBy = user.UserId,
            });

            if (r.Method != PaymentMethod.Cheque)
            {
                if (r.Direction == TreasuryDirection.Payment)
                {
                    paidFrom.Add(account);
                }

                continue;
            }

            var noteLines = m.Lines.ToList();
            for (var i = 0; i < m.Cheques.Count; i++)
            {
                var c = m.Cheques[i];
                var line = noteLines[i];
                var amountBase = line.DebitBase ?? line.CreditBase ?? 0;
                if (r.Direction == TreasuryDirection.Receipt)
                {
                    var cheque = new IncomingCheque
                    {
                        CompanyId = r.CompanyId, BranchId = r.BranchId, Number = c.Number!, BankName = TreasuryClock.Trim(c.BankName, 200),
                        Drawer = TreasuryClock.Trim(c.Drawer, 200), Endorsement = TreasuryClock.Trim(c.Endorsement, 300), DueDate = c.DueDate, ReceivedOn = r.Date,
                        Amount = c.Amount, CurrencyCode = r.CurrencyCode, ExchangeRate = r.ExchangeRate, AmountBase = amountBase,
                        PartnerId = r.PartnerId, PartnerRole = r.PartnerRole, CounterAccountId = r.CounterAccountId, HoldingAccountId = account.Id,
                        NotesReceivableAccountId = line.AccountId, SourceType = r.SourceType, SourceId = r.SourceId,
                        SourceNumber = TreasuryClock.Trim(r.SourceNumber, 60), Notes = TreasuryClock.Trim(c.Notes, 500),
                    };
                    db.IncomingCheques.Add(cheque);
                    db.ChequeEvents.Add(Event(cheque.Id, TreasuryDirection.Receipt, null, IncomingChequeStatus.InSafe.ToString(), r.Date, account.Id, null, null));
                    recorded.Add(new RecordedCheque(cheque.Id, TreasuryDirection.Receipt, cheque.Number, cheque.DueDate, cheque.Amount, cheque.CurrencyCode));
                }
                else
                {
                    var cheque = new OutgoingCheque
                    {
                        CompanyId = r.CompanyId, BranchId = r.BranchId, BankAccountId = account.Id, ChequeBookId = c.ChequeBookId, Number = c.Number!,
                        Payee = TreasuryClock.Trim(c.Payee, 200), Endorsement = TreasuryClock.Trim(c.Endorsement, 300), DueDate = c.DueDate, IssuedOn = r.Date,
                        Amount = c.Amount, CurrencyCode = r.CurrencyCode, ExchangeRate = r.ExchangeRate, AmountBase = amountBase,
                        PartnerId = r.PartnerId, PartnerRole = r.PartnerRole, CounterAccountId = r.CounterAccountId, NotesPayableAccountId = line.AccountId,
                        SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = TreasuryClock.Trim(r.SourceNumber, 60), Notes = TreasuryClock.Trim(c.Notes, 500),
                    };
                    db.OutgoingCheques.Add(cheque);
                    db.ChequeEvents.Add(Event(cheque.Id, TreasuryDirection.Payment, null, OutgoingChequeStatus.Issued.ToString(), r.Date, account.Id, null, null));
                    recorded.Add(new RecordedCheque(cheque.Id, TreasuryDirection.Payment, cheque.Number, cheque.DueDate, cheque.Amount, cheque.CurrencyCode));
                    if (c.ChequeBookId is { } bookId && await db.ChequeBooks.FirstOrDefaultAsync(b => b.Id == bookId, ct) is { } book
                        && long.TryParse(c.Number, out var number) && number >= book.NextNumber && number <= book.LastNumber)
                    {
                        book.NextNumber = number + 1;
                    }
                }
            }
        }

        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException e) when (e.InnerException is Microsoft.Data.SqlClient.SqlException { Number: 2601 or 2627 })
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ChequeNumberTaken);
        }

        foreach (var account in paidFrom.DistinctBy(a => a.Id))
        {
            await EnsureNotNegativeAsync(account, ct);
        }

        return recorded;
    }

    public async Task<IReadOnlyList<RecordedCheque>> ReverseAsync(string sourceType, Guid sourceId, DateOnly date, CancellationToken ct = default)
    {
        var result = new List<RecordedCheque>();
        var incoming = await db.IncomingCheques.Where(c => c.SourceType == sourceType && c.SourceId == sourceId).ToListAsync(ct);
        var outgoing = await db.OutgoingCheques.Where(c => c.SourceType == sourceType && c.SourceId == sourceId).ToListAsync(ct);
        if (incoming.Any(c => c.Status != IncomingChequeStatus.InSafe) || outgoing.Any(c => c.Status != OutgoingChequeStatus.Issued))
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ChequeInProcess, "A cheque of the document was deposited, collected, cleared or cancelled already.",
                new { cheques = incoming.Where(c => c.Status != IncomingChequeStatus.InSafe).Select(c => c.Number)
                    .Concat(outgoing.Where(c => c.Status != OutgoingChequeStatus.Issued).Select(c => c.Number)) });
        }

        foreach (var c in incoming)
        {
            c.Status = ChequeRules.Next(c.Status, IncomingChequeAction.Cancel);
            c.CancelledOn = date;
            db.ChequeEvents.Add(Event(c.Id, TreasuryDirection.Receipt, nameof(IncomingChequeStatus.InSafe), c.Status.ToString(), date, null, null, "Cancelled document"));
            result.Add(new RecordedCheque(c.Id, TreasuryDirection.Receipt, c.Number, c.DueDate, c.Amount, c.CurrencyCode));
        }

        foreach (var c in outgoing)
        {
            c.Status = ChequeRules.Next(c.Status, OutgoingChequeAction.Cancel);
            c.CancelledOn = date;
            c.CancelReason = "Cancelled document";
            db.ChequeEvents.Add(Event(c.Id, TreasuryDirection.Payment, nameof(OutgoingChequeStatus.Issued), c.Status.ToString(), date, null, null, "Cancelled document"));
            result.Add(new RecordedCheque(c.Id, TreasuryDirection.Payment, c.Number, c.DueDate, c.Amount, c.CurrencyCode));
        }

        var movements = await db.Movements.Where(m => m.SourceType == sourceType && m.SourceId == sourceId && m.ReversedOn == null).ToListAsync(ct);
        foreach (var m in movements)
        {
            m.ReversedOn = date;
        }

        await db.SaveChangesAsync(ct);

        // Cancelling a receipt takes the money back out of the box: it must have it.
        var received = movements.Where(m => m.Direction == TreasuryDirection.Receipt && m.Method != PaymentMethod.Cheque).Select(m => m.AccountId).Distinct().ToList();
        foreach (var account in await db.Accounts.Where(a => received.Contains(a.Id)).ToListAsync(ct))
        {
            await EnsureNotNegativeAsync(account, ct);
        }

        return result;
    }

    /// <summary>Refuses a posting that leaves a cash box (or a bank without overdraft) below zero (the ledger already holds the posting).</summary>
    public async Task EnsureNotNegativeAsync(TreasuryAccount account, CancellationToken ct)
    {
        if (account.AllowNegativeBalance)
        {
            return;
        }

        var balance = await TreasuryBalances.OfAsync(ledger, rates, account, null, ct);
        if (balance.Balance < 0)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.InsufficientBalance, details: new { accountId = account.Id, account = account.Code, balance = balance.Balance + 0m });
        }
    }

    /// <summary>The account with an update lock held to commit, so two payments from one box run one after the other.</summary>
    public async Task<TreasuryAccount> LockAsync(Guid accountId, CancellationToken ct) =>
        await db.Accounts.FromSqlInterpolated($"SELECT *, [PeriodStart], [PeriodEnd] FROM [tr].[Accounts] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {accountId}").FirstOrDefaultAsync(ct)
        ?? throw ApiException.NotFound(TreasuryErrorCodes.AccountNotFound);

    public ChequeEvent Event(Guid chequeId, TreasuryDirection direction, string? from, string to, DateOnly date, Guid? accountId, Guid? entryId, string? reason) => new()
    {
        ChequeId = chequeId, Direction = direction, FromStatus = from, ToStatus = to, Date = date, AccountId = accountId, JournalEntryId = entryId,
        Reason = TreasuryClock.Trim(reason, 500), CreatedAt = time.GetUtcNow(), CreatedBy = user.UserId,
    };

    /// <summary>Gives each outgoing cheque its number: the one written (unused, inside its book when a book is named), or the book's next free leaf.</summary>
    private async Task<List<ChequeDetails>> NumberAsync(TreasuryAccount bank, IReadOnlyList<ChequeDetails> cheques, CancellationToken ct)
    {
        var result = new List<ChequeDetails>();
        var taken = new HashSet<string>(StringComparer.Ordinal);
        foreach (var c in cheques)
        {
            ChequeBook? book = null;
            if (c.ChequeBookId is { } bookId)
            {
                book = await db.ChequeBooks.FromSqlInterpolated($"SELECT *, [PeriodStart], [PeriodEnd] FROM [tr].[ChequeBooks] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {bookId}")
                           .FirstOrDefaultAsync(ct);
                if (book is null || book.BankAccountId != bank.Id)
                {
                    throw ApiException.NotFound(TreasuryErrorCodes.ChequeBookNotFound);
                }
            }

            string number;
            if (!string.IsNullOrWhiteSpace(c.Number))
            {
                number = ArabicText.Normalize(c.Number).Trim();
                if (book is not null && (!long.TryParse(number, out var n) || n < book.FirstNumber || n > book.LastNumber))
                {
                    throw ApiException.BadRequest(TreasuryErrorCodes.ChequeNumberOutOfRange, details: new { number, book = book.Code });
                }
            }
            else
            {
                book ??= await db.ChequeBooks
                    .FromSqlInterpolated($"SELECT *, [PeriodStart], [PeriodEnd] FROM [tr].[ChequeBooks] WITH (UPDLOCK, ROWLOCK) WHERE [BankAccountId] = {bank.Id} AND [IsActive] = 1 AND [NextNumber] <= [LastNumber]")
                    .OrderBy(b => b.FirstNumber).FirstOrDefaultAsync(ct)
                    ?? throw ApiException.Conflict(TreasuryErrorCodes.ChequeBookExhausted, "The bank account has no cheque book with free leaves.");
                number = await NextFreeLeafAsync(book, taken, ct);
            }

            if (!taken.Add(number) || await db.OutgoingCheques.AnyAsync(o => o.BankAccountId == bank.Id && o.Number == number, ct))
            {
                throw ApiException.Conflict(TreasuryErrorCodes.ChequeNumberTaken, details: new { number });
            }

            result.Add(c with { Number = number, ChequeBookId = book?.Id ?? c.ChequeBookId });
        }

        return result;
    }

    private async Task<string> NextFreeLeafAsync(ChequeBook book, HashSet<string> taken, CancellationToken ct)
    {
        for (var n = book.NextNumber; n <= book.LastNumber; n++)
        {
            var number = book.Format(n);
            if (!taken.Contains(number) && !await db.OutgoingCheques.AnyAsync(o => o.BankAccountId == book.BankAccountId && o.Number == number, ct))
            {
                return number;
            }
        }

        throw ApiException.Conflict(TreasuryErrorCodes.ChequeBookExhausted, details: new { book = book.Code });
    }

    /// <summary>Splits a base amount over cheques in proportion, the last one taking the rounding, so the lines add up to it exactly.</summary>
    internal static List<decimal> SplitBase(IReadOnlyList<decimal> amounts, decimal totalBase, decimal total, int decimals)
    {
        var result = new List<decimal>(amounts.Count);
        var left = totalBase;
        for (var i = 0; i < amounts.Count; i++)
        {
            var share = i == amounts.Count - 1 ? left : Math.Round(totalBase * amounts[i] / total, decimals, MidpointRounding.AwayFromZero);
            result.Add(share);
            left -= share;
        }

        return result;
    }
}

/// <summary>Tax codes on voucher and custody lines (drafts included) keep the code from being deleted (P8).</summary>
internal sealed class TreasuryTaxReferences(TreasuryDbContext db) : Makhazin.Modules.Tax.Contracts.ITaxReferenceChecker
{
    public async Task<bool> UsesTaxCodeAsync(Guid taxCodeId, CancellationToken ct = default) =>
        await db.VoucherLines.AnyAsync(l => l.TaxCodeId == taxCodeId, ct) || await db.CustodySettlementLines.AnyAsync(l => l.TaxCodeId == taxCodeId, ct);

    public Task<bool> UsesTaxCategoryAsync(Guid taxCategoryId, CancellationToken ct = default) => Task.FromResult(false);
}
