# Brief: Philips Hue light sync (first "lights" connector)

Goal: while music plays, the user's Philips Hue lights smoothly follow the song's colours. Fully local (no Hue account, no cloud). This is the first connector of a general "lights" feature; keep the provider-specific code behind a small interface so WLED / LIFX / Nanoleaf / Home Assistant can be added later without touching the rest.

The owner has no Hue hardware. A friend with a real Hue setup will test a build. So everything must be testable against a fake bridge, and the failure states must be clear to a normal user.

Work is split in two tasks that run in parallel against the contract below:
- **Task A (backend)**: `afterglow/lights/` (new package), `afterglow/config.py`, `afterglow/protocol.py`, `afterglow/server.py`, `afterglow/engine.py` (only to feed track/playback/palette into the lights), `mock/feed.py` (fake lights state for UI work), `requirements*.txt` (only if a dependency is truly needed), README.md (message format + config sections), `tests/test_lights*.py`. Branch `feat/hue-backend`.
- **Task B (Settings UI)**: `electron/settings/` (renderer + index.js/preload if needed), `electron/test/` (settings tests), electron/README.md. Branch `feat/hue-settings`.

Neither task edits the other's files. Anything needed outside your files goes under "Requested changes" in your final message.

## Contract (message format v1: additions only)

### Settings (config.json and the `settings` message)
New keys, all top-level, validated like the others (unknown or invalid values fall back to the default), included in the `settings` message and accepted by `set_settings`:

| key | values | default |
|---|---|---|
| `lights_enabled` | bool | `false` |
| `lights_source` | `album` (the track palette: accent + palette spread across the lights), `accent` (the effective accent colour: `accent_color` if fixed, else the album accent), `fixed` | `album` |
| `lights_color` | `#rrggbb` (lower case), used when `lights_source` is `fixed` | `#ff8a3d` |
| `lights_brightness` | number 0.1 to 1.0 | `0.7` |
| `lights_speed` | `slow` (about 4 s fades), `medium` (about 2 s), `fast` (about 0.8 s) | `medium` |
| `lights_dim_on_pause` | bool (dim to 30% of the brightness while paused, back on play) | `true` |
| `lights_targets` | list of target ids (strings) from the `lights` message, at most 50 | `[]` |

Pairing data (bridge id, host, application key) is a **secret**. It lives in config.json under a `"hue"` object owned by the backend: `{ "bridge_id", "host", "app_key" }`. It is **never** sent in any message, never logged, and not accepted from `set_settings`.

### `lights` (server → client)
Sent only to clients subscribed to the new topic `lights` (`{"v":1,"type":"subscribe","topics":["lights"]}`; add `lights` to `TOPICS`, keep `debug` working, and let a client subscribe to both). It is sent once on subscribe, then whenever anything in it changes.

```json
{ "v": 1, "type": "lights", "provider": "hue",
  "state": "connected",
  "bridges": [ { "id": "001788fffe123456", "name": "Hue Bridge", "host": "192.168.1.20" } ],
  "bridge": { "id": "001788fffe123456", "name": "Hue Bridge" },
  "targets": [ { "id": "room:abc", "name": "Living room", "kind": "room", "lights": 4 },
               { "id": "light:def", "name": "Desk lamp", "kind": "light", "lights": 1 } ],
  "error": null }
```
- `state`:
  - `off`: `lights_enabled` false and no action running;
  - `searching`: discovery is running;
  - `not_paired`: no saved pairing; show the found `bridges`;
  - `press_button`: pairing is waiting for the hub button. The backend retries for up to 30 s, then goes to `error` with `error: "button_timeout"`;
  - `connecting`;
  - `connected`;
  - `unreachable`: a saved bridge doesn't answer. It retries with backoff and goes back to `connected` by itself.
- `error`: `null` or a short code: `button_timeout`, `not_found`, `unauthorized` (the key was revoked; pairing is dropped and the state goes to `not_paired`), `bad_host`, `failed`.
- `targets`: rooms, zones and single colour-capable lights, sorted rooms, then zones, then lights, then by name. They are empty unless connected.
- `bridges` and `targets` are empty lists, never missing. `bridge` is `null` when not paired.

### `lights_action` (client → server)
```json
{ "v": 1, "type": "lights_action", "action": "discover" }
{ "v": 1, "type": "lights_action", "action": "pair", "bridge_id": "001788fffe123456" }
{ "v": 1, "type": "lights_action", "action": "pair", "host": "192.168.1.20" }
{ "v": 1, "type": "lights_action", "action": "forget" }
{ "v": 1, "type": "lights_action", "action": "identify", "target": "room:abc" }
```
- `pair` with a `host` is the manual IP path. Accept only private LAN addresses: RFC1918, link-local, or a `.local` name. Anything else gives `bad_host`.
- `forget` restores the lights, then deletes the pairing.
- `identify` makes the target's lights blink once, so the user can tell which is which.
- Unknown actions are ignored. Nothing is sent back except the next `lights` message.

## Behaviour (Task A)
- **Discovery:** mDNS `_hue._tcp.local` first (use a small, maintained library only if necessary; check requirements.txt; httpx is already there). Fall back to `https://discovery.meethue.com/`, which sends nothing personal and is used only when the user presses Search. The manual IP path is always available.
- **API:** Hue CLIP API v2 over HTTPS, with the `hue-application-key` header.
  - Pairing: `POST https://<host>/api` with `{"devicetype":"afterglow#<short-hostname>","generateclientkey":true}`. Poll it while waiting for the button.
  - The bridge certificate is self-signed by Signify. Do NOT use blanket `verify=False`. Pin the connection: check that the certificate's CN equals the bridge id (lower case), as Hue documents. If you can, bundle the Signify root CA (it is public) and verify against it. Explain your choice in the code.
- **Colours:**
  - `album` spreads the track palette (accent + 3) across the selected lights, in a stable order per song so lights don't shuffle on every update.
  - Convert sRGB to CIE xy (gamma-correct), clamped to each light's gamut (A/B/C from v2 `color.gamut`).
  - Brightness comes from `lights_brightness`.
  - Very dark album colours get a minimum brightness so the room doesn't go black.
- **Rate:** at most about 1 request per second per room/zone (grouped_light) and about 10 per second per bridge in total. Coalesce updates and never queue a backlog. A song change sends one fade with the `lights_speed` duration (v2 `dynamics.duration`).
- **Restore:** when sync starts, snapshot each target light's on/off, colour/ct and brightness, and save the snapshot to a file in the app's cache dir. Restore it when sync is turned off, on `forget`, on a clean backend shutdown, and on the next start if a snapshot file is left over after a crash.
- **Pause:** dim with `lights_dim_on_pause`. With no track or Afterglow idle, keep the last colour; don't turn lights off.
- **Robustness:**
  - A bridge that drops never blocks the engine loop (use async and timeouts).
  - Errors are logged without the key.
  - Everything is off by default, with no network traffic until the user enables lights or presses Search.
- **Mock:** `mock/feed.py` simulates the lights so Task B and the lead can build and check the UI without hardware.
  - It responds to `lights_action` and moves through `searching`, then `not_paired` with one fake bridge, then `press_button`, then `connected` with 3 fake targets after about 3 s.
  - A flag such as `--lights-fail` makes it end in `error`.
- **Tests:**
  - A fake Hue bridge: an HTTPS or plain test server on a port of 8900 or higher, or an httpx MockTransport. Cover pairing (button wait, timeout, unauthorized), target listing, colour conversion and gamut clamping, the rate limiter, snapshot/restore (including recovery after a crash), config validation, the secret never appearing in `settings` or logs, the `lights` message shapes, and the subscribe topic.
  - Run `.venv\Scripts\python -m pytest` (all), `node --test "tests/*.mjs"` and `npm test` in electron/. All must pass.
- **Docs:** README `config.json` section, Message format v1 (the `lights` message, `lights_action`, the new settings keys, the `lights` topic), and a short "Lights (Philips Hue)" section for users. Put a short note for the friend testing it in `docs/HUE_TESTING.md`: how to pair, what to check, and how to report.

## Settings UI (Task B)
A new **Lights** page or section in the Settings window, matching its existing design: nav, cards, toggles, choices and colour picker as used elsewhere.
- The Settings window subscribes to `lights` while the Lights page is open and unsubscribes when it closes. If the backend doesn't yet send `lights`, show "Not available" calmly.
- **Flow:**
  - an intro line ("Make your Philips Hue lights follow the music's colours. Everything stays on your home network.");
  - a **Search for Hue Bridge** button;
  - a list of found bridges with **Pair** buttons, plus "Enter the bridge's address" for manual IP;
  - the **press-button** state: a clear instruction ("Press the round button on top of your Hue Bridge"), a 30 s countdown and Cancel;
  - when connected: the bridge name, a **Forget** button, and target checkboxes (rooms, zones, lights) each with an **Identify** button;
  - then the options: Sync lights on/off (`lights_enabled`), Colours from (Album / Accent / Fixed + colour picker), Brightness slider, Fade speed (Slow / Medium / Fast) and Dim when paused.
- Plain, friendly error text for each error code. Everything keyboard accessible.
- Build against the mock (`mock/feed.py`, once Task A lands) or fixture messages. Model logic goes in model.mjs-style pure functions with tests in electron/test/.
- Don't launch the Electron app or any visible window. Check headlessly (render `settings/renderer/index.html` with a stub bridge in headless Chromium) and give screenshot paths of each state.

## Rules (both tasks)
Read CLAUDE.md and README.md. Conventional Commits (`feat: ...` written for users), tests, commit when done, never push, never use port 8765, use ports ≥ 8900 and stop only what you start, no visible windows. Final message: branch, commits, what you built, how to run it, test counts, screenshot paths (B), requested changes.
