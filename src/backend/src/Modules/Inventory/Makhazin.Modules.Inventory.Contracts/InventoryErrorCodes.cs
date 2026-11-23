namespace Makhazin.Modules.Inventory.Contracts;

/// <summary>The error codes of the Inventory module. Each comes back as the ProblemDetails <c>code</c>.</summary>
public static class InventoryErrorCodes
{
    // Items and master data
    public const string ItemNotFound = "INV_ITEM_NOT_FOUND";
    public const string ItemInactive = "INV_ITEM_INACTIVE";
    public const string ItemNotStockable = "INV_ITEM_NOT_STOCKABLE";
    public const string ItemIsTemplate = "INV_ITEM_IS_TEMPLATE";
    public const string ItemInUse = "INV_ITEM_IN_USE";
    public const string ItemBlocked = "INV_ITEM_BLOCKED";
    public const string UnitNotFound = "INV_UNIT_NOT_FOUND";
    public const string UnitNotAllowed = "INV_UNIT_NOT_ALLOWED";
    public const string UnitInUse = "INV_UNIT_IN_USE";
    public const string InvalidQuantity = "INV_INVALID_QUANTITY";
    public const string CategoryNotFound = "INV_CATEGORY_NOT_FOUND";
    public const string CategoryCycle = "INV_CATEGORY_CYCLE";
    public const string CategoryInUse = "INV_CATEGORY_IN_USE";
    public const string GroupNotFound = "INV_GROUP_NOT_FOUND";
    public const string GroupInUse = "INV_GROUP_IN_USE";
    public const string BrandNotFound = "INV_BRAND_NOT_FOUND";
    public const string BrandInUse = "INV_BRAND_IN_USE";
    public const string BarcodeTaken = "INV_BARCODE_TAKEN";
    public const string ScaleCodeTaken = "INV_SCALE_CODE_TAKEN";
    public const string InvalidTaxItemCode = "INV_INVALID_TAX_ITEM_CODE";
    public const string InvalidScaleFormat = "INV_INVALID_SCALE_FORMAT";
    public const string VendorNotFound = "INV_VENDOR_NOT_FOUND";
    public const string CostingMethodLocked = "INV_COSTING_METHOD_LOCKED";

    // Warehouses and locations
    public const string WarehouseNotFound = "INV_WAREHOUSE_NOT_FOUND";
    public const string WarehouseInactive = "INV_WAREHOUSE_INACTIVE";
    public const string WarehouseInUse = "INV_WAREHOUSE_IN_USE";
    public const string LocationNotFound = "INV_LOCATION_NOT_FOUND";
    public const string LocationInUse = "INV_LOCATION_IN_USE";
    public const string LocationInactive = "INV_LOCATION_INACTIVE";
    public const string CompanyMismatch = "INV_COMPANY_MISMATCH";

    // Stock ledger
    public const string NegativeStock = "INV_NEGATIVE_STOCK";
    public const string BatchRequired = "INV_BATCH_REQUIRED";
    public const string BatchNotFound = "INV_BATCH_NOT_FOUND";
    public const string BatchExpired = "INV_BATCH_EXPIRED";
    public const string BatchDates = "INV_BATCH_DATES";
    public const string ExpiryRequired = "INV_EXPIRY_REQUIRED";
    public const string SerialRequired = "INV_SERIAL_REQUIRED";
    public const string SerialCount = "INV_SERIAL_COUNT";
    public const string SerialDuplicate = "INV_SERIAL_DUPLICATE";
    public const string SerialInStock = "INV_SERIAL_IN_STOCK";
    public const string SerialNotInStock = "INV_SERIAL_NOT_IN_STOCK";
    public const string TrackingNotAllowed = "INV_TRACKING_NOT_ALLOWED";
    public const string CostRequired = "INV_COST_REQUIRED";
    public const string InvalidCost = "INV_INVALID_COST";
    public const string InvalidApplication = "INV_INVALID_APPLICATION";
    public const string EntryNotFound = "INV_ENTRY_NOT_FOUND";
    public const string LedgerMismatch = "INV_LEDGER_MISMATCH";
    public const string AlreadyRecorded = "INV_ALREADY_RECORDED";
    public const string AlreadyReversed = "INV_ALREADY_REVERSED";
    public const string StalePosting = "INV_STALE_POSTING";
    public const string LedgerImmutable = "INV_LEDGER_IMMUTABLE";

    // Documents
    public const string LinesRequired = "INV_LINES_REQUIRED";
    public const string CostCenterRequired = "INV_COST_CENTER_REQUIRED";
    public const string InvalidExpenseAccount = "INV_INVALID_EXPENSE_ACCOUNT";
    public const string ScrapApprovalRequired = "INV_SCRAP_APPROVAL_REQUIRED";
    public const string SameLocation = "INV_SAME_LOCATION";

    // Reports
    public const string AllBranchesRequired = "INV_ALL_BRANCHES_REQUIRED";

    // P10: warehouse flows
    public const string FlowNotFound = "INV_FLOW_NOT_FOUND";
    public const string FlowExists = "INV_FLOW_EXISTS";
    public const string FlowClosed = "INV_FLOW_CLOSED";
    public const string FlowStepNotAllowed = "INV_FLOW_STEP_NOT_ALLOWED";
    public const string FlowLineNotFound = "INV_FLOW_LINE_NOT_FOUND";
    public const string FlowNothingToMove = "INV_FLOW_NOTHING_TO_MOVE";
    public const string FlowOverQuantity = "INV_FLOW_OVER_QUANTITY";
    public const string FlowNotWaiting = "INV_FLOW_NOT_WAITING";

    // P10: issue rules, reservations and expected receipts
    public const string IssueRule = "INV_ISSUE_RULE";
    public const string InsufficientAvailable = "INV_INSUFFICIENT_AVAILABLE";

    // P10: transfers and transfer requests
    public const string SameWarehouse = "INV_TRANSFER_SAME_WAREHOUSE";
    public const string NotInTransit = "INV_TRANSFER_NOT_IN_TRANSIT";
    public const string OverReceipt = "INV_TRANSFER_OVER_RECEIPT";
    public const string TransferReceived = "INV_TRANSFER_RECEIVED";

    // P10: counts
    public const string CountStage = "INV_COUNT_STAGE";
    public const string CountScope = "INV_COUNT_SCOPE";
    public const string CountLineNotFound = "INV_COUNT_LINE_NOT_FOUND";
    public const string CountOpen = "INV_COUNT_OPEN";

    // P10: replenishment
    public const string InvalidReorderRule = "INV_INVALID_REORDER_RULE";

    // P10: scanning, barcodes, QR codes and labels
    public const string ScanNotFound = "INV_SCAN_NOT_FOUND";
    public const string ScanNotInTask = "INV_SCAN_NOT_IN_TASK";
    public const string ScanAmbiguous = "INV_SCAN_AMBIGUOUS";
    public const string BarcodePrefix = "INV_BARCODE_PREFIX";
    public const string BarcodePrefixConflict = "INV_BARCODE_PREFIX_CONFLICT";
    public const string BarcodeExhausted = "INV_BARCODE_EXHAUSTED";
    public const string InvalidQrPayload = "INV_INVALID_QR_PAYLOAD";
    public const string InvalidLabelTemplate = "INV_INVALID_LABEL_TEMPLATE";
    public const string TooManyLabels = "INV_TOO_MANY_LABELS";
    public const string ScaleFormatConflict = "INV_SCALE_FORMAT_CONFLICT";
}
