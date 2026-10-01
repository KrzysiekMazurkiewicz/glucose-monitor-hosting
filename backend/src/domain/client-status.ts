import type { SubStatus } from './state-machine.js';

/** Stany widoczne dla klienta (uzgodnione z UI). Żadna akcja klienta nie prowadzi wprost do `deleted`. */
export type ClientStatus = 'pending' | 'active' | 'past_due' | 'suspended' | 'deleted';

export function toClientStatus(s: SubStatus): ClientStatus {
  switch (s) {
    case 'pending_payment':
    case 'provisioning':
    case 'failed': // UI widzi „w toku”; szczegóły w polu provisioning.failed
      return 'pending';
    case 'active':
      return 'active';
    case 'past_due':
      return 'past_due';
    case 'suspended':
    case 'scheduled_deletion': // klient widzi „zawieszone” + dataRetainedUntil + deletionScheduled
      return 'suspended';
    case 'deleted':
      return 'deleted';
  }
}

export function blikModeFor(billingMode: 'recurring' | 'manual_renewal'): 'recurring' | 'manual_renewal' {
  return billingMode;
}

export type SuspensionReason = 'payment' | 'admin';

/**
 * Powód zawieszenia widoczny dla klienta – tylko gdy status klienta = suspended (także scheduled_deletion), w pozostałych stanach null.
 * 'admin' = ręczne zawieszenie (suspended_by_admin): płatność nie odblokuje konta. Wszystko inne = 'payment'.
 */
export function suspensionReasonOf(s: { status: SubStatus; suspended_by_admin: boolean }): SuspensionReason | null {
  if (toClientStatus(s.status) !== 'suspended') return null;
  return s.suspended_by_admin ? 'admin' : 'payment';
}
