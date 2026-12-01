import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Inject,
} from "@nestjs/common";

import { InjectRepository } from "@nestjs/typeorm";
import { Repository, Not } from "typeorm";

import { ApprovalStagesList } from "src/entities/ApprovalStagesList";

import { UpdateApprovalStagesListDto } from "../dto/UpdateDebitAdviceApprovalDto";

import { UserAuditTrailCreateService } from "../../users/services/user-audit-trail-create.service";

import { ActionLogsService } from "src/modules/actions/services/action-logs.service";

import { SSEEventEmitterHelper } from "../../sse/services/sse-event-emitter.helper";

import logger from "src/config/logger";

import { CacheInvalidationService } from "../../cache/services/cache-invalidation.service";
import { EmailQueueService } from "src/modules/email-queue/services/email-queue.service";
import { Module as ModuleEntity } from "src/entities/Module";
import { PessimisticLockService } from "src/common/pessimistic-lock/pessimistic-lock.service";
@Injectable()
export class ApprovalStagesListService {
  constructor(
    @InjectRepository(ApprovalStagesList)
    private approvalStagesListRepository: Repository<ApprovalStagesList>,
    @InjectRepository(ModuleEntity)
    private moduleRepository: Repository<ModuleEntity>,

    @Inject(UserAuditTrailCreateService)
    private auditTrailService: UserAuditTrailCreateService,

    @Inject(ActionLogsService)
    private actionLogsService: ActionLogsService,

    private sseEventEmitter: SSEEventEmitterHelper,
    private readonly emailQueueService: EmailQueueService,
    private cacheInvalidationService: CacheInvalidationService,
    private readonly pessimisticLockService: PessimisticLockService,
    ) {}

    private readonly module_name = "DEBIT ADVICE APPROVAL";
    private async getModuleName(moduleId: number): Promise<string> {
      const module = await this.moduleRepository.findOne({
        where: {
          id: Number(moduleId),
          status_id: 1,
        },
      });

      if (!module) {
        throw new NotFoundException(
          `Active module with ID '${moduleId}' not found.`,
        );
      }

      return module.module_name;
    }


  async findAll(userId: number): Promise<any[]> {
    const approvals = await this.approvalStagesListRepository
      .createQueryBuilder("approval")

      .leftJoinAndSelect("approval.debitAdvice", "debitAdvice")

      .leftJoinAndSelect("approval.status", "status")

      .leftJoinAndSelect("approval.approver", "approver")

      .leftJoinAndSelect("approval.optionalApprover", "optionalApprover")

      .leftJoinAndSelect("approval.createdBy", "createdBy")
      .leftJoinAndSelect("approval.updatedBy", "updatedBy")
      .where(
        "(approval.approverid = :userId OR approval.approverid_opt = :userId)",
        { userId },
      )
      .andWhere(
        `
        approval.approval_cycle = (
          SELECT MAX(sub.approval_cycle)
          FROM approval_stageslist sub
          WHERE sub.transaction_id = approval.transaction_id
        )
      `,
      )

      .andWhere(
        `
          (
          (
            approval.status_id IN (7,15)
            AND approval.updated_by = :userId
          )

            OR

            (
              approval.status_id = 3
              AND approval.series = (
                SELECT MIN(sub.series)
                FROM approval_stageslist sub
                WHERE sub.transaction_id = approval.transaction_id
                AND sub.status_id = 3
              )
            )
          )
        `,
      )

      .orderBy("approval.id", "DESC")

      .getMany();

    return approvals.map((approval) => ({
      id: approval.id,

      transaction_id: approval.transaction_id,

      document_number: approval.document_number,

      transaction_date: approval.transaction_date,

      series: approval.series,

      approverid: approval.approverid,

      approver_name: approval.approver
        ? `${approval.approver.first_name} ${approval.approver.last_name}`
        : null,

      approverid_opt: approval.approverid_opt,

      optional_approver_name: approval.optionalApprover
        ? `${approval.optionalApprover.first_name} ${approval.optionalApprover.last_name}`
        : null,

      approval_date: approval.approval_date,

      approval_remarks: approval.approval_remarks,

      status_id: approval.status_id,

      status_name: approval.status ? approval.status.status_name : null,

      created_at: approval.created_at,

      updated_at: approval.updated_at,

      created_by: approval.createdBy
        ? `${approval.createdBy.first_name} ${approval.createdBy.last_name}`
        : null,

      updated_by: approval.updatedBy
        ? `${approval.updatedBy.first_name} ${approval.updatedBy.last_name}`
        : null,
    }));
  }

  async getBySearchAndPages(
    page: number,
    pageSize: number,
    search: string,
    statusId: number | string,
    userId: number,
  ) {
    const query = this.approvalStagesListRepository
      .createQueryBuilder("approval")
      .leftJoinAndSelect("approval.debitAdvice", "debitAdvice")
      .leftJoinAndSelect("approval.status", "status")
      .leftJoinAndSelect("approval.approver", "approver")
      .leftJoinAndSelect("approval.optionalApprover", "optionalApprover")
      .leftJoinAndSelect("approval.createdBy", "createdBy")
      .leftJoinAndSelect("approval.updatedBy", "updatedBy")

      .where(
        "(approval.approverid = :userId OR approval.approverid_opt = :userId)",
        { userId },
      ).andWhere(`
      approval.approval_cycle = (
        SELECT MAX(sub.approval_cycle)
        FROM approval_stageslist sub
        WHERE sub.transaction_id = approval.transaction_id
      )
    `).andWhere(`
      (
        (
          approval.status_id IN (7,15)
          AND approval.updated_by = :userId
        )
        OR
        (
          approval.status_id = 3
          AND approval.series = (
            SELECT MIN(sub.series)
            FROM approval_stageslist sub
            WHERE sub.transaction_id = approval.transaction_id
            AND sub.status_id = 3
          )
        )
      )
    `);

    if (search?.trim()) {
      query.andWhere(
        `
    (
      approval.document_number LIKE :search
      OR createdBy.first_name LIKE :search
      OR createdBy.last_name LIKE :search
      OR EXISTS (
        SELECT 1
        FROM debit_advice_line dal
        WHERE dal.header_id = debitAdvice.id
        AND dal.vendor_code LIKE :search
      )
    )
    `,
        {
          search: `%${search.trim()}%`,
        },
      );
    }

    if (statusId) {
      query.andWhere("approval.status_id = :statusId", {
        statusId: Number(statusId),
      });
    }

    query.orderBy("approval.id", "DESC");

    const selectionApprovals = await query
      .clone()
      .select(["approval.id", "approval.transaction_id"])
      .getMany();

    query.skip((page - 1) * pageSize);
    query.take(pageSize);

    const [approvals, totalCount] = await query.getManyAndCount();

    return {
      items: approvals.map((approval) => ({
        id: approval.id,
        transaction_id: approval.transaction_id,
        document_number: approval.document_number,
        transaction_date: approval.transaction_date,
        series: approval.series,
        approverid: approval.approverid,
        approver_name: approval.approver
          ? `${approval.approver.first_name} ${approval.approver.last_name}`
          : null,
        approverid_opt: approval.approverid_opt,
        optional_approver_name: approval.optionalApprover
          ? `${approval.optionalApprover.first_name} ${approval.optionalApprover.last_name}`
          : null,
        approval_date: approval.approval_date,
        approval_remarks: approval.approval_remarks,
        status_id: approval.status_id,
        status_name: approval.status ? approval.status.status_name : null,
        created_at: approval.created_at,
        updated_at: approval.updated_at,
        created_by: approval.createdBy
          ? `${approval.createdBy.first_name} ${approval.createdBy.last_name}`
          : null,
        updated_by: approval.updatedBy
          ? `${approval.updatedBy.first_name} ${approval.updatedBy.last_name}`
          : null,
      })),
      selectionItems: selectionApprovals.map((approval) => ({
        id: approval.id,
        transaction_id: approval.transaction_id,
      })),
      totalCount,
      page,
      pageSize,
    };
  }

  async findOne(id: number): Promise<any> {
    const approval = await this.approvalStagesListRepository.findOne({
      where: { id },

      relations: [
        "debitAdvice",
        "status",
        "createdBy",
        "updatedBy",
        "approver",
        "optionalApprover",
      ],
    });
        if (!approval) {
          throw new NotFoundException(`Approval stage with ID ${id} not found`);
        }
          return approval;
  }

  async update(
    id: number,

    updateDto: UpdateApprovalStagesListDto,

    userId: number,

    createAuditTrail: boolean = true,
  ): Promise<ApprovalStagesList> {
    const saved = await this.pessimisticLockService.executeWithLock(
      ApprovalStagesList,
      id,
      async (approval, queryRunner) => {
        if (updateDto.series && updateDto.transaction_id) {
          const exists = await queryRunner.manager.findOne(ApprovalStagesList, {
            where: {
              transaction_id: updateDto.transaction_id,
              series: updateDto.series,
              id: Not(id),
            },
          });

          if (exists) {
            throw new BadRequestException(
              `Series ${updateDto.series} already exists for this debit advice`,
            );
          }
        }

        Object.assign(approval, updateDto, {
          updated_by: userId,
        });

        return approval;
      },
    );

    // ACTION LOG
    await this.actionLogsService.logAction({
      action_id: 2,

      ref_id: saved.id,

      module_name: this.module_name,

      description: `Updated approval stage`,

      raw_data: JSON.stringify(updateDto),

      created_by: userId,
    });

    // AUDIT TRAIL
    if (createAuditTrail) {
      await this.auditTrailService.create(
        {
          service: "ApprovalStagesListService",

          method: "update",

          raw_data: JSON.stringify(updateDto),

          description: `Updated approval stage id ${id}`,

          status_id: 1,
        },

        userId,
      );
    }

    // SSE EVENTS
    try {
      await this.cacheInvalidationService.invalidateApprovalStagesList();

      this.sseEventEmitter.emitUpdateSignal("approval-stageslist", saved.id);
    } catch (err) {
      logger.error("SSE event failed:", err);
    }

    return saved;
  }

  async remove(id: number): Promise<void> {
    const approval = await this.approvalStagesListRepository.findOne({
      where: { id },
    });

    if (!approval) {
      throw new NotFoundException("Approval stage not found");
    }

    await this.approvalStagesListRepository.remove(approval);
  }

  async toggleStatus(
    id: number,

    userId: number,

    status_id: number,

    approval_remarks?: string,
  ): Promise<any> {
    const approval = await this.pessimisticLockService.executeWithLock(
      ApprovalStagesList,
      id,
      async (approvalRecord, queryRunner) => {
        if (status_id === 15) {
          await queryRunner.manager
            .createQueryBuilder()
            .update(ApprovalStagesList)
            .set({
              status_id: 15,
              approval_remarks: approval_remarks || null,
              approval_date: new Date(),
              updated_by: userId,
            })
            .where("transaction_id = :debitAdviceId", {
              debitAdviceId: approvalRecord.transaction_id,
            })
            .andWhere("approval_cycle = :cycle", {
              cycle: approvalRecord.approval_cycle,
            })
            .andWhere("status_id NOT IN (:...statuses)", {
              statuses: [7, 15],
            })
            .execute();

          approvalRecord.status_id = 15;
          approvalRecord.approval_remarks = approval_remarks || null;
          approvalRecord.approval_date = new Date();
          approvalRecord.updated_by = userId;
        } else {
          approvalRecord.status_id = status_id;
          approvalRecord.approval_remarks = approval_remarks || null;
          approvalRecord.approval_date = new Date();
          approvalRecord.updated_by = userId;
        }

        return approvalRecord;
      },
      {
        expectedStatus: 3, // PENDING only!
        statusErrorMessage:
          "This approval stage has already been approved, rejected, or is no longer pending.",
      },
    );

    const moduleName = await this.getModuleName(approval.module);

    let newStatusName = "Pending";
    
    if (status_id === 7) newStatusName = "Approved";
    else if (status_id === 15) newStatusName = "Rejected";
    else if (status_id === 3) newStatusName = "Pending";

    // AUDIT TRAIL
    await this.auditTrailService.create(
      {
        service: "ApprovalStagesListService",

        method: "toggleStatus",

        raw_data: JSON.stringify({
          id,
          status_id,
        }),

        description: `Toggled approval stage status to ${newStatusName}`,

        status_id: 1,
      },

      userId,
    );

    // ACTION LOG
    const action_id =
      await this.actionLogsService.get_action_id_from_status(status_id);

    await this.actionLogsService.logAction({
      action_id,

      ref_id: id,

      module_name: this.module_name,

      description: `${newStatusName} ${
        approval_remarks ? `with remarks: ${approval_remarks}` : ""
      }`,

      raw_data: JSON.stringify({
        id,
        status_id,
      }),

      created_by: userId,
    });

    // SSE EVENTS
    try {
      await this.cacheInvalidationService.invalidateApprovalStagesList();

      this.sseEventEmitter.emitUpdateSignal("approval-stageslist", id);
    } catch (err) {
      logger.error("[SSE] SSE event failed for update:", err);
    }
    // Notify next approver (background)
    if (status_id === 7) {
      const nextApproval = await this.approvalStagesListRepository.findOne({
        where: {
          transaction_id: approval.transaction_id,
          approval_cycle: approval.approval_cycle,
          status_id: 3,
        },
        order: {
          series: "ASC",
        },
      });

      if (nextApproval) {
        // 1. Send APPROVED email to Maker (background)
        this.emailQueueService
          .enqueue({
            document_number: approval.document_number,
            transaction_id: approval.transaction_id,
            module_name: moduleName,
            trigger_status_id: 7,
            created_by: userId,
            email_subject: `[${moduleName}] APPROVED`,
          })
          .catch((err) => {
            logger.error(
              `Failed to queue email for ${approval.document_number}`,
              err,
            );
          });
        // 2. Send PENDING email to Next Approver (background)
        this.emailQueueService
          .enqueue({
            document_number: approval.document_number,
            transaction_id: approval.transaction_id,
            module_name: moduleName,
            trigger_status_id: 3,
            created_by: userId,
            email_subject: `[${moduleName}] PENDING FOR APPROVAL`,
          })
          .catch((err) => {
            logger.error(
              `Failed to queue PENDING email for ${approval.document_number}`,
              err,
            );
          });
      } else {
        // Last approver -> FINAL APPROVED email (background)
        this.emailQueueService
          .enqueue({
            document_number: approval.document_number,
            transaction_id: approval.transaction_id,
            module_name: moduleName,
            trigger_status_id: 7,
            created_by: userId,
            email_subject: `[${moduleName}] APPROVED`,
          })
          .catch((err) => {
            logger.error(
              `Failed to queue FINAL APPROVED email for ${approval.document_number}`,
              err,
            );
          });
      }
    }

    // Notify maker (background)
    if (status_id === 15) {
      this.emailQueueService
        .enqueue({
          document_number: approval.document_number,
          transaction_id: approval.transaction_id,
          module_name: moduleName,
          trigger_status_id: 15,
          created_by: userId,
          email_subject: `[${moduleName}] RETURNED TO MAKER`,
        })
        .catch((err) => {
          logger.error(
            `Failed to queue RETURN TO MAKER email for ${approval.document_number}`,
            err,
          );
        });
    }
    return this.findOne(id);
  }

  async toggleBulkStatus(
    ids: number[],

    status_id: number,

    userId: number,

    approval_remarks?: string,
  ): Promise<any[]> {
    logger.warn("========== toggleBulkStatus CALLED ==========");
    logger.warn(`ids=${JSON.stringify(ids)}`);
    logger.warn(`status_id=${status_id}`);

    console.trace("toggleBulkStatus");
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No approval stage IDs provided");
    }

    await this.approvalStagesListRepository
      .createQueryBuilder()
      .update()
      .set({
        status_id,

        updated_by: userId,

        approval_remarks: approval_remarks || null,

        approval_date: new Date(),
      })
      .whereInIds(ids)
      .execute();

    let newStatusName = "Pending";

    if (status_id === 7) newStatusName = "Approved";
    else if (status_id === 15) newStatusName = "Rejected";

    const action_id =
      await this.actionLogsService.get_action_id_from_status(status_id);

    for (const id of ids) {
      await this.actionLogsService.logAction({
        action_id,

        ref_id: id,

        module_name: this.module_name,

        description: `${newStatusName}`,

        raw_data: JSON.stringify({
          id,
          status_id,
        }),

        created_by: userId,
      });
    }

    // AUDIT TRAIL
    await this.auditTrailService.create(
      {
        service: "ApprovalStagesListService",

        method: "toggleBulkStatus",

        raw_data: JSON.stringify({
          ids,
          status_id,
        }),

        description: `Bulk updated approval stages`,

        status_id: 1,
      },

      userId,
    );

    // SSE EVENTS
    try {
      await this.cacheInvalidationService.invalidateApprovalStagesList();

      this.sseEventEmitter.emitUpdateSignal("approval-stageslist", 0);
    } catch (err) {
      logger.error("SSE event failed for update:", err);
    }

    if (status_id === 7) {
      for (const approvalId of ids) {
        const approval = await this.approvalStagesListRepository.findOne({
          where: { id: approvalId },
        });

       if (!approval) continue;

       const moduleName = await this.getModuleName(approval.module);

        const nextApproval = await this.approvalStagesListRepository.findOne({
          where: {
            transaction_id: approval.transaction_id,
            approval_cycle: approval.approval_cycle,
            status_id: 3,
          },
          order: {
            series: "ASC",
          },
        });

        try {
          if (nextApproval) {
            // 1. Send APPROVED email to Maker
            // Send APPROVED email in background
            this.emailQueueService
              .enqueue({
                document_number: approval.document_number,
                transaction_id: approval.transaction_id,
                module_name: moduleName,
                trigger_status_id: 7,
                created_by: userId,
                email_subject: `[${moduleName}] APPROVED - Document No: ${approval.document_number}`,
              })
              .catch((err) => {
                logger.error(
                  `Failed to queue APPROVED email for ${approval.document_number}`,
                  err,
                );
              });

            // Send PENDING email in background

            this.emailQueueService
              .enqueue({
                document_number: approval.document_number,
                transaction_id: approval.transaction_id,
                module_name: moduleName,
                trigger_status_id: 3,
                created_by: userId,
                email_subject: `[${moduleName}] PENDING FOR APPROVAL - Document No: ${approval.document_number}`,
              })
              .catch((err) => {
                logger.error(
                  `Failed to queue PENDING email for ${approval.document_number}`,
                  err,
                );
              });
          } else {
            // Last approver
            this.emailQueueService
              .enqueue({
                document_number: approval.document_number,
                transaction_id: approval.transaction_id,
                module_name: moduleName,
                trigger_status_id: 7,
                created_by: userId,
                email_subject: `[${moduleName}] FINAL APPROVED - Document No: ${approval.document_number}`,
              })
              .catch((err) => {
                logger.error(
                  `Failed to queue FINAL APPROVED email for ${approval.document_number}`,
                  err,
                );
              });
          }
        } catch (err) {
          logger.error(
            `Bulk approval email failed for ${approval.document_number}`,
            err,
          );
        }
      }
    }

    return Promise.all(ids.map((id) => this.findOne(id)));
  }

  async findOneHistory(ref_id: number) {
    // const module_id = 17;
    return this.actionLogsService.findPerModuleRefID(this.module_name, ref_id);
  }
}
