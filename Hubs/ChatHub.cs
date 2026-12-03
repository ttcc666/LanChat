using System.Security.Claims;
using LanChat.Models;
using LanChat.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.SignalR;

namespace LanChat.Hubs;

[Authorize]
public class ChatHub(ChatStore store) : Hub
{
    public async Task<RegisterResponse> RegisterUser(string displayName, string deviceType)
    {
        var userId = GetAuthenticatedUserId();
        var ip = GetClientIp();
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
            PublicHistory: store.GetPublicHistory()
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

    public async Task SendPublicMessage(string content)
    {
        var sender = store.GetUserByConnection(Context.ConnectionId);
        if (sender is null)
            throw new HubException("会话未就绪，请刷新重连");
        if (string.IsNullOrWhiteSpace(content))
            return;

        var cleanText = content.Trim();
        if (cleanText.Length > 4000)
            cleanText = cleanText[..4000];

        var msg = new ChatMessage
        {
            SenderId = sender.UserId,
            SenderName = sender.DisplayName,
            SenderDevice = sender.DeviceType,
            ReceiverId = null,
            Type = "text",
            Content = cleanText
        };

        store.AddPublicMessage(msg);
        await Clients.All.SendAsync("ReceiveMessage", msg);
    }

    public async Task SendPrivateMessage(string targetUserId, string content)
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

        var msg = new ChatMessage
        {
            SenderId = sender.UserId,
            SenderName = sender.DisplayName,
            SenderDevice = sender.DeviceType,
            ReceiverId = target.UserId,
            Type = "text",
            Content = cleanText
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
