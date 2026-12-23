import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageTitle } from "@/components/igloo-home";
import { BURNS } from "@/lib/api";
import { MyVillage } from "./my-village";

export const metadata: Metadata = { title: "My Village", description: "The igloos you follow, in one place. Your list is kept in your own browser." };

export default function MyVillagePage() {
  if (!BURNS) notFound();
  return (
    <div className="container-page pt-10 pb-4">
      <PageTitle title="My Village" sub="The igloos you follow, in one place." />
      <div className="pt-8">
        <MyVillage />
      </div>
    </div>
  );
}
