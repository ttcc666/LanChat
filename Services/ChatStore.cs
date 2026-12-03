using System.Text.Json;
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

    public ChatStore(IWebHostEnvironment env)
    {
        _uploadsDir = Path.Combine(env.ContentRootPath, "Uploads");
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
