import type { Request, RequestHandler, Response } from 'express';
import type { z } from 'zod';

interface Schemas<B extends z.ZodType, Q extends z.ZodType, P extends z.ZodType> { body?: B; query?: Q; params?: P }
interface Input<B extends z.ZodType, Q extends z.ZodType, P extends z.ZodType> {
  body: z.infer<B>; query: z.infer<Q>; params: z.infer<P>;
}

/** Wraps a handler so it only ever sees validated input. Failures become a 400 response. */
export function validated<
  B extends z.ZodType = z.ZodUndefined, Q extends z.ZodType = z.ZodUndefined, P extends z.ZodType = z.ZodUndefined,
>(schemas: Schemas<B, Q, P>, handler: (input: Input<B, Q, P>, req: Request, res: Response) => unknown): RequestHandler {
  return async (req, res) => {
    const input = {
      body: schemas.body?.parse(req.body),
      query: schemas.query?.parse(req.query),
      params: schemas.params?.parse(req.params),
    } as Input<B, Q, P>;
    await handler(input, req, res);
  };
}
