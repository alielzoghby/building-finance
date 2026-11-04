import { ErrorCodes, type ErrorCode, type ProblemDetails } from '@bfm/contracts';
import type { ZodError } from 'zod';

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message?: string,
    readonly details?: unknown,
  ) {
    super(message ?? code);
    this.name = 'AppError';
  }

  toProblem(): ProblemDetails {
    return {
      type: `https://errors.building-finance.app/${this.code.toLowerCase()}`,
      title: this.message,
      status: this.status,
      code: this.code,
      ...(this.details !== undefined ? { details: this.details } : {}),
    };
  }
}

export const Errors = {
  validation: (details: unknown) =>
    new AppError(ErrorCodes.VALIDATION_FAILED, 400, 'Validation failed', details),
  unauthenticated: () => new AppError(ErrorCodes.UNAUTHENTICATED, 401, 'Authentication required'),
  forbidden: () => new AppError(ErrorCodes.FORBIDDEN, 403, 'Not allowed for your role'),
  notFound: (entity: string) => new AppError(ErrorCodes.NOT_FOUND, 404, `${entity} not found`),
  conflict: (code: ErrorCode, message: string, details?: unknown) =>
    new AppError(code, 409, message, details),
  unprocessable: (code: ErrorCode, message: string, details?: unknown) =>
    new AppError(code, 422, message, details),
};

export function zodIssues(error: ZodError) {
  return error.issues.map((i) => ({ path: i.path.join('.'), message: i.message, code: i.code }));
}

interface PgLikeError {
  code?: string;
  constraint?: string;
  message?: string;
}

/** Translate known Postgres constraint violations into domain errors. */
export function mapDatabaseError(err: unknown): AppError | null {
  if (typeof err !== 'object' || err === null) return null;
  const e = err as PgLikeError;
  const constraint = e.constraint ?? '';
  const message = e.message ?? '';
  const mentions = (name: string) => constraint === name || message.includes(name);

  switch (e.code) {
    case '23505': // unique_violation
      if (mentions('app_users_email_uq'))
        return Errors.conflict(ErrorCodes.EMAIL_TAKEN, 'Email already in use');
      if (mentions('apartments_number_uq'))
        return Errors.conflict(ErrorCodes.APARTMENT_NUMBER_TAKEN, 'Apartment number already exists');
      return Errors.conflict(ErrorCodes.CONFLICT, 'Duplicate record');
    case '23P01': // exclusion_violation
      if (mentions('apartment_assignments_no_overlap'))
        return Errors.conflict(
          ErrorCodes.ASSIGNMENT_OVERLAP,
          'Assignment period overlaps an existing assignment',
        );
      return Errors.conflict(ErrorCodes.CONFLICT, 'Conflicting record');
    case '23514': // check_violation
      if (mentions('person_month_due_non_negative'))
        return Errors.unprocessable(
          ErrorCodes.DUE_WOULD_BE_NEGATIVE,
          'This would make the person\'s due for the month negative (no credit balance is allowed)',
        );
      if (mentions('person_month_paid_within_due'))
        return Errors.unprocessable(ErrorCodes.DUE_WOULD_BE_NEGATIVE, 'The paid amount would exceed the due for the month');
      if (mentions('resident_credit_non_negative'))
        return Errors.unprocessable(ErrorCodes.CREDIT_ALREADY_USED, 'The resident credit from this payment was already used or refunded');
      if (mentions('expense_paid_within_total'))
        return Errors.unprocessable(ErrorCodes.EXPENSE_TOTAL_BELOW_PAID, 'Supplier payments would exceed the expense total');
      if (mentions('expense_has_payments'))
        return Errors.unprocessable(ErrorCodes.EXPENSE_HAS_PAYMENTS, 'Reverse the supplier payments of this expense first');
      if (mentions('apartment_assignments_dates_chk'))
        return Errors.unprocessable(
          ErrorCodes.ASSIGNMENT_INVALID_DATES,
          'Assignment end date is before its start date',
        );
      return Errors.validation({ constraint });
    case '23503': // foreign_key_violation — the record is still referenced
      return Errors.conflict(ErrorCodes.CONFLICT, 'The record is in use by other records');
    default:
      return null;
  }
}
