using Azure;
using Azure.Communication.Email;
using Azure.Core;
using Azure.Identity;
using Azure.Storage.Blobs;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using MimeKit;
using AcsAttachment = Azure.Communication.Email.EmailAttachment;
using AcsMessage = Azure.Communication.Email.EmailMessage;

namespace Makhazin.BuildingBlocks.Infrastructure;

// ---------------------------------------------------------------------------------------------
// The Azure stamp (ADR 0002). Each piece is switched on by its own setting; without it the local default stays (disk, .eml files).
// ---------------------------------------------------------------------------------------------

/// <summary>
/// The identity the API uses for Azure (Key Vault, Blob Storage, Communication Services): the Web App's managed identity when
/// <c>Azure:Credential</c> is <c>ManagedIdentity</c> (the stamp's setting; <c>Azure:ManagedIdentityClientId</c> for a user-assigned one),
/// else the developer chain (<c>az login</c>, Visual Studio). No keys or secrets are ever configured for these services.
/// </summary>
public static class AzureCredentials
{
    public static TokenCredential Create(IConfiguration configuration)
    {
        var clientId = configuration["Azure:ManagedIdentityClientId"] is { Length: > 0 } id ? id : null;
        if (string.Equals(configuration["Azure:Credential"], "ManagedIdentity", StringComparison.OrdinalIgnoreCase))
        {
            return new ManagedIdentityCredential(clientId is null ? ManagedIdentityId.SystemAssigned : ManagedIdentityId.FromUserAssignedClientId(clientId));
        }

        return new DefaultAzureCredential(new DefaultAzureCredentialOptions { ManagedIdentityClientId = clientId });
    }
}

/// <summary>
/// Chooses the <see cref="IFileStorage"/> of attachments and generated files from <c>Storage:Provider</c>:
/// <list type="bullet">
/// <item><c>Local</c> (the default): the disk under <c>Storage:LocalRoot</c>, else <c>App_Data/files</c>;</item>
/// <item><c>AzureBlob</c>: a blob container (<c>Storage:Blob:Container</c>, default <c>files</c>) of <c>Storage:Blob:ServiceUri</c> with the
/// managed identity, or of <c>Storage:Blob:ConnectionString</c> (Azurite in development).</item>
/// </list>
/// The storage keys have the same form in both (<c>{tenant}/{folder}/{yyyy}/{MM}/{id}{ext}</c>), so files move between them with a plain copy.
/// </summary>
public static class FileStorageProviders
{
    public const string Local = "Local";
    public const string AzureBlob = "AzureBlob";

    public static string Selected(IConfiguration configuration) =>
        configuration["Storage:Provider"]?.Trim() is { Length: > 0 } provider ? provider : Local;

    public static IServiceCollection AddFileStorage(this IServiceCollection services, IConfiguration configuration)
    {
        var provider = Selected(configuration);
        if (string.Equals(provider, Local, StringComparison.OrdinalIgnoreCase))
        {
            services.AddSingleton<IFileStorage, LocalFileStorage>();
        }
        else if (string.Equals(provider, AzureBlob, StringComparison.OrdinalIgnoreCase))
        {
            if (string.IsNullOrWhiteSpace(configuration["Storage:Blob:ServiceUri"]) && string.IsNullOrWhiteSpace(configuration["Storage:Blob:ConnectionString"]))
            {
                throw new InvalidOperationException("Storage:Provider is AzureBlob: set Storage:Blob:ServiceUri (managed identity) or Storage:Blob:ConnectionString (Azurite).");
            }

            services.AddSingleton<IFileStorage, AzureBlobFileStorage>();
        }
        else
        {
            throw new InvalidOperationException($"Storage:Provider is \"{provider}\": it must be {Local} or {AzureBlob}.");
        }

        return services;
    }
}

/// <summary>Files in an Azure Blob Storage container (private: downloads always go through an authorized endpoint).</summary>
public sealed class AzureBlobFileStorage : IFileStorage
{
    private readonly BlobContainerClient _container;
    private readonly Lazy<Task> _created;

    public AzureBlobFileStorage(IConfiguration configuration)
    {
        var name = configuration["Storage:Blob:Container"] is { Length: > 0 } c ? c : "files";
        _container = configuration["Storage:Blob:ConnectionString"] is { Length: > 0 } connection
            ? new BlobContainerClient(connection, name)
            : new BlobContainerClient(new Uri($"{configuration["Storage:Blob:ServiceUri"]!.TrimEnd('/')}/{name}"), AzureCredentials.Create(configuration));
        _created = new Lazy<Task>(() => _container.CreateIfNotExistsAsync());
    }

    public async Task<string> SaveAsync(Guid tenantId, string folder, string fileName, Stream content, CancellationToken ct = default)
    {
        await _created.Value;
        var extension = Path.GetExtension(fileName).ToLowerInvariant();
        var key = $"{tenantId:N}/{folder}/{DateTime.UtcNow:yyyy/MM}/{Guid.NewGuid():N}{extension}";
        await _container.GetBlobClient(Checked(key)).UploadAsync(content, overwrite: false, ct);
        return key;
    }

    public async Task<Stream> OpenReadAsync(string key, CancellationToken ct = default) =>
        await _container.GetBlobClient(Checked(key)).OpenReadAsync(cancellationToken: ct);

    public async Task DeleteAsync(string key, CancellationToken ct = default) =>
        await _container.GetBlobClient(Checked(key)).DeleteIfExistsAsync(cancellationToken: ct);

    /// <summary>Keys are made by <see cref="SaveAsync"/>; anything else (an absolute path, a parent segment) is refused.</summary>
    internal static string Checked(string key)
    {
        if (string.IsNullOrWhiteSpace(key) || key.StartsWith('/') || key.Contains('\\') || key.Split('/').Any(s => s is "" or "." or ".."))
        {
            throw new InvalidOperationException("Invalid storage key.");
        }

        return key;
    }
}

/// <summary>
/// Email through Azure Communication Services (<c>Email:Mode</c> = <c>Acs</c>): <c>Email:Acs:Endpoint</c> with the managed identity, or
/// <c>Email:Acs:ConnectionString</c> (a Key Vault secret). The sender is the address of <c>Email:From</c>, a verified domain of the resource.
/// ACS keeps email data in its data location (the UAE at most for the Saudi stamp, not the Kingdom): messages stay minimal, links rather than
/// documents where possible (ADR 0002).
/// </summary>
public sealed class AzureCommunicationEmailSender : IEmailSender
{
    private readonly EmailClient _client;
    private readonly string _from;
    private readonly ILogger<AzureCommunicationEmailSender> _logger;

    public AzureCommunicationEmailSender(IConfiguration configuration, ILogger<AzureCommunicationEmailSender> logger)
    {
        _logger = logger;
        _client = configuration["Email:Acs:ConnectionString"] is { Length: > 0 } connection
            ? new EmailClient(connection)
            : new EmailClient(new Uri(configuration["Email:Acs:Endpoint"]
                                      ?? throw new InvalidOperationException("Email:Mode is Acs: set Email:Acs:Endpoint or Email:Acs:ConnectionString.")),
                AzureCredentials.Create(configuration));
        _from = MailboxAddress.Parse(configuration["Email:From"] ?? throw new InvalidOperationException("Email:Mode is Acs: set Email:From.")).Address;
    }

    public async Task SendAsync(EmailMessage message, CancellationToken ct = default)
    {
        var recipients = new EmailRecipients(
            message.To.Select(t => new EmailAddress(MailboxAddress.Parse(t).Address)),
            (message.Cc ?? []).Select(c => new EmailAddress(MailboxAddress.Parse(c).Address)));
        var mail = new AcsMessage(_from, recipients, new EmailContent(message.Subject) { Html = message.HtmlBody, PlainText = message.TextBody });
        foreach (var attachment in message.Attachments ?? [])
        {
            mail.Attachments.Add(new AcsAttachment(attachment.FileName, attachment.ContentType, BinaryData.FromBytes(attachment.Content)));
        }

        // Queued by the service; delivery is not awaited (failures show in the resource's logs).
        var operation = await _client.SendAsync(WaitUntil.Started, mail, ct);
        _logger.LogInformation("Email queued with Azure Communication Services ({OperationId})", operation.Id);
    }
}

public static class EmailSenders
{
    /// <summary><c>Email:Mode</c>: <c>Pickup</c> (the default: .eml files), <c>Smtp</c> or <c>Acs</c> (Azure Communication Services).</summary>
    public static IServiceCollection AddEmailSender(this IServiceCollection services, IConfiguration configuration)
    {
        if (string.Equals(configuration["Email:Mode"], "Acs", StringComparison.OrdinalIgnoreCase))
        {
            services.AddSingleton<IEmailSender, AzureCommunicationEmailSender>();
        }
        else
        {
            services.AddSingleton<IEmailSender, MailKitEmailSender>();
        }

        return services;
    }
}
