using System.Reflection;
using Makhazin.BuildingBlocks.Data;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.UnitTests;

/// <summary>
/// ADR 0004: a module may use only other modules' Contracts. Contracts depend on no module; since P6 (ADR 0007) a
/// contract may build on another module's contract (the subledger contract builds journal lines), as long as no two
/// contracts depend on each other.
/// </summary>
public sealed class ArchitectureTests
{
    private static readonly string[] Modules = ["Platform", "Identity", "Organization", "Core", "Workspace", "Accounting", "Partners", "Treasury", "Tax", "Inventory", "Purchasing", "Sales", "Pos", "Samples"];

    public static TheoryData<string> ModuleNames() => [.. Modules];

    private static Assembly Load(string name) => Assembly.Load(name);

    private static Assembly? Contracts(string module)
    {
        try
        {
            return Load($"Makhazin.Modules.{module}.Contracts");
        }
        catch (FileNotFoundException)
        {
            return null; // Samples has no contracts.
        }
    }

    [Theory]
    [MemberData(nameof(ModuleNames))]
    public void A_module_references_only_the_contracts_of_other_modules(string module)
    {
        var assembly = Load($"Makhazin.Modules.{module}");
        var forbidden = assembly.GetReferencedAssemblies()
            .Select(a => a.Name!)
            .Where(n => n.StartsWith("Makhazin.Modules.", StringComparison.Ordinal) && !n.EndsWith(".Contracts", StringComparison.Ordinal) && n != assembly.GetName().Name)
            .ToList();
        Assert.Empty(forbidden);
    }

    [Theory]
    [MemberData(nameof(ModuleNames))]
    public void Contracts_depend_on_no_module(string module)
    {
        if (Contracts(module) is not { } contracts)
        {
            return;
        }

        var modules = contracts.GetReferencedAssemblies().Select(a => a.Name!)
            .Where(n => n.StartsWith("Makhazin.Modules.", StringComparison.Ordinal) && !n.EndsWith(".Contracts", StringComparison.Ordinal));
        Assert.Empty(modules);
    }

    [Fact]
    public void Contracts_never_depend_on_each_other_in_a_cycle()
    {
        var graph = Modules.Select(m => (Module: m, Assembly: Contracts(m))).Where(x => x.Assembly is not null)
            .ToDictionary(x => x.Assembly!.GetName().Name!, x => x.Assembly!.GetReferencedAssemblies().Select(a => a.Name!)
                .Where(n => n.StartsWith("Makhazin.Modules.", StringComparison.Ordinal) && n.EndsWith(".Contracts", StringComparison.Ordinal)).ToList());

        foreach (var start in graph.Keys)
        {
            var seen = new HashSet<string>();
            var stack = new Stack<string>(graph[start]);
            while (stack.Count > 0)
            {
                var next = stack.Pop();
                Assert.NotEqual(start, next);
                if (seen.Add(next) && graph.TryGetValue(next, out var deeper))
                {
                    foreach (var d in deeper)
                    {
                        stack.Push(d);
                    }
                }
            }
        }

        // The general ledger knows nothing of the partners: the subledger builds on the ledger, never the other way round.
        Assert.DoesNotContain("Makhazin.Modules.Partners.Contracts", graph["Makhazin.Modules.Accounting.Contracts"]);
        Assert.DoesNotContain(Load("Makhazin.Modules.Accounting").GetReferencedAssemblies(), a => a.Name!.StartsWith("Makhazin.Modules.Partners", StringComparison.Ordinal));

        // The tax contract builds on the ledger and the partners, never the other way round; Treasury uses it, it does not use Treasury.
        Assert.DoesNotContain("Makhazin.Modules.Tax.Contracts", graph["Makhazin.Modules.Accounting.Contracts"]);
        Assert.DoesNotContain("Makhazin.Modules.Tax.Contracts", graph["Makhazin.Modules.Partners.Contracts"]);
        Assert.DoesNotContain("Makhazin.Modules.Treasury.Contracts", graph["Makhazin.Modules.Tax.Contracts"]);

        // The stock ledger builds on the ledger and the tax contract (item codes); neither knows inventory, and inventory knows no
        // treasury or partners contract (P11/P12 bring the partner side to their own documents).
        Assert.DoesNotContain("Makhazin.Modules.Inventory.Contracts", graph["Makhazin.Modules.Accounting.Contracts"]);
        Assert.DoesNotContain("Makhazin.Modules.Inventory.Contracts", graph["Makhazin.Modules.Tax.Contracts"]);
        Assert.DoesNotContain("Makhazin.Modules.Treasury.Contracts", graph["Makhazin.Modules.Inventory.Contracts"]);

        // P11: the purchasing contract stands on Core only, so P12, P23 and P24 can use it; no other contract knows purchasing (P7 and P10 call
        // back through hooks the Purchasing module implements: IVendorPaymentPolicy, IReplenishmentTarget, IWarehouseFlowListener).
        Assert.Equal(["Makhazin.Modules.Core.Contracts"], graph["Makhazin.Modules.Purchasing.Contracts"]);
        Assert.DoesNotContain(graph, g => g.Key != "Makhazin.Modules.Purchasing.Contracts" && g.Value.Contains("Makhazin.Modules.Purchasing.Contracts"));

        // P12: the sales contract builds on Core, Tax and Treasury (document statuses, e-invoice types, POS payment methods) and never on
        // purchasing; no other contract knows sales (P10, P6 and P4 call back through hooks the Sales module implements: ILabelPriceSource,
        // IWarehouseFlowListener, IPartnerOwnershipScope, IShareLinkResponseHandler).
        Assert.DoesNotContain("Makhazin.Modules.Purchasing.Contracts", graph["Makhazin.Modules.Sales.Contracts"]);
        Assert.DoesNotContain(graph, g => g.Key != "Makhazin.Modules.Sales.Contracts" && g.Value.Contains("Makhazin.Modules.Sales.Contracts"));

        // P13: the POS contract (error codes, the till's pure rules, the shift-closed event) stands on no other module's contract, and none
        // stands on it; the POS module reaches sales, stock, tax and treasury through their contracts (IPosSales, ISalesPricing...).
        Assert.Empty(graph["Makhazin.Modules.Pos.Contracts"]);
        Assert.DoesNotContain(graph, g => g.Key != "Makhazin.Modules.Pos.Contracts" && g.Value.Contains("Makhazin.Modules.Pos.Contracts"));
        Assert.Contains(Load("Makhazin.Modules.Pos").GetReferencedAssemblies(), a => a.Name == "Makhazin.Modules.Sales.Contracts");
    }

    [Fact]
    public void The_inventory_module_reaches_other_modules_through_their_contracts_only()
    {
        var references = Load("Makhazin.Modules.Inventory").GetReferencedAssemblies().Select(a => a.Name!).Where(n => n.StartsWith("Makhazin.Modules.", StringComparison.Ordinal)).ToList();
        Assert.All(references, r => Assert.True(r.EndsWith(".Contracts", StringComparison.Ordinal), r));
        Assert.Contains("Makhazin.Modules.Inventory.Contracts", references);
        Assert.DoesNotContain(Modules.Where(m => m != "Inventory"), m => Load($"Makhazin.Modules.{m}").GetReferencedAssemblies().Any(a => a.Name == "Makhazin.Modules.Inventory"));
    }

    [Theory]
    [MemberData(nameof(ModuleNames))]
    public void Tenant_data_goes_through_tenant_contexts_only(string module)
    {
        // Every DbContext of a module is either a tenant or a catalog context (shared connection, audit, conventions);
        // the one exception is the ASP.NET Core Identity user store, which applies the same conventions itself.
        var contexts = Load($"Makhazin.Modules.{module}").GetTypes()
            .Where(t => typeof(DbContext).IsAssignableFrom(t) && !t.IsAbstract)
            .Where(t => !typeof(TenantDbContext).IsAssignableFrom(t) && !typeof(CatalogDbContext).IsAssignableFrom(t))
            .Where(t => t.Name != "IdentityDbContext")
            .Select(t => t.FullName)
            .ToList();
        Assert.Empty(contexts);
    }

    [Theory]
    [MemberData(nameof(ModuleNames))]
    public void Set_based_rows_and_the_audit_log_can_be_written_set_based(string module)
    {
        // An opted-in row type the writer cannot take (a temporal table, a database default, a row version...) would silently stay with
        // EF: refuse it here. The audit rows of every tenant context are written set-based inside a transaction too.
        foreach (var type in Load($"Makhazin.Modules.{module}").GetTypes().Where(t => typeof(TenantDbContext).IsAssignableFrom(t) && !t.IsAbstract))
        {
            var options = typeof(DataRegistration).GetMethods().Single(m => m.Name == nameof(DataRegistration.OptionsFor) && m.IsGenericMethod)
                .MakeGenericMethod(type).Invoke(null, ["Server=.;Database=Model", "x"])!;
            using var context = (DbContext)Activator.CreateInstance(type, options, TenantDatabase.ForConnectionString("Server=.;Database=Model"))!;
            var optedIn = context.Model.GetEntityTypes().Where(e => e.ClrType.GetCustomAttribute<Makhazin.SharedKernel.SetBasedWritesAttribute>() is not null).ToList();
            Assert.All(optedIn, e => Assert.True(SetBasedWritesInterceptor.CanWrite(e), $"{type.Name}: {e.ClrType.Name} cannot be written set-based."));
            Assert.True(SetBasedWritesInterceptor.CanWrite(context.Model.FindEntityType(typeof(AuditEntry))!, skipIdentityKey: true), type.Name);
        }
    }
}
