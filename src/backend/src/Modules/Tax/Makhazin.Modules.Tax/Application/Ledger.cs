using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Tax.Domain;
using Makhazin.Modules.Tax.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Tax.Application;

/// <summary>The register never changes in place (rule R2): a cancellation records mirror rows.</summary>
internal sealed class TaxGuard : ISaveChangesGuard
{
    public void Check(EntityEntry entry)
    {
        if (entry.Entity is TaxEntry && entry.State is EntityState.Modified or EntityState.Deleted)
        {
            throw ApiException.Conflict(TaxErrorCodes.RegisterImmutable, "The tax register never changes: post a reversing document instead.");
        }
    }
}

/// <summary>
/// The tax register (ADR 0009 §4). <see cref="PrepareAsync"/> builds the tax journal lines from the posting setup; the caller posts
/// its entry with them; <see cref="RecordAsync"/> checks the entry and writes the rows, in the caller's transaction.
/// </summary>
internal sealed class TaxLedgerService(
    TaxDbContext db,
    IPostingSetup setup,
    IExchangeRates rates,
    IGeneralLedger ledger,
    IOrganizationDirectory organization,
    IPartnerDirectory partners,
    ICurrentUser user,
    TimeProvider time) : ITaxLedger
{
    public async Task<PreparedTaxPosting> PrepareAsync(TaxPostingRequest r, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.ExchangeRate <= 0)
        {
            throw ApiException.Validation("exchangeRate", "MUST_BE_POSITIVE");
        }

        var company = await organization.FindCompanyAsync(r.CompanyId, ct) ?? throw ApiException.NotFound(OrganizationErrorCodes.CompanyNotFound);
        var baseCurrency = await rates.BaseCurrencyAsync(r.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var currency = r.CurrencyCode.Trim().ToUpperInvariant();
        var rate = currency == baseCurrency ? 1m : r.ExchangeRate;
        var ids = r.Lines.Select(l => l.Code.Id ?? Guid.Empty).Distinct().ToList();
        var codes = await db.Codes.AsNoTracking().Where(c => ids.Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        var entries = new List<PreparedTaxEntry>();
        for (var i = 0; i < r.Lines.Count; i++)
        {
            var line = r.Lines[i];
            if (line.Code.Id is not { } codeId || !codes.TryGetValue(codeId, out var code))
            {
                throw ApiException.BadRequest(TaxErrorCodes.CodeNotFound, details: new { line = i, code = line.Code.Code });
            }

            if (code.Country != company.Country)
            {
                throw ApiException.BadRequest(TaxErrorCodes.CodeCountryMismatch, details: new { line = i, code = code.Code });
            }

            if (line.TaxAmount < 0 || line.BaseAmount < 0)
            {
                throw ApiException.Validation($"lines[{i}].taxAmount", "MUST_BE_POSITIVE");
            }

            if (TaxKinds.IsZeroRate(code.Kind) && line.TaxAmount != 0)
            {
                throw ApiException.BadRequest(TaxErrorCodes.AmountMismatch, details: new { line = i, code = code.Code });
            }

            var taxBase = FxMath.ToBase(line.TaxAmount, rate, baseDecimals);
            var baseBase = FxMath.ToBase(line.BaseAmount, rate, baseDecimals);
            var purpose = r.Direction == TaxDirection.Output ? code.OutputPurpose : code.InputPurpose;
            JournalLineRequest? journal = null;
            Guid? account = null;
            if (line.TaxAmount != 0)
            {
                if (purpose is null && r.Direction == TaxDirection.Output)
                {
                    throw ApiException.BadRequest(TaxErrorCodes.PurposeMissing, details: new { line = i, code = code.Code });
                }

                if (purpose is not null)
                {
                    account = await setup.ResolveAsync(r.CompanyId, purpose, line.ItemGroupId, r.PartnerGroupId, ct);
                    var debit = Debit(r.Direction, code.Kind, r.Kind);
                    journal = new JournalLineRequest
                    {
                        AccountId = account.Value, BranchId = r.BranchId, Debit = debit ? line.TaxAmount : 0, Credit = debit ? 0 : line.TaxAmount, CurrencyCode = currency,
                        ExchangeRate = rate, DebitBase = debit ? taxBase : null, CreditBase = debit ? null : taxBase,
                        Description = line.Description ?? $"{code.NameAr} | {code.NameEn}", Reference = TaxText.Trim(line.Reference ?? code.Code, 100),
                    };
                }
            }

            entries.Add(new PreparedTaxEntry(line with { Code = code.ToSnapshot() }, account, baseBase, taxBase, journal));
        }

        return new PreparedTaxPosting(r with { CurrencyCode = currency, ExchangeRate = rate }, entries);
    }

    /// <summary>Output tax is a credit and input tax a debit; withholding goes the other way (we owe it on purchases, we are owed it on sales); a credit note flips them.</summary>
    public static bool Debit(TaxDirection direction, TaxKind kind, TaxDocumentKind document)
    {
        var debit = direction == TaxDirection.Output ? kind == TaxKind.Withholding : kind != TaxKind.Withholding;
        return document == TaxDocumentKind.CreditNote ? !debit : debit;
    }

    public async Task<IReadOnlyList<TaxEntryInfo>> RecordAsync(PreparedTaxPosting prepared, CancellationToken ct = default)
    {
        var r = prepared.Request;
        if (prepared.Entries.Count == 0)
        {
            return [];
        }

        if (await db.Entries.AnyAsync(e => e.SourceType == r.SourceType && e.SourceId == r.SourceId && e.Step == r.Step && e.ReversalOfId == null, ct))
        {
            throw ApiException.Conflict(TaxErrorCodes.AlreadyRecorded, details: new { r.SourceType, r.SourceId, r.Step });
        }

        var expected = prepared.Entries.Where(e => e.JournalLine is not null)
            .GroupBy(e => e.AccountId!.Value).ToDictionary(g => g.Key, g => g.Sum(e => e.JournalLine!.Debit > 0 ? e.TaxAmountBase : -e.TaxAmountBase));
        if (expected.Count > 0)
        {
            var posted = (await ledger.SourceAccountTotalsAsync(r.SourceType, r.SourceId, r.Step, ct)).ToDictionary(t => t.AccountId, t => t.NetBase);
            foreach (var (account, amount) in expected)
            {
                if (posted.GetValueOrDefault(account) != amount)
                {
                    throw ApiException.Conflict(TaxErrorCodes.LedgerMismatch, "The entry does not carry the tax lines that were prepared.",
                        new { accountId = account, expected = amount, posted = posted.GetValueOrDefault(account) });
                }
            }
        }

        var branch = await organization.TaxProfileAsync(r.BranchId, ct);
        var partner = r.PartnerId is { } partnerId ? await partners.FindAsync(partnerId, ct) : null;
        var sign = r.Kind == TaxDocumentKind.CreditNote ? -1m : 1m;
        var now = time.GetUtcNow();
        var rows = new List<TaxEntry>();
        foreach (var e in prepared.Entries)
        {
            var code = e.Line.Code;
            var row = new TaxEntry
            {
                CompanyId = r.CompanyId, BranchId = r.BranchId, TaxRegistrationNumber = branch?.RegistrationNumber, Direction = r.Direction, Kind = r.Kind,
                SourceType = r.SourceType, SourceId = r.SourceId, SourceNumber = TaxText.Trim(r.SourceNumber, 60), Step = r.Step, LineKey = TaxText.Trim(e.Line.LineKey, 60),
                Reference = TaxText.Trim(e.Line.Reference ?? r.Reference, 100), Date = r.Date, DocumentDate = r.DocumentDate ?? r.Date, PartnerId = r.PartnerId,
                PartyName = TaxText.Trim(partner?.NameAr ?? e.Line.PartyName ?? r.PartyName, 200), PartyTaxNumber = TaxText.Trim(partner?.TaxNumber ?? partner?.NationalId ?? r.PartyTaxNumber, 30),
                PartyCountry = partner?.Country, TaxCodeId = code.Id!.Value, Code = code.Code, TaxKind = code.Kind, Rate = e.Line.Rate, Category = code.EffectiveCategory,
                AuthorityTaxType = code.AuthorityTaxType, AuthoritySubtype = code.AuthoritySubtype, ExemptionReasonCode = code.ExemptionReasonCode, IsExport = code.IsExport,
                IsImport = r.IsImport, Supply = e.Line.Supply, CurrencyCode = r.CurrencyCode, ExchangeRate = r.ExchangeRate, BaseAmount = sign * e.Line.BaseAmount,
                TaxAmount = sign * e.Line.TaxAmount, BaseAmountBase = sign * e.BaseAmountBase, TaxAmountBase = sign * e.TaxAmountBase, AccountId = e.AccountId,
                LedgerAmountBase = e.JournalLine is null ? 0 : e.JournalLine.Debit > 0 ? e.TaxAmountBase : -e.TaxAmountBase, CreatedAt = now, CreatedBy = user.UserId,
            };
            rows.Add(row);
        }

        db.Entries.AddRange(rows);
        await db.SaveChangesAsync(ct);
        return rows.Select(x => x.ToInfo()).ToList();
    }

    public async Task<IReadOnlyList<TaxEntryInfo>> ReverseAsync(TaxReversalRequest r, CancellationToken ct = default)
    {
        var originals = await db.Entries.AsNoTracking()
            .Where(e => e.SourceType == r.SourceType && e.SourceId == r.SourceId && e.ReversalOfId == null && (r.Step == null || e.Step == r.Step)).ToListAsync(ct);
        if (originals.Count == 0)
        {
            return [];
        }

        var ids = originals.Select(e => e.Id).ToList();
        if (await db.Entries.AnyAsync(e => e.ReversalOfId != null && ids.Contains(e.ReversalOfId.Value), ct))
        {
            throw ApiException.Conflict(TaxErrorCodes.AlreadyReversed, details: new { r.SourceType, r.SourceId });
        }

        var now = time.GetUtcNow();
        var rows = originals.Select(o => new TaxEntry
        {
            CompanyId = o.CompanyId, BranchId = o.BranchId, TaxRegistrationNumber = o.TaxRegistrationNumber, Direction = o.Direction, Kind = o.Kind,
            SourceType = r.ReversalSourceType ?? o.SourceType, SourceId = r.ReversalSourceId ?? o.SourceId, SourceNumber = TaxText.Trim(r.ReversalSourceNumber, 60) ?? o.SourceNumber,
            Step = o.Step, LineKey = o.LineKey, Reference = o.SourceNumber, Date = r.Date, DocumentDate = o.DocumentDate, PartnerId = o.PartnerId, PartyName = o.PartyName,
            PartyTaxNumber = o.PartyTaxNumber, PartyCountry = o.PartyCountry, TaxCodeId = o.TaxCodeId, Code = o.Code, TaxKind = o.TaxKind, Rate = o.Rate, Category = o.Category,
            AuthorityTaxType = o.AuthorityTaxType, AuthoritySubtype = o.AuthoritySubtype, ExemptionReasonCode = o.ExemptionReasonCode, IsExport = o.IsExport,
            IsImport = o.IsImport, Supply = o.Supply, CurrencyCode = o.CurrencyCode, ExchangeRate = o.ExchangeRate, BaseAmount = -o.BaseAmount, TaxAmount = -o.TaxAmount,
            BaseAmountBase = -o.BaseAmountBase, TaxAmountBase = -o.TaxAmountBase, AccountId = o.AccountId, LedgerAmountBase = -o.LedgerAmountBase, ReversalOfId = o.Id,
            CreatedAt = now, CreatedBy = user.UserId,
        }).ToList();
        db.Entries.AddRange(rows);
        await db.SaveChangesAsync(ct);
        return rows.Select(x => x.ToInfo()).ToList();
    }

    public async Task<IReadOnlyList<TaxEntryInfo>> ForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default) =>
        (await db.Entries.AsNoTracking().Where(e => e.SourceType == sourceType && e.SourceId == sourceId).OrderBy(e => e.CreatedAt).ThenBy(e => e.Code).ToListAsync(ct))
        .Select(e => e.ToInfo()).ToList();
}
