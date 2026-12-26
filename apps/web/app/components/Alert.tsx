"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";

const margin = 12;

// Bring a message on screen with the least movement. `block: "nearest"` also scrolls the wide detail panel,
// which scrolls on its own. A message taller than the space is aligned to its start so its text line is visible.
// Nothing moves when it is already visible, and focus is never touched.
export function revealAlert(element: HTMLElement) {
  const box = element.getBoundingClientRect();
  let top = 0;
  let bottom = window.innerHeight;
  for (let parent = element.parentElement; parent; parent = parent.parentElement) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY !== "auto" && overflowY !== "scroll") continue;
    const area = parent.getBoundingClientRect();
    top = Math.max(top, area.top);
    bottom = Math.min(bottom, area.bottom);
  }
  if (box.top >= top && box.bottom <= bottom) return;
  element.style.scrollMarginBlock = `${margin}px`;
  element.scrollIntoView({ block: box.height > bottom - top - 2 * margin ? "start" : "nearest" });
}

// `stamp` changes with every new message (even an identical one), so a repeated failure is revealed again.
export function Alert({ stamp, as: Tag = "p", children }: { stamp: unknown; as?: "p" | "div"; children: ReactNode }) {
  const ref = useRef<HTMLParagraphElement & HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (ref.current) revealAlert(ref.current);
  }, [stamp]);
  return <Tag ref={ref} className="error inline" role="alert">{children}</Tag>;
}
