using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Partners.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Partners.Infrastructure;

/// <summary>
/// The tenant database's <c>bp</c> schema (P6): partners with their roles, addresses, contacts and bank accounts,
/// partner groups, payment terms, and the subledger (open items and settlements). Master data are temporal tables;
/// the subledger is guarded by triggers (ADR 0007).
/// </summary>
public sealed class PartnersDbContext(DbContextOptions<PartnersDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "bp";

    protected override string Schema => SchemaName;

    public DbSet<Partner> Partners => Set<Partner>();
    public DbSet<PartnerRoleProfile> PartnerRoles => Set<PartnerRoleProfile>();
    public DbSet<PartnerAddress> PartnerAddresses => Set<PartnerAddress>();
    public DbSet<PartnerContact> PartnerContacts => Set<PartnerContact>();
    public DbSet<PartnerBankAccount> PartnerBankAccounts => Set<PartnerBankAccount>();
    public DbSet<PartnerGroup> PartnerGroups => Set<PartnerGroup>();
    public DbSet<PaymentTerm> PaymentTerms => Set<PaymentTerm>();
    public DbSet<PaymentTermInstallment> PaymentTermInstallments => Set<PaymentTermInstallment>();
    public DbSet<PartnerLedgerEntry> LedgerEntries => Set<PartnerLedgerEntry>();
    public DbSet<Settlement> Settlements => Set<Settlement>();
    public DbSet<SettlementLine> SettlementLines => Set<SettlementLine>();
    public DbSet<PaymentHold> PaymentHolds => Set<PaymentHold>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.HasSequence<long>("EntryNumbers", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("SettlementNumbers", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("PartnerCodes", SchemaName).StartsAt(1).IncrementsBy(1);

        b.Entity<Partner>(e =>
        {
            e.ToTable("Partners", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Country).HasMaxLength(2);
            e.Property(x => x.TaxNumber).HasMaxLength(30);
            e.Property(x => x.NationalId).HasMaxLength(30);
            e.Property(x => x.CommercialRegistration).HasMaxLength(30);
            e.Property(x => x.Region).HasMaxLength(100);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Email).HasMaxLength(200);
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.Mobile).HasMaxLength(30);
            e.Property(x => x.Website).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(2000);
            e.Property(x => x.TaxKey).HasMaxLength(30);
            e.Property(x => x.PhoneKey).HasMaxLength(20);
            e.Property(x => x.MobileKey).HasMaxLength(20);
            e.Property(x => x.SearchText).HasMaxLength(1000);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.TaxKey).HasFilter("[TaxKey] IS NOT NULL");
            e.HasIndex(x => x.PhoneKey).HasFilter("[PhoneKey] IS NOT NULL");
            e.HasIndex(x => x.MobileKey).HasFilter("[MobileKey] IS NOT NULL");
            e.HasIndex(x => x.PartnerGroupId);
            e.HasMany(x => x.Roles).WithOne().HasForeignKey(x => x.PartnerId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Addresses).WithOne().HasForeignKey(x => x.PartnerId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Contacts).WithOne().HasForeignKey(x => x.PartnerId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.BankAccounts).WithOne().HasForeignKey(x => x.PartnerId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PartnerRoleProfile>(e =>
        {
            e.ToTable("PartnerRoles", t => t.IsTemporal());
            e.HasIndex(x => new { x.PartnerId, x.Role }).IsUnique();
        });

        b.Entity<PartnerAddress>(e =>
        {
            e.ToTable("PartnerAddresses", t => t.IsTemporal());
            e.Property(x => x.Street).HasMaxLength(300);
            e.Property(x => x.BuildingNumber).HasMaxLength(20);
            e.Property(x => x.District).HasMaxLength(100);
            e.Property(x => x.City).HasMaxLength(100);
            e.Property(x => x.Governorate).HasMaxLength(100);
            e.Property(x => x.PostalCode).HasMaxLength(20);
            e.Property(x => x.AdditionalNumber).HasMaxLength(20);
            e.Property(x => x.Country).HasMaxLength(2);
        });

        b.Entity<PartnerContact>(e =>
        {
            e.ToTable("PartnerContacts", t => t.IsTemporal());
            e.Property(x => x.Name).HasMaxLength(200);
            e.Property(x => x.JobTitle).HasMaxLength(100);
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.Mobile).HasMaxLength(30);
            e.Property(x => x.Email).HasMaxLength(200);
        });

        b.Entity<PartnerBankAccount>(e =>
        {
            e.ToTable("PartnerBankAccounts", t => t.IsTemporal());
            e.Property(x => x.BankName).HasMaxLength(200);
            e.Property(x => x.AccountName).HasMaxLength(200);
            e.Property(x => x.AccountNumber).HasMaxLength(50);
            e.Property(x => x.Iban).HasMaxLength(34);
            e.Property(x => x.SwiftCode).HasMaxLength(11);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
        });

        b.Entity<PartnerGroup>(e =>
        {
            e.ToTable("PartnerGroups", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.Code).IsUnique();
        });

        b.Entity<PaymentTerm>(e =>
        {
            e.ToTable("PaymentTerms", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.HasIndex(x => x.Code).IsUnique();
            e.HasMany(x => x.Installments).WithOne().HasForeignKey(x => x.PaymentTermId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<PaymentTermInstallment>(e =>
        {
            e.ToTable("PaymentTermInstallments", t => t.IsTemporal());
            e.Property(x => x.Percent).HasPrecision(9, 4);
            e.HasIndex(x => new { x.PaymentTermId, x.Sequence }).IsUnique();
        });

        b.Entity<PartnerLedgerEntry>(e =>
        {
            e.ToTable("LedgerEntries", t => t.HasTrigger(PartnerLedgerEntry.ImmutableTrigger));
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.Reference).HasMaxLength(100);
            e.HasIndex(x => x.EntryNumber).IsUnique();
            // A source step records its items once; mirrors of a cancellation are separate rows that point back.
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.Step, x.Sequence }).IsUnique().HasFilter("[ReversalOfEntryId] IS NULL");
            e.HasIndex(x => new { x.CompanyId, x.PartnerId, x.Role, x.IsOpen })
                .IncludeProperties(x => new { x.CurrencyCode, x.DueDate, x.Remaining, x.RemainingBase });
            e.HasIndex(x => new { x.CompanyId, x.Role, x.Date })
                .IncludeProperties(x => new { x.PartnerId, x.AccountId, x.ClosedOn, x.Amount, x.AmountBase });
            e.HasIndex(x => new { x.IsOpen, x.DueDate });
            e.HasIndex(x => x.ReversalOfEntryId).HasFilter("[ReversalOfEntryId] IS NOT NULL");
        });

        b.Entity<Settlement>(e =>
        {
            e.ToTable("Settlements", t => t.HasTrigger(Settlement.ImmutableTrigger));
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.UnapplyReason).HasMaxLength(500);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.Number).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.PartnerId, x.Role, x.Date });
            e.HasIndex(x => new { x.SourceType, x.SourceId }).HasFilter("[SourceId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.SettlementId).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<SettlementLine>(e =>
        {
            e.ToTable("SettlementLines", t => t.HasTrigger(LedgerSql.LinesTrigger));
            e.HasIndex(x => x.SettlementId);
            e.HasIndex(x => x.EntryId).IncludeProperties(x => new { x.SettlementId, x.Amount, x.AmountBase });
        });

        // Payment holds: a document's own (P11 three-way match) and the users' (IsManual). One active hold of each kind per source.
        b.Entity<PaymentHold>(e =>
        {
            e.ToTable("PaymentHolds");
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Reason).HasMaxLength(500);
            e.Property(x => x.ReleaseReason).HasMaxLength(500);
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.IsManual }).IsUnique().HasFilter("[ReleasedAt] IS NULL").HasDatabaseName("IX_PaymentHolds_Active");
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => x.PartnerId);
        });
    }
}

/// <summary>SQL of the migrations that the model cannot express: the subledger's guards (rule R2).</summary>
internal static class LedgerSql
{
    public const string LinesTrigger = "TR_SettlementLines_AppendOnly";

    /// <summary>Open items: only the remaining amount and the closing fields may change; nothing is ever deleted.</summary>
    public static string EntriesTrigger(string schema) =>
        $"""
         CREATE TRIGGER [{schema}].[{PartnerLedgerEntry.ImmutableTrigger}] ON [{schema}].[LedgerEntries]
         AFTER UPDATE, DELETE
         AS
         BEGIN
             IF EXISTS (SELECT 1 FROM deleted) AND NOT EXISTS (SELECT 1 FROM inserted)
                 THROW 50003, 'Partner ledger entries are never deleted: post a reversing document instead.', 1;
             IF UPDATE([EntryNumber]) OR UPDATE([CompanyId]) OR UPDATE([BranchId]) OR UPDATE([PartnerId]) OR UPDATE([Role]) OR UPDATE([Kind])
                OR UPDATE([AccountId]) OR UPDATE([SourceType]) OR UPDATE([SourceId]) OR UPDATE([SourceNumber]) OR UPDATE([Step]) OR UPDATE([Sequence])
                OR UPDATE([Date]) OR UPDATE([DocumentDate]) OR UPDATE([DueDate]) OR UPDATE([CurrencyCode]) OR UPDATE([ExchangeRate])
                OR UPDATE([Amount]) OR UPDATE([AmountBase]) OR UPDATE([ReversalOfEntryId])
                 THROW 50003, 'A partner ledger entry changes only through settlements.', 1;
         END
         """;

    /// <summary>Settlements: only the unapply fields may change; nothing is ever deleted.</summary>
    public static string SettlementsTrigger(string schema) =>
        $"""
         CREATE TRIGGER [{schema}].[{Settlement.ImmutableTrigger}] ON [{schema}].[Settlements]
         AFTER UPDATE, DELETE
         AS
         BEGIN
             IF EXISTS (SELECT 1 FROM deleted) AND NOT EXISTS (SELECT 1 FROM inserted)
                 THROW 50004, 'Settlements are never deleted: unapply them instead.', 1;
             IF UPDATE([Number]) OR UPDATE([CompanyId]) OR UPDATE([PartnerId]) OR UPDATE([Role]) OR UPDATE([CurrencyCode]) OR UPDATE([Date])
                OR UPDATE([Amount]) OR UPDATE([FxDifference]) OR UPDATE([JournalEntryId]) OR UPDATE([Kind])
                 THROW 50004, 'A settlement changes only when it is unapplied.', 1;
         END
         """;

    public static string LinesAppendOnly(string schema) =>
        $"""
         CREATE TRIGGER [{schema}].[{LinesTrigger}] ON [{schema}].[SettlementLines]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50005, 'Settlement lines are append-only.', 1;
         END
         """;
}

internal sealed class PartnersDesignTimeFactory : IDesignTimeDbContextFactory<PartnersDbContext>
{
    public PartnersDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new PartnersDbContext(DataRegistration.OptionsFor<PartnersDbContext>(cs, PartnersDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
