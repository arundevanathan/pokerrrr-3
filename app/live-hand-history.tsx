'use client';

import { useState } from 'react';
import { HandHistoryList } from './hand-history-list';
import { PokerClient } from '../lib/client/poker-client';

type Hand = { number: number; [key: string]: any };

export function LiveHandHistory({ code, recent, historyCount }: { code: string; recent: Hand[]; historyCount?: number }) {
  const [earlier, setEarlier] = useState<Hand[]>([]);
  const [next, setNext] = useState<number | null | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const latest = recent || [];
  const byNumber = new Map([...earlier, ...latest].map(hand => [hand.number, hand]));
  const hands = [...byNumber.values()].sort((a,b) => b.number - a.number);
  const before = next === undefined ? latest.at(-1)?.number : next;
  const hasMore = historyCount != null && (next != null || next === undefined && historyCount > latest.length && before != null);
  async function loadEarlier() {
    if (busy || before == null) return;
    setBusy(true);
    setError('');
    try {
      const response = await PokerClient.auth(`table-hands?code=${encodeURIComponent(code)}&before=${before}`);
      setEarlier(old => [...old, ...response.hands]);
      setNext(response.nextBefore);
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  return <>
    <HandHistoryList hands={hands} />
    {error && <p role="status">{error}</p>}
    {hasMore && <button className="secondary full" disabled={busy} onClick={() => void loadEarlier()}>
      {busy ? 'Loading…' : error ? 'Retry loading earlier hands' : 'Load earlier hands'}
    </button>}
  </>;
}
