import { commandEnvelope, usesBettingDecision, parseCommand, PROTOCOL_VERSION } from '../protocol/poker.mjs';
type Snapshot = { code: string; version: number; handStartedAt?: number } & Record<string, any>;
export type Connection = 'connecting' | 'connected' | 'reconnecting' | 'offline';
type TableState = { lobby: any; room: Snapshot | null };
const RATE_LIMIT_RETRY_MS = 5000;
const BET_HTTP_FALLBACK_MS = 250;
const STATE_STALE_MS = 6000;
const STATE_AUDIT_MS = 12000;
const RESYNC_HTTP_DELAY_MS = 500;
export class PokerClient {
  private socket?: WebSocket;
  private replies = new Map<string, { resolve: (value: Snapshot) => void; reject: (error: any) => void }>();
  private delivery?: Promise<Snapshot>;
  private resumeBetSocket?: () => void;
  private changed?: (accepted?: Snapshot) => void;
  private roomCode = '';
  private retryAfter = 0;
  private socketAckMs: number | undefined;
  private readonly measureClient = typeof location !== 'undefined' &&
    (location.hostname?.startsWith('dunzo-club-staging.') || Math.random() < .02);
  private perfCounts = new Map<string, number>();
  constructor(private playerId: string) { }
  private finishTiming(name: 'http_snapshot' | 'http_command' | 'socket_ack' | 'socket_parse' | 'state_dispatch', start: number) {
    if (!this.measureClient || typeof performance.measure !== 'function') return;
    try {
      const id = 'dunzo:' + name;
      const count = (this.perfCounts.get(id) || 0) + 1;
      if (count >= 32) performance.clearMeasures(id);
      this.perfCounts.set(id, count >= 32 ? 1 : count);
      performance.measure(id, {start, end:performance.now()});
    } catch { /* Browser timing support never gates a live action. */ }
  }
  static async auth(path: string, body?: Record<string, unknown>) {
    const response = await fetch(`/api/${path}`, {
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(8000)
    });
    const result = await response.json() as any;
    if (!response.ok) throw Object.assign(new Error(result.error || 'Could not reach the server'), { status: response.status });
    return result;
  }
  private async request(input?: Record<string, any>, code?: string, presence = false) {
    const started = performance.now();
    const response = await fetch(input ? '/api/poker' : `/api/poker?code=${encodeURIComponent(code || '')}`, {
      method: input ? 'POST' : 'GET',
      headers: { 'X-Poker-View': 'compact', ...(input && { 'Content-Type': 'application/json' }), ...(presence && { 'X-Poker-Presence': 'poll' }) },
      ...(input && { body: JSON.stringify(input) }), signal: AbortSignal.timeout(4000)
    });
    const data = await response.json() as Snapshot & { error?: string; snapshot?: Snapshot };
    this.finishTiming(input ? 'http_command' : 'http_snapshot',started);
    if (!response.ok) throw Object.assign(new Error(data.error || 'Could not reach the table'), { status: response.status, snapshot: data.snapshot });
    return data;
  }
  snapshot(code: string) { this.roomCode = code; return this.request(undefined, code); }
  private get pendingKey() { return `dunzo-club-command:${this.playerId}`; }
  private pendingCommand() {
    const stored = localStorage.getItem(this.pendingKey);
    if (stored === null) return null;
    try {
      const input = JSON.parse(stored);
      // The coordinator supplies the authenticated name before parsing these commands.
      parseCommand(input?.type === 'create' || input?.type === 'join' ? { ...input, name: 'Player' } : input);
      return input;
    } catch {
      if (localStorage.getItem(this.pendingKey) === stored) localStorage.removeItem(this.pendingKey);
      return null;
    }
  }
  hasPending() { return Boolean(this.pendingCommand()); }
  private forgetCommand(commandId: string) {
    if (this.pendingCommand()?.commandId === commandId) localStorage.removeItem(this.pendingKey);
  }
  private clearSupersededBet(room: Snapshot | null) {
    if (!room || this.delivery) return false;
    const input = this.pendingCommand();
    if (!input || !usesBettingDecision(input.type) ||
        input.code !== room.code || !Number.isSafeInteger(input.version) || room.version <= input.version) return false;
    if (input.decision && input.handId === room.handStartedAt && input.decision === room.bettingDecision) return false;
    localStorage.removeItem(this.pendingKey);
    this.retryAfter = 0;
    return true;
  }
  async retryPending() {
    if (this.delivery) return this.delivery;
    if (Date.now() < this.retryAfter) throw new Error('The table is rate limiting requests. Retrying shortly.');
    const input = this.pendingCommand();
    return input ? this.deliver(input) : null;
  }
  async send(input: Record<string, any>, room?: Snapshot) {
    if (this.hasPending()) throw new Error('Restoring your connection… Your previous action is being checked automatically.');
    const envelope = commandEnvelope(input, room);
    this.roomCode = input.code || this.roomCode;
    localStorage.setItem(this.pendingKey, JSON.stringify(envelope));
    return this.deliver(envelope);
  }
  private socketRequest(input: Record<string, any>): Promise<Snapshot> {
    if (this.socket?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Live connection unavailable'));
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const perfStarted = performance.now();
      const timer = setTimeout(() => { this.replies.delete(input.commandId); reject(new Error('Live reply timed out')); }, 4000);
      this.replies.set(input.commandId, {
        resolve: value => {
          clearTimeout(timer);
          const elapsed = Math.max(0, Date.now() - started);
          this.finishTiming('socket_ack',perfStarted);
          this.socketAckMs = this.socketAckMs == null ? elapsed : this.socketAckMs * .75 + elapsed * .25;
          resolve(value);
        },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      try { this.socket!.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'command', input })); }
      catch (error) { this.replies.get(input.commandId)?.reject(error); this.replies.delete(input.commandId); }
    });
  }
  private async deliverBet(input: Record<string, any>): Promise<Snapshot> {
    // Keep listening to the socket while starting HTTP if its reply is slow.
    // Both transports share the same durable receipt and command ID.
    let startHttp!: () => void;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let httpFailed = false;
    let socketError: unknown;
    let attemptedSocket: WebSocket | undefined;
    let socketInFlight = false;
    let socketFailed!: (error: unknown) => void;
    const http = new Promise<Snapshot>((resolve, reject) => {
      startHttp = () => {
        clearTimeout(fallback);
        startHttp = () => {};
        this.request(input).then(resolve, error => {
          httpFailed = true;
          if (!socketInFlight) socketFailed(socketError ?? error);
          reject(error);
        });
      };
    });
    const socket = new Promise<Snapshot>((resolve, reject) => {
      socketFailed = reject;
      this.resumeBetSocket = () => {
        const available = this.socket;
        if (socketInFlight || available?.readyState !== WebSocket.OPEN || available === attemptedSocket) return;
        attemptedSocket = available;
        socketInFlight = true;
        this.socketRequest(input).then(resolve, error => {
          socketInFlight = false;
          socketError = error;
          if (httpFailed || (error.status === 409 && error.snapshot)) reject(error);
          else startHttp();
        });
      };
    });
    if (this.socket?.readyState === WebSocket.OPEN) {
      const hedgeDelay = Math.max(BET_HTTP_FALLBACK_MS, Math.min(750, Math.ceil((this.socketAckMs ?? 0) * 2)));
      fallback = setTimeout(() => startHttp(), hedgeDelay);
      this.resumeBetSocket?.();
    } else startHttp();
    const result = (attempt: Promise<Snapshot>) => attempt.then(
      snapshot => ({ snapshot }),
      error => {
        if (error.snapshot && error.status === 409) return { error };
        throw error;
      }
    );
    try {
      const reply = await Promise.any([result(socket), result(http)]);
      if ('error' in reply) throw reply.error;
      return reply.snapshot;
    } catch (error) {
      if (!(error instanceof AggregateError)) throw error;
      throw error.errors.find(e => e.status && e.status < 500) ?? error.errors[0];
    } finally {
      clearTimeout(fallback);
      this.resumeBetSocket = undefined;
    }
  }
  private deliver(input: Record<string, any>): Promise<Snapshot> {
    if (this.delivery) return this.delivery;
    let accepted: Snapshot | undefined;
    const work = async () => {
      try {
        let result: Snapshot;
        if (input.decision) {
          result = await this.deliverBet(input);
        } else {
          try { result = await this.request(input); }
          catch (error: any) {
            if (error.status && error.status < 500) throw error;
            result = await this.socketRequest(input);
          }
        }
        this.forgetCommand(input.commandId);
        accepted = result;
        return result;
      } catch (error: any) {
        if (error.status === 409) accepted = error.snapshot;
        if (error.status === 429) this.retryAfter = Date.now() + RATE_LIMIT_RETRY_MS;
        else if (error.status && error.status < 500 && error.status !== 401) this.forgetCommand(input.commandId);
        if (!error.status || error.status >= 500) throw new Error('Reconnecting… Your action will be checked automatically.');
        throw error;
      }
    };
    this.delivery = Promise.resolve().then(work).finally(() => { this.delivery = undefined; this.changed?.(accepted); });
    return this.delivery;
  }
  connect(update: (state: TableState) => void, status: (state: Connection) => void, expired: () => void,
    reaction?: (event: any, serverTime: number) => void, social?: (entry: any) => void,
    recovered?: (message: string) => void, liveSocket?: (healthy: boolean) => void) {
    let stopped = false, retry: ReturnType<typeof setTimeout> | undefined, attempts = 0;
    let resyncTimer: ReturnType<typeof setTimeout> | undefined, lastResume = -Infinity;
    let socketReady = false;
    const setSocketReady = (healthy: boolean) => {
      if (socketReady !== healthy) { socketReady = healthy; liveSocket?.(healthy); }
    };
    const clearResync = () => { clearTimeout(resyncTimer); resyncTimer = undefined; };
    let lastContact = 0, lastStateAt = 0, lastHttpSnapshot = 0, lastPoll = 0, polling = false, recovering = false, dialing = false, authChecking = false;
    let lastLobby: any = { activeGame: null }, latestRoom: Snapshot | null = null, waitingForCommand = false;
    const publish = (state: TableState) => {
      if (stopped) return;
      lastLobby = state.lobby;
      if (state.room) {
        this.roomCode = state.room.code;
        if (latestRoom?.code !== state.room.code || state.room.version >= latestRoom.version) {
          latestRoom = state.room;
          lastStateAt = Date.now();
        } else state = { ...state, room: latestRoom };
      }
      const dispatch = performance.now();
      update(state);
      this.finishTiming('state_dispatch',dispatch);
      if (this.clearSupersededBet(latestRoom)) recovered?.('Table updated. Check the current action before playing.');
      waitingForCommand = this.hasPending();
      status(waitingForCommand ? 'reconnecting' : 'connected');
    };
    const unavailable = () => {
      waitingForCommand = this.hasPending();
      status(!navigator.onLine ? 'offline' : !waitingForCommand && lastHttpSnapshot && Date.now() - lastHttpSnapshot < 6000 ? 'connected' : 'reconnecting');
    };
    const checkSession = async () => {
      if (authChecking || stopped) return;
      authChecking = true;
      try { const session = await PokerClient.auth('session'); if (!stopped && !session.player) expired(); }
      catch { /* Network failure is never proof that a session expired. */ }
      finally { authChecking = false; }
    };
    const recover = async () => {
      if (stopped || recovering || this.delivery || !this.hasPending()) return;
      if (this.clearSupersededBet(latestRoom)) {
        recovered?.('Table updated. Check the current action before playing.');
        refresh();
        return;
      }
      if (Date.now() < this.retryAfter) return;
      recovering = true;
      unavailable();
      try {
        const result = await this.retryPending();
        if (stopped) return;
        if (result) publish({ lobby: lastLobby, room: result });
        recovered?.('Connection restored. Your previous action was confirmed.');
      } catch (error: any) {
        if (stopped) return;
        if (error.status === 401) void checkSession();
        // A stale version/hand is a definitive rejection: unblock the next turn.
        if (!this.hasPending()) {
          recovered?.(error.status === 403 ? 'Table access changed. Review the latest state.' : 'Back at the table. Your previous action was not applied.');
          refresh();
        }
      } finally {
        recovering = false;
        if (!stopped && !this.hasPending()) { lastPoll = 0; void poll(); }
      }
    };
    const dial = () => {
      if (stopped || dialing || !navigator.onLine || this.socket?.readyState === WebSocket.OPEN) return;
      dialing = true;
      unavailable();
      const url = new URL('/api/poker/socket', location.href);
      url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('view', 'compact');
      // The socket authenticates its own cookie; an HTTP outage must not gate it.
      const socket = new WebSocket(url);
      this.socket = socket;
      const openedAt = Date.now();
      const opening = setTimeout(() => socket.close(), 6000);
      socket.onmessage = event => {
        if (stopped || this.socket !== socket) return;
        try {
          const parse = performance.now();
          const message = JSON.parse(event.data);
          if (message.type === 'state') this.finishTiming('socket_parse',parse);
          if (message.protocol !== PROTOCOL_VERSION) { socket.close(); return; }
          clearTimeout(opening);
          lastContact = Date.now();
          if (message.type === 'command_result') {
            const reply = this.replies.get(message.commandId);
            this.replies.delete(message.commandId);
            if (message.error) reply?.reject(Object.assign(new Error(message.error), { status: message.status, snapshot: message.snapshot }));
            else reply?.resolve(message.snapshot);
          } else if (message.type === 'state' && (!message.room || Number.isSafeInteger(message.room.version))) {
            const fresh = !this.roomCode || message.room?.code === this.roomCode &&
              (!latestRoom || latestRoom.code !== message.room.code || message.room.version >= latestRoom.version);
            if (fresh) { clearResync(); setSocketReady(navigator.onLine); }
            publish(message);
            this.resumeBetSocket?.();
          }
          else if (message.type === 'social') social?.(message.entry);
          else if (message.type === 'reaction') reaction?.(message.event, message.serverTime);
          void recover();
        } catch { socket.close(); }
      };
      socket.onclose = event => {
        clearTimeout(opening);
        if (this.socket !== socket) return;
        this.socket = undefined; dialing = false;
        setSocketReady(false);
        clearResync();
        for (const reply of this.replies.values()) reply.reject(new Error('Live connection interrupted'));
        this.replies.clear();
        if (stopped) return;
        unavailable();
        if (event.code === 1008) void checkSession();
        if (Date.now() - openedAt >= 15000) attempts = 0;
        retry = setTimeout(() => { retry = undefined; dial(); },
          Math.min(10000, 500 * 2 ** Math.min(attempts++, 5)) + Math.random() * 250);
        void poll();
      };
      socket.onerror = () => socket.close();
    };
    const poll = async () => {
      if (stopped || polling || !navigator.onLine || Date.now() - lastPoll < 2500) return;
      polling = true; lastPoll = Date.now();
      try {
        // Recover a known table first: a slow lobby must not delay an active turn.
        const knownCode = this.roomCode;
        if (knownCode) {
          const room = await this.request(undefined, knownCode, true);
          if (stopped || this.roomCode !== knownCode) return;
          lastHttpSnapshot = Date.now();
          publish({ lobby: lastLobby, room });
          void recover();
          // An open known table doesn't need a duplicate lobby read or render.
          if (lastLobby.activeGame?.code === knownCode && room.phase !== 'closed') return;
        }
        const lobby = await PokerClient.auth('lobby');
        if (stopped) return;
        const code = this.roomCode || lobby.activeGame?.code;
        const room = code ? code === knownCode ? latestRoom : await this.request(undefined, code, true) : null;
        if (stopped) return;
        lastHttpSnapshot = Date.now();
        publish({ lobby, room });
        void recover();
      } catch (error: any) { if (error.status === 401) void checkSession(); }
      finally { polling = false; }
    };
    const heartbeat = () => {
      if (stopped) return;
      if (!navigator.onLine) { setSocketReady(false); status('offline'); return; }
      if (this.socket?.readyState === WebSocket.OPEN) {
        if (lastContact && Date.now() - lastContact > 10000) { unavailable(); this.socket.close(); }
        else this.socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'ping' }));
      } else if (!dialing && retry === undefined) { dial(); }
      // Pong/chat traffic proves transport health, not that the table is current.
      // Audit active tables independently, even while the socket keeps talking.
      const active = latestRoom && ['preflop', 'flop', 'turn', 'river', 'runout_vote', 'showdown'].includes(latestRoom.phase);
      const staleState = active && Date.now() - lastStateAt >= STATE_STALE_MS;
      const auditDue = active && Date.now() - lastHttpSnapshot >= STATE_AUDIT_MS;
      if (resyncTimer === undefined && (!lastContact || Date.now() - lastContact > 6000 || staleState || auditDue || this.hasPending())) void poll();
      void recover();
    };
    const refresh = () => {
      if (stopped || resyncTimer !== undefined || polling || !navigator.onLine) return;
      lastPoll = 0;
      if (this.socket?.readyState === WebSocket.OPEN) {
        resyncTimer = setTimeout(() => { resyncTimer = undefined; void poll(); }, RESYNC_HTTP_DELAY_MS);
        try { this.socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'resync' })); }
        catch { clearResync(); this.socket?.close(); }
      } else void poll();
    };
    const resume = () => {
      if (document.hidden || !navigator.onLine || Date.now() - lastResume < 250) return;
      lastResume = Date.now();
      refresh();
      if (this.socket?.readyState !== WebSocket.OPEN && !dialing && retry === undefined) dial();
    };
    this.changed = accepted => {
      if (stopped) return;
      if (this.hasPending()) unavailable();
      else if (accepted) publish({ lobby: lastLobby, room: accepted });
      else if (waitingForCommand) refresh();
    };
    const timer = setInterval(heartbeat, 3000);
    window.addEventListener('online', resume); window.addEventListener('offline', heartbeat);
    document.addEventListener('visibilitychange', resume);
    dial();
    return () => {
      stopped = true; this.changed = undefined;
      setSocketReady(false);
      clearTimeout(retry); clearResync(); clearInterval(timer); this.socket?.close();
      for (const reply of this.replies.values()) reply.reject(new Error('Connection stopped'));
      this.replies.clear();
      window.removeEventListener('online', resume); window.removeEventListener('offline', heartbeat);
      document.removeEventListener('visibilitychange', resume);
    };
  }
}
