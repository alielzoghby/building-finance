import { Hono } from 'hono';
import { AnnualReportQuerySchema, MessageSettingsSchema, MonthlyMessageQuerySchema, TreasuryReportQuerySchema } from '@bfm/contracts';
import { canOperate, requireAuth } from '../../platform/auth';
import type { AppEnv } from '../../platform/context';
import { parseJson, parseQuery } from '../../platform/validation';
import * as message from './message.service';
import * as reports from './service';

/** Read-only reports (all roles). */
export const reportRoutes = new Hono<AppEnv>()
  .use('*', requireAuth)
  .get('/dashboard', async (c) => c.json(await reports.getDashboard(c.var.db, c.var.user.buildingId)))
  .get('/arrears', async (c) => c.json(await reports.getArrears(c.var.db, c.var.user.buildingId)))
  .get('/annual', async (c) => {
    const { year } = parseQuery(c, AnnualReportQuerySchema);
    return c.json(await reports.getAnnual(c.var.db, c.var.user.buildingId, year));
  })
  .get('/monthly-message', async (c) => {
    const q = parseQuery(c, MonthlyMessageQuerySchema);
    return c.json(await message.buildMonthlyMessage(c.var.db, c.var.user.buildingId, q.duesMonthId, q.spendMonthId));
  })
  .get('/message-settings', async (c) => {
    const id = c.var.user.buildingId;
    return c.json({
      settings: await message.getMessageSettings(c.var.db, id),
      templates: (await message.listTemplates(c.var.db, id)).map((t) => ({ templateId: t.id, name: t.name })),
    });
  })
  .put('/message-settings', canOperate, async (c) => {
    const input = await parseJson(c, MessageSettingsSchema);
    await message.saveMessageSettings(c.var.db, c.var.user, input);
    return c.json({ settings: await message.getMessageSettings(c.var.db, c.var.user.buildingId) });
  })
  .get('/treasury', async (c) => {
    const { from, to } = parseQuery(c, TreasuryReportQuerySchema);
    return c.json(await reports.getTreasuryReport(c.var.db, c.var.user.buildingId, from, to));
  });
