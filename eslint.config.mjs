import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Generated Prisma clients (business automation)
    "src/generated/**",
    "portal/.next/**",
    "portal/next-env.d.ts",
  ]),
  // Business portal (plan §19.1): must never reach WA-AKG's database, auth or WhatsApp layer
  {
    files: ["portal/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [
          { group: ["@/lib/prisma", "@/lib/auth", "@/lib/api-auth", "@/lib/session-access"], message: "The portal must not use WA-AKG's database or auth." },
          { group: ["@/modules/whatsapp/*", "@/modules/business/router", "@/modules/business/provisioning", "@/modules/business/editing", "@/modules/business/session-mode"], message: "The portal has no WhatsApp connection or admin powers: send through sendViaWaAkg()." },
          { group: ["@/app/*", "@/components/dashboard/*", "@/components/chat/*", "@/components/providers"], message: "WA-AKG pages and providers are not part of the portal." },
          { group: ["@prisma/client"], message: "The portal uses the business clients only." },
        ],
      }],
    },
  },
]);

export default eslintConfig;
