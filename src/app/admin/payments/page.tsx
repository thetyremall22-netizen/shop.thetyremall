import { requirePermission } from "@/lib/admin-auth";
import { AdminShell } from "@/components/admin/AdminShell";
import { PaymentsManager } from "@/components/admin/PaymentsManager";
import { listGatewayStatus } from "@/lib/payments";
import { ProcessingFeesManager } from "@/components/admin/ProcessingFeesManager";
import { listFeeSettings } from "@/lib/payment-fees";
import { listAudit } from "@/lib/audit";
import { AuditHistory } from "@/components/admin/AuditHistory";

export const instant = false;

export default async function AdminPayments() {
  await requirePermission("settings.manage");
  const [gateways, fees, feeHistory] = await Promise.all([listGatewayStatus(), listFeeSettings(), listAudit("settings", "payment-fees", 30)]);
  return (
    <AdminShell>
      <h1 className="font-display text-3xl">Payments</h1>
      <p className="mt-1 text-sm text-muted">Enable and configure payment gateways. Credentials are encrypted and never shown again — leave a secret field blank to keep its current value. Switching a gateway on/off or changing keys takes effect immediately, no deploy.</p>
      <div className="mt-6 max-w-4xl space-y-5">
        <ProcessingFeesManager settings={fees} notes={{ peach: "Peach Payments isn't connected to checkout yet. Its fee can be saved now and applies once Peach goes live." }} />
        <PaymentsManager gateways={gateways} />
        <AuditHistory entries={feeHistory} title="Processing fee changes" empty="No processing fee changes yet." />
      </div>
    </AdminShell>
  );
}
