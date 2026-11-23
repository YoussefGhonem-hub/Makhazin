using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Purchasing.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Design;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Makhazin.Modules.Purchasing.Infrastructure;

/// <summary>
/// The tenant database's <c>pu</c> schema (P11): settings, tolerances and vendor prices; requests, RFQs (with vendors and quotes), orders (with
/// closures and vendor confirmations), receipts (with lots), bills (with match exceptions and holds), returns, debit notes and landed costs.
/// Quantities are decimal(19,6), amounts decimal(19,4), unit prices and costs decimal(19,6), rates decimal(18,8).
/// </summary>
public sealed class PurchasingDbContext : TenantDbContext
{
    public const string SchemaName = "pu";

    public PurchasingDbContext(DbContextOptions<PurchasingDbContext> options, TenantDatabase database) : base(options, database)
    {
        // A soft-deleted draft keeps its lines (they go only when the recycle bin purges it, by the database cascade).
        ChangeTracker.CascadeDeleteTiming = CascadeTiming.Never;
        ChangeTracker.DeleteOrphansTiming = CascadeTiming.Never;
    }

    protected override string Schema => SchemaName;

    public DbSet<PurchasingSettings> Settings => Set<PurchasingSettings>();
    public DbSet<ToleranceOverride> Tolerances => Set<ToleranceOverride>();
    public DbSet<VendorPrice> VendorPrices => Set<VendorPrice>();
    public DbSet<PurchaseRequest> Requests => Set<PurchaseRequest>();
    public DbSet<PurchaseRequestLine> RequestLines => Set<PurchaseRequestLine>();
    public DbSet<Rfq> Rfqs => Set<Rfq>();
    public DbSet<RfqLine> RfqLines => Set<RfqLine>();
    public DbSet<RfqVendor> RfqVendors => Set<RfqVendor>();
    public DbSet<RfqQuote> RfqQuotes => Set<RfqQuote>();
    public DbSet<PurchaseOrder> Orders => Set<PurchaseOrder>();
    public DbSet<PurchaseOrderLine> OrderLines => Set<PurchaseOrderLine>();
    public DbSet<OrderLineClosure> Closures => Set<OrderLineClosure>();
    public DbSet<OrderVendorConfirmation> Confirmations => Set<OrderVendorConfirmation>();
    public DbSet<GoodsReceipt> Receipts => Set<GoodsReceipt>();
    public DbSet<GoodsReceiptLine> ReceiptLines => Set<GoodsReceiptLine>();
    public DbSet<ReceiptLot> ReceiptLots => Set<ReceiptLot>();
    public DbSet<VendorBill> Bills => Set<VendorBill>();
    public DbSet<VendorBillLine> BillLines => Set<VendorBillLine>();
    public DbSet<BillMatchException> MatchExceptions => Set<BillMatchException>();
    public DbSet<BillHold> Holds => Set<BillHold>();
    public DbSet<PurchaseReturn> Returns => Set<PurchaseReturn>();
    public DbSet<PurchaseReturnLine> ReturnLines => Set<PurchaseReturnLine>();
    public DbSet<DebitNote> DebitNotes => Set<DebitNote>();
    public DbSet<DebitNoteLine> DebitNoteLines => Set<DebitNoteLine>();
    public DbSet<LandedCost> LandedCosts => Set<LandedCost>();
    public DbSet<LandedCostCharge> LandedCostCharges => Set<LandedCostCharge>();
    public DbSet<LandedCostTarget> LandedCostTargets => Set<LandedCostTarget>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<PurchasingSettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
            Percent(e.Property(x => x.OverReceiptPercent));
            Percent(e.Property(x => x.UnderReceiptPercent));
            Percent(e.Property(x => x.MatchQuantityPercent));
            Percent(e.Property(x => x.MatchPricePercent));
            e.Property(x => x.PriceWeight).HasPrecision(9, 4);
            e.Property(x => x.LeadTimeWeight).HasPrecision(9, 4);
            e.Property(x => x.PaymentTermsWeight).HasPrecision(9, 4);
        });

        b.Entity<ToleranceOverride>(e =>
        {
            e.ToTable("ToleranceOverrides");
            e.HasIndex(x => new { x.PartnerId, x.ItemId }).IsUnique();
            Percent(e.Property(x => x.OverReceiptPercent));
            Percent(e.Property(x => x.UnderReceiptPercent));
            Percent(e.Property(x => x.MatchQuantityPercent));
            Percent(e.Property(x => x.MatchPricePercent));
        });

        b.Entity<VendorPrice>(e =>
        {
            e.ToTable("VendorPrices", t => t.IsTemporal());
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            Price(e.Property(x => x.UnitPrice));
            Quantity(e.Property(x => x.MinQuantity));
            e.Property(x => x.VendorItemCode).HasMaxLength(60);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.PartnerId, x.ItemId });
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<PurchaseRequest>(e =>
        {
            e.ToTable("Requests");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.SourceType).HasMaxLength(60);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PurchaseRequestLine>(e =>
        {
            e.ToTable("RequestLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Price(e.Property(x => x.EstimatedUnitPrice));
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<Rfq>(e =>
        {
            e.ToTable("Rfqs");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasIndex(x => x.RequestId).HasFilter("[RequestId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<RfqLine>(e =>
        {
            e.ToTable("RfqLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
        });

        b.Entity<RfqVendor>(e =>
        {
            e.ToTable("RfqVendors");
            e.Property(x => x.Email).HasMaxLength(200);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.Property(x => x.Source).HasMaxLength(20);
            e.HasIndex(x => new { x.RfqId, x.PartnerId }).IsUnique();
            e.HasIndex(x => x.PartnerId);
        });

        b.Entity<RfqQuote>(e =>
        {
            e.ToTable("RfqQuotes");
            Price(e.Property(x => x.UnitPrice));
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            Quantity(e.Property(x => x.MinQuantity));
            Quantity(e.Property(x => x.AwardedQuantity));
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.RfqVendorId, x.RfqLineId }).IsUnique();
            e.HasIndex(x => x.RfqId);
        });

        b.Entity<PurchaseOrder>(e =>
        {
            e.ToTable("Orders");
            e.ConfigureDocument();
            e.Property(x => x.VendorReference).HasMaxLength(100);
            e.Property(x => x.Description).HasMaxLength(500);
            e.HasIndex(x => x.VendorId);
            e.HasIndex(x => x.RootOrderId);
            e.HasIndex(x => x.RevisionOfId).HasFilter("[RevisionOfId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PurchaseOrderLine>(e =>
        {
            e.ToTable("OrderLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            Percent(e.Property(x => x.DiscountPercent));
            e.Property(x => x.TaxCodeIds).HasMaxLength(400);
            e.HasIndex(x => x.RootLineId);
            e.HasIndex(x => x.ItemId);
            e.Ignore(x => x.NetUnitPrice);
        });

        b.Entity<OrderLineClosure>(e =>
        {
            e.ToTable("OrderLineClosures");
            Quantity(e.Property(x => x.ClosedBaseQuantity));
            e.Property(x => x.Reason).HasMaxLength(500);
            e.HasIndex(x => x.RootLineId);
            e.HasIndex(x => x.RootOrderId);
        });

        b.Entity<OrderVendorConfirmation>(e =>
        {
            e.ToTable("OrderConfirmations");
            e.Property(x => x.VendorReference).HasMaxLength(100);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.Property(x => x.Source).HasMaxLength(20);
            e.HasIndex(x => x.RootOrderId);
        });

        b.Entity<GoodsReceipt>(e =>
        {
            e.ToTable("Receipts");
            e.ConfigureDocument();
            e.Property(x => x.VendorDeliveryNote).HasMaxLength(100);
            e.Property(x => x.Description).HasMaxLength(500);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasIndex(x => x.OrderId);
            e.HasIndex(x => x.RootOrderId);
            e.HasIndex(x => x.VendorId);
            e.HasIndex(x => x.FlowId).HasFilter("[FlowId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Lots).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<GoodsReceiptLine>(e =>
        {
            e.ToTable("ReceiptLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Quantity(e.Property(x => x.RejectedBaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            Price(e.Property(x => x.UnitCostBase));
            e.HasIndex(x => x.OrderRootLineId);
        });

        b.Entity<ReceiptLot>(e =>
        {
            e.ToTable("ReceiptLots");
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            e.HasIndex(x => x.LineId);
            e.Ignore(x => x.Serials);
        });

        b.Entity<VendorBill>(e =>
        {
            e.ToTable("Bills");
            e.ConfigureDocument();
            e.Property(x => x.VendorInvoiceNumber).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(500);
            e.HasIndex(x => x.VendorId);
            e.HasIndex(x => new { x.VendorId, x.VendorInvoiceNumber });
            e.HasIndex(x => x.OrderId).HasFilter("[OrderId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<VendorBillLine>(e =>
        {
            e.ToTable("BillLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Quantity(e.Property(x => x.MatchedBaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            Percent(e.Property(x => x.DiscountPercent));
            e.Property(x => x.TaxCodeIds).HasMaxLength(400);
            e.HasIndex(x => x.ReceiptLineId).HasFilter("[ReceiptLineId] IS NOT NULL");
            e.HasIndex(x => x.OrderRootLineId).HasFilter("[OrderRootLineId] IS NOT NULL");
        });

        b.Entity<BillMatchException>(e =>
        {
            e.ToTable("BillMatchExceptions");
            Price(e.Property(x => x.Expected));
            Price(e.Property(x => x.Actual));
            Percent(e.Property(x => x.DifferencePercent), 19);
            Percent(e.Property(x => x.TolerancePercent));
            e.HasIndex(x => x.BillId);
        });

        b.Entity<BillHold>(e =>
        {
            e.ToTable("BillHolds");
            e.Property(x => x.Reason).HasMaxLength(500);
            e.Property(x => x.ReleaseReason).HasMaxLength(500);
            e.HasIndex(x => x.BillId);
            e.HasIndex(x => x.Status);
        });

        b.Entity<PurchaseReturn>(e =>
        {
            e.ToTable("Returns");
            e.ConfigureDocument();
            e.Property(x => x.Reason).HasMaxLength(500);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasIndex(x => x.ReceiptId);
            e.HasIndex(x => x.VendorId);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PurchaseReturnLine>(e =>
        {
            e.ToTable("ReturnLines");
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Quantity(e.Property(x => x.UnbilledBaseQuantity));
            Quantity(e.Property(x => x.BilledBaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(300);
            e.HasIndex(x => x.ReceiptLineId);
            e.Ignore(x => x.Serials);
        });

        b.Entity<DebitNote>(e =>
        {
            e.ToTable("DebitNotes");
            e.ConfigureDocument();
            e.Property(x => x.VendorReference).HasMaxLength(60);
            e.Property(x => x.Reason).HasMaxLength(500);
            e.HasIndex(x => x.VendorId);
            e.HasIndex(x => x.BillId).HasFilter("[BillId] IS NOT NULL");
            e.HasIndex(x => x.ReturnId).HasFilter("[ReturnId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<DebitNoteLine>(e =>
        {
            e.ToTable("DebitNoteLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Price(e.Property(x => x.UnitPrice));
            e.Property(x => x.TaxCodeIds).HasMaxLength(400);
            e.HasIndex(x => x.BillLineId).HasFilter("[BillLineId] IS NOT NULL");
        });

        b.Entity<LandedCost>(e =>
        {
            e.ToTable("LandedCosts");
            e.ConfigureDocument();
            e.Property(x => x.VendorInvoiceNumber).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.HasIndex(x => x.VendorId);
            e.HasMany(x => x.Charges).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Targets).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<LandedCostCharge>(e =>
        {
            e.ToTable("LandedCostCharges");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.TaxCodeIds).HasMaxLength(400);
        });

        b.Entity<LandedCostTarget>(e =>
        {
            e.ToTable("LandedCostTargets");
            Quantity(e.Property(x => x.BaseQuantity));
            Quantity(e.Property(x => x.Weight));
            Quantity(e.Property(x => x.Volume));
            e.HasIndex(x => x.ReceiptLineId);
        });
    }

    private static void Quantity<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Price<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Percent<T>(PropertyBuilder<T> p, int precision = 9) => p.HasPrecision(precision, 4);
}

internal sealed class PurchasingDesignTimeFactory : IDesignTimeDbContextFactory<PurchasingDbContext>
{
    public PurchasingDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new PurchasingDbContext(DataRegistration.OptionsFor<PurchasingDbContext>(cs, PurchasingDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
