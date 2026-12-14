import { ORDER_BODY_LIMIT_BYTES } from '@qr/domain';
import { guestPollMs } from './src/poll-config.mjs';
import { proxyTrust } from './src/proxy-config.mjs';

// /api/v1 is forwarded to QR_API_ORIGIN by src/proxy.ts at request time, not by `rewrites`:
// rewrites are frozen into the build output and would ignore the origin given to `next start`.
// The proxy trust settings are read the same way; checking them here makes `next start` fail at
// once on an inconsistent pair instead of serving with weaker rate limits.
proxyTrust(process.env);
// The lab's shorter guest poll (QR_GUEST_POLL_MS) refuses to start outside local mode.
guestPollMs(process.env);

export default {
  distDir: process.env.QR_NEXT_DIST_DIR || '.next',
  transpilePackages: ['@qr/guest-theme'],
  poweredByHeader: false,
  devIndicators: false,
  experimental: {
    // Request bodies Next buffers for src/proxy.ts, which answers 413 for anything over the API's
    // limit; must stay PROXY_BODY_BUFFER_BYTES there (checked in proxy.test.ts).
    proxyClientMaxBodySize: 2 * ORDER_BODY_LIMIT_BYTES + 1,
  },
  async headers() {
    return [
      {
        // Content-Security-Policy is set per request in src/proxy.ts because it carries a nonce.
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
          {
            key: 'Permissions-Policy',
            value:
              'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), hid=(), magnetometer=(), gyroscope=(), accelerometer=(), browsing-topics=()',
          },
        ],
      },
    ];
  },
};
