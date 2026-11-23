using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Core.Contracts;
using Makhazin.Modules.Treasury.Domain;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.ChangeTracking;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Treasury.Infrastructure;

/// <summary>
/// The tenant database's <c>tr</c> schema (P7): cash boxes and bank accounts with their users and cheque books, expense
/// categories, custodians and settings (temporal master data); vouchers, transfers and custody settlements (P3 documents);
/// cheques with their history, the custody subledger, bank statements and reconciliations.
/// </summary>
public sealed class TreasuryDbContext : TenantDbContext
{
    public const string SchemaName = "tr";

    public TreasuryDbContext(DbContextOptions<TreasuryDbContext> options, TenantDatabase database) : base(options, database)
    {
        // A soft-deleted draft keeps its lines (they go only when the recycle bin purges it, by the database cascade).
        ChangeTracker.CascadeDeleteTiming = CascadeTiming.Never;
        ChangeTracker.DeleteOrphansTiming = CascadeTiming.Never;
    }

    protected override string Schema => SchemaName;

    public DbSet<TreasuryAccount> Accounts => Set<TreasuryAccount>();
    public DbSet<TreasuryAccountUser> AccountUsers => Set<TreasuryAccountUser>();
    public DbSet<ChequeBook> ChequeBooks => Set<ChequeBook>();
    public DbSet<ExpenseCategory> ExpenseCategories => Set<ExpenseCategory>();
    public DbSet<Custodian> Custodians => Set<Custodian>();
    public DbSet<TreasurySettings> Settings => Set<TreasurySettings>();
    public DbSet<Voucher> Vouchers => Set<Voucher>();
    public DbSet<VoucherLine> VoucherLines => Set<VoucherLine>();
    public DbSet<VoucherAllocation> VoucherAllocations => Set<VoucherAllocation>();
    public DbSet<VoucherCheque> VoucherCheques => Set<VoucherCheque>();
    public DbSet<Transfer> Transfers => Set<Transfer>();
    public DbSet<TransferReceipt> TransferReceipts => Set<TransferReceipt>();
    public DbSet<CustodySettlement> CustodySettlements => Set<CustodySettlement>();
    public DbSet<CustodySettlementLine> CustodySettlementLines => Set<CustodySettlementLine>();
    public DbSet<IncomingCheque> IncomingCheques => Set<IncomingCheque>();
    public DbSet<OutgoingCheque> OutgoingCheques => Set<OutgoingCheque>();
    public DbSet<ChequeEvent> ChequeEvents => Set<ChequeEvent>();
    public DbSet<TreasuryMovement> Movements => Set<TreasuryMovement>();
    public DbSet<CustodyEntry> CustodyEntries => Set<CustodyEntry>();
    public DbSet<BankStatement> Statements => Set<BankStatement>();
    public DbSet<BankStatementLine> StatementLines => Set<BankStatementLine>();
    public DbSet<BankMatch> Matches => Set<BankMatch>();
    public DbSet<BankMatchLine> MatchLines => Set<BankMatchLine>();
    public DbSet<BankReconciliation> Reconciliations => Set<BankReconciliation>();
    public DbSet<BankReconciliationItem> ReconciliationItems => Set<BankReconciliationItem>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.HasSequence<long>("AccountCodes", SchemaName).StartsAt(1).IncrementsBy(1);
        b.HasSequence<long>("CustodianCodes", SchemaName).StartsAt(1).IncrementsBy(1);

        b.Entity<TreasuryAccount>(e =>
        {
            e.ToTable("Accounts", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.BankName).HasMaxLength(200);
            e.Property(x => x.BankBranch).HasMaxLength(200);
            e.Property(x => x.AccountNumber).HasMaxLength(50);
            e.Property(x => x.Iban).HasMaxLength(34);
            e.Property(x => x.SwiftCode).HasMaxLength(11);
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
            // One treasury account per ledger account: the cash and bank book is the account's ledger.
            e.HasIndex(x => new { x.CompanyId, x.GlAccountId }).IsUnique().HasFilter("[DeletedAt] IS NULL");
            e.HasIndex(x => x.BranchId);
            e.HasMany(x => x.Users).WithOne().HasForeignKey(x => x.AccountId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<TreasuryAccountUser>(e =>
        {
            e.ToTable("AccountUsers", t => t.IsTemporal());
            e.Property(x => x.PaymentLimit).HasPrecision(19, 4);
            e.HasIndex(x => new { x.AccountId, x.UserId }).IsUnique();
            e.HasIndex(x => x.UserId);
        });

        b.Entity<ChequeBook>(e =>
        {
            e.ToTable("ChequeBooks", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.Ignore(x => x.Remaining);
            e.HasIndex(x => new { x.BankAccountId, x.Code }).IsUnique();
        });

        b.Entity<ExpenseCategory>(e =>
        {
            e.ToTable("ExpenseCategories", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => new { x.CompanyId, x.Code }).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<Custodian>(e =>
        {
            e.ToTable("Custodians", t => t.IsTemporal());
            e.Property(x => x.Code).HasMaxLength(30);
            e.Property(x => x.NameAr).HasMaxLength(200);
            e.Property(x => x.NameEn).HasMaxLength(200);
            e.Property(x => x.JobTitle).HasMaxLength(100);
            e.Property(x => x.Phone).HasMaxLength(30);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.Code).IsUnique().HasFilter("[DeletedAt] IS NULL");
        });

        b.Entity<TreasurySettings>(e =>
        {
            e.ToTable("Settings", t => t.IsTemporal());
            e.HasIndex(x => x.CompanyId).IsUnique();
        });

        b.Entity<Voucher>(e =>
        {
            e.ToTable("Vouchers");
            e.ConfigureDocument();
            e.Property(x => x.AccountCurrencyCode).HasMaxLength(3);
            e.Property(x => x.AccountRate).HasPrecision(18, 8);
            e.Property(x => x.PartyName).HasMaxLength(200);
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Ignore(x => x.Direction);
            e.HasIndex(x => x.TreasuryAccountId);
            e.HasIndex(x => new { x.SourceType, x.SourceId }).HasFilter("[SourceId] IS NOT NULL");
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Cheques).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<VoucherLine>(e =>
        {
            e.ToTable("VoucherLines");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Ignore(x => x.Total);
            e.HasIndex(x => x.PartnerId).HasFilter("[PartnerId] IS NOT NULL");
            e.HasIndex(x => x.CustodianId).HasFilter("[CustodianId] IS NOT NULL");
            e.HasMany(x => x.Allocations).WithOne().HasForeignKey(x => x.LineId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<VoucherAllocation>(e =>
        {
            e.ToTable("VoucherAllocations");
            e.Property(x => x.EntryNumber).HasMaxLength(60);
            e.HasIndex(x => x.DocumentId);
            e.HasIndex(x => x.EntryId);
        });

        b.Entity<VoucherCheque>(e =>
        {
            e.ToTable("VoucherCheques");
            e.Property(x => x.Number).HasMaxLength(30);
            e.Property(x => x.BankName).HasMaxLength(200);
            e.Property(x => x.Drawer).HasMaxLength(200);
            e.Property(x => x.Payee).HasMaxLength(200);
            e.Property(x => x.Endorsement).HasMaxLength(300);
            e.Property(x => x.Notes).HasMaxLength(300);
        });

        b.Entity<Transfer>(e =>
        {
            e.ToTable("Transfers");
            e.ConfigureDocument();
            e.Property(x => x.ToCurrencyCode).HasMaxLength(3);
            e.Property(x => x.ToRate).HasPrecision(18, 8);
            e.Property(x => x.Description).HasMaxLength(500);
            e.HasIndex(x => x.FromAccountId);
            e.HasIndex(x => x.ToAccountId);
        });

        b.Entity<TransferReceipt>(e =>
        {
            e.ToTable("TransferReceipts");
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.TransferId).IsUnique();
        });

        b.Entity<CustodySettlement>(e =>
        {
            e.ToTable("CustodySettlements");
            e.ConfigureDocument();
            e.Property(x => x.Description).HasMaxLength(500);
            e.HasIndex(x => x.CustodianId);
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.DocumentId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<CustodySettlementLine>(e =>
        {
            e.ToTable("CustodySettlementLines");
            e.Property(x => x.Description).HasMaxLength(300);
            e.Property(x => x.SupplierName).HasMaxLength(200);
            e.Property(x => x.InvoiceNumber).HasMaxLength(60);
            e.Ignore(x => x.Total);
        });

        b.Entity<IncomingCheque>(e =>
        {
            e.ToTable("IncomingCheques");
            e.Property(x => x.Number).HasMaxLength(30);
            e.Property(x => x.BankName).HasMaxLength(200);
            e.Property(x => x.Drawer).HasMaxLength(200);
            e.Property(x => x.Endorsement).HasMaxLength(300);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.BounceReason).HasMaxLength(500);
            e.Property(x => x.Notes).HasMaxLength(500);
            e.HasIndex(x => x.Number);
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => new { x.CompanyId, x.Status, x.DueDate });
            e.HasIndex(x => x.HoldingAccountId);
            e.HasIndex(x => x.DepositAccountId).HasFilter("[DepositAccountId] IS NOT NULL");
        });

        b.Entity<OutgoingCheque>(e =>
        {
            e.ToTable("OutgoingCheques");
            e.Property(x => x.Number).HasMaxLength(30);
            e.Property(x => x.Payee).HasMaxLength(200);
            e.Property(x => x.Endorsement).HasMaxLength(300);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.CancelReason).HasMaxLength(500);
            e.Property(x => x.Notes).HasMaxLength(500);
            // A leaf of a bank account is used once, cancelled or not.
            e.HasIndex(x => new { x.BankAccountId, x.Number }).IsUnique();
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => new { x.CompanyId, x.Status, x.DueDate });
        });

        b.Entity<ChequeEvent>(e =>
        {
            e.ToTable("ChequeEvents", t => t.HasTrigger(ChequeEvent.AppendOnlyTrigger));
            e.Property(x => x.FromStatus).HasMaxLength(40);
            e.Property(x => x.ToStatus).HasMaxLength(40);
            e.Property(x => x.Reason).HasMaxLength(500);
            e.HasIndex(x => x.ChequeId);
        });

        b.Entity<TreasuryMovement>(e =>
        {
            e.ToTable("Movements");
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Step).HasMaxLength(40);
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.Description).HasMaxLength(300);
            e.HasIndex(x => new { x.SourceType, x.SourceId });
            e.HasIndex(x => new { x.AccountId, x.Date });
        });

        b.Entity<CustodyEntry>(e =>
        {
            e.ToTable("CustodyEntries", t => t.HasTrigger(CustodyEntry.AppendOnlyTrigger));
            e.Property(x => x.CurrencyCode).HasMaxLength(3);
            e.Property(x => x.ExchangeRate).HasPrecision(18, 8);
            e.Property(x => x.SourceType).HasMaxLength(60);
            e.Property(x => x.SourceNumber).HasMaxLength(60);
            e.Property(x => x.Description).HasMaxLength(300);
            e.HasIndex(x => new { x.CompanyId, x.CustodianId, x.CurrencyCode, x.Date }).IncludeProperties(x => new { x.Amount, x.AmountBase });
            e.HasIndex(x => new { x.SourceType, x.SourceId });
        });

        b.Entity<BankStatement>(e =>
        {
            e.ToTable("Statements");
            e.Property(x => x.Reference).HasMaxLength(100);
            e.Property(x => x.FileName).HasMaxLength(255);
            e.HasIndex(x => new { x.BankAccountId, x.ToDate });
        });

        b.Entity<BankStatementLine>(e =>
        {
            e.ToTable("StatementLines");
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.Reference).HasMaxLength(100);
            e.HasIndex(x => new { x.BankAccountId, x.Date });
            e.HasIndex(x => x.StatementId);
            e.HasIndex(x => x.MatchId).HasFilter("[MatchId] IS NOT NULL");
        });

        b.Entity<BankMatch>(e =>
        {
            e.ToTable("Matches");
            e.Property(x => x.Rule).HasMaxLength(40);
            e.HasIndex(x => new { x.BankAccountId, x.ReconciliationId });
            e.HasMany(x => x.Lines).WithOne().HasForeignKey(x => x.MatchId).OnDelete(DeleteBehavior.Cascade);
        });

        b.Entity<BankMatchLine>(e =>
        {
            e.ToTable("MatchLines");
            // A statement line and a ledger line are each matched once.
            e.HasIndex(x => x.StatementLineId).IsUnique().HasFilter("[StatementLineId] IS NOT NULL");
            e.HasIndex(x => x.LedgerLineId).IsUnique().HasFilter("[LedgerLineId] IS NOT NULL");
            e.HasIndex(x => x.BankAccountId);
        });

        b.Entity<BankReconciliation>(e =>
        {
            e.ToTable("Reconciliations");
            e.Property(x => x.Notes).HasMaxLength(1000);
            e.HasIndex(x => new { x.BankAccountId, x.Date });
            // One open reconciliation per bank account at a time.
            e.HasIndex(x => x.BankAccountId).IsUnique().HasFilter("[Status] = N'Open'").HasDatabaseName("IX_Reconciliations_OneOpen");
        });

        b.Entity<BankReconciliationItem>(e =>
        {
            e.ToTable("ReconciliationItems");
            e.Property(x => x.Description).HasMaxLength(500);
            e.Property(x => x.Reference).HasMaxLength(100);
            e.HasIndex(x => x.ReconciliationId);
        });
    }
}

/// <summary>SQL of the migrations that the model cannot express: append-only history tables (rule R2).</summary>
internal static class TreasurySql
{
    public static string AppendOnly(string schema, string table, string trigger) =>
        $"""
         CREATE TRIGGER [{schema}].[{trigger}] ON [{schema}].[{table}]
         INSTEAD OF UPDATE, DELETE
         AS
         BEGIN
             THROW 50006, '{table} are append-only: post a reversing document instead.', 1;
         END
         """;
}

internal sealed class TreasuryDesignTimeFactory : IDesignTimeDbContextFactory<TreasuryDbContext>
{
    public TreasuryDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new TreasuryDbContext(DataRegistration.OptionsFor<TreasuryDbContext>(cs, TreasuryDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
