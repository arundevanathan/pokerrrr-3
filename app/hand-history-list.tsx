import { ChevronRight } from 'lucide-react';
import { Card, sortedHoleCards } from './game-cards';
import { potWinnerNames } from '../lib/client/hand-summary.mjs';

const fmt = (n: number) => new Intl.NumberFormat('en-IN').format(n || 0);

export function HandHistoryList({ hands }: { hands: any[] }) {
  return hands.length === 0 ? <p>No completed hands.</p> : <div className="history-list">
  {hands.map((h: any) => {
    const winners = potWinnerNames(h.result);
    return <details key={h.number}>
    <summary>
      <span className="history-summary-hand">
        <span>#{h.number} <b>{h.game}</b></span>
        {winners.length > 0 && <span className="history-summary-winners">Won by <strong>{winners.join(', ')}</strong></span>}
      </span>
      <span className="history-summary-pot">{fmt(h.pot)} pot <ChevronRight size={14} /></span>
    </summary>
    <div className="history-body">
      <div className="history-run-boards">
        {(h.boards?.length ? h.boards : [h.board]).map((board: number[], run: number) => <div className="board-cards" key={run}>
          {h.runCount === 2 && <small>Run {run + 1}</small>}
          {board.map((c: number, i: number) => <Card community key={i} value={c} small />)}
        </div>)}
      </div>
      {h.result.map((w: any, index: number) => <p key={w.id ?? index}>{w.name} +{fmt(w.wonAmount ?? w.amount)} · {h.runCount === 2 && w.runHands?.length > 0 ? w.runHands.map((rh: any) => `Run ${rh.run}: ${rh.description} (+${fmt(rh.wonAmount)})`).join(' · ') : w.description || w.hand}{w.returnedAmount > 0 ? ` · ${fmt(w.returnedAmount)} returned` : ''}</p>)}
      {h.showdown.map((p: any, index: number) => <div className="history-hole" key={index}>
        <span>
          {p.name}
        </span>
        {sortedHoleCards(p.cards).map((c: number, i: number) => <Card key={i} value={c} small />)}
      </div>)}
      <div className="history-actions">
        {h.actions.map((a: string, i: number) => <div key={i}>
          {a}
        </div>)}
      </div>
    </div>
  </details>;
  })}
</div>;
}
