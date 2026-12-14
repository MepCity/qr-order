import { PHASE_PRODUCTION_BUILD } from 'next/constants.js';
import { checkPanelConfig } from './src/proxy-config.mjs';

// /api/admin/* is forwarded to QR_API_ORIGIN by src/app/api/admin/[...path]/route.ts at request
// time, not by rewrites, so one build serves whatever origins it starts with. The origins and the
// proxy trust pair are therefore checked when the server starts (not while building), so
// `next start` fails fast on a missing or malformed setting instead of using loopback defaults.
export default function panelConfig(phase) {
  if (phase !== PHASE_PRODUCTION_BUILD) checkPanelConfig(process.env);
  return config;
}

const config = {
  distDir: process.env.QR_NEXT_DIST_DIR || '.next',
  poweredByHeader: false,
  devIndicators: false,
  async headers() {
    return [
      {
        // Content-Security-Policy is set per request in src/proxy.ts because it carries a nonce.
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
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
