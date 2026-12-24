export function openOwnerHandoff(parcelUrl: string, onError: (message: string) => void, onReceived: () => void): (() => void) | null {
  const url = new URL(parcelUrl);
  const lot = url.searchParams.get('forgeParcel');
  const action = lot && lot !== '7247028' ? 'Connect Parcel ' + lot : 'Connect 84 Meadowbrook Dr';
  url.searchParams.set('forgeConnect', '1');
  const popup = window.open(url.href, '_blank', 'popup,width=660,height=800');
  if (!popup) {
    onError('Allow pop-ups for Studio, then choose ' + action + ' again.');
    return null;
  }
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
  const controller = new AbortController();
  let ready = false;
  let receiving = false;
  let done = false;
  const deadline = window.setTimeout(() => fail('The connection timed out. Choose ' + action + ' to try again.'), 5 * 60_000);
  const closedCheck = window.setInterval(() => {
    if (!receiving && popup.closed) fail('The property window closed or sign-in interrupted the connection. If Vercel asked you to sign in, finish in that window. Then return here and choose ' + action + ' again.');
  }, 500);

  function stop() {
    done = true;
    controller.abort();
    window.clearTimeout(deadline);
    window.clearInterval(closedCheck);
    window.removeEventListener('message', receive);
  }
  function fail(message: string) {
    if (done) return;
    stop();
    onError(message);
  }
  async function receive(event: MessageEvent) {
    if (done || receiving || event.origin !== url.origin || event.source !== popup) return;
    const data = event.data;
    if (!data || data.version !== 1) return;
    if (data.type === 'forge.host.ready') {
      ready = true;
      popup!.postMessage({ type: 'forge.studio.ready', version: 1, nonce }, url.origin);
      return;
    }
    if (!ready || data.type !== 'forge.host.handoff' || data.nonce !== nonce
      || typeof data.code !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(data.code)) return;
    receiving = true;
    const timeout = window.setTimeout(() => fail('Studio could not save the connection. Choose ' + action + ' to try again.'), 15_000);
    try {
      const response = await fetch('/studio/handoff', {
        method: 'POST', credentials: 'same-origin', mode: 'same-origin', redirect: 'error', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', 'x-forge-studio-handoff': '1' },
        body: JSON.stringify({ code: data.code }), signal: controller.signal,
      });
      if (done) return;
      if (response.status !== 204) {
        fail(response.status === 401 ? 'Your Studio sign-in expired. Reload this page to sign in again.'
          : 'Studio could not save the connection. Choose ' + action + ' to try again.');
        return;
      }
      popup!.postMessage({ type: 'forge.studio.received', version: 1, nonce }, url.origin);
      stop();
      onReceived();
    } catch {
      fail('Studio could not save the connection. Choose ' + action + ' to try again.');
    } finally {
      window.clearTimeout(timeout);
    }
  }
  window.addEventListener('message', receive);
  return stop;
}
