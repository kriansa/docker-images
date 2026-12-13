// Runs inside every page the kiosk shows, separately from the page's own scripts. It tells the
// background script two things it cannot see for itself.

// How the page load went. The status is read from the page's own record of its load rather than
// from the network, because a page served by its own service worker never touches the network but
// still has a status here. Browser error pages (no network at all) do not run this script; the
// background script catches those through webNavigation instead.
const navigation = performance.getEntriesByType("navigation")[0];
chrome.runtime.sendMessage({
  type: "loaded",
  status: navigation ? navigation.responseStatus : 0,
  url: location.href,
});

// That someone is using the kiosk. A reload must never land while a viewer is clicking or typing,
// so every input event counts. Reported at most every five seconds: the background script only
// needs to know roughly when input last happened.
let lastReport = 0;
for (const type of ["pointermove", "pointerdown", "keydown", "wheel", "touchstart"]) {
  addEventListener(type, () => {
    const now = Date.now();
    if (now - lastReport < 5000) return;
    lastReport = now;
    chrome.runtime.sendMessage({ type: "activity" });
  }, { capture: true, passive: true });
}
