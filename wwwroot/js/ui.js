import { ICONS } from "./icons.js";
import {
  escapeHtml,
  formatMessageContent,
  formatTime,
  formatFileSize,
  extractHubError,
  copyTextSafe,
  getAvatarChar
} from "./utils.js";
import { PUBLIC_ROOM, state, els, connection } from "./state.js";

export function updateHostUi() {
  if (els.adminBtn) {
    els.adminBtn.style.display = state.isHost ? "inline-flex" : "none";
  }
}

export function closeMobileSidebar() {
  els.sidebar.classList.remove("open");
  els.sidebarBackdrop.classList.remove("open");
}

export function setConnectionStatus(mode, text) {
  els.connPill.className = "conn-pill";
  if (mode === "reconnecting") els.connPill.classList.add("reconnecting");
  else if (mode === "disconnected") els.connPill.classList.add("disconnected");
  els.connText.textContent = text;
}

export function autoResizeInput() {
  els.msgInput.style.height = "auto";
  const maxH = 128;
  const nextH = Math.min(els.msgInput.scrollHeight, maxH);
  els.msgInput.style.height = nextH + "px";
  els.msgInput.style.overflowY = els.msgInput.scrollHeight > maxH ? "auto" : "hidden";
}

export function scrollToBottom() {
  requestAnimationFrame(() => {
    els.messageList.scrollTop = els.messageList.scrollHeight;
  });
}

export function isNearBottom() {
  const el = els.messageList;
  return el.scrollHeight - el.scrollTop - el.clientHeight < 90;
}

export function updateScrollBottomButton() {
  const show = !isNearBottom() && els.messageList.scrollHeight > els.messageList.clientHeight + 80;
  els.scrollBottomBtn.classList.toggle("visible", show);
  if (state.pendingBottomCount > 0) {
    els.scrollBottomText.textContent = `${state.pendingBottomCount} 条新消息`;
  } else {
    els.scrollBottomText.textContent = "回到底部";
  }
}

export function showToast(message, type = "info") {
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

export function summarizeMessage(msg) {
  if (!msg) return "";
  if (msg.isRecalled || msg.type === "system") return msg.content;
  const prefix = msg.senderId === state.userId ? "我: " : `${msg.senderName}: `;
  if (msg.isFileCleared) return `${prefix}[文件已清理] ${msg.fileName || ""}`;
  if (msg.type === "image") return `${prefix}[图片] ${msg.fileName || ""}`;
  if (msg.type === "video") return `${prefix}[视频] ${msg.fileName || ""}`;
  if (msg.type === "audio") return `${prefix}[音频] ${msg.fileName || ""}`;
  if (msg.type === "file") return `${prefix}[文件] ${msg.fileName || ""}`;
  return `${prefix}${msg.content}`;
}

export function setReplyTarget(msg) {
  if (!msg || msg.isRecalled || msg.type === "system") return;
  let preview = msg.content || "";
  if (msg.isFileCleared) preview = `[已清理] ${msg.fileName || ""}`;
  else if (msg.type === "image") preview = `[图片] ${msg.fileName || ""}`;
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

export function clearReplyTarget() {
  state.replyTarget = null;
  els.replyBar.classList.remove("open");
  els.replyBarAuthor.textContent = "";
  els.replyBarText.textContent = "";
}

export function getActiveRoomMessages() {
  return state.activeRoom === PUBLIC_ROOM
    ? state.publicMessages
    : (state.privateMessages.get(state.activeRoom) || []);
}

export function msgMatchesFilter(msg) {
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

export function updateSearchCount(filteredLen = null) {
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

export function resetSearchFilters(rerender = true) {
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

export function jumpToMessage(messageId) {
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

export function openLightboxForMessage(messageId) {
  const images = getActiveRoomMessages().filter(
    (m) => m.type === "image" && !m.isRecalled && !m.isFileCleared && m.fileUrl
  );
  if (images.length === 0) return;

  state.galleryImages = images;
  const idx = images.findIndex((m) => m.id === messageId);
  state.galleryIndex = idx >= 0 ? idx : 0;
  renderLightboxCurrent();
  els.lightboxModal.classList.add("open");
}

export function stepLightbox(delta) {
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

export function updateSoundToggleUi() {
  els.soundToggleBtn.classList.toggle("active", state.soundEnabled);
  els.soundToggleBtn.innerHTML = state.soundEnabled ? ICONS.soundOn("icon") : ICONS.soundOff("icon");
  els.soundToggleBtn.title = state.soundEnabled ? "新消息提示音：已开启" : "新消息提示音：已静音";
}

export function playNotificationSound() {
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
  } catch (_) {}
}

export function toggleBatchMode(enabled) {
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

export function updateBatchBar() {
  const count = state.selectedFiles.size;
  els.batchCountText.textContent = `已选 ${count} 个文件`;
  els.batchDownloadBtn.disabled = count === 0;
}

export function renderSelfCard() {
  if (!state.self) return;
  els.selfAvatar.textContent = getAvatarChar(state.self.displayName);
  els.selfName.textContent = state.self.displayName;
  const isMobile = state.self.deviceType === "Mobile";
  const devIcon = isMobile ? ICONS.phone("icon icon-sm") : ICONS.laptop("icon icon-sm");
  const devLabel = isMobile ? "手机" : "电脑";
  els.selfMeta.innerHTML = `${devIcon} <span>${devLabel} · ${escapeHtml(state.self.ipAddress)}</span>`;
}

export function renderRoomList() {
  const others = state.users.filter((u) => u.userId !== state.userId);
  const onlineTotal = state.users.filter((u) => u.isOnline).length;
  els.onlineCountLabel.textContent = `${onlineTotal} 台在线`;

  let totalUnread = 0;
  for (const [, count] of state.unreadCounts) {
    totalUnread += count;
  }
  els.mobileTotalDot.style.display = totalUnread > 0 ? "block" : "none";

  const fragment = document.createDocumentFragment();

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

export function renderChatHeader() {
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

export async function switchRoom(roomKey) {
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

export function renderMessages(forceBottom) {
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

export function appendSingleMessageToDom(msg, stickBottomOnMedia = false) {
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
  if (msg.isFileCleared) {
    const fileName = escapeHtml(msg.fileName || msg.content || "文件");
    const fileSize = escapeHtml(formatFileSize(msg.fileSize || 0));
    innerBubbleHtml = `
      <div class="msg-bubble">
        ${quoteHtml}
        <div class="file-cleared-card">
          <div class="file-icon">${ICONS.file("icon icon-lg")}</div>
          <div class="file-info">
            <div class="file-name" title="${fileName}">${fileName}</div>
            <div class="file-size">${fileSize} · 文件已过期或被主机清理</div>
          </div>
        </div>
      </div>
    `;
  } else if (msg.type === "image") {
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

  const selectBoxHtml = msg.storedFileName && !msg.isFileCleared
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

export function applyUploadsCleared() {
  const markList = (list) => {
    if (!Array.isArray(list)) return;
    for (const m of list) {
      if (m && !m.isRecalled && m.storedFileName) {
        m.isFileCleared = true;
        m.storedFileName = null;
        m.fileUrl = null;
        m.downloadUrl = null;
      }
    }
  };

  markList(state.publicMessages);
  if (state.publicMessages.length > 0) {
    state.lastPreview.set(PUBLIC_ROOM, summarizeMessage(state.publicMessages[state.publicMessages.length - 1]));
  }

  for (const [roomKey, list] of state.privateMessages.entries()) {
    markList(list);
    if (list.length > 0) {
      state.lastPreview.set(roomKey, summarizeMessage(list[list.length - 1]));
    }
  }

  state.selectedFiles.clear();
  if (state.batchMode) {
    updateBatchBar();
  }
  renderMessages(isNearBottom());
  renderRoomList();
}
