import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container-site flex min-h-[50vh] flex-col items-start justify-center gap-5 py-20">
      <p className="num text-[0.875rem] text-muted">404</p>
      <h1 className="text-[2.5rem] leading-tight font-semibold tracking-tight">This page doesn&apos;t exist.</h1>
      <Link href="/" className="btn btn-primary">
        Back to the live board
      </Link>
    </div>
  );
}
