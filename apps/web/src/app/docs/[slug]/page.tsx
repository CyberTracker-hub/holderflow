import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DOCS } from "@/lib/docs";

export function generateStaticParams() {
  return DOCS.map((doc) => ({ slug: doc.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const doc = DOCS.find((d) => d.slug === slug);
  return { title: doc?.title ?? "Documentation", description: doc?.summary };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const index = DOCS.findIndex((d) => d.slug === slug);
  const doc = DOCS[index];
  if (!doc) notFound();
  const next = DOCS[index + 1];
  return (
    <>
      <h1 className="text-3xl">{doc.title}</h1>
      <p className="mt-2 mb-6 text-muted">{doc.summary}</p>
      {doc.body}
      {next && (
        <p className="mt-12 border-t border-line pt-5 text-sm">
          Next: <Link href={`/docs/${next.slug}`}>{next.title}</Link>
        </p>
      )}
    </>
  );
}
