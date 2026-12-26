import { NextResponse } from "next/server";
import { readJsonObject } from "@/src/lib/api-json";
import {
  clearParserOverride,
  listParserOverrides,
  setParserOverride
} from "@/src/lib/parser-overrides";

export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json({ overrides: listParserOverrides() });
}

export async function POST(request: Request) {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const body = parsed.body;

  const path = typeof body.path === "string" ? body.path.trim() : "";
  if (!path) return NextResponse.json({ error: "path is required" }, { status: 400 });

  const excluded = body.excluded === true;
  const parserId =
    !excluded && typeof body.parserId === "string" && body.parserId.trim()
      ? body.parserId.trim()
      : undefined;
  const note = typeof body.note === "string" && body.note.trim() ? body.note.trim() : undefined;

  if (!excluded && !parserId) {
    return NextResponse.json({ error: "parserId or excluded must be provided" }, { status: 400 });
  }

  try {
    const override = setParserOverride({ path, parserId, excluded, note });
    return NextResponse.json({ override });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to set parser override" },
      { status: 400 }
    );
  }
}

export async function DELETE(request: Request) {
  const parsed = await readJsonObject(request);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }
  const path = typeof parsed.body.path === "string" ? parsed.body.path.trim() : "";
  if (!path) return NextResponse.json({ error: "path is required" }, { status: 400 });
  const removed = clearParserOverride(path);
  return NextResponse.json({ removed, path });
}
