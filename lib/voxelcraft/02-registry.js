import { FACE_NX, FACE_NZ, FACE_PX, FACE_PZ, rng } from './01-utilities.js';

// BLOCK REGISTRY + ITEM REGISTRY
// Every block is described declaratively. Behaviour hooks (onUse, onRandomTick,
// onNeighborChange, ...) are attached later by the simulation systems so this
// section stays a pure data table. Texture names follow vanilla filenames in
// assets/minecraft/textures/block/ so resource packs map 1:1.

// Face index order everywhere: 0:+x(east) 1:-x(west) 2:+y(top) 3:-y(bottom) 4:+z(south) 5:-z(north)
const FACING_FACE = [FACE_PZ, FACE_NX, FACE_NZ, FACE_PX]; // facing meta 0..3 -> which face shows the "front" texture
export const WOOL_COLORS = {
  white: '#f9fffe', orange: '#f9801d', magenta: '#c74ebd', light_blue: '#3ab3da', yellow: '#fed83d', lime: '#80c71f',
  pink: '#f38baa', gray: '#474f52', light_gray: '#9d9d97', cyan: '#169c9c', purple: '#8932b8', blue: '#3c44aa',
  brown: '#835432', green: '#5e7c16', red: '#b02e26', black: '#1d1d21'
};
export const WOOL_NAMES = Object.keys(WOOL_COLORS);

// Convert a texture spec into 6 face texture names (see face order above).
export function texFaces(tex) {
  if (typeof tex === 'string') return [tex, tex, tex, tex, tex, tex];
  const all = tex.all, side = tex.side || all;
  return [
    tex.px || side, tex.nx || side,
    tex.top || tex.py || all, tex.bottom || tex.ny || tex.top || all,
    tex.pz || tex.front || side, tex.nz || side
  ];
}

export const Blocks = {
  byId: [], byName: {}, textureNames: new Set(),
  define(name, o = {}) {
    const id = this.byId.length;
    if (id > 255) throw new Error('Too many blocks for Uint8Array storage');
    const model = o.model || 'cube';
    const transparent = !!o.transparent;
    const b = {
      id, name, displayName: o.displayName || prettify(name),
      tex: o.tex || name,
      model,
      hardness: o.hardness === undefined ? 1 : o.hardness,     // seconds to mine by hand (base). -1 = unbreakable
      tool: o.tool || null,                                     // preferred tool kind
      tier: o.tier || 0,                                        // minimum tool level to harvest when requiresTool
      requiresTool: !!o.requiresTool,
      solid: o.solid === undefined ? (model === 'cube' || model === 'box' || model === 'door') : o.solid,
      transparent,
      cullSame: o.cullSame === undefined ? true : o.cullSame,   // hide faces between two blocks of the same id
      opaque: o.opaque === undefined ? (model === 'cube' && !transparent) : o.opaque, // blocks light + hides neighbours' faces
      opacity: o.opacity || 0,                                  // light attenuation when not opaque
      light: o.light || 0,                                      // emitted light 0..15
      tint: o.tint || null,                                     // 'grass' | 'foliage' | 'water' | 'birch' | 'spruce' | {top:...}
      drops: o.drops,                                           // undefined=self, string=item, fn(rand, meta, heldItem)=>[{item,count}]
      replaceable: !!o.replaceable,                             // placing a block into it overwrites it
      flammable: o.flammable || 0,                              // fire spread chance weight
      box: o.box || null,                                       // [x0,y0,z0,x1,y1,z1] in 1/16 units for 'box'/'layer' models
      variants: o.variants || null,                             // fn(meta) -> tex spec override
      facing: !!o.facing,                                       // stores a horizontal facing in meta bits 0-1
      liquid: !!o.liquid, climbable: !!o.climbable, gravity: !!o.gravity,
      damage: o.damage || 0,                                    // contact damage (cactus, fire, lava)
      needsSupport: o.needsSupport || null,                     // 'below' | 'wall' | 'farmland' | 'any'
      interactive: o.interactive || null,                       // screen/behaviour opened on right click
      tileEntity: !!o.tileEntity,
      noItem: !!o.noItem,
      icon: o.icon || (model === 'cube' || model === 'box' ? 'cube' : 'flat'),
      itemTex: o.itemTex || null,                               // explicit inventory sprite texture
      extraTex: o.extraTex || [],                               // additional textures this block draws (animated stages etc.)
      tiles: null, variantTiles: null, facingTiles: null,       // resolved atlas indices (filled by resolveTiles)
      // behaviour hooks (attached by later systems)
      onUse: null, onRandomTick: null, onNeighborChange: null, onPlace: null, onBreak: null, onEntityInside: null
    };
    this.byId[id] = b; this.byName[name] = b;
    if (model !== 'none') for (const t of texFaces(b.tex)) this.textureNames.add(t);
    for (const t of b.extraTex) this.textureNames.add(t);
    if (b.variants) for (let m = 0; m < 16; m++) { const v = b.variants(m); if (v) for (const t of texFaces(v)) this.textureNames.add(t); }
    if (b.itemTex) this.textureNames.add(b.itemTex);
    return b;
  },
  get(name) { const b = this.byName[name]; if (!b) throw new Error('Unknown block ' + name); return b; },
  // Resolve texture names into atlas tile indices once the atlas knows all names.
  resolveTiles(atlas) {
    for (const b of this.byId) {
      const base = texFaces(b.tex).map(n => atlas.index(n));
      b.tiles = base;
      if (b.variants) {
        b.variantTiles = [];
        for (let m = 0; m < 16; m++) { const v = b.variants(m); b.variantTiles[m] = v ? texFaces(v).map(n => atlas.index(n)) : null; }
      }
      if (b.facing && typeof b.tex === 'object' && b.tex.front) {
        b.facingTiles = [];
        for (let m = 0; m < 4; m++) {
          const t = base.slice();
          const side = atlas.index(b.tex.side || b.tex.all);
          t[FACE_PX] = side; t[FACE_NX] = side; t[FACE_PZ] = side; t[FACE_NZ] = side;
          t[FACING_FACE[m]] = atlas.index(b.tex.front);
          b.facingTiles[m] = t;
        }
      }
    }
  },
  // Atlas indices of the 6 faces for a block with the given meta
  tilesFor(b, meta) {
    if (b.facingTiles) return b.facingTiles[meta & 3];
    if (b.variantTiles) { const v = b.variantTiles[meta & 15]; if (v) return v; }
    return b.tiles;
  }
};
export function prettify(name) { return name.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join(' '); }

// Shorthand: B.stone -> id. Filled after all definitions.
export const B = {};


const dropNothing = () => [];
const dropCount = (item, min, max) => (r) => { const c = r.irange(min, max); return c > 0 ? [{ item, count: c }] : []; };
const dropChance = (item, p, fallback) => (r) => r.chance(p) ? [{ item, count: 1 }] : (fallback ? [{ item: fallback, count: 1 }] : []);
const leafDrops = (sapling) => (r, meta, held) => {
  if (held && (held.name === 'shears')) return [{ item: null, count: 1, self: true }];
  const out = [];
  if (r.chance(0.05)) out.push({ item: sapling, count: 1 });
  if (sapling === 'oak_sapling' && r.chance(0.005)) out.push({ item: 'apple', count: 1 });
  if (r.chance(0.02)) out.push({ item: 'stick', count: 1 });
  return out;
};


Blocks.define('air', { model: 'none', solid: false, transparent: true, replaceable: true, hardness: 0, noItem: true, cullSame: false, opaque: false });
Blocks.define('stone', { hardness: 1.5, tool: 'pickaxe', tier: 1, requiresTool: true, drops: 'cobblestone' });
Blocks.define('granite', { hardness: 1.5, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('diorite', { hardness: 1.5, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('andesite', { hardness: 1.5, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('grass_block', {
  tex: { top: 'grass_block_top', side: 'grass_block_side', bottom: 'dirt' }, tint: { top: 'grass' },
  hardness: 0.6, tool: 'shovel', drops: 'dirt',
  variants: (m) => m === 1 ? { top: 'snow', side: 'grass_block_snow', bottom: 'dirt' } : null
});
Blocks.define('dirt', { hardness: 0.5, tool: 'shovel' });
Blocks.define('cobblestone', { hardness: 2, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('mossy_cobblestone', { hardness: 2, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('stone_bricks', { hardness: 1.5, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('sand', { hardness: 0.5, tool: 'shovel', gravity: true });
Blocks.define('gravel', { hardness: 0.6, tool: 'shovel', gravity: true, drops: dropChance('flint', 0.1, 'gravel') });
Blocks.define('sandstone', { tex: { top: 'sandstone_top', bottom: 'sandstone_bottom', side: 'sandstone' }, hardness: 0.8, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('bedrock', { hardness: -1, noItem: false });
for (const w of ['oak', 'birch', 'spruce']) {
  Blocks.define(w + '_log', { tex: { top: w + '_log_top', side: w + '_log' }, hardness: 2, tool: 'axe', flammable: 5 });
  Blocks.define(w + '_planks', { hardness: 2, tool: 'axe', flammable: 20 });
  Blocks.define(w + '_leaves', { hardness: 0.2, tool: 'shears', transparent: true, opacity: 1, tint: w === 'oak' ? 'foliage' : w, flammable: 60, drops: leafDrops(w + '_sapling') });
  Blocks.define(w + '_sapling', { model: 'cross', solid: false, transparent: true, hardness: 0, needsSupport: 'below', flammable: 30, icon: 'flat' });
}
Blocks.define('glass', { hardness: 0.3, transparent: true, drops: dropNothing });
Blocks.define('water', { model: 'liquid', liquid: true, solid: false, transparent: true, opacity: 2, tint: 'water', replaceable: true, hardness: 100, noItem: true, tex: 'water_still' });
Blocks.define('lava', { model: 'liquid', liquid: true, solid: false, transparent: true, light: 15, replaceable: true, hardness: 100, noItem: true, tex: 'lava_still', damage: 4 });
Blocks.define('coal_ore', { hardness: 3, tool: 'pickaxe', tier: 1, requiresTool: true, drops: 'coal' });
Blocks.define('iron_ore', { hardness: 3, tool: 'pickaxe', tier: 2, requiresTool: true });
Blocks.define('gold_ore', { hardness: 3, tool: 'pickaxe', tier: 3, requiresTool: true });
Blocks.define('redstone_ore', { hardness: 3, tool: 'pickaxe', tier: 3, requiresTool: true, drops: dropCount('redstone', 4, 5) });
Blocks.define('lapis_ore', { hardness: 3, tool: 'pickaxe', tier: 2, requiresTool: true, drops: dropCount('lapis_lazuli', 4, 8) });
Blocks.define('diamond_ore', { hardness: 3, tool: 'pickaxe', tier: 3, requiresTool: true, drops: 'diamond' });
Blocks.define('emerald_ore', { hardness: 3, tool: 'pickaxe', tier: 3, requiresTool: true, drops: 'emerald' });
Blocks.define('coal_block', { hardness: 5, tool: 'pickaxe', tier: 1, requiresTool: true, flammable: 5 });
Blocks.define('iron_block', { hardness: 5, tool: 'pickaxe', tier: 2, requiresTool: true });
Blocks.define('gold_block', { hardness: 3, tool: 'pickaxe', tier: 3, requiresTool: true });
Blocks.define('diamond_block', { hardness: 5, tool: 'pickaxe', tier: 3, requiresTool: true });
Blocks.define('lapis_block', { hardness: 3, tool: 'pickaxe', tier: 2, requiresTool: true });
Blocks.define('redstone_block', { hardness: 5, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('emerald_block', { hardness: 5, tool: 'pickaxe', tier: 3, requiresTool: true });
Blocks.define('crafting_table', { tex: { top: 'crafting_table_top', bottom: 'oak_planks', side: 'crafting_table_side', front: 'crafting_table_front' }, hardness: 2.5, tool: 'axe', flammable: 20, interactive: 'crafting', facing: true });
Blocks.define('furnace', { tex: { top: 'furnace_top', bottom: 'furnace_top', side: 'furnace_side', front: 'furnace_front' }, hardness: 3.5, tool: 'pickaxe', tier: 1, requiresTool: true, interactive: 'furnace', tileEntity: true, facing: true });
Blocks.define('furnace_lit', { tex: { top: 'furnace_top', bottom: 'furnace_top', side: 'furnace_side', front: 'furnace_front_on' }, hardness: 3.5, tool: 'pickaxe', tier: 1, requiresTool: true, interactive: 'furnace', tileEntity: true, facing: true, light: 13, drops: 'furnace', noItem: true });
Blocks.define('chest', { model: 'box', box: [1, 0, 1, 15, 14, 15], tex: { top: 'chest_top', bottom: 'chest_top', side: 'chest_side', front: 'chest_front' }, hardness: 2.5, tool: 'axe', flammable: 20, interactive: 'chest', tileEntity: true, facing: true, transparent: true, opaque: false, cullSame: false });
Blocks.define('torch', { model: 'torch', solid: false, transparent: true, light: 14, hardness: 0, needsSupport: 'any', icon: 'flat' });
Blocks.define('ladder', { model: 'ladder', solid: false, transparent: true, hardness: 0.4, tool: 'axe', climbable: true, needsSupport: 'wall', flammable: 10, icon: 'flat' });
for (const c of WOOL_NAMES) Blocks.define(c + '_wool', { hardness: 0.8, tool: 'shears', flammable: 30 });
Blocks.define('glowstone', { hardness: 0.3, tool: 'pickaxe', light: 15, drops: dropCount('glowstone_dust', 2, 4) });
Blocks.define('obsidian', { hardness: 50, tool: 'pickaxe', tier: 4, requiresTool: true });
Blocks.define('tnt', { tex: { top: 'tnt_top', bottom: 'tnt_bottom', side: 'tnt_side' }, hardness: 0, flammable: 15, interactive: 'tnt' });
Blocks.define('bookshelf', { tex: { top: 'oak_planks', bottom: 'oak_planks', side: 'bookshelf' }, hardness: 1.5, tool: 'axe', flammable: 30, drops: dropCount('book', 3, 3) });
Blocks.define('farmland', { model: 'box', box: [0, 0, 0, 16, 15, 16], tex: { top: 'farmland', side: 'dirt', bottom: 'dirt' }, hardness: 0.6, tool: 'shovel', drops: 'dirt', transparent: true, opaque: false, cullSame: false,
  variants: (m) => m >= 1 ? { top: 'farmland_moist', side: 'dirt', bottom: 'dirt' } : null });
Blocks.define('dirt_path', { model: 'box', box: [0, 0, 0, 16, 15, 16], tex: { top: 'dirt_path_top', side: 'dirt_path_side', bottom: 'dirt' }, hardness: 0.65, tool: 'shovel', drops: 'dirt', transparent: true, opaque: false, cullSame: false });
Blocks.define('snow', { model: 'layer', box: [0, 0, 0, 16, 2, 16], solid: false, transparent: true, replaceable: true, hardness: 0.1, tool: 'shovel', drops: 'snowball', icon: 'cube', displayName: 'Snow Layer' });
Blocks.define('snow_block', { tex: 'snow', hardness: 0.2, tool: 'shovel', drops: dropCount('snowball', 4, 4) });
Blocks.define('ice', { hardness: 0.5, tool: 'pickaxe', transparent: true, opacity: 1, drops: dropNothing });
Blocks.define('cactus', { model: 'box', box: [1, 0, 1, 15, 16, 15], tex: { top: 'cactus_top', bottom: 'cactus_bottom', side: 'cactus_side' }, hardness: 0.4, transparent: true, opaque: false, cullSame: false, damage: 1, needsSupport: 'below' });
Blocks.define('dead_bush', { model: 'cross', solid: false, transparent: true, hardness: 0, replaceable: true, drops: dropCount('stick', 0, 2), needsSupport: 'below', icon: 'flat' });
Blocks.define('short_grass', { model: 'cross', solid: false, transparent: true, hardness: 0, replaceable: true, tint: 'grass', needsSupport: 'below', flammable: 60, icon: 'flat', displayName: 'Grass',
  drops: (r, m, held) => held && held.name === 'shears' ? [{ self: true, count: 1 }] : (r.chance(0.125) ? [{ item: 'wheat_seeds', count: 1 }] : []) });
Blocks.define('fern', { model: 'cross', solid: false, transparent: true, hardness: 0, replaceable: true, tint: 'grass', needsSupport: 'below', flammable: 60, icon: 'flat',
  drops: (r) => r.chance(0.125) ? [{ item: 'wheat_seeds', count: 1 }] : [] });
for (const f of ['dandelion', 'poppy', 'cornflower', 'oxeye_daisy']) Blocks.define(f, { model: 'cross', solid: false, transparent: true, hardness: 0, needsSupport: 'below', flammable: 60, icon: 'flat' });
Blocks.define('wheat', { model: 'crop', solid: false, transparent: true, hardness: 0, needsSupport: 'farmland', noItem: true, tex: 'wheat_stage7',
  extraTex: ['wheat_stage0', 'wheat_stage1', 'wheat_stage2', 'wheat_stage3', 'wheat_stage4', 'wheat_stage5', 'wheat_stage6', 'wheat_stage7'],
  drops: (r, meta) => meta >= 7 ? [{ item: 'wheat', count: 1 }, { item: 'wheat_seeds', count: r.irange(0, 3) }] : [{ item: 'wheat_seeds', count: 1 }] });
Blocks.define('pumpkin', { tex: { top: 'pumpkin_top', bottom: 'pumpkin_top', side: 'pumpkin_side' }, hardness: 1, tool: 'axe' });
Blocks.define('jack_o_lantern', { tex: { top: 'pumpkin_top', bottom: 'pumpkin_top', side: 'pumpkin_side', front: 'jack_o_lantern' }, hardness: 1, tool: 'axe', light: 15, facing: true });
Blocks.define('spawner', { hardness: 5, tool: 'pickaxe', tier: 1, requiresTool: true, transparent: true, cullSame: false, drops: dropNothing, tileEntity: true });
Blocks.define('fire', { model: 'fire', tex: 'fire_0', solid: false, transparent: true, light: 15, hardness: 0, replaceable: true, drops: dropNothing, noItem: true, damage: 1 });
Blocks.define('netherrack', { hardness: 0.4, tool: 'pickaxe', tier: 1, requiresTool: true });
Blocks.define('end_stone', { hardness: 3, tool: 'pickaxe', tier: 1, requiresTool: true });
// Redstone family (stretch feature, see Redstone system)
Blocks.define('redstone_wire', { model: 'wire', tex: 'redstone_dust_dot', extraTex: ['redstone_dust_line0'], solid: false, transparent: true, hardness: 0, drops: 'redstone', needsSupport: 'below', noItem: true, icon: 'flat' });
Blocks.define('redstone_torch', { model: 'torch', solid: false, transparent: true, light: 7, hardness: 0, needsSupport: 'any', icon: 'flat' });
Blocks.define('redstone_torch_off', { model: 'torch', solid: false, transparent: true, hardness: 0, needsSupport: 'any', drops: 'redstone_torch', noItem: true, icon: 'flat' });
Blocks.define('lever', { model: 'lever', tex: 'lever', extraTex: ['cobblestone'], solid: false, transparent: true, hardness: 0.5, needsSupport: 'below', icon: 'flat' });
Blocks.define('redstone_lamp', { hardness: 0.3 });
Blocks.define('redstone_lamp_on', { hardness: 0.3, light: 15, drops: 'redstone_lamp', noItem: true });
Blocks.define('oak_door', { model: 'door', tex: { all: 'oak_door_bottom', top: 'oak_door_top', bottom: 'oak_door_bottom' }, itemTex: 'oak_door', hardness: 3, tool: 'axe', transparent: true, opaque: false, cullSame: false, flammable: 20, icon: 'flat',
  drops: (r, meta) => (meta & 1) ? [] : [{ item: 'oak_door', count: 1 }] });
// Extra textures that are not a block face but must live in the atlas
for (let i = 0; i < 10; i++) Blocks.textureNames.add('destroy_stage_' + i);
Blocks.textureNames.add('missing');

for (const b of Blocks.byId) B[b.name] = b.id;
export const AIR = 0;

// Convenience block classification helpers
export const isLeaves = (id) => id === B.oak_leaves || id === B.birch_leaves || id === B.spruce_leaves;
export const isLog = (id) => id === B.oak_log || id === B.birch_log || id === B.spruce_log;
const isWaterId = (id) => id === B.water;
export const isLiquidId = (id) => id === B.water || id === B.lava;


// Tool tiers: level is the harvest level, speed the mining multiplier.
export const TOOL_TIERS = {
  wooden:  { level: 1, speed: 2,  durability: 59,   material: 'oak_planks' },
  stone:   { level: 2, speed: 4,  durability: 131,  material: 'cobblestone' },
  iron:    { level: 3, speed: 6,  durability: 250,  material: 'iron_ingot' },
  golden:  { level: 1, speed: 12, durability: 32,   material: 'gold_ingot' },
  diamond: { level: 4, speed: 8,  durability: 1561, material: 'diamond' }
};
const TOOL_DAMAGE = { // attack damage by tool kind and tier
  sword:   { wooden: 4, stone: 5, iron: 6, golden: 4, diamond: 7 },
  axe:     { wooden: 7, stone: 9, iron: 9, golden: 7, diamond: 9 },
  pickaxe: { wooden: 2, stone: 3, iron: 4, golden: 2, diamond: 5 },
  shovel:  { wooden: 2.5, stone: 3.5, iron: 4.5, golden: 2.5, diamond: 5.5 },
  hoe:     { wooden: 1, stone: 1, iron: 1, golden: 1, diamond: 1 }
};

export const Items = {
  byName: {}, list: [],
  define(name, o = {}) {
    const it = {
      name, displayName: o.displayName || prettify(name),
      tex: o.tex || name,               // texture name (item sprite, or block for block items)
      stack: o.stack || 64,
      type: o.type || 'material',       // block | tool | weapon | food | material
      block: o.block || null,           // block id for placeable items
      tool: o.tool || null,             // {kind, tier, level, speed, durability, damage}
      food: o.food || null,             // {hunger, saturation}
      onUse: o.onUse || null,           // custom right-click behaviour (buckets, flint&steel, seeds...)
      damage: o.damage || 1,            // melee attack damage
      creativeTab: o.creativeTab || 'misc'
    };
    this.byName[name] = it; this.list.push(it);
    if (it.type !== 'block') Blocks.textureNames.add(it.tex);
    return it;
  },
  get(name) { return this.byName[name] || null; }
};
// Every block that can be held becomes an item of the same name.
for (const b of Blocks.byId) if (!b.noItem) Items.define(b.name, { type: 'block', block: b.id, tex: b.itemTex || b.name, displayName: b.displayName, creativeTab: 'blocks' });

const mat = (n, o) => Items.define(n, Object.assign({ type: 'material', creativeTab: 'materials' }, o || {}));
mat('stick'); mat('coal'); mat('charcoal'); mat('iron_ingot'); mat('gold_ingot'); mat('diamond'); mat('emerald');
mat('redstone', { displayName: 'Redstone Dust' }); mat('lapis_lazuli'); mat('glowstone_dust'); mat('gunpowder'); mat('flint');
mat('string'); mat('feather'); mat('leather'); mat('bone'); mat('book'); mat('snowball', { stack: 16 }); mat('wheat'); mat('wheat_seeds');
mat('egg', { stack: 16 }); mat('paper'); mat('sugar');
const food = (n, hunger, sat, extra) => Items.define(n, Object.assign({ type: 'food', food: { hunger, saturation: sat }, creativeTab: 'food' }, extra || {}));
food('apple', 4, 2.4); food('bread', 5, 6); food('porkchop', 3, 1.8); food('cooked_porkchop', 8, 12.8); food('beef', 3, 1.8); food('cooked_beef', 8, 12.8);
food('chicken', 2, 1.2); food('cooked_chicken', 6, 7.2); food('mutton', 2, 1.2); food('cooked_mutton', 6, 9.6); food('rotten_flesh', 4, 0.8);
food('carrot', 3, 3.6); food('melon_slice', 2, 1.2);
for (const tier of Object.keys(TOOL_TIERS)) {
  const t = TOOL_TIERS[tier];
  for (const kind of ['pickaxe', 'axe', 'shovel', 'hoe', 'sword']) {
    Items.define(tier + '_' + kind, { type: kind === 'sword' ? 'weapon' : 'tool', stack: 1, creativeTab: 'tools',
      tool: { kind, tier, level: t.level, speed: t.speed, durability: t.durability }, damage: TOOL_DAMAGE[kind][tier] });
  }
}
Items.define('shears', { type: 'tool', stack: 1, tool: { kind: 'shears', tier: 'iron', level: 1, speed: 15, durability: 238 }, creativeTab: 'tools' });
Items.define('flint_and_steel', { type: 'tool', stack: 1, tool: { kind: 'igniter', tier: 'iron', level: 0, speed: 1, durability: 64 }, creativeTab: 'tools' });
Items.define('bucket', { type: 'tool', stack: 16, creativeTab: 'tools' });
Items.define('water_bucket', { type: 'tool', stack: 1, creativeTab: 'tools' });
Items.define('lava_bucket', { type: 'tool', stack: 1, creativeTab: 'tools' });
Items.define('bow', { type: 'weapon', stack: 1, tool: { kind: 'bow', tier: 'wooden', level: 0, speed: 1, durability: 384 }, creativeTab: 'tools' });
Items.define('arrow', { type: 'material', creativeTab: 'tools' });

// Tag groups used by recipes and behaviour checks
export const Tags = {
  planks: ['oak_planks', 'birch_planks', 'spruce_planks'],
  logs: ['oak_log', 'birch_log', 'spruce_log'],
  wool: WOOL_NAMES.map(c => c + '_wool'),
  saplings: ['oak_sapling', 'birch_sapling', 'spruce_sapling'],
  coals: ['coal', 'charcoal']
};


// Does the held item satisfy the block's harvest requirement?
function canHarvest(block, held) {
  if (!block.requiresTool) return true;
  const tool = held && Items.get(held.name) && Items.get(held.name).tool;
  return !!(tool && tool.kind === block.tool && tool.level >= block.tier);
}
// Seconds needed to break `block` with `held` stack (vanilla formula).
export function breakTime(block, held) {
  if (block.hardness < 0) return Infinity;
  if (block.hardness === 0) return 0.05;
  const item = held && Items.get(held.name);
  const tool = item && item.tool;
  let speed = 1;
  if (tool) {
    if (tool.kind === block.tool) speed = tool.speed;
    else if (tool.kind === 'sword' && (block.model === 'cross' || block.model === 'crop')) speed = 1.5;
    else if (tool.kind === 'shears' && (isLeaves(block.id))) speed = 15;
  }
  if (!canHarvest(block, held)) return block.hardness * 5;
  return block.hardness * 1.5 / speed;
}
// Item stacks dropped when `block` is broken.
export function blockDrops(block, meta, held, r = rng) {
  if (!canHarvest(block, held)) return [];
  const d = block.drops;
  let list;
  if (d === undefined) list = [{ item: block.name, count: 1 }];
  else if (typeof d === 'string') list = [{ item: d, count: 1 }];
  else list = d(r, meta, held ? Items.get(held.name) : null);
  return list.filter(e => e.count > 0).map(e => ({ item: e.self ? block.name : e.item, count: e.count }));
}
