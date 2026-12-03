"use client";

import { useEffect, useState } from "react";
import { FEE_GATEWAYS, type FeeRule } from "./processing-fee";
import { PAYMENT_METHODS } from "./shop-config";

/** The processing fees switched on in Admin → Payments (empty while loading or
 *  when none are on). For display only: the server works out what's charged. */
export function usePaymentFees(): Partial<Record<string, FeeRule>> {
  const [fees, setFees] = useState<Partial<Record<string, FeeRule>>>({});
  useEffect(() => {
    let live = true;
    fetch("/api/payment-fees", { cache: "no-store" })
      .then((r) => r.json())
      .then((d) => { if (live && d?.fees) setFees(d.fees); })
      .catch(() => {});
    return () => { live = false; };
  }, []);
  return fees;
}

/** "PayFast and HappyPay" — the gateways that currently add a fee AND are
 *  offered at checkout (so Peach is never named before it's live). */
export function feeGatewayNames(fees: Partial<Record<string, FeeRule>>): string {
  const offered = new Set(PAYMENT_METHODS.filter((m) => m.live).map((m) => m.id));
  const names = FEE_GATEWAYS.filter((g) => fees[g.key] && offered.has(g.key)).map((g) => g.name);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
