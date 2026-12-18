/** @type {import('next').NextConfig} */
export default {
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer", "pg"],
  // Lets parallel local dev servers use separate build dirs (NEXT_DIST_DIR=.next-a). Unset in production.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async headers() {
    return [
      {
        source: "/tutorial/:path*",
        headers: [
          { key: "Cache-Control", value: "public, max-age=31536000, immutable" },
        ],
      },
    ];
  },
};
