import { formatFileSize, extractHubError } from "./utils.js";
import { state, els, connection } from "./state.js";
import { showToast, playNotificationSound } from "./ui.js";

const MAX_IN_MEMORY_P2P_BYTES = 256 * 1024 * 1024; // 非流式磁盘写盘环境下限制 256 MB 防止 OOM
const p2pTransfers = new Map();
let pendingP2pInvite = null;

function supportsStreamingSave() {
  return typeof window.showSaveFilePicker === "function" && window.isSecureContext;
}

function showP2pProgress(label, meta, pct) {
  els.p2pProgressWrap.style.display = "flex";
  els.p2pLabel.textContent = label;
  els.p2pMeta.textContent = meta;
  els.p2pProgressFill.style.width = `${pct}%`;
  els.p2pPercent.textContent = `${pct}%`;
}

function hideP2pProgress() {
  els.p2pProgressWrap.style.display = "none";
  els.p2pMeta.textContent = "";
  els.p2pProgressFill.style.width = "0%";
  els.p2pPercent.textContent = "0%";
}

export async function startP2pFileTransfer(file) {
  if (!file || file.size <= 0) {
    showToast("请选择有效文件", "error");
    return;
  }
  if (typeof RTCPeerConnection === "undefined") {
    showToast("当前浏览器不支持 WebRTC DataChannel 直传", "error");
    return;
  }
  if (p2pTransfers.size > 0) {
    showToast("当前已有正在进行的 P2P 直传，请等待完成或先取消", "info");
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
    cancelled: false,
    pendingIce: []
  });

  showP2pProgress(`等待对方接收 ${file.name}`, "P2P 请求已发送", 0);

  try {
    showToast(`已向「${target.displayName}」发起 P2P 零磁盘直传请求...`, "info");
    await connection.invoke("InviteP2pFile", transferId, target.userId, file.name, file.size);
  } catch (err) {
    cleanupP2pTransfer(transferId);
    hideP2pProgress();
    showToast("发起 P2P 直传失败：" + extractHubError(err), "error");
  }
}

export function handleP2pFileInvite(invite) {
  if (!invite || !invite.transferId) return;
  if (pendingP2pInvite || p2pTransfers.size > 0) {
    connection.invoke("RespondP2pFile", invite.transferId, invite.callerId, false, "对方正在处理其他 P2P 文件传输").catch(() => {});
    return;
  }

  pendingP2pInvite = invite;
  const canStream = supportsStreamingSave();
  const tooLargeForMemory = !canStream && invite.fileSize > MAX_IN_MEMORY_P2P_BYTES;

  els.incomingP2pTitle.textContent = `${invite.callerName} 请求 P2P 直传文件`;
  els.incomingP2pDesc.textContent = `「${invite.fileName}」(${formatFileSize(invite.fileSize)})`;

  if (tooLargeForMemory) {
    els.incomingP2pHint.textContent = "当前环境不支持流式写入磁盘，文件超过 256 MB 内存安全上限，请拒绝并改用常规分片上传。";
    els.acceptP2pBtn.disabled = true;
    els.acceptP2pBtn.textContent = "超出内存上限";
  } else if (canStream) {
    els.incomingP2pHint.textContent = "支持流式直写本地磁盘，大文件零内存堆积。";
    els.acceptP2pBtn.disabled = false;
    els.acceptP2pBtn.textContent = "选择位置并接收";
  } else {
    els.incomingP2pHint.textContent = "文件不经过主机磁盘，接收后自动触发浏览器下载。";
    els.acceptP2pBtn.disabled = false;
    els.acceptP2pBtn.textContent = "接收";
  }

  els.incomingP2pModal.classList.add("open");
  playNotificationSound();
}

export async function rejectIncomingP2pFile() {
  const invite = pendingP2pInvite;
  pendingP2pInvite = null;
  els.incomingP2pModal.classList.remove("open");
  if (invite) {
    await connection.invoke("RespondP2pFile", invite.transferId, invite.callerId, false, "对方已拒绝").catch(() => {});
  }
}

export async function acceptIncomingP2pFile() {
  const invite = pendingP2pInvite;
  if (!invite) return;

  const canStream = supportsStreamingSave();
  if (!canStream && invite.fileSize > MAX_IN_MEMORY_P2P_BYTES) {
    showToast("文件超过浏览器内存安全上限，无法在当前环境接收", "error");
    return;
  }

  let writable = null;
  if (canStream) {
    try {
      const fileHandle = await window.showSaveFilePicker({
        suggestedName: invite.fileName || "lanchat_file"
      });
      writable = await fileHandle.createWritable();
    } catch (err) {
      if (err?.name === "AbortError") {
        showToast("已取消选择保存位置，可重试或点击拒绝", "info");
        return;
      }
      // 某些环境不支持或报错时若文件在安全上限内可退回内存下载
      if (invite.fileSize > MAX_IN_MEMORY_P2P_BYTES) {
        showToast("创建本地写入流失败，无法接收大文件", "error");
        return;
      }
      writable = null;
    }
  }

  pendingP2pInvite = null;
  els.incomingP2pModal.classList.remove("open");

  const pc = new RTCPeerConnection({ iceServers: [] });
  const ctx = {
    id: invite.transferId,
    role: "receiver",
    peerId: invite.callerId,
    fileName: invite.fileName,
    fileSize: invite.fileSize,
    pc,
    dc: null,
    writable,
    writeQueue: Promise.resolve(),
    chunks: [],
    receivedBytes: 0,
    cancelled: false,
    pendingIce: []
  };
  p2pTransfers.set(invite.transferId, ctx);

  pc.onicecandidate = (ev) => {
    if (ev.candidate && !ctx.cancelled) {
      connection.invoke("SendRtcSignal", invite.transferId, invite.callerId, "ice", JSON.stringify(ev.candidate)).catch(() => {});
    }
  };

  pc.ondatachannel = (ev) => {
    const dc = ev.channel;
    ctx.dc = dc;
    dc.binaryType = "arraybuffer";
    const startedAt = performance.now();
    showP2pProgress(
      `P2P 正在接收 ${ctx.fileName}`,
      ctx.writable ? "流式直写本地磁盘" : "零磁盘直传中",
      0
    );

    dc.onmessage = async (msgEv) => {
      if (ctx.cancelled) return;

      if (typeof msgEv.data === "string") {
        if (msgEv.data === "__ABORT__") {
          ctx.cancelled = true;
          await abortWritable(ctx);
          hideP2pProgress();
          showToast(`对方已取消 P2P 传输「${ctx.fileName}」`, "info");
          cleanupP2pTransfer(ctx.id);
          return;
        }
        if (msgEv.data === "__EOF__") {
          try {
            if (ctx.writable) {
              await ctx.writeQueue;
              await ctx.writable.close();
              ctx.writable = null;
              showToast(`P2P 直传已保存至本地：「${ctx.fileName}」`, "info");
            } else {
              const blob = new Blob(ctx.chunks);
              ctx.chunks = [];
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = ctx.fileName;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(() => URL.revokeObjectURL(url), 10000);
              showToast(`P2P 直传接收完成：「${ctx.fileName}」`, "info");
            }
          } catch (_) {
            await abortWritable(ctx);
            showToast(`保存 P2P 文件「${ctx.fileName}」失败`, "error");
          } finally {
            hideP2pProgress();
            cleanupP2pTransfer(ctx.id);
          }
        }
        return;
      }

      const chunkSize = msgEv.data.byteLength ?? msgEv.data.size ?? 0;
      if (ctx.writable) {
        const dataView = msgEv.data instanceof ArrayBuffer
          ? new Uint8Array(msgEv.data)
          : msgEv.data;
        ctx.writeQueue = ctx.writeQueue
          .then(() => {
            if (ctx.cancelled || !ctx.writable) return;
            return ctx.writable.write(dataView);
          })
          .catch(async () => {
            if (ctx.cancelled) return;
            ctx.cancelled = true;
            await abortWritable(ctx);
            hideP2pProgress();
            showToast(`写入本地文件「${ctx.fileName}」失败`, "error");
            await connection.invoke("CancelP2pFile", ctx.id, ctx.peerId, "接收端写盘失败").catch(() => {});
            cleanupP2pTransfer(ctx.id);
          });
      } else {
        if (ctx.receivedBytes + chunkSize > MAX_IN_MEMORY_P2P_BYTES) {
          ctx.cancelled = true;
          hideP2pProgress();
          showToast("接收数据超出内存上限，已中止传输", "error");
          await connection.invoke("CancelP2pFile", ctx.id, ctx.peerId, "接收端内存达到安全上限").catch(() => {});
          cleanupP2pTransfer(ctx.id);
          return;
        }
        ctx.chunks.push(msgEv.data);
      }

      ctx.receivedBytes += chunkSize;
      const pct = Math.min(100, Math.round((ctx.receivedBytes / Math.max(1, ctx.fileSize)) * 100));
      const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
      const speedText = `${formatFileSize(ctx.receivedBytes / elapsed)}/s`;
      showP2pProgress(
        `P2P 正在接收 ${ctx.fileName}`,
        `${speedText} · ${ctx.writable ? "流式写盘" : "内存直传"}`,
        pct
      );
    };
  };

  await connection.invoke("RespondP2pFile", invite.transferId, invite.callerId, true, null);
}

export async function handleP2pFileResponse(resp) {
  if (!resp) return;
  const ctx = p2pTransfers.get(resp.transferId);
  if (!ctx || ctx.role !== "sender" || ctx.cancelled) return;

  if (!resp.accepted) {
    showToast(resp.reason || "对方拒绝了 P2P 直传", "info");
    hideP2pProgress();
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
    if (ev.candidate && !ctx.cancelled) {
      connection.invoke("SendRtcSignal", ctx.id, ctx.peerId, "ice", JSON.stringify(ev.candidate)).catch(() => {});
    }
  };

  dc.onmessage = (ev) => {
    if (typeof ev.data === "string" && ev.data === "__ABORT__") {
      ctx.cancelled = true;
      hideP2pProgress();
      showToast(`对方已取消接收「${ctx.file.name}」`, "info");
      cleanupP2pTransfer(ctx.id);
    }
  };

  dc.onopen = async () => {
    const chunkSize = 64 * 1024;
    let offset = 0;
    const startedAt = performance.now();
    showP2pProgress(`P2P 直传 ${ctx.file.name}`, "零磁盘直传中", 0);

    try {
      while (offset < ctx.file.size) {
        if (ctx.cancelled || dc.readyState !== "open") break;
        if (dc.bufferedAmount > 1024 * 1024) {
          await new Promise((r) => {
            const handler = () => {
              dc.removeEventListener("bufferedamountlow", handler);
              r();
            };
            dc.addEventListener("bufferedamountlow", handler);
          });
        }
        if (ctx.cancelled || dc.readyState !== "open") break;
        const slice = ctx.file.slice(offset, offset + chunkSize);
        const buf = await slice.arrayBuffer();
        dc.send(buf);
        offset += buf.byteLength;

        const pct = Math.min(100, Math.round((offset / ctx.file.size) * 100));
        const elapsed = Math.max(0.1, (performance.now() - startedAt) / 1000);
        showP2pProgress(`P2P 直传 ${ctx.file.name}`, `${formatFileSize(offset / elapsed)}/s · P2P直传`, pct);
      }

      if (!ctx.cancelled && dc.readyState === "open") {
        dc.send("__EOF__");
        showToast(`P2P 零磁盘直传完成：「${ctx.file.name}」`, "info");
      }
    } catch (_) {
      if (!ctx.cancelled) {
        showToast(`P2P 直传「${ctx.file.name}」中断`, "error");
      }
    } finally {
      hideP2pProgress();
      setTimeout(() => cleanupP2pTransfer(ctx.id), 1500);
    }
  };

  const offer = await pc.createOffer();
  await pc.setLocalDescription(offer);
  await connection.invoke("SendRtcSignal", ctx.id, ctx.peerId, "offer", JSON.stringify(offer));
}

export async function handleP2pFileSignal(packet) {
  const ctx = p2pTransfers.get(packet.callId);
  if (!ctx || !ctx.pc || ctx.cancelled) return;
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

export async function handleP2pFileCancelled(info) {
  if (!info?.transferId) return;
  if (pendingP2pInvite && pendingP2pInvite.transferId === info.transferId) {
    pendingP2pInvite = null;
    els.incomingP2pModal.classList.remove("open");
    showToast(info.reason || "对方已取消 P2P 文件传输", "info");
    return;
  }

  const ctx = p2pTransfers.get(info.transferId);
  if (!ctx) return;
  ctx.cancelled = true;
  await abortWritable(ctx);
  hideP2pProgress();
  cleanupP2pTransfer(ctx.id);
  showToast(info.reason || "对方已取消 P2P 文件传输", "info");
}

export async function cancelActiveP2pTransfers(notifyPeer = true) {
  if (pendingP2pInvite) {
    const inv = pendingP2pInvite;
    pendingP2pInvite = null;
    els.incomingP2pModal.classList.remove("open");
    if (notifyPeer && connection.state === signalR.HubConnectionState.Connected) {
      await connection.invoke("RespondP2pFile", inv.transferId, inv.callerId, false, "对方已取消").catch(() => {});
    }
  }

  const items = Array.from(p2pTransfers.values());
  for (const ctx of items) {
    ctx.cancelled = true;
    if (notifyPeer) {
      try {
        if (ctx.dc && ctx.dc.readyState === "open") {
          ctx.dc.send("__ABORT__");
        }
      } catch (_) {}
      if (connection.state === signalR.HubConnectionState.Connected) {
        await connection.invoke("CancelP2pFile", ctx.id, ctx.peerId, "对方已取消 P2P 传输").catch(() => {});
      }
    }
    await abortWritable(ctx);
    cleanupP2pTransfer(ctx.id);
  }

  hideP2pProgress();
  if (notifyPeer && items.length > 0) {
    showToast("已取消 P2P 零磁盘直传", "info");
  }
}

async function abortWritable(ctx) {
  if (!ctx?.writable) return;
  const w = ctx.writable;
  ctx.writable = null;
  try {
    await w.abort();
  } catch (_) {}
}

function cleanupP2pTransfer(transferId) {
  const ctx = p2pTransfers.get(transferId);
  if (!ctx) return;
  ctx.chunks = [];
  try { ctx.dc?.close(); } catch (_) {}
  try { ctx.pc?.close(); } catch (_) {}
  p2pTransfers.delete(transferId);
}
