import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openOwnerHandoff } from './owner-handoff';

const origin = 'https://host.example';
const parcel = origin + '/?forgeParcel=7247028';
const grant = 'x'.repeat(43);

describe('Studio property window', () => {
  const popup = { postMessage: vi.fn(), closed: false };
  const open = vi.fn();
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  const store = vi.fn();
  const error = vi.fn();
  const complete = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers(); vi.clearAllMocks();
    popup.closed = false; open.mockReturnValue(popup);
    store.mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', store);
    vi.stubGlobal('window', { open, addEventListener, removeEventListener, setTimeout, clearTimeout, setInterval, clearInterval });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  function start() {
    openOwnerHandoff(parcel, error, complete);
    const listen = addEventListener.mock.calls[0]![1] as (event: object) => Promise<void>;
    return (type: string, data: object = {}, sender: object = {}) => listen({
      origin, source: popup, ...sender, data: { type, version: 1, ...data },
    });
  }

  it('only accepts the current owner window, exact origin and a challenge it issued, once', async () => {
    const send = start();
    expect(open.mock.calls[0]?.[0]).toBe(parcel + '&forgeConnect=1');
    await send('forge.host.ready', {}, { origin: 'https://elsewhere.example' });
    await send('forge.host.ready', {}, { source: {} });
    await send('forge.host.handoff', { code: grant });
    expect(popup.postMessage).not.toHaveBeenCalled();
    expect(store).not.toHaveBeenCalled();
    await send('forge.host.ready');
    const nonce = popup.postMessage.mock.calls[0]![0].nonce as string;
    expect(nonce).toMatch(/^[a-f0-9]{32}$/);
    expect(popup.postMessage).toHaveBeenCalledWith({ type: 'forge.studio.ready', version: 1, nonce }, origin);
    await send('forge.host.handoff', { nonce: 'wrong', code: grant });
    await send('forge.host.handoff', { nonce, code: 'bad' });
    await send('forge.host.handoff', { nonce, code: grant }, { source: {} });
    expect(store).not.toHaveBeenCalled();
    await Promise.all([send('forge.host.handoff', { nonce, code: grant }), send('forge.host.handoff', { nonce, code: grant })]);
    expect(store).toHaveBeenCalledTimes(1);
    expect(store).toHaveBeenCalledWith('/studio/handoff', expect.objectContaining({
      method: 'POST', mode: 'same-origin', body: JSON.stringify({ code: grant }),
    }));
    expect(popup.postMessage).toHaveBeenCalledWith({ type: 'forge.studio.received', version: 1, nonce }, origin);
    expect(removeEventListener).toHaveBeenCalledOnce();
    expect(complete).toHaveBeenCalledOnce();
  });

  it('recovers when the popup is blocked, severed or silent', () => {
    open.mockReturnValueOnce(null);
    expect(openOwnerHandoff(parcel, error, complete)).toBeNull();
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('Allow pop-ups'));
    start(); popup.closed = true; vi.advanceTimersByTime(500);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('window closed'));
    popup.closed = false; start(); vi.advanceTimersByTime(300_000);
    expect(error).toHaveBeenLastCalledWith(expect.stringContaining('timed out'));
    expect(store).not.toHaveBeenCalled();
  });

  it('withholds the acknowledgment when Studio cannot store the grant', async () => {
    store.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const send = start(); await send('forge.host.ready');
    const { nonce } = popup.postMessage.mock.calls[0]![0];
    await send('forge.host.handoff', { nonce, code: grant });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('sign-in expired'));
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
    expect(complete).not.toHaveBeenCalled();
  });
});
