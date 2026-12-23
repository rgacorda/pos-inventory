import { redirect } from "next/navigation";

/** Financials is now part of Reports. Keeps old bookmarks working. */
export default function FinancialsPage() {
  redirect("/reports?tab=financials");
}
