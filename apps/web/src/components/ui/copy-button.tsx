"use client";

import { useToast } from "@/components/layout/toaster";

export function CopyButton({ value, label = "Copy", copiedMessage = "Copied." }: { value: string; label?: string; copiedMessage?: string }) {
  const toast = useToast();

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.push("info", copiedMessage);
    } catch {
      toast.push("error", "The browser blocked the clipboard. Select the text and copy it instead.");
    }
  };

  return (
    <button type="button" className="btn btn-secondary btn-sm self-start" onClick={copy} title={value}>
      {label}
    </button>
  );
}
