"use client";

import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from "react";

export type ToastTone = "matched" | "voided" | "error" | "info";

interface Toast {
  id: number;
  tone: ToastTone;
  message: string;
}

interface ToastApi {
  push: (tone: ToastTone, message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

const DISMISS_MS = 7_000;

function ToneIcon({ tone }: { tone: ToastTone }) {
  if (tone === "matched") {
    return (
      <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 text-open">
        <path d="M3 8.5l3 3 7-7" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  }
  if (tone === "voided") {
    return <span aria-hidden className="mt-0.5 inline-block h-3.5 w-2.5 shrink-0 rotate-[8deg] rounded-[2px] bg-stop ring-1 ring-stop-line" />;
  }
  if (tone === "error") {
    return (
      <svg aria-hidden viewBox="0 0 16 16" className="size-4 shrink-0 text-danger">
        <path d="M4 4l8 8M12 4l-8 8" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      </svg>
    );
  }
  return <span aria-hidden className="mt-1 inline-block size-2 shrink-0 rounded-full bg-ink" />;
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(1);

  const dismiss = useCallback((id: number) => setToasts((list) => list.filter((t) => t.id !== id)), []);

  const push = useCallback(
    (tone: ToastTone, message: string) => {
      const id = nextId.current++;
      setToasts((list) => [...list.slice(-3), { id, tone, message }]);
      setTimeout(() => dismiss(id), DISMISS_MS);
    },
    [dismiss],
  );

  const api = useMemo(() => ({ push }), [push]);

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div
        aria-live="polite"
        aria-atomic="false"
        role="status"
        className="pointer-events-none fixed inset-x-0 bottom-4 z-50 flex flex-col items-center gap-2 px-4 sm:inset-x-auto sm:right-6 sm:bottom-6 sm:items-end"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            data-tone={t.tone}
            className="animate-float-in pointer-events-auto flex w-full max-w-[400px] items-start gap-3 rounded-[16px] border border-line bg-raised px-4 py-3.5 text-[0.9375rem] text-ink shadow-[var(--shadow-float)]"
          >
            <ToneIcon tone={t.tone} />
            <p className="min-w-0 flex-1">{t.message}</p>
            <button type="button" onClick={() => dismiss(t.id)} className="-m-1 rounded p-1 text-muted hover:text-ink" aria-label="Dismiss">
              <svg aria-hidden viewBox="0 0 12 12" className="size-3">
                <path d="M2 2l8 8M10 2l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside ToastProvider");
  return ctx;
}
