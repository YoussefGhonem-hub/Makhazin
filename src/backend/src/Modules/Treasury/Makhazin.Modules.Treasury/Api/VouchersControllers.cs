using FluentValidation;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Application;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.SharedKernel;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.Modules.Treasury.Api;

public sealed record SaveVoucherLine(
    VoucherLineKind Kind,
    decimal Amount,
    Guid? PartnerId = null,
    PartnerRole? Role = null,
    bool IsAdvance = false,
    IReadOnlyList<SettlementAllocation>? Allocations = null,
    bool AutoApply = false,
    Guid? AccountId = null,
    Guid? ExpenseCategoryId = null,
    Guid? CustodianId = null,
    Guid? CostCenterId = null,
    string? Description = null,
    Guid? TaxCodeId = null,
    decimal? TaxAmount = null,
    bool AmountIncludesTax = false);

public sealed record SaveVoucherRequest(
    DateOnly DocumentDate,
    Guid TreasuryAccountId,
    IReadOnlyList<SaveVoucherLine> Lines,
    PaymentMethod? Method = null,
    Guid? BranchId = null,
    string? CurrencyCode = null,
    decimal? ExchangeRate = null,
    decimal? AccountAmount = null,
    IReadOnlyList<ChequeDetails>? Cheques = null,
    string? PartyName = null,
    string? Description = null,
    string? Reference = null,
    string? Notes = null,
    string? RowVersion = null);

public sealed class SaveVoucherRequestValidator : AbstractValidator<SaveVoucherRequest>
{
    public SaveVoucherRequestValidator()
    {
        RuleFor(x => x.TreasuryAccountId).NotEmpty();
        RuleFor(x => x.Method).IsInEnum().When(x => x.Method is not null);
        RuleFor(x => x.CurrencyCode).Length(3).When(x => x.CurrencyCode is not null);
        RuleFor(x => x.ExchangeRate).GreaterThan(0).When(x => x.ExchangeRate is not null);
        RuleFor(x => x.AccountAmount).GreaterThan(0).When(x => x.AccountAmount is not null);
        RuleFor(x => x.PartyName).MaximumLength(200);
        RuleFor(x => x.Description).MaximumLength(500);
        RuleFor(x => x.Reference).MaximumLength(100);
        RuleFor(x => x.Notes).MaximumLength(2000);
        RuleFor(x => x.Lines).NotNull().Must(l => l is { Count: >= 1 and <= 200 }).WithErrorCode("REQUIRED");
        RuleForEach(x => x.Lines).ChildRules(l =>
        {
            l.RuleFor(x => x.Kind).IsInEnum();
            l.RuleFor(x => x.Amount).GreaterThan(0);
            l.RuleFor(x => x.Description).MaximumLength(300);
            l.RuleFor(x => x.TaxAmount).GreaterThanOrEqualTo(0).When(x => x.TaxAmount is not null);
        });
        RuleForEach(x => x.Cheques).ChildRules(c =>
        {
            c.RuleFor(x => x.Amount).GreaterThan(0);
            c.RuleFor(x => x.Number).MaximumLength(30);
        });
    }
}

/// <summary>An open item a partner line settles, with its document's number (so a voucher shows what it pays without the subledger's own permission).</summary>
public sealed record VoucherAllocationDto(Guid EntryId, string? Number, decimal Amount);

public sealed record VoucherLineDto(Guid Id, int LineNo, VoucherLineKind Kind, Guid? PartnerId, PartnerRole? Role, PartnerEntryKind? EntryKind, bool AutoApply,
    Guid? AccountId, Guid? ExpenseCategoryId, Guid? CustodianId, Guid? CostCenterId, decimal Amount, decimal TaxAmount, decimal Total, string? Description,
    IReadOnlyList<SettlementAllocation> Allocations, Guid? TaxCodeId = null, IReadOnlyList<VoucherAllocationDto>? AllocationDetails = null);

public sealed record VoucherChequeDto(Guid Id, int LineNo, string? Number, DateOnly DueDate, decimal Amount, string? BankName, string? Drawer, string? Payee,
    string? Endorsement, Guid? ChequeBookId, Guid? ChequeId, string? Status, string? Notes = null);

public sealed record VoucherDto(
    Guid Id,
    string TypeKey,
    string? Number,
    string DraftReference,
    DocumentStatus Status,
    DateOnly DocumentDate,
    Guid CompanyId,
    Guid BranchId,
    Guid TreasuryAccountId,
    PaymentMethod Method,
    string CurrencyCode,
    decimal ExchangeRate,
    decimal Amount,
    decimal AmountBase,
    string AccountCurrencyCode,
    decimal AccountAmount,
    decimal AccountRate,
    string? PartyName,
    string? Description,
    string? Reference,
    string? Notes,
    string? SourceType,
    Guid? SourceId,
    string? SourceNumber,
    Guid? ReversalOfId,
    Guid? ReversedById,
    string? CancellationReason,
    IReadOnlyList<VoucherLineDto> Lines,
    IReadOnlyList<VoucherChequeDto> Cheques,
    IReadOnlyList<LedgerEntryInfo> LedgerEntries,
    IReadOnlyList<PartnerItemInfo> PartnerItems,
    string RowVersion);

/// <summary>
/// Receipt vouchers, payment vouchers and expenses (SPEC §8.4). The lifecycle runs on
/// <c>/api/documents/{tr.receipt|tr.payment|tr.expense}/{id}/submit|approve|reject|post|cancel</c>; printing on <c>/api/print/{type}/{id}</c>.
/// </summary>
[ApiController]
[Route("api/treasury")]
public sealed class VouchersController(
    TreasuryDbContext db,
    VoucherService vouchers,
    TreasuryAccess access,
    IDocumentNumbering numbering,
    IGeneralLedger ledger,
    IPartnerLedger partnerLedger,
    TenantDatabase database) : ControllerBase
{
    [HttpPost("receipts")]
    [HasPermission(TreasuryModule.Receipts, PermissionAction.Create)]
    public Task<VoucherDto> CreateReceipt(SaveVoucherRequest request, CancellationToken ct) => CreateAsync(TreasuryDocumentTypes.Receipt, request, ct);

    [HttpPost("payments")]
    [HasPermission(TreasuryModule.Payments, PermissionAction.Create)]
    public Task<VoucherDto> CreatePayment(SaveVoucherRequest request, CancellationToken ct) => CreateAsync(TreasuryDocumentTypes.Payment, request, ct);

    [HttpPost("expenses")]
    [HasPermission(TreasuryModule.Expenses, PermissionAction.Create)]
    public Task<VoucherDto> CreateExpense(SaveVoucherRequest request, CancellationToken ct) => CreateAsync(TreasuryDocumentTypes.Expense, request, ct);

    [HttpGet("receipts/{id:guid}")]
    [HasPermission(TreasuryModule.Receipts, PermissionAction.View)]
    public Task<VoucherDto> GetReceipt(Guid id, CancellationToken ct) => GetAsync(TreasuryDocumentTypes.Receipt, id, ct);

    [HttpGet("payments/{id:guid}")]
    [HasPermission(TreasuryModule.Payments, PermissionAction.View)]
    public Task<VoucherDto> GetPayment(Guid id, CancellationToken ct) => GetAsync(TreasuryDocumentTypes.Payment, id, ct);

    [HttpGet("expenses/{id:guid}")]
    [HasPermission(TreasuryModule.Expenses, PermissionAction.View)]
    public Task<VoucherDto> GetExpense(Guid id, CancellationToken ct) => GetAsync(TreasuryDocumentTypes.Expense, id, ct);

    [HttpPut("receipts/{id:guid}")]
    [HasPermission(TreasuryModule.Receipts, PermissionAction.Edit)]
    public Task<VoucherDto> UpdateReceipt(Guid id, SaveVoucherRequest request, CancellationToken ct) => UpdateAsync(TreasuryDocumentTypes.Receipt, id, request, ct);

    [HttpPut("payments/{id:guid}")]
    [HasPermission(TreasuryModule.Payments, PermissionAction.Edit)]
    public Task<VoucherDto> UpdatePayment(Guid id, SaveVoucherRequest request, CancellationToken ct) => UpdateAsync(TreasuryDocumentTypes.Payment, id, request, ct);

    [HttpPut("expenses/{id:guid}")]
    [HasPermission(TreasuryModule.Expenses, PermissionAction.Edit)]
    public Task<VoucherDto> UpdateExpense(Guid id, SaveVoucherRequest request, CancellationToken ct) => UpdateAsync(TreasuryDocumentTypes.Expense, id, request, ct);

    /// <summary>A customer's open items to allocate a receipt to (invoices, debit notes), in a currency.</summary>
    [HttpGet("receipts/open-items")]
    [HasPermission(TreasuryModule.Receipts, PermissionAction.Create)]
    public Task<IReadOnlyList<PartnerItemInfo>> ReceiptOpenItems([FromQuery] Guid companyId, [FromQuery] Guid partnerId, [FromQuery] PartnerRole? role,
        [FromQuery] string? currency, CancellationToken ct) => OpenItemsAsync(companyId, partnerId, role ?? PartnerRole.Customer, currency, debits: true, ct);

    /// <summary>A vendor's open items to allocate a payment to (bills), in a currency.</summary>
    [HttpGet("payments/open-items")]
    [HasPermission(TreasuryModule.Payments, PermissionAction.Create)]
    public Task<IReadOnlyList<PartnerItemInfo>> PaymentOpenItems([FromQuery] Guid companyId, [FromQuery] Guid partnerId, [FromQuery] PartnerRole? role,
        [FromQuery] string? currency, CancellationToken ct) => OpenItemsAsync(companyId, partnerId, role ?? PartnerRole.Vendor, currency, debits: false, ct);

    private async Task<IReadOnlyList<PartnerItemInfo>> OpenItemsAsync(Guid companyId, Guid partnerId, PartnerRole role, string? currency, bool debits, CancellationToken ct)
    {
        var scope = await access.ScopeAsync(ct);
        var items = await partnerLedger.OpenItemsAsync(companyId, partnerId, role, ct: ct);
        return items.Where(i => (debits ? i.Remaining > 0 : i.Remaining < 0) && scope.Allows(i.BranchId)
                                && (currency is null || string.Equals(i.CurrencyCode, currency, StringComparison.OrdinalIgnoreCase))).ToList();
    }

    private async Task<VoucherDto> CreateAsync(string type, SaveVoucherRequest request, CancellationToken ct)
    {
        var voucher = await database.InTransactionAsync(async () =>
        {
            var v = new Voucher { TypeKey = type };
            await vouchers.ApplyAsync(v, ToDraft(type, request), ct);
            v.DraftReference = await numbering.NextDraftReferenceAsync(type, ct);
            db.Vouchers.Add(v);
            await db.SaveChangesAsync(ct);
            return v;
        }, ct: ct);
        return await GetAsync(type, voucher.Id, ct);
    }

    private async Task<VoucherDto> UpdateAsync(string type, Guid id, SaveVoucherRequest request, CancellationToken ct)
    {
        await database.InTransactionAsync(async () =>
        {
            var voucher = await FindAsync(type, id, tracking: true, ct);
            voucher.EnsureEditable();
            if (!string.IsNullOrEmpty(request.RowVersion))
            {
                db.Entry(voucher).Property(v => v.RowVersion).OriginalValue = Convert.FromBase64String(request.RowVersion);
            }

            await vouchers.ApplyAsync(voucher, ToDraft(type, request), ct);
            await db.SaveChangesAsync(ct);
        }, ct);
        return await GetAsync(type, id, ct);
    }

    private static VoucherDraftRequest ToDraft(string type, SaveVoucherRequest r) => new()
    {
        TypeKey = type, TreasuryAccountId = r.TreasuryAccountId, Method = r.Method, Date = r.DocumentDate, BranchId = r.BranchId, CurrencyCode = r.CurrencyCode,
        ExchangeRate = r.ExchangeRate, AccountAmount = r.AccountAmount, Cheques = r.Cheques, PartyName = r.PartyName, Description = r.Description,
        Reference = r.Reference, Notes = r.Notes,
        Lines = r.Lines.Select(l => new VoucherLineDraft
        {
            Kind = l.Kind, Amount = l.Amount, PartnerId = l.PartnerId, Role = l.Role, IsAdvance = l.IsAdvance, Allocations = l.Allocations, AutoApply = l.AutoApply,
            AccountId = l.AccountId, ExpenseCategoryId = l.ExpenseCategoryId, CustodianId = l.CustodianId, CostCenterId = l.CostCenterId, Description = l.Description,
            TaxCodeId = l.TaxCodeId, TaxAmount = l.TaxAmount, AmountIncludesTax = l.AmountIncludesTax,
        }).ToList(),
    };

    private async Task<Voucher> FindAsync(string type, Guid id, bool tracking, CancellationToken ct)
    {
        var query = tracking ? db.Vouchers : db.Vouchers.AsNoTracking();
        var visible = await access.VisibleIdsAsync(ct);
        var voucher = await query.Include(v => v.Lines).ThenInclude(l => l.Allocations).Include(v => v.Cheques)
                          .FirstOrDefaultAsync(v => v.Id == id && v.TypeKey == type && visible.Contains(v.TreasuryAccountId), ct)
                      ?? throw ApiException.NotFound();
        if (!(await access.ScopeAsync(ct)).Allows(voucher.BranchId))
        {
            throw ApiException.NotFound();
        }

        return voucher;
    }

    private async Task<VoucherDto> GetAsync(string type, Guid id, CancellationToken ct)
    {
        var v = await FindAsync(type, id, tracking: false, ct);
        var posted = v.Status is DocumentStatus.Posted or DocumentStatus.Cancelled;
        var entries = posted ? await ledger.EntriesForSourceAsync(v.TypeKey, v.Id, ct) : [];
        var items = posted ? await partnerLedger.ItemsForSourceAsync(v.TypeKey, v.Id, ct) : [];
        var incoming = await db.IncomingCheques.AsNoTracking().Where(c => c.SourceType == v.TypeKey && c.SourceId == v.Id).ToListAsync(ct);
        var outgoing = await db.OutgoingCheques.AsNoTracking().Where(c => c.SourceType == v.TypeKey && c.SourceId == v.Id).ToListAsync(ct);
        return new VoucherDto(v.Id, v.TypeKey, v.Number, v.DraftReference, v.Status, v.DocumentDate, v.CompanyId, v.BranchId, v.TreasuryAccountId, v.Method, v.CurrencyCode,
            v.ExchangeRate, v.Amount, v.AmountBase, v.AccountCurrencyCode, v.AccountAmount, v.AccountRate, v.PartyName, v.Description, v.Reference, v.Notes, v.SourceType,
            v.SourceId, v.SourceNumber, v.ReversalOfId, v.ReversedById, v.CancellationReason,
            v.Lines.OrderBy(l => l.LineNo).Select(l => new VoucherLineDto(l.Id, l.LineNo, l.Kind, l.PartnerId, l.PartnerRole, l.EntryKind, l.AutoApply, l.AccountId,
                l.ExpenseCategoryId, l.CustodianId, l.CostCenterId, l.Amount, l.TaxAmount, l.Total, l.Description,
                l.Allocations.Select(a => new SettlementAllocation(a.EntryId, a.Amount)).ToList(), l.TaxCodeId,
                l.Allocations.Select(a => new VoucherAllocationDto(a.EntryId, a.EntryNumber, a.Amount)).ToList())).ToList(),
            v.Cheques.OrderBy(c => c.LineNo).Select(c =>
            {
                var inc = incoming.FirstOrDefault(i => i.Number == c.Number);
                var outc = outgoing.FirstOrDefault(o => o.Number == c.Number);
                return new VoucherChequeDto(c.Id, c.LineNo, c.Number, c.DueDate, c.Amount, c.BankName, c.Drawer, c.Payee, c.Endorsement, c.ChequeBookId,
                    inc?.Id ?? outc?.Id, inc?.Status.ToString() ?? outc?.Status.ToString(), c.Notes);
            }).ToList(),
            entries, items, Convert.ToBase64String(v.RowVersion));
    }
}
