import { DurableObject } from 'cloudflare:workers';

const json = (v, status = 200) => new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
const digest = async value => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value || ''))), x => x.toString(16).padStart(2, '0')).join('');

export function loopQuery(url) {
  const status = url.searchParams.get('status') || 'open';
  const offset = Number(url.searchParams.get('offset') || 0);
  if (!['open', 'possibly_resolved', 'resolved', 'let_go', 'all'].includes(status) || !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return null;
  return { status, offset };
}

export async function openLoopsApi(req, env, url) {
  if (env.UID) return json({ error: 'Open loops are available only to the owner.' }, 403);
  if (req.method !== 'GET') return json({ error: 'Manage loops in Obsidian Manager.' }, 405);
  const query = loopQuery(url);
  if (!query) return json({ error: 'Invalid loop filter.' }, 400);
  if (!env.LOOP_RELAY) return json({ error: 'Obsidian Manager connection is not configured.' }, 503);
  return env.LOOP_RELAY.get(env.LOOP_RELAY.idFromName('owner')).query(query);
}

// Only relays an in-flight read. Loop records remain exclusively in Obsidian Manager's SQLite DB.
export class OpenLoopsRelay extends DurableObject {
  pending = new Map();
  async fetch(req) {
    if (req.headers.get('upgrade')?.toLowerCase() !== 'websocket') return json({ error: 'WebSocket required' }, 426);
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ authenticated: false, deadline: Date.now() + 10000 });
    const alarm = await this.ctx.storage.getAlarm();
    if (!alarm || alarm > Date.now() + 11000) await this.ctx.storage.setAlarm(Date.now() + 11000);
    return new Response(null, { status: 101, webSocket: client });
  }
  async webSocketMessage(socket, raw) {
    const state = socket.deserializeAttachment();
    if (typeof raw !== 'string' || raw.length > 1_000_000) return socket.close(1009, 'Message too large');
    let msg; try { msg = JSON.parse(raw); } catch { return socket.close(1008, 'Invalid message'); }
    if (!state?.authenticated) {
      if (!this.env.INGEST_TOKEN || Date.now() > state.deadline || msg.type !== 'authenticate' || typeof msg.token !== 'string' || msg.token.length > 4096 || await digest(msg.token) !== await digest(this.env.INGEST_TOKEN)) return socket.close(1008, 'Authentication failed');
      for (const old of this.ctx.getWebSockets()) if (old !== socket && old.deserializeAttachment()?.authenticated) old.close(1000, 'Manager reconnected');
      socket.serializeAttachment({ authenticated: true, key_hash: await digest(this.env.INGEST_TOKEN) });
      socket.send(JSON.stringify({ type: 'connected' }));
      return;
    }
    if (state.key_hash !== await digest(this.env.INGEST_TOKEN)) return socket.close(1008, 'Key rotated');
    if (msg.type === 'ping') { socket.send(JSON.stringify({ type: 'pong' })); return; }
    const pending = this.pending.get(msg.id);
    if (msg.type !== 'result' || !pending || pending.socket !== socket) return;
    this.pending.delete(msg.id);
    clearTimeout(pending.timer);
    pending.resolve(msg.error ? json({ error: 'Obsidian Manager could not read the loop database.' }, 502) : json(msg.data));
  }
  async query(query) {
    const key = await digest(this.env.INGEST_TOKEN);
    const socket = this.ctx.getWebSockets().find(s => s.deserializeAttachment()?.authenticated && s.deserializeAttachment().key_hash === key);
    if (!socket) return json({ error: 'Obsidian Manager is offline. The loop database stays on its host.' }, 503);
    if (this.pending.size >= 20) return json({ error: 'Too many loop queries. Try again shortly.' }, 429);
    const id = crypto.randomUUID();
    return new Promise(resolve => {
      const timer = setTimeout(() => { this.pending.delete(id); resolve(json({ error: 'Obsidian Manager did not respond. Try again.' }, 504)); }, 12000);
      this.pending.set(id, { resolve, timer, socket });
      try { socket.send(JSON.stringify({ type: 'query', id, query })); }
      catch { clearTimeout(timer); this.pending.delete(id); resolve(json({ error: 'Obsidian Manager disconnected.' }, 503)); }
    });
  }
  async alarm() {
    for (const socket of this.ctx.getWebSockets()) {
      const state = socket.deserializeAttachment();
      if (!state?.authenticated && state.deadline <= Date.now()) socket.close(1008, 'Authentication required');
    }
  }
  webSocketClose(socket) {
    for (const [id, p] of this.pending) if (p.socket === socket) {
      clearTimeout(p.timer); p.resolve(json({ error: 'Obsidian Manager disconnected.' }, 503)); this.pending.delete(id);
    }
    socket.close();
  }
  webSocketError(socket) { this.webSocketClose(socket); }
}
