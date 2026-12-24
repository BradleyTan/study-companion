// Small line icons for the progress page (decorative: the words are always there too).
import type { Rule } from "@/lib/progress/suggest";
import { CalendarIcon, PencilIcon } from "../timetable/icons";

const base = { "aria-hidden": true, fill: "none", stroke: "currentColor", strokeWidth: 2, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const CardsIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} viewBox="0 0 20 20"><rect x="5.5" y="3" width="11" height="14" rx="1.5" transform="rotate(8 11 10)" /><rect x="3" y="3.5" width="11" height="14" rx="1.5" /></svg>
);
export const TargetIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} viewBox="0 0 20 20"><circle cx="10" cy="10" r="7.5" /><circle cx="10" cy="10" r="4" /><circle cx="10" cy="10" r="0.8" fill="currentColor" /></svg>
);
export const TickSheetIcon = ({ size = 18 }: { size?: number }) => (
  <svg {...base} width={size} height={size} viewBox="0 0 20 20"><rect x="3.5" y="2.5" width="13" height="15" rx="1.5" /><path d="M6.5 7.5l1.5 1.5 3-3M6.5 13h7" /></svg>
);
export const StarIcon = ({ size = 22 }: { size?: number }) => (
  <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24">
    <path d="M12 2.5l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.4l-5.9 3.1 1.2-6.5L2.5 9.4l6.6-.9z" style={{ fill: "var(--highlight)", stroke: "var(--ink)", strokeWidth: 2, strokeLinejoin: "round" }} />
  </svg>
);

export function RuleIcon({ rule }: { rule: Rule }) {
  switch (rule) {
    case "E0": case "R1": case "R5a": return <CardsIcon />;
    case "R2": return <TargetIcon />;
    case "R3a": case "R3b": return <TickSheetIcon />;
    case "R4": return <CalendarIcon size={18} />;
    case "R5b": return <PencilIcon size={18} />;
  }
}
