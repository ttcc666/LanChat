using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Threading.RateLimiting;
using LanChat.Hubs;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.SignalR;
using Microsoft.AspNetCore.StaticFiles;

var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = args,
    ContentRootPath = AppContext.BaseDirectory
});

var preferredPort = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var envPort)
    ? envPort
    : 5000;
var listenPort = FindAvailablePort(preferredPort);

const long MaxUploadFileSizeBytes = 500L * 1024 * 1024;
const long MaxMultipartRequestBytes = MaxUploadFileSizeBytes + 10L * 1024 * 1024;

builder.WebHost.ConfigureKestrel(options =>
{
    options.ListenAnyIP(listenPort);
    options.Limits.MaxRequestBodySize = MaxMultipartRequestBytes;
});

builder.Services.Configure<FormOptions>(options =>
{
    options.MultipartBodyLengthLimit = MaxMultipartRequestBytes;
});

builder.Services.AddSingleton<SecurityOptions>();
builder.Services.AddSingleton<ChatStore>();
builder.Services.AddSingleton<QrCodeService>();
builder.Services.AddSingleton<FileCleanupService>();
builder.Services.AddHostedService(sp => sp.GetRequiredService<FileCleanupService>());

// Cookie 鉴权（基于 ASP.NET Core DataProtection 加密签名，防伪造且无需数据库）
builder.Services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(options =>
    {
        options.Cookie.Name = "LanChat.Auth";
        options.Cookie.HttpOnly = true;
        options.Cookie.SameSite = SameSiteMode.Lax;
        options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        options.ExpireTimeSpan = TimeSpan.FromDays(7);
        options.SlidingExpiration = true;
        options.Events.OnRedirectToLogin = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return Task.CompletedTask;
        };
        options.Events.OnRedirectToAccessDenied = ctx =>
        {
            ctx.Response.StatusCode = StatusCodes.Status403Forbidden;
            return Task.CompletedTask;
        };
    });

builder.Services.AddAuthorization();

// PIN 校验限流：同一 IP 每分钟最多尝试 8 次，防止暴力破解
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("pin-login", httpContext =>
    {
        var ip = httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        return RateLimitPartition.GetFixedWindowLimiter(
            partitionKey: ip,
            factory: _ => new FixedWindowRateLimiterOptions
            {
                PermitLimit = 8,
                Window = TimeSpan.FromMinutes(1),
                QueueLimit = 0
            });
    });
});

builder.Services.AddSignalR(options =>
{
    options.MaximumReceiveMessageSize = 256 * 1024;
    options.KeepAliveInterval = TimeSpan.FromSeconds(15);
    options.ClientTimeoutInterval = TimeSpan.FromSeconds(45);
});

var app = builder.Build();

var uploadsDir = Path.Combine(app.Environment.ContentRootPath, "Uploads");
Directory.CreateDirectory(uploadsDir);

// 1. 局域网私有网段白名单中间件（防止公网暴露）
app.Use(async (context, next) =>
{
    if (!LanIpFilter.IsAllowedLanIp(context.Connection.RemoteIpAddress))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsync("Forbidden: Only local network access is allowed.");
        return;
    }

    context.Response.Headers["X-Content-Type-Options"] = "nosniff";
    await next();
});

app.UseDefaultFiles();
app.UseStaticFiles();

app.UseRateLimiter();
app.UseAuthentication();
app.UseAuthorization();

var contentTypeProvider = new FileExtensionContentTypeProvider();

// 鉴权状态查询
app.MapGet("/api/auth/status", (HttpContext ctx) =>
{
    var isAuth = ctx.User.Identity?.IsAuthenticated == true;
    var userId = ctx.User.FindFirstValue(ClaimTypes.NameIdentifier);
    return Results.Ok(new
    {
        authenticated = isAuth,
        userId,
        maxUploadBytes = MaxUploadFileSizeBytes
    });
});

// PIN 口令登录（支持限流 + 服务端签发不可伪造 UserId）
app.MapPost("/api/auth/login", async (
    LoginRequest req,
    HttpContext ctx,
    SecurityOptions security) =>
{
    if (!security.VerifyPin(req.Pin))
    {
        return Results.Json(
            new { error = "入场口令错误，请核对主机控制台或扫码界面显示的 6 位 PIN 码" },
            statusCode: StatusCodes.Status401Unauthorized);
    }

    // 复用当前已认证的 userId 或生成新的服务端可信 userId
    var userId = ctx.User.Identity?.IsAuthenticated == true
        ? ctx.User.FindFirstValue(ClaimTypes.NameIdentifier)
        : null;
    userId ??= $"u_{Guid.NewGuid():N}"[..14];

    var claims = new[]
    {
        new Claim(ClaimTypes.NameIdentifier, userId)
    };
    var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
    var principal = new ClaimsPrincipal(identity);

    await ctx.SignInAsync(
        CookieAuthenticationDefaults.AuthenticationScheme,
        principal,
        new AuthenticationProperties { IsPersistent = true });

    return Results.Ok(new
    {
        authenticated = true,
        userId,
        maxUploadBytes = MaxUploadFileSizeBytes
    });
}).RequireRateLimiting("pin-login");

app.MapPost("/api/auth/logout", async (HttpContext ctx) =>
{
    await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.Ok(new { authenticated = false });
});

app.MapHub<ChatHub>("/hubs/chat");

// 获取局域网地址及带 PIN 的扫码二维码（需鉴权）
app.MapGet("/api/server-info", (string? ip, QrCodeService qrService, SecurityOptions security) =>
{
    var adapters = NetworkHelper.GetLanAddresses();
    var trimmedIp = ip?.Trim();
    var matchedAdapter = !string.IsNullOrWhiteSpace(trimmedIp)
        ? adapters.FirstOrDefault(a => string.Equals(a.Ip, trimmedIp, StringComparison.Ordinal))
        : null;
    var selectedIp = matchedAdapter?.Ip ?? adapters.FirstOrDefault()?.Ip ?? "127.0.0.1";

    var urlWithPin = $"http://{selectedIp}:{listenPort}/?pin={Uri.EscapeDataString(security.AccessPin)}";
    var qrSvg = qrService.GenerateSvg(urlWithPin);

    return Results.Ok(new
    {
        port = listenPort,
        selectedIp,
        pin = security.AccessPin,
        url = urlWithPin,
        qrSvg,
        endpoints = adapters.Select(a => new
        {
            ip = a.Ip,
            adapterName = a.AdapterName,
            adapterType = a.AdapterType,
            isWireless = a.IsWireless,
            url = $"http://{a.Ip}:{listenPort}/?pin={Uri.EscapeDataString(security.AccessPin)}"
        })
    });
}).RequireAuthorization();

// 局域网图片与文件上传接口（需鉴权，发送者身份严格取自服务端认证 Cookie）
app.MapPost("/api/upload", async (
    HttpRequest request,
    HttpContext httpContext,
    ChatStore store,
    IHubContext<ChatHub> hubContext,
    CancellationToken cancellationToken) =>
{
    var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(senderId))
        return Results.Unauthorized();

    var sender = store.GetUserById(senderId);
    if (sender is null)
        return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

    if (!request.HasFormContentType)
        return Results.BadRequest(new { error = "请求格式必须为 multipart/form-data" });

    if (request.ContentLength is > MaxMultipartRequestBytes)
        return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);

    IFormCollection form;
    try
    {
        form = await request.ReadFormAsync(cancellationToken);
    }
    catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
    {
        return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);
    }
    catch (InvalidDataException)
    {
        return Results.BadRequest(new { error = "上传请求体格式无效或已损坏" });
    }
    catch (OperationCanceledException)
    {
        return Results.StatusCode(499);
    }

    var file = form.Files.GetFile("file");
    var receiverId = form["receiverId"].ToString();
    var targetReceiver = string.IsNullOrWhiteSpace(receiverId) ? null : receiverId.Trim();

    if (targetReceiver is not null)
    {
        if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
            return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

        if (store.GetUserById(targetReceiver) is null)
            return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
    }

    if (file is null || file.Length == 0)
        return Results.BadRequest(new { error = "未选择有效文件" });

    if (file.Length > MaxUploadFileSizeBytes)
        return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);

    var originalName = Path.GetFileName(file.FileName);
    if (string.IsNullOrWhiteSpace(originalName))
        originalName = $"file_{DateTime.Now:HHmmss}";

    var ext = Path.GetExtension(originalName);
    if (ext.Length > 16) ext = string.Empty;

    var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
    var savePath = Path.Combine(uploadsDir, storedFileName);

    try
    {
        await using var stream = new FileStream(savePath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true);
        await file.CopyToAsync(stream, cancellationToken);
    }
    catch (OperationCanceledException)
    {
        try
        {
            if (File.Exists(savePath))
                File.Delete(savePath);
        }
        catch
        {
            // 忽略残留文件删除异常
        }
        return Results.StatusCode(499);
    }
    catch
    {
        try
        {
            if (File.Exists(savePath))
                File.Delete(savePath);
        }
        catch
        {
            // 忽略残留文件删除异常
        }
        throw;
    }

    var isImage = IsSafeRasterImageExtension(ext);
    if (!contentTypeProvider.TryGetContentType(originalName, out var detectedContentType))
    {
        detectedContentType = "application/octet-stream";
    }

    store.RegisterFile(new StoredFileMeta(
        StoredFileName: storedFileName,
        OriginalName: originalName,
        ContentType: detectedContentType,
        SenderId: sender.UserId,
        ReceiverId: targetReceiver,
        IsImage: isImage
    ));

    var fileUrl = isImage ? $"/api/download/{storedFileName}?inline=true" : $"/api/download/{storedFileName}";
    var downloadUrl = $"/api/download/{storedFileName}";

    var msg = new ChatMessage
    {
        SenderId = sender.UserId,
        SenderName = sender.DisplayName,
        SenderDevice = sender.DeviceType,
        ReceiverId = targetReceiver,
        Type = isImage ? "image" : "file",
        Content = originalName,
        FileName = originalName,
        FileSize = file.Length,
        FileUrl = fileUrl,
        DownloadUrl = downloadUrl
    };

    if (targetReceiver is null)
    {
        store.AddPublicMessage(msg);
        await hubContext.Clients.All.SendAsync("ReceiveMessage", msg);
    }
    else
    {
        store.AddPrivateMessage(msg);
        var conns = store.GetConnectionIds(sender.UserId)
            .Concat(store.GetConnectionIds(targetReceiver))
            .Distinct()
            .ToList();

        if (conns.Count > 0)
        {
            await hubContext.Clients.Clients(conns).SendAsync("ReceiveMessage", msg);
        }
    }

    return Results.Ok(msg);
}).RequireAuthorization();

// 受鉴权且防越权的文件下载/图片预览接口（彻底关闭裸 /uploads 访问）
app.MapGet("/api/download/{storedFileName}", IResult (
    string storedFileName,
    string? inline,
    HttpContext httpContext,
    ChatStore store) =>
{
    var requesterId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(requesterId))
        return TypedResults.Unauthorized();

    var safeStored = Path.GetFileName(storedFileName);
    var filePath = Path.Combine(uploadsDir, safeStored);
    if (!File.Exists(filePath))
        return TypedResults.NotFound("文件不存在或已被清理");

    var meta = store.GetFileMeta(safeStored);
    if (meta is null)
        return TypedResults.NotFound("文件元数据不存在或已被清理");

    if (!string.IsNullOrWhiteSpace(meta.ReceiverId))
    {
        // 私聊文件仅限发送者与接收者双方下载，防止第三方越权猜链
        var isParticipant = string.Equals(requesterId, meta.SenderId, StringComparison.Ordinal) ||
                            string.Equals(requesterId, meta.ReceiverId, StringComparison.Ordinal);
        if (!isParticipant)
            return TypedResults.Forbid();
    }

    var downloadName = meta.OriginalName;
    var contentType = meta.ContentType;
    var isInline = string.Equals(inline, "true", StringComparison.OrdinalIgnoreCase) || inline == "1";

    // 仅允许安全光栅图片内联渲染，其余格式（含 SVG/HTML）一律强制附件下载防 XSS
    if (isInline && meta.IsImage)
    {
        return TypedResults.PhysicalFile(filePath, contentType, enableRangeProcessing: true);
    }

    return TypedResults.PhysicalFile(filePath, contentType, fileDownloadName: downloadName, enableRangeProcessing: true);
}).RequireAuthorization();

app.Lifetime.ApplicationStarted.Register(() =>
{
    var qrService = app.Services.GetRequiredService<QrCodeService>();
    var security = app.Services.GetRequiredService<SecurityOptions>();
    var adapters = NetworkHelper.GetLanAddresses();
    var primary = adapters.FirstOrDefault();
    var primaryUrl = primary is not null
        ? $"http://{primary.Ip}:{listenPort}/?pin={Uri.EscapeDataString(security.AccessPin)}"
        : $"http://127.0.0.1:{listenPort}/?pin={Uri.EscapeDataString(security.AccessPin)}";

    Console.OutputEncoding = System.Text.Encoding.UTF8;
    Console.WriteLine();
    Console.WriteLine("============================================================");
    Console.WriteLine("  LanChat 局域网实时通讯服务已启动（已开启 PIN 鉴权）");
    Console.WriteLine("============================================================");
    Console.WriteLine($"  本机访问地址 : http://localhost:{listenPort}/?pin={security.AccessPin}");
    Console.WriteLine($"  手机扫码连接 : {primaryUrl}");
    Console.WriteLine($"  入场安全口令 : {security.AccessPin}");
    var cleanupService = app.Services.GetRequiredService<FileCleanupService>();
    Console.WriteLine($"  临时文件保留 : {cleanupService.FileTtl.TotalHours:0.##} 小时（超时自动清理）");

    if (adapters.Count > 1)
    {
        Console.WriteLine("  其他可用网卡 :");
        foreach (var item in adapters.Skip(1))
        {
            Console.WriteLine($"     - [{item.AdapterType}] {item.AdapterName}: http://{item.Ip}:{listenPort}/?pin={security.AccessPin}");
        }
    }

    Console.WriteLine("------------------------------------------------------------");
    Console.WriteLine("  手机与电脑连接【同一 Wi-Fi】，扫下方二维码即可免密自动加入：");
    Console.WriteLine();
    try
    {
        Console.WriteLine(qrService.GenerateConsoleQr(primaryUrl));
    }
    catch
    {
        // 忽略部分窄窗口终端渲染异常
    }
    Console.WriteLine("------------------------------------------------------------");
    Console.WriteLine("  提示：若手机无法打开页面，请允许 Windows 防火墙放行端口 " + listenPort);
    Console.WriteLine("============================================================");
    Console.WriteLine();
});

app.Run();

// 仅允许安全光栅图内联预览，排除 .svg 等可执行脚本格式
static bool IsSafeRasterImageExtension(string ext) =>
    ext.ToLowerInvariant() is ".jpg" or ".jpeg" or ".png" or ".gif" or ".webp" or ".bmp";

static int FindAvailablePort(int startPort)
{
    for (var port = startPort; port < startPort + 50; port++)
    {
        try
        {
            using var listener = new TcpListener(IPAddress.Any, port);
            listener.Start();
            listener.Stop();
            return port;
        }
        catch (SocketException)
        {
            // 端口被占用，尝试下一个
        }
    }
    return startPort;
}

public record LoginRequest(string Pin);
