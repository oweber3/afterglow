const CHECK_SVG = '<svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 8.5 6.5 11.5 12.5 4.5"/></svg>';

// Where a dropdown menu goes: under its button, right edges aligned, or above it
// when there is more room above; never past the viewport.
export function menuPlacement({ button, menu, viewport, gap = 6, margin = 12 }) {
  const w = Math.min(Math.max(button.right - button.left, menu.width), viewport.width - 2 * margin);
  const belowRoom = viewport.height - margin - (button.bottom + gap);
  const aboveRoom = button.top - gap - margin;
  const below = belowRoom >= menu.height || belowRoom >= aboveRoom;
  const maxHeight = Math.max(0, Math.round(below ? belowRoom : aboveRoom));
  const visibleHeight = Math.min(menu.height, maxHeight);
  const top = below ? button.bottom + gap : button.top - gap - visibleHeight;
  const left = Math.max(margin, Math.min(viewport.width - w - margin, button.right - w));
  return { left: Math.round(left), top: Math.round(top), width: Math.round(w), maxHeight, below };
}

function anchorClip(box, anchor) {
  const r = Math.max(0, (anchor.bottom - anchor.top) / 2);
  const px = (n) => `${Math.round(n * 10) / 10}px`;
  return `inset(${px(anchor.top - box.top)} ${px(box.right - anchor.right)} ${px(box.bottom - anchor.bottom)} ${px(anchor.left - box.left)} round ${px(r)})`;
}

// Start the reveal from the pill edge nearest the trigger.
export function menuClip(box, anchor, radiusPx = 20) {
  const bh = Math.min(anchor.bottom - anchor.top, box.bottom - box.top);
  const below = box.top >= anchor.top;
  const left = Math.max(box.left, Math.min(box.right - 24, anchor.left));
  const right = Math.min(box.right, Math.max(left + 24, anchor.right));
  const pill = {
    left,
    right,
    top: below ? box.top : box.bottom - bh,
    bottom: below ? box.top + bh : box.bottom,
  };
  return { below, from: anchorClip(box, pill), full: `inset(0px round ${radiusPx}px)` };
}

// A fresh Esc is the one that closes a dropdown. A held-down key only repeats (the first press
// did what Esc does), and an IME cancels its composition with Esc, which reaches the page with
// isComposing set or keyCode 229: neither is the user asking for the list to close.
export function closesMenu(e) {
  return e.key === "Escape" && e.repeat !== true && !(e.isComposing === true || e.keyCode === 229);
}

export function createSelectController({ doc, win, menuEl, scrollRoot, motion }) {
  const states = new WeakMap();
  let activeBtn = null;
  let animations = [];
  let closeTimer = null;

  function cancelAnimations() {
    if (closeTimer !== null) {
      win.clearTimeout(closeTimer);
      closeTimer = null;
    }
    for (const a of animations) {
      try { a.cancel(); } catch { /* ignore */ }
    }
    animations = [];
  }

  function finishHide() {
    cancelAnimations();
    menuEl.hidden = true;
    menuEl.inert = false;
    menuEl.style.pointerEvents = "";
    menuEl.style.maxHeight = "";
  }

  function close({ focus = false, instant = false } = {}) {
    if (menuEl.hidden && !activeBtn) return;
    const btn = activeBtn;
    activeBtn = null;
    btn?.setAttribute("aria-expanded", "false");
    if (focus && btn?.isConnected) btn.focus({ preventScroll: true });
    if (menuEl.hidden) return;
    if (instant || motion.reduced) {
      if (instant) {
        finishHide();
        return;
      }
    }
    for (const a of animations) {
      if (a.playState === "running") a.pause();
    }
    menuEl.inert = true;
    menuEl.style.pointerEvents = "none";
    const opacity = Number(win.getComputedStyle(menuEl).opacity) || 1;
    const fade = motion.animate(menuEl, [{ opacity }, { opacity: 0 }], 140, { easing: "ease-in", fill: "forwards" });
    if (!fade) {
      finishHide();
      return;
    }
    animations.push(fade);
    const done = () => {
      if (animations.at(-1) !== fade) return;
      finishHide();
    };
    fade.onfinish = done;
    closeTimer = win.setTimeout(done, 240);
  }

  function renderItems(btn, state) {
    menuEl.replaceChildren();
    for (const [val, label] of state.options) {
      const item = doc.createElement("button");
      item.type = "button";
      item.className = "ag-menu-item";
      item.setAttribute("role", "option");
      item.dataset.value = val;
      if (state.font) item.dataset.font = val;
      item.setAttribute("aria-selected", String(val === state.value));
      const check = doc.createElement("span");
      check.className = "ag-menu-check";
      check.innerHTML = CHECK_SVG;
      const text = doc.createElement("span");
      text.textContent = label;
      item.append(check, text);
      item.addEventListener("click", () => {
        const changed = val !== state.value;
        setValue(btn, val);
        close({ focus: true });
        if (changed && state.onChange) state.onChange(val);
      });
      menuEl.append(item);
    }
  }

  function open(btn) {
    const state = states.get(btn);
    if (!state || btn.disabled) return;
    if (activeBtn === btn && !menuEl.hidden) {
      close({ focus: true });
      return;
    }
    close({ instant: true });
    activeBtn = btn;
    btn.setAttribute("aria-expanded", "true");
    menuEl.setAttribute("aria-label", state.label || "Options");
    renderItems(btn, state);

    menuEl.inert = false;
    menuEl.style.pointerEvents = "";
    menuEl.style.maxHeight = "";
    menuEl.style.width = "";
    menuEl.style.visibility = "hidden";
    menuEl.hidden = false;

    const br = btn.getBoundingClientRect();
    const placed = menuPlacement({
      button: { left: br.left, top: br.top, right: br.right, bottom: br.bottom },
      menu: { width: menuEl.offsetWidth, height: menuEl.scrollHeight },
      viewport: { width: win.innerWidth, height: win.innerHeight },
    });
    Object.assign(menuEl.style, {
      left: `${placed.left}px`,
      top: `${placed.top}px`,
      width: `${placed.width}px`,
      maxHeight: `${placed.maxHeight}px`,
      visibility: "",
    });

    const mr = menuEl.getBoundingClientRect();
    const radius = parseFloat(win.getComputedStyle(menuEl).borderTopLeftRadius) || 20;
    const clip = menuClip(
      { left: mr.left, top: mr.top, right: mr.right, bottom: mr.bottom },
      { left: br.left, top: br.top, right: br.right, bottom: br.bottom },
      radius,
    );
    const anim = motion.animate(
      menuEl,
      [{ clipPath: clip.from, opacity: 0 }, { opacity: 1, offset: 0.16 }, { clipPath: clip.full, opacity: 1 }],
      520,
      { fill: "backwards" },
    );
    if (anim) animations.push(anim);

    if (!motion.reduced) {
      const items = [...menuEl.children];
      const ordered = clip.below ? items : items.slice().reverse();
      ordered.forEach((item, i) => {
        const a = motion.animate(
          item,
          [{ opacity: 0, transform: `translateY(${clip.below ? -5 : 6}px)` }, { opacity: 1, transform: "translateY(0)" }],
          340,
          { delay: 45 + i * 24, fill: "backwards" },
        );
        if (a) animations.push(a);
      });
    }

    const sel = menuEl.querySelector('[aria-selected="true"]') || menuEl.firstElementChild;
    sel?.focus({ preventScroll: true });
  }

  function setValue(btn, value, disabled) {
    const state = states.get(btn);
    if (!state) return;
    if (disabled !== undefined) btn.disabled = Boolean(disabled);
    const match = state.options.find(([v]) => v === value);
    if (match) {
      state.value = value;
      btn.textContent = match[1];
      btn.dataset.value = value;
      if (activeBtn === btn && !menuEl.hidden) {
        for (const item of menuEl.children) {
          item.setAttribute("aria-selected", String(item.dataset.value === value));
        }
      }
    }
    if (btn.disabled && activeBtn === btn) close({ instant: true });
  }

  function bind(btn, { options, value, font = false, label = "", onChange } = {}) {
    const first = options?.[0]?.[0] ?? "";
    const state = { options: options || [], value: value ?? first, font, label, onChange };
    states.set(btn, state);
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    setValue(btn, state.value);
    if (!btn.dataset.agSelectBound) {
      btn.dataset.agSelectBound = "1";
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        open(btn);
      });
    }
  }

  menuEl.addEventListener("keydown", (e) => {
    const items = [...menuEl.querySelectorAll(".ag-menu-item")];
    if (!items.length) return;
    const i = items.indexOf(doc.activeElement);
    const go = (n) => {
      e.preventDefault();
      items[(n + items.length) % items.length].focus();
    };
    if (e.key === "ArrowDown") go(i + 1);
    else if (e.key === "ArrowUp") go(i < 0 ? -1 : i - 1);
    else if (e.key === "Home") go(0);
    else if (e.key === "End") go(-1);
    else if (e.key === "Tab") {
      e.preventDefault();
      close({ focus: true });
    } else if (closesMenu(e)) {
      // No stopPropagation: the key still reaches the page, which tells the main process it was
      // used (settings.mjs) and so that the window stays open.
      e.preventDefault();
      close({ focus: true });
    }
  });

  doc.addEventListener("pointerdown", (e) => {
    if (menuEl.hidden) return;
    if (menuEl.contains(e.target) || (activeBtn && activeBtn.contains(e.target))) return;
    close();
  });
  doc.addEventListener("keydown", (e) => {
    // A repeat and an IME's Esc leave the list alone, and a list already fading out is closed:
    // none of them is the page's Esc to close a list.
    if (closesMenu(e) && !menuEl.inert && !menuEl.hidden) {
      e.preventDefault();
      close({ focus: true });
    }
  });
  win.addEventListener("resize", () => close({ instant: true }));
  scrollRoot?.addEventListener("scroll", () => { if (!menuEl.hidden) close({ instant: true }); }, { passive: true });

  return {
    bind,
    setValue,
    getValue: (btn) => states.get(btn)?.value,
    open,
    close,
    // A list fading out is closed already: its Esc has been used, so the next one is the page's.
    isOpen: () => !menuEl.hidden && !menuEl.inert,
  };
}
