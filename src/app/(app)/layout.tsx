import Link from "next/link";
import { HeaderMenu } from "@/components/header-menu";
import { NavLink } from "@/components/nav-link";
import { CalendarIcon } from "@/components/timetable/icons";
import { RecordingJobProvider, RecordingPill } from "@/components/recording/job-provider";
import { ProfileSync } from "@/components/sound-provider";
import { SignOutButton } from "@/components/sign-out-button";
import { TimerChip } from "@/components/timer/timer-chip";
import { TimerProvider } from "@/components/timer/timer-provider";
import { supabaseConfig } from "@/lib/env";
import { localWeekStart } from "@/lib/srs/due";
import { nowMs } from "@/lib/time";
import { currentJobView } from "@/server/recording-job";
import { getRepo, requireUser } from "@/server/session";
import { studyBlocksSoon } from "@/server/timetable";

// Every page in here is per-student; never prerender or cache it.
export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await requireUser();
  const repo = await getRepo();
  const profile = await repo.getProfile();
  const now = nowMs();
  // The timer's subject picker and this week's study time (today's tally and the subject page).
  // A failed count only hides the numbers; the timer itself works from this browser.
  const [subjects, sessions, slots, recordingJob] = await Promise.all([
    repo.listSubjects().catch(() => []),
    repo.listStudySessions({ endedSince: localWeekStart(profile.timezone, new Date(now)).toISOString() }).catch(() => null),
    repo.listSlots().catch(() => []),
    // A long recording being written out (recording-notes.md 6.5): the app shell drives it.
    currentJobView(repo, user),
  ]);
  return (
    <TimerProvider
      subjects={subjects.map((s) => ({ id: s.id, name: s.name, colour: s.colour, emoji: s.emoji }))}
      prefs={{
        focusMin: profile.timerFocusMin, shortMin: profile.timerShortMin, longMin: profile.timerLongMin,
        longEvery: profile.timerLongEvery, autoStart: profile.timerAutoStart, focusQuiet: profile.focusQuiet,
      }}
      sessions={sessions?.map((s) => ({ clientKey: s.clientKey, subjectId: s.subjectId, kind: s.kind, focusedSec: s.focusedSec, completed: s.completed, endedAt: s.endedAt })) ?? null}
      timezone={profile.timezone}
      serverNow={now}
      studyBlocks={studyBlocksSoon(slots, now)}
    >
      <RecordingJobProvider initialJob={recordingJob} supabase={supabaseConfig()}>
      <ProfileSync {...profile} />
      <header className="sticky top-[env(safe-area-inset-top,0px)] z-30 border-b-[2.5px] border-ink bg-paper print:hidden">
        <nav aria-label="Main" className="mx-auto flex max-w-6xl items-center gap-1 px-3 py-2 min-[400px]:gap-2 min-[400px]:px-4">
          <Link href="/subjects" className="font-display inline-flex min-h-11 shrink-0 -rotate-2 items-center rounded-md bg-highlight px-2 py-0.5 text-xl text-[var(--on-colour)]">
            StudyNest
          </Link>
          {user.demo && <span className="chip ml-1 hidden md:inline-flex">Demo mode</span>}
          <div className="ml-auto flex items-center gap-0.5 min-[400px]:gap-1">
            <NavLink href="/subjects" className="btn btn-ghost btn-sm hidden px-2 sm:inline-flex lg:px-3">Subjects</NavLink>
            <NavLink href="/progress" className="btn btn-ghost btn-sm hidden px-2 sm:inline-flex lg:px-3">Progress</NavLink>
            <NavLink href="/timetable" className="btn btn-ghost btn-sm hidden px-2 sm:inline-flex lg:px-3">Timetable</NavLink>
            <RecordingPill />
            <TimerChip />
            <NavLink href="/timetable" className="btn btn-sm icon-btn min-h-11 sm:hidden" label="Timetable"><CalendarIcon /></NavLink>
            <NavLink href="/settings" className="btn btn-ghost btn-sm hidden px-3 lg:inline-flex">Settings</NavLink>
            <div className="hidden lg:block"><SignOutButton /></div>
            <HeaderMenu />
          </div>
        </nav>
      </header>
      <main id="main" className="mx-auto w-full max-w-6xl px-4 pb-24 pt-6">{children}</main>
      </RecordingJobProvider>
    </TimerProvider>
  );
}
