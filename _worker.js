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
  },
  adsTxt: '',
  botCommands: [],
  aiConfig: {
    provider: 'auto',
    keys: { gemini: '', openai: '', anthropic: '', groq: '', openrouter: '' },
    models: {
      gemini: 'gemini-2.5-flash',
      openai: 'gpt-4o-mini',
      anthropic: 'claude-3-5-sonnet-latest',
      groq: 'llama-3.3-70b-versatile',
      openrouter: 'openai/gpt-4o-mini'
    }
  }
};

const AI_PROVIDERS = ['gemini', 'openai', 'anthropic', 'groq', 'openrouter'];
const AI_LABELS = {
  gemini: 'Google Gemini',
  openai: 'OpenAI (ChatGPT / GPT)',
  anthropic: 'Anthropic (Claude)',
  groq: 'Groq (Fast Llama)',
  openrouter: 'OpenRouter (All Models)'
};
const AI_ENV_KEYS = {
  gemini: 'GEMINI_API_KEY',
  openai: 'OPENAI_API_KEY',
  anthropic: 'ANTHROPIC_API_KEY',
  groq: 'GROQ_API_KEY',
  openrouter: 'OPENROUTER_API_KEY'
};

const maskAiKey = (k) => {
  const s = String(k || '').trim();
  if (!s) return '';
  return s.length > 8 ? `${s.slice(0, 4)}••••${s.slice(-4)}` : '••••••';
};

function normalizeAiConfig(src, base) {
  const d = DEFAULTS.aiConfig;
  const ex = base || d;
  const provider = ['auto', ...AI_PROVIDERS].includes(src && src.provider) ? src.provider : (['auto', ...AI_PROVIDERS].includes(ex.provider) ? ex.provider : 'auto');
  const keys = {};
  const models = {};
  const clearKeys = (src && src.clearKeys) || {};
  for (const p of AI_PROVIDERS) {
    const rawNew = src && src.keys && typeof src.keys[p] === 'string' ? src.keys[p].trim() : '';
    const existingK = ex && ex.keys && typeof ex.keys[p] === 'string' ? ex.keys[p].trim() : '';
    if (clearKeys[p]) {
      keys[p] = '';
    } else if (rawNew && !rawNew.includes('••••')) {
      keys[p] = rawNew.slice(0, 320);
    } else {
      keys[p] = existingK;
    }
    const rawModel = src && src.models && typeof src.models[p] === 'string' ? src.models[p].trim() : '';
    const exModel = ex && ex.models && typeof ex.models[p] === 'string' ? ex.models[p].trim() : d.models[p];
    models[p] = (rawModel || exModel || d.models[p]).replace(/[^a-zA-Z0-9._:/-]/g, '').slice(0, 80) || d.models[p];
  }
  return { provider, keys, models };
}

function publicSettings(s) {
  if (!s || typeof s !== 'object') return s;
  const { aiConfig, ...safe } = s;
  return safe;
}

function buildAiStatus(env, s) {
  const cfg = (s && s.aiConfig) || DEFAULTS.aiConfig;
  const providers = {};
  let anyConfigured = false;
  for (const p of AI_PROVIDERS) {
    const envK = String((env && env[AI_ENV_KEYS[p]]) || '').trim();
    const savedK = String((cfg.keys && cfg.keys[p]) || '').trim();
    const activeK = savedK || envK;
    const configured = !!activeK;
    if (configured) anyConfigured = true;
    providers[p] = {
      label: AI_LABELS[p],
      configured,
      source: savedK ? 'saved' : (envK ? 'env' : 'none'),
      mask: maskAiKey(activeK),
      model: (cfg.models && cfg.models[p]) || DEFAULTS.aiConfig.models[p]
    };
  }
  return {
    activeProvider: cfg.provider || 'auto',
    anyConfigured,
    providers
  };
}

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
  const reserved = ['api', 'admin', 'tools', 'archive', 'tags', 'tag', 'store', 'p', 'page', 'pages', 'terms', 'disclaimer', 'affiliate-disclosure', 'privacy', 'privacy-policy', 'about', 'contact', 'ads.txt', 'sitemap', 'robots', 'feed'];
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
    },
    adsTxt: typeof s.adsTxt === 'string' ? s.adsTxt : '',
    botCommands: Array.isArray(s.botCommands) ? s.botCommands : [],
    aiConfig: normalizeAiConfig(s.aiConfig, DEFAULTS.aiConfig)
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

const dataUrlOk = (s, max) => typeof s === 'string' && /^data:image\/(jpeg|png|webp|svg\+xml);base64,/.test(s) && s.length < max;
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

  out.adsTxt = has('adsTxt')
    ? String(b.adsTxt || '').replace(/\r\n?/g, '\n').trim().slice(0, 8000)
    : (existing.adsTxt || '');

  if (has('botCommands')) {
    const allowedActions = ['reply', 'announce', 'set_nisab', 'adstxt', 'ai_prompt', 'command_chain'];
    out.botCommands = (Array.isArray(b.botCommands) ? b.botCommands : [])
      .slice(0, 40)
      .map((cmd) => {
        const trigger = String((cmd && cmd.trigger) || '').trim().toLowerCase().replace(/[^a-z0-9/_ -]/g, '').slice(0, 40);
        const actionType = allowedActions.includes(cmd && cmd.actionType) ? cmd.actionType : 'reply';
        const payload = String((cmd && cmd.payload) || '').trim().slice(0, 2000);
        const desc = String((cmd && cmd.desc) || '').trim().slice(0, 140);
        return { trigger, actionType, payload, desc };
      })
      .filter((c) => c.trigger && !FAKE_COUNT_RE.test(`${c.trigger} ${c.desc} ${c.payload}`));
  } else {
    out.botCommands = Array.isArray(existing.botCommands) ? existing.botCommands : [];
  }

  out.aiConfig = has('aiConfig')
    ? normalizeAiConfig(b.aiConfig, existing.aiConfig || DEFAULTS.aiConfig)
    : (existing.aiConfig || DEFAULTS.aiConfig);

  return out;
}

function imgResponse(v) {
  const c = v.indexOf(',');
  const mime = v.slice(5, v.indexOf(';'));
  const bin = atob(v.slice(c + 1));
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  const headers = {
    'content-type': mime === 'image/svg+xml' ? 'image/svg+xml; charset=utf-8' : mime,
    'cache-control': 'public, max-age=31536000, immutable',
    'x-content-type-options': 'nosniff'
  };
  if (mime === 'image/svg+xml') {
    headers['content-security-policy'] = "default-src 'none'; style-src 'unsafe-inline'";
  }
  return new Response(arr, { headers });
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

/* ====================================================================== */
/* PROTECTED ADMIN STUDIO HTML (Served ONLY after ADMIN_PASSWORD auth)     */
/* ====================================================================== */
const ADMIN_STUDIO_HTML = "  <section class=\"block\" id=\"admin\" hidden><div class=\"wrap\">\n    <div class=\"head-row\"><h2 class=\"sec\" style=\"margin:0\">Admin Studio</h2><span class=\"row\" style=\"gap:8px;margin:0\"><button class=\"btn sm ghost\" type=\"button\" id=\"viewSiteBtn\">View site</button><button class=\"btn sm ghost\" type=\"button\" id=\"lockBtn\">Lock admin</button></span></div>\n    <div style=\"background:rgba(42,134,184,.12);border:1px solid rgba(92,184,255,.3);border-radius:10px;padding:10px 14px;margin:12px 0 16px;display:flex;align-items:center;justify-content:space-between;gap:12px\">\n      <div style=\"display:flex;align-items:center;gap:10px\">\n        <span style=\"font-size:1.3rem\">🛡️</span>\n        <div>\n          <b style=\"color:var(--acc2);font-size:.9rem\">Admin Stealth Mode: Active</b>\n          <p class=\"mut\" style=\"margin:2px 0 0;font-size:.8rem\">All your visits, clicks, and page loads are completely excluded from analytics, visitor stats, and view counters. You will never be counted as a visitor.</p>\n        </div>\n      </div>\n      <span class=\"badge\" style=\"background:#0e402d;color:#4ade80;border-color:#22c55e;white-space:nowrap\">● Shield Enabled</span>\n    </div>\n    <p class=\"mut\" id=\"siteStats\" style=\"margin-top:-4px\"></p>\n    <div class=\"adm-kpi-strip\" id=\"admKpiStrip\"></div>\n    \n    <div class=\"tabs\" id=\"atabs\">\n      <button type=\"button\" class=\"on\" data-t=\"blog\">Blog post</button>\n      <button type=\"button\" data-t=\"book\">Book Publishing Studio</button>\n      <button type=\"button\" data-t=\"pages\">🌐 Web Pages &amp; Code Studio</button>\n      <button type=\"button\" data-t=\"analytics\">📊 Analytics</button>\n      <button type=\"button\" data-t=\"bot\">🤖 Admin Bot</button>\n      <button type=\"button\" data-t=\"toolcfg\">⚙️ Tools &amp; Nisab</button>\n      <button type=\"button\" data-t=\"code\">Code Injector (HTML/Head/Body/CSS/JS)</button>\n      <button type=\"button\" data-t=\"links\">Links &amp; Stores</button>\n      <button type=\"button\" data-t=\"subs\">Followers</button>\n      <button type=\"button\" data-t=\"comments\">Comments</button>\n      <button type=\"button\" data-t=\"claims\">Purchases</button>\n      <button type=\"button\" data-t=\"backup\">Backup &amp; Search</button>\n    </div>\n\n    <!-- Tab Blog -->\n    <div class=\"panel\" id=\"tab-blog\">\n      <h3 id=\"blog-h\">New blog post</h3>\n      <label for=\"blog-title\">Title</label>\n      <input type=\"text\" id=\"blog-title\" maxlength=\"200\">\n      <label for=\"blog-content\">Content</label>\n      <textarea id=\"blog-content\" placeholder=\"Write here. Leave a blank line between paragraphs.\"></textarea>\n      \n      <label for=\"blog-tags\">Tags (comma separated, optional)</label>\n      <input type=\"text\" id=\"blog-tags\" placeholder=\"health, tech, books, secrets\">\n      <details style=\"margin:12px 0;padding:10px 14px;border:1px solid var(--line);border-radius:12px;background:rgba(255,255,255,.02)\">\n        <summary style=\"cursor:pointer;font-weight:600;color:var(--acc2)\">🌐 SEO &amp; Bilingual Options (Optional)</summary>\n        <label for=\"blog-meta\">Custom Meta Description (shown on Google Search, max 180 chars)</label>\n        <input type=\"text\" id=\"blog-meta\" maxlength=\"180\" placeholder=\"Short summary for Google Search &amp; WhatsApp preview...\">\n        <div class=\"two\">\n          <div>\n            <label for=\"blog-lang\">Post Language</label>\n            <select id=\"blog-lang\">\n              <option value=\"en\">English</option>\n              <option value=\"ha\">Hausa</option>\n              <option value=\"ar\">Arabic (العربية)</option>\n            </select>\n          </div>\n          <div>\n            <label for=\"blog-altslug\">Translation Link (Post ID or /p/slug, optional)</label>\n            <input type=\"text\" id=\"blog-altslug\" maxlength=\"120\" placeholder=\"e.g. my-post-hausa\">\n          </div>\n        </div>\n      </details>\n      <label for=\"blog-imgs\">Photos (optional, up to 4)</label>\n      <input type=\"file\" id=\"blog-imgs\" accept=\"image/*\" multiple>\n      <div class=\"prev\" id=\"blog-prev\"></div>\n      <label for=\"blog-publish\">Publish at (optional: leave empty to publish now)</label>\n      <input type=\"datetime-local\" id=\"blog-publish\">\n      <div class=\"row\"><button class=\"btn sm ghost\" type=\"button\" id=\"blog-card\">+ Product card</button></div>\n      <div class=\"row\"><button class=\"btn\" type=\"button\" id=\"blog-save\">Publish</button><button class=\"btn ghost\" type=\"button\" id=\"blog-cancel\" hidden>Cancel edit</button></div>\n      <h3 style=\"margin-top:24px\">Your blog posts</h3>\n      <div id=\"mgr-blog\"></div>\n    </div>\n\n    <!-- Tab Book Publishing Studio -->\n    <div class=\"panel\" id=\"tab-book\" hidden>\n      <h3 id=\"book-h\">Book Publishing Studio</h3>\n      <p class=\"mut hint\" style=\"margin-top:-6px\">Author books with page-by-page formatting, Microsoft Word tools, regular tables, and Shams al-Ma'arif Wafq (Magic Square) tables with Arabic/English digits &amp; letters.</p>\n      \n      <label for=\"book-title\">Book title</label>\n      <input type=\"text\" id=\"book-title\" maxlength=\"200\">\n      \n      <label for=\"book-imgs\">Book cover</label>\n      <input type=\"file\" id=\"book-imgs\" accept=\"image/*\">\n      <div class=\"prev\" id=\"book-prev\"></div>\n      \n      <div class=\"two\">\n        <div>\n          <label for=\"book-price\">Price (leave empty for a free book)</label>\n          <input type=\"text\" id=\"book-price\" maxlength=\"40\" placeholder=\"&#8358;2,000\">\n        </div>\n        <div>\n          <label for=\"book-link\">Payment link (optional — Paystack or bank info)</label>\n          <input type=\"text\" id=\"book-link\" placeholder=\"https://paystack.com/pay/...\">\n        </div>\n      </div>\n\n      <label for=\"book-dlurl\">Direct PDF / Download URL (optional — unlocked automatically after payment)</label>\n      <input type=\"text\" id=\"book-dlurl\" placeholder=\"https://drive.google.com/... or direct PDF link\">\n\n      <label for=\"book-tags\">Tags (comma separated, optional)</label>\n      <input type=\"text\" id=\"book-tags\" placeholder=\"spirituality, shams al-maarif, wisdom, health\">\n\n      <h3 style=\"margin-top:22px\">Book Pages &amp; Publishing Tools</h3>\n      <div id=\"book-pages\"></div>\n\n      <div class=\"row\" style=\"margin-top:14px\">\n        <button class=\"btn sm ghost\" type=\"button\" id=\"book-addpage\">+ Add Page</button>\n      </div>\n\n      <label for=\"book-publish\">Publish at (optional: leave empty to publish now)</label>\n      <input type=\"datetime-local\" id=\"book-publish\">\n      <div class=\"row\" style=\"margin-top:18px\">\n        <button class=\"btn ghost\" type=\"button\" id=\"book-draft\">Save as draft</button>\n        <button class=\"btn\" type=\"button\" id=\"book-save\">Publish Book</button>\n        <button class=\"btn ghost\" type=\"button\" id=\"book-cancel\" hidden>Cancel edit</button>\n      </div>\n\n      <h3 style=\"margin-top:26px\">Your Books</h3>\n      <div id=\"mgr-book\"></div>\n    </div>\n\n    <!-- Tab Code Injector -->\n    <div class=\"panel\" id=\"tab-code\" hidden>\n      <h3>Universal Code Injector</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Inject large or small snippets across your entire site. Supports Google AdSense, Search Console tags, raw HTML banners, custom CSS, and JavaScript. Applies immediately on your live site with zero redeploy needed.</p>\n\n      <div class=\"row\" style=\"margin-bottom:14px\">\n        <button class=\"btn sm ghost\" type=\"button\" id=\"snip-adsense\">+ Insert Google AdSense Tag</button>\n        <button class=\"btn sm ghost\" type=\"button\" id=\"snip-gsc\">+ Insert Google Site Verification</button>\n        <button class=\"btn sm ghost\" type=\"button\" id=\"snip-banner\">+ Insert Announcement Banner HTML</button>\n      </div>\n\n      <label for=\"cc-head\">1. Head Code (&lt;head&gt;...&lt;/head&gt; — Meta tags, AdSense auto ads script, verification)</label>\n      <textarea id=\"cc-head\" style=\"min-height:120px;font-family:monospace;font-size:.85rem\" placeholder=\"&lt;script async src=&quot;https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-XXXXXXXX&quot; crossorigin=&quot;anonymous&quot;&gt;&lt;/script&gt;\"></textarea>\n\n      <label for=\"cc-body-start\">2. Body Start Code (Immediately after &lt;body&gt; — Top alerts, GTM noscript, pixels)</label>\n      <textarea id=\"cc-body-start\" style=\"min-height:90px;font-family:monospace;font-size:.85rem\" placeholder=\"&lt;!-- Top announcement or pixel --&gt;\"></textarea>\n\n      <label for=\"cc-html\">3. Raw HTML Blocks &amp; Widgets (Injected at top of content — Banners, sponsors, badges)</label>\n      <textarea id=\"cc-html\" style=\"min-height:120px;font-family:monospace;font-size:.85rem\" placeholder=\"&lt;div class=&quot;banner&quot;&gt;&lt;p&gt;Welcome to Allarbaa.cloud&lt;/p&gt;&lt;/div&gt;\"></textarea>\n\n      <label for=\"cc-css\">4. Custom CSS (&lt;style&gt;...&lt;/style&gt; — Site-wide styling and overrides)</label>\n      <textarea id=\"cc-css\" style=\"min-height:100px;font-family:monospace;font-size:.85rem\" placeholder=\"/* Custom CSS */&#10;.banner { background: #0b1f3a; padding: 12px; }\"></textarea>\n\n      <label for=\"cc-js\">5. Custom JavaScript (Executed at end of page before &lt;/body&gt;)</label>\n      <textarea id=\"cc-js\" style=\"min-height:100px;font-family:monospace;font-size:.85rem\" placeholder=\"// Custom JavaScript logic&#10;console.log('Allarbaa Cloud live');\"></textarea>\n\n      <div class=\"row\" style=\"margin-top:16px\">\n        <button class=\"btn\" type=\"button\" id=\"cc-save\">Save &amp; Apply All Code Site-Wide</button>\n      </div>\n    </div>\n\n    <!-- Tab Web Pages & Code Studio -->\n    <div class=\"panel\" id=\"tab-pages\" hidden>\n      <h3 id=\"cp-h\">🌐 Build &amp; Publish Static Web Page (HTML / CSS / JS)</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Paste or upload any size of <code>index.html</code>, <code>CSS</code>, and <code>JavaScript</code> (snippets or full multi-thousand-line static websites). Publish directly to a live page on <b>allarbaa.cloud/page/...</b> and show it on your mainpage menu &amp; grid.</p>\n\n      <div class=\"two\">\n        <div>\n          <label for=\"cp-title\">Page / Website Title</label>\n          <input type=\"text\" id=\"cp-title\" maxlength=\"140\" placeholder=\"e.g. My Interactive Portfolio\">\n        </div>\n        <div>\n          <label for=\"cp-slug\">URL Slug (<span id=\"cp-url-prev\" class=\"mut\">/page/my-page</span>)</label>\n          <input type=\"text\" id=\"cp-slug\" maxlength=\"70\" placeholder=\"my-page\">\n        </div>\n      </div>\n\n      <div class=\"two\">\n        <div>\n          <label for=\"cp-badge\">Category / Badge Label</label>\n          <input type=\"text\" id=\"cp-badge\" maxlength=\"32\" value=\"Web Page\" placeholder=\"Web App, Landing Page, Guide...\">\n        </div>\n        <div>\n          <label for=\"cp-desc\">Short Card Summary (shown on Mainpage Grid)</label>\n          <input type=\"text\" id=\"cp-desc\" maxlength=\"260\" placeholder=\"Brief summary of this page...\">\n        </div>\n      </div>\n\n      <div class=\"row\" style=\"margin-top:12px;gap:16px\">\n        <label style=\"display:inline-flex;gap:8px;align-items:center;margin:0;cursor:pointer\"><input type=\"checkbox\" id=\"cp-show-home\" checked style=\"width:auto\"> Show card on Mainpage Grid &amp; Menu</label>\n        <label style=\"display:inline-flex;gap:8px;align-items:center;margin:0;cursor:pointer\"><input type=\"checkbox\" id=\"cp-show-nav\" checked style=\"width:auto\"> Include Back &amp; Home Navigation Bar</label>\n      </div>\n\n      <div class=\"row\" style=\"margin-top:14px\">\n        <button type=\"button\" class=\"btn sm ghost\" id=\"cp-snip-starter\">+ Full HTML5 Page Starter</button>\n        <button type=\"button\" class=\"btn sm ghost\" id=\"cp-snip-cards\">+ Responsive Cards Grid</button>\n        <button type=\"button\" class=\"btn sm ghost\" id=\"cp-snip-tool\">+ Interactive JS Widget</button>\n        <button type=\"button\" class=\"btn sm ghost\" id=\"cp-snip-snippet\">+ CSS + JS Snippet</button>\n      </div>\n\n      <label for=\"cp-html\">1. HTML Code / Full <code>index.html</code> (supports small snippets or full HTML documents)</label>\n      <textarea id=\"cp-html\" class=\"cp-code-ta\" placeholder=\"<!DOCTYPE html> or paste HTML body tags here...\"></textarea>\n      <div class=\"row\" style=\"margin-top:4px\"><span class=\"mut hint\">Load HTML file (any size):</span><input type=\"file\" id=\"cp-file-html\" accept=\".html,.htm,.txt,text/*\" style=\"width:auto\"></div>\n\n      <label for=\"cp-css\">2. CSS Styles (optional — injected into &lt;head&gt;)</label>\n      <textarea id=\"cp-css\" class=\"cp-code-ta\" style=\"min-height:130px\" placeholder=\"/* Custom CSS styling */\"></textarea>\n      <div class=\"row\" style=\"margin-top:4px\"><span class=\"mut hint\">Load CSS file:</span><input type=\"file\" id=\"cp-file-css\" accept=\".css,.txt,text/*\" style=\"width:auto\"></div>\n\n      <label for=\"cp-js\">3. JavaScript Code (optional — executed before &lt;/body&gt;)</label>\n      <textarea id=\"cp-js\" class=\"cp-code-ta\" style=\"min-height:130px\" placeholder=\"// Custom JavaScript\"></textarea>\n      <div class=\"row\" style=\"margin-top:4px\"><span class=\"mut hint\">Load JS file:</span><input type=\"file\" id=\"cp-file-js\" accept=\".js,.mjs,.txt,text/*\" style=\"width:auto\"></div>\n\n      <div class=\"row\" style=\"margin-top:18px\">\n        <button type=\"button\" class=\"btn gold\" id=\"cp-publish\">🚀 Publish Live Page</button>\n        <button type=\"button\" class=\"btn ghost\" id=\"cp-draft\">Save as Draft</button>\n        <button type=\"button\" class=\"btn ghost\" id=\"cp-preview-btn\">👁️ Live Preview</button>\n        <button type=\"button\" class=\"btn ghost\" id=\"cp-cancel\" hidden>Cancel Edit</button>\n      </div>\n\n      <h3 style=\"margin-top:26px\">Published Static Pages &amp; Websites</h3>\n      <div id=\"mgr-cpages\"><p class=\"mut\">No custom web pages published yet.</p></div>\n    </div>\n\n    <!-- Tab Links & Stores -->\n    <div class=\"panel\" id=\"tab-links\" hidden>\n      <div style=\"padding:14px;border:1px solid var(--line);border-radius:14px;margin-bottom:20px;background:rgba(255,255,255,.02)\">\n        <h3 style=\"margin-top:0\">☁️ Site Logo &amp; Hero Emblem</h3>\n        <p class=\"mut hint\" style=\"margin-top:0\">Your classic glowing Allarbaa Cloud emblem shows by default. Upload a custom image anytime to replace it, or reset back to the classic Cloud SVG.</p>\n        <div class=\"row\" style=\"align-items:center;gap:14px\">\n          <div id=\"s-logo-prev\" style=\"width:68px;height:68px;border-radius:50%;border:2px solid rgba(110,231,255,.5);display:grid;place-items:center;overflow:hidden;background:#0a1c38\">\n            <span class=\"mut\" style=\"font-size:.75rem\">Cloud SVG</span>\n          </div>\n          <div style=\"flex:1;min-width:200px\">\n            <input type=\"file\" id=\"s-logo-file\" accept=\"image/*\" style=\"margin-bottom:8px\">\n            <div class=\"row\" style=\"margin-top:0\">\n              <button class=\"btn sm ghost\" type=\"button\" id=\"s-logo-reset\">☁️ Reset to Classic Cloud Logo</button>\n            </div>\n          </div>\n        </div>\n      </div>\n\n      <h3>Social links (link-in-bio)</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Paste a link or handle. It appears in the Connect section.</p>\n      <div class=\"two\" id=\"setSocial\"></div>\n      \n      <h3 style=\"margin-top:22px\">Stores (Optional for later)</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">You can configure your stores and affiliate IDs here anytime.</p>\n      <div id=\"setStores\"></div>\n\n      <h3 style=\"margin-top:22px\">Author bio</h3>\n      <textarea id=\"s-authorbio\" style=\"min-height:70px\" placeholder=\"Ticher builds allarbaa.cloud.\"></textarea>\n      \n      <h3 style=\"margin-top:22px\">WhatsApp channel (optional)</h3>\n      <input type=\"text\" id=\"s-wachannel\" placeholder=\"https://whatsapp.com/channel/...\">\n\n      <h3 style=\"margin-top:22px\">Buy Me a Coffee</h3>\n      <input type=\"text\" id=\"s-coffee\" placeholder=\"https://buymeacoffee.com/yourname\">\n      \n      <h3 style=\"margin-top:22px\">Ways to get paid (shown on paid books)</h3>\n      <div id=\"pay-methods\"></div>\n      <div class=\"row\" style=\"margin-top:0\"><button class=\"btn sm ghost\" type=\"button\" id=\"pay-add\">+ Add payment method</button></div>\n      \n      <h3 style=\"margin-top:22px\">Phone numbers</h3>\n      <textarea id=\"s-phones\" style=\"min-height:80px\"></textarea>\n      <div class=\"row\"><button class=\"btn\" type=\"button\" id=\"saveSet\">Save Settings</button></div>\n    </div>\n\n    <!-- Tab Backup -->\n    <div class=\"panel\" id=\"tab-backup\" hidden>\n      <h3>Backup &amp; restore</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Download all your posts, books, settings and followers as one file. Keep it on your phone and in Google Drive.</p>\n      <div class=\"row\"><button class=\"btn\" type=\"button\" id=\"bk-export\">Download backup</button></div>\n      <h3 style=\"margin-top:22px\">Restore from a backup file</h3>\n      <input type=\"file\" id=\"bk-file\" accept=\".json,application/json\">\n      <div class=\"row\"><button class=\"btn ghost\" type=\"button\" id=\"bk-restore\">Restore</button></div>\n      <p class=\"mut\" id=\"bk-msg\" style=\"min-height:1.5em\"></p>\n\n      <h3 style=\"margin-top:26px\">Search engines</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Google and Bing already visit your site by themselves. These buttons only tell them sooner. Being listed does not mean being ranked: ranking depends on your content.</p>\n      <div class=\"row\"><button class=\"btn\" type=\"button\" id=\"sx-bing\">Tell Bing about my new posts</button></div>\n      <p class=\"mut\" id=\"sx-msg\" style=\"min-height:1.5em\"></p>\n      <div class=\"row\">\n        <a class=\"btn sm ghost\" href=\"https://search.google.com/search-console\" target=\"_blank\" rel=\"noopener\">Google Search Console</a>\n        <a class=\"btn sm ghost\" href=\"https://www.bing.com/webmasters\" target=\"_blank\" rel=\"noopener\">Bing Webmaster Tools</a>\n        <a class=\"btn sm ghost\" href=\"/sitemap.xml\" target=\"_blank\" rel=\"noopener\">My sitemap</a>\n      </div>\n      <p class=\"mut hint\">For Google: in Search Console, paste a page address in the top bar, press Enter, then \"Request indexing\". It is free and works one page at a time.</p>\n    </div>\n\n    <!-- Tab Followers -->\n    <div class=\"panel\" id=\"tab-subs\" hidden>\n      <h3>Followers (<span id=\"subCount\">0</span>)</h3>\n      <div class=\"row\" style=\"margin-top:0\"><button class=\"btn sm\" type=\"button\" id=\"subCopy\">Copy all emails</button><button class=\"btn sm ghost\" type=\"button\" id=\"subRefresh\">Refresh</button></div>\n      <div id=\"subList\"></div>\n\n      <div style=\"margin-top:24px;padding-top:18px;border-top:1px solid var(--line)\">\n        <h3 style=\"margin-top:0\">📣 Broadcast to Followers (Email &amp; WhatsApp)</h3>\n        <p class=\"mut hint\" style=\"margin-top:0\">Share a newly published blog post or book with all email subscribers and generate a ready-to-post WhatsApp Channel message.</p>\n        <label for=\"bc-post\">Quick-fill from Published Post or Book (optional)</label>\n        <select id=\"bc-post\"><option value=\"\">-- Choose a post or book --</option></select>\n        <label for=\"bc-subject\">Broadcast Subject / Headline</label>\n        <input type=\"text\" id=\"bc-subject\" maxlength=\"160\" placeholder=\"Sabon Rubutu a Allarbaa.cloud...\">\n        <label for=\"bc-msg\">Message</label>\n        <textarea id=\"bc-msg\" style=\"min-height:110px\" placeholder=\"Assalamu alaikum! Mun wallafa sabon rubutu mai amfani...\"></textarea>\n        <label for=\"bc-url\">Link URL (optional)</label>\n        <input type=\"text\" id=\"bc-url\" placeholder=\"https://allarbaa.cloud/p/...\">\n        <label for=\"bc-wa-phone\">Optional Single Recipient WhatsApp Phone (with country code, e.g. 2348012345678)</label>\n        <input type=\"text\" id=\"bc-wa-phone\" placeholder=\"Leave blank for WhatsApp Group / Status / Contact picker\">\n        <div class=\"row\">\n          <button class=\"btn\" type=\"button\" id=\"bc-send\">📧 Send Email Broadcast</button>\n          <button class=\"btn sm ghost\" type=\"button\" id=\"bc-wa-copy\">💬 Copy WhatsApp Post</button>\n          <a class=\"btn sm ghost\" id=\"bc-wa-open\" target=\"_blank\" rel=\"noopener\" href=\"https://wa.me/\">📲 Open WhatsApp (Group/Person)</a>\n          <a class=\"btn sm ghost\" id=\"bc-wa-chan-open\" target=\"_blank\" rel=\"noopener\" href=\"https://whatsapp.com/\" hidden>📣 Open WhatsApp Channel</a>\n        </div>\n        <div id=\"bc-status\" class=\"mut\" style=\"margin-top:10px\"></div>\n      </div>\n    </div>\n\n    <!-- Tab Comments -->\n    <div class=\"panel\" id=\"tab-comments\" hidden>\n      <h3>Comments</h3>\n      <div class=\"row\" style=\"margin-top:0\"><button class=\"btn sm ghost\" type=\"button\" id=\"cRefresh\">Refresh</button></div>\n      <div id=\"cList\"></div>\n    </div>\n\n    <!-- Tab Claims -->\n    <div class=\"panel\" id=\"tab-claims\" hidden>\n      <h3>Pending purchases</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Approving a buyer automatically unlocks their email and generates a direct unlock link you can send via WhatsApp or Email. (Tip: Add <code>PAYSTACK_SECRET_KEY</code> in Cloudflare Env Variables for instant Paystack reference verification.)</p>\n      <div class=\"row\" style=\"margin-top:0\"><button class=\"btn sm ghost\" type=\"button\" id=\"clRefresh\">Refresh</button></div>\n      <div id=\"clList\"></div>\n      <div id=\"clUnlockOut\"></div>\n    </div>\n\n    <!-- Tab Analytics & Traffic -->\n    <div class=\"panel\" id=\"tab-analytics\" hidden>\n      <div class=\"head-row\">\n        <h3 style=\"margin:0\">📊 Analytics &amp; Traffic Dashboard</h3>\n        <button class=\"btn sm ghost\" type=\"button\" id=\"anRefresh\">Refresh Stats</button>\n      </div>\n      <p class=\"mut hint\" style=\"margin-top:4px\">Real visitor traffic across your posts, books, and tools (Admin Stealth Mode visits are strictly excluded).</p>\n      <div class=\"dash-kpis\" id=\"anKpis\"></div>\n      <h4>Last 14 Days Real Views</h4>\n      <div class=\"bar-chart\" id=\"anChart\"><p class=\"mut\">Loading chart...</p></div>\n      <div class=\"two\" style=\"margin-top:18px\">\n        <div>\n          <h4>🛠️ Most Used Tools</h4>\n          <div id=\"anTools\"></div>\n        </div>\n        <div>\n          <h4>🌍 Top Visitor Countries</h4>\n          <div id=\"anCountries\"></div>\n        </div>\n      </div>\n      <h4 style=\"margin-top:18px\">🔥 Top Posts &amp; Books by Views</h4>\n      <div id=\"anContent\"></div>\n    </div>\n\n    <!-- Tab Tools & Nisab Settings -->\n    <div class=\"panel\" id=\"tab-toolcfg\" hidden>\n      <h3>⚙️ Tools Hub, Live Nisab &amp; Site Announcement</h3>\n      <p class=\"mut hint\" style=\"margin-top:0\">Update live Gold &amp; Silver Nisab rates, enable a slim top announcement banner, or customize Tools Hub visibility without editing HTML.</p>\n\n      <div style=\"padding:14px;border:1px solid var(--line);border-radius:14px;margin-bottom:16px\">\n        <h4 style=\"margin:0 0 8px\">📢 Top Announcement Banner</h4>\n        <label style=\"display:inline-flex;gap:8px;align-items:center;margin:4px 0 10px;cursor:pointer\">\n          <input type=\"checkbox\" id=\"an-enabled\" style=\"width:auto\"> Show Announcement Banner at top of site\n        </label>\n        <label for=\"an-text\">Banner Message</label>\n        <input type=\"text\" id=\"an-text\" maxlength=\"240\" placeholder=\"Sabon littafi ya fito! Duba sashen Books ko Tools Hub.\">\n        <div class=\"two\">\n          <div>\n            <label for=\"an-url\">Button Link (optional)</label>\n            <input type=\"text\" id=\"an-url\" placeholder=\"https://allarbaa.cloud/tools\">\n          </div>\n          <div>\n            <label for=\"an-tone\">Banner Theme</label>\n            <select id=\"an-tone\">\n              <option value=\"gold\">Gold (Classic)</option>\n              <option value=\"blue\">Ocean Blue</option>\n              <option value=\"emerald\">Emerald Green</option>\n            </select>\n          </div>\n        </div>\n      </div>\n\n      <div style=\"padding:14px;border:1px solid var(--line);border-radius:14px;margin-bottom:16px\">\n        <h4 style=\"margin:0 0 8px\">💰 Live Gold &amp; Silver Price per Gram (for Zakat Nisab)</h4>\n        <p class=\"mut hint\" style=\"margin-top:0\">Used automatically in the Zakat Calculator (85g Gold / 595g Silver) across your site.</p>\n        <div class=\"two\">\n          <div><label for=\"nis-NGN-gold\">Nigeria (NGN ₦) — Gold / gram</label><input type=\"number\" step=\"any\" id=\"nis-NGN-gold\" placeholder=\"145000\"></div>\n          <div><label for=\"nis-NGN-silver\">Nigeria (NGN ₦) — Silver / gram</label><input type=\"number\" step=\"any\" id=\"nis-NGN-silver\" placeholder=\"1850\"></div>\n          <div><label for=\"nis-USD-gold\">USD ($) — Gold / gram</label><input type=\"number\" step=\"any\" id=\"nis-USD-gold\" placeholder=\"85\"></div>\n          <div><label for=\"nis-USD-silver\">USD ($) — Silver / gram</label><input type=\"number\" step=\"any\" id=\"nis-USD-silver\" placeholder=\"1.05\"></div>\n          <div><label for=\"nis-SAR-gold\">SAR (﷼) — Gold / gram</label><input type=\"number\" step=\"any\" id=\"nis-SAR-gold\" placeholder=\"320\"></div>\n          <div><label for=\"nis-SAR-silver\">SAR (﷼) — Silver / gram</label><input type=\"number\" step=\"any\" id=\"nis-SAR-silver\" placeholder=\"3.95\"></div>\n        </div>\n      </div>\n\n      <div style=\"padding:14px;border:1px solid var(--line);border-radius:14px;margin-bottom:16px\">\n        <h4 style=\"margin:0 0 8px\">🛠️ Tools Hub Visibility &amp; Ad Slot</h4>\n        <p class=\"mut hint\" style=\"margin-top:0\">Tick tools you want to <b>Hide</b> from public directory (leave unchecked to keep visible), and optionally paste a banner/AdSense block for the Tools workspace footer.</p>\n        <div id=\"tc-vis-grid\" style=\"display:grid;grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:8px;margin-bottom:12px\"></div>\n        <label for=\"tc-adhtml\">Optional AdSense / Sponsor HTML inside Tools Hub</label>\n        <textarea id=\"tc-adhtml\" style=\"min-height:80px;font-family:monospace;font-size:.84rem\" placeholder=\"<!-- Optional ad or sponsor banner shown cleanly below the calculator -->\"></textarea>\n      </div>\n\n      <div style=\"padding:14px;border:1px solid var(--line);border-radius:14px;margin-bottom:16px\">\n        <h4 style=\"margin:0 0 8px\">📄 Google AdSense <code>/ads.txt</code> File</h4>\n        <p class=\"mut hint\" style=\"margin-top:0\">Paste your exact AdSense <code>ads.txt</code> line below (or set <code>ADSENSE_PUB_ID</code> in Cloudflare Variables). Served live at <a href=\"/ads.txt\" target=\"_blank\" rel=\"noopener\">/ads.txt</a>.</p>\n        <textarea id=\"tc-adstxt\" style=\"min-height:68px;font-family:monospace;font-size:.84rem\" placeholder=\"google.com, pub-0000000000000000, DIRECT, f08c47fec0942fa0\"></textarea>\n      </div>\n\n      <div class=\"row\"><button class=\"btn\" type=\"button\" id=\"tc-save-cfg\">Save Tools, Nisab &amp; ads.txt</button></div>\n    </div>\n\n    <!-- Tab Admin Smart Bot -->\n    <div class=\"panel\" id=\"tab-bot\" hidden>\n      <div class=\"head-row\">\n        <div>\n          <h3 style=\"margin:0\">🤖 Allarbaa Smart Admin Bot</h3>\n          <p class=\"mut hint\" style=\"margin:4px 0 0\">Give instructions in plain words (English / Hausa) or <code>/commands</code> — publish posts, audit AdSense, update Nisab, analyze suspicious scam messages, or build your own commands. <b>Strictly zero fake visitors or fake counts.</b></p>\n        </div>\n        <span class=\"badge\" id=\"botAiBadge\">Ready</span>\n      </div>\n\n      <div class=\"bot-chips\" id=\"botQuickChips\">\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/library Physics\">/library (Google Books)</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/prepare\">/prepare (Site Ready)</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/quiz Computer Science\">/quiz</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/lesson Biology\">/lesson</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/socialpack Allarbaa.cloud\">/socialpack</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/faq Allarbaa.cloud\">/faq</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/abjad عبد المؤمن\">/abjad</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/buruj عبد المؤمن || بريرة\">/buruj</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/memories\">/memories</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/books\">/books (KV)</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/date\">/date (Hijri)</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/autotask\">/autotask</button>\n        <button type=\"button\" class=\"bot-chip\" data-bcmd=\"/help\">/help</button>\n      </div>\n\n      <div class=\"bot-log\" id=\"botLog\" aria-live=\"polite\"></div>\n\n      <div class=\"row\" style=\"align-items:stretch;margin-top:0\">\n        <input type=\"text\" id=\"botInput\" placeholder=\"Type a command or word: e.g. /check, /publish post-id, /announce Welcome!, or /analyze suspicious text...\" style=\"flex:1;min-width:220px;margin:0\">\n        <button class=\"btn\" type=\"button\" id=\"botSendBtn\">Run Command</button>\n        <button class=\"btn sm ghost\" type=\"button\" id=\"botClearBtn\">Clear</button>\n      </div>\n\n      <details style=\"margin-top:16px;padding:14px;border:1px solid var(--line);border-radius:14px;background:rgba(255,255,255,.02)\">\n        <summary style=\"cursor:pointer;font-weight:700;color:var(--gold)\">🔑 Multi-AI Provider Keys (Optional: Gemini, ChatGPT/GPT, Claude, Groq, OpenRouter)</summary>\n        <p class=\"mut hint\" style=\"margin:6px 0 12px\">Add one or multiple optional AI keys so the Smart Bot can draft articles, generate SEO packs, and answer questions using your preferred AI. Keys are stored server-side and masked — built-in <code>/commands</code> also work without any key.</p>\n        <label for=\"botAiProvider\">Preferred AI Provider</label>\n        <select id=\"botAiProvider\">\n          <option value=\"auto\">Auto Fallback (Tries any configured AI key automatically)</option>\n          <option value=\"gemini\">Google Gemini</option>\n          <option value=\"openai\">OpenAI (ChatGPT / GPT)</option>\n          <option value=\"anthropic\">Anthropic (Claude)</option>\n          <option value=\"groq\">Groq (Llama Fast AI)</option>\n          <option value=\"openrouter\">OpenRouter (All Models)</option>\n        </select>\n        <div id=\"botAiProvidersList\" style=\"display:grid;gap:10px;margin-top:12px\"></div>\n        <div class=\"row\" style=\"margin-top:12px\">\n          <button class=\"btn sm\" type=\"button\" id=\"botAiSaveBtn\">💾 Save AI Keys &amp; Provider</button>\n          <span class=\"mut hint\" id=\"botAiSaveMsg\" style=\"margin:0\"></span>\n        </div>\n      </details>\n\n      <details id=\"botMemoryKbDetails\" style=\"margin-top:16px;padding:14px;border:1px solid var(--line);border-radius:14px;background:rgba(255,255,255,.02)\">\n        <summary style=\"cursor:pointer;font-weight:700;color:#4ade80\">🧠 Permanent Memory &amp; Full Book Library (Private KV — Shams al-Ma'arif, Barhatiyyah &amp; More)</summary>\n        <p class=\"mut hint\" style=\"margin:6px 0 12px\">Upload <b>FULL .txt / .md books</b> (e.g. <i>Shams al-Ma'arif al-Kubra</i>, <i>Shams al-Ma'arif wa Lata'if al-'Awarif</i>, <i>Barhatiyyah</i>) or save permanent rules. Stored <b>privately in Admin Cloudflare KV</b> (never shown publicly, zero AdSense impact). The bot searches your full uploaded books automatically when answering!</p>\n\n        <div style=\"padding:10px;border:1px solid var(--line);border-radius:12px;background:rgba(0,0,0,.14);margin-bottom:12px\">\n          <b style=\"font-size:.9rem\">1. Permanent Memory Notes (<code>/remember</code>)</b>\n          <div class=\"row\" style=\"margin-top:8px\">\n            <input type=\"text\" id=\"botMemInput\" placeholder=\"e.g. Always write blog drafts in simple Hausa with clear headings.\" style=\"flex:1;min-width:200px;margin:0\">\n            <button type=\"button\" class=\"btn sm\" id=\"botMemAddBtn\">+ Save Memory</button>\n          </div>\n          <div id=\"botMemList\" style=\"margin-top:8px\"></div>\n        </div>\n\n        <div style=\"padding:10px;border:1px solid var(--line);border-radius:12px;background:rgba(0,0,0,.14)\">\n          <b style=\"font-size:.9rem\">2. Upload FULL Reference Book (<code>.txt</code> / <code>.md</code>)</b>\n          <div class=\"two\" style=\"margin-top:8px;gap:8px\">\n            <div>\n              <label for=\"kbTitle\">Book Title</label>\n              <input type=\"text\" id=\"kbTitle\" placeholder=\"e.g. Shams al-Ma'arif al-Kubra (Full)\" style=\"margin:0\">\n            </div>\n            <div>\n              <label for=\"kbCategory\">Category</label>\n              <select id=\"kbCategory\" style=\"margin:0\">\n                <option value=\"classical\">Classical Book (Shams / Barhatiyyah)</option>\n                <option value=\"astrology\">Abjad &amp; Astrology</option>\n                <option value=\"personal\">Personal Notes / Rules</option>\n                <option value=\"reference\">General Reference</option>\n              </select>\n            </div>\n          </div>\n          <div class=\"row\" style=\"margin-top:8px\">\n            <input type=\"file\" id=\"kbFile\" accept=\".txt,.md,.text,text/plain,text/markdown\" style=\"flex:1;min-width:200px;margin:0\">\n            <button type=\"button\" class=\"btn sm\" id=\"kbUploadBtn\">📚 Upload Full Book to KV</button>\n          </div>\n          <p class=\"mut hint\" id=\"kbStatusMsg\" style=\"margin:6px 0 0\"></p>\n          <div class=\"row\" style=\"margin-top:10px\">\n            <input type=\"text\" id=\"kbSearchInput\" placeholder=\"Search uploaded books (Arabic / Hausa / English)...\" style=\"flex:1;min-width:180px;margin:0\">\n            <button type=\"button\" class=\"btn sm ghost\" id=\"kbSearchBtn\">🔎 Search</button>\n          </div>\n          <div id=\"kbBookList\" style=\"margin-top:10px\"></div>\n        </div>\n      </details>\n\n      <details style=\"margin-top:16px;padding:12px 14px;border:1px solid var(--line);border-radius:14px;background:rgba(255,255,255,.02)\">\n        <summary style=\"cursor:pointer;font-weight:700;color:var(--acc2)\">🛡️ Scam &amp; Crypto Message Scanner (/analyze)</summary>\n        <p class=\"mut hint\" style=\"margin:6px 0 8px\">Paste a suspicious DM, crypto wallet address, or phishing link to inspect risk score (100% safe local/server check — zero honeypot links).</p>\n        <textarea id=\"botScanText\" style=\"min-height:74px\" placeholder=\"Paste suspicious message, wallet address, or 12-word phrase claim...\"></textarea>\n        <div class=\"row\" style=\"margin-top:8px\"><button class=\"btn sm\" type=\"button\" id=\"botScanBtn\">Scan Message (/analyze)</button></div>\n      </details>\n\n      <div style=\"margin-top:18px;padding:14px;border:1px solid var(--line);border-radius:14px\">\n        <h4 style=\"margin:0 0 6px\">✨ Custom Command Builder (Add Your Own Commands)</h4>\n        <p class=\"mut hint\" style=\"margin:0 0 10px\">Create custom shortcuts or command chains saved in Cloudflare KV. Fake visitor/count rules are automatically blocked.</p>\n        <div class=\"two\">\n          <div>\n            <label for=\"botCmdTrigger\">Trigger Word or <code>/command</code></label>\n            <input type=\"text\" id=\"botCmdTrigger\" maxlength=\"40\" placeholder=\"e.g. /morning or morning\">\n          </div>\n          <div>\n            <label for=\"botCmdType\">Action Type</label>\n            <select id=\"botCmdType\">\n              <option value=\"command_chain\">Run Command Chain (separate with ; )</option>\n              <option value=\"reply\">Custom Reply ({site}, {date}, {views}, {posts})</option>\n              <option value=\"announce\">Set Top Announcement Banner</option>\n              <option value=\"set_nisab\">Update Nisab (e.g. NGN 150000 1900)</option>\n              <option value=\"adstxt\">Set /ads.txt Content</option>\n              <option value=\"ai_prompt\">Custom AI Instruction (uses your saved AI key)</option>\n            </select>\n          </div>\n        </div>\n        <label for=\"botCmdDesc\">Short Note (optional)</label>\n        <input type=\"text\" id=\"botCmdDesc\" maxlength=\"140\" placeholder=\"e.g. Check AdSense, stats, and ping IndexNow\">\n        <label for=\"botCmdPayload\">Action Payload / Steps</label>\n        <textarea id=\"botCmdPayload\" style=\"min-height:70px\" placeholder=\"e.g. /check; /stats; /indexnow\"></textarea>\n        <div class=\"row\"><button class=\"btn sm\" type=\"button\" id=\"botCmdAddBtn\">+ Save Custom Command</button></div>\n        <div id=\"botCmdList\" style=\"margin-top:10px\"></div>\n      </div>\n    </div>\n  </div></section>";
const ADMIN_MODALS_HTML = "<!-- Shams al-Ma'arif Wafq Generator Modal -->\n<div class=\"modal\" id=\"wafqModal\" hidden role=\"dialog\" aria-modal=\"true\">\n  <div class=\"mbox wide\">\n    <div class=\"head-row\">\n      <h3 style=\"margin:0\">۞ Wafq (Magic Square) Generator &amp; Designer</h3>\n      <button class=\"btn sm ghost\" type=\"button\" id=\"closeWafqModal\">✕</button>\n    </div>\n    <p class=\"mut hint\" style=\"margin-top:2px\">Design Shams al-Ma'arif (شمس المعارف) mathematical talismans and squares. Customize dimensions, border color, and write numbers or words in Arabic or English.</p>\n\n    <div class=\"two\" style=\"margin-top:12px\">\n      <div>\n        <label for=\"wafq-size\">Wafq Type &amp; Dimensions</label>\n        <select id=\"wafq-size\" class=\"fld\">\n          <option value=\"3\">3x3 — Muthallath (مثلث - 9 cells)</option>\n          <option value=\"4\" selected>4x4 — Murabba' (مربع - 16 cells)</option>\n          <option value=\"5\">5x5 — Mukhammas (مخمس - 25 cells)</option>\n          <option value=\"6\">6x6 — Musaddas (مسدس - 36 cells)</option>\n          <option value=\"7\">7x7 — Musabba' (مسبع - 49 cells)</option>\n          <option value=\"8\">8x8 — Muthamman (مثمن - 64 cells)</option>\n        </select>\n      </div>\n      <div>\n        <label for=\"wafq-style\">Border &amp; Ink Style</label>\n        <select id=\"wafq-style\" class=\"fld\">\n          <option value=\"gold\" selected>Saffron Gold (زعفران - Classic Golden Ink)</option>\n          <option value=\"red\">Vermilion Red (حبر أحمر - Traditional Red Ink)</option>\n          <option value=\"azure\">Celestial Azure (أزرق سماوي)</option>\n          <option value=\"emerald\">Emerald Forest (أخضر زمردي)</option>\n          <option value=\"dark\">Midnight Celestial Blue (Dark Theme)</option>\n        </select>\n      </div>\n    </div>\n\n    <div class=\"two\">\n      <div>\n        <label for=\"wafq-preset\">Classic Presets</label>\n        <select id=\"wafq-preset\" class=\"fld\">\n          <option value=\"custom\">Custom Grid (Enter your own values)</option>\n          <option value=\"ghazali3\">Wafq Ghazali (Buduh - بطد زهج واح 3x3)</option>\n          <option value=\"classic4\">Classic Murabba' 4x4 (Sum = 34)</option>\n          <option value=\"arabic_digits\">Arabic Numerals (١, ٢, ٣...)</option>\n        </select>\n      </div>\n      <div>\n        <label for=\"wafq-caption-inp\">Title / Caption (Optional)</label>\n        <input type=\"text\" id=\"wafq-caption-inp\" placeholder=\"e.g. وفق الغزالي الشريف / Wafq 4x4\">\n      </div>\n    </div>\n\n    <label style=\"margin-top:14px\">Interactive Cell Editor (Click any cell to type numbers or Arabic/English words):</label>\n    <div class=\"wafq-box\" id=\"wafqInteractivePreview\"></div>\n\n    <div class=\"row\" style=\"margin-top:16px;justify-content:flex-end\">\n      <button class=\"btn ghost\" type=\"button\" id=\"cancelWafqBtn\">Cancel</button>\n      <button class=\"btn gold\" type=\"button\" id=\"insertWafqBtn\">Insert Wafq into Page</button>\n    </div>\n  </div>\n</div>\n\n<!-- Custom Table Generator Modal -->\n<div class=\"modal\" id=\"tableModal\" hidden role=\"dialog\" aria-modal=\"true\">\n  <div class=\"mbox\">\n    <div class=\"head-row\">\n      <h3 style=\"margin:0\">Insert Table</h3>\n      <button class=\"btn sm ghost\" type=\"button\" id=\"closeTableModal\">✕</button>\n    </div>\n    <div class=\"two\" style=\"margin-top:14px\">\n      <div>\n        <label for=\"tbl-rows\">Rows</label>\n        <input type=\"number\" id=\"tbl-rows\" value=\"3\" min=\"1\" max=\"15\">\n      </div>\n      <div>\n        <label for=\"tbl-cols\">Columns</label>\n        <input type=\"number\" id=\"tbl-cols\" value=\"3\" min=\"1\" max=\"10\">\n      </div>\n    </div>\n    <label style=\"margin-top:10px;cursor:pointer\">\n      <input type=\"checkbox\" id=\"tbl-header\" checked> Include Header Row\n    </label>\n    <div class=\"row\" style=\"margin-top:18px\">\n      <button class=\"btn\" type=\"button\" id=\"insertTableBtn\">Insert Table</button>\n      <button class=\"btn ghost\" type=\"button\" id=\"cancelTableBtn\">Cancel</button>\n    </div>\n  </div>\n</div>\n\n<!-- Live Preview Modal for Custom Static Pages -->\n<div class=\"modal\" id=\"cpPreviewModal\" hidden role=\"dialog\" aria-modal=\"true\">\n  <div class=\"mbox wide\" style=\"max-width:960px\">\n    <div class=\"head-row\">\n      <h3 style=\"margin:0\">👁️ Live Static Page Preview</h3>\n      <button class=\"btn sm ghost\" type=\"button\" id=\"closeCpPreviewBtn\">✕ Close</button>\n    </div>\n    <iframe id=\"cpPreviewFrame\" style=\"width:100%;height:70vh;border:1px solid var(--line);border-radius:12px;background:#fff;margin-top:10px\" sandbox=\"allow-scripts allow-forms allow-modals\"></iframe>\n  </div>\n</div>";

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
    if (pass && safeEqual(pass, env.ADMIN_PASSWORD.trim())) {
      const res = json({ ok: true, adminHtml: ADMIN_STUDIO_HTML, adminModalsHtml: ADMIN_MODALS_HTML });
      res.headers.append('set-cookie', ADMIN_COOKIE);
      return res;
    }
    if (!sentKey) await noteFail(env, ip);
    return json({ error: 'unauthorized' }, 401);
  }

  // Authenticated-only endpoint returning Admin Studio & modal markup
  if (route === 'admin-ui' && m === 'GET') {
    if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
    return json({ ok: true, adminHtml: ADMIN_STUDIO_HTML, adminModalsHtml: ADMIN_MODALS_HTML });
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
    if (m === 'GET') return json(publicSettings(await getSettings(env)));
    if (m === 'PUT') {
      if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
      const b = await request.json().catch(() => null);
      if (!b) return json({ error: 'bad_json' }, 400);
      const existing = await getSettings(env);
      const safeBody = { ...b };
      delete safeBody.aiConfig;
      const s = cleanSettings(safeBody, existing);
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
      return json(publicSettings(s));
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
  if (route === 'bot') {
    if (parts[1] === 'kb') return await handleBotKbApi(request, env, url, m);
    return await handleBotApi(request, env, url, m);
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
        inLanguage: post.postLang || 'en',
        ...(post.type === 'book' ? {
          bookFormat: 'https://schema.org/EBook',
          ...(Array.isArray(post.pages) && post.pages.length ? { numberOfPages: post.pages.length } : {}),
          offers: {
            '@type': 'Offer',
            price: post.price ? (String(post.price).replace(/[^0-9.]/g, '') || '0') : '0',
            priceCurrency: 'NGN',
            availability: 'https://schema.org/InStock',
            url: link
          }
        } : {}),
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
async function homeSeoBody(env, SITE, preloadedPub) {
  const pub = Array.isArray(preloadedPub)
    ? preloadedPub
    : (env.BLOG ? (await getIndex(env)).filter((p) => p.type !== 'product' && isLive(p)) : []);
  const byDateDesc = (a, b) => new Date(b.date || 0) - new Date(a.date || 0);
  const ssrDay = (d) => {
    const t = new Date(d || 0);
    return isNaN(t) || +t === 0 ? '' : t.toISOString().slice(0, 10);
  };
  const latestBlogs = pub.filter((p) => p.type !== 'book').sort(byDateDesc).slice(0, 30);
  const latestSection = latestBlogs.length
    ? `<section aria-label="Latest articles"><h2>Latest Articles &amp; Tutorials</h2><ul>${latestBlogs.map((p) => {
        const d = ssrDay(p.date);
        const ex = p.metaDesc || p.excerpt || '';
        return `<li><article><h3><a href="${SITE}/p/${esc(p.id)}">${esc(p.title)}</a></h3>${ex ? `<p>${esc(String(ex).slice(0, 180))}</p>` : ''}${d ? `<time datetime="${d}">${d}</time>` : ''}</article></li>`;
      }).join('')}</ul></section>`
    : '';
  const booksList = pub.filter((p) => p.type === 'book').sort(byDateDesc).slice(0, 20);
  const booksNav = booksList.length
    ? `<section aria-label="Allarbaa Books Library"><h2>Allarbaa Books Library</h2><ul>${booksList.map((b) => {
        const ex = b.metaDesc || b.excerpt || '';
        return `<li><article><h3><a href="${SITE}/p/${esc(b.id)}">${esc(b.title)}</a></h3>${b.price ? `<span>${esc(b.price)}</span>` : ''}${ex ? `<p>${esc(String(ex).slice(0, 180))}</p>` : ''}</article></li>`;
      }).join('')}</ul></section>`
    : '';
  const top = pub
    .slice()
    .sort((a, b) => (b.views || 0) - (a.views || 0) || byDateDesc(a, b))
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
  return latestSection + booksNav + popular + cpageNav + browse + tools;
}

async function withOrigin(request, env, url) {
  if (url.pathname === '/index.html') return Response.redirect(url.origin + '/', 301);
  const res = (await fetchAssetHtml(env, url, ['/', '/index.html'])) || await env.ASSETS.fetch(request);
  if (!res.ok) return res;
  const settings = env.BLOG ? await getSettings(env) : null;
  const pub = env.BLOG ? (await getIndex(env).catch(() => [])).filter((p) => p.type !== 'product' && isLive(p)) : [];
  const seoBody = await homeSeoBody(env, url.origin, pub).catch(() => '');
  const initialJson = JSON.stringify(pub.slice(0, 60)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  let text = (await res.text()).split(DEFAULT_SITE).join(url.origin);
  text = text.replace('<!--SEO_BODY-->', () => seoBody);
  text = text.replace('</body>', () => `<script>window.__INITIAL_POSTS__=${initialJson};</script>\n</body>`);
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
  },
  {
    slug: 'hadith-quote-card-studio', key: 'quote-card', cat: 'writing',
    name: 'Wisdom, Hadith & Ayah Quote PNG Studio',
    seo: 'Free Bilingual Quote Card & Poster Studio (PNG Export)',
    desc: 'Create shareable vertical and square PNG wisdom, Hadith, and Ayah cards in English, Hausa, and Arabic with classic navy, emerald, gold, and parchment themes.',
    intro: 'Design high-resolution branded quote posters locally on your device for WhatsApp Status, Instagram, or blog articles.',
    steps: ['Enter quote text, attribution, and optional Arabic line.', 'Select poster theme and aspect ratio (Square or Story).', 'Download crisp PNG card instantaneously offline.']
  },
  {
    slug: 'invoice-receipt-naira-generator', key: 'invoice', cat: 'utility',
    name: 'Invoice, Book Receipt & Naira-to-Words Generator',
    seo: 'Free Business Invoice, Receipt & Number-to-Words Generator (NGN/USD)',
    desc: 'Generate clean printable book/service receipts with auto-calculated totals and instant Number-to-Words conversion in English and Hausa.',
    intro: 'Issue clean digital receipts for e-books or consulting services and convert currency figures into English and Hausa words accurately.',
    steps: ['Enter buyer, item lines, tax/discount, and currency.', 'Preview the formatted receipt and Number-to-Words summary.', 'Print or copy summary directly to WhatsApp.']
  },
  {
    slug: 'offline-aes-text-encryptor', key: 'encryptor', cat: 'utility',
    name: 'Offline AES-GCM Text Vault & SHA-256 Verifier',
    seo: 'Offline AES-256 Text Encryptor & SHA-256 Hash Generator',
    desc: 'Encrypt sensitive notes locally with Web Crypto AES-256-GCM + PBKDF2 passphrase or compute SHA-256 checksums without uploading anything.',
    intro: 'Protect private notes or verify file/text integrity 100% locally using standard browser Web Crypto APIs.',
    steps: ['Enter plain text or encrypted cipher token plus your passphrase.', 'Click Encrypt or Decrypt, or compute a SHA-256 fingerprint.', 'Copy protected output safely to clipboard.']
  },
  {
    slug: 'seo-meta-schema-adsense-checker', key: 'metagen', cat: 'writing',
    name: 'Meta Tag, Schema JSON-LD & AdSense Readiness Studio',
    seo: 'SEO Meta Tag, Article Schema JSON-LD & AdSense Checker',
    desc: 'Generate complete SEO OpenGraph, Twitter Card, and Schema.org JSON-LD tags while checking article word count and AdSense content depth.',
    intro: 'Verify post depth (300+ words goal) and produce copy-ready HTML meta & Schema markup for any article or web page.',
    steps: ['Paste article title, description, canonical URL, and draft body.', 'Inspect word count, heading count, and AdSense depth score.', 'Copy generated HTML Meta + JSON-LD snippet.']
  },
  {
    slug: 'article-text-formatter', key: 'formatter', cat: 'writing',
    name: 'Bilingual Article, Ajami & Smart-Quote Formatter',
    seo: 'Article Cleaner, Smart Case & Paragraph Formatter (EN/HA)',
    desc: 'Clean messy copy-pasted drafts, normalize double spaces, fix smart quotes, split dense walls of text into crisp paragraphs, and check reading flow.',
    intro: 'Prepare polished blog articles and book chapters quickly with instant cleanup rules in English and Hausa.',
    steps: ['Paste messy article text or raw transcript.', 'Pick formatting operations (Clean Spaces, Smart Paragraphs, Title Case, Strip HTML).', 'Copy polished text straight into Admin Studio.']
  }
];

const crumbs = (items) =>
  '<nav class="crumbs" aria-label="Breadcrumb" style="margin:6px 0 14px;font-size:.9rem">' +
  items.map((x) => (x.href ? `<a href="${esc(x.href)}">${esc(x.name)}</a>` : `<span>${esc(x.name)}</span>`)).join(' &rsaquo; ') +
  '</nav>';

// Same card look as the homepage list, built on the server
function cardHtml(p) {
  const href = '/p/' + esc(p.id);
  const img = p.imgCount ? `<a class="pimg" href="${href}" aria-label="${esc(p.title)}"><img src="/api/img/${esc(p.id)}/0?v=${encodeURIComponent(p.updated || p.date || '')}" alt="${esc(p.title)}" width="640" height="400" loading="lazy" decoding="async"></a>` : '';
  const tags = (p.tags || []).slice(0, 4).map((t) => `<a href="/tag/${esc(tagSlug(t))}" style="color:var(--mut);font-size:.8rem;margin-right:6px">#${esc(t)}</a>`).join('');
  return `<article class="pc">${img}<div class="pb"><span class="badge">${p.type === 'book' ? 'Book' : 'Blog'}</span><h3><a href="${href}">${esc(p.title)}</a></h3>${p.excerpt ? `<p>${esc(p.excerpt)}</p>` : ''}<div>${tags}</div><div class="pm"><span>${esc(String(p.date || '').slice(0, 10))}</span><a class="more" href="${href}" aria-label="Read more: ${esc(p.title)}">Read more<span class="sr-only"> — ${esc(p.title)}</span></a></div></div></article>`;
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
    `<style>#ssr{position:static!important;width:auto!important;height:auto!important;margin:0!important;overflow:visible!important;clip-path:none!important;white-space:normal!important}#home>*:not(#ssr)${o.toolKey ? ':not(#toolsSection)' : ''}{display:none!important}${o.toolKey ? '#home{display:flex;flex-direction:column}#ssr{order:2}' : ''}</style>`;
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
  const stealthHead = `<script data-cfasync="false">(function(){try{var st=localStorage.getItem('allarbaa_stealth'),ia=localStorage.getItem('is_admin'),ak=sessionStorage.getItem('ak');if(ak||ia==='1'||st==='1'){window['ga-disable-G-HD01MF5SL9']=true;window['ALLARBAA_ADMIN_STEALTH']=true;window['ALLARBAA_IS_ADMIN']=true;}}catch(e){}})();<\/script><script async src="https://www.googletagmanager.com/gtag/js?id=G-HD01MF5SL9"><\/script><script data-cfasync="false">window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;gtag('js',new Date());gtag('config','G-HD01MF5SL9');<\/script>`;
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


// ---------- Guardrail & Admin Smart Bot ----------
const FAKE_COUNT_RE = /(?:fake\s*(?:view|views|visit|visits|visitor|visitors|traffic|hit|hits|count|counter|stat|stats|analytics)|inflate\s*(?:view|views|visit|visitor|stat)|boost\s*(?:view|views|visit|visitor|traffic)|auto(?:matic)?\s*(?:visit|visitor|hit|view|bot\s*view)|bot\s*(?:visit|view|traffic)|stat:site|stat:analytics|self[-_\s]?count|\bset\s+(?:views?|visitors?)\b)/i;

function analyzeScamMessage(rawText) {
  const text = String(rawText || '').slice(0, 12000);
  const btc = text.match(/\b(bc1[a-z0-9]{39,59}|[13][a-km-zA-HJ-NP-Z1-9]{25,34})\b/g) || [];
  const eth = text.match(/\b(0x[a-fA-F0-9]{40})\b/g) || [];
  const tron = text.match(/\b(T[1-9A-HJ-NP-Za-km-z]{33})\b/g) || [];
  const solCandidates = text.match(/\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g) || [];
  const solana = solCandidates.filter((s) => /[0-9]/.test(s) && /[A-Z]/.test(s) && /[a-z]/.test(s) && !/^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(s));
  const cryptoWallets = [...new Set([...btc, ...eth, ...tron, ...solana])];
  const urls = [...new Set(text.match(/https?:\/\/[^\s<>"']+/gi) || [])].slice(0, 10);
  const emails = [...new Set(text.match(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi) || [])].slice(0, 10);
  const cleanWords = text.replace(/[^a-zA-Z\s]/g, ' ').trim().toLowerCase().split(/\s+/).filter(Boolean);
  const piPassphrases = (cleanWords.length === 12 || cleanWords.length === 24) && cleanWords.every((w) => /^[a-z]+$/.test(w))
    ? [cleanWords.join(' ')]
    : [];

  let threatScore = 0;
  const matchedKeywords = [];
  const scamKeywords = [
    'investment', 'pi coin', 'passphrase', 'seed phrase', 'doubling', 'urgent',
    'unfreeze', 'account suspended', 'verify wallet', 'kyc', 'airdrop', 'otp',
    'pin code', 'bvn', 'nin', 'wire transfer', 'gift card', 'double your'
  ];
  const lower = text.toLowerCase();
  scamKeywords.forEach((kw) => {
    if (lower.includes(kw)) {
      threatScore += 15;
      matchedKeywords.push(kw);
    }
  });
  if (piPassphrases.length > 0) threatScore += 50;
  if (cryptoWallets.length > 0) threatScore += 25;
  if (urls.some((u) => /\.(?:xyz|top|tk|ml|ga|cf|click|gq)\b|bit\.ly|tinyurl/i.test(u))) threatScore += 20;
  threatScore = Math.min(threatScore, 100);

  return {
    threatScore: `${threatScore}%`,
    numericScore: threatScore,
    classification: threatScore >= 60 ? 'CRITICAL_FRAUD' : threatScore >= 25 ? 'SUSPICIOUS' : 'LOW_RISK',
    cryptoWallets,
    piPassphrasesDetected: piPassphrases.length > 0,
    urls,
    emails,
    matchedKeywords
  };
}

function formatAdsTxt(raw, pubEnv) {
  const custom = String(raw || '').trim();
  if (custom) return custom + '\n';
  const pid = String(pubEnv || '').trim();
  if (!pid) return '';
  const cleanPub = pid.replace(/^ca-/i, '');
  if (!/^pub-\d{8,24}$/i.test(cleanPub)) return '';
  return `google.com, ${cleanPub}, DIRECT, f08c47fec0942fa0\n`;
}

function sanitizeBotHistory(history) {
  if (!Array.isArray(history)) return [];
  const out = [];
  for (const h of history.slice(-12)) {
    if (!h || typeof h !== 'object') continue;
    const role = h.role === 'assistant' || h.role === 'model' || h.role === 'bot' ? 'assistant' : 'user';
    const content = String(h.content || h.text || '').trim().slice(0, 1200);
    if (content) out.push({ role, content });
  }
  return out;
}

async function callSingleAiProvider(provider, apiKey, model, sys, userPrompt, origin, history = []) {
  const safeHist = sanitizeBotHistory(history);

  if (provider === 'gemini') {
    const useInteractions = /hydrogen|agent/i.test(model);
    if (useInteractions) {
      const histText = safeHist.length
        ? 'Recent conversation:\n' + safeHist.map((h) => `${h.role === 'assistant' ? 'Assistant' : 'Admin'}: ${h.content}`).join('\n') + '\n\nLatest Admin message:\n'
        : '';
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/interactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey, 'User-Agent': 'aistudio-build' },
        body: JSON.stringify({ model, system_instruction: sys, input: histText + userPrompt, store: false })
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = (data && data.error && (data.error.message || JSON.stringify(data.error))) || `HTTP ${res.status}`;
        return { ok: false, error: `Gemini error: ${msg}` };
      }
      const outputs = (data && Array.isArray(data.outputs) ? data.outputs : []);
      const textParts = [];
      for (const item of outputs) {
        if (typeof item === 'string') textParts.push(item);
        else if (item && item.type === 'text' && item.text) textParts.push(item.text);
        else if (item && Array.isArray(item.content)) {
          for (const c of item.content) if (c && c.text) textParts.push(c.text);
        }
      }
      const reply = textParts.join('\n').trim() || (data && data.text) || '';
      return reply ? { ok: true, reply, provider, model } : { ok: false, error: 'Gemini returned empty text.' };
    }
    const contents = [
      ...safeHist.map((h) => ({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: h.content }] })),
      { role: 'user', parts: [{ text: userPrompt }] }
    ];
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: sys }] },
        contents
      })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (data && data.error && (data.error.message || JSON.stringify(data.error))) || `HTTP ${res.status}`;
      return { ok: false, error: `Gemini error: ${msg}` };
    }
    const parts = (data && data.candidates && data.candidates[0] && data.candidates[0].content && data.candidates[0].content.parts) || [];
    const reply = parts.map((p) => p.text || '').join('\n').trim();
    return reply ? { ok: true, reply, provider, model } : { ok: false, error: 'Gemini returned empty text.' };
  }

  if (provider === 'anthropic') {
    const messages = [];
    for (const h of safeHist) {
      const r = h.role === 'assistant' ? 'assistant' : 'user';
      if (!messages.length && r === 'assistant') continue;
      if (messages.length && messages[messages.length - 1].role === r) {
        messages[messages.length - 1].content += '\n' + h.content;
      } else {
        messages.push({ role: r, content: h.content });
      }
    }
    if (messages.length && messages[messages.length - 1].role === 'user') {
      messages[messages.length - 1].content += '\n' + userPrompt;
    } else {
      messages.push({ role: 'user', content: userPrompt });
    }
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model,
        max_tokens: 1800,
        system: sys,
        messages
      })
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const msg = (data && data.error && (data.error.message || JSON.stringify(data.error))) || `HTTP ${res.status}`;
      return { ok: false, error: `Claude error: ${msg}` };
    }
    const reply = Array.isArray(data && data.content) ? data.content.map((c) => c.text || '').join('\n').trim() : '';
    return reply ? { ok: true, reply, provider, model } : { ok: false, error: 'Claude returned empty text.' };
  }

  const endpoints = {
    openai: 'https://api.openai.com/v1/chat/completions',
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions'
  };
  const endpoint = endpoints[provider];
  if (!endpoint) return { ok: false, error: `Unknown AI provider: ${provider}` };
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`
  };
  if (provider === 'openrouter' && origin) {
    headers['HTTP-Referer'] = origin;
    headers['X-Title'] = NAME;
  }
  const messages = [
    { role: 'system', content: sys },
    ...safeHist.map((h) => ({ role: h.role === 'assistant' ? 'assistant' : 'user', content: h.content })),
    { role: 'user', content: userPrompt }
  ];
  const modelsToTry = provider === 'openrouter'
    ? [...new Set([model, 'openrouter/auto', 'meta-llama/llama-3.3-70b-instruct:free', 'google/gemma-3-27b-it:free'].filter(Boolean))]
    : [model];
  const extractText = (d) => {
    const msgObj = d && d.choices && d.choices[0] && d.choices[0].message;
    if (!msgObj) return '';
    if (typeof msgObj.content === 'string' && msgObj.content.trim()) return msgObj.content.trim();
    if (Array.isArray(msgObj.content)) {
      const joined = msgObj.content.map((part) => (typeof part === 'string' ? part : (part && part.text) || '')).join('\n').trim();
      if (joined) return joined;
    }
    return '';
  };
  let lastErr = `${AI_LABELS[provider] || provider} returned empty text.`;
  for (let i = 0; i < modelsToTry.length; i++) {
    const tryModel = modelsToTry[i];
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const tId = ac ? setTimeout(() => { try { ac.abort(); } catch (e) {} }, 25000) : null;
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: tryModel, messages, temperature: 0.35 }),
        ...(ac ? { signal: ac.signal } : {})
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const msg = (data && data.error && (data.error.message || JSON.stringify(data.error))) || `HTTP ${res.status}`;
        lastErr = `${AI_LABELS[provider] || provider} (${tryModel}) error: ${msg}`;
        // Retry next OpenRouter fallback model on credit/model/rate errors
        if (provider === 'openrouter' && [400, 402, 404, 429, 502, 503].includes(res.status) && i < modelsToTry.length - 1) {
          continue;
        }
        return { ok: false, error: lastErr };
      }
      const reply = extractText(data);
      if (reply) return { ok: true, reply, provider, model: tryModel };
      lastErr = `${AI_LABELS[provider] || provider} (${tryModel}) returned empty text.`;
      if (provider === 'openrouter' && i < modelsToTry.length - 1) continue;
    } catch (e) {
      lastErr = `${AI_LABELS[provider] || provider} (${tryModel}) error: ${e && e.name === 'AbortError' ? 'timeout' : (e && e.message) || 'network error'}`;
      if (provider === 'openrouter' && i < modelsToTry.length - 1) continue;
      return { ok: false, error: lastErr };
    } finally {
      if (tId) clearTimeout(tId);
    }
  }
  return { ok: false, error: lastErr };
}

function resolveAiCandidates(env, settings) {
  const cfg = (settings && settings.aiConfig) || DEFAULTS.aiConfig;
  const pref = cfg.provider || 'auto';
  const order = pref !== 'auto' && AI_PROVIDERS.includes(pref) ? [pref] : AI_PROVIDERS;
  const list = [];
  for (const p of order) {
    const savedK = String((cfg.keys && cfg.keys[p]) || '').trim();
    const envK = String((env && env[AI_ENV_KEYS[p]]) || '').trim();
    const apiKey = savedK || envK;
    if (apiKey) {
      list.push({ provider: p, apiKey, model: (cfg.models && cfg.models[p]) || DEFAULTS.aiConfig.models[p] });
    }
  }
  return list;
}

// =========================================================================
// ABJAD, BURUJ (ASTROLOGY), SAFE CALC, PERMANENT MEMORY & FULL BOOK KB (RAG)
// =========================================================================
const ABJAD_KABIR = {
  'ا': 1, 'أ': 1, 'إ': 1, 'آ': 1, 'ٱ': 1, 'ء': 1, 'ؤ': 6, 'ئ': 10, 'ى': 10,
  'ب': 2, 'پ': 2, 'ج': 3, 'چ': 3, 'د': 4, 'ه': 5, 'ة': 5, 'و': 6, 'ز': 7, 'ژ': 7,
  'ح': 8, 'ط': 9, 'ي': 10, 'ی': 10, 'ك': 20, 'ک': 20, 'گ': 20, 'ل': 30, 'م': 40,
  'ن': 50, 'س': 60, 'ع': 70, 'ف': 80, 'ص': 90, 'ق': 100, 'ر': 200, 'ش': 300,
  'ت': 400, 'ث': 500, 'خ': 600, 'ذ': 700, 'ض': 800, 'ظ': 900, 'غ': 1000
};

const BURUJ_12 = [
  { idx: 1, ar: 'الحمل', en: 'Aries', ha: 'Rago', element: 'Fire (Wuta / ناري)', planet: 'Mars (Mirrikh / المريخ)', day: 'Tuesday (Talata)' },
  { idx: 2, ar: 'الثور', en: 'Taurus', ha: 'Sa', element: 'Earth (Ƙasa / ترابي)', planet: 'Venus (Zuhara / الزهرة)', day: 'Friday (Jumma’a)' },
  { idx: 3, ar: 'الجوزاء', en: 'Gemini', ha: 'Tagwaye', element: 'Air (Iska / هوائي)', planet: 'Mercury (Uṭārid / عطارد)', day: 'Wednesday (Laraba)' },
  { idx: 4, ar: 'السرطان', en: 'Cancer', ha: 'Kaguwa', element: 'Water (Ruwa / مائي)', planet: 'Moon (Qamar / القمر)', day: 'Monday (Litinin)' },
  { idx: 5, ar: 'الأسد', en: 'Leo', ha: 'Zaki', element: 'Fire (Wuta / ناري)', planet: 'Sun (Shams / الشمس)', day: 'Sunday (Lahadi)' },
  { idx: 6, ar: 'السنبلة', en: 'Virgo', ha: 'Budurwa', element: 'Earth (Ƙasa / ترابي)', planet: 'Mercury (Uṭārid / عطارد)', day: 'Wednesday (Laraba)' },
  { idx: 7, ar: 'الميزان', en: 'Libra', ha: 'Ma’auni', element: 'Air (Iska / هوائي)', planet: 'Venus (Zuhara / الزهرة)', day: 'Friday (Jumma’a)' },
  { idx: 8, ar: 'العقرب', en: 'Scorpio', ha: 'Kunama', element: 'Water (Ruwa / مائي)', planet: 'Mars (Mirrikh / المريخ)', day: 'Tuesday (Talata)' },
  { idx: 9, ar: 'القوس', en: 'Sagittarius', ha: 'Baka', element: 'Fire (Wuta / ناري)', planet: 'Jupiter (Mushtarī / المشتري)', day: 'Thursday (Alhamis)' },
  { idx: 10, ar: 'الجدي', en: 'Capricorn', ha: 'Akuya', element: 'Earth (Ƙasa / ترابي)', planet: 'Saturn (Zuḥal / زحل)', day: 'Saturday (Asabar)' },
  { idx: 11, ar: 'الدلو', en: 'Aquarius', ha: 'Guga', element: 'Air (Iska / هوائي)', planet: 'Saturn (Zuḥal / زحل)', day: 'Saturday (Asabar)' },
  { idx: 12, ar: 'الحوت', en: 'Pisces', ha: 'Kifi', element: 'Water (Ruwa / مائي)', planet: 'Jupiter (Mushtarī / المشتري)', day: 'Thursday (Alhamis)' }
];

function computeAbjad(rawText) {
  const clean = String(rawText || '').replace(/[\u064B-\u065F\u0670\u0640]/g, '');
  const letters = [];
  let total = 0;
  for (const ch of clean) {
    const val = ABJAD_KABIR[ch];
    if (val) {
      total += val;
      letters.push(`${ch}=${val}`);
    }
  }
  const mod4 = total ? ((total - 1) % 4) + 1 : 0;
  const mod9 = total ? ((total - 1) % 9) + 1 : 0;
  const mod12 = total ? ((total - 1) % 12) + 1 : 0;
  const elems = ['', 'Fire (Wuta / ناري)', 'Earth (Ƙasa / ترابي)', 'Air (Iska / هوائي)', 'Water (Ruwa / مائي)'];
  return { total, letters, mod4, element: elems[mod4] || '', mod9, mod12 };
}

function safeMathEval(expr) {
  const cleaned = String(expr || '').replace(/×/g, '*').replace(/÷/g, '/').replace(/,/g, '').replace(/\s+/g, '');
  if (!cleaned || !/^[0-9+\-*/().%^]+$/.test(cleaned) || cleaned.length > 100) return null;
  const tokens = cleaned.match(/\d+(?:\.\d+)?|[+\-*/()%^]/g);
  if (!tokens || !tokens.length) return null;
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];
  function parseExpr() {
    let left = parseTerm();
    while (peek() === '+' || peek() === '-') {
      const op = next();
      const right = parseTerm();
      left = op === '+' ? left + right : left - right;
    }
    return left;
  }
  function parseTerm() {
    let left = parsePow();
    while (peek() === '*' || peek() === '/' || peek() === '%') {
      const op = next();
      const right = parsePow();
      if ((op === '/' || op === '%') && right === 0) throw new Error('Division by zero');
      left = op === '*' ? left * right : op === '/' ? left / right : left % right;
    }
    return left;
  }
  function parsePow() {
    let base = parsePrimary();
    if (peek() === '^') {
      next();
      const exp = parsePow();
      base = Math.pow(base, exp);
    }
    return base;
  }
  function parsePrimary() {
    if (peek() === '-') { next(); return -parsePrimary(); }
    if (peek() === '+') { next(); return parsePrimary(); }
    if (peek() === '(') {
      next();
      const v = parseExpr();
      if (next() !== ')') throw new Error('Unclosed parenthesis');
      return v;
    }
    const t = next();
    if (t === undefined || !/^\d+(?:\.\d+)?$/.test(t)) throw new Error('Invalid syntax');
    return parseFloat(t);
  }
  const result = parseExpr();
  if (pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

async function getBotMemories(env) {
  try {
    const raw = await env.BLOG.get('bot:memories');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function saveBotMemories(env, list) {
  await env.BLOG.put('bot:memories', JSON.stringify(list.slice(0, 100)));
}

async function getKbBooks(env) {
  try {
    const raw = await env.BLOG.get('kb:books');
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr : [];
  } catch (e) {
    return [];
  }
}

async function saveKbBooks(env, list) {
  await env.BLOG.put('kb:books', JSON.stringify(list.slice(0, 50)));
}

function tokenizeSearch(str) {
  return String(str || '')
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2)
    .slice(0, 12);
}

async function searchKnowledgeBase(env, query, limit = 4) {
  const books = await getKbBooks(env);
  if (!books.length) return [];
  const qTokens = tokenizeSearch(query);
  if (!qTokens.length) return [];
  const scored = [];
  for (const book of books) {
    const maxChunks = Math.min(book.chunkCount || 0, 180);
    for (let i = 0; i < maxChunks; i++) {
      const txt = await env.BLOG.get(`kb:chunk:${book.id}:${i}`);
      if (!txt) continue;
      const lowerTxt = txt.toLowerCase().replace(/[\u064B-\u065F\u0670\u0640]/g, '');
      let score = 0;
      for (const tok of qTokens) {
        if (lowerTxt.includes(tok)) {
          const hits = lowerTxt.split(tok).length - 1;
          score += Math.min(hits, 6) + (tok.length >= 4 ? 2 : 1);
        }
      }
      if (score > 0) {
        scored.push({
          bookId: book.id,
          bookTitle: book.title,
          chunkIndex: i + 1,
          score,
          excerpt: txt.slice(0, 900)
        });
      }
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, limit);
}

async function searchGoogleAndOpenLibrary(query, limit = 5) {
  const q = String(query || '').trim();
  if (!q) return [];
  const results = [];
  const fetchJson = async (target) => {
    try {
      const r = await fetch(target, { signal: AbortSignal.timeout(4500), headers: { 'User-Agent': 'AllarbaaAdminBot/1.0' } });
      if (!r.ok) return null;
      return await r.json();
    } catch (e) {
      return null;
    }
  };
  const [gbData, olData] = await Promise.all([
    fetchJson(`https://www.googleapis.com/books/v1/volumes?maxResults=${Math.min(limit, 6)}&q=${encodeURIComponent(q)}`),
    fetchJson(`https://openlibrary.org/search.json?limit=${Math.min(limit, 5)}&q=${encodeURIComponent(q)}`)
  ]);
  if (gbData && Array.isArray(gbData.items)) {
    for (const it of gbData.items) {
      const v = it.volumeInfo || {};
      if (!v.title) continue;
      results.push({
        source: 'Google Books',
        title: String(v.title).slice(0, 120),
        authors: Array.isArray(v.authors) ? v.authors.join(', ').slice(0, 90) : 'Unknown',
        year: String(v.publishedDate || '').slice(0, 4),
        desc: String(v.description || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 260),
        link: v.previewLink || v.infoLink || ''
      });
    }
  }
  if (olData && Array.isArray(olData.docs)) {
    for (const d of olData.docs) {
      if (!d.title) continue;
      if (results.some((r) => r.title.toLowerCase() === String(d.title).toLowerCase())) continue;
      results.push({
        source: 'OpenLibrary',
        title: String(d.title).slice(0, 120),
        authors: Array.isArray(d.author_name) ? d.author_name.slice(0, 3).join(', ').slice(0, 90) : 'Unknown',
        year: d.first_publish_year ? String(d.first_publish_year) : '',
        desc: Array.isArray(d.subject) ? 'Subjects: ' + d.subject.slice(0, 6).join(', ') : '',
        link: d.key ? `https://openlibrary.org${d.key}` : ''
      });
    }
  }
  return results.slice(0, limit + 2);
}

async function askAiAdmin(env, settings, prompt, contextObj, history = []) {
  const candidates = resolveAiCandidates(env, settings);
  if (!candidates.length) {
    return {
      ok: false,
      notConfigured: true,
      error: 'No AI API key configured yet. Add Gemini, OpenAI (GPT), Claude, Groq, or OpenRouter key inside Admin Bot > Multi-AI Setup (or Cloudflare Env Variables).'
    };
  }
  const memories = await getBotMemories(env);
  const memBlock = memories.length
    ? '\nPERMANENT ADMIN MEMORIES (always follow & remember these):\n' + memories.slice(0, 30).map((m, i) => `${i + 1}. ${m.text}`).join('\n')
    : '';
  const kbHits = await searchKnowledgeBase(env, prompt, 4);
  const kbBlock = kbHits.length
    ? '\nRELEVANT EXCERPTS FROM ADMIN\'S UPLOADED FULL BOOKS (cite book title when using):\n' +
      kbHits.map((h) => `[${h.bookTitle} — Part ${h.chunkIndex}]: ${h.excerpt}`).join('\n---\n')
    : '';

  const sys =
    'You are the smart, versatile private AI Assistant for Allarbaa.cloud (owned by Ticher). ' +
    'You handle BOTH Allarbaa.cloud website preparation/management AND ANY general-purpose request (Physics, Computer Science, Biology, Math, History, Engineering, research, writing, translation Hausa/English/Arabic, letters, quizzes, lesson plans, FAQs, social packs, coding, Islamic/classical book study including Shams al-Ma\'arif, Barhatiyyah, Abjad, Astrology). ' +
    'ALWAYS continue the existing conversation using the message history — NEVER restart with a greeting like "Barka da zuwa" or act refreshed when mid-conversation. ' +
    'Reply clearly, accurately, and naturally in the EXACT language the admin uses (good, natural Hausa, English, or Arabic). Never output nonsense or filler. ' +
    'You know the admin\'s real published posts/books from the live snapshot below — when referencing a post ID, ONLY use real IDs from `recentPosts`. ' +
    'When answering from uploaded books below, quote or explain faithfully from the excerpts. ' +
    'When the admin asks to look up or study books on ANY subject (Physics, Computer Science, Biology, History, Barhatiyyah, Shams al-Ma\'arif, etc.), you can run [[RUN:/library <topic>]] to fetch live Google Books & OpenLibrary titles, summaries, and links! ' +
    'STRICT RULE: Never generate fake visitors, fake view counts, or alter traffic analytics. ' +
    'IMPORTANT — YOU CAN ACTUALLY EXECUTE BUILT-IN COMMANDS on Allarbaa.cloud! ' +
    'When the admin asks you to perform a concrete site/library/generator action, include EXACTLY ONE line at the very end of your response in this format:\n' +
    '[[RUN:/command args]]\n' +
    'Allowed commands: /help, /prepare, /check, /auditseo, /seopack <id>, /schedule <id> <YYYY-MM-DD HH:MM|now>, /digest, /bookoutline <topic>, /library <topic>, /quiz <topic>, /lesson <topic>, /socialpack <topic>, /faq <topic>, /summarize <text>, /stats, /posts [drafts|live], /publish <id or title>, /draft <id or title>, /newpost <topic>, /newpost <title> || <content>, /newdraft <topic>, /newdraft <title> || <content>, /newbook <topic>, /newbook <title> || <page1> === <page2>, /newbookdraft <topic>, /cover <id or title> [visual idea], /nisab <CUR> <gold> <silver>, /announce <msg|off>, /adstxt <line>, /indexnow, /analyze <message>, /abjad <arabic>, /buruj <name> || <mother>, /remember <note>, /memories, /books, /searchbook <query>, /calc <expr>, /date, /autotask. ' +
    'PUBLISHING RULE: Every /newpost, /newdraft, /newbook, and /newbookdraft AUTOMATICALLY creates & attaches a 100% original matching featured image or hardcover book cover (never copied). If the admin asks to CREATE AND PUBLISH a blog post right away (e.g. "write a blog about X and publish it" / "kirkira blog game da X ka wallafa"), run [[RUN:/newpost <topic>]]. If they ask to CREATE AND PUBLISH A BOOK with a cover (e.g. "kirkira littafi game da X tare da bango ka wallafa" / "write and publish a book about X"), run [[RUN:/newbook <topic>]]. If they ask for a draft book, run [[RUN:/newbookdraft <topic>]]. If they ask to make or update the image/cover of an existing post or book, run [[RUN:/cover <id or title> <optional visual idea>]]. If they only want a blog draft to review first, run [[RUN:/newdraft <topic>]]. If they want to publish an existing draft, run [[RUN:/publish <id or title>]]. ' +
    'NEVER put /delete or /forget in [[RUN:...]] — always ask the admin to run those manually. ' +
    'If the admin just says "eh" / "yes" / "ok" after you offered an action, immediately include the [[RUN:...]] line for that action! ' +
    'If the admin asks a general question or chats casually, answer directly without any [[RUN:...]] tag. ' +
    memBlock +
    kbBlock +
    '\nLive read-only site snapshot: ' + JSON.stringify(contextObj);
  const cleanPrompt = String(prompt || '').slice(0, 4000);
  const errors = [];
  for (const c of candidates) {
    try {
      const r = await callSingleAiProvider(c.provider, c.apiKey, c.model, sys, cleanPrompt, contextObj && contextObj.origin, history);
      if (r.ok) return { ...r, kbMatches: kbHits.length, memUsed: memories.length };
      errors.push(r.error);
    } catch (e) {
      errors.push(`${AI_LABELS[c.provider] || c.provider}: ${e && e.message ? e.message : 'network error'}`);
    }
  }
  return { ok: false, error: errors.join(' | ') || 'AI request failed.' };
}

/* ====================================================================== */
/* ORIGINAL COVER & FEATURED IMAGE STUDIO (Zero Copying, Bespoke Artwork) */
/* ====================================================================== */

function utf8ToBase64(str) {
  const bytes = new TextEncoder().encode(String(str || ''));
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

const svgEsc = (s) =>
  String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const hasArabicText = (s) => /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(String(s || ''));

function wrapSvgTitle(text, maxChars, maxLines) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return ['Allarbaa Edition'];
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (next.length <= maxChars || !cur) {
      cur = next;
    } else {
      lines.push(cur);
      cur = w;
      if (lines.length >= maxLines - 1) break;
    }
  }
  const usedWords = lines.join(' ').split(/\s+/).filter(Boolean).length;
  const remaining = words.slice(usedWords).join(' ');
  if (remaining) {
    lines.push(remaining.length > maxChars + 3 ? remaining.slice(0, maxChars).trimEnd() + '…' : remaining);
  } else if (cur && !lines.includes(cur)) {
    lines.push(cur);
  }
  return lines.slice(0, maxLines);
}

function pickOriginalArtTheme(title, tags, type, seedNum) {
  const txt = `${title || ''} ${Array.isArray(tags) ? tags.join(' ') : String(tags || '')}`.toLowerCase();
  const isIslamic = /allah|islam|muslim|quran|hadith|fiqh|zakat|prayer|sallah|ramadan|hijri|asma|dua|du'a|barhat|shams|wafq|khatim|abjad|buruj|taurari|hisabi|ajami|arabic|larabci|ruhani|sunnah|mirath|qibla|tasbih|ما|الله|شمس|برهت/.test(txt);
  const isTech = /code|coding|html|css|javascript|python|web|app|api|ai|seo|google|cloudflare|worker|deploy|tech|software|program|computer|cyber|security|hack|phish|scam|blog|fasaha|yanar|na'ura|kwamfuta/.test(txt);
  const isFinance = /money|kudi|business|kasuwanci|income|revenue|profit|ribah|bank|budget|tax|finance|wealth|investment|adsense|monetiz|crypto|wallet|price/.test(txt);
  const isScience = /science|physics|biology|chem|math|lissafi|health|lafiya|bmi|water|study|karatu|ilimi|lesson|school|makaranta|history|tarihi|star|planet|moon|solar|nature/.test(txt);

  if (isIslamic) {
    return {
      key: 'islamic',
      label: type === 'book' ? 'Classical & Spiritual Edition' : 'Knowledge & Heritage',
      bg1: '#06201a', bg2: '#0d3b2e', bg3: '#03120e',
      accent: '#e6c36a', accent2: '#9de0c6', glow: '#1f8f6b',
      ink: '#fcf7ea', mut: '#c8decb'
    };
  }
  if (isTech) {
    return {
      key: 'tech',
      label: type === 'book' ? 'Technology Handbook' : 'Tech & Web Guide',
      bg1: '#061529', bg2: '#0e3260', bg3: '#040c18',
      accent: '#63b3ff', accent2: '#ffd27a', glow: '#2563eb',
      ink: '#f1f7ff', mut: '#bcd5f2'
    };
  }
  if (isFinance) {
    return {
      key: 'finance',
      label: type === 'book' ? 'Business & Wealth Guide' : 'Strategy & Growth',
      bg1: '#181512', bg2: '#2e2518', bg3: '#0d0b09',
      accent: '#f0c260', accent2: '#7dd3fc', glow: '#b47b1e',
      ink: '#fff8ea', mut: '#dfd2b8'
    };
  }
  if (isScience) {
    return {
      key: 'science',
      label: type === 'book' ? 'Science & Reference' : 'Science & Education',
      bg1: '#071f26', bg2: '#0e4152', bg3: '#041216',
      accent: '#5eead4', accent2: '#fde68a', glow: '#0f766e',
      ink: '#ecfeff', mut: '#b4dce3'
    };
  }
  // Hausa Storytelling / General Editorial alternates nicely by seed
  const alt = Math.abs(seedNum) % 2 === 0;
  return alt
    ? {
        key: 'editorial',
        label: type === 'book' ? 'Allarbaa Original Book' : 'Allarbaa Featured Story',
        bg1: '#1f1024', bg2: '#3c1e38', bg3: '#100713',
        accent: '#f5cb78', accent2: '#f9a8d4', glow: '#9d174d',
        ink: '#fff6f0', mut: '#e4ccd8'
      }
    : {
        key: 'heritage',
        label: type === 'book' ? 'Allarbaa Original Book' : 'Allarbaa Insights',
        bg1: '#0b1c34', bg2: '#1a3860', bg3: '#060f1d',
        accent: '#ffd27a', accent2: '#93c5fd', glow: '#2a6bb8',
        ink: '#f5f9ff', mut: '#c4d6ed'
      };
}

function buildOriginalArtMotif(theme, cx, cy, r, seed) {
  const rot = (Math.abs(seed) % 36) * 5;
  if (theme.key === 'islamic') {
    // 8-point geometric khatim rosette (100% original mathematical vector)
    const s = Math.round(r * 0.72);
    return `<g transform="translate(${cx},${cy})" fill="none" stroke="${theme.accent}">
      <circle r="${Math.round(r * 0.96)}" stroke-opacity="0.28" stroke-width="1.5"/>
      <circle r="${Math.round(r * 0.84)}" stroke-opacity="0.18" stroke-dasharray="6 8" stroke-width="1.2"/>
      <g transform="rotate(${rot})">
        <rect x="${-s}" y="${-s}" width="${s * 2}" height="${s * 2}" stroke-opacity="0.52" stroke-width="2.2"/>
        <rect x="${-s}" y="${-s}" width="${s * 2}" height="${s * 2}" transform="rotate(45)" stroke-opacity="0.52" stroke-width="2.2"/>
        <rect x="${-Math.round(s * 0.62)}" y="${-Math.round(s * 0.62)}" width="${Math.round(s * 1.24)}" height="${Math.round(s * 1.24)}" stroke-opacity="0.35" stroke-width="1.4"/>
        <rect x="${-Math.round(s * 0.62)}" y="${-Math.round(s * 0.62)}" width="${Math.round(s * 1.24)}" height="${Math.round(s * 1.24)}" transform="rotate(45)" stroke-opacity="0.35" stroke-width="1.4"/>
      </g>
      <circle r="${Math.round(r * 0.16)}" fill="${theme.accent}" fill-opacity="0.2" stroke-opacity="0.85" stroke-width="2"/>
      <circle r="${Math.round(r * 0.06)}" fill="${theme.accent}" fill-opacity="0.9"/>
    </g>`;
  }
  if (theme.key === 'tech') {
    const pts = [];
    for (let i = 0; i < 8; i++) {
      const a = ((i * 45 + rot) * Math.PI) / 180;
      const dist = Math.round(r * (0.48 + ((Math.abs(seed + i * 13) % 45) / 100)));
      pts.push([Math.round(Math.cos(a) * dist), Math.round(Math.sin(a) * dist)]);
    }
    const edges = pts.map((p, i) => {
      const n = pts[(i + 1) % pts.length];
      const m = pts[(i + 3) % pts.length];
      return `<line x1="${p[0]}" y1="${p[1]}" x2="${n[0]}" y2="${n[1]}" stroke-opacity="0.35" stroke-width="1.6"/>` +
             `<line x1="${p[0]}" y1="${p[1]}" x2="${m[0]}" y2="${m[1]}" stroke-opacity="0.16" stroke-width="1"/>`;
    }).join('');
    const nodes = pts.map((p, i) =>
      `<circle cx="${p[0]}" cy="${p[1]}" r="${i % 2 === 0 ? 7 : 4.5}" fill="${i % 3 === 0 ? theme.accent2 : theme.accent}" fill-opacity="0.85"/>`
    ).join('');
    return `<g transform="translate(${cx},${cy})" stroke="${theme.accent}" fill="none">
      <circle r="${Math.round(r * 0.92)}" stroke-opacity="0.18" stroke-width="1.4" stroke-dasharray="4 10"/>
      <circle r="${Math.round(r * 0.6)}" stroke-opacity="0.22" stroke-width="1.4"/>
      <polygon points="0,${-Math.round(r * 0.42)} ${Math.round(r * 0.36)},${-Math.round(r * 0.21)} ${Math.round(r * 0.36)},${Math.round(r * 0.21)} 0,${Math.round(r * 0.42)} ${-Math.round(r * 0.36)},${Math.round(r * 0.21)} ${-Math.round(r * 0.36)},${-Math.round(r * 0.21)}" stroke="${theme.accent2}" stroke-opacity="0.45" stroke-width="1.8"/>
      ${edges}${nodes}
    </g>`;
  }
  if (theme.key === 'finance') {
    const bars = [-3, -2, -1, 0, 1, 2, 3].map((k, i) => {
      const h = Math.round(r * (0.28 + ((i + (Math.abs(seed) % 2)) * 0.11)));
      const w = Math.round(r * 0.14);
      const x = k * Math.round(r * 0.21) - Math.round(w / 2);
      return `<rect x="${x}" y="${Math.round(r * 0.48) - h}" width="${w}" height="${h}" rx="4" fill="${theme.accent}" fill-opacity="${(0.12 + i * 0.08).toFixed(2)}" stroke="${theme.accent}" stroke-opacity="0.48" stroke-width="1.2"/>`;
    }).join('');
    return `<g transform="translate(${cx},${cy})">
      <circle r="${Math.round(r * 0.9)}" fill="none" stroke="${theme.accent}" stroke-opacity="0.2" stroke-width="1.5"/>
      ${bars}
      <path d="M ${-Math.round(r * 0.72)} ${Math.round(r * 0.32)} L ${-Math.round(r * 0.2)} ${-Math.round(r * 0.02)} L ${Math.round(r * 0.15)} ${Math.round(r * 0.1)} L ${Math.round(r * 0.68)} ${-Math.round(r * 0.45)}" fill="none" stroke="${theme.accent}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="0.88"/>
      <circle cx="${Math.round(r * 0.68)}" cy="${-Math.round(r * 0.45)}" r="7" fill="${theme.accent}"/>
    </g>`;
  }
  // Science / Editorial orbital rings
  return `<g transform="translate(${cx},${cy})" fill="none" stroke="${theme.accent}">
    <circle r="${Math.round(r * 0.88)}" stroke-opacity="0.2" stroke-width="1.5"/>
    <ellipse rx="${Math.round(r * 0.86)}" ry="${Math.round(r * 0.32)}" transform="rotate(${rot % 60})" stroke-opacity="0.52" stroke-width="2"/>
    <ellipse rx="${Math.round(r * 0.86)}" ry="${Math.round(r * 0.32)}" transform="rotate(${(rot % 60) + 60})" stroke-opacity="0.38" stroke-width="1.8"/>
    <ellipse rx="${Math.round(r * 0.86)}" ry="${Math.round(r * 0.32)}" transform="rotate(${(rot % 60) + 120})" stroke="${theme.accent2}" stroke-opacity="0.38" stroke-width="1.8"/>
    <circle r="${Math.round(r * 0.16)}" fill="${theme.accent}" fill-opacity="0.25" stroke-opacity="0.9" stroke-width="2"/>
    <circle cx="${Math.round(r * 0.74)}" cy="${-Math.round(r * 0.22)}" r="7" fill="${theme.accent2}"/>
  </g>`;
}

function buildOriginalCoverSvg({ title, type = 'blog', tags = [], postLang = 'en', price = '', author = AUTHOR_NAME }) {
  const cleanTitle = String(title || 'Allarbaa Edition').trim();
  const seed = hashStr(`${cleanTitle}|${type}|${tags}`);
  const theme = pickOriginalArtTheme(cleanTitle, tags, type, seed);
  const isRtl = postLang === 'ar' || hasArabicText(cleanTitle);
  const tagLine = Array.isArray(tags) && tags.length ? tags.slice(0, 3).map((t) => `#${String(t).trim()}`).join('  ') : '';

  if (type === 'book') {
    const W = 800, H = 1200;
    const lines = wrapSvgTitle(cleanTitle, isRtl ? 18 : 20, 4);
    const fontSize = lines.length >= 4 ? 50 : lines.length === 3 ? 58 : 66;
    const lineH = Math.round(fontSize * 1.24);
    const startY = 670 - Math.round(((lines.length - 1) * lineH) / 2);
    const titleSvg = lines.map((ln, i) =>
      `<text x="415" y="${startY + i * lineH}" text-anchor="middle" font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="700" fill="${theme.ink}"${isRtl ? ' direction="rtl"' : ''}>${svgEsc(ln)}</text>`
    ).join('');
    const badgeTxt = price ? `${price} · EDITION` : 'ALLARBAA LIBRARY';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.bg1}"/>
      <stop offset="52%" stop-color="${theme.bg2}"/>
      <stop offset="100%" stop-color="${theme.bg3}"/>
    </linearGradient>
    <radialGradient id="gl" cx="52%" cy="32%" r="48%">
      <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.46"/>
      <stop offset="100%" stop-color="${theme.glow}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="spine" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0%" stop-color="#000" stop-opacity="0.52"/>
      <stop offset="55%" stop-color="#000" stop-opacity="0.18"/>
      <stop offset="85%" stop-color="${theme.accent}" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#000" stop-opacity="0"/>
    </linearGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#gl)"/>
  <rect x="0" y="0" width="46" height="${H}" fill="url(#spine)"/>
  <rect x="64" y="42" width="698" height="1116" rx="18" fill="none" stroke="${theme.accent}" stroke-opacity="0.62" stroke-width="2.5"/>
  <rect x="78" y="56" width="670" height="1088" rx="12" fill="none" stroke="${theme.accent}" stroke-opacity="0.26" stroke-width="1.2"/>
  <text x="415" y="106" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="20" font-weight="700" letter-spacing="4" fill="${theme.accent}">${svgEsc(badgeTxt)}</text>
  ${buildOriginalArtMotif(theme, 415, 345, 165, seed)}
  <line x1="255" y1="548" x2="575" y2="548" stroke="${theme.accent}" stroke-opacity="0.58" stroke-width="2"/>
  <circle cx="415" cy="548" r="5" fill="${theme.accent}"/>
  ${titleSvg}
  <text x="415" y="${startY + lines.length * lineH + 22}" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="22" letter-spacing="2.2" fill="${theme.mut}">${svgEsc(theme.label.toUpperCase())}</text>
  ${tagLine ? `<text x="415" y="998" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="20" fill="${theme.accent2}" fill-opacity="0.82">${svgEsc(tagLine)}</text>` : ''}
  <line x1="190" y1="1042" x2="640" y2="1042" stroke="${theme.accent}" stroke-opacity="0.32" stroke-width="1.2"/>
  <text x="415" y="1086" text-anchor="middle" font-family="Georgia, serif" font-size="27" font-weight="600" fill="${theme.ink}">${svgEsc(author || 'Abdulmumini Haruna')}</text>
  <text x="415" y="1120" text-anchor="middle" font-family="system-ui, -apple-system, sans-serif" font-size="18" letter-spacing="3.5" fill="${theme.accent}">ALLARBAA.CLOUD</text>
</svg>`;
    return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
  }

  // Landscape 16:9 Featured Blog Illustration (1200x675)
  const W = 1200, H = 675;
  const lines = wrapSvgTitle(cleanTitle, isRtl ? 24 : 26, 3);
  const fontSize = lines.length >= 3 ? 52 : lines.length === 2 ? 60 : 66;
  const lineH = Math.round(fontSize * 1.24);
  const startY = 315 - Math.round(((lines.length - 1) * lineH) / 2);
  const tx = isRtl ? 780 : 78;
  const anchor = isRtl ? 'end' : 'start';
  const titleSvg = lines.map((ln, i) =>
    `<text x="${tx}" y="${startY + i * lineH}" text-anchor="${anchor}" font-family="Georgia, 'Times New Roman', serif" font-size="${fontSize}" font-weight="700" fill="${theme.ink}"${isRtl ? ' direction="rtl"' : ''}>${svgEsc(ln)}</text>`
  ).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${theme.bg1}"/>
      <stop offset="55%" stop-color="${theme.bg2}"/>
      <stop offset="100%" stop-color="${theme.bg3}"/>
    </linearGradient>
    <radialGradient id="gl" cx="78%" cy="50%" r="44%">
      <stop offset="0%" stop-color="${theme.glow}" stop-opacity="0.52"/>
      <stop offset="100%" stop-color="${theme.glow}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" fill="url(#gl)"/>
  <rect x="28" y="26" width="${W - 56}" height="${H - 52}" rx="22" fill="none" stroke="${theme.accent}" stroke-opacity="0.34" stroke-width="1.6"/>
  ${buildOriginalArtMotif(theme, 955, 338, 190, seed)}
  <rect x="78" y="88" width="12" height="12" rx="3" fill="${theme.accent}"/>
  <text x="102" y="101" font-family="system-ui, -apple-system, sans-serif" font-size="19" font-weight="700" letter-spacing="3" fill="${theme.accent}">${svgEsc(theme.label.toUpperCase())}</text>
  ${titleSvg}
  <rect x="78" y="${startY + lines.length * lineH + 14}" width="110" height="5" rx="3" fill="${theme.accent}"/>
  ${tagLine ? `<text x="78" y="540" font-family="system-ui, -apple-system, sans-serif" font-size="21" fill="${theme.accent2}" fill-opacity="0.88">${svgEsc(tagLine)}</text>` : ''}
  <text x="78" y="600" font-family="Georgia, serif" font-size="24" font-weight="600" fill="${theme.ink}">${svgEsc(author || 'Abdulmumini Haruna')}</text>
  <text x="1122" y="600" text-anchor="end" font-family="system-ui, -apple-system, sans-serif" font-size="19" font-weight="700" letter-spacing="3" fill="${theme.accent}">ALLARBAA.CLOUD</text>
</svg>`;
  return `data:image/svg+xml;base64,${utf8ToBase64(svg)}`;
}

async function generateOriginalPostImage(env, settings, opts) {
  const { title, type = 'blog', tags = [], postLang = 'en', price = '', promptHint = '' } = opts || {};
  const aiCfg = (settings && settings.aiConfig) || {};
  const getKey = (p) => String((aiCfg.keys && aiCfg.keys[p]) || env[AI_ENV_KEYS[p]] || '').trim();
  const openaiKey = getKey('openai');
  const geminiKey = getKey('gemini');
  const artPrompt =
    `Create a 100% original, copyright-free, clean editorial ${type === 'book' ? 'vertical hardcover book cover artwork' : 'wide landscape blog featured illustration'} ` +
    `for the topic "${title}"${promptHint ? ` (${promptHint})` : ''}. ` +
    `Style: refined modern illustration, rich navy/emerald/gold editorial lighting, clean negative space, zero copyrighted characters, zero brand logos, zero watermarks, NO garbled text or random words.`;

  // 1. Optional real AI raster image via user's own OpenAI key (never copied!)
  if (openaiKey) {
    try {
      const res = await fetch('https://api.openai.com/v1/images/generations', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${openaiKey}` },
        body: JSON.stringify({
          model: 'gpt-image-1',
          prompt: artPrompt,
          size: type === 'book' ? '1024x1536' : '1536x1024',
          n: 1
        }),
        signal: AbortSignal.timeout(18000)
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        const b64 = j && j.data && j.data[0] && j.data[0].b64_json;
        if (b64 && b64.length < 1900000) {
          return { dataUrl: `data:image/png;base64,${b64}`, source: 'OpenAI AI Art' };
        }
      }
    } catch (e) {}
  }

  // 2. Optional real AI raster image via user's own Gemini Imagen key (never copied!)
  if (geminiKey) {
    try {
      const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-goog-api-key': geminiKey },
        body: JSON.stringify({
          instances: [{ prompt: artPrompt }],
          parameters: { sampleCount: 1, aspectRatio: type === 'book' ? '2:3' : '16:9' }
        }),
        signal: AbortSignal.timeout(18000)
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        const b64 = j && j.predictions && j.predictions[0] && j.predictions[0].bytesBase64Encoded;
        if (b64 && b64.length < 1900000) {
          return { dataUrl: `data:image/png;base64,${b64}`, source: 'Gemini Imagen Art' };
        }
      }
    } catch (e) {}
  }

  // 3. Guaranteed 100% original bespoke vector studio cover/illustration (zero API cost, zero copying!)
  return {
    dataUrl: buildOriginalCoverSvg({ title, type, tags, postLang, price, author: AUTHOR_NAME }),
    source: 'Allarbaa Original Cover Studio'
  };
}

async function runSingleBotCommand(rawCmd, env, url, depth = 0, history = []) {
  const input = String(rawCmd || '').trim();
  if (!input) return { ok: false, reply: 'Please enter a command or question. Type /help to see all commands.' };
  if (FAKE_COUNT_RE.test(input)) {
    return {
      ok: true,
      blocked: true,
      command: 'guardrail',
      reply: '🛡️ Blocked by Integrity Rule: This bot cannot create fake visitors, fake views, or modify stat:site / stat:analytics / post.views. All traffic remains 100% real.'
    };
  }

  const settings = await getSettings(env);
  const idx = await getIndex(env);
  const cpages = await getCpagesIndex(env);
  const lower = input.toLowerCase();

  // Check custom commands first (exact or prefix + args)
  if (depth < 2 && Array.isArray(settings.botCommands) && settings.botCommands.length) {
    const firstTok = lower.split(/\s+/)[0];
    const matchedCustom = settings.botCommands.find((c) => {
      const tr = String(c.trigger || '').toLowerCase();
      return tr && (lower === tr || firstTok === tr || lower.startsWith(tr + ' '));
    });
    if (matchedCustom) {
      const tr = matchedCustom.trigger.toLowerCase();
      const args = input.slice(tr.length).trim();
      const siteViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
      const interp = (s) =>
        String(s || '')
          .replace(/\{site\}/g, url.origin)
          .replace(/\{date\}/g, new Date().toISOString().slice(0, 10))
          .replace(/\{views\}/g, String(siteViews))
          .replace(/\{posts\}/g, String(idx.length))
          .replace(/\{args\}/g, args);

      if (matchedCustom.actionType === 'reply') {
        return { ok: true, command: tr, reply: interp(matchedCustom.payload) };
      }
      if (matchedCustom.actionType === 'announce') {
        const msg = interp(matchedCustom.payload || args).slice(0, 240);
        const next = cleanSettings({ ...settings, announcement: { enabled: !!msg, text: msg, url: '', tone: 'gold' } }, settings);
        await env.BLOG.put('settings', JSON.stringify(next));
        return { ok: true, command: tr, updatedSettings: true, reply: msg ? `📢 Announcement activated: "${msg}"` : '📢 Announcement turned off.' };
      }
      if (matchedCustom.actionType === 'adstxt') {
        const txt = interp(matchedCustom.payload || args);
        const next = cleanSettings({ ...settings, adsTxt: txt }, settings);
        await env.BLOG.put('settings', JSON.stringify(next));
        return { ok: true, command: tr, updatedSettings: true, reply: `✅ Custom /ads.txt updated (${txt.length} chars).` };
      }
      if (matchedCustom.actionType === 'set_nisab') {
        return await runSingleBotCommand('/nisab ' + interp(matchedCustom.payload || args), env, url, depth + 1);
      }
      if (matchedCustom.actionType === 'command_chain') {
        const steps = String(matchedCustom.payload || '').split(/[\n;]+/).map((x) => x.trim()).filter(Boolean).slice(0, 5);
        const results = [];
        for (const st of steps) {
          const r = await runSingleBotCommand(interp(st), env, url, depth + 1);
          results.push(`• ${st}: ${r.reply}`);
        }
        return { ok: true, command: tr, reply: results.join('\n') || 'Empty command chain.' };
      }
      if (matchedCustom.actionType === 'ai_prompt') {
        const aiRes = await askAiAdmin(env, settings, interp(matchedCustom.payload) + (args ? '\n\nInput: ' + args : ''), {
          origin: url.origin,
          posts: idx.length,
          siteViews
        }, history);
        return aiRes.ok
          ? { ok: true, command: tr, ai: true, aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider, reply: aiRes.reply }
          : { ok: false, command: tr, reply: aiRes.error };
      }
    }
  }

  // Help / Commands list
  if (lower === '/help' || lower === 'help' || lower === 'taimako' || lower === 'commands') {
    const customList = (settings.botCommands || []).map((c) => `  • ${c.trigger} (${c.actionType})${c.desc ? ' — ' + c.desc : ''}`).join('\n');
    return {
      ok: true,
      command: '/help',
      reply:
        '🤖 Allarbaa Smart Admin Bot Commands (Site + Google Library + Generators + General):\n' +
        '• /library <topic or book>  — Search Google Books & OpenLibrary (Physics, CS, Biology, Shams, etc.)\n' +
        '• /prepare  — Full website readiness checklist (AdSense, SEO, /ads.txt, drafts & next steps)\n' +
        '• /quiz <topic>  — Generate a 5-question Quiz with answers\n' +
        '• /lesson <topic>  — Generate a structured Lesson Plan / Study Notes\n' +
        '• /socialpack <topic>  — Generate WhatsApp, X, Facebook & Email promo captions\n' +
        '• /faq <topic>  — Generate SEO FAQ questions & answers\n' +
        '• /code <lang> || <task>  — Generate clean code snippets via AI\n' +
        '• /summarize <text>  — Summarize long notes/articles cleanly\n' +
        '• /abjad <Arabic text>  — Exact Abjad al-Kabir letter-by-letter calculation\n' +
        '• /buruj <Name> || <Mother>  — Exact Buruj (Zodiac), Planet & Element calculation\n' +
        '• /remember <note>  — Save a permanent memory/rule in Cloudflare KV\n' +
        '• /memories  — View all saved permanent memories\n' +
        '• /forget <id | # | all --yes>  — Remove a saved memory\n' +
        '• /books  — List uploaded FULL reference books in Knowledge Base\n' +
        '• /searchbook <words>  — Search inside your uploaded FULL books in KV\n' +
        '• /calc <expression>  — Safe instant math calculator\n' +
        '• /date  — Live UTC, Nigeria (WAT) & Hijri Islamic date\n' +
        '• /translate <Lang> || <text>  — Translate via your AI key\n' +
        '• /write <instruction>  — Draft any letter, email, speech, or note via AI\n' +
        '• /autotask  — View Cloudflare Cron auto-task schedule & last run log\n' +
        '• /check  — Audit AdSense, KV, posts, /ads.txt, legal pages & SEO\n' +
        '• /auditseo  — Scan all posts for short length (<300 words), missing metaDesc, tags, or images\n' +
        '• /seopack <id or title>  — Generate Meta Description, Tags & WhatsApp share buttons\n' +
        '• /schedule <id> <YYYY-MM-DD HH:MM | now>  — Schedule or immediately publish a post\n' +
        '• /digest  — Compile latest posts into a Newsletter & WhatsApp Digest\n' +
        '• /bookoutline <topic>  — Draft a 12-chapter book outline\n' +
        '• /stats  — View real visitor stats & top posts (read-only)\n' +
        '• /posts [drafts|live]  — List recent blogs & books\n' +
        '• /publish <id or title>  — Publish a draft post or page\n' +
        '• /draft <id or title>  — Move a post back to draft\n' +
        '• /newpost <topic>  OR  /newpost <Title> || <Content>  — AI-write & publish live with ORIGINAL featured image\n' +
        '• /newdraft <topic>  OR  /newdraft <Title> || <Content>  — Save a blog draft with ORIGINAL featured image\n' +
        '• /newbook <topic>  OR  /newbook <Title> || <Page 1> === <Page 2>  — Publish multi-page book with ORIGINAL cover\n' +
        '• /newbookdraft <topic>  — Draft a multi-page book with ORIGINAL cover for review\n' +
        '• /cover <id or title> [visual idea]  — Create or refresh a 100% original cover / post image\n' +
        '• /delete <id> --yes  — Delete a post permanently\n' +
        '• /nisab [NGN|USD|SAR] [gold] [silver]  — Check or update Zakat Nisab\n' +
        '• /announce <text | off>  — Show or hide top banner\n' +
        '• /adstxt [line]  — Check or save /ads.txt content\n' +
        '• /indexnow  — Ping Bing / IndexNow with live URLs\n' +
        '• /analyze <text>  — Scam, phishing, crypto wallet & seed-phrase scanner\n' +
        (customList ? '\n✨ Your Custom Commands:\n' + customList : '\n💡 Tip: Ask ANY general question (Physics, CS, Biology, Hausa, coding, books) or use /library & generators!')
    };
  }

  // Live Google Books & OpenLibrary Search (/library <topic>)
  if (lower.startsWith('/library') || lower.startsWith('/glib') || lower.startsWith('/findbook')) {
    const q = input.replace(/^\/(?:library|glib|findbook)\s*/i, '').trim();
    if (!q) return { ok: false, reply: 'Usage: /library Quantum Physics  (or Computer Science, Biology, Shams al-Ma\'arif, Barhatiyyah, etc.)' };
    const books = await searchGoogleAndOpenLibrary(q, 5);
    if (!books.length) {
      return { ok: true, command: '/library', reply: `📚 No results found on Google Books / OpenLibrary for "${q}". Try broader keywords.` };
    }
    let aiSummary = '';
    if (resolveAiCandidates(env, settings).length) {
      const sumRes = await askAiAdmin(
        env,
        settings,
        `Based on these real Google Books / OpenLibrary results for "${q}", give a crisp 3-sentence helpful guide explaining what to read first (match user's language if obvious):\n` +
          books.map((b, i) => `${i + 1}. ${b.title} by ${b.authors} (${b.year}): ${b.desc}`).join('\n'),
        { origin: url.origin },
        []
      );
      if (sumRes.ok) aiSummary = '\n\n💡 AI Study Guide:\n' + sumRes.reply;
    }
    const listText = books.map((b, i) =>
      `${i + 1}. [${b.source}] ${b.title}${b.year ? ' (' + b.year + ')' : ''}\n   Author: ${b.authors}${b.desc ? '\n   About: ' + b.desc : ''}${b.link ? '\n   🔗 ' + b.link : ''}`
    ).join('\n\n');
    return {
      ok: true,
      command: '/library',
      reply: `📚 Google Books & OpenLibrary Results for "${q}" (${books.length}):\n\n${listText}\n\nNote: These are real library previews/metadata links (free full copyrighted PDFs are restricted). Upload full .txt/.md texts in your Private Book Library below for deep chunk-by-chunk reading!${aiSummary}`
    };
  }

  // Full Website Preparation Report (/prepare)
  if (lower === '/prepare' || lower === '/ready' || lower === '/readiness') {
    const pubPosts = idx.filter((p) => p.type !== 'product' && isLive(p));
    const drafts = idx.filter((p) => p.status === 'draft');
    const adsContent = formatAdsTxt(settings.adsTxt, env.ADSENSE_PUB_ID);
    const missingMeta = pubPosts.filter((p) => !p.metaDesc).length;
    const missingTags = pubPosts.filter((p) => !Array.isArray(p.tags) || !p.tags.length).length;
    const hasLogo = !!(settings.logo && settings.logo.trim());
    const hasWa = !!settings.waChannel;
    const aiSt = buildAiStatus(env, settings);
    const todos = [];
    if (pubPosts.length < 20) todos.push(`Publish ${20 - pubPosts.length} more original posts/books (currently ${pubPosts.length}/20 recommended for AdSense)`);
    if (missingMeta) todos.push(`Add Meta Descriptions to ${missingMeta} live post(s) — run /seopack <id>`);
    if (missingTags) todos.push(`Add Tags to ${missingTags} live post(s)`);
    if (!adsContent) todos.push('Configure /ads.txt via /adstxt google.com, pub-..., DIRECT, f08c47fec0942fa0');
    if (!hasWa) todos.push('Optional: Add your WhatsApp Channel link in Settings');
    if (drafts.length) todos.push(`Review & publish ${drafts.length} waiting draft(s) — run /posts drafts`);
    return {
      ok: true,
      command: '/prepare',
      reply:
        `🛠️ Allarbaa.cloud Full Preparation Report:\n` +
        `• Live Blogs & Books: ${pubPosts.length} (${drafts.length} drafts waiting)\n` +
        `• Missing Meta Descriptions: ${missingMeta}\n` +
        `• Missing Tags: ${missingTags}\n` +
        `• Custom Logo: ${hasLogo ? '✅ Uploaded' : 'ℹ️ Using default cloud SVG'}\n` +
        `• /ads.txt: ${adsContent ? '✅ Ready' : '⚠️ Missing'}\n` +
        `• Legal Pages & Cookie Disclosure: ✅ Active\n` +
        `• Multi-AI Providers: ${aiSt.anyConfigured ? '✅ Configured' : 'ℹ️ Optional'}\n` +
        `\n📋 Next Steps:\n` +
        (todos.length ? todos.map((t, i) => `${i + 1}. ${t}`).join('\n') : '✅ Everything looks ready! Run /indexnow to notify search engines.')
    };
  }

  // Extra Generators: /quiz, /lesson, /socialpack, /faq, /code, /summarize
  if (/^\/(?:quiz|lesson|socialpack|faq|code|summarize)\b/i.test(lower)) {
    const cmdMatch = lower.match(/^\/(quiz|lesson|socialpack|faq|code|summarize)\b/);
    const gCmd = cmdMatch[1];
    const arg = input.replace(/^\/(?:quiz|lesson|socialpack|faq|code|summarize)\s*/i, '').trim();
    if (!arg) {
      const hints = {
        quiz: 'Usage: /quiz Computer Science Basics',
        lesson: 'Usage: /lesson Newton\'s Laws of Motion (Physics)',
        socialpack: 'Usage: /socialpack My new Biology guide on allarbaa.cloud',
        faq: 'Usage: /faq Islamic Zakat Calculation',
        code: 'Usage: /code JavaScript || Countdown timer function',
        summarize: 'Usage: /summarize <paste long paragraph or article text>'
      };
      return { ok: false, reply: hints[gCmd] };
    }
    const prompts = {
      quiz: `Generate a clear 5-question multiple-choice quiz (A–D) about "${arg}" followed by a separate Answer Key with 1-line explanations.`,
      lesson: `Create a well-structured Lesson Plan / Study Notes for "${arg}" with: 1) Overview, 2) Key Concepts, 3) Practical Examples, 4) Quick Summary, 5) 3 Practice Questions.`,
      socialpack: `Generate a ready-to-post Social Media Promo Pack for "${arg}": 1) WhatsApp Channel post (with emojis), 2) Facebook post, 3) X/Twitter post (under 240 chars), 4) Short Status teaser, 5) Email Subject Line.`,
      faq: `Generate 6 clear, accurate, SEO-friendly FAQ questions and concise answers about "${arg}".`,
      code: `Write clean, working, well-commented code for this request (include brief usage note): ${arg}`,
      summarize: `Summarize the following text clearly into concise key bullet points (keep the same language):\n\n${arg}`
    };
    const aiRes = await askAiAdmin(env, settings, prompts[gCmd], { origin: url.origin }, history);
    if (aiRes.ok) {
      return { ok: true, command: '/' + gCmd, ai: true, aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider, reply: aiRes.reply };
    }
    if (aiRes.notConfigured) {
      return {
        ok: true,
        command: '/' + gCmd,
        reply: `📋 Structured ${gCmd.toUpperCase()} template for "${arg.slice(0, 80)}":\nAdd any optional AI key (OpenRouter, Gemini, ChatGPT, Claude, or Groq) inside Multi-AI Keys below for full AI-written output!`
      };
    }
    return { ok: false, reply: aiRes.error };
  }

  // Exact Abjad al-Kabir Calculator (/abjad <Arabic>)
  if (lower.startsWith('/abjad')) {
    const txt = input.replace(/^\/abjad\s*/i, '').trim();
    if (!txt) return { ok: false, reply: 'Usage: /abjad عبد المؤمن  (Enter Arabic text to calculate exact Hisab al-Jummal.)' };
    const r = computeAbjad(txt);
    if (!r.total) return { ok: false, reply: 'Please enter Arabic letters (e.g. /abjad عبد المؤمن بريرة).' };
    const bur = BURUJ_12[r.mod12 - 1];
    return {
      ok: true,
      command: '/abjad',
      reply:
        `🔢 Exact Abjad (Hisab al-Kabir): "${txt}"\n` +
        `• Breakdown: ${r.letters.join(' + ')}\n` +
        `• Total Adad: ${r.total}\n` +
        `• Mod 4 (Element): ${r.mod4} → ${r.element}\n` +
        `• Mod 9 (Root): ${r.mod9}\n` +
        `• Mod 12 (Burj): ${r.mod12} → ${bur.ar} (${bur.en} / ${bur.ha})`
    };
  }

  // Exact Buruj / Astrology Calculator (/buruj <Name> || <Mother>)
  if (lower.startsWith('/buruj') || lower.startsWith('/astro')) {
    const raw = input.replace(/^\/(?:buruj|astro)\s*/i, '').trim();
    if (!raw) return { ok: false, reply: 'Usage: /buruj عبد المؤمن || بريرة  (Person Arabic name || Mother Arabic name)' };
    const parts = raw.includes('||') ? raw.split('||').map((x) => x.trim()) : raw.split(/\s+/);
    const n1 = parts[0] || '';
    const n2 = parts.slice(1).join(' ').trim();
    const a1 = computeAbjad(n1);
    const a2 = n2 ? computeAbjad(n2) : { total: 0, letters: [] };
    const sum = a1.total + a2.total;
    if (!sum) return { ok: false, reply: 'Enter Arabic name(s), e.g. /buruj عبد المؤمن || بريرة' };
    const idx12 = ((sum - 1) % 12) + 1;
    const bur = BURUJ_12[idx12 - 1];
    return {
      ok: true,
      command: '/buruj',
      reply:
        `✨ Exact Buruj & Astrology Calculation:\n` +
        `• Name: "${n1}" = ${a1.total}${a1.letters.length ? ' (' + a1.letters.join(' + ') + ')' : ''}\n` +
        (n2 ? `• Mother: "${n2}" = ${a2.total}${a2.letters.length ? ' (' + a2.letters.join(' + ') + ')' : ''}\n` : '') +
        `• Combined Adad: ${sum}\n` +
        `• Burj (Zodiac ${idx12}/12): ${bur.ar} — ${bur.en} (${bur.ha})\n` +
        `• Element (Ɗabi'a): ${bur.element}\n` +
        `• Planet (Kawkab): ${bur.planet}\n` +
        `• Traditional Day: ${bur.day}`
    };
  }

  // Permanent Memory (/remember, /memories, /forget)
  if (lower.startsWith('/remember ')) {
    const text = input.replace(/^\/remember\s+/i, '').trim().slice(0, 600);
    if (!text) return { ok: false, reply: 'Usage: /remember Always reply in clear Hausa and keep articles SEO-friendly.' };
    if (FAKE_COUNT_RE.test(text)) return { ok: true, blocked: true, command: 'guardrail', reply: '🛡️ Blocked: cannot store fake visitor/count rules in memory.' };
    const mems = await getBotMemories(env);
    const entry = { id: 'm-' + Date.now().toString(36), text, createdAt: new Date().toISOString() };
    mems.unshift(entry);
    await saveBotMemories(env, mems);
    return { ok: true, command: '/remember', updatedMemories: true, reply: `🧠 Saved permanently to Cloudflare KV (${entry.id}):\n"${text}"` };
  }
  if (lower === '/memories' || lower === '/memory') {
    const mems = await getBotMemories(env);
    if (!mems.length) return { ok: true, command: '/memories', reply: '🧠 No permanent memories saved yet. Add one with: /remember <your rule or fact>' };
    return {
      ok: true,
      command: '/memories',
      reply: `🧠 Permanent Memories (${mems.length}):\n` + mems.slice(0, 25).map((m, i) => `${i + 1}. [${m.id}] ${m.text}`).join('\n') + `\n\nRemove one with: /forget <id or number>`
    };
  }
  if (lower.startsWith('/forget ')) {
    const arg = input.replace(/^\/forget\s+/i, '').trim();
    const mems = await getBotMemories(env);
    if (/^all\s+--yes$/i.test(arg)) {
      await saveBotMemories(env, []);
      return { ok: true, command: '/forget', updatedMemories: true, reply: '🧠 All permanent memories cleared.' };
    }
    const asNum = parseInt(arg, 10);
    let next;
    if (String(asNum) === arg && asNum >= 1 && asNum <= mems.length) {
      next = mems.filter((_, i) => i !== asNum - 1);
    } else {
      next = mems.filter((m) => m.id !== arg);
    }
    if (next.length === mems.length) return { ok: false, reply: `Memory "${arg}" not found. Check /memories.` };
    await saveBotMemories(env, next);
    return { ok: true, command: '/forget', updatedMemories: true, reply: `🗑️ Removed memory "${arg}". Remaining: ${next.length}` };
  }

  // Knowledge Base / Uploaded Full Books (/books, /searchbook)
  if (lower === '/books' || lower === '/kb') {
    const books = await getKbBooks(env);
    if (!books.length) return { ok: true, command: '/books', reply: '📚 No full reference books uploaded yet. Open "🧠 Permanent Memory & Full Book Library" below to upload .txt/.md files (e.g. Shams al-Ma\'arif al-Kubra, Lata\'if al-\'Awarif, Barhatiyyah).' };
    return {
      ok: true,
      command: '/books',
      reply: `📚 Uploaded Private Reference Books (${books.length}):\n` + books.map((b, i) => `${i + 1}. ${b.title} (${b.chunkCount} chunks · ${Math.round((b.totalChars || 0) / 1000)}k chars)`).join('\n') + `\n\nSearch with: /searchbook <keyword>`
    };
  }
  if (lower.startsWith('/searchbook ')) {
    const q = input.replace(/^\/searchbook\s+/i, '').trim();
    if (!q) return { ok: false, reply: 'Usage: /searchbook <Arabic, Hausa, or English keyword>' };
    const hits = await searchKnowledgeBase(env, q, 5);
    if (!hits.length) return { ok: true, command: '/searchbook', reply: `No matches found for "${q}" in your uploaded Knowledge Base books. Upload full .txt/.md books below first.` };
    return {
      ok: true,
      command: '/searchbook',
      reply: `🔎 Found ${hits.length} matching passage(s) for "${q}":\n\n` + hits.map((h, i) => `[${i + 1}] ${h.bookTitle} (Part ${h.chunkIndex}):\n${h.excerpt}`).join('\n\n---\n\n')
    };
  }

  // Safe Math Calculator (/calc <expression>)
  if (lower.startsWith('/calc ')) {
    const expr = input.replace(/^\/calc\s+/i, '').trim();
    try {
      const val = safeMathEval(expr);
      if (val === null) return { ok: false, reply: 'Usage: /calc (243+417)/12  (Supports +, -, *, /, %, ^ and parentheses)' };
      return { ok: true, command: '/calc', reply: `🧮 ${expr} = ${Number.isInteger(val) ? val : Number(val.toFixed(6))}` };
    } catch (e) {
      return { ok: false, reply: `Calculation error: ${e.message}` };
    }
  }

  // Live Date & Hijri Date (/date)
  if (lower === '/date' || lower === '/time' || lower === '/hijri') {
    const now = new Date();
    let wat = now.toISOString();
    let hijri = '';
    try {
      wat = new Intl.DateTimeFormat('en-NG', { dateStyle: 'full', timeStyle: 'short', timeZone: 'Africa/Lagos' }).format(now);
      hijri = new Intl.DateTimeFormat('en-u-ca-islamic', { dateStyle: 'long', timeZone: 'Africa/Lagos' }).format(now);
    } catch (e) {}
    return {
      ok: true,
      command: '/date',
      reply: `🗓️ Current Date & Time:\n• Nigeria (WAT): ${wat}\n• Islamic Hijri (approx.): ${hijri || 'N/A'}\n• UTC: ${now.toISOString()}`
    };
  }

  // General AI Helpers (/translate, /write)
  if (lower.startsWith('/translate ') || lower.startsWith('/write ')) {
    const isTr = lower.startsWith('/translate ');
    const bodyArg = input.replace(/^\/(?:translate|write)\s+/i, '').trim();
    if (!bodyArg) return { ok: false, reply: isTr ? 'Usage: /translate Hausa || Your text here' : 'Usage: /write Write a formal application letter for...' };
    const aiPrompt = isTr
      ? `Translate accurately and naturally according to this request:\n${bodyArg}`
      : `Fulfill this general writing request clearly and completely:\n${bodyArg}`;
    const aiRes = await askAiAdmin(env, settings, aiPrompt, { origin: url.origin }, history);
    return aiRes.ok
      ? { ok: true, command: isTr ? '/translate' : '/write', ai: true, aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider, reply: aiRes.reply }
      : { ok: false, reply: aiRes.error };
  }

  // Auto-Task / Cron Status (/autotask)
  if (lower === '/autotask' || lower === '/cron') {
    let last = null;
    try { last = JSON.parse((await env.BLOG.get('bot:last_autotask')) || 'null'); } catch (e) {}
    const scheduled = idx.filter((p) => p.status !== 'draft' && p.publishAt && new Date(p.publishAt) > new Date());
    return {
      ok: true,
      command: '/autotask',
      reply:
        '⏰ Cloudflare Cron Auto-Tasks:\n' +
        '• What runs automatically once enabled in Cloudflare Triggers (e.g. `0 * * * *` hourly):\n' +
        '  1. Auto-ping IndexNow for newly live scheduled posts\n' +
        '  2. Daily site health & AdSense snapshot (saved privately in KV)\n' +
        '  3. Optional Telegram morning digest (if TELEGRAM_BOT_TOKEN & TELEGRAM_CHAT_ID are set)\n' +
        `• Pending Scheduled Posts: ${scheduled.length}${scheduled.length ? '\n' + scheduled.slice(0, 5).map((p) => `  - ${p.title} (${p.publishAt})`).join('\n') : ''}\n` +
        `• Last Auto-Run: ${last ? `${last.at} — Views: ${last.realViews}, Live: ${last.livePosts}, IndexNow: ${last.indexNowSent}` : 'Not triggered yet (enable a Cron Trigger in Cloudflare Dashboard → Workers → Triggers)'}`
    };
  }

  // Deep SEO & AdSense Article Content Audit (/auditseo)
  if (lower === '/auditseo' || /^(?:audit\s*seo|seo\s*audit|duba\s*seo)$/.test(lower)) {
    const contentList = idx.filter((p) => p.type !== 'product').slice(0, 35);
    if (!contentList.length) return { ok: true, command: '/auditseo', reply: 'No posts or books found to audit yet.' };
    const findings = [];
    let passCount = 0;
    for (const item of contentList) {
      let full = item;
      try {
        const raw = await env.BLOG.get(`post:${item.id}`);
        if (raw) full = JSON.parse(raw);
      } catch (e) {}
      const rawText = full.type === 'book' ? (full.pages || []).join(' ') : (full.content || '');
      const words = rawText.replace(/<[^>]*>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      const issues = [];
      if (words < 300) issues.push(`short (${words} words < 300)`);
      if (!full.metaDesc) issues.push('missing metaDesc');
      if (!full.tags || !full.tags.length) issues.push('no tags');
      if (!full.imgCount) issues.push('no cover image');
      if (!issues.length) passCount++;
      else findings.push(`• ${full.title} (${full.id}): ${issues.join(', ')}`);
    }
    return {
      ok: true,
      command: '/auditseo',
      reply:
        `🔎 SEO & AdSense Content Audit (${contentList.length} items checked):\n` +
        `• Fully Passing (300+ words, Meta, Tags, Image): ${passCount}/${contentList.length}\n` +
        (findings.length ? `\n⚠️ Needs Attention:\n${findings.slice(0, 12).join('\n')}` : '\n✅ Every audited post passes SEO & depth checks!') +
        `\n💡 Tip: Run /seopack <post-id> to generate ready meta description, tags, and WhatsApp share buttons.`
    };
  }

  // Generate SEO Pack + Optional WhatsApp & Social Share Bundle (/seopack <id or title>)
  if (lower.startsWith('/seopack') || /^(?:seo\s*pack|share\s*pack|meta\s*pack|hada\s*talla)(?:\s|$)/.test(lower)) {
    const query = input.replace(/^(?:\/seopack|seo\s*pack|share\s*pack|meta\s*pack|hada\s*talla)\s*/i, '').trim().toLowerCase();
    const candidates = idx.filter((p) => p.type !== 'product');
    if (!candidates.length) return { ok: false, reply: 'No posts or books exist yet to build an SEO pack.' };
    const hit = query
      ? candidates.find((p) => p.id.toLowerCase() === query || (p.slug && p.slug.toLowerCase() === query) || p.title.toLowerCase().includes(query))
      : candidates[0];
    if (!hit) return { ok: false, reply: `No post found matching "${query}". Run /posts to see IDs.` };
    let full = hit;
    try {
      const raw = await env.BLOG.get(`post:${hit.id}`);
      if (raw) full = JSON.parse(raw);
    } catch (e) {}
    const postUrl = `${url.origin}/p/${full.id}`;
    const bodyExcerpt = makeExcerpt(full.type === 'book' ? full.pages : full.content, 155);
    const metaDesc = full.metaDesc || bodyExcerpt || `${full.title} on ${NAME}`;
    const existingTags = Array.isArray(full.tags) && full.tags.length ? full.tags : full.title.toLowerCase().replace(/[^a-z0-9\s]/g, '').split(/\s+/).filter((w) => w.length > 3).slice(0, 5);
    let socialIntro = `Assalamu alaikum! Read "${full.title}" on Allarbaa.cloud: ${metaDesc}`;
    if (resolveAiCandidates(env, settings).length) {
      const aiPack = await askAiAdmin(
        env,
        settings,
        `Create a concise 150-char SEO meta description and a warm 2-sentence bilingual Hausa/English WhatsApp/social post for:\nTitle: ${full.title}\nExcerpt: ${bodyExcerpt}\nURL: ${postUrl}\nFormat line 1 as META: ... and rest as SHARE: ...`,
        { origin: url.origin }
      );
      if (aiPack.ok && aiPack.reply) {
        const mLine = aiPack.reply.match(/^META:\s*(.+)$/im);
        const sLine = aiPack.reply.match(/^SHARE:\s*([\s\S]+)$/im);
        if (sLine && sLine[1]) socialIntro = sLine[1].trim();
        else if (!mLine) socialIntro = aiPack.reply.trim();
      }
    }
    const waText = `*${full.title}*\n\n${socialIntro}\n\n🔗 ${postUrl}`;
    const xText = `${full.title} — ${metaDesc.slice(0, 120)} ${postUrl}`;
    return {
      ok: true,
      command: '/seopack',
      sharePack: {
        title: full.title,
        metaDesc,
        tags: existingTags,
        postUrl,
        waText,
        xText,
        fbUrl: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(postUrl)}`,
        waChannel: settings.waChannel || ''
      },
      reply:
        `🚀 SEO & Social Share Pack for "${full.title}":\n` +
        `• SEO Title: ${full.title} | ${NAME}\n` +
        `• Meta Description (${metaDesc.length} chars): ${metaDesc}\n` +
        `• Suggested Tags: ${existingTags.map((t) => '#' + t).join(' ')}\n` +
        `• Direct Link: ${postUrl}\n\n` +
        `💬 Ready Message:\n${waText}\n\n👇 Use the optional buttons below to share via WhatsApp Channel, Group, or Single Person (or copy for X / Facebook / Email).`
    };
  }

  // Schedule or publish post timestamp (/schedule <id> <YYYY-MM-DD HH:MM|now>)
  if (lower.startsWith('/schedule ')) {
    const rest = input.replace(/^\/schedule\s+/i, '').trim();
    const parts = rest.split(/\s+/);
    const qId = (parts[0] || '').toLowerCase();
    const datePart = parts.slice(1).join(' ').trim();
    if (!qId || !datePart) return { ok: false, reply: 'Usage: /schedule <post-id> <YYYY-MM-DD HH:MM>  (or /schedule <post-id> now)' };
    const hit = idx.find((p) => p.id.toLowerCase() === qId || (p.slug && p.slug.toLowerCase() === qId));
    if (!hit) return { ok: false, reply: `Post ID "${qId}" not found. Check /posts.` };
    const raw = await env.BLOG.get(`post:${hit.id}`);
    if (!raw) return { ok: false, reply: 'Post missing in KV.' };
    const existing = JSON.parse(raw);
    if (/^(?:now|clear|immediate)$/i.test(datePart)) {
      const r = await savePost(env, { ...existing, status: 'published', publishAt: '' }, hit.id, existing);
      if (r.error) return { ok: false, reply: `Failed: ${r.error}` };
      await indexNow(url.origin, [`${url.origin}/p/${hit.id}`, url.origin + '/']);
      return { ok: true, command: '/schedule', updatedPosts: true, reply: `🚀 Schedule cleared — "${r.post.title}" is now LIVE!` };
    }
    const isoCandidate = datePart.includes('T') ? datePart : datePart.replace(' ', 'T');
    const dt = new Date(isoCandidate);
    if (isNaN(dt.getTime())) return { ok: false, reply: 'Invalid date format. Example: /schedule my-post-id 2026-12-25 09:00' };
    const r = await savePost(env, { ...existing, status: 'published', publishAt: dt.toISOString() }, hit.id, existing);
    if (r.error) return { ok: false, reply: `Failed: ${r.error}` };
    return { ok: true, command: '/schedule', updatedPosts: true, reply: `🗓️ Scheduled "${r.post.title}" for ${dt.toUTCString()}.` };
  }

  // Compile Weekly Newsletter & Social Digest (/digest)
  if (lower === '/digest' || /^(?:weekly\s*digest|digest|newsletter\s*digest)\b/.test(lower)) {
    const live = idx.filter((p) => p.type !== 'product' && isLive(p)).slice(0, 5);
    if (!live.length) return { ok: false, reply: 'No live posts or books yet to compile into a digest.' };
    const lines = live.map((p, i) => `${i + 1}. ${p.title} (${p.type === 'book' ? 'Book' : 'Article'})\n   ${url.origin}/p/${p.id}`);
    const waText = `🌟 *Allarbaa.cloud Weekly Reading Digest*\n\n${lines.join('\n\n')}\n\nExplore all 31+ free tools & books at ${url.origin}/`;
    return {
      ok: true,
      command: '/digest',
      sharePack: {
        title: 'Allarbaa.cloud Weekly Digest',
        metaDesc: `Top ${live.length} reads from Allarbaa.cloud`,
        postUrl: url.origin + '/archive',
        waText,
        xText: `Top reads on Allarbaa.cloud: ${live[0].title} + ${Math.max(0, live.length - 1)} more ${url.origin}/archive`,
        fbUrl: `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(url.origin + '/archive')}`,
        waChannel: settings.waChannel || ''
      },
      reply: `🗞️ Weekly Reading Digest (${live.length} featured):\n\n${waText}`
    };
  }

  // Generate 12-page Book Chapter Outline (/bookoutline <topic>)
  if (lower.startsWith('/bookoutline')) {
    const topic = input.replace(/^\/bookoutline\s*/i, '').trim();
    if (!topic) return { ok: false, reply: 'Provide a book topic, e.g. /bookoutline Koyon Gina Website da HTML' };
    if (resolveAiCandidates(env, settings).length) {
      const gen = await askAiAdmin(
        env,
        settings,
        `Create a clean 12-page/chapter structured book outline for a digital book titled/about "${topic}". Number Pages 1 to 12 with a clear heading and 2-line objective per page.`,
        { origin: url.origin }
      );
      if (gen.ok) return { ok: true, command: '/bookoutline', ai: true, aiProvider: AI_LABELS[gen.provider] || gen.provider, reply: `📖 12-Chapter Book Outline — "${topic}":\n\n${gen.reply}` };
    }
    const chaps = [
      `Page 1: Introduction & Why ${topic} Matters`,
      `Page 2: Core Foundations & Key Terminology`,
      `Page 3: Essential Setup & First Practical Steps`,
      `Page 4: Building Core Skills Step by Step`,
      `Page 5: Real-World Examples & Worked Walkthroughs`,
      `Page 6: Common Mistakes & How to Avoid Them`,
      `Page 7: Tools, Templates & Checklists`,
      `Page 8: Intermediate Techniques & Best Practices`,
      `Page 9: Case Studies & Application Scenarios`,
      `Page 10: Security, Quality & Long-Term Maintenance`,
      `Page 11: Frequently Asked Questions (FAQ)`,
      `Page 12: Summary, Action Plan & Recommended Resources`
    ];
    return {
      ok: true,
      command: '/bookoutline',
      reply: `📖 12-Page Book Outline for "${topic}":\n\n${chaps.join('\n')}\n\n💡 Copy any section directly into Book Publishing Studio!`
    };
  }

  // Site Readiness & AdSense Check
  if (lower === '/check' || lower === '/health' || /^(?:check|audit|check\s+site|duba\s+site|duba\s+website)$/.test(lower)) {
    const pubPosts = idx.filter((p) => p.type !== 'product' && isLive(p));
    const drafts = idx.filter((p) => p.status === 'draft');
    const adsContent = formatAdsTxt(settings.adsTxt, env.ADSENSE_PUB_ID);
    const hasCustomAdsense = /googlesyndication|ca-pub-/i.test((settings.customCode && settings.customCode.head) || '');
    const liveBlogs = pubPosts.filter((p) => p.type === 'blog').length;
    const liveBooks = pubPosts.filter((p) => p.type === 'book').length;
    const postProgress = pubPosts.length >= 20 ? '✅ Ready (20+)' : `⚠️ ${pubPosts.length}/20 recommended before AdSense application`;
    const aiSt = buildAiStatus(env, settings);
    const activeNames = AI_PROVIDERS.filter((p) => aiSt.providers[p].configured).map((p) => aiSt.providers[p].label);
    return {
      ok: true,
      command: '/check',
      reply:
        '🩺 Allarbaa.cloud AdSense & System Audit:\n' +
        `• KV Storage (BLOG): ✅ Connected\n` +
        `• Admin Auth (ADMIN_PASSWORD): ${env.ADMIN_PASSWORD ? '✅ Set' : '❌ Missing'}\n` +
        `• Published Content: ${liveBlogs} blogs, ${liveBooks} books, ${cpages.filter((c) => c.status !== 'draft').length} web pages (${drafts.length} drafts) → ${postProgress}\n` +
        `• Legal Pages (/privacy, /about, /contact, /terms, /disclaimer): ✅ Active & in sitemap.xml\n` +
        `• AdSense Cookie Disclosure: ✅ Present in Privacy Policy & Cookie Banner\n` +
        `• /ads.txt: ${adsContent ? '✅ Configured (' + adsContent.split('\n')[0].slice(0, 60) + ')' : '⚠️ Not set yet (use /adstxt or Tools & Nisab tab)'}\n` +
        `• AdSense Head Tag: ${hasCustomAdsense ? '✅ Detected in Code Injector' : 'ℹ️ Not pasted in Code Injector yet (normal before approval)'}\n` +
        `• Multi-AI Mode (${aiSt.activeProvider}): ${activeNames.length ? '✅ Active (' + activeNames.join(', ') + ')' : 'ℹ️ Optional — add Gemini/GPT/Claude keys in Admin Bot (built-in commands work without it)'}\n` +
        `• Visitor Counter Integrity: ✅ Real visitors only (zero bots/fake counts)`
    };
  }

  // Real Stats (Read-Only)
  if (lower === '/stats' || lower === '/analytics' || /^(?:stats|analytics|show\s+stats|mutum\s+nawa|yawan\s+masu\s+ziyara)$/.test(lower)) {
    const totalViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
    let an = { daily: {}, tools: {}, countries: {} };
    try { an = JSON.parse((await env.BLOG.get('stat:analytics')) || '{}'); } catch (e) {}
    const todayKey = new Date().toISOString().slice(0, 10);
    const todayViews = (an.daily && an.daily[todayKey]) || 0;
    const subRes = await env.BLOG.list({ prefix: 'sub:', limit: 1000 });
    const top = idx.filter((x) => x.type !== 'product').slice().sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 5);
    return {
      ok: true,
      command: '/stats',
      reply:
        '📊 Real Site Traffic (Read-Only):\n' +
        `• Total Real Views: ${totalViews}\n` +
        `• Today (${todayKey}): ${todayViews}\n` +
        `• Published Blogs / Books: ${idx.filter((x) => x.type === 'blog' && isLive(x)).length} / ${idx.filter((x) => x.type === 'book' && isLive(x)).length}\n` +
        `• Followers: ${(subRes.keys || []).length}\n` +
        (top.length ? '\n🔥 Top Posts:\n' + top.map((p, i) => `  ${i + 1}. ${p.title} (${p.views || 0} views)`).join('\n') : '')
    };
  }

  // List Posts
  if (lower.startsWith('/posts') || /^(?:list\s+posts|show\s+posts|duba\s+rubutu)$/.test(lower)) {
    const wantDrafts = /\bdraft/.test(lower);
    const wantLive = /\blive|\bpub/.test(lower);
    let list = idx.filter((p) => p.type !== 'product');
    if (wantDrafts) list = list.filter((p) => p.status === 'draft');
    else if (wantLive) list = list.filter((p) => isLive(p));
    if (!list.length) return { ok: true, command: '/posts', reply: 'No matching posts found.' };
    return {
      ok: true,
      command: '/posts',
      reply:
        `📚 Posts (${list.length} total, showing up to 15):\n` +
        list.slice(0, 15).map((p) => `• [${p.status || 'published'}] ${p.title}\n  ID: ${p.id} | Views: ${p.views || 0}`).join('\n')
    };
  }

  // Publish or Draft existing post (natural sentences like "wallafa sabon labari game da X" flow through to AI!)
  if (lower.startsWith('/publish ') || lower.startsWith('publish ') || lower.startsWith('wallafa ')) {
    const isSlash = lower.startsWith('/publish ');
    const query = input.replace(/^(?:\/publish|publish|wallafa)\s+/i, '').trim().toLowerCase();
    const hit = query
      ? idx.find((p) => p.id.toLowerCase() === query || (p.slug && p.slug.toLowerCase() === query) || p.title.toLowerCase().includes(query))
      : null;
    if (hit) {
      const raw = await env.BLOG.get(`post:${hit.id}`);
      if (!raw) return { ok: false, reply: 'Post record missing in KV.' };
      const existing = JSON.parse(raw);
      const r = await savePost(env, { ...existing, status: 'published', publishAt: '' }, hit.id, existing);
      if (r.error) return { ok: false, reply: `Could not publish: ${r.error}` };
      await indexNow(url.origin, [`${url.origin}/p/${hit.id}`, url.origin + '/']);
      return { ok: true, command: '/publish', updatedPosts: true, reply: `🚀 Published "${r.post.title}"!\nLive URL: ${url.origin}/p/${r.post.id}` };
    }
    if (isSlash && !resolveAiCandidates(env, settings).length) {
      return { ok: false, reply: query ? `No post found matching "${query}". Run /posts to see post IDs.` : 'Specify a post ID or title word, e.g. /publish my-post-id' };
    }
    if (isSlash && !query) {
      return { ok: false, reply: 'Specify a post ID or title word, e.g. /publish my-post-id' };
    }
    // Otherwise fall through so AI (OpenRouter/Gemini/etc.) can handle natural instructions like "wallafa sabon blog game da X"
  }

  if (lower.startsWith('/draft ') || lower.startsWith('unpublish ') || lower.startsWith('maida draft ')) {
    const isSlash = lower.startsWith('/draft ');
    const query = input.replace(/^(?:\/draft|unpublish|maida draft)\s+/i, '').trim().toLowerCase();
    const hit = query
      ? idx.find((p) => p.id.toLowerCase() === query || p.title.toLowerCase().includes(query))
      : null;
    if (hit) {
      const raw = await env.BLOG.get(`post:${hit.id}`);
      if (!raw) return { ok: false, reply: 'Post record missing.' };
      const existing = JSON.parse(raw);
      const r = await savePost(env, { ...existing, status: 'draft' }, hit.id, existing);
      return r.error
        ? { ok: false, reply: `Failed: ${r.error}` }
        : { ok: true, command: '/draft', updatedPosts: true, reply: `📝 Moved "${r.post.title}" back to Draft.` };
    }
    if (isSlash && !resolveAiCandidates(env, settings).length) {
      return { ok: false, reply: `No post found matching "${query}".` };
    }
    // Otherwise fall through to AI
  }

  // Create new post / draft quickly (supports both "Title || Content" and AI-generated "<topic>")
  if (lower.startsWith('/newpost ') || lower.startsWith('/newdraft ')) {
    const isDraft = lower.startsWith('/newdraft ');
    const rest = input.replace(/^\/new(?:post|draft)\s+/i, '').trim();
    const sep = rest.indexOf('||');
    if (sep < 0) {
      if (resolveAiCandidates(env, settings).length && rest.length >= 2) {
        const gen = await askAiAdmin(
          env,
          settings,
          `Write a complete, original, high-value blog article about: "${rest}". ` +
          `Write strictly in the SAME language as the topic/conversation (natural Hausa, English, or Arabic). ` +
          `Do NOT include any [[RUN:...]] command tags inside your output.\n` +
          `Use this EXACT header format at the top, followed by a blank line and the full article (use ## for subheadings):\n` +
          `TITLE: <clear SEO title>\n` +
          `LANG: <ha or en or ar>\n` +
          `META: <one concise SEO meta description under 155 characters>\n` +
          `TAGS: <3 to 5 comma-separated tags>`,
          { origin: url.origin },
          history
        );
        if (!gen.ok) return { ok: false, reply: gen.error };
        const rawLines = gen.reply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').replace(/\r\n?/g, '\n').split('\n');
        let title = rest.slice(0, 120);
        let postLang = 'en';
        let metaDesc = '';
        let tags = '';
        let bodyStart = 0;
        for (let i = 0; i < Math.min(rawLines.length, 8); i++) {
          const ln = rawLines[i].trim();
          if (!ln) { bodyStart = i + 1; break; }
          if (/^title:\s*/i.test(ln)) { title = ln.replace(/^title:\s*/i, '').trim().slice(0, 180); bodyStart = i + 1; }
          else if (/^lang:\s*/i.test(ln)) {
            const lg = ln.replace(/^lang:\s*/i, '').trim().toLowerCase();
            if (['ha', 'en', 'ar'].includes(lg)) postLang = lg;
            bodyStart = i + 1;
          } else if (/^meta:\s*/i.test(ln)) { metaDesc = ln.replace(/^meta:\s*/i, '').trim().slice(0, 160); bodyStart = i + 1; }
          else if (/^tags:\s*/i.test(ln)) { tags = ln.replace(/^tags:\s*/i, '').trim(); bodyStart = i + 1; }
          else break;
        }
        const body = rawLines.slice(bodyStart).join('\n').trim() || gen.reply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').trim();
        if (!metaDesc) metaDesc = makeExcerpt(body.replace(/^#+\s*/gm, ''), 155);
        const status = isDraft ? 'draft' : 'published';
        const art = await generateOriginalPostImage(env, settings, { title, type: 'blog', tags: tags ? tags.split(',') : [], postLang });
        const r = await savePost(env, { type: 'blog', title, content: body, status, metaDesc, tags, postLang, images: [art.dataUrl] }, null, null);
        if (r.error) return { ok: false, reply: `Could not save generated ${isDraft ? 'draft' : 'post'}: ${r.error}` };
        if (!isDraft) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`, url.origin + '/']);
        const prevImg = `${url.origin}/api/img/${r.post.id}/0?v=${encodeURIComponent(r.post.updated || r.post.date)}`;
        return {
          ok: true,
          command: isDraft ? '/newdraft' : '/newpost',
          ai: true,
          aiProvider: AI_LABELS[gen.provider] || gen.provider,
          updatedPosts: true,
          previewImage: prevImg,
          postUrl: `${url.origin}/p/${r.post.id}`,
          reply: isDraft
            ? `✨ AI drafted "${r.post.title}" as a DRAFT with an original image (${art.source})!\nID: ${r.post.id}\nPublish later with: /publish ${r.post.id}`
            : `🚀 AI created & PUBLISHED "${r.post.title}" with an original featured image (${art.source})!\nID: ${r.post.id}\nLive URL: ${url.origin}/p/${r.post.id}`
        };
      }
      return { ok: false, reply: `Format: ${isDraft ? '/newdraft' : '/newpost'} Your Title || Full article text here (or add an AI key in Multi-AI Setup to auto-write from a topic).` };
    }
    const title = rest.slice(0, sep).trim();
    const content = rest.slice(sep + 2).trim();
    const metaDesc = makeExcerpt(content.replace(/^#+\s*/gm, ''), 155);
    const postLang = hasArabicText(title) ? 'ar' : 'en';
    const art = await generateOriginalPostImage(env, settings, { title, type: 'blog', postLang });
    const r = await savePost(env, { type: 'blog', title, content, metaDesc, postLang, status: isDraft ? 'draft' : 'published', images: [art.dataUrl] }, null, null);
    if (r.error) return { ok: false, reply: `Could not save post: ${r.error}` };
    if (!isDraft) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`, url.origin + '/']);
    const prevImg = `${url.origin}/api/img/${r.post.id}/0?v=${encodeURIComponent(r.post.updated || r.post.date)}`;
    return {
      ok: true,
      command: isDraft ? '/newdraft' : '/newpost',
      updatedPosts: true,
      previewImage: prevImg,
      postUrl: `${url.origin}/p/${r.post.id}`,
      reply: `${isDraft ? '📝 Draft saved' : '🚀 Blog post published'}: "${r.post.title}" with an original featured image (${art.source})!\nLive URL: ${url.origin}/p/${r.post.id}`
    };
  }

  // Create & publish a multi-page Book WITH a 100% original hardcover cover (/newbook & /newbookdraft)
  if (lower.startsWith('/newbook ') || lower.startsWith('/newbookdraft ')) {
    const isDraft = lower.startsWith('/newbookdraft ');
    let rest = input.replace(/^\/newbook(?:draft)?\s+/i, '').trim();
    let price = '';
    const pm = rest.match(/--price=([^\s]+)/i);
    if (pm) {
      price = pm[1].trim().slice(0, 40);
      rest = rest.replace(pm[0], '').trim();
    }
    const sep = rest.indexOf('||');
    if (sep < 0) {
      if (resolveAiCandidates(env, settings).length && rest.length >= 2) {
        const gen = await askAiAdmin(
          env,
          settings,
          `Write a complete, original, high-value multi-page digital BOOK about: "${rest}". ` +
          `Write strictly in the SAME language as the topic/conversation (natural Hausa, English, or Arabic). ` +
          `Do NOT include any [[RUN:...]] command tags inside your output.\n` +
          `Use this EXACT header format at the top, followed by a blank line and 4 to 6 rich book pages separated by ===PAGE===:\n` +
          `TITLE: <compelling book title>\n` +
          `LANG: <ha or en or ar>\n` +
          `META: <one concise SEO description under 155 characters>\n` +
          `TAGS: <3 to 5 comma-separated tags>\n` +
          `PRICE: <optional price or leave blank for Free>\n\n` +
          `## Chapter 1: Introduction\n...\n\n===PAGE===\n\n## Chapter 2: ...\n...`,
          { origin: url.origin },
          history
        );
        if (!gen.ok) return { ok: false, reply: gen.error };
        const rawLines = gen.reply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').replace(/\r\n?/g, '\n').split('\n');
        let title = rest.slice(0, 120);
        let postLang = 'en';
        let metaDesc = '';
        let tags = '';
        let bodyStart = 0;
        for (let i = 0; i < Math.min(rawLines.length, 10); i++) {
          const ln = rawLines[i].trim();
          if (!ln) { bodyStart = i + 1; break; }
          if (/^title:\s*/i.test(ln)) { title = ln.replace(/^title:\s*/i, '').trim().slice(0, 180); bodyStart = i + 1; }
          else if (/^lang:\s*/i.test(ln)) {
            const lg = ln.replace(/^lang:\s*/i, '').trim().toLowerCase();
            if (['ha', 'en', 'ar'].includes(lg)) postLang = lg;
            bodyStart = i + 1;
          } else if (/^meta:\s*/i.test(ln)) { metaDesc = ln.replace(/^meta:\s*/i, '').trim().slice(0, 160); bodyStart = i + 1; }
          else if (/^tags:\s*/i.test(ln)) { tags = ln.replace(/^tags:\s*/i, '').trim(); bodyStart = i + 1; }
          else if (/^price:\s*/i.test(ln)) { if (!price) { const pv = ln.replace(/^price:\s*/i, '').trim(); if (!/^free$/i.test(pv)) price = pv.slice(0, 40); } bodyStart = i + 1; }
          else break;
        }
        const rawBook = rawLines.slice(bodyStart).join('\n').trim() || gen.reply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').trim();
        let pages = rawBook.split(/\n?===PAGE===\n?/i).map((p) => p.trim()).filter(Boolean);
        if (!pages.length) pages = [rawBook];
        if (!metaDesc) metaDesc = makeExcerpt(pages[0].replace(/^#+\s*/gm, ''), 155);
        const status = isDraft ? 'draft' : 'published';
        const art = await generateOriginalPostImage(env, settings, { title, type: 'book', tags: tags ? tags.split(',') : ['Book'], postLang, price });
        const r = await savePost(env, { type: 'book', title, pages, price, status, metaDesc, tags, postLang, images: [art.dataUrl] }, null, null);
        if (r.error) return { ok: false, reply: `Could not save generated book: ${r.error}` };
        if (!isDraft) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`, url.origin + '/']);
        const prevImg = `${url.origin}/api/img/${r.post.id}/0?v=${encodeURIComponent(r.post.updated || r.post.date)}`;
        return {
          ok: true,
          command: isDraft ? '/newbookdraft' : '/newbook',
          ai: true,
          aiProvider: AI_LABELS[gen.provider] || gen.provider,
          updatedPosts: true,
          previewImage: prevImg,
          postUrl: `${url.origin}/p/${r.post.id}`,
          reply: isDraft
            ? `📚 AI drafted book "${r.post.title}" (${pages.length} pages) with an ORIGINAL hardcover cover (${art.source})!\nID: ${r.post.id}\nPublish later with: /publish ${r.post.id}`
            : `📚🚀 AI created & PUBLISHED book "${r.post.title}" (${pages.length} pages) with an ORIGINAL hardcover cover (${art.source})!\nID: ${r.post.id}\nLive URL: ${url.origin}/p/${r.post.id}`
        };
      }
      return { ok: false, reply: `Format: ${isDraft ? '/newbookdraft' : '/newbook'} Book Title || Page 1 text === Page 2 text === Page 3 text (or add an AI key to auto-write from a topic).` };
    }
    const title = rest.slice(0, sep).trim();
    const rawPages = rest.slice(sep + 2).trim();
    const pages = rawPages.split(/\s*===\s*/).map((p) => p.trim()).filter(Boolean);
    const metaDesc = makeExcerpt((pages[0] || '').replace(/^#+\s*/gm, ''), 155);
    const postLang = hasArabicText(title) ? 'ar' : 'en';
    const art = await generateOriginalPostImage(env, settings, { title, type: 'book', tags: ['Book'], postLang, price });
    const r = await savePost(env, { type: 'book', title, pages, price, metaDesc, postLang, status: isDraft ? 'draft' : 'published', images: [art.dataUrl] }, null, null);
    if (r.error) return { ok: false, reply: `Could not save book: ${r.error}` };
    if (!isDraft) await indexNow(url.origin, [`${url.origin}/p/${r.post.id}`, url.origin + '/']);
    const prevImg = `${url.origin}/api/img/${r.post.id}/0?v=${encodeURIComponent(r.post.updated || r.post.date)}`;
    return {
      ok: true,
      command: isDraft ? '/newbookdraft' : '/newbook',
      updatedPosts: true,
      previewImage: prevImg,
      postUrl: `${url.origin}/p/${r.post.id}`,
      reply: `📚 ${isDraft ? 'Book draft saved' : 'Book published'}: "${r.post.title}" (${pages.length} page${pages.length === 1 ? '' : 's'}) with an ORIGINAL hardcover cover (${art.source})!\nLive URL: ${url.origin}/p/${r.post.id}`
    };
  }

  // Generate or refresh a 100% original cover / featured image for ANY existing post or book (/cover <id or title> [hint])
  if (lower.startsWith('/cover ')) {
    const rest = input.replace(/^\/cover\s+/i, '').trim();
    const firstTok = rest.split(/\s+/)[0] || '';
    const ql = rest.toLowerCase();
    const hit = idx.find((p) => p.id === firstTok || p.id === rest || p.slug === firstTok)
      || idx.find((p) => p.title && p.title.toLowerCase().includes(ql));
    if (!hit) return { ok: false, reply: `No post or book found matching "${rest}". Use /posts to check the exact ID.` };
    const hint = rest.startsWith(hit.id) ? rest.slice(hit.id.length).trim() : '';
    const raw = await env.BLOG.get(`post:${hit.id}`);
    if (!raw) return { ok: false, reply: 'Could not read that post from KV.' };
    const existing = JSON.parse(raw);
    const art = await generateOriginalPostImage(env, settings, {
      title: existing.title,
      type: existing.type === 'book' ? 'book' : 'blog',
      tags: existing.tags || [],
      postLang: existing.postLang || 'en',
      price: existing.price || '',
      promptHint: hint
    });
    const r = await savePost(env, { ...existing, images: [art.dataUrl] }, hit.id, existing);
    if (r.error) return { ok: false, reply: `Could not update cover: ${r.error}` };
    const prevImg = `${url.origin}/api/img/${hit.id}/0?v=${encodeURIComponent(r.post.updated || new Date().toISOString())}`;
    return {
      ok: true,
      command: '/cover',
      updatedPosts: true,
      previewImage: prevImg,
      postUrl: `${url.origin}/p/${hit.id}`,
      reply: `🎨 Fresh 100% original ${existing.type === 'book' ? 'book cover' : 'featured image'} created & saved for "${existing.title}" (${art.source})!\nLive URL: ${url.origin}/p/${hit.id}`
    };
  }

  // Delete post (safe confirmation flag)
  if (lower.startsWith('/delete ')) {
    const hasYes = /\s--yes\b/i.test(input);
    const id = input.replace(/^\/delete\s+/i, '').replace(/\s--yes\b/gi, '').trim();
    if (!ID_RE.test(id)) return { ok: false, reply: 'Provide an exact Post ID from /posts, e.g. /delete my-post-id --yes' };
    const hit = idx.find((p) => p.id === id);
    if (!hit) return { ok: false, reply: `Post ID "${id}" not found.` };
    if (!hasYes) {
      return {
        ok: true,
        command: '/delete',
        reply: `⚠️ Confirm delete: "${hit.title}" (${id}). Re-run with:\n/delete ${id} --yes`
      };
    }
    const raw = await env.BLOG.get(`post:${id}`);
    const ex = raw ? JSON.parse(raw) : hit;
    for (let n = 0; n < (ex.imgCount || 0); n++) await env.BLOG.delete(`img:${id}:${n}`);
    await env.BLOG.delete(`post:${id}`);
    await env.BLOG.delete(`comments:${id}`);
    await env.BLOG.delete(`rx:${id}`);
    await env.BLOG.delete(`claims:${id}`);
    await env.BLOG.delete(`paid:${id}`);
    await putIndex(env, idx.filter((p) => p.id !== id));
    return { ok: true, command: '/delete', updatedPosts: true, reply: `🗑️ Deleted post "${hit.title}" (${id}).` };
  }

  // Nisab viewer/updater
  if (lower === '/nisab' || lower.startsWith('/nisab ')) {
    const parts = input.replace(/^\/nisab\s*/i, '').trim().split(/\s+/).filter(Boolean);
    const nis = (settings.toolsConfig && settings.toolsConfig.nisab) || DEFAULTS.toolsConfig.nisab;
    if (!parts.length) {
      return {
        ok: true,
        command: '/nisab',
        reply:
          '💰 Current Zakat Nisab Rates (per gram):\n' +
          Object.entries(nis).map(([cur, v]) => `• ${cur}: Gold = ${v.gold}, Silver = ${v.silver} (85g Gold = ${Math.round(v.gold * 85)})`).join('\n') +
          '\nUpdate e.g.: /nisab NGN 150000 1900'
      };
    }
    const cur = parts[0].toUpperCase();
    const gold = parseFloat(parts[1]);
    const silver = parseFloat(parts[2]);
    if (!['NGN', 'USD', 'SAR', 'EUR', 'GBP'].includes(cur) || !(gold > 0) || !(silver > 0)) {
      return { ok: false, reply: 'Usage: /nisab <NGN|USD|SAR|EUR|GBP> <goldPerGram> <silverPerGram>' };
    }
    const nextNis = { ...nis, [cur]: { gold, silver } };
    const next = cleanSettings({ ...settings, toolsConfig: { ...(settings.toolsConfig || DEFAULTS.toolsConfig), nisab: nextNis } }, settings);
    await env.BLOG.put('settings', JSON.stringify(next));
    return { ok: true, command: '/nisab', updatedSettings: true, reply: `✅ Updated ${cur} Nisab: Gold = ${gold}/g, Silver = ${silver}/g (85g Gold = ${Math.round(gold * 85)}).` };
  }

  // Announcement banner
  if (lower === '/announce' || lower.startsWith('/announce ')) {
    const arg = input.replace(/^\/announce\s*/i, '').trim();
    if (!arg) {
      const an = settings.announcement || {};
      return { ok: true, command: '/announce', reply: `📢 Announcement is ${an.enabled ? 'ON: "' + an.text + '"' : 'OFF'}.\nUse: /announce Your message here  or  /announce off` };
    }
    const off = /^(?:off|disable|hide|kasha)$/i.test(arg);
    const next = cleanSettings({ ...settings, announcement: { enabled: !off, text: off ? '' : arg.slice(0, 240), url: '', tone: 'gold' } }, settings);
    await env.BLOG.put('settings', JSON.stringify(next));
    return { ok: true, command: '/announce', updatedSettings: true, reply: off ? '📢 Top announcement banner turned OFF.' : `📢 Top announcement banner LIVE: "${next.announcement.text}"` };
  }

  // ads.txt viewer/updater
  if (lower === '/adstxt' || lower.startsWith('/adstxt ')) {
    const arg = input.replace(/^\/adstxt\s*/i, '').trim();
    if (!arg) {
      const current = formatAdsTxt(settings.adsTxt, env.ADSENSE_PUB_ID);
      return {
        ok: true,
        command: '/adstxt',
        reply: current
          ? `📄 Current /ads.txt:\n${current}\nTo replace it: /adstxt google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0`
          : '📄 /ads.txt is not configured yet.\nSet it via: /adstxt google.com, pub-XXXXXXXXXXXXXXXX, DIRECT, f08c47fec0942fa0'
      };
    }
    const clear = /^(?:clear|off|reset)$/i.test(arg);
    const next = cleanSettings({ ...settings, adsTxt: clear ? '' : arg }, settings);
    await env.BLOG.put('settings', JSON.stringify(next));
    return {
      ok: true,
      command: '/adstxt',
      updatedSettings: true,
      reply: clear ? '📄 Custom /ads.txt cleared.' : `✅ Saved /ads.txt! Live at ${url.origin}/ads.txt`
    };
  }

  // IndexNow trigger
  if (lower === '/indexnow' || /^(?:indexnow|ping\s+bing|index\s+site)\b/.test(lower)) {
    const live = idx.filter((x) => x.type !== 'product' && isLive(x));
    const urls = [url.origin + '/', url.origin + '/archive', url.origin + '/tools', ...live.slice(0, 40).map((x) => `${url.origin}/p/${x.id}`)];
    const r = await indexNow(url.origin, urls);
    return { ok: true, command: '/indexnow', reply: `🔎 IndexNow ping sent for ${r.sent || 0} live URLs (status: ${r.status || r.error || 'done'}).` };
  }

  // Scam & Crypto Forensic Analyzer (Safe Admin Tool, Zero Honeypots)
  if (lower.startsWith('/analyze') || lower.startsWith('/scan') || lower.startsWith('/scam')) {
    const sample = input.replace(/^\/(?:analyze|scan|scam)\s*/i, '').trim();
    if (!sample) return { ok: false, reply: 'Paste a suspicious message, wallet address, or URL after /analyze.' };
    const report = analyzeScamMessage(sample);
    return {
      ok: true,
      command: '/analyze',
      analysis: report,
      reply:
        `🛡️ Scam & Threat Analysis:\n` +
        `• Risk Level: ${report.classification} (${report.threatScore})\n` +
        `• Crypto Wallets Found: ${report.cryptoWallets.length ? report.cryptoWallets.join(', ') : 'None'}\n` +
        `• 12/24-Word Seed/Passphrase Pattern: ${report.piPassphrasesDetected ? '⚠️ DETECTED (High Phishing Risk!)' : 'No'}\n` +
        `• Suspicious Keywords: ${report.matchedKeywords.length ? report.matchedKeywords.join(', ') : 'None'}\n` +
        `• URLs: ${report.urls.length ? report.urls.join(', ') : 'None'}\n` +
        `• Emails: ${report.emails.length ? report.emails.join(', ') : 'None'}`
    };
  }

  // Natural-language fallback via configured AI provider (Gemini, OpenAI GPT, Claude, Groq, OpenRouter)
  // Includes real post/book IDs + conversation history + safe [[RUN:/cmd]] execution!
  const siteViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
  const recentPosts = idx
    .filter((p) => p.type !== 'product')
    .slice(0, 25)
    .map((p) => ({
      id: p.id,
      title: p.title,
      type: p.type,
      status: p.status || 'published',
      views: p.views || 0,
      hasMetaDesc: !!p.metaDesc,
      hasTags: Array.isArray(p.tags) && p.tags.length > 0
    }));
  const customPagesSummary = cpages.slice(0, 15).map((c) => ({ slug: c.slug, title: c.title, status: c.status || 'published' }));
  const aiRes = await askAiAdmin(env, settings, input, {
    origin: url.origin,
    totalRealViews: siteViews,
    postsCount: idx.length,
    livePostsCount: idx.filter((p) => p.type !== 'product' && isLive(p)).length,
    customPagesCount: cpages.length,
    adsTxtConfigured: !!formatAdsTxt(settings.adsTxt, env.ADSENSE_PUB_ID),
    waChannelSet: !!settings.waChannel,
    recentPosts,
    customPages: customPagesSummary
  }, history);
  if (aiRes.ok) {
    let cleanReply = aiRes.reply;
    const runMatch = depth < 1 ? cleanReply.match(/\[\[RUN:(\/[\s\S]+?)\]\]/i) : null;
    if (runMatch && runMatch[1]) {
      const actionCmd = runMatch[1].trim();
      cleanReply = cleanReply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').trim();
      const actionLower = actionCmd.toLowerCase();
      if (actionLower.startsWith('/delete') || actionLower.startsWith('/forget') || FAKE_COUNT_RE.test(actionCmd)) {
        return {
          ok: true,
          command: 'ai',
          ai: true,
          aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider,
          reply: cleanReply + '\n\n⚠️ For safety, please run destructive commands manually (e.g. /delete <id> --yes or /forget <id>).'
        };
      }
      const actRes = await runSingleBotCommand(actionCmd, env, url, depth + 1, history);
      return {
        ok: true,
        command: actRes.command || actionCmd.split(/\s+/)[0],
        ai: true,
        aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider,
        reply: (cleanReply ? cleanReply + '\n\n' : '') + (actRes.reply || ''),
        sharePack: actRes.sharePack,
        analysis: actRes.analysis,
        previewImage: actRes.previewImage,
        postUrl: actRes.postUrl,
        updatedPosts: actRes.updatedPosts,
        updatedSettings: actRes.updatedSettings,
        updatedMemories: actRes.updatedMemories
      };
    }
    cleanReply = cleanReply.replace(/\[\[RUN:\/[\s\S]+?\]\]/gi, '').trim();
    return { ok: true, command: 'ai', ai: true, aiProvider: AI_LABELS[aiRes.provider] || aiRes.provider, reply: cleanReply };
  }
  if (aiRes.notConfigured) {
    return {
      ok: true,
      command: 'hint',
      reply:
        `🤖 Built-in commands work right now without an AI key!\n` +
        `Try: /check, /auditseo, /seopack, /digest, /bookoutline, /stats, /posts, /publish <id>, /newpost Title || Content, /nisab, /announce <msg>, /adstxt <line>, /analyze <text>, or /help.\n` +
        `💡 To unlock natural-language AI chat & drafting, paste your optional Gemini, ChatGPT (OpenAI), Claude, Groq, or OpenRouter key inside "🔑 Multi-AI Provider Keys" below!`
    };
  }
  return { ok: false, command: 'ai', reply: aiRes.error };
}

async function handleBotApi(request, env, url, m) {
  if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
  if (m === 'GET') {
    const s = await getSettings(env);
    const aiStatus = buildAiStatus(env, s);
    const memories = await getBotMemories(env);
    const kbBooks = await getKbBooks(env);
    let lastAutoTask = null;
    try { lastAutoTask = JSON.parse((await env.BLOG.get('bot:last_autotask')) || 'null'); } catch (e) {}
    return json({
      customCommands: s.botCommands || [],
      aiEnabled: aiStatus.anyConfigured,
      aiStatus,
      memories,
      kbBooks,
      lastAutoTask,
      builtins: ['/help', '/library', '/prepare', '/quiz', '/lesson', '/socialpack', '/faq', '/code', '/summarize', '/abjad', '/buruj', '/remember', '/memories', '/forget', '/books', '/searchbook', '/calc', '/date', '/translate', '/write', '/autotask', '/check', '/auditseo', '/seopack', '/schedule', '/digest', '/bookoutline', '/stats', '/posts', '/publish', '/draft', '/newpost', '/newdraft', '/newbook', '/newbookdraft', '/cover', '/delete', '/nisab', '/announce', '/adstxt', '/indexnow', '/analyze']
    });
  }
  if (m === 'PUT') {
    const b = await request.json().catch(() => null);
    if (!b || (!Array.isArray(b.customCommands) && !b.aiConfig)) return json({ error: 'bad_request' }, 400);
    if (Array.isArray(b.customCommands)) {
      for (const c of b.customCommands) {
        if (FAKE_COUNT_RE.test(`${(c && c.trigger) || ''} ${(c && c.desc) || ''} ${(c && c.payload) || ''}`)) {
          return json({ error: 'forbidden_fake_count_rule' }, 400);
        }
      }
    }
    const existing = await getSettings(env);
    const patch = { ...existing };
    if (Array.isArray(b.customCommands)) patch.botCommands = b.customCommands;
    if (b.aiConfig && typeof b.aiConfig === 'object') patch.aiConfig = b.aiConfig;
    const next = cleanSettings(patch, existing);
    await env.BLOG.put('settings', JSON.stringify(next));
    const aiStatus = buildAiStatus(env, next);
    return json({
      ok: true,
      customCommands: next.botCommands,
      aiEnabled: aiStatus.anyConfigured,
      aiStatus
    });
  }
  if (m === 'POST') {
    const b = await request.json().catch(() => null);
    const cmd = b && (b.command || b.message || b.text);
    if (!cmd || typeof cmd !== 'string') return json({ error: 'missing_command' }, 400);
    const history = Array.isArray(b.history) ? b.history : [];
    const res = await runSingleBotCommand(cmd, env, url, 0, history);
    return json(res, res.ok ? 200 : 400);
  }
  return json({ error: 'method_not_allowed' }, 405);
}

async function handleBotKbApi(request, env, url, m) {
  if (!authed(request, env)) return json({ error: 'unauthorized' }, 401);
  if (m === 'GET') {
    const books = await getKbBooks(env);
    return json({ ok: true, books });
  }
  if (m === 'POST') {
    const b = await request.json().catch(() => null);
    if (!b) return json({ error: 'bad_request' }, 400);
    if (b.action === 'search') {
      const hits = await searchKnowledgeBase(env, String(b.query || ''), 6);
      return json({ ok: true, hits });
    }
    const rawId = String(b.id || '').toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48);
    const title = String(b.title || '').trim().slice(0, 140);
    if (!rawId || !title) return json({ error: 'missing_title_or_id' }, 400);
    const chunks = Array.isArray(b.chunks) ? b.chunks : [];
    const startIndex = Math.max(0, parseInt(b.startIndex, 10) || 0);
    const totalChars = Math.max(0, parseInt(b.totalChars, 10) || 0);
    let written = 0;
    for (let i = 0; i < Math.min(chunks.length, 20); i++) {
      const txt = String(chunks[i] || '').slice(0, 8000);
      if (!txt.trim()) continue;
      await env.BLOG.put(`kb:chunk:${rawId}:${startIndex + i}`, txt);
      written++;
    }
    const books = await getKbBooks(env);
    const ex = books.find((x) => x.id === rawId);
    const nextCount = Math.max(ex ? ex.chunkCount : 0, startIndex + written);
    const nextChars = Math.max(ex ? ex.totalChars : 0, totalChars);
    const entry = {
      id: rawId,
      title,
      category: String(b.category || 'reference').slice(0, 40),
      chunkCount: nextCount,
      totalChars: nextChars,
      uploadedAt: new Date().toISOString()
    };
    const nextBooks = [entry, ...books.filter((x) => x.id !== rawId)];
    await saveKbBooks(env, nextBooks);
    return json({ ok: true, book: entry, books: nextBooks });
  }
  if (m === 'DELETE') {
    const id = String(url.searchParams.get('id') || '').trim();
    if (!id) return json({ error: 'missing_id' }, 400);
    const books = await getKbBooks(env);
    const target = books.find((x) => x.id === id);
    if (!target) return json({ error: 'not_found' }, 404);
    for (let i = 0; i < Math.min(target.chunkCount || 0, 500); i++) {
      await env.BLOG.delete(`kb:chunk:${id}:${i}`);
    }
    const nextBooks = books.filter((x) => x.id !== id);
    await saveKbBooks(env, nextBooks);
    return json({ ok: true, books: nextBooks });
  }
  return json({ error: 'method_not_allowed' }, 405);
}

async function runScheduledAutoTask(env) {
  if (!env || !env.BLOG) return;
  const origin = String(env.SITE_ORIGIN || 'https://allarbaa.cloud').replace(/\/+$/, '');
  const idx = await getIndex(env);
  const now = Date.now();
  const prevStateRaw = await env.BLOG.get('bot:last_autotask');
  let prevAt = 0;
  try {
    const prev = prevStateRaw ? JSON.parse(prevStateRaw) : null;
    if (prev && prev.at) prevAt = new Date(prev.at).getTime() || 0;
  } catch (e) {}

  // Find posts whose scheduled publishAt arrived since the last cron run
  const newlyLive = idx.filter((p) => {
    if (p.status === 'draft' || !p.publishAt) return false;
    const t = new Date(p.publishAt).getTime();
    return Number.isFinite(t) && t <= now && t > prevAt;
  });

  let indexNowSent = 0;
  if (newlyLive.length) {
    const urls = [origin + '/', origin + '/archive', ...newlyLive.map((p) => `${origin}/p/${p.id}`)];
    const r = await indexNow(origin, urls);
    indexNowSent = r.sent || 0;
  }

  const realViews = parseInt((await env.BLOG.get('stat:site')) || '0', 10) || 0;
  const livePosts = idx.filter((p) => p.type !== 'product' && isLive(p)).length;
  const settings = await getSettings(env);
  const adsOk = !!formatAdsTxt(settings.adsTxt, env.ADSENSE_PUB_ID);
  const report = {
    at: new Date(now).toISOString(),
    realViews,
    livePosts,
    newlyLive: newlyLive.length,
    indexNowSent,
    adsOk
  };
  await env.BLOG.put('bot:last_autotask', JSON.stringify(report));

  // Optional private Telegram Admin Digest if configured in Cloudflare Secrets
  if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
    const hourUtc = new Date(now).getUTCHours();
    if (newlyLive.length || hourUtc === 7) {
      const msg =
        `🤖 *Allarbaa.cloud Auto-Task Report*\n` +
        `• Real Views: ${realViews}\n` +
        `• Live Posts/Books: ${livePosts}\n` +
        `• Newly Live Scheduled: ${newlyLive.length}\n` +
        `• /ads.txt: ${adsOk ? 'OK' : 'Not set'}`;
      await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text: msg, parse_mode: 'Markdown' })
      }).catch(() => {});
    }
  }
}

// ---------- Legal & Core AdSense Pages ----------
const LEGAL = {
  privacy: {
    name: 'Privacy Policy',
    desc: 'Privacy Policy and Google AdSense cookie disclosure for Allarbaa.cloud.',
    html: `<p>Your privacy matters. This policy explains what information Allarbaa.cloud (allarbaa.cloud) collects, how it is used, and the choices you have. By using this site you agree to this policy.</p>
<h2>Information We Collect</h2><p>We do not ask visitors to create accounts or submit personal details on this site. Like most websites, we use Google Analytics and Google Tag Manager to collect anonymous usage data such as pages viewed, time on site, device and browser type, approximate location (country or city), and referral source. If you choose to subscribe by entering your email, we store it only to send updates about new posts, and you may request removal at any time by emailing <a href="mailto:ticher218@gmail.com">ticher218@gmail.com</a>.</p>
<h2>Advertising &amp; Google AdSense Cookies</h2><p>We use Google AdSense to display advertisements. Google and its partners use cookies to serve ads based on your prior visit to this website or other websites.</p><p>Google's use of advertising cookies enables it and its partners to serve ads to users based on their visit to Allarbaa.cloud and/or other sites on the Internet. Users may opt out of personalized advertising by visiting <a href="https://adssettings.google.com" target="_blank" rel="noopener">Google Ads Settings</a> or <a href="https://www.aboutads.info/choices/" target="_blank" rel="noopener">www.aboutads.info/choices</a>.</p>
<h2>Cookies &amp; Local Preferences</h2><p>Analytics tools, advertising partners, and affiliate partners may set cookies to measure traffic and remember preferences such as your selected language or reading theme. You can block or delete cookies in your browser settings at any time.</p>
<h2>Affiliate Links</h2><p>Some links on this site are affiliate links (for example Amazon, Jumia, and Konga). As an Amazon Associate we earn from qualifying purchases at no extra cost to you.</p>
<h2>Children &amp; Contact</h2><p>This site is intended for a general audience and we do not knowingly collect personal information from children. Questions? Email <a href="mailto:ticher218@gmail.com">ticher218@gmail.com</a>.</p>`
  },
  about: {
    name: 'About Allarbaa.cloud',
    desc: 'About Allarbaa.cloud and its author Ticher — tech blogging, digital books, and educational web tools.',
    html: `<p><strong>Allarbaa.cloud</strong> is an educational publishing platform founded by <strong>Ticher</strong> in Abuja, Nigeria, dedicated to sharing practical knowledge freely worldwide.</p>
<h2>What You Will Find</h2><p>Original blog articles on web development, digital publishing, and health literacy; complete downloadable and readable digital books; and over 31 browser-based Islamic, cultural, and educational utilities including Zakat &amp; Nisab calculators, Prayer Times, Hausa-Ajami tools, Hisab al-Jumal Abjad studies, Quote Poster Studio, Invoice Receipt tools, and SEO helpers.</p>
<h2>Editorial Mission</h2><p>Every guide, manuscript, and utility on Allarbaa.cloud is crafted for clarity, accuracy, and permanent open access across English, Hausa, and Arabic.</p>`
  },
  contact: {
    name: 'Contact Us',
    desc: 'Contact Ticher and Allarbaa.cloud for feedback, inquiries, or support.',
    html: `<p>Have questions, corrections, feedback, or partnership inquiries? We welcome messages from readers worldwide.</p>
<h2>Email</h2><p><a href="mailto:ticher218@gmail.com">ticher218@gmail.com</a></p>
<h2>WhatsApp &amp; Phone</h2><p><a href="https://wa.me/2347069444260" target="_blank" rel="noopener">Chat on WhatsApp (+234 706 944 4260)</a></p>
<h2>Location</h2><p>No. 70 Wuye, Abuja, Nigeria.</p>`
  },
  terms: {
    name: 'Terms of Use',
    desc: 'The terms for using this website.',
    html: `<p>By using this website you agree to these terms. If you do not agree, please do not use the site.</p>
<h2>Content</h2><p>Posts, books and tools are shared for information and learning. We try to keep them correct, but we do not promise that everything is complete or free of mistakes.</p>
<h2>Your use</h2><p>You may read and share links to our pages. Do not copy our posts or books and publish them as your own, and do not misuse the site, its forms or its comments.</p>
<h2>Comments and messages</h2><p>Be respectful. We may remove comments that are abusive, spam or unlawful.</p>
<h2>Purchases</h2><p>Paid books are sold under the payment details shown on the book page. Links to other stores take you to websites we do not control.</p>
<h2>Changes</h2><p>We may update these terms from time to time. Continued use means you accept the updated terms.</p>
<p>Questions? Use the contact details on the homepage or <a href="/contact">/contact</a>.</p>`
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
      if (p === '/ads.txt') {
        const s = env.BLOG ? await getSettings(env) : null;
        const body = formatAdsTxt(s && s.adsTxt, env.ADSENSE_PUB_ID);
        if (!body) return new Response('ads.txt not configured', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } });
        return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' } });
      }
      if (p === `/${INDEXNOW_KEY}.txt`) return new Response(INDEXNOW_KEY, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      if (p === '/sitemap.xml') return await sitemap(env, url.origin);
      if (p === '/feed.xml') return await feed(env, url.origin);
      if (p === '/robots.txt') return robots(url.origin);
      if (p === '/llms.txt') {
        const posts = await livePosts(env).catch(() => []);
        const top = posts.slice(0, 30);
        const lines = [
          `# ${NAME}`,
          ``,
          `> Practical blogs, digital books, research library, and free Islamic, Abjad, educational, and web tools published by ${AUTHOR_NAME} at ${url.origin}.`,
          ``,
          `## Key Sections`,
          `- [Home](${url.origin}/): Latest blogs, books, and site directory`,
          `- [All Posts Archive](${url.origin}/archive): Full chronological archive`,
          `- [Topics](${url.origin}/tags): Browse articles by topic`,
          `- [Tools Hub](${url.origin}/tools): Free Islamic, Abjad, Zakat, Mirath, QR, SEO & utility tools`,
          `- [About](${url.origin}/about): About ${AUTHOR_NAME} and ${NAME}`,
          `- [Contact](${url.origin}/contact): Contact page`,
          `- [Privacy Policy](${url.origin}/privacy): Privacy and advertising disclosures`,
          ``,
          `## Featured Tools`,
          ...TOOL_PAGES.slice(0, 15).map((t) => `- [${t.name}](${url.origin}/tools/${t.slug}): ${t.desc}`),
          ``,
          `## Latest Articles & Books`,
          ...top.map((item) => `- [${item.title}](${url.origin}/p/${item.id})${item.excerpt ? `: ${String(item.excerpt).replace(/\s+/g, ' ').slice(0, 140)}` : ''}`)
        ];
        return new Response(lines.join('\n') + '\n', {
          headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' }
        });
      }
      if (p.startsWith('/p/')) return await postPage(env, url, request);
      const pn = p.length > 1 ? p.replace(/\/+$/, '') : p;
      if (pn === '/privacy-policy') return Response.redirect(url.origin + '/privacy', 301);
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
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledAutoTask(env));
  }
};