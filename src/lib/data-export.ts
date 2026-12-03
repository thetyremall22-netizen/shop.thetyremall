import "server-only";
import zlib from "zlib";
import { libsql } from "./db";
import { classifyOrigin, originBucket, parseAttribution, BUCKET_LABEL, type Attribution, type Bucket, type Touch } from "./attribution";
import { listCarts, STATUS_LABEL, SOURCE_LABEL } from "./cart-recovery";
import type { Perm } from "./admin-users";

// CSV exports for data mining and ads analysis (Admin → Settings → Data export,
// and the Export CSV buttons on Orders, Leads and Traffic sources).
//
// Every row that came from a website visit carries the same "where did they
// come from" columns (Google Ads / search / AI assistant…, campaign, Google
// click ID, landing page…), so orders, leads and enquiries can be lined up
// against each other and against ad spend. Read-only: nothing is changed.
// Test rows (placed by staff while logged in) are left out unless asked for.

export interface ExportOpts { from?: number; to?: number; includeTest?: boolean }

// One file per card / tab in the admin, named after it, so no record is in two
// files. "zip: true" files make up the one-click "Download everything" ZIP.
// The two summaries (products sold, traffic per day) repeat data that is
// already in Orders / Traffic sources, so they are only on their own admin
// pages, never in the ZIP.
const LEADS = "Leads & Enquiries";
export const DATASETS = {
  orders: { label: "Orders", group: "Orders", perm: "orders.view", zip: true, desc: "One row per order: customer, delivery, products, totals, discounts, payment status and where they came from." },
  "contact-form": { label: "Contact form", group: LEADS, perm: "leads.view", zip: true, desc: "Messages sent from the Contact Us page." },
  "whatsapp-quote": { label: "WhatsApp quote", group: LEADS, perm: "leads.view", zip: true, desc: "Quote requests from the \u201cGet a quote\u201d tab of the green WhatsApp button (vehicle, tyre and rim size)." },
  "product-enquiry-whatsapp": { label: "Product enquiry (WhatsApp)", group: LEADS, perm: "leads.view", zip: true, desc: "WhatsApp taps on a product or brand page, with the product." },
  "whatsapp-chat": { label: "WhatsApp chat", group: LEADS, perm: "leads.view", zip: true, desc: "General WhatsApp chats (the \u201cChat\u201d tab and other WhatsApp buttons not tied to a product)." },
  "tyrone-chat": { label: "Tyrone chat", group: LEADS, perm: "leads.view", zip: true, desc: "One row per person who left their name, phone or email while chatting to Tyrone, with all their chats, questions, products and where they came from." },
  // The two below repeat the same Tyrone chats (per session / per question), so
  // they're only on their own admin pages, never in Settings or the ZIP.
  "tyrone-conversations": { label: "Tyrone conversations", group: LEADS, perm: "leads.view", zip: false, desc: "One row per Tyrone chat session (includes chats where no details were left)." },
  "tyrone-questions": { label: "Tyrone questions", group: LEADS, perm: "leads.view", zip: false, desc: "Every question typed to Tyrone, with the first product Tyrone suggested." },
  "whatsapp-taps": { label: "WhatsApp taps (before details step)", group: LEADS, perm: "leads.view", zip: true, desc: "Older WhatsApp taps, from before the site asked for details first (no longer created)." },
  "call-taps": { label: "Call taps", group: LEADS, perm: "leads.view", zip: true, desc: "Taps on a store\u2019s phone number." },
  "abandoned-carts": { label: "Abandoned carts", group: LEADS, perm: "leads.view", zip: true, desc: "Carts and unpaid checkouts: customer, items, value, recovery emails and whether it was recovered." },
  "traffic-sources": { label: "Traffic sources", group: "Traffic sources", perm: "orders.view", zip: true, desc: "One row per website visit: date, traffic source, landing page, device, new or returning." },
  "products-sold": { label: "Products sold (summary of Orders)", group: "Orders", perm: "orders.view", zip: false, desc: "The products inside each order, one row per product. Same orders as the Orders file, so don't upload both." },
  "traffic-daily": { label: "Traffic per day (summary of Traffic sources)", group: "Traffic sources", perm: "orders.view", zip: false, desc: "Visits, orders, sales and leads added up per day per traffic source. Same visits as the Traffic sources file, so don't upload both." },
} as const satisfies Record<string, { label: string; group: string; perm: Perm; zip: boolean; desc: string }>;
export type Dataset = keyof typeof DATASETS;
export const isDataset = (v: string): v is Dataset => v in DATASETS;

// ---- formatting ---------------------------------------------------------------

/** Spreadsheet-safe CSV cell. Text that would run as a formula in Excel or
 *  Google Sheets (=, @, or +/- followed by a non-number) gets a leading '. */
function cell(v: unknown): string {
  let s = v == null ? "" : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v);
  if (/^[=@\t\r]/.test(s) || /^[+-][^\d\s.]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
/** "2026-11-30 14:05" in South African time (sorts correctly as text). */
const when = (ms: unknown): string => {
  const n = Number(ms);
  return n ? new Date(n).toLocaleString("sv-SE", { timeZone: "Africa/Johannesburg" }).slice(0, 16) : "";
};
const day = (ms: number): string => new Date(ms).toLocaleDateString("sv-SE", { timeZone: "Africa/Johannesburg" });
const rand = (cents: unknown): string => (cents == null || cents === "" ? "" : (Number(cents) / 100).toFixed(2));
const json = <T,>(v: unknown, fallback: T): T => { try { return v ? (JSON.parse(String(v)) as T) : fallback; } catch { return fallback; } };
const str = (v: unknown): string => (v == null ? "" : String(v));

function toCsv(head: string[], rows: unknown[][]): string {
  // BOM so Excel opens it as UTF-8 (names, "—", "×" show correctly).
  return "﻿" + [head.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n") + "\r\n";
}

// ---- source columns (shared) -------------------------------------------------------

const SOURCE_HEAD = [
  "Came from", "Channel", "Source", "Traffic group", "Earlier ad click", "Medium", "Campaign", "UTM source", "UTM medium", "UTM term", "UTM content",
  "Google click ID (gclid)", "Google app click ID (gbraid/wbraid)", "Microsoft click ID (msclkid)", "Facebook click ID", "Free Google listing (srsltid)",
  "Landing page", "Referrer", "Visit started", "First visit", "First landing page", "First referrer", "Visits (this browser)", "Pages this visit", "Device", "Placed by staff",
];
function sourceCols(raw: unknown): unknown[] {
  const a = parseAttribution(raw) as Attribution | null;
  if (!a?.touch) return ["Not recorded (before tracking started)", ...Array(SOURCE_HEAD.length - 1).fill("")];
  const o = classifyOrigin(a);
  const t: Touch = { ...a.touch, utm: a.touch.utm ?? {}, clickIds: a.touch.clickIds ?? {} };
  const ad = a.ad ?? (a.first && a.first.at !== t.at ? a.first : undefined);
  return [
    o.label, o.type, o.source, BUCKET_LABEL[originBucket(o)], o.assist ?? "", o.medium ?? t.utm.medium ?? "", t.utm.campaign ?? "",
    t.utm.source ?? "", t.utm.medium ?? "", t.utm.term ?? "", t.utm.content ?? "",
    t.clickIds.gclid ?? ad?.clickIds?.gclid ?? "", t.clickIds.gbraid ?? t.clickIds.wbraid ?? "", t.clickIds.msclkid ?? "", t.clickIds.fbclid ?? "", t.clickIds.srsltid ? "Yes" : "",
    t.landing, t.referrer, when(t.at), when(a.first?.at), a.first?.landing ?? "", a.first?.referrer ?? "", a.visits ?? "", a.sessionPages ?? "", a.device ?? "", a.staff ? "Yes" : "",
  ];
}

function period(col: string, o: ExportOpts, testCol: string | null = "test"): { where: string; args: number[] } {
  const w: string[] = [], args: number[] = [];
  if (o.from) { w.push(`${col} >= ?`); args.push(o.from); }
  if (o.to) { w.push(`${col} <= ?`); args.push(o.to); }
  if (testCol && !o.includeTest) w.push(`IFNULL(${testCol}, 0) = 0`);
  return { where: w.length ? `WHERE ${w.join(" AND ")}` : "", args };
}
async function rows(sql: string, args: (string | number)[] = []): Promise<Record<string, unknown>[]> {
  try { return (await libsql.execute({ sql, args })).rows as unknown as Record<string, unknown>[]; }
  catch (e) { console.error("[data-export]", (e as Error).message); return []; } // table not created yet
}

// ---- datasets -----------------------------------------------------------------------

const PAID = new Set(["processing", "completed"]);
const STATUS: Record<string, string> = { pending: "Pending payment", "on-hold": "On hold", processing: "Paid — processing", completed: "Completed", cancelled: "Cancelled / not paid", failed: "Payment failed", refunded: "Refunded" };
// Which stored records belong to each admin card.
const LEAD_SOURCE = { "contact-form": "contact", "whatsapp-quote": "whatsapp-quote", "product-enquiry-whatsapp": "whatsapp-enquiry", "whatsapp-chat": "whatsapp-chat", "tyrone-chat": "tyrone" } as const;
const ENQUIRY_TYPE = { "tyrone-questions": "tyrone", "whatsapp-taps": "whatsapp", "call-taps": "call" } as const;
type LeadCard = keyof typeof LEAD_SOURCE;
type EnquiryCard = keyof typeof ENQUIRY_TYPE;

/** The period filter plus one more condition. */
function periodAnd(col: string, o: ExportOpts, cond: string, arg: string): { where: string; args: (string | number)[] } {
  const p = period(col, o);
  return { where: p.where ? `${p.where} AND ${cond}` : `WHERE ${cond}`, args: [...p.args, arg] };
}
/** Match people across files by phone (last 9 digits) or email. */
const phoneKey = (v: unknown): string => { const d = str(v).replace(/\D/g, ""); return d.length >= 9 ? `p:${d.slice(-9)}` : ""; };
const emailKey = (v: unknown): string => { const e = str(v).trim().toLowerCase(); return e.includes("@") ? `e:${e}` : ""; };
/** Phone / email keys for a row, including ones typed into a message (Tyrone chats). */
function personKeys(email: unknown, phone: unknown, message?: unknown): string[] {
  const m = str(message);
  const typedEmail = m.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0];
  const typedPhone = m.match(/(?:\+?27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}/)?.[0];
  return [emailKey(email), phoneKey(phone), emailKey(typedEmail), phoneKey(typedPhone)].filter(Boolean);
}

interface OrderItem { id?: number; slug?: string; name?: string; brand?: string; sku?: string; price?: number; type?: string; qty?: number; roadHazard?: boolean; alignment?: boolean; balanceQty?: number }

const via = (ds: Dataset): string => DATASETS[ds].label;

async function orders(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT * FROM orders ${p.where} ORDER BY id`, p.args);
  const head = [
    "Record ID", "Came in via", "Order no.", "Order ID", "Date", "Status", "Paid", "Payment method", "PayFast payment ID", "Refunded",
    "First name", "Last name", "Email", "Phone", "Delivery or fitment", "Street", "Suburb", "City", "Province", "Postal code", "Fitment store", "Fitment date",
    "Items", "Brands", "Tyre qty", "Item count", "Subtotal (R)", "Set discount (R)", "Deal discount (R)", "Deals", "Coupon code", "Coupon discount (R)",
    "Road hazard (R)", "Alignment (R)", "Balancing (R)", "Delivery fee (R)", "Free delivery", "Processing fee (R)", "Order total (R)", "Test order", "Last updated",
    ...SOURCE_HEAD,
  ];
  const out = list.map((r) => {
    const c = json<Record<string, string>>(r.customer, {});
    const d = json<{ method?: string; address?: Record<string, string>; fitmentStore?: string; fitmentDate?: string }>(r.delivery, {});
    const items = json<OrderItem[]>(r.items, []);
    const t = json<Record<string, unknown>>(r.totals, {});
    const deals = (t.dealLines as { label?: string; name?: string; amount?: number }[] | undefined) ?? [];
    const status = str(r.status);
    return [
      r.reference, via("orders"), r.reference, r.order_id, when(r.created_at), STATUS[status] ?? status, PAID.has(status), r.payment_method, r.pf_payment_id, Number(r.refunded) ? "Yes" : "",
      c.firstName, c.lastName, c.email, c.phone, d.method === "delivery" ? "Delivery" : d.method ? "Fitment / collect" : "", d.address?.street, d.address?.suburb, d.address?.city, d.address?.province, d.address?.postalCode, d.fitmentStore, d.fitmentDate,
      items.map((i) => `${i.qty ?? 1}x ${i.name ?? ""}${i.sku ? ` (${i.sku})` : ""}`).join("; "), [...new Set(items.map((i) => i.brand).filter(Boolean))].join("; "),
      t.tyreQty, t.itemCount, rand(t.subtotal), rand(t.setDiscount), rand(t.dealDiscount ?? 0), deals.map((x) => `${x.label ?? ""}: ${x.name ?? ""} (\u2212R${rand(x.amount)})`).join("; "),
      t.couponCode, rand(t.couponDiscount ?? 0), rand(t.hazardTotal), rand(t.alignmentTotal), rand(t.balanceTotal), rand(t.delivery), Boolean(t.freeDelivery), rand(t.processingFee ?? 0), rand(t.total),
      Number(r.test) ? "Yes" : "", when(r.updated_at),
      ...sourceCols(r.attribution),
    ];
  });
  return toCsv(head, out);
}

/** Summary of Orders: one row per product inside each order (not in the ZIP). */
async function productsSold(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT reference, status, created_at, payment_method, items, attribution, test FROM orders ${p.where} ORDER BY id`, p.args);
  const head = ["Record ID", "Came in via", "Order no.", "Date", "Status", "Paid", "Payment method", "Product ID", "Product", "Brand", "SKU", "Type", "Qty", "Unit price (R)", "Line total (R)",
    "Road hazard", "Alignment", "Balancing qty", "Product URL", "Came from", "Traffic group", "Campaign", "Test order"];
  const out: unknown[][] = [];
  for (const r of list) {
    const src = sourceCols(r.attribution);
    json<OrderItem[]>(r.items, []).forEach((i, n) => {
      const qty = i.qty ?? 1;
      out.push([`${r.reference}-${n + 1}`, via("products-sold"), r.reference, when(r.created_at), STATUS[str(r.status)] ?? r.status, PAID.has(str(r.status)), r.payment_method,
        i.id, i.name, i.brand, i.sku, i.type === "wheel" ? "Mag wheel" : i.type === "tyre" ? "Tyre" : i.type, qty, rand(i.price), rand((i.price ?? 0) * qty),
        Boolean(i.roadHazard), Boolean(i.alignment), i.balanceQty ?? "", i.slug ? `https://thetyremall.co.za/product/${i.slug}` : "",
        src[0], src[3], src[6], Number(r.test) ? "Yes" : ""]);
    });
  }
  return toCsv(head, out);
}

/** One admin lead card: Contact form, WhatsApp quote, Product enquiry or WhatsApp chat. */
async function leadCard(ds: Exclude<LeadCard, "tyrone-chat">, o: ExportOpts): Promise<string> {
  const p = periodAnd("created_at", o, "source = ?", LEAD_SOURCE[ds]);
  const list = await rows(`SELECT * FROM contacts ${p.where} ORDER BY id`, p.args);
  const head = ["Record ID", "Came in via", "Lead ID", "Date", "Name", "Email", "Phone", "Message", "Product", "SKU", "Product URL", "Staff notes", "Last updated", "Test", ...SOURCE_HEAD];
  return toCsv(head, list.map((r) => [
    `LEAD-${r.id}`, via(ds), r.id, when(r.created_at), r.name, r.email, r.phone, r.message, r.product_name, r.sku, r.product_url, r.notes, when(r.updated_at), Number(r.test) ? "Yes" : "",
    ...sourceCols(r.attribution),
  ]));
}

/** One admin activity card: Tyrone questions, WhatsApp taps or Call taps. */
async function enquiryCard(ds: EnquiryCard, o: ExportOpts): Promise<string> {
  const p = periodAnd("created_at", o, "type = ?", ENQUIRY_TYPE[ds]);
  const list = await rows(`SELECT * FROM enquiries ${p.where} ORDER BY id`, p.args);
  const head = ["Record ID", "Came in via", "Enquiry ID", "Date", ds === "tyrone-questions" ? "Question" : "Message", ds === "tyrone-questions" ? "Product suggested" : "Product", "SKU", "Product price (R)", "Product URL", "Store", "Test", ...SOURCE_HEAD];
  return toCsv(head, list.map((r) => [
    `ENQ-${r.id}`, via(ds), r.id, when(r.created_at), r.message, r.product_name, r.sku, rand(r.price), r.product_slug ? `https://thetyremall.co.za/product/${r.product_slug}` : "",
    r.store_name, Number(r.test) ? "Yes" : "",
    ...sourceCols(r.attribution),
  ]));
}

/** Leads keyed by phone / email (Tyrone chat leads first), to borrow their source for chats and carts. */
async function leadIndex(): Promise<Map<string, { id: unknown; source: string; attribution: unknown }>> {
  const m = new Map<string, { id: unknown; source: string; attribution: unknown }>();
  const list = await rows("SELECT id, email, phone, message, source, attribution FROM contacts ORDER BY CASE WHEN source = 'tyrone' THEN 0 ELSE 1 END, id DESC");
  for (const r of list) for (const k of personKeys(r.email, r.phone, r.message)) if (!m.has(k)) m.set(k, { id: r.id, source: str(r.source), attribution: r.attribution });
  return m;
}

async function tyroneConversations(o: ExportOpts): Promise<string> {
  const p = period("started_at", o);
  const list = await rows(`SELECT * FROM tyrone_journeys ${p.where} ORDER BY started_at`, p.args);
  const leadsBy = await leadIndex();
  const head = ["Record ID", "Came in via", "Chat ID", "Started", "Last activity", "Name", "Email", "Phone", "First question", "Questions asked", "Product clicks", "Added to cart", "WhatsApp taps", "Pages viewed", "Test",
    "Tyrone chat lead ID", "Source taken from", ...SOURCE_HEAD];
  return toCsv(head, list.map((r) => {
    const lead = personKeys(r.email, r.phone).map((k) => leadsBy.get(k)).find(Boolean);
    return [
      `CHAT-${r.sid}`, via("tyrone-conversations"), r.sid, when(r.started_at), when(r.last_at), r.name, r.email, r.phone, r.first_question, r.questions, r.product_clicks, r.add_to_cart, r.whatsapp, r.page_views, Number(r.test) ? "Yes" : "",
      lead?.source === "tyrone" ? lead.id : "", lead ? `Lead ${lead.id} with the same phone / email` : "",
      ...sourceCols(lead?.attribution),
    ];
  }));
}

/**
 * Tyrone chat, one row per person (for a CRM). Joins the three Tyrone records:
 * the details people left (Tyrone chat leads), their chat sessions and every
 * question they typed, matched on phone / email (Tyrone adds "From: name ·
 * phone · email" to questions asked after details were shared). Chats where
 * nobody left details aren't people, so they're not in this file (they are in
 * the Tyrone conversations / questions files on the admin pages).
 */
async function tyronePeople(o: ExportOpts): Promise<string> {
  const pl = periodAnd("created_at", o, "source = ?", "tyrone");
  const pq = periodAnd("created_at", o, "type = ?", "tyrone");
  const pj = period("started_at", o);
  const leadRows = await rows(`SELECT * FROM contacts ${pl.where} ORDER BY created_at`, pl.args);
  const qRows = await rows(`SELECT * FROM enquiries ${pq.where} ORDER BY created_at`, pq.args);
  const jRows = await rows(`SELECT * FROM tyrone_journeys ${pj.where} ORDER BY started_at`, pj.args);
  // Every question typed in each chat session (also the ones before details were shared).
  const chatQuestions = new Map<string, string[]>();
  for (const e of await rows("SELECT sid, label FROM tyrone_events WHERE type = 'question' ORDER BY ts")) chatQuestions.set(str(e.sid), [...(chatQuestions.get(str(e.sid)) ?? []), str(e.label)]);
  /** The "What I asked:" bullet list Tyrone saves with a lead. */
  const askedInLead = (m: unknown) => str(m).split("\n").filter((l) => l.trim().startsWith("\u2022")).map((l) => l.replace(/^\s*\u2022\s*/, "").trim());

  type Item = { kind: "lead" | "question" | "chat"; at: number; r: Record<string, unknown>; keys: string[] };
  const items: Item[] = [
    ...leadRows.map((r) => ({ kind: "lead" as const, at: Number(r.created_at), r, keys: personKeys(r.email, r.phone, r.message) })),
    ...qRows.map((r) => ({ kind: "question" as const, at: Number(r.created_at), r, keys: personKeys(null, null, str(r.message).split("\nFrom:")[1]) })),
    ...jRows.map((r) => ({ kind: "chat" as const, at: Number(r.started_at), r, keys: personKeys(r.email, r.phone) })),
  ].filter((i) => i.keys.length);

  // Group items that share a phone or email (union-find).
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const owner = new Map<string, number>();
  items.forEach((it, i) => { for (const k of it.keys) { const j = owner.get(k); if (j === undefined) owner.set(k, i); else parent[find(i)] = find(j); } });
  const groups = new Map<number, Item[]>();
  items.forEach((it, i) => { const g = find(i); groups.set(g, [...(groups.get(g) ?? []), it]); });

  const typed = (m: unknown) => {
    const t = str(m);
    return { email: t.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i)?.[0] ?? "", phone: t.match(/(?:\+?27|0)[\s-]?\d{2}[\s-]?\d{3}[\s-]?\d{4}/)?.[0] ?? "" };
  };
  const first = (vals: unknown[]) => vals.map(str).find((v) => v.trim()) ?? "";
  const uniq = (vals: unknown[]) => [...new Set(vals.map(str).filter((v) => v.trim()))];
  const cap = (s: string) => (s.length > 30000 ? `${s.slice(0, 30000)}…` : s); // Excel cell limit
  const sum = (list: Item[], col: string) => list.reduce((n, i) => n + (Number(i.r[col]) || 0), 0);

  const head = ["Record ID", "Came in via", "Name", "Email", "Phone", "First contact", "Last activity", "Times details left", "Lead IDs",
    "Chat sessions", "Chat IDs", "Questions asked", "First question", "All questions", "Products Tyrone suggested", "Product clicks", "Added to cart", "WhatsApp taps",
    "Messages left", "Staff notes", "Test", "Source taken from", ...SOURCE_HEAD];
  const people = [...groups.values()].map((g) => g.sort((a, b) => a.at - b.at));
  people.sort((a, b) => a[0].at - b[0].at);
  return toCsv(head, people.map((g) => {
    const leads = g.filter((i) => i.kind === "lead"), qs = g.filter((i) => i.kind === "question"), chats = g.filter((i) => i.kind === "chat");
    const questionText = uniq([
      ...chats.flatMap((c) => chatQuestions.get(str(c.r.sid)) ?? []),
      ...leads.flatMap((l) => askedInLead(l.r.message)),
      ...qs.map((q) => str(q.r.message).split("\nFrom:")[0].trim()),
    ]);
    const fromLine = qs.map((q) => str(q.r.message).split("\nFrom:")[1] ?? "").find(Boolean) ?? "";
    const lastAt = Math.max(...g.map((i) => i.at), ...chats.map((c) => Number(c.r.last_at) || 0));
    const withSource = [...leads, ...qs].find((i) => parseAttribution(i.r.attribution)?.touch);
    const id = leads[0] ? `TYRONE-LEAD-${leads[0].r.id}` : chats[0] ? `TYRONE-CHAT-${chats[0].r.sid}` : `TYRONE-Q-${qs[0].r.id}`;
    return [
      id, via("tyrone-chat"),
      first([...leads.map((l) => l.r.name), ...chats.map((c) => c.r.name), fromLine.split("·")[0]]),
      first([...leads.map((l) => l.r.email), ...chats.map((c) => c.r.email), ...leads.map((l) => typed(l.r.message).email), typed(fromLine).email]),
      first([...leads.map((l) => l.r.phone), ...chats.map((c) => c.r.phone), ...leads.map((l) => typed(l.r.message).phone), typed(fromLine).phone]),
      when(g[0].at), when(lastAt), leads.length, leads.map((l) => l.r.id).join("; "),
      chats.length, chats.map((c) => c.r.sid).join("; "),
      questionText.length, first([...chats.map((c) => c.r.first_question), questionText[0]]), cap(questionText.join(" | ")),
      uniq(qs.map((q) => q.r.product_name)).join("; "), sum(chats, "product_clicks"), sum(chats, "add_to_cart"), sum(chats, "whatsapp"),
      cap(uniq(leads.map((l) => l.r.message)).join(" | ")), uniq(leads.map((l) => l.r.notes)).join(" | "),
      g.some((i) => Number(i.r.test)) ? "Yes" : "",
      withSource ? (withSource.kind === "lead" ? `Lead ${withSource.r.id}` : `Question ${withSource.r.id}`) : "",
      ...sourceCols(withSource?.r.attribution),
    ];
  }));
}

async function abandonedCarts(o: ExportOpts): Promise<string> {
  const carts = (await listCarts({ status: "all", limit: 100_000 }))
    .filter((c) => (o.includeTest || !c.test) && (!o.from || c.createdAt >= o.from) && (!o.to || c.createdAt <= o.to))
    .sort((a, b) => a.id - b.id);
  // Carts don't store where the shopper came from: take it from the order the cart
  // belongs to, else from a lead with the same email / phone.
  const orderAttr = new Map<string, unknown>();
  for (const r of await rows("SELECT reference, attribution FROM orders")) orderAttr.set(str(r.reference), r.attribution);
  const leadsBy = await leadIndex();
  const head = ["Record ID", "Came in via", "Cart #", "Created", "Last activity", "Email", "First name", "Last name", "Phone", "Street", "Suburb", "City", "Province", "Postal code", "Type", "Status",
    "Items", "Item count", "Cart value (R)", "Recovery emails sent", "Last email", "Came back via", "Order no.", "Recovered", "Recovered order", "Recovered value (R)", "Test", "Last updated",
    "Source taken from", ...SOURCE_HEAD];
  return toCsv(head, carts.map((c) => {
    const ref = [c.orderRef, c.recoveredOrderRef].find((x) => x && orderAttr.get(x));
    const lead = ref ? undefined : personKeys(c.email, c.phone).map((k) => leadsBy.get(k)).find(Boolean);
    return [
      `CART-${c.id}`, via("abandoned-carts"), c.id, when(c.createdAt), when(c.lastActivityAt), c.email, c.firstName, c.lastName, c.phone, c.address?.street, c.address?.suburb, c.address?.city, c.address?.province, c.address?.postalCode,
      SOURCE_LABEL[c.source] ?? c.source, STATUS_LABEL[c.status] ?? c.status,
      c.items.map((i) => `${i.qty}x ${i.name}`).join("; "), c.items.reduce((n, i) => n + (Number(i.qty) || 0), 0), rand(c.total), c.emailsSent, when(c.lastEmailAt),
      c.clickedVia === "email" ? "Recovery email" : c.clickedVia === "popup" ? "Exit popup" : "", c.orderRef ?? "", c.status === "recovered", c.recoveredOrderRef ?? "",
      c.status === "recovered" ? rand(c.recoveredValue) : "", c.test ? "Yes" : "", when(c.updatedAt),
      ref ? `Order ${ref}` : lead ? `Lead ${lead.id} with the same email / phone` : "",
      ...sourceCols(ref ? orderAttr.get(ref) : lead?.attribution),
    ];
  }));
}

async function trafficSources(o: ExportOpts): Promise<string> {
  const p = period("at", o, null);
  const list = await rows(`SELECT * FROM visit_sources ${p.where} ORDER BY id`, p.args);
  const head = ["Record ID", "Came in via", "Visit ID", "Date & time", "Date", "Traffic group", "Source", "Landing page", "Device", "New visitor"];
  return toCsv(head, list.map((r) => [`VISIT-${r.id}`, via("traffic-sources"), r.id, when(r.at), day(Number(r.at)), BUCKET_LABEL[r.bucket as Bucket] ?? r.bucket, r.source, r.landing, r.device, Number(r.first_visit) ? "Yes" : "No"]));
}

async function trafficDaily(o: ExportOpts): Promise<string> {
  type Agg = { visits: number; newVisitors: number; orders: number; paid: number; sales: number; leads: number; enquiries: number };
  const map = new Map<string, Agg>();
  const get = (d: string, b: string) => {
    const k = `${d}|${b}`;
    let a = map.get(k);
    if (!a) map.set(k, (a = { visits: 0, newVisitors: 0, orders: 0, paid: 0, sales: 0, leads: 0, enquiries: 0 }));
    return a;
  };
  const v = period("at", o, null);
  for (const r of await rows(`SELECT at, bucket, first_visit FROM visit_sources ${v.where}`, v.args)) {
    const a = get(day(Number(r.at)), str(r.bucket));
    a.visits++; if (Number(r.first_visit)) a.newVisitors++;
  }
  const bucketOf = (raw: unknown) => originBucket(classifyOrigin(parseAttribution(raw)));
  const po = period("created_at", o);
  for (const r of await rows(`SELECT created_at, status, totals, attribution FROM orders ${po.where}`, po.args)) {
    const a = get(day(Number(r.created_at)), bucketOf(r.attribution));
    a.orders++;
    if (PAID.has(str(r.status))) { a.paid++; a.sales += Number(json<{ total?: number }>(r.totals, {}).total) || 0; }
  }
  for (const r of await rows(`SELECT created_at, attribution FROM contacts ${po.where}`, po.args)) get(day(Number(r.created_at)), bucketOf(r.attribution)).leads++;
  for (const r of await rows(`SELECT created_at, attribution FROM enquiries ${po.where}`, po.args)) get(day(Number(r.created_at)), bucketOf(r.attribution)).enquiries++;
  const head = ["Date", "Traffic group", "Visits", "New visitors", "Orders placed", "Paid orders", "Sales value (R)", "Conversion rate (paid orders / visits)", "Leads", "Enquiries"];
  const out = [...map.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, a]) => {
    const [d, b] = k.split("|");
    return [d, BUCKET_LABEL[b as Bucket] ?? b, a.visits, a.newVisitors, a.orders, a.paid, rand(a.sales), a.visits ? `${((a.paid / a.visits) * 100).toFixed(2)}%` : "", a.leads, a.enquiries];
  });
  return toCsv(head, out);
}

const BUILDERS: Record<Dataset, (o: ExportOpts) => Promise<string>> = {
  orders,
  "contact-form": (o) => leadCard("contact-form", o),
  "whatsapp-quote": (o) => leadCard("whatsapp-quote", o),
  "product-enquiry-whatsapp": (o) => leadCard("product-enquiry-whatsapp", o),
  "whatsapp-chat": (o) => leadCard("whatsapp-chat", o),
  "tyrone-chat": tyronePeople,
  "tyrone-conversations": tyroneConversations,
  "tyrone-questions": (o) => enquiryCard("tyrone-questions", o),
  "whatsapp-taps": (o) => enquiryCard("whatsapp-taps", o),
  "call-taps": (o) => enquiryCard("call-taps", o),
  "abandoned-carts": abandonedCarts,
  "traffic-sources": trafficSources,
  "products-sold": productsSold,
  "traffic-daily": trafficDaily,
};

export function buildCsv(ds: Dataset, o: ExportOpts): Promise<string> { return BUILDERS[ds](o); }

/** "orders_2026-11-01_to_2026-11-30.csv" / "orders_all-time_2026-11-30.csv". */
export function exportName(base: string, o: ExportOpts, ext: string): string {
  const range = o.from || o.to ? `${o.from ? day(o.from) : "start"}_to_${o.to ? day(o.to) : day(Date.now())}` : `all-time_${day(Date.now())}`;
  return `tyre-mall_${base}_${range}.${ext}`;
}

/** Read ?from=YYYY-MM-DD&to=YYYY-MM-DD (or ?days=30) and test=1 (dates in South African time). */
export function parseExportOpts(sp: URLSearchParams): ExportOpts {
  const d = (v: string | null, end: boolean) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(`${v}T${end ? "23:59:59.999" : "00:00:00"}+02:00`) || undefined : undefined);
  const days = Number(sp.get("days"));
  if (days > 0 && days <= 3660) { // "last N days" (today included)
    const start = new Date(Date.now() - (Math.floor(days) - 1) * 86400_000).toLocaleDateString("sv-SE", { timeZone: "Africa/Johannesburg" });
    return { from: d(start, false), includeTest: sp.get("test") === "1" };
  }
  return { from: d(sp.get("from"), false), to: d(sp.get("to"), true), includeTest: sp.get("test") === "1" };
}

// ---- ZIP (several CSVs in one download) ---------------------------------------------

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b: Buffer): number { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** A standard .zip (deflate) of the given files — opens in Windows, macOS and Excel. */
export function zip(files: { name: string; data: string }[]): Buffer {
  const parts: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | Math.floor(now.getSeconds() / 2);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const raw = Buffer.from(f.data, "utf8"), comp = zlib.deflateRawSync(raw, { level: 6 }), name = Buffer.from(f.name, "utf8"), crc = crc32(raw);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
    local.writeUInt16LE(dosTime, 10); local.writeUInt16LE(dosDate, 12); local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    parts.push(local, name, comp);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0); cen.writeUInt16LE(20, 4); cen.writeUInt16LE(20, 6); cen.writeUInt16LE(0x0800, 8); cen.writeUInt16LE(8, 10);
    cen.writeUInt16LE(dosTime, 12); cen.writeUInt16LE(dosDate, 14); cen.writeUInt32LE(crc, 16); cen.writeUInt32LE(comp.length, 20); cen.writeUInt32LE(raw.length, 24);
    cen.writeUInt16LE(name.length, 28); cen.writeUInt32LE(offset, 42);
    central.push(cen, name);
    offset += 30 + name.length + comp.length;
  }
  const cenBuf = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cenBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cenBuf, end]);
}
