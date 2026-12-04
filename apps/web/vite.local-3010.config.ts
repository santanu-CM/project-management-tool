import { mergeConfig } from "vite";
import base from "./vite.config";

export default mergeConfig(base, {
  server: {
    proxy: {
      "/api": { target: "http://127.0.0.1:3010", changeOrigin: true },
    },
  },
});
