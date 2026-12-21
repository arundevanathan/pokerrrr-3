import { useEffect, useRef } from 'react';
import { REACTIONS } from '../lib/reactions.mjs';
import './special-reactions.css';

export function Bucket() { return <span className="pail-icon" aria-hidden="true" />; }
export function Dancer() { return <span className="turn-icon" aria-hidden="true" />; }

// Frame coordinates are in source pixels. The foot line and water impact point
// stay fixed within each cell. Use the event clock so late clients skip ahead.
const sheets = {
  bucket: { columns: 8, width: 208, height: 216, frame: (ms: number) => Math.min(47, Math.floor(ms / 40)) },
  dance: { columns: 4, width: 208, height: 208, frame: (ms: number) => Math.min(31, Math.floor(ms / 62.5)) % 16 }
};

function Film({ kind, impactTime }: { kind: keyof typeof sheets; impactTime: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const sheet = sheets[kind];
    const start = impactTime - REACTIONS[kind].impactAt;
    let previous = -1;
    let handle = 0;
    const tick = () => {
      const ms = Math.max(0, Date.now() - start);
      const index = sheet.frame(ms);
      if (index !== previous) {
        previous = index;
        node.style.backgroundPosition = `${-(index % sheet.columns) * sheet.width}px ${-Math.floor(index / sheet.columns) * sheet.height}px`;
      }
      if (ms < REACTIONS[kind].duration) handle = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(handle);
  }, [impactTime, kind]);
  return <span ref={ref} className={kind === 'bucket' ? 'pail-film' : 'turn-film'} />;
}

export function BucketAnimation({ impactTime = 0 }: { impactTime?: number }) {
  return <div className="pail-travel"><Film kind="bucket" impactTime={impactTime} /></div>;
}

export function DanceAnimation({ impactTime = 0 }: { impactTime?: number }) {
  return <div className="turn-travel"><Film kind="dance" impactTime={impactTime} /></div>;
}
