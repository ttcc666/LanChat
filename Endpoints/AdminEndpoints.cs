using System.Security.Claims;
using LanChat.Hubs;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.SignalR;

namespace LanChat.Endpoints;

public static class AdminEndpoints
{
    public static IEndpointRouteBuilder MapAdminEndpoints(this IEndpointRouteBuilder app)
    {
        var group = app.MapGroup("/api/admin").RequireAuthorization();

        group.MapGet("/overview", (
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
        });

        group.MapPost("/rotate-pin", async (
            HttpContext httpContext,
            ChatStore store,
            SecurityOptions security,
            IHubContext<ChatHub> hubContext) =>
        {
            if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
                return Results.Forbid();

            var newPin = security.RotatePin();
            var hostUserId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
            if (!string.IsNullOrWhiteSpace(hostUserId))
            {
                var claims = new[]
                {
                    new Claim(ClaimTypes.NameIdentifier, hostUserId),
                    new Claim("lanchat_epoch", security.SessionEpoch)
                };
                var identity = new ClaimsIdentity(claims, CookieAuthenticationDefaults.AuthenticationScheme);
                await httpContext.SignInAsync(
                    CookieAuthenticationDefaults.AuthenticationScheme,
                    new ClaimsPrincipal(identity),
                    new AuthenticationProperties { IsPersistent = true });
            }

            var kickedAny = false;
            foreach (var u in store.GetAllUsers())
            {
                if (string.Equals(u.UserId, hostUserId, StringComparison.Ordinal))
                    continue;
                if (u.IpAddress is "127.0.0.1" or "::1")
                    continue;

                var (_, connIds) = store.KickUser(u.UserId);
                if (connIds.Count > 0)
                {
                    kickedAny = true;
                    await hubContext.Clients.Clients(connIds).SendAsync("ForceDisconnected", new
                    {
                        reason = "主机管理员已刷新入场口令，请使用新口令重新验证",
                        blocked = false
                    });
                }
            }

            if (kickedAny)
            {
                await hubContext.Clients.All.SendAsync("UsersUpdated", store.GetAllUsers());
            }

            return Results.Ok(new { pin = newPin });
        });

        group.MapPost("/kick", async (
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
        });

        group.MapPost("/unblock", (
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
        });

        group.MapPost("/clear-uploads", async (
            HttpContext httpContext,
            ChatStore store,
            IHubContext<ChatHub> hubContext) =>
        {
            if (!LanIpFilter.IsLoopback(httpContext.Connection.RemoteIpAddress))
                return Results.Forbid();

            var deletedCount = store.ClearAllUploads();
            await hubContext.Clients.All.SendAsync("UploadsCleared", new { deletedCount });
            return Results.Ok(new { deletedCount });
        });

        return app;
    }
}
