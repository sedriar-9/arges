import {
  BookOpen,
  Clipboard,
  Eye,
  FileScan,
  Mail,
  MessagesSquare,
  PanelsTopLeft,
  ShieldCheck,
  Table,
  type LucideIcon,
} from 'lucide-react';

export interface ModuleInfo {
  id: string;
  name: string;
  route: string;
  icon: LucideIcon;
  purpose: string;
  /** Development phase in which the module becomes usable (spec §8). */
  phase: number;
  limits: string;
}

/** The nine tools, in sidebar order (spec §2.1 and §4). */
export const MODULES: ModuleInfo[] = [
  {
    id: 'relay',
    name: 'Relay',
    route: '/relay',
    icon: Mail,
    purpose: 'Bring authorized agency email together and link messages to clients.',
    phase: 6,
    limits: 'Imports only messages you choose, or connects to your existing Relay server. Never asks for email passwords.',
  },
  {
    id: 'docready',
    name: 'DocReady',
    route: '/documents',
    icon: FileScan,
    purpose: 'Rename, merge, split, resize and check documents against an institution checklist.',
    phase: 3,
    limits: 'Originals are never changed. Size targets are best effort.',
  },
  {
    id: 'sheetflow',
    name: 'SheetFlow',
    route: '/sheetflow',
    icon: Table,
    purpose: 'Import client spreadsheets and fill supported web forms with a preview first.',
    phase: 1,
    limits: 'Never submits a form. Unknown or hidden fields are left untouched.',
  },
  {
    id: 'docmatch',
    name: 'DocMatch',
    route: '/docmatch',
    icon: ShieldCheck,
    purpose: 'Compare profile, document and form values and flag mismatches before submission.',
    phase: 2,
    limits: 'Not an eligibility, authenticity or legal check.',
  },
  {
    id: 'smartcopy',
    name: 'SmartCopy',
    route: '/smartcopy',
    icon: Clipboard,
    purpose: 'Copy client fields in one click and read passport data with on-device OCR.',
    phase: 1,
    limits: 'OCR can be wrong; low-confidence values always need review.',
  },
  {
    id: 'processbook',
    name: 'ProcessBook',
    route: '/processbook',
    icon: BookOpen,
    purpose: 'Record step-by-step procedures with redacted screenshots for training.',
    phase: 5,
    limits: 'Records only with your consent; never records typed values or passwords.',
  },
  {
    id: 'deskflow',
    name: 'DeskFlow',
    route: '/deskflow',
    icon: PanelsTopLeft,
    purpose: 'Save and reopen each client’s portal tabs as a named workspace.',
    phase: 4,
    limits: 'Restores links, not logins or form contents.',
  },
  {
    id: 'portalwatch',
    name: 'PortalWatch',
    route: '/portalwatch',
    icon: Eye,
    purpose: 'Watch authorized portal pages you have open and alert you when a status changes.',
    phase: 5,
    limits: 'Works while the browser is open. Not a 24/7 service.',
  },
  {
    id: 'replyflow',
    name: 'ReplyFlow',
    route: '/replyflow',
    icon: MessagesSquare,
    purpose: 'Draft client messages from templates filled with case details.',
    phase: 4,
    limits: 'Inserts drafts only. Never sends a message for you.',
  },
];

export const CURRENT_PHASE = 7;
