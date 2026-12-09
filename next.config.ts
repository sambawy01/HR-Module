import type { NextConfig } from "next";

const uploadMb = Number(process.env.MAX_UPLOAD_MB ?? 10);

const config: NextConfig = {
  // The Docker image runs the self-contained server; Vercel ignores this.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  experimental: {
    // Documents and selfies are posted through server actions; leave room for the form fields.
    serverActions: { bodySizeLimit: `${uploadMb + 1}mb` },
  },
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Frame-Options", value: "DENY" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "same-origin" },
        // The staff app needs the camera and location on this site only.
        { key: "Permissions-Policy", value: "camera=(self), geolocation=(self), microphone=()" },
        { key: "Strict-Transport-Security", value: "max-age=31536000" },
      ],
    }];
  },
};

export default config;
