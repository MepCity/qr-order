// /api/v1 is forwarded to QR_API_ORIGIN by src/proxy.ts at request time, not by `rewrites`:
// rewrites are frozen into the build output and would ignore the origin given to `next start`.
export default {
  distDir: process.env.QR_NEXT_DIST_DIR || '.next',
  transpilePackages: ['@qr/guest-theme'],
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
