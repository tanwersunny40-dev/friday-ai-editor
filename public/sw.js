
const CACHE_NAME = "friday-editor-3-7-2";

const APP_FILES = [
  "./",
  "./index.html"
];

self.addEventListener("install", (event) => {
  event.waitUntil(Promise.all([
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_FILES)),
    self.skipWaiting()
  ]));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => {
      // Keep caches owned by Transformers.js and other app features. Older
      // Friday shell caches are safe to remove; deleting every origin cache
      // here also erased downloaded AI model files and broke offline reuse.
      return Promise.all(
        keys
          .filter((key) => key.startsWith("friday-editor-") && key !== CACHE_NAME)
          .map((key) => caches.delete(key))
      );
    }),
    self.clients.claim()
  ]));
});

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return;

  const url = new URL(event.request.url);

  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();

          // Keep the service worker alive until the response is actually cached.
          // Without waitUntil(), Android may terminate the worker after replying,
          // leaving a resource unexpectedly unavailable during the next offline load.
          event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy))
          );
        }

        return response;
      })
      .catch(async () => {
        const cached = await caches.match(event.request);
        if (cached) return cached;

        // Only use the app shell for page navigations. Returning index.html
        // for a missing JS/WASM/CSS file causes misleading MIME/worker errors.
        if (event.request.mode === "navigate") {
          const shell = await caches.match("./index.html");
          if (shell) return shell;
        }
        return new Response("Friday resource is unavailable offline.", {
          status: 503,
          headers: { "Content-Type": "text/plain; charset=utf-8" }
        });
      })
  );
});
