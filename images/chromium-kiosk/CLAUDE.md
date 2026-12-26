# chromium-kiosk — agent notes

See [README.md](README.md) for what this image is and why it exists. Everything except the browser
is shared with [`firefox-kiosk`](../firefox-kiosk): its CLAUDE.md lists the traps in labwc, Sunshine,
s6 and the volume layout, and every one of those that does not mention Firefox applies here too.
This file lists only what is different.

## Symptom → cause

**Camera tiles play, but CPU is high and `nvidia-smi pmon` shows no decoding.** Chromium has decided
not to use VA-API. On NVIDIA it refuses unless `--enable-features=VaapiOnNvidiaGPUs` is in
`$KIOSK_BROWSER_FLAGS`, and it says nothing when it falls back. The flag is supplied by the
deployment, not baked in, so that the image stays free of vendor-specific settings.

**The browser never appears, and its log mentions the profile being in use.** A killed Chromium leaves
`Singleton*` lock files in its profile naming a process number, and after a container restart that
number can belong to some other live process. `chromium-loop` deletes them before every start; do
not remove that step.

**The browser starts fullscreen and then drops out of it.** Someone has added a labwc window rule that
toggles fullscreen, as `firefox-kiosk` has. labwc's only fullscreen action is a toggle, so on a
window that already asked for fullscreen it does the opposite. Chromium's `--kiosk` handles
fullscreen by itself.

**The browser runs through Xwayland.** `--ozone-platform=wayland` was dropped from `chromium-loop`.
labwc exports `DISPLAY` for its own Xwayland, so Chromium can pick X11 when it is not told otherwise.

**Killing "the browser" by name kills a helper instead.** Fedora's launcher starts the main process
under the name `/bin/chromium-browser`; only its helper processes carry the real binary path. Find
the main process as the child of `chromium-loop` (README → Verifying).

**Flags in `/etc/chromium/chromium.conf` have no effect.** Fedora's launcher reads that file, but it
throws away every flag and feature the file sets whenever `systemd-detect-virt` does not answer
`none`, which inside a container it never does. Only the flags `chromium-loop` passes, plus the
file's `--disable-features` list, reach the browser.

**The recovery extension does nothing, or nothing it does shows in the log.** Two separate causes.
If `kiosk-recovery:` lines are missing entirely, `--enable-logging=stderr --log-level=0` was dropped
from `chromium-loop`: Chromium only copies extension console output to stderr at that level, and
it prints every line at INFO whichever console method wrote it. If the extension really is idle,
check `$XDG_RUNTIME_DIR/kiosk-extension/config.json`, which `build-kiosk-extension` writes from the
environment and logs to stderr about whenever it drops a setting it cannot use.

**The health check never triggers, however stuck the page is.** Chromium lets an extension run
code only from its own files, never from a string, which is why `build-kiosk-extension` copies the
deployment's check into `check.js`. Editing the mounted file changes nothing until the browser
restarts and the extension is rebuilt. Also remember the two-minute grace after every load.

**A change to `background.js` ships in a new image, and the kiosk behaves as before.** Chromium is
running the copy it saved in the profile when it first loaded the extension. `chromium-loop` deletes
`/data/chromium/Default/Service Worker` before every start to prevent this; do not remove that step,
and do not swap it for a version bump in `manifest.json`, which was tested and changes nothing. The
files on disk look right while this happens, so comparing them proves nothing. Compare the line
number that ends each `kiosk-recovery:` log line, `background.js (26)`, with the line `console.error`
is on in the source.

**A reload storm, or the opposite, reloads that never come.** Do not replace the alarms in
`background.js` with timers. Chromium stops an extension's background script whenever it is idle,
which discards timers and variables alike; only alarms and `chrome.storage.session` survive that.

## Things that look wrong and are not

- **D-Bus connection errors at every start.** The image has no D-Bus, and Chromium works without it.
