import crypto from 'node:crypto';
import { Redis } from '@upstash/redis';
import { AsyncLocalStorage } from 'node:async_hooks';
export const CH = new AsyncLocalStorage();
const isFB = () => CH.getStore() === 'fb';
import RULES from '../rules.json' with { type: 'json' };

export const G = 'https://graph.facebook.com/v23.0';
export const IG_ID = process.env.IG_USER_ID || '17841414983761045';
export const DRY = String(process.env.DRY_RUN || 'true').toLowerCase() !== 'false';
const TOKEN = process.env.IG_ACCESS_TOKEN;
export const redis = new Redis({
  url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
  token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN });

const TEMP = new Set([1, 2, 4, 17, 32, 613]);
export class ApiError extends Error { constructor(m, code, status) { super(m); this.code = code; this.status = status; this.temp = TEMP.has(code) || status >= 500; } }

async function usage(h) {
  const v = h.get('x-app-usage') || h.get('x-business-use-case-usage');
  if (!v) return;
  try { const j = JSON.parse(v); let pct = 0;
    const walk = o => { for (const k in o) { const x = o[k]; if (typeof x === 'number' && /count|cpu|time/.test(k)) pct = Math.max(pct, x); else if (x && typeof x === 'object') walk(x); } };
    walk(j); await redis.set('usage', pct); } catch {}
}
export async function budgetOk() { return Number(await redis.get('usage') || 0) < 90; }

export async function api(path, { method = 'GET', body, token = TOKEN } = {}) {
  const url = path.startsWith('http') ? path : G + path;
  const r = await fetch(url, { method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  await usage(r.headers);
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = j.error || {}; if ([4, 17, 32, 613].includes(e.code)) await redis.set('usage', 100, { ex: 900 }); throw new ApiError(e.message || `HTTP ${r.status}`, e.code, r.status); }
  return j;
}

// Instagram messaging with Facebook login goes through the linked Facebook Page.
export async function page() {
  if (isFB()) return { id: process.env.FB_PAGE_ID, token: process.env.FB_PAGE_TOKEN };
  const c = await redis.get('page'); if (c) return c;
  let v = { id: IG_ID, token: TOKEN };
  try {
    const j = await api(`/me/accounts?fields=id,access_token,instagram_business_account&limit=100`);
    const p = (j.data || []).find(x => x.instagram_business_account?.id === IG_ID);
    if (p) v = { id: p.id, token: p.access_token };
  } catch {} await redis.set('page', v, { ex: 3600 }); return v;
}

export async function log(e) { await redis.lpush('log', JSON.stringify({ t: new Date().toISOString(), ...e })); await redis.ltrim('log', 0, 499); }

export async function startedAt() {
  let s = await redis.get('started_at');
  if (!s) { s = Date.now(); await redis.set('started_at', s); await log({ result: 'started' }); }
  return Number(s);
}

export function verifySig(raw, header) {
  if (!header || !process.env.IG_APP_SECRET) return false;
  const want = 'sha256=' + crypto.createHmac('sha256', process.env.IG_APP_SECRET).update(raw).digest('hex');
  return want.length === header.length && crypto.timingSafeEqual(Buffer.from(want), Buffer.from(header));
}

const norm = s => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/@\w[\w.]*/g, ' ').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
export function match(text, kind, permalink) {
  const t = norm(text), tj = t.replace(/ /g, '');
  for (const r of RULES) {
    if (!r[kind]) continue;
    if (r.posts?.length && kind === 'comments' && !r.posts.some(p => permalink && permalink.startsWith(p.split('?')[0]))) continue;
    for (const k of r.keywords) { const kn = norm(k), kj = kn.replace(/ /g, '');
      if (r.match === 'exact' ? (t === kn || tj === kj) : (` ${t} `.includes(` ${kn} `) || tj.includes(kj))) return { rule: r, keyword: k }; }
  }
  return null;
}
const pick = a => Array.isArray(a) ? (a.length ? a[Math.floor(Math.random() * a.length)] : null) : a;
const fill = (s, v) => s.replace(/\{username\}/g, v.username || '').replace(/\{keyword\}/g, v.keyword || '');

const FOLLOWED = 'I followed';
function msg(text, r) {
  if (r.quick) return { text, quick_replies: [{ content_type: 'text', title: FOLLOWED, payload: 'FOLLOWED:' + r.quick }] };
  if (!r.button_url) return { text };
  return { attachment: { type: 'template', payload: { template_type: 'button', text: text.slice(0, 640), buttons: [{ type: 'web_url', url: r.button_url, title: r.button_title.slice(0, 20) }] } } };
}
async function reply(id, body) {
  if (isFB()) { const p = await page(); return api(`/${id}/comments`, { method: 'POST', token: p.token, body }); }
  return api(`/${id}/replies`, { method: 'POST', body });
}
async function send(recipient, text, r) {
  const p = await page();
  try { return await api(`/${p.id}/messages`, { method: 'POST', token: p.token, body: { recipient, message: msg(text, r) } }); }
  catch (e) { if (e.temp || !r.button_url) throw e;
    const [first, ...rest] = text.split('\n');
    return api(`/${p.id}/messages`, { method: 'POST', token: p.token, body: { recipient, message: { text: [first, r.button_url, ...rest].join('\n') } } }); }
}

// Returns false if it stopped because of the budget (so callers stop the loop).
export async function handleComment(c) {
  if (!(await redis.set(`h:c:${c.id}`, 1, { nx: true, ex: 2592000 }))) return true;
  try {
    if (c.from?.id === IG_ID || c.username === process.env.IG_USERNAME) return true;
    if (c.time && c.time < await startedAt()) return true;
    const m = match(c.text, 'comments', c.permalink); if (!m) return true;
    const cd = `cd:c:${c.from?.id || c.username}:${m.rule.name}`;
    if (await redis.get(cd)) { await log({ user: c.username, text: c.text, rule: m.rule.name, result: 'cooldown' }); return true; }
    if (!(await budgetOk())) { await redis.del(`h:c:${c.id}`); await redis.zadd('q:c', { score: Date.now(), member: JSON.stringify(c) }); await log({ result: 'waiting on budget', user: c.username }); return false; }
    const fbEmail = isFB() && m.rule.follow_gate && m.rule.ask_email;
    const gated = m.rule.follow_gate && !isFB();
    const text = fbEmail ? pick(m.rule.email_message) : gated ? pick(m.rule.gate_message) : [m.rule.message, m.rule.follow_up].filter(Boolean).join('\n\n');
    if (DRY) { await log({ user: c.username, text: c.text, rule: m.rule.name, result: 'DRY RUN would send', msg: text }); return true; }
    try {
      const sent = await send({ comment_id: c.id }, text, (gated || fbEmail) ? (gated ? { quick: m.rule.name } : {}) : m.rule);
      const psid = sent?.recipient_id || c.from?.id;
      if (fbEmail && psid) await redis.set(`stage:${psid}`, JSON.stringify({ rule: m.rule.name, username: c.username, tries: 0 }), { ex: 604800 });
      await redis.set(cd, 1, { ex: 86400 });
      const s = pick(m.rule.success_replies); if (s) await reply(c.id, { message: fill(s, { username: c.username, keyword: m.keyword }) }).catch(() => {});
      await log({ user: c.username, text: c.text, rule: m.rule.name, result: 'sent' });
    } catch (e) {
      if (e.temp) { const n = await redis.incr(`try:${c.id}`); if (n < 3) { await redis.del(`h:c:${c.id}`); await redis.zadd('q:c', { score: Date.now(), member: JSON.stringify(c) }); }
        await log({ user: c.username, rule: m.rule.name, result: 'temporary error, will retry', error: e.message }); return false; }
      const f = pick(m.rule.fallback_replies); if (f) await reply(c.id, { message: fill(f, { username: c.username, keyword: m.keyword }) }).catch(() => {});
      await redis.set(cd, 1, { ex: 86400 });
      await log({ user: c.username, text: c.text, rule: m.rule.name, result: 'DM blocked, public reply posted', error: e.message });
    }
  } catch (e) { await log({ result: 'error', error: e.message }); }
  return true;
}

export async function handleDM(d) {
  if (!(await redis.set(`h:m:${d.id}`, 1, { nx: true, ex: 2592000 }))) return true;
  if (d.from === IG_ID || d.time < await startedAt()) return true;
  const t = (d.text || '').trim().toLowerCase();
  const stage = await redis.get(`stage:${d.from}`);
  if (stage) return emailStep(d, typeof stage === 'string' ? JSON.parse(stage) : stage);
  if (d.payload?.startsWith('FOLLOWED:') || t === FOLLOWED.toLowerCase() || t === 'done' || t === 'followed') {
    const name = d.payload?.slice(9) || await redis.get(`gate:${d.from}`);
    const rule = RULES.find(r => r.name === name) || RULES.find(r => r.follow_gate);
    if (rule) return followCheck(d, rule);
  }
  const m = match(d.text, 'dms'); if (!m) return true;
  if (m.rule.follow_gate && isFB() && m.rule.ask_email) {
    await redis.set(`stage:${d.from}`, JSON.stringify({ rule: m.rule.name, username: d.from, tries: 0 }), { ex: 604800 });
    await send({ id: d.from }, pick(m.rule.email_message), {});
    await log({ user: d.from, text: d.text, rule: m.rule.name, result: 'FB: asked for email' }); return true;
  }
  if (m.rule.follow_gate) {
    if (DRY) { await log({ user: d.from, text: d.text, rule: m.rule.name, result: 'DRY RUN would ask to follow' }); return true; }
    try { await redis.set(`gate:${d.from}`, m.rule.name, { ex: 604800 }); await send({ id: d.from }, pick(m.rule.gate_message), { quick: m.rule.name }); await log({ user: d.from, text: d.text, rule: m.rule.name, result: 'asked to follow' }); }
    catch (e) { await log({ user: d.from, rule: m.rule.name, result: 'DM failed', error: e.message }); }
    return true;
  }
  const cd = `cd:m:${d.from}:${m.rule.name}`; if (await redis.get(cd)) return true;
  if (DRY) { await log({ user: d.from, text: d.text, rule: m.rule.name, result: 'DRY RUN would DM', msg: m.rule.message }); return true; }
  try {
    await send({ id: d.from }, m.rule.message, m.rule);
    if (m.rule.follow_up) await send({ id: d.from }, m.rule.follow_up, {});
    await redis.set(cd, 1, { ex: 600 }); await log({ user: d.from, text: d.text, rule: m.rule.name, result: 'DM sent' });
  } catch (e) { if (e.temp) await redis.del(`h:m:${d.id}`); await log({ user: d.from, rule: m.rule.name, result: 'DM failed', error: e.message }); if (e.temp) return false; }
  return true;
}

export async function drainQueue() {
  const items = await redis.zrange('q:c', 0, 49);
  for (const it of items) { await redis.zrem('q:c', it); const c = typeof it === 'string' ? JSON.parse(it) : it; if (!(await handleComment(c))) break; }
}

async function followCheck(d, rule) {
  // The same tap can arrive twice (webhook and backup check). Handle it once per person.
  if (await redis.get(`done:${d.from}`) || await redis.get(`stage:${d.from}`)) return true;
  if (!(await redis.set(`fc:${d.from}`, 1, { nx: true, ex: 120 }))) return true;
  if (DRY) { await log({ user: d.from, text: d.text, rule: rule.name, result: 'DRY RUN would check follow' }); return true; }
  try {
    const p = await page();
    const u = await api(`/${d.from}?fields=username,is_user_follow_business`, { token: p.token });
    if (u.is_user_follow_business) {
      await redis.del(`gate:${d.from}`);
      if (rule.ask_email) {
        await redis.set(`stage:${d.from}`, JSON.stringify({ rule: rule.name, username: u.username, tries: 0 }), { ex: 604800 });
        await send({ id: d.from }, pick(rule.email_message), {});
        await log({ user: u.username || d.from, rule: rule.name, result: 'followed, asked for email' });
      } else {
        await sendLink(d.from, rule);
        await log({ user: u.username || d.from, text: d.text, rule: rule.name, result: 'followed, link sent' });
      }
    } else {
      await send({ id: d.from }, pick(rule.not_following_message), { quick: rule.name });
      await log({ user: u.username || d.from, text: d.text, rule: rule.name, result: 'not following yet, asked again' });
    }
  } catch (e) { if (e.temp) await redis.del(`h:m:${d.id}`); await log({ user: d.from, rule: rule.name, result: 'follow check failed', error: e.message }); }
  return true;
}

async function sendLink(to, rule) {
  await redis.set(`done:${to}`, 1, { ex: 86400 });
  await send({ id: to }, pick(rule.message), rule);
  if (rule.follow_up) await send({ id: to }, pick(rule.follow_up), {});
}

const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
async function emailStep(d, st) {
  const rule = RULES.find(r => r.name === st.rule); if (!rule) { await redis.del(`stage:${d.from}`); return true; }
  const em = (d.text || '').match(EMAIL)?.[0];
  if (DRY) { await log({ user: st.username || d.from, text: d.text, rule: rule.name, result: 'DRY RUN email step' }); return true; }
  try {
    if (!em && st.tries < 1) {
      await redis.set(`stage:${d.from}`, JSON.stringify({ ...st, tries: st.tries + 1 }), { ex: 604800 });
      await send({ id: d.from }, pick(rule.email_retry_message), {});
      await log({ user: st.username || d.from, text: d.text, rule: rule.name, result: 'no email found, asked again' });
      return true;
    }
    await redis.del(`stage:${d.from}`);
    let ghl = 'no email given';
    if (em) { try { await toGHL(em.toLowerCase(), st.username, rule.name); ghl = 'saved to GHL'; } catch (e) { ghl = 'GHL error: ' + e.message; } }
    await sendLink(d.from, rule);
    await log({ user: st.username || d.from, text: em ? '(email given)' : d.text, rule: rule.name, result: 'link sent, ' + ghl });
  } catch (e) { if (e.temp) await redis.del(`h:m:${d.id}`); await log({ user: d.from, rule: rule.name, result: 'email step failed', error: e.message }); }
  return true;
}

async function toGHL(email, username, word) {
  const key = process.env.GHL_API_KEY, loc = process.env.GHL_LOCATION_ID;
  if (!key || !loc) throw new Error('GHL keys not set');
  const H = { Authorization: `Bearer ${key}`, Version: '2021-07-28', 'Content-Type': 'application/json', Accept: 'application/json' };
  const r = await fetch('https://services.leadconnectorhq.com/contacts/upsert', { method: 'POST', headers: H,
    body: JSON.stringify({ locationId: loc, email, source: isFB() ? 'Facebook auto-DM' : 'Instagram auto-DM', tags: isFB() ? ['facebook-autodm', 'fb-' + word.toLowerCase()] : ['instagram-autodm', 'ig-' + word.toLowerCase()] }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  const id = j.contact?.id;
  if (id) await fetch(`https://services.leadconnectorhq.com/contacts/${id}/notes`, { method: 'POST', headers: H,
    body: JSON.stringify({ body: `${isFB() ? 'Facebook' : 'Instagram'}: ${username || 'unknown'} commented ${word} and joined via the auto-DM.` }) }).catch(() => {});
}
