export default {
  root: new URL("../open/apps/web/", import.meta.url).pathname,
  build: { outDir: new URL("../.local/shop-web/", import.meta.url).pathname, emptyOutDir: true, chunkSizeWarningLimit: 1600 },
  preview: {
    host: "127.0.0.1",
    port: 5197,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:3197", ws: true } },
  },
};
