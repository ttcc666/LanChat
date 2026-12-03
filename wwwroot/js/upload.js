import { formatFileSize, formatEta } from "./utils.js";
import {
  PUBLIC_ROOM,
  STORAGE_CHUNK_MAP,
  CHUNK_THRESHOLD_BYTES,
  CHUNK_SIZE_BYTES,
  state,
  els
} from "./state.js";
import { showToast, clearReplyTarget, toggleBatchMode, updateBatchBar } from "./ui.js";
import { showAuthLock } from "./auth.js";

export function cancelActiveHttpUpload() {
  state.uploadCancelled = true;
  state.uploadQueue.length = 0;
  if (state.currentUploadXhr) {
    state.currentUploadXhr.abort();
  }
  if (state.currentUploadAbortCtrl) {
    state.currentUploadAbortCtrl.abort();
  }
}

export async function uploadFiles(fileList) {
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

export async function collectDroppedFiles(dataTransfer) {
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

export async function downloadSelectedAsZip() {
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
