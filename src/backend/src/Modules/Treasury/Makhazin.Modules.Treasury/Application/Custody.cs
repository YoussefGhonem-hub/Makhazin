using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>
/// The custody subledger (SPEC §8.4 "عهد الموظفين"): advances add, settlements and returned cash take off, per custodian and
/// currency. The employee-custody account holds the sum. A custody never goes below zero.
/// </summary>
public sealed class CustodyLedger(TreasuryDbContext db, ICurrentUser user, TimeProvider time)
{
    /// <summary>What is open for a custodian in a currency at <paramref name="asOf"/> (null: everything).</summary>
    public async Task<decimal> BalanceAsync(Guid custodianId, string currency, DateOnly? asOf, CancellationToken ct)
    {
        var entries = db.CustodyEntries.AsNoTracking().Where(e => e.CustodianId == custodianId && e.CurrencyCode == currency);
        if (asOf is { } date)
        {
            entries = entries.Where(e => e.Date <= date);
        }

        return await entries.SumAsync(e => (decimal?)e.Amount, ct) ?? 0m;
    }

    /// <summary>Locks the custodian for the transaction, so two settlements of one custody run one after the other.</summary>
    public async Task<Custodian> LockAsync(Guid custodianId, CancellationToken ct) =>
        await db.Custodians.FromSqlInterpolated($"SELECT *, [PeriodStart], [PeriodEnd] FROM [tr].[Custodians] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {custodianId}").FirstOrDefaultAsync(ct)
        ?? throw ApiException.NotFound(TreasuryErrorCodes.CustodianNotFound);

    public async Task AddAsync(Guid companyId, Guid branchId, Guid custodianId, string currency, decimal rate, decimal amount, decimal amountBase, DateOnly date,
        string sourceType, Guid sourceId, string? sourceNumber, string? description, Guid? reversalOfId, CancellationToken ct)
    {
        await LockAsync(custodianId, ct);
        var open = await BalanceAsync(custodianId, currency, null, ct) + PendingAmount(custodianId, currency);
        if (open + amount < 0)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.CustodyExceeded, details: new { open, amount = -amount });
        }

        db.CustodyEntries.Add(new CustodyEntry
        {
            CompanyId = companyId, BranchId = branchId, CustodianId = custodianId, CurrencyCode = currency, ExchangeRate = rate, Amount = amount, AmountBase = amountBase,
            Date = date, SourceType = sourceType, SourceId = sourceId, SourceNumber = TreasuryClock.Trim(sourceNumber, 60), Description = TreasuryClock.Trim(description, 300),
            ReversalOfId = reversalOfId, CreatedAt = time.GetUtcNow(), CreatedBy = user.UserId,
        });
    }

    /// <summary>Mirrors a cancelled source's custody entries.</summary>
    public async Task ReverseAsync(string sourceType, Guid sourceId, DateOnly date, string reversalType, Guid reversalId, string? reversalNumber, CancellationToken ct)
    {
        var originals = await db.CustodyEntries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId && e.ReversalOfId == null).ToListAsync(ct);
        foreach (var e in originals)
        {
            await AddAsync(e.CompanyId, e.BranchId, e.CustodianId, e.CurrencyCode, e.ExchangeRate, -e.Amount, -e.AmountBase, date, reversalType, reversalId,
                reversalNumber, $"إلغاء {e.SourceNumber} | Reversal of {e.SourceNumber}", e.Id, ct);
        }
    }

    /// <summary>Entries added in this unit of work but not saved yet.</summary>
    private decimal PendingAmount(Guid custodianId, string currency) =>
        db.ChangeTracker.Entries<CustodyEntry>().Where(e => e.State == EntityState.Added && e.Entity.CustodianId == custodianId && e.Entity.CurrencyCode == currency)
            .Sum(e => e.Entity.Amount);
}

/// <summary>An expense of a custody settlement; with a tax code (P8) its tax comes from the code or from the supplier's receipt (<paramref name="TaxAmount"/>).</summary>
public sealed record SaveCustodyLine(decimal Amount, Guid? ExpenseCategoryId = null, Guid? AccountId = null, Guid? CostCenterId = null, string? Description = null,
    string? SupplierName = null, string? InvoiceNumber = null, Guid? TaxCodeId = null, decimal? TaxAmount = null, bool AmountIncludesTax = false);

/// <summary>
/// A custody settlement draft. With <paramref name="CloseCustody"/> the returned or reimbursed cash is worked out so the custody
/// closes (<see cref="CustodyMath.Close"/>); otherwise <paramref name="ReturnedAmount"/> and <paramref name="ReimbursedAmount"/> are taken as given.
/// </summary>
public sealed record SaveCustodySettlementRequest(
    DateOnly DocumentDate,
    Guid CustodianId,
    IReadOnlyList<SaveCustodyLine> Lines,
    Guid? TreasuryAccountId = null,
    decimal ReturnedAmount = 0,
    decimal ReimbursedAmount = 0,
    bool CloseCustody = false,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    Guid? BranchId = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

/// <summary>Custody settlement drafts (<c>tr.custodySettlement</c>).</summary>
public sealed class CustodySettlementService(
    TreasuryDbContext db,
    TreasuryAccess access,
    IExchangeRates rates,
    IGeneralLedger ledger,
    IOrganizationDirectory organization,
    ITaxEngine taxes)
{
    public async Task ApplyAsync(CustodySettlement settlement, SaveCustodySettlementRequest r, CancellationToken ct)
    {
        var custodian = await db.Custodians.AsNoTracking().FirstOrDefaultAsync(c => c.Id == r.CustodianId && c.IsActive, ct)
                        ?? throw ApiException.Validation("custodianId", TreasuryErrorCodes.CustodianNotFound);
        var branchId = r.BranchId ?? custodian.BranchId ?? (await organization.ListBranchesAsync(ct)).FirstOrDefault(b => b.CompanyId == custodian.CompanyId)?.Id
            ?? throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        var branch = await organization.FindBranchAsync(branchId, ct);
        if (branch is null || branch.CompanyId != custodian.CompanyId)
        {
            throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        }

        await access.EnsureBranchAsync(branch.Id, ct);
        var baseCurrency = await rates.BaseCurrencyAsync(custodian.CompanyId, ct);
        var currency = (r.CurrencyCode ?? baseCurrency).Trim().ToUpperInvariant();
        await rates.DecimalsAsync(currency, ct);
        var rate = currency == baseCurrency ? 1m : r.ExchangeRate is > 0 ? r.ExchangeRate.Value : await rates.GetRateAsync(custodian.CompanyId, currency, r.DocumentDate, ct);
        if (r.Lines.Count > 200)
        {
            throw ApiException.Validation("lines", "TOO_MANY");
        }

        settlement.CompanyId = custodian.CompanyId;
        settlement.BranchId = branch.Id;
        settlement.DocumentDate = r.DocumentDate;
        settlement.CustodianId = custodian.Id;
        settlement.CurrencyCode = currency;
        settlement.ExchangeRate = rate;
        settlement.Description = TreasuryClock.Trim(r.Description, 500);
        settlement.Reference = TreasuryClock.Trim(r.Reference, 100);
        settlement.Notes = TreasuryClock.Trim(r.Notes, 2000);

        db.CustodySettlementLines.RemoveRange(settlement.Lines);
        settlement.Lines = [];
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var l = r.Lines[i];
            if (l.Amount <= 0)
            {
                throw ApiException.Validation($"lines[{i}].amount", "MUST_BE_POSITIVE");
            }

            var line = new CustodySettlementLine
            {
                DocumentId = settlement.Id, LineNo = i + 1, Amount = l.Amount, CostCenterId = l.CostCenterId, Description = TreasuryClock.Trim(l.Description, 300),
                SupplierName = TreasuryClock.Trim(l.SupplierName, 200), InvoiceNumber = TreasuryClock.Trim(l.InvoiceNumber, 60),
            };
            if (l.ExpenseCategoryId is { } categoryId)
            {
                var category = await db.ExpenseCategories.AsNoTracking().FirstOrDefaultAsync(c => c.Id == categoryId && c.CompanyId == custodian.CompanyId && c.IsActive, ct)
                               ?? throw ApiException.Validation($"lines[{i}].expenseCategoryId", TreasuryErrorCodes.CategoryNotFound);
                line.ExpenseCategoryId = category.Id;
                line.AccountId = category.AccountId;
                line.CostCenterId ??= category.CostCenterId;
            }
            else
            {
                var account = l.AccountId is { } id ? await ledger.FindAccountAsync(id, ct) : null;
                if (account is null || account.CompanyId != custodian.CompanyId || account.IsGroup || !account.IsActive || account.IsControl)
                {
                    throw ApiException.Validation($"lines[{i}].accountId", AccountingErrorCodes.AccountNotFound);
                }

                line.AccountId = account.Id;
            }

            if (l.TaxCodeId is { } codeId)
            {
                // P8: the expense's input VAT, from its code or the supplier's receipt; an inclusive amount is split into net and tax.
                var taxResult = await taxes.CalculateAsync(new TaxDocumentRequest
                {
                    CompanyId = settlement.CompanyId, BranchId = settlement.BranchId, Date = settlement.DocumentDate, Direction = TaxDirection.Input, CurrencyCode = currency,
                    PricesIncludeTax = l.AmountIncludesTax, UseCompanyDefaultCategory = false, ApplyWithholding = false, CheckOverridePermission = false,
                    Lines =
                    [
                        new TaxLineRequest
                        {
                            UnitPrice = l.Amount, TaxCodeIds = [codeId],
                            Supply = TaxSupplyKind.Services,
                        },
                    ],
                }, ct);
                var tax = taxResult.Lines[0].Taxes.SingleOrDefault();
                if (tax is null || !TaxKinds.IsVatLike(tax.Code.Kind))
                {
                    throw ApiException.BadRequest(TaxErrorCodes.CodeNotAllowed, details: new { field = $"lines[{i}].taxCodeId", code = tax?.Code.Code });
                }

                var taxAmount = VoucherTax.Given(taxResult, tax, l.TaxAmount, $"lines[{i}].taxAmount");
                line.TaxCodeId = codeId;
                line.TaxAmount = taxAmount;
                line.Amount = l.AmountIncludesTax ? l.Amount - taxAmount : l.Amount;
                if (line.Amount <= 0)
                {
                    throw ApiException.Validation($"lines[{i}].amount", "MUST_BE_POSITIVE");
                }
            }
            else if (l.TaxAmount is > 0)
            {
                throw ApiException.Validation($"lines[{i}].taxCodeId", "REQUIRED");
            }

            settlement.Lines.Add(line);
            db.CustodySettlementLines.Add(line);
        }

        settlement.ExpensesTotal = settlement.Lines.Sum(l => l.Total);
        var open = await db.CustodyEntries.AsNoTracking().Where(e => e.CustodianId == custodian.Id && e.CurrencyCode == currency).SumAsync(e => (decimal?)e.Amount, ct) ?? 0m;
        var (returned, reimbursed) = r.CloseCustody ? CustodyMath.Close(open, settlement.ExpensesTotal) : (r.ReturnedAmount, r.ReimbursedAmount);
        var result = CustodyMath.Settle(open, settlement.ExpensesTotal, returned, reimbursed);
        settlement.ReturnedAmount = result.Returned;
        settlement.ReimbursedAmount = result.Reimbursed;
        settlement.CustodyAmount = result.CustodyCredit;
        settlement.OpenBefore = open;
        if (result.Returned > 0 || result.Reimbursed > 0)
        {
            var box = await access.RequireVisibleAsync(r.TreasuryAccountId ?? throw ApiException.Validation("treasuryAccountId", "REQUIRED"), ct);
            if (box.CompanyId != custodian.CompanyId || box.CurrencyCode != currency)
            {
                throw ApiException.Validation("treasuryAccountId", TreasuryErrorCodes.CurrencyMismatch);
            }

            settlement.TreasuryAccountId = box.Id;
        }
        else
        {
            settlement.TreasuryAccountId = r.TreasuryAccountId;
        }
    }
}

/// <summary>
/// Posting a custody settlement: debit the expenses (and the box for cash given back), credit the employee-custody account (and
/// the box for a reimbursement). The custody is checked again at posting, under a lock, against what is open then.
/// </summary>
internal sealed class CustodySettlementStore(
    TreasuryDbContext db,
    TreasuryPostingService postings,
    CustodyLedger custody,
    IJournalPoster poster,
    IPostingSetup setup,
    IExchangeRates rates,
    ITaxLedger taxLedger,
    ITaxCodes taxCodes) : IDocumentStore
{
    public string TypeKey => TreasuryDocumentTypes.CustodySettlement;

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var settlement = await db.FindForUpdateAsync<CustodySettlement>(id, ct);
        if (settlement is not null)
        {
            await db.Entry(settlement).Collection(s => s.Lines).LoadAsync(ct);
        }

        return settlement;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.CustodySettlements.AsNoTracking().Where(s => ids.Contains(s.Id))
            .Select(s => new DocumentSummary(s.Id, s.TypeKey, s.Number, s.DraftReference, s.Status, s.DocumentDate, s.BranchId, s.CustodyAmount))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var s = (CustodySettlement)document;
        return new Dictionary<string, decimal> { ["amount"] = s.ExpensesTotal, ["reimbursed"] = s.ReimbursedAmount };
    }

    public async Task OnPostingAsync(Document document, CancellationToken ct)
    {
        var s = (CustodySettlement)document;
        if (s.ReversalOfId is { } originalId)
        {
            var original = await db.CustodySettlements.AsNoTracking().FirstAsync(x => x.Id == originalId, ct);
            var description = $"إلغاء {original.Number} | Reversal of {original.Number}";
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = TypeKey, SourceId = original.Id, Date = s.DocumentDate, ReversalSourceType = TypeKey, ReversalSourceId = s.Id,
                ReversalSourceNumber = s.Number, Description = description,
            }, ct);
            await custody.ReverseAsync(TypeKey, original.Id, s.DocumentDate, TypeKey, s.Id, s.Number, ct);
            await postings.ReverseAsync(TypeKey, original.Id, s.DocumentDate, ct);
            await taxLedger.ReverseAsync(new TaxReversalRequest
            {
                SourceType = TypeKey, SourceId = original.Id, Date = s.DocumentDate, ReversalSourceType = TypeKey, ReversalSourceId = s.Id, ReversalSourceNumber = s.Number,
            }, ct);
            return;
        }

        var custodian = await custody.LockAsync(s.CustodianId, ct);
        var open = await custody.BalanceAsync(s.CustodianId, s.CurrencyCode, null, ct);
        var result = CustodyMath.Settle(open, s.Lines.Sum(l => l.Total), s.ReturnedAmount, s.ReimbursedAmount);
        var baseCurrency = await rates.BaseCurrencyAsync(s.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var rate = s.CurrencyCode == baseCurrency ? 1m : s.ExchangeRate;
        decimal Base(decimal amount) => FxMath.ToBase(amount, rate, baseDecimals);

        // P8: each taxed expense is a line of the tax register (with its supplier and receipt number); a tax that is not recoverable stays in the expense.
        var tax = await VoucherTax.PrepareAsync(taxLedger, taxCodes,
            s.Lines.Where(l => l.TaxCodeId is not null).OrderBy(l => l.LineNo)
                .Select(l => (l.Id, Code: l.TaxCodeId!.Value, l.Amount, l.TaxAmount, l.Description ?? s.Description, Supply: (TaxSupplyKind?)TaxSupplyKind.Services,
                    Party: l.SupplierName, Reference: l.InvoiceNumber))
                .ToList(),
            s.CompanyId, s.BranchId, TaxDirection.Input, TypeKey, s.Id, s.Number, s.DocumentDate, s.CurrencyCode, rate, custodian.NameAr, s.Reference, ct);
        var lines = new List<JournalLineRequest>();
        foreach (var l in s.Lines.OrderBy(l => l.LineNo))
        {
            var entry = tax?.Entries.FirstOrDefault(e => e.Line.LineKey == l.Id.ToString());
            var amount = l.Amount + (entry is { JournalLine: null } ? l.TaxAmount : 0);
            lines.Add(new JournalLineRequest
            {
                AccountId = l.AccountId, BranchId = s.BranchId, Debit = amount, CurrencyCode = s.CurrencyCode, ExchangeRate = rate, DebitBase = Base(amount),
                CostCenterId = l.CostCenterId, Description = l.Description ?? s.Description, Reference = l.InvoiceNumber ?? custodian.Code,
            });
            if (entry?.JournalLine is { } taxLine)
            {
                lines.Add(taxLine);
            }
        }

        var expensesBase = lines.Sum(l => l.DebitBase ?? 0);
        var custodyBase = expensesBase + Base(result.Returned) - Base(result.Reimbursed);
        lines.Add(new JournalLineRequest
        {
            AccountId = await setup.ResolveAsync(s.CompanyId, PostingPurposes.EmployeeCustody, ct: ct), BranchId = s.BranchId, Credit = result.CustodyCredit,
            CurrencyCode = s.CurrencyCode, ExchangeRate = rate, CreditBase = custodyBase,
            Description = $"تسوية عهدة {custodian.NameAr} | Custody settlement {custodian.NameEn}", Reference = custodian.Code,
        });

        PreparedTreasuryMovement? movement = null;
        if (result.Returned > 0 || result.Reimbursed > 0)
        {
            var returned = result.Returned > 0;
            movement = await postings.PrepareAsync(new TreasuryMovementRequest
            {
                AccountId = s.TreasuryAccountId!.Value, Direction = returned ? TreasuryDirection.Receipt : TreasuryDirection.Payment, Method = PaymentMethod.Cash,
                CompanyId = s.CompanyId, BranchId = s.BranchId, Date = s.DocumentDate, SourceType = TypeKey, SourceId = s.Id, SourceNumber = s.Number,
                CurrencyCode = s.CurrencyCode, ExchangeRate = rate, Amount = returned ? result.Returned : result.Reimbursed,
                AmountBase = Base(returned ? result.Returned : result.Reimbursed), Description = $"عهدة {custodian.NameAr} | Custody {custodian.NameEn}",
            }, ct);
            lines.AddRange(movement.Lines);
        }

        s.OpenBefore = open;
        s.CustodyAmount = result.CustodyCredit;
        s.ExpensesTotal = result.Expenses;
        await poster.PostAsync(new JournalRequest
        {
            CompanyId = s.CompanyId, Date = s.DocumentDate, SourceType = TypeKey, SourceId = s.Id, SourceNumber = s.Number,
            Description = s.Description ?? $"تسوية عهدة {custodian.NameAr} | Custody settlement {custodian.NameEn}", Reference = s.Reference,
            CurrencyCode = s.CurrencyCode, ExchangeRate = rate, Origin = JournalOrigin.System, Lines = lines,
        }, ct);
        if (movement is not null)
        {
            await postings.RecordAsync([movement], ct);
        }

        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        await custody.AddAsync(s.CompanyId, s.BranchId, s.CustodianId, s.CurrencyCode, rate, -result.CustodyCredit, -custodyBase, s.DocumentDate, TypeKey, s.Id,
            s.Number, s.Description, null, ct);
    }

    public Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (CustodySettlement)original;
        var reversal = new CustodySettlement
        {
            TypeKey = TypeKey, CustodianId = source.CustodianId, TreasuryAccountId = source.TreasuryAccountId, ExpensesTotal = source.ExpensesTotal,
            ReturnedAmount = source.ReturnedAmount, ReimbursedAmount = source.ReimbursedAmount, CustodyAmount = source.CustodyAmount,
            Description = $"إلغاء {source.Number} | Reversal of {source.Number}",
        };
        db.CustodySettlements.Add(reversal);
        return Task.FromResult<Document>(reversal);
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.CustodySettlements.Remove((CustodySettlement)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
