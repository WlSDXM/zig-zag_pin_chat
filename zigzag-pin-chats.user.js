// ==UserScript==
// @name         zig~zag pin chat boxes
// @namespace    https://github.com/WlSDXM  // earth
// @version      0.8.4
// @description  Adds a 📌 right after the name in zig~zag's chat boxes (DMs, boat parties). Pinned boxes can't be dragged, but stay resizable and usable.
// @match        https://www.zig-zag.fm/*
// @match        https://zig-zag.fm/*
// @run-at       document-start
// @grant        none
// @updateURL    https://github.com/WlSDXM/zigzag-pin-chats/releases/latest/download/zigzag-pin-chats.user.js
// @downloadURL  https://github.com/WlSDXM/zigzag-pin-chats/releases/latest/download/zigzag-pin-chats.user.js
// ==/UserScript==

/*
  HOW TO USE
    - Every DM / boat party chat box gets a small 📌 right after the name in its title bar.
      Faint = unpinned, full colour = pinned. Click it to pin / unpin.
    - Pinned: dragging is blocked. Typing, scrolling, selecting messages, buttons, links and
      resizing (edges/corners) still work.
    - Pinned boxes keep their size and stay docked where you put them, even when zig~zag's side panels open and push the map over.
      If the map area gets too narrow they slide just enough to stay fully visible.
    - Pins and their spots are remembered per chat (by its name), so reopening the same DM / boat party
      puts it back, pinned, in the same place.
    - Alt+X: hide / show all the 📌s.

  v0.5: the 📌 is inserted into zig~zag's own title bar, right after the name element,
  so it flows with the layout instead of floating on top.
*/

(() => {
  'use strict';
  const STORE = 'zz-pins';
  let saved;
  try { saved = new Set(JSON.parse(localStorage.getItem(STORE) || '[]')); } catch (_) { saved = new Set(); }
  const persist = () => { try { localStorage.setItem(STORE, JSON.stringify([...saved])); } catch (_) {} };
  // Where each pinned chat sits on screen (by chat name), so it stays docked and reopens in the same spot
  let spots; try { spots = JSON.parse(localStorage.getItem(STORE + '-pos') || '{}'); } catch (_) { spots = {}; }
  const persistSpots = () => { try { localStorage.setItem(STORE + '-pos', JSON.stringify(spots)); } catch (_) {} };

  const wins = new Map();        // chat window element -> { btn, key, nameEl }
  const pinned = new Set();
  let showButtons = true;
  const isOurs = el => !!(el && el.closest && el.closest('[data-zzpin-ui]'));

  // ---------- Block dragging inside pinned windows ----------
  // Registered at document-start, window/capture, so it runs before the site's drag code.
  const INTERACTIVE = 'input, textarea, select, button, a, label, [contenteditable=""], [contenteditable="true"], [role="button"], [role="slider"], [role="textbox"]';
  function isResizeHandle(t, win) {
    for (let n = t; n && n !== win.parentElement; n = n.parentElement) if (/resize/.test(getComputedStyle(n).cursor)) return true;
    return false;
  }
  // Things you click that aren't real buttons: the @ / ~ name list, emote pickers, menus. They pick on mousedown,
  // so blocking that press made the names impossible to click. Anything inside a pop-up list, or showing a
  // pointing-hand cursor, or sitting in a floating (absolute/fixed) box inside the window, is let through.
  function isClickable(t, win) {
    if (t.closest('[role="option"], [role="listbox"], [role="menu"], [role="menuitem"], [role="dialog"], li, [cmdk-item], [data-index]')) return true;
    for (let n = t; n && n !== win; n = n.parentElement) {
      const cs = getComputedStyle(n);
      if (cs.cursor === 'pointer') return true;
      if ((cs.position === 'absolute' || cs.position === 'fixed') && n.parentElement !== win.parentElement) return true;
    }
    return false;
  }
  function pinnedOwner(t) {
    if (!(t instanceof Element)) return null;
    for (const w of pinned) if (w.contains(t)) return w;
    return null;
  }
  const block = e => {
    const t = e.target;
    if (isOurs(t)) return;
    const w = pinnedOwner(t);
    if (!w) return;
    if (isResizeHandle(t, w)) { const v = wins.get(w); if (v) { v.resizing = true; unlockSize(w); } return; }
    if (t.closest(INTERACTIVE) || isClickable(t, w)) return;
    e.stopImmediatePropagation();                 // the site never sees "drag started"
    // In the title bar, also stop the drag turning into a text selection (messages stay selectable)
    if (e.type === 'mousedown' && e.cancelable) {
      const tr = titleRect(w);
      if (tr && e.clientY <= tr.bottom + 12) e.preventDefault();
    }
  };
  for (const ev of ['pointerdown', 'touchstart']) addEventListener(ev, block, { capture: true, passive: true });
  addEventListener('mousedown', block, { capture: true, passive: false });
  // After a resize, the box's new position becomes its pinned spot
  const endResize = () => { for (const [win, w] of wins) if (w.resizing) { w.resizing = false; if (pinned.has(win)) setAnchor(win); } };
  addEventListener('pointerup', endResize, true);
  addEventListener('mouseup', endResize, true);
  addEventListener('dragstart', e => { const w = pinnedOwner(e.target); if (w && !e.target.closest(INTERACTIVE) && !isClickable(e.target, w)) e.preventDefault(); }, true);

  // ---------- Finding chat boxes ----------
  const CHAT_HINT = /message|chat|say something|^\s*send\s*$/im, NOT_CHAT = /comment|search|filter/i;
  // The input's own label (placeholder etc.), plus a placeholder/label shown as a separate element right next to it
  function ownHint(el) {
    const parts = [el.getAttribute('placeholder'), el.getAttribute('aria-label'), el.getAttribute('data-placeholder'),
      el.getAttribute('title'), el.isContentEditable ? el.textContent : ''];
    const p = el.parentElement;
    if (p) for (const x of p.children) if (x !== el && (x.innerText || '').trim().length < 60) parts.push((x.innerText || '').trim());
    return parts.filter(Boolean).join('\n');
  }
  // Nearby text (up to 3 levels up, short bits only), e.g. a "Send" button
  function nearHint(el) {
    const parts = [];
    for (let p = el.parentElement, i = 0; p && p !== document.body && i < 3; p = p.parentElement, i++) {
      const t = (p.innerText || '').trim();
      if (t && t.length < 80) parts.push(t);
    }
    return parts.join('\n');
  }
  const inputHint = el => ownHint(el) + ' || ' + nearHint(el);
  const isChatInput = el => {
    const own = ownHint(el);
    if (NOT_CHAT.test(own)) return false;                        // "Write a comment", "Search…"
    return CHAT_HINT.test(own) || CHAT_HINT.test(nearHint(el));
  };

  function movable(el) {
    const cs = getComputedStyle(el);
    if (!/^(fixed|absolute)$/.test(cs.position) || cs.pointerEvents === 'none') return false;
    const r = el.getBoundingClientRect();
    if (r.width < 160 || r.height < 100 || r.width > CHAT_MAX_W() || r.height > innerHeight * 0.95) return false;
    const s = el.style;
    return !!(s.transform || s.translate || s.left || s.top || s.right || s.bottom);
  }
  function floating(el) {
    if (!/^(fixed|absolute)$/.test(getComputedStyle(el).position) || clickThrough(el)) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 160 && r.height >= 100 && r.width <= CHAT_MAX_W() && r.height <= innerHeight * 0.95;
  }
  // chat windows are a few hundred px wide; big invisible layers (e.g. 1376px wide) are not chats
  // Chats are resizable, so size alone can't tell a chat from a big see-through layer over the map.
  // Layers let clicks pass through (pointer-events: none); a chat box takes clicks.
  function CHAT_MAX_W() { return innerWidth * 0.9; }
  const clickThrough = el => getComputedStyle(el).pointerEvents === 'none';
  function windowFor(start) {
    let best = null, firstFloating = null;
    for (let el = start; el && el !== document.body && el !== document.documentElement; el = el.parentElement) {
      if (movable(el)) best = el;                 // outermost positioned box = the drag wrapper
      if (!firstFloating && floating(el)) firstFloating = el;
    }
    return best || firstFloating || boxAround(start);
  }
  // Fallback: the chat-sized box around the input (for chats docked in a panel instead of floating)
  function boxAround(start) {
    // the SMALLEST chat-sized box around the input (the chat itself, not the whole panel column)
    for (let el = start.parentElement; el && el !== document.body; el = el.parentElement) {
      const r = el.getBoundingClientRect();
      if (r.width > CHAT_MAX_W() || r.height > innerHeight * 0.98) break;
      if (r.width >= 200 && r.height >= 180 && !clickThrough(el)) return el;
    }
    return null;
  }

  // The name: the visible text closest to the top-left of the chat box (by position, not page order)
  function titleNode(win) {
    const wr = win.getBoundingClientRect();
    const tw = document.createTreeWalker(win, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let best = null, bestScore = Infinity, count = 0;
    for (let n; (n = tw.nextNode()) && count < 400;) {
      if (!n.nodeValue || n.nodeValue.trim().length < 2 || isOurs(n.parentElement)) continue;
      count++;
      range.selectNodeContents(n);
      const r = range.getBoundingClientRect();
      if (!r.width || !r.height || r.top < wr.top - 2 || r.top > wr.top + 70) continue;
      const score = (r.top - wr.top) * 10 + (r.left - wr.left);
      if (score < bestScore) { bestScore = score; best = n; }
    }
    return best;
  }
  function titleRect(win) {
    const w = wins.get(win), el = w && w.nameEl;
    if (el && el.isConnected) { const r = el.getBoundingClientRect(); if (r.width) return r; }
    const n = titleNode(win); if (!n) return null;
    const range = document.createRange(); range.selectNodeContents(n);
    return range.getBoundingClientRect();
  }

  // ---------- Docking: pinned boxes keep their place on screen ----------
  // When a side panel opens, zig~zag's map area shifts and takes the chat box with it.
  // We counter that with the CSS 'translate' property, which is separate from the
  // 'transform' zig~zag uses for dragging, so the two don't fight.
  function setAnchor(win) {
    const w = wins.get(win); if (!w) return;
    const r = win.getBoundingClientRect();
    // size as CSS sees it (without border/padding unless the box uses border-box), so pinning doesn't grow it
    const cs = getComputedStyle(win), bb = cs.boxSizing === 'border-box';
    const ex = bb ? 0 : parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth) + parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
    const ey = bb ? 0 : parseFloat(cs.borderTopWidth) + parseFloat(cs.borderBottomWidth) + parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom);
    w.anchor = { x: r.left, y: r.top, w: Math.round(r.width - ex), h: Math.round(r.height - ey) };
    if (w.key) { spots[w.key] = w.anchor; persistSpots(); }
    lockSize(win);
  }
  // Pinned = keep its size too: zig~zag squeezes chats when a side panel opens. min-width/min-height
  // win over the width zig~zag sets, without fighting its own code.
  function lockSize(win) {
    const w = wins.get(win); if (!w) return;
    if (w.anchor && w.anchor.w && !w.resizing) {
      win.style.minWidth = w.anchor.w + 'px'; win.style.minHeight = w.anchor.h + 'px';
      win.style.maxWidth = 'none'; win.style.maxHeight = 'none';
    } else unlockSize(win);
  }
  function unlockSize(win) {
    win.style.minWidth = ''; win.style.minHeight = ''; win.style.maxWidth = ''; win.style.maxHeight = '';
  }
  function dock() {
    requestAnimationFrame(dock);
    for (const [win, w] of wins) if (!pinned.has(win) && (w.dx || w.dy) && win.isConnected) release(win);
    for (const win of pinned) {
      const w = wins.get(win);
      if (!w || !w.anchor || w.resizing || !win.isConnected) continue;
      if (w.anchor.w && win.style.minWidth !== w.anchor.w + 'px') lockSize(win);
      const r = win.getBoundingClientRect();
      if (!r.width) continue;
      const nx = r.left - w.dx, ny = r.top - w.dy;                 // where zig~zag would put it
      // stay where pinned, but slide just enough to stay inside the visible map area
      const box = (win.offsetParent || document.documentElement).getBoundingClientRect();
      const L = Math.max(box.left, 0), T = Math.max(box.top, 0);
      const R = Math.min(box.right, innerWidth), B = Math.min(box.bottom, innerHeight);
      let tx = w.anchor.x, ty = w.anchor.y;
      if (R - L >= r.width) tx = Math.min(Math.max(tx, L), R - r.width);
      if (B - T >= r.height) ty = Math.min(Math.max(ty, T), B - r.height);
      const dx = Math.round(tx - nx), dy = Math.round(ty - ny);
      if (dx !== w.dx || dy !== w.dy) { w.dx = dx; w.dy = dy; win.style.translate = `${dx}px ${dy}px`; }
    }
  }

  // ---------- The pin ----------
  function makeButton(win) {
    const b = document.createElement('span');
    b.dataset.zzpinUi = '1';
    b.textContent = '📌';
    b.setAttribute('role', 'button');
    b.style.cssText = 'display:inline-block;margin-left:6px;font-size:11px;line-height:1;vertical-align:middle;cursor:pointer;' +
      'user-select:none;flex:none;transition:opacity .15s,filter .15s;';
    b.addEventListener('pointerdown', e => e.stopPropagation(), true);
    b.addEventListener('mousedown', e => { e.stopPropagation(); e.preventDefault(); }, true);
    b.addEventListener('click', e => { e.stopPropagation(); e.preventDefault(); toggle(win); }, true);
    return b;
  }
  function paint(win) {
    const w = wins.get(win); if (!w) return;
    const on = pinned.has(win);
    w.btn.style.filter = on ? 'none' : 'grayscale(1)';
    w.btn.style.opacity = !showButtons ? '0' : on ? '1' : (w.hover ? '0.6' : '0.3');
    w.btn.style.pointerEvents = showButtons ? 'auto' : 'none';
    w.btn.title = on ? 'Pinned: click to unpin' : 'Pin this chat box (stops it being dragged)';
  }
  function setPinned(win, on) {
    const w = wins.get(win);
    if (on) pinned.add(win); else pinned.delete(win);
    if (on) setAnchor(win);
    else if (w) { w.anchor = null; unlockSize(win); release(win); if (w.key) { delete spots[w.key]; persistSpots(); } }
    if (w && w.key) { if (on) saved.add(w.key); else saved.delete(w.key); persist(); }
    paint(win);
  }
  // Unpinned: drop our docking offset. zig~zag keeps chats on screen using its own idea of where the box is,
  // so a leftover offset (e.g. from a side panel) stopped the box going all the way down. It slides back smoothly.
  function release(win) {
    const w = wins.get(win);
    if (w) { w.dx = 0; w.dy = 0; }
    if (!win.style.translate) return;
    const prev = win.style.transition;
    win.style.transition = (prev ? prev + ', ' : '') + 'translate .25s ease';
    win.style.translate = '';
    setTimeout(() => { win.style.transition = prev; }, 300);
  }
  const toggle = win => setPinned(win, !pinned.has(win));

  // Put the pin right after the name element (re-done if zig~zag re-renders the title bar)
  function attach(win) {
    const w = wins.get(win);
    if (w.nameEl && w.nameEl.isConnected && win.contains(w.nameEl) && (w.btn.previousSibling === w.nameEl || w.btn.parentElement === w.nameEl)) return;
    const n = titleNode(win);
    if (!n) return;
    w.nameEl = n.parentElement;
    if (!w.key) {
      w.key = n.nodeValue.trim().slice(0, 40);
      if (saved.has(w.key)) {
        pinned.add(win);
        if (spots[w.key]) { w.anchor = spots[w.key]; lockSize(win); } else setAnchor(win);   // reopen where (and how big) it was pinned
      }
    }
    w.nameEl.after(w.btn);                          // inline, flows with zig~zag's own layout
    const pcs = getComputedStyle(w.nameEl.parentElement);         // the bar already spaces its items? then no extra margin
    w.btn.style.marginLeft = /flex|grid/.test(pcs.display) && parseFloat(pcs.columnGap) > 0 ? '0' : '6px';
    // no room after a long name (the 📌 dropped onto its own line and made the box taller): put it in front of the name instead
    const nr = w.nameEl.getBoundingClientRect(), br = w.btn.getBoundingClientRect();
    if (nr.height && br.height && br.top >= nr.bottom - 2) {
      w.btn.style.marginLeft = '0'; w.btn.style.marginRight = '4px';
      w.nameEl.prepend(w.btn);
    }
    paint(win);
  }

  function track(win) {
    if (wins.has(win)) return;
    const w = { btn: makeButton(win), key: '', nameEl: null, hover: false, anchor: null, dx: 0, dy: 0, resizing: false };
    wins.set(win, w);
    win.addEventListener('pointerenter', () => { w.hover = true; paint(win); });
    win.addEventListener('pointerleave', () => { w.hover = false; paint(win); });
    attach(win);
  }

  function scan() {
    for (const inp of document.querySelectorAll('textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable=""]')) {
      if (!isChatInput(inp)) continue;
      const win = windowFor(inp);
      if (win) track(win);
    }
    for (const [win, w] of wins) {
      if (!win.isConnected) { w.btn.remove(); wins.delete(win); pinned.delete(win); continue; }
      attach(win);
    }
  }

  addEventListener('keydown', e => {
    if (e.ctrlKey || (e.getModifierState && e.getModifierState('AltGraph'))) return;   // AltGr types @ ~ etc.
    // Mac: Option+X types ≈, so while you're typing in a text box leave it alone
    if (e.altKey && e.code === 'KeyX' && /Mac/i.test(navigator.platform || '') && e.target && (e.target.isContentEditable || /^(INPUT|TEXTAREA)$/.test(e.target.tagName))) return;
    if (e.altKey && e.code === 'KeyX') { e.preventDefault(); showButtons = !showButtons; for (const win of wins.keys()) paint(win); }
  }, true);

  // what the pin script sees (not on a key in this version)
  function report() {
    const desc = el => { const cs = getComputedStyle(el), r = el.getBoundingClientRect();
      return `${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}.${(typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).slice(0, 2).join('.')} ` +
        `${cs.position} ${Math.round(r.width)}x${Math.round(r.height)}${el.style.transform ? ' T' : ''}${el.style.left || el.style.top ? ' LT' : ''}`; };
    const inputs = [...document.querySelectorAll('textarea, input[type="text"], input:not([type]), [contenteditable="true"], [contenteditable=""]')].slice(0, 10).map(el => {
      const chain = []; for (let p = el.parentElement, i = 0; p && p !== document.body && i < 12; p = p.parentElement, i++) chain.push(desc(p));
      return { input: desc(el), hint: inputHint(el).slice(0, 60), chat: isChatInput(el), window: windowFor(el) ? desc(windowFor(el)) : null, ancestors: chain };
    });
    const wl = [...wins.entries()].map(([w, v]) => ({ win: desc(w), key: v.key, name: v.nameEl ? desc(v.nameEl) : 'not found', pinned: pinned.has(w) }));
    // what's at the top of each chat-like box, to see how the title bar is built
    const tops = inputs.filter(i => i.chat).map(i => i.window);
    const text = JSON.stringify({ version: '0.8.3', url: location.pathname, inputs, windows: wl, frames: window !== window.top }, null, 1);
    console.log('[zz-pins] report — copy this:', text);
    showReport(text);
  }
  function showReport(text) {
    let p = document.getElementById('zz-pins-report');
    if (!p) {
      p = document.createElement('div'); p.id = 'zz-pins-report'; p.dataset.zzpinUi = '1';
      p.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);z-index:2147483647;width:min(640px,90vw);' +
        'background:#05050a;border:1px solid #57f;color:#cdf;font:12px ui-monospace,monospace;padding:12px;box-shadow:0 0 0 9999px #0008;';
      p.innerHTML = '<div style="margin-bottom:8px">zig~zag pin report</div>' +
        '<textarea readonly style="width:100%;height:50vh;background:#000;color:#cdf;border:1px solid #57f;font:11px ui-monospace,monospace"></textarea>' +
        '<div style="margin-top:8px;display:flex;gap:8px"><button data-a="copy">Copy</button><button data-a="close">Close</button><span data-a="msg"></span></div>';
      for (const b of p.querySelectorAll('button')) b.style.cssText = 'background:#000;color:#cdf;border:1px solid #57f;padding:4px 12px;cursor:pointer;font:12px ui-monospace,monospace';
      p.addEventListener('click', async e => {
        const a = e.target.dataset.a, ta = p.querySelector('textarea'), msg = p.querySelector('[data-a=msg]');
        if (a === 'close') p.remove();
        if (a === 'copy') { try { await navigator.clipboard.writeText(ta.value); } catch (_) { ta.select(); document.execCommand('copy'); } msg.textContent = 'copied ✓'; }
      });
      p.addEventListener('keydown', e => e.stopPropagation());
      document.documentElement.append(p);
    }
    p.querySelector('textarea').value = text;
  }

  function start() {
    scan();
    requestAnimationFrame(dock);
    new MutationObserver(() => { clearTimeout(start.t); start.t = setTimeout(scan, 120); })
      .observe(document.body, { childList: true, subtree: true, characterData: true });
    setInterval(scan, 1500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
