import { Readable, Writable } from 'stream';
import { pipeline } from 'stream/promises';

/**
 * Stream `source` into an HTTP response (or any writable) with backpressure,
 * and tear both ends down when either side stops.
 *
 * `source.pipe(res)` does neither of the second: when the client disconnects
 * the response closes but the source is only unpiped, so a file stream keeps
 * its descriptor open until garbage collection, and a read error with no
 * listener crashes the process. `res.write()` in a loop ignores backpressure
 * and buffers the whole body in memory for a slow client.
 *
 * Resolves `true` when everything was written, `false` when the receiving end
 * went away first (client disconnect). Rejects on a source error; by then the
 * response has been destroyed, so the caller can only log it.
 */
export async function streamToResponse(source: Readable, res: Writable): Promise<boolean> {
  try {
    await pipeline(source, res);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ERR_STREAM_PREMATURE_CLOSE') return false;
    throw err;
  }
}

/** Same as streamToResponse, for a fetch() response body. */
export async function streamFetchBody(body: ReadableStream<Uint8Array> | null, res: Writable): Promise<boolean> {
  if (!body) {
    res.end();
    return true;
  }
  // DOM and Node web-stream typings differ only nominally.
  return streamToResponse(Readable.fromWeb(body as unknown as import('stream/web').ReadableStream<Uint8Array>), res);
}

/** True once the client side of a response is gone (closed or destroyed). */
export function responseClosed(res: Writable): boolean {
  return res.destroyed || (res as Writable & { closed?: boolean }).closed === true;
}
