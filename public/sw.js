/* Hand-written worker. Build stamps change whenever the shell or worker changes. */
const CACHE = "chessleaf-shell-" + "__BUILD_VERSION__";
const SHELL_ASSETS = "__SHELL_ASSETS__";
const SHELL = "/index.html";

async function checkedFetch(request) {
  const response = await fetch(request);
  if (!response.ok) throw new Error("Library unavailable");
  return response;
}

async function saveShell(cache, response) {
  const html = await response.clone().text();
  const assets = [
    ...html.matchAll(/(?:src|href)=["'](\/assets\/[^"']+)["']/g),
  ].map((match) => match[1]);
  const graph = html.match(/name="chessleaf-shell" content="([^"]+)"/);
  if (graph) assets.push(...JSON.parse(decodeURIComponent(graph[1])));
  // Promote HTML only after its new hashed entry files are available. Old workers
  // can therefore serve a rebuild safely, even before the new worker activates.
  await Promise.all(
    assets.map(async (url) => {
      if (!(await cache.match(url))) {
        await cache.put(
          url,
          await checkedFetch(new Request(url, { cache: "no-cache" })),
        );
      }
    }),
  );
  await cache.put(SHELL, response.clone());
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      await cache.addAll(SHELL_ASSETS);
      await saveShell(
        cache,
        await checkedFetch(new Request(SHELL, { cache: "no-cache" })),
      );
      // Updates wait for existing readers to close; never interrupt a study session.
    })(),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      await Promise.all(
        (await caches.keys())
          .filter((name) => name.startsWith("chessleaf-") && name !== CACHE)
          .map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // This guard precedes ALL caching, including worker/WASM detection.
  if (
    url.origin !== self.location.origin ||
    url.pathname === "/login" ||
    url.pathname === "/logout" ||
    url.pathname === "/accounts" ||
    url.pathname.startsWith("/accounts/") ||
    url.pathname === "/api" ||
    url.pathname.startsWith("/api/") ||
    request.method !== "GET"
  )
    return;

  if (request.mode === "navigate") {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        try {
          const response = await checkedFetch(
            new Request(SHELL, {
              cache: "no-cache",
              signal: AbortSignal.timeout(5000),
            }),
          );
          await saveShell(cache, response);
          return response;
        } catch {
          const saved = await cache.match(SHELL);
          if (saved) return saved;
          return new Response(
            "Chessleaf can't reach your library. Please reconnect and retry.",
            {
              status: 503,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            },
          );
        }
      })(),
    );
    return;
  }

  // Engine binaries and workers are cached only after the reader requests them.
  if (
    url.pathname.startsWith("/assets/") ||
    url.pathname.endsWith(".wasm") ||
    request.destination === "worker" ||
    request.destination === "sharedworker" ||
    (url.pathname.startsWith("/engine/") && /\.(?:m?js)$/.test(url.pathname)) ||
    /(?:worker|\.worker)[^/]*\.m?js$/.test(url.pathname) ||
    SHELL_ASSETS.includes(url.pathname)
  ) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE);
        const saved = await cache.match(request);
        if (saved) return saved;
        const response = await checkedFetch(request);
        await cache.put(request, response.clone());
        return response;
      })(),
    );
  }
});
