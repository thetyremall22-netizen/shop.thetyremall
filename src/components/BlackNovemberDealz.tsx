"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";

// Black November 2026 promo, shown on the home page just under the hero: a
// carousel of deal posters — three per line on computers, two on tablets, one
// per line on phones. It slides on its own (pauses while the shopper hovers,
// touches or uses the arrows / dots, and for anyone who prefers reduced
// motion), can be swiped or clicked through, and every poster opens the
// Black November deals page. Hides itself after the deal ends (posters say
// "Valid until 30 Nov") — end of 30 Nov 2026, South African time.
const ENDS_AT = Date.parse("2026-11-30T23:59:59+02:00");
const HREF = "/black-november-deals";
const AUTO_MS = 4500;

interface Poster { base: string; big: number; alt: string }
const POSTERS: Poster[] = [
  { base: "/brand/black-november-1", big: 1080, alt: "Black November: buy 3 get 1 free on Dunlop AT25 and Bridgestone Dueler 4x4 and SUV tyres, plus a free dashcam when you spend R8,000 or more" },
  { base: "/brand/black-november-2", big: 1080, alt: "Black November: buy 3 get 1 free on Bridgestone Turanza, Goodyear Eagle F1, Continental SportContact and Goodyear Wrangler tyres, plus a free dashcam when you spend R8,000 or more" },
  { base: "/brand/black-november-3", big: 1024, alt: "Buy 3 get 1 free: 185/60R15 Timax, CEAT EcoDrive and Dunlop Touring R1 — sets from R2,898" },
  { base: "/brand/black-november-4", big: 1024, alt: "Buy 3 get 1 free: 225/50R17 Windforce and Radar Dimax Touring — sets from R4,521" },
  { base: "/brand/black-november-5", big: 1024, alt: "Buy 3 get 1 free: 175/65R14 CEAT EcoDrive, 185/65R15 Radar Dimax Touring and Continental PremiumContact 5 — sets from R3,330" },
  { base: "/brand/black-november-6", big: 1024, alt: "Buy 3 get 1 free: 205/55R16 Radar Dimax Touring and CEAT SecuraDrive — sets from R4,290" },
];

export function BlackNovemberDealz() {
  const sectionRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const pausedUntil = useRef(0);
  const hovering = useRef(false);
  const [pos, setPos] = useState(0);
  const [positions, setPositions] = useState(POSTERS.length);

  // Hide once the deal has ended (pages can be cached, so check in the browser).
  useEffect(() => {
    if (Date.now() > ENDS_AT && sectionRef.current) sectionRef.current.hidden = true;
  }, []);

  /** Width of one poster + the gap, and how many "stops" the track has. */
  const measure = useCallback(() => {
    const t = trackRef.current;
    const first = t?.firstElementChild as HTMLElement | null;
    if (!t || !first) return null;
    const gap = parseFloat(getComputedStyle(t).columnGap) || 0;
    const step = first.offsetWidth + gap;
    const visible = Math.max(1, Math.round((t.clientWidth + gap) / step));
    return { t, step, stops: Math.max(1, POSTERS.length - visible + 1) };
  }, []);

  const goTo = useCallback((i: number) => {
    const m = measure();
    if (!m) return;
    const n = ((i % m.stops) + m.stops) % m.stops; // wrap around both ways
    m.t.scrollTo({ left: n * m.step, behavior: "smooth" });
  }, [measure]);

  // Keep the dots in step with the scroll position (swipes, arrows, autoplay).
  useEffect(() => {
    const t = trackRef.current;
    if (!t) return;
    const update = () => {
      const m = measure();
      if (!m) return;
      setPositions(m.stops);
      setPos(Math.min(m.stops - 1, Math.round(m.t.scrollLeft / m.step)));
    };
    update();
    t.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    return () => { t.removeEventListener("scroll", update); window.removeEventListener("resize", update); };
  }, [measure]);

  // Autoplay.
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const id = window.setInterval(() => {
      if (hovering.current || Date.now() < pausedUntil.current || document.hidden) return;
      const m = measure();
      if (!m) return;
      goTo(Math.round(m.t.scrollLeft / m.step) + 1);
    }, AUTO_MS);
    return () => window.clearInterval(id);
  }, [goTo, measure]);

  const pauseAWhile = () => { pausedUntil.current = Date.now() + 10_000; };
  const step = (d: number) => { pauseAWhile(); goTo(pos + d); };

  return (
    <section ref={sectionRef} className="container-x relative z-10 pt-8" aria-labelledby="bf-dealz-title" aria-roledescription="carousel">
      <h2 id="bf-dealz-title" className="skew-italic text-center font-display text-4xl leading-none sm:text-5xl">
        <span className="text-chrome">Black Friday Dealz</span> <span className="text-volt-grad">on Wheelz</span>
      </h2>

      <div
        className="relative mx-auto mt-6 max-w-[420px] sm:max-w-5xl lg:max-w-6xl"
        onMouseEnter={() => { hovering.current = true; }}
        onMouseLeave={() => { hovering.current = false; }}
        onTouchStart={pauseAWhile}
        onFocusCapture={pauseAWhile}
      >
        <div
          ref={trackRef}
          className="flex snap-x snap-mandatory gap-4 overflow-x-auto scroll-smooth [scrollbar-width:none] sm:gap-6 [&::-webkit-scrollbar]:hidden"
        >
          {POSTERS.map((p, i) => (
            <Link
              key={p.base}
              href={HREF}
              aria-label={`Slide ${i + 1} of ${POSTERS.length}: ${p.alt}`}
              className="group block w-full shrink-0 snap-start overflow-hidden rounded-2xl ring-1 ring-line transition hover:ring-volt sm:w-[calc(50%-12px)] lg:w-[calc((100%-48px)/3)]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={`${p.base}-800.webp`}
                srcSet={`${p.base}-540.webp 540w, ${p.base}-800.webp 800w, ${p.base}-${p.big}.webp ${p.big}w`}
                sizes="(min-width: 1024px) 380px, (min-width: 640px) 46vw, min(420px, 92vw)"
                width={1080}
                height={1350}
                alt={p.alt}
                loading="lazy"
                decoding="async"
                draggable={false}
                className="block aspect-[4/5] h-auto w-full object-cover transition-transform duration-300 group-hover:scale-[1.02]"
              />
            </Link>
          ))}
        </div>

        {/* Arrows */}
        <button type="button" onClick={() => step(-1)} aria-label="Previous deals"
          className="absolute left-1 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-ink/70 text-2xl leading-none text-fg ring-1 ring-line backdrop-blur transition hover:bg-volt hover:text-volt-ink sm:-left-5 sm:size-12">
          ‹
        </button>
        <button type="button" onClick={() => step(1)} aria-label="Next deals"
          className="absolute right-1 top-1/2 grid size-10 -translate-y-1/2 place-items-center rounded-full bg-ink/70 text-2xl leading-none text-fg ring-1 ring-line backdrop-blur transition hover:bg-volt hover:text-volt-ink sm:-right-5 sm:size-12">
          ›
        </button>
      </div>

      {/* Dots */}
      <div className="mt-4 flex justify-center gap-2">
        {Array.from({ length: positions }, (_, i) => (
          <button key={i} type="button" onClick={() => { pauseAWhile(); goTo(i); }} aria-label={`Show deals ${i + 1}`}
            aria-current={i === pos}
            className={`h-2.5 rounded-full transition-all ${i === pos ? "w-7 bg-volt" : "w-2.5 bg-line-2 hover:bg-muted"}`} />
        ))}
      </div>
    </section>
  );
}
