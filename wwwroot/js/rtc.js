import { formatDuration, extractHubError, getAvatarChar } from "./utils.js";
import { PUBLIC_ROOM, state, els, connection } from "./state.js";
import { showToast, playNotificationSound } from "./ui.js";
import { ensureSecureMediaContext } from "./voice.js";

export async function startCall(mode) {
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
    cleanupRtcSession();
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
    } catch (_) {}
    return screen;
  }
  if (mode === "video") {
    return await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
  }
  return await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
}

export function handleIncomingCallInvite(invite) {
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

export async function rejectIncomingCall() {
  const invite = state.rtc.pendingInvite;
  state.rtc.pendingInvite = null;
  els.incomingCallModal.classList.remove("open");
  if (invite) {
    await connection.invoke("RespondCall", invite.callId, invite.callerId, false, "对方已拒绝").catch(() => {});
  }
}

export async function acceptIncomingCall() {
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
    cleanupRtcSession();
    showToast("接听通话失败：" + (err?.message || "未知错误"), "error");
  }
}

export async function handleRtcCallResponse(resp) {
  if (!resp || resp.callId !== state.rtc.callId) return;
  if (!resp.accepted) {
    showToast(resp.reason || "对方未接听", "info");
    cleanupRtcSession();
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

export async function handleRtcSignal(packet) {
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

export function toggleRtcMic() {
  if (!state.rtc.localStream) return;
  state.rtc.micEnabled = !state.rtc.micEnabled;
  state.rtc.localStream.getAudioTracks().forEach((t) => {
    t.enabled = state.rtc.micEnabled;
  });
  updateCallControlButtons();
}

export async function toggleRtcCam() {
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

export async function toggleRtcScreen() {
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

export function handleRemoteCallEnded(ended) {
  if (!ended) return;
  if (state.rtc.pendingInvite && state.rtc.pendingInvite.callId === ended.callId) {
    state.rtc.pendingInvite = null;
    els.incomingCallModal.classList.remove("open");
    showToast("对方已取消呼叫", "info");
    return;
  }
  if (ended.callId === state.rtc.callId) {
    showToast("通话已结束", "info");
    cleanupRtcSession();
  }
}

export async function endCurrentCall(reason = "hangup", notifyPeer = true) {
  const callId = state.rtc.callId;
  const peerId = state.rtc.peerId;
  cleanupRtcSession();
  if (notifyPeer && callId && peerId && connection.state === signalR.HubConnectionState.Connected) {
    await connection.invoke("EndCall", callId, peerId, reason).catch(() => {});
  }
}

export function cleanupRtcSession() {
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
