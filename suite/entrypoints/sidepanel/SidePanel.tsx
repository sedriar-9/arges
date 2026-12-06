import { BookOpen, ExternalLink, Lock, Mail } from 'lucide-react';
import { useState } from 'react';
import { Logo } from '../../src/components/Logo';
import { VaultGate, openWorkspace } from '../../src/components/VaultGate';
import { EmptyState, cx } from '../../src/components/ui';
import { MODULES } from '../../src/modules/registry';
import { getVault } from '../../src/security/vault';
import { useTheme } from '../../src/state/theme';
import { useSelection } from '../../src/state/selection';
import { ClientPicker } from '../../src/components/ClientPicker';
import { CopyPanel } from '../../src/components/CopyPanel';
import { FillPanel } from '../../src/components/FillPanel';
import { CheckPanel } from '../../src/components/CheckPanel';
import { ReplyComposer } from '../../src/components/ReplyComposer';
import { WatchPanel } from '../../src/components/WatchPanel';
import { RecorderPanel } from '../../src/components/RecorderPanel';
import { MailImportPanel } from '../../src/components/MailImportPanel';

const TABS = [
  { id: 'fill', label: 'Fill', module: 'sheetflow', phase: 2 },
  { id: 'copy', label: 'Copy', module: 'smartcopy', phase: 1 },
  { id: 'check', label: 'Check', module: 'docmatch', phase: 2 },
  { id: 'watch', label: 'Watch', module: 'portalwatch', phase: 5 },
  { id: 'reply', label: 'Reply', module: 'replyflow', phase: 4 },
] as const;

/** Side panel (§2.2): Fill, Copy, Check, Watch and Reply. */
export function SidePanel() {
  useTheme();
  const [tab, setTab] = useState<(typeof TABS)[number]['id']>('fill');
  const [sel, setSel] = useSelection();
  const [mode, setMode] = useState<'tools' | 'record' | 'mail'>('tools');
  const active = TABS.find((t) => t.id === tab)!;
  const mod = MODULES.find((m) => m.id === active.module)!;

  return (
    <div className="flex min-h-screen min-w-[320px] flex-col bg-bg">
      <header className="flex items-center justify-between border-b border-line bg-surface px-3 py-2">
        <Logo />
        <div className="flex gap-1">
          <button type="button" onClick={() => setMode('mail')} aria-pressed={mode === 'mail'} className="flex min-h-10 cursor-pointer items-center gap-1 rounded-control px-2 text-meta hover:bg-surface-2">
            <Mail className="size-4" aria-hidden /> Save email
          </button>
          <button type="button" onClick={() => setMode('record')} aria-pressed={mode === 'record'} className="flex min-h-10 cursor-pointer items-center gap-1 rounded-control px-2 text-meta hover:bg-surface-2">
            <BookOpen className="size-4" aria-hidden /> Record
          </button>
          <button type="button" onClick={() => void openWorkspace()} className="flex min-h-10 cursor-pointer items-center gap-1 rounded-control px-2 text-meta hover:bg-surface-2">
            <ExternalLink className="size-4" aria-hidden /> Workspace
          </button>
          <button type="button" onClick={() => void getVault().lock()} className="flex min-h-10 cursor-pointer items-center gap-1 rounded-control px-2 text-meta hover:bg-surface-2">
            <Lock className="size-4" aria-hidden /> Lock
          </button>
        </div>
      </header>
      <VaultGate compact>
        {mode === 'record' ? (
          <div className="flex-1 p-3">
            <RecorderPanel onClose={() => setMode('tools')} />
          </div>
        ) : mode === 'mail' ? (
          <div className="flex-1 p-3">
            <MailImportPanel clientId={sel.clientId} onClose={() => setMode('tools')} />
          </div>
        ) : (
        <div className="flex flex-1 flex-col">
          <div className="flex flex-col gap-1 border-b border-line bg-surface px-3 py-2">
            <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Client" compact />
          </div>
          <div role="tablist" aria-label="Side panel tools" className="flex border-b border-line bg-surface">
            {TABS.map((t) => (
              <button
                key={t.id}
                role="tab"
                type="button"
                aria-selected={tab === t.id}
                onClick={() => setTab(t.id)}
                className={cx('min-h-10 flex-1 cursor-pointer border-b-2 text-body', tab === t.id ? 'border-primary font-semibold text-primary' : 'border-transparent text-muted hover:text-ink')}
              >
                {t.label}
              </button>
            ))}
          </div>
          <div role="tabpanel" className="flex-1 p-3">
            {tab === 'copy' ? (
              <CopyPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} compact />
            ) : tab === 'fill' ? (
              <FillPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} />
            ) : tab === 'check' ? (
              <CheckPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} />
            ) : tab === 'watch' ? (
              <WatchPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} caseId={sel.caseId} />
            ) : tab === 'reply' ? (
              <ReplyComposer key={sel.clientId ?? 'none'} clientId={sel.clientId} initialCaseId={sel.caseId} compact />
            ) : (
              <EmptyState icon={mod.icon} title={`${active.label} arrives in Phase ${active.phase}`}>
                {mod.purpose}
              </EmptyState>
            )}
          </div>
          <footer className="border-t border-line bg-surface px-3 py-2 text-center text-meta text-muted">No automatic submission · Local processing</footer>
        </div>
        )}
      </VaultGate>
    </div>
  );
}
