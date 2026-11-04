import * as Crypto from 'expo-crypto';
import type { AuthTokensResponse, ErrorCode } from '@bfm/contracts';
import { ApiError } from './errors';
import { secureStorage } from './secure-storage';

const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? 'http://localhost:8787').replace(/\/$/, '');
const REFRESH_KEY = 'bfm.refreshToken';

type Listener = (session: AuthTokensResponse | null) => void;

/**
 * HTTP client: attaches the access token, refreshes it once on 401,
 * and converts problem+json responses into ApiError.
 * The access token lives in memory only; the refresh token is in secure storage.
 */
class ApiClient {
  #session: AuthTokensResponse | null = null;
  #refreshing: Promise<boolean> | null = null;
  #listeners = new Set<Listener>();

  get session() {
    return this.#session;
  }

  onSessionChange(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  async #setSession(session: AuthTokensResponse | null) {
    this.#session = session;
    if (session) await secureStorage.set(REFRESH_KEY, session.refreshToken);
    else await secureStorage.remove(REFRESH_KEY);
    this.#listeners.forEach((l) => l(session));
  }

  /** Restores a session at app start using the stored refresh token. */
  async restore(): Promise<boolean> {
    const stored = await secureStorage.get(REFRESH_KEY);
    if (!stored) return false;
    return this.#refresh(stored);
  }

  async login(email: string, password: string): Promise<void> {
    const res = await this.#fetch('POST', '/auth/login', { email, password }, null);
    await this.#setSession(res as AuthTokensResponse);
  }

  /** Changes the password: every other device is signed out; this one gets fresh tokens. */
  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    const res = await this.request<AuthTokensResponse>('POST', '/auth/change-password', { currentPassword, newPassword });
    await this.#setSession(res);
  }

  /** GET returning raw text (e.g. the backup file), with the same auth/refresh handling. */
  async download(path: string): Promise<string> {
    const get = async () => {
      let res: Response;
      try {
        res = await fetch(`${API_URL}${path}`, { headers: { Authorization: `Bearer ${this.#session?.accessToken ?? ''}` } });
      } catch {
        throw new ApiError(0, 'NETWORK');
      }
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        throw new ApiError(res.status, (data?.code as ErrorCode | undefined) ?? 'INTERNAL', data?.details);
      }
      return res.text();
    };
    try {
      return await get();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && this.#session && (await this.#refresh(this.#session.refreshToken))) return get();
      throw err;
    }
  }

  async logout(): Promise<void> {
    const refreshToken = this.#session?.refreshToken;
    await this.#setSession(null);
    if (refreshToken) {
      try {
        await this.#fetch('POST', '/auth/logout', { refreshToken }, null);
      } catch {
        // already logged out locally
      }
    }
  }

  #refresh(refreshToken: string): Promise<boolean> {
    // Only one refresh at a time; concurrent 401s wait for the same refresh.
    this.#refreshing ??= (async () => {
      try {
        const res = (await this.#fetch('POST', '/auth/refresh', { refreshToken }, null)) as AuthTokensResponse;
        await this.#setSession(res);
        return true;
      } catch (err) {
        if (err instanceof ApiError && err.code !== 'NETWORK') await this.#setSession(null);
        return false;
      } finally {
        this.#refreshing = null;
      }
    })();
    return this.#refreshing;
  }

  async request<T>(
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
    opts: { idempotencyKey?: string } = {},
  ): Promise<T> {
    try {
      return (await this.#fetch(method, path, body, this.#session?.accessToken ?? null, opts.idempotencyKey)) as T;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401 && err.code === 'UNAUTHENTICATED' && this.#session) {
        const ok = await this.#refresh(this.#session.refreshToken);
        if (ok) {
          return (await this.#fetch(method, path, body, this.#session?.accessToken ?? null, opts.idempotencyKey)) as T;
        }
      }
      throw err;
    }
  }

  async #fetch(method: string, path: string, body: unknown, token: string | null, idempotencyKey?: string) {
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (token) headers.Authorization = `Bearer ${token}`;
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;

    let res: Response;
    try {
      res = await fetch(`${API_URL}${path}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'NETWORK');
    }
    if (res.status === 204) return null;
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (!res.ok) {
      const code = (data?.code as ErrorCode | undefined) ?? 'INTERNAL';
      throw new ApiError(res.status, code, data?.details);
    }
    return data;
  }
}

export const api = new ApiClient();

/** One key per confirmation screen: a retry or double tap reuses it, so the server records the action once. */
export function newIdempotencyKey(): string {
  return Crypto.randomUUID();
}
