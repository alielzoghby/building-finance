import { Hono } from 'hono';
import { adminOnly, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { today } from '../treasury/ledger';
import * as backup from './service';

/** ADMIN only: the backup contains every record of the building (including password hashes). */
export const backupRoutes = new Hono<AppEnv>()
  .use('*', requireAuth, adminOnly)
  .get('/', async (c) => c.json(await backup.getBackupStatus(c.var.db, c.var.config.autoBackupEnabled)))
  .get('/download', async (c) => {
    const text = await backup.createBackup(c.var.db);
    await backup.recordBackup(c.var.db, 'MANUAL', new TextEncoder().encode(text).length, null, c.var.user.id);
    return c.body(text, 200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="building-finance-backup-${today()}.json"`,
      'Cache-Control': 'no-store',
    });
  });
