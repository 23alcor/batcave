const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export async function knowledgeUpdatesApi(req, env) {
  if (env.UID) return json({ error: 'Knowledge updates are available only to the owner.' }, 403);
  if (req.method !== 'GET') return json({ error: 'Knowledge updates are read-only.' }, 405);
  if (!env.NTFY_READ_PASSWORD) return json({ error: 'The knowledge update feed needs its ntfy read credentials configured.' }, 503);
  try {
    const response = await fetch('https://ntfy.alcoberlabs.xyz/bat-vault/json?poll=1&since=24h', {
      headers: { authorization: `Basic ${btoa('vault-reader:' + env.NTFY_READ_PASSWORD)}`, 'user-agent': 'Batcave/1.0' },
      redirect: 'manual', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Feed unavailable');
    const messages = (await response.text()).split('\n').filter(line => line.trim()).map(line => JSON.parse(line))
      .filter(m => m.event === 'message' && m.topic === 'bat-vault' && typeof m.id === 'string' && Number.isFinite(m.time) && typeof m.message === 'string')
      .sort((a, b) => b.time - a.time).slice(0, 100)
      .map(m => ({ id: m.id, time: m.time, title: typeof m.title === 'string' ? m.title : 'Bat Vault update', message: m.message }));
    return json({ messages, queried_at: new Date().toISOString() });
  } catch {
    return json({ error: 'Couldn’t read the ntfy update feed. Try again shortly.' }, 502);
  }
}
