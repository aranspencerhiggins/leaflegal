// AutoSEO (getautoseo.com) articles for the Leaflegal blog. AutoSEO POSTs each article to /api/autoseo (webhook); the
// article is cleaned, checked against the house rules and the SRA/LASPO limits, and stored in Supabase (blog_posts).
// /blog and /blog/<slug> are rendered from that table by api/blog-render.js inside the site's own page shell, so new
// posts go live without a rebuild. Images are copied into the public Supabase Storage bucket "blog" (no hotlinking).
import { db, secretKey, SUPABASE_URL } from './platform.js';

export const SITE = 'https://leaflegal.co';

// ---------------------------------------------------------------- practice areas (detected from the article text)
export const AREAS = {
  conveyancing: { name: 'Conveyancing', re: /conveyanc|buying a (house|home|flat|property)|selling a (house|home|flat|property)|remortgag|transfer of equity|exchange of contracts|stamp duty|property purchase|first[- ]time buyer|searches|land registry/gi },
  'lease-extensions': { name: 'Lease extensions', re: /lease extension|leasehold|freehold|ground rent|enfranchis|marriage value|section 42|collective purchase|service charge/gi },
  'family-law': { name: 'Family law', re: /divorce|separation|child arrangement|prenup|pre-nup|financial order|consent order|cohabitation|custody|mediation|spousal|matrimonial|civil partnership/gi },
  'debt-recovery': { name: 'Debt recovery', re: /debt recovery|unpaid invoice|late payment|county court judg|\bccj\b|letter before action|statutory demand|money claim|winding up|enforcement|bailiff/gi },
  licensing: { name: 'Licensing', re: /premises licen|personal licen|alcohol licen|taxi licen|private hire|licensing act|gambling licen|late night|\btens\b|temporary event notice/gi },
  trademarks: { name: 'Trade marks', re: /trade ?marks?|\bipo\b|intellectual property|brand protection|passing off|infring/gi },
  immigration: { name: 'Immigration', re: /immigration|\bvisas?\b|indefinite leave|\bilr\b|settled status|citizenship|naturalis|asylum|home office|sponsor licen|right to remain|deportation|biometric residence/gi },
};
export function detectArea(text) {
  let best = null, n = 0;
  for (const [slug, a] of Object.entries(AREAS)) {
    const c = (text.match(a.re) || []).length;
    if (c > n) { best = slug; n = c; }
  }
  return best;
}

// ---------------------------------------------------------------- compliance gate
// Leaflegal is an introducer. These topics are never published automatically: motoring offences (SRA 5.1(d) referral
// payments), personal injury and clinical negligence (LASPO referral fee ban), claims management (FCA regulated), and
// articles mainly about immigration (Leaflegal only introduces to regulated advisers; set AUTOSEO_ALLOW_IMMIGRATION=1 to
// allow them). A passing mention, such as "we also introduce for immigration", does not hold an article.
const BLOCKS = [
  ['motoring offences', /motoring (offence|offense|law|solicitor|lawyer)s?|drink[- ]?driv|drug[- ]?driv|speeding (fine|ticket|offence|points|charge|course)|penalty points|totting[- ]up|driving ban|disqualified from driving|careless driving|dangerous driving|driving without insurance|exceptional hardship|notice of intended prosecution|single justice procedure/i],
  ['personal injury or clinical negligence', /personal injury|whiplash|clinical negligence|medical negligence|road traffic accident|accident at work|no win,? no fee/i],
  ['claims management', /mis-?sold|ppi claim|claims management|housing disrepair claim|car finance claim|plevin/i],
  ['criminal defence', /criminal (defence|defense|solicitor|lawyer)|police station|arrested|magistrates'? court|crown court/i],
];
const IMMIGRATION = /immigration|\bvisas?\b|indefinite leave|\bilr\b|settled status|british citizenship|naturalis|asylum|home office|sponsor licen|right to remain|deportation|biometric residence/i;
export function holdReason(text, area) {
  for (const [name, re] of BLOCKS) if (re.test(text)) return `Mentions ${name}, which Leaflegal does not publish`;
  if (area === 'immigration' && IMMIGRATION.test(text) && process.env.AUTOSEO_ALLOW_IMMIGRATION !== '1') return 'Immigration article held. Leaflegal only introduces to regulated advisers (set AUTOSEO_ALLOW_IMMIGRATION=1 to allow)';
  return null;
}

// ---------------------------------------------------------------- house style: no colons, semicolons or em dashes in copy
const cap = (s) => s.replace(/^(\s*)([a-z])/, (_, w, c) => w + c.toUpperCase());
export function fixCopy(text, heading = false) {
  const t = String(text ?? '')
    .replace(/&(mdash|#8212|#x2014);/gi, '—').replace(/&(ndash|#8211|#x2013);/gi, '–');
  return t.split(/(&[#a-zA-Z0-9]+;)/).map((part, i) => {
    if (i % 2) return part; // an HTML entity, leave it alone
    let s = part
      .replace(/(\d)\s*[–—]\s*([£$€]?\d)/g, '$1 to $2')
      .replace(/\s*[—–]\s*/g, ', ')
      .replace(/\s*;\s*/g, ', ');
    // a colon followed by a space or the end of the text (times like 10:30 and URLs are untouched)
    s = heading
      ? s.replace(/\s*:(\s+|$)/g, (_, sp) => (sp ? ', ' : ''))
      : s.replace(/\s*:(\s+)(\S)?/g, (_, sp, c) => '. ' + (c ? c.toUpperCase() : '')).replace(/\s*:$/, '.');
    return s;
  }).join('').replace(/,\s*,/g, ',').replace(/\.\s*\./g, '.');
}
export const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const plain = (s, heading) => esc(fixCopy(String(s ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim(), heading));

// ---------------------------------------------------------------- HTML sanitiser (allow-list)
const ALLOWED = new Set(['h2', 'h3', 'h4', 'p', 'ul', 'ol', 'li', 'strong', 'b', 'em', 'i', 'a', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td', 'br', 'figure', 'figcaption', 'img']);
const HEADINGS = new Set(['h2', 'h3', 'h4']);
const attrsOf = (s) => { const o = {}; for (const m of s.matchAll(/([a-zA-Z:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>]+))/g)) o[m[1].toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? ''; return o; };
const unent = (s) => s.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
export function cleanHtml(html) {
  let h = String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|iframe|noscript|svg|form|object|embed|template|head|button|select|textarea)\b[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<h1\b[^>]*>[\s\S]*?<\/h1\s*>/i, '') // the title is already the page's h1
    .replace(/<(\/?)h1\b/gi, '<$1h2')
    .replace(/\s*:\s*<\/(strong|b)>/gi, '</$1>'); // "<strong>Cost:</strong> £500" reads as a label without the colon
  const out = [];
  let heading = 0;
  for (const tok of h.split(/(<[^>]*>)/)) {
    if (!tok) continue;
    const m = tok.match(/^<\s*(\/)?\s*([a-zA-Z0-9]+)([^>]*)>$/);
    if (!m) { if (!tok.startsWith('<')) out.push(fixCopy(tok.replace(/</g, '&lt;'), heading > 0)); continue; }
    const close = !!m[1], tag = m[2].toLowerCase();
    if (!ALLOWED.has(tag)) continue;
    if (HEADINGS.has(tag)) heading += close ? -1 : 1;
    if (close) { out.push(`</${tag}>`); continue; }
    const a = attrsOf(m[3]);
    if (tag === 'a') {
      let href = unent(a.href || '').trim();
      if (href.startsWith(SITE)) href = href.slice(SITE.length) || '/';
      if (/^(\/(?!\/)|#|mailto:)/i.test(href)) out.push(`<a href="${esc(href)}">`);
      else if (/^https?:\/\//i.test(href)) out.push(`<a href="${esc(href)}" rel="noopener nofollow" target="_blank">`);
      else out.push('<a>');
    } else if (tag === 'img') {
      const src = unent(a.src || '').trim();
      if (/^https:\/\//i.test(src)) out.push(`<img src="${esc(src)}" alt="${plain(a.alt)}" loading="lazy"/>`);
    } else out.push(tag === 'br' ? '<br/>' : `<${tag}>`);
  }
  return out.join('')
    .replace(/<a>([\s\S]*?)<\/a>/g, '$1')
    .replace(/<(p|li|h2|h3|h4)>\s*<\/\1>/g, '');
}
export const wordCount = (html) => String(html).replace(/<[^>]+>/g, ' ').split(/\s+/).filter(Boolean).length;

// ---------------------------------------------------------------- images: copy into the public Storage bucket "blog"
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif' };
export async function copyImage(url, path) {
  if (!/^https:\/\//i.test(url || '')) return null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(10000), redirect: 'follow' });
    const type = String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!r.ok || !EXT[type]) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 8 * 1024 * 1024) return null;
    const file = `${path}.${EXT[type]}`;
    const up = await fetch(`${SUPABASE_URL}/storage/v1/object/blog/${file}`, {
      method: 'POST', body: buf, signal: AbortSignal.timeout(15000),
      headers: { apikey: secretKey(), Authorization: `Bearer ${secretKey()}`, 'Content-Type': type, 'x-upsert': 'true', 'Cache-Control': 'max-age=31536000' },
    });
    if (!up.ok) { console.error('autoseo image upload', up.status, (await up.text()).slice(0, 200)); return null; }
    return `${SUPABASE_URL}/storage/v1/object/public/blog/${file}`;
  } catch (e) { console.error('autoseo image', e.message); return null; }
}

// ---------------------------------------------------------------- storage
const COLS = 'slug,title,description,html,faqs,area,keywords,img,img_alt,infographic,read_mins,published_at,updated_at';
// Only posts whose release time has passed are live. Queued posts (published_at in the future, see blog_schedule in
// tools/platform-schema-24.sql) 404 and stay out of lists and the sitemap until then.
const live = () => `status=eq.published&published_at=lte.${encodeURIComponent(new Date().toISOString())}`;
export const getPost = async (slug) => (await db(`blog_posts?slug=eq.${encodeURIComponent(slug)}&${live()}&select=${COLS}&limit=1`))[0] || null;
export const listPosts = (limit = 200) => db(`blog_posts?${live()}&select=slug,title,description,area,img,read_mins,published_at,updated_at&order=published_at.desc&limit=${limit}`);
