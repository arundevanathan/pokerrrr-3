'use client';

import { useEffect, useRef, useState } from 'react';
import { reactionsEnabled } from '../lib/reactions.mjs';
import { useSocial } from '../lib/client/use-social';
import { ChatDrawer } from './table-chat';
import { HandHistoryList } from './hand-history-list';
import { showTestTools } from '../lib/client/environment';
import { currentSettlementWeek } from '../lib/game-history.mjs';
const fmt = (n: number) => new Intl.NumberFormat('en-IN', {
  signDisplay: 'exceptZero'
}).format(n);
const date = (time: number) => new Intl.DateTimeFormat('en-IN', {
  timeZone: 'Asia/Kolkata',
  dateStyle: 'medium',
  timeStyle: 'short'
}).format(time);
async function read(path: string, signal: AbortSignal) {
  const response = await fetch(path, {
    signal,
    cache: 'no-store'
  }),
    body = (await response.json()) as any;
  if (!response.ok) throw new Error(body.error || 'Could not load game history');
  return body;
}
export function GameHistory({
  refreshKey
}: {
  refreshKey: string;
}) {
  const [games, setGames] = useState<any[]>([]),
    [cursor, setCursor] = useState<string | null>(null),
    [loading, setLoading] = useState(true),
    [error, setError] = useState('');
  const [demo, setDemo] = useState(false),
    [demoAvailable, setDemoAvailable] = useState(false);
  const [viewerKey, setViewerKey] = useState<string | null>(null),
    [selected, setSelected] = useState<any>(null),
    [handsOpen, setHandsOpen] = useState(false),
    [exportOpen, setExportOpen] = useState(false),
    [exportMode, setExportMode] = useState<'games' | 'dates'>('games'),
    [exportFormat, setExportFormat] = useState<'csv' | 'pokerstars'>('csv'),
    [exportGames, setExportGames] = useState<string[]>([]),
    [exportFrom, setExportFrom] = useState(() => currentSettlementWeek().from),
    [exportTo, setExportTo] = useState(() => currentSettlementWeek().to),
    [exporting, setExporting] = useState(false),
    [exportError, setExportError] = useState('');
  const archiveSocial = useSocial(selected ? { ...selected, phase: 'closed', me: viewerKey, players: [] } : null, false, 'connected', reactionsEnabled(process.env.NEXT_PUBLIC_APP_ENV));
  const historyRequest = useRef<AbortController | null>(null);
  async function load(next?: string) {
    historyRequest.current?.abort();
    const controller = new AbortController();
    historyRequest.current = controller;
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({
        ...(showTestTools && demo && {
          demo: '1'
        }),
        ...(next && {
          cursor: next
        })
      });
      const data = await read(`/api/history?${query}`, controller.signal);
      if (controller.signal.aborted) return;
      setGames(old => next ? [...old, ...data.games] : data.games);
      setCursor(data.nextCursor);
      setDemoAvailable(showTestTools && data.demoAvailable);
      setViewerKey(data.viewerKey);
    } catch (e: any) {
      if (!controller.signal.aborted) setError(e.message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  useEffect(() => {
    setExportOpen(false);
    setExportGames([]);
    setGames([]);
    setSelected(null);
    setHandsOpen(false);
    setCursor(null);
    void load();
    return () => {
      historyRequest.current?.abort();
    };
  }, [demo, refreshKey]);
  function closeResults() {
    archiveSocial.closeHistory();
    setHandsOpen(false);
    setSelected(null);
  }
  async function exportHands(event: React.FormEvent) {
    event.preventDefault();
    setExportError('');
    setExporting(true);
    try {
      const selection = exportMode === 'games' ? { codes: exportGames } : { from: exportFrom, to: exportTo };
      const response = await fetch('/api/hand-history', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...selection, format: exportFormat }),
        cache: 'no-store'
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({})) as { error?: string };
        throw new Error(body.error || 'Could not export hand data');
      }
      download(new File([await response.blob()], `dunzo-club-hand-data.${exportFormat === 'csv' ? 'csv' : 'txt'}`, { type: exportFormat === 'csv' ? 'text/csv' : 'text/plain' }));
      const omitted = Number(response.headers.get('X-Hands-Omitted') || 0);
      if (omitted > 0) setExportError(`${omitted} ${omitted === 1 ? 'hand was' : 'hands were'} omitted because you were not dealt in.`);
    } catch (error: any) {
      setExportError(error.message || 'Could not export hand data');
    } finally {
      setExporting(false);
    }
  }
  const eligibleGames = games.filter(game => game.completed > 0);
  return <section className="game-history" aria-label="Previous games">

    <div className="history-toolbar">
      <h2>Previous Games</h2>
      <div className="history-toolbar-actions">
        {!demo && <button className="secondary" onClick={() => {
          setExportError('');
          setExportOpen(true);
        }}>Export Data</button>}
      </div>
    </div>

    {exportOpen && <div className="modal-backdrop" onClick={() => { if (!exporting) setExportOpen(false); }}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="export-heading" onClick={e => e.stopPropagation()}>
        <button className="modal-close icon-button" aria-label="Close export" disabled={exporting} onClick={() => setExportOpen(false)}>×</button>
        <h2 id="export-heading">Export Data</h2>
        <form onSubmit={exportHands}>
          <fieldset className="hand-export-options" disabled={exporting}>
            <legend>Download format</legend>
            <label><input type="radio" name="export-format" checked={exportFormat === 'csv'} onChange={() => setExportFormat('csv')} /> Excel CSV</label>
            <label><input type="radio" name="export-format" checked={exportFormat === 'pokerstars'} onChange={() => setExportFormat('pokerstars')} /> PokerStars-style text</label>
          </fieldset>
          {exportFormat === 'pokerstars' && <p className="settlement-note">Text conversion is experimental. Some hands cannot yet be converted; use CSV for a complete export. Omaha import support varies by solver.</p>}
          <fieldset className="hand-export-options" disabled={exporting}>
            <legend>Choose how to select games</legend>
            <label><input type="radio" name="export-mode" checked={exportMode === 'games'} onChange={() => setExportMode('games')} /> Select games</label>
            <label><input type="radio" name="export-mode" checked={exportMode === 'dates'} onChange={() => setExportMode('dates')} /> Date range</label>
          </fieldset>

          {exportMode === 'games' ? <>
            <fieldset className="hand-export-games" disabled={exporting}>
              <legend>Completed club games</legend>
              {eligibleGames.map(game => <label key={game.code}>
                <input type="checkbox" checked={exportGames.includes(game.code)} onChange={e => {
                  const checked = e.target.checked;
                  setExportGames(old => checked ? [...old, game.code] : old.filter(code => code !== game.code));
                }} /> {date(game.closedAt)} · {game.completed} {game.completed === 1 ? 'hand' : 'hands'}
              </label>)}
              {!eligibleGames.length && <p>{loading ? 'Loading games…' : 'No eligible games in this list.'}</p>}
            </fieldset>
            {cursor && <button type="button" className="secondary" disabled={loading || exporting} onClick={() => void load(cursor)}>{loading ? 'Loading…' : 'Load More Games'}</button>}
            {error && <p className="error" role="alert">{error}</p>}
          </> : <>
            <div className="field-row">
              <label>From<input type="date" required value={exportFrom} max={exportTo} disabled={exporting} onChange={e => setExportFrom(e.target.value)} /></label>
              <label>To<input type="date" required value={exportTo} min={exportFrom} disabled={exporting} onChange={e => setExportTo(e.target.value)} /></label>
            </div>
            <p className="settlement-note">Includes games completed on these dates in India time.</p>
          </>}
          <p className="settlement-note">Includes all selected games. Your own hole cards appear only in hands you played; other cards appear only if publicly shown at showdown or voluntarily revealed.</p>
          {exportError && <p className="error" role="alert">{exportError}</p>}
          <button className="primary full" disabled={exporting || (exportMode === 'games' ? !exportGames.length : !exportFrom || !exportTo)}>
            {exporting ? 'Preparing export…' : `Download ${exportFormat === 'csv' ? 'CSV' : 'text'}`}
          </button>
        </form>
      </section>
    </div>}


    {showTestTools && demoAvailable && <label className="demo-history-toggle"><input type="checkbox" checked={demo} onChange={e => setDemo(e.target.checked)} />Show Simulated History</label>}

    {demo && <p className="demo-notice" role="status">Simulated data only. Real games are excluded from this view and its settlement.</p>}

    {error && <div className="error" role="alert">
      {error}
      <button className="text-button" onClick={() => load()}>Retry</button>
    </div>}

    {loading && !games.length ? <p role="status">Loading game history…</p> : !games.length && !error ? <p>No completed games.</p> : games.length > 0 && <>
      <div className="history-table-scroll">
        <table>
          <caption>Win / loss in chips · Dates in India time</caption>
          <thead>
            <tr>
              <th>Game Ended</th>
              <th>Your Win / Loss</th>
            </tr>
          </thead>
          <tbody>
            {games.map(g => {
              const p = g.players.find((p: any) => p.key === viewerKey);
              return <tr key={g.code}>
                <td>
                  <button className="text-button" onClick={() => setSelected(g)} aria-label={`View everyone’s results for ${date(g.closedAt)}`}>
                    {date(g.closedAt)}
                  </button>
                </td>
                <td className={p ? p.net > 0 ? 'positive' : p.net < 0 ? 'negative' : '' : ''}>
                  {p ? fmt(p.net) : 'Did not play'}
                </td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>
      {cursor && <button className="secondary" disabled={loading} onClick={() => load(cursor)}>
        {loading ? 'Loading…' : 'Load More'}
      </button>}
    </>}

    {selected && <div className="modal-backdrop" onClick={closeResults}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="game-results-heading" onClick={e => e.stopPropagation()}>
        <button className="modal-close icon-button" aria-label={handsOpen ? "Close hand history" : "Close game results"} onClick={closeResults}>×</button>
        <h2 id="game-results-heading">{handsOpen ? 'Hand History' : 'Game Results'}{demo ? ' · Simulated' : ''}</h2>
        <p>{date(selected.closedAt)}</p>
        {handsOpen ? <>
          <button className="secondary" onClick={() => setHandsOpen(false)}>Back to Game Results</button>
          <PastGameHands key={selected.code} code={selected.code} />
        </> : <>
          {!demo && <div className="past-game-history-actions">
            {reactionsEnabled(process.env.NEXT_PUBLIC_APP_ENV) && <button className="secondary" onClick={() => archiveSocial.openHistory()}>View Game Chat</button>}
            <button className="secondary" onClick={() => setHandsOpen(true)}>Show Hand History</button>
          </div>}
          <table>
            <thead>
              <tr>
                <th>Player</th>
                <th>Win / Loss · chips</th>
              </tr>
            </thead>
            <tbody>
              {selected.players.map((p: any) => <tr key={p.key}>
                <td>
                  {p.name}
                </td>
                <td className={p.net > 0 ? 'positive' : p.net < 0 ? 'negative' : ''}>
                  {fmt(p.net)}
                </td>
              </tr>)}
            </tbody>
          </table>
        </>}
      </section>
    </div>}

    {selected && archiveSocial.historyOpen && <ChatDrawer key={selected.code} room={{ ...selected, phase: 'closed' }} social={archiveSocial} myTurn={false} />}
  </section>;
}
function PastGameHands({ code }: { code: string }) {
  const [attempt, setAttempt] = useState(0);
  const [archive, setArchive] = useState<{ hands: any[]; expectedHands?: number } | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    read(`/api/past-game-hands?${new URLSearchParams({ code })}`, controller.signal)
      .then(body => { if (!controller.signal.aborted) setArchive(body); })
      .catch(error => { if (!controller.signal.aborted) setError(error.message); });
    return () => controller.abort();
  }, [code, attempt]);

  if (error) return <div className="error" role="alert">{error} <button className="text-button" onClick={() => {
    setError('');
    setAttempt(old => old + 1);
  }}>Retry</button></div>;
  if (!archive) return <p role="status">Loading hands…</p>;
  const incomplete = archive.expectedHands !== undefined && archive.hands.length < archive.expectedHands;
  if (incomplete && !archive.hands.length) return <p>Hand details weren’t saved for this game.</p>;
  return <>
    {incomplete && <p>Showing {archive.hands.length} of {archive.expectedHands} hands. The other hand details weren’t saved.</p>}
    <HandHistoryList hands={archive.hands} />
  </>;
}
function download(file: File) {
  const url = URL.createObjectURL(file),
    a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
