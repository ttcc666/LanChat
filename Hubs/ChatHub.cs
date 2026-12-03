using System.Security.Claims;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace LanChat.Hubs;

[Authorize]
public class ChatHub(ChatStore store, SecurityOptions security) : Hub
{
    public override async Task OnConnectedAsync()
    {
        var uid = Context.User?.FindFirstValue(ClaimTypes.NameIdentifier) ?? Context.UserIdentifier;
        var epoch = Context.User?.FindFirstValue("lanchat_epoch");
        if ((!string.IsNullOrWhiteSpace(uid) && security.IsUserRevoked(uid)) ||
            !string.Equals(epoch, security.SessionEpoch, StringComparison.Ordinal))
        {
            Context.Abort();
            return;
        }
        await base.OnConnectedAsync();
    }

    public async Task<RegisterResponse> RegisterUser(string displayName, string deviceType)
    {
        var userId = GetAuthenticatedUserId();
        var epoch = Context.User?.FindFirstValue("lanchat_epoch");
        if (security.IsUserRevoked(userId) || !string.Equals(epoch, security.SessionEpoch, StringComparison.Ordinal))
            throw new HubException("当前会话已失效或已被移除，请重新输入口令登录");

        var ip = GetClientIp();
        var isHost = LanIpFilter.IsLoopback(Context.GetHttpContext()?.Connection.RemoteIpAddress);
        var (self, isBrandNew) = store.RegisterConnection(
            Context.ConnectionId,
            userId,
            displayName,
            deviceType,
            ip);

        var allUsers = store.GetAllUsers();
        await Clients.Others.SendAsync("UsersUpdated", allUsers);

        if (isBrandNew)
        {
            var joinMsg = new ChatMessage
            {
                SenderId = "system",
                SenderName = "系统通知",
                Type = "system",
                Content = $"{self.DisplayName} ({(self.DeviceType == "Mobile" ? "手机" : "电脑")}) 加入了局域网会话"
            };
            store.AddPublicMessage(joinMsg);
            await Clients.Others.SendAsync("ReceiveMessage", joinMsg);
        }

        return new RegisterResponse(
            Self: self,
            Users: allUsers,
            PublicHistory: store.GetPublicHistory(),
            IsHost: isHost
        );
    }

    public async Task<UserSession?> UpdateNickname(string newName)
    {
        var current = store.GetUserByConnection(Context.ConnectionId);
        if (current is null)
            return null;

        var (updated, oldName) = store.UpdateDisplayName(current.UserId, newName);
        if (updated is null)
            return null;

        await Clients.All.SendAsync("UsersUpdated", store.GetAllUsers());

        if (!string.Equals(oldName, updated.DisplayName, StringComparison.Ordinal))
        {
            var sysMsg = new ChatMessage
            {
                SenderId = "system",
                SenderName = "系统通知",
                Type = "system",
                Content = $"「{oldName}」已修改昵称为「{updated.DisplayName}」"
            };
            store.AddPublicMessage(sysMsg);
            await Clients.All.SendAsync("ReceiveMessage", sysMsg);
        }

        return updated;
    }

    public async Task SendPublicMessage(string content, string? replyToId = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null)
            throw new HubException("会话未就绪，请刷新重连");
        if (string.IsNullOrWhiteSpace(content))
            return;

        var cleanText = content.Trim();
        if (cleanText.Length > 4000)
            cleanText = cleanText[..4000];

        var replyQuote = store.FindReplyQuote(replyToId, sender.UserId, null);

        var msg = new ChatMessage
        {
            SenderId = sender.UserId,
            SenderName = sender.DisplayName,
            SenderDevice = sender.DeviceType,
            ReceiverId = null,
            Type = "text",
            Content = cleanText,
            ReplyTo = replyQuote
        };

        store.AddPublicMessage(msg);
        await Clients.All.SendAsync("ReceiveMessage", msg);
    }

    public async Task SendPrivateMessage(string targetUserId, string content, string? replyToId = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null)
            throw new HubException("会话未就绪，请刷新重连");
        if (string.IsNullOrWhiteSpace(targetUserId) || string.IsNullOrWhiteSpace(content))
            return;

        if (string.Equals(targetUserId, sender.UserId, StringComparison.Ordinal))
            throw new HubException("不能向自己发送私聊消息");

        var target = store.GetUserById(targetUserId)
            ?? throw new HubException("目标设备不存在或尚未上线");

        var cleanText = content.Trim();
        if (cleanText.Length > 4000)
            cleanText = cleanText[..4000];

        var replyQuote = store.FindReplyQuote(replyToId, sender.UserId, target.UserId);

        var msg = new ChatMessage
        {
            SenderId = sender.UserId,
            SenderName = sender.DisplayName,
            SenderDevice = sender.DeviceType,
            ReceiverId = target.UserId,
            Type = "text",
            Content = cleanText,
            ReplyTo = replyQuote
        };

        store.AddPrivateMessage(msg);

        var recipientConns = store.GetConnectionIds(sender.UserId)
            .Concat(store.GetConnectionIds(target.UserId))
            .Distinct()
            .ToList();

        if (recipientConns.Count > 0)
        {
            await Clients.Clients(recipientConns).SendAsync("ReceiveMessage", msg);
        }
    }

    public async Task RecallMessage(string messageId)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null)
            throw new HubException("会话未就绪，请刷新重连");

        var (success, error, msg, _) = store.RecallMessage(messageId, sender.UserId);
        if (!success || msg is null)
            throw new HubException(error ?? "撤回失败");

        var notice = new RecallNotification(
            MessageId: msg.Id,
            ReceiverId: msg.ReceiverId,
            SenderId: msg.SenderId,
            SenderName: msg.SenderName
        );

        if (string.IsNullOrWhiteSpace(msg.ReceiverId))
        {
            await Clients.All.SendAsync("MessageRecalled", notice);
        }
        else
        {
            var recipientConns = store.GetConnectionIds(msg.SenderId)
                .Concat(store.GetConnectionIds(msg.ReceiverId))
                .Distinct()
                .ToList();

            if (recipientConns.Count > 0)
            {
                await Clients.Clients(recipientConns).SendAsync("MessageRecalled", notice);
            }
        }
    }

    public Task<List<ChatMessage>> GetPrivateHistory(string targetUserId)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(targetUserId))
            return Task.FromResult<List<ChatMessage>>([]);

        return Task.FromResult(store.GetPrivateHistory(sender.UserId, targetUserId));
    }

    public async Task SendTyping(string? targetUserId)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null)
            return;

        if (string.IsNullOrWhiteSpace(targetUserId))
        {
            await Clients.Others.SendAsync("UserTyping", new
            {
                senderId = sender.UserId,
                senderName = sender.DisplayName,
                receiverId = (string?)null
            });
        }
        else
        {
            var targetConns = store.GetConnectionIds(targetUserId);
            if (targetConns.Count > 0)
            {
                await Clients.Clients(targetConns).SendAsync("UserTyping", new
                {
                    senderId = sender.UserId,
                    senderName = sender.DisplayName,
                    receiverId = targetUserId
                });
            }
        }
    }

    // ==================== WebRTC 局域网 P2P 信令 ====================

    public async Task InviteCall(string callId, string targetUserId, string mode)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId)
            ?? throw new HubException("会话未就绪，请刷新重连");

        if (string.IsNullOrWhiteSpace(callId) || string.IsNullOrWhiteSpace(targetUserId))
            throw new HubException("通话参数无效");

        if (string.Equals(targetUserId, sender.UserId, StringComparison.Ordinal))
            throw new HubException("不能向自己发起通话");

        var normalizedMode = mode is "audio" or "video" or "screen" ? mode : "audio";
        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            throw new HubException("对方当前不在线，无法发起通话");

        var invite = new RtcCallInvite(
            CallId: callId,
            CallerId: sender.UserId,
            CallerName: sender.DisplayName,
            CallerDevice: sender.DeviceType,
            Mode: normalizedMode
        );
        await Clients.Clients(targetConns).SendAsync("RtcCallInvite", invite);
    }

    public async Task RespondCall(string callId, string targetUserId, bool accepted, string? reason = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(callId) || string.IsNullOrWhiteSpace(targetUserId))
            return;

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            return;

        var resp = new RtcCallResponse(
            CallId: callId,
            ResponderId: sender.UserId,
            ResponderName: sender.DisplayName,
            Accepted: accepted,
            Reason: reason
        );
        await Clients.Clients(targetConns).SendAsync("RtcCallResponse", resp);
    }

    public async Task SendRtcSignal(string callId, string targetUserId, string signalType, string payloadJson)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(callId) || string.IsNullOrWhiteSpace(targetUserId))
            return;

        if (signalType is not ("offer" or "answer" or "ice" or "renegotiate"))
            return;

        if (string.IsNullOrEmpty(payloadJson) || payloadJson.Length > 200_000)
            return;

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            return;

        var packet = new RtcSignalPacket(
            CallId: callId,
            SenderId: sender.UserId,
            SignalType: signalType,
            PayloadJson: payloadJson
        );
        await Clients.Clients(targetConns).SendAsync("RtcSignal", packet);
    }

    public async Task EndCall(string callId, string targetUserId, string? reason = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(callId) || string.IsNullOrWhiteSpace(targetUserId))
            return;

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            return;

        var ended = new RtcCallEnded(
            CallId: callId,
            SenderId: sender.UserId,
            Reason: reason ?? "hangup"
        );
        await Clients.Clients(targetConns).SendAsync("RtcCallEnded", ended);
    }

    // ==================== WebRTC DataChannel 零磁盘文件直传信令 ====================

    public async Task InviteP2pFile(string transferId, string targetUserId, string fileName, long fileSize)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId)
            ?? throw new HubException("会话未就绪，请刷新重连");

        if (string.IsNullOrWhiteSpace(transferId) || string.IsNullOrWhiteSpace(targetUserId) || fileSize <= 0)
            throw new HubException("直传参数无效");

        if (string.Equals(targetUserId, sender.UserId, StringComparison.Ordinal))
            throw new HubException("不能向自己发起 P2P 直传");

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            throw new HubException("对方当前不在线，无法发起 P2P 直传");

        var cleanName = Path.GetFileName(fileName);
        if (string.IsNullOrWhiteSpace(cleanName))
            cleanName = "file";

        await Clients.Clients(targetConns).SendAsync("P2pFileInvite", new P2pFileInvite(
            TransferId: transferId,
            CallerId: sender.UserId,
            CallerName: sender.DisplayName,
            FileName: cleanName,
            FileSize: fileSize
        ));
    }

    public async Task RespondP2pFile(string transferId, string targetUserId, bool accepted, string? reason = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(transferId) || string.IsNullOrWhiteSpace(targetUserId))
            return;

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            return;

        await Clients.Clients(targetConns).SendAsync("P2pFileResponse", new P2pFileResponse(
            TransferId: transferId,
            ResponderId: sender.UserId,
            Accepted: accepted,
            Reason: reason
        ));
    }

    public async Task CancelP2pFile(string transferId, string targetUserId, string? reason = null)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null || string.IsNullOrWhiteSpace(transferId) || string.IsNullOrWhiteSpace(targetUserId))
            return;

        var targetConns = store.GetConnectionIds(targetUserId);
        if (targetConns.Count == 0)
            return;

        await Clients.Clients(targetConns).SendAsync("P2pFileCancelled", new
        {
            transferId,
            senderId = sender.UserId,
            reason = reason ?? "对方已取消传输"
        });
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        var (_, becameOffline) = store.RemoveConnection(Context.ConnectionId);
        if (becameOffline)
        {
            await Clients.All.SendAsync("UsersUpdated", store.GetAllUsers());
        }
        await base.OnDisconnectedAsync(exception);
    }

    private string GetAuthenticatedUserId()
    {
        var uid = Context.User?.FindFirstValue(ClaimTypes.NameIdentifier) ?? Context.UserIdentifier;
        if (string.IsNullOrWhiteSpace(uid))
            throw new HubException("未授权的会话");
        return uid;
    }

    private string GetClientIp()
    {
        var remoteIp = Context.GetHttpContext()?.Connection.RemoteIpAddress;
        if (remoteIp is null)
            return "未知";

        if (remoteIp.IsIPv4MappedToIPv6)
            remoteIp = remoteIp.MapToIPv4();

        var str = remoteIp.ToString();
        return str == "::1" ? "127.0.0.1" : str;
    }
}
