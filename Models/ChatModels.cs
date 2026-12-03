namespace LanChat.Models;

public class UserSession
{
    public required string UserId { get; init; }
    public required string DisplayName { get; set; }
    public required string DeviceType { get; set; } // "PC" | "Mobile"
    public required string AvatarColor { get; init; }
    public required string IpAddress { get; set; }
    public bool IsOnline { get; set; }
    public DateTimeOffset ConnectedAt { get; init; }
    public DateTimeOffset LastSeenAt { get; set; }
}

public class ChatMessage
{
    public string Id { get; init; } = Guid.NewGuid().ToString("N");
    public required string SenderId { get; init; }
    public required string SenderName { get; init; }
    public string SenderDevice { get; init; } = "PC";
    /// <summary>
    /// null 表示公共群聊；有值表示 1 对 1 私聊的目标 UserId
    /// </summary>
    public string? ReceiverId { get; init; }
    /// <summary>
    /// "text" | "image" | "file" | "system"
    /// </summary>
    public required string Type { get; init; }
    public required string Content { get; init; }
    public string? FileName { get; init; }
    public long? FileSize { get; init; }
    public string? FileUrl { get; init; }
    public string? DownloadUrl { get; init; }
    public DateTimeOffset Timestamp { get; init; } = DateTimeOffset.Now;
}

public record RegisterResponse(
    UserSession Self,
    List<UserSession> Users,
    List<ChatMessage> PublicHistory
);

public record StoredFileMeta(
    string StoredFileName,
    string OriginalName,
    string ContentType,
    string SenderId,
    string? ReceiverId,
    bool IsImage
);
