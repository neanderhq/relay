import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  // Build sandboxes may expose far more host CPUs than their allocated resources.
  experimental: { cpus: 4 },
  outputFileTracingRoot: process.cwd(),
  serverExternalPackages: ["@aws-sdk/client-scheduler"],
};
export default config;
