/**
 * ============================================================================
 *  UIU UCAM COURSE EVALUATION AUTOMATOR - CONTENT SCRIPT
 *  AUTHOR & ARCHITECT : IRFAN HAIDER ABIR (iabir2230474)
 *  STUDENT ID         : 0112230474
 *  COPYRIGHT (C) 2026 IRFAN HAIDER ABIR. ALL RIGHTS RESERVED.
 * ============================================================================
 */

// Override window.alert / window.confirm ONLY while automation is active, and hook ASP.NET AJAX UpdatePanel lifecycle
(function injectPageHooks() {
  const script = document.createElement("script");
  script.textContent = `
    (function() {
      var origAlert = window.alert;
      var origConfirm = window.confirm;
      function isAutomatingNow() {
        return !!(document.documentElement && document.documentElement.getAttribute("data-ucam-automating") === "1");
      }
      window.alert = function(msg) {
        if (!isAutomatingNow()) {
          return origAlert.apply(window, arguments);
        }
        try {
          window.dispatchEvent(new CustomEvent("__ucam_page_alert__", { detail: String(msg || "") }));
        } catch (e) {}
        return true;
      };
      window.confirm = function(msg) {
        if (!isAutomatingNow()) {
          return origConfirm.apply(window, arguments);
        }
        return true;
      };
    })();
    (function hookAspNetAjax() {
      var hooked = false;
      function tryHook() {
        if (hooked) return true;
        try {
          if (window.Sys && window.Sys.WebForms && window.Sys.WebForms.PageRequestManager) {
            var prm = window.Sys.WebForms.PageRequestManager.getInstance();
            if (prm && typeof prm.add_endRequest === "function") {
              hooked = true;
              if (typeof prm.add_beginRequest === "function") {
                prm.add_beginRequest(function() {
                  window.dispatchEvent(new CustomEvent("__ucam_postback_begin__"));
                });
              }
              prm.add_endRequest(function(sender, args) {
                var errMsg = "";
                try {
                  if (args && typeof args.get_error === "function" && args.get_error()) {
                    errMsg = String(args.get_error().message || args.get_error());
                  }
                } catch (e) {}
                window.dispatchEvent(new CustomEvent("__ucam_postback_complete__", { detail: { error: errMsg } }));
              });
              return true;
            }
          }
        } catch (e) {}
        return false;
      }
      if (!tryHook()) {
        var attempts = 0;
        var timer = setInterval(function() {
          attempts++;
          if (tryHook() || attempts > 24) clearInterval(timer);
        }, 250);
      }
    })();
  `;
  (document.head || document.documentElement).appendChild(script);
  script.remove();
})();

function setPageAutomationActive(active) {
  if (!document.documentElement) return;
  if (active) {
    document.documentElement.setAttribute("data-ucam-automating", "1");
  } else {
    document.documentElement.removeAttribute("data-ucam-automating");
  }
}

function requestRuntimeCredentials() {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage({ action: "GET_LOGIN_CREDENTIALS" }, (res) => {
        if (chrome.runtime.lastError || !res) {
          resolve({ userId: "", password: "" });
        } else {
          resolve({ userId: res.userId || "", password: res.password || "" });
        }
      });
    } catch (e) {
      resolve({ userId: "", password: "" });
    }
  });
}

function clearRuntimeCredentials() {
  try {
    chrome.runtime.sendMessage({ action: "CLEAR_LOGIN_CREDENTIALS" }, () => {
      if (chrome.runtime.lastError) {
        // Ignore if service worker is inactive
      }
    });
  } catch (e) {}
  try {
    chrome.storage.local.remove(["password"]);
  } catch (e) {}
}

function isSameOriginUrl(href) {
  if (!href) return false;
  try {
    const parsed = new URL(href, window.location.href);
    return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin === window.location.origin;
  } catch (e) {
    return false;
  }
}

let lastPageAlertMessage = null;
let lastPostbackId = 0;
let lastPostbackError = "";
let isAspNetPostbackInFlight = false;
let skipRequestedCourseId = null;

window.addEventListener("__ucam_page_alert__", (e) => {
  if (e && e.detail) {
    lastPageAlertMessage = String(e.detail);
  }
});

window.addEventListener("__ucam_postback_begin__", () => {
  isAspNetPostbackInFlight = true;
  lastPostbackError = "";
});

window.addEventListener("__ucam_postback_complete__", (e) => {
  isAspNetPostbackInFlight = false;
  lastPostbackId += 1;
  lastPostbackError = (e && e.detail && e.detail.error) ? String(e.detail.error) : "";
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function appendLog(message, isError = false) {
  console.log(`[UCAM Automator] ${message}`);
  const data = await chrome.storage.local.get("logs");
  const logs = data.logs || [];
  const timestamp = new Date().toLocaleTimeString();
  const logPrefix = isError ? "❌ " : "";
  logs.push(`[${timestamp}] ${logPrefix}${message}`);
  if (logs.length > 60) logs.shift();
  await chrome.storage.local.set({ logs: logs, currentStatus: message });
}

// Floating UI Badge to show real-time progress & error alerts on UCAM portal
function showFloatingBadge(text, isError = false, progress = null, courseToSkip = null) {
  let badge = document.getElementById("ucam-automator-badge");
  if (!badge) {
    badge = document.createElement("div");
    badge.id = "ucam-automator-badge";
    document.body.appendChild(badge);
  }

  const bgGradient = isError
    ? "linear-gradient(135deg, #f43f5e 0%, #dc2626 100%)"
    : "linear-gradient(135deg, #ff6b00 0%, #f43f5e 100%)";

  const icon = isError ? "⚠️" : "⚡";

  badge.replaceChildren();

  if (progress && progress.total > 0) {
    // Rich Course Progress Pill with Mini Progress Bar
    badge.style.cssText = `
      position: fixed;
      bottom: 22px;
      right: 22px;
      background: ${bgGradient};
      color: #ffffff;
      padding: 13px 16px;
      border-radius: 16px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      box-shadow: 0 14px 32px -6px rgba(15, 23, 42, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.28);
      z-index: 999999;
      display: flex;
      flex-direction: column;
      gap: 7px;
      min-width: 300px;
      max-width: 380px;
      transition: all 0.25s ease;
      backdrop-filter: blur(10px);
    `;

    // Row 1: Header (Course X of Y & Percent Tag & Skip Button)
    const headerRow = document.createElement("div");
    headerRow.style.cssText = "display: flex; justify-content: space-between; align-items: center; width: 100%;";

    const titleSpan = document.createElement("span");
    titleSpan.style.cssText = "font-size: 13px; font-weight: 700; letter-spacing: -0.02em;";
    titleSpan.textContent = `Course ${progress.current} of ${progress.total}`;

    const rightActions = document.createElement("div");
    rightActions.style.cssText = "display: flex; align-items: center; gap: 6px;";

    const percentSpan = document.createElement("span");
    percentSpan.style.cssText = "font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; background: rgba(255, 255, 255, 0.22); padding: 2px 8px; border-radius: 999px;";
    percentSpan.textContent = `${progress.percent}%`;
    rightActions.appendChild(percentSpan);

    if (courseToSkip && courseToSkip.id) {
      const skipBtn = document.createElement("button");
      skipBtn.textContent = "Skip";
      skipBtn.title = `Skip ${courseToSkip.name} for manual review`;
      skipBtn.style.cssText = `
        background: rgba(255, 255, 255, 0.22);
        border: 1px solid rgba(255, 255, 255, 0.4);
        color: #ffffff;
        font-size: 11px;
        font-weight: 700;
        padding: 2.5px 10px;
        border-radius: 999px;
        cursor: pointer;
        transition: all 0.18s ease;
      `;
      skipBtn.addEventListener("mouseenter", () => {
        skipBtn.style.background = "rgba(255, 255, 255, 0.36)";
      });
      skipBtn.addEventListener("mouseleave", () => {
        skipBtn.style.background = "rgba(255, 255, 255, 0.22)";
      });
      skipBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        skipBtn.disabled = true;
        skipBtn.textContent = "Skipping...";
        skipRequestedCourseId = courseToSkip.id;
        const st = await chrome.storage.local.get("skippedCourses");
        const sk = st.skippedCourses || [];
        if (!sk.includes(courseToSkip.id)) sk.push(courseToSkip.id);
        await chrome.storage.local.set({ skippedCourses: sk });
        await appendLog(`⏩ Skipped course: '${courseToSkip.name}' (Marked for manual review).`);
        showFloatingBadge(`Skipped ${courseToSkip.name}...`, false);
        if (!isRunningAutomation) {
          setTimeout(safeRunAutomation, 400);
        }
      });
      rightActions.appendChild(skipBtn);
    }

    headerRow.appendChild(titleSpan);
    headerRow.appendChild(rightActions);

    // Row 2: Course Title
    const courseTitle = document.createElement("div");
    courseTitle.style.cssText = "font-size: 12px; font-weight: 600; opacity: 0.96; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 100%;";
    courseTitle.textContent = progress.courseName || text;
    courseTitle.title = progress.courseName || text;

    // Row 3: Mini Progress Bar Track & Fill
    const barTrack = document.createElement("div");
    barTrack.style.cssText = "width: 100%; height: 6px; background: rgba(255, 255, 255, 0.26); border-radius: 999px; overflow: hidden;";

    const barFill = document.createElement("div");
    barFill.style.cssText = `width: ${Math.min(100, Math.max(0, progress.percent))}%; height: 100%; background: #ffffff; border-radius: 999px; transition: width 0.35s cubic-bezier(0.4, 0, 0.2, 1);`;
    barTrack.appendChild(barFill);

    // Row 4: Sub-status action
    const statusRow = document.createElement("div");
    statusRow.style.cssText = "font-size: 11px; opacity: 0.9; display: flex; align-items: center; gap: 5px;";
    statusRow.textContent = text;

    badge.appendChild(headerRow);
    badge.appendChild(courseTitle);
    badge.appendChild(barTrack);
    badge.appendChild(statusRow);
  } else {
    // Standard Pill Badge
    badge.style.cssText = `
      position: fixed;
      bottom: 22px;
      right: 22px;
      background: ${bgGradient};
      color: #ffffff;
      padding: 11px 18px;
      border-radius: 999px;
      border: 1px solid rgba(255, 255, 255, 0.22);
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      font-weight: 650;
      box-shadow: 0 12px 26px -6px rgba(15, 23, 42, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.28);
      z-index: 999999;
      display: flex;
      align-items: center;
      gap: 8px;
      transition: all 0.25s ease;
    `;

    const iconSpan = document.createElement("span");
    iconSpan.textContent = `${icon} UCAM Automator:`;
    const textSpan = document.createElement("span");
    textSpan.textContent = text;
    badge.appendChild(iconSpan);
    badge.appendChild(textSpan);
  }

  // Ensure quick launch button is hidden while automation is active
  removeQuickActionButton();
}

function removeFloatingBadge() {
  const badge = document.getElementById("ucam-automator-badge");
  if (badge) badge.remove();
}

// =========================================================================
// In-Page Quick Launch Action Button for Active Logged-in Sessions
// =========================================================================
function renderQuickActionButton() {
  if (document.getElementById("ucam-quick-action-btn")) return;
  const pathname = window.location.pathname.toLowerCase();
  const isAuthPage = !pathname.includes("login.aspx") && pathname !== "/" && pathname !== "";
  if (!isAuthPage) return;

  chrome.storage.local.get(["isAutomating", "savedGrade"], (data) => {
    if (data.isAutomating) return;
    if (document.getElementById("ucam-quick-action-btn")) return;

    const quickBtn = document.createElement("button");
    quickBtn.id = "ucam-quick-action-btn";
    quickBtn.setAttribute("type", "button");
    quickBtn.setAttribute("title", "Click to auto-evaluate all courses without re-entering password");
    quickBtn.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      background: linear-gradient(135deg, #ff6b00 0%, #f43f5e 100%);
      color: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.24);
      padding: 11px 16px;
      border-radius: 999px;
      font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      font-size: 13px;
      font-weight: 700;
      letter-spacing: -0.01em;
      box-shadow: 0 10px 24px -5px rgba(244, 63, 94, 0.45), 0 4px 10px -2px rgba(255, 107, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.3);
      z-index: 999990;
      display: flex;
      align-items: center;
      gap: 9px;
      cursor: pointer;
      transition: transform 0.2s cubic-bezier(0.4, 0, 0.2, 1), box-shadow 0.2s ease, filter 0.2s ease;
    `;

    const svgNS = "http://www.w3.org/2000/svg";
    const boltSvg = document.createElementNS(svgNS, "svg");
    boltSvg.setAttribute("width", "15");
    boltSvg.setAttribute("height", "15");
    boltSvg.setAttribute("viewBox", "0 0 24 24");
    boltSvg.setAttribute("fill", "none");
    boltSvg.setAttribute("stroke", "currentColor");
    boltSvg.setAttribute("stroke-width", "2.3");
    boltSvg.setAttribute("stroke-linecap", "round");
    boltSvg.setAttribute("stroke-linejoin", "round");
    const boltPath = document.createElementNS(svgNS, "path");
    boltPath.setAttribute("d", "M13 2L3 14h9l-1 8 10-12h-9l1-8z");
    boltPath.setAttribute("fill", "currentColor");
    boltPath.setAttribute("fill-opacity", "0.22");
    boltSvg.appendChild(boltPath);

    const labelSpan = document.createElement("span");
    labelSpan.textContent = "Auto-Evaluate Courses";

    const pillTag = document.createElement("span");
    pillTag.textContent = "One-Click";
    pillTag.style.cssText = "font-size: 10px; font-weight: 700; background: rgba(255, 255, 255, 0.22); border: 1px solid rgba(255, 255, 255, 0.28); padding: 2px 8px; border-radius: 999px;";

    quickBtn.appendChild(boltSvg);
    quickBtn.appendChild(labelSpan);
    quickBtn.appendChild(pillTag);

    quickBtn.addEventListener("mouseenter", () => {
      quickBtn.style.transform = "translateY(-2px)";
      quickBtn.style.filter = "brightness(1.04)";
      quickBtn.style.boxShadow = "0 14px 28px -6px rgba(244, 63, 94, 0.54), 0 5px 12px -2px rgba(255, 107, 0, 0.34), inset 0 1px 0 rgba(255, 255, 255, 0.36)";
    });
    quickBtn.addEventListener("mouseleave", () => {
      quickBtn.style.transform = "translateY(0)";
      quickBtn.style.filter = "none";
      quickBtn.style.boxShadow = "0 10px 24px -5px rgba(244, 63, 94, 0.45), 0 4px 10px -2px rgba(255, 107, 0, 0.28), inset 0 1px 0 rgba(255, 255, 255, 0.3)";
    });

    quickBtn.addEventListener("click", async () => {
      quickBtn.remove();
      skipRequestedCourseId = null;
      await chrome.storage.local.set({
        isAutomating: true,
        targetGrade: data.savedGrade || "A",
        evaluatedCourses: [],
        currentStatus: "Starting one-click evaluation...",
        logs: ["Starting one-click evaluation on active session..."],
        loginAttempts: 0,
        retryCount: 0,
        courseProgress: null
      });
      safeRunAutomation();
    });

    document.body.appendChild(quickBtn);
  });
}

function removeQuickActionButton() {
  const quickBtn = document.getElementById("ucam-quick-action-btn");
  if (quickBtn) quickBtn.remove();
}

// =========================================================================
// Modern Toast Notification Component
// =========================================================================
function showToastNotification(message, title = "Notification", type = "error", duration = 6500) {
  removeFloatingBadge();

  let container = document.getElementById("ucam-toast-container");
  if (!container) {
    container = document.createElement("div");
    container.id = "ucam-toast-container";
    container.style.cssText = `
      position: fixed;
      bottom: 24px;
      right: 24px;
      z-index: 99999999;
      display: flex;
      flex-direction: column-reverse;
      gap: 12px;
      pointer-events: none;
    `;
    document.body.appendChild(container);

    if (!document.getElementById("ucam-toast-animations")) {
      const style = document.createElement("style");
      style.id = "ucam-toast-animations";
      style.textContent = `
        @keyframes ucamToastSlideIn {
          from { opacity: 0; transform: translateY(20px) scale(0.96); }
          to { opacity: 1; transform: translateY(0) scale(1); }
        }
        @keyframes ucamToastProgress {
          from { width: 100%; }
          to { width: 0%; }
        }
      `;
      document.head.appendChild(style);
    }
  }

  const toast = document.createElement("div");
  toast.className = `ucam-toast ucam-toast-${type}`;
  toast.style.cssText = `
    position: relative;
    pointer-events: auto;
    background: #ffffff;
    color: #0f172a;
    border-radius: 16px;
    padding: 16px 20px;
    min-width: 320px;
    max-width: 440px;
    box-shadow: 0 20px 30px -8px rgba(15, 23, 42, 0.22), 0 0 0 1px rgba(0, 0, 0, 0.06);
    border-left: 5px solid ${type === "error" ? "#ef4444" : "#ff6a00"};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: flex-start;
    gap: 14px;
    animation: ucamToastSlideIn 0.35s cubic-bezier(0.16, 1, 0.3, 1);
    overflow: hidden;
  `;

  const iconBubble = document.createElement("div");
  iconBubble.style.cssText = `
    width: 38px;
    height: 38px;
    border-radius: 10px;
    background: ${type === "error" ? "#fee2e2" : "#ffedd5"};
    color: ${type === "error" ? "#dc2626" : "#ea580c"};
    display: flex;
    align-items: center;
    justify-content: center;
    font-size: 20px;
    flex-shrink: 0;
  `;
  iconBubble.textContent = type === "error" ? "⚠️" : "⚡";

  const contentCol = document.createElement("div");
  contentCol.style.cssText = "flex: 1; min-width: 0;";

  const titleEl = document.createElement("div");
  titleEl.style.cssText = `
    font-size: 14px;
    font-weight: 700;
    color: ${type === "error" ? "#b91c1c" : "#c2410c"};
    margin-bottom: 3px;
    letter-spacing: -0.2px;
  `;
  titleEl.textContent = title;

  const messageEl = document.createElement("div");
  messageEl.style.cssText = "font-size: 13.5px; font-weight: 500; color: #334155; line-height: 1.45;";
  messageEl.textContent = message;

  contentCol.appendChild(titleEl);
  contentCol.appendChild(messageEl);

  const closeBtn = document.createElement("button");
  closeBtn.setAttribute("type", "button");
  closeBtn.setAttribute("aria-label", "Close notification");
  closeBtn.textContent = "✕";
  closeBtn.style.cssText = `
    background: transparent;
    border: none;
    font-size: 15px;
    color: #94a3b8;
    cursor: pointer;
    padding: 2px 6px;
    line-height: 1;
    border-radius: 6px;
    transition: all 0.15s ease;
  `;
  closeBtn.addEventListener("mouseenter", () => {
    closeBtn.style.color = "#0f172a";
    closeBtn.style.background = "#f1f5f9";
  });
  closeBtn.addEventListener("mouseleave", () => {
    closeBtn.style.color = "#94a3b8";
    closeBtn.style.background = "transparent";
  });

  const progressBar = document.createElement("div");
  progressBar.style.cssText = `
    position: absolute;
    bottom: 0;
    left: 0;
    height: 3.5px;
    background: ${type === "error" ? "#ef4444" : "#ff6a00"};
    animation: ucamToastProgress ${duration}ms linear forwards;
  `;

  toast.appendChild(iconBubble);
  toast.appendChild(contentCol);
  toast.appendChild(closeBtn);
  toast.appendChild(progressBar);

  container.appendChild(toast);

  let isDismissed = false;
  const dismiss = () => {
    if (isDismissed) return;
    isDismissed = true;
    toast.style.transition = "all 0.3s ease";
    toast.style.opacity = "0";
    toast.style.transform = "translateY(16px) scale(0.96)";
    setTimeout(() => {
      toast.remove();
      if (container && container.children.length === 0) {
        container.remove();
      }
    }, 300);
  };

  closeBtn.addEventListener("click", dismiss);
  let dismissTimer = setTimeout(dismiss, duration);

  toast.addEventListener("mouseenter", () => {
    clearTimeout(dismissTimer);
    progressBar.style.animationPlayState = "paused";
  });
  toast.addEventListener("mouseleave", () => {
    clearTimeout(dismissTimer);
    progressBar.style.animationPlayState = "running";
    dismissTimer = setTimeout(dismiss, 2500);
  });
}

// Full-screen Dual-Side Confetti Cannons Celebration Engine
function triggerDualSideCelebration(statusText = "Completed!", targetGrade = "A", summary = {}) {
  removeFloatingBadge();

  // Create full-screen celebration canvas
  const canvas = document.createElement("canvas");
  canvas.id = "ucam-celebration-canvas";
  canvas.style.cssText = "position:fixed;top:0;left:0;width:100vw;height:100vh;pointer-events:none;z-index:9999999;";
  document.body.appendChild(canvas);

  const ctx = canvas.getContext ? canvas.getContext("2d") : null;
  if (!ctx) {
    canvas.remove();
    showCelebrationModal(statusText, targetGrade, summary);
    return;
  }
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;

  const handleResize = () => {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  };
  window.addEventListener("resize", handleResize);

  const colors = [
    "#ff6a00", "#ff3d00", "#ee0979", "#ff007f",
    "#00e676", "#2979ff", "#ffd600", "#ffeb3b",
    "#7c4dff", "#00e5ff", "#e040fb", "#ffffff"
  ];

  const particles = [];
  let isShooting = true;

  function createParticle(fromLeft) {
    // Left cannon shoots at 38°-75° (towards center-right)
    // Right cannon shoots at 105°-142° (towards center-left)
    const angleDeg = fromLeft
      ? (Math.random() * 37 + 38)
      : (Math.random() * 37 + 105);

    const angleRad = angleDeg * (Math.PI / 180);
    const speed = Math.random() * 22 + 18;

    return {
      x: fromLeft ? 0 : canvas.width,
      y: canvas.height * 0.88,
      vx: Math.cos(angleRad) * speed, // Positive for left cannon, negative for right cannon
      vy: -Math.sin(angleRad) * speed,
      size: Math.random() * 9 + 6,
      aspect: Math.random() * 1.5 + 1.2,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * 360,
      rotationSpeed: (Math.random() - 0.5) * 18,
      wobble: Math.random() * Math.PI * 2,
      wobbleSpeed: Math.random() * 0.12 + 0.05,
      opacity: 1,
      decay: Math.random() * 0.005 + 0.003,
      shape: Math.random() > 0.3 ? "rect" : "circle"
    };
  }

  // Continuous cannon burst from both sides (left & right)
  const emitter = setInterval(() => {
    if (!isShooting) return;
    for (let i = 0; i < 10; i++) {
      particles.push(createParticle(true));  // Left side cannon
      particles.push(createParticle(false)); // Right side cannon
    }
  }, 35);

  // Stop shooting cannons after 2.5 seconds, let active particles fade out
  setTimeout(() => {
    isShooting = false;
    clearInterval(emitter);
    if (canvas) {
      canvas.style.transition = "opacity 0.4s ease";
      canvas.style.opacity = "0";
      setTimeout(() => {
        window.removeEventListener("resize", handleResize);
        if (canvas && canvas.parentNode) canvas.remove();
      }, 400);
    }
  }, 2500);

  function render() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    for (let i = particles.length - 1; i >= 0; i--) {
      const p = particles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.48;   // Gravity
      p.vx *= 0.982;  // Air drag
      p.rotation += p.rotationSpeed;
      p.wobble += p.wobbleSpeed;
      p.opacity -= p.decay;

      if (p.opacity <= 0 || p.y > canvas.height + 60) {
        particles.splice(i, 1);
        continue;
      }

      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate((p.rotation * Math.PI) / 180);
      // 3D paper flip effect using cosine
      const scaleY = Math.cos(p.wobble);
      ctx.scale(1, scaleY);
      ctx.globalAlpha = Math.max(0, p.opacity);
      ctx.fillStyle = p.color;

      if (p.shape === "circle") {
        ctx.beginPath();
        ctx.arc(0, 0, p.size / 2, 0, Math.PI * 2);
        ctx.fill();
      } else {
        ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * p.aspect);
      }
      ctx.restore();
    }

    if (particles.length > 0 || isShooting) {
      requestAnimationFrame(render);
    } else {
      window.removeEventListener("resize", handleResize);
      canvas.remove();
    }
  }

  requestAnimationFrame(render);

  // Show congratulatory celebration modal
  showCelebrationModal(statusText, targetGrade, summary);
}

// Celebration Modal Popup Dialog
function showCelebrationModal(statusText, targetGrade = "A", summary = {}) {
  const existing = document.getElementById("ucam-celebration-modal");
  if (existing) existing.remove();

  const remainingCount = typeof summary.remainingCount === "number" ? summary.remainingCount : 0;
  const evaluatedCount = typeof summary.evaluatedCount === "number" ? summary.evaluatedCount : 0;
  const hasRemaining = remainingCount > 0;
  const gradeLabel = targetGrade || "A";

  // Ensure keyframes exist once
  if (!document.getElementById("ucam-celebration-styles")) {
    const style = document.createElement("style");
    style.id = "ucam-celebration-styles";
    style.textContent = `
      @keyframes ucamFadeIn { from { opacity: 0; } to { opacity: 1; } }
      @keyframes ucamPopIn { from { transform: scale(0.9) translateY(8px); opacity: 0; } to { transform: scale(1) translateY(0); opacity: 1; } }
    `;
    document.head.appendChild(style);
  }

  const modal = document.createElement("div");
  modal.id = "ucam-celebration-modal";
  modal.style.cssText = `
    position: fixed;
    top: 0;
    left: 0;
    width: 100vw;
    height: 100vh;
    background: rgba(15, 23, 42, 0.52);
    backdrop-filter: blur(8px);
    display: flex;
    align-items: center;
    justify-content: center;
    z-index: 9999998;
    animation: ucamFadeIn 0.25s ease;
  `;

  const card = document.createElement("div");
  card.style.cssText = `
    background: #ffffff;
    border-radius: 22px;
    padding: 28px 30px 22px 30px;
    max-width: 410px;
    width: 90%;
    text-align: center;
    box-shadow: 0 24px 48px -12px rgba(15, 23, 42, 0.34), 0 0 0 1px rgba(15, 23, 42, 0.06);
    font-family: "Inter", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    animation: ucamPopIn 0.32s cubic-bezier(0.16, 1, 0.3, 1);
  `;

  // Modern Icon Squircle
  const iconBox = document.createElement("div");
  iconBox.style.cssText = `
    width: 56px;
    height: 56px;
    border-radius: 16px;
    margin: 0 auto 14px auto;
    display: flex;
    align-items: center;
    justify-content: center;
    background: ${hasRemaining ? "linear-gradient(135deg, #fff7ed 0%, #fef3c7 100%)" : "linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)"};
    border: 1px solid ${hasRemaining ? "rgba(245, 158, 11, 0.28)" : "rgba(16, 185, 129, 0.28)"};
    color: ${hasRemaining ? "#d97706" : "#059669"};
  `;

  const svgNS = "http://www.w3.org/2000/svg";
  const iconSvg = document.createElementNS(svgNS, "svg");
  iconSvg.setAttribute("width", "28");
  iconSvg.setAttribute("height", "28");
  iconSvg.setAttribute("viewBox", "0 0 24 24");
  iconSvg.setAttribute("fill", "none");
  iconSvg.setAttribute("stroke", "currentColor");
  iconSvg.setAttribute("stroke-width", "2.3");
  iconSvg.setAttribute("stroke-linecap", "round");
  iconSvg.setAttribute("stroke-linejoin", "round");
  if (hasRemaining) {
    const p1 = document.createElementNS(svgNS, "path");
    p1.setAttribute("d", "M9 11l3 3L22 4");
    const p2 = document.createElementNS(svgNS, "path");
    p2.setAttribute("d", "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11");
    iconSvg.appendChild(p1);
    iconSvg.appendChild(p2);
  } else {
    const c1 = document.createElementNS(svgNS, "circle");
    c1.setAttribute("cx", "12");
    c1.setAttribute("cy", "12");
    c1.setAttribute("r", "10");
    const p1 = document.createElementNS(svgNS, "path");
    p1.setAttribute("d", "M9 12l2 2 4-4");
    iconSvg.appendChild(c1);
    iconSvg.appendChild(p1);
  }
  iconBox.appendChild(iconSvg);

  // Heading
  const heading = document.createElement("h2");
  heading.style.cssText = "color: #0f172a; margin: 0 0 8px 0; font-size: 20px; font-weight: 800; letter-spacing: -0.025em;";
  heading.textContent = hasRemaining ? "Selected Courses Completed!" : "Evaluation Completed!";

  // Body description
  const bodyP = document.createElement("p");
  bodyP.style.cssText = "color: #475569; font-size: 13.5px; margin: 0 0 14px 0; line-height: 1.55;";

  const strongGrade = document.createElement("strong");
  strongGrade.style.color = "#0f172a";
  strongGrade.appendChild(document.createTextNode("Grade "));
  const gradeSpan = document.createElement("span");
  gradeSpan.id = "ucam-celebration-grade-val";
  gradeSpan.textContent = gradeLabel;
  strongGrade.appendChild(gradeSpan);

  const strongRating = document.createElement("strong");
  strongRating.style.color = "#0f172a";
  strongRating.textContent = "Strongly Agree";

  if (hasRemaining) {
    const evalWord = evaluatedCount === 1 ? "1 selected course" : `${evaluatedCount} selected courses`;
    bodyP.appendChild(document.createTextNode(`Evaluated ${evalWord} with `));
    bodyP.appendChild(strongGrade);
    bodyP.appendChild(document.createTextNode(" and "));
    bodyP.appendChild(strongRating);
    bodyP.appendChild(document.createTextNode(" ratings."));
  } else {
    bodyP.appendChild(document.createTextNode("All your courses have been evaluated successfully with "));
    bodyP.appendChild(strongGrade);
    bodyP.appendChild(document.createTextNode(" and "));
    bodyP.appendChild(strongRating);
    bodyP.appendChild(document.createTextNode(" ratings!"));
  }

  // Remaining courses note (only shown when courses are still left)
  let remainingNote = null;
  if (hasRemaining) {
    remainingNote = document.createElement("div");
    remainingNote.style.cssText = `
      background: #fffbeb;
      border: 1px solid #fde68a;
      border-radius: 11px;
      padding: 9px 12px;
      margin-bottom: 14px;
      font-size: 12.5px;
      color: #92400e;
      font-weight: 600;
      line-height: 1.4;
    `;
    const leftLabel = remainingCount === 1 ? "1 course is still left" : `${remainingCount} courses are still left`;
    remainingNote.textContent = `${leftLabel} for manual evaluation.`;
  }

  // Status Pill
  const statusPill = document.createElement("div");
  statusPill.style.cssText = `
    background: ${hasRemaining ? "#fffbeb" : "#ecfdf5"};
    border: 1px solid ${hasRemaining ? "#fcd34d" : "#a7f3d0"};
    border-radius: 999px;
    padding: 6px 14px;
    margin-bottom: 20px;
    font-size: 12.5px;
    color: ${hasRemaining ? "#b45309" : "#047857"};
    font-weight: 700;
    display: inline-flex;
    align-items: center;
    gap: 7px;
  `;

  const statusDot = document.createElement("span");
  statusDot.style.cssText = `
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: ${hasRemaining ? "#f59e0b" : "#10b981"};
    display: inline-block;
  `;

  const statusPrefix = document.createElement("span");
  statusPrefix.textContent = "Status:";

  const statusVal = document.createElement("span");
  statusVal.id = "ucam-celebration-status-val";
  statusVal.textContent = hasRemaining
    ? `${remainingCount} Pending`
    : (statusText && !statusText.toLowerCase().includes("pending") ? statusText : "Completed");

  statusPill.appendChild(statusDot);
  statusPill.appendChild(statusPrefix);
  statusPill.appendChild(statusVal);

  // Close Button
  const btnWrap = document.createElement("div");
  const closeBtn = document.createElement("button");
  closeBtn.id = "ucam-close-modal-btn";
  closeBtn.type = "button";
  closeBtn.textContent = hasRemaining ? "Done, Close" : "Awesome, Close";
  closeBtn.style.cssText = `
    background: linear-gradient(135deg, #ff6b00 0%, #f43f5e 100%);
    color: #ffffff;
    border: none;
    border-radius: 12px;
    padding: 11px 30px;
    font-size: 13.5px;
    font-weight: 700;
    cursor: pointer;
    box-shadow: 0 8px 18px -4px rgba(244, 63, 94, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.28);
    transition: transform 0.18s ease, box-shadow 0.2s ease, filter 0.2s ease;
  `;
  closeBtn.addEventListener("click", () => modal.remove());
  closeBtn.addEventListener("mouseenter", () => {
    closeBtn.style.transform = "translateY(-1.5px)";
    closeBtn.style.filter = "brightness(1.04)";
    closeBtn.style.boxShadow = "0 12px 22px -5px rgba(244, 63, 94, 0.54), inset 0 1px 0 rgba(255, 255, 255, 0.34)";
  });
  closeBtn.addEventListener("mouseleave", () => {
    closeBtn.style.transform = "translateY(0)";
    closeBtn.style.filter = "none";
    closeBtn.style.boxShadow = "0 8px 18px -4px rgba(244, 63, 94, 0.45), inset 0 1px 0 rgba(255, 255, 255, 0.28)";
  });
  btnWrap.appendChild(closeBtn);

  // Footer
  const footer = document.createElement("div");
  footer.style.cssText = "margin-top: 16px; font-size: 11px; color: #94a3b8; border-top: 1px solid #f1f5f9; padding-top: 10px;";
  footer.appendChild(document.createTextNode("Developed by "));
  const devStrong = document.createElement("strong");
  devStrong.style.color = "#64748b";
  devStrong.textContent = "iabir2230474";
  footer.appendChild(devStrong);

  card.appendChild(iconBox);
  card.appendChild(heading);
  card.appendChild(bodyP);
  if (remainingNote) card.appendChild(remainingNote);
  card.appendChild(statusPill);
  card.appendChild(btnWrap);
  card.appendChild(footer);

  modal.appendChild(card);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.remove();
  });
  document.body.appendChild(modal);
}

// =========================================================================
// Login Error Detection & Handling Helpers
// =========================================================================
function getLoginPageError() {
  // 1. Check if an alert was captured
  if (lastPageAlertMessage) {
    const alertLower = lastPageAlertMessage.toLowerCase();
    if (alertLower.includes("invalid password") || (alertLower.includes("try again") && alertLower.includes("password"))) {
      return { type: "invalid_password", title: "Invalid Password", message: "Invalid password, try again." };
    }
    if (alertLower.includes("an unexpected error occurred") || alertLower.includes("please contact support") || alertLower.includes("unexpected error")) {
      return { type: "unexpected_error", title: "Unexpected Error", message: "An unexpected error occurred. Please contact support." };
    }
    if (alertLower.includes("blocked") || alertLower.includes("disabled")) {
      return { type: "blocked", title: "Account Blocked", message: "Account is blocked or disabled. Contact UIU admin." };
    }
    if (alertLower.includes("incorrect password") || alertLower.includes("invalid student id") || alertLower.includes("login failed")) {
      return { type: "incorrect_password", title: "Login Failed", message: "Incorrect Student ID or Password. Please try again." };
    }
  }

  // 2. Check DOM text
  const form = document.querySelector("form");
  let rawText = "";
  if (form) {
    rawText = form.innerText || form.textContent || "";
  } else if (document.body) {
    rawText = document.body.innerText || document.body.textContent || "";
  }

  // Strip text from our own UI elements to prevent false positives
  const badge = document.getElementById("ucam-automator-badge");
  if (badge && badge.innerText) rawText = rawText.replace(badge.innerText, "");
  const toastContainer = document.getElementById("ucam-toast-container");
  if (toastContainer && toastContainer.innerText) rawText = rawText.replace(toastContainer.innerText, "");
  const modal = document.getElementById("ucam-celebration-modal");
  if (modal && modal.innerText) rawText = rawText.replace(modal.innerText, "");

  const lower = rawText.toLowerCase();

  if (lower.includes("invalid password") || (lower.includes("try again") && lower.includes("password"))) {
    return { type: "invalid_password", title: "Invalid Password", message: "Invalid password, try again." };
  }
  if (lower.includes("an unexpected error occurred") || lower.includes("please contact support") || (lower.includes("unexpected error") && lower.includes("contact support"))) {
    return { type: "unexpected_error", title: "Unexpected Error", message: "An unexpected error occurred. Please contact support." };
  }
  if (lower.includes("user is blocked") || lower.includes("account is disabled") || (lower.includes("account") && lower.includes("blocked"))) {
    return { type: "blocked", title: "Account Blocked", message: "Account is blocked or disabled. Contact UIU admin." };
  }
  if (lower.includes("incorrect password") || lower.includes("invalid student id")) {
    return { type: "incorrect_password", title: "Login Failed", message: "Incorrect Student ID or Password. Please try again." };
  }

  return null;
}

async function handleLoginError(err) {
  const errorMsg = `❌ Login Failed: ${err.message}`;
  console.error(`[UCAM Automator] Login error detected: ${err.message}`);

  // 1. Immediately remove the running floating badge
  removeFloatingBadge();

  // 2. Append error to activity logs
  await appendLog(errorMsg, true);

  // 3. Immediately halt automation and purge runtime password
  await chrome.storage.local.set({
    isAutomating: false,
    currentStatus: errorMsg,
    lastError: errorMsg,
    loginAttempts: 0,
    courseProgress: null
  });
  clearRuntimeCredentials();

  // 4. Trigger modern toast notification in bottom-right corner
  showToastNotification(err.message, err.title, "error", 6500);
}

// =========================================================================
// UCAM V3 Evaluation Form Helpers (UpdatePanel AJAX, Pill Radios, Summary)
// =========================================================================
function isElementVisible(el) {
  if (!el) return false;
  let cur = el;
  while (cur && cur.nodeType === 1) {
    if (cur.hidden) return false;
    const style = window.getComputedStyle(cur);
    if (style.display === "none" || style.visibility === "hidden") return false;
    cur = cur.parentElement;
  }
  return true;
}

function isProgressVisible() {
  const prog = document.getElementById("divProgress");
  if (!prog) return false;
  return isElementVisible(prog);
}

function getV3SummaryStats() {
  const summaryEl = document.querySelector("#ctl00_MainContainer_Panel1 .summary, .v3 .summary");
  if (!summaryEl) return null;
  let total = null;
  let completed = null;
  let pending = null;
  const blocks = summaryEl.children;
  for (let i = 0; i < blocks.length; i++) {
    const labelEl = blocks[i].querySelector(".stat-label");
    const valEl = blocks[i].querySelector(".stat-value");
    if (!labelEl || !valEl) continue;
    const label = labelEl.textContent.trim().toLowerCase();
    const num = parseInt(valEl.textContent.trim(), 10);
    if (Number.isNaN(num)) continue;
    if (label.includes("total")) total = num;
    else if (label.includes("completed")) completed = num;
    else if (label.includes("pending")) pending = num;
  }
  if (total === null && completed === null && pending === null) return null;
  return { total, completed, pending };
}

function getCompletedTileMatchers() {
  const tiles = Array.from(document.querySelectorAll("#ctl00_MainContainer_Panel1 .tiles .tile, .v3 .tiles .tile"));
  const completed = [];
  for (const tile of tiles) {
    const badge = tile.querySelector(".badge-v3");
    const badgeText = badge ? badge.textContent.trim().toLowerCase() : "";
    const hasEvaluateLink = !!tile.querySelector("a[id$='_lbEvaluate'], a.link-btn");
    const isGoodTile =
      tile.classList.contains("good") ||
      (badgeText && !badgeText.includes("pending") && !hasEvaluateLink);
    if (!isGoodTile) continue;

    const code = (tile.querySelector(".tile-code")?.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
    const section = (tile.querySelector(".tile-meta b")?.textContent || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (code) {
      completed.push({ code, section });
    }
  }
  return completed;
}

function isOptionCompletedByTile(optionText, completedMatchers) {
  if (!completedMatchers || completedMatchers.length === 0) return false;
  const norm = optionText.replace(/\s+/g, " ").trim().toLowerCase();
  return completedMatchers.some(({ code, section }) => {
    if (!norm.includes(code)) return false;
    if (!section) return true;
    const escapedSection = section.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const secPattern = new RegExp(`\\(\\s*${escapedSection}\\s*\\)`, "i");
    return secPattern.test(norm);
  });
}

function getPendingCoursesFromPage() {
  const courseSelect = document.getElementById("ctl00_MainContainer_ddlAcaCalSection");
  if (!courseSelect) return [];
  const completedMatchers = getCompletedTileMatchers();
  return Array.from(courseSelect.options)
    .filter((opt) => opt.value !== "0_0" && opt.value !== "0" && opt.text.trim() !== "Select")
    .filter((opt) => !isOptionCompletedByTile(opt.text, completedMatchers))
    .map((opt) => ({ id: opt.value, name: opt.text.trim() }));
}

function isOnEvaluationFormWithData() {
  if (!window.location.pathname.toLowerCase().includes("evaluationform.aspx")) return false;
  return Boolean(document.getElementById("ctl00_MainContainer_ddlAcaCalSection") || getV3SummaryStats());
}

async function syncDetectedCoursesAndPruneSkipped(pendingCourses) {
  const validIds = new Set(pendingCourses.map((c) => c.id));
  const st = await chrome.storage.local.get(["skippedCourses"]);
  const currentSkipped = Array.isArray(st.skippedCourses) ? st.skippedCourses : [];
  const prunedSkipped = currentSkipped.filter((id) => validIds.has(id));
  const payload = { detectedCourses: pendingCourses };
  if (prunedSkipped.length !== currentSkipped.length) {
    payload.skippedCourses = prunedSkipped;
  }
  await chrome.storage.local.set(payload);
  return prunedSkipped;
}

function readAndDismissV3Dialog() {
  const overlay = document.getElementById("evMsgOverlay");
  if (!overlay || !overlay.classList.contains("open")) return null;

  const dialog = document.getElementById("evMsgDialog");
  const titleEl = document.getElementById("evMsgTitle");
  const bodyEl = document.getElementById("evMsgBody");
  const closeBtn = document.getElementById("evMsgClose");

  const title = titleEl ? titleEl.textContent.trim() : "";
  const body = bodyEl ? bodyEl.textContent.trim() : "";
  const isOk = !!(dialog && dialog.classList.contains("ok")) || /^saved$/i.test(title);

  if (closeBtn) {
    closeBtn.click();
  }
  overlay.classList.remove("open");

  return { isOk, title, body };
}

function getVisibleToastrError() {
  const errEl = document.querySelector("#toast-container .toast-error .toast-message, #toast-container .toast-error");
  if (!errEl || !isElementVisible(errEl)) return "";
  return (errEl.textContent || "").trim();
}

function getQuestionRadioGroups() {
  const scope =
    document.getElementById("ctl00_MainContainer_UpdatePanel03") ||
    document.getElementById("ctl00_MainContainer_pnOnOff") ||
    document;

  const allRadios = Array.from(scope.querySelectorAll("input[type='radio']"));
  const groupMap = new Map();

  for (const radio of allRadios) {
    if (radio.disabled) continue;
    // In V3 .pill-options CSS, the native radio input can be visually hidden while its <label> pill is visible
    const container = radio.closest(".pill-options, td, tr") || radio.parentElement;
    if (container && !isElementVisible(container)) continue;

    const key = radio.name || radio.closest("[qid]")?.getAttribute("qid") || radio.id;
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key).push(radio);
  }

  return Array.from(groupMap.values());
}

function pickPreferredRadio(groupRadios) {
  const val5 = groupRadios.find((r) => String(r.value).trim() === "5");
  if (val5) return val5;

  let best = null;
  let bestNum = -Infinity;
  for (const r of groupRadios) {
    const n = Number(r.value);
    if (!Number.isNaN(n) && n > bestNum) {
      bestNum = n;
      best = r;
    }
  }
  return best || groupRadios[0] || null;
}

function selectRadioOption(radio) {
  if (!radio) return false;
  let label = null;
  if (radio.id) {
    const escapedId = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(radio.id) : radio.id.replace(/"/g, '\\"');
    label = document.querySelector(`label[for="${escapedId}"]`);
  }
  const scrollTarget = label || radio.closest("tr") || radio;
  try {
    if (scrollTarget && typeof scrollTarget.scrollIntoView === "function") {
      scrollTarget.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  } catch (e) {}

  if (!radio.checked) {
    if (label) {
      label.click();
    } else {
      radio.click();
    }
  }

  if (!radio.checked) {
    radio.checked = true;
    radio.dispatchEvent(new Event("input", { bubbles: true }));
    radio.dispatchEvent(new Event("change", { bubbles: true }));
  }

  return radio.checked;
}

function findSaveButton() {
  const candidateIds = [
    "ctl00_MainContainer_btnTheorySubmit",
    "ctl00_MainContainer_btnLabSubmit",
    "ctl00_MainContainer_btnBusSubmit",
    "ctl00_MainContainer_btnTheoryTop",
    "ctl00_MainContainer_btnLabTop",
    "ctl00_MainContainer_btnBusTop"
  ];
  for (const id of candidateIds) {
    const el = document.getElementById(id);
    if (el && !el.disabled && isElementVisible(el)) return el;
  }
  const scope = document.getElementById("ctl00_MainContainer_UpdatePanel03") || document;
  return (
    Array.from(
      scope.querySelectorAll("input[type='submit'][value='Save'], input[type='submit'].btn-primary-v3, button.btn-primary-v3")
    ).find((el) => !el.disabled && isElementVisible(el)) || null
  );
}

async function waitForAjaxPostback({ prevPostbackId, timeoutMs = 12000, predicate = null, abortCourseId = null } = {}) {
  const watchIds = [
    "ctl00_MainContainer_UpdatePanel01",
    "ctl00_MainContainer_UpdatePanel02",
    "ctl00_MainContainer_UpdatePanel03",
    "ctl00_MainContainer_UpdatePanel4",
    "evMsgOverlay"
  ];

  let sawMutation = false;
  let lastMutationAt = 0;
  const observers = [];

  if (typeof MutationObserver !== "undefined") {
    for (const id of watchIds) {
      const target = document.getElementById(id);
      if (!target) continue;
      const obs = new MutationObserver((mutations) => {
        const relevant = mutations.some((m) => {
          const t = m.target;
          if (!t || t.nodeType !== 1) return true;
          return t.id !== "divProgress" && !(typeof t.closest === "function" && t.closest("#divProgress"));
        });
        if (relevant) {
          sawMutation = true;
          lastMutationAt = Date.now();
        }
      });
      obs.observe(target, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "style"] });
      observers.push(obs);
    }
  }

  const cleanup = () => {
    for (const obs of observers) {
      try { obs.disconnect(); } catch (e) {}
    }
  };

  const startedAt = Date.now();
  try {
    while (Date.now() - startedAt < timeoutMs) {
      await sleep(150);

      const st = await chrome.storage.local.get(["isAutomating"]);
      if (!st.isAutomating) {
        return { completed: false, stopped: true };
      }

      if (abortCourseId && skipRequestedCourseId === abortCourseId) {
        return { completed: false, skipped: true };
      }

      const progressActive = isProgressVisible();

      // 1. Exact ASP.NET AJAX PageRequestManager endRequest completion
      if (lastPostbackId > prevPostbackId && !isAspNetPostbackInFlight && !progressActive) {
        await sleep(250);
        return { completed: true, source: "prm", error: lastPostbackError };
      }

      // 2. Fallback: DOM mutation settled (works even if PageRequestManager hook isn't active)
      if (sawMutation && !isAspNetPostbackInFlight && !progressActive && Date.now() - lastMutationAt >= 350) {
        if (!predicate || predicate()) {
          return { completed: true, source: "dom", error: "" };
        }
      }

      // 3. Predicate satisfied directly (e.g., V3 dialog opened)
      if (predicate && predicate() && !isAspNetPostbackInFlight && !progressActive && Date.now() - startedAt >= 350) {
        return { completed: true, source: "predicate", error: "" };
      }
    }
    return { completed: false, timedOut: true };
  } finally {
    cleanup();
  }
}

// Main Automation Controller with comprehensive error handling
async function runAutomation() {
  try {
    const storage = await chrome.storage.local.get([
      "isAutomating",
      "targetGrade",
      "evaluatedCourses",
      "skippedCourses",
      "loginAttempts",
      "retryCount"
    ]);

    if (!storage.isAutomating) {
      removeFloatingBadge();
      return;
    }

    const pathname = window.location.pathname.toLowerCase();
    await sleep(600);

    // =========================================================================
    // 1. LOGIN PAGE (LogIn.aspx or root)
    // =========================================================================
    if (pathname.includes("login.aspx") || pathname === "/" || pathname === "") {
      // Check if an error already exists on the page from a prior attempt
      const attemptsSoFar = storage.loginAttempts || 0;
      if (attemptsSoFar > 0) {
        const priorErr = getLoginPageError();
        if (priorErr) {
          await handleLoginError(priorErr);
          return;
        }
      }

      const userField = document.getElementById("logMain_UserName");
      const passField = document.getElementById("logMain_Password");
      const loginBtn = document.getElementById("logMain_Button1");

      if (!userField || !passField || !loginBtn) {
        await appendLog("Login form fields not ready yet. Retrying...", false);
        setTimeout(safeRunAutomation, 1500);
        return;
      }

      const creds = await requestRuntimeCredentials();
      if (!creds.userId || !creds.password) {
        const errorMsg = "❌ Missing credentials: Both Student ID and Password are required.";
        await appendLog(errorMsg, true);
        removeFloatingBadge();
        await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, lastError: errorMsg, courseProgress: null });
        clearRuntimeCredentials();
        showToastNotification("Both Student ID and Password are required.", "Missing Credentials", "error");
        return;
      }

      const attempts = attemptsSoFar + 1;
      if (attempts > 2) {
        const errorMsg = "❌ Login Failed: Could not authenticate after 2 attempts. Please verify your credentials.";
        await appendLog(errorMsg, true);
        removeFloatingBadge();
        await chrome.storage.local.set({
          isAutomating: false,
          currentStatus: errorMsg,
          lastError: errorMsg,
          loginAttempts: 0,
          courseProgress: null
        });
        clearRuntimeCredentials();
        showToastNotification("Could not authenticate after 2 attempts. Please verify your credentials.", "Authentication Failed", "error");
        return;
      }

      showFloatingBadge("Entering credentials & logging in...");
      await appendLog(`Attempting login (Attempt ${attempts})...`);
      await chrome.storage.local.set({ loginAttempts: attempts });

      // Reset alert tracking before submission
      lastPageAlertMessage = null;

      // Fill credentials and dispatch events for ASP.NET WebForms validators
      userField.value = creds.userId;
      userField.dispatchEvent(new Event("input", { bubbles: true }));
      userField.dispatchEvent(new Event("change", { bubbles: true }));

      passField.value = creds.password;
      passField.dispatchEvent(new Event("input", { bubbles: true }));
      passField.dispatchEvent(new Event("change", { bubbles: true }));

      await sleep(500);
      showFloatingBadge("Verifying credentials & waiting for response...");
      await appendLog("Login submitted. Verifying response from UCAM...");

      // Submit login
      loginBtn.click();

      // Poll for up to 12 seconds (48 x 250ms) to detect AJAX UpdatePanel response or navigation
      const maxTicks = 48;
      for (let t = 0; t < maxTicks; t++) {
        await sleep(250);

        // Check if automation was canceled externally (user pressed Stop)
        const currentState = await chrome.storage.local.get(["isAutomating"]);
        if (!currentState.isAutomating) {
          removeFloatingBadge();
          return;
        }

        // Check if page navigated away from login page
        const currentPath = window.location.pathname.toLowerCase();
        if (!currentPath.includes("login.aspx") && currentPath !== "/" && currentPath !== "") {
          // Navigation occurred (e.g. redirected to StudentHome.aspx)
          return;
        }

        // Check if error appeared in the DOM or via alert
        const errorObj = getLoginPageError();
        if (errorObj) {
          await handleLoginError(errorObj);
          return;
        }
      }

      // Check one final time after polling duration
      const finalErr = getLoginPageError();
      if (finalErr) {
        await handleLoginError(finalErr);
        return;
      }

      // Timed out while still on login page
      const timeoutMsg = "❌ Login Failed: Login request timed out or did not redirect. Please check your credentials and internet connection.";
      await appendLog(timeoutMsg, true);
      removeFloatingBadge();
      await chrome.storage.local.set({
        isAutomating: false,
        currentStatus: timeoutMsg,
        lastError: timeoutMsg,
        loginAttempts: 0,
        courseProgress: null
      });
      clearRuntimeCredentials();
      showToastNotification("Login request timed out or failed to redirect. Please check your credentials.", "Login Timeout", "error");
      return;
    }

    // =========================================================================
    // 2. ANY AUTHENTICATED UCAM PAGE EXCEPT EVALUATION FORM
    //    (StudentHome.aspx, RegistrationHome.aspx, Result History, etc.)
    //    NEW UCAM V3: "Course Evaluation -> Evaluation Form" is in the top navbar
    // =========================================================================
    if (!pathname.includes("evaluationform.aspx")) {
      // Clean up runtime credentials & login attempts upon successful login
      clearRuntimeCredentials();
      await chrome.storage.local.set({ loginAttempts: 0 });

      const pageText = document.body ? document.body.innerText || "" : "";
      if (/course\s+evaluation\s+is\s+off/i.test(pageText) || /evaluation\s+is\s+off\s+now/i.test(pageText)) {
        const offMsg = "⚠️ Course evaluation is off now (University evaluation period is inactive).";
        await appendLog(offMsg, true);
        showToastNotification("Course evaluation is off now. The evaluation period is currently inactive.", "Evaluation Off", "warning", 8000);
        await chrome.storage.local.set({ isAutomating: false, currentStatus: offMsg, retryCount: 0, courseProgress: null });
        return;
      }

      showFloatingBadge("Navigating to Course Evaluation...");
      await appendLog("Locating Course Evaluation Form in navigation bar...");
      await sleep(700);

      // 1. Direct UCAM V3 navbar lookup (Evaluation Form link is present in top navbar on all logged-in pages)
      const directEvalLink =
        document.querySelector('a[href*="EvaluationForm.aspx" i]') ||
        Array.from(document.querySelectorAll("a.level2.dynamic, a.level2, ul.dropdown-menu a"))
          .find((el) => /evaluation\s*form/i.test(el.textContent));

      if (directEvalLink) {
        await appendLog("Opening 'Evaluation Form'...");
        await chrome.storage.local.set({ retryCount: 0 });
        const targetHref = directEvalLink.href;
        if (isSameOriginUrl(targetHref)) {
          window.location.href = targetHref;
        } else {
          directEvalLink.click();
        }
        return;
      }

      // 2. Fallback: Click "Course Evaluation" dropdown toggle to reveal submenu
      const courseEvalMenu = Array.from(document.querySelectorAll("a.dropdown-toggle, a.level1"))
        .find((el) => /course\s*evaluation/i.test(el.textContent));
      if (courseEvalMenu) {
        courseEvalMenu.click();
        await sleep(600);
        const subLinks = Array.from(document.querySelectorAll("a.level2.dynamic, a.level2, ul.dropdown-menu a"));
        const evalFormLink =
          document.querySelector('a[href*="EvaluationForm.aspx" i]') ||
          subLinks.find((el) => /evaluation\s*form/i.test(el.textContent));
        if (evalFormLink) {
          await appendLog("Clicking 'Evaluation Form' link...");
          await chrome.storage.local.set({ retryCount: 0 });
          if (isSameOriginUrl(evalFormLink.href)) {
            window.location.href = evalFormLink.href;
          } else {
            evalFormLink.click();
          }
          return;
        }
      }

      // 3. Legacy fallback (older UCAM layouts where Course Evaluation was only inside RegistrationHome.aspx)
      if (pathname.includes("studenthome.aspx")) {
        const regLink = Array.from(document.querySelectorAll("a.level1.static, a.level1, a.dropdown-toggle"))
          .find((el) => el.textContent.trim() === "Registration");
        if (regLink && regLink.href && regLink.href.toLowerCase().includes("registrationhome.aspx") && isSameOriginUrl(regLink.href)) {
          await appendLog("Navigating to 'Registration' module (legacy fallback)...");
          await chrome.storage.local.set({ retryCount: 0 });
          window.location.href = regLink.href;
          return;
        }
      }

      const retries = (storage.retryCount || 0) + 1;
      if (retries > 4) {
        const errorMsg = "⚠️ Course Evaluation menu not found. The evaluation period may be off or closed for your trimester.";
        await appendLog(errorMsg, true);
        showToastNotification("Course Evaluation menu not found. The evaluation period may be off or closed.", "Evaluation Unavailable", "warning", 8000);
        await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, retryCount: 0 });
        return;
      }
      await appendLog(`Waiting for Course Evaluation menu (Retry ${retries}/4)...`);
      await chrome.storage.local.set({ retryCount: retries });
      setTimeout(safeRunAutomation, 1500);
      return;
    }

    // =========================================================================
    // 3. EVALUATION FORM PAGE (EvaluationForm.aspx - UCAM V3 + Legacy Support)
    // =========================================================================
    if (pathname.includes("evaluationform.aspx")) {
      clearRuntimeCredentials();
      await chrome.storage.local.set({ loginAttempts: 0 });

      showFloatingBadge("Processing Course Evaluation...");
      await appendLog("On Evaluation Form page.");
      await sleep(500);

      // Dismiss any leftover V3 "Saved" dialog from a previous action
      const preexistingDialog = readAndDismissV3Dialog();
      if (preexistingDialog && !preexistingDialog.isOk && preexistingDialog.body) {
        await appendLog(`Notice dialog dismissed: ${preexistingDialog.body}`);
      }

      const targetGrade = storage.targetGrade || "A";

      // Check portal status badge & V3 Evaluation Summary counters
      const statusElem = document.getElementById("ctl00_MainContainer_lblEvaluationStatus");
      const statusText = statusElem ? statusElem.textContent.trim() : "";
      const summaryStats = getV3SummaryStats();
      if (summaryStats) {
        await appendLog(
          `Portal Summary: Total ${summaryStats.total ?? "?"}, Completed ${summaryStats.completed ?? "?"}, Pending ${summaryStats.pending ?? "?"} (Status: '${statusText || "N/A"}')`
        );
      } else {
        await appendLog(`Current Portal Status: '${statusText}'`);
      }

      // If status is no longer Pending OR V3 Summary reports 0 pending courses
      const isCompletedByStatus = Boolean(statusText && !statusText.toLowerCase().includes("pending"));
      const isCompletedBySummary = Boolean(summaryStats && summaryStats.total > 0 && summaryStats.pending === 0);

      if (isCompletedByStatus || isCompletedBySummary) {
        const finalLabel = statusText || "Completed!";
        const msg = `🎉 Course Evaluation Status is '${finalLabel}'! All courses are completed!`;
        await appendLog(msg);
        await syncDetectedCoursesAndPruneSkipped([]);
        const totalDone = summaryStats?.total || (storage.evaluatedCourses || []).length || 1;
        await chrome.storage.local.set({
          isAutomating: false,
          currentStatus: msg,
          retryCount: 0,
          courseProgress: {
            current: totalDone,
            total: totalDone,
            remaining: 0,
            courseName: "All courses evaluated!",
            percent: 100
          }
        });
        triggerDualSideCelebration(finalLabel, targetGrade, {
          evaluatedCount: totalDone,
          remainingCount: 0
        });
        return;
      }

      // Check if Course Evaluation is turned off or closed by University Authority
      const containerText = (
        document.getElementById("ctl00_MainContainer_pnOnOff") ||
        document.getElementById("ctl00_MainContainer") ||
        document.body
      ).innerText || "";
      const isEvaluationOff =
        /course\s+evaluation\s+is\s+off/i.test(containerText) ||
        /evaluation\s+is\s+off\s+now/i.test(containerText) ||
        /evaluation\s+is\s+closed/i.test(containerText) ||
        /course\s+evaluation\s+is\s+not\s+(available|open|active)/i.test(containerText) ||
        /evaluation\s+period\s+is\s+(over|closed|ended)/i.test(containerText);

      if (isEvaluationOff) {
        const offMsg = "⚠️ Course evaluation is off now. The university evaluation period is currently inactive.";
        await appendLog(offMsg, true);
        showToastNotification(
          "Course evaluation is off now. The university has not opened or has closed the evaluation period.",
          "Evaluation Off",
          "warning",
          8000
        );
        await chrome.storage.local.set({
          isAutomating: false,
          currentStatus: offMsg,
          retryCount: 0,
          courseProgress: null
        });
        return;
      }

      // Check Course Dropdown
      const courseSelect = document.getElementById("ctl00_MainContainer_ddlAcaCalSection");
      if (!courseSelect) {
        const retries = (storage.retryCount || 0) + 1;
        if (retries > 4) {
          const errorMsg = "❌ Course selection dropdown not found on Evaluation Form.";
          await appendLog(errorMsg, true);
          showToastNotification("Course selection dropdown was not found on Evaluation Form.", "Form Load Error", "error", 8000);
          await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, retryCount: 0 });
          return;
        }
        await appendLog(`Course dropdown loading (Retry ${retries}/4)...`);
        await chrome.storage.local.set({ retryCount: retries });
        setTimeout(safeRunAutomation, 1500);
        return;
      }

      const evaluatedCourses = Array.isArray(storage.evaluatedCourses) ? [...storage.evaluatedCourses] : [];
      const completedMatchers = getCompletedTileMatchers();

      const validOptions = Array.from(courseSelect.options).filter(
        (opt) => opt.value !== "0_0" && opt.value !== "0" && opt.text.trim() !== "Select"
      );
      const pendingOptions = validOptions.filter((opt) => !isOptionCompletedByTile(opt.text, completedMatchers));

      // Always sync pending courses (clears stale courses when 0 remain) and prune stale skipped IDs
      const detectedCourses = pendingOptions.map((opt) => ({ id: opt.value, name: opt.text.trim() }));
      const skippedCourses = await syncDetectedCoursesAndPruneSkipped(detectedCourses);

      if (pendingOptions.length === 0) {
        if (evaluatedCourses.length > 0 || (summaryStats && summaryStats.completed > 0)) {
          const totalDone = summaryStats?.total || evaluatedCourses.length;
          const msg = `🎉 All ${totalDone} available courses evaluated!`;
          await appendLog(msg);
          await chrome.storage.local.set({
            isAutomating: false,
            currentStatus: msg,
            retryCount: 0,
            courseProgress: {
              current: totalDone,
              total: totalDone,
              courseName: "All courses evaluated!",
              percent: 100
            }
          });
          triggerDualSideCelebration(statusText || "Completed!", targetGrade);
          return;
        }

        const msg = "ℹ️ No registered courses available for evaluation.";
        await appendLog(msg);
        showFloatingBadge("No courses to evaluate.");
        await chrome.storage.local.set({ isAutomating: false, currentStatus: msg, courseProgress: null });
        return;
      }

      // Filter remaining active courses (excluding skipped and already evaluated in this run)
      const remainingActive = pendingOptions.filter(
        (opt) => !skippedCourses.includes(opt.value) && !evaluatedCourses.includes(opt.value)
      );

      const completedInRun = evaluatedCourses.length;
      const totalToEvaluate = completedInRun + remainingActive.length;

      if (totalToEvaluate === 0) {
        const msg = `ℹ️ All ${pendingOptions.length} courses were skipped based on your course checklist.`;
        await appendLog(msg);
        showToastNotification("All courses were skipped based on your checklist settings.", "All Courses Skipped", "info", 7000);
        await chrome.storage.local.set({ isAutomating: false, currentStatus: msg, courseProgress: null });
        return;
      }

      if (remainingActive.length === 0) {
        const skipCount = skippedCourses.filter((id) => pendingOptions.some((opt) => opt.value === id)).length;
        const summaryPending = summaryStats && typeof summaryStats.pending === "number" ? summaryStats.pending : 0;
        const remainingCount = Math.max(skipCount, summaryPending);
        const msg = remainingCount > 0
          ? `🎉 Evaluated ${completedInRun} selected course(s) (${remainingCount} left for manual review).`
          : `🎉 All ${totalToEvaluate} courses evaluated! Final check completed.`;
        await appendLog(msg);
        const finalProgress = {
          current: totalToEvaluate,
          total: totalToEvaluate,
          remaining: remainingCount,
          courseName: remainingCount > 0
            ? `${completedInRun} ${completedInRun === 1 ? "course" : "courses"} evaluated (${remainingCount} left)`
            : "All courses evaluated successfully!",
          percent: 100
        };
        await chrome.storage.local.set({ isAutomating: false, currentStatus: msg, retryCount: 0, courseProgress: finalProgress });
        triggerDualSideCelebration(statusText || "Completed!", targetGrade, {
          evaluatedCount: completedInRun,
          remainingCount
        });
        return;
      }

      const nextCourseOpt = remainingActive[0];
      const currentCourseNum = completedInRun + 1;
      const courseName = nextCourseOpt.text.trim();
      const progressPercent = Math.round((completedInRun / totalToEvaluate) * 100);
      const currentProgress = {
        current: currentCourseNum,
        total: totalToEvaluate,
        courseName: courseName,
        percent: progressPercent
      };
      await chrome.storage.local.set({ courseProgress: currentProgress });

      const courseToSkip = { id: nextCourseOpt.value, name: courseName };

      // Step 3a: Select course if not currently selected (triggers ASP.NET AJAX UpdatePanel postback)
      if (courseSelect.value !== nextCourseOpt.value) {
        await appendLog(`Selecting course (${currentCourseNum}/${totalToEvaluate}): ${courseName}...`);
        showFloatingBadge(`Selecting: ${courseName}`, false, currentProgress, courseToSkip);

        const prevPostbackId = lastPostbackId;
        courseSelect.value = nextCourseOpt.value;
        courseSelect.dispatchEvent(new Event("change", { bubbles: true }));

        const selectWait = await waitForAjaxPostback({
          prevPostbackId,
          timeoutMs: 12000,
          abortCourseId: nextCourseOpt.value,
          predicate: () => {
            const sel = document.getElementById("ctl00_MainContainer_ddlAcaCalSection");
            return Boolean(sel && sel.value === nextCourseOpt.value && getQuestionRadioGroups().length > 0);
          }
        });

        if (selectWait.stopped) {
          removeFloatingBadge();
          return;
        }
        if (selectWait.skipped) {
          skipRequestedCourseId = null;
          setTimeout(safeRunAutomation, 400);
          return;
        }

        // Re-check dropdown after UpdatePanel refresh
        const refreshedSelect = document.getElementById("ctl00_MainContainer_ddlAcaCalSection");
        if (!refreshedSelect || refreshedSelect.value !== nextCourseOpt.value) {
          const retries = (storage.retryCount || 0) + 1;
          if (retries > 4) {
            const errorMsg = `❌ Could not load evaluation form for course: ${courseName}.`;
            await appendLog(errorMsg, true);
            showToastNotification(errorMsg.replace(/^❌\s*/, ""), "Course Load Failed", "error", 7000);
            await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, retryCount: 0 });
            return;
          }
          await appendLog(`Waiting for course form to load (Retry ${retries}/4)...`);
          await chrome.storage.local.set({ retryCount: retries });
          setTimeout(safeRunAutomation, 1200);
          return;
        }
      }

      // Step 3b: Locate question radio groups (supports V3 pill-options for Theory, Lab, and Business)
      const radioGroups = getQuestionRadioGroups();

      if (radioGroups.length === 0) {
        const retries = (storage.retryCount || 0) + 1;
        if (retries > 5) {
          const errorMsg = `❌ Questions table failed to load for course: ${courseName}.`;
          await appendLog(errorMsg, true);
          showToastNotification(`Questions table failed to load for ${courseName}.`, "Questions Load Error", "error", 8000);
          await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, retryCount: 0 });
          return;
        }
        await appendLog(`Waiting for question table to load from server (Retry ${retries}/5)...`);
        await chrome.storage.local.set({ retryCount: retries });
        setTimeout(safeRunAutomation, 1500);
        return;
      }

      // Reset retry count once question table is loaded
      await chrome.storage.local.set({ retryCount: 0 });

      // 1. Select Expected Grade
      const gradeSelect = document.getElementById("ctl00_MainContainer_ddlExpectedGrade");
      if (gradeSelect) {
        const hasTargetOption = Array.from(gradeSelect.options).some((opt) => opt.value === targetGrade);
        const chosenGrade = hasTargetOption ? targetGrade : "A";
        await appendLog(`Setting Expected Grade: '${chosenGrade}'`);
        gradeSelect.value = chosenGrade;
        gradeSelect.dispatchEvent(new Event("change", { bubbles: true }));
        await sleep(300);
      }

      // 2. Answer all inquiry groups with '5 - Strongly Agree' (or highest available option)
      await appendLog(`Evaluating course (${currentCourseNum}/${totalToEvaluate}): ${courseName} - Answering ${radioGroups.length} questions...`);
      showFloatingBadge(`Filling ${radioGroups.length} questions...`, false, currentProgress, courseToSkip);

      for (let i = 0; i < radioGroups.length; i++) {
        // Respect mid-course Stop or Skip immediately
        if (skipRequestedCourseId === nextCourseOpt.value) {
          skipRequestedCourseId = null;
          setTimeout(safeRunAutomation, 400);
          return;
        }
        const liveState = await chrome.storage.local.get(["isAutomating"]);
        if (!liveState.isAutomating) {
          removeFloatingBadge();
          return;
        }

        const preferredRadio = pickPreferredRadio(radioGroups[i]);
        selectRadioOption(preferredRadio);
        await sleep(90);
      }

      // Final Stop/Skip check right before submitting
      if (skipRequestedCourseId === nextCourseOpt.value) {
        skipRequestedCourseId = null;
        setTimeout(safeRunAutomation, 400);
        return;
      }
      const preSaveState = await chrome.storage.local.get(["isAutomating"]);
      if (!preSaveState.isAutomating) {
        removeFloatingBadge();
        return;
      }

      // Re-verify Expected Grade didn't reset
      const liveGradeSelect = document.getElementById("ctl00_MainContainer_ddlExpectedGrade");
      if (liveGradeSelect && (liveGradeSelect.value === "0" || !liveGradeSelect.value)) {
        const fallbackGrade = Array.from(liveGradeSelect.options).some((opt) => opt.value === targetGrade)
          ? targetGrade
          : "A";
        liveGradeSelect.value = fallbackGrade;
        liveGradeSelect.dispatchEvent(new Event("change", { bubbles: true }));
      }

      await appendLog(`All ${radioGroups.length} questions answered for (${currentCourseNum}/${totalToEvaluate}): ${courseName}. Preparing to save...`);
      await sleep(450);

      // 3. Locate visible Save button (Theory, Lab, or Business)
      const saveBtn = findSaveButton();
      if (!saveBtn) {
        const errorMsg = "❌ Could not locate 'Save' button on Evaluation Form.";
        await appendLog(errorMsg, true);
        showToastNotification("Could not locate the Save button on the Evaluation Form.", "Save Button Missing", "error", 8000);
        await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, retryCount: 0 });
        return;
      }

      const prevCompletedCount = summaryStats && typeof summaryStats.completed === "number" ? summaryStats.completed : null;

      // 4. Optimistically persist progress BEFORE click (handles full-page reload cleanly; rolled back on AJAX error/timeout)
      const updatedEvaluated = [...evaluatedCourses, nextCourseOpt.value];
      const postSubmitPercent = Math.round((updatedEvaluated.length / totalToEvaluate) * 100);
      const updatedProgress = {
        current: currentCourseNum,
        total: totalToEvaluate,
        courseName: courseName,
        percent: postSubmitPercent
      };
      await chrome.storage.local.set({ evaluatedCourses: updatedEvaluated, courseProgress: updatedProgress });

      // 5. Click Save and await ASP.NET AJAX UpdatePanel + V3 Dialog response
      await appendLog(`Saving evaluation for (${currentCourseNum}/${totalToEvaluate}): '${courseName}'...`);
      showFloatingBadge(`Saving: ${courseName}...`, false, updatedProgress);

      try {
        saveBtn.scrollIntoView({ behavior: "smooth", block: "center" });
      } catch (e) {}
      await sleep(350);

      lastPageAlertMessage = null;
      const prevSavePostbackId = lastPostbackId;
      saveBtn.click();

      const saveWait = await waitForAjaxPostback({
        prevPostbackId: prevSavePostbackId,
        timeoutMs: 15000,
        predicate: () => {
          const ov = document.getElementById("evMsgOverlay");
          return Boolean((ov && ov.classList.contains("open")) || getVisibleToastrError());
        }
      });

      if (saveWait.stopped) {
        removeFloatingBadge();
        return;
      }

      // Handle V3 EvShowMessage dialog (Saved vs Notice/Alert)
      const dialogRes = readAndDismissV3Dialog();
      if (dialogRes) {
        const msgCombined = `${dialogRes.title} ${dialogRes.body}`.trim();
        const looksSuccessful = dialogRes.isOk || /saved|success|submitted|completed|already/i.test(msgCombined);
        if (!looksSuccessful) {
          await chrome.storage.local.set({
            evaluatedCourses: evaluatedCourses,
            isAutomating: false,
            currentStatus: `❌ Save failed for ${courseName}: ${dialogRes.body || dialogRes.title}`
          });
          await appendLog(`❌ Portal rejected save for '${courseName}': ${dialogRes.body || dialogRes.title}`, true);
          showToastNotification(
            dialogRes.body || `Could not save evaluation for ${courseName}.`,
            dialogRes.title || "Save Failed",
            "error",
            8000
          );
          return;
        }
        await appendLog(`✅ Saved '${courseName}'${dialogRes.body ? ` — ${dialogRes.body}` : ""}`);
      }

      // Check Toastr error notification
      const toastrErr = getVisibleToastrError();
      if (toastrErr) {
        await chrome.storage.local.set({
          evaluatedCourses: evaluatedCourses,
          isAutomating: false,
          currentStatus: `❌ Save failed for ${courseName}: ${toastrErr}`
        });
        await appendLog(`❌ Portal error for '${courseName}': ${toastrErr}`, true);
        showToastNotification(toastrErr, "Save Error", "error", 8000);
        return;
      }

      // Check ASP.NET AJAX transport error
      if (saveWait.error) {
        await chrome.storage.local.set({
          evaluatedCourses: evaluatedCourses,
          isAutomating: false,
          currentStatus: `❌ Server error while saving ${courseName}: ${saveWait.error}`
        });
        await appendLog(`❌ ASP.NET AJAX error: ${saveWait.error}`, true);
        showToastNotification(saveWait.error, "Server Error", "error", 8000);
        return;
      }

      // If AJAX save timed out without any dialog/postback, verify whether course was actually saved before advancing
      if (saveWait.timedOut && !dialogRes) {
        const stillPending = getPendingCoursesFromPage().some((c) => c.id === nextCourseOpt.value);
        const postSummary = getV3SummaryStats();
        const summaryAdvanced =
          prevCompletedCount !== null &&
          postSummary &&
          typeof postSummary.completed === "number" &&
          postSummary.completed > prevCompletedCount;

        if (stillPending && !summaryAdvanced) {
          const timeoutMsg = `❌ Save timed out for '${courseName}'. No confirmation received from UCAM.`;
          await chrome.storage.local.set({
            evaluatedCourses: evaluatedCourses,
            isAutomating: false,
            currentStatus: timeoutMsg
          });
          await appendLog(timeoutMsg, true);
          showToastNotification(
            `Save request timed out for ${courseName}. Please check UCAM and try again.`,
            "Save Timeout",
            "error",
            8000
          );
          return;
        }
      }

      // Continue seamlessly to the next course without needing a full page reload
      setTimeout(safeRunAutomation, 600);
      return;
    }
  } catch (err) {
    const errorMsg = `❌ Unexpected Error: ${err.message || err}`;
    console.error("[UCAM Automator]", err);
    await appendLog(errorMsg, true);
    removeFloatingBadge();
    await chrome.storage.local.set({ isAutomating: false, currentStatus: errorMsg, lastError: errorMsg, courseProgress: null });
    clearRuntimeCredentials();
    showToastNotification(err.message || "An unexpected error occurred. Please contact support.", "Unexpected Error", "error");
  }
}

// Concurrency guard to prevent multiple automation runners from overlapping
let isRunningAutomation = false;

async function safeRunAutomation() {
  if (isRunningAutomation) return;
  isRunningAutomation = true;
  setPageAutomationActive(true);
  removeQuickActionButton();
  try {
    await runAutomation();
  } finally {
    isRunningAutomation = false;
    setPageAutomationActive(false);
    // Re-render quick launch button if automation is idle and on authenticated page
    chrome.storage.local.get(["isAutomating"], (st) => {
      if (!st.isAutomating) renderQuickActionButton();
    });
  }
}

// React to direct messages from background or popup
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.action === "TRIGGER_AUTOMATION") {
    skipRequestedCourseId = null;
    safeRunAutomation();
    sendResponse({ status: "ok" });
  } else if (msg && msg.action === "GET_COURSES") {
    const onEvalForm = isOnEvaluationFormWithData();
    const courses = onEvalForm ? getPendingCoursesFromPage() : [];
    if (onEvalForm) {
      syncDetectedCoursesAndPruneSkipped(courses);
    }
    sendResponse({ onEvalForm, courses });
  }
});

// React to storage changes (e.g. Stop clicked or Start clicked)
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local") {
    if (changes.isAutomating) {
      if (changes.isAutomating.newValue === true) {
        skipRequestedCourseId = null;
        removeQuickActionButton();
        safeRunAutomation();
      } else if (changes.isAutomating.newValue === false) {
        skipRequestedCourseId = null;
        setPageAutomationActive(false);
        removeFloatingBadge();
        renderQuickActionButton();
      }
    }
  }
});

// Automatically trigger on page load
function initPage() {
  // Sync pending courses (including clearing list when 0 remain) if student is on Evaluation Form
  if (isOnEvaluationFormWithData()) {
    syncDetectedCoursesAndPruneSkipped(getPendingCoursesFromPage());
  }

  chrome.storage.local.get(["isAutomating"], (data) => {
    if (data.isAutomating) {
      safeRunAutomation();
    } else {
      setPageAutomationActive(false);
      renderQuickActionButton();
    }
  });
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initPage);
} else {
  initPage();
}
