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
    /// "text" | "image" | "video" | "audio" | "file" | "system"
    /// </summary>
    public required string Type { get; init; }
    public required string Content { get; set; }
    public string? FileName { get; set; }
    public long? FileSize { get; set; }
    public string? StoredFileName { get; set; }
    public string? FileUrl { get; set; }
    public string? DownloadUrl { get; set; }
    public bool IsRecalled { get; set; }
    public bool IsFileCleared { get; set; }
    public ReplyQuote? ReplyTo { get; init; }
    public DateTimeOffset Timestamp { get; init; } = DateTimeOffset.Now;
}

public record ReplyQuote(
    string Id,
    string SenderName,
    string Type,
    string Preview
);

public record RecallNotification(
    string MessageId,
    string? ReceiverId,
    string SenderId,
    string SenderName
);

public record RtcCallInvite(
    string CallId,
    string CallerId,
    string CallerName,
    string CallerDevice,
    string Mode
);

public record RtcCallResponse(
    string CallId,
    string ResponderId,
    string ResponderName,
    bool Accepted,
    string? Reason
);

public record RtcSignalPacket(
    string CallId,
    string SenderId,
    string SignalType,
    string PayloadJson
);

public record RtcCallEnded(
    string CallId,
    string SenderId,
    string Reason
);

public record RegisterResponse(
    UserSession Self,
    List<UserSession> Users,
    List<ChatMessage> PublicHistory,
    bool IsHost = false
);

public record StoredFileMeta(
    string StoredFileName,
    string OriginalName,
    string ContentType,
    string SenderId,
    string? ReceiverId,
    bool IsImage,
    string? Sha256 = null,
    long FileSize = 0
);

public record P2pFileInvite(
    string TransferId,
    string CallerId,
    string CallerName,
    string FileName,
    long FileSize
);

public record P2pFileResponse(
    string TransferId,
    string ResponderId,
    bool Accepted,
    string? Reason
);

public record ChunkUploadMeta(
    string UploadId,
    string SenderId,
    string OriginalName,
    long FileSize,
    int TotalChunks,
    string? ReceiverId,
    string? ReplyToId,
    DateTimeOffset CreatedAt
);
