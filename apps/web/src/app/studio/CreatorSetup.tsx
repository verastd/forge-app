'use client';

import { useEffect, useState } from 'react';
import { ConnectedAgentSchema } from '@forge/shared';
import { claudeChatUrl, claudeConnectors, claudeConnectUrl } from '../../lib/creator-connection';

const grantSchema = ConnectedAgentSchema.pick({ id: true, scopes: true, clientName: true, redirectHost: true });
type Grant = ReturnType<typeof grantSchema.parse>;

export function CreatorSetup({ origin, job, submission, login, draft, name }: {
  origin: string; job: string; submission: string; login: string; draft: boolean; name?: string;
}) {
  const [agents, setAgents] = useState<Grant[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState('');
  const [disconnecting, setDisconnecting] = useState<string | null>(null);
  const endpoint = '/bff/studio/claude/' + job;

  useEffect(() => {
    let pending: AbortController;
    function check() {
      pending?.abort();
      const controller = new AbortController();
      pending = controller;
      void (async () => {
        try {
          const response = await fetch(endpoint, { cache: 'no-store', signal: controller.signal });
          if (!response.ok) throw new Error();
          const grants = grantSchema.array().parse((await response.json()).agents);
          if (!controller.signal.aborted) {
            setAgents(grants);
            setFailed(false);
          }
        } catch {
          if (!controller.signal.aborted) {
            setAgents(null);
            setFailed(true);
          }
        }
      })();
    }
    function onVisible() {
      if (document.visibilityState === 'visible') check();
    }
    check();
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      pending.abort();
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [endpoint, refresh]);

  async function disconnect(grant: string) {
    setDisconnecting(grant);
    setMessage('');
    try {
      const response = await fetch(endpoint + '?grant=' + encodeURIComponent(grant), { method: 'DELETE' });
      if (!response.ok) throw new Error();
      const remaining = grantSchema.array().parse((await response.json()).agents);
      setAgents(remaining);
      setFailed(false);
      setMessage('Disconnected.');
    } catch {
      setMessage('Studio could not confirm the disconnect. Check the connection and try again.');
    } finally {
      setDisconnecting(null);
      setRefresh(n => n + 1);
    }
  }

  const connected = agents?.some(agent => agent.redirectHost === 'claude.ai'
    && agent.scopes?.includes('forge.creator.read')
    && agent.scopes.includes('forge.creator.submit'));

  return <section aria-label="Claude connection">
    {failed ? <p role="alert">Studio could not check Claude access.</p>
      : agents === null ? <p role="status">Checking Claude access…</p>
      : connected ? <>
        <a href={claudeChatUrl(job, submission, draft, name)} target="_blank" rel="noreferrer">Open in Claude</a>
        <p>{draft ? 'Send the opening message, then describe your change.' : 'Review this submission in Claude or ask for a private update.'}</p>
      </> : <>
        <a href={claudeConnectUrl(origin, job, name)} target="_blank" rel="noreferrer">Connect to Claude</a>
        <p>Approve access as <strong>{login}</strong>, then return here to open the project in Claude.</p>
        <p>Already added this project to Claude? <a href={claudeConnectors} target="_blank" rel="noreferrer">Reconnect in Claude</a> and choose Connect on its connector.</p>
      </>}
    {message && <p role="status">{message}</p>}
    {(failed || (agents !== null && !connected)) && <button onClick={() => setRefresh(n => n + 1)}>Check connections</button>}
    {!!agents?.length && <details><summary>Manage Claude access</summary>
      {agents.map(agent => <p key={agent.id}>{agent.clientName} · {agent.scopes?.join(', ')} <button
        disabled={disconnecting !== null} onClick={() => void disconnect(agent.id)}>Disconnect</button></p>)}
    </details>}
  </section>;
}
