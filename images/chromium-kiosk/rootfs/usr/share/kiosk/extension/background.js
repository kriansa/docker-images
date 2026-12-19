// Reload the kiosk page when it failed to load, or when the deployment's health check says it is
// stuck — so an unattended wall display recovers by itself instead of showing an error forever.
// The check can also ask to go back to the start page instead, for a page that a reload would only
// show again.
//
// config.json and check.js are written next to this file by build-kiosk-extension at every browser
// start, from the container's environment. See the README's "Automatic recovery" section.

// Waits between consecutive reloads, in seconds. A server that is down for an hour gets a retry
// every five minutes rather than a reload storm; one that comes back quickly is picked up within
// seconds. The count starts over once a page loads and passes its health check.
const RETRY_DELAYS = [10, 30, 60, 120, 300];

// A freshly loaded page is not judged by the health check until it has had this long to settle.
// Video tiles come up one at a time, and one still black thirty seconds after a load is often
// fine a minute later.
const LOAD_GRACE_SECONDS = 120;

// No reload while someone has used the kiosk within this many seconds; it waits for them to stop.
const ACTIVITY_GRACE_SECONDS = 60;

const config = fetch(chrome.runtime.getURL("config.json")).then((r) => r.json());

// Each line is prefixed so it can be found in the container log among Chromium's own output.
function log(message) {
  console.error(`kiosk-recovery: ${message}`);
}

// The browser stops this script whenever it is idle and starts it again on the next event, so
// anything that must survive between events lives in session storage, not in variables.
// `action` is what the pending "reload" alarm will do when it fires: "reload" the page, or go
// "home" to the start page.
const DEFAULT_STATE = {
  failures: 0, checkErrors: 0, lastActivity: 0, loadedAt: 0, tabId: null, action: "reload",
};

async function state() {
  const { state } = await chrome.storage.session.get("state");
  return { ...DEFAULT_STATE, ...state };
}

async function update(changes) {
  const next = { ...(await state()), ...changes };
  await chrome.storage.session.set({ state: next });
  return next;
}

// "5xx" matches any 5xx status, "502" only that one.
function statusMatches(status, patterns) {
  const code = String(status);
  return patterns.some((p) => p.length === 3 && [...p].every((c, i) => c === "x" || c === code[i]));
}

async function scheduleReload(tabId, reason, action = "reload") {
  if (await chrome.alarms.get("reload")) return;
  const s = await state();
  const delay = RETRY_DELAYS[Math.min(s.failures, RETRY_DELAYS.length - 1)];
  await update({ failures: s.failures + 1, tabId, action });
  log(`${reason}; ${action === "home" ? "going to the start page" : "reloading"} in ${delay}s`);
  await chrome.alarms.create("reload", { when: Date.now() + delay * 1000 });
}

async function reload() {
  const s = await state();
  const activeUntil = s.lastActivity + ACTIVITY_GRACE_SECONDS * 1000;
  if (Date.now() < activeUntil) {
    log("someone is using the kiosk; postponing the reload");
    await chrome.alarms.create("reload", { when: activeUntil });
    return;
  }
  const tabId = s.tabId ?? (await currentTabId());
  if (tabId == null) return;
  if (s.action === "home") {
    const { homeUrl } = await config;
    log(`going to the start page, ${homeUrl}`);
    await chrome.tabs.update(tabId, { url: homeUrl })
      .catch((e) => log(`going to the start page failed: ${e.message}`));
  } else {
    log("reloading");
    await chrome.tabs.reload(tabId).catch((e) => log(`reload failed: ${e.message}`));
  }
}

async function currentTabId() {
  const [tab] = await chrome.tabs.query({ active: true });
  return tab ? tab.id : null;
}

async function runHealthCheck() {
  const cfg = await config;
  if (!cfg.healthCheck || (await chrome.alarms.get("reload"))) return;

  const s = await state();
  if (Date.now() - s.loadedAt < LOAD_GRACE_SECONDS * 1000) return;
  const tabId = await currentTabId();
  if (tabId == null) return;

  let outcome;
  try {
    // world MAIN: the check runs among the page's own scripts, so it can see their state.
    const [injection] = await chrome.scripting.executeScript({
      target: { tabId }, files: ["check.js"], world: "MAIN",
    });
    outcome = injection ? injection.result : undefined;
  } catch (e) {
    // The check could not run at all, which means the page's process has crashed or the tab is
    // showing one of the browser's own pages. Twice in a row is enough to act on.
    const checkErrors = s.checkErrors + 1;
    await update({ checkErrors });
    if (checkErrors >= 2) await scheduleReload(tabId, `health check could not run (${e.message})`);
    return;
  }

  if (outcome && typeof outcome === "object" && "error" in outcome) {
    // A broken check must not reload the page forever; say so and leave the page alone.
    log(`health check threw: ${outcome.error}`);
    await update({ checkErrors: 0 });
  } else if (outcome === true) {
    await update({ checkErrors: 0 });
    await scheduleReload(tabId, "health check reports the page is stuck");
  } else if (outcome === "home") {
    await update({ checkErrors: 0 });
    await scheduleReload(tabId, "health check reports a page a reload cannot fix", "home");
  } else {
    await update({ failures: 0, checkErrors: 0 });
  }
}

chrome.runtime.onMessage.addListener((message, sender) => {
  (async () => {
    const cfg = await config;
    const tabId = sender.tab ? sender.tab.id : null;
    if (message.type === "activity") {
      await update({ lastActivity: Date.now() });
    } else if (message.type === "loaded") {
      if (statusMatches(message.status, cfg.reloadOnStatus)) {
        await scheduleReload(tabId, `${message.url} answered ${message.status}`);
      } else {
        const s = await state();
        if (s.failures > 0) log(`${message.url} loaded (${message.status}) after ${s.failures} reloads`);
        // Without a health check, a good load is the only evidence the page recovered.
        await update(cfg.healthCheck ? { loadedAt: Date.now(), tabId } : { loadedAt: Date.now(), tabId, failures: 0 });
      }
    }
  })();
});

// Pages that never arrived (server unreachable, name not found) show the browser's own error page,
// where page.js does not run. ERR_ABORTED is a navigation cancelled by another one, not a failure.
chrome.webNavigation.onErrorOccurred.addListener(async (details) => {
  const cfg = await config;
  if (details.frameId !== 0 || details.error === "net::ERR_ABORTED" || cfg.reloadOnStatus.length === 0) return;
  await scheduleReload(details.tabId, `${details.url} could not be loaded (${details.error})`);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === "reload") reload();
  if (alarm.name === "health-check") runHealthCheck();
});

// Runs every time the browser starts this script, so the periodic check always exists exactly once.
config.then(async (cfg) => {
  if (cfg.healthCheck && !(await chrome.alarms.get("health-check"))) {
    await chrome.alarms.create("health-check", { periodInMinutes: cfg.healthCheckSeconds / 60 });
  }
});
