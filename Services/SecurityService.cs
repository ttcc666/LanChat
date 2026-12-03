using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;

namespace LanChat.Services;

public class SecurityOptions
{
    public string AccessPin { get; }

    public SecurityOptions()
    {
        var envPin = Environment.GetEnvironmentVariable("LANCHAT_PIN")?.Trim();
        AccessPin = !string.IsNullOrWhiteSpace(envPin)
            ? envPin
            : RandomNumberGenerator.GetInt32(100000, 1000000).ToString();
    }

    public bool VerifyPin(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return false;

        var a = System.Text.Encoding.UTF8.GetBytes(AccessPin);
        var b = System.Text.Encoding.UTF8.GetBytes(input.Trim());
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }
}

public static class LanIpFilter
{
    /// <summary>
    /// 仅放行本机回环及 RFC1918 私有局域网网段，防止公网暴露
    /// </summary>
    public static bool IsAllowedLanIp(IPAddress? address)
    {
        if (address is null)
            return false;

        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();

        if (IPAddress.IsLoopback(address))
            return true;

        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            var bytes = address.GetAddressBytes();
            // 10.0.0.0/8
            if (bytes[0] == 10)
                return true;
            // 172.16.0.0/12
            if (bytes[0] == 172 && bytes[1] >= 16 && bytes[1] <= 31)
                return true;
            // 192.168.0.0/16
            if (bytes[0] == 192 && bytes[1] == 168)
                return true;
            // 169.254.0.0/16 (APIPA)
            if (bytes[0] == 169 && bytes[1] == 254)
                return true;

            return false;
        }

        if (address.AddressFamily == AddressFamily.InterNetworkV6)
        {
            return address.IsIPv6LinkLocal || address.IsIPv6SiteLocal || address.IsIPv6UniqueLocal;
        }

        return false;
    }
}
