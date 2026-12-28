/**
 * UIU UCAM Course Evaluation Automator - Background Service Worker
 * Author: Irfan Haider Abir
 * Copyright (C) 2026 Irfan Haider Abir. All rights reserved.
 *
 * Zero-telemetry, 100% client-side execution scoped strictly to https://ucam.uiu.ac.bd/*
 */

const UCAM_ORIGIN = "https://ucam.uiu.ac.bd";

// In-memory fallback if chrome.storage.session is unavailable in an older runtime
let fallbackSessionCreds = null;

async function setSessionCredentials(userId, password) {
  const creds = { userId: userId || "", password: password || "" };
  fallbackSessionCreds = creds;
  if (chrome.storage && chrome.storage.session) {
    await chrome.storage.session.set({ runtimeUserId: creds.userId, runtimePassword: creds.password });
  }
}

async function getSessionCredentials() {
  if (chrome.storage && chrome.storage.session) {
    const data = await chrome.storage.session.get(["runtimeUserId", "runtimePassword"]);
    if (data.runtimeUserId || data.runtimePassword) {
      return { userId: data.runtimeUserId || "", password: data.runtimePassword || "" };
    }
  }
  return fallbackSessionCreds || { userId: "", password: "" };
}

async function clearSessionCredentials() {
  fallbackSessionCreds = null;
  if (chrome.storage && chrome.storage.session) {
    try {
      await chrome.storage.session.remove(["runtimeUserId", "runtimePassword"]);
    } catch (e) {}
  }
  // Ensure no legacy runtime password remains on disk
  try {
    await chrome.storage.local.remove(["password"]);
  } catch (e) {}
}

function isUcamOriginUrl(url) {
  if (!url) return false;
  try {
    return new URL(url).origin === UCAM_ORIGIN;
  } catch (e) {
    return false;
  }
}

function isAuthenticatedUcamUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    return (
      parsed.origin === UCAM_ORIGIN &&
      path !== "/" &&
      path !== "" &&
      !path.includes("login.aspx")
    );
  } catch (e) {
    return false;
  }
}

function isUcamLoginUrl(url) {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.toLowerCase();
    return parsed.origin === UCAM_ORIGIN && (path === "/" || path === "" || path.includes("login.aspx"));
  } catch (e) {
    return false;
  }
}

function triggerOrReloadTab(tabId) {
  chrome.tabs.sendMessage(tabId, { action: "TRIGGER_AUTOMATION" }, (resp) => {
    if (chrome.runtime.lastError || !resp || resp.status !== "ok") {
      // Content script is missing or invalidated (e.g. tab was open before extension reload/install).
      // Reload the active UCAM tab so the browser injects a fresh content script, which auto-resumes via storage.
      chrome.storage.local.set(
        {
          currentStatus: "Refreshing UCAM tab to connect extension...",
          logs: ["Starting automation...", "Refreshing UCAM tab to connect extension..."]
        },
        () => {
          chrome.tabs.reload(tabId);
        }
      );
    }
  });
}

// Clean up any legacy telemetry or runtime password keys on install/update
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.remove(["password", "gaClientId", "gaSessionData"]);
  clearSessionCredentials();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // Strict sender check: accept messages only from this extension
  if (!sender || sender.id !== chrome.runtime.id || !message || typeof message.action !== "string") {
    return false;
  }

  // Control messages are restricted to extension UI pages (popup), never content scripts
  if (message.action === "START_AUTOMATION") {
    if (sender.tab) {
      sendResponse({ status: "rejected" });
      return false;
    }

    const { userId, password, targetGrade, isSessionActive } = message.payload || {};

    (async () => {
      if (!isSessionActive && (userId || password)) {
        await setSessionCredentials(userId, password);
      } else {
        await clearSessionCredentials();
      }

      // Persist non-sensitive automation state (never write runtime password to persistent disk storage)
      await chrome.storage.local.remove(["password"]);
      await chrome.storage.local.set({
        isAutomating: true,
        targetGrade: targetGrade || "A",
        evaluatedCourses: [],
        currentStatus: "Starting automation...",
        logs: ["Starting automation..."],
        loginAttempts: 0,
        retryCount: 0,
        courseProgress: null
      });

      chrome.tabs.query({ active: true, currentWindow: true }, (activeTabs) => {
        const activeTab = activeTabs && activeTabs[0];
        const isActiveUcam = activeTab && isAuthenticatedUcamUrl(activeTab.url);

        if (isSessionActive || isActiveUcam) {
          if (activeTab) {
            triggerOrReloadTab(activeTab.id);
          }
        } else {
          chrome.tabs.query({ url: "https://ucam.uiu.ac.bd/*" }, (tabs) => {
            if (tabs && tabs.length > 0) {
              const authTab = tabs.find((t) => isAuthenticatedUcamUrl(t.url));
              if (authTab) {
                chrome.tabs.update(authTab.id, { active: true }, () => {
                  triggerOrReloadTab(authTab.id);
                });
              } else {
                const tab = tabs[0];
                chrome.tabs.update(tab.id, { active: true, url: `${UCAM_ORIGIN}/` });
              }
            } else {
              chrome.tabs.create({ url: `${UCAM_ORIGIN}/`, active: true });
            }
          });
        }
      });

      sendResponse({ status: "started" });
    })();

    return true;
  }

  if (message.action === "STOP_AUTOMATION") {
    if (sender.tab) {
      sendResponse({ status: "rejected" });
      return false;
    }

    (async () => {
      await clearSessionCredentials();
      await chrome.storage.local.set({
        isAutomating: false,
        currentStatus: "Stopped by user.",
        loginAttempts: 0,
        retryCount: 0,
        courseProgress: null
      });
      sendResponse({ status: "stopped" });
    })();

    return true;
  }

  // Scoped credential retrieval: only granted to a UCAM login page while automation is actively running
  if (message.action === "GET_LOGIN_CREDENTIALS") {
    if (!sender.tab || !isUcamLoginUrl(sender.tab.url)) {
      sendResponse({ userId: "", password: "" });
      return false;
    }

    (async () => {
      const state = await chrome.storage.local.get(["isAutomating"]);
      if (!state.isAutomating) {
        sendResponse({ userId: "", password: "" });
        return;
      }
      const creds = await getSessionCredentials();
      sendResponse(creds);
    })();

    return true;
  }

  // Clear in-memory runtime credentials as soon as login succeeds or errors
  if (message.action === "CLEAR_LOGIN_CREDENTIALS") {
    if (sender.tab && !isUcamOriginUrl(sender.tab.url)) {
      sendResponse({ status: "rejected" });
      return false;
    }

    (async () => {
      await clearSessionCredentials();
      sendResponse({ status: "cleared" });
    })();

    return true;
  }

  return false;
});
