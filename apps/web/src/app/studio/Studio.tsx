'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { openOwnerHandoff } from './owner-handoff';
import { CreatorSetup } from './CreatorSetup';
import { ParcelRelease } from './ParcelRelease';
import { request, StudioError } from './request';
import { handoffRecovery } from '../../lib/studio-errors';
import styles from './studio.module.css';

type Status = {
  projectType?: string;
  job: { jobId: string; state: string; manifestDigest: string; currentSubmissionId: string };
  signedManifest: { manifest: { brief: string; base: { revisionId: string } } };
  source: Record<string, string>;
  inventory: { files: { path: string; digest: string }[] };
  inventoryDigest: string;
  draftRevision: number;
  parentSubmissionId?: string;
  signedReceipt?: { receipt: { receiptId: string; fileCount: number } };
  validation?: { status: string; artifactDigest?: string; diagnostics?: { message: string }[] };
};
type Pin = { id: string; revisionId: string; digest: string };
type ProjectType = { id: string; label: string; pins: { template: Pin; validationProfile: Pin } };
type Parcel = {
  propertyName: string; blklot?: string; jobIds: string[];
  projects?: { jobId: string; projectType: string; label: string }[];
  projectTypes?: ProjectType[];
};

function selectedJob(parcel: Parcel) {
  const id = new URLSearchParams(window.location.hash.slice(1)).get('project');
  return id && parcel.jobIds.includes(id) ? id : parcel.jobIds[0];
}

const messages: Record<string, string> = {
  not_found: 'Connect your Multyverz property to start a private Studio project.',
  studio_disabled: 'Studio is currently closed.',
  stale_file: 'This file has changed in another session. Refresh to load the saved version.',
  stale_submission: 'The project changed. Refresh and review the saved files before submitting.',
  entitlement_revoked: 'Multyverz could not confirm current access to this property. Open the parcel to check your linked account.',
  authority_denied: 'Multyverz could not validate the saved property connection. Reconnect to check current access.',
  host_sign_in_required: 'Sign in to Multyverz again, then choose Create with Forge from the parcel.',
  attestation_required: 'Open the parcel, accept the current Multyverz pilot notice, then choose Create with Forge again.',
  not_invited: 'This Multyverz account needs an invitation to the staging pilot. Open the parcel with an invited account or contact the pilot organizer.',
  banned: 'Multyverz has restricted this account’s pilot access. Contact the pilot organizer.',
  integration_unavailable: 'Studio could not reach the property service. Try again in a moment.',
  handoff_unusable: 'This connection can no longer be used. Reconnect to request a fresh invitation.',
  already_linked: 'This property identity is already connected to another Forge account.',
  handoff_used: 'This invitation has already been used. Reconnect to request another.',
  handoff_expired: 'The invitation expired. Reconnect to request another.',
  source_limit: 'This file exceeds the text submission limit.',
  preview_pending: 'The preview is still being prepared.',
  preview_unavailable: 'The host could not open the preview. You can try again.',
  unsupported_project_type: 'This project type is unavailable. Refresh to see the available types.',
  project_profile_changed: 'The starter changed. Refresh and review your project type before creating it.',
};
const states: Record<string, string> = {
  drafting: 'Draft', submitted: 'Submitted · waiting for validation', validating: 'Validating',
  validation_rejected: 'Changes needed', validation_unavailable: 'Validation unavailable',
  preview_requested: 'Validation passed',
};

export function Studio({ login, handoff, parcelUrl, connectorOrigin }: { connectorOrigin?: string | null; login: string; handoff: boolean; parcelUrl: string | null }) {
  const [connect, setConnect] = useState(handoff);
  const [parcel, setParcel] = useState<Parcel | null>(null);
  const [item, setItem] = useState<Status | null>(null);
  const [path, setPath] = useState('src/main.js');
  const [text, setText] = useState('');
  const [brief, setBrief] = useState('');
  const [typeId, setTypeId] = useState('');
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState<ReturnType<typeof handoffRecovery>>(null);
  const [waitingForOwner, setWaitingForOwner] = useState(false);
  const stopHandoff = useRef<(() => void) | null>(null);

  const pendingEdit = useRef<{ payload: string; key: string } | null>(null);

  useEffect(() => () => stopHandoff.current?.(), []);

  function openProperty() {
    if (!selectedUrl || stopHandoff.current) return;
    setError(''); setWaitingForOwner(true);
    stopHandoff.current = openOwnerHandoff(selectedUrl, message => {
      stopHandoff.current = null; setWaitingForOwner(false); setError(message);
    }, () => window.location.replace('/studio'));
  }

  const receive = useCallback((data: Status, prefer = 'src/main.js') => {
    const selected = prefer in data.source ? prefer : Object.keys(data.source)[0] ?? prefer;
    setItem(data); setPath(selected); setText(data.source[selected] ?? ''); setCreating(false);
  }, []);
  const report = useCallback((reason: unknown) => {
    const action = reason instanceof StudioError
      ? (reason.code === 'not_found' ? 'connect' : handoffRecovery(reason.code)) : null;
    setRecovery(action);
    if (action) setConnect(false);
    if (reason instanceof StudioError && [401, 403, 404].includes(reason.status)) {
      setItem(null); setParcel(null); setText('');
    }
    setError(reason instanceof StudioError && messages[reason.code]
      || 'Studio could not complete this request. Check the connection and try again.');
  }, []);
  async function refresh(preferred?: string) {
    const p = await request<Parcel>('jobs');
    const id = preferred ?? selectedJob(p);
    const next = id ? await request<Status>('jobs/' + id) : null;
    setParcel(p);
    if (next) receive(next, path);
    else { setItem(null); setText(''); }
  }
  function rememberJob(id: string) {
    window.history.replaceState(window.history.state, '', '#project=' + encodeURIComponent(id));
  }
  useEffect(() => {
    if (handoff) return;
    let active = true;
    void (async () => {
      try {
        const p = await request<Parcel>('jobs');
        const id = selectedJob(p);
        const data = id ? await request<Status>('jobs/' + id) : null;
        if (active) { setParcel(p); if (data) receive(data); }
      } catch (reason) { if (active) report(reason); }
    })();
    return () => { active = false; };
  }, [handoff, receive, report]);

  async function run(action: () => Promise<void>) {
    setBusy(true); setError(''); setRecovery(null);
    try { await action(); } catch (reason) { report(reason); } finally { setBusy(false); }
  }
  const base = 'jobs/' + item?.job.jobId;
  const dirty = !!item && text !== item.source[path];
  const currentJob = item?.job.jobId;
  useEffect(() => {
    if (connect || busy || dirty || creating || !parcel) return;
    let pending: AbortController | undefined;
    const followProjectLink = () => {
      pending?.abort();
      const id = selectedJob(parcel);
      if (!id || id === currentJob) return;
      const attempt = new AbortController();
      pending = attempt;
      void request<Status>('jobs/' + id, 'GET', undefined, attempt.signal).then(data => {
        if (attempt.signal.aborted) return;
        setError(''); setRecovery(null); receive(data);
      }).catch(reason => {
        if (!attempt.signal.aborted) report(reason);
      });
    };
    followProjectLink();
    window.addEventListener('hashchange', followProjectLink);
    return () => {
      pending?.abort();
      window.removeEventListener('hashchange', followProjectLink);
    };
  }, [busy, connect, creating, currentJob, dirty, parcel, receive, report]);

  const selectedUrl = parcelUrl && parcel?.blklot ? new URL('/?forgeParcel=' + encodeURIComponent(parcel.blklot), parcelUrl).href : parcelUrl;
  const choices = parcel?.projectTypes;
  const choice = choices?.find(entry => entry.id === typeId) ?? choices?.[0];
  const showForm = !item || creating;
  return <main className={styles.studio}>
    <header><h1>Private Creator Studio</h1>{parcel && <p>{parcel.propertyName}</p>}</header>
    {error && <p role="alert">{error}</p>}
    {recovery === 'parcel' && parcelUrl && <a href={selectedUrl ?? undefined} referrerPolicy="no-referrer">Open {parcel?.propertyName ?? "84 Meadowbrook Dr"} in Multyverz</a>}
    {recovery === 'connect' && parcelUrl && <section>
      {waitingForOwner && <p role="status">Finish the ownership check in the Multyverz window. You’ll return here to confirm the connection.</p>}
      <button disabled={busy || waitingForOwner} onClick={openProperty}>Connect {parcel?.propertyName ?? "84 Meadowbrook Dr"}</button>
      {waitingForOwner && <button onClick={() => {
        stopHandoff.current?.(); stopHandoff.current = null; setWaitingForOwner(false);
      }}>Cancel</button>}
    </section>}
    {!connect && parcel?.projects && (parcel.projects.length > 1 ||
      (parcel.projects.length > 0 && !!choices?.length)) && <>
      <label htmlFor="project">Private project</label>
      <select id="project" value={showForm ? '' : item.job.jobId} disabled={busy || dirty}
        onChange={event => {
          const id = event.target.value;
          if (!id) { setCreating(true); return; }
          void run(async () => { receive(await request<Status>('jobs/' + id)); rememberJob(id); });
        }}>
        {parcel.projects.map(p => <option key={p.jobId} value={p.jobId}>{p.label}</option>)}
        {!!choices?.length && <option value="">New private project</option>}
      </select>
    </>}
    {connect ? <section><h2>Connect your property</h2><p>Link the parcel selected in Multyverz to your Forge account, {login}.</p>
      <button disabled={busy} onClick={() => void run(async () => {
        await request('connect', 'POST'); setConnect(false); await refresh();
      })}>Connect this property</button></section>
      : showForm && parcel && (choice || !choices) ? <form onSubmit={event => { event.preventDefault(); void run(async () => {
        const selection = choice ? { projectType: choice.id, expectedPins: choice.pins } : {};
        const { jobId } = await request<{ jobId: string }>('jobs', 'POST', { brief, ...selection });
        await refresh(jobId); rememberJob(jobId); setBrief(''); setTypeId('');
      }); }}>
        {choices && <><label htmlFor="project-type">Project type</label>
          <select id="project-type" value={choice?.id} disabled={busy} onChange={e => setTypeId(e.target.value)}>
            {choices.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select></>}
        <label htmlFor="brief">What should your project do?</label>
        <textarea id="brief" required maxLength={4000} value={brief} onChange={e => setBrief(e.target.value)} />
        <button disabled={busy || !brief.trim()}>Create private project</button></form>
      : showForm && parcel && <p>No project types are available for this property right now.</p>}
    {item && !creating && <section><h2>{item.signedManifest.manifest.brief}</h2>
      <p role="status">{states[item.job.state] ?? item.job.state}</p>
      {connectorOrigin && <CreatorSetup key={item.job.currentSubmissionId} origin={connectorOrigin} job={item.job.jobId}
        name={item.projectType === 'signal-run' ? 'Forge Studio Signal Run' : undefined}
        submission={item.job.currentSubmissionId} login={login} draft={item.job.state === 'drafting' || item.job.state === 'validation_rejected'} />}
      {item.job.state === 'drafting' && <>
        <label htmlFor="file">Project file</label><select id="file" value={path} disabled={busy || dirty} onChange={e => {
          setPath(e.target.value); setText(item.source[e.target.value] ?? '');
        }}>{Object.keys(item.source).map(p => <option key={p}>{p}</option>)}</select>
        <label htmlFor="source">Source text</label><textarea className={styles.source} id="source" spellCheck={false}
          value={text} onChange={e => setText(e.target.value)} />
        <button disabled={busy || !dirty} onClick={() => void run(async () => {
          const expectedDigest = item.inventory.files.find(f => f.path === path)?.digest ?? null;
          const payload = JSON.stringify([base, item.job.currentSubmissionId, path, text, expectedDigest]);
          if (pendingEdit.current?.payload !== payload) {
            pendingEdit.current = { payload, key: crypto.randomUUID() };
          }
          await request(base + '/file', 'PUT', { path, text, expectedDigest, idempotencyKey: pendingEdit.current.key });
          await refresh();
          pendingEdit.current = null;
        })}>Save file</button>
        <button disabled={busy || dirty} onClick={() => void run(async () => {
          await request(base + '/finalize', 'POST', {
            type: 'forge.creator.finalize.v1', schemaVersion: '1.0', jobId: item.job.jobId,
            submissionId: item.job.currentSubmissionId, manifestDigest: item.job.manifestDigest,
            expectedBaseRevisionId: item.signedManifest.manifest.base.revisionId,
            expectedDraftRevision: item.draftRevision, expectedInventoryDigest: item.inventoryDigest,
            idempotencyKey: crypto.randomUUID(),
          }); await refresh();
        })}>Submit for validation</button>
      </>}
      {item.signedReceipt && <details><summary>Submission receipt</summary><p><code>{item.signedReceipt.receipt.receiptId}</code> · {item.signedReceipt.receipt.fileCount} files</p></details>}
      {item.validation?.diagnostics?.map((d, i) => <p key={i}>{d.message}</p>)}
      {item.job.state === 'preview_requested' && item.validation?.artifactDigest && <ParcelRelease
        propertyName={parcel?.propertyName}
        noun={item.projectType?.startsWith('mp-') || item.projectType === 'signal-run' || item.projectType === 'browser-game' ? 'game' : 'greeting'}
        key={item.job.currentSubmissionId} jobId={item.job.jobId} submissionId={item.job.currentSubmissionId}
        artifact={item.validation.artifactDigest} onError={report} />}
      {(item.job.state === 'validation_rejected' || item.job.state === 'preview_requested') && <button disabled={busy} onClick={() => void run(async () => {
        await request(base + '/revise', 'POST', { parentSubmissionId: item.job.currentSubmissionId });
        await refresh();
      })}>{item.job.state === 'validation_rejected' ? 'Revise source' : 'Create an update'}</button>}
      {item.job.state === 'drafting' && item.parentSubmissionId && parcelUrl && <a href={selectedUrl ?? undefined} referrerPolicy="no-referrer">View {parcel?.propertyName ?? "84 Meadowbrook Dr"} in Multyverz</a>}
    </section>}
    {!connect && !recovery && <button disabled={busy} onClick={() => {
      if (!dirty || window.confirm('Discard your unsaved edit and reload the saved project?')) void run(refresh);
    }}>{dirty ? 'Discard edit and refresh' : 'Refresh project'}</button>}
  </main>;
}
