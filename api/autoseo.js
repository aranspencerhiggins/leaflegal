// POST /api/autoseo: AutoSEO webhook (getautoseo.com → Connect Site → Webhooks). Events: article.published,
// article.updated, test. Auth: Authorization: Bearer <AUTOSEO_WEBHOOK_SECRET> plus X-AutoSEO-Signature, an HMAC-SHA256
// hex digest of the raw body keyed with the same secret. Replies {"url": "https://leaflegal.co/blog/<slug>"} so AutoSEO
// links the post. New articles are queued, not live at once: 1 to 7 go live per day (blog_schedule, schema-24). A held article (off-limits topic) gets HTTP 422 with the reason, so it shows as failed in AutoSEO.
// Env: AUTOSEO_WEBHOOK_SECRET (required), SUPABASE_SECRET_KEY, AUTOSEO_ALLOW_IMMIGRATION=1 (optional).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { db, allow, rpc } from './_lib/platform.js';
import { SITE, AREAS, detectArea, holdReason, cleanHtml, plain, wordCount, copyImage } from './_lib/autoseo.js';

export const config = { api: { bodyParser: false } };

const readRaw = async (req) => {
  if (req.readable && !req.readableEnded) {
    const chunks = []; for await (const c of req) chunks.push(typeof c === 'string' ? Buffer.from(c) : c);
    if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  }
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (req.body && typeof req.body === 'object') return JSON.stringify(req.body);
  return '';
};
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && timingSafeEqual(x, y); };
const slugify = (s) => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80).replace(/-$/, '');

export default async function handler(req, res) {
  if (req.method === 'GET') return res.json({ ok: true, what: 'AutoSEO webhook for the Leaflegal blog. POST articles here.' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const secret = String(process.env.AUTOSEO_WEBHOOK_SECRET || '').trim();
  if (secret.length < 16) return res.status(503).json({ error: 'AUTOSEO_WEBHOOK_SECRET is not set' });

  const raw = await readRaw(req);
  const bearer = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim();
  if (!same(bearer, secret)) return res.status(401).json({ error: 'Bad token' });
  const sig = String(req.headers['x-autoseo-signature'] || '').trim().replace(/^sha256=/i, '');
  if (sig && !same(sig.toLowerCase(), createHmac('sha256', secret).update(raw).digest('hex'))) return res.status(401).json({ error: 'Bad signature' });
  if (!(await allow('autoseo', 3600, 60))) return res.status(429).json({ error: 'Too many deliveries this hour' });

  let a;
  try { a = JSON.parse(raw || '{}'); } catch { return res.status(400).json({ error: 'Body must be JSON' }); }
  const event = String(a.event || req.headers['x-autoseo-event'] || '');
  if (event === 'test') return res.json({ ok: true, url: `${SITE}/blog` });
  if (!/^article\.(published|updated)$/.test(event)) return res.status(400).json({ error: `Unknown event ${event || '(none)'}` });

  const id = Number(a.id);
  if (!Number.isSafeInteger(id) || id <= 0) return res.status(400).json({ error: 'id is missing' });
  if (!String(a.title || '').trim() || !String(a.content_html || '').trim()) return res.status(400).json({ error: 'title and content_html are required' });
  if (a.languageCode && !/^en\b/i.test(a.languageCode)) return res.status(422).json({ error: 'Only English articles are published on Leaflegal' });

  try {
    const html = cleanHtml(a.content_html);
    const faqs = (Array.isArray(a.faqSchema) ? a.faqSchema : []).slice(0, 20)
      .map((f) => ({ q: plain(f?.question, true), a: plain(f?.answer) })).filter((f) => f.q && f.a);
    const keywords = [].concat(a.keywords || []).map(String).slice(0, 20);
    const text = [a.title, a.metaDescription, keywords.join(' '), html.replace(/<[^>]+>/g, ' '), faqs.map((f) => `${f.q} ${f.a}`).join(' ')].join(' ');
    const area = detectArea(text);
    const hold = holdReason(text, area);

    // one row per AutoSEO article; keep the first slug so links never break, and avoid a clash with another article
    const [cur] = await db(`blog_posts?autoseo_id=eq.${id}&select=id,slug,status,img,src_hero,infographic,src_infographic,published_at&limit=1`);
    let slug = cur?.slug || slugify(a.slug || a.title);
    if (slug.length < 3) slug = `article-${id}`;
    if (!cur) {
      const [clash] = await db(`blog_posts?slug=eq.${encodeURIComponent(slug)}&select=autoseo_id&limit=1`);
      if (clash) slug = `${slug}-${id}`;
    }

    let img = cur?.img || null, infographic = cur?.infographic || null;
    if (!hold) {
      if (a.heroImageUrl && a.heroImageUrl !== cur?.src_hero) img = (await copyImage(a.heroImageUrl, `${slug}/hero-${Date.now()}`)) || a.heroImageUrl;
      if (a.infographicImageUrl && a.infographicImageUrl !== cur?.src_infographic) infographic = (await copyImage(a.infographicImageUrl, `${slug}/infographic-${Date.now()}`)) || a.infographicImageUrl;
    }
    const now = new Date().toISOString();
    const row = {
      autoseo_id: id, slug, title: plain(a.title, true), description: plain(a.metaDescription || ''), html, faqs, area,
      keywords, img, img_alt: plain(a.heroImageAlt || ''), infographic, src_hero: a.heroImageUrl || null, src_infographic: a.infographicImageUrl || null,
      read_mins: Math.max(2, Math.round(wordCount(html) / 220)), status: hold ? 'held' : 'published', hold_reason: hold,
      published_at: cur?.published_at || now, updated_at: now,
    };
    const [saved] = await db('blog_posts?on_conflict=autoseo_id&select=id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=representation', body: row });
    // Drip-feed: a new article (or one coming off hold) is queued for the next free daily slot, 1 to 7 a day
    let releaseAt = row.published_at;
    if (!hold && (!cur || cur.status !== 'published')) releaseAt = await rpc('blog_schedule', { p_id: saved.id });
    await db('audit_log', { method: 'POST', body: { admin: null, action: hold ? 'blog-held' : `blog-${event.split('.')[1]}`, target: slug, detail: { source: 'autoseo', id, title: row.title, hold, area: area && AREAS[area].name, release_at: hold ? null : releaseAt } } }).catch(() => {});
    if (hold) return res.status(422).json({ error: hold, held: true, slug });
    return res.json({ ok: true, url: `${SITE}/blog/${slug}`, scheduled_for: releaseAt });
  } catch (e) {
    console.error('autoseo', e.message);
    return res.status(500).json({ error: 'Could not save the article, please retry' });
  }
}
