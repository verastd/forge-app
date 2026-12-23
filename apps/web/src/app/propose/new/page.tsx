/**
 * /propose/new: the new-proposal form (`NewProposalForm`). Open signed out: a
 * visitor writes the proposal first, and the form keeps it on this device
 * through the sign-in that sends it. `?about=<subject>` starts a suggestion
 * about something that already exists ("Suggest a change" on an app's tile).
 *
 * The form reads the query (`useSearchParams`), so it renders inside a
 * Suspense boundary, with the same loading line it shows while it gets ready.
 */

import { Suspense } from 'react';

import { NewProposalForm } from './NewProposalForm';

export default function NewProposalPage() {
  return (
    <Suspense
      fallback={
        <main className="page stack-lg">
          <div className="card stack" aria-busy="true">
            <p className="loading-line">
              <span className="spinner" aria-hidden="true" />
              Getting the form ready…
            </p>
          </div>
        </main>
      }
    >
      <NewProposalForm />
    </Suspense>
  );
}
