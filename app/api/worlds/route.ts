import {
  allowRequest,
  checkPayload,
  clientKey,
  createWorld,
  isValidToken,
  limits,
  linksEnabled,
} from "@/lib/server/links";

const noStore = { "cache-control": "no-store" };

export async function POST(request: Request) {
  if (!linksEnabled()) return Response.json({ error: "Links are disabled" }, { status: 404, headers: noStore });

  const token = request.headers.get("x-edit-token") ?? "";
  if (!isValidToken(token)) return Response.json({ error: "Missing or invalid edit token" }, { status: 400, headers: noStore });

  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > limits().maxBytes) return Response.json({ error: "World is too large to share" }, { status: 413, headers: noStore });

  try {
    if (!(await allowRequest("create", clientKey(request)))) {
      return Response.json({ error: "Too many links created, try again later" }, { status: 429, headers: { ...noStore, "retry-after": "3600" } });
    }
    const body = Buffer.from(await request.arrayBuffer());
    const check = checkPayload(body);
    if (!check.ok) return Response.json({ error: check.error }, { status: check.status, headers: noStore });
    const id = await createWorld(body, token);
    return Response.json({ id }, { status: 201, headers: noStore });
  } catch (error) {
    console.error("create world failed", error);
    return Response.json({ error: "Storage error" }, { status: 500, headers: noStore });
  }
}
