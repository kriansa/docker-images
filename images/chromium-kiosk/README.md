# chromium-kiosk

A container that streams a browser to Moonlight clients. It runs a headless
[labwc](https://labwc.github.io/) session with Chromium in kiosk mode, and
[Sunshine](https://docs.lizardbyte.dev/projects/sunshine/) encodes that session with NVENC and
serves it over Moonlight's protocol. Everything except the browser is the same as `firefox-kiosk`,
and that image's README explains those parts: why Fedora, labwc and s6-overlay, why host networking,
how configuration is seeded or enforced, and how to run and verify it.

Published as `ghcr.io/kriansa/docker-images/chromium-kiosk`, tagged with its build date, by the
same CI as `firefox-kiosk`. The registry keeps only the two newest builds, so a deployment pinned to
an older date can no longer pull it.

## Why Chromium

It replaced `firefox-kiosk` on a wall display whose browser grew its main process by roughly 2 GB a
day on a page playing live video, until the container ran out of memory. In the first day of the
trial, Chromium's processes levelled off within a few hours.


On Wayland, Firefox does its GPU drawing, and runs NVIDIA's driver, inside its main process.
Chromium does both in a separate GPU process. Whatever is leaking, that changes the outcome: if
the leak is in Firefox's own code, Chromium does not have it; if it is in NVIDIA's driver, it
grows in the GPU process, which Chromium restarts without closing the page.

Fedora's `chromium` package rather than ungoogled-chromium: same engine and the same NVIDIA
limits, but maintained by the distribution and updated within days of an upstream security release.
ungoogled-chromium for Fedora is one volunteer's repository with gaps of weeks between builds. The
Google services it removes are turned off here by policy.

## The contract

Same as `firefox-kiosk`, with these differences:

| | |
|---|---|
| Browser profile | **`/data/chromium`** (Firefox used `/data/firefox`; the two can share a volume) |
| GPU-specific flags | **`$KIOSK_BROWSER_FLAGS`**, appended to the browser's command line. On NVIDIA this must include `--enable-features=VaapiOnNvidiaGPUs`, or video decodes on the CPU without any error |
| Default app and host names | `Chromium` and `chromium-kiosk` |
| Screen rotation | **`$KIOSK_OUTPUT_TRANSFORM`** (`normal`, `90`, `180`, `270`). The page is laid out rotated and the stream sent already turned, for a monitor mounted on its side. Clients that are not rotated see it sideways; see the Dockerfile comment |
| Automatic recovery | **`$KIOSK_RELOAD_ON_STATUS`**, **`$KIOSK_HEALTH_CHECK_FILE`**, **`$KIOSK_HEALTH_CHECK_SECONDS`** — see below |

## Automatic recovery

An unattended wall display has nobody to press F5. A small extension, built into the image and
loaded at every start, reloads the page in two situations:

- **The page failed to load.** Its final status, after redirects, matches `$KIOSK_RELOAD_ON_STATUS`
  (default `4xx 5xx`), or no response arrived at all. The case this exists for: after a host reboot
  the browser comes up before the site behind the reverse proxy does, loads the proxy's 502 page,
  and without this would show it until someone intervened.
- **The deployment's health check says the page is stuck.** `$KIOSK_HEALTH_CHECK_FILE` names a
  JavaScript file that runs inside the page every `$KIOSK_HEALTH_CHECK_SECONDS` (60 by default, 30
  at the least). It is the body of an async function: `return true` to have the page reloaded. It
  runs among the page's own scripts and can keep state between runs on `window`, which a reload
  clears. A page gets two minutes after loading before its check counts.

  `return "home"` instead goes back to `$STREAM_HOME_URL`, for a page that reloading would only
  show again. The case this exists for: a sign-in gateway that loses track of where it was meant to
  send the browser after a login, and leaves it on the gateway's own landing page.

Retries wait 10 s, 30 s, 60 s, 120 s, then every 5 min, and start over once the page loads and
passes its check. Going home counts as a retry like any reload. No reload happens within a minute of any keyboard or pointer input, so a viewer
is never interrupted. A check that throws is logged and otherwise ignored rather than treated as
"stuck", so a broken check cannot reload the page forever. If the check cannot run at all twice
in a row — the page's process crashed — that counts as stuck.

What a reload cannot fix is a page that sends the kiosk to a login screen: that needs someone to
sign in. The recovery deliberately has no rule for it.

Every decision is logged with the prefix `kiosk-recovery:`:

```sh
podman logs <container> 2>&1 | grep kiosk-recovery
```

The extension is assembled under `$XDG_RUNTIME_DIR` by `build-kiosk-extension` each time the
browser starts, so a changed check takes effect on the next browser start (or container restart).
The extension's own code needs one more step to do the same. Chromium keeps a copy of its background
script in the browser profile and goes on running that copy after the image has moved on, so
`chromium-loop` deletes the copy (`Default/Service Worker` in the profile) before every start.

## Lockdown

`rootfs/etc/chromium/policies/managed/kiosk.json` is read on every start and cannot be changed from
inside the browser, which matters on a machine anyone who can pair a Moonlight client can drive.
JSON allows no comments, so the reasons are here:

- **No accounts, sync, guest or incognito windows, or extra profiles**: there is one user, and it is
  the wall display.
- **Developer tools disabled**: they would let whoever drives the stream run scripts as the logged-in
  page.
- **No password manager, autofill, translation, spell check or search suggestions**: each one can
  put a prompt or a bar on screen that nobody is there to dismiss.
- **Safe Browsing and usage reports off**: the kiosk opens one page on the local network, and these
  only contact Google.
- **Autoplay allowed and hardware acceleration forced on**: video must start with nobody present to
  click, and must decode on the GPU.
- **`RestoreOnStartup: 5`**: start on the page given on the command line, never on the previous
  session's tabs.

## Verifying

The checks in `firefox-kiosk`'s README for Sunshine, input and the screen apply unchanged. For the
browser, use these instead of Firefox's codec log:

```sh
# Hardware decode actually in use: the browser's GPU process must show a non-zero "dec" column
# while camera tiles are playing. Chromium falls back to the CPU silently, so this is the check
# that catches it. nvidia-smi names processes after the last path on their command line, so the
# GPU process is listed as "renderD128 --cr...", not as chromium.
nvidia-smi pmon -c 3 -s u

# The security sandbox is active. Run inside the container. A page process (renderer) must show
# one more number on its NSpid line than the main browser process: that extra number is the process
# namespace the sandbox put it in. Seccomp alone proves nothing here — podman applies a filter to
# every process in the container, so it reads 2 for the main process as well.
loop=$(pgrep -f "^/bin/sh /usr/local/bin/chromium-loop")
browser=$(pgrep -P "$loop")
renderer=$(pgrep -f -- "--type=renderer" | head -1)
grep -E "^NSpid|^Seccomp:" /proc/$browser/status /proc/$renderer/status
```

The main browser process is the loop's child, found as above. Fedora's launcher starts it under the
name `/bin/chromium-browser`, so a pattern like `chromium-browser/chromium-browser` matches its
helper processes instead of it.
