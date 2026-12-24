export function handoffRecovery(error: unknown): 'connect' | 'parcel' | 'stop' | null {
  switch (error) {
    case 'authority_denied':
    case 'handoff_expired':
    case 'handoff_used':
    case 'handoff_unusable': return 'connect';
    case 'attestation_required':
    case 'not_invited':
    case 'host_sign_in_required':
    case 'entitlement_revoked': return 'parcel';
    case 'already_linked':
    case 'banned': return 'stop';
    default: return null;
  }
}
