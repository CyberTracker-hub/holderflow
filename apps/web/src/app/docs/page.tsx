import { DOCS } from "@/lib/docs";
import DocPage from "./[slug]/page";

export default function DocsIndex() {
  return <DocPage params={Promise.resolve({ slug: DOCS[0]!.slug })} />;
}
