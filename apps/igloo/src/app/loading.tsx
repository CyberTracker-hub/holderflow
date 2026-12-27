export default function Loading() {
  return (
    <div className="container-page py-16" role="status" aria-live="polite">
      <div className="h-8 w-64 animate-pulse rounded-sm bg-line/70" />
      <div className="mt-6 h-40 animate-pulse rounded-lg bg-line/40" />
      <span className="sr-only">Loading</span>
    </div>
  );
}
