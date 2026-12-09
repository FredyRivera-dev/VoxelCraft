# Voxelcraft

Minecraft-style voxel game that runs entirely in the browser, with no server. Built with Next.js and Three.js.

## Based on

- [bridge-mind/voxelcraft](https://github.com/bridge-mind/voxelcraft) (MIT): the original single-file `index.html` game. This project is a port of it to Next.js, split into ES modules. The game logic is kept the same. The original license is in `lib/voxelcraft/LICENSE`.
- [Three.js](https://threejs.org) (pinned to `0.128.0`, the version the original uses) and [JSZip](https://stuk.github.io/jszip/) for rendering and save compression.

## Layout

```
app/
  page.tsx                  Renders the game
  api/                      Share link endpoints (links, worlds)
  layout.tsx                Layout and metadata
components/voxelcraft/
  VoxelcraftGame.tsx        UI (menus, HUD) and game lifecycle
  voxelcraft.css            Styles, scoped to .vc-root
lib/server/
  links.ts                  Turso storage, limits and validation for share links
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
  21-cloud.js               Optional online share links
  22-diagnostics.js         On-screen error and graphics-context reporting
  lifecycle.js              Listener registry and cleanup
  index.js                  Entry point (startVoxelcraft)
```

## Usage

```bash
npm install
npm run dev
```

The world is saved to `localStorage`, storing only the blocks you changed (the rest regenerates from the seed). Touch devices get on-screen controls in landscape. From the pause menu (Esc) you can export or import a JSON file, or copy a link that opens the world directly (`#game=...`).

## Online share links (optional)

Copy `.env.example` to `.env.local` and set `GENERATE_LINKS=true`, `TURSO_DATABASE_URL` and `TURSO_AUTH_TOKEN` (server only, never `NEXT_PUBLIC_`). Copy Share Link then uploads the world and copies a short `?w=<id>` link.

- Only the browser that created the link can update it, using a random edit token kept in its `localStorage`. The server stores just a hash of that token. Everyone else opens a local copy.
- The shared copy is updated while you play, only when something changed and at most every 2 minutes.
- Uploads are capped in size, rate limited per IP and expire after 90 days without updates (see `.env.example`).
- Without the flag, or if the server cannot be reached, the button falls back to an offline `#game=` link.
