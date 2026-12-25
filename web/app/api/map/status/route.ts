import { NextResponse } from "next/server";
import { getUser } from "@/lib/auth";
import { localMapReady } from "@/lib/map-file";
import { chooseBasemap } from "@/lib/map-range";

export const dynamic = "force-dynamic";

export async function GET() {
  const u = await getUser();
  if (!u) return NextResponse.json({ error: "sign in" }, { status: 401 });
  const local = chooseBasemap(await localMapReady()) === "local";
  return NextResponse.json({ local });
}
