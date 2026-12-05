"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { ThemeToggle } from "./theme-toggle";
import { WalletButton } from "./wallet-button";

const NAV = [
  { href: "/", label: "Live" },
  { href: "/bets", label: "My bets" },
  { href: "/house", label: "House" },
  { href: "/evidence", label: "Proof" },
  { href: "/health", label: "Health" },
  { href: "/integrate", label: "Integrate" },
  { href: "/how", label: "How it works" },
] as const;

function isActive(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/match/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function WhistleMark() {
  return (
    <svg aria-hidden viewBox="0 0 28 28" className="size-7">
      <rect width="28" height="28" rx="8" fill="currentColor" />
      <circle cx="11" cy="15.5" r="5" fill="none" stroke="var(--canvas)" strokeWidth="2.2" />
      <path d="M14.5 12h8.5v3.2h-6" fill="none" stroke="var(--canvas)" strokeWidth="2.2" strokeLinejoin="round" />
    </svg>
  );
}

export function SiteHeader() {
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPath, setMenuPath] = useState(pathname);
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    setMenuOpen(false);
  }

  return (
    <header className="sticky top-0 z-30 border-b border-line bg-canvas/95 backdrop-blur-[2px]">
      <div className="container-site flex h-16 items-center gap-6">
        <Link href="/" className="flex items-center gap-2.5 text-ink" aria-label="Whistle, live board">
          <WhistleMark />
          <span className="text-[1.125rem] font-semibold tracking-tight">Whistle</span>
        </Link>
        <nav aria-label="Main" className="hidden flex-1 items-center gap-1 lg:flex">
          {NAV.map((item) => {
            const active = isActive(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={`rounded-full px-3 py-1.5 text-[0.9375rem] transition-colors ${active ? "bg-wash font-medium text-ink" : "text-muted hover:text-ink"}`}
              >
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex items-center gap-2">
          <ThemeToggle className="max-sm:hidden" />
          <WalletButton />
          <button
            type="button"
            className="inline-flex size-9 items-center justify-center rounded-full border border-line-strong lg:hidden"
            aria-expanded={menuOpen}
            aria-controls="mobile-nav"
            aria-label={menuOpen ? "Close menu" : "Open menu"}
            onClick={() => setMenuOpen((o) => !o)}
          >
            <svg aria-hidden viewBox="0 0 16 16" className="size-4">
              {menuOpen ? (
                <path d="M3 3l10 10M13 3L3 13" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              ) : (
                <path d="M2 5h12M2 11h12" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
              )}
            </svg>
          </button>
        </div>
      </div>
      {menuOpen ? (
        <nav id="mobile-nav" aria-label="Main" className="border-t border-line lg:hidden">
          <ul className="container-site grid gap-1 py-3">
            {NAV.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    className={`block rounded-[10px] px-3 py-2.5 text-base ${active ? "bg-wash font-medium" : "text-ink-2"}`}
                  >
                    {item.label}
                  </Link>
                </li>
              );
            })}
            <li className="mt-1 border-t border-line pt-2 sm:hidden">
              <ThemeToggle variant="row" />
            </li>
          </ul>
        </nav>
      ) : null}
    </header>
  );
}
