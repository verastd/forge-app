'use client';

import { useEffect, useState } from 'react';
import type { ConnectedAgentList } from '@forge/shared';
import { CopyUrl } from '../connect/CopyUrl';
import { creatorPrompt } from '../../lib/creator-connection';

export function CreatorSetup({ origin, job, submission, login, draft }: {
  origin: string; job: string; submission: string; login: string; draft: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [agents, setAgents] = useState<ConnectedAgentList | null>(null);
  const [failed, setFailed] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [message, setMessage] = useState('');
  const endpoint = '/bff/studio/claude/' + job;
  const prompt = creatorPrompt(job, submission);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setFailed(false);
    void fetch(endpoint, { cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error();
      const result = await response.json() as ConnectedAgentList;
      if (!controller.signal.aborted) setAgents(result);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [endpoint, open, refresh]);
  return <section><button aria-expanded={open} onClick={() => setOpen(!open)}>
    {draft ? 'Set up Claude for this draft' : 'Manage Claude access'}</button>
    {open && <>
      {draft && <><p>In Claude’s connector settings, add a custom connector with this URL. Choose Connect and review the permissions in Studio as <strong>{login}</strong>.</p>
        <CopyUrl url={origin + '/creator/' + job + '/mcp'} />
        <a href="https://claude.ai/settings/connectors" target="_blank" rel="noreferrer">Open Claude connectors</a>
        <label htmlFor="claude-prompt">Paste this into your Claude chat, then describe your change.</label>
        <textarea id="claude-prompt" readOnly value={prompt} />
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(prompt); setMessage('Prompt copied.'); }
          catch { setMessage('Select the prompt and copy it manually.'); }
        }}>Copy job prompt</button></>}
      <p role="status">{message}</p>
      <h3>Connections for this job</h3>
      {failed ? <p role="alert">Studio could not check access.</p> : agents?.agents.length === 0 ? <p>No connected agents.</p> : null}
      {agents?.agents.map(agent => <p key={agent.id}>{agent.clientName} · {agent.scopes?.join(', ')} <button onClick={async () => {
        try {
          const response = await fetch(endpoint + '?grant=' + encodeURIComponent(agent.id), { method: 'DELETE' });
          if (!response.ok) throw new Error();
          setAgents(await response.json() as ConnectedAgentList);
          setMessage('Disconnected. Future calls with this grant are denied.');
        } catch { setMessage('Studio could not disconnect this grant. Check access and try again.'); }
      }}>Disconnect</button></p>)}
      <button onClick={() => setRefresh(n => n + 1)}>Check connections</button>
    </>}
  </section>;
}
