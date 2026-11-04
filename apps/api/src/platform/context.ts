import type { Context } from 'hono';
import type { Role } from '@bfm/contracts';
import type { Database } from '../db/client';
import type { AppConfig } from './config';

export interface CurrentUser {
  id: string;
  buildingId: string;
  role: Role;
  fullName: string;
  email: string;
}

export interface AppEnv {
  Variables: {
    db: Database;
    config: AppConfig;
    user: CurrentUser;
  };
}

export type AppContext = Context<AppEnv>;
