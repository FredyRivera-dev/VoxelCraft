import { createClient, type Client } from "@libsql/client";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";

export function linksEnabled(): boolean {
  const flag = (process.env.GENERATE_LINKS ?? "").trim().toLowerCase();
  const url = process.env.TURSO_DATABASE_URL ?? "";
  const hasAuth = !!process.env.TURSO_AUTH_TOKEN || url.startsWith("file:");
  return ["true", "1", "yes", "on"].includes(flag) && url !== "" && hasAuth;
}

function num(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

export function limits() {
  return {
    maxBytes: num("LINKS_MAX_BYTES", 4 * 1024 * 1024),
    maxJsonBytes: num("LINKS_MAX_JSON_BYTES", 64 * 1024 * 1024),
    maxChunks: num("LINKS_MAX_CHUNKS", 20000),
    ttlDays: num("LINKS_TTL_DAYS", 90),
    createPerHour: num("LINKS_RATE_CREATE_PER_HOUR", 20),
    updatePerHour: num("LINKS_RATE_UPDATE_PER_HOUR", 120),
  };
}

let client: Client | null = null;
let ready: Promise<void> | null = null;

async function db(): Promise<Client> {
  if (!client) {
    client = createClient({
      url: process.env.TURSO_DATABASE_URL as string,
      authToken: process.env.TURSO_AUTH_TOKEN,
    });
  }
  if (!ready) {
    const c = client;
    ready = c
      .batch(
        [
          `CREATE TABLE IF NOT EXISTS worlds (
            id TEXT PRIMARY KEY,
            data BLOB NOT NULL,
            edit_hash TEXT NOT NULL,
            size INTEGER NOT NULL,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
          )`,
          "CREATE INDEX IF NOT EXISTS worlds_updated_at ON worlds(updated_at)",
          `CREATE TABLE IF NOT EXISTS link_limits (
            key TEXT NOT NULL,
            bucket INTEGER NOT NULL,
            count INTEGER NOT NULL,
            PRIMARY KEY (key, bucket)
          )`,
        ],
        "write",
      )
      .then(() => undefined)
      .catch((error) => {
        ready = null;
        throw error;
      });
  }
  await ready;
  return client;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export const isValidId = (id: string) => /^[A-Za-z0-9_-]{8,32}$/.test(id);
export const isValidToken = (token: string) => /^[A-Za-z0-9_-]{32,128}$/.test(token);
const newId = () => randomBytes(9).toString("base64url");
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export function clientKey(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  const ip = forwarded || request.headers.get("x-real-ip") || "unknown";
  return createHash("sha256").update(ip).digest("hex").slice(0, 32);
}

export async function allowRequest(action: "create" | "update", key: string): Promise<boolean> {
  const c = await db();
  const bucket = Math.floor(Date.now() / HOUR_MS);
  const result = await c.execute({
    sql: `INSERT INTO link_limits (key, bucket, count) VALUES (?, ?, 1)
          ON CONFLICT(key, bucket) DO UPDATE SET count = count + 1
          RETURNING count`,
    args: [`${action}:${key}`, bucket],
  });
  const count = Number(result.rows[0]?.count ?? 1);
  const max = action === "create" ? limits().createPerHour : limits().updatePerHour;
  return count <= max;
}

export type PayloadCheck = { ok: true } | { ok: false; status: number; error: string };

export function checkPayload(buf: Buffer): PayloadCheck {
  const max = limits();
  if (buf.length === 0) return { ok: false, status: 400, error: "Empty body" };
  if (buf.length > max.maxBytes) return { ok: false, status: 413, error: "World is too large to share" };
  let text: string;
  try {
    const gzipped = buf[0] === 0x1f && buf[1] === 0x8b;
    text = (gzipped ? gunzipSync(buf, { maxOutputLength: max.maxJsonBytes }) : buf).toString("utf8");
  } catch {
    return { ok: false, status: 400, error: "Invalid compressed data" };
  }
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, error: "Invalid JSON" };
  }
  const world = data as { version?: unknown; seed?: unknown; chunks?: unknown } | null;
  const validSeed = typeof world?.seed === "string" || typeof world?.seed === "number";
  if (!world || typeof world !== "object" || (world.version !== 1 && world.version !== 2) || !validSeed || !Array.isArray(world.chunks)) {
    return { ok: false, status: 422, error: "Not a Voxelcraft world" };
  }
  if (world.chunks.length > max.maxChunks) return { ok: false, status: 422, error: "Too many chunks" };
  return { ok: true };
}

export async function createWorld(data: Buffer, editToken: string): Promise<string> {
  const c = await db();
  const now = Date.now();
  await c.execute({ sql: "DELETE FROM worlds WHERE updated_at < ?", args: [now - limits().ttlDays * DAY_MS] });
  await c.execute({ sql: "DELETE FROM link_limits WHERE bucket < ?", args: [Math.floor(now / HOUR_MS) - 48] });
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = newId();
    try {
      await c.execute({
        sql: "INSERT INTO worlds (id, data, edit_hash, size, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)",
        args: [id, new Uint8Array(data), hashToken(editToken), data.length, now, now],
      });
      return id;
    } catch (error) {
      if (attempt === 4) throw error;
    }
  }
  throw new Error("Could not allocate a world id");
}

export async function readWorld(id: string): Promise<Buffer | null> {
  const c = await db();
  const result = await c.execute({
    sql: "SELECT data FROM worlds WHERE id = ? AND updated_at >= ?",
    args: [id, Date.now() - limits().ttlDays * DAY_MS],
  });
  const row = result.rows[0];
  if (!row) return null;
  return Buffer.from(row.data as ArrayBuffer);
}

export async function updateWorld(id: string, editToken: string, data: Buffer): Promise<"ok" | "missing" | "forbidden"> {
  const c = await db();
  const result = await c.execute({
    sql: "SELECT edit_hash FROM worlds WHERE id = ? AND updated_at >= ?",
    args: [id, Date.now() - limits().ttlDays * DAY_MS],
  });
  const row = result.rows[0];
  if (!row) return "missing";
  const stored = Buffer.from(String(row.edit_hash));
  const given = Buffer.from(hashToken(editToken));
  if (stored.length !== given.length || !timingSafeEqual(stored, given)) return "forbidden";
  await c.execute({
    sql: "UPDATE worlds SET data = ?, size = ?, updated_at = ? WHERE id = ?",
    args: [new Uint8Array(data), data.length, Date.now(), id],
  });
  return "ok";
}
