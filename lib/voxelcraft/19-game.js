import * as THREE from 'three';
import { listen, disposeListeners } from './lifecycle.js';
import { $, Events, SEA_LEVEL, Scheduler, TICK_DT, floor } from './01-utilities.js';
import { Blocks, Items } from './02-registry.js';
import { Atlas } from './05-atlas.js';
import { world } from './06-world.js';
import { Terrain } from './07-terrain.js';
import { Mesher } from './09-meshing.js';
import { ChunkManager } from './10-chunk-manager.js';
import { Input, Physics, Player, player } from './11-player.js';
import { Interaction } from './12-interaction.js';
import { Screens } from './13-inventory.js';
import { Touch } from './20-touch.js';
import { Cloud } from './21-cloud.js';
import { Diagnostics } from './22-diagnostics.js';
import { Entities, Particles } from './14-entities.js';
import { Mobs } from './15-mobs.js';
import { RandomTicks, runScheduledTick } from './16-simulation.js';
import { Sky, Weather } from './17-sky.js';
import { HUD, Menus, Save } from './18-hud-persistence.js';

// GAME BOOTSTRAP + MAIN LOOP
export const Game = {
  running: false, paused: false, ready: false, mode: 'survival', seed: '', scene: null, camera: null, renderer: null, canvas: null,
  last: 0, tickAccum: 0, autosave: 0, fov: 70, fovScale: 1,
  init() {
    this.canvas = $('gl');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(70, 1, 0.05, 600);
    this.camera.rotation.order = 'YXZ';
    this.resize(); listen(window, 'resize', () => this.resize());
    // iOS reports stale sizes right after a rotation, so measure again a bit later.
    listen(window, 'orientationchange', () => { setTimeout(() => this.resize(), 150); setTimeout(() => this.resize(), 500); });
    if (window.visualViewport) listen(window.visualViewport, 'resize', () => this.resize());
    // Texture atlas: register every texture name, draw it, resolve block tiles
    for (const n of Blocks.textureNames) Atlas.register(n);
    Atlas.build();
    Blocks.resolveTiles(Atlas);
    Events.on('atlasRebuilt', () => Blocks.resolveTiles(Atlas));
    Mesher.init(); ChunkManager.init(this.scene); Entities.init(this.scene); Mobs.init(this.scene); Particles.init(this.scene);
    Sky.init(this.scene); Weather.init(this.scene); Interaction.init(this.scene); Screens.init(); HUD.init(); Input.init(this.canvas); Menus.init();
    this.last = performance.now();
    this.destroyed = false;
    this.raf = requestAnimationFrame((t) => this.loop(t));
    console.log('Voxelcraft ready. Blocks: ' + Blocks.byId.length + ', items: ' + Items.list.length + ', atlas ' + Atlas.size + 'px');
  },
  resize() {
    const w = window.innerWidth, h = window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.fovScale = w / h < 1 ? 1.4 : 1;
    this.camera.fov = this.viewFov();
    this.camera.updateProjectionMatrix();
  },
  // A tall (portrait) view needs a wider vertical field of view to see anything to the sides.
  viewFov() { return this.fovScale > 1 ? Math.min(this.fov * this.fovScale, 105) : this.fov; },

  // Start a new (or loaded) world with the given seed
  start(seed, data) {
    Cloud.onWorldStart(data);
    this.seed = String(seed);
    world.reset(this.seed); Terrain.init(this.seed); Scheduler.clear(); Entities.clear(); Mobs.clear(); Particles.n = 0;
    ChunkManager.needsScan = true; ChunkManager.pcx = 1e9; ChunkManager.stats = { generated: 0, meshed: 0, loaded: 0 };
    Sky.time = 1000; Sky.day = 0; Weather.raining = false; Weather.amount = 0;
    if (data) {
      for (const cd of data.chunks || []) world.loadSavedChunk(cd);
      Sky.time = data.time || 1000; Sky.day = data.day || 0; Weather.raining = !!data.raining; this.mode = data.mode || 'survival';
      const pl = data.player;
      Player.reset(pl.spawn || [pl.x, pl.y, pl.z]);
      Object.assign(player, { x: pl.x, y: pl.y, z: pl.z, yaw: pl.yaw || 0, pitch: pl.pitch || 0, health: pl.health, hunger: pl.hunger, saturation: pl.saturation || 0, hotbar: pl.hotbar || 0, flying: !!pl.flying && this.mode === 'creative' });
      this.freshSpawn = false;
      player.inventory = (pl.inventory || []).map(s => s ? { name: s.name, count: s.count, dur: s.dur } : null); while (player.inventory.length < 36) player.inventory.push(null);
    } else {
      const spawn = Terrain.findSpawn();
      Player.reset(spawn); this.freshSpawn = true;
      player.inventory.fill(null);
      if (this.mode === 'creative') { player.inventory[0] = { name: 'stone', count: 64 }; player.inventory[1] = { name: 'oak_planks', count: 64 }; player.inventory[2] = { name: 'torch', count: 64 }; player.inventory[3] = { name: 'glass', count: 64 }; player.inventory[4] = { name: 'diamond_pickaxe', count: 1 }; }
    }
    HUD.refreshHotbar();
    $('start').classList.add('hidden'); $('death').classList.add('hidden'); $('pause').classList.add('hidden');
    $('loading').classList.remove('hidden'); $('loadtext').textContent = 'Generating world…';
    this.running = true; this.paused = false; this.ready = false; this.autosave = 0;
    HUD.message('Seed: ' + this.seed + ' · Press E for inventory, Esc for menu');
  },
  stop() {
    Cloud.link = null;
    this.running = false; this.ready = false; Input.unlock(); Screens.close();
    $('pause').classList.add('hidden'); $('start').classList.remove('hidden'); $('btn-continue').disabled = !Save.hasSave();
    world.reset(this.seed); Entities.clear(); Mobs.clear();
  },
  // New worlds: the noise height ignores caves/ravines, so pick a nearby column whose real
  // surface matches the sampled height and stand the player on it.
  settleSpawn() {
    const px = floor(player.x), pz = floor(player.z);
    let best = null;
    for (let r = 0; r <= 24 && !best; r += 2) for (let a = 0; a < 16 && !best; a++) {
      const x = px + Math.round(Math.cos(a * 0.4) * r), z = pz + Math.round(Math.sin(a * 0.4) * r);
      if (!world.isLoaded(x, z)) continue;
      const h = world.getHeight(x, z), top = world.getDef(x, h - 1, z);
      if (h > SEA_LEVEL && h >= Terrain.heightAt(x, z) - 1 && top.solid && !top.liquid) best = [x + 0.5, h, z + 0.5];
    }
    if (!best) best = [px + 0.5, world.getHeight(px, pz), pz + 0.5];
    player.x = best[0]; player.y = best[1]; player.z = best[2]; player.vy = 0; player.fallStart = best[1];
    player.spawn = best.slice(); this.freshSpawn = false;
  },
  pause() { if (!this.running) return; this.paused = true; $('pause').classList.remove('hidden'); Input.unlock(); },
  resume() { this.paused = false; $('pause').classList.add('hidden'); if (!player.dead) Input.lock(); },
  toggleMode() {
    this.mode = this.mode === 'creative' ? 'survival' : 'creative';
    if (this.mode === 'survival') player.flying = false;
    HUD.message('Game mode: ' + this.mode); HUD.refreshHotbar();
  },

  // Fixed 20 Hz simulation step
  tick() {
    Scheduler.run(runScheduledTick);
    Player.tick();
    RandomTicks.tick();
    Weather.tick();
    Events.emit('tick');
  },
  destroy() {
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    if (this.running && this.ready) Save.saveSync();
    this.running = false; this.ready = false;
    Input.unlock();
    Input.touch = false;
    disposeListeners();
    Events.resetToBaseline();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  },
  loop(now) {
    if (this.destroyed) return;
    this.raf = requestAnimationFrame((t) => this.loop(t));
    this.frameMs = now - this.last;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (this.running) {
      if (!this.ready) {
        ChunkManager.update(player.x, player.z, 40);
        $('loadbar').firstElementChild.style.width = (ChunkManager.progress() * 100) + '%';
        if (ChunkManager.isReady(player.x, player.z)) {
          this.ready = true; $('loading').classList.add('hidden');
          if (this.freshSpawn) this.settleSpawn(); else if (Physics.intersects(player)) player.y = world.getHeight(floor(player.x), floor(player.z)) + 1;
          Input.lock(); HUD.message(Input.touch ? 'Use the on-screen controls to play.' : 'Click to capture the mouse if it is not captured.');
        }
      } else if (!this.paused) {
        Player.update(dt);
        ChunkManager.update(player.x, player.z, 6);
        this.tickAccum += dt;
        let n = 0; while (this.tickAccum >= TICK_DT && n++ < 4) { this.tickAccum -= TICK_DT; this.tick(); }
        Interaction.update(dt);
        Entities.update(dt);
        Mobs.update(dt);
        Particles.update(dt);
        Weather.update(dt);
        this.autosave += dt;
        if (this.autosave > 60) { this.autosave = 0; Save.save(true); }
      }
      // Camera
      const p = player;
      this.camera.position.set(p.x, p.y + p.eyeHeight, p.z);
      this.camera.rotation.set(p.pitch, p.yaw, 0);
      this.fov += (Player.fovTarget - this.fov) * Math.min(1, dt * 8);
      const viewFov = this.viewFov();
      if (Math.abs(this.camera.fov - viewFov) > 0.05) { this.camera.fov = viewFov; this.camera.updateProjectionMatrix(); }
      Sky.update(dt, this.camera, this.scene);
      HUD.update(dt);
      if (Screens.isOpen() && Screens.current === 'furnace' && HUD.uiTimer === 0) Screens.refresh();
    } else {
      // Title screen: slowly rotating empty sky
      Sky.update(dt, this.camera, this.scene);
    }
    this.renderer.render(this.scene, this.camera);
  }
};
export function startVoxelcraft(root) {
  Events.markBaseline();
  try { Game.init(); Touch.init(root); Cloud.init(); Diagnostics.init(root); Save.loadFromLocation(); }
  catch (e) { console.error(e); root.insertAdjacentHTML('beforeend', '<pre style="color:#f88;position:absolute;top:0;left:0;z-index:99;background:#000;padding:8px">Startup error: ' + e.message + '\n' + e.stack + '</pre>'); }
  listen(window, 'beforeunload', () => { if (Game.running && Game.ready) Save.saveSync(); });
  return { destroy: () => Game.destroy() };
}


// STUB INDEX — features intentionally left for later iteration
// STUB: Nether dimension (portal activation, netherrack/lava/glowstone terrain) — world has a single dimension.
// STUB: The End (end portal, obsidian pillars, Ender Dragon boss).
// STUB: Villages, mineshafts, strongholds (hook: Terrain.decorateChunk).
// STUB: Villagers + trading UI.
// STUB: Enchanting table, brewing stand, potions/effects.
// STUB: Redstone repeaters, pistons, buttons, pressure plates, comparators (Redstone.updateConsumer).
// STUB: Wall-torch tilt rendering (wall torches render as offset upright boxes).
// STUB: Resource-pack entity textures for mobs (Mobs.buildModel uses procedural colours).
// STUB: Dyes / coloured wool crafting (only white wool is craftable; colours drop from sheep).
// STUB: Throwable snowballs and eggs; chickens laying eggs.
// STUB: Carrots/potatoes/melons/pumpkin stems as crops (items exist as food only).
// STUB: Armour and XP.
// STUB: Audio — no sound hooks are wired; call sites for break/place/hurt would go in Interaction/Player.
