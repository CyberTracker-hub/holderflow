export default function Loading() {
  return (
    <div className="container-page py-10" aria-busy role="status">
      <span className="sr-only">Loading</span>
      <div className="h-12 w-72 animate-pulse rounded-md bg-paper-2" />
      <div className="mt-6 h-72 animate-pulse rounded-lg bg-paper-2" />
    </div>
  );
}
