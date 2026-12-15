/* Allarbaa.cloud - Cloudflare Pages Worker (Production Ready & Fully Audited)
   Author: Ticher
   Domain: https://allarbaa.cloud
   Bindings required in Cloudflare Dashboard:
     - KV Namespace Binding: BLOG
     - Environment Variable: ADMIN_PASSWORD (in Pages > Settings > Environment variables)

   SEO / safety update:
     - slug + excerpt + url stored on every post; /p/:slug redirects to /p/:id
     - related posts (by tags) on every article page and in GET /api/posts/:id
     - full per-post metadata (title, description, canonical, OG, Twitter, JSON-LD) in server HTML
     - homepage gets crawlable "Popular reads" links; sitemap has lastmod + images
     - owner visits are never counted (admin key, x-no-hit / x-admin-visit headers, or admin cookie)
     - custom code is injected on the server only (the page no longer injects it a second time)
     - wrong admin keys are rate limited per IP

   Growth update:
     - /archive, /tags, /tag/:tag, /store, /tools, /tools/:tool pages built on the server (crawlable)
     - scheduled publishing (publishAt), product cards [[card:...]], paged backup/restore API
*/

const DEFAULT_SITE = 'https://allarbaa.cloud';
const NAME = 'Allarbaa.cloud';
const AUTHOR_NAME = 'Ticher';
const ID_RE = /^[a-z0-9][a-z0-9-]{2,90}$/;
const CPAGE_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,70}$/;
const BOT_RE = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|uptime|curl|wget|bytespider/i;
const RX_TYPES = ['helpful', 'fire', 'applause', 'heart'];
const LOGIN_MAX_FAILS = 8; // wrong admin keys allowed per IP ...
const LOGIN_WINDOW = 900; // ... within this many seconds
// Cookie that marks the owner's browser so direct page visits are never counted
const ADMIN_COOKIE = 'allarbaa_admin=1; Path=/; Max-Age=31536000; Secure; HttpOnly; SameSite=Lax';

function hashStr(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
}

const HEAD_RE = /<!--SEO_HEAD_START-->[\s\S]*?<!--SEO_HEAD_END-->/;

const DEFAULTS = {
  social: { fb: '', wa: 'https://wa.me/2347069444260', ig: '', x: '', yt: '', li: '', tt: '', tg: '', coffee: '' },
  payments: [],
  customCode: { css: '', head: '', bodyHtml: '', bodyStart: '', html: '', bodyJs: '' },
  authorBio: 'Ticher — Software engineer, researcher, and author dedicated to practical tech blogging, health research, and digital publishing.',
  email: 'ticher218@gmail.com',
  waChannel: '',
  logo: '',
  stores: {
    amazon: { link: 'https://www.amazon.com/?tag=3eesher216-20', id: '3eesher216-20', img: 0 },
    jumia: { link: 'https://www.jumia.com.ng/', id: '', img: 0 },
    konga: { link: 'https://www.konga.com/', id: '', img: 0 }
  },
  customStores: [],
  phones: ['+2347069444260', '+2349017668973'],
  announcement: { enabled: false, text: '', url: '', tone: 'gold' },
  toolsConfig: {
    disabledTools: [],
    featuredTools: ['stars', 'zakat', 'prayer', 'wafq', 'asma'],
    nisab: {
      NGN: { gold: 145000, silver: 1850 },
      USD: { gold: 85, silver: 1.05 },
      SAR: { gold: 320, silver: 3.95 },
      EUR: { gold: 79, silver: 0.98 },
      GBP: { gold: 67, silver: 0.83 }
    },
    toolsAdHtml: ''
  }
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate, max-age=0',
      'access-control-allow-origin': '*'
    }
  });

const esc = (s) =>
  String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const safeUrl = (u) => {
  try {
    const x = new URL(String(u).trim());
    return x.protocol === 'http:' || x.protocol === 'https:' ? x.href : '';
  } catch (e) {
    return '';
  }
};

const normUrl = (u) => {
  u = String(u || '').trim().slice(0, 500);
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
  return safeUrl(u);
};

function render(text) {
  let s = esc(String(text || '').replace(/\r\n?/g, '\n'));
  const blocks = [];
  s = s.replace(/```([\s\S]*?)```/g, (m, c) => {
    blocks.push(c.replace(/^\n+|\n+$/g, ''));
    return '\n\n@@CODE' + (blocks.length - 1) + '@@\n\n';
  });
  const cards = [];
  s = s.replace(/\[\[card:([^\]]+)\]\]/g, (m, inner) => {
    const c = cardParts(inner.replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>'));
    if (!c) return '';
    cards.push(c);
    return '\n\n@@CARD' + (cards.length - 1) + '@@\n\n';
  });
  s = s.replace(/\[\[btn:([^|\]]+)\|([^\]]+)\]\]/g, (m, label, u) => {
    const href = safeUrl(u.replace(/&amp;/g, '&'));
    return href
      ? `\n\n<a class="aff-btn" href="${esc(href)}" target="_blank" rel="sponsored nofollow noopener">${label.trim()}</a>\n\n`
      : label;
  });
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (m, label, u) => {
    const href = safeUrl(u.replace(/&amp;/g, '&'));
    return href ? `<a href="${esc(href)}" target="_blank" rel="sponsored nofollow noopener">${label}</a>` : label;
  });
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  return s
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => {
      const cm = b.match(/^@@CODE(\d+)@@$/);
      if (cm) return `<pre><code>${blocks[+cm[1]] || ''}</code></pre>`;
      const cd = b.match(/^@@CARD(\d+)@@$/);
      if (cd) return productCardHtml(cards[+cd[1]], false);
      return /^## /.test(b) ? `<h3>${b.slice(3)}</h3>` : `<p>${b.replace(/\n/g, '<br>')}</p>`;
    })
    .join('\n');
}

const excerpt = (t, n = 160) =>
  Array.isArray(t) ? excerptText(t[0] || '', n) : excerptText(t, n);

const excerptText = (t, n = 160) =>
  String(t || '')
    .replace(/```[\s\S]*?```/g, '')
    .replace(/\[\[(?:btn|card):[^\]]*\]\]/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*#]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);

// Short, clean description for meta tags (cuts on a word boundary)
function makeExcerpt(text, length = 160) {
  const t = Array.isArray(text) ? text[0] || '' : text;
  const s = excerptText(t, 100000);
  if (s.length <= length) return s;
  let cut = s.slice(0, length);
  const sp = cut.lastIndexOf(' ');
  if (sp > length * 0.6) cut = cut.slice(0, sp);
  return cut.replace(/[\s,;:.\-]+$/, '') + '\u2026';
}

// URL-friendly slug from a title (ASCII only, max ~60 chars, whole words)
function slugify(text) {
  let s = String(text || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/['\u2019`]/g, '')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (s.length > 60) {
    s = s.slice(0, 60);
    const i = s.lastIndexOf('-');
    if (i > 20) s = s.slice(0, i);
  }
  return s.replace(/-+$/, '');
}

function uniqueSlug(idx, base, selfId) {
  if (!base || base.length < 3) return '';
  let s = base;
  let n = 2;
  while (idx.some((p) => (p.slug === s || p.id === s) && p.id !== selfId)) s = base.slice(0, 55) + '-' + n++;
  return s;
}

// Related posts: most shared tags first, newest as tie-breaker (also fills with latest posts)
async function getRelatedPosts(env, cur, limit = 4) {
  if (!env.BLOG || !cur) return [];
  const tags = new Set((cur.tags || []).map((t) => String(t).toLowerCase()));
  const pool = (await getIndex(env)).filter((p) => p.id !== cur.id && p.type !== 'product' && isLive(p));
  return pool
    .map((p) => ({ p, s: (p.tags || []).filter((t) => tags.has(String(t).toLowerCase())).length }))
    .sort((a, b) => b.s - a.s || new Date(b.p.date || 0) - new Date(a.p.date || 0))
    .slice(0, limit)
    .map(({ p }) => ({ id: p.id, slug: p.slug || '', title: p.title, excerpt: p.excerpt || '', type: p.type, imgCount: p.imgCount || 0 }));
}

const makeId = (title) => {
  const slug = title
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\x00-\x7f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return Date.now().toString(36) + (slug ? '-' + slug : '');
};

// constant-time string compare
const safeEqual = (a, b) => {
  a = String(a);
  b = String(b);
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
};

const authed = (request, env) => {
  const k = request.headers.get('x-admin-key') || '';
  return !!env.ADMIN_PASSWORD && safeEqual(k, env.ADMIN_PASSWORD);
};

const hasAdminCookie = (request) => /(?:^|;\s*)allarbaa_admin=1(?:;|$)/.test(request.headers.get('cookie') || '');

// Real visitors only: never count the owner, bots, or flagged requests
const skipCount = (request, env) => {
  if (authed(request, env)) return true;
  if (hasAdminCookie(request)) return true;
  const hd = request.headers;
  if (hd.get('x-no-count') === '1' || hd.get('x-no-hit') === '1' || hd.get('x-admin-visit') === '1') return true;
  const ua = hd.get('user-agent') || '';
  if (!ua || BOT_RE.test(ua)) return true;
  return false;
};

// Brute-force guard: count wrong admin keys per IP in KV (auto-expires)
async function isBlocked(env, ip) {
  if (!env.BLOG) return false;
  try {
    return (parseInt((await env.BLOG.get('rl:' + ip)) || '0', 10) || 0) >= LOGIN_MAX_FAILS;
  } catch (e) {
    return false;
  }
}
async function noteFail(env, ip) {
  if (!env.BLOG) return;
  try {
    const n = (parseInt((await env.BLOG.get('rl:' + ip)) || '0', 10) || 0) + 1;
    await env.BLOG.put('rl:' + ip, String(n), { expirationTtl: LOGIN_WINDOW });
  } catch (e) {}
}

async function incrementPostView(env, id) {
  if (!env.BLOG || !ID_RE.test(id)) return 0;
  try {
    const raw = await env.BLOG.get(`post:${id}`);
    if (!raw) return 0;
    const p = JSON.parse(raw);
    const newViews = (parseInt(p.views, 10) || 0) + 1;
    p.views = newViews;
    await env.BLOG.put(`post:${id}`, JSON.stringify(p));

    const idx = await getIndex(env);
    const j = idx.findIndex((x) => x.id === id);
    if (j >= 0) {
      idx[j].views = newViews;
      await env.BLOG.put('index', JSON.stringify(idx));
    }
    return newViews;
  } catch (err) {
    return 0;
  }
}

async function getIndex(env) {
  try {
    const data = await env.BLOG.get('index');
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

async function putIndex(env, idx) {
  idx.sort((a, b) => (new Date(b.date || 0) > new Date(a.date || 0) ? 1 : -1));
  await env.BLOG.put('index', JSON.stringify(idx));
}

async function getCpagesIndex(env) {
  try {
    const data = await env.BLOG.get('cpages:index');
    return data ? JSON.parse(data) : [];
  } catch (e) {
    return [];
  }
}

async function putCpagesIndex(env, list) {
  list.sort((a, b) => (new Date(b.updated || b.created || 0) > new Date(a.updated || a.created || 0) ? 1 : -1));
  await env.BLOG.put('cpages:index', JSON.stringify(list));
}

async function saveCpage(env, body, targetSlug) {
  const title = String(body.title || '').trim().slice(0, 140);
  let slug = String(targetSlug || body.slug || slugify(title) || '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 70);
  if (!slug || !CPAGE_SLUG_RE.test(slug)) return { error: 'invalid_slug' };
  const reserved = ['api', 'admin', 'tools', 'archive', 'tags', 'tag', 'store', 'p', 'page', 'pages', 'terms', 'disclaimer', 'affiliate-disclosure', 'sitemap', 'robots', 'feed'];
  if (reserved.includes(slug)) slug = slug + '-page';
  if (!title) return { error: 'missing_title' };
  const html = String(body.html || '').slice(0, 4500000);
  const css = String(body.css || '').slice(0, 1500000);
  const js = String(body.js || '').slice(0, 1500000);
  if (!html.trim() && !css.trim() && !js.trim()) return { error: 'empty_code' };
  const desc = String(body.desc || '').trim().slice(0, 260);
  const badge = String(body.badge || 'Page').trim().slice(0, 32) || 'Page';
  const status = body.status === 'draft' ? 'draft' : 'published';
  const showOnHome = body.showOnHome !== false;
  const showNavBar = body.showNavBar !== false;
  let prev = null;
  try {
    const raw = await env.BLOG.get(`cpage:${slug}`);
    if (raw) prev = JSON.parse(raw);
  } catch (e) {}
  const now = new Date().toISOString();
  const page = {
    slug,
    url: `/page/${slug}`,
    title,
    desc,
    badge,
    status,
    showOnHome,
    showNavBar,
    html,
    css,
    js,
    created: (prev && prev.created) || now,
    updated: now
  };
  await env.BLOG.put(`cpage:${slug}`, JSON.stringify(page));
  const idx = await getCpagesIndex(env);
  const summary = {
    slug,
    url: `/page/${slug}`,
    title,
    desc,
    badge,
    status,
    showOnHome,
    showNavBar,
    created: page.created,
    updated: now,
    bytes: html.length + css.length + js.length
  };
  const i = idx.findIndex((x) => x.slug === slug);
  if (i >= 0) idx[i] = summary;
  else idx.unshift(summary);
  await putCpagesIndex(env, idx);
  return { page };
}

async function getRx(env, id) {
  const out = {};
  let r = {};
  try {
    r = JSON.parse((await env.BLOG.get('rx:' + id)) || '{}');
  } catch (e) {}
  RX_TYPES.forEach((t) => (out[t] = Math.max(0, parseInt(r[t], 10) || 0)));
  return out;
}

async function getSettings(env) {
  let s = {};
  try {
    s = JSON.parse((await env.BLOG.get('settings')) || '{}');
  } catch (e) {}
  const stores = {};
  for (const k of Object.keys(DEFAULTS.stores)) {
    let v = s.stores && s.stores[k];
    if (typeof v === 'string') v = { link: v };
    stores[k] = { ...DEFAULTS.stores[k], ...(v || {}) };
  }
  let payments = Array.isArray(s.payments) ? s.payments : [];
  if (!payments.length && s.bank && s.bank.number) {
    payments = [{ type: 'bank', label: s.bank.bankName || 'Bank transfer', value: [s.bank.number, s.bank.name].filter(Boolean).join(' \u2014 ') }];
  }
  return {
    social: { ...DEFAULTS.social, ...(s.social || {}) },
    stores,
    customStores: Array.isArray(s.customStores) ? s.customStores : [],
    phones: Array.isArray(s.phones) ? s.phones : DEFAULTS.phones,
    payments,
    customCode: { ...DEFAULTS.customCode, ...(s.customCode || {}) },
    authorBio: typeof s.authorBio === 'string' ? s.authorBio : DEFAULTS.authorBio,
    email: typeof s.email === 'string' ? s.email : DEFAULTS.email,
    // an old placeholder link that was never a real channel is ignored
    waChannel: typeof s.waChannel === 'string' && !/0029Va9Allarbaa/.test(s.waChannel) ? s.waChannel : DEFAULTS.waChannel,
    logo: typeof s.logo === 'string' ? s.logo : '',
    announcement: {
      enabled: !!(s.announcement && s.announcement.enabled),
      text: String((s.announcement && s.announcement.text) || '').slice(0, 240),
      url: String((s.announcement && s.announcement.url) || '').slice(0, 300),
      tone: ['gold', 'blue', 'emerald'].includes(s.announcement && s.announcement.tone) ? s.announcement.tone : 'gold'
    },
    toolsConfig: {
      disabledTools: Array.isArray(s.toolsConfig && s.toolsConfig.disabledTools) ? s.toolsConfig.disabledTools : [],
      featuredTools: Array.isArray(s.toolsConfig && s.toolsConfig.featuredTools) ? s.toolsConfig.featuredTools : DEFAULTS.toolsConfig.featuredTools,
      nisab: {
        NGN: { ...DEFAULTS.toolsConfig.nisab.NGN, ...((s.toolsConfig && s.toolsConfig.nisab && s.toolsConfig.nisab.NGN) || {}) },
        USD: { ...DEFAULTS.toolsConfig.nisab.USD, ...((s.toolsConfig && s.toolsConfig.nisab && s.toolsConfig.nisab.USD) || {}) },
        SAR: { ...DEFAULTS.toolsConfig.nisab.SAR, ...((s.toolsConfig && s.toolsConfig.nisab && s.toolsConfig.nisab.SAR) || {}) },
        EUR: { ...DEFAULTS.toolsConfig.nisab.EUR, ...((s.toolsConfig && s.toolsConfig.nisab && s.toolsConfig.nisab.EUR) || {}) },
        GBP: { ...DEFAULTS.toolsConfig.nisab.GBP, ...((s.toolsConfig && s.toolsConfig.nisab && s.toolsConfig.nisab.GBP) || {}) }
      },
      toolsAdHtml: String((s.toolsConfig && s.toolsConfig.toolsAdHtml) || '')
    }
  };
}

const HANDLE = {
  fb: (h) => 'https://facebook.com/' + h,
  ig: (h) => 'https://instagram.com/' + h,
  x: (h) => 'https://x.com/' + h,
  yt: (h) => 'https://youtube.com/@' + h,
  li: (h) => 'https://linkedin.com/in/' + h,
  tt: (h) => 'https://tiktok.com/@' + h,
  tg: (h) => 'https://t.me/' + h
};

const dataUrlOk = (s, max) => typeof s === 'string' && /^data:image\/(jpeg|png|webp);base64,/.test(s) && s.length < max;
const PAY_TYPES = ['bank', 'ussd', 'paypal', 'stripe', 'wallet', 'other'];
const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/;

function cleanSettings(b, existing) {
  const has = (k) => Object.prototype.hasOwnProperty.call(b, k);
  const out = { social: {}, stores: {}, phones: [] };
  const src = (b && b.social) || {};
  for (const k of Object.keys(DEFAULTS.social)) {
    const v = String(src[k] || '').trim().slice(0, 300);
    if (!v) {
      out.social[k] = '';
    } else if (k === 'coffee') {
      out.social[k] = normUrl(v);
    } else if (k === 'wa' && !/^https?:\/\//i.test(v) && /^[+\d\s()-]{6,}$/.test(v)) {
      out.social[k] = 'https://wa.me/' + v.replace(/\D/g, '');
    } else if (
      HANDLE[k] &&
      !/^https?:\/\//i.test(v) &&
      !/[\/]/.test(v) &&
      !/^www\./i.test(v) &&
      !/\.(com|net|org|me|tv|be|co|io|app|link)$/i.test(v) &&
      /^@?[A-Za-z0-9._-]{2,60}$/.test(v)
    ) {
      out.social[k] = HANDLE[k](v.replace(/^@/, ''));
    } else {
      out.social[k] = normUrl(v);
    }
  }
  const st = (b && b.stores) || {};
  for (const k of Object.keys(DEFAULTS.stores)) {
    const o = st[k] || {};
    out.stores[k] = {
      link: normUrl(o.link) || DEFAULTS.stores[k].link,
      id: String(o.id || (k === 'amazon' ? '3eesher216-20' : '')).replace(/[^A-Za-z0-9._-]/g, '').slice(0, 60),
      img: (existing && existing.stores[k] && existing.stores[k].img) || 0
    };
  }
  out.customStores = (Array.isArray(b.customStores) ? b.customStores : (existing && existing.customStores) || [])
    .slice(0, 20)
    .map((s) => ({
      name: String((s && s.name) || '').trim().slice(0, 60),
      link: normUrl((s && s.link) || ''),
      id: String((s && s.id) || '').trim().replace(/[^A-Za-z0-9._-]/g, '').slice(0, 60)
    }))
    .filter((s) => s.name && s.link);
  if (has('phones')) {
    const ph = (Array.isArray(b.phones) ? b.phones : []).slice(0, 5);
    out.phones = ph.map((p) => String(p).replace(/[^0-9+ ()-]/g, '').trim().slice(0, 20)).filter(Boolean);
  } else out.phones = existing.phones;

  if (has('payments')) {
    out.payments = (Array.isArray(b.payments) ? b.payments : [])
      .slice(0, 12)
      .map((p) => ({
        type: PAY_TYPES.includes(p && p.type) ? p.type : 'other',
        label: String((p && p.label) || '').trim().slice(0, 60),
        value: String((p && p.value) || '').trim().slice(0, 300)
      }))
      .filter((p) => p.label || p.value);
  } else out.payments = existing.payments;

  if (has('customCode')) {
    const cc = b.customCode || {};
    out.customCode = {
      css: String(cc.css || ''),
      head: String(cc.head || ''),
      bodyStart: String(cc.bodyStart || ''),
      html: String(cc.html || ''),
      // legacy field: dropped once the new boxes are used, so nothing is injected twice
      bodyHtml: 'bodyStart' in cc || 'html' in cc ? '' : String(cc.bodyHtml || cc.body || ''),
      bodyJs: String(cc.bodyJs || '')
    };
  } else out.customCode = existing.customCode;

  out.authorBio = has('authorBio') ? String(b.authorBio || '').trim().slice(0, 800) : existing.authorBio;

  if (has('email')) {
    const e = String(b.email || '').trim().slice(0, 200);
    out.email = EMAIL_RE.test(e) ? e : existing.email;
  } else out.email = existing.email;

  out.waChannel = has('waChannel') ? normUrl(b.waChannel) : existing.waChannel;

  if (has('logo')) {
    if (b.logo === '' || b.logo === null) out.logo = '';
    else out.logo = dataUrlOk(b.logo, 500000) ? b.logo : existing.logo;
  } else out.logo = existing.logo;

  if (has('announcement')) {
    const an = b.announcement || {};
    out.announcement = {
      enabled: !!an.enabled,
      text: String(an.text || '').trim().slice(0, 240),
      url: an.url ? normUrl(an.url) : '',
      tone: ['gold', 'blue', 'emerald'].includes(an.tone) ? an.tone : 'gold'
    };
  } else out.announcement = existing.announcement || DEFAULTS.announcement;

  if (has('toolsConfig')) {
    const tc = b.toolsConfig || {};
    const nis = {};
    const baseNis = (existing && existing.toolsConfig && existing.toolsConfig.nisab) || DEFAULTS.toolsConfig.nisab;
    for (const cur of ['NGN', 'USD', 'SAR', 'EUR', 'GBP']) {
      const srcN = (tc.nisab && tc.nisab[cur]) || baseNis[cur] || DEFAULTS.toolsConfig.nisab[cur];
      const g = parseFloat(srcN && srcN.gold);
      const sv = parseFloat(srcN && srcN.silver);
      nis[cur] = {
        gold: g > 0 ? g : DEFAULTS.toolsConfig.nisab[cur].gold,
        silver: sv > 0 ? sv : DEFAULTS.toolsConfig.nisab[cur].silver
      };
    }
    out.toolsConfig = {
      disabledTools: (Array.isArray(tc.disabledTools) ? tc.disabledTools : []).map((x) => String(x || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 30)).filter(Boolean).slice(0, 40),
      featuredTools: (Array.isArray(tc.featuredTools) ? tc.featuredTools : []).map((x) => String(x || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 30)).filter(Boolean).slice(0, 12),
      nisab: nis,
      toolsAdHtml: String(tc.toolsAdHtml || '').slice(0, 10000)
    };
  } else out.toolsConfig = existing.toolsConfig || DEFAULTS.toolsConfig;

  return out;
}

function imgResponse(v) {
  const c = v.indexOf(',');
  const mime = v.slice(5, v.indexOf(';'));
  const bin = atob(v.slice(c + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Response(arr, { headers: { 'content-type': mime, 'cache-control': 'public, max-age=31536000, immutable' } });
}

async function savePost(env, body, id, existing) {
  const title = String(body.title || '').trim().slice(0, 200);
  const type = body.type === 'book' || body.type === 'product' ? body.type : 'blog';
  const status = body.status === 'draft' ? 'draft' : 'published';
  let content = '';
  let pages = [];
  if (type === 'book') {
    pages = (Array.isArray(body.pages) ? body.pages : [])
      .map((pg) => String(pg || '').replace(/\r\n?/g, '\n').trim().slice(0, 30000))
      .filter((pg) => pg.length)
      .slice(0, 300);
  } else {
    content = String(body.content || '').replace(/\r\n?/g, '\n').trim().slice(0, 60000);
  }
  const link = body.link ? normUrl(body.link) : '';
  const codeLink = type !== 'product' && body.codeLink ? normUrl(body.codeLink) : '';
  if (!title) return { error: 'missing_fields' };
  if (type === 'blog' && !content) return { error: 'missing_fields' };
  if (type === 'product' && !link) return { error: 'missing_fields' };
  if (type === 'book' && !pages.length && status === 'published') return { error: 'missing_fields' };
  const store = type === 'product' && ['amazon', 'jumia', 'konga', 'other'].includes(body.store) ? body.store : '';
  const price = type === 'product' || type === 'book' ? String(body.price || '').trim().slice(0, 40) : '';
  const tags =
    type === 'product'
      ? []
      : (Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(','))
          .map((t) => String(t || '').trim().slice(0, 28))
          .filter(Boolean)
          .slice(0, 10);
  const now = new Date().toISOString();
  id = id || makeId(title);
  const idx = await getIndex(env);
  const slug = (existing && existing.slug) || uniqueSlug(idx, slugify(title), id);
  const exc = makeExcerpt(type === 'book' ? pages : content, 160);
  // scheduled publishing: a future time keeps the post hidden until then (no timer needed)
  let publishAt = existing && existing.publishAt ? existing.publishAt : '';
  if (Object.prototype.hasOwnProperty.call(body, 'publishAt')) {
    const d = body.publishAt ? new Date(body.publishAt) : null;
    publishAt = d && !isNaN(d) ? d.toISOString() : '';
  }
  let date = existing ? existing.date : now;
  if (publishAt) date = publishAt;
  else if (existing && existing.publishAt) date = now;
  const cards = type === 'product' ? [] : parseCards(type === 'book' ? pages.join('\n\n') : content);

  let imgCount = existing ? existing.imgCount || 0 : 0;
  if (Array.isArray(body.images)) {
    const imgs = body.images.slice(0, 4).filter((s) => dataUrlOk(s, 2000000));
    for (let n = 0; n < (existing ? existing.imgCount || 0 : 0); n++) await env.BLOG.delete(`img:${id}:${n}`);
    for (let n = 0; n < imgs.length; n++) await env.BLOG.put(`img:${id}:${n}`, imgs[n]);
    imgCount = imgs.length;
  }

  const views = existing ? (parseInt(existing.views, 10) || 0) : 0;
  const metaDesc = String(body.metaDesc || '').trim().slice(0, 180);
  const postLang = ['en', 'ha', 'ar'].includes(body.postLang) ? body.postLang : ((existing && existing.postLang) || 'en');
  const altSlug = String(body.altSlug || '').trim().replace(/[^a-zA-Z0-9/_-]/g, '').slice(0, 120);
  const bookDownloadUrl = type === 'book' && body.bookDownloadUrl ? normUrl(body.bookDownloadUrl) : (existing && existing.bookDownloadUrl ? existing.bookDownloadUrl : '');
  const post = {
    id, slug, url: `/p/${id}`, title, type, content, pages,
    excerpt: metaDesc || exc, metaDesc, postLang, altSlug,
    link, codeLink, bookDownloadUrl, store, price, status, tags, imgCount, views,
    date, updated: now, author: AUTHOR_NAME, ...(publishAt ? { publishAt } : {})
  };
  await env.BLOG.put(`post:${id}`, JSON.stringify(post));

  const sum = { id, slug, url: `/p/${id}`, title, type, status, tags, excerpt: metaDesc || exc, postLang, imgCount, views, date: post.date, updated: now, author: AUTHOR_NAME };
  if (publishAt) sum.publishAt = publishAt;
  if (cards.length) sum.cards = cards;
  if (type === 'product') Object.assign(sum, { link, store, price });
  if (type === 'book') Object.assign(sum, { price, pageCount: pages.length });
  const i = idx.findIndex((p) => p.id === id);
  if (i >= 0) idx[i] = sum;
  else idx.unshift(sum);
  await putIndex(env, idx);
  return { post: { ...post, html: type === 'book' ? undefined : render(content), pageHtml: type === 'book' ? pages.map(render) : undefined } };
}

async function api(request, env, url) {
  if (request.method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
        'access-control-allow-headers': 'content-type, x-admin-key, x-no-count, x-no-hit, x-admin-visit'
      }
    });
  }

  const parts = url.pathname.split('/').filter(Boolean);
  const route = parts[1];
  const m = request.method;

  // Rate limit wrong admin keys (checked before the key is evaluated)
  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const sentKey = request.headers.get('x-admin-key');
  if (sentKey) {
    if (await isBlocked(env, ip)) return json({ error: 'too_many_attempts' }, 429);
    if (!env.ADMIN_PASSWORD || !safeEqual(sentKey, env.ADMIN_PASSWORD)) await noteFail(env, ip);
  }

  // Marks this browser as the owner so it is never counted as a visitor
  if (route === 'nocount' && m === 'POST') {
    const res = json({ ok: true });
    res.headers.append('set-cookie', ADMIN_COOKIE);
    return res;
  }

  if (route === 'login' && m === 'POST') {
    if (!env.ADMIN_PASSWORD) return json({ error: 'password_not_set' }, 503);
    const keyFromHeader = (request.headers.get('x-admin-key') || '').trim();
    let keyFromBody = '';
    try {
      const b = await request.clone().json().catch(() => null);
      if (b && b.password) keyFromBody = String(b.password).trim();
    } catch (e) {}
    const pass = keyFromBody || keyFromHeader;
    if (!sentKey && (await isBlocked(env, ip))) return json({ error: 'too_many_attempts' }, 429);
    if (pass && pass === env.ADMIN_PASSWORD.trim()) {
      const res = json({ ok: true });
      res.headers.append('set-cookie', ADMIN_COOKIE);
      return res;
    }
    if (!sentKey) await noteFail(env, ip);
    return json({ error: 'unauthorized' }, 401);
  }

  if (!env.BLOG) return json({ error: 'kv_missing' }, 503);

  if (route === 'backup' || route === 'restore') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    if (route === 'backup' && m === 'GET') return json({ keys: await backupList(env) });
    if (route === 'backup' && m === 'POST') {
      const b = await request.json().catch(() => null);
      return json(await backupRead(env, b && b.keys));
    }
    if (route === 'restore' && m === 'POST') {
      const b = await request.json().catch(() => null);
      return json(await restoreWrite(env, b && b.entries));
    }
  }

  if (route === 'indexnow' && m === 'POST') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    const live = (await getIndex(env)).filter((x) => x.type !== 'product' && isLive(x));
    const O = url.origin;
    const urls = [O + '/', O + '/archive', O + '/tools', ...live.slice(0, 40).map((x) => `${O}/p/${x.id}`)];
    return json(await indexNow(O, urls));
  }

  if (route === 'settings') {
    if (m === 'GET') return json(await getSettings(env));
    if (m === 'PUT') {
      if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
      const b = await request.json().catch(() => null);
      if (!b) return json({ error: 'bad_json' }, 400);
      const existing = await getSettings(env);
      const s = cleanSettings(b, existing);
      const imgs = b.storeImgs || {};
      for (const k of Object.keys(DEFAULTS.stores)) {
        if (imgs[k] === null) {
          await env.BLOG.delete('simg:' + k);
          s.stores[k].img = 0;
        } else if (dataUrlOk(imgs[k], 600000)) {
          await env.BLOG.put('simg:' + k, imgs[k]);
          s.stores[k].img = Date.now();
        }
      }
      await env.BLOG.put('settings', JSON.stringify(s));
      return json(s);
    }
  }

  if (route === 'subscribe' && m === 'POST') {
    const b = await request.json().catch(() => null);
    if (!b || b.website) return json({ ok: true });
    const email = String(b.email || '').trim().toLowerCase();
    if (email.length > 200 || !EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400);
    await env.BLOG.put('sub:' + email, '1', { metadata: { d: new Date().toISOString() } });
    return json({ ok: true });
  }

  if (route === 'subscribers') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    if (m === 'GET') {
      const keys = [];
      let cursor;
      do {
        const r = await env.BLOG.list({ prefix: 'sub:', cursor, limit: 1000 });
        keys.push(...r.keys);
        cursor = r.list_complete ? undefined : r.cursor;
      } while (cursor && keys.length < 5000);
      return json({
        subscribers: keys.map((k) => ({ email: k.name.slice(4), date: (k.metadata && k.metadata.d) || '' }))
      });
    }
    if (m === 'DELETE') {
      const e = (url.searchParams.get('email') || '').trim().toLowerCase();
      if (e) await env.BLOG.delete('sub:' + e);
      return json({ ok: true });
    }
  }

  if (route === 'hit' && m === 'POST') {
    if (skipCount(request, env)) return json({ ok: true, counted: false, reason: 'ignored' });
    let hitMeta = {};
    try { hitMeta = (await request.json().catch(() => ({}))) || {}; } catch (e) {}
    try {
      const cur = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
      await env.BLOG.put('stat:site', String(cur + 1));
      let an = { daily: {}, tools: {}, countries: {} };
      try { an = JSON.parse((await env.BLOG.get('stat:analytics')) || '{}'); } catch (e) {}
      if (!an.daily || typeof an.daily !== 'object') an.daily = {};
      if (!an.tools || typeof an.tools !== 'object') an.tools = {};
      if (!an.countries || typeof an.countries !== 'object') an.countries = {};
      const dayKey = new Date().toISOString().slice(0, 10);
      an.daily[dayKey] = (an.daily[dayKey] || 0) + 1;
      const dayKeys = Object.keys(an.daily).sort();
      if (dayKeys.length > 45) {
        dayKeys.slice(0, dayKeys.length - 45).forEach((k) => delete an.daily[k]);
      }
      const toolKey = String(hitMeta.tool || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 32);
      if (toolKey) an.tools[toolKey] = (an.tools[toolKey] || 0) + 1;
      const cc = String((request.cf && request.cf.country) || 'UN').slice(0, 4);
      an.countries[cc] = (an.countries[cc] || 0) + 1;
      await env.BLOG.put('stat:analytics', JSON.stringify(an));
      return json({ ok: true, counted: true, total: cur + 1 });
    } catch (e) {
      return json({ ok: false });
    }
  }

  if (route === 'stats' && m === 'GET') {
    const siteViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
    return json({ views: siteViews });
  }

  if (route === 'analytics' && m === 'GET') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    const totalViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
    let an = { daily: {}, tools: {}, countries: {} };
    try { an = JSON.parse((await env.BLOG.get('stat:analytics')) || '{}'); } catch (e) {}
    const idx = await getIndex(env);
    const cpages = await getCpagesIndex(env);
    const subRes = await env.BLOG.list({ prefix: 'sub:', limit: 1000 });
    const todayKey = new Date().toISOString().slice(0, 10);
    const dailyObj = an.daily || {};
    const days = [];
    for (let i = 13; i >= 0; i--) {
      const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
      days.push({ date: d, views: dailyObj[d] || 0 });
    }
    const last7Views = days.slice(-7).reduce((a, b) => a + b.views, 0);
    const topTools = Object.entries(an.tools || {}).map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count).slice(0, 12);
    const topCountries = Object.entries(an.countries || {}).map(([code, count]) => ({ code, count })).sort((a, b) => b.count - a.count).slice(0, 10);
    const topContent = idx.filter((x) => x.type !== 'product').slice().sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 10).map((p) => ({ id: p.id, title: p.title, type: p.type, views: p.views || 0 }));
    return json({
      totalViews,
      todayViews: dailyObj[todayKey] || 0,
      last7Views,
      days,
      topTools,
      topCountries,
      topContent,
      counts: {
        blogs: idx.filter((x) => x.type === 'blog').length,
        books: idx.filter((x) => x.type === 'book').length,
        cpages: cpages.length,
        subscribers: (subRes.keys || []).length
      }
    });
  }

  if (route === 'broadcast' && m === 'POST') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    const b = await request.json().catch(() => null);
    if (!b || !b.subject || !b.message) return json({ error: 'missing_fields' }, 400);
    const keys = [];
    let cursor;
    do {
      const r = await env.BLOG.list({ prefix: 'sub:', cursor, limit: 1000 });
      keys.push(...r.keys);
      cursor = r.list_complete ? undefined : r.cursor;
    } while (cursor && keys.length < 5000);
    const emails = keys.map((k) => k.name.slice(4)).filter((e) => EMAIL_RE.test(e));
    if (!emails.length) return json({ ok: true, sent: 0, empty: true });
    const subject = String(b.subject).trim().slice(0, 160);
    const message = String(b.message).trim().slice(0, 4000);
    const postUrl = b.postUrl ? normUrl(b.postUrl) : '';
    if (env.RESEND_API_KEY) {
      let sent = 0;
      const fromAddr = env.RESEND_FROM || `${NAME} <onboarding@resend.dev>`;
      const htmlMsg = `<div style="font-family:system-ui,sans-serif;max-width:600px;margin:0 auto;padding:20px;line-height:1.6"><h2>${esc(subject)}</h2><p style="white-space:pre-line">${esc(message)}</p>${postUrl ? `<p><a href="${esc(postUrl)}" style="display:inline-block;padding:10px 18px;background:#1e3a8a;color:#fff;text-decoration:none;border-radius:8px;font-weight:bold">Read on ${NAME} &rarr;</a></p>` : ''}<hr><p style="font-size:12px;color:#666">Sent from ${NAME}</p></div>`;
      for (let i = 0; i < emails.length; i += 45) {
        const batch = emails.slice(i, i + 45);
        const rr = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + env.RESEND_API_KEY },
          body: JSON.stringify({ from: fromAddr, to: [fromAddr.replace(/.*<([^>]+)>.*/, '$1')], bcc: batch, subject, html: htmlMsg })
        });
        if (rr.ok) sent += batch.length;
      }
      return json({ ok: true, sent, provider: 'resend' });
    }
    return json({ ok: true, needProvider: true, count: emails.length, emails: emails.slice(0, 200) });
  }

  if (route === 'react' && m === 'POST') {
    const id = parts[2] || '';
    if (!ID_RE.test(id)) return json({ error: 'not_found' }, 404);
    if (!(await env.BLOG.get(`post:${id}`))) return json({ error: 'not_found' }, 404);
    const b = (await request.json().catch(() => null)) || {};
    const rx = await getRx(env, id);
    if (RX_TYPES.includes(b.prev) && rx[b.prev] > 0) rx[b.prev]--;
    if (RX_TYPES.includes(b.type)) rx[b.type]++;
    await env.BLOG.put('rx:' + id, JSON.stringify(rx));
    return json({ ok: true, reactions: rx });
  }

  if (route === 'unlock') {
    const bookId = parts[2] || '';
    if (m === 'POST' && ID_RE.test(bookId)) {
      const b = await request.json().catch(() => null);
      if (!b || b.website) return json({ error: 'bad_request' }, 400);
      const email = String(b.email || '').trim().toLowerCase();
      if (email.length > 200 || !EMAIL_RE.test(email)) return json({ error: 'bad_email' }, 400);
      const raw = await env.BLOG.get(`post:${bookId}`);
      if (!raw) return json({ error: 'not_found' }, 404);
      const p = JSON.parse(raw);
      if (p.type !== 'book' || !isLive(p)) return json({ error: 'not_found' }, 404);
      await env.BLOG.put('sub:' + email, '1', { metadata: { d: new Date().toISOString(), via: 'book:' + bookId } });
      if (!p.price) {
        return json({ ok: true, pageHtml: (p.pages || []).map(render), downloadUrl: p.bookDownloadUrl || '' });
      }
      let paid = [];
      try {
        paid = JSON.parse((await env.BLOG.get(`paid:${bookId}`)) || '[]');
      } catch (e) {}
      if (paid.includes(email)) {
        return json({ ok: true, pageHtml: (p.pages || []).map(render), downloadUrl: p.bookDownloadUrl || '' });
      }
      // Instant token unlock (generated when admin approves a purchase)
      const tok = String(b.token || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
      if (tok) {
        const tokEmail = await env.BLOG.get(`unlocktok:${bookId}:${tok}`);
        if (tokEmail && tokEmail === email) {
          if (!paid.includes(email)) { paid.push(email); await env.BLOG.put(`paid:${bookId}`, JSON.stringify(paid)); }
          return json({ ok: true, autoVerified: true, pageHtml: (p.pages || []).map(render), downloadUrl: p.bookDownloadUrl || '' });
        }
      }
      // Instant Paystack verification if PAYSTACK_SECRET_KEY is configured and user enters payment reference
      const ref = String(b.reference || '').replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 80);
      if (ref && env.PAYSTACK_SECRET_KEY) {
        try {
          const pv = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(ref)}`, {
            headers: { authorization: 'Bearer ' + env.PAYSTACK_SECRET_KEY }
          });
          const pj = await pv.json().catch(() => null);
          if (pv.ok && pj && pj.status && pj.data && pj.data.status === 'success') {
            if (!paid.includes(email)) { paid.push(email); await env.BLOG.put(`paid:${bookId}`, JSON.stringify(paid)); }
            return json({ ok: true, autoVerified: true, pageHtml: (p.pages || []).map(render), downloadUrl: p.bookDownloadUrl || '' });
          }
        } catch (e) {}
      }
      let claims = [];
      try {
        claims = JSON.parse((await env.BLOG.get(`claims:${bookId}`)) || '[]');
      } catch (e) {}
      if (!claims.some((c) => c.email === email)) {
        claims.push({ email, date: new Date().toISOString(), ...(ref ? { ref } : {}) });
        if (claims.length > 500) claims = claims.slice(claims.length - 500);
        await env.BLOG.put(`claims:${bookId}`, JSON.stringify(claims));
      }
      return json({ ok: true, pending: true });
    }
  }

  if (route === 'claims') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    if (m === 'GET') {
      const idx = await getIndex(env);
      const titleOf = {};
      idx.forEach((p) => (titleOf[p.id] = p.title));
      const out = [];
      let cursor;
      do {
        const r = await env.BLOG.list({ prefix: 'claims:', cursor, limit: 1000 });
        for (const k of r.keys) {
          const bookId = k.name.slice('claims:'.length);
          let list = [];
          try {
            list = JSON.parse((await env.BLOG.get(k.name)) || '[]');
          } catch (e) {}
          list.forEach((c) => out.push({ ...c, bookId, bookTitle: titleOf[bookId] || '(deleted book)' }));
        }
        cursor = r.list_complete ? undefined : r.cursor;
      } while (cursor);
      out.sort((a, b) => (a.date < b.date ? 1 : -1));
      return json({ claims: out.slice(0, 300) });
    }
    if (m === 'POST') {
      const b = await request.json().catch(() => null);
      const bookId = b && b.bookId,
        email = b && String(b.email || '').trim().toLowerCase(),
        approve = !!(b && b.approve);
      if (!ID_RE.test(bookId || '') || !email) return json({ error: 'bad_request' }, 400);
      let claims = [];
      try {
        claims = JSON.parse((await env.BLOG.get(`claims:${bookId}`)) || '[]');
      } catch (e) {}
      claims = claims.filter((c) => c.email !== email);
      await env.BLOG.put(`claims:${bookId}`, JSON.stringify(claims));
      let unlockUrl = '';
      if (approve) {
        let paid = [];
        try {
          paid = JSON.parse((await env.BLOG.get(`paid:${bookId}`)) || '[]');
        } catch (e) {}
        if (!paid.includes(email)) paid.push(email);
        await env.BLOG.put(`paid:${bookId}`, JSON.stringify(paid));
        const tok = Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
        await env.BLOG.put(`unlocktok:${bookId}:${tok}`, email);
        unlockUrl = `${url.origin}/p/${bookId}?unlock=${tok}&email=${encodeURIComponent(email)}`;
      }
      return json({ ok: true, ...(unlockUrl ? { unlockUrl } : {}) });
    }
  }

  if (route === 'comments') {
    const postId = parts[2] || '';
    if (!ID_RE.test(postId)) return json({ error: 'not_found' }, 404);
    if (m === 'GET') {
      let list = [];
      try {
        list = JSON.parse((await env.BLOG.get(`comments:${postId}`)) || '[]');
      } catch (e) {}
      return json({ comments: list.map(({ email, ...pub }) => pub) });
    }
    if (m === 'POST') {
      const b = await request.json().catch(() => null);
      if (!b || b.website) return json({ ok: true, comment: null });
      const name = String(b.name || '').trim().slice(0, 60);
      const cemail = String(b.email || '').trim().toLowerCase();
      const text = String(b.text || '').trim().slice(0, 1000);
      if (!name) return json({ error: 'missing_name' }, 400);
      if (cemail.length > 200 || !EMAIL_RE.test(cemail)) return json({ error: 'bad_email' }, 400);
      if (!text) return json({ error: 'missing_text' }, 400);
      let list = [];
      try {
        list = JSON.parse((await env.BLOG.get(`comments:${postId}`)) || '[]');
      } catch (e) {}
      const c = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name, email: cemail, text, date: new Date().toISOString() };
      list.push(c);
      if (list.length > 300) list = list.slice(list.length - 300);
      await env.BLOG.put(`comments:${postId}`, JSON.stringify(list));
      const { email: _hidden, ...pubComment } = c;
      return json({ ok: true, comment: pubComment });
    }
    if (m === 'DELETE') {
      if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
      const cid = parts[3] || '';
      let list = [];
      try {
        list = JSON.parse((await env.BLOG.get(`comments:${postId}`)) || '[]');
      } catch (e) {}
      list = list.filter((c) => c.id !== cid);
      await env.BLOG.put(`comments:${postId}`, JSON.stringify(list));
      return json({ ok: true });
    }
  }

  if (route === 'allcomments' && m === 'GET') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    const idx = await getIndex(env);
    const titleOf = {};
    idx.forEach((p) => (titleOf[p.id] = p.title));
    const out = [];
    let cursor;
    do {
      const r = await env.BLOG.list({ prefix: 'comments:', cursor, limit: 1000 });
      for (const k of r.keys) {
        const postId = k.name.slice('comments:'.length);
        let list = [];
        try {
          list = JSON.parse((await env.BLOG.get(k.name)) || '[]');
        } catch (e) {}
        list.forEach((c) => out.push({ ...c, postId, postTitle: titleOf[postId] || '(deleted post)' }));
      }
      cursor = r.list_complete ? undefined : r.cursor;
    } while (cursor);
    out.sort((a, b) => (a.date < b.date ? 1 : -1));
    return json({ comments: out.slice(0, 200) });
  }

  if (route === 'img' && m === 'GET') {
    const id = parts[2] || '';
    const n = parseInt(parts[3], 10);
    if (!ID_RE.test(id) || !(n >= 0 && n < 4)) return new Response('Not found', { status: 404 });
    const v = await env.BLOG.get(`img:${id}:${n}`);
    return v ? imgResponse(v) : new Response('Not found', { status: 404 });
  }

  if (route === 'simg' && m === 'GET') {
    const k = parts[2] || '';
    if (!Object.keys(DEFAULTS.stores).includes(k)) return new Response('Not found', { status: 404 });
    const v = await env.BLOG.get('simg:' + k);
    return v ? imgResponse(v) : new Response('Not found', { status: 404 });
  }

  if (route === 'posts') {
    let id = parts[2];
    if (!id) {
      if (m === 'GET') {
        const all = await getIndex(env);
        const posts = authed(request, env) ? all : all.filter(isLive);
        return json({ posts });
      }
      if (m === 'POST') {
        if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
        const b = await request.json().catch(() => null);
        if (!b) return json({ error: 'bad_json' }, 400);
        const r = await savePost(env, b, null, null);
        if (r.post && r.post.type !== 'product' && isLive(r.post)) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`, url.origin + '/']);
        return r.error ? json(r, 400) : json(r.post);
      }
    } else {
      if (!ID_RE.test(id)) return json({ error: 'not_found' }, 404);
      let raw = await env.BLOG.get(`post:${id}`);
      if (!raw && m === 'GET') {
        // friendly slug: /api/posts/<slug> resolves to the same post
        const hit = (await getIndex(env)).find((x) => x.slug === id);
        if (hit) {
          id = hit.id;
          raw = await env.BLOG.get(`post:${id}`);
        }
      }
      if (m === 'GET') {
        if (!raw) return json({ error: 'not_found' }, 404);
        const p = JSON.parse(raw);
        const isAdmin = authed(request, env);
        if (!isLive(p) && !isAdmin) return json({ error: 'not_found' }, 404);

        if (!skipCount(request, env)) {
          const updatedViews = await incrementPostView(env, id);
          if (updatedViews) p.views = updatedViews;
        }

        const reactions = await getRx(env, id);
        const related = await getRelatedPosts(env, p, 4);
        if (p.type === 'book' && !isAdmin && p.price) {
          const first = (p.pages && p.pages[0]) || '';
          return json({
            ...p,
            pages: undefined,
            locked: true,
            pageCount: (p.pages || []).length,
            previewHtml: render(first.slice(0, 500)),
            reactions,
            related
          });
        }
        return json({ ...p, reactions, related, html: p.type === 'book' ? undefined : render(p.content), pageHtml: p.type === 'book' ? (p.pages || []).map(render) : undefined });
      }
      if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
      if (!raw) return json({ error: 'not_found' }, 404);
      const existing = JSON.parse(raw);
      if (m === 'PUT') {
        const b = await request.json().catch(() => null);
        if (!b) return json({ error: 'bad_json' }, 400);
        const r = await savePost(env, b, id, existing);
        if (r.post && r.post.type !== 'product' && isLive(r.post)) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`]);
        return r.error ? json(r, 400) : json(r.post);
      }
      if (m === 'DELETE') {
        for (let n = 0; n < (existing.imgCount || 0); n++) await env.BLOG.delete(`img:${id}:${n}`);
        await env.BLOG.delete(`post:${id}`);
        await env.BLOG.delete(`comments:${id}`);
        await env.BLOG.delete(`rx:${id}`);
        await env.BLOG.delete(`claims:${id}`);
        await env.BLOG.delete(`paid:${id}`);
        const idx = (await getIndex(env)).filter((p) => p.id !== id);
        await putIndex(env, idx);
        return json({ ok: true });
      }
    }
  }
  if (route === 'cpages') {
    const rawSlug = (parts[2] || '').toLowerCase();
    if (!rawSlug) {
      if (m === 'GET') {
        const all = await getCpagesIndex(env);
        const pages = authed(request, env) ? all : all.filter((x) => x.status !== 'draft');
        return json({ pages });
      }
      if (m === 'POST') {
        if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
        const b = await request.json().catch(() => null);
        if (!b) return json({ error: 'bad_json' }, 400);
        const r = await saveCpage(env, b, '');
        if (r.page && r.page.status === 'published') await indexNow(url.origin, [`${url.origin}/page/${r.page.slug}`, url.origin + '/']);
        return r.error ? json(r, 400) : json({ page: r.page });
      }
    } else {
      if (!CPAGE_SLUG_RE.test(rawSlug)) return json({ error: 'not_found' }, 404);
      if (m === 'GET') {
        const raw = await env.BLOG.get(`cpage:${rawSlug}`);
        if (!raw) return json({ error: 'not_found' }, 404);
        const p = JSON.parse(raw);
        if (p.status === 'draft' && !authed(request, env)) return json({ error: 'not_found' }, 404);
        if (authed(request, env)) return json({ page: p });
        return json({ page: { slug: p.slug, url: p.url, title: p.title, desc: p.desc, badge: p.badge, showOnHome: p.showOnHome, updated: p.updated } });
      }
      if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
      if (m === 'PUT') {
        const b = await request.json().catch(() => null);
        if (!b) return json({ error: 'bad_json' }, 400);
        const r = await saveCpage(env, b, rawSlug);
        if (r.page && r.page.status === 'published') await indexNow(url.origin, [`${url.origin}/page/${r.page.slug}`, url.origin + '/']);
        return r.error ? json(r, 400) : json({ page: r.page });
      }
      if (m === 'DELETE') {
        await env.BLOG.delete(`cpage:${rawSlug}`);
        const idx = (await getCpagesIndex(env)).filter((x) => x.slug !== rawSlug);
        await putCpagesIndex(env, idx);
        return json({ ok: true });
      }
    }
  }
  return json({ error: 'not_found' }, 404);
}

async function sitemap(env, SITE) {
  const idx = env.BLOG ? await getIndex(env) : [];
  const pub = idx.filter((x) => x.type !== 'product' && isLive(x));
  const day = (d) => {
    const t = new Date(d || 0);
    return isNaN(t) || +t === 0 ? '' : t.toISOString().slice(0, 10);
  };
  const latest = pub.reduce((m, p) => {
    const d = day(p.updated || p.date);
    return d > m ? d : m;
  }, '');
  const urls = [
    `<url><loc>${esc(SITE)}/</loc>${latest ? `<lastmod>${latest}</lastmod>` : ''}<changefreq>daily</changefreq><priority>1.0</priority></url>`
  ];
  for (const p of pub) {
    const lm = day(p.updated || p.date);
    const im = p.imgCount ? `<image:image><image:loc>${esc(SITE)}/api/img/${esc(p.id)}/0</image:loc></image:image>` : '';
    urls.push(`<url><loc>${esc(SITE)}/p/${esc(p.id)}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}<changefreq>weekly</changefreq><priority>0.8</priority>${im}</url>`);
  }
  const add = (path, lm, cf, pr) =>
    urls.push(`<url><loc>${esc(SITE)}${path}</loc>${lm ? `<lastmod>${lm}</lastmod>` : ''}<changefreq>${cf}</changefreq><priority>${pr}</priority></url>`);
  if (pub.length) add('/archive', latest, 'daily', '0.7');
  const tags = [...collectTags(pub).values()];
  if (tags.length) add('/tags', latest, 'weekly', '0.5');
  for (const t of tags) if (t.posts.length >= 2) add('/tag/' + esc(t.slug), latest, 'weekly', '0.6'); // thin one-post topics stay out
  if (pub.some((p) => p.cards && p.cards.length)) add('/store', latest, 'weekly', '0.6');
  add('/tools', '', 'monthly', '0.7');
  const cpages = env.BLOG ? (await getCpagesIndex(env)).filter((x) => x.status !== 'draft') : [];
  for (const cp of cpages) add('/page/' + esc(cp.slug), day(cp.updated || cp.created), 'weekly', '0.7');
  for (const k of Object.keys(LEGAL)) add('/' + k, '', 'yearly', '0.3');
  for (const t of TOOL_PAGES) add('/tools/' + t.slug, '', 'monthly', '0.7');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">${urls.join('')}</urlset>`,
    { headers: { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=600' } }
  );
}

async function feed(env, SITE) {
  const idx = (env.BLOG ? await getIndex(env) : []).filter((x) => x.type !== 'product' && isLive(x)).slice(0, 30);
  const items = idx
    .map(
      (p) =>
        `<item><title>${esc(p.title)}</title><link>${SITE}/p/${p.id}</link><guid isPermaLink="true">${SITE}/p/${p.id}</guid><pubDate>${new Date(p.date).toUTCString()}</pubDate><description>${esc(p.excerpt)}</description><author>${esc(AUTHOR_NAME)}</author></item>`
    )
    .join('');
  return new Response(
    `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>${NAME}</title><link>${SITE}/</link><description>Tech blogging, programming tutorials, and digital books by ${AUTHOR_NAME}</description>${items}</channel></rss>`,
    { headers: { 'content-type': 'application/rss+xml; charset=utf-8', 'cache-control': 'public, max-age=600' } }
  );
}

function robots(SITE) {
  return new Response(
    `User-agent: Googlebot\nAllow: /\nDisallow: /api/\n\nUser-agent: Bingbot\nAllow: /\nDisallow: /api/\n\nUser-agent: *\nAllow: /\nDisallow: /api/\n\nSitemap: ${SITE}/sitemap.xml\n`,
    { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } }
  );
}

// Puts per-page tags into the HTML shell. Uses the SEO_HEAD markers; if an old shell
// has no markers, the homepage tags are stripped first so nothing is duplicated.
function injectHead(html, head) {
  if (HEAD_RE.test(html)) return html.replace(HEAD_RE, () => head);
  return html
    .replace(/<title>[\s\S]*?<\/title>/i, '')
    .replace(/<meta\s+name="description"[^>]*>/i, '')
    .replace(/<link\s+rel="canonical"[^>]*>/i, '')
    .replace(/<meta\s+property="og:[^"]*"[^>]*>/gi, '')
    .replace(/<meta\s+name="twitter:[^"]*"[^>]*>/gi, '')
    .replace('</head>', () => head + '\n</head>');
}

// "Related posts" block rendered in the server HTML (crawlable internal links)
function relatedHtml(list) {
  if (!list || !list.length) return '';
  const items = list
    .map((r) => `<li><a href="/p/${esc(r.id)}">${esc(r.title)}</a>${r.excerpt ? ' \u2014 ' + esc(r.excerpt) : ''}</li>`)
    .join('');
  return `<aside class="related"><h2>Related posts</h2><ul>${items}</ul></aside>`;
}

// Helper: safely fetch static HTML assets even when Cloudflare Pages Clean URLs returns 308 on *.html
async function fetchAssetHtml(env, url, paths) {
  for (const p of paths) {
    try {
      let res = await env.ASSETS.fetch(new Request(new URL(p, url).toString(), { redirect: 'follow' }));
      let hops = 0;
      while (res && res.status >= 300 && res.status < 400 && hops < 3) {
        const loc = res.headers.get('location');
        if (!loc) break;
        res = await env.ASSETS.fetch(new Request(new URL(loc, url).toString(), { redirect: 'follow' }));
        hops++;
      }
      if (res && res.ok) return res;
    } catch (e) {}
  }
  return null;
}

// Handler for direct post links: /p/:id or /p/:slug (WhatsApp, Facebook, search engines)
async function postPage(env, url, request) {
  const SITE = url.origin;
  const id = url.pathname.split('/')[2] || '';
  const shell = (await fetchAssetHtml(env, url, ['/', '/index.html'])) || await env.ASSETS.fetch(new Request(new URL('/', url).toString()));
  let html = await shell.text();
  let post = null;
  if (env.BLOG && ID_RE.test(id)) {
    let raw = await env.BLOG.get(`post:${id}`);
    if (!raw) {
      // friendly slug URL -> find the post by its slug
      const hit = (await getIndex(env)).find((p) => p.slug === id);
      if (hit) raw = await env.BLOG.get(`post:${hit.id}`);
    }
    if (raw) post = JSON.parse(raw);
    if (post && post.type === 'product') post = null;
  }
  const PRESET_TITLES = {
    'learn-html-css-javascript-beginners-guide': "Learn HTML, CSS and JavaScript: A Beginner's Practical Guide",
    'koyon-html-css-da-javascript-jagorar-mafari': "Koyon HTML, CSS da JavaScript: Jagorar Mafari Dalla-Dalla",
    'from-code-to-website-deployment-handbook': "From Code to Website: The Complete Multi-Platform Deployment Handbook"
  };
  if (!post && PRESET_TITLES[id]) {
    post = {
      id: id,
      title: PRESET_TITLES[id],
      type: 'book',
      content: PRESET_TITLES[id],
      date: '2026-01-01',
      status: 'published'
    };
  }
  const headers = { 'content-type': 'text/html; charset=utf-8' };
  if (post && !isLive(post)) post = null;
  if (!post) {
    // unknown / deleted post: real 404 + noindex (the page still shows its "not found" message)
    const nf = html.replace('</head>', () => '<meta name="robots" content="noindex">\n</head>');
    return new Response(nf, { status: 404, headers });
  }
  // slug URLs redirect to the one canonical /p/:id address
  if (post.id !== id) return Response.redirect(`${SITE}/p/${post.id}`, 301);

  // NOTE: views are counted once, by the page's own GET /api/posts/:id call (not here),
  // so a direct visit is no longer counted twice.

  const link = `${SITE}/p/${post.id}`;
  const desc = post.metaDesc || post.excerpt || makeExcerpt(post.type === 'book' ? post.pages : post.content, 160);
  const OG_N = (hashStr(post.id) % 3) + 1;
  const img = post.imgCount ? `${SITE}/api/img/${post.id}/0?v=${encodeURIComponent(post.updated || post.date)}` : `${SITE}/og-${OG_N}.png`;
  const tags = Array.isArray(post.tags) ? post.tags : [];
  const published = post.date;
  const modified = post.updated || post.date;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': post.type === 'book' ? 'Book' : 'Article',
        '@id': link + '#article',
        headline: post.title,
        name: post.title,
        description: desc,
        image: [img],
        url: link,
        datePublished: published,
        dateModified: modified,
        author: { '@type': 'Person', name: AUTHOR_NAME },
        publisher: { '@type': 'Organization', name: NAME, logo: { '@type': 'ImageObject', url: `${SITE}/logo.png` } },
        mainEntityOfPage: { '@type': 'WebPage', '@id': link },
        ...(tags.length ? { keywords: tags.join(', ') } : {})
      },
      {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: NAME, item: SITE + '/' },
          { '@type': 'ListItem', position: 2, name: post.title, item: link }
        ]
      }
    ]
  };
  const head = [
    `<title>${esc(post.title)} | ${NAME}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    tags.length ? `<meta name="keywords" content="${esc(tags.join(', '))}">` : '',
    `<link rel="canonical" href="${esc(link)}">`,
    `<meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large,max-video-preview:-1">`,
    `<meta property="og:type" content="${post.type === 'book' ? 'book' : 'article'}">`,
    `<meta property="og:site_name" content="${NAME}">`,
    `<meta property="og:title" content="${esc(post.title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(link)}">`,
    `<meta property="og:image" content="${esc(img)}">`,
    published ? `<meta property="article:published_time" content="${esc(published)}">` : '',
    modified ? `<meta property="article:modified_time" content="${esc(modified)}">` : '',
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(post.title)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
    `<meta name="twitter:image" content="${esc(img)}">`,
    `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`
  ]
    .filter(Boolean)
    .join('\n');
  const bodyHtml = post.type === 'book' ? render((post.pages && post.pages[0]) || '') : render(post.content);
  const related = await getRelatedPosts(env, post, 4);
  const tagLinks = tags.length ? `<p class="tags">Topics: ${tags.map((t) => `<a href="/tag/${esc(tagSlug(t))}">#${esc(t)}</a>`).join(' ')}</p>` : '';
  const altLinkHtml = post.altSlug ? `<p><a href="${esc(post.altSlug.startsWith('/') ? post.altSlug : '/p/' + post.altSlug)}">🌐 Read translation / Karanta fassarar</a></p>` : '';
  const body = `<article><h1>${esc(post.title)}</h1>${altLinkHtml}${bodyHtml}</article>${tagLinks}${relatedHtml(related)}`;
  html = injectHead(html, head).replace('<!--SEO_BODY-->', () => body);
  html = injectCustom(html, env.BLOG ? await getSettings(env) : null);
  return new Response(html, { headers: { ...headers, 'cache-control': 'public, max-age=60' } });
}

/* Universal HTML, CSS, Body HTML, and JavaScript Injection (done once, on the server) */
function injectCustom(html, settings) {
  const cc = (settings && settings.customCode) || {};
  const an = (settings && settings.announcement) || {};
  // flag tells the page that the server already applied the custom code (no second injection)
  const headInject = '<script>window.__CC_SERVER=1<\/script>' + (cc.css ? `<style>${cc.css}</style>` : '') + (cc.head || '');
  let annBanner = '';
  if (an.enabled && an.text) {
    const toneBg = an.tone === 'emerald' ? 'linear-gradient(90deg,#0b3b2c,#13523d)' : (an.tone === 'blue' ? 'linear-gradient(90deg,#0a2540,#134278)' : 'linear-gradient(90deg,#3d2b06,#63470b)');
    annBanner = `<div id="siteAnnBar" style="background:${toneBg};color:#fff7e0;text-align:center;padding:9px 14px;font-size:.88rem;border-bottom:1px solid rgba(255,255,255,.15);display:flex;align-items:center;justify-content:center;gap:10px;flex-wrap:wrap"><span>📢 ${esc(an.text)}</span>${an.url ? `<a href="${esc(an.url)}" style="color:#ffd27a;font-weight:700;text-decoration:underline">Open &rarr;</a>` : ''}</div>`;
  }
  const bodyStartInject = annBanner + (cc.bodyStart || '') + (cc.bodyHtml || cc.body || '');
  const rawHtmlInject = cc.html || '';
  const bodyJsInject = cc.bodyJs ? `<script>${cc.bodyJs}<\/script>` : '';

  let out = html;
  if (out.includes('<!--CUSTOM_HEAD-->')) {
    out = out.replace('<!--CUSTOM_HEAD-->', () => headInject);
  } else {
    out = out.replace('</head>', () => headInject + '</head>');
  }

  if (out.includes('<!--CUSTOM_BODY-->')) {
    out = out.replace('<!--CUSTOM_BODY-->', () => bodyStartInject);
  } else if (bodyStartInject) {
    out = out.replace(/<body[^>]*>/i, (m) => m + '\n' + bodyStartInject);
  }

  if (rawHtmlInject && out.includes('<div id="dyn-html-target"></div>')) {
    out = out.replace('<div id="dyn-html-target"></div>', () => `<div id="dyn-html-target">${rawHtmlInject}</div>`);
  }

  if (out.includes('<!--CUSTOM_BODY_END-->')) {
    out = out.replace('<!--CUSTOM_BODY_END-->', () => bodyJsInject);
  } else if (bodyJsInject) {
    out = out.replace('</body>', () => bodyJsInject + '\n</body>');
  }

  return out;
}

// Small crawlable block for the homepage HTML (hidden by the page's own script):
// most-read posts plus links to the archive, topics, store, custom pages and every tool page
async function homeSeoBody(env, SITE) {
  const pub = env.BLOG ? (await getIndex(env)).filter((p) => p.type !== 'product' && isLive(p)) : [];
  const top = pub
    .slice()
    .sort((a, b) => (b.views || 0) - (a.views || 0) || new Date(b.date || 0) - new Date(a.date || 0))
    .slice(0, 5);
  const popular = top.length
    ? `<nav aria-label="Popular reads"><h2>Popular reads</h2><ul>${top.map((p) => `<li><a href="${SITE}/p/${esc(p.id)}">${esc(p.title)}</a></li>`).join('')}</ul></nav>`
    : '';
  const hasStore = pub.some((p) => p.cards && p.cards.length);
  const cpages = env.BLOG ? (await getCpagesIndex(env)).filter((x) => x.status !== 'draft' && x.showOnHome !== false) : [];
  const cpageNav = cpages.length
    ? `<nav aria-label="Published Pages"><h2>Pages</h2><ul>${cpages.map((cp) => `<li><a href="${SITE}/page/${esc(cp.slug)}">${esc(cp.title)}</a></li>`).join('')}</ul></nav>`
    : '';
  const browse = `<nav aria-label="Browse"><ul><li><a href="${SITE}/archive">All posts</a></li><li><a href="${SITE}/tags">Topics</a></li>${hasStore ? `<li><a href="${SITE}/store">Store</a></li>` : ''}<li><a href="${SITE}/tools">Free tools</a></li></ul></nav>`;
  const tools = `<nav aria-label="Free tools"><h2>Free tools</h2><ul>${TOOL_PAGES.map((t) => `<li><a href="${SITE}/tools/${t.slug}">${esc(t.name)}</a></li>`).join('')}</ul></nav>`;
  return popular + cpageNav + browse + tools;
}

async function withOrigin(request, env, url) {
  if (url.pathname === '/index.html') return Response.redirect(url.origin + '/', 301);
  const res = (await fetchAssetHtml(env, url, ['/', '/index.html'])) || await env.ASSETS.fetch(request);
  if (!res.ok) return res;
  const settings = env.BLOG ? await getSettings(env) : null;
  const seoBody = await homeSeoBody(env, url.origin).catch(() => '');
  let text = (await res.text()).split(DEFAULT_SITE).join(url.origin);
  text = text.replace('<!--SEO_BODY-->', () => seoBody);
  text = injectCustom(text, settings);
  const headers = new Headers(res.headers);
  headers.delete('content-length');
  headers.delete('etag');
  headers.set('cache-control', 'no-cache, must-revalidate');
  return new Response(text, { status: 200, headers });
}

/* ====================================================================== */
/* Server-built pages: tags, archive, store, tools (all crawlable HTML)    */
/* ====================================================================== */

// A post is public only when it is not a draft and its publish time has passed
const isLive = (p) => !!p && p.status !== 'draft' && !(p.publishAt && new Date(p.publishAt) > new Date());

const tagSlug = (t) => slugify(t) || encodeURIComponent(String(t || '').toLowerCase());

const TOOL_REDIRECTS = {
  'marriage-compatibility': 'love-compatibility',
  'ilm-al-nujum': 'star-name-calculator',
  'bugun-taurari': 'star-name-calculator',
  'abjad-kabir': 'abjad-calculator',
  'abjad-saghir': 'abjad-calculator',
  'name-numerology': 'abjad-calculator',
  'lokutan-sallah': 'prayer-times',
  'asmaul-husna': 'asmaul-husna-finder',
  'kaffara': 'zakat-fitr-fidya-kaffara',
  'fidya': 'zakat-fitr-fidya-kaffara',
  'ajami-converter': 'hausa-arabic-ajami-converter'
};

const TOOL_PAGES = [
  {
    slug: 'star-name-calculator', key: 'stars', cat: 'abjad',
    name: 'Bugun Taurari / Ilm al-Nujum & Star Name Calculator (Hisab al-Burj)',
    seo: 'Bugun Taurari & Ilm al-Nujum Star Name Calculator (Hisab al-Burj)',
    desc: "Structured traditional star and name calculator (Hisab al-Burj / Ilm al-Nujum): transliterate and confirm Arabic spelling, view Burj, planet, element, and respectful Hausa & English traditional outlook.",
    intro: "Structured traditional Bugun Taurari (Ilm al-Nujum / Hisab al-Burj) calculator using verified Abjad tables (Mashriqi, Maghribi, or Alphabet 1-28) with transparent Arabic spelling confirmation and respectful traditional interpretation.",
    steps: ['Enter your name (Arabic, Hausa, or English) and optional mother\'s name.', 'Review, edit, and confirm the suggested Arabic spelling.', 'Inspect your numerical breakdown, Burj, planet, element, and respectful outlook.'],
    note: 'Traditional calculations are shared for cultural and educational insight only. They never scientifically prove future events or replace sound judgment and Istikharah.'
  },
  {
    slug: 'abjad-calculator', key: 'abjad', cat: 'abjad',
    name: 'Advanced Abjad Calculator (Kabir, Saghir, Maghribi & Alphabet)',
    seo: 'Advanced Abjad Calculator - Hisab al-Jumal (Kabir, Saghir & Maghribi)',
    desc: 'Professional Abjad calculator for Arabic, Hausa, and English names: confirm Arabic transliteration, compare Abjad Kabir (Mashriqi & Maghribi), Abjad Saghir, and letter-by-letter numerical breakdowns.',
    intro: 'Compute exact Hisab al-Jumal totals using documented Abjad tables. Hausa and English names display a suggested editable Arabic spelling for user confirmation before computing.',
    steps: ['Enter any Arabic, Hausa, or English name or phrase.', 'Confirm or refine the suggested Arabic transliteration.', 'Select Abjad Kabir (Mashriqi), Abjad Maghribi, Abjad Saghir, or Hijā\'ī Order (1-28) to inspect the letter-by-letter calculation.'],
    note: 'Different Arabic spellings of Latin names yield different totals; confirming the spelling ensures transparent and accurate counting.'
  },
  {
    slug: 'love-compatibility', key: 'love', cat: 'abjad',
    name: 'Love & Marriage Compatibility Calculator',
    seo: 'Love & Marriage Compatibility Calculator - Abjad, Elements & Relationship Counsel',
    desc: 'Thoughtful compatibility tool for Love, Courtship, and Marriage (Nikah): confirm Arabic spellings, view Abjad name values, Elemental balance, practical reflection, and respectful Hausa & English guidance.',
    intro: 'Evaluate traditional name harmony alongside practical relationship counsel and Islamic marriage guidance—with mandatory Arabic spelling confirmation and respectful possibility-based answers.',
    steps: ['Enter both names, optional birth dates, and relationship context (Love, Marriage, or Long-term Harmony).', 'Review and confirm the suggested Arabic spellings.', 'Read all 5 structured sections: Name Breakdown, Traditional Harmony, Relationship Reflection, Marriage Counsel, and Respectful Summary.'],
    note: 'This traditional calculation is never proof of guaranteed marriage or separation; lasting partnership requires mutual consent, good character, and Istikharah.'
  },
  {
    slug: 'name-compatibility-calculator', key: 'compatibility', cat: 'abjad',
    name: 'Two-Name Compatibility Calculator (Hisab al-Sharik)',
    seo: 'Two-Name Compatibility Calculator (Hisab al-Sharik - Marriage & Partnership)',
    desc: 'Compare two names via confirmed Arabic Abjad values and Four Elements harmony for marriage or business partnerships (Hisab al-Sharik).',
    intro: 'Calculate traditional Hisab al-Sharik numerical and elemental synergy between two names with editable Arabic spelling confirmation for Nikah or business partnerships.',
    steps: ['Enter both names (optional mother names) and partnership context.', 'Confirm or adjust the Arabic spelling of each name.', 'Read the documented Abjad breakdown, elemental pairing, and respectful advice.']
  },
  {
    slug: 'wafq-generator', key: 'wafq', cat: 'abjad',
    name: 'Personalized Wafq (Magic Square) Generator',
    seo: 'Personalized Wafq (Muthallath 3x3 & Murabba 4x4) Generator',
    desc: 'Free Wafq magic square generator from your confirmed Arabic Abjad name total with 3x3 Muthallath, 4x4 Murabba, Arabic/English numerals, and PNG download.',
    intro: 'Build a mathematical 3x3 or 4x4 Wafq square directly from your name Abjad numerical total and intention presets.',
    steps: ['Enter your name (EN/HA/AR) and optional mother name.', 'Confirm the Arabic spelling and calculate.', 'Pick 3x3 or 4x4 square and ink theme, then print or download PNG.']
  },
  {
    slug: 'zakat-calculator', key: 'zakat', cat: 'islamic',
    name: 'Guided Zakat Calculator & Fiqh Guide',
    seo: 'Zakat Calculator - 2.5% Wealth, Gold/Silver Nisab, Ushr & Livestock',
    desc: 'Free guided Zakat calculator: add your savings, gold, silver, investments, Ushr harvest, or livestock, compare with Gold (85g) or Silver (595g) Nisab, and see exact Zakat due.',
    intro: 'Zakat is 2.5% of zakatable wealth held for one lunar year above Nisab. Choose your currency, select Gold or Silver Nisab, or compute Agricultural Ushr and Livestock Zakat.',
    steps: ["Choose your currency and Gold (85g) or Silver (595g) Nisab preset.", 'Enter cash, gold, silver, investments, trade inventory, and deductible debts.', 'Read your Net Zakatable Wealth and exact 2.5% Zakat due alongside the Fiqh guide.'],
    note: 'Scholars differ on details such as which Nisab standard applies; consult a trusted local scholar for specific rulings.'
  },
  {
    slug: 'islamic-dream-translator', key: 'dreams', cat: 'islamic',
    name: 'Islamic Dream Translator (Ibn Sirin & Nabulsi)',
    seo: "Islamic Dream Translator (Ta'bir al-Ahlam / Fassaran Mafarki)",
    desc: 'Search 30+ classical Islamic dream interpretations inspired by Ibn Sirin and Al-Nabulsi in English, Hausa (Fassaran Mafarki), and Arabic.',
    intro: "Search common dream symbols across English, Hausa (Fassaran Mafarki), and Arabic based on classical Ta'bir al-Ahlam works.",
    steps: ['Search a dream keyword or tap a quick category tag.', 'Read the English, Hausa, and Arabic meaning.', 'Share safely via WhatsApp if desired.']
  },
  {
    slug: 'islamic-inheritance-calculator', key: 'mirath', cat: 'islamic',
    name: 'Islamic Inheritance (Mirath) Calculator',
    seo: "Islamic Inheritance (Mirath / Fara'id) Calculator with Awl & Radd",
    desc: 'Calculate exact Quranic Mirath inheritance shares (Surah An-Nisa 4:11-12) including Awl and Radd adjustments for spouse, sons, daughters, and parents.',
    intro: "Compute exact Quranic Fara'id percentages and amounts for spouse, sons, daughters, father, and mother.",
    steps: ['Enter net estate value and currency.', 'Select surviving spouse, children, and parents.', 'Read each heir\'s exact percentage, amount, and Quranic basis.']
  },
  {
    slug: 'dhikr-counter', key: 'tasbih', cat: 'islamic',
    name: 'Digital Tasbih (Dhikr Counter)',
    seo: 'Digital Tasbih - Online Dhikr Counter',
    desc: 'Free online tasbih counter: tap to count your dhikr with automatic cycle every 33 counts and browser-saved progress.',
    intro: 'A simple digital tasbih for daily dhikr. Tap the button to count, and the phrase cycles every 33 taps.',
    steps: ['Tap the counter button for each dhikr.', 'Select a specific phrase or automatic 33-count cycle.', 'Press Reset whenever you want to start over.']
  },
  {
    slug: 'hijri-date-converter', key: 'hijri', cat: 'islamic',
    name: 'Hijri Date Today & Converter',
    seo: 'Hijri Date Today - Islamic Hijri & Gregorian Date Converter',
    desc: "See today's date in the Islamic Hijri calendar next to the Gregorian date and convert any date instantly.",
    intro: "This tool displays today's Gregorian date beside the Umm al-Qura Islamic Hijri calendar and converts any chosen date.",
    steps: ['Check today\'s Gregorian and Hijri dates side by side.', 'Select any past or future Gregorian date to convert it.'],
    note: 'The Hijri date can vary by one day depending on local lunar sighting.'
  },
  {
    slug: 'qibla-direction-compass', key: 'qibla', cat: 'islamic',
    name: 'Qibla Direction & Kaaba Distance Compass',
    seo: 'Qibla Direction Compass & Distance to Holy Kaaba',
    desc: 'Find the exact Qibla compass bearing from True North and direct distance to the Holy Kaaba (Makkah) for any city or GPS location.',
    intro: 'Calculate true Qibla direction in degrees from North and exact distance to Makkah.',
    steps: ['Select your city or tap Use GPS Location.', 'Read the exact degree bearing and compass arrow.', 'Face that bearing for Salah.']
  },
  {
    slug: 'arabic-harakat-cleaner', key: 'harakat', cat: 'writing',
    name: 'Arabic Harakat (Tashkeel) Text Cleaner',
    seo: 'Arabic Harakat (Tashkeel) Remover & Text Normalizer',
    desc: 'Remove Arabic diacritics (Tashkeel), strip Tatweel, and normalize Alif/Ya cleanly inside your browser.',
    intro: 'Strip Harakat marks and Tatweel from Arabic text for clean Abjad counting, search, and publishing.',
    steps: ['Paste Arabic text with diacritics.', 'Choose normalization options.', 'Copy cleaned Arabic text.']
  },
  {
    slug: 'word-counter', key: 'counter', cat: 'writing',
    name: 'Word Counter & Reading Time',
    seo: 'Word Counter and Reading Time Calculator',
    desc: 'Free word counter: count words, characters, sentences, paragraphs, and estimate reading time for blog posts, essays, and book pages.',
    intro: 'Paste your text to count words and characters and see how long it takes to read. Useful for blog posts, articles, and book chapters.',
    steps: ['Paste or type your text.', 'Watch words, characters, and reading time update as you type.', 'Edit until the length matches your goal.']
  },
  {
    slug: 'qr-code-generator', key: 'qr', cat: 'writing',
    name: 'Instant QR Code Generator',
    seo: 'Free Offline QR Code Generator (PNG Download)',
    desc: 'Generate scannable QR codes for links, WhatsApp, or Wi-Fi 100% locally in your browser with PNG download.',
    intro: 'Create custom colored QR codes instantly with zero external API calls.',
    steps: ['Enter any URL or short text.', 'Pick foreground and background colors.', 'Download the QR PNG image.']
  },
  {
    slug: 'slug-generator', key: 'slugger', cat: 'writing',
    name: 'URL Slug Generator',
    seo: 'URL Slug Generator for Blog Posts & SEO',
    desc: 'Free slug generator: turn any blog title into a clean, lowercase, SEO-friendly URL slug.',
    intro: 'A slug is the readable final segment of a web address. Clean slugs help both readers and search engines.',
    steps: ['Type or paste your post title.', 'Copy the clean lowercase slug.', 'Keep it concise with hyphens.']
  },
  {
    slug: 'seo-title-checker', key: 'titlecheck', cat: 'writing',
    name: 'SEO Title & Description Checker',
    seo: 'SEO Title and Meta Description Length Checker',
    desc: 'Free SERP checker: verify if your page title and meta description match recommended character limits with a live Google search preview.',
    intro: 'Preview how your title and meta description look in Google Search results before publishing.',
    steps: ['Type your page title and meta description.', 'Check character indicators (~60 title, ~160 description).', 'Adjust until both lengths look clean.'],
    note: 'Recommended targets (~50–60 chars title, ~120–160 chars description) serve as practical guidelines.'
  },
  {
    slug: 'image-compressor', key: 'imgcomp', cat: 'writing',
    name: 'Client-Side Image Compressor',
    seo: 'Free Client-Side Image Compressor - Shrink JPEG and WebP',
    desc: 'Free browser-local image compressor: resize and compress JPEG or WebP photos privately with zero upload.',
    intro: 'Smaller images speed up websites and save mobile data. Everything processes locally on your device.',
    steps: ['Choose a photo from your device.', 'Pick maximum width, format, and quality.', 'Compare file sizes and download.']
  },
  {
    slug: 'bmi-calculator', key: 'bmi', cat: 'utility',
    name: 'BMI & Healthy Weight Calculator',
    seo: 'BMI Calculator - Body Mass Index & Healthy Range',
    desc: 'Free BMI calculator: enter weight and height (metric or imperial) to view Body Mass Index and healthy weight range.',
    intro: 'Compare body weight and height to estimate BMI and view the healthy target range for your height.',
    steps: ['Choose metric (kg, cm) or imperial (lb, inches).', 'Enter weight and height.', 'Read your BMI category and healthy weight range.'],
    note: 'BMI is a general indicator, not a medical diagnosis. Consult a qualified clinician for personalized advice.'
  },
  {
    slug: 'water-intake-calculator', key: 'water', cat: 'utility',
    name: 'Daily Water Intake Calculator',
    seo: 'Daily Water Intake Calculator',
    desc: 'Free daily hydration calculator: estimate daily water needs from body weight, physical activity, and hot weather.',
    intro: 'Estimate daily water needs in litres and cups based on body weight, activity, and climate.',
    steps: ['Enter your weight in kg.', 'Select activity level and hot-weather adjustment.', 'Read daily intake in litres and 250 ml cups.'],
    note: 'This is a general estimate. Follow your doctor\'s guidance if you have medical conditions.'
  },
  {
    slug: 'age-hijri-birthday-calculator', key: 'age', cat: 'utility',
    name: 'Age & Hijri Birthday Calculator',
    seo: 'Exact Age Calculator & Islamic Hijri Birthday Date',
    desc: 'Calculate exact chronological age in years, months, days, next birthday countdown, and Islamic Hijri birth date.',
    intro: 'Enter your date of birth to inspect exact age, days lived, and matching Islamic Hijri birth date.',
    steps: ['Choose your date of birth.', 'Read exact age, total days lived, and Hijri birth date.', 'Share summary if desired.']
  },
  {
    slug: 'password-generator', key: 'password', cat: 'utility',
    name: 'Cryptographic Strong Password Generator',
    seo: 'Strong Random Password Generator (Offline & Private)',
    desc: 'Generate strong random passwords locally using browser Web Crypto with customizable length and symbol sets.',
    intro: 'Create unbreakable random passwords completely offline inside your browser.',
    steps: ['Adjust password length and character types.', 'Tap Generate New Password.', 'Copy cleanly with one tap.']
  },
  {
    slug: 'percentage-profit-calculator', key: 'percentage', cat: 'utility',
    name: 'Percentage, Discount & Profit Calculator',
    seo: 'Percentage, Shopping Discount & Business Profit Calculator',
    desc: 'Calculate percentages, shopping discounts, and business profit margins instantly.',
    intro: 'Compute X% of Y, sale discounts, and net business profit percentage instantly.',
    steps: ['Enter percentage, cost, or selling price.', 'Read profit, margin, and discount savings instantly.']
  },
  {
    slug: 'prayer-times', key: 'prayer', cat: 'islamic',
    name: 'Lokutan Sallah (Prayer Times Calculator)',
    seo: 'Islamic Prayer Times Calculator for Nigeria & Worldwide Cities',
    desc: 'Calculate daily Fajr, Sunrise, Zuhr, Asr, Maghrib, Isha, and Last Third of Night times for Nigerian cities (Abuja, Kano, Kaduna, Lagos, Sokoto) or GPS location.',
    intro: 'Compute daily Salah times offline using astronomical solar calculations for Nigerian cities and worldwide GPS coordinates.',
    steps: ['Select your city or tap Use GPS Location.', 'Choose calculation method (Umm al-Qura / MWL / Egypt) and Asr school.', 'Read all 5 prayer times plus Sunrise and Tahajjud.']
  },
  {
    slug: 'zakat-fitr-fidya-kaffara', key: 'fitr', cat: 'islamic',
    name: 'Zakat al-Fitr, Fidya & Kaffara Calculator',
    seo: 'Zakat al-Fitr, Fidya & Kaffara Calculator (Hausa & English)',
    desc: 'Calculate Zakat al-Fitr (1 Sa per person), Fidya for missed fasts, and Kaffara (oath or fast-breaking) in food weight or local currency.',
    intro: 'Determine exact Zakat al-Fitr, Fidya, and Kaffara obligations in kilograms of staple grain or Naira/cash value.',
    steps: ['Select Zakat al-Fitr, Fidya, or Kaffara.', 'Enter family count or missed days and local grain/meal price.', 'View exact total due and share summary.']
  },
  {
    slug: 'asmaul-husna-finder', key: 'asma', cat: 'abjad',
    name: "Asma'ul Husna & Wird Matcher (99 Names of Allah)",
    seo: "99 Names of Allah (Asma'ul Husna) Abjad & Wird Matcher",
    desc: "Explore all 99 Names of Allah with Hausa & English meanings, exact Abjad Kabir totals, and smart matching by name total or spiritual need.",
    intro: "Browse the 99 Beautiful Names of Allah, match by your name Abjad number or daily need (Rizq, Knowledge, Protection, Healing), and send directly to the Tasbih counter.",
    steps: ['Enter your name or Abjad number, or filter by need.', 'View matching Names of Allah with Arabic, Hausa, and English meanings.', 'Tap Open in Tasbih to count daily dhikr.']
  },
  {
    slug: 'hausa-arabic-ajami-converter', key: 'ajami', cat: 'writing',
    name: 'Hausa to Arabic & Ajami Script Converter',
    seo: 'Hausa to Arabic & Classical Ajami Script Transliteration Tool',
    desc: 'Convert Hausa names, words, and phrases into clean Arabic and classical West African Ajami script (with ɓ, ɗ, ƙ, ts support) and inspect Abjad totals.',
    intro: 'Instantly convert Hausa and English text into Arabic or traditional Hausa Ajami script.',
    steps: ['Type Hausa or English words or names.', 'Toggle Standard Arabic or Classical Hausa Ajami mode.', 'Copy the Arabic/Ajami output or share directly.']
  }
];

const crumbs = (items) =>
  '<nav class="crumbs" aria-label="Breadcrumb" style="margin:6px 0 14px;font-size:.9rem">' +
  items.map((x) => (x.href ? `<a href="${esc(x.href)}">${esc(x.name)}</a>` : `<span>${esc(x.name)}</span>`)).join(' &rsaquo; ') +
  '</nav>';

// Same card look as the homepage list, built on the server
function cardHtml(p) {
  const href = '/p/' + esc(p.id);
  const img = p.imgCount ? `<a class="pimg" href="${href}"><img src="/api/img/${esc(p.id)}/0?v=${encodeURIComponent(p.updated || p.date || '')}" alt="" loading="lazy"></a>` : '';
  const tags = (p.tags || []).slice(0, 4).map((t) => `<a href="/tag/${esc(tagSlug(t))}" style="color:var(--mut);font-size:.8rem;margin-right:6px">#${esc(t)}</a>`).join('');
  return `<article class="pc">${img}<div class="pb"><span class="badge">${p.type === 'book' ? 'Book' : 'Blog'}</span><h3><a href="${href}">${esc(p.title)}</a></h3>${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}<div>${tags}</div><div class="pm"><span>${esc(String(p.date || '').slice(0, 10))}</span><a class="more" href="${href}">Read more</a></div></div></article>`;
}

function collectTags(posts) {
  const m = new Map();
  for (const p of posts) {
    for (const t of p.tags || []) {
      const s = tagSlug(t);
      if (!s) continue;
      const e = m.get(s) || { slug: s, name: String(t), posts: [] };
      e.posts.push(p);
      m.set(s, e);
    }
  }
  return m;
}

const livePosts = async (env) => (env.BLOG ? await getIndex(env) : []).filter((p) => p.type !== 'product' && isLive(p));

const pageNavHtml = (extra = '') =>
  `<div class="row" style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:0 0 14px">` +
  `<button type="button" class="btn sm ghost" onclick="if(history.length>1){history.back()}else{location.href='/'}">&#8592; Back</button>` +
  `<a class="btn sm" href="/">&#127968; Home Page</a>` +
  `<a class="btn sm ghost" href="/tools">&#128736;&#65039; Tools Hub</a>` +
  `<a class="btn sm ghost" href="/archive">&#128450;&#65039; All Posts</a>` +
  extra +
  `</div>`;

// Builds a full page from the site shell: own head tags + readable body. The page's own script
// leaves this content visible (window.__STATIC_PAGE) and hides the rest of the homepage.
async function staticPage(env, url, o) {
  const SITE = url.origin;
  const shell = (await fetchAssetHtml(env, url, ['/', '/index.html'])) || await env.ASSETS.fetch(new Request(new URL('/', url).toString()));
  let html = await shell.text();
  const link = SITE + o.path;
  const robotsMeta = o.noindex ? 'noindex,follow' : 'index,follow,max-snippet:-1,max-image-preview:large,max-video-preview:-1';
  const img = `${SITE}/og-1.png`;
  const ld = o.ld ? `<script type="application/ld+json">${JSON.stringify(o.ld).replace(/</g, '\\u003c')}</script>` : '';
  const flag =
    `<script>window.__STATIC_PAGE=1;${o.toolKey ? `window.__TOOL_KEY=${JSON.stringify(o.toolKey)};` : ''}<\/script>` +
    `<style>#home>*:not(#ssr)${o.toolKey ? ':not(#toolsSection)' : ''}{display:none!important}${o.toolKey ? '#home{display:flex;flex-direction:column}#ssr{order:2}' : ''}</style>`;
  const head = [
    `<title>${esc(o.title)}</title>`,
    `<meta name="description" content="${esc(o.desc)}">`,
    `<link rel="canonical" href="${esc(link)}">`,
    `<meta name="robots" content="${robotsMeta}">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${NAME}">`,
    `<meta property="og:title" content="${esc(o.title)}">`,
    `<meta property="og:description" content="${esc(o.desc)}">`,
    `<meta property="og:url" content="${esc(link)}">`,
    `<meta property="og:image" content="${esc(img)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(o.title)}">`,
    `<meta name="twitter:description" content="${esc(o.desc)}">`,
    `<meta name="twitter:image" content="${esc(img)}">`,
    ld,
    flag
  ]
    .filter(Boolean)
    .join('\n');
  const navBar = pageNavHtml();
  html = injectHead(html, head).replace('<!--SEO_BODY-->', () => `<div class="wrap text">${navBar}${o.body}<div style="margin-top:26px">${navBar}</div></div>`);
  html = injectCustom(html, env.BLOG ? await getSettings(env) : null);
  return new Response(html, {
    status: o.status || 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=120' }
  });
}

const breadcrumbLd = (SITE, items) => ({
  '@type': 'BreadcrumbList',
  itemListElement: items.map((x, i) => ({ '@type': 'ListItem', position: i + 1, name: x.name, item: SITE + x.path }))
});

async function notFoundPage(env, url) {
  return staticPage(env, url, {
    path: url.pathname,
    status: 404,
    noindex: true,
    title: `Page Not Found | ${NAME}`,
    desc: 'The requested page could not be found.',
    body: `<h1 class="sec">Page not found</h1><p class="mut">The link you opened does not exist or may have moved. Use the buttons above or below to return Home or explore Tools &amp; Posts.</p>`
  });
}

async function customWebPage(env, url, request, rawSlug) {
  const slug = String(rawSlug || '').toLowerCase();
  if (!env.BLOG || !CPAGE_SLUG_RE.test(slug)) return notFoundPage(env, url);
  const raw = await env.BLOG.get(`cpage:${slug}`);
  if (!raw) return notFoundPage(env, url);
  let p = null;
  try {
    p = JSON.parse(raw);
  } catch (e) {
    return notFoundPage(env, url);
  }
  if (!p || (p.status === 'draft' && !authed(request, env) && !hasAdminCookie(request))) {
    return notFoundPage(env, url);
  }
  const stealthHead = `<script data-cfasync="false">(function(){try{var st=localStorage.getItem('allarbaa_stealth'),ia=localStorage.getItem('is_admin'),ak=sessionStorage.getItem('ak');if(ak||ia==='1'||st==='1'){window['ALLARBAA_ADMIN_STEALTH']=true;window['ALLARBAA_IS_ADMIN']=true;}}catch(e){}})();<\/script>`;
  const hitScript = `<script>(function(){try{var adm=!!(window.ALLARBAA_ADMIN_STEALTH||window.ALLARBAA_IS_ADMIN||sessionStorage.getItem('ak')||localStorage.getItem('is_admin')==='1'||localStorage.getItem('allarbaa_stealth')==='1');if(!adm){fetch('/api/hit',{method:'POST',headers:{'content-type':'application/json'},keepalive:true}).catch(function(){});}}catch(e){}})();<\/script>`;
  const navBarHtml = p.showNavBar !== false
    ? `<div id="allarbaa-page-bar" style="position:sticky;top:0;z-index:99999;display:flex;align-items:center;justify-content:space-between;gap:10px;padding:8px 14px;background:rgba(7,21,43,.92);backdrop-filter:blur(10px);border-bottom:1px solid rgba(255,255,255,.14);font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;color:#eef6ff"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap"><button type="button" onclick="if(history.length>1){history.back()}else{location.href='/'}" style="background:rgba(255,255,255,.08);color:#eef6ff;border:1px solid rgba(255,255,255,.22);border-radius:8px;padding:6px 12px;cursor:pointer;font:inherit;font-weight:600">&#8592; Back</button><a href="/" style="background:linear-gradient(135deg,#7fd6ff,#3b9cff);color:#04101f;text-decoration:none;border-radius:8px;padding:6px 12px;font-weight:700">&#127968; Home Page</a><a href="/tools" style="color:#9bb7e5;text-decoration:none;padding:4px 8px;font-weight:600">Tools Hub</a></div><span style="color:#d4af37;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.title)}</span></div>`
    : '';
  const rawHtml = String(p.html || '');
  const rawCss = String(p.css || '').trim();
  const rawJs = String(p.js || '').trim();
  const isFullDoc = /<!doctype|<html[\s>]/i.test(rawHtml);
  let out = '';
  if (isFullDoc) {
    out = rawHtml;
    const headAdd = stealthHead + (rawCss ? `<style>${rawCss}</style>` : '');
    if (/<\/head>/i.test(out)) out = out.replace(/<\/head>/i, () => headAdd + '\n</head>');
    else out = headAdd + out;
    if (navBarHtml) {
      if (/<body[^>]*>/i.test(out)) out = out.replace(/<body[^>]*>/i, (m) => m + '\n' + navBarHtml);
      else out = navBarHtml + out;
    }
    const tailAdd = (rawJs ? `<script>${rawJs}<\/script>` : '') + hitScript;
    if (/<\/body>/i.test(out)) out = out.replace(/<\/body>/i, () => tailAdd + '\n</body>');
    else out += tailAdd;
  } else {
    const SITE = url.origin;
    const link = `${SITE}/page/${esc(p.slug)}`;
    out = `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">${stealthHead}<title>${esc(p.title)} | ${NAME}</title>${p.desc ? `<meta name="description" content="${esc(p.desc)}">` : ''}<link rel="canonical" href="${link}"><meta name="robots" content="${p.status === 'draft' ? 'noindex' : 'index,follow'}"><style>body{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#07152b;color:#eef6ff;line-height:1.6}${rawCss}</style></head><body>${navBarHtml}<div id="allarbaa-custom-root">${rawHtml}</div>${rawJs ? `<script>${rawJs}<\/script>` : ''}${hitScript}</body></html>`;
  }
  return new Response(out, {
    status: 200,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache, must-revalidate' }
  });
}

async function archivePage(env, url) {
  const SITE = url.origin;
  const posts = (await livePosts(env)).slice(0, 500);
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'All posts' }]) +
    `<h1 class="sec">All posts and books</h1><p class="mut">Every article and book on ${NAME}, newest first.</p>` +
    (posts.length ? `<div class="grid">${posts.map(cardHtml).join('')}</div>` : '<p class="mut">Nothing has been published yet.</p>') +
    `<p style="margin-top:18px"><a href="/tags">Browse by topic</a> &middot; <a href="/tools">Free tools</a></p>`;
  return staticPage(env, url, {
    path: '/archive',
    title: `All posts and books | ${NAME}`,
    desc: `Browse every blog post and book on ${NAME}: reading, health research, web guides and more.`,
    body,
    noindex: !posts.length,
    ld: { '@context': 'https://schema.org', '@graph': [{ '@type': 'CollectionPage', name: 'All posts and books', url: SITE + '/archive' }, breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'All posts', path: '/archive' }])] }
  });
}

async function tagsPage(env, url) {
  const SITE = url.origin;
  const tags = [...collectTags(await livePosts(env)).values()].sort((a, b) => b.posts.length - a.posts.length || a.name.localeCompare(b.name));
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'Topics' }]) +
    `<h1 class="sec">Topics</h1><p class="mut">Pick a topic to see every post about it.</p>` +
    (tags.length
      ? `<ul class="feat">${tags.map((t) => `<li><a href="/tag/${esc(t.slug)}">#${esc(t.name)} (${t.posts.length})</a></li>`).join('')}</ul>`
      : '<p class="mut">Topics will appear when posts have tags.</p>');
  return staticPage(env, url, {
    path: '/tags',
    title: `Topics | ${NAME}`,
    desc: `Browse ${NAME} by topic: health, books, blogging, web guides and more.`,
    body,
    noindex: !tags.length,
    ld: { '@context': 'https://schema.org', '@graph': [breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'Topics', path: '/tags' }])] }
  });
}

async function tagPage(env, url, rawSlug) {
  const SITE = url.origin;
  let slug = rawSlug;
  try {
    slug = decodeURIComponent(rawSlug);
  } catch (e) {}
  const tags = collectTags(await livePosts(env));
  const t = tags.get(slug);
  if (!t) return notFoundPage(env, url);
  const posts = t.posts.slice(0, 200);
  const others = [...tags.values()].filter((x) => x.slug !== slug).sort((a, b) => b.posts.length - a.posts.length).slice(0, 12);
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'Topics', href: '/tags' }, { name: '#' + t.name }]) +
    `<h1 class="sec">Posts about ${esc(t.name)}</h1><p class="mut">${posts.length} ${posts.length === 1 ? 'post' : 'posts'} tagged &ldquo;${esc(t.name)}&rdquo; on ${NAME}.</p>` +
    `<div class="grid">${posts.map(cardHtml).join('')}</div>` +
    (others.length ? `<h2 style="margin-top:24px">More topics</h2><ul class="feat">${others.map((x) => `<li><a href="/tag/${esc(x.slug)}">#${esc(x.name)}</a></li>`).join('')}</ul>` : '');
  const path = '/tag/' + t.slug;
  return staticPage(env, url, {
    path,
    title: `${t.name}: posts and guides | ${NAME}`,
    desc: `Read ${posts.length} ${posts.length === 1 ? 'post' : 'posts'} about ${t.name} on ${NAME}.`,
    body,
    noindex: posts.length < 2, // a topic page with one post is too thin to index
    ld: { '@context': 'https://schema.org', '@graph': [{ '@type': 'CollectionPage', name: t.name, url: SITE + path }, breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'Topics', path: '/tags' }, { name: t.name, path }])] }
  });
}

// Product cards found in posts, newest first
function storeItems(posts) {
  const out = [];
  for (const p of posts) for (const c of p.cards || []) out.push({ ...c, postId: p.id, postTitle: p.title, date: p.date });
  return out;
}

function productCardHtml(c, withReview) {
  const img = c.image ? `<img src="${esc(c.image)}" alt="${esc(c.title)}" loading="lazy">` : '';
  return `<div class="pcard">${img}<div class="pcard-b"><h4>${esc(c.title)}</h4>${c.price ? `<div class="pcard-price">${esc(c.price)}</div>` : ''}<div class="pcard-act">${withReview && c.postId ? `<a class="btn sm ghost" href="/p/${esc(c.postId)}">Read review</a> ` : ''}<a class="aff-btn" href="${esc(c.link)}" target="_blank" rel="sponsored nofollow noopener">Buy now</a></div></div></div>`;
}

async function storePage(env, url) {
  const SITE = url.origin;
  const reviews = (await livePosts(env)).filter((p) => p.cards && p.cards.length);
  const items = storeItems(reviews).slice(0, 36);
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'Store' }]) +
    `<h1 class="sec">Store: reviews and recommended products</h1>` +
    `<p class="mut">Products we recommend, each one explained in a post. Some links are affiliate links: if you buy through them we may earn a small commission at no extra cost to you.</p>` +
    (items.length
      ? `<div class="pgrid">${items.map((c) => productCardHtml(c, true)).join('')}</div>` +
        `<h2 style="margin-top:26px">Latest product posts</h2><div class="grid">${reviews.slice(0, 12).map(cardHtml).join('')}</div>`
      : '<p class="mut">Product reviews are coming soon.</p>');
  return staticPage(env, url, {
    path: '/store',
    title: `Store: reviews and recommended products | ${NAME}`,
    desc: `Honest product reviews and recommendations on ${NAME}, with links to buy from trusted stores.`,
    body,
    noindex: !items.length,
    ld: { '@context': 'https://schema.org', '@graph': [{ '@type': 'CollectionPage', name: 'Store', url: SITE + '/store' }, breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'Store', path: '/store' }])] }
  });
}

async function toolsIndexPage(env, url) {
  const SITE = url.origin;
  const res = await fetchAssetHtml(env, url, ['/tools', '/tools.html', '/tools/']);
  if (res && res.ok) {
    const settings = env.BLOG ? await getSettings(env) : null;
    const boot = `<script>window.__TOOLS_HUB_MODE='dir';window.__TOOL_KEY='';window.__TOOL_SLUG='';<\/script>`;
    let html = (await res.text()).split(DEFAULT_SITE).join(SITE);
    html = html.replace('<!--SEO_HEAD_END-->', () => boot + '\n<!--SEO_HEAD_END-->');
    html = injectCustom(html, settings);
    const headers = new Headers(res.headers);
    headers.delete('content-length');
    headers.delete('etag');
    headers.set('content-type', 'text/html; charset=utf-8');
    headers.set('cache-control', 'no-cache, must-revalidate');
    return new Response(html, { status: 200, headers });
  }
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'Free tools' }]) +
    `<h1 class="sec">Free online tools</h1><p class="mut">Organized client-side utilities: Islamic &amp; Fiqh tools, Advanced Abjad, Bugun Taurari (Ilm al-Nujum), Love &amp; Marriage Compatibility, Writing &amp; Web tools, and Health utilities.</p>` +
    `<div class="grid">${TOOL_PAGES.map((t) => `<article class="pc"><div class="pb"><span class="badge">${esc(t.cat || 'Tool')}</span><h3><a href="/tools/${t.slug}">${esc(t.name)}</a></h3><p>${esc(t.desc)}</p><div class="pm"><span></span><a class="more" href="/tools/${t.slug}">Open tool</a></div></div></article>`).join('')}</div>`;
  return staticPage(env, url, {
    path: '/tools',
    title: `Tools Hub | ${NAME}`,
    desc: `Free organized tools on ${NAME}: Abjad calculator, Bugun Taurari, Love Compatibility, Zakat, Mirath, Tasbih, SEO & Health calculators.`,
    body,
    ld: { '@context': 'https://schema.org', '@graph': [{ '@type': 'CollectionPage', name: 'Tools Hub Directory', url: SITE + '/tools' }, breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'Free tools', path: '/tools' }])] }
  });
}

async function toolPage(env, url, slug) {
  const SITE = url.origin;
  const cleanSlug = String(slug || '').replace(/\/+$/, '').toLowerCase();
  if (Object.prototype.hasOwnProperty.call(TOOL_REDIRECTS, cleanSlug)) {
    return Response.redirect(`${SITE}/tools/${TOOL_REDIRECTS[cleanSlug]}`, 301);
  }
  const t = TOOL_PAGES.find((x) => x.slug === cleanSlug);
  if (!t) return notFoundPage(env, url);
  const path = '/tools/' + t.slug;
  const link = SITE + path;
  const ld = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'SoftwareApplication',
        name: t.name,
        url: link,
        description: t.desc,
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Any (web browser)',
        inLanguage: ['en', 'ha', 'ar'],
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@type': 'Organization', name: NAME, url: SITE + '/' }
      },
      breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: 'Tools Hub', path: '/tools' }, { name: t.name, path }])
    ]
  };
  const assetsRes = await fetchAssetHtml(env, url, ['/tools', '/tools.html', '/tools/']);
  if (assetsRes && assetsRes.ok) {
    const settings = env.BLOG ? await getSettings(env) : null;
    const img = `${SITE}/og-1.png`;
    const bootScript = `<script>window.__TOOLS_HUB_MODE='calc';window.__TOOL_KEY=${JSON.stringify(t.key)};window.__TOOL_SLUG=${JSON.stringify(t.slug)};<\/script>`;
    const head = [
      `<title>${esc(t.seo)} | ${NAME}</title>`,
      `<meta name="description" content="${esc(t.desc)}">`,
      `<link rel="canonical" href="${esc(link)}">`,
      `<link rel="alternate" hreflang="en" href="${esc(link)}">`,
      `<link rel="alternate" hreflang="ha" href="${esc(link)}">`,
      `<link rel="alternate" hreflang="ar" href="${esc(link)}">`,
      `<link rel="alternate" hreflang="x-default" href="${esc(link)}">`,
      `<meta name="robots" content="index,follow,max-snippet:-1,max-image-preview:large,max-video-preview:-1">`,
      `<meta property="og:type" content="website">`,
      `<meta property="og:site_name" content="${NAME}">`,
      `<meta property="og:title" content="${esc(t.seo)} | ${NAME}">`,
      `<meta property="og:description" content="${esc(t.desc)}">`,
      `<meta property="og:url" content="${esc(link)}">`,
      `<meta property="og:image" content="${esc(img)}">`,
      `<meta name="twitter:card" content="summary_large_image">`,
      `<meta name="twitter:title" content="${esc(t.seo)} | ${NAME}">`,
      `<meta name="twitter:description" content="${esc(t.desc)}">`,
      `<meta name="twitter:image" content="${esc(img)}">`,
      `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`,
      bootScript
    ].join('\n');
    let html = (await assetsRes.text()).split(DEFAULT_SITE).join(SITE);
    html = injectHead(html, head);
    html = html
      .replace(/<h1 id="pageMainHeading"[^>]*>[\s\S]*?<\/h1>/i, () => `<h1 id="pageMainHeading">${esc(t.name)}</h1>`)
      .replace(/<p class="tools-intro-sub"[^>]*>[\s\S]*?<\/p>/i, () => `<p class="tools-intro-sub">${esc(t.intro)}</p>`);
    html = injectCustom(html, settings);
    return new Response(html, {
      status: 200,
      headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache, must-revalidate' }
    });
  }
  const body =
    crumbs([{ name: 'Home', href: '/' }, { name: 'Tools Hub', href: '/tools' }, { name: t.name }]) +
    `<h1 class="sec">${esc(t.name)}</h1><p class="lead">${esc(t.intro)}</p>` +
    `<h2>How to use it</h2><ol>${t.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>` +
    (t.note ? `<p class="mut">${esc(t.note)}</p>` : '') +
    `<h2>More free tools</h2><ul class="feat">${TOOL_PAGES.filter((x) => x.slug !== t.slug).map((x) => `<li><a href="/tools/${x.slug}">${esc(x.name)}</a></li>`).join('')}</ul>`;
  return staticPage(env, url, {
    path,
    toolKey: t.key,
    title: `${t.seo} | ${NAME}`,
    desc: t.desc,
    body,
    ld
  });
}

/* ====================================================================== */
/* Backup & restore (admin only). Moves data in small chunks so it works   */
/* on the free plan; the page drives the loop and builds/reads the file.   */
/* ====================================================================== */
const BACKUP_KEY_RE = /^(?:(?:post|img|simg|sub|comments|claims|paid|rx|cpage|unlocktok):[\w.@+:%-]{1,200}|index|cpages:index|settings|stat:site|stat:analytics)$/;

async function backupList(env) {
  const keys = [];
  let cursor;
  do {
    const r = await env.BLOG.list({ cursor, limit: 1000 });
    for (const k of r.keys) if (BACKUP_KEY_RE.test(k.name)) keys.push({ k: k.name, m: (k.metadata && Object.keys(k.metadata).length) ? k.metadata : undefined });
    cursor = r.list_complete ? undefined : r.cursor;
  } while (cursor && keys.length < 20000);
  return keys;
}

async function backupRead(env, names) {
  const entries = [];
  let size = 0;
  let taken = 0;
  for (const name of (Array.isArray(names) ? names : []).slice(0, 40)) {
    if (!BACKUP_KEY_RE.test(String(name))) {
      taken++;
      continue;
    }
    const v = await env.BLOG.get(name);
    if (v != null) {
      if (entries.length && size + v.length > 5000000) break; // keep each reply small; the page asks again
      entries.push({ k: name, v });
      size += v.length;
    }
    taken++;
  }
  return { entries, taken };
}

function validRestore(k, v, m) {
  if (typeof k !== 'string' || typeof v !== 'string' || !BACKUP_KEY_RE.test(k) || v.length > 12000000) return false;
  if (/^(img|simg):/.test(k)) return /^data:image\/(jpeg|png|webp);base64,/.test(v);
  if (k === 'stat:site') return /^\d{1,12}$/.test(v);
  if (k.startsWith('sub:')) return v.length < 100 && (m == null || typeof m === 'object');
  try {
    JSON.parse(v);
    return true;
  } catch (e) {
    return false;
  }
}

async function restoreWrite(env, entries) {
  let restored = 0;
  let skipped = 0;
  for (const e of (Array.isArray(entries) ? entries : []).slice(0, 40)) {
    if (!e || !validRestore(e.k, e.v, e.m)) {
      skipped++;
      continue;
    }
    const meta = e.k.startsWith('sub:') && e.m && typeof e.m === 'object' ? { metadata: { d: String(e.m.d || ''), ...(e.m.via ? { via: String(e.m.via) } : {}) } } : undefined;
    await env.BLOG.put(e.k, e.v, meta);
    restored++;
  }
  return { restored, skipped };
}

// Product cards inside posts: [[card:Title|Price|ImageURL|BuyLink]] (price and image are optional)
function cardParts(inner) {
  const parts = String(inner).split('|').map((x) => x.trim());
  if (parts.length < 2) return null;
  const link = safeUrl(parts[parts.length - 1]);
  const title = parts[0].slice(0, 120);
  if (!link || !title) return null;
  return {
    title,
    price: parts.length > 2 ? parts[1].slice(0, 40) : '',
    image: parts.length > 3 ? safeUrl(parts[2]) : '',
    link
  };
}

function parseCards(text) {
  const out = [];
  String(text || '').replace(/\[\[card:([^\]]+)\]\]/g, (m, inner) => {
    const c = cardParts(inner);
    if (c) out.push(c);
    return m;
  });
  return out.slice(0, 6);
}


// ---------- Legal pages ----------
const LEGAL = {
  terms: {
    name: 'Terms of Use',
    desc: 'The terms for using this website.',
    html: `<p>By using this website you agree to these terms. If you do not agree, please do not use the site.</p>
<h2>Content</h2><p>Posts, books and tools are shared for information and learning. We try to keep them correct, but we do not promise that everything is complete or free of mistakes.</p>
<h2>Your use</h2><p>You may read and share links to our pages. Do not copy our posts or books and publish them as your own, and do not misuse the site, its forms or its comments.</p>
<h2>Comments and messages</h2><p>Be respectful. We may remove comments that are abusive, spam or unlawful.</p>
<h2>Purchases</h2><p>Paid books are sold under the payment details shown on the book page. Links to other stores take you to websites we do not control.</p>
<h2>Changes</h2><p>We may update these terms from time to time. Continued use means you accept the updated terms.</p>
<p>Questions? Use the contact details on the homepage.</p>`
  },
  disclaimer: {
    name: 'Disclaimer',
    desc: 'Important notes about the information and tools on this website.',
    html: `<h2>General information only</h2><p>Everything on this website is for general information and education. It is not professional advice.</p>
<h2>Health tools</h2><p>The BMI and water calculators give rough estimates. They are not medical advice. Please speak to a doctor or health worker about your own situation.</p>
<h2>Religious and Zakat tools</h2><p>The Zakat calculator, Hijri date converter and similar tools are aids only. Scholars differ on some details, so please ask a qualified scholar about your own case.</p>
<h2>Traditional and spiritual texts</h2><p>Books and summaries about spiritual or traditional knowledge are shared for study and history. We do not promise any result from them.</p>
<h2>Earnings</h2><p>Posts about making money show what is possible, not what will happen to you. Results depend on your effort, skills and market.</p>
<h2>External links</h2><p>We are not responsible for the content or safety of websites we link to.</p>`
  },
  'affiliate-disclosure': {
    name: 'Affiliate Disclosure',
    desc: 'How affiliate links and commissions work on this website.',
    html: `<p>Some links on this website are affiliate links. If you click one and buy something, we may earn a small commission. You pay the same price, and the commission does not change what you pay.</p>
<p>We only recommend things we believe are useful to readers. Our opinions are our own, and a commission never decides what we write.</p>
<p>As an Amazon Associate I earn from qualifying purchases.</p>
<p>We may also take part in the affiliate programs of other stores, such as Jumia and Konga. Product cards and buy buttons on the site may use such links.</p>`
  }
};

async function legalPage(env, url, key) {
  const L = LEGAL[key];
  if (!L) return null;
  const SITE = url.origin, path = '/' + key;
  const body = crumbs([{ name: 'Home', href: '/' }, { name: L.name }]) + `<h1 class="sec">${esc(L.name)}</h1><div class="wrap text" style="padding:0">${L.html}</div>`;
  return staticPage(env, url, {
    path,
    title: `${L.name} | ${NAME}`,
    desc: L.desc,
    body,
    ld: { '@context': 'https://schema.org', '@graph': [breadcrumbLd(SITE, [{ name: 'Home', path: '/' }, { name: L.name, path }])] }
  });
}


// ---------- IndexNow: tells Bing, Yandex and others about new pages at once (Google does not use it) ----------
const INDEXNOW_KEY = '04de79cf454c4007ccfb8252008f2de8';
async function indexNow(origin, urls) {
  try {
    const list = [...new Set(urls)].filter((u) => typeof u === 'string' && u.startsWith(origin)).slice(0, 100);
    if (!list.length) return { sent: 0 };
    const r = await fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host: new URL(origin).host, key: INDEXNOW_KEY, keyLocation: `${origin}/${INDEXNOW_KEY}.txt`, urlList: list }),
      signal: AbortSignal.timeout(3000)
    });
    return { sent: list.length, status: r.status };
  } catch (e) {
    return { sent: 0, error: 'unreachable' };
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p.startsWith('/api/')) return await api(request, env, url);
      if (p === `/${INDEXNOW_KEY}.txt`) return new Response(INDEXNOW_KEY, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (p === '/sitemap.xml') return await sitemap(env, url.origin);
      if (p === '/feed.xml') return await feed(env, url.origin);
      if (p === '/robots.txt') return robots(url.origin);
      if (p.startsWith('/p/')) return await postPage(env, url, request);
      const pn = p.length > 1 ? p.replace(/\/+$/, '') : p;
      if (pn === '/page' || pn === '/pages') return Response.redirect(url.origin + '/', 302);
      if (pn.startsWith('/pages/')) return Response.redirect(`${url.origin}/page/${pn.slice(7)}`, 301);
      if (pn.startsWith('/page/')) return await customWebPage(env, url, request, pn.slice(6));
      if (pn === '/tool') return Response.redirect(url.origin + '/tools', 301);
      if (pn.startsWith('/tool/')) return Response.redirect(`${url.origin}/tools/${pn.slice(6)}`, 301);
      if (pn === '/archive') return await archivePage(env, url);
      if (pn === '/tags') return await tagsPage(env, url);
      if (pn.startsWith('/tag/')) return await tagPage(env, url, pn.slice(5));
      if (pn === '/store') return await storePage(env, url);
      if (Object.prototype.hasOwnProperty.call(LEGAL, pn.slice(1)) && pn.indexOf('/', 1) < 0) return await legalPage(env, url, pn.slice(1));
      if (pn === '/tools' || pn === '/tools.html') return await toolsIndexPage(env, url);
      if (pn.startsWith('/tools/')) return await toolPage(env, url, pn.slice(7));
      if (p === '/' || p === '/index.html') return await withOrigin(request, env, url);
    } catch (e) {
      return json({ error: 'server_error' }, 500);
    }
    return env.ASSETS.fetch(request);
  }
};
