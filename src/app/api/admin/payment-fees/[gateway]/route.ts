import { NextRequest, NextResponse } from "next/server";
import { authorize } from "@/lib/admin-auth";
import { addAudit, actorName } from "@/lib/audit";
import { saveFeeSetting, type FeeSetting } from "@/lib/payment-fees";

const describe = (s: FeeSetting) =>
  `${s.enabled ? "ON" : "off"} · ${s.percent}%${s.fixedCents ? ` + R${(s.fixedCents / 100).toFixed(2)}` : ""} · “${s.label}”`;

/** Save one gateway's processing-fee setting (Admin → Payments). */
export async function PATCH(req: NextRequest, { params }: { params: Promise<{ gateway: string }> }) {
  const actor = await authorize("settings.manage");
  if (!actor) return NextResponse.json({ error: "You don't have permission to change payment settings." }, { status: 403 });
  const { gateway } = await params;
  let b: Record<string, unknown>;
  try { b = (await req.json()) as Record<string, unknown>; } catch { return NextResponse.json({ error: "bad request" }, { status: 400 }); }
  const res = await saveFeeSetting(gateway, { enabled: b.enabled, percent: b.percent, fixedCents: b.fixedCents, label: b.label });
  if (!res.ok) return NextResponse.json({ error: res.error }, { status: 400 });
  if (describe(res.before) !== describe(res.after)) {
    await addAudit({
      entity: "settings", entityId: "payment-fees", action: "edit", actor: actorName(actor),
      summary: `${res.after.name} processing fee: ${describe(res.before)} → ${describe(res.after)}`,
      before: { ...res.before }, after: { ...res.after },
    }).catch(() => {});
  }
  return NextResponse.json({ ok: true, setting: res.after });
}
