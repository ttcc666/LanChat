namespace LanChat.Models;

public record LoginRequest(string Pin);

public record ChunkInitRequest(
    string? UploadId,
    string FileName,
    long FileSize,
    int TotalChunks,
    string? ReceiverId,
    string? ReplyToId
);

public record ChunkCompleteRequest(string UploadId);

public record InstantUploadRequest(
    string Sha256,
    string FileName,
    long FileSize,
    string? ReceiverId,
    string? ReplyToId
);

public record ZipDownloadRequest(List<string> StoredFileNames);

public record AdminKickRequest(string UserId, bool BlockIp);

public record AdminUnblockRequest(string Ip);
