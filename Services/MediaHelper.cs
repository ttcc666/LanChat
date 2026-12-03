using System.Security.Cryptography;
using Microsoft.AspNetCore.StaticFiles;

namespace LanChat.Services;

public static class MediaHelper
{
    public static readonly FileExtensionContentTypeProvider ContentTypeProvider = new();

    // 仅允许安全光栅图、视频与音频内联预览，排除 .svg/.html 等可执行脚本格式
    public static string DetectMediaType(string ext) => ext.ToLowerInvariant() switch
    {
        ".jpg" or ".jpeg" or ".png" or ".gif" or ".webp" or ".bmp" => "image",
        ".mp4" or ".webm" or ".mov" or ".m4v" => "video",
        ".mp3" or ".wav" or ".ogg" or ".m4a" or ".aac" or ".flac" => "audio",
        _ => "file"
    };

    public static string GetFallbackMediaContentType(string ext) => ext.ToLowerInvariant() switch
    {
        ".mp4" or ".m4v" => "video/mp4",
        ".webm" => "video/webm",
        ".mov" => "video/quicktime",
        ".mp3" => "audio/mpeg",
        ".wav" => "audio/wav",
        ".ogg" => "audio/ogg",
        ".m4a" => "audio/mp4",
        ".aac" => "audio/aac",
        ".flac" => "audio/flac",
        _ => "application/octet-stream"
    };

    public static string ResolveContentType(string fileName, string ext)
    {
        return ContentTypeProvider.TryGetContentType(fileName, out var detected)
            ? detected
            : GetFallbackMediaContentType(ext);
    }

    public static async Task<string> ComputeFileSha256Async(string filePath, CancellationToken cancellationToken)
    {
        await using var fs = new FileStream(filePath, FileMode.Open, FileAccess.Read, FileShare.Read, 131072, useAsync: true);
        var hash = await SHA256.HashDataAsync(fs, cancellationToken);
        return Convert.ToHexStringLower(hash);
    }

    public static string SanitizeUploadId(string? raw)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return string.Empty;

        var trimmed = raw.Trim();
        if (trimmed.Length is < 8 or > 64)
            return string.Empty;

        foreach (var ch in trimmed)
        {
            if (!char.IsAsciiLetterOrDigit(ch) && ch is not ('_' or '-'))
                return string.Empty;
        }

        return trimmed;
    }

    public static List<int> GetUploadedChunkIndices(string sessionDir, int totalChunks)
    {
        var list = new List<int>();
        if (!Directory.Exists(sessionDir))
            return list;

        for (var i = 0; i < totalChunks; i++)
        {
            if (File.Exists(Path.Combine(sessionDir, $"{i:D6}.part")))
                list.Add(i);
        }
        return list;
    }

    public static string MakeUniqueZipEntryName(string originalName, HashSet<string> usedNames)
    {
        var clean = Path.GetFileName(originalName);
        if (string.IsNullOrWhiteSpace(clean))
            clean = "file";

        if (usedNames.Add(clean))
            return clean;

        var baseName = Path.GetFileNameWithoutExtension(clean);
        var ext = Path.GetExtension(clean);
        var counter = 1;
        while (true)
        {
            var candidate = $"{baseName} ({counter}){ext}";
            if (usedNames.Add(candidate))
                return candidate;
            counter++;
        }
    }
}
