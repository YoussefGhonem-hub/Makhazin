using Makhazin.BuildingBlocks.Data;
using Makhazin.Modules.Identity.Domain;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Identity.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace Makhazin.Modules.Identity.Infrastructure;

/// <summary>Global accounts (catalog database, <c>identity</c> schema), on ASP.NET Core Identity's user store.</summary>
public sealed class IdentityDbContext : IdentityUserContext<User, Guid, IdentityUserClaim<Guid>, IdentityUserLogin<Guid>, IdentityUserToken<Guid>>
{
    public const string SchemaName = "identity";

    public IdentityDbContext(DbContextOptions<IdentityDbContext> options, CatalogDatabase database) : base(options) => database.Register(this);

    public DbSet<Membership> Memberships => Set<Membership>();
    public DbSet<Session> Sessions => Set<Session>();
    public DbSet<RefreshToken> RefreshTokens => Set<RefreshToken>();
    public DbSet<Invitation> Invitations => Set<Invitation>();

    protected override void ConfigureConventions(ModelConfigurationBuilder builder) => builder.ApplyMakhazinConventions();

    protected override void OnModelCreating(ModelBuilder b)
    {
        base.OnModelCreating(b);
        b.HasDefaultSchema(SchemaName);

        b.Entity<User>(e =>
        {
            e.ToTable("Users");
            e.Property(x => x.DisplayName).HasMaxLength(120);
            e.Property(x => x.Locale).HasMaxLength(5);
            e.Property(x => x.PhoneNumber).HasMaxLength(20);
            e.HasIndex(x => x.PhoneNumber).IsUnique().HasFilter("[PhoneNumber] IS NOT NULL");
            e.PrimitiveCollection(x => x.PlatformRoles);
            e.Ignore(x => x.IsPlatformStaff);
            e.Ignore(x => x.EffectivePlatformRoles);
        });
        b.Entity<IdentityUserClaim<Guid>>().ToTable("UserClaims");
        b.Entity<IdentityUserLogin<Guid>>().ToTable("UserLogins");
        b.Entity<IdentityUserToken<Guid>>().ToTable("UserTokens");

        b.Entity<Membership>(e =>
        {
            e.HasIndex(x => new { x.UserId, x.TenantId }).IsUnique();
            e.HasIndex(x => x.TenantId);
        });

        b.Entity<Session>(e =>
        {
            e.HasIndex(x => x.UserId);
            e.HasIndex(x => new { x.TenantId, x.LastSeenAt });
            e.Property(x => x.RevokedReason).HasMaxLength(100);
            e.Property(x => x.DeviceName).HasMaxLength(100);
            e.Property(x => x.UserAgent).HasMaxLength(512);
            e.Property(x => x.IpAddress).HasMaxLength(64);
            e.HasIndex(x => x.TrustedDeviceId).HasFilter("[TrustedDeviceId] IS NOT NULL");
        });

        b.Entity<RefreshToken>(e =>
        {
            e.Property(x => x.TokenHash).HasMaxLength(64);
            e.HasIndex(x => x.TokenHash).IsUnique();
            e.HasIndex(x => x.SessionId);
        });

        b.Entity<Invitation>(e =>
        {
            e.Property(x => x.Email).HasMaxLength(256);
            e.Property(x => x.DisplayName).HasMaxLength(120);
            e.Property(x => x.TokenHash).HasMaxLength(64);
            e.HasIndex(x => x.TokenHash).IsUnique();
            e.HasIndex(x => new { x.TenantId, x.Email });
            e.PrimitiveCollection(x => x.RoleIds);
            e.PrimitiveCollection(x => x.BranchIds);
        });

        b.MapSharedTables(CatalogDbContext.PlatformSchema, ownsSharedTables: false, mapOutbox: false);
        b.ApplyEntityConventions();
    }
}

/// <summary>Roles, permissions and data scope (tenant database, <c>access</c> schema).</summary>
public sealed class AccessDbContext(DbContextOptions<AccessDbContext> options, TenantDatabase database) : TenantDbContext(options, database)
{
    public const string SchemaName = "access";

    protected override string Schema => SchemaName;

    public DbSet<Role> Roles => Set<Role>();
    public DbSet<RolePermission> RolePermissions => Set<RolePermission>();
    public DbSet<RoleAssignment> RoleAssignments => Set<RoleAssignment>();
    public DbSet<UserScope> UserScopes => Set<UserScope>();
    public DbSet<TenantUser> Users => Set<TenantUser>();
    public DbSet<KnownPermission> KnownPermissions => Set<KnownPermission>();
    public DbSet<RoleLimit> RoleLimits => Set<RoleLimit>();
    public DbSet<RoleConflictRule> ConflictRules => Set<RoleConflictRule>();
    public DbSet<TrustedDevice> TrustedDevices => Set<TrustedDevice>();
    public DbSet<AccessSettings> Settings => Set<AccessSettings>();
    public DbSet<KnownRoleGrant> KnownRoleGrants => Set<KnownRoleGrant>();

    protected override void ConfigureModel(ModelBuilder b)
    {
        b.Entity<Role>(e =>
        {
            e.Property(x => x.Key).HasMaxLength(50);
            e.HasIndex(x => x.Key).IsUnique().HasFilter("[Key] IS NOT NULL");
            e.Property(x => x.NameAr).HasMaxLength(100);
            e.Property(x => x.NameEn).HasMaxLength(100);
            e.Property(x => x.DescriptionAr).HasMaxLength(500);
            e.Property(x => x.DescriptionEn).HasMaxLength(500);
            e.Property(x => x.ModuleKey).HasMaxLength(40);
            e.Ignore(x => x.MaxDiscountPercent);
            e.Ignore(x => x.IsAccountOwner);
            e.HasMany(x => x.Permissions).WithOne().HasForeignKey(x => x.RoleId).OnDelete(DeleteBehavior.Cascade);
            e.HasMany(x => x.Limits).WithOne().HasForeignKey(x => x.RoleId).OnDelete(DeleteBehavior.Cascade);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<RoleLimit>(e =>
        {
            e.HasKey(x => new { x.RoleId, x.Kind });
            e.Property(x => x.Kind).HasMaxLength(30);
            e.Property(x => x.Amount).HasPrecision(19, 4);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<RoleConflictRule>(e =>
        {
            e.Property(x => x.Key).HasMaxLength(50);
            e.HasIndex(x => x.Key).IsUnique().HasFilter("[Key] IS NOT NULL");
            e.Property(x => x.PermissionA).HasMaxLength(100);
            e.Property(x => x.PermissionB).HasMaxLength(100);
            e.Property(x => x.NameAr).HasMaxLength(150);
            e.Property(x => x.NameEn).HasMaxLength(150);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<TrustedDevice>(e =>
        {
            e.Property(x => x.Name).HasMaxLength(100);
            e.Property(x => x.KeyHash).HasMaxLength(64);
            e.HasIndex(x => x.KeyHash).IsUnique();
            e.HasIndex(x => x.BranchId);
            e.Ignore(x => x.IsActive);
        });

        b.Entity<AccessSettings>(e =>
        {
            e.HasKey(x => x.Id);
            e.Property(x => x.Id).ValueGeneratedNever();
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<KnownRoleGrant>(e =>
        {
            e.HasKey(x => new { x.RoleKey, x.PermissionKey });
            e.Property(x => x.RoleKey).HasMaxLength(50);
            e.Property(x => x.PermissionKey).HasMaxLength(100);
        });

        b.Entity<RolePermission>(e =>
        {
            e.HasKey(x => new { x.RoleId, x.PermissionKey });
            e.Property(x => x.PermissionKey).HasMaxLength(100);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<RoleAssignment>(e =>
        {
            e.HasKey(x => new { x.UserId, x.RoleId });
            e.HasOne<Role>().WithMany().HasForeignKey(x => x.RoleId).OnDelete(DeleteBehavior.Restrict);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<UserScope>(e =>
        {
            e.HasKey(x => x.UserId);
            e.PrimitiveCollection(x => x.BranchIds);
            e.ToTable(t => t.IsTemporal());
        });

        b.Entity<TenantUser>(e =>
        {
            e.HasKey(x => x.UserId);
            e.Property(x => x.DisplayName).HasMaxLength(120);
            e.Property(x => x.Email).HasMaxLength(256);
            e.Property(x => x.Phone).HasMaxLength(20);
            e.Property(x => x.Kind).HasMaxLength(40);
        });

        b.Entity<KnownPermission>(e =>
        {
            e.HasKey(x => x.PermissionKey);
            e.Property(x => x.PermissionKey).HasMaxLength(100);
        });
    }
}

internal sealed class IdentityDesignTimeFactory : IDesignTimeDbContextFactory<IdentityDbContext>
{
    public IdentityDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Platform;Trusted_Connection=True;TrustServerCertificate=True";
        return new IdentityDbContext(DataRegistration.OptionsFor<IdentityDbContext>(cs, IdentityDbContext.SchemaName), new CatalogDatabase(cs));
    }
}

internal sealed class AccessDesignTimeFactory : IDesignTimeDbContextFactory<AccessDbContext>
{
    public AccessDbContext CreateDbContext(string[] args)
    {
        var cs = Environment.GetEnvironmentVariable("MAKHAZIN_DESIGN_CS")
                 ?? "Server=.;Database=Makhazin_Design_Tenant;Trusted_Connection=True;TrustServerCertificate=True";
        return new AccessDbContext(DataRegistration.OptionsFor<AccessDbContext>(cs, AccessDbContext.SchemaName), TenantDatabase.ForConnectionString(cs));
    }
}
