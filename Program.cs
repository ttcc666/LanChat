using LanChat.Configuration;
using LanChat.Endpoints;
using LanChat.Extensions;
using LanChat.Hubs;

var cwd = Directory.GetCurrentDirectory();
var isSourceDevRoot = File.Exists(Path.Combine(cwd, "LanChat.csproj")) &&
                      Directory.Exists(Path.Combine(cwd, "wwwroot"));
var contentRootPath = isSourceDevRoot ? cwd : AppContext.BaseDirectory;

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = contentRootPath
});

var runtimeInfo = ServerRuntimeInfo.Initialize(builder.Environment.ContentRootPath);

builder.WebHost.ConfigureKestrel(options =>
{
    options.ListenAnyIP(runtimeInfo.HttpPort);
    if (runtimeInfo.HttpsPort.HasValue && runtimeInfo.LanHttpsCert is not null)
    {
        var cert = runtimeInfo.LanHttpsCert;
        options.ListenAnyIP(runtimeInfo.HttpsPort.Value, listenOptions => listenOptions.UseHttps(cert));
    }
    options.Limits.MaxRequestBodySize = ServerRuntimeInfo.MaxMultipartRequestBytes;
});

builder.Services.AddLanChatServices(runtimeInfo);

var app = builder.Build();

app.UseLanSecurityFilter();
app.UseDefaultFiles();
app.UseStaticFiles();
app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();

app.MapHub<ChatHub>("/hubs/chat");
app.MapAuthEndpoints();
app.MapSystemEndpoints();
app.MapFileTransferEndpoints();
app.MapAdminEndpoints();

app.RegisterStartupBanner(runtimeInfo);
app.Run();

public partial class Program { }
