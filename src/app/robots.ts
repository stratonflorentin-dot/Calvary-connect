import type { MetadataRoute } from "next";

// Search engines may index the public website (served at "/" on calvary.co.tz,
// and at /site and /track on any host). Every staff screen stays out of results.
const SITE = process.env.WEBSITE_URL ?? "https://calvary.co.tz";

const STAFF_PREFIXES = [
  "/api/", "/dashboard", "/trips", "/fleet", "/finance", "/inventory", "/maintenance", "/drivers",
  "/reports", "/admin", "/hr", "/sales", "/contracts", "/operations", "/dispatch", "/accountant",
  "/map", "/ai-insights", "/company-ai", "/website", "/bookings", "/customers", "/quotations",
  "/shipments", "/chat", "/email", "/expenses", "/income", "/fuel", "/users", "/audit", "/settings",
  "/notifications", "/profile", "/driver", "/mechanic", "/management", "/q/", "/proof", "/premium-dashboard",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/$", "/site", "/track"], disallow: STAFF_PREFIXES }],
    sitemap: `${SITE}/sitemap.xml`,
    host: SITE,
  };
}
