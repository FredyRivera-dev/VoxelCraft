import { Game } from './19-game.js';
import { HUD } from './18-hud-persistence.js';
import { listen } from './lifecycle.js';

// ON-SCREEN ERROR REPORTING
// A phone has no console. When something breaks (a JavaScript error or the
// browser dropping the graphics context) the game would just go black, so the
// problem is shown on screen instead, ready to be screenshotted and reported.
const IGNORED = /ResizeObserver loop|^Script error\.?$/;

export const Diagnostics = {
  root: null, panel: null,

  init(root) {
    this.root = root;
    this.panel = null;
    listen(window, 'error', (e) => this.report(e.error || e.message, e.filename, e.lineno));
    listen(window, 'unhandledrejection', (e) => this.report(e.reason));
    listen(Game.canvas, 'webglcontextlost', () => this.report('The browser dropped the graphics context. The game will try to recover; if the screen stays black, reload the page.', null, null, true));
    listen(Game.canvas, 'webglcontextrestored', () => { this.hide(); HUD.message('Graphics restored'); });
  },

  isOurs(file) {
    if (!file) return true;
    return file.startsWith(location.origin) && !file.includes('/_vercel/');
  },

  report(error, file, line, soft) {
    const message = String((error && error.message) || error || 'Unknown error');
    if (IGNORED.test(message) || !this.isOurs(file) || this.panel) return;
    const stack = error && error.stack ? String(error.stack).split('\n').slice(0, 4).join('\n') : (file ? `${file}:${line}` : '');
    const box = document.createElement('div');
    box.id = 'vc-error';
    const title = document.createElement('strong');
    title.textContent = soft ? 'Graphics problem' : 'Something went wrong';
    const detail = document.createElement('pre');
    detail.textContent = message + (stack ? '\n' + stack : '') + '\n' + navigator.userAgent;
    const dismiss = document.createElement('button');
    dismiss.type = 'button'; dismiss.className = 'btn'; dismiss.textContent = 'Dismiss';
    dismiss.addEventListener('click', () => this.hide());
    const reload = document.createElement('button');
    reload.type = 'button'; reload.className = 'btn'; reload.textContent = 'Reload';
    reload.addEventListener('click', () => location.reload());
    box.append(title, detail, dismiss, reload);
    this.root.appendChild(box);
    this.panel = box;
  },

  hide() {
    if (this.panel) this.panel.remove();
    this.panel = null;
  }
};
