import { formatDuration } from "./utils.js";
import { state, els } from "./state.js";
import { showToast } from "./ui.js";
import { uploadFiles } from "./upload.js";

export function ensureSecureMediaContext(featureName) {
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

export async function startVoiceRecording() {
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

export function stopVoiceRecording(shouldSend) {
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
