import { G } from '../lib/core.js';
// Makes one test call per Facebook permission so Meta's App Review page counts them.
export async function GET(req) {
  if (new URL(req.url).searchParams.get('key') !== process.env.CRON_SECRET) return new Response('Forbidden', { status: 403 });
  const id = process.env.FB_PAGE_ID, pt = process.env.FB_PAGE_TOKEN, ut = process.env.IG_ACCESS_TOKEN;
  const calls = [
    ['pages_show_list', `/me/accounts?fields=id,name`, ut],
    ['business_management', `/me/businesses?fields=id,name`, ut],
    ['pages_manage_metadata', `/${id}/subscribed_apps`, pt],
    ['pages_read_engagement', `/${id}/posts?fields=id,message&limit=3`, pt],
    ['pages_read_engagement (comments)', `/${id}/feed?fields=comments.limit(3){message}&limit=3`, pt],
    ['pages_messaging', `/${id}/conversations?platform=messenger&limit=3`, pt],
  ];
  const out = [];
  for (const [perm, path, tok] of calls) {
    if (!tok) { out.push(`${perm}: no token set`); continue; }
    const r = await fetch(G + path + (path.includes('?') ? '&' : '?') + 'access_token=' + encodeURIComponent(tok));
    const j = await r.json().catch(() => ({}));
    out.push(`${perm}: ${r.ok ? 'OK' : 'failed - ' + (j.error?.message || r.status)}`);
  }
  return new Response('Facebook test calls\n\n' + out.join('\n'), { headers: { 'content-type': 'text/plain' } });
}
