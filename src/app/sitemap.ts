import type { MetadataRoute } from "next";

const SITE = process.env.WEBSITE_URL ?? "https://calvary.co.tz";

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    { url: `${SITE}/`, lastModified: now, changeFrequency: "weekly", priority: 1 },
    { url: `${SITE}/site/privacy.html`, lastModified: now, changeFrequency: "yearly", priority: 0.2 },
  ];
}
