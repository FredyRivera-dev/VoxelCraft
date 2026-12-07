import { Tags } from './02-registry.js';

// RECIPES — crafting (shaped + shapeless), smelting, fuels
// Ingredient specs: 'item_name' | ['a','b'] (alternatives) | 'tag:planks'.
// match(grid, w, h) returns {item, count} for the current crafting grid.
export const Recipes = {
  shaped: [], shapeless: [], smelting: {}, fuels: {},

  ingredientMatches(spec, stack) {
    if (!stack) return spec === null;
    if (spec === null) return false;
    if (Array.isArray(spec)) return spec.includes(stack.name);
    if (spec.startsWith('tag:')) return Tags[spec.slice(4)].includes(stack.name);
    return spec === stack.name;
  },
  addShaped(result, count, pattern, key) {
    const h = pattern.length, w = Math.max(...pattern.map(r => r.length));
    const cells = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const ch = pattern[y][x] || ' ';
      if (ch !== ' ' && key[ch] === undefined) throw new Error('Recipe key missing ' + ch + ' for ' + result);
      cells.push(ch === ' ' ? null : key[ch]);
    }
    this.shaped.push({ result, count, w, h, cells });
  },
  addShapeless(result, count, ingredients) { this.shapeless.push({ result, count, ingredients }); },
  addSmelting(input, output) { this.smelting[input] = output; },
  addFuel(item, seconds, container) { this.fuels[item] = { seconds, container: container || null }; },

  // grid: array of w*h stacks (null for empty)
  match(grid, gw, gh) {
    let minx = gw, miny = gh, maxx = -1, maxy = -1, n = 0;
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) if (grid[y * gw + x]) { n++; if (x < minx) minx = x; if (x > maxx) maxx = x; if (y < miny) miny = y; if (y > maxy) maxy = y; }
    if (n === 0) return null;
    const bw = maxx - minx + 1, bh = maxy - miny + 1;
    for (const r of this.shaped) {
      if (r.w !== bw || r.h !== bh) continue;
      for (const mirror of [false, true]) {
        let ok = true;
        for (let y = 0; y < bh && ok; y++) for (let x = 0; x < bw; x++) {
          const spec = r.cells[y * r.w + (mirror ? r.w - 1 - x : x)];
          if (!this.ingredientMatches(spec, grid[(miny + y) * gw + (minx + x)])) { ok = false; break; }
        }
        if (ok) return { item: r.result, count: r.count };
      }
    }
    const stacks = grid.filter(s => s);
    for (const r of this.shapeless) {
      if (r.ingredients.length !== stacks.length) continue;
      const used = new Array(stacks.length).fill(false);
      let ok = true;
      for (const ing of r.ingredients) {
        let found = false;
        for (let i = 0; i < stacks.length; i++) if (!used[i] && this.ingredientMatches(ing, stacks[i])) { used[i] = true; found = true; break; }
        if (!found) { ok = false; break; }
      }
      if (ok) return { item: r.result, count: r.count };
    }
    return null;
  }
};


(function defineRecipes() {
  const R = Recipes;
  for (const w of ['oak', 'birch', 'spruce']) R.addShapeless(w + '_planks', 4, [w + '_log']);
  R.addShaped('stick', 4, ['P', 'P'], { P: 'tag:planks' });
  R.addShaped('crafting_table', 1, ['PP', 'PP'], { P: 'tag:planks' });
  R.addShaped('torch', 4, ['C', 'S'], { C: 'tag:coals', S: 'stick' });
  R.addShaped('chest', 1, ['PPP', 'P P', 'PPP'], { P: 'tag:planks' });
  R.addShaped('furnace', 1, ['CCC', 'C C', 'CCC'], { C: 'cobblestone' });
  const mats = { wooden: 'tag:planks', stone: 'cobblestone', iron: 'iron_ingot', golden: 'gold_ingot', diamond: 'diamond' };
  for (const tier of Object.keys(mats)) {
    const M = mats[tier], S = 'stick';
    R.addShaped(tier + '_pickaxe', 1, ['MMM', ' S ', ' S '], { M, S });
    R.addShaped(tier + '_axe', 1, ['MM', 'MS', ' S'], { M, S });
    R.addShaped(tier + '_shovel', 1, ['M', 'S', 'S'], { M, S });
    R.addShaped(tier + '_hoe', 1, ['MM', ' S', ' S'], { M, S });
    R.addShaped(tier + '_sword', 1, ['M', 'M', 'S'], { M, S });
  }
  R.addShaped('shears', 1, [' I', 'I '], { I: 'iron_ingot' });
  R.addShaped('tnt', 1, ['GSG', 'SGS', 'GSG'], { G: 'gunpowder', S: 'sand' });
  R.addShaped('bookshelf', 1, ['PPP', 'BBB', 'PPP'], { P: 'tag:planks', B: 'book' });
  R.addShaped('ladder', 3, ['S S', 'SSS', 'S S'], { S: 'stick' });
  R.addShaped('sandstone', 1, ['SS', 'SS'], { S: 'sand' });
  R.addShaped('stone_bricks', 4, ['SS', 'SS'], { S: 'stone' });
  R.addShaped('snow_block', 1, ['SS', 'SS'], { S: 'snowball' });
  R.addShaped('glowstone', 1, ['GG', 'GG'], { G: 'glowstone_dust' });
  R.addShaped('bread', 1, ['WWW'], { W: 'wheat' });
  R.addShaped('white_wool', 1, ['SS', 'SS'], { S: 'string' });
  R.addShaped('oak_door', 3, ['PP', 'PP', 'PP'], { P: 'tag:planks' });
  R.addShaped('redstone_torch', 1, ['R', 'S'], { R: 'redstone', S: 'stick' });
  R.addShaped('lever', 1, ['S', 'C'], { S: 'stick', C: 'cobblestone' });
  R.addShaped('redstone_lamp', 1, [' R ', 'RGR', ' R '], { R: 'redstone', G: 'glowstone' });
  R.addShaped('bucket', 1, ['I I', ' I '], { I: 'iron_ingot' });
  R.addShaped('bow', 1, [' SW', 'S W', ' SW'], { S: 'stick', W: 'string' });
  R.addShaped('arrow', 4, ['F', 'S', 'E'], { F: 'flint', S: 'stick', E: 'feather' });
  R.addShaped('jack_o_lantern', 1, ['P', 'T'], { P: 'pumpkin', T: 'torch' });
  R.addShaped('paper', 3, ['SSS'], { S: 'sugar' });
  R.addShaped('book', 1, ['P', 'P', 'L'], { P: 'paper', L: 'leather' });
  R.addShapeless('flint_and_steel', 1, ['iron_ingot', 'flint']);
  R.addShapeless('mossy_cobblestone', 1, ['cobblestone', 'fern']);
  const blocks9 = { coal_block: 'coal', iron_block: 'iron_ingot', gold_block: 'gold_ingot', diamond_block: 'diamond', lapis_block: 'lapis_lazuli', redstone_block: 'redstone', emerald_block: 'emerald' };
  for (const blk of Object.keys(blocks9)) {
    R.addShaped(blk, 1, ['III', 'III', 'III'], { I: blocks9[blk] });
    R.addShapeless(blocks9[blk], 9, [blk]);
  }
  // Dye recipes: STUB — only white wool is craftable; other colours come from sheep.


  R.addSmelting('iron_ore', 'iron_ingot'); R.addSmelting('gold_ore', 'gold_ingot');
  R.addSmelting('sand', 'glass'); R.addSmelting('cobblestone', 'stone');
  for (const w of ['oak', 'birch', 'spruce']) R.addSmelting(w + '_log', 'charcoal');
  R.addSmelting('porkchop', 'cooked_porkchop'); R.addSmelting('beef', 'cooked_beef');
  R.addSmelting('chicken', 'cooked_chicken'); R.addSmelting('mutton', 'cooked_mutton');
  R.addSmelting('netherrack', 'stone'); // STUB: should produce nether brick once that item exists


  R.addFuel('coal', 80); R.addFuel('charcoal', 80); R.addFuel('coal_block', 800);
  R.addFuel('lava_bucket', 1000, 'bucket');
  for (const w of ['oak', 'birch', 'spruce']) { R.addFuel(w + '_log', 15); R.addFuel(w + '_planks', 15); R.addFuel(w + '_sapling', 5); }
  R.addFuel('stick', 5); R.addFuel('crafting_table', 15); R.addFuel('chest', 15); R.addFuel('bookshelf', 15); R.addFuel('ladder', 15);
  for (const k of ['pickaxe', 'axe', 'shovel', 'hoe', 'sword']) R.addFuel('wooden_' + k, 10);
  R.addFuel('bow', 15); R.addFuel('dead_bush', 5);
})();
