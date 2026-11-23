using System.Globalization;
using System.Text.Json;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Sales.Contracts;
using Makhazin.Modules.Sales.Domain;
using Makhazin.Modules.Sales.Infrastructure;
using Makhazin.Modules.Tax.Contracts;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Sales.Application;

internal static class SalesListOptions
{
    public static readonly IReadOnlyList<ListOption> Statuses =
    [
        new("Draft", "مسودة", "Draft"), new("PendingApproval", "بانتظار الاعتماد", "Pending approval"), new("Approved", "معتمد", "Approved"), new("Posted", "مرحّل", "Posted"),
        new("Cancelled", "ملغي", "Cancelled"),
    ];

    public static readonly IReadOnlyList<ListOption> Kinds = [new("Standard", "عادية", "Standard"), new("Direct", "مباشرة", "Direct"), new("Pos", "نقطة بيع", "POS")];

    public static readonly IReadOnlyList<ListOption> Credit =
    [
        new("NotChecked", "لم يُفحص", "Not checked"), new("Ok", "سليم", "OK"), new("ApprovalRequired", "يحتاج اعتماد", "Approval required"),
        new("Overridden", "تجاوز بصلاحية", "Overridden"),
    ];

    public static ListField[] DocumentFields() =>
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("customerId", "العميل", "Customer", ListFieldType.Id, Groupable: true),
        new("salesRepId", "المندوب", "Sales rep", ListFieldType.Id, Groupable: true, Hidden: true),
        new("reference", "المرجع", "Reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];
}

// ------------------------------------------------------------------------------------------------
// Lists (the data scope of SalesAccess: branches and own customers)
// ------------------------------------------------------------------------------------------------

public abstract class SalesRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public Guid? CustomerId { get; set; }
    public Guid? SalesRepId { get; set; }
    public string? Reference { get; set; }
    public bool IsReversal { get; set; }
}

public sealed class QuotationRow : SalesRow
{
    public DateOnly ValidUntil { get; set; }
    public string? CustomerReference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal TotalBase { get; set; }
    public bool? Accepted { get; set; }
    public int Revision { get; set; }
}

internal sealed class QuotationsList : ListSource<QuotationRow>
{
    public override string Key => "sa.quotations";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Quotations, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Quotations, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.Quotation;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("validUntil", "صالح حتى", "Valid until", ListFieldType.Date),
        new("customerReference", "مرجع العميل", "Customer reference", ListFieldType.Text, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money),
        new("totalBase", "الإجمالي بالعملة الأساسية", "Total (base)", ListFieldType.Money, Hidden: true),
        new("accepted", "قبول العميل", "Accepted", ListFieldType.Boolean, Groupable: true),
        new("revision", "التعديل", "Revision", ListFieldType.Number, Hidden: true),
    ];

    public override async Task<IQueryable<QuotationRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.Quotations.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new QuotationRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, ValidUntil = d.ValidUntil,
            CustomerReference = d.CustomerReference, CurrencyCode = d.CurrencyCode, Total = d.Total, TotalBase = d.TotalBase, Revision = d.Revision,
            Accepted = db.QuotationResponses.Where(r => r.QuotationId == d.Id).OrderByDescending(r => r.RespondedAt).Select(r => (bool?)r.Accepted).FirstOrDefault(),
        });
    }
}

public sealed class OrderRow : SalesRow
{
    public DateOnly? ExpectedDate { get; set; }
    public string? CustomerReference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal TotalBase { get; set; }
    public CreditStatus CreditStatus { get; set; }
    public int LineCount { get; set; }
}

internal sealed class OrdersList : ListSource<OrderRow>
{
    public override string Key => "sa.orders";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Orders, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Orders, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.Order;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("expectedDate", "موعد التسليم", "Expected date", ListFieldType.Date),
        new("customerReference", "مرجع العميل", "Customer reference", ListFieldType.Text, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money),
        new("totalBase", "الإجمالي بالعملة الأساسية", "Total (base)", ListFieldType.Money, Hidden: true),
        new("creditStatus", "الائتمان", "Credit", ListFieldType.Enum, Groupable: true, Options: SalesListOptions.Credit),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
    ];

    public override async Task<IQueryable<OrderRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.Orders.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new OrderRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, ExpectedDate = d.ExpectedDate,
            CustomerReference = d.CustomerReference, CurrencyCode = d.CurrencyCode, Total = d.Total, TotalBase = d.TotalBase, CreditStatus = d.CreditStatus,
            LineCount = d.Lines.Count,
        });
    }
}

public sealed class DeliveryRow : SalesRow
{
    public Guid OrderId { get; set; }
    public Guid WarehouseId { get; set; }
    public bool InWarehouse { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalCostBase { get; set; }
}

internal sealed class DeliveriesList : ListSource<DeliveryRow>
{
    public override string Key => "sa.deliveries";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Deliveries, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Deliveries, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.Delivery;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("orderId", "أمر البيع", "Order", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true),
        new("inWarehouse", "في المخزن", "In the warehouse", ListFieldType.Boolean, Groupable: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalCostBase", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
    ];

    public override async Task<IQueryable<DeliveryRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.Deliveries.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new DeliveryRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, OrderId = d.OrderId, WarehouseId = d.WarehouseId,
            InWarehouse = d.FlowId != null && d.Status == DocumentStatus.Draft, TotalQuantity = d.TotalQuantity, TotalCostBase = d.TotalCostBase,
        });
    }
}

public sealed class InvoiceRow : SalesRow
{
    public string TypeKey { get; set; } = "";
    public InvoiceKind Kind { get; set; }
    public DateOnly? DueDate { get; set; }
    public string? CustomerReference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }
    public decimal PaidAmount { get; set; }
    public decimal CostTotalBase { get; set; }
    public decimal MarginBase { get; set; }
    public EInvoiceStatus? EInvoiceStatus { get; set; }
}

internal sealed class InvoicesList : ListSource<InvoiceRow>
{
    public override string Key => "sa.invoices";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Invoices, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Invoices, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.Invoice;
    public override string DefaultSort => "documentDate";

    private static readonly IReadOnlyList<ListOption> EStatuses = Enum.GetNames<EInvoiceStatus>().Select(n => new ListOption(n, n, n)).ToList();

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("typeKey", "النوع", "Type", ListFieldType.Text, Groupable: true, Hidden: true),
        new("kind", "الفاتورة", "Kind", ListFieldType.Enum, Groupable: true, Options: SalesListOptions.Kinds),
        new("dueDate", "الاستحقاق", "Due date", ListFieldType.Date),
        new("customerReference", "مرجع العميل", "Customer reference", ListFieldType.Text, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money),
        new("payable", "المستحق", "Payable", ListFieldType.Money, Hidden: true),
        new("totalBase", "الإجمالي بالعملة الأساسية", "Total (base)", ListFieldType.Money, Hidden: true),
        new("paidAmount", "المدفوع مع الفاتورة", "Paid on the spot", ListFieldType.Money, Hidden: true),
        new("costTotalBase", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("marginBase", "هامش الربح", "Margin", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewMargin),
        new("eInvoiceStatus", "الفاتورة الإلكترونية", "E-invoice", ListFieldType.Enum, Groupable: true, Options: EStatuses),
    ];

    public override async Task<IQueryable<InvoiceRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.Invoices.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new InvoiceRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, TypeKey = d.TypeKey, Kind = d.Kind,
            DueDate = d.DueDate, CustomerReference = d.CustomerReference, CurrencyCode = d.CurrencyCode, Total = d.Total, Payable = d.Payable, TotalBase = d.TotalBase,
            PaidAmount = d.PaidAmount, CostTotalBase = d.CostTotalBase, MarginBase = d.Status == DocumentStatus.Posted ? d.NetTotal * d.ExchangeRate - d.CostTotalBase : 0,
            EInvoiceStatus = db.EInvoiceStates.Where(s => s.DocumentId == d.Id).Select(s => (EInvoiceStatus?)s.Status).FirstOrDefault(),
        });
    }
}

public sealed class ReturnRow : SalesRow
{
    public Guid InvoiceId { get; set; }
    public Guid WarehouseId { get; set; }
    public bool ToInspection { get; set; }
    public bool InWarehouse { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalCostBase { get; set; }
}

internal sealed class ReturnsList : ListSource<ReturnRow>
{
    public override string Key => "sa.returns";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Returns, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Returns, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.Return;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("invoiceId", "الفاتورة", "Invoice", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true),
        new("toInspection", "للفحص", "To inspection", ListFieldType.Boolean, Groupable: true),
        new("inWarehouse", "في المخزن", "In the warehouse", ListFieldType.Boolean, Groupable: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalCostBase", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
    ];

    public override async Task<IQueryable<ReturnRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.Returns.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new ReturnRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, InvoiceId = d.InvoiceId,
            WarehouseId = d.WarehouseId, ToInspection = d.ToInspection, InWarehouse = d.FlowId != null && d.Status == DocumentStatus.Draft, TotalQuantity = d.TotalQuantity,
            TotalCostBase = d.TotalCostBase,
        });
    }
}

public sealed class CreditNoteRow : SalesRow
{
    public Guid? InvoiceId { get; set; }
    public Guid? ReturnId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal TotalBase { get; set; }
    public string? Reason { get; set; }
}

internal sealed class CreditNotesList : ListSource<CreditNoteRow>
{
    public override string Key => "sa.creditNotes";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.CreditNotes, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.CreditNotes, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesDocumentTypes.CreditNote;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. SalesListOptions.DocumentFields(),
        new("invoiceId", "الفاتورة", "Invoice", ListFieldType.Id, Hidden: true),
        new("returnId", "المرتجع", "Return", ListFieldType.Id, Hidden: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money),
        new("totalBase", "الإجمالي بالعملة الأساسية", "Total (base)", ListFieldType.Money, Hidden: true),
        new("reason", "السبب", "Reason", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<CreditNoteRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<SalesDbContext>();
        return (await services.GetRequiredService<SalesAccess>().FilterAsync(db.CreditNotes.AsNoTracking(), d => d.CustomerId, ct)).Select(d => new CreditNoteRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            CustomerId = d.CustomerId, SalesRepId = d.SalesRepId, Reference = d.Reference, IsReversal = d.ReversalOfId != null, InvoiceId = d.InvoiceId, ReturnId = d.ReturnId,
            CurrencyCode = d.CurrencyCode, Total = d.Total, TotalBase = d.TotalBase, Reason = d.Reason,
        });
    }
}

public sealed class PriceListRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public PriceListKind Kind { get; set; }
    public string CurrencyCode { get; set; } = "";
    public bool PricesIncludeTax { get; set; }
    public bool IsDefault { get; set; }
    public Guid? CompanyId { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public bool IsActive { get; set; }
    public int LineCount { get; set; }
}

internal sealed class PriceListsList : ListSource<PriceListRow>
{
    public override string Key => "sa.priceLists";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.PriceLists, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.PriceLists, PermissionAction.Export);
    public override string? CustomFieldEntityType => PriceList.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم", "Name (Arabic)", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزية", "Name", ListFieldType.Text, Searchable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true,
            Options: [new("Retail", "قطاعي", "Retail"), new("Wholesale", "جملة", "Wholesale"), new("Distributor", "موزعين", "Distributor"), new("Other", "أخرى", "Other")]),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("pricesIncludeTax", "شامل الضريبة", "Tax included", ListFieldType.Boolean),
        new("isDefault", "افتراضية", "Default", ListFieldType.Boolean, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("validFrom", "من", "Valid from", ListFieldType.Date),
        new("validTo", "إلى", "Valid to", ListFieldType.Date),
        new("isActive", "نشطة", "Active", ListFieldType.Boolean, Groupable: true),
        new("lineCount", "الأسعار", "Prices", ListFieldType.Number),
    ];

    public override Task<IQueryable<PriceListRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<SalesDbContext>().PriceLists.AsNoTracking().Select(d => new PriceListRow
        {
            Id = d.Id, Code = d.Code, NameAr = d.NameAr, NameEn = d.NameEn, Kind = d.Kind, CurrencyCode = d.CurrencyCode, PricesIncludeTax = d.PricesIncludeTax,
            IsDefault = d.IsDefault, CompanyId = d.CompanyId, ValidFrom = d.ValidFrom, ValidTo = d.ValidTo, IsActive = d.IsActive, LineCount = d.Lines.Count,
        }));
}

public sealed class DiscountRuleRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public DiscountKind Kind { get; set; }
    public decimal Value { get; set; }
    public Guid? ItemId { get; set; }
    public Guid? ItemGroupId { get; set; }
    public Guid? CustomerId { get; set; }
    public Guid? PartnerGroupId { get; set; }
    public decimal MinQuantity { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public int Priority { get; set; }
    public bool Stackable { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class DiscountRulesList : ListSource<DiscountRuleRow>
{
    public override string Key => "sa.discounts";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Discounts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Discounts, PermissionAction.Export);
    public override string? CustomFieldEntityType => DiscountRule.EntityType;
    public override string DefaultSort => "priority";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم", "Name", ListFieldType.Text, Searchable: true),
        new("kind", "النوع", "Kind", ListFieldType.Enum, Groupable: true,
            Options: [new("Percent", "نسبة", "Percent"), new("Amount", "مبلغ", "Amount"), new("FreeGoods", "كمية مجانية", "Free goods")]),
        new("value", "القيمة", "Value", ListFieldType.Number),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Groupable: true),
        new("itemGroupId", "مجموعة الأصناف", "Item group", ListFieldType.Id, Groupable: true),
        new("customerId", "العميل", "Customer", ListFieldType.Id, Groupable: true),
        new("partnerGroupId", "مجموعة العملاء", "Customer group", ListFieldType.Id, Groupable: true),
        new("minQuantity", "أقل كمية", "Minimum quantity", ListFieldType.Number),
        new("validFrom", "من", "Valid from", ListFieldType.Date),
        new("validTo", "إلى", "Valid to", ListFieldType.Date),
        new("priority", "الأولوية", "Priority", ListFieldType.Number),
        new("stackable", "يجمع مع غيره", "Stackable", ListFieldType.Boolean),
        new("isActive", "نشطة", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override Task<IQueryable<DiscountRuleRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<SalesDbContext>().DiscountRules.AsNoTracking().Select(d => new DiscountRuleRow
        {
            Id = d.Id, Code = d.Code, NameAr = d.NameAr, Kind = d.Kind, Value = d.Value, ItemId = d.ItemId, ItemGroupId = d.ItemGroupId, CustomerId = d.CustomerId,
            PartnerGroupId = d.PartnerGroupId, MinQuantity = d.MinQuantity, ValidFrom = d.ValidFrom, ValidTo = d.ValidTo, Priority = d.Priority, Stackable = d.Stackable,
            IsActive = d.IsActive,
        }));
}

public sealed class RepRow
{
    public Guid Id { get; set; }
    public string Code { get; set; } = "";
    public string NameAr { get; set; } = "";
    public string NameEn { get; set; } = "";
    public Guid? UserId { get; set; }
    public Guid? BranchId { get; set; }
    public CommissionBasis CommissionBasis { get; set; }
    public decimal CommissionPercent { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class RepsList : ListSource<RepRow>
{
    public override string Key => "sa.reps";
    public override string ModuleKey => SalesModule.Key;
    public override string ViewPermission => Permissions.Key(SalesModule.Reps, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(SalesModule.Reps, PermissionAction.Export);
    public override string? CustomFieldEntityType => SalesRep.EntityType;
    public override string DefaultSort => "code";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("code", "الكود", "Code", ListFieldType.Text, Searchable: true),
        new("nameAr", "الاسم", "Name (Arabic)", ListFieldType.Text, Searchable: true),
        new("nameEn", "الاسم بالإنجليزية", "Name", ListFieldType.Text, Searchable: true),
        new("userId", "المستخدم", "User", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true),
        new("commissionBasis", "أساس العمولة", "Commission basis", ListFieldType.Enum, Groupable: true,
            Options: [new("Sales", "المبيعات", "Sales"), new("Collections", "التحصيل", "Collections")]),
        new("commissionPercent", "نسبة العمولة", "Commission %", ListFieldType.Number),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override Task<IQueryable<RepRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<SalesDbContext>().Reps.AsNoTracking().Select(d => new RepRow
        {
            Id = d.Id, Code = d.Code, NameAr = d.NameAr, NameEn = d.NameEn, UserId = d.UserId, BranchId = d.BranchId, CommissionBasis = d.CommissionBasis,
            CommissionPercent = d.CommissionPercent, IsActive = d.IsActive,
        }));
}

// ------------------------------------------------------------------------------------------------
// Search: document numbers and the customer's reference
// ------------------------------------------------------------------------------------------------

internal sealed class SalesSearch(SalesDbContext db, SalesAccess access, IPermissionChecker permissions) : ISearchProvider
{
    public string Key => "sa.documents";
    public string ModuleKey => SalesModule.Key;
    public string GroupAr => "مستندات المبيعات";
    public string GroupEn => "Sales documents";
    public string Permission => Permissions.Key(SalesModule.Orders, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var hits = new List<SearchHit>();
        async Task AddAsync<T>(string resource, IQueryable<T> query, System.Linq.Expressions.Expression<Func<T, Guid?>> customer,
            Func<IQueryable<T>, IQueryable<SearchHit>> project) where T : Document
        {
            if (hits.Count < take && await permissions.HasAsync(Permissions.Key(resource, PermissionAction.View), ct))
            {
                hits.AddRange(await project(await access.FilterAsync(query.AsNoTracking(), customer, ct)).Take(take - hits.Count).ToListAsync(ct));
            }
        }

        await AddAsync(SalesModule.Orders, db.Orders, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.CustomerReference != null && d.CustomerReference.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.CustomerReference, "/sales/orders/" + d.Id)));
        await AddAsync(SalesModule.Invoices, db.Invoices, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.CustomerReference != null && d.CustomerReference.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.CustomerReference, "/sales/invoices/" + d.Id)));
        await AddAsync(SalesModule.Quotations, db.Quotations, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.CustomerReference != null && d.CustomerReference.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.CustomerReference, "/sales/quotations/" + d.Id)));
        await AddAsync(SalesModule.Deliveries, db.Deliveries, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Reference, "/sales/deliveries/" + d.Id)));
        await AddAsync(SalesModule.Returns, db.Returns, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Reason, "/sales/returns/" + d.Id)));
        await AddAsync(SalesModule.CreditNotes, db.CreditNotes, d => d.CustomerId, q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Reason, "/sales/credit-notes/" + d.Id)));
        return hits;
    }
}

// ------------------------------------------------------------------------------------------------
// Imports: price list lines, discount rules, monthly targets
// ------------------------------------------------------------------------------------------------

/// <summary>Prices of price lists from Excel or CSV (a line of the same list, item, unit, minimum quantity and start is replaced).</summary>
internal sealed class PriceListLinesImport : IImportDefinition
{
    public string Key => "sa.priceLists";
    public string ModuleKey => SalesModule.Key;
    public string NameAr => "أسعار قوائم الأسعار";
    public string NameEn => "Price list prices";
    public string Permission => Permissions.Key(SalesModule.PriceLists, PermissionAction.Edit);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("priceListCode", "كود القائمة", "Price list code", ImportColumnType.Text, true, "RETAIL", MaxLength: 30),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("unitCode", "الوحدة", "Unit", ImportColumnType.Text, false, "CTN", MaxLength: 20),
        new("unitPrice", "السعر", "Price", ImportColumnType.Number, true, "125.5"),
        new("minQuantity", "من كمية", "From quantity", ImportColumnType.Number, false, "0"),
        new("minimumPrice", "أقل سعر", "Minimum price", ImportColumnType.Number, false, ""),
        new("validFrom", "من تاريخ", "Valid from", ImportColumnType.Date, false, "2026-01-01"),
        new("validTo", "إلى تاريخ", "Valid to", ImportColumnType.Date, false, ""),
    ];

    private sealed record Parsed(Guid PriceListId, PriceListLineBody Line);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var db = services.GetRequiredService<SalesDbContext>();
        var admin = services.GetRequiredService<PricingAdmin>();
        foreach (var group in parsed.GroupBy(p => p.PriceListId))
        {
            var list = await db.PriceLists.Include(l => l.Lines).FirstAsync(l => l.Id == group.Key, ct);
            await admin.AddLinesAsync(list, group.Select(p => p.Line).ToList(), ct);
            await db.SaveChangesAsync(ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        var parsed = new List<Parsed>();
        var db = services.GetRequiredService<SalesDbContext>();
        var lists = await db.PriceLists.AsNoTracking().ToDictionaryAsync(l => l.Code, l => l.Id, StringComparer.OrdinalIgnoreCase, ct);
        var items = await ImportItems.LoadAsync(services, rows.Select(r => r.Text("itemCode")), ct);
        foreach (var row in rows)
        {
            if (!lists.TryGetValue(row.Text("priceListCode") ?? "", out var listId))
            {
                errors.Add(new ImportRowError(row.RowNumber, "priceListCode", SalesErrorCodes.PriceListNotFound));
                continue;
            }

            if (items.GetValueOrDefault(row.Text("itemCode") ?? "") is not { } item)
            {
                errors.Add(new ImportRowError(row.RowNumber, "itemCode", SalesErrorCodes.ItemNotFound));
                continue;
            }

            var unit = row.Text("unitCode") is { } unitCode ? item.Units.FirstOrDefault(u => string.Equals(u.Code, unitCode, StringComparison.OrdinalIgnoreCase)) : item.BaseUnit;
            if (unit is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "unitCode", SalesErrorCodes.UnitNotAllowed));
                continue;
            }

            if (row.Number("unitPrice") is not >= 0 || row.Number("minQuantity") is < 0 || row.Number("minimumPrice") is < 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "unitPrice", SalesErrorCodes.InvalidPrice));
                continue;
            }

            parsed.Add(new Parsed(listId, new PriceListLineBody(item.Id, row.Number("unitPrice")!.Value, unit.UnitId, row.Number("minQuantity") ?? 0, row.Number("minimumPrice"),
                row.Date("validFrom"), row.Date("validTo"))));
        }

        return (parsed, errors);
    }
}

internal static class ImportItems
{
    public static async Task<Dictionary<string, ItemInfo?>> LoadAsync(IServiceProvider services, IEnumerable<string?> codes, CancellationToken ct)
    {
        var catalog = services.GetRequiredService<IItemCatalog>();
        var items = new Dictionary<string, ItemInfo?>(StringComparer.OrdinalIgnoreCase);
        foreach (var code in codes.Where(c => c is not null).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            items[code!] = await catalog.FindByCodeAsync(code!, ct);
        }

        return items;
    }
}

/// <summary>Discount rules from Excel or CSV (a rule of the same code is replaced).</summary>
internal sealed class DiscountRulesImport : IImportDefinition
{
    public string Key => "sa.discounts";
    public string ModuleKey => SalesModule.Key;
    public string NameAr => "قواعد الخصم";
    public string NameEn => "Discount rules";
    public string Permission => Permissions.Key(SalesModule.Discounts, PermissionAction.Edit);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("code", "الكود", "Code", ImportColumnType.Text, true, "DISC-10", MaxLength: 30),
        new("nameAr", "الاسم", "Name", ImportColumnType.Text, true, "خصم 10%", MaxLength: 200),
        new("kind", "النوع", "Kind", ImportColumnType.Text, true, "Percent", MaxLength: 20),
        new("value", "القيمة", "Value", ImportColumnType.Number, false, "10"),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, false, "", MaxLength: 50),
        new("customerCode", "كود العميل", "Customer code", ImportColumnType.Text, false, "", MaxLength: 30),
        new("minQuantity", "أقل كمية", "Minimum quantity", ImportColumnType.Number, false, "0"),
        new("buyQuantity", "اشتري", "Buy", ImportColumnType.Number, false, ""),
        new("freeQuantity", "وخد", "Get free", ImportColumnType.Number, false, ""),
        new("currency", "العملة", "Currency", ImportColumnType.Text, false, "", MaxLength: 3),
        new("validFrom", "من تاريخ", "Valid from", ImportColumnType.Date, false, ""),
        new("validTo", "إلى تاريخ", "Valid to", ImportColumnType.Date, false, ""),
        new("priority", "الأولوية", "Priority", ImportColumnType.Number, false, "100"),
        new("stackable", "يجمع مع غيره", "Stackable", ImportColumnType.Boolean, false, "no"),
    ];

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var db = services.GetRequiredService<SalesDbContext>();
        var admin = services.GetRequiredService<PricingAdmin>();
        foreach (var request in parsed)
        {
            var rule = await db.DiscountRules.FirstOrDefaultAsync(r => r.Code == request.Code.Trim().ToUpper(), ct);
            if (rule is null)
            {
                rule = new DiscountRule();
                db.DiscountRules.Add(rule);
            }

            await admin.ApplyAsync(rule, request, ct);
            await db.SaveChangesAsync(ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<SaveDiscountRuleRequest> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services,
        CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        var parsed = new List<SaveDiscountRuleRequest>();
        var items = await ImportItems.LoadAsync(services, rows.Select(r => r.Text("itemCode")), ct);
        var customers = await services.GetRequiredService<IPartnerDirectory>().FindByCodesAsync(rows.Select(r => r.Text("customerCode") ?? ""), ct);
        foreach (var row in rows)
        {
            if (!Enum.TryParse<DiscountKind>(row.Text("kind"), true, out var kind))
            {
                errors.Add(new ImportRowError(row.RowNumber, "kind", SalesErrorCodes.InvalidDiscountRule));
                continue;
            }

            Guid? itemId = null;
            if (row.Text("itemCode") is { } itemCode)
            {
                if (items.GetValueOrDefault(itemCode) is not { } item)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "itemCode", SalesErrorCodes.ItemNotFound));
                    continue;
                }

                itemId = item.Id;
            }

            Guid? customerId = null;
            if (row.Text("customerCode") is { } customerCode)
            {
                if (!customers.TryGetValue(customerCode, out var customer) || !customer.IsCustomer)
                {
                    errors.Add(new ImportRowError(row.RowNumber, "customerCode", SalesErrorCodes.CustomerNotFound));
                    continue;
                }

                customerId = customer.Id;
            }

            var request = new SaveDiscountRuleRequest(row.Text("code")!, row.Text("nameAr")!, kind, row.Number("value") ?? 0, null, itemId, null, customerId, null,
                row.Number("minQuantity") ?? 0, row.Number("buyQuantity") ?? 0, row.Number("freeQuantity") ?? 0, null, row.Text("currency"), row.Date("validFrom"),
                row.Date("validTo"), (int)(row.Number("priority") ?? 100), row.Boolean("stackable") ?? false);
            var invalid = kind switch
            {
                DiscountKind.Percent => request.Value is <= 0 or > 100,
                DiscountKind.Amount => request.Value <= 0 || request.CurrencyCode is null,
                _ => request.BuyQuantity <= 0 || request.FreeQuantity <= 0,
            };
            if (invalid)
            {
                errors.Add(new ImportRowError(row.RowNumber, "value", SalesErrorCodes.InvalidDiscountRule));
                continue;
            }

            parsed.Add(request);
        }

        return (parsed, errors);
    }
}

/// <summary>Reps' monthly targets from Excel or CSV (rep code, company code, year, month, amount; an existing month is replaced).</summary>
internal sealed class TargetsImport : IImportDefinition
{
    public string Key => "sa.targets";
    public string ModuleKey => SalesModule.Key;
    public string NameAr => "تارجت المندوبين";
    public string NameEn => "Sales rep targets";
    public string Permission => Permissions.Key(SalesModule.Reps, PermissionAction.Edit);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("repCode", "كود المندوب", "Rep code", ImportColumnType.Text, true, "REP-1", MaxLength: 30),
        new("companyCode", "كود الشركة", "Company code", ImportColumnType.Text, false, "", MaxLength: 30),
        new("year", "السنة", "Year", ImportColumnType.Number, true, "2026"),
        new("month", "الشهر", "Month", ImportColumnType.Number, true, "11"),
        new("amount", "التارجت", "Target", ImportColumnType.Number, true, "250000"),
    ];

    private sealed record Parsed(Guid RepId, TargetBody Target);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var db = services.GetRequiredService<SalesDbContext>();
        var reps = services.GetRequiredService<SalesReps>();
        foreach (var group in parsed.GroupBy(p => p.RepId))
        {
            var rep = await db.Reps.FirstAsync(r => r.Id == group.Key, ct);
            await reps.SetTargetsAsync(rep, group.Select(p => p.Target).ToList(), ct);
            await db.SaveChangesAsync(ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        var parsed = new List<Parsed>();
        var db = services.GetRequiredService<SalesDbContext>();
        var reps = await db.Reps.AsNoTracking().ToDictionaryAsync(r => r.Code, r => r.Id, StringComparer.OrdinalIgnoreCase, ct);
        var companies = await services.GetRequiredService<SalesLookups>().CompaniesAsync(ct);
        foreach (var row in rows)
        {
            if (!reps.TryGetValue(row.Text("repCode") ?? "", out var repId))
            {
                errors.Add(new ImportRowError(row.RowNumber, "repCode", SalesErrorCodes.RepNotFound));
                continue;
            }

            var company = row.Text("companyCode") is { } code ? companies.FirstOrDefault(c => string.Equals(c.Code, code, StringComparison.OrdinalIgnoreCase)) : companies.FirstOrDefault();
            if (company is null)
            {
                errors.Add(new ImportRowError(row.RowNumber, "companyCode", ErrorCodes.NotFound));
                continue;
            }

            var (year, month, amount) = ((int)(row.Number("year") ?? 0), (int)(row.Number("month") ?? 0), row.Number("amount") ?? -1);
            if (month is < 1 or > 12 || year is < 2000 or > 2200 || amount < 0)
            {
                errors.Add(new ImportRowError(row.RowNumber, "month", SalesErrorCodes.InvalidTarget));
                continue;
            }

            parsed.Add(new Parsed(repId, new TargetBody(company.Id, year, month, amount)));
        }

        return (parsed, errors);
    }
}

// ------------------------------------------------------------------------------------------------
// Printing: bilingual models (the invoice and the credit note as tax invoices: Egypt / Saudi Arabia, ZATCA QR); the delivery note and the
// return have no prices
// ------------------------------------------------------------------------------------------------

internal sealed class SalesPrintSupport(IPartnerDirectory partners, IItemCatalog catalog, SalesDbContext db)
{
    public static string Quantity(decimal q) => q.ToString("#,##0.######", CultureInfo.InvariantCulture);

    public static string Money(decimal a) => a.ToString("#,##0.00", CultureInfo.InvariantCulture);

    public static string Price(decimal a) => a.ToString("#,##0.00####", CultureInfo.InvariantCulture);

    public async Task<string?> CustomerAsync(Guid? customerId, CancellationToken ct) =>
        customerId is { } id && await partners.FindAsync(id, ct) is { } p ? $"{p.Code} · {p.NameAr} | {p.NameEn}" + (p.TaxNumber is null ? "" : $" ({p.TaxNumber})") : null;

    public async Task<string?> RepAsync(Guid? repId, CancellationToken ct) =>
        repId is { } id ? await db.Reps.AsNoTracking().IgnoreQueryFilters([QueryFilters.SoftDelete]).Where(r => r.Id == id).Select(r => r.NameAr + " | " + r.NameEn)
            .FirstOrDefaultAsync(ct) : null;

    public async Task<IReadOnlyDictionary<Guid, ItemInfo>> ItemsAsync(IEnumerable<Guid?> ids, CancellationToken ct) =>
        await catalog.FindManyAsync(ids.Where(i => i is not null).Select(i => i!.Value).Distinct(), ct);

    public static string Item(IReadOnlyDictionary<Guid, ItemInfo> items, Guid? itemId, string? description) =>
        itemId is { } id && items.TryGetValue(id, out var i) ? $"{i.Code} · {i.NameAr}" + (description is null ? "" : $" ({description})") : description ?? "";

    public static string Unit(IReadOnlyDictionary<Guid, ItemInfo> items, Guid? itemId, Guid? unitId) =>
        itemId is { } id && items.TryGetValue(id, out var i) ? i.Unit(unitId)?.Code ?? "" : "";

    public static IReadOnlyDictionary<string, string> Line(params (string Key, string? Value)[] cells) => cells.ToDictionary(c => c.Key, c => c.Value ?? "");

    public static PrintColumn[] Columns(params PrintColumn[] extra) =>
        [new("line", "#", "#", Numeric: true), new("item", "الصنف / البيان", "Item / description"), new("unit", "الوحدة", "Unit"), new("quantity", "الكمية", "Quantity", Numeric: true), .. extra];

    /// <summary>A quotation or order: lines with price, discounts, tax and total, and the document totals.</summary>
    public async Task<PrintModel> PricedAsync(string titleAr, string titleEn, PricedDocument d, IReadOnlyList<PricedLine> lines, IReadOnlyList<PrintField> header,
        CancellationToken ct)
    {
        var items = await ItemsAsync(lines.Select(l => l.ItemId), ct);
        return new PrintModel(titleAr, titleEn, d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("customer", "العميل", "Customer", await CustomerAsync(d.CustomerId, ct)), new("rep", "المندوب", "Sales rep", await RepAsync(d.SalesRepId, ct)),
                new("customerReference", "مرجع العميل", "Customer reference", d.CustomerReference), .. header,
            ],
            Columns(new PrintColumn("price", "السعر", "Price", true), new PrintColumn("discount", "الخصم", "Discount", true), new PrintColumn("tax", "الضريبة", "Tax", true),
                new PrintColumn("total", "الإجمالي", "Total", true)),
            lines.OrderBy(l => l.LineNo).Select(l => Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)), ("item", Item(items, l.ItemId, l.IsFree ? "مجاني | free" : l.Description)),
                ("unit", Unit(items, l.ItemId, l.UnitId)), ("quantity", Quantity(l.Quantity)), ("price", Price(l.UnitPrice)), ("discount", Money(l.DiscountAmount)),
                ("tax", Money(l.TaxAmount)), ("total", Money(l.LineTotal)))).ToList(),
            [
                new("gross", "الإجمالي قبل الخصم", "Gross", Money(d.GrossTotal)), new("discount", "الخصم", "Discount", Money(d.DiscountTotal)),
                new("net", "الصافي", "Net", Money(d.NetTotal)), new("tax", "الضريبة", "Tax", Money(d.TaxTotal)),
                new("total", "الإجمالي", "Total", $"{Money(d.Total)} {d.CurrencyCode}"),
            ], d.Total, d.Notes, d.Status.ToString());
    }

    /// <summary>The tax invoice of an invoice or credit note (P8's print model), from the posting's own calculation.</summary>
    public async Task<PrintModel> TaxInvoiceAsync(ITaxInvoicePrint print, SalesTaxes taxes, Document d, TaxDocumentKind kind, Guid? customerId, EInvoiceParty? buyer,
        string? snapshot, DateTimeOffset? issuedAt, IReadOnlyList<(Guid? ItemId, string? Description, Guid? UnitId, decimal Quantity, decimal UnitPrice, decimal? Discount,
            Guid? Category, IReadOnlyList<Guid>? Codes, bool IsStock)> lines, bool pricesIncludeTax, decimal? documentDiscount, string? originalNumber, CancellationToken ct)
    {
        var result = snapshot is not null
            ? JsonSerializer.Deserialize<TaxDocumentResult>(snapshot, OutboxExtensions.Json)!
            : await taxes.CalculateAsync(d.CompanyId, d.BranchId, d.DocumentDate, d.CurrencyCode, customerId, pricesIncludeTax,
                lines.Select((l, i) => new SalesTaxLine(i.ToString(CultureInfo.InvariantCulture), l.Quantity, l.UnitPrice, l.Discount, null, l.Category, l.Codes, null, !l.IsStock))
                    .ToList(), documentDiscount, false, ct);
        var items = await ItemsAsync(lines.Select(l => l.ItemId), ct);
        var state = await db.EInvoiceStates.AsNoTracking().FirstOrDefaultAsync(s => s.DocumentId == d.Id, ct);
        return await print.BuildAsync(new TaxInvoicePrintRequest
        {
            CompanyId = d.CompanyId, BranchId = d.BranchId, Number = d.DisplayNumber, Date = d.DocumentDate, IssuedAt = issuedAt, Kind = kind, PartnerId = customerId, Buyer = buyer,
            Lines = lines.Select(l => new TaxInvoicePrintLine(Item(items, l.ItemId, l.Description), l.ItemId is { } id && items.TryGetValue(id, out var it) ? it.Code : null,
                Unit(items, l.ItemId, l.UnitId))).ToList(),
            Taxes = result, OriginalNumber = originalNumber, Notes = d.Notes, Status = d.Status.ToString(), EInvoiceStatus = state?.Status ?? EInvoiceStatus.NotRequired,
            AuthorityId = state?.AuthorityId,
        }, ct);
    }
}

internal sealed class QuotationPrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => SalesDocumentTypes.Quotation;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Quotations.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        return await support.PricedAsync("عرض سعر", "Quotation", d, d.Lines, [new("validUntil", "صالح حتى", "Valid until", d.ValidUntil.ToString("yyyy-MM-dd"))], ct);
    }
}

internal sealed class OrderPrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => SalesDocumentTypes.Order;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Orders.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        return await support.PricedAsync("أمر بيع", "Sales order", d, d.Lines, [new("expected", "موعد التسليم", "Delivery", d.ExpectedDate?.ToString("yyyy-MM-dd"))], ct);
    }
}

internal sealed class DeliveryPrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => SalesDocumentTypes.Delivery;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Deliveries.AsNoTracking().Include(x => x.Lines).Include(x => x.Lots), x => x.CustomerId, ct))
                    .FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => (Guid?)l.ItemId), ct);
        return new PrintModel("إذن تسليم", "Delivery note", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("customer", "العميل", "Customer", await support.CustomerAsync(d.CustomerId, ct)), new("order", "أمر البيع", "Order", d.Reference),
                new("address", "عنوان التسليم", "Ship to", d.ShippingAddress), new("carrier", "الناقل", "Carrier", d.Carrier),
            ],
            SalesPrintSupport.Columns(new PrintColumn("tracking", "التشغيلة / المسلسل", "Batch / serial")),
            d.Lines.OrderBy(l => l.LineNo).Select(l => SalesPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", SalesPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", SalesPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", SalesPrintSupport.Quantity(l.Quantity)),
                ("tracking", string.Join(", ", d.Lots.Where(x => x.LineId == l.Id).Select(x => x.BatchNumber is null
                    ? string.Join(" ", DocumentLines.Split(x.SerialNumbers))
                    : $"{x.BatchNumber}{(x.ExpiryDate is { } e ? $" ({e:yyyy-MM-dd})" : "")}"))))).ToList(),
            [new("quantity", "إجمالي الكمية", "Total quantity", SalesPrintSupport.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

internal class InvoicePrintBase(SalesDbContext db, SalesAccess access, SalesPrintSupport support, SalesTaxes taxes, ITaxInvoicePrint print, SalesLookups lookups, string typeKey)
    : IPrintModelProvider
{
    public string DocumentTypeKey => typeKey;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Invoices.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        var country = (await lookups.CompanyAsync(d.CompanyId, ct))?.Country ?? "EG";
        return await support.TaxInvoiceAsync(print, taxes, d, d.TaxKind, d.CustomerId, InvoicePosting.Buyer(d, country), d.TaxSnapshot, d.IssuedAt,
            d.Lines.OrderBy(l => l.LineNo).Select(l => (l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, (decimal?)(l.IsFree ? 100 : l.DiscountPercent), l.TaxCategoryId,
                DocumentLines.Codes(l.TaxCodeIds), l.IsStock)).ToList(), d.PricesIncludeTax, d.DocumentDiscountPercent, null, ct);
    }
}

internal sealed class InvoicePrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support, SalesTaxes taxes, ITaxInvoicePrint print, SalesLookups lookups)
    : InvoicePrintBase(db, access, support, taxes, print, lookups, SalesDocumentTypes.Invoice);

internal sealed class PosSalePrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support, SalesTaxes taxes, ITaxInvoicePrint print, SalesLookups lookups)
    : InvoicePrintBase(db, access, support, taxes, print, lookups, SalesDocumentTypes.PosSale);

internal sealed class ReturnPrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => SalesDocumentTypes.Return;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Returns.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => (Guid?)l.ItemId), ct);
        return new PrintModel("مرتجع مبيعات", "Sales return", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("customer", "العميل", "Customer", await support.CustomerAsync(d.CustomerId, ct)), new("invoice", "الفاتورة", "Invoice", d.Reference),
                new("reason", "السبب", "Reason", d.Reason), new("inspection", "للفحص", "To inspection", d.ToInspection ? "نعم | yes" : "لا | no"),
            ],
            SalesPrintSupport.Columns(new PrintColumn("tracking", "التشغيلة / المسلسل", "Batch / serial"), new PrintColumn("rejected", "مرفوض", "Rejected", true)),
            d.Lines.OrderBy(l => l.LineNo).Select(l => SalesPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", SalesPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", SalesPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", SalesPrintSupport.Quantity(l.Quantity)), ("tracking", l.BatchNumber ?? string.Join(" ", l.Serials)),
                ("rejected", SalesPrintSupport.Quantity(l.RejectedBaseQuantity)))).ToList(),
            [new("quantity", "إجمالي الكمية", "Total quantity", SalesPrintSupport.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

internal sealed class CreditNotePrint(SalesDbContext db, SalesAccess access, SalesPrintSupport support, SalesTaxes taxes, ITaxInvoicePrint print) : IPrintModelProvider
{
    public string DocumentTypeKey => SalesDocumentTypes.CreditNote;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.CreditNotes.AsNoTracking().Include(x => x.Lines), x => x.CustomerId, ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        var original = d.InvoiceId is { } invoiceId ? await db.Invoices.AsNoTracking().Where(i => i.Id == invoiceId).Select(i => i.Number).FirstOrDefaultAsync(ct) : null;
        return await support.TaxInvoiceAsync(print, taxes, d, TaxDocumentKind.CreditNote, d.CustomerId, null, d.TaxSnapshot, d.IssuedAt,
            d.Lines.OrderBy(l => l.LineNo).Select(l => (l.ItemId, l.Description, l.UnitId, l.Quantity, l.UnitPrice, l.DiscountPercent, l.TaxCategoryId,
                DocumentLines.Codes(l.TaxCodeIds), l.Kind == CreditNoteLineKind.Return)).ToList(), false, null, original, ct);
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: drafts and master data
// ------------------------------------------------------------------------------------------------

internal abstract class DraftRecyclable<T>(SalesDbContext db) : SoftDeleteRecyclable<SalesDbContext, T>(db) where T : Document
{
    public override string ModuleKey => SalesModule.Key;

    protected override IQueryable<T> Deleted(IQueryable<T> query) => query.Where(d => d.Status == DocumentStatus.Draft);

    protected override string TitleOf(T entity) => $"{entity.DisplayNumber} · {entity.Reference}";
}

internal sealed class QuotationRecyclable(SalesDbContext db) : DraftRecyclable<SalesQuotation>(db)
{
    public override string EntityType => SalesDocumentTypes.Quotation;
    public override string NameAr => "عرض سعر";
    public override string NameEn => "Quotation";
    public override string Permission => Permissions.Key(SalesModule.Quotations, PermissionAction.Edit);
}

internal sealed class OrderRecyclable(SalesDbContext db) : DraftRecyclable<SalesOrder>(db)
{
    public override string EntityType => SalesDocumentTypes.Order;
    public override string NameAr => "أمر بيع";
    public override string NameEn => "Sales order";
    public override string Permission => Permissions.Key(SalesModule.Orders, PermissionAction.Edit);
}

internal sealed class DeliveryRecyclable(SalesDbContext db) : DraftRecyclable<Delivery>(db)
{
    public override string EntityType => SalesDocumentTypes.Delivery;
    public override string NameAr => "إذن تسليم";
    public override string NameEn => "Delivery note";
    public override string Permission => Permissions.Key(SalesModule.Deliveries, PermissionAction.Edit);
}

internal sealed class InvoiceRecyclable(SalesDbContext db) : DraftRecyclable<SalesInvoice>(db)
{
    public override string EntityType => SalesDocumentTypes.Invoice;
    public override string NameAr => "فاتورة بيع";
    public override string NameEn => "Sales invoice";
    public override string Permission => Permissions.Key(SalesModule.Invoices, PermissionAction.Edit);
}

internal sealed class ReturnRecyclable(SalesDbContext db) : DraftRecyclable<SalesReturn>(db)
{
    public override string EntityType => SalesDocumentTypes.Return;
    public override string NameAr => "مرتجع مبيعات";
    public override string NameEn => "Sales return";
    public override string Permission => Permissions.Key(SalesModule.Returns, PermissionAction.Edit);
}

internal sealed class CreditNoteRecyclable(SalesDbContext db) : DraftRecyclable<CreditNote>(db)
{
    public override string EntityType => SalesDocumentTypes.CreditNote;
    public override string NameAr => "إشعار دائن";
    public override string NameEn => "Credit note";
    public override string Permission => Permissions.Key(SalesModule.CreditNotes, PermissionAction.Edit);
}

internal sealed class PriceListRecyclable(SalesDbContext db) : SoftDeleteRecyclable<SalesDbContext, PriceList>(db)
{
    public override string EntityType => PriceList.EntityType;
    public override string ModuleKey => SalesModule.Key;
    public override string NameAr => "قائمة أسعار";
    public override string NameEn => "Price list";
    public override string Permission => Permissions.Key(SalesModule.PriceLists, PermissionAction.Edit);

    protected override string TitleOf(PriceList entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class DiscountRuleRecyclable(SalesDbContext db) : SoftDeleteRecyclable<SalesDbContext, DiscountRule>(db)
{
    public override string EntityType => DiscountRule.EntityType;
    public override string ModuleKey => SalesModule.Key;
    public override string NameAr => "قاعدة خصم";
    public override string NameEn => "Discount rule";
    public override string Permission => Permissions.Key(SalesModule.Discounts, PermissionAction.Edit);

    protected override string TitleOf(DiscountRule entity) => $"{entity.Code} · {entity.NameAr}";
}

internal sealed class RepRecyclable(SalesDbContext db) : SoftDeleteRecyclable<SalesDbContext, SalesRep>(db)
{
    public override string EntityType => SalesRep.EntityType;
    public override string ModuleKey => SalesModule.Key;
    public override string NameAr => "مندوب";
    public override string NameEn => "Sales rep";
    public override string Permission => Permissions.Key(SalesModule.Reps, PermissionAction.Edit);

    protected override string TitleOf(SalesRep entity) => $"{entity.Code} · {entity.NameAr}";
}
