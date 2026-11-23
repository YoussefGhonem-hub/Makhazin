using System.Collections.Concurrent;
using System.Reflection;
using System.Text.Json.Serialization.Metadata;
using Microsoft.AspNetCore.OpenApi;

namespace Makhazin.Api;

/// <summary>
/// The ids of the OpenAPI document's schemas. A type keeps its own name unless a type of the same name lives in another module
/// (Purchasing's and Sales' <c>ReturnDto</c>, POS's and Purchasing's <c>ReceiptDto</c>): then each takes its module's name as a prefix
/// (<c>PurchasingReturnDto</c>, <c>SalesReturnDto</c>). Without it the document keeps one of the two schemas under the shared name
/// and describes the other endpoints with it, and the frontend's generated types are silently wrong.
/// Two types that still end with one id fail the document instead (a new module's name clash shows at the first build that writes it).
/// </summary>
internal static class SchemaIds
{
    private const string ModulesNamespace = "Makhazin.Modules.";

    private static readonly Lazy<IReadOnlySet<string>> SharedNames = new(FindSharedNames);
    private static readonly ConcurrentDictionary<string, Type> Taken = new(StringComparer.Ordinal);

    public static string? Create(JsonTypeInfo info)
    {
        var id = OpenApiOptions.CreateDefaultSchemaReferenceId(info);
        if (id is null)
        {
            return null;
        }

        var type = Nullable.GetUnderlyingType(info.Type) ?? info.Type;
        if (!type.IsGenericType && SharedNames.Value.Contains(type.Name) && ModuleOf(type) is { } module)
        {
            id = module + id;
        }

        var owner = Taken.GetOrAdd(id, type);
        if (owner != type)
        {
            throw new InvalidOperationException(
                $"The OpenAPI schema id '{id}' is taken by both {owner.FullName} and {type.FullName}. Rename one of them.");
        }

        return id;
    }

    /// <summary>The names more than one module gives a public type (the API's DTOs are among them).</summary>
    private static IReadOnlySet<string> FindSharedNames()
    {
        var modulesByName = new Dictionary<string, HashSet<string>>(StringComparer.Ordinal);
        foreach (var assembly in AppDomain.CurrentDomain.GetAssemblies().Where(a => a.GetName().Name?.StartsWith("Makhazin.", StringComparison.Ordinal) == true))
        {
            Type[] types;
            try
            {
                types = assembly.GetExportedTypes();
            }
            catch (Exception e) when (e is ReflectionTypeLoadException or NotSupportedException)
            {
                continue;
            }

            foreach (var type in types)
            {
                if (ModuleOf(type) is not { } module)
                {
                    continue;
                }

                if (!modulesByName.TryGetValue(type.Name, out var modules))
                {
                    modulesByName[type.Name] = modules = new HashSet<string>(StringComparer.Ordinal);
                }

                modules.Add(module);
            }
        }

        return modulesByName.Where(x => x.Value.Count > 1).Select(x => x.Key).ToHashSet(StringComparer.Ordinal);
    }

    /// <summary>The module of a type in <c>Makhazin.Modules.{Module}…</c> (its contracts included), or null.</summary>
    private static string? ModuleOf(Type type)
    {
        var ns = type.Namespace;
        if (ns is null || !ns.StartsWith(ModulesNamespace, StringComparison.Ordinal))
        {
            return null;
        }

        var rest = ns[ModulesNamespace.Length..];
        var dot = rest.IndexOf('.');
        return dot < 0 ? rest : rest[..dot];
    }
}
