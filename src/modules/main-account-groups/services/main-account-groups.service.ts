import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, In } from "typeorm";
import { MainAccountGroup } from "src/entities/MainAccountGroup";
import { CreateMainAccountGroupDto } from "../dto/CreateMainAccountGroupDto";
import { UpdateMainAccountGroupDto } from "../dto/UpdateMainAccountGroupDto";
import { UserAuditTrailCreateService } from "src/modules/users/services/user-audit-trail-create.service";
import { SSEEventEmitterHelper } from "src/modules/sse/services/sse-event-emitter.helper";
import { STATUS_IDS, STATUS_NAMES } from "src/constants/customConstants";
import logger from "src/config/logger";

@Injectable()
export class MainAccountGroupsService {
  private readonly defaultRelations = [
    "status",
    "createdBy",
    "updatedBy",
    "accessKey",
  ];

  constructor(
    @InjectRepository(MainAccountGroup)
    private mainAccountGroupsRepository: Repository<MainAccountGroup>,
    private auditTrailService: UserAuditTrailCreateService,
    private sseEventEmitter: SSEEventEmitterHelper,
  ) {}

  private formatMainAccountGroup(mag: MainAccountGroup): any {
    return {
      id: mag.id,
      main_account_group_name: mag.main_account_group_name,
      main_account_group_abbr: mag.main_account_group_abbr,
      status_id: mag.status_id,
      status_name: mag.status
        ? mag.status.status_name
        : STATUS_NAMES[mag.status_id] ?? null,
      access_key_id: mag.access_key_id,
      access_key_name: mag.accessKey ? mag.accessKey.access_key_name : null,
      created_at: mag.created_at,
      created_by: mag.created_by,
      updated_by: mag.updated_by,
      modified_at: mag.modified_at,
      created_user: mag.createdBy
        ? `${mag.createdBy.first_name} ${mag.createdBy.last_name}`
        : null,
      updated_user: mag.updatedBy
        ? `${mag.updatedBy.first_name} ${mag.updatedBy.last_name}`
        : null,
    };
  }

  async findAll(accessKeyId?: number, statusId?: number): Promise<any[]> {
    const where: any = {};
    if (accessKeyId !== undefined) {
      where.access_key_id = accessKeyId;
    }
    if (statusId !== undefined) {
      where.status_id = statusId;
    }

    const groups = await this.mainAccountGroupsRepository.find({
      where,
      relations: this.defaultRelations,
      order: { main_account_group_name: "ASC" },
    });

    return groups.map((g) => this.formatMainAccountGroup(g));
  }

  async findOne(id: number, accessKeyId?: number): Promise<any> {
    const where: any = { id };
    if (accessKeyId !== undefined) {
      where.access_key_id = accessKeyId;
    }

    const group = await this.mainAccountGroupsRepository.findOne({
      where,
      relations: this.defaultRelations,
    });

    if (!group) {
      throw new NotFoundException(`Main Account Group with ID ${id} not found`);
    }

    return this.formatMainAccountGroup(group);
  }

  async create(
    createDto: CreateMainAccountGroupDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const resolvedAccessKeyId = createDto.access_key_id ?? accessKeyId ?? null;

    const existing = await this.mainAccountGroupsRepository.findOne({
      where: {
        main_account_group_name: createDto.main_account_group_name.trim(),
        ...(resolvedAccessKeyId ? { access_key_id: resolvedAccessKeyId } : {}),
      },
    });

    if (existing) {
      throw new BadRequestException(
        `Main Account Group with name '${createDto.main_account_group_name}' already exists for this access key.`,
      );
    }

    const newGroup = this.mainAccountGroupsRepository.create({
      main_account_group_name: createDto.main_account_group_name.trim(),
      main_account_group_abbr: createDto.main_account_group_abbr
        ? createDto.main_account_group_abbr.trim()
        : null,
      status_id: createDto.status_id ?? STATUS_IDS.ACTIVE,
      access_key_id: resolvedAccessKeyId as any,
      created_by: userId,
      updated_by: userId,
    });

    const saved = await this.mainAccountGroupsRepository.save(newGroup);

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsService",
        method: "create",
        raw_data: JSON.stringify(createDto),
        description: `Created main account group: ${saved.main_account_group_name}`,
        status_id: 1,
      },
      userId,
    );

    try {
      this.sseEventEmitter.emitCreateSignal("main_account_groups", saved.id);
    } catch (err) {
      logger.error("SSE event failed for create main account group:", err);
    }

    return this.findOne(saved.id, resolvedAccessKeyId ?? undefined);
  }

  async update(
    id: number,
    updateDto: UpdateMainAccountGroupDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const group = await this.mainAccountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Main Account Group with ID ${id} not found`);
    }

    const resolvedAccessKeyId =
      updateDto.access_key_id ?? group.access_key_id ?? accessKeyId ?? null;

    if (updateDto.main_account_group_name) {
      const trimmedName = updateDto.main_account_group_name.trim();
      const existing = await this.mainAccountGroupsRepository.findOne({
        where: {
          main_account_group_name: trimmedName,
          ...(resolvedAccessKeyId
            ? { access_key_id: resolvedAccessKeyId }
            : {}),
        },
      });

      if (existing && existing.id !== id) {
        throw new BadRequestException(
          `Main Account Group with name '${trimmedName}' already exists for this access key.`,
        );
      }
    }

    const updatePayload: any = {
      updated_by: userId,
    };

    if (updateDto.main_account_group_name !== undefined) {
      updatePayload.main_account_group_name =
        updateDto.main_account_group_name.trim();
    }
    if (updateDto.main_account_group_abbr !== undefined) {
      updatePayload.main_account_group_abbr = updateDto.main_account_group_abbr
        ? updateDto.main_account_group_abbr.trim()
        : null;
    }
    if (updateDto.status_id !== undefined) {
      updatePayload.status_id = updateDto.status_id;
    }
    if (updateDto.access_key_id !== undefined) {
      updatePayload.access_key_id = updateDto.access_key_id;
    }

    await this.mainAccountGroupsRepository.update(id, updatePayload);

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsService",
        method: "update",
        raw_data: JSON.stringify(updateDto),
        description: `Updated main account group ID: ${id}`,
        status_id: 1,
      },
      userId,
    );

    try {
      this.sseEventEmitter.emitUpdateSignal("main_account_groups", id);
    } catch (err) {
      logger.error("SSE event failed for update main account group:", err);
    }

    return this.findOne(id, resolvedAccessKeyId ?? undefined);
  }

  /**
   * Soft delete - changes status to INACTIVE (2) without removing DB record
   */
  async remove(id: number, userId: number, accessKeyId?: number): Promise<any> {
    const group = await this.mainAccountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Main Account Group with ID ${id} not found`);
    }

    group.status_id = STATUS_IDS.INACTIVE;
    group.updated_by = userId;
    const saved = await this.mainAccountGroupsRepository.save(group);

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsService",
        method: "remove (soft-delete)",
        raw_data: JSON.stringify({ id, status_id: STATUS_IDS.INACTIVE }),
        description: `Soft deleted (deactivated) main account group ID: ${id} - ${group.main_account_group_name}`,
        status_id: 1,
      },
      userId,
    );

    try {
      this.sseEventEmitter.emitUpdateSignal("main_account_groups", id);
    } catch (err) {
      logger.error("SSE event failed for soft delete main account group:", err);
    }

    return this.formatMainAccountGroup(saved);
  }

  /**
   * Single status toggle: toggles between ACTIVE (1) and INACTIVE (2)
   */
  async toggleStatus(
    id: number,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const group = await this.mainAccountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Main Account Group with ID ${id} not found`);
    }

    group.status_id =
      group.status_id === STATUS_IDS.ACTIVE
        ? STATUS_IDS.INACTIVE
        : STATUS_IDS.ACTIVE;
    group.updated_by = userId;

    const saved = await this.mainAccountGroupsRepository.save(group);
    const newStatusName =
      saved.status_id === STATUS_IDS.ACTIVE ? "ACTIVE" : "INACTIVE";

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsService",
        method: "toggleStatus",
        raw_data: JSON.stringify({ id, new_status: saved.status_id }),
        description: `Toggled status for main account group ID ${id} to ${newStatusName}`,
        status_id: 1,
      },
      userId,
    );

    try {
      this.sseEventEmitter.emitUpdateSignal("main_account_groups", id);
    } catch (err) {
      logger.error(
        "SSE event failed for toggle status main account group:",
        err,
      );
    }

    return this.findOne(id, accessKeyId);
  }

  /**
   * Bulk status change for multiple main account groups
   */
  async toggleBulkStatus(
    ids: number[],
    status_id: number,
    userId: number,
    accessKeyId?: number,
    undo_reason?: string,
  ): Promise<any[]> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No main account group IDs provided");
    }

    const whereCondition: any = { id: In(ids) };
    if (accessKeyId !== undefined) {
      whereCondition.access_key_id = accessKeyId;
    }

    const targetRecords = await this.mainAccountGroupsRepository.find({
      where: whereCondition,
    });

    if (targetRecords.length === 0) {
      throw new NotFoundException(
        "No matching main account groups found for the provided IDs.",
      );
    }

    const validIds = targetRecords.map((r) => r.id);

    await this.mainAccountGroupsRepository
      .createQueryBuilder()
      .update()
      .set({
        status_id,
        updated_by: userId,
      })
      .whereInIds(validIds)
      .execute();

    const newStatusName =
      status_id === STATUS_IDS.ACTIVE ? "ACTIVE" : "INACTIVE";

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsService",
        method: "toggleBulkStatus",
        raw_data: JSON.stringify({ ids: validIds, status_id, undo_reason }),
        description: `Bulk toggled status for main account group IDs: [${validIds.join(", ")}] to ${newStatusName}${undo_reason ? ` (Reason: ${undo_reason})` : ""}`,
        status_id: 1,
      },
      userId,
    );

    try {
      this.sseEventEmitter.emitUpdateSignal("main_account_groups", 0);
    } catch (err) {
      logger.error("SSE event failed for bulk toggle main account groups:", err);
    }

    return Promise.all(validIds.map((id) => this.findOne(id, accessKeyId)));
  }

  /**
   * Bulk Upload from Excel with Row-Level Isolation
   */
  async bulkUploadFromExcel(
    records: any[],
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const whereCondition: any = {};
    if (accessKeyId !== undefined) {
      whereCondition.access_key_id = accessKeyId;
    }

    const existingGroups = await this.mainAccountGroupsRepository.find({
      where: whereCondition,
    });

    const groupByNormalizedName = new Map<string, MainAccountGroup>();
    for (const g of existingGroups) {
      if (g.main_account_group_name) {
        groupByNormalizedName.set(
          g.main_account_group_name.trim().toUpperCase(),
          g,
        );
      }
    }

    let inserted_count = 0;
    let updated_count = 0;
    const inserted_row_numbers: number[] = [];
    const updated_row_numbers: number[] = [];
    const errors: any[] = [];
    const success: any[] = [];

    for (const row of records) {
      const rowNum = row.__rowNum__ || 0;
      const rawName =
        row.main_account_group_name ??
        row.main_account_group ??
        row.group_name ??
        row.name;

      if (!rawName || String(rawName).trim() === "") {
        errors.push({
          row: rowNum,
          error: "MAIN ACCOUNT GROUP NAME is required.",
        });
        continue;
      }

      const nameTrimmed = String(rawName).trim();
      const nameKey = nameTrimmed.toUpperCase();

      const rawAbbr =
        row.main_account_group_abbr ??
        row.abbreviation ??
        row.abbr ??
        row.code;
      const abbrTrimmed = rawAbbr ? String(rawAbbr).trim() : null;

      let status_id: number = STATUS_IDS.ACTIVE;
      if (row.status !== undefined && row.status !== null) {
        const statusStr = String(row.status).trim().toUpperCase();
        if (statusStr === "INACTIVE" || statusStr === "2") {
          status_id = STATUS_IDS.INACTIVE;
        } else if (statusStr === "ACTIVE" || statusStr === "1") {
          status_id = STATUS_IDS.ACTIVE;
        } else {
          errors.push({
            row: rowNum,
            error: `Invalid STATUS: '${row.status}'. Allowed values: ACTIVE, INACTIVE.`,
          });
          continue;
        }
      }

      const existing = groupByNormalizedName.get(nameKey);

      try {
        let action: "inserted" | "updated";
        let saved: MainAccountGroup;

        if (existing) {
          if (abbrTrimmed !== null) {
            existing.main_account_group_abbr = abbrTrimmed;
          }
          existing.status_id = status_id;
          existing.updated_by = userId;

          saved = await this.mainAccountGroupsRepository.save(existing);
          action = "updated";
          updated_count++;
          updated_row_numbers.push(rowNum);
        } else {
          const newGroup = this.mainAccountGroupsRepository.create({
            main_account_group_name: nameTrimmed,
            main_account_group_abbr: abbrTrimmed,
            status_id,
            access_key_id: accessKeyId || (1 as any),
            created_by: userId,
            updated_by: userId,
          });

          saved = await this.mainAccountGroupsRepository.save(newGroup);
          action = "inserted";
          inserted_count++;
          inserted_row_numbers.push(rowNum);

          groupByNormalizedName.set(
            saved.main_account_group_name.trim().toUpperCase(),
            saved,
          );
        }

        success.push({
          id: saved.id,
          main_account_group_name: saved.main_account_group_name,
          main_account_group_abbr: saved.main_account_group_abbr,
          status_id: saved.status_id,
          status_name:
            saved.status_id === STATUS_IDS.ACTIVE ? "Active" : "Inactive",
          action,
          __rowNum__: rowNum,
        });
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        errors.push({ row: rowNum, error: errorMessage });
      }
    }

    if (inserted_count > 0 || updated_count > 0) {
      try {
        this.sseEventEmitter.emitCreateSignal("main_account_groups", 0);
      } catch (err) {
        logger.error("SSE event failed for main account group bulk upload:", err);
      }
    }

    return {
      inserted_count,
      updated_count,
      inserted_row_numbers,
      updated_row_numbers,
      errors,
      success,
    };
  }
}
