import JSZip from 'jszip';
import { listen } from './lifecycle.js';
import { $, Events, floor } from './01-utilities.js';
import { Blocks, Items } from './02-registry.js';
import { Atlas, ResourcePack } from './05-atlas.js';
import { world } from './06-world.js';
import { BIOMES } from './07-terrain.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Player, player } from './11-player.js';
import { Interaction } from './12-interaction.js';
import { Screens } from './13-inventory.js';
import { Entities, Particles } from './14-entities.js';
import { Mobs } from './15-mobs.js';
import { Sky, Weather } from './17-sky.js';
import { Game } from './19-game.js';
import { Cloud } from './21-cloud.js';

// HUD, MESSAGES, PERSISTENCE, MENUS
export const HUD = {
  debug: true, fps: 0, frames: 0, fpsTimer: 0, uiTimer: 0, nameTimer: 0, flashTimer: 0,
  HEART: ['.XX.XX.', 'XXXXXXX', 'XXXXXXX', '.XXXXX.', '..XXX..', '...X...'],
  FOOD: ['..XXX..', '.XXXXX.', '.XXXXX.', '..XXX..', '...XX..', '..XX...'],
  BUBBLE: ['..XXX..', '.X...X.', 'X.....X', 'X.....X', '.X...X.', '..XXX..'],
  init() {
    const hb = $('hotbar'); hb.innerHTML = '';
    for (let i = 0; i < 9; i++) { const d = document.createElement('div'); d.className = 'hslot'; d.innerHTML = '<img alt=""><span class="cnt"></span><div class="dur hidden"><i></i></div>'; hb.appendChild(d); }
    this.refreshHotbar();
  },
  refreshHotbar() {
    const slots = $('hotbar').children;
    for (let i = 0; i < 9; i++) { const el = slots[i]; el.classList.toggle('sel', i === player.hotbar); Screens.renderSlot(el, player.inventory[i]); }
    const s = player.inventory[player.hotbar];
    if (s && s.name !== this.lastName) { const it = Items.get(s.name); $('itemname').textContent = it ? it.displayName : s.name; $('itemname').style.opacity = 1; this.nameTimer = 1.5; }
    else if (!s) $('itemname').style.opacity = 0;
    this.lastName = s ? s.name : null;
  },
  message(text) {
    const box = $('msgs'); const d = document.createElement('div'); d.textContent = text; box.appendChild(d);
    while (box.children.length > 6) box.removeChild(box.firstChild);
    setTimeout(() => { if (d.parentNode) d.parentNode.removeChild(d); }, 6000);
  },
  flashDamage() { $('damage-flash').style.background = 'rgba(255,0,0,0.35)'; this.flashTimer = 0.2; },
  glyph(ctx, rows, x, y, color) { ctx.fillStyle = color; for (let j = 0; j < rows.length; j++) for (let i = 0; i < rows[j].length; i++) if (rows[j][i] === 'X') ctx.fillRect(x + i, y + j, 1, 1); },
  drawBars() {
    const cv = $('bars'), ctx = cv.getContext('2d'); ctx.clearRect(0, 0, cv.width, cv.height);
    if (Player.isCreative()) return;
    const p = player;
    for (let i = 0; i < 10; i++) {
      const hp = p.health - i * 2; const x = i * 8, y = 12;
      this.glyph(ctx, this.HEART, x, y, '#3a0d0d');
      if (hp >= 2) this.glyph(ctx, this.HEART, x, y, p.hurtTimer > 0 ? '#ff8080' : '#e32020');
      else if (hp === 1) { ctx.save(); ctx.beginPath(); ctx.rect(x, y, 4, 8); ctx.clip(); this.glyph(ctx, this.HEART, x, y, '#e32020'); ctx.restore(); }
    }
    for (let i = 0; i < 10; i++) {
      const f = p.hunger - (9 - i) * 2; const x = 100 + i * 8, y = 12;
      this.glyph(ctx, this.FOOD, x, y, '#3a2a10');
      if (f >= 2) this.glyph(ctx, this.FOOD, x, y, '#c98a3a');
      else if (f === 1) { ctx.save(); ctx.beginPath(); ctx.rect(x + 3, y, 4, 8); ctx.clip(); this.glyph(ctx, this.FOOD, x, y, '#c98a3a'); ctx.restore(); }
    }
    if (p.headInWater || p.air < 300) { const bubbles = Math.ceil(p.air / 30); for (let i = 0; i < bubbles; i++) this.glyph(ctx, this.BUBBLE, 100 + (9 - i) * 8, 2, '#9fd8ff'); }
  },
  update(dt) {
    const now = performance.now();
    this.frames++; this.uiTimer += dt;
    if (!this.fpsStart) this.fpsStart = now;
    if (now - this.fpsStart >= 500) { this.fps = Math.round(this.frames / ((now - this.fpsStart) / 1000)); this.frames = 0; this.fpsStart = now; }
    if (this.nameTimer > 0) { this.nameTimer -= dt; if (this.nameTimer <= 0) $('itemname').style.opacity = 0; }
    if (this.flashTimer > 0) { this.flashTimer -= dt; if (this.flashTimer <= 0) $('damage-flash').style.background = 'rgba(255,0,0,0)'; }
    $('water-tint').style.background = player.headInWater ? 'rgba(20,60,160,0.35)' : 'rgba(20,60,160,0)';
    $('fire-overlay').classList.toggle('hidden', !(player.fire > 0 && !Player.isCreative()));
    if (this.uiTimer < 0.1) return;
    this.uiTimer = 0;
    this.drawBars();
    const p = player;
    const bx = floor(p.x), by = floor(p.y), bz = floor(p.z);
    const bio = BIOMES[world.getBiome(bx, bz)];
    $('mode').textContent = `${Game.mode === 'creative' ? 'Creative' : 'Survival'}${p.flying ? ' · Flying' : ''}${p.sprinting ? ' · Sprinting' : ''}\n${bio.name} · ${Sky.clockString()}${Weather.amount > 0.5 ? (Weather.snowMode ? ' · Snow' : ' · Rain') : ''}`;
    if (this.debug) {
      const sky = world.getSky(bx, by, bz), blk = world.getBlockLight(bx, by, bz);
      $('debug').textContent = `FPS ${this.fps}\nXYZ ${p.x.toFixed(1)} / ${p.y.toFixed(1)} / ${p.z.toFixed(1)}\nChunk ${bx >> 4}, ${bz >> 4}  Light sky ${sky} block ${blk}\nBiome ${bio.name}  Seed ${Game.seed}\nChunks ${ChunkManager.stats.loaded} loaded · gen ${ChunkManager.stats.generated} · meshed ${ChunkManager.stats.meshed}\nEntities ${Entities.list.length} · Mobs ${Mobs.list.length} · Particles ${Particles.n}\n${Interaction.target ? 'Target: ' + Blocks.byId[world.getBlock(Interaction.target.x, Interaction.target.y, Interaction.target.z)].displayName + ' meta ' + world.getMeta(Interaction.target.x, Interaction.target.y, Interaction.target.z) : ''}`;
    } else $('debug').textContent = `FPS ${this.fps}`;
  }
};


export const Save = {
  KEY: 'voxelcraft_save_v1',
  serialize() {
    const chunks = [];
    for (const c of world.chunks.values()) { if (c.pendingEdits) chunks.push(c.pendingEdits); else if (c.modified) chunks.push(world.serializeChunk(c)); }
    for (const c of world.stored.values()) chunks.push(c.pendingEdits || world.serializeChunk(c));
    for (const rec of world.savedEdits.values()) chunks.push(rec);
    const p = player;
    return { version: 2, cloudId: Cloud.link ? Cloud.link.id : undefined, seed: Game.seed, time: Sky.time, day: Sky.day, mode: Game.mode, raining: Weather.raining,
      player: { x: p.x, y: p.y, z: p.z, yaw: p.yaw, pitch: p.pitch, health: p.health, hunger: p.hunger, saturation: p.saturation, inventory: p.inventory, hotbar: p.hotbar, spawn: p.spawn, flying: p.flying },
      chunks };
  },
  // localStorage copy is deflated with JSZip (base64) so many chunks fit in the ~5 MB quota.
  async save(silent) {
    try {
      const data = this.serialize(), json = JSON.stringify(data);
      const zip = new JSZip(); zip.file('world.json', json);
      const b64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 6 } });
      localStorage.setItem(this.KEY, b64);
      Cloud.sync(data);
      if (!silent) HUD.message(`World saved (${(b64.length / 1024).toFixed(0)} KB compressed, ${data.chunks.length} modified chunks)`);
      return true;
    } catch (e) { HUD.message('Save failed: ' + (e.name === 'QuotaExceededError' ? 'localStorage full — use Export JSON' : e.message)); return false; }
  },
  // Synchronous fallback used on page unload (deflate is async); loadData accepts both formats.
  saveSync() { try { localStorage.setItem(this.KEY, JSON.stringify(this.serialize())); } catch (e) { /* quota: keep the previous compressed save */ } },
  hasSave() { try { return !!localStorage.getItem(this.KEY); } catch (e) { return false; } },
  async loadData() {
    try {
      const raw = localStorage.getItem(this.KEY); if (!raw) return null;
      if (raw.charAt(0) === '{') return JSON.parse(raw);
      const zip = await JSZip.loadAsync(raw, { base64: true });
      return JSON.parse(await zip.file('world.json').async('string'));
    } catch (e) { HUD.message('Load failed: ' + e.message); return null; }
  },
  apply(data) {
    if (!data || (data.version !== 1 && data.version !== 2)) { HUD.message('Save data invalid'); return false; }
    Game.start(String(data.seed), data);
    return true;
  },
  async toShareCode() {
    const zip = new JSZip(); zip.file('world.json', JSON.stringify(this.serialize()));
    const b64 = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  },
  async fromShareCode(code) {
    let b64 = String(code).trim().replace(/ /g, '+').replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    const bin = atob(b64);
    if (bin.charAt(0) === '{') return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (ch) => ch.charCodeAt(0))));
    const zip = await JSZip.loadAsync(b64, { base64: true });
    return JSON.parse(await zip.file('world.json').async('string'));
  },
  async copyShareLink() {
    let url = '', online = false;
    try {
      if (Cloud.enabled) {
        try { url = await Cloud.share(this.serialize()); online = true; }
        catch (e) { HUD.message('Online link failed (' + e.message + '), making an offline link instead'); }
      }
      if (!url) url = location.origin + location.pathname + '#game=' + await this.toShareCode();
      await navigator.clipboard.writeText(url);
      const kb = (url.length / 1024).toFixed(0);
      if (online) HUD.message('Link copied. It updates while you play; only this browser can update it.');
      else HUD.message(url.length > 1500000 ? `Link copied (${kb} KB) but it is very large; use Export JSON if it fails to open` : `Link copied (${kb} KB). Open it to load this world.`);
    } catch (e) {
      if (!url) { HUD.message('Share failed: ' + e.message); return; }
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([url], { type: 'text/plain' })); a.download = `voxelcraft_${Game.seed}_link.txt`; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      HUD.message('Clipboard blocked, link saved as ' + a.download);
    }
  },
  async loadCloudWorld(id) {
    try {
      const data = await Cloud.fetchWorld(id);
      history.replaceState(null, '', location.pathname);
      if (Cloud.tokens()[id]) Cloud.pendingOwnerId = id;
      return this.apply(data);
    } catch (e) { HUD.message('Could not open the shared world: ' + e.message); return false; }
  },
  async loadFromLocation() {
    const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
    const query = new URLSearchParams(location.search);
    const worldId = hash.get('w') || query.get('w');
    if (worldId) return this.loadCloudWorld(worldId);
    const code = hash.get('game') || hash.get('json') || query.get('game') || query.get('json');
    if (!code) return false;
    try {
      const data = await this.fromShareCode(code);
      history.replaceState(null, '', location.pathname);
      return this.apply(data);
    } catch (e) { HUD.message('Share link invalid: ' + e.message); return false; }
  },
  exportFile() {
    const json = JSON.stringify(this.serialize());
    const blob = new Blob([json], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `voxelcraft_${Game.seed}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    HUD.message('Exported ' + a.download);
  },
  importFile(file) {
    const r = new FileReader();
    r.onload = () => { try { this.apply(JSON.parse(r.result)); } catch (e) { HUD.message('Import failed: ' + e.message); } };
    r.readAsText(file);
  }
};


export const Menus = {
  init() {
    const packStatus = (txt) => { $('packstatus').textContent = txt; $('packstatus2').textContent = txt; };
    const loadPack = async (file) => {
      if (!file) return;
      packStatus('Loading ' + file.name + ' …');
      try { const r = await ResourcePack.load(file); packStatus(`Loaded "${file.name}": ${r.count}/${r.total} textures matched, ${Atlas.tileRes}x resolution (missing ones use procedural art).`); HUD.message('Resource pack loaded: ' + file.name); }
      catch (e) { console.error(e); packStatus('Failed to read pack: ' + e.message); }
    };
    listen($('pack-file'), 'change', (e) => loadPack(e.target.files[0]));
    listen($('pack-file-2'), 'change', (e) => loadPack(e.target.files[0]));
    listen($('btn-unload-pack'), 'click', () => { ResourcePack.unload(); packStatus('No pack loaded — using procedural textures.'); });
    const dz = $('dropzone');
    ['dragenter', 'dragover'].forEach(ev => listen(dz, ev, (e) => { e.preventDefault(); dz.classList.add('over'); }));
    ['dragleave', 'drop'].forEach(ev => listen(dz, ev, (e) => { e.preventDefault(); dz.classList.remove('over'); }));
    listen(dz, 'drop', (e) => { const f = e.dataTransfer.files[0]; if (f && f.name.toLowerCase().endsWith('.zip')) loadPack(f); else packStatus('Please drop a .zip resource pack'); });
    // Whole-window drop also works while playing
    listen(window, 'dragover', (e) => e.preventDefault());
    listen(window, 'drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && f.name.toLowerCase().endsWith('.zip')) loadPack(f); });

    // Auto-load a pack served next to index.html (needs http://, not file://): ?pack=name.zip or resourcepack.zip
    if (location.protocol.startsWith('http')) {
      const packUrl = new URLSearchParams(location.search).get('pack') || 'resourcepack.zip';
      packStatus('Checking for ' + packUrl + ' …');
      fetch(packUrl).then(r => r.ok ? r.blob() : null).then(blob => {
        if (!blob || blob.size < 1024) { packStatus('No pack loaded — using procedural textures. Drop a .zip here to load one.'); return; }
        return loadPack(new File([blob], packUrl.split('/').pop()));
      }).catch(() => packStatus('No pack loaded — using procedural textures.'));
    }
    listen($('btn-play'), 'click', () => {
      const seed = $('seed-input').value.trim() || String(Math.floor(Math.random() * 1e9));
      Game.mode = $('mode-select').value; ChunkManager.setRenderDistance(parseInt($('rd-input').value) || 6); $('rd-slider').value = ChunkManager.renderDistance; $('rd-val').textContent = ChunkManager.renderDistance;
      Game.start(seed, null);
    });
    listen($('btn-continue'), 'click', async () => { const d = await Save.loadData(); if (d) Save.apply(d); else HUD.message('No saved world found'); });
    $('btn-continue').disabled = !Save.hasSave();
    listen($('btn-resume'), 'click', () => Game.resume());
    listen($('btn-save'), 'click', () => Save.save(false));
    listen($('btn-load'), 'click', async () => { const d = await Save.loadData(); if (d) Save.apply(d); else HUD.message('No saved world found'); });
    listen($('btn-export'), 'click', () => Save.exportFile());
    listen($('btn-share'), 'click', () => Save.copyShareLink());
    listen($('import-file'), 'change', (e) => { if (e.target.files[0]) Save.importFile(e.target.files[0]); e.target.value = ''; });
    listen($('btn-mode'), 'click', () => Game.toggleMode());
    listen($('btn-newworld'), 'click', () => { Save.save(true); Game.stop(); });
    listen($('rd-slider'), 'input', (e) => { ChunkManager.setRenderDistance(parseInt(e.target.value)); $('rd-val').textContent = e.target.value; });
    listen($('btn-respawn'), 'click', () => Player.respawn());
    Events.on('unlock', () => {
      if (Screens.suppressUnlock) { Screens.suppressUnlock = false; return; }
      if (Game.running && !Screens.isOpen() && !player.dead && !Game.paused && Game.ready) Game.pause();
    });
  }
};
