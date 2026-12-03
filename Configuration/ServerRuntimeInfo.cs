using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography.X509Certificates;
using LanChat.Services;

namespace LanChat.Configuration;

public sealed class ServerRuntimeInfo
{
    public const long MaxUploadFileSizeBytes = 500L * 1024 * 1024;
    public const long MaxMultipartRequestBytes = MaxUploadFileSizeBytes + 10L * 1024 * 1024;
    public const long MaxChunkedFileSizeBytes = 4L * 1024 * 1024 * 1024; // 分片上传支持最大 4 GB
    public const long MaxChunkSizeBytes = 20L * 1024 * 1024;

    public int HttpPort { get; init; }
    public int? HttpsPort { get; init; }
    public X509Certificate2? LanHttpsCert { get; init; }
    public required string UploadsDir { get; init; }
    public required string ChunksRootDir { get; init; }

    public static ServerRuntimeInfo Initialize(string contentRootPath)
    {
        var preferredPort = int.TryParse(Environment.GetEnvironmentVariable("PORT"), out var envPort)
            ? envPort
            : 5000;
        var listenPort = FindAvailablePort(preferredPort);

        int? httpsPort = null;
        X509Certificate2? lanHttpsCert = null;
        try
        {
            var lanIps = NetworkHelper.GetLanAddresses().Select(a => a.Ip).ToList();
            lanHttpsCert = SelfSignedCertProvider.LoadOrCreateLanCert(contentRootPath, lanIps);
            httpsPort = FindAvailablePort(listenPort + 1);
        }
        catch
        {
            lanHttpsCert = null;
            httpsPort = null;
        }

        var uploadsDir = Path.Combine(contentRootPath, "Uploads");
        var chunksRootDir = Path.Combine(uploadsDir, ".chunks");
        Directory.CreateDirectory(uploadsDir);
        Directory.CreateDirectory(chunksRootDir);

        return new ServerRuntimeInfo
        {
            HttpPort = listenPort,
            HttpsPort = httpsPort,
            LanHttpsCert = lanHttpsCert,
            UploadsDir = uploadsDir,
            ChunksRootDir = chunksRootDir
        };
    }

    public static int FindAvailablePort(int startPort)
    {
        for (var port = startPort; port < startPort + 50; port++)
        {
            try
            {
                using var listener = new TcpListener(IPAddress.Any, port);
                listener.Start();
                listener.Stop();
                return port;
            }
            catch (SocketException)
            {
                // 端口被占用，尝试下一个
            }
        }
        return startPort;
    }
}
