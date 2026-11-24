using Makhazin.BuildingBlocks.Security;
using Makhazin.BuildingBlocks.Tenancy;
using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using MimeKit;

namespace Makhazin.BuildingBlocks.Infrastructure;

// ---------------------------------------------------------------------------------------------
// Files (ADR 0002): local disk by default, Azure Blob Storage on the Azure stamps (Cloud.cs, Storage:Provider).
// Files are never served from a public URL; downloads go through an authorized endpoint.
// ---------------------------------------------------------------------------------------------

public interface IFileStorage
{
    /// <summary>Stores <paramref name="content"/> and returns its storage key.</summary>
    Task<string> SaveAsync(Guid tenantId, string folder, string fileName, Stream content, CancellationToken ct = default);

    Task<Stream> OpenReadAsync(string key, CancellationToken ct = default);

    Task DeleteAsync(string key, CancellationToken ct = default);
}

public sealed class LocalFileStorage(IConfiguration configuration, IHostEnvironment environment) : IFileStorage
{
    private string Root => Path.GetFullPath(configuration["Storage:LocalRoot"] is { Length: > 0 } root
        ? root
        : Path.Combine(environment.ContentRootPath, "App_Data", "files"));

    public async Task<string> SaveAsync(Guid tenantId, string folder, string fileName, Stream content, CancellationToken ct = default)
    {
        var extension = Path.GetExtension(fileName).ToLowerInvariant();
        var key = $"{tenantId:N}/{folder}/{DateTime.UtcNow:yyyy/MM}/{Guid.NewGuid():N}{extension}";
        var path = PathOf(key);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        await using var file = File.Create(path);
        await content.CopyToAsync(file, ct);
        return key;
    }

    public Task<Stream> OpenReadAsync(string key, CancellationToken ct = default) =>
        Task.FromResult<Stream>(File.OpenRead(PathOf(key)));

    public Task DeleteAsync(string key, CancellationToken ct = default)
    {
        var path = PathOf(key);
        if (File.Exists(path))
        {
            File.Delete(path);
        }

        return Task.CompletedTask;
    }

    private string PathOf(string key)
    {
        var path = Path.GetFullPath(Path.Combine(Root, key));
        if (!path.StartsWith(Root, StringComparison.OrdinalIgnoreCase))
        {
            throw new InvalidOperationException("Invalid storage key.");
        }

        return path;
    }
}

// ---------------------------------------------------------------------------------------------
// Email (infrastructure, not an integration: PHASES section 2.2). SMTP in production, .eml files in
// a pickup folder in development, as in Doctory.
// ---------------------------------------------------------------------------------------------

public sealed record EmailAttachment(string FileName, string ContentType, byte[] Content);

public sealed record EmailMessage(
    IReadOnlyList<string> To,
    string Subject,
    string HtmlBody,
    string? TextBody = null,
    IReadOnlyList<string>? Cc = null,
    IReadOnlyList<EmailAttachment>? Attachments = null);

public interface IEmailSender
{
    Task SendAsync(EmailMessage message, CancellationToken ct = default);
}

public sealed class MailKitEmailSender(IConfiguration configuration, IHostEnvironment environment, ILogger<MailKitEmailSender> logger) : IEmailSender
{
    public async Task SendAsync(EmailMessage message, CancellationToken ct = default)
    {
        var mime = new MimeMessage();
        mime.From.Add(MailboxAddress.Parse(configuration["Email:From"] ?? "Makhazin <no-reply@makhazin.local>"));
        foreach (var to in message.To)
        {
            mime.To.Add(MailboxAddress.Parse(to));
        }

        foreach (var cc in message.Cc ?? [])
        {
            mime.Cc.Add(MailboxAddress.Parse(cc));
        }

        mime.Subject = message.Subject;
        var body = new BodyBuilder { HtmlBody = message.HtmlBody, TextBody = message.TextBody };
        foreach (var attachment in message.Attachments ?? [])
        {
            body.Attachments.Add(attachment.FileName, attachment.Content, ContentType.Parse(attachment.ContentType));
        }

        mime.Body = body.ToMessageBody();

        if (!string.Equals(configuration["Email:Mode"], "Smtp", StringComparison.OrdinalIgnoreCase))
        {
            var folder = Path.GetFullPath(configuration["Email:PickupFolder"] is { Length: > 0 } f
                ? f
                : Path.Combine(environment.ContentRootPath, "App_Data", "mail"));
            Directory.CreateDirectory(folder);
            var file = Path.Combine(folder, $"{DateTime.UtcNow:yyyyMMdd-HHmmss}-{Guid.NewGuid():N}.eml");
            await mime.WriteToAsync(file, ct);
            logger.LogInformation("Email \"{Subject}\" to {To} written to {File}", message.Subject, string.Join(", ", message.To), file);
            return;
        }

        using var client = new SmtpClient();
        await client.ConnectAsync(configuration["Email:Host"] ?? "localhost", int.Parse(configuration["Email:Port"] ?? "587"), SecureSocketOptions.StartTlsWhenAvailable, ct);
        if (configuration["Email:User"] is { Length: > 0 } user)
        {
            await client.AuthenticateAsync(user, configuration["Email:Password"] ?? "", ct);
        }

        await client.SendAsync(mime, ct);
        await client.DisconnectAsync(true, ct);
    }
}

// ---------------------------------------------------------------------------------------------
// Background work inside a tenant (outbox dispatch, purges, escalations).
// ---------------------------------------------------------------------------------------------

public interface ITenantScopeFactory
{
    /// <summary>A DI scope bound to <paramref name="tenantId"/>, acting as <paramref name="actorUserId"/> or the system.</summary>
    Task<AsyncServiceScope> CreateAsync(Guid tenantId, Guid? actorUserId = null, CancellationToken ct = default);

    /// <summary>A scope bound to an explicit tenant (used during provisioning, before the tenant is active).</summary>
    AsyncServiceScope Create(TenantInfo tenant, Guid? actorUserId = null);
}

public sealed class TenantScopeFactory(IServiceScopeFactory scopes, ITenantStore store) : ITenantScopeFactory
{
    public async Task<AsyncServiceScope> CreateAsync(Guid tenantId, Guid? actorUserId = null, CancellationToken ct = default)
    {
        var tenant = await store.FindByIdAsync(tenantId, ct) ?? throw new InvalidOperationException($"Tenant {tenantId} not found.");
        return Create(tenant, actorUserId);
    }

    public AsyncServiceScope Create(TenantInfo tenant, Guid? actorUserId = null)
    {
        var scope = scopes.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<TenantContext>().Set(tenant);
        scope.ServiceProvider.GetRequiredService<CurrentUser>().Impersonate(actorUserId, tenant.Id);
        return scope;
    }
}

public static class InfrastructureRegistration
{
    /// <summary>Files (<see cref="FileStorageProviders"/>), email (<see cref="EmailSenders"/>), tenant scopes and the clock.</summary>
    public static IServiceCollection AddMakhazinInfrastructure(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddFileStorage(configuration);
        services.AddEmailSender(configuration);
        services.AddSingleton<ITenantScopeFactory, TenantScopeFactory>();
        services.AddSingleton(TimeProvider.System);
        return services;
    }
}
