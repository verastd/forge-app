export function handoffCookie() {
  const secure = process.env.NODE_ENV === 'production';
  return {
    name: secure ? '__Host-forge-studio-handoff' : 'forge-studio-handoff',
    options: { httpOnly: true, secure, sameSite: 'lax' as const, path: '/', maxAge: 300 },
  };
}
