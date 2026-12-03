import "server-only";
import { libsql } from "./db";
import { FEE_GATEWAYS, MAX_FEE_PERCENT, type FeeGateway, type FeeRule } from "./processing-fee";

// Processing-fee settings per gateway (Admin → Payments → Processing fees).
// Its own table, so nothing about the gateways' credentials or existing orders
// changes. Every switch starts OFF: no fee is charged until staff turn one on.

export interface FeeSetting {
  gateway: FeeGateway;
  name: string;
  enabled: boolean;
  percent: number;
  fixedCents: number;
  label: string;
  updatedAt: number;
}

const DEFAULT_LABEL: Record<FeeGateway, string> = {
  payfast: "PayFast processing fee",
  peach: "Peach Payments processing fee",
  happypay: "HappyPay processing fee",
};

let ensured = false;
async function ensureTable() {
  if (ensured) return;
  await libsql.execute(`CREATE TABLE IF NOT EXISTS payment_fees (
    gateway TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL DEFAULT 0,
    percent REAL NOT NULL DEFAULT 0,
    fixed_cents INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL DEFAULT 0
  )`);
  ensured = true;
}

export function isFeeGateway(key: string): key is FeeGateway {
  return FEE_GATEWAYS.some((g) => g.key === key);
}

/** All gateways' fee settings (defaults — off — for any never saved). */
export async function listFeeSettings(): Promise<FeeSetting[]> {
  const saved = new Map<string, Record<string, unknown>>();
  try {
    await ensureTable();
    const r = await libsql.execute("SELECT * FROM payment_fees");
    for (const row of r.rows as unknown as Record<string, unknown>[]) saved.set(String(row.gateway), row);
  } catch (e) { console.error("[payment-fees] read failed:", (e as Error).message); }
  return FEE_GATEWAYS.map((g) => {
    const row = saved.get(g.key);
    return {
      gateway: g.key, name: g.name,
      enabled: Number(row?.enabled ?? 0) === 1,
      percent: Number(row?.percent ?? 0) || 0,
      fixedCents: Number(row?.fixed_cents ?? 0) || 0,
      label: String(row?.label || "") || DEFAULT_LABEL[g.key],
      updatedAt: Number(row?.updated_at ?? 0) || 0,
    };
  });
}

/** The fee rule to charge for a payment method, or null (switched off, not a
 *  fee gateway, nothing set, or the settings couldn't be read — fail to no fee). */
export async function feeRuleFor(method: string): Promise<FeeRule | null> {
  if (!isFeeGateway(method)) return null;
  const s = (await listFeeSettings()).find((x) => x.gateway === method);
  if (!s || !s.enabled || (s.percent <= 0 && s.fixedCents <= 0)) return null;
  return { percent: s.percent, fixedCents: s.fixedCents, label: s.label };
}

/** Every switched-on rule, for the checkout page to show the fee line. */
export async function activeFeeRules(): Promise<Partial<Record<FeeGateway, FeeRule>>> {
  const out: Partial<Record<FeeGateway, FeeRule>> = {};
  for (const s of await listFeeSettings()) {
    if (s.enabled && (s.percent > 0 || s.fixedCents > 0)) out[s.gateway] = { percent: s.percent, fixedCents: s.fixedCents, label: s.label };
  }
  return out;
}

export async function saveFeeSetting(gateway: string, input: { enabled?: unknown; percent?: unknown; fixedCents?: unknown; label?: unknown }): Promise<{ ok: true; before: FeeSetting; after: FeeSetting } | { ok: false; error: string }> {
  if (!isFeeGateway(gateway)) return { ok: false, error: "Unknown payment gateway." };
  const before = (await listFeeSettings()).find((s) => s.gateway === gateway)!;
  const percent = input.percent === undefined ? before.percent : Number(input.percent);
  if (!Number.isFinite(percent) || percent < 0 || percent > MAX_FEE_PERCENT) return { ok: false, error: `The percentage must be between 0 and ${MAX_FEE_PERCENT}.` };
  const fixedCents = input.fixedCents === undefined ? before.fixedCents : Math.round(Number(input.fixedCents));
  if (!Number.isFinite(fixedCents) || fixedCents < 0 || fixedCents > 100_000) return { ok: false, error: "The fixed amount must be between R0 and R1,000." };
  const label = input.label === undefined ? before.label : String(input.label).trim().slice(0, 80) || DEFAULT_LABEL[gateway];
  const enabled = input.enabled === undefined ? before.enabled : input.enabled === true;
  if (enabled && percent <= 0 && fixedCents <= 0) return { ok: false, error: "Enter a percentage (or fixed amount) before switching the fee on." };
  await ensureTable();
  const now = Date.now();
  await libsql.execute({
    sql: `INSERT INTO payment_fees (gateway, enabled, percent, fixed_cents, label, updated_at) VALUES (?,?,?,?,?,?)
          ON CONFLICT(gateway) DO UPDATE SET enabled=excluded.enabled, percent=excluded.percent, fixed_cents=excluded.fixed_cents, label=excluded.label, updated_at=excluded.updated_at`,
    args: [gateway, enabled ? 1 : 0, Math.round(percent * 1000) / 1000, fixedCents, label, now],
  });
  return { ok: true, before, after: { ...before, enabled, percent: Math.round(percent * 1000) / 1000, fixedCents, label, updatedAt: now } };
}
