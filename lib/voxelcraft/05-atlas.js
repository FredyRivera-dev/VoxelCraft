import * as THREE from 'three';
import JSZip from 'jszip';
import { Events, FACE_NY, FACE_PX, FACE_PY, FACE_PZ, floor } from './01-utilities.js';
import { Blocks, Items, WOOL_NAMES, texFaces } from './02-registry.js';
import { ProcTex } from './04-procedural-textures.js';

// TEXTURE ATLAS + RESOURCE PACK LOADER + INVENTORY ICONS
// All block and item textures live in one atlas (NearestFilter, no mipmaps).
// Tile indices are assigned once from texture *names*, so loading a resource
// pack only redraws the atlas canvas — chunk meshes stay valid.
export const TINTS = { grass: '#79c05a', foliage: '#59ae30', birch: '#80a755', spruce: '#619961', water: '#3f76e4' };

export const Atlas = {
  names: [], indexOf: new Map(),
  tileRes: 16, tilesPerRow: 1, size: 16,
  canvas: null, texture: null,
  packImages: new Map(),       // texture name -> ImageBitmap/Image from the loaded pack
  avgColor: null,              // Float32Array(n*3): average colour per tile (particles)
  iconCache: new Map(),

  register(name) {
    if (!this.indexOf.has(name)) { this.indexOf.set(name, this.names.length); this.names.push(name); }
    return this.indexOf.get(name);
  },
  index(name) { const i = this.indexOf.get(name); return i === undefined ? this.indexOf.get('missing') : i; },

  // (Re)draw the atlas from pack images, falling back to procedural tiles.
  build() {
    // Pick the tile resolution from the pack (mode of image widths, capped at 128).
    let res = 16;
    if (this.packImages.size) {
      const hist = new Map();
      for (const img of this.packImages.values()) { const w = Math.min(img.width, 128); hist.set(w, (hist.get(w) || 0) + 1); }
      let best = 0; for (const [w, n] of hist) if (n > best) { best = n; res = w; }
    }
    this.tileRes = res;
    this.tilesPerRow = Math.ceil(Math.sqrt(this.names.length));
    this.size = this.tilesPerRow * res;
    const cv = this.canvas || document.createElement('canvas');
    cv.width = cv.height = this.size;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, cv.width, cv.height);
    this.avgColor = new Float32Array(this.names.length * 3);
    let missing = 0;
    for (let i = 0; i < this.names.length; i++) {
      const name = this.names[i];
      let src = this.packImages.get(name) || ProcTex.get(name);
      if (!src) { src = ProcTex.get('missing'); missing++; }
      const sw = src.width, sh = src.height;
      // Animated textures are vertical strips of square frames: use the first frame.
      const frame = (sh > sw && sh % sw === 0) ? sw : sh;
      const tx = (i % this.tilesPerRow) * res, ty = floor(i / this.tilesPerRow) * res;
      ctx.drawImage(src, 0, 0, sw, frame, tx, ty, res, res);
      // average colour (used for break particles and ambient tints)
      const data = ctx.getImageData(tx, ty, res, res).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let p = 0; p < data.length; p += 4) if (data[p + 3] > 0) { r += data[p]; g += data[p + 1]; b += data[p + 2]; n++; }
      if (n) { this.avgColor[i * 3] = r / n / 255; this.avgColor[i * 3 + 1] = g / n / 255; this.avgColor[i * 3 + 2] = b / n / 255; }
    }
    this.canvas = cv;
    if (!this.texture) {
      this.texture = new THREE.CanvasTexture(cv);
      this.texture.magFilter = THREE.NearestFilter;
      this.texture.minFilter = THREE.NearestFilter;
      this.texture.generateMipmaps = false;
      this.texture.flipY = false; // v=0 is the top row of the canvas (see mesher UV conventions)
    }
    this.texture.needsUpdate = true;
    this.iconCache.clear();
    Events.emit('atlasRebuilt');
    if (missing) console.warn('Atlas: ' + missing + ' textures had no generator and use the missing texture');
  },

  // Draw one atlas tile into a context at (dx,dy,dw,dh), optionally tinted.
  drawTile(ctx, index, dx, dy, dw, dh, tint) {
    const res = this.tileRes, sx = (index % this.tilesPerRow) * res, sy = floor(index / this.tilesPerRow) * res;
    if (!tint) { ctx.drawImage(this.canvas, sx, sy, res, res, dx, dy, dw, dh); return; }
    const t = Atlas._tmp || (Atlas._tmp = document.createElement('canvas'));
    t.width = t.height = res;
    const tc = t.getContext('2d');
    tc.clearRect(0, 0, res, res);
    tc.globalCompositeOperation = 'source-over';
    tc.drawImage(this.canvas, sx, sy, res, res, 0, 0, res, res);
    tc.globalCompositeOperation = 'multiply'; tc.fillStyle = tint; tc.fillRect(0, 0, res, res);
    tc.globalCompositeOperation = 'destination-in'; tc.drawImage(this.canvas, sx, sy, res, res, 0, 0, res, res);
    ctx.drawImage(t, 0, 0, res, res, dx, dy, dw, dh);
  },

  // Inventory icon as a data URL (isometric cube for cube blocks, flat sprite otherwise).
  getIcon(itemName) {
    if (this.iconCache.has(itemName)) return this.iconCache.get(itemName);
    const item = Items.get(itemName);
    const cv = document.createElement('canvas'); cv.width = cv.height = 48;
    const ctx = cv.getContext('2d'); ctx.imageSmoothingEnabled = false;
    const block = item && item.block !== null ? Blocks.byId[item.block] : null;
    if (block && block.icon === 'cube') {
      const tiles = Blocks.tilesFor(block, 0);
      const tintTop = tintColor(block, FACE_PY), tintSide = tintColor(block, FACE_PZ);
      ctx.setTransform(16, -8, 16, 8, 8, 14); this.drawTile(ctx, tiles[FACE_PY], 0, 0, 1, 1, tintTop);
      ctx.setTransform(16, 8, 0, 20, 8, 14); this.drawTile(ctx, tiles[FACE_PZ], 0, 0, 1, 1, tintSide);
      ctx.setTransform(16, -8, 0, 20, 24, 22); this.drawTile(ctx, tiles[FACE_PX], 0, 0, 1, 1, tintSide);
      // shade the two side faces
      ctx.globalCompositeOperation = 'multiply';
      ctx.setTransform(16, 8, 0, 20, 8, 14); ctx.fillStyle = 'rgb(200,200,200)'; ctx.fillRect(0, 0, 1, 1);
      ctx.setTransform(16, -8, 0, 20, 24, 22); ctx.fillStyle = 'rgb(150,150,150)'; ctx.fillRect(0, 0, 1, 1);
      ctx.globalCompositeOperation = 'source-over';
      ctx.setTransform(1, 0, 0, 1, 0, 0);
    } else {
      const texName = item ? item.tex : 'missing';
      const idx = this.index(block && !block.itemTex ? texFaces(block.tex)[0] : texName);
      const tint = block ? tintColor(block, FACE_PZ) : null;
      this.drawTile(ctx, idx, 4, 4, 40, 40, tint);
    }
    const url = cv.toDataURL();
    this.iconCache.set(itemName, url);
    return url;
  }
};
// Tint colour (CSS) used by icons; the mesher uses biome-aware variants of the same table.
function tintColor(block, face) {
  const t = block.tint;
  if (!t) return null;
  if (typeof t === 'string') return TINTS[t] || null;
  if (face === FACE_PY && t.top) return TINTS[t.top] || null;
  if (face !== FACE_PY && face !== FACE_NY && t.side) return TINTS[t.side] || null;
  return null;
}


// Legacy (1.12 and older) texture names mapped onto modern names.
const TEX_ALIASES = {
  grass_top: 'grass_block_top', grass_side: 'grass_block_side', grass_side_snowed: 'grass_block_snow',
  log_oak: 'oak_log', log_oak_top: 'oak_log_top', log_birch: 'birch_log', log_birch_top: 'birch_log_top', log_spruce: 'spruce_log', log_spruce_top: 'spruce_log_top',
  planks_oak: 'oak_planks', planks_birch: 'birch_planks', planks_spruce: 'spruce_planks',
  leaves_oak: 'oak_leaves', leaves_birch: 'birch_leaves', leaves_spruce: 'spruce_leaves',
  sapling_oak: 'oak_sapling', sapling_birch: 'birch_sapling', sapling_spruce: 'spruce_sapling',
  stone_granite: 'granite', stone_diorite: 'diorite', stone_andesite: 'andesite', stonebrick: 'stone_bricks', cobblestone_mossy: 'mossy_cobblestone',
  tallgrass: 'short_grass', grass: 'short_grass', flower_dandelion: 'dandelion', flower_rose: 'poppy', flower_oxeye_daisy: 'oxeye_daisy',
  pumpkin_face_off: 'pumpkin_side', pumpkin_face_on: 'jack_o_lantern', furnace_front_off: 'furnace_front', mob_spawner: 'spawner', fire_layer_0: 'fire_0',
  grass_path_top: 'dirt_path_top', grass_path_side: 'dirt_path_side', door_wood_upper: 'oak_door_top', door_wood_lower: 'oak_door_bottom', door_wood: 'oak_door',
  seeds_wheat: 'wheat_seeds', dye_powder_blue: 'lapis_lazuli', porkchop_raw: 'porkchop', porkchop_cooked: 'cooked_porkchop', beef_raw: 'beef', beef_cooked: 'cooked_beef',
  chicken_raw: 'chicken', chicken_cooked: 'cooked_chicken', mutton_raw: 'mutton', mutton_cooked: 'cooked_mutton', bucket_empty: 'bucket', bucket_water: 'water_bucket', bucket_lava: 'lava_bucket',
  redstone_torch_on: 'redstone_torch', redstone_lamp_off: 'redstone_lamp', melon: 'melon_slice', apple_red: 'apple', snowball: 'snowball', string: 'string', redstone_dust: 'redstone'
};
for (const c of WOOL_NAMES) TEX_ALIASES['wool_colored_' + c.replace('light_', 'silver_').replace('silver_gray', 'silver')] = c + '_wool';
for (const k of ['pickaxe', 'axe', 'shovel', 'hoe', 'sword']) { TEX_ALIASES['wood_' + k] = 'wooden_' + k; TEX_ALIASES['gold_' + k] = 'golden_' + k; }
for (let i = 0; i < 8; i++) TEX_ALIASES['wheat_stage_' + i] = 'wheat_stage' + i;

export const ResourcePack = {
  loaded: false, name: '', count: 0, total: 0,
  async load(file) {
    const zip = await JSZip.loadAsync(file);
    const wanted = new Set(Atlas.names);
    const found = new Map();
    const re = /(^|\/)assets\/minecraft\/textures\/(block|blocks|item|items)\/([a-z0-9_\-]+)\.png$/;
    zip.forEach((path, entry) => {
      if (entry.dir) return;
      const lower = path.toLowerCase();
      // Ignore OptiFine / MCPatcher extensions (CTM, CIT, emissive, random mobs) and metadata files.
      if (lower.includes('optifine/') || lower.includes('mcpatcher/') || lower.includes('/ctm/') || lower.endsWith('.mcmeta') || lower.endsWith('.properties')) return;
      const m = lower.match(re); if (!m) return;
      let name = m[3];
      if (TEX_ALIASES[name]) name = TEX_ALIASES[name];
      if (!wanted.has(name)) return;
      const isItemFolder = m[2].startsWith('item');
      const it = Items.byName[name];
      const wantsItemFolder = !!(it && it.type !== 'block');
      // Root-level assets beat version overlay folders (components_1.21/assets/...), and the matching folder type beats the other.
      const prio = (lower.startsWith('assets/') ? 4 : 0) + ((isItemFolder === wantsItemFolder) ? 2 : 1);
      const prev = found.get(name);
      if (!prev || prev.prio < prio) found.set(name, { entry, prio });
    });
    const images = new Map();
    await Promise.all([...found].map(async ([name, { entry }]) => {
      try { const blob = await entry.async('blob'); images.set(name, await blobToImage(blob)); }
      catch (e) { console.warn('Resource pack: could not decode ' + name, e); }
    }));
    Atlas.packImages = images;
    Atlas.build();
    this.loaded = true; this.name = file.name; this.count = images.size; this.total = wanted.size;
    return { count: images.size, total: wanted.size };
  },
  unload() { Atlas.packImages = new Map(); Atlas.build(); this.loaded = false; this.name = ''; this.count = 0; }
};
function blobToImage(blob) {
  if (window.createImageBitmap) return createImageBitmap(blob, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' }).catch(() => createImageBitmap(blob));
  return new Promise((res, rej) => { const url = URL.createObjectURL(blob); const img = new Image(); img.onload = () => { URL.revokeObjectURL(url); res(img); }; img.onerror = rej; img.src = url; });
}
