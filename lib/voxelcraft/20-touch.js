import { Events } from './01-utilities.js';
import { Input, player } from './11-player.js';
import { Screens } from './13-inventory.js';
import { HUD } from './18-hud-persistence.js';
import { listen } from './lifecycle.js';

// TOUCH CONTROLS - landscape on-screen controls for phones and tablets.
// Everything goes through the same Input state the keyboard and mouse use:
// the left zone is a floating joystick (WASD / sprint), the right zone turns
// the camera, and the buttons hold or tap the matching keys and mouse buttons.
const LOOK_SPEED = 1.6;
const STICK_RADIUS = 55;
const STICK_DEADZONE = 0.3;
const LONG_PRESS_MS = 450;
const noop = () => {};
const fakeEvent = { preventDefault: noop, target: null };

const BUTTONS = [
  { id: 'tc-jump', label: 'JUMP', kind: 'key', code: 'Space' },
  { id: 'tc-place', label: 'PLACE', kind: 'mouse', button: 2 },
  { id: 'tc-mine', label: 'MINE', kind: 'mouse', button: 0 },
  { id: 'tc-sneak', label: 'SNEAK', kind: 'toggle', code: 'ShiftLeft' },
  { id: 'tc-inv', label: 'INV', kind: 'tap', code: 'KeyE' },
  { id: 'tc-drop', label: 'DROP', kind: 'tap', code: 'KeyQ' },
  { id: 'tc-full', label: 'FULL', kind: 'fullscreen' },
  { id: 'tc-pause', label: 'PAUSE', kind: 'pause' }
];

export const Touch = {
  enabled: false,
  root: null, ui: null, base: null, knob: null,
  movePointer: null, lookPointer: null, origin: null, last: null,
  toggles: [], allowPortrait: false,

  detect() {
    const flag = new URLSearchParams(location.search).get('touch');
    if (flag === '1') return true;
    if (flag === '0') return false;
    return window.matchMedia('(pointer: coarse)').matches;
  },

  init(root) {
    this.enabled = this.detect();
    if (!this.enabled) return;
    this.root = root;
    Input.touch = true;
    root.classList.add('vc-touch');
    this.build(root);
    this.bindStick();
    this.bindLook();
    this.bindButtons();
    this.bindHotbar(root);
    this.bindScreens(root);
    this.bindOrientation(root);
    this.bindBrowserQuirks(root);
    const rd = root.querySelector('#rd-input');
    if (rd) rd.value = '4';
    Events.on('lockchange', (locked) => this.setVisible(locked));
  },

  build(root) {
    const ui = document.createElement('div');
    ui.id = 'touch-ui';
    ui.className = 'hidden';
    ui.innerHTML = '<div id="tc-move"><div id="tc-base" class="hidden"><div id="tc-knob"></div></div></div><div id="tc-look"></div>' +
      BUTTONS.map((b) => `<button type="button" class="tc-btn" id="${b.id}">${b.label}</button>`).join('');
    root.appendChild(ui);
    this.ui = ui;
    this.base = ui.querySelector('#tc-base');
    this.knob = ui.querySelector('#tc-knob');

    const hint = document.createElement('div');
    hint.id = 'rotate-hint';
    hint.innerHTML = '<p>Rotate your device to landscape for the best experience.</p>' +
      '<p class="note">If it does not rotate, turn off Portrait Orientation Lock in the Control Center. Inside an embedded page the layout can stay portrait.</p>' +
      '<button type="button" class="btn" id="tc-portrait">Play in portrait</button>';
    root.appendChild(hint);

    const close = document.createElement('button');
    close.type = 'button';
    close.id = 'tc-close';
    close.textContent = 'CLOSE';
    root.querySelector('#screen').appendChild(close);
  },

  setVisible(visible) {
    this.ui.classList.toggle('hidden', !visible);
    if (!visible) {
      this.releaseStick();
      this.movePointer = null; this.lookPointer = null;
      for (const t of this.toggles) t.classList.remove('on');
    }
  },

  setMove(fx, fy) {
    const k = Input.keys;
    k.KeyW = fy > STICK_DEADZONE; k.KeyS = fy < -STICK_DEADZONE;
    k.KeyD = fx > STICK_DEADZONE; k.KeyA = fx < -STICK_DEADZONE;
    k.ControlLeft = fy > 0.9;
  },
  releaseStick() {
    this.setMove(0, 0);
    this.base.classList.add('hidden');
  },

  bindStick() {
    const zone = this.ui.querySelector('#tc-move');
    listen(zone, 'pointerdown', (e) => {
      if (this.movePointer !== null) return;
      this.movePointer = e.pointerId;
      this.origin = { x: e.clientX, y: e.clientY };
      zone.setPointerCapture(e.pointerId);
      const rect = this.root.getBoundingClientRect();
      this.base.style.left = (e.clientX - rect.left) + 'px';
      this.base.style.top = (e.clientY - rect.top) + 'px';
      this.knob.style.transform = 'translate(-50%, -50%)';
      this.base.classList.remove('hidden');
    });
    listen(zone, 'pointermove', (e) => {
      if (e.pointerId !== this.movePointer) return;
      let dx = e.clientX - this.origin.x, dy = e.clientY - this.origin.y;
      const len = Math.hypot(dx, dy);
      if (len > STICK_RADIUS) { dx = dx / len * STICK_RADIUS; dy = dy / len * STICK_RADIUS; }
      this.knob.style.transform = `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px))`;
      this.setMove(dx / STICK_RADIUS, -dy / STICK_RADIUS);
    });
    const end = (e) => { if (e.pointerId !== this.movePointer) return; this.movePointer = null; this.releaseStick(); };
    listen(zone, 'pointerup', end);
    listen(zone, 'pointercancel', end);
  },

  bindLook() {
    const zone = this.ui.querySelector('#tc-look');
    listen(zone, 'pointerdown', (e) => {
      if (this.lookPointer !== null) return;
      this.lookPointer = e.pointerId;
      this.last = { x: e.clientX, y: e.clientY };
      zone.setPointerCapture(e.pointerId);
    });
    listen(zone, 'pointermove', (e) => {
      if (e.pointerId !== this.lookPointer) return;
      Input.dx += (e.clientX - this.last.x) * LOOK_SPEED;
      Input.dy += (e.clientY - this.last.y) * LOOK_SPEED;
      this.last = { x: e.clientX, y: e.clientY };
    });
    const end = (e) => { if (e.pointerId === this.lookPointer) this.lookPointer = null; };
    listen(zone, 'pointerup', end);
    listen(zone, 'pointercancel', end);
  },

  press(code) {
    if (!Input.keys[code]) Events.emit('keypress', code, fakeEvent);
    Input.keys[code] = true;
  },

  bindButtons() {
    for (const b of BUTTONS) {
      const el = this.ui.querySelector('#' + b.id);
      const down = (fn) => listen(el, 'pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); fn(e); });
      if (b.kind === 'key') {
        down(() => this.press(b.code));
        const up = () => { Input.keys[b.code] = false; };
        listen(el, 'pointerup', up); listen(el, 'pointercancel', up); listen(el, 'pointerleave', up);
      } else if (b.kind === 'mouse') {
        down(() => { Input.buttons[b.button] = true; Events.emit('mousedown', b.button); });
        const up = () => { Input.buttons[b.button] = false; };
        listen(el, 'pointerup', up); listen(el, 'pointercancel', up); listen(el, 'pointerleave', up);
      } else if (b.kind === 'toggle') {
        this.toggles.push(el);
        down(() => { Input.keys[b.code] = !Input.keys[b.code]; el.classList.toggle('on', !!Input.keys[b.code]); });
      } else if (b.kind === 'tap') {
        down(() => Events.emit('keypress', b.code, fakeEvent));
      } else if (b.kind === 'pause') {
        down(() => Input.unlock());
      } else if (b.kind === 'fullscreen') {
        down(() => this.toggleFullscreen());
      }
    }
  },

  toggleFullscreen() {
    const doc = document;
    if (doc.fullscreenElement) { doc.exitFullscreen(); return; }
    const req = doc.documentElement.requestFullscreen;
    if (!req) { HUD.message('Fullscreen is not supported in this browser'); return; }
    doc.documentElement.requestFullscreen().then(() => {
      if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(noop);
    }).catch(noop);
  },

  bindHotbar(root) {
    const bar = root.querySelector('#hotbar');
    listen(bar, 'pointerdown', (e) => {
      const slot = e.target.closest('.hslot');
      if (!slot) return;
      e.stopPropagation();
      player.hotbar = Array.prototype.indexOf.call(bar.children, slot);
      HUD.refreshHotbar();
    });
  },

  // Containers: a tap is a left click, a long press is a right click (split / place one).
  bindScreens(root) {
    const screenEl = root.querySelector('#screen');
    let timer = null, swallow = false, startX = 0, startY = 0;
    const cancel = () => { if (timer) { clearTimeout(timer); timer = null; } };
    listen(screenEl, 'pointerdown', (e) => {
      swallow = false;
      const slot = e.target.closest ? e.target.closest('.slot') : null;
      if (!slot || e.pointerType !== 'touch') return;
      startX = e.clientX; startY = e.clientY;
      cancel();
      timer = setTimeout(() => {
        timer = null; swallow = true;
        slot.dispatchEvent(new MouseEvent('mousedown', { button: 2, bubbles: true, cancelable: true }));
      }, LONG_PRESS_MS);
    });
    listen(screenEl, 'pointermove', (e) => { if (timer && Math.hypot(e.clientX - startX, e.clientY - startY) > 10) cancel(); });
    listen(screenEl, 'pointerup', cancel);
    listen(screenEl, 'pointercancel', cancel);
    listen(screenEl, 'mousedown', (e) => { if (swallow && e.isTrusted) { e.stopPropagation(); e.preventDefault(); } }, true);
    listen(root.querySelector('#tc-close'), 'click', () => Screens.close());
  },

  // The orientation is read from the real size of the page (not a media query):
  // iOS reports stale sizes right after a rotation, the page may live inside an
  // iframe, and a phone with the rotation lock on can never turn to landscape.
  // So the rotate prompt is dismissible and portrait stays playable.
  bindOrientation(root) {
    const check = () => this.checkOrientation();
    listen(window, 'resize', check);
    listen(window, 'orientationchange', () => { check(); setTimeout(check, 150); setTimeout(check, 500); });
    if (window.visualViewport) listen(window.visualViewport, 'resize', check);
    listen(root.querySelector('#tc-portrait'), 'click', () => { this.allowPortrait = true; this.checkOrientation(); });
    this.checkOrientation();
  },

  checkOrientation() {
    const portrait = window.innerHeight > window.innerWidth;
    if (!portrait) this.allowPortrait = false;
    const blocked = portrait && !this.allowPortrait;
    this.root.classList.toggle('vc-portrait', portrait);
    this.root.classList.toggle('vc-rotate', blocked);
    if (blocked && Input.locked) Input.unlock();
  },

  bindBrowserQuirks(root) {
    // Safari ignores user-scalable=no: block pinch zoom explicitly.
    listen(document, 'gesturestart', (e) => e.preventDefault());
    // iPhone has no Fullscreen API.
    const supported = !!(document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen);
    if (!supported) this.ui.querySelector('#tc-full').style.display = 'none';
  }
};
