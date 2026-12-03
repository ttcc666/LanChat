using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc.Testing;
using Microsoft.Extensions.DependencyInjection;
using Xunit;

namespace LanChat.Tests;

public class LanTestFactory : WebApplicationFactory<Program>
{
    protected override void ConfigureWebHost(IWebHostBuilder builder)
    {
        builder.ConfigureServices(services =>
        {
            services.AddTransient<IStartupFilter, TestRemoteIpStartupFilter>();
        });
    }

    private sealed class TestRemoteIpStartupFilter : IStartupFilter
    {
        public Action<IApplicationBuilder> Configure(Action<IApplicationBuilder> next)
        {
            return app =>
            {
                app.Use(async (ctx, nxt) =>
                {
                    var testIp = ctx.Request.Headers["X-Test-Ip"].FirstOrDefault();
                    ctx.Connection.RemoteIpAddress = IPAddress.TryParse(testIp, out var parsed)
                        ? parsed
                        : IPAddress.Parse("192.168.1.50");
                    await nxt();
                });
                next(app);
            };
        }
    }
}

public class LanChatSecurityAndTransferTests : IClassFixture<LanTestFactory>
{
    private readonly LanTestFactory _factory;

    public LanChatSecurityAndTransferTests(LanTestFactory factory)
    {
        _factory = factory;
    }

    [Fact]
    public void LanIpFilter_ValidatesPrivateAndLoopbackCorrectly()
    {
        Assert.True(LanIpFilter.IsLoopback(IPAddress.Loopback));
        Assert.True(LanIpFilter.IsLoopback(IPAddress.IPv6Loopback));
        Assert.False(LanIpFilter.IsLoopback(IPAddress.Parse("192.168.1.20")));
        Assert.False(LanIpFilter.IsLoopback(null));

        Assert.True(LanIpFilter.IsAllowedLanIp(IPAddress.Parse("192.168.1.100")));
        Assert.True(LanIpFilter.IsAllowedLanIp(IPAddress.Parse("10.0.0.5")));
        Assert.True(LanIpFilter.IsAllowedLanIp(IPAddress.Parse("172.16.0.10")));
        Assert.False(LanIpFilter.IsAllowedLanIp(IPAddress.Parse("8.8.8.8")));
        Assert.False(LanIpFilter.IsAllowedLanIp(IPAddress.Parse("172.32.0.1")));
    }

    [Fact]
    public void SecurityOptions_PinRotationAndIpBlockWork()
    {
        var sec = new SecurityOptions();
        var oldPin = sec.AccessPin;
        Assert.True(sec.VerifyPin(oldPin));
        Assert.False(sec.VerifyPin("000000_wrong"));

        var newPin = sec.RotatePin();
        Assert.Equal(6, newPin.Length);
        Assert.True(sec.VerifyPin(newPin));

        var ip = IPAddress.Parse("192.168.1.88");
        Assert.False(sec.IsIpBlocked(ip));
        sec.BlockIp("192.168.1.88");
        Assert.True(sec.IsIpBlocked(ip));
        sec.UnblockIp("192.168.1.88");
        Assert.False(sec.IsIpBlocked(ip));

        sec.RevokeUser("u_test1");
        Assert.True(sec.IsUserRevoked("u_test1"));
        sec.RestoreUser("u_test1");
        Assert.False(sec.IsUserRevoked("u_test1"));
    }

    [Fact]
    public async Task AuthAndAdminEndpoints_EnforcePinAndLoopback()
    {
        var client = _factory.CreateClient(new WebApplicationFactoryClientOptions
        {
            AllowAutoRedirect = false
        });

        // 未登录访问受保护接口应返回 401
        var unauthResp = await client.GetAsync("/api/server-info");
        Assert.Equal(HttpStatusCode.Unauthorized, unauthResp.StatusCode);

        // 错误 PIN 返回 401
        var badLogin = await client.PostAsJsonAsync("/api/auth/login", new { pin = "wrong" });
        Assert.Equal(HttpStatusCode.Unauthorized, badLogin.StatusCode);

        // 正确 PIN 登录成功
        var security = _factory.Services.GetRequiredService<SecurityOptions>();
        var goodLogin = await client.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        Assert.Equal(HttpStatusCode.OK, goodLogin.StatusCode);

        var loginJson = await goodLogin.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(loginJson.GetProperty("authenticated").GetBoolean());

        // 非 Loopback 局域网 IP 访问管理员接口应被 403 拒绝
        var adminResp = await client.GetAsync("/api/admin/overview");
        Assert.Equal(HttpStatusCode.Forbidden, adminResp.StatusCode);

        // 本机 Loopback 访问管理员接口应放行并返回 200
        using var hostReq = new HttpRequestMessage(HttpMethod.Get, "/api/admin/overview");
        hostReq.Headers.Add("X-Test-Ip", "127.0.0.1");
        var hostAdminResp = await client.SendAsync(hostReq);
        Assert.Equal(HttpStatusCode.OK, hostAdminResp.StatusCode);
    }

    [Fact]
    public async Task ChunkedUpload_Resume_InstantUpload_And_PrivateAuth_Work()
    {
        var store = _factory.Services.GetRequiredService<ChatStore>();
        var security = _factory.Services.GetRequiredService<SecurityOptions>();

        var senderClient = _factory.CreateClient();
        var loginResp = await senderClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        loginResp.EnsureSuccessStatusCode();
        var senderAuth = await loginResp.Content.ReadFromJsonAsync<JsonElement>();
        var senderId = senderAuth.GetProperty("userId").GetString()!;

        var receiverClient = _factory.CreateClient();
        var recvLogin = await receiverClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        recvLogin.EnsureSuccessStatusCode();
        var recvAuth = await recvLogin.Content.ReadFromJsonAsync<JsonElement>();
        var receiverId = recvAuth.GetProperty("userId").GetString()!;

        var outsiderClient = _factory.CreateClient();
        var outLogin = await outsiderClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        outLogin.EnsureSuccessStatusCode();

        // 注册在线会话（模拟 Hub 连接）
        store.RegisterConnection("conn_sender", senderId, "SenderPC", "PC", "192.168.1.10");
        store.RegisterConnection("conn_receiver", receiverId, "ReceiverPhone", "Mobile", "192.168.1.11");

        // 构造测试数据（2 个分片）
        var part0 = Encoding.UTF8.GetBytes(new string('A', 1024));
        var part1 = Encoding.UTF8.GetBytes(new string('B', 512));
        var fullBytes = part0.Concat(part1).ToArray();
        var fullSha256 = Convert.ToHexStringLower(SHA256.HashData(fullBytes));

        // 1. 初始化分片上传（私聊发送给 receiverId）
        var initResp = await senderClient.PostAsJsonAsync("/api/upload/chunk/init", new
        {
            uploadId = (string?)null,
            fileName = "chunk_test.txt",
            fileSize = fullBytes.Length,
            totalChunks = 2,
            receiverId,
            replyToId = (string?)null
        });
        initResp.EnsureSuccessStatusCode();
        var initJson = await initResp.Content.ReadFromJsonAsync<JsonElement>();
        var uploadId = initJson.GetProperty("uploadId").GetString()!;

        // 2. 故意乱序先传第 1 片，再传第 0 片
        using (var form1 = new MultipartFormDataContent())
        {
            form1.Add(new StringContent(uploadId), "uploadId");
            form1.Add(new StringContent("1"), "index");
            form1.Add(new ByteArrayContent(part1), "chunk", "part1");
            var r1 = await senderClient.PostAsync("/api/upload/chunk", form1);
            r1.EnsureSuccessStatusCode();
        }

        // 3. 验证断点续传查询：应返回已上传 [1]
        var resumeInitResp = await senderClient.PostAsJsonAsync("/api/upload/chunk/init", new
        {
            uploadId,
            fileName = "chunk_test.txt",
            fileSize = fullBytes.Length,
            totalChunks = 2,
            receiverId,
            replyToId = (string?)null
        });
        resumeInitResp.EnsureSuccessStatusCode();
        var resumeJson = await resumeInitResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(resumeJson.GetProperty("resumed").GetBoolean());
        Assert.Single(resumeJson.GetProperty("uploadedChunks").EnumerateArray());

        // 上传缺失的第 0 片
        using (var form0 = new MultipartFormDataContent())
        {
            form0.Add(new StringContent(uploadId), "uploadId");
            form0.Add(new StringContent("0"), "index");
            form0.Add(new ByteArrayContent(part0), "chunk", "part0");
            var r0 = await senderClient.PostAsync("/api/upload/chunk", form0);
            r0.EnsureSuccessStatusCode();
        }

        // 4. 合并分片
        var completeResp = await senderClient.PostAsJsonAsync("/api/upload/chunk/complete", new { uploadId });
        completeResp.EnsureSuccessStatusCode();
        var msg = await completeResp.Content.ReadFromJsonAsync<ChatMessage>();
        Assert.NotNull(msg);
        Assert.Equal(fullBytes.Length, msg!.FileSize);

        // 5. 接收者可以下载并校验内容完整；第三方越权下载应返回 403
        var recvDownload = await receiverClient.GetAsync(msg.DownloadUrl);
        Assert.Equal(HttpStatusCode.OK, recvDownload.StatusCode);
        var downloadedBytes = await recvDownload.Content.ReadAsByteArrayAsync();
        Assert.Equal(fullBytes, downloadedBytes);

        var outsiderDownload = await outsiderClient.GetAsync(msg.DownloadUrl);
        Assert.Equal(HttpStatusCode.Forbidden, outsiderDownload.StatusCode);

        // 6. 第三方越权 ZIP 打包下载也应返回 403
        var outsiderZip = await outsiderClient.PostAsJsonAsync("/api/download/zip", new
        {
            storedFileNames = new[] { msg.StoredFileName! }
        });
        Assert.Equal(HttpStatusCode.Forbidden, outsiderZip.StatusCode);

        // 7. 接收者 ZIP 打包下载应成功
        var recvZip = await receiverClient.PostAsJsonAsync("/api/download/zip", new
        {
            storedFileNames = new[] { msg.StoredFileName! }
        });
        Assert.Equal(HttpStatusCode.OK, recvZip.StatusCode);
        Assert.Equal("application/zip", recvZip.Content.Headers.ContentType?.MediaType);

        // 8. 相同 SHA-256 秒传命中
        var instantResp = await senderClient.PostAsJsonAsync("/api/upload/instant", new
        {
            sha256 = fullSha256,
            fileName = "instant_copy.txt",
            fileSize = fullBytes.Length,
            receiverId = (string?)null,
            replyToId = (string?)null
        });
        instantResp.EnsureSuccessStatusCode();
        var instantJson = await instantResp.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(instantJson.GetProperty("matched").GetBoolean());
    }

    [Fact]
    public async Task RotatePin_InvalidatesGuestCookie_WhileHostRemainsAuthenticated()
    {
        var security = _factory.Services.GetRequiredService<SecurityOptions>();

        var hostClient = _factory.CreateClient();
        hostClient.DefaultRequestHeaders.Add("X-Test-Ip", "127.0.0.1");
        var hostLogin = await hostClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        hostLogin.EnsureSuccessStatusCode();

        var guestClient = _factory.CreateClient();
        var guestLogin = await guestClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        guestLogin.EnsureSuccessStatusCode();

        // 轮换前访客可正常访问受保护接口
        var beforeRotate = await guestClient.GetAsync("/api/server-info");
        Assert.Equal(HttpStatusCode.OK, beforeRotate.StatusCode);

        // 主机刷新口令
        var rotateResp = await hostClient.PostAsync("/api/admin/rotate-pin", null);
        Assert.Equal(HttpStatusCode.OK, rotateResp.StatusCode);
        var rotateJson = await rotateResp.Content.ReadFromJsonAsync<JsonElement>();
        var newPin = rotateJson.GetProperty("pin").GetString()!;
        Assert.Equal(6, newPin.Length);

        // 主机自身会话仍然有效
        var hostOverview = await hostClient.GetAsync("/api/admin/overview");
        Assert.Equal(HttpStatusCode.OK, hostOverview.StatusCode);

        // 访客旧 Cookie 应自动失效（/api/server-info 返回 401，/api/auth/status 返回 false）
        var afterRotate = await guestClient.GetAsync("/api/server-info");
        Assert.Equal(HttpStatusCode.Unauthorized, afterRotate.StatusCode);
        var guestStatus = await guestClient.GetFromJsonAsync<JsonElement>("/api/auth/status");
        Assert.False(guestStatus.GetProperty("authenticated").GetBoolean());

        // 访客使用新 PIN 重新登录后恢复访问
        var relogin = await guestClient.PostAsJsonAsync("/api/auth/login", new { pin = newPin });
        Assert.Equal(HttpStatusCode.OK, relogin.StatusCode);
        var afterRelogin = await guestClient.GetAsync("/api/server-info");
        Assert.Equal(HttpStatusCode.OK, afterRelogin.StatusCode);
    }

    [Fact]
    public async Task ClearUploads_MarksChatMessagesAsCleared_AndDeletesFiles()
    {
        var security = _factory.Services.GetRequiredService<SecurityOptions>();
        var store = _factory.Services.GetRequiredService<ChatStore>();

        var hostClient = _factory.CreateClient();
        hostClient.DefaultRequestHeaders.Add("X-Test-Ip", "127.0.0.1");
        var hostLogin = await hostClient.PostAsJsonAsync("/api/auth/login", new { pin = security.AccessPin });
        hostLogin.EnsureSuccessStatusCode();
        var hostAuth = await hostLogin.Content.ReadFromJsonAsync<JsonElement>();
        var hostUserId = hostAuth.GetProperty("userId").GetString()!;

        store.RegisterConnection("conn_host_clear", hostUserId, "HostPC", "PC", "127.0.0.1");

        // 上传一个测试文件到公共频道
        using var form = new MultipartFormDataContent();
        form.Add(new ByteArrayContent(Encoding.UTF8.GetBytes("hello clear test")), "file", "clear_me.txt");
        var uploadResp = await hostClient.PostAsync("/api/upload", form);
        uploadResp.EnsureSuccessStatusCode();
        var uploadedMsg = await uploadResp.Content.ReadFromJsonAsync<ChatMessage>();
        Assert.NotNull(uploadedMsg);
        Assert.False(uploadedMsg!.IsFileCleared);
        Assert.NotNull(uploadedMsg.StoredFileName);

        // 主机一键清空临时存储
        var clearResp = await hostClient.PostAsync("/api/admin/clear-uploads", null);
        Assert.Equal(HttpStatusCode.OK, clearResp.StatusCode);

        // 历史消息应已同步标记为已清理，下载链接已清除
        var historyMsg = store.GetPublicHistory().First(m => m.Id == uploadedMsg.Id);
        Assert.True(historyMsg.IsFileCleared);
        Assert.Null(historyMsg.StoredFileName);
        Assert.Null(historyMsg.FileUrl);
        Assert.Null(historyMsg.DownloadUrl);

        // 再请求原下载链接应返回 404
        var dlResp = await hostClient.GetAsync(uploadedMsg.DownloadUrl);
        Assert.Equal(HttpStatusCode.NotFound, dlResp.StatusCode);
    }

    [Fact]
    public async Task CertDownload_ReturnsValidCerBytes()
    {
        var client = _factory.CreateClient();
        var resp = await client.GetAsync("/api/cert/download");
        Assert.Equal(HttpStatusCode.OK, resp.StatusCode);
        var bytes = await resp.Content.ReadAsByteArrayAsync();
        Assert.True(bytes.Length > 200);
    }
}
