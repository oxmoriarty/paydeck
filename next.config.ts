import type { NextConfig } from "next";

// The Content Security Policy carries a per request nonce, so it is set in src/proxy.ts.
const nextConfig: NextConfig = {
  poweredByHeader: false,
  // The receipt image and PDF read the bundled Inter font files from disk, so they must be part of the traced output.
  outputFileTracingIncludes: {
    "/receipt/[reference]/image": ["./src/assets/fonts/**"],
    "/receipt/[reference]/pdf": ["./src/assets/fonts/**"],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=()" },
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
        ],
      },
    ];
  },
};

export default nextConfig;
