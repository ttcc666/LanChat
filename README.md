# LanChat · 局域网实时通讯与文件传输工具

基于 **.NET 10 + ASP.NET Core Minimal API + SignalR + 原生 Web 前端** 构建的免安装局域网实时通讯与高速文件传输工具。零外部数据库、零前端构建工具，支持扫码即连、4 GB 分片断点续传、SHA-256 秒传、WebRTC 音视频通话 / 屏幕共享 / 零磁盘 P2P 文件直传，以及主机主持人控制台。

## 项目架构

```text
LanChat.slnx
├── Program.cs                        # 应用启动与中间件/路由组合根
├── Configuration/
│   └── ServerRuntimeInfo.cs          # 端口探测、自签名 HTTPS 证书与上传目录运行时配置
├── Extensions/
│   ├── ServiceCollectionExtensions.cs # Cookie 鉴权、PIN 限流、SignalR 与核心服务注册
│   └── ApplicationBuilderExtensions.cs # 局域网 IP 白名单/封禁拦截与控制台二维码启动面板
├── Endpoints/
│   ├── AuthEndpoints.cs              # /api/auth/* (状态查询、PIN 登录、退出)
│   ├── SystemEndpoints.cs            # /api/server-info、/api/cert/download (.cer 公钥导出)
│   ├── FileTransferEndpoints.cs      # /api/upload/* (直传/分片/秒传) 与 /api/download/* (单文件/ZIP)
│   └── AdminEndpoints.cs             # /api/admin/* (仅本机 Loopback 可访问的主机控制台接口)
├── Hubs/
│   └── ChatHub.cs                    # SignalR 实时消息、撤回、输入状态与 WebRTC/P2P 信令
├── Models/
│   ├── ChatModels.cs                 # 会话、消息、文件元数据、分片元数据、WebRTC 信令模型
│   └── ApiRequests.cs                # Minimal API 请求 DTO
├── Services/
│   ├── ChatStore.cs                  # 线程安全内存会话/消息存储与文件哈希索引
│   ├── SecurityService.cs            # 6 位 PIN、IP 白名单/封禁与自签名证书生成
│   ├── NetworkHelper.cs              # 本机局域网网卡地址探测
│   ├── QrCodeService.cs              # 终端字符与 SVG 二维码生成
│   ├── MediaHelper.cs                # 媒体类型安全判定、SHA-256 计算与分片/ZIP 辅助
│   └── FileCleanupService.cs         # 后台定时清理过期上传文件与超时分片目录
├── wwwroot/
│   ├── index.html                    # 单页应用入口（支持 PWA）
│   ├── manifest.json / icon.svg      # PWA 清单与图标
│   ├── css/app.css                   # 黑白极简响应式样式
│   └── js/
│       ├── icons.js                  # 统一线性黑白 SVG 图标库
│       ├── utils.js                  # 消息格式化、代码高亮与通用工具
│       ├── state.js                  # 全局状态、DOM 引用与 SignalR 连接实例
│       ├── ui.js                     # 消息渲染、相册灯箱、搜索过滤与会话列表
│       ├── auth.js                   # PIN 口令验证与 Cookie 会话检查
│       ├── upload.js                 # 秒传、单文件直传、并发分片续传与 ZIP 打包
│       ├── voice.js                  # 麦克风语音短消息录制
│       ├── rtc.js                    # WebRTC 音视频通话与屏幕共享
│       ├── p2p.js                    # WebRTC DataChannel 零磁盘流式直传与取消联动
│       ├── admin.js                  # 本机主机管理员控制台逻辑
│       └── main.js                   # ES Module 应用入口、SignalR 路由与事件绑定
└── LanChat.Tests/
    ├── LanChat.Tests.csproj          # xUnit 自动化测试项目
    └── LanChatSecurityAndTransferTests.cs
```

## 快速运行与测试

```bash
# 运行服务端（默认监听 HTTP 5000 与自签名 HTTPS 5001）
dotnet run --project LanChat.csproj

# 运行自动化测试
dotnet test LanChat.slnx
```
