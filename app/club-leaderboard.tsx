'use client';

import './club-leaderboard.css';
import { useEffect, useState } from 'react';
import { formatAccountingRange } from '../lib/club-accounting.mjs';

type Balance = { id: string; name: string; net: number };
type Week = {
  start: number;
  end: number;
  current: boolean;
  pending: boolean;
  paid: boolean;
  gameCount: number;
  totals: Balance[];
};
type Payment = { fromName: string; toName: string; amount: number };
type Cycle = { start: number; weeks: Week[]; totals: Balance[] };
type Preview = Cycle & { id: string; end: number | null; payments: Payment[] };
type Paid = Preview & { end: number; paidAt: number; paidBy: string };
type Leaderboard = {
  weekly: Week[];
  monthly: Cycle;
  history: Paid[];
  roster: Pick<Balance, 'id' | 'name'>[];
  canUndo: boolean;
};

type Sample = Leaderboard & { previews: { completed: Preview; current: Preview } };
type AccountingData = Leaderboard & { sample?: Sample };

const instant = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata', dateStyle: 'medium', timeStyle: 'short'
});
const currency = (n: number) => `₹${Math.abs(n).toLocaleString('en-IN')}`;
const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${currency(n)}`;

async function accounting<T>(action?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch('/api/club-accounting', {
    cache: 'no-store',
    signal,
    ...(action && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(action)
    })
  });
  const body = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(body.error || 'Could not load club accounting.');
  return body;
}

function rows(totals: Balance[], roster: Leaderboard['roster']) {
  const balances = new Map(roster.map(p => [p.id, { ...p, net: 0 }]));
  for (const p of totals) balances.set(p.id, p);
  return [...balances.values()].sort((a, b) =>
    b.net - a.net || a.name.localeCompare(b.name) || a.id.localeCompare(b.id)
  );
}

function Net({ value }: { value: number }) {
  return <span className={value > 0 ? 'accounting-won' : value < 0 ? 'accounting-lost' : undefined}>{signed(value)}</span>;
}

function Payments({ payments }: { payments: Payment[] }) {
  return payments.length ? <>
    <ul className="accounting-payments">{payments.map((payment, index) =>
      <li key={index}>{payment.fromName} pays {payment.toName} <strong>{currency(payment.amount)}</strong></li>
    )}</ul>
    <p>Total to transfer <strong>{currency(payments.reduce((total, p) => total + p.amount, 0))}</strong></p>
  </> : <p>No transfers required.</p>;
}

export function ClubLeaderboard({ playerId, refreshKey }: { playerId: string; refreshKey: string }) {
  const [data, setData] = useState<AccountingData | null>(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'weekly' | 'monthly'>('weekly');
  const [weekIndex, setWeekIndex] = useState(0);
  const [cycleId, setCycleId] = useState('');
  const [settling, setSettling] = useState(false);
  const [includeCurrent, setIncludeCurrent] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [settleError, setSettleError] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [notice, setNotice] = useState('');
  // Staging opens with the clearly labeled fixture; production never receives it.
  const [showSample, setShowSample] = useState(true);
  const sample = showSample ? data?.sample : undefined;
  const view = sample || data;

  useEffect(() => {
    let controller: AbortController | undefined;
    function load() {
      controller?.abort();
      const next = new AbortController();
      controller = next;
      void accounting<AccountingData>(undefined, next.signal).then(body => {
        if (!next.signal.aborted) {
          setData(body);
          setError('');
        }
      }).catch(reason => {
        if (!next.signal.aborted) setError(reason instanceof Error ? reason.message : 'Could not load leaderboard.');
      });
    }
    const visible = () => { if (!document.hidden) load(); };
    load();
    window.addEventListener('focus', visible);
    window.addEventListener('online', visible);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(visible, 20000);
    return () => {
      controller?.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', visible);
      window.removeEventListener('online', visible);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [refreshKey, refresh]);

  useEffect(() => {
    if (!settling || sample) return;
    const controller = new AbortController();
    void accounting<Preview & { error?: string }>({ type: 'preview', includeCurrent }, controller.signal).then(result => {
      if (controller.signal.aborted) return;
      if (result.error) setSettleError(result.error);
      else setPreview(result);
    }).catch(reason => {
      if (!controller.signal.aborted) setSettleError(reason instanceof Error ? reason.message : 'Could not load settlement.');
    });
    return () => controller.abort();
  }, [settling, includeCurrent, refresh, Boolean(sample)]);

  function resetPreview() {
    setPreview(null);
    setConfirmed(false);
    setSettleError('');
  }

  async function changeSettlement(type: 'confirm' | 'undo', id: string) {
    if (sample) return;
    setBusy(true);
    setSettleError('');
    setNotice('');
    try {
      await accounting({ type, id, includeCurrent });
      setSettling(false);
      setCycleId('');
      resetPreview();
      setNotice(type === 'confirm' ? 'Settlement marked paid.' : 'Settlement reopened.');
      setRefresh(value => value + 1);
    } catch (reason) {
      setPreview(null);
      setConfirmed(false);
      setSettleError(reason instanceof Error ? reason.message : 'Could not update settlement.');
    } finally {
      setBusy(false);
    }
  }

  const week = view?.weekly[weekIndex];
  const paid = view?.history.find(item => item.id === cycleId);
  const cycle = paid || view?.monthly;
  const visiblePreview = sample ? sample.previews[includeCurrent ? 'current' : 'completed'] : preview;
  const weeks = tab === 'weekly' ? [] : cycle?.weeks || [];
  const totals = tab === 'weekly' ? week?.totals : cycle?.totals;

  return <section className="game-history club-leaderboard" aria-labelledby="leaderboard-title">
    <div className="history-toolbar">
      <h2 id="leaderboard-title">Leaderboard</h2>
      <div className="history-toolbar-actions" aria-label="Leaderboard period">
        <button className={tab === 'weekly' ? 'primary' : 'secondary'} aria-pressed={tab === 'weekly'} onClick={() => setTab('weekly')}>Weekly</button>
        <button className={tab === 'monthly' ? 'primary' : 'secondary'} aria-pressed={tab === 'monthly'} onClick={() => setTab('monthly')}>Monthly</button>
      </div>
    </div>
    {error && <p className="error" role="alert">{error} <button className="text-button" onClick={() => setRefresh(value => value + 1)}>Retry</button></p>}
    {!data && !error && <p role="status">Loading leaderboard…</p>}
    {notice && <p role="status">{notice}</p>}
    {data?.sample && <div className="accounting-sample">
      <button className="text-button" type="button" aria-pressed={Boolean(sample)} disabled={busy}
        onClick={() => {
          setShowSample(!sample); setWeekIndex(0); setCycleId(''); setSettling(false); setNotice(''); resetPreview();
        }}>
        {sample ? 'Show actual staging results' : 'Show sample results'}
      </button>
      {sample && <small role="status">Sample data · 4 weeks · Read-only</small>}
    </div>}
    {view && <>
      <div className="history-toolbar accounting-controls">
        {tab === 'weekly' ? <>
          <select aria-label="Leaderboard week" value={weekIndex} onChange={event => setWeekIndex(Number(event.target.value))}>
            {view.weekly.map((item, index) =>
              <option key={item.start} value={index}>
                {index === 0 ? 'This week' : index === 1 ? 'Last week' : `${index} weeks ago`} · {formatAccountingRange(item.start, item.end)}
              </option>
            )}
          </select>
          {week && <small>{instant.format(week.start)} – {instant.format(week.end)} IST{week.pending && !week.current ? ' · Game in progress' : ''}</small>}
        </> : <>
          <label>Cycle <select value={paid?.id || ''} onChange={event => { setCycleId(event.target.value); setSettleError(''); }}>
            <option value="">{formatAccountingRange(view.monthly.start, null)}</option>
            {view.history.map(item => <option key={item.id} value={item.id}>Paid · {formatAccountingRange(item.start, item.end)}</option>)}
          </select></label>
        </>}
        {tab === 'monthly' && !paid && <button className="secondary" onClick={() => { resetPreview(); setIncludeCurrent(false); setSettling(true); }}>Settle up</button>}
      </div>
      {(!weeks.length && tab === 'monthly') ? <p>The first cycle starts {instant.format(view.monthly.start)} IST.</p> : <div className="history-table-scroll">
        <table>
          <thead><tr><th scope="col">Player</th>{weeks.map(item =>
            <th scope="col" key={item.start} title={`${instant.format(item.start)} – ${instant.format(item.end)} IST`}>
              {formatAccountingRange(item.start, item.end, true)}
              {(item.current || item.pending) && <span className="accounting-week-status">{item.current ? 'Active' : 'Pending'}</span>}
            </th>
          )}<th scope="col" className="accounting-total">Total</th></tr></thead>
          <tbody>{rows(totals || [], view.roster).map(p =>
            <tr key={p.id} className={p.id === playerId ? 'accounting-self' : undefined}>
              <th scope="row">{p.name}</th>
              {weeks.map(item => <td key={item.start}><Net value={item.totals.find(total => total.id === p.id)?.net || 0} /></td>)}
              <td className="accounting-total"><Net value={p.net} /></td>
            </tr>
          )}</tbody>
        </table>
      </div>}
      {tab === 'monthly' && paid && <div className="accounting-details">
        <p>Marked paid by {paid.paidBy} on {instant.format(paid.paidAt)} IST.</p>
        <Payments payments={paid.payments} />
        {view.canUndo && paid.id === view.history[0]?.id && <button className="secondary" disabled={busy}
          onClick={() => { if (window.confirm('Reopen this settlement? This changes the recorded status of the payments.')) void changeSettlement('undo', paid.id); }}>
          Undo Mark Paid
        </button>}
        {!settling && settleError && <p className="error" role="alert">{settleError}</p>}
      </div>}
    </>}
    {settling && <div className="modal-backdrop">
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="accounting-heading">
        <button className="modal-close icon-button" aria-label="Close settlement" disabled={busy} onClick={() => setSettling(false)}>×</button>
        <h2 id="accounting-heading">Settle up</h2>
        {sample && <p role="status">Sample payments only. Nothing can be marked paid in this preview.</p>}
        <label>Include <select autoFocus value={includeCurrent ? 'current' : 'completed'} disabled={busy}
          onChange={event => { resetPreview(); setIncludeCurrent(event.target.value === 'current'); }}>
          <option value="completed">Completed weeks only</option><option value="current">Include current week</option>
        </select></label>
        {settleError && <p role="status">{settleError} <button className="text-button" disabled={busy} onClick={() => { resetPreview(); setRefresh(value => value + 1); }}>Refresh preview</button></p>}
        {!visiblePreview && !settleError && <p role="status">Calculating settlement…</p>}
        {visiblePreview && <>
          <p>{instant.format(visiblePreview.start)} IST – {visiblePreview.end === null ? (sample ? 'current week' : 'time of confirmation') : instant.format(visiblePreview.end) + ' IST'}</p>
          {!sample && <p>{visiblePreview.end === null ? 'Confirmation closes the current week and starts the next one.' : 'Results from later weeks stay outstanding.'}</p>}
          <Payments payments={visiblePreview.payments} />
          {!sample && <>
          <label className="accounting-confirm"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.target.checked)} />
            {visiblePreview.payments.length ? 'All displayed payments have been completed.' : 'Close this cycle with no transfers.'}
          </label>
          <button className="primary full" disabled={!confirmed || busy} onClick={() => void changeSettlement('confirm', visiblePreview.id)}>
            {busy ? 'Saving…' : 'Mark Paid'}
          </button>
          </>}
        </>}
      </section>
    </div>}
  </section>;
}
