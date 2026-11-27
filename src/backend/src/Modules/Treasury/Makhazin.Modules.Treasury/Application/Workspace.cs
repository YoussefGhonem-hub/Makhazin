using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Accounting.Contracts;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Organization.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Treasury.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Makhazin.Modules.Treasury.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Treasury.Application;

internal static class ListOptions
{
    public static readonly IReadOnlyList<ListOption> Statuses =
    [
        new("Draft", "مسودة", "Draft"), new("PendingApproval", "في انتظار الاعتماد", "Pending approval"), new("Approved", "معتمد", "Approved"),
        new("Posted", "مرحّل", "Posted"), new("Cancelled", "ملغي", "Cancelled"),
    ];

    public static readonly IReadOnlyList<ListOption> Methods =
    [
        new("Cash", "نقدي", "Cash"), new("BankTransfer", "تحويل بنكي", "Bank transfer"), new("Cheque", "شيك", "Cheque"), new("Card", "بطاقة", "Card"),
    ];

    public static readonly IReadOnlyList<ListOption> IncomingStatuses =
    [
        new("InSafe", "في الخزينة", "In safe"), new("Deposited", "مودع للتحصيل", "Deposited for collection"), new("Collected", "محصّل", "Collected"),
        new("Bounced", "مرتد", "Bounced"), new("Cancelled", "ملغي", "Cancelled"),
    ];

    public static readonly IReadOnlyList<ListOption> OutgoingStatuses =
    [
        new("Issued", "صادر", "Issued"), new("Cleared", "منصرف", "Cleared"), new("Cancelled", "ملغي", "Cancelled"),
    ];
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public sealed class TreasuryAccountRow
{
    public Guid Id { get; set; }
    public TreasuryAccountKind Kind { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public Guid GlAccountId { get; set; }
    public string? BankName { get; set; }
    public string? AccountNumber { get; set; }
    public string? Iban { get; set; }
    public bool AllowNegativeBalance { get; set; }
    public bool IsActive { get; set; }
    public DateTimeOffset CreatedAt { get; set; }
}

internal sealed class TreasuryAccountsList : ListSource<TreasuryAccountRow>
{
    public override string Key => "tr.accounts";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Accounts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Accounts, PermissionAction.Export);
    public override string? CustomFieldEntityType => TreasuryAccount.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true, Options: [new("CashBox", "خزينة", "Cash box"), new("BankAccount", "حساب بنكي", "Bank account")]),
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم بالعربي", "Arabic name", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزي", "English name", ListFieldType.Text, Searchable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("glAccountId", "حساب الأستاذ", "Ledger account", ListFieldType.Id, Hidden: true),
        new("bankName", "البنك", "Bank", ListFieldType.Text, Groupable: true, Searchable: true),
        new("accountNumber", "رقم الحساب", "Account no.", ListFieldType.Text, Searchable: true),
        new("iban", "IBAN", "IBAN", ListFieldType.Text, Searchable: true, Hidden: true),
        new("allowNegativeBalance", "يسمح بالسالب", "Overdraft allowed", ListFieldType.Boolean, Hidden: true),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
        new("createdAt", "تاريخ الإضافة", "Added", ListFieldType.DateTime, Hidden: true),
    ];

    public override async Task<IQueryable<TreasuryAccountRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var accounts = await services.GetRequiredService<TreasuryAccess>().AccountsAsync(db.Accounts, ct);
        return accounts.Select(a => new TreasuryAccountRow
        {
            Id = a.Id, Kind = a.Kind, Code = a.Code, NameAr = a.NameAr, NameEn = a.NameEn, CompanyId = a.CompanyId, BranchId = a.BranchId, CurrencyCode = a.CurrencyCode,
            GlAccountId = a.GlAccountId, BankName = a.BankName, AccountNumber = a.AccountNumber, Iban = a.Iban, AllowNegativeBalance = a.AllowNegativeBalance,
            IsActive = a.IsActive, CreatedAt = a.CreatedAt,
        });
    }
}

public sealed class VoucherRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid TreasuryAccountId { get; set; }
    public string AccountCode { get; set; } = "";
    public string AccountName { get; set; } = "";
    public PaymentMethod Method { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Amount { get; set; }
    public decimal AmountBase { get; set; }
    public string? PartyName { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public string? SourceNumber { get; set; }
    public bool IsReversal { get; set; }
}

/// <summary>One list per voucher type (each with its own permission), in the user's boxes and banks.</summary>
internal abstract class VouchersList : ListSource<VoucherRow>
{
    protected abstract string TypeKey { get; }
    protected abstract string Resource { get; }

    public override string Key => TypeKey switch
    {
        TreasuryDocumentTypes.Receipt => "tr.receipts",
        TreasuryDocumentTypes.Payment => "tr.payments",
        _ => "tr.expenses",
    };

    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(Resource, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(Resource, PermissionAction.Export);
    public override string? CustomFieldEntityType => TypeKey;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: ListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("treasuryAccountId", "الخزينة / البنك", "Cash box / bank", ListFieldType.Id, Groupable: true, Hidden: true),
        new("accountCode", "كود الخزينة", "Account code", ListFieldType.Text, Groupable: true, Hidden: true),
        new("accountName", "الخزينة / البنك", "Cash box / bank", ListFieldType.Text, Groupable: true),
        new("method", "طريقة الدفع", "Method", ListFieldType.Enum, Groupable: true, Options: ListOptions.Methods),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("amountBase", "المبلغ بالعملة الأساسية", "Base amount", ListFieldType.Money, Hidden: true),
        new("partyName", "الطرف", "Party", ListFieldType.Text, Groupable: true, Searchable: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
        new("reference", "المرجع", "Reference", ListFieldType.Text, Searchable: true),
        new("sourceNumber", "المستند المرتبط", "Related document", ListFieldType.Text, Searchable: true, Hidden: true),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<VoucherRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var access = services.GetRequiredService<TreasuryAccess>();
        var visible = await access.VisibleIdsAsync(ct);
        var type = TypeKey;
        return from v in db.Vouchers.Where(v => v.TypeKey == type && visible.Contains(v.TreasuryAccountId))
               join a in db.Accounts on v.TreasuryAccountId equals a.Id
               select new VoucherRow
               {
                   Id = v.Id, Number = v.Number, DraftReference = v.DraftReference, Status = v.Status, DocumentDate = v.DocumentDate, CompanyId = v.CompanyId,
                   BranchId = v.BranchId, TreasuryAccountId = v.TreasuryAccountId, AccountCode = a.Code, AccountName = a.NameAr, Method = v.Method,
                   CurrencyCode = v.CurrencyCode, Amount = v.Amount, AmountBase = v.AmountBase, PartyName = v.PartyName, Description = v.Description,
                   Reference = v.Reference, SourceNumber = v.SourceNumber, IsReversal = v.ReversalOfId != null,
               };
    }
}

internal sealed class ReceiptsList : VouchersList
{
    protected override string TypeKey => TreasuryDocumentTypes.Receipt;
    protected override string Resource => TreasuryModule.Receipts;
}

internal sealed class PaymentsList : VouchersList
{
    protected override string TypeKey => TreasuryDocumentTypes.Payment;
    protected override string Resource => TreasuryModule.Payments;
}

internal sealed class ExpensesList : VouchersList
{
    protected override string TypeKey => TreasuryDocumentTypes.Expense;
    protected override string Resource => TreasuryModule.Expenses;
}

public sealed class TransferRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string FromAccount { get; set; } = "";
    public string ToAccount { get; set; } = "";
    public string CurrencyCode { get; set; } = "";
    public decimal Amount { get; set; }
    public string ToCurrencyCode { get; set; } = "";
    public decimal ToAmount { get; set; }
    public bool UseInTransit { get; set; }
    public bool Received { get; set; }
    public string? Description { get; set; }
}

internal sealed class TransfersList : ListSource<TransferRow>
{
    public override string Key => "tr.transfers";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Transfers, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Transfers, PermissionAction.Export);
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: ListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("fromAccount", "من", "From", ListFieldType.Text, Groupable: true, Searchable: true),
        new("toAccount", "إلى", "To", ListFieldType.Text, Groupable: true, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("toCurrencyCode", "عملة الاستلام", "Received currency", ListFieldType.Text, Groupable: true, Hidden: true),
        new("toAmount", "المبلغ المستلم", "Received amount", ListFieldType.Money),
        new("useInTransit", "عبر نقدية بالطريق", "Through cash in transit", ListFieldType.Boolean, Groupable: true),
        new("received", "تم الاستلام", "Received", ListFieldType.Boolean, Groupable: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<TransferRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var visible = await services.GetRequiredService<TreasuryAccess>().VisibleIdsAsync(ct);
        var accounts = db.Accounts.AsQueryable();
        return from t in db.Transfers.Where(t => visible.Contains(t.FromAccountId) || visible.Contains(t.ToAccountId))
               join f in accounts on t.FromAccountId equals f.Id
               join to in accounts on t.ToAccountId equals to.Id
               select new TransferRow
               {
                   Id = t.Id, Number = t.Number, DraftReference = t.DraftReference, Status = t.Status, DocumentDate = t.DocumentDate, CompanyId = t.CompanyId,
                   BranchId = t.BranchId, FromAccount = f.NameAr, ToAccount = to.NameAr, CurrencyCode = t.CurrencyCode, Amount = t.Amount, ToCurrencyCode = t.ToCurrencyCode,
                   ToAmount = t.ToAmount, UseInTransit = t.UseInTransit, Received = !t.UseInTransit || db.TransferReceipts.Any(r => r.TransferId == t.Id),
                   Description = t.Description,
               };
    }
}

public sealed class CustodySettlementRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid CustodianId { get; set; }
    public string CustodianCode { get; set; } = "";
    public string CustodianName { get; set; } = "";
    public string CurrencyCode { get; set; } = "";
    public decimal ExpensesTotal { get; set; }
    public decimal ReturnedAmount { get; set; }
    public decimal ReimbursedAmount { get; set; }
}

internal sealed class CustodySettlementsList : ListSource<CustodySettlementRow>
{
    public override string Key => "tr.custodySettlements";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Custody, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Custody, PermissionAction.Export);
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: ListOptions.Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("custodianId", "الموظف", "Employee", ListFieldType.Id, Groupable: true, Hidden: true),
        new("custodianCode", "كود الموظف", "Employee code", ListFieldType.Text, Searchable: true, Hidden: true),
        new("custodianName", "الموظف", "Employee", ListFieldType.Text, Groupable: true, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("expensesTotal", "المصروفات", "Expenses", ListFieldType.Money),
        new("returnedAmount", "المرتجع للخزينة", "Returned", ListFieldType.Money),
        new("reimbursedAmount", "المصروف للموظف", "Reimbursed", ListFieldType.Money),
    ];

    public override async Task<IQueryable<CustodySettlementRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var scope = await services.GetRequiredService<TreasuryAccess>().ScopeAsync(ct);
        var query = db.CustodySettlements.AsQueryable();
        if (!scope.AllBranches)
        {
            var branches = scope.BranchIds.ToList();
            query = query.Where(s => branches.Contains(s.BranchId));
        }

        return from s in query
               join c in db.Custodians on s.CustodianId equals c.Id
               select new CustodySettlementRow
               {
                   Id = s.Id, Number = s.Number, DraftReference = s.DraftReference, Status = s.Status, DocumentDate = s.DocumentDate, CompanyId = s.CompanyId,
                   BranchId = s.BranchId, CustodianId = s.CustodianId, CustodianCode = c.Code, CustodianName = c.NameAr, CurrencyCode = s.CurrencyCode,
                   ExpensesTotal = s.ExpensesTotal, ReturnedAmount = s.ReturnedAmount, ReimbursedAmount = s.ReimbursedAmount,
               };
    }
}

public sealed class IncomingChequeRow
{
    public Guid Id { get; set; }
    public string Number { get; set; } = "";
    public string? BankName { get; set; }
    public string? Drawer { get; set; }
    public DateOnly ReceivedOn { get; set; }
    public DateOnly DueDate { get; set; }
    public decimal Amount { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal AmountBase { get; set; }
    public IncomingChequeStatus Status { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid HoldingAccountId { get; set; }
    public Guid? DepositAccountId { get; set; }
    public Guid? PartnerId { get; set; }
    public string? SourceNumber { get; set; }
}

internal sealed class IncomingChequesList : ListSource<IncomingChequeRow>
{
    public override string Key => "tr.incomingCheques";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Cheques, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Cheques, PermissionAction.Export);
    public override string DefaultSort => "dueDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "رقم الشيك", "Cheque no.", ListFieldType.Text, Searchable: true),
        new("bankName", "البنك المسحوب عليه", "Drawee bank", ListFieldType.Text, Groupable: true, Searchable: true),
        new("drawer", "الساحب", "Drawer", ListFieldType.Text, Groupable: true, Searchable: true),
        new("receivedOn", "تاريخ الاستلام", "Received on", ListFieldType.Date),
        new("dueDate", "تاريخ الاستحقاق", "Due date", ListFieldType.Date, Groupable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("amountBase", "بالعملة الأساسية", "Base amount", ListFieldType.Money, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: ListOptions.IncomingStatuses),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("holdingAccountId", "الخزينة", "Held in", ListFieldType.Id, Groupable: true, Hidden: true),
        new("depositAccountId", "البنك المودع به", "Deposited at", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerId", "العميل", "Partner", ListFieldType.Id, Groupable: true, Hidden: true),
        new("sourceNumber", "السند", "Voucher", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<IncomingChequeRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var visible = await services.GetRequiredService<TreasuryAccess>().VisibleIdsAsync(ct);
        return db.IncomingCheques.Where(c => visible.Contains(c.HoldingAccountId) || (c.DepositAccountId != null && visible.Contains(c.DepositAccountId.Value)))
            .Select(c => new IncomingChequeRow
            {
                Id = c.Id, Number = c.Number, BankName = c.BankName, Drawer = c.Drawer, ReceivedOn = c.ReceivedOn, DueDate = c.DueDate, Amount = c.Amount,
                CurrencyCode = c.CurrencyCode, AmountBase = c.AmountBase, Status = c.Status, CompanyId = c.CompanyId, BranchId = c.BranchId,
                HoldingAccountId = c.HoldingAccountId, DepositAccountId = c.DepositAccountId, PartnerId = c.PartnerId, SourceNumber = c.SourceNumber,
            });
    }
}

public sealed class OutgoingChequeRow
{
    public Guid Id { get; set; }
    public string Number { get; set; } = "";
    public string? Payee { get; set; }
    public DateOnly IssuedOn { get; set; }
    public DateOnly DueDate { get; set; }
    public decimal Amount { get; set; }
    public string CurrencyCode { get; set; } = "";
    public OutgoingChequeStatus Status { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid BankAccountId { get; set; }
    public Guid? PartnerId { get; set; }
    public string? SourceNumber { get; set; }
}

internal sealed class OutgoingChequesList : ListSource<OutgoingChequeRow>
{
    public override string Key => "tr.outgoingCheques";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Cheques, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Cheques, PermissionAction.Export);
    public override string DefaultSort => "dueDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("number", "رقم الشيك", "Cheque no.", ListFieldType.Text, Searchable: true),
        new("payee", "المستفيد", "Payee", ListFieldType.Text, Groupable: true, Searchable: true),
        new("issuedOn", "تاريخ الإصدار", "Issued on", ListFieldType.Date),
        new("dueDate", "تاريخ الاستحقاق", "Due date", ListFieldType.Date, Groupable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: ListOptions.OutgoingStatuses),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Groupable: true, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("bankAccountId", "البنك", "Bank", ListFieldType.Id, Groupable: true, Hidden: true),
        new("partnerId", "المورد", "Partner", ListFieldType.Id, Groupable: true, Hidden: true),
        new("sourceNumber", "السند", "Voucher", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<OutgoingChequeRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var visible = await services.GetRequiredService<TreasuryAccess>().VisibleIdsAsync(ct);
        return db.OutgoingCheques.Where(c => visible.Contains(c.BankAccountId)).Select(c => new OutgoingChequeRow
        {
            Id = c.Id, Number = c.Number, Payee = c.Payee, IssuedOn = c.IssuedOn, DueDate = c.DueDate, Amount = c.Amount, CurrencyCode = c.CurrencyCode, Status = c.Status,
            CompanyId = c.CompanyId, BranchId = c.BranchId, BankAccountId = c.BankAccountId, PartnerId = c.PartnerId, SourceNumber = c.SourceNumber,
        });
    }
}

public sealed class StatementLineRow
{
    public Guid Id { get; set; }
    public Guid BankAccountId { get; set; }
    public Guid StatementId { get; set; }
    public DateOnly Date { get; set; }
    public string? Description { get; set; }
    public string? Reference { get; set; }
    public decimal Amount { get; set; }
    public decimal? Balance { get; set; }
    public bool Matched { get; set; }
    public bool HasEntry { get; set; }
}

internal sealed class StatementLinesList : ListSource<StatementLineRow>
{
    public override string Key => "tr.statementLines";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string ViewPermission => Permissions.Key(TreasuryModule.Reconciliation, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(TreasuryModule.Reconciliation, PermissionAction.Export);
    public override string DefaultSort => "date";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("bankAccountId", "الحساب البنكي", "Bank account", ListFieldType.Id, Groupable: true, Hidden: true),
        new("statementId", "الكشف", "Statement", ListFieldType.Id, Groupable: true, Hidden: true),
        new("date", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
        new("reference", "المرجع", "Reference", ListFieldType.Text, Searchable: true),
        new("amount", "المبلغ", "Amount", ListFieldType.Money),
        new("balance", "الرصيد", "Balance", ListFieldType.Money, SensitivePermission: TreasuryPermissions.ViewBalances),
        new("matched", "مطابق", "Matched", ListFieldType.Boolean, Groupable: true),
        new("hasEntry", "له قيد", "Has entry", ListFieldType.Boolean, Hidden: true),
    ];

    public override async Task<IQueryable<StatementLineRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var visible = await services.GetRequiredService<TreasuryAccess>().VisibleIdsAsync(ct);
        return db.StatementLines.Where(l => visible.Contains(l.BankAccountId)).Select(l => new StatementLineRow
        {
            Id = l.Id, BankAccountId = l.BankAccountId, StatementId = l.StatementId, Date = l.Date, Description = l.Description, Reference = l.Reference,
            Amount = l.Amount, Balance = l.Balance, Matched = l.MatchId != null, HasEntry = l.JournalEntryId != null,
        });
    }
}

// ------------------------------------------------------------------------------------------------
// Search: voucher numbers and cheque numbers
// ------------------------------------------------------------------------------------------------

internal abstract class VoucherSearch(TreasuryDbContext db, TreasuryAccess access) : ISearchProvider
{
    protected abstract string TypeKey { get; }
    protected abstract string Route { get; }
    public abstract string Key { get; }
    public string ModuleKey => ModuleKeys.Treasury;
    public abstract string GroupAr { get; }
    public abstract string GroupEn { get; }
    public abstract string Permission { get; }

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var type = TypeKey;
        var route = Route;
        return await db.Vouchers.AsNoTracking()
            .Where(v => v.TypeKey == type && visible.Contains(v.TreasuryAccountId))
            .Where(v => (v.Number != null && v.Number.Contains(term)) || v.DraftReference.Contains(term) || (v.Reference != null && v.Reference.Contains(term))
                        || (v.PartyName != null && EF.Functions.Collate(v.PartyName, "Arabic_CI_AI").Contains(term)))
            .OrderByDescending(v => v.DocumentDate).Take(take)
            .Select(v => new SearchHit(v.Id, (v.Number ?? v.DraftReference) + " · " + v.Amount + " " + v.CurrencyCode, v.PartyName, route + v.Id))
            .ToListAsync(ct);
    }
}

internal sealed class ReceiptSearch(TreasuryDbContext db, TreasuryAccess access) : VoucherSearch(db, access)
{
    protected override string TypeKey => TreasuryDocumentTypes.Receipt;
    protected override string Route => "/treasury/receipts/";
    public override string Key => "tr.receipts";
    public override string GroupAr => "سندات القبض";
    public override string GroupEn => "Receipt vouchers";
    public override string Permission => Permissions.Key(TreasuryModule.Receipts, PermissionAction.View);
}

internal sealed class PaymentSearch(TreasuryDbContext db, TreasuryAccess access) : VoucherSearch(db, access)
{
    protected override string TypeKey => TreasuryDocumentTypes.Payment;
    protected override string Route => "/treasury/payments/";
    public override string Key => "tr.payments";
    public override string GroupAr => "سندات الصرف";
    public override string GroupEn => "Payment vouchers";
    public override string Permission => Permissions.Key(TreasuryModule.Payments, PermissionAction.View);
}

internal sealed class ExpenseSearch(TreasuryDbContext db, TreasuryAccess access) : VoucherSearch(db, access)
{
    protected override string TypeKey => TreasuryDocumentTypes.Expense;
    protected override string Route => "/treasury/expenses/";
    public override string Key => "tr.expenses";
    public override string GroupAr => "المصروفات";
    public override string GroupEn => "Expenses";
    public override string Permission => Permissions.Key(TreasuryModule.Expenses, PermissionAction.View);
}

internal sealed class ChequeSearch(TreasuryDbContext db, TreasuryAccess access) : ISearchProvider
{
    public string Key => "tr.cheques";
    public string ModuleKey => ModuleKeys.Treasury;
    public string GroupAr => "الشيكات";
    public string GroupEn => "Cheques";
    public string Permission => Permissions.Key(TreasuryModule.Cheques, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var digits = ArabicText.Normalize(term);
        var incoming = await db.IncomingCheques.AsNoTracking()
            .Where(c => visible.Contains(c.HoldingAccountId) && (c.Number.StartsWith(digits) || (c.Drawer != null && EF.Functions.Collate(c.Drawer, "Arabic_CI_AI").Contains(term))))
            .OrderBy(c => c.DueDate).Take(take)
            .Select(c => new SearchHit(c.Id, c.Number + " · " + c.Amount + " " + c.CurrencyCode, c.Drawer, "/treasury/cheques/incoming/" + c.Id))
            .ToListAsync(ct);
        var outgoing = await db.OutgoingCheques.AsNoTracking()
            .Where(c => visible.Contains(c.BankAccountId) && (c.Number.StartsWith(digits) || (c.Payee != null && EF.Functions.Collate(c.Payee, "Arabic_CI_AI").Contains(term))))
            .OrderBy(c => c.DueDate).Take(take)
            .Select(c => new SearchHit(c.Id, c.Number + " · " + c.Amount + " " + c.CurrencyCode, c.Payee, "/treasury/cheques/outgoing/" + c.Id))
            .ToListAsync(ct);
        return incoming.Concat(outgoing).Take(take).ToList();
    }
}

// ------------------------------------------------------------------------------------------------
// Printing: receipt and payment vouchers, expenses, and the cheque itself
// ------------------------------------------------------------------------------------------------

internal abstract class VoucherPrint(TreasuryDbContext db, TreasuryAccess access, IPartnerDirectory partners) : IPrintModelProvider
{
    public abstract string DocumentTypeKey { get; }
    protected abstract (string Ar, string En) Title { get; }

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var type = DocumentTypeKey;
        var v = await db.Vouchers.AsNoTracking().Include(x => x.Lines).Include(x => x.Cheques).FirstOrDefaultAsync(x => x.Id == documentId && x.TypeKey == type, ct)
                ?? throw ApiException.NotFound();
        if (!await (await access.VisibleIdsAsync(ct)).ContainsAsync(v.TreasuryAccountId, ct))
        {
            throw ApiException.NotFound();
        }

        var account = await db.Accounts.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(a => a.Id == v.TreasuryAccountId, ct);
        var names = await partners.FindManyAsync(v.Lines.Where(l => l.PartnerId is not null).Select(l => l.PartnerId!.Value), ct);
        var categories = await db.ExpenseCategories.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete])
            .Where(c => v.Lines.Select(l => l.ExpenseCategoryId).Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        var custodians = await db.Custodians.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete])
            .Where(c => v.Lines.Select(l => l.CustodianId).Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        string Money(decimal amount) => amount.ToString("#,##0.00", CultureInfo.InvariantCulture);
        string Counterpart(VoucherLine l) => l.Kind switch
        {
            VoucherLineKind.Partner when l.PartnerId is { } p && names.TryGetValue(p, out var info) => $"{info.Code} · {info.NameAr}"
                + (l.EntryKind == PartnerEntryKind.Advance ? " (دفعة مقدمة | advance)" : ""),
            VoucherLineKind.Expense when l.ExpenseCategoryId is { } c && categories.TryGetValue(c, out var category) => $"{category.NameAr} | {category.NameEn}",
            VoucherLineKind.Custody when l.CustodianId is { } c && custodians.TryGetValue(c, out var custodian) => $"عهدة {custodian.NameAr} | Custody {custodian.NameEn}",
            _ => l.Description ?? "",
        };
        var rows = v.Lines.OrderBy(l => l.LineNo).Select(l => (IReadOnlyDictionary<string, string>)new Dictionary<string, string>
        {
            ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture),
            ["counterpart"] = Counterpart(l),
            ["description"] = l.Description ?? "",
            ["applied"] = string.Join(", ", l.Allocations.Select(a => $"{a.EntryNumber} ({Money(a.Amount)})")),
            ["amount"] = Money(l.Total),
        }).ToList();
        var header = new List<PrintField>
        {
            new(v.Direction == TreasuryDirection.Receipt ? "receivedFrom" : "paidTo", v.Direction == TreasuryDirection.Receipt ? "استلمنا من" : "صرفنا إلى",
                v.Direction == TreasuryDirection.Receipt ? "Received from" : "Paid to", v.PartyName),
            new("account", v.Direction == TreasuryDirection.Receipt ? "إلى" : "من", v.Direction == TreasuryDirection.Receipt ? "Into" : "From",
                $"{account.Code} · {account.NameAr} | {account.NameEn}"),
            new("method", "طريقة الدفع", "Method", v.Method switch
            {
                PaymentMethod.Cash => "نقدي | Cash",
                PaymentMethod.BankTransfer => "تحويل بنكي | Bank transfer",
                PaymentMethod.Cheque => "شيك | Cheque",
                _ => "بطاقة | Card",
            }),
            new("description", "البيان", "Description", v.Description),
            new("reference", "المرجع", "Reference", v.Reference),
        };
        if (v.CurrencyCode != v.AccountCurrencyCode)
        {
            header.Add(new PrintField("rate", "سعر الصرف", "Exchange rate", v.ExchangeRate.ToString("0.########", CultureInfo.InvariantCulture)));
        }

        foreach (var c in v.Cheques.OrderBy(c => c.LineNo))
        {
            header.Add(new PrintField($"cheque{c.LineNo}", "شيك", "Cheque",
                $"{c.Number} · {c.BankName ?? account.BankName} · {c.DueDate:yyyy-MM-dd} · {Money(c.Amount)}"));
        }

        return new PrintModel(Title.Ar, Title.En, v.DisplayNumber, v.DocumentDate, v.CompanyId, v.BranchId, v.CurrencyCode, header,
            [
                new PrintColumn("line", "#", "#", Numeric: true),
                new PrintColumn("counterpart", "الحساب", "Account"),
                new PrintColumn("description", "البيان", "Description"),
                new PrintColumn("applied", "سداد فواتير", "Applied to"),
                new PrintColumn("amount", "المبلغ", "Amount", Numeric: true),
            ],
            rows,
            [new PrintField("total", "الإجمالي", "Total", $"{Money(v.Amount)} {v.CurrencyCode}")],
            v.Amount, v.Notes, v.Status.ToString());
    }
}

internal sealed class ReceiptPrint(TreasuryDbContext db, TreasuryAccess access, IPartnerDirectory partners) : VoucherPrint(db, access, partners)
{
    public override string DocumentTypeKey => TreasuryDocumentTypes.Receipt;
    protected override (string Ar, string En) Title => ("سند قبض", "Receipt voucher");
}

internal sealed class PaymentPrint(TreasuryDbContext db, TreasuryAccess access, IPartnerDirectory partners) : VoucherPrint(db, access, partners)
{
    public override string DocumentTypeKey => TreasuryDocumentTypes.Payment;
    protected override (string Ar, string En) Title => ("سند صرف", "Payment voucher");
}

internal sealed class ExpensePrint(TreasuryDbContext db, TreasuryAccess access, IPartnerDirectory partners) : VoucherPrint(db, access, partners)
{
    public override string DocumentTypeKey => TreasuryDocumentTypes.Expense;
    protected override (string Ar, string En) Title => ("إيصال مصروف", "Expense voucher");
}

/// <summary>A cash transfer: from and to, the amounts of both sides, and whether it goes through cash in transit.</summary>
internal sealed class TransferPrint(TreasuryDbContext db, TreasuryAccess access) : IPrintModelProvider
{
    public string DocumentTypeKey => TreasuryDocumentTypes.Transfer;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var visible = await access.VisibleIdsAsync(ct);
        var t = await db.Transfers.AsNoTracking().FirstOrDefaultAsync(x => x.Id == documentId && (visible.Contains(x.FromAccountId) || visible.Contains(x.ToAccountId)), ct)
                ?? throw ApiException.NotFound();
        var accounts = await db.Accounts.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(a => a.Id == t.FromAccountId || a.Id == t.ToAccountId)
            .ToDictionaryAsync(a => a.Id, ct);
        var received = await db.TransferReceipts.AsNoTracking().FirstOrDefaultAsync(r => r.TransferId == t.Id, ct);
        string Money(decimal amount) => amount.ToString("#,##0.00", CultureInfo.InvariantCulture);
        string Account(Guid id) => accounts.TryGetValue(id, out var a) ? $"{a.Code} · {a.NameAr} | {a.NameEn}" : "";
        var header = new List<PrintField>
        {
            new("from", "من", "From", Account(t.FromAccountId)),
            new("to", "إلى", "To", Account(t.ToAccountId)),
            new("description", "البيان", "Description", t.Description),
            new("reference", "المرجع", "Reference", t.Reference),
        };
        if (t.UseInTransit)
        {
            header.Add(new PrintField("received", "تاريخ الاستلام", "Received on", received is null ? "نقدية بالطريق | In transit" : received.Date.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)));
        }

        var totals = new List<PrintField> { new("total", "المبلغ المحوّل", "Amount sent", $"{Money(t.Amount)} {t.CurrencyCode}") };
        if (t.ToCurrencyCode != t.CurrencyCode)
        {
            totals.Add(new PrintField("received", "المبلغ المستلم", "Amount received", $"{Money(t.ToAmount)} {t.ToCurrencyCode}"));
        }

        return new PrintModel("تحويل نقدية", "Cash transfer", t.DisplayNumber, t.DocumentDate, t.CompanyId, t.BranchId, t.CurrencyCode, header, [], [], totals, t.Amount, t.Notes,
            t.Status.ToString());
    }
}

/// <summary>A custody settlement: the employee, the expenses, and the cash given back or paid.</summary>
internal sealed class CustodySettlementPrint(TreasuryDbContext db, TreasuryAccess access, IGeneralLedger ledger) : IPrintModelProvider
{
    public string DocumentTypeKey => TreasuryDocumentTypes.CustodySettlement;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var s = await db.CustodySettlements.AsNoTracking().Include(x => x.Lines).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        if (!(await access.ScopeAsync(ct)).Allows(s.BranchId))
        {
            throw ApiException.NotFound();
        }

        var custodian = await db.Custodians.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).FirstAsync(c => c.Id == s.CustodianId, ct);
        var categoryIds = s.Lines.Select(l => l.ExpenseCategoryId).ToList();
        var categories = await db.ExpenseCategories.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(c => categoryIds.Contains(c.Id)).ToDictionaryAsync(c => c.Id, ct);
        string Money(decimal amount) => amount.ToString("#,##0.00", CultureInfo.InvariantCulture);
        var rows = new List<IReadOnlyDictionary<string, string>>();
        foreach (var l in s.Lines.OrderBy(l => l.LineNo))
        {
            string name;
            if (l.ExpenseCategoryId is { } id && categories.TryGetValue(id, out var category))
            {
                name = $"{category.NameAr} | {category.NameEn}";
            }
            else
            {
                var account = await ledger.FindAccountAsync(l.AccountId, ct);
                name = account is null ? "" : $"{account.Code} · {account.NameAr} | {account.NameEn}";
            }

            rows.Add(new Dictionary<string, string>
            {
                ["line"] = l.LineNo.ToString(CultureInfo.InvariantCulture), ["account"] = name, ["description"] = l.Description ?? "",
                ["supplier"] = string.Join(" · ", new[] { l.SupplierName, l.InvoiceNumber }.Where(x => !string.IsNullOrWhiteSpace(x))), ["amount"] = Money(l.Total),
            });
        }

        return new PrintModel("تسوية عهدة", "Custody settlement", s.DisplayNumber, s.DocumentDate, s.CompanyId, s.BranchId, s.CurrencyCode,
            [
                new PrintField("custodian", "الموظف", "Employee", $"{custodian.Code} · {custodian.NameAr} | {custodian.NameEn}"),
                new PrintField("open", "العهدة قبل التسوية", "Custody before", $"{Money(s.OpenBefore)} {s.CurrencyCode}"),
                new PrintField("description", "البيان", "Description", s.Description),
                new PrintField("reference", "المرجع", "Reference", s.Reference),
            ],
            [
                new PrintColumn("line", "#", "#", Numeric: true),
                new PrintColumn("account", "البند", "Expense"),
                new PrintColumn("description", "البيان", "Description"),
                new PrintColumn("supplier", "المورد / الفاتورة", "Supplier / invoice"),
                new PrintColumn("amount", "المبلغ", "Amount", Numeric: true),
            ],
            rows,
            [
                new PrintField("expenses", "المصروفات", "Expenses", Money(s.ExpensesTotal)),
                new PrintField("returned", "المرتجع للخزينة", "Returned", Money(s.ReturnedAmount)),
                new PrintField("reimbursed", "المصروف للموظف", "Reimbursed", Money(s.ReimbursedAmount)),
                new PrintField("total", "المسوّى من العهدة", "Settled from custody", $"{Money(s.CustodyAmount)} {s.CurrencyCode}"),
            ],
            s.CustodyAmount, s.Notes, s.Status.ToString());
    }
}

/// <summary>The print model of an outgoing cheque (the <c>tr.cheque</c> printable): payee, amount, amount in words, date and bank.</summary>
internal static class ChequePrint
{
    public static PrintModel Build(OutgoingCheque c, TreasuryAccount bank)
    {
        var amount = c.Amount.ToString("#,##0.00", CultureInfo.InvariantCulture);
        return new PrintModel("شيك", "Cheque", c.Number, c.DueDate, c.CompanyId, c.BranchId, c.CurrencyCode,
            [
                new PrintField("payee", "ادفعوا لأمر", "Pay to the order of", c.Payee),
                new PrintField("amount", "المبلغ", "Amount", $"{amount} {c.CurrencyCode}"),
                new PrintField("dueDate", "التاريخ", "Date", c.DueDate.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture)),
                new PrintField("bank", "البنك", "Bank", bank.BankName ?? bank.NameAr),
                new PrintField("account", "رقم الحساب", "Account no.", bank.AccountNumber),
                new PrintField("voucher", "السند", "Voucher", c.SourceNumber),
            ],
            [], [], [new PrintField("total", "المبلغ", "Amount", $"{amount} {c.CurrencyCode}")], c.Amount, c.Notes, c.Status.ToString());
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: draft documents and master data
// ------------------------------------------------------------------------------------------------

internal abstract class VoucherRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, Voucher>(db)
{
    public override string ModuleKey => ModuleKeys.Treasury;
    protected abstract string TypeKey { get; }

    protected override IQueryable<Voucher> Deleted(IQueryable<Voucher> query)
    {
        var type = TypeKey;
        return query.Where(v => v.TypeKey == type && v.Status == DocumentStatus.Draft);
    }

    protected override string TitleOf(Voucher entity) => $"{entity.DraftReference} · {entity.PartyName} · {entity.Amount:0.00} {entity.CurrencyCode}";
}

internal sealed class ReceiptRecyclable(TreasuryDbContext db) : VoucherRecyclable(db)
{
    public override string EntityType => TreasuryDocumentTypes.Receipt;
    public override string NameAr => "سند قبض";
    public override string NameEn => "Receipt voucher";
    public override string Permission => Permissions.Key(TreasuryModule.Receipts, PermissionAction.Edit);
    protected override string TypeKey => TreasuryDocumentTypes.Receipt;
}

internal sealed class PaymentRecyclable(TreasuryDbContext db) : VoucherRecyclable(db)
{
    public override string EntityType => TreasuryDocumentTypes.Payment;
    public override string NameAr => "سند صرف";
    public override string NameEn => "Payment voucher";
    public override string Permission => Permissions.Key(TreasuryModule.Payments, PermissionAction.Edit);
    protected override string TypeKey => TreasuryDocumentTypes.Payment;
}

internal sealed class ExpenseRecyclable(TreasuryDbContext db) : VoucherRecyclable(db)
{
    public override string EntityType => TreasuryDocumentTypes.Expense;
    public override string NameAr => "مصروف";
    public override string NameEn => "Expense";
    public override string Permission => Permissions.Key(TreasuryModule.Expenses, PermissionAction.Edit);
    protected override string TypeKey => TreasuryDocumentTypes.Expense;
}

internal sealed class TransferRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, Transfer>(db)
{
    public override string EntityType => TreasuryDocumentTypes.Transfer;
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string NameAr => "تحويل";
    public override string NameEn => "Transfer";
    public override string Permission => Permissions.Key(TreasuryModule.Transfers, PermissionAction.Edit);

    protected override IQueryable<Transfer> Deleted(IQueryable<Transfer> query) => query.Where(t => t.Status == DocumentStatus.Draft);

    protected override string TitleOf(Transfer entity) => $"{entity.DraftReference} · {entity.Amount:0.00} {entity.CurrencyCode}";
}

internal sealed class CustodySettlementRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, CustodySettlement>(db)
{
    public override string EntityType => TreasuryDocumentTypes.CustodySettlement;
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string NameAr => "تسوية عهدة";
    public override string NameEn => "Custody settlement";
    public override string Permission => Permissions.Key(TreasuryModule.Custody, PermissionAction.Edit);

    protected override IQueryable<CustodySettlement> Deleted(IQueryable<CustodySettlement> query) => query.Where(s => s.Status == DocumentStatus.Draft);

    protected override string TitleOf(CustodySettlement entity) => $"{entity.DraftReference} · {entity.ExpensesTotal:0.00} {entity.CurrencyCode}";
}

internal sealed class TreasuryAccountRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, TreasuryAccount>(db)
{
    public override string EntityType => TreasuryAccount.EntityType;
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string NameAr => "خزينة / حساب بنكي";
    public override string NameEn => "Cash box / bank account";
    public override string Permission => Permissions.Key(TreasuryModule.Accounts, PermissionAction.Edit);

    protected override string TitleOf(TreasuryAccount entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class CustodianRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, Custodian>(db)
{
    public override string EntityType => "tr.custodian";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string NameAr => "صاحب عهدة";
    public override string NameEn => "Custodian";
    public override string Permission => Permissions.Key(TreasuryModule.Custody, PermissionAction.Edit);

    protected override string TitleOf(Custodian entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class ExpenseCategoryRecyclable(TreasuryDbContext db) : SoftDeleteRecyclable<TreasuryDbContext, ExpenseCategory>(db)
{
    public override string EntityType => "tr.expenseCategory";
    public override string ModuleKey => ModuleKeys.Treasury;
    public override string NameAr => "بند مصروف";
    public override string NameEn => "Expense category";
    public override string Permission => Permissions.Key(TreasuryModule.Setup, PermissionAction.Edit);

    protected override string TitleOf(ExpenseCategory entity) => $"{entity.Code} · {entity.NameAr}";
}

// ------------------------------------------------------------------------------------------------
// Import: opening balances of cash boxes and banks
// ------------------------------------------------------------------------------------------------

/// <summary>
/// Opening balances of cash boxes and bank accounts (SPEC §4.6): one System opening entry per company and date, each account
/// against the opening-balances account per branch. Foreign accounts take the amount in their currency and the rate (or the
/// rate table on the opening date).
/// </summary>
internal sealed class OpeningBalancesImport : IImportDefinition
{
    public string Key => "tr.openingBalances";
    public string ModuleKey => ModuleKeys.Treasury;
    public string NameAr => "الأرصدة الافتتاحية للخزائن والبنوك";
    public string NameEn => "Cash box and bank opening balances";
    public string Permission => Permissions.Key(TreasuryModule.Accounts, PermissionAction.Create);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("openingDate", "تاريخ الرصيد الافتتاحي", "Opening date", ImportColumnType.Date, true, "2026-01-01"),
        new("accountCode", "كود الخزينة / البنك", "Cash box / bank code", ImportColumnType.Text, true, "CB-0001", MaxLength: 30),
        new("amount", "الرصيد", "Balance", ImportColumnType.Number, true, "25000"),
        new("rate", "سعر الصرف", "Exchange rate", ImportColumnType.Number, false, ""),
    ];

    private sealed record Line(ImportRow Row, TreasuryAccount Account, decimal Rate);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (lines, _) = await ReadAsync(rows, services, ct);
        var setup = services.GetRequiredService<IPostingSetup>();
        var rates = services.GetRequiredService<IExchangeRates>();
        var poster = services.GetRequiredService<IJournalPoster>();
        foreach (var batch in lines.GroupBy(l => (l.Account.CompanyId, Date: l.Row.Date("openingDate")!.Value)))
        {
            var baseCurrency = await rates.BaseCurrencyAsync(batch.Key.CompanyId, ct);
            var baseDecimals = await rates.DecimalsAsync(baseCurrency, ct);
            var opening = await setup.ResolveAsync(batch.Key.CompanyId, PostingPurposes.OpeningBalances, ct: ct);
            var journal = new List<JournalLineRequest>();
            foreach (var l in batch)
            {
                var amount = l.Row.Number("amount")!.Value;
                var amountBase = FxMath.ToBase(Math.Abs(amount), l.Rate, baseDecimals);
                journal.Add(new JournalLineRequest
                {
                    AccountId = l.Account.GlAccountId, BranchId = l.Account.BranchId, Debit = amount > 0 ? amount : 0, Credit = amount < 0 ? -amount : 0,
                    CurrencyCode = l.Account.CurrencyCode, ExchangeRate = l.Rate, DebitBase = amount > 0 ? amountBase : null, CreditBase = amount < 0 ? amountBase : null,
                    Description = $"رصيد افتتاحي {l.Account.Code} | Opening balance {l.Account.Code}",
                });
            }

            foreach (var branch in journal.GroupBy(j => j.BranchId))
            {
                var net = branch.Sum(j => (j.DebitBase ?? 0) - (j.CreditBase ?? 0));
                journal.Add(new JournalLineRequest
                {
                    AccountId = opening, BranchId = branch.Key, Debit = net < 0 ? -net : 0, Credit = net > 0 ? net : 0, CurrencyCode = baseCurrency, ExchangeRate = 1m,
                    Description = "أرصدة افتتاحية للخزائن والبنوك | Cash and bank opening balances",
                });
            }

            await poster.PostAsync(new JournalRequest
            {
                CompanyId = batch.Key.CompanyId, Date = batch.Key.Date, SourceType = TreasurySourceTypes.OpeningBalances,
                SourceId = NewId.Next(), SourceNumber = $"OB-TR-{batch.Key.Date:yyyyMMdd}", Description = "أرصدة افتتاحية للخزائن والبنوك | Cash and bank opening balances",
                CurrencyCode = baseCurrency, ExchangeRate = 1m, Origin = JournalOrigin.System, Kind = JournalEntryKind.Opening, Lines = journal,
            }, ct);
        }

        return rows.Count;
    }

    private static async Task<(List<Line> Lines, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<TreasuryDbContext>();
        var access = services.GetRequiredService<TreasuryAccess>();
        var rates = services.GetRequiredService<IExchangeRates>();
        var accounts = await (await access.AccountsAsync(db.Accounts.AsNoTracking(), ct)).ToDictionaryAsync(a => a.Code, StringComparer.OrdinalIgnoreCase, ct);
        var errors = new List<ImportRowError>();
        var lines = new List<Line>();
        var seen = new HashSet<(string, DateOnly)>();
        foreach (var row in rows)
        {
            if (!accounts.TryGetValue(row.Text("accountCode")!, out var account))
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", TreasuryErrorCodes.AccountNotFound));
                continue;
            }

            var date = row.Date("openingDate")!.Value;
            if (!seen.Add((account.Code, date)))
            {
                errors.Add(new ImportRowError(row.RowNumber, "accountCode", ErrorCodes.DuplicateCode));
            }

            if (row.Number("amount") is 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "amount", "MUST_NOT_BE_ZERO"));
            }

            var rate = 1m;
            if (account.CurrencyCode != await rates.BaseCurrencyAsync(account.CompanyId, ct))
            {
                var found = row.Number("rate") is > 0 and var given ? given : await rates.FindRateAsync(account.CompanyId, account.CurrencyCode, date, ct);
                if (found is null)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "rate", AccountingErrorCodes.RateMissing));
                    continue;
                }

                rate = found.Value;
            }

            lines.Add(new Line(row, account, rate));
        }

        return (lines, errors);
    }
}
