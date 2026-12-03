// GET /blog, /blog/<slug> and /blog-sitemap.xml (rewrites in vercel.json). Posts come from Supabase blog_posts (filled by
// the AutoSEO webhook, api/autoseo.js) and are put into the site's own page shell, public/blog-shell.html, which
// tools/build_pages.py writes with the real header, footer and styles. public/blog-kit.json carries area names, photos
// and icons from the same build. Pages are cached at the edge for 10 minutes.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { SITE, esc, getPost, listPosts } from './_lib/autoseo.js';

let SHELL = null, KIT = null;
async function load(req) {
  if (SHELL && KIT) return;
  try {
    SHELL = readFileSync(join(process.cwd(), 'public', 'blog-shell.html'), 'utf8');
    KIT = JSON.parse(readFileSync(join(process.cwd(), 'public', 'blog-kit.json'), 'utf8'));
  } catch {
    const base = `https://${req.headers.host || 'leaflegal.co'}`;
    [SHELL, KIT] = await Promise.all([fetch(`${base}/blog-shell.html`).then((r) => r.text()), fetch(`${base}/blog-kit.json`).then((r) => r.json())]);
  }
}

const fmt = (d) => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Europe/London' });
const areaOf = (p) => (p.area && KIT.areas[p.area]) || null;
const imgOf = (p, i = 0) => p.img || (areaOf(p)?.img || KIT.fallback_img)[i % 2] || KIT.fallback_img[0];
const enquire = (p) => (p.area && p.area !== 'immigration' ? `/enquire/${p.area}` : p.area === 'immigration' ? '/enquire/immigration' : '/apply');

function page(title, desc, body, head) {
  return SHELL.split('__BLOG_TITLE__').join(esc(title)).split('__BLOG_DESC__').join(esc(desc))
    .replace(/<meta name="blog-head"\/>[\s\S]*?<meta name="blog-head-end"\/>/, () => head).replace('<div id="blog-body"></div>', () => body);
}
const card = (p, i) => `<a class="ll-pcard" href="/blog/${p.slug}"><img src="${esc(imgOf(p, i))}" alt="" loading="lazy"/><div><span class="ll-gcat">${esc(areaOf(p)?.name || 'Legal guide')}</span><b>${p.title}</b><p>${p.description}</p><span class="ll-gmeta">${p.read_mins} min read</span></div></a>`;

function postPage(p, more) {
  const a = areaOf(p), url = `${SITE}/blog/${p.slug}`, tick = KIT.tick;
  const faq = p.faqs?.length ? `<h2>Questions and answers</h2>` + p.faqs.map((f) => `<h3>${f.q}</h3><p>${f.a}</p>`).join('') : '';
  const infographic = p.infographic ? `<figure><img src="${esc(p.infographic)}" alt="Infographic for ${p.title}" loading="lazy"/></figure>` : '';
  const imm = p.area === 'immigration' ? KIT.imm_note : '';
  const aside = `<aside class="ll-doc-aside"><div class="ll-gside ll-gside-cta"><h2>${a ? `Need ${esc(a.name.toLowerCase())} help?` : 'Need a solicitor?'}</h2>`
    + `<p>Answer a few quick questions and we will introduce you to ${p.area === 'immigration' ? 'a regulated adviser' : 'a specialist firm'}.</p><a href="${enquire(p)}" class="button">Make an Enquiry</a></div>`
    + (a?.links?.length ? `<div class="ll-gside"><h2>${esc(a.name)}</h2><ul>${a.links.map(([h, t]) => `<li><a href="${h}">${esc(t)}</a></li>`).join('')}</ul></div>` : '') + '</aside>';
  const body = `<section class="ll-pagehead ll-hero-split"><div class="ll-hero-grid"><div><nav class="ll-crumbs" aria-label="Breadcrumb"><a href="/blog">Blog</a><span>/</span><span>${esc(a?.name || 'Legal guide')}</span></nav>`
    + `<h1>${p.title}</h1><p class="ll-lead">${p.description}</p><ul class="ll-hero-ticks"><li>${tick}${p.read_mins} min read</li><li>${tick}General information, not advice</li></ul>`
    + `<div class="ll-head-btns"><a href="${enquire(p)}" class="button"><div>Make an Enquiry</div></a><a href="/blog" class="ll-ghost-light">All articles</a></div></div>`
    + `<div class="ll-hero-media"><img src="${esc(imgOf(p))}" alt="${p.img_alt || ''}" loading="eager" fetchpriority="high"/></div></div></section>`
    + `<section class="ll-docsec"><div class="ll-doc-wrap"><div class="cs-docmain"><div class="ll-doc">${p.html}${infographic}${faq}${imm}`
    + `<p class="ll-disclaimer">This article is general information, not legal advice. Leaflegal is an introduction service, not a law firm. A solicitor can advise on your own situation.</p>`
    + `<p class="ll-pubdate" style="margin:28px 0 0;font-size:12px;color:#6b7280">Added <time datetime="${p.published_at}">${fmt(p.published_at)}</time></p></div></div>${aside}</div></section>`
    + (more.length ? `<section class="section cs-sec"><div class="container---main"><div class="vertical-section-content"><h2 class="cs-h2 cs-center">More from the blog</h2><div class="ll-ggrid cs-gg">${more.map(card).join('')}</div></div></div></section>` : '');
  const ld = [{ '@context': 'https://schema.org', '@type': 'BlogPosting', headline: p.title, description: p.description, datePublished: p.published_at, dateModified: p.updated_at,
    image: imgOf(p).startsWith('http') ? imgOf(p) : SITE + imgOf(p), author: { '@type': 'Organization', name: 'Leaflegal' },
    publisher: { '@type': 'Organization', name: 'Leaflegal', legalName: 'Vertical Brands Ltd' }, mainEntityOfPage: url },
  { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Blog', item: `${SITE}/blog` }, { '@type': 'ListItem', position: 2, name: p.title, item: url }] }];
  if (p.faqs?.length) ld.push({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: p.faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })) });
  const head = `<link rel="canonical" href="${url}"/>` + ld.map((x) => `<script type="application/ld+json">${JSON.stringify(x).replace(/</g, '\\u003c')}</script>`).join('');
  return page(`${p.title} | Leaflegal`, p.description, body, head);
}

function hubPage(posts) {
  const body = `<section class="ll-pagehead"><div class="ll-pagehead-in"><h1>Blog</h1><p class="ll-lead">Plain English articles on property, family, business and the law. General information, not legal advice.</p></div></section>`
    + `<section class="ll-docsec"><div class="ll-guides">${posts.length ? `<div class="ll-ggrid">${posts.map(card).join('')}</div>` : '<p class="ll-lead" style="text-align:center">New articles are on their way. In the meantime, our <a href="/guides">guides</a> cover the most common questions.</p>'}</div></section>`;
  const head = `<link rel="canonical" href="${SITE}/blog"/>` + (posts.length ? '' : '<meta name="robots" content="noindex"/>');
  return page('Legal Blog for Property, Family and Business | Leaflegal', 'Plain English articles on conveyancing, family law, debt recovery, licensing, leases and trade marks. General information, not legal advice.', body, head);
}

export default async function handler(req, res) {
  const q = req.query || {};
  try {
    if (q.sitemap) {
      const posts = await listPosts(1000);
      res.setHeader('Content-Type', 'application/xml; charset=utf-8');
      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
      return res.send('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">'
        + (posts.length ? `<url><loc>${SITE}/blog</loc></url>` : '') + posts.map((p) => `<url><loc>${SITE}/blog/${p.slug}</loc><lastmod>${p.updated_at.slice(0, 10)}</lastmod></url>`).join('') + '</urlset>\n');
    }
    await load(req);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    const slug = String(q.slug || '');
    if (slug) {
      const p = /^[a-z0-9-]{1,100}$/.test(slug) ? await getPost(slug) : null;
      if (!p) { res.setHeader('Cache-Control', 'public, s-maxage=60'); return res.status(404).send(page('Page Not Found | Leaflegal', 'The article you were looking for could not be found.', '<section class="ll-pagehead"><div class="ll-pagehead-in"><h1>We can’t find that article</h1><p class="ll-lead">It may have moved. See <a href="/blog" style="color:inherit">all articles</a>.</p></div></section>', '<meta name="robots" content="noindex"/>')); }
      const others = (await listPosts(12)).filter((x) => x.slug !== slug);
      const same = others.filter((x) => x.area === p.area);
      res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
      return res.send(postPage(p, [...same, ...others.filter((x) => x.area !== p.area)].slice(0, 3)));
    }
    res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=86400');
    return res.send(hubPage(await listPosts()));
  } catch (e) {
    console.error('blog-render', e.message);
    res.setHeader('Cache-Control', 'no-store');
    return res.status(500).send('Sorry, the blog is unavailable right now. Please try again shortly.');
  }
}
