import type { SVGProps } from "react";
function glyph(path: string) {
  return function Icon(props: SVGProps<SVGSVGElement>) {
    return <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" {...props}><path d={path}/></svg>;
  };
}
export const ChevronsUpDown = glyph("M8 9l4-4 4 4M8 15l4 4 4-4");
export const CircleUserRound = glyph("M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M9 10a3 3 0 1 0 6 0 3 3 0 1 0-6 0M6 18q6-8 12 0");
export const LogOut = glyph("M10 4H3v16h7M8 12h13l-4-4m4 4-4 4");
export const Menu = glyph("M3 6h18M3 12h18M3 18h18");
export const Moon = glyph("M20 15A9 9 0 0 1 9 4a9 9 0 1 0 11 11Z");
export const PanelLeftClose = glyph("M3 4h18v16H3zM9 4v16M17 9l-3 3 3 3");
export const PanelLeftOpen = glyph("M3 4h18v16H3zM9 4v16M14 9l3 3-3 3");
export const Search = glyph("M16 16l5 5M3 10a7 7 0 1 0 14 0 7 7 0 1 0-14 0");
export const Sun = glyph("M8 12a4 4 0 1 0 8 0 4 4 0 1 0-8 0M2 12h2M20 12h2M12 2v2M12 20v2M5 5l1 1M18 18l1 1M5 19l1-1M18 6l1-1");
export const X = glyph("M5 5l14 14M5 19 19 5");
export const ChevronDown = glyph("M6 9l6 6 6-6");
export const LoaderCircle = glyph("M21 12a9 9 0 1 1-9-9");
export const Eye = glyph("M2 12Q12 -4 22 12Q12 28 2 12ZM15 12a3 3 0 1 1-6 0a3 3 0 1 1 6 0");
export const EyeOff = glyph("M3 3L21 21M2 12Q12 -4 22 12Q12 28 2 12Z");
export const ChevronUp = glyph("M6 15l6-6 6 6");
export const Check = glyph("M5 12l4 4L19 6");
export const ChevronRight = glyph("M9 6l6 6-6 6");
export const Ellipsis = glyph("M5 12h.01M12 12h.01M19 12h.01");
export const Plus = glyph("M12 5v14M5 12h14");
export const TicketIcon = glyph("M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4zM15 5v14");
export const ClockIcon = glyph("M12 3a9 9 0 1 0 .1 0M12 7v6l4 2");
export const PauseIcon = glyph("M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M10 9v6M14 9v6");
export const PersonIcon = glyph("M4 21v-2a6 6 0 0 1 12 0v2M10 4a4 4 0 1 0 .1 0M18 9l4 4M22 9l-4 4");
export const CheckCircle = glyph("M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M8 12l3 3 5-6");
export const AlertIcon = glyph("M12 3l10 18H2zM12 10v4m0 3v.2");
export const ChevronLeft = glyph("M15 6l-6 6 6 6");
export const CalendarDays = glyph("M4 5h16v16H4zM4 10h16M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01");
