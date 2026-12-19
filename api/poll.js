import { api, redis, IG_ID, handleComment, handleDM, startedAt, budgetOk, page, drainQueue, log } from '../lib/core.js';
export async function GET(req) {
  if (new URL(req.url).searchParams.get('key') !== process.env.CRON_SECRET) return new Response('Forbidden', { status: 403 });
  const t0 = Date.now(); const since = await startedAt(); await redis.set('last_poll', new Date().toISOString());
  try {
    await drainQueue();
    // Comments: only every 5 minutes, to protect the ~200 calls an hour budget.
    if (await redis.set('lock:poll', 1, { nx: true, ex: 290 }) && await budgetOk()) {
      let url = `/${IG_ID}/media?fields=id,permalink,comments_count,timestamp&limit=100`;
      while (url && Date.now() - t0 < 40000) {
        const j = await api(url);
        for (const m of j.data || []) {
          await redis.hset('perma', { [m.id]: m.permalink });
          const prev = Number(await redis.hget('counts', m.id) ?? -1);
          if (prev === m.comments_count) continue;
          await redis.hset('counts', { [m.id]: m.comments_count });
          if (prev === -1) continue; // first sighting: just remember the count
          if (!(await budgetOk())) break;
          const c = await api(`/${m.id}/comments?fields=id,text,username,timestamp,from&limit=50`);
          for (const x of c.data || []) { const t = Date.parse(x.timestamp); if (t < since) break; await handleComment({ ...x, permalink: m.permalink, time: t }); }
        }
        url = j.paging?.next;
      }
    }
    if (await redis.set('lock:dm', 1, { nx: true, ex: 50 }) && await budgetOk()) {
      {
        const p = await page();
        const conv = await api(`/${p.id}/conversations?platform=instagram&fields=id,updated_time,messages.limit(5){id,message,from,created_time}&limit=20`, { token: p.token });
        for (const cv of conv.data || []) for (const m of cv.messages?.data || []) {
          const t = Date.parse(m.created_time); if (t < since) continue;
          await handleDM({ id: m.id, text: m.message, from: m.from?.id, time: t });
        }
      }
    }
  } catch (e) { await log({ result: 'poll error', error: e.message }); }
  return new Response('OK');
}
