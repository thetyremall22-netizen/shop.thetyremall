// Payment processing fee: the gateway's percentage (and optional fixed amount)
// passed on to the customer, set per gateway in Admin → Payments → Processing
// fees. Pure maths, used by both the checkout page (to show the fee line) and
// the server (which works out the amount actually charged — never the browser).
import type { OrderTotals } from "./totals";

/** Gateways a processing fee can be set for. Peach is listed ahead of its
 *  integration so its rate can be saved now; it applies once Peach is live. */
export const FEE_GATEWAYS = [
  { key: "payfast", name: "PayFast" },
  { key: "peach", name: "Peach Payments" },
  { key: "happypay", name: "HappyPay" },
] as const;
export type FeeGateway = (typeof FEE_GATEWAYS)[number]["key"];

export interface FeeRule {
  /** e.g. 4.6 for 4.6% */
  percent: number;
  /** Fixed amount per payment, in cents (0 = none). */
  fixedCents: number;
  /** Wording on the checkout / invoice line. */
  label: string;
}

export const MAX_FEE_PERCENT = 20;

/**
 * The fee to add so that, after the gateway takes `percent` of the WHOLE amount
 * charged (the fee included) plus its fixed amount, The Tyre Mall still
 * receives the full `baseCents`:  charged = (base + fixed) / (1 − percent).
 * Rounded up to the cent so Tyre Mall is never short. 0 when there's nothing to pay.
 */
export function processingFee(baseCents: number, rule: FeeRule | null | undefined): number {
  if (!rule || !(baseCents > 0)) return 0;
  const pct = Math.min(Math.max(Number(rule.percent) || 0, 0), MAX_FEE_PERCENT) / 100;
  const fixed = Math.max(0, Math.round(Number(rule.fixedCents) || 0));
  if (pct === 0 && fixed === 0) return 0;
  const charged = Math.ceil((baseCents + fixed) / (1 - pct) - 1e-9);
  return Math.max(0, charged - baseCents);
}

/** Order totals with the fee for the chosen gateway (any earlier fee replaced). */
export function applyProcessingFee(t: OrderTotals, rule: FeeRule | null | undefined): OrderTotals {
  const base = Math.max(0, t.total - (t.processingFee ?? 0));
  const fee = processingFee(base, rule);
  const out: OrderTotals = { ...t, total: base };
  delete out.processingFee; delete out.processingFeeLabel; delete out.processingFeePercent; delete out.processingFeeFixed;
  if (fee > 0 && rule) {
    out.processingFee = fee;
    out.processingFeeLabel = rule.label;
    out.processingFeePercent = rule.percent;
    if (rule.fixedCents > 0) out.processingFeeFixed = rule.fixedCents;
    out.total = base + fee;
  }
  return out;
}

/** Order value for Google Ads / Analytics: the fee isn't Tyre Mall income. */
export function totalWithoutFee(t: { total: number; processingFee?: number }): number {
  return Math.max(0, t.total - (t.processingFee ?? 0));
}
