"use client";

import { useEffect } from "react";

/**
 * Keeps the floating chat buttons (WhatsApp, AI Tyre Guy) from covering the
 * footer's payment strip and last line (copyright + "designed, built and hosted by" credit).
 * When that line scrolls into view, sets `--float-lift` on <html> to how far it
 * reaches up into the screen (plus a small gap), so the buttons ride up and
 * stop just above it. 0px the rest of the time.
 * On phones a button that would still sit on the footer's "Visit us" contact
 * text gets `data-covered`, which fades it out (see globals.css).
 */
export function useFloatLift(): void {
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    let last = -1;
    const measure = () => {
      frame = 0;
      const footer = document.querySelector("footer");
      const stop = document.querySelector<HTMLElement>("[data-float-stop]");
      let lift = 0;
      // Only measure once the footer is actually on screen (it renders lazily
      // with content-visibility, so measurements before then aren't reliable).
      if (footer && stop && footer.getBoundingClientRect().top < window.innerHeight) {
        const top = stop.getBoundingClientRect().top;
        if (top > 0 && top < window.innerHeight) lift = Math.round(window.innerHeight - top + 8);
      }
      if (lift !== last) {
        last = lift;
        root.style.setProperty("--float-lift", `${lift}px`);
      }
      // Phones: the footer stacks into one column, so there's no clear space for
      // the buttons above the payment strip. A button that would sit on top of
      // the "Visit us" address / email / hours text fades out until it's clear.
      const avoid = document.querySelector<HTMLElement>("[data-float-avoid]");
      const phone = window.innerWidth < 640;
      const lines: DOMRect[] = [];
      if (phone && avoid && lift > 0) {
        // Measure the text itself (each line), not the full-width block boxes,
        // so a button beside a short line isn't hidden for nothing.
        const range = document.createRange();
        const walk = document.createTreeWalker(avoid, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
          if (!n.textContent?.trim()) continue;
          range.selectNodeContents(n);
          for (const r of range.getClientRects()) if (r.width > 0 && r.height > 0) lines.push(r);
        }
      }
      document.querySelectorAll<HTMLElement>("[data-float-btn]").forEach((btn) => {
        const b = btn.getBoundingClientRect();
        const covers = lines.some((r) => r.left < b.right + 4 && r.right > b.left - 4 && r.top < b.bottom + 4 && r.bottom > b.top - 4);
        if (covers) btn.setAttribute("data-covered", "");
        else btn.removeAttribute("data-covered");
      });
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(measure); };
    measure();
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
      root.style.removeProperty("--float-lift");
      document.querySelectorAll("[data-float-btn][data-covered]").forEach((b) => b.removeAttribute("data-covered"));
    };
  }, []);
}
