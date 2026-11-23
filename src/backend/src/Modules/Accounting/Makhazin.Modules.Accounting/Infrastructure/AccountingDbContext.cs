using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Accounting.Domain;
using Makhazin.Modules.Core.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Accounting.Infrastructure;

/// <summary>
/// The tenant database's <c>gl</c> schema (P5): chart of accounts, dimensions, currencies and rates, posting
/// setup, fiscal years, the append-only ledger, manual and recurring journals, and FX revaluations.
/// Master data and configuration are temporal tables.
/// </summary>
public sealed class AccountingDbContext(DbContextOptions<AccountingDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "gl";
    public const string EntriesTrigger = "TR_JournalEntries_AppendOnly";
    public const string LinesTrigger = "TR_JournalLines_AppendOnly";

    protected override string Schema => SchemaName;

    public DbSet<Account> Accounts => Set<Account>();
    public DbSet<Dimension> Dimensions => Set<Dimension>();
    public DbSet<DimensionValue> DimensionValues => Set<DimensionValue>();
    public DbSet<Currency> Currencies => Set<Currency>();
    public DbSet<ExchangeRate> ExchangeRates => Set<ExchangeRate>();
    public DbSet<PostingSetupRule> PostingSetupRules => Set<PostingSetupRule>();
    public DbSet<FiscalYear> FiscalYears => Set<FiscalYear>();
    public DbSet<FiscalPeriod> FiscalPeriods => Set<FiscalPeriod>();
    public DbSet<JournalEntry> JournalEntries => Set<JournalEntry>();
    public DbSet<JournalLine> JournalLines => Set<JournalLine>();
    public DbSet<ManualJournal> ManualJournals => Set<ManualJournal>();
    public DbSet<ManualJournalLine> ManualJournalLines => Set<ManualJournalLine>();
    public DbSet<RecurringEntry> RecurringEntries => Set<RecurringEntry>();
    public DbSet<RecurringEntryLine> RecurringEntryLines => Set<RecurringEntryLine>();
    public DbSet<ScheduledReversal> ScheduledReversals => Set<ScheduledReversal>();
    public DbSet<FxRevaluationRun> FxRevaluationRuns => Set<FxRevaluationRun>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.HasSequence<long>("EntryNumbers", SchemaName).StartsAt(1).IncrementsBy(1);

        b.Entity<Account>(e =>
        {
            e.ToTable("Accounts", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.SystemRole).HasMaxLength(60);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.ParentId);
        });

        b.Entity<Dimension>(e =>
        {
            e.ToTable("Dimensions", t => t.IsTemporal());
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.HasIndex(x => x.Kind).IsUnique();
        });

        b.Entity<DimensionValue>(e =>
        {
            e.ToTable("DimensionValues", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.HasIndex(x => new { x.Kind, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => new { x.Kind, x.ExternalId });
        });

        b.Entity<Currency>(e =>
        {
            e.ToTable("Currencies", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(3);
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.Property(x => x.Symbol).HasMaxLength(10);
            e.HasIndex(x => x.Code).IsUnique();
        });

        b.Entity<ExchangeRate>(e =>
        {
            e.ToTable("ExchangeRates", t => t.IsTemporal());
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Rate).HasPrecision(18, 8);
            e.HasIndex(x => new { x.CompanyId, x.CurrencyCode, x.Date }).IsUnique();
        });

        b.Entity<PostingSetupRule>(e =>
        {
            e.ToTable("PostingSetupRules", t => t.IsTemporal());
            e.Property(x => x.Purpose).HasMaxLength(60);
            // NULL item or partner group means "any": the default rule must be unique too, so no IS NOT NULL filter.
            e.HasIndex(x => new { x.CompanyId, x.Purpose, x.ItemGroupId, x.PartnerGroupId }).IsUnique().HasFilter(null);
            e.HasIndex(x => x.AccountId);
        });

        b.Entity<FiscalYear>(e =>
        {
            e.ToTable("FiscalYears", t => t.IsTemporal());
            e.Property(x => x.Name).HasMaxLength(20);
            e.HasIndex(x => new { x.CompanyId, x.StartDate }).IsUnique();
            e.HasMany(x => x.Periods).WithOne().HasForeignKey(x => x.FiscalYearId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<FiscalPeriod>(e =>
        {
            e.ToTable("FiscalPeriods", t => t.IsTemporal());
            e.HasIndex(x => new { x.CompanyId, x.StartDate }).IsUnique();
            e.HasIndex(x => new { x.FiscalYearId, x.Number }).IsUnique();
        });

        b.Entity<JournalEntry>(e =>
        {
            e.ToTable("JournalEntries", t => t.HasTrigger(EntriesTrigger));
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.Reference).HasMaxLength(100);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.HasIndex(x => x.EntryNumber).IsUnique();
            e.HasIndex(x => new { x.CompanyId, x.Date, x.EntryNumber });
            // A source posts each step once; reversals are separate entries that point back.
            e.HasIndex(x => new { x.SourceType, x.SourceId, x.Step }).IsUnique().HasFilter("[ReversalOfEntryId] IS NULL");
            e.HasIndex(x => x.ReversalOfEntryId);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.EntryId).OnDelete(DeleteBehavior.NoAction);
        });

        b.Entity<JournalLine>(e =>
        {
            e.ToTable("JournalLines", t => t.HasTrigger(LinesTrigger));
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.Reference).HasMaxLength(100);
            // The report index: every ledger, balance and statement query is a range on it (PHASES P5 requirement 6).
            e.HasIndex(x => new { x.CompanyId, x.AccountId, x.Date })
                .IncludeProperties(x => new { x.BranchId, x.CostCenterId, x.Kind, x.CurrencyCode, x.Debit, x.Credit, x.DebitBase, x.CreditBase });
            e.HasIndex(x => new { x.EntryId, x.LineNo });
            e.HasIndex(x => new { x.CompanyId, x.PartnerId }).HasFilter("[PartnerId] IS NOT NULL");
        });

        b.Entity<ManualJournal>(e =>
        {
            e.ToTable("ManualJournals");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasIndex(x => x.RecurringEntryId);
            e.HasIndex(x => x.AutoReversalOfId);
        });

        b.Entity<ManualJournalLine>(e =>
        {
            e.ToTable("ManualJournalLines");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.OwnsMany(x => x.CostCenterSplit, s => s.ToJson());
        });

        b.Entity<RecurringEntry>(e =>
        {
            e.ToTable("RecurringEntries", t => t.IsTemporal());
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.LastError).HasMaxLength(1000);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.RecurringEntryId).OnDelete(DeleteBehavior.Cascade);
            e.HasIndex(x => new { x.IsActive, x.NextRunDate });
        });

        b.Entity<RecurringEntryLine>(e =>
        {
            e.ToTable("RecurringEntryLines", t => t.IsTemporal());
            e.Property(x => x.Description).HasMaxLength(300);
        });

        b.Entity<ScheduledReversal>(e =>
        {
            e.ToTable("ScheduledReversals");
            e.Property(x => x.LastError).HasMaxLength(1000);
            e.HasIndex(x => x.JournalId).IsUnique();
            e.HasIndex(x => new { x.Status, x.ReverseOn });
        });

        b.Entity<FxRevaluationRun>(e =>
        {
            e.ToTable("FxRevaluationRuns");
            e.HasIndex(x => new { x.CompanyId, x.AsOfDate }).IsUnique().HasFilter("[Status] = 'Posted'");
        });
    }
}

/// <summary>SQL of the migrations that the model cannot express.</summary>
internal static class LedgerSql
{
    /// <summary>Makes a ledger table append-only: every UPDATE or DELETE fails, whoever runs it (rule R2).</summary>
    public static string AppendOnlyTrigger(string schema, string table, string trigger) =>
        $"""
         CREATE TRIGGER [{schema}].[{trigger}] ON [{schema}].[{table}]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50002, 'The general ledger is append-only: post a reversing entry instead.', 1;
         END
         """;
}

internal sealed class AccountingDesignTimeFactory : IDesignTimeDbContextFactory<AccountingDbContext>
{
    public AccountingDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new AccountingDbContext(DataRegistration.OptionsFor<AccountingDbContext>(cs, AccountingDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
