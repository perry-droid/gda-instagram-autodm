import { redis, DRY } from '../lib/core.js';
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export async function GET(req) {
  if (new URL(req.url).searchParams.get('key') !== process.env.CRON_SECRET) return new Response('Forbidden', { status: 403 });
  const [rows, s, lp, u] = await Promise.all([redis.lrange('log', 0, 99), redis.get('started_at'), redis.get('last_poll'), redis.get('usage')]);
  const tr = rows.map(r => typeof r === 'string' ? JSON.parse(r) : r).map(r => `<tr><td>${esc(r.t)}</td><td>${esc(r.user)}</td><td>${esc(r.text)}</td><td>${esc(r.rule)}</td><td>${esc(r.result)}</td><td>${esc(r.error || r.msg)}</td></tr>`).join('');
  return new Response(`<!doctype html><meta charset=utf-8><title>Auto-DM log</title><style>body{font-family:system-ui;padding:20px}td,th{border-bottom:1px solid #ddd;padding:6px;text-align:left;font-size:14px}</style>
<h1>Auto-DM is running</h1><p>Mode: <b>${DRY ? 'DRY RUN (nothing is sent)' : 'LIVE'}</b><br>Started: ${esc(s ? new Date(Number(s)).toISOString() : 'not yet')}<br>Last backup check: ${esc(lp || 'never')}<br>Meta usage: ${esc(u || 0)}%</p>
<table><tr><th>Time</th><th>User</th><th>Said</th><th>Rule</th><th>Result</th><th>Detail</th></tr>${tr}</table>`, { headers: { 'content-type': 'text/html' } });
}
