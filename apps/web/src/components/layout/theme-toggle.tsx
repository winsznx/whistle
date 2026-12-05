"use client";

import { useSyncExternalStore } from "react";
import { readTheme, setTheme, subscribeTheme, type Theme } from "@/lib/theme";

const serverTheme = (): Theme => "light";

function ThemeIcon() {
  return (
    <>
      <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 dark:hidden">
        <path d="M13.5 9.6A5.6 5.6 0 0 1 6.4 2.5a5.6 5.6 0 1 0 7.1 7.1Z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
      </svg>
      <svg aria-hidden viewBox="0 0 16 16" className="hidden size-4 shrink-0 dark:block">
        <circle cx="8" cy="8" r="2.9" fill="none" stroke="currentColor" strokeWidth="1.5" />
        <path
          d="M8 1.2v1.6M8 13.2v1.6M1.2 8h1.6M13.2 8h1.6M3.2 3.2l1.1 1.1M11.7 11.7l1.1 1.1M3.2 12.8l1.1-1.1M11.7 4.3l1.1-1.1"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      </svg>
    </>
  );
}

/** `icon` sits in the header bar; `row` is the labelled version inside the mobile menu, where the bar has no room. */
export function ThemeToggle({ variant = "icon", className = "" }: { variant?: "icon" | "row"; className?: string }) {
  const dark = useSyncExternalStore(subscribeTheme, readTheme, serverTheme) === "dark";
  const toggle = () => setTheme(dark ? "light" : "dark");

  if (variant === "row") {
    return (
      <button
        type="button"
        aria-pressed={dark}
        onClick={toggle}
        className={`flex w-full items-center justify-between rounded-[10px] px-3 py-2.5 text-left text-base text-ink-2 ${className}`}
      >
        Dark mode
        <span aria-hidden className="inline-flex items-center gap-2 text-[0.875rem] text-muted">
          {dark ? "On" : "Off"}
          <ThemeIcon />
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      aria-pressed={dark}
      aria-label="Dark mode"
      title="Dark mode"
      onClick={toggle}
      className={`inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-line-strong text-ink-2 transition-colors hover:border-ink hover:text-ink ${className}`}
    >
      <ThemeIcon />
    </button>
  );
}
