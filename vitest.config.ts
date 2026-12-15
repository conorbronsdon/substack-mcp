import { defineConfig } from "vitest/config";

// Root suite only (`npm test`). The Cloudflare suite has its own config (cloud/vitest.config.ts).
export default defineConfig({
  test: {
    include: ["src/__tests__/**/*.test.ts"],
    // Refuse unstubbed non-loopback fetches so a handler change can't quietly add a live request.
    setupFiles: ["src/__tests__/setup/offline-fetch.ts"],
  },
});
