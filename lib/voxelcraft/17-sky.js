import * as THREE from 'three';
import { DAY_LENGTH, TICK_RATE, floor, hexToRgb, mixColor, rng, smoothstep } from './01-utilities.js';
import { B } from './02-registry.js';
import { world } from './06-world.js';
import { BIO_DESERT, BIO_MOUNTAINS, BIO_SNOWY, BIO_TAIGA } from './07-terrain.js';
import { Mesher } from './09-meshing.js';
import { ChunkManager } from './10-chunk-manager.js';
import { player } from './11-player.js';
import { Particles } from './14-entities.js';
import { HUD } from './18-hud-persistence.js';
import { Game } from './19-game.js';

// SKY, DAY/NIGHT CYCLE, WEATHER
// A gradient dome follows the camera; sun and moon orbit on a pivot; stars
// fade in at night. Sky brightness drives the chunk shader's sky-light term.
export const Sky = {
  time: 1000, dayFactor: 1, skyBright: 1, group: null, dome: null, pivot: null, stars: null, day: 0,
  colors: { dayTop: hexToRgb('#78a7ff'), dayHor: hexToRgb('#c4dcff'), nightTop: hexToRgb('#02040c'), nightHor: hexToRgb('#0a1030'), sunset: hexToRgb('#ff8c3a') },
  fogColor: new THREE.Color(),
  init(scene) {
    this.group = new THREE.Group(); scene.add(this.group);
    const mat = new THREE.ShaderMaterial({
      uniforms: { top: { value: new THREE.Color() }, hor: { value: new THREE.Color() } }, side: THREE.BackSide, depthWrite: false, depthTest: false,
      vertexShader: 'varying vec3 vP; void main(){ vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 hor; varying vec3 vP; void main(){ float h = normalize(vP).y; float t = smoothstep(-0.05, 0.45, h); gl_FragColor = vec4(mix(hor, top, t), 1.0); }'
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(150, 24, 12), mat); this.dome.renderOrder = -10; this.dome.frustumCulled = false; this.group.add(this.dome);
    this.pivot = new THREE.Group(); this.group.add(this.pivot);
    const disc = (color, size, y) => { const cv = document.createElement('canvas'); cv.width = cv.height = 8; const ctx = cv.getContext('2d'); ctx.fillStyle = color; ctx.fillRect(0, 0, 8, 8); ctx.fillStyle = 'rgba(255,255,255,0.35)'; ctx.fillRect(1, 1, 3, 3); const tex = new THREE.CanvasTexture(cv); tex.magFilter = tex.minFilter = THREE.NearestFilter; const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), new THREE.MeshBasicMaterial({ map: tex, depthWrite: false, depthTest: true, transparent: true, fog: false })); m.position.y = y; m.rotation.x = y > 0 ? Math.PI / 2 : -Math.PI / 2; m.renderOrder = -9; m.frustumCulled = false; this.pivot.add(m); return m; };
    this.sun = disc('#ffe8a0', 22, 120); this.moon = disc('#d8dce8', 16, -120);
    const n = 700, pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const th = rng.next() * Math.PI * 2, ph = Math.acos(rng.next() * 2 - 1), r = 140; pos[i * 3] = r * Math.sin(ph) * Math.cos(th); pos[i * 3 + 1] = r * Math.cos(ph); pos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th); }
    const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xffffff, size: 1.2, sizeAttenuation: false, transparent: true, opacity: 0, depthWrite: false, depthTest: true, fog: false }));
    this.stars.renderOrder = -9; this.stars.frustumCulled = false; this.pivot.add(this.stars);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 0.95));
    const dl = new THREE.DirectionalLight(0xffffff, 0.45); dl.position.set(0.4, 1, 0.6); scene.add(dl);
    scene.fog = new THREE.Fog(0x000000, 10, 100);
  },
  update(dt, camera, scene) {
    if (Game.running && !Game.paused) this.time += dt * TICK_RATE;
    if (this.time >= DAY_LENGTH) { this.time -= DAY_LENGTH; this.day++; }
    const t01 = this.time / DAY_LENGTH;
    const theta = t01 * Math.PI * 2 - Math.PI / 2; // 0 at noon
    const alt = Math.cos(theta);
    this.dayFactor = smoothstep(-0.12, 0.25, alt);
    const rain = Weather.amount;
    this.skyBright = (0.2 + 0.8 * this.dayFactor) * (1 - 0.35 * rain); // 0.2 = moonlight floor
    // Colours
    const c = this.colors, sunset = Math.max(0, 1 - Math.abs(alt) / 0.22) * 0.85;
    let top = mixColor(c.nightTop, c.dayTop, this.dayFactor), hor = mixColor(c.nightHor, c.dayHor, this.dayFactor);
    hor = mixColor(hor, c.sunset, sunset);
    if (rain) { top = mixColor(top, [0.35, 0.38, 0.45], rain * 0.8); hor = mixColor(hor, [0.5, 0.52, 0.58], rain * 0.8); }
    this.dome.material.uniforms.top.value.setRGB(top[0], top[1], top[2]);
    this.dome.material.uniforms.hor.value.setRGB(hor[0], hor[1], hor[2]);
    this.pivot.rotation.z = theta;
    this.stars.material.opacity = (1 - this.dayFactor) * (1 - rain);
    this.sun.material.opacity = 1 - rain * 0.8; this.sun.material.transparent = true;
    this.group.position.copy(camera.position);
    // Fog: distance based, short and blue underwater
    const far = ChunkManager.renderDistance * 16;
    if (player.headInWater) { this.fogColor.setRGB(0.1 * this.skyBright + 0.02, 0.25 * this.skyBright + 0.03, 0.6 * this.skyBright + 0.05); scene.fog.near = 2; scene.fog.far = 14; }
    else if (world.getBlock(floor(player.x), floor(player.y + player.eyeHeight), floor(player.z)) === B.lava) { this.fogColor.setRGB(0.8, 0.3, 0.05); scene.fog.near = 0.5; scene.fog.far = 3; }
    else { this.fogColor.setRGB(hor[0], hor[1], hor[2]); scene.fog.near = far * 0.55; scene.fog.far = far * 0.98; }
    scene.fog.color.copy(this.fogColor);
    Game.renderer.setClearColor(this.fogColor);
    Mesher.setSkyBrightness(this.skyBright);
  },
  clockString() { const h = floor(((this.time + 6000) % DAY_LENGTH) / 1000), m = floor((((this.time + 6000) % 1000) / 1000) * 60); return `Day ${this.day + 1}, ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`; }
};

export const Weather = {
  raining: false, amount: 0, timer: 6000, points: null, pos: null, N: 1400, snowMode: false,
  init(scene) {
    this.pos = new Float32Array(this.N * 3);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    this.rainMat = new THREE.PointsMaterial({ color: 0x9db4ff, size: 0.08, transparent: true, opacity: 0.7, sizeAttenuation: true });
    this.snowMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.14, transparent: true, opacity: 0.9, sizeAttenuation: true });
    this.points = new THREE.Points(g, this.rainMat); this.points.visible = false; this.points.frustumCulled = false; scene.add(this.points);
    for (let i = 0; i < this.N; i++) this.reset(i, true);
  },
  reset(i, anywhere) { this.pos[i * 3] = player.x + (rng.next() - 0.5) * 28; this.pos[i * 3 + 1] = player.y + (anywhere ? rng.next() * 20 - 4 : 14 + rng.next() * 6); this.pos[i * 3 + 2] = player.z + (rng.next() - 0.5) * 28; },
  toggle() { this.raining = !this.raining; this.timer = 4000 + rng.int(8000); HUD.message(this.raining ? 'Rain starts' : 'Rain stops'); },
  tick() { if (--this.timer <= 0) { this.raining = !this.raining; this.timer = this.raining ? 2000 + rng.int(5000) : 8000 + rng.int(16000); } },
  update(dt) {
    const bio = world.getBiome(floor(player.x), floor(player.z));
    const canRain = bio !== BIO_DESERT;
    const target = this.raining && canRain ? 1 : 0;
    this.amount += (target - this.amount) * Math.min(1, dt * 0.5);
    this.snowMode = bio === BIO_SNOWY || (bio === BIO_MOUNTAINS && player.y > 90) || bio === BIO_TAIGA && player.y > 80;
    this.points.material = this.snowMode ? this.snowMat : this.rainMat;
    this.points.visible = this.amount > 0.05;
    if (!this.points.visible) return;
    const speed = this.snowMode ? 3 : 22, p = this.pos;
    const n = floor(this.N * this.amount);
    for (let i = 0; i < n; i++) {
      p[i * 3 + 1] -= speed * dt * (0.8 + (i % 5) * 0.1);
      if (this.snowMode) p[i * 3] += Math.sin(p[i * 3 + 1] + i) * dt * 0.5;
      const gx = floor(p[i * 3]), gz = floor(p[i * 3 + 2]);
      if (p[i * 3 + 1] < world.getHeight(gx, gz) || p[i * 3 + 1] < player.y - 10 || Math.abs(p[i * 3] - player.x) > 16 || Math.abs(p[i * 3 + 2] - player.z) > 16) {
        if (rng.chance(0.15) && world.getBlock(gx, floor(p[i * 3 + 1]), gz) === B.water) Particles.splash(p[i * 3], p[i * 3 + 1] + 0.9, p[i * 3 + 2], 1);
        this.reset(i, false);
      }
    }
    for (let i = n; i < this.N; i++) p[i * 3 + 1] = -100;
    this.points.geometry.attributes.position.needsUpdate = true;
  }
};
