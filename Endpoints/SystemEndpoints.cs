using LanChat.Configuration;
using LanChat.Services;

namespace LanChat.Endpoints;

public static class SystemEndpoints
{
    public static IEndpointRouteBuilder MapSystemEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapGet("/api/server-info", (
            string? ip,
            bool? useHttps,
            QrCodeService qrService,
            SecurityOptions security,
            ServerRuntimeInfo runtime) =>
        {
            var adapters = NetworkHelper.GetLanAddresses();
            var trimmedIp = ip?.Trim();
            var matchedAdapter = !string.IsNullOrWhiteSpace(trimmedIp)
                ? adapters.FirstOrDefault(a => string.Equals(a.Ip, trimmedIp, StringComparison.Ordinal))
                : null;
            var selectedIp = matchedAdapter?.Ip ?? adapters.FirstOrDefault()?.Ip ?? "127.0.0.1";
            var escapedPin = Uri.EscapeDataString(security.AccessPin);

            var httpUrl = $"http://{selectedIp}:{runtime.HttpPort}/?pin={escapedPin}";
            var httpsUrl = runtime.HttpsPort.HasValue
                ? $"https://{selectedIp}:{runtime.HttpsPort.Value}/?pin={escapedPin}"
                : null;

            var activeUrl = (useHttps == true && httpsUrl is not null) ? httpsUrl : httpUrl;
            var qrSvg = qrService.GenerateSvg(activeUrl);

            return Results.Ok(new
            {
                port = runtime.HttpPort,
                httpsPort = runtime.HttpsPort,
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
                    url = $"http://{a.Ip}:{runtime.HttpPort}/?pin={escapedPin}",
                    httpsUrl = runtime.HttpsPort.HasValue ? $"https://{a.Ip}:{runtime.HttpsPort.Value}/?pin={escapedPin}" : null
                })
            });
        }).RequireAuthorization();

        app.MapGet("/api/cert/download", (ServerRuntimeInfo runtime) =>
        {
            if (runtime.LanHttpsCert is null)
                return Results.NotFound(new { error = "当前未启用自签名 HTTPS 证书" });

            var derBytes = SelfSignedCertProvider.ExportPublicCertDer(runtime.LanHttpsCert);
            return Results.File(
                derBytes,
                contentType: "application/pkix-cert",
                fileDownloadName: "lanchat-lan.cer");
        });

        return app;
    }
}
