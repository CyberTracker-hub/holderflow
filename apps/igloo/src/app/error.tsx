"use client";

import { ErrorState } from "@holderflow/ui-igloo";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div className="container-page py-24">
      <ErrorState title="Something on this page broke" detail={`Nothing was sent or signed. Try again; if it keeps happening, report reference ${error.digest ?? "unavailable"}.`} onRetry={reset} />
    </div>
  );
}
