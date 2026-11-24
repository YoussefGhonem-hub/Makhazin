using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Pos.Contracts;
using Makhazin.Modules.Pos.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace Makhazin.Modules.Pos.Infrastructure;

/// <summary>
/// The tenant database's <c>pos</c> schema (P13, ADR 0015). Quantities are decimal(19,6), amounts decimal(19,4), unit prices decimal(19,6),
/// percentages decimal(9,4), rates decimal(18,8).
/// </summary>
public sealed class PosDbContext(DbContextOptions<PosDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "pos";

    protected override string Schema => SchemaName;

    public DbSet<PosSettings> Settings => Set<PosSettings>();
    public DbSet<Terminal> Terminals => Set<Terminal>();
    public DbSet<TerminalPaymentMethod> PaymentMethods => Set<TerminalPaymentMethod>();
    public DbSet<Device> Devices => Set<Device>();
    public DbSet<Shift> Shifts => Set<Shift>();
    public DbSet<ShiftCount> ShiftCounts => Set<ShiftCount>();
    public DbSet<Receipt> Receipts => Set<Receipt>();
    public DbSet<ReceiptLine> ReceiptLines => Set<ReceiptLine>();
    public DbSet<ReceiptPayment> ReceiptPayments => Set<ReceiptPayment>();
    public DbSet<ReceiptTax> ReceiptTaxes => Set<ReceiptTax>();
    public DbSet<CashMovement> CashMovements => Set<CashMovement>();
    public DbSet<CashReason> CashReasons => Set<CashReason>();
    public DbSet<PosPin> Pins => Set<PosPin>();
    public DbSet<SyncRecord> SyncRecords => Set<SyncRecord>();
    public DbSet<NegativeStockEvent> NegativeStockEvents => Set<NegativeStockEvent>();
    public DbSet<EReceipt> EReceipts => Set<EReceipt>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<PosSettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
            e.Property(x => x.ReceiptHeaderAr).HasMaxLength(500);
            e.Property(x => x.ReceiptHeaderEn).HasMaxLength(500);
            e.Property(x => x.ReceiptFooterAr).HasMaxLength(500);
            e.Property(x => x.ReceiptFooterEn).HasMaxLength(500);
        });

        b.Entity<Terminal>(e =>
        {
            e.ToTable("Terminals", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(DeviceNumbering.MaxTerminalCode);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.BranchId);
            e.HasMany(x => x.PaymentMethods).WithOne().HasForeignKey(x => x.TerminalId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TerminalPaymentMethod>(e =>
        {
            e.ToTable("TerminalPaymentMethods");
            e.Property(x => x.Key).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.HasIndex(x => new { x.TerminalId, x.Key }).IsUnique();
        });

        b.Entity<Device>(e =>
        {
            e.ToTable("Devices");
            e.Property(x => x.Code).HasMaxLength(20);
            e.HasIndex(x => x.Code).IsUnique();
            e.HasIndex(x => new { x.TerminalId, x.Sequence }).IsUnique();
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.KeyHash).HasMaxLength(100);
            e.Property(x => x.AuthoritySerial).HasMaxLength(100);
            e.Property(x => x.RevokeReason).HasMaxLength(500);
            // D11: one ETA POS per device, a serial never changed or reused (revoked devices keep theirs).
            e.Property(x => x.EtaSerial).HasMaxLength(100);
            e.HasIndex(x => x.EtaSerial).IsUnique();
            e.Property(x => x.EtaModel).HasMaxLength(100);
            e.Property(x => x.EtaOsVersion).HasMaxLength(100);
        });

        b.Entity<EReceipt>(e =>
        {
            e.ToTable("EReceipts");
            e.Property(x => x.SalesDocumentType).HasMaxLength(40);
            e.Property(x => x.PosSerial).HasMaxLength(100);
            e.Property(x => x.ReceiptNumber).HasMaxLength(60);
            e.Property(x => x.Uuid).HasMaxLength(64);
            e.Property(x => x.PreviousUuid).HasMaxLength(64);
            e.Property(x => x.ReferenceUuid).HasMaxLength(64);
            e.Property(x => x.ReferenceOldUuid).HasMaxLength(64);
            e.Property(x => x.Issues).HasMaxLength(2000);
            e.Property(x => x.QrPayload).HasMaxLength(500);
            e.Property(x => x.TotalAmount).HasPrecision(19, 5);
            e.Property(x => x.SubmissionUuid).HasMaxLength(60);
            e.Property(x => x.LongId).HasMaxLength(100);
            e.Property(x => x.StatusMessage).HasMaxLength(2000);
            e.Ignore(x => x.IssueCodes);
            // The chain is read by device and sequence; UUIDs are looked up (a return's sale, a receipt's predecessor) but never unique by index:
            // a device that forks its chain or repeats a UUID is flagged, not failed.
            e.HasIndex(x => new { x.DeviceId, x.ChainSequence });
            e.HasIndex(x => new { x.DeviceId, x.Uuid });
            e.HasIndex(x => x.ReceiptId);
            e.HasIndex(x => new { x.CompanyId, x.State, x.DateTimeIssued });
            e.HasIndex(x => x.CorrectionOfId).HasFilter("[CorrectionOfId] IS NOT NULL");
        });

        b.Entity<Shift>(e =>
        {
            e.ToTable("Shifts");
            e.Property(x => x.Number).HasMaxLength(40);
            e.HasIndex(x => x.Number).IsUnique();
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Flags).HasMaxLength(500);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.Property(x => x.CloseNotes).HasMaxLength(1000);
            // One open shift per device (ADR 0015): two opens at once cannot both pass.
            e.HasIndex(x => x.DeviceId).IsUnique().HasFilter("[Status] = 'Open'").HasDatabaseName("IX_Shifts_DeviceId_Open");
            e.HasIndex(x => new { x.TerminalId, x.Status });
            e.HasIndex(x => new { x.CashierId, x.OpenedAt });
            e.HasIndex(x => new { x.BranchId, x.OpenedAt });
        });

        b.Entity<ShiftCount>(e =>
        {
            e.ToTable("ShiftCounts");
            e.Property(x => x.MethodKey).HasMaxLength(30);
            e.HasIndex(x => new { x.ShiftId, x.MethodKey }).IsUnique();
        });

        b.Entity<Receipt>(e =>
        {
            e.ToTable("Receipts");
            e.Property(x => x.Number).HasMaxLength(60);
            e.HasIndex(x => new { x.Kind, x.Number }).IsUnique();
            e.Property(x => x.DeviceNumber).HasMaxLength(60);
            e.Property(x => x.CustomerMobile).HasMaxLength(30);
            e.HasIndex(x => x.CustomerMobile).HasFilter("[CustomerMobile] IS NOT NULL");
            e.Property(x => x.BuyerName).HasMaxLength(200);
            e.Property(x => x.BuyerTaxNumber).HasMaxLength(30);
            e.Property(x => x.CreditNoteNumber).HasMaxLength(60);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Flags).HasMaxLength(500);
            e.Property(x => x.OverrideKind).HasMaxLength(30);
            e.Property(x => x.Reason).HasMaxLength(500);
            Percent(e.Property(x => x.DocumentDiscountPercent));
            e.HasIndex(x => x.ShiftId);
            e.HasIndex(x => new { x.BranchId, x.Date });
            e.HasIndex(x => x.OriginalReceiptId).HasFilter("[OriginalReceiptId] IS NOT NULL");
            e.HasIndex(x => x.CustomerId).HasFilter("[CustomerId] IS NOT NULL");
            e.Ignore(x => x.FlagList);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.ReceiptId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Payments).WithOne().HasForeignKey(x => x.ReceiptId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Taxes).WithOne().HasForeignKey(x => x.ReceiptId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<ReceiptLine>(e =>
        {
            e.ToTable("ReceiptLines");
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.BaseQuantity));
            Price(e.Property(x => x.UnitPrice));
            Price(e.Property(x => x.ListPrice));
            Price(e.Property(x => x.RuleDiscountAmount));
            Percent(e.Property(x => x.RuleDiscountPercent));
            Percent(e.Property(x => x.ManualDiscountPercent));
            Quantity(e.Property(x => x.ScaleWeight));
            e.Property(x => x.Barcode).HasMaxLength(100);
            e.HasIndex(x => x.SalesLineId);
            e.HasIndex(x => x.OriginalLineId).HasFilter("[OriginalLineId] IS NOT NULL");
            e.HasIndex(x => x.ItemId);
        });

        b.Entity<ReceiptPayment>(e =>
        {
            e.ToTable("ReceiptPayments");
            e.Property(x => x.MethodKey).HasMaxLength(30);
            e.Property(x => x.Reference).HasMaxLength(100);
        });

        b.Entity<ReceiptTax>(e =>
        {
            e.ToTable("ReceiptTaxes");
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.Rate).HasPrecision(18, 8);
        });

        b.Entity<CashMovement>(e =>
        {
            e.ToTable("CashMovements");
            e.Property(x => x.Number).HasMaxLength(40);
            e.HasIndex(x => x.Number).IsUnique();
            e.Property(x => x.Notes).HasMaxLength(500);
            e.Property(x => x.Flags).HasMaxLength(500);
            e.HasIndex(x => x.ShiftId);
        });

        b.Entity<CashReason>(e =>
        {
            e.ToTable("CashReasons", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
        });

        b.Entity<PosPin>(e =>
        {
            e.ToTable("Pins");
            e.HasKey(x => x.UserId);
            e.Property(x => x.Hash).HasMaxLength(200);
            e.Property(x => x.Salt).HasMaxLength(100);
        });

        b.Entity<SyncRecord>(e =>
        {
            e.ToTable("SyncRecords");
            e.HasKey(x => x.ClientId);
            e.Property(x => x.Hash).HasMaxLength(100);
            e.Property(x => x.Code).HasMaxLength(60);
            e.HasIndex(x => new { x.DeviceId, x.LastReceivedAt });
            e.HasIndex(x => new { x.Status, x.LastReceivedAt });
        });

        b.Entity<NegativeStockEvent>(e =>
        {
            e.ToTable("NegativeStockEvents");
            e.Property(x => x.ReceiptNumber).HasMaxLength(60);
            Quantity(e.Property(x => x.Quantity));
            Quantity(e.Property(x => x.OnHandAfter));
            Quantity(e.Property(x => x.ShortQuantity));
            e.HasIndex(x => new { x.CompanyId, x.Date });
            e.HasIndex(x => x.ReceiptId);
        });
    }

    private static void Quantity<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Price<T>(PropertyBuilder<T> p) => p.HasPrecision(19, 6);

    private static void Percent<T>(PropertyBuilder<T> p) => p.HasPrecision(9, 4);
}

internal sealed class PosDesignTimeFactory : IDesignTimeDbContextFactory<PosDbContext>
{
    public PosDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new PosDbContext(DataRegistration.OptionsFor<PosDbContext>(cs, PosDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
