import { listen } from './lifecycle.js';
import { $, CHUNK_H, Events, bidx, clamp, floor, rng } from './01-utilities.js';
import { AIR, B, Blocks } from './02-registry.js';
import { CH_GENERATED, world } from './06-world.js';
import { blockBoxes } from './09-meshing.js';
import { Interaction } from './12-interaction.js';
import { Screens } from './13-inventory.js';
import { Entities } from './14-entities.js';
import { Sky, Weather } from './17-sky.js';
import { HUD } from './18-hud-persistence.js';
import { Game } from './19-game.js';

// PHYSICS + INPUT + PLAYER CONTROLLER + SURVIVAL STATS
// Entities are AABBs {x,y,z (feet centre), w (half width), h}. Movement is
// axis-separated sweeps against block collision boxes with 1-block step-up.
export const Physics = {
  GRAVITY: 32, TERMINAL: 78, JUMP_VEL: 8.4,
  _boxes: [],
  // Collect solid block boxes overlapping the query AABB (world coordinates)
  collectBoxes(minx, miny, minz, maxx, maxy, maxz) {
    const out = this._boxes; out.length = 0;
    const x0 = floor(minx), x1 = floor(maxx), y0 = Math.max(0, floor(miny)), y1 = Math.min(CHUNK_H - 1, floor(maxy)), z0 = floor(minz), z1 = floor(maxz);
    for (let x = x0; x <= x1; x++) for (let z = z0; z <= z1; z++) {
      const c = world.chunkAt(x, z);
      const loaded = c && c.state >= CH_GENERATED;
      for (let y = y0; y <= y1; y++) {
        if (!loaded) { out.push(x, y, z, x + 1, y + 1, z + 1); continue; } // unloaded terrain is solid
        const id = c.blocks[bidx(x & 15, y, z & 15)];
        if (id === AIR) continue;
        const def = Blocks.byId[id];
        if (!def.solid) continue;
        const bx = blockBoxes(def, c.meta[bidx(x & 15, y, z & 15)]);
        if (bx === null) out.push(x, y, z, x + 1, y + 1, z + 1);
        else for (const b of bx) out.push(x + b[0], y + b[1], z + b[2], x + b[3], y + b[4], z + b[5]);
      }
    }
    if (miny < 0) out.push(x0 - 1, -2, z0 - 1, x1 + 2, 0, z1 + 2); // void floor
    return out;
  },
  // Sweep the entity box along one axis against the collected boxes. Returns the allowed delta.
  sweep(e, axis, d, boxes) {
    if (d === 0) return 0;
    const EPS = 1e-4;
    let minx = e.x - e.w, maxx = e.x + e.w, miny = e.y, maxy = e.y + e.h, minz = e.z - e.w, maxz = e.z + e.w;
    for (let i = 0; i < boxes.length; i += 6) {
      const bx0 = boxes[i], by0 = boxes[i + 1], bz0 = boxes[i + 2], bx1 = boxes[i + 3], by1 = boxes[i + 4], bz1 = boxes[i + 5];
      if (axis !== 0 && (bx1 <= minx + EPS || bx0 >= maxx - EPS)) continue;
      if (axis !== 1 && (by1 <= miny + EPS || by0 >= maxy - EPS)) continue;
      if (axis !== 2 && (bz1 <= minz + EPS || bz0 >= maxz - EPS)) continue;
      const emin = axis === 0 ? minx : axis === 1 ? miny : minz, emax = axis === 0 ? maxx : axis === 1 ? maxy : maxz;
      const bmin = axis === 0 ? bx0 : axis === 1 ? by0 : bz0, bmax = axis === 0 ? bx1 : axis === 1 ? by1 : bz1;
      if (d > 0 && bmin >= emax - EPS) d = Math.min(d, bmin - emax - EPS);
      else if (d < 0 && bmax <= emin + EPS) d = Math.max(d, bmax - emin + EPS);
    }
    return d;
  },
  // Move an entity by (dx,dy,dz) resolving collisions. Sets e.onGround, e.hitX, e.hitZ.
  move(e, dx, dy, dz) {
    const pad = 1.0;
    const boxes = this.collectBoxes(e.x - e.w - Math.abs(dx) - pad, e.y - Math.abs(dy) - pad, e.z - e.w - Math.abs(dz) - pad, e.x + e.w + Math.abs(dx) + pad, e.y + e.h + Math.abs(dy) + pad, e.z + e.w + Math.abs(dz) + pad);
    const wasOnGround = e.onGround;
    const sx = e.x, sy = e.y, sz = e.z;
    const ady = this.sweep(e, 1, dy, boxes); e.y += ady;
    if (ady !== dy) { if (dy < 0) e.onGround = true; e.vy = 0; } else e.onGround = false;
    if (dy < 0 && ady === dy) e.onGround = false;
    let adx = this.sweep(e, 0, dx, boxes); e.x += adx;
    let adz = this.sweep(e, 2, dz, boxes); e.z += adz;
    e.hitX = adx !== dx; e.hitZ = adz !== dz;
    // Step up: retry the horizontal move from up to stepHeight higher
    if ((e.hitX || e.hitZ) && (wasOnGround || e.onGround) && e.stepHeight > 0 && !e.noStep) {
      const px = e.x, py = e.y, pz = e.z;
      e.x = sx; e.y = sy + ady; e.z = sz;
      const up = this.sweep(e, 1, e.stepHeight, boxes); e.y += up;
      const tdx = this.sweep(e, 0, dx, boxes); e.x += tdx;
      const tdz = this.sweep(e, 2, dz, boxes); e.z += tdz;
      const down = this.sweep(e, 1, -up, boxes); e.y += down;
      const gained = tdx * tdx + tdz * tdz, before = adx * adx + adz * adz;
      if (gained > before + 1e-6 && down !== -up) { e.onGround = true; e.hitX = tdx !== dx; e.hitZ = tdz !== dz; }
      else { e.x = px; e.y = py; e.z = pz; }
    }
    // Sneaking: do not walk off edges
    if (e.sneaking && wasOnGround && !e.onGround) {
      const test = this.collectBoxes(e.x - e.w, e.y - 0.6, e.z - e.w, e.x + e.w, e.y, e.z + e.w);
      let ground = false;
      for (let i = 0; i < test.length; i += 6) if (test[i + 4] >= e.y - 0.6 && test[i] < e.x + e.w && test[i + 3] > e.x - e.w && test[i + 2] < e.z + e.w && test[i + 5] > e.z - e.w) { ground = true; break; }
      if (!ground) { e.x = sx; e.z = sz; e.onGround = true; }
    }
  },
  // Is the entity AABB intersecting any solid block?
  intersects(e) { const b = this.collectBoxes(e.x - e.w, e.y, e.z - e.w, e.x + e.w, e.y + e.h, e.z + e.w); for (let i = 0; i < b.length; i += 6) if (b[i] < e.x + e.w && b[i + 3] > e.x - e.w && b[i + 1] < e.y + e.h && b[i + 4] > e.y && b[i + 2] < e.z + e.w && b[i + 5] > e.z - e.w) return true; return false; },
  // Does a block-sized box at (x,y,z) intersect the entity?
  blockIntersects(e, x, y, z) { return x < e.x + e.w && x + 1 > e.x - e.w && y < e.y + e.h && y + 1 > e.y && z < e.z + e.w && z + 1 > e.z - e.w; }
};


export const Input = {
  keys: {}, buttons: [false, false, false], dx: 0, dy: 0, locked: false, wheel: 0, canvas: null, touch: false,
  init(canvas) {
    this.canvas = canvas;
    listen(window, 'keydown', (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      if (!this.keys[e.code]) Events.emit('keypress', e.code, e);
      this.keys[e.code] = true;
      if (['Space', 'Tab', 'F3', 'F1'].includes(e.code)) e.preventDefault();
    });
    listen(window, 'keyup', (e) => { this.keys[e.code] = false; });
    listen(window, 'blur', () => { this.keys = {}; this.buttons = [false, false, false]; });
    listen(document, 'mousemove', (e) => { if (this.locked) { this.dx += e.movementX; this.dy += e.movementY; } });
    listen(canvas, 'mousedown', (e) => {
      if (!this.locked) { if (Game.running && !Screens.isOpen() && !Game.paused) this.lock(); return; }
      this.buttons[e.button] = true; Events.emit('mousedown', e.button);
    });
    listen(document, 'mouseup', (e) => { this.buttons[e.button] = false; });
    listen(document, 'wheel', (e) => { if (this.locked) this.wheel += Math.sign(e.deltaY); }, { passive: true });
    listen(document, 'contextmenu', (e) => e.preventDefault());
    listen(document, 'pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) { this.buttons = [false, false, false]; this.keys = {}; Events.emit('unlock'); }
    });
  },
  lock() {
    if (this.locked || !this.canvas) return;
    if (this.touch) { this.locked = true; Events.emit('lockchange', true); return; }
    try { const r = this.canvas.requestPointerLock(); if (r && r.catch) r.catch(() => {}); } catch (e) { /* not allowed outside a user gesture */ } },
  unlock() {
    if (this.touch) {
      if (!this.locked) return;
      this.locked = false; this.buttons = [false, false, false]; this.keys = {};
      Events.emit('lockchange', false); Events.emit('unlock');
      return;
    }
    if (this.locked) document.exitPointerLock();
  },
  consumeMouse() { const r = [this.dx, this.dy]; this.dx = this.dy = 0; return r; }
};


export const player = {
  x: 0, y: 80, z: 0, vx: 0, vy: 0, vz: 0, w: 0.3, h: 1.8, eyeHeight: 1.62, stepHeight: 1.0,
  yaw: 0, pitch: 0, onGround: false, hitX: false, hitZ: false,
  health: 20, maxHealth: 20, hunger: 20, saturation: 5, exhaustion: 0, air: 300, fire: 0,
  flying: false, sneaking: false, sprinting: false, inWater: false, headInWater: false, inLava: false, onLadder: false,
  inventory: new Array(36).fill(null), hotbar: 0, dead: false, fallStart: 0, regenTimer: 0, starveTimer: 0, hurtTimer: 0,
  lastSpaceTap: 0, lastWTap: 0, damageTimer: 0, spawn: [0, 80, 0], ticksAlive: 0, lastHurtBy: ''
};
export const Player = {
  SENS: 0.0022, fovTarget: 70,
  reset(spawn) {
    Object.assign(player, { x: spawn[0], y: spawn[1], z: spawn[2], vx: 0, vy: 0, vz: 0, health: 20, hunger: 20, saturation: 5, exhaustion: 0, air: 300, fire: 0, dead: false, flying: false, sprinting: false, sneaking: false, fallStart: spawn[1], yaw: 0, pitch: 0 });
    player.spawn = spawn.slice();
  },
  held() { return player.inventory[player.hotbar]; },
  isCreative() { return Game.mode === 'creative'; },
  forward() { return [-Math.sin(player.yaw), 0, -Math.cos(player.yaw)]; },
  lookDir() { const cp = Math.cos(player.pitch); return [-Math.sin(player.yaw) * cp, Math.sin(player.pitch), -Math.cos(player.yaw) * cp]; },
  eye() { return [player.x, player.y + player.eyeHeight, player.z]; },

  update(dt) {
    const p = player;
    if (p.dead) return;
    const k = Input.keys, controls = Input.locked && !Screens.isOpen() && !Game.paused;
    // Mouse look
    if (Input.locked && !Screens.isOpen()) {
      const [mx, my] = Input.consumeMouse();
      p.yaw -= mx * this.SENS; p.pitch = clamp(p.pitch - my * this.SENS, -Math.PI / 2 + 0.01, Math.PI / 2 - 0.01);
    } else Input.consumeMouse();
    // Mouse wheel scrolls the hotbar
    if (Input.wheel && controls) { p.hotbar = ((p.hotbar + Input.wheel) % 9 + 9) % 9; Input.wheel = 0; HUD.refreshHotbar(); } else Input.wheel = 0;
    // Environment
    const feet = world.getDef(floor(p.x), floor(p.y + 0.1), floor(p.z)), body = world.getDef(floor(p.x), floor(p.y + 0.9), floor(p.z)), eye = world.getDef(floor(p.x), floor(p.y + p.eyeHeight), floor(p.z));
    p.inWater = feet.id === B.water || body.id === B.water; p.headInWater = eye.id === B.water;
    p.inLava = feet.id === B.lava || body.id === B.lava;
    p.onLadder = feet.climbable || body.climbable;
    // Movement input
    let mx = 0, mz = 0;
    if (controls) {
      if (k.KeyW) mz += 1; if (k.KeyS) mz -= 1; if (k.KeyA) mx -= 1; if (k.KeyD) mx += 1;
      p.sneaking = !!k.ShiftLeft || !!k.ShiftRight;
      if ((k.ControlLeft || k.ControlRight) && mz > 0 && p.hunger > 6) p.sprinting = true;
      if (mz <= 0 || p.sneaking || p.hunger <= 6) p.sprinting = false;
    } else { p.sneaking = false; p.sprinting = false; }
    p.eyeHeight = p.sneaking && !p.flying ? 1.27 : 1.62;
    const len = Math.hypot(mx, mz); if (len > 0) { mx /= len; mz /= len; }
    const f = this.forward(), r = [Math.cos(p.yaw), 0, -Math.sin(p.yaw)];
    const wx = f[0] * mz + r[0] * mx, wz = f[2] * mz + r[2] * mx;
    let speed = 4.317;
    if (p.sprinting) speed = 5.612; if (p.sneaking) speed = 1.31;
    if (p.flying) speed = p.sprinting ? 21 : 10.9;
    else if (p.inWater || p.inLava) speed = p.inLava ? 1.2 : 2.2;
    else if (p.onLadder) speed = 2;
    const rate = p.flying ? 8 : (p.onGround ? 18 : (p.inWater ? 6 : 3));
    const kk = 1 - Math.exp(-rate * dt);
    p.vx += (wx * speed - p.vx) * kk; p.vz += (wz * speed - p.vz) * kk;
    // Vertical
    const jump = controls && !!k.Space;
    if (p.flying) {
      const vy = (jump ? 1 : 0) - (p.sneaking ? 1 : 0);
      p.vy += (vy * (p.sprinting ? 16 : 8) - p.vy) * (1 - Math.exp(-10 * dt));
      if (p.onGround && vy < 0) p.flying = false;
    } else if (p.inWater || p.inLava) {
      if (jump) p.vy = Math.min(p.vy + 30 * dt, 4);
      else p.vy = Math.max(p.vy - 10 * dt, p.inLava ? -1.5 : -3);
      p.vy *= (1 - 2 * dt);
      if (p.onGround && jump) p.vy = 4; // hop out of water
    } else if (p.onLadder) {
      if (jump || (controls && k.KeyW)) p.vy = 2.35; else if (p.sneaking) p.vy = 0; else p.vy = Math.max(p.vy - this.gravity(dt), -2.35);
    } else {
      if (jump && p.onGround) { p.vy = Physics.JUMP_VEL; p.onGround = false; p.exhaustion += p.sprinting ? 0.2 : 0.05; }
      p.vy = Math.max(p.vy - Physics.GRAVITY * dt, -Physics.TERMINAL);
    }
    p.stepHeight = p.sneaking ? 0.6 : 1.0;
    const prevOnGround = p.onGround, prevY = p.y;
    Physics.move(p, p.vx * dt, p.vy * dt, p.vz * dt);
    if (p.hitX) p.vx = 0; if (p.hitZ) p.vz = 0;
    if (p.flying && (p.hitX || p.hitZ)) { /* no step penalty */ }
    // Fall damage
    if (p.onGround || p.inWater || p.onLadder || p.flying) {
      if (p.onGround && !prevOnGround && !p.inWater && !p.flying && !p.onLadder) {
        const dist = p.fallStart - p.y;
        if (dist > 3 && !this.isCreative()) this.damage(floor(dist - 3), 'fell from a high place');
      }
      p.fallStart = p.y;
    } else if (p.y > p.fallStart) p.fallStart = p.y;
    if (p.sprinting && !p.flying) p.exhaustion += speed * dt * 0.1; // 0.1 per metre sprinted
    // Sprint FOV
    this.fovTarget = p.sprinting ? (p.flying ? 90 : 80) : 70;
    if (p.hurtTimer > 0) p.hurtTimer -= dt;
  },
  gravity(dt) { return Physics.GRAVITY * dt; },

  // 20 Hz survival bookkeeping
  tick() {
    const p = player; if (p.dead) return;
    p.ticksAlive++;
    const creative = this.isCreative();
    // Air / drowning
    if (p.headInWater && !creative) { p.air--; if (p.air <= -20) { p.air = 0; this.damage(2, 'drowned'); } }
    else p.air = Math.min(300, p.air + 4);
    // Lava and fire
    if (p.inLava && !creative) { p.fire = 300; if (p.ticksAlive % 10 === 0) this.damage(4, 'tried to swim in lava'); }
    if (p.inWater) p.fire = 0;
    if (p.fire > 0) { p.fire--; if (!creative && p.ticksAlive % 20 === 0) this.damage(1, 'burned to death'); }
    // Contact damage (cactus, fire block) + fire ignition
    if (!creative && p.ticksAlive % 10 === 0) {
      for (let x = floor(p.x - p.w - 0.05); x <= floor(p.x + p.w + 0.05); x++) for (let z = floor(p.z - p.w - 0.05); z <= floor(p.z + p.w + 0.05); z++) for (let y = floor(p.y); y <= floor(p.y + p.h); y++) {
        const d = world.getDef(x, y, z);
        if (d.id === B.cactus) this.damage(1, 'was pricked to death');
        else if (d.id === B.fire) { p.fire = 160; this.damage(1, 'went up in flames'); }
      }
    }
    // Hunger
    if (!creative) {
      if (p.exhaustion >= 4) { p.exhaustion -= 4; if (p.saturation > 0) p.saturation = Math.max(0, p.saturation - 1); else p.hunger = Math.max(0, p.hunger - 1); }
      if (p.hunger >= 18 && p.health < p.maxHealth) { p.regenTimer++; if (p.regenTimer >= 80) { p.regenTimer = 0; p.health = Math.min(p.maxHealth, p.health + 1); p.exhaustion += 6; } }
      else p.regenTimer = 0;
      if (p.hunger <= 0) { p.starveTimer++; if (p.starveTimer >= 80) { p.starveTimer = 0; if (p.health > 1) this.damage(1, 'starved to death'); } }
      if (p.ticksAlive % 1200 === 0) p.exhaustion += 0.5; // slow baseline drain
    } else { p.health = p.maxHealth; p.hunger = 20; }
  },
  damage(amount, cause, knock) {
    const p = player;
    if (p.dead || amount <= 0 || this.isCreative()) return;
    if (p.damageTimer > 0) return; // brief invulnerability (like vanilla's 10 ticks)
    p.damageTimer = 0.5;
    p.health -= amount; p.hurtTimer = 0.3; p.exhaustion += 0.1; p.lastHurtBy = cause;
    if (knock) { p.vx += knock[0]; p.vy += knock[1]; p.vz += knock[2]; }
    HUD.flashDamage();
    if (p.health <= 0) this.die(cause);
  },
  die(cause) {
    const p = player;
    p.dead = true; p.health = 0;
    // Drop inventory
    for (let i = 0; i < p.inventory.length; i++) { const s = p.inventory[i]; if (s) { Entities.spawnItem(p.x, p.y + 1, p.z, s, (rng.next() - 0.5) * 4, 3, (rng.next() - 0.5) * 4); p.inventory[i] = null; } }
    Input.unlock();
    $('death-cause').textContent = 'You ' + cause.replace(/^was /, 'were ') + '.';
    $('death').classList.remove('hidden');
  },
  respawn() {
    const p = player;
    const s = p.spawn;
    Object.assign(p, { x: s[0], y: s[1], z: s[2], vx: 0, vy: 0, vz: 0, health: 20, hunger: 20, saturation: 5, exhaustion: 0, air: 300, fire: 0, dead: false, fallStart: s[1], damageTimer: 0 });
    $('death').classList.add('hidden');
    HUD.refreshHotbar();
    Input.lock();
  },
  eat(item) {
    const p = player;
    p.hunger = Math.min(20, p.hunger + item.food.hunger);
    p.saturation = Math.min(p.hunger, p.saturation + item.food.saturation);
  },
  toggleFly() { if (!this.isCreative()) return; player.flying = !player.flying; player.vy = 0; HUD.message(player.flying ? 'Flying enabled' : 'Flying disabled'); },
  handleKey(code) {
    const p = player;
    if (Screens.isOpen() || Game.paused || p.dead) return;
    if (code.startsWith('Digit')) { const n = parseInt(code.slice(5)); if (n >= 1 && n <= 9) { p.hotbar = n - 1; HUD.refreshHotbar(); } }
    else if (code === 'Space') { const now = performance.now(); if (now - p.lastSpaceTap < 300) { this.toggleFly(); p.lastSpaceTap = 0; } else p.lastSpaceTap = now; }
    else if (code === 'KeyW') { const now = performance.now(); if (now - p.lastWTap < 300 && p.hunger > 6) p.sprinting = true; p.lastWTap = now; }
    else if (code === 'KeyQ') Interaction.dropHeld(Input.keys.ControlLeft);
    else if (code === 'KeyF') Interaction.pickBlock();
    else if (code === 'KeyG') Game.toggleMode();
    else if (code === 'KeyT') { Sky.time = 1000; HUD.message('Time set to morning'); }
    else if (code === 'KeyR') Weather.toggle();
    else if (code === 'F3') HUD.debug = !HUD.debug;
  }
};
Events.on('keypress', (code) => Player.handleKey(code));
