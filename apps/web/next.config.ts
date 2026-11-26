import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@mengine/contracts', '@mengine/domain-rules'],
  eslint: {
    // Root `pnpm lint` is the lint gate. Next's build linter does not see the
    // flat-config Next plugin and is deprecated in favor of the ESLint CLI.
    ignoreDuringBuilds: true,
  },
  async rewrites() {
    const apiTarget = process.env.API_INTERNAL_URL || 'http://127.0.0.1:4000';
    return [
      {
        source: '/api/:path*',
        destination: `${apiTarget}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
