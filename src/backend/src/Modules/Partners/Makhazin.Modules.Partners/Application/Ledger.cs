using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;

namespace Makhazin.Modules.Partners.Application;

internal static class PartnerClock
{
    /// <summary>Today in the company's time zone (UTC for an unknown zone).</summary>
    public static DateOnly Today(TimeProvider time, string? timeZone)
    {
        var now = time.GetUtcNow();
        try
        {
            if (!string.IsNullOrWhiteSpace(timeZone))
            {
                now = TimeZoneInfo.ConvertTime(now, TimeZoneInfo.FindSystemTimeZoneById(timeZone));
            }
        }
        catch (Exception e) when (e is TimeZoneNotFoundException or InvalidTimeZoneException)
        {
            // An unknown zone falls back to UTC.
        }

        return DateOnly.FromDateTime(now.DateTime);
    }
}

/// <summary>An item with what was still open of it on a date.</summary>
public sealed record OpenAt(PartnerLedgerEntry Entry, decimal Remaining, decimal RemainingBase);

/// <summary>Remaining amounts at any date: the item amounts minus the settlements active on that date (dated on or before it and not unapplied by then).</summary>
public sealed class LedgerQueries(PartnersDbContext db)
{
    /// <summary>
    /// The items of <paramref name="entries"/> still open at <paramref name="asOf"/> (null: now, from the stored remaining
    /// amounts). Items closed on or before the date are skipped by <see cref="PartnerLedgerEntry.ClosedOn"/>.
    /// </summary>
    public async Task<List<OpenAt>> OpenAtAsync(Guid companyId, IQueryable<PartnerLedgerEntry> entries, DateOnly? asOf, CancellationToken ct)
    {
        if (asOf is not { } d)
        {
            return (await entries.Where(e => e.IsOpen).AsNoTracking().ToListAsync(ct)).Select(e => new OpenAt(e, e.Remaining, e.RemainingBase)).ToList();
        }

        var applied = from l in db.SettlementLines
                      join s in db.Settlements on l.SettlementId equals s.Id
                      where s.CompanyId == companyId && s.Date <= d && (s.UnappliedOn == null || s.UnappliedOn > d)
                      group l by l.EntryId
                      into g
                      select new { EntryId = g.Key, Amount = g.Sum(x => x.Amount), Base = g.Sum(x => x.AmountBase) };
        var rows = await (from e in entries.Where(e => e.CompanyId == companyId && e.Date <= d && (e.ClosedOn == null || e.ClosedOn > d))
                          join a in applied on e.Id equals a.EntryId into aa
                          from a in aa.DefaultIfEmpty()
                          select new { Entry = e, Amount = (decimal?)a.Amount, Base = (decimal?)a.Base })
            .AsNoTracking().ToListAsync(ct);
        return rows.Select(r => new OpenAt(r.Entry, r.Entry.Amount - (r.Amount ?? 0), r.Entry.AmountBase - (r.Base ?? 0)))
            .Where(o => o.Remaining != 0 || o.RemainingBase != 0)
            .ToList();
    }

    /// <summary>The items with <see cref="PartnerItemInfo.OnHold"/> set on those whose document has an active payment hold.</summary>
    public async Task<IReadOnlyList<PartnerItemInfo>> MarkHeldAsync(IReadOnlyList<PartnerItemInfo> items, CancellationToken ct)
    {
        if (items.Count == 0)
        {
            return items;
        }

        var sourceIds = items.Select(i => i.SourceId).Distinct().ToList();
        var held = (await db.PaymentHolds.AsNoTracking().Where(h => h.ReleasedAt == null && sourceIds.Contains(h.SourceId)).Select(h => new { h.SourceType, h.SourceId })
            .ToListAsync(ct)).Select(h => (h.SourceType, h.SourceId)).ToHashSet();
        return held.Count == 0 ? items : items.Select(i => held.Contains((i.SourceType, i.SourceId)) ? i with { OnHold = true } : i).ToList();
    }
}

/// <summary>Rule R2 for the subledger: items change only through settlements, settlements only when unapplied, lines never (triggers enforce it in SQL too).</summary>
internal sealed class SubledgerGuard : ISaveChangesGuard
{
    public void Check(EntityEntry entry)
    {
        var refused = entry.Entity switch
        {
            PartnerLedgerEntry => entry.State == EntityState.Deleted
                                  || (entry.State == EntityState.Modified && entry.Properties.Any(p => p.IsModified && !PartnerLedgerEntry.Mutable.Contains(p.Metadata.Name))),
            Settlement => entry.State == EntityState.Deleted
                          || (entry.State == EntityState.Modified && entry.Properties.Any(p => p.IsModified && !Settlement.Mutable.Contains(p.Metadata.Name))),
            SettlementLine => entry.State is EntityState.Deleted or EntityState.Modified,
            _ => false,
        };
        if (refused)
        {
            throw ApiException.Conflict(PartnersErrorCodes.LedgerImmutable);
        }
    }
}

/// <summary>The default "own customers" scope until P12: the partners the user created.</summary>
internal sealed class CreatedByOwnershipScope(PartnersDbContext db, ICurrentUser user) : IPartnerOwnershipScope
{
    public async Task<IReadOnlyCollection<Guid>> OwnPartnerIdsAsync(CancellationToken ct = default) =>
        user.UserId is { } id ? await db.Partners.AsNoTracking().Where(p => p.CreatedBy == id).Select(p => p.Id).ToListAsync(ct) : [];
}

/// <summary>
/// The data scope of partner screens (SPEC §4.1): branch scope on ledger rows, and "own customers only" through
/// <see cref="IPartnerOwnershipScope"/> on partners and their rows.
/// </summary>
public sealed class PartnerAccess(PartnersDbContext db, IDataScopeProvider scopes, IPartnerOwnershipScope ownership)
{
    private IReadOnlyCollection<Guid>? _own;
    private bool _resolved;

    public Task<DataScope> ScopeAsync(CancellationToken ct) => scopes.GetAsync(ct);

    /// <summary>The partners the user may see, or null for all of them.</summary>
    public async Task<IReadOnlyCollection<Guid>?> VisibleIdsAsync(CancellationToken ct)
    {
        if (!_resolved)
        {
            _own = (await scopes.GetAsync(ct)).OwnCustomersOnly ? await ownership.OwnPartnerIdsAsync(ct) : null;
            _resolved = true;
        }

        return _own;
    }

    public async Task<IQueryable<Partner>> PartnersAsync(IQueryable<Partner> query, CancellationToken ct)
    {
        var ids = await VisibleIdsAsync(ct);
        return ids is null ? query : query.Where(p => ids.Contains(p.Id));
    }

    public async Task<IQueryable<PartnerLedgerEntry>> EntriesAsync(IQueryable<PartnerLedgerEntry> query, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(e => branches.Contains(e.BranchId));
        }

        var ids = await VisibleIdsAsync(ct);
        return ids is null ? query : query.Where(e => ids.Contains(e.PartnerId));
    }

    public async Task<IQueryable<Settlement>> SettlementsAsync(IQueryable<Settlement> query, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(s => branches.Contains(s.BranchId));
        }

        var ids = await VisibleIdsAsync(ct);
        return ids is null ? query : query.Where(s => ids.Contains(s.PartnerId));
    }

    /// <summary>404 unless the partner exists (soft-deleted ones included: their ledger stays readable) and the user may see it.</summary>
    public async Task EnsureVisibleAsync(Guid partnerId, CancellationToken ct)
    {
        if ((await VisibleIdsAsync(ct) is { } ids && !ids.Contains(partnerId))
            || !await db.Partners.IgnoreQueryFilters([QueryFilters.SoftDelete]).AnyAsync(p => p.Id == partnerId, ct))
        {
            throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        }
    }

    public async Task EnsureBranchesAsync(IEnumerable<Guid> branchIds, CancellationToken ct)
    {
        var scope = await scopes.GetAsync(ct);
        if (branchIds.Any(b => !scope.Allows(b)))
        {
            throw ApiException.Forbidden(OrganizationErrorCodes.BranchOutOfScope);
        }
    }
}

/// <summary>Payment terms as due-date schedules.</summary>
public sealed class PaymentTermsService(PartnersDbContext db)
{
    private readonly Dictionary<Guid, PaymentTerm?> _terms = [];

    public async Task<PaymentTerm?> FindAsync(Guid id, CancellationToken ct)
    {
        if (!_terms.TryGetValue(id, out var term))
        {
            term = await db.PaymentTerms.AsNoTracking().Include(t => t.Installments).FirstOrDefaultAsync(t => t.Id == id, ct);
            _terms[id] = term;
        }

        return term;
    }

    public async Task<IReadOnlyList<DueInstallment>> ScheduleAsync(Guid? termId, DateOnly documentDate, decimal amount, int decimals, CancellationToken ct)
    {
        var term = termId is { } id ? await FindAsync(id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PaymentTermNotFound) : null;
        return term is null
            ? [new DueInstallment(1, documentDate, amount)]
            : PaymentSchedule.Compute(term.Kind, term.Days, term.Installments.Select(i => new InstallmentRule(i.Sequence, i.Percent, i.Days)).ToList(),
                documentDate, amount, decimals);
    }
}

internal sealed class PartnerDirectory(PartnersDbContext db, PaymentTermsService terms, IExchangeRates rates) : IPartnerDirectory
{
    public async Task<PartnerInfo?> FindAsync(Guid partnerId, CancellationToken ct = default) =>
        (await FindManyAsync([partnerId], ct)).GetValueOrDefault(partnerId);

    public async Task<IReadOnlyDictionary<Guid, PartnerInfo>> FindManyAsync(IEnumerable<Guid> partnerIds, CancellationToken ct = default)
    {
        var ids = partnerIds.Distinct().ToList();
        var partners = await db.Partners.AsNoTracking().Include(p => p.Roles).Include(p => p.Addresses).Where(p => ids.Contains(p.Id)).ToListAsync(ct);
        return partners.ToDictionary(p => p.Id, ToInfo);
    }

    public async Task<IReadOnlyDictionary<string, PartnerInfo>> FindByCodesAsync(IEnumerable<string> codes, CancellationToken ct = default)
    {
        var list = codes.Where(c => !string.IsNullOrWhiteSpace(c)).Select(c => c.Trim()).Distinct(StringComparer.OrdinalIgnoreCase).ToList();
        var partners = await db.Partners.AsNoTracking().Include(p => p.Roles).Include(p => p.Addresses).Where(p => list.Contains(p.Code)).ToListAsync(ct);
        return partners.ToDictionary(p => p.Code, ToInfo, StringComparer.OrdinalIgnoreCase);
    }

    public async Task<IReadOnlyList<DueInstallment>> DueScheduleAsync(Guid partnerId, PartnerRole role, DateOnly documentDate, decimal amount, string currencyCode,
        Guid? paymentTermId = null, CancellationToken ct = default)
    {
        var partner = await db.Partners.AsNoTracking().Include(p => p.Roles).FirstOrDefaultAsync(p => p.Id == partnerId, ct)
                      ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        return await terms.ScheduleAsync(paymentTermId ?? partner.PaymentTermFor(role), documentDate, amount, await rates.DecimalsAsync(currencyCode, ct), ct);
    }

    public async Task<IReadOnlyList<PartnerInfo>> FindCustomersByPhoneAsync(string phone, int take = 10, CancellationToken ct = default)
    {
        if (PhoneKeys.Normalize(phone) is not { } key)
        {
            return [];
        }

        var partners = await db.Partners.AsNoTracking().Include(p => p.Roles).Include(p => p.Addresses)
            .Where(p => (p.MobileKey == key || p.PhoneKey == key) && p.Roles.Any(r => r.Role == PartnerRole.Customer))
            .OrderByDescending(p => p.IsActive).ThenBy(p => p.Code).Take(Math.Clamp(take, 1, 50)).ToListAsync(ct);
        return partners.Select(ToInfo).ToList();
    }

    public async Task<IReadOnlyList<PartnerChange>> CustomersChangedAsync(DateTimeOffset? changedSince, int take, CancellationToken ct = default)
    {
        var query = db.Partners.AsNoTracking().Include(p => p.Roles).Include(p => p.Addresses).Where(p => p.Roles.Any(r => r.Role == PartnerRole.Customer));
        if (changedSince is { } since)
        {
            query = query.Where(p => (p.UpdatedAt ?? p.CreatedAt) > since);
        }

        var partners = await query.OrderByDescending(p => p.UpdatedAt ?? p.CreatedAt).ThenBy(p => p.Id).Take(Math.Clamp(take, 1, 20_000)).AsSplitQuery().ToListAsync(ct);
        return partners.Select(p => new PartnerChange(ToInfo(p), p.UpdatedAt ?? p.CreatedAt)).ToList();
    }

    internal static PartnerInfo ToInfo(Partner p)
    {
        var address = p.Addresses.OrderByDescending(a => a.IsDefault).ThenBy(a => a.Kind).FirstOrDefault();
        return new PartnerInfo(p.Id, p.Code, p.NameAr, p.NameEn, p.Type, p.Has(PartnerRole.Customer), p.Has(PartnerRole.Vendor), p.IsActive, p.Country, p.TaxNumber,
            p.NationalId, p.CommercialRegistration, p.Region, p.CurrencyCode, p.PartnerGroupId, p.PaymentTermFor(PartnerRole.Customer),
            p.PaymentTermFor(PartnerRole.Vendor), p.Email, p.Phone, p.Mobile,
            address is null ? null : new PartnerAddressInfo(address.Street, address.BuildingNumber, address.District, address.City, address.Governorate,
                address.PostalCode, address.AdditionalNumber, address.Country));
    }
}

/// <summary>
/// The subledger (ADR 0007). The invariant it keeps: for every control account and partner, the open items' base
/// amounts are exactly what the general ledger holds. Documents post the control line this service builds
/// (explicit base amount, partner set) and record their items in the same transaction, checked against the entry;
/// a settlement posts whatever it changes on a control account (realized FX, a reclassification between accounts).
/// </summary>
internal sealed class PartnerLedgerService(
    PartnersDbContext db,
    TenantDatabase database,
    LedgerQueries queries,
    PaymentTermsService terms,
    IJournalPoster poster,
    IPostingSetup setup,
    IExchangeRates rates,
    IGeneralLedger ledger,
    IOrganizationDirectory organization,
    ICurrentUser user,
    TimeProvider time) : IPartnerLedger
{
    private readonly Dictionary<Guid, Partner?> _partners = [];

    private sealed record Prepared(PartnerItemRequest Item, JournalLineRequest Line, int BaseDecimals);

    // --------------------------------------------------------------------------------------------
    // Recording a document's items
    // --------------------------------------------------------------------------------------------

    public async Task<PreparedPartnerItem> PrepareAsync(PartnerItemRequest request, CancellationToken ct = default)
    {
        var prepared = await PrepareCoreAsync(request, ct);
        return new PreparedPartnerItem(prepared.Item, prepared.Line);
    }

    private async Task<Prepared> PrepareCoreAsync(PartnerItemRequest r, CancellationToken ct)
    {
        if (string.IsNullOrWhiteSpace(r.SourceType) || r.SourceId == Guid.Empty)
        {
            throw ApiException.Validation("sourceType", "REQUIRED");
        }

        if (r.Debit < 0 || r.Credit < 0 || (r.Debit > 0) == (r.Credit > 0) || r.AmountBase < 0)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.InvalidAmount, "An item is either a debit or a credit, never negative.");
        }

        var partner = await PartnerAsync(r.PartnerId, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        if (!partner.Has(r.Role))
        {
            throw ApiException.Conflict(PartnersErrorCodes.RoleMissing, details: new { partnerId = partner.Id, role = r.Role.ToString() });
        }

        var isDebit = r.Debit > 0;
        if (PartnerEntryKinds.IsDebit(r.Role, r.Kind) is { } expected && expected != isDebit)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.WrongDirection, details: new { role = r.Role.ToString(), kind = r.Kind.ToString(), debit = isDebit });
        }

        var branch = await organization.FindBranchAsync(r.BranchId, ct);
        if (branch is null || branch.CompanyId != r.CompanyId)
        {
            throw ApiException.BadRequest(OrganizationErrorCodes.BranchNotFound);
        }

        var baseCurrency = await rates.BaseCurrencyAsync(r.CompanyId, ct);
        var currency = r.CurrencyCode?.Trim().ToUpperInvariant();
        if (string.IsNullOrEmpty(currency))
        {
            throw ApiException.BadRequest(AccountingErrorCodes.CurrencyRequired, "Every item carries its currency (rule R7).");
        }

        var isBase = string.Equals(currency, baseCurrency, StringComparison.OrdinalIgnoreCase);
        var rate = isBase ? 1m : r.ExchangeRate;
        if (rate <= 0)
        {
            throw ApiException.BadRequest(AccountingErrorCodes.RateRequired, "A foreign-currency item carries its rate (rule R7).");
        }

        var decimals = await rates.DecimalsAsync(currency, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var amount = isDebit ? r.Debit : r.Credit;
        var amountBase = r.AmountBase ?? FxMath.ToBase(amount, rate, baseDecimals);
        if (isBase && amountBase != amount)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.InvalidAmount, "A base-currency item has the same base amount.");
        }

        var accountId = r.AccountId ?? await setup.ResolveAsync(r.CompanyId, r.Purpose ?? PartnerEntryKinds.Purpose(r.Role, r.Kind),
            partnerGroupId: partner.PartnerGroupId, ct: ct);
        var documentDate = r.DocumentDate ?? r.Date;
        var termId = r.PaymentTermId;
        IReadOnlyList<DueInstallment> schedule;
        if (r.Installments is { Count: > 0 } given)
        {
            if (given.Any(i => i.Amount <= 0) || given.Sum(i => i.Amount) != amount)
            {
                throw ApiException.BadRequest(PartnersErrorCodes.InvalidSchedule, "The installments must add up to the item.");
            }

            schedule = given.Select((i, n) => i with { Sequence = n + 1 }).ToList();
        }
        else if (r.DueDate is { } due)
        {
            schedule = [new DueInstallment(1, due, amount)];
        }
        else if (PartnerEntryKinds.UsesPaymentTerms(r.Role, r.Kind))
        {
            termId ??= partner.PaymentTermFor(r.Role);
            schedule = await terms.ScheduleAsync(termId, documentDate, amount, decimals, ct);
        }
        else
        {
            schedule = [new DueInstallment(1, documentDate, amount)];
        }

        var item = r with
        {
            CurrencyCode = currency, ExchangeRate = rate, AccountId = accountId, AmountBase = amountBase, DocumentDate = documentDate, PaymentTermId = termId,
            Installments = schedule, Step = r.Step?.Trim() ?? "",
        };
        var line = new JournalLineRequest
        {
            AccountId = accountId,
            BranchId = r.BranchId,
            Debit = r.Debit,
            Credit = r.Credit,
            CurrencyCode = currency,
            ExchangeRate = rate,
            DebitBase = isDebit ? amountBase : null,
            CreditBase = isDebit ? null : amountBase,
            PartnerId = r.PartnerId,
            Description = r.Description,
            Reference = r.SourceNumber ?? r.Reference,
        };
        return new Prepared(item, line, baseDecimals);
    }

    public Task<IReadOnlyList<PartnerItemInfo>> RecordAsync(IReadOnlyList<PartnerItemRequest> items, CancellationToken ct = default) =>
        database.InTransactionAsync(() => RecordCoreAsync(items, ct), ct: ct);

    private async Task<IReadOnlyList<PartnerItemInfo>> RecordCoreAsync(IReadOnlyList<PartnerItemRequest> items, CancellationToken ct)
    {
        if (items.Count == 0)
        {
            return [];
        }

        var prepared = new List<Prepared>(items.Count);
        foreach (var item in items)
        {
            prepared.Add(await PrepareCoreAsync(item, ct));
        }

        var now = time.GetUtcNow();
        var entries = new List<PartnerLedgerEntry>();
        foreach (var source in prepared.GroupBy(p => (p.Item.SourceType, p.Item.SourceId, p.Item.Step)))
        {
            var (type, id, step) = source.Key;
            if (await db.LedgerEntries.AnyAsync(e => e.SourceType == type && e.SourceId == id && e.Step == step && e.ReversalOfEntryId == null, ct))
            {
                throw ApiException.Conflict(PartnersErrorCodes.AlreadyRecorded, details: new { sourceType = type, sourceId = id, step });
            }

            var sequence = 0;
            foreach (var p in source)
            {
                var r = p.Item;
                var sign = r.Debit > 0 ? 1 : -1;
                var schedule = r.Installments!;
                var bases = PaymentSchedule.SplitBase(schedule.Select(s => s.Amount).ToList(), r.AmountBase!.Value, p.BaseDecimals);
                for (var i = 0; i < schedule.Count; i++)
                {
                    entries.Add(new PartnerLedgerEntry
                    {
                        CompanyId = r.CompanyId,
                        BranchId = r.BranchId,
                        PartnerId = r.PartnerId,
                        Role = r.Role,
                        Kind = r.Kind,
                        AccountId = r.AccountId!.Value,
                        SourceType = r.SourceType,
                        SourceId = r.SourceId,
                        SourceNumber = Trim(r.SourceNumber, 60),
                        Step = step,
                        Sequence = ++sequence,
                        Date = r.Date,
                        DocumentDate = r.DocumentDate ?? r.Date,
                        DueDate = schedule[i].DueDate,
                        PaymentTermId = r.PaymentTermId,
                        CurrencyCode = r.CurrencyCode,
                        ExchangeRate = r.ExchangeRate,
                        Amount = sign * schedule[i].Amount,
                        AmountBase = sign * bases[i],
                        Remaining = sign * schedule[i].Amount,
                        RemainingBase = sign * bases[i],
                        IsOpen = true,
                        SalesRepId = r.SalesRepId,
                        Description = Trim(r.Description, 300),
                        Reference = Trim(r.Reference, 100),
                        PostedAt = now,
                        PostedBy = user.UserId,
                    });
                }
            }
        }

        await NumberAsync(entries, ct);
        db.LedgerEntries.AddRange(entries);
        await db.SaveChangesAsync(ct);
        foreach (var source in entries.Select(e => (e.SourceType, e.SourceId, e.Step)).Distinct())
        {
            await VerifyAsync(source.SourceType, source.SourceId, source.Step, ct);
        }

        return entries.Select(e => e.ToInfo()).ToList();
    }

    public Task<PartnerPostingResult> PostAsync(JournalRequest journal, IReadOnlyList<PartnerItemRequest> items, CancellationToken ct = default) =>
        database.InTransactionAsync(async () =>
        {
            var step = journal.Step?.Trim() ?? "";
            if (items.Any(i => i.CompanyId != journal.CompanyId || i.SourceType != journal.SourceType || i.SourceId != journal.SourceId
                               || (i.Step?.Trim() ?? "") != step || i.Date != journal.Date))
            {
                throw ApiException.BadRequest(PartnersErrorCodes.SourceMismatch, "The items belong to the journal's company, source, step and date.");
            }

            var prepared = new List<PreparedPartnerItem>(items.Count);
            foreach (var item in items)
            {
                prepared.Add(await PrepareAsync(item, ct));
            }

            var posted = await poster.PostAsync(journal with { Lines = journal.Lines.Concat(prepared.Select(p => p.Line)).ToList() }, ct);
            var recorded = await RecordCoreAsync(prepared.Select(p => p.Item).ToList(), ct);
            return new PartnerPostingResult(posted, recorded);
        }, ct: ct);

    /// <summary>
    /// The no-drift check (ADR 0007): what a source step's items hold per control account, partner and currency must be
    /// exactly what its journal entries posted there, in both currencies.
    /// </summary>
    private async Task VerifyAsync(string sourceType, Guid sourceId, string step, CancellationToken ct)
    {
        var journal = await ledger.SourcePartnerTotalsAsync(sourceType, sourceId, step, ct);
        var items = await db.LedgerEntries.AsNoTracking()
            .Where(e => e.SourceType == sourceType && e.SourceId == sourceId && e.Step == step)
            .GroupBy(e => new { e.AccountId, e.PartnerId, e.CurrencyCode })
            .Select(g => new { g.Key.AccountId, g.Key.PartnerId, g.Key.CurrencyCode, Amount = g.Sum(e => e.Amount), Base = g.Sum(e => e.AmountBase) })
            .ToListAsync(ct);
        foreach (var i in items)
        {
            var posted = journal.FirstOrDefault(t => t.AccountId == i.AccountId && t.PartnerId == i.PartnerId
                                                     && string.Equals(t.CurrencyCode, i.CurrencyCode, StringComparison.OrdinalIgnoreCase));
            if (posted is null || posted.Net != i.Amount || posted.NetBase != i.Base)
            {
                throw ApiException.Conflict(PartnersErrorCodes.LedgerMismatch, "The open items do not match the document's journal entry.", new
                {
                    sourceType, sourceId, step, i.AccountId, i.PartnerId, currency = i.CurrencyCode,
                    items = new { amount = i.Amount, amountBase = i.Base },
                    journal = posted is null ? null : new { amount = posted.Net, amountBase = posted.NetBase },
                });
            }
        }
    }

    // --------------------------------------------------------------------------------------------
    // Cancelling a document's items
    // --------------------------------------------------------------------------------------------

    public Task<IReadOnlyList<PartnerItemInfo>> ReverseAsync(PartnerReversalRequest request, CancellationToken ct = default) =>
        database.InTransactionAsync(async () =>
        {
            var ids = await db.LedgerEntries.AsNoTracking()
                .Where(e => e.SourceType == request.SourceType && e.SourceId == request.SourceId && (request.Step == null || e.Step == request.Step)
                            && e.ReversalOfEntryId == null)
                .Select(e => e.Id).ToListAsync(ct);
            if (ids.Count == 0)
            {
                throw ApiException.NotFound(PartnersErrorCodes.ItemsNotFound);
            }

            var originals = (await LockAsync(ids, ct)).Where(e => e.ReversedByEntryId == null).OrderBy(e => e.EntryNumber).ToList();
            if (originals.Count == 0)
            {
                throw ApiException.Conflict(PartnersErrorCodes.AlreadyReversed);
            }

            // The cancellation closes the items with a settlement of its own, so it follows the settlement date rules.
            var earliest = originals.Max(e => e.Date);
            var originalIds = originals.Select(e => e.Id).ToList();
            var lastUnapplied = await (from l in db.SettlementLines
                                       join s in db.Settlements on l.SettlementId equals s.Id
                                       where originalIds.Contains(l.EntryId) && s.UnappliedOn != null
                                       select s.UnappliedOn).MaxAsync(ct);
            if (lastUnapplied is { } unappliedOn && unappliedOn > earliest)
            {
                earliest = unappliedOn;
            }

            if (request.Date < earliest)
            {
                throw ApiException.BadRequest(PartnersErrorCodes.SettlementDate, details: new { earliest });
            }

            var settled = originals.Where(e => e.Remaining != e.Amount || e.RemainingBase != e.AmountBase).Select(e => e.Id).ToList();
            if (settled.Count > 0)
            {
                if (!request.UnapplySettlements)
                {
                    throw ApiException.Conflict(PartnersErrorCodes.ItemSettled, "Unapply the item's settlements first.", new { entries = settled });
                }

                var active = await (from l in db.SettlementLines
                                    join s in db.Settlements on l.SettlementId equals s.Id
                                    where settled.Contains(l.EntryId) && s.Status == SettlementStatus.Applied
                                    select s.Id).Distinct().ToListAsync(ct);
                foreach (var settlementId in active)
                {
                    await UnapplyCoreAsync(settlementId, request.Date, request.Description ?? "Cancelled document", ct);
                }
            }

            if (request.ReverseJournal)
            {
                await poster.ReverseAsync(new JournalReversalRequest
                {
                    SourceType = request.SourceType,
                    SourceId = request.SourceId,
                    Step = request.Step,
                    Date = request.Date,
                    ReversalSourceType = request.ReversalSourceType,
                    ReversalSourceId = request.ReversalSourceId,
                    ReversalSourceNumber = request.ReversalSourceNumber,
                    Description = request.Description,
                }, ct);
            }

            var now = time.GetUtcNow();
            var mirrors = new List<PartnerLedgerEntry>();
            foreach (var original in originals)
            {
                var mirror = new PartnerLedgerEntry
                {
                    CompanyId = original.CompanyId,
                    BranchId = original.BranchId,
                    PartnerId = original.PartnerId,
                    Role = original.Role,
                    Kind = original.Kind,
                    AccountId = original.AccountId,
                    SourceType = request.ReversalSourceType ?? original.SourceType,
                    SourceId = request.ReversalSourceId ?? original.SourceId,
                    SourceNumber = Trim(request.ReversalSourceNumber ?? original.SourceNumber, 60),
                    Step = original.Step,
                    Sequence = original.Sequence,
                    Date = request.Date,
                    DocumentDate = request.Date,
                    DueDate = request.Date,
                    CurrencyCode = original.CurrencyCode,
                    ExchangeRate = original.ExchangeRate,
                    Amount = -original.Amount,
                    AmountBase = -original.AmountBase,
                    Remaining = 0,
                    RemainingBase = 0,
                    IsOpen = false,
                    ClosedOn = request.Date,
                    ReversalOfEntryId = original.Id,
                    SalesRepId = original.SalesRepId,
                    Description = Trim(request.Description ?? original.Description, 300),
                    Reference = original.Reference,
                    PostedAt = now,
                    PostedBy = user.UserId,
                };
                mirrors.Add(mirror);
                original.ReversedByEntryId = mirror.Id;
                original.Remaining = 0;
                original.RemainingBase = 0;
                original.IsOpen = false;
                original.ClosedOn = request.Date;
            }

            await NumberAsync(mirrors, ct);
            db.LedgerEntries.AddRange(mirrors);
            foreach (var group in originals.GroupBy(o => (o.CompanyId, o.PartnerId, o.Role, o.CurrencyCode)))
            {
                var settlement = new Settlement
                {
                    Number = await NextSettlementNumberAsync(ct),
                    CompanyId = group.Key.CompanyId,
                    PartnerId = group.Key.PartnerId,
                    Role = group.Key.Role,
                    CurrencyCode = group.Key.CurrencyCode,
                    Date = request.Date,
                    BranchId = group.First().BranchId,
                    Kind = SettlementKind.Reversal,
                    SourceType = request.ReversalSourceType ?? request.SourceType,
                    SourceId = request.ReversalSourceId ?? request.SourceId,
                    SourceNumber = Trim(request.ReversalSourceNumber, 60),
                    Amount = group.Sum(o => Math.Abs(o.Amount)),
                };
                foreach (var original in group)
                {
                    var mirror = mirrors.First(m => m.ReversalOfEntryId == original.Id);
                    settlement.Lines.Add(new SettlementLine { SettlementId = settlement.Id, EntryId = original.Id, Amount = original.Amount, AmountBase = original.AmountBase });
                    settlement.Lines.Add(new SettlementLine { SettlementId = settlement.Id, EntryId = mirror.Id, Amount = mirror.Amount, AmountBase = mirror.AmountBase });
                }

                db.Settlements.Add(settlement);
            }

            await db.SaveChangesAsync(ct);
            foreach (var source in mirrors.Select(m => (m.SourceType, m.SourceId, m.Step)).Distinct())
            {
                await VerifyAsync(source.SourceType, source.SourceId, source.Step, ct);
            }

            return (IReadOnlyList<PartnerItemInfo>)mirrors.Select(m => m.ToInfo()).ToList();
        }, ct: ct);

    // --------------------------------------------------------------------------------------------
    // Settlement
    // --------------------------------------------------------------------------------------------

    public Task<SettlementInfo> SettleAsync(SettlementRequest request, CancellationToken ct = default) =>
        database.InTransactionAsync(() => SettleCoreAsync(request, ct), ct: ct);

    private async Task<SettlementInfo> SettleCoreAsync(SettlementRequest request, CancellationToken ct)
    {
        if (request.Allocations is not { Count: >= 2 })
        {
            throw ApiException.BadRequest(PartnersErrorCodes.InvalidAllocation, "A settlement matches at least two items.");
        }

        var ids = request.Allocations.Select(a => a.EntryId).Distinct().ToList();
        var entries = await LockAsync(ids, ct);
        if (entries.Count != ids.Count)
        {
            throw ApiException.NotFound(PartnersErrorCodes.EntryNotFound);
        }

        var first = entries[0];
        if (entries.Any(e => e.CompanyId != first.CompanyId || e.PartnerId != first.PartnerId || e.Role != first.Role || e.CurrencyCode != first.CurrencyCode))
        {
            throw ApiException.BadRequest(PartnersErrorCodes.MixedSettlement, "A settlement matches items of one company, partner, role and currency.");
        }

        // P11: a document on payment hold (three-way match) is not paid, matched or applied until the hold is released.
        var sourceIds = entries.Select(e => e.SourceId).Distinct().ToList();
        var holds = await db.PaymentHolds.AsNoTracking().Where(h => h.ReleasedAt == null && sourceIds.Contains(h.SourceId)).ToListAsync(ct);
        if (holds.FirstOrDefault(h => entries.Any(e => e.SourceType == h.SourceType && e.SourceId == h.SourceId)) is { } hold)
        {
            throw ApiException.Conflict(PartnersErrorCodes.ItemOnHold, $"{hold.SourceNumber ?? hold.SourceType} is on payment hold: {hold.Reason}",
                new { source = hold.SourceType, sourceId = hold.SourceId, number = hold.SourceNumber, reason = hold.Reason });
        }

        // Dated on or after every item and after any earlier unapply of them, so no date ever sees an item over-applied.
        var earliest = entries.Max(e => e.Date);
        var lastUnapplied = await (from l in db.SettlementLines
                                   join s in db.Settlements on l.SettlementId equals s.Id
                                   where ids.Contains(l.EntryId) && s.UnappliedOn != null
                                   select s.UnappliedOn).MaxAsync(ct);
        if (lastUnapplied is { } u && u > earliest)
        {
            earliest = u;
        }

        if (request.Date < earliest)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.SettlementDate, details: new { earliest });
        }

        var baseCurrency = await rates.BaseCurrencyAsync(first.CompanyId, ct);
        var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
        var result = SettlementMath.Settle(entries.Select(ToOpenItem).ToList(), request.Allocations, baseDecimals);
        var latest = entries.OrderByDescending(e => e.Date).ThenByDescending(e => e.EntryNumber).First();
        var branchId = request.BranchId ?? latest.BranchId;
        var settlement = new Settlement
        {
            Number = await NextSettlementNumberAsync(ct),
            CompanyId = first.CompanyId,
            PartnerId = first.PartnerId,
            Role = first.Role,
            CurrencyCode = first.CurrencyCode,
            Date = request.Date,
            BranchId = branchId,
            Kind = request.SourceType is null ? SettlementKind.Manual : SettlementKind.Document,
            SourceType = request.SourceType,
            SourceId = request.SourceId,
            SourceNumber = Trim(request.SourceNumber, 60),
            Amount = result.Amount,
            FxDifference = result.FxDifference,
            Notes = Trim(request.Notes, 500),
        };

        foreach (var c in result.Lines)
        {
            var entry = entries.First(e => e.Id == c.EntryId);
            entry.Remaining -= c.Amount;
            entry.RemainingBase -= c.AmountBase;
            entry.IsOpen = entry.Remaining != 0;
            settlement.Lines.Add(new SettlementLine { SettlementId = settlement.Id, EntryId = c.EntryId, Amount = c.Amount, AmountBase = c.AmountBase });
        }

        var closing = entries.Where(e => !e.IsOpen).Select(e => e.Id).ToList();
        if (closing.Count > 0)
        {
            var lastDates = await (from l in db.SettlementLines
                                   join s in db.Settlements on l.SettlementId equals s.Id
                                   where closing.Contains(l.EntryId) && s.Status == SettlementStatus.Applied
                                   group s.Date by l.EntryId
                                   into g
                                   select new { EntryId = g.Key, Last = g.Max() }).ToDictionaryAsync(x => x.EntryId, x => x.Last, ct);
            foreach (var entry in entries.Where(e => !e.IsOpen))
            {
                entry.ClosedOn = lastDates.TryGetValue(entry.Id, out var last) && last > request.Date ? last : request.Date;
            }
        }

        if (result.Deltas.Count > 0)
        {
            var rate = string.Equals(first.CurrencyCode, baseCurrency, StringComparison.OrdinalIgnoreCase) ? 1m : latest.ExchangeRate;
            var description = $"تسوية رقم {settlement.Number} | Settlement {settlement.Number}";
            var lines = SettlementMath.ControlLines(result.Deltas).Select(l => new JournalLineRequest
            {
                AccountId = l.AccountId,
                BranchId = branchId,
                Debit = l.Debit,
                Credit = l.Credit,
                DebitBase = l.DebitBase,
                CreditBase = l.CreditBase,
                CurrencyCode = first.CurrencyCode,
                ExchangeRate = rate,
                PartnerId = first.PartnerId,
                Description = description,
            }).ToList();
            if (await rates.RealizedDifferenceLineAsync(first.CompanyId, branchId, result.FxDifference, ct) is { } fx)
            {
                lines.Add(fx with { PartnerId = first.PartnerId, Description = $"فروق عملة محققة - تسوية {settlement.Number} | Realized FX, settlement {settlement.Number}" });
            }

            var posted = await poster.PostAsync(new JournalRequest
            {
                CompanyId = first.CompanyId,
                Date = request.Date,
                SourceType = PartnerSourceTypes.Settlement,
                SourceId = settlement.Id,
                SourceNumber = $"STL-{settlement.Number}",
                Description = description,
                Reference = request.SourceNumber,
                CurrencyCode = baseCurrency,
                ExchangeRate = 1m,
                Origin = JournalOrigin.System,
                Kind = JournalEntryKind.Standard,
                Lines = lines,
            }, ct);
            settlement.JournalEntryId = posted.EntryId;
        }

        db.Settlements.Add(settlement);
        await db.SaveChangesAsync(ct);
        return settlement.ToInfo();
    }

    public Task<SettlementInfo> UnapplyAsync(Guid settlementId, DateOnly date, string? reason = null, CancellationToken ct = default) =>
        database.InTransactionAsync(() => UnapplyCoreAsync(settlementId, date, reason, ct), ct: ct);

    private async Task<SettlementInfo> UnapplyCoreAsync(Guid settlementId, DateOnly date, string? reason, CancellationToken ct)
    {
        var settlement = await db.Settlements
                             .FromSqlInterpolated($"SELECT * FROM [bp].[Settlements] WITH (UPDLOCK, ROWLOCK) WHERE [Id] = {settlementId}")
                             .Include(s => s.Lines).FirstOrDefaultAsync(ct)
                         ?? throw ApiException.NotFound(PartnersErrorCodes.SettlementNotFound);
        if (settlement.Status == SettlementStatus.Unapplied)
        {
            throw ApiException.Conflict(PartnersErrorCodes.AlreadyUnapplied);
        }

        if (settlement.Kind == SettlementKind.Reversal)
        {
            throw ApiException.Conflict(PartnersErrorCodes.SettlementLocked, "A cancellation's settlement stays.");
        }

        if (date < settlement.Date)
        {
            throw ApiException.BadRequest(PartnersErrorCodes.SettlementDate, details: new { earliest = settlement.Date });
        }

        var entries = await LockAsync(settlement.Lines.Select(l => l.EntryId).Distinct().ToList(), ct);
        foreach (var line in settlement.Lines)
        {
            var entry = entries.First(e => e.Id == line.EntryId);
            entry.Remaining += line.Amount;
            entry.RemainingBase += line.AmountBase;
            entry.IsOpen = entry.Remaining != 0 || entry.RemainingBase != 0;
            if (entry.IsOpen)
            {
                entry.ClosedOn = null;
            }
        }

        if (settlement.JournalEntryId is not null)
        {
            await poster.ReverseAsync(new JournalReversalRequest
            {
                SourceType = PartnerSourceTypes.Settlement,
                SourceId = settlement.Id,
                Date = date,
                Description = $"إلغاء تسوية رقم {settlement.Number} | Settlement {settlement.Number} unapplied",
            }, ct);
        }

        settlement.Status = SettlementStatus.Unapplied;
        settlement.UnappliedOn = date;
        settlement.UnappliedAt = time.GetUtcNow();
        settlement.UnappliedBy = user.UserId;
        settlement.UnapplyReason = Trim(reason, 500);
        await db.SaveChangesAsync(ct);
        return settlement.ToInfo();
    }

    public Task<SettlementInfo?> ApplyOldestFirstAsync(Guid entryId, DateOnly date, string? sourceType = null, Guid? sourceId = null, string? sourceNumber = null,
        CancellationToken ct = default) =>
        database.InTransactionAsync(async () =>
        {
            var entry = await db.LedgerEntries.AsNoTracking().FirstOrDefaultAsync(e => e.Id == entryId, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.EntryNotFound);
            if (!entry.IsOpen || await IsHeldAsync(entry, ct))
            {
                return null;
            }

            // Items on payment hold are skipped (P11).
            var others = await NotHeld(db.LedgerEntries.AsNoTracking()
                .Where(e => e.CompanyId == entry.CompanyId && e.PartnerId == entry.PartnerId && e.Role == entry.Role && e.CurrencyCode == entry.CurrencyCode
                            && e.IsOpen && e.Date <= date && e.Id != entry.Id))
                .ToListAsync(ct);
            var matches = AutoMatch.Suggest(others.Append(entry).Select(ToOpenItem).ToList(), entry.Id);
            if (matches.Count == 0)
            {
                return null;
            }

            return (SettlementInfo?)await SettleCoreAsync(new SettlementRequest
            {
                Date = date, Allocations = AutoMatch.Allocations(matches), SourceType = sourceType, SourceId = sourceId, SourceNumber = sourceNumber,
            }, ct);
        }, ct: ct);

    public async Task<SettlementSuggestion> SuggestAsync(SettlementSuggestionRequest request, CancellationToken ct = default)
    {
        var currency = request.CurrencyCode.Trim().ToUpperInvariant();
        var query = db.LedgerEntries.AsNoTracking().Where(e => e.CompanyId == request.CompanyId && e.PartnerId == request.PartnerId && e.Role == request.Role
                                                              && e.CurrencyCode == currency && e.IsOpen);
        if (request.Date is { } date)
        {
            query = query.Where(e => e.Date <= date);
        }

        var matches = AutoMatch.Suggest((await NotHeld(query).ToListAsync(ct)).Select(ToOpenItem).ToList(), request.EntryId);
        return new SettlementSuggestion(matches, AutoMatch.Allocations(matches), matches.Sum(m => m.Amount));
    }

    /// <summary>Items whose document has no active payment hold.</summary>
    private IQueryable<PartnerLedgerEntry> NotHeld(IQueryable<PartnerLedgerEntry> query) =>
        query.Where(e => !db.PaymentHolds.Any(h => h.ReleasedAt == null && h.SourceType == e.SourceType && h.SourceId == e.SourceId));

    private Task<bool> IsHeldAsync(PartnerLedgerEntry entry, CancellationToken ct) =>
        db.PaymentHolds.AnyAsync(h => h.ReleasedAt == null && h.SourceType == entry.SourceType && h.SourceId == entry.SourceId, ct);

    // --------------------------------------------------------------------------------------------
    // Reads
    // --------------------------------------------------------------------------------------------

    public async Task<PartnerBalance> BalanceAsync(Guid companyId, Guid partnerId, PartnerRole role, DateOnly? asOf = null, CancellationToken ct = default)
    {
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var open = await queries.OpenAtAsync(companyId, db.LedgerEntries.Where(e => e.CompanyId == companyId && e.PartnerId == partnerId && e.Role == role), asOf, ct);
        var byCurrency = open.GroupBy(o => o.Entry.CurrencyCode)
            .Select(g => new CurrencyBalance(g.Key, g.Sum(o => o.Remaining), g.Sum(o => o.RemainingBase)))
            .OrderBy(c => c.CurrencyCode, StringComparer.Ordinal).ToList();
        return new PartnerBalance(companyId, partnerId, role, asOf, baseCurrency, byCurrency.Sum(c => c.BalanceBase), byCurrency);
    }

    public async Task<IReadOnlyList<PartnerItemInfo>> OpenItemsAsync(Guid companyId, Guid partnerId, PartnerRole role, DateOnly? asOf = null, CancellationToken ct = default) =>
        await queries.MarkHeldAsync((await queries.OpenAtAsync(companyId, db.LedgerEntries.Where(e => e.CompanyId == companyId && e.PartnerId == partnerId && e.Role == role), asOf, ct))
            .OrderBy(o => o.Entry.DueDate).ThenBy(o => o.Entry.Date).ThenBy(o => o.Entry.EntryNumber)
            .Select(o => o.Entry.ToInfo() with { Remaining = o.Remaining, RemainingBase = o.RemainingBase, IsOpen = o.Remaining != 0 })
            .ToList(), ct);

    public async Task<IReadOnlyList<PartnerItemInfo>> ItemsForSourceAsync(string sourceType, Guid sourceId, CancellationToken ct = default)
    {
        var own = db.LedgerEntries.Where(e => e.SourceType == sourceType && e.SourceId == sourceId).Select(e => e.Id);
        return await queries.MarkHeldAsync((await db.LedgerEntries.AsNoTracking()
                .Where(e => (e.SourceType == sourceType && e.SourceId == sourceId) || (e.ReversalOfEntryId != null && own.Contains(e.ReversalOfEntryId.Value)))
                .OrderBy(e => e.EntryNumber).ToListAsync(ct))
            .Select(e => e.ToInfo()).ToList(), ct);
    }

    public async Task<CreditExposure> CreditExposureAsync(Guid companyId, Guid partnerId, DateOnly asOf, CancellationToken ct = default)
    {
        var baseCurrency = await rates.BaseCurrencyAsync(companyId, ct);
        var open = await queries.OpenAtAsync(companyId,
            db.LedgerEntries.Where(e => e.CompanyId == companyId && e.PartnerId == partnerId && e.Role == PartnerRole.Customer), asOf, ct);
        var overdue = open.Where(o => o.Remaining > 0 && o.Entry.DueDate < asOf).ToList();
        var oldest = overdue.Count == 0 ? (DateOnly?)null : overdue.Min(o => o.Entry.DueDate);
        return new CreditExposure(companyId, partnerId, asOf, baseCurrency,
            open.Sum(o => o.RemainingBase),
            open.Where(o => o.Remaining > 0).Sum(o => o.RemainingBase),
            open.Where(o => o.Remaining < 0).Sum(o => o.RemainingBase),
            overdue.Sum(o => o.RemainingBase),
            overdue.Count,
            oldest is { } d ? Aging.DaysOverdue(d, asOf) : 0,
            oldest);
    }

    public async Task<IReadOnlyList<SourceCollection>> CollectionsAsync(Guid companyId, string sourceType, DateOnly from, DateOnly to, CancellationToken ct = default)
    {
        var settlements = await db.Settlements.AsNoTracking().Include(s => s.Lines)
            .Where(s => s.CompanyId == companyId && s.Role == PartnerRole.Customer && s.Kind != SettlementKind.Reversal && s.Date >= from && s.Date <= to
                        && (s.UnappliedOn == null || s.UnappliedOn > to))
            .ToListAsync(ct);
        var entryIds = settlements.SelectMany(s => s.Lines).Select(l => l.EntryId).Distinct().ToList();
        var entries = new Dictionary<Guid, PartnerLedgerEntry>();
        foreach (var chunk in entryIds.Chunk(1000))
        {
            foreach (var e in await db.LedgerEntries.AsNoTracking().Where(e => chunk.Contains(e.Id)).ToListAsync(ct))
            {
                entries[e.Id] = e;
            }
        }

        var result = new List<SourceCollection>();
        foreach (var s in settlements)
        {
            var lines = s.Lines.Where(l => entries.ContainsKey(l.EntryId)).Select(l => (Line: l, Entry: entries[l.EntryId])).ToList();
            var credits = lines.Where(x => x.Entry.Amount < 0).ToList();
            var creditBase = credits.Sum(x => Math.Abs(x.Line.AmountBase));
            var cashBase = credits.Where(x => x.Entry.Kind is PartnerEntryKind.Payment or PartnerEntryKind.Advance or PartnerEntryKind.Refund)
                .Sum(x => Math.Abs(x.Line.AmountBase));
            if (creditBase == 0 || cashBase == 0)
            {
                continue;
            }

            foreach (var (line, entry) in lines.Where(x => x.Entry.Amount > 0 && x.Entry.SourceType == sourceType && x.Entry.ReversalOfEntryId == null))
            {
                var amount = Math.Round(Math.Abs(line.AmountBase) * cashBase / creditBase, 2, MidpointRounding.AwayFromZero);
                if (amount != 0)
                {
                    result.Add(new SourceCollection(entry.Id, entry.SourceType, entry.SourceId, entry.PartnerId, entry.SalesRepId, s.Date, amount));
                }
            }
        }

        return result;
    }

    // --------------------------------------------------------------------------------------------

    private async Task<Partner?> PartnerAsync(Guid id, CancellationToken ct)
    {
        if (!_partners.TryGetValue(id, out var partner))
        {
            partner = await db.Partners.AsNoTracking().Include(p => p.Roles).FirstOrDefaultAsync(p => p.Id == id, ct);
            _partners[id] = partner;
        }

        return partner;
    }

    /// <summary>Loads items with an update lock held to commit, so two settlements of the same item run one after the other.</summary>
    private async Task<List<PartnerLedgerEntry>> LockAsync(IReadOnlyList<Guid> ids, CancellationToken ct)
    {
        if (ids.Count == 0)
        {
            return [];
        }

        var placeholders = string.Join(", ", ids.Select((_, i) => $"{{{i}}}"));
#pragma warning disable EF1002 // only parameter placeholders are concatenated
        return await db.LedgerEntries.FromSqlRaw($"SELECT * FROM [bp].[LedgerEntries] WITH (UPDLOCK, ROWLOCK) WHERE [Id] IN ({placeholders})",
            ids.Cast<object>().ToArray()).ToListAsync(ct);
#pragma warning restore EF1002
    }

    private async Task NumberAsync(IReadOnlyList<PartnerLedgerEntry> entries, CancellationToken ct)
    {
        if (entries.Count == 0)
        {
            return;
        }

        var numbers = await db.Database.SqlQuery<long>(
                $"SELECT NEXT VALUE FOR [bp].[EntryNumbers] AS [Value] FROM (SELECT TOP ({entries.Count}) 1 AS [X] FROM sys.all_columns AS [A] CROSS JOIN sys.all_columns AS [B]) AS [T]")
            .ToListAsync(ct);
        numbers.Sort();
        for (var i = 0; i < entries.Count; i++)
        {
            entries[i].EntryNumber = numbers[i];
        }
    }

    private async Task<long> NextSettlementNumberAsync(CancellationToken ct) =>
        (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [bp].[SettlementNumbers] AS [Value]").ToListAsync(ct))[0];

    private static OpenItem ToOpenItem(PartnerLedgerEntry e) => new(e.Id, e.AccountId, e.Remaining, e.RemainingBase, e.Date, e.DueDate, e.EntryNumber);

    private static string? Trim(string? value, int max) =>
        string.IsNullOrWhiteSpace(value) ? null : value.Trim() is var t && t.Length > max ? t[..max] : value.Trim();
}
