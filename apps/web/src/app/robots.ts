import type { MetadataRoute } from 'next';

/**
 * /robots.txt: the public pages may be indexed; the APIs, sign-in and account
 * pages, which are no use to a search engine, are left out.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/api/', '/bff/', '/auth/', '/oauth/', '/me', '/signin'] },
  };
}
