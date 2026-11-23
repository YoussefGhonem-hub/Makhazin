using System.Collections.Concurrent;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Serialization;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Modules;
using Makhazin.BuildingBlocks.Security;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.AspNetCore.TestHost;
using Microsoft.Data.SqlClient;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace Makhazin.IntegrationTests.Infrastructure;

/// <summary>Captures every email the API sends, so tests can read invitation, reset and approval links.</summary>
public sealed class CapturingEmailSender : IEmailSender
{
    public ConcurrentQueue<EmailMessage> Sent { get; } = new();

    public Task SendAsync(EmailMessage message, CancellationToken ct = default)
    {
        Sent.Enqueue(message);
        return Task.CompletedTask;
    }

    public EmailMessage Last(string to) =>
        Sent.Reverse().FirstOrDefault(m => m.To.Contains(to, StringComparer.OrdinalIgnoreCase))
        ?? throw new InvalidOperationException($"No email was sent to {to}.");
}

/// <summary>
/// The real API (Program.cs) in memory on throwaway SQL Server databases: a catalog database and one
/// database per tenant, all named with this run's prefix and dropped at the end. The server comes
/// from MAKHAZIN_TEST_SQL (CI sets it to a SQL Server container), else the local default instance.
/// </summary>
public sealed class ApiFactory(IDictionary<string, string?>? settings = null) : WebApplicationFactory<Program>
{
    public static readonly string SqlServer = Environment.GetEnvironmentVariable("MAKHAZIN_TEST_SQL")
                                              ?? "Server=.;Trusted_Connection=True;TrustServerCertificate=True";

    public string Prefix { get; } = $"MkIt_{Guid.NewGuid():N}"[..17];

    public string TempRoot { get; } = Path.Combine(Path.GetTempPath(), "makhazin-it", Guid.NewGuid().ToString("N"));

    public CapturingEmailSender Emails { get; } = new();

    public string CatalogConnectionString => $"{SqlServer.TrimEnd(';')};Database={Prefix}_Platform";

    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.UseEnvironment("Testing");
        var config = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Platform"] = CatalogConnectionString,
            ["Tenancy:DatabasePrefix"] = $"{Prefix}_T_",
            ["Tenancy:MigrateOnStartup"] = "true",
            ["Platform:DefaultPlanKey"] = "development",
            ["Jwt:SigningKey"] = "integration-test-signing-key-0123456789abcdef0123",
            ["Identity:EnforceTwoFactorForAdmins"] = "false",
            ["Jobs:Enabled"] = "false",
            ["Storage:LocalRoot"] = Path.Combine(TempRoot, "files"),
            ["DataProtection:KeysPath"] = Path.Combine(TempRoot, "keys"),
            ["RateLimits:AuthPerMinute"] = "100000",
            ["RateLimits:SignupPerHour"] = "100000",
            ["Serilog:MinimumLevel:Default"] = "Warning",
            // Kept after the run (the temp root is deleted), to read when a test fails on the server side.
            ["Serilog:WriteTo:0:Name"] = "File",
            ["Serilog:WriteTo:0:Args:path"] = Path.Combine(Path.GetTempPath(), "makhazin-it-logs", $"{Prefix}.log"),
            ["App:PublicUrl"] = "https://app.makhazin.test",
        };
        foreach (var (key, value) in settings ?? new Dictionary<string, string?>())
        {
            config[key] = value;
        }

        builder.ConfigureAppConfiguration((_, c) => c.AddInMemoryCollection(config));
        builder.ConfigureTestServices(services =>
        {
            services.AddSingleton<IEmailSender>(Emails);
            // P10: a test source document type for the warehouse flows (P11 implements the replenishment target and P12 the label price
            // source themselves).
            services.AddSingleton(FlowListener);
            services.AddScoped<Makhazin.Modules.Inventory.Contracts.IWarehouseFlowListener>(sp => sp.GetRequiredService<TestFlowListener>());
            // P2: a package role (shown while the Samples module is on) and an external role (no plan seat), registered the way the
            // sector phases (P20, P23, P27A...) will register theirs.
            services.AddRoleDefinitions(
                new RoleDefinition(TestRoles.Package, "موظف العينات", "Samples clerk", ModuleKey: ModuleKeys.Samples, SortOrder: 50),
                new RoleDefinition(TestRoles.External, "مستخدم البوابة", "Portal user", IsExternal: true, SortOrder: 60));
            services.AddDefaultRoleGrants(TestRoles.Package, "samples.requests.view", "samples.requests.create");
            services.AddDefaultRoleGrants(TestRoles.External, "samples.requests.view");
        });
    }

    public TestFlowListener FlowListener { get; } = new();

    public override async ValueTask DisposeAsync()
    {
        await base.DisposeAsync();
        await DropDatabasesAsync();
        try
        {
            Directory.Delete(TempRoot, recursive: true);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or DirectoryNotFoundException)
        {
        }
    }

    private async Task DropDatabasesAsync()
    {
        SqlConnection.ClearAllPools();
        await using var connection = new SqlConnection($"{SqlServer.TrimEnd(';')};Database=master");
        await connection.OpenAsync();
        var names = new List<string>();
        await using (var list = new SqlCommand("SELECT name FROM sys.databases WHERE name LIKE @p", connection))
        {
            list.Parameters.AddWithValue("@p", Prefix + "%");
            await using var reader = await list.ExecuteReaderAsync();
            while (await reader.ReadAsync())
            {
                names.Add(reader.GetString(0));
            }
        }

        foreach (var name in names)
        {
            for (var attempt = 1; attempt <= 3; attempt++)
            {
                try
                {
                    await using var drop = new SqlCommand($"ALTER DATABASE [{name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [{name}];", connection)
                    {
                        CommandTimeout = 120,
                    };
                    await drop.ExecuteNonQueryAsync();
                    break;
                }
                catch (SqlException) when (attempt < 3)
                {
                    await Task.Delay(1000 * attempt);
                }
                catch (SqlException ex)
                {
                    Console.Error.WriteLine($"Could not drop test database {name}: {ex.Message}");
                }
            }
        }
    }
}

/// <summary>The role keys the test host registers on top of the 12 core roles.</summary>
public static class TestRoles
{
    public const string Package = "test-samples-clerk";
    public const string External = "test-portal-user";
}

/// <summary>A tenant created by sign-up, with an HTTP client signed in as its owner.</summary>
public sealed record TestTenant(Guid TenantId, string Slug, string OwnerEmail, string OwnerPassword, Guid OwnerId, HttpClient Owner);

public static class TestApi
{
    public static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web) { Converters = { new JsonStringEnumConverter() } };

    public static async Task<TestTenant> SignupAsync(this ApiFactory factory, string? name = null, string country = "EG")
    {
        var tag = Guid.NewGuid().ToString("N")[..8];
        var email = $"owner-{tag}@example.com";
        const string password = "Secret12345";
        using var anonymous = factory.CreateClient();
        var response = await anonymous.PostAsJsonAsync("/api/signup", new
        {
            companyNameAr = "شركة الاختبار " + tag,
            companyNameEn = name ?? $"Test Co {tag}",
            country,
            ownerName = "Owner " + tag,
            email,
            password,
        }, JsonOptions);
        await response.EnsureOk();
        var body = await response.Json();
        var tokens = body.GetProperty("tokens");
        var client = factory.ClientWithToken(tokens.GetProperty("accessToken").GetString()!);
        var me = await (await client.GetAsync("/api/me")).Json();
        return new TestTenant(body.GetProperty("tenantId").GetGuid(), body.GetProperty("slug").GetString()!, email, password,
            me.GetProperty("user").GetProperty("id").GetGuid(), client);
    }

    public static HttpClient ClientWithToken(this ApiFactory factory, string accessToken)
    {
        var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", accessToken);
        return client;
    }

    /// <summary>Signs in (2FA not enforced) and returns a client for the chosen tenant.</summary>
    public static async Task<HttpClient> LoginAsync(this ApiFactory factory, string login, string password, string? tenant = null)
    {
        using var anonymous = factory.CreateClient();
        var response = await anonymous.PostAsJsonAsync("/api/auth/login", new { login, password, tenant }, JsonOptions);
        await response.EnsureOk();
        var body = await response.Json();
        Assert.Equal("Ok", body.GetProperty("status").GetString());
        return factory.ClientWithToken(body.GetProperty("tokens").GetProperty("accessToken").GetString()!);
    }

    public static async Task<JsonElement> Json(this HttpResponseMessage response)
    {
        var text = await response.Content.ReadAsStringAsync();
        return string.IsNullOrEmpty(text) ? default : JsonDocument.Parse(text).RootElement.Clone();
    }

    public static async Task EnsureOk(this HttpResponseMessage response)
    {
        if (!response.IsSuccessStatusCode)
        {
            throw new InvalidOperationException($"{(int)response.StatusCode} {response.RequestMessage?.Method} {response.RequestMessage?.RequestUri}: {await response.Content.ReadAsStringAsync()}");
        }
    }

    public static async Task<JsonElement> OkJson(this Task<HttpResponseMessage> call)
    {
        var response = await call;
        await response.EnsureOk();
        return await response.Json();
    }

    /// <summary>Asserts the status code and the ProblemDetails <c>code</c>.</summary>
    public static async Task ExpectError(this Task<HttpResponseMessage> call, int status, string code)
    {
        var response = await call;
        var text = await response.Content.ReadAsStringAsync();
        Assert.True((int)response.StatusCode == status, $"Expected {status} {code}, got {(int)response.StatusCode}: {text}");
        Assert.Equal(code, JsonDocument.Parse(text).RootElement.GetProperty("code").GetString());
    }

    public static Task<HttpResponseMessage> PostJson(this HttpClient client, string url, object? body = null) =>
        client.PostAsJsonAsync(url, body ?? new { }, JsonOptions);

    public static Task<HttpResponseMessage> PutJson(this HttpClient client, string url, object body) =>
        client.PutAsJsonAsync(url, body, JsonOptions);

    /// <summary>The token of a link in an email body, for example "/invite/{token}".</summary>
    public static string LinkToken(EmailMessage email, string marker)
    {
        var html = email.HtmlBody.Replace("&amp;", "&");
        var start = html.IndexOf(marker, StringComparison.Ordinal);
        Assert.True(start >= 0, $"No {marker} link in the email.");
        start += marker.Length;
        var end = html.IndexOfAny(['"', '&', '<', ' '], start);
        return Uri.UnescapeDataString(html[start..end]);
    }
}

[CollectionDefinition(Name)]
public sealed class ApiCollection : ICollectionFixture<ApiHostFixture>
{
    public const string Name = "api";
}

/// <summary>One API and catalog for all integration tests (the classes run one after another).</summary>
public sealed class ApiHostFixture : IAsyncLifetime
{
    public ApiFactory Factory { get; } = new();

    public async Task InitializeAsync()
    {
        // Starting the server runs Program.cs: catalog migrations and start-up tasks.
        using var client = Factory.CreateClient();
        await (await client.GetAsync("/health")).EnsureOk();
    }

    public async Task DisposeAsync() => await Factory.DisposeAsync();
}
