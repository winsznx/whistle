export function ProgressBar({ value, label, valueText }: { value: number; label: string; valueText?: string }) {
  const clamped = Math.max(0, Math.min(100, Math.round(value)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={clamped}
      aria-valuetext={valueText}
      className="h-1.5 w-full overflow-hidden rounded-full bg-line"
    >
      <div className="h-full rounded-full bg-ink transition-[width] duration-200 ease-linear" style={{ width: `${clamped}%` }} />
    </div>
  );
}
