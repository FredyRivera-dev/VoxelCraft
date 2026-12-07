import * as THREE from 'three';
import { Events, Scheduler, TICK_DT, clamp, dist2, floor, rng } from './01-utilities.js';
import { B, WOOL_COLORS } from './02-registry.js';
import { C, Pix } from './04-procedural-textures.js';
import { CH_LIT, world } from './06-world.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Physics, Player, player } from './11-player.js';
import { Interaction, rayBox } from './12-interaction.js';
import { Entities, Particles } from './14-entities.js';
import { Sky } from './17-sky.js';
import { Game } from './19-game.js';

// MOBS — box models, AI, spawning, combat, drops
// Models are built from coloured boxes (procedural, like the block fallback).
// STUB: entity textures from resource packs (entity/pig/pig.png ...) are not
// mapped onto the box UV layout yet — mobs always use procedural colours.
const MOB_TYPES = {
  pig:      { w: 0.45, h: 0.9,  health: 10, speed: 1.6, passive: true,  drops: [['porkchop', 1, 3]], name: 'Pig' },
  cow:      { w: 0.45, h: 1.4,  health: 10, speed: 1.5, passive: true,  drops: [['beef', 1, 3], ['leather', 0, 2]], name: 'Cow' },
  sheep:    { w: 0.45, h: 1.3,  health: 8,  speed: 1.5, passive: true,  drops: [['mutton', 1, 2]], name: 'Sheep' },
  chicken:  { w: 0.2,  h: 0.7,  health: 4,  speed: 1.7, passive: true,  drops: [['chicken', 1, 1], ['feather', 0, 2]], name: 'Chicken' },
  zombie:   { w: 0.3,  h: 1.95, health: 20, speed: 2.4, hostile: true,  damage: 3, drops: [['rotten_flesh', 0, 2]], burns: true, name: 'Zombie' },
  skeleton: { w: 0.3,  h: 1.99, health: 20, speed: 2.6, hostile: true,  ranged: true, drops: [['bone', 0, 2], ['arrow', 0, 2]], burns: true, name: 'Skeleton' },
  creeper:  { w: 0.3,  h: 1.7,  health: 20, speed: 2.6, hostile: true,  explodes: true, drops: [['gunpowder', 0, 2]], name: 'Creeper' }
};
const SHEEP_COLOR_WEIGHTS = [['white', 81], ['black', 5], ['gray', 5], ['light_gray', 5], ['brown', 3], ['pink', 1]];

export const Mobs = {
  list: [], scene: null, faceTex: new Map(),
  init(scene) { this.scene = scene; },
  clear() { for (const m of this.list) this.scene.remove(m.mesh); this.list.length = 0; },


  faceTexture(type, base) {
    const key = type + base;
    if (this.faceTex.has(key)) return this.faceTex.get(key);
    const p = new Pix('face' + key, 8).fill(C(base));
    const eyes = (c1, c2) => { p.set(1, 3, C(c1)); p.set(2, 3, C(c2)); p.set(5, 3, C(c2)); p.set(6, 3, C(c1)); };
    if (type === 'zombie') { eyes('#000000', '#000000'); p.rect(2, 6, 4, 1, C('#1a1a1a')); }
    else if (type === 'skeleton') { eyes('#000000', '#1a1a1a'); p.rect(1, 6, 6, 1, C('#5a5a5a')); }
    else if (type === 'creeper') { p.rect(1, 2, 2, 2, C('#000')); p.rect(5, 2, 2, 2, C('#000')); p.rect(3, 4, 2, 3, C('#000')); p.rect(2, 5, 1, 2, C('#000')); p.rect(5, 5, 1, 2, C('#000')); }
    else if (type === 'pig') { eyes('#ffffff', '#000000'); p.rect(2, 5, 4, 3, C('#e08a8a')); p.set(3, 6, C('#a05050')); p.set(4, 6, C('#a05050')); }
    else if (type === 'cow') { eyes('#ffffff', '#000000'); p.rect(2, 5, 4, 3, C('#c8b8a8')); }
    else if (type === 'sheep') { eyes('#ffffff', '#000000'); p.rect(2, 6, 4, 2, C('#a89888')); }
    else if (type === 'chicken') { eyes('#000000', '#000000'); p.rect(3, 4, 2, 2, C('#f0c020')); p.rect(3, 6, 2, 1, C('#d02020')); }
    const cv = document.createElement('canvas'); cv.width = cv.height = 8;
    cv.getContext('2d').drawImage(p.toCanvas(), 0, 0);
    const tex = new THREE.CanvasTexture(cv); tex.magFilter = tex.minFilter = THREE.NearestFilter; tex.generateMipmaps = false;
    this.faceTex.set(key, tex);
    return tex;
  },
  box(parent, w, h, d, x, y, z, color, opts = {}) {
    // sizes/positions in 1/16 block units; (x,y,z) is the box centre unless opts.pivotTop (then it is the top-centre)
    const geo = new THREE.BoxGeometry(w / 16, h / 16, d / 16);
    let mat;
    if (opts.face) { const m = new THREE.MeshLambertMaterial({ color }); mat = [m, m, m, m, m, new THREE.MeshLambertMaterial({ map: opts.face })]; }
    else mat = new THREE.MeshLambertMaterial({ color });
    const mesh = new THREE.Mesh(geo, mat);
    const pivot = new THREE.Group();
    pivot.position.set(x / 16, y / 16, z / 16);
    if (opts.pivotTop) mesh.position.y = -h / 32; else if (opts.pivotBottom) mesh.position.y = h / 32;
    pivot.add(mesh); parent.add(pivot);
    pivot.userData.mesh = mesh;
    return pivot;
  },
  buildModel(m) {
    const g = new THREE.Group(), t = m.type, parts = { legs: [], arms: [] };
    const face = (base) => this.faceTexture(t, base);
    if (t === 'pig' || t === 'cow' || t === 'sheep') {
      const legH = t === 'pig' ? 6 : 12, body = t === 'pig' ? '#f0a5a5' : t === 'cow' ? '#4a2f1f' : (m.sheared ? '#e2c8b8' : WOOL_COLORS[m.color]);
      const skin = t === 'pig' ? '#f0a5a5' : t === 'cow' ? '#4a2f1f' : '#c8b8a8';
      parts.body = this.box(g, 10, 8, 16, 0, legH + 4, 0, body);
      parts.head = this.box(g, 8, 8, 8, 0, legH + 6, -10, t === 'sheep' ? WOOL_COLORS[m.color] : skin, { face: face(skin) });
      for (const [lx, lz] of [[-3, -5], [3, -5], [-3, 5], [3, 5]]) parts.legs.push(this.box(g, 4, legH, 4, lx, legH, lz, skin, { pivotTop: true }));
      if (t === 'cow') { this.box(g, 1, 3, 1, -4, legH + 10, -10, '#e8e8e8'); this.box(g, 1, 3, 1, 4, legH + 10, -10, '#e8e8e8'); }
    } else if (t === 'chicken') {
      parts.body = this.box(g, 6, 6, 8, 0, 8, 0, '#f4f4f4');
      parts.head = this.box(g, 4, 6, 3, 0, 13, -4, '#f4f4f4', { face: face('#f4f4f4') });
      for (const lx of [-1.5, 1.5]) parts.legs.push(this.box(g, 1, 5, 1, lx, 5, 0, '#f0c020', { pivotTop: true }));
      for (const lx of [-3.5, 3.5]) parts.arms.push(this.box(g, 1, 4, 6, lx, 10, 0, '#e8e8e8', { pivotTop: true }));
    } else if (t === 'creeper') {
      parts.body = this.box(g, 8, 12, 4, 0, 12, 0, '#4aa64a');
      parts.head = this.box(g, 8, 8, 8, 0, 22, 0, '#4aa64a', { face: face('#4aa64a') });
      for (const [lx, lz] of [[-2, -2], [2, -2], [-2, 2], [2, 2]]) parts.legs.push(this.box(g, 4, 6, 4, lx, 6, lz, '#3f8f3f', { pivotTop: true }));
    } else {
      const skin = t === 'zombie' ? '#3f7a3f' : '#c8c8c8', shirt = t === 'zombie' ? '#2c6a8c' : '#c8c8c8', pants = t === 'zombie' ? '#3a2f8a' : '#c8c8c8';
      const lw = t === 'skeleton' ? 2 : 4;
      parts.body = this.box(g, 8, 12, lw, 0, 18, 0, shirt);
      parts.head = this.box(g, 8, 8, 8, 0, 28, 0, skin, { face: face(skin) });
      for (const lx of [-2, 2]) parts.legs.push(this.box(g, lw, 12, lw, lx, 24, 0, pants, { pivotTop: true }));
      for (const lx of [-6, 6]) parts.arms.push(this.box(g, lw, 12, lw, lx, 22, 0, skin, { pivotTop: true }));
      if (t === 'zombie') for (const a of parts.arms) a.rotation.x = -Math.PI / 2;
      if (t === 'skeleton') { const bow = this.box(parts.arms[1], 1, 10, 2, 0, -8, -4, '#8a6a3a'); bow.rotation.x = 0.4; parts.arms[1].rotation.x = -Math.PI / 2 + 0.3; }
    }
    // Health bar sprite
    const cv = document.createElement('canvas'); cv.width = 32; cv.height = 4;
    const tex = new THREE.CanvasTexture(cv); tex.magFilter = tex.minFilter = THREE.NearestFilter;
    const hp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false }));
    hp.scale.set(0.8, 0.1, 1); hp.position.y = m.h + 0.35; hp.visible = false; g.add(hp);
    parts.hp = hp; parts.hpCanvas = cv;
    g.traverse(o => { if (o.isMesh) { o.userData.baseColors = (Array.isArray(o.material) ? o.material : [o.material]).map(mt => mt.color.clone()); } });
    m.mesh = g; m.parts = parts;
  },
  updateHealthBar(m) {
    const ctx = m.parts.hpCanvas.getContext('2d');
    ctx.fillStyle = '#222'; ctx.fillRect(0, 0, 32, 4); ctx.fillStyle = '#e33'; ctx.fillRect(0, 0, Math.round(32 * clamp(m.health / m.maxHealth, 0, 1)), 4);
    m.parts.hp.material.map.needsUpdate = true; m.parts.hp.visible = true; m.hpTimer = 3;
  },


  spawnMob(type, x, y, z) {
    const def = MOB_TYPES[type]; if (!def) return null;
    const m = { type, def, x, y, z, vx: 0, vy: 0, vz: 0, w: def.w, h: def.h, yaw: rng.next() * Math.PI * 2, health: def.health, maxHealth: def.health, onGround: false, stepHeight: 1,
      dead: false, deathTimer: 0, hurtTimer: 0, state: 'idle', stateTimer: rng.range(1, 3), moveX: 0, moveZ: 0, attackCooldown: 0, fire: 0, walkPhase: 0, hpTimer: 0, fuse: -1, age: 0, mesh: null, parts: null, sheared: false, regrow: 0, color: 'white', lightTimer: 0, fleeFrom: null };
    if (type === 'sheep') { let r = rng.int(100), pick = 'white'; for (const [c, w] of SHEEP_COLOR_WEIGHTS) { if (r < w) { pick = c; break; } r -= w; } m.color = pick; }
    m.hurt = (amount, source, kb) => this.hurt(m, amount, source, kb);
    this.buildModel(m);
    this.scene.add(m.mesh);
    this.list.push(m);
    return m;
  },
  canStand(x, y, z, def) {
    const h = Math.ceil(def.h);
    for (let i = 0; i < h; i++) if (world.isSolid(x, y + i, z) || world.getDef(x, y + i, z).liquid) return false;
    return world.isSolid(x, y - 1, z);
  },
  spawnTick() {
    const p = player; if (!Game.running) return;
    let passive = 0, hostile = 0;
    for (const m of this.list) if (!m.dead) { if (m.def.passive) passive++; else hostile++; }
    const rd = ChunkManager.renderDistance;
    // Initial passive population of newly meshed chunks
    if (passive < 14 && Scheduler.tick % 4 === 0) {
      const cx = ChunkManager.pcx + rng.irange(-rd + 1, rd - 1), cz = ChunkManager.pcz + rng.irange(-rd + 1, rd - 1);
      const c = world.getChunk(cx, cz);
      if (c && c.meshed && !c.spawnedPassive) {
        c.spawnedPassive = true;
        if (rng.chance(0.3)) {
          const lx = rng.int(16), lz = rng.int(16), x = cx * 16 + lx, z = cz * 16 + lz, y = c.height[lx * 16 + lz];
          if (world.getBlock(x, y - 1, z) === B.grass_block) {
            const type = rng.pick(['pig', 'cow', 'sheep', 'chicken', 'sheep', 'cow']);
            const n = rng.irange(2, 4);
            for (let i = 0; i < n; i++) { const sx = x + rng.irange(-3, 3), sz = z + rng.irange(-3, 3), sy = world.getHeight(sx, sz); if (this.canStand(sx, sy, sz, MOB_TYPES[type])) this.spawnMob(type, sx + 0.5, sy, sz + 0.5); }
          }
        }
      }
    }
    // Hostile spawning in darkness
    if (hostile < 26 && Scheduler.tick % 2 === 0) {
      const x = floor(p.x) + rng.irange(-48, 48), z = floor(p.z) + rng.irange(-48, 48);
      const c = world.chunkAt(x, z);
      if (c && c.state >= CH_LIT) {
        const surface = c.height[(x & 15) * 16 + (z & 15)];
        const y = rng.chance(0.5) ? surface : rng.irange(5, Math.max(6, surface));
        const d = Math.sqrt(dist2(x, y, z, p.x, p.y, p.z));
        if (d > 24 && d < 70) {
          const type = rng.pick(['zombie', 'zombie', 'skeleton', 'creeper']);
          if (this.canStand(x, y, z, MOB_TYPES[type]) && world.getLightLevel(x, y, z, Sky.dayFactor) < 8 && !world.getDef(x, y - 1, z).liquid) {
            const n = rng.irange(1, 3);
            for (let i = 0; i < n; i++) { const sx = x + rng.irange(-2, 2), sz = z + rng.irange(-2, 2); if (this.canStand(sx, y, sz, MOB_TYPES[type])) this.spawnMob(type, sx + 0.5, y, sz + 0.5); }
          }
        }
      }
    }
    // Monster spawners
    for (const c of world.chunks.values()) {
      if (!c.tiles.size || Math.abs(c.cx - ChunkManager.pcx) > 2 || Math.abs(c.cz - ChunkManager.pcz) > 2) continue;
      for (const [i, t] of c.tiles) if (t.type === 'spawner') {
        const x = c.cx * 16 + (i >> 11), y = i & 127, z = c.cz * 16 + ((i >> 7) & 15);
        if (dist2(x, y, z, p.x, p.y, p.z) > 256) continue;
        if (--t.cooldown > 0) continue;
        t.cooldown = 200 + rng.int(600);
        if (hostile > 30) continue;
        for (let k = 0; k < 4; k++) { const sx = x + rng.irange(-4, 4), sz = z + rng.irange(-4, 4), sy = y + rng.irange(-1, 1); if (this.canStand(sx, sy, sz, MOB_TYPES[t.mob])) { this.spawnMob(t.mob, sx + 0.5, sy, sz + 0.5); Particles.burst(sx + 0.5, sy + 1, sz + 0.5, 10, [0.9, 0.9, 0.9]); if (rng.chance(0.5)) break; } }
      }
    }
  },


  tick() {
    const p = player, day = Sky.dayFactor;
    for (const m of this.list) {
      if (m.dead) continue;
      const d = m.def;
      m.age++;
      const dist = Math.sqrt(dist2(m.x, m.y, m.z, p.x, p.y, p.z));
      if (dist > 110 || (d.hostile && dist > 40 && rng.chance(1 / 1200))) { this.remove(m); continue; }
      if (m.attackCooldown > 0) m.attackCooldown--;
      if (m.stateTimer > 0) m.stateTimer -= TICK_DT;
      // Burn in daylight
      if (d.burns && day > 0.6 && world.getSky(floor(m.x), floor(m.y + m.h), floor(m.z)) === 15 && world.getBlock(floor(m.x), floor(m.y), floor(m.z)) !== B.water) m.fire = Math.max(m.fire, 30);
      const feet = world.getDef(floor(m.x), floor(m.y), floor(m.z));
      if (feet.id === B.lava || feet.id === B.fire) m.fire = 100;
      if (feet.id === B.water) m.fire = 0;
      if (m.fire > 0) { m.fire--; if (m.age % 20 === 0) this.hurt(m, 1, 'fire'); if (rng.chance(0.3)) Particles.burst(m.x, m.y + m.h * 0.5, m.z, 1, [1, 0.5, 0.1], 1); }
      if (feet.id === B.cactus && m.age % 10 === 0) this.hurt(m, 1, 'cactus');
      // Behaviour
      const canSeePlayer = !p.dead && !Player.isCreative() && dist < 24;
      if (d.hostile && canSeePlayer) {
        m.state = 'chase';
        const dx = p.x - m.x, dz = p.z - m.z, hd = Math.hypot(dx, dz) || 1;
        m.yaw = Math.atan2(-dx, -dz);
        if (d.ranged) {
          if (hd < 5) { m.moveX = -dx / hd; m.moveZ = -dz / hd; } else if (hd > 9) { m.moveX = dx / hd; m.moveZ = dz / hd; } else { m.moveX = -dz / hd * 0.6; m.moveZ = dx / hd * 0.6; }
          if (m.attackCooldown <= 0 && hd < 16 && this.lineOfSight(m)) { m.attackCooldown = 40; const ex = m.x, ey = m.y + m.h - 0.3, ez = m.z; const tx = p.x - ex, ty = p.y + 1.2 - ey + hd * 0.05, tz = p.z - ez; const l = Math.hypot(tx, ty, tz); Entities.spawnArrow(ex, ey, ez, tx / l * 24, ty / l * 24, tz / l * 24, 'skeleton', 2 + rng.int(3)); }
        } else if (d.explodes) {
          m.moveX = dx / hd; m.moveZ = dz / hd;
          if (hd < 3) { if (m.fuse < 0) m.fuse = 30; } else if (hd > 6) m.fuse = -1;
          if (m.fuse >= 0) { m.fuse--; if (m.fuse <= 0) { this.remove(m); Entities.explode(m.x, m.y + 0.5, m.z, 3); continue; } }
        } else {
          m.moveX = dx / hd; m.moveZ = dz / hd;
          if (hd < 1.8 && Math.abs(p.y - m.y) < 2 && m.attackCooldown <= 0) { m.attackCooldown = 20; Player.damage(d.damage, 'was slain by a ' + d.name, [dx / hd * 6, 3, dz / hd * 6]); }
        }
      } else if (m.state === 'flee' && m.stateTimer > 0) {
        const dx = m.x - m.fleeFrom[0], dz = m.z - m.fleeFrom[2], hd = Math.hypot(dx, dz) || 1;
        m.moveX = dx / hd; m.moveZ = dz / hd; m.yaw = Math.atan2(-m.moveX, -m.moveZ);
      } else if (m.stateTimer <= 0) {
        if (m.state === 'wander' || m.state === 'chase' || m.state === 'flee') { m.state = 'idle'; m.stateTimer = rng.range(1, 4); m.moveX = m.moveZ = 0; }
        else { m.state = 'wander'; m.stateTimer = rng.range(2, 5); const a = rng.next() * Math.PI * 2; m.moveX = Math.sin(a); m.moveZ = Math.cos(a); m.yaw = Math.atan2(-m.moveX, -m.moveZ); }
      }
      // Avoid walking into water / off cliffs while wandering
      if (m.state === 'wander') {
        const ax = floor(m.x + m.moveX * 1.2), az = floor(m.z + m.moveZ * 1.2), ay = floor(m.y);
        const ahead = world.getDef(ax, ay, az), below = world.getDef(ax, ay - 1, az), below2 = world.getDef(ax, ay - 2, az);
        if (ahead.liquid || below.liquid || (!below.solid && !below2.solid)) { m.moveX = -m.moveX; m.moveZ = -m.moveZ; m.yaw += Math.PI; }
      }
      // Sheep regrow wool by "eating grass"
      if (m.type === 'sheep' && m.sheared && --m.regrow <= 0) { m.sheared = false; this.rebuild(m); }
      // Passive mobs look at nearby player
      if (d.passive && dist < 6 && m.state === 'idle') m.yaw = Math.atan2(-(p.x - m.x), -(p.z - m.z));
    }
  },
  lineOfSight(m) { const ox = m.x, oy = m.y + m.h - 0.3, oz = m.z, dx = player.x - ox, dy = player.y + 1 - oy, dz = player.z - oz, l = Math.hypot(dx, dy, dz); return !Interaction.raycast(ox, oy, oz, dx / l, dy / l, dz / l, l); },
  rebuild(m) { this.scene.remove(m.mesh); this.buildModel(m); this.scene.add(m.mesh); },


  update(dt) {
    for (const m of this.list) {
      if (m.dead) {
        m.deathTimer += dt;
        m.mesh.rotation.z = Math.min(Math.PI / 2, m.deathTimer * 4);
        if (m.deathTimer > 0.7) { this.scene.remove(m.mesh); m.removed = true; }
        continue;
      }
      const d = m.def, speed = d.speed * (m.state === 'flee' ? 1.5 : 1) * (m.fuse >= 0 ? 0 : 1);
      const inWater = world.getBlock(floor(m.x), floor(m.y + 0.2), floor(m.z)) === B.water;
      const k = 1 - Math.exp(-(m.onGround ? 10 : 2) * dt);
      m.vx += (m.moveX * speed - m.vx) * k; m.vz += (m.moveZ * speed - m.vz) * k;
      if (inWater) { m.vy = Math.min(m.vy + 25 * dt, 2.5); }
      else m.vy = Math.max(m.vy - Physics.GRAVITY * dt, -Physics.TERMINAL);
      const prevOnGround = m.onGround;
      Physics.move(m, m.vx * dt, m.vy * dt, m.vz * dt);
      if ((m.hitX || m.hitZ) && m.onGround && !inWater) m.vy = Physics.JUMP_VEL * 0.95;
      if (!prevOnGround && m.onGround && m.fallStart !== undefined) { const fd = m.fallStart - m.y; if (fd > 3) this.hurt(m, floor(fd - 3), 'fall'); }
      if (m.onGround || inWater) m.fallStart = m.y; else if (m.fallStart === undefined || m.y > m.fallStart) m.fallStart = m.y;
      // Animation
      const hs = Math.hypot(m.vx, m.vz);
      m.walkPhase += hs * dt * 4;
      const swing = Math.sin(m.walkPhase) * Math.min(1, hs) * 0.7;
      m.parts.legs.forEach((l, i) => { l.rotation.x = swing * (i % 2 ? -1 : 1) * (i >= 2 ? -1 : 1); });
      if (m.type === 'skeleton') { /* arms hold the bow */ } else m.parts.arms.forEach((a, i) => { if (m.type !== 'zombie') a.rotation.x = swing * (i % 2 ? 1 : -1) * 0.8; });
      m.mesh.position.set(m.x, m.y, m.z);
      m.mesh.rotation.y = m.yaw;
      if (m.fuse >= 0) { const s = 1 + (30 - m.fuse) / 30 * 0.25; m.mesh.scale.set(s, s, s); }
      // Hurt flash & lighting
      if (m.hurtTimer > 0) m.hurtTimer -= dt;
      if (m.hpTimer > 0) { m.hpTimer -= dt; if (m.hpTimer <= 0) m.parts.hp.visible = false; }
      m.lightTimer -= dt;
      if (m.lightTimer <= 0 || m.hurtTimer > 0) {
        m.lightTimer = 0.25;
        const l = clamp(world.getLightLevel(floor(m.x), floor(m.y + 0.5), floor(m.z), Sky.dayFactor) / 15, 0.12, 1);
        const br = 0.15 + 0.85 * l, red = m.hurtTimer > 0 ? 1 : 0;
        m.mesh.traverse(o => { if (o.isMesh) { const mats = Array.isArray(o.material) ? o.material : [o.material]; mats.forEach((mt, i) => { const b = o.userData.baseColors[i]; mt.color.setRGB(Math.min(1, b.r * br + red * 0.6), b.g * br * (1 - red * 0.6), b.b * br * (1 - red * 0.6)); }); } });
      }
    }
    if (this.list.some(m => m.removed)) this.list = this.list.filter(m => !m.removed);
  },

  hurt(m, amount, source, kb) {
    if (m.dead) return;
    m.health -= amount; m.hurtTimer = 0.35;
    if (kb) { m.vx += kb[0]; m.vy += kb[1]; m.vz += kb[2]; }
    this.updateHealthBar(m);
    if (m.def.passive) { m.state = 'flee'; m.stateTimer = 4; m.fleeFrom = [player.x, player.y, player.z]; }
    if (m.health <= 0) this.kill(m);
  },
  kill(m) {
    m.dead = true; m.deathTimer = 0; m.parts.hp.visible = false;
    Particles.burst(m.x, m.y + m.h / 2, m.z, 12, [0.6, 0.6, 0.6], 2);
    for (const [item, a, b] of m.def.drops) { const n = rng.irange(a, b); if (n > 0) Entities.spawnItem(m.x, m.y + 0.5, m.z, { name: item, count: n }); }
    if (m.type === 'sheep' && !m.sheared) Entities.spawnItem(m.x, m.y + 0.5, m.z, { name: m.color + '_wool', count: 1 });
  },
  remove(m) { this.scene.remove(m.mesh); m.removed = true; m.dead = true; },
  shear(m) {
    if (m.sheared) return false;
    m.sheared = true; m.regrow = 1200 + rng.int(1200);
    const n = rng.irange(1, 3);
    Entities.spawnItem(m.x, m.y + 0.6, m.z, { name: m.color + '_wool', count: n });
    this.rebuild(m);
    return true;
  },
  // Ray vs mob AABBs; returns the nearest mob within maxDist or null
  raycast(o, d, maxDist) {
    let best = null, bd = maxDist;
    for (const m of this.list) {
      if (m.dead) continue;
      const r = rayBox(o[0], o[1], o[2], d[0], d[1], d[2], m.x - m.w, m.y, m.z - m.w, m.x + m.w, m.y + m.h, m.z + m.w);
      if (r && r[0] < bd) { bd = r[0]; best = m; }
    }
    return best;
  }
};
Object.values(Mobs).length; // (namespace ready)
Events.on('tick', () => { Mobs.tick(); Mobs.spawnTick(); });
