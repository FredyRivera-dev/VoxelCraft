import { CHUNK_H, CHUNK_VOL, CHUNK_W, DIRS, Events, SEA_LEVEL, bidx, chunkKey } from './01-utilities.js';
import { AIR, Blocks, isLeaves } from './02-registry.js';
import { Lighting } from './08-lighting.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Interaction } from './12-interaction.js';

// WORLD STORAGE — chunks, tile entities, the block-change pipeline
// Chunk = 16x128x16 column. Blocks/meta/sky-light/block-light are flat
// Uint8Arrays indexed by bidx(). `World.setBlock` is the single entry point
// for mutations: it updates the heightmap, relights, flags meshes dirty and
// notifies neighbours so dependent blocks (torches, crops, fluids...) react.
const SET_SILENT = 1;     // generation writes: no lighting, no notifications, no dirtying
export const SET_NO_NOTIFY = 2;  // skip neighbour notifications (used by fluid/redstone internals)
export const CH_EMPTY = 0, CH_GENERATED = 1, CH_DECORATED = 2, CH_LIT = 3;

export class Chunk {
  constructor(cx, cz) {
    this.cx = cx; this.cz = cz; this.key = chunkKey(cx, cz);
    this.blocks = new Uint8Array(CHUNK_VOL);
    this.meta = new Uint8Array(CHUNK_VOL);
    this.sky = new Uint8Array(CHUNK_VOL);
    this.blk = new Uint8Array(CHUNK_VOL);
    this.height = new Uint8Array(CHUNK_W * CHUNK_W); // highest non-air y + 1, index x*16+z
    this.biomes = new Uint8Array(CHUNK_W * CHUNK_W);
    this.state = CH_EMPTY;
    this.dirty = false;        // mesh out of date
    this.modified = false;     // contains non-generated changes (persisted in saves)
    this.mesh = null; this.waterMesh = null; this.meshed = false;
    this.tiles = new Map();    // local block index -> tile entity (chest/furnace/spawner data)
    this.edits = new Set();    // local indices changed after generation (player and simulation edits)
    this.pendingEdits = null;  // saved edit record waiting for this chunk to finish generating
    this.legacy = false;       // loaded from an old full-chunk save
    this.spawnedPassive = false;
  }
  get(x, y, z) { return this.blocks[bidx(x, y, z)]; }
  updateHeight(x, z) {
    let y = CHUNK_H - 1;
    const base = (x << 11) | (z << 7);
    while (y >= 0 && this.blocks[base | y] === 0) y--;
    this.height[x * CHUNK_W + z] = y + 1;
  }
  recomputeHeights() { for (let x = 0; x < CHUNK_W; x++) for (let z = 0; z < CHUNK_W; z++) this.updateHeight(x, z); }
}

class World {
  constructor() {
    this.chunks = new Map();          // key -> Chunk (loaded)
    this.stored = new Map();          // key -> Chunk (unloaded but modified, kept for persistence)
    this.pendingFeatures = new Map(); // key -> [[lx,y,lz,id,meta]...] features spilling into ungenerated chunks
    this.savedEdits = new Map();      // key -> saved edit record for chunks that are not created yet
    this.lastChunk = null;
    this.seed = 0;
  }
  reset(seed) {
    for (const c of this.chunks.values()) if (typeof ChunkManager !== 'undefined') ChunkManager.disposeMesh(c);
    this.chunks.clear(); this.stored.clear(); this.pendingFeatures.clear(); this.savedEdits.clear(); this.lastChunk = null; this.seed = seed;
  }
  getChunk(cx, cz) {
    const k = chunkKey(cx, cz);
    const lc = this.lastChunk;
    if (lc && lc.key === k) return lc;
    const c = this.chunks.get(k);
    if (c) this.lastChunk = c;
    return c || null;
  }
  chunkAt(x, z) { return this.getChunk(x >> 4, z >> 4); }
  isLoaded(x, z) { const c = this.chunkAt(x, z); return !!(c && c.state >= CH_GENERATED); }

  getBlock(x, y, z) {
    if (y < 0 || y >= CHUNK_H) return AIR;
    const c = this.chunkAt(x, z);
    if (!c || c.state === CH_EMPTY) return AIR;
    return c.blocks[bidx(x & 15, y, z & 15)];
  }
  getMeta(x, y, z) {
    if (y < 0 || y >= CHUNK_H) return 0;
    const c = this.chunkAt(x, z);
    return (c && c.state) ? c.meta[bidx(x & 15, y, z & 15)] : 0;
  }
  getDef(x, y, z) { return Blocks.byId[this.getBlock(x, y, z)]; }
  getSky(x, y, z) {
    if (y >= CHUNK_H) return 15; if (y < 0) return 0;
    const c = this.chunkAt(x, z);
    return (c && c.state) ? c.sky[bidx(x & 15, y, z & 15)] : 15;
  }
  getBlockLight(x, y, z) {
    if (y < 0 || y >= CHUNK_H) return 0;
    const c = this.chunkAt(x, z);
    return (c && c.state) ? c.blk[bidx(x & 15, y, z & 15)] : 0;
  }
  // Combined light 0..15 as seen by gameplay (mob spawning etc.) given the sky brightness 0..1
  getLightLevel(x, y, z, skyFactor) { return Math.max(this.getBlockLight(x, y, z), this.getSky(x, y, z) * skyFactor); }
  getHeight(x, z) { const c = this.chunkAt(x, z); return (c && c.state) ? c.height[(x & 15) * CHUNK_W + (z & 15)] : SEA_LEVEL; }
  getBiome(x, z) { const c = this.chunkAt(x, z); return (c && c.state) ? c.biomes[(x & 15) * CHUNK_W + (z & 15)] : 0; }
  isSolid(x, y, z) { return Blocks.byId[this.getBlock(x, y, z)].solid; }
  isOpaque(x, y, z) { return Blocks.byId[this.getBlock(x, y, z)].opaque; }


  setBlock(x, y, z, id, meta = 0, flags = 0) {
    if (y < 0 || y >= CHUNK_H) return false;
    const c = this.chunkAt(x, z);
    if (!c || c.state === CH_EMPTY) return false;
    const lx = x & 15, lz = z & 15, i = bidx(lx, y, lz);
    const oldId = c.blocks[i], oldMeta = c.meta[i];
    if (oldId === id && oldMeta === meta) return false;
    // Tile entity cleanup when the block type changes
    if (oldId !== id && c.tiles.has(i)) {
      const tile = c.tiles.get(i);
      c.tiles.delete(i);
      if (!(flags & SET_SILENT)) Events.emit('tileRemoved', x, y, z, tile, oldId);
    }
    c.blocks[i] = id; c.meta[i] = meta;
    // Heightmap
    const hi = lx * CHUNK_W + lz;
    if (id !== AIR) { if (y >= c.height[hi]) c.height[hi] = y + 1; }
    else if (y === c.height[hi] - 1) c.updateHeight(lx, lz);
    if (flags & SET_SILENT) return true;
    c.modified = true; c.edits.add(i);
    if (oldId !== id) Lighting.onBlockChanged(x, y, z, oldId, id);
    ChunkManager.markDirty(x, y, z);
    if (!(flags & SET_NO_NOTIFY)) {
      Events.emit('blockChanged', x, y, z, oldId, id, oldMeta, meta);
      this.notifyNeighbors(x, y, z);
    }
    return true;
  }
  setMeta(x, y, z, meta) {
    const c = this.chunkAt(x, z); if (!c || !c.state) return;
    const i = bidx(x & 15, y, z & 15);
    if (c.meta[i] === meta) return;
    c.meta[i] = meta; c.modified = true; c.edits.add(i);
    ChunkManager.markDirty(x, y, z);
  }
  // Tell the 6 neighbours that (x,y,z) changed so they can react (support checks, fluids, redstone).
  notifyNeighbors(x, y, z) {
    for (const d of DIRS) {
      const nx = x + d[0], ny = y + d[1], nz = z + d[2];
      const id = this.getBlock(nx, ny, nz);
      if (id === AIR) continue;
      const def = Blocks.byId[id];
      if (def.onNeighborChange) def.onNeighborChange(nx, ny, nz, x, y, z);
      else if (def.needsSupport && typeof Interaction !== 'undefined') Interaction.checkSupport(nx, ny, nz);
    }
  }


  getTile(x, y, z) { const c = this.chunkAt(x, z); return c ? (c.tiles.get(bidx(x & 15, y, z & 15)) || null) : null; }
  setTile(x, y, z, tile) { const c = this.chunkAt(x, z); if (!c) return; c.tiles.set(bidx(x & 15, y, z & 15), tile); c.modified = true; }
  setTileGen(x, y, z, tile) { const c = this.chunkAt(x, z); if (c) c.tiles.set(bidx(x & 15, y, z & 15), tile); }
  removeTile(x, y, z) { const c = this.chunkAt(x, z); if (c) c.tiles.delete(bidx(x & 15, y, z & 15)); }


  // Features (trees, structures) may spill into chunks that do not exist yet;
  // those blocks are queued and applied when that chunk generates.
  setBlockGen(x, y, z, id, meta = 0, replaceOnly = null) {
    if (y < 0 || y >= CHUNK_H) return;
    const c = this.chunkAt(x, z);
    if (c && c.state >= CH_GENERATED) {
      const i = bidx(x & 15, y, z & 15);
      const old = c.blocks[i];
      if (replaceOnly && !replaceOnly(old)) return;
      if (old === id && c.meta[i] === meta) return;
      c.blocks[i] = id; c.meta[i] = meta;
      const hi = (x & 15) * CHUNK_W + (z & 15);
      if (id !== AIR && y >= c.height[hi]) c.height[hi] = y + 1;
      else if (id === AIR && y === c.height[hi] - 1) c.updateHeight(x & 15, z & 15);
      // Neighbour decoration landing in an already-lit chunk: relight incrementally + remesh
      if (c.state >= CH_LIT) { if (old !== id) Lighting.onBlockChanged(x, y, z, old, id); ChunkManager.markDirty(x, y, z); }
    } else {
      const k = chunkKey(x >> 4, z >> 4);
      let list = this.pendingFeatures.get(k);
      if (!list) { list = []; this.pendingFeatures.set(k, list); }
      list.push([x & 15, y, z & 15, id, meta, replaceOnly ? 1 : 0]);
    }
  }
  applyPending(chunk) {
    const list = this.pendingFeatures.get(chunk.key);
    if (!list) return;
    this.pendingFeatures.delete(chunk.key);
    for (const [lx, y, lz, id, meta, soft] of list) {
      const i = bidx(lx, y, lz);
      if (soft && chunk.blocks[i] !== AIR && !isLeaves(chunk.blocks[i])) continue; // don't let leaves overwrite trunks/terrain
      chunk.blocks[i] = id; chunk.meta[i] = meta;
    }
    chunk.recomputeHeights();
  }


  static rle(arr) { const out = []; let cur = arr[0], run = 0; for (let i = 0; i < arr.length; i++) { if (arr[i] === cur && run < 65535) run++; else { out.push(cur, run); cur = arr[i]; run = 1; } } out.push(cur, run); return out; }
  static unrle(list, arr) { let p = 0; for (let i = 0; i < list.length; i += 2) { const v = list[i], n = list[i + 1]; arr.fill(v, p, p + n); p += n; } }
  serializeChunk(c) {
    const tiles = [];
    for (const [i, t] of c.tiles) tiles.push([i, t]);
    if (c.legacy) return { cx: c.cx, cz: c.cz, b: World.rle(c.blocks), m: World.rle(c.meta), t: tiles, bio: Array.from(c.biomes) };
    const e = [];
    let prev = 0;
    for (const i of Array.from(c.edits).sort((p, q) => p - q)) { e.push(i - prev, c.blocks[i], c.meta[i]); prev = i; }
    return { cx: c.cx, cz: c.cz, e, t: tiles };
  }
  deserializeChunk(d) {
    const c = new Chunk(d.cx, d.cz);
    World.unrle(d.b, c.blocks); World.unrle(d.m, c.meta);
    if (d.bio) c.biomes.set(d.bio);
    for (const [i, t] of d.t || []) c.tiles.set(i, t);
    c.recomputeHeights();
    c.state = CH_DECORATED; c.modified = true; c.legacy = true;
    return c;
  }
  // Old saves carry whole chunks (b/m/bio); current saves carry only the edited blocks (e).
  loadSavedChunk(d) {
    if (d.b) { const c = this.deserializeChunk(d); this.stored.set(c.key, c); return; }
    this.savedEdits.set(chunkKey(d.cx, d.cz), d);
  }
  // Called right after a chunk has been regenerated from the seed.
  applyEdits(c) {
    const d = c.pendingEdits;
    if (!d) return;
    c.pendingEdits = null;
    const e = d.e || [];
    let i = 0;
    for (let k = 0; k + 2 < e.length; k += 3) {
      i += e[k];
      if (i < 0 || i >= CHUNK_VOL || !Blocks.byId[e[k + 1]]) continue;
      c.blocks[i] = e[k + 1]; c.meta[i] = e[k + 2]; c.edits.add(i);
    }
    for (const [ti, t] of d.t || []) c.tiles.set(ti, t);
    c.recomputeHeights();
    c.modified = true;
  }
}
export const world = new World();
