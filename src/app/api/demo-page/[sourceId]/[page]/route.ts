import { NextResponse } from "next/server";
import { detectImage } from "@/lib/scan/image";
import { readFile } from "@/server/files";
import { getCurrentUser, getRepo } from "@/server/session";

// Demo mode only: serves a demo student's own page picture (Supabase hands out signed links instead).
export async function GET(_req: Request, ctx: RouteContext<"/api/demo-page/[sourceId]/[page]">) {
  const user = await getCurrentUser();
  if (!user?.demo) return new NextResponse("Not found", { status: 404 });
  const { sourceId, page } = await ctx.params;
  const n = Number(page);
  const repo = await getRepo();
  const pages = Number.isInteger(n) ? await repo.listScanPages(sourceId).catch(() => []) : [];
  const row = pages.find((p) => p.page === n);
  const bytes = row?.imagePath ? await readFile(user, row.imagePath) : null;
  const mime = bytes ? detectImage(bytes) : null;
  if (!bytes || !mime) return new NextResponse("Not found", { status: 404 });
  return new NextResponse(Buffer.from(bytes), {
    headers: {
      "Content-Type": mime,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
    },
  });
}
