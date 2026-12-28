import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import path from 'node:path';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { config } from '../config.js';
import { AppError } from './errors.js';

const pathOf = (sha256: string) => path.join(config.UPLOAD_DIR, `${sha256}.csv`);

/** Streams to disk and hashes on the way, so a large file never sits in memory. */
export async function saveUpload(body: Readable): Promise<{ sha256: string; size: number }> {
  await mkdir(config.UPLOAD_DIR, { recursive: true });
  const tmp = path.join(config.UPLOAD_DIR, `.${randomUUID()}.part`);
  const hash = createHash('sha256');
  const limit = config.MAX_UPLOAD_MB * 1024 * 1024;
  let size = 0;
  const meter = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      size += chunk.length;
      if (size > limit) return cb(new AppError(413, 'FILE_TOO_LARGE', `The limit is ${config.MAX_UPLOAD_MB} MB`));
      hash.update(chunk);
      cb(null, chunk);
    },
  });
  try {
    await pipeline(body, meter, createWriteStream(tmp));
    if (size === 0) throw new AppError(400, 'EMPTY_FILE', 'The file is empty');
    const sha256 = hash.digest('hex');
    await rename(tmp, pathOf(sha256)); // atomic, and the same content always lands on the same name
    return { sha256, size };
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export const openUpload = (sha256: string): Readable => createReadStream(pathOf(sha256));
