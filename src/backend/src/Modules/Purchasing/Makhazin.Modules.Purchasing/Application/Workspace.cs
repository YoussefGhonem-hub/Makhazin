using System.Globalization;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Security;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Contracts;
using Makhazin.Modules.Partners.Contracts;
using Makhazin.Modules.Purchasing.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Makhazin.Modules.Purchasing.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Makhazin.SharedKernel;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.Modules.Purchasing.Application;

internal static class PurchasingListOptions
{
    public static readonly IReadOnlyList<ListOption> Statuses =
    [
        new("Draft", "مسودة", "Draft"), new("PendingApproval", "بانتظار الاعتماد", "Pending approval"), new("Approved", "معتمد", "Approved"), new("Posted", "مرحّل", "Posted"),
        new("Cancelled", "ملغي", "Cancelled"),
    ];

    public static readonly IReadOnlyList<ListOption> MatchStatuses =
        [new("NotApplicable", "لا ينطبق", "Not applicable"), new("Matched", "مطابقة", "Matched"), new("Exceptions", "فروق", "Exceptions")];

    public static readonly IReadOnlyList<ListOption> Origins = [new("Manual", "يدوي", "Manual"), new("Replenishment", "إعادة الطلب", "Replenishment"), new("Module", "موديول", "Module")];

    public static readonly IReadOnlyList<ListOption> Methods =
    [
        new("Value", "بالقيمة", "Value"), new("Quantity", "بالكمية", "Quantity"), new("Weight", "بالوزن", "Weight"), new("Volume", "بالحجم", "Volume"), new("Manual", "يدوي", "Manual"),
    ];

    public static ListField[] DocumentFields(string amountLabelAr = "الإجمالي", string amountLabelEn = "Total") =>
    [
        new("number", "الرقم", "Number", ListFieldType.Text, Searchable: true),
        new("draftReference", "المرجع المؤقت", "Draft reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("status", "الحالة", "Status", ListFieldType.Enum, Groupable: true, Options: Statuses),
        new("documentDate", "التاريخ", "Date", ListFieldType.Date, Groupable: true),
        new("companyId", "الشركة", "Company", ListFieldType.Id, Hidden: true),
        new("branchId", "الفرع", "Branch", ListFieldType.Id, Groupable: true, Hidden: true),
        new("reference", "المرجع", "Reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("isReversal", "إلغاء", "Reversal", ListFieldType.Boolean, Hidden: true),
    ];
}

// ------------------------------------------------------------------------------------------------
// Lists
// ------------------------------------------------------------------------------------------------

public abstract class PurchasingRow
{
    public Guid Id { get; set; }
    public string? Number { get; set; }
    public string DraftReference { get; set; } = "";
    public DocumentStatus Status { get; set; }
    public DateOnly DocumentDate { get; set; }
    public Guid CompanyId { get; set; }
    public Guid BranchId { get; set; }
    public string? Reference { get; set; }
    public bool IsReversal { get; set; }
}

public sealed class RequestRow : PurchasingRow
{
    public RequestOrigin Origin { get; set; }
    public DateOnly? NeededBy { get; set; }
    public Guid? WarehouseId { get; set; }
    public Guid? CostCenterId { get; set; }
    public int LineCount { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal EstimatedAmount { get; set; }
    public string? Description { get; set; }
}

internal sealed class RequestsList : ListSource<RequestRow>
{
    public override string Key => "pu.requests";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Requests, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Requests, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Request;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("origin", "المصدر", "Origin", ListFieldType.Enum, Groupable: true, Options: PurchasingListOptions.Origins),
        new("neededBy", "مطلوب في", "Needed by", ListFieldType.Date),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true, Hidden: true),
        new("costCenterId", "مركز التكلفة", "Cost center", ListFieldType.Id, Groupable: true, Hidden: true),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("estimatedAmount", "القيمة التقديرية", "Estimated amount", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<RequestRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Requests.AsNoTracking(), ct)).Select(d => new RequestRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, Origin = d.Origin, NeededBy = d.NeededBy, WarehouseId = d.WarehouseId, CostCenterId = d.CostCenterId,
            LineCount = d.Lines.Count, TotalQuantity = d.TotalQuantity, EstimatedAmount = d.EstimatedAmount, Description = d.Description,
        });
    }
}

public sealed class RfqRow : PurchasingRow
{
    public DateOnly? ResponseDueDate { get; set; }
    public int Vendors { get; set; }
    public int Responded { get; set; }
    public int LineCount { get; set; }
    public string? Description { get; set; }
}

internal sealed class RfqsList : ListSource<RfqRow>
{
    public override string Key => "pu.rfqs";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Rfqs, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Rfqs, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Rfq;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("responseDueDate", "آخر موعد للرد", "Reply by", ListFieldType.Date),
        new("vendors", "الموردون", "Vendors", ListFieldType.Number),
        new("responded", "ردوا", "Responded", ListFieldType.Number),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<RfqRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Rfqs.AsNoTracking(), ct)).Select(d => new RfqRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, ResponseDueDate = d.ResponseDueDate, Vendors = db.RfqVendors.Count(v => v.RfqId == d.Id),
            Responded = db.RfqVendors.Count(v => v.RfqId == d.Id && (v.Status == RfqVendorStatus.Responded || v.Status == RfqVendorStatus.Awarded)), LineCount = d.Lines.Count,
            Description = d.Description,
        });
    }
}

public sealed class OrderRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal TotalBase { get; set; }
    public DateOnly? ExpectedDate { get; set; }
    public int Revision { get; set; }
    public Guid RootOrderId { get; set; }
    public int LineCount { get; set; }
    public string? VendorReference { get; set; }
    public string? Description { get; set; }
}

internal sealed class OrdersList : ListSource<OrderRow>
{
    public override string Key => "pu.orders";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Orders, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Orders, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Order;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("totalBase", "الإجمالي بالعملة الأساسية", "Total (base)", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("expectedDate", "موعد التوريد", "Expected", ListFieldType.Date),
        new("revision", "التعديل", "Revision", ListFieldType.Number, Hidden: true),
        new("rootOrderId", "الأمر الأصلي", "Original order", ListFieldType.Id, Hidden: true),
        new("lineCount", "عدد الأسطر", "Lines", ListFieldType.Number, Hidden: true),
        new("vendorReference", "مرجع المورد", "Vendor reference", ListFieldType.Text, Searchable: true, Hidden: true),
        new("description", "البيان", "Description", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<OrderRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Orders.AsNoTracking(), ct)).Select(d => new OrderRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, CurrencyCode = d.CurrencyCode, Total = d.Total, TotalBase = d.TotalBase,
            ExpectedDate = d.ExpectedDate, Revision = d.Revision, RootOrderId = d.RootOrderId, LineCount = d.Lines.Count, VendorReference = d.VendorReference, Description = d.Description,
        });
    }
}

public sealed class ReceiptRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public Guid OrderId { get; set; }
    public Guid WarehouseId { get; set; }
    public string? VendorDeliveryNote { get; set; }
    public bool InWarehouse { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalValueBase { get; set; }
}

internal sealed class ReceiptsList : ListSource<ReceiptRow>
{
    public override string Key => "pu.receipts";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Receipts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Receipts, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Receipt;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("orderId", "أمر الشراء", "Order", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true),
        new("vendorDeliveryNote", "إذن تسليم المورد", "Vendor delivery note", ListFieldType.Text, Searchable: true),
        new("inWarehouse", "في المخزن", "In the warehouse", ListFieldType.Boolean, Groupable: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalValueBase", "القيمة", "Value", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
    ];

    public override async Task<IQueryable<ReceiptRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Receipts.AsNoTracking(), ct)).Select(d => new ReceiptRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, OrderId = d.OrderId, WarehouseId = d.WarehouseId,
            VendorDeliveryNote = d.VendorDeliveryNote, InWarehouse = d.FlowId != null && d.Status == DocumentStatus.Draft, TotalQuantity = d.TotalQuantity, TotalValueBase = d.TotalValueBase,
        });
    }
}

public sealed class BillRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public string VendorInvoiceNumber { get; set; } = "";
    public DateOnly VendorInvoiceDate { get; set; }
    public DateOnly? DueDate { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }
    public MatchStatus MatchStatus { get; set; }
    public bool OnHold { get; set; }
}

internal sealed class BillsList : ListSource<BillRow>
{
    public override string Key => "pu.bills";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Bills, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Bills, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Bill;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("vendorInvoiceNumber", "رقم فاتورة المورد", "Vendor invoice no.", ListFieldType.Text, Searchable: true),
        new("vendorInvoiceDate", "تاريخ فاتورة المورد", "Vendor invoice date", ListFieldType.Date),
        new("dueDate", "تاريخ الاستحقاق", "Due date", ListFieldType.Date),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("payable", "المستحق", "Payable", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("totalBase", "المستحق بالعملة الأساسية", "Payable (base)", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("matchStatus", "المطابقة", "Match", ListFieldType.Enum, Groupable: true, Options: PurchasingListOptions.MatchStatuses),
        new("onHold", "موقوفة عن الدفع", "On hold", ListFieldType.Boolean, Groupable: true),
    ];

    public override async Task<IQueryable<BillRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Bills.AsNoTracking(), ct)).Select(d => new BillRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, VendorInvoiceNumber = d.VendorInvoiceNumber, VendorInvoiceDate = d.VendorInvoiceDate,
            DueDate = d.DueDate, CurrencyCode = d.CurrencyCode, Total = d.Total, Payable = d.Payable, TotalBase = d.TotalBase, MatchStatus = d.MatchStatus,
            OnHold = db.Holds.Any(h => h.BillId == d.Id && h.Status == HoldStatus.Active),
        });
    }
}

public sealed class ReturnRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public Guid ReceiptId { get; set; }
    public Guid WarehouseId { get; set; }
    public Guid? DebitNoteId { get; set; }
    public decimal TotalQuantity { get; set; }
    public decimal TotalCostBase { get; set; }
    public string? Reason { get; set; }
}

internal sealed class ReturnsList : ListSource<ReturnRow>
{
    public override string Key => "pu.returns";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.Returns, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.Returns, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.Return;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("receiptId", "إذن الاستلام", "Receipt", ListFieldType.Id, Hidden: true),
        new("warehouseId", "المخزن", "Warehouse", ListFieldType.Id, Groupable: true),
        new("debitNoteId", "إشعار الخصم", "Debit note", ListFieldType.Id, Hidden: true),
        new("totalQuantity", "الكمية", "Quantity", ListFieldType.Number),
        new("totalCostBase", "التكلفة", "Cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("reason", "السبب", "Reason", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<ReturnRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.Returns.AsNoTracking(), ct)).Select(d => new ReturnRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, ReceiptId = d.ReceiptId, WarehouseId = d.WarehouseId, DebitNoteId = d.DebitNoteId,
            TotalQuantity = d.TotalQuantity, TotalCostBase = d.TotalCostBase, Reason = d.Reason,
        });
    }
}

public sealed class DebitNoteRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public Guid? BillId { get; set; }
    public Guid? ReturnId { get; set; }
    public string? VendorReference { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Payable { get; set; }
    public decimal TotalBase { get; set; }
    public string? Reason { get; set; }
}

internal sealed class DebitNotesList : ListSource<DebitNoteRow>
{
    public override string Key => "pu.debitNotes";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.DebitNotes, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.DebitNotes, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.DebitNote;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("billId", "الفاتورة", "Bill", ListFieldType.Id, Hidden: true),
        new("returnId", "المرتجع", "Return", ListFieldType.Id, Hidden: true),
        new("vendorReference", "إشعار المورد", "Vendor's note", ListFieldType.Text, Searchable: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("payable", "القيمة", "Amount", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("totalBase", "القيمة بالعملة الأساسية", "Amount (base)", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("reason", "السبب", "Reason", ListFieldType.Text, Searchable: true),
    ];

    public override async Task<IQueryable<DebitNoteRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.DebitNotes.AsNoTracking(), ct)).Select(d => new DebitNoteRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, BillId = d.BillId, ReturnId = d.ReturnId, VendorReference = d.VendorReference,
            CurrencyCode = d.CurrencyCode, Payable = d.Payable, TotalBase = d.TotalBase, Reason = d.Reason,
        });
    }
}

public sealed class LandedCostRow : PurchasingRow
{
    public Guid VendorId { get; set; }
    public string VendorInvoiceNumber { get; set; } = "";
    public AllocationMethod Method { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal Total { get; set; }
    public decimal AllocatedBase { get; set; }
    public int Targets { get; set; }
}

internal sealed class LandedCostsList : ListSource<LandedCostRow>
{
    public override string Key => "pu.landedCosts";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.LandedCosts, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.LandedCosts, PermissionAction.Export);
    public override string? CustomFieldEntityType => PurchasingDocumentTypes.LandedCost;
    public override string DefaultSort => "documentDate";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        .. PurchasingListOptions.DocumentFields(),
        new("vendorId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("vendorInvoiceNumber", "رقم فاتورة المورد", "Vendor invoice no.", ListFieldType.Text, Searchable: true),
        new("method", "طريقة التوزيع", "Allocation", ListFieldType.Enum, Groupable: true, Options: PurchasingListOptions.Methods),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("total", "الإجمالي", "Total", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("allocatedBase", "الموزع على التكلفة", "Allocated to cost", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewCost),
        new("targets", "أسطر الاستلام", "Receipt lines", ListFieldType.Number),
    ];

    public override async Task<IQueryable<LandedCostRow>> QueryAsync(IServiceProvider services, CancellationToken ct)
    {
        var db = services.GetRequiredService<PurchasingDbContext>();
        return (await services.GetRequiredService<PurchasingAccess>().FilterAsync(db.LandedCosts.AsNoTracking(), ct)).Select(d => new LandedCostRow
        {
            Id = d.Id, Number = d.Number, DraftReference = d.DraftReference, Status = d.Status, DocumentDate = d.DocumentDate, CompanyId = d.CompanyId, BranchId = d.BranchId,
            Reference = d.Reference, IsReversal = d.ReversalOfId != null, VendorId = d.VendorId, VendorInvoiceNumber = d.VendorInvoiceNumber, Method = d.Method,
            CurrencyCode = d.CurrencyCode, Total = d.Total, AllocatedBase = d.AllocatedBase, Targets = d.Targets.Count,
        });
    }
}

public sealed class VendorPriceRow
{
    public Guid Id { get; set; }
    public Guid PartnerId { get; set; }
    public Guid ItemId { get; set; }
    public Guid UnitId { get; set; }
    public string CurrencyCode { get; set; } = "";
    public decimal UnitPrice { get; set; }
    public decimal MinQuantity { get; set; }
    public DateOnly? ValidFrom { get; set; }
    public DateOnly? ValidTo { get; set; }
    public string? VendorItemCode { get; set; }
    public int? LeadTimeDays { get; set; }
    public bool IsActive { get; set; }
}

internal sealed class VendorPricesList : ListSource<VendorPriceRow>
{
    public override string Key => "pu.priceLists";
    public override string ModuleKey => PurchasingModule.Key;
    public override string ViewPermission => Permissions.Key(PurchasingModule.PriceLists, PermissionAction.View);
    public override string ExportPermission => Permissions.Key(PurchasingModule.PriceLists, PermissionAction.Export);
    public override string? CustomFieldEntityType => VendorPrice.EntityType;
    public override string DefaultSort => "validFrom";

    public override IReadOnlyList<ListField> Fields { get; } =
    [
        new("partnerId", "المورد", "Vendor", ListFieldType.Id, Groupable: true),
        new("itemId", "الصنف", "Item", ListFieldType.Id, Groupable: true),
        new("unitId", "الوحدة", "Unit", ListFieldType.Id, Hidden: true),
        new("currencyCode", "العملة", "Currency", ListFieldType.Text, Groupable: true),
        new("unitPrice", "السعر", "Price", ListFieldType.Money, SensitivePermission: Permissions.Sensitive.ViewPurchasePrice),
        new("minQuantity", "أقل كمية", "Minimum quantity", ListFieldType.Number),
        new("validFrom", "من", "Valid from", ListFieldType.Date),
        new("validTo", "إلى", "Valid to", ListFieldType.Date),
        new("vendorItemCode", "كود الصنف عند المورد", "Vendor item code", ListFieldType.Text, Searchable: true),
        new("leadTimeDays", "مدة التوريد", "Lead time (days)", ListFieldType.Number),
        new("isActive", "نشط", "Active", ListFieldType.Boolean, Groupable: true),
    ];

    public override Task<IQueryable<VendorPriceRow>> QueryAsync(IServiceProvider services, CancellationToken ct) =>
        Task.FromResult(services.GetRequiredService<PurchasingDbContext>().VendorPrices.AsNoTracking().Select(p => new VendorPriceRow
        {
            Id = p.Id, PartnerId = p.PartnerId, ItemId = p.ItemId, UnitId = p.UnitId, CurrencyCode = p.CurrencyCode, UnitPrice = p.UnitPrice, MinQuantity = p.MinQuantity,
            ValidFrom = p.ValidFrom, ValidTo = p.ValidTo, VendorItemCode = p.VendorItemCode, LeadTimeDays = p.LeadTimeDays, IsActive = p.IsActive,
        }));
}

// ------------------------------------------------------------------------------------------------
// Search: document numbers, and vendor invoice numbers of bills and landed costs
// ------------------------------------------------------------------------------------------------

/// <summary>One provider per group of screens, each behind the view permission of its main screen (the others are checked per type).</summary>
internal abstract class PurchasingSearch(PurchasingDbContext db, PurchasingAccess access, IPermissionChecker permissions, string key, string resource, string groupAr, string groupEn,
    IReadOnlyCollection<string> resources) : ISearchProvider
{
    public string Key => key;
    public string ModuleKey => PurchasingModule.Key;
    public string GroupAr => groupAr;
    public string GroupEn => groupEn;
    public string Permission => Permissions.Key(resource, PermissionAction.View);

    public async Task<IReadOnlyList<SearchHit>> SearchAsync(string term, string normalized, int take, CancellationToken ct)
    {
        var hits = new List<SearchHit>();
        async Task AddAsync<T>(string resource, IQueryable<T> query, string route, Func<IQueryable<T>, IQueryable<SearchHit>> project) where T : Document
        {
            if (resources.Contains(resource) && hits.Count < take && await permissions.HasAsync(Permissions.Key(resource, PermissionAction.View), ct))
            {
                hits.AddRange(await project(await access.FilterAsync(query.AsNoTracking(), ct)).Take(take - hits.Count).ToListAsync(ct));
            }
        }

        await AddAsync(PurchasingModule.Orders, db.Orders, "orders", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.VendorReference != null && d.VendorReference.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, "/purchasing/orders/" + d.Id)));
        await AddAsync(PurchasingModule.Bills, db.Bills, "bills", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || d.VendorInvoiceNumber.Contains(term)).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.VendorInvoiceNumber, "/purchasing/bills/" + d.Id)));
        await AddAsync(PurchasingModule.Receipts, db.Receipts, "receipts", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.VendorDeliveryNote != null && d.VendorDeliveryNote.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.VendorDeliveryNote, "/purchasing/receipts/" + d.Id)));
        await AddAsync(PurchasingModule.Requests, db.Requests, "requests", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, "/purchasing/requests/" + d.Id)));
        await AddAsync(PurchasingModule.Rfqs, db.Rfqs, "rfqs", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Description, "/purchasing/rfqs/" + d.Id)));
        await AddAsync(PurchasingModule.Returns, db.Returns, "returns", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term))
            .OrderByDescending(d => d.DocumentDate).Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.Reason, "/purchasing/returns/" + d.Id)));
        await AddAsync(PurchasingModule.DebitNotes, db.DebitNotes, "debit-notes", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || (d.VendorReference != null && d.VendorReference.Contains(term))).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.VendorReference, "/purchasing/debit-notes/" + d.Id)));
        await AddAsync(PurchasingModule.LandedCosts, db.LandedCosts, "landed-costs", q => q.Where(d => (d.Number != null && d.Number.Contains(term)) || d.DraftReference.Contains(term)
                || d.VendorInvoiceNumber.Contains(term)).OrderByDescending(d => d.DocumentDate)
            .Select(d => new SearchHit(d.Id, d.Number ?? d.DraftReference, d.VendorInvoiceNumber, "/purchasing/landed-costs/" + d.Id)));
        return hits;
    }
}

internal sealed class PurchasingOrderSearch(PurchasingDbContext db, PurchasingAccess access, IPermissionChecker permissions) : PurchasingSearch(db, access, permissions, "pu.orders",
    PurchasingModule.Orders, "طلبات وأوامر الشراء", "Purchase requests and orders", [PurchasingModule.Orders, PurchasingModule.Requests, PurchasingModule.Rfqs]);

internal sealed class PurchasingBillSearch(PurchasingDbContext db, PurchasingAccess access, IPermissionChecker permissions) : PurchasingSearch(db, access, permissions, "pu.bills",
    PurchasingModule.Bills, "فواتير الموردين", "Vendor bills", [PurchasingModule.Bills, PurchasingModule.DebitNotes, PurchasingModule.LandedCosts]);

internal sealed class PurchasingReceiptSearch(PurchasingDbContext db, PurchasingAccess access, IPermissionChecker permissions) : PurchasingSearch(db, access, permissions,
    "pu.receipts", PurchasingModule.Receipts, "الاستلام والمرتجعات", "Receipts and returns", [PurchasingModule.Receipts, PurchasingModule.Returns]);

// ------------------------------------------------------------------------------------------------
// Import: vendor price lists
// ------------------------------------------------------------------------------------------------

/// <summary>Vendor prices from Excel or CSV (an existing price of the same vendor, item, unit, currency, minimum and start date is replaced). Prices need "view purchase price".</summary>
internal sealed class VendorPricesImport : IImportDefinition
{
    public string Key => "pu.priceLists";
    public string ModuleKey => PurchasingModule.Key;
    public string NameAr => "قوائم أسعار الموردين";
    public string NameEn => "Vendor price lists";
    public string Permission => Permissions.Key(PurchasingModule.PriceLists, PermissionAction.Edit);

    public IReadOnlyList<ImportColumn> Columns { get; } =
    [
        new("vendorCode", "كود المورد", "Vendor code", ImportColumnType.Text, true, "V-0001", MaxLength: 30),
        new("itemCode", "كود الصنف", "Item code", ImportColumnType.Text, true, "ITM-1001", MaxLength: 50),
        new("unitCode", "الوحدة", "Unit", ImportColumnType.Text, false, "CTN", MaxLength: 20),
        new("currency", "العملة", "Currency", ImportColumnType.Text, true, "EGP", MaxLength: 3),
        new("unitPrice", "السعر", "Price", ImportColumnType.Number, true, "125.5"),
        new("minQuantity", "أقل كمية", "Minimum quantity", ImportColumnType.Number, false, "0"),
        new("validFrom", "من تاريخ", "Valid from", ImportColumnType.Date, false, "2026-01-01"),
        new("validTo", "إلى تاريخ", "Valid to", ImportColumnType.Date, false, ""),
        new("vendorItemCode", "كود الصنف عند المورد", "Vendor item code", ImportColumnType.Text, false, "", MaxLength: 60),
        new("leadTimeDays", "مدة التوريد (أيام)", "Lead time (days)", ImportColumnType.Number, false, "7"),
    ];

    private sealed record Parsed(VendorPrice? Existing, SaveVendorPriceRequest Request);

    public async Task<IReadOnlyList<ImportRowError>> ValidateAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct) =>
        (await ReadAsync(rows, services, ct)).Errors;

    public async Task<int> ImportAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var (parsed, _) = await ReadAsync(rows, services, ct);
        var service = services.GetRequiredService<VendorPriceService>();
        var db = services.GetRequiredService<PurchasingDbContext>();
        foreach (var p in parsed)
        {
            var existing = p.Existing is null ? null : await db.VendorPrices.FirstAsync(x => x.Id == p.Existing.Id, ct);
            await service.SaveAsync(existing, p.Request, ct);
            await db.SaveChangesAsync(ct);
        }

        return parsed.Count;
    }

    private static async Task<(List<Parsed> Parsed, List<ImportRowError> Errors)> ReadAsync(IReadOnlyList<ImportRow> rows, IServiceProvider services, CancellationToken ct)
    {
        var errors = new List<ImportRowError>();
        var parsed = new List<Parsed>();
        if (!await services.GetRequiredService<PurchasingAccess>().SeesPricesAsync(ct))
        {
            return (parsed, rows.Select(r => new ImportRowError(r.RowNumber, "unitPrice", ErrorCodes.PermissionDenied)).ToList());
        }

        var partners = await services.GetRequiredService<IPartnerDirectory>().FindByCodesAsync(rows.Select(r => r.Text("vendorCode") ?? ""), ct);
        var catalog = services.GetRequiredService<IItemCatalog>();
        var items = new Dictionary<string, ItemInfo?>(StringComparer.OrdinalIgnoreCase);
        foreach (var code in rows.Select(r => r.Text("itemCode")).Where(c => c is not null).Distinct(StringComparer.OrdinalIgnoreCase))
        {
            items[code!] = await catalog.FindByCodeAsync(code!, ct);
        }

        var db = services.GetRequiredService<PurchasingDbContext>();
        foreach (var row in rows)
        {
            var before = errors.Count;
            void Error(string column, string code) => errors.Add(new ImportRowError(row.RowNumber, column, code));
            if (!partners.TryGetValue(row.Text("vendorCode")!, out var vendor) || !vendor.IsVendor)
            {
                Error("vendorCode", PurchasingErrorCodes.VendorNotFound);
                continue;
            }

            if (items.GetValueOrDefault(row.Text("itemCode")!) is not { } item || !item.CanPurchase)
            {
                Error("itemCode", PurchasingErrorCodes.ItemNotFound);
                continue;
            }

            var unit = row.Text("unitCode") is { } unitCode ? item.Units.FirstOrDefault(u => string.Equals(u.Code, unitCode, StringComparison.OrdinalIgnoreCase)) : item.BaseUnit;
            if (unit is null)
            {
                Error("unitCode", PurchasingErrorCodes.UnitNotAllowed);
            }

            var price = row.Number("unitPrice") ?? -1;
            if (price < 0 || row.Number("minQuantity") is < 0)
            {
                Error("unitPrice", PurchasingErrorCodes.InvalidPrice);
            }

            if (errors.Count > before)
            {
                continue;
            }

            var currency = row.Text("currency")!.ToUpperInvariant();
            var from = row.Date("validFrom");
            var min = row.Number("minQuantity") ?? 0;
            var existing = await db.VendorPrices.AsNoTracking().FirstOrDefaultAsync(p => p.PartnerId == vendor.Id && p.ItemId == item.Id && p.UnitId == unit!.UnitId
                                                                                        && p.CurrencyCode == currency && p.MinQuantity == min && p.ValidFrom == from, ct);
            parsed.Add(new Parsed(existing, new SaveVendorPriceRequest(vendor.Id, item.Id, price, currency, unit!.UnitId, min, from, row.Date("validTo"),
                row.Text("vendorItemCode"), row.Number("leadTimeDays") is { } days ? (int)days : null)));
        }

        return (parsed, errors);
    }
}

// ------------------------------------------------------------------------------------------------
// Printing: bilingual models of the eight documents (prices only for users who may see them)
// ------------------------------------------------------------------------------------------------

internal sealed class PurchasingPrintSupport(IPartnerDirectory partners, IItemCatalog catalog, PurchasingAccess access)
{
    public static string Quantity(decimal q) => q.ToString("#,##0.######", CultureInfo.InvariantCulture);

    public static string Money(decimal a) => a.ToString("#,##0.00", CultureInfo.InvariantCulture);

    public Task<bool> PricesAsync(CancellationToken ct) => access.SeesPricesAsync(ct);

    public async Task<string?> VendorAsync(Guid vendorId, CancellationToken ct) =>
        await partners.FindAsync(vendorId, ct) is { } p ? $"{p.Code} · {p.NameAr} | {p.NameEn}" + (p.TaxNumber is null ? "" : $" ({p.TaxNumber})") : null;

    public async Task<IReadOnlyDictionary<Guid, ItemInfo>> ItemsAsync(IEnumerable<Guid?> ids, CancellationToken ct) =>
        await catalog.FindManyAsync(ids.Where(i => i is not null).Select(i => i!.Value).Distinct(), ct);

    public static string Item(IReadOnlyDictionary<Guid, ItemInfo> items, Guid? itemId, string? description) =>
        itemId is { } id && items.TryGetValue(id, out var i) ? $"{i.Code} · {i.NameAr}" + (description is null ? "" : $" ({description})") : description ?? "";

    public static string Unit(IReadOnlyDictionary<Guid, ItemInfo> items, Guid? itemId, Guid? unitId) =>
        itemId is { } id && items.TryGetValue(id, out var i) ? i.Unit(unitId)?.Code ?? "" : "";

    public static IReadOnlyDictionary<string, string> Line(params (string Key, string? Value)[] cells) => cells.ToDictionary(c => c.Key, c => c.Value ?? "");

    public static PrintColumn[] Columns(bool prices, params PrintColumn[] priced) =>
        [new("line", "#", "#", Numeric: true), new("item", "الصنف / البيان", "Item / description"), new("unit", "الوحدة", "Unit"), new("quantity", "الكمية", "Quantity", Numeric: true),
            .. prices ? priced : []];
}

internal sealed class RequestPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Request;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Requests.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct);
        return new PrintModel("طلب شراء", "Purchase request", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [new("neededBy", "مطلوب في", "Needed by", d.NeededBy?.ToString("yyyy-MM-dd")), new("description", "البيان", "Description", d.Description)],
            PurchasingPrintSupport.Columns(false),
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", PurchasingPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)))).ToList(),
            [new("quantity", "إجمالي الكمية", "Total quantity", PurchasingPrintSupport.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

internal sealed class RfqPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Rfq;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Rfqs.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        return RfqService.Invitation(d, null, await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct));
    }
}

internal sealed class OrderPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Order;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Orders.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct);
        var prices = await support.PricesAsync(ct);
        return new PrintModel("أمر شراء", "Purchase order", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("expected", "موعد التوريد", "Delivery", d.ExpectedDate?.ToString("yyyy-MM-dd")),
                new("vendorReference", "مرجع المورد", "Vendor reference", d.VendorReference), new("description", "البيان", "Description", d.Description),
            ],
            PurchasingPrintSupport.Columns(prices, new PrintColumn("price", "السعر", "Price", true), new PrintColumn("discount", "خصم %", "Disc. %", true),
                new PrintColumn("tax", "الضريبة", "Tax", true), new PrintColumn("net", "الصافي", "Net", true)),
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", PurchasingPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)), ("price", l.UnitPrice.ToString("#,##0.00####", CultureInfo.InvariantCulture)),
                ("discount", l.DiscountPercent?.ToString("0.##", CultureInfo.InvariantCulture)), ("tax", PurchasingPrintSupport.Money(l.TaxAmount)),
                ("net", PurchasingPrintSupport.Money(l.NetAmount)))).ToList(),
            prices
                ? [new("net", "الصافي", "Net", PurchasingPrintSupport.Money(d.NetTotal)), new("tax", "الضريبة", "Tax", PurchasingPrintSupport.Money(d.TaxTotal)),
                    new("withholding", "الخصم تحت حساب الضريبة", "Withholding", PurchasingPrintSupport.Money(d.WithholdingTotal)),
                    new("total", "الإجمالي", "Total", $"{PurchasingPrintSupport.Money(d.Total)} {d.CurrencyCode}")]
                : [], prices ? d.Total : null, d.Notes, d.Status.ToString());
    }
}

internal sealed class ReceiptPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Receipt;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Receipts.AsNoTracking().Include(x => x.Lines).Include(x => x.Lots), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct);
        var prices = await support.PricesAsync(ct);
        return new PrintModel("إذن استلام", "Goods receipt", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("order", "أمر الشراء", "Order", d.Reference),
                new("deliveryNote", "إذن تسليم المورد", "Vendor delivery note", d.VendorDeliveryNote),
            ],
            [
                .. PurchasingPrintSupport.Columns(prices, new PrintColumn("price", "السعر", "Price", true), new PrintColumn("value", "القيمة", "Value", true)),
                new("tracking", "التشغيلة / المسلسل", "Batch / serial"),
            ],
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", PurchasingPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)), ("price", l.UnitPrice.ToString("#,##0.00####", CultureInfo.InvariantCulture)),
                ("value", PurchasingPrintSupport.Money(l.ValueBase)),
                ("tracking", string.Join(", ", d.Lots.Where(x => x.LineId == l.Id).Select(x => x.BatchNumber is null ? string.Join(" ", x.Serials) : $"{x.BatchNumber} ({x.ExpiryDate:yyyy-MM-dd})")))))
                .ToList(),
            [new("quantity", "إجمالي الكمية", "Total quantity", PurchasingPrintSupport.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

internal sealed class BillPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Bill;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Bills.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct);
        var prices = await support.PricesAsync(ct);
        return new PrintModel("فاتورة مورد", "Vendor bill", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [
                new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("invoice", "فاتورة المورد", "Vendor invoice", d.VendorInvoiceNumber),
                new("invoiceDate", "تاريخها", "Invoice date", d.VendorInvoiceDate.ToString("yyyy-MM-dd")), new("due", "الاستحقاق", "Due", d.DueDate?.ToString("yyyy-MM-dd")),
                new("match", "المطابقة", "Match", d.MatchStatus.ToString()),
            ],
            PurchasingPrintSupport.Columns(prices, new PrintColumn("price", "السعر", "Price", true), new PrintColumn("tax", "الضريبة", "Tax", true), new PrintColumn("net", "الصافي", "Net", true)),
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", PurchasingPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)), ("price", l.UnitPrice.ToString("#,##0.00####", CultureInfo.InvariantCulture)),
                ("tax", PurchasingPrintSupport.Money(l.TaxAmount)), ("net", PurchasingPrintSupport.Money(l.NetAmount)))).ToList(),
            prices
                ? [new("net", "الصافي", "Net", PurchasingPrintSupport.Money(d.NetTotal)), new("tax", "الضريبة", "Tax", PurchasingPrintSupport.Money(d.TaxTotal)),
                    new("withholding", "الخصم تحت حساب الضريبة", "Withholding", PurchasingPrintSupport.Money(d.WithholdingTotal)),
                    new("payable", "المستحق", "Payable", $"{PurchasingPrintSupport.Money(d.Payable)} {d.CurrencyCode}")]
                : [], prices ? d.Payable : null, d.Notes, d.Status.ToString());
    }
}

internal sealed class ReturnPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.Return;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.Returns.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => (Guid?)l.ItemId), ct);
        return new PrintModel("مرتجع مشتريات", "Purchase return", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("receipt", "إذن الاستلام", "Receipt", d.Reference), new("reason", "السبب", "Reason", d.Reason)],
            [.. PurchasingPrintSupport.Columns(false), new("tracking", "التشغيلة / المسلسل", "Batch / serial")],
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", PurchasingPrintSupport.Unit(items, l.ItemId, l.UnitId)),
                ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)), ("tracking", l.BatchNumber ?? string.Join(" ", l.Serials)))).ToList(),
            [new("quantity", "إجمالي الكمية", "Total quantity", PurchasingPrintSupport.Quantity(d.TotalQuantity))], null, d.Notes, d.Status.ToString());
    }
}

internal sealed class DebitNotePrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.DebitNote;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.DebitNotes.AsNoTracking().Include(x => x.Lines), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct) ?? throw ApiException.NotFound();
        var items = await support.ItemsAsync(d.Lines.Select(l => l.ItemId), ct);
        var prices = await support.PricesAsync(ct);
        return new PrintModel("إشعار خصم مورد", "Vendor debit note", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("vendorReference", "إشعار المورد", "Vendor's note", d.VendorReference),
                new("reason", "السبب", "Reason", d.Reason)],
            PurchasingPrintSupport.Columns(prices, new PrintColumn("price", "السعر", "Price", true), new PrintColumn("tax", "الضريبة", "Tax", true), new PrintColumn("net", "الصافي", "Net", true)),
            d.Lines.OrderBy(l => l.LineNo).Select(l => PurchasingPrintSupport.Line(("line", l.LineNo.ToString(CultureInfo.InvariantCulture)),
                ("item", PurchasingPrintSupport.Item(items, l.ItemId, l.Description)), ("unit", ""), ("quantity", PurchasingPrintSupport.Quantity(l.Quantity)),
                ("price", l.UnitPrice.ToString("#,##0.00####", CultureInfo.InvariantCulture)), ("tax", PurchasingPrintSupport.Money(l.TaxAmount)),
                ("net", PurchasingPrintSupport.Money(l.NetAmount)))).ToList(),
            prices ? [new("total", "القيمة", "Amount", $"{PurchasingPrintSupport.Money(d.Payable)} {d.CurrencyCode}")] : [], prices ? d.Payable : null, d.Notes, d.Status.ToString());
    }
}

internal sealed class LandedCostPrint(PurchasingDbContext db, PurchasingAccess access, PurchasingPrintSupport support) : IPrintModelProvider
{
    public string DocumentTypeKey => PurchasingDocumentTypes.LandedCost;

    public async Task<PrintModel> BuildAsync(Guid documentId, CancellationToken ct)
    {
        var d = await (await access.FilterAsync(db.LandedCosts.AsNoTracking().Include(x => x.Charges), ct)).FirstOrDefaultAsync(x => x.Id == documentId, ct)
                ?? throw ApiException.NotFound();
        var prices = await support.PricesAsync(ct);
        return new PrintModel("تكاليف شحن وجمارك", "Landed cost", d.DisplayNumber, d.DocumentDate, d.CompanyId, d.BranchId, d.CurrencyCode,
            [new("vendor", "المورد", "Vendor", await support.VendorAsync(d.VendorId, ct)), new("invoice", "فاتورة المورد", "Vendor invoice", d.VendorInvoiceNumber),
                new("method", "طريقة التوزيع", "Allocation", d.Method.ToString())],
            [new("line", "#", "#", Numeric: true), new("kind", "النوع", "Kind"), new("description", "البيان", "Description"), .. prices ? new[] { new PrintColumn("amount", "القيمة", "Amount", true) } : []],
            d.Charges.OrderBy(c => c.LineNo).Select(c => PurchasingPrintSupport.Line(("line", c.LineNo.ToString(CultureInfo.InvariantCulture)), ("kind", c.Kind.ToString()),
                ("description", c.Description), ("amount", PurchasingPrintSupport.Money(c.Amount)))).ToList(),
            prices ? [new("total", "الإجمالي", "Total", $"{PurchasingPrintSupport.Money(d.Total)} {d.CurrencyCode}")] : [], prices ? d.Total : null, d.Notes, d.Status.ToString());
    }
}

// ------------------------------------------------------------------------------------------------
// Recycle bin: drafts and vendor prices
// ------------------------------------------------------------------------------------------------

internal abstract class DraftRecyclable<T>(PurchasingDbContext db) : SoftDeleteRecyclable<PurchasingDbContext, T>(db) where T : Document
{
    public override string ModuleKey => PurchasingModule.Key;

    protected override IQueryable<T> Deleted(IQueryable<T> query) => query.Where(d => d.Status == DocumentStatus.Draft);

    protected override string TitleOf(T entity) => $"{entity.DisplayNumber} · {entity.Reference}";
}

internal sealed class RequestRecyclable(PurchasingDbContext db) : DraftRecyclable<PurchaseRequest>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Request;
    public override string NameAr => "طلب شراء";
    public override string NameEn => "Purchase request";
    public override string Permission => Permissions.Key(PurchasingModule.Requests, PermissionAction.Edit);
}

internal sealed class RfqRecyclable(PurchasingDbContext db) : DraftRecyclable<Rfq>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Rfq;
    public override string NameAr => "طلب عرض أسعار";
    public override string NameEn => "Request for quotation";
    public override string Permission => Permissions.Key(PurchasingModule.Rfqs, PermissionAction.Edit);
}

internal sealed class OrderRecyclable(PurchasingDbContext db) : DraftRecyclable<PurchaseOrder>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Order;
    public override string NameAr => "أمر شراء";
    public override string NameEn => "Purchase order";
    public override string Permission => Permissions.Key(PurchasingModule.Orders, PermissionAction.Edit);
}

internal sealed class ReceiptRecyclable(PurchasingDbContext db) : DraftRecyclable<GoodsReceipt>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Receipt;
    public override string NameAr => "إذن استلام";
    public override string NameEn => "Goods receipt";
    public override string Permission => Permissions.Key(PurchasingModule.Receipts, PermissionAction.Edit);
}

internal sealed class BillRecyclable(PurchasingDbContext db) : DraftRecyclable<VendorBill>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Bill;
    public override string NameAr => "فاتورة مورد";
    public override string NameEn => "Vendor bill";
    public override string Permission => Permissions.Key(PurchasingModule.Bills, PermissionAction.Edit);

    protected override string TitleOf(VendorBill entity) => $"{entity.DisplayNumber} · {entity.VendorInvoiceNumber}";
}

internal sealed class ReturnRecyclable(PurchasingDbContext db) : DraftRecyclable<PurchaseReturn>(db)
{
    public override string EntityType => PurchasingDocumentTypes.Return;
    public override string NameAr => "مرتجع مشتريات";
    public override string NameEn => "Purchase return";
    public override string Permission => Permissions.Key(PurchasingModule.Returns, PermissionAction.Edit);
}

internal sealed class DebitNoteRecyclable(PurchasingDbContext db) : DraftRecyclable<DebitNote>(db)
{
    public override string EntityType => PurchasingDocumentTypes.DebitNote;
    public override string NameAr => "إشعار خصم مورد";
    public override string NameEn => "Vendor debit note";
    public override string Permission => Permissions.Key(PurchasingModule.DebitNotes, PermissionAction.Edit);
}

internal sealed class LandedCostRecyclable(PurchasingDbContext db) : DraftRecyclable<LandedCost>(db)
{
    public override string EntityType => PurchasingDocumentTypes.LandedCost;
    public override string NameAr => "تكاليف شحن";
    public override string NameEn => "Landed cost";
    public override string Permission => Permissions.Key(PurchasingModule.LandedCosts, PermissionAction.Edit);

    protected override string TitleOf(LandedCost entity) => $"{entity.DisplayNumber} · {entity.VendorInvoiceNumber}";
}

internal sealed class VendorPriceRecyclable(PurchasingDbContext db) : SoftDeleteRecyclable<PurchasingDbContext, VendorPrice>(db)
{
    public override string EntityType => VendorPrice.EntityType;
    public override string ModuleKey => PurchasingModule.Key;
    public override string NameAr => "سعر مورد";
    public override string NameEn => "Vendor price";
    public override string Permission => Permissions.Key(PurchasingModule.PriceLists, PermissionAction.Edit);

    protected override string TitleOf(VendorPrice entity) => $"{entity.VendorItemCode} · {entity.UnitPrice:0.######} {entity.CurrencyCode}";
}
