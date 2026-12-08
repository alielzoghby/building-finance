export interface AppConfig {
  jwtSecret: string;
  /** Required in the X-Bootstrap-Token header for the one-time setup endpoint. */
  bootstrapToken: string | null;
  accessTokenTtlSeconds: number;
  refreshTokenTtlSeconds: number;
  pbkdf2Iterations: number;
  /** Wrong passwords in a row before the account is locked. */
  loginMaxAttempts: number;
  loginLockMinutes: number;
  /** Web origins allowed by CORS; empty = any (local development only). */
  allowedOrigins: string[];
  /** The daily R2 backup is configured (BACKUPS bucket bound). */
  autoBackupEnabled: boolean;
}

export interface RawEnv {
  JWT_SECRET?: string;
  BOOTSTRAP_TOKEN?: string;
  ACCESS_TOKEN_TTL_SECONDS?: string;
  REFRESH_TOKEN_TTL_SECONDS?: string;
  PBKDF2_ITERATIONS?: string;
  LOGIN_MAX_ATTEMPTS?: string;
  LOGIN_LOCK_MINUTES?: string;
  /** Comma-separated, e.g. https://<your-pages-subdomain>.pages.dev */
  ALLOWED_ORIGINS?: string;
  /** R2 bucket binding for the daily backup (optional). */
  BACKUPS?: unknown;
}

function intOr(value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`Invalid integer config value: ${value}`);
  return n;
}

export function loadConfig(env: RawEnv): AppConfig {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set and at least 32 characters long');
  }
  return {
    jwtSecret: env.JWT_SECRET,
    bootstrapToken: env.BOOTSTRAP_TOKEN && env.BOOTSTRAP_TOKEN.length >= 16 ? env.BOOTSTRAP_TOKEN : null,
    accessTokenTtlSeconds: intOr(env.ACCESS_TOKEN_TTL_SECONDS, 15 * 60),
    refreshTokenTtlSeconds: intOr(env.REFRESH_TOKEN_TTL_SECONDS, 30 * 24 * 60 * 60),
    pbkdf2Iterations: intOr(env.PBKDF2_ITERATIONS, 100_000),
    loginMaxAttempts: intOr(env.LOGIN_MAX_ATTEMPTS, 5),
    loginLockMinutes: intOr(env.LOGIN_LOCK_MINUTES, 15),
    autoBackupEnabled: !!env.BACKUPS,
    allowedOrigins: (env.ALLOWED_ORIGINS ?? '').split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean),
  };
}
