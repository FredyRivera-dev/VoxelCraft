import { Game } from './19-game.js';
import { HUD, Save } from './18-hud-persistence.js';
import { listen } from './lifecycle.js';

// Optional online links. When the server has GENERATE_LINKS enabled, sharing a
// world uploads it and gives back a short ?w=<id> link. The browser that
// created the link keeps a secret edit token and keeps the shared copy updated
// while it plays; everybody else only gets a read-only copy.
const TOKENS_KEY = 'voxelcraft_cloud_tokens_v1';
const MIN_SYNC_MS = 120000;

const toBase64Url = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const hashString = (s) => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return h + ':' + s.length;
};
const contentHash = (data) => hashString(JSON.stringify([data.chunks, data.mode, data.player && data.player.inventory]));
const through = async (bytes, transform) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer());
const errorText = async (res) => {
  try { const j = await res.json(); if (j && j.error) return j.error; } catch (e) { /* not json */ }
  return 'server error ' + res.status;
};

export const Cloud = {
  enabled: false,
  link: null,
  pendingOwnerId: null,
  lastHash: '',
  lastUpload: 0,
  busy: false,
  failing: false,

  init() {
    listen(document, 'visibilitychange', () => { if (document.visibilityState === 'hidden') this.sync(null, true); });
    return fetch('/api/links', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .then((j) => { this.enabled = j.enabled === true; })
      .catch(() => { this.enabled = false; });
  },

  tokens() {
    try { return JSON.parse(localStorage.getItem(TOKENS_KEY) || '{}') || {}; } catch (e) { return {}; }
  },
  remember(id, token) {
    try { const t = this.tokens(); t[id] = token; localStorage.setItem(TOKENS_KEY, JSON.stringify(t)); } catch (e) { /* storage unavailable: the link works but cannot be updated later */ }
  },

  async pack(data) {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    return typeof CompressionStream === 'undefined' ? bytes : through(bytes, new CompressionStream('gzip'));
  },
  async unpack(bytes) {
    const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? await through(bytes, new DecompressionStream('gzip')) : bytes;
    return JSON.parse(new TextDecoder().decode(raw));
  },

  linkUrl(id) { return location.origin + location.pathname + '?w=' + id; },

  // Called by Game.start for every world that begins: the link only survives
  // when this browser owns the world being opened.
  onWorldStart(data) {
    const fromCloud = !!this.pendingOwnerId;
    const id = this.pendingOwnerId || (data && data.cloudId);
    this.pendingOwnerId = null;
    this.link = null; this.lastHash = ''; this.lastUpload = 0; this.failing = false;
    if (!id) return;
    const token = this.tokens()[id];
    if (!token) return;
    this.link = { id, token };
    if (fromCloud) { this.lastHash = contentHash(data); this.lastUpload = Date.now(); }
  },

  async share(data) {
    if (this.link) { await this.put(data); return this.linkUrl(this.link.id); }
    const token = toBase64Url(crypto.getRandomValues(new Uint8Array(32)));
    const res = await fetch('/api/worlds', { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'x-edit-token': token }, body: await this.pack(data) });
    if (!res.ok) throw new Error(await errorText(res));
    const { id } = await res.json();
    this.remember(id, token);
    this.link = { id, token }; this.lastHash = contentHash(data); this.lastUpload = Date.now(); this.failing = false;
    return this.linkUrl(id);
  },

  async put(data) {
    const { id, token } = this.link;
    const res = await fetch('/api/worlds/' + id, { method: 'PUT', headers: { 'content-type': 'application/octet-stream', 'x-edit-token': token }, body: await this.pack(data) });
    if (res.status === 403 || res.status === 404) {
      this.link = null;
      throw new Error(res.status === 404 ? 'the shared world expired' : 'this browser is not the owner');
    }
    if (!res.ok) throw new Error(await errorText(res));
    this.lastHash = contentHash(data); this.lastUpload = Date.now(); this.failing = false;
  },

  // Keeps the shared copy up to date: only when something changed and not more
  // often than every two minutes (unless the tab is being hidden).
  async sync(data, force) {
    if (!this.link || this.busy || !Game.running || !Game.ready) return;
    const state = data || Save.serialize();
    if (contentHash(state) === this.lastHash) return;
    if (!force && Date.now() - this.lastUpload < MIN_SYNC_MS) return;
    this.busy = true;
    try { await this.put(state); }
    catch (e) { if (!this.failing) HUD.message('Online link not updated: ' + e.message); this.failing = true; }
    finally { this.busy = false; }
  },

  async fetchWorld(id) {
    const res = await fetch('/api/worlds/' + encodeURIComponent(id), { cache: 'no-store' });
    if (res.status === 404) throw new Error('world not found or expired');
    if (!res.ok) throw new Error(await errorText(res));
    return this.unpack(new Uint8Array(await res.arrayBuffer()));
  }
};
