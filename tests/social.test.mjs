import test from 'node:test';
import assert from 'node:assert/strict';
import { SocialService } from '../server/social-service.mjs';
import { MemoryStorage } from './memory-storage.mjs';
const a = { id: 'alice', name: 'Alice' }, b = { id: 'bob', name: 'Bob' }, observer = { id: 'spectator', name: 'Observer' };
async function fixture() {
  const storage = new MemoryStorage();
  const room = { code: 'ABC234', phase: 'flop', version: 11, deadline: 50000,
    players: [{ ...a, seat: 0, folded: true }, { ...b, seat: 1 }] };
  await storage.put('active', room.code); await storage.put(`room:${room.code}`, room);
  return { storage, room, social: new SocialService(storage) };
}
const message = (text = 'hello', extra = {}) => ({ code: 'ABC234', requestId: crypto.randomUUID(), text, ...extra });
const reaction = (targetSeat = 1, extra = {}) => ({ code: 'ABC234', requestId: crypto.randomUUID(), reaction: 'chappal', targetSeat, ...extra });
for (const id of ['dance', 'bucket']) {
  test(`${id} is restricted to Ishita and reaches the selected player`, async () => {
    const { social } = await fixture();
    const input = reaction(1, { reaction: id });
    await assert.rejects(social.send(a, input, 'reaction', 10000), { status: 403 });
    const ishita = { id: 'member-3', name: 'Ishita' };
    await social.send(ishita, input, 'reaction', 10000);
    const [event] = await social.drain('ABC234', 10001);
    assert.equal(event.reaction, id);
    assert.equal(event.from.name, 'Ishita');
    assert.equal(event.to.seat, 1);
  });
}

test('concurrent chat is ordered, plain text is preserved and same-id retry survives closure/restart', async () => {
  const f = await fixture(), input = message('<img src=x onerror=alert(1)>');
  const results = await Promise.all([f.social.send(a, input, 'message', 10000), f.social.send(b, message(), 'message', 10000)]);
  assert.deepEqual(results.map(r => r.entry.sequence), [1, 2]);
  assert.equal(results[0].entry.text, input.text);
  const raw = await f.storage.get('room:ABC234'); raw.phase = 'closed'; await f.storage.put('room:ABC234', raw);
  const retry = await new SocialService(f.storage).send(a, input, 'message', 11000);
  assert.equal(retry.replayed, true); assert.equal(retry.entry.sequence, 1);
  assert.equal((await f.social.history('ABC234')).entries.length, 2);
  await assert.rejects(f.social.send(a, message('closed'), 'message', 12000), /ended/);
  await assert.rejects(f.social.send(a, { ...input, text: 'changed' }), /already used/);
  assert.equal(JSON.stringify(results).includes('alice'), false, 'No private account ID leaves social service');
});
test('folded players and standing observers retain access; server enforces size/rate/schema', async () => {
  const f = await fixture();
  await f.social.send(a, message(), 'message', 10000);
  await assert.rejects(f.social.send(a, message(), 'message', 10999), /Wait/);
  await f.social.send(a, message('next'), 'message', 11000);
  const entry = await f.social.send(observer, message('watching'), 'message', 11000);
  assert.equal(entry.entry.sender.seat, null);
  for (const request of [message(' '), message('x'.repeat(501)), message('ok', { from: 'spoof' })]) await assert.rejects(f.social.send(b, request));
  const effect = await f.social.send(observer, reaction(), 'reaction', 12000);
  assert.equal(effect.entry.kind, 'reaction');
  assert.equal((await f.social.drain('ABC234', 12000))[0].from.seat, null);
  assert.deepEqual(await f.storage.get('room:ABC234'), f.room, 'No social operation changes poker state');
});
test('history pages have no gaps/duplicates and stay isolated by game', async () => {
  const f = await fixture();
  for (let i = 0; i < 123; i++) await f.social.send(a, message(`Message ${i}`), 'message', 10000 + 1000 * i);
  const first = await f.social.history('ABC234'), second = await f.social.history('ABC234', first.nextCursor), third = await f.social.history('ABC234', second.nextCursor);
  assert.equal(first.entries.length, 50); assert.equal(second.entries.length, 50); assert.equal(third.entries.length, 23); assert.equal(third.nextCursor, null);
  assert.deepEqual([...third.entries, ...second.entries, ...first.entries].map(e => e.sequence), Array.from({ length: 123 }, (_, i) => i + 1));
  await f.storage.put('room:XYZ234', { ...f.room, code: 'XYZ234', phase: 'closed' });
  assert.equal((await f.social.history('XYZ234')).entries.length, 0);
  await assert.rejects(f.social.history('ABC234', 'bad'), /cursor/);
});
test('runout queues persist, expire in five seconds and skip a reassigned target', async () => {
  const f = await fixture();
  await f.storage.put('room:ABC234', { ...f.room, phase: 'runout_vote', runVote: { deadline: 13000 } });
  await f.social.send(a, reaction(), 'reaction', 10000);
  assert.equal((await f.social.drain('ABC234', 12000)).length, 0);
  assert.equal(await f.social.deadline('ABC234', 12000), 13000);
  await f.storage.put('room:ABC234', { ...f.room, phase: 'showdown', payoutFinishedAt: 14000 });
  assert.equal((await f.social.drain('ABC234', 13999)).length, 0);
  const events = await new SocialService(f.storage).drain('ABC234', 14000);
  assert.equal(events.length, 1); assert.equal(events[0].startedAt, 14200);
  assert.equal('targetId' in events[0], false);
  await f.social.send(a, reaction(), 'reaction', 15000);
  assert.equal((await f.social.drain('ABC234', 20000)).length, 0);
  await f.social.send(a, reaction(), 'reaction', 22000);
  await f.storage.put('room:ABC234', { ...f.room, players: [f.room.players[0], { id: 'new', name: 'New', seat: 1 }] });
  assert.equal((await f.social.drain('ABC234', 22001)).length, 0);
});
test('only two effects play concurrently, sender cooldown persists and closure clears queue', async () => {
  const f = await fixture();
  for (const sender of [a, observer, { id: 'fourth', name: 'Fourth' }]) await f.social.send(sender, reaction(), 'reaction', 10000);
  assert.equal((await f.social.drain('ABC234', 10000)).length, 2);
  assert.equal(await f.social.deadline('ABC234', 10000), 11400);
  await assert.rejects(new SocialService(f.storage).send(a, reaction(), 'reaction', 12999), /Wait/);
  assert.equal((await f.social.drain('ABC234', 11399)).length, 0);
  assert.equal((await f.social.drain('ABC234', 11400)).length, 1);
  await f.social.send(a, reaction(), 'reaction', 13000);
  await f.storage.put('room:ABC234', { ...f.room, phase: 'closed' });
  assert.equal((await f.social.drain('ABC234', 13001)).length, 0);
  assert.equal((await f.social.history('ABC234')).entries.length, 4);
});

test('all six selectable reactions persist, broadcast their own effect and leave poker unchanged', async () => {
  const f = await fixture();
  const catalogue = ['chappal', 'cheers', 'tomato', 'laugh', 'lucky', 'badBeat'];
  for (const [index, id] of catalogue.entries()) {
    const now = 10000 + index * 3000;
    const sent = await f.social.send(a, reaction(1, { reaction: id }), 'reaction', now);
    assert.equal(sent.entry.reaction, id);
    const effects = await f.social.drain('ABC234', now);
    assert.equal(effects.length, 1); assert.equal(effects[0].reaction, id);
    assert.equal(effects[0].to.name, 'Bob');
  }
  assert.deepEqual((await f.social.history('ABC234')).entries.map(e => e.reaction), catalogue);
  assert.deepEqual(await f.storage.get('room:ABC234'), f.room);
});

async function clientFixture(auth, stored = new Map()) {
  const { readFileSync } = await import('node:fs');
  const { default: ts } = await import('typescript');
  const source = readFileSync(new URL('../lib/client/use-social.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 }
  });
  let position = 0;
  const slots = [], layouts = [], effects = [];
  const effect = queue => (run, deps) => {
    const i = position++;
    if (!slots[i] || deps.some((value, k) => !Object.is(value, slots[i][k]))) {
      slots[i] = deps;
      queue.push(run);
    }
  };
  const react = {
    useState(value) {
      const slot = slots[position++] ??= { value };
      return [slot.value, update => { slot.value = typeof update === 'function' ? update(slot.value) : update; }];
    },
    useRef(current) { return slots[position++] ??= { current }; },
    useCallback(run, deps) {
      const i = position++;
      if (!slots[i] || deps.some((value, k) => !Object.is(value, slots[i].deps[k]))) slots[i] = { run, deps };
      return slots[i].run;
    },
    useLayoutEffect: effect(layouts), useEffect: effect(effects)
  };
  const exports = {}, eventTarget = Object.assign(new EventTarget(), { hidden: false });
  let timerId = 0;
  const intervals = new Map(), timeouts = new Map();
  const sessionStorage = { getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key) };
  const methods = ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'];
  const run = new Function('exports', 'require', 'window', 'document', 'navigator', 'sessionStorage', ...methods, outputText);
  run(exports, name => name === 'react' ? react : { PokerClient: { auth } }, eventTarget, eventTarget, { onLine: true }, sessionStorage,
    (fn, ms) => { intervals.set(++timerId, {fn, ms}); return timerId; }, id => intervals.delete(id),
    (fn, ms) => { timeouts.set(++timerId, {fn, ms}); return timerId; }, id => timeouts.delete(id));
  const room = { code: 'ABC234', me: 'alice', createdAt: 1, phase: 'flop' };
  return {
    intervals, timeouts,
    render(connection = 'connected', phase = room.phase, socketHealthy = connection === 'connected') {
      position = 0;
      const chat = exports.useSocial({ ...room, phase }, false, connection, true, socketHealthy);
      for (const effect of layouts.splice(0)) effect();
      for (const effect of effects.splice(0)) effect();
      return chat;
    }
  };
}

const flushClient = () => new Promise(resolve => setImmediate(resolve));
const clientEntry = sequence => ({ code: 'ABC234', sequence, id: String(sequence), sender: { key: 'peer' }, kind: 'message', at: 1000 });

test('forward chat reads return only new entries in chronological bounded pages', async () => {
  const f = await fixture();
  for (let i = 0; i < 112; i++) await f.social.send(a, message('row'), 'message', 10000 + 1000 * i);
  const first = await f.social.history('ABC234', null, '10');
  assert.deepEqual(first.entries.map(e=>e.sequence), Array.from({length:50}, (_, i)=>11+i));
  assert.equal(first.nextAfter,'60');
  const next = await f.social.history('ABC234', null, first.nextAfter);
  assert.deepEqual(next.entries.map(e=>e.sequence), Array.from({length:50}, (_, i)=>61+i));
  assert.equal(next.nextAfter,'110');
  const tail = await f.social.history('ABC234', null, next.nextAfter);
  assert.deepEqual(tail.entries.map(e=>e.sequence),[111,112]);
  assert.equal(tail.nextAfter,null);
  assert.deepEqual((await f.social.history('ABC234', null, '112')).entries,[]);
  await assert.rejects(f.social.history('ABC234', '20', '10'), /one chat cursor/);
  await assert.rejects(f.social.history('ABC234', null, '-1'), /Invalid chat cursor/);
});

test('chat client catches up forward without double unread or moving the history cursor', async () => {
  let head = 10;
  const reads = [];
  const client = await clientFixture(async path => {
    const params = new URL(path, 'https://dunzo.test').searchParams;
    const before = params.get('before'), after = params.get('after');
    reads.push([before, after]);
    const start = after === null ? Math.max(1,(before ? Number(before)-1 : head)-49) : Number(after)+1;
    const end = after === null ? before ? Number(before)-1 : head : Math.min(head,start+49);
    return {
      entries: Array.from({ length: end - start + 1 }, (_, i) => clientEntry(start + i)),
      nextCursor: before !== null && start > 1 ? String(start) : null,
      nextAfter: after !== null && end < head ? String(end) : null, serverTime: 20000
    };
  });
  client.render();
  await flushClient();
  head = 90;
  const disconnected = client.render('reconnecting');
  disconnected.receive(clientEntry(90));
  await disconnected.refresh();
  const reconciled = client.render('reconnecting');
  assert.deepEqual(reconciled.entries.map(e => e.sequence), Array.from({ length: 90 }, (_, i) => i + 1));
  assert.equal(reconciled.unread,80);
  assert.deepEqual(reads, [[null,null],[null,'10'],[null,'60']]);

  head = 91;
  client.render('reconnecting', 'closed');
  await flushClient();
  assert.equal(client.render('reconnecting', 'closed').entries.at(-1).sequence, 91);
});

test('in-order pushes need no chat read and a large gap yields between bounded bursts', async () => {
  let head = 1;
  const reads = [];
  const client = await clientFixture(async path => {
    const after = new URL(path, 'https://dunzo.test').searchParams.get('after');
    reads.push(after);
    const start = after == null ? 1 : Number(after)+1;
    const end = Math.min(head,start+49);
    return {entries:Array.from({length:end-start+1},(_,i)=>clientEntry(start+i)),
      nextCursor:null, nextAfter:end < head ? String(end) : null, serverTime:20000};
  });
  const chat = client.render();
  await flushClient();
  assert.equal(client.intervals.size,1, 'No empty bubble timer');
  assert.ok([...client.intervals.values()][0].ms >= 60000, 'Healthy foreground uses a spaced audit');
  chat.receive(clientEntry(2),false);
  chat.receive(clientEntry(3),false);
  assert.equal(client.timeouts.size,0);
  assert.deepEqual(reads,[null]);
  head=155;
  chat.receive(clientEntry(155),false);
  assert.equal(client.timeouts.size,1);
  await chat.refresh();
  assert.deepEqual(reads,[null,'3','53']);
  assert.equal(client.timeouts.size,1);
  const continuation=[...client.timeouts.values()][0];
  assert.equal(continuation.ms,1500);
  continuation.fn();
  await flushClient();
  assert.deepEqual(reads,[null,'3','53','103','153']);
  assert.equal(client.render().entries.length,155);
  assert.equal(client.render().unread,154);
});

test('pending betting state changes do not fetch chat while its socket remains healthy', async () => {
  const reads = [];
  const client = await clientFixture(async path => { reads.push(path); return {entries:[],nextCursor:null}; });
  client.render('connected','flop',true);
  await flushClient();
  for (let i = 0; i < 5; i++) {
    client.render('reconnecting','flop',true);
    client.render('connected','flop',true);
  }
  await flushClient();
  assert.deepEqual(reads,['chat?code=ABC234']);
  client.render('connected','flop',false);
  assert.ok([...client.intervals.values()].some(({ms})=>ms>=15000&&ms<=17500));
  client.render('connected','flop',true);
  await flushClient();
  assert.deepEqual(reads,['chat?code=ABC234','chat?code=ABC234&after=0']);
});

test('chat client retries an uncertain send with the same ID across reload and keeps read errors separate', async () => {
  const sent = [], stored = new Map();
  let available = false;
  const auth = async (_path, request) => {
    if (!request) return { entries: [], nextCursor: null };
    sent.push(request);
    if (!available) throw new Error('Response lost');
    return { entry: clientEntry(1), replayed: true };
  };
  const first = await clientFixture(auth, stored);
  first.render();
  const chat = first.render();
  assert.equal(await chat.send('Hello'), false);
  await chat.refresh();
  assert.match(first.render().sendError, /Delivery unconfirmed/);
  assert.equal(sent.length, 2);
  assert.equal(sent[0].requestId, sent[1].requestId);

  available = true;
  const reloaded = await clientFixture(auth, stored);
  reloaded.render();
  const restored = reloaded.render();
  assert.equal(restored.draft, 'Hello');
  assert.equal(await restored.send(restored.draft), true);
  assert.equal(sent[2].requestId, sent[0].requestId);
  assert.equal(stored.size, 0);
});

test('idle reaction maintenance performs no writes; queue expiry still persists after restart', async () => {
  const f = await fixture();
  await f.social.send(a, message(), 'message', 10000);
  const originalPut = f.storage.put.bind(f.storage);
  let writes = 0;
  f.storage.put = async (...args) => { writes++; return originalPut(...args); };
  for (let i = 0; i < 100; i++) assert.deepEqual(await f.social.drain('ABC234', 11000 + i), []);
  assert.equal(writes, 0, 'Chat-only heartbeats must not rewrite empty reaction metadata');
  await f.social.send(a, reaction(), 'reaction', 12000);
  writes = 0;
  await new SocialService(f.storage).drain('ABC234', 12000);
  assert.equal(writes, 1, 'Starting an effect persists removal from the queue');
  writes = 0;
  await f.social.drain('ABC234', 12001);
  assert.equal(writes, 0, 'An unchanged playing effect needs no write');
  await f.social.drain('ABC234', 20000);
  assert.equal(writes, 1, 'Expired playing state is cleaned up once');
  await f.social.drain('ABC234', 20001);
  assert.equal(writes, 1);
});

test('automatic River King and retired Punch cannot enter the manual reaction transport', async () => {
  const f = await fixture();
  for (const id of ['riverKing', 'punch']) {
    await assert.rejects(f.social.send(a, reaction(1, { reaction: id }), 'reaction', 10000), /Unknown reaction/);
  }
  assert.equal((await f.social.history('ABC234')).entries.length, 0);
});
