import type { Queryable } from '../db.js';

/** audit_log: BEZ danych zdrowotnych (żadnych odczytów glikemii, sekretów, ustawień terapii). */
export async function audit(
  q: Queryable,
  at: Date,
  e: { actorType: 'system' | 'customer' | 'admin' | 'provider'; actorId?: string | null; action: string; entityType?: string; entityId?: string; meta?: Record<string, unknown> },
): Promise<void> {
  await q.query(
    'INSERT INTO audit_log(at, actor_type, actor_id, action, entity_type, entity_id, meta) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [at, e.actorType, e.actorId ?? null, e.action, e.entityType ?? null, e.entityId ?? null, JSON.stringify(e.meta ?? {})],
  );
}
