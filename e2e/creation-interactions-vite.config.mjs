export default {
  root: new URL("../open/apps/web/", import.meta.url).pathname,
  cacheDir: new URL("../.local/creation-interactions-vite-cache", import.meta.url)
    .pathname,
  optimizeDeps: {
    include: [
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
    port: 5195,
    strictPort: true,
    proxy: { "/api": { target: "http://127.0.0.1:3195", ws: true } },
  },
};
