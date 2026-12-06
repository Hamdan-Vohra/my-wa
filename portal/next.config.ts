import type { NextConfig } from "next";
import path from "path";

/*
 * Business portal for owners and staff (docs/BUSINESS_AUTOMATION_PLAN.md §19).
 * Separate app and container; shares node_modules and src/modules/business with WA-AKG.
 */
const nextConfig: NextConfig = {
    poweredByHeader: false,
    serverExternalPackages: ["bcryptjs"],
    turbopack: { root: path.resolve(__dirname, "..") },
    async headers() {
        return [{
            source: "/:path*",
            headers: [
                { key: "X-Frame-Options", value: "DENY" },
                { key: "X-Content-Type-Options", value: "nosniff" },
                { key: "Referrer-Policy", value: "same-origin" },
            ],
        }];
    },
};

export default nextConfig;
