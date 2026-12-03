"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { processingFee } from "@/lib/processing-fee";

export interface FeeSettingView {
  gateway: string; name: string; enabled: boolean; percent: number; fixedCents: number; label: string; updatedAt: number;
}

const inputCls = "mt-1 h-10 w-full rounded-lg border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-volt";
const zar = (c: number) => "R" + (c / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const EXAMPLE = 1_000_000; // R10,000 order

function FeeRow({ s, note }: { s: FeeSettingView; note?: string }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(s.enabled);
  const [percent, setPercent] = useState(s.percent ? String(s.percent) : "");
  const [fixed, setFixed] = useState(s.fixedCents ? (s.fixedCents / 100).toFixed(2) : "");
  const [label, setLabel] = useState(s.label);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const pct = parseFloat(percent.replace(",", ".")) || 0;
  const fixedCents = Math.round((parseFloat(fixed.replace(",", ".")) || 0) * 100);
  const exampleFee = processingFee(EXAMPLE, { percent: pct, fixedCents, label });

  async function save(nextEnabled = enabled) {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/admin/payment-fees/${s.gateway}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled, percent: pct, fixedCents, label }),
      });
      const d = await res.json().catch(() => ({}));
      if (res.ok) { setEnabled(nextEnabled); setMsg("✓ Saved"); router.refresh(); }
      else setMsg(d.error ?? "Couldn't save.");
    } catch (e) { setMsg((e as Error).message); }
    setBusy(false);
  }

  return (
    <div className="rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-display text-base">{s.name}
          {enabled ? <span className="ml-2 badge badge-pay">customer pays fee</span> : <span className="ml-2 badge badge-muted">off · Tyre Mall pays</span>}
        </h3>
        <label className="flex items-center gap-2 text-sm font-semibold">
          <input type="checkbox" checked={enabled} disabled={busy} onChange={(e) => save(e.target.checked)} className="size-4 accent-volt" />
          Customer pays the processing fee
        </label>
      </div>
      {note && <p className="mt-1 text-xs text-muted">{note}</p>}
      <div className="mt-3 grid gap-3 sm:grid-cols-[120px_140px_1fr]">
        <label className="block">
          <span className="text-xs font-bold uppercase tracking-wide text-muted">Fee %</span>
          <input inputMode="decimal" value={percent} onChange={(e) => { setPercent(e.target.value); setMsg(null); }} placeholder="e.g. 4.6" className={inputCls} />
        </label>
        <label className="block">
          <span className="text-xs font-bold uppercase tracking-wide text-muted">Fixed per payment (R)</span>
          <input inputMode="decimal" value={fixed} onChange={(e) => { setFixed(e.target.value); setMsg(null); }} placeholder="optional" className={inputCls} />
        </label>
        <label className="block">
          <span className="text-xs font-bold uppercase tracking-wide text-muted">Wording at checkout</span>
          <input value={label} maxLength={80} onChange={(e) => { setLabel(e.target.value); setMsg(null); }} className={inputCls} />
        </label>
      </div>
      <p className="mt-2 text-xs text-muted">
        {exampleFee > 0
          ? <>Example: a {zar(EXAMPLE)} order → customer pays <b className="text-fg">{zar(EXAMPLE + exampleFee)}</b> (fee {zar(exampleFee)}); after {s.name} takes its {pct || 0}%{fixedCents ? ` + ${zar(fixedCents)}` : ""}, Tyre Mall receives the full {zar(EXAMPLE)}.</>
          : "Enter the gateway's current rate. Update it here whenever the gateway changes its fees."}
      </p>
      <div className="mt-3 flex items-center gap-3">
        <button onClick={() => save()} disabled={busy} className="btn btn-volt px-5 disabled:opacity-50">{busy ? "Saving…" : "Save"}</button>
        {msg && <span className={`text-sm font-semibold ${msg.startsWith("✓") ? "text-pay" : "text-sale"}`}>{msg}</span>}
      </div>
    </div>
  );
}

export function ProcessingFeesManager({ settings, notes = {} }: { settings: FeeSettingView[]; notes?: Record<string, string> }) {
  return (
    <div className="card p-5">
      <h2 className="font-display text-lg">Processing fees</h2>
      <p className="mt-1 max-w-2xl text-sm text-muted">
        Pass a gateway&apos;s fee on to the customer. When a switch is on, checkout adds a separate &quot;processing fee&quot; line
        as soon as the customer picks that payment method, worked out on the full order (after specials and coupons, including
        delivery and extras) so Tyre Mall still receives 100%. Product, cart and special prices don&apos;t change. Takes effect immediately.
      </p>
      <div className="mt-4 space-y-3">
        {settings.map((s) => <FeeRow key={s.gateway} s={s} note={notes[s.gateway]} />)}
      </div>
    </div>
  );
}
