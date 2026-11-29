import {createHash, randomBytes} from 'node:crypto';
import {MAX_CREATOR_PNG_BYTES} from '../../lib/alliance-avatar-runtime/creator-png.mjs';

const CHUNK_BYTES = 512 * 1024;
const MAX_CHUNKS = Math.ceil(MAX_CREATOR_PNG_BYTES / CHUNK_BYTES);
const isHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const matchingJob = (asset, job) => asset.actor === job.actor && asset.digest === job.digest && asset.attempt === job.attempt;

// Shares the job ledger's private transaction boundary. The HTTP layer still
// has to prove the requesting member owns the completed job.
export class CreatorPrivateImageStore {
  constructor(jobs, {retentionMs, clock = Date.now}) {
    if (!Number.isSafeInteger(retentionMs) || retentionMs < 1 || retentionMs > 86_400_000) {
      throw new Error('creator_image_retention_unproved');
    }
    this.jobs = jobs;
    this.storage = jobs.storage;
    this.clock = clock;
    this.retentionMs = retentionMs;
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS creator_private_images (
      result_ref TEXT PRIMARY KEY, intent TEXT NOT NULL UNIQUE REFERENCES creator_generation_jobs(intent),
      actor TEXT NOT NULL, digest TEXT NOT NULL, attempt TEXT NOT NULL, sha256 TEXT NOT NULL,
      byte_count INTEGER NOT NULL CHECK(byte_count BETWEEN 1 AND ${MAX_CREATOR_PNG_BYTES}),
      reported_usd_micros INTEGER NOT NULL CHECK(reported_usd_micros > 0),
      saved_ms INTEGER NOT NULL, expires_ms INTEGER NOT NULL CHECK(expires_ms > saved_ms)
    )`);
    this.storage.sql.exec(`CREATE TABLE IF NOT EXISTS creator_private_image_chunks (
      result_ref TEXT NOT NULL REFERENCES creator_private_images(result_ref),
      ordinal INTEGER NOT NULL, payload BLOB NOT NULL,
      PRIMARY KEY(result_ref, ordinal)
    )`);
  }

  save(input) {
    const proof = ['actor', 'intent', 'digest', 'attempt', 'sha256'];
    if (!input || !proof.every(field => isHash(input[field])) || input.type !== 'image/png' ||
        !Number.isSafeInteger(input.reportedMicrodollars) || input.reportedMicrodollars < 1 ||
        !(input.bytes instanceof Uint8Array) || !input.bytes.byteLength || input.bytes.byteLength > MAX_CREATOR_PNG_BYTES) {
      return null;
    }
    const bytes = Buffer.from(input.bytes);
    if (sha(bytes) !== input.sha256) return null;
    return this.storage.transactionSync(() => {
      const job = this.jobs.row(input);
      if (!job || !matchingJob(input, job) || !['dispatched', 'uncertain', 'succeeded'].includes(job.state)) return null;
      const now = this.clock();
      this.jobs.clock(now);
      const sql = this.storage.sql;
      const prior = sql.exec('SELECT * FROM creator_private_images WHERE intent = ?', input.intent).toArray()[0];
      const receipt = Object.fromEntries(proof.map(field => [field, input[field]]));
      if (prior) {
        if (!matchingJob(prior, job) || prior.sha256 !== input.sha256 || prior.byte_count !== bytes.length ||
            prior.reported_usd_micros !== input.reportedMicrodollars ||
            now >= prior.expires_ms || (job.state === 'succeeded' && job.result_ref !== prior.result_ref)) return null;
        return {...receipt, resultRef: prior.result_ref, persisted: true};
      }
      if (job.state === 'succeeded') return null;
      const resultRef = randomBytes(32).toString('hex');
      sql.exec(`INSERT INTO creator_private_images
        (result_ref, intent, actor, digest, attempt, sha256, byte_count, reported_usd_micros, saved_ms, expires_ms)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, resultRef, input.intent, input.actor, input.digest, input.attempt,
        input.sha256, bytes.length, input.reportedMicrodollars, now, now + this.retentionMs);
      for (let offset = 0; offset < bytes.length; offset += CHUNK_BYTES) {
        sql.exec('INSERT INTO creator_private_image_chunks(result_ref, ordinal, payload) VALUES (?, ?, ?)',
          resultRef, offset / CHUNK_BYTES, bytes.subarray(offset, offset + CHUNK_BYTES));
      }
      return {...receipt, resultRef, persisted: true};
    });
  }

  load(resultRef) {
    if (!isHash(resultRef)) return null;
    const now = this.clock();
    const sql = this.storage.sql;
    const asset = sql.exec(`SELECT image.* FROM creator_private_images image
      JOIN creator_generation_jobs job ON image.intent = job.intent AND image.actor = job.actor
        AND image.digest = job.digest AND image.attempt = job.attempt AND image.result_ref = job.result_ref
      WHERE image.result_ref = ? AND job.state = 'succeeded'`, resultRef).toArray()[0];
    if (!asset || !Number.isSafeInteger(now) || now < asset.saved_ms || now >= asset.expires_ms ||
        !Number.isSafeInteger(asset.byte_count) || asset.byte_count < 1 || asset.byte_count > MAX_CREATOR_PNG_BYTES) return null;
    const chunks = sql.exec(`SELECT ordinal, payload FROM creator_private_image_chunks
      WHERE result_ref = ? ORDER BY ordinal LIMIT ${MAX_CHUNKS + 1}`, resultRef).toArray();
    if (chunks.length !== Math.ceil(asset.byte_count / CHUNK_BYTES) || chunks.some(({ordinal, payload}, index) =>
      ordinal !== index || !(payload instanceof Uint8Array) ||
      payload.byteLength !== Math.min(CHUNK_BYTES, asset.byte_count - index * CHUNK_BYTES))) return null;
    const bytes = Buffer.concat(chunks.map(chunk => chunk.payload));
    return sha(bytes) === asset.sha256 ? {bytes, expiresAt: asset.expires_ms} : null;
  }

  purgeExpired(resultRef) {
    if (!isHash(resultRef)) return false;
    return this.storage.transactionSync(() => {
      const now = this.clock();
      this.jobs.clock(now);
      const sql = this.storage.sql;
      const asset = sql.exec('SELECT expires_ms FROM creator_private_images WHERE result_ref = ?', resultRef).toArray()[0];
      if (!asset || now < asset.expires_ms) return false;
      sql.exec('DELETE FROM creator_private_image_chunks WHERE result_ref = ?', resultRef);
      sql.exec('DELETE FROM creator_private_images WHERE result_ref = ?', resultRef);
      return true;
    });
  }
}
