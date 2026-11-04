import type { Kysely, Transaction } from 'kysely';
import type { AuditAction, DB } from '../db/types';

export interface AuditEntry {
  buildingId: string;
  userId: string | null;
  entityType: string;
  entityId: string;
  action: AuditAction;
  oldValues?: unknown;
  newValues?: unknown;
  reason?: string | null;
}

/**
 * Writes an audit log row. Must be called with the same transaction as the change it describes,
 * so the change and its audit row are committed (or rolled back) together.
 */
export async function writeAudit(db: Kysely<DB> | Transaction<DB>, entry: AuditEntry): Promise<void> {
  await db
    .insertInto('audit_logs')
    .values({
      building_id: entry.buildingId,
      user_id: entry.userId,
      entity_type: entry.entityType,
      entity_id: entry.entityId,
      action: entry.action,
      old_values: entry.oldValues === undefined ? null : JSON.stringify(entry.oldValues),
      new_values: entry.newValues === undefined ? null : JSON.stringify(entry.newValues),
      reason: entry.reason ?? null,
    })
    .execute();
}

/** Returns only the keys whose values changed, as { old, new } snapshots. */
export function diff<T extends Record<string, unknown>>(
  before: T,
  after: Partial<T>,
): { old: Partial<T>; new: Partial<T> } | null {
  const oldValues: Partial<T> = {};
  const newValues: Partial<T> = {};
  for (const key of Object.keys(after) as (keyof T)[]) {
    if (after[key] === undefined) continue;
    if (before[key] !== after[key]) {
      oldValues[key] = before[key];
      newValues[key] = after[key];
    }
  }
  return Object.keys(newValues).length ? { old: oldValues, new: newValues } : null;
}
