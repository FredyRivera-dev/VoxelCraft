import { connection } from "next/server";
import { linksEnabled } from "@/lib/server/links";

export async function GET() {
  await connection();
  return Response.json({ enabled: linksEnabled() }, { headers: { "cache-control": "no-store" } });
}
