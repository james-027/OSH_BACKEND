import {
  Injectable,
  NotFoundException,
  BadRequestException,
  InternalServerErrorException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  Repository,
  In,
  QueryRunner,
  LessThanOrEqual,
  MoreThanOrEqual,
  Between,
} from "typeorm";
import { UsersService } from "../../users/services/users.service";
import { UserAuditTrailCreateService } from "../../users/services/user-audit-trail-create.service";

import { Staff } from "src/entities/Staff";
import { Location } from "src/entities/Location";
import {
  CheckStaffDto,
  CreateStaffDto,
  RevertStaffDto,
  ApprovalStaffDto,
  RejectStaffDto,
} from "src/modules/staffs/dto/CreateStaffDto";
import { UpdateStaffDto } from "src/modules/staffs/dto/UpdateStaffDto";
import { UpdateStaffTransferDto } from "src/modules/staffs/dto/UpdateStaffTransferDto";
import { UpdateStaffDeployDto } from "src/modules/staffs/dto/UpdateStaffDeployDto";
import { parseExcelDate } from "src/utils/date.utils";
import { ResponseMapperService } from "../../../services/response-mapper.service";
import { SSEEventEmitterHelper } from "../../sse/services/sse-event-emitter.helper";
import logger from "../../../config/logger";
import { Position } from "src/entities/Position";
import { Vendor } from "src/entities/Vendor";
import { Status } from "src/entities/Status";
import { StaffBrand } from "src/entities/StaffBrand";
import { StaffVendorSalary } from "src/entities/StaffVendorSalary";
import { StaffCategoryType } from "src/entities/StaffCategoryType";
import { StaffSalary } from "src/entities/StaffSalary";
import { StaffHistory } from "src/entities/StaffHistory";
import { Brand } from "src/entities/Brand";
import { CategoryType } from "src/entities/CategoryType";
import { ActionLogsService } from "src/modules/actions/services/action-logs.service";
import {
  STATUS_IDS,
  NAMING_CONVENTION,
  POS_AVAILABILITY_IDS,
  ACTION_IDS,
  TOGGLE_NAMES,
  ACCESS_PROCESS,
  STAFF_REPORT_MOVEMENT_TYPE,
} from "src/constants/customConstants";
import { StaffWarehouse } from "src/entities/StaffWarehouse";
import { StaffTraining } from "src/entities/StaffTrainings";
import { AccessKey } from "src/entities/AccessKey";
import { Training } from "src/entities/Training";
import { StaffTransfers } from "src/entities/StaffTransfers";
import { Warehouse } from "src/entities/Warehouse";
import { Not } from "typeorm";
import * as XLSX from "xlsx";
import { CommonUtilitiesService } from "../../../services/common-utilities.service";
import { RedisLockService } from "src/common/redis-lock/redis-lock.service";
import { PessimisticLockService } from "src/common/pessimistic-lock/pessimistic-lock.service";

@Injectable()
export class StaffsService {
  constructor(
    @InjectRepository(Staff)
    private staffsRepository: Repository<Staff>,
    @InjectRepository(StaffBrand)
    private staffBrandsRepository: Repository<StaffBrand>,
    @InjectRepository(StaffVendorSalary)
    private staffVendorSalaryRepository: Repository<StaffVendorSalary>,
    @InjectRepository(StaffSalary)
    private staffSalaryRepository: Repository<StaffSalary>,
    @InjectRepository(StaffCategoryType)
    private staffCategoryTypesRepository: Repository<StaffCategoryType>,
    @InjectRepository(Location)
    private locationRepository: Repository<Location>,
    @InjectRepository(Position)
    private positionRepository: Repository<Position>,
    @InjectRepository(Vendor)
    private vendorRepository: Repository<Vendor>,
    @InjectRepository(Status)
    private statusRepository: Repository<Status>,
    @InjectRepository(Brand)
    private brandRepository: Repository<Brand>,
    @InjectRepository(CategoryType)
    private categoryTypeRepository: Repository<CategoryType>,
    @InjectRepository(StaffHistory)
    private readonly staffHistoriesRepository: Repository<StaffHistory>,
    @InjectRepository(StaffTransfers)
    private readonly staffTransfersRepository: Repository<StaffTransfers>,
    @InjectRepository(StaffWarehouse)
    private readonly staffWarehouseRepository: Repository<StaffWarehouse>,
    @InjectRepository(Warehouse)
    private readonly warehouseRepository: Repository<Warehouse>,
    @InjectRepository(StaffTraining)
    private readonly staffTrainingsRepository: Repository<StaffTraining>,
    @InjectRepository(AccessKey)
    private readonly accessKeysRepository: Repository<AccessKey>,
    @InjectRepository(Training)
    private readonly trainingsRepository: Repository<Training>,
    private actionLogsService: ActionLogsService,
    private usersService: UsersService,
    private userAuditTrailCreateService: UserAuditTrailCreateService,
    private responseMapperService: ResponseMapperService,
    private sseEventEmitter: SSEEventEmitterHelper,
    private commonUtilitiesService: CommonUtilitiesService,
    private redisLockService: RedisLockService,
    private pessimisticLockService: PessimisticLockService,
  ) {}

  private readonly module_name = "STAFFS";

  async findAll(
    accessKeyId?: number,
    statusId?: number[],
    assignStatusId?: number[],
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      if (userId && roleId) {
        const [allowedLocationIds, allowedWarehouseIds, allowedVendorIds] =
          await Promise.all([
            this.commonUtilitiesService.getUserAllowedLocationIds(
              userId,
              roleId,
              accessKeyId,
            ),
            this.commonUtilitiesService.getUserAllowedWarehouseIds(
              userId,
              roleId,
              accessKeyId,
            ),
            this.commonUtilitiesService.getUserAllowedVendorIds(
              userId,
              roleId,
              accessKeyId,
            ),
          ]);
        if (allowedLocationIds.length > 0) {
          where.location_id = In(allowedLocationIds);
        }
        if (allowedVendorIds.length > 0) {
          where.vendor_id = In(allowedVendorIds);
        }
      }

      if (statusId && statusId.length > 0) {
        where.status_id = In(statusId);
      }

      if (assignStatusId && assignStatusId.length > 0) {
        where.assign_status_id = In(assignStatusId);
        where.status_id = STATUS_IDS.ACTIVE;
      }

      const staffs = await this.staffsRepository.find({
        where,
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
          "accessKey",
          "staffBrands",
          "staffCategoryTypes",
          "staffVendorSalaries",
          "staffSalaries",
          "staffTransfers",
        ],
        order: {
          modified_at: "DESC",
        },
      });

      const allTrainings = await this.trainingsRepository.find({
        where: { status_id: 1 },
        order: { training_order: "ASC" },
      });

      const staffTrainings = await this.staffTrainingsRepository.find({
        relations: ["training"],
      });

      const trainingMap = new Map<number, any[]>();

      for (const t of staffTrainings) {
        const key = t.staff_id;
        if (!trainingMap.has(key)) trainingMap.set(key, []);
        trainingMap.get(key)!.push(t);
      }

      const totalActiveTrainings = allTrainings.length;

      const result = staffs.map((staff) => {
        const allStaffTrainings = trainingMap.get(staff.id) || [];

        // Match only trainings belonging to the current staff_code cycle
        const currentStaffCode = staff.staff_code || null;
        const trainings = allStaffTrainings.filter(
          (t) => (t.staff_code || null) === currentStaffCode,
        );

        let canPost = false;

        if (trainings.length > 0 && totalActiveTrainings > 0) {
          const staffTrainingMap = new Map<number, any>();
          for (const t of trainings) {
            staffTrainingMap.set(Number(t.training_id), t);
          }

          // Check if any training was taken and failed
          const hasFailed = trainings.some((t) => {
            const trainingMeta = allTrainings.find(
              (at) => Number(at.id) === Number(t.training_id),
            );
            const passingRate = Number(trainingMeta?.passing_rate ?? 0);
            return (
              t.ratings !== null &&
              t.ratings !== "" &&
              Number(t.ratings) < passingRate
            );
          });

          // Check if all required active trainings have been completed and passed
          const allPassed = allTrainings.every((at) => {
            const st = staffTrainingMap.get(Number(at.id));
            if (!st || st.ratings === null || st.ratings === "") return false;
            const passingRate = Number(at.passing_rate ?? 0);
            return Number(st.ratings) >= passingRate;
          });

          // canPost is true if they passed all or failed any (ready to post to failed)
          canPost = hasFailed || allPassed;
        }

        return {
          ...this.responseMapperService.mapEntityToResponse(staff),
          canPost,
        };
      });

      return result;
    } catch (error) {
      console.error("Error fetching staffs:", error);
      throw new Error("Failed to fetch staffs");
    }
  }

  async findOne(id: number): Promise<any> {
    try {
      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
          "staffBrands",
          "staffCategoryTypes",
          "staffVendorSalaries",
          "staffSalaries",
          "staffTransfers",
          "staffTransfers.vendor",
          "staffTransfers.location",
        ],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      return this.responseMapperService.mapEntityToResponse(staff);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      console.error("Error fetching staffs:", error);
      throw new Error("Failed to fetch staffs");
    }
  }

  private validateBirthday(birthday?: string | Date | null): void {
    if (!birthday) return;

    const birthDate = new Date(birthday);
    if (isNaN(birthDate.getTime())) {
      throw new BadRequestException("Invalid birthday date format");
    }

    // Strip time to compare pure calendar dates
    const normalizedBirthDate = new Date(
      birthDate.getFullYear(),
      birthDate.getMonth(),
      birthDate.getDate(),
    );

    const today = new Date();
    const minAdultBirthDate = new Date(
      today.getFullYear() - 18,
      today.getMonth(),
      today.getDate(),
    );

    if (normalizedBirthDate > minAdultBirthDate) {
      throw new BadRequestException("Staff must be at least 18 years old");
    }
  }

  private async generateStaffCode(
    vendorId: number,
    locationId: number,
    accessKeyId?: number,
  ): Promise<string> {
    const vendor = await this.vendorRepository.findOne({
      where: { id: vendorId },
    });

    const location = await this.locationRepository.findOne({
      where: { id: locationId },
    });

    if (!vendor) {
      throw new BadRequestException("Vendor not found");
    }

    if (!location) {
      throw new BadRequestException("Location not found");
    }

    const serviceProviderCode = vendor.service_provider_code ?? "";
    const locationCode = location.location_code ?? "";

    const prefix = `${serviceProviderCode}${locationCode}`;

    const transNumber =
      await this.commonUtilitiesService.generateTransactionNumber({
        transaction_type: `STAFF CODE ${locationCode}`,
        vendor_id: vendor.id,
        location_id: location.id,
        access_key_id: accessKeyId,
        format: "D{abbr}{key}{year}-{seq:6}",
        reset_per_year: false,
        currentDate: new Date(),
        abbr: serviceProviderCode,
      });

    const series = transNumber.match(/\d+$/)?.[0];

    if (!series) {
      throw new Error("Failed to generate staff code sequence");
    }

    return `${prefix}-${series}`;
  }

  async create(
    createStaffDto: CreateStaffDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    try {
      const createdByUser = await this.usersService.findUserById(userId);
      if (!createdByUser) {
        throw new BadRequestException("Authenticated user not found");
      }

      const requiresTraining = ACCESS_PROCESS.STAFF_TRAINING.includes(
        Number(accessKeyId),
      );

      this.validateBirthday(createStaffDto.birthday);

      const firstName = createStaffDto.first_name.toUpperCase().trim();
      const lastName = createStaffDto.last_name.trim();
      const middleName = (createStaffDto.middle_name || "")
        .toUpperCase()
        .trim();

      const whereCondition: any = {
        first_name: firstName,
        last_name: lastName,
      };

      if (middleName) {
        whereCondition.middle_name = middleName;
      }

      const existingRecord = await this.staffsRepository.findOne({
        where: whereCondition,
      });

      if (existingRecord) {
        throw new BadRequestException(
          `Staff '${createStaffDto.first_name} ${createStaffDto.last_name}' may already exist`,
        );
      }

      const existingTin = await this.staffsRepository.findOne({
        where: { tin: createStaffDto.tin },
      });
      const existingSSS = await this.staffsRepository.findOne({
        where: { sss_number: createStaffDto.sss_number },
      });
      const existingPagibig = await this.staffsRepository.findOne({
        where: { pagibig_number: createStaffDto.pagibig_number },
      });
      const existingPhilHealth = await this.staffsRepository.findOne({
        where: { phil_health_number: createStaffDto.phil_health_number },
      });

      if (existingTin) {
        throw new BadRequestException(
          `Staff with TIN '${createStaffDto.tin}' already exists`,
        );
      }

      if (existingSSS) {
        throw new BadRequestException(
          `Staff with SSS Number '${createStaffDto.sss_number}' already exists`,
        );
      }

      if (existingPagibig) {
        throw new BadRequestException(
          `Staff with PagIBIG Number '${createStaffDto.pagibig_number}' already exists`,
        );
      }
      if (existingPhilHealth) {
        throw new BadRequestException(
          `Staff with PhilHealth Number '${createStaffDto.phil_health_number}' already exists`,
        );
      }

      let generatedStaffCode: string | null =
        createStaffDto.staff_code?.trim().toUpperCase() || null;

      if (!requiresTraining && !generatedStaffCode) {
        generatedStaffCode = await this.generateStaffCode(
          createStaffDto.vendor_id,
          createStaffDto.location_id,
          accessKeyId,
        );
      }

      const newStaff = this.staffsRepository.create({
        staff_code: generatedStaffCode,
        last_name: createStaffDto.last_name.toUpperCase(),
        first_name: createStaffDto.first_name.toUpperCase(),
        middle_name: createStaffDto.middle_name
          ? createStaffDto.middle_name.toUpperCase()
          : null,
        location_id: createStaffDto.location_id,
        email: createStaffDto.email || null,
        vendor_id: createStaffDto.vendor_id,
        assign_status_id: requiresTraining
          ? STATUS_IDS.TRAINEE
          : STATUS_IDS.NO_ASSIGNMENT,
        position_id: createStaffDto.position_id,
        is_institutional: createStaffDto.is_institutional,
        access_key_id: accessKeyId,
        sss_number: createStaffDto.sss_number || null,
        pagibig_number: createStaffDto.pagibig_number || null,
        phil_health_number: createStaffDto.phil_health_number || null,
        tin: createStaffDto.tin || null,
        remarks: createStaffDto.remarks || null,
        hired_date: createStaffDto.hired_date
          ? new Date(createStaffDto.hired_date)
          : null,
        to_hr_date: createStaffDto.to_hr_date
          ? new Date(createStaffDto.to_hr_date)
          : null,
        to_sts_date: createStaffDto.to_sts_date
          ? new Date(createStaffDto.to_sts_date)
          : null,
        approved_eprf_date: createStaffDto.approved_eprf_date
          ? new Date(createStaffDto.approved_eprf_date)
          : null,
        req_completion_date: createStaffDto.req_completion_date
          ? new Date(createStaffDto.req_completion_date)
          : null,
        actual_deployment_date: createStaffDto.actual_deployment_date
          ? new Date(createStaffDto.actual_deployment_date)
          : null,
        separated_date: createStaffDto.separated_date
          ? new Date(createStaffDto.separated_date)
          : null,
        birthday: createStaffDto.birthday
          ? new Date(createStaffDto.birthday)
          : null,
        contact_number: createStaffDto.contact_number || null,
        overall_remarks: createStaffDto.overall_remarks || null,
        store_request: createStaffDto.store_request || null,
        status_id: 1, // Default to Active
        created_by: userId,
        updated_by: userId,
      });

      const savedStaff = await this.staffsRepository.save(newStaff);

      await this.staffHistoriesRepository.save({
        staff_id: savedStaff.id,
        old_dws_code: savedStaff.old_dws_code,
        old_dws_id: savedStaff.old_dws_id,
        staff_code: savedStaff.staff_code,
        last_name: savedStaff.last_name,
        first_name: savedStaff.first_name,
        email: savedStaff.email,
        middle_name: savedStaff.middle_name,
        location_id: savedStaff.location_id,
        vendor_id: savedStaff.vendor_id,
        assign_status_id: savedStaff.assign_status_id,
        position_id: savedStaff.position_id,
        is_institutional: savedStaff.is_institutional,
        access_key_id: savedStaff.access_key_id,
        sss_number: savedStaff.sss_number,
        pagibig_number: savedStaff.pagibig_number,
        phil_health_number: savedStaff.phil_health_number,
        tin: savedStaff.tin,
        remarks: savedStaff.remarks,
        overall_remarks: savedStaff.overall_remarks,
        store_request: savedStaff.store_request,
        hired_date: savedStaff.hired_date,
        to_hr_date: savedStaff.to_hr_date,
        to_sts_date: savedStaff.to_sts_date,
        approved_eprf_date: savedStaff.approved_eprf_date,
        req_completion_date: savedStaff.req_completion_date,
        actual_deployment_date: savedStaff.actual_deployment_date,
        warehouse_id: savedStaff.warehouse_id,
        effectivity_date: savedStaff.effectivity_date,
        separated_date: savedStaff.separated_date,
        birthday: savedStaff.birthday,
        contact_number: savedStaff.contact_number,
        status_id: savedStaff.status_id,
        created_by: userId,
        updated_by: userId,
      });

      const newStaffBrand = this.staffBrandsRepository.create({
        staff_id: savedStaff.id,
        brand_id: createStaffDto.brand_id,
        access_key_id: accessKeyId,
        status_id: 1,
        created_by: userId,
        updated_by: userId,
      });

      const newStaffCategoryType = this.staffCategoryTypesRepository.create({
        staff_id: savedStaff.id,
        category_type_id: createStaffDto.category_type_id,
        access_key_id: accessKeyId,
        status_id: 1,
        created_by: userId,
        updated_by: userId,
      });

      const newStaffVendorSalary = this.staffVendorSalaryRepository.create({
        staff_id: savedStaff.id,
        vendor_id: createStaffDto.vendor_id,
        location_id: createStaffDto.location_id,
        access_key_id: accessKeyId,
        status_id: 1,
        created_by: userId,
        updated_by: userId,
      });

      const savedStaffBrand =
        await this.staffBrandsRepository.save(newStaffBrand);
      const savedStaffCategoryType =
        await this.staffCategoryTypesRepository.save(newStaffCategoryType);
      const savedStaffVendorSalary =
        await this.staffVendorSalaryRepository.save(newStaffVendorSalary);

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "create",
          raw_data: JSON.stringify(savedStaff),
          description: `Created staff ${savedStaff.id} - ${savedStaff.first_name} ${savedStaff.last_name}`,
          status_id: 1,
        },
        userId,
      );
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "create",
          raw_data: JSON.stringify(savedStaffBrand),
          description: `Created staff Brand ${savedStaffBrand.id}`,
          status_id: 1,
        },
        userId,
      );
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "create",
          raw_data: JSON.stringify(savedStaffCategoryType),
          description: `Created staff category ${savedStaffCategoryType.id}`,
          status_id: 1,
        },
        userId,
      );
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "create",
          raw_data: JSON.stringify(savedStaffVendorSalary),
          description: `Created staff vendor${savedStaffVendorSalary.id} `,
          status_id: 1,
        },
        userId,
      );

      // await this.userAuditTrailCreateService.create(
      //   {
      //     service: "StaffsService",
      //     method: "create",
      //     raw_data: JSON.stringify(savedStaffSalary),
      //     description: `Created staff salary${savedStaffSalary.id} `,
      //     status_id: 1,
      //   },
      //   userId,
      // );

      const staffWithRelations = await this.staffsRepository.findOne({
        where: { id: savedStaff.id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
          "staffBrands",
          "staffCategoryTypes",
          "staffVendorSalaries",
        ],
      });

      if (!staffWithRelations) {
        throw new Error("Failed to retrieve created staff");
      }

      // Action Log
      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: savedStaff.id,
          action_id: ACTION_IDS.ADD,
          description: `Created staff ${savedStaff.staff_code ?? ""} - ${savedStaff.first_name} ${savedStaff.last_name} | Vendor: ${staffWithRelations.vendor?.service_provider_name ?? "N/A"} | Location: ${staffWithRelations.location?.location_name ?? "N/A"}`,
          raw_data: JSON.stringify(createStaffDto),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for create:", err);
      }

      const response =
        this.responseMapperService.mapEntityToResponse(staffWithRelations);

      // SSE Events
      try {
        console.log("[SSE CREATE] Emitting events for staff:", response.id);

        this.sseEventEmitter.emitCreate("staffs", response.id, response);

        this.sseEventEmitter.emitCreate("staff_brands", response.id, response);

        if (requiresTraining) {
          this.sseEventEmitter.emitCreate(
            "staff_trainings",
            response.id,
            response,
          );
        }

        this.sseEventEmitter.emitCreate(
          "staff_category_types",
          response.id,
          response,
        );

        this.sseEventEmitter.emitCreate(
          "staff_vendor_salaries",
          response.id,
          response,
        );
      } catch (err) {
        console.error("[SSE CREATE] Event emission failed:", err);
        console.error(err instanceof Error ? err.stack : String(err));
      }

      return response;
    } catch (error) {
      console.error("Failed to create staff:", error);

      if (error instanceof BadRequestException) {
        throw error;
      }

      const errorMessage =
        error instanceof Error ? error.message : String(error);

      throw new InternalServerErrorException({
        message: "Failed to create staff",
        error: errorMessage,
      });
    }
  }

  async update(
    id: number,
    updateStaffDto: UpdateStaffDto,
    userId: number,
  ): Promise<any> {
    try {
      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: ["createdBy"],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      this.validateBirthday(updateStaffDto.birthday);

      const firstName = updateStaffDto.first_name.toUpperCase().trim();
      const lastName = updateStaffDto.last_name.trim();
      const middleName = (updateStaffDto.middle_name || "")
        .toUpperCase()
        .trim();

      const whereCondition: any = {
        first_name: firstName,
        last_name: lastName,
      };

      if (middleName) {
        whereCondition.middle_name = middleName;
      }

      const existingRecord = await this.staffsRepository.findOne({
        where: whereCondition,
      });

      if (existingRecord && existingRecord.id !== id) {
        throw new BadRequestException(
          `Staff '${updateStaffDto.first_name} ${updateStaffDto.middle_name} ${updateStaffDto.last_name}' may already exist`,
        );
      }

      const updatedByUser = await this.usersService.findUserById(userId);
      if (!updatedByUser) {
        throw new BadRequestException("Authenticated user not found");
      }

      const updateData: any = { ...updateStaffDto };
      delete updateData.status_id;

      updateData.hired_date = this.safeDate(updateData.hired_date);
      updateData.to_hr_date = this.safeDate(updateData.to_hr_date);
      updateData.to_sts_date = this.safeDate(updateData.to_sts_date);
      updateData.approved_eprf_date = this.safeDate(
        updateData.approved_eprf_date,
      );
      updateData.req_completion_date = this.safeDate(
        updateData.req_completion_date,
      );
      updateData.actual_deployment_date = this.safeDate(
        updateData.actual_deployment_date,
      );
      updateData.separated_date = this.safeDate(updateData.separated_date);
      updateData.birthday = this.safeDate(updateData.birthday);

      if (updateData.last_name) {
        updateData.last_name = updateData.last_name.toUpperCase();
      }

      if (updateData.first_name) {
        updateData.first_name = updateData.first_name.toUpperCase();
      }

      if (updateData.middle_name) {
        updateData.middle_name = updateData.middle_name.toUpperCase();
      }

      if (updateData.staff_code) {
        updateData.staff_code = updateData.staff_code.toUpperCase();
      }

      Object.assign(staff, updateData, {
        updated_by: userId,
      });

      const savedStaff = await this.staffsRepository.save(staff);

      await this.staffHistoriesRepository.save({
        staff_id: staff.id,
        old_dws_code: staff.old_dws_code,
        old_dws_id: staff.old_dws_id,
        staff_code: staff.staff_code,
        last_name: staff.last_name,
        first_name: staff.first_name,
        warehouse_id: staff.warehouse_id,
        effectivity_date: staff.effectivity_date,
        email: staff.email,
        middle_name: staff.middle_name,
        location_id: staff.location_id,
        vendor_id: staff.vendor_id,
        assign_status_id: staff.assign_status_id,
        position_id: staff.position_id,
        is_institutional: staff.is_institutional,
        access_key_id: staff.access_key_id,
        sss_number: staff.sss_number,
        pagibig_number: staff.pagibig_number,
        phil_health_number: staff.phil_health_number,
        tin: staff.tin,
        remarks: staff.remarks,
        overall_remarks: staff.overall_remarks,
        store_request: staff.store_request,
        hired_date: staff.hired_date,
        to_hr_date: staff.to_hr_date,
        to_sts_date: staff.to_sts_date,
        approved_eprf_date: staff.approved_eprf_date,
        req_completion_date: staff.req_completion_date,
        actual_deployment_date: staff.actual_deployment_date,
        separated_date: staff.separated_date,
        birthday: staff.birthday,
        contact_number: staff.contact_number,
        status_id: staff.status_id,
        created_by: userId,
        updated_by: userId,
      });

      let staffBrand = await this.staffBrandsRepository.findOne({
        where: { staff_id: staff.id },
        order: { id: "DESC" },
      });

      if (!staffBrand || staffBrand.brand_id !== updateStaffDto.brand_id) {
        const newRecord = this.staffBrandsRepository.create({
          staff_id: staff.id,
          brand_id: updateStaffDto.brand_id,
          access_key_id: staff.access_key_id,
          status_id: updateStaffDto.status_id || 1,
          created_by: userId,
          updated_by: userId,
        });

        await this.staffBrandsRepository.save(newRecord);
      }

      let staffCategoryType = await this.staffCategoryTypesRepository.findOne({
        where: { staff_id: staff.id },
        order: { id: "DESC" },
      });

      if (
        !staffCategoryType ||
        staffCategoryType.category_type_id !== updateStaffDto.category_type_id
      ) {
        const newRecord = this.staffCategoryTypesRepository.create({
          staff_id: staff.id,
          category_type_id: updateStaffDto.category_type_id,
          access_key_id: staff.access_key_id,
          status_id: 1,
          created_by: userId,
          updated_by: userId,
        });

        await this.staffCategoryTypesRepository.save(newRecord);
      }

      const queryRunner =
        this.staffsRepository.manager.connection.createQueryRunner();

      await this.syncVendorAndSalary(
        queryRunner,
        staff,
        {
          vendor_id: updateStaffDto.vendor_id,
          location_id: updateStaffDto.location_id,
          salary_rate: updateStaffDto.salary_rate,
          allowance: updateStaffDto.allowance,
          status_id: updateStaffDto.status_id,
        },
        userId,
      );

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "update",
          raw_data: JSON.stringify(staff),
          description: `Updated staff ${staff.id} - ${staff.first_name} ${staff.last_name}`,
          status_id: 1,
        },
        userId,
      );

      const staffWithRelations = await this.staffsRepository.findOne({
        where: { id: staff.id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
          "staffBrands",
          "staffCategoryTypes",
          "staffVendorSalaries",
        ],
      });

      if (!staffWithRelations) {
        throw new Error("Failed to retrieve updated staff");
      }

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name, // use your actual module name
          ref_id: savedStaff.id,
          action_id: ACTION_IDS.EDIT,
          description: `Created staff ${savedStaff.staff_code ?? ""} - ${savedStaff.first_name} ${savedStaff.last_name} | Vendor: ${staffWithRelations.vendor?.service_provider_name ?? "N/A"} | Location: ${staffWithRelations.location?.location_name ?? "N/A"}`,
          raw_data: JSON.stringify(updateStaffDto),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for create:", err);
        // Don't throw - action log failure shouldn't block creation
      }

      const response =
        this.responseMapperService.mapEntityToResponse(staffWithRelations);

      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
        this.sseEventEmitter.emitUpdate("staff_brands", response.id, response);
        this.sseEventEmitter.emitUpdate(
          "staff_trainings",
          response.id,
          response,
        );
        this.sseEventEmitter.emitUpdate(
          "staff_category_types",
          response.id,
          response,
        );
        this.sseEventEmitter.emitUpdate(
          "staff_vendor_salaries",
          response.id,
          response,
        );
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return response;
    } catch (error) {
      console.error("UPDATE STAFF ERROR:", error);
      throw error;
    }
  }

  private safeDate = (value: any) => {
    if (!value || value === "") return null;

    // If value is a string formatted as 'YYYY-MM-DD' without time,
    // append 'T00:00:00' to force local timezone parsing instead of UTC.
    let dateInput = value;
    if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      dateInput = `${value.trim()}T00:00:00`;
    }

    const date = new Date(dateInput);

    if (isNaN(date.getTime())) {
      throw new BadRequestException(`Invalid date: ${value}`);
    }

    return date;
  };

  private async getApprovalStatusId(warehouseId: number): Promise<number> {
    const warehouse = await this.warehouseRepository.findOne({
      where: { id: warehouseId },
      select: {
        id: true,
        pos_availability_id: true,
      },
    });

    if (!warehouse) {
      throw new NotFoundException(
        `Warehouse with ID ${warehouseId} not found.`,
      );
    }

    return warehouse.pos_availability_id === POS_AVAILABILITY_IDS.WITH_POS
      ? STATUS_IDS.FOR_APPROVAL
      : STATUS_IDS.APPROVED;
  }

  async staffTransfer(
    id: number,
    updateStaffTransferDto: UpdateStaffTransferDto,
    userId: number,
    allowSameDetails: boolean = false,
  ): Promise<any> {
    try {
      const safeDate = (value: any) => {
        if (!value || value === "") return null;

        const date = new Date(value);

        if (isNaN(date.getTime())) {
          throw new BadRequestException(`Invalid date: ${value}`);
        }

        return date;
      };

      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
        ],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      const newVendorId = updateStaffTransferDto.vendor_id;
      const newLocationId = updateStaffTransferDto.location_id;
      const newSalaryRate = updateStaffTransferDto.salary_rate;
      const newAllowance = updateStaffTransferDto.allowance;
      const transferRemarks = updateStaffTransferDto.remarks;

      const isVendorChanged = staff.vendor_id !== newVendorId;
      const isLocationChanged = staff.location_id !== newLocationId;

      const effectivityDate = safeDate(updateStaffTransferDto.effectivity_date);

      if (!allowSameDetails) {
        if (!isVendorChanged && !isLocationChanged) {
          return this.responseMapperService.mapEntityToResponse(staff);
        }
      }

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      if (effectivityDate) {
        const selectedDate = new Date(effectivityDate);
        selectedDate.setHours(0, 0, 0, 0);

        if (selectedDate < today) {
          throw new BadRequestException(
            "Effectivity date cannot be earlier than today.",
          );
        }
      }

      // CHECK EXISTING TRANSFER RECORDS BEFORE INSERTING
      const existingTransfers = await this.staffTransfersRepository.find({
        where: {
          staff_id: staff.id,
          new_vendor_id: newVendorId,
          new_location_id: newLocationId,
        },
        order: {
          id: "DESC",
        },
      });

      const insertPayload = {
        staff_id: staff.id,
        old_vendor_id: staff.vendor_id,
        new_vendor_id: newVendorId,
        old_location_id: staff.location_id,
        new_location_id: newLocationId,
        salary_rate: newSalaryRate,
        allowance: newAllowance,
        remarks: transferRemarks,
        effectivity_date: effectivityDate,
        access_key_id: staff.access_key_id,
        status: false,
        created_by: userId,
        updated_by: userId,
      };

      const result = await this.staffTransfersRepository.save(insertPayload);

      const response = this.responseMapperService.mapEntityToResponse(result);

      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
        this.sseEventEmitter.emitUpdate(
          "staff_warehouses",
          response.id,
          response,
        );
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return {
        message: "Transfer scheduled successfully.",
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("STAFF TRANSFER ERROR:", error);

      throw new Error("Failed to process staff transfer");
    }
  }

  private isTransferRunning = false;

  async processScheduledTransfers(): Promise<void> {
    if (this.isTransferRunning) {
      return;
    }

    const acquired = await this.redisLockService.acquireLock(
      "lock:staff_scheduled_transfers",
      600,
    );
    if (!acquired) {
      logger.warn(
        "processScheduledTransfers already running on another instance, skipping.",
      );
      return;
    }

    this.isTransferRunning = true;

    try {
      const pendingTransfers = await this.staffTransfersRepository.find({
        where: {
          status: false,
        },
      });

      logger.info(`Pending transfers found: ${pendingTransfers.length}`);

      for (const transfer of pendingTransfers) {
        const queryRunner =
          this.staffsRepository.manager.connection.createQueryRunner();

        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
          const effectivityDate = new Date(transfer.effectivity_date);
          effectivityDate.setHours(0, 0, 0, 0);

          const today = new Date();
          today.setHours(0, 0, 0, 0);

          if (transfer.approval_status_id === STATUS_IDS.FOR_APPROVAL) {
            logger.warn(
              `Transfer ${transfer.id} skipped. Approval status is FOR APPROVAL.`,
            );
            await queryRunner.rollbackTransaction();
            continue;
          }

          if (transfer.approval_status_id === STATUS_IDS.REJECTED) {
            logger.warn(
              `Transfer ${transfer.id} skipped. Approval status is REJECTED.`,
            );
            await queryRunner.rollbackTransaction();
            continue;
          }

          if (effectivityDate > today) {
            logger.warn(
              `Transfer ${transfer.id} skipped. Effectivity date is in the future.`,
            );

            await queryRunner.rollbackTransaction();
            continue;
          }

          const staff = await this.staffsRepository.findOne({
            where: {
              id: transfer.staff_id,
            },
            relations: ["location", "vendor"],
          });
          const vendor = await this.vendorRepository.findOne({
            where: {
              id: transfer.new_vendor_id,
            },
          });
          const location = await this.locationRepository.findOne({
            where: {
              id: transfer.new_location_id,
            },
          });

          if (!staff) {
            await queryRunner.rollbackTransaction();
            continue;
          }

          const oldLocation = staff.location?.location_name ?? "N/A";
          const oldVendor = staff.vendor?.service_provider_name ?? "N/A";

          const newLocation = location.location_name ?? "N/A";
          const newVendor = vendor.service_provider_name ?? "N/A";

          await queryRunner.manager.update(Staff, transfer.staff_id, {
            location_id: transfer.new_location_id,
            vendor_id: transfer.new_vendor_id,
            updated_by: transfer.created_by,
            effectivity_date: transfer.effectivity_date,
          });

          await this.syncVendorAndSalary(
            queryRunner,
            staff,
            {
              vendor_id: transfer.new_vendor_id,
              location_id: transfer.new_location_id,
              salary_rate: transfer.salary_rate,
              allowance: transfer.allowance,
              status_id: 1,
            },
            transfer.created_by,
          );
          const isVendorChanged = staff.vendor_id !== transfer.new_vendor_id;

          const isLocationChanged =
            staff.location_id !== transfer.new_location_id;

          const updatedStaff = await this.staffsRepository.findOne({
            where: { id: staff.id },
            relations: [
              "status",
              "assignmentStatus",
              "createdBy",
              "updatedBy",
              "location",
              "vendor",
              "position",
            ],
          });

          if (!updatedStaff) {
            throw new Error(`Failed to retrieve updated staff ${staff.id}`);
          }

          let generatedStaffCode: string | null = null;

          generatedStaffCode = await this.generateStaffCode(
            transfer.new_vendor_id,
            transfer.new_location_id,
            transfer.access_key_id,
          );

          await queryRunner.manager.update(Staff, updatedStaff.id, {
            staff_code: generatedStaffCode,
            assign_status_id: isLocationChanged
              ? STATUS_IDS.NO_ASSIGNMENT
              : updatedStaff.assign_status_id,
          });

          updatedStaff.staff_code = generatedStaffCode;

          const activeAssignments = await queryRunner.manager.find(
            StaffWarehouse,
            {
              where: {
                staff_id: staff.id,
                staff_code: staff.staff_code,
              },
            },
          );

          const currentAssignments = activeAssignments.filter(
            (x) => !x.end_date && x.location_id === staff.location_id,
          );

          for (const assignment of currentAssignments) {
            assignment.end_date = transfer.effectivity_date;
            assignment.approval_status_id = STATUS_IDS.INACTIVE;
            assignment.updated_by = transfer.created_by;
          }

          await queryRunner.manager.save(currentAssignments);

          // Only recreate assignments if only the vendor changed
          if (!isLocationChanged && isVendorChanged) {
            const newAssignments = await Promise.all(
              currentAssignments.map(async (assignment) => {
                const approval_status_id = await this.getApprovalStatusId(
                  assignment.warehouse_id,
                );

                return queryRunner.manager.create(StaffWarehouse, {
                  staff_id: updatedStaff.id,
                  staff_code: generatedStaffCode,
                  warehouse_id: assignment.warehouse_id,
                  location_id: assignment.location_id,
                  vendor_id: transfer.new_vendor_id,
                  effectivity_date: transfer.effectivity_date,
                  end_date: null,
                  remarks: assignment.remarks,
                  status_id: assignment.status_id,
                  approval_status_id,
                  access_key_id: assignment.access_key_id,
                  created_by: transfer.created_by,
                  updated_by: transfer.created_by,
                });
              }),
            );

            const savedAssignments =
              await queryRunner.manager.save(newAssignments);

            for (const staffWarehouseDetails of savedAssignments) {
              try {
                const staffWarehouseActionId =
                  staffWarehouseDetails.approval_status_id ===
                  STATUS_IDS.FOR_APPROVAL
                    ? ACTION_IDS.ACTIVATE
                    : ACTION_IDS.APPROVE;

                await this.actionLogsService.logAction({
                  action_id: staffWarehouseActionId,
                  ref_id: staffWarehouseDetails.id,
                  module_name: "STAFF STORE ASSIGNMENTS",
                  description:
                    staffWarehouseActionId === ACTION_IDS.APPROVE
                      ? "Approved"
                      : "For Approval",
                  raw_data: JSON.stringify({
                    id: staffWarehouseDetails.id,
                    approval_status_id:
                      staffWarehouseDetails.approval_status_id,
                  }),
                  created_by: transfer.created_by,
                });
              } catch (err) {
                logger.error("Action log failed for staff deploy:", err);
              }
            }
          }
          // }

          await queryRunner.manager.save(StaffHistory, {
            staff_id: updatedStaff.id,
            staff_code: updatedStaff.staff_code,
            last_name: updatedStaff.last_name,
            first_name: updatedStaff.first_name,
            email: updatedStaff.email,
            middle_name: updatedStaff.middle_name,
            location_id: transfer.new_location_id,
            vendor_id: transfer.new_vendor_id,
            assign_status_id: isLocationChanged
              ? STATUS_IDS.NO_ASSIGNMENT
              : updatedStaff.assign_status_id,
            position_id: updatedStaff.position_id,
            is_institutional: updatedStaff.is_institutional,
            access_key_id: updatedStaff.access_key_id,
            sss_number: updatedStaff.sss_number,
            pagibig_number: updatedStaff.pagibig_number,
            phil_health_number: updatedStaff.phil_health_number,
            tin: updatedStaff.tin,
            remarks: transfer.remarks,
            overall_remarks: updatedStaff.overall_remarks,
            store_request: updatedStaff.store_request,
            hired_date: updatedStaff.hired_date,
            to_hr_date: updatedStaff.to_hr_date,
            to_sts_date: updatedStaff.to_sts_date,
            approved_eprf_date: updatedStaff.approved_eprf_date,
            req_completion_date: updatedStaff.req_completion_date,
            actual_deployment_date: updatedStaff.actual_deployment_date,
            separated_date: updatedStaff.separated_date,
            birthday: updatedStaff.birthday,
            contact_number: updatedStaff.contact_number,
            status_id: updatedStaff.status_id,
            effectivity_date: updatedStaff.effectivity_date,
            old_dws_id: updatedStaff.old_dws_id,
            old_dws_code: updatedStaff.old_dws_code,
            warehouse_id: isLocationChanged ? null : updatedStaff.warehouse_id,
            created_by: transfer.created_by,
            updated_by: transfer.created_by,
          });

          await this.userAuditTrailCreateService.create(
            {
              service: "StaffsService",
              method: "staffTransfer",
              raw_data: JSON.stringify(updatedStaff),
              description: `Staff transfer executed for ${transfer.staff_id} - ${staff.first_name} ${staff.last_name} from Vendor: ${oldVendor} / Location: ${oldLocation}`,
              status_id: 1,
            },
            transfer.created_by,
          );

          transfer.status = true;

          await queryRunner.manager.save(StaffTransfers, transfer);

          await queryRunner.commitTransaction();

          try {
            await this.actionLogsService.logAction({
              module_name: this.module_name,
              ref_id: updatedStaff.id,
              action_id: ACTION_IDS.TRANSFER,
              description: `Staff transferred ${updatedStaff.first_name} ${updatedStaff.last_name} | Vendor: ${oldVendor} → ${
                newVendor
              } | Location: ${oldLocation} → ${newLocation}`,
              raw_data: JSON.stringify({
                id: updatedStaff.id,
                old_vendor: staff.vendor_id,
                new_vendor: updatedStaff.vendor_id,
                old_location: staff.location_id,
                new_location: updatedStaff.location_id,
                new_staff_code: generatedStaffCode,
                transfer_id: transfer.id,
                scheduled_transfer: true,
              }),
              created_by: transfer.created_by,
            });
          } catch (err) {
            logger.error("Action log failed for scheduled transfer:", err);
          }

          const response =
            this.responseMapperService.mapEntityToResponse(updatedStaff);

          try {
            this.sseEventEmitter.emitUpdate("staffs", response.id, response);

            this.sseEventEmitter.emitUpdate(
              "staff_vendor_salaries",
              response.id,
              response,
            );

            this.sseEventEmitter.emitUpdate(
              "staff_transfers",
              response.id,
              response,
            );

            logger.info(`SSE events emitted.`);
          } catch (err) {
            logger.error("SSE event failed for scheduled transfer:");
            logger.error(err);
          }
        } catch (err: any) {
          await queryRunner.rollbackTransaction();

          logger.error(
            `Scheduled transfer failed. Transfer ID: ${transfer.id}`,
          );

          logger.error(`Error Message: ${err?.message}`);

          logger.error(`Error Stack: ${err?.stack}`);
        } finally {
          await queryRunner.release();

          logger.info(`QueryRunner released for transfer ${transfer.id}`);
        }
      }
    } catch (err: any) {
      logger.error(`processScheduledTransfers failed: ${err?.message}`);
      logger.error(err?.stack);
    } finally {
      this.isTransferRunning = false;
      await this.redisLockService.releaseLock("lock:staff_scheduled_transfers");
    }
  }

  private async syncVendorAndSalary(
    queryRunner: QueryRunner,
    staff: any,
    dto: {
      vendor_id: number;
      location_id: number;
      salary_rate?: number;
      allowance?: number;
      status_id?: number;
    },
    userId: number,
  ) {
    try {
      // Find an existing StaffVendorSalary for this exact combination.
      const staffVendorSalary = await queryRunner.manager.findOne(
        StaffVendorSalary,
        {
          where: {
            staff_id: staff.id,
            vendor_id: dto.vendor_id,
            location_id: dto.location_id,
          },
          order: {
            id: "DESC",
          },
        },
      );

      let finalStaffVendorSalary = staffVendorSalary;
      let isVendorSalaryCreated = false;

      // Create StaffVendorSalary only if the combination does not exist.
      if (!finalStaffVendorSalary) {
        finalStaffVendorSalary = await queryRunner.manager.save(
          StaffVendorSalary,
          queryRunner.manager.create(StaffVendorSalary, {
            staff_id: staff.id,
            vendor_id: dto.vendor_id,
            location_id: dto.location_id,
            access_key_id: staff.access_key_id,
            status_id: dto.status_id || 1,
            created_by: userId,
            updated_by: userId,
          }),
        );

        isVendorSalaryCreated = true;
      }

      // Normalize salary and allowance values.
      const salaryRate = Number(dto.salary_rate ?? 0);
      const allowance = Number(dto.allowance ?? 0);

      // Check whether the exact StaffSalary combination already exists.
      const existingStaffSalary = await queryRunner.manager.findOne(
        StaffSalary,
        {
          where: {
            staff_id: staff.id,
            staff_vendor_id: finalStaffVendorSalary.id,
          },
          order: {
            id: "DESC",
          },
        },
      );

      let finalStaffSalary = existingStaffSalary;
      let isStaffSalaryCreated = false;

      // Compare allowance and salary rate only for StaffSalary.
      const isSalaryChanged =
        !existingStaffSalary ||
        Number(existingStaffSalary.salary_rate ?? 0) !== salaryRate ||
        Number(existingStaffSalary.allowance ?? 0) !== allowance;

      // Insert StaffSalary only if it does not exist
      // or the allowance/salary rate has changed.
      if (isSalaryChanged) {
        finalStaffSalary = await queryRunner.manager.save(
          StaffSalary,
          queryRunner.manager.create(StaffSalary, {
            staff_id: staff.id,
            staff_vendor_id: finalStaffVendorSalary.id,
            salary_rate: salaryRate,
            allowance: allowance,
            access_key_id: staff.access_key_id,
            status_id: dto.status_id || 1,
            created_by: userId,
            updated_by: userId,
          }),
        );

        isStaffSalaryCreated = true;
      }

      return {
        staffVendorSalary: finalStaffVendorSalary,
        staffSalary: finalStaffSalary,
        staffVendorSalaryCreated: isVendorSalaryCreated,
        staffSalaryCreated: isStaffSalaryCreated,
        changed: isVendorSalaryCreated || isStaffSalaryCreated,
      };
    } catch (err: any) {
      logger.error({
        event: "syncVendorAndSalary_failed",
        staff_id: staff.id,
        message: err?.message,
        stack: err?.stack,
      });

      throw err;
    }
  }

  async revertStaff(
    id: number,
    revertStaffDto: RevertStaffDto,
    userId: number,
  ): Promise<any> {
    try {
      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
        ],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      const newStatusId = 20;
      const newStatusName = "Revert";

      await this.staffsRepository.update(id, {
        assign_status_id: newStatusId,
        remarks: revertStaffDto.remarks,
      });

      const updatedStaff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
        ],
      });

      if (!updatedStaff) {
        throw new Error("Failed to retrieve updated staff");
      }

      const staffHistory = this.staffHistoriesRepository.save({
        staff_id: updatedStaff.id,
        old_dws_code: updatedStaff.old_dws_code,
        old_dws_id: updatedStaff.old_dws_id,
        staff_code: updatedStaff.staff_code,
        last_name: updatedStaff.last_name,
        first_name: updatedStaff.first_name,
        middle_name: updatedStaff.middle_name,
        email: updatedStaff.email,

        location_id: updatedStaff.location_id,
        vendor_id: updatedStaff.vendor_id,
        assign_status_id: updatedStaff.assign_status_id,
        position_id: updatedStaff.position_id,
        is_institutional: updatedStaff.is_institutional,

        access_key_id: updatedStaff.access_key_id,

        sss_number: updatedStaff.sss_number,
        pagibig_number: updatedStaff.pagibig_number,
        phil_health_number: updatedStaff.phil_health_number,
        tin: updatedStaff.tin,

        warehouse_id: updatedStaff.warehouse_id,
        effectivity_date: updatedStaff.effectivity_date,

        remarks: updatedStaff.remarks,
        overall_remarks: updatedStaff.overall_remarks,
        store_request: updatedStaff.store_request,

        hired_date: updatedStaff.hired_date,
        to_hr_date: updatedStaff.to_hr_date,
        to_sts_date: updatedStaff.to_sts_date,
        approved_eprf_date: updatedStaff.approved_eprf_date,
        req_completion_date: updatedStaff.req_completion_date,
        actual_deployment_date: updatedStaff.actual_deployment_date,
        separated_date: updatedStaff.separated_date,
        birthday: updatedStaff.birthday,

        contact_number: updatedStaff.contact_number,

        status_id: updatedStaff.status_id,

        created_by: userId,
        updated_by: userId,
      });

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "toggleStatus",
          raw_data: JSON.stringify(updatedStaff),
          description: `Toggled status for staff ${id} - ${updatedStaff.first_name} ${updatedStaff.last_name} to ${newStatusName}`,
          status_id: 1,
        },
        userId,
      );

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: updatedStaff.id,
          action_id: ACTION_IDS.REVERT,
          description: `Change staff ${updatedStaff.first_name} ${updatedStaff.last_name} to ${newStatusName}. Remarks: ${updatedStaff.remarks || "No remarks provided"}`,
          raw_data: JSON.stringify({
            id: updatedStaff.id,
            old_status: staff.status_id,
            new_status: newStatusId,
          }),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for toggleStatus:", err);
      }

      const response =
        this.responseMapperService.mapEntityToResponse(updatedStaff);

      // SSE Events
      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return response;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new Error("Failed to toggle status for staff");
    }
  }

  async staffDeploy(
    id: number,
    updateStaffDeployDto: UpdateStaffDeployDto,
    userId: number,
    accessKeyId?: number,
    isBulkUpload: boolean = false,
  ): Promise<any> {
    try {
      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
        ],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      const newWarehouseId = updateStaffDeployDto.warehouse_id;

      let staffWarehouse = await this.staffWarehouseRepository.findOne({
        where: {
          staff_id: staff.id,
          warehouse_id: newWarehouseId,
        },
      });

      const warehouse = await this.warehouseRepository.findOne({
        where: { id: newWarehouseId },
      });

      const approval_status_id =
        warehouse.pos_availability_id === POS_AVAILABILITY_IDS.WITH_POS
          ? STATUS_IDS.FOR_APPROVAL
          : STATUS_IDS.APPROVED;

      if (staffWarehouse) {
        // Update existing deployment
        staffWarehouse.staff_code = staff.staff_code;
        staffWarehouse.location_id = staff.location_id;
        staffWarehouse.vendor_id = staff.vendor_id;
        staffWarehouse.approval_status_id = approval_status_id;
        staffWarehouse.effectivity_date = this.safeDate(
          updateStaffDeployDto.effectivity_date,
        );
        staffWarehouse.end_date =
          this.safeDate(updateStaffDeployDto.end_date) || null;
        staffWarehouse.remarks = updateStaffDeployDto.remarks;
        staffWarehouse.updated_by = userId;
        staffWarehouse.access_key_id = accessKeyId;

        staffWarehouse =
          await this.staffWarehouseRepository.save(staffWarehouse);
      } else {
        // Create new deployment
        staffWarehouse = await this.staffWarehouseRepository.save(
          this.staffWarehouseRepository.create({
            staff_id: staff.id,
            warehouse_id: newWarehouseId,
            staff_code: staff.staff_code,
            location_id: staff.location_id,
            vendor_id: staff.vendor_id,
            approval_status_id: approval_status_id,
            effectivity_date: updateStaffDeployDto.effectivity_date,
            end_date: updateStaffDeployDto.end_date || null,
            remarks: updateStaffDeployDto.remarks,
            created_by: userId,
            updated_by: userId,
            access_key_id: accessKeyId,
          }),
        );
      }

      const staffWarehouseDetails = await this.staffWarehouseRepository.findOne(
        {
          where: { id: staffWarehouse.id },
          relations: ["warehouse"],
        },
      );

      const isBuddyUp = updateStaffDeployDto.action === "buddyup";
      const assignStatusId = isBuddyUp
        ? STATUS_IDS.TEMPORARY_ASSIGNMENT
        : STATUS_IDS.WITH_ASSIGNMENT;
      const actionId = isBuddyUp ? ACTION_IDS.BUDDY_UP : ACTION_IDS.DEPLOY;

      if (staffWarehouse) {
        await this.staffsRepository.update(id, {
          assign_status_id: assignStatusId,
          warehouse_id: staffWarehouseDetails.warehouse_id,
          effectivity_date: staffWarehouseDetails.effectivity_date,
          updated_by: staffWarehouseDetails.updated_by,
        });

        const updatedStaff = await this.staffsRepository.findOne({
          where: { id },
        });

        await this.staffHistoriesRepository.save({
          staff_id: updatedStaff.id,
          old_dws_code: updatedStaff.old_dws_code,
          old_dws_id: updatedStaff.old_dws_id,
          staff_code: updatedStaff.staff_code,
          last_name: updatedStaff.last_name,
          first_name: updatedStaff.first_name,
          email: updatedStaff.email,
          middle_name: updatedStaff.middle_name,
          location_id: updatedStaff.location_id,
          vendor_id: updatedStaff.vendor_id,
          assign_status_id: updatedStaff.assign_status_id,
          position_id: updatedStaff.position_id,
          is_institutional: updatedStaff.is_institutional,
          access_key_id: updatedStaff.access_key_id,
          sss_number: updatedStaff.sss_number,
          pagibig_number: updatedStaff.pagibig_number,
          phil_health_number: updatedStaff.phil_health_number,
          tin: updatedStaff.tin,
          remarks: updatedStaff.remarks,
          overall_remarks: updatedStaff.overall_remarks,
          store_request: updatedStaff.store_request,
          hired_date: updatedStaff.hired_date,
          to_hr_date: updatedStaff.to_hr_date,
          to_sts_date: updatedStaff.to_sts_date,
          approved_eprf_date: updatedStaff.approved_eprf_date,
          req_completion_date: updatedStaff.req_completion_date,
          actual_deployment_date: updatedStaff.actual_deployment_date,
          separated_date: updatedStaff.separated_date,
          birthday: updatedStaff.birthday,
          contact_number: updatedStaff.contact_number,
          status_id: updatedStaff.status_id,
          warehouse_id: updatedStaff.warehouse_id,
          effectivity_date: updatedStaff.effectivity_date,
          created_by: userId,
          updated_by: userId,
        });
      }

      const staffWarehouseAction_id =
        approval_status_id === STATUS_IDS.FOR_APPROVAL
          ? ACTION_IDS.ACTIVATE
          : ACTION_IDS.APPROVE;

      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "staffTransfer",
          raw_data: JSON.stringify(staffWarehouse),
          description: `Staff Deploy executed for ${id} - ${staff.first_name} ${staff.last_name} to ${NAMING_CONVENTION.WAREHOUSE}: ${staffWarehouseDetails.warehouse.warehouse_name} `,
          status_id: 1,
        },
        userId,
        !isBulkUpload,
      );

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: staff.id,
          action_id: actionId,
          description: `Staff ${staff.first_name} ${staff.last_name} Deployed to ${NAMING_CONVENTION.WAREHOUSE}: ${staffWarehouseDetails.warehouse.warehouse_name}`,
          raw_data: JSON.stringify({
            staffWarehouse,
          }),
          created_by: userId,
        });

        await this.actionLogsService.logAction({
          action_id: staffWarehouseAction_id,
          ref_id: staffWarehouseDetails.id,
          module_name: "STAFF STORE ASSIGNMENTS",
          description:
            staffWarehouseAction_id === ACTION_IDS.APPROVE
              ? "Approved"
              : "For Approval",
          raw_data: JSON.stringify({ id, approval_status_id }),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for staff deploy:", err);
      }

      const response =
        this.responseMapperService.mapEntityToResponse(staffWarehouse);

      if (!isBulkUpload) {
        try {
          this.sseEventEmitter.emitUpdate("staffs", response.id, response);
          this.sseEventEmitter.emitUpdate(
            "staff_warehouses",
            response.id,
            response,
          );
        } catch (err) {
          logger.error("SSE event failed:", err);
        }
      }

      return response;
    } catch (error) {
      logger.error("Staff deploy failed:", error);
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw error;
    }
  }

  private parseExcelBoolean = (val: any): boolean => {
    if (val === null || val === undefined) return false;
    if (typeof val === "boolean") return val;
    if (typeof val === "number") return val === 1;
    const str = String(val).trim().toUpperCase();
    return ["TRUE", "YES", "Y", "1"].includes(str);
  };

  async uploadExcel(
    file: Express.Multer.File,
    userId: number,
    accessKeyId?: number,
    roleId?: number,
  ) {
    const XLSX = require("xlsx");

    const workbook = XLSX.readFile(file.path);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const rows = XLSX.utils.sheet_to_json(sheet, {
      raw: true,
      defval: null,
    });

    const success = [];
    const errors = [];

    const [allowedLocationIds, allowedVendorIds] = await Promise.all([
      userId && roleId
        ? this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          )
        : Promise.resolve([]),
      userId && roleId
        ? this.commonUtilitiesService.getUserAllowedVendorIds(
            userId,
            roleId,
            accessKeyId,
          )
        : Promise.resolve([]),
    ]);

    const requiresTraining = ACCESS_PROCESS.STAFF_TRAINING.includes(
      Number(accessKeyId),
    );

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      try {
        // Skip completely empty row
        if (!row["First Name"] && !row["Last Name"]) {
          continue;
        }

        // REQUIRED FIELD VALIDATION
        const requiredFields = [
          "First Name",
          "Last Name",
          "Location",
          "Position",
          "Vendor",
          "Brand",
          "Category Type",
          "Is Institutional",
        ];

        const missingFields = requiredFields.filter(
          (field) =>
            row[field] === null ||
            row[field] === undefined ||
            String(row[field]).trim() === "",
        );

        if (missingFields.length > 0) {
          errors.push({
            row: i + 2,
            error: `Missing required field(s): ${missingFields.join(", ")}`,
          });

          continue;
        }

        const locationValue = this.normalizeValue(row["Location"]);
        const positionValue = this.normalizeValue(row["Position"]);
        const vendorValue = this.normalizeValue(row["Vendor"]);
        const brandValue = this.normalizeValue(row["Brand"]);
        const categoryTypeValue = this.normalizeValue(row["Category Type"]);

        const location = await this.locationRepository
          .createQueryBuilder("location")
          .where("REPLACE(UPPER(location.location_name), ' ', '') = :value", {
            value: locationValue,
          })
          .getOne();

        const position = await this.positionRepository
          .createQueryBuilder("position")
          .where("REPLACE(UPPER(position.position_name), ' ', '') = :value", {
            value: positionValue,
          })
          .getOne();

        const vendor = await this.vendorRepository
          .createQueryBuilder("vendor")
          .where(
            "REPLACE(UPPER(vendor.service_provider_name), ' ', '') = :value",
            { value: vendorValue },
          )
          .getOne();

        const brand = await this.brandRepository
          .createQueryBuilder("brand")
          .where("REPLACE(UPPER(brand.brand_name), ' ', '') = :value", {
            value: brandValue,
          })
          .getOne();

        const categoryType = await this.categoryTypeRepository
          .createQueryBuilder("categoryType")
          .where(
            "REPLACE(UPPER(categoryType.category_type_name), ' ', '') = :value",
            { value: categoryTypeValue },
          )
          .getOne();

        if (!location) {
          errors.push({
            row: i + 2,
            error: `Location '${row["Location"]}' not found`,
          });
          continue;
        }

        if (
          allowedLocationIds.length > 0 &&
          !allowedLocationIds.includes(location.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not allowed to assign location '${row["Location"]}'`,
          });
          continue;
        }

        if (!position) {
          errors.push({
            row: i + 2,
            error: `Position '${row["Position"]}' not found`,
          });
          continue;
        }

        if (!vendor) {
          errors.push({
            row: i + 2,
            error: `Vendor '${row["Vendor"]}' not found`,
          });
          continue;
        }

        if (
          allowedVendorIds.length > 0 &&
          !allowedVendorIds.includes(vendor.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not allowed to assign vendor '${row["Vendor"]}'`,
          });
          continue;
        }

        if (!brand) {
          errors.push({
            row: i + 2,
            error: `Brand '${row["Brand"]}' not found`,
          });
          continue;
        }

        if (!categoryType) {
          errors.push({
            row: i + 2,
            error: `Category Type '${row["Category Type"]}' not found`,
          });
          continue;
        }

        const firstName = row["First Name"].toUpperCase().trim();
        const lastName = row["Last Name"].toUpperCase().trim();
        const middleName = (row["Middle Name"] || "").toUpperCase().trim();
        const staffCode = row["Staff Code"]?.toString().trim();
        const dwsCode = row["DWS Code"]?.toString().trim();
        const dwsId = row["DWS ID"]?.toString().trim();

        const isInstitutional = this.parseExcelBoolean(row["Is Institutional"]);

        let existingRecord = null;

        if (staffCode) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              staff_code: staffCode,
            },
          });
        }

        if (!existingRecord && dwsId) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              old_dws_id: dwsId,
            },
          });
        }

        // if (!existingRecord && dwsCode) {
        //   existingRecord = await this.staffsRepository.findOne({
        //     where: {
        //       old_dws_code: dwsCode,
        //     },
        //   });
        // }

        if (!existingRecord && !staffCode && !dwsId) {
          const whereCondition: any = {
            first_name: firstName,
            last_name: lastName,
          };

          if (middleName) {
            whereCondition.middle_name = middleName;
          }

          existingRecord = await this.staffsRepository.findOne({
            where: whereCondition,
          });
        }

        const TIN = String(row["TIN"] || "").trim();
        const SSS = String(row["SSS Number"] || "").trim();
        const PAGIBIG = String(row["PAGIBIG Number"] || "").trim();
        const PHILHEALTH = String(row["Phil Health Number"] || "").trim();
        const EMAIL = String(row["Email"] || "").trim();

        if (isInstitutional === true && !EMAIL) {
          errors.push({
            row: i + 2,
            error: "Email is required when Is Institutional is Yes or True.",
          });
          continue;
        }

        if (EMAIL && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(EMAIL)) {
          errors.push({
            row: i + 2,
            error: `Invalid email format: '${EMAIL}'.`,
          });
          continue;
        }

        if (!SSS) {
          errors.push({
            row: i + 2,
            error: "SSS Number is required.",
          });
          continue;
        }

        if (!/^\d{10}$/.test(SSS)) {
          errors.push({
            row: i + 2,
            error: "SSS Number must be exactly 10 digits.",
          });
          continue;
        }

        if (!TIN) {
          errors.push({
            row: i + 2,
            error: "TIN Number is required.",
          });
          continue;
        }

        if (!/^\d{9}$/.test(TIN)) {
          errors.push({
            row: i + 2,
            error: "TIN Number must be exactly 9 digits.",
          });
          continue;
        }

        if (!PAGIBIG) {
          errors.push({
            row: i + 2,
            error: "PAGIBIG Number is required.",
          });
          continue;
        }

        if (!/^\d{12}$/.test(PAGIBIG)) {
          errors.push({
            row: i + 2,
            error: "PAGIBIG Number must be exactly 12 digits.",
          });
          continue;
        }

        if (!PHILHEALTH) {
          errors.push({
            row: i + 2,
            error: "PHILHEALTH Number is required.",
          });
          continue;
        }

        if (!/^\d{12}$/.test(PHILHEALTH)) {
          errors.push({
            row: i + 2,
            error: "PHILHEALTH Number must be exactly 12 digits.",
          });
          continue;
        }

        const formattedBirthday = this.formatDateToString(row["Birthday"]);
        this.validateBirthday(formattedBirthday);

        const existingTin = await this.staffsRepository.findOne({
          where: { tin: TIN },
        });

        const existingSSS = await this.staffsRepository.findOne({
          where: { sss_number: SSS },
        });

        const existingPagibig = await this.staffsRepository.findOne({
          where: { pagibig_number: PAGIBIG },
        });

        const existingPhilHealth = await this.staffsRepository.findOne({
          where: { phil_health_number: PHILHEALTH },
        });

        const existingEmail = await this.staffsRepository.findOne({
          where: { email: EMAIL },
        });

        if (existingTin && existingTin.id !== existingRecord?.id) {
          errors.push({
            row: i + 2,
            error: `TIN '${TIN}' already exists for another staff`,
          });
          continue;
        }

        if (existingSSS && existingSSS.id !== existingRecord?.id) {
          errors.push({
            row: i + 2,
            error: `SSS '${SSS}' already exists for another staff`,
          });
          continue;
        }

        if (existingPagibig && existingPagibig.id !== existingRecord?.id) {
          errors.push({
            row: i + 2,
            error: `PAGIBIG '${PAGIBIG}' already exists for another staff`,
          });
          continue;
        }

        if (
          existingPhilHealth &&
          existingPhilHealth.id !== existingRecord?.id
        ) {
          errors.push({
            row: i + 2,
            error: `PHILHEALTH '${PHILHEALTH}' already exists for another staff`,
          });
          continue;
        }

        let savedStaff;
        let savedStaffBrand;
        let savedStaffCategoryType;
        let savedStaffVendorSalary;

        if (existingRecord) {
          existingRecord.contact_number = row["Contact Number"];

          // Retain existing staff code if Excel does not provide one.
          if (staffCode) {
            existingRecord.staff_code = staffCode;
          }

          existingRecord.first_name = firstName;
          existingRecord.last_name = lastName;
          existingRecord.email = row["Email"];
          existingRecord.middle_name = middleName;
          existingRecord.birthday = formattedBirthday;
          existingRecord.location_id = location.id;
          existingRecord.vendor_id = vendor.id;
          existingRecord.position_id = position.id;
          existingRecord.access_key_id = accessKeyId;
          existingRecord.is_institutional = isInstitutional;
          existingRecord.store_request = row["Store Request"];
          existingRecord.sss_number = row["SSS Number"];
          existingRecord.tin = row["TIN"];
          existingRecord.old_dws_code = dwsCode;
          existingRecord.old_dws_id = dwsId;
          existingRecord.pagibig_number = row["PAGIBIG Number"];
          existingRecord.phil_health_number = row["Phil Health Number"];
          existingRecord.remarks = row["Remarks"];

          existingRecord.hired_date = this.formatDateToString(
            row["Hired Date"],
          );

          existingRecord.to_hr_date = this.formatDateToString(
            row["To HR Date"],
          );

          existingRecord.separated_date = this.formatDateToString(
            row["Seperated Date"],
          );

          existingRecord.to_sts_date = this.formatDateToString(
            row["To STS Date"],
          );

          existingRecord.approved_eprf_date = this.formatDateToString(
            row["Approved EPRF Date"],
          );

          existingRecord.req_completion_date = this.formatDateToString(
            row["Req Completion Date"],
          );

          existingRecord.actual_deployment_date = this.formatDateToString(
            row["Actual Deployment Date"],
          );

          existingRecord.overall_remarks = row["Overall Remarks"];
          existingRecord.updated_by = userId;

          savedStaff = await this.staffsRepository.save(existingRecord);

          let existingStaffBrand = await this.staffBrandsRepository.findOne({
            where: {
              staff_id: savedStaff.id,
              access_key_id: accessKeyId,
            },
          });

          if (existingStaffBrand) {
            existingStaffBrand.brand_id = brand.id;
            existingStaffBrand.status_id = 1;
            existingStaffBrand.updated_by = userId;

            savedStaffBrand =
              await this.staffBrandsRepository.save(existingStaffBrand);
          } else {
            savedStaffBrand = await this.staffBrandsRepository.save(
              this.staffBrandsRepository.create({
                staff_id: savedStaff.id,
                brand_id: brand.id,
                access_key_id: accessKeyId,
                status_id: 1,
                created_by: userId,
                updated_by: userId,
              }),
            );
          }

          let existingCategoryType =
            await this.staffCategoryTypesRepository.findOne({
              where: {
                staff_id: savedStaff.id,
                access_key_id: accessKeyId,
              },
            });

          if (existingCategoryType) {
            existingCategoryType.category_type_id = categoryType.id;
            existingCategoryType.status_id = 1;
            existingCategoryType.updated_by = userId;

            savedStaffCategoryType =
              await this.staffCategoryTypesRepository.save(
                existingCategoryType,
              );
          } else {
            savedStaffCategoryType =
              await this.staffCategoryTypesRepository.save(
                this.staffCategoryTypesRepository.create({
                  staff_id: savedStaff.id,
                  category_type_id: categoryType.id,
                  access_key_id: accessKeyId,
                  status_id: 1,
                  created_by: userId,
                  updated_by: userId,
                }),
              );
          }

          const queryRunner =
            this.staffsRepository.manager.connection.createQueryRunner();

          try {
            await queryRunner.connect();

            const result = await this.syncVendorAndSalary(
              queryRunner,
              savedStaff,
              {
                vendor_id: vendor.id,
                location_id: location.id,
                salary_rate: 0,
                allowance: 0,
                status_id: STATUS_IDS.ACTIVE,
              },
              userId,
            );

            savedStaffVendorSalary = result.staffVendorSalary;
          } finally {
            await queryRunner.release();
          }
        } else {
          // NEW STAFF ONLY:
          // Generate staff code automatically when training is not required

          let generatedStaffCode: string | null = staffCode || null;

          if (!requiresTraining && !generatedStaffCode) {
            generatedStaffCode = await this.generateStaffCode(
              vendor.id,
              location.id,
              accessKeyId,
            );
          }

          const newStaff = this.staffsRepository.create({
            first_name: firstName,
            staff_code: generatedStaffCode,
            contact_number: row["Contact Number"],
            last_name: lastName,
            middle_name: middleName,
            email: row["Email"],
            birthday: formattedBirthday,
            location_id: location.id,
            vendor_id: vendor.id,
            position_id: position.id,
            is_institutional: isInstitutional,
            access_key_id: accessKeyId,

            // Training-required access keys retain the existing assignment status.
            // Access keys without training are automatically PASSED.
            assign_status_id: requiresTraining
              ? STATUS_IDS.TRAINEE
              : STATUS_IDS.NO_ASSIGNMENT,

            store_request: row["Store Request"],
            sss_number: SSS,
            tin: TIN,
            pagibig_number: PAGIBIG,
            phil_health_number: PHILHEALTH,
            remarks: row["Remarks"],
            hired_date: this.formatDateToString(row["Hired Date"]),
            to_hr_date: this.formatDateToString(row["To HR Date"]),
            separated_date: this.formatDateToString(row["Seperated Date"]),
            to_sts_date: this.formatDateToString(row["To STS Date"]),
            old_dws_code: dwsCode,
            old_dws_id: dwsId,
            approved_eprf_date: this.formatDateToString(
              row["Approved EPRF Date"],
            ),
            req_completion_date: this.formatDateToString(
              row["Req Completion Date"],
            ),
            actual_deployment_date: this.formatDateToString(
              row["Actual Deployment Date"],
            ),
            overall_remarks: row["Overall Remarks"],

            status_id: STATUS_IDS.ACTIVE,
            created_by: userId,
            updated_by: userId,
          });

          savedStaff = await this.staffsRepository.save(newStaff);

          if (savedStaff) {
            try {
              await this.staffHistoriesRepository.save(
                this.staffHistoriesRepository.create({
                  ...savedStaff,
                  staff_id: savedStaff.id,
                }),
              );
            } catch (err) {
              logger.error("Failed to create staff history:", err);
            }
          }

          savedStaffBrand = await this.staffBrandsRepository.save(
            this.staffBrandsRepository.create({
              staff_id: savedStaff.id,
              brand_id: brand.id,
              access_key_id: accessKeyId,
              status_id: STATUS_IDS.ACTIVE,
              created_by: userId,
              updated_by: userId,
            }),
          );

          savedStaffCategoryType = await this.staffCategoryTypesRepository.save(
            this.staffCategoryTypesRepository.create({
              staff_id: savedStaff.id,
              category_type_id: categoryType.id,
              access_key_id: accessKeyId,
              status_id: STATUS_IDS.ACTIVE,
              created_by: userId,
              updated_by: userId,
            }),
          );

          const queryRunner =
            this.staffsRepository.manager.connection.createQueryRunner();

          try {
            await queryRunner.connect();

            const result = await this.syncVendorAndSalary(
              queryRunner,
              savedStaff,
              {
                vendor_id: vendor.id,
                location_id: location.id,
                salary_rate: 0,
                allowance: 0,
                status_id: STATUS_IDS.ACTIVE,
              },
              userId,
            );

            savedStaffVendorSalary = result.staffVendorSalary;
          } finally {
            await queryRunner.release();
          }
        }

        await this.userAuditTrailCreateService.create(
          {
            service: "StaffsService",
            method: "uploadExcel",
            raw_data: JSON.stringify(savedStaff),
            description: `Upload staff ${savedStaff.id} - ${savedStaff.first_name} ${savedStaff.last_name}`,
            status_id: 1,
          },
          userId,
        );

        if (savedStaffBrand) {
          await this.userAuditTrailCreateService.create(
            {
              service: "StaffsService",
              method: "create",
              raw_data: JSON.stringify(savedStaffBrand),
              description: `Staff Brand ${savedStaffBrand.id}`,
              status_id: 1,
            },
            userId,
          );
        }

        if (savedStaffCategoryType) {
          await this.userAuditTrailCreateService.create(
            {
              service: "StaffsService",
              method: "create",
              raw_data: JSON.stringify(savedStaffCategoryType),
              description: `Staff Category Type ${savedStaffCategoryType.id}`,
              status_id: 1,
            },
            userId,
          );
        }

        if (savedStaffVendorSalary) {
          await this.userAuditTrailCreateService.create(
            {
              service: "StaffsService",
              method: "create",
              raw_data: JSON.stringify(savedStaffVendorSalary),
              description: `Staff Vendor Salary ${savedStaffVendorSalary.id}`,
              status_id: 1,
            },
            userId,
          );
        }

        const staffWithRelations = await this.staffsRepository.findOne({
          where: { id: savedStaff.id },
          relations: [
            "status",
            "assignmentStatus",
            "createdBy",
            "updatedBy",
            "location",
            "vendor",
            "position",
            "staffBrands.brand",
            "staffCategoryTypes.categoryType",
            "staffVendorSalaries",
          ],
        });

        if (staffWithRelations) {
          try {
            const vendorName =
              staffWithRelations.vendor?.service_provider_name ?? "N/A";

            const locationName =
              staffWithRelations.location?.location_name ?? "N/A";

            await this.actionLogsService.logAction({
              module_name: this.module_name,
              ref_id: savedStaff.id,
              action_id: existingRecord ? ACTION_IDS.EDIT : ACTION_IDS.ADD,
              description: existingRecord
                ? `Updated staff ${savedStaff.staff_code ?? ""} - ${savedStaff.first_name} ${savedStaff.last_name} | Vendor: ${vendorName} | Location: ${locationName}`
                : `Created staff ${savedStaff.staff_code ?? ""} - ${savedStaff.first_name} ${savedStaff.last_name} | Vendor: ${vendorName} | Location: ${locationName}`,
              raw_data: JSON.stringify(row),
              created_by: userId,
            });
          } catch (err) {
            logger.error("Action log failed for upload:", err);
          }
        }

        success.push({
          row: i + 2,
          action: existingRecord ? "updated" : "inserted",
          data: staffWithRelations,
        });
      } catch (error) {
        errors.push({
          row: i + 2,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    return {
      inserted_count: success.filter((s) => s.action === "inserted").length,
      updated_count: success.filter((s) => s.action === "updated").length,

      inserted_row_numbers: success
        .filter((s) => s.action === "inserted")
        .map((s) => s.row),

      updated_row_numbers: success
        .filter((s) => s.action === "updated")
        .map((s) => s.row),

      success,
      errors,
    };
  }

  private formatDateToString(date: Date | string | number): string | null {
    if (!date) return null;

    if (typeof date === "number") {
      const parsed = XLSX.SSF.parse_date_code(date);

      if (!parsed) return null;

      return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;
    }

    // dd/MM/yyyy
    if (typeof date === "string") {
      const value = date.trim();

      const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);

      if (match) {
        const [, day, month, year] = match;
        return `${year}-${month}-${day}`;
      }

      const parsed = new Date(value);

      if (!isNaN(parsed.getTime())) {
        return `${parsed.getFullYear()}-${String(parsed.getMonth() + 1).padStart(2, "0")}-${String(parsed.getDate()).padStart(2, "0")}`;
      }

      return null;
    }

    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }

  async uploadStaffTransfer(
    file: Express.Multer.File,
    userId: number,
    accessKeyId?: number,
    roleId?: number,
  ) {
    const XLSX = require("xlsx");

    const workbook = XLSX.readFile(file.path);

    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const rows = XLSX.utils.sheet_to_json(sheet, {
      raw: false,
      dateNF: "yyyy-mm-dd",
      defval: null,
    });

    const success = [];
    const errors = [];

    const [allowedLocationIds, allowedVendorIds] = await Promise.all([
      userId && roleId
        ? this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          )
        : Promise.resolve([]),
      userId && roleId
        ? this.commonUtilitiesService.getUserAllowedVendorIds(
            userId,
            roleId,
            accessKeyId,
          )
        : Promise.resolve([]),
    ]);

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      try {
        // REQUIRED FIELD VALIDATION
        const requiredFields = [
          // "Staff Code",
          "New Agency",
          "New Location",
          "Effectivity Date",
        ];

        const missingFields = requiredFields.filter(
          (field) =>
            row[field] === null ||
            row[field] === undefined ||
            String(row[field]).trim() === "",
        );

        if (missingFields.length > 0) {
          errors.push({
            row: i + 2,
            error: `Missing required field(s): ${missingFields.join(", ")}`,
          });

          continue;
        }

        const locationValue = this.normalizeValue(row["New Location"]);

        const location = await this.locationRepository
          .createQueryBuilder("location")
          .where("REPLACE(UPPER(location.location_name), ' ', '') = :value", {
            value: locationValue,
          })
          .getOne();

        if (!location) {
          errors.push({
            row: i + 2,
            error: `Location '${row["New Location"]}' not found`,
          });
          continue;
        }

        if (
          allowedLocationIds.length > 0 &&
          !allowedLocationIds.includes(location.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not permitted to transfer staff to location '${row["New Location"]}'.`,
          });
          continue;
        }

        const vendorValue = this.normalizeValue(row["New Agency"]);

        const vendor = await this.vendorRepository
          .createQueryBuilder("vendor")
          .where(
            "REPLACE(UPPER(vendor.service_provider_name), ' ', '') = :value",
            { value: vendorValue },
          )
          .getOne();

        if (!vendor) {
          errors.push({
            row: i + 2,
            error: `Agency '${row["New Agency"]}' not found`,
          });
          continue;
        }

        if (
          allowedVendorIds.length > 0 &&
          !allowedVendorIds.includes(vendor.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not permitted to transfer staff to agency '${row["New Agency"]}'.`,
          });
          continue;
        }

        const staffCode = row["Staff Code"]?.toString().trim();
        const dwsCode = row["DWS Code"]?.toString().trim();

        let existingRecord = null;

        if (staffCode) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              staff_code: staffCode,
              status_id: STATUS_IDS.ACTIVE,
            },
          });
        }

        if (!existingRecord && dwsCode) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              old_dws_code: dwsCode,
              status_id: STATUS_IDS.ACTIVE,
            },
          });
        }

        if (!existingRecord) {
          errors.push({
            row: i + 2,
            error: `Staff not found. Staff Code: ${staffCode || "N/A"}, DWS Code: ${dwsCode || "N/A"}`,
          });
          continue;
        }

        const dto: UpdateStaffTransferDto = {
          vendor_id: vendor.id,
          location_id: location.id,
          salary_rate: Number(row["Salary Rate"]),
          allowance: Number(row["Allowance"]),
          remarks: row["Remarks"] ? String(row["Remarks"]).trim() : null,
          effectivity_date: row["Effectivity Date"],
        };

        const result = await this.staffTransfer(
          existingRecord.id,
          dto,
          userId,
          true, // ALLOWED SAME DETAILS
        );
        try {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: existingRecord.id,
            action_id: ACTION_IDS.TRANSFER,
            description: `Staff ${existingRecord.first_name} ${existingRecord.last_name} Transfer to Location: ${location.location_name}`,
            raw_data: JSON.stringify({
              source: "STAFF TRANSFER UPLOAD",
              staff_id: existingRecord.id,
              staff_code: existingRecord.staff_code,
              location_id: location.id,
              location_nane: location.location_name,
              effectivity_date: dto.effectivity_date,
              remarks: dto.remarks,
              row: i + 2,
            }),
            created_by: userId,
          });
        } catch (err) {
          logger.error(
            `Action log failed for uploaded staff deploy, staff_id=${existingRecord.id}:`,
            err,
          );
        }
        success.push({
          row: i + 2,
          action: "Staff Transfer Updated",
          data: {
            staff_name: `${existingRecord.first_name} ${existingRecord.last_name}`,
            location: {
              location_name: location.location_name,
            },
            vendor: {
              service_provider_name: vendor.service_provider_name,
            },
            salary_rate: dto.salary_rate,
            allowance: dto.allowance,
            effectivity_date: dto.effectivity_date,
            remarks: dto.remarks,
          },
        });
      } catch (error) {
        errors.push({
          row: i + 2,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    return {
      inserted_count: success.filter((s) => s.action === "inserted").length,
      updated_count: success.filter((s) => s.action === "updated").length,

      inserted_row_numbers: success
        .filter((s) => s.action === "inserted")
        .map((s) => s.row),

      updated_row_numbers: success
        .filter((s) => s.action === "updated")
        .map((s) => s.row),

      success,
      errors,
    };
  }

  private formatDate = (dateStr: string): string => {
    const date = new Date(dateStr);

    if (isNaN(date.getTime())) {
      throw new Error(`Invalid date: ${dateStr}`);
    }

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");

    return `${year}-${month}-${day}`;
  };

  async uploadStaffDeploy(
    file: Express.Multer.File,
    userId: number,
    accessKeyId?: number,
    roleId?: number,
  ) {
    const XLSX = require("xlsx");

    const workbook = XLSX.readFile(file.path);

    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const rows = XLSX.utils.sheet_to_json(sheet, {
      raw: false,
      dateNF: "yyyy-mm-dd",
      defval: null,
    });

    let userAllowedWarehouseIds: number[] = [];
    if (userId && roleId) {
      userAllowedWarehouseIds =
        await this.commonUtilitiesService.getUserAllowedWarehouseIds(
          userId,
          roleId,
          accessKeyId,
        );
    }

    const success = [];
    const errors = [];
    const deployedStaffIds: number[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      try {
        // REQUIRED FIELD VALIDATION
        const requiredFields = ["DWS ID", "New Store", "Effectivity Date"];

        const missingFields = requiredFields.filter(
          (field) =>
            row[field] === null ||
            row[field] === undefined ||
            String(row[field]).trim() === "",
        );

        if (missingFields.length > 0) {
          errors.push({
            row: i + 2,
            error: `Missing required field(s): ${missingFields.join(", ")}`,
          });

          continue;
        }

        const staffCode = row["Staff Code"]?.toString().trim();
        const dwsID = row["DWS ID"]?.toString().trim();

        let existingRecord = null;

        if (staffCode) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              staff_code: staffCode,
            },
          });
        }

        if (!existingRecord && dwsID) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              old_dws_id: dwsID,
            },
          });
        }

        if (!existingRecord) {
          errors.push({
            row: i + 2,
            error: `Staff not found. Staff Code: ${staffCode || "N/A"}, DWS ID: ${dwsID || "N/A"}`,
          });
          continue;
        }

        let allowedWarehouseIds: number[] | undefined = undefined;

        if (userId) {
          allowedWarehouseIds = await this.getStaffAllowedWarehouseIds(
            existingRecord.location_id,
          );
        }

        const warehouseName = row["New Store"]
          ? String(row["New Store"]).trim()
          : null;

        const warehouseIfs = row["BOS Code"]
          ? String(row["BOS Code"]).trim()
          : null;

        let warehouse = null;

        // PRIORITIZE STORE CODE
        if (warehouseIfs) {
          warehouse = await this.warehouseRepository.findOne({
            where: {
              warehouse_ifs: warehouseIfs,
              status_id: STATUS_IDS.ACTIVE,
            },
          });
        } else if (warehouseName) {
          warehouse = await this.warehouseRepository.findOne({
            where: {
              warehouse_name: warehouseName,
              status_id: STATUS_IDS.ACTIVE,
            },
          });
        }

        if (!warehouse) {
          errors.push({
            row: i + 2,
            error: warehouseIfs
              ? `Warehouse with BOS Code '${warehouseIfs}' not found`
              : `Warehouse '${warehouseName}' not found`,
          });
          continue;
        }

        if (
          allowedWarehouseIds &&
          !allowedWarehouseIds.includes(warehouse.id)
        ) {
          errors.push({
            row: i + 2,
            error: `${existingRecord.staff_code} is not allowed to be transferred to ${NAMING_CONVENTION.WAREHOUSE} '${row["New Store"]}'.`,
          });
          continue;
        }

        if (
          userAllowedWarehouseIds.length > 0 &&
          !userAllowedWarehouseIds.includes(warehouse.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not allowed to deploy staff to ${NAMING_CONVENTION.WAREHOUSE} '${row["New Store"]}'.`,
          });
          continue;
        }

        const dto: UpdateStaffDeployDto = {
          warehouse_id: warehouse.id,
          remarks: row["Remarks"] ? String(row["Remarks"]).trim() : null,
          effectivity_date: this.formatDate(row["Effectivity Date"]),
          end_date: row["End Date"] ? this.formatDate(row["End Date"]) : null,
          action: "deploy",
        };

        const result = await this.staffDeploy(
          existingRecord.id,
          dto,
          userId,
          accessKeyId,
          true,
        );

        // Collect successfully deployed staff IDs for the single SSE event
        deployedStaffIds.push(existingRecord.id);

        success.push({
          row: i + 2,
          action: "updated",
          message: "Staff Deploy Updated",
          data: {
            staff_name: `${existingRecord.first_name} ${existingRecord.last_name}`,
            warehouse: {
              warehouse_name: warehouse.warehouse_name,
            },
            effectivity_date: dto.effectivity_date,
            end_date: dto.end_date,
          },
        });
      } catch (error) {
        errors.push({
          row: i + 2,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // SINGLE SSE EMISSION AFTER ALL STAFF HAVE BEEN PROCESSED
    if (deployedStaffIds.length > 0) {
      this.sseEventEmitter.emitUpdate("staffs", deployedStaffIds[0]);
    }

    return {
      inserted_count: success.filter((s) => s.action === "inserted").length,
      updated_count: success.filter((s) => s.action === "updated").length,

      inserted_row_numbers: success
        .filter((s) => s.action === "inserted")
        .map((s) => s.row),

      updated_row_numbers: success
        .filter((s) => s.action === "updated")
        .map((s) => s.row),

      success,
      errors,
    };
  }

  async uploadStaffBuddyUp(
    file: Express.Multer.File,
    userId: number,
    accessKeyId?: number,
    roleId?: number,
  ) {
    const XLSX = require("xlsx");

    const workbook = XLSX.readFile(file.path);

    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const rows = XLSX.utils.sheet_to_json(sheet, {
      raw: false,
      dateNF: "yyyy-mm-dd",
      defval: null,
    });

    let userAllowedWarehouseIds: number[] = [];
    if (userId && roleId) {
      userAllowedWarehouseIds =
        await this.commonUtilitiesService.getUserAllowedWarehouseIds(
          userId,
          roleId,
          accessKeyId,
        );
    }

    const success = [];
    const errors = [];
    const buddyUpStaffIds: number[] = [];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      try {
        // REQUIRED FIELD VALIDATION
        const requiredFields = ["DWS ID", "New Store", "Effectivity Date"];

        const missingFields = requiredFields.filter(
          (field) =>
            row[field] === null ||
            row[field] === undefined ||
            String(row[field]).trim() === "",
        );

        if (missingFields.length > 0) {
          errors.push({
            row: i + 2,
            error: `Missing required field(s): ${missingFields.join(", ")}`,
          });

          continue;
        }

        const staffCode = row["Staff Code"]?.toString().trim();
        const dwsID = row["DWS ID"]?.toString().trim();

        let existingRecord = null;

        if (staffCode) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              staff_code: staffCode,
            },
          });
        }

        if (!existingRecord && dwsID) {
          existingRecord = await this.staffsRepository.findOne({
            where: {
              old_dws_id: dwsID,
            },
          });
        }

        if (!existingRecord) {
          errors.push({
            row: i + 2,
            error: `Staff with Staff Code '${staffCode}' not found`,
          });
          continue;
        }

        let allowedWarehouseIds: number[] | undefined = undefined;

        if (userId) {
          allowedWarehouseIds = await this.getStaffAllowedWarehouseIds(
            existingRecord.location_id,
          );
        }

        const warehouse = await this.warehouseRepository.findOne({
          where: { warehouse_name: row["New Store"] },
        });

        if (!warehouse) {
          errors.push({
            row: i + 2,
            error: `Warehouse '${row["New Store"]}' not found`,
          });
          continue;
        }

        if (
          allowedWarehouseIds &&
          !allowedWarehouseIds.includes(warehouse.id)
        ) {
          errors.push({
            row: i + 2,
            error: `${existingRecord.staff_code} is not allowed to be transferred to ${NAMING_CONVENTION.WAREHOUSE} '${row["New Store"]}'.`,
          });
          continue;
        }

        if (
          userAllowedWarehouseIds.length > 0 &&
          !userAllowedWarehouseIds.includes(warehouse.id)
        ) {
          errors.push({
            row: i + 2,
            error: `You are not allowed to deploy staff to ${NAMING_CONVENTION.WAREHOUSE} '${row["New Store"]}'.`,
          });
          continue;
        }

        const isBuddyUp =
          existingRecord.assign_status_id === STATUS_IDS.TEMPORARY_ASSIGNMENT;

        if (!isBuddyUp) {
          errors.push({
            row: i + 2,
            error: `Staff with Staff Code '${staffCode}' is already deployed`,
          });
          continue;
        }

        const dto: UpdateStaffDeployDto = {
          warehouse_id: warehouse.id,
          remarks: row["Remarks"] ? String(row["Remarks"]).trim() : null,
          effectivity_date: this.formatDate(row["Effectivity Date"]),
          end_date: row["End Date"] ? this.formatDate(row["End Date"]) : null,
          action: "buddyup",
        };

        const result = await this.staffDeploy(
          existingRecord.id,
          dto,
          userId,
          accessKeyId,
          true,
        );

        // Collect successfully updated staff IDs for the single SSE event
        buddyUpStaffIds.push(existingRecord.id);

        success.push({
          row: i + 2,
          action: "updated",
          message: "Staff Buddy Up Updated",
          data: {
            staff_name: `${existingRecord.first_name} ${existingRecord.last_name}`,
            warehouse: {
              warehouse_name: warehouse.warehouse_name,
            },
            effectivity_date: dto.effectivity_date,
            end_date: dto.end_date,
          },
        });
      } catch (error) {
        errors.push({
          row: i + 2,
          error: error instanceof Error ? error.message : "Unknown error",
        });
      }
    }

    // SINGLE SSE EMISSION AFTER ALL STAFF HAVE BEEN PROCESSED
    if (buddyUpStaffIds.length > 0) {
      this.sseEventEmitter.emitUpdate("staffs", buddyUpStaffIds[0], {
        action: "BULK_BUDDY_UP",
        staff_ids: buddyUpStaffIds,
        total_updated: buddyUpStaffIds.length,
      });
    }

    return {
      inserted_count: success.filter((s) => s.action === "inserted").length,
      updated_count: success.filter((s) => s.action === "updated").length,

      inserted_row_numbers: success
        .filter((s) => s.action === "inserted")
        .map((s) => s.row),

      updated_row_numbers: success
        .filter((s) => s.action === "updated")
        .map((s) => s.row),

      success,
      errors,
    };
  }

  private async getStaffAllowedWarehouseIds(
    locationId: number,
  ): Promise<number[]> {
    const warehouses = await this.warehouseRepository.find({
      where: {
        location_id: locationId,
      },
      select: ["id"],
    });

    return warehouses.map((warehouse) => warehouse.id);
  }

  async checkExistingStaff(dto: CheckStaffDto) {
    const firstName = dto.first_name.toUpperCase().trim();
    const lastName = dto.last_name.toUpperCase().trim();
    const middleName = (dto.middle_name || "").toUpperCase().trim();

    // Condition to exclude the current staff member when staff_id is present
    const staffId = dto.staff_id ? Number(dto.staff_id) : undefined;
    const excludeSelfCondition = dto.staff_id ? { id: Not(staffId) } : {};

    const existingStaff = await this.staffsRepository.findOne({
      where: [
        {
          first_name: firstName,
          last_name: lastName,
          ...(middleName && { middle_name: middleName }),
          ...excludeSelfCondition,
        },
        ...(dto.sss_number
          ? [{ sss_number: dto.sss_number.trim(), ...excludeSelfCondition }]
          : []),
        ...(dto.tin ? [{ tin: dto.tin.trim(), ...excludeSelfCondition }] : []),
        ...(dto.pagibig_number
          ? [
              {
                pagibig_number: dto.pagibig_number.trim(),
                ...excludeSelfCondition,
              },
            ]
          : []),
        ...(dto.phil_health_number
          ? [
              {
                phil_health_number: dto.phil_health_number.trim(),
                ...excludeSelfCondition,
              },
            ]
          : []),
      ],
    });

    if (!existingStaff) {
      return {
        exists: false,
      };
    }

    const dbFirstName = (existingStaff.first_name || "").toUpperCase().trim();
    const dbLastName = (existingStaff.last_name || "").toUpperCase().trim();
    const dbMiddleName = (existingStaff.middle_name || "").toUpperCase().trim();

    return {
      exists: true,
      duplicate: {
        staff:
          dbFirstName === firstName &&
          dbLastName === lastName &&
          (middleName ? dbMiddleName === middleName : true),

        sss_number:
          dto.sss_number && existingStaff.sss_number === dto.sss_number.trim(),

        tin: dto.tin && existingStaff.tin === dto.tin.trim(),

        pagibig_number:
          dto.pagibig_number &&
          existingStaff.pagibig_number === dto.pagibig_number.trim(),
        phil_health_number:
          dto.phil_health_number &&
          existingStaff.phil_health_number === dto.phil_health_number.trim(),
      },
      staff: existingStaff,
    };
  }

  async findOneHistory(ref_id: number) {
    // const module_id = MODULE_IDS.STAFFS;
    return this.actionLogsService.findPerModuleRefID(this.module_name, ref_id);
  }

  async toggleStatus(id: number, userId: number): Promise<any> {
    try {
      const updatedByUser = await this.usersService.findUserById(userId);

      if (!updatedByUser) {
        throw new BadRequestException("Authenticated user not found");
      }

      let newStatusId = 1;

      const updatedStaff = await this.pessimisticLockService.executeWithLock(
        Staff,
        id,
        async (staff, queryRunner) => {
          newStatusId = staff.status_id === 1 ? 2 : 1;

          await queryRunner.manager.update(Staff, id, {
            status_id: newStatusId,
            updated_by: userId,
          });

          const retrieved = await queryRunner.manager.findOne(Staff, {
            where: { id },
            relations: ["status", "createdBy", "updatedBy"],
          });

          if (!retrieved) {
            throw new Error("Failed to retrieve updated staff");
          }

          return retrieved;
        },
      );

      // Audit Trail
      await this.userAuditTrailCreateService.create(
        {
          service: "StaffsService",
          method: "toggleStatus",
          raw_data: JSON.stringify(updatedStaff),
          description: `${
            newStatusId === 1 ? "Activated" : "Deactivated"
          } staff ${updatedStaff.first_name} ${updatedStaff.last_name}`,
          status_id: 1,
        },
        userId,
      );

      const response =
        this.responseMapperService.mapEntityToResponse(updatedStaff);

      // SSE Events
      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
        this.sseEventEmitter.emitUpdate(
          "staff_warehouses",
          response.id,
          response,
        );
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return response;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      throw new Error("Failed to process staff transfer");
    }
  }

  async toggleBulkStatusRequest(
    ids: number[],
    reason_status_id: number,
    userId: number,
    remarks?: string,
    effectivity_date?: string,
    accessKeyId?: number,
  ): Promise<any[]> {
    if (!ids || !Array.isArray(ids) || ids.length === 0) {
      throw new BadRequestException("No staff  IDs provided");
    }

    const isForApproval = this.accessKeyForApproval(accessKeyId);

    const approvalStatusId = isForApproval
      ? STATUS_IDS.FOR_APPROVAL
      : STATUS_IDS.APPROVED;

    // Bulk update
    await this.staffsRepository
      .createQueryBuilder()
      .update()
      .set({
        reason_status_id: reason_status_id,
        approval_status_id: approvalStatusId,
        reason_remarks: remarks,
        deactivate_effectivity_date: this.safeDate(effectivity_date),
        updated_by: userId,
      })
      .whereInIds(ids)
      .execute();

    const newStatusName = TOGGLE_NAMES[STATUS_IDS.FOR_APPROVAL];

    const action_id =
      await this.actionLogsService.get_action_id_from_status(approvalStatusId);

    for (const id of ids) {
      await this.actionLogsService.logAction({
        action_id: action_id,
        ref_id: id,
        module_name: this.module_name,
        description: `${newStatusName} ${remarks ? `. Remarks: ${remarks}` : ""}.`,
        raw_data: JSON.stringify({ id, reason_status_id }),
        created_by: userId,
      });
    }

    // Audit Trail
    await this.userAuditTrailCreateService.create(
      {
        service: "StaffWarehousesService",
        method: "toggleBulkStatus",
        raw_data: JSON.stringify({
          ids,
          reason_status_id,
          remarks,
        }),
        description: `Bulk changed status for Staff IDs [${ids.join(
          ", ",
        )}] to status ${reason_status_id}`,
        status_id: STATUS_IDS.ACTIVE,
      },
      userId,
    );

    // Retrieve updated records
    const updatedRecords = await Promise.all(ids.map((id) => this.findOne(id)));

    // Create history records
    for (const staff of updatedRecords) {
      if (!staff) {
        continue;
      }

      await this.staffHistoriesRepository.save({
        staff_id: staff.id,
        old_dws_code: staff.old_dws_code,
        old_dws_id: staff.old_dws_id,
        staff_code: staff.staff_code,
        last_name: staff.last_name,
        first_name: staff.first_name,
        email: staff.email,
        middle_name: staff.middle_name,
        location_id: staff.location_id,
        vendor_id: staff.vendor_id,
        assign_status_id: staff.assign_status_id,
        position_id: staff.position_id,
        is_institutional: staff.is_institutional,
        access_key_id: staff.access_key_id,
        sss_number: staff.sss_number,
        pagibig_number: staff.pagibig_number,
        phil_health_number: staff.phil_health_number,
        tin: staff.tin,
        remarks: staff.remarks,
        overall_remarks: staff.overall_remarks,
        store_request: staff.store_request,
        hired_date: staff.hired_date,
        to_hr_date: staff.to_hr_date,
        to_sts_date: staff.to_sts_date,
        approved_eprf_date: staff.approved_eprf_date,
        req_completion_date: staff.req_completion_date,
        actual_deployment_date: staff.actual_deployment_date,
        separated_date: staff.separated_date,
        birthday: staff.birthday,
        contact_number: staff.contact_number,
        reason_status_id: reason_status_id,
        reason_remarks: remarks,
        approval_status_id: approvalStatusId,
        warehouse_id: staff.warehouse_id,
        effectivity_date: staff.effectivity_date,
        deactivate_effectivity_date: this.safeDate(effectivity_date),
        status_id: staff.status_id,
        created_by: userId,
        updated_by: userId,
      });
    }

    // Emit SSE for each updated record
    for (const record of updatedRecords) {
      const response = this.responseMapperService.mapEntityToResponse(record);

      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }
    }

    return updatedRecords;
  }

  async staffForRequestActivate(
    id: number,
    updateStaffTransferDto: UpdateStaffTransferDto,
    userId: number,
    accessKeyId: number,
  ): Promise<any> {
    try {
      const isForApproval = this.accessKeyForApproval(accessKeyId);

      const approvalStatusId = isForApproval
        ? STATUS_IDS.FOR_APPROVAL
        : STATUS_IDS.APPROVED;

      const staff = await this.staffsRepository.findOne({
        where: { id },
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
        ],
      });

      if (!staff) {
        throw new NotFoundException(`Staff with ID ${id} not found`);
      }

      const effectivityDate = this.safeDate(
        updateStaffTransferDto.effectivity_date,
      );

      await this.staffsRepository.update(staff.id, {
        approval_status_id: approvalStatusId,
        activate_effectivity_date: effectivityDate,
        updated_by: userId,
      });

      await this.staffHistoriesRepository.save({
        staff_id: staff.id,
        old_dws_code: staff.old_dws_code,
        old_dws_id: staff.old_dws_id,
        staff_code: staff.staff_code,
        last_name: staff.last_name,
        first_name: staff.first_name,
        email: staff.email,
        middle_name: staff.middle_name,
        location_id: staff.location_id,
        vendor_id: staff.vendor_id,
        assign_status_id: staff.assign_status_id,
        position_id: staff.position_id,
        is_institutional: staff.is_institutional,
        access_key_id: staff.access_key_id,
        sss_number: staff.sss_number,
        pagibig_number: staff.pagibig_number,
        phil_health_number: staff.phil_health_number,
        tin: staff.tin,
        remarks: staff.remarks,
        overall_remarks: staff.overall_remarks,
        store_request: staff.store_request,
        hired_date: staff.hired_date,
        to_hr_date: staff.to_hr_date,
        to_sts_date: staff.to_sts_date,
        approved_eprf_date: staff.approved_eprf_date,
        req_completion_date: staff.req_completion_date,
        actual_deployment_date: staff.actual_deployment_date,
        separated_date: staff.separated_date,
        birthday: staff.birthday,
        contact_number: staff.contact_number,
        reason_status_id: staff.reason_status_id,
        reason_remarks: staff.remarks,
        approval_status_id: staff.approval_status_id,
        deactivate_effectivity_date: staff.deactivate_effectivity_date,
        activate_effectivity_date: effectivityDate,
        warehouse_id: staff.warehouse_id,
        effectivity_date: staff.effectivity_date,
        status_id: staff.status_id,
        created_by: userId,
        updated_by: userId,
      });

      const newVendorId = updateStaffTransferDto.vendor_id;
      const newLocationId = updateStaffTransferDto.location_id;
      const newSalaryRate = updateStaffTransferDto.salary_rate ?? 0;
      const newAllowance = updateStaffTransferDto.allowance ?? 0;
      const transferRemarks = updateStaffTransferDto.remarks;

      const isVendorChanged = staff.vendor_id !== newVendorId;
      const isLocationChanged = staff.location_id !== newLocationId;

      const today = new Date();
      today.setHours(0, 0, 0, 0);

      if (effectivityDate) {
        const selectedDate = new Date(effectivityDate);
        selectedDate.setHours(0, 0, 0, 0);

        if (selectedDate < today) {
          throw new BadRequestException(
            "Effectivity date cannot be earlier than today.",
          );
        }
      }
      const result = await this.staffTransfersRepository.save({
        staff_id: staff.id,
        old_vendor_id: staff.vendor_id,
        new_vendor_id: newVendorId,
        old_location_id: staff.location_id,
        new_location_id: newLocationId,
        salary_rate: newSalaryRate,
        allowance: newAllowance,
        remarks: transferRemarks,
        effectivity_date: this.safeDate(
          updateStaffTransferDto.effectivity_date,
        ),
        access_key_id: staff.access_key_id,
        approval_status_id: approvalStatusId,
        status: false,
        created_by: userId,
        updated_by: userId,
      });

      const isCurrentlyActive = staff.status_id === STATUS_IDS.ACTIVE;

      const rawEffectivityDate = isCurrentlyActive
        ? staff.deactivate_effectivity_date
        : staff.effectivity_date;

      const actionType = isCurrentlyActive ? "deactivation" : "activation";

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: staff.id,
          action_id: ACTION_IDS.ACTIVATE,
          description: `Staff Request ${actionType} For ${staff.first_name} ${staff.last_name}`,
          raw_data: JSON.stringify({
            scheduled_status_change: true,
            effectivity_date: rawEffectivityDate,
          }),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for scheduled status update:", err);
      }

      const response = this.responseMapperService.mapEntityToResponse(result);

      try {
        this.sseEventEmitter.emitUpdate("staffs", response.id, response);
        this.sseEventEmitter.emitUpdate(
          "staff_warehouses",
          response.id,
          response,
        );
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return {
        message: "Successfully Request Activation.",
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }
      throw new Error("Failed to process staff transfer");
    }
  }

  private isChangeStatusRunning = false;

  async processScheduleApprovedChangeStatus(): Promise<void> {
    if (this.isChangeStatusRunning) {
      return;
    }

    const acquired = await this.redisLockService.acquireLock(
      "lock:staff_change_status_sync",
      600,
    );
    if (!acquired) {
      logger.warn(
        "processScheduleApprovedChangeStatus already running on another instance, skipping.",
      );
      return;
    }

    this.isChangeStatusRunning = true;

    try {
      // Fetch records where approval status is APPROVED and status is either ACTIVE or INACTIVE
      const pendingStatusUpdates = await this.staffsRepository.find({
        where: [
          {
            approval_status_id: STATUS_IDS.APPROVED,
            status_id: STATUS_IDS.ACTIVE,
          },
          {
            approval_status_id: STATUS_IDS.APPROVED,
            status_id: STATUS_IDS.INACTIVE,
          },
        ],
      });

      logger.info(
        `Pending status updates found: ${pendingStatusUpdates.length}`,
      );

      for (const record of pendingStatusUpdates) {
        const queryRunner =
          this.staffsRepository.manager.connection.createQueryRunner();

        await queryRunner.connect();
        await queryRunner.startTransaction();

        try {
          const isCurrentlyActive = record.status_id === STATUS_IDS.ACTIVE;

          const rawEffectivityDate = isCurrentlyActive
            ? record.deactivate_effectivity_date
            : record.activate_effectivity_date;

          const actionType = isCurrentlyActive ? "deactivation" : "activation";

          const newStatusId =
            record.status_id === STATUS_IDS.ACTIVE
              ? STATUS_IDS.INACTIVE
              : STATUS_IDS.ACTIVE;

          if (!rawEffectivityDate) {
            logger.warn(
              `Staff ${record.id} skipped. No ${actionType} effectivity date found.`,
            );

            await queryRunner.rollbackTransaction();
            continue;
          }

          const effectivityDate = new Date(rawEffectivityDate);
          const today = new Date();

          effectivityDate.setHours(0, 0, 0, 0);
          today.setHours(0, 0, 0, 0);

          if (effectivityDate > today) {
            logger.info(
              `Staff ${record.id} ${actionType} skipped. ` +
                `Effectivity date: ${rawEffectivityDate}, ` +
                `Today: ${today.toLocaleDateString("en-CA")}`,
            );

            await queryRunner.rollbackTransaction();
            continue;
          }

          await queryRunner.manager.update(Staff, record.id, {
            status_id: newStatusId,
            approval_status_id: STATUS_IDS.ACTIVE,
            updated_by: record.created_by,
          });

          const savedStaff = await queryRunner.manager.findOne(Staff, {
            where: { id: record.id },
            relations: [
              "status",
              "assignmentStatus",
              "createdBy",
              "updatedBy",
              "location",
              "vendor",
              "position",
            ],
          });

          if (!savedStaff) {
            throw new Error(`Failed to retrieve staff ${record.id}`);
          }

          const savedHistory = await queryRunner.manager.save(StaffHistory, {
            staff_id: savedStaff.id,
            staff_code: savedStaff.staff_code,
            last_name: savedStaff.last_name,
            first_name: savedStaff.first_name,
            email: savedStaff.email,
            middle_name: savedStaff.middle_name,
            location_id: savedStaff.location_id,
            vendor_id: savedStaff.vendor_id,
            assign_status_id: savedStaff.assign_status_id,
            position_id: savedStaff.position_id,
            is_institutional: savedStaff.is_institutional,
            access_key_id: savedStaff.access_key_id,
            sss_number: savedStaff.sss_number,
            pagibig_number: savedStaff.pagibig_number,
            phil_health_number: savedStaff.phil_health_number,
            tin: savedStaff.tin,
            remarks: savedStaff.remarks,
            overall_remarks: savedStaff.overall_remarks,
            store_request: savedStaff.store_request,
            hired_date: savedStaff.hired_date,
            to_hr_date: savedStaff.to_hr_date,
            to_sts_date: savedStaff.to_sts_date,
            approved_eprf_date: savedStaff.approved_eprf_date,
            req_completion_date: savedStaff.req_completion_date,
            actual_deployment_date: savedStaff.actual_deployment_date,
            separated_date: savedStaff.separated_date,
            birthday: savedStaff.birthday,
            contact_number: savedStaff.contact_number,

            status_id: savedStaff.status_id,
            effectivity_date: savedStaff.effectivity_date,
            deactivate_effectivity_date: savedStaff.deactivate_effectivity_date,

            reason_status_id: savedStaff.reason_status_id,
            reason_remarks: savedStaff.reason_remarks,

            approval_status_id: savedStaff.approval_status_id,

            created_by: savedStaff.created_by,
            updated_by: savedStaff.updated_by,
          });

          await this.userAuditTrailCreateService.create(
            {
              service: "StaffsService",
              method: "processScheduleApprovedChangeStatus",
              raw_data: JSON.stringify(savedStaff),
              description:
                `Staff ${actionType} executed for ${savedStaff.id} - ` +
                `${savedStaff.first_name} ${savedStaff.last_name}`,
              status_id: 1,
            },
            record.created_by,
          );

          await queryRunner.commitTransaction();

          try {
            await this.actionLogsService.logAction({
              module_name: this.module_name,
              ref_id: savedStaff.id,
              action_id: ACTION_IDS.APPROVE,
              description: `Approved Staff ${actionType} ${savedStaff.first_name} ${savedStaff.last_name}`,
              raw_data: JSON.stringify({
                scheduled_status_change: true,
                old_status_id: record.status_id,
                new_status_id: newStatusId,
                effectivity_date: rawEffectivityDate,
              }),
              created_by: record.created_by,
            });
          } catch (err) {
            logger.error("Action log failed for scheduled status update:", err);
          }
          const response =
            this.responseMapperService.mapEntityToResponse(savedStaff);

          try {
            this.sseEventEmitter.emitUpdate("staffs", response.id, response);

            this.sseEventEmitter.emitUpdate(
              "staff_vendor_salaries",
              response.id,
              response,
            );

            this.sseEventEmitter.emitUpdate(
              "staff_transfers",
              response.id,
              response,
            );

            logger.info(`SSE events emitted for staff ${savedStaff.id}.`);
          } catch (err) {
            logger.error(`SSE event failed for scheduled status update:`, err);
          }
        } catch (err: any) {
          await queryRunner.rollbackTransaction();

          logger.error(
            `Scheduled status update failed. Record ID: ${record.id}`,
          );
          logger.error(`Error Message: ${err?.message}`);
          logger.error(`Error Stack: ${err?.stack}`);
        } finally {
          await queryRunner.release();

          logger.info(`QueryRunner released for record ${record.id}`);
        }
      }
    } catch (err: any) {
      logger.error(`processScheduleChangeStatus failed: ${err?.message}`);
      logger.error(err?.stack);
    } finally {
      this.isChangeStatusRunning = false;
      await this.redisLockService.releaseLock("lock:staff_change_status_sync");
    }
  }

  private accessKeyForApproval = async (value: any): Promise<boolean> => {
    if (!value || value === "") return false;

    const accessKey = await this.accessKeysRepository.findOne({
      where: { id: value },
      relations: ["company"],
    });

    if (!accessKey) {
      return false;
    }

    return accessKey.company?.company_abbr === "CTGI";
  };

  async findStaffForApproval(
    accessKeyId?: number,
    statusId?: number[],
    approvalStatusId?: number[],
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      if (approvalStatusId && approvalStatusId.length > 0) {
        where.approval_status_id = In(approvalStatusId);
        where.status_id = statusId;
      }

      const staffs = await this.staffsRepository.find({
        where,
        relations: [
          "status",
          "assignmentStatus",
          "createdBy",
          "updatedBy",
          "location",
          "vendor",
          "position",
          "accessKey",
          "staffBrands",
          "staffCategoryTypes",
          "staffVendorSalaries",
          "staffSalaries",
          "staffTransfers",
        ],
        order: {
          modified_at: "DESC",
        },
      });

      const allTrainings = await this.trainingsRepository.find({
        where: { status_id: 1 },
        order: { training_order: "ASC" },
      });

      const staffTrainings = await this.staffTrainingsRepository.find({
        relations: ["training"],
      });

      const trainingMap = new Map<number, any[]>();

      for (const t of staffTrainings) {
        const key = t.staff_id;
        if (!trainingMap.has(key)) trainingMap.set(key, []);
        trainingMap.get(key)!.push(t);
      }

      const result = staffs.map((staff) => {
        const trainings = trainingMap.get(staff.id) || [];

        const totalActiveTrainings = allTrainings.length;

        const hasTraining = trainings.length > 0;

        const passedTrainings = trainings.filter((t) => {
          const trainingMeta = allTrainings.find(
            (at) => Number(at.id) === Number(t.training_id),
          );

          const passingRate = Number(trainingMeta?.passing_rate ?? 0);

          return t.ratings !== "" && Number(t.ratings) >= passingRate;
        });

        const failedTrainings = trainings.filter((t) => {
          const trainingMeta = allTrainings.find(
            (at) => Number(at.id) === Number(t.training_id),
          );

          const passingRate = Number(trainingMeta?.passing_rate ?? 0);

          return t.ratings !== "" && Number(t.ratings) < passingRate;
        });

        const isSingleTraining = totalActiveTrainings === 1;

        const allPassed =
          hasTraining &&
          passedTrainings.length === totalActiveTrainings &&
          totalActiveTrainings > 0;

        let canPost = false;

        if (!hasTraining) {
          canPost = false;
        } else if (isSingleTraining) {
          canPost = failedTrainings.length > 0;
        } else if (allPassed) {
          canPost = true;
        } else {
          canPost = failedTrainings.length > 0;
        }

        return {
          ...this.responseMapperService.mapEntityToResponse(staff),
          canPost,
        };
      });

      return result;
    } catch (error) {
      console.error("Error fetching staffs:", error);
      throw new Error("Failed to fetch staffs");
    }
  }

  async approvalStaff(
    approvalStaffDto: ApprovalStaffDto,
    userId: number,
    accessKeyId: number,
  ): Promise<any[]> {
    try {
      const { staff_ids } = approvalStaffDto;

      const results: any[] = [];

      const requiresTraining = ACCESS_PROCESS.STAFF_TRAINING.includes(
        Number(accessKeyId),
      );
      for (const id of staff_ids) {
        const staff = await this.staffsRepository.findOne({
          where: { id },
          relations: [
            "status",
            "assignmentStatus",
            "createdBy",
            "updatedBy",
            "location",
            "vendor",
            "position",
          ],
        });

        if (!staff) {
          throw new NotFoundException(`Staff with ID ${id} not found`);
        }

        const newStatusName = "Deactivation";
        const newStatusId = STATUS_IDS.APPROVED;

        await this.staffsRepository.update(id, {
          approval_status_id: newStatusId,
          assign_status_id: requiresTraining
            ? STATUS_IDS.TRAINEE
            : STATUS_IDS.NO_ASSIGNMENT,
        });

        const latestStaffTransfer = await this.staffTransfersRepository.findOne(
          {
            where: {
              staff_id: id,
            },
            order: {
              created_at: "DESC",
            },
          },
        );

        if (latestStaffTransfer) {
          await this.staffTransfersRepository.update(latestStaffTransfer.id, {
            approval_status_id: newStatusId,
          });

          logger.info(
            `Latest staff transfer ${latestStaffTransfer.id} for staff ${id} ` +
              `updated to approval status ${newStatusId}`,
          );
        }

        const updatedStaff = await this.staffsRepository.findOne({
          where: { id },
          relations: [
            "status",
            "assignmentStatus",
            "createdBy",
            "updatedBy",
            "location",
            "vendor",
            "position",
          ],
        });

        if (!updatedStaff) {
          throw new Error(`Failed to retrieve updated staff with ID ${id}`);
        }

        await this.staffHistoriesRepository.save({
          staff_id: updatedStaff.id,
          old_dws_code: updatedStaff.old_dws_code,
          old_dws_id: updatedStaff.old_dws_id,
          staff_code: updatedStaff.staff_code,
          last_name: updatedStaff.last_name,
          first_name: updatedStaff.first_name,
          middle_name: updatedStaff.middle_name,
          email: updatedStaff.email,
          location_id: updatedStaff.location_id,
          vendor_id: updatedStaff.vendor_id,
          assign_status_id: updatedStaff.assign_status_id,
          position_id: updatedStaff.position_id,
          is_institutional: updatedStaff.is_institutional,
          access_key_id: updatedStaff.access_key_id,
          sss_number: updatedStaff.sss_number,
          pagibig_number: updatedStaff.pagibig_number,
          phil_health_number: updatedStaff.phil_health_number,
          tin: updatedStaff.tin,
          remarks: updatedStaff.remarks,
          overall_remarks: updatedStaff.overall_remarks,
          store_request: updatedStaff.store_request,
          hired_date: updatedStaff.hired_date,
          to_hr_date: updatedStaff.to_hr_date,
          to_sts_date: updatedStaff.to_sts_date,
          approved_eprf_date: updatedStaff.approved_eprf_date,
          req_completion_date: updatedStaff.req_completion_date,
          actual_deployment_date: updatedStaff.actual_deployment_date,
          separated_date: updatedStaff.separated_date,
          birthday: updatedStaff.birthday,
          contact_number: updatedStaff.contact_number,
          status_id: updatedStaff.status_id,
          reason_remarks: updatedStaff.reason_remarks,
          deactivate_effectivity_date: updatedStaff.deactivate_effectivity_date,
          reason_status_id: updatedStaff.reason_status_id,
          activate_effectivity_date: updatedStaff.activate_effectivity_date,
          approval_status_id: updatedStaff.approval_status_id,
          warehouse_id: updatedStaff.warehouse_id,
          effectivity_date: updatedStaff.effectivity_date,
          created_by: userId,
          updated_by: userId,
        });

        // Audit trail
        await this.userAuditTrailCreateService.create(
          {
            service: "StaffsService",
            method: "approvalStaff",
            raw_data: JSON.stringify(updatedStaff),
            description: `Approved deactivation for staff ${id} - ${updatedStaff.first_name} ${updatedStaff.last_name}`,
            status_id: 1,
          },
          userId,
        );

        // Action log
        try {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: updatedStaff.id,
            action_id: ACTION_IDS.DEACTIVATE,
            description: `Approved deactivation for staff ${updatedStaff.first_name} ${updatedStaff.last_name}. Remarks: ${
              updatedStaff.remarks || "No remarks provided"
            }`,
            raw_data: JSON.stringify({
              id: updatedStaff.id,
              old_approval_status: staff.approval_status_id,
              new_approval_status: newStatusId,
            }),
            created_by: userId,
          });
        } catch (err) {
          logger.error(`Action log failed for staff ${updatedStaff.id}:`, err);
        }

        const response =
          this.responseMapperService.mapEntityToResponse(updatedStaff);

        // SSE
        try {
          this.sseEventEmitter.emitUpdate("staffs", response.id, response);
          this.sseEventEmitter.emitUpdate(
            "staff_warehouses",
            response.id,
            response,
          );
        } catch (err) {
          logger.error(`SSE event failed for staff ${updatedStaff.id}:`, err);
        }

        results.push(response);
      }

      return results;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to approve staff:", error);

      throw new Error("Failed to approve staff");
    }
  }

  async rejectStaff(
    rejectStaffDto: RejectStaffDto,
    userId: number,
  ): Promise<any[]> {
    try {
      const { staff_ids, status_id, remarks } = rejectStaffDto;

      const results: any[] = [];

      for (const id of staff_ids) {
        const staff = await this.staffsRepository.findOne({
          where: { id },
          relations: [
            "status",
            "assignmentStatus",
            "createdBy",
            "updatedBy",
            "location",
            "vendor",
            "position",
          ],
        });

        if (!staff) {
          throw new NotFoundException(`Staff with ID ${id} not found`);
        }

        const newStatusName = "Deactivation";

        await this.staffsRepository.update(id, {
          approval_status_id: status_id,
        });

        const latestStaffTransfer = await this.staffTransfersRepository.findOne(
          {
            where: {
              staff_id: id,
            },
            order: {
              created_at: "DESC",
            },
          },
        );

        if (latestStaffTransfer) {
          await this.staffTransfersRepository.update(latestStaffTransfer.id, {
            approval_status_id: status_id,
            status: true,
          });

          logger.info(
            `Latest staff transfer ${latestStaffTransfer.id} for staff ${id} ` +
              `updated to approval status ${status_id}`,
          );
        }

        const updatedStaff = await this.staffsRepository.findOne({
          where: { id },
          relations: [
            "status",
            "assignmentStatus",
            "createdBy",
            "updatedBy",
            "location",
            "vendor",
            "position",
          ],
        });

        if (!updatedStaff) {
          throw new Error(`Failed to retrieve updated staff with ID ${id}`);
        }

        await this.staffHistoriesRepository.save({
          staff_id: updatedStaff.id,
          old_dws_code: updatedStaff.old_dws_code,
          old_dws_id: updatedStaff.old_dws_id,
          staff_code: updatedStaff.staff_code,
          last_name: updatedStaff.last_name,
          first_name: updatedStaff.first_name,
          middle_name: updatedStaff.middle_name,
          email: updatedStaff.email,
          location_id: updatedStaff.location_id,
          vendor_id: updatedStaff.vendor_id,
          assign_status_id: updatedStaff.assign_status_id,
          position_id: updatedStaff.position_id,
          is_institutional: updatedStaff.is_institutional,
          access_key_id: updatedStaff.access_key_id,
          sss_number: updatedStaff.sss_number,
          pagibig_number: updatedStaff.pagibig_number,
          phil_health_number: updatedStaff.phil_health_number,
          tin: updatedStaff.tin,
          remarks: updatedStaff.remarks,
          overall_remarks: updatedStaff.overall_remarks,
          store_request: updatedStaff.store_request,
          hired_date: updatedStaff.hired_date,
          to_hr_date: updatedStaff.to_hr_date,
          to_sts_date: updatedStaff.to_sts_date,
          approved_eprf_date: updatedStaff.approved_eprf_date,
          req_completion_date: updatedStaff.req_completion_date,
          actual_deployment_date: updatedStaff.actual_deployment_date,
          separated_date: updatedStaff.separated_date,
          birthday: updatedStaff.birthday,
          contact_number: updatedStaff.contact_number,
          status_id: updatedStaff.status_id,
          reason_remarks: updatedStaff.reason_remarks,
          deactivate_effectivity_date: updatedStaff.deactivate_effectivity_date,
          reason_status_id: updatedStaff.reason_status_id,
          activate_effectivity_date: updatedStaff.activate_effectivity_date,
          approval_status_id: updatedStaff.approval_status_id,
          warehouse_id: updatedStaff.warehouse_id,
          effectivity_date: updatedStaff.effectivity_date,

          created_by: userId,
          updated_by: userId,
        });

        // Audit trail
        await this.userAuditTrailCreateService.create(
          {
            service: "StaffsService",
            method: "approvalStaff",
            raw_data: JSON.stringify(updatedStaff),
            description: `Approved deactivation for staff ${id} - ${updatedStaff.first_name} ${updatedStaff.last_name}`,
            status_id: 1,
          },
          userId,
        );

        // Action log
        try {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: updatedStaff.id,
            action_id: ACTION_IDS.REVERT,
            description: `Revert deactivation for staff ${updatedStaff.first_name} ${updatedStaff.last_name}. Remarks: ${remarks}`,
            raw_data: JSON.stringify({
              id: updatedStaff.id,
              old_approval_status: staff.approval_status_id,
              new_approval_status: status_id,
            }),
            created_by: userId,
          });
        } catch (err) {
          logger.error(`Action log failed for staff ${updatedStaff.id}:`, err);
        }

        const response =
          this.responseMapperService.mapEntityToResponse(updatedStaff);

        // SSE
        try {
          this.sseEventEmitter.emitUpdate("staffs", response.id, response);
          this.sseEventEmitter.emitUpdate(
            "staff_warehouses",
            response.id,
            response,
          );
        } catch (err) {
          logger.error(`SSE event failed for staff ${updatedStaff.id}:`, err);
        }

        results.push(response);
      }

      return results;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to approve staff:", error);

      throw new Error("Failed to approve staff");
    }
  }

  private normalizeValue = (value: any): string => {
    return String(value || "")
      .trim()
      .toUpperCase()
      .replace(/\s+/g, "");
  };

  async generateStaffReport(
    accessKeyId?: number,
    staffIds?: number[],
    vendorIds?: number[],
    locationIds?: number[],
    statusIds?: number[],
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (staffIds && staffIds.length > 0) {
        where.id = In(staffIds);
      }

      // Filter by access key through ScheduleHeader
      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      // Filter by vendor from ScheduleDetail
      if (vendorIds && vendorIds.length > 0) {
        where.vendor_id = In(vendorIds);
      }

      if (statusIds && statusIds.length > 0) {
        where.assign_status_id = In(statusIds);
      }

      // Filter by location from ScheduleDetail
      if (locationIds && locationIds.length > 0) {
        where.location_id = In(locationIds);
      }

      // Apply user's allowed location permissions
      if (userId && roleId) {
        const allowedLocationIds =
          await this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          );

        if (where.location_id) {
          // Intersect selected locations with allowed locations
          const selectedLocationIds = locationIds || [];
          const permittedLocationIds = selectedLocationIds.filter((id) =>
            allowedLocationIds.includes(id),
          );

          where.location_id = In(permittedLocationIds);
        } else {
          where.location_id = In(allowedLocationIds);
        }
      }

      const staffDetail = await this.staffsRepository.find({
        where,
        relations: [
          "vendor",
          "location",
          "warehouse",
          "status",
          "position",
          "createdBy",
          "updatedBy",
        ],
      });

      return this.responseMapperService.mapEntitiesToResponse(staffDetail);
    } catch (error) {
      console.error("Error generating staff report:", error);
      throw new Error("Failed to generate staff report");
    }
  }

  async generateStaffCodeReport(
    accessKeyId?: number,
    staffIds?: number[],
    vendorIds?: number[],
    locationIds?: number[],
    statusIds?: number[],
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (staffIds && staffIds.length > 0) {
        where.staff_id = In(staffIds);
      }

      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      if (vendorIds && vendorIds.length > 0) {
        where.vendor_id = In(vendorIds);
      }

      if (locationIds && locationIds.length > 0) {
        where.location_id = In(locationIds);
      }

      // Apply user's allowed location permissions
      if (userId && roleId) {
        const allowedLocationIds =
          await this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          );

        if (where.location_id) {
          const selectedLocationIds = locationIds || [];

          const permittedLocationIds = selectedLocationIds.filter((id) =>
            allowedLocationIds.includes(id),
          );

          where.location_id = In(permittedLocationIds);
        } else {
          where.location_id = In(allowedLocationIds);
        }
      }

      // Retrieve history without status filtering
      const staffDetail = await this.staffHistoriesRepository.find({
        where,
        relations: [
          "vendor",
          "location",
          "warehouse",
          "status",
          "position",
          "createdBy",
          "updatedBy",
        ],
        order: {
          created_at: "DESC",
          id: "DESC",
        },
      });

      // Group by staff_code and prioritize INACTIVE
      const staffCodeMap = new Map<string, any>();

      for (const staff of staffDetail) {
        const staffCode = staff.staff_code?.trim();

        if (!staffCode) {
          continue;
        }

        const existing = staffCodeMap.get(staffCode);

        if (!existing) {
          staffCodeMap.set(staffCode, staff);
          continue;
        }

        // INACTIVE takes priority over ACTIVE
        if (
          staff.status_id === STATUS_IDS.INACTIVE &&
          existing.status_id !== STATUS_IDS.INACTIVE
        ) {
          staffCodeMap.set(staffCode, staff);
        }
      }

      // Get final staff records
      let uniqueStaffDetail = Array.from(staffCodeMap.values());

      // Apply status filter AFTER prioritization
      if (statusIds && statusIds.length > 0) {
        uniqueStaffDetail = uniqueStaffDetail.filter((staff) =>
          statusIds.includes(staff.status_id),
        );
      }

      return this.responseMapperService.mapEntitiesToResponse(
        uniqueStaffDetail,
      );
    } catch (error) {
      console.error("Error generating staff report:", error);
      throw new Error("Failed to generate staff report");
    }
  }

  async generateStaffHistoryReport(
    accessKeyId?: number,
    staffIds?: number[],
    vendorIds?: number[],
    locationIds?: number[],
    statusIds?: number[],
    movementTypeIds?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (staffIds && staffIds.length > 0) {
        where.staff_id = In(staffIds);
      }

      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      if (vendorIds && vendorIds.length > 0) {
        where.vendor_id = In(vendorIds);
      }

      if (locationIds && locationIds.length > 0) {
        where.location_id = In(locationIds);
      }

      // Apply user's allowed location permissions
      if (userId && roleId) {
        const allowedLocationIds =
          await this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          );

        if (where.location_id) {
          const selectedLocationIds = locationIds || [];

          const permittedLocationIds = selectedLocationIds.filter((id) =>
            allowedLocationIds.includes(id),
          );

          where.location_id = In(permittedLocationIds);
        } else {
          where.location_id = In(allowedLocationIds);
        }
      }

      // Retrieve staff history
      const staffDetail = await this.staffHistoriesRepository.find({
        where,
        relations: [
          "vendor",
          "location",
          "warehouse",
          "status",
          "position",
          "createdBy",
          "updatedBy",
          "assignmentStatus",
        ],
        order: {
          created_at: "DESC",
          id: "DESC",
        },
      });

      const selectedMovementType =
        movementTypeIds !== undefined && movementTypeIds !== null
          ? Number(movementTypeIds)
          : undefined;

      let uniqueStaffDetail: any[] = [];

      // ==========================================
      // GROUP HISTORY BY STAFF ID
      // ==========================================
      const staffMap = new Map<number, any[]>();

      for (const staff of staffDetail) {
        if (!staffMap.has(staff.staff_id)) {
          staffMap.set(staff.staff_id, []);
        }

        staffMap.get(staff.staff_id)!.push(staff);
      }

      // ==========================================
      // CHECK IF MOVEMENT TYPE IS SELECTED
      // ==========================================
      const hasMovementType = selectedMovementType !== undefined;

      if (hasMovementType) {
        const movementResultMap = new Map<number, any>();

        // ==========================================
        // MOVEMENT TYPE 1: STAFF CODE MOVEMENT
        // ==========================================
        if (
          selectedMovementType ===
          STAFF_REPORT_MOVEMENT_TYPE.STAFFF_CODE_MOVEMENT
        ) {
          const latestHistoryMap = new Map<string, any>();
          const movementCodeSet = new Set<string>();

          for (const [staffId, histories] of staffMap.entries()) {
            histories.sort((a, b) => {
              const dateA = new Date(a.created_at).getTime();
              const dateB = new Date(b.created_at).getTime();

              return dateB - dateA || Number(b.id) - Number(a.id);
            });

            // Get latest history per staff code
            for (const staff of histories) {
              const staffCode = staff.staff_code?.trim();

              if (!staffCode) {
                continue;
              }

              const key = `${staffId}-${staffCode}`;

              if (!latestHistoryMap.has(key)) {
                latestHistoryMap.set(key, staff);
              }
            }

            // Detect staff code changes
            for (let i = 0; i < histories.length - 1; i++) {
              const current = histories[i];
              const previous = histories[i + 1];

              const currentCode = current.staff_code?.trim();
              const previousCode = previous.staff_code?.trim();

              if (currentCode && previousCode && currentCode !== previousCode) {
                movementCodeSet.add(`${staffId}-${currentCode}`);
                movementCodeSet.add(`${staffId}-${previousCode}`);
              }
            }
          }

          const movementRecords = Array.from(movementCodeSet)
            .map((key) => latestHistoryMap.get(key))
            .filter((staff) => staff !== undefined);

          for (const staff of movementRecords) {
            movementResultMap.set(staff.id, staff);
          }
        }

        // ==========================================
        // MOVEMENT TYPE 2: STAFF STATUS MOVEMENT
        // ==========================================
        if (
          selectedMovementType ===
          STAFF_REPORT_MOVEMENT_TYPE.STAFF_STATUS_MOVEMENT
        ) {
          const latestHistoryMap = new Map<string, any>();
          const movementStatusSet = new Set<string>();

          for (const [staffId, histories] of staffMap.entries()) {
            histories.sort((a, b) => {
              const dateA = new Date(a.created_at).getTime();
              const dateB = new Date(b.created_at).getTime();

              return dateB - dateA || Number(b.id) - Number(a.id);
            });

            // Get latest record per staff code and assignment status
            for (const staff of histories) {
              const staffCode = staff.staff_code?.trim();
              const assignStatusId = staff.assign_status_id;

              if (
                !staffCode ||
                assignStatusId === null ||
                assignStatusId === undefined
              ) {
                continue;
              }

              const key = `${staffId}-${staffCode}-${assignStatusId}`;

              if (!latestHistoryMap.has(key)) {
                latestHistoryMap.set(key, staff);
              }
            }

            // Detect assignment status changes
            for (let i = 0; i < histories.length - 1; i++) {
              const current = histories[i];
              const previous = histories[i + 1];

              const currentAssignStatus = current.assign_status_id;
              const previousAssignStatus = previous.assign_status_id;

              if (
                currentAssignStatus !== null &&
                currentAssignStatus !== undefined &&
                previousAssignStatus !== null &&
                previousAssignStatus !== undefined &&
                Number(currentAssignStatus) !== Number(previousAssignStatus)
              ) {
                movementStatusSet.add(`${staffId}-${currentAssignStatus}`);

                movementStatusSet.add(`${staffId}-${previousAssignStatus}`);
              }
            }
          }

          const movementRecords = Array.from(latestHistoryMap.entries())
            .filter(([key, staff]) => {
              const assignStatusKey = `${staff.staff_id}-${staff.assign_status_id}`;

              return movementStatusSet.has(assignStatusKey);
            })
            .map(([key, staff]) => staff);

          for (const staff of movementRecords) {
            movementResultMap.set(staff.id, staff);
          }
        }

        // ==========================================
        // MOVEMENT TYPE 3: STORE MOVEMENT
        // ==========================================
        if (
          selectedMovementType === STAFF_REPORT_MOVEMENT_TYPE.STORE_MOVEMENT
        ) {
          const latestHistoryMap = new Map<string, any>();
          const movementWarehouseSet = new Set<string>();

          for (const [staffId, histories] of staffMap.entries()) {
            histories.sort((a, b) => {
              const dateA = new Date(a.created_at).getTime();
              const dateB = new Date(b.created_at).getTime();

              return dateB - dateA || Number(b.id) - Number(a.id);
            });

            // Get latest record per staff code and warehouse
            for (const staff of histories) {
              const staffCode = staff.staff_code?.trim();

              if (!staffCode) {
                continue;
              }

              const warehouseId =
                staff.warehouse_id === null || staff.warehouse_id === undefined
                  ? "NULL"
                  : String(staff.warehouse_id);

              const key = `${staffId}-${staffCode}-${warehouseId}`;

              if (!latestHistoryMap.has(key)) {
                latestHistoryMap.set(key, staff);
              }
            }

            // Detect warehouse changes
            for (let i = 0; i < histories.length - 1; i++) {
              const current = histories[i];
              const previous = histories[i + 1];

              const currentWarehouse =
                current.warehouse_id === null ||
                current.warehouse_id === undefined
                  ? "NULL"
                  : String(current.warehouse_id);

              const previousWarehouse =
                previous.warehouse_id === null ||
                previous.warehouse_id === undefined
                  ? "NULL"
                  : String(previous.warehouse_id);

              if (currentWarehouse !== previousWarehouse) {
                movementWarehouseSet.add(`${staffId}-${currentWarehouse}`);

                movementWarehouseSet.add(`${staffId}-${previousWarehouse}`);
              }
            }
          }

          const movementRecords = Array.from(latestHistoryMap.entries())
            .filter(([key, staff]) => {
              const warehouseId =
                staff.warehouse_id === null || staff.warehouse_id === undefined
                  ? "NULL"
                  : String(staff.warehouse_id);

              return movementWarehouseSet.has(
                `${staff.staff_id}-${warehouseId}`,
              );
            })
            .map(([key, staff]) => staff);

          for (const staff of movementRecords) {
            movementResultMap.set(staff.id, staff);
          }
        }

        // Combine movement results and remove duplicate history IDs
        uniqueStaffDetail = Array.from(movementResultMap.values());
      } else {
        // ==========================================
        // DEFAULT: EXISTING STAFF HISTORY BEHAVIOR
        // ==========================================
        const staffCodeMap = new Map<string, any>();

        for (const staff of staffDetail) {
          const staffCode = staff.staff_code?.trim();

          if (!staffCode) {
            continue;
          }

          const existing = staffCodeMap.get(staffCode);

          if (!existing) {
            staffCodeMap.set(staffCode, staff);
            continue;
          }

          // INACTIVE takes priority over ACTIVE
          if (
            staff.status_id === STATUS_IDS.INACTIVE &&
            existing.status_id !== STATUS_IDS.INACTIVE
          ) {
            staffCodeMap.set(staffCode, staff);
          }
        }

        uniqueStaffDetail = Array.from(staffCodeMap.values());
      }

      // ==========================================
      // SORT FINAL RESULT
      // ==========================================
      uniqueStaffDetail.sort((a, b) => {
        const dateA = new Date(a.created_at).getTime();
        const dateB = new Date(b.created_at).getTime();

        return dateB - dateA || Number(b.id) - Number(a.id);
      });

      // ==========================================
      // APPLY STAFF STATUS FILTER
      // ==========================================
      if (statusIds && statusIds.length > 0) {
        uniqueStaffDetail = uniqueStaffDetail.filter((staff) =>
          statusIds.includes(staff.status_id),
        );
      }

      // Return mapped response
      return this.responseMapperService.mapEntitiesToResponse(
        uniqueStaffDetail,
      );
    } catch (error) {
      console.error("Error generating staff report:", error);
      throw new Error("Failed to generate staff report");
    }
  }
}
  