import { Eraser } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Modal } from './ui';

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Page rectangles (CSS px) to image pixels. */
export function scaleRects(rects: Box[], viewW: number, viewH: number, imgW: number, imgH: number): Box[] {
  const sx = imgW / Math.max(1, viewW);
  const sy = imgH / Math.max(1, viewH);
  return rects
    .map((r) => ({ x: Math.round(r.x * sx), y: Math.round(r.y * sy), w: Math.round(r.w * sx), h: Math.round(r.h * sy) }))
    .map((r) => ({ x: Math.max(0, r.x), y: Math.max(0, r.y), w: Math.min(r.w, imgW - Math.max(0, r.x)), h: Math.min(r.h, imgH - Math.max(0, r.y)) }))
    .filter((r) => r.w > 0 && r.h > 0);
}

/**
 * Black out parts of a screenshot before it is kept (spec §4.6). Boxes are
 * burned into a new PNG: the pixels underneath are gone, and the original
 * capture is only ever in memory. Cancel keeps nothing.
 */
export function RedactionEditor({ src, initial, onSave, onCancel }: { src: string; initial: (w: number, h: number) => Box[]; onSave: (png: Uint8Array<ArrayBuffer>) => void; onCancel: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const i = new Image();
    i.onload = () => {
      setImg(i);
      setBoxes(initial(i.naturalWidth, i.naturalHeight));
    };
    i.src = src;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !img) return;
    c.width = img.naturalWidth;
    c.height = img.naturalHeight;
    const g = c.getContext('2d')!;
    g.drawImage(img, 0, 0);
    g.fillStyle = '#000';
    for (const b of boxes) g.fillRect(b.x, b.y, b.w, b.h);
    if (drag) {
      g.strokeStyle = '#2457E6';
      g.lineWidth = Math.max(2, img.naturalWidth / 400);
      g.strokeRect(Math.min(drag.x0, drag.x1), Math.min(drag.y0, drag.y1), Math.abs(drag.x1 - drag.x0), Math.abs(drag.y1 - drag.y0));
    }
  }, [img, boxes, drag]);

  const toImage = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * e.currentTarget.width, y: ((e.clientY - r.top) / r.height) * e.currentTarget.height };
  };

  async function save() {
    if (!img) return;
    setSaving(true);
    const out = document.createElement('canvas');
    out.width = img.naturalWidth;
    out.height = img.naturalHeight;
    const g = out.getContext('2d')!;
    g.drawImage(img, 0, 0);
    g.fillStyle = '#000';
    for (const b of boxes) g.fillRect(b.x, b.y, b.w, b.h);
    const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/png'));
    setSaving(false);
    if (blob) onSave(new Uint8Array(await blob.arrayBuffer()));
  }

  return (
    <Modal open wide title="Black out private details" onClose={onCancel}>
      <div className="flex flex-col gap-3">
        <p className="text-body">
          Drag across anything private (names, numbers, messages). Form fields are blacked out already. Only the blacked-out copy is kept; the original screenshot
          is discarded.
        </p>
        <div className="max-h-[60vh] overflow-auto rounded-control border border-line">
          <canvas
            ref={canvas}
            aria-label="Screenshot being redacted"
            className="block w-full cursor-crosshair touch-none"
            onPointerDown={(e) => {
              const p = toImage(e);
              e.currentTarget.setPointerCapture(e.pointerId);
              setDrag({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
            }}
            onPointerMove={(e) => {
              if (!drag) return;
              const p = toImage(e);
              setDrag({ ...drag, x1: p.x, y1: p.y });
            }}
            onPointerUp={() => {
              if (drag) {
                const b = { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) };
                if (b.w > 4 && b.h > 4) setBoxes([...boxes, b]);
              }
              setDrag(null);
            }}
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-meta text-muted">
            {boxes.length} blacked-out {boxes.length === 1 ? 'area' : 'areas'}
          </span>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setBoxes(boxes.slice(0, -1))} disabled={!boxes.length}>
              <Eraser className="size-4" aria-hidden /> Undo last box
            </Button>
            <Button onClick={() => img && setBoxes([...boxes, { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight }])}>Black out everything</Button>
            <Button onClick={onCancel}>Cancel (keep nothing)</Button>
            <Button variant="primary" busy={saving} onClick={() => void save()} disabled={!img}>
              Save redacted screenshot
            </Button>
          </div>
        </div>
      </div>
    </Modal>
  );
}
