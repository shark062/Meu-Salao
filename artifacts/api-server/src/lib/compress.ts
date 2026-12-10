/**
 * Compressão gzip das respostas JSON/texto da API (performance).
 * Sem dependência nova: zlib nativo. Só comprime quando vale a pena
 * (>1 kB, cliente aceita gzip, sem Content-Encoding prévio) e nunca
 * toca binários (PDF/backup) nem respostas já comprimidas.
 * Listas com foto em base64 e agregados grandes caem ~70-85% no fio.
 */
import { gzip } from 'node:zlib';
import type { NextFunction, Request, Response } from 'express';

const MIN_BYTES = 1024;
const COMPRESSIBLE = /^(application\/json|text\/)/;

export function gzipJson(req: Request, res: Response, next: NextFunction): void {
  const accept = req.get('accept-encoding') ?? '';
  if (req.method === 'HEAD' || !/\bgzip\b/.test(accept)) return next();

  const chunks: Buffer[] = [];
  const originalWrite = res.write.bind(res);
  const originalEnd = res.end.bind(res);
  let intercepted = true;

  const collect = (chunk: unknown, encoding?: unknown): void => {
    if (chunk == null) return;
    if (Buffer.isBuffer(chunk)) chunks.push(chunk);
    else if (typeof chunk === 'string') {
      chunks.push(Buffer.from(chunk, typeof encoding === 'string' ? (encoding as BufferEncoding) : 'utf8'));
    } else if (chunk instanceof Uint8Array) chunks.push(Buffer.from(chunk));
  };

  res.write = ((chunk: unknown, encoding?: unknown, callback?: unknown) => {
    if (!intercepted) return originalWrite(chunk as never, encoding as never, callback as never);
    collect(chunk, encoding);
    if (typeof callback === 'function') (callback as () => void)();
    else if (typeof encoding === 'function') (encoding as () => void)();
    return true;
  }) as typeof res.write;

  res.end = ((chunk?: unknown, encoding?: unknown, callback?: unknown) => {
    if (!intercepted) return originalEnd(chunk as never, encoding as never, callback as never);
    intercepted = false;
    if (typeof chunk === 'function') callback = chunk;
    else collect(chunk, encoding);
    const done = typeof callback === 'function' ? (callback as () => void) : undefined;

    const body = Buffer.concat(chunks);
    const type = String(res.getHeader('content-type') ?? '');
    const alreadyEncoded = res.getHeader('content-encoding') != null;
    if (body.length < MIN_BYTES || alreadyEncoded || !COMPRESSIBLE.test(type)) {
      res.removeHeader('content-length');
      return originalEnd(body, done as never);
    }
    gzip(body, { level: 6 }, (err, compressed) => {
      if (err || compressed.length >= body.length) {
        res.removeHeader('content-length');
        return originalEnd(body, done as never);
      }
      res.removeHeader('etag'); // etag era do corpo sem compressão
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Content-Length', String(compressed.length));
      const vary = res.getHeader('vary');
      res.setHeader('Vary', vary ? `${String(vary)}, Accept-Encoding` : 'Accept-Encoding');
      return originalEnd(compressed, done as never);
    });
    return res;
  }) as typeof res.end;

  next();
}
