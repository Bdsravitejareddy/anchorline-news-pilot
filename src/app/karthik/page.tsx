import { redirect } from "next/navigation";

// The old investment-head page was split into Overview, Strategy, Trades, Sources, Activity and Costs.
export const dynamic = "force-dynamic";

export default function KarthikRedirect() {
  redirect("/");
}
