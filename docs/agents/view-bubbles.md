# Task: view-bubbles

Branch: `view-bubbles` (rename your worktree's branch if needed: `git branch -m view-bubbles`).

Owns: web/views/bubbles/. Nothing else. Read docs/agents/views-common.md first; all of it applies.

Chat-message look. Lines appear as bubbles alternating gray on the left and blue on the right. The current bubble fills in word by word. Older bubbles slide up and fade, with at most 4 visible. When findPlace() matches the line, a dark maps-style card appears above the bubble: the line in bold, then a pin icon and the place's display name. Use findPlace() from ../../shared/places.js if that file exists on your branch, otherwise write a local stub in your folder with the same signature that returns null. A typing-dots bubble shows on gap lines or more than 3 s before the next line. Use the system font stack ("Segoe UI Variable", system-ui). No Apple logos or trademarks.
