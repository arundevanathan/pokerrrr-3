import { sampleClubAccounting } from '../lib/club-accounting-sample.mjs';
import { clubAccounting } from './club-accounting.mjs';
import { resetStagingHistory } from '../lib/staging-history.mjs';
import { historyPlayerKey, historyViewerKey } from '../lib/game-history.mjs';
import { DurableObject } from 'cloudflare:workers';
import { TableService, TableError, nextDeadline, scheduleAlarm } from './table-service.mjs';
import { PlayerAuth, sessionCookie } from './player-auth.mjs';
import { PROTOCOL_VERSION } from '../lib/protocol/poker.mjs';
import { SocialService } from './social-service.mjs';
import { presenceView } from '../lib/presence.mjs';
import { reactionsEnabled, RIVER_KING_SPLASH_DELAY_MS } from '../lib/reactions.mjs';
import { compactRoomHistory, view } from '../lib/poker.mjs';
type Peer = {
  playerId: string;
  cookie: string;
  compact?: boolean;
  lastSeenAt?: number;
};
export type HandExportPreparation =
  | {ok:true; viewer:string; format:'csv' | 'pokerstars'; archives:unknown[]}
  | {ok:false; status:number; error:string; code?:string};

const json = (data: unknown, status = 200, headers = {}) => Response.json(data, {
  status,
  headers: {
    'Cache-Control': 'no-store, private',
    Vary: 'Cookie, Authorization',
    ...headers
  }
});
export class ClubTable extends DurableObject<Cloudflare.Env> {
  private service: TableService;
  private auth: PlayerAuth;
  private social: SocialService;
  private queue: Promise<unknown> = Promise.resolve();
  private queueDepth = 0;
  private pendingBodies = new Map<string, number>();
  private rates = new Map<string, {
    count: number;
    until: number;
  }>();
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    this.service = new TableService(ctx.storage);
    this.social = new SocialService(ctx.storage);
    this.auth = new PlayerAuth(ctx.storage.sql, work => ctx.storage.transactionSync(work));
    if (env.APP_ENV === 'staging') {
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS history_examples (id TEXT PRIMARY KEY, record TEXT NOT NULL)');
      ctx.storage.sql.exec('CREATE TABLE IF NOT EXISTS staging_history_resets (id TEXT PRIMARY KEY, requested_at INTEGER NOT NULL, completed_at INTEGER, removed_games INTEGER, seeded_games INTEGER)');
    }
  }

  // Serialize fetches, alarms and socket callbacks across asynchronous awaits.
  private serial<T>(work: () => Promise<T>, category = 'maintenance'): Promise<T> {
    const enqueued = performance.now();
    const queueDepthAtEnqueue = ++this.queueDepth;
    const result = this.queue.then(async () => {
      const started = performance.now();
      try { return await work(); }
      finally {
        this.queueDepth--;
        const queueMs = Math.round(started - enqueued);
        const workMs = Math.round(performance.now() - started);
        if (Math.random() < (queueMs >= 100 || workMs >= 250 ? .10 : .01)) {
          console.log({event: 'table_work_timing', category, queueMs, workMs, queueDepthAtEnqueue});
        }
      }
    });
    this.queue = result.catch(() => { });
    return result;
  }
  private sampleConflict(source: 'http' | 'socket', error: unknown) {
    if (!(error instanceof TableError) || (error.status !== 409 && error.status !== 429) || Math.random() >= .20) return;
    const reason = error.status === 429 ? 'rate_limited'
      : /betting decision/i.test(error.message) ? 'betting_decision_changed'
      : /hand has changed/i.test(error.message) ? 'hand_changed'
      : /vote has changed/i.test(error.message) ? 'vote_changed'
      : /version|table changed/i.test(error.message) ? 'table_version_changed'
      : 'other_conflict';
    console.log({event:'table_command_conflict',source,status:error.status,reason});
  }
  private limit(key: string, max: number) {
    const now = Date.now();
    for (const [k, value] of this.rates) if (value.until < now) this.rates.delete(k);
    const value = this.rates.get(key) || {
      count: 0,
      until: now + 60_000
    };
    this.rates.set(key, value);
    if (++value.count > max) throw new TableError('Too many requests. Try again in a minute.', 429);
  }
  private async body(request: Request) {
    // Read incrementally to bound chunked payloads as well as Content-Length.
    const reader = request.body?.getReader();
    if (!reader) throw new TableError('JSON body required');
    let bytes = 0,
      text = '';
    const decoder = new TextDecoder();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TableError('Request timed out', 408)), 5000);
    });
    try {
      for (; ;) {
        const {
          done,
          value
        } = await Promise.race([reader.read(), timeout]);
        if (done) break;
        bytes += value.byteLength;
        if (bytes > 4096) throw new TableError('Request too large', 413);
        text += decoder.decode(value, {
          stream: true
        });
      }
      return JSON.parse(text + decoder.decode());
    } finally {
      clearTimeout(timer);
      await reader.cancel();
    }
  }
  fetch(request: Request) {
    const url = new URL(request.url);
    const compact = request.headers.get('X-Poker-View') === 'compact';
    const shape = (snapshot: any) => compact ? compactRoomHistory(snapshot) : snapshot;
    // Only emit coarse, fixed categories; never include codes, queries or identities.
    const category = url.pathname === '/api/poker' ? (request.method === 'POST' ? 'http_command' : 'http_snapshot')
      : url.pathname === '/api/poker/socket' ? 'socket_open'
      : url.pathname === '/api/lobby' ? 'lobby'
      : url.pathname === '/api/chat' ? 'chat'
      : url.pathname === '/api/history' || url.pathname === '/api/hand-history' || url.pathname === '/api/table-hands' ||
        url.pathname === '/api/settlement' || url.pathname === '/api/club-accounting' ? 'history_accounting' : 'other_http';
    const readOnly = request.method === 'GET' && ['/api/chat', '/api/lobby', '/api/history',
      '/api/settlement', '/api/table-hands', '/api/past-game-hands', '/api/club-accounting'].includes(url.pathname);
    const work = async (parsedCommand?: {input:any}, background = readOnly) => {
      let advanced: string | null = null;
      let presenceChanged = false;
      const isChat = url.pathname === '/api/chat';
      try {
        if (url.pathname === '/api/players' && request.method === 'GET') return json({
          players: this.auth.players()
        });
        if (url.pathname === '/api/login' && request.method === 'POST') {
          this.limit(`login:${request.headers.get('CF-Connecting-IP') || 'local'}`, 40);
          const {
            playerId,
            pin
          } = await this.body(request);
          if (typeof playerId !== 'string') throw new TableError('Choose your name', 400);
          const result = await this.auth.login(playerId, pin);
          return json({
            player: result.player
          }, 200, {
            'Set-Cookie': sessionCookie(result.token, url.protocol === 'https:')
          });
        }
        const player = await this.auth.session(request);
        if (url.pathname === '/api/session' && request.method === 'GET') return json({
          player
        });
        if (!player) return json({
          error: 'Please sign in with your name and PIN',
          code: 'LOGIN_REQUIRED'
        }, 401);
        const token = player.id;
        if (url.pathname === '/api/club-accounting') {
          this.limit(`club-accounting:${token}`, 60);
          if (request.method === 'GET') {
            const live = await clubAccounting(this.ctx.storage, this.auth.players(), player);
            const sample = sampleClubAccounting(this.env.APP_ENV);
            return json(sample ? { ...live, sample } : live);
          }
          if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
          const action = parsedCommand ? parsedCommand.input : await this.body(request);
          if (!['preview', 'confirm', 'undo'].includes(action?.type)) throw new TableError('Invalid settlement action');
          return json(await clubAccounting(this.ctx.storage, this.auth.players(), player, action));
        }
        if (url.pathname === '/api/table-hands') {
          if (request.method !== 'GET') return json({error:'Method not allowed'}, 405);
          this.limit(`table-hands:${token}`, 40);
          const code = url.searchParams.get('code') || '';
          const rawBefore = url.searchParams.get('before');
          const before = rawBefore == null ? null : Number(rawBefore);
          if (!/^[A-Z2-9]{6}$/.test(code) || before != null && (!Number.isSafeInteger(before) || before < 1)) {
            return json({error:'Invalid table history request'}, 400);
          }
          return json(await this.service.tableHands(token, code, before));
        }
        if (url.pathname === '/api/past-game-hands') {
          if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
          this.limit(`past-game-hands:${token}`, 40);
          const code = url.searchParams.get('code') || '';
          if (!/^[A-Z2-9]{6}$/.test(code)) throw new TableError('Choose a valid game', 400);
          return json(await this.service.pastGameHands(code), 200, { Vary: 'Cookie, Authorization' });
        }
        if (url.pathname === '/api/poker' && request.method === 'GET' && request.headers.get('X-Poker-Presence') === 'poll') {
          const leases = await this.ctx.storage.get<Record<string, number>>('presence:http') || {};
          const now = Date.now();
          if (!leases[token] || leases[token] + 15000 <= now) {
            presenceChanged = !(await this.presence()).connected.has(token);
          }
          leases[token] = now;
          for (const id of Object.keys(leases)) if (leases[id] + 15000 <= now) delete leases[id];
          await this.ctx.storage.put('presence:http', leases);
        }
        if (['/api/reactions', '/api/chat'].includes(url.pathname)) {
          if (!reactionsEnabled(this.env.APP_ENV)) return json({ error: 'Social features are not enabled' }, 404);
          if (isChat && request.method === 'GET') {
            this.limit(`chat-read:${token}`, 120);
            const history = await this.social.history(url.searchParams.get('code') || '', url.searchParams.get('before'), url.searchParams.get('after'));
            const viewerKey = await historyPlayerKey(token);
            return json({
              ...history,
              entries: history.entries.map(entry => ({ ...entry, own: entry.sender.key === viewerKey })),
              serverTime: Date.now()
            });
          }
          if (request.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
          this.limit(`social:${token}`, 90);
          if (!isChat) {
            const advanced = await this.advanceTable();
            if (advanced) await this.broadcast(advanced);
          }
          const result = await this.social.send(player, await this.body(request), isChat ? 'message' : 'reaction');
          if (!result.replayed) {
            if (isChat) this.ctx.waitUntil(this.serial(() => this.broadcastSocial(result.entry, token)));
            else await this.broadcastSocial(result.entry);
          }
          return json({ ...result, serverTime: Date.now() });
        }
        if (['/api/history', '/api/settlement'].includes(url.pathname) && request.method === 'GET') {
          this.limit(`history:${token}`, 60);
          if (this.env.APP_ENV === 'staging' &&
            this.ctx.storage.sql.exec('SELECT 1 FROM staging_history_resets WHERE completed_at IS NULL LIMIT 1').toArray().length) {
            // The staging-only administrative reset is a write. Recheck inside the live queue.
            await this.serial(async () => {
              const requests = this.ctx.storage.sql.exec('SELECT id,requested_at FROM staging_history_resets WHERE completed_at IS NULL ORDER BY requested_at').toArray();
              for (const pending of requests) {
                const reset = await resetStagingHistory(this.ctx.storage, {
                  environment: this.env.APP_ENV, requestId: String(pending.id), roster: this.auth.players(), now: Number(pending.requested_at)
                });
                // Retrying after a process exit uses the receipt and never reseeds.
                this.ctx.storage.transactionSync(() => {
                  this.ctx.storage.sql.exec('DELETE FROM history_examples');
                  this.ctx.storage.sql.exec('UPDATE staging_history_resets SET completed_at=?,removed_games=?,seeded_games=? WHERE id=?', reset.completedAt, reset.removedGames, reset.seededGames, pending.id);
                });
              }
            }, 'staging_history_reset');
          }
          const demo = url.searchParams.get('demo') === '1';
          if (demo && this.env.APP_ENV !== 'staging') throw new TableError('Simulated history is only available in staging', 403);
          const available = this.env.APP_ENV === 'staging' && this.ctx.storage.sql.exec('SELECT id FROM history_examples LIMIT 1').toArray().length > 0;
          const examples = demo ? this.ctx.storage.sql.exec('SELECT record FROM history_examples ORDER BY id').toArray().map(row => JSON.parse(String(row.record))) : undefined;
          const options = {
            from: url.searchParams.get('from') || undefined,
            to: url.searchParams.get('to') || undefined,
            cursor: url.searchParams.get('cursor') || undefined,
            examples,
            roster: this.auth.players()
          };
          const data = url.pathname === '/api/history' ? await this.service.history(options) : await this.service.settlement(options);
          return json({
            ...data,
            viewerKey: await historyViewerKey(player, examples),
            demo,
            demoAvailable: available,
            timeZone: 'Asia/Kolkata'
          });
        }
        if (url.pathname === '/api/logout' && request.method === 'POST') {
          if (request.body) await this.body(request);
          await this.auth.logout(request);
          await this.broadcast();
          return json({
            ok: true
          }, 200, {
            'Set-Cookie': sessionCookie('', url.protocol === 'https:', 0)
          });
        }
        if (url.pathname === '/api/pin' && request.method === 'POST') {
          this.limit(`pin:${token}`, 10);
          const {
            currentPin,
            newPin
          } = await this.body(request);
          const result = await this.auth.changePin(token, currentPin, newPin);
          // Keep this browser's sockets on the new session before revocation
          // broadcasts. Other devices have different tokens and are signed out.
          for (const socket of this.ctx.getWebSockets()) {
            const peer = socket.deserializeAttachment() as Peer;
            const peerRequest = new Request('https://dunzo.invalid', {
              headers: {
                Cookie: peer.cookie
              }
            });
            if (peer.playerId === token && this.auth.token(peerRequest) === this.auth.token(request)) {
              socket.serializeAttachment({
                ...peer,
                cookie: sessionCookie(result.token, false).split(';')[0]
              });
            }
          }
          await this.broadcast();
          return json({
            player: result.player
          }, 200, {
            'Set-Cookie': sessionCookie(result.token, url.protocol === 'https:')
          });
        }
        if (url.pathname === '/api/lobby' && request.method === 'GET') return json(await this.lobby(token));
        if (url.pathname === '/api/poker/socket') {
          if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return json({
            error: 'WebSocket upgrade required'
          }, 426);
          if (this.ctx.getWebSockets().length >= 32) return json({
            error: 'Too many table connections'
          }, 429);
          const pair = new WebSocketPair();
          this.ctx.acceptWebSocket(pair[1]);
          pair[1].serializeAttachment({
            playerId: token,
            lastSeenAt: Date.now(),
            compact: url.searchParams.get('view') === 'compact',
            cookie: sessionCookie(this.auth.token(request), false).split(';')[0]
          });
          advanced = await this.advanceTable();
          if (!advanced) await this.broadcast();
          return new Response(null, {
            status: 101,
            webSocket: pair[0]
          });
        }
        this.limit(`player:${token}`, 180);
        if (!['GET', 'POST'].includes(request.method)) return json({
          error: 'Method not allowed'
        }, 405);
        // Catch overdue work before accepting any new player action.
        advanced = await this.advanceTable();
        if (request.method === 'GET') return json(await this.snapshot(token, url.searchParams.get('code') || '', compact));
        const input = parsedCommand ? parsedCommand.input : await this.body(request);
        if (['stand_up', 'cancel_stand_up', 'set_away'].includes(input.type) && !reactionsEnabled(this.env.APP_ENV)) throw new TableError('This control is not enabled', 403);
        if (['create', 'join'].includes(input.type)) input.name = player.name;
        const result = await this.service.execute(token, input);
        if (!result.replayed && advanced !== result.snapshot.code) await this.broadcast(result.snapshot.code);
        return json({
          ...await this.withPresence(shape(result.snapshot)),
          ack: result.ack
        });
      } catch (error) {
        if (category === 'http_command') this.sampleConflict('http',error);
        if (error instanceof TableError) return json({
          error: error.message,
          snapshot: shape(error.snapshot)
        }, error.status);
        // Engine validation messages are safe; parser/storage details are not.
        if (error instanceof SyntaxError || (error as Error)?.name === 'ZodError') return json({
          error: 'Invalid request'
        }, 400);
        if (error instanceof Error && !/SQL|storage|internal/i.test(error.message)) return json({
          error: error.message
        }, 400);
        return json({
          error: 'Table unavailable. Reconnect and try again.'
        }, 503);
      } finally {
        if (advanced) await this.broadcast(advanced);
        else if (presenceChanged) await this.broadcast();
        // Optional effects cannot turn a successful poker command into an error.
        if (!background && !isChat) {
          try { await this.maintainSocial(); } catch (error) { console.error('Social maintenance failed', error); }
        }
      }
    };
    // Pure archive and status reads never occupy the gameplay FIFO.
    if (readOnly) return work();
    if (request.method === 'POST' && (url.pathname === '/api/poker' || url.pathname === '/api/club-accounting')) {
      return this.readAuthorizedBody(request, input =>
        url.pathname === '/api/club-accounting' && input?.type === 'preview'
          ? work({input}, true)
          : this.serial(() => work({input}), category));
    }
    return this.serial(work, category);
  }

  private async readAuthorizedBody(request: Request, apply: (input: any) => Promise<Response>) {
    try {
      const player = await this.auth.session(request);
      if (!player) return json({error:'Please sign in with your name and PIN',code:'LOGIN_REQUIRED'},401);
      const pending = this.pendingBodies.get(player.id) || 0;
      if (pending >= 3) return json({error:'Too many pending requests. Try again shortly.'},429);
      this.pendingBodies.set(player.id, pending+1);
      try {
        // Do not hold up other players while a mobile upload is stalled.
        const input = await this.body(request);
        // The normal handler checks the session again and validates the table
        // decision inside the FIFO, protecting against revocation and stale input.
        return await apply(input);
      } finally {
        const left = (this.pendingBodies.get(player.id) || 1) - 1;
        if (left) this.pendingBodies.set(player.id,left); else this.pendingBodies.delete(player.id);
      }
    } catch (error) {
      if (error instanceof TableError) return json({error:error.message},error.status);
      if (error instanceof SyntaxError || (error as Error)?.name === 'ZodError') return json({error:'Invalid request'},400);
      return json({error:'Table unavailable. Reconnect and try again.'},503);
    }
  }

  // Only callable through the private Worker binding. Raw archives are never an
  // HTTP response. The edge Worker formats artifacts for the authenticated viewer.
  async prepareHandExport(request: Request):Promise<HandExportPreparation> {
    try {
      const player = await this.auth.session(request);
      if (!player) return {ok:false as const, status:401, error:'Please sign in with your name and PIN', code:'LOGIN_REQUIRED'};
      this.limit(`hand-history:${player.id}`, 20);
      const url = new URL(request.url);
      const code = url.searchParams.get('code') || '';
      if (request.method !== 'GET' && request.method !== 'POST') throw new TableError('Method not allowed', 405);
      if (request.method === 'GET' && !/^[A-Z2-9]{6}$/.test(code)) throw new TableError('Choose a valid game', 400);
      const selection = request.method === 'POST' ? await this.body(request) : null;
      const format = selection?.format || url.searchParams.get('format') || 'csv';
      if (format !== 'csv' && format !== 'pokerstars') throw new TableError('Unknown export format', 400);
      const archives = request.method === 'POST' ? await this.service.handData(selection) : [await this.service.handHistory(code)];
      return {ok:true as const, viewer:player.id, format:format as 'csv' | 'pokerstars', archives};
    } catch (error) {
      if (error instanceof TableError) return {ok:false as const, status:error.status, error:error.message};
      if (error instanceof SyntaxError || (error as Error)?.name === 'ZodError') return {ok:false as const,status:400,error:'Invalid request'};
      return {ok:false as const,status:503,error:'Could not prepare the hand export'};
    }
  }
  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    return this.serial(async () => {
      let commandId: string | undefined;
      let peerCompact = false;
      let needsSocial = false;
      let advanced: string | null = null;
      try {
        if (typeof message !== 'string' || message.length > 4096) throw new TableError('Invalid message', 400);
        const input = JSON.parse(message);
        if (input.protocol !== PROTOCOL_VERSION) throw new TableError('Unsupported protocol', 400);
        const peer = socket.deserializeAttachment() as Peer | null;
        const player = peer && await this.authorized(peer);
        if (!peer || !player) { socket.close(1008, 'Access expired'); return; }
        peerCompact = Boolean(peer.compact);
        // A recent authenticated attachment is already sufficient positive presence.
        const now = Date.now();
        const wasConnected = Boolean(peer.lastSeenAt && now - peer.lastSeenAt < 15000) ||
          (await this.presence()).connected.has(peer.playerId);
        socket.serializeAttachment({ ...peer, lastSeenAt: now });
        this.limit(`message:${peer.playerId}`, 180);
        if (input.type === 'command') {
          commandId = input.input?.commandId;
          this.limit(`player:${peer.playerId}`, 180);
          needsSocial = true;
          advanced = await this.advanceTable();
          if (['create', 'join'].includes(input.input?.type)) input.input.name = player.name;
          const result = await this.service.execute(peer.playerId, input.input);
          socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'command_result', commandId,
            snapshot: { ...await this.withPresence(peer.compact ? compactRoomHistory(result.snapshot) : result.snapshot), ack: result.ack } }));
          if (!result.replayed && advanced !== result.snapshot.code) await this.broadcast(result.snapshot.code);
        } else if (input.type === 'ping') {
          socket.send(JSON.stringify({ type: 'pong', protocol: PROTOCOL_VERSION }));
          if (!wasConnected) {
            needsSocial = true;
            advanced = await this.advanceTable();
            if (!advanced) await this.broadcast();
          }
        } else if (input.type === 'resync') await this.sendState(socket);
        else throw new TableError('Unknown message', 400);
      } catch (error) {
        if (commandId) {
          this.sampleConflict('socket',error);
          const status = error instanceof TableError ? error.status : error instanceof SyntaxError || (error as Error)?.name === 'ZodError' || error instanceof Error && !/SQL|storage|internal/i.test(error.message) ? 400 : 503;
          socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'command_result', commandId, status,
            snapshot: error instanceof TableError ? (peerCompact ? compactRoomHistory(error.snapshot) : error.snapshot) : undefined,
            error: status < 500 ? (error as Error).message : 'Table unavailable. Reconnecting…' }));
        } else socket.close(1008, 'Please reconnect');
      } finally {
        if (advanced) await this.broadcast(advanced);
        if (needsSocial) {
          try { await this.maintainSocial(); } catch (error) { console.error('Socket maintenance failed', error); }
        }
      }
    }, 'socket_message');
  }
  private async advanceTable() {
    const { connected } = await this.presence();
    return this.service.advance(Date.now(), connected);
  }
  private async presence() {
    const peers = this.ctx.getWebSockets().filter(socket => socket.readyState === WebSocket.OPEN)
      .map(socket => socket.deserializeAttachment() as Peer);
    return presenceView(peers, await this.ctx.storage.get<Record<string, number>>('presence:http'));
  }
  private async withPresence(room: any) {
    const { connected } = await this.presence();
    const raw = await this.ctx.storage.get<any>(`room:${room.code}`);
    const aliases = new Set(raw?.players.flatMap((player: any, index: number) => connected.has(player.id)
      ? [player.id === room.me ? player.id : `seat-${player.seat}-${index}`] : []) || []);
    return { ...room, players: room.players.map((player: any) => ({ ...player, disconnected: !aliases.has(player.id) })) };
  }
  private async snapshot(playerId: string, code: string, compact = false) {
    return this.withPresence(await this.service.snapshot(playerId, code, compact));
  }
  private async lobby(playerId: string) {
    const result = await this.ctx.storage.transaction(async tx => {
      const code = await tx.get<string>('active');
      return code ? {code, room:await tx.get<any>(`room:${code}`)} : null;
    });
    if (!result) return {activeGame:null};
    const {code,room}=result;
    if (!room || room.phase === 'closed') throw new TableError('Lobby state unavailable',503);
    return {
      activeGame: {
        code: room.code,
        phase: room.phase,
        settings: room.settings,
        players: room.players.filter((p: any) => !p.left).map((p: any) => ({
          name: p.name
        })),
        joined: room.players.some((p: any) => p.id === playerId && !p.left)
      }
    };
  }
  // One read context per broadcast; only the privacy-filtered view is sent.
  // This context never survives the serialized event or a storage commit.
  private async stateContext(changedCode?: string) {
    const activeCode = await this.ctx.storage.get<string>('active');
    const code = changedCode || activeCode;
    const raw = code ? await this.ctx.storage.get<any>(`room:${code}`) : null;
    const activeRoom = activeCode === code ? raw : activeCode
      ? await this.ctx.storage.get<any>(`room:${activeCode}`) : null;
    return { raw, activeRoom, connected: (await this.presence()).connected };
  }
  private async sendState(socket: WebSocket, changedCode?: string, context?: Awaited<ReturnType<ClubTable['stateContext']>>, countBytes = false) {
    const peer = socket.deserializeAttachment() as Peer;
    const player = await this.authorized(peer);
    if (!player) {
      socket.close(1008, 'Please sign in again');
      return 0;
    }
    const { raw, activeRoom, connected } = context || await this.stateContext(changedCode);
    const lobby = { activeGame: activeRoom ? {
      code: activeRoom.code, phase: activeRoom.phase, settings: activeRoom.settings,
      players: activeRoom.players.filter((p: any) => !p.left).map((p: any) => ({ name: p.name })),
      joined: activeRoom.players.some((p: any) => p.id === player.id && !p.left)
    } : null };
    let room = raw ? view(peer.compact ? compactRoomHistory(raw) : raw, player.id, Date.now(), true) : null;
    if (room) {
      const aliases = new Set(raw.players.flatMap((p: any, index: number) => connected.has(p.id)
        ? [p.id === room.me ? p.id : `seat-${p.seat}-${index}`] : []));
      room = { ...room, players: room.players.map((p: any) => ({ ...p, disconnected: !aliases.has(p.id) })) };
    }
    const frame = JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'state', lobby, room });
    socket.send(frame);
    return countBytes ? new TextEncoder().encode(frame).byteLength : 0;
  }
  private async broadcast(code?: string) {
    await this.broadcastRiverKings(code);
    const sockets = this.ctx.getWebSockets();
    if (!sockets.length) return;
    const started = performance.now();
    const context = await this.stateContext(code);
    const countBytes = Math.random() < .02;
    let frameBytes = 0;
    for (const socket of sockets) {
      try {
        frameBytes += await this.sendState(socket, code, context, countBytes);
      } catch {
        try { socket.close(1011, 'Please reconnect'); } catch { }
      }
    }
    const workMs = Math.round(performance.now() - started);
    if (countBytes || workMs >= 100 && Math.random() < .10) {
      console.log({event: 'table_state_fanout', sockets: sockets.length, workMs,
        handCount: context.raw?.history?.length ?? 0, ...(countBytes && {frameBytes})});
    }
  }
  // Claim before socket delivery. A lost connection may miss a celebration;
  // it can never replay one after reconnect, retry or Durable Object restart.
  private async broadcastRiverKings(code?: string) {
    if (!code) code = await this.ctx.storage.get<string>('active');
    if (!code) return;
    const room = await this.ctx.storage.get<{
      phase: string; completed: number; showdownAt: number;
      players: { id: string; seat: number; name: string; left?: boolean }[];
      riverKings?: { seat: number; run: number; potAmount: number; badBeatTargetId?: string }[];
      presentation: { runs: { resultAt: number }[] };
    }>(`room:${code}`);
    if (!room || room.phase !== 'showdown') return;
    const events = room.riverKings || [];
    for (const seat of new Set(events.map(e => e.seat))) {
      const key = `river-king-delivered:${code}:${room.completed}:${seat}`;
      const claimed = await this.ctx.storage.transaction(async tx => {
        if (await tx.get(key)) return false;
        await tx.put(key, true);
        return true;
      });
      if (!claimed || Date.now() > room.showdownAt + 2000) continue;
      const player = room.players.find(p => p.seat === seat);
      const first = events.filter(e => e.seat === seat).sort((a, b) => a.run - b.run || b.potAmount - a.potAmount)[0];
      const run = first && room.presentation.runs[first.run - 1];
      if (!player || !run) continue;
      const startedAt = Math.max(Date.now() + 200, room.showdownAt + run.resultAt);
      await this.broadcastReaction({ id: key, code, reaction: 'riverKing', startedAt,
        from: { seat: null, name: 'River King' }, to: { seat, name: player.name } });
      const target = room.players.find(p => p.id === first.badBeatTargetId && !p.left && p.seat !== seat);
      if (target && !player.left) await this.broadcastReaction({ id: key + ':splash', code, reaction: 'riverKingSplash',
        startedAt: startedAt + RIVER_KING_SPLASH_DELAY_MS, from: { seat, name: player.name },
        to: { seat: target.seat, name: target.name } });
    }
  }
  // Reactions are ephemeral and scoped to current table participants. No replay
  // in sendState: reconnects receive poker state, never a queue of old effects.
  private async broadcastReaction(event: { code: string } & Record<string, unknown>) {
    const room = await this.ctx.storage.get<{ players: { id: string; left?: boolean }[] }>(`room:${event.code}`);
    for (const socket of this.ctx.getWebSockets()) {
      try {
        const peer = socket.deserializeAttachment() as Peer;
        if (!room || !peer) continue;
        if (!(await this.authorized(peer))) continue;
        socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'reaction', event, serverTime: Date.now() }));
      } catch { /* A disconnected spectator must not fail an accepted reaction. */ }
    }
  }
  private async broadcastSocial(entry: Record<string, unknown>, senderId?: string) {
    for (const socket of this.ctx.getWebSockets()) {
      try {
        const peer = socket.deserializeAttachment() as Peer;
        if (peer && await this.authorized(peer)) socket.send(JSON.stringify({ protocol: PROTOCOL_VERSION, type: 'social', entry: { ...entry, own: peer.playerId === senderId } }));
      } catch { /* Delivery is best effort; reconnect restores durable history. */ }
    }
  }
  private async maintainSocial() {
    if (!reactionsEnabled(this.env.APP_ENV)) return;
    const code = await this.ctx.storage.get<string>('active');
    if (!code) return;
    for (const event of await this.social.drain(code)) await this.broadcastReaction(event);
    const room = await this.ctx.storage.get<any>(`room:${code}`);
    const presenceDeadline = (await this.presence()).deadline;
    const deadlines = [nextDeadline(room), await this.social.deadline(code), Number.isFinite(presenceDeadline) ? presenceDeadline : null].filter((t): t is number => t !== null);
    await scheduleAlarm(this.ctx.storage, deadlines.length ? Math.max(Date.now() + 1, Math.min(...deadlines)) : null);
  }
  private authorized(peer: Peer) {
    return this.auth.session(new Request('https://dunzo.invalid', {
      headers: {
        Cookie: peer.cookie
      }
    }));
  }
  webSocketClose(socket: WebSocket, code: number) {
    try { socket.close(code); } catch { }
    return this.serial(async () => {
      const advanced = await this.advanceTable();
      await this.broadcast(advanced || undefined);
      await this.maintainSocial();
    });
  }
  webSocketError(socket: WebSocket) { return this.webSocketClose(socket, 1011); }
  alarm() {
    return this.serial(async () => {
      for (const socket of this.ctx.getWebSockets()) {
        const peer = socket.deserializeAttachment() as Peer;
        if (!peer?.lastSeenAt || peer.lastSeenAt + 15000 <= Date.now()) { try { socket.close(4000, 'Heartbeat expired'); } catch { } }
      }
      const code = await this.advanceTable();
      // Lease expiry may change what seats show even without a game-state write.
      if (code || await this.ctx.storage.get<string>('active')) await this.broadcast(code || undefined);
      try { await this.maintainSocial(); } catch (error) {
        console.error('Social alarm failed', error);
        // Retry independently; betting state has already committed.
        const existing = await this.ctx.storage.getAlarm();
        await this.ctx.storage.setAlarm(Math.min(existing || Infinity, Date.now() + 1000));
      }
    });
  }
}
