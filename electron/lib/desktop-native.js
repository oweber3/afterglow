'use strict';
// Windows only: the few user32/dwmapi/shcore calls desktop mode needs (lib/desktop.js), through
// koffi (a C FFI with prebuilt binaries, so nothing is compiled at install time). Loaded lazily:
// requiring this file on another platform, or where koffi is missing, gives null from load().
//
// Every window handle crosses this boundary as a BigInt (koffi's `intptr_t`): handles are
// compared, stored and logged, never dereferenced here.

const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
const SWP_NOOWNERZORDER = 0x0200;
const SWP_ASYNCWINDOWPOS = 0x4000;

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;
const WS_CLIPSIBLINGS = 0x04000000;
const WS_CLIPCHILDREN = 0x02000000;
const WS_EX_LAYERED = 0x00080000;
const WS_EX_TRANSPARENT = 0x00000020;
const WS_EX_TOOLWINDOW = 0x00000080;
const WS_EX_NOACTIVATE = 0x08000000;
const WS_EX_APPWINDOW = 0x00040000;
const LWA_ALPHA = 0x2;

const GW_HWNDNEXT = 2;
const GW_CHILD = 5;

const SMTO_NORMAL = 0x0;
const MONITOR_DEFAULTTONEAREST = 2;

const DWMWA_EXTENDED_FRAME_BOUNDS = 9;
const DWMWA_CLOAKED = 14;

const RDW_INVALIDATE = 0x0001;
const RDW_ERASE = 0x0004;
const RDW_ALLCHILDREN = 0x0080;
const RDW_UPDATENOW = 0x0100;

// Progman's undocumented "spawn the WorkerW behind the icons" message, which every Windows
// live-wallpaper app sends (wParam 0xD, lParam 1 asks for it on every build since 8).
const SPAWN_WORKERW = 0x052c;

let cached;

// The bindings, or null off Windows or when koffi can't load (the caller logs and hides the mode).
function load({ platform = process.platform, requireFn = require } = {}) {
  if (cached !== undefined) return cached;
  cached = null;
  if (platform !== 'win32') return cached;
  let koffi;
  try {
    koffi = requireFn('koffi');
  } catch {
    return cached;
  }
  cached = bind(koffi);
  return cached;
}

function bind(koffi) {
  const user32 = koffi.load('user32.dll');
  const dwmapi = koffi.load('dwmapi.dll');
  const shcore = koffi.load('shcore.dll');

  const RECT = koffi.struct('AG_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
  koffi.struct('AG_POINT', { x: 'int32', y: 'int32' });
  const MONITORINFO = koffi.struct('AG_MONITORINFO', {
    cbSize: 'uint32', rcMonitor: RECT, rcWork: RECT, dwFlags: 'uint32',
  });
  const EnumProc = koffi.proto('int __stdcall AG_WNDENUMPROC(intptr_t hwnd, intptr_t lParam)');

  const api = {
    FindWindowW: user32.func('intptr_t __stdcall FindWindowW(str16 cls, str16 name)'),
    FindWindowExW: user32.func('intptr_t __stdcall FindWindowExW(intptr_t parent, intptr_t after, str16 cls, str16 name)'),
    SendMessageTimeoutW: user32.func('intptr_t __stdcall SendMessageTimeoutW(intptr_t hwnd, uint32 msg, uintptr_t wParam, intptr_t lParam, uint32 flags, uint32 timeout, _Out_ uintptr_t *result)'),
    SetParent: user32.func('intptr_t __stdcall SetParent(intptr_t child, intptr_t parent)'),
    GetParent: user32.func('intptr_t __stdcall GetParent(intptr_t hwnd)'),
    GetWindow: user32.func('intptr_t __stdcall GetWindow(intptr_t hwnd, uint32 cmd)'),
    IsWindow: user32.func('int __stdcall IsWindow(intptr_t hwnd)'),
    IsWindowVisible: user32.func('int __stdcall IsWindowVisible(intptr_t hwnd)'),
    IsIconic: user32.func('int __stdcall IsIconic(intptr_t hwnd)'),
    GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)'),
    SetWindowLongPtrW: user32.func('intptr_t __stdcall SetWindowLongPtrW(intptr_t hwnd, int index, intptr_t value)'),
    SetLayeredWindowAttributes: user32.func('int __stdcall SetLayeredWindowAttributes(intptr_t hwnd, uint32 key, uint8 alpha, uint32 flags)'),
    SetWindowPos: user32.func('int __stdcall SetWindowPos(intptr_t hwnd, intptr_t after, int x, int y, int cx, int cy, uint32 flags)'),
    RedrawWindow: user32.func('int __stdcall RedrawWindow(intptr_t hwnd, void *rect, void *region, uint32 flags)'),
    GetWindowRect: user32.func('int __stdcall GetWindowRect(intptr_t hwnd, _Out_ AG_RECT *rect)'),
    ScreenToClient: user32.func('int __stdcall ScreenToClient(intptr_t hwnd, _Inout_ AG_POINT *point)'),
    EnumWindows: user32.func('int __stdcall EnumWindows(AG_WNDENUMPROC *proc, intptr_t lParam)'),
    GetClassNameW: user32.func('int __stdcall GetClassNameW(intptr_t hwnd, _Out_ uint16_t *buf, int max)'),
    GetWindowThreadProcessId: user32.func('uint32 __stdcall GetWindowThreadProcessId(intptr_t hwnd, _Out_ uint32 *pid)'),
    MonitorFromWindow: user32.func('intptr_t __stdcall MonitorFromWindow(intptr_t hwnd, uint32 flags)'),
    GetMonitorInfoW: user32.func('int __stdcall GetMonitorInfoW(intptr_t monitor, _Inout_ AG_MONITORINFO *info)'),
    DwmGetWindowAttributeInt: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32 attr, _Out_ uint32 *value, uint32 size)'),
    DwmGetWindowAttributeRect: dwmapi.func('int32 __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32 attr, _Out_ AG_RECT *value, uint32 size)'),
    GetDpiForMonitor: shcore.func('int32 __stdcall GetDpiForMonitor(intptr_t monitor, int type, _Out_ uint32 *x, _Out_ uint32 *y)'),
  };

  const big = (value) => BigInt(value ?? 0);
  const rectOf = (r) => ({ x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top });

  function className(hwnd) {
    const buf = new Uint16Array(256);
    const n = api.GetClassNameW(big(hwnd), buf, buf.length);
    return n > 0 ? String.fromCharCode(...buf.subarray(0, n)) : '';
  }

  function windowRect(hwnd) {
    const r = {};
    return api.GetWindowRect(big(hwnd), r) ? rectOf(r) : null;
  }

  // What DWM draws (no invisible resize borders), for deciding what covers a screen.
  function visibleRect(hwnd) {
    const r = {};
    if (api.DwmGetWindowAttributeRect(big(hwnd), DWMWA_EXTENDED_FRAME_BOUNDS, r, koffi.sizeof(RECT)) === 0) return rectOf(r);
    return windowRect(hwnd);
  }

  function cloaked(hwnd) {
    const out = [0];
    return api.DwmGetWindowAttributeInt(big(hwnd), DWMWA_CLOAKED, out, 4) === 0 && out[0] !== 0;
  }

  function children(parent) {
    const list = [];
    let child = api.GetWindow(big(parent), GW_CHILD);
    while (child && list.length < 64) {
      list.push(BigInt(child));
      child = api.GetWindow(BigInt(child), GW_HWNDNEXT);
    }
    return list;
  }

  // Top-level windows, front to back (EnumWindows walks the z-order from the top).
  function topLevelWindows() {
    const list = [];
    const callback = koffi.register((hwnd) => {
      list.push(BigInt(hwnd));
      return list.length < 4096 ? 1 : 0;
    }, koffi.pointer(EnumProc));
    try {
      api.EnumWindows(callback, 0n);
    } finally {
      koffi.unregister(callback);
    }
    return list;
  }

  function info(hwnd) {
    const h = big(hwnd);
    const pid = [0];
    api.GetWindowThreadProcessId(h, pid);
    return {
      hwnd: h,
      className: className(h),
      pid: pid[0],
      visible: api.IsWindowVisible(h) !== 0,
      minimized: api.IsIconic(h) !== 0,
      cloaked: cloaked(h),
      style: Number(BigInt.asUintN(32, BigInt(api.GetWindowLongPtrW(h, GWL_STYLE)))),
      exStyle: Number(BigInt.asUintN(32, BigInt(api.GetWindowLongPtrW(h, GWL_EXSTYLE)))),
      rect: visibleRect(h),
    };
  }

  function monitorOf(hwnd) {
    const monitor = api.MonitorFromWindow(big(hwnd), MONITOR_DEFAULTTONEAREST);
    if (!monitor) return null;
    const mi = { cbSize: koffi.sizeof(MONITORINFO), rcMonitor: {}, rcWork: {}, dwFlags: 0 };
    if (!api.GetMonitorInfoW(BigInt(monitor), mi)) return null;
    const x = [0];
    const y = [0];
    const dpi = api.GetDpiForMonitor(BigInt(monitor), 0, x, y) === 0 ? x[0] : 96;
    return { bounds: rectOf(mi.rcMonitor), workArea: rectOf(mi.rcWork), scaleFactor: dpi / 96 };
  }

  return {
    // -- the desktop's own windows ------------------------------------------------------------
    findWindow: (cls, parent = 0n, after = 0n) => BigInt(parent || after
      ? api.FindWindowExW(big(parent), big(after), cls, null)
      : api.FindWindowW(cls, null)),
    spawnWorkerW(progman) {
      const out = [0n];
      return api.SendMessageTimeoutW(big(progman), SPAWN_WORKERW, 0xdn, 1n, SMTO_NORMAL, 1000, out) !== 0n;
    },
    children,
    topLevelWindows,
    className,
    info,
    windowRect,
    isWindow: (hwnd) => api.IsWindow(big(hwnd)) !== 0,
    parentOf: (hwnd) => BigInt(api.GetParent(big(hwnd))),
    monitorOf,
    // The top-level windows that are on screen (shown, not minimized, not cloaked by DWM: another
    // virtual desktop, a suspended Store app), front to back. Cheap tests first: this runs every
    // second while desktop mode is on.
    shownTopLevel() {
      const out = [];
      for (const h of topLevelWindows()) {
        if (!api.IsWindowVisible(h) || api.IsIconic(h) || cloaked(h)) continue;
        out.push(info(h));
      }
      return out;
    },

    // -- our windows ----------------------------------------------------------------------------
    // Make it a child window (coordinates relative to the parent, never activated, no frame, no
    // taskbar button) and, when asked, layered: on the raised desktop (Windows 11 24H2 and later)
    // Progman has no redirection surface. Chromium's DirectComposition output shows either way,
    // but a layered child also shows when Chromium falls back to drawing through GDI.
    makeChild(hwnd, { layered }) {
      const h = big(hwnd);
      const style = BigInt.asUintN(32, BigInt(api.GetWindowLongPtrW(h, GWL_STYLE)));
      const next = (style & BigInt(WS_VISIBLE)) | BigInt(WS_CHILD | WS_CLIPSIBLINGS | WS_CLIPCHILDREN);
      api.SetWindowLongPtrW(h, GWL_STYLE, BigInt.asIntN(64, next));
      const ex = BigInt.asUintN(32, BigInt(api.GetWindowLongPtrW(h, GWL_EXSTYLE)));
      let nextEx = (ex | BigInt(WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW)) & ~BigInt(WS_EX_APPWINDOW);
      // Layered and see-through to the mouse: the raised layout's icon layer is itself layered,
      // so a click on empty desktop falls through it, and must reach Progman, not the page.
      if (layered) nextEx |= BigInt(WS_EX_LAYERED | WS_EX_TRANSPARENT);
      api.SetWindowLongPtrW(h, GWL_EXSTYLE, BigInt.asIntN(64, nextEx));
      if (layered) api.SetLayeredWindowAttributes(h, 0, 255, LWA_ALPHA);
      // The frame went with the old styles: have Windows recalculate the client area.
      api.SetWindowPos(h, 0n, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    },
    setParent: (hwnd, parent) => BigInt(api.SetParent(big(hwnd), big(parent))),
    // Screen pixels to the parent's client pixels.
    toClient(parent, x, y) {
      const p = { x, y };
      api.ScreenToClient(big(parent), p);
      return p;
    },
    // Put `hwnd` at (x, y, width, height) in its parent's pixels, just below `above` in the
    // parent's z-order (0n: the top), without activating or showing it (Electron shows it, so
    // Chromium knows it is on screen and draws).
    place(hwnd, { x, y, width, height }, above = 0n) {
      return api.SetWindowPos(big(hwnd), big(above), x, y, width, height,
        SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS) !== 0;
    },
    // Above/below: is `a` in front of `b` among their parent's children?
    isAbove(a, b) {
      let next = api.GetWindow(big(a), GW_HWNDNEXT);
      for (let i = 0; next && i < 64; i += 1) {
        if (BigInt(next) === big(b)) return true;
        next = api.GetWindow(BigInt(next), GW_HWNDNEXT);
      }
      return false;
    },

    // Have the wallpaper window paint itself again (our windows left it). Only a repaint: setting
    // the wallpaper again would also end a slideshow or Spotlight.
    redrawWallpaper: (wallpaper) => api.RedrawWindow(big(wallpaper), null, null,
      RDW_INVALIDATE | RDW_ERASE | RDW_ALLCHILDREN | RDW_UPDATENOW) !== 0,
  };
}

module.exports = { load };
