import { escapeHtml, formatFileSize } from "./utils.js";
import { state, els } from "./state.js";
import { showToast, applyUploadsCleared } from "./ui.js";

export async function openAdminModal() {
  if (!state.isHost) return;
  els.adminModal.classList.add("open");
  await refreshAdminOverview();
}

export async function refreshAdminOverview() {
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

export async function rotateHostPin() {
  try {
    const resp = await fetch("/api/admin/rotate-pin", { method: "POST" });
    if (!resp.ok) return;
    const data = await resp.json();
    els.adminPinText.textContent = data.pin;
    showToast(`入场口令已更新为 ${data.pin}，旧访客需重新验证`, "info");
    await refreshAdminOverview();
  } catch (_) {
    showToast("刷新口令失败", "error");
  }
}

export async function clearHostUploads() {
  try {
    const resp = await fetch("/api/admin/clear-uploads", { method: "POST" });
    if (!resp.ok) return;
    const data = await resp.json();
    applyUploadsCleared();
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
