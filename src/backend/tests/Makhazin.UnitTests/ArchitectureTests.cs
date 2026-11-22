using System.Reflection;
using Makhazin.BuildingBlocks.Data;
using Microsoft.EntityFrameworkCore;

namespace Makhazin.UnitTests;

/// <summary>ADR 0004: a module may use only other modules' Contracts; contracts depend on no module.</summary>
public sealed class ArchitectureTests
{
    private static readonly string[] Modules = ["Platform", "Identity", "Organization", "Core", "Workspace", "Samples"];

    public static TheoryData<string> ModuleNames() => [.. Modules];

    private static Assembly Load(string name) => Assembly.Load(name);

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
        Assembly contracts;
        try
        {
            contracts = Load($"Makhazin.Modules.{module}.Contracts");
        }
        catch (FileNotFoundException)
        {
            return; // Samples has no contracts.
        }

        var references = contracts.GetReferencedAssemblies().Select(a => a.Name!).Where(n => n.StartsWith("Makhazin.Modules.", StringComparison.Ordinal));
        Assert.Empty(references);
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
}
