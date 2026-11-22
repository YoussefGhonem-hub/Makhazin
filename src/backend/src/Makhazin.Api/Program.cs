using Makhazin.Api;
using Serilog;

Log.Logger = new LoggerConfiguration().WriteTo.Console().CreateBootstrapLogger();

try
{
    var builder = WebApplication.CreateBuilder(args);
    builder.AddMakhazin();
    var app = builder.Build();
    app.UseMakhazin();

    // Commands (run instead of the web server): migrate, seed-platform-admin.
    if (await Commands.TryRunAsync(app, args))
    {
        return 0;
    }

    await app.PrepareAsync();
    await app.RunAsync();
    return 0;
}
catch (Exception ex) when (ex is not HostAbortedException)
{
    Log.Fatal(ex, "The API stopped");
    return 1;
}
finally
{
    await Log.CloseAndFlushAsync();
}

/// <summary>For WebApplicationFactory in the integration tests.</summary>
public partial class Program;
