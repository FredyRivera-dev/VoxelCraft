import { CHUNK_H, DIRS, Events, HDIRS, Scheduler, bidx, posKey, rng } from './01-utilities.js';
import { AIR, B, Blocks, blockDrops, isLiquidId, isLog } from './02-registry.js';
import { CH_LIT, SET_NO_NOTIFY, world } from './06-world.js';
import { BIO_BIRCH, BIO_FOREST, BIO_TAIGA, Terrain } from './07-terrain.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Interaction } from './12-interaction.js';
import { Entities, Particles, TICK_FALL, TICK_FIRE, TICK_FLUID, TICK_REDSTONE } from './14-entities.js';
import { Sky, Weather } from './17-sky.js';

// SIMULATION — fluids, gravity blocks, fire, random ticks (farming, grass,
// saplings, leaves), redstone
// Fluids: cellular spread from sources
// meta 0 = source, 1..7 = flowing (7 = thinnest), 8 = falling column.
// Strength = 8 for source/falling, 8-meta for flowing. Water loses 1 per
// block, lava 2. Water + lava -> obsidian (source) / cobblestone (flowing).
export const Fluids = {
  schedule(x, y, z, delay) { Scheduler.add(x, y, z, delay, TICK_FLUID); },
  strength(id, meta) { return meta === 0 || meta >= 8 ? 8 : 8 - meta; },
  delay(id) { return id === B.water ? 5 : 25; },
  tick(x, y, z) {
    const id = world.getBlock(x, y, z);
    if (!isLiquidId(id)) return;
    const meta = world.getMeta(x, y, z), drop = id === B.water ? 1 : 2, delay = this.delay(id);
    let str = this.strength(id, meta);
    // 1. Re-evaluate supply for non-source blocks
    if (meta !== 0) {
      let best = 0; const aboveSame = world.getBlock(x, y + 1, z) === id;
      if (aboveSame) best = 8;
      for (const d of HDIRS) { const nx = x + d[0], nz = z + d[2]; if (world.getBlock(nx, y, nz) === id) best = Math.max(best, this.strength(id, world.getMeta(nx, y, nz)) - drop); }
      if (best <= 0) { world.setBlock(x, y, z, AIR, 0); return; }
      const newMeta = aboveSame ? 8 : 8 - best;
      // Infinite water: two adjacent sources on solid ground make a new source
      if (id === B.water) { let src = 0; for (const d of HDIRS) if (world.getBlock(x + d[0], y, z + d[2]) === id && world.getMeta(x + d[0], y, z + d[2]) === 0) src++; const below = world.getDef(x, y - 1, z); if (src >= 2 && (below.solid || (below.id === id && world.getMeta(x, y - 1, z) === 0))) { world.setMeta(x, y, z, 0); str = 8; } }
      if (newMeta !== world.getMeta(x, y, z) && world.getMeta(x, y, z) !== 0) { world.setMeta(x, y, z, newMeta); str = best; for (const d of HDIRS) if (world.getBlock(x + d[0], y, z + d[2]) === id) this.schedule(x + d[0], y, z + d[2], delay); if (world.getBlock(x, y - 1, z) === id) this.schedule(x, y - 1, z, delay); }
    }
    // 2. Flow down
    const below = world.getBlock(x, y - 1, z), bdef = Blocks.byId[below];
    if (y > 0 && this.canFlowInto(id, below, x, y - 1, z)) {
      if (this.interact(id, x, y - 1, z)) return;
      if (!(below === id && world.getMeta(x, y - 1, z) === 0)) { world.setBlock(x, y - 1, z, id, 8); this.schedule(x, y - 1, z, delay); }
      if (meta >= 8) return; // falling columns only spread once they land
    }
    // 3. Spread sideways
    const next = str - drop;
    if (next < 1) return;
    if (y > 0 && !bdef.solid && !(below === id) && bdef.replaceable) return; // still falling
    for (const d of HDIRS) {
      const nx = x + d[0], nz = z + d[2], nid = world.getBlock(nx, y, nz);
      if (!this.canFlowInto(id, nid, nx, y, nz)) continue;
      if (this.interact(id, nx, y, nz)) continue;
      if (nid === id) { if (this.strength(id, world.getMeta(nx, y, nz)) >= next) continue; }
      else if (nid !== AIR) { const nd = Blocks.byId[nid]; for (const dr of blockDrops(nd, world.getMeta(nx, y, nz), null)) Entities.spawnItem(nx + 0.5, y + 0.5, nz + 0.5, { name: dr.item, count: dr.count }); }
      world.setBlock(nx, y, nz, id, 8 - next);
      this.schedule(nx, y, nz, delay);
    }
  },
  canFlowInto(id, nid, x, y, z) {
    if (nid === AIR) return true;
    const nd = Blocks.byId[nid];
    if (nd.liquid) { if (nid === id) return world.getMeta(x, y, z) !== 0; return true; }
    return nd.replaceable && !nd.liquid;
  },
  // Water/lava interaction at the destination block. Returns true if handled.
  interact(id, x, y, z) {
    const nid = world.getBlock(x, y, z);
    if (nid === B.lava && id === B.water) { world.setBlock(x, y, z, world.getMeta(x, y, z) === 0 ? B.obsidian : B.cobblestone); Particles.burst(x + 0.5, y + 1, z + 0.5, 10, [0.4, 0.4, 0.4]); return true; }
    if (nid === B.water && id === B.lava) { world.setBlock(x, y, z, B.cobblestone); Particles.burst(x + 0.5, y + 1, z + 0.5, 10, [0.4, 0.4, 0.4]); return true; }
    return false;
  }
};


const Fire = {
  flammableNeighbor(x, y, z) { for (const d of DIRS) if (Blocks.byId[world.getBlock(x + d[0], y + d[1], z + d[2])].flammable) return true; return false; },
  tick(x, y, z) {
    if (world.getBlock(x, y, z) !== B.fire) return;
    if (Weather.raining && world.getSky(x, y, z) === 15) { world.setBlock(x, y, z, AIR); return; }
    const age = world.getMeta(x, y, z);
    const flam = this.flammableNeighbor(x, y, z);
    if (!flam && (!world.isSolid(x, y - 1, z) || age > 3)) { world.setBlock(x, y, z, AIR); return; }
    if (age > 15 + rng.int(10)) { world.setBlock(x, y, z, AIR); return; }
    world.setMeta(x, y, z, Math.min(15, age + 1));
    // Burn / spread
    for (const d of DIRS) {
      const nx = x + d[0], ny = y + d[1], nz = z + d[2], nd = world.getDef(nx, ny, nz);
      if (nd.flammable && rng.chance(nd.flammable / 300)) world.setBlock(nx, ny, nz, rng.chance(0.5) ? B.fire : AIR, 0);
    }
    if (rng.chance(0.25)) {
      const nx = x + rng.irange(-1, 1), ny = y + rng.irange(-1, 2), nz = z + rng.irange(-1, 1);
      if (world.getBlock(nx, ny, nz) === AIR && this.flammableNeighbor(nx, ny, nz)) world.setBlock(nx, ny, nz, B.fire, 0);
    }
    Scheduler.add(x, y, z, 10 + rng.int(20), TICK_FIRE);
  }
};


export function runScheduledTick(x, y, z, type) {
  if (type === TICK_FLUID) Fluids.tick(x, y, z);
  else if (type === TICK_FALL) {
    const id = world.getBlock(x, y, z); const def = Blocks.byId[id];
    if (!def.gravity) return;
    const bdef = world.getDef(x, y - 1, z);
    if (y > 0 && !bdef.solid) {
      if (bdef.id !== AIR && !bdef.liquid) Interaction.breakBlock(x, y - 1, z, true, null);
      world.setBlock(x, y, z, AIR, 0);
      world.setBlock(x, y - 1, z, id, 0);
      Scheduler.add(x, y - 1, z, 2, TICK_FALL);
    }
  }
  else if (type === TICK_FIRE) Fire.tick(x, y, z);
  else if (type === TICK_REDSTONE) Redstone.torchTick(x, y, z);
}

// React to block changes: fluids flow, gravity blocks fall, fire starts, redstone updates
Events.on('blockChanged', (x, y, z, oldId, newId) => {
  const nd = Blocks.byId[newId];
  if (nd.liquid) Fluids.schedule(x, y, z, Fluids.delay(newId));
  if (nd.gravity) Scheduler.add(x, y, z, 2, TICK_FALL);
  if (newId === B.fire) Scheduler.add(x, y, z, 10, TICK_FIRE);
  for (const d of DIRS) {
    const nx = x + d[0], ny = y + d[1], nz = z + d[2], nid = world.getBlock(nx, ny, nz);
    if (nid === AIR) continue;
    const ndef = Blocks.byId[nid];
    if (ndef.liquid) Fluids.schedule(nx, ny, nz, Fluids.delay(nid));
    if (ndef.gravity && d[1] === 1) Scheduler.add(nx, ny, nz, 2, TICK_FALL);
  }
  if (newId === B.wheat || oldId === B.wheat) { /* crops handled by random ticks */ }
  Redstone.onChange(x, y, z);
});


export const RandomTicks = {
  lightAbove(x, y, z) { return world.getLightLevel(x, y + 1, z, Sky.dayFactor); },
  tick() {
    const pcx = ChunkManager.pcx, pcz = ChunkManager.pcz;
    for (let cx = pcx - 4; cx <= pcx + 4; cx++) for (let cz = pcz - 4; cz <= pcz + 4; cz++) {
      const c = world.getChunk(cx, cz); if (!c || c.state < CH_LIT) continue;
      for (let n = 0; n < 24; n++) {
        const lx = rng.int(16), lz = rng.int(16), y = rng.int(CHUNK_H);
        const id = c.blocks[bidx(lx, y, lz)]; if (id === AIR) continue;
        const def = Blocks.byId[id]; if (!def.onRandomTick) continue;
        def.onRandomTick(cx * 16 + lx, y, cz * 16 + lz, c.meta[bidx(lx, y, lz)]);
      }
    }
  }
};
(function defineRandomTickBehaviour() {
  const bn = Blocks.byName;
  bn.grass_block.onRandomTick = (x, y, z, meta) => {
    const above = world.getDef(x, y + 1, z);
    if (above.opaque || above.liquid) { world.setBlock(x, y, z, B.dirt, 0); return; }
    if (RandomTicks.lightAbove(x, y, z) < 9) return;
    for (let i = 0; i < 4; i++) {
      const nx = x + rng.irange(-1, 1), ny = y + rng.irange(-3, 1), nz = z + rng.irange(-1, 1);
      if (world.getBlock(nx, ny, nz) === B.dirt && !world.getDef(nx, ny + 1, nz).opaque && RandomTicks.lightAbove(nx, ny, nz) >= 4) world.setBlock(nx, ny, nz, B.grass_block, meta);
    }
  };
  bn.farmland.onRandomTick = (x, y, z, meta) => {
    let wet = false;
    for (let dx = -4; dx <= 4 && !wet; dx++) for (let dz = -4; dz <= 4 && !wet; dz++) for (let dy = 0; dy <= 1; dy++) if (world.getBlock(x + dx, y + dy, z + dz) === B.water) { wet = true; break; }
    if (wet) { if (meta !== 7) world.setMeta(x, y, z, 7); }
    else if (meta > 0) world.setMeta(x, y, z, meta - 1);
    else if (world.getBlock(x, y + 1, z) !== B.wheat) world.setBlock(x, y, z, B.dirt, 0);
  };
  bn.wheat.onRandomTick = (x, y, z, meta) => {
    if (meta >= 7 || RandomTicks.lightAbove(x, y - 1, z) < 9) return;
    const moist = world.getMeta(x, y - 1, z) > 0;
    if (rng.chance(moist ? 0.3 : 0.12)) world.setMeta(x, y, z, meta + 1);
  };
  for (const w of ['oak', 'birch', 'spruce']) bn[w + '_sapling'].onRandomTick = (x, y, z) => {
    if (RandomTicks.lightAbove(x, y - 1, z) < 9 || !rng.chance(0.15)) return;
    world.setBlock(x, y, z, AIR, 0);
    Terrain.placeTree(x, y, z, w === 'spruce' ? BIO_TAIGA : w === 'birch' ? BIO_BIRCH : BIO_FOREST, rng);
  };
  for (const w of ['oak', 'birch', 'spruce']) bn[w + '_leaves'].onRandomTick = (x, y, z) => {
    if (!rng.chance(0.3)) return;
    for (let dx = -4; dx <= 4; dx++) for (let dy = -4; dy <= 4; dy++) for (let dz = -4; dz <= 4; dz++) if (isLog(world.getBlock(x + dx, y + dy, z + dz))) return;
    Interaction.breakBlock(x, y, z, true, null);
  };
  bn.lava.onRandomTick = (x, y, z) => {
    if (!rng.chance(0.1)) return;
    const nx = x + rng.irange(-1, 1), ny = y + rng.irange(0, 1), nz = z + rng.irange(-1, 1);
    if (world.getBlock(nx, ny, nz) === AIR && Fire.flammableNeighbor(nx, ny, nz)) world.setBlock(nx, ny, nz, B.fire, 0);
  };
  bn.cactus.onRandomTick = (x, y, z) => {
    if (world.getBlock(x, y + 1, z) !== AIR || !rng.chance(0.05)) return;
    let h = 1; while (world.getBlock(x, y - h, z) === B.cactus) h++;
    if (h < 3) world.setBlock(x, y + 1, z, B.cactus, 0);
  };
  bn.snow.onRandomTick = (x, y, z) => { if (world.getBlockLight(x, y, z) >= 12) world.setBlock(x, y, z, AIR, 0); };
  bn.ice.onRandomTick = (x, y, z) => { if (world.getBlockLight(x, y, z) >= 11) world.setBlock(x, y, z, B.water, 0); };
  bn.fire.onRandomTick = (x, y, z) => Scheduler.add(x, y, z, 1, TICK_FIRE);
  // Crops are washed away by flowing water: handled because wheat is replaceable? No — keep crops solid to fluids:
  bn.water.onRandomTick = null;
})();

// Redstone (stretch)
// Implemented: wire with 15-level falloff, redstone torches (inverting),
// levers, redstone blocks, redstone lamps, doors, TNT ignition.
// STUB: repeaters, pistons, buttons, pressure plates, comparators.
export const Redstone = {
  RS_IDS: null,
  isComponent(id) { return id === B.redstone_wire || id === B.redstone_torch || id === B.redstone_torch_off || id === B.lever || id === B.redstone_block || id === B.redstone_lamp || id === B.redstone_lamp_on || id === B.oak_door || id === B.tnt; },
  torchAttached(x, y, z, meta) { if (meta >= 1 && meta <= 4) { const d = HDIRS[meta - 1]; return [x + d[0], y, z + d[2]]; } return [x, y - 1, z]; },
  // Is the block at (x,y,z) receiving power?
  isPowered(x, y, z) {
    for (const d of DIRS) {
      const nx = x + d[0], ny = y + d[1], nz = z + d[2], id = world.getBlock(nx, ny, nz), meta = world.getMeta(nx, ny, nz);
      if (id === B.redstone_block) return true;
      if (id === B.lever && (meta & 1)) return true;
      if (id === B.redstone_wire && (meta & 15) > 0 && d[1] <= 0) return true;
      if (id === B.redstone_torch) { const a = this.torchAttached(nx, ny, nz, meta); if (!(a[0] === x && a[1] === y && a[2] === z)) return true; }
    }
    return false;
  },
  sourceLevel(x, y, z) { // strongest source adjacent to a wire node
    let best = 0;
    for (const d of DIRS) {
      const nx = x + d[0], ny = y + d[1], nz = z + d[2], id = world.getBlock(nx, ny, nz), meta = world.getMeta(nx, ny, nz);
      if (id === B.redstone_block || (id === B.lever && (meta & 1)) || id === B.redstone_torch) best = 15;
    }
    return best;
  },
  onChange(x, y, z) {
    // Gather nearby wire network(s)
    const seeds = [];
    const consider = (px, py, pz) => { const id = world.getBlock(px, py, pz); if (id === B.redstone_wire) seeds.push([px, py, pz]); };
    consider(x, y, z);
    for (const d of DIRS) consider(x + d[0], y + d[1], z + d[2]);
    for (const d of HDIRS) { consider(x + d[0], y + 1, z + d[2]); consider(x + d[0], y - 1, z + d[2]); }
    const visited = new Set(), nodes = [];
    const queue = seeds.slice();
    while (queue.length && nodes.length < 600) {
      const [px, py, pz] = queue.pop(); const k = posKey(px, py, pz);
      if (visited.has(k)) continue; visited.add(k);
      if (world.getBlock(px, py, pz) !== B.redstone_wire) continue;
      nodes.push([px, py, pz]);
      for (const d of HDIRS) for (const dy of [0, 1, -1]) queue.push([px + d[0], py + dy, pz + d[2]]);
    }
    // Relax power levels
    const power = new Map();
    for (const n of nodes) power.set(posKey(n[0], n[1], n[2]), this.sourceLevel(n[0], n[1], n[2]));
    let changed = true, iter = 0;
    while (changed && iter++ < 20) {
      changed = false;
      for (const n of nodes) {
        const k = posKey(n[0], n[1], n[2]); let p = power.get(k);
        for (const d of HDIRS) for (const dy of [0, 1, -1]) { const nk = posKey(n[0] + d[0], n[1] + dy, n[2] + d[2]); if (power.has(nk)) p = Math.max(p, power.get(nk) - 1); }
        if (p !== power.get(k)) { power.set(k, p); changed = true; }
      }
    }
    const touched = [];
    for (const n of nodes) {
      const p = power.get(posKey(n[0], n[1], n[2]));
      if (world.getMeta(n[0], n[1], n[2]) !== p) world.setMeta(n[0], n[1], n[2], p);
      touched.push(n);
    }
    // Update consumers around the network and the changed block
    const seen = new Set();
    const consumers = [[x, y, z]];
    for (const d of DIRS) consumers.push([x + d[0], y + d[1], z + d[2]]);
    for (const n of touched) for (const d of DIRS) consumers.push([n[0] + d[0], n[1] + d[1], n[2] + d[2]]);
    for (const [cx, cy, cz] of consumers) { const k = posKey(cx, cy, cz); if (seen.has(k)) continue; seen.add(k); this.updateConsumer(cx, cy, cz); }
  },
  updateConsumer(x, y, z) {
    const id = world.getBlock(x, y, z); if (id === AIR) return;
    if (id === B.redstone_lamp || id === B.redstone_lamp_on) { const p = this.isPowered(x, y, z); if (p !== (id === B.redstone_lamp_on)) world.setBlock(x, y, z, p ? B.redstone_lamp_on : B.redstone_lamp, 0, SET_NO_NOTIFY); }
    else if (id === B.oak_door) { const meta = world.getMeta(x, y, z), lower = (meta & 1) ? y - 1 : y; const p = this.isPowered(x, lower, z) || this.isPowered(x, lower + 1, z); const m = world.getMeta(x, lower, z); if (p && !(m & 2)) { world.setMeta(x, lower, z, m | 2); world.setMeta(x, lower + 1, z, m | 3); } else if (!p && (m & 2) && this.recentlyPowered(x, lower, z)) { world.setMeta(x, lower, z, m & ~2); world.setMeta(x, lower + 1, z, (m & ~2) | 1); } }
    else if (id === B.tnt) { if (this.isPowered(x, y, z)) { world.setBlock(x, y, z, AIR); Entities.spawnTNT(x + 0.5, y, z + 0.5); } }
    else if (id === B.redstone_torch || id === B.redstone_torch_off) Scheduler.add(x, y, z, 2, TICK_REDSTONE);
  },
  recentlyPowered() { return true; },
  torchTick(x, y, z) {
    const id = world.getBlock(x, y, z); if (id !== B.redstone_torch && id !== B.redstone_torch_off) return;
    const meta = world.getMeta(x, y, z), a = this.torchAttached(x, y, z, meta);
    const shouldBeLit = !this.isPowered(a[0], a[1], a[2]);
    if (shouldBeLit !== (id === B.redstone_torch)) { world.setBlock(x, y, z, shouldBeLit ? B.redstone_torch : B.redstone_torch_off, meta, SET_NO_NOTIFY); this.onChange(x, y, z); }
  }
};
Blocks.byName.redstone_wire.onNeighborChange = (x, y, z) => { if (!world.isSolid(x, y - 1, z)) Interaction.breakBlock(x, y, z, true, null); };
Blocks.byName.lever.onNeighborChange = (x, y, z) => { if (!world.isSolid(x, y - 1, z)) Interaction.breakBlock(x, y, z, true, null); };
