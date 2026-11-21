import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, DataSource, Not, In } from "typeorm";
import { TransactionHeader } from "../../../entities/TransactionHeader";
import { TransactionDetail } from "../../../entities/TransactionDetail";
import { Location } from "../../../entities/Location";
import { PessimisticLockService } from "../../../common/pessimistic-lock/pessimistic-lock.service";
import { CreateTransactionHeaderDto } from "../dto/CreateTransactionHeaderDto";
import { UpdateTransactionHeaderDto } from "../dto/UpdateTransactionHeaderDto";
import { CreateTransactionDetailDto } from "../dto/CreateTransactionDetailDto";
import { UpdateTransactionDetailDto } from "../dto/UpdateTransactionDetailDto";
import { LocationsService } from "../../locations/services/locations.service";
import { UserAuditTrailCreateService } from "../../users/services/user-audit-trail-create.service";
import { CreateUserAuditTrailDto } from "../../users/dto/CreateUserAuditTrailDto";
import { UserLocationsService } from "../../users/services/user-locations.service";
import { CommonUtilitiesService } from "../../../services/common-utilities.service";
import { EmailService } from "../../../services/email.service";
import { formatDateToMonthYear } from "../../../utils/date.utils";
import { filter } from "rxjs";
import logger from "src/config/logger";
import { SSEEventEmitterHelper } from "../../sse/services/sse-event-emitter.helper";
import { SALES_PLOTTING_PERSONNEL_NOTIFICATION_ROLE_IDS } from "src/constants/customConstants";

// Role IDs to notify when personnel assignment is missing (dynamic config)
const PERSONNEL_NOTIFICATION_ROLE_IDS =
  SALES_PLOTTING_PERSONNEL_NOTIFICATION_ROLE_IDS;

@Injectable()
export class TransactionsService {
  constructor(
    @InjectRepository(TransactionHeader)
    private headerRepo: Repository<TransactionHeader>,
    @InjectRepository(TransactionDetail)
    private detailRepo: Repository<TransactionDetail>,
    private locationsService: LocationsService,
    private dataSource: DataSource,
    private userAuditTrailCreateService: UserAuditTrailCreateService,
    private userLocationsService: UserLocationsService,
    private commonUtilitiesService: CommonUtilitiesService,
    private sseEventEmitter: SSEEventEmitterHelper,
    private emailService: EmailService,
    private pessimisticLockService: PessimisticLockService,
  ) {}

  // HEADER CRUD
  async createHeader(dto: CreateTransactionHeaderDto) {
    return this.headerRepo.save(dto);
  }

  async findAllHeaders(
    user_id?: number,
    role_id?: number,
    current_access_key?: number,
  ) {
    let allowedLocationIds: number[] | undefined = undefined;
    if (user_id && role_id) {
      allowedLocationIds =
        await this.commonUtilitiesService.getUserAllowedLocationIds(
          user_id,
          role_id,
          current_access_key,
        );
    }
    const where: any = {};
    if (allowedLocationIds && allowedLocationIds.length > 0) {
      where.location_id = In(allowedLocationIds);
    }
    if (current_access_key) {
      where.access_key_id = current_access_key;
    }
    const headers = await this.headerRepo.find({
      where,
      relations: [
        "location",
        "status",
        "access_key",
        "created_by_user",
        "updated_by_user",
        "details",
      ],
      order: { trans_date: "DESC", id: "DESC" },
    });
    return headers.map((header) => ({
      header: {
        trans_id: header.id,
        trans_number: header.trans_number ? header.trans_number : header.id,
        trans_date: header.trans_date,
        location_id: header.location_id,
        location_name: header.location?.location_name,
        status_id: header.status_id,
        status_name: header.status?.status_name,
        created_by: header.created_by,
        access_key_id: header.access_key_id,
        updated_by: header.updated_by,
        created_user: header.created_by_user
          ? `${header.created_by_user.first_name} ${header.created_by_user.last_name}`
          : null,
        updated_user: header.updated_by_user
          ? `${header.updated_by_user.first_name} ${header.updated_by_user.last_name}`
          : null,
        id: header.id,
        created_at: header.created_at,
        modified_at: header.modified_at,
      },
      details: (header.details || []).map((d) => ({
        warehouse_id: d.warehouse_id,
        budget_volume: d.budget_volume,
        sales_qty: d.sales_qty,
        ss_hurdle_qty: d.ss_hurdle_qty,
        rate: d.rate,
        details_status_id: d.status_id,
      })),
    }));
  }

  async findHeaderById(id: number) {
    const header = await this.headerRepo.findOne({
      where: { id },
      relations: [
        "location",
        "status",
        "access_key",
        "created_by_user",
        "updated_by_user",
        "details",
        "details.warehouse",
      ],
    });
    if (!header) return null;
    return {
      header: {
        trans_id: header.id,
        trans_date: header.trans_date,
        location_id: header.location_id,
        location_name: header.location?.location_name,
        status_id: header.status_id,
        status_name: header.status?.status_name,
        created_by: header.created_by,
        access_key_id: header.access_key_id,
        updated_by: header.updated_by,
        created_user: header.created_by_user
          ? `${header.created_by_user.first_name} ${header.created_by_user.last_name}`
          : null,
        updated_user: header.updated_by_user
          ? `${header.updated_by_user.first_name} ${header.updated_by_user.last_name}`
          : null,
        id: header.id,
        created_at: header.created_at,
        modified_at: header.modified_at,
      },
      details: (header.details || []).map((d) => ({
        details_id: d.id,
        warehouse_id: d.warehouse_id,
        warehouse_name: d.warehouse?.warehouse_name,
        budget_volume: d.budget_volume,
        sales_qty: d.sales_qty,
        ss_hurdle_qty: d.ss_hurdle_qty,
        rate: d.rate,
        details_status_id: d.status_id,
      })),
    };
  }

  async updateHeader(id: number, dto: UpdateTransactionHeaderDto) {
    await this.headerRepo.update(id, dto);
    return this.findHeaderById(id);
  }

  async removeHeader(id: number) {
    return this.headerRepo.delete(id);
  }

  // Toggle status of a transaction header
  async toggleStatus(id: number, status_id: number, user_id: number) {
    await this.headerRepo.update(id, { status_id });
    await this.userAuditTrailCreateService.create(
      {
        service: "transactions",
        method: "toggleStatus",
        raw_data: JSON.stringify({ id, status_id }),
        description: `Toggled status to ${status_id} for transaction header ${id}`,
        status_id: 1,
      },
      user_id,
    );
    return this.findHeaderById(id);
  }

  // Post transaction (set status_id to 4)
  async postTransaction(id: number, user_id: number) {
    await this.pessimisticLockService.executeWithLock(
      TransactionHeader,
      id,
      async (header, queryRunner) => {
        if (header.status_id === 4) {
          throw new BadRequestException("Transaction is already posted.");
        }

        // Check for duplicates (not cancelled)
        const duplicate = await queryRunner.manager.findOne(TransactionHeader, {
          where: {
            location_id: header.location_id,
            trans_date: header.trans_date,
            access_key_id: header.access_key_id,
            status_id: 4,
            id: Not(id),
          },
        });
        if (duplicate) {
          throw new BadRequestException(
            `A transaction already exists for this location, date: ${formatDateToMonthYear(header.trans_date)}, (posted).`,
          );
        }

        const dataToUpdate: any = {
          status_id: 4,
          updated_by: user_id,
        };

        // Generate trans_number if not set
        if (!header.trans_number) {
          // const location = await queryRunner.manager.findOne(Location, {
          //   where: { id: header.location_id },
          // });
          // const location_abbr = location?.location_abbr || "LOC";
          const location_abbr = header.location?.location_abbr || "LOC";
          const access_key_id = header.access_key_id;
          const trans_date = new Date(header.trans_date);

          // Generate using bulletproof service with database-level locking
          const trans_number =
            await this.commonUtilitiesService.generateTransactionNumber({
              transaction_type: "INCENTIVES",
              location_id: header.location_id,
              vendor_id: 0,
              access_key_id,
              format: "{abbr}{key}{year}-{seq:4}",
              reset_per_year: true,
              currentDate: trans_date,
              abbr: location_abbr,
            });

          dataToUpdate.trans_number = trans_number;
          header.trans_number = trans_number;
        }

        await queryRunner.manager.update(TransactionHeader, id, dataToUpdate);

        // Update all related details status
        await queryRunner.manager.update(
          TransactionDetail,
          { transaction_header_id: id },
          { status_id: 4 },
        );

        return header;
      },
      {
        relations: ["location"], // <-- Ipapasa lang ito sa options!
      },
    );

    await this.userAuditTrailCreateService.create(
      {
        service: "transactions",
        method: "postTransaction",
        raw_data: JSON.stringify({ id }),
        description: `Posted transaction header ${id}`,
        status_id: 1,
      },
      user_id,
    );

    // SSE Events
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", id);
      this.sseEventEmitter.emitUpdateSignal("dashboard", id);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }
    return this.findHeaderById(id);
  }

  // Cancel transaction (set status_id to 5)
  async cancelTransaction(id: number, user_id: number, cancel_reason: string) {
    await this.pessimisticLockService.executeWithLock(
      TransactionHeader,
      id,
      async (header, queryRunner) => {
        if (header.status_id === 5) {
          throw new BadRequestException(
            "Transaction header is already cancelled.",
          );
        }

        // Update header status
        await queryRunner.manager.update(TransactionHeader, id, {
          status_id: 5,
          updated_by: user_id,
          cancel_reason,
        });

        // Update all related details status
        await queryRunner.manager.update(
          TransactionDetail,
          { transaction_header_id: id },
          { status_id: 5 },
        );

        return header;
      },
    );

    await this.userAuditTrailCreateService.create(
      {
        service: "transactions",
        method: "cancelTransaction",
        raw_data: JSON.stringify({ id }),
        description: `Cancelled transaction header ${id}, with reason: ${cancel_reason}`,
        status_id: 1,
      },
      user_id,
    );

    // SSE Events
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", id);
      this.sseEventEmitter.emitUpdateSignal("dashboard", id);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }
    return this.findHeaderById(id);
  }

  // Revert transaction (set status_id to 3)
  async revertTransaction(id: number, user_id: number, undo_reason: string) {
    const header = await this.headerRepo.findOne({
      where: {
        id,
      },
    });
    if (!header) {
      throw new Error("Transaction header not found.");
    }
    if (header.status_id === 3) {
      throw new Error("Transaction is already reverted.");
    }
    const duplicate = await this.headerRepo.findOne({
      where: {
        location_id: header.location_id,
        trans_date: header.trans_date,
        access_key_id: header.access_key_id,
        status_id: Not(5),
        id: Not(id),
      },
    });
    if (duplicate) {
      throw new Error(
        `A transaction already exists for this location, date: ${formatDateToMonthYear(header.trans_date)}, (not cancelled).`,
      );
    }
    // Update header status
    await this.headerRepo.update(id, {
      status_id: 3,
      updated_by: user_id,
      undo_reason,
    });
    await this.userAuditTrailCreateService.create(
      {
        service: "transactions",
        method: "revertTransaction",
        raw_data: JSON.stringify({ id }),
        description: `Reverted transaction header ${id}, with reason: ${undo_reason}`,
        status_id: 1,
      },
      user_id,
    );
    // Update all related details status
    await this.detailRepo.update(
      { transaction_header_id: id },
      { status_id: 3 },
    );
    // SSE Events
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", id);
      this.sseEventEmitter.emitUpdateSignal("dashboard", id);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }
    return this.findHeaderById(id);
  }

  async toggleBulkStatusOld(
    ids: number[],
    status_id: number,
    user_id: number,
    reason?: string,
  ): Promise<any[]> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No transaction IDs provided");
    }

    // 1. FETCH ALL HEADERS IN A SINGLE QUERY
    const headers = await this.headerRepo.find({
      where: { id: In(ids) },
      relations: ["location"],
    });

    if (headers.length === 0) {
      throw new BadRequestException(
        "No valid transactions found for given IDs",
      );
    }

    // Filter out records that are already in the target status
    const eligibleHeaders = headers.filter((h) => h.status_id !== status_id);
    if (eligibleHeaders.length === 0) {
      return headers; // Return unchanged if all were already in target status
    }

    const eligibleIds = eligibleHeaders.map((h) => h.id);

    // 2. VALIDATION CHECKS (Status 4 - Posted & Status 3 - Reverted)
    if (status_id === 4 || status_id === 3) {
      // -------------------------------------------------------------
      // A. IN-MEMORY CHECK: Prevent duplicates WITHIN the batch itself
      // -------------------------------------------------------------
      // Store key -> user-facing identifier string (trans_number or fallback ID)
      const seenKeys = new Map<string, string>();

      for (const header of eligibleHeaders) {
        // Create a unique composite key for location + date + key
        const key = `${header.location_id}_${header.trans_date}_${header.access_key_id}`;

        // Resolve user-facing display label: trans_number if set, otherwise ID
        const currentDisplayId = header.trans_number || header.id.toString();

        if (seenKeys.has(key)) {
          const previousDisplayId = seenKeys.get(key);
          throw new BadRequestException(
            `Bulk operation rejected: Transaction #${currentDisplayId} and Transaction #${previousDisplayId} in your selection belong to the same location, date (${formatDateToMonthYear(
              header.trans_date,
            )}), and access key. You cannot activate both at the same time.`,
          );
        }

        // Map the composite key to the formatted string representation
        seenKeys.set(key, currentDisplayId);
      }

      // -------------------------------------------------------------
      // B. DATABASE CHECK: Prevent duplicates against EXISTING DB records
      // -------------------------------------------------------------
      const duplicateCriteria = eligibleHeaders.map((h) => ({
        location_id: h.location_id,
        trans_date: h.trans_date,
        access_key_id: h.access_key_id,
        status_id: status_id === 4 ? 4 : Not(5),
        id: Not(In(eligibleIds)), // Exclude current batch items
      }));

      const duplicates = await this.headerRepo.find({
        where: duplicateCriteria,
        relations: ["location"],
      });

      if (duplicates.length > 0) {
        let exceptionMessage = `Bulk transaction operation rejected: A transaction already exists for location ${duplicates[0].location?.location_name || duplicates[0].location_id} on date ${formatDateToMonthYear(duplicates[0].trans_date)}.`;
        if (status_id === 4) {
          exceptionMessage += ` (already posted).`;
        } else if (status_id === 3) {
          exceptionMessage += ` (not cancelled).`;
        }
        throw new BadRequestException(exceptionMessage);
      }
    }

    // 3. PROCESS SPECIAL LOGIC (e.g., Transaction Number Generation for Posted Status)
    const headersNeedingTransNumber = eligibleHeaders.filter(
      (h) => status_id === 4 && !h.trans_number,
    );

    // Update trans_number individually ONLY for records that need generation
    for (const header of headersNeedingTransNumber) {
      const location_abbr = header.location?.location_abbr || "LOC";
      const trans_date = new Date(header.trans_date);

      const trans_number =
        await this.commonUtilitiesService.generateTransactionNumber({
          transaction_type: "INCENTIVES",
          location_id: header.location_id,
          vendor_id: 0,
          access_key_id: header.access_key_id,
          format: "{abbr}{key}{year}-{seq:4}",
          reset_per_year: true,
          currentDate: trans_date,
          abbr: location_abbr,
        });

      // Individual update for auto-numbered headers
      await this.headerRepo.update(header.id, { trans_number });
    }

    // 4. BATCH UPDATE HEADERS (Single Query)
    const headerUpdatePayload: Record<string, any> = {
      status_id,
      updated_by: user_id,
    };

    if (status_id === 5 && reason) {
      headerUpdatePayload.cancel_reason = reason;
    } else if (status_id === 3 && reason) {
      headerUpdatePayload.undo_reason = reason;
    }

    await this.headerRepo.update({ id: In(eligibleIds) }, headerUpdatePayload);

    // 5. BATCH UPDATE DETAILS (Single Query)
    await this.detailRepo.update(
      { transaction_header_id: In(eligibleIds) },
      { status_id },
    );

    // 6. BATCH AUDIT TRAIL INSERTION
    const auditEntries = eligibleIds.map((id) => ({
      service: "transactions",
      method: "toggleBulkStatus",
      raw_data: JSON.stringify({ id, status_id, reason }),
      description: `Bulk updated status of transaction #${id} to status_id ${status_id}${
        reason ? ` with reason: ${reason}` : ""
      }`,
      status_id: 1,
      created_by: user_id,
    }));

    await this.userAuditTrailCreateService.bulkCreate(auditEntries, user_id);

    // 7. SINGLE REAL-TIME SSE EMISSION
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", 0);
      this.sseEventEmitter.emitUpdateSignal("dashboard", 0);
    } catch (err) {
      logger.error("SSE bulk event failed:", err);
    }

    // Return refreshed header data
    return this.headerRepo.find({
      where: { id: In(eligibleIds) },
      relations: ["location"],
    });
  }

  async toggleBulkStatus1(
    ids: number[],
    status_id: number,
    user_id: number,
    reason?: string,
  ): Promise<{
    successfulIds: number[];
    failedItems: { id: number; trans_number?: string; reason: string }[];
  }> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No transaction IDs provided");
    }

    // 1. Fetch headers
    const headers = await this.headerRepo.find({
      where: { id: In(ids) },
      relations: ["location"],
    });

    const failedItems: { id: number; trans_number?: string; reason: string }[] =
      [];
    const validHeadersMap = new Map<number, (typeof headers)[0]>();

    // Filter out items already in target status
    const eligibleHeaders = headers.filter((h) => h.status_id !== status_id);

    // 2. IN-MEMORY VALIDATION (Detect batch duplicates)
    if (status_id === 4 || status_id === 3) {
      const seenKeys = new Map<string, { id: number; trans_number?: string }>();

      for (const header of eligibleHeaders) {
        const key = `${header.location_id}_${header.trans_date}_${header.access_key_id}`;
        const currentDisplayId = header.trans_number || header.id.toString();

        if (seenKeys.has(key)) {
          const previous = seenKeys.get(key)!;
          failedItems.push({
            id: header.id,
            trans_number: header.trans_number,
            reason: `Conflicts with duplicate Transaction #${previous.trans_number || previous.id} in current selection batch.`,
          });
        } else {
          seenKeys.set(key, {
            id: header.id,
            trans_number: header.trans_number,
          });
          validHeadersMap.set(header.id, header);
        }
      }
    } else {
      // If status is Cancelled (5), all eligible are valid
      eligibleHeaders.forEach((h) => validHeadersMap.set(h.id, h));
    }

    const validHeaders = Array.from(validHeadersMap.values());
    const validIds = validHeaders.map((h) => h.id);

    if (validIds.length === 0) {
      return { successfulIds: [], failedItems };
    }

    // 3. DATABASE VALIDATION (Check against external active DB records)
    let finalValidHeaders = validHeaders;

    if (status_id === 4 || status_id === 3) {
      const duplicateCriteria = validHeaders.map((h) => ({
        location_id: h.location_id,
        trans_date: h.trans_date,
        access_key_id: h.access_key_id,
        status_id: status_id === 4 ? 4 : Not(5),
        id: Not(In(ids)), // Ignore all input batch IDs
      }));

      const dbDuplicates = await this.headerRepo.find({
        where: duplicateCriteria,
      });

      if (dbDuplicates.length > 0) {
        // Find matching items and push to failed list
        const dbDupKeys = new Set(
          dbDuplicates.map(
            (d) => `${d.location_id}_${d.trans_date}_${d.access_key_id}`,
          ),
        );

        finalValidHeaders = validHeaders.filter((h) => {
          const key = `${h.location_id}_${h.trans_date}_${h.access_key_id}`;
          if (dbDupKeys.has(key)) {
            failedItems.push({
              id: h.id,
              trans_number: h.trans_number,
              reason: `Conflicts with existing active record in the database for date ${formatDateToMonthYear(h.trans_date)}.`,
            });
            return false;
          }
          return true;
        });
      }
    }

    const finalValidIds = finalValidHeaders.map((h) => h.id);

    if (finalValidIds.length > 0) {
      // 4. GENERATE TRANSACTION NUMBERS FOR POSTED STATUS
      const headersNeedingTransNumber = finalValidHeaders.filter(
        (h) => status_id === 4 && !h.trans_number,
      );

      for (const header of headersNeedingTransNumber) {
        const location_abbr = header.location?.location_abbr || "LOC";
        const trans_date = new Date(header.trans_date);

        const trans_number =
          await this.commonUtilitiesService.generateTransactionNumber({
            transaction_type: "INCENTIVES",
            location_id: header.location_id,
            vendor_id: 0,
            access_key_id: header.access_key_id,
            format: "{abbr}{key}{year}-{seq:4}",
            reset_per_year: true,
            currentDate: trans_date,
            abbr: location_abbr,
          });

        await this.headerRepo.update(header.id, { trans_number });
      }

      // 5. BATCH DB UPDATES
      const headerUpdatePayload: Record<string, any> = {
        status_id,
        updated_by: user_id,
      };

      if (status_id === 5 && reason) headerUpdatePayload.cancel_reason = reason;
      if (status_id === 3 && reason) headerUpdatePayload.undo_reason = reason;

      await this.headerRepo.update(
        { id: In(finalValidIds) },
        headerUpdatePayload,
      );
      await this.detailRepo.update(
        { transaction_header_id: In(finalValidIds) },
        { status_id },
      );

      // 6. REAL-TIME SIGNAL
      try {
        this.sseEventEmitter.emitUpdateSignal("transactions", 0);
        this.sseEventEmitter.emitUpdateSignal("dashboard", 0);
      } catch (err) {
        logger.error("SSE bulk event failed:", err);
      }
    }

    return {
      successfulIds: finalValidIds,
      failedItems,
    };
  }

  async toggleBulkStatus(
    ids: number[],
    status_id: number,
    user_id: number,
    reason?: string,
  ): Promise<any[]> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No transaction IDs provided");
    }

    const eligibleIds: number[] = [];

    await this.pessimisticLockService.executeWithBulkLock(
      TransactionHeader,
      ids,
      async (headers, queryRunner) => {
        // Filter out headers already in the target status
        const eligibleHeaders = headers.filter((h) => h.status_id !== status_id);
        if (eligibleHeaders.length === 0) {
          return headers; // Return unchanged if all items are already in target status
        }

        eligibleIds.push(...eligibleHeaders.map((h) => h.id));
        const conflictDetails: string[] = [];

        // 2. VALIDATION CHECKS (Posting = 4, Reverting = 3)
        if (status_id === 4 || status_id === 3) {
          // A. IN-MEMORY CHECK: Collect duplicates WITHIN the batch
          const seenKeys = new Map<string, string>();

          for (const header of eligibleHeaders) {
            const key = `${header.location_id}_${header.trans_date}_${header.access_key_id}`;
            const currentDisplay = header.trans_number || `ID ${header.id}`;

            if (seenKeys.has(key)) {
              const previousDisplay = seenKeys.get(key);
              conflictDetails.push(
                `Transaction #${currentDisplay} conflicts with Transaction #${previousDisplay} in your selection (Location ID: ${header.location_id}, Date: ${formatDateToMonthYear(header.trans_date)}).`,
              );
            } else {
              seenKeys.set(key, currentDisplay);
            }
          }

          // B. DATABASE CHECK: Collect duplicates against EXISTING records
          const duplicateCriteria = eligibleHeaders.map((h) => ({
            location_id: h.location_id,
            trans_date: h.trans_date,
            access_key_id: h.access_key_id,
            status_id: status_id === 4 ? 4 : Not(5),
            id: Not(In(eligibleIds)), // Exclude all batch IDs
          }));

          const dbDuplicates = await queryRunner.manager.find(TransactionHeader, {
            where: duplicateCriteria,
          });

          if (dbDuplicates.length > 0) {
            for (const dup of dbDuplicates) {
              let exceptionMessage = `Bulk transaction operation rejected: A transaction already exists for location ID ${dup.location_id} on date ${formatDateToMonthYear(dup.trans_date)}.`;
              if (status_id === 4) {
                exceptionMessage += ` (already posted).`;
              } else if (status_id === 3) {
                exceptionMessage += ` (not cancelled).`;
              }
              conflictDetails.push(exceptionMessage);
            }
          }

          // C. THROW EXCEPTION IF ANY CONFLICTS EXIST
          if (conflictDetails.length > 0) {
            throw new BadRequestException({
              message:
                `Bulk operation rejected due to the following conflicts:\n${conflictDetails.join("\n")}` ||
                "Bulk operation rejected due to conflicts.",
              errors: conflictDetails,
            });
          }
        }

        // 3. GENERATE TRANSACTION NUMBERS FOR POSTED STATUS (if missing)
        const headersNeedingTransNumber = eligibleHeaders.filter(
          (h) => status_id === 4 && !h.trans_number,
        );

        if (headersNeedingTransNumber.length > 0) {
          const locIds = [
            ...new Set(
              headersNeedingTransNumber
                .map((h) => h.location_id)
                .filter(Boolean),
            ),
          ];
          const locations =
            locIds.length > 0
              ? await queryRunner.manager.find(Location, {
                  where: { id: In(locIds) },
                })
              : [];
          const locMap = new Map(locations.map((l) => [l.id, l.location_abbr]));

          for (const header of headersNeedingTransNumber) {
            const location_abbr = locMap.get(header.location_id) || "LOC";
            const trans_date = new Date(header.trans_date);

            const trans_number =
              await this.commonUtilitiesService.generateTransactionNumber({
                transaction_type: "INCENTIVES",
                location_id: header.location_id,
                vendor_id: 0,
                access_key_id: header.access_key_id,
                format: "{abbr}{key}{year}-{seq:4}",
                reset_per_year: true,
                currentDate: trans_date,
                abbr: location_abbr,
              });

            header.trans_number = trans_number;
            await queryRunner.manager.update(TransactionHeader, header.id, {
              trans_number,
            });
          }
        }

        // 4. BATCH DB UPDATE FOR HEADERS
        const headerUpdatePayload: Record<string, any> = {
          status_id,
          updated_by: user_id,
        };

        if (status_id === 5 && reason) headerUpdatePayload.cancel_reason = reason;
        if (status_id === 3 && reason) headerUpdatePayload.undo_reason = reason;

        await queryRunner.manager.update(
          TransactionHeader,
          { id: In(eligibleIds) },
          headerUpdatePayload,
        );

        // 5. BATCH DB UPDATE FOR DETAILS
        await queryRunner.manager.update(
          TransactionDetail,
          { transaction_header_id: In(eligibleIds) },
          { status_id },
        );

        return headers;
      },
      // Note: NO relations passed! Completely clean and fast for bulk operations (even 100+ records)
    );

    // 6. SSE EMISSION
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", 0);
      this.sseEventEmitter.emitUpdateSignal("dashboard", 0);
    } catch (err) {
      logger.error("SSE bulk event failed:", err);
    }

    // Return updated records
    const resultIds = eligibleIds.length > 0 ? eligibleIds : ids;
    return this.headerRepo.find({
      where: { id: In(resultIds) },
      relations: ["location"],
    });
  }

  // DETAIL CRUD
  async createDetail(dto: CreateTransactionDetailDto) {
    return this.detailRepo.save(dto);
  }

  async findAllDetails(headerId?: number) {
    if (headerId) {
      return this.detailRepo.find({
        where: { transaction_header_id: headerId },
        relations: ["warehouse", "status", "transaction_header"],
      });
    }
    return this.detailRepo.find({
      relations: ["warehouse", "status", "transaction_header"],
    });
  }

  async findDetailById(id: number) {
    return this.detailRepo.findOne({
      where: { id },
      relations: ["warehouse", "status", "transaction_header"],
    });
  }

  async updateDetail(id: number, dto: UpdateTransactionDetailDto) {
    await this.detailRepo.update(id, dto);
    // SSE Events
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", id);
      this.sseEventEmitter.emitUpdateSignal("dashboard", id);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }
    return this.findDetailById(id);
  }

  async removeDetail(id: number) {
    return this.detailRepo.delete(id);
  }

  /**
   * Create transaction headers and details for multiple locations by merging sales_budget_transactions and sales_transactions
   * @param dto { location_ids, trans_date, created_by, access_key_id }
   */
  async createTransaction(dto: {
    location_ids: number[];
    trans_date: string;
    created_by: number;
    access_key_id: number;
    user_id?: number;
    role_id?: number;
  }) {
    const {
      location_ids,
      trans_date,
      created_by,
      access_key_id,
      user_id,
      role_id,
    } = dto;
    // Validate allowed locations for user
    let allowedLocationIds: number[] | undefined = undefined;
    if (user_id && role_id) {
      allowedLocationIds =
        await this.commonUtilitiesService.getUserAllowedLocationIds(
          user_id,
          role_id,
          access_key_id,
        );
    }
    const filteredLocationIds = allowedLocationIds
      ? location_ids.filter((id) => allowedLocationIds.includes(id))
      : location_ids;
    if (filteredLocationIds.length === 0) {
      throw new Error(
        "You are not allowed to create transactions for the selected locations.",
      );
    }

    if (
      !Array.isArray(filteredLocationIds) ||
      filteredLocationIds.length === 0
    ) {
      throw new Error("location_ids must be a non-empty array.");
    }
    // 0. Batch check for duplicates (not cancelled)
    const existingHeaders = await this.headerRepo.find({
      where: filteredLocationIds.map((location_id) => ({
        location_id,
        trans_date,
        access_key_id,
        status_id: Not(5),
      })),
      relations: ["location", "status"],
    });
    const existingMap = new Map(existingHeaders.map((h) => [h.location_id, h]));
    const results = [];
    for (const location_id of filteredLocationIds) {
      if (existingMap.has(location_id)) {
        const existing = existingMap.get(location_id);
        results.push({
          location_id,
          location_name: existing.location?.location_name || null,
          status: "skipped",
          reason: `A transaction already exists for location: ${
            existing.location?.location_name || location_id
          }, date: ${trans_date}, status: ${
            existing.status?.status_name || existing.status_id
          }`,
        });
        continue;
      }
      // 1. Get location_code and location_name
      const locationRow = await this.dataSource
        .createQueryBuilder()
        .select([
          "location.id",
          "location.location_code",
          "location.location_name",
        ])
        .from("location", "location")
        .where("location.id = :id", { id: location_id })
        .getRawOne();
      if (!locationRow) {
        results.push({
          location_id,
          location_name: null,
          status: "skipped",
          reason: "Location not found",
        });
        continue;
      }
      const location_code = locationRow.location_location_code;
      const location_name = locationRow.location_location_name;
      // 2. Query sales_budget_transactions
      // Calculate quarter months based on trans_date
      // sales_month is 1-based (1=Jan, 12=Dec)
      const transDateObj = new Date(trans_date);
      const year = transDateObj.getFullYear();
      const month = transDateObj.getMonth() + 1; // 1-based month
      const quarter = Math.floor((month - 1) / 3) + 1;
      const quarterStartMonth = (quarter - 1) * 3 + 1; // 1, 4, 7, 10
      const quarterEndMonth = quarterStartMonth + 2; // 3, 6, 9, 12

      const budgetRows = await this.dataSource.query(
        `
        SELECT
          a.bc_name,
          a.bc_code,
          a.ifs_code,
          a.outlet_name,
          SUM(a.sales_det_qty) as sales_det_qty,
          SUM(a.sales_det_qty_2) as sales_det_qty_2,
          b.category2_id,
          b.category1_id,
          a.sales_month,
	        QUARTER(sales_date) as sales_quarter
        FROM sales_budget_transactions a
        INNER JOIN items b on a.material_code = b.item_code
        INNER JOIN warehouses c on a.ifs_code = c.warehouse_ifs
        LEFT JOIN warehouse_hurdles d ON d.warehouse_id = c.id 
        AND d.hurdle_date = a.sales_date 
        AND d.status_id = 7
        LEFT JOIN warehouse_hurdle_categories e ON e.item_category_id = b.category2_id 
        AND e.warehouse_hurdle_id = d.id 
        AND e.status_id = 7
        WHERE a.status_id = 1 
          AND YEAR(a.sales_date) = ?
          AND QUARTER(a.sales_date) = ?
          AND a.bc_code = ?
        GROUP BY a.bc_code, a.ifs_code, sales_quarter
        ORDER BY a.bc_code
      `,
        [year, quarter, location_code],
      );

      const budgetRowsMonthly = await this.dataSource.query(
        `
        SELECT
          a.bc_name,
          a.bc_code,
          a.ifs_code,
          a.outlet_name,
          SUM(a.sales_det_qty) as sales_det_qty,
          SUM(a.sales_det_qty_2) as sales_det_qty_2,
          b.category2_id,
          b.category1_id,
          a.sales_month,
	        QUARTER(sales_date) as sales_quarter
        FROM sales_budget_transactions a
        INNER JOIN items b on a.material_code = b.item_code
        INNER JOIN warehouses c on a.ifs_code = c.warehouse_ifs
        LEFT JOIN warehouse_hurdles d ON d.warehouse_id = c.id 
        AND d.hurdle_date = a.sales_date 
        AND d.status_id = 7
        LEFT JOIN warehouse_hurdle_categories e ON e.item_category_id = b.category2_id 
        AND e.warehouse_hurdle_id = d.id 
        AND e.status_id = 7
        WHERE a.status_id = 1 
          AND a.sales_date = ?
          AND a.bc_code = ?
        GROUP BY a.bc_code, a.ifs_code, a.sales_month
        ORDER BY a.bc_code
      `,
        [trans_date, location_code],
      );
      // 3. Query sales_transactions
      const salesRows = await this.dataSource.query(
        `
        SELECT
          a.bc_code,
          a.whs_code,
          c.id as warehouse_id,
          c.warehouse_name as whs_name,
          c.warehouse_ifs as warehouse_ifs,
          SUM(a.quantity) AS quantity,
          SUM(a.converted_quantity) AS converted_quantity,
          a.doc_date,
          a.doc_date_month,
          b.category2_id,
          b.category1_id,
          d.ss_hurdle_qty,
          f.warehouse_rate
        FROM sales_transactions a
        INNER JOIN items b ON b.item_code = a.item_code
        INNER JOIN warehouses c ON c.warehouse_ifs = a.whs_code
        LEFT JOIN warehouse_hurdles d ON d.warehouse_id = c.id 
        AND d.hurdle_date = a.doc_date 
        AND d.status_id = 7
        LEFT JOIN warehouse_hurdle_categories e ON e.item_category_id = b.category2_id 
        AND e.warehouse_hurdle_id = d.id 
        AND e.status_id = 7
        LEFT JOIN warehouse_rates f ON f.warehouse_id = c.id 
        AND f.status_id = a.status_id 
        WHERE a.status_id = 1 and a.doc_date = ? and a.bc_code = ?
        GROUP by a.bc_code, a.whs_code, c.id
      `,
        [trans_date, location_code],
      );
      // 4. Merge by whs_code (sales) as base, match to ifs_code (budget)
      const budgetMap = new Map();
      for (const b of budgetRows) {
        budgetMap.set(b.ifs_code, b);
      }
      // Map for monthly budget
      const budgetMonthlyMap = new Map();
      for (const b of budgetRowsMonthly) {
        budgetMonthlyMap.set(b.ifs_code, b);
      }
      const merged = [];
      for (const s of salesRows) {
        const budget = budgetMap.get(s.whs_code);
        const budgetMonthly = budgetMonthlyMap.get(s.whs_code);
        merged.push({
          warehouse_id: s.warehouse_id,
          warehouse_ifs: s.warehouse_ifs,
          warehouse_name: s.whs_name,
          sales_det_qty_2: budget ? Number(budget.sales_det_qty_2) : 0,
          budget_volume_monthly: budgetMonthly
            ? Number(budgetMonthly.sales_det_qty_2)
            : 0,
          converted_qty: Number(s.converted_quantity),
          ss_hurdle_qty: s.ss_hurdle_qty ? Number(s.ss_hurdle_qty) : 0,
          rate: s.warehouse_rate ? Number(s.warehouse_rate) : 0,
        });
      }
      if (!merged.length) {
        results.push({
          location_id,
          location_name,
          status: "skipped",
          reason: "No matching sales data to merge for transaction details.",
        });
        continue;
      }

      // Validate that all warehouses have assigned personnel for this period
      const warehousesWithNoAssignment: Array<{
        warehouse_ifs: string;
        warehouse_name: string;
      }> = [];
      for (const row of merged) {
        const empRecord = await this.dataSource.query(
          `SELECT assigned_ss FROM warehouse_employees WHERE warehouse_id = ? AND assignment_date = ? AND status_id = 1`,
          [row.warehouse_id, trans_date],
        );
        const hasAssignment =
          empRecord && empRecord.length > 0 && empRecord[0].assigned_ss;
        if (!hasAssignment) {
          warehousesWithNoAssignment.push({
            warehouse_ifs: row.warehouse_ifs,
            warehouse_name: row.warehouse_name,
          });
        }
      }

      if (warehousesWithNoAssignment.length > 0) {
        const warehouseList = warehousesWithNoAssignment
          .map((w) => `${w.warehouse_ifs} - ${w.warehouse_name}`)
          .join(", ");

        results.push({
          location_id,
          location_name,
          status: "skipped",
          reason: `The following warehouses have no assigned personnel for this period: ${warehouseList}. Please contact your location admin to assign personnel before creating this transaction.`,
        });

        // Send notification email asynchronously (fire and forget)
        this.sendNoAssignmentNotificationEmails(
          location_id,
          location_name,
          warehousesWithNoAssignment,
          created_by,
          trans_date,
          access_key_id,
        ).catch((err) => {
          logger.error(
            `Background email sending failed for location ${location_name}:`,
            err,
          );
        });

        continue;
      }

      // 5. Insert transaction_header
      const header = await this.headerRepo.save({
        trans_date,
        location_id,
        status_id: 3, // Pending
        created_by,
        access_key_id,
      });
      // 6. Batch insert transaction_details
      const detailEntities = merged.map((row) =>
        this.detailRepo.create({
          transaction_header_id: header.id,
          warehouse_id: row.warehouse_id,
          budget_volume: row.sales_det_qty_2,
          budget_volume_monthly: row.budget_volume_monthly,
          ss_hurdle_qty: row.ss_hurdle_qty,
          sales_qty: row.converted_qty,
          rate: row.rate,
          status_id: 3,
        }),
      );
      await this.detailRepo.save(detailEntities);

      // Update assigned employees on transactional
      await this.dataSource.query(
        `
        UPDATE transaction_details a
        INNER JOIN warehouse_employees b ON a.warehouse_id = b.warehouse_id AND b.assignment_date <= ? AND b.status_id = 1
        SET
          a.assigned_ss = b.assigned_ss,
          a.assigned_ah = b.assigned_ah,
          a.assigned_bch = b.assigned_bch,
          a.assigned_gbch = b.assigned_gbch,
          a.assigned_rh = b.assigned_rh,
          a.assigned_grh = b.assigned_grh
        WHERE b.status_id = 1 AND a.transaction_header_id = ?
      `,
        [trans_date, header.id],
      );

      // Audit trail for transaction creation
      await this.userAuditTrailCreateService.create(
        {
          service: "transactions",
          method: "createTransaction",
          raw_data: JSON.stringify({ header, details: merged }),
          description: `Created transaction header ${header.id} with ${merged.length} details for location ${location_id} (${location_code})`,
          status_id: 1,
        },
        created_by,
      );
      results.push({
        location_id,
        location_name,
        status: "created",
        header_id: header.id,
        details_count: merged.length,
      });
    }
    if (results.length > 0) {
      // SSE Events
      try {
        this.sseEventEmitter.emitCreate("transactions", 0);
        this.sseEventEmitter.emitCreate("dashboard", 0);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }
    }
    return results;
  }

  /**
   * Batch update transaction_details and transaction_headers fields.
   * @param payload { header_updates: [{transaction_header_id, trans_date?}], detail_updates: [{transaction_header_id, rate?, ss_hurdle_qty?, budget_volume?}] }
   */
  async batchUpdateTransactions(payload: {
    header_updates?: Array<{
      transaction_header_id: number;
      trans_date?: string;
    }>;
    detail_updates?: Array<{
      transaction_header_id: number;
      rate?: number;
      ss_hurdle_qty?: number;
      budget_volume?: number;
    }>;
  }) {
    const results = { header_updates: [], detail_updates: [] };
    // 1. Batch update transaction_details
    if (payload.detail_updates && payload.detail_updates.length > 0) {
      for (const upd of payload.detail_updates) {
        const updateFields: any = {};
        if (typeof upd.rate === "number") updateFields.rate = upd.rate;
        if (typeof upd.ss_hurdle_qty === "number")
          updateFields.ss_hurdle_qty = upd.ss_hurdle_qty;
        if (typeof upd.budget_volume === "number")
          updateFields.budget_volume = upd.budget_volume;
        if (Object.keys(updateFields).length > 0) {
          await this.detailRepo.update(
            { transaction_header_id: upd.transaction_header_id },
            updateFields,
          );
          results.detail_updates.push({
            transaction_header_id: upd.transaction_header_id,
            ...updateFields,
          });
        }
      }
    }
    // 2. Batch update transaction_headers (trans_date)
    if (payload.header_updates && payload.header_updates.length > 0) {
      for (const upd of payload.header_updates) {
        if (upd.trans_date) {
          // Get header to update
          const header = await this.headerRepo.findOne({
            where: { id: upd.transaction_header_id },
          });
          if (!header) {
            results.header_updates.push({
              transaction_header_id: upd.transaction_header_id,
              status: "skipped",
              reason: "Header not found",
            });
            continue;
          }
          // Check for duplicate (not cancelled)
          const duplicate = await this.headerRepo.findOne({
            where: {
              location_id: header.location_id,
              trans_date: upd.trans_date,
              access_key_id: header.access_key_id,
              status_id: Not(5),
              id: Not(header.id),
            },
          });
          if (duplicate) {
            results.header_updates.push({
              transaction_header_id: upd.transaction_header_id,
              status: "skipped",
              reason: `A transaction already exists for location: ${header.location_id}, date: ${upd.trans_date}, status: ${duplicate.status_id}`,
            });
            continue;
          }
          await this.headerRepo.update(header.id, {
            trans_date: upd.trans_date,
          });
          results.header_updates.push({
            transaction_header_id: upd.transaction_header_id,
            trans_date: upd.trans_date,
            status: "updated",
          });
        }
      }
    }
    // SSE Events
    try {
      this.sseEventEmitter.emitUpdateSignal("transactions", 0);
      this.sseEventEmitter.emitUpdateSignal("dashboard", 0);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }
    return results;
  }

  /**
   * Generate a report joining transaction_details to warehouse_employees and employees for assigned roles
   * Returns: For each detail, includes assigned employee full names for each warehouse role
   * Optional filters: location_ids (array), trans_date (full date string, e.g. '2025-05-01'), warehouse_id, status_id
   * Now includes region.region_name in the response
   * Now validates allowed locations and access_key based on user JWT
   */
  async generateTransactionReport(filters?: {
    location_ids?: number[];
    trans_date?: string; // format: 'YYYY-MM-DD'
    warehouse_id?: number;
    status_id?: number;
    user_id?: number;
    role_id?: number;
    current_access_key?: number;
  }) {
    // Validate allowed locations for user
    let allowedLocationIds: number[] | undefined = undefined;
    if (filters?.user_id && filters?.role_id) {
      allowedLocationIds =
        await this.commonUtilitiesService.getUserAllowedLocationIds(
          filters.user_id,
          filters.role_id,
          filters.current_access_key,
        );
    }

    // Build query for details with joins to header, warehouse, status, location, region, and employees for assigned roles
    const qb = this.detailRepo
      .createQueryBuilder("detail")
      .leftJoinAndSelect("detail.transaction_header", "header")
      .leftJoinAndSelect("header.location", "location")
      .leftJoinAndSelect("location.region", "region")
      .leftJoinAndSelect("header.status", "status")
      .leftJoinAndSelect("detail.warehouse", "warehouse")
      .leftJoinAndSelect("detail.assignedSs", "assignedSs")
      .leftJoinAndSelect("detail.assignedAh", "assignedAh")
      .leftJoinAndSelect("detail.assignedBch", "assignedBch")
      .leftJoinAndSelect("detail.assignedGbch", "assignedGbch")
      .leftJoinAndSelect("detail.assignedRh", "assignedRh")
      .leftJoinAndSelect("detail.assignedGrh", "assignedGrh");

    // Filter by allowed locations (user)
    if (allowedLocationIds && allowedLocationIds.length > 0) {
      qb.andWhere("header.location_id IN (:...allowedLocationIds)", {
        allowedLocationIds,
      });
    }
    // Filter by current_access_key (user)
    if (filters?.current_access_key) {
      qb.andWhere("header.access_key_id = :access_key_id", {
        access_key_id: filters.current_access_key,
      });
    }
    // Optional filters
    if (filters?.location_ids && filters.location_ids.length > 0) {
      qb.andWhere("header.location_id IN (:...location_ids)", {
        location_ids: filters.location_ids,
      });
    }
    if (filters?.warehouse_id) {
      qb.andWhere("detail.warehouse_id = :warehouse_id", {
        warehouse_id: filters.warehouse_id,
      });
    }
    if (filters?.trans_date) {
      qb.andWhere("header.trans_date = :trans_date", {
        trans_date: filters.trans_date,
      });
    }
    if (filters?.status_id) {
      qb.andWhere("header.status_id = :status_id", {
        status_id: filters.status_id,
      });
    }

    const details = await qb.getMany();
    if (!details.length) return [];

    // Build report using employee names for assigned roles
    const report = details.map((detail) => {
      const header = detail.transaction_header;
      return {
        detail_id: detail.id,
        transaction_header_id: detail.transaction_header_id,
        warehouse_id: detail.warehouse_id,
        warehouse_ifs: detail.warehouse?.warehouse_ifs,
        warehouse_name: detail.warehouse?.warehouse_name,
        budget_volume: detail.budget_volume,
        budget_volume_monthly: detail.budget_volume_monthly,
        sales_qty: detail.sales_qty,
        ss_hurdle_qty: detail.ss_hurdle_qty,
        rate: detail.rate,
        details_status_id: detail.status_id,
        assigned_ss_name: detail.assignedSs
          ? `${detail.assignedSs.employee_first_name} ${detail.assignedSs.employee_last_name}`
          : null,
        assigned_ah_name: detail.assignedAh
          ? `${detail.assignedAh.employee_first_name} ${detail.assignedAh.employee_last_name}`
          : null,
        assigned_bch_name: detail.assignedBch
          ? `${detail.assignedBch.employee_first_name} ${detail.assignedBch.employee_last_name}`
          : null,
        assigned_gbch_name: detail.assignedGbch
          ? `${detail.assignedGbch.employee_first_name} ${detail.assignedGbch.employee_last_name}`
          : null,
        assigned_rh_name: detail.assignedRh
          ? `${detail.assignedRh.employee_first_name} ${detail.assignedRh.employee_last_name}`
          : null,
        assigned_grh_name: detail.assignedGrh
          ? `${detail.assignedGrh.employee_first_name} ${detail.assignedGrh.employee_last_name}`
          : null,
        // Transaction header info
        trans_number: header?.trans_number,
        location_name: header?.location?.location_name,
        location_abbr: header?.location?.location_abbr,
        location_id: header?.location_id,
        trans_date: header?.trans_date,
        trans_year: header?.trans_date
          ? new Date(header.trans_date).getFullYear()
          : null,
        status_name: header?.status?.status_name,
        status_id: header?.status_id,
        region_name: header?.location?.region?.region_name || null,
      };
    });
    return report;
  }

  /**
   * Send notification emails to location's users (OSA/OSS/BCH) about warehouses with no personnel assignment.
   * Fires asynchronously (non-blocking) and logs audit trail for tracking.
   * @param locationId - Location where no assignment was found
   * @param locationName - Display name of location
   * @param warehousesWithNoAssignment - Array of warehouses with issues
   * @param createdBy - User ID initiating the transaction
   */
  private async sendNoAssignmentNotificationEmails(
    locationId: number,
    locationName: string,
    warehousesWithNoAssignment: Array<{
      warehouse_ifs: string;
      warehouse_name: string;
    }>,
    createdBy: number,
    periodDate: string, // YYYY-MM-DD format (e.g., "2026-05-01")
    accessKeyId?: number,
  ): Promise<void> {
    try {
      const queryParams: any[] = [locationId, PERSONNEL_NOTIFICATION_ROLE_IDS];
      let accessKeyFilter = "";
      if (accessKeyId) {
        accessKeyFilter = " AND ul.access_key_id = ?";
        queryParams.push(accessKeyId);
      }

      // Query active users in this location with specified role_ids
      const recipients = await this.dataSource.query(
        `
        SELECT DISTINCT u.id, u.first_name, u.email
        FROM users u
        INNER JOIN user_locations ul ON u.id = ul.user_id
        WHERE ul.location_id = ?
          AND ul.role_id IN (?)
          ${accessKeyFilter}
          AND u.status_id = 1
          AND ul.status_id = 1
        ORDER BY u.first_name ASC
      `,
        queryParams,
      );

      if (!recipients || recipients.length === 0) {
        // Log that no recipients found
        await this.userAuditTrailCreateService.create(
          {
            service: "transactions",
            method: "sendNoAssignmentNotificationEmails",
            raw_data: JSON.stringify({
              location_id: locationId,
              location_name: locationName,
              warehouse_count: warehousesWithNoAssignment.length,
            }),
            description: `Store personnel assignment notification skipped for location ${locationName}: no active recipients found with specified role IDs`,
            status_id: 1,
          },
          createdBy,
        );
        return;
      }

      // Build subject with month/year
      const monthYear = formatDateToMonthYear(periodDate);

      // Generate email HTML
      const emailHtml = this.emailService.generateNoPersonnelAssignmentEmail({
        locationName,
        monthYear,
        warehousesWithNoAssignment,
      });

      // Build recipient email list (comma-separated for CC)
      const recipientEmails = recipients.map((r) => r.email).join(",");

      const subject = `Action Required: Missing Store Personnel Assignment - ${locationName} (${monthYear})`;

      // Send single email to all recipients
      await this.emailService.sendMail({
        to: recipientEmails,
        subject,
        html: emailHtml,
      });

      // Log successful email sending
      await this.userAuditTrailCreateService.create(
        {
          service: "transactions",
          method: "sendNoAssignmentNotificationEmails",
          raw_data: JSON.stringify({
            location_id: locationId,
            location_name: locationName,
            recipient_count: recipients.length,
            warehouse_count: warehousesWithNoAssignment.length,
            recipients: recipients
              .map((r) => `${r.first_name} (${r.email})`)
              .join("; "),
          }),
          description: `Sent store personnel assignment notification for location ${locationName} to ${recipients.length} recipient(s)`,
          status_id: 1,
        },
        createdBy,
      );
    } catch (error) {
      // Log email sending failure with reason
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      await this.userAuditTrailCreateService.create(
        {
          service: "transactions",
          method: "sendNoAssignmentNotificationEmails",
          raw_data: JSON.stringify({
            location_id: locationId,
            location_name: locationName,
            warehouse_count: warehousesWithNoAssignment.length,
            error: errorMessage,
          }),
          description: `Failed to send store personnel assignment notification for location ${locationName}: ${errorMessage}`,
          status_id: 1,
        },
        createdBy,
      );
      logger.error(
        `Failed to send store personnel notification email for location ${locationName}:`,
        error,
      );
    }
  }
}
