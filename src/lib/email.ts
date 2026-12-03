import "server-only";
import nodemailer from "nodemailer";
import type { Order } from "./orders";
import { logEmail, type EmailType } from "./email-log";
import { libsql } from "./db";
import type { SiteSettings } from "./settings";
import { getProduct } from "./catalogue";
import { getOrIssueInvoice, type InvoiceInfo } from "./invoices";
import { TOPIC_LABEL, type SupportRequest } from "./support";
import type { WishlistChange } from "./wishlist";
import { getSettingsFresh } from "./settings";

export const SHOP_EMAIL = process.env.SHOP_EMAIL ?? "shop@thetyremall.co.za";

interface ResolvedEmail {
  resendKey: string; host: string; port: number; secure: boolean;
  user: string; pass: string; from: string; cc: string[];
}

/**
 * Resolve email config at CALL time: admin DB settings first, then env vars,
 * then sensible defaults.
 *
 * NOTE: on the self-hosted standalone build, BOTH this module's top-level
 * `process.env` reads AND Next's `"use cache"` getters (getSettings) are frozen
 * at build time. So we read the admin-saved email settings with a DIRECT,
 * uncached DB query here — that reflects live admin edits. (env is still read as
 * a fallback for Vercel, where it works at build + runtime.)
 */
async function emailConfig(): Promise<ResolvedEmail> {
  let e: Partial<SiteSettings["email"]> = {};
  try {
    const r = await libsql.execute({ sql: "SELECT value FROM settings WHERE key = 'email' LIMIT 1", args: [] });
    const raw = r.rows[0]?.value;
    if (raw) e = JSON.parse(String(raw)) as Partial<SiteSettings["email"]>;
  } catch { /* table/row missing — fall back to env */ }
  const pick = (dbv: string | undefined, env: string | undefined, def = "") =>
    (dbv && dbv.trim()) || (env && env.trim()) || def;
  return {
    resendKey: pick(e.resendApiKey, process.env.RESEND_API_KEY),
    host: pick(e.smtpHost, process.env.SMTP_HOST),
    port: Number((e.smtpPort ? String(e.smtpPort) : "") || process.env.SMTP_PORT || 587),
    secure: typeof e.smtpSecure === "boolean" ? e.smtpSecure : process.env.SMTP_SECURE === "true",
    user: pick(e.smtpUser, process.env.SMTP_USER),
    pass: pick(e.smtpPass, process.env.SMTP_PASS),
    from: pick(e.mailFrom, process.env.MAIL_FROM, "The Tyre Mall <shop@thetyremall.co.za>"),
    cc: pick(e.emailCc, process.env.EMAIL_CC, "").split(",").map((s) => s.trim()).filter(Boolean),
  };
}

export async function emailConfigured(): Promise<boolean> {
  const c = await emailConfig();
  return Boolean(c.resendKey || (c.host && c.user && c.pass));
}

async function sendViaResend(cfg: ResolvedEmail, to: string, subject: string, html: string, cc: string[]): Promise<void> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.resendKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: cfg.from, to: [to], ...(cc.length ? { cc } : {}), subject, html }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`Resend ${res.status}: ${body.slice(0, 300)}`);
  }
}

export interface MailMeta {
  type?: EmailType;
  orderRef?: string | null;
  resend?: boolean;
  /** Always include the shop address in CC, even if EMAIL_CC is cleared. */
  ccShop?: boolean;
  /** Send with NO CC at all (e.g. password resets — never copy the shop). */
  noCc?: boolean;
}

export async function sendMail(to: string, subject: string, html: string, meta: MailMeta = {}): Promise<void> {
  const type = meta.type ?? "custom";
  const orderRef = meta.orderRef ?? null;
  const resend = meta.resend ?? false;

  const cfg = await emailConfig();
  const configured = Boolean(cfg.resendKey || (cfg.host && cfg.user && cfg.pass));
  if (!configured) {
    console.warn(`[email] not configured (set it in Admin → Settings → Email, or RESEND_API_KEY / SMTP_*) — skipped "${subject}" to ${to}`);
    await logEmail({ toAddr: to, subject, html, type, orderRef, status: "skipped", provider: "none", resend });
    return;
  }
  const ccSet = new Set(meta.noCc ? [] : cfg.cc);
  if (meta.ccShop && !meta.noCc) ccSet.add(SHOP_EMAIL);
  const cc = [...ccSet].filter((a) => a.toLowerCase() !== to.toLowerCase());
  const provider = cfg.resendKey ? "resend" : "smtp";
  try {
    if (cfg.resendKey) await sendViaResend(cfg, to, subject, html, cc);
    else {
      // When sending through the mail server on the SAME machine (localhost),
      // its TLS cert is issued for the server's real hostname, not "localhost",
      // so default cert validation would reject the STARTTLS handshake. Relaxing
      // it is safe here because the connection never leaves the box. External
      // hosts (Microsoft 365, Resend SMTP, etc.) stay fully validated.
      const isLocal = /^(localhost|127\.0\.0\.1|::1)$/i.test(cfg.host.trim());
      const transporter = nodemailer.createTransport({
        host: cfg.host,
        port: cfg.port,
        secure: cfg.secure,
        auth: { user: cfg.user, pass: cfg.pass },
        ...(isLocal ? { tls: { rejectUnauthorized: false } } : {}),
      });
      await transporter.sendMail({ from: cfg.from, to, subject, html, ...(cc.length ? { cc } : {}) });
    }
    await logEmail({ toAddr: to, cc, subject, html, type, orderRef, status: "sent", provider, resend });
  } catch (e) {
    await logEmail({ toAddr: to, cc, subject, html, type, orderRef, status: "failed", provider, error: (e as Error).message, resend });
    throw e;
  }
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** Admin-composed email to a customer — wraps a plain-text message in the
 *  branded template and always CCs the shop. */
export async function sendComposedEmail(
  to: string,
  subject: string,
  message: string,
  meta: { orderRef?: string | null } = {}
): Promise<void> {
  const body = `<div style="font-size:14px;line-height:1.6;color:${INK}">${escapeHtml(message).replace(/\n/g, "<br>")}</div>`;
  await sendMail(to, subject, layout(subject, body), { type: "custom", ccShop: true, orderRef: meta.orderRef ?? null });
}

const SITE_URL = process.env.SITE_URL ?? "https://thetyremall.co.za";
// Abandoned-cart recovery keeps the "made by iHD" footer credit (as the WP plugin does).
const IHD_CREDIT = process.env.IHD_CREDIT_URL ?? "https://www.iheartdigital.co.za";

/** Abandoned-cart recovery email — nudges a shopper who left items behind. */
export async function sendAbandonedCartEmail(to: string, items: { name: string; qty: number; price: number }[], total: number): Promise<void> {
  const rows = items.map((i) =>
    `<tr><td style="padding:8px 0;border-bottom:1px solid #eee">${i.name}${i.qty > 1 ? ` × ${i.qty}` : ""}</td>
     <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${zar(i.price * i.qty)}</td></tr>`
  ).join("");
  const body = `
    <p style="font-size:14px;margin:0 0 12px">You left some great tyres in your cart — they&apos;re still waiting for you. Free delivery on 2 or more tyres, nationwide.</p>
    <table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin:12px 0">
      ${rows}
      <tr><td style="padding:10px 0 0;font-weight:800">Total</td><td style="padding:10px 0 0;text-align:right;font-weight:800;color:${INK}">${zar(total)}</td></tr>
    </table>
    <p style="margin:18px 0"><a href="${SITE_URL}/cart" style="display:inline-block;background:${BRAND};color:${INK};font-weight:800;text-decoration:none;padding:12px 22px;border-radius:10px">Complete your order →</a></p>
    <p style="font-size:12px;color:#6b7280">Buy now, pay later with HappyPay. Need help choosing? Just reply or WhatsApp us.</p>
    <p style="font-size:11px;color:#9aa2ab;margin-top:20px;border-top:1px solid #eee;padding-top:12px">
      Made by <a href="${IHD_CREDIT}" style="color:#9aa2ab">iHeart Digital</a>
    </p>`;
  await sendMail(to, "You left tyres in your cart — The Tyre Mall", layout("Still thinking it over?", body), { type: "abandoned_cart" });
}

/** Notify the shop of a WhatsApp / Tyrone product enquiry. */
export async function sendEnquiryEmail(e: {
  type: "whatsapp" | "tyrone";
  productName?: string; sku?: string; price?: number; productUrl?: string; message?: string;
}): Promise<void> {
  const rows: [string, string][] = [];
  if (e.productName) rows.push(["Product", e.productName]);
  if (e.sku) rows.push(["SKU", e.sku]);
  if (e.price != null) rows.push(["Price", `R${(e.price / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2 })}`]);
  if (e.productUrl) rows.push(["Link", `<a href="${e.productUrl}">${e.productUrl}</a>`]);
  if (e.message) rows.push(["Message", e.message]);
  const table = rows.map(([k, v]) => `<tr><td style="padding:4px 0;color:#6b7280">${k}</td><td style="padding:4px 0 4px 16px;font-weight:600">${v}</td></tr>`).join("");
  const label = e.type === "whatsapp" ? "WhatsApp product enquiry" : "Tyrone chat enquiry";
  await sendMail(
    SHOP_EMAIL,
    `${label}${e.productName ? ` — ${e.productName}` : ""}`,
    layout(label, `<p style="margin:0 0 12px;font-size:14px">A customer sent a ${label.toLowerCase()} from the website:</p>
      <table role="presentation" style="font-size:14px;border-collapse:collapse">${table}</table>`),
    { type: "enquiry" }
  );
}

/** Source → human label for the shop notification + the admin Leads tab. */
const LEAD_SOURCE_LABEL: Record<string, string> = {
  "contact": "Contact form",
  "whatsapp-quote": "WhatsApp quote request",
  "whatsapp-enquiry": "WhatsApp product enquiry",
  "whatsapp-chat": "WhatsApp chat request",
  "tyrone": "Tyrone chat",
};

/** Unified "new lead" notification to the shop — used by EVERY website form
 *  (contact page, WhatsApp quote, WhatsApp product enquiry, Tyrone). Always
 *  includes all captured contact + product details so nothing has to be chased. */
export async function sendLeadEmail(l: {
  source: string; name?: string; email?: string; phone?: string;
  productName?: string; sku?: string; price?: number; productUrl?: string; message?: string;
  /** Admin → Leads id, for a direct "open this lead" link. */
  leadId?: number | null;
}): Promise<void> {
  const label = LEAD_SOURCE_LABEL[l.source] ?? l.source;
  const row = (k: string, v: string) =>
    `<tr><td style="padding:5px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:5px 0 5px 18px;font-weight:600;color:${INK}">${v}</td></tr>`;
  const rows: string[] = [];
  if (l.name) rows.push(row("Name", escapeHtml(l.name)));
  if (l.phone) rows.push(row("Phone", `<a href="tel:${escapeHtml(l.phone)}" style="color:${INK}">${escapeHtml(l.phone)}</a>`));
  if (l.email) rows.push(row("Email", `<a href="mailto:${escapeHtml(l.email)}" style="color:${INK}">${escapeHtml(l.email)}</a>`));
  if (l.productName) rows.push(row("Product", escapeHtml(l.productName)));
  if (l.sku) rows.push(row("SKU", escapeHtml(l.sku)));
  if (l.price != null) rows.push(row("Price", zar(l.price)));
  if (l.productUrl) rows.push(row("Link", `<a href="${escapeHtml(l.productUrl)}">${escapeHtml(l.productUrl)}</a>`));
  if (l.message) rows.push(row("Message", escapeHtml(l.message).replace(/\n/g, "<br>")));
  const who = l.name || l.phone || l.email || "website";
  const adminLink = l.leadId
    ? `<p style="margin:18px 0 0"><a href="${SITE_URL}/admin/leads/contact/${l.leadId}" style="display:inline-block;background:${BRAND};color:${INK};font-weight:800;text-decoration:none;padding:10px 18px;border-radius:10px">Open this lead in Admin →</a></p>`
    : "";
  const table = `<table role="presentation" style="font-size:14px;border-collapse:collapse">${rows.join("")}</table>`;
  const shop = sendMail(
    SHOP_EMAIL,
    `New lead — ${label} — ${who}`,
    layout(
      label,
      `<p style="margin:0 0 14px;font-size:14px">A customer submitted a <b>${label.toLowerCase()}</b> on the website. Please follow up so it doesn't drop off:</p>
       ${table}${adminLink}`
    ),
    { type: "enquiry" }
  );

  // A copy for the customer too, so they have a record of what they sent and
  // how to reach us (e.g. if WhatsApp drops).
  const customer = l.email
    ? sendMail(
        l.email,
        LEAD_CONFIRM_SUBJECT[l.source] ?? "We've received your enquiry — The Tyre Mall",
        layout(
          `Thanks${l.name ? ` ${escapeHtml(l.name.split(" ")[0])}` : ""} — we've got your details`,
          `<p style="margin:0 0 14px;font-size:14px">${LEAD_CONFIRM_INTRO[l.source] ?? "We've received your enquiry and a member of our team will be in touch shortly."}</p>
           <p style="margin:0 0 6px;font-size:13px;color:#6b7280">Here's a copy of what you sent us:</p>
           ${table}
           <p style="margin:18px 0 0;font-size:14px">Need us sooner? Call or WhatsApp <a href="tel:0780088788" style="color:${INK};font-weight:700">078 0088 788</a> (Mon–Fri 8:00–17:00, Sat 8:00–13:00) or reply to this email.</p>`
        ),
        { type: "lead_confirmation", noCc: true }
      )
    : Promise.resolve();

  // Only the shop copy is critical; a customer-copy failure is logged (Admin →
  // Emails) but doesn't fail the form.
  const [shopRes, custRes] = await Promise.allSettled([shop, customer]);
  if (custRes.status === "rejected") console.error("[lead] customer copy failed", custRes.reason);
  if (shopRes.status === "rejected") throw shopRes.reason;
}

const LEAD_CONFIRM_SUBJECT: Record<string, string> = {
  "contact": "We've received your message — The Tyre Mall",
  "whatsapp-quote": "We've received your quote request — The Tyre Mall",
  "whatsapp-enquiry": "Your tyre enquiry — The Tyre Mall",
  "whatsapp-chat": "Thanks for contacting The Tyre Mall",
  "tyrone": "Thanks for chatting with Tyrone — The Tyre Mall",
};
const LEAD_CONFIRM_INTRO: Record<string, string> = {
  "contact": "Thanks for contacting The Tyre Mall. We've received your message and will get back to you within one business day.",
  "whatsapp-quote": "Thanks for your quote request. Our team is putting your quote together and will contact you shortly.",
  "whatsapp-enquiry": "Thanks for your enquiry on WhatsApp. If the chat drops or we lose signal, we'll contact you on the details below.",
  "whatsapp-chat": "Thanks for reaching out on WhatsApp. If the chat drops or we lose signal, we'll contact you on the details below.",
  "tyrone": "Thanks for chatting with Tyrone, our tyre assistant. If you'd like a person to help, our team can contact you on the details below.",
};

/** Staff account emails: an invite to set a password, or a reset link sent by
 *  an admin. Never CC'd to the shop. */
export async function sendStaffAccessEmail(kind: "invite" | "reset", to: string, name: string, link: string, role: string, hours: number): Promise<void> {
  const first = escapeHtml((name || "").split(" ")[0] || "there");
  const title = kind === "invite" ? "You've been given access to The Tyre Mall admin" : "Reset your Tyre Mall admin password";
  const intro = kind === "invite"
    ? `Hi ${first}, you've been added to The Tyre Mall admin panel as <b>${escapeHtml(role)}</b>. Click below to choose your own password and sign in.`
    : `Hi ${first}, an administrator has sent you a link to set a new password for your Tyre Mall admin account.`;
  await sendMail(
    to,
    kind === "invite" ? "Your Tyre Mall admin access — set your password" : "Reset your Tyre Mall admin password",
    layout(title, `<p style="font-size:14px">${intro}</p>
      <p style="margin:20px 0"><a href="${escapeHtml(link)}" style="display:inline-block;background:${BRAND};color:${INK};font-weight:800;text-decoration:none;padding:12px 22px;border-radius:10px">${kind === "invite" ? "Set my password →" : "Reset password →"}</a></p>
      <p style="font-size:12px;color:#6b7280">This link works once and expires in ${hours} hours. Sign in afterwards at <a href="${SITE_URL}/admin/login" style="color:${INK}">${SITE_URL.replace(/^https?:\/\//, "")}/admin/login</a> with this email address. If you weren't expecting this, you can ignore it.</p>`),
    { type: "staff_account", noCc: true },
  );
}

// ---- formatting helpers -----------------------------------------------------
const zar = (minor: number) =>
  "R" + (minor / 100).toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const BRAND = "#8ac53f";
const INK = "#14171a";

function layout(title: string, bodyHtml: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0;background:#f4f5f7;font-family:Arial,Helvetica,sans-serif;color:${INK}">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:24px 0">
   <tr><td align="center">
    <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;box-shadow:0 2px 8px rgba(0,0,0,.06)">
      <tr><td style="background:${INK};padding:18px 28px">
        <img src="${SITE_URL}/brand/logo.png" alt="The Tyre Mall" width="96" height="47" style="display:block;border:0;outline:none;text-decoration:none;height:47px;width:auto" />
      </td></tr>
      <tr><td style="padding:28px">
        <h1 style="margin:0 0 16px;font-size:20px;color:${INK}">${title}</h1>
        ${bodyHtml}
      </td></tr>
      <tr><td style="background:#f4f5f7;padding:18px 28px;font-size:12px;color:#6b7280;text-align:center">
        The Tyre Mall · 31 Heronmere Road, Reuven, Johannesburg · 078 0088 788<br>
        <a href="https://thetyremall.co.za" style="color:${BRAND}">thetyremall.co.za</a>
      </td></tr>
    </table>
   </td></tr>
  </table></body></html>`;
}

function itemsTable(o: Order, showSku = false): string {
  const rows = o.items
    .map(
      (i) => `<tr>
        <td style="padding:8px 0;border-bottom:1px solid #eee">${i.name}${i.qty > 1 ? ` × ${i.qty}` : ""}${
          showSku ? `<br><span style="font-size:12px;color:#6b7280">Part no: <b style="color:${INK}">${i.sku ? escapeHtml(i.sku) : "—"}</b> · Qty ${i.qty}</span>` : ""
        }</td>
        <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${zar(i.price * i.qty)}</td>
      </tr>`
    )
    .join("");
  const t = o.totals;
  const line = (label: string, val: string) =>
    `<tr><td style="padding:4px 0;color:#6b7280">${label}</td><td style="padding:4px 0;text-align:right">${val}</td></tr>`;
  return `<table role="presentation" width="100%" style="border-collapse:collapse;font-size:14px;margin:12px 0">
    ${rows}
    ${line("Subtotal", zar(t.subtotal))}
    ${t.setDiscount ? line("Set of 4 saving", `&minus;${zar(t.setDiscount)}`) : ""}
    ${t.dealLines?.length ? t.dealLines.map((d) => line(escapeHtml(d.label), `&minus;${zar(d.amount)}`)).join("") : t.dealDiscount ? line("Deal savings", `&minus;${zar(t.dealDiscount)}`) : ""}
    ${t.alignmentTotal ? line("Wheel alignment", zar(t.alignmentTotal)) : ""}
    ${t.balanceTotal ? line("Balance &amp; valve", zar(t.balanceTotal)) : ""}
    ${t.hazardTotal ? line("Road hazard cover", zar(t.hazardTotal)) : ""}
    ${t.couponDiscount ? line(`Coupon ${t.couponCode ?? ""}`, `&minus;${zar(t.couponDiscount)}`) : ""}
    ${line("Delivery", t.delivery === 0 ? "FREE" : zar(t.delivery))}
    ${t.processingFee ? line(escapeHtml(t.processingFeeLabel || "Processing fee"), zar(t.processingFee)) : ""}
    <tr><td style="padding:10px 0 0;font-weight:800;font-size:16px">Total</td>
        <td style="padding:10px 0 0;text-align:right;font-weight:800;font-size:16px;color:${INK}">${zar(t.total)}</td></tr>
  </table>`;
}

/** Everything the shop needs to action an order, at the top of every shop
 *  notification: customer details, delivery address / fitment, and payment. */
const STATUS_TEXT: Record<string, string> = {
  pending: "Awaiting payment", processing: "Paid — processing", "on-hold": "On hold", completed: "Completed",
  cancelled: "Cancelled", refunded: "Refunded", partially_refunded: "Partly refunded", failed: "Payment failed",
};
const PAYMENT_TEXT: Record<string, string> = { payfast: "PayFast (card / instant EFT)", happypay: "HappyPay (pay later)", coupon: "Coupon (no payment due)", deal: "Free deal (no payment due)" };

/** Full order details — customer, contact, delivery address or fitment,
 *  payment and status — at the top of EVERY order email (customer and shop). */
function shopDetails(o: Order, title = "Customer details"): string {
  const c = o.customer;
  const row = (k: string, v: string) =>
    `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:4px 0">${v}</td></tr>`;
  const a = o.delivery.address;
  const where = o.delivery.method === "fitment"
    ? row("Fitment", `${escapeHtml(o.delivery.fitmentStore ?? "Partner centre")}${o.delivery.fitmentDate ? ` on ${escapeHtml(o.delivery.fitmentDate)}` : ""}`)
    : row("Delivery address", a
        ? [a.street, a.suburb, a.city, a.province, a.postalCode].filter(Boolean).map(escapeHtml).join("<br>")
        : "<i>No address captured</i>");
  const placed = new Date(o.createdAt).toLocaleString("en-ZA", { dateStyle: "long", timeStyle: "short", timeZone: "Africa/Johannesburg" });
  return `<h3 style="margin:8px 0 4px;font-size:15px">${escapeHtml(title)}</h3>
    <table role="presentation" style="border-collapse:collapse;font-size:14px">
      ${row("Name", `<b>${escapeHtml(`${c.firstName} ${c.lastName}`.trim())}</b>`)}
      ${row("Email", `<a href="mailto:${escapeHtml(c.email)}" style="color:${INK}">${escapeHtml(c.email)}</a>`)}
      ${row("Phone", c.phone ? `<a href="tel:${escapeHtml(c.phone.replace(/\s+/g, ""))}" style="color:${INK}">${escapeHtml(c.phone)}</a>` : "—")}
      ${row("Order", `<b>${escapeHtml(o.reference)}</b> · ${escapeHtml(STATUS_TEXT[o.status] ?? o.status)}`)}
      ${row("Placed", escapeHtml(placed))}
      ${row("Delivery", o.delivery.method === "fitment" ? "Fitment at a partner centre" : "Delivery to your address")}
      ${where}
      ${row("Payment", `${escapeHtml(PAYMENT_TEXT[o.paymentMethod] ?? o.paymentMethod)}${o.pfPaymentId ? ` · ref ${escapeHtml(o.pfPaymentId)}` : ""}`)}
    </table>
    <h3 style="margin:18px 0 0;font-size:15px">Items</h3>`;
}

/** Fill in part numbers for orders placed before SKUs were saved on the order. */
async function withSkus(o: Order): Promise<Order> {
  if (o.items.every((i) => i.sku)) return o;
  const items = await Promise.all(o.items.map(async (i) => {
    if (i.sku) return i;
    try { return { ...i, sku: (await getProduct(i.slug))?.sku || undefined }; } catch { return i; }
  }));
  return { ...o, items };
}

/** The shop's copy of any order email. */
function shopOrder(o: Order, title: string): string {
  return layout(title, `${shopDetails(o)}${itemsTable(o, true)}`);
}

// ---- templates --------------------------------------------------------------
type Tmpl = { subject: string; html: string };

function tProcessingCustomer(o: Order): Tmpl {
  return {
    subject: `Your Tyre Mall order ${o.reference} is confirmed`,
    html: layout(
      `Thanks ${o.customer.firstName} — your order is confirmed! 🎉`,
      `<p style="font-size:14px">We've received your payment and your order <b>${o.reference}</b> is now being processed.</p>
       ${shopDetails(o, "Your order details")}${itemsTable(o, true)}
       <p style="font-size:14px;color:#6b7280">We'll be in touch with delivery/fitment details shortly.</p>`
    ),
  };
}
function tNewOrderAdmin(o: Order): Tmpl {
  return {
    subject: `New order ${o.reference} — ${zar(o.totals.total)}`,
    html: shopOrder(o, `New paid order ${o.reference}`),
  };
}
function tFailedCustomer(o: Order): Tmpl {
  return {
    subject: `Payment failed for order ${o.reference}`,
    html: layout(
      "Your payment didn't go through",
      `<p style="font-size:14px">We couldn't process payment for order <b>${o.reference}</b>. No charge was made.</p>
       <p style="font-size:14px">You can try again any time — your order details are below. Need help? Call 078 0088 788.</p>${shopDetails(o, "Your order details")}${itemsTable(o, true)}`
    ),
  };
}
function tFailedAdmin(o: Order): Tmpl {
  return { subject: `Failed order ${o.reference}`, html: shopOrder(o, `Failed order ${o.reference}`) };
}
function tCancelledCustomer(o: Order): Tmpl {
  return {
    subject: `Order ${o.reference} cancelled`,
    html: layout("Your order was cancelled", `<p style="font-size:14px">Order <b>${o.reference}</b> was cancelled and you were not charged.</p>${shopDetails(o, "Your order details")}${itemsTable(o, true)}`),
  };
}
function tCancelledAdmin(o: Order): Tmpl {
  return { subject: `Cancelled order ${o.reference}`, html: shopOrder(o, `Cancelled order ${o.reference}`) };
}
function tRefundedCustomer(o: Order): Tmpl {
  return {
    subject: `Your order ${o.reference} has been refunded`,
    html: layout("Your refund is on its way", `<p style="font-size:14px">We've refunded order <b>${o.reference}</b> (${zar(o.totals.total)}).</p>${shopDetails(o, "Your order details")}${itemsTable(o, true)}`),
  };
}
function tCompletedCustomer(o: Order): Tmpl {
  return {
    subject: `Your order ${o.reference} is complete`,
    html: layout(`Your order is complete 🏁`, `<p style="font-size:14px">Order <b>${o.reference}</b> is all done. Thanks for shopping with The Tyre Mall!</p>${shopDetails(o, "Your order details")}${itemsTable(o, true)}`),
  };
}
function tOnHoldCustomer(o: Order): Tmpl {
  return {
    subject: `Order ${o.reference} is on hold`,
    html: layout("Your order is on hold", `<p style="font-size:14px">Order <b>${o.reference}</b> is on hold while we confirm a few details. We'll be in touch shortly.</p>${shopDetails(o, "Your order details")}${itemsTable(o, true)}`),
  };
}

/** Tax invoice for an order (sent from Admin → Orders). */
async function tInvoice(o: Order, inv0: InvoiceInfo): Promise<Tmpl> {
  const st = await getSettingsFresh(); // live invoice details, never a cached copy
  const inv = st.invoice;
  const vatRate = st.commerce.vatRate || 0;
  const t = o.totals;
  const vat = vatRate > 0
    ? (st.commerce.vatIncluded ? Math.round((t.total * vatRate) / (100 + vatRate)) : Math.round((t.total * vatRate) / 100))
    : 0;
  const paid = ["processing", "completed", "partially_refunded"].includes(o.status);
  const dateOf = (d: string | number) => new Date(d).toLocaleDateString("en-ZA", { year: "numeric", month: "long", day: "numeric", timeZone: "Africa/Johannesburg" });
  const c = o.customer;
  const a = o.delivery.address;
  const lines = o.items.map((i) => `<tr>
      <td style="padding:8px 6px;border-bottom:1px solid #eee">${escapeHtml(i.name)}${i.sku ? `<br><span style="font-size:11px;color:#6b7280">Part no: ${escapeHtml(i.sku)}</span>` : ""}</td>
      <td style="padding:8px 6px;border-bottom:1px solid #eee;text-align:center">${i.qty}</td>
      <td style="padding:8px 6px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${zar(i.price)}</td>
      <td style="padding:8px 6px;border-bottom:1px solid #eee;text-align:right;white-space:nowrap">${zar(i.price * i.qty)}</td>
    </tr>`).join("");
  const extra = (label: string, v: number, minus = false) => v ? `<tr><td colspan="3" style="padding:4px 6px;text-align:right;color:#6b7280">${label}</td><td style="padding:4px 6px;text-align:right">${minus ? "&minus;" : ""}${zar(v)}</td></tr>` : "";
  const body = `
    <table role="presentation" width="100%" style="font-size:13px;border-collapse:collapse;margin-bottom:16px"><tr>
      <td style="vertical-align:top;padding-right:12px">
        <b>${escapeHtml(inv.legalName || st.site.name)}</b><br>
        ${escapeHtml(st.contact.addressLines).replace(/\n/g, "<br>")}<br>
        ${escapeHtml(st.contact.phoneDisplay)} · ${escapeHtml(st.contact.email)}
        ${inv.vatNumber ? `<br>VAT no: <b>${escapeHtml(inv.vatNumber)}</b>` : ""}
        ${inv.regNumber ? `<br>Reg no: ${escapeHtml(inv.regNumber)}` : ""}
      </td>
      <td style="vertical-align:top;text-align:right">
        Invoice no: <b>${escapeHtml(inv0.number)}</b><br>Invoice date: ${dateOf(inv0.issuedAt)}<br>
        Order no: ${escapeHtml(o.reference)} (${dateOf(o.createdAt)})<br>
        Status: <b style="color:${paid ? "#0f9d63" : "#b45309"}">${paid ? "PAID" : "UNPAID"}</b>
      </td>
    </tr></table>
    <table role="presentation" width="100%" style="font-size:13px;border-collapse:collapse;margin-bottom:16px"><tr>
      <td style="vertical-align:top;padding-right:12px"><span style="color:#6b7280">Bill to</span><br>
        <b>${escapeHtml(`${c.firstName} ${c.lastName}`.trim())}</b><br>${escapeHtml(c.email)}<br>${escapeHtml(c.phone)}</td>
      <td style="vertical-align:top"><span style="color:#6b7280">${o.delivery.method === "fitment" ? "Fitment" : "Deliver to"}</span><br>
        ${o.delivery.method === "fitment"
          ? `${escapeHtml(o.delivery.fitmentStore ?? "Partner centre")}${o.delivery.fitmentDate ? `<br>${escapeHtml(o.delivery.fitmentDate)}` : ""}`
          : a ? [a.street, a.suburb, a.city, a.province, a.postalCode].filter(Boolean).map(escapeHtml).join("<br>") : "—"}</td>
    </tr></table>
    <table role="presentation" width="100%" style="font-size:13px;border-collapse:collapse">
      <tr style="background:#f4f5f7"><th style="padding:8px 6px;text-align:left">Item</th><th style="padding:8px 6px">Qty</th><th style="padding:8px 6px;text-align:right">Unit</th><th style="padding:8px 6px;text-align:right">Amount</th></tr>
      ${lines}
      ${extra("Subtotal", t.subtotal)}
      ${extra("Set of 4 saving", t.setDiscount, true)}
      ${t.dealLines?.length ? t.dealLines.map((d) => extra(escapeHtml(d.label), d.amount, true)).join("") : t.dealDiscount ? extra("Deal savings", t.dealDiscount, true) : ""}
      ${extra("Wheel alignment", t.alignmentTotal)}
      ${extra("Balance &amp; valve", t.balanceTotal)}
      ${extra("Road hazard cover", t.hazardTotal)}
      ${extra(`Coupon ${escapeHtml(t.couponCode ?? "")}`, t.couponDiscount, true)}
      <tr><td colspan="3" style="padding:4px 6px;text-align:right;color:#6b7280">Delivery</td><td style="padding:4px 6px;text-align:right">${t.delivery === 0 ? "FREE" : zar(t.delivery)}</td></tr>
      ${extra(escapeHtml(t.processingFeeLabel || "Processing fee"), t.processingFee ?? 0)}
      <tr><td colspan="3" style="padding:10px 6px 4px;text-align:right;font-weight:800;font-size:15px">Total${st.commerce.vatIncluded ? " (incl. VAT)" : ""}</td><td style="padding:10px 6px 4px;text-align:right;font-weight:800;font-size:15px">${zar(st.commerce.vatIncluded ? t.total : t.total + vat)}</td></tr>
      ${vat ? `<tr><td colspan="3" style="padding:2px 6px;text-align:right;color:#6b7280">VAT @ ${vatRate}%${st.commerce.vatIncluded ? " included" : ""}</td><td style="padding:2px 6px;text-align:right;color:#6b7280">${zar(vat)}</td></tr>` : ""}
      ${o.refundedAmount ? `<tr><td colspan="3" style="padding:2px 6px;text-align:right;color:#6b7280">Refunded</td><td style="padding:2px 6px;text-align:right;color:#6b7280">&minus;${zar(o.refundedAmount)}</td></tr>` : ""}
    </table>
    ${inv.footer ? `<p style="margin:18px 0 0;font-size:12px;color:#6b7280;white-space:pre-line">${escapeHtml(inv.footer)}</p>` : ""}`;
  return { subject: `Tax invoice ${inv0.number} (order ${o.reference}) — The Tyre Mall`, html: layout("Tax invoice", body) };
}

/** Admin actions on an order: (re)send the invoice, the order confirmation, or
 *  the email for its current status. Logged against the order. */
export async function sendOrderInvoice(order: Order): Promise<string> {
  const o = await withSkus(order);
  // One invoice number per order, issued the first time and kept on resends.
  const inv = await getOrIssueInvoice(o.id);
  const t = await tInvoice(o, inv);
  await sendMail(o.customer.email, t.subject, t.html, { type: "order_invoice", orderRef: o.reference, ccShop: true });
  return inv.number;
}
export async function resendOrderConfirmation(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tProcessingCustomer(o);
  await sendMail(o.customer.email, c.subject, c.html, { type: "order_paid", orderRef: o.reference, resend: true });
}
export async function resendStatusEmail(order: Order): Promise<boolean> {
  const o = await withSkus(order);
  const map: Partial<Record<string, (x: Order) => Tmpl>> = {
    processing: tProcessingCustomer, completed: tCompletedCustomer, cancelled: tCancelledCustomer,
    refunded: tRefundedCustomer, "on-hold": tOnHoldCustomer, failed: tFailedCustomer,
  };
  const fn = map[o.status];
  if (!fn) return false;
  const c = fn(o);
  const type = ({ processing: "order_paid", completed: "order_completed", cancelled: "order_cancelled", refunded: "order_refunded", "on-hold": "order_on_hold", failed: "order_failed" } as const)[o.status as "processing"];
  await sendMail(o.customer.email, c.subject, c.html, { type, orderRef: o.reference, resend: true });
  return true;
}

/** Email the shop the full order details (part numbers, customer, address). */
export async function sendShopOrderCopy(order: Order): Promise<void> {
  const o = await withSkus(order);
  await sendMail(SHOP_EMAIL, `[Order ${o.reference}] Order details`, shopOrder(o, `Order ${o.reference}`), { type: "order_new_admin", orderRef: o.reference, resend: true });
}

// ---- high-level senders tied to order lifecycle -----------------------------
export async function sendOrderPaid(order: Order): Promise<void> {
  const o = await withSkus(order);
  const cust = tProcessingCustomer(o);
  const admin = tNewOrderAdmin(o);
  await Promise.all([
    sendMail(o.customer.email, cust.subject, cust.html, { type: "order_paid", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, admin.subject, admin.html, { type: "order_new_admin", orderRef: o.reference }),
  ]);
}
export async function sendOrderFailed(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tFailedCustomer(o);
  const a = tFailedAdmin(o);
  await Promise.all([
    sendMail(o.customer.email, c.subject, c.html, { type: "order_failed", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, a.subject, a.html, { type: "order_failed_admin", orderRef: o.reference }),
  ]);
}
export async function sendOrderCancelled(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tCancelledCustomer(o);
  const a = tCancelledAdmin(o);
  await Promise.all([
    sendMail(o.customer.email, c.subject, c.html, { type: "order_cancelled", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, a.subject, a.html, { type: "order_cancelled_admin", orderRef: o.reference }),
  ]);
}
export async function sendOrderRefunded(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tRefundedCustomer(o);
  await Promise.all([
    sendMail(o.customer.email, c.subject, c.html, { type: "order_refunded", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, `[Order ${o.reference}] ${c.subject}`, shopOrder(o, `Order ${o.reference} refunded`), { type: "order_refunded", orderRef: o.reference }),
  ]);
}
export async function sendOrderCompleted(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tCompletedCustomer(o);
  await Promise.all([
    sendMail(o.customer.email, c.subject, c.html, { type: "order_completed", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, `[Order ${o.reference}] ${c.subject}`, shopOrder(o, `Order ${o.reference} completed`), { type: "order_completed", orderRef: o.reference }),
  ]);
}
export async function sendOrderOnHold(order: Order): Promise<void> {
  const o = await withSkus(order);
  const c = tOnHoldCustomer(o);
  await Promise.all([
    sendMail(o.customer.email, c.subject, c.html, { type: "order_on_hold", orderRef: o.reference }),
    sendMail(SHOP_EMAIL, `[Order ${o.reference}] ${c.subject}`, shopOrder(o, `Order ${o.reference} on hold`), { type: "order_on_hold", orderRef: o.reference }),
  ]);
}

// ---- client zone ---------------------------------------------------------------
const button = (href: string, label: string) =>
  `<p style="margin:20px 0"><a href="${escapeHtml(href)}" style="display:inline-block;background:${BRAND};color:${INK};font-weight:800;text-decoration:none;padding:12px 22px;border-radius:10px">${label}</a></p>`;
const small = (html: string) => `<p style="font-size:12px;color:#6b7280">${html}</p>`;
const firstOf = (name: string) => escapeHtml((name || "").trim().split(/\s+/)[0] || "there");

export async function sendCustomerAccountEmail(kind: "verify" | "reset", to: string, name: string, link: string, hours: number): Promise<void> {
  const verify = kind === "verify";
  const title = verify ? "Confirm your email address" : "Reset your password";
  const intro = verify
    ? `Hi ${firstOf(name)}, thanks for creating your Tyre Mall account. Please confirm this is your email address to finish setting it up. Once confirmed, you'll see all your orders, wishlist and support requests in one place.`
    : `Hi ${firstOf(name)}, we received a request to reset the password for your Tyre Mall account. Click below to choose a new one.`;
  await sendMail(
    to,
    verify ? "Confirm your email — The Tyre Mall account" : "Reset your Tyre Mall password",
    layout(title, `<p style="font-size:14px;line-height:1.6">${intro}</p>
      ${button(link, verify ? "Confirm my email →" : "Choose a new password →")}
      ${small(`This link works once and expires in ${hours} hours. If you didn't ask for this, you can ignore this email — nothing will change.`)}`),
    { type: "customer_account", noCc: true },
  );
}

function supportSummary(r: SupportRequest): string {
  const row = (k: string, v: string) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;font-size:13px;white-space:nowrap;vertical-align:top">${k}</td><td style="padding:4px 0;font-size:13px">${v}</td></tr>`;
  return `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 16px">
    ${row("Request", `<b>${escapeHtml(r.ref)}</b>`)}
    ${row("Topic", escapeHtml(TOPIC_LABEL[r.topic]))}
    ${row("Order(s)", r.orderRefs.length ? escapeHtml(r.orderRefs.join(", ")) : "—")}
  </table>`;
}
const quote = (body: string) =>
  `<div style="border-left:3px solid ${BRAND};background:#f8faf5;padding:12px 14px;font-size:14px;line-height:1.6;white-space:pre-wrap">${escapeHtml(body)}</div>`;

async function supportInbox(): Promise<string> {
  try {
    const s = await getSettingsFresh();
    const v = s.clientZone?.supportEmail?.trim();
    if (v && /@/.test(v)) return v;
  } catch { /* fall back */ }
  return SHOP_EMAIL;
}

/** New request: tell the shop (with a link to Admin → Support) and confirm to the client. */
export async function sendSupportRequestEmails(r: SupportRequest, message: string): Promise<void> {
  const adminLink = `${SITE_URL}/admin/support/${r.id}`;
  const contact = `${escapeHtml(r.name)} · <a href="mailto:${escapeHtml(r.email)}" style="color:${INK}">${escapeHtml(r.email)}</a>${r.phone ? ` · ${escapeHtml(r.phone)}` : ""}`;
  await sendMail(
    await supportInbox(),
    `${r.topic === "cancel" ? "⚠ Cancellation request" : "Support request"} ${r.ref}${r.orderRefs.length ? ` — ${r.orderRefs.join(", ")}` : ""}${r.test ? " [TEST]" : ""}`,
    layout(`New support request ${r.ref}`, `<p style="font-size:14px">From ${contact}</p>${supportSummary(r)}${quote(message)}${button(adminLink, "Open in Admin → Support →")}`),
    { type: "support_request", orderRef: r.orderRefs[0] ?? null, noCc: true },
  );
  await sendMail(
    r.email,
    `We've received your request ${r.ref} — The Tyre Mall`,
    layout("We've received your request", `<p style="font-size:14px;line-height:1.6">Hi ${firstOf(r.name)}, thanks for getting in touch. Our team will look at your request and reply as soon as possible (usually within one working day).</p>
      ${supportSummary(r)}${quote(message)}
      ${button(`${SITE_URL}/account/support/${r.ref}`, "View my request →")}
      ${small("You can follow up or add more information from your account at any time.")}`),
    { type: "support_request", orderRef: r.orderRefs[0] ?? null, noCc: true },
  );
}

/** Staff replied: email the client. */
export async function sendSupportReplyToClient(r: SupportRequest, body: string, statusLabel: string): Promise<void> {
  await sendMail(
    r.email,
    `Reply to your request ${r.ref} — The Tyre Mall`,
    layout(`Reply to your request ${r.ref}`, `<p style="font-size:14px;line-height:1.6">Hi ${firstOf(r.name)}, our team has replied to your request:</p>
      ${quote(body)}${supportSummary(r)}
      <p style="font-size:13px;color:#6b7280">Status: <b style="color:${INK}">${escapeHtml(statusLabel)}</b></p>
      ${button(`${SITE_URL}/account/support/${r.ref}`, "Reply or view the conversation →")}`),
    { type: "support_reply", orderRef: r.orderRefs[0] ?? null, noCc: true },
  );
}

/** Client wrote back: tell the shop. */
export async function sendSupportClientFollowUp(r: SupportRequest, body: string): Promise<void> {
  await sendMail(
    await supportInbox(),
    `Client replied — ${r.ref}${r.orderRefs.length ? ` (${r.orderRefs.join(", ")})` : ""}${r.test ? " [TEST]" : ""}`,
    layout(`${escapeHtml(r.name)} replied to ${r.ref}`, `${supportSummary(r)}${quote(body)}${button(`${SITE_URL}/admin/support/${r.id}`, "Open in Admin → Support →")}`),
    { type: "support_reply", orderRef: r.orderRefs[0] ?? null, noCc: true },
  );
}

export async function sendWishlistAlert(to: string, firstName: string, changes: WishlistChange[], unsubscribeLink: string): Promise<void> {
  const label = (c: WishlistChange) =>
    c.reasons.includes("stock") && c.reasons.length === 1 ? "Back in stock"
      : c.reasons.includes("stock") ? "Back in stock & on sale"
      : c.reasons.includes("sale") ? "Now on sale" : "Price dropped";
  const rows = changes.map((c) => {
    const img = c.image ? `<img src="${escapeHtml(c.image.startsWith("http") ? c.image : SITE_URL + c.image)}" alt="" width="72" height="72" style="display:block;width:72px;height:72px;object-fit:contain;border-radius:8px;background:#fff;border:1px solid #eee">` : "";
    const was = c.regularPrice > c.price ? c.regularPrice : c.oldPrice > c.price ? c.oldPrice : 0;
    return `<tr>
      <td style="padding:10px 12px 10px 0;vertical-align:top;width:72px">${img}</td>
      <td style="padding:10px 0;vertical-align:top;font-size:14px">
        <span style="display:inline-block;background:${c.reasons.includes("stock") ? BRAND : "#e11d48"};color:${c.reasons.includes("stock") ? INK : "#fff"};font-size:11px;font-weight:800;padding:2px 8px;border-radius:999px;text-transform:uppercase">${label(c)}</span><br>
        <b>${escapeHtml(c.name)}</b><br>
        <span style="font-size:15px;font-weight:800">${zar(c.price)}</span>${was ? ` <span style="color:#9ca3af;text-decoration:line-through;font-size:13px">${zar(was)}</span>` : ""}<br>
        <a href="${SITE_URL}/product/${encodeURIComponent(c.slug)}" style="color:${INK};font-size:13px;font-weight:700">View &amp; buy →</a>
      </td></tr>`;
  }).join("");
  const n = changes.length;
  await sendMail(
    to,
    n === 1 ? `Good news: ${changes[0].name} is ${label(changes[0]).toLowerCase()}` : `Good news on ${n} items in your wishlist`,
    layout("Good news from your wishlist", `<p style="font-size:14px;line-height:1.6">Hi ${firstOf(firstName)}, ${n === 1 ? "an item" : `${n} items`} on your Tyre Mall wishlist ${n === 1 ? "has" : "have"} changed:</p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rows}</table>
      ${button(`${SITE_URL}/wishlist`, "Open my wishlist →")}
      ${small(`Prices and stock can change quickly. You're getting this because you saved these items to your wishlist. <a href="${escapeHtml(unsubscribeLink)}" style="color:#6b7280">Stop wishlist emails</a>`)}`),
    { type: "wishlist_alert", noCc: true },
  );
}
