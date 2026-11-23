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

    /// <summary>Giving or taking the Account Owner role (owner-only).</summary>
    public const string Owners = "identity.owners";

    /// <summary>The "who has what" report (SPEC §4.1 المراجعة).</summary>
    public const string AccessReview = "identity.accessReview";

    /// <summary>The tenant's security settings: idle sign-out.</summary>
    public const string Security = "identity.security";

    /// <summary>Trusted devices of the branches (the cashier device restriction).</summary>
    public const string Devices = "identity.devices";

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
        services.AddSingleton<TenantSecuritySettings>();
        services.AddScoped<TokenService>();
        services.AddScoped<ITokenIssuer>(sp => sp.GetRequiredService<TokenService>());
        services.AddScoped<LoginService>();
        services.AddScoped<MemberService>();
        services.AddScoped<RoleService>();
        services.AddScoped<ConflictRuleService>();
        services.AddScoped<SecuritySettingsService>();
        services.AddScoped<AccessReviewService>();
        services.AddScoped<TrustedDeviceService>();
        services.AddScoped<TrustedDeviceGuard>();
        services.AddScoped<PlatformStaffService>();
        services.AddScoped<AccessStore>();
        services.AddScoped<IUserAccounts, UserAccounts>();
        services.AddScoped<ITenantMemberships, TenantMemberships>();
        services.AddScoped<IPermissionChecker, PermissionChecker>();
        services.AddScoped<IUserPermissions, UserPermissions>();
        services.AddScoped<IRoleLimits, RoleLimitsService>();
        services.AddScoped<IDutyConflicts, DutyConflicts>();
        services.AddScoped<ITrustedDevices>(sp => sp.GetRequiredService<TrustedDeviceService>());
        services.AddScoped<IDataScopeProvider, DataScopeProvider>();
        services.AddScoped<ITenantUserDirectory, TenantUserDirectory>();
        services.AddScoped<ITenantSeeder, AccessSeeder>();
        services.AddScoped<PlatformAdminSeeder>();
        services.AddListSource<MembersList>();
        services.AddSearchProvider<MembersSearch>();

        RegisterRoles(services);
    }

    /// <summary>The 12 core roles of SPEC §4.1, the identity screens' place in the matrix, and the sensitive permissions' defaults.</summary>
    private static void RegisterRoles(IServiceCollection services)
    {
        services.AddRoleDefinitions(
            new RoleDefinition(SystemRoles.AccountOwner, "صاحب الحساب", "Account Owner",
                "كل حاجة، ومعاها الاشتراك والفوترة، إدارة المستخدمين، دعوة المحاسب الخارجي، إذن الدعم الفني، وطلب استعادة البيانات",
                "Everything, plus subscription and billing, user management, inviting the external accountant, support access and data restore",
                RequiresTwoFactor: true, SortOrder: 1),
            new RoleDefinition(SystemRoles.GeneralManager, "المدير العام", "General Manager", "كل الموديولات والتقارير، واعتماد المستندات اللي فوق الحدود",
                "All modules and reports; approves documents above the limits", RequiresTwoFactor: true, SortOrder: 2),
            new RoleDefinition(SystemRoles.BranchManager, "مدير فرع", "Branch Manager", "اعتماد مستندات فرعه، متابعة المبيعات والمخزون والخزينة",
                "Approves the branch's documents; follows its sales, stock and cash", RequiresTwoFactor: true, SortOrder: 3),
            new RoleDefinition(SystemRoles.FinanceManager, "مدير مالي", "Finance Manager",
                "إعدادات الحسابات، اعتماد المدفوعات، قفل الفترات، الإقفال، والتقارير المالية والضريبية",
                "Accounting settings, payment approval, period locking, closing, financial and tax reports", RequiresTwoFactor: true, SortOrder: 4),
            new RoleDefinition(SystemRoles.Accountant, "محاسب", "Accountant", "القيود، فواتير الموردين والعملاء، التسويات البنكية، وكشوف الحساب",
                "Journal entries, vendor and customer invoices, bank reconciliation, statements", SortOrder: 5),
            new RoleDefinition(SystemRoles.Treasurer, "أمين خزينة", "Treasurer", "سندات القبض والصرف، الشيكات، وعهدة الخزينة",
                "Receipt and payment vouchers, cheques, cash-box custody", SortOrder: 6),
            new RoleDefinition(SystemRoles.SalesManager, "مدير مبيعات", "Sales Manager", "قوائم الأسعار والخصومات، اعتماد أوامر البيع، تارجت المندوبين وعمولاتهم",
                "Price lists and discounts, sales order approval, rep targets and commissions", RequiresTwoFactor: true, SortOrder: 7),
            new RoleDefinition(SystemRoles.SalesRep, "مندوب مبيعات", "Sales Rep", "عروض أسعار، أوامر بيع، وتحصيل", "Quotations, sales orders, collection", SortOrder: 8),
            new RoleDefinition(SystemRoles.Cashier, "كاشير", "Cashier", "البيع من نقطة البيع، فتح وإغلاق ورديته", "POS sales; opens and closes their own shift",
                SortOrder: 9),
            new RoleDefinition(SystemRoles.PurchasingOfficer, "مسؤول مشتريات", "Purchasing Officer", "طلبات عروض الأسعار، أوامر الشراء، ومتابعة الموردين",
                "RFQs, purchase orders, vendor follow-up", SortOrder: 10),
            new RoleDefinition(SystemRoles.Storekeeper, "أمين مخزن", "Storekeeper", "الاستلام، الصرف، التحويل، والجرد", "Receiving, issuing, transfers, counts",
                SortOrder: 11),
            new RoleDefinition(SystemRoles.Auditor, "مراجع", "Auditor", "قراءة كل المستندات والتقارير وسجل التدقيق", "Reads all documents, reports and the audit log",
                SortOrder: 12));

        const string settings = "الإعدادات";
        const string settingsEn = "Settings";
        services.AddPermissions(
            new PermissionResource(Users, ModuleKeys.Identity, settings, settingsEn, "المستخدمون", "Users",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Export]),
            new PermissionResource(Roles, ModuleKeys.Identity, settings, settingsEn, "الأدوار والصلاحيات", "Roles and permissions",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]),
            new PermissionResource(Owners, ModuleKeys.Identity, settings, settingsEn, "أصحاب الحساب", "Account owners", [PermissionAction.Edit], OwnerOnly: true),
            new PermissionResource(AccessReview, ModuleKeys.Identity, settings, settingsEn, "مراجعة الصلاحيات (مين عنده إيه)", "Access review (who has what)",
                [PermissionAction.View, PermissionAction.Export]),
            new PermissionResource(Security, ModuleKeys.Identity, settings, settingsEn, "إعدادات الأمان (الخروج التلقائي)", "Security settings (idle sign-out)",
                [PermissionAction.View, PermissionAction.Edit]),
            new PermissionResource(Devices, ModuleKeys.Identity, settings, settingsEn, "أجهزة الفروع المعتمدة", "Trusted branch devices",
                [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit]));
        services.AddSensitivePermissions(
            new SensitivePermission(Permissions.Sensitive.ViewCost, ModuleKeys.Identity, "رؤية التكلفة", "View cost", ReadOnly: true),
            new SensitivePermission(Permissions.Sensitive.ViewPurchasePrice, ModuleKeys.Identity, "رؤية سعر الشراء", "View purchase price", ReadOnly: true),
            new SensitivePermission(Permissions.Sensitive.ViewMargin, ModuleKeys.Identity, "رؤية هامش الربح", "View margin", ReadOnly: true),
            new SensitivePermission(Permissions.Sensitive.EditPrice, ModuleKeys.Identity, "تعديل السعر", "Edit price"),
            new SensitivePermission(Permissions.Sensitive.DiscountAboveLimit, ModuleKeys.Identity, "خصم فوق النسبة المسموحة", "Discount above the role's limit"),
            new SensitivePermission(Permissions.Sensitive.SellNegativeStock, ModuleKeys.Identity, "البيع بالسالب", "Sell into negative stock"),
            new SensitivePermission(Permissions.Sensitive.ExceedCreditLimit, ModuleKeys.Identity, "تجاوز حد الائتمان", "Exceed credit limit"));
        // Permissions.Sensitive.PostClosedPeriod is declared by the Accounting module (P5), next to the periods it guards.

        string K(string resource, PermissionAction action) => Permissions.Key(resource, action);
        services.AddResourceAreas(
            ResourceArea.In(Users, AccessArea.Settings),
            ResourceArea.In(Roles, AccessArea.Settings),
            ResourceArea.In(AccessReview, AccessArea.Settings),
            ResourceArea.In(Security, AccessArea.Settings),
            // Branch devices belong to the point of sale; a manager registers them, the cashier only uses them.
            ResourceArea.In(Devices, AccessArea.PointOfSale));
        services.AddDefaultGrantExclusions(SystemRoles.Cashier, K(Devices, PermissionAction.Create), K(Devices, PermissionAction.Edit));

        // Field-level hiding (SPEC §4.1): cost, purchase price and margin are for managers, finance and the auditor; the storekeeper,
        // the sales rep and the cashier never see them by default.
        const string viewCost = Permissions.Sensitive.ViewCost, viewPurchase = Permissions.Sensitive.ViewPurchasePrice, viewMargin = Permissions.Sensitive.ViewMargin;
        services.AddDefaultRoleGrants(SystemRoles.BranchManager, viewCost, viewPurchase, viewMargin, Permissions.Sensitive.EditPrice, Permissions.Sensitive.DiscountAboveLimit);
        services.AddDefaultRoleGrants(SystemRoles.FinanceManager, viewCost, viewPurchase, viewMargin, Permissions.Sensitive.ExceedCreditLimit);
        services.AddDefaultRoleGrants(SystemRoles.Accountant, viewCost, viewPurchase, viewMargin);
        services.AddDefaultRoleGrants(SystemRoles.SalesManager, viewCost, viewMargin, Permissions.Sensitive.EditPrice, Permissions.Sensitive.DiscountAboveLimit);
        services.AddDefaultRoleGrants(SystemRoles.PurchasingOfficer, viewCost, viewPurchase);
        // The auditor reads everything, the access review and the audit log included, and changes nothing.
        services.AddDefaultRoleGrants(SystemRoles.Auditor, viewCost, viewPurchase, viewMargin, K(AccessReview, PermissionAction.View), K(AccessReview, PermissionAction.Export));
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

/// <summary>
/// The <c>seed-platform-admin</c> command: creates (or resets) a platform staff account with a one-time password. It is a platform
/// administrator unless other platform roles are given (support, billing, partners).
/// </summary>
public sealed class PlatformAdminSeeder(UserManager<User> users, TimeProvider time)
{
    public static string NewTemporaryPassword() => $"Mk{Convert.ToHexString(System.Security.Cryptography.RandomNumberGenerator.GetBytes(6))}9";

    public async Task<(bool Created, string TemporaryPassword)> SeedAsync(string email, string name, bool reset, IReadOnlyList<string>? roles = null)
    {
        var platformRoles = (roles is { Count: > 0 } ? roles : [PlatformRoles.Admin]).Distinct().ToList();
        if (platformRoles.FirstOrDefault(r => !PlatformRoles.All.Contains(r)) is { } unknown)
        {
            throw new InvalidOperationException($"Unknown platform role {unknown}. Use: {string.Join(", ", PlatformRoles.All)}.");
        }

        var password = NewTemporaryPassword();
        var user = await users.FindByEmailAsync(email);
        if (user is null)
        {
            user = new User
            {
                UserName = email,
                Email = email,
                EmailConfirmed = true,
                DisplayName = name,
                IsPlatformAdmin = platformRoles.Contains(PlatformRoles.Admin),
                PlatformRoles = platformRoles,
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

        user.IsPlatformAdmin = platformRoles.Contains(PlatformRoles.Admin);
        user.PlatformRoles = platformRoles;
        user.MustChangePassword = true;
        user.Status = UserStatus.Active;
        IdentityResults.ThrowIfFailed(await users.RemovePasswordAsync(user));
        IdentityResults.ThrowIfFailed(await users.AddPasswordAsync(user, password));
        await users.SetLockoutEndDateAsync(user, null);
        await users.UpdateSecurityStampAsync(user);
        return (false, password);
    }
}
