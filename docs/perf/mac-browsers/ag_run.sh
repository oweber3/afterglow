#!/bin/bash
# Afterglow: Safari (WebKit) vs Chrome (Blink) cost per lyric view, full screen, AC power.
# Measurement only: no repo changes. Writes /tmp/ag_results.tsv and /tmp/ag_shots/*.png.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
PORT=8766
OUT=/tmp/ag_results.tsv
SHOTS=/tmp/ag_shots
PY=/Users/owenweber/Documents/GitHub/afterglow/.venv/bin/python
mkdir -p "$SHOTS"
CHROME_PROFILE=/tmp/ag-chrome-profile

log() { echo "$(date +%H:%M:%S) $*"; }
front_app() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true' 2>/dev/null; }
safari_fs() { osascript -e 'tell application "System Events" to tell process "Safari" to get value of attribute "AXFullScreen" of window 1' 2>/dev/null; }
safari_windows() { osascript -e 'tell application "Safari" to count of windows' 2>/dev/null | tr -dc '0-9'; }
chrome_running() { pgrep -f "Google Chrome.app/Contents/MacOS/Google Chrome" >/dev/null 2>&1 && echo 1 || echo 0; }
safari_running() { pgrep -f "Safari.app/Contents/MacOS/Safari" >/dev/null 2>&1 && echo 1 || echo 0; }

bring_front() { # $1 safari|chrome ; true when it is frontmost
  local app=$1 name
  if [ "$app" = safari ]; then name=Safari; else name="Google Chrome"; fi
  for _ in $(seq 8); do
    [ "$(front_app)" = "$name" ] && return 0
    if [ "$app" = safari ]; then
      osascript -e 'tell application "System Events" to tell process "Safari" to set frontmost to true' >/dev/null 2>&1
      osascript -e 'tell application "System Events" to tell process "Safari" to perform action "AXRaise" of window 1' >/dev/null 2>&1
    else
      osascript -e 'tell application "System Events" to tell process "Google Chrome" to set frontmost to true' >/dev/null 2>&1
    fi
    sleep 2
  done
  [ "$(front_app)" = "$name" ]
}

quit_chrome() {
  if [ "$(chrome_running)" = "0" ]; then return 0; fi
  osascript -e 'quit app "Google Chrome"' >/dev/null 2>&1
  for _ in $(seq 16); do
    [ "$(chrome_running)" = "0" ] && { log "chrome quit"; return 0; }
    sleep 0.5
  done
  pkill -TERM -f "Google Chrome.app/Contents" 2>/dev/null
  sleep 2
  [ "$(chrome_running)" = "1" ] && pkill -KILL -f "Google Chrome.app/Contents" 2>/dev/null
  sleep 1
  log "chrome killed ($(chrome_running) still up)"
}

quit_safari() {
  if [ "$(safari_running)" = "0" ]; then return 0; fi
  osascript -e 'quit app "Safari"' >/dev/null 2>&1
  for _ in $(seq 20); do
    [ "$(safari_running)" = "0" ] && { log "safari quit"; return 0; }
    sleep 0.5
  done
  pkill -TERM -f "Safari.app/Contents/MacOS/Safari" 2>/dev/null
  sleep 2
  log "safari killed ($(safari_running) still up)"
}

launch_safari() { # $1 url
  local url=$1 u e n
  open -a Safari "$url"
  e=0
  for _ in $(seq 30); do
    u=$(osascript -e 'tell application "Safari" to get URL of front document' 2>/dev/null)
    n=$(safari_windows)
    e=$(safari_fs)
    [ "$u" = "$url" ] && [ -n "$n" ] && [ "$n" -ge 1 ] && break
    sleep 1
  done
  n=$(safari_windows)
  if [ -n "$n" ] && [ "$n" -gt 1 ]; then
    osascript -e "tell application \"Safari\"
      repeat with w in (every window)
        try
          if URL of current tab of w is not \"$url\" then close w
        end try
      end repeat
    end tell" >/dev/null 2>&1
    log "safari: closed extra windows"
  fi
  for _ in 1 2 3 4; do
    [ "$(safari_fs)" = "true" ] && break
    osascript -e 'tell application "System Events" to tell process "Safari" to set value of attribute "AXFullScreen" of window 1 to true' >/dev/null 2>&1
    sleep 3
  done
  bring_front safari || log "safari: could not bring to front"
  sleep 2
  log "safari ready: $url | windows=$(safari_windows) fullscreen=$(safari_fs) front=$(front_app)"
}

launch_chrome() { # $1 url
  local url=$1
  rm -rf "$CHROME_PROFILE"
  open -na "Google Chrome" --args --user-data-dir="$CHROME_PROFILE" --no-first-run \
    --no-default-browser-check --kiosk --hide-crash-restore-bubble "$url"
  sleep 10
  bring_front chrome || log "chrome: could not bring to front"
  sleep 2
  log "chrome ready: $url (kiosk) running=$(chrome_running) front=$(front_app)"
}

sample_cpu() { # $1 browser, $2 rows -> "browser_cpu windowserver_cpu matched_processes"
  local br=$1 rows=$2
  top -l 2 -n "$rows" -o cpu -stats pid,cpu,command | tail -"$rows" | awk -v b="$br" '
    { cmd=""; for (i=3;i<=NF;i++) cmd = cmd (i>3?" ":"") $i
      if (b=="safari") { if (cmd ~ /^Safari/ || cmd ~ /^com\.apple\.WebKit/) { bc+=$2; bn++ } }
      else if (b=="chrome") { if (cmd ~ /^Google Chrome/) { bc+=$2; bn++ } }
      if (cmd ~ /WindowServer/) wc+=$2 }
    END { printf "%.1f %.1f %d", bc, wc, bn }'
}

run_one() { # $1 view $2 browser $3 run
  local view=$1 br=$2 run=$3 url gpu shot r15 r40 chk
  url="http://127.0.0.1:${PORT}/views/${view}/?quality=full"
  if [ "$br" = "safari" ]; then quit_chrome; launch_safari "$url"; else quit_safari; launch_chrome "$url"; fi
  log "settle 20 s ($view/$br/run$run) front=$(front_app)"
  sleep 20
  shot="$SHOTS/${view}_${br}_run${run}.png"
  screencapture -x "$shot"
  chk=$("$PY" /tmp/ag_check.py "$shot" 2>&1)
  gpu=$(for _ in $(seq 30); do ioreg -r -d 1 -c IOAccelerator | grep -o '"Device Utilization %"=[0-9]*' | head -1 | cut -d= -f2; sleep 1; done | awk '{s+=$1; n++} END {if (n) printf "%.1f", s/n; else print "NA"}')
  r15=$(sample_cpu "$br" 15)
  r40=$(sample_cpu "$br" 40)
  printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$view" "$br" "$run" "$gpu" "$r15" "$r40" "$chk" "$(front_app)" "$(date +%H:%M:%S)" >> "$OUT"
  log "RESULT $view $br run$run gpu=$gpu% check=$chk | top15: $r15 | top40: $r40 | end_front=$(front_app)"
}

: > "$OUT"
log "start: port $PORT"
for view in ${VIEWS:-aura album cascade glass kinetic}; do
  for pair in ${PAIRS:-1 2}; do
    run_one "$view" safari "$pair"
    run_one "$view" chrome "$pair"
  done
done
quit_chrome
quit_safari
log "done. results in $OUT"
