import IORedis from 'ioredis';
import { env } from '../config/env';

/**
 * BullMQ requires `maxRetriesPerRequest: null` on the connection it's given -
 * it manages Redis command retry/backoff itself and misbehaves if ioredis's
 * own retry limit fights it. Shared across the queue producer and the
 * worker so both see the same connection semantics.
 */
export function createRedisConnection(): IORedis {
  return new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
}
