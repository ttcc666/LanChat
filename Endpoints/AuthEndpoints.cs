using System.Security.Claims;
using LanChat.Configuration;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Cookies;

namespace LanChat.Endpoints;

public static class AuthEndpoints
{
    public static IEndpointRouteBuilder MapAuthEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/auth/status", async (
            HttpContext ctx,
            SecurityOptions security,
            ServerRuntimeInfo runtime) =>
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
                maxUploadBytes = ServerRuntimeInfo.MaxUploadFileSizeBytes,
                maxChunkedBytes = ServerRuntimeInfo.MaxChunkedFileSizeBytes,
                httpsPort = runtime.HttpsPort
            });
        });

        app.MapPost("/api/auth/login", async (
            LoginRequest req,
            HttpContext ctx,
            SecurityOptions security,
            ServerRuntimeInfo runtime) =>
        {
            if (!security.VerifyPin(req.Pin))
            {
                return Results.Json(
                    new { error = "入场口令错误，请核对主机控制台或扫码界面显示的 6 位 PIN 码" },
                    statusCode: StatusCodes.Status401Unauthorized);
            }

            var userId = ctx.User.Identity?.IsAuthenticated == true
                ? ctx.User.FindFirstValue(ClaimTypes.NameIdentifier)
                : null;
            userId ??= $"u_{Guid.NewGuid():N}"[..14];

            security.RestoreUser(userId);

            var claims = new[]
            {
                new Claim(ClaimTypes.NameIdentifier, userId),
                new Claim("lanchat_epoch", security.SessionEpoch)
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
                maxUploadBytes = ServerRuntimeInfo.MaxUploadFileSizeBytes,
                maxChunkedBytes = ServerRuntimeInfo.MaxChunkedFileSizeBytes,
                httpsPort = runtime.HttpsPort
            });
        }).RequireRateLimiting("pin-login");

        app.MapPost("/api/auth/logout", async (HttpContext ctx) =>
        {
            await ctx.SignOutAsync(CookieAuthenticationDefaults.AuthenticationScheme);
            return Results.Ok(new { authenticated = false });
        });

        return app;
    }
}
