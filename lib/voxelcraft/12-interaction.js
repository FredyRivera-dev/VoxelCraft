import * as THREE from 'three';
import { $, CHUNK_H, DIRS, Events, FACE_NX, FACE_NY, FACE_NZ, FACE_PX, FACE_PY, FACE_PZ, HDIRS, floor } from './01-utilities.js';
import { AIR, B, Blocks, Items, TOOL_TIERS, blockDrops, breakTime } from './02-registry.js';
import { Atlas } from './05-atlas.js';
import { world } from './06-world.js';
import { blockBoxes } from './09-meshing.js';
import { Input, Physics, Player, player } from './11-player.js';
import { Furnace, Inventory, Screens } from './13-inventory.js';
import { Entities, Particles } from './14-entities.js';
import { Mobs } from './15-mobs.js';
import { Redstone } from './16-simulation.js';
import { HUD } from './18-hud-persistence.js';
import { Game } from './19-game.js';

// INTERACTION — raycasting, mining, placing, using blocks and items
export const Interaction = {
  target: null, targetMob: null, breaking: null, highlight: null, crack: null, crackTextures: [],
  useCooldown: 0, attackCooldown: 0, eatTimer: 0, tmpBox: { x: 0, y: 0, z: 0, w: 0.5, h: 1 },

  init(scene) {
    const geo = new THREE.EdgesGeometry(new THREE.BoxGeometry(1.002, 1.002, 1.002));
    this.highlight = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.55 }));
    this.highlight.visible = false; scene.add(this.highlight);
    this.crackMat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2, opacity: 0.9 });
    this.crack = new THREE.Mesh(new THREE.BoxGeometry(1.006, 1.006, 1.006), this.crackMat);
    this.crack.visible = false; scene.add(this.crack);
    this.buildCrackTextures();
    Events.on('atlasRebuilt', () => this.buildCrackTextures());
    Events.on('mousedown', (btn) => { if (btn === 2) this.useCooldown = 0; if (btn === 0) this.attackCooldown = Math.min(this.attackCooldown, 0); });
  },
  buildCrackTextures() {
    for (const t of this.crackTextures) t.dispose();
    this.crackTextures = [];
    for (let s = 0; s < 10; s++) {
      const cv = document.createElement('canvas'); cv.width = cv.height = Atlas.tileRes;
      Atlas.drawTile(cv.getContext('2d'), Atlas.index('destroy_stage_' + s), 0, 0, Atlas.tileRes, Atlas.tileRes, null);
      const tex = new THREE.CanvasTexture(cv); tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false;
      this.crackTextures.push(tex);
    }
  },
  reach() { return Player.isCreative() ? 6 : 4.5; },

  // Voxel DDA raycast. Returns {x,y,z,face,px,py,pz,dist} or null.
  raycast(ox, oy, oz, dx, dy, dz, maxDist, hitLiquid = false) {
    let x = floor(ox), y = floor(oy), z = floor(oz);
    const stepX = Math.sign(dx), stepY = Math.sign(dy), stepZ = Math.sign(dz);
    const tdx = Math.abs(1 / (dx || 1e-9)), tdy = Math.abs(1 / (dy || 1e-9)), tdz = Math.abs(1 / (dz || 1e-9));
    let tmx = (stepX > 0 ? (x + 1 - ox) : (ox - x)) * tdx, tmy = (stepY > 0 ? (y + 1 - oy) : (oy - y)) * tdy, tmz = (stepZ > 0 ? (z + 1 - oz) : (oz - z)) * tdz;
    let face = -1, dist = 0;
    for (let i = 0; i < 200; i++) {
      const id = world.getBlock(x, y, z);
      if (id !== AIR) {
        const def = Blocks.byId[id];
        if (def.liquid ? hitLiquid : true) {
          // Non-cube blocks: test against their boxes (or a thin slab for plants)
          let hit = true;
          const boxes = blockBoxes(def, world.getMeta(x, y, z));
          if (boxes && boxes.length) {
            hit = false;
            for (const b of boxes) { const r = rayBox(ox, oy, oz, dx, dy, dz, x + b[0], y + b[1], z + b[2], x + b[3], y + b[4], z + b[5]); if (r) { hit = true; dist = r[0]; face = r[1]; break; } }
          } else if (boxes && boxes.length === 0) {
            const r = rayBox(ox, oy, oz, dx, dy, dz, x + 0.1, y, z + 0.1, x + 0.9, y + (def.model === 'wire' ? 0.15 : 1), z + 0.9);
            if (r) { dist = r[0]; face = r[1]; } else hit = false;
          }
          if (hit && dist <= maxDist) return { x, y, z, face: face < 0 ? FACE_PY : face, dist, px: ox + dx * dist, py: oy + dy * dist, pz: oz + dz * dist };
        }
      }
      if (tmx < tmy && tmx < tmz) { x += stepX; dist = tmx; tmx += tdx; face = stepX > 0 ? FACE_NX : FACE_PX; }
      else if (tmy < tmz) { y += stepY; dist = tmy; tmy += tdy; face = stepY > 0 ? FACE_NY : FACE_PY; }
      else { z += stepZ; dist = tmz; tmz += tdz; face = stepZ > 0 ? FACE_NZ : FACE_PZ; }
      if (dist > maxDist || y < 0 || y >= CHUNK_H) return null;
    }
    return null;
  },

  update(dt) {
    const p = player;
    this.useCooldown -= dt; this.attackCooldown -= dt; p.damageTimer -= dt;
    const active = Input.locked && !Screens.isOpen() && !Game.paused && !p.dead;
    const eye = Player.eye(), dir = Player.lookDir();
    const held = Player.held(), heldItem = held ? Items.get(held.name) : null;
    const wantsLiquid = heldItem && (heldItem.name === 'bucket');
    this.target = active ? this.raycast(eye[0], eye[1], eye[2], dir[0], dir[1], dir[2], this.reach(), wantsLiquid) : null;
    this.targetMob = active ? Mobs.raycast(eye, dir, Math.min(this.reach(), this.target ? this.target.dist : this.reach())) : null;
    if (this.targetMob) this.target = null;
    // Highlight
    if (this.target) {
      const t = this.target, def = world.getDef(t.x, t.y, t.z), boxes = blockBoxes(def, world.getMeta(t.x, t.y, t.z));
      const b = boxes && boxes.length ? boxes[0] : (boxes ? [0.1, 0, 0.1, 0.9, def.model === 'wire' ? 0.15 : 1, 0.9] : [0, 0, 0, 1, 1, 1]);
      this.highlight.position.set(t.x + (b[0] + b[3]) / 2, t.y + (b[1] + b[4]) / 2, t.z + (b[2] + b[5]) / 2);
      this.highlight.scale.set(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
      this.highlight.visible = true;
    } else this.highlight.visible = false;
    // Left button: attack or mine
    if (active && Input.buttons[0]) {
      if (this.targetMob) { this.breaking = null; this.attack(this.targetMob); }
      else if (this.target) this.mine(dt);
      else this.breaking = null;
    } else this.breaking = null;
    this.crack.visible = false;
    if (this.breaking) {
      const stage = Math.min(9, floor(this.breaking.progress * 10));
      this.crackMat.map = this.crackTextures[stage]; this.crackMat.needsUpdate = true;
      this.crack.position.set(this.breaking.x + 0.5, this.breaking.y + 0.5, this.breaking.z + 0.5); this.crack.visible = true;
      $('breakhint').style.display = 'block'; $('breakhint').firstElementChild.style.width = (this.breaking.progress * 100) + '%';
    } else $('breakhint').style.display = 'none';
    // Right button: use / place / eat
    if (active && Input.buttons[2]) {
      if (heldItem && heldItem.food && (p.hunger < 20 || Player.isCreative())) {
        this.eatTimer += dt;
        if (this.eatTimer > 0.25 && Math.random() < dt * 8) Particles.burst(p.x, p.y + 1.4, p.z, 2, Atlas.avgColor.subarray(Atlas.index(heldItem.tex) * 3, Atlas.index(heldItem.tex) * 3 + 3));
        if (this.eatTimer >= 1.6) { this.eatTimer = 0; Player.eat(heldItem); Inventory.consumeHeld(); }
      } else if (this.useCooldown <= 0) { this.eatTimer = 0; this.use(); this.useCooldown = 0.25; }
    } else this.eatTimer = 0;
  },

  mine(dt) {
    const t = this.target, def = world.getDef(t.x, t.y, t.z);
    if (def.id === AIR) { this.breaking = null; return; }
    if (Player.isCreative()) { if (this.useCooldown <= -0.15 || !this.breaking) { this.breakBlock(t.x, t.y, t.z, false); this.breaking = { x: t.x, y: t.y, z: t.z, progress: 0 }; this.useCooldown = 0; } return; }
    if (!this.breaking || this.breaking.x !== t.x || this.breaking.y !== t.y || this.breaking.z !== t.z) this.breaking = { x: t.x, y: t.y, z: t.z, progress: 0 };
    const time = breakTime(def, Player.held());
    if (time === Infinity) { this.breaking.progress = 0; return; }
    this.breaking.progress += dt / time;
    if (Math.random() < dt * 6) Particles.blockBreak(t.x, t.y, t.z, def, 2);
    if (this.breaking.progress >= 1) {
      this.breakBlock(t.x, t.y, t.z, true);
      Inventory.damageHeldTool();
      this.breaking = null;
      player.exhaustion += 0.005;
    }
  },
  // Remove a block, spawn particles and drops. Handles special cases (doors, ice, containers).
  breakBlock(x, y, z, drop = true, held = Player.held()) {
    const id = world.getBlock(x, y, z); if (id === AIR) return;
    const def = Blocks.byId[id], meta = world.getMeta(x, y, z);
    Particles.blockBreak(x, y, z, def, 14);
    if (drop) for (const d of blockDrops(def, meta, held)) Entities.spawnItem(x + 0.5, y + 0.5, z + 0.5, { name: d.item, count: d.count });
    if (def.id === B.ice && world.getBlock(x, y - 1, z) !== AIR) { world.setBlock(x, y, z, B.water, 0); return; }
    if (def.model === 'door') { const other = (meta & 1) ? y - 1 : y + 1; if (world.getBlock(x, other, z) === id) world.setBlock(x, other, z, AIR); }
    world.setBlock(x, y, z, AIR, 0);
  },
  // Blocks that need support (torches, plants, ladders...) break when the support goes.
  checkSupport(x, y, z) {
    const def = world.getDef(x, y, z), meta = world.getMeta(x, y, z);
    let ok = true;
    switch (def.needsSupport) {
      case 'below': { const b = world.getDef(x, y - 1, z); ok = b.solid || (def.id === B.cactus && b.id === B.cactus); if (def.model === 'cross' && !(b.id === B.grass_block || b.id === B.dirt || b.id === B.sand || b.id === B.farmland || b.id === B.cactus || b.solid)) ok = b.solid; break; }
      case 'farmland': ok = world.getBlock(x, y - 1, z) === B.farmland; break;
      case 'wall': { const d = HDIRS[meta & 3]; ok = world.getDef(x + d[0], y, z + d[2]).opaque; break; }
      case 'any': { if (meta >= 1 && meta <= 4) { const d = HDIRS[meta - 1]; ok = world.getDef(x + d[0], y, z + d[2]).opaque; } else ok = world.getDef(x, y - 1, z).solid; break; }
    }
    if (def.model === 'door' && !(meta & 1) && !world.isSolid(x, y - 1, z)) ok = false;
    if (!ok) this.breakBlock(x, y, z, true, null);
  },

  // Right click
  use() {
    const t = this.target, held = Player.held(), item = held ? Items.get(held.name) : null;
    if (this.targetMob) { if (item && item.name === 'shears' && this.targetMob.type === 'sheep') { if (Mobs.shear(this.targetMob)) Inventory.damageHeldTool(); } return; }
    if (t) {
      const def = world.getDef(t.x, t.y, t.z);
      // Interactive blocks first (unless sneaking, like vanilla)
      if (def.interactive && !player.sneaking) {
        if (def.interactive === 'tnt') { if (item && item.name === 'flint_and_steel') { world.setBlock(t.x, t.y, t.z, AIR); Entities.spawnTNT(t.x + 0.5, t.y, t.z + 0.5); Inventory.damageHeldTool(); return; } }
        else { this.interact(def, t.x, t.y, t.z); return; }
      }
      if (def.model === 'door') { this.toggleDoor(t.x, t.y, t.z); return; }
      if (def.id === B.lever) { world.setMeta(t.x, t.y, t.z, world.getMeta(t.x, t.y, t.z) ^ 1); Redstone.onChange(t.x, t.y, t.z); return; }
    }
    if (!item) return;
    // Item-specific behaviour
    if (item.onUse && item.onUse(t, held)) return;
    if (item.type === 'block') this.placeHeldBlock(item);
  },
  interact(def, x, y, z) {
    if (def.interactive === 'crafting') Screens.open('crafting');
    else if (def.interactive === 'furnace') { if (!world.getTile(x, y, z)) world.setTile(x, y, z, Furnace.create()); Screens.open('furnace', { x, y, z }); }
    else if (def.interactive === 'chest') { if (!world.getTile(x, y, z)) world.setTile(x, y, z, { type: 'chest', slots: new Array(27).fill(null) }); Screens.open('chest', { x, y, z }); }
  },
  toggleDoor(x, y, z) {
    const meta = world.getMeta(x, y, z), lower = (meta & 1) ? y - 1 : y;
    const m = world.getMeta(x, lower, z) ^ 2;
    world.setMeta(x, lower, z, m); world.setMeta(x, lower + 1, z, m | 1);
  },
  facingFromPlayer() { // block front faces the player: opposite of the player's horizontal look
    const f = Player.forward();
    if (Math.abs(f[0]) > Math.abs(f[2])) return f[0] > 0 ? 1 : 3; // player looks +x -> front faces -x (west)
    return f[2] > 0 ? 2 : 0;
  },
  placeHeldBlock(item) {
    const t = this.target; if (!t) return;
    const def = Blocks.byId[item.block];
    const tdef = world.getDef(t.x, t.y, t.z);
    let x = t.x, y = t.y, z = t.z;
    if (!tdef.replaceable) { const n = DIRS[t.face]; x += n[0]; y += n[1]; z += n[2]; }
    if (y < 0 || y >= CHUNK_H) return;
    const cur = world.getDef(x, y, z);
    if (!cur.replaceable) return;
    if (cur.liquid && def.model !== 'cube' && def.model !== 'box') return;
    let meta = 0;
    // Placement rules & meta
    if (def.facing) meta = this.facingFromPlayer();
    if (def.id === B.torch || def.id === B.redstone_torch) {
      if (t.face === FACE_PY || tdef.replaceable) { if (!world.getDef(x, y - 1, z).solid) return; meta = 0; }
      else if (t.face === FACE_NY) return;
      else { const wall = DIRS[t.face]; meta = 1 + HDIRS.findIndex(d => d[0] === -wall[0] && d[2] === -wall[2]); if (!world.getDef(t.x, t.y, t.z).opaque) return; }
    } else if (def.id === B.ladder) {
      if (t.face === FACE_PY || t.face === FACE_NY) return;
      const wall = DIRS[t.face]; meta = HDIRS.findIndex(d => d[0] === -wall[0] && d[2] === -wall[2]);
      if (!tdef.opaque) return;
    } else if (def.needsSupport === 'below' || def.needsSupport === 'farmland' || def.id === B.lever || def.id === B.redstone_wire) {
      const below = world.getDef(x, y - 1, z);
      if (def.needsSupport === 'farmland') { if (below.id !== B.farmland) return; }
      else if (def.model === 'cross') { if (!(below.id === B.grass_block || below.id === B.dirt || below.id === B.farmland || (def.id === B.dead_bush && below.id === B.sand) || (def.id === B.cactus && (below.id === B.sand || below.id === B.cactus)))) return; }
      else if (!below.solid) return;
    } else if (def.model === 'door') {
      if (!world.isSolid(x, y - 1, z) || !world.getDef(x, y + 1, z).replaceable) return;
      meta = this.facingFromPlayer() << 2;
    }
    // Do not place solid blocks inside the player or mobs
    if (def.solid) {
      const boxes = blockBoxes(def, meta);
      const test = (e) => boxes === null ? Physics.blockIntersects(e, x, y, z) : boxes.some(b => e.x + e.w > x + b[0] && e.x - e.w < x + b[3] && e.y + e.h > y + b[1] && e.y < y + b[4] && e.z + e.w > z + b[2] && e.z - e.w < z + b[5]);
      if (test(player)) return;
      for (const m of Mobs.list) if (test(m)) return;
    }
    world.setBlock(x, y, z, def.id, meta);
    if (def.model === 'door') world.setBlock(x, y + 1, z, def.id, meta | 1);
    if (def.tileEntity && def.interactive === 'chest') world.setTile(x, y, z, { type: 'chest', slots: new Array(27).fill(null) });
    if (def.onPlace) def.onPlace(x, y, z, meta);
    if (!Player.isCreative()) Inventory.consumeHeld();
    Particles.blockBreak(x, y, z, def, 0);
    player.exhaustion += 0.005;
  },
  attack(mob) {
    if (this.attackCooldown > 0) return;
    const held = Player.held(), item = held ? Items.get(held.name) : null;
    const dmg = item ? item.damage : 1;
    this.attackCooldown = item && item.tool && item.tool.kind === 'axe' ? 1.0 : 0.6;
    const f = Player.forward();
    mob.hurt(dmg, 'player', [f[0] * 6, 3.5, f[2] * 6]);
    if (item && item.tool && item.tool.kind !== 'shears') Inventory.damageHeldTool();
    player.exhaustion += 0.1;
  },
  dropHeld(all) {
    const s = Player.held(); if (!s) return;
    const n = all ? s.count : 1;
    const d = Player.lookDir(), e = Player.eye();
    Entities.spawnItem(e[0] + d[0] * 0.5, e[1] - 0.3, e[2] + d[2] * 0.5, { name: s.name, count: n, dur: s.dur }, d[0] * 6, d[1] * 6 + 1.5, d[2] * 6, 40);
    s.count -= n; if (s.count <= 0) player.inventory[player.hotbar] = null;
    HUD.refreshHotbar();
  },
  pickBlock() {
    if (!Player.isCreative() || !this.target) return;
    const def = world.getDef(this.target.x, this.target.y, this.target.z);
    const name = def.noItem ? (def.drops && typeof def.drops === 'string' ? def.drops : null) : def.name;
    if (!name || !Items.get(name)) return;
    const idx = player.inventory.findIndex((s, i) => i < 9 && s && s.name === name);
    if (idx >= 0) player.hotbar = idx; else player.inventory[player.hotbar] = { name, count: 1 };
    HUD.refreshHotbar();
  }
};
// Ray / AABB slab test: returns [t, faceHit] or null
export function rayBox(ox, oy, oz, dx, dy, dz, x0, y0, z0, x1, y1, z1) {
  let tmin = -Infinity, tmax = Infinity, face = -1;
  const axes = [[ox, dx, x0, x1, FACE_NX, FACE_PX], [oy, dy, y0, y1, FACE_NY, FACE_PY], [oz, dz, z0, z1, FACE_NZ, FACE_PZ]];
  for (const [o, d, lo, hi, fneg, fpos] of axes) {
    if (Math.abs(d) < 1e-9) { if (o < lo || o > hi) return null; continue; }
    let t1 = (lo - o) / d, t2 = (hi - o) / d, f = fneg;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; f = fpos; }
    if (t1 > tmin) { tmin = t1; face = f; }
    tmax = Math.min(tmax, t2);
    if (tmin > tmax) return null;
  }
  if (tmax < 0) return null;
  return [Math.max(tmin, 0), face];
}


(function defineItemUses() {
  const I = Items.byName;
  I.bucket.onUse = (t) => {
    if (!t) return false;
    const def = world.getDef(t.x, t.y, t.z);
    if (def.liquid && world.getMeta(t.x, t.y, t.z) === 0) {
      world.setBlock(t.x, t.y, t.z, AIR);
      Inventory.replaceHeld({ name: def.id === B.water ? 'water_bucket' : 'lava_bucket', count: 1 });
      return true;
    }
    return false;
  };
  const placeLiquid = (blockId, emptyTo) => (t) => {
    if (!t) return false;
    const n = DIRS[t.face]; let x = t.x, y = t.y, z = t.z;
    if (!world.getDef(x, y, z).replaceable) { x += n[0]; y += n[1]; z += n[2]; }
    if (!world.getDef(x, y, z).replaceable) return false;
    world.setBlock(x, y, z, blockId, 0);
    if (!Player.isCreative()) Inventory.replaceHeld({ name: emptyTo, count: 1 });
    return true;
  };
  I.water_bucket.onUse = placeLiquid(B.water, 'bucket');
  I.lava_bucket.onUse = placeLiquid(B.lava, 'bucket');
  for (const tier of Object.keys(TOOL_TIERS)) I[tier + '_hoe'].onUse = (t) => {
    if (!t) return false;
    const id = world.getBlock(t.x, t.y, t.z);
    if ((id === B.grass_block || id === B.dirt || id === B.dirt_path) && world.getBlock(t.x, t.y + 1, t.z) === AIR && t.face !== FACE_NY) { world.setBlock(t.x, t.y, t.z, B.farmland, 0); Inventory.damageHeldTool(); return true; }
    return false;
  };
  for (const tier of Object.keys(TOOL_TIERS)) I[tier + '_shovel'].onUse = (t) => {
    if (!t) return false;
    if (world.getBlock(t.x, t.y, t.z) === B.grass_block && t.face === FACE_PY && world.getBlock(t.x, t.y + 1, t.z) === AIR) { world.setBlock(t.x, t.y, t.z, B.dirt_path, 0); Inventory.damageHeldTool(); return true; }
    return false;
  };
  I.wheat_seeds.onUse = (t) => {
    if (!t || world.getBlock(t.x, t.y, t.z) !== B.farmland || world.getBlock(t.x, t.y + 1, t.z) !== AIR) return false;
    world.setBlock(t.x, t.y + 1, t.z, B.wheat, 0); if (!Player.isCreative()) Inventory.consumeHeld(); return true;
  };
  I.flint_and_steel.onUse = (t) => {
    if (!t) return false;
    const n = DIRS[t.face], x = t.x + n[0], y = t.y + n[1], z = t.z + n[2];
    if (world.getBlock(x, y, z) !== AIR || !world.getDef(t.x, t.y, t.z).solid) return false;
    world.setBlock(x, y, z, B.fire, 0); Inventory.damageHeldTool(); return true;
  };
  I.bow.onUse = () => {
    if (Interaction.attackCooldown > 0) return true;
    if (!Player.isCreative() && !Inventory.removeItem(player.inventory, 'arrow', 1)) { HUD.message('No arrows'); return true; }
    const e = Player.eye(), d = Player.lookDir();
    Entities.spawnArrow(e[0], e[1] - 0.1, e[2], d[0] * 30, d[1] * 30, d[2] * 30, 'player', 5);
    Interaction.attackCooldown = 0.8; Inventory.damageHeldTool();
    return true;
  };
  // STUB: snowballs and eggs are not throwable yet (they stack as plain items).
})();
