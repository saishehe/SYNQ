import type { ApiErrorBody } from '@atmos/contracts';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import { DatabaseError } from 'pg';
import { ZodError } from 'zod';

export class AppError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string[]> | undefined;
  constructor(status: number, code: string, message: string, fields?: Record<string, string[]>) {
    super(message);
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export const notFound: RequestHandler = (req, _res, next) =>
  next(new AppError(404, 'not_found', `No route for ${req.method} ${req.baseUrl}${req.path}`));

/** Messages for database rules a person can run into. */
const ruleMessages: Record<string, string> = {
  task_dependencies: 'Earlier steps are not finished',
  task_transition: 'That task has already moved on',
  unit_capacity: 'That room is full for those dates',
  claims_not_oversold: 'All student passes for this show have been claimed',
  gold_not_oversold: 'The Gold places for this show are full',
  not_oversold: 'Those tickets are sold out',
  ticket_status_change: 'That ticket has already been cancelled',
  ticket_paid: 'That ticket has not been paid for',
  no_negative_balance: 'The wallet balance is too low',
  resources_check: 'More items cannot be unusable than you own',
  ledger_entry_allowed: 'You cannot move money in that wallet',
  exact_reversal: 'That can only be reversed once, in full',
  order_status_change: 'That order has already moved on',
  only_failed_cash_returned: 'Only cash that could not be credited can be returned',
  swd_student_only: 'SWD refills are for student wallets only',
};

const connectionFailure = new Set(['ECONNREFUSED', 'ECONNRESET', 'ENOTFOUND', 'ETIMEDOUT', 'EPIPE']);
/** The database driver reports these as plain errors, without a code. */
const connectionLost = /^(timeout exceeded when trying to connect|Connection terminated|Client has encountered a connection error)/;

/** Turns any failure into a safe response. Database text is never sent to the client. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) {
    const fields: Record<string, string[]> = {};
    for (const issue of err.issues) (fields[issue.path.join('.') || '_'] ??= []).push(issue.message);
    return new AppError(400, 'invalid_request', 'Some fields are not valid', fields);
  }
  if (err instanceof DatabaseError) {
    switch (err.code) {
      case '23P01': return new AppError(409, 'conflict', 'That time overlaps an existing booking');
      case '23505': return new AppError(409, 'already_exists', 'That already exists');
      case '23503': return new AppError(409, 'missing_reference', 'Something this depends on does not exist');
      case '40P01': case '40001': return new AppError(409, 'busy', 'Someone else changed this at the same moment. Try again');
      case '23514': case '23502': case '23001':
        return new AppError(422, 'rule_violation', ruleMessages[err.constraint ?? ''] ?? (/^Only /.test(err.message) ? err.message : 'That change is not allowed'));
      case '57P01': case '57P02': case '57P03': case '53300': case '57014': case '25P03': case '08006': case '08003':
        return new AppError(503, 'database_unavailable', 'The service is temporarily unavailable');
    }
  }
  if (err instanceof Error) {
    const { code, status, type } = err as Error & { code?: string; status?: number; type?: string };
    if ((code && connectionFailure.has(code)) || connectionLost.test(err.message)) {
      return new AppError(503, 'database_unavailable', 'The service is temporarily unavailable');
    }
    if (type === 'entity.parse.failed') return new AppError(400, 'invalid_json', 'The request body is not valid JSON');
    if (type === 'entity.too.large') return new AppError(413, 'too_large', 'The request is too large');
    if (status && status >= 400 && status < 500) return new AppError(status, 'bad_request', 'The request is not valid');
  }
  return new AppError(500, 'internal', 'Something went wrong');
}

export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) return next(err);
  const error = toAppError(err);
  if (error.status >= 500) req.log.error({ err }, 'request failed');
  const body: ApiErrorBody = {
    error: {
      code: error.code, message: error.message, requestId: String(req.id),
      ...(error.fields && { fields: error.fields }),
    },
  };
  res.status(error.status).json(body);
};
