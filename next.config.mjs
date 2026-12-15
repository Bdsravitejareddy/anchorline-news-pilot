/** @type {import('next').NextConfig} */
export default {
  serverExternalPackages: ["imapflow", "mailparser", "nodemailer", "pg"],
  // Lets parallel local dev servers use separate build dirs (NEXT_DIST_DIR=.next-a). Unset in production.
  distDir: process.env.NEXT_DIST_DIR || ".next",
};
