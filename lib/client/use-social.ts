'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PokerClient, type Connection } from './poker-client';
export type SocialEntry = {
  code: string; id: string; sequence: number; kind: 'message' | 'reaction'; at: number;
  own?: boolean; text?: string; reaction?: string; sender: { key: string; name: string; seat: number | null };
  to?: { name: string; seat: number };
};
export type SocialRoom = {
  code: string; createdAt?: number; phase: string; me: string;
  players: { id: string; name: string; seat: number; left?: boolean }[];
  settings: { seats: number };
};
type ChatRequest = { code: string; requestId: string; text: string };
type ChatPage = { entries: SocialEntry[]; nextCursor: string | null; nextAfter?: string | null; serverTime?: number };
const GAP_DEBOUNCE_MS = 350;
const NEXT_BACKFILL_MS = 1500;
const MAX_BACKFILL_PAGES = 2;
const HEALTHY_AUDIT_MS = 60000;
const deliveryUnknown = (error: unknown) => {
  const status = (error as { status?: number } | null)?.status;
  return !status || status === 408 || status >= 500;
};

export function useSocial(room: SocialRoom | null, practice: boolean, connection: Connection, enabled: boolean, socketHealthy = connection === 'connected') {
  const [entries, setEntries] = useState<SocialEntry[]>([]);
  const [bubbles, setBubbles] = useState<SocialEntry[]>([]);
  const [open, setOpenState] = useState(false);
  const [draft, setDraft] = useState('');
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFocus, setHistoryFocus] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [sending, setSending] = useState(false);
  const [readError, setReadError] = useState('');
  const [sendError, setSendError] = useState('');
  const [unread, setUnread] = useState(0);
  const active = useRef(room);
  const seen = useRef(new Set<string>());
  const inFlight = useRef<string | null>(null);
  const latestLoad = useRef<Promise<void> | null>(null);
  const olderLoad = useRef<Promise<void> | null>(null);
  // Count only contiguous data as synchronized. A newer live event is not proof
  // that the missing messages before it reached this device.
  const syncedThrough = useRef<number | null>(null);
  const outstanding = useRef(new Set<number>());
  const moreFromServer = useRef(false);
  const recoveryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoverGap = useRef<(delay: number) => void>(() => {});
  const historyVisible = useRef(false);
  const epoch = `${room?.code || ''}:${room?.createdAt || ''}:${room?.me || ''}`;
  const generation = useRef(0);
  const local = useRef(practice);
  useLayoutEffect(() => { active.current = room; local.current = practice; }, [room, practice]);
  const retry = useRef<ChatRequest | null>(null);
  const storedRequestKey = `dunzo-chat-pending:${epoch}`;
  const storeRequest = (request: ChatRequest, clear = false) => {
    try {
      if (!clear) sessionStorage.setItem(storedRequestKey, JSON.stringify(request));
      else if (JSON.parse(sessionStorage.getItem(storedRequestKey) || 'null')?.requestId === request.requestId) sessionStorage.removeItem(storedRequestKey);
    } catch { /* In-memory retries remain available if storage is blocked. */ }
  };
  const merge = useCallback((incoming: SocialEntry[]) => {
    if (!incoming.length) return;
    setEntries(previous => [...new Map([...previous, ...incoming].map(e => [e.sequence, e])).values()].sort((a, b) => a.sequence - b.sequence));
  }, []);
  const advanceWatermark = useCallback(() => {
    let through = syncedThrough.current;
    if (through == null) return;
    while (outstanding.current.delete(through + 1)) through++;
    syncedThrough.current = through;
    if (outstanding.current.size === 0 && !moreFromServer.current && recoveryTimer.current !== null) {
      clearTimeout(recoveryTimer.current);
      recoveryTimer.current = null;
    }
  }, []);
  const receive = useCallback((entry: SocialEntry, showBubble = true, notify = true, fromHistory = false) => {
    const current = active.current;
    if (!enabled || !current || entry.code !== current.code || seen.current.has(entry.id)) return;
    seen.current.add(entry.id);
    if (!local.current && !fromHistory && (syncedThrough.current === null || entry.sequence > syncedThrough.current)) {
      outstanding.current.add(entry.sequence);
      advanceWatermark();
      if (syncedThrough.current !== null && outstanding.current.size) recoverGap.current(GAP_DEBOUNCE_MS);
    }
    if (!fromHistory) merge([entry]);
    if (entry.kind !== 'message') return;
    if (notify && !entry.own && !historyVisible.current) setUnread(count => count + 1);
    if (showBubble && !document.hidden) {
      setBubbles(previous => [...previous.filter(e => e.sender.key !== entry.sender.key), { ...entry, at: Date.now() }].slice(-8));
    }
  }, [advanceWatermark, enabled, merge]);

  const load = useCallback((before?: string) => {
    const current = active.current;
    if (!enabled || !current || local.current || !navigator.onLine) return Promise.resolve();
    const started = generation.current;
    const pending = before ? olderLoad : latestLoad;
    if (pending.current) return pending.current;
    if (!before && recoveryTimer.current !== null) {
      clearTimeout(recoveryTimer.current);
      recoveryTimer.current = null;
    }
    if (before || syncedThrough.current === null) setLoading(true);
    const query = (key?: 'before' | 'after', marker?: string): Promise<ChatPage> => PokerClient.auth(
      `chat?code=${encodeURIComponent(current.code)}${key && marker ? `&${key}=${encodeURIComponent(marker)}` : ''}`
    );
    const task = (async () => {
      let continueLater = false;
      try {
        const watermark = syncedThrough.current;
        if (before || watermark === null) {
          const page = await query(before ? 'before' : undefined, before);
          if (started !== generation.current) return;
          setCursor(page.nextCursor);
          for (const entry of page.entries) seen.current.add(entry.id);
          merge(page.entries);
          if (!before) {
            // First visit loads recent history without claiming older items unread.
            const initialThrough = page.entries.at(-1)?.sequence ?? 0;
            syncedThrough.current = initialThrough;
            for (const seq of outstanding.current) if (seq <= initialThrough) outstanding.current.delete(seq);
            advanceWatermark();
            continueLater = outstanding.current.size > 0;
          }
        } else {
          for (let index = 0; index < MAX_BACKFILL_PAGES; index++) {
            const from = syncedThrough.current ?? watermark;
            const page: ChatPage = await query('after', String(from));
            if (started !== generation.current) return;
            for (const entry of page.entries) {
              if (entry.sequence > from) {
                outstanding.current.add(entry.sequence);
                receive(entry, typeof page.serverTime === 'number' && page.serverTime - entry.at < 15000, true, true);
              }
            }
            merge(page.entries);
            moreFromServer.current = page.nextAfter != null;
            advanceWatermark();
            // The ordered API returns only entries after the cursor. If an older
            // deployment ignores after, don't loop through repeated entries.
            continueLater = (syncedThrough.current ?? from) > from &&
              (page.nextAfter != null || outstanding.current.size > 0);
            if (!continueLater || page.nextAfter == null) break;
          }
        }
        setReadError('');
      } catch (e) {
        continueLater = false;
        if (started === generation.current) setReadError((e as Error).message);
      } finally {
        if (continueLater && started === generation.current) recoverGap.current(NEXT_BACKFILL_MS);
      }
    })().finally(() => {
      if (pending.current !== task) return;
      pending.current = null;
      if (started === generation.current && !latestLoad.current && !olderLoad.current) setLoading(false);
    });
    pending.current = task;
    return task;
  }, [advanceWatermark, enabled, merge, receive]);
  const refresh = useCallback(() => load(), [load]);
  useLayoutEffect(() => {
    recoverGap.current = delay => {
      if (recoveryTimer.current !== null || local.current) return;
      recoveryTimer.current = setTimeout(() => {
        recoveryTimer.current = null;
        if (!document.hidden && navigator.onLine) void refresh();
      }, delay);
    };
    return () => {
      if (recoveryTimer.current !== null) clearTimeout(recoveryTimer.current);
      recoveryTimer.current = null;
    };
  }, [epoch, refresh]);
  const setOpen = useCallback((value: boolean) => {
    setOpenState(value);
    historyVisible.current = value;
    if (value) {
      setHistoryOpen(false);
      setHistoryFocus(null);
      setUnread(0);
      void refresh();
    }
  }, [refresh]);
  useLayoutEffect(() => {
    generation.current++;
    setEntries([]); setDraft(''); historyVisible.current = false; setHistoryOpen(false); setHistoryFocus(null);
    setSending(false); inFlight.current = null; syncedThrough.current = null; latestLoad.current = null; olderLoad.current = null;
    setBubbles([]); setOpen(false); setCursor(null); setLoading(false); setReadError(''); setSendError(''); setUnread(0);
    seen.current.clear(); outstanding.current.clear(); moreFromServer.current = false; retry.current = null;
    if (room?.code && !practice) {
      try {
        const saved = JSON.parse(sessionStorage.getItem(storedRequestKey) || 'null') as ChatRequest | null;
        if (saved?.code === room.code && typeof saved.text === 'string' && typeof saved.requestId === 'string') {
          retry.current = saved;
          setDraft(saved.text);
          setSendError('Delivery unconfirmed. Retry to check the previous send.');
        }
      } catch { /* A malformed or inaccessible saved draft is ignored. */ }
    }
  }, [epoch, setOpen]);
  useEffect(() => { if (!document.hidden) void refresh(); }, [epoch, refresh]);
  useEffect(() => {
    // The table's connected/recovering state also changes while sending bets.
    // Only actual socket recovery should kick chat catch-up.
    if (socketHealthy && !document.hidden) void refresh();
  }, [socketHealthy, refresh]);
  useEffect(() => {
    if (room?.phase === 'closed' && !document.hidden) void refresh();
  }, [room?.phase, refresh]);
  const hasRoom = Boolean(room?.code), closedRoom = room?.phase === 'closed', inspectingChat = open || historyOpen;
  useEffect(() => {
    if (!enabled || practice || !hasRoom || closedRoom && !inspectingChat) return;
    const sync = () => { if (!document.hidden && navigator.onLine) void refresh(); };
    // Push is normal. A spaced forward-only audit repairs a final lost push;
    // only genuinely disconnected visible devices use the quicker fallback.
    const frequency = socketHealthy ? HEALTHY_AUDIT_MS + Math.round(Math.random() * 15000)
      : (inspectingChat ? 8000 : 15000) + Math.round(Math.random() * 2500);
    const timer = closedRoom ? null : setInterval(sync, frequency);
    window.addEventListener('online', sync);
    document.addEventListener('visibilitychange', sync);
    return () => {
      if (timer !== null) clearInterval(timer);
      window.removeEventListener('online', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, [enabled, practice, hasRoom, closedRoom, inspectingChat, socketHealthy, refresh]);
  const hasBubbles = bubbles.length > 0;
  useEffect(() => {
    if (!hasBubbles) return;
    const timer = setInterval(() => setBubbles(previous => {
      const activeBubbles = previous.filter(e => Date.now() - e.at < 5000);
      return activeBubbles.length === previous.length ? previous : activeBubbles;
    }), 500);
    const hide = () => { if (document.hidden) setBubbles(previous => previous.length ? [] : previous); };
    document.addEventListener('visibilitychange', hide);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', hide); };
  }, [hasBubbles]);
  function practiceEntry(data: Partial<SocialEntry>) {
    const current = active.current;
    if (!current) return;
    const me = current.players.find((p) => p.id === current.me);
    receive({ code: current.code, id: crypto.randomUUID(), sequence: Date.now(), at: Date.now(),
      kind: 'message', own: true, sender: { key: current.me, name: me?.name || 'You', seat: me && !me.left ? me.seat : null }, ...data });
  }
  async function send(text: string) {
    const current = active.current;
    if (!current || !enabled || current.phase === 'closed' || inFlight.current || !text.trim()) return false;
    const started = generation.current;
    const request = retry.current?.text === text.trim() ? retry.current
      : { code: current.code, requestId: crypto.randomUUID(), text: text.trim() };
    retry.current = request;
    inFlight.current = request.requestId;
    if (!practice) storeRequest(request);
    setSending(true); setSendError('');
    try {
      if (practice) practiceEntry({ text: request.text });
      else {
        let result;
        try { result = await PokerClient.auth('chat', request); }
        catch (e) {
          if (!deliveryUnknown(e) || !navigator.onLine || started !== generation.current) throw e;
          // The first response may have been lost after the write committed.
          result = await PokerClient.auth('chat', request);
        }
        if (!result?.entry) throw new Error('Chat confirmation unavailable');
        if (started === generation.current) receive(result.entry, !result.replayed, false);
        storeRequest(request, true);
      }
      if (retry.current?.requestId === request.requestId) retry.current = null;
      return started === generation.current;
    } catch (e) {
      const error = e as Error;
      if (!deliveryUnknown(error)) storeRequest(request, true);
      if (started === generation.current) setSendError(deliveryUnknown(error)
        ? 'Delivery unconfirmed. Retry to check the previous send.'
        : error.message);
      return false;
    } finally {
      if (inFlight.current === request.requestId) inFlight.current = null;
      if (started === generation.current) setSending(false);
    }
  }
  function openHistory(id: string | null = null) {
    setOpenState(active.current?.phase !== 'closed');
    setHistoryFocus(id); historyVisible.current = true; setHistoryOpen(true); setUnread(0);
    void refresh();
  }
  function closeHistory() {
    historyVisible.current = false;
    setHistoryOpen(false);
  }
  return { entries, bubbles, open, setOpen, draft, setDraft, historyOpen, closeHistory, historyFocus, openHistory,
    cursor, loading, sending, readError, sendError, unread, receive, send, refresh,
    loadMore: () => cursor ? load(cursor) : Promise.resolve(), practiceEntry };
}
