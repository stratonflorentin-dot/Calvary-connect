import type { NextConfig } from 'next';
import bundleAnalyzer from '@next/bundle-analyzer';

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: false,
  },
  // pdfjs-dist legacy build is loaded dynamically inside the notebook file
  // upload route — keep it external so webpack doesn't try to bundle its
  // Node canvas/worker shims.
  serverExternalPackages: ['pdfjs-dist'],
  // Debug console.log calls stay in development but are stripped from
  // production bundles; warnings and errors are kept for diagnosing issues.
  compiler: {
    removeConsole: process.env.NODE_ENV === 'production' ? { exclude: ['error', 'warn'] } : false,
  },
  eslint: {
    ignoreDuringBuilds: false,
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'placehold.co',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'images.unsplash.com',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: 'picsum.photos',
        port: '',
        pathname: '/**',
      },
      {
        protocol: 'https',
        hostname: '*.supabase.co',
        port: '',
        pathname: '/**',
      },
    ],
    formats: ['image/webp', 'image/avif'],
  },
  experimental: {
    scrollRestoration: true,
    serverActions: {
      // File uploads (avatars, chat attachments, POD photos, insurance docs)
      // go through server actions; the 1 MB default rejects real photos.
      bodySizeLimit: '10mb',
    },
  },
  // FAT32 volumes make Node's readlink return EISDIR for regular files,
  // which crashes webpack's symlink resolution. Skip it — no symlinks here.
  // Also exclude puppeteer from bundling (server-only, bundles Chromium binaries).
  webpack: (config, { isServer }) => {
    config.resolve.symlinks = false;
    if (isServer) {
      config.externals = [...(config.externals ?? []), 'puppeteer', 'puppeteer-core'];
    }
    return config;
  },
  // Public website (public/site). On the marketing domain it is the home page;
  // on any host it is also reachable at /site. Staff keep using "/" on the app
  // host. Keep this host list in step with isWebsiteHost() in middleware.ts.
  // The old "Premium Fleet Command Center" page was removed; send any
  // saved links or bookmarks to the real dashboard.
  async redirects() {
    return [{ source: '/premium-dashboard', destination: '/dashboard', permanent: false }];
  },
  async rewrites() {
    return {
      beforeFiles: [
        { source: '/', has: [{ type: 'host', value: '(www\\.)?calvary\\.co\\.tz' }], destination: '/site/index.html' },
        { source: '/site', destination: '/site/index.html' },
      ],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    // Security headers (CSP, HSTS, X-Frame-Options, etc.) are set exclusively
    // in src/middleware.ts. They used to be duplicated here with slightly
    // different directives, which drifted out of sync — see project history.
    // Do not re-add them here; edit middleware.ts instead.
    return [
      {
        // Website photos and videos rarely change; let browsers and the CDN keep them.
        source: '/site/assets/:path*',
        headers: [{ key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=86400' }],
      },
      {
        source: '/manifest.json',
        headers: [
          {
            key: 'Access-Control-Allow-Origin',
            value: '*',
          },
          {
            key: 'Cache-Control',
            value: 'public, max-age=0, must-revalidate',
          },
        ],
      },
    ];
  },
};

const withBundleAnalyzer = bundleAnalyzer({ enabled: process.env.ANALYZE === 'true' });
export default withBundleAnalyzer(nextConfig);
