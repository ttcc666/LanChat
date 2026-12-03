using LanChat.Configuration;

namespace LanChat.Services;

/// <summary>
/// 后台定时清理过期的临时上传文件，防止长期运行占用磁盘空间
/// </summary>
public class FileCleanupService : BackgroundService
{
    private readonly ILogger<FileCleanupService> _logger;
    private readonly ChatStore _store;
    private readonly string _uploadsDir;
    private readonly TimeSpan _fileTtl;
    private readonly TimeSpan _scanInterval = TimeSpan.FromMinutes(30);

    public TimeSpan FileTtl => _fileTtl;

    public FileCleanupService(
        ServerRuntimeInfo runtimeInfo,
        ChatStore store,
        ILogger<FileCleanupService> logger)
    {
        _store = store;
        _logger = logger;
        _uploadsDir = runtimeInfo.UploadsDir;

        var hours = double.TryParse(Environment.GetEnvironmentVariable("LANCHAT_FILE_TTL_HOURS"), out var envHours) && envHours > 0
            ? envHours
            : 24;
        _fileTtl = TimeSpan.FromHours(hours);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // 启动后稍等片刻再执行首次扫描，避免阻塞启动流程
        await Task.Delay(TimeSpan.FromSeconds(10), stoppingToken);

        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                CleanupExpiredFiles();
            }
            catch (Exception ex) when (ex is not OperationCanceledException)
            {
                _logger.LogWarning(ex, "清理过期临时文件时发生异常");
            }

            await Task.Delay(_scanInterval, stoppingToken);
        }
    }

    public int CleanupExpiredFiles()
    {
        if (!Directory.Exists(_uploadsDir))
            return 0;

        var expireBeforeUtc = DateTime.UtcNow - _fileTtl;
        var deletedCount = 0;

        foreach (var filePath in Directory.EnumerateFiles(_uploadsDir))
        {
            try
            {
                var info = new FileInfo(filePath);
                if (info.LastWriteTimeUtc < expireBeforeUtc)
                {
                    var fileName = info.Name;
                    info.Delete();
                    _store.RemoveFileMeta(fileName);
                    _store.MarkFileCleared(fileName);
                    deletedCount++;
                }
                else
                {
                    // 没有对应元数据的孤立临时文件（如异常中断遗留的半截文件）
                    if (_store.GetFileMeta(info.Name) is null && info.LastWriteTimeUtc < DateTime.UtcNow.AddMinutes(-30))
                    {
                        info.Delete();
                        deletedCount++;
                    }
                }
            }
            catch (Exception ex)
            {
                _logger.LogDebug(ex, "删除过期文件失败: {FilePath}", filePath);
            }
        }

        if (deletedCount > 0)
        {
            _logger.LogInformation("已自动清理 {Count} 个超过 {Hours:0.##} 小时的临时上传文件", deletedCount, _fileTtl.TotalHours);
        }

        _store.CleanupOrphanMetadata();

        var chunksDir = Path.Combine(_uploadsDir, ".chunks");
        if (Directory.Exists(chunksDir))
        {
            var chunkExpireBeforeUtc = DateTime.UtcNow.AddHours(-6);
            foreach (var dir in Directory.EnumerateDirectories(chunksDir))
            {
                try
                {
                    var dirInfo = new DirectoryInfo(dir);
                    if (dirInfo.LastWriteTimeUtc < chunkExpireBeforeUtc)
                    {
                        dirInfo.Delete(recursive: true);
                    }
                }
                catch (Exception ex)
                {
                    _logger.LogDebug(ex, "清理过期分片目录失败: {Dir}", dir);
                }
            }
        }

        return deletedCount;
    }
}
