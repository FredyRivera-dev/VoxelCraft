import { connection } from "next/server";
import {
  allowRequest,
  checkPayload,
  clientKey,
  isValidId,
  isValidToken,
  limits,
  linksEnabled,
  readWorld,
  updateWorld,
} from "@/lib/server/links";

const noStore = { "cache-control": "no-store" };

export async function GET(_request: Request, ctx: RouteContext<"/api/worlds/[id]">) {
  await connection();
  const { id } = await ctx.params;
  if (!linksEnabled() || !isValidId(id)) return Response.json({ error: "Not found" }, { status: 404, headers: noStore });
  try {
    const data = await readWorld(id);
    if (!data) return Response.json({ error: "World not found or expired" }, { status: 404, headers: noStore });
    return new Response(new Uint8Array(data), { headers: { ...noStore, "content-type": "application/octet-stream" } });
  } catch (error) {
    console.error("read world failed", error);
    return Response.json({ error: "Storage error" }, { status: 500, headers: noStore });
  }
}

export async function PUT(request: Request, ctx: RouteContext<"/api/worlds/[id]">) {
  const { id } = await ctx.params;
  if (!linksEnabled() || !isValidId(id)) return Response.json({ error: "Not found" }, { status: 404, headers: noStore });

  const token = request.headers.get("x-edit-token") ?? "";
  if (!isValidToken(token)) return Response.json({ error: "Missing or invalid edit token" }, { status: 400, headers: noStore });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limits().maxBytes) return Response.json({ error: "World is too large to share" }, { status: 413, headers: noStore });

  try {
    if (!(await allowRequest("update", clientKey(request)))) {
      return Response.json({ error: "Too many updates, try again later" }, { status: 429, headers: { ...noStore, "retry-after": "600" } });
    }
    const body = Buffer.from(await request.arrayBuffer());
    const check = checkPayload(body);
    if (!check.ok) return Response.json({ error: check.error }, { status: check.status, headers: noStore });
    const result = await updateWorld(id, token, body);
    if (result === "missing") return Response.json({ error: "World not found or expired" }, { status: 404, headers: noStore });
    if (result === "forbidden") return Response.json({ error: "Not the owner of this world" }, { status: 403, headers: noStore });
    return Response.json({ ok: true }, { headers: noStore });
  } catch (error) {
    console.error("update world failed", error);
    return Response.json({ error: "Storage error" }, { status: 500, headers: noStore });
  }
}
