using System.Text.Json;
using LanChat.Configuration;
using LanChat.Models;

namespace LanChat.Services;

public class ChatStore
{
    private const int MaxHistoryCount = 300;
    private static readonly JsonSerializerOptions MetaJsonOptions = new(JsonSerializerDefaults.Web);

    private static readonly string[] Palette =
    [
        "#2563eb", "#7c3aed", "#db2777", "#ea580c",
        "#059669", "#0891b2", "#4f46e5", "#d97706"
    ];

    private readonly object _lock = new();
    private readonly string _uploadsDir;
    private readonly string _metaDir;
    private readonly Dictionary<string, UserSession> _users = new();
    private readonly Dictionary<string, HashSet<string>> _userConnections = new();
    private readonly Dictionary<string, string> _connectionToUser = new();
    private readonly List<ChatMessage> _publicMessages = [];
    private readonly Dictionary<string, List<ChatMessage>> _privateMessages = new();
    private readonly Dictionary<string, StoredFileMeta> _files = new(StringComparer.OrdinalIgnoreCase);

    public ChatStore(ServerRuntimeInfo runtimeInfo)
    {
        _uploadsDir = runtimeInfo.UploadsDir;
        _metaDir = Path.Combine(_uploadsDir, ".meta");
        Directory.CreateDirectory(_uploadsDir);
        Directory.CreateDirectory(_metaDir);
        LoadPersistedFileMetadata();
    }

    public (UserSession User, bool IsBrandNewUser) RegisterConnection(
        string connectionId,
        string userId,
        string displayName,
        string deviceType,
        string ipAddress)
    {
        lock (_lock)
        {
            var cleanId = string.IsNullOrWhiteSpace(userId)
                ? Guid.NewGuid().ToString("N")[..12]
                : userId.Trim();

            var cleanDevice = string.Equals(deviceType, "Mobile", StringComparison.OrdinalIgnoreCase)
                ? "Mobile"
                : "PC";

            var isBrandNew = !_users.TryGetValue(cleanId, out var session);
            var now = DateTimeOffset.Now;

            if (session is null)
            {
                var cleanedInputName = string.IsNullOrWhiteSpace(displayName) ? string.Empty : SanitizeName(displayName);
                var shortSuffix = cleanId.Length >= 4 ? cleanId[^4..].ToUpperInvariant() : cleanId.ToUpperInvariant();
                var defaultName = string.IsNullOrEmpty(cleanedInputName)
                    ? $"{(cleanDevice == "Mobile" ? "手机" : "电脑")}-{shortSuffix}"
                    : cleanedInputName;

                session = new UserSession
                {
                    UserId = cleanId,
                    DisplayName = defaultName,
                    DeviceType = cleanDevice,
                    AvatarColor = PickColor(cleanId),
                    IpAddress = ipAddress,
                    IsOnline = true,
                    ConnectedAt = now,
                    LastSeenAt = now
                };
                _users[cleanId] = session;
            }
            else
            {
                var cleanedInputName = string.IsNullOrWhiteSpace(displayName) ? string.Empty : SanitizeName(displayName);
                if (!string.IsNullOrEmpty(cleanedInputName))
                {
                    session.DisplayName = cleanedInputName;
                }
                session.DeviceType = cleanDevice;
                session.IpAddress = ipAddress;
                session.IsOnline = true;
                session.LastSeenAt = now;
            }

            if (!_userConnections.TryGetValue(cleanId, out var connSet))
            {
                connSet = [];
                _userConnections[cleanId] = connSet;
            }
            connSet.Add(connectionId);
            _connectionToUser[connectionId] = cleanId;

            return (CloneSession(session), isBrandNew);
        }
    }

    public (UserSession? User, bool BecameOffline) RemoveConnection(string connectionId)
    {
        lock (_lock)
        {
            if (!_connectionToUser.Remove(connectionId, out var userId))
                return (null, false);

            var becameOffline = false;
            if (_userConnections.TryGetValue(userId, out var connSet))
            {
                connSet.Remove(connectionId);
                if (connSet.Count == 0)
                {
                    _userConnections.Remove(userId);
                    becameOffline = true;
                }
            }

            if (_users.TryGetValue(userId, out var session))
            {
                session.LastSeenAt = DateTimeOffset.Now;
                if (becameOffline)
                {
                    session.IsOnline = false;
                }
                return (CloneSession(session), becameOffline);
            }

            return (null, becameOffline);
        }
    }

    public (UserSession? User, string OldName) UpdateDisplayName(string userId, string newName)
    {
        lock (_lock)
        {
            if (!_users.TryGetValue(userId, out var session))
                return (null, string.Empty);

            var sanitized = SanitizeName(newName);
            if (string.IsNullOrWhiteSpace(sanitized))
                return (CloneSession(session), session.DisplayName);

            var oldName = session.DisplayName;
            session.DisplayName = sanitized;
            session.LastSeenAt = DateTimeOffset.Now;
            return (CloneSession(session), oldName);
        }
    }

    public UserSession? GetUserByConnection(string connectionId)
    {
        lock (_lock)
        {
            if (_connectionToUser.TryGetValue(connectionId, out var userId) &&
                _users.TryGetValue(userId, out var session))
            {
                return CloneSession(session);
            }
            return null;
        }
    }

    public UserSession? GetUserById(string userId)
    {
        lock (_lock)
        {
            return _users.TryGetValue(userId, out var session) ? CloneSession(session) : null;
        }
    }

    public IReadOnlyList<string> GetConnectionIds(string userId)
    {
        lock (_lock)
        {
            if (_userConnections.TryGetValue(userId, out var connSet))
            {
                return connSet.ToList();
            }
            return [];
        }
    }

    public (UserSession? User, IReadOnlyList<string> ConnectionIds) KickUser(string userId)
    {
        lock (_lock)
        {
            var conns = _userConnections.TryGetValue(userId, out var connSet)
                ? connSet.ToList()
                : [];

            foreach (var connId in conns)
            {
                _connectionToUser.Remove(connId);
            }
            _userConnections.Remove(userId);

            if (_users.TryGetValue(userId, out var session))
            {
                session.IsOnline = false;
                session.LastSeenAt = DateTimeOffset.Now;
                return (CloneSession(session), conns);
            }
            return (null, conns);
        }
    }

    public (int FileCount, long TotalBytes, int ChunkSessions) GetUploadStats()
    {
        var fileCount = 0;
        long totalBytes = 0;
        var chunkSessions = 0;

        if (Directory.Exists(_uploadsDir))
        {
            foreach (var f in Directory.EnumerateFiles(_uploadsDir))
            {
                try
                {
                    totalBytes += new FileInfo(f).Length;
                    fileCount++;
                }
                catch { }
            }
        }

        var chunksDir = Path.Combine(_uploadsDir, ".chunks");
        if (Directory.Exists(chunksDir))
        {
            foreach (var dir in Directory.EnumerateDirectories(chunksDir))
            {
                chunkSessions++;
                foreach (var f in Directory.EnumerateFiles(dir))
                {
                    try { totalBytes += new FileInfo(f).Length; } catch { }
                }
            }
        }

        return (fileCount, totalBytes, chunkSessions);
    }

    public int ClearAllUploads()
    {
        var deleted = 0;
        if (Directory.Exists(_uploadsDir))
        {
            foreach (var f in Directory.EnumerateFiles(_uploadsDir))
            {
                try
                {
                    File.Delete(f);
                    deleted++;
                }
                catch { }
            }
        }

        if (Directory.Exists(_metaDir))
        {
            foreach (var mf in Directory.EnumerateFiles(_metaDir, "*.json"))
            {
                try { File.Delete(mf); } catch { }
            }
        }

        var chunksDir = Path.Combine(_uploadsDir, ".chunks");
        if (Directory.Exists(chunksDir))
        {
            foreach (var dir in Directory.EnumerateDirectories(chunksDir))
            {
                try { Directory.Delete(dir, recursive: true); } catch { }
            }
        }

        lock (_lock)
        {
            _files.Clear();
            foreach (var msg in _publicMessages)
            {
                MarkMessageFileCleared(msg);
            }
            foreach (var list in _privateMessages.Values)
            {
                foreach (var msg in list)
                {
                    MarkMessageFileCleared(msg);
                }
            }
        }

        return deleted;
    }

    public void MarkFileCleared(string storedFileName)
    {
        if (string.IsNullOrWhiteSpace(storedFileName))
            return;

        lock (_lock)
        {
            foreach (var msg in _publicMessages)
            {
                if (string.Equals(msg.StoredFileName, storedFileName, StringComparison.OrdinalIgnoreCase))
                    MarkMessageFileCleared(msg);
            }
            foreach (var list in _privateMessages.Values)
            {
                foreach (var msg in list)
                {
                    if (string.Equals(msg.StoredFileName, storedFileName, StringComparison.OrdinalIgnoreCase))
                        MarkMessageFileCleared(msg);
                }
            }
        }
    }

    private static void MarkMessageFileCleared(ChatMessage msg)
    {
        if (msg.IsRecalled || string.IsNullOrWhiteSpace(msg.StoredFileName))
            return;
        msg.IsFileCleared = true;
        msg.StoredFileName = null;
        msg.FileUrl = null;
        msg.DownloadUrl = null;
    }

    public List<UserSession> GetAllUsers()
    {
        lock (_lock)
        {
            return _users.Values
                .OrderByDescending(u => u.IsOnline)
                .ThenByDescending(u => u.LastSeenAt)
                .Select(CloneSession)
                .ToList();
        }
    }

    public void AddPublicMessage(ChatMessage message)
    {
        lock (_lock)
        {
            _publicMessages.Add(message);
            if (_publicMessages.Count > MaxHistoryCount)
            {
                _publicMessages.RemoveRange(0, _publicMessages.Count - MaxHistoryCount);
            }
        }
    }

    public void AddPrivateMessage(ChatMessage message)
    {
        if (string.IsNullOrWhiteSpace(message.ReceiverId))
            return;

        lock (_lock)
        {
            var key = GetPairKey(message.SenderId, message.ReceiverId);
            if (!_privateMessages.TryGetValue(key, out var list))
            {
                list = [];
                _privateMessages[key] = list;
            }

            list.Add(message);
            if (list.Count > MaxHistoryCount)
            {
                list.RemoveRange(0, list.Count - MaxHistoryCount);
            }
        }
    }

    public List<ChatMessage> GetPublicHistory()
    {
        lock (_lock)
        {
            return _publicMessages.ToList();
        }
    }

    public List<ChatMessage> GetPrivateHistory(string userA, string userB)
    {
        lock (_lock)
        {
            var key = GetPairKey(userA, userB);
            return _privateMessages.TryGetValue(key, out var list) ? list.ToList() : [];
        }
    }

    public ReplyQuote? FindReplyQuote(string? replyToId, string requesterId, string? targetUserId)
    {
        if (string.IsNullOrWhiteSpace(replyToId))
            return null;

        lock (_lock)
        {
            List<ChatMessage>? list = string.IsNullOrWhiteSpace(targetUserId)
                ? _publicMessages
                : (_privateMessages.TryGetValue(GetPairKey(requesterId, targetUserId), out var priv) ? priv : null);

            var target = list?.FirstOrDefault(m => string.Equals(m.Id, replyToId, StringComparison.Ordinal));
            if (target is null || target.IsRecalled || string.Equals(target.Type, "system", StringComparison.Ordinal))
                return null;

            var preview = target.IsFileCleared
                ? $"[已清理] {target.FileName ?? target.Content}"
                : target.Type switch
                {
                    "image" => $"[图片] {target.FileName ?? target.Content}",
                    "video" => $"[视频] {target.FileName ?? target.Content}",
                    "audio" => $"[音频] {target.FileName ?? target.Content}",
                    "file" => $"[文件] {target.FileName ?? target.Content}",
                    _ => target.Content
                };

            if (preview.Length > 100)
                preview = preview[..100] + "…";

            return new ReplyQuote(target.Id, target.SenderName, target.Type, preview);
        }
    }

    public (bool Success, string? Error, ChatMessage? Message, string? StoredFileName) RecallMessage(string messageId, string requesterId)
    {
        if (string.IsNullOrWhiteSpace(messageId))
            return (false, "消息不存在", null, null);

        ChatMessage? found = null;
        string? storedFileToRemove = null;

        lock (_lock)
        {
            found = _publicMessages.FirstOrDefault(m => string.Equals(m.Id, messageId, StringComparison.Ordinal));

            if (found is null)
            {
                foreach (var kv in _privateMessages)
                {
                    var match = kv.Value.FirstOrDefault(m => string.Equals(m.Id, messageId, StringComparison.Ordinal));
                    if (match is not null)
                    {
                        found = match;
                        break;
                    }
                }
            }

            if (found is null)
                return (false, "消息已过期或不存在", null, null);

            if (!string.Equals(found.SenderId, requesterId, StringComparison.Ordinal))
                return (false, "只能撤回自己发送的消息", null, null);

            if (found.IsRecalled)
                return (false, "该消息已撤回", null, null);

            storedFileToRemove = found.StoredFileName;
            found.IsRecalled = true;
            found.Content = $"「{found.SenderName}」撤回了一条消息";
            found.FileName = null;
            found.FileSize = null;
            found.StoredFileName = null;
            found.FileUrl = null;
            found.DownloadUrl = null;
        }

        if (!string.IsNullOrWhiteSpace(storedFileToRemove))
        {
            RemoveFileMeta(storedFileToRemove);
            try
            {
                var safeName = Path.GetFileName(storedFileToRemove);
                var filePath = Path.Combine(_uploadsDir, safeName);
                if (File.Exists(filePath))
                {
                    File.Delete(filePath);
                }
            }
            catch
            {
                // 忽略磁盘文件删除异常
            }
        }

        return (true, null, found, storedFileToRemove);
    }

    public void RegisterFile(StoredFileMeta meta)
    {
        lock (_lock)
        {
            _files[meta.StoredFileName] = meta;
        }

        try
        {
            var metaPath = GetMetaFilePath(meta.StoredFileName);
            var json = JsonSerializer.Serialize(meta, MetaJsonOptions);
            File.WriteAllText(metaPath, json);
        }
        catch
        {
            // 元数据落盘失败不影响当前内存会话使用
        }
    }

    public StoredFileMeta? GetFileMeta(string storedFileName)
    {
        lock (_lock)
        {
            return _files.TryGetValue(storedFileName, out var meta) ? meta : null;
        }
    }

    public StoredFileMeta? FindFileByHash(string sha256, long expectedSize)
    {
        if (string.IsNullOrWhiteSpace(sha256) || expectedSize <= 0)
            return null;

        var normalized = sha256.Trim().ToLowerInvariant();
        List<StoredFileMeta> candidates;
        lock (_lock)
        {
            candidates = _files.Values
                .Where(m => string.Equals(m.Sha256, normalized, StringComparison.OrdinalIgnoreCase) &&
                            (m.FileSize == 0 || m.FileSize == expectedSize))
                .ToList();
        }

        foreach (var meta in candidates)
        {
            var safeName = Path.GetFileName(meta.StoredFileName);
            var fullPath = Path.Combine(_uploadsDir, safeName);
            if (File.Exists(fullPath))
            {
                var info = new FileInfo(fullPath);
                if (info.Length == expectedSize)
                    return meta;
            }
        }
        return null;
    }

    public void RemoveFileMeta(string storedFileName)
    {
        lock (_lock)
        {
            _files.Remove(storedFileName);
        }

        try
        {
            var metaPath = GetMetaFilePath(storedFileName);
            if (File.Exists(metaPath))
            {
                File.Delete(metaPath);
            }
        }
        catch
        {
            // 忽略磁盘元数据清理异常
        }
    }

    public void CleanupOrphanMetadata()
    {
        if (!Directory.Exists(_metaDir))
            return;

        foreach (var metaFile in Directory.EnumerateFiles(_metaDir, "*.json"))
        {
            try
            {
                var storedName = Path.GetFileNameWithoutExtension(metaFile);
                var dataFile = Path.Combine(_uploadsDir, storedName);
                if (!File.Exists(dataFile))
                {
                    File.Delete(metaFile);
                    lock (_lock)
                    {
                        _files.Remove(storedName);
                    }
                }
            }
            catch
            {
                // 忽略单条清理异常
            }
        }
    }

    private void LoadPersistedFileMetadata()
    {
        if (!Directory.Exists(_metaDir))
            return;

        foreach (var metaFile in Directory.EnumerateFiles(_metaDir, "*.json"))
        {
            try
            {
                var json = File.ReadAllText(metaFile);
                var meta = JsonSerializer.Deserialize<StoredFileMeta>(json, MetaJsonOptions);
                if (meta is null || string.IsNullOrWhiteSpace(meta.StoredFileName))
                    continue;

                var dataFile = Path.Combine(_uploadsDir, Path.GetFileName(meta.StoredFileName));
                if (File.Exists(dataFile))
                {
                    _files[meta.StoredFileName] = meta;
                }
                else
                {
                    File.Delete(metaFile);
                }
            }
            catch
            {
                // 忽略损坏的元数据文件
            }
        }
    }

    private string GetMetaFilePath(string storedFileName)
        => Path.Combine(_metaDir, $"{Path.GetFileName(storedFileName)}.json");

    private static string GetPairKey(string a, string b)
        => string.CompareOrdinal(a, b) <= 0 ? $"{a}:{b}" : $"{b}:{a}";

    private static string SanitizeName(string name)
    {
        var chars = name.Trim().Where(c => !char.IsControl(c)).ToArray();
        var cleaned = new string(chars).Trim();
        return cleaned.Length > 24 ? cleaned[..24] : cleaned;
    }

    private static string PickColor(string seed)
    {
        var hash = 0;
        foreach (var ch in seed)
        {
            hash = ((hash << 5) - hash) + ch;
        }
        var idx = Math.Abs(hash) % Palette.Length;
        return Palette[idx];
    }

    private static UserSession CloneSession(UserSession src) => new()
    {
        UserId = src.UserId,
        DisplayName = src.DisplayName,
        DeviceType = src.DeviceType,
        AvatarColor = src.AvatarColor,
        IpAddress = src.IpAddress,
        IsOnline = src.IsOnline,
        ConnectedAt = src.ConnectedAt,
        LastSeenAt = src.LastSeenAt
    };
}
