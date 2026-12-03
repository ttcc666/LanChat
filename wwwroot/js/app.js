(() => {
  "use strict";

  const PUBLIC_ROOM = "__public__";
  const STORAGE_NICKNAME = "lanchat_nickname";
  const STORAGE_SOUND = "lanchat_sound";
  const DEFAULT_MAX_UPLOAD_BYTES = 500 * 1024 * 1024;
  const DEFAULT_MAX_CHUNKED_BYTES = 4 * 1024 * 1024 * 1024;
  const CHUNK_THRESHOLD_BYTES = 8 * 1024 * 1024; // 大于 8 MB 自动走分片断点续传
  const CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 每片 5 MB
  const STORAGE_CHUNK_MAP = "lanchat_chunk_tasks";

  // 统一线性黑白 SVG 图标库（零 Emoji）
  const ICONS = {
    globe: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>`,
    phone: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="2" width="14" height="20" rx="2" ry="2"/><line x1="12" y1="18" x2="12.01" y2="18"/></svg>`,
    laptop: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="12" rx="2"/><line x1="2" y1="20" x2="22" y2="20"/></svg>`,
    lock: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`,
    file: (cls = "icon icon-lg") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
    chat: (cls = "icon icon-lg") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>`,
    typing: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>`,
    copy: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
    reply: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/></svg>`,
    undo: (cls = "icon icon-sm") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`,
    soundOn: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
    soundOff: (cls = "icon") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`
  };

  // 状态管理（userId 由服务端鉴权 Cookie 统一签发，防止前端伪造）
  const state = {
    userId: "",
    nickname: localStorage.getItem(STORAGE_NICKNAME) || "",
    deviceType: detectDeviceType(),
    isHost: false,
    httpsPort: null,
    qrUseHttps: false,
    maxUploadBytes: DEFAULT_MAX_UPLOAD_BYTES,
    maxChunkedBytes: DEFAULT_MAX_CHUNKED_BYTES,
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
    currentUploadAbortCtrl: null,
    uploadCancelled: false,
    uploadQueue: [],
    isUploading: false,
    uploadTotalCount: 0,
    uploadDoneCount: 0,
    pendingBottomCount: 0,
    soundEnabled: localStorage.getItem(STORAGE_SOUND) !== "false",
    audioCtx: null,
    replyTarget: null,
    searchQuery: "",
    filterType: "all",
    galleryImages: [],
    galleryIndex: -1,
    batchMode: false,
    selectedFiles: new Set(),
    mediaRecorder: null,
    voiceStream: null,
    voiceChunks: [],
    voiceTimerInterval: null,
    voiceSeconds: 0,
    voiceSending: false,
    rtc: {
      pc: null,
      callId: null,
      peerId: null,
      peerName: "",
      mode: "audio",
      isCaller: false,
      localStream: null,
      remoteStream: null,
      screenStream: null,
      micEnabled: true,
      camEnabled: false,
      screenSharing: false,
      pendingInvite: null,
      pendingIce: [],
      timerInterval: null,
      seconds: 0
    }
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
    replyBar: document.getElementById("replyBar"),
    replyBarAuthor: document.getElementById("replyBarAuthor"),
    replyBarText: document.getElementById("replyBarText"),
    cancelReplyBtn: document.getElementById("cancelReplyBtn"),
    uploadProgressWrap: document.getElementById("uploadProgressWrap"),
    uploadLabel: document.getElementById("uploadLabel"),
    uploadProgressFill: document.getElementById("uploadProgressFill"),
    uploadMeta: document.getElementById("uploadMeta"),
    uploadPercent: document.getElementById("uploadPercent"),
    cancelUploadBtn: document.getElementById("cancelUploadBtn"),
    searchToggleBtn: document.getElementById("searchToggleBtn"),
    soundToggleBtn: document.getElementById("soundToggleBtn"),
    searchBar: document.getElementById("searchBar"),
    searchInput: document.getElementById("searchInput"),
    filterChips: document.getElementById("filterChips"),
    searchCount: document.getElementById("searchCount"),
    closeSearchBtn: document.getElementById("closeSearchBtn"),
    scrollBottomBtn: document.getElementById("scrollBottomBtn"),
    scrollBottomText: document.getElementById("scrollBottomText"),
    fileInput: document.getElementById("fileInput"),
    cameraInput: document.getElementById("cameraInput"),
    attachBtn: document.getElementById("attachBtn"),
    cameraBtn: document.getElementById("cameraBtn"),
    voiceBtn: document.getElementById("voiceBtn"),
    voiceRecordBar: document.getElementById("voiceRecordBar"),
    voiceRecordTimer: document.getElementById("voiceRecordTimer"),
    cancelVoiceBtn: document.getElementById("cancelVoiceBtn"),
    sendVoiceBtn: document.getElementById("sendVoiceBtn"),
    msgInput: document.getElementById("msgInput"),
    sendBtn: document.getElementById("sendBtn"),
    adminBtn: document.getElementById("adminBtn"),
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
    qrHttpsRow: document.getElementById("qrHttpsRow"),
    qrCertBox: document.getElementById("qrCertBox"),
    qrProtoHttpBtn: document.getElementById("qrProtoHttpBtn"),
    qrProtoHttpsBtn: document.getElementById("qrProtoHttpsBtn"),
    p2pFileBtn: document.getElementById("p2pFileBtn"),
    p2pFileInput: document.getElementById("p2pFileInput"),
    batchSelectBtn: document.getElementById("batchSelectBtn"),
    batchBar: document.getElementById("batchBar"),
    batchCountText: document.getElementById("batchCountText"),
    batchDownloadBtn: document.getElementById("batchDownloadBtn"),
    batchCancelBtn: document.getElementById("batchCancelBtn"),
    adminModal: document.getElementById("adminModal"),
    closeAdminBtn: document.getElementById("closeAdminBtn"),
    adminPinText: document.getElementById("adminPinText"),
    adminRotatePinBtn: document.getElementById("adminRotatePinBtn"),
    adminStatsText: document.getElementById("adminStatsText"),
    adminClearUploadsBtn: document.getElementById("adminClearUploadsBtn"),
    adminUsersList: document.getElementById("adminUsersList"),
    adminBlockedSection: document.getElementById("adminBlockedSection"),
    adminBlockedList: document.getElementById("adminBlockedList"),
    rtcControls: document.getElementById("rtcControls"),
    callAudioBtn: document.getElementById("callAudioBtn"),
    callVideoBtn: document.getElementById("callVideoBtn"),
    callScreenBtn: document.getElementById("callScreenBtn"),
    incomingCallModal: document.getElementById("incomingCallModal"),
    incomingCallTitle: document.getElementById("incomingCallTitle"),
    incomingCallDesc: document.getElementById("incomingCallDesc"),
    rejectCallBtn: document.getElementById("rejectCallBtn"),
    acceptCallBtn: document.getElementById("acceptCallBtn"),
    callStageModal: document.getElementById("callStageModal"),
    callStageTitle: document.getElementById("callStageTitle"),
    callStageStatus: document.getElementById("callStageStatus"),
    callTimer: document.getElementById("callTimer"),
    remoteVideo: document.getElementById("remoteVideo"),
    localVideo: document.getElementById("localVideo"),
    audioCallPlaceholder: document.getElementById("audioCallPlaceholder"),
    callPeerAvatar: document.getElementById("callPeerAvatar"),
    callPeerHint: document.getElementById("callPeerHint"),
    toggleMicBtn: document.getElementById("toggleMicBtn"),
    toggleCamBtn: document.getElementById("toggleCamBtn"),
    toggleScreenBtn: document.getElementById("toggleScreenBtn"),
    hangupCallBtn: document.getElementById("hangupCallBtn"),
    nameModal: document.getElementById("nameModal"),
    closeNameBtn: document.getElementById("closeNameBtn"),
    cancelNameBtn: document.getElementById("cancelNameBtn"),
    saveNameBtn: document.getElementById("saveNameBtn"),
    nameInput: document.getElementById("nameInput"),
    lightboxModal: document.getElementById("lightboxModal"),
    lightboxImg: document.getElementById("lightboxImg"),
    lightboxPrevBtn: document.getElementById("lightboxPrevBtn"),
    lightboxNextBtn: document.getElementById("lightboxNextBtn"),
    lightboxIndex: document.getElementById("lightboxIndex"),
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

  connection.on("MessageRecalled", (notice) => {
    handleMessageRecalled(notice);
  });

  connection.on("ForceDisconnected", async (info) => {
    await handleForceDisconnected(info?.reason || "您已被主机管理员移出当前会话");
  });

  connection.on("RtcCallInvite", (invite) => {
    handleIncomingCallInvite(invite);
  });

  connection.on("RtcCallResponse", (resp) => {
    handleRtcCallResponse(resp);
  });

  connection.on("RtcSignal", (packet) => {
    if (packet?.callId?.startsWith("p2p_")) {
      handleP2pFileSignal(packet);
    } else {
      handleRtcSignal(packet);
    }
  });

  connection.on("RtcCallEnded", (ended) => {
    handleRemoteCallEnded(ended);
  });

  connection.on("P2pFileInvite", (invite) => {
    handleP2pFileInvite(invite);
  });

  connection.on("P2pFileResponse", (resp) => {
    handleP2pFileResponse(resp);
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
    updateSoundToggleUi();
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
        if (data.maxChunkedBytes) {
          state.maxChunkedBytes = data.maxChunkedBytes;
        }
        state.isHost = Boolean(data.isHost);
        state.httpsPort = data.httpsPort || null;
        updateHostUi();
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
      if (data.maxChunkedBytes) {
        state.maxChunkedBytes = data.maxChunkedBytes;
      }
      state.isHost = Boolean(data.isHost);
      state.httpsPort = data.httpsPort || null;
      updateHostUi();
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
    if (typeof res.isHost === "boolean") {
      state.isHost = res.isHost;
      updateHostUi();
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
      if (msgMatchesFilter(msg)) {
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
      }
      updateSearchCount();
    } else if (msg.senderId !== state.userId && msg.type !== "system") {
      const prev = state.unreadCounts.get(roomKey) || 0;
      state.unreadCounts.set(roomKey, prev + 1);
    }

    if (msg.senderId !== state.userId && msg.type !== "system" && !msg.isRecalled) {
      playNotificationSound();
    }

    renderRoomList();
  }

  function handleMessageRecalled(notice) {
    if (!notice || !notice.messageId) return;

    const isPublic = !notice.receiverId;
    const roomKey = isPublic
      ? PUBLIC_ROOM
      : (notice.senderId === state.userId ? notice.receiverId : notice.senderId);

    const list = isPublic
      ? state.publicMessages
      : (state.privateMessages.get(roomKey) || []);

    const idx = list.findIndex((m) => m.id === notice.messageId);
    if (idx !== -1) {
      const target = list[idx];
      target.isRecalled = true;
      target.content = `「${notice.senderName || target.senderName}」撤回了一条消息`;
      target.fileName = null;
      target.fileSize = null;
      target.fileUrl = null;
      target.downloadUrl = null;
      if (idx === list.length - 1) {
        state.lastPreview.set(roomKey, target.content);
      }
    }

    if (state.replyTarget?.id === notice.messageId) {
      clearReplyTarget();
    }

    if (roomKey === state.activeRoom) {
      renderMessages(isNearBottom());
    }
    renderRoomList();
  }

  async function switchRoom(roomKey) {
    state.activeRoom = roomKey;
    state.unreadCounts.set(roomKey, 0);
    state.pendingBottomCount = 0;
    clearTimeout(state.typingTimer);
    els.typingBar.innerHTML = "";
    clearReplyTarget();
    if (state.batchMode) {
      toggleBatchMode(false);
    }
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
      els.rtcControls.style.display = "none";
    } else {
      const target = state.users.find((u) => u.userId === state.activeRoom);
      if (target) {
        const isMobile = target.deviceType === "Mobile";
        const devLabel = isMobile ? "手机" : "电脑";
        const statusLabel = target.isOnline ? "在线" : "离线";
        els.chatTitle.innerHTML = `${ICONS.lock("icon")} <span>与 ${escapeHtml(target.displayName)} 私聊</span>`;
        els.chatSubtitle.textContent = `${statusLabel} · ${devLabel} (${target.ipAddress})`;
        els.rtcControls.style.display = target.isOnline ? "inline-flex" : "none";
      } else {
        els.chatTitle.innerHTML = `${ICONS.lock("icon")} <span>私聊会话</span>`;
        els.chatSubtitle.textContent = "局域网点对点直传";
        els.rtcControls.style.display = "none";
      }
    }
  }

  function getActiveRoomMessages() {
    return state.activeRoom === PUBLIC_ROOM
      ? state.publicMessages
      : (state.privateMessages.get(state.activeRoom) || []);
  }

  function msgMatchesFilter(msg) {
    if (!msg) return false;
    const q = state.searchQuery.trim().toLowerCase();
    const filter = state.filterType;

    if (filter !== "all") {
      if (msg.isRecalled || msg.type === "system") return false;
      if (filter === "image" && msg.type !== "image") return false;
      if (filter === "media" && msg.type !== "video" && msg.type !== "audio") return false;
      if (filter === "file" && msg.type !== "file") return false;
    }

    if (q) {
      if (msg.type === "system" || msg.isRecalled) return false;
      const haystack = `${msg.content || ""} ${msg.fileName || ""} ${msg.senderName || ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }

    return true;
  }

  function updateSearchCount(filteredLen = null) {
    const hasActiveFilter = Boolean(state.searchQuery.trim()) || state.filterType !== "all";
    if (!hasActiveFilter) {
      els.searchCount.textContent = "";
      return;
    }
    const count = filteredLen !== null
      ? filteredLen
      : getActiveRoomMessages().filter(msgMatchesFilter).length;
    els.searchCount.textContent = `${count} 条匹配`;
  }

  function renderMessages(forceBottom) {
    const allMessages = getActiveRoomMessages();
    const hasFilter = Boolean(state.searchQuery.trim()) || state.filterType !== "all";
    const list = hasFilter ? allMessages.filter(msgMatchesFilter) : allMessages;
    updateSearchCount(list.length);

    els.messageList.innerHTML = "";

    if (list.length === 0) {
      const emptyTitle = hasFilter ? "没有匹配的消息" : "会话已就绪";
      const emptyDesc = hasFilter
        ? "尝试更换关键词或切换上方的消息类型筛选条件。"
        : "发送文字、粘贴截图，或点击左下角附件按钮传输大文件，局域网内满速直达。";

      els.messageList.innerHTML = `
        <div class="empty-hint">
          <div class="empty-hint-icon">${ICONS.chat("icon icon-lg")}</div>
          <div style="font-weight:600; color:#09090b; margin-bottom:6px; font-size:14px;">${emptyTitle}</div>
          <div style="font-size:13px; line-height:1.6;">
            ${emptyDesc}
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

    if (msg.type === "system" || msg.isRecalled) {
      const sysEl = document.createElement("div");
      sysEl.className = "sys-msg";
      if (msg.id) sysEl.dataset.msgId = msg.id;
      sysEl.textContent = `${formatTime(msg.timestamp)} · ${msg.content}`;
      els.messageList.appendChild(sysEl);
      return;
    }

    const isSelf = msg.senderId === state.userId;
    const isMobile = msg.senderDevice === "Mobile";
    const devSvg = isMobile ? ICONS.phone("icon icon-sm") : ICONS.laptop("icon icon-sm");

    const row = document.createElement("div");
    row.className = `msg-row ${isSelf ? "self" : ""}`;
    row.dataset.msgId = msg.id;

    let quoteHtml = "";
    if (msg.replyTo) {
      quoteHtml = `
        <div class="reply-quote" data-jump-id="${escapeHtml(msg.replyTo.id)}" title="点击定位原消息">
          <div class="reply-quote-author">${escapeHtml(msg.replyTo.senderName)}</div>
          <div class="reply-quote-text">${escapeHtml(msg.replyTo.preview)}</div>
        </div>
      `;
    }

    const actionBtnsHtml = `
      <div class="msg-actions">
        ${msg.type === "text" ? `<button class="msg-action-btn msg-copy-btn" type="button" title="复制文本" aria-label="复制文本">${ICONS.copy("icon icon-sm")}</button>` : ""}
        <button class="msg-action-btn msg-reply-btn" type="button" title="引用回复" aria-label="引用回复">${ICONS.reply("icon icon-sm")}</button>
        ${isSelf ? `<button class="msg-action-btn msg-recall-btn" type="button" title="撤回消息" aria-label="撤回消息">${ICONS.undo("icon icon-sm")}</button>` : ""}
      </div>
    `;

    let innerBubbleHtml = "";
    if (msg.type === "image") {
      const imgSrc = escapeHtml(msg.fileUrl || "");
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "");
      const imgName = escapeHtml(msg.fileName || "图片");
      const imgSize = escapeHtml(formatFileSize(msg.fileSize || 0));
      innerBubbleHtml = `
        <div class="msg-bubble media-bubble">
          ${quoteHtml}
          <img src="${imgSrc}" class="chat-image" alt="${imgName}" data-preview="${imgSrc}" data-msg-id="${escapeHtml(msg.id)}" data-download="${dlHref}" data-caption="${imgName} (${imgSize})" />
          <div class="image-actions">
            <span>${imgSize}</span>
            <a href="${dlHref}" download>下载原图</a>
          </div>
        </div>
      `;
    } else if (msg.type === "video") {
      const mediaSrc = escapeHtml(msg.fileUrl || "");
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "");
      const mediaName = escapeHtml(msg.fileName || "视频");
      const mediaSize = escapeHtml(formatFileSize(msg.fileSize || 0));
      innerBubbleHtml = `
        <div class="msg-bubble media-bubble">
          ${quoteHtml}
          <video class="chat-video" src="${mediaSrc}" controls preload="metadata" playsinline></video>
          <div class="image-actions">
            <span title="${mediaName}">${mediaName} · ${mediaSize}</span>
            <a href="${dlHref}" download>下载视频</a>
          </div>
        </div>
      `;
    } else if (msg.type === "audio") {
      const mediaSrc = escapeHtml(msg.fileUrl || "");
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "");
      const mediaName = escapeHtml(msg.fileName || "音频");
      const mediaSize = escapeHtml(formatFileSize(msg.fileSize || 0));
      innerBubbleHtml = `
        <div class="msg-bubble media-bubble">
          ${quoteHtml}
          <div class="chat-audio-wrap">
            <div class="chat-audio-title" title="${mediaName}">${mediaName}</div>
            <div class="chat-audio-controls">
              <audio class="chat-audio" src="${mediaSrc}" controls preload="metadata"></audio>
              <button class="audio-speed-btn" type="button" title="切换播放倍速">1.0x</button>
            </div>
          </div>
          <div class="image-actions">
            <span>${mediaSize}</span>
            <a href="${dlHref}" download>下载音频</a>
          </div>
        </div>
      `;
    } else if (msg.type === "file") {
      const dlHref = escapeHtml(msg.downloadUrl || msg.fileUrl || "#");
      innerBubbleHtml = `
        <div class="msg-bubble">
          ${quoteHtml}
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
      innerBubbleHtml = `
        <div class="msg-bubble">${quoteHtml}${formatMessageContent(msg.content)}</div>
      `;
    }

    const selectBoxHtml = msg.storedFileName
      ? `<div class="msg-select-box"><input type="checkbox" class="msg-select-checkbox" data-stored="${escapeHtml(msg.storedFileName)}" ${state.selectedFiles.has(msg.storedFileName) ? "checked" : ""} /></div>`
      : "";

    row.innerHTML = `
      ${selectBoxHtml}
      <div class="msg-avatar">
        ${escapeHtml(getAvatarChar(msg.senderName))}
      </div>
      <div class="msg-content-wrap">
        <div class="msg-meta">
          <span class="msg-sender-tag">${devSvg}<span>${escapeHtml(msg.senderName)}</span></span>
          <span>${formatTime(msg.timestamp)}</span>
        </div>
        <div class="msg-bubble-row">
          ${innerBubbleHtml}
          ${actionBtnsHtml}
        </div>
      </div>
    `;

    const selectCheckbox = row.querySelector(".msg-select-checkbox");
    if (selectCheckbox) {
      selectCheckbox.addEventListener("change", () => {
        const stored = selectCheckbox.getAttribute("data-stored");
        if (!stored) return;
        if (selectCheckbox.checked) {
          state.selectedFiles.add(stored);
        } else {
          state.selectedFiles.delete(stored);
        }
        updateBatchBar();
      });
    }

    const previewImg = row.querySelector("[data-preview]");
    if (previewImg) {
      previewImg.addEventListener("load", () => {
        if (stickBottomOnMedia || isNearBottom()) {
          scrollToBottom();
        }
        updateScrollBottomButton();
      });
      previewImg.addEventListener("click", () => {
        openLightboxForMessage(msg.id);
      });
    }

    const quoteEl = row.querySelector("[data-jump-id]");
    if (quoteEl) {
      quoteEl.addEventListener("click", () => {
        jumpToMessage(quoteEl.getAttribute("data-jump-id"));
      });
    }

    row.querySelectorAll(".code-copy-btn").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pre = btn.closest(".code-block-wrap")?.querySelector(".code-block-pre");
        const ok = await copyTextSafe(pre?.textContent || "");
        if (ok) {
          btn.textContent = "已复制";
          setTimeout(() => { btn.textContent = "复制"; }, 1500);
        } else {
          showToast("复制失败，请手动选中复制", "error");
        }
      });
    });

    const copyBtn = row.querySelector(".msg-copy-btn");
    if (copyBtn) {
      copyBtn.addEventListener("click", async () => {
        const ok = await copyTextSafe(msg.content || "");
        showToast(ok ? "已复制文本到剪贴板" : "复制失败，请手动选中复制", ok ? "info" : "error");
      });
    }

    const replyBtn = row.querySelector(".msg-reply-btn");
    if (replyBtn) {
      replyBtn.addEventListener("click", () => {
        setReplyTarget(msg);
      });
    }

    const recallBtn = row.querySelector(".msg-recall-btn");
    if (recallBtn) {
      recallBtn.addEventListener("click", async () => {
        try {
          await connection.invoke("RecallMessage", msg.id);
        } catch (err) {
          showToast("撤回失败：" + extractHubError(err), "error");
        }
      });
    }

    const speedBtn = row.querySelector(".audio-speed-btn");
    const audioEl = row.querySelector(".chat-audio");
    if (speedBtn && audioEl) {
      const speeds = [1.0, 1.5, 2.0];
      let sIdx = 0;
      speedBtn.addEventListener("click", () => {
        sIdx = (sIdx + 1) % speeds.length;
        const rate = speeds[sIdx];
        audioEl.playbackRate = rate;
        speedBtn.textContent = `${rate.toFixed(1)}x`;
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

    const replyId = state.replyTarget?.id || null;
    els.sendBtn.disabled = true;
    try {
      if (state.activeRoom === PUBLIC_ROOM) {
        await connection.invoke("SendPublicMessage", text, replyId);
      } else {
        await connection.invoke("SendPrivateMessage", state.activeRoom, text, replyId);
      }
      els.msgInput.value = "";
      clearReplyTarget();
      autoResizeInput();
      els.msgInput.focus();
    } catch (err) {
      showToast("发送失败：" + extractHubError(err), "error");
    } finally {
      els.sendBtn.disabled = false;
    }
  }

  // 上传文件或图片（支持小文件直传 + 大文件分片断点续传 + 实时传输速率与预计剩余时间）
  async function uploadFiles(fileList) {
    if (!fileList || fileList.length === 0) return;

    const targetRoom = state.activeRoom;
    const replyToId = state.replyTarget?.id || null;
    const validFiles = [];
    for (const file of Array.from(fileList)) {
      if (file.size === 0) {
        showToast(`文件「${file.name}」为空，已跳过`, "error");
        continue;
      }
      if (file.size > state.maxChunkedBytes) {
        showToast(`文件「${file.name}」超过 ${formatFileSize(state.maxChunkedBytes)} 上限`, "error");
        continue;
      }
      validFiles.push({ file, targetRoom, replyToId });
    }

    if (validFiles.length === 0) return;
    if (replyToId) clearReplyTarget();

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
        const instantOk = await tryInstantUpload(nextItem.file, nextItem.targetRoom, nextItem.replyToId);
        if (instantOk) {
          continue;
        }
        if (nextItem.file.size > CHUNK_THRESHOLD_BYTES) {
          await uploadChunkedFile(nextItem.file, nextItem.targetRoom, nextItem.replyToId, prefix);
        } else {
          await uploadSingleFile(nextItem.file, nextItem.targetRoom, nextItem.replyToId, prefix);
        }
      }
    } finally {
      state.isUploading = false;
      state.uploadQueue.length = 0;
      state.uploadTotalCount = 0;
      state.uploadDoneCount = 0;
      state.currentUploadAbortCtrl = null;
      els.uploadProgressWrap.style.display = "none";
      els.uploadMeta.textContent = "";
    }
  }

  async function tryInstantUpload(file, targetRoom, replyToId = null) {
    if (!window.crypto?.subtle || file.size < 1024 * 1024 || file.size > 150 * 1024 * 1024) {
      return false;
    }
    try {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", buf);
      const sha256 = Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");

      const resp = await fetch("/api/upload/instant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sha256,
          fileName: file.name,
          fileSize: file.size,
          receiverId: targetRoom === PUBLIC_ROOM ? null : targetRoom,
          replyToId
        })
      });
      if (!resp.ok) return false;
      const data = await resp.json();
      if (data?.matched) {
        showToast(`已秒传「${file.name}」`, "info");
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function getChunkCacheMap() {
    try {
      return JSON.parse(sessionStorage.getItem(STORAGE_CHUNK_MAP) || "{}");
    } catch (_) {
      return {};
    }
  }

  function setChunkCacheId(fileKey, uploadId) {
    try {
      const map = getChunkCacheMap();
      if (uploadId) map[fileKey] = uploadId;
      else delete map[fileKey];
      sessionStorage.setItem(STORAGE_CHUNK_MAP, JSON.stringify(map));
    } catch (_) {}
  }

  async function uploadChunkedFile(file, targetRoom, replyToId = null, prefix = "") {
    const totalChunks = Math.ceil(file.size / CHUNK_SIZE_BYTES);
    const fileKey = `${file.name}|${file.size}|${file.lastModified}|${targetRoom}`;
    const cachedUploadId = getChunkCacheMap()[fileKey] || null;
    const abortCtrl = new AbortController();
    state.currentUploadAbortCtrl = abortCtrl;

    els.uploadProgressWrap.style.display = "flex";
    els.uploadLabel.textContent = `正在分片发送 ${prefix}${file.name}`;
    els.uploadProgressFill.style.width = "0%";
    els.uploadMeta.textContent = "准备分片...";
    els.uploadPercent.textContent = "0%";

    try {
      const initResp = await fetch("/api/upload/chunk/init", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
        body: JSON.stringify({
          uploadId: cachedUploadId,
          fileName: file.name,
          fileSize: file.size,
          totalChunks,
          receiverId: targetRoom === PUBLIC_ROOM ? null : targetRoom,
          replyToId
        })
      });

      if (initResp.status === 401) {
        state.uploadCancelled = true;
        state.uploadQueue.length = 0;
        showAuthLock("会话已过期，请重新输入入场口令");
        return;
      }
      if (!initResp.ok) {
        const err = await initResp.json().catch(() => ({}));
        showToast(err.error || `初始化分片上传失败 (${initResp.status})`, "error");
        return;
      }

      const initData = await initResp.json();
      const uploadId = initData.uploadId;
      setChunkCacheId(fileKey, uploadId);
      const uploadedSet = new Set(initData.uploadedChunks || []);
      if (initData.resumed && uploadedSet.size > 0) {
        showToast(`已断点续传「${file.name}」（跳过 ${uploadedSet.size}/${totalChunks} 片）`, "info");
      }

      let completedBytes = 0;
      const pendingIndices = [];
      for (let i = 0; i < totalChunks; i++) {
        if (uploadedSet.has(i)) {
          const start = i * CHUNK_SIZE_BYTES;
          completedBytes += Math.min(CHUNK_SIZE_BYTES, file.size - start);
        } else {
          pendingIndices.push(i);
        }
      }

      if (pendingIndices.length > 0) {
        const initPct = Math.min(99, Math.round((completedBytes / file.size) * 100));
        els.uploadProgressFill.style.width = `${initPct}%`;
        els.uploadPercent.textContent = `${initPct}%`;
      }

      const startedAt = performance.now();
      let sessionSentBytes = 0;
      let cursor = 0;
      let fatalError = null;
      const CONCURRENCY = Math.min(3, Math.max(1, pendingIndices.length));

      const uploadOneChunk = async (idx) => {
        const start = idx * CHUNK_SIZE_BYTES;
        const end = Math.min(file.size, start + CHUNK_SIZE_BYTES);
        const blob = file.slice(start, end);

        let sent = false;
        let lastErr = null;
        for (let attempt = 1; attempt <= 3 && !sent; attempt++) {
          if (state.uploadCancelled || abortCtrl.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          try {
            const fd = new FormData();
            fd.append("uploadId", uploadId);
            fd.append("index", String(idx));
            fd.append("chunk", blob, `${file.name}.part`);

            const chunkResp = await fetch("/api/upload/chunk", {
              method: "POST",
              signal: abortCtrl.signal,
              body: fd
            });

            if (chunkResp.status === 401) {
              state.uploadCancelled = true;
              state.uploadQueue.length = 0;
              showAuthLock("会话已过期，请重新输入入场口令");
              throw new Error("UNAUTHORIZED");
            }
            if (!chunkResp.ok) {
              const err = await chunkResp.json().catch(() => ({}));
              throw new Error(err.error || `HTTP ${chunkResp.status}`);
            }
            sent = true;
          } catch (e) {
            if (e?.name === "AbortError" || e?.message === "UNAUTHORIZED") throw e;
            lastErr = e;
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, 700 * attempt));
            }
          }
        }

        if (!sent) {
          throw new Error(`分片 ${idx + 1}/${totalChunks} 上传失败：${lastErr?.message || "网络中断"}`);
        }

        const chunkLen = end - start;
        completedBytes += chunkLen;
        sessionSentBytes += chunkLen;

        const pct = Math.min(99, Math.round((completedBytes / file.size) * 100));
        els.uploadProgressFill.style.width = `${pct}%`;
        els.uploadPercent.textContent = `${pct}%`;

        const elapsedSec = Math.max(0.1, (performance.now() - startedAt) / 1000);
        const speed = sessionSentBytes / elapsedSec;
        const remBytes = Math.max(0, file.size - completedBytes);
        const eta = speed > 0 && remBytes > 0 ? ` · 剩余 ${formatEta(remBytes / speed)}` : "";
        els.uploadMeta.textContent = `${formatFileSize(speed)}/s · 3路并发${eta}`;
      };

      const worker = async () => {
        while (cursor < pendingIndices.length && !fatalError) {
          if (state.uploadCancelled || abortCtrl.signal.aborted) {
            throw new DOMException("Aborted", "AbortError");
          }
          const idx = pendingIndices[cursor++];
          await uploadOneChunk(idx);
        }
      };

      await Promise.all(Array.from({ length: CONCURRENCY }, () => worker())).catch((e) => {
        fatalError = e;
        throw e;
      });

      els.uploadLabel.textContent = `正在合并文件 ${file.name}...`;
      els.uploadMeta.textContent = "服务端校验合并中";
      const completeResp = await fetch("/api/upload/chunk/complete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: abortCtrl.signal,
        body: JSON.stringify({ uploadId })
      });

      if (!completeResp.ok) {
        const err = await completeResp.json().catch(() => ({}));
        showToast(err.error || `合并文件失败 (${completeResp.status})`, "error");
        return;
      }

      setChunkCacheId(fileKey, null);
      els.uploadProgressFill.style.width = "100%";
      els.uploadPercent.textContent = "100%";
    } catch (err) {
      if (err?.name === "AbortError") {
        if (!state.manualLogout) {
          showToast(`已暂停发送「${file.name}」，下次选择同文件可断点续传`, "info");
        }
      } else {
        showToast(`文件「${file.name}」分片上传中断，可重新选择继续续传`, "error");
      }
    } finally {
      if (state.currentUploadAbortCtrl === abortCtrl) {
        state.currentUploadAbortCtrl = null;
      }
    }
  }

  function uploadSingleFile(file, targetRoom, replyToId = null, prefix = "") {
    return new Promise((resolve) => {
      const formData = new FormData();
      formData.append("file", file);
      if (targetRoom !== PUBLIC_ROOM) {
        formData.append("receiverId", targetRoom);
      }
      if (replyToId) {
        formData.append("replyToId", replyToId);
      }

      const xhr = new XMLHttpRequest();
      state.currentUploadXhr = xhr;
      xhr.open("POST", "/api/upload", true);

      const startedAt = performance.now();
      let lastSampleAt = startedAt;
      let lastLoaded = 0;
      let smoothedSpeed = 0;

      els.uploadProgressWrap.style.display = "flex";
      els.uploadLabel.textContent = `正在发送 ${prefix}${file.name}`;
      els.uploadProgressFill.style.width = "0%";
      els.uploadMeta.textContent = "";
      els.uploadPercent.textContent = "0%";

      xhr.upload.onprogress = (ev) => {
        if (!ev.lengthComputable) return;
        const pct = Math.round((ev.loaded / ev.total) * 100);
        els.uploadProgressFill.style.width = `${pct}%`;
        els.uploadPercent.textContent = `${pct}%`;

        const now = performance.now();
        const dt = (now - lastSampleAt) / 1000;
        if (dt >= 0.25 || ev.loaded === ev.total) {
          const instantSpeed = dt > 0 ? (ev.loaded - lastLoaded) / dt : 0;
          smoothedSpeed = smoothedSpeed > 0
            ? smoothedSpeed * 0.65 + instantSpeed * 0.35
            : instantSpeed;
          lastSampleAt = now;
          lastLoaded = ev.loaded;

          if (smoothedSpeed > 0) {
            const speedText = `${formatFileSize(smoothedSpeed)}/s`;
            const remainingBytes = Math.max(0, ev.total - ev.loaded);
            const etaText = remainingBytes > 0 ? ` · 剩余 ${formatEta(remainingBytes / smoothedSpeed)}` : "";
            els.uploadMeta.textContent = `${speedText}${etaText}`;
          }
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
      const params = new URLSearchParams();
      if (selectedIp) params.set("ip", selectedIp);
      if (state.qrUseHttps) params.set("useHttps", "true");
      const query = params.toString() ? `?${params.toString()}` : "";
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
      if (data.httpsPort) {
        state.httpsPort = data.httpsPort;
        els.qrHttpsRow.style.display = "flex";
        els.qrProtoHttpBtn.classList.toggle("active", !data.isHttpsQr);
        els.qrProtoHttpsBtn.classList.toggle("active", Boolean(data.isHttpsQr));
        els.qrCertBox.style.display = data.isHttpsQr ? "block" : "none";
      } else {
        els.qrHttpsRow.style.display = "none";
        els.qrCertBox.style.display = "none";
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

    // 手机拍照即传
    els.cameraBtn.addEventListener("click", () => els.cameraInput.click());
    els.cameraInput.addEventListener("change", () => {
      if (els.cameraInput.files.length > 0) {
        uploadFiles(els.cameraInput.files);
        els.cameraInput.value = "";
      }
    });

    // 语音短消息录制
    els.voiceBtn.addEventListener("click", startVoiceRecording);
    els.cancelVoiceBtn.addEventListener("click", () => stopVoiceRecording(false));
    els.sendVoiceBtn.addEventListener("click", () => stopVoiceRecording(true));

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
    els.chatMain.addEventListener("drop", async (e) => {
      if (!hasDraggedFiles(e)) return;
      e.preventDefault();
      resetDragOverlay();
      const droppedFiles = await collectDroppedFiles(e.dataTransfer);
      if (droppedFiles.length > 0) {
        uploadFiles(droppedFiles);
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
    els.qrProtoHttpBtn.addEventListener("click", () => {
      state.qrUseHttps = false;
      openQrModal(els.adapterSelect.value);
    });
    els.qrProtoHttpsBtn.addEventListener("click", () => {
      state.qrUseHttps = true;
      openQrModal(els.adapterSelect.value);
    });

    // 取消上传 & 滚动回底部
    els.cancelUploadBtn.addEventListener("click", () => {
      state.uploadCancelled = true;
      state.uploadQueue.length = 0;
      if (state.currentUploadXhr) {
        state.currentUploadXhr.abort();
      }
      if (state.currentUploadAbortCtrl) {
        state.currentUploadAbortCtrl.abort();
      }
    });

    // 批量多选 ZIP 打包下载
    els.batchSelectBtn.addEventListener("click", () => toggleBatchMode(!state.batchMode));
    els.batchCancelBtn.addEventListener("click", () => toggleBatchMode(false));
    els.batchDownloadBtn.addEventListener("click", downloadSelectedAsZip);

    // 主机管理员面板
    els.adminBtn.addEventListener("click", openAdminModal);
    els.closeAdminBtn.addEventListener("click", () => els.adminModal.classList.remove("open"));
    els.adminModal.addEventListener("click", (e) => {
      if (e.target === els.adminModal) els.adminModal.classList.remove("open");
    });
    els.adminRotatePinBtn.addEventListener("click", rotateHostPin);
    els.adminClearUploadsBtn.addEventListener("click", clearHostUploads);

    // WebRTC 音视频与屏幕共享
    els.callAudioBtn.addEventListener("click", () => startCall("audio"));
    els.callVideoBtn.addEventListener("click", () => startCall("video"));
    els.callScreenBtn.addEventListener("click", () => startCall("screen"));
    els.p2pFileBtn.addEventListener("click", () => {
      if (state.activeRoom === PUBLIC_ROOM) {
        showToast("请先选择一位联系人进入私聊后再使用 P2P 零磁盘直传", "info");
        return;
      }
      els.p2pFileInput.click();
    });
    els.p2pFileInput.addEventListener("change", () => {
      if (els.p2pFileInput.files.length > 0) {
        startP2pFileTransfer(els.p2pFileInput.files[0]);
        els.p2pFileInput.value = "";
      }
    });
    els.acceptCallBtn.addEventListener("click", acceptIncomingCall);
    els.rejectCallBtn.addEventListener("click", rejectIncomingCall);
    els.toggleMicBtn.addEventListener("click", toggleRtcMic);
    els.toggleCamBtn.addEventListener("click", toggleRtcCam);
    els.toggleScreenBtn.addEventListener("click", toggleRtcScreen);
    els.hangupCallBtn.addEventListener("click", () => endCurrentCall("hangup", true));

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

    // 关闭图片预览 & 相册左右切换
    const closeLightbox = () => {
      els.lightboxModal.classList.remove("open");
      els.lightboxImg.src = "";
      els.lightboxCaption.textContent = "";
      els.lightboxIndex.textContent = "";
      state.galleryImages = [];
      state.galleryIndex = -1;
    };
    els.closeLightboxBtn.addEventListener("click", closeLightbox);
    els.lightboxPrevBtn.addEventListener("click", () => stepLightbox(-1));
    els.lightboxNextBtn.addEventListener("click", () => stepLightbox(1));
    els.lightboxModal.addEventListener("click", (e) => {
      if (e.target === els.lightboxModal) closeLightbox();
    });

    // 搜索与筛选栏
    els.searchToggleBtn.addEventListener("click", () => {
      const opening = !els.searchBar.classList.contains("open");
      els.searchBar.classList.toggle("open", opening);
      els.searchToggleBtn.classList.toggle("active", opening);
      if (opening) {
        setTimeout(() => els.searchInput.focus(), 40);
      } else {
        resetSearchFilters();
      }
    });
    els.closeSearchBtn.addEventListener("click", () => {
      els.searchBar.classList.remove("open");
      els.searchToggleBtn.classList.remove("active");
      resetSearchFilters();
    });
    els.searchInput.addEventListener("input", () => {
      state.searchQuery = els.searchInput.value;
      renderMessages(false);
    });
    els.filterChips.querySelectorAll(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.filterType = chip.getAttribute("data-filter") || "all";
        els.filterChips.querySelectorAll(".filter-chip").forEach((c) => {
          c.classList.toggle("active", c === chip);
        });
        renderMessages(false);
      });
    });

    // 提示音开关
    els.soundToggleBtn.addEventListener("click", () => {
      state.soundEnabled = !state.soundEnabled;
      localStorage.setItem(STORAGE_SOUND, state.soundEnabled ? "true" : "false");
      updateSoundToggleUi();
      if (state.soundEnabled) {
        playNotificationSound();
      }
      showToast(state.soundEnabled ? "已开启新消息提示音" : "已静音新消息提示音", "info");
    });

    // 取消引用回复
    els.cancelReplyBtn.addEventListener("click", clearReplyTarget);

    // ESC 快捷键关闭弹窗 & 灯箱左右键切换
    document.addEventListener("keydown", (e) => {
      if (els.lightboxModal.classList.contains("open")) {
        if (e.key === "Escape") closeLightbox();
        else if (e.key === "ArrowLeft") stepLightbox(-1);
        else if (e.key === "ArrowRight") stepLightbox(1);
        return;
      }
      if (e.key !== "Escape") return;
      if (els.nameModal.classList.contains("open")) closeNameModal();
      else if (els.qrModal.classList.contains("open")) els.qrModal.classList.remove("open");
      else if (els.adminModal.classList.contains("open")) els.adminModal.classList.remove("open");
      else if (els.searchBar.classList.contains("open")) {
        els.searchBar.classList.remove("open");
        els.searchToggleBtn.classList.remove("active");
        resetSearchFilters();
      }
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
    if (state.currentUploadAbortCtrl) {
      state.currentUploadAbortCtrl.abort();
    }
    stopVoiceRecording(false);
    cleanupRtcSession(false);

    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch (_) {}

    try {
      await connection.stop();
    } catch (_) {}

    state.userId = "";
    state.isHost = false;
    updateHostUi();
    state.self = null;
    state.users = [];
    state.publicMessages = [];
    state.privateMessages.clear();
    state.unreadCounts.clear();
    state.lastPreview.clear();
    state.activeRoom = PUBLIC_ROOM;
    state.pendingBottomCount = 0;
    state.galleryImages = [];
    state.galleryIndex = -1;
    toggleBatchMode(false);
    clearReplyTarget();
    els.searchBar.classList.remove("open");
    els.searchToggleBtn.classList.remove("active");
    resetSearchFilters(false);

    els.typingBar.innerHTML = "";
    els.selfAvatar.textContent = "我";
    els.selfName.textContent = "未登录";
    els.selfMeta.textContent = "等待验证";
    els.qrModal.classList.remove("open");
    els.adminModal.classList.remove("open");
    els.nameModal.classList.remove("open");
    els.lightboxModal.classList.remove("open");
    els.lightboxImg.src = "";
    els.lightboxIndex.textContent = "";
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
    if (msg.isRecalled || msg.type === "system") return msg.content;
    const prefix = msg.senderId === state.userId ? "我: " : `${msg.senderName}: `;
    if (msg.type === "image") return `${prefix}[图片] ${msg.fileName || ""}`;
    if (msg.type === "video") return `${prefix}[视频] ${msg.fileName || ""}`;
    if (msg.type === "audio") return `${prefix}[音频] ${msg.fileName || ""}`;
    if (msg.type === "file") return `${prefix}[文件] ${msg.fileName || ""}`;
    return `${prefix}${msg.content}`;
  }

  function setReplyTarget(msg) {
    if (!msg || msg.isRecalled || msg.type === "system") return;
    let preview = msg.content || "";
    if (msg.type === "image") preview = `[图片] ${msg.fileName || ""}`;
    else if (msg.type === "video") preview = `[视频] ${msg.fileName || ""}`;
    else if (msg.type === "audio") preview = `[音频] ${msg.fileName || ""}`;
    else if (msg.type === "file") preview = `[文件] ${msg.fileName || ""}`;

    state.replyTarget = {
      id: msg.id,
      senderName: msg.senderName,
      preview
    };
    els.replyBarAuthor.textContent = `回复 ${msg.senderName}`;
    els.replyBarText.textContent = preview;
    els.replyBar.classList.add("open");
    els.msgInput.focus();
  }

  function clearReplyTarget() {
    state.replyTarget = null;
    els.replyBar.classList.remove("open");
    els.replyBarAuthor.textContent = "";
    els.replyBarText.textContent = "";
  }

  function jumpToMessage(messageId) {
    if (!messageId) return;
    const findRow = () => els.messageList.querySelector(`[data-msg-id="${CSS.escape(messageId)}"]`);
    let targetEl = findRow();
    if (!targetEl && (state.searchQuery.trim() || state.filterType !== "all")) {
      resetSearchFilters();
      targetEl = findRow();
    }
    if (!targetEl) {
      showToast("原消息已不在当前记录中", "info");
      return;
    }
    targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    targetEl.classList.remove("highlight");
    void targetEl.offsetWidth;
    targetEl.classList.add("highlight");
    setTimeout(() => targetEl.classList.remove("highlight"), 1600);
  }

  function resetSearchFilters(rerender = true) {
    state.searchQuery = "";
    state.filterType = "all";
    els.searchInput.value = "";
    els.searchCount.textContent = "";
    els.filterChips.querySelectorAll(".filter-chip").forEach((c) => {
      c.classList.toggle("active", c.getAttribute("data-filter") === "all");
    });
    if (rerender) {
      renderMessages(true);
    }
  }

  function openLightboxForMessage(messageId) {
    const images = getActiveRoomMessages().filter((m) => m.type === "image" && !m.isRecalled && m.fileUrl);
    if (images.length === 0) return;

    state.galleryImages = images;
    const idx = images.findIndex((m) => m.id === messageId);
    state.galleryIndex = idx >= 0 ? idx : 0;
    renderLightboxCurrent();
    els.lightboxModal.classList.add("open");
  }

  function stepLightbox(delta) {
    if (!state.galleryImages.length) return;
    const next = state.galleryIndex + delta;
    if (next < 0 || next >= state.galleryImages.length) return;
    state.galleryIndex = next;
    renderLightboxCurrent();
  }

  function renderLightboxCurrent() {
    const item = state.galleryImages[state.galleryIndex];
    if (!item) return;
    const imgName = item.fileName || "图片";
    const imgSize = formatFileSize(item.fileSize || 0);
    els.lightboxImg.src = item.fileUrl;
    els.lightboxCaption.textContent = `${imgName} (${imgSize})`;
    els.lightboxDownload.href = item.downloadUrl || item.fileUrl;
    els.lightboxIndex.textContent = `${state.galleryIndex + 1} / ${state.galleryImages.length}`;
    els.lightboxPrevBtn.disabled = state.galleryIndex <= 0;
    els.lightboxNextBtn.disabled = state.galleryIndex >= state.galleryImages.length - 1;
  }

  function updateSoundToggleUi() {
    els.soundToggleBtn.classList.toggle("active", state.soundEnabled);
    els.soundToggleBtn.innerHTML = state.soundEnabled ? ICONS.soundOn("icon") : ICONS.soundOff("icon");
    els.soundToggleBtn.title = state.soundEnabled ? "新消息提示音：已开启" : "新消息提示音：已静音";
  }

  function playNotificationSound() {
    if (!state.soundEnabled) return;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;

    try {
      if (!state.audioCtx) {
        state.audioCtx = new AudioCtx();
      }
      if (state.audioCtx.state === "suspended") {
        state.audioCtx.resume().catch(() => {});
      }
      const ctx = state.audioCtx;
      const now = ctx.currentTime;

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.exponentialRampToValueAtTime(880, now + 0.08);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.08, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.14);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.15);
    } catch (_) {
      // 忽略浏览器自动播放策略拦截
    }
  }

  function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "即将完成";
    const s = Math.ceil(seconds);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}m${rem > 0 ? rem + "s" : ""}`;
  }

  function formatMessageContent(text) {
    const raw = String(text ?? "");
    const fenceRegex = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;
    let lastIndex = 0;
    let html = "";
    let match;

    while ((match = fenceRegex.exec(raw)) !== null) {
      html += formatInlineAndLinks(raw.slice(lastIndex, match.index));
      const lang = (match[1] || "").trim() || "code";
      const codeBody = match[2].replace(/\n$/, "");
      html += `
        <div class="code-block-wrap">
          <div class="code-block-header">
            <span>${escapeHtml(lang)}</span>
            <button class="code-copy-btn" type="button">复制</button>
          </div>
          <pre class="code-block-pre"><code>${escapeHtml(codeBody)}</code></pre>
        </div>
      `;
      lastIndex = fenceRegex.lastIndex;
    }

    html += formatInlineAndLinks(raw.slice(lastIndex));
    return html;
  }

  function formatInlineAndLinks(text) {
    const raw = String(text ?? "");
    const inlineCodeRegex = /`([^`\n]+)`/g;
    let lastIndex = 0;
    let html = "";
    let match;

    while ((match = inlineCodeRegex.exec(raw)) !== null) {
      html += linkifyText(raw.slice(lastIndex, match.index));
      html += `<code class="inline-code">${escapeHtml(match[1])}</code>`;
      lastIndex = inlineCodeRegex.lastIndex;
    }

    html += linkifyText(raw.slice(lastIndex));
    return html;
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

  // ==================== 主持人权限与强制下线 ====================
  function updateHostUi() {
    if (els.adminBtn) {
      els.adminBtn.style.display = state.isHost ? "inline-flex" : "none";
    }
  }

  async function handleForceDisconnected(reason) {
    state.manualLogout = true;
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
    state.uploadCancelled = true;
    state.uploadQueue.length = 0;
    if (state.currentUploadXhr) state.currentUploadXhr.abort();
    if (state.currentUploadAbortCtrl) state.currentUploadAbortCtrl.abort();
    stopVoiceRecording(false);
    cleanupRtcSession(false);

    try { await fetch("/api/auth/logout", { method: "POST" }); } catch (_) {}
    try { await connection.stop(); } catch (_) {}

    state.userId = "";
    state.self = null;
    state.users = [];
    renderRoomList();
    renderChatHeader();
    showAuthLock(reason || "您已被主机管理员移出当前会话");
  }

  // ==================== 文件夹拖拽遍历 ====================
  async function collectDroppedFiles(dataTransfer) {
    const items = dataTransfer?.items;
    if (!items || items.length === 0) {
      return Array.from(dataTransfer?.files || []);
    }

    const entries = [];
    for (const item of Array.from(items)) {
      if (item.kind === "file") {
        const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null;
        if (entry) {
          entries.push(entry);
        } else {
          const f = item.getAsFile();
          if (f) entries.push(f);
        }
      }
    }

    const collected = [];
    for (const item of entries) {
      if (item instanceof File) {
        collected.push(item);
      } else {
        await traverseFileEntry(item, collected);
      }
    }
    return collected;
  }

  function traverseFileEntry(entry, outFiles) {
    return new Promise((resolve) => {
      if (entry.isFile) {
        entry.file(
          (file) => {
            outFiles.push(file);
            resolve();
          },
          () => resolve()
        );
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readAll = () => {
          reader.readEntries(async (batch) => {
            if (!batch || batch.length === 0) {
              resolve();
              return;
            }
            for (const child of batch) {
              await traverseFileEntry(child, outFiles);
            }
            readAll();
          }, () => resolve());
        };
        readAll();
      } else {
        resolve();
      }
    });
  }

  // ==================== 批量多选 ZIP 打包下载 ====================
  function toggleBatchMode(enabled) {
    state.batchMode = Boolean(enabled);
    if (!state.batchMode) {
      state.selectedFiles.clear();
    }
    els.batchSelectBtn.classList.toggle("active", state.batchMode);
    els.messageList.classList.toggle("batch-mode", state.batchMode);
    els.batchBar.classList.toggle("open", state.batchMode);

    if (!state.batchMode) {
      els.messageList.querySelectorAll(".msg-select-checkbox").forEach((cb) => {
        cb.checked = false;
      });
    }
    updateBatchBar();
  }

  function updateBatchBar() {
    const count = state.selectedFiles.size;
    els.batchCountText.textContent = `已选 ${count} 个文件`;
    els.batchDownloadBtn.disabled = count === 0;
  }

  async function downloadSelectedAsZip() {
    const files = Array.from(state.selectedFiles);
    if (files.length === 0) return;

    els.batchDownloadBtn.disabled = true;
    showToast(`正在打包 ${files.length} 个文件为 ZIP...`, "info");
    try {
      const resp = await fetch("/api/download/zip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ storedFileNames: files })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        showToast(err.error || `打包下载失败 (${resp.status})`, "error");
        return;
      }

      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `LanChat_Files_${Date.now()}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      toggleBatchMode(false);
    } catch (_) {
      showToast("打包下载失败，请检查网络连接", "error");
    } finally {
      updateBatchBar();
    }
  }

  // ==================== 语音短消息录制 ====================
  function ensureSecureMediaContext(featureName) {
    if (window.isSecureContext && navigator.mediaDevices) {
      return true;
    }
    if (state.httpsPort && window.location.protocol === "http:") {
      const targetUrl = `https://${window.location.hostname}:${state.httpsPort}/`;
      showToast(`浏览器要求 HTTPS 才能使用${featureName}，请在扫码窗切换 HTTPS 或访问 ${targetUrl}`, "error");
    } else {
      showToast(`当前页面不是安全上下文（HTTPS/localhost），无法调用${featureName}`, "error");
    }
    return false;
  }

  async function startVoiceRecording() {
    if (state.mediaRecorder && state.mediaRecorder.state === "recording") {
      return;
    }
    if (!ensureSecureMediaContext("麦克风录音")) return;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
      const chosenMime = mimeTypes.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || "";

      const recorder = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      state.voiceStream = stream;
      state.mediaRecorder = recorder;
      state.voiceChunks = [];
      state.voiceSeconds = 0;
      state.voiceSending = false;

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          state.voiceChunks.push(ev.data);
        }
      };

      recorder.onstop = () => {
        const shouldSend = state.voiceSending;
        const mime = recorder.mimeType || "audio/webm";
        const ext = mime.includes("mp4") ? ".m4a" : mime.includes("ogg") ? ".ogg" : ".webm";
        const blob = new Blob(state.voiceChunks, { type: mime });
        cleanupVoiceStream();

        if (shouldSend && blob.size > 0) {
          const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, "");
          const file = new File([blob], `语音消息_${stamp}${ext}`, { type: mime });
          uploadFiles([file]);
        }
      };

      recorder.start(250);
      els.voiceRecordTimer.textContent = "00:00";
      els.voiceRecordBar.classList.add("open");
      clearInterval(state.voiceTimerInterval);
      state.voiceTimerInterval = setInterval(() => {
        state.voiceSeconds += 1;
        els.voiceRecordTimer.textContent = formatDuration(state.voiceSeconds);
        if (state.voiceSeconds >= 120) {
          stopVoiceRecording(true);
        }
      }, 1000);
    } catch (_) {
      showToast("无法获取麦克风权限，请检查浏览器授权", "error");
    }
  }

  function stopVoiceRecording(shouldSend) {
    clearInterval(state.voiceTimerInterval);
    state.voiceTimerInterval = null;
    els.voiceRecordBar.classList.remove("open");

    if (state.mediaRecorder && state.mediaRecorder.state !== "inactive") {
      state.voiceSending = Boolean(shouldSend);
      try {
        state.mediaRecorder.stop();
      } catch (_) {
        cleanupVoiceStream();
      }
    } else {
      cleanupVoiceStream();
    }
  }

  function cleanupVoiceStream() {
    if (state.voiceStream) {
      state.voiceStream.getTracks().forEach((t) => t.stop());
      state.voiceStream = null;
    }
    state.mediaRecorder = null;
    state.voiceChunks = [];
  }

  // ==================== 主机管理员面板 ====================
  async function openAdminModal() {
    if (!state.isHost) return;
    els.adminModal.classList.add("open");
    await refreshAdminOverview();
  }

  async function refreshAdminOverview() {
    try {
      const resp = await fetch("/api/admin/overview");
      if (!resp.ok) {
        showToast("无权限或会话已过期", "error");
        return;
      }
      const data = await resp.json();
      els.adminPinText.textContent = data.pin || "------";
      const stats = data.stats || {};
      els.adminStatsText.textContent = `已缓存 ${stats.fileCount || 0} 个文件 · 共 ${formatFileSize(stats.totalBytes || 0)}（${stats.chunkSessions || 0} 个分片会话）`;

      const users = data.users || [];
      if (users.length === 0) {
        els.adminUsersList.innerHTML = `<div style="font-size:12.5px; color:#71717a;">暂无设备记录</div>`;
      } else {
        els.adminUsersList.innerHTML = users.map((u) => {
          const isSelf = u.userId === state.userId;
          const status = u.isOnline ? "在线" : "离线";
          const actionBtns = isSelf
            ? `<span class="device-tag" style="background:#09090b; color:#fff;">本机主持</span>`
            : `
              <button class="admin-mini-btn" type="button" data-kick-id="${escapeHtml(u.userId)}" data-block="false">踢出</button>
              <button class="admin-mini-btn" type="button" data-kick-id="${escapeHtml(u.userId)}" data-block="true">踢出并封禁</button>
            `;
          return `
            <div class="admin-item">
              <div class="admin-item-info">
                <div class="admin-item-title">${escapeHtml(u.displayName)} (${status})</div>
                <div class="admin-item-sub">${u.deviceType === "Mobile" ? "手机" : "电脑"} · ${escapeHtml(u.ipAddress)}</div>
              </div>
              <div class="admin-item-actions">${actionBtns}</div>
            </div>
          `;
        }).join("");

        els.adminUsersList.querySelectorAll("[data-kick-id]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            const uid = btn.getAttribute("data-kick-id");
            const blockIp = btn.getAttribute("data-block") === "true";
            await kickDevice(uid, blockIp);
          });
        });
      }

      const blocked = data.blockedIps || [];
      if (blocked.length > 0) {
        els.adminBlockedSection.style.display = "block";
        els.adminBlockedList.innerHTML = blocked.map((b) => `
          <div class="admin-item">
            <div class="admin-item-info">
              <div class="admin-item-title">${escapeHtml(b.ip)}</div>
              <div class="admin-item-sub">已封禁访问</div>
            </div>
            <div class="admin-item-actions">
              <button class="admin-mini-btn" type="button" data-unblock-ip="${escapeHtml(b.ip)}">解封</button>
            </div>
          </div>
        `).join("");

        els.adminBlockedList.querySelectorAll("[data-unblock-ip]").forEach((btn) => {
          btn.addEventListener("click", async () => {
            await unblockIp(btn.getAttribute("data-unblock-ip"));
          });
        });
      } else {
        els.adminBlockedSection.style.display = "none";
        els.adminBlockedList.innerHTML = "";
      }
    } catch (_) {
      showToast("获取主机状态失败", "error");
    }
  }

  async function rotateHostPin() {
    try {
      const resp = await fetch("/api/admin/rotate-pin", { method: "POST" });
      if (!resp.ok) return;
      const data = await resp.json();
      els.adminPinText.textContent = data.pin;
      showToast(`入场口令已更新为 ${data.pin}`, "info");
    } catch (_) {
      showToast("刷新口令失败", "error");
    }
  }

  async function clearHostUploads() {
    try {
      const resp = await fetch("/api/admin/clear-uploads", { method: "POST" });
      if (!resp.ok) return;
      const data = await resp.json();
      showToast(`已清理 ${data.deletedCount || 0} 个临时文件`, "info");
      await refreshAdminOverview();
    } catch (_) {
      showToast("清理临时文件失败", "error");
    }
  }

  async function kickDevice(userId, blockIp) {
    try {
      const resp = await fetch("/api/admin/kick", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, blockIp })
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        showToast(err.error || "操作失败", "error");
        return;
      }
      showToast(blockIp ? "已踢出设备并封禁其 IP" : "已踢出该设备", "info");
      await refreshAdminOverview();
    } catch (_) {
      showToast("操作失败", "error");
    }
  }

  async function unblockIp(ip) {
    try {
      const resp = await fetch("/api/admin/unblock", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ip })
      });
      if (!resp.ok) return;
      showToast(`已解封 ${ip}`, "info");
      await refreshAdminOverview();
    } catch (_) {
      showToast("解封失败", "error");
    }
  }

  // ==================== WebRTC 局域网 P2P 音视频与屏幕共享 ====================
  async function startCall(mode) {
    if (state.activeRoom === PUBLIC_ROOM) {
      showToast("请先在左侧选择一位联系人进入私聊后发起通话", "info");
      return;
    }
    if (state.rtc.callId) {
      showToast("当前正在通话中", "info");
      return;
    }

    const featureName = mode === "screen" ? "屏幕共享" : mode === "video" ? "视频通话" : "语音通话";
    if (!ensureSecureMediaContext(featureName)) return;

    const target = state.users.find((u) => u.userId === state.activeRoom);
    if (!target || !target.isOnline) {
      showToast("对方当前不在线，无法发起通话", "error");
      return;
    }

    try {
      const stream = await acquireRtcStream(mode);
      const callId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      state.rtc.callId = callId;
      state.rtc.peerId = target.userId;
      state.rtc.peerName = target.displayName;
      state.rtc.mode = mode;
      state.rtc.isCaller = true;
      state.rtc.localStream = stream;
      state.rtc.micEnabled = true;
      state.rtc.camEnabled = mode === "video";
      state.rtc.screenSharing = mode === "screen";

      openCallStage(target.displayName, `正在呼叫 (${featureName})...`);
      await connection.invoke("InviteCall", callId, target.userId, mode);
    } catch (err) {
      cleanupRtcSession(false);
      showToast("发起通话失败：" + extractHubError(err), "error");
    }
  }

  async function acquireRtcStream(mode) {
    if (mode === "screen") {
      if (!navigator.mediaDevices.getDisplayMedia) {
        throw new Error("当前浏览器不支持屏幕共享");
      }
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      try {
        const audio = await navigator.mediaDevices.getUserMedia({ audio: true });
        audio.getAudioTracks().forEach((t) => screen.addTrack(t));
      } catch (_) {
        // 即使无麦克风也允许纯屏幕共享
      }
      return screen;
    }
    if (mode === "video") {
      return await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
    }
    return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  }

  function handleIncomingCallInvite(invite) {
    if (!invite || !invite.callId) return;
    if (state.rtc.callId || state.rtc.pendingInvite) {
      connection.invoke("RespondCall", invite.callId, invite.callerId, false, "对方正忙").catch(() => {});
      return;
    }

    state.rtc.pendingInvite = invite;
    const modeLabel = invite.mode === "screen" ? "屏幕共享" : invite.mode === "video" ? "视频通话" : "语音通话";
    els.incomingCallTitle.textContent = `${invite.callerName} 发起${modeLabel}`;
    els.incomingCallDesc.textContent = "局域网点对点直连，是否接听？";
    els.incomingCallModal.classList.add("open");
    playNotificationSound();
  }

  async function rejectIncomingCall() {
    const invite = state.rtc.pendingInvite;
    state.rtc.pendingInvite = null;
    els.incomingCallModal.classList.remove("open");
    if (invite) {
      await connection.invoke("RespondCall", invite.callId, invite.callerId, false, "对方已拒绝").catch(() => {});
    }
  }

  async function acceptIncomingCall() {
    const invite = state.rtc.pendingInvite;
    state.rtc.pendingInvite = null;
    els.incomingCallModal.classList.remove("open");
    if (!invite) return;

    const featureName = invite.mode === "screen" ? "屏幕共享" : invite.mode === "video" ? "视频通话" : "语音通话";
    if (!ensureSecureMediaContext(featureName)) {
      await connection.invoke("RespondCall", invite.callId, invite.callerId, false, "对方浏览器不支持安全媒体环境").catch(() => {});
      return;
    }

    try {
      // 接听屏幕共享方默认只开启麦克风（可选），接收对方屏幕画面
      const localMode = invite.mode === "screen" ? "audio" : invite.mode;
      let stream = null;
      try {
        stream = await acquireRtcStream(localMode);
      } catch (_) {
        stream = new MediaStream();
      }

      state.rtc.callId = invite.callId;
      state.rtc.peerId = invite.callerId;
      state.rtc.peerName = invite.callerName;
      state.rtc.mode = invite.mode;
      state.rtc.isCaller = false;
      state.rtc.localStream = stream;
      state.rtc.micEnabled = stream.getAudioTracks().length > 0;
      state.rtc.camEnabled = invite.mode === "video" && stream.getVideoTracks().length > 0;
      state.rtc.screenSharing = false;

      openCallStage(invite.callerName, "正在建立 P2P 连接...");
      createPeerConnection();
      await connection.invoke("RespondCall", invite.callId, invite.callerId, true, null);
    } catch (err) {
      cleanupRtcSession(false);
      showToast("接听通话失败：" + (err?.message || "未知错误"), "error");
    }
  }

  async function handleRtcCallResponse(resp) {
    if (!resp || resp.callId !== state.rtc.callId) return;
    if (!resp.accepted) {
      showToast(resp.reason || "对方未接听", "info");
      cleanupRtcSession(false);
      return;
    }

    els.callStageStatus.textContent = "对方已接听，正在协商媒体通道...";
    const pc = createPeerConnection();
    try {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await connection.invoke("SendRtcSignal", state.rtc.callId, state.rtc.peerId, "offer", JSON.stringify(offer));
    } catch (_) {
      showToast("建立媒体连接失败", "error");
      endCurrentCall("failed", true);
    }
  }

  async function handleRtcSignal(packet) {
    if (!packet || packet.callId !== state.rtc.callId) return;
    const pc = state.rtc.pc || createPeerConnection();

    try {
      const payload = JSON.parse(packet.payloadJson);
      if (packet.signalType === "offer" || packet.signalType === "renegotiate") {
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        await flushPendingIce(pc);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await connection.invoke("SendRtcSignal", state.rtc.callId, state.rtc.peerId, "answer", JSON.stringify(answer));
      } else if (packet.signalType === "answer") {
        await pc.setRemoteDescription(new RTCSessionDescription(payload));
        await flushPendingIce(pc);
      } else if (packet.signalType === "ice") {
        if (pc.remoteDescription) {
          await pc.addIceCandidate(new RTCIceCandidate(payload));
        } else {
          state.rtc.pendingIce.push(payload);
        }
      }
    } catch (err) {
      console.error("WebRTC 信令处理失败:", err);
    }
  }

  async function flushPendingIce(pc) {
    while (state.rtc.pendingIce.length > 0) {
      const cand = state.rtc.pendingIce.shift();
      try {
        await pc.addIceCandidate(new RTCIceCandidate(cand));
      } catch (_) {}
    }
  }

  function createPeerConnection() {
    if (state.rtc.pc) return state.rtc.pc;

    const pc = new RTCPeerConnection({ iceServers: [] });
    state.rtc.pc = pc;
    state.rtc.remoteStream = new MediaStream();
    els.remoteVideo.srcObject = state.rtc.remoteStream;

    if (state.rtc.localStream) {
      state.rtc.localStream.getTracks().forEach((track) => {
        pc.addTrack(track, state.rtc.localStream);
      });
    }

    pc.onicecandidate = (ev) => {
      if (ev.candidate && state.rtc.callId && state.rtc.peerId) {
        connection.invoke("SendRtcSignal", state.rtc.callId, state.rtc.peerId, "ice", JSON.stringify(ev.candidate)).catch(() => {});
      }
    };

    pc.ontrack = (ev) => {
      const stream = ev.streams?.[0];
      if (stream) {
        els.remoteVideo.srcObject = stream;
        state.rtc.remoteStream = stream;
      } else if (ev.track) {
        state.rtc.remoteStream.addTrack(ev.track);
      }
      const hasVideo = (els.remoteVideo.srcObject?.getVideoTracks?.().length || 0) > 0;
      els.audioCallPlaceholder.style.display = hasVideo ? "none" : "flex";
    };

    pc.onconnectionstatechange = () => {
      if (!state.rtc.pc) return;
      const st = pc.connectionState;
      if (st === "connected") {
        els.callStageStatus.textContent = "局域网 P2P 已接通";
        startCallTimer();
      } else if (st === "disconnected" || st === "failed") {
        els.callStageStatus.textContent = "连接已断开";
      }
    };

    return pc;
  }

  function openCallStage(peerName, statusText) {
    els.callStageTitle.textContent = `与 ${peerName} 通话`;
    els.callStageStatus.textContent = statusText;
    els.callPeerAvatar.textContent = getAvatarChar(peerName);
    els.callTimer.textContent = "00:00";
    els.audioCallPlaceholder.style.display = "flex";

    if (state.rtc.localStream && state.rtc.localStream.getVideoTracks().length > 0) {
      els.localVideo.srcObject = state.rtc.localStream;
      els.localVideo.style.display = "block";
    } else {
      els.localVideo.style.display = "none";
    }

    updateCallControlButtons();
    els.callStageModal.classList.add("open");
  }

  function updateCallControlButtons() {
    els.toggleMicBtn.classList.toggle("active", state.rtc.micEnabled);
    els.toggleMicBtn.textContent = state.rtc.micEnabled ? "麦克风开" : "已静音";
    els.toggleCamBtn.classList.toggle("active", state.rtc.camEnabled);
    els.toggleScreenBtn.classList.toggle("active", state.rtc.screenSharing);
  }

  function toggleRtcMic() {
    if (!state.rtc.localStream) return;
    state.rtc.micEnabled = !state.rtc.micEnabled;
    state.rtc.localStream.getAudioTracks().forEach((t) => {
      t.enabled = state.rtc.micEnabled;
    });
    updateCallControlButtons();
  }

  async function toggleRtcCam() {
    if (!state.rtc.pc) return;
    try {
      if (state.rtc.camEnabled) {
        state.rtc.localStream?.getVideoTracks().forEach((t) => {
          t.stop();
          state.rtc.localStream.removeTrack(t);
        });
        state.rtc.camEnabled = false;
        els.localVideo.style.display = "none";
      } else {
        const camStream = await navigator.mediaDevices.getUserMedia({ video: true });
        const videoTrack = camStream.getVideoTracks()[0];
        if (!state.rtc.localStream) state.rtc.localStream = new MediaStream();
        state.rtc.localStream.addTrack(videoTrack);

        const sender = state.rtc.pc.getSenders().find((s) => s.track?.kind === "video");
        if (sender) {
          await sender.replaceTrack(videoTrack);
        } else {
          state.rtc.pc.addTrack(videoTrack, state.rtc.localStream);
          const offer = await state.rtc.pc.createOffer();
          await state.rtc.pc.setLocalDescription(offer);
          await connection.invoke("SendRtcSignal", state.rtc.callId, state.rtc.peerId, "renegotiate", JSON.stringify(offer));
        }
        els.localVideo.srcObject = state.rtc.localStream;
        els.localVideo.style.display = "block";
        state.rtc.camEnabled = true;
        state.rtc.screenSharing = false;
      }
      updateCallControlButtons();
    } catch (_) {
      showToast("无法切换摄像头", "error");
    }
  }

  async function toggleRtcScreen() {
    if (!state.rtc.pc || !navigator.mediaDevices?.getDisplayMedia) {
      showToast("当前浏览器不支持屏幕共享", "error");
      return;
    }
    try {
      const screen = await navigator.mediaDevices.getDisplayMedia({ video: true });
      const screenTrack = screen.getVideoTracks()[0];
      if (!state.rtc.localStream) state.rtc.localStream = new MediaStream();

      const sender = state.rtc.pc.getSenders().find((s) => s.track?.kind === "video");
      if (sender) {
        await sender.replaceTrack(screenTrack);
      } else {
        state.rtc.pc.addTrack(screenTrack, state.rtc.localStream);
        const offer = await state.rtc.pc.createOffer();
        await state.rtc.pc.setLocalDescription(offer);
        await connection.invoke("SendRtcSignal", state.rtc.callId, state.rtc.peerId, "renegotiate", JSON.stringify(offer));
      }

      state.rtc.screenSharing = true;
      state.rtc.camEnabled = false;
      els.localVideo.srcObject = screen;
      els.localVideo.style.display = "block";
      updateCallControlButtons();

      screenTrack.onended = () => {
        state.rtc.screenSharing = false;
        updateCallControlButtons();
      };
    } catch (_) {
      showToast("已取消屏幕共享", "info");
    }
  }

  function startCallTimer() {
    if (state.rtc.timerInterval) return;
    state.rtc.seconds = 0;
    state.rtc.timerInterval = setInterval(() => {
      state.rtc.seconds += 1;
      els.callTimer.textContent = formatDuration(state.rtc.seconds);
    }, 1000);
  }

  function handleRemoteCallEnded(ended) {
    if (!ended) return;
    if (state.rtc.pendingInvite && state.rtc.pendingInvite.callId === ended.callId) {
      state.rtc.pendingInvite = null;
      els.incomingCallModal.classList.remove("open");
      showToast("对方已取消呼叫", "info");
      return;
    }
    if (ended.callId === state.rtc.callId) {
      showToast("通话已结束", "info");
      cleanupRtcSession(false);
    }
  }

  async function endCurrentCall(reason = "hangup", notifyPeer = true) {
    const callId = state.rtc.callId;
    const peerId = state.rtc.peerId;
    cleanupRtcSession(false);
    if (notifyPeer && callId && peerId && connection.state === signalR.HubConnectionState.Connected) {
      await connection.invoke("EndCall", callId, peerId, reason).catch(() => {});
    }
  }

  function cleanupRtcSession() {
    clearInterval(state.rtc.timerInterval);
    state.rtc.timerInterval = null;
    state.rtc.seconds = 0;
    state.rtc.pendingIce = [];
    state.rtc.pendingInvite = null;

    if (state.rtc.localStream) {
      state.rtc.localStream.getTracks().forEach((t) => t.stop());
      state.rtc.localStream = null;
    }
    if (state.rtc.screenStream) {
      state.rtc.screenStream.getTracks().forEach((t) => t.stop());
      state.rtc.screenStream = null;
    }
    if (state.rtc.pc) {
      try { state.rtc.pc.close(); } catch (_) {}
      state.rtc.pc = null;
    }

    els.remoteVideo.srcObject = null;
    els.localVideo.srcObject = null;
    els.localVideo.style.display = "none";
    els.incomingCallModal.classList.remove("open");
    els.callStageModal.classList.remove("open");

    state.rtc.callId = null;
    state.rtc.peerId = null;
    state.rtc.peerName = "";
    state.rtc.micEnabled = true;
    state.rtc.camEnabled = false;
    state.rtc.screenSharing = false;
  }

  function formatDuration(totalSeconds) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }

  // ==================== WebRTC DataChannel 零磁盘 P2P 文件直传 ====================
  const p2pTransfers = new Map();

  async function startP2pFileTransfer(file) {
    if (!file || file.size <= 0) {
      showToast("请选择有效文件", "error");
      return;
    }
    if (typeof RTCPeerConnection === "undefined") {
      showToast("当前浏览器不支持 WebRTC DataChannel 直传", "error");
      return;
    }
    const target = state.users.find((u) => u.userId === state.activeRoom);
    if (!target || !target.isOnline) {
      showToast("对方当前不在线，无法发起 P2P 直传", "error");
      return;
    }

    const transferId = `p2p_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    p2pTransfers.set(transferId, {
      id: transferId,
      role: "sender",
      peerId: target.userId,
      file,
      pc: null,
      dc: null,
      pendingIce: []
    });

    try {
      showToast(`已向「${target.displayName}」发起 P2P 零磁盘直传请求...`, "info");
      await connection.invoke("InviteP2pFile", transferId, target.userId, file.name, file.size);
    } catch (err) {
      p2pTransfers.delete(transferId);
      showToast("发起 P2P 直传失败：" + extractHubError(err), "error");
    }
  }

  async function handleP2pFileInvite(invite) {
    if (!invite || !invite.transferId) return;
    const accepted = window.confirm(
      `${invite.callerName} 想通过局域网 P2P 零磁盘直传发送文件：\n「${invite.fileName}」(${formatFileSize(invite.fileSize)})\n\n是否接收？`
    );

    if (!accepted) {
      await connection.invoke("RespondP2pFile", invite.transferId, invite.callerId, false, "对方已拒绝").catch(() => {});
      return;
    }

    const pc = new RTCPeerConnection({ iceServers: [] });
    const ctx = {
      id: invite.transferId,
      role: "receiver",
      peerId: invite.callerId,
      fileName: invite.fileName,
      fileSize: invite.fileSize,
      pc,
      chunks: [],
      receivedBytes: 0,
      pendingIce: []
    };
    p2pTransfers.set(invite.transferId, ctx);

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        connection.invoke("SendRtcSignal", invite.transferId, invite.callerId, "ice", JSON.stringify(ev.candidate)).catch(() => {});
      }
    };

    pc.ondatachannel = (ev) => {
      const dc = ev.channel;
      dc.binaryType = "arraybuffer";
      els.uploadProgressWrap.style.display = "flex";
      els.uploadLabel.textContent = `P2P 正在接收 ${ctx.fileName}`;
      els.uploadProgressFill.style.width = "0%";
      els.uploadPercent.textContent = "0%";
      els.uploadMeta.textContent = "零磁盘直传中";

      dc.onmessage = (msgEv) => {
        if (typeof msgEv.data === "string") {
          if (msgEv.data === "__EOF__") {
            const blob = new Blob(ctx.chunks);
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = ctx.fileName;
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            setTimeout(() => URL.revokeObjectURL(url), 10000);

            els.uploadProgressWrap.style.display = "none";
            showToast(`P2P 直传接收完成：「${ctx.fileName}」`, "info");
            cleanupP2pTransfer(ctx.id);
          }
          return;
        }
        ctx.chunks.push(msgEv.data);
        ctx.receivedBytes += msgEv.data.byteLength;
        const pct = Math.min(100, Math.round((ctx.receivedBytes / Math.max(1, ctx.fileSize)) * 100));
        els.uploadProgressFill.style.width = `${pct}%`;
        els.uploadPercent.textContent = `${pct}%`;
      };
    };

    await connection.invoke("RespondP2pFile", invite.transferId, invite.callerId, true, null);
  }

  async function handleP2pFileResponse(resp) {
    if (!resp) return;
    const ctx = p2pTransfers.get(resp.transferId);
    if (!ctx || ctx.role !== "sender") return;

    if (!resp.accepted) {
      showToast(resp.reason || "对方拒绝了 P2P 直传", "info");
      cleanupP2pTransfer(ctx.id);
      return;
    }

    const pc = new RTCPeerConnection({ iceServers: [] });
    ctx.pc = pc;
    const dc = pc.createDataChannel("lanchat-file", { ordered: true });
    dc.binaryType = "arraybuffer";
    dc.bufferedAmountLowThreshold = 256 * 1024;
    ctx.dc = dc;

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        connection.invoke("SendRtcSignal", ctx.id, ctx.peerId, "ice", JSON.stringify(ev.candidate)).catch(() => {});
      }
    };

    dc.onopen = async () => {
      const chunkSize = 64 * 1024;
      let offset = 0;
      const startedAt = performance.now();
      els.uploadProgressWrap.style.display = "flex";
      els.uploadLabel.textContent = `P2P 直传 ${ctx.file.name}`;
      els.uploadMeta.textContent = "零磁盘直传中";

      try {
        while (offset < ctx.file.size) {
          if (dc.readyState !== "open") break;
          if (dc.bufferedAmount > 1024 * 1024) {
            await new Promise((r) => {
              const handler = () => {
                dc.removeEventListener("bufferedamountlow", handler);
                r();
              };
              dc.addEventListener("bufferedamountlow", handler);
            });
          }
          const slice = ctx.file.slice(offset, offset + chunkSize);
          const buf = await slice.arrayBuffer();
          dc.send(buf);
          offset += buf.byteLength;

          const pct = Math.min(100, Math.round((offset / ctx.file.size) * 100));
          els.uploadProgressFill.style.width = `${pct}%`;
          els.uploadPercent.textContent = `${pct}%`;
          const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
          els.uploadMeta.textContent = `${formatFileSize(offset / elapsed)}/s · P2P直传`;
        }
        if (dc.readyState === "open") {
          dc.send("__EOF__");
          showToast(`P2P 零磁盘直传完成：「${ctx.file.name}」`, "info");
        }
      } catch (_) {
        showToast(`P2P 直传「${ctx.file.name}」中断`, "error");
      } finally {
        els.uploadProgressWrap.style.display = "none";
        setTimeout(() => cleanupP2pTransfer(ctx.id), 1500);
      }
    };

    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await connection.invoke("SendRtcSignal", ctx.id, ctx.peerId, "offer", JSON.stringify(offer));
  }

  async function handleP2pFileSignal(packet) {
    const ctx = p2pTransfers.get(packet.callId);
    if (!ctx || !ctx.pc) return;
    try {
      const payload = JSON.parse(packet.payloadJson);
      if (packet.signalType === "offer") {
        await ctx.pc.setRemoteDescription(new RTCSessionDescription(payload));
        while (ctx.pendingIce.length > 0) {
          await ctx.pc.addIceCandidate(new RTCIceCandidate(ctx.pendingIce.shift())).catch(() => {});
        }
        const answer = await ctx.pc.createAnswer();
        await ctx.pc.setLocalDescription(answer);
        await connection.invoke("SendRtcSignal", ctx.id, ctx.peerId, "answer", JSON.stringify(answer));
      } else if (packet.signalType === "answer") {
        await ctx.pc.setRemoteDescription(new RTCSessionDescription(payload));
        while (ctx.pendingIce.length > 0) {
          await ctx.pc.addIceCandidate(new RTCIceCandidate(ctx.pendingIce.shift())).catch(() => {});
        }
      } else if (packet.signalType === "ice") {
        if (ctx.pc.remoteDescription) {
          await ctx.pc.addIceCandidate(new RTCIceCandidate(payload));
        } else {
          ctx.pendingIce.push(payload);
        }
      }
    } catch (err) {
      console.error("P2P 文件信令异常:", err);
    }
  }

  function cleanupP2pTransfer(transferId) {
    const ctx = p2pTransfers.get(transferId);
    if (!ctx) return;
    try { ctx.dc?.close(); } catch (_) {}
    try { ctx.pc?.close(); } catch (_) {}
    p2pTransfers.delete(transferId);
  }

  bootstrap();
})();
