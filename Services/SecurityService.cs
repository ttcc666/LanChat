using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace LanChat.Services;

public class SecurityOptions
{
    private readonly object _pinLock = new();
    private readonly ConcurrentDictionary<string, DateTimeOffset> _blockedIps = new();
    private readonly ConcurrentDictionary<string, byte> _revokedUsers = new();
    private string _accessPin;
    private string _sessionEpoch = Guid.NewGuid().ToString("N")[..12];

    public string AccessPin
    {
        get
        {
            lock (_pinLock)
            {
                return _accessPin;
            }
        }
    }

    public string SessionEpoch
    {
        get
        {
            lock (_pinLock)
            {
                return _sessionEpoch;
            }
        }
    }

    public SecurityOptions()
    {
        var envPin = Environment.GetEnvironmentVariable("LANCHAT_PIN")?.Trim();
        _accessPin = !string.IsNullOrWhiteSpace(envPin)
            ? envPin
            : GenerateRandomPin();
    }

    public string RotatePin()
    {
        lock (_pinLock)
        {
            _accessPin = GenerateRandomPin();
            _sessionEpoch = Guid.NewGuid().ToString("N")[..12];
            return _accessPin;
        }
    }

    public bool VerifyPin(string? input)
    {
        if (string.IsNullOrWhiteSpace(input))
            return false;

        var current = AccessPin;
        var a = System.Text.Encoding.UTF8.GetBytes(current);
        var b = System.Text.Encoding.UTF8.GetBytes(input.Trim());
        return a.Length == b.Length && CryptographicOperations.FixedTimeEquals(a, b);
    }

    public void BlockIp(string ip, TimeSpan? duration = null)
    {
        var normalized = NormalizeIpString(ip);
        if (string.IsNullOrWhiteSpace(normalized) || normalized == "127.0.0.1")
            return;
        _blockedIps[normalized] = DateTimeOffset.UtcNow + (duration ?? TimeSpan.FromMinutes(30));
    }

    public void UnblockIp(string ip)
    {
        var normalized = NormalizeIpString(ip);
        if (!string.IsNullOrWhiteSpace(normalized))
        {
            _blockedIps.TryRemove(normalized, out _);
        }
    }

    public bool IsIpBlocked(IPAddress? address)
    {
        if (address is null) return false;
        if (IPAddress.IsLoopback(address)) return false;

        var normalized = NormalizeIp(address);
        if (!_blockedIps.TryGetValue(normalized, out var until))
            return false;

        if (DateTimeOffset.UtcNow >= until)
        {
            _blockedIps.TryRemove(normalized, out _);
            return false;
        }
        return true;
    }

    public IReadOnlyList<BlockedIpInfo> GetBlockedIps()
    {
        var now = DateTimeOffset.UtcNow;
        var list = new List<BlockedIpInfo>();
        foreach (var kv in _blockedIps)
        {
            if (now >= kv.Value)
            {
                _blockedIps.TryRemove(kv.Key, out _);
            }
            else
            {
                list.Add(new BlockedIpInfo(kv.Key, kv.Value));
            }
        }
        return list.OrderBy(x => x.Ip).ToList();
    }

    public void RevokeUser(string userId)
    {
        if (!string.IsNullOrWhiteSpace(userId))
        {
            _revokedUsers[userId] = 1;
        }
    }

    public void RestoreUser(string userId)
    {
        if (!string.IsNullOrWhiteSpace(userId))
        {
            _revokedUsers.TryRemove(userId, out _);
        }
    }

    public bool IsUserRevoked(string? userId)
        => !string.IsNullOrWhiteSpace(userId) && _revokedUsers.ContainsKey(userId);

    private static string GenerateRandomPin()
        => RandomNumberGenerator.GetInt32(100000, 1000000).ToString();

    public static string NormalizeIp(IPAddress address)
    {
        if (address.IsIPv4MappedToIPv6)
            address = address.MapToIPv4();
        var str = address.ToString();
        return str == "::1" ? "127.0.0.1" : str;
    }

    private static string NormalizeIpString(string? ip)
    {
        if (string.IsNullOrWhiteSpace(ip)) return string.Empty;
        return IPAddress.TryParse(ip.Trim(), out var parsed) ? NormalizeIp(parsed) : ip.Trim();
    }
}

public record BlockedIpInfo(string Ip, DateTimeOffset ExpiresAt);

public static class SelfSignedCertProvider
{
    public static X509Certificate2 LoadOrCreateLanCert(string contentRootPath, IReadOnlyCollection<string> lanIps)
    {
        var certDir = Path.Combine(contentRootPath, "Uploads", ".certs");
        Directory.CreateDirectory(certDir);
        var pfxPath = Path.Combine(certDir, "lanchat-lan.pfx");
        var ipsPath = Path.Combine(certDir, "lanchat-lan.ips");
        const string certPwd = "lanchat-local-cert";
        var sortedIps = string.Join(",", lanIps.Distinct().OrderBy(x => x, StringComparer.Ordinal));

        if (File.Exists(pfxPath) && File.Exists(ipsPath))
        {
            try
            {
                var cachedIps = File.ReadAllText(ipsPath);
                if (string.Equals(cachedIps, sortedIps, StringComparison.Ordinal))
                {
                    var existing = X509CertificateLoader.LoadPkcs12FromFile(pfxPath, certPwd);
                    if (existing.NotAfter > DateTime.UtcNow.AddDays(30))
                    {
                        return existing;
                    }
                    existing.Dispose();
                }
            }
            catch
            {
                // 证书损坏或旧版本格式不兼容时重新生成
            }
        }

        using var rsa = RSA.Create(2048);
        var req = new CertificateRequest(
            "CN=LanChat Local Network",
            rsa,
            HashAlgorithmName.SHA256,
            RSASignaturePadding.Pkcs1);

        req.CertificateExtensions.Add(new X509BasicConstraintsExtension(false, false, 0, false));
        req.CertificateExtensions.Add(new X509KeyUsageExtension(X509KeyUsageFlags.DigitalSignature | X509KeyUsageFlags.KeyEncipherment, false));
        req.CertificateExtensions.Add(new X509EnhancedKeyUsageExtension(new OidCollection { new("1.3.6.1.5.5.7.3.1") }, false));

        var san = new SubjectAlternativeNameBuilder();
        san.AddDnsName("localhost");
        san.AddIpAddress(IPAddress.Loopback);
        san.AddIpAddress(IPAddress.IPv6Loopback);
        foreach (var ipStr in lanIps)
        {
            if (IPAddress.TryParse(ipStr, out var ip))
            {
                san.AddIpAddress(ip);
            }
        }
        req.CertificateExtensions.Add(san.Build());

        using var created = req.CreateSelfSigned(DateTimeOffset.UtcNow.AddDays(-1), DateTimeOffset.UtcNow.AddYears(3));
        var pfxBytes = created.Export(X509ContentType.Pfx, certPwd);
        File.WriteAllBytes(pfxPath, pfxBytes);
        File.WriteAllText(ipsPath, sortedIps);
        return X509CertificateLoader.LoadPkcs12(pfxBytes, certPwd);
    }

    public static byte[] ExportPublicCertDer(X509Certificate2 cert)
    {
        return cert.Export(X509ContentType.Cert);
    }
}

public static class LanIpFilter
{
    public static bool IsLoopback(IPAddress? address)
    {
        if (address is null) return false;
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        return IPAddress.IsLoopback(address);
    }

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
