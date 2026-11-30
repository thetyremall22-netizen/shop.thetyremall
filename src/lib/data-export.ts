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

export const DATASETS = {
  orders: { label: "Orders", perm: "orders.view", desc: "One row per order: customer, delivery, totals, discounts, payment and source." },
  "order-items": { label: "Order items", perm: "orders.view", desc: "One row per product in each order (brand, size/SKU, qty, price) for product and brand analysis." },
  leads: { label: "Leads", perm: "leads.view", desc: "Contact form, WhatsApp quote / enquiry / chat and Tyrone leads, with the details left and the source." },
  enquiries: { label: "Enquiries", perm: "leads.view", desc: "Tyrone questions, WhatsApp taps and call taps (product, store) with the source." },
  "tyrone-chats": { label: "Tyrone conversations", perm: "leads.view", desc: "One row per Tyrone chat: details left, first question and what they did next." },
  "abandoned-carts": { label: "Abandoned carts", perm: "leads.view", desc: "Every cart: customer, items, value, recovery emails and whether it was recovered." },
  "traffic-visits": { label: "Traffic: every visit", perm: "orders.view", desc: "One row per website visit: date, traffic source, landing page and device." },
  "traffic-daily": { label: "Traffic: daily by source", perm: "orders.view", desc: "Visits, new visitors, orders, paid orders, sales value and leads per day per traffic source." },
} as const satisfies Record<string, { label: string; perm: Perm; desc: string }>;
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
const LEAD_TYPE: Record<string, string> = {
  contact: "Contact form", "whatsapp-quote": "WhatsApp quote", "whatsapp-enquiry": "Product enquiry (WhatsApp)", "whatsapp-chat": "WhatsApp chat", tyrone: "Tyrone chat (left details)",
};
const ENQUIRY_TYPE: Record<string, string> = { tyrone: "Tyrone question", whatsapp: "WhatsApp tap", call: "Call tap" };

interface OrderItem { id?: number; slug?: string; name?: string; brand?: string; sku?: string; price?: number; type?: string; qty?: number; roadHazard?: boolean; alignment?: boolean; balanceQty?: number }

async function orders(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT * FROM orders ${p.where} ORDER BY id`, p.args);
  const head = [
    "Order no.", "Order ID", "Date", "Status", "Paid", "Payment method", "PayFast payment ID", "Refunded",
    "First name", "Last name", "Email", "Phone", "Delivery or fitment", "Street", "Suburb", "City", "Province", "Postal code", "Fitment store", "Fitment date",
    "Items", "Brands", "Tyre qty", "Item count", "Subtotal (R)", "Set discount (R)", "Deal discount (R)", "Deals", "Coupon code", "Coupon discount (R)",
    "Road hazard (R)", "Alignment (R)", "Balancing (R)", "Delivery fee (R)", "Free delivery", "Order total (R)", "Test order", "Last updated",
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
      r.reference, r.order_id, when(r.created_at), STATUS[status] ?? status, PAID.has(status), r.payment_method, r.pf_payment_id, Number(r.refunded) ? "Yes" : "",
      c.firstName, c.lastName, c.email, c.phone, d.method === "delivery" ? "Delivery" : d.method ? "Fitment / collect" : "", d.address?.street, d.address?.suburb, d.address?.city, d.address?.province, d.address?.postalCode, d.fitmentStore, d.fitmentDate,
      items.map((i) => `${i.qty ?? 1}x ${i.name ?? ""}${i.sku ? ` (${i.sku})` : ""}`).join("; "), [...new Set(items.map((i) => i.brand).filter(Boolean))].join("; "),
      t.tyreQty, t.itemCount, rand(t.subtotal), rand(t.setDiscount), rand(t.dealDiscount ?? 0), deals.map((x) => `${x.label ?? ""}: ${x.name ?? ""} (−R${rand(x.amount)})`).join("; "),
      t.couponCode, rand(t.couponDiscount ?? 0), rand(t.hazardTotal), rand(t.alignmentTotal), rand(t.balanceTotal), rand(t.delivery), Boolean(t.freeDelivery), rand(t.total),
      Number(r.test) ? "Yes" : "", when(r.updated_at),
      ...sourceCols(r.attribution),
    ];
  });
  return toCsv(head, out);
}

async function orderItems(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT reference, status, created_at, payment_method, items, attribution, test FROM orders ${p.where} ORDER BY id`, p.args);
  const head = ["Order no.", "Date", "Status", "Paid", "Payment method", "Product ID", "Product", "Brand", "SKU", "Type", "Qty", "Unit price (R)", "Line total (R)",
    "Road hazard", "Alignment", "Balancing qty", "Product URL", "Came from", "Traffic group", "Campaign", "Test order"];
  const out: unknown[][] = [];
  for (const r of list) {
    const src = sourceCols(r.attribution);
    for (const i of json<OrderItem[]>(r.items, [])) {
      const qty = i.qty ?? 1;
      out.push([r.reference, when(r.created_at), STATUS[str(r.status)] ?? r.status, PAID.has(str(r.status)), r.payment_method,
        i.id, i.name, i.brand, i.sku, i.type === "wheel" ? "Mag wheel" : i.type === "tyre" ? "Tyre" : i.type, qty, rand(i.price), rand((i.price ?? 0) * qty),
        Boolean(i.roadHazard), Boolean(i.alignment), i.balanceQty ?? "", i.slug ? `https://thetyremall.co.za/product/${i.slug}` : "",
        src[0], src[3], src[6], Number(r.test) ? "Yes" : ""]);
    }
  }
  return toCsv(head, out);
}

async function leads(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT * FROM contacts ${p.where} ORDER BY id`, p.args);
  const head = ["Lead ID", "Date", "Lead type", "Name", "Email", "Phone", "Message", "Product", "SKU", "Product URL", "Staff notes", "Last updated", "Test", ...SOURCE_HEAD];
  return toCsv(head, list.map((r) => [
    r.id, when(r.created_at), LEAD_TYPE[str(r.source)] ?? r.source, r.name, r.email, r.phone, r.message, r.product_name, r.sku, r.product_url, r.notes, when(r.updated_at), Number(r.test) ? "Yes" : "",
    ...sourceCols(r.attribution),
  ]));
}

async function enquiries(o: ExportOpts): Promise<string> {
  const p = period("created_at", o);
  const list = await rows(`SELECT * FROM enquiries ${p.where} ORDER BY id`, p.args);
  const head = ["Enquiry ID", "Date", "Enquiry type", "Product", "SKU", "Product price (R)", "Product URL", "Message / question", "Store", "Test", ...SOURCE_HEAD];
  return toCsv(head, list.map((r) => [
    r.id, when(r.created_at), ENQUIRY_TYPE[str(r.type)] ?? r.type, r.product_name, r.sku, rand(r.price), r.product_slug ? `https://thetyremall.co.za/product/${r.product_slug}` : "",
    r.message, r.store_name, Number(r.test) ? "Yes" : "",
    ...sourceCols(r.attribution),
  ]));
}

async function tyroneChats(o: ExportOpts): Promise<string> {
  const p = period("started_at", o);
  const list = await rows(`SELECT * FROM tyrone_journeys ${p.where} ORDER BY started_at`, p.args);
  const head = ["Chat ID", "Started", "Last activity", "Name", "Email", "Phone", "First question", "Questions asked", "Product clicks", "Added to cart", "WhatsApp taps", "Pages viewed", "Test"];
  return toCsv(head, list.map((r) => [
    r.sid, when(r.started_at), when(r.last_at), r.name, r.email, r.phone, r.first_question, r.questions, r.product_clicks, r.add_to_cart, r.whatsapp, r.page_views, Number(r.test) ? "Yes" : "",
  ]));
}

async function abandonedCarts(o: ExportOpts): Promise<string> {
  const carts = (await listCarts({ status: "all", limit: 100_000 }))
    .filter((c) => (o.includeTest || !c.test) && (!o.from || c.createdAt >= o.from) && (!o.to || c.createdAt <= o.to))
    .sort((a, b) => a.id - b.id);
  const head = ["Cart #", "Created", "Last activity", "Email", "First name", "Last name", "Phone", "Street", "Suburb", "City", "Province", "Postal code", "Type", "Status",
    "Items", "Item count", "Cart value (R)", "Recovery emails sent", "Last email", "Came back via", "Order no.", "Recovered", "Recovered order", "Recovered value (R)", "Test", "Last updated"];
  return toCsv(head, carts.map((c) => [
    c.id, when(c.createdAt), when(c.lastActivityAt), c.email, c.firstName, c.lastName, c.phone, c.address?.street, c.address?.suburb, c.address?.city, c.address?.province, c.address?.postalCode,
    SOURCE_LABEL[c.source] ?? c.source, STATUS_LABEL[c.status] ?? c.status,
    c.items.map((i) => `${i.qty}x ${i.name}`).join("; "), c.items.reduce((n, i) => n + (Number(i.qty) || 0), 0), rand(c.total), c.emailsSent, when(c.lastEmailAt),
    c.clickedVia === "email" ? "Recovery email" : c.clickedVia === "popup" ? "Exit popup" : "", c.orderRef ?? "", c.status === "recovered", c.recoveredOrderRef ?? "",
    c.status === "recovered" ? rand(c.recoveredValue) : "", c.test ? "Yes" : "", when(c.updatedAt),
  ]));
}

async function trafficVisits(o: ExportOpts): Promise<string> {
  const p = period("at", o, null);
  const list = await rows(`SELECT * FROM visit_sources ${p.where} ORDER BY id`, p.args);
  const head = ["Visit ID", "Date & time", "Date", "Traffic group", "Source", "Landing page", "Device", "New visitor"];
  return toCsv(head, list.map((r) => [r.id, when(r.at), day(Number(r.at)), BUCKET_LABEL[r.bucket as Bucket] ?? r.bucket, r.source, r.landing, r.device, Number(r.first_visit) ? "Yes" : "No"]));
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
  orders, "order-items": orderItems, leads, enquiries, "tyrone-chats": tyroneChats, "abandoned-carts": abandonedCarts, "traffic-visits": trafficVisits, "traffic-daily": trafficDaily,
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
