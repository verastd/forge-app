import { usableApiBase } from './auth/api-url';

export function pilotParcelUrl(): string | null {
  const host = usableApiBase(process.env.FORGE_STUDIO_HOST_ORIGIN ?? '');
  if (!host || host !== new URL(host).origin) return null;
  return `${host}/?forgeParcel=7247028`;
}

export function handoffCookie() {
  const secure = process.env.NODE_ENV === 'production';
  return {
    name: secure ? '__Host-forge-studio-handoff' : 'forge-studio-handoff',
    options: { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', maxAge: 300 },
  };
}
