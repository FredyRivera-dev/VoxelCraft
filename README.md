# Voxelcraft

Minecraft-style voxel game that runs entirely in the browser, with no server. Built with Next.js and Three.js.

## Based on

- [bridge-mind/voxelcraft](https://github.com/bridge-mind/voxelcraft) (MIT): the original single-file `index.html` game. This project is a port of it to Next.js, split into ES modules. The game logic is kept the same. The original license is in `lib/voxelcraft/LICENSE`.
- [Three.js](https://threejs.org) (pinned to `0.128.0`, the version the original uses) and [JSZip](https://stuk.github.io/jszip/) for rendering and save compression.

## Layout

```
app/
  page.tsx                  Renders the game
  layout.tsx                Layout and metadata
components/voxelcraft/
  VoxelcraftGame.tsx        UI (menus, HUD) and game lifecycle
  voxelcraft.css            Styles, scoped to .vc-root
lib/voxelcraft/
  01-utilities.js           Utilities and event bus
  02-registry.js            Blocks and items
  03-recipes.js             Crafting and smelting
  04-procedural-textures.js Code-generated textures
  05-atlas.js               Texture atlas and resource packs
  06-world.js               Chunks and blocks
  07-terrain.js             Terrain generation
  08-lighting.js            Lighting
  09-meshing.js             Mesh generation
  10-chunk-manager.js       Chunk loading and unloading
  11-player.js              Physics, controls and survival
  12-interaction.js         Mining, placing and using blocks
  13-inventory.js           Inventory and container screens
  14-entities.js            Items, arrows, TNT and particles
  15-mobs.js                Mobs
  16-simulation.js          Fluids, fire, crops and redstone
  17-sky.js                 Day/night cycle and weather
  18-hud-persistence.js     HUD, saving and menus
  19-game.js                Bootstrap and main loop
  20-touch.js               Touch controls (landscape only)
  lifecycle.js              Listener registry and cleanup
  index.js                  Entry point (startVoxelcraft)
```

## Usage

```bash
npm install
npm run dev
```

The world is saved to `localStorage`, storing only the blocks you changed (the rest regenerates from the seed). Touch devices get on-screen controls in landscape. From the pause menu (Esc) you can export or import a JSON file, or copy a link that opens the world directly (`#game=...`).
