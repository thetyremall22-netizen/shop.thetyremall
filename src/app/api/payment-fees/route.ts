import { NextResponse, connection } from "next/server";
import { activeFeeRules } from "@/lib/payment-fees";

// The processing fees currently switched on, so the checkout page can show the
// fee line as soon as the customer picks a payment method. Display only: the
// amount charged is always worked out again on the server.
export async function GET() {
  await connection(); // always the live setting, never a build-time copy
  return NextResponse.json({ fees: await activeFeeRules() }, { headers: { "Cache-Control": "no-store" } });
}
