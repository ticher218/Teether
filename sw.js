/* Allarbaa.cloud — Safe static-asset cache */
const CACHE = 'allarbaa-static-v19';
const OLD_CACHES = ['teesher-v1', 'allarbaa-static-v2', 'allarbaa-static-v3', 'allarbaa-static-v4', 'allarbaa-static-v5', 'allarbaa-static-v6', 'allarbaa-static-v7', 'allarbaa-static-v8', 'allarbaa-static-v9', 'allarbaa-static-v10', 'allarbaa-static-v11', 'allarbaa-static-v12', 'allarbaa-static-v13', 'allarbaa-static-v14', 'allarbaa-static-v15', 'allarbaa-static-v16', 'allarbaa-static-v17', 'allarbaa-static-v18'];

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => OLD_CACHES.includes(key))
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;

  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never cache API data, blog pages, custom web pages, tool HTML documents, ads.txt, legal pages, or navigation documents.
  if (
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/p/') ||
    url.pathname.startsWith('/page/') ||
    url.pathname.startsWith('/pages/') ||
    url.pathname === '/archive' ||
    url.pathname === '/tags' ||
    url.pathname.startsWith('/tag/') ||
    url.pathname === '/store' ||
    url.pathname === '/tools' ||
    url.pathname === '/tools.html' ||
    url.pathname.startsWith('/tools/') ||
    url.pathname === '/ads.txt' ||
    url.pathname === '/privacy' ||
    url.pathname === '/about' ||
    url.pathname === '/contact' ||
    request.mode === 'navigate' ||
    url.pathname === '/' ||
    url.pathname === '/index.html' ||
    url.pathname === '/sitemap.xml' ||
    url.pathname === '/feed.xml' ||
    url.pathname === '/robots.txt'
  ) {
    return;
  }

  // Cache static assets only.
  if (!/\.(css|js|png|jpe?g|webp|gif|svg|ico|woff2?)$/i.test(url.pathname)) {
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        if (cached) return cached;
        return Response.error();
      })
  );
});
