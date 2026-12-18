/* ABN PWA Service Worker — Driver offline shell + Web Push notifications */
const CACHE = "abn-driver-v1";
const PRECACHE = ["/icon-192.png", "/icon-512.png", "/icon.svg"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .catch(() => {}),
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k.startsWith("abn-driver-") && k !== CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "CLEAR_PORTAL_CACHE") {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.delete("/portal")).catch(() => {}));
  }
});

function offlineFallback() {
  const html = `<!doctype html>
<html lang="en" class="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="theme-color" content="#09090B" />
  <title>ABN Driver · Offline</title>
  <style>
    body{margin:0;min-height:100vh;display:grid;place-items:center;padding:20px;background:#09090B;color:#F4F4F5;font-family:system-ui,-apple-system,sans-serif}
    .card{max-width:380px;width:100%;background:#111114;border:1px solid #27272A;border-radius:10px;padding:20px}
    h1{font-size:18px;margin:0 0 8px}
    p{font-size:14px;color:#A1A1AA;line-height:1.5;margin:0 0 16px}
    button{width:100%;min-height:48px;border-radius:8px;border:0;background:#F4F4F5;color:#09090B;font-size:15px;font-weight:600;cursor:pointer}
  </style>
</head>
<body>
  <div class="card">
    <h1>No signal right now</h1>
    <p>Open ABN Driver once while online so your current load stays saved on this phone when signal drops.</p>
    <button onclick="location.reload()">Try again</button>
  </div>
</body>
</html>`;
  return new Response(html, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function fetchWithTimeout(req, ms) {
  const ctrl = new AbortController();
  const id = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(req, { signal: ctrl.signal });
  } finally {
    clearTimeout(id);
  }
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Never intercept API routes or non-portal office pages.
  if (url.pathname.startsWith("/api/")) return;

  if (req.mode === "navigate" && (url.pathname === "/portal" || url.pathname === "/portal/")) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const res = await fetchWithTimeout(req, 4000);
          if (res.ok && res.type === "basic" && !res.redirected) {
            await cache.put("/portal", res.clone());
          } else if (res.redirected) {
            await cache.delete("/portal");
          }
          return res;
        } catch {
          const cached = await cache.match("/portal");
          return cached || offlineFallback();
        }
      })(),
    );
    return;
  }

  // Cache static Next.js bundles and PWA icons so the cached /portal shell hydrates offline.
  if (url.pathname.startsWith("/_next/static/") || PRECACHE.includes(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const cached = await cache.match(req);
        const net = fetch(req)
          .then((res) => {
            if (res.ok && res.type === "basic") {
              void cache.put(req, res.clone());
            }
            return res;
          })
          .catch(() => null);
        return cached || (await net) || Response.error();
      })(),
    );
  }
});

self.addEventListener("push", (event) => {
  let payload = { title: "ABN", body: "New alert or dispatch update.", link: "/notifications" };
  try {
    if (event.data) {
      const parsed = event.data.json();
      payload = { ...payload, ...parsed };
    }
  } catch {
    if (event.data) payload.body = event.data.text();
  }
  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      data: { link: payload.link || "/notifications" },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = (event.notification.data && event.notification.data.link) || "/notifications";
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((clients) => {
      for (const client of clients) {
        if ("focus" in client) {
          client.navigate(target);
          return client.focus();
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(target);
    }),
  );
});
