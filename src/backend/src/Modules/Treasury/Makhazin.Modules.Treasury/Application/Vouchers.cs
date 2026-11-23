using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Application;

/// <summary>
/// Voucher drafts (receipts, payments, expenses): the treasury account the user may use, the currency and its stored rate
/// (rule R7), the lines and their counterparts, the allocations to open items, and the cheques. A draft is checked like a
/// posting, so what is saved can be posted.
/// </summary>
public sealed class VoucherService(
    TreasuryDbContext db,
    TreasuryAccess access,
    IExchangeRates rates,
    IGeneralLedger ledger,
    IPartnerDirectory partners,
    IPartnerLedger partnerLedger,
    IOrganizationDirectory organization,
    ITaxEngine taxes)
{
    public static readonly string[] Types = [TreasuryDocumentTypes.Receipt, TreasuryDocumentTypes.Payment, TreasuryDocumentTypes.Expense];

    public async Task ApplyAsync(Voucher voucher, VoucherDraftRequest r, CancellationToken ct)
    {
        if (!Types.Contains(r.TypeKey))
        {
            throw ApiException.NotFound(CoreErrorCodes.UnknownDocumentType);
        }

        voucher.TypeKey = r.TypeKey;
        var direction = voucher.Direction;
        var account = await access.RequireVisibleAsync(r.TreasuryAccountId, ct);
        if (!account.IsActive)
        {
            throw ApiException.Validation("treasuryAccountId", TreasuryErrorCodes.AccountInactive);
        }

        var branch = await organization.FindBranchAsync(r.BranchId ?? account.BranchId, ct);
        if (branch is null || branch.CompanyId != account.CompanyId)
        {
            throw ApiException.Validation("branchId", OrganizationErrorCodes.BranchNotFound);
        }

        await access.EnsureBranchAsync(branch.Id, ct);
        var baseCurrency = await rates.BaseCurrencyAsync(account.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var currency = (r.CurrencyCode ?? account.CurrencyCode).Trim().ToUpperInvariant();
        await rates.DecimalsAsync(currency, ct);
        var rate = currency == baseCurrency ? 1m : r.ExchangeRate is > 0 ? r.ExchangeRate.Value : await rates.GetRateAsync(account.CompanyId, currency, r.Date, ct);
        var method = r.Method ?? (account.Kind == TreasuryAccountKind.CashBox ? PaymentMethod.Cash : PaymentMethod.BankTransfer);

        if (r.Lines is not { Count: > 0 } || r.Lines.Count > 200)
        {
            throw ApiException.Validation("lines", "REQUIRED");
        }

        if (method == PaymentMethod.Cash && account.Kind != TreasuryAccountKind.CashBox
            || method == PaymentMethod.BankTransfer && account.Kind != TreasuryAccountKind.BankAccount
            || method == PaymentMethod.Cheque && direction == TreasuryDirection.Payment && account.Kind != TreasuryAccountKind.BankAccount)
        {
            throw ApiException.Validation("method", TreasuryErrorCodes.InvalidMethod);
        }

        if (method == PaymentMethod.Cheque && direction == TreasuryDirection.Payment && currency != account.CurrencyCode)
        {
            throw ApiException.Validation("currencyCode", TreasuryErrorCodes.CurrencyMismatch);
        }

        voucher.CompanyId = account.CompanyId;
        voucher.BranchId = branch.Id;
        voucher.DocumentDate = r.Date;
        voucher.TreasuryAccountId = account.Id;
        voucher.Method = method;
        voucher.CurrencyCode = currency;
        voucher.ExchangeRate = rate;
        voucher.AccountCurrencyCode = account.CurrencyCode;
        voucher.Description = TreasuryClock.Trim(r.Description, 500);
        voucher.Reference = TreasuryClock.Trim(r.Reference, 100);
        voucher.Notes = TreasuryClock.Trim(r.Notes, 2000);
        voucher.SourceType = TreasuryClock.Trim(r.SourceType, 60);
        voucher.SourceId = r.SourceId;
        voucher.SourceNumber = TreasuryClock.Trim(r.SourceNumber, 60);

        foreach (var line in voucher.Lines)
        {
            db.VoucherAllocations.RemoveRange(line.Allocations);
        }

        db.VoucherLines.RemoveRange(voucher.Lines);
        db.VoucherCheques.RemoveRange(voucher.Cheques);
        voucher.Lines = [];
        voucher.Cheques = [];

        string? partyName = null;
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var line = await LineAsync(voucher, r.Lines[i], i, direction, baseCurrency, ct);
            partyName ??= line.Name;
            voucher.Lines.Add(line.Line);
            db.VoucherLines.Add(line.Line);
        }

        if (method == PaymentMethod.Cheque)
        {
            CheckChequeCounterpart(voucher);
            if (r.Cheques is not { Count: > 0 })
            {
                throw ApiException.Validation("cheques", TreasuryErrorCodes.ChequesRequired);
            }

            for (var i = 0; i < r.Cheques.Count; i++)
            {
                var c = r.Cheques[i];
                if (c.Amount <= 0)
                {
                    throw ApiException.Validation($"cheques[{i}].amount", "MUST_BE_POSITIVE");
                }

                if (direction == TreasuryDirection.Receipt && string.IsNullOrWhiteSpace(c.Number))
                {
                    throw ApiException.Validation($"cheques[{i}].number", "REQUIRED");
                }

                if (c.ChequeBookId is { } bookId && !await db.ChequeBooks.AnyAsync(b => b.Id == bookId && b.BankAccountId == account.Id, ct))
                {
                    throw ApiException.Validation($"cheques[{i}].chequeBookId", TreasuryErrorCodes.ChequeBookNotFound);
                }

                var cheque = new VoucherCheque
                {
                    DocumentId = voucher.Id, Number = TreasuryClock.Trim(c.Number, 30), DueDate = c.DueDate, Amount = c.Amount,
                    BankName = TreasuryClock.Trim(c.BankName, 200), Drawer = TreasuryClock.Trim(c.Drawer, 200), Payee = TreasuryClock.Trim(c.Payee, 200),
                    Endorsement = TreasuryClock.Trim(c.Endorsement, 300), ChequeBookId = c.ChequeBookId, Notes = TreasuryClock.Trim(c.Notes, 300),
                };
                voucher.Cheques.Add(cheque);
                db.VoucherCheques.Add(cheque);
            }
        }
        else if (r.Cheques is { Count: > 0 })
        {
            throw ApiException.Validation("cheques", TreasuryErrorCodes.InvalidMethod);
        }

        voucher.Renumber();
        voucher.Amount = voucher.Lines.Sum(l => l.Total);
        voucher.AmountBase = voucher.Lines.Sum(l => FxMath.ToBase(l.Amount, rate, baseDecimals) + FxMath.ToBase(l.TaxAmount, rate, baseDecimals));
        if (voucher.Cheques.Count > 0 && voucher.Cheques.Sum(c => c.Amount) != voucher.Amount)
        {
            throw ApiException.Validation("cheques", TreasuryErrorCodes.ChequeTotal);
        }

        if (method == PaymentMethod.Cheque)
        {
            voucher.AccountAmount = voucher.Amount;
            voucher.AccountRate = rate;
        }
        else
        {
            (voucher.AccountAmount, voucher.AccountRate) = VoucherMath.AccountSide(voucher.Amount, voucher.AmountBase, rate, currency, account.CurrencyCode, baseCurrency,
                r.AccountAmount);
        }

        voucher.PartyName = TreasuryClock.Trim(r.PartyName, 200) ?? partyName;
    }

    private sealed record BuiltLine(VoucherLine Line, string? Name);

    private async Task<BuiltLine> LineAsync(Voucher voucher, VoucherLineDraft d, int index, TreasuryDirection direction, string baseCurrency, CancellationToken ct)
    {
        string Field(string name) => $"lines[{index}].{name}";
        if (d.Amount <= 0)
        {
            throw ApiException.Validation(Field("amount"), "MUST_BE_POSITIVE");
        }

        if (voucher.TypeKey == TreasuryDocumentTypes.Expense && d.Kind != VoucherLineKind.Expense)
        {
            throw ApiException.Validation(Field("kind"), TreasuryErrorCodes.InvalidLine);
        }

        if (d.Kind != VoucherLineKind.Partner && (d.Allocations is { Count: > 0 } || d.AutoApply || d.IsAdvance))
        {
            throw ApiException.Validation(Field("allocations"), TreasuryErrorCodes.InvalidAllocation);
        }

        var line = new VoucherLine
        {
            DocumentId = voucher.Id, Kind = d.Kind, Amount = d.Amount, CostCenterId = d.CostCenterId, Description = TreasuryClock.Trim(d.Description, 300),
        };
        string? name = null;
        switch (d.Kind)
        {
            case VoucherLineKind.Partner:
            {
                if (d.PartnerId is not { } partnerId || d.Role is not { } role)
                {
                    throw ApiException.Validation(Field("partnerId"), "REQUIRED");
                }

                var partner = await partners.FindAsync(partnerId, ct) ?? throw ApiException.Validation(Field("partnerId"), PartnersErrorCodes.PartnerNotFound);
                if (!partner.Has(role))
                {
                    throw ApiException.Validation(Field("role"), PartnersErrorCodes.RoleMissing);
                }

                var kind = EntryKind(direction, role, d.IsAdvance) ?? throw ApiException.Validation(Field("isAdvance"), TreasuryErrorCodes.InvalidLine);
                line.PartnerId = partnerId;
                line.PartnerRole = role;
                line.EntryKind = kind;
                line.AutoApply = d.AutoApply && d.Allocations is not { Count: > 0 };
                name = partner.NameAr;
                if (d.Allocations is { Count: > 0 } allocations)
                {
                    await AllocateAsync(voucher, line, allocations, direction, Field("allocations"), ct);
                }

                break;
            }

            case VoucherLineKind.Account:
            {
                var account = d.AccountId is { } id ? await ledger.FindAccountAsync(id, ct) : null;
                if (account is null || account.CompanyId != voucher.CompanyId || account.IsGroup || !account.IsActive)
                {
                    throw ApiException.Validation(Field("accountId"), AccountingErrorCodes.AccountNotFound);
                }

                if (account.IsControl)
                {
                    // Receivables, payables, notes and custody take their postings from their own documents (partner, cheque and custody lines).
                    throw ApiException.Validation(Field("accountId"), AccountingErrorCodes.ControlAccount);
                }

                if (account.CurrencyCode is { } fixedCurrency && fixedCurrency != voucher.CurrencyCode)
                {
                    throw ApiException.Validation(Field("accountId"), AccountingErrorCodes.AccountCurrencyMismatch);
                }

                line.AccountId = account.Id;
                break;
            }

            case VoucherLineKind.Expense:
            {
                var category = d.ExpenseCategoryId is { } id
                    ? await db.ExpenseCategories.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id && c.CompanyId == voucher.CompanyId && c.IsActive, ct)
                    : null;
                if (category is null)
                {
                    throw ApiException.Validation(Field("expenseCategoryId"), TreasuryErrorCodes.CategoryNotFound);
                }

                line.ExpenseCategoryId = category.Id;
                line.AccountId = category.AccountId;
                line.CostCenterId ??= category.CostCenterId;
                break;
            }

            case VoucherLineKind.Custody:
            {
                var custodian = d.CustodianId is { } id
                    ? await db.Custodians.AsNoTracking().FirstOrDefaultAsync(c => c.Id == id && c.CompanyId == voucher.CompanyId && c.IsActive, ct)
                    : null;
                if (custodian is null)
                {
                    throw ApiException.Validation(Field("custodianId"), TreasuryErrorCodes.CustodianNotFound);
                }

                line.CustodianId = custodian.Id;
                name = custodian.NameAr;
                break;
            }

            default:
                throw ApiException.Validation(Field("kind"), TreasuryErrorCodes.InvalidLine);
        }

        if (d.TaxCodeId is not null || d.TaxAmount is > 0 || d.AmountIncludesTax)
        {
            await TaxAsync(voucher, line, d, direction, Field, ct);
        }

        return new BuiltLine(line, name);
    }

    /// <summary>
    /// The tax of an account or expense line (P8), from its code through the tax engine (the company country's rounding), or the amount
    /// on the vendor's receipt. A tax-inclusive amount is split so that net + tax is what was paid.
    /// </summary>
    private async Task TaxAsync(Voucher voucher, VoucherLine line, VoucherLineDraft d, TreasuryDirection direction, Func<string, string> field, CancellationToken ct)
    {
        if (line.Kind is not (VoucherLineKind.Account or VoucherLineKind.Expense))
        {
            throw ApiException.Validation(field("taxCodeId"), TreasuryErrorCodes.InvalidLine);
        }

        if (d.TaxCodeId is not { } codeId)
        {
            throw ApiException.Validation(field("taxCodeId"), "REQUIRED");
        }

        var result = await taxes.CalculateAsync(new TaxDocumentRequest
        {
            CompanyId = voucher.CompanyId, BranchId = voucher.BranchId, Date = voucher.DocumentDate,
            Direction = direction == TreasuryDirection.Receipt ? TaxDirection.Output : TaxDirection.Input, CurrencyCode = voucher.CurrencyCode,
            PricesIncludeTax = d.AmountIncludesTax, UseCompanyDefaultCategory = false, ApplyWithholding = false, CheckOverridePermission = false,
            Lines =
            [
                new TaxLineRequest
                {
                    UnitPrice = d.Amount, TaxCodeIds = [codeId],
                    Supply = line.Kind == VoucherLineKind.Expense ? TaxSupplyKind.Services : null,
                },
            ],
        }, ct);
        var tax = result.Lines[0].Taxes.SingleOrDefault();
        if (tax is null || !TaxKinds.IsVatLike(tax.Code.Kind))
        {
            // Table tax, withholding and other taxes come with the purchase and sales documents (P11, P12), not with simple expenses.
            throw ApiException.BadRequest(TaxErrorCodes.CodeNotAllowed, details: new { field = field("taxCodeId"), code = tax?.Code.Code });
        }

        var taxAmount = VoucherTax.Given(result, tax, d.TaxAmount, field("taxAmount"));
        line.TaxCodeId = codeId;
        line.TaxAmount = taxAmount;
        line.Amount = d.AmountIncludesTax ? d.Amount - taxAmount : d.Amount;
        if (line.Amount <= 0)
        {
            throw ApiException.Validation(field("amount"), "MUST_BE_POSITIVE");
        }
    }

    /// <summary>
    /// The open item's kind for a partner line: a receipt from a customer is a payment (or an advance), from a vendor a refund; a
    /// payment to a vendor is a payment (or an advance), to a customer a refund. Null for an advance the other way round.
    /// </summary>
    public static PartnerEntryKind? EntryKind(TreasuryDirection direction, PartnerRole role, bool advance) => (direction, role, advance) switch
    {
        (TreasuryDirection.Receipt, PartnerRole.Customer, false) => PartnerEntryKind.Payment,
        (TreasuryDirection.Receipt, PartnerRole.Customer, true) => PartnerEntryKind.Advance,
        (TreasuryDirection.Receipt, PartnerRole.Vendor, false) => PartnerEntryKind.Refund,
        (TreasuryDirection.Payment, PartnerRole.Vendor, false) => PartnerEntryKind.Payment,
        (TreasuryDirection.Payment, PartnerRole.Vendor, true) => PartnerEntryKind.Advance,
        (TreasuryDirection.Payment, PartnerRole.Customer, false) => PartnerEntryKind.Refund,
        _ => null,
    };

    /// <summary>
    /// The items a partner line settles: open items of the same company, partner, role and currency on the other side (a receipt
    /// settles what the partner owes, a payment what the company owes), each for at most its remaining amount, in all at most the line.
    /// </summary>
    private async Task AllocateAsync(Voucher voucher, VoucherLine line, IReadOnlyList<SettlementAllocation> allocations, TreasuryDirection direction, string field,
        CancellationToken ct)
    {
        if (line.EntryKind == PartnerEntryKind.Advance)
        {
            throw ApiException.Validation(field, TreasuryErrorCodes.InvalidAllocation);
        }

        if (allocations.Select(a => a.EntryId).Distinct().Count() != allocations.Count || allocations.Any(a => a.Amount <= 0)
            || allocations.Sum(a => a.Amount) > line.Amount)
        {
            throw ApiException.Validation(field, TreasuryErrorCodes.InvalidAllocation);
        }

        var open = (await partnerLedger.OpenItemsAsync(voucher.CompanyId, line.PartnerId!.Value, line.PartnerRole!.Value, ct: ct)).ToDictionary(i => i.Id);
        foreach (var a in allocations)
        {
            // The line credits the partner on a receipt, so it settles items the partner owes (debit, positive), and the other way round.
            if (!open.TryGetValue(a.EntryId, out var item) || item.CurrencyCode != voucher.CurrencyCode
                || (direction == TreasuryDirection.Receipt ? item.Remaining <= 0 : item.Remaining >= 0) || a.Amount > Math.Abs(item.Remaining))
            {
                throw ApiException.Validation(field, TreasuryErrorCodes.InvalidAllocation);
            }

            // P11: a bill on payment hold (three-way match) is not paid until the hold is released.
            if (item.OnHold)
            {
                throw ApiException.Conflict(PartnersErrorCodes.ItemOnHold, $"{item.SourceNumber} is on payment hold.",
                    new { source = item.SourceType, sourceId = item.SourceId, number = item.SourceNumber });
            }

            var allocation = new VoucherAllocation
            {
                DocumentId = voucher.Id, LineId = line.Id, EntryId = a.EntryId, EntryNumber = TreasuryClock.Trim(item.SourceNumber, 60), Amount = a.Amount,
            };
            line.Allocations.Add(allocation);
            db.VoucherAllocations.Add(allocation);
        }
    }

    /// <summary>
    /// A voucher paid by cheque has one counterpart a bounce or a cancellation can go back to: lines of a single partner (in one
    /// role), or a single account or expense line.
    /// </summary>
    public static void CheckChequeCounterpart(Voucher voucher)
    {
        var lines = voucher.Lines;
        var onePartner = lines.All(l => l.Kind == VoucherLineKind.Partner)
                         && lines.Select(l => (l.PartnerId, l.PartnerRole)).Distinct().Count() == 1;
        var oneAccount = lines.Count == 1 && lines[0].Kind is VoucherLineKind.Account or VoucherLineKind.Expense;
        if (!onePartner && !oneAccount)
        {
            throw ApiException.Validation("lines", TreasuryErrorCodes.ChequeCounterpart);
        }
    }
}

/// <summary>
/// Posting and cancelling a voucher (ADR 0008). One journal entry: the treasury side (the box or bank line, or one notes line per
/// cheque) against the counterparts. Partner lines go through <see cref="IPartnerLedger.PostAsync"/>, which adds the control lines
/// and records the open items checked against the entry; then each line settles the items it was allocated to (P6 books any
/// realized FX). Cancelling posts the mirror, unapplies those settlements and cancels the cheques that are still in the safe.
/// </summary>
internal sealed class VoucherPosting(
    TreasuryDbContext db,
    TreasuryPostingService postings,
    CustodyLedger custody,
    IJournalPoster poster,
    IPartnerLedger partnerLedger,
    IPostingSetup setup,
    IExchangeRates rates,
    ITaxLedger taxLedger,
    ITaxCodes taxCodes,
    IEnumerable<IVendorPaymentPolicy> vendorPolicies,
    Makhazin.BuildingBlocks.Security.ICurrentUser user)
{
    public async Task PostAsync(Voucher voucher, CancellationToken ct)
    {
        if (voucher.ReversalOfId is { } originalId)
        {
            await ReverseAsync(voucher, originalId, ct);
            return;
        }

        if (voucher.Lines.Count == 0)
        {
            throw ApiException.Validation("lines", "REQUIRED");
        }

        if (voucher.Method == PaymentMethod.Cheque)
        {
            VoucherService.CheckChequeCounterpart(voucher);
        }

        var direction = voucher.Direction;
        var payment = direction == TreasuryDirection.Payment;
        var baseCurrency = await rates.BaseCurrencyAsync(voucher.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var rate = voucher.CurrencyCode == baseCurrency ? 1m : voucher.ExchangeRate;
        var lines = new List<JournalLineRequest>();
        var items = new List<(VoucherLine Line, PartnerItemRequest Item)>();
        var custodians = await db.Custodians.AsNoTracking().Where(c => voucher.Lines.Select(l => l.CustodianId).Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);

        JournalLineRequest Counter(Guid account, decimal amount, decimal amountBase, string? description, Guid? costCenter = null, string? reference = null) => new()
        {
            AccountId = account, BranchId = voucher.BranchId, Debit = payment ? amount : 0, Credit = payment ? 0 : amount, CurrencyCode = voucher.CurrencyCode,
            ExchangeRate = rate, DebitBase = payment ? amountBase : null, CreditBase = payment ? null : amountBase,
            Description = description ?? voucher.Description ?? voucher.Number, CostCenterId = costCenter, Reference = reference ?? voucher.Number,
        };

        // P8: the taxed lines go to the tax register; their tax lines come from the tax accounts of the posting setup. A tax that is not
        // recoverable (no input purpose) stays in the line's own account.
        var tax = await VoucherTax.PrepareAsync(taxLedger, taxCodes, voucher.Lines, voucher.CompanyId, voucher.BranchId,
            payment ? TaxDirection.Input : TaxDirection.Output, voucher.TypeKey, voucher.Id, voucher.Number, voucher.DocumentDate, voucher.CurrencyCode, rate,
            voucher.PartyName, voucher.Reference, ct);
        decimal CounterAmount(VoucherLine line) => line.Amount + (tax?.Entries.FirstOrDefault(e => e.Line.LineKey == line.Id.ToString()) is { JournalLine: null } e ? e.Line.TaxAmount : 0);

        foreach (var line in voucher.Lines.OrderBy(l => l.LineNo))
        {
            var amountBase = FxMath.ToBase(CounterAmount(line), rate, baseDecimals);
            switch (line.Kind)
            {
                case VoucherLineKind.Partner:
                    items.Add((line, new PartnerItemRequest
                    {
                        CompanyId = voucher.CompanyId, BranchId = voucher.BranchId, PartnerId = line.PartnerId!.Value, Role = line.PartnerRole!.Value,
                        Kind = line.EntryKind!.Value, SourceType = voucher.TypeKey, SourceId = voucher.Id, SourceNumber = voucher.Number, Date = voucher.DocumentDate,
                        DueDate = voucher.DocumentDate, CurrencyCode = voucher.CurrencyCode, ExchangeRate = rate,
                        Debit = payment ? line.Amount : 0, Credit = payment ? 0 : line.Amount, AmountBase = amountBase,
                        Description = line.Description ?? voucher.Description, Reference = voucher.Reference,
                    }));
                    break;
                case VoucherLineKind.Account or VoucherLineKind.Expense:
                    lines.Add(Counter(line.AccountId!.Value, CounterAmount(line), amountBase, line.Description, line.CostCenterId));
                    break;
                case VoucherLineKind.Custody:
                    var custodian = custodians[line.CustodianId!.Value];
                    var account = await setup.ResolveAsync(voucher.CompanyId, PostingPurposes.EmployeeCustody, ct: ct);
                    lines.Add(Counter(account, line.Amount, amountBase, line.Description ?? $"عهدة {custodian.NameAr} | Custody {custodian.NameEn}", reference: custodian.Code));
                    break;
            }

            if (tax?.Entries.FirstOrDefault(e => e.Line.LineKey == line.Id.ToString())?.JournalLine is { } taxLine)
            {
                lines.Add(taxLine);
            }
        }

        var counterBase = voucher.Lines.Sum(l => FxMath.ToBase(CounterAmount(l), rate, baseDecimals)) + (tax?.JournalBase ?? 0);
        var partnerLine = voucher.Lines.FirstOrDefault(l => l.Kind == VoucherLineKind.Partner);
        var movement = await postings.PrepareAsync(new TreasuryMovementRequest
        {
            AccountId = voucher.TreasuryAccountId, Direction = direction, Method = voucher.Method, CompanyId = voucher.CompanyId, BranchId = voucher.BranchId,
            Date = voucher.DocumentDate, SourceType = voucher.TypeKey, SourceId = voucher.Id, SourceNumber = voucher.Number, CurrencyCode = voucher.CurrencyCode,
            ExchangeRate = rate, Amount = voucher.Amount, AmountBase = counterBase, Reference = voucher.Reference,
            AccountAmount = voucher.AccountCurrencyCode != voucher.CurrencyCode && voucher.AccountCurrencyCode != baseCurrency ? voucher.AccountAmount : null,
            Cheques = voucher.Cheques.OrderBy(c => c.LineNo).Select(c => c.ToDetails()).ToList(),
            PartnerId = partnerLine?.PartnerId, PartnerRole = partnerLine?.PartnerRole,
            CounterAccountId = partnerLine is null ? voucher.Lines[0].AccountId : null,
            Description = voucher.Description ?? voucher.PartyName,
        }, ct);

        // Everything the voucher keeps is set before the first save: once saved as posted it never changes (PostedDocumentGuard).
        voucher.AmountBase = counterBase;
        voucher.AccountAmount = movement.AccountAmount;
        voucher.AccountRate = movement.AccountRate;
        var ordered = voucher.Cheques.OrderBy(c => c.LineNo).ToList();
        for (var i = 0; i < ordered.Count; i++)
        {
            ordered[i].Number = movement.Cheques[i].Number;
            ordered[i].ChequeBookId = movement.Cheques[i].ChequeBookId;
        }

        var journal = new JournalRequest
        {
            CompanyId = voucher.CompanyId, Date = voucher.DocumentDate, SourceType = voucher.TypeKey, SourceId = voucher.Id, SourceNumber = voucher.Number,
            Description = voucher.Description ?? $"{voucher.Number} {voucher.PartyName}".Trim(), Reference = voucher.Reference, CurrencyCode = voucher.CurrencyCode,
            ExchangeRate = rate, Origin = JournalOrigin.System, Lines = movement.Lines.Concat(lines).ToList(),
        };
        IReadOnlyList<PartnerItemInfo> recorded = [];
        if (items.Count > 0)
        {
            recorded = (await partnerLedger.PostAsync(journal, items.Select(i => i.Item).ToList(), ct)).Items;
        }
        else
        {
            await poster.PostAsync(journal, ct);
        }

        await postings.RecordAsync([movement], ct);
        if (tax is not null)
        {
            await taxLedger.RecordAsync(tax, ct);
        }

        // Each partner line settles the invoices it was allocated to, or the oldest ones (P6 books any realized FX).
        var policies = payment ? vendorPolicies.ToList() : [];
        for (var i = 0; i < items.Count; i++)
        {
            var (line, _) = items[i];
            var item = recorded[i];
            // P11: the documents a vendor payment settles go to the vendor payment policies (segregation of duties).
            var sources = policies.Count > 0 && line.PartnerRole == PartnerRole.Vendor
                ? (await partnerLedger.OpenItemsAsync(voucher.CompanyId, line.PartnerId!.Value, PartnerRole.Vendor, ct: ct)).ToDictionary(o => o.Id)
                : null;
            SettlementInfo? settlement = null;
            if (line.Allocations.Count > 0)
            {
                settlement = await partnerLedger.SettleAsync(new SettlementRequest
                {
                    Date = voucher.DocumentDate,
                    Allocations = line.Allocations.Select(a => new SettlementAllocation(a.EntryId, a.Amount))
                        .Append(new SettlementAllocation(item.Id, line.Allocations.Sum(a => a.Amount))).ToList(),
                    BranchId = voucher.BranchId, SourceType = voucher.TypeKey, SourceId = voucher.Id, SourceNumber = voucher.Number,
                }, ct);
            }
            else if (line.AutoApply)
            {
                settlement = await partnerLedger.ApplyOldestFirstAsync(item.Id, voucher.DocumentDate, voucher.TypeKey, voucher.Id, voucher.Number, ct);
            }

            if (sources is not null)
            {
                var settled = (settlement?.Lines ?? []).Where(l => l.EntryId != item.Id && sources.ContainsKey(l.EntryId))
                    .Select(l => sources[l.EntryId]).Select(s => new SettledSource(s.SourceType, s.SourceId, s.SourceNumber)).Distinct().ToList();
                foreach (var policy in policies)
                {
                    await policy.CheckAsync(new VendorPaymentContext(voucher.Id, voucher.Number, voucher.CompanyId, line.PartnerId!.Value, user.UserId, settled,
                        voucher.SourceType, voucher.SourceId), ct);
                }
            }
        }

        foreach (var line in voucher.Lines.Where(l => l.Kind == VoucherLineKind.Custody))
        {
            await custody.AddAsync(voucher.CompanyId, voucher.BranchId, line.CustodianId!.Value, voucher.CurrencyCode, rate,
                payment ? line.Amount : -line.Amount, FxMath.ToBase(payment ? line.Amount : -line.Amount, rate, baseDecimals), voucher.DocumentDate, voucher.TypeKey,
                voucher.Id, voucher.Number, line.Description, null, ct);
        }
    }

    /// <summary>The cancellation of a posted voucher: the mirror entry, the items mirrored and their settlements unapplied, custody and cheques undone.</summary>
    private async Task ReverseAsync(Voucher reversal, Guid originalId, CancellationToken ct)
    {
        var original = await db.Vouchers.AsNoTracking().Include(v => v.Lines).FirstAsync(v => v.Id == originalId, ct);
        var description = $"إلغاء {original.Number} | Reversal of {original.Number}";
        if (original.Lines.Any(l => l.Kind == VoucherLineKind.Partner))
        {
            await partnerLedger.ReverseAsync(new PartnerReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
                ReversalSourceNumber = reversal.Number, Description = description, UnapplySettlements = true, ReverseJournal = true,
            }, ct);
        }
        else
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
                ReversalSourceNumber = reversal.Number, Description = description,
            }, ct);
        }

        await custody.ReverseAsync(original.TypeKey, original.Id, reversal.DocumentDate, reversal.TypeKey, reversal.Id, reversal.Number, ct);
        await postings.ReverseAsync(original.TypeKey, original.Id, reversal.DocumentDate, ct);
        await taxLedger.ReverseAsync(new TaxReversalRequest
        {
            SourceType = original.TypeKey, SourceId = original.Id, Date = reversal.DocumentDate, ReversalSourceType = reversal.TypeKey, ReversalSourceId = reversal.Id,
            ReversalSourceNumber = reversal.Number,
        }, ct);
    }
}

/// <summary>The P3 store of the three voucher types (one class each, so each type has its own store).</summary>
internal abstract class VoucherStore(TreasuryDbContext db, TreasuryAccess access, VoucherPosting posting) : IDocumentStore
{
    public abstract string TypeKey { get; }

    public async Task<Document?> FindForUpdateAsync(Guid id, CancellationToken ct)
    {
        var voucher = await db.FindForUpdateAsync<Voucher>(id, ct);
        if (voucher is null || voucher.TypeKey != TypeKey || !await (await access.VisibleIdsAsync(ct)).ContainsAsync(voucher.TreasuryAccountId, ct))
        {
            return null;
        }

        await db.Entry(voucher).Collection(v => v.Lines).Query().Include(l => l.Allocations).LoadAsync(ct);
        await db.Entry(voucher).Collection(v => v.Cheques).LoadAsync(ct);
        return voucher;
    }

    public async Task<IReadOnlyList<DocumentSummary>> SummariesAsync(IReadOnlyCollection<Guid> ids, CancellationToken ct) =>
        await db.Vouchers.AsNoTracking().Where(v => ids.Contains(v.Id) && v.TypeKey == TypeKey)
            .Select(v => new DocumentSummary(v.Id, v.TypeKey, v.Number, v.DraftReference, v.Status, v.DocumentDate, v.BranchId, v.Amount))
            .ToListAsync(ct);

    public IReadOnlyDictionary<string, decimal> ApprovalFacts(Document document)
    {
        var voucher = (Voucher)document;
        return new Dictionary<string, decimal> { ["amount"] = voucher.AmountBase, ["lines"] = voucher.Lines.Count, ["cheques"] = voucher.Cheques.Count };
    }

    public Task OnPostingAsync(Document document, CancellationToken ct) => posting.PostAsync((Voucher)document, ct);

    public async Task<Document> CreateReversalAsync(Document original, CancellationToken ct)
    {
        var source = (Voucher)original;
        var incoming = await db.IncomingCheques.AnyAsync(c => c.SourceType == source.TypeKey && c.SourceId == source.Id && c.Status != IncomingChequeStatus.InSafe, ct);
        var outgoing = await db.OutgoingCheques.AnyAsync(c => c.SourceType == source.TypeKey && c.SourceId == source.Id && c.Status != OutgoingChequeStatus.Issued, ct);
        if (incoming || outgoing)
        {
            throw ApiException.Conflict(TreasuryErrorCodes.ChequeInProcess, "A cheque of the voucher was deposited, collected, cleared or cancelled already.");
        }

        var reversal = new Voucher
        {
            TypeKey = source.TypeKey,
            TreasuryAccountId = source.TreasuryAccountId,
            Method = source.Method,
            Amount = source.Amount,
            AmountBase = source.AmountBase,
            AccountCurrencyCode = source.AccountCurrencyCode,
            AccountAmount = source.AccountAmount,
            AccountRate = source.AccountRate,
            PartyName = source.PartyName,
            Description = $"إلغاء {source.Number} | Reversal of {source.Number}",
            SourceType = source.SourceType,
            SourceId = source.SourceId,
            SourceNumber = source.SourceNumber,
        };
        db.Vouchers.Add(reversal);
        return reversal;
    }

    public Task DeleteAsync(Document document, CancellationToken ct)
    {
        db.Vouchers.Remove((Voucher)document);
        return Task.CompletedTask;
    }

    public Task SaveChangesAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}

internal sealed class ReceiptStore(TreasuryDbContext db, TreasuryAccess access, VoucherPosting posting) : VoucherStore(db, access, posting)
{
    public override string TypeKey => TreasuryDocumentTypes.Receipt;
}

internal sealed class PaymentStore(TreasuryDbContext db, TreasuryAccess access, VoucherPosting posting) : VoucherStore(db, access, posting)
{
    public override string TypeKey => TreasuryDocumentTypes.Payment;
}

internal sealed class ExpenseStore(TreasuryDbContext db, TreasuryAccess access, VoucherPosting posting) : VoucherStore(db, access, posting)
{
    public override string TypeKey => TreasuryDocumentTypes.Expense;
}

/// <summary>Vouchers for P11 and P12 documents (a payment for a bill, a receipt for an invoice).</summary>
internal sealed class TreasuryVouchersContract(
    TreasuryDbContext db,
    VoucherService vouchers,
    IDocumentNumbering numbering,
    IDocumentLinks links,
    IDocumentLifecycle lifecycle,
    IPermissionChecker permissions,
    IFeatureChecker features,
    TenantDatabase database) : ITreasuryVouchers
{
    public async Task<VoucherInfo> CreateAsync(VoucherDraftRequest request, bool post = false, CancellationToken ct = default)
    {
        if (!await features.IsEnabledAsync(ModuleKeys.Treasury, ct))
        {
            throw ApiException.Forbidden(ErrorCodes.ModuleDisabled);
        }

        await permissions.DemandAsync(Permissions.Key(TreasuryModule.ResourceOf(request.TypeKey), PermissionAction.Create), ct);
        var voucher = await database.InTransactionAsync(async () =>
        {
            var draft = new Voucher { TypeKey = request.TypeKey };
            await vouchers.ApplyAsync(draft, request, ct);
            draft.DraftReference = await numbering.NextDraftReferenceAsync(draft.TypeKey, ct);
            db.Vouchers.Add(draft);
            await db.SaveChangesAsync(ct);
            if (request.SourceType is { } sourceType && request.SourceId is { } sourceId)
            {
                links.Link(sourceType, sourceId, draft.TypeKey, draft.Id, DocumentLinkKind.Related);
                await links.SaveChangesAsync(ct);
            }

            return draft;
        }, ct: ct);

        if (post)
        {
            try
            {
                await lifecycle.PostAsync(voucher.TypeKey, voucher.Id, null, ct);
            }
            catch (ApiException e) when (e.Code == CoreErrorCodes.ApprovalRequired)
            {
                await lifecycle.SubmitAsync(voucher.TypeKey, voucher.Id, ct);
            }
        }

        return (await FindAsync(voucher.Id, ct))!;
    }

    public async Task<VoucherInfo?> FindAsync(Guid voucherId, CancellationToken ct = default) =>
        (await db.Vouchers.AsNoTracking().FirstOrDefaultAsync(v => v.Id == voucherId, ct)) is { } v ? ToInfo(v) : null;

    public async Task<IReadOnlyList<VoucherInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.Vouchers.AsNoTracking().Where(v => v.SourceType == sourceType && v.SourceId == sourceId).OrderBy(v => v.CreatedAt).ToListAsync(ct))
        .Select(ToInfo).ToList();

    private static VoucherInfo ToInfo(Voucher v) => new(v.Id, v.TypeKey, v.Status, v.DisplayNumber, v.Number, v.DocumentDate, v.CompanyId, v.BranchId,
        v.TreasuryAccountId, v.Method, v.CurrencyCode, v.ExchangeRate, v.Amount, v.AmountBase, v.SourceType, v.SourceId, v.SourceNumber);
}

/// <summary>The tax register side of treasury documents (P8): one register line per taxed voucher or custody line, at the line's own amounts.</summary>
internal static class VoucherTax
{
    /// <summary>
    /// The tax of a line: the code's, or the amount printed on the vendor's receipt when it is within half a percent of it (at least one
    /// minor unit; a vendor may round per item). A zero-rated, exempt or out-of-scope code takes no amount.
    /// </summary>
    public static decimal Given(TaxDocumentResult computed, TaxLineTaxResult tax, decimal? given, string field)
    {
        if (given is not { } amount)
        {
            return computed.TaxTotal;
        }

        var unit = 1m / (decimal)Math.Pow(10, computed.Rules.CurrencyDecimals);
        var tolerance = TaxKinds.IsZeroRate(tax.Code.Kind) ? 0m : Math.Max(unit, TaxCalculator.Round(computed.TaxTotal * 0.005m, computed.Rules.CurrencyDecimals));
        if (amount != TaxCalculator.Round(amount, computed.Rules.CurrencyDecimals) || Math.Abs(amount - computed.TaxTotal) > tolerance)
        {
            throw ApiException.BadRequest(TaxErrorCodes.AmountMismatch, details: new { field, code = tax.Code.Code, computed = computed.TaxTotal, given = amount });
        }

        return amount;
    }

    public static async Task<PreparedTaxPosting?> PrepareAsync(ITaxLedger ledger, ITaxCodes codes, IEnumerable<VoucherLine> voucherLines, Guid companyId, Guid branchId,
        TaxDirection direction, string sourceType, Guid sourceId, string? sourceNumber, DateOnly date, string currency, decimal rate, string? partyName, string? reference,
        CancellationToken ct)
    {
        var taxed = voucherLines.Where(l => l.TaxCodeId is not null).OrderBy(l => l.LineNo)
            .Select(l => (l.Id, Code: l.TaxCodeId!.Value, l.Amount, l.TaxAmount, l.Description, Supply: l.Kind == VoucherLineKind.Expense ? TaxSupplyKind.Services : (TaxSupplyKind?)null,
                Party: (string?)null, Reference: (string?)null))
            .ToList();
        return await PrepareAsync(ledger, codes, taxed, companyId, branchId, direction, sourceType, sourceId, sourceNumber, date, currency, rate, partyName, reference, ct);
    }

    public static async Task<PreparedTaxPosting?> PrepareAsync(ITaxLedger ledger, ITaxCodes codes,
        IReadOnlyList<(Guid Id, Guid Code, decimal Amount, decimal TaxAmount, string? Description, TaxSupplyKind? Supply, string? Party, string? Reference)> taxed,
        Guid companyId, Guid branchId, TaxDirection direction, string sourceType, Guid sourceId, string? sourceNumber, DateOnly date, string currency, decimal rate,
        string? partyName, string? reference, CancellationToken ct)
    {
        if (taxed.Count == 0)
        {
            return null;
        }

        var lines = new List<TaxPostingLine>();
        foreach (var l in taxed)
        {
            var code = await codes.FindAsync(l.Code, ct) ?? throw ApiException.BadRequest(TaxErrorCodes.CodeNotFound, details: new { taxCodeId = l.Code });
            lines.Add(new TaxPostingLine
            {
                Code = code.Snapshot, Rate = code.RateOn(date) ?? throw ApiException.BadRequest(TaxErrorCodes.RateNotFound, details: new { code = code.Code, date }),
                BaseAmount = l.Amount, TaxAmount = l.TaxAmount, Supply = l.Supply, Description = l.Description, LineKey = l.Id.ToString(), PartyName = l.Party,
                Reference = l.Reference,
            });
        }

        return await ledger.PrepareAsync(new TaxPostingRequest
        {
            CompanyId = companyId, BranchId = branchId, Direction = direction, SourceType = sourceType, SourceId = sourceId, SourceNumber = sourceNumber, Date = date,
            CurrencyCode = currency, ExchangeRate = rate, PartyName = partyName, Reference = reference, Lines = lines,
        }, ct);
    }
}
