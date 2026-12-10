# Tide16 Remote

A lightweight, self-hosted web app - forked and modified from rocketale's - for controlling a [miniDSP Tide16](https://www.minidsp.com/products/tide-series/tide16) from your phone — presets, scenes, sources, volume, mute, Dirac Live toggles, Bluetooth pairing, and live output metering — plus a full diagnostic **Status** page that exercises just about every read endpoint the Tide16's [WebSocket API](https://docs.minidsp.com/product-manuals/tide16/websocket-api/index.html) exposes.

Added to Rocketale's version:
***The added tab for Diagnostics provides detailed logging, Atmos/Overhead/Height playback focused automated triage, stream triage and general config triage with the ability to use *get_* and *set_* .json injection to query and change configure playback on the fly. The export function will aid with captured stream and playback data for MiniDSP Development team to fast-track support of firmware fixes where data driven confirmation of bugs will rapidly increase uptake of real issues versus user configuration errors.***

No app store, no account, no cloud dependency. It's six static files talking directly to your Tide16 over your local network. "Add to Home Screen" on your phone and it behaves like a real app.

## Why this exists

The Tide16's WebSocket API (port 5555) is genuinely capable — presets, scenes, real-time volume/mute, per-channel metering, Dirac state, Bluetooth, speaker config, and a full notification stream for staying in sync. But there's no first-party mobile control surface for it yet, and a lot of the community's momentum has gone toward Home Assistant integrations, which are great but can be a heavier lift if you just want a fast, dedicated remote on your phone.

This is the "I just want buttons that work" version. If you're already deep into Home Assistant, this project's `tide.js` client is also a reasonably clean reference for the API's request/response/notification shape if you're rolling your own integration.

## What it does

**Control page**
- Recall any preset or scene
- Switch input source directly
- Volume slider (dB) + mute, live-synced both directions, with a live-updating readout while dragging and +/− buttons for 0.5dB nudges
- Step through Dirac Live filter slots directly
- Toggle Dirac Live processing, gain correction, and delay correction independently
- Bluetooth pairing mode
- Reboot / shutdown
- Live output level meter, calibrated against real measured program material (not a generic assumption — see the code comments in `control.js` if you're curious why the floor/curve values look unusual)
- Light/dark theme toggle (persists across visits)
- Responsive layout — usable on phone, tablet, or desktop browser

**Status page**
- Coordinator state, wired IP
- Full stream/decoder properties (format, channel config, sample rate, speaker map)
- Dirac Live state including active measurement mode
- All 16 physical outputs listed, including which are off/unassigned — not just the ones currently in use — with your custom port names shown for active ones
- Live per-output dB metering grid
- Bluetooth track info
- A raw, scrolling log of every notification the Tide16 broadcasts — useful for seeing exactly what's firing when you're debugging your own automation

Everything updates live via the API's notification stream rather than polling, so changes made on the unit itself (or from Device Console, or from another instance of this app) show up immediately.

### Known Tide16 quirks this app works around

A few things below are Tide16/Device Console behaviors, not bugs in this app — noted here so they're not confusing, and because they might be useful data points if you're troubleshooting the same thing on your own unit:

- **`SRC Format` can get stuck** on some units, frozen on whatever format first matched it regardless of what's actually playing, while `Decoder Type` keeps updating correctly. The Control page detects this automatically (by watching whether `SRC Format` ever actually changes) and falls back to `Decoder Type` if so — the choice persists across reloads once detected. Confirmed present on Device Console 1.2.4 as well, so it looks like a firmware-level issue, not a Device Console regression. MiniDSP's own team offered an unconfirmed theory on the forum: the decoder block may retain the "last known" bitstream state when the source switches to PCM, since the decoder isn't actively invoked for that case — plausible, but explicitly framed as a guess pending a formal support ticket. Will update this note once there's a confirmed answer.
- **Bluetooth Title/Artist can go stale** — the Tide16 doesn't appear to clear these fields on its own end when playback stops or a track changes without an explicit pause→resume cycle. This app clears the display when `Playing` reports `NO`, which is more honest than showing a frozen "now playing," but it can't fully replicate the Tide16's own internal refresh behavior.
- **Gain Corr / Delay Corr can show as active** even when Dirac Processing itself is off and no ms value is present. Toggling them in this state may have no real effect on the unit. Both pages now show a visible note explaining this whenever Processing is off, rather than just a misleading plain "ON."

## A note on how this was built

I'm not a developer — this was built with AI assistance (Claude), including the hosting setup in `docs/persistent-hosting.md`, which documents the actual steps I followed and the real problems I ran into getting it running permanently on my own Mac. I tested everything myself against my own Tide16 before posting this, and it works, but I'm not in a position to guarantee the code meets a professional developer's standards or catch things a more experienced person would catch at a glance.

If you're comfortable reading through `tide.js`, `control.js`, and `status.js` yourself before running this on your network, I'd encourage it — it's six small, dependency-free files, nothing obfuscated, and nothing that reaches beyond your Tide16's local WebSocket API and your own filesystem. Contributions and corrections from people who actually know what they're doing are very welcome.

## Requirements

- A Tide16 on your local network with the WebSocket API reachable (default: port 5555)
- Something to host six static files on your network, reachable by your phone. A Mac, a Raspberry Pi, an old laptop — anything that can run a tiny web server 24/7 works.
- That's it. No build step, no dependencies, no framework.

## Quick start

1. Clone or download this repo.
2. Put the six files (`index.html`, `status.html`, `style.css`, `tide.js`, `control.js`, `status.js`) in one folder, all at the same level — no subfolders.
3. Serve that folder. The simplest way, for testing:
   ```
   cd tide16-remote
   python3 -m http.server 8080
   ```
4. On your phone (same WiFi network), open `http://<host-ip>:8080` in a browser.
5. Tap the ⚙ icon and set your Tide16's hostname or IP (defaults to `minidsp-tide.local`).
6. Optional: Safari/Chrome → Share → **Add to Home Screen** for an app-like icon.

For a permanent, always-on setup (survives reboots, no terminal window needed), see [`docs/persistent-hosting.md`](docs/persistent-hosting.md) — it walks through running this as a background service on macOS via `launchd` or Linux/Pi via `systemd`, including a real gotcha around macOS's protected folders (Desktop/Documents/Downloads) that will silently break this if you're not aware of it. There's also a no-Terminal-required option using an iPad or iPhone, courtesy of a community member.

**Updating an existing install:** since this is just static files served from a folder, updating means replacing the files and reloading — but browsers cache HTML/CSS/JS aggressively. If something looks off after an update (missing features, styling that doesn't match the screenshots), do a hard refresh (Cmd+Option+R in Safari on Mac, or fully close and reopen the tab on mobile) before assuming something's broken — stale cache is the most common cause.

## How it talks to the Tide16

`tide.js` is a small `EventTarget`-based WebSocket client wrapping the documented request/response/notification protocol. It handles reconnection with backoff, and exposes a promise-based `request()` method plus typed convenience wrappers for every endpoint used by the two pages. If you want to build your own page against the same API, this file is reusable on its own — it has no dependency on the rest of the app.

Full protocol docs: [docs.minidsp.com — Tide16 WebSocket API](https://docs.minidsp.com/product-manuals/tide16/websocket-api/index.html)

## Compatibility

Built and tested against **Device Console 1.2.4 through 1.2.5 beta1, and Tide16 firmware 1.13.4 through 1.14.8 Beta.** Note that this includes beta builds — that's a statement of what's been verified, not a recommendation to run beta firmware yourself. Stable, non-beta releases are the safer choice for most people, and this app should work the same against those. Several of the quirk workarounds documented above (SRC Format staleness, Dirac Gain/Delay Corr reporting) were specifically observed and tested on these beta builds — if MiniDSP changes this behavior in a future release, this app's workarounds may need to be revisited, and some of them might no longer apply. The core WebSocket API itself is documented as stable, but given this project tracks beta firmware closely, treat anything beta-specific here as subject to change.

## Feedback & Issues

Found a bug, have a feature request, or something look off? Please [open an issue on GitHub](https://github.com/wpressly/tide16-remote/issues) rather than emailing — it's public, searchable, and means the answer helps the next person who hits the same thing, not just you.

## Changelog

**v1.1.0**
- Light/dark theme toggle, persisted across visits, with contrast tuned for bright rooms
- Responsive desktop layout (wider card-style view above ~900px viewport width)
- Sticky header — brand, connection status, theme toggle, and tabs stay visible while scrolling
- Volume slider readout now updates live while dragging, not just on release; added +/− nudge buttons
- Recalibrated the output level meter against real measured signal levels rather than a generic dB-to-percent assumption — normal program material should now visibly track closer to what the Tide16's own front panel shows
- New Filter Slot control on the Control page — step through Dirac Live filter slots directly, no need to open Device Console
- Dirac Processing/Gain/Delay buttons now show their actual state (`PROCESSING: ON` / `: OFF`) instead of relying on color alone
- Status page now lists all 16 physical outputs, explicitly marking any that are off/unassigned — useful for confirming a multi-preset setup (e.g. switching which speaker pair is mapped to FL/FR) is wired the way you expect
- `SRC Format` staleness auto-detection: falls back to `Decoder Type` if `SRC Format` is observed stuck across genuinely different content, persisted per-browser so it doesn't have to re-learn this on every reload
- Bluetooth Title/Artist now clears on the Control/Status pages when `Playing` is `NO`, instead of showing indefinitely stale metadata
- Gain Corr / Delay Corr now visibly flagged when Dirac Processing is off, since their reported state may not be reliable in that condition
- Section title labels reworked for clearer visual separation from the content below them
- Small hint text added under Presets and Scenes when empty, explaining how to add more
- Volume +/− nudge buttons now move in 0.5dB steps, matching the slider's own precision and the Tide16's actual granularity (previously moved in whole 1dB steps)
- Fixed the Decoder field on the Control page truncating long format strings (e.g. "Dolby Digital Plus with Dolby Atmos") — it now gets more of the row's width and wraps onto a second line instead of cutting off
- Feedback link (GitHub Issues) and Ko-fi link added to the footer, with a matching separator dot for visual consistency with the left side
- Fixed a bug where the light theme wasn't actually changing the main background (a leftover hardcoded color from before the theme system existed)

**v1.0.0 — Initial release**
- Control page: presets, scenes, source switching, volume/mute, Dirac toggles, Bluetooth pairing, reboot/shutdown, live output meter
- Status page: full stream/decoder/Dirac/speaker/Bluetooth telemetry, live per-output metering, raw notification log

## Contributing

Pull requests welcome, especially from people who know what they're doing — additional endpoint coverage, bug fixes, better error handling, a proper build/packaging setup if there's interest. I'll do my best to review and merge but I'm learning as I go here too. Keep it dependency-free if possible; part of the point is that anyone can host this with nothing but a folder and a static file server.

## Support this project

This is free and always will be. If it saved you the trouble of building your own, and you'd like to say thanks, a coffee is appreciated but never expected:

[![Ko-fi](https://img.shields.io/badge/Ko--fi-Buy%20me%20a%20coffee-FF5E5B?logo=ko-fi&logoColor=white)](https://ko-fi.com/wpressly)

## License

MIT — see [LICENSE](LICENSE). Do whatever you want with it.

## Disclaimer

Not affiliated with or endorsed by miniDSP. Tide16 is a product of miniDSP LLC. This project just talks to the documented API.
