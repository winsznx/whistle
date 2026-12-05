export function CodeBlock({ title, code }: { title: string; code: string }) {
  return (
    <figure className="overflow-hidden rounded-[16px] border border-line">
      <figcaption className="border-b border-line bg-wash px-4 py-2.5 text-[0.8125rem] font-medium text-ink-2">{title}</figcaption>
      <pre className="overflow-x-auto bg-raised p-4 text-[0.8125rem] leading-relaxed" tabIndex={0} aria-label={title}>
        <code className="num">{code}</code>
      </pre>
    </figure>
  );
}
