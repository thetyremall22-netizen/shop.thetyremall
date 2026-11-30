import Link from "next/link";

/** "Export … CSV" buttons above an admin list (plain links: the browser downloads the file). */
export function ExportLinks({ links }: { links: { href: string; label: string }[] }) {
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {links.map((l) => (
        <a key={l.href} href={l.href} download className="btn btn-dark h-9 px-3 text-xs">{l.label}</a>
      ))}
      <Link href="/admin/settings" className="self-center text-xs text-muted underline hover:text-fg">More exports &amp; date ranges</Link>
    </div>
  );
}
