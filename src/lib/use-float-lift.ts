"use client";

import { useEffect } from "react";

/**
 * Keeps the floating chat buttons (WhatsApp, AI Tyre Guy) from covering the
 * footer's payment strip and last line (copyright + "designed, built and hosted by" credit).
 * When that line scrolls into view, sets `--float-lift` on <html> to how far it
 * reaches up into the screen (plus a small gap), so the buttons ride up and
 * stop just above it. 0px the rest of the time.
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
    };
  }, []);
}
