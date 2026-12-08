"use client";

import { useEffect, useRef } from "react";
import "./voxelcraft.css";

type VoxelcraftHandle = { destroy: () => void };

export default function VoxelcraftGame() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const pristine = root.innerHTML;
    let cancelled = false;
    let handle: VoxelcraftHandle | null = null;

    import("@/lib/voxelcraft").then(({ startVoxelcraft }) => {
      if (cancelled) return;
      handle = startVoxelcraft(root);
    });

    return () => {
      cancelled = true;
      handle?.destroy();
      root.innerHTML = pristine;
    };
  }, []);

  return (
    <div id="app" className="vc-root" ref={rootRef}>
    <canvas id="gl"></canvas>
      <div id="hud">
      <div id="vignette"></div>
      <div id="water-tint"></div>
      <div id="fire-overlay" className="hidden"></div>
      <div id="damage-flash"></div>
      <div id="crosshair"></div>
      <div id="debug"></div>
      <div id="mode"></div>
      <div id="msgs"></div>
      <div id="breakhint"><i></i></div>
      <div id="itemname"></div>
      <canvas id="bars" width="182" height="20"></canvas>
      <div id="hotbar"></div>
    </div>
      <div id="screen" className="overlay hidden"><div className="panel" id="screen-panel"></div></div>
    {/* eslint-disable-next-line @next/next/no-img-element */}
      <div id="cursor-stack"><img alt="" /><span className="cnt"></span></div>
    <div id="tooltip"></div>
      <div id="pause" className="overlay hidden">
      <div className="panel" style={{ minWidth: "560px" }}>
        <h1>Game Menu</h1>
        <div className="row">
          <button className="btn" id="btn-resume">Back to Game</button>
          <button className="btn" id="btn-save">Save World</button>
          <button className="btn" id="btn-load">Load World</button>
          <button className="btn" id="btn-export">Export JSON</button>
          <button className="btn" id="btn-share">Copy Share Link</button>
          <label className="btn" htmlFor="import-file">Import JSON</label>
          <input type="file" id="import-file" accept=".json" className="hidden" />
        </div>
        <div className="row">
          <button className="btn" id="btn-mode">Toggle Creative/Survival</button>
          <button className="btn" id="btn-newworld">New World (title screen)</button>
          <label>Render distance <input type="range" id="rd-slider" min="2" max="12" defaultValue="6" /> <span id="rd-val">6</span></label>
        </div>
        <div className="row">
          <label>Resource pack (.zip): <input type="file" id="pack-file-2" accept=".zip" /></label>
          <button className="btn small" id="btn-unload-pack">Use procedural textures</button>
          <span id="packstatus2" className="warn"></span>
        </div>
        <h2>Controls</h2>
        <div className="controls">
          <div><kbd>W A S D</kbd> move &nbsp; <kbd>Mouse</kbd> look</div>
          <div><kbd>Space</kbd> jump / swim up &nbsp; <kbd>Shift</kbd> sneak / fly down</div>
          <div><kbd>Ctrl</kbd> or double-tap <kbd>W</kbd> sprint</div>
          <div>Double-tap <kbd>Space</kbd> toggle flying (creative)</div>
          <div><kbd>Left click</kbd> mine / attack &nbsp; <kbd>Right click</kbd> place / use / eat</div>
          <div><kbd>1-9</kbd> / <kbd>Scroll</kbd> select hotbar slot</div>
          <div><kbd>E</kbd> inventory &nbsp; <kbd>Q</kbd> drop item &nbsp; <kbd>F</kbd> pick block (creative)</div>
          <div><kbd>G</kbd> toggle creative/survival &nbsp; <kbd>F3</kbd> debug info</div>
          <div><kbd>T</kbd> skip to morning &nbsp; <kbd>R</kbd> toggle weather</div>
          <div><kbd>Esc</kbd> pause / release mouse</div>
          <div>Right-click <b>crafting table</b>, <b>furnace</b>, <b>chest</b>, <b>door</b>, <b>lever</b> to use</div>
          <div><b>Hoe</b> on dirt → farmland; <b>seeds</b> on farmland; <b>shears</b> on sheep</div>
          <div><b>Flint &amp; steel</b> on TNT to ignite; <b>bucket</b> on water/lava</div>
        </div>
        <p className="warn">World auto-saves to localStorage every 60 s. Only the blocks you changed are stored; the rest regenerates from the seed.</p>
      </div>
    </div>
      <div id="death" className="overlay hidden">
      <div className="panel">
        <h1 style={{ color: "#a00" }}>You died!</h1>
        <p id="death-cause">Cause of death</p>
        <button className="btn" id="btn-respawn">Respawn</button>
      </div>
    </div>
      <div id="start" className="overlay">
      <div className="panel" style={{ minWidth: "520px", background: "rgba(40,40,40,0.9)", color: "#ddd" }}>
        <div id="title-logo">VOXELCRAFT</div>
        <div id="title-sub">Minecraft-style voxel game · Next.js · Three.js</div>
        <div className="row">
          <label>Seed: <input type="text" id="seed-input" placeholder="random" style={{ width: "200px" }} /></label>
          <label>Mode:
            <select id="mode-select"><option value="survival">Survival</option><option value="creative">Creative</option></select>
          </label>
          <label>Render: <input type="number" id="rd-input" min="2" max="12" defaultValue="6" style={{ width: "60px" }} /></label>
        </div>
        <div className="row">
          <button className="btn" id="btn-play">Play New World</button>
          <button className="btn" id="btn-continue">Continue Saved World</button>
        </div>
        <div id="dropzone">
          Drop a Minecraft Java resource pack (.zip) here, or
          <label className="btn small" htmlFor="pack-file">Choose .zip</label>
          <input type="file" id="pack-file" accept=".zip" className="hidden" />
          <div id="packstatus">No pack loaded — using procedural textures.</div>
        </div>
        <p style={{ fontSize: "11px", color: "#aaa" }}>Packs can be loaded at any time from the pause menu. OptiFine/CTM/animation metadata is ignored. Works with 16x, 32x, 64x packs.</p>
      </div>
    </div>
      <div id="loading" className="overlay hidden">
      <div className="panel"><h2 id="loadtext">Generating world…</h2><div id="loadbar"><i></i></div></div>
    </div>
    </div>
  );
}
