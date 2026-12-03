using System.Security.Claims;
using System.Threading.RateLimiting;
using LanChat.Configuration;
using LanChat.Services;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.RateLimiting;

namespace LanChat.Extensions;

public static class ServiceCollectionExtensions
{
    public static IServiceCollection AddLanChatServices(this IServiceCollection services, ServerRuntimeInfo runtimeInfo)
    {
        services.AddSingleton(runtimeInfo);

        services.Configure<FormOptions>(options =>
        {
            options.MultipartBodyLengthLimit = ServerRuntimeInfo.MaxMultipartRequestBytes;
        });

        services.AddSingleton<SecurityOptions>();
        services.AddSingleton<ChatStore>();
        services.AddSingleton<QrCodeService>();
        services.AddSingleton<FileCleanupService>();
        services.AddHostedService(sp => sp.GetRequiredService<FileCleanupService>());

        // Cookie 鉴权（基于 ASP.NET Core DataProtection 加密签名，防伪造且无需数据库）
        services.AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
            .AddCookie(options =>
            {
                options.Cookie.Name = "LanChat.Auth";
                options.Cookie.HttpOnly = true;
                options.Cookie.SameSite = SameSiteMode.Lax;
                options.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
                options.ExpireTimeSpan = TimeSpan.FromDays(7);
                options.SlidingExpiration = true;
                options.Events.OnValidatePrincipal = ctx =>
                {
                    var security = ctx.HttpContext.RequestServices.GetRequiredService<SecurityOptions>();
                    var userId = ctx.Principal?.FindFirstValue(ClaimTypes.NameIdentifier);
                    var epoch = ctx.Principal?.FindFirstValue("lanchat_epoch");
                    if (string.IsNullOrWhiteSpace(userId) ||
                        security.IsUserRevoked(userId) ||
                        !string.Equals(epoch, security.SessionEpoch, StringComparison.Ordinal))
                    {
                        ctx.RejectPrincipal();
                    }
                    return Task.CompletedTask;
                };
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

        services.AddAuthorization();

        // PIN 校验限流：同一 IP 每分钟最多尝试 8 次，防止暴力破解
        services.AddRateLimiter(options =>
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

        services.AddSignalR(options =>
        {
            options.MaximumReceiveMessageSize = 256 * 1024;
            options.KeepAliveInterval = TimeSpan.FromSeconds(15);
            options.ClientTimeoutInterval = TimeSpan.FromSeconds(45);
        });

        return services;
    }
}
