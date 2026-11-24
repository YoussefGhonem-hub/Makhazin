using System.Diagnostics;
using Makhazin.Api;
using Makhazin.BuildingBlocks.Data;
using Makhazin.BuildingBlocks.Infrastructure;
using Makhazin.BuildingBlocks.Tenancy;
using Makhazin.Modules.Workspace.Application;
using Makhazin.SharedKernel;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using QuestPDF.Infrastructure;

namespace Makhazin.UnitTests;

/// <summary>
/// The hosting decisions in code (ADR 0002, ADR 0005): the QuestPDF licence from configuration, region pinning, the file storage and
/// email providers chosen by configuration, tenant databases in the elastic pool, the PWA's cache rules and scrubbed telemetry.
/// </summary>
public sealed class HostingTests
{
    private static IConfiguration Config(params (string Key, string? Value)[] values) =>
        new ConfigurationBuilder().AddInMemoryCollection(values.Select(v => new KeyValuePair<string, string?>(v.Key, v.Value))).Build();

    // ---------------------------------------------------------------------------------------------
    // QuestPDF licence (ADR 0005)
    // ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData(null, LicenseType.Community)]
    [InlineData("", LicenseType.Community)]
    [InlineData("Community", LicenseType.Community)]
    [InlineData("professional", LicenseType.Professional)]
    [InlineData(" Enterprise ", LicenseType.Enterprise)]
    public void The_pdf_licence_defaults_to_community_and_takes_the_paid_tiers(string? value, LicenseType expected) =>
        Assert.Equal(expected, PdfLicensing.Parse(value));

    [Theory]
    [InlineData("Evaluation")]
    [InlineData("Pro")]
    [InlineData("1")]
    public void Any_other_pdf_licence_stops_the_start_up_with_a_clear_message(string value)
    {
        var error = Assert.Throws<InvalidOperationException>(() => PdfLicensing.Parse(value));
        Assert.Contains("Pdf:License", error.Message);
        Assert.Contains("Community, Professional or Enterprise", error.Message);
    }

    [Fact]
    public void The_pdf_licence_is_read_from_configuration_and_set_for_the_process()
    {
        Assert.Equal(LicenseType.Community, PdfLicensing.Apply(Config()));
        Assert.Equal(LicenseType.Community, QuestPDF.Settings.License);
        Assert.Throws<InvalidOperationException>(() => PdfLicensing.Apply(Config(("Pdf:License", "Free"))));
    }

    // ---------------------------------------------------------------------------------------------
    // Region pinning (ADR 0002)
    // ---------------------------------------------------------------------------------------------

    private static readonly (string, string?)[] Regions =
    [
        ("Hosting:CountryRegions:EG", "uae-north"), ("Hosting:CountryRegions:SA", "ksa-east"),
        ("Hosting:Regions:uae-north:Url", "https://eg.example.test"), ("Hosting:Regions:ksa-east:Url", "https://sa.example.test"),
    ];

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("*")]
    public void A_development_stamp_serves_every_region(string? stamp)
    {
        var configuration = Config([.. Regions, ("Hosting:Region", stamp)]);
        Assert.Null(TenantRegions.StampRegion(configuration));
        Assert.True(TenantRegions.Serves(configuration, "uae-north"));
        Assert.True(TenantRegions.Serves(configuration, "ksa-east"));
        Assert.True(TenantRegions.Serves(configuration, ""));
    }

    [Fact]
    public void A_regional_stamp_serves_only_its_region_and_names_the_others_url()
    {
        var configuration = Config([.. Regions, ("Hosting:Region", "uae-north")]);
        Assert.Equal("uae-north", TenantRegions.StampRegion(configuration));
        Assert.True(TenantRegions.Serves(configuration, "UAE-North"));
        Assert.False(TenantRegions.Serves(configuration, "ksa-east"));
        Assert.False(TenantRegions.Serves(configuration, ""));

        var refused = TenantRegions.OtherRegion(configuration, "ksa-east");
        Assert.Equal((409, ErrorCodes.TenantInOtherRegion), (refused.Status, refused.Code));
        Assert.Equal("{ region = ksa-east, url = https://sa.example.test }", refused.Details!.ToString());
        Assert.Throws<ApiException>(() => TenantRegions.EnsureServed(configuration, new TenantInfo(Guid.NewGuid(), "x", "X", TenantStatus.Active, "", "SA", "ksa-east")));
        TenantRegions.EnsureServed(configuration, new TenantInfo(Guid.NewGuid(), "y", "Y", TenantStatus.Active, "", "EG", "uae-north"));
    }

    [Fact]
    public void A_company_country_maps_to_its_region_from_configuration()
    {
        var configuration = Config(Regions);
        Assert.Equal(("uae-north", "ksa-east"), (TenantRegions.RequireForCountry(configuration, "EG"), TenantRegions.RequireForCountry(configuration, "sa")));
        Assert.Null(TenantRegions.ForCountry(configuration, "AE"));
        Assert.Contains("Hosting:CountryRegions:AE", Assert.Throws<InvalidOperationException>(() => TenantRegions.RequireForCountry(configuration, "AE")).Message);
        Assert.Null(TenantRegions.UrlOf(configuration, "qatar-central"));
    }

    // ---------------------------------------------------------------------------------------------
    // File storage and email providers
    // ---------------------------------------------------------------------------------------------

    private static Type? Implementation<TService>(IConfiguration configuration, Action<IServiceCollection, IConfiguration> register)
    {
        var services = new ServiceCollection();
        register(services, configuration);
        return services.Last(d => d.ServiceType == typeof(TService)).ImplementationType;
    }

    [Fact]
    public void File_storage_is_the_disk_unless_azure_blob_is_configured()
    {
        Assert.Equal(typeof(LocalFileStorage), Implementation<IFileStorage>(Config(), (s, c) => s.AddFileStorage(c)));
        Assert.Equal(typeof(LocalFileStorage), Implementation<IFileStorage>(Config(("Storage:Provider", "local")), (s, c) => s.AddFileStorage(c)));
        Assert.Equal(typeof(AzureBlobFileStorage), Implementation<IFileStorage>(
            Config(("Storage:Provider", "AzureBlob"), ("Storage:Blob:ServiceUri", "https://account.blob.core.windows.net")), (s, c) => s.AddFileStorage(c)));
        Assert.Equal(typeof(AzureBlobFileStorage), Implementation<IFileStorage>(
            Config(("Storage:Provider", "AzureBlob"), ("Storage:Blob:ConnectionString", "UseDevelopmentStorage=true")), (s, c) => s.AddFileStorage(c)));
    }

    [Fact]
    public void An_unusable_file_storage_setting_stops_the_start_up()
    {
        Assert.Contains("Storage:Blob:ServiceUri", Assert.Throws<InvalidOperationException>(() =>
            new ServiceCollection().AddFileStorage(Config(("Storage:Provider", "AzureBlob")))).Message);
        Assert.Contains("Local or AzureBlob", Assert.Throws<InvalidOperationException>(() =>
            new ServiceCollection().AddFileStorage(Config(("Storage:Provider", "S3")))).Message);
    }

    [Fact]
    public void Blob_keys_are_the_ones_the_storage_made()
    {
        Assert.Equal("a1/attachments/2026/11/f.pdf", AzureBlobFileStorage.Checked("a1/attachments/2026/11/f.pdf"));
        foreach (var bad in new[] { "", "/a/b.pdf", "a/../b.pdf", "a//b.pdf", @"a\b.pdf", "./a.pdf" })
        {
            Assert.Throws<InvalidOperationException>(() => AzureBlobFileStorage.Checked(bad));
        }
    }

    [Fact]
    public void Email_goes_through_azure_communication_services_only_when_chosen()
    {
        Assert.Equal(typeof(MailKitEmailSender), Implementation<IEmailSender>(Config(), (s, c) => s.AddEmailSender(c)));
        Assert.Equal(typeof(MailKitEmailSender), Implementation<IEmailSender>(Config(("Email:Mode", "Smtp")), (s, c) => s.AddEmailSender(c)));
        Assert.Equal(typeof(AzureCommunicationEmailSender), Implementation<IEmailSender>(Config(("Email:Mode", "acs")), (s, c) => s.AddEmailSender(c)));
    }

    // ---------------------------------------------------------------------------------------------
    // Tenant databases in the stamp's elastic pool
    // ---------------------------------------------------------------------------------------------

    [Fact]
    public void A_tenant_database_is_created_in_the_pool_with_backups_kept_in_the_region()
    {
        Assert.Null(ElasticPools.PoolName(Config()));
        Assert.Equal("tenants", ElasticPools.PoolName(Config(("Tenancy:ElasticPool", " tenants "))));
        Assert.Equal("CREATE DATABASE [Makhazin_T_ab12] (SERVICE_OBJECTIVE = ELASTIC_POOL(name = [tenants])) WITH BACKUP_STORAGE_REDUNDANCY = 'LOCAL';",
            ElasticPools.CreateDatabaseSql("Makhazin_T_ab12", "tenants", null));
        Assert.EndsWith("BACKUP_STORAGE_REDUNDANCY = 'ZONE';", ElasticPools.CreateDatabaseSql("db", "pool", "Zone"));
        Assert.StartsWith("CREATE DATABASE [we]]ird] (SERVICE_OBJECTIVE = ELASTIC_POOL(name = [p]]1]))", ElasticPools.CreateDatabaseSql("we]ird", "p]1", "local"));
        Assert.Contains("Local or Zone", Assert.Throws<InvalidOperationException>(() => ElasticPools.CreateDatabaseSql("db", "pool", "Geo")).Message);
    }

    // ---------------------------------------------------------------------------------------------
    // The PWA from the API's origin, and telemetry without personal data
    // ---------------------------------------------------------------------------------------------

    [Theory]
    [InlineData("main-5XKJ2Q7Z.js", true)]
    [InlineData("chunk-ABCDEFGH.js", true)]
    [InlineData("styles-Q2W3E4R5.css", true)]
    [InlineData("index.html", false)]
    [InlineData("ngsw.json", false)]
    [InlineData("ngsw-worker.js", false)]
    [InlineData("manifest.webmanifest", false)]
    [InlineData("favicon.ico", false)]
    public void Hashed_bundles_are_cached_for_a_year_and_the_shell_and_service_worker_never(string file, bool immutable) =>
        Assert.Equal(immutable ? "public, max-age=31536000, immutable" : "no-cache", WebClient.CacheControl(file));

    [Fact]
    public void Request_spans_lose_their_query_strings_and_full_urls()
    {
        using var activity = new Activity("GET /hubs/notifications");
        activity.SetTag("url.path", "/hubs/notifications");
        activity.SetTag("url.query", "access_token=secret&email=a@b.test");
        activity.SetTag("url.full", "https://eg.example.test/hubs/notifications?access_token=secret");
        Telemetry.Scrub(activity);
        Assert.Equal("/hubs/notifications", activity.GetTagItem("url.path"));
        Assert.All(Telemetry.Dropped, tag => Assert.Null(activity.GetTagItem(tag)));
    }
}
