"use client";

import { useState } from "react";

export interface ExportItem { key: string; label: string; desc: string; group: string }

const sast = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: "Africa/Johannesburg" });

/** Admin → Settings → Data export: pick a period, then download one CSV or all of them (ZIP). */
export function DataExportPanel({ items }: { items: ExportItem[] }) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [test, setTest] = useState(false);

  const qs = new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}), ...(test ? { test: "1" } : {}) }).toString();
  const href = (key: string) => `/api/admin/export/${key}${qs ? `?${qs}` : ""}`;

  const preset = (p: "all" | "month" | "last-month" | "30" | "90") => {
    const now = new Date();
    if (p === "all") { setFrom(""); setTo(""); return; }
    if (p === "30" || p === "90") { setFrom(sast(new Date(now.getTime() - (Number(p) - 1) * 86400_000))); setTo(sast(now)); return; }
    const [y, m] = sast(now).split("-").map(Number);
    const first = (yy: number, mm: number) => `${yy}-${String(mm).padStart(2, "0")}-01`;
    if (p === "month") { setFrom(first(y, m)); setTo(sast(now)); return; }
    const py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
    const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    setFrom(first(py, pm)); setTo(`${py}-${String(pm).padStart(2, "0")}-${last}`);
  };
  const chip = "rounded-full border border-line px-3 py-1 text-xs font-semibold text-muted hover:border-volt hover:text-fg";

  return (
    <section className="card mt-6 p-5">
      <h2 className="font-display text-lg">Data export (CSV)</h2>
      <p className="mt-1 text-sm text-muted">
        One spreadsheet per card in the admin, named after it (WhatsApp quote, Tyrone chat, Call taps…), so each record is in one file only.
        Every file starts with a Record ID and a \u201cCame in via\u201d column, and includes where the person came from (Google Ads, Google search,
        AI assistant…), the campaign and the Google click ID. Times are South African time; amounts are in rand.
      </p>

      <div className="mt-4 flex flex-wrap items-end gap-3">
        <label className="text-xs font-semibold text-muted">From
          <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} className="mt-1 block h-10 rounded-lg border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-volt" />
        </label>
        <label className="text-xs font-semibold text-muted">To
          <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} className="mt-1 block h-10 rounded-lg border border-line bg-surface-2 px-3 text-sm text-fg outline-none focus:border-volt" />
        </label>
        <div className="flex flex-wrap gap-1.5 pb-1.5">
          <button type="button" className={chip} onClick={() => preset("all")}>All time</button>
          <button type="button" className={chip} onClick={() => preset("month")}>This month</button>
          <button type="button" className={chip} onClick={() => preset("last-month")}>Last month</button>
          <button type="button" className={chip} onClick={() => preset("30")}>Last 30 days</button>
          <button type="button" className={chip} onClick={() => preset("90")}>Last 90 days</button>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted">{from || to ? `Period: ${from || "the start"} to ${to || "today"}.` : "Period: all time."}</p>
      <label className="mt-2 flex items-center gap-2 text-xs text-muted">
        <input type="checkbox" checked={test} onChange={(e) => setTest(e.target.checked)} /> Include test orders and leads (made by staff while logged in)
      </label>

      <a href={href("all")} className="btn btn-volt mt-4 h-11 px-5 text-sm">Download everything (one ZIP of all CSVs)</a>

      {[...new Set(items.map((i) => i.group))].map((g) => (
        <div key={g} className="mt-5">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">{g}</h3>
          <ul className="mt-2 divide-y divide-line rounded-xl border border-line">
            {items.filter((i) => i.group === g).map((i) => (
              <li key={i.key} className="flex flex-wrap items-center justify-between gap-3 p-3">
                <div className="min-w-0 flex-1">
                  <div className="text-sm font-semibold text-fg">{i.label}</div>
                  <div className="text-xs text-muted">{i.desc}</div>
                </div>
                <a href={href(i.key)} className="btn btn-dark h-9 shrink-0 px-3 text-xs">Download CSV</a>
              </li>
            ))}
          </ul>
        </div>
      ))}
      <p className="mt-3 text-xs text-muted">
        The three Tyrone files describe the same chats in different ways: <b>Tyrone chat</b> is the people who left details (use this one for a CRM),
        <b> Tyrone conversations</b> is one row per chat session, and <b>Tyrone questions</b> is every question typed. They are linked by the
        \u201cTyrone conversation ID\u201d / \u201cTyrone chat lead ID\u201d columns.
      </p>
      <p className="mt-3 text-xs text-muted">These files contain customer names, emails and phone numbers. Keep them private, and delete them when you are done. Each download is recorded in the admin history.</p>
    </section>
  );
}
