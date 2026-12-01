import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, In } from "typeorm";
import { AccountGroup } from "src/entities/AccountGroup";
import { MainAccountGroup } from "src/entities/MainAccountGroup";
import { UsersService } from "src/modules/users/services/users.service";
import { CreateAccountGroupDto } from "../dto/CreateAccountGroupDto";
import { UpdateAccountGroupDto } from "../dto/UpdateAccountGroupDto";
import { UserAuditTrailCreateService } from "src/modules/users/services/user-audit-trail-create.service";
import { SSEEventEmitterHelper } from "src/modules/sse/services/sse-event-emitter.helper";
import { STATUS_IDS, STATUS_NAMES } from "src/constants/customConstants";
import logger from "src/config/logger";

@Injectable()
export class AccountGroupsService {
  private readonly defaultRelations = [
    "status",
    "createdBy",
    "updatedBy",
    "accessKey",
    "mainAccountGroup",
  ];

  constructor(
    @InjectRepository(AccountGroup)
    private accountGroupsRepository: Repository<AccountGroup>,
    @InjectRepository(MainAccountGroup)
    private mainAccountGroupsRepository: Repository<MainAccountGroup>,
    private usersService: UsersService,
    private auditTrailService: UserAuditTrailCreateService,
    private sseEventEmitter: SSEEventEmitterHelper,
  ) {}

  private formatAccountGroup(ag: AccountGroup): any {
    return {
      id: ag.id,
      account_group_name: ag.account_group_name,
      account_group_abbr: ag.account_group_abbr,
      status_id: ag.status_id,
      status_name: ag.status ? ag.status.status_name : STATUS_NAMES[ag.status_id] ?? null,
      access_key_id: ag.access_key_id,
      access_key_name: ag.accessKey ? ag.accessKey.access_key_name : null,
      main_account_group_id: ag.main_account_group_id ?? null,
      main_account_group_name: ag.mainAccountGroup
        ? ag.mainAccountGroup.main_account_group_name
        : null,
      main_account_group_abbr: ag.mainAccountGroup
        ? ag.mainAccountGroup.main_account_group_abbr
        : null,
      created_at: ag.created_at,
      created_by: ag.created_by,
      updated_by: ag.updated_by,
      modified_at: ag.modified_at,
      created_user: ag.createdBy
        ? `${ag.createdBy.first_name} ${ag.createdBy.last_name}`
        : null,
      updated_user: ag.updatedBy
        ? `${ag.updatedBy.first_name} ${ag.updatedBy.last_name}`
        : null,
    };
  }

  async findAll(
    accessKeyId?: number,
    statusId?: number,
    mainAccountGroupId?: number,
  ): Promise<any[]> {
    const where: any = {};
    if (accessKeyId !== undefined) {
      where.access_key_id = accessKeyId;
    }
    if (statusId !== undefined) {
      where.status_id = statusId;
    }
    if (mainAccountGroupId !== undefined) {
      where.main_account_group_id = mainAccountGroupId;
    }

    const groups = await this.accountGroupsRepository.find({
      where,
      relations: this.defaultRelations,
      order: { account_group_name: "ASC" },
    });

    return groups.map((g) => this.formatAccountGroup(g));
  }

  async findOne(id: number, accessKeyId?: number): Promise<any> {
    const where: any = { id };
    if (accessKeyId !== undefined) {
      where.access_key_id = accessKeyId;
    }

    const group = await this.accountGroupsRepository.findOne({
      where,
      relations: this.defaultRelations,
    });

    if (!group) {
      throw new NotFoundException(`Account Group with ID ${id} not found`);
    }

    return this.formatAccountGroup(group);
  }

  async create(
    createDto: CreateAccountGroupDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const resolvedAccessKeyId = createDto.access_key_id ?? accessKeyId ?? null;

    // Check uniqueness per access key
    const existing = await this.accountGroupsRepository.findOne({
      where: {
        account_group_name: createDto.account_group_name.trim(),
        ...(resolvedAccessKeyId ? { access_key_id: resolvedAccessKeyId } : {}),
      },
    });

    if (existing) {
      throw new BadRequestException(
        `Account Group with name '${createDto.account_group_name}' already exists for this access key.`,
      );
    }

    if (createDto.main_account_group_id) {
      const mainGroupExists = await this.mainAccountGroupsRepository.findOne({
        where: {
          id: createDto.main_account_group_id,
          ...(resolvedAccessKeyId
            ? { access_key_id: resolvedAccessKeyId }
            : {}),
        },
      });
      if (!mainGroupExists) {
        throw new BadRequestException(
          `Main Account Group with ID ${createDto.main_account_group_id} not found for this access key.`,
        );
      }
    }

    const newGroup = this.accountGroupsRepository.create({
      account_group_name: createDto.account_group_name.trim(),
      account_group_abbr: createDto.account_group_abbr
        ? createDto.account_group_abbr.trim()
        : null,
      status_id: createDto.status_id ?? STATUS_IDS.ACTIVE,
      access_key_id: resolvedAccessKeyId as any,
      main_account_group_id: createDto.main_account_group_id ?? null,
      created_by: userId,
      updated_by: userId,
    });

    const saved = await this.accountGroupsRepository.save(newGroup);

    // Audit Trail
    await this.auditTrailService.create(
      {
        service: "AccountGroupsService",
        method: "create",
        raw_data: JSON.stringify(createDto),
        description: `Created account group: ${saved.account_group_name}`,
        status_id: 1,
      },
      userId,
    );

    // SSE event
    try {
      this.sseEventEmitter.emitCreateSignal("account_groups", saved.id);
    } catch (err) {
      logger.error("SSE event failed for create account group:", err);
    }

    return this.findOne(saved.id, resolvedAccessKeyId ?? undefined);
  }

  async update(
    id: number,
    updateDto: UpdateAccountGroupDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const group = await this.accountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Account Group with ID ${id} not found`);
    }

    const resolvedAccessKeyId =
      updateDto.access_key_id ?? group.access_key_id ?? accessKeyId ?? null;

    if (updateDto.account_group_name) {
      const trimmedName = updateDto.account_group_name.trim();
      const existing = await this.accountGroupsRepository.findOne({
        where: {
          account_group_name: trimmedName,
          ...(resolvedAccessKeyId ? { access_key_id: resolvedAccessKeyId } : {}),
        },
      });

      if (existing && existing.id !== id) {
        throw new BadRequestException(
          `Account Group with name '${trimmedName}' already exists for this access key.`,
        );
      }
    }

    const updatePayload: any = {
      updated_by: userId,
    };

    if (updateDto.account_group_name !== undefined) {
      updatePayload.account_group_name = updateDto.account_group_name.trim();
    }
    if (updateDto.account_group_abbr !== undefined) {
      updatePayload.account_group_abbr = updateDto.account_group_abbr
        ? updateDto.account_group_abbr.trim()
        : null;
    }
    if (updateDto.status_id !== undefined) {
      updatePayload.status_id = updateDto.status_id;
    }
    if (updateDto.access_key_id !== undefined) {
      updatePayload.access_key_id = updateDto.access_key_id;
    }
    if (updateDto.main_account_group_id !== undefined) {
      if (updateDto.main_account_group_id !== null) {
        const mainGroupExists = await this.mainAccountGroupsRepository.findOne({
          where: {
            id: updateDto.main_account_group_id,
            ...(resolvedAccessKeyId
              ? { access_key_id: resolvedAccessKeyId }
              : {}),
          },
        });
        if (!mainGroupExists) {
          throw new BadRequestException(
            `Main Account Group with ID ${updateDto.main_account_group_id} not found for this access key.`,
          );
        }
      }
      updatePayload.main_account_group_id = updateDto.main_account_group_id;
    }

    await this.accountGroupsRepository.update(id, updatePayload);

    // Audit Trail
    await this.auditTrailService.create(
      {
        service: "AccountGroupsService",
        method: "update",
        raw_data: JSON.stringify(updateDto),
        description: `Updated account group ID: ${id}`,
        status_id: 1,
      },
      userId,
    );

    // SSE event
    try {
      this.sseEventEmitter.emitUpdateSignal("account_groups", id);
    } catch (err) {
      logger.error("SSE event failed for update account group:", err);
    }

    return this.findOne(id, resolvedAccessKeyId ?? undefined);
  }

  /**
   * Soft delete - changes status to INACTIVE (2) without removing DB record
   */
  async remove(id: number, userId: number, accessKeyId?: number): Promise<any> {
    const group = await this.accountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Account Group with ID ${id} not found`);
    }

    group.status_id = STATUS_IDS.INACTIVE;
    group.updated_by = userId;
    const saved = await this.accountGroupsRepository.save(group);

    // Audit Trail
    await this.auditTrailService.create(
      {
        service: "AccountGroupsService",
        method: "remove (soft-delete)",
        raw_data: JSON.stringify({ id, status_id: STATUS_IDS.INACTIVE }),
        description: `Soft deleted (deactivated) account group ID: ${id} - ${group.account_group_name}`,
        status_id: 1,
      },
      userId,
    );

    // SSE event
    try {
      this.sseEventEmitter.emitUpdateSignal("account_groups", id);
    } catch (err) {
      logger.error("SSE event failed for soft delete account group:", err);
    }

    return this.formatAccountGroup(saved);
  }

  /**
   * Single status toggle: toggles between ACTIVE (1) and INACTIVE (2)
   */
  async toggleStatus(
    id: number,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    const group = await this.accountGroupsRepository.findOne({
      where: {
        id,
        ...(accessKeyId !== undefined ? { access_key_id: accessKeyId } : {}),
      },
    });

    if (!group) {
      throw new NotFoundException(`Account Group with ID ${id} not found`);
    }

    group.status_id =
      group.status_id === STATUS_IDS.ACTIVE
        ? STATUS_IDS.INACTIVE
        : STATUS_IDS.ACTIVE;
    group.updated_by = userId;

    const saved = await this.accountGroupsRepository.save(group);
    const newStatusName =
      saved.status_id === STATUS_IDS.ACTIVE ? "ACTIVE" : "INACTIVE";

    // Audit Trail
    await this.auditTrailService.create(
      {
        service: "AccountGroupsService",
        method: "toggleStatus",
        raw_data: JSON.stringify({ id, new_status: saved.status_id }),
        description: `Toggled status for account group ID ${id} to ${newStatusName}`,
        status_id: 1,
      },
      userId,
    );

    // SSE event
    try {
      this.sseEventEmitter.emitUpdateSignal("account_groups", id);
    } catch (err) {
      logger.error("SSE event failed for toggle status account group:", err);
    }

    return this.findOne(id, accessKeyId);
  }

  /**
   * Bulk status change for multiple account groups
   */
  async toggleBulkStatus(
    ids: number[],
    status_id: number,
    userId: number,
    accessKeyId?: number,
    undo_reason?: string,
  ): Promise<any[]> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No account group IDs provided");
    }

    const whereCondition: any = { id: In(ids) };
    if (accessKeyId !== undefined) {
      whereCondition.access_key_id = accessKeyId;
    }

    const targetRecords = await this.accountGroupsRepository.find({
      where: whereCondition,
    });

    if (targetRecords.length === 0) {
      throw new NotFoundException(
        "No matching account groups found for the provided IDs.",
      );
    }

    const validIds = targetRecords.map((r) => r.id);

    await this.accountGroupsRepository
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

    // Audit Trail
    await this.auditTrailService.create(
      {
        service: "AccountGroupsService",
        method: "toggleBulkStatus",
        raw_data: JSON.stringify({ ids: validIds, status_id, undo_reason }),
        description: `Bulk toggled status for account group IDs: [${validIds.join(", ")}] to ${newStatusName}${undo_reason ? ` (Reason: ${undo_reason})` : ""}`,
        status_id: 1,
      },
      userId,
    );

    // SSE event
    try {
      this.sseEventEmitter.emitUpdateSignal("account_groups", 0);
    } catch (err) {
      logger.error("SSE event failed for bulk toggle account groups:", err);
    }

    return Promise.all(validIds.map((id) => this.findOne(id, accessKeyId)));
  }

  /**
   * Bulk Upload from Excel with Row-Level Isolation (Uniform pattern matching warehouse-salaries/budget-hours)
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

    const [existingGroups, existingMainGroups] = await Promise.all([
      this.accountGroupsRepository.find({ where: whereCondition }),
      this.mainAccountGroupsRepository.find({ where: whereCondition }),
    ]);

    const groupByNormalizedName = new Map<string, AccountGroup>();
    for (const g of existingGroups) {
      if (g.account_group_name) {
        groupByNormalizedName.set(
          g.account_group_name.trim().toUpperCase(),
          g,
        );
      }
    }

    const mainGroupByKey = new Map<string, MainAccountGroup>();
    for (const mg of existingMainGroups) {
      if (mg.main_account_group_name) {
        mainGroupByKey.set(
          mg.main_account_group_name.trim().toUpperCase(),
          mg,
        );
      }
      if (mg.main_account_group_abbr) {
        mainGroupByKey.set(
          mg.main_account_group_abbr.trim().toUpperCase(),
          mg,
        );
      }
      mainGroupByKey.set(String(mg.id), mg);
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
        row.account_group_name ??
        row.account_group ??
        row.group_name ??
        row.name;

      if (!rawName || String(rawName).trim() === "") {
        errors.push({
          row: rowNum,
          error: "ACCOUNT GROUP NAME is required.",
        });
        continue;
      }

      const nameTrimmed = String(rawName).trim();
      const nameKey = nameTrimmed.toUpperCase();

      const rawAbbr =
        row.account_group_abbr ??
        row.abbreviation ??
        row.abbr ??
        row.code;
      const abbrTrimmed = rawAbbr ? String(rawAbbr).trim() : null;

      // Status resolution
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

      // Main Account Group resolution (optional)
      let resolvedMainAccountGroupId: number | null | undefined = undefined;
      const rawMainGroup =
        row.main_account_group ??
        row.main_account_group_id ??
        row.main_account_group_name ??
        row.main_account_group_abbr;
      if (
        rawMainGroup !== undefined &&
        rawMainGroup !== null &&
        String(rawMainGroup).trim() !== ""
      ) {
        const matchedMainGroup = mainGroupByKey.get(
          String(rawMainGroup).trim().toUpperCase(),
        );
        if (!matchedMainGroup) {
          const allowedMainGroups = Array.from(
            new Set(
              existingMainGroups.map(
                (mg) => mg.main_account_group_abbr || mg.main_account_group_name,
              ),
            ),
          ).filter(Boolean);
          errors.push({
            row: rowNum,
            error: `Invalid MAIN ACCOUNT GROUP: '${rawMainGroup}'. Allowed values: ${allowedMainGroups.slice(0, 20).join(", ")}${allowedMainGroups.length > 20 ? "..." : ""}`,
          });
          continue;
        }
        resolvedMainAccountGroupId = matchedMainGroup.id;
      }

      const existing = groupByNormalizedName.get(nameKey);

      try {
        let action: "inserted" | "updated";
        let saved: AccountGroup;

        if (existing) {
          if (abbrTrimmed !== null) {
            existing.account_group_abbr = abbrTrimmed;
          }
          if (resolvedMainAccountGroupId !== undefined) {
            existing.main_account_group_id = resolvedMainAccountGroupId;
          }
          existing.status_id = status_id;
          existing.updated_by = userId;

          saved = await this.accountGroupsRepository.save(existing);
          action = "updated";
          updated_count++;
          updated_row_numbers.push(rowNum);
        } else {
          const newGroup = this.accountGroupsRepository.create({
            account_group_name: nameTrimmed,
            account_group_abbr: abbrTrimmed,
            status_id,
            access_key_id: accessKeyId || (1 as any),
            main_account_group_id: resolvedMainAccountGroupId ?? null,
            created_by: userId,
            updated_by: userId,
          });

          saved = await this.accountGroupsRepository.save(newGroup);
          action = "inserted";
          inserted_count++;
          inserted_row_numbers.push(rowNum);

          groupByNormalizedName.set(saved.account_group_name.trim().toUpperCase(), saved);
        }

        const matchedMain = existingMainGroups.find(
          (mg) => mg.id === saved.main_account_group_id,
        );

        success.push({
          id: saved.id,
          account_group_name: saved.account_group_name,
          account_group_abbr: saved.account_group_abbr,
          main_account_group_id: saved.main_account_group_id ?? null,
          main_account_group_name:
            matchedMain?.main_account_group_name || null,
          main_account_group_abbr:
            matchedMain?.main_account_group_abbr || null,
          status_id: saved.status_id,
          status_name: saved.status_id === STATUS_IDS.ACTIVE ? "Active" : "Inactive",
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
        this.sseEventEmitter.emitCreateSignal("account_groups", 0);
      } catch (err) {
        logger.error("SSE event failed for account group bulk upload:", err);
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
