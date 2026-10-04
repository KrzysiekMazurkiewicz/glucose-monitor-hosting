import type { FastifyError, FastifyInstance } from 'fastify';
import { ZodError } from 'zod';
import { PaymentProviderError } from '../ports.js';
import { ProblemError, problemTitle, problemType } from '../services/errors.js';
import { pathOnly } from './logging.js';

export function registerProblemHandlers(app: FastifyInstance, errorTypeBaseUrl: string) {
  app.setErrorHandler((err: FastifyError | ProblemError | ZodError | Error, req, reply) => {
    let status = 500, code = 'internal_error', detail: string | undefined, extra: Record<string, unknown> = {};
    if (err instanceof ProblemError) {
      ({ status, code, extra } = err);
      detail = err.detail;
    } else if (err instanceof PaymentProviderError) {
      status = 502;
      code = 'payment_provider_error';
      detail = 'The payment provider did not accept the request; try again later';
      req.log.error({ method: req.method, path: pathOnly(req.url), provider: err.info }, 'payment provider error');
    } else if (err instanceof ZodError) {
      status = 422;
      code = 'validation_error';
      detail = 'Request validation failed';
      extra = { errors: err.issues.map((i) => ({ field: i.path.join('.') || '(body)', code: i.code, message: i.message })) };
    } else if ((err as FastifyError).statusCode === 429) {
      status = 429;
      code = 'rate_limited';
      detail = 'Too many requests';
      const ms = (err as any).retryAfterMs;
      if (typeof ms === 'number') extra = { retryAfterSeconds: Math.max(1, Math.ceil(ms / 1000)) };
    } else if ((err as FastifyError).statusCode && (err as FastifyError).statusCode! < 500) {
      status = (err as FastifyError).statusCode!;
      code = status === 413 ? 'payload_too_large' : status === 415 ? 'unsupported_media_type' : 'bad_request';
      detail = status === 400 ? 'Malformed request' : undefined;
    } else {
      req.log.error({ method: req.method, path: pathOnly(req.url), err: err.message }, 'unhandled error'); // bez treści requestu i bez query
    }
    if (status === 429 && typeof extra?.retryAfterSeconds === 'number' && !reply.hasHeader('retry-after')) reply.header('retry-after', String(extra.retryAfterSeconds));
    reply.status(status).header('content-type', 'application/problem+json').send({
      type: problemType(code, errorTypeBaseUrl), title: problemTitle(status), status, code, ...(detail ? { detail } : {}), instance: pathOnly(req.url), ...extra,
    });
  });
  app.setNotFoundHandler((req, reply) => {
    reply.status(404).header('content-type', 'application/problem+json').send({
      type: problemType('not_found', errorTypeBaseUrl), title: 'Not Found', status: 404, code: 'not_found', instance: pathOnly(req.url),
    });
  });
}
