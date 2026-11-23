using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Inventory.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Inventory.Infrastructure;

/// <summary>
/// The tenant database's <c>inv</c> schema (P9): units, categories, item groups, brands, items with their units, barcodes and vendors,
/// scale-barcode formats, warehouses and locations, settings (temporal master data); the manual inventory documents (P3); the stock
/// ledger (stock entries and value entries, append-only), batches and serials; and the derived tables (balances, item costs, cost
/// layers), rebuildable from the ledger.
/// </summary>
public sealed class InventoryDbContext : TenantDbContext
{
    public const string SchemaName = "inv";

    public InventoryDbContext(DbContextOptions<InventoryDbContext> options, TenantDatabase database) : base(options, database)
    {
        // A soft-deleted draft keeps its lines (they go only when the recycle bin purges it, by the database cascade).
        ChangeTracker.CascadeDeleteTiming = CascadeTiming.Never;
        ChangeTracker.DeleteOrphansTiming = CascadeTiming.Never;
    }

    protected override string Schema => SchemaName;

    public DbSet<UnitOfMeasure> Units => Set<UnitOfMeasure>();
    public DbSet<ItemCategory> Categories => Set<ItemCategory>();
    public DbSet<ItemGroup> Groups => Set<ItemGroup>();
    public DbSet<Brand> Brands => Set<Brand>();
    public DbSet<Item> Items => Set<Item>();
    public DbSet<ItemUnit> ItemUnits => Set<ItemUnit>();
    public DbSet<ItemBarcode> Barcodes => Set<ItemBarcode>();
    public DbSet<ItemVendor> ItemVendors => Set<ItemVendor>();
    public DbSet<ScaleBarcodeFormat> ScaleFormats => Set<ScaleBarcodeFormat>();
    public DbSet<Warehouse> Warehouses => Set<Warehouse>();
    public DbSet<StockLocation> Locations => Set<StockLocation>();
    public DbSet<InventorySettings> Settings => Set<InventorySettings>();
    public DbSet<InventoryDocument> Documents => Set<InventoryDocument>();
    public DbSet<InventoryDocumentLine> DocumentLines => Set<InventoryDocumentLine>();
    public DbSet<StockEntry> StockEntries => Set<StockEntry>();
    public DbSet<ValueEntry> ValueEntries => Set<ValueEntry>();
    public DbSet<Batch> Batches => Set<Batch>();
    public DbSet<SerialNumber> Serials => Set<SerialNumber>();
    public DbSet<StockBalance> Balances => Set<StockBalance>();
    public DbSet<ItemCost> ItemCosts => Set<ItemCost>();
    public DbSet<CostLayer> CostLayers => Set<CostLayer>();

    // P10: operations (ADR 0011).
    public DbSet<WarehouseFlow> Flows => Set<WarehouseFlow>();
    public DbSet<WarehouseFlowLine> FlowLines => Set<WarehouseFlowLine>();
    public DbSet<WarehouseFlowMove> FlowMoves => Set<WarehouseFlowMove>();
    public DbSet<WarehouseFlowExecution> FlowExecutions => Set<WarehouseFlowExecution>();
    public DbSet<StockTransfer> Transfers => Set<StockTransfer>();
    public DbSet<StockTransferLine> TransferLines => Set<StockTransferLine>();
    public DbSet<TransferReceipt> TransferReceipts => Set<TransferReceipt>();
    public DbSet<TransferReceiptLine> TransferReceiptLines => Set<TransferReceiptLine>();
    public DbSet<TransferRequest> TransferRequests => Set<TransferRequest>();
    public DbSet<TransferRequestLine> TransferRequestLines => Set<TransferRequestLine>();
    public DbSet<StockCount> Counts => Set<StockCount>();
    public DbSet<StockCountLine> CountLines => Set<StockCountLine>();
    public DbSet<StockCountEntry> CountEntries => Set<StockCountEntry>();
    public DbSet<StockCommitment> Commitments => Set<StockCommitment>();
    public DbSet<ReorderRule> ReorderRules => Set<ReorderRule>();
    public DbSet<ReplenishmentSuggestion> Suggestions => Set<ReplenishmentSuggestion>();
    public DbSet<BarcodeSettings> BarcodeSettings => Set<BarcodeSettings>();
    public DbSet<LabelTemplate> LabelTemplates => Set<LabelTemplate>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.HasSequence<long>("ItemCodes", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("WarehouseCodes", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("StockEntryNumbers", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("FlowNumbers", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("InStoreBarcodes", SchemaName).StartsAt(1).IncrementsBy(1);
        ConfigureOperations(b);

        b.Entity<UnitOfMeasure>(e =>
        {
            e.ToTable("Units", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(20);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.Property(x => x.PerKilogram).HasPrecision(19, 6);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<ItemCategory>(e =>
        {
            e.ToTable("Categories", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.ParentId);
        });

        b.Entity<ItemGroup>(e =>
        {
            e.ToTable("Groups", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<Brand>(e =>
        {
            e.ToTable("Brands", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<Item>(e =>
        {
            e.ToTable("Items", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(50);
            e.Property(x => x.NameAr).HasMaxLength(250);
            e.Property(x => x.NameEn).HasMaxLength(250);
            e.Property(x => x.SearchText).HasMaxLength(800);
            e.Property(x => x.TaxItemCode).HasMaxLength(120);
            e.Property(x => x.HsCode).HasMaxLength(20);
            e.Property(x => x.CountryOfOrigin).HasMaxLength(2);
            e.Property(x => x.Weight).HasPrecision(19, 6);
            e.Property(x => x.Volume).HasPrecision(19, 6);
            e.Property(x => x.ScaleCode).HasMaxLength(10);
            e.Property(x => x.Size).HasMaxLength(50);
            e.Property(x => x.Color).HasMaxLength(50);
            e.Property(x => x.PackSize).HasMaxLength(50);
            e.Property(x => x.ImageKey).HasMaxLength(300);
            e.Property(x => x.Description).HasMaxLength(2000);
            e.Property(x => x.Notes).HasMaxLength(2000);
            e.Ignore(x => x.IsStockable);
            e.Ignore(x => x.TaxCode);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.SearchText);
            e.HasIndex(x => x.CategoryId);
            e.HasIndex(x => x.GroupId);
            e.HasIndex(x => x.TaxCategoryId).HasFilter("[TaxCategoryId] IS NOT NULL");
            e.HasIndex(x => x.TemplateId).HasFilter("[TemplateId] IS NOT NULL");
            e.HasIndex(x => x.ScaleCode).IsUnique().HasFilter("[ScaleCode] IS NOT NULL AND [DeletedAt] IS NULL");
            e.HasIndex(x => x.UpdatedAt);
            e.HasMany(x => x.Units).WithOne().HasForeignKey(x => x.ItemId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Barcodes).WithOne().HasForeignKey(x => x.ItemId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ItemUnit>(e =>
        {
            e.ToTable("ItemUnits", t => t.IsTemporal());
            e.Property(x => x.Factor).HasPrecision(19, 6);
            e.HasIndex(x => new { x.ItemId, x.UnitId }).IsUnique();
            e.HasIndex(x => x.UnitId);
        });

        b.Entity<ItemBarcode>(e =>
        {
            e.ToTable("Barcodes", t => t.IsTemporal());
            e.Property(x => x.Barcode).HasMaxLength(60);
            e.HasIndex(x => x.Barcode).IsUnique();
        });

        b.Entity<ItemVendor>(e =>
        {
            e.ToTable("ItemVendors", t => t.IsTemporal());
            e.Property(x => x.VendorItemCode).HasMaxLength(60);
            e.Property(x => x.LastPurchasePrice).HasPrecision(19, 6);
            e.Property(x => x.LastPurchaseCurrency).HasMaxLength(3);
            e.Property(x => x.LastPurchaseSourceType).HasMaxLength(60);
            e.Property(x => x.LastPurchaseSourceNumber).HasMaxLength(60);
            e.HasIndex(x => new { x.ItemId, x.PartnerId }).IsUnique();
            e.HasIndex(x => x.PartnerId);
        });

        b.Entity<ScaleBarcodeFormat>(e =>
        {
            e.ToTable("ScaleFormats", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Prefix).HasMaxLength(3);
            e.Property(x => x.WeightUnitCode).HasMaxLength(20);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<Warehouse>(e =>
        {
            e.ToTable("Warehouses", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Address).HasMaxLength(500);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.BranchId);
            e.HasIndex(x => x.CompanyId);
        });

        b.Entity<StockLocation>(e =>
        {
            e.ToTable("Locations", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Aisle).HasMaxLength(20);
            e.Property(x => x.Rack).HasMaxLength(20);
            e.Property(x => x.Bin).HasMaxLength(20);
            e.HasIndex(x => new { x.WarehouseId, x.Code }).IsUnique();
            e.HasIndex(x => new { x.WarehouseId, x.Kind });
        });

        b.Entity<InventorySettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
        });

        b.Entity<InventoryDocument>(e =>
        {
            e.ToTable("Documents");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.Reason).HasMaxLength(500);
            e.Property(x => x.RecipientName).HasMaxLength(200);
            e.Property(x => x.TotalQuantity).HasPrecision(19, 6);
            e.HasIndex(x => x.WarehouseId);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<InventoryDocumentLine>(e =>
        {
            e.ToTable("DocumentLines");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.UnitCost).HasPrecision(19, 6);
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.SerialNumbers).HasMaxLength(8000);
            e.Property(x => x.Description).HasMaxLength(300);
            e.Ignore(x => x.Serials);
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<StockEntry>(e =>
        {
            e.ToTable("StockEntries", t => t.HasTrigger(StockEntry.AppendOnlyTrigger));
            e.Property(x => x.EntryNumber).ValueGeneratedNever();
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.DocumentQuantity).HasPrecision(19, 6);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.SourceLineKey).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.Property(x => x.Description).HasMaxLength(300);
            // The cost replay of one item in a company, in date and posting order (and the item card).
            e.HasIndex(x => new { x.CompanyId, x.ItemId, x.PostingDate, x.EntryNumber })
                .IncludeProperties(x => new { x.Quantity, x.AppliesToEntryId });
            // Stock as of a date.
            e.HasIndex(x => new { x.CompanyId, x.PostingDate }).IncludeProperties(x => new { x.ItemId, x.WarehouseId, x.LocationId, x.BatchId, x.Quantity });
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.Step });
            e.HasIndex(x => x.AppliesToEntryId).HasFilter("[AppliesToEntryId] IS NOT NULL");
            e.HasIndex(x => x.ReversalOfId).IsUnique().HasFilter("[ReversalOfId] IS NOT NULL");
            e.HasIndex(x => x.BatchId).HasFilter("[BatchId] IS NOT NULL");
            e.HasIndex(x => x.WarehouseId);
            // P10: the movements of a warehouse during a count session, and the slow-moving and aging reports.
            e.HasIndex(x => new { x.WarehouseId, x.CreatedAt }).IncludeProperties(x => new { x.LocationId, x.ItemId, x.BatchId, x.SerialId, x.Quantity });
            e.HasIndex(x => x.SerialId).HasFilter("[SerialId] IS NOT NULL");
        });

        b.Entity<ValueEntry>(e =>
        {
            e.ToTable("ValueEntries", t => t.HasTrigger(ValueEntry.AppendOnlyTrigger));
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.HasIndex(x => x.StockEntryId).IncludeProperties(x => new { x.CostAmount, x.Type });
            // The cost replay's sums per entry date, and the valuation as of a date per account.
            e.HasIndex(x => new { x.CompanyId, x.ItemId, x.EntryDate }).IncludeProperties(x => new { x.StockEntryId, x.CostAmount, x.Type });
            e.HasIndex(x => new { x.CompanyId, x.PostingDate }).IncludeProperties(x => new { x.ItemId, x.InventoryAccountId, x.WarehouseId, x.CostAmount });
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.Step });
        });

        b.Entity<Batch>(e =>
        {
            e.ToTable("Batches", t => t.IsTemporal());
            e.Property(x => x.Number).HasMaxLength(60);
            e.Property(x => x.VendorBatchNumber).HasMaxLength(60);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.ItemId, x.Number }).IsUnique();
            e.HasIndex(x => x.ExpiryDate).HasFilter("[ExpiryDate] IS NOT NULL");
            e.HasIndex(x => x.Number);
        });

        b.Entity<SerialNumber>(e =>
        {
            e.ToTable("Serials");
            e.Property(x => x.Number).HasMaxLength(100);
            e.HasIndex(x => new { x.ItemId, x.Number }).IsUnique();
            e.HasIndex(x => x.Number);
            e.HasIndex(x => new { x.WarehouseId, x.Status });
        });

        b.Entity<StockBalance>(e =>
        {
            e.ToTable("Balances");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            // One row per location, item and batch (a null batch is one key too).
            e.HasIndex(x => new { x.LocationId, x.ItemId, x.BatchId }).IsUnique();
            e.HasIndex(x => new { x.ItemId, x.WarehouseId }).IncludeProperties(x => new { x.Quantity, x.LocationId, x.BatchId });
            e.HasIndex(x => new { x.WarehouseId, x.ItemId });
            e.HasIndex(x => x.BatchId).HasFilter("[BatchId] IS NOT NULL");
        });

        b.Entity<ItemCost>(e =>
        {
            e.ToTable("ItemCosts");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.LastUnitCost).HasPrecision(19, 6);
            e.HasIndex(x => new { x.CompanyId, x.ItemId }).IsUnique();
        });

        b.Entity<CostLayer>(e =>
        {
            e.ToTable("CostLayers");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.HasIndex(x => new { x.CompanyId, x.ItemId, x.Kind, x.Sequence });
        });
    }

    /// <summary>The P10 tables: flows, transfers and requests, counts, commitments, replenishment, barcodes and labels.</summary>
    private static void ConfigureOperations(ModelBuilder b)
    {
        b.Entity<WarehouseFlow>(e =>
        {
            e.ToTable("Flows");
            e.Property(x => x.Number).HasMaxLength(30);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.CancellationReason).HasMaxLength(500);
            e.Property(x => x.OverReceiptPercent).HasPrecision(9, 4);
            e.Ignore(x => x.StockSourceType);
            e.Ignore(x => x.StepList);
            e.HasIndex(x => x.Number).IsUnique();
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => new { x.WarehouseId, x.Status });
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.FlowId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<WarehouseFlowLine>(e =>
        {
            e.ToTable("FlowLines");
            e.Property(x => x.SourceLineKey).HasMaxLength(60);
            e.Property(x => x.Factor).HasPrecision(19, 6);
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.SerialNumbers).HasMaxLength(8000);
            e.Property(x => x.UnitCost).HasPrecision(19, 6);
            e.Property(x => x.CounterPurpose).HasMaxLength(60);
            e.Property(x => x.CommitmentSourceType).HasMaxLength(60);
            e.Property(x => x.CommitmentLineKey).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(300);
            foreach (var p in new[] { nameof(WarehouseFlowLine.Received), nameof(WarehouseFlowLine.Accepted), nameof(WarehouseFlowLine.Rejected), nameof(WarehouseFlowLine.Stored),
                         nameof(WarehouseFlowLine.Picked), nameof(WarehouseFlowLine.Packed), nameof(WarehouseFlowLine.Shipped) })
            {
                e.Property(p).HasPrecision(19, 6);
            }

            e.Ignore(x => x.Serials);
            e.HasIndex(x => new { x.FlowId, x.SourceLineKey }).IsUnique();
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<WarehouseFlowMove>(e =>
        {
            e.ToTable("FlowMoves");
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.SerialNumber).HasMaxLength(100);
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.HasIndex(x => new { x.FlowId, x.LineId });
        });

        b.Entity<WarehouseFlowExecution>(e =>
        {
            e.ToTable("FlowExecutions");
            e.Property(x => x.StockSourceType).HasMaxLength(60);
            e.Property(x => x.StockStep).HasMaxLength(40);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.FlowId, x.Sequence }).IsUnique();
        });

        b.Entity<StockTransfer>(e =>
        {
            e.ToTable("Transfers");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.TotalQuantity).HasPrecision(19, 6);
            e.HasIndex(x => x.FromWarehouseId);
            e.HasIndex(x => x.ToWarehouseId);
            e.HasIndex(x => x.TransferRequestId).HasFilter("[TransferRequestId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<StockTransferLine>(e =>
        {
            e.ToTable("TransferLines");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.SerialNumbers).HasMaxLength(8000);
            e.Property(x => x.Description).HasMaxLength(300);
            e.Ignore(x => x.Serials);
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<TransferReceipt>(e =>
        {
            e.ToTable("TransferReceipts");
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.TransferId, x.Sequence }).IsUnique();
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.ReceiptId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TransferReceiptLine>(e =>
        {
            e.ToTable("TransferReceiptLines");
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.ShortBaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.SerialNumbers).HasMaxLength(8000);
            e.HasIndex(x => x.TransferLineId);
        });

        b.Entity<TransferRequest>(e =>
        {
            e.ToTable("TransferRequests");
            e.ConfigureDocument();
            e.Property(x => x.Reason).HasMaxLength(500);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.TotalQuantity).HasPrecision(19, 6);
            e.HasIndex(x => x.FromWarehouseId);
            e.HasIndex(x => x.ToWarehouseId);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TransferRequestLine>(e =>
        {
            e.ToTable("TransferRequestLines");
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.Description).HasMaxLength(300);
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<StockCount>(e =>
        {
            e.ToTable("Counts");
            e.ConfigureDocument();
            e.Property(x => x.ScopeIds).HasMaxLength(4000);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.ShortageQuantity).HasPrecision(19, 6);
            e.Property(x => x.SurplusQuantity).HasPrecision(19, 6);
            e.Ignore(x => x.ScopeIdList);
            e.HasIndex(x => new { x.WarehouseId, x.Stage });
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<StockCountLine>(e =>
        {
            e.ToTable("CountLines");
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.BookQuantity).HasPrecision(19, 6);
            e.Property(x => x.BookSerials).HasMaxLength(-1);
            e.Property(x => x.CountedQuantity).HasPrecision(19, 6);
            e.Property(x => x.CountedSerials).HasMaxLength(-1);
            e.Property(x => x.ExpectedQuantity).HasPrecision(19, 6);
            e.Property(x => x.ExpectedSerials).HasMaxLength(-1);
            e.Property(x => x.VarianceQuantity).HasPrecision(19, 6);
            e.Property(x => x.UnitCost).HasPrecision(19, 6);
            e.HasIndex(x => new { x.DocumentId, x.LocationId, x.ItemId, x.BatchId }).IsUnique();
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<StockCountEntry>(e =>
        {
            e.ToTable("CountEntries");
            e.Property(x => x.BaseQuantity).HasPrecision(19, 6);
            e.Property(x => x.SerialNumber).HasMaxLength(100);
            e.Property(x => x.Code).HasMaxLength(200);
            e.Property(x => x.Source).HasMaxLength(20);
            e.HasIndex(x => new { x.CountId, x.LineId, x.Round });
        });

        b.Entity<StockCommitment>(e =>
        {
            e.ToTable("Commitments");
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceLineKey).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Requested).HasPrecision(19, 6);
            e.Property(x => x.Quantity).HasPrecision(19, 6);
            e.Property(x => x.Consumed).HasPrecision(19, 6);
            e.HasIndex(x => new { x.Kind, x.SourceType, x.SourceId, x.SourceLineKey }).IsUnique();
            e.HasIndex(x => new { x.ItemId, x.WarehouseId, x.Status }).IncludeProperties(x => new { x.Kind, x.Quantity, x.BatchId });
        });

        b.Entity<ReorderRule>(e =>
        {
            e.ToTable("ReorderRules");
            e.Property(x => x.MinQuantity).HasPrecision(19, 6);
            e.Property(x => x.MaxQuantity).HasPrecision(19, 6);
            e.Property(x => x.ReorderPoint).HasPrecision(19, 6);
            e.Property(x => x.OrderMultiple).HasPrecision(19, 6);
            e.HasIndex(x => new { x.WarehouseId, x.ItemId }).IsUnique();
            e.HasIndex(x => x.CompanyId);
        });

        b.Entity<ReplenishmentSuggestion>(e =>
        {
            e.ToTable("ReplenishmentSuggestions");
            foreach (var p in new[] { nameof(ReplenishmentSuggestion.OnHand), nameof(ReplenishmentSuggestion.Reserved), nameof(ReplenishmentSuggestion.Incoming),
                         nameof(ReplenishmentSuggestion.Available), nameof(ReplenishmentSuggestion.ReorderPoint), nameof(ReplenishmentSuggestion.Target),
                         nameof(ReplenishmentSuggestion.SuggestedQuantity) })
            {
                e.Property(p).HasPrecision(19, 6);
            }

            e.Property(x => x.TargetType).HasMaxLength(60);
            e.Property(x => x.TargetNumber).HasMaxLength(60);
            e.HasIndex(x => new { x.RuleId, x.Status });
            e.HasIndex(x => new { x.CompanyId, x.Status });
        });

        b.Entity<BarcodeSettings>(e =>
        {
            e.ToTable("BarcodeSettings");
            e.Property(x => x.InStorePrefix).HasMaxLength(3);
        });

        b.Entity<LabelTemplate>(e =>
        {
            e.ToTable("LabelTemplates", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            foreach (var p in new[] { nameof(LabelTemplate.WidthMm), nameof(LabelTemplate.HeightMm), nameof(LabelTemplate.PageWidthMm), nameof(LabelTemplate.PageHeightMm),
                         nameof(LabelTemplate.MarginTopMm), nameof(LabelTemplate.MarginLeftMm), nameof(LabelTemplate.GapXMm), nameof(LabelTemplate.GapYMm),
                         nameof(LabelTemplate.FontSize) })
            {
                e.Property(p).HasPrecision(9, 2);
            }

            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });
    }
}

/// <summary>SQL of the migrations that the model cannot express: the append-only ledger (rule R2).</summary>
internal static class InventorySql
{
    public static string AppendOnly(string schema, string table, string trigger) =>
        $"""
         CREATE TRIGGER [{schema}].[{trigger}] ON [{schema}].[{table}]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50007, '{table} are append-only: post a reversing document instead.', 1;
         END
         """;
}

internal sealed class InventoryDesignTimeFactory : IDesignTimeDbContextFactory<InventoryDbContext>
{
    public InventoryDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new InventoryDbContext(DataRegistration.OptionsFor<InventoryDbContext>(cs, InventoryDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
