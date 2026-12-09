import { handDataCsv } from '../lib/hand-history-export.mjs';
import { pokerStarsExport } from '../lib/pokerstars-export.mjs';
import type { HandExportPreparation } from './club-table';
import { stagingResponse } from '../lib/staging-handler.mjs';
// Finish small rejected uploads before returning through the Worker proxy.
async function discardBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return;
  let bytes = 0,
    timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Request timed out')), 5000);
  });
  try {
    for (; ;) {
      const {
        done,
        value
      } = await Promise.race([reader.read(), timeout]);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 4096) break;
    }
  } catch { } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => { });
  }
}
const json = (data: unknown, status = 200) => Response.json(data, {
  status,
  headers: {
    'Cache-Control': 'no-store, private',
    Vary: 'Cookie, Authorization'
  }
});
export async function routeClubRequest(request: Request, env: Cloudflare.Env, commit = 'local'): Promise<Response | null> {
  const url = new URL(request.url);
  const health = stagingResponse(request, env.APP_ENV || 'local', commit, Boolean(env.CLUB_TABLE));
  if (health) return health;
  if (!['/api/poker', '/api/poker/socket', '/api/players', '/api/session', '/api/login', '/api/logout', '/api/pin', '/api/lobby', '/api/history', '/api/settlement', '/api/club-accounting', '/api/hand-history', '/api/table-hands', '/api/past-game-hands', '/api/reactions', '/api/chat'].includes(url.pathname)) {
    if (url.pathname.startsWith('/api/poker/')) return json({
      error: 'Unknown endpoint'
    }, 404);
    return null;
  }
  const origin = request.headers.get('Origin');
  if (origin && origin !== url.origin || request.headers.get('Upgrade')?.toLowerCase() === 'websocket' && origin !== url.origin) {
    await discardBody(request);
    return json({
      error: 'Origin not allowed'
    }, 403);
  }
  if (!env.CLUB_TABLE) return json({
    error: 'Game server is not configured.',
    code: 'MULTIPLAYER_NOT_CONFIGURED'
  }, 503);
  const table = env.CLUB_TABLE.get(env.CLUB_TABLE.idFromName('dunzo-club'));
  if (url.pathname !== '/api/hand-history') return table.fetch(request);
  try {
    const exported = await (table as unknown as {prepareHandExport(request:Request):Promise<HandExportPreparation>}).prepareHandExport(request);
    if (!exported.ok) return json({error:exported.error, ...(exported.code && {code:exported.code})}, exported.status);
    const converted = exported.format === 'pokerstars' ? pokerStarsExport(exported.archives, exported.viewer) : null;
    if (converted?.skipped.length) return json({error:`Text export cannot safely convert ${converted.skipped.length} hand(s). ${converted.skipped.slice(0, 3).join('; ')}. Use CSV for the full selection.`}, 422);
    if (converted && !converted.text) return json({error:'No hands you were dealt in were found in this selection.'},404);
    const body = converted ? converted.text : handDataCsv(exported.archives, exported.viewer);
    if (!body.includes('\r\n')) return json({error:'No exportable hands in this selection'},404);
    return new Response(body, {headers:{
      'Content-Type': `${converted ? 'text/plain' : 'text/csv'}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="dunzo-club-hand-data.${converted ? 'txt' : 'csv'}"`,
      ...(converted ? {'X-Hands-Omitted':String(converted.omitted)} : {}),
      'Cache-Control':'no-store, private', Vary:'Cookie, Authorization'
    }});
  } catch {
    return json({error:'Could not prepare the hand export'},503);
  }
}
