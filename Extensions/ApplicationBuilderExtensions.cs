using LanChat.Configuration;
using LanChat.Services;

namespace LanChat.Extensions;

public static class ApplicationBuilderExtensions
{
    public static IApplicationBuilder UseLanSecurityFilter(this IApplicationBuilder app)
    {
        var securityOptions = app.ApplicationServices.GetRequiredService<SecurityOptions>();

        return app.Use(async (context, next) =>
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
    }

    public static void RegisterStartupBanner(this WebApplication app, ServerRuntimeInfo runtimeInfo)
    {
        app.Lifetime.ApplicationStarted.Register(() =>
        {
            var qrService = app.Services.GetRequiredService<QrCodeService>();
            var security = app.Services.GetRequiredService<SecurityOptions>();
            var cleanupService = app.Services.GetRequiredService<FileCleanupService>();
            var adapters = NetworkHelper.GetLanAddresses();
            var primary = adapters.FirstOrDefault();
            var escapedPin = Uri.EscapeDataString(security.AccessPin);
            var primaryUrl = primary is not null
                ? $"http://{primary.Ip}:{runtimeInfo.HttpPort}/?pin={escapedPin}"
                : $"http://127.0.0.1:{runtimeInfo.HttpPort}/?pin={escapedPin}";

            Console.OutputEncoding = System.Text.Encoding.UTF8;
            Console.WriteLine();
            Console.WriteLine("============================================================");
            Console.WriteLine("  LanChat 局域网实时通讯服务已启动（已开启 PIN 鉴权）");
            Console.WriteLine("============================================================");
            Console.WriteLine($"  本机访问地址 : http://localhost:{runtimeInfo.HttpPort}/?pin={security.AccessPin}");
            Console.WriteLine($"  手机扫码连接 : {primaryUrl}");
            if (runtimeInfo.HttpsPort.HasValue && primary is not null)
            {
                Console.WriteLine($"  HTTPS安全入口: https://{primary.Ip}:{runtimeInfo.HttpsPort.Value}/?pin={security.AccessPin} (供语音/WebRTC)");
            }
            Console.WriteLine($"  入场安全口令 : {security.AccessPin}");
            Console.WriteLine($"  临时文件保留 : {cleanupService.FileTtl.TotalHours:0.##} 小时（超时自动清理）");

            if (adapters.Count > 1)
            {
                Console.WriteLine("  其他可用网卡 :");
                foreach (var item in adapters.Skip(1))
                {
                    Console.WriteLine($"     - [{item.AdapterType}] {item.AdapterName}: http://{item.Ip}:{runtimeInfo.HttpPort}/?pin={security.AccessPin}");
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
            Console.WriteLine("  提示：若手机无法打开页面，请允许 Windows 防火墙放行端口 " + runtimeInfo.HttpPort);
            Console.WriteLine("============================================================");
            Console.WriteLine();
        });
    }
}
