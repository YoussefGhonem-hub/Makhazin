using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Partners.Application;

public sealed record PartnerRoleDto(PartnerRole Role, Guid? PaymentTermId = null);

public sealed record PartnerAddressDto(Guid? Id, AddressKind Kind, string? Street, string? BuildingNumber, string? District, string? City, string? Governorate,
    string? PostalCode, string? AdditionalNumber, string? Country, bool IsDefault);

public sealed record PartnerContactDto(Guid? Id, string Name, string? JobTitle, string? Phone, string? Mobile, string? Email, bool IsPrimary);

public sealed record PartnerBankAccountDto(Guid? Id, string BankName, string? AccountName, string? AccountNumber, string? Iban, string? SwiftCode, string? CurrencyCode,
    bool IsDefault);

/// <summary>A new or changed partner. An empty code gets the next <c>P-00001</c> number.</summary>
public sealed record SavePartnerRequest(
    string? Code,
    string NameAr,
    string? NameEn,
    PartnerType Type,
    IReadOnlyList<PartnerRoleDto> Roles,
    string? Country = null,
    string? TaxNumber = null,
    string? NationalId = null,
    string? CommercialRegistration = null,
    string? Region = null,
    string? CurrencyCode = null,
    Guid? PartnerGroupId = null,
    Guid? PaymentTermId = null,
    string? Email = null,
    string? Phone = null,
    string? Mobile = null,
    string? Website = null,
    string? Notes = null,
    bool IsActive = true,
    IReadOnlyList<PartnerAddressDto>? Addresses = null,
    IReadOnlyList<PartnerContactDto>? Contacts = null,
    IReadOnlyList<PartnerBankAccountDto>? BankAccounts = null,
    string? RowVersion = null);

/// <summary>Another partner with the same tax number or phone (a warning, not an error: branches of one company share a tax number).</summary>
public sealed record DuplicateWarning(string Field, Guid PartnerId, string Code, string NameAr, string NameEn);

public sealed record PartnerDto(
    Guid Id,
    string Code,
    string NameAr,
    string NameEn,
    PartnerType Type,
    bool IsCustomer,
    bool IsVendor,
    IReadOnlyList<PartnerRoleDto> Roles,
    string Country,
    string? TaxNumber,
    string? NationalId,
    string? CommercialRegistration,
    string? Region,
    string? CurrencyCode,
    Guid? PartnerGroupId,
    Guid? PaymentTermId,
    string? Email,
    string? Phone,
    string? Mobile,
    string? Website,
    string? Notes,
    bool IsActive,
    IReadOnlyList<PartnerAddressDto> Addresses,
    IReadOnlyList<PartnerContactDto> Contacts,
    IReadOnlyList<PartnerBankAccountDto> BankAccounts,
    DateTimeOffset CreatedAt,
    string RowVersion,
    IReadOnlyList<DuplicateWarning> Warnings);

public sealed record CheckPartnerRequest(Guid? PartnerId, PartnerType Type, string? Country, string? TaxNumber, string? NationalId, string? CommercialRegistration,
    string? Phone, string? Mobile);

public sealed record CheckPartnerResult(IReadOnlyList<IdError> Errors, IReadOnlyList<DuplicateWarning> Duplicates);

/// <summary>
/// P13: a walk-in customer created at the till (a person with a name and a mobile). Idempotent by the till's id; a mobile some customer already
/// has gives that customer back, so an offline till that created the same person twice ends up with one partner.
/// </summary>
internal sealed class QuickCustomers(PartnersDbContext db, PartnerMasterService master) : IQuickCustomers
{
    public async Task<PartnerInfo> CreateAsync(QuickCustomerRequest request, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(request.Name))
        {
            throw ApiException.Validation("name", "REQUIRED");
        }

        if (await FindAsync(p => p.Id == request.Id, ct) is { } same)
        {
            return same;
        }

        if (PhoneKeys.Normalize(request.Mobile) is { } key
            && await FindAsync(p => (p.MobileKey == key || p.PhoneKey == key) && p.Roles.Any(r => r.Role == PartnerRole.Customer), ct) is { } known)
        {
            return known;
        }

        var name = request.Name.Trim();
        var partner = await master.CreateAsync(new SavePartnerRequest(null, name.Length > 200 ? name[..200] : name, request.NameEn, PartnerType.Person,
            [new PartnerRoleDto(PartnerRole.Customer)], request.Country, Mobile: request.Mobile?.Trim()), ct, request.Id);
        return PartnerDirectory.ToInfo(partner);
    }

    private async Task<PartnerInfo?> FindAsync(System.Linq.Expressions.Expression<Func<Partner, bool>> predicate, CancellationToken ct) =>
        await db.Partners.AsNoTracking().Include(p => p.Roles).Include(p => p.Addresses).Where(predicate).OrderBy(p => p.Code).FirstOrDefaultAsync(ct) is { } p
            ? PartnerDirectory.ToInfo(p)
            : null;
}

/// <summary>Partner master data: validation per country, duplicate warnings, codes, search keys.</summary>
public sealed class PartnerMasterService(PartnersDbContext db, ITenantContext tenant)
{
    public async Task<Partner> CreateAsync(SavePartnerRequest request, CancellationToken ct, Guid? id = null)
    {
        var partner = id is { } given ? new Partner { Id = given } : new Partner();
        await ApplyAsync(partner, request, ct);
        partner.Code = string.IsNullOrWhiteSpace(request.Code) ? await NextCodeAsync(ct) : request.Code.Trim();
        await EnsureCodeFreeAsync(partner.Code, null, ct);
        Index(partner);
        db.Partners.Add(partner);
        await db.SaveChangesAsync(ct);
        return partner;
    }

    public async Task<Partner> UpdateAsync(Partner partner, SavePartnerRequest request, CancellationToken ct)
    {
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(partner).Property(p => p.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        foreach (var role in partner.Roles.Where(r => request.Roles.All(x => x.Role != r.Role)).ToList())
        {
            if (await db.LedgerEntries.AnyAsync(e => e.PartnerId == partner.Id && e.Role == role.Role, ct))
            {
                throw ApiException.Conflict(PartnersErrorCodes.RoleHasEntries, details: new { role = role.Role.ToString() });
            }
        }

        await ApplyAsync(partner, request, ct);
        if (!string.IsNullOrWhiteSpace(request.Code) && request.Code.Trim() != partner.Code)
        {
            partner.Code = request.Code.Trim();
            await EnsureCodeFreeAsync(partner.Code, partner.Id, ct);
        }

        Index(partner);
        await db.SaveChangesAsync(ct);
        return partner;
    }

    public Task<Partner?> FindAsync(Guid id, bool tracking, CancellationToken ct)
    {
        var query = db.Partners.Include(p => p.Roles).Include(p => p.Addresses).Include(p => p.Contacts).Include(p => p.BankAccounts).AsSplitQuery();
        return (tracking ? query : query.AsNoTracking()).FirstOrDefaultAsync(p => p.Id == id, ct);
    }

    /// <summary>Format errors of the tax ids, and other partners with the same tax number, phone or mobile.</summary>
    public async Task<CheckPartnerResult> CheckAsync(CheckPartnerRequest request, CancellationToken ct)
    {
        var country = Country(request.Country);
        var errors = TaxIds.Check(country, request.Type, request.TaxNumber, request.NationalId, request.CommercialRegistration);
        var duplicates = await DuplicatesAsync(request.PartnerId, TaxIds.Normalize(request.TaxNumber, country, request.Type),
            PhoneKeys.Normalize(request.Phone), PhoneKeys.Normalize(request.Mobile), ct);
        return new CheckPartnerResult(errors, duplicates);
    }

    public async Task<IReadOnlyList<DuplicateWarning>> DuplicatesAsync(Guid? except, string? taxKey, string? phoneKey, string? mobileKey, CancellationToken ct)
    {
        var warnings = new List<DuplicateWarning>();
        if (taxKey is not null)
        {
            warnings.AddRange(await db.Partners.AsNoTracking().Where(p => p.TaxKey == taxKey && p.Id != except).Take(10)
                .Select(p => new DuplicateWarning("taxNumber", p.Id, p.Code, p.NameAr, p.NameEn)).ToListAsync(ct));
        }

        foreach (var (field, key) in new[] { ("phone", phoneKey), ("mobile", mobileKey) })
        {
            if (key is not null)
            {
                warnings.AddRange(await db.Partners.AsNoTracking().Where(p => (p.PhoneKey == key || p.MobileKey == key) && p.Id != except).Take(10)
                    .Select(p => new DuplicateWarning(field, p.Id, p.Code, p.NameAr, p.NameEn)).ToListAsync(ct));
            }
        }

        return warnings.DistinctBy(w => (w.Field, w.PartnerId)).ToList();
    }

    public Task<IReadOnlyList<DuplicateWarning>> DuplicatesOfAsync(Partner p, CancellationToken ct) => DuplicatesAsync(p.Id, p.TaxKey, p.PhoneKey, p.MobileKey, ct);

    public static PartnerDto ToDto(Partner p, IReadOnlyList<DuplicateWarning> warnings) => new(
        p.Id, p.Code, p.NameAr, p.NameEn, p.Type, p.Has(PartnerRole.Customer), p.Has(PartnerRole.Vendor),
        p.Roles.OrderBy(r => r.Role).Select(r => new PartnerRoleDto(r.Role, r.PaymentTermId)).ToList(),
        p.Country, p.TaxNumber, p.NationalId, p.CommercialRegistration, p.Region, p.CurrencyCode, p.PartnerGroupId, p.PaymentTermId, p.Email, p.Phone, p.Mobile,
        p.Website, p.Notes, p.IsActive,
        p.Addresses.OrderByDescending(a => a.IsDefault).ThenBy(a => a.Kind).Select(a => new PartnerAddressDto(a.Id, a.Kind, a.Street, a.BuildingNumber, a.District, a.City,
            a.Governorate, a.PostalCode, a.AdditionalNumber, a.Country, a.IsDefault)).ToList(),
        p.Contacts.OrderByDescending(c => c.IsPrimary).ThenBy(c => c.Name).Select(c => new PartnerContactDto(c.Id, c.Name, c.JobTitle, c.Phone, c.Mobile, c.Email, c.IsPrimary))
            .ToList(),
        p.BankAccounts.OrderByDescending(b => b.IsDefault).ThenBy(b => b.BankName).Select(b => new PartnerBankAccountDto(b.Id, b.BankName, b.AccountName, b.AccountNumber,
            b.Iban, b.SwiftCode, b.CurrencyCode, b.IsDefault)).ToList(),
        p.CreatedAt, Convert.ToBase64String(p.RowVersion), warnings);

    /// <summary>Fills the search and duplicate keys from the partner's fields.</summary>
    public static void Index(Partner p)
    {
        p.TaxKey = p.TaxNumber;
        p.PhoneKey = PhoneKeys.Normalize(p.Phone);
        p.MobileKey = PhoneKeys.Normalize(p.Mobile);
        var text = ArabicText.Normalize(string.Join(' ', new[] { p.Code, p.NameAr, p.NameEn, p.TaxNumber, p.NationalId, p.CommercialRegistration, p.PhoneKey,
            p.MobileKey, p.Phone, p.Mobile, p.Email }.Where(s => !string.IsNullOrWhiteSpace(s))));
        p.SearchText = text.Length > 1000 ? text[..1000] : text;
    }

    private string Country(string? country) =>
        string.IsNullOrWhiteSpace(country) ? (tenant.HasTenant ? tenant.Tenant.Country : "EG").ToUpperInvariant() : country.Trim().ToUpperInvariant();

    private async Task ApplyAsync(Partner p, SavePartnerRequest r, CancellationToken ct)
    {
        var country = Country(r.Country);
        var errors = TaxIds.Check(country, r.Type, r.TaxNumber, r.NationalId, r.CommercialRegistration);
        if (errors.Count > 0)
        {
            throw ApiException.Validation(errors.GroupBy(e => e.Field).ToDictionary(g => g.Key, g => g.Select(e => e.Code).ToArray()));
        }

        if (r.Roles.Count == 0)
        {
            throw ApiException.Validation("roles", PartnersErrorCodes.RoleRequired);
        }

        if (r.PartnerGroupId is { } group && !await db.PartnerGroups.AnyAsync(g => g.Id == group, ct))
        {
            throw ApiException.Validation("partnerGroupId", PartnersErrorCodes.GroupNotFound);
        }

        var termIds = r.Roles.Select(x => x.PaymentTermId).Append(r.PaymentTermId).Where(x => x is not null).Select(x => x!.Value).Distinct().ToList();
        if (termIds.Count > 0 && await db.PaymentTerms.CountAsync(t => termIds.Contains(t.Id), ct) != termIds.Count)
        {
            throw ApiException.Validation("paymentTermId", PartnersErrorCodes.PaymentTermNotFound);
        }

        p.NameAr = r.NameAr.Trim();
        p.NameEn = string.IsNullOrWhiteSpace(r.NameEn) ? p.NameAr : r.NameEn.Trim();
        p.Type = r.Type;
        p.Country = country;
        p.TaxNumber = TaxIds.Normalize(r.TaxNumber, country, r.Type);
        p.NationalId = TaxIds.Normalize(r.NationalId, country, r.Type);
        p.CommercialRegistration = TaxIds.Normalize(r.CommercialRegistration, country, r.Type);
        p.Region = Clean(r.Region);
        p.CurrencyCode = Clean(r.CurrencyCode)?.ToUpperInvariant();
        p.PartnerGroupId = r.PartnerGroupId;
        p.PaymentTermId = r.PaymentTermId;
        p.Email = Clean(r.Email);
        p.Phone = Clean(r.Phone);
        p.Mobile = Clean(r.Mobile);
        p.Website = Clean(r.Website);
        p.Notes = Clean(r.Notes);
        p.IsActive = r.IsActive;

        Sync(p.Roles, r.Roles.DistinctBy(x => x.Role).ToList(), (e, d) => e.Role == d.Role, d => new PartnerRoleProfile { PartnerId = p.Id, Role = d.Role },
            (e, d) => e.PaymentTermId = d.PaymentTermId);
        Sync(p.Addresses, r.Addresses ?? [], (e, d) => e.Id == d.Id, _ => new PartnerAddress { PartnerId = p.Id }, (e, d) =>
        {
            e.Kind = d.Kind;
            e.Street = Clean(d.Street);
            e.BuildingNumber = Clean(d.BuildingNumber);
            e.District = Clean(d.District);
            e.City = Clean(d.City);
            e.Governorate = Clean(d.Governorate);
            e.PostalCode = Clean(d.PostalCode);
            e.AdditionalNumber = Clean(d.AdditionalNumber);
            e.Country = Clean(d.Country)?.ToUpperInvariant() ?? country;
            e.IsDefault = d.IsDefault;
        });
        Sync(p.Contacts, r.Contacts ?? [], (e, d) => e.Id == d.Id, _ => new PartnerContact { PartnerId = p.Id }, (e, d) =>
        {
            e.Name = d.Name.Trim();
            e.JobTitle = Clean(d.JobTitle);
            e.Phone = Clean(d.Phone);
            e.Mobile = Clean(d.Mobile);
            e.Email = Clean(d.Email);
            e.IsPrimary = d.IsPrimary;
        });
        Sync(p.BankAccounts, r.BankAccounts ?? [], (e, d) => e.Id == d.Id, _ => new PartnerBankAccount { PartnerId = p.Id }, (e, d) =>
        {
            e.BankName = d.BankName.Trim();
            e.AccountName = Clean(d.AccountName);
            e.AccountNumber = Clean(d.AccountNumber);
            e.Iban = Clean(d.Iban)?.Replace(" ", "").ToUpperInvariant();
            e.SwiftCode = Clean(d.SwiftCode)?.ToUpperInvariant();
            e.CurrencyCode = Clean(d.CurrencyCode)?.ToUpperInvariant();
            e.IsDefault = d.IsDefault;
        });
    }

    /// <summary>Updates the rows that match, adds the new ones and removes the rest (the temporal tables keep the history).</summary>
    private void Sync<TEntity, TDto>(List<TEntity> current, IReadOnlyList<TDto> wanted, Func<TEntity, TDto, bool> matches, Func<TDto, TEntity> create,
        Action<TEntity, TDto> apply) where TEntity : class
    {
        foreach (var entity in current.Where(e => !wanted.Any(d => matches(e, d))).ToList())
        {
            current.Remove(entity);
            db.Remove(entity);
        }

        foreach (var dto in wanted)
        {
            var entity = current.FirstOrDefault(e => matches(e, dto));
            if (entity is null)
            {
                entity = create(dto);
                current.Add(entity);
            }

            apply(entity, dto);
        }
    }

    private async Task<string> NextCodeAsync(CancellationToken ct)
    {
        for (var attempt = 0; attempt < 100; attempt++)
        {
            var next = (await db.Database.SqlQuery<long>($"SELECT NEXT VALUE FOR [bp].[PartnerCodes] AS [Value]").ToListAsync(ct))[0];
            var code = $"P-{next:D5}";
            if (!await db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).AnyAsync(p => p.Code == code, ct))
            {
                return code;
            }
        }

        throw new InvalidOperationException("No free partner code.");
    }

    private async Task EnsureCodeFreeAsync(string code, Guid? except, CancellationToken ct)
    {
        if (await db.Partners.AnyAsync(p => p.Code == code && p.Id != except, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { code });
        }
    }

    private static string? Clean(string? value) => string.IsNullOrWhiteSpace(value) ? null : value.Trim();
}
