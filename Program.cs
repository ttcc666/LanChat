using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text.Json;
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

// 自动准备自签名局域网 HTTPS 证书（为手机语音录制、WebRTC 音视频通话/屏幕共享提供安全上下文）
int? httpsPort = null;
X509Certificate2? lanHttpsCert = null;
try
{
    var lanIps = NetworkHelper.GetLanAddresses().Select(a => a.Ip).ToList();
    lanHttpsCert = SelfSignedCertProvider.LoadOrCreateLanCert(AppContext.BaseDirectory, lanIps);
    httpsPort = FindAvailablePort(listenPort + 1);
}
catch
{
    lanHttpsCert = null;
    httpsPort = null;
}

const long MaxUploadFileSizeBytes = 500L * 1024 * 1024;
const long MaxMultipartRequestBytes = MaxUploadFileSizeBytes + 10L * 1024 * 1024;
const long MaxChunkedFileSizeBytes = 4L * 1024 * 1024 * 1024; // 分片上传支持最大 4 GB
const long MaxChunkSizeBytes = 20L * 1024 * 1024;

builder.WebHost.ConfigureKestrel(options =>
{
    options.ListenAnyIP(listenPort);
    if (httpsPort.HasValue && lanHttpsCert is not null)
    {
        var cert = lanHttpsCert;
        options.ListenAnyIP(httpsPort.Value, listenOptions => listenOptions.UseHttps(cert));
    }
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
var chunksRootDir = Path.Combine(uploadsDir, ".chunks");
Directory.CreateDirectory(uploadsDir);
Directory.CreateDirectory(chunksRootDir);

var securityOptions = app.Services.GetRequiredService<SecurityOptions>();

// 1. 局域网私有网段白名单 + 主机封禁黑名单中间件
app.Use(async (context, next) =>
{
    var remoteIp = context.Connection.RemoteIpAddress;
    if (!LanIpFilter.IsAllowedLanIp(remoteIp))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsync("Forbidden: Only local network access is allowed.");
        return;
    }

    if (!LanIpFilter.IsLoopback(remoteIp) && securityOptions.IsIpBlocked(remoteIp))
    {
        context.Response.StatusCode = StatusCodes.Status403Forbidden;
        await context.Response.WriteAsync("Forbidden: Access denied by host.");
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
app.MapGet("/api/auth/status", async (HttpContext ctx, SecurityOptions security) =>
{
    var isAuth = ctx.User.Identity?.IsAuthenticated == true;
    var userId = ctx.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (isAuth && !string.IsNullOrWhiteSpace(userId) && security.IsUserRevoked(userId))
    {
        await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
        isAuth = false;
        userId = null;
    }

    return Results.Ok(new
    {
        authenticated = isAuth,
        userId,
        isHost = LanIpFilter.IsLoopback(ctx.Connection.RemoteIpAddress),
        maxUploadBytes = MaxUploadFileSizeBytes,
        maxChunkedBytes = MaxChunkedFileSizeBytes,
        httpsPort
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

    // 若之前仅被踢出（未被封禁 IP），凭借有效 PIN 重新登录后恢复会话权限
    security.RestoreUser(userId);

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
        isHost = LanIpFilter.IsLoopback(ctx.Connection.RemoteIpAddress),
        maxUploadBytes = MaxUploadFileSizeBytes,
        maxChunkedBytes = MaxChunkedFileSizeBytes,
        httpsPort
    });
}).RequireRateLimiting("pin-login");

app.MapPost("/api/auth/logout", async (HttpContext ctx) =>
{
    await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
    return Results.Ok(new { authenticated = false });
});

app.MapHub<ChatHub>("/hubs/chat");

// 获取局域网地址及带 PIN 的扫码二维码（支持 HTTP / HTTPS 切换）
app.MapGet("/api/server-info", (string? ip, bool? useHttps, QrCodeService qrService, SecurityOptions security) =>
{
    var adapters = NetworkHelper.GetLanAddresses();
    var trimmedIp = ip?.Trim();
    var matchedAdapter = !string.IsNullOrWhiteSpace(trimmedIp)
        ? adapters.FirstOrDefault(a => string.Equals(a.Ip, trimmedIp, StringComparison.Ordinal))
        : null;
    var selectedIp = matchedAdapter?.Ip ?? adapters.FirstOrDefault()?.Ip ?? "127.0.0.1";
    var escapedPin = Uri.EscapeDataString(security.AccessPin);

    var httpUrl = $"http://{selectedIp}:{listenPort}/?pin={escapedPin}";
    var httpsUrl = httpsPort.HasValue
        ? $"https://{selectedIp}:{httpsPort.Value}/?pin={escapedPin}"
        : null;

    var activeUrl = (useHttps == true && httpsUrl is not null) ? httpsUrl : httpUrl;
    var qrSvg = qrService.GenerateSvg(activeUrl);

    return Results.Ok(new
    {
        port = listenPort,
        httpsPort,
        selectedIp,
        pin = security.AccessPin,
        url = activeUrl,
        httpUrl,
        httpsUrl,
        isHttpsQr = useHttps == true && httpsUrl is not null,
        qrSvg,
        endpoints = adapters.Select(a => new
        {
            ip = a.Ip,
            adapterName = a.AdapterName,
            adapterType = a.AdapterType,
            isWireless = a.IsWireless,
            url = $"http://{a.Ip}:{listenPort}/?pin={escapedPin}",
            httpsUrl = httpsPort.HasValue ? $"https://{a.Ip}:{httpsPort.Value}/?pin={escapedPin}" : null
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
    var replyToId = form["replyToId"].ToString();
    var replyQuote = store.FindReplyQuote(replyToId, sender.UserId, targetReceiver);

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

    var msgType = DetectMediaType(ext);
    var isImage = msgType == "image";
    var isPlayableMedia = msgType is "video" or "audio";
    if (!contentTypeProvider.TryGetContentType(originalName, out var detectedContentType))
    {
        detectedContentType = GetFallbackMediaContentType(ext);
    }

    var sha256Hex = await ComputeFileSha256Async(savePath, cancellationToken);

    store.RegisterFile(new StoredFileMeta(
        StoredFileName: storedFileName,
        OriginalName: originalName,
        ContentType: detectedContentType,
        SenderId: sender.UserId,
        ReceiverId: targetReceiver,
        IsImage: isImage || isPlayableMedia,
        Sha256: sha256Hex,
        FileSize: file.Length
    ));

    var fileUrl = (isImage || isPlayableMedia)
        ? $"/api/download/{storedFileName}?inline=true"
        : $"/api/download/{storedFileName}";
    var downloadUrl = $"/api/download/{storedFileName}";

    var msg = new ChatMessage
    {
        SenderId = sender.UserId,
        SenderName = sender.DisplayName,
        SenderDevice = sender.DeviceType,
        ReceiverId = targetReceiver,
        Type = msgType,
        Content = originalName,
        FileName = originalName,
        FileSize = file.Length,
        StoredFileName = storedFileName,
        FileUrl = fileUrl,
        DownloadUrl = downloadUrl,
        ReplyTo = replyQuote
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

    // 仅允许安全光栅图及音视频格式内联播放，其余格式（含 SVG/HTML）一律强制附件下载防 XSS
    var safeInlineExt = DetectMediaType(Path.GetExtension(downloadName)) is "image" or "video" or "audio";
    if (isInline && meta.IsImage && safeInlineExt)
    {
        return TypedResults.PhysicalFile(filePath, contentType, enableRangeProcessing: true);
    }

    return TypedResults.PhysicalFile(filePath, contentType, fileDownloadName: downloadName, enableRangeProcessing: true);
}).RequireAuthorization();

// ==================== 大文件分片断点续传接口（最大支持 4 GB） ====================

app.MapPost("/api/upload/chunk/init", async (
    ChunkInitRequest req,
    HttpContext httpContext,
    ChatStore store) =>
{
    var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(senderId))
        return Results.Unauthorized();

    var sender = store.GetUserById(senderId);
    if (sender is null)
        return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

    if (req.FileSize <= 0 || req.FileSize > MaxChunkedFileSizeBytes)
        return Results.Json(new { error = "分片上传单个文件大小需在 1 B ~ 4 GB 之间" }, statusCode: StatusCodes.Status413PayloadTooLarge);

    if (req.TotalChunks is < 1 or > 2000)
        return Results.BadRequest(new { error = "分片数量超出允许范围（1 ~ 2000）" });

    var targetReceiver = string.IsNullOrWhiteSpace(req.ReceiverId) ? null : req.ReceiverId.Trim();
    if (targetReceiver is not null)
    {
        if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
            return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

        if (store.GetUserById(targetReceiver) is null)
            return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
    }

    var originalName = Path.GetFileName(req.FileName);
    if (string.IsNullOrWhiteSpace(originalName))
        originalName = $"file_{DateTime.Now:HHmmss}";

    var uploadId = SanitizeUploadId(req.UploadId);
    if (string.IsNullOrEmpty(uploadId))
        uploadId = $"chk_{Guid.NewGuid():N}";

    var sessionDir = Path.Combine(chunksRootDir, uploadId);
    var metaPath = Path.Combine(sessionDir, "meta.json");

    if (File.Exists(metaPath))
    {
        try
        {
            var existing = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath));
            if (existing is not null &&
                string.Equals(existing.SenderId, sender.UserId, StringComparison.Ordinal) &&
                existing.FileSize == req.FileSize &&
                existing.TotalChunks == req.TotalChunks &&
                string.Equals(existing.OriginalName, originalName, StringComparison.Ordinal))
            {
                var uploaded = GetUploadedChunkIndices(sessionDir, existing.TotalChunks);
                return Results.Ok(new { uploadId, uploadedChunks = uploaded, resumed = uploaded.Count > 0 });
            }
        }
        catch
        {
            // 损坏的元数据则重建新会话
        }

        uploadId = $"chk_{Guid.NewGuid():N}";
        sessionDir = Path.Combine(chunksRootDir, uploadId);
        metaPath = Path.Combine(sessionDir, "meta.json");
    }

    Directory.CreateDirectory(sessionDir);
    var meta = new ChunkUploadMeta(
        UploadId: uploadId,
        SenderId: sender.UserId,
        OriginalName: originalName,
        FileSize: req.FileSize,
        TotalChunks: req.TotalChunks,
        ReceiverId: targetReceiver,
        ReplyToId: string.IsNullOrWhiteSpace(req.ReplyToId) ? null : req.ReplyToId.Trim(),
        CreatedAt: DateTimeOffset.UtcNow
    );
    await File.WriteAllTextAsync(metaPath, JsonSerializer.Serialize(meta));

    return Results.Ok(new { uploadId, uploadedChunks = Array.Empty<int>(), resumed = false });
}).RequireAuthorization();

app.MapGet("/api/upload/chunk/status/{uploadId}", async (
    string uploadId,
    HttpContext httpContext) =>
{
    var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(senderId))
        return Results.Unauthorized();

    var safeId = SanitizeUploadId(uploadId);
    if (string.IsNullOrEmpty(safeId))
        return Results.BadRequest(new { error = "无效的上传任务 ID" });

    var sessionDir = Path.Combine(chunksRootDir, safeId);
    var metaPath = Path.Combine(sessionDir, "meta.json");
    if (!File.Exists(metaPath))
        return Results.NotFound(new { error = "分片任务不存在或已过期" });

    var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath));
    if (meta is null || !string.Equals(meta.SenderId, senderId, StringComparison.Ordinal))
        return Results.Forbid();

    var uploaded = GetUploadedChunkIndices(sessionDir, meta.TotalChunks);
    return Results.Ok(new { uploadId = safeId, uploadedChunks = uploaded });
}).RequireAuthorization();

app.MapPost("/api/upload/chunk", async (
    HttpRequest request,
    HttpContext httpContext,
    CancellationToken cancellationToken) =>
{
    var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(senderId))
        return Results.Unauthorized();

    if (!request.HasFormContentType)
        return Results.BadRequest(new { error = "请求格式必须为 multipart/form-data" });

    IFormCollection form;
    try
    {
        form = await request.ReadFormAsync(cancellationToken);
    }
    catch (OperationCanceledException)
    {
        return Results.StatusCode(499);
    }

    var safeId = SanitizeUploadId(form["uploadId"].ToString());
    if (string.IsNullOrEmpty(safeId))
        return Results.BadRequest(new { error = "无效的上传任务 ID" });

    if (!int.TryParse(form["index"].ToString(), out var index))
        return Results.BadRequest(new { error = "无效的分片索引" });

    var chunkFile = form.Files.GetFile("chunk");
    if (chunkFile is null || chunkFile.Length == 0 || chunkFile.Length > MaxChunkSizeBytes)
        return Results.BadRequest(new { error = "分片数据无效或超过单片 20 MB 上限" });

    var sessionDir = Path.Combine(chunksRootDir, safeId);
    var metaPath = Path.Combine(sessionDir, "meta.json");
    if (!File.Exists(metaPath))
        return Results.NotFound(new { error = "分片任务不存在或已过期" });

    var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath, cancellationToken));
    if (meta is null || !string.Equals(meta.SenderId, senderId, StringComparison.Ordinal))
        return Results.Forbid();

    if (index < 0 || index >= meta.TotalChunks)
        return Results.BadRequest(new { error = "分片索引越界" });

    var partPath = Path.Combine(sessionDir, $"{index:D6}.part");
    var tmpPath = Path.Combine(sessionDir, $"{index:D6}_{Guid.NewGuid():N}.tmp");

    try
    {
        await using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
        {
            await chunkFile.CopyToAsync(fs, cancellationToken);
        }
        File.Move(tmpPath, partPath, overwrite: true);
    }
    catch (OperationCanceledException)
    {
        try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { }
        return Results.StatusCode(499);
    }
    catch
    {
        try { if (File.Exists(tmpPath)) File.Delete(tmpPath); } catch { }
        throw;
    }

    return Results.Ok(new { uploadId = safeId, index, received = true });
}).RequireAuthorization();

app.MapPost("/api/upload/chunk/complete", async (
    ChunkCompleteRequest req,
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

    var safeId = SanitizeUploadId(req.UploadId);
    if (string.IsNullOrEmpty(safeId))
        return Results.BadRequest(new { error = "无效的上传任务 ID" });

    var sessionDir = Path.Combine(chunksRootDir, safeId);
    var metaPath = Path.Combine(sessionDir, "meta.json");
    if (!File.Exists(metaPath))
        return Results.NotFound(new { error = "分片任务不存在或已过期" });

    var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath, cancellationToken));
    if (meta is null || !string.Equals(meta.SenderId, sender.UserId, StringComparison.Ordinal))
        return Results.Forbid();

    for (var i = 0; i < meta.TotalChunks; i++)
    {
        if (!File.Exists(Path.Combine(sessionDir, $"{i:D6}.part")))
            return Results.BadRequest(new { error = $"缺少第 {i + 1} 个分片，请继续上传" });
    }

    var ext = Path.GetExtension(meta.OriginalName);
    if (ext.Length > 16) ext = string.Empty;
    var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
    var savePath = Path.Combine(uploadsDir, storedFileName);

    long totalWritten = 0;
    try
    {
        await using var output = new FileStream(savePath, FileMode.Create, FileAccess.Write, FileShare.None, 262144, useAsync: true);
        for (var i = 0; i < meta.TotalChunks; i++)
        {
            var partPath = Path.Combine(sessionDir, $"{i:D6}.part");
            await using var partStream = new FileStream(partPath, FileMode.Open, FileAccess.Read, FileShare.Read, 262144, useAsync: true);
            totalWritten += partStream.Length;
            if (totalWritten > MaxChunkedFileSizeBytes)
                throw new InvalidOperationException("合并后文件超过 4 GB 上限");
            await partStream.CopyToAsync(output, cancellationToken);
        }
    }
    catch (OperationCanceledException)
    {
        try { if (File.Exists(savePath)) File.Delete(savePath); } catch { }
        return Results.StatusCode(499);
    }
    catch
    {
        try { if (File.Exists(savePath)) File.Delete(savePath); } catch { }
        throw;
    }

    try
    {
        Directory.Delete(sessionDir, recursive: true);
    }
    catch
    {
        // 清理失败将由后台任务回收
    }

    var msgType = DetectMediaType(ext);
    var isImage = msgType == "image";
    var isPlayableMedia = msgType is "video" or "audio";
    if (!contentTypeProvider.TryGetContentType(meta.OriginalName, out var detectedContentType))
    {
        detectedContentType = GetFallbackMediaContentType(ext);
    }

    var sha256Hex = totalWritten <= 512L * 1024 * 1024
        ? await ComputeFileSha256Async(savePath, cancellationToken)
        : null;

    store.RegisterFile(new StoredFileMeta(
        StoredFileName: storedFileName,
        OriginalName: meta.OriginalName,
        ContentType: detectedContentType,
        SenderId: sender.UserId,
        ReceiverId: meta.ReceiverId,
        IsImage: isImage || isPlayableMedia,
        Sha256: sha256Hex,
        FileSize: totalWritten
    ));

    var fileUrl = (isImage || isPlayableMedia)
        ? $"/api/download/{storedFileName}?inline=true"
        : $"/api/download/{storedFileName}";
    var downloadUrl = $"/api/download/{storedFileName}";
    var replyQuote = store.FindReplyQuote(meta.ReplyToId, sender.UserId, meta.ReceiverId);

    var msg = new ChatMessage
    {
        SenderId = sender.UserId,
        SenderName = sender.DisplayName,
        SenderDevice = sender.DeviceType,
        ReceiverId = meta.ReceiverId,
        Type = msgType,
        Content = meta.OriginalName,
        FileName = meta.OriginalName,
        FileSize = totalWritten,
        StoredFileName = storedFileName,
        FileUrl = fileUrl,
        DownloadUrl = downloadUrl,
        ReplyTo = replyQuote
    };

    if (meta.ReceiverId is null)
    {
        store.AddPublicMessage(msg);
        await hubContext.Clients.All.SendAsync("ReceiveMessage", msg);
    }
    else
    {
        store.AddPrivateMessage(msg);
        var conns = store.GetConnectionIds(sender.UserId)
            .Concat(store.GetConnectionIds(meta.ReceiverId))
            .Distinct()
            .ToList();

        if (conns.Count > 0)
        {
            await hubContext.Clients.Clients(conns).SendAsync("ReceiveMessage", msg);
        }
    }

    return Results.Ok(msg);
}).RequireAuthorization();

// ==================== 文件秒传（SHA-256 哈希去重，零网络传输） ====================

app.MapPost("/api/upload/instant", async (
    InstantUploadRequest req,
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

    if (string.IsNullOrWhiteSpace(req.Sha256) || req.Sha256.Trim().Length != 64 || req.FileSize <= 0)
        return Results.Ok(new { matched = false });

    var targetReceiver = string.IsNullOrWhiteSpace(req.ReceiverId) ? null : req.ReceiverId.Trim();
    if (targetReceiver is not null)
    {
        if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
            return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

        if (store.GetUserById(targetReceiver) is null)
            return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
    }

    var matchedMeta = store.FindFileByHash(req.Sha256, req.FileSize);
    if (matchedMeta is null)
        return Results.Ok(new { matched = false });

    var sourcePath = Path.Combine(uploadsDir, Path.GetFileName(matchedMeta.StoredFileName));
    if (!File.Exists(sourcePath))
        return Results.Ok(new { matched = false });

    var originalName = Path.GetFileName(req.FileName);
    if (string.IsNullOrWhiteSpace(originalName))
        originalName = matchedMeta.OriginalName;

    var ext = Path.GetExtension(originalName);
    if (ext.Length > 16) ext = string.Empty;
    var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
    var destPath = Path.Combine(uploadsDir, storedFileName);

    await using (var src = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true))
    await using (var dst = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072, useAsync: true))
    {
        await src.CopyToAsync(dst, cancellationToken);
    }

    var msgType = DetectMediaType(ext);
    var isImage = msgType == "image";
    var isPlayableMedia = msgType is "video" or "audio";
    if (!contentTypeProvider.TryGetContentType(originalName, out var detectedContentType))
    {
        detectedContentType = GetFallbackMediaContentType(ext);
    }

    store.RegisterFile(new StoredFileMeta(
        StoredFileName: storedFileName,
        OriginalName: originalName,
        ContentType: detectedContentType,
        SenderId: sender.UserId,
        ReceiverId: targetReceiver,
        IsImage: isImage || isPlayableMedia,
        Sha256: req.Sha256.Trim().ToLowerInvariant(),
        FileSize: req.FileSize
    ));

    var fileUrl = (isImage || isPlayableMedia)
        ? $"/api/download/{storedFileName}?inline=true"
        : $"/api/download/{storedFileName}";
    var downloadUrl = $"/api/download/{storedFileName}";
    var replyQuote = store.FindReplyQuote(req.ReplyToId, sender.UserId, targetReceiver);

    var msg = new ChatMessage
    {
        SenderId = sender.UserId,
        SenderName = sender.DisplayName,
        SenderDevice = sender.DeviceType,
        ReceiverId = targetReceiver,
        Type = msgType,
        Content = originalName,
        FileName = originalName,
        FileSize = req.FileSize,
        StoredFileName = storedFileName,
        FileUrl = fileUrl,
        DownloadUrl = downloadUrl,
        ReplyTo = replyQuote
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

    return Results.Ok(new { matched = true, message = msg });
}).RequireAuthorization();

// ==================== 导出局域网自签名公钥证书 (.cer) ====================

app.MapGet("/api/cert/download", () =>
{
    if (lanHttpsCert is null)
        return Results.NotFound(new { error = "当前未启用自签名 HTTPS 证书" });

    var derBytes = SelfSignedCertProvider.ExportPublicCertDer(lanHttpsCert);
    return Results.File(
        derBytes,
        contentType: "application/pkix-cert",
        fileDownloadName: "lanchat-lan.cer");
});

// ==================== 批量文件 ZIP 打包下载 ====================

app.MapPost("/api/download/zip", async (
    ZipDownloadRequest req,
    HttpContext httpContext,
    ChatStore store,
    CancellationToken cancellationToken) =>
{
    var requesterId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(requesterId))
        return Results.Unauthorized();

    if (req.StoredFileNames is null || req.StoredFileNames.Count == 0)
        return Results.BadRequest(new { error = "请至少选择一个文件" });

    var distinctNames = req.StoredFileNames
        .Where(n => !string.IsNullOrWhiteSpace(n))
        .Select(n => Path.GetFileName(n)!)
        .Where(n => !string.IsNullOrWhiteSpace(n))
        .Distinct(StringComparer.Ordinal)
        .Take(50)
        .ToList();

    var validFiles = new List<(string FilePath, string OriginalName)>();
    foreach (var safeName in distinctNames)
    {
        var filePath = Path.Combine(uploadsDir, safeName);
        if (!File.Exists(filePath))
            continue;

        var meta = store.GetFileMeta(safeName);
        if (meta is null)
            continue;

        if (!string.IsNullOrWhiteSpace(meta.ReceiverId))
        {
            var isParticipant = string.Equals(requesterId, meta.SenderId, StringComparison.Ordinal) ||
                                string.Equals(requesterId, meta.ReceiverId, StringComparison.Ordinal);
            if (!isParticipant)
                return Results.Forbid();
        }

        validFiles.Add((filePath, meta.OriginalName));
    }

    if (validFiles.Count == 0)
        return Results.NotFound(new { error = "所选文件均不存在或已被清理" });

    var tempZipPath = Path.Combine(chunksRootDir, $"batch_{Guid.NewGuid():N}.zip");
    try
    {
        var usedEntryNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        await using (var zipFs = new FileStream(tempZipPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072, useAsync: true))
        using (var archive = new ZipArchive(zipFs, ZipArchiveMode.Create, leaveOpen: false))
        {
            foreach (var (filePath, originalName) in validFiles)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var entryName = MakeUniqueZipEntryName(originalName, usedEntryNames);
                var entry = archive.CreateEntry(entryName, CompressionLevel.Fastest);
                await using var entryStream = entry.Open();
                await using var srcStream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true);
                await srcStream.CopyToAsync(entryStream, cancellationToken);
            }
        }
    }
    catch (OperationCanceledException)
    {
        try { if (File.Exists(tempZipPath)) File.Delete(tempZipPath); } catch { }
        return Results.StatusCode(499);
    }
    catch
    {
        try { if (File.Exists(tempZipPath)) File.Delete(tempZipPath); } catch { }
        throw;
    }

    httpContext.Response.OnCompleted(() =>
    {
        try { if (File.Exists(tempZipPath)) File.Delete(tempZipPath); } catch { }
        return Task.CompletedTask;
    });

    return Results.File(
        tempZipPath,
        contentType: "application/zip",
        fileDownloadName: $"LanChat_Files_{DateTime.Now:yyyyMMdd_HHmmss}.zip");
}).RequireAuthorization();

// ==================== 主机管理员接口（仅限本机 Loopback 访问） ====================

app.MapGet("/api/admin/overview", (
    HttpContext httpContext,
    ChatStore store,
    SecurityOptions security) =>
{
    if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
        return Results.Forbid();

    var stats = store.GetUploadStats();
    return Results.Ok(new
    {
        pin = security.AccessPin,
        stats = new
        {
            fileCount = stats.FileCount,
            totalBytes = stats.TotalBytes,
            chunkSessions = stats.ChunkSessions
        },
        users = store.GetAllUsers(),
        blockedIps = security.GetBlockedIps()
    });
}).RequireAuthorization();

app.MapPost("/api/admin/rotate-pin", (
    HttpContext httpContext,
    SecurityOptions security) =>
{
    if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
        return Results.Forbid();

    var newPin = security.RotatePin();
    return Results.Ok(new { pin = newPin });
}).RequireAuthorization();

app.MapPost("/api/admin/kick", async (
    AdminKickRequest req,
    HttpContext httpContext,
    ChatStore store,
    SecurityOptions security,
    IHubContext<ChatHub> hubContext) =>
{
    if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
        return Results.Forbid();

    var hostUserId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
    if (string.IsNullOrWhiteSpace(req.UserId) || string.Equals(req.UserId, hostUserId, StringComparison.Ordinal))
        return Results.BadRequest(new { error = "不能踢出本机管理员会话" });

    var (kickedUser, connIds) = store.KickUser(req.UserId);
    if (kickedUser is null)
        return Results.NotFound(new { error = "目标设备不存在" });

    security.RevokeUser(kickedUser.UserId);
    var blocked = false;
    if (req.BlockIp && !string.IsNullOrWhiteSpace(kickedUser.IpAddress) && kickedUser.IpAddress is not ("127.0.0.1" or "::1" or "未知"))
    {
        security.BlockIp(kickedUser.IpAddress);
        blocked = true;
    }

    if (connIds.Count > 0)
    {
        var reason = blocked
            ? "您已被主机管理员移出并封禁 IP 访问"
            : "您已被主机管理员移出当前局域网会话";
        await hubContext.Clients.Clients(connIds).SendAsync("ForceDisconnected", new { reason, blocked });
    }

    await hubContext.Clients.All.SendAsync("UsersUpdated", store.GetAllUsers());
    return Results.Ok(new { kicked = true, blocked, userId = kickedUser.UserId });
}).RequireAuthorization();

app.MapPost("/api/admin/unblock", (
    AdminUnblockRequest req,
    HttpContext httpContext,
    SecurityOptions security) =>
{
    if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
        return Results.Forbid();

    if (string.IsNullOrWhiteSpace(req.Ip))
        return Results.BadRequest(new { error = "请提供要解封的 IP" });

    security.UnblockIp(req.Ip);
    return Results.Ok(new { unblocked = true, ip = req.Ip.Trim() });
}).RequireAuthorization();

app.MapPost("/api/admin/clear-uploads", (
    HttpContext httpContext,
    ChatStore store) =>
{
    if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
        return Results.Forbid();

    var deletedCount = store.ClearAllUploads();
    return Results.Ok(new { deletedCount });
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
    if (httpsPort.HasValue && primary is not null)
    {
        Console.WriteLine($"  HTTPS安全入口: https://{primary.Ip}:{httpsPort.Value}/?pin={security.AccessPin} (供语音/WebRTC)");
    }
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

// 仅允许安全光栅图、视频与音频内联预览，排除 .svg/.html 等可执行脚本格式
static string DetectMediaType(string ext) => ext.ToLowerInvariant() switch
{
    ".jpg" or ".jpeg" or ".png" or ".gif" or ".webp" or ".bmp" => "image",
    ".mp4" or ".webm" or ".mov" or ".m4v" => "video",
    ".mp3" or ".wav" or ".ogg" or ".m4a" or ".aac" or ".flac" => "audio",
    _ => "file"
};

static string GetFallbackMediaContentType(string ext) => ext.ToLowerInvariant() switch
{
    ".mp4" or ".m4v" => "video/mp4",
    ".webm" => "video/webm",
    ".mov" => "video/quicktime",
    ".mp3" => "audio/mpeg",
    ".wav" => "audio/wav",
    ".ogg" => "audio/ogg",
    ".m4a" => "audio/mp4",
    ".aac" => "audio/aac",
    ".flac" => "audio/flac",
    _ => "application/octet-stream"
};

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

static string SanitizeUploadId(string? raw)
{
    if (string.IsNullOrWhiteSpace(raw))
        return string.Empty;

    var trimmed = raw.Trim();
    if (trimmed.Length is < 8 or > 64)
        return string.Empty;

    foreach (var ch in trimmed)
    {
        if (!char.IsAsciiLetterOrDigit(ch) && ch is not ('_' or '-'))
            return string.Empty;
    }

    return trimmed;
}

static List<int> GetUploadedChunkIndices(string sessionDir, int totalChunks)
{
    var list = new List<int>();
    if (!Directory.Exists(sessionDir))
        return list;

    for (var i = 0; i < totalChunks; i++)
    {
        if (File.Exists(Path.Combine(sessionDir, $"{i:D6}.part")))
            list.Add(i);
    }
    return list;
}

static string MakeUniqueZipEntryName(string originalName, HashSet<string> usedNames)
{
    var clean = Path.GetFileName(originalName);
    if (string.IsNullOrWhiteSpace(clean))
        clean = "file";

    if (usedNames.Add(clean))
        return clean;

    var baseName = Path.GetFileNameWithoutExtension(clean);
    var ext = Path.GetExtension(clean);
    var counter = 1;
    while (true)
    {
        var candidate = $"{baseName} ({counter}){ext}";
        if (usedNames.Add(candidate))
            return candidate;
        counter++;
    }
}

static async Task<string> ComputeFileSha256Async(string filePath, CancellationToken cancellationToken)
{
    await using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true);
    var hash = await SHA256.HashDataAsync(fs, cancellationToken);
    return Convert.ToHexStringLower(hash);
}

public record LoginRequest(string Pin);
public record ChunkInitRequest(string? UploadId, string FileName, long FileSize, int TotalChunks, string? ReceiverId, string? ReplyToId);
public record ChunkCompleteRequest(string UploadId);
public record InstantUploadRequest(string Sha256, string FileName, long FileSize, string? ReceiverId, string? ReplyToId);
public record ZipDownloadRequest(List<string> StoredFileNames);
public record AdminKickRequest(string UserId, bool BlockIp);
public record AdminUnblockRequest(string Ip);

public partial class Program { }
