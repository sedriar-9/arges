import { ScanText } from 'lucide-react';
import { ClientPicker } from '../components/ClientPicker';
import { CopyPanel } from '../components/CopyPanel';
import { Card, Notice, PageHeader } from '../components/ui';
import { useSelection } from '../state/selection';

export function SmartCopy() {
  const [sel, setSel] = useSelection();
  return (
    <>
      <PageHeader title="SmartCopy" description="Copy a client's details into any website in one click. Also available in the side panel." />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <Card className="p-6">
          <div className="mb-4 max-w-md">
            <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Current client" />
          </div>
          {/* Keyed by client: switching discards revealed values and copy state. */}
          <CopyPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} />
        </Card>
        <div className="flex flex-col gap-4">
          <Notice tone="info" title="Reading passports and documents">
            <span className="flex items-start gap-2">
              <ScanText className="mt-0.5 size-4 shrink-0" aria-hidden />
              On-device OCR of passports and scanned documents arrives in Phase 3. For now, enter or import fields, then copy them here.
            </span>
          </Notice>
          <Notice tone="warning" title="Clipboard">
            Copied values stay on your computer’s clipboard until something else is copied. Avoid pasting personal data into the wrong window.
          </Notice>
        </div>
      </div>
    </>
  );
}
