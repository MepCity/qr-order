export default {
  transpilePackages: ['@qr/guest-theme'],
  poweredByHeader: false,
  devIndicators: false,
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: 'http://127.0.0.1:3180/v1/:path*' }];
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          {
            key: 'Content-Security-Policy',
            value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'; form-action 'self'",
          },
        ],
      },
    ];
  },
};
