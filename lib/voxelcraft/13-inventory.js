import { listen } from './lifecycle.js';
import { $, Events, TICK_RATE, rng } from './01-utilities.js';
import { B, Items, prettify } from './02-registry.js';
import { Recipes } from './03-recipes.js';
import { Atlas } from './05-atlas.js';
import { SET_NO_NOTIFY, world } from './06-world.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Input, Player, player } from './11-player.js';
import { Entities, Particles } from './14-entities.js';
import { HUD } from './18-hud-persistence.js';
import { Game } from './19-game.js';

// INVENTORY MODEL + CONTAINER SCREENS
// Stacks are plain objects {name, count, dur?}. player.inventory has 36 slots:
// 0-8 hotbar, 9-35 main grid. Screens render DOM slot grids for the player
// inventory (2x2 crafting), crafting table (3x3), furnace, chest and the
// creative catalogue. Click/right-click/shift-click semantics follow vanilla.
export const Inventory = {
  maxStack(name) { const it = Items.get(name); return it ? it.stack : 64; },
  canMerge(a, b) { return a && b && a.name === b.name && !a.dur && !b.dur && this.maxStack(a.name) > 1; },
  // Add a stack to a slot array; returns the number of items that did not fit.
  add(slots, stack, from = 0, to = slots.length) {
    let left = stack.count;
    const max = this.maxStack(stack.name);
    if (max > 1 && !stack.dur) for (let i = from; i < to && left > 0; i++) { const s = slots[i]; if (s && s.name === stack.name && !s.dur && s.count < max) { const n = Math.min(max - s.count, left); s.count += n; left -= n; } }
    for (let i = from; i < to && left > 0; i++) if (!slots[i]) { const n = Math.min(max, left); slots[i] = { name: stack.name, count: n }; if (stack.dur) slots[i].dur = stack.dur; left -= n; }
    return left;
  },
  addToPlayer(stack) { const left = this.add(player.inventory, stack); HUD.refreshHotbar(); return left; },
  count(slots, name) { let n = 0; for (const s of slots) if (s && s.name === name) n += s.count; return n; },
  removeItem(slots, name, count) {
    if (this.count(slots, name) < count) return false;
    for (let i = 0; i < slots.length && count > 0; i++) { const s = slots[i]; if (s && s.name === name) { const n = Math.min(s.count, count); s.count -= n; count -= n; if (s.count <= 0) slots[i] = null; } }
    HUD.refreshHotbar(); return true;
  },
  consumeHeld() { const s = Player.held(); if (!s) return; if (Player.isCreative()) return; s.count--; if (s.count <= 0) player.inventory[player.hotbar] = null; HUD.refreshHotbar(); },
  replaceHeld(stack) {
    const s = Player.held(); if (!s) return;
    if (s.count <= 1) player.inventory[player.hotbar] = stack;
    else { s.count--; const left = this.add(player.inventory, stack); if (left) Entities.spawnItem(player.x, player.y + 1, player.z, { name: stack.name, count: left }); }
    HUD.refreshHotbar();
  },
  damageHeldTool() {
    const s = Player.held(); if (!s || Player.isCreative()) return;
    const it = Items.get(s.name); if (!it || !it.tool) return;
    s.dur = (s.dur || 0) + 1;
    if (s.dur >= it.tool.durability) { player.inventory[player.hotbar] = null; HUD.message(it.displayName + ' broke!'); Particles.burst(player.x, player.y + 1.2, player.z, 8, [0.6, 0.6, 0.6]); }
    HUD.refreshHotbar();
  }
};


export const Furnace = {
  COOK_TICKS: 200,
  create() { return { type: 'furnace', input: null, fuel: null, output: null, burn: 0, burnTotal: 0, cook: 0 }; },
  canSmelt(t) {
    if (!t.input) return false;
    const out = Recipes.smelting[t.input.name]; if (!out) return false;
    if (!t.output) return true;
    return t.output.name === out && t.output.count < Inventory.maxStack(out);
  },
  tick(t, x, y, z) {
    const wasLit = t.burn > 0;
    if (t.burn > 0) t.burn--;
    if (this.canSmelt(t)) {
      if (t.burn <= 0 && t.fuel) {
        const f = Recipes.fuels[t.fuel.name];
        if (f) { t.burn = t.burnTotal = f.seconds * TICK_RATE; t.fuel.count--; if (t.fuel.count <= 0) t.fuel = f.container ? { name: f.container, count: 1 } : null; }
      }
      if (t.burn > 0) {
        t.cook++;
        if (t.cook >= this.COOK_TICKS) {
          t.cook = 0;
          const out = Recipes.smelting[t.input.name];
          if (t.output) t.output.count++; else t.output = { name: out, count: 1 };
          t.input.count--; if (t.input.count <= 0) t.input = null;
        }
      } else t.cook = Math.max(0, t.cook - 2);
    } else t.cook = 0;
    const lit = t.burn > 0;
    if (lit !== wasLit) {
      const id = world.getBlock(x, y, z);
      if (id === B.furnace || id === B.furnace_lit) { const meta = world.getMeta(x, y, z); world.setBlock(x, y, z, lit ? B.furnace_lit : B.furnace, meta, SET_NO_NOTIFY); world.setTile(x, y, z, t); }
    }
  }
};
// Each game tick, run every furnace in loaded chunks (setBlock above keeps the tile because the id swap re-sets it)
Events.on('tick', () => {
  for (const c of world.chunks.values()) {
    if (!c.tiles.size || Math.abs(c.cx - ChunkManager.pcx) > 4 || Math.abs(c.cz - ChunkManager.pcz) > 4) continue;
    for (const [i, t] of c.tiles) if (t.type === 'furnace') Furnace.tick(t, c.cx * 16 + (i >> 11), i & 127, c.cz * 16 + ((i >> 7) & 15));
  }
});
// Dropping a container drops its contents
Events.on('tileRemoved', (x, y, z, tile) => {
  const drop = (s) => { if (s) Entities.spawnItem(x + 0.5, y + 0.5, z + 0.5, s, (rng.next() - 0.5) * 2, 2, (rng.next() - 0.5) * 2); };
  if (tile.type === 'chest') tile.slots.forEach(drop);
  if (tile.type === 'furnace') { drop(tile.input); drop(tile.fuel); drop(tile.output); }
  if (Screens.isOpen() && Screens.data && Screens.data.x === x && Screens.data.y === y && Screens.data.z === z) Screens.close();
});


export const Screens = {
  current: null, data: null, cursor: null, containers: {}, craft2: new Array(4).fill(null), craft9: new Array(9).fill(null), result: [null],
  suppressUnlock: false, tab: 'blocks',
  isOpen() { return !!this.current; },
  open(type, data) {
    if (this.current) this.close();
    this.current = type; this.data = data || null;
    this.suppressUnlock = Input.locked; Input.unlock();
    $('screen').classList.remove('hidden');
    this.render();
  },
  close() {
    if (!this.current) return;
    // return crafting grid + cursor to the inventory (or drop)
    const give = (s) => { if (!s) return; const left = Inventory.add(player.inventory, s); if (left) Entities.spawnItem(player.x, player.y + 1, player.z, { name: s.name, count: left, dur: s.dur }); };
    for (let i = 0; i < 4; i++) { give(this.craft2[i]); this.craft2[i] = null; }
    for (let i = 0; i < 9; i++) { give(this.craft9[i]); this.craft9[i] = null; }
    give(this.cursor); this.cursor = null; this.result[0] = null;
    this.current = null; this.data = null;
    $('screen').classList.add('hidden'); $('cursor-stack').style.display = 'none'; $('tooltip').style.display = 'none';
    HUD.refreshHotbar();
    if (Game.running && !Game.paused && !player.dead) Input.lock();
  },
  slotHTML(c, i, cls = '') { return `<div class="slot ${cls}" data-c="${c}" data-i="${i}"><img alt=""><span class="cnt"></span><div class="dur hidden"><i></i></div></div>`; },
  gridHTML(c, n, cols, start = 0, cls = '') { let h = `<div class="grid" style="grid-template-columns: repeat(${cols}, 40px)">`; for (let i = 0; i < n; i++) h += this.slotHTML(c, start + i, cls); return h + '</div>'; },
  playerInvHTML() { return `<div class="section"><div class="title">Inventory</div>${this.gridHTML('inv', 27, 9, 9)}</div><div class="section">${this.gridHTML('inv', 9, 9, 0)}</div>`; },
  render() {
    const P = $('screen-panel'); const t = this.current;
    this.containers = { inv: player.inventory, craft2: this.craft2, craft9: this.craft9, result: this.result };
    let html = '';
    if (t === 'inventory') {
      if (Player.isCreative()) { this.current = 'creative'; this.render(); return; }
      html = `<h2>Crafting</h2><div class="row">${this.gridHTML('craft2', 4, 2)}<div class="arrow"><i></i></div>${this.slotHTML('result', 0, 'result')}</div>${this.playerInvHTML()}`;
    } else if (t === 'crafting') {
      html = `<h2>Crafting Table</h2><div class="row">${this.gridHTML('craft9', 9, 3)}<div class="arrow"><i></i></div>${this.slotHTML('result', 0, 'result')}</div>${this.playerInvHTML()}`;
    } else if (t === 'furnace') {
      const tile = world.getTile(this.data.x, this.data.y, this.data.z);
      this.containers.fin = { get 0() { return tile.input; }, set 0(v) { tile.input = v; }, length: 1 };
      this.containers.ffuel = { get 0() { return tile.fuel; }, set 0(v) { tile.fuel = v; }, length: 1 };
      this.containers.fout = { get 0() { return tile.output; }, set 0(v) { tile.output = v; }, length: 1 };
      html = `<h2>Furnace</h2><div class="row"><div class="col">${this.slotHTML('fin', 0)}<div class="flame"><i id="furnace-flame"></i></div>${this.slotHTML('ffuel', 0)}</div><div class="arrow"><i id="furnace-arrow"></i></div>${this.slotHTML('fout', 0, 'result')}</div>${this.playerInvHTML()}`;
    } else if (t === 'chest') {
      const tile = world.getTile(this.data.x, this.data.y, this.data.z);
      this.containers.chest = tile.slots;
      html = `<h2>Chest</h2>${this.gridHTML('chest', 27, 9)}${this.playerInvHTML()}`;
    } else if (t === 'creative') {
      this.current = 'creative';
      const tabs = ['blocks', 'materials', 'tools', 'food', 'misc'].map(n => `<button class="btn small ${n === this.tab ? 'sel' : ''}" data-tab="${n}">${prettify(n)}</button>`).join('');
      const list = Items.list.filter(it => it.creativeTab === this.tab);
      this.containers.catalog = list.map(it => ({ name: it.name, count: it.stack }));
      html = `<h2>Creative Inventory</h2><div class="row">${tabs}<span style="font-size:11px">Click: take stack · Click catalogue with item: delete</span></div><div class="catalog">${list.map((it, i) => this.slotHTML('catalog', i)).join('')}</div>${this.playerInvHTML()}`;
    }
    P.innerHTML = html;
    P.onclick = null;
    P.querySelectorAll('[data-tab]').forEach(b => listen(b, 'click', () => { this.tab = b.dataset.tab; this.render(); }));
    P.querySelectorAll('.slot').forEach(el => {
      listen(el, 'mousedown', (e) => { e.preventDefault(); this.onSlot(el.dataset.c, +el.dataset.i, e.button, e.shiftKey); });
      listen(el, 'mouseenter', () => this.showTooltip(el));
      listen(el, 'mouseleave', () => { $('tooltip').style.display = 'none'; });
    });
    this.refresh();
  },
  refresh() {
    if (!this.current) return;
    this.updateResult();
    $('screen-panel').querySelectorAll('.slot').forEach(el => this.renderSlot(el, this.containers[el.dataset.c][+el.dataset.i]));
    if (this.current === 'furnace') {
      const tile = world.getTile(this.data.x, this.data.y, this.data.z);
      if (tile) { $('furnace-arrow').style.width = (tile.cook / Furnace.COOK_TICKS * 100) + '%'; $('furnace-flame').style.height = (tile.burnTotal ? tile.burn / tile.burnTotal * 100 : 0) + '%'; }
    }
    this.renderCursor();
  },
  renderSlot(el, s) {
    const img = el.querySelector('img'), cnt = el.querySelector('.cnt'), dur = el.querySelector('.dur');
    if (!s) { img.style.display = 'none'; cnt.textContent = ''; dur.classList.add('hidden'); return; }
    img.style.display = 'block'; img.src = Atlas.getIcon(s.name);
    cnt.textContent = s.count > 1 ? s.count : '';
    const it = Items.get(s.name);
    if (it && it.tool && s.dur) { dur.classList.remove('hidden'); const f = 1 - s.dur / it.tool.durability; dur.firstElementChild.style.width = (f * 100) + '%'; dur.firstElementChild.style.background = f > 0.5 ? '#3f3' : f > 0.25 ? '#ff3' : '#f33'; }
    else dur.classList.add('hidden');
  },
  renderCursor() {
    const el = $('cursor-stack');
    if (!this.cursor) { el.style.display = 'none'; return; }
    el.style.display = 'block'; el.querySelector('img').src = Atlas.getIcon(this.cursor.name); el.querySelector('.cnt').textContent = this.cursor.count > 1 ? this.cursor.count : '';
  },
  showTooltip(el) {
    const s = this.containers[el.dataset.c][+el.dataset.i]; const tip = $('tooltip');
    if (!s) { tip.style.display = 'none'; return; }
    const it = Items.get(s.name); let text = it ? it.displayName : s.name;
    if (it && it.tool && it.tool.durability) text += `\nDurability ${it.tool.durability - (s.dur || 0)} / ${it.tool.durability}`;
    if (it && it.food) text += `\nRestores ${it.food.hunger / 2} hunger`;
    tip.textContent = text; tip.style.display = 'block';
    const r = el.getBoundingClientRect(); tip.style.left = (r.right + 6) + 'px'; tip.style.top = (r.top) + 'px';
  },
  updateResult() {
    if (this.current === 'inventory') this.result[0] = this.matchResult(this.craft2, 2, 2);
    else if (this.current === 'crafting') this.result[0] = this.matchResult(this.craft9, 3, 3);
  },
  matchResult(grid, w, h) { const r = Recipes.match(grid, w, h); return r ? { name: r.item, count: r.count } : null; },
  // Consume one of each ingredient in the active crafting grid
  consumeCraft() {
    const grid = this.current === 'inventory' ? this.craft2 : this.craft9;
    for (let i = 0; i < grid.length; i++) if (grid[i]) { grid[i].count--; if (grid[i].count <= 0) grid[i] = null; }
  },
  onSlot(c, i, button, shift) {
    const cont = this.containers[c]; if (!cont) return;
    const s = cont[i];
    const isCatalog = c === 'catalog', isResult = c === 'result' || c === 'fout';
    if (isCatalog) {
      if (this.cursor) this.cursor = null; else if (s) this.cursor = { name: s.name, count: button === 2 ? 1 : s.count };
      this.refresh(); return;
    }
    if (isResult) {
      if (!s) return;
      if (shift) { // craft/take as much as possible
        let guard = 0;
        while (guard++ < 64) {
          const out = cont[0]; if (!out) break;
          if (Inventory.add(player.inventory, { name: out.name, count: out.count }) > 0) break;
          if (c === 'result') { this.consumeCraft(); this.updateResult(); } else { cont[0] = null; }
        }
      } else {
        if (this.cursor && !(Inventory.canMerge(this.cursor, s) && this.cursor.count + s.count <= Inventory.maxStack(s.name))) return;
        if (this.cursor) this.cursor.count += s.count; else this.cursor = { name: s.name, count: s.count };
        if (c === 'result') this.consumeCraft(); else cont[0] = null;
      }
      this.refresh(); return;
    }
    if (c === 'ffuel' && this.cursor && !Recipes.fuels[this.cursor.name]) return;
    if (shift && s) { // quick move
      let left;
      if (c === 'inv') {
        if (this.current === 'chest') left = Inventory.add(this.containers.chest, s);
        else if (this.current === 'furnace') { if (Recipes.smelting[s.name] && !this.containers.fin[0]) { this.containers.fin[0] = s; left = 0; } else if (Recipes.fuels[s.name] && !this.containers.ffuel[0]) { this.containers.ffuel[0] = s; left = 0; } else left = i < 9 ? Inventory.add(player.inventory, s, 9, 36) : Inventory.add(player.inventory, s, 0, 9); }
        else left = i < 9 ? Inventory.add(player.inventory, s, 9, 36) : Inventory.add(player.inventory, s, 0, 9);
      } else left = Inventory.add(player.inventory, s);
      if (left === 0) cont[i] = null; else s.count = left;
      this.refresh(); return;
    }
    if (button === 0) {
      if (!this.cursor) { if (s) { cont[i] = null; this.cursor = s; } }
      else if (!s) { cont[i] = this.cursor; this.cursor = null; }
      else if (Inventory.canMerge(this.cursor, s)) { const max = Inventory.maxStack(s.name); const n = Math.min(max - s.count, this.cursor.count); s.count += n; this.cursor.count -= n; if (this.cursor.count <= 0) this.cursor = null; }
      else { cont[i] = this.cursor; this.cursor = s; }
    } else if (button === 2) {
      if (!this.cursor) { if (s) { const n = Math.ceil(s.count / 2); this.cursor = { name: s.name, count: n, dur: s.dur }; s.count -= n; if (s.count <= 0) cont[i] = null; } }
      else if (!s) { cont[i] = { name: this.cursor.name, count: 1, dur: this.cursor.dur }; this.cursor.count--; if (this.cursor.count <= 0) this.cursor = null; }
      else if (Inventory.canMerge(this.cursor, s) && s.count < Inventory.maxStack(s.name)) { s.count++; this.cursor.count--; if (this.cursor.count <= 0) this.cursor = null; }
    }
    this.refresh();
  },
  init() {
    listen(document, 'mousemove', (e) => { const el = $('cursor-stack'); if (el.style.display !== 'none') { el.style.left = (e.clientX - 18) + 'px'; el.style.top = (e.clientY - 18) + 'px'; } });
    listen($('screen'), 'mousedown', (e) => { if (e.target === $('screen')) this.close(); });
    Events.on('keypress', (code) => {
      if (code === 'KeyE') { if (this.isOpen()) this.close(); else if (Game.running && !Game.paused && !player.dead) this.open('inventory'); }
      else if (code === 'Escape' && this.isOpen()) this.close();
    });
    Events.on('atlasRebuilt', () => { if (this.isOpen()) this.refresh(); HUD.refreshHotbar(); });
  }
};
