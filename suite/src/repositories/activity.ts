/**
 * Local activity history. Entries hold module, action, entity ID and outcome
 * only: never names, values or other client data. This is a convenience log,
 * not a tamper-proof audit trail.
 */
import { nowIso, uuid } from '../lib/encoding';
import type { ActivityRow, ArgesDb } from './db';

export const ACTIVITY_LIMIT = 5000;

export async function logActivity(
  db: ArgesDb,
  module: string,
  action: string,
  entityId: string,
  outcome: ActivityRow['outcome'] = 'ok',
): Promise<void> {
  await db.activity.add({ id: uuid(), module, action, entityId, outcome, timestamp: nowIso() });
  const count = await db.activity.count();
  if (count > ACTIVITY_LIMIT) {
    const excess = await db.activity.orderBy('timestamp').limit(count - ACTIVITY_LIMIT).primaryKeys();
    await db.activity.bulkDelete(excess);
  }
}

export async function recentActivity(db: ArgesDb, limit = 20): Promise<ActivityRow[]> {
  return db.activity.orderBy('timestamp').reverse().limit(limit).toArray();
}
