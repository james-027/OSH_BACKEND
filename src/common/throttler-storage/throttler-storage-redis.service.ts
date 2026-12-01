import { Injectable } from "@nestjs/common";
import { ThrottlerStorage } from "@nestjs/throttler";
import { ThrottlerStorageRecord } from "@nestjs/throttler/dist/throttler-storage-record.interface";
import { getRedisClient } from "src/config/cache.config";
import logger from "src/config/logger";

/**
 * Distributed Redis Storage for NestJS Throttler
 *
 * Ensures all rate limits (global 1500/min as well as custom route limits
 * like @Throttle({ default: { limit: 20, ttl: 60000 } }) on /login)
 * are synchronized across ALL PM2 cluster instances.
 *
 * Falls back gracefully to in-memory tracking if Redis is disabled or unavailable.
 */
@Injectable()
export class ThrottlerStorageRedisService implements ThrottlerStorage {
  private inMemoryFallback = new Map<
    string,
    { totalHits: number; expiresAt: number }
  >();

  async increment(key: string, ttl: number): Promise<ThrottlerStorageRecord> {
    const useRedis = process.env.USE_REDIS !== "false";
    const client = getRedisClient();

    if (useRedis && client && client.isOpen) {
      try {
        const redisKey = `throttle:${key}`;

        // Atomic increment in Redis
        const totalHits = await client.incr(redisKey);

        // If first hit, set expiration (ttl is passed in milliseconds)
        if (totalHits === 1) {
          await client.pExpire(redisKey, ttl);
        }

        // Get remaining TTL in milliseconds from Redis
        const timeToExpireMs = await client.pTTL(redisKey);

        return {
          totalHits,
          timeToExpire: Math.max(0, Math.ceil(timeToExpireMs / 1000)), // Return in seconds
        };
      } catch (err) {
        logger.warn(
          `[ThrottlerRedis] Redis error, falling back to in-memory counter: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }

    // In-memory fallback (when Redis is disabled or offline)
    const now = Date.now();
    const existing = this.inMemoryFallback.get(key);

    if (!existing || existing.expiresAt <= now) {
      this.inMemoryFallback.set(key, { totalHits: 1, expiresAt: now + ttl });
      return { totalHits: 1, timeToExpire: Math.ceil(ttl / 1000) };
    }

    existing.totalHits++;
    return {
      totalHits: existing.totalHits,
      timeToExpire: Math.max(0, Math.ceil((existing.expiresAt - now) / 1000)),
    };
  }
}
