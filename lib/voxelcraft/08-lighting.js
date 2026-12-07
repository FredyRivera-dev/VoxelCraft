import { CHUNK_H, DIRS, FACE_NY, bidx } from './01-utilities.js';
import { Blocks } from './02-registry.js';
import { CH_GENERATED, CH_LIT, world } from './06-world.js';
import { ChunkManager } from './10-chunk-manager.js';

// LIGHTING ENGINE — sky light + block light, BFS propagation
// Two 4-bit channels per block. Sky light: 15 straight down from the sky, then
// spreads sideways losing 1 per block (more through water/leaves). Block light:
// emitted by torches, lava, glowstone... Removal uses the classic "un-light
// then re-propagate from the frontier" algorithm so updates are incremental.
export const Lighting = {
  QCAP: 1 << 18,
  qx: new Int32Array(1 << 18), qy: new Int32Array(1 << 18), qz: new Int32Array(1 << 18), ql: new Int32Array(1 << 18),
  qh: 0, qt: 0,   // ring buffer head/tail (propagate queue)
  rx: new Int32Array(1 << 16), ry: new Int32Array(1 << 16), rz: new Int32Array(1 << 16), rl: new Int32Array(1 << 16),
  rh: 0, rt: 0,   // removal queue

  push(x, y, z) { const i = this.qt; this.qx[i] = x; this.qy[i] = y; this.qz[i] = z; this.qt = (i + 1) & (this.QCAP - 1); if (this.qt === this.qh) console.warn('light queue overflow'); },
  pushR(x, y, z, l) { const i = this.rt; this.rx[i] = x; this.ry[i] = y; this.rz[i] = z; this.rl[i] = l; this.rt = (i + 1) & 0xffff; },

  get(c, i, sky) { return sky ? c.sky[i] : c.blk[i]; },
  set(c, i, sky, v, x, y, z) {
    if (sky) c.sky[i] = v; else c.blk[i] = v;
    c.dirty = true;
    // Border light changes affect the neighbour's smooth lighting
    const lx = x & 15, lz = z & 15;
    if (lx === 0 || lx === 15 || lz === 0 || lz === 15) ChunkManager.markDirty(x, y, z);
  },

  // Full initial lighting for a freshly generated chunk (neighbours may be unlit).
  initChunk(c) {
    const bl = c.blocks, sky = c.sky, blk = c.blk, ox = c.cx * 16, oz = c.cz * 16;
    sky.fill(0); blk.fill(0);
    // 1. Straight-down sky light per column
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const base = (x << 11) | (z << 7);
      let l = 15;
      for (let y = CHUNK_H - 1; y >= 0; y--) {
        const def = Blocks.byId[bl[base | y]];
        if (def.opaque) l = 0; else if (def.opacity && l > 0) l = Math.max(0, l - def.opacity);
        sky[base | y] = l;
        if (l === 0) { for (let yy = y - 1; yy >= 0; yy--) sky[base | yy] = 0; break; }
      }
    }
    // 2. Seed sky BFS from lit blocks that border a darker non-opaque block (inside chunk) + all border columns
    this.qh = this.qt = 0;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const base = (x << 11) | (z << 7), border = x === 0 || x === 15 || z === 0 || z === 15;
      for (let y = 0; y < CHUNK_H; y++) {
        const l = sky[base | y];
        if (l === 0) continue;
        if (border) { this.push(ox + x, y, oz + z); continue; }
        if ((x > 0 && sky[base - 2048 + y] < l - 1) || (x < 15 && sky[base + 2048 + y] < l - 1) || (z > 0 && sky[base - 128 + y] < l - 1) || (z < 15 && sky[base + 128 + y] < l - 1)) this.push(ox + x, y, oz + z);
      }
    }
    this.seedFromNeighbors(c, true);
    this.propagate(true);
    // 3. Block light from emitters
    this.qh = this.qt = 0;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const base = (x << 11) | (z << 7);
      for (let y = 0; y < CHUNK_H; y++) { const e = Blocks.byId[bl[base | y]].light; if (e) { blk[base | y] = e; this.push(ox + x, y, oz + z); } }
    }
    this.seedFromNeighbors(c, false);
    this.propagate(false);
    c.state = CH_LIT;
    c.dirty = true;
  },
  // Enqueue lit blocks of neighbouring chunks that touch this chunk's border.
  seedFromNeighbors(c, sky) {
    const ox = c.cx * 16, oz = c.cz * 16;
    const sides = [[c.cx - 1, c.cz, 15, -1], [c.cx + 1, c.cz, 0, -1], [c.cx, c.cz - 1, -1, 15], [c.cx, c.cz + 1, -1, 0]];
    for (const [ncx, ncz, fx, fz] of sides) {
      const n = world.getChunk(ncx, ncz);
      if (!n || n.state < CH_LIT) continue;
      const arr = sky ? n.sky : n.blk;
      for (let t = 0; t < 16; t++) {
        const lx = fx >= 0 ? fx : t, lz = fz >= 0 ? fz : t, base = (lx << 11) | (lz << 7);
        for (let y = 0; y < CHUNK_H; y++) if (arr[base | y] > 1) this.push(ncx * 16 + lx, y, ncz * 16 + lz);
      }
    }
  },

  // BFS flood: spread light from every queued block to its neighbours.
  propagate(sky) {
    while (this.qh !== this.qt) {
      const i = this.qh; this.qh = (i + 1) & (this.QCAP - 1);
      const x = this.qx[i], y = this.qy[i], z = this.qz[i];
      const c = world.chunkAt(x, z); if (!c || c.state < CH_GENERATED) continue;
      const l = this.get(c, bidx(x & 15, y, z & 15), sky);
      if (l <= 1) continue;
      for (let d = 0; d < 6; d++) {
        const nx = x + DIRS[d][0], ny = y + DIRS[d][1], nz = z + DIRS[d][2];
        if (ny < 0 || ny >= CHUNK_H) continue;
        const nc = (nx >> 4) === c.cx && (nz >> 4) === c.cz ? c : world.chunkAt(nx, nz);
        if (!nc || nc.state < CH_GENERATED) continue;
        const ni = bidx(nx & 15, ny, nz & 15);
        const def = Blocks.byId[nc.blocks[ni]];
        if (def.opaque) continue;
        const nl = (sky && d === FACE_NY && l === 15) ? 15 - def.opacity : l - Math.max(1, def.opacity);
        if (nl <= 0) continue;
        if (this.get(nc, ni, sky) >= nl) continue;
        this.set(nc, ni, sky, nl, nx, ny, nz);
        this.push(nx, ny, nz);
      }
    }
  },
  // Removal flood: clear light that depended on removed light, collecting re-propagation seeds.
  unpropagate(sky) {
    while (this.rh !== this.rt) {
      const i = this.rh; this.rh = (i + 1) & 0xffff;
      const x = this.rx[i], y = this.ry[i], z = this.rz[i], ol = this.rl[i];
      for (let d = 0; d < 6; d++) {
        const nx = x + DIRS[d][0], ny = y + DIRS[d][1], nz = z + DIRS[d][2];
        if (ny < 0 || ny >= CHUNK_H) continue;
        const nc = world.chunkAt(nx, nz);
        if (!nc || nc.state < CH_GENERATED) continue;
        const ni = bidx(nx & 15, ny, nz & 15);
        const nl = this.get(nc, ni, sky);
        if (nl === 0) continue;
        if (nl < ol || (sky && d === FACE_NY && ol === 15 && nl === 15)) { this.set(nc, ni, sky, 0, nx, ny, nz); this.pushR(nx, ny, nz, nl); }
        else this.push(nx, ny, nz);
      }
    }
  },

  // Incremental update after a single block changes at (x,y,z).
  onBlockChanged(x, y, z, oldId, newId) {
    const c = world.chunkAt(x, z); if (!c || c.state < CH_LIT) return;
    const i = bidx(x & 15, y, z & 15);
    const newDef = Blocks.byId[newId];
    for (const sky of [true, false]) {
      this.qh = this.qt = 0; this.rh = this.rt = 0;
      const old = this.get(c, i, sky);
      if (old > 0) { this.set(c, i, sky, 0, x, y, z); this.pushR(x, y, z, old); this.unpropagate(sky); }
      if (!sky && newDef.light > 0) { this.set(c, i, false, newDef.light, x, y, z); this.push(x, y, z); }
      if (!newDef.opaque) for (let d = 0; d < 6; d++) this.push(x + DIRS[d][0], y + DIRS[d][1], z + DIRS[d][2]);
      this.propagate(sky);
    }
  }
};
