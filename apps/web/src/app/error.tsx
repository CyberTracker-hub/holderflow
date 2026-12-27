"use client";

import { buttonStyles } from "@holderflow/ui/variants";
import { Beaver } from "@/components/dam/art";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <div className="container-page py-16">
      <div className="sheet mx-auto flex max-w-3xl flex-wrap items-center gap-8 p-8" role="alert">
        <Beaver pose="wave" className="h-36 w-auto" />
        <div>
          <h1 className="text-4xl">This page stopped working</h1>
          <p className="mt-2 max-w-[46ch]">Something on the page failed while drawing it. No dam and no money is affected: this site only shows what is already recorded.</p>
          <button onClick={reset} className={`${buttonStyles()} mt-5`}>
            Draw the page again
          </button>
        </div>
      </div>
    </div>
  );
}
