/** @type {import('next').NextConfig} */
export default {
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer", "pg"],
  // Lets parallel local dev servers use separate build dirs (NEXT_DIST_DIR=.next-a). Unset in production.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  async rewrites() {
    // The landing page is the static design in public/landing.html; the live overview moved to /overview.
    return { beforeFiles: [{ source: "/", destination: "/landing.html" }], afterFiles: [], fallback: [] };
  },
};
