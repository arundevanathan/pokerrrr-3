'use client';

import { useRef, useState } from 'react';
import { RotateCcw, X } from 'lucide-react';
import { HandHistoryList } from './hand-history-list';
import './missed-showdown.css';

export function MissedShowdown({ hand }: { hand: { number: number; [key: string]: any } }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    trigger.current?.focus({ preventScroll: true });
    setOpen(false);
  };
  return <div className="previous-showdown" onKeyDown={event => {
    if (open && event.key === 'Escape') close();
  }}>
    <button ref={trigger} type="button" className="previous-showdown-toggle" title={`Review hand #${hand.number}`}
      aria-label={`Review missed showdown for hand #${hand.number}`} aria-expanded={open} onClick={() => setOpen(!open)}>
      <RotateCcw size={13} aria-hidden="true" />
    </button>
    {open && <section className="previous-showdown-card" aria-label="Missed showdown">
      <header>
        <h3>Previous showdown</h3>
        <button type="button" className="icon-button" aria-label="Close previous showdown" onClick={close}><X size={16} aria-hidden="true" /></button>
      </header>
      <HandHistoryList hands={[hand]} />
    </section>}
  </div>;
}
