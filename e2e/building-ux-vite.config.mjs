export default {
  root: new URL("../open/apps/web/", import.meta.url).pathname,
  cacheDir: new URL("../.local/building-ux-vite-cache", import.meta.url)
    .pathname,
  optimizeDeps: {
    include: [
      "three/examples/jsm/loaders/GLTFLoader.js",
      "react-dom/client",
      "react-router",
      "@react-three/fiber",
      "@react-three/drei",
      "lucide-react",
      "qrcode",
      "pdfjs-dist",
    ],
  },
  server: {
    host: "127.0.0.1",
    port: 5199,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:3134", ws: true } },
  },
};
