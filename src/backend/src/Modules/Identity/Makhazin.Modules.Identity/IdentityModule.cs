using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Identity.Application;
using Makhazin.Modules.Identity.Contracts;
using Makhazin.Modules.Identity.Domain;
using Makhazin.Modules.Identity.Infrastructure;
using Makhazin.Modules.Workspace.Contracts;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Microsoft.IdentityModel.Tokens;

namespace Makhazin.Modules.Identity;

/// <summary>P2: accounts, sign-in with 2FA, sessions, invitations, roles, permissions and data scope.</summary>
public sealed class IdentityModule : IModule
{
    public const string Users = "identity.users";
    public const string Roles = "identity.roles";

    public ModuleInfo Info { get; } = new(ModuleKeys.Identity, "المستخدمون والصلاحيات", "Users and permissions", IsSystem: true);

    public void Register(IServiceCollection services, IConfiguration configuration)
    {
        services.AddCatalogDbContext<IdentityDbContext>(IdentityDbContext.SchemaName, order: 20);
        services.AddTenantDbContext<AccessDbContext>(AccessDbContext.SchemaName, order: 30);

        services.AddIdentityCore<User>(o =>
            {
                o.User.RequireUniqueEmail = true;
                o.Password.RequiredLength = 10;
                o.Password.RequireDigit = true;
                o.Password.RequireUppercase = false;
                o.Password.RequireLowercase = false;
                o.Password.RequireNonAlphanumeric = false;
                o.Password.RequiredUniqueChars = 4;
                o.Lockout.MaxFailedAccessAttempts = 5;
                o.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
                o.Lockout.AllowedForNewUsers = true;
            })
            .AddEntityFrameworkStores<IdentityDbContext>()
            .AddDefaultTokenProviders();
        services.Configure<DataProtectionTokenProviderOptions>(o => o.TokenLifespan = TimeSpan.FromHours(2));

        services.Configure<JwtOptions>(configuration.GetSection("Jwt"));
        services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer();
        services.AddSingleton<IConfigureOptions<JwtBearerOptions>, ConfigureJwtBearer>();

        services.AddSingleton<SessionGuard>();
        services.AddSingleton<PermissionVersions>();
        services.AddScoped<TokenService>();
        services.AddScoped<ITokenIssuer>(sp => sp.GetRequiredService<TokenService>());
        services.AddScoped<LoginService>();
        services.AddScoped<MemberService>();
        services.AddScoped<RoleService>();
        services.AddScoped<IUserAccounts, UserAccounts>();
        services.AddScoped<ITenantMemberships, TenantMemberships>();
        services.AddScoped<IPermissionChecker, PermissionChecker>();
        services.AddScoped<IDataScopeProvider, DataScopeProvider>();
        services.AddScoped<ITenantUserDirectory, TenantUserDirectory>();
        services.AddScoped<ITenantSeeder, AccessSeeder>();
        services.AddScoped<PlatformAdminSeeder>();
        services.AddListSource<MembersList>();
        services.AddSearchProvider<MembersSearch>();

        services.AddPermissions(
            new PermissionResource(Users, ModuleKeys.Identity, "الإعدادات", "Settings", "المستخدمون", "Users",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export]),
            new PermissionResource(Roles, ModuleKeys.Identity, "الإعدادات", "Settings", "الأدوار والصلاحيات", "Roles and permissions",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]));
        services.AddSensitivePermissions(
            new SensitivePermission(Permissions.Sensitive.ViewCost, ModuleKeys.Identity, "رؤية التكلفة", "View cost"),
            new SensitivePermission(Permissions.Sensitive.EditPrice, ModuleKeys.Identity, "تعديل السعر", "Edit price"),
            new SensitivePermission(Permissions.Sensitive.DiscountAboveLimit, ModuleKeys.Identity, "خصم فوق النسبة المسموحة", "Discount above the role's limit"),
            new SensitivePermission(Permissions.Sensitive.SellNegativeStock, ModuleKeys.Identity, "البيع بالسالب", "Sell into negative stock"),
            new SensitivePermission(Permissions.Sensitive.ExceedCreditLimit, ModuleKeys.Identity, "تجاوز حد الائتمان", "Exceed credit limit"),
            new SensitivePermission(Permissions.Sensitive.PostClosedPeriod, ModuleKeys.Identity, "الترحيل في فترة مقفولة", "Post into a closed period"));
        services.AddDefaultRoleGrants(SystemRoles.Accountant, Permissions.Sensitive.ViewCost);
    }

    /// <summary>JWT bearer from <see cref="JwtOptions"/>; every token is checked against its live session.</summary>
    private sealed class ConfigureJwtBearer(IOptions<JwtOptions> jwt) : IConfigureNamedOptions<JwtBearerOptions>
    {
        public void Configure(string? name, JwtBearerOptions options)
        {
            var o = jwt.Value;
            if (o.SigningKey.Length < 32)
            {
                throw new InvalidOperationException(
                    "Jwt:SigningKey is missing or shorter than 32 characters. Set it with: " +
                    "dotnet user-secrets set Jwt:SigningKey \"<random 48+ characters>\" --project src/Makhazin.Api");
            }

            options.MapInboundClaims = false;
            options.TokenValidationParameters = new TokenValidationParameters
            {
                ValidIssuer = o.Issuer,
                ValidAudience = o.Audience,
                IssuerSigningKey = o.Key(),
                ValidateIssuerSigningKey = true,
                ValidateLifetime = true,
                ClockSkew = TimeSpan.FromSeconds(30),
                NameClaimType = MakhazinClaims.Name,
            };
            options.Events = new JwtBearerEvents
            {
                // SignalR sends the token in the query string (P4 notification hub).
                OnMessageReceived = context =>
                {
                    var token = context.Request.Query["access_token"];
                    if (!string.IsNullOrEmpty(token) && context.HttpContext.Request.Path.StartsWithSegments("/hubs"))
                    {
                        context.Token = token;
                    }

                    return Task.CompletedTask;
                },
                OnTokenValidated = async context =>
                {
                    var principal = context.Principal!;
                    if (!Guid.TryParse(principal.FindFirst(MakhazinClaims.Session)?.Value, out var sid)
                        || !Guid.TryParse(principal.FindFirst(MakhazinClaims.UserId)?.Value, out var uid))
                    {
                        context.Fail(IdentityErrorCodes.SessionRevoked);
                        return;
                    }

                    Guid? tid = Guid.TryParse(principal.FindFirst(MakhazinClaims.Tenant)?.Value, out var t) ? t : null;
                    var guard = context.HttpContext.RequestServices.GetRequiredService<SessionGuard>();
                    if (!await guard.IsValidAsync(sid, uid, tid, context.HttpContext.RequestAborted))
                    {
                        context.Fail(IdentityErrorCodes.SessionRevoked);
                    }
                },
            };
        }

        public void Configure(JwtBearerOptions options) => Configure(Options.DefaultName, options);
    }
}

/// <summary>The <c>seed-platform-admin</c> command: creates (or resets) a platform administrator with a one-time password.</summary>
public sealed class PlatformAdminSeeder(UserManager<User> users, TimeProvider time)
{
    public async Task<(bool Created, string TemporaryPassword)> SeedAsync(string email, string name, bool reset)
    {
        var password = $"Mk{Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(6))}9";
        var user = await users.FindByEmailAsync(email);
        if (user is null)
        {
            user = new User
            {
                UserName = email,
                Email = email,
                EmailConfirmed = true,
                DisplayName = name,
                IsPlatformAdmin = true,
                MustChangePassword = true,
                CreatedAt = time.GetUtcNow(),
            };
            IdentityResults.ThrowIfFailed(await users.CreateAsync(user, password));
            return (true, password);
        }

        if (!reset)
        {
            throw new InvalidOperationException($"{email} already exists. Use --reset to give it a new temporary password.");
        }

        user.IsPlatformAdmin = true;
        user.MustChangePassword = true;
        user.Status = UserStatus.Active;
        IdentityResults.ThrowIfFailed(await users.RemovePasswordAsync(user));
        IdentityResults.ThrowIfFailed(await users.AddPasswordAsync(user, password));
        await users.SetLockoutEndDateAsync(user, null);
        await users.UpdateSecurityStampAsync(user);
        return (false, password);
    }
}
