using QRCoder;

namespace LanChat.Services;

public class QrCodeService
{
    /// <summary>
    /// 生成高清矢量 SVG 二维码（供网页端弹窗扫码）
    /// </summary>
    public string GenerateSvg(string content)
    {
        using var qrGenerator = new QRCodeGenerator();
        using var qrCodeData = qrGenerator.CreateQrCode(content, QRCodeGenerator.ECCLevel.M);
        var svgQrCode = new SvgQRCode(qrCodeData);
        return svgQrCode.GetGraphic(
            pixelsPerModule: 8,
            darkColorHex: "#0f172a",
            lightColorHex: "#ffffff",
            drawQuietZones: true
        );
    }

    /// <summary>
    /// 生成终端字符二维码（方便服务端启动后直接在控制台用手机扫码！）
    /// </summary>
    public string GenerateConsoleQr(string content)
    {
        using var qrGenerator = new QRCodeGenerator();
        using var qrCodeData = qrGenerator.CreateQrCode(content, QRCodeGenerator.ECCLevel.L);
        var asciiQrCode = new AsciiQRCode(qrCodeData);
        return asciiQrCode.GetGraphic(1, "██", "  ");
    }
}
