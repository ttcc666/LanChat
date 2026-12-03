(() => {
  "use strict";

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

  function formatEta(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "即将完成";
    const s = Math.ceil(seconds);
    if (s < 60) return `${s}s`;
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}m${rem > 0 ? rem + "s" : ""}`;
  }

  function formatDuration(totalSeconds) {
    const m = Math.floor(totalSeconds / 60);
    const s = totalSeconds % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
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

  window.LanChatUtils = {
    escapeHtml,
    linkifyText,
    formatMessageContent,
    formatTime,
    formatFileSize,
    formatEta,
    formatDuration,
    extractHubError,
    copyTextSafe,
    detectDeviceType,
    isMobileScreen,
    getAvatarChar
  };
})();
