'use client';

import { useLayoutEffect, useState } from 'react';
import { Rabbit } from 'lucide-react';
import { Card } from './game-cards';
import { RunoutVote } from './runout-vote';
import { AUTO_DEAL_MS } from '../lib/table-presentation.mjs';

type ClockProps = { deadline: number; offset: number };

// Timers only update the leaf that displays them. Align to an absolute server
// deadline, stop at zero, and catch up on browser resume instead of polling a
// hidden table or the lobby.
function useRemaining({ deadline, offset }: ClockProps, step: number) {
  const end = deadline - offset;
  const [wall, setWall] = useState(() => Date.now());
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function sample() {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = Date.now();
      setWall(now);
      const remaining = end - now;
      if (remaining > 0) timer = setTimeout(sample, step ? remaining % step || step : remaining);
    }
    sample();
    document.addEventListener('visibilitychange', sample);
    window.addEventListener('pageshow', sample);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', sample);
      window.removeEventListener('pageshow', sample);
    };
  }, [end, step]);
  return Math.max(0, end - wall) || 0;
}
const secondsLeft = (left: number) => Math.ceil(left / 1000);
const fraction = (left: number, total: number) => Math.max(0, Math.min(1, left / total));

export function SessionClock(props: ClockProps) {
  const seconds = secondsLeft(useRemaining(props, 1000));
  return <span className="session-clock" aria-label="Session time remaining">{Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</span>;
}

export function SeatClock({ name, duration, ...props }: ClockProps & { name: string; duration: number }) {
  const left = useRemaining(props, 500);
  const seconds = secondsLeft(left);
  const urgent = seconds <= 5 ? 'urgent' : '';
  return <>
    <span className={`seat-clock-label ${urgent}`}>{seconds}s</span>
    <svg className={`seat-timer ${urgent}`} viewBox="0 0 100 100" preserveAspectRatio="none" role="timer" aria-label={`${name}: ${seconds} seconds remaining`}>
      <rect x="2" y="2" width="96" height="96" rx="10" pathLength="100" strokeDasharray={`${fraction(left, duration) * 100} 100`} />
    </svg>
  </>;
}

export function MyTurnClock({ status, disabled, extraTime, onExtend, ...props }: ClockProps & {
  status: string; disabled: boolean; extraTime?: number; onExtend: () => void;
}) {
  const seconds = secondsLeft(useRemaining(props, 1000));
  return <>
    <span className={`turn-status is-your-turn ${seconds <= 5 ? 'urgent' : ''}`} role="status">Your turn · {seconds}s{status}</span>
    {extraTime !== undefined && <button type="button" className="turn-extension"
      title="Add 15 seconds to this turn. Three extensions per game."
      aria-label={`Extra time: add 15 seconds (${extraTime} left this game)`}
      disabled={disabled || seconds === 0 || extraTime === 0}
      onClick={onExtend}>+15s <span>{extraTime} left</span></button>}
  </>;
}

export function NextHandClock(props: ClockProps) {
  const left = useRemaining(props, 500);
  return <div className="next-hand-timer" role="timer" aria-label="Next hand countdown"><i style={{ transform: `scaleX(${fraction(left, AUTO_DEAL_MS)})` }} /></div>;
}

export function RabbitHuntClock({ disabled, onReveal, ...props }: ClockProps & { disabled: boolean; onReveal: () => void }) {
  const seconds = secondsLeft(useRemaining(props, 1000));
  if (!seconds) return <div className="board-card-wrap"><Card community /></div>;
  return <div className="board-card-wrap rabbit-hunt-card">
    <Card back />
    <button className="rabbit-hunt-trigger" disabled={disabled} onClick={onReveal} aria-label={`Reveal Rabbit Hunt card, ${seconds} seconds remaining`}>
      <b><Rabbit size={13} aria-hidden="true" />{seconds}s</b>
    </button>
  </div>;
}

export function RunoutVoteClock({ room, offset, busy, send }: {
  room: any; offset: number; busy: boolean; send: (type: string, input?: any) => Promise<boolean>;
}) {
  const deadline = room.runVote.deadline as number;
  const remaining = useRemaining({ deadline, offset }, 100);
  return <RunoutVote room={room} now={deadline - remaining} busy={busy} send={send} />;
}

export function TimedNotice({ message, ...props }: ClockProps & { message: string }) {
  const remaining = useRemaining(props, 0);
  return remaining ? <div className="toast" role="status">{message}</div> : null;
}

export function SessionExtensions({ disabled, onExtend, ...props }: ClockProps & {
  disabled: boolean; onExtend: (minutes: number) => void;
}) {
  const remaining = useRemaining(props, 0);
  if (!remaining) return null;
  return <div className="session-extensions" aria-label="Extend session">
    {[15, 30].map(minutes => <button key={minutes} disabled={disabled} onClick={() => onExtend(minutes)}>Add {minutes} min</button>)}
  </div>;
}
