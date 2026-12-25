import type { Metadata } from "next";
import { ProgressScreen } from "@/components/progress/progress-screen";
import { nowMs } from "@/lib/time";
import { progressView } from "@/server/progress";
import { getRepo } from "@/server/session";

export const metadata: Metadata = { title: "Your progress" };

/** Progress dashboard + exam countdown (docs/design/screens/progress.md). Read once per visit; no polling. */
export default async function ProgressPage() {
  const repo = await getRepo();
  const view = await progressView(repo, nowMs());
  return <ProgressScreen view={view} />;
}
