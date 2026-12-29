# Customization run: rules and design for every task

This run adds customization: a hover controls bar, background choice in every view, lyric font and alignment for every view, a new "Lens" view, per-monitor looks, quick settings on the screen, and saved looks. Tasks run one after another, each on its own branch from `develop`; the orchestrator (the lead session) reviews and merges each one into `develop` before the next starts.

Read docs/agents/overnight-common.md and docs/agents/views-common.md too: their rules apply here (ports, processes, Electron single instance, screenshots, finishing). Two differences: the owner is awake but does not want questions, so still decide yourself and write the decision down in your report; and the branch name is given in your spec (start with `git checkout -B <branch> develop` in your worktree).

## Design every task follows

"Look settings" are the settings that change how a screen looks. After this run they are:

| Key | Values | Default | Added by |
|---|---|---|---|
| `lyrics_text_scale`, `accent_color` | existing | existing | (already there) |
| `bubbles_background` | `black`, `art`, `color` (new value) | `black` | view-backgrounds |
| `<view>_background` for `kinetic`, `constellation`, `ribbon`, `neon`, `cascade`, `album` (key `album_background`) | `black`, `art`, `color` | `black`, except `album_background`: `color` | view-backgrounds |
| `lyrics_font` | `view` (each view's own font, today's look) or a `FONT_STYLES` value | `view` | lyric-style |
| `lyrics_align` | `view` (today's layout), `left`, `center` | `view` | lyric-style |
| `lens_background` | as above | `black` | view-lens |
| `monitors.<id>.look` | an object with any subset of the look keys, overriding them for that screen | absent | monitor-looks |
| `saved_looks` | a list of named looks | `[]` | saved-looks |

- `black` = today. `art` = the album art, enlarged, blurred and darkened (as Bubbles does today). `color` = a soft, slowly drifting gradient made from the track's `palette`, dark enough that lyrics stay readable.
- Every new key: added to `settings_msg` in afterglow/protocol.py (the engine passes every config key to it; forgetting it crashes the real backend) and to the pinned dicts in tests/test_core.py and tests/test_engine.py; validated in afterglow/config.py like the existing ones (hand-edited bad value = default; `set_settings` rejects a bad value and applies the rest), accepted by the mock (mock/feed.py, and its table in mock/README.md), documented in README.md (config table and the `set_settings` key list; additions only, never rename or remove), and read in the views through a small pure helper in web/shared/prefs.js that treats a missing or invalid value as the default, so an older backend still works.
- With the defaults every view looks exactly as it does today, except the Album view (its default background becomes `color`, by the owner's request). The visual suite (tests/visual) must pass against its baselines; the only baselines a task may update are the ones its spec names.
- Views read settings when they change (the `settings` event), never every frame. Keep each view's frame cap (web/shared/framecap.js). No per-frame layout reads.
- The Kinetic view's design does not change; background, font and alignment options may apply to it only where they don't change its motion.
- Settings window (electron/settings/renderer): new options go where the existing ones for that view are, same controls style, live (no Save button), as today.

## Ports (one per task, never 8765)
hover-controls 8921, view-backgrounds 8922, lyric-style 8923, view-lens 8924, monitor-looks 8925, quick-settings 8926, saved-looks 8927. The visual suite uses 8806: never run two copies at once.

## Commits
Conventional Commits, subject written for users (it becomes a release-note line): `feat: every view can show the album art or album colours behind the lyrics`. Tests and docs in the same commit or separate `test:`/`docs:` commits. Never push.
