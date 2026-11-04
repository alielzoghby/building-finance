import type { z } from 'zod';
import { Errors, zodIssues } from './errors';
import type { AppContext } from './context';

export async function parseJson<S extends z.ZodType>(c: AppContext, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw Errors.validation([{ path: '', message: 'Request body must be valid JSON', code: 'invalid_json' }]);
  }
  const result = schema.safeParse(body);
  if (!result.success) throw Errors.validation(zodIssues(result.error));
  return result.data;
}

export function parseQuery<S extends z.ZodType>(c: AppContext, schema: S): z.output<S> {
  const result = schema.safeParse(c.req.query());
  if (!result.success) throw Errors.validation(zodIssues(result.error));
  return result.data;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function uuidParam(c: AppContext, name: string): string {
  const value = c.req.param(name);
  if (!value || !UUID_RE.test(value)) {
    throw Errors.validation([{ path: name, message: 'must be a UUID', code: 'invalid_format' }]);
  }
  return value.toLowerCase();
}
