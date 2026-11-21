import { Injectable } from "@nestjs/common";
import { getRedisClient } from "src/config/cache.config";
import logger from "src/config/logger";

/**
 * Distributed Lock Service using Redis Atomic Operations
 *
 * Prevents race conditions across multi-instance PM2 clusters for
 * heavy manual actions, external syncs, and long-running routines.
 */
@Injectable()
export class RedisLockService {
  /**
   * Acquire a distributed lock in Redis.
   * Uses atomic SET key value NX EX ttlSeconds.
   *
   * @param lockKey - Unique identifier for the lock (e.g. "lock:dws_sync:2026-11-20")
   * @param ttlSeconds - Lock time-to-live in seconds (safety expiry to prevent permanent deadlocks, default: 3600s / 1hr)
   * @returns true if lock was successfully acquired, false if already locked by another instance
   */
  async acquireLock(
    lockKey: string,
    ttlSeconds: number = 3600,
  ): Promise<boolean> {
    const useRedis = process.env.USE_REDIS !== "false";
    if (!useRedis) {
      return true; // Fallback to allow execution when Redis is disabled
    }

    try {
      const client = getRedisClient();
      if (!client || !client.isOpen) {
        logger.warn(
          `[RedisLock] Redis client unavailable, allowing execution without lock: ${lockKey}`,
        );
        return true;
      }

      // SET lockKey 'locked' NX EX ttlSeconds (Atomic operation in Redis)
      const result = await client.set(lockKey, "locked", {
        NX: true,
        EX: ttlSeconds,
      });

      const acquired = result === "OK";
      if (acquired) {
        logger.info(
          `[RedisLock] ✅ Lock acquired: ${lockKey} (TTL: ${ttlSeconds}s)`,
        );
      } else {
        logger.warn(
          `[RedisLock] 🔒 Lock contention: ${lockKey} is already held by another instance. Skipping duplicate execution.`,
        );
      }

      return acquired;
    } catch (error) {
      logger.error(`[RedisLock] Error acquiring lock for ${lockKey}:`, error);
      return true; // Fallback to proceed if Redis errors
    }
  }

  /**
   * Release a previously acquired distributed lock in Redis.
   *
   * @param lockKey - The lock key to release
   */
  async releaseLock(lockKey: string): Promise<void> {
    const useRedis = process.env.USE_REDIS !== "false";
    if (!useRedis) return;

    try {
      const client = getRedisClient();
      if (!client || !client.isOpen) return;

      await client.del(lockKey);
      logger.info(`[RedisLock] 🔓 Lock released: ${lockKey}`);
    } catch (error) {
      logger.error(`[RedisLock] Error releasing lock for ${lockKey}:`, error);
    }
  }

  /**
   * Helper to execute an async routine safely wrapped within a distributed lock.
   * Automatically releases the lock when the routine finishes or fails.
   *
   * @param lockKey - The lock key
   * @param ttlSeconds - Expiration in seconds
   * @param routine - Function to execute if lock is acquired
   * @param onLocked - Optional callback or return value if already locked
   */
  async withLock<T>(
    lockKey: string,
    ttlSeconds: number,
    routine: () => Promise<T>,
    onLocked?: () => T | Promise<T>,
  ): Promise<T | null> {
    const acquired = await this.acquireLock(lockKey, ttlSeconds);
    if (!acquired) {
      if (onLocked) {
        return onLocked();
      }
      return null;
    }

    try {
      return await routine();
    } finally {
      await this.releaseLock(lockKey);
    }
  }
}
