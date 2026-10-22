import { defineConfig } from "vite";
import { adminProxy } from "./dev-proxy";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { "/api": adminProxy("http://127.0.0.1:3001") },
  },
});
