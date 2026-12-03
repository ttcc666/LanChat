import { state, els } from "./state.js";
import { updateHostUi } from "./ui.js";

export function showAuthLock(msg) {
  els.authError.textContent = msg || "";
  els.authOverlay.classList.add("open");
  setTimeout(() => els.pinInput.focus(), 60);
}

export async function submitPinLogin(pin, silent = false) {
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

export async function ensureAuthenticated() {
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

export async function checkAuthStillValid() {
  try {
    const resp = await fetch("/api/auth/status");
    if (!resp.ok) return false;
    const data = await resp.json();
    return Boolean(data.authenticated && data.userId);
  } catch (_) {
    return true;
  }
}
