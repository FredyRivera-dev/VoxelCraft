import * as THREE from 'three';
import { CHUNK_H, DIRS, Events, FACE_NX, FACE_NY, FACE_NZ, FACE_PX, FACE_PY, FACE_PZ, GrowBuf, HDIRS, floor, hexToRgb } from './01-utilities.js';
import { AIR, B, Blocks } from './02-registry.js';
import { Atlas, TINTS } from './05-atlas.js';
import { CH_GENERATED, world } from './06-world.js';
import { BIOMES } from './07-terrain.js';
import { ChunkManager } from './10-chunk-manager.js';

// MESHING — custom shader, greedy meshing, block models
// Vertex layout: position(3) uv(2, tile units - repeats via fract) tile(1)
// light(2: sky, block — already multiplied by ambient occlusion) tint(3).
// Full cubes go through the greedy mesher (per-face culling, merged quads
// only when texture, tint and all 4 vertex lights match). Everything else
// (plants, torches, liquids, doors...) is emitted per block by a model
// function. Opaque + alpha-tested faces share one mesh; water is a second,
// blended mesh.
export const FACE_SHADE = [0.6, 0.6, 1.0, 0.5, 0.8, 0.8];
const AO_CURVE = [0.45, 0.65, 0.85, 1.0];
export const WHITE_RGB = [1, 1, 1];
const BIRCH_RGB = hexToRgb(TINTS.birch), SPRUCE_RGB = hexToRgb(TINTS.spruce);
const PX = 18, PY = CHUNK_H + 2, PZ = 18;
const pidx = (x, y, z) => ((x + 1) * PY + (y + 1)) * PZ + (z + 1);
const OPEN_SIDE = [2, 3, 1, 0]; // door: which side the slab swings to when opened

const CHUNK_VERT = `
attribute float tile; attribute vec2 light; attribute vec3 tint;
varying vec2 vUv; varying float vTile; varying vec2 vLight; varying vec3 vTint;
#include <fog_pars_vertex>
void main() {
  vUv = uv; vTile = tile; vLight = light; vTint = tint;
  vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
const CHUNK_FRAG = `
uniform sampler2D uAtlas; uniform float uTiles; uniform float uSkyBright; uniform float uAlphaTest; uniform vec3 uNightTint;
varying vec2 vUv; varying float vTile; varying vec2 vLight; varying vec3 vTint;
#include <fog_pars_fragment>
void main() {
  float t = floor(vTile + 0.5);
  vec2 tp = vec2(mod(t, uTiles), floor(t / uTiles));
  vec2 f = clamp(fract(vUv), 0.002, 0.998);
  vec4 tex = texture2D(uAtlas, (tp + f) / uTiles);
  if (tex.a < uAlphaTest) discard;
  float sky = vLight.x * uSkyBright;
  float l = max(sky, vLight.y);
  float br = 0.035 + 0.965 * (l * l * 0.55 + l * 0.45);
  vec3 col = tex.rgb * vTint * br;
  col = mix(col, col * uNightTint, (1.0 - uSkyBright) * (1.0 - smoothstep(sky, sky + 0.05, vLight.y)));
  gl_FragColor = vec4(col, tex.a);
  #include <fog_fragment>
}`;

// Collision/render boxes for non-cube blocks, in block units (0..1). null = full cube, [] = none.
export function blockBoxes(def, meta) {
  switch (def.model) {
    case 'cube': return null;
    case 'box': case 'layer': { const b = def.box; return [[b[0] / 16, b[1] / 16, b[2] / 16, b[3] / 16, b[4] / 16, b[5] / 16]]; }
    case 'door': {
      const side = (meta & 2) ? OPEN_SIDE[(meta >> 2) & 3] : ((meta >> 2) & 3);
      return [[[13 / 16, 0, 0, 1, 1, 1], [0, 0, 0, 3 / 16, 1, 1], [0, 0, 13 / 16, 1, 1, 1], [0, 0, 0, 1, 1, 3 / 16]][side]];
    }
    default: return [];
  }
}

export class MeshBuilder {
  constructor() { this.pos = new GrowBuf(1 << 15); this.uv = new GrowBuf(1 << 14); this.tile = new GrowBuf(1 << 13); this.light = new GrowBuf(1 << 14); this.tint = new GrowBuf(1 << 15); this.index = new GrowBuf(1 << 14, Uint32Array); this.vcount = 0; }
  reset() { this.pos.reset(); this.uv.reset(); this.tile.reset(); this.light.reset(); this.tint.reset(); this.index.reset(); this.vcount = 0; }
  vertex(x, y, z, u, v, tile, ls, lb, r, g, b) {
    this.pos.push(x); this.pos.push(y); this.pos.push(z); this.uv.push(u); this.uv.push(v); this.tile.push(tile);
    this.light.push(ls); this.light.push(lb); this.tint.push(r); this.tint.push(g); this.tint.push(b);
    return this.vcount++;
  }
  quad(a, b, c, d, flip) {
    const ix = this.index;
    if (flip) { ix.push(b); ix.push(c); ix.push(d); ix.push(b); ix.push(d); ix.push(a); }
    else { ix.push(a); ix.push(b); ix.push(c); ix.push(a); ix.push(c); ix.push(d); }
  }
  toGeometry() {
    if (this.vcount === 0) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(), 2));
    g.setAttribute('tile', new THREE.BufferAttribute(this.tile.slice(), 1));
    g.setAttribute('light', new THREE.BufferAttribute(this.light.slice(), 2));
    g.setAttribute('tint', new THREE.BufferAttribute(this.tint.slice(), 3));
    g.setIndex(new THREE.BufferAttribute(this.index.slice(), 1));
    g.computeBoundingSphere();
    return g;
  }
}

export const Mesher = {
  pb: new Uint8Array(PX * PY * PZ), pm: new Uint8Array(PX * PY * PZ), ps: new Uint8Array(PX * PY * PZ), pl: new Uint8Array(PX * PY * PZ),
  opaqueById: null,
  mT: new Int32Array(16 * CHUNK_H), mK1: new Int32Array(16 * CHUNK_H), mK2: new Int32Array(16 * CHUNK_H), mK3: new Int32Array(16 * CHUNK_H),
  ob: new MeshBuilder(), wb: new MeshBuilder(),
  material: null, waterMaterial: null,
  cl: [[0, 0, 3], [0, 0, 3], [0, 0, 3], [0, 0, 3]],

  init() {
    this.opaqueById = new Uint8Array(256);
    for (const b of Blocks.byId) this.opaqueById[b.id] = b.opaque ? 1 : 0;
    const mk = (transparent, alphaTest) => new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
        uAtlas: { value: null }, uTiles: { value: 1 }, uSkyBright: { value: 1 }, uAlphaTest: { value: alphaTest }, uNightTint: { value: new THREE.Vector3(0.62, 0.7, 1.0) }
      }]),
      vertexShader: CHUNK_VERT, fragmentShader: CHUNK_FRAG, fog: true, transparent, depthWrite: true, side: THREE.FrontSide
    });
    this.material = mk(false, 0.5);
    this.waterMaterial = mk(true, 0.05);
    this.updateAtlas();
    Events.on('atlasRebuilt', () => this.updateAtlas());
  },
  updateAtlas() {
    for (const m of [this.material, this.waterMaterial]) { m.uniforms.uAtlas.value = Atlas.texture; m.uniforms.uTiles.value = Atlas.tilesPerRow; }
  },
  setSkyBrightness(v) { this.material.uniforms.uSkyBright.value = v; this.waterMaterial.uniforms.uSkyBright.value = v; },

  // Copy the chunk plus a 1-block border of its neighbours into padded arrays.
  fillPadded(c) {
    const pb = this.pb, pm = this.pm, ps = this.ps, pl = this.pl, ox = c.cx * 16, oz = c.cz * 16;
    for (let dx = -1; dx <= 16; dx++) for (let dz = -1; dz <= 16; dz++) {
      const wx = ox + dx, wz = oz + dz;
      const ch = (dx >= 0 && dx < 16 && dz >= 0 && dz < 16) ? c : world.chunkAt(wx, wz);
      const p0 = pidx(dx, -1, dz);
      pb[p0] = B.bedrock; pm[p0] = 0; ps[p0] = 0; pl[p0] = 0;
      const top = pidx(dx, CHUNK_H, dz); pb[top] = 0; pm[top] = 0; ps[top] = 15; pl[top] = 0;
      if (!ch || ch.state < CH_GENERATED) {
        for (let y = 0; y < CHUNK_H; y++) { const p = p0 + (y + 1) * PZ; pb[p] = 0; pm[p] = 0; ps[p] = 15; pl[p] = 0; }
        continue;
      }
      const lx = wx & 15, lz = wz & 15, base = (lx << 11) | (lz << 7);
      const bl = ch.blocks, me = ch.meta, sk = ch.sky, bk = ch.blk;
      for (let y = 0; y < CHUNK_H; y++) { const p = p0 + (y + 1) * PZ, i = base | y; pb[p] = bl[i]; pm[p] = me[i]; ps[p] = sk[i]; pl[p] = bk[i]; }
    }
  },

  faceVisible(def, ndef) {
    if (ndef.id === AIR) return true;
    if (ndef.opaque) return false;
    if (ndef.transparent && ndef.cullSame && ndef.id === def.id) return false;
    return true;
  },
  tintFor(def, face, biome) {
    const t = def.tint; if (!t) return WHITE_RGB;
    const key = typeof t === 'string' ? t : (face === FACE_PY ? t.top : face === FACE_NY ? t.bottom : t.side);
    switch (key) {
      case 'grass': return biome.grassRGB; case 'foliage': return biome.foliageRGB; case 'water': return biome.waterRGB;
      case 'birch': return BIRCH_RGB; case 'spruce': return SPRUCE_RGB; default: return WHITE_RGB;
    }
  },

  // Emit one axis-aligned face of the box [x0..x1]x[y0..y1]x[z0..z1] (local chunk coords).
  // cl: 4 corner lights [sky, blk, ao] indexed (isMaxI?1:0)+(isMaxJ?2:0) on the face's (i,j) axes.
  emitFace(b, face, x0, y0, z0, x1, y1, z1, tile, cl, tint, shade, uvo, bothSides) {
    let V;
    switch (face) {
      case FACE_PX: V = [x1, y0, z1, x1, y0, z0, x1, y1, z0, x1, y1, z1]; break;
      case FACE_NX: V = [x0, y0, z0, x0, y0, z1, x0, y1, z1, x0, y1, z0]; break;
      case FACE_PY: V = [x0, y1, z1, x1, y1, z1, x1, y1, z0, x0, y1, z0]; break;
      case FACE_NY: V = [x1, y0, z1, x0, y0, z1, x0, y0, z0, x1, y0, z0]; break;
      case FACE_PZ: V = [x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1]; break;
      default:      V = [x1, y0, z0, x0, y0, z0, x0, y1, z0, x1, y1, z0];
    }
    const bx = floor(x0 + 1e-4), by = floor(y0 + 1e-4), bz = floor(z0 + 1e-4);
    const axis = face >> 1;
    const r = tint[0] * shade, g = tint[1] * shade, bb = tint[2] * shade;
    const ids = [0, 0, 0, 0];
    let sumA = 0, sumB = 0;
    for (let k = 0; k < 4; k++) {
      const vx = V[k * 3], vy = V[k * 3 + 1], vz = V[k * 3 + 2];
      let u, v;
      switch (face) {
        case FACE_PX: u = (bz + 1) - vz; v = (by + 1) - vy; break;
        case FACE_NX: u = vz - bz; v = (by + 1) - vy; break;
        case FACE_PY: u = vx - bx; v = vz - bz; break;
        case FACE_NY: u = (bx + 1) - vx; v = vz - bz; break;
        case FACE_PZ: u = vx - bx; v = (by + 1) - vy; break;
        default: u = (bx + 1) - vx; v = (by + 1) - vy;
      }
      if (uvo) { u = uvo[0] + (u - floor(u + 1e-4)) * (uvo[2] - uvo[0]); v = uvo[1] + (v - floor(v + 1e-4)) * (uvo[3] - uvo[1]); }
      const iCoord = axis === 0 ? vz : vx, jCoord = axis === 1 ? vz : vy;
      const ci = (iCoord > (axis === 0 ? z0 : x0) + 1e-4 ? 1 : 0) + (jCoord > (axis === 1 ? z0 : y0) + 1e-4 ? 2 : 0);
      const L = cl[ci], ao = AO_CURVE[L[2]];
      const tot = (L[0] + L[1]) * ao;
      if (k === 0 || k === 2) sumA += tot; else sumB += tot;
      ids[k] = b.vertex(vx, vy, vz, u, v, tile, L[0] / 15 * ao, L[1] / 15 * ao, r, g, bb);
    }
    b.quad(ids[0], ids[1], ids[2], ids[3], sumA < sumB);
    if (bothSides) b.quad(ids[3], ids[2], ids[1], ids[0], sumA < sumB);
  },

  // Greedy meshing of all full-cube blocks in the chunk
  greedy(c) {
    const pb = this.pb, pm = this.pm, ps = this.ps, pl = this.pl, op = this.opaqueById, byId = Blocks.byId;
    const mT = this.mT, mK1 = this.mK1, mK2 = this.mK2, mK3 = this.mK3, cl = this.cl, ob = this.ob;
    const DIMS = [16, CHUNK_H, 16];
    const p = [0, 0, 0], q = [0, 0, 0];
    for (let axis = 0; axis < 3; axis++) {
      const iAxis = axis === 0 ? 2 : 0, jAxis = axis === 1 ? 2 : 1;
      const ni = DIMS[iAxis], nj = DIMS[jAxis], n = DIMS[axis];
      const iu = [0, 0, 0], ju = [0, 0, 0]; iu[iAxis] = 1; ju[jAxis] = 1;
      for (let side = 0; side < 2; side++) {
        const face = axis * 2 + side, dn = side === 0 ? 1 : -1, shade = FACE_SHADE[face];
        for (let s = 0; s < n; s++) {
          let any = false;
          for (let j = 0; j < nj; j++) for (let i = 0; i < ni; i++) {
            const m = j * ni + i;
            p[axis] = s; p[iAxis] = i; p[jAxis] = j;
            const pi = pidx(p[0], p[1], p[2]);
            const id = pb[pi];
            if (id === AIR) { mT[m] = 0; continue; }
            const def = byId[id];
            if (def.model !== 'cube') { mT[m] = 0; continue; }
            q[0] = p[0]; q[1] = p[1]; q[2] = p[2]; q[axis] += dn;
            const qi = pidx(q[0], q[1], q[2]);
            if (!this.faceVisible(def, byId[pb[qi]])) { mT[m] = 0; continue; }
            const tiles = Blocks.tilesFor(def, pm[pi]);
            const bio = BIOMES[c.biomes[((p[0]) << 4) | p[2]] || 0];
            const tint = this.tintFor(def, face, bio);
            let k1 = 0, k2 = 0;
            for (let cidx = 0; cidx < 4; cidx++) {
              const si = (cidx & 1) ? 1 : -1, sj = (cidx & 2) ? 1 : -1;
              const s1 = pidx(q[0] + si * iu[0], q[1] + si * iu[1], q[2] + si * iu[2]);
              const s2 = pidx(q[0] + sj * ju[0], q[1] + sj * ju[1], q[2] + sj * ju[2]);
              const cc = pidx(q[0] + si * iu[0] + sj * ju[0], q[1] + si * iu[1] + sj * ju[1], q[2] + si * iu[2] + sj * ju[2]);
              const o1 = op[pb[s1]], o2 = op[pb[s2]], oc = op[pb[cc]];
              const ao = (o1 && o2) ? 0 : 3 - (o1 + o2 + oc);
              let ssum = ps[qi], bsum = pl[qi], cnt = 1;
              if (!o1) { ssum += ps[s1]; bsum += pl[s1]; cnt++; }
              if (!o2) { ssum += ps[s2]; bsum += pl[s2]; cnt++; }
              if (!oc && !(o1 && o2)) { ssum += ps[cc]; bsum += pl[cc]; cnt++; }
              const sa = Math.round(ssum / cnt), ba = Math.round(bsum / cnt);
              k1 |= (sa << (cidx * 4)) | (ao << (16 + cidx * 2));
              k2 |= ba << (cidx * 4);
            }
            mT[m] = tiles[face] + 1; mK1[m] = k1; mK2[m] = k2 | (tint === WHITE_RGB ? 0 : 1 << 16);
            mK3[m] = (Math.round(tint[0] * 255) << 16) | (Math.round(tint[1] * 255) << 8) | Math.round(tint[2] * 255);
            any = true;
          }
          if (!any) continue;
          for (let j = 0; j < nj; j++) for (let i = 0; i < ni;) {
            const m = j * ni + i;
            if (!mT[m]) { i++; continue; }
            const t = mT[m], k1 = mK1[m], k2 = mK2[m], k3 = mK3[m];
            let w = 1; while (i + w < ni && mT[m + w] === t && mK1[m + w] === k1 && mK2[m + w] === k2 && mK3[m + w] === k3) w++;
            let h = 1;
            outer: while (j + h < nj) {
              for (let k = 0; k < w; k++) { const mm = (j + h) * ni + i + k; if (mT[mm] !== t || mK1[mm] !== k1 || mK2[mm] !== k2 || mK3[mm] !== k3) break outer; }
              h++;
            }
            for (let cidx = 0; cidx < 4; cidx++) { cl[cidx][0] = (k1 >> (cidx * 4)) & 15; cl[cidx][1] = (k2 >> (cidx * 4)) & 15; cl[cidx][2] = (k1 >> (16 + cidx * 2)) & 3; }
            const tint = [((k3 >> 16) & 255) / 255, ((k3 >> 8) & 255) / 255, (k3 & 255) / 255];
            const lo = [0, 0, 0], hi = [0, 0, 0];
            lo[axis] = hi[axis] = s + (side === 0 ? 1 : 0);
            lo[iAxis] = i; hi[iAxis] = i + w; lo[jAxis] = j; hi[jAxis] = j + h;
            this.emitFace(ob, face, lo[0], lo[1], lo[2], hi[0], hi[1], hi[2], t - 1, cl, tint, shade, null, false);
            for (let hh = 0; hh < h; hh++) for (let k = 0; k < w; k++) mT[(j + hh) * ni + i + k] = 0;
            i += w;
          }
        }
      }
    }
  },


  lightAt(x, y, z) { const i = pidx(x, y, z); const c = this.cl; for (let k = 0; k < 4; k++) { c[k][0] = this.ps[i]; c[k][1] = this.pl[i]; c[k][2] = 3; } return c; },
  emitBox(b, x, y, z, box, tiles, cl, tint, cullFlush, uvTop) {
    const x0 = x + box[0] / 16, y0 = y + box[1] / 16, z0 = z + box[2] / 16, x1 = x + box[3] / 16, y1 = y + box[4] / 16, z1 = z + box[5] / 16;
    for (let f = 0; f < 6; f++) {
      if (cullFlush) {
        const flush = (f === 0 && box[3] === 16) || (f === 1 && box[0] === 0) || (f === 2 && box[4] === 16) || (f === 3 && box[1] === 0) || (f === 4 && box[5] === 16) || (f === 5 && box[2] === 0);
        if (flush && this.opaqueById[this.pb[pidx(x + DIRS[f][0], y + DIRS[f][1], z + DIRS[f][2])]]) continue;
      }
      this.emitFace(b, f, x0, y0, z0, x1, y1, z1, tiles[f], cl, tint, FACE_SHADE[f], f === FACE_PY ? uvTop : null, false);
    }
  },
  emitCross(b, x, y, z, tile, cl, tint) {
    const a = 0.06, c = 0.94;
    // two diagonal quads, both windings so they are visible from all sides
    const q = (ax, az, bx, bz) => {
      const v0 = b.vertex(x + ax, y, z + az, 0, 1, tile, cl[0][0] / 15, cl[0][1] / 15, tint[0], tint[1], tint[2]);
      const v1 = b.vertex(x + bx, y, z + bz, 1, 1, tile, cl[0][0] / 15, cl[0][1] / 15, tint[0], tint[1], tint[2]);
      const v2 = b.vertex(x + bx, y + 1, z + bz, 1, 0, tile, cl[0][0] / 15, cl[0][1] / 15, tint[0], tint[1], tint[2]);
      const v3 = b.vertex(x + ax, y + 1, z + az, 0, 0, tile, cl[0][0] / 15, cl[0][1] / 15, tint[0], tint[1], tint[2]);
      b.quad(v0, v1, v2, v3, false); b.quad(v3, v2, v1, v0, false);
    };
    q(a, a, c, c); q(a, c, c, a);
  },
  emitLiquid(b, x, y, z, def, meta, bio) {
    const pb = this.pb, id = def.id;
    const same = (dx, dy, dz) => pb[pidx(x + dx, y + dy, z + dz)] === id;
    const above = same(0, 1, 0);
    let h = 1;
    if (!above) h = meta === 0 ? 0.875 : (meta >= 8 ? 0.875 : (8 - meta) / 9);
    const cl = this.lightAt(x, y, z), tile = def.tiles[0];
    const tint = def.tint === 'water' ? bio.waterRGB : WHITE_RGB;
    if (!above) this.emitFace(b, FACE_PY, x, y, z, x + 1, y + h, z + 1, tile, cl, tint, 1.0, null, true);
    if (!same(0, -1, 0) && !this.opaqueById[pb[pidx(x, y - 1, z)]]) this.emitFace(b, FACE_NY, x, y, z, x + 1, y + h, z + 1, tile, cl, tint, 0.5, null, false);
    for (let f = 0; f < 6; f++) {
      if (f === FACE_PY || f === FACE_NY) continue;
      const d = DIRS[f];
      if (same(d[0], 0, d[2])) continue;
      const nid = pb[pidx(x + d[0], y, z + d[2])];
      if (this.opaqueById[nid]) continue;
      this.emitFace(b, f, x, y, z, x + 1, y + h, z + 1, tile, cl, tint, FACE_SHADE[f], null, false);
    }
  },
  emitModel(b, x, y, z, def, meta, bio) {
    const cl = this.lightAt(x, y, z);
    switch (def.model) {
      case 'cross': this.emitCross(b, x, y, z, def.tiles[0], cl, this.tintFor(def, FACE_PZ, bio)); break;
      case 'fire': this.emitCross(b, x, y, z, def.tiles[0], cl, WHITE_RGB); break;
      case 'crop': {
        const tile = Atlas.index('wheat_stage' + Math.min(7, meta));
        const tnt = WHITE_RGB, L = cl[0];
        const quad = (x0, z0, x1, z1) => {
          const v0 = b.vertex(x + x0, y, z + z0, 0, 1, tile, L[0] / 15, L[1] / 15, 1, 1, 1), v1 = b.vertex(x + x1, y, z + z1, 1, 1, tile, L[0] / 15, L[1] / 15, 1, 1, 1);
          const v2 = b.vertex(x + x1, y + 1, z + z1, 1, 0, tile, L[0] / 15, L[1] / 15, 1, 1, 1), v3 = b.vertex(x + x0, y + 1, z + z0, 0, 0, tile, L[0] / 15, L[1] / 15, 1, 1, 1);
          b.quad(v0, v1, v2, v3, false); b.quad(v3, v2, v1, v0, false);
        };
        quad(0, 0.25, 1, 0.25); quad(0, 0.75, 1, 0.75); quad(0.25, 0, 0.25, 1); quad(0.75, 0, 0.75, 1); void tnt;
        break;
      }
      case 'box': case 'layer': this.emitBox(b, x, y, z, def.box, Blocks.tilesFor(def, meta), cl, WHITE_RGB, true, null); break;
      case 'torch': {
        let box = [7, 0, 7, 9, 10, 9];
        if (meta >= 1 && meta <= 4) { const d = HDIRS[meta - 1]; box = [7 + d[0] * 6, 3, 7 + d[2] * 6, 9 + d[0] * 6, 13, 9 + d[2] * 6]; }
        const t = def.tiles[0];
        this.emitBox(b, x, y, z, box, [t, t, t, t, t, t], cl, WHITE_RGB, false, [7 / 16, 6 / 16, 9 / 16, 8 / 16]);
        break;
      }
      case 'ladder': {
        const d = meta & 3, t = def.tiles[0];
        const box = [[15, 0, 0, 16, 16, 16], [0, 0, 0, 1, 16, 16], [0, 0, 15, 16, 16, 16], [0, 0, 0, 16, 16, 1]][d];
        const face = [FACE_NX, FACE_PX, FACE_NZ, FACE_PZ][d];
        this.emitFace(b, face, x + box[0] / 16, y, z + box[2] / 16, x + box[3] / 16, y + 1, z + box[5] / 16, t, cl, WHITE_RGB, 0.8, null, false);
        break;
      }
      case 'wire': {
        const isRs = (dx, dz) => { const id = this.pb[pidx(x + dx, y, z + dz)]; return id === B.redstone_wire || id === B.redstone_torch || id === B.redstone_torch_off || id === B.lever || id === B.redstone_block || this.pb[pidx(x + dx, y + 1, z + dz)] === B.redstone_wire || this.pb[pidx(x + dx, y - 1, z + dz)] === B.redstone_wire; };
        const ex = isRs(1, 0), wx = isRs(-1, 0), sz = isRs(0, 1), nz = isRs(0, -1);
        const straightX = (ex || wx) && !sz && !nz, straightZ = (sz || nz) && !ex && !wx;
        const p = meta & 15, k = 0.25 + 0.75 * (p / 15);
        const tint = [k, p > 0 ? 0.08 * k : 0.02, 0.02];
        const tile = Atlas.index(straightX || straightZ ? 'redstone_dust_line0' : 'redstone_dust_dot');
        const uvo = straightX ? [0, 0, 1, 1] : null;
        if (straightX) { // rotate 90°: swap uv axes by drawing with an override that transposes
          const L = cl[0];
          const v0 = b.vertex(x, y + 1 / 16, z + 1, 1, 1, tile, L[0] / 15, L[1] / 15, tint[0], tint[1], tint[2]), v1 = b.vertex(x + 1, y + 1 / 16, z + 1, 1, 0, tile, L[0] / 15, L[1] / 15, tint[0], tint[1], tint[2]);
          const v2 = b.vertex(x + 1, y + 1 / 16, z, 0, 0, tile, L[0] / 15, L[1] / 15, tint[0], tint[1], tint[2]), v3 = b.vertex(x, y + 1 / 16, z, 0, 1, tile, L[0] / 15, L[1] / 15, tint[0], tint[1], tint[2]);
          b.quad(v0, v1, v2, v3, false);
        } else this.emitFace(b, FACE_PY, x, y, z, x + 1, y + 1 / 16, z + 1, tile, cl, tint, 1.0, uvo, false);
        break;
      }
      case 'lever': {
        const cob = Atlas.index('cobblestone'), t = def.tiles[0];
        this.emitBox(b, x, y, z, [5, 0, 5, 11, 3, 11], [cob, cob, cob, cob, cob, cob], cl, WHITE_RGB, false, null);
        const on = meta & 1, off = on ? 3 : -3;
        this.emitBox(b, x, y, z, [7 + off, 3, 7, 9 + off, 11, 9], [t, t, t, t, t, t], cl, WHITE_RGB, false, [7 / 16, 1 / 16, 9 / 16, 3 / 16]);
        break;
      }
      case 'door': {
        const boxes = blockBoxes(def, meta)[0];
        const t = Atlas.index((meta & 1) ? 'oak_door_top' : 'oak_door_bottom');
        this.emitBox(b, x, y, z, boxes.map(v => v * 16), [t, t, t, t, t, t], cl, WHITE_RGB, false, null);
        break;
      }
    }
  },

  // Build (or rebuild) the meshes of a chunk. Returns true if anything was built.
  buildChunk(c) {
    this.fillPadded(c);
    this.ob.reset(); this.wb.reset();
    this.greedy(c);
    const pb = this.pb, pm = this.pm, byId = Blocks.byId;
    for (let x = 0; x < 16; x++) for (let z = 0; z < 16; z++) {
      const bio = BIOMES[c.biomes[(x << 4) | z] || 0];
      const top = c.height[x * 16 + z];
      for (let y = 0; y < top; y++) {
        const id = pb[pidx(x, y, z)];
        if (id === AIR) continue;
        const def = byId[id];
        if (def.model === 'cube' || def.model === 'none') continue;
        if (def.model === 'liquid') this.emitLiquid(id === B.water ? this.wb : this.ob, x, y, z, def, pm[pidx(x, y, z)], bio);
        else this.emitModel(this.ob, x, y, z, def, pm[pidx(x, y, z)], bio);
      }
    }
    ChunkManager.disposeMesh(c);
    const g = this.ob.toGeometry(), wg = this.wb.toGeometry();
    if (g) { c.mesh = new THREE.Mesh(g, this.material); c.mesh.position.set(c.cx * 16, 0, c.cz * 16); c.mesh.matrixAutoUpdate = false; c.mesh.updateMatrix(); ChunkManager.scene.add(c.mesh); }
    if (wg) { c.waterMesh = new THREE.Mesh(wg, this.waterMaterial); c.waterMesh.position.set(c.cx * 16, 0, c.cz * 16); c.waterMesh.matrixAutoUpdate = false; c.waterMesh.updateMatrix(); c.waterMesh.renderOrder = 1; ChunkManager.scene.add(c.waterMesh); }
    c.meshed = true; c.dirty = false;
    return true;
  }
};
