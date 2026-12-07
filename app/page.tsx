'use client';
import { createPortal } from 'react-dom';
import { CardFace, type CardSize } from './card-face';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Smartphone, Download, History, Layers3, MoreHorizontal, Plus, X, Volume2, VolumeX, Pause, Play, ChevronRight, CheckCircle2, Rabbit } from 'lucide-react';
import { useAppViewport } from '../lib/client/use-app-viewport';
import { PokerAudio } from '../lib/poker-audio';
import { useTableEffects } from '../lib/use-table-effects';
import { useShowdownEquity } from '../lib/client/use-showdown-equity';
import { tableSeatPosition, seatTop } from '../lib/table-presentation.mjs';
import { RunoutVote, RunoutAnnouncement } from './runout-vote';
import { TableMotion } from './table-motion';
import { TurnBeam } from './turn-beam';
import { TableAwards } from './table-awards';
import { ChatButton, ChatDrawer, SpeechBubbles } from './table-chat';
import { useSocial } from '../lib/client/use-social';
import { resumeMessage, seatStatus } from '../lib/seat-status.mjs';
import { TableReactions } from './table-reactions';
import { useReactions, type ReactionRoom } from '../lib/client/use-reactions';
import { reactionsEnabled, RIVER_KING_SPLASH_DELAY_MS } from '../lib/reactions.mjs';
import { newRoom, command, startHand, act, legal, view, resolveAlias, tick, shortcutRaiseTo } from '../lib/client/practice.mjs';
import { PokerClient, type Connection } from '../lib/client/poker-client';
import { isBet } from '../lib/protocol/poker.mjs';
import { ClubLeaderboard } from './club-leaderboard';
import { GameHistory } from './game-history';
import { PlayerLobby, PinSettings } from './player-lobby';
import { showTestTools } from '../lib/client/environment';
import { nextRaise } from '../lib/client/raise-selection.mjs';
import { freeCheckDecision, foldConfirmationValid } from '../lib/client/free-check-fold.mjs';
import { preactionValid, resolvePreaction } from '../lib/client/preaction.mjs';
type Room = any;
// Temporary identities for local practice; multiplayer identity comes from the server.
function playerId() {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = b[6] & 15 | 64;
  b[8] = b[8] & 63 | 128;
  const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const fmt = (n: number) => new Intl.NumberFormat('en-IN').format(n || 0);
const equityLabel = (value: number, exact: boolean) => `${exact ? '' : '≈'}${value.toFixed(0)}%`;
const gameName: Record<string, string> = {
  NLH: 'Texas Hold’em',
  PLO4: '4-card Omaha',
  PLO5: '5-card Omaha'
};
function sortedHoleCards(cards: number[]) {
  return [...cards].sort((a, b) => a % 13 - b % 13 || a - b);
}

function Card({
  value,
  small = false,
  size = 'extra-small',
  covered = false,
  revealed = false,
  community = false,
  back = false,
  highlight = false,
  dim = false
}: {
  value?: number;
  small?: boolean;
  size?: CardSize;
  covered?: boolean;
  revealed?: boolean;
  community?: boolean;
  back?: boolean;
  highlight?: boolean;
  dim?: boolean;
}) {
  if (back) return <div className={`card back ${small ? 'small' : ''}`}>
    <span>♠</span>
  </div>;
  if (value === undefined) return <div className="card empty" />;
  const rank = '23456789TJQKA'[value % 13],
    suit = ['♣', '♦', '♥', '♠'][Math.floor(value / 13)];
  return <div className={`card face-card ${small ? 'small' : ''} ${'♦♥'.includes(suit) ? 'red' : ''} ${highlight ? 'winning-card' : ''} ${dim ? 'dimmed-card' : ''}`} aria-label={`${rank === 'T' ? '10' : rank} ${['clubs', 'diamonds', 'hearts', 'spades'][Math.floor(value / 13)]}${highlight ? ', winning card' : ''}`}>
    <CardFace community={community} revealed={revealed} covered={covered && !highlight} size={size} rank={rank === 'T' ? '10' : rank} suit={suit} />
  </div>;
}
type SliderDrag = { id: number; startY: number; y: number; fraction: number; top: number; bottom: number; left: number };

function RaiseSlider({ fraction, amount, disabled, increments, onSize }: {
  fraction: number; amount: string; disabled: boolean; increments: number; onSize: (fraction: number) => void;
}) {
  const [drag, setDrag] = useState<SliderDrag | null>(null);
  useEffect(() => {
    if (disabled) setDrag(null);
  }, [disabled]);
  function move(event: React.PointerEvent<HTMLDivElement>) {
    if (!drag || disabled || event.pointerId !== drag.id) return;
    const y = Math.max(drag.top, Math.min(drag.bottom, event.clientY));
    const delta = drag.startY - y;
    // Anchor the current amount at the finger while keeping both endpoints reachable.
    const value = delta >= 0
      ? drag.fraction + delta / Math.max(1, drag.startY - drag.top) * (1 - drag.fraction)
      : drag.fraction + delta / Math.max(1, drag.bottom - drag.startY) * drag.fraction;
    if (delta || drag.y !== y) onSize(Math.max(0, Math.min(1, value)));
    setDrag({ ...drag, y });
  }
  return <>
    <input type="range" aria-label="Raise amount slider" aria-orientation="vertical" aria-valuetext={amount}
      min={0} max={1000} step={1} value={Math.round(fraction * 1000)} disabled={disabled}
      style={{ '--range-fill': `${fraction * 100}%` } as React.CSSProperties}
      onChange={event => onSize(Number(event.target.value) / 1000)} />
    {!disabled && <div className="raise-drag-surface" aria-hidden="true"
      onPointerDown={event => {
        if (!event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        const input = event.currentTarget;
        (input.previousElementSibling as HTMLInputElement)?.focus({ preventScroll: true });
        input.setPointerCapture(event.pointerId);
        const rect = input.getBoundingClientRect();
        const desiredHeight = Math.max(rect.height + 32, 160 + 8 * increments);
        const height = Math.min(desiredHeight, 440, window.innerHeight * 0.6);
        const bottom = Math.min(window.innerHeight - 8, Math.max(height + 8, event.clientY + Math.max(36, fraction * height)));
        setDrag({ id: event.pointerId, startY: event.clientY, y: event.clientY, fraction,
          top: bottom - height, bottom, left: rect.left + rect.width / 2 });
      }}
      onPointerMove={move}
      onPointerUp={event => { if (drag?.id === event.pointerId) { move(event); setDrag(null); } }}
      onPointerCancel={() => setDrag(null)} onLostPointerCapture={() => setDrag(null)} />}
    {drag && !disabled && createPortal(<div aria-hidden="true" className="held-raise-track"
      style={{ left: drag.left, top: drag.top, height: drag.bottom - drag.top }}>
      <div className="held-raise-fill" style={{ height: drag.bottom - drag.y }} />
      <div className="held-raise-thumb" style={{ top: drag.y - drag.top }}><output>{amount}</output></div>
    </div>, document.body)}
  </>;
}

const isStaging = process.env.NEXT_PUBLIC_APP_ENV === 'staging';
const enableReactions = reactionsEnabled(process.env.NEXT_PUBLIC_APP_ENV);
export default function Home() {
  const [room, setRoom] = useState<Room>(null),
    [name, setName] = useState(''),
    [rotation] = useState(3),
    [sb] = useState(25),
    [bb] = useState(50),
    [buyin] = useState(2500),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [panel, setPanel] = useState(''),
    [raise, setRaise] = useState(0),
    [rebuy, setRebuy] = useState(2500),
    [install, setInstall] = useState<any>(null),
    [clock, setClock] = useState(Date.now()),
    [confirm, setConfirm] = useState(''),
    [fourButtons, setFourButtons] = useState(false),
    [sound, setSound] = useState(true),
    [preaction, setPreaction] = useState<'fold' | 'check-fold' | 'check' | null>(null),
    [selectedWinner, setSelectedWinner] = useState(''),
    [selectedShortcut, setSelectedShortcut] = useState(''),
    [selectedRun, setSelectedRun] = useState(0),
    [selectedSeat, setSelectedSeat] = useState<number | null>(null),
    [foldDecision, setFoldDecision] = useState<string | null>(null);

  const layoutKey = room?.me ? `hg-action-layout:${room.me}` : '';
  useEffect(() => {
    setFourButtons(Boolean(layoutKey && localStorage.getItem(layoutKey) === 'four'));
  }, [layoutKey]);
  const appViewport = useAppViewport(Boolean(room));
  const finalRankings = panel === 'ledger' && room?.phase === 'closed';
  useEffect(() => {
    if (room?.phase !== 'closed') return;
    setConfirm('');
    setPanel('ledger');
  }, [room?.code, room?.phase]);
  const queuedAction = useRef<{ choice: 'fold' | 'check-fold' | 'check'; player: string; code: string; hand: number; phase: string } | null>(null);
  const audio = useRef<PokerAudio | null>(null);
  if (!audio.current) audio.current = new PokerAudio(true);
  const socialAudio = useRef<PokerAudio | null>(null);
  if (!socialAudio.current) socialAudio.current = new PokerAudio();
  const [player, setPlayer] = useState<{
    id: string;
    name: string;
  } | null>(null),
    [players, setPlayers] = useState<any[]>([]),
    [lobby, setLobby] = useState<any>({
      activeGame: null
    }),
    [authLoading, setAuthLoading] = useState(true),
    [authEpoch, setAuthEpoch] = useState(0);
  const [forceTarget, setForceTarget] = useState<{ code: string; id: string; name: string } | null>(null);
  const seatDialog = useRef<HTMLDialogElement>(null);
  const seatBackdropPressed = useRef(false);
  const autoResume = useRef(true);
  const [connection, setConnection] = useState<Connection>('connecting');
  const transport = useRef<PokerClient | null>(null);
  const token = useRef(''),
    demo = useRef<Room>(null),
    current = useRef<Room>(null),
    pending = useRef(false),
    offset = useRef(0);
  const queued = queuedAction.current;
  const autoActing = Boolean(
    queued && room?.legal && !busy && !pending.current && (demo.current || connection === 'connected')
    && preactionValid(queued, room) && resolvePreaction(queued.choice, room.legal.call)
  );
  const effects = useTableEffects(room, audio.current, autoActing);
  const equity = useShowdownEquity(room, effects);
  const animationBusy = useRef(false);
  animationBusy.current = effects.presentationBusy;
  const social = useSocial(room, Boolean(demo.current), connection, enableReactions);
  const reactions = useReactions(current, demo, enableReactions);
  // HTTP replies and socket pushes can race. Never replace a newer snapshot.
  function update(r: Room) {
    if (current.current?.code === r.code && current.current.version > r.version) return;
    const selection = nextRaise(current.current, r, raiseRef.current);
    if (current.current?.handStartedAt !== r.handStartedAt || current.current?.code !== r.code) {
      setSelectedWinner('');
      setSelectedRun(0);
    }
    current.current = r;
    offset.current = (r.serverTime || Date.now()) - Date.now();
    setRoom(r);
    if (r.legal) {
      setRaise(selection.amount);
      raiseRef.current = selection.amount;
    }
    if (selection.reset) setSelectedShortcut('');
  }
  const raiseRef = useRef(raise);
  raiseRef.current = raise;
  const identityRetry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // An offline reload must retry identity restoration instead of stranding the login screen.
  async function refreshIdentity() {
    clearTimeout(identityRetry.current);
    let answered = false;
    try {
      const [list, session] = await Promise.all([PokerClient.auth('players'), PokerClient.auth('session')]);
      answered = true;
      setPlayers(list.players);
      setPlayer(session.player);
      if (session.player) {
        token.current = session.player.id;
        setName(session.player.name);
        transport.current = new PokerClient(session.player.id);
        if (transport.current.hasPending()) setNotice('Restoring your connection…');
        setError('');
      }
    } catch {
      setError('Reconnecting… Restoring your sign-in automatically.');
      identityRetry.current = setTimeout(() => void refreshIdentity(), 3000);
    } finally {
      setAuthLoading(!answered);
    }
  }
  function expired() {
    demo.current = null;
    transport.current = null;
    setPlayer(null);
    current.current = null;
    setRoom(null);
    setPanel('');
    setError('Please sign in again.');
  }
  async function login(id: string, pin: string) {
    setBusy(true);
    setError('');
    try {
      const result = await PokerClient.auth('login', {
        playerId: id,
        pin
      });
      autoResume.current = false;
      setPlayer(result.player);
      token.current = result.player.id;
      setName(result.player.name);
      transport.current = new PokerClient(result.player.id);
      setLobby(await PokerClient.auth('lobby'));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function logout() {
    setBusy(true);
    try {
      await PokerClient.auth('logout', {});
      demo.current = null;
      expired();
      setError('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function changePin(currentPin: string, newPin: string) {
    setBusy(true);
    setError('');
    try {
      await PokerClient.auth('pin', {
        currentPin,
        newPin
      });
      setAuthEpoch(n => n + 1);
      setPanel('');
      setNotice('PIN updated.');
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function api(input?: any, roomCode?: string, actionRoom = current.current) {
    if (!transport.current) throw new Error('Player identity is loading');
    return input ? transport.current.send(input, actionRoom || undefined) : transport.current.snapshot(roomCode || current.current?.code || '');
  }
  useEffect(() => {
    const unlockSocial = () => socialAudio.current?.unlock();
    const recoverAudio = () => {
      audio.current?.recover();
      socialAudio.current?.recover();
    };
    document.addEventListener('visibilitychange', recoverAudio);
    window.addEventListener('focus', recoverAudio);
    window.addEventListener('pageshow', recoverAudio);
    document.addEventListener('pointerdown', unlockSocial);
    document.addEventListener('keydown', unlockSocial);
    const enabled = localStorage.getItem('hg-sound') !== 'off';
    setSound(enabled);
    audio.current?.setEnabled(enabled);
    socialAudio.current?.setEnabled(enabled);
    token.current = playerId();
    void refreshIdentity();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => { });
    const installer = (e: any) => {
      e.preventDefault();
      setInstall(e);
    };
    window.addEventListener('beforeinstallprompt', installer);
    const timer = setInterval(() => setClock(Date.now()), 500);
    return () => {
      clearInterval(timer);
      clearTimeout(identityRetry.current);
      document.removeEventListener('visibilitychange', recoverAudio);
      window.removeEventListener('focus', recoverAudio);
      window.removeEventListener('pageshow', recoverAudio);
      document.removeEventListener('pointerdown', unlockSocial);
      document.removeEventListener('keydown', unlockSocial);
      window.removeEventListener('beforeinstallprompt', installer);
    };
  }, []);
  useEffect(() => {
    if (!player || !transport.current) return;
    return transport.current.connect(state => {
      setLobby(state.lobby);
      const r = state.room;
      if (r && !demo.current && (current.current && current.current.code === r.code || !current.current && autoResume.current && state.lobby.activeGame?.joined && state.lobby.activeGame?.code === r.code)) update(r);
    }, setConnection, expired, (event, serverTime) => {
      if (!demo.current) reactions.receive(event, serverTime);
    }, entry => { if (!demo.current) social.receive(entry); }, message => { setError(''); setNotice(message); });
  }, [player?.id, authEpoch]);
  useEffect(() => {
    const id = setInterval(() => {
      const r = demo.current;
      if (r?.phase === 'runout_vote') {
        for (const voter of r.runVote.voters) {
          if (voter.id !== token.current && voter.choice === null && Date.now() >= r.runVote.opensAt && Date.now() < r.runVote.deadline) command(r, voter.id, {
            type: 'runout_vote',
            choice: r.runVote.canTwice ? 2 : 1
          });
        }
        update(view(r, token.current));
        return;
      }
      if (!r || !r.turn || r.turn === token.current || pending.current || animationBusy.current) return;
      const l = legal(r, r.turn);
      if (!l) return;
      try {
        const roll = Math.random();
        if (l.canRaise && roll < .16) act(r, r.turn, 'raise', Math.min(l.min, l.max));
  else if (l.call && roll < .2) act(r, r.turn, 'fold');
  else act(r, r.turn, l.call ? 'call' : 'check');
        update(view(r, token.current));
      } catch (e: any) {
        setError(e.message);
      }
    }, 850);
    return () => clearInterval(id);
  }, []);
  useLayoutEffect(() => {
    if (!room) return;
    const html = document.documentElement,
      body = document.body,
      oldHtml = html.style.overflow,
      oldBody = body.style.overflow;
    html.style.overflow = 'hidden';
    body.style.overflow = 'hidden';
    return () => {
      html.style.overflow = oldHtml;
      body.style.overflow = oldBody;
    };
  }, [Boolean(room)]);
  useEffect(() => {
    const id = setInterval(() => {
      const r = demo.current;
      if (!r || pending.current) return;
      try {
        if (tick(r)) update(view(r, token.current));
      } catch (e: any) {
        setError(e.message);
      }
    }, 200);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (notice) {
      const t = setTimeout(() => setNotice(''), 3500);
      return () => clearTimeout(t);
    }
  }, [notice]);
  function toggleSound() {
    const enabled = !sound;
    setSound(enabled);
    audio.current?.setEnabled(enabled);
    socialAudio.current?.setEnabled(enabled);
    localStorage.setItem('hg-sound', enabled ? 'on' : 'off');
    localStorage.removeItem('hg-social-sound');
    if (enabled) {
      audio.current?.unlock();
      socialAudio.current?.unlock();
      audio.current?.play('deal', 100);
    }
  }
  function previewShowdown() {
    if (!showTestTools) return;
    const r = demo.current;
    if (!r || r.phase === 'showdown') return;
    let steps = 0;
    while (r.turn && steps++ < 200) {
      const l = legal(r, r.turn);
      if (!l) break;
      act(r, r.turn, l.call ? 'call' : 'check');
    }
    update(view(r, token.current));
  }
  // Practice-only shortcut: keep the local player in the hand while every
  // simulated opponent folds, so Rabbit Hunt can be tested without waiting
  // for unlikely bot behaviour.
  function previewRabbitHunt() {
    if (!showTestTools) return;
    const r = demo.current;
    const hero = r?.players.find((p: any) => p.id === token.current);
    if (!r || !hero?.inHand || !['preflop', 'flop', 'turn'].includes(r.phase)) {
      setError('Start a fresh practice hand to preview Rabbit Hunt.');
      return;
    }
    let steps = 0;
    try {
      while (r.turn && ['preflop', 'flop', 'turn'].includes(r.phase) && steps++ < 200) {
        const action = legal(r, r.turn);
        if (!action) break;
        act(r, r.turn, r.turn === token.current ? action.call ? 'call' : 'check' : 'fold');
      }
      setPanel('');
      update(view(r, token.current));
    } catch (e: any) {
      setError(e.message);
    }
  }
  // Block duplicate taps and wait for a fresh connection before submitting actions.
  async function send(type: string, extra: any = {}) {
    if (pending.current) return false;
    if (!demo.current && connection !== 'connected') {
      setError('Reconnecting to the table. Wait for a fresh view.');
      return false;
    }
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      if (demo.current) {
        command(demo.current, token.current, {
          type,
          ...extra,
          player: extra.player ? resolveAlias(demo.current, extra.player) : undefined
        });
        update(view(demo.current, token.current));
      } else {
        const actionRoom = isBet(type) || type === 'force_sit_out' || type === 'resume_playing' ? room : current.current;
        const r = await api({
          type,
          code: actionRoom?.code,
          ...extra
        }, undefined, actionRoom);
        update(r);
      }
      return true;
    } catch (e: any) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
      pending.current = false;
    }
  }
  async function openTable(settings: any) {
    if (!player) return;
    setBusy(true);
    setError('');
    try {
      const active = lobby.activeGame;
      const r = active ? await api(undefined, active.code) : await api({
        type: 'create',
        ...settings,
        seats: 8,
        takeSeat: false
      });
      autoResume.current = true;
      update(r);
      const returning = r.players.find((p: any) => p.id === r.me && !p.left);
      if (enableReactions && returning?.away && !returning.sittingOut && !returning.pendingSeatAction && r.phase !== 'closed') {
        const back = await api({ type: 'set_away', code: r.code, away: false });
        update(back);
      }
    } catch (e: any) {
      setError(e.message);
      try {
        setLobby(await PokerClient.auth('lobby'));
      } catch { }
    } finally {
      setBusy(false);
    }
  }
  // Practice is isolated in demo.current and never sends multiplayer commands.
  function practice(game: 'NLH' | 'PLO4' | 'PLO5' = 'NLH') {
    if (!showTestTools) return;
    setError('');
    const r = newRoom('DEMO', token.current, {
      name: name.trim() || 'You',
      sb,
      bb,
      buyin,
      seats: 7,
      rotation,
      games: [game]
    });
    for (const n of ['Alex', 'Sam', 'Jamie', 'Rohan', 'Priya', 'Kabir']) {
      const id = playerId();
      command(r, id, {
        type: 'join',
        name: n,
        buyin
      });
    }
    demo.current = r;
    startHand(r);
    update(view(r, token.current));
  }
  function previewAllIn() {
    if (!showTestTools) return;
    const r: Room = newRoom('DEMO', token.current, {
      name: name.trim() || 'You',
      sb,
      bb,
      buyin,
      seats: 2,
      rotation
    }),
      other = playerId();
    command(r, other, {
      type: 'join',
      name: 'Alex',
      buyin
    });
    r.paused = true;
    startHand(r, Date.now() - 6000);
    act(r, r.turn, 'raise', legal(r, r.turn)!.max);
    act(r, r.turn, 'call');
    demo.current = r;
    setPanel('');
    setError('');
    update(view(r, token.current));
  }
  function previewRiverKing() {
    if (!showTestTools || !demo.current) return;
    const r: ReactionRoom | null = current.current;
    if (!r || r.phase === 'closed') return;
    const winner = r.players.find(p => !p.left && p.id === r.me);
    const loser = r.players.find(p => !p.left && p.id !== r.me);
    if (!winner || !loser) return;
    const now = Date.now(), id = crypto.randomUUID();
    const from = { seat: winner.seat, name: winner.name };
    const to = { seat: loser.seat, name: loser.name };
    setPanel('');
    reactions.receive({ id, code: r.code, reaction: 'riverKing', startedAt: now + 200,
      from: { seat: null, name: 'River King' }, to: from }, now);
    reactions.receive({ id: id + ':splash', code: r.code, reaction: 'riverKingSplash',
      startedAt: now + 200 + RIVER_KING_SPLASH_DELAY_MS, from, to }, now);
  }
  async function retryLastAction() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      const r = await transport.current?.retryPending();
      if (r) {
        update(r);
      }
      setError('');
    } catch (e: any) {
      setError(e.message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  async function exit() {
    const r = current.current;
    const leaving = r?.players.find((p: any) => p.id === r.me && !p.left);
    if (enableReactions && leaving && !leaving.away && !leaving.pendingSeatAction && r.phase !== 'closed') {
      if (!await send('set_away', { away: true })) return;
    }
    social.setOpen(false);
    social.closeHistory();
    demo.current = null;
    current.current = null;
    setRoom(null);
    setPanel('');
    setError('');
    autoResume.current = false;
  }
  function closeTablePanel() {
    setConfirm('');
    if (finalRankings) void exit();
    else setPanel('');
  }
  useEffect(() => {
    if (!finalRankings) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeTablePanel();
    };
    document.addEventListener('keydown', dismiss);
    return () => document.removeEventListener('keydown', dismiss);
  }, [finalRankings]);
  async function installApp() {
    if (install) {
      await install.prompt();
      setInstall(null);
    } else setPanel('install');
  }
  const controlsBusy = busy || !demo.current && connection !== 'connected';
  const bettingStatus = !controlsBusy ? '' : pending.current ? ' · Sending…' :
    connection === 'offline' ? ' · Offline' : transport.current?.hasPending() ? ' · Checking action…' : ' · Reconnecting…';
  const me = room?.players.find((p: any) => p.id === room.me),
    live = room && ['preflop', 'flop', 'turn', 'river'].includes(room.phase),
    myTurn = room?.turn === room?.me,
    l = room?.legal,
    seconds = room?.deadline ? Math.max(0, Math.ceil((room.deadline - clock - offset.current) / 1000)) : 0;
  const resumeText = room && room.phase !== 'closed' && !room.terminationPending && !me?.left && me?.sittingOut ? resumeMessage(me) : '';
  const confirmingForce = forceTarget && forceTarget.code === room?.code && room?.phase !== 'closed' && room?.players.some((p: { id: string; left?: boolean }) => p.id === forceTarget.id && !p.left);
  const dismissSeatConfirmation = () => {
    if (!resumeText && !pending.current) setForceTarget(null);
  };
  const isSeatBackdrop = (event: React.MouseEvent<HTMLDialogElement>) => {
    if (event.target !== event.currentTarget) return false;
    const { left, top, right, bottom } = event.currentTarget.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  };
  const showSeatDialog = Boolean(resumeText || confirmingForce);
  useEffect(() => {
    if (showSeatDialog) seatDialog.current?.showModal();
  }, [showSeatDialog]);
  useEffect(() => {
    if (foldDecision && (panel !== 'fold-confirm' || !foldConfirmationValid(foldDecision, room))) {
      setFoldDecision(null);
      setPanel(open => open === 'fold-confirm' ? '' : open);
    }
  }, [room, panel, foldDecision]);
  function requestFold() {
    const decision = freeCheckDecision(room);
    if (decision) {
      setFoldDecision(decision);
      setPanel('fold-confirm');
    } else void send('fold');
  }
  async function confirmFreeAction(type: 'check' | 'fold') {
    if (!foldConfirmationValid(foldDecision, current.current)) {
      setFoldDecision(null);
      setPanel('');
      return;
    }
    setFoldDecision(null);
    setPanel('');
    await send(type);
  }
  const waitingCall = Math.min(me?.stack || 0, Math.max(0, Math.max(0, ...(room?.players || []).filter((p: any) => p.inHand && !p.folded).map((p: any) => p.bet || 0)) - (me?.bet || 0)));
  const displayedCall = myTurn ? (l?.call || 0) : waitingCall;
  const foldSelected = preaction === 'fold' || preaction === 'check-fold';
  const checkSelected = preaction === 'check' && displayedCall === 0;
  function selectPreaction(choice: 'fold' | 'check-fold' | 'check') {
    const selected = choice === 'check' ? checkSelected : foldSelected;
    const next = selected ? null : choice;
    queuedAction.current = next ? { choice: next, player: room.me, code: room.code, hand: room.handStartedAt, phase: room.phase } : null;
    setPreaction(next);
    audio.current?.unlock();
  }
  useEffect(() => {
    const queued = queuedAction.current;
    if (queued && (!preactionValid(queued, room) || (queued.choice === 'check' && displayedCall > 0))) {
      queuedAction.current = null;
      setPreaction(null);
      return;
    }
    if (!myTurn || !live || !l || controlsBusy) return;
    if (!queued) return;
    // Consume before sending: rerenders and reconnects must never send it twice.
    queuedAction.current = null;
    setPreaction(null);
    const action = resolvePreaction(queued.choice, l.call);
    if (action) void send(action);
  }, [room, myTurn, live, controlsBusy, displayedCall]);
  const voting = room?.phase === 'runout_vote',
    handActive = live || voting;
  useEffect(() => {
    if (!voting) return;
    const id = setInterval(() => setClock(Date.now()), 100);
    return () => clearInterval(id);
  }, [voting]);
  const stackLabel = (p: any) => effects.playerStack(p) > 0 ? fmt(effects.playerStack(p)) : room?.phase === 'closed' ? 'Cashed out' : (handActive || room?.phase === 'showdown' && !effects.settled) && p.inHand && !p.folded ? 'All-in' : p.buyins === 0 ? 'Buy-in pending' : 'Busted';
  const openReload = () => {
    if (room?.phase === 'closed' || room?.terminationPending || me?.pendingSeatAction === 'leave') return;
    setRebuy(Math.max(room.settings.bb, Math.min(room.settings.buyin, room.settings.maxBuyin)));
    setPanel('buyin');
  };
  const seated = Boolean(me && !me.left);
  const reentryBuyin = me?.left ? me.reentryBuyin || 0 : 0;
  const sessionSeconds = Math.max(0, Math.ceil((room?.sessionEndsAt - clock - offset.current) / 1000));
  function chooseSeat(seat: number) {
    setSelectedSeat(seat);
    setRebuy(me?.reentryBuyin || room.settings.buyin);
    setError('');
    setPanel('seat');
  }
  const visiblePlayers = room?.players.filter((p: any) => !p.left) || [],
    gameIndex = room?.rotationIndex || 0;
  const displayedRun = effects.activeRun || selectedRun || room?.runCount || 1;
  const awardRun = effects.activeAwardRun,
    runPayments = effects.payouts.filter((p: { run: number }) => p.run === (awardRun || displayedRun)),
    currentPayment = runPayments.filter((p: { at: number }) => p.at <= effects.now).at(-1) || runPayments[0],
    currentPot = runPayments.filter((p: { label: string }) => p.label === currentPayment?.label),
    allWinners = room?.phase === 'showdown' ? (room.result || []).filter((w: any) => (w.wonAmount ?? w.amount) > 0) : [],
    winners = awardRun ? allWinners.flatMap((w: any) => {
      const h = w.runHands?.find((h: any) => h.run === awardRun),
        payment = currentPot.find((p: { id: string }) => p.id === w.id);
      return payment?.wonAmount > 0 ? [{
        ...w,
        ...h,
        wonAmount: payment.wonAmount,
        runHands: h ? [h] : [],
        pots: w.pots?.filter((p: any) => p.run === awardRun && p.label === payment.label)
      }] : [];
    }) : allWinners,
    focusCandidates = awardRun ? winners : winners.filter((w: any) => w.runHands?.some((h: { run: number }) => h.run === displayedRun) || !w.runHands?.length && displayedRun === 1),
    focusedWinner = focusCandidates.find((w: any) => w.id === (awardRun ? currentPayment?.id : selectedWinner)) || focusCandidates[0],
    focusedHand = focusedWinner?.runHands?.find((h: any) => h.run === (awardRun || displayedRun)) || focusedWinner?.runHands?.[0] || focusedWinner,
    focusedRunNumber = focusedHand?.run || 1;
  const raiseMin = l ? Math.min(l.min, l.max) : 0,
    raiseMax = l?.max || 0,
    raiseValid = Boolean(l && Number.isSafeInteger(raise) && raise >= raiseMin && raise <= raiseMax),
    raiseValue = Math.min(raiseMax, Math.max(raiseMin, raise || raiseMin));
  const raiseStep = Math.max(1, Number(room?.settings?.bb || 50));
  const raiseDisabled = !myTurn || controlsBusy || !l?.canRaise || !raiseValid;
  const readyPlayers = visiblePlayers.filter((p: any) => p.stack > 0 && !p.away).length;
  const turnFraction = Math.max(0, Math.min(1, (room?.deadline - clock - offset.current) / ((room?.settings.timer || 15) * 1000)));
  const nextHandFraction = Math.max(0, Math.min(1, (room?.nextDealAt - clock - offset.current) / 3000));
  const rabbitRemaining = Math.max(0, Math.ceil(((room?.rabbitHunt?.deadline || 0) - clock - offset.current) / 1000));
  const rabbitOpen = room?.phase === 'showdown' && room?.rabbitHunt && !room.rabbitHunt.requestedBy && !room.rabbitHunt.expiredAt && rabbitRemaining > 0;
  const canQueueAction = Boolean(!myTurn && me?.inHand && !me.folded && !me.away && me.stack > 0);
  const clampRaise = (v: number) => Math.min(raiseMax, Math.max(raiseMin, Math.round(v || raiseMin)));
  const personalHand = <div className="personal-hand" aria-label="Your cards">
    <div className={`personal-hole-cards cards-${me?.cards?.length || 0}`}>
      {me?.inHand && me.cards?.length ? sortedHoleCards(me.cards).map((c: number, i: number) => <span className="personal-card-wrap" style={{ zIndex: i + 1 }} key={`${room.handStartedAt || 0}:${i}`}>
        <Card value={c} small size="normal" highlight={Boolean(effects.resultReady && focusedWinner?.id === room.me && focusedHand?.holeCards?.includes(c))} dim={Boolean(effects.resultReady && focusedWinner?.id === room.me && focusedHand?.boardCards?.length && !focusedHand.holeCards.includes(c))} />
      </span>) : <span className="personal-cards-placeholder">{room?.game || 'NLH'} · Your cards</span>}
    </div>
    {equity && me?.inHand && !me.folded && <span className={`showdown-equity personal-equity ${equity.updating ? 'is-updating' : ''}`} aria-label={equity.updating ? 'Your showdown equity is updating' : `Your showdown equity ${equity.equities[me.id]?.toFixed(0)} percent${equity.exact ? '' : ', estimated'}`}>{equity.equities[me.id] === undefined ? '…' : equityLabel(equity.equities[me.id], equity.exact)}</span>}
  </div>;
  return <div ref={appViewport} className={`app ${room ? 'in-game' : ''} ${social.open ? 'chat-active' : ''}`} onPointerDownCapture={() => audio.current?.unlock()} onKeyDownCapture={() => audio.current?.unlock()}>

    <header className="topbar">
      <button className="brand" onClick={room ? exit : undefined} aria-label="Dunzo Club">
        <span className="brand-icon">♠</span>
        <span>Dunzo Club<span className="brand-dot">.</span>{isStaging && <small className="staging-badge">STAGING</small>}</span>
      </button>
      <div className="top-right">
        <button className="icon-button sound-toggle" onClick={toggleSound} aria-label={sound ? 'Mute all sounds' : 'Enable all sounds'} aria-pressed={sound} title={sound ? 'Sound on' : 'Sound off'}>
          {sound ? <Volume2 size={18} /> : <VolumeX size={18} />}
        </button>
        {player && <button className="text-button" onClick={() => {
          setError('');
          setPanel('account');
        }}>
          {player.name}
        </button>}
        {room ? <>
          <span className="connection">
            <i />
            {demo.current ? 'Practice table' : connection === 'connected' ? 'Live table' : connection === 'offline' ? 'Offline' : 'Reconnecting…'}
          </span>
          <button className="icon-button" onClick={() => setPanel('menu')} aria-label="Table menu">
            <MoreHorizontal size={22} />
          </button>
        </> : <>
          <button className="install-top" onClick={installApp}>
            <Download size={15} />
            <span>Install app</span>
          </button>
        </>}
      </div>
    </header>

    {!room ? <main className="lobby simple-lobby">

      <PlayerLobby player={player} players={players} activeGame={lobby.activeGame} loading={authLoading} busy={busy} error={error} onLogin={login} onOpen={openTable} onPractice={showTestTools ? practice : undefined} onRetry={retryLastAction} hasPending={transport.current?.hasPending() || false} />

      {player && <ClubLeaderboard key={player.id} playerId={player.id} refreshKey={lobby.activeGame?.code || ''} />}

      {player && <GameHistory key={player.id} refreshKey={lobby.activeGame?.code || ''} />}



    </main> : <main className="game-layout" aria-label="Poker table">

      <div className="game-main">
        <section className="play-area">
          <div className="rotation-bar">
            <strong>{room.game || room.settings.games?.[0] || 'NLH'}</strong>
            <span className="table-stakes">{fmt(room.settings.sb)}/{fmt(room.settings.bb)}</span>
            <span>Hand {room.phase === 'lobby' ? 0 : room.completed + (['showdown', 'closed'].includes(room.phase) ? 0 : 1)}</span>
            {room.sessionEndsAt && <span className="session-clock" aria-label="Session time remaining">{Math.floor(sessionSeconds / 60)}:{String(sessionSeconds % 60).padStart(2, '0')}</span>}
            {(room.settings.games?.length || 0) > 1 && room.phase !== 'closed' && <small className="next-variant">
              {room.settings.games[(gameIndex + 1) % room.settings.games.length]} {room.settings.rotation === room.handsIntoRotation ? 'next hand' : `in ${room.settings.rotation - room.handsIntoRotation} ${room.settings.rotation - room.handsIntoRotation === 1 ? 'hand' : 'hands'}`}
            </small>}
          </div>

          <div className={`table-stage ${room.runCount === 2 ? 'two-runouts' : ''} ${room.runVote ? 'has-run-vote' : ''}`} style={{ '--seat-columns': Math.ceil((room.phase === 'lobby' || !seated ? room.settings.seats : Math.max(2, visiblePlayers.length)) / 2) } as React.CSSProperties}>
            <TurnBeam target={live && !effects.presentationBusy ? room.turn : null} />
            <div className="felt">
              <div className="felt-inner" />

              <div className="board-zone">
                {room.phase === 'lobby' ? <div className="waiting">
                  <span>♠</span>
                  <h3>Waiting for players</h3>
                  <p>Two seated players with chips are required.</p>
                </div> : room.phase === 'closed' ? <div className="waiting">
                  <span>♠</span>
                  <h3>Game Ended</h3>
                  <button className="secondary" onClick={() => setPanel('ledger')}>Current Game Rankings</button>
                </div> : <>
                  <div className="pot-label">
                    {awardRun && currentPayment ? `${room.runCount === 2 ? `RUN ${awardRun} · ` : ''}${currentPayment.tied ? `${currentPot.length}-way split` : currentPayment.label}` : room.phase === 'showdown' ? 'LAST POT' : 'POT'}
                  </div>
                  <div className="pot-amount">
                    {fmt(awardRun && currentPayment ? currentPot.reduce((sum: number, p: { wonAmount: number; amount: number }) => sum + (p.wonAmount || p.amount), 0) : room.phase === 'showdown' ? room.lastPot : room.players.reduce((s: number, p: any) => s + (p.inHand ? p.total : 0), 0))}
                  </div>
                  <div className="runout-boards">
                    {(room.runCount === 2 ? room.runBoards : [room.board]).map((board: number[], runIndex: number) => <div className={`runout-board ${effects.activeRun === runIndex + 1 ? 'active-run' : ''}`} key={runIndex}>
                      {room.runCount === 2 && <span className="run-board-label">RUN {runIndex + 1}</span>}
                      <div className="board-cards">
                        {Array.from({
                          length: 5
                        }, (_, i) => {
                          const shown = effects.boardVisible(i, runIndex),
                            value = shown ? board[i] : undefined,
                            winningBoard = effects.resultReady && runIndex + 1 === focusedRunNumber ? focusedHand?.boardCards || [] : [],
                            timeline = runIndex === 1 ? effects.board2 : effects.board,
                            reveal = timeline?.events.find((event: { index: number }) => event.index === i),
                            flip = value !== undefined && reveal && effects.now < timeline.startedAt + reveal.at + 450;
                          const rabbitCard = rabbitOpen && room.runCount !== 2 && i === board.length;
                          return <div key={`${room.handStartedAt || 0}:${runIndex}:${i}:${value ?? 'empty'}`} className={`${flip ? 'board-card-wrap board-dealt' : 'board-card-wrap'} ${rabbitCard ? 'rabbit-hunt-card' : ''}`}>
                            {flip && <div className="board-flip-back" aria-hidden="true"><span>♠</span></div>}
                            {rabbitCard ? <><Card back /><button className="rabbit-hunt-trigger" disabled={controlsBusy} onClick={() => void send('rabbit_hunt')} aria-label={`Reveal Rabbit Hunt card, ${rabbitRemaining} seconds remaining`}>
                              <b><Rabbit size={13} aria-hidden="true" />{rabbitRemaining}s</b>
                            </button></> : <Card community value={value} size={room.runCount === 2 ? 'extra-small' : 'small'} highlight={value !== undefined && winningBoard.includes(value)} dim={effects.resultReady && winningBoard.length > 0 && value !== undefined && !winningBoard.includes(value)} />}
                          </div>;
                        })}
                      </div>
                      {room.phase === 'showdown' && <TableAwards room={room} effects={effects} run={runIndex + 1} onFocus={(id, run) => {
                        setSelectedWinner(id); setSelectedRun(run);
                      }} />}
                    </div>)}
                  </div>
                </>}
              </div>
            </div>

            {Array.from({
              length: room.settings.seats
            }, (_, s) => {
              const p = visiblePlayers.find((p: any) => p.seat === s),
                {
                  x,
                  y
                } = tableSeatPosition(room, s, me?.seat || 0),
                win = effects.resultReady ? winners.find((w: any) => w.id === p?.id) : null,
                cardCount = room.game === 'NLH' ? 2 : room.game === 'PLO4' ? 4 : 5,
                visibleCount = effects.visibleHoleCards(s, cardCount);
              const status = p && seatStatus(p, handActive, !demo.current);
              return <div key={s} data-seat-index={s} data-relative-seat={(s - (me?.seat || 0) + room.settings.seats) % room.settings.seats} className={`seat ${p ? 'occupied' : 'open'} ${!p && seated && room.phase !== 'lobby' ? 'unavailable-seat' : ''} ${live && !effects.presentationBusy && p?.id === room.turn ? 'acting' : ''} ${p?.folded && handActive ? 'folded' : ''} ${p?.id === room.me ? 'your-seat' : ''} ${p?.cards?.length ? 'cards-revealed' : 'cards-concealed'} ${cardCount > 2 ? 'omaha-seat' : ''} ${win ? 'winner-seat' : ''}`} data-card-count={cardCount} style={{
                '--reveal-count': cardCount,
                left: `clamp(var(--seat-edge-x), ${x}%, calc(100% - var(--seat-edge-x)))`,
                top: seatTop(y)
              } as React.CSSProperties}>
                {p ? <>
                  {p.id !== room.me && p.inHand && (p.cards?.length || handActive) ? <div className="seat-top" data-reaction-target={enableReactions && room.phase !== 'closed' ? s : undefined} onClick={() => {
                    if (enableReactions && room.phase !== 'closed') reactions.setTarget(reactions.target === s ? null : s);
                  }}>
                    {p.cards?.length ? <div className="hole-cards">
                      {sortedHoleCards(p.cards).slice(0, visibleCount).map((c: number, i: number) => <span className={effects.dealing ? 'arriving-hole-card' : ''} style={{ '--fan-angle': `${(i - (cardCount - 1) / 2) * 9}deg`, '--fan-lift': `${Math.abs(i - (cardCount - 1) / 2) * 3}px` } as React.CSSProperties} key={`${room.handStartedAt || 0}:${i}`}>
                        <Card value={c} small revealed={cardCount > 2} covered={cardCount > 2 && i < Math.min(p.cards.length, visibleCount) - 1} highlight={Boolean(effects.resultReady && focusedWinner?.id === p.id && focusedHand?.holeCards?.includes(c))} dim={Boolean(effects.resultReady && focusedWinner?.id === p.id && focusedHand?.boardCards?.length && !focusedHand.holeCards.includes(c))} />
                      </span>)}
                    </div> : <div className="hole-cards">
                      {Array.from({
                        length: visibleCount
                      }, (_, i) => <span className={effects.dealing ? 'arriving-hole-card' : ''} style={{ '--fan-angle': `${(i - (cardCount - 1) / 2) * 9}deg`, '--fan-lift': `${Math.abs(i - (cardCount - 1) / 2) * 3}px` } as React.CSSProperties} key={`${room.handStartedAt || 0}:${i}`}>
                        <Card small back />
                      </span>)}
                    </div>}
                  </div> : null}
                  <div className={p.sittingOut ? "seat-info sitting-out" : "seat-info"}
                    data-reaction-target={enableReactions && p.id !== room.me && room.phase !== 'closed' ? s : undefined}
                    role={room.phase !== 'closed' && (p.id === room.me || enableReactions) ? 'button' : undefined}
                    tabIndex={room.phase !== 'closed' && (p.id === room.me || enableReactions) ? 0 : undefined}
                    aria-label={room.phase !== 'closed' ? p.id === room.me ? `${p.name}, ${stackLabel(p)}, reload chips` : enableReactions ? `Send reaction to ${p.name}` : undefined : undefined}
                    aria-expanded={enableReactions && p.id !== room.me ? reactions.target === s : undefined}
                    title={p.id === room.me ? 'Load chips' : undefined}
                    onClick={() => {
                      if (room.phase === 'closed') return;
                      if (p.id === room.me) openReload();
                      else if (enableReactions) reactions.setTarget(reactions.target === s ? null : s);
                    }}
                    onKeyDown={e => {
                      if ((e.key === 'Enter' || e.key === ' ') && room.phase !== 'closed') {
                        e.preventDefault();
                        if (p.id === room.me) openReload();
                        else if (enableReactions) reactions.setTarget(reactions.target === s ? null : s);
                      }
                    }}>

                    {live && p.id === room.turn && room.deadline && <span className={`seat-clock-label ${seconds <= 5 ? 'urgent' : ''}`}>{seconds}s</span>}
                    {live && p.id === room.turn && room.deadline && <svg className={`seat-timer ${seconds <= 5 ? 'urgent' : ''}`} viewBox="0 0 100 100" preserveAspectRatio="none" role="timer" aria-label={`${p.name}: ${seconds} seconds remaining`}>
                      <rect x="2" y="2" width="96" height="96" rx="10" pathLength="100" strokeDasharray={`${turnFraction * 100} 100`} />
                    </svg>}
                    <span>
                      {p.name}
                    </span>
                    {p.id === room.me && room.phase !== 'closed' && <span className="reload-hint" aria-hidden="true">+</span>}
                    <strong className={stackLabel(p) === 'Busted' ? 'busted-label' : ''}>
                      {stackLabel(p)}
                    </strong>
                    {p.seat === room.dealer && <b className="dealer-chip">D</b>}
                  </div>
                  {equity && p.id !== room.me && p.inHand && !p.folded && <span className={`showdown-equity ${equity.updating ? 'is-updating' : ''}`} aria-label={equity.updating ? `${p.name} showdown equity is updating` : `${p.name} showdown equity ${equity.equities[p.id]?.toFixed(0)} percent${equity.exact ? '' : ', estimated'}`}>
                    {equity.equities[p.id] === undefined ? '…' : equityLabel(equity.equities[p.id], equity.exact)}
                  </span>}
                  {status && <span className={`seat-state ${status === 'Timeout 1/2' ? 'timeout-warning' : status === 'Disconnected' ? 'disconnected' : ''}`} role="status">{status}</span>}
                  {p.inHand && !p.away && !p.disconnected && p.action === 'Check' && !effects.dealing && room.phase !== 'closed' && <span className="player-action">Check</span>}
                  {handActive && p.bet > 0 && p.action !== 'Check' && <div className="seat-bet">● {fmt(p.bet)}</div>}
                </> : <button className="seat-choice" aria-label={`Choose seat ${s + 1}`} disabled={controlsBusy || seated || room.phase === 'closed' || room.terminationPending} onClick={() => chooseSeat(s)}>
                  <span className="empty-seat">
                    <Plus size={15} />
                  </span>
                </button>}
              </div>;
            })}

            <TableMotion room={room} mySeat={me?.seat || 0} effects={effects} />
            {enableReactions && <TableReactions forceSitOut={seated && !me.away && !me.pendingSeatAction && !room.terminationPending ? target => setForceTarget({ code: room.code, id: target.id, name: target.name }) : undefined} room={room} mySeat={me?.seat || 0} reactions={{ ...reactions, send: async reaction => {
              const target = room.players.find((p: any) => !p.left && p.seat === reactions.target);
              const sent = await reactions.send(reaction);
              if (sent && demo.current && target) social.practiceEntry({ kind: 'reaction', reaction, to: { name: target.name, seat: target.seat } });
              return sent;
            } }} audio={socialAudio.current} />}

            {enableReactions && <SpeechBubbles room={room} social={social} />}
            <RunoutVote room={room} now={clock + offset.current} busy={busy} send={send} />
            <RunoutAnnouncement room={room} effects={effects} />
            {equity && <div className="equity-explainer">{room.runCount === 2 ? `Run ${equity.run} · ` : ''}{equity.updating ? 'Updating equity' : equity.exact ? 'Showdown equity' : 'Estimated showdown equity'} · not side-pot payouts</div>}



          </div>

          <div className="action-zone">
            <div className="hand-toolbar">
              <span className={`turn-status ${myTurn && live ? `is-your-turn ${seconds <= 5 ? 'urgent' : ''}` : ''}`} role="status">
                {myTurn && live ? `Your turn · ${seconds}s${bettingStatus}` : live ? `${room.players.find((p: { id: string; name: string }) => p.id === room.turn)?.name || 'Player'}’s turn` : room.game}
              </span>
              <div className="hand-toolbar-actions"><button className="text-button" onClick={() => setPanel('ledger')}>Rankings</button>
                {enableReactions && <ChatButton social={social} readOnly={room.phase === 'closed'} />}
              </div>
            </div>
            {(seated || room.phase === 'closed') && room.requests.some((q: any) => q.id === room.me) &&
              <button type="button" className="pending-buyins" onClick={openReload}>
                <Plus size={14} aria-hidden="true" />
                <span>Your reload will be added automatically after this hand.</span>
              </button>}
            {seated && (!live || voting) && <div className="hand-and-raise showdown-hand">
              {personalHand}
              <div aria-hidden="true" />
            </div>}
            {me?.pendingSeatAction === 'leave' && <p className="game-status" role="status">Standing up after this hand and payouts. <button className="text-button" disabled={controlsBusy || room.terminationPending} onClick={() => send('cancel_stand_up')}>Cancel</button></p>}
            {room.terminationPending && <p className="game-status" role="status">Game will terminate after this hand.</p>}
            {!seated && room.phase !== 'closed' ? <>
              <p className="game-status">
                {room.terminationPending ? 'Game termination pending.' : 'Select an empty seat, then load chips.'}
              </p>
              {error && <p className="error" role="alert">
                {error}
              </p>}
              {room.host && room.phase === 'lobby' && <button className="primary" disabled={controlsBusy || readyPlayers < 2} onClick={() => send('deal')}>Deal Hand</button>}
            </> : <>
              {error && <div className="error" role="alert">
                {error}
                {transport.current?.hasPending() && <button type="button" onClick={retryLastAction}>Retry last action</button>}
              </div>}
              {voting ? null : live ? <>
                <div className="betting-controls">
                  <div className="hand-and-raise">
                    {personalHand}
                    <div className="slider-shortcuts">
                      <div className="quick-bets" aria-label="Raise shortcuts">
                        {([
                          ['½ Pot', .5, 'pot', 'Half pot'],
                          ['Pot', 1, 'pot', 'Pot-sized bet'],
                          ['2×', 2, 'bet', 'Raise to twice the current bet'],
                          ['3×', 3, 'bet', 'Raise to three times the current bet']
                        ] as const).map(([label, multiplier, base, title]) => <button className="bet-shortcut" key={label} title={title}
                          disabled={!myTurn || controlsBusy || !l?.canRaise || (base === 'bet' && room.currentBet <= 0)}
                          aria-pressed={selectedShortcut === label} onClick={() => {
                            setSelectedShortcut(label);
                            setRaise(shortcutRaiseTo(current.current, token.current, multiplier, base));
                          }}>{label}</button>)}
                        <button className="bet-shortcut all-in-shortcut"
                          title={l?.canRaise && l.max < (me?.bet || 0) + (me?.stack || 0) ? 'All-in exceeds the pot limit' : 'All-in'}
                          disabled={!myTurn || controlsBusy || !l?.canRaise || l.max < (me?.bet || 0) + (me?.stack || 0)}
                          aria-pressed={selectedShortcut === 'All In'} onClick={() => { setSelectedShortcut('All In'); setRaise(l.max); }}>All In</button>
                      </div>
                      <div className="raise-slider-control">
                        <RaiseSlider key={room.game} increments={Math.ceil((raiseMax - raiseMin) / raiseStep)} amount={fmt(raiseValue)}
                          disabled={raiseDisabled || raiseMin === raiseMax}
                          fraction={raiseMax > raiseMin ? Math.sqrt((raiseValue - raiseMin) / (raiseMax - raiseMin)) : 0}
                          onSize={fraction => {
                            setSelectedShortcut('');
                            const raw = raiseMin + (raiseMax - raiseMin) * fraction * fraction;
                            setRaise(fraction === 1 ? raiseMax : fraction === 0 ? raiseMin : clampRaise(Math.round(raw / raiseStep) * raiseStep));
                          }} />
                      </div>
                    </div>
                  </div>
                  <div className={fourButtons ? "action-buttons four-buttons" : "action-buttons"}>
                    <button className="fold" disabled={controlsBusy || (myTurn && !l) || (!myTurn && !canQueueAction)} aria-pressed={!myTurn && foldSelected} onClick={() => myTurn ? requestFold() : selectPreaction(displayedCall ? 'fold' : 'check-fold')}>{!myTurn && !displayedCall ? 'Check / Fold' : 'Fold'}</button>
                    {fourButtons ? <>
                      <button className="secondary check-call" disabled={controlsBusy || Boolean(displayedCall) || (myTurn ? !l : !canQueueAction)}
                        aria-pressed={!myTurn && checkSelected} onClick={() => myTurn ? send('check') : selectPreaction('check')}>Check</button>
                      <button className="secondary check-call is-call" disabled={controlsBusy || !myTurn || !l?.call}
                        onClick={() => send('call')}><span>Call</span>{displayedCall > 0 && <span className="call-button-amount">{fmt(displayedCall)}</span>}</button>
                    </> : <button className={`secondary check-call${displayedCall > 0 ? ' is-call' : ''}`} disabled={controlsBusy || (myTurn && !l) || (!myTurn && (!canQueueAction || Boolean(displayedCall)))} aria-pressed={!myTurn && checkSelected} onClick={() => myTurn ? send(l?.call ? 'call' : 'check') : selectPreaction('check')}>{displayedCall ? `Call ${fmt(displayedCall)}` : 'Check'}</button>}
                    <button className="primary" disabled={raiseDisabled} onClick={() => void send('raise', { amount: raise })}>
                      <span className="raise-button-label">Raise</span>
                      <span className="raise-button-amount">{myTurn && l?.canRaise ? fmt(raise) : '—'}</span>
                    </button>
                  </div>
                </div>
              </> : <div className="between-hands">
                {room.paused && <span className="paused-state">Auto-deal paused</span>}
                {room.phase === 'showdown' && me?.cards?.length > 0 && !room.history?.[0]?.reveals?.some((reveal: any) => reveal.name === me.name) && <button className="secondary reveal-cards" disabled={controlsBusy} onClick={() => void send('reveal_cards')}>Reveal my cards</button>}
                {room.phase === 'closed' ? <button className="primary" onClick={() => setPanel('ledger')}>Current Game Rankings <ArrowUpRight size={16} /></button> : room.phase === 'showdown' ? <div className="auto-deal-status" role="status">
                  {room.nextDealAt && <div className="next-hand-timer" role="timer" aria-label="Next hand countdown"><i style={{transform: `scaleX(${nextHandFraction})`}} /></div>}
                  {room.host && <button className="secondary pause-deal" disabled={controlsBusy} onClick={() => send('pause')} aria-label={room.paused ? 'Resume auto-deal' : 'Pause auto-deal'}>
                    {room.paused ? <Play size={16} /> : <Pause size={16} />}
                  </button>}
                </div> : (room.host || room.phase === 'lobby') ? <button className="primary" disabled={controlsBusy || effects.presentationBusy || readyPlayers < 2} onClick={() => send('deal')}>{room.phase === 'lobby' ? 'Deal first hand' : 'Deal next hand'} <ArrowUpRight size={17} /></button> : <button className="secondary" onClick={openReload}><Plus size={16} /> Load Chips</button>}
              </div>}
            </>}
            {enableReactions && <ChatDrawer key={`${room.code}:${room.createdAt}`} room={room} social={social} myTurn={Boolean(myTurn && live)} />}
          </div>

        </section>
      </div>

    </main>}

    {showSeatDialog && <dialog ref={seatDialog} className="modal confirmation-dialog seat-dialog" aria-labelledby="seat-dialog-title" aria-describedby="seat-dialog-description"
      onCancel={e => { e.preventDefault(); dismissSeatConfirmation(); }}
      onPointerDown={e => { seatBackdropPressed.current = isSeatBackdrop(e); }}
      onPointerCancel={() => { seatBackdropPressed.current = false; }}
      onClick={e => {
        if (seatBackdropPressed.current && isSeatBackdrop(e)) dismissSeatConfirmation();
        seatBackdropPressed.current = false;
      }}>
      {!resumeText && <button type="button" className="seat-dialog-close" aria-label="Close sit-out confirmation" onClick={dismissSeatConfirmation}><X size={20} aria-hidden="true" /></button>}
      <h2 id="seat-dialog-title">{resumeText ? "You've been sat out" : `Make ${forceTarget?.name} sit out?`}</h2>
      <p id="seat-dialog-description">{resumeText || 'They will not be dealt into the next hand until they resume playing.'}</p>
      {error && <p role="alert">{error}</p>}
      <div className="actions seat-dialog-actions">{resumeText ? <button className="primary" disabled={controlsBusy} onClick={async () => {
        if (await send('resume_playing')) setForceTarget(null);
      }}>Resume Playing</button> : <>
        <button type="button" className="secondary" onClick={dismissSeatConfirmation}>Cancel</button>
        <button className="primary" disabled={controlsBusy} onClick={async () => {
          if (await send('force_sit_out', { target: forceTarget?.id })) setForceTarget(null);
        }}>Sit Out</button>
      </>}</div>
    </dialog>}
    {room?.sitOutNotice && clock + offset.current < room.sitOutNotice.at + 3500 && <div className="toast" role="status">{room.sitOutNotice.message}</div>}
    {notice && <div className="toast" role="status">
      <CheckCircle2 size={18} />
      {notice}
    </div>}

    {panel && <div className={`modal-backdrop ${room && panel === 'info' ? 'table-sheet-backdrop' : ''}`} onClick={closeTablePanel}>
      <section role="dialog" aria-modal="true" aria-label={panel === 'fold-confirm' ? 'Confirm fold when checking is free' : panel === 'confirm' ? (confirm === 'stand_up' ? 'Confirm stand up' : 'Confirm terminate game') : panel === 'ledger' ? (finalRankings ? 'Final Game Rankings' : 'Current Game Rankings') : panel === 'info' ? 'Game Info' : 'Table controls'} className={`modal ${panel === 'menu' ? 'compact-menu' : ''} ${panel === 'confirm' || panel === 'fold-confirm' ? 'confirmation-dialog' : ''} ${panel === 'ledger' ? 'wide rankings-card' : room && panel === 'info' ? 'table-sheet' : ''}`} onClick={e => e.stopPropagation()}>
        <button className="modal-close icon-button" onClick={closeTablePanel} aria-label={finalRankings ? "Close and return to lobby" : "Close"}>
          <X size={20} />
        </button>

        {panel === 'install' && <>
          <h2>Install App</h2>
          <div className="instruction">
            <Smartphone size={24} />
            <div>
              <h3>iPhone / iPad</h3>
              <p>Open this site in Safari. Tap Share → Add to Home Screen → Add.</p>
            </div>
          </div>
          <div className="instruction">
            <Download size={24} />
            <div>
              <h3>Android</h3>
              <p>Open this site in Chrome. Tap the ⋮ menu → Add to Home screen or Install app.</p>
            </div>
          </div>
          <small>You’ll need an internet connection to play. Sign in with your name and PIN to recover your seat on any device.</small>
        </>}

        {panel === 'account' && <>
          <h2>
            {player?.name}
          </h2>
          <div className="menu-list">
            <button onClick={() => {
              setError('');
              setPanel('pin');
            }}>Change PIN</button>
            <button disabled={busy} onClick={logout}>Sign out</button>
            {room && <button onClick={exit}>Return to Lobby</button>}
          </div>
        </>}

        {panel === 'pin' && <PinSettings onChange={changePin} busy={busy} error={error} />}


        {panel === 'buyin' && <>
          <h2>Load Chips</h2>
          <p>
            {handActive && me?.inHand ? 'Choose your amount. Chips are added automatically after this hand.' : 'Choose how many chips to add.'} Up to {fmt(room.settings.maxBuyin)} chips per reload.
          </p>
          <label>Chips<input type="number" min={room.settings.bb} max={room.settings.maxBuyin} step={1} value={rebuy} onChange={e => setRebuy(Number(e.target.value))} /></label>
          <button className="primary full" disabled={controlsBusy || !Number.isInteger(rebuy) || rebuy < room.settings.bb || rebuy > room.settings.maxBuyin || room.requests.some((q: any) => q.id === room.me)} onClick={async () => {
            if (await send('rebuy', {
              amount: rebuy
            })) {
              setNotice(handActive && me?.inHand ? 'Reload queued for next hand' : 'Chips reloaded');
              setPanel('');
            }
          }}>{handActive && me?.inHand ? 'Load Chips After Hand' : 'Load Chips'} <Plus size={17} /></button>
          {room.requests.some((q: any) => q.id === room.me) && <p className="success">Your reload will be added automatically when this hand ends.</p>}
          {error && <p className="error">
            {error}
          </p>}
        </>}

        {panel === 'seat' && <>
          <h2>Load Chips</h2>
          <p>Seat {(selectedSeat ?? 0) + 1}{handActive ? ' · Join from the next hand' : ''}</p>
          <form onSubmit={async e => {
            e.preventDefault();
            if (selectedSeat === null) return;
            if (await send('join', {
              seat: selectedSeat,
              buyin: reentryBuyin || rebuy,
              name: player?.name || name || 'You'
            })) {
              setSelectedSeat(null);
              setPanel('');
            }
          }}>
            {reentryBuyin ? <p>Same-game buy-in <strong>{fmt(reentryBuyin)} chips</strong></p> : <label>Chips<input type="number" min={room.settings.bb * 2} max={room.settings.maxBuyin} step={1} required value={rebuy} onChange={e => setRebuy(Number(e.target.value))} /></label>}
            <button className="primary full" disabled={controlsBusy || selectedSeat === null || room.players.some((p: any) => !p.left && p.seat === selectedSeat) || room.terminationPending}>Load Chips</button>
          </form>
          {selectedSeat !== null && room.players.some((p: any) => !p.left && p.seat === selectedSeat) && <p role="status">That seat is taken. Close this dialog and choose another seat.</p>}
          {error && <p className="error" role="alert">
            {error}
          </p>}
        </>}

        {panel === 'menu' && <>
          <h2>Table Menu</h2>
          <label className="layout-setting">Button layout
            <select value={fourButtons ? 'four' : 'three'} onChange={event => {
              setFourButtons(event.target.value === 'four');
              localStorage.setItem(layoutKey, event.target.value);
            }}>
              <option value="three">3 buttons · Fold, Check/Call, Raise</option>
              <option value="four">4 buttons · Fold, Check, Call, Raise</option>
            </select>
          </label>
          {room.sessionEndsAt > clock + offset.current && !room.terminationPending && <div className="session-extensions" aria-label="Extend session">
            {[15, 30].map(minutes => <button key={minutes} disabled={controlsBusy} onClick={async () => {
              if (await send('extend_session', {minutes})) setPanel('');
            }}>Add {minutes} min</button>)}
          </div>}
          <div className="menu-list">
            {showTestTools && demo.current && <button onClick={previewRiverKing}>Preview River King</button>}
            {showTestTools && demo.current && <button onClick={previewAllIn}><Layers3 size={18} /> Preview hand equities</button>}
            {showTestTools && demo.current && live && <button onClick={previewRabbitHunt}>Preview Rabbit Hunt</button>}
            {seated && room.phase !== 'closed' && <>
              <button onClick={() => send('ready')} disabled={controlsBusy || Boolean(resumeMessage(me)) || me.pendingSeatAction === 'leave' || room.terminationPending}>
                {me.pendingSeatAction === 'sit_out' ? 'Cancel Sit Out' : me.away ? 'Sit In' : 'Sit Out'}
              </button>
            </>}
            {enableReactions && seated && room.phase !== 'closed' && <button disabled={controlsBusy || room.terminationPending} onClick={() => {
              if (me.pendingSeatAction === 'leave') void send('cancel_stand_up');
              else { setConfirm('stand_up'); setPanel('confirm'); }
            }}>{me.pendingSeatAction === 'leave' ? 'Cancel Stand Up' : 'Stand Up'}</button>}
            <button onClick={() => setPanel('history')}>Hand History</button>
            <button onClick={() => setPanel('info')}>Game Info</button>
            {showTestTools && demo.current && live && <button disabled={effects.presentationBusy} onClick={previewShowdown}>Preview showdown</button>}
            {room.phase !== 'closed' && <button className="danger" disabled={controlsBusy || room.terminationPending} onClick={() => { setConfirm('end'); setPanel('confirm'); }}>
              {room.terminationPending ? 'Termination Pending' : 'Terminate Game'}
            </button>}
            <button onClick={exit}>Return to Lobby</button>
          </div>
        </>}

        {panel === 'fold-confirm' && <div className="confirm">
          <h2>You can check for free</h2>
          <p>Fold anyway? Your turn timer continues while this is open.</p>
          <div className="confirm-actions">
            <button className="primary" disabled={controlsBusy || !foldConfirmationValid(foldDecision, room)} onClick={() => void confirmFreeAction('check')}>Check</button>
            <button className="secondary" disabled={controlsBusy || !foldConfirmationValid(foldDecision, room)} onClick={() => void confirmFreeAction('fold')}>Fold Anyway</button>
          </div>
        </div>}

        {panel === 'confirm' && <div className="confirm">
            <h2>{confirm === 'stand_up' ? 'Stand up?' : 'Terminate this game?'}</h2>
            <p>
              {confirm === 'stand_up' ? (!(me?.away && !me.inHand) && (handActive || room.phase === 'showdown' && !effects.settled) ? 'Stand up and cash out after this hand and payouts? Your seat stays reserved until then. Returning requires a new buy-in.' : 'Stand up, cash out your chips and release your seat? Returning requires a new buy-in.') : handActive ? 'End the game for everyone after this hand and payouts? All players’ remaining chips will be cashed out.' : room.phase === 'showdown' && !effects.settled ? 'End the game for everyone after payouts finish and cash out all remaining chips?' : 'End the game for everyone and cash out all remaining chips?'}
            </p>
            <div className="confirm-actions"><button className="secondary" disabled={busy} onClick={() => { setConfirm(''); setPanel('menu'); }}>Cancel</button>
            <button className="primary" disabled={controlsBusy || Boolean(room.terminationPending)} onClick={async () => {
              if (await send(confirm)) {
                setConfirm('');
                setPanel(openPanel => openPanel === 'confirm' ? '' : openPanel);
              }
            }}>{busy ? 'Processing…' : confirm === 'stand_up' ? 'Stand Up' : 'Terminate Game'}</button></div>
          {error && <p className="error" role="alert">{error}</p>}
          </div>}

        {panel === 'info' && <>
          <h2>Game Info</h2>
          <dl className="game-info-list">
            <div><dt>Current game</dt><dd>{room.game} · {gameName[room.game]}</dd></div>
            <div><dt>Blinds</dt><dd>{fmt(room.settings.sb)} / {fmt(room.settings.bb)}</dd></div>
            <div><dt>Selected games</dt><dd>{room.settings.games.join(' · ')}</dd></div>
            <div><dt>Rotation</dt><dd>Every {room.settings.rotation} hands</dd></div>
            <div><dt>Action time</dt><dd>{room.settings.timer} seconds</dd></div>
            <div><dt>Players</dt><dd>{visiblePlayers.length} / {room.settings.seats}</dd></div>
          </dl>
        </>}

        {panel === 'ledger' && <>
          <h2>{finalRankings ? 'Final Game Rankings' : 'Current Game Rankings'}</h2>
          <p>
            {room.phase === 'closed' ? 'Final balances. Payments happen outside the app.' : 'Live balances. Final settlement is calculated when the game ends.'}
          </p>
          <div className="ledger-scroll">
            <table>
              <thead>
                <tr>
                  <th>Player</th>
                  <th>Buy-ins</th>
                  <th>
                    {room.phase === 'closed' ? 'Cash-out' : 'Stack + out'}
                  </th>
                  <th>Net</th>
                </tr>
              </thead>
              <tbody>
                {[...room.players].sort((a: any, b: any) => b.net - a.net).map((p: any) => <tr key={p.id} className={p.id === room.me ? 'your-ranking' : undefined}>
                  <td>
                    {p.name}
                    {p.id === room.me && p.name !== 'You' ? ' · You' : ''}{p.left ? ' · standing' : ''}
                  </td>
                  <td>
                    {fmt(p.buyins)}
                  </td>
                  <td>
                    {fmt(p.stack + p.cashout)}
                  </td>
                  <td className={p.net >= 0 ? 'positive' : 'negative'}>
                    {p.net > 0 ? '+' : ''}
                    {fmt(p.net)}
                  </td>
                </tr>)}
              </tbody>
            </table>
          </div>
          {live && <small>Chips in the current pot are excluded from player stacks until the hand ends.</small>}
          {finalRankings && <button className="secondary full" onClick={() => {
            const lines = [['Player', 'Buy-ins', 'Stack', 'Cash-out', 'Net'], ...room.players.map((p: any) => [p.name, p.buyins, p.stack, p.cashout, p.net])];
            const csv = lines.map(row => row.map((v: any) => `"${String(v).replaceAll('"', '""')}"`).join(',')).join('\n'),
              url = URL.createObjectURL(new Blob([csv], {
                type: 'text/csv'
              })),
              a = document.createElement('a');
            a.href = url;
            a.download = `dunzo-club-${room.code}.csv`;
            a.click();
            URL.revokeObjectURL(url);
          }}><Download size={16} /> Export Rankings CSV</button>}
        </>}

        {panel === 'history' && <>
          <h2>Hand History</h2>
          {room.history.length === 0 ? <p>No completed hands.</p> : <div className="history-list">
            {room.history.map((h: any) => <details key={h.number}>
              <summary>
                <span>#{h.number} <b>
                  {h.game}
                </b></span>
                <span>{fmt(h.pot)} pot <ChevronRight size={14} /></span>
              </summary>
              <div className="history-body">
                <div className="history-run-boards">
                  {(h.boards?.length ? h.boards : [h.board]).map((board: number[], run: number) => <div className="board-cards" key={run}>
                    {h.runCount === 2 && <small>Run {run + 1}</small>}
                    {board.map((c: number, i: number) => <Card community key={i} value={c} small />)}
                  </div>)}
                </div>
                {h.result.map((w: any) => <p key={w.id}>{w.name} +{fmt(w.wonAmount ?? w.amount)} · {h.runCount === 2 && w.runHands?.length > 0 ? w.runHands.map((rh: any) => `Run ${rh.run}: ${rh.description} (+${fmt(rh.wonAmount)})`).join(' · ') : w.description || w.hand}{w.returnedAmount > 0 ? ` · ${fmt(w.returnedAmount)} returned` : ''}</p>)}
                {h.showdown.map((p: any) => <div className="history-hole" key={p.name}>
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
            </details>)}
          </div>}
        </>}

      </section>
    </div>}

  </div>;
}

