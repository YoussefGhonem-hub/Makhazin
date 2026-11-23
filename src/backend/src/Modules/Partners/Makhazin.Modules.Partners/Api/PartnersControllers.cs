using FluentValidation;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Partners.Application;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Partners.Domain;
using Makhazin.Modules.Partners.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Partners.Api;

public sealed class SavePartnerRequestValidator : AbstractValidator<SavePartnerRequest>
{
    public SavePartnerRequestValidator()
    {
        RuleFor(x => x.Code).MaximumLength(30).Matches("^[0-9A-Za-z._\\-/]+$").When(x => !string.IsNullOrWhiteSpace(x.Code));
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).MaximumLength(200);
        RuleFor(x => x.Type).IsInEnum();
        RuleFor(x => x.Roles).NotNull().Must(r => r is { Count: > 0 }).WithErrorCode(PartnersErrorCodes.RoleRequired);
        RuleFor(x => x.Country).Length(2).When(x => !string.IsNullOrWhiteSpace(x.Country));
        RuleFor(x => x.TaxNumber).MaximumLength(30);
        RuleFor(x => x.NationalId).MaximumLength(30);
        RuleFor(x => x.CommercialRegistration).MaximumLength(30);
        RuleFor(x => x.Region).MaximumLength(100);
        RuleFor(x => x.CurrencyCode).Length(3).When(x => !string.IsNullOrWhiteSpace(x.CurrencyCode));
        RuleFor(x => x.Email).EmailAddress().MaximumLength(200).When(x => !string.IsNullOrWhiteSpace(x.Email));
        RuleFor(x => x.Phone).MaximumLength(30);
        RuleFor(x => x.Mobile).MaximumLength(30);
        RuleFor(x => x.Website).MaximumLength(200);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleForEach(x => x.Addresses).ChildRules(a =>
        {
            a.RuleFor(x => x.Street).MaximumLength(300);
            a.RuleFor(x => x.City).MaximumLength(100);
            a.RuleFor(x => x.Governorate).MaximumLength(100);
            a.RuleFor(x => x.District).MaximumLength(100);
            a.RuleFor(x => x.BuildingNumber).MaximumLength(20);
            a.RuleFor(x => x.PostalCode).MaximumLength(20);
            a.RuleFor(x => x.AdditionalNumber).MaximumLength(20);
            a.RuleFor(x => x.Country).Length(2).When(x => !string.IsNullOrWhiteSpace(x.Country));
        });
        RuleForEach(x => x.Contacts).ChildRules(c =>
        {
            c.RuleFor(x => x.Name).NotEmpty().MaximumLength(200);
            c.RuleFor(x => x.JobTitle).MaximumLength(100);
            c.RuleFor(x => x.Phone).MaximumLength(30);
            c.RuleFor(x => x.Mobile).MaximumLength(30);
            c.RuleFor(x => x.Email).EmailAddress().MaximumLength(200).When(x => !string.IsNullOrWhiteSpace(x.Email));
        });
        RuleForEach(x => x.BankAccounts).ChildRules(b =>
        {
            b.RuleFor(x => x.BankName).NotEmpty().MaximumLength(200);
            b.RuleFor(x => x.AccountName).MaximumLength(200);
            b.RuleFor(x => x.AccountNumber).MaximumLength(50);
            b.RuleFor(x => x.Iban).MaximumLength(40);
            b.RuleFor(x => x.SwiftCode).MaximumLength(11);
            b.RuleFor(x => x.CurrencyCode).Length(3).When(x => !string.IsNullOrWhiteSpace(x.CurrencyCode));
        });
    }
}

public sealed record PartnerLookupItem(Guid Id, string Code, string NameAr, string NameEn, bool IsCustomer, bool IsVendor, string? TaxNumber, string? CurrencyCode,
    bool IsActive);

/// <summary>Customers and vendors (SPEC §6, §7): one partner with one or both roles.</summary>
[ApiController]
[Route("api/partners")]
public sealed class PartnersController(PartnersDbContext db, PartnerMasterService master, PartnerAccess access) : ControllerBase
{
    /// <summary>A short list for pickers: by code, name, tax number or phone (the full grid is the <c>bp.partners</c> list).</summary>
    [HttpGet("lookup")]
    [HasPermission(PartnersModule.Partners, PermissionAction.View)]
    public async Task<IReadOnlyList<PartnerLookupItem>> Lookup([FromQuery] string? q, [FromQuery] PartnerRole? role, [FromQuery] bool activeOnly = true,
        [FromQuery] int take = 20, CancellationToken ct = default)
    {
        var query = await access.PartnersAsync(db.Partners.AsNoTracking(), ct);
        if (role is { } r)
        {
            query = query.Where(p => p.Roles.Any(x => x.Role == r));
        }

        if (activeOnly)
        {
            query = query.Where(p => p.IsActive);
        }

        if (!string.IsNullOrWhiteSpace(q))
        {
            var term = q.Trim();
            var normalized = ArabicText.Normalize(term);
            var digits = PhoneKeys.Normalize(term) ?? TaxIds.Digits(term);
            query = query.Where(p => p.SearchText.Contains(normalized) || p.Code.StartsWith(term)
                                     || (digits != null && (p.TaxKey!.StartsWith(digits) || p.PhoneKey!.Contains(digits) || p.MobileKey!.Contains(digits))));
        }

        return await query.OrderBy(p => p.Code).Take(Math.Clamp(take, 1, 50))
            .Select(p => new PartnerLookupItem(p.Id, p.Code, p.NameAr, p.NameEn, p.Roles.Any(x => x.Role == PartnerRole.Customer),
                p.Roles.Any(x => x.Role == PartnerRole.Vendor), p.TaxNumber, p.CurrencyCode, p.IsActive))
            .ToListAsync(ct);
    }

    [HttpGet("{id:guid}")]
    [HasPermission(PartnersModule.Partners, PermissionAction.View)]
    public async Task<PartnerDto> Get(Guid id, CancellationToken ct)
    {
        await access.EnsureVisibleAsync(id, ct);
        var partner = await master.FindAsync(id, tracking: false, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        return PartnerMasterService.ToDto(partner, await master.DuplicatesOfAsync(partner, ct));
    }

    /// <summary>Creates a partner. Tax numbers are checked per country; a tax number or phone another partner has comes back as a warning.</summary>
    [HttpPost]
    [HasPermission(PartnersModule.Partners, PermissionAction.Create)]
    public async Task<PartnerDto> Create(SavePartnerRequest request, CancellationToken ct)
    {
        var partner = await master.CreateAsync(request, ct);
        return PartnerMasterService.ToDto(partner, await master.DuplicatesOfAsync(partner, ct));
    }

    [HttpPut("{id:guid}")]
    [HasPermission(PartnersModule.Partners, PermissionAction.Edit)]
    public async Task<PartnerDto> Update(Guid id, SavePartnerRequest request, CancellationToken ct)
    {
        await access.EnsureVisibleAsync(id, ct);
        var partner = await master.FindAsync(id, tracking: true, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        await master.UpdateAsync(partner, request, ct);
        return PartnerMasterService.ToDto(partner, await master.DuplicatesOfAsync(partner, ct));
    }

    /// <summary>Moves a partner with no ledger entries to the recycle bin; one with entries can only be deactivated.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(PartnersModule.Partners, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        await access.EnsureVisibleAsync(id, ct);
        var partner = await db.Partners.FirstOrDefaultAsync(p => p.Id == id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PartnerNotFound);
        if (await db.LedgerEntries.AnyAsync(e => e.PartnerId == id, ct))
        {
            throw ApiException.Conflict(PartnersErrorCodes.PartnerHasEntries);
        }

        db.Partners.Remove(partner);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>The tax-number format errors and the duplicate warnings, before saving.</summary>
    [HttpPost("check")]
    [HasPermission(PartnersModule.Partners, PermissionAction.View)]
    public Task<CheckPartnerResult> Check(CheckPartnerRequest request, CancellationToken ct) => master.CheckAsync(request, ct);

    /// <summary>The due dates a document would get under the partner's terms (or <c>paymentTermId</c>).</summary>
    [HttpGet("{id:guid}/due-schedule")]
    [HasPermission(PartnersModule.Partners, PermissionAction.View)]
    public async Task<IReadOnlyList<DueInstallment>> DueSchedule(Guid id, [FromQuery] PartnerRole role, [FromQuery] DateOnly date, [FromQuery] decimal amount,
        [FromQuery] string currency, [FromQuery] Guid? paymentTermId, [FromServices] IPartnerDirectory directory, CancellationToken ct)
    {
        await access.EnsureVisibleAsync(id, ct);
        if (amount <= 0)
        {
            throw ApiException.Validation("amount", "MUST_BE_POSITIVE");
        }

        return await directory.DueScheduleAsync(id, role, date, amount, currency.ToUpperInvariant(), paymentTermId, ct);
    }
}

// ------------------------------------------------------------------------------------------------
// Partner groups (the posting groups)
// ------------------------------------------------------------------------------------------------

public sealed record PartnerGroupDto(Guid Id, string Code, string NameAr, string NameEn, string? Notes, bool IsActive, string RowVersion);

public sealed record SavePartnerGroupRequest(string Code, string NameAr, string NameEn, string? Notes = null, bool IsActive = true, string? RowVersion = null);

public sealed class SavePartnerGroupRequestValidator : AbstractValidator<SavePartnerGroupRequest>
{
    public SavePartnerGroupRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Notes).MaximumLength(500);
    }
}

/// <summary>Customer and vendor groups. Each group is a partner posting group: the posting setup gives it its own receivable or payable account.</summary>
[ApiController]
[Route("api/partners/groups")]
public sealed class PartnerGroupsController(PartnersDbContext db) : ControllerBase
{
    [HttpGet]
    [HasPermission(PartnersModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<PartnerGroupDto>> List(CancellationToken ct) =>
        (await db.PartnerGroups.AsNoTracking().OrderBy(g => g.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpPost]
    [HasPermission(PartnersModule.Setup, PermissionAction.Create)]
    public async Task<PartnerGroupDto> Create(SavePartnerGroupRequest request, CancellationToken ct)
    {
        await EnsureCodeFreeAsync(request.Code, null, ct);
        var group = new PartnerGroup();
        Apply(group, request);
        db.PartnerGroups.Add(group);
        await db.SaveChangesAsync(ct);
        return ToDto(group);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(PartnersModule.Setup, PermissionAction.Edit)]
    public async Task<PartnerGroupDto> Update(Guid id, SavePartnerGroupRequest request, CancellationToken ct)
    {
        var group = await db.PartnerGroups.FirstOrDefaultAsync(g => g.Id == id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.GroupNotFound);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(group).Property(g => g.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await EnsureCodeFreeAsync(request.Code, id, ct);
        Apply(group, request);
        await db.SaveChangesAsync(ct);
        return ToDto(group);
    }

    /// <summary>Deletes an unused group. A group partners use can be deactivated instead; posting-setup rules keyed by it should be removed first.</summary>
    [HttpDelete("{id:guid}")]
    [HasPermission(PartnersModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var group = await db.PartnerGroups.FirstOrDefaultAsync(g => g.Id == id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.GroupNotFound);
        if (await db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).AnyAsync(p => p.PartnerGroupId == id, ct))
        {
            throw ApiException.Conflict(PartnersErrorCodes.GroupInUse);
        }

        db.PartnerGroups.Remove(group);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    private async Task EnsureCodeFreeAsync(string code, Guid? except, CancellationToken ct)
    {
        if (await db.PartnerGroups.AnyAsync(g => g.Code == code.Trim() && g.Id != except, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { code });
        }
    }

    private static void Apply(PartnerGroup g, SavePartnerGroupRequest r)
    {
        g.Code = r.Code.Trim();
        g.NameAr = r.NameAr.Trim();
        g.NameEn = r.NameEn.Trim();
        g.Notes = string.IsNullOrWhiteSpace(r.Notes) ? null : r.Notes.Trim();
        g.IsActive = r.IsActive;
    }

    private static PartnerGroupDto ToDto(PartnerGroup g) => new(g.Id, g.Code, g.NameAr, g.NameEn, g.Notes, g.IsActive, Convert.ToBase64String(g.RowVersion));
}

// ------------------------------------------------------------------------------------------------
// Payment terms
// ------------------------------------------------------------------------------------------------

public sealed record PaymentTermInstallmentDto(int Sequence, decimal Percent, int Days);

public sealed record PaymentTermDto(Guid Id, string Code, string NameAr, string NameEn, PaymentTermKind Kind, int Days, bool IsActive,
    IReadOnlyList<PaymentTermInstallmentDto> Installments, string RowVersion);

/// <summary>Net: due <c>days</c> after the document date. EndOfMonth: <c>days</c> after the month's last day. Installments: percentages that add up to 100.</summary>
public sealed record SavePaymentTermRequest(string Code, string NameAr, string NameEn, PaymentTermKind Kind, int Days = 0, bool IsActive = true,
    IReadOnlyList<PaymentTermInstallmentDto>? Installments = null, string? RowVersion = null);

public sealed class SavePaymentTermRequestValidator : AbstractValidator<SavePaymentTermRequest>
{
    public SavePaymentTermRequestValidator()
    {
        RuleFor(x => x.Code).NotEmpty().MaximumLength(30);
        RuleFor(x => x.NameAr).NotEmpty().MaximumLength(200);
        RuleFor(x => x.NameEn).NotEmpty().MaximumLength(200);
        RuleFor(x => x.Kind).IsInEnum();
        RuleFor(x => x.Days).InclusiveBetween(0, 3650);
        RuleFor(x => x.Installments)
            .Must(i => i is not null && PaymentSchedule.AreValid(i.Select(x => new InstallmentRule(x.Sequence, x.Percent, x.Days)).ToList()))
            .When(x => x.Kind == PaymentTermKind.Installments).WithErrorCode(PartnersErrorCodes.InvalidInstallments);
    }
}

[ApiController]
[Route("api/partners/payment-terms")]
public sealed class PaymentTermsController(PartnersDbContext db, PaymentTermsService terms, IExchangeRates rates) : ControllerBase
{
    [HttpGet]
    [HasPermission(PartnersModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<PaymentTermDto>> List(CancellationToken ct) =>
        (await db.PaymentTerms.AsNoTracking().Include(t => t.Installments).OrderBy(t => t.Code).ToListAsync(ct)).Select(ToDto).ToList();

    [HttpGet("{id:guid}")]
    [HasPermission(PartnersModule.Setup, PermissionAction.View)]
    public async Task<PaymentTermDto> Get(Guid id, CancellationToken ct) =>
        ToDto(await db.PaymentTerms.AsNoTracking().Include(t => t.Installments).FirstOrDefaultAsync(t => t.Id == id, ct)
              ?? throw ApiException.NotFound(PartnersErrorCodes.PaymentTermNotFound));

    [HttpPost]
    [HasPermission(PartnersModule.Setup, PermissionAction.Create)]
    public async Task<PaymentTermDto> Create(SavePaymentTermRequest request, CancellationToken ct)
    {
        await EnsureCodeFreeAsync(request.Code, null, ct);
        var term = new PaymentTerm();
        Apply(term, request);
        db.PaymentTerms.Add(term);
        await db.SaveChangesAsync(ct);
        return ToDto(term);
    }

    [HttpPut("{id:guid}")]
    [HasPermission(PartnersModule.Setup, PermissionAction.Edit)]
    public async Task<PaymentTermDto> Update(Guid id, SavePaymentTermRequest request, CancellationToken ct)
    {
        var term = await db.PaymentTerms.Include(t => t.Installments).FirstOrDefaultAsync(t => t.Id == id, ct)
                   ?? throw ApiException.NotFound(PartnersErrorCodes.PaymentTermNotFound);
        if (!string.IsNullOrEmpty(request.RowVersion))
        {
            db.Entry(term).Property(t => t.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
        }

        await EnsureCodeFreeAsync(request.Code, id, ct);
        db.PaymentTermInstallments.RemoveRange(term.Installments);
        term.Installments.Clear();
        Apply(term, request);
        await db.SaveChangesAsync(ct);
        return ToDto(term);
    }

    [HttpDelete("{id:guid}")]
    [HasPermission(PartnersModule.Setup, PermissionAction.Edit)]
    public async Task<IActionResult> Delete(Guid id, CancellationToken ct)
    {
        var term = await db.PaymentTerms.FirstOrDefaultAsync(t => t.Id == id, ct) ?? throw ApiException.NotFound(PartnersErrorCodes.PaymentTermNotFound);
        if (await db.Partners.IgnoreQueryFilters([BuildingBlocks.Data.QueryFilters.SoftDelete]).AnyAsync(p => p.PaymentTermId == id, ct)
            || await db.PartnerRoles.AnyAsync(r => r.PaymentTermId == id, ct))
        {
            throw ApiException.Conflict(PartnersErrorCodes.PaymentTermInUse);
        }

        db.PaymentTerms.Remove(term);
        await db.SaveChangesAsync(ct);
        return NoContent();
    }

    /// <summary>The due dates of an amount dated <c>date</c> under the terms (amounts rounded to <c>currency</c>).</summary>
    [HttpGet("{id:guid}/schedule")]
    [HasPermission(PartnersModule.Setup, PermissionAction.View)]
    public async Task<IReadOnlyList<DueInstallment>> Schedule(Guid id, [FromQuery] DateOnly date, [FromQuery] decimal amount, [FromQuery] string? currency,
        CancellationToken ct) =>
        await terms.ScheduleAsync(id, date, amount, await rates.DecimalsAsync((currency ?? "EGP").ToUpperInvariant(), ct), ct);

    private async Task EnsureCodeFreeAsync(string code, Guid? except, CancellationToken ct)
    {
        if (await db.PaymentTerms.AnyAsync(t => t.Code == code.Trim() && t.Id != except, ct))
        {
            throw ApiException.Conflict(ErrorCodes.DuplicateCode, details: new { code });
        }
    }

    private void Apply(PaymentTerm t, SavePaymentTermRequest r)
    {
        t.Code = r.Code.Trim();
        t.NameAr = r.NameAr.Trim();
        t.NameEn = r.NameEn.Trim();
        t.Kind = r.Kind;
        t.Days = r.Kind == PaymentTermKind.Installments ? 0 : r.Days;
        t.IsActive = r.IsActive;
        if (r.Kind == PaymentTermKind.Installments)
        {
            var sequence = 0;
            foreach (var i in (r.Installments ?? []).OrderBy(i => i.Sequence))
            {
                var row = new PaymentTermInstallment { PaymentTermId = t.Id, Sequence = ++sequence, Percent = i.Percent, Days = i.Days };
                t.Installments.Add(row);
                db.PaymentTermInstallments.Add(row);
            }
        }
    }

    private static PaymentTermDto ToDto(PaymentTerm t) => new(t.Id, t.Code, t.NameAr, t.NameEn, t.Kind, t.Days, t.IsActive,
        t.Installments.OrderBy(i => i.Sequence).Select(i => new PaymentTermInstallmentDto(i.Sequence, i.Percent, i.Days)).ToList(), Convert.ToBase64String(t.RowVersion));
}
