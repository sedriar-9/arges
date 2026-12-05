import { ClientPicker } from '../components/ClientPicker';
import { CopyPanel } from '../components/CopyPanel';
import { PassportReader } from '../components/PassportReader';
import { Card, Notice, PageHeader } from '../components/ui';
import { useSelection } from '../state/selection';

export function SmartCopy() {
  const [sel, setSel] = useSelection();
  return (
    <>
      <PageHeader title="SmartCopy" description="Copy a client's details into any website in one click. Also available in the side panel." />
      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="flex min-w-0 flex-col gap-6">
          <Card className="p-6">
            <div className="mb-4 max-w-md">
              <ClientPicker value={sel.clientId} onChange={(id) => void setSel(id)} label="Current client" />
            </div>
            {/* Keyed by client: switching discards revealed values and copy state. */}
            <CopyPanel key={sel.clientId ?? 'none'} clientId={sel.clientId} />
          </Card>
          {sel.clientId && (
            <Card className="p-6">
              <h2 className="mb-1 text-section font-semibold">Read a passport</h2>
              <p className="mb-4 text-meta text-muted">Fill this client’s passport details from a scan or photo. You review every value before it is saved.</p>
              <PassportReader key={sel.clientId} clientId={sel.clientId} />
            </Card>
          )}
        </div>
        <div className="flex flex-col gap-4">
          <Notice tone="info" title="Reading passports">
            Passports are read on this computer with the bundled OCR engine; nothing is uploaded. The code lines at the bottom of the photo page are checked
            with their check digits. Printed details (issue date, parents, address) are tuned for Bangladeshi passports and always worth a second look.
          </Notice>
          <Notice tone="warning" title="Clipboard">
            Copied values stay on your computer’s clipboard until something else is copied. Avoid pasting personal data into the wrong window.
          </Notice>
        </div>
      </div>
    </>
  );
}
