using Makhazin.Modules.Identity;

namespace Makhazin.Api;

/// <summary>
/// One-off commands run with <c>dotnet run --project src/Makhazin.Api -- &lt;command&gt;</c>:
/// <list type="bullet">
/// <item><c>migrate</c>: applies catalog migrations, seeds plans and upgrades every tenant database.</item>
/// <item><c>seed-platform-admin &lt;email&gt; [--name "First Last"] [--roles admin,support,billing,partners] [--reset]</c>: creates a platform staff account (an administrator by default) and prints a one-time password.</item>
/// </list>
/// </summary>
internal static class Commands
{
    public static async Task<bool> TryRunAsync(WebApplication app, string[] args)
    {
        if (args.Length == 0)
        {
            return false;
        }

        switch (args[0])
        {
            case "migrate":
                await app.PrepareAsync();
                Console.WriteLine("Catalog and tenant databases are up to date.");
                return true;

            case "seed-platform-admin":
                if (args.Length < 2)
                {
                    Console.Error.WriteLine("Usage: seed-platform-admin <email> [--name \"First Last\"] [--roles admin,support,billing,partners] [--reset]");
                    Environment.ExitCode = 1;
                    return true;
                }

                await app.PrepareAsync();
                var name = ValueOf(args, "--name") ?? "Platform Admin";
                await using (var scope = app.Services.CreateAsyncScope())
                {
                    var seeder = scope.ServiceProvider.GetRequiredService<PlatformAdminSeeder>();
                    try
                    {
                        var roles = ValueOf(args, "--roles")?.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
                        var (created, password) = await seeder.SeedAsync(args[1], name, args.Contains("--reset"), roles);
                        Console.WriteLine(created ? $"Created platform admin {args[1]}." : $"Reset platform admin {args[1]}.");
                        Console.WriteLine($"Temporary password (shown once): {password}");
                        Console.WriteLine("The first sign-in asks for a new password and two-factor setup.");
                    }
                    catch (InvalidOperationException ex)
                    {
                        Console.Error.WriteLine(ex.Message);
                        Environment.ExitCode = 1;
                    }
                }

                return true;

            default:
                return false;
        }
    }

    private static string? ValueOf(string[] args, string flag)
    {
        var i = Array.IndexOf(args, flag);
        return i >= 0 && i + 1 < args.Length ? args[i + 1] : null;
    }
}
