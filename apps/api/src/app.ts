import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { secureHeaders } from 'hono/secure-headers';
import { ErrorCodes } from '@bfm/contracts';
import type { Database } from './db/client';
import { authRoutes } from './modules/auth/routes';
import { backupRoutes } from './modules/backup/routes';
import { buildingRoutes } from './modules/building/routes';
import { adjustmentRoutes, openingBalanceRoutes } from './modules/dues/routes';
import { expenseRoutes, monthRoutes, templateRoutes } from './modules/expenses/routes';
import { apartmentRoutes, personRoutes } from './modules/people/routes';
import { expensePaymentRoutes, paymentRoutes, treasuryRoutes } from './modules/payments/routes';
import { reportRoutes } from './modules/reports/routes';
import { setupRoutes } from './modules/setup/routes';
import { userRoutes } from './modules/users/routes';
import type { AppConfig } from './platform/config';
import type { AppContext, AppEnv } from './platform/context';
import { AppError, mapDatabaseError } from './platform/errors';

export interface AppDependencies {
  /** Resolves the per-request database and config (Worker: from bindings; tests: shared PGlite). */
  resolve: (c: AppContext) => { db: Database; config: AppConfig };
  logError?: (err: unknown, c: AppContext) => void;
}

export function createApp(deps: AppDependencies) {
  const app = new Hono<AppEnv>();

  app.use('*', async (c, next) => {
    const { db, config } = deps.resolve(c);
    c.set('db', db);
    c.set('config', config);
    await next();
  });

  // Browsers: only the app's own web origins (ALLOWED_ORIGINS). The native app sends no Origin.
  app.use('*', (c, next) =>
    cors({
      origin: (origin) => {
        const allowed = c.var.config.allowedOrigins;
        if (allowed.length === 0) return origin || '*'; // local development
        return allowed.includes(origin) ? origin : null;
      },
      allowHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key', 'X-Bootstrap-Token'],
      exposeHeaders: ['Content-Disposition'],
      maxAge: 600,
    })(c, next),
  );
  app.use('*', secureHeaders({ crossOriginResourcePolicy: 'cross-origin' }));
  // JSON requests are small; this stops oversized bodies early.
  app.use(
    '*',
    bodyLimit({
      maxSize: 256 * 1024,
      onError: (c) =>
        c.json(new AppError(ErrorCodes.VALIDATION_FAILED, 413, 'Request body too large').toProblem(), 413, { 'Content-Type': 'application/problem+json' }),
    }),
  );

  app.get('/health', (c) => c.json({ ok: true }));

  app.route('/', authRoutes);
  app.route('/setup', setupRoutes);
  app.route('/users', userRoutes);
  app.route('/building', buildingRoutes);
  app.route('/persons', personRoutes);
  app.route('/apartments', apartmentRoutes);
  app.route('/months', monthRoutes);
  app.route('/expense-templates', templateRoutes);
  app.route('/expenses', expenseRoutes);
  app.route('/adjustments', adjustmentRoutes);
  app.route('/opening-balances', openingBalanceRoutes);
  app.route('/payments', paymentRoutes);
  app.route('/expense-payments', expensePaymentRoutes);
  app.route('/treasury', treasuryRoutes);
  app.route('/reports', reportRoutes);
  app.route('/backup', backupRoutes);

  app.notFound((c) =>
    c.json(new AppError(ErrorCodes.NOT_FOUND, 404, 'Route not found').toProblem(), 404, {
      'Content-Type': 'application/problem+json',
    }),
  );

  app.onError((err, c) => {
    const appError = err instanceof AppError ? err : mapDatabaseError(err);
    if (appError) {
      return c.json(appError.toProblem(), appError.status as 400, { 'Content-Type': 'application/problem+json' });
    }
    deps.logError?.(err, c);
    const internal = new AppError(ErrorCodes.INTERNAL, 500, 'Internal server error');
    return c.json(internal.toProblem(), 500, { 'Content-Type': 'application/problem+json' });
  });

  return app;
}

export type App = ReturnType<typeof createApp>;
