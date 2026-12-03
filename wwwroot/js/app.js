(() => {
  "use strict";

  const PUBLIC_ROOM = "__public__";
  const STORAGE_NICKNAME = "lanchat_nickname";
  const DEFAULT_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;

  // 统一线性黑白 SVG 图标库（零 Emoji）
  const ICONS = {
    globe: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
    phone: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    laptop: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`,
    lock: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    file: (cls = "icon icon-lg") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
    chat: (cls = "icon icon-lg") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    typing: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>`,
    copy: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`
  };

  // 状态管理（userId 由服务端鉴权 Cookie 统一签发，防止前端伪造）
  const state = {
    userId: "",
    nickname: localStorage.getItem(STORAGE_NICKNAME) || "",
    deviceType: detectDeviceType(),
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    self: null,
    users: [],
    activeRoom: PUBLIC_ROOM,
    publicMessages: [],
    privateMessages: new Map(),
    unreadCounts: new Map(),
    lastPreview: new Map(),
    typingTimer: null,
    lastTypingSentAt: 0,
    reconnectTimer: null,
    isConnecting: false,
    manualLogout: false,
    currentUploadXhr: null,
    uploadCancelled: false,
    uploadQueue: [],
    isUploading: false,
    uploadTotalCount: 0,
    uploadDoneCount: 0,
    pendingBottomCount: 0
  };

  // DOM 引用
  const els = {
    sidebar: document.getElementById("sidebar"),
    sidebarBackdrop: document.getElementById("sidebarBackdrop"),
    mobileMenuBtn: document.getElementById("mobileMenuBtn"),
    mobileTotalDot: document.getElementById("mobileTotalDot"),
    selfAvatar: document.getElementById("selfAvatar"),
    selfName: document.getElementById("selfName"),
    selfMeta: document.getElementById("selfMeta"),
    editNameBtn: document.getElementById("editNameBtn"),
    onlineCountLabel: document.getElementById("onlineCountLabel"),
    roomList: document.getElementById("roomList"),
    chatMain: document.getElementById("chatMain"),
    chatTitle: document.getElementById("chatTitle"),
    chatSubtitle: document.getElementById("chatSubtitle"),
    connPill: document.getElementById("connPill"),
    connText: document.getElementById("connText"),
    messageList: document.getElementById("messageList"),
    typingBar: document.getElementById("typingBar"),
    uploadProgressWrap: document.getElementById("uploadProgressWrap"),
    uploadLabel: document.getElementById("uploadLabel"),
    uploadProgressFill: document.getElementById("uploadProgressFill"),
    uploadPercent: document.getElementById("uploadPercent"),
    cancelUploadBtn: document.getElementById("cancelUploadBtn"),
    scrollBottomBtn: document.getElementById("scrollBottomBtn"),
    scrollBottomText: document.getElementById("scrollBottomText"),
    fileInput: document.getElementById("fileInput"),
    attachBtn: document.getElementById("attachBtn"),
    msgInput: document.getElementById("msgInput"),
    sendBtn: document.getElementById("sendBtn"),
    topQrBtn: document.getElementById("topQrBtn"),
    logoutBtn: document.getElementById("logoutBtn"),
    bottomQrBtn: document.getElementById("bottomQrBtn"),
    qrModal: document.getElementById("qrModal"),
    closeQrBtn: document.getElementById("closeQrBtn"),
    qrBox: document.getElementById("qrBox"),
    adapterSelectWrap: document.getElementById("adapterSelectWrap"),
    adapterSelect: document.getElementById("adapterSelect"),
    lanUrlInput: document.getElementById("lanUrlInput"),
    copyUrlBtn: document.getElementById("copyUrlBtn"),
    nameModal: document.getElementById("nameModal"),
    closeNameBtn: document.getElementById("closeNameBtn"),
    cancelNameBtn: document.getElementById("cancelNameBtn"),
    saveNameBtn: document.getElementById("saveNameBtn"),
    nameInput: document.getElementById("nameInput"),
    lightboxModal: document.getElementById("lightboxModal"),
    lightboxImg: document.getElementById("lightboxImg"),
    lightboxCaption: document.getElementById("lightboxCaption"),
    lightboxDownload: document.getElementById("lightboxDownload"),
    closeLightboxBtn: document.getElementById("closeLightboxBtn"),
    toastContainer: document.getElementById("toastContainer"),
    qrPinRow: document.getElementById("qrPinRow"),
    qrPinText: document.getElementById("qrPinText"),
    authOverlay: document.getElementById("authOverlay"),
    pinInput: document.getElementById("pinInput"),
    authError: document.getElementById("authError"),
    pinSubmitBtn: document.getElementById("pinSubmitBtn")
  };

  // 建立 SignalR 连接
  const connection = new signalR.HubConnectionBuilder()
    .withUrl("/hubs/chat")
    .withAutomaticReconnect([0, 1000, 2000, 3000, 5000])
    .build();

  connection.on("UsersUpdated", (users) => {
    state.users = users || [];
    const latestSelf = state.users.find((u) => u.userId === state.userId);
    if (latestSelf) {
      state.self = latestSelf;
      if (state.nickname && latestSelf.displayName) {
        state.nickname = latestSelf.displayName;
        if (localStorage.getItem(STORAGE_NICKNAME)) {
          localStorage.setItem(STORAGE_NICKNAME, state.nickname);
        }
      }
      renderSelfCard();
    }
    renderRoomList();
    renderChatHeader();
  });

  connection.on("ReceiveMessage", (msg) => {
    handleIncomingMessage(msg);
  });

  connection.on("UserTyping", (info) => {
    if (!info || info.senderId === state.userId) return;
    const isCurrentPublic = state.activeRoom === PUBLIC_ROOM && !info.receiverId;
    const isCurrentPrivate = state.activeRoom === info.senderId && info.receiverId === state.userId;

    if (isCurrentPublic || isCurrentPrivate) {
      els.typingBar.innerHTML = `${ICONS.typing()} <span>${escapeHtml(info.senderName)} 正在输入...</span>`;
      clearTimeout(state.typingTimer);
      state.typingTimer = setTimeout(() => {
        els.typingBar.innerHTML = "";
      }, 2500);
    }
  });

  connection.onreconnecting(() => {
    setConnectionStatus("reconnecting", "正在重连");
  });

  connection.onreconnected(async () => {
    setConnectionStatus("connected", "已连接");
    try {
      await registerSession(false);
    } catch (err) {
      console.error("重连后注册会话失败:", err);
      setConnectionStatus("disconnected", "重试中");
      try {
        await connection.stop();
      } catch (_) {}
      scheduleReconnect();
    }
  });

  connection.onclose(() => {
    setConnectionStatus("disconnected", "已断开");
    if (!state.manualLogout && !els.authOverlay.classList.contains("open")) {
      scheduleReconnect();
    }
  });

  async function bootstrap() {
    bindEvents();
    const authed = await ensureAuthenticated();
    if (!authed) {
      return;
    }
    await connectSignalR();
  }

  async function ensureAuthenticated() {
    const params = new URLSearchParams(window.location.search);
    const urlPin = params.get("pin");

    if (urlPin) {
      // 扫码免密进入：静默校验后立即从地址栏移除敏感 PIN
      const cleanUrl = window.location.pathname + window.location.hash;
      window.history.replaceState({}, document.title, cleanUrl);
      const ok = await submitPinLogin(urlPin, true);
      if (ok) return true;
    }

    try {
      const resp = await fetch("/api/auth/status");
      if (resp.ok) {
        const data = await resp.json();
        if (data.maxUploadBytes) {
          state.maxUploadBytes = data.maxUploadBytes;
        }
        if (data.authenticated && data.userId) {
          state.userId = data.userId;
          els.authOverlay.classList.remove("open");
          return true;
        }
      }
    } catch (_) {}

    showAuthLock();
    return false;
  }

  function showAuthLock(msg) {
    els.authError.textContent = msg || "";
    els.authOverlay.classList.add("open");
    setTimeout(() => els.pinInput.focus(), 60);
  }

  async function submitPinLogin(pin, silent = false) {
    const cleanPin = (pin || "").trim();
    if (!cleanPin) {
      if (!silent) els.authError.textContent = "请输入 6 位入场口令";
      return false;
    }

    els.pinSubmitBtn.disabled = true;
    if (!silent) els.authError.textContent = "";

    try {
      const resp = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin: cleanPin })
      });

      if (resp.status === 429) {
        showAuthLock("尝试次数过多，请 1 分钟后再试");
        return false;
      }

      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        showAuthLock(errData.error || "口令错误，请重试");
        return false;
      }

      const data = await resp.json();
      state.userId = data.userId;
      if (data.maxUploadBytes) {
        state.maxUploadBytes = data.maxUploadBytes;
      }
      state.manualLogout = false;
      els.pinInput.value = "";
      els.authOverlay.classList.remove("open");
      return true;
    } catch (_) {
      if (!silent) showAuthLock("网络请求失败，请检查 Wi-Fi 连接");
      return false;
    } finally {
      els.pinSubmitBtn.disabled = false;
    }
  }

  function scheduleReconnect() {
    if (state.reconnectTimer || state.manualLogout || state.isConnecting) return;
    state.reconnectTimer = setTimeout(() => {
      state.reconnectTimer = null;
      connectSignalR();
    }, 3000);
  }

  async function checkAuthStillValid() {
    try {
      const resp = await fetch("/api/auth/status");
      if (!resp.ok) return false;
      const data = await resp.json();
      return Boolean(data.authenticated && data.userId);
    } catch (_) {
      return true;
    }
  }

  async function connectSignalR() {
    if (state.isConnecting || state.manualLogout) return;
    if (connection.state === signalR.HubConnectionState.Connected && state.self) return;

    state.isConnecting = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    setConnectionStatus("reconnecting", "连接中");

    try {
      if (connection.state !== signalR.HubConnectionState.Connected) {
        await connection.start();
      }
      setConnectionStatus("connected", "已连接");
      await registerSession(true);
    } catch (err) {
      console.error("初始连接失败:", err);
      if (connection.state === signalR.HubConnectionState.Connected) {
        try {
          await connection.stop();
        } catch (_) {}
      }
      const is401 = err?.statusCode === 401 || String(err?.message || "").includes("401");
      if (is401 || !(await checkAuthStillValid())) {
        setConnectionStatus("disconnected", "未验证");
        showAuthLock("会话已过期，请重新输入入场口令");
        return;
      }
      setConnectionStatus("disconnected", "重试中");
      scheduleReconnect();
    } finally {
      state.isConnecting = false;
    }
  }

  async function registerSession(forceScrollBottom = true) {
    const shouldStickBottom = forceScrollBottom || isNearBottom();
    const res = await connection.invoke("RegisterUser", state.nickname, state.deviceType);
    state.self = res.self;
    if (res.self?.userId) {
      state.userId = res.self.userId;
    }
    state.users = res.users || [];
    state.publicMessages = res.publicHistory || [];

    if (!state.nickname && res.self?.displayName) {
      state.nickname = res.self.displayName;
    }

    if (state.publicMessages.length > 0) {
      const last = state.publicMessages[state.publicMessages.length - 1];
      state.lastPreview.set(PUBLIC_ROOM, summarizeMessage(last));
    }

    renderSelfCard();
    renderRoomList();
    renderChatHeader();

    if (state.activeRoom !== PUBLIC_ROOM) {
      const history = await connection.invoke("GetPrivateHistory", state.activeRoom);
      state.privateMessages.set(state.activeRoom, history || []);
    }
    renderMessages(shouldStickBottom);
    updateScrollBottomButton();
  }

  function handleIncomingMessage(msg) {
    if (!msg) return;

    const isPublic = !msg.receiverId;
    let roomKey = PUBLIC_ROOM;

    if (isPublic) {
      if (!state.publicMessages.some((m) => m.id === msg.id)) {
        state.publicMessages.push(msg);
        if (state.publicMessages.length > 300) {
          state.publicMessages.splice(0, state.publicMessages.length - 300);
        }
      }
      state.lastPreview.set(PUBLIC_ROOM, summarizeMessage(msg));
    } else {
      roomKey = msg.senderId === state.userId ? msg.receiverId : msg.senderId;
      if (!state.privateMessages.has(roomKey)) {
        state.privateMessages.set(roomKey, []);
      }
      const list = state.privateMessages.get(roomKey);
      if (!list.some((m) => m.id === msg.id)) {
        list.push(msg);
        if (list.length > 300) {
          list.splice(0, list.length - 300);
        }
      }
      state.lastPreview.set(roomKey, summarizeMessage(msg));
    }

    if (roomKey === state.activeRoom) {
      const shouldStickBottom = msg.senderId === state.userId || isNearBottom();
      clearTimeout(state.typingTimer);
      els.typingBar.innerHTML = "";
      appendSingleMessageToDom(msg, shouldStickBottom);
      if (shouldStickBottom) {
        state.pendingBottomCount = 0;
        scrollToBottom();
      } else {
        state.pendingBottomCount += 1;
      }
      updateScrollBottomButton();
    } else if (msg.senderId !== state.userId && msg.type !== "system") {
      const prev = state.unreadCounts.get(roomKey) || 0;
      state.unreadCounts.set(roomKey, prev + 1);
    }

    renderRoomList();
  }

  async function switchRoom(roomKey) {
    state.activeRoom = roomKey;
    state.unreadCounts.set(roomKey, 0);
    state.pendingBottomCount = 0;
    clearTimeout(state.typingTimer);
    els.typingBar.innerHTML = "";
    closeMobileSidebar();

    renderRoomList();
    renderChatHeader();

    if (roomKey !== PUBLIC_ROOM && !state.privateMessages.has(roomKey)) {
      try {
        const history = await connection.invoke("GetPrivateHistory", roomKey);
        state.privateMessages.set(roomKey, history || []);
      } catch (e) {
        console.error("拉取私聊记录失败:", e);
      }
      if (state.activeRoom !== roomKey) return;
    }

    renderMessages(true);
    updateScrollBottomButton();
  }

  // 渲染本机信息
  function renderSelfCard() {
    if (!state.self) return;
    els.selfAvatar.textContent = getAvatarChar(state.self.displayName);
    els.selfName.textContent = state.self.displayName;
    const isMobile = state.self.deviceType === "Mobile";
    const devIcon = isMobile ? ICONS.phone("icon icon-sm") : ICONS.laptop("icon icon-sm");
    const devLabel = isMobile ? "手机" : "电脑";
    els.selfMeta.innerHTML = `${devIcon} <span>${devLabel} · ${escapeHtml(state.self.ipAddress)}</span>`;
  }

  // 渲染左侧群聊与设备列表
  function renderRoomList() {
    const others = state.users.filter((u) => u.userId !== state.userId);
    const onlineTotal = state.users.filter((u) => u.isOnline).length;
    els.onlineCountLabel.textContent = `${onlineTotal} 台在线`;

    let totalUnread = 0;
    for (const [, count] of state.unreadCounts) {
      totalUnread += count;
    }
    els.mobileTotalDot.style.display = totalUnread > 0 ? "block" : "none";

    const fragment = document.createDocumentFragment();

    // 1. 公共大厅
    const pubItem = document.createElement("div");
    pubItem.className = `room-item ${state.activeRoom === PUBLIC_ROOM ? "active" : ""}`;
    const pubUnread = state.unreadCounts.get(PUBLIC_ROOM) || 0;
    const pubPreview = state.lastPreview.get(PUBLIC_ROOM) || "全员可见 · 支持文本与文件传输";

    pubItem.innerHTML = `
      <div class="avatar">${ICONS.globe("icon")}</div>
      <div class="room-body">
        <div class="room-top">
          <span class="room-name">公共群聊大厅</span>
          <span class="device-tag">全员</span>
        </div>
        <div class="room-sub">${escapeHtml(pubPreview)}</div>
      </div>
      ${pubUnread > 0 ? `<span class="unread-badge">${pubUnread > 99 ? "99+" : pubUnread}</span>` : ""}
    `;
    pubItem.addEventListener("click", () => switchRoom(PUBLIC_ROOM));
    fragment.appendChild(pubItem);

    // 2. 其他设备私聊列表
    if (others.length === 0) {
      const tip = document.createElement("div");
      tip.style.cssText = "padding:20px 12px; font-size:12px; color:#71717a; text-align:center; line-height:1.65;";
      tip.innerHTML = "暂无其他设备连接<br/>点击下方「手机扫码加入聊天」即可互联";
      fragment.appendChild(tip);
    } else {
      for (const u of others) {
        const item = document.createElement("div");
        item.className = `room-item ${state.activeRoom === u.userId ? "active" : ""}`;
        const unread = state.unreadCounts.get(u.userId) || 0;
        const isMobile = u.deviceType === "Mobile";
        const devIcon = isMobile ? ICONS.phone("icon icon-sm") : ICONS.laptop("icon icon-sm");
        const devText = isMobile ? "手机" : "电脑";
        const preview = state.lastPreview.get(u.userId) || `${u.isOnline ? "在线" : "离线"} · ${u.ipAddress}`;

        item.innerHTML = `
          <div class="avatar">
            ${escapeHtml(getAvatarChar(u.displayName))}
            <span class="status-dot ${u.isOnline ? "" : "offline"}"></span>
          </div>
          <div class="room-body">
            <div class="room-top">
              <span class="room-name">${escapeHtml(u.displayName)}</span>
              <span class="device-tag">${devIcon}<span>${devText}</span></span>
            </div>
            <div class="room-sub">${escapeHtml(preview)}</div>
          </div>
          ${unread > 0 ? `<span class="unread-badge">${unread > 99 ? "99+" : unread}</span>` : ""}
        `;
        item.addEventListener("click", () => switchRoom(u.userId));
        fragment.appendChild(item);
      }
    }

    els.roomList.innerHTML = "";
    els.roomList.appendChild(fragment);
  }

  function renderChatHeader() {
    if (state.activeRoom === PUBLIC_ROOM) {
      const onlineCount = state.users.filter((u) => u.isOnline).length;
      els.chatTitle.innerHTML = `${ICONS.globe("icon")} <span>公共群聊大厅</span>`;
      els.chatSubtitle.textContent = `同一 Wi-Fi 实时互通 · 当前 ${onlineCount} 台设备在线`;
    } else {
      const target = state.users.find((u) => u.userId === state.activeRoom);
      if (target) {
        const isMobile = target.deviceType === "Mobile";
        const devLabel = isMobile ? "手机" : "电脑";
        const statusLabel = target.isOnline ? "在线" : "离线";
        els.chatTitle.innerHTML = `${ICONS.lock("icon")} <span>与 ${escapeHtml(target.displayName)} 私聊</span>`;
        els.chatSubtitle.textContent = `${statusLabel} · ${devLabel} (${target.ipAddress})`;
      } else {
        els.chatTitle.innerHTML = `${ICONS.lock("icon")} <span>私聊会话</span>`;
        els.chatSubtitle.textContent = "局域网点对点直传";
      }
    }
  }

  function renderMessages(forceBottom) {
    const list = state.activeRoom === PUBLIC_ROOM
      ? state.publicMessages
      : (state.privateMessages.get(state.activeRoom) || []);

    els.messageList.innerHTML = "";

    if (list.length === 0) {
      els.messageList.innerHTML = `
        <div class="empty-hint">
          <div class="empty-hint-icon">${ICONS.chat("icon icon-lg")}</div>
          <div style="font-weight:600; color:#09090b; margin-bottom:6px; font-size:14px;">会话已就绪</div>
          <div style="font-size:13px; line-height:1.6;">
            发送文字、粘贴截图，或点击左下角附件按钮传输大文件，局域网内满速直达。
          </div>
        </div>
      `;
      return;
    }

    for (const msg of list) {
      appendSingleMessageToDom(msg, forceBottom);
    }

    if (forceBottom) {
      scrollToBottom();
    }
  }

  function appendSingleMessageToDom(msg, stickBottomOnMedia = false) {
    const emptyHint = els.messageList.querySelector(".empty-hint");
    if (emptyHint) emptyHint.remove();

    if (msg.type === "system") {
      const sysEl = document.createElement("div");
      sysEl.className = "sys-msg";
      sysEl.textContent = `${formatTime(msg.timestamp)} · ${msg.content}`;
      els.messageList.appendChild(sysEl);
      return;
    }

    const isSelf = msg.senderId === state.userId;
    const isMobile = msg.senderDevice === "Mobile";
    const devSvg = isMobile ? ICONS.phone("icon icon-sm") : ICONS.laptop("icon icon-sm");

    const row = document.createElement("div");
    row.className = `msg-row ${isSelf ? "self" : ""}`;

    let bubbleHtml = "";
    if (msg.type === "image") {
      const imgSrc = escapeHtml(msg.fileUrl || "");
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "");
      const imgName = escapeHtml(msg.fileName || "图片");
      const imgSize = escapeHtml(formatFileSize(msg.fileSize || 0));
      bubbleHtml = `
        <div class="msg-bubble media-bubble">
          <img src="${imgSrc}" class="chat-image" alt="${imgName}" data-preview="${imgSrc}" data-download="${dlHref}" data-caption="${imgName} (${imgSize})" />
          <div class="image-actions">
            <span>${imgSize}</span>
            <a href="${dlHref}" download>下载原图</a>
          </div>
        </div>
      `;
    } else if (msg.type === "file") {
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "#");
      bubbleHtml = `
        <div class="msg-bubble">
          <a class="file-card" href="${dlHref}" download>
            <div class="file-icon">${ICONS.file("icon icon-lg")}</div>
            <div class="file-info">
              <div class="file-name" title="${escapeHtml(msg.fileName || msg.content)}">${escapeHtml(msg.fileName || msg.content)}</div>
              <div class="file-size">${escapeHtml(formatFileSize(msg.fileSize || 0))} · 点击下载</div>
            </div>
          </a>
        </div>
      `;
    } else {
      bubbleHtml = `
        <div class="msg-bubble-row">
          <div class="msg-bubble">${linkifyText(msg.content)}</div>
          <button class="msg-copy-btn" type="button" title="复制文本" aria-label="复制文本">${ICONS.copy("icon icon-sm")}</button>
        </div>
      `;
    }

    row.innerHTML = `
      <div class="msg-avatar">
        ${escapeHtml(getAvatarChar(msg.senderName))}
      </div>
      <div class="msg-content-wrap">
        <div class="msg-meta">
          <span class="msg-sender-tag">${devSvg}<span>${escapeHtml(msg.senderName)}</span></span>
          <span>${formatTime(msg.timestamp)}</span>
        </div>
        ${bubbleHtml}
      </div>
    `;

    const previewImg = row.querySelector("[data-preview]");
    if (previewImg) {
      previewImg.addEventListener("load", () => {
        if (stickBottomOnMedia || isNearBottom()) {
          scrollToBottom();
        }
        updateScrollBottomButton();
      });
      previewImg.addEventListener("click", () => {
        els.lightboxImg.src = previewImg.getAttribute("data-preview");
        els.lightboxCaption.textContent = previewImg.getAttribute("data-caption") || "";
        els.lightboxDownload.href = previewImg.getAttribute("data-download") || previewImg.getAttribute("data-preview");
        els.lightboxModal.classList.add("open");
      });
    }

    const copyBtn = row.querySelector(".msg-copy-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const ok = await copyTextSafe(msg.content || "");
        showToast(ok ? "已复制文本到剪贴板" : "复制失败，请手动选中复制", ok ? "info" : "error");
      });
    }

    els.messageList.appendChild(row);
  }

  // 发送文本消息
  async function sendCurrentText() {
    const text = els.msgInput.value.trim();
    if (!text) return;

    if (connection.state !== signalR.HubConnectionState.Connected) {
      showToast("当前未连接服务端，正在尝试重连", "error");
      scheduleReconnect();
      return;
    }

    els.sendBtn.disabled = true;
    try {
      if (state.activeRoom === PUBLIC_ROOM) {
        await connection.invoke("SendPublicMessage", text);
      } else {
        await connection.invoke("SendPrivateMessage", state.activeRoom, text);
      }
      els.msgInput.value = "";
      autoResizeInput();
      els.msgInput.focus();
    } catch (err) {
      showToast("发送失败：" + extractHubError(err), "error");
    } finally {
      els.sendBtn.disabled = false;
    }
  }

  // 上传文件或图片（支持排队顺序上传，避免并发覆盖进度条）
  async function uploadFiles(fileList) {
    if (!fileList || fileList.length === 0) return;

    const targetRoom = state.activeRoom;
    const validFiles = [];
    for (const file of Array.from(fileList)) {
      if (file.size === 0) {
        showToast(`文件「${file.name}」为空，已跳过`, "error");
        continue;
      }
      if (file.size > state.maxUploadBytes) {
        showToast(`文件「${file.name}」超过 ${formatFileSize(state.maxUploadBytes)} 上限`, "error");
        continue;
      }
      validFiles.push({ file, targetRoom });
    }

    if (validFiles.length === 0) return;

    state.uploadCancelled = false;
    state.uploadQueue.push(...validFiles);
    state.uploadTotalCount += validFiles.length;

    if (state.isUploading) {
      return;
    }

    state.isUploading = true;
    try {
      while (state.uploadQueue.length > 0 && !state.uploadCancelled) {
        const nextItem = state.uploadQueue.shift();
        state.uploadDoneCount += 1;
        const prefix = state.uploadTotalCount > 1
          ? `(${state.uploadDoneCount}/${state.uploadTotalCount}) `
          : "";
        await uploadSingleFile(nextItem.file, nextItem.targetRoom, prefix);
      }
    } finally {
      state.isUploading = false;
      state.uploadQueue.length = 0;
      state.uploadTotalCount = 0;
      state.uploadDoneCount = 0;
      els.uploadProgressWrap.style.display = "none";
    }
  }

  function uploadSingleFile(file, targetRoom, prefix = "") {
    return new Promise((resolve) => {
      const formData = new FormData();
      formData.append("file", file);
      if (targetRoom !== PUBLIC_ROOM) {
        formData.append("receiverId", targetRoom);
      }

      const xhr = new XMLHttpRequest();
      state.currentUploadXhr = xhr;
      xhr.open("POST", "/api/upload", true);

      els.uploadProgressWrap.style.display = "flex";
      els.uploadLabel.textContent = `正在发送 ${prefix}${file.name}`;
      els.uploadProgressFill.style.width = "0%";
      els.uploadPercent.textContent = "0%";

      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable) {
          const pct = Math.round((ev.loaded / ev.total) * 100);
          els.uploadProgressFill.style.width = `${pct}%`;
          els.uploadPercent.textContent = `${pct}%`;
        }
      };

      const finish = () => {
        if (state.currentUploadXhr === xhr) {
          state.currentUploadXhr = null;
        }
        resolve();
      };

      xhr.onload = () => {
        let errMessage = "";
        if (xhr.status < 200 || xhr.status >= 300) {
          try {
            const parsed = JSON.parse(xhr.responseText);
            errMessage = parsed?.error || "";
          } catch (_) {}
        }

        finish();

        if (xhr.status === 401) {
          state.uploadCancelled = true;
          state.uploadQueue.length = 0;
          showAuthLock("会话已过期，请重新输入入场口令");
        } else if (xhr.status < 200 || xhr.status >= 300) {
          showToast(errMessage || `文件「${file.name}」发送失败 (${xhr.status})`, "error");
        }
      };

      xhr.onabort = () => {
        finish();
        if (!state.manualLogout) {
          showToast(`已取消发送「${file.name}」`, "info");
        }
      };

      xhr.onerror = () => {
        finish();
        showToast(`文件「${file.name}」网络上传中断`, "error");
      };

      xhr.send(formData);
    });
  }

  // 打开手机扫码弹窗
  async function openQrModal(selectedIp) {
    els.qrModal.classList.add("open");
    els.qrBox.innerHTML = "正在生成二维码...";

    try {
      const query = selectedIp ? `?ip=${encodeURIComponent(selectedIp)}` : "";
      const resp = await fetch(`/api/server-info${query}`);
      if (!resp.ok) {
        els.qrBox.textContent = "请先完成安全验证";
        return;
      }
      const data = await resp.json();

      els.qrBox.innerHTML = data.qrSvg;
      els.lanUrlInput.value = data.url;
      if (data.pin) {
        els.qrPinRow.style.display = "flex";
        els.qrPinText.textContent = data.pin;
      }

      const endpoints = data.endpoints || [];
      if (endpoints.length > 1) {
        els.adapterSelectWrap.style.display = "block";
        els.adapterSelect.innerHTML = endpoints
          .map((ep) => {
            const sel = ep.ip === data.selectedIp ? "selected" : "";
            const tag = ep.isWireless ? "Wi-Fi 推荐" : ep.adapterType;
            return `<option value="${escapeHtml(ep.ip)}" ${sel}>[${escapeHtml(tag)}] ${escapeHtml(ep.adapterName)} - ${escapeHtml(ep.ip)}</option>`;
          })
          .join("");
      } else {
        els.adapterSelectWrap.style.display = "none";
      }
    } catch (e) {
      els.qrBox.textContent = "二维码获取失败";
    }
  }

  // 事件绑定
  function bindEvents() {
    els.sendBtn.addEventListener("click", sendCurrentText);

    els.msgInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !isMobileScreen()) {
        e.preventDefault();
        sendCurrentText();
      }
    });

    els.msgInput.addEventListener("input", () => {
      autoResizeInput();
      const now = Date.now();
      if (now - state.lastTypingSentAt > 1200 && connection.state === signalR.HubConnectionState.Connected) {
        state.lastTypingSentAt = now;
        const target = state.activeRoom === PUBLIC_ROOM ? null : state.activeRoom;
        connection.send("SendTyping", target).catch(() => {});
      }
    });

    // 支持直接 Ctrl+V 粘贴截图发送
    els.msgInput.addEventListener("paste", (e) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const item of items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        uploadFiles(files);
      }
    });

    // 附件选择上传
    els.attachBtn.addEventListener("click", () => els.fileInput.click());
    els.fileInput.addEventListener("change", () => {
      if (els.fileInput.files.length > 0) {
        uploadFiles(els.fileInput.files);
        els.fileInput.value = "";
      }
    });

    // 拖拽文件上传（仅响应文件拖拽，避免选中文本误触发遮罩）
    let dragCounter = 0;
    const hasDraggedFiles = (e) => {
      const types = e.dataTransfer?.types;
      return types ? Array.from(types).includes("Files") : false;
    };
    const resetDragOverlay = () => {
      dragCounter = 0;
      els.chatMain.classList.remove("dragging");
    };

    els.chatMain.addEventListener("dragenter", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      dragCounter++;
      els.chatMain.classList.add("dragging");
    });
    els.chatMain.addEventListener("dragover", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
    });
    els.chatMain.addEventListener("dragleave", (e) => {
      if (!hasDraggedFiles(e)) return;
      dragCounter--;
      if (dragCounter <= 0) {
        resetDragOverlay();
      }
    });
    els.chatMain.addEventListener("drop", (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      resetDragOverlay();
      if (e.dataTransfer?.files?.length) {
        uploadFiles(e.dataTransfer.files);
      }
    });
    window.addEventListener("dragend", resetDragOverlay);
    window.addEventListener("blur", resetDragOverlay);

    // 移动端抽屉开关
    els.mobileMenuBtn.addEventListener("click", () => {
      els.sidebar.classList.add("open");
      els.sidebarBackdrop.classList.add("open");
    });
    els.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

    // 扫码弹窗
    els.topQrBtn.addEventListener("click", () => openQrModal());
    els.bottomQrBtn.addEventListener("click", () => openQrModal());
    els.logoutBtn.addEventListener("click", handleLogout);
    els.closeQrBtn.addEventListener("click", () => els.qrModal.classList.remove("open"));
    els.qrModal.addEventListener("click", (e) => {
      if (e.target === els.qrModal) els.qrModal.classList.remove("open");
    });
    els.adapterSelect.addEventListener("change", () => {
      openQrModal(els.adapterSelect.value);
    });

    // 取消上传 & 滚动回底部
    els.cancelUploadBtn.addEventListener("click", () => {
      state.uploadCancelled = true;
      state.uploadQueue.length = 0;
      if (state.currentUploadXhr) {
        state.currentUploadXhr.abort();
      }
    });

    els.messageList.addEventListener("scroll", () => {
      if (isNearBottom()) {
        state.pendingBottomCount = 0;
      }
      updateScrollBottomButton();
    });

    els.scrollBottomBtn.addEventListener("click", () => {
      state.pendingBottomCount = 0;
      scrollToBottom();
      updateScrollBottomButton();
    });

    // 兼容局域网 HTTP 环境的一键复制
    els.copyUrlBtn.addEventListener("click", async () => {
      const text = els.lanUrlInput.value;
      const ok = await copyTextSafe(text);
      els.copyUrlBtn.textContent = ok ? "已复制" : "请手动复制";
      setTimeout(() => (els.copyUrlBtn.textContent = "复制"), 1800);
    });

    // 修改昵称弹窗
    els.editNameBtn.addEventListener("click", () => {
      els.nameInput.value = state.self?.displayName || state.nickname;
      els.nameModal.classList.add("open");
      setTimeout(() => els.nameInput.focus(), 50);
    });
    const closeNameModal = () => els.nameModal.classList.remove("open");
    els.closeNameBtn.addEventListener("click", closeNameModal);
    els.cancelNameBtn.addEventListener("click", closeNameModal);
    els.saveNameBtn.addEventListener("click", saveNewNickname);
    els.nameInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") saveNewNickname();
    });

    // 关闭图片预览
    const closeLightbox = () => {
      els.lightboxModal.classList.remove("open");
      els.lightboxImg.src = "";
      els.lightboxCaption.textContent = "";
    };
    els.closeLightboxBtn.addEventListener("click", closeLightbox);
    els.lightboxModal.addEventListener("click", (e) => {
      if (e.target === els.lightboxModal) closeLightbox();
    });

    // ESC 快捷键关闭弹窗
    document.addEventListener("keydown", (e) => {
      if (e.key !== "Escape") return;
      if (els.lightboxModal.classList.contains("open")) closeLightbox();
      else if (els.nameModal.classList.contains("open")) closeNameModal();
      else if (els.qrModal.classList.contains("open")) els.qrModal.classList.remove("open");
    });

    // PIN 口令登录事件
    const handlePinLogin = async () => {
      const ok = await submitPinLogin(els.pinInput.value, false);
      if (ok) {
        await connectSignalR();
      }
    };
    els.pinSubmitBtn.addEventListener("click", handlePinLogin);
    els.pinInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") handlePinLogin();
    });

    // 手机锁屏唤醒后自动检测重连
    document.addEventListener("visibilitychange", async () => {
      if (document.visibilityState === "visible" &&
          !state.manualLogout &&
          !els.authOverlay.classList.contains("open") &&
          connection.state === signalR.HubConnectionState.Disconnected) {
        await connectSignalR();
      }
    });
  }

  async function handleLogout() {
    state.manualLogout = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    clearTimeout(state.typingTimer);
    state.typingTimer = null;

    state.uploadCancelled = true;
    state.uploadQueue.length = 0;
    if (state.currentUploadXhr) {
      state.currentUploadXhr.abort();
    }

    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (_) {}

    try {
      await connection.stop();
    } catch (_) {}

    state.userId = "";
    state.self = null;
    state.users = [];
    state.publicMessages = [];
    state.privateMessages.clear();
    state.unreadCounts.clear();
    state.lastPreview.clear();
    state.activeRoom = PUBLIC_ROOM;
    state.pendingBottomCount = 0;

    els.typingBar.innerHTML = "";
    els.selfAvatar.textContent = "我";
    els.selfName.textContent = "未登录";
    els.selfMeta.textContent = "等待验证";
    els.qrModal.classList.remove("open");
    els.nameModal.classList.remove("open");
    els.lightboxModal.classList.remove("open");
    els.lightboxImg.src = "";
    closeMobileSidebar();

    renderRoomList();
    renderChatHeader();
    renderMessages(false);
    updateScrollBottomButton();
    showAuthLock("已安全退出当前会话，请输入 PIN 重新进入");
  }

  async function saveNewNickname() {
    const val = els.nameInput.value.trim();
    if (!val) return;
    try {
      const updated = await connection.invoke("UpdateNickname", val);
      if (updated) {
        state.nickname = updated.displayName;
        localStorage.setItem(STORAGE_NICKNAME, state.nickname);
        state.self = updated;
        renderSelfCard();
        showToast(`昵称已更新为「${updated.displayName}」`, "info");
      }
      els.nameModal.classList.remove("open");
    } catch (e) {
      showToast("修改昵称失败：" + (e?.message || "未知错误"), "error");
    }
  }

  function closeMobileSidebar() {
    els.sidebar.classList.remove("open");
    els.sidebarBackdrop.classList.remove("open");
  }

  function setConnectionStatus(mode, text) {
    els.connPill.className = "conn-pill";
    if (mode === "reconnecting") els.connPill.classList.add("reconnecting");
    else if (mode === "disconnected") els.connPill.classList.add("disconnected");
    els.connText.textContent = text;
  }

  function autoResizeInput() {
    els.msgInput.style.height = "auto";
    const maxH = 128;
    const nextH = Math.min(els.msgInput.scrollHeight, maxH);
    els.msgInput.style.height = nextH + "px";
    els.msgInput.style.overflowY = els.msgInput.scrollHeight > maxH ? "auto" : "hidden";
  }

  function scrollToBottom() {
    requestAnimationFrame(() => {
      els.messageList.scrollTop = els.messageList.scrollHeight;
    });
  }

  function isNearBottom() {
    const el = els.messageList;
    return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
  }

  function updateScrollBottomButton() {
    const show = !isNearBottom() && els.messageList.scrollHeight > els.messageList.clientHeight + 80;
    els.scrollBottomBtn.classList.toggle("visible", show);
    if (state.pendingBottomCount > 0) {
      els.scrollBottomText.textContent = `${state.pendingBottomCount} 条新消息`;
    } else {
      els.scrollBottomText.textContent = "回到底部";
    }
  }

  function showToast(message, type = "info") {
    if (!els.toastContainer || !message) return;
    const item = document.createElement("div");
    item.className = `toast-item ${type === "error" ? "error" : ""}`;
    item.textContent = message;
    els.toastContainer.appendChild(item);

    setTimeout(() => {
      item.classList.add("leaving");
      setTimeout(() => item.remove(), 220);
    }, 2600);
  }

  function detectDeviceType() {
    return /Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i.test(navigator.userAgent) ? "Mobile" : "PC";
  }

  function isMobileScreen() {
    return window.matchMedia("(max-width: 768px)").matches;
  }

  function getAvatarChar(name) {
    if (!name) return "友";
    const clean = name.replace(/^(手机|电脑)-/, "").trim();
    return Array.from(clean || name)[0].toUpperCase();
  }

  function summarizeMessage(msg) {
    if (!msg) return "";
    if (msg.type === "system") return msg.content;
    const prefix = msg.senderId === state.userId ? "我: " : `${msg.senderName}: `;
    if (msg.type === "image") return `${prefix}[图片] ${msg.fileName || ""}`;
    if (msg.type === "file") return `${prefix}[文件] ${msg.fileName || ""}`;
    return `${prefix}${msg.content}`;
  }

  function formatTime(isoStr) {
    if (!isoStr) return "";
    const d = new Date(isoStr);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatFileSize(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }

  function extractHubError(err) {
    const raw = String(err?.message || "未知错误");
    const marker = "HubException:";
    const idx = raw.indexOf(marker);
    if (idx !== -1) {
      return raw.slice(idx + marker.length).trim() || "请求被拒绝";
    }
    return raw;
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function linkifyText(text) {
    const raw = String(text ?? "");
    const urlRegex = /(https?:\/\/[^\s<>"']+)/g;
    let lastIndex = 0;
    let result = "";
    let match;

    while ((match = urlRegex.exec(raw)) !== null) {
      result += escapeHtml(raw.slice(lastIndex, match.index));
      const cleanUrl = escapeHtml(match[0]);
      result += `<a href="${cleanUrl}" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline;">${cleanUrl}</a>`;
      lastIndex = urlRegex.lastIndex;
    }

    result += escapeHtml(raw.slice(lastIndex));
    return result;
  }

  async function copyTextSafe(text) {
    if (navigator.clipboard && window.isSecureContext) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch (_) {}
    }
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand("copy");
      document.body.removeChild(ta);
      return ok;
    } catch (_) {
      return false;
    }
  }

  bootstrap();
})();
