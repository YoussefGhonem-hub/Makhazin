using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Sales.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Design;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Makhazin.Modules.Sales.Infrastructure;

/// <summary>
/// The tenant database's <c>sa</c> schema (P12): settings, customer profiles, reps with their rates and targets, price lists, item prices and
/// discount rules; quotations (with answers), orders (with closures), deliveries (with lots), invoices (with payments and e-invoice states),
/// returns and credit notes. Quantities are decimal(19,6), amounts decimal(19,4), unit prices decimal(19,6), ETA line values decimal(19,5),
/// percentages decimal(9,4), rates decimal(18,8).
/// </summary>
public sealed class SalesDbContext : TenantDbContext
{
    public const string SchemaName = "sa";

    public SalesDbContext(DbContextOptions<SalesDbContext> options, TenantDatabase database) : base(options, database)
    {
        // A soft-deleted draft keeps its lines (they go only when the recycle bin purges it, by the database cascade).
        ChangeTracker.CascadeDeleteTiming = CascadeTiming.Never;
        ChangeTracker.DeleteOrphansTiming = CascadeTiming.Never;
    }

    protected override string Schema => SchemaName;

    public DbSet<SalesSettings> Settings => Set<SalesSettings>();
    public DbSet<CustomerProfile> CustomerProfiles => Set<CustomerProfile>();
    public DbSet<SalesRep> Reps => Set<SalesRep>();
    public DbSet<RepCommissionRate> RepRates => Set<RepCommissionRate>();
    public DbSet<RepTarget> Targets => Set<RepTarget>();
    public DbSet<PriceList> PriceLists => Set<PriceList>();
    public DbSet<PriceListLine> PriceListLines => Set<PriceListLine>();
    public DbSet<ItemSalesPrice> ItemPrices => Set<ItemSalesPrice>();
    public DbSet<DiscountRule> DiscountRules => Set<DiscountRule>();
    public DbSet<SalesQuotation> Quotations => Set<SalesQuotation>();
    public DbSet<QuotationLine> QuotationLines => Set<QuotationLine>();
    public DbSet<QuotationResponse> QuotationResponses => Set<QuotationResponse>();
    public DbSet<SalesOrder> Orders => Set<SalesOrder>();
    public DbSet<SalesOrderLine> OrderLines => Set<SalesOrderLine>();
    public DbSet<OrderLineClosure> Closures => Set<OrderLineClosure>();
    public DbSet<Delivery> Deliveries => Set<Delivery>();
    public DbSet<DeliveryLine> DeliveryLines => Set<DeliveryLine>();
    public DbSet<DeliveryLot> DeliveryLots => Set<DeliveryLot>();
    public DbSet<SalesInvoice> Invoices => Set<SalesInvoice>();
    public DbSet<SalesInvoiceLine> InvoiceLines => Set<SalesInvoiceLine>();
    public DbSet<InvoicePayment> InvoicePayments => Set<InvoicePayment>();
    public DbSet<EInvoiceState> EInvoiceStates => Set<EInvoiceState>();
    public DbSet<SalesReturn> Returns => Set<SalesReturn>();
    public DbSet<SalesReturnLine> ReturnLines => Set<SalesReturnLine>();
    public DbSet<CreditNote> CreditNotes => Set<CreditNote>();
    public DbSet<CreditNoteLine> CreditNoteLines => Set<CreditNoteLine>();
    public DbSet<CreditNoteRefund> CreditNoteRefunds => Set<CreditNoteRefund>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<SalesSettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
        });

        b.Entity<CustomerProfile>(e =>
        {
            e.ToTable("CustomerProfiles", t => t.IsTemporal());
            e.HasIndex(x => x.PartnerId).IsUnique();
            e.HasIndex(x => x.SalesRepId);
            e.Property(x => x.CreditLimitCurrency).HasMaxLength(3);
            e.Property(x => x.Notes).HasMaxLength(500);
        });

        b.Entity<SalesRep>(e =>
        {
            e.ToTable("Reps", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Email).HasMaxLength(200);
            e.Property(x => x.Phone).HasMaxLength(30);
            Percent(e.Property(x => x.CommissionPercent));
            e.HasIndex(x => x.UserId).HasFilter("[UserId] IS NOT NULL");
            e.HasMany(x => x.Rates).WithOne().HasForeignKey(x => x.RepId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<RepCommissionRate>(e =>
        {
            e.ToTable("RepCommissionRates");
            Percent(e.Property(x => x.Percent));
            e.HasIndex(x => new { x.RepId, x.ItemGroupId }).IsUnique();
        });

        b.Entity<RepTarget>(e =>
        {
            e.ToTable("RepTargets");
            e.HasIndex(x => new { x.RepId, x.CompanyId, x.Year, x.Month }).IsUnique();
        });

        b.Entity<PriceList>(e =>
        {
            e.ToTable("PriceLists", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.PriceListId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PriceListLine>(e =>
        {
            e.ToTable("PriceListLines", t => t.IsTemporal());
            Quantity(e.Property(x => x.MinQuantity));
            Price(e.Property(x => x.UnitPrice));
            Price(e.Property(x => x.MinimumPrice));
            e.HasIndex(x => new { x.PriceListId, x.ItemId });
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<ItemSalesPrice>(e =>
        {
            e.ToTable("ItemPrices", t => t.IsTemporal());
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            Price(e.Property(x => x.Price));
            Price(e.Property(x => x.MinimumPrice));
            e.HasIndex(x => new { x.ItemId, x.CurrencyCode, x.UnitId }).IsUnique();
        });

        b.Entity<DiscountRule>(e =>
        {
            e.ToTable("DiscountRules", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Notes).HasMaxLength(500);
            Price(e.Property(x => x.Value));
            Quantity(e.Property(x => x.MinQuantity));
            Quantity(e.Property(x => x.BuyQuantity));
            Quantity(e.Property(x => x.FreeQuantity));
        });

        b.Entity<SalesQuotation>(e =>
        {
            e.ToTable("Quotations");
            ConfigurePriced(e);
            e.HasIndex(x => x.RootQuotationId);
            e.HasIndex(x => x.RevisionOfId).HasFilter("[RevisionOfId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<QuotationLine>(e =>
        {
            e.ToTable("QuotationLines");
            ConfigureLine(e);
        });

        b.Entity<QuotationResponse>(e =>
        {
            e.ToTable("QuotationResponses");
            e.Property(x => x.Name).HasMaxLength(120);
            e.Property(x => x.Comment).HasMaxLength(1000);
            e.Property(x => x.IpAddress).HasMaxLength(64);
            e.Property(x => x.UserAgent).HasMaxLength(512);
            e.Property(x => x.Source).HasMaxLength(20);
            e.HasIndex(x => x.QuotationId);
        });

        b.Entity<SalesOrder>(e =>
        {
            e.ToTable("Orders");
            ConfigurePriced(e);
            e.HasIndex(x => x.QuotationId).HasFilter("[QuotationId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<SalesOrderLine>(e =>
        {
            e.ToTable("OrderLines");
            ConfigureLine(e);
            e.HasIndex(x => x.QuotationLineId).HasFilter("[QuotationLineId] IS NOT NULL");
            e.Ignore(x => x.UnitTotalBase);
        });

        b.Entity<OrderLineClosure>(e =>
        {
            e.ToTable("OrderLineClosures");
            Quantity(e.Property(x => x.ClosedBaseQuantity));
            e.Property(x => x.Reason).HasMaxLength(500);
            e.HasIndex(x => x.OrderLineId);
            e.HasIndex(x => x.OrderId);
        });

        b.Entity<Delivery>(e =>
        {
            e.ToTable("Deliveries");
            e.ConfigureDocument();
            e.Property(x => x.ShippingAddress).HasMaxLength(500);
            e.Property(x => x.Carrier).HasMaxLength(200);
            e.Property(x => x.Description).HasMaxLength(500);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasIndex(x => x.OrderId);
            e.HasIndex(x => x.CustomerId);
            e.HasIndex(x => x.FlowId).HasFilter("[FlowId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Lots).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<DeliveryLine>(e =>
        {
            e.ToTable("DeliveryLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.HasIndex(x => x.OrderLineId);
            e.Ignore(x => x.Serials);
        });

        b.Entity<DeliveryLot>(e =>
        {
            e.ToTable("DeliveryLots");
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            Quantity(e.Property(x => x.BaseQuantity));
            e.HasIndex(x => x.LineId);
        });

        b.Entity<SalesInvoice>(e =>
        {
            e.ToTable("Invoices");
            ConfigurePriced(e);
            e.Property(x => x.BuyerName).HasMaxLength(200);
            e.Property(x => x.BuyerTaxNumber).HasMaxLength(30);
            e.Property(x => x.DeviceId).HasMaxLength(100);
            e.Property(x => x.ClientReference).HasMaxLength(60);
            e.Property(x => x.SummaryStep).HasMaxLength(60);
            e.HasIndex(x => x.PosShiftId).HasFilter("[PosShiftId] IS NOT NULL");
            e.HasIndex(x => x.OrderId).HasFilter("[OrderId] IS NOT NULL");
            e.HasIndex(x => x.FlowId).HasFilter("[FlowId] IS NOT NULL");
            e.HasIndex(x => x.DueDate);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Payments).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<SalesInvoiceLine>(e =>
        {
            e.ToTable("InvoiceLines");
            ConfigureLine(e);
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.HasIndex(x => x.OrderLineId).HasFilter("[OrderLineId] IS NOT NULL");
            e.HasIndex(x => x.DeliveryLineId).HasFilter("[DeliveryLineId] IS NOT NULL");
            e.Ignore(x => x.Serials);
        });

        b.Entity<InvoicePayment>(e =>
        {
            e.ToTable("InvoicePayments");
            e.Property(x => x.Reference).HasMaxLength(100);
        });

        b.Entity<EInvoiceState>(e =>
        {
            e.ToTable("EInvoiceStates");
            e.Property(x => x.DocumentType).HasMaxLength(60);
            e.Property(x => x.Authority).HasMaxLength(20);
            e.Property(x => x.AuthorityId).HasMaxLength(100);
            e.Property(x => x.Message).HasMaxLength(2000);
            e.HasIndex(x => x.DocumentId).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.Status });
        });

        b.Entity<SalesReturn>(e =>
        {
            e.ToTable("Returns");
            e.ConfigureDocument();
            e.Property(x => x.Reason).HasMaxLength(500);
            Quantity(e.Property(x => x.TotalQuantity));
            e.HasIndex(x => x.InvoiceId);
            e.HasIndex(x => x.CustomerId);
            e.HasIndex(x => x.FlowId).HasFilter("[FlowId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<SalesReturnLine>(e =>
        {
            e.ToTable("ReturnLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Quantity(e.Property(x => x.RejectedBaseQuantity));
            e.Property(x => x.BatchNumber).HasMaxLength(60);
            e.HasIndex(x => x.InvoiceLineId);
            e.Ignore(x => x.Serials);
        });

        b.Entity<CreditNote>(e =>
        {
            e.ToTable("CreditNotes");
            e.ConfigureDocument();
            e.Property(x => x.Reason).HasMaxLength(500);
            e.Property(x => x.SummaryStep).HasMaxLength(60);
            e.HasIndex(x => x.CustomerId);
            e.HasIndex(x => x.InvoiceId).HasFilter("[InvoiceId] IS NOT NULL");
            e.HasIndex(x => x.ReturnId).HasFilter("[ReturnId] IS NOT NULL");
            e.HasIndex(x => x.PosShiftId).HasFilter("[PosShiftId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Refunds).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<CreditNoteRefund>(e =>
        {
            e.ToTable("CreditNoteRefunds");
            e.Property(x => x.Reference).HasMaxLength(100);
        });

        b.Entity<CreditNoteLine>(e =>
        {
            e.ToTable("CreditNoteLines");
            e.Property(x => x.Description).HasMaxLength(300);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            Percent(e.Property(x => x.DiscountPercent));
            e.Property(x => x.TaxCodeIds).HasMaxLength(400);
            Eta(e.Property(x => x.EtaSalesTotal));
            Eta(e.Property(x => x.EtaDiscount));
            Eta(e.Property(x => x.EtaNetTotal));
            Eta(e.Property(x => x.EtaTotal));
            e.HasIndex(x => x.InvoiceLineId).HasFilter("[InvoiceLineId] IS NOT NULL");
        });
    }

    private static void ConfigurePriced<T>(EntityTypeBuilder<T> e) where T : PricedDocument
    {
        e.ConfigureDocument();
        e.Property(x => x.CustomerReference).HasMaxLength(100);
        e.Property(x => x.Description).HasMaxLength(500);
        Percent(e.Property(x => x.DocumentDiscountPercent));
        Percent(e.Property(x => x.MaxManualDiscountPercent));
        e.HasIndex(x => x.CustomerId);
        e.HasIndex(x => x.SalesRepId);
        e.HasIndex(x => x.CustomerReference).HasFilter("[CustomerReference] IS NOT NULL");
    }

    private static void ConfigureLine<T>(EntityTypeBuilder<T> e) where T : PricedLine
    {
        e.Property(x => x.Description).HasMaxLength(300);
        Quantity(e.Property(x => x.Quantity));
        Quantity(e.Property(x => x.BaseQuantity));
        Price(e.Property(x => x.UnitPrice));
        Price(e.Property(x => x.ListPrice));
        Price(e.Property(x => x.MinimumPrice));
        Price(e.Property(x => x.RuleDiscountAmount));
        Percent(e.Property(x => x.RuleDiscountPercent));
        Percent(e.Property(x => x.DiscountPercent));
        Percent(e.Property(x => x.ManualDiscountPercent));
        e.Property(x => x.DiscountRuleIds).HasMaxLength(400);
        e.Property(x => x.TaxCodeIds).HasMaxLength(400);
        Eta(e.Property(x => x.EtaSalesTotal));
        Eta(e.Property(x => x.EtaDiscount));
        Eta(e.Property(x => x.EtaNetTotal));
        Eta(e.Property(x => x.EtaTotal));
        e.HasIndex(x => x.ItemId);
    }

    private static void Quantity<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Price<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Eta<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 5);

    private static void Percent<T>(PropertyBuilder<T> p) => p.HasPrecision(9, 4);
}

internal sealed class SalesDesignTimeFactory : IDesignTimeDbContextFactory<SalesDbContext>
{
    public SalesDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new SalesDbContext(DataRegistration.OptionsFor<SalesDbContext>(cs, SalesDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
