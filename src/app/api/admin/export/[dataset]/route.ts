import { NextRequest, NextResponse } from "next/server";
import { getAdminUser } from "@/lib/admin-auth";
import { can } from "@/lib/admin-users";
import { addAudit, actorName } from "@/lib/audit";
import { DATASETS, buildCsv, exportName, isDataset, parseExportOpts, zip, type Dataset } from "@/lib/data-export";

// CSV downloads for data mining / ads analysis.
//   /api/admin/export/whatsapp-quote?from=2026-11-01&to=2026-11-30   → one CSV (one admin card)
//   /api/admin/export/all   → a ZIP with one CSV per admin card the user may see (no summaries,
//                             so no record is in two files)
// Optional: from / to (YYYY-MM-DD, South African time), test=1 to include staff test rows.
// Each download is noted in the admin history (customer data leaving the site).
export async function GET(req: NextRequest, { params }: { params: Promise<{ dataset: string }> }) {
  const { dataset } = await params;
  const user = await getAdminUser();
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const opts = parseExportOpts(req.nextUrl.searchParams);
  const range = opts.from || opts.to ? req.nextUrl.searchParams.toString() : "all time";

  if (dataset === "all") {
    const allowed = (Object.keys(DATASETS) as Dataset[]).filter((d) => DATASETS[d].zip && can(user.role, DATASETS[d].perm));
    if (!allowed.length) return NextResponse.json({ error: "forbidden" }, { status: 403 });
    const files = await Promise.all(allowed.map(async (d) => ({ name: exportName(d, opts, "csv"), data: await buildCsv(d, opts) })));
    await addAudit({ entity: "export", entityId: "all", action: "export", summary: `Downloaded data export (ZIP: ${allowed.join(", ")}; ${range})`, actor: actorName(user) });
    return new NextResponse(new Uint8Array(zip(files)), {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${exportName("data-export", opts, "zip")}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  if (!isDataset(dataset)) return NextResponse.json({ error: "not found" }, { status: 404 });
  if (!can(user.role, DATASETS[dataset].perm)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  const csv = await buildCsv(dataset, opts);
  await addAudit({ entity: "export", entityId: dataset, action: "export", summary: `Downloaded ${DATASETS[dataset].label} CSV (${range})`, actor: actorName(user) });
  return new NextResponse(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportName(dataset, opts, "csv")}"`,
      "Cache-Control": "no-store",
    },
  });
}
