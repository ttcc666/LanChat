import { ICONS } from "./icons.js";
import { escapeHtml, copyTextSafe, isMobileScreen, extractHubError } from "./utils.js";
import { PUBLIC_ROOM, STORAGE_NICKNAME, STORAGE_SOUND, state, els, connection } from "./state.js";
import {
  updateHostUi,
  closeMobileSidebar,
  setConnectionStatus,
  autoResizeInput,
  scrollToBottom,
  isNearBottom,
  updateScrollBottomButton,
  showToast,
  summarizeMessage,
  clearReplyTarget,
  msgMatchesFilter,
  updateSearchCount,
  resetSearchFilters,
  stepLightbox,
  updateSoundToggleUi,
  playNotificationSound,
  toggleBatchMode,
  renderSelfCard,
  renderRoomList,
  renderChatHeader,
  renderMessages,
  appendSingleMessageToDom,
  applyUploadsCleared
} from "./ui.js";
import { ensureAuthenticated, showAuthLock, submitPinLogin, checkAuthStillValid } from "./auth.js";
import { uploadFiles, collectDroppedFiles, downloadSelectedAsZip, cancelActiveHttpUpload } from "./upload.js";
import { startVoiceRecording, stopVoiceRecording } from "./voice.js";
import {
  startCall,
  handleIncomingCallInvite,
  rejectIncomingCall,
  acceptIncomingCall,
  handleRtcCallResponse,
  handleRtcSignal,
  handleRemoteCallEnded,
  endCurrentCall,
  cleanupRtcSession,
  toggleRtcMic,
  toggleRtcCam,
  toggleRtcScreen
} from "./rtc.js";
import {
  startP2pFileTransfer,
  handleP2pFileInvite,
  acceptIncomingP2pFile,
  rejectIncomingP2pFile,
  handleP2pFileResponse,
  handleP2pFileSignal,
  handleP2pFileCancelled,
  cancelActiveP2pTransfers
} from "./p2p.js";
import { openAdminModal, rotateHostPin, clearHostUploads } from "./admin.js";

// ==================== SignalR 事件监听 ====================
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

connection.on("UploadsCleared", () => {
  applyUploadsCleared();
  showToast("主机管理员已清空临时文件", "info");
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

connection.on("P2pFileCancelled", (info) => {
  handleP2pFileCancelled(info);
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

function scheduleReconnect() {
  if (state.reconnectTimer || state.manualLogout || state.isConnecting) return;
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectSignalR();
  }, 3000);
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
    target.storedFileName = null;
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
  } catch (_) {
    els.qrBox.textContent = "二维码获取失败";
  }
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
    showToast("修改昵称失败：" + extractHubError(e), "error");
  }
}

async function handleForceDisconnected(reason) {
  state.manualLogout = true;
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  cancelActiveHttpUpload();
  stopVoiceRecording(false);
  cleanupRtcSession();
  await cancelActiveP2pTransfers(false);

  try { await fetch("/api/auth/logout", { method: "POST" }); } catch (_) {}
  try { await connection.stop(); } catch (_) {}

  state.userId = "";
  state.self = null;
  state.users = [];
  renderRoomList();
  renderChatHeader();
  showAuthLock(reason || "您已被主机管理员移出当前会话");
}

async function handleLogout() {
  state.manualLogout = true;
  clearTimeout(state.reconnectTimer);
  state.reconnectTimer = null;
  clearTimeout(state.typingTimer);
  state.typingTimer = null;

  cancelActiveHttpUpload();
  stopVoiceRecording(false);
  cleanupRtcSession();
  await cancelActiveP2pTransfers(true);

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

  els.attachBtn.addEventListener("click", () => els.fileInput.click());
  els.fileInput.addEventListener("change", () => {
    if (els.fileInput.files.length > 0) {
      uploadFiles(els.fileInput.files);
      els.fileInput.value = "";
    }
  });

  els.cameraBtn.addEventListener("click", () => els.cameraInput.click());
  els.cameraInput.addEventListener("change", () => {
    if (els.cameraInput.files.length > 0) {
      uploadFiles(els.cameraInput.files);
      els.cameraInput.value = "";
    }
  });

  els.voiceBtn.addEventListener("click", startVoiceRecording);
  els.cancelVoiceBtn.addEventListener("click", () => stopVoiceRecording(false));
  els.sendVoiceBtn.addEventListener("click", () => stopVoiceRecording(true));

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

  els.mobileMenuBtn.addEventListener("click", () => {
    els.sidebar.classList.add("open");
    els.sidebarBackdrop.classList.add("open");
  });
  els.sidebarBackdrop.addEventListener("click", closeMobileSidebar);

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

  els.cancelUploadBtn.addEventListener("click", cancelActiveHttpUpload);
  els.cancelP2pBtn.addEventListener("click", () => cancelActiveP2pTransfers(true));

  els.batchSelectBtn.addEventListener("click", () => toggleBatchMode(!state.batchMode));
  els.batchCancelBtn.addEventListener("click", () => toggleBatchMode(false));
  els.batchDownloadBtn.addEventListener("click", downloadSelectedAsZip);

  els.adminBtn.addEventListener("click", openAdminModal);
  els.closeAdminBtn.addEventListener("click", () => els.adminModal.classList.remove("open"));
  els.adminModal.addEventListener("click", (e) => {
    if (e.target === els.adminModal) els.adminModal.classList.remove("open");
  });
  els.adminRotatePinBtn.addEventListener("click", rotateHostPin);
  els.adminClearUploadsBtn.addEventListener("click", clearHostUploads);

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
  els.acceptP2pBtn.addEventListener("click", acceptIncomingP2pFile);
  els.rejectP2pBtn.addEventListener("click", rejectIncomingP2pFile);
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

  els.copyUrlBtn.addEventListener("click", async () => {
    const text = els.lanUrlInput.value;
    const ok = await copyTextSafe(text);
    els.copyUrlBtn.textContent = ok ? "已复制" : "请手动复制";
    setTimeout(() => (els.copyUrlBtn.textContent = "复制"), 1800);
  });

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

  els.soundToggleBtn.addEventListener("click", () => {
    state.soundEnabled = !state.soundEnabled;
    localStorage.setItem(STORAGE_SOUND, state.soundEnabled ? "true" : "false");
    updateSoundToggleUi();
    if (state.soundEnabled) {
      playNotificationSound();
    }
    showToast(state.soundEnabled ? "已开启新消息提示音" : "已静音新消息提示音", "info");
  });

  els.cancelReplyBtn.addEventListener("click", clearReplyTarget);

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

  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState === "visible" &&
        !state.manualLogout &&
        !els.authOverlay.classList.contains("open") &&
        connection.state === signalR.HubConnectionState.Disconnected) {
      await connectSignalR();
    }
  });
}

async function bootstrap() {
  updateSoundToggleUi();
  bindEvents();
  const authed = await ensureAuthenticated();
  if (!authed) {
    return;
  }
  await connectSignalR();
}

bootstrap();
