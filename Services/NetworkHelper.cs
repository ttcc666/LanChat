using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace LanChat.Services;

public record NetworkAdapterIp(
    string Ip,
    string AdapterName,
    string AdapterType,
    bool IsWireless,
    bool HasGateway,
    int Priority
);

public static class NetworkHelper
{
    private static readonly string[] VirtualAdapterKeywords =
    [
        "virtual", "vmware", "vbox", "virtualbox", "hyper-v", "vethernet",
        "wsl", "docker", "tailscale", "zerotier", "radmin", "hamachi",
        "tap-", "tun", "vpn", "clash", "mihomo", "sing-box", "loopback",
        "npcap", "bluetooth", "teredo", "isatap"
    ];

    /// <summary>
    /// 获取本机可用的局域网 IPv4 地址列表（优先真实 Wi-Fi 网卡，其次有线网卡，过滤虚拟网卡）
    /// </summary>
    public static List<NetworkAdapterIp> GetLanAddresses()
    {
        var results = new List<NetworkAdapterIp>();
        var fallbackResults = new List<NetworkAdapterIp>();

        foreach (var nic in NetworkInterface.GetAllNetworkInterfaces())
        {
            if (nic.OperationalStatus != OperationalStatus.Up)
                continue;

            if (nic.NetworkInterfaceType is NetworkInterfaceType.Loopback or NetworkInterfaceType.Tunnel)
                continue;

            IPInterfaceProperties ipProps;
            try
            {
                ipProps = nic.GetIPProperties();
            }
            catch
            {
                continue;
            }

            var hasGateway = ipProps.GatewayAddresses
                .Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(IPAddress.Any));

            var combinedName = $"{nic.Name} {nic.Description}".ToLowerInvariant();
            var isVirtual = VirtualAdapterKeywords.Any(k => combinedName.Contains(k));
            var isWireless = nic.NetworkInterfaceType == NetworkInterfaceType.Wireless80211
                             || combinedName.Contains("wi-fi")
                             || combinedName.Contains("wlan")
                             || combinedName.Contains("wireless");

            foreach (var unicast in ipProps.UnicastAddresses)
            {
                if (unicast.Address.AddressFamily != AddressFamily.InterNetwork)
                    continue;

                if (IPAddress.IsLoopback(unicast.Address))
                    continue;

                var ipStr = unicast.Address.ToString();
                // 排除 Windows 无 DHCP 时的链路本地地址 169.254.x.x
                if (ipStr.StartsWith("169.254."))
                    continue;

                var priority = CalculatePriority(nic.NetworkInterfaceType, isWireless, hasGateway, ipStr);
                var item = new NetworkAdapterIp(
                    Ip: ipStr,
                    AdapterName: nic.Name,
                    AdapterType: isWireless ? "Wi-Fi" : nic.NetworkInterfaceType.ToString(),
                    IsWireless: isWireless,
                    HasGateway: hasGateway,
                    Priority: isVirtual ? priority + 100 : priority
                );

                if (isVirtual)
                {
                    fallbackResults.Add(item);
                }
                else
                {
                    results.Add(item);
                }
            }
        }

        var finalList = results.Count > 0 ? results : fallbackResults;

        return finalList
            .OrderBy(x => x.Priority)
            .DistinctBy(x => x.Ip)
            .ToList();
    }

    private static int CalculatePriority(NetworkInterfaceType type, bool isWireless, bool hasGateway, string ip)
    {
        var isPrivateLan = ip.StartsWith("192.168.") || ip.StartsWith("10.") || Is172Private(ip);
        var score = 50;

        if (isWireless && hasGateway) score = 1;
        else if (type == NetworkInterfaceType.Ethernet && hasGateway) score = 2;
        else if (isWireless) score = 3;
        else if (type == NetworkInterfaceType.Ethernet) score = 4;
        else if (hasGateway) score = 5;

        if (!isPrivateLan)
            score += 20;

        return score;
    }

    private static bool Is172Private(string ip)
    {
        var parts = ip.Split('.');
        if (parts.Length == 4 && parts[0] == "172" && int.TryParse(parts[1], out var second))
        {
            return second >= 16 && second <= 31;
        }
        return false;
    }
}
