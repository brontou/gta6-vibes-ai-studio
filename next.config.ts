import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  output: "standalone",
  turbopack: {
    // server runs from the watchdog-safe copy at /home/z/build-run
    // (start-server.sh rsyncs this project there; node_modules live at /home/z)
    root: "/home/z/build-run",
  },
  /* config options here */
  typescript: {
    ignoreBuildErrors: true,
  },
  reactStrictMode: false,
};

export default nextConfig;
