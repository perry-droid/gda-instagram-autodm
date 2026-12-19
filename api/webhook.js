import { CH, verifySig, handleComment, handleDM, api, redis, log, drainQueue } from '../lib/core.js';
export async function GET(req) {
  const u = new URL(req.url);
  if (u.searchParams.get('hub.mode') === 'subscribe' && u.searchParams.get('hub.verify_token') === process.env.WEBHOOK_VERIFY_TOKEN)
    return new Response(u.searchParams.get('hub.challenge'), { headers: { 'content-type': 'text/plain' } });
  return new Response('Forbidden', { status: 403 });
}
export async function POST(req) {
  const raw = await req.text();
  const trusted = verifySig(raw, req.headers.get('x-hub-signature-256'));
  if (!trusted) { await log({ result: 'webhook signature did not match, ignored' }); return new Response('ok'); }
  let body; try { body = JSON.parse(raw); } catch { return new Response('ok'); }
  if (body.object === 'page') { await CH.run('fb', () => handleFB(body)); return new Response('ok'); }
  for (const e of body.entry || []) {
    for (const ch of e.changes || []) {
      if (ch.field !== 'comments') continue;
      const v = ch.value || {}; const id = v.id || v.comment_id;
      const mediaId = v.media?.id; let permalink = mediaId ? await redis.hget('perma', mediaId) : null;
      if (mediaId && !permalink) { try { const m = await api(`/${mediaId}?fields=permalink`); permalink = m.permalink; await redis.hset('perma', { [mediaId]: permalink }); } catch {} }
      const t = e.time > 1e12 ? e.time : e.time * 1000;
      await handleComment({ id, text: v.text, username: v.from?.username, from: v.from, permalink, time: t });
    }
    for (const m of e.messaging || []) {
      if (!m.message || m.message.is_echo || !m.message.text) continue;
      const t = m.timestamp > 1e12 ? m.timestamp : m.timestamp * 1000;
      await handleDM({ id: m.message.mid, text: m.message.text, payload: m.message.quick_reply?.payload, from: m.sender.id, time: t });
    }
  }
  await drainQueue();
  return new Response('ok');
}

async function handleFB(body) {
  for (const e of body.entry || []) {
    for (const ch of e.changes || []) {
      const v = ch.value || {};
      if (ch.field !== 'feed' || v.item !== 'comment' || v.verb !== 'add') continue;
      if (v.from?.id === process.env.FB_PAGE_ID) continue;
      const t = (v.created_time || e.time) * 1000;
      await handleComment({ id: v.comment_id, text: v.message, username: v.from?.name, from: v.from, permalink: v.post?.permalink_url, time: t });
    }
    for (const m of e.messaging || []) {
      if (!m.message || m.message.is_echo || !m.message.text) continue;
      if (m.sender.id === process.env.FB_PAGE_ID) continue;
      await handleDM({ id: m.message.mid, text: m.message.text, payload: m.message.quick_reply?.payload, from: m.sender.id, time: m.timestamp });
    }
  }
}
