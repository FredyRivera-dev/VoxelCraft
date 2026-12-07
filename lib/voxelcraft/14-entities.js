import * as THREE from 'three';
import { FACE_PZ, Scheduler, dist2, floor, posKey, rng } from './01-utilities.js';
import { AIR, B, Blocks, Items, blockDrops, texFaces } from './02-registry.js';
import { Atlas } from './05-atlas.js';
import { SET_NO_NOTIFY, world } from './06-world.js';
import { BIOMES } from './07-terrain.js';
import { FACE_SHADE, MeshBuilder, Mesher, WHITE_RGB } from './09-meshing.js';
import { Physics, Player, player } from './11-player.js';
import { Interaction } from './12-interaction.js';
import { Inventory } from './13-inventory.js';
import { Mobs } from './15-mobs.js';
import { Fluids } from './16-simulation.js';

// ENTITIES — item drops, arrows, primed TNT, particles, explosions
export const Particles = {
  MAX: 4000, n: 0, pos: null, vel: null, life: null, col: null, points: null,
  init(scene) {
    this.pos = new Float32Array(this.MAX * 3); this.vel = new Float32Array(this.MAX * 3); this.life = new Float32Array(this.MAX); this.col = new Float32Array(this.MAX * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3)); g.setAttribute('color', new THREE.BufferAttribute(this.col, 3));
    g.setDrawRange(0, 0);
    this.points = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.14, vertexColors: true, sizeAttenuation: true }));
    this.points.frustumCulled = false; scene.add(this.points);
  },
  spawn(x, y, z, vx, vy, vz, life, r, g, b) {
    if (this.n >= this.MAX) return;
    const i = this.n++;
    this.pos[i * 3] = x; this.pos[i * 3 + 1] = y; this.pos[i * 3 + 2] = z; this.vel[i * 3] = vx; this.vel[i * 3 + 1] = vy; this.vel[i * 3 + 2] = vz; this.life[i] = life;
    this.col[i * 3] = r; this.col[i * 3 + 1] = g; this.col[i * 3 + 2] = b;
  },
  blockBreak(x, y, z, def, count) {
    const tiles = Blocks.tilesFor(def, 0), t = tiles[FACE_PZ] * 3, tint = Mesher.tintFor(def, FACE_PZ, BIOMES[world.getBiome(x, z)]);
    const r = Atlas.avgColor[t] * tint[0], g = Atlas.avgColor[t + 1] * tint[1], b = Atlas.avgColor[t + 2] * tint[2];
    for (let i = 0; i < count; i++) { const k = 0.7 + rng.next() * 0.5; this.spawn(x + rng.next(), y + rng.next(), z + rng.next(), (rng.next() - 0.5) * 3, rng.next() * 3 + 1, (rng.next() - 0.5) * 3, 0.5 + rng.next() * 0.6, r * k, g * k, b * k); }
  },
  burst(x, y, z, count, rgb, speed = 2) { for (let i = 0; i < count; i++) { const k = 0.8 + rng.next() * 0.4; this.spawn(x + (rng.next() - 0.5) * 0.5, y + (rng.next() - 0.5) * 0.5, z + (rng.next() - 0.5) * 0.5, (rng.next() - 0.5) * speed * 2, rng.next() * speed, (rng.next() - 0.5) * speed * 2, 0.4 + rng.next() * 0.6, rgb[0] * k, rgb[1] * k, rgb[2] * k); } },
  splash(x, y, z, count) { for (let i = 0; i < count; i++) this.spawn(x + (rng.next() - 0.5), y, z + (rng.next() - 0.5), (rng.next() - 0.5) * 2, rng.next() * 4 + 1, (rng.next() - 0.5) * 2, 0.6, 0.4, 0.6, 1.0); },
  update(dt) {
    const p = this.pos, v = this.vel;
    for (let i = 0; i < this.n;) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) { // swap-remove
        const l = --this.n;
        for (let k = 0; k < 3; k++) { p[i * 3 + k] = p[l * 3 + k]; v[i * 3 + k] = v[l * 3 + k]; this.col[i * 3 + k] = this.col[l * 3 + k]; }
        this.life[i] = this.life[l]; continue;
      }
      v[i * 3 + 1] -= 18 * dt;
      const nx = p[i * 3] + v[i * 3] * dt, ny = p[i * 3 + 1] + v[i * 3 + 1] * dt, nz = p[i * 3 + 2] + v[i * 3 + 2] * dt;
      if (world.isSolid(floor(nx), floor(ny), floor(nz))) { v[i * 3] *= 0.5; v[i * 3 + 2] *= 0.5; if (v[i * 3 + 1] < 0) v[i * 3 + 1] = 0; }
      else { p[i * 3] = nx; p[i * 3 + 1] = ny; p[i * 3 + 2] = nz; }
      i++;
    }
    this.points.geometry.attributes.position.needsUpdate = true; this.points.geometry.attributes.color.needsUpdate = true;
    this.points.geometry.setDrawRange(0, this.n);
  }
};

export const Entities = {
  list: [], scene: null, builder: new MeshBuilder(),
  init(scene) { this.scene = scene; },
  clear() { for (const e of this.list) if (e.mesh) this.scene.remove(e.mesh); this.list.length = 0; },
  remove(e) { if (e.mesh) { this.scene.remove(e.mesh); if (e.mesh.geometry) e.mesh.geometry.dispose(); } e.dead = true; },

  // Geometry for a dropped item: block -> small cube, otherwise a flat sprite. Light is baked at build time.
  itemGeometry(name, x, y, z) {
    const b = this.builder; b.reset();
    const it = Items.get(name), def = it && it.block !== null ? Blocks.byId[it.block] : null;
    const sky = world.getSky(floor(x), floor(y), floor(z)), blk = world.getBlockLight(floor(x), floor(y), floor(z));
    const cl = [[sky, blk, 3], [sky, blk, 3], [sky, blk, 3], [sky, blk, 3]];
    if (def && def.icon === 'cube') {
      const tiles = Blocks.tilesFor(def, 0), bio = BIOMES[world.getBiome(floor(x), floor(z))];
      for (let f = 0; f < 6; f++) Mesher.emitFace(b, f, 0, 0, 0, 0.25, 0.25, 0.25, tiles[f], cl, Mesher.tintFor(def, f, bio), FACE_SHADE[f], null, false);
    } else {
      const tile = Atlas.index(def && !def.itemTex ? texFaces(def.tex)[0] : (it ? it.tex : 'missing'));
      const tint = def ? Mesher.tintFor(def, FACE_PZ, BIOMES[world.getBiome(floor(x), floor(z))]) : WHITE_RGB;
      Mesher.emitFace(b, FACE_PZ, 0.3, 0, 0.49, 0.7, 0.4, 0.51, tile, cl, tint, 1, null, true);
    }
    const geo = b.toGeometry();
    if (geo) geo.translate(def && def.icon === 'cube' ? -0.125 : -0.5, 0, def && def.icon === 'cube' ? -0.125 : -0.5);
    return geo;
  },
  spawnItem(x, y, z, stack, vx = (rng.next() - 0.5) * 2, vy = 2.5, vz = (rng.next() - 0.5) * 2, pickupDelay = 10) {
    if (!stack || !stack.count || !Items.get(stack.name)) return null;
    const e = { kind: 'item', x, y, z, vx, vy, vz, w: 0.125, h: 0.25, stack: { name: stack.name, count: stack.count, dur: stack.dur }, age: 0, pickupDelay, onGround: false, stepHeight: 0, mesh: null, lightKey: -1 };
    e.mesh = new THREE.Mesh(this.itemGeometry(stack.name, x, y, z), Mesher.material);
    this.scene.add(e.mesh); this.list.push(e);
    return e;
  },
  spawnArrow(x, y, z, vx, vy, vz, owner, damage) {
    const e = { kind: 'arrow', x, y, z, vx, vy, vz, owner, damage, age: 0, stuck: false, w: 0.05, h: 0.05 };
    e.mesh = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.6), new THREE.MeshLambertMaterial({ color: 0x8a6a3a }));
    this.scene.add(e.mesh); this.list.push(e);
    return e;
  },
  spawnTNT(x, y, z, fuse = 80) {
    const e = { kind: 'tnt', x, y, z, vx: (rng.next() - 0.5) * 0.4, vy: 4, vz: (rng.next() - 0.5) * 0.4, w: 0.49, h: 0.98, fuse, age: 0, onGround: false, stepHeight: 0 };
    const b = this.builder; b.reset();
    const def = Blocks.byName.tnt, cl = [[15, 15, 3], [15, 15, 3], [15, 15, 3], [15, 15, 3]];
    for (let f = 0; f < 6; f++) Mesher.emitFace(b, f, 0.01, 0, 0.01, 0.99, 0.98, 0.99, def.tiles[f], cl, WHITE_RGB, FACE_SHADE[f], null, false);
    const tg = b.toGeometry(); tg.translate(-0.5, 0, -0.5);
    e.mesh = new THREE.Mesh(tg, Mesher.material);
    this.scene.add(e.mesh); this.list.push(e);
    return e;
  },

  update(dt) {
    const p = player;
    for (const e of this.list) {
      if (e.dead) continue;
      e.age += dt;
      if (e.kind === 'item') {
        e.vy -= 16 * dt;
        const inWater = world.getBlock(floor(e.x), floor(e.y), floor(e.z)) === B.water;
        if (inWater) { e.vy = Math.min(e.vy + 30 * dt, 1.5); e.vx *= 0.9; e.vz *= 0.9; }
        Physics.move(e, e.vx * dt, e.vy * dt, e.vz * dt);
        if (e.onGround) { e.vx *= Math.exp(-6 * dt); e.vz *= Math.exp(-6 * dt); }
        if (e.hitX) e.vx = 0; if (e.hitZ) e.vz = 0;
        if (world.getBlock(floor(e.x), floor(e.y), floor(e.z)) === B.lava || world.getBlock(floor(e.x), floor(e.y), floor(e.z)) === B.fire) { this.remove(e); continue; }
        e.pickupDelay -= dt * 20;
        if (e.age > 300) { this.remove(e); continue; }
        // Relight when moving to a new block
        const lk = posKey(floor(e.x), floor(e.y), floor(e.z));
        if (lk !== e.lightKey && e.age > 0.3) { e.lightKey = lk; e.mesh.geometry.dispose(); e.mesh.geometry = this.itemGeometry(e.stack.name, e.x, e.y, e.z); }
        e.mesh.position.set(e.x, e.y + 0.1 + Math.sin(e.age * 2.5) * 0.06, e.z);
        e.mesh.rotation.y = e.age * 1.5;
        // pickup
        if (e.pickupDelay <= 0 && !p.dead && dist2(e.x, e.y, e.z, p.x, p.y + 0.8, p.z) < 1.8) {
          const left = Inventory.addToPlayer(e.stack);
          if (left === 0) { this.remove(e); continue; }
          e.stack.count = left;
        }
      } else if (e.kind === 'tnt') {
        e.vy -= 16 * dt;
        Physics.move(e, e.vx * dt, e.vy * dt, e.vz * dt);
        if (e.onGround) { e.vx *= 0.7; e.vz *= 0.7; }
        e.fuse -= dt * 20;
        const s = 1 + 0.15 * Math.max(0, Math.sin(e.age * 12));
        e.mesh.scale.set(s, s, s); e.mesh.position.set(e.x, e.y, e.z);
        if (rng.chance(dt * 12)) Particles.burst(e.x, e.y + 1, e.z, 1, [0.8, 0.8, 0.8], 0.5);
        if (e.fuse <= 0) { this.remove(e); this.explode(e.x, e.y + 0.5, e.z, 4); }
      } else if (e.kind === 'arrow') {
        if (e.stuck) { if (e.age > 60) this.remove(e); continue; }
        e.vy -= 20 * dt; e.vx *= 0.995; e.vz *= 0.995;
        const nx = e.x + e.vx * dt, ny = e.y + e.vy * dt, nz = e.z + e.vz * dt;
        const len = Math.hypot(nx - e.x, ny - e.y, nz - e.z);
        const hit = len > 0 ? Interaction.raycast(e.x, e.y, e.z, (nx - e.x) / len, (ny - e.y) / len, (nz - e.z) / len, len) : null;
        // Mob / player hits
        let victim = null;
        if (e.owner === 'player') { for (const m of Mobs.list) if (!m.dead && Math.abs(m.x - nx) < m.w + 0.2 && Math.abs(m.z - nz) < m.w + 0.2 && ny > m.y - 0.2 && ny < m.y + m.h + 0.2) { victim = m; break; } }
        else if (!p.dead && Math.abs(p.x - nx) < 0.5 && Math.abs(p.z - nz) < 0.5 && ny > p.y - 0.1 && ny < p.y + p.h + 0.1) victim = 'player';
        if (victim) {
          const kb = [Math.sign(e.vx) * 3, 2, Math.sign(e.vz) * 3];
          if (victim === 'player') Player.damage(e.damage, 'was shot by a skeleton', kb); else victim.hurt(e.damage, 'arrow', kb);
          this.remove(e); continue;
        }
        if (hit) { e.stuck = true; e.x = hit.px; e.y = hit.py; e.z = hit.pz; e.age = 0; }
        else { e.x = nx; e.y = ny; e.z = nz; }
        e.mesh.position.set(e.x, e.y, e.z);
        if (!e.stuck) e.mesh.lookAt(e.x + e.vx, e.y + e.vy, e.z + e.vz);
        if (e.y < -10) this.remove(e);
      }
    }
    // Merge nearby item stacks & purge dead entities
    if (this.list.length && Scheduler.tick % 10 === 0) {
      for (let i = 0; i < this.list.length; i++) { const a = this.list[i]; if (a.dead || a.kind !== 'item') continue;
        for (let j = i + 1; j < this.list.length; j++) { const b = this.list[j]; if (b.dead || b.kind !== 'item' || !Inventory.canMerge(a.stack, b.stack)) continue;
          if (dist2(a.x, a.y, a.z, b.x, b.y, b.z) < 0.6 && a.stack.count + b.stack.count <= Inventory.maxStack(a.stack.name)) { a.stack.count += b.stack.count; this.remove(b); } } }
    }
    this.list = this.list.filter(e => !e.dead);
  },

  // Explosion: destroys blocks in a jittered sphere, damages entities, chains TNT.
  explode(x, y, z, power) {
    const R = power;
    Particles.burst(x, y, z, 80, [1, 0.8, 0.4], 6); Particles.burst(x, y, z, 60, [0.4, 0.4, 0.4], 3);
    const chain = [];
    for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++) for (let dz = -R; dz <= R; dz++) {
      const bx = floor(x) + dx, by = floor(y) + dy, bz = floor(z) + dz;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > R * (0.75 + rng.next() * 0.35)) continue;
      const id = world.getBlock(bx, by, bz); if (id === AIR) continue;
      const def = Blocks.byId[id];
      if (def.hardness < 0 || def.id === B.obsidian || def.liquid) continue;
      if (id === B.tnt) { chain.push([bx, by, bz]); continue; }
      if (rng.chance(0.3)) for (const dr of blockDrops(def, world.getMeta(bx, by, bz), null)) this.spawnItem(bx + 0.5, by + 0.5, bz + 0.5, { name: dr.item, count: dr.count });
      world.setBlock(bx, by, bz, AIR, 0, SET_NO_NOTIFY);
    }
    for (const [bx, by, bz] of chain) { world.setBlock(bx, by, bz, AIR); this.spawnTNT(bx + 0.5, by, bz + 0.5, 10 + rng.int(20)); }
    // Neighbour notifications for the crater rim (fluids, supports)
    for (let dx = -R - 1; dx <= R + 1; dx += 1) for (let dz = -R - 1; dz <= R + 1; dz += 1) for (let dy = -R - 1; dy <= R + 1; dy++) { const id = world.getBlock(floor(x) + dx, floor(y) + dy, floor(z) + dz); if (id !== AIR) { const def = Blocks.byId[id]; if (def.liquid) Fluids.schedule(floor(x) + dx, floor(y) + dy, floor(z) + dz, 1); else if (def.needsSupport) Interaction.checkSupport(floor(x) + dx, floor(y) + dy, floor(z) + dz); else if (def.gravity) Scheduler.add(floor(x) + dx, floor(y) + dy, floor(z) + dz, 2, TICK_FALL); } }
    // Entity damage
    const hurt = (ex, ey, ez) => { const d = Math.sqrt(dist2(ex, ey, ez, x, y, z)); if (d > R * 2) return 0; return (1 - d / (R * 2)) * power * 7; };
    const pd = hurt(player.x, player.y + 1, player.z);
    if (pd > 0) Player.damage(Math.round(pd), 'blew up', [(player.x - x) * 3, 4, (player.z - z) * 3]);
    for (const m of Mobs.list) { const md = hurt(m.x, m.y + m.h / 2, m.z); if (md > 0) m.hurt(Math.round(md), 'explosion', [(m.x - x) * 3, 4, (m.z - z) * 3]); }
    for (const e of this.list) if (e.kind === 'tnt' && !e.dead && dist2(e.x, e.y, e.z, x, y, z) < R * R) e.fuse = Math.min(e.fuse, 10);
  }
};
export const TICK_FLUID = 0, TICK_FALL = 1, TICK_REDSTONE = 2, TICK_FIRE = 3;
