namespace Makhazin.BuildingBlocks.Security;

/// <summary>The seven areas (columns) of the SPEC §4.1 permission matrix of the core roles.</summary>
public enum AccessArea
{
    /// <summary>المخازن</summary>
    Inventory,

    /// <summary>المشتريات</summary>
    Purchasing,

    /// <summary>المبيعات</summary>
    Sales,

    /// <summary>نقطة البيع</summary>
    PointOfSale,

    /// <summary>الحسابات والخزينة</summary>
    AccountingAndTreasury,

    /// <summary>التقارير</summary>
    Reports,

    /// <summary>الإعدادات والمستخدمين</summary>
    Settings,
}

/// <summary>
/// The levels of a matrix cell (SPEC §4.1): <b>Full</b> = every action including approve and cancel; <b>Approve</b> = execute and
/// approve within the user's scope; <b>Execute</b> = add, edit and post their documents; <b>View</b> = read only; <b>None</b> = the screen is hidden.
/// </summary>
public enum AccessLevel
{
    None,
    View,
    Execute,
    Approve,
    Full,
}

/// <summary>
/// The qualifiers in brackets in the matrix ("تنفيذ (الفواتير)", "عرض (المتاح)"...). A qualified cell gives its level only to the
/// resources of that area tagged with the same facet; the area's other resources stay hidden for the role.
/// </summary>
public static class AccessFacets
{
    /// <summary>Purchase and sales invoices (Accountant: "تنفيذ (الفواتير)").</summary>
    public const string Invoices = "invoices";

    /// <summary>Collecting from customers (Treasurer, Sales Rep: "تنفيذ (التحصيل)").</summary>
    public const string Collection = "collection";

    /// <summary>Receipt and payment vouchers, cheques and cash-box custody (Treasurer: "تنفيذ (السندات)").</summary>
    public const string Vouchers = "vouchers";

    /// <summary>Customer balances and aging (Sales Manager: "عرض (المديونيات)").</summary>
    public const string Receivables = "receivables";

    /// <summary>Vendor balances and dues (Purchasing Officer: "عرض (مستحقات الموردين)").</summary>
    public const string Payables = "payables";

    /// <summary>Items and what is available to sell (Sales Rep: "عرض (المتاح)").</summary>
    public const string Availability = "availability";

    /// <summary>Receiving goods (Storekeeper on purchasing: "تنفيذ (الاستلام)").</summary>
    public const string Receiving = "receiving";

    /// <summary>Delivering goods (Storekeeper on sales: "تنفيذ (التسليم)").</summary>
    public const string Delivery = "delivery";

    /// <summary>Financial reports (Accountant) and financial settings (Finance Manager: "الإعدادات المالية").</summary>
    public const string Financial = "financial";

    /// <summary>Treasury reports (Treasurer: "خزينته", the data scope limits them to their boxes).</summary>
    public const string Treasury = "treasury";

    /// <summary>Sales reports (Sales Manager; Sales Rep "مبيعاته" through the own-customers scope).</summary>
    public const string Sales = "sales";

    /// <summary>Purchasing reports.</summary>
    public const string Purchasing = "purchasing";

    /// <summary>Inventory reports (Storekeeper: "المخازن من غير تكلفة": costs stay hidden without <c>sensitive.viewCost</c>).</summary>
    public const string Inventory = "inventory";

    /// <summary>Point-of-sale reports (Cashier: "ورديته").</summary>
    public const string PointOfSale = "pos";
}

/// <summary>One cell of the matrix: a level, optionally limited to the resources of a facet.</summary>
public sealed record AccessCell(AccessLevel Level, string? Facet = null)
{
    public static readonly AccessCell None = new(AccessLevel.None);

    public override string ToString() => Facet is null ? Level.ToString() : $"{Level} ({Facet})";
}

/// <summary>
/// A permission resource's place in the matrix. A resource may sit in several areas (customers and vendors belong to sales,
/// purchasing and accounting); a core role then gets the union of what each area gives it. Registered with
/// <see cref="DefaultRoleGrants.AddResourceAreas"/> next to the resource.
/// </summary>
public sealed record ResourceArea(string Resource, AccessArea Area, IReadOnlyList<string> Facets)
{
    public static ResourceArea In(string resource, AccessArea area, params string[] facets) => new(resource, area, facets);
}

/// <summary>
/// The SPEC §4.1 permission matrix of the 12 core roles × 7 areas, as data. <see cref="DefaultGrantResolver"/> turns it into each
/// core role's default grants on every resource that a module tagged with an area.
/// </summary>
public static class AccessMatrix
{
    public static readonly AccessArea[] Areas = Enum.GetValues<AccessArea>();

    private static AccessCell C(AccessLevel level, string? facet = null) => new(level, facet);

    private static readonly AccessCell Full = C(AccessLevel.Full);
    private static readonly AccessCell Approve = C(AccessLevel.Approve);
    private static readonly AccessCell Execute = C(AccessLevel.Execute);
    private static readonly AccessCell View = C(AccessLevel.View);
    private static readonly AccessCell Hidden = AccessCell.None;

    // Columns: Inventory, Purchasing, Sales, PointOfSale, AccountingAndTreasury, Reports, Settings.
    private static readonly Dictionary<string, AccessCell[]> Cells = new(StringComparer.Ordinal)
    {
        // صاحب الحساب: كامل في كل الأعمدة.
        [SystemRoles.AccountOwner] = [Full, Full, Full, Full, Full, Full, Full],

        // مدير عام: كامل، والإعدادات "كامل عدا الاشتراك" (the account owner's permissions are never part of a role but theirs).
        [SystemRoles.GeneralManager] = [Full, Full, Full, Full, Full, Full, Full],

        // مدير فرع: اعتماد، اعتماد، اعتماد، كامل، عرض، فرعه (data scope)، —.
        [SystemRoles.BranchManager] = [Approve, Approve, Approve, Full, View, View, Hidden],

        // مدير مالي: عرض، اعتماد، عرض، عرض، كامل، كامل، الإعدادات المالية.
        [SystemRoles.FinanceManager] = [View, Approve, View, View, Full, Full, C(AccessLevel.Full, AccessFacets.Financial)],

        // محاسب: عرض، تنفيذ (الفواتير)، تنفيذ (الفواتير)، عرض، تنفيذ، المالية، —.
        [SystemRoles.Accountant] =
        [
            View, C(AccessLevel.Execute, AccessFacets.Invoices), C(AccessLevel.Execute, AccessFacets.Invoices), View, Execute,
            C(AccessLevel.View, AccessFacets.Financial), Hidden,
        ],

        // أمين خزينة: —، —، تنفيذ (التحصيل)، عرض، تنفيذ (السندات)، خزينته، —.
        [SystemRoles.Treasurer] =
        [
            Hidden, Hidden, C(AccessLevel.Execute, AccessFacets.Collection), View, C(AccessLevel.Execute, AccessFacets.Vouchers),
            C(AccessLevel.View, AccessFacets.Treasury), Hidden,
        ],

        // مدير مبيعات: عرض، —، كامل، عرض، عرض (المديونيات)، المبيعات، —.
        [SystemRoles.SalesManager] =
        [
            View, Hidden, Full, View, C(AccessLevel.View, AccessFacets.Receivables), C(AccessLevel.View, AccessFacets.Sales), Hidden,
        ],

        // مندوب مبيعات: عرض (المتاح)، —، تنفيذ، —، تنفيذ (التحصيل)، مبيعاته، —.
        [SystemRoles.SalesRep] =
        [
            C(AccessLevel.View, AccessFacets.Availability), Hidden, Execute, Hidden, C(AccessLevel.Execute, AccessFacets.Collection),
            C(AccessLevel.View, AccessFacets.Sales), Hidden,
        ],

        // كاشير: —، —، —، تنفيذ، —، ورديته، —.
        [SystemRoles.Cashier] = [Hidden, Hidden, Hidden, Execute, Hidden, C(AccessLevel.View, AccessFacets.PointOfSale), Hidden],

        // مسؤول مشتريات: عرض، تنفيذ، —، —، عرض (مستحقات الموردين)، المشتريات، —.
        [SystemRoles.PurchasingOfficer] =
        [
            View, Execute, Hidden, Hidden, C(AccessLevel.View, AccessFacets.Payables), C(AccessLevel.View, AccessFacets.Purchasing), Hidden,
        ],

        // أمين مخزن: تنفيذ، تنفيذ (الاستلام)، تنفيذ (التسليم)، —، —، المخازن من غير تكلفة، —.
        [SystemRoles.Storekeeper] =
        [
            Execute, C(AccessLevel.Execute, AccessFacets.Receiving), C(AccessLevel.Execute, AccessFacets.Delivery), Hidden, Hidden,
            C(AccessLevel.View, AccessFacets.Inventory), Hidden,
        ],

        // مراجع: عرض في كل حاجة، والتقارير كامل، والإعدادات — (the audit log and the access review are granted explicitly).
        [SystemRoles.Auditor] = [View, View, View, View, View, Full, Hidden],
    };

    public static bool Covers(string roleKey) => Cells.ContainsKey(roleKey);

    public static AccessCell Cell(string roleKey, AccessArea area) =>
        Cells.TryGetValue(roleKey, out var row) ? row[(int)area] : AccessCell.None;

    /// <summary>The actions a level gives on a resource (only those the resource supports are granted).</summary>
    public static IReadOnlyList<PermissionAction> Actions(AccessLevel level) => level switch
    {
        AccessLevel.View => [PermissionAction.View, PermissionAction.Print, PermissionAction.Export],
        AccessLevel.Execute => [PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Post, PermissionAction.Print, PermissionAction.Export],
        AccessLevel.Approve =>
        [
            PermissionAction.View, PermissionAction.Create, PermissionAction.Edit, PermissionAction.Approve, PermissionAction.Post, PermissionAction.Print,
            PermissionAction.Export,
        ],
        AccessLevel.Full => Permissions.AllDocumentActions,
        _ => [],
    };

    /// <summary>The level a role gets on a resource in one area, after the cell's facet.</summary>
    public static AccessLevel LevelOn(string roleKey, ResourceArea area)
    {
        var cell = Cell(roleKey, area.Area);
        return cell.Facet is null || area.Facets.Contains(cell.Facet) ? cell.Level : AccessLevel.None;
    }
}

/// <summary>
/// The default grants of every predefined role: for a core role, what the matrix gives it on each tagged resource, plus the
/// registered extras (<see cref="DefaultRoleGrant"/>), minus the exclusions; for a package or external role, its extras only.
/// Permissions only the account owner may hold are never a default of another role. Used by the seeder, by
/// "reset to defaults" and by the tests that check the matrix.
/// </summary>
public sealed class DefaultGrantResolver
{
    private readonly Dictionary<string, IReadOnlySet<string>> _byRole = new(StringComparer.Ordinal);

    public DefaultGrantResolver(
        PermissionCatalog catalog,
        IEnumerable<ResourceArea> areas,
        IEnumerable<DefaultRoleGrant> extras,
        IEnumerable<DefaultGrantExclusion> exclusions,
        IEnumerable<RoleDefinition> definitions)
    {
        var areaList = areas.ToList();
        var extraList = extras.ToList();
        var excluded = exclusions.Select(e => (e.RoleKey, e.PermissionKey)).ToHashSet();
        var roleKeys = SystemRoles.All.Concat(definitions.Select(d => d.Key)).Concat(extraList.Select(e => e.RoleKey)).Distinct().ToList();
        foreach (var role in roleKeys)
        {
            var keys = new HashSet<string>(StringComparer.Ordinal);
            if (AccessMatrix.Covers(role))
            {
                foreach (var area in areaList)
                {
                    var resource = catalog.Resources.FirstOrDefault(r => r.Key == area.Resource);
                    if (resource is null)
                    {
                        continue;
                    }

                    foreach (var action in AccessMatrix.Actions(AccessMatrix.LevelOn(role, area)).Intersect(resource.Actions))
                    {
                        keys.Add(resource.KeyFor(action));
                    }
                }
            }

            keys.UnionWith(extraList.Where(e => e.RoleKey == role).Select(e => e.PermissionKey));
            keys.RemoveWhere(k => excluded.Contains((role, k)) || !catalog.Exists(k) || (role != SystemRoles.AccountOwner && catalog.IsOwnerOnly(k)));
            _byRole[role] = keys;
        }
    }

    /// <summary>The role's default grants (empty for a role nothing was registered for).</summary>
    public IReadOnlySet<string> For(string roleKey) => _byRole.TryGetValue(roleKey, out var keys) ? keys : new HashSet<string>();
}
