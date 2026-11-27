import Image from "next/image";
import Link from "next/link";
import {
  meta,
  bestSellers,
  dealProducts,
  wheelProducts,
} from "@/lib/catalogue";
import { ProductCard, ProductRailCard } from "@/components/ProductCard";
import { TyreWheelSearch } from "@/components/TyreWheelSearch";
import { Hero } from "@/components/Hero";
import { BlackNovemberDealz } from "@/components/BlackNovemberDealz";
import { Reveal } from "@/components/Reveal";
import { AnimatedRating } from "@/components/AnimatedRating";
import { RotatingReviews } from "@/components/RotatingReviews";
import { AboutTeam } from "@/components/AboutTeam";
import { BrandTile } from "@/components/BrandTile";
import { menuBrands, filterBrands } from "@/lib/brand-registry";
import { Arrow } from "@/components/icons";
import { HappyPayLogo } from "@/components/HappyPayLogo";
import { HappyPayQualify } from "@/components/HappyPayQualify";
import { HomeBanners, LiteYouTube } from "@/components/HomeBanners";
import { getHomeContent, type ProductSection } from "@/lib/home-content";
import { productsFromCategories } from "@/lib/home-products";
import { categoryPath } from "@/lib/shop-url";
import { DragScroll } from "@/components/DragScroll";
import { getRatingSummary, getFeaturedReviews } from "@/lib/reviews";
import { homeJsonLd, ldJson } from "@/lib/site-schema";

import type { Metadata } from "next";

// The home page's one address for Google (www, trailing "?…" tags etc. all point here).
export const metadata: Metadata = {
  title: { absolute: "Buy Tyres & Mag Wheels Online in South Africa | The Tyre Mall" },
  description:
    "South Africa's largest online tyre supplier. Buy car, SUV, 4x4 and truck tyres and mag wheels online. Free nationwide delivery on 2 or more tyres. Pay by card, EFT or HappyPay.",
  alternates: { canonical: "/" },
};

export default async function Home() {
  const home = await getHomeContent();
  // Each product row is automatic, or built from the categories chosen in
  // Admin → Content → Home page (falls back to automatic if those are empty).
  const pick = async (sec: ProductSection, auto: (n: number) => Promise<Awaited<ReturnType<typeof bestSellers>>>) => {
    if (sec.source === "categories" && sec.categories.length) {
      const list = await productsFromCategories(sec.categories, sec.limit);
      if (list.length) return list;
    }
    return auto(sec.limit);
  };
  const viewAll = (sec: ProductSection, fallback: string) => (sec.source === "categories" && sec.categories[0] ? categoryPath(sec.categories[0]) : fallback);
  const [sellers, deals, mags, ratingSummary, reviews, siteLd] = await Promise.all([
    pick(home.fanFavourites, bestSellers), pick(home.deals, dealProducts), pick(home.mags, wheelProducts), getRatingSummary(), getFeaturedReviews(), homeJsonLd(),
  ]);
  const [brandWall, brandOptions] = await Promise.all([menuBrands(), filterBrands()]);
  const [tileA, tileB] = home.tiles.items;
  const tagList = (t: string) => t.split("|").map((x) => x.trim()).filter(Boolean);

  return (
    <>
      {/* Who The Tyre Mall is + the site search, for Google (schema.org). */}
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ldJson(siteLd) }} />
      <Hero image={home.hero.image} />

      {/* ============ BLACK NOVEMBER PROMO (hides itself after 30 Nov 2026) ============ */}
      <BlackNovemberDealz />

      {/* ============ DUAL SEARCH ============ */}
      <section className="container-x relative z-10 -mt-4 py-8">
        <Reveal>
          <TyreWheelSearch
            tyreBrands={brandOptions.map((b) => b.name).filter((b) => !meta.wheelBrands.includes(b))}
            wheelBrands={meta.wheelBrands}
          />
        </Reveal>
      </section>

      {/* ============ MARKETING BANNERS (Admin → Content → Home page) ============ */}
      {home.banners.show && home.banners.slides.length > 0 && (
        <section className="container-x pb-10">
          <Reveal variant="zoom">
            <HomeBanners slides={home.banners.slides} mode={home.banners.mode} intervalSec={home.banners.intervalSec} />
          </Reveal>
        </section>
      )}

      {/* ============ FEATURE TILES ============ */}
      {home.tiles.show && (
        <section className="container-x grid gap-4 pb-10 sm:grid-cols-2">
          <Reveal variant="left">
            <FeatureTile title={tileA.title} tags={tagList(tileA.tags)} href={tileA.href} cta={tileA.cta} image={tileA.image} />
          </Reveal>
          <Reveal variant="zoom" delay={80}>
            <FeatureTile title={tileB.title} tags={tagList(tileB.tags)} href={tileB.href} cta={tileB.cta} image={tileB.image} />
          </Reveal>
        </section>
      )}

      {/* ============ SOCIAL PROOF (moved up) ============ */}
      {home.reviews.show && (
      <section className="container-x py-12">
        <Reveal>
          <SectionHead eyebrow={home.reviews.eyebrow.replace("{rating}", String(ratingSummary.overall))} silver={home.reviews.silver} green={home.reviews.green} />
        </Reveal>
        <div className="mt-6 grid gap-4 lg:grid-cols-[minmax(0,340px)_1fr]">
          <Reveal variant="left"><AnimatedRating overall={ratingSummary.overall} count={ratingSummary.count} sourceCopy={ratingSummary.sourceCopy} /></Reveal>
          <RotatingReviews reviews={reviews.map((r) => ({ name: r.location ? `${r.name}, ${r.location}` : r.name, text: r.quote, rating: r.rating }))} />
        </div>
      </section>
      )}

      {/* ============ BEST SELLERS ============ */}
      {home.fanFavourites.show && (
      <section className="container-x pb-12">
        <Reveal><SectionHead eyebrow={home.fanFavourites.eyebrow} silver={home.fanFavourites.silver} green={home.fanFavourites.green} href={viewAll(home.fanFavourites, "/shop")} /></Reveal>
        <DragScroll className="no-scrollbar -mx-4 mt-4 flex gap-4 overflow-x-auto px-4 py-6">
          {sellers.map((p, i) => (
            <Reveal key={p.id} delay={i * 50} className="shrink-0"><ProductRailCard p={p} /></Reveal>
          ))}
        </DragScroll>
      </section>
      )}

      {/* ============ PAY LATER — HappyPay (yellow / black) ============ */}
      {home.happyPay.show && (
      <section className="cv-auto container-x pb-12">
        <Reveal variant="zoom">
          <div className="relative overflow-hidden rounded-2xl bg-[#FFD400] p-6 sm:p-10">
            {/* faint black checker texture */}
            <div className="checker pointer-events-none absolute right-0 top-0 h-full w-28 opacity-10" />
            <div className="relative flex flex-col items-start gap-6 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                {/* Official HappyPay wordmark */}
                <HappyPayLogo className="h-9 w-auto text-black sm:h-11" />
                <h3 className="skew-italic mt-4 whitespace-pre-line font-display text-5xl font-black leading-[0.82] tracking-tight text-black sm:text-7xl">
                  {home.happyPay.heading}
                </h3>
                <p className="mt-4 max-w-lg text-base font-bold text-black/80 sm:text-lg">
                  {home.happyPay.body}
                </p>
              </div>
              <HappyPayQualify
                className="shrink-0 whitespace-nowrap rounded-xl bg-black px-8 py-4 text-base font-extrabold text-[#FFD400] shadow-[0_10px_30px_-10px_rgba(0,0,0,0.5)] transition-transform hover:scale-[1.04]"
              >
                {home.happyPay.cta}
              </HappyPayQualify>
            </div>
          </div>
        </Reveal>
      </section>
      )}

      {/* ============ FEATURED VIDEO (optional) ============ */}
      {home.video.show && home.video.youtubeId && (
        <section className="container-x pb-12">
          <div className={`mx-auto ${{ full: "max-w-none", large: "max-w-5xl", medium: "max-w-3xl", small: "max-w-xl" }[home.video.size] ?? "max-w-5xl"} ${home.video.shape === "9:16" ? "!max-w-sm" : ""}`}>
            {(home.video.eyebrow || home.video.heading) && (
              <Reveal>
                <div className="mb-4">
                  {home.video.eyebrow && <span className="eyebrow">{home.video.eyebrow}</span>}
                  {home.video.heading && <h2 className="skew-italic mt-1 font-display text-3xl leading-none sm:text-4xl"><span className="text-volt-grad">{home.video.heading}</span></h2>}
                </div>
              </Reveal>
            )}
            <LiteYouTube id={home.video.youtubeId} title={home.video.heading || "The Tyre Mall"} shape={home.video.shape} />
            {home.video.caption && <p className="mt-3 text-sm text-muted">{home.video.caption}</p>}
          </div>
        </section>
      )}

      {/* ============ DEALS ============ */}
      {home.deals.show && (
      <section className="cv-auto container-x pb-12">
        <Reveal>
          <div className="mb-6 flex items-end justify-between gap-4 border-l-4 border-sale pl-4">
            <div>
              <span className="eyebrow !text-sale">{home.deals.eyebrow}</span>
              <h2 className="skew-italic mt-1 font-display text-4xl leading-none sm:text-5xl">
                <span className="text-chrome">{home.deals.silver}</span> <span className="text-volt-grad">{home.deals.green}</span>
              </h2>
            </div>
            <Link href={viewAll(home.deals, "/product-category/hot-dealz")} className="btn btn-ghost shrink-0">All deals</Link>
          </div>
        </Reveal>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {deals.map((p, i) => (
            <Reveal key={p.id} delay={(i % 4) * 70}><ProductCard p={p} /></Reveal>
          ))}
        </div>
      </section>
      )}

      {/* ============ MAG WHEELS ============ */}
      {home.mags.show && mags.length > 0 && (
        <section className="container-x pb-12">
          <Reveal><SectionHead eyebrow={home.mags.eyebrow} silver={home.mags.silver} green={home.mags.green} href={viewAll(home.mags, "/product-category/mag-wheel")} /></Reveal>
          <DragScroll className="no-scrollbar -mx-4 mt-4 flex gap-4 overflow-x-auto px-4 py-6">
            {mags.map((p, i) => (
              <Reveal key={p.id} delay={i * 50} className="shrink-0"><ProductRailCard p={p} /></Reveal>
            ))}
          </DragScroll>
        </section>
      )}

      {/* ============ ABOUT / OUR STORY + TEAM ============ */}
      {home.about.show && <AboutTeam />}

      {/* ============ BRAND WALL ============ */}
      {home.brands.show && (
      <section className="cv-auto border-y border-line bg-ink-2">
        <div className="container-x py-10">
          <Reveal>
            <div className="mb-6 text-center">
              <span className="eyebrow">{home.brands.eyebrow}</span>
              <h2 className="skew-italic mt-1 font-display text-3xl leading-none sm:text-4xl">
                <span className="text-chrome">{home.brands.silver}</span> <span className="text-volt-grad">{home.brands.green}</span>
              </h2>
            </div>
          </Reveal>
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-4 lg:grid-cols-8">
            {brandWall.map((b, i) => (
              <Reveal key={b.name} delay={(i % 8) * 35}>
                <BrandTile brand={b.name} logo={b.logo} />
              </Reveal>
            ))}
          </div>
          <div className="mt-6 text-center">
            <Link href="/shop" className="inline-flex items-center gap-1 text-sm font-bold tracking-wide text-volt hover:brightness-125">
              VIEW ALL BRANDS <Arrow width={14} height={14} />
            </Link>
          </div>
        </div>
      </section>
      )}
    </>
  );
}

// Smaller copies of the built-in feature-tile photos (public/brand/tile-*-800/1280.webp).
const TILE_SIZES: Record<string, string> = {
  "/brand/tile-tyres.webp": "/brand/tile-tyres-800.webp 800w, /brand/tile-tyres-1280.webp 1280w,",
  "/brand/tile-wheels.webp": "/brand/tile-wheels-800.webp 800w, /brand/tile-wheels-1280.webp 1280w,",
};

function FeatureTile({ title, tags, href, cta, image }: { title: string; tags: string[]; href: string; cta: string; image: string }) {
  return (
    <Link href={href} className="glow-hover group relative block aspect-[16/9] overflow-hidden rounded-2xl border border-line sm:aspect-[16/7]">
      {TILE_SIZES[image] ? (
        // Built-in tiles come in 800 / 1280 / full widths, so phones download ~35 KB instead of ~240 KB.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={image}
          srcSet={`${TILE_SIZES[image]} ${image} 2048w`}
          sizes="(max-width: 639px) 100vw, (max-width: 1280px) 50vw, 640px"
          alt={title}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 size-full object-cover object-center transition-transform duration-700 group-hover:scale-[1.06]"
        />
      ) : (
        <Image
          src={image}
          alt={title}
          fill
          unoptimized={!image.startsWith("/brand/")}
          sizes="(max-width:1024px) 100vw, 640px"
          className="object-cover object-center transition-transform duration-700 group-hover:scale-[1.06]"
        />
      )}
      {/* legibility gradients */}
      <div className="absolute inset-0 bg-[linear-gradient(90deg,#0a0b0d_0%,rgba(10,11,13,0.72)_32%,rgba(10,11,13,0.18)_64%,transparent_100%)]" />
      <div className="absolute inset-x-0 bottom-0 h-20 bg-[linear-gradient(0deg,rgba(10,11,13,0.6),transparent)]" />
      {/* copy — large text overlay */}
      <div className="absolute inset-0 flex flex-col justify-center p-6 sm:p-9">
        <h3 className="skew-italic text-chrome font-display text-7xl leading-[0.82] drop-shadow-[0_4px_18px_rgba(0,0,0,0.7)] sm:text-8xl">{title}</h3>
        <p className="mt-3 text-[11px] font-bold uppercase tracking-[0.12em] text-fg/90 drop-shadow sm:text-xs">{tags.join("  |  ")}</p>
        <span className="btn btn-volt-outline mt-5 w-fit px-6 py-2.5 text-sm">
          {cta} <Arrow width={15} height={15} />
        </span>
      </div>
    </Link>
  );
}

function SectionHead({ eyebrow, silver, green, href }: { eyebrow: string; silver: string; green: string; href?: string }) {
  return (
    <div className="flex items-end justify-between gap-4">
      <div>
        <span className="eyebrow">{eyebrow}</span>
        <h2 className="skew-italic mt-1 font-display text-4xl leading-none sm:text-5xl">
          <span className="text-chrome">{silver}</span> <span className="text-volt-grad">{green}</span>
        </h2>
      </div>
      {href && <Link href={href} className="btn btn-ghost shrink-0">View all</Link>}
    </div>
  );
}
