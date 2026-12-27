import { redirect } from "next/navigation";

/** X Layer is the front page now. The address this page had keeps working. */
export default function Page() {
  redirect("/");
}
