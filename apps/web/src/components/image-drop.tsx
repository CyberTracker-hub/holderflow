"use client";

import { Image as ImageIcon, Ruler, Files } from "lucide-react";
import { useRef, useState } from "react";

const TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/**
 * Where a token's image is chosen: click, or drag a file onto it. It only picks the file and
 * says so when the file cannot be used; the server checks the type again from the file's own bytes.
 */
export function ImageDrop({ file, previewUrl, onFile, maxBytes }: { file: File | null; previewUrl: string | null; onFile: (file: File | null) => void; maxBytes: number }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const megabytes = Math.round(maxBytes / (1024 * 1024));

  const take = (candidate: File | undefined) => {
    if (!candidate) return;
    if (!TYPES.includes(candidate.type)) return setProblem("That file is not a PNG, JPEG, GIF or WebP image.");
    if (candidate.size > maxBytes) return setProblem(`That image is ${(candidate.size / (1024 * 1024)).toFixed(1)} MB. The most this site takes is ${megabytes} MB.`);
    setProblem(null);
    onFile(candidate);
  };

  return (
    <div className="grid gap-3">
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          take(e.dataTransfer.files[0]);
        }}
        className={`grid place-items-center rounded-[22px] border-2 border-dashed px-4 py-8 text-center transition-colors ${over ? "border-flow bg-flow-dim" : "border-[var(--color-ice-edge)] bg-[#f6fafd]"}`}
      >
        {previewUrl && file ? (
          <>
            <img src={previewUrl} alt="The image you chose" className="size-28 rounded-[18px] border-2 border-line object-cover" />
            <p className="mt-3 max-w-full truncate text-sm font-bold">{file.name}</p>
            <p className="tabular text-xs text-muted">{(file.size / 1024).toFixed(0)} KB</p>
          </>
        ) : (
          <>
            <ImageIcon className="size-12 text-[var(--color-ice-edge)]" aria-hidden />
            <p className="mt-3 text-lg font-bold">Select an image to upload</p>
            <p className="text-muted">or drag and drop it here</p>
          </>
        )}
        <div className="mt-4 flex flex-wrap justify-center gap-2">
          <button type="button" onClick={() => input.current?.click()} className="h-11 rounded-full bg-flow px-6 font-bold text-white hover:bg-sky focus-visible:bg-sky">
            {file ? "Choose another" : "Select file"}
          </button>
          {file && (
            <button type="button" onClick={() => onFile(null)} className="h-11 rounded-full bg-sky-dim px-5 font-bold text-sky hover:bg-flow-dim">
              Remove
            </button>
          )}
        </div>
        <input ref={input} id="image" type="file" accept={TYPES.join(",")} className="sr-only" onChange={(e) => (take(e.target.files?.[0]), (e.target.value = ""))} />
      </div>
      {problem && (
        <p className="text-sm text-bad" role="alert">
          {problem}
        </p>
      )}
      <div className="grid gap-3 text-sm sm:grid-cols-2">
        <div>
          <p className="flex items-center gap-2 font-bold">
            <Files className="size-4 text-sky" aria-hidden /> File size and type
          </p>
          <p className="mt-1 text-muted">An image of at most {megabytes} MB: .png, .jpg, .gif or .webp. Video is not supported.</p>
        </div>
        <div>
          <p className="flex items-center gap-2 font-bold">
            <Ruler className="size-4 text-sky" aria-hidden /> Size and shape
          </p>
          <p className="mt-1 text-muted">Square (1:1), at least 1000 × 1000 px, looks best. Other shapes are cropped to a circle.</p>
        </div>
      </div>
    </div>
  );
}
