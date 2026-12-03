import {
  BarChart3,
  Building2,
  CircleHelp,
  ClipboardCheck,
  ClipboardList,
  Code2,
  FileSignature,
  Inbox,
  KeyRound,
  Link2,
  ScrollText,
  Settings,
  ShieldCheck,
  type LucideIcon,
} from "lucide-react";
import type { WorkIcon } from "@/lib/work-menu-shared";

/** Icons for the Work menu and the Admin / Settings shortcuts (shared by server and client parts). */
export const WORK_ICONS: Record<WorkIcon, LucideIcon> = {
  review: ClipboardCheck,
  requests: Inbox,
  releases: FileSignature,
  activity: ScrollText,
  analytics: BarChart3,
  embeds: Code2,
  people: KeyRound,
  facilities: Building2,
  links: Link2,
  settings: Settings,
  admin: ShieldCheck,
  mine: ClipboardList,
  help: CircleHelp,
};
