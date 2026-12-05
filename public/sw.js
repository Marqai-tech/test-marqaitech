// No-op service worker (sandbox): registration succeeds, nothing cached.
self.addEventListener("install", () => self.skipWaiting());
