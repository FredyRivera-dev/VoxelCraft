import { chunkKey, clamp, dist2, floor } from './01-utilities.js';
import { CH_EMPTY, CH_GENERATED, CH_LIT, Chunk, world } from './06-world.js';
import { Terrain } from './07-terrain.js';
import { Lighting } from './08-lighting.js';
import { Mesher } from './09-meshing.js';

// CHUNK MANAGER — streaming, generation / lighting / meshing budgets
// Rings around the player: generate within RD+2, light within RD+1 (needs
// 8 generated neighbours), mesh within RD (needs 8 lit neighbours so smooth
// lighting across borders is correct). Work is time-sliced per frame.
export const ChunkManager = {
  renderDistance: 6, scene: null, pcx: 1e9, pcz: 1e9, needsScan: true,
  genQueue: [], stats: { generated: 0, meshed: 0, loaded: 0 }, firstLoad: true,
  init(scene) { this.scene = scene; },
  setRenderDistance(n) { this.renderDistance = clamp(n | 0, 2, 16); this.needsScan = true; },
  disposeMesh(c) {
    if (c.mesh) { this.scene.remove(c.mesh); c.mesh.geometry.dispose(); c.mesh = null; }
    if (c.waterMesh) { this.scene.remove(c.waterMesh); c.waterMesh.geometry.dispose(); c.waterMesh = null; }
    c.meshed = false;
  },
  // Flag the chunk containing (x,y,z) — and neighbours if on a border — for remeshing.
  markDirty(x, y, z) {
    const cx = x >> 4, cz = z >> 4, lx = x & 15, lz = z & 15;
    const c = world.getChunk(cx, cz); if (c) c.dirty = true;
    const dxs = lx === 0 ? -1 : lx === 15 ? 1 : 0, dzs = lz === 0 ? -1 : lz === 15 ? 1 : 0;
    if (dxs) { const n = world.getChunk(cx + dxs, cz); if (n) n.dirty = true; }
    if (dzs) { const n = world.getChunk(cx, cz + dzs); if (n) n.dirty = true; }
    if (dxs && dzs) { const n = world.getChunk(cx + dxs, cz + dzs); if (n) n.dirty = true; }
  },
  neighborsAtLeast(c, state) {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
      if (!dx && !dz) continue;
      const n = world.getChunk(c.cx + dx, c.cz + dz);
      if (!n || n.state < state) return false;
    }
    return true;
  },
  // Create/unload chunk records for the current player position
  scan() {
    const rd = this.renderDistance, pcx = this.pcx, pcz = this.pcz;
    const keep = rd + 3;
    for (const c of Array.from(world.chunks.values())) {
      if (Math.abs(c.cx - pcx) > keep || Math.abs(c.cz - pcz) > keep) {
        this.disposeMesh(c);
        world.chunks.delete(c.key);
        if (world.lastChunk === c) world.lastChunk = null;
        if (c.modified || c.pendingEdits) world.stored.set(c.key, c);
      }
    }
    this.genQueue.length = 0;
    const R = rd + 2;
    for (let dx = -R; dx <= R; dx++) for (let dz = -R; dz <= R; dz++) {
      const cx = pcx + dx, cz = pcz + dz, k = chunkKey(cx, cz);
      let c = world.chunks.get(k);
      if (!c) {
        c = world.stored.get(k);
        if (c) { world.stored.delete(k); c.meshed = false; c.dirty = true; if (c.state > CH_GENERATED) c.state = CH_GENERATED; world.chunks.set(k, c); if (c.state !== CH_EMPTY) world.applyPending(c); }
        else {
          c = new Chunk(cx, cz);
          const rec = world.savedEdits.get(k);
          if (rec) { c.pendingEdits = rec; c.modified = true; world.savedEdits.delete(k); }
        }
        world.chunks.set(k, c);
      }
      if (c.state === CH_EMPTY) this.genQueue.push(c);
    }
    this.genQueue.sort((a, b) => (dist2(a.cx, 0, a.cz, pcx, 0, pcz) - dist2(b.cx, 0, b.cz, pcx, 0, pcz)));
    this.needsScan = false;
  },
  update(px, pz, budgetMs) {
    const pcx = floor(px) >> 4, pcz = floor(pz) >> 4;
    if (pcx !== this.pcx || pcz !== this.pcz || this.needsScan) { this.pcx = pcx; this.pcz = pcz; this.scan(); }
    const t0 = performance.now();
    const rd = this.renderDistance;
    // 1. generation (nearest first)
    while (this.genQueue.length && performance.now() - t0 < budgetMs) {
      const c = this.genQueue.shift();
      if (c.state !== CH_EMPTY || !world.chunks.has(c.key)) continue;
      Terrain.generateChunk(c);
      this.stats.generated++;
    }
    // 2. lighting + 3. meshing: collect candidates sorted by distance
    if (performance.now() - t0 < budgetMs) {
      const light = [], mesh = [];
      for (const c of world.chunks.values()) {
        const d = Math.max(Math.abs(c.cx - pcx), Math.abs(c.cz - pcz));
        if (c.state >= CH_GENERATED && c.state < CH_LIT && d <= rd + 1) light.push(c);
        else if (c.state === CH_LIT && d <= rd && (c.dirty || !c.meshed)) mesh.push(c);
      }
      const byDist = (a, b) => dist2(a.cx, 0, a.cz, pcx, 0, pcz) - dist2(b.cx, 0, b.cz, pcx, 0, pcz);
      light.sort(byDist); mesh.sort(byDist);
      for (const c of light) {
        if (performance.now() - t0 >= budgetMs) break;
        if (!this.neighborsAtLeast(c, CH_GENERATED)) continue;
        if (c.pendingEdits) world.applyEdits(c);
        Lighting.initChunk(c);
      }
      for (const c of mesh) {
        if (performance.now() - t0 >= budgetMs) break;
        if (!this.neighborsAtLeast(c, CH_LIT)) continue;
        Mesher.buildChunk(c);
        this.stats.meshed++;
      }
    }
    this.stats.loaded = world.chunks.size;
  },
  // Player chunk and its 8 neighbours meshed?
  isReady(px, pz) {
    const pcx = floor(px) >> 4, pcz = floor(pz) >> 4;
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) { const c = world.getChunk(pcx + dx, pcz + dz); if (!c || !c.meshed) return false; }
    return true;
  },
  // Progress fraction for the loading screen
  progress() {
    let total = 0, done = 0;
    const rd = this.renderDistance;
    for (const c of world.chunks.values()) { const d = Math.max(Math.abs(c.cx - this.pcx), Math.abs(c.cz - this.pcz)); if (d <= rd) { total++; if (c.meshed) done++; } }
    return total ? done / total : 0;
  }
};
