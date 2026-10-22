export default {
  root: new URL("../open/apps/web/", import.meta.url).pathname,
  build: { outDir: new URL("../.local/creations-web/", import.meta.url).pathname, emptyOutDir: true, chunkSizeWarningLimit: 1600 },
  preview: {
    host: "127.0.0.1",
    port: 5196,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:3196", ws: true } },
  },
};
