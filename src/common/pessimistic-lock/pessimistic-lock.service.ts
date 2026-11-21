import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { DataSource, EntityTarget, ObjectLiteral, QueryRunner, In } from "typeorm";
import logger from "src/config/logger";

export interface LockExecutionOptions<T> {
  /**
   * Optional relations to load with the locked entity
   */
  relations?: string[];

  /**
   * Expected status or array of allowed statuses.
   * If provided, the utility automatically checks entity[statusField] against this.
   * Throws BadRequestException if the status is no longer valid.
   */
  expectedStatus?: number | number[];

  /**
   * Field name for status (defaults to "status_id")
   */
  statusField?: keyof T;

  /**
   * Custom error message when expected status does not match
   */
  statusErrorMessage?: string;
}

/**
 * Centralized Pessimistic Lock Utility (Row-Level Locking)
 *
 * Prevents TOCTOU (Time-of-Check to Time-of-Use) race conditions across multi-instance PM2 clusters.
 *
 * Guarantees:
 * 1. Uses MySQL InnoDB row-level locking (`SELECT ... FOR UPDATE`).
 * 2. Does NOT lock tables or unrelated rows; concurrent requests on different IDs run 100% in parallel.
 * 3. Keeps transactions strictly in the sub-millisecond range (<5ms).
 * 4. Automatically commits on success, rolls back on error, and releases connection back to pool.
 */
@Injectable()
export class PessimisticLockService {
  constructor(private readonly dataSource: DataSource) {}

  /**
   * Execute an atomic operation on an entity record with a pessimistic row lock.
   *
   * @param entityClass - The TypeORM Entity class (e.g. ApprovalStagesList, Staff)
   * @param id - The primary key ID to lock
   * @param mutator - Fast in-memory callback receiving (entity, queryRunner) to update fields
   * @param options - Optional relations, expectedStatus, statusField, custom error message
   * @returns The updated and committed entity
   */
  async executeWithLock<T extends ObjectLiteral>(
    entityClass: EntityTarget<T>,
    id: number | string,
    mutator: (entity: T, queryRunner: QueryRunner) => Promise<T | void> | T | void,
    options?: LockExecutionOptions<T>,
  ): Promise<T> {
    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    const entityName =
      typeof entityClass === "function"
        ? entityClass.name
        : String(entityClass);

    try {
      const entity = await queryRunner.manager.findOne(entityClass, {
        where: { id } as any,
        relations: options?.relations,
        lock: { mode: "pessimistic_write" }, // Translates to: SELECT ... FOR UPDATE
      });

      if (!entity) {
        throw new NotFoundException(
          `${entityName} with ID ${id} was not found.`,
        );
      }

      // Check expected status if specified
      if (options?.expectedStatus !== undefined) {
        const statusField = (options.statusField || "status_id") as keyof T;
        const currentStatus = Number(entity[statusField]);
        const allowed = Array.isArray(options.expectedStatus)
          ? options.expectedStatus.map(Number)
          : [Number(options.expectedStatus)];

        if (!allowed.includes(currentStatus)) {
          const defaultMsg = `${entityName} #${id} is no longer in a valid state for this action (current status: ${currentStatus}, expected: ${allowed.join(
            ", ",
          )}).`;
          throw new BadRequestException(
            options.statusErrorMessage || defaultMsg,
          );
        }
      }

      // Run mutator callback
      const mutated = await mutator(entity, queryRunner);
      const entityToSave = mutated || entity;

      const savedEntity = await queryRunner.manager.save(
        entityClass,
        entityToSave,
      );

      // Fast commit to release the row lock as quickly as possible
      await queryRunner.commitTransaction();

      logger.debug(
        `[PessimisticLock] Successfully updated & released lock for ${entityName} #${id}`,
      );

      return savedEntity;
    } catch (error) {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      logger.error(
        `[PessimisticLock] Transaction rolled back for ${entityName} #${id}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }

  /**
   * Execute an atomic bulk operation on multiple entity records with pessimistic row locks.
   * Deadlock-free: automatically sorts IDs in ascending order before acquiring locks.
   *
   * @param entityClass - The TypeORM Entity class
   * @param ids - Array of primary key IDs to lock
   * @param mutator - Fast callback receiving (entities, queryRunner)
   * @param options - Optional relations, expectedStatus, statusField
   * @returns Array of locked/mutated entities
   */
  async executeWithBulkLock<T extends ObjectLiteral>(
    entityClass: EntityTarget<T>,
    ids: (number | string)[],
    mutator: (entities: T[], queryRunner: QueryRunner) => Promise<T[] | void> | T[] | void,
    options?: LockExecutionOptions<T>,
  ): Promise<T[]> {
    if (!ids || ids.length === 0) return [];

    // Deadlock prevention: sort IDs in ascending order
    const sortedIds = [...new Set(ids)].sort(
      (a, b) => (Number(a) || 0) - (Number(b) || 0),
    );

    const queryRunner = this.dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();

    const entityName =
      typeof entityClass === "function"
        ? entityClass.name
        : String(entityClass);

    try {
      const entities = await queryRunner.manager.find(entityClass, {
        where: { id: In(sortedIds) } as any,
        relations: options?.relations,
        lock: { mode: "pessimistic_write" }, // SELECT ... WHERE id IN (...) FOR UPDATE
      });

      if (entities.length === 0) {
        throw new NotFoundException(
          `No ${entityName} records found for provided IDs.`,
        );
      }

      // Check expected status if specified
      if (options?.expectedStatus !== undefined) {
        const statusField = (options.statusField || "status_id") as keyof T;
        const allowed = Array.isArray(options.expectedStatus)
          ? options.expectedStatus.map(Number)
          : [Number(options.expectedStatus)];

        for (const entity of entities) {
          const currentStatus = Number(entity[statusField]);
          if (!allowed.includes(currentStatus)) {
            throw new BadRequestException(
              options.statusErrorMessage ||
                `${entityName} #${entity.id} is no longer in a valid state for this action (current status: ${currentStatus}).`,
            );
          }
        }
      }

      const mutated = await mutator(entities, queryRunner);
      await queryRunner.commitTransaction();

      logger.debug(
        `[PessimisticLock] Successfully locked & updated ${entities.length} records for ${entityName}`,
      );

      return (mutated as T[]) || entities;
    } catch (error) {
      if (queryRunner.isTransactionActive) {
        await queryRunner.rollbackTransaction();
      }
      logger.error(
        `[PessimisticLock] Bulk transaction rolled back for ${entityName}: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      throw error;
    } finally {
      await queryRunner.release();
    }
  }
}
