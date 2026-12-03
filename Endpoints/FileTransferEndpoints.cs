using System.IO.Compression;
using System.Security.Claims;
using System.Text.Json;
using LanChat.Configuration;
using LanChat.Hubs;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.SignalR;

namespace LanChat.Endpoints;

public static class FileTransferEndpoints
{
    public static IEndpointRouteBuilder MapFileTransferEndpoints(this IEndpointRouteBuilder app)
    {
        app.MapPost("/api/upload", UploadSingleFile).RequireAuthorization();
        app.MapPost("/api/upload/chunk/init", InitChunkUpload).RequireAuthorization();
        app.MapGet("/api/upload/chunk/status/{uploadId}", GetChunkUploadStatus).RequireAuthorization();
        app.MapPost("/api/upload/chunk", UploadChunkPart).RequireAuthorization();
        app.MapPost("/api/upload/chunk/complete", CompleteChunkUpload).RequireAuthorization();
        app.MapPost("/api/upload/instant", InstantUpload).RequireAuthorization();
        app.MapGet("/api/download/{storedFileName}", DownloadSingleFile).RequireAuthorization();
        app.MapPost("/api/download/zip", DownloadBatchZip).RequireAuthorization();
        return app;
    }

    private static async Task<IResult> UploadSingleFile(
        HttpRequest request,
        HttpContext httpContext,
        ChatStore store,
        IHubContext<ChatHub> hubContext,
        ServerRuntimeInfo runtime,
        CancellationToken cancellationToken)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        var sender = store.GetUserById(senderId);
        if (sender is null)
            return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

        if (!request.HasFormContentType)
            return Results.BadRequest(new { error = "请求格式必须为 multipart/form-data" });

        if (request.ContentLength is > ServerRuntimeInfo.MaxMultipartRequestBytes)
            return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);

        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(cancellationToken);
        }
        catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);
        }
        catch (InvalidDataException)
        {
            return Results.BadRequest(new { error = "上传请求体格式无效或已损坏" });
        }
        catch (OperationCanceledException)
        {
            return Results.StatusCode(499);
        }

        var file = form.Files.GetFile("file");
        var receiverId = form["receiverId"].ToString();
        var targetReceiver = string.IsNullOrWhiteSpace(receiverId) ? null : receiverId.Trim();
        var replyToId = form["replyToId"].ToString();
        var replyQuote = store.FindReplyQuote(replyToId, sender.UserId, targetReceiver);

        if (targetReceiver is not null)
        {
            if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
                return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

            if (store.GetUserById(targetReceiver) is null)
                return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
        }

        if (file is null || file.Length == 0)
            return Results.BadRequest(new { error = "未选择有效文件" });

        if (file.Length > ServerRuntimeInfo.MaxUploadFileSizeBytes)
            return Results.Json(new { error = "单个文件不能超过 500 MB" }, statusCode: StatusCodes.Status413PayloadTooLarge);

        var originalName = Path.GetFileName(file.FileName);
        if (string.IsNullOrWhiteSpace(originalName))
            originalName = $"file_{DateTime.Now:HHmmss}";

        var ext = Path.GetExtension(originalName);
        if (ext.Length > 16) ext = string.Empty;

        var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
        var savePath = Path.Combine(runtime.UploadsDir, storedFileName);

        try
        {
            await using var stream = new FileStream(savePath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true);
            await file.CopyToAsync(stream, cancellationToken);
        }
        catch (OperationCanceledException)
        {
            TryDeleteFile(savePath);
            return Results.StatusCode(499);
        }
        catch
        {
            TryDeleteFile(savePath);
            throw;
        }

        var sha256Hex = await MediaHelper.ComputeFileSha256Async(savePath, cancellationToken);
        var msg = await RegisterAndBroadcastFileMessageAsync(
            store, hubContext, sender, targetReceiver, originalName, ext, storedFileName, file.Length, sha256Hex, replyQuote);

        return Results.Ok(msg);
    }

    private static async Task<IResult> InitChunkUpload(
        ChunkInitRequest req,
        HttpContext httpContext,
        ChatStore store,
        ServerRuntimeInfo runtime)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        var sender = store.GetUserById(senderId);
        if (sender is null)
            return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

        if (req.FileSize <= 0 || req.FileSize > ServerRuntimeInfo.MaxChunkedFileSizeBytes)
            return Results.Json(new { error = "分片上传单个文件大小需在 1 B ~ 4 GB 之间" }, statusCode: StatusCodes.Status413PayloadTooLarge);

        if (req.TotalChunks is < 1 or > 2000)
            return Results.BadRequest(new { error = "分片数量超出允许范围（1 ~ 2000）" });

        var targetReceiver = string.IsNullOrWhiteSpace(req.ReceiverId) ? null : req.ReceiverId.Trim();
        if (targetReceiver is not null)
        {
            if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
                return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

            if (store.GetUserById(targetReceiver) is null)
                return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
        }

        var originalName = Path.GetFileName(req.FileName);
        if (string.IsNullOrWhiteSpace(originalName))
            originalName = $"file_{DateTime.Now:HHmmss}";

        var uploadId = MediaHelper.SanitizeUploadId(req.UploadId);
        if (string.IsNullOrEmpty(uploadId))
            uploadId = $"chk_{Guid.NewGuid():N}";

        var sessionDir = Path.Combine(runtime.ChunksRootDir, uploadId);
        var metaPath = Path.Combine(sessionDir, "meta.json");

        if (File.Exists(metaPath))
        {
            try
            {
                var existing = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath));
                if (existing is not null &&
                    string.Equals(existing.SenderId, sender.UserId, StringComparison.Ordinal) &&
                    existing.FileSize == req.FileSize &&
                    existing.TotalChunks == req.TotalChunks &&
                    string.Equals(existing.OriginalName, originalName, StringComparison.Ordinal))
                {
                    var uploaded = MediaHelper.GetUploadedChunkIndices(sessionDir, existing.TotalChunks);
                    return Results.Ok(new { uploadId, uploadedChunks = uploaded, resumed = uploaded.Count > 0 });
                }
            }
            catch
            {
                // 元数据损坏则重建新会话
            }

            uploadId = $"chk_{Guid.NewGuid():N}";
            sessionDir = Path.Combine(runtime.ChunksRootDir, uploadId);
            metaPath = Path.Combine(sessionDir, "meta.json");
        }

        Directory.CreateDirectory(sessionDir);
        var meta = new ChunkUploadMeta(
            UploadId: uploadId,
            SenderId: sender.UserId,
            OriginalName: originalName,
            FileSize: req.FileSize,
            TotalChunks: req.TotalChunks,
            ReceiverId: targetReceiver,
            ReplyToId: string.IsNullOrWhiteSpace(req.ReplyToId) ? null : req.ReplyToId.Trim(),
            CreatedAt: DateTimeOffset.UtcNow
        );
        await File.WriteAllTextAsync(metaPath, JsonSerializer.Serialize(meta));

        return Results.Ok(new { uploadId, uploadedChunks = Array.Empty<int>(), resumed = false });
    }

    private static async Task<IResult> GetChunkUploadStatus(
        string uploadId,
        HttpContext httpContext,
        ServerRuntimeInfo runtime)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        var safeId = MediaHelper.SanitizeUploadId(uploadId);
        if (string.IsNullOrEmpty(safeId))
            return Results.BadRequest(new { error = "无效的上传任务 ID" });

        var sessionDir = Path.Combine(runtime.ChunksRootDir, safeId);
        var metaPath = Path.Combine(sessionDir, "meta.json");
        if (!File.Exists(metaPath))
            return Results.NotFound(new { error = "分片任务不存在或已过期" });

        var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath));
        if (meta is null || !string.Equals(meta.SenderId, senderId, StringComparison.Ordinal))
            return Results.Forbid();

        var uploaded = MediaHelper.GetUploadedChunkIndices(sessionDir, meta.TotalChunks);
        return Results.Ok(new { uploadId = safeId, uploadedChunks = uploaded });
    }

    private static async Task<IResult> UploadChunkPart(
        HttpRequest request,
        HttpContext httpContext,
        ServerRuntimeInfo runtime,
        CancellationToken cancellationToken)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        if (!request.HasFormContentType)
            return Results.BadRequest(new { error = "请求格式必须为 multipart/form-data" });

        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(cancellationToken);
        }
        catch (OperationCanceledException)
        {
            return Results.StatusCode(499);
        }

        var safeId = MediaHelper.SanitizeUploadId(form["uploadId"].ToString());
        if (string.IsNullOrEmpty(safeId))
            return Results.BadRequest(new { error = "无效的上传任务 ID" });

        if (!int.TryParse(form["index"].ToString(), out var index))
            return Results.BadRequest(new { error = "无效的分片索引" });

        var chunkFile = form.Files.GetFile("chunk");
        if (chunkFile is null || chunkFile.Length == 0 || chunkFile.Length > ServerRuntimeInfo.MaxChunkSizeBytes)
            return Results.BadRequest(new { error = "分片数据无效或超过单片 20 MB 上限" });

        var sessionDir = Path.Combine(runtime.ChunksRootDir, safeId);
        var metaPath = Path.Combine(sessionDir, "meta.json");
        if (!File.Exists(metaPath))
            return Results.NotFound(new { error = "分片任务不存在或已过期" });

        var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath, cancellationToken));
        if (meta is null || !string.Equals(meta.SenderId, senderId, StringComparison.Ordinal))
            return Results.Forbid();

        if (index < 0 || index >= meta.TotalChunks)
            return Results.BadRequest(new { error = "分片索引越界" });

        var partPath = Path.Combine(sessionDir, $"{index:D6}.part");
        var tmpPath = Path.Combine(sessionDir, $"{index:D6}_{Guid.NewGuid():N}.tmp");

        try
        {
            await using (var fs = new FileStream(tmpPath, FileMode.Create, FileAccess.Write, FileShare.None, 81920, useAsync: true))
            {
                await chunkFile.CopyToAsync(fs, cancellationToken);
            }
            File.Move(tmpPath, partPath, overwrite: true);
        }
        catch (OperationCanceledException)
        {
            TryDeleteFile(tmpPath);
            return Results.StatusCode(499);
        }
        catch
        {
            TryDeleteFile(tmpPath);
            throw;
        }

        return Results.Ok(new { uploadId = safeId, index, received = true });
    }

    private static async Task<IResult> CompleteChunkUpload(
        ChunkCompleteRequest req,
        HttpContext httpContext,
        ChatStore store,
        IHubContext<ChatHub> hubContext,
        ServerRuntimeInfo runtime,
        CancellationToken cancellationToken)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        var sender = store.GetUserById(senderId);
        if (sender is null)
            return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

        var safeId = MediaHelper.SanitizeUploadId(req.UploadId);
        if (string.IsNullOrEmpty(safeId))
            return Results.BadRequest(new { error = "无效的上传任务 ID" });

        var sessionDir = Path.Combine(runtime.ChunksRootDir, safeId);
        var metaPath = Path.Combine(sessionDir, "meta.json");
        if (!File.Exists(metaPath))
            return Results.NotFound(new { error = "分片任务不存在或已过期" });

        var meta = JsonSerializer.Deserialize<ChunkUploadMeta>(await File.ReadAllTextAsync(metaPath, cancellationToken));
        if (meta is null || !string.Equals(meta.SenderId, sender.UserId, StringComparison.Ordinal))
            return Results.Forbid();

        for (var i = 0; i < meta.TotalChunks; i++)
        {
            if (!File.Exists(Path.Combine(sessionDir, $"{i:D6}.part")))
                return Results.BadRequest(new { error = $"缺少第 {i + 1} 个分片，请继续上传" });
        }

        var ext = Path.GetExtension(meta.OriginalName);
        if (ext.Length > 16) ext = string.Empty;
        var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
        var savePath = Path.Combine(runtime.UploadsDir, storedFileName);

        long totalWritten = 0;
        try
        {
            await using var output = new FileStream(savePath, FileMode.Create, FileAccess.Write, FileShare.None, 262144, useAsync: true);
            for (var i = 0; i < meta.TotalChunks; i++)
            {
                var partPath = Path.Combine(sessionDir, $"{i:D6}.part");
                await using var partStream = new FileStream(partPath, FileMode.Open, FileAccess.Read, FileShare.Read, 262144, useAsync: true);
                totalWritten += partStream.Length;
                if (totalWritten > ServerRuntimeInfo.MaxChunkedFileSizeBytes)
                    throw new InvalidOperationException("合并后文件超过 4 GB 上限");
                await partStream.CopyToAsync(output, cancellationToken);
            }
        }
        catch (OperationCanceledException)
        {
            TryDeleteFile(savePath);
            return Results.StatusCode(499);
        }
        catch
        {
            TryDeleteFile(savePath);
            throw;
        }

        try
        {
            Directory.Delete(sessionDir, recursive: true);
        }
        catch
        {
            // 清理失败将由后台任务回收
        }

        var sha256Hex = totalWritten <= 512L * 1024 * 1024
            ? await MediaHelper.ComputeFileSha256Async(savePath, cancellationToken)
            : null;
        var replyQuote = store.FindReplyQuote(meta.ReplyToId, sender.UserId, meta.ReceiverId);

        var msg = await RegisterAndBroadcastFileMessageAsync(
            store, hubContext, sender, meta.ReceiverId, meta.OriginalName, ext, storedFileName, totalWritten, sha256Hex, replyQuote);

        return Results.Ok(msg);
    }

    private static async Task<IResult> InstantUpload(
        InstantUploadRequest req,
        HttpContext httpContext,
        ChatStore store,
        IHubContext<ChatHub> hubContext,
        ServerRuntimeInfo runtime,
        CancellationToken cancellationToken)
    {
        var senderId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(senderId))
            return Results.Unauthorized();

        var sender = store.GetUserById(senderId);
        if (sender is null)
            return Results.BadRequest(new { error = "发送者会话尚未就绪，请刷新页面重连" });

        if (string.IsNullOrWhiteSpace(req.Sha256) || req.Sha256.Trim().Length != 64 || req.FileSize <= 0)
            return Results.Ok(new { matched = false });

        var targetReceiver = string.IsNullOrWhiteSpace(req.ReceiverId) ? null : req.ReceiverId.Trim();
        if (targetReceiver is not null)
        {
            if (string.Equals(targetReceiver, sender.UserId, StringComparison.Ordinal))
                return Results.BadRequest(new { error = "不能向自己发送私聊文件" });

            if (store.GetUserById(targetReceiver) is null)
                return Results.BadRequest(new { error = "目标接收设备不存在或尚未上线" });
        }

        var matchedMeta = store.FindFileByHash(req.Sha256, req.FileSize);
        if (matchedMeta is null)
            return Results.Ok(new { matched = false });

        var sourcePath = Path.Combine(runtime.UploadsDir, Path.GetFileName(matchedMeta.StoredFileName));
        if (!File.Exists(sourcePath))
            return Results.Ok(new { matched = false });

        var originalName = Path.GetFileName(req.FileName);
        if (string.IsNullOrWhiteSpace(originalName))
            originalName = matchedMeta.OriginalName;

        var ext = Path.GetExtension(originalName);
        if (ext.Length > 16) ext = string.Empty;
        var storedFileName = $"{DateTime.Now:yyyyMMdd_HHmmss}_{Guid.NewGuid():N}{ext}";
        var destPath = Path.Combine(runtime.UploadsDir, storedFileName);

        await using (var src = new FileStream(sourcePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true))
        await using (var dst = new FileStream(destPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072, useAsync: true))
        {
            await src.CopyToAsync(dst, cancellationToken);
        }

        var replyQuote = store.FindReplyQuote(req.ReplyToId, sender.UserId, targetReceiver);
        var msg = await RegisterAndBroadcastFileMessageAsync(
            store, hubContext, sender, targetReceiver, originalName, ext, storedFileName, req.FileSize, req.Sha256.Trim().ToLowerInvariant(), replyQuote);

        return Results.Ok(new { matched = true, message = msg });
    }

    private static IResult DownloadSingleFile(
        string storedFileName,
        string? inline,
        HttpContext httpContext,
        ChatStore store,
        ServerRuntimeInfo runtime)
    {
        var requesterId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(requesterId))
            return TypedResults.Unauthorized();

        var safeStored = Path.GetFileName(storedFileName);
        var filePath = Path.Combine(runtime.UploadsDir, safeStored);
        if (!File.Exists(filePath))
            return TypedResults.NotFound("文件不存在或已被清理");

        var meta = store.GetFileMeta(safeStored);
        if (meta is null)
            return TypedResults.NotFound("文件元数据不存在或已被清理");

        if (!string.IsNullOrWhiteSpace(meta.ReceiverId))
        {
            var isParticipant = string.Equals(requesterId, meta.SenderId, StringComparison.Ordinal) ||
                                string.Equals(requesterId, meta.ReceiverId, StringComparison.Ordinal);
            if (!isParticipant)
                return TypedResults.Forbid();
        }

        var downloadName = meta.OriginalName;
        var contentType = meta.ContentType;
        var isInline = string.Equals(inline, "true", StringComparison.OrdinalIgnoreCase) || inline == "1";

        var safeInlineExt = MediaHelper.DetectMediaType(Path.GetExtension(downloadName)) is "image" or "video" or "audio";
        if (isInline && meta.IsImage && safeInlineExt)
        {
            return TypedResults.PhysicalFile(filePath, contentType, enableRangeProcessing: true);
        }

        return TypedResults.PhysicalFile(filePath, contentType, fileDownloadName: downloadName, enableRangeProcessing: true);
    }

    private static async Task<IResult> DownloadBatchZip(
        ZipDownloadRequest req,
        HttpContext httpContext,
        ChatStore store,
        ServerRuntimeInfo runtime,
        CancellationToken cancellationToken)
    {
        var requesterId = httpContext.User.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(requesterId))
            return Results.Unauthorized();

        if (req.StoredFileNames is null || req.StoredFileNames.Count == 0)
            return Results.BadRequest(new { error = "请至少选择一个文件" });

        var distinctNames = req.StoredFileNames
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .Select(n => Path.GetFileName(n)!)
            .Where(n => !string.IsNullOrWhiteSpace(n))
            .Distinct(StringComparer.Ordinal)
            .Take(50)
            .ToList();

        var validFiles = new List<(string FilePath, string OriginalName)>();
        foreach (var safeName in distinctNames)
        {
            var filePath = Path.Combine(runtime.UploadsDir, safeName);
            if (!File.Exists(filePath))
                continue;

            var meta = store.GetFileMeta(safeName);
            if (meta is null)
                continue;

            if (!string.IsNullOrWhiteSpace(meta.ReceiverId))
            {
                var isParticipant = string.Equals(requesterId, meta.SenderId, StringComparison.Ordinal) ||
                                    string.Equals(requesterId, meta.ReceiverId, StringComparison.Ordinal);
                if (!isParticipant)
                    return Results.Forbid();
            }

            validFiles.Add((filePath, meta.OriginalName));
        }

        if (validFiles.Count == 0)
            return Results.NotFound(new { error = "所选文件均不存在或已被清理" });

        var tempZipPath = Path.Combine(runtime.ChunksRootDir, $"batch_{Guid.NewGuid():N}.zip");
        try
        {
            var usedEntryNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            await using (var zipFs = new FileStream(tempZipPath, FileMode.Create, FileAccess.Write, FileShare.None, 131072, useAsync: true))
            using (var archive = new ZipArchive(zipFs, ZipArchiveMode.Create, leaveOpen: false))
            {
                foreach (var (filePath, originalName) in validFiles)
                {
                    cancellationToken.ThrowIfCancellationRequested();
                    var entryName = MediaHelper.MakeUniqueZipEntryName(originalName, usedEntryNames);
                    var entry = archive.CreateEntry(entryName, CompressionLevel.Fastest);
                    await using var entryStream = entry.Open();
                    await using var srcStream = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true);
                    await srcStream.CopyToAsync(entryStream, cancellationToken);
                }
            }
        }
        catch (OperationCanceledException)
        {
            TryDeleteFile(tempZipPath);
            return Results.StatusCode(499);
        }
        catch
        {
            TryDeleteFile(tempZipPath);
            throw;
        }

        httpContext.Response.OnCompleted(() =>
        {
            TryDeleteFile(tempZipPath);
            return Task.CompletedTask;
        });

        return Results.File(
            tempZipPath,
            contentType: "application/zip",
            fileDownloadName: $"LanChat_Files_{DateTime.Now:yyyyMMdd_HHmmss}.zip");
    }

    private static async Task<ChatMessage> RegisterAndBroadcastFileMessageAsync(
        ChatStore store,
        IHubContext<ChatHub> hubContext,
        UserSession sender,
        string? targetReceiver,
        string originalName,
        string ext,
        string storedFileName,
        long fileSize,
        string? sha256Hex,
        ReplyQuote? replyQuote)
    {
        var msgType = MediaHelper.DetectMediaType(ext);
        var isImage = msgType == "image";
        var isPlayableMedia = msgType is "video" or "audio";
        var detectedContentType = MediaHelper.ResolveContentType(originalName, ext);

        store.RegisterFile(new StoredFileMeta(
            StoredFileName: storedFileName,
            OriginalName: originalName,
            ContentType: detectedContentType,
            SenderId: sender.UserId,
            ReceiverId: targetReceiver,
            IsImage: isImage || isPlayableMedia,
            Sha256: sha256Hex,
            FileSize: fileSize
        ));

        var fileUrl = (isImage || isPlayableMedia)
            ? $"/api/download/{storedFileName}?inline=true"
            : $"/api/download/{storedFileName}";
        var downloadUrl = $"/api/download/{storedFileName}";

        var msg = new ChatMessage
        {
            SenderId = sender.UserId,
            SenderName = sender.DisplayName,
            SenderDevice = sender.DeviceType,
            ReceiverId = targetReceiver,
            Type = msgType,
            Content = originalName,
            FileName = originalName,
            FileSize = fileSize,
            StoredFileName = storedFileName,
            FileUrl = fileUrl,
            DownloadUrl = downloadUrl,
            ReplyTo = replyQuote
        };

        if (targetReceiver is null)
        {
            store.AddPublicMessage(msg);
            await hubContext.Clients.All.SendAsync("ReceiveMessage", msg);
        }
        else
        {
            store.AddPrivateMessage(msg);
            var conns = store.GetConnectionIds(sender.UserId)
                .Concat(store.GetConnectionIds(targetReceiver))
                .Distinct()
                .ToList();

            if (conns.Count > 0)
            {
                await hubContext.Clients.Clients(conns).SendAsync("ReceiveMessage", msg);
            }
        }

        return msg;
    }

    private static void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
                File.Delete(path);
        }
        catch
        {
            // 忽略残留文件删除异常
        }
    }
}
