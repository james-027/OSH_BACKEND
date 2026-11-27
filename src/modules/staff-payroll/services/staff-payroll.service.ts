import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository, Between, In, EntityManager, Not } from "typeorm";
import { UsersService } from "../../users/services/users.service";
import { UserAuditTrailCreateService } from "../../users/services/user-audit-trail-create.service";

import { PayrollHeader } from "src/entities/PayrollHeader";
import { CreatePayrollHeaderDto } from "src/modules/staff-payroll/dto/CreatePayrollHeaderDto";
import { UpdatePayrollHeaderDto } from "src/modules/staff-payroll/dto/UpdatePayrollHeaderDto";
import { ResponseMapperService } from "../../../services/response-mapper.service";
import { NotificationPublisherService } from "src/modules/notifications/services/notification-publisher.service";
import { SSEEventEmitterHelper } from "../../sse/services/sse-event-emitter.helper";
import logger from "../../../config/logger";
import {
  STATUS_IDS,
  ACTION_IDS,
  WORKING_DAY_IDS,
  BILLING_TYPE_IDS,
  BILLING_TYPE_ABBRS,
  PAYROLL_FEES,
  STATUS_NAMES,
  NOTIFICATION_EVENTS,
} from "src/constants/customConstants";
import { BillingType } from "src/entities/BillingType";
import { StaffWarehouse } from "src/entities/StaffWarehouse";
import { FindStaffPayrollDetailsDto } from "src/modules/staff-payroll/dto/FindStaffPayrollDetailsDto";
import { ScheduleHeader } from "src/entities/ScheduleHeader";
import { ScheduleDetail } from "src/entities/ScheduleDetails";
import { TimeKeepingConfig } from "src/entities/TimeKeepingConfig";
import { SyncLog } from "src/entities/syncLog";
import { PayrollDetails } from "src/entities/PayrollDetails";
import { StaffSalary } from "src/entities/StaffSalary";
import { CommonUtilitiesService } from "../../../services/common-utilities.service";
import { ActionLogsService } from "src/modules/actions/services/action-logs.service";
import { StaffSchedulingService } from "src/modules/staff-scheduling/services/staff-scheduling.service";
import { PayrollComputationService } from "src/modules/staff-payroll/services/payroll-computation.service";
import { buildReqTransHeaderGroupKey } from "src/config/cache.config";
import { SssConfigs } from "src/entities/SssConfig";
import { StaffVendorSalary } from "src/entities/StaffVendorSalary";
import { formatDateToString } from "src/utils/date.utils";
import { WarehouseBudgetHoursService } from "src/modules/warehouses/services/warehouse-budget-hours.service";
import { WarehouseSalariesService } from "src/modules/warehouses/services/warehouse-salaries.service";
import { PayrollLog } from "src/entities/PayrollLog";
import { roundMoney } from "src/utils/math.utils";
const dayjs = require("dayjs");
const utc = require("dayjs/plugin/utc");
const customParseFormat = require("dayjs/plugin/customParseFormat");

dayjs.extend(utc);
dayjs.extend(customParseFormat);

import * as ExcelJS from "exceljs";

// --- Shared Style Constants ---
const borderThin: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: "FF000000" } },
  left: { style: "thin", color: { argb: "FF000000" } },
  bottom: { style: "thin", color: { argb: "FF000000" } },
  right: { style: "thin", color: { argb: "FF000000" } },
};

const S_CYAN_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF9CD6F0" },
};

const S_GREEN_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF76D776" },
};

const S_YELLOW_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FFFAFD32" },
};

const S_OFF_FILL: ExcelJS.FillPattern = {
  type: "pattern",
  pattern: "solid",
  fgColor: { argb: "FF7F7F7F" },
};

const parseNum = (val: any): number => {
  if (val === null || val === undefined || val === "" || isNaN(Number(val)))
    return 0;
  return Number(val);
};

const fmtMoney = (val: any): string => {
  const n = parseNum(val);
  return n === 0
    ? "-"
    : n.toLocaleString("en-US", {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      });
};

const fmtHours = (val: any): string => {
  const n = parseNum(val);
  return n === 0 ? "-" : n.toFixed(2);
};

@Injectable()
export class StaffPayrollService {
  constructor(
    @InjectRepository(PayrollHeader)
    private payrollHeaderRepository: Repository<PayrollHeader>,
    @InjectRepository(PayrollDetails)
    private payrollDetailRepository: Repository<PayrollDetails>,
    @InjectRepository(TimeKeepingConfig)
    private timeKeepingRepository: Repository<TimeKeepingConfig>,
    @InjectRepository(StaffWarehouse)
    private staffWarehouseRepository: Repository<StaffWarehouse>,
    @InjectRepository(ScheduleHeader)
    private scheduleHeaderRepository: Repository<ScheduleHeader>,
    @InjectRepository(ScheduleDetail)
    private scheduleDetailRepository: Repository<ScheduleDetail>,
    @InjectRepository(SyncLog)
    private syncLogRepository: Repository<SyncLog>,
    @InjectRepository(StaffSalary)
    private staffSalaryRepository: Repository<StaffSalary>,
    @InjectRepository(SssConfigs)
    private sssConfigRepository: Repository<SssConfigs>,
    @InjectRepository(StaffVendorSalary)
    private staffVendorSalaryRepository: Repository<StaffVendorSalary>,
    @InjectRepository(PayrollLog)
    private payrollLogRepository: Repository<PayrollLog>,
    private warehouseBudgetHoursService: WarehouseBudgetHoursService,
    private warehouseSalariesService: WarehouseSalariesService,
    private usersService: UsersService,
    private userAuditTrailCreateService: UserAuditTrailCreateService,
    private commonUtilitiesService: CommonUtilitiesService,
    private responseMapperService: ResponseMapperService,
    private sseEventEmitter: SSEEventEmitterHelper,
    private actionLogsService: ActionLogsService,
    private payrollComputationService: PayrollComputationService,
    private readonly notificationPublisher: NotificationPublisherService,
  ) {}

  private readonly module_name = "STAFF PAYROLL";
  private isAutoPayrollComputationRunning = false;

  async findAll(
    statusId?: number[],
    accessKeyId?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {
        status_id: STATUS_IDS.ACTIVE,
      };

      if (statusId && statusId.length > 0) {
        where.status_id = In(statusId);
      }

      if (accessKeyId !== undefined && accessKeyId !== null) {
        where.access_key_id = accessKeyId;
      }

      if (userId && roleId) {
        const [allowedLocationIds, allowedVendorIds] = await Promise.all([
          this.commonUtilitiesService.getUserAllowedLocationIds(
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

        const detailsWhere: any = {};
        if (allowedLocationIds.length > 0) {
          detailsWhere.location_id = In(allowedLocationIds);
        }
        if (allowedVendorIds.length > 0) {
          detailsWhere.vendor_id = In(allowedVendorIds);
        }
        if (Object.keys(detailsWhere).length > 0) {
          where.details = detailsWhere;
        }
      }

      const payrollHeaders = await this.payrollHeaderRepository.find({
        where,
        relations: [
          "status",
          "createdBy",
          "updatedBy",
          "details",
          "billingType",
        ],
      });

      const headersWithCount = payrollHeaders.map((header) => ({
        ...header,
        no_of_entries: header.details
          ? header.details.filter(
              (detail) => detail.status_id === STATUS_IDS.ACTIVE,
            ).length
          : 0,
      }));

      return this.responseMapperService.mapEntitiesToResponse(headersWithCount);
    } catch (error) {
      console.error("Error fetching payroll header:", error);

      throw new Error(
        `Failed to fetch payroll header: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  async findStaffPayrollDetails(
    accessKeyId: number,
    findStaffPayrollDetails: FindStaffPayrollDetailsDto,
    userId: number,
    roleId: number,
  ): Promise<any> {
    try {
      const { date_from, date_to, location_ids, vendor_ids, billing_type_id } =
        findStaffPayrollDetails;

      const where: any = {
        scheduleHeader: {
          access_key_id: accessKeyId,
        },
        attendance_status_id: In([STATUS_IDS.VALIDATED, STATUS_IDS.COMPUTED]),
      };

      if (location_ids?.length) {
        where.location_id = In(location_ids);
      }

      if (vendor_ids?.length) {
        where.vendor_id = In(vendor_ids);
      }

      // Filter using schedule_headers.schedule_date
      if (date_from && date_to) {
        where.scheduleHeader = {
          access_key_id: accessKeyId,
          schedule_date: Between(date_from, date_to),
        };
      }

      // Get all matching schedule details first
      const allScheduleDetails = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "staff.position",
          "warehouse",
          "vendor",
          "workingDays",
        ],
      });

      // Check if there is at least one detail that is not yet computed
      const hasCronComputed = allScheduleDetails.some(
        (detail) => detail.cron_computed !== true,
      );

      if (hasCronComputed) {
        return {
          message:
            "Note: Some line items for this payroll filters were not yet sync for computation. Please wait for a minute.",
          data: [],
        };
      }

      // Only get records with cron_computed = true
      let scheduleDetails = allScheduleDetails.filter(
        (detail) => detail.cron_computed === true,
      );

      // Filter by billing_type_id if provided using centralized helper
      if (billing_type_id) {
        scheduleDetails = scheduleDetails.filter((d) =>
          this.isDetailEligibleForBillingType(d, billing_type_id, true),
        );
      } else {
        scheduleDetails = scheduleDetails.filter((d) =>
          this.isDetailEligibleForBillingType(d, BILLING_TYPE_IDS.ALL, true),
        );
      }

      if (scheduleDetails.length === 0) {
        return this.responseMapperService.mapEntitiesToResponse([]);
      }

      // ============================================================
      // NEW VALIDATION: CHECK EXISTING PAYROLL DETAILS
      // ============================================================
      // Only check when a complete requested payroll period is provided.
      // This lookup uses payroll_details and its payroll header relation.
      if (date_from && date_to) {
        const scheduleDetailIds = [
          ...new Set(
            scheduleDetails
              .map((detail) => detail.id)
              .filter((id) => id != null),
          ),
        ];

        if (scheduleDetailIds.length > 0) {
          const existingQuery = this.payrollDetailRepository
            .createQueryBuilder("payrollDetail")
            .innerJoin("payrollDetail.payrollHeader", "payrollHeader")
            .where(
              "payrollDetail.schedule_detail_id IN (:...scheduleDetailIds)",
              { scheduleDetailIds },
            )
            .andWhere("payrollHeader.status_id IN (:...status_id)", {
              status_id: [STATUS_IDS.PENDING, STATUS_IDS.POSTED],
            })
            // Existing payroll period overlaps the requested period.
            .andWhere("payrollHeader.payroll_date_from <= :dateTo", {
              dateTo: date_to,
            })
            .andWhere("payrollHeader.payroll_date_to >= :dateFrom", {
              dateFrom: date_from,
            });

          if (billing_type_id && billing_type_id !== BILLING_TYPE_IDS.ALL) {
            existingQuery.andWhere(
              "(payrollHeader.billing_type_id = :billing_type_id OR payrollHeader.billing_type_id = :allTypeId OR payrollHeader.billing_type_id IS NULL)",
              {
                billing_type_id,
                allTypeId: BILLING_TYPE_IDS.ALL,
              },
            );
          }

          const existingPayrollDetails = await existingQuery.getMany();

          // Require matching schedule detail ID, vendor ID, and location ID.
          const duplicatePayrollHeaderIds = new Set<number>();

          for (const detail of scheduleDetails) {
            const vendorId = (detail.vendor as any)?.id ?? detail.vendor_id;
            const locationId =
              (detail as any).location_id ??
              (detail.warehouse as any)?.id ??
              (detail as any).warehouse_id;

            const duplicate = existingPayrollDetails.some(
              (payrollDetail: any) => {
                const existingScheduleDetailId =
                  payrollDetail.schedule_detail_id ??
                  payrollDetail.scheduleDetail?.id;

                const existingVendorId =
                  payrollDetail.vendor_id ?? payrollDetail.vendor?.id;

                const existingLocationId =
                  payrollDetail.location_id ??
                  payrollDetail.location?.id ??
                  payrollDetail.warehouse_id ??
                  payrollDetail.warehouse?.id;

                return (
                  Number(existingScheduleDetailId) === Number(detail.id) &&
                  Number(existingVendorId) === Number(vendorId) &&
                  Number(existingLocationId) === Number(locationId)
                );
              },
            );

            if (duplicate) {
              // Collect the matching existing payroll header ID(s).
              for (const payrollDetail of existingPayrollDetails as any[]) {
                const existingScheduleDetailId =
                  payrollDetail.schedule_detail_id ??
                  payrollDetail.scheduleDetail?.id;

                const existingVendorId =
                  payrollDetail.vendor_id ?? payrollDetail.vendor?.id;

                const existingLocationId =
                  payrollDetail.location_id ??
                  payrollDetail.location?.id ??
                  payrollDetail.warehouse_id ??
                  payrollDetail.warehouse?.id;

                if (
                  Number(existingScheduleDetailId) === Number(detail.id) &&
                  Number(existingVendorId) === Number(vendorId) &&
                  Number(existingLocationId) === Number(locationId)
                ) {
                  const headerId =
                    payrollDetail.payroll_header_id ??
                    payrollDetail.payrollHeader?.id;

                  if (headerId != null) {
                    duplicatePayrollHeaderIds.add(Number(headerId));
                  }
                }
              }
            }
          }

          if (duplicatePayrollHeaderIds.size > 0) {
            const existingPayrollHeaders =
              await this.payrollHeaderRepository.find({
                where: {
                  id: In(Array.from(duplicatePayrollHeaderIds)),
                },
                select: ["id", "status_id"],
              });

            return {
              message:
                "An existing payroll was found for the selected filters. Please recompute the existing payroll instead of generating a new one.",
              existing_payroll_header_ids: existingPayrollHeaders.map(
                (header) => header.id,
              ),
              status_id: existingPayrollHeaders.map(
                (header) => header.status_id,
              ),
              data: [],
            };
          }
        }
      }

      // ============================================================
      // EXISTING VALIDATION: WAREHOUSE BUDGET HOURS & SALARIES
      // ============================================================
      const budgetHourRequests: Array<{
        vendor_id: number;
        warehouse_id: number;
        date: string;
      }> = [];

      const warehouseSalaryRequests: Array<{
        vendor_id: number;
        warehouse_id: number;
        position_id?: number;
        date: string;
      }> = [];

      for (const d of scheduleDetails) {
        const vendorId = (d.vendor as any)?.id ?? d.vendor_id;
        const warehouseId = (d.warehouse as any)?.id ?? d.warehouse_id;
        const _dSd = d.scheduleHeader?.schedule_date as unknown as
          | string
          | Date;

        let dateIso: string | null = null;
        if (_dSd != null) {
          if (typeof _dSd === "string" && _dSd.length >= 10) {
            dateIso = _dSd.slice(0, 10);
          } else {
            dateIso = dayjs(_dSd).format("YYYY-MM-DD");
          }
        }

        if (vendorId != null && warehouseId != null && dateIso) {
          budgetHourRequests.push({
            vendor_id: vendorId,
            warehouse_id: warehouseId,
            date: dateIso,
          });

          warehouseSalaryRequests.push({
            vendor_id: vendorId,
            warehouse_id: warehouseId,
            position_id: d.staff?.position_id,
            date: dateIso,
          });
        }
      }

      const [budgetHourMap, warehouseSalaryMap] = await Promise.all([
        this.warehouseBudgetHoursService.getBudgetHoursMap(budgetHourRequests),
        this.warehouseSalariesService.getSalariesMap(warehouseSalaryRequests),
      ]);

      const missingBudgetHoursMap = new Map<string, any>();
      const missingSalariesMap = new Map<string, any>();

      for (const d of scheduleDetails) {
        const vendorId = (d.vendor as any)?.id ?? d.vendor_id;
        const warehouseId = (d.warehouse as any)?.id ?? d.warehouse_id;
        const _dSd = d.scheduleHeader?.schedule_date as unknown as
          | string
          | Date;

        let dateIso: string | null = null;
        if (_dSd != null) {
          if (typeof _dSd === "string" && _dSd.length >= 10) {
            dateIso = _dSd.slice(0, 10);
          } else {
            dateIso = dayjs(_dSd).format("YYYY-MM-DD");
          }
        }

        const warehouseName =
          d.warehouse?.warehouse_name || `Warehouse #${warehouseId ?? "N/A"}`;
        const warehouseIfs = d.warehouse?.warehouse_ifs || "";
        const vendorName =
          d.vendor?.service_provider_name || `Vendor #${vendorId ?? "N/A"}`;
        const vendorAbbr =
          d.vendor?.service_provider_code || `Vendor #${vendorId ?? "N/A"}`;
        const positionId = d.staff?.position_id ?? null;
        const positionName =
          d.staff?.position?.position_name ||
          (positionId ? `Position #${positionId}` : "Any Position");

        // 1. Check Budget Hours
        const budgetKey = `${vendorId}-${warehouseId}-${dateIso}`;
        const budgetRow = dateIso ? budgetHourMap.get(budgetKey) : null;
        const hasBudget = budgetRow && Number(budgetRow.budget_hours) > 0;

        if (!hasBudget && !missingBudgetHoursMap.has(budgetKey)) {
          missingBudgetHoursMap.set(budgetKey, {
            warehouse_id: warehouseId,
            warehouse_name: warehouseName,
            warehouse_ifs: warehouseIfs,
            vendor_id: vendorId,
            vendor_name: vendorName,
            vendor_abbr: vendorAbbr,
            date: dateIso,
          });
        }

        // 2. Check Warehouse Salary
        const posKey = positionId != null ? positionId : "any";
        const salaryKey = `${vendorId}-${warehouseId}-${posKey}-${dateIso}`;
        const salaryRow = dateIso ? warehouseSalaryMap.get(salaryKey) : null;
        const hasSalary = salaryRow && Number(salaryRow.salary) > 0;

        if (!hasSalary && !missingSalariesMap.has(salaryKey)) {
          missingSalariesMap.set(salaryKey, {
            warehouse_id: warehouseId,
            warehouse_name: warehouseName,
            warehouse_ifs: warehouseIfs,
            vendor_id: vendorId,
            vendor_abbr: vendorAbbr,
            vendor_name: vendorName,
            position_id: positionId,
            position_name: positionName,
            date: dateIso,
          });
        }
      }

      const missingBudgetHours = Array.from(missingBudgetHoursMap.values());
      const missingSalaries = Array.from(missingSalariesMap.values());

      if (missingBudgetHours.length > 0 || missingSalaries.length > 0) {
        return {
          message:
            "Cannot proceed with computation. Some warehouses do not have budget hours or salary rate configured for the selected period.",
          data: [],
          missing_budget_hours: missingBudgetHours,
          missing_salaries: missingSalaries,
        };
      }

      // Sort warehouse alphabetically
      scheduleDetails.sort((a, b) =>
        (a.warehouse?.warehouse_name || "").localeCompare(
          b.warehouse?.warehouse_name || "",
        ),
      );

      return this.responseMapperService.mapEntitiesToResponse(scheduleDetails);
    } catch (error) {
      console.error("Error fetching payroll details:", error);
      throw new Error("Failed to fetch payroll details");
    }
  }

  /**
   * Extracts and formats parameter objects required by warehouseBudgetHoursService.getBudgetHoursMap().
   * Centralizes vendor, warehouse, and date extraction to avoid redundant mapping logic.
   */
  private extractBudgetHourParams(scheduleDetails: any[]): Array<{
    vendor_id: number;
    warehouse_id: number;
    date: string;
  }> {
    return scheduleDetails.map((d) => {
      const vendorId = (d.vendor as any)?.id ?? (d as any).vendor_id;
      const warehouseId = (d.warehouse as any)?.id ?? (d as any).warehouse_id;
      const _dSd = d.scheduleHeader?.schedule_date as unknown as string | Date;

      let dateIso: string | null = null;

      if (_dSd != null) {
        if (typeof _dSd === "string" && (_dSd as string).length === 10) {
          dateIso = _dSd as string;
        } else if (typeof _dSd === "string") {
          dateIso = (_dSd as string).split("T")[0];
        } else {
          dateIso = formatDateToString(_dSd as Date);
        }
      }

      return {
        vendor_id: vendorId,
        warehouse_id: warehouseId,
        date: dateIso ?? "",
      };
    });
  }

  /**
   * Evaluates if a ScheduleDetail is eligible for a given billing type.
   * Centralizes eligibility filtering following DRY principle across listing, creation, and recomputation:
   * - REGULAR (1): Only regular day (working_day_id === 1) regular hours.
   * - PREMIUM (2): Overtime hours (Approach B) + Holiday/Rest Day regular hours (Twist 1).
   * - NIGHT_DIFF (3): Night shift hours.
   * - ALL (4): Any unbilled portion across regular, premium, or night shift.
   */
  private isDetailEligibleForBillingType(
    detail: ScheduleDetail,
    billingTypeId?: number,
    checkUnbilledOnly: boolean = true,
  ): boolean {
    const isRegularDay =
      Number(detail.working_day_id) === WORKING_DAY_IDS.REGULAR_DAY;
    const hasRegHours = Number(detail.regular) > 0;
    const hasOtHours = Number(detail.overtime) > 0;
    const hasNdHours = Number(detail.night_shift) > 0;

    const hasEligibleRegular =
      isRegularDay &&
      hasRegHours &&
      (!checkUnbilledOnly || !detail.is_regular_billed);

    const hasEligiblePremium =
      ((!isRegularDay && hasRegHours) || hasOtHours) &&
      (!checkUnbilledOnly || !detail.is_premium_billed);

    const hasEligibleNd =
      hasNdHours && (!checkUnbilledOnly || !detail.is_nd_billed);

    if (billingTypeId === BILLING_TYPE_IDS.REGULAR) {
      return hasEligibleRegular;
    }
    if (billingTypeId === BILLING_TYPE_IDS.PREMIUM) {
      return hasEligiblePremium;
    }
    if (billingTypeId === BILLING_TYPE_IDS.NIGHT_DIFF) {
      return hasEligibleNd;
    }
    if (billingTypeId === BILLING_TYPE_IDS.ALL) {
      return hasEligibleRegular || hasEligiblePremium || hasEligibleNd;
    }

    return hasEligibleRegular || hasEligiblePremium || hasEligibleNd;
  }

  /**
   * Evaluates if a ScheduleDetail is fully billed across all applicable billing components.
   * Centralizes completion logic following DRY principle.
   */
  public isScheduleDetailFullyBilled(detail: ScheduleDetail): boolean {
    const isRegularDay =
      Number(detail.working_day_id) === WORKING_DAY_IDS.REGULAR_DAY;

    // Ordinary days require regular billed; holidays/rest days have no regular billing
    const regDone =
      !isRegularDay || Number(detail.regular) === 0 || detail.is_regular_billed;

    // Premium billing covers OT (for regular days) and both regular & OT (for holidays)
    const premiumDone =
      (isRegularDay
        ? Number(detail.overtime) === 0
        : Number(detail.regular) === 0 && Number(detail.overtime) === 0) ||
      detail.is_premium_billed;

    const ndDone = Number(detail.night_shift) === 0 || detail.is_nd_billed;

    return regDone && premiumDone && ndDone;
  }

  /**
   * Evaluates whether two billing types collide for the same schedule detail.
   * Centralizes collision rules following DRY principle:
   * - Same billing type (e.g. REG vs REG, PREMIUM vs PREMIUM, ND vs ND) -> Conflict!
   * - Either is ALL (4) or NULL (legacy full payroll) -> Conflict! (ALL covers everything)
   * - Distinct specific billing types (e.g. REG (1) vs PREMIUM (2)) -> No conflict!
   */
  private isBillingTypeConflict(
    typeA?: number | null,
    typeB?: number | null,
  ): boolean {
    const normA = typeA != null ? Number(typeA) : BILLING_TYPE_IDS.ALL;
    const normB = typeB != null ? Number(typeB) : BILLING_TYPE_IDS.ALL;

    if (normA === BILLING_TYPE_IDS.ALL || normB === BILLING_TYPE_IDS.ALL) {
      return true;
    }

    return normA === normB;
  }

  /**
   * Synchronizes billing flags and fully-billed attendance status on schedule details
   * for a set of posted or re-computed payroll headers.
   * Centralizes this logic to ensure DRY adherence between postPayroll and reComputePayroll.
   */
  private async syncScheduleDetailsBillingStatus(
    headers: PayrollHeader[],
    userId: number,
    manager?: EntityManager,
  ): Promise<void> {
    const em = manager || this.payrollDetailRepository.manager;
    const allSchedIds: number[] = [];

    for (const header of headers) {
      const activeDetails = await em.find(PayrollDetails, {
        where: {
          payroll_header_id: header.id,
          status_id: STATUS_IDS.ACTIVE,
        },
        select: ["schedule_detail_id"],
      });

      const schedIds: number[] = Array.from(
        new Set(
          activeDetails
            .map((d) => d.schedule_detail_id)
            .filter((id): id is number => id != null),
        ),
      );

      if (!schedIds.length) continue;
      allSchedIds.push(...schedIds);

      const updateFields: any = { updated_by: userId };
      if (header.billing_type_id === BILLING_TYPE_IDS.REGULAR) {
        updateFields.is_regular_billed = true;
      } else if (header.billing_type_id === BILLING_TYPE_IDS.PREMIUM) {
        updateFields.is_premium_billed = true;
      } else if (header.billing_type_id === BILLING_TYPE_IDS.NIGHT_DIFF) {
        updateFields.is_nd_billed = true;
      } else {
        updateFields.is_regular_billed = true;
        updateFields.is_premium_billed = true;
        updateFields.is_nd_billed = true;
      }

      await em.update(ScheduleDetail, { id: In(schedIds) }, updateFields);
    }

    const uniqueSchedIds = [...new Set(allSchedIds)];
    if (!uniqueSchedIds.length) return;

    // Fetch affected schedule details to evaluate full completion
    const affectedDetails = await em.find(ScheduleDetail, {
      where: { id: In(uniqueSchedIds) },
    });

    const fullyBilledIds = affectedDetails
      .filter((d) => this.isScheduleDetailFullyBilled(d))
      .map((d) => d.id);

    if (fullyBilledIds.length > 0) {
      await em.update(
        ScheduleDetail,
        { id: In(fullyBilledIds) },
        {
          attendance_status_id: STATUS_IDS.COMPUTED,
          updated_by: userId,
        },
      );
    }
  }

  /**
   * Resets billing flags (is_regular_billed, is_premium_billed, is_nd_billed) and reverts
   * attendance status back to VALIDATED on schedule details for a set of cancelled or reverted payroll headers.
   * Centralizes rollback logic to ensure DRY adherence between cancelPayroll and revertPayroll.
   */
  private async resetScheduleDetailsBillingStatus(
    headers: PayrollHeader[],
    userId: number,
    manager?: EntityManager,
  ): Promise<void> {
    const em = manager || this.payrollDetailRepository.manager;

    for (const header of headers) {
      const headerDetails = await em.find(PayrollDetails, {
        where: { payroll_header_id: header.id },
        select: ["schedule_detail_id"],
      });

      const schedIds = Array.from(
        new Set(
          headerDetails
            .map((d) => d.schedule_detail_id)
            .filter((id): id is number => id != null),
        ),
      );

      if (!schedIds.length) continue;

      const resetFields: any = {
        attendance_status_id: STATUS_IDS.VALIDATED,
        cron_computed: false,
        updated_by: userId,
        modified_at: new Date(),
      };

      if (header.billing_type_id === BILLING_TYPE_IDS.REGULAR) {
        resetFields.is_regular_billed = false;
      } else if (header.billing_type_id === BILLING_TYPE_IDS.PREMIUM) {
        resetFields.is_premium_billed = false;
      } else if (header.billing_type_id === BILLING_TYPE_IDS.NIGHT_DIFF) {
        resetFields.is_nd_billed = false;
      } else {
        resetFields.is_regular_billed = false;
        resetFields.is_premium_billed = false;
        resetFields.is_nd_billed = false;
      }

      await em.update(ScheduleDetail, { id: In(schedIds) }, resetFields);
    }
  }

  /**
   * Extracts and formats regular, overtime, and night shift hours based on billing type.
   * Centralizes split billing hours isolation to follow DRY principle across creation and recomputation.
   * - Twist 1: Holiday/Rest Day regular hours belong to Premium Billing (not Regular Billing).
   * - Twist 2 (Approach B): Overtime stays in Premium Billing (1.0x straight pay handled in computation).
   */
  private extractHoursForBillingType(
    scheduleDetail: ScheduleDetail,
    billingTypeId?: number,
  ) {
    const isRegularDay =
      Number(scheduleDetail.working_day_id) === WORKING_DAY_IDS.REGULAR_DAY;

    let reg = Number(scheduleDetail.regular) || 0;
    let regHours = scheduleDetail.regular_hours || "00:00:00";
    let ot = Number(scheduleDetail.overtime) || 0;
    let otHours = scheduleDetail.overtime_hours || "00:00:00";
    let nd = Number(scheduleDetail.night_shift) || 0;
    let ndHours = scheduleDetail.night_shift_hrs || null;

    if (billingTypeId === BILLING_TYPE_IDS.REGULAR) {
      // Twist 1: Only regular day regular hours belong to Regular Billing
      reg = isRegularDay ? reg : 0;
      regHours = isRegularDay ? regHours : "00:00:00";
      ot = 0;
      otHours = "00:00:00";
      nd = 0;
      ndHours = null;
    } else if (billingTypeId === BILLING_TYPE_IDS.PREMIUM) {
      // Twist 1: Non-regular day regular hours belong to Premium Billing
      // Approach B: ALL Overtime hours remain in Premium Billing
      reg = !isRegularDay ? reg : 0;
      regHours = !isRegularDay ? regHours : "00:00:00";
      nd = 0;
      ndHours = null;
    } else if (billingTypeId === BILLING_TYPE_IDS.NIGHT_DIFF) {
      reg = 0;
      regHours = "00:00:00";
      ot = 0;
      otHours = "00:00:00";
    }

    const twhVal = reg + ot;

    return {
      regular: reg,
      regular_hours: regHours,
      overtime: ot,
      overtime_hours: otHours,
      night_shift: nd,
      night_shift_hrs: ndHours,
      twh: twhVal,
    };
  }

  /**
   * Creates a single payroll header and associated payroll details for a given billing type.
   * Promotes DRY code reuse between single billing type generation and multi split billing generation.
   */
  private async createSinglePayrollHeader(
    details: ScheduleDetail[],
    billingTypeId: number,
    createPayroll: CreatePayrollHeaderDto,
    accessKeyId: number,
    userId: number,
    budgetHourMap: Map<string, any>,
  ): Promise<PayrollHeader | null> {
    const eligibleDetails = details.filter((d) =>
      this.isDetailEligibleForBillingType(d, billingTypeId, true),
    );

    if (!eligibleDetails.length) {
      return null;
    }

    const payrollHeader = this.payrollHeaderRepository.create({
      payroll_date_from: new Date(createPayroll.payroll_date_from),
      payroll_date_to: new Date(createPayroll.payroll_date_to),
      reason: createPayroll.reason || "",
      remarks: createPayroll.remarks || "",
      payroll_invoice: "",
      access_key_id: accessKeyId,
      billing_type_id: billingTypeId,
      status_id: STATUS_IDS.PENDING,
      created_by: userId,
    });

    const savedPayrollHeader =
      await this.payrollHeaderRepository.save(payrollHeader);

    const payrollDetails = eligibleDetails.map((scheduleDetail) => {
      const scheduleDateIso = scheduleDetail.scheduleHeader?.schedule_date;
      const budgetHourKey = `${scheduleDetail.vendor_id}-${scheduleDetail.warehouse_id ?? ""}-${scheduleDateIso ?? ""}`;
      const budgetRow = budgetHourMap.get(budgetHourKey);
      const budgethours = budgetRow ? Number(budgetRow.budget_hours) : 0;

      const hours = this.extractHoursForBillingType(
        scheduleDetail,
        billingTypeId,
      );

      return this.payrollDetailRepository.create({
        payroll_header_id: savedPayrollHeader.id,
        billing_type_id: billingTypeId,
        schedule_detail_id: scheduleDetail.id,
        staff_id: scheduleDetail.staff_id,
        staff_code: scheduleDetail.staff?.staff_code || "",
        vendor_id: scheduleDetail.vendor_id,
        location_id: scheduleDetail.location_id,
        warehouse_id: scheduleDetail.warehouse_id,
        warehouse_ifs: scheduleDetail.warehouse?.warehouse_ifs || "",
        duty_start_time: scheduleDetail.duty_start_time,
        duty_end_time: scheduleDetail.duty_end_time,
        planned_duty_start_time: scheduleDetail.planned_duty_start_time,
        planned_duty_end_time: scheduleDetail.planned_duty_end_time,
        schedule_date: scheduleDetail.scheduleHeader?.schedule_date,
        just_time_in: scheduleDetail.just_time_in,
        overtime_in: scheduleDetail.overtime_in,
        overtime_out: scheduleDetail.overtime_out,
        just_time_out: scheduleDetail.just_time_out,
        just_break_out: scheduleDetail.just_break_out,
        just_break_in: scheduleDetail.just_break_in,
        actual_time_in: scheduleDetail.actualLogsDetail?.time_in,
        actual_time_out: scheduleDetail.actualLogsDetail?.time_out,
        actual_break_in: scheduleDetail.actualLogsDetail?.break_in,
        actual_break_out: scheduleDetail.actualLogsDetail?.break_out,
        add_ot: scheduleDetail.add_ot,
        working_day_id: scheduleDetail.working_day_id,
        status_id: STATUS_IDS.ACTIVE,
        attendance_status_id: scheduleDetail.attendance_status_id,
        just_remarks: scheduleDetail.just_remarks,
        is_not_for_premium_pay: Boolean(scheduleDetail.is_not_for_premium_pay),
        regular: hours.regular,
        overtime: hours.overtime,
        twh: hours.twh,
        break: scheduleDetail.break,
        night_shift_hrs: hours.night_shift_hrs,
        night_shift: hours.night_shift,
        payroll_remarks: scheduleDetail.payroll_remarks,
        regular_hours: hours.regular_hours,
        overtime_hours: hours.overtime_hours,
        twh_hours: scheduleDetail.twh_hours,
        break_hours: scheduleDetail.break_hours,
        created_by: userId,
        trans_budget_hours: budgethours,
      });
    });

    await this.payrollDetailRepository.save(payrollDetails);

    const payrollWithRelations = await this.payrollHeaderRepository.findOne({
      where: { id: savedPayrollHeader.id },
      relations: [
        "status",
        "billingType",
        "createdBy",
        "updatedBy",
        "details",
        "details.staff",
        "details.vendor",
        "details.location",
        "details.warehouse",
        "details.status",
      ],
    });

    return payrollWithRelations;
  }

  async computePayroll(
    accessKeyId: number,
    createPayroll: CreatePayrollHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const {
        payroll_date_from,
        payroll_date_to,
        location_ids,
        vendor_ids,
        reason,
        remarks,
        billing_type_id,
        split_billing,
      } = createPayroll;

      // ============================================================
      // 1. BUILD SCHEDULE DETAIL FILTER
      // ============================================================

      const where: any = {
        scheduleHeader: {
          access_key_id: accessKeyId,
        },
        attendance_status_id: In([STATUS_IDS.VALIDATED, STATUS_IDS.COMPUTED]),
        cron_computed: true,
      };

      // Filter by location
      if (location_ids?.length) {
        where.location_id = In(location_ids);
      }

      // Filter by vendor / agency
      if (vendor_ids?.length) {
        where.vendor_id = In(vendor_ids);
      }

      // Filter by schedule date
      if (payroll_date_from && payroll_date_to) {
        where.scheduleHeader = {
          access_key_id: accessKeyId,
          schedule_date: Between(payroll_date_from, payroll_date_to),
        };
      }

      // ============================================================
      // 2. GET ALL COMPUTED SCHEDULE DETAILS
      // ============================================================

      const allScheduleDetails = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "warehouse",
          "vendor",
          "location",
          "workingDays",
          "actualLogsDetail",
        ],
      });

      if (!allScheduleDetails.length) {
        return {
          message:
            "No validated and computed schedule details found for payroll generation.",
          data: [],
        };
      }

      // Filter only unbilled records based on requested billing_type_id or split_billing
      let scheduleDetails = allScheduleDetails;
      if (!split_billing && billing_type_id) {
        scheduleDetails = allScheduleDetails.filter((d) =>
          this.isDetailEligibleForBillingType(d, billing_type_id, true),
        );
      } else {
        // split_billing or ALL: at least one component is unbilled
        scheduleDetails = allScheduleDetails.filter((d) =>
          this.isDetailEligibleForBillingType(d, BILLING_TYPE_IDS.ALL, true),
        );
      }

      if (!scheduleDetails.length) {
        return {
          message:
            "No unbilled schedule details found for the selected billing filter.",
          data: [],
        };
      }

      // ============================================================
      // 3. GROUP BY VENDOR + LOCATION
      // ============================================================

      const groupedDetails = new Map<string, typeof scheduleDetails>();

      for (const detail of scheduleDetails) {
        const groupKey = `${detail.vendor_id}-${detail.location_id}`;

        if (!groupedDetails.has(groupKey)) {
          groupedDetails.set(groupKey, []);
        }

        groupedDetails.get(groupKey)!.push(detail);
      }

      // ============================================================
      // 3.1 FETCH BUDGET HOURS
      // ============================================================
      const budgetHourParams = this.extractBudgetHourParams(scheduleDetails);

      const budgetHourMap =
        await this.warehouseBudgetHoursService.getBudgetHoursMap(
          budgetHourParams,
        );

      // ============================================================
      // 4. CREATE PAYROLL HEADER + PAYROLL DETAILS
      // ============================================================

      const generatedPayrolls: any[] = [];

      for (const [groupKey, details] of groupedDetails.entries()) {
        if (!details.length) {
          continue;
        }

        // Determine which billing types to generate
        let billingTypesToProcess: number[] = [];
        if (split_billing) {
          billingTypesToProcess = [
            BILLING_TYPE_IDS.REGULAR,
            BILLING_TYPE_IDS.PREMIUM,
            BILLING_TYPE_IDS.NIGHT_DIFF,
          ];
        } else if (billing_type_id) {
          billingTypesToProcess = [billing_type_id];
        } else {
          billingTypesToProcess = [BILLING_TYPE_IDS.ALL];
        }

        for (const bTypeId of billingTypesToProcess) {
          const headerWithRelations = await this.createSinglePayrollHeader(
            details,
            bTypeId,
            createPayroll,
            accessKeyId,
            userId,
            budgetHourMap,
          );

          if (!headerWithRelations) {
            continue;
          }

          const abbrName =
            BILLING_TYPE_ABBRS[bTypeId as keyof typeof BILLING_TYPE_ABBRS] ??
            bTypeId;

          await this.userAuditTrailCreateService.create(
            {
              service: "StaffPayrollService",
              method: "create",
              raw_data: JSON.stringify(
                this.sanitizePayrollForAudit(headerWithRelations),
              ),
              description: `Created payroll ${headerWithRelations.id} (${abbrName})`,
              status_id: 1,
            },
            userId,
          );

          try {
            await this.actionLogsService.logAction({
              module_name: this.module_name,
              ref_id: headerWithRelations.id,
              action_id: ACTION_IDS.ADD,
              description: `Add Payroll ${headerWithRelations.id}`,
              raw_data: JSON.stringify({
                savedPayrollHeader:
                  this.sanitizePayrollForAudit(headerWithRelations),
              }),
              created_by: userId,
            });
          } catch (err) {
            logger.error("Action log failed for Create Staff payroll:", err);
          }

          const response =
            this.responseMapperService.mapEntityToResponse(headerWithRelations);

          try {
            this.sseEventEmitter.emitCreate(
              "staff_payroll",
              response.id,
              response,
            );
            this.sseEventEmitter.emitUpdate(
              "staff_attendance",
              response.id,
              response,
            );
          } catch (err) {
            logger.error("SSE event failed:", err);
          }

          generatedPayrolls.push(response);
        }
      }

      // ============================================================
      // UPDATE SCHEDULE HEADERS PAYROLL AUDIT FIELDS
      // ============================================================

      const scheduleHeaderIds = [
        ...new Set(
          scheduleDetails
            .map((detail) => detail.scheduleHeader?.id)
            .filter((id): id is number => id !== undefined && id !== null),
        ),
      ];

      if (scheduleHeaderIds.length > 0) {
        await this.scheduleHeaderRepository.update(
          {
            id: In(scheduleHeaderIds),
          },
          {
            payroll_ts: new Date(),
            payroll_updated_by: userId,
          },
        );
      }

      return {
        message: "Payroll generated successfully.",
        data: generatedPayrolls,
      };
    } catch (error) {
      console.error("Error generating payroll:", error);

      throw new Error(
        error instanceof Error ? error.message : "Failed to generate payroll",
      );
    }
  }

  /**
   * Re-computes payroll details for multiple existing payroll headers.
   * Soft-deactivates current payroll_details (status_id = 2) for each header
   * and creates fresh payroll_details based on the latest schedule details.
   */
  async reComputePayroll(
    updatePayrollDto: UpdatePayrollHeaderDto,
    accessKeyId: number,
    userId: number,
  ): Promise<any> {
    try {
      const payrollHeaderIds = updatePayrollDto.id;
      if (!payrollHeaderIds || payrollHeaderIds.length === 0) {
        throw new BadRequestException(
          "At least one payroll header ID must be provided.",
        );
      }

      const sortedPayrollIds = [...new Set(payrollHeaderIds)].sort(
        (a, b) => a - b,
      );

      // 1. Fetch and validate existing payroll headers in bulk
      const existingHeaders = await this.payrollHeaderRepository.find({
        where: {
          id: In(sortedPayrollIds),
          access_key_id: accessKeyId,
        },
        relations: ["details"],
      });

      if (!existingHeaders.length) {
        throw new NotFoundException("No matching payroll headers found.");
      }

      const foundIds = existingHeaders.map((payroll) => payroll.id);
      const missingIds = sortedPayrollIds.filter(
        (payrollId) => !foundIds.includes(payrollId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Payroll Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      // 2. Execute re-computation & posting atomically in a transaction
      const updatedPayrollHeaders =
        await this.payrollHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            // STEP 0: Pessimistic lock on headers to guard against concurrent postings/recomputes
            const lockedHeaders = await transactionalEntityManager.find(
              PayrollHeader,
              {
                where: {
                  id: In(sortedPayrollIds),
                  access_key_id: accessKeyId,
                },
                relations: ["details"],
                lock: { mode: "pessimistic_write" },
              },
            );

            const notReverted = lockedHeaders.filter((h) => !h.is_reverted);
            if (notReverted.length > 0) {
              const ids = notReverted.map((h) => `#${h.id}`).join(", ");
              throw new BadRequestException(
                `Cannot re-compute payroll. Payroll Header(s) [${ids}] are not marked as reverted for re-computation.`,
              );
            }

            const scheduleHeaderIdsToUpdate: number[] = [];

            // STEP 1: Reconstruct schedule filter, query validated schedules, and generate new details
            for (const existingHeader of lockedHeaders) {
              const payrollDateFrom = existingHeader.payroll_date_from;
              const payrollDateTo = existingHeader.payroll_date_to;

              const vendorIds = [
                ...new Set(
                  existingHeader.details
                    ?.map((d) => d.vendor_id)
                    .filter(
                      (id): id is number => id !== null && id !== undefined,
                    ),
                ),
              ];

              const locationIds = [
                ...new Set(
                  existingHeader.details
                    ?.map((d) => d.location_id)
                    .filter(
                      (id): id is number => id !== null && id !== undefined,
                    ),
                ),
              ];

              const where: any = {
                scheduleHeader: {
                  access_key_id: accessKeyId,
                  schedule_date: Between(payrollDateFrom, payrollDateTo),
                },
                attendance_status_id: STATUS_IDS.VALIDATED,
                cron_computed: true,
              };

              if (locationIds.length > 0) {
                where.location_id = In(locationIds);
              }
              if (vendorIds.length > 0) {
                where.vendor_id = In(vendorIds);
              }

              const scheduleDetails = await transactionalEntityManager.find(
                ScheduleDetail,
                {
                  where,
                  relations: [
                    "scheduleHeader",
                    "staff",
                    "warehouse",
                    "vendor",
                    "location",
                    "workingDays",
                    "actualLogsDetail",
                  ],
                },
              );

              // Filter details matching existingHeader.billing_type_id
              const recomputeDetails = scheduleDetails.filter((d) =>
                this.isDetailEligibleForBillingType(
                  d,
                  existingHeader.billing_type_id,
                  false,
                ),
              );

              // Soft-deactivate previous payroll details for this header
              await transactionalEntityManager.update(
                PayrollDetails,
                { payroll_header_id: existingHeader.id },
                {
                  status_id: STATUS_IDS.INACTIVE,
                  updated_by: userId,
                },
              );

              // If eligible schedule details exist, generate and persist fresh payroll details
              if (recomputeDetails.length > 0) {
                const budgetHourParams =
                  this.extractBudgetHourParams(scheduleDetails);
                const budgetHourMap =
                  await this.warehouseBudgetHoursService.getBudgetHoursMap(
                    budgetHourParams,
                  );

                const newPayrollDetails = recomputeDetails.map(
                  (scheduleDetail) => {
                    const scheduleDateIso =
                      scheduleDetail.scheduleHeader?.schedule_date;
                    const budgetHourKey = `${scheduleDetail.vendor_id}-${scheduleDetail.warehouse_id ?? ""}-${scheduleDateIso ?? ""}`;
                    const budgetRow = budgetHourMap.get(budgetHourKey);
                    const budgethours = budgetRow
                      ? Number(budgetRow.budget_hours)
                      : 0;

                    const hours = this.extractHoursForBillingType(
                      scheduleDetail,
                      existingHeader.billing_type_id,
                    );

                    return transactionalEntityManager.create(PayrollDetails, {
                      payroll_header_id: existingHeader.id,
                      billing_type_id: existingHeader.billing_type_id,
                      schedule_detail_id: scheduleDetail.id,
                      staff_id: scheduleDetail.staff_id,
                      staff_code: scheduleDetail.staff?.staff_code || "",
                      vendor_id: scheduleDetail.vendor_id,
                      location_id: scheduleDetail.location_id,
                      warehouse_id: scheduleDetail.warehouse_id,
                      warehouse_ifs:
                        scheduleDetail.warehouse?.warehouse_ifs || "",
                      duty_start_time: scheduleDetail.duty_start_time,
                      duty_end_time: scheduleDetail.duty_end_time,
                      planned_duty_start_time:
                        scheduleDetail.planned_duty_start_time,
                      planned_duty_end_time:
                        scheduleDetail.planned_duty_end_time,
                      schedule_date:
                        scheduleDetail.scheduleHeader?.schedule_date,
                      just_time_in: scheduleDetail.just_time_in,
                      overtime_in: scheduleDetail.overtime_in,
                      overtime_out: scheduleDetail.overtime_out,
                      just_time_out: scheduleDetail.just_time_out,
                      just_break_out: scheduleDetail.just_break_out,
                      just_break_in: scheduleDetail.just_break_in,
                      actual_time_in: scheduleDetail.actualLogsDetail?.time_in,
                      actual_time_out:
                        scheduleDetail.actualLogsDetail?.time_out,
                      actual_break_in:
                        scheduleDetail.actualLogsDetail?.break_in,
                      actual_break_out:
                        scheduleDetail.actualLogsDetail?.break_out,
                      add_ot: scheduleDetail.add_ot,
                      working_day_id: scheduleDetail.working_day_id,
                      status_id: STATUS_IDS.ACTIVE,
                      attendance_status_id: scheduleDetail.attendance_status_id,
                      just_remarks: scheduleDetail.just_remarks,
                      is_not_for_premium_pay: Boolean(
                        scheduleDetail.is_not_for_premium_pay,
                      ),
                      regular: hours.regular,
                      overtime: hours.overtime,
                      twh: hours.twh,
                      break: scheduleDetail.break,
                      night_shift_hrs: hours.night_shift_hrs,
                      night_shift: hours.night_shift,
                      payroll_remarks: scheduleDetail.payroll_remarks,
                      regular_hours: hours.regular_hours,
                      overtime_hours: hours.overtime_hours,
                      twh_hours: scheduleDetail.twh_hours,
                      break_hours: scheduleDetail.break_hours,
                      created_by: userId,
                      trans_budget_hours: budgethours,
                    });
                  },
                );

                await transactionalEntityManager.save(
                  PayrollDetails,
                  newPayrollDetails,
                );
              }

              // Collect schedule header ids for audit timestamp updates
              for (const d of scheduleDetails) {
                if (d.scheduleHeader?.id) {
                  scheduleHeaderIdsToUpdate.push(d.scheduleHeader.id);
                }
              }
            }

            // Update schedule header timestamps
            const uniqueSchedHeaderIds = [
              ...new Set(scheduleHeaderIdsToUpdate),
            ];
            if (uniqueSchedHeaderIds.length > 0) {
              await transactionalEntityManager.update(
                ScheduleHeader,
                { id: In(uniqueSchedHeaderIds) },
                {
                  payroll_ts: new Date(),
                  payroll_updated_by: userId,
                },
              );
            }

            // STEP 2: DELEGATE DIRECTLY TO CENTRALIZED SHARED POSTING PIPELINE!
            // This enforces conflict detection, 0-entry guards, invoice generation, and status updates!
            return this.executePayrollPostingPipeline(
              transactionalEntityManager,
              sortedPayrollIds,
              userId,
              {
                isRecompute: true,
                remarks: updatePayrollDto.remarks,
              },
            );
          },
        );

      // 3. User Audit Trail & Action Logs
      for (const payroll of updatedPayrollHeaders) {
        await this.userAuditTrailCreateService.create(
          {
            service: "StaffPayrollService",
            method: "reComputePayroll",
            raw_data: JSON.stringify({ payrollHeaderId: payroll.id }),
            description: `Re-computed payroll ${payroll.payroll_invoice} with remarks: ${updatePayrollDto.remarks || ""}`,
            status_id: 1,
          },
          userId,
        );

        try {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: payroll.id,
            action_id: ACTION_IDS.EDIT,
            description: `Re-computed Payroll ${payroll.payroll_invoice} with remarks: ${updatePayrollDto.remarks || ""}`,
            raw_data: JSON.stringify({
              payrollHeaderId: payroll.id,
              detailsCount: payroll.details?.length || 0,
            }),
            created_by: userId,
          });
        } catch (err) {
          logger.error("Action log failed for Re-compute Staff payroll:", err);
        }
      }

      // 4. Response mapping & SSE Updates
      const responses = updatedPayrollHeaders.map((payroll) =>
        this.responseMapperService.mapEntityToResponse(payroll),
      );

      try {
        this.sseEventEmitter.emitUpdate("staff_payroll", 0);
        this.sseEventEmitter.emitUpdate("staff_attendance", 0);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return {
        message: "Payroll headers re-computed successfully.",
        data: responses,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Error re-computing payroll:", error);

      throw new Error(
        error instanceof Error ? error.message : "Failed to re-compute payroll",
      );
    }
  }

  async autoComputationScheduleDetails(): Promise<any> {
    try {
      const where: any = {
        attendance_status_id: In([STATUS_IDS.VALIDATED, STATUS_IDS.FOR_REVIEW]),
        cron_computed: false,
      };

      const allScheduleDetails = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "warehouse",
          "vendor",
          "workingDays",
          "actualLogsDetail",
        ],
      });

      if (!allScheduleDetails.length) {
        return {
          message: "No schedule details found for computation.",
          computed: 0,
          details: [],
        };
      }

      /*
       * Cache full_duty_auto_break per access_key_id.
       *
       */
      const autoBreakCache = new Map<number, number>();

      const computedDetails = await Promise.all(
        allScheduleDetails.map(async (scheduleDetail) => {
          try {
            const actualLogs = scheduleDetail.actualLogsDetail;

            /*
             * =====================================================
             * TIME SOURCE PRIORITY
             * =====================================================
             *
             * TIME IN:
             * just_time_in
             *     -> actual_logs.time_in
             *     -> duty_start_time
             *
             * TIME OUT:
             * just_time_out
             *     -> actual_logs.time_out
             *     -> duty_end_time
             *
             * BREAK OUT:
             * just_break_out
             *     -> actual_logs.break_out
             *
             * BREAK IN:
             * just_break_in
             *     -> actual_logs.break_in
             *
             * OVERTIME:
             * actual logs ONLY
             */

            const timeIn =
              scheduleDetail.just_time_in ??
              actualLogs?.time_in ??
              scheduleDetail.duty_start_time ??
              null;

            const timeOut =
              scheduleDetail.just_time_out ??
              actualLogs?.time_out ??
              scheduleDetail.duty_end_time ??
              null;

            const scheduleDate = scheduleDetail.scheduleHeader?.schedule_date;

            const { night_shift_hrs, night_shift } =
              await this.calculateNightShift(timeIn, timeOut, scheduleDate);

            const breakOut =
              scheduleDetail.just_break_out ?? actualLogs?.break_out ?? null;

            const breakIn =
              scheduleDetail.just_break_in ?? actualLogs?.break_in ?? null;

            const overtimeIn = scheduleDetail.overtime_in ?? null;
            const overtimeOut = scheduleDetail.overtime_out ?? null;
            const otClearingApproved =
              scheduleDetail.ot_clearing_approved ?? false;

            /*
             * If there is no time in AND no time out,
             * there is nothing to compute.
             */
            if (!timeIn && !timeOut) {
              return {
                schedule_detail_id: scheduleDetail.id,
                updated: false,
                reason:
                  "No justification, actual logs, or scheduled duty time found",
              };
            }

            /*
             * =====================================================
             * BREAK DETECTION
             * =====================================================
             *
             * A break exists ONLY if BOTH breakOut and breakIn
             * are available.
             *
             * If either one is missing, it is treated as
             * NO BREAK and full_duty_auto_break will be used.
             */
            const hasBreak = !!breakOut && !!breakIn;

            /*
             * =====================================================
             * BREAK HOURS
             * =====================================================
             */
            let breakSeconds = 0;

            if (hasBreak) {
              breakSeconds = await this.calculateTimeDifference(
                breakOut,
                breakIn,
              );
            }

            /*
             * =====================================================
             * REGULAR HOURS
             * =====================================================
             */
            let regularSeconds = 0;

            if (timeIn && timeOut) {
              if (hasBreak) {
                /*
                 * Actual/manual break exists.
                 *
                 * Regular =
                 *   timeIn -> breakOut
                 *   +
                 *   breakIn -> timeOut
                 */
                const firstWorkPeriod = await this.calculateTimeDifference(
                  timeIn,
                  breakOut,
                );

                const secondWorkPeriod = await this.calculateTimeDifference(
                  breakIn,
                  timeOut,
                );

                regularSeconds = firstWorkPeriod + secondWorkPeriod;
              } else {
                /*
                 * =================================================
                 * NO BREAK
                 * =================================================
                 *
                 * Get the automatic break from timeKeeping
                 * using scheduleHeader.access_key_id.
                 *
                 * full_duty_auto_break is stored in MINUTES.
                 */
                const accessKeyId =
                  scheduleDetail.scheduleHeader?.access_key_id;

                let fullDutyAutoBreakMinutes = 0;

                if (accessKeyId !== undefined && accessKeyId !== null) {
                  /*
                   * Check cache first.
                   */
                  if (autoBreakCache.has(accessKeyId)) {
                    fullDutyAutoBreakMinutes =
                      autoBreakCache.get(accessKeyId) ?? 0;
                  } else {
                    /*
                     * Query time keeping only once
                     * per access key.
                     *
                     * Adjust the where field here only if
                     * your timeKeeping entity uses a different
                     * column name.
                     */
                    const timeKeeping =
                      await this.timeKeepingRepository.findOne({
                        where: {
                          access_key_id: accessKeyId,
                        },
                      });

                    fullDutyAutoBreakMinutes = Number(
                      timeKeeping?.full_duty_auto_break ?? 0,
                    );

                    /*
                     * Save to cache.
                     */
                    autoBreakCache.set(accessKeyId, fullDutyAutoBreakMinutes);
                  }
                }

                /*
                 * Get gross duration using SQL
                 * TIMESTAMPDIFF.
                 */
                const grossSeconds = await this.calculateTimeDifference(
                  timeIn,
                  timeOut,
                );

                /*
                 * Convert automatic break from
                 * minutes -> seconds.
                 */
                const autoBreakSeconds = fullDutyAutoBreakMinutes * 60;

                /*
                 * Regular =
                 * gross duration - automatic break
                 */

                regularSeconds = grossSeconds - autoBreakSeconds;

                /*
                 * Prevent negative regular hours.
                 */
                if (regularSeconds < 0) {
                  regularSeconds = 0;
                }
              }
            }

            /*
             * =====================================================
             * OVERTIME
             * =====================================================
             *
             * Overtime comes ONLY from actual logs.
             *
             * If either overtime value is missing:
             * overtime = 0
             */

            const totalEligibleSeconds = Math.max(regularSeconds, 0);
            const eightHoursInSeconds = 8 * 60 * 60;

            regularSeconds = Math.min(
              totalEligibleSeconds,
              eightHoursInSeconds,
            );

            let overtimeSeconds = 0;

            if (overtimeIn && overtimeOut) {
              // Use the recorded overtime interval from ScheduleDetail.
              overtimeSeconds = await this.calculateTimeDifference(
                overtimeIn,
                overtimeOut,
              );

              // Cap regular hours at 8 hours when recorded OT exists.
              regularSeconds = Math.min(
                totalEligibleSeconds,
                eightHoursInSeconds,
              );
            } else {
              // Fall back to automatically calculating overtime beyond 8 hours.
              regularSeconds = Math.min(
                totalEligibleSeconds,
                eightHoursInSeconds,
              );

              overtimeSeconds = Math.max(
                totalEligibleSeconds - eightHoursInSeconds,
                0,
              );
            }

            overtimeSeconds = Math.max(overtimeSeconds, 0);

            /*
             * =====================================================
             * TOTAL WORKING HOURS
             * =====================================================
             *
             * TWH = regular + overtime
             */
            const totalWorkingSeconds = regularSeconds + overtimeSeconds;

            /*
             * =====================================================
             * DECIMAL HOURS
             * =====================================================
             *
             * Example:
             * 31,500 seconds / 3,600
             * = 8.75
             */
            const regularDecimal = this.secondsToDecimalHours(regularSeconds);

            const overtimeDecimal = this.secondsToDecimalHours(overtimeSeconds);

            const totalWorkingDecimal =
              this.secondsToDecimalHours(totalWorkingSeconds);

            const breakDecimal = this.secondsToDecimalHours(breakSeconds);

            /*
             * =====================================================
             * HH:MM HOURS
             * =====================================================
             *
             * Example:
             * 31,500 seconds
             * = 08:45
             */
            const regularHours = this.secondsToTime(regularSeconds);

            const overtimeHours = this.secondsToTime(overtimeSeconds);

            const totalWorkingHours = this.secondsToTime(totalWorkingSeconds);

            const breakHours = this.secondsToTime(breakSeconds);

            await this.scheduleDetailRepository.update(scheduleDetail.id, {
              regular: regularDecimal,
              overtime: otClearingApproved
                ? 0
                : overtimeDecimal >= 1
                  ? overtimeDecimal
                  : 0,
              twh: totalWorkingDecimal,
              break: breakDecimal,
              regular_hours: regularHours,
              overtime_hours: otClearingApproved
                ? null
                : overtimeDecimal >= 1
                  ? overtimeHours
                  : null,
              twh_hours: totalWorkingHours,
              break_hours: breakHours,
              night_shift: night_shift,
              night_shift_hrs: night_shift_hrs,
              cron_computed: true,
            });

            return {
              schedule_detail_id: scheduleDetail.id,
              access_key_id:
                scheduleDetail.scheduleHeader?.access_key_id ?? null,
              time_in: timeIn,
              time_out: timeOut,
              break_out: breakOut,
              break_in: breakIn,
              overtime_in: overtimeIn,
              overtime_out: overtimeOut,
              has_break: hasBreak,
              regular_seconds: regularSeconds,
              overtime_seconds: overtimeSeconds,
              total_working_seconds: totalWorkingSeconds,
              break_seconds: breakSeconds,
              regular: regularDecimal,
              overtime: overtimeDecimal,
              twh: totalWorkingDecimal,
              break: breakDecimal,
              regular_hours: regularHours,
              overtime_hours: overtimeHours,
              twh_hours: totalWorkingHours,
              break_hours: breakHours,
              night_shift,
              night_shift_hrs,
              cron_computed: true,

              updated: true,
            };
          } catch (detailError) {
            console.error(
              `Error computing schedule detail ${scheduleDetail.id}:`,
              detailError,
            );

            // Store computation error for this specific schedule detail only
            try {
              await this.syncLogRepository.save({
                module: "Staff Payroll Computation",
                type: "error",
                action: "data computation",
                message:
                  detailError instanceof Error
                    ? detailError.message
                    : String(detailError),
                row_data: JSON.stringify({
                  schedule_detail_id: scheduleDetail.id,
                  staff_id: scheduleDetail.staff?.id ?? null,
                  schedule_header_id: scheduleDetail.scheduleHeader?.id ?? null,
                  time_in:
                    scheduleDetail.just_time_in ??
                    scheduleDetail.actualLogsDetail?.time_in ??
                    scheduleDetail.duty_start_time ??
                    null,
                  time_out:
                    scheduleDetail.just_time_out ??
                    scheduleDetail.actualLogsDetail?.time_out ??
                    scheduleDetail.duty_end_time ??
                    null,
                  break_out:
                    scheduleDetail.just_break_out ??
                    scheduleDetail.actualLogsDetail?.break_out ??
                    null,
                  break_in:
                    scheduleDetail.just_break_in ??
                    scheduleDetail.actualLogsDetail?.break_in ??
                    null,
                  overtime_in:
                    scheduleDetail.actualLogsDetail?.overtime_in ?? null,
                  overtime_out:
                    scheduleDetail.actualLogsDetail?.overtime_out ?? null,
                }),
              });
            } catch (logErr) {
              // Ignore logging failure so it does not stop computation of other details
            }

            return {
              schedule_detail_id: scheduleDetail.id,
              updated: false,
              error:
                detailError instanceof Error
                  ? detailError.message
                  : String(detailError),
            };
          }
        }),
      );

      return computedDetails;
    } catch (error) {
      console.error("Error computing schedule details:", error);

      throw new Error("Failed to compute schedule details");
    }
  }

  private async calculateTimeDifference(
    start: string | Date,
    end: string | Date,
  ): Promise<number> {
    const result = await this.scheduleDetailRepository.query(
      `
        SELECT TIMESTAMPDIFF(
          SECOND,
          ?,
          ?
        ) AS difference
      `,
      [start, end],
    );

    return Number(result[0]?.difference ?? 0);
  }

  private secondsToDecimalHours(seconds: number): number {
    return Number((seconds / 3600).toFixed(2));
  }

  private secondsToTime(seconds: number): string {
    if (!seconds || seconds < 0) {
      return "00:00";
    }

    const totalMinutes = Math.floor(seconds / 60);

    const hours = Math.floor(totalMinutes / 60);

    const minutes = totalMinutes % 60;

    return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(
      2,
      "0",
    )}`;
  }

  async autoPayrollComputation(): Promise<any> {
    if (this.isAutoPayrollComputationRunning) {
      return { success: false, message: "Computation already in progress" };
    }

    this.isAutoPayrollComputationRunning = true;
    try {
      const postedPayrollDetails = await this.payrollDetailRepository.find({
        where: {
          payrollHeader: {
            status_id: STATUS_IDS.POSTED,
            cron_computed: false,
            has_payroll_computation_error: false,
          },
          status_id: STATUS_IDS.ACTIVE,
        },
        relations: [
          "payrollHeader",
          "scheduleDetail",
          "staff",
          "staff.position",
          "warehouse",
          "location",
          "vendor",
          "workingDays",
        ],
        order: {
          payroll_header_id: "ASC",
          id: "ASC",
        },
      });

      if (!postedPayrollDetails.length) {
        return {
          success: true,
          message: "No posted and uncomputed payroll details found",
          total: 0,
        };
      }

      const staffIds = [
        ...new Set(
          postedPayrollDetails
            .map((detail) => detail.staff_id)
            .filter((id) => id !== null && id !== undefined),
        ),
      ];

      const accessKeyIds = [
        ...new Set(
          postedPayrollDetails
            .map((detail) => detail.payrollHeader?.access_key_id)
            .filter((id) => id !== null && id !== undefined),
        ),
      ];

      /**
       * ============================================================
       * STAFF VENDOR SALARIES
       * ============================================================
       */
      const staffVendorSalaries = await this.staffVendorSalaryRepository.find({
        where: {
          staff_id: In(staffIds),
          access_key_id: In(accessKeyIds),
          status_id: STATUS_IDS.ACTIVE,
        },
      });

      const staffVendorMap = new Map<string, any>();

      for (const staffVendor of staffVendorSalaries) {
        staffVendorMap.set(
          `${staffVendor.staff_id}-${staffVendor.vendor_id}-${staffVendor.location_id}`,
          staffVendor,
        );
      }

      /**
       * ============================================================
       * STAFF SALARIES
       *
       * staff_salaries.staff_vendor_id
       *      -> staff_vendor_salaries.id
       * ============================================================
       */
      const staffVendorIds = [
        ...new Set(
          staffVendorSalaries
            .map((staffVendor) => staffVendor.id)
            .filter((id) => id !== null && id !== undefined),
        ),
      ];

      const staffSalaries = await this.staffSalaryRepository.find({
        where: {
          staff_vendor_id: In(staffVendorIds),
          status_id: STATUS_IDS.ACTIVE,
        },
      });

      const staffSalaryMap = new Map<number, any>();

      for (const staffSalary of staffSalaries) {
        staffSalaryMap.set(staffSalary.staff_vendor_id, staffSalary);
      }

      /**
       * ============================================================
       * SSS CONFIG
       * ============================================================
       */
      const sssConfigs = await this.sssConfigRepository.find();

      /**
       * ============================================================
       * TIME KEEPING CONFIG
       * ============================================================
       */
      const timeKeepingConfigs = await this.timeKeepingRepository.find({
        where: {
          access_key_id: In(accessKeyIds),
        },
      });

      const timeKeepingMap = new Map<number, any>();

      for (const timeKeeping of timeKeepingConfigs) {
        timeKeepingMap.set(timeKeeping.access_key_id, timeKeeping);
      }

      /**
       * ============================================================
       * COMPUTATION
       * ============================================================
       */
      /**
       * ============================================================
       * WAREHOUSE SALARIES MAP
       * ============================================================
       */
      const warehouseSalaryRequests = postedPayrollDetails
        .filter((d) => d.warehouse_id && d.vendor_id && d.schedule_date)
        .map((d) => ({
          warehouse_id: d.warehouse_id,
          vendor_id: d.vendor_id,
          position_id: d.staff?.position_id,
          date:
            typeof d.schedule_date === "string" &&
            (d.schedule_date as string).length >= 10
              ? (d.schedule_date as string).slice(0, 10)
              : dayjs(d.schedule_date).format("YYYY-MM-DD"),
        }));

      const warehouseSalaryMap =
        await this.warehouseSalariesService.getSalariesMap(
          warehouseSalaryRequests,
        );

      const computedDetailsByHeader = new Map<number, PayrollDetails[]>();

      let computedCount = 0;

      const errorLogsMap = new Map<number, Partial<PayrollLog>>();
      const computedDetailIds: number[] = [];
      const detailsToSave: PayrollDetails[] = [];

      for (const detail of postedPayrollDetails) {
        const payrollHeader = detail.payrollHeader;

        if (!payrollHeader) {
          continue;
        }

        const staffId = detail.staff_id;

        if (!staffId) {
          errorLogsMap.set(detail.id, {
            payroll_header_id: payrollHeader.id,
            payroll_detail_id: detail.id,
            error_type: "MISSING_STAFF_ID",
            message: `Payroll detail #${detail.id} has no staff_id assigned`,
            row_data: JSON.stringify({
              detail_id: detail.id,
              payroll_header_id: payrollHeader.id,
              vendor_id: detail.vendor_id,
              warehouse_id: detail.warehouse_id,
              location_id: detail.location_id,
            }),
          });
          continue;
        }

        const accessKeyId = payrollHeader.access_key_id;

        /**
         * ----------------------------------------------------------
         * FIND STAFF VENDOR
         * ----------------------------------------------------------
         */
        const staffVendorKey = `${staffId}-${detail.vendor_id}-${detail.location_id}`;

        const staffVendor = staffVendorMap.get(staffVendorKey);

        if (!staffVendor) {
          const msg = `No active staff vendor salary found for staff_id=${staffId}, vendor_id=${detail.vendor_id}, location_id=${detail.location_id}`;
          logger.warn(`[PayrollComputation] ${msg}`);

          errorLogsMap.set(detail.id, {
            payroll_header_id: payrollHeader.id,
            payroll_detail_id: detail.id,
            error_type: "MISSING_STAFF_VENDOR",
            message: msg,
            row_data: JSON.stringify({
              detail_id: detail.id,
              staff_id: staffId,
              staff_code: detail.staff_code,
              vendor_id: detail.vendor_id,
              location_id: detail.location_id,
              warehouse_id: detail.warehouse_id,
              schedule_date: detail.schedule_date,
            }),
          });

          continue;
        }

        /**
         * ----------------------------------------------------------
         * FIND STAFF SALARY
         *
         * StaffSalary.staff_vendor_id
         *          =
         * StaffVendorSalary.id
         * ----------------------------------------------------------
         */
        const staffSalary = staffSalaryMap.get(staffVendor.id);

        if (!staffSalary) {
          const msg = `No active staff salary found for staff_vendor_id=${staffVendor.id}, staff_id=${staffId}`;
          logger.warn(`[PayrollComputation] ${msg}`);

          errorLogsMap.set(detail.id, {
            payroll_header_id: payrollHeader.id,
            payroll_detail_id: detail.id,
            error_type: "MISSING_STAFF_SALARY",
            message: msg,
            row_data: JSON.stringify({
              detail_id: detail.id,
              staff_id: staffId,
              staff_vendor_id: staffVendor.id,
              staff_code: detail.staff_code,
              vendor_id: detail.vendor_id,
              location_id: detail.location_id,
              warehouse_id: detail.warehouse_id,
              schedule_date: detail.schedule_date,
            }),
          });

          continue;
        }

        /**
         * ----------------------------------------------------------
         * SALARY RATE
         * ----------------------------------------------------------
         */
        const scheduleDateStr = detail.schedule_date
          ? typeof detail.schedule_date === "string" &&
            (detail.schedule_date as string).length >= 10
            ? (detail.schedule_date as string).slice(0, 10)
            : dayjs(detail.schedule_date).format("YYYY-MM-DD")
          : null;

        const posKey =
          detail.staff?.position_id != null ? detail.staff.position_id : "any";
        const warehouseSalaryKey = `${detail.vendor_id}-${detail.warehouse_id}-${posKey}-${scheduleDateStr}`;
        const warehouseSalary = scheduleDateStr
          ? warehouseSalaryMap.get(warehouseSalaryKey)
          : null;

        const salaryRate = Number(warehouseSalary?.salary) || 0;
        const salaryRateEffectivity: Date | null = warehouseSalary?.date_from
          ? dayjs(warehouseSalary.date_from).toDate()
          : null;

        if (!salaryRate) {
          const msg = `No store salary found for store = [(#${detail.warehouse_id}) ${detail.warehouse?.warehouse_ifs} - ${detail.warehouse?.warehouse_name}], vendor = [(#${detail.vendor_id}) ${detail.vendor?.service_provider_code} - ${detail.vendor?.service_provider_name}], position = [(#${detail.staff?.position_id}) ${detail.staff?.position?.position_name}], schedule_date=${scheduleDateStr}`;
          logger.warn(`[PayrollComputation] ${msg}`);

          errorLogsMap.set(detail.id, {
            payroll_header_id: payrollHeader.id,
            payroll_detail_id: detail.id,
            error_type: "MISSING_WAREHOUSE_SALARY",
            message: msg,
            row_data: JSON.stringify({
              detail_id: detail.id,
              staff_id: staffId,
              staff_code: detail.staff_code,
              vendor_id: detail.vendor_id,
              warehouse_id: detail.warehouse_id,
              position_id: detail.staff?.position_id,
              schedule_date: scheduleDateStr,
            }),
          });

          continue;
        }

        /**
         * ----------------------------------------------------------
         * TIME KEEPING
         * ----------------------------------------------------------
         */
        const timeKeeping = timeKeepingMap.get(accessKeyId);

        /**
         * ----------------------------------------------------------
         * COMPUTE PAYROLL DETAIL
         * ----------------------------------------------------------
         */
        try {
          const computedValues =
            this.payrollComputationService.computePayrollDetail({
              detail,
              payrollHeader,
              salaryRate,
              staffSalary,
              sssConfigs,
              timeKeeping,
              salaryRateEffectivity,
            });

          if (!computedValues) {
            const msg = `Computation returned null or zero values for detail_id=${detail.id}`;
            logger.warn(`[PayrollComputation] ${msg}`);

            errorLogsMap.set(detail.id, {
              payroll_header_id: payrollHeader.id,
              payroll_detail_id: detail.id,
              error_type: "COMPUTATION_FAILED",
              message: msg,
              row_data: JSON.stringify({
                detail_id: detail.id,
                staff_id: staffId,
                salary_rate: salaryRate,
                schedule_date: scheduleDateStr,
              }),
            });

            continue;
          }

          Object.assign(detail, computedValues);
          detailsToSave.push(detail);
          computedDetailIds.push(detail.id);

          const headerId = detail.payroll_header_id;

          if (!computedDetailsByHeader.has(headerId)) {
            computedDetailsByHeader.set(headerId, []);
          }

          computedDetailsByHeader.get(headerId)!.push(detail);

          computedCount++;
        } catch (compErr: any) {
          const msg = `Exception computing detail #${detail.id}: ${compErr?.message || compErr}`;
          logger.error(`[PayrollComputation] ${msg}`, compErr);

          errorLogsMap.set(detail.id, {
            payroll_header_id: payrollHeader.id,
            payroll_detail_id: detail.id,
            error_type: "COMPUTATION_EXCEPTION",
            message: msg,
            row_data: JSON.stringify({
              detail_id: detail.id,
              staff_id: staffId,
              error: String(compErr?.stack || compErr),
            }),
          });

          continue;
        }
      }

      // Apply per-cutoff staff app fee (miscellaneous_income) once per staff per cutoff
      if (detailsToSave.length > 0) {
        const formatCutoffDate = (d: Date | string | null | undefined): string =>
          d ? dayjs(d).format("YYYY-MM-DD") : "";

        const getCutoffKey = (
          staffId: number,
          dateFrom: Date | string | null | undefined,
          dateTo: Date | string | null | undefined,
        ): string =>
          `${staffId}|${formatCutoffDate(dateFrom)}|${formatCutoffDate(dateTo)}`;

        const alreadyChargedStaffCutoffs = new Set<string>();

        if (staffIds.length > 0) {
          const existingFeeDetails = await this.payrollDetailRepository
            .createQueryBuilder("pd")
            .innerJoin("pd.payrollHeader", "ph")
            .select([
              "pd.id",
              "pd.staff_id",
              "ph.payroll_date_from",
              "ph.payroll_date_to",
            ])
            .where("pd.staff_id IN (:...staffIds)", { staffIds })
            .andWhere("pd.status_id = :activeStatus", {
              activeStatus: STATUS_IDS.ACTIVE,
            })
            .andWhere("pd.miscellaneous_income > 0")
            .andWhere("ph.status_id != :cancelledStatus", {
              cancelledStatus: STATUS_IDS.CANCELLED,
            })
            .getMany();

          const currentBatchIds = new Set(detailsToSave.map((d) => d.id));
          for (const existing of existingFeeDetails) {
            if (currentBatchIds.has(existing.id)) continue;
            if (existing.staff_id && existing.payrollHeader) {
              alreadyChargedStaffCutoffs.add(
                getCutoffKey(
                  existing.staff_id,
                  existing.payrollHeader.payroll_date_from,
                  existing.payrollHeader.payroll_date_to,
                ),
              );
            }
          }
        }

        const getBillingPriority = (detail: PayrollDetails): number => {
          const bType = Number(
            detail.billing_type_id ??
              detail.payrollHeader?.billing_type_id ??
              BILLING_TYPE_IDS.ALL,
          );
          if (
            bType === BILLING_TYPE_IDS.REGULAR ||
            bType === BILLING_TYPE_IDS.ALL
          ) {
            return 1;
          }
          if (bType === BILLING_TYPE_IDS.PREMIUM) {
            const hasRegularHours =
              (Number(detail.regular_day) || 0) +
                (Number(detail.special_holiday) || 0) +
                (Number(detail.regular_holiday) || 0) +
                (Number(detail.rest_day) || 0) >
              0;
            return hasRegularHours ? 2 : 99;
          }
          return 99;
        };

        const prioritizedDetails = [...detailsToSave].sort(
          (a, b) => getBillingPriority(a) - getBillingPriority(b),
        );

        for (const detail of prioritizedDetails) {
          const priority = getBillingPriority(detail);
          if (priority >= 99) continue;
          if ((Number(detail.cash_bond) || 0) <= 0) continue;
          if (!detail.staff_id || !detail.payrollHeader) continue;

          const cutoffKey = getCutoffKey(
            detail.staff_id,
            detail.payrollHeader.payroll_date_from,
            detail.payrollHeader.payroll_date_to,
          );

          if (!alreadyChargedStaffCutoffs.has(cutoffKey)) {
            detail.miscellaneous_income =
              PAYROLL_FEES.STAFF_APP_FEE_PER_CUTOFF;
            detail.total_billing = roundMoney(
              (Number(detail.total_billing) || 0) -
                PAYROLL_FEES.STAFF_APP_FEE_PER_CUTOFF,
            );
            alreadyChargedStaffCutoffs.add(cutoffKey);
          }
        }

        // Bulk save all computed details in chunks for optimal performance
        await this.payrollDetailRepository.save(detailsToSave, { chunk: 100 });
      }

      /**
       * ============================================================
       * BULK UPSERT / CLEANUP PAYROLL LOGS (Fast High-Performance)
       * ============================================================
       */
      if (errorLogsMap.size > 0) {
        try {
          await this.payrollLogRepository.upsert(
            Array.from(errorLogsMap.values()),
            ["payroll_detail_id"],
          );
        } catch (logErr) {
          logger.error(
            "[PayrollComputation] Failed to upsert payroll error logs:",
            logErr,
          );
        }
      }

      if (computedDetailIds.length > 0) {
        try {
          await this.payrollLogRepository.delete({
            payroll_detail_id: In(computedDetailIds),
          });
        } catch (delErr) {
          logger.error(
            "[PayrollComputation] Failed to clear resolved payroll error logs:",
            delErr,
          );
        }
      }
      /**
       * ============================================================
       * COMPUTE PAYROLL HEADER TOTALS
       * ============================================================
       */
      const headerIdsWithErrors = new Set<number>();
      for (const errLog of errorLogsMap.values()) {
        if (errLog.payroll_header_id) {
          headerIdsWithErrors.add(errLog.payroll_header_id);
        }
      }

      const headersMap = new Map<number, PayrollHeader>();
      for (const detail of postedPayrollDetails) {
        if (detail.payrollHeader && !headersMap.has(detail.payroll_header_id)) {
          headersMap.set(detail.payroll_header_id, detail.payrollHeader);
        }
      }

      // Load all active details for affected headers in a single query to ensure 100% footing integrity
      const affectedHeaderIds = Array.from(headersMap.keys());
      const allActiveDetails =
        affectedHeaderIds.length > 0
          ? await this.payrollDetailRepository.find({
              where: {
                payroll_header_id: In(affectedHeaderIds),
                status_id: STATUS_IDS.ACTIVE,
              },
            })
          : [];

      const activeDetailsByHeader = new Map<number, PayrollDetails[]>();
      for (const d of allActiveDetails) {
        const list = activeDetailsByHeader.get(d.payroll_header_id) || [];
        list.push(d);
        activeDetailsByHeader.set(d.payroll_header_id, list);
      }

      let headersUpdated = false;

      for (const [headerId, payrollHeader] of headersMap) {
        const hasError = headerIdsWithErrors.has(headerId);

        payrollHeader.has_payroll_computation_error = hasError;

        if (!hasError && computedDetailsByHeader.has(headerId)) {
          payrollHeader.cron_computed = true;
        } else {
          payrollHeader.cron_computed = false;
        }

        const details = activeDetailsByHeader.get(headerId) || [];
        if (details.length > 0) {
          const headerTotals =
            this.payrollComputationService.computePayrollHeaderTotals(details);

          Object.assign(payrollHeader, headerTotals);
        }

        await this.payrollHeaderRepository.save(payrollHeader);
        headersUpdated = true;
      }

      // Emit SSE exactly once when headers have been processed/updated
      if (
        headersUpdated &&
        (computedCount > 0 || headerIdsWithErrors.size > 0)
      ) {
        try {
          this.sseEventEmitter.emitUpdate("staff_payroll", 0);
          this.sseEventEmitter.emitUpdate("staff_attendance", 0);
          this.sseEventEmitter.emitUpdate("billing_schedule_report", 0);
        } catch (err) {
          logger.error("SSE event failed:", err);
        }
      }

      return {
        success: true,
        message: "Payroll computation completed successfully.",
        total: computedCount,
      };
    } catch (error) {
      throw new Error(
        error instanceof Error
          ? error.message
          : "Failed to compute posted payroll details.",
      );
    } finally {
      this.isAutoPayrollComputationRunning = false;
    }
  }

  /**
   * Centralized transactional posting pipeline for Payroll Headers.
   * Shared between postPayroll and reComputePayroll to guarantee DRY adherence,
   * deadlock-safe pessimistic locking, conflict detection, 0-entry guards,
   * and sequential invoice generation.
   */
  private async executePayrollPostingPipeline(
    transactionalEntityManager: EntityManager,
    sortedPayrollIds: number[],
    userId: number,
    options?: {
      isRecompute?: boolean;
      remarks?: string;
    },
  ): Promise<PayrollHeader[]> {
    // STEP 0: PESSIMISTIC LOCK ON HEADERS (Concurrency & Race Condition guard)
    const lockedHeaders = await transactionalEntityManager.find(PayrollHeader, {
      where: { id: In(sortedPayrollIds) },
      lock: { mode: "pessimistic_write" },
    });

    // Guard: check if any header was already posted by a concurrent user/process (only if not recomputing)
    if (!options?.isRecompute) {
      const alreadyPostedHeaders = lockedHeaders.filter(
        (h) => h.status_id === STATUS_IDS.POSTED,
      );
      if (alreadyPostedHeaders.length > 0) {
        const postedIds = alreadyPostedHeaders
          .map((h) => `#${h.id}`)
          .join(", ");
        throw new BadRequestException(
          `Cannot post payroll. Payroll Header(s) [${postedIds}] are already posted by another user or process.`,
        );
      }
    }

    // STEP 1: LOAD ACTIVE DETAILS WITH RELATIONS (Optimized & DRY: loaded once for conflict check & invoice generation)
    const payrollDetails = await transactionalEntityManager.find(
      PayrollDetails,
      {
        where: {
          payroll_header_id: In(sortedPayrollIds),
          status_id: Not(STATUS_IDS.INACTIVE),
        },
        relations: ["vendor", "location"],
        order: {
          id: "ASC",
        },
      },
    );

    // Group active details by header ID
    const detailsByHeaderMap = new Map<number, PayrollDetails[]>();
    for (const id of sortedPayrollIds) {
      detailsByHeaderMap.set(id, []);
    }
    for (const detail of payrollDetails) {
      detailsByHeaderMap.get(detail.payroll_header_id)?.push(detail);
    }

    const headerBillingTypeMap = new Map<number, number | null>(
      lockedHeaders.map((h) => [h.id, h.billing_type_id ?? null]),
    );

    // STEP 2: LOCK SCHEDULE DETAILS (Guard against cross-payroll concurrency / double billing)
    const scheduleDetailIds = [
      ...new Set(
        payrollDetails
          .map((detail) => detail.schedule_detail_id)
          .filter((id): id is number => id !== undefined && id !== null),
      ),
    ].sort((a, b) => a - b);

    if (scheduleDetailIds.length > 0) {
      await transactionalEntityManager.find(ScheduleDetail, {
        where: { id: In(scheduleDetailIds) },
        lock: { mode: "pessimistic_write" },
      });
    }

    // STEP 3: CONFLICT DETECTION WITH CONFLICT INVOICE SOURCE TRACKING
    const alreadyPostedMap = new Map<
      number,
      Array<{ billingType: number; invoice: string }>
    >();

    if (scheduleDetailIds.length > 0) {
      const existingPostedDetails = await transactionalEntityManager
        .createQueryBuilder(PayrollDetails, "pd")
        .innerJoin(PayrollHeader, "ph", "ph.id = pd.payroll_header_id")
        .select("pd.id", "id")
        .addSelect("pd.schedule_detail_id", "schedule_detail_id")
        .addSelect(
          "COALESCE(pd.billing_type_id, ph.billing_type_id)",
          "billing_type_id",
        )
        .addSelect("ph.payroll_invoice", "payroll_invoice")
        .addSelect("ph.id", "conflicting_header_id")
        .where("ph.status_id = :postedStatusId", {
          postedStatusId: STATUS_IDS.POSTED,
        })
        .andWhere("pd.status_id != :inactiveStatusId", {
          inactiveStatusId: STATUS_IDS.INACTIVE,
        })
        .andWhere("pd.schedule_detail_id IN (:...scheduleDetailIds)", {
          scheduleDetailIds,
        })
        .andWhere("pd.payroll_header_id NOT IN (:...payrollIds)", {
          payrollIds: sortedPayrollIds,
        })
        .getRawMany();

      for (const d of existingPostedDetails) {
        const sId = Number(d.schedule_detail_id);
        const bType =
          d.billing_type_id != null
            ? Number(d.billing_type_id)
            : BILLING_TYPE_IDS.ALL;
        const inv = d.payroll_invoice || `Header #${d.conflicting_header_id}`;

        if (!alreadyPostedMap.has(sId)) {
          alreadyPostedMap.set(sId, []);
        }
        alreadyPostedMap.get(sId)!.push({
          billingType: bType,
          invoice: inv,
        });
      }
    }

    // Identify duplicate details considering billing_type_id (Inter-batch & Intra-batch).
    const seenInCurrentBatchMap = new Map<number, number[]>();
    const detailIdsToInactivate: number[] = [];
    const postedConflictsByHeader = new Map<number, Set<string>>();
    const batchConflictsByHeader = new Map<number, number>();

    const sortedCurrentDetails = [...payrollDetails].sort(
      (a, b) => Number(a.id) - Number(b.id),
    );

    for (const newDetail of sortedCurrentDetails) {
      const scheduleId = newDetail.schedule_detail_id;
      if (scheduleId == null) continue;

      if (newDetail.status_id === STATUS_IDS.INACTIVE) {
        continue;
      }

      const numericScheduleId = Number(scheduleId);
      const detailBillingType =
        newDetail.billing_type_id != null
          ? Number(newDetail.billing_type_id)
          : (headerBillingTypeMap.get(newDetail.payroll_header_id) ??
            BILLING_TYPE_IDS.ALL);

      // Check conflict against already-posted details
      const postedMatches = alreadyPostedMap.get(numericScheduleId) || [];
      const conflictingPosted = postedMatches.find((posted) =>
        this.isBillingTypeConflict(detailBillingType, posted.billingType),
      );

      // Check conflict against details already processed in this current batch
      const seenTypes = seenInCurrentBatchMap.get(numericScheduleId) || [];
      const hasBatchConflict = seenTypes.some((seenType) =>
        this.isBillingTypeConflict(detailBillingType, seenType),
      );

      if (conflictingPosted) {
        detailIdsToInactivate.push(Number(newDetail.id));
        if (!postedConflictsByHeader.has(newDetail.payroll_header_id)) {
          postedConflictsByHeader.set(newDetail.payroll_header_id, new Set());
        }
        postedConflictsByHeader
          .get(newDetail.payroll_header_id)!
          .add(conflictingPosted.invoice);
      } else if (hasBatchConflict) {
        detailIdsToInactivate.push(Number(newDetail.id));
        const currentCount =
          batchConflictsByHeader.get(newDetail.payroll_header_id) || 0;
        batchConflictsByHeader.set(
          newDetail.payroll_header_id,
          currentCount + 1,
        );
      } else {
        if (!seenInCurrentBatchMap.has(numericScheduleId)) {
          seenInCurrentBatchMap.set(numericScheduleId, []);
        }
        seenInCurrentBatchMap.get(numericScheduleId)!.push(detailBillingType);
      }
    }

    // STEP 4: BATCH ZERO-ENTRY VALIDATION (Comprehensive error accumulation across all headers)
    const inactivateIdSet = new Set(detailIdsToInactivate);
    interface BatchPostingError {
      payrollId: number;
      reason: "NO_ENTRIES" | "ALL_CONFLICTS_POSTED" | "ALL_CONFLICTS_BATCH";
      conflictingInvoices?: string[];
    }
    const batchErrors: BatchPostingError[] = [];

    for (const header of lockedHeaders) {
      const headerDetails = detailsByHeaderMap.get(header.id) || [];

      // Case A: 0 entries to begin with
      if (headerDetails.length === 0) {
        batchErrors.push({
          payrollId: header.id,
          reason: "NO_ENTRIES",
        });
        continue;
      }

      // Case B: Had entries, but all were invalidated by duplicate/billing conflicts
      const remainingActiveCount = headerDetails.filter(
        (d) => !inactivateIdSet.has(Number(d.id)),
      ).length;

      if (remainingActiveCount === 0) {
        const conflictingInvoices = Array.from(
          postedConflictsByHeader.get(header.id) || [],
        );
        if (conflictingInvoices.length > 0) {
          batchErrors.push({
            payrollId: header.id,
            reason: "ALL_CONFLICTS_POSTED",
            conflictingInvoices,
          });
        } else {
          batchErrors.push({
            payrollId: header.id,
            reason: "ALL_CONFLICTS_BATCH",
          });
        }
      }
    }

    // If ANY header has 0 active entries, abort cleanly with user-friendly error
    if (batchErrors.length > 0) {
      const formattedErrors = batchErrors.map((err) => {
        switch (err.reason) {
          case "NO_ENTRIES":
            return `• Payroll #${err.payrollId}: Contains no active attendance entries to post.`;
          case "ALL_CONFLICTS_POSTED":
            const invoiceList = err.conflictingInvoices?.join(", ") || "";
            return `• Payroll #${err.payrollId}: All entries conflict with already posted payroll(s) (${invoiceList}).`;
          case "ALL_CONFLICTS_BATCH":
            return `• Payroll #${err.payrollId}: All entries duplicate other records within this batch.`;
        }
      });

      const errorMessage =
        batchErrors.length === 1
          ? `Cannot post payroll: ${formattedErrors[0]}`
          : `Cannot post payroll batch. ${batchErrors.length} of ${sortedPayrollIds.length} payroll records cannot be posted: ${formattedErrors.join("\n")}\n\nNo records were posted. Please review and adjust the conflicted or empty payrolls.`;

      throw new BadRequestException(errorMessage);
    }

    // STEP 5: INACTIVATE CONFIRMED DUPLICATE DETAILS (Partial conflicts only)
    if (detailIdsToInactivate.length > 0) {
      await transactionalEntityManager.update(
        PayrollDetails,
        { id: In(detailIdsToInactivate) },
        {
          status_id: STATUS_IDS.INACTIVE,
          updated_by: userId,
        },
      );

      // Recalculate header totals for affected headers
      const affectedHeaderIds = [
        ...new Set(
          payrollDetails
            .filter((d) => detailIdsToInactivate.includes(Number(d.id)))
            .map((d) => d.payroll_header_id),
        ),
      ];

      for (const headerId of affectedHeaderIds) {
        const remainingActiveDetails = await transactionalEntityManager.find(
          PayrollDetails,
          {
            where: {
              payroll_header_id: headerId,
              status_id: STATUS_IDS.ACTIVE,
            },
          },
        );

        const updatedTotals =
          this.payrollComputationService.computePayrollHeaderTotals(
            remainingActiveDetails,
          );

        await transactionalEntityManager.update(
          PayrollHeader,
          { id: headerId },
          {
            ...updatedTotals,
            updated_by: userId,
            modified_at: new Date(),
          },
        );
      }
    }

    // STEP 6: UPDATE ASSOCIATED SCHEDULE DETAILS BILLING FLAGS (DRY)
    const headersToSync = await transactionalEntityManager.find(PayrollHeader, {
      where: { id: In(sortedPayrollIds) },
    });
    await this.syncScheduleDetailsBillingStatus(
      headersToSync,
      userId,
      transactionalEntityManager,
    );

    // STEP 7: GENERATE PAYROLL INVOICE NUMBERS BEFORE POSTING (O(1) in-memory detail lookup - NO N+1 QUERIES!)
    for (const header of lockedHeaders) {
      // Do not overwrite an existing invoice number
      if (header.payroll_invoice) {
        continue;
      }

      // Retrieve active details from memory (preloaded with vendor and location)
      const activeDetails = (detailsByHeaderMap.get(header.id) || []).filter(
        (d) => !inactivateIdSet.has(Number(d.id)),
      );

      // Guard assertion: guaranteed by Step 4, but ensures zero runtime anomalies
      if (!activeDetails.length) {
        throw new BadRequestException(
          `Cannot post Payroll #${header.id}: No active entries found to generate invoice.`,
        );
      }

      const firstDetail = activeDetails[0];
      const agencyCode = firstDetail.vendor?.service_provider_code ?? "";
      const locationAbbr = firstDetail.location?.location_abbr ?? "";

      const payrollInvoice =
        await this.commonUtilitiesService.generateTransactionNumber({
          transaction_type: "PAYROLL INVOICE NUMBER",
          vendor_id: firstDetail.vendor_id,
          location_id: firstDetail.location_id,
          access_key_id: header.access_key_id,
          format: "{abbr}{year}-{seq:6}",
          reset_per_year: true,
          currentDate: new Date(),
          abbr: `${agencyCode}${locationAbbr}`,
        });

      // Save the generated invoice number
      await transactionalEntityManager.update(
        PayrollHeader,
        { id: header.id },
        {
          payroll_invoice: payrollInvoice,
          updated_by: userId,
        },
      );
    }

    // STEP 8: UPDATE PAYROLL HEADERS TO POSTED
    const headerUpdatePayload: any = {
      status_id: STATUS_IDS.POSTED,
      cron_computed: false,
      has_payroll_computation_error: false,
      updated_by: userId,
      modified_at: new Date(),
    };

    if (options?.isRecompute) {
      headerUpdatePayload.is_reverted = false;
      if (options.remarks !== undefined) {
        headerUpdatePayload.remarks = options.remarks;
      }
    }

    await transactionalEntityManager.update(
      PayrollHeader,
      {
        id: In(sortedPayrollIds),
      },
      headerUpdatePayload,
    );

    // STEP 9: RETRIEVE UPDATED PAYROLL HEADERS WITH RELATIONS
    const updatedHeaders = await transactionalEntityManager.find(
      PayrollHeader,
      {
        where: {
          id: In(sortedPayrollIds),
        },
        relations: [
          "status",
          "createdBy",
          "updatedBy",
          "details",
          "details.staff",
          "details.vendor",
          "details.location",
          "details.warehouse",
          "details.status",
        ],
      },
    );

    return updatedHeaders;
  }

  async postPayroll(
    updatePayrollDto: UpdatePayrollHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const payrollIds = updatePayrollDto.id;

      if (!payrollIds?.length) {
        throw new BadRequestException(
          "At least one Payroll Header ID is required.",
        );
      }

      // 1. Sort IDs to prevent database deadlocks during pessimistic locking
      const sortedPayrollIds = [...new Set(payrollIds)].sort((a, b) => a - b);

      const payrollHeaders = await this.payrollHeaderRepository.find({
        where: {
          id: In(sortedPayrollIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = payrollHeaders.map((payroll) => payroll.id);

      const missingIds = sortedPayrollIds.filter(
        (payrollId) => !foundIds.includes(payrollId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Payroll Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const updatedPayrollHeaders =
        await this.payrollHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            return this.executePayrollPostingPipeline(
              transactionalEntityManager,
              sortedPayrollIds,
              userId,
            );
          },
        );

      // 10. Create audit trail.
      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Payroll Service",
          method: "",
          raw_data: JSON.stringify(
            updatedPayrollHeaders.map((p) => this.sanitizePayrollForAudit(p)),
          ),
          description: `Posted Payroll Headers: ${sortedPayrollIds.join(", ")}`,
          status_id: 1,
        },
        userId,
      );

      // 11. Map response.
      const responses = updatedPayrollHeaders.map((payroll) =>
        this.responseMapperService.mapEntityToResponse(payroll),
      );

      // 12. Create action logs.
      try {
        for (const payroll of updatedPayrollHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: payroll.id,
            action_id: ACTION_IDS.POST,
            description: "Post Payroll",
            raw_data: JSON.stringify(this.sanitizePayrollForAudit(payroll)),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for Post Payroll:", err);
      }

      // 13. Emit SSE updates.
      try {
        this.sseEventEmitter.emitUpdate("staff_attendance", 0);
        this.sseEventEmitter.emitUpdate("staff_payroll", 0);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      return responses;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to post payroll headers:", error);

      throw new Error("Failed to post payroll headers");
    }
  }

  async revertPayroll(
    updatePayrollDto: UpdatePayrollHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const payrollIds = updatePayrollDto.id;

      if (!payrollIds?.length) {
        throw new BadRequestException(
          "At least one Payroll Header ID is required.",
        );
      }

      const payrollHeaders = await this.payrollHeaderRepository.find({
        where: {
          id: In(payrollIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = payrollHeaders.map((payroll) => payroll.id);

      const missingIds = payrollIds.filter(
        (payrollId) => !foundIds.includes(payrollId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Payroll Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const updatedPayrollHeaders =
        await this.payrollHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            // ============================================================
            // PRE-REVERT VALIDATION: Check for conflicts with POSTED payrolls
            // ============================================================
            const detailsToRevert = await transactionalEntityManager.find(
              PayrollDetails,
              {
                where: {
                  payroll_header_id: In(payrollIds),
                  status_id: STATUS_IDS.ACTIVE,
                },
                select: [
                  "id",
                  "schedule_detail_id",
                  "payroll_header_id",
                  "billing_type_id",
                ],
              },
            );

            const schedIdsToRevert = [
              ...new Set(
                detailsToRevert
                  .map((d) => d.schedule_detail_id)
                  .filter((id): id is number => id != null),
              ),
            ];

            if (schedIdsToRevert.length > 0) {
              const conflictingPostedDetails = await transactionalEntityManager
                .createQueryBuilder(PayrollDetails, "pd")
                .innerJoin(PayrollHeader, "ph", "ph.id = pd.payroll_header_id")
                .select("pd.id", "id")
                .addSelect("pd.schedule_detail_id", "schedule_detail_id")
                .addSelect("ph.id", "payroll_header_id")
                .addSelect("ph.payroll_invoice", "payroll_invoice")
                .addSelect(
                  "COALESCE(pd.billing_type_id, ph.billing_type_id)",
                  "billing_type_id",
                )
                .where("ph.status_id = :postedStatusId", {
                  postedStatusId: STATUS_IDS.POSTED,
                })
                .andWhere("pd.status_id = :activeStatusId", {
                  activeStatusId: STATUS_IDS.ACTIVE,
                })
                .andWhere("pd.schedule_detail_id IN (:...schedIdsToRevert)", {
                  schedIdsToRevert,
                })
                .andWhere("pd.payroll_header_id NOT IN (:...payrollIds)", {
                  payrollIds,
                })
                .getRawMany();

              if (conflictingPostedDetails.length > 0) {
                const headerBillingTypeMap = new Map<number, number | null>(
                  payrollHeaders.map((h) => [h.id, h.billing_type_id ?? null]),
                );

                const postedDetailsBySchedId = new Map<
                  number,
                  Array<{
                    headerId: number;
                    invoice: string;
                    billingType: number;
                  }>
                >();

                for (const d of conflictingPostedDetails) {
                  const sId = Number(d.schedule_detail_id);
                  if (!postedDetailsBySchedId.has(sId)) {
                    postedDetailsBySchedId.set(sId, []);
                  }
                  postedDetailsBySchedId.get(sId)!.push({
                    headerId: Number(d.payroll_header_id),
                    invoice: d.payroll_invoice || `#${d.payroll_header_id}`,
                    billingType:
                      d.billing_type_id != null
                        ? Number(d.billing_type_id)
                        : BILLING_TYPE_IDS.ALL,
                  });
                }

                const conflictsFound = new Set<string>();

                for (const detail of detailsToRevert) {
                  const sId = Number(detail.schedule_detail_id);
                  const postedMatches = postedDetailsBySchedId.get(sId);
                  if (!postedMatches?.length) continue;

                  const revertBillingType =
                    detail.billing_type_id != null
                      ? Number(detail.billing_type_id)
                      : (headerBillingTypeMap.get(detail.payroll_header_id) ??
                        BILLING_TYPE_IDS.ALL);

                  for (const posted of postedMatches) {
                    if (
                      this.isBillingTypeConflict(
                        revertBillingType,
                        posted.billingType,
                      )
                    ) {
                      conflictsFound.add(`Payroll ${posted.invoice}`);
                    }
                  }
                }

                if (conflictsFound.size > 0) {
                  const conflictingList = Array.from(conflictsFound).join(", ");
                  throw new BadRequestException(
                    `Cannot revert payroll. Some entries are already posted in other payroll records (${conflictingList}) with an overlapping billing type. Please cancel or revert the posted payrolls first.`,
                  );
                }
              }
            }

            // Update Payroll Headers
            await transactionalEntityManager.update(
              PayrollHeader,
              {
                id: In(payrollIds),
              },
              {
                status_id: STATUS_IDS.PENDING,
                is_reverted: true,
                remarks: updatePayrollDto.remarks,
                total_billing: null,
                cron_computed: false,
                updated_by: userId,
                modified_at: new Date(),
              },
            );

            // Reset attendance status & billing flags for related schedule details (DRY)
            await this.resetScheduleDetailsBillingStatus(
              payrollHeaders,
              userId,
              transactionalEntityManager,
            );

            const updatedHeaders = await transactionalEntityManager.find(
              PayrollHeader,
              {
                where: {
                  id: In(payrollIds),
                },
                relations: ["status", "createdBy", "updatedBy"],
              },
            );

            return updatedHeaders;
          },
        );

      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Payroll Service",
          method: "",
          raw_data: JSON.stringify(
            updatedPayrollHeaders.map((p) => this.sanitizePayrollForAudit(p)),
          ),
          description: `Revert Payroll Remarks: ${updatePayrollDto.remarks}`,
          status_id: 1,
        },
        userId,
      );

      const responses = updatedPayrollHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      try {
        for (const payroll of updatedPayrollHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: payroll.id,
            action_id: ACTION_IDS.REVERT,
            description: `Revert Payroll Remarks: ${updatePayrollDto.remarks}`,
            raw_data: JSON.stringify(this.sanitizePayrollForAudit(payroll)),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for Revert Payroll:", err);
      }

      try {
        this.sseEventEmitter.emitUpdate("staff_attendance", 0);
        this.sseEventEmitter.emitUpdate("staff_payroll", 0);
      } catch (err) {
        logger.error("SSE event failed:", err);
      }

      // 5. Dynamic In-App Notifications: Notify Attendance Team (PAYROLL_REVERSAL_GRANT)
      try {
        const detailsWithSched = await this.payrollDetailRepository
          .createQueryBuilder("pd")
          .innerJoin("pd.scheduleDetail", "sd")
          .innerJoin("sd.scheduleHeader", "sh")
          .select([
            "pd.payroll_header_id AS payroll_header_id",
            "sh.id AS schedule_header_id",
            "sh.schedule_date AS schedule_date",
            "sd.location_id AS location_id",
          ])
          .where("pd.payroll_header_id IN (:...payrollIds)", { payrollIds })
          .getRawMany();

        const cleanedRemarks = updatePayrollDto.remarks?.trim() || "";

        for (const header of updatedPayrollHeaders) {
          const headerRows = detailsWithSched.filter(
            (r) => Number(r.payroll_header_id) === header.id,
          );

          const scheduleIds = Array.from(
            new Set(
              headerRows
                .map((r) => Number(r.schedule_header_id))
                .filter((id): id is number => id != null && !isNaN(id)),
            ),
          );

          const connectedAttendancesMap = new Map<
            number,
            { id: number; schedule_date?: string }
          >();
          for (const r of headerRows) {
            const sId = Number(r.schedule_header_id);
            if (sId && !connectedAttendancesMap.has(sId)) {
              connectedAttendancesMap.set(sId, {
                id: sId,
                schedule_date: r.schedule_date
                  ? String(r.schedule_date)
                  : undefined,
              });
            }
          }
          const connectedAttendancesList = Array.from(
            connectedAttendancesMap.values(),
          );

          const locationIds = Array.from(
            new Set(
              headerRows
                .map((r) => Number(r.location_id))
                .filter(
                  (id): id is number => id != null && !isNaN(id) && id > 0,
                ),
            ),
          );

          const primaryInvoice = header.payroll_invoice || `#${header.id}`;
          const payrollInvoicesStr = header.payroll_invoice || `#${header.id}`;

          this.notificationPublisher.publish({
            eventCode: NOTIFICATION_EVENTS.PAYROLL_REVERSAL_GRANT,
            creatorId: userId,
            accessKeyId: header.access_key_id,
            locationIds,
            source: {
              module: this.module_name,
              refId: header.id,
              referenceNo: primaryInvoice,
              status: {
                from: STATUS_NAMES[STATUS_IDS.POSTED],
                to: STATUS_NAMES[STATUS_IDS.PENDING],
              },
              remarks: cleanedRemarks,
            },
            destination: {
              module: "STAFF ATTENDANCE", // Route auto-resolved to "/staff-attendance" from Module Registry
              refIds: scheduleIds,
              referenceNo: primaryInvoice,
              statusId: STATUS_IDS.VALIDATED,
            },
            fallbackTitle: `Payroll Reversal Granted: Payroll ${primaryInvoice}`,
            fallbackDescription: `Payroll ${primaryInvoice} was reverted to Pending. Connected Attendance ${scheduleIds.map((id) => `#${id}`).join(", ")} reset to Validated. Remarks: ${cleanedRemarks || "No remarks provided"}`,
            fallbackActionUrl: `/staff-attendance?invoice=${primaryInvoice}`,
          });
        }
      } catch (err) {
        logger.error(
          "Failed to trigger payroll reversal grant notifications:",
          err,
        );
      }

      return responses;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to revert payroll headers:", error);

      throw new Error("Failed to revert payroll headers");
    }
  }

  async cancelPayroll(
    updatePayrollDto: UpdatePayrollHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const payrollIds = updatePayrollDto.id;

      if (!payrollIds?.length) {
        throw new BadRequestException(
          "At least one Payroll Header ID is required.",
        );
      }

      // 1. Sort IDs to prevent database deadlocks during pessimistic locking
      const sortedPayrollIds = [...new Set(payrollIds)].sort((a, b) => a - b);

      const payrollHeaders = await this.payrollHeaderRepository.find({
        where: {
          id: In(sortedPayrollIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = payrollHeaders.map((payroll) => payroll.id);

      const missingIds = sortedPayrollIds.filter(
        (payrollId) => !foundIds.includes(payrollId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Payroll Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const updatedPayrollHeaders =
        await this.payrollHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            // STEP 0: PESSIMISTIC LOCK ON HEADERS (Concurrency & Race Condition guard)
            const lockedHeaders = await transactionalEntityManager.find(
              PayrollHeader,
              {
                where: { id: In(sortedPayrollIds) },
                lock: { mode: "pessimistic_write" },
              },
            );

            // Guard: check if any header was already cancelled
            const alreadyCancelledHeaders = lockedHeaders.filter(
              (h) => h.status_id === STATUS_IDS.CANCELLED,
            );
            if (alreadyCancelledHeaders.length > 0) {
              const cancelledIds = alreadyCancelledHeaders
                .map((h) => `#${h.id}`)
                .join(", ");
              throw new BadRequestException(
                `Cannot cancel payroll. Payroll Header(s) [${cancelledIds}] are already cancelled.`,
              );
            }

            // Update Payroll Headers
            await transactionalEntityManager.update(
              PayrollHeader,
              {
                id: In(sortedPayrollIds),
              },
              {
                status_id: STATUS_IDS.CANCELLED,
                cron_computed: false,
                updated_by: userId,
                modified_at: new Date(),
              },
            );

            // Reset attendance status & specific billing flags for related schedule details (DRY)
            await this.resetScheduleDetailsBillingStatus(
              lockedHeaders,
              userId,
              transactionalEntityManager,
            );

            const updatedHeaders = await transactionalEntityManager.find(
              PayrollHeader,
              {
                where: {
                  id: In(sortedPayrollIds),
                },
                relations: ["status", "createdBy", "updatedBy"],
              },
            );

            return updatedHeaders;
          },
        );

      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Payroll Service",
          method: "",
          raw_data: JSON.stringify(
            updatedPayrollHeaders.map((p) => this.sanitizePayrollForAudit(p)),
          ),
          description: `Cancelled Payroll Remarks: ${updatePayrollDto.remarks}`,
          status_id: 1,
        },
        userId,
      );

      const responses = updatedPayrollHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      try {
        for (const payroll of updatedPayrollHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: payroll.id,
            action_id: ACTION_IDS.CANCEL,
            description: `Cancel Payroll Remarks: ${updatePayrollDto.remarks}`,
            raw_data: JSON.stringify(this.sanitizePayrollForAudit(payroll)),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for cancel Payroll:", err);
      }

      for (const response of responses) {
        try {
          this.sseEventEmitter.emitUpdate(
            "staff_attendance",
            response.id,
            response,
          );
          this.sseEventEmitter.emitUpdate(
            "staff_payroll",
            response.id,
            response,
          );
        } catch (err) {
          logger.error("SSE event failed:", err);
        }
      }

      return responses;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to cancel payroll headers:", error);

      throw new Error("Failed to cancel payroll headers");
    }
  }

  private sanitizePayrollForAudit(payroll: any): any {
    if (!payroll) return null;
    const { details, ...headerSummary } = payroll;
    return {
      ...headerSummary,
      detailsCount: Array.isArray(details) ? details.length : undefined,
    };
  }

  async findOneHistory(ref_id: number) {
    return this.actionLogsService.findPerModuleRefID(this.module_name, ref_id);
  }

  async findPayrollHeaderDetails(
    payrollHeaderId?: number,
    accessKeyId?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = { status_id: STATUS_IDS.ACTIVE };

      if (payrollHeaderId !== undefined) {
        where.payroll_header_id = payrollHeaderId;
      }

      if (accessKeyId !== undefined) {
        where.payrollHeader = {
          access_key_id: accessKeyId,
        };
      }

      if (userId && roleId) {
        const [allowedLocationIds, allowedVendorIds] = await Promise.all([
          this.commonUtilitiesService.getUserAllowedLocationIds(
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

      const payrollDetail = await this.payrollDetailRepository.find({
        where,
        relations: [
          "payrollHeader",
          "staff",
          "vendor",
          "location",
          "warehouse",
          "status",
          "createdBy",
          "updatedBy",
          "scheduleDetail",
        ],
        order: {
          id: "ASC",
        },
      });
      return this.responseMapperService.mapEntitiesToResponse(payrollDetail);
    } catch (error) {
      console.error("Error fetching payroll details:", error);
      throw new Error("Failed to fetch payroll details");
    }
  }

  async findPayrollErrorDetails(
    payrollHeaderId: number,
    accessKeyId?: number,
  ): Promise<any[]> {
    try {
      if (!payrollHeaderId) {
        throw new BadRequestException("payroll_header_id is required.");
      }
      const where: any = {
        payroll_header_id: payrollHeaderId,
      };

      if (accessKeyId !== undefined) {
        where.payrollHeader = {
          access_key_id: accessKeyId,
        };
      }

      const logs = await this.payrollLogRepository.find({
        where,
        relations: [
          "payrollHeader",
          "payrollDetail",
          "payrollDetail.staff",
          "payrollDetail.staff.position",
          "payrollDetail.warehouse",
          "payrollDetail.vendor",
          "payrollDetail.location",
        ],
        order: {
          id: "ASC",
        },
      });

      return logs.map((log) => {
        let parsedRowData = null;
        if (log.row_data) {
          try {
            parsedRowData = JSON.parse(log.row_data);
          } catch {
            parsedRowData = log.row_data;
          }
        }

        return {
          id: log.id,
          payroll_header_id: log.payroll_header_id,
          payroll_detail_id: log.payroll_detail_id,
          error_type: log.error_type,
          message: log.message,
          row_data: parsedRowData,
          created_at: log.created_at,
          staff_id:
            log.payrollDetail?.staff_id || parsedRowData?.staff_id || null,
          staff_code:
            log.payrollDetail?.staff?.staff_code ||
            parsedRowData?.staff_code ||
            "",
          staff_name: log.payrollDetail?.staff
            ? `${log.payrollDetail.staff.first_name} ${log.payrollDetail.staff.last_name}`
            : "",
          position_name:
            log.payrollDetail?.staff?.position?.position_name || "",
          warehouse_name: log.payrollDetail?.warehouse?.warehouse_name || "",
          warehouse_ifs: log.payrollDetail?.warehouse?.warehouse_ifs || "",
          vendor_name: log.payrollDetail?.vendor?.service_provider_name || "",
          schedule_date:
            log.payrollDetail?.schedule_date ||
            parsedRowData?.schedule_date ||
            null,
          // payrollDetail: log.payrollDetail,
        };
      });
    } catch (error) {
      console.error("Error fetching payroll error logs:", error);
      throw new Error("Failed to fetch payroll error logs");
    }
  }

  public async calculateNightShift(
    startTime: Date | null | undefined,
    endTime: Date | null | undefined,
    scheduleDate: Date,
  ): Promise<{
    night_shift_hrs: string;
    night_shift: number;
  }> {
    if (!startTime || !endTime) {
      return {
        night_shift_hrs: "00:00:00",
        night_shift: 0,
      };
    }

    const start = dayjs(startTime);
    let end = dayjs(endTime);

    if (!start.isValid() || !end.isValid()) {
      return {
        night_shift_hrs: "00:00:00",
        night_shift: 0,
      };
    }

    if (!end.isAfter(start)) {
      end = end.add(1, "day");
    }

    const scheduleDay = dayjs(scheduleDate).startOf("day");

    // Night shift: 10:00 PM to 6:00 AM.
    const nightStartHour = 22;
    const nightEndHour = 6;

    let totalSeconds = 0;

    // Check night-shift windows across the dates covered by the duty.
    let currentDay = start.startOf("day").subtract(1, "day");
    const lastDay = end.startOf("day");

    while (currentDay.isBefore(lastDay) || currentDay.isSame(lastDay, "day")) {
      const windowStart = currentDay
        .hour(nightStartHour)
        .minute(0)
        .second(0)
        .millisecond(0);

      const windowEnd = currentDay
        .add(1, "day")
        .hour(nightEndHour)
        .minute(0)
        .second(0)
        .millisecond(0);

      // Only count night hours belonging to the schedule date's
      // night window and the following morning.
      const nextMorning = scheduleDay.add(1, "day");

      const isRelevantWindow =
        windowStart.isSame(scheduleDay, "day") ||
        windowStart.isSame(nextMorning, "day");

      if (isRelevantWindow) {
        const overlapStart = start.isAfter(windowStart) ? start : windowStart;

        const overlapEnd = end.isBefore(windowEnd) ? end : windowEnd;

        if (overlapEnd.isAfter(overlapStart)) {
          totalSeconds += overlapEnd.diff(overlapStart, "second");
        }
      }

      currentDay = currentDay.add(1, "day");
    }

    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    return {
      night_shift_hrs: [
        String(hours).padStart(2, "0"),
        String(minutes).padStart(2, "0"),
        String(seconds).padStart(2, "0"),
      ].join(":"),

      night_shift: Number((totalSeconds / 3600).toFixed(2)),
    };
  }

  async generatePayrollReport(
    accessKeyId?: number,
    dateFrom?: string,
    dateTo?: string,
    vendorIds?: number[],
    locationIds?: number[],
    billingTypeId?: number,
  ): Promise<any> {
    try {
      const query = this.payrollDetailRepository
        .createQueryBuilder("payrollDetail")
        .innerJoin("payrollDetail.payrollHeader", "payrollHeader")
        .leftJoin("payrollDetail.staff", "staff")
        .leftJoin("payrollDetail.vendor", "vendor")
        .leftJoin("payrollDetail.warehouse", "warehouse");

      query.select([
        "payrollDetail.id",
        "payrollDetail.payroll_header_id",
        "payrollDetail.billing_type_id",
        "payrollHeader.billing_type_id",
        "payrollDetail.schedule_detail_id",
        "payrollDetail.staff_id",
        "payrollDetail.staff_code",
        "payrollDetail.vendor_id",
        "payrollDetail.location_id",
        "payrollDetail.warehouse_id",
        "payrollDetail.warehouse_ifs",
        "payrollDetail.schedule_date",
        "payrollDetail.duty_start_time",
        "payrollDetail.duty_end_time",
        "payrollDetail.planned_duty_start_time",
        "payrollDetail.planned_duty_end_time",
        "payrollDetail.just_time_in",
        "payrollDetail.just_time_out",
        "payrollDetail.overtime_in",
        "payrollDetail.overtime_out",
        "payrollDetail.just_break_in",
        "payrollDetail.just_break_out",
        "payrollDetail.actual_time_in",
        "payrollDetail.actual_time_out",
        "payrollDetail.actual_break_in",
        "payrollDetail.actual_break_out",
        "payrollDetail.working_day_id",
        "payrollDetail.status_id",
        "payrollDetail.attendance_status_id",
        "payrollDetail.regular",
        "payrollDetail.overtime",
        "payrollDetail.twh",
        "payrollDetail.break",
        "payrollDetail.regular_hours",
        "payrollDetail.overtime_hours",
        "payrollDetail.twh_hours",
        "payrollDetail.break_hours",
        "payrollDetail.shift_type",
        "payrollDetail.night_shift_hrs",
        "payrollDetail.night_shift",
        "payrollDetail.night_shift_amount",
        "payrollDetail.regular_amount",
        "payrollDetail.regular_day_amount",
        "payrollDetail.rest_day_amount",
        "payrollDetail.special_holiday_amount",
        "payrollDetail.regular_holiday_amount",
        "payrollDetail.regular_holiday_off_amount",
        "payrollDetail.rd_regular_holiday_amount",
        "payrollDetail.rd_special_holiday_amount",
        "payrollDetail.overtime_amount",
        "payrollDetail.ot_regular_amount",
        "payrollDetail.ot_rest_day_amount",
        "payrollDetail.ot_special_holiday_amount",
        "payrollDetail.ot_regular_holiday_amount",
        "payrollDetail.ot_rd_regular_holiday_amount",
        "payrollDetail.ot_rd_special_holiday_amount",
        "payrollDetail.net_amt_diser",
        "payrollDetail.salary_rate",
        "payrollDetail.salary_rate_effectivity",
        "payrollDetail.hour_rate",
        "payrollDetail.regular_day",
        "payrollDetail.special_holiday",
        "payrollDetail.regular_holiday",
        "payrollDetail.rest_day",
        "payrollDetail.total_day_work",
        "payrollDetail.ot_regular_day",
        "payrollDetail.ot_special_holiday",
        "payrollDetail.ot_regular_holiday",
        "payrollDetail.ot_rest_day",
        "payrollDetail.total_ot_day_work",
        "payrollDetail.gross_pay",
        "payrollDetail.thirteen_month_pay",
        "payrollDetail.sss_share",
        "payrollDetail.pag_ibig_share",
        "payrollDetail.phil_health_share",
        "payrollDetail.total_govt_share",
        "payrollDetail.total_payroll",
        "payrollDetail.asf",
        "payrollDetail.total_asf",
        "payrollDetail.allowance",
        "payrollDetail.total_allowance",
        "payrollDetail.vat",
        "payrollDetail.total_with_vat",
        "payrollDetail.tax",
        "payrollDetail.net_of_tax",
        "payrollDetail.cash_bond",
        "payrollDetail.total_billing",
        "payrollDetail.ec",
        "payrollDetail.trans_budget_hours",
        "staff.id",
        "staff.first_name",
        "staff.last_name",
        "staff.staff_code",
        "staff.old_dws_code",
        "staff.contact_number",
        "vendor.id",
        "vendor.service_provider_name",
        "vendor.service_provider_code",
        "vendor.vendor_code",
        "vendor.asf",
        "vendor.vat",
        "vendor.tax",
        "warehouse.id",
        "warehouse.warehouse_name",
        "warehouse.warehouse_code",
        "warehouse.warehouse_ifs",
      ]);

      query.andWhere(
        "payrollHeader.status_id = :postedStatus AND payrollDetail.status_id = :activeStatus",
        {
          postedStatus: STATUS_IDS.POSTED,
          activeStatus: STATUS_IDS.ACTIVE,
        },
      );

      if (accessKeyId) {
        query.andWhere("payrollHeader.access_key_id = :accessKeyId", {
          accessKeyId,
        });
      }

      if (dateFrom) {
        query.andWhere("DATE(payrollDetail.schedule_date) >= :dateFrom", {
          dateFrom,
        });
      }

      if (dateTo) {
        query.andWhere("DATE(payrollDetail.schedule_date) <= :dateTo", {
          dateTo,
        });
      }

      if (vendorIds?.length) {
        query.andWhere("payrollDetail.vendor_id IN (:...vendorIds)", {
          vendorIds,
        });
      }

      if (locationIds?.length) {
        query.andWhere("payrollDetail.location_id IN (:...locationIds)", {
          locationIds,
        });
      }

      if (billingTypeId !== undefined && billingTypeId !== null) {
        query.andWhere(
          "(payrollDetail.billing_type_id = :billingTypeId OR (payrollDetail.billing_type_id IS NULL AND payrollHeader.billing_type_id = :billingTypeId))",
          { billingTypeId: Number(billingTypeId) },
        );
      }

      query
        .orderBy("vendor.id", "ASC")
        .addOrderBy("payrollDetail.schedule_date", "ASC")
        .addOrderBy("warehouse.id", "ASC")
        .addOrderBy("staff.id", "ASC")
        .addOrderBy("payrollDetail.id", "ASC");

      const details = await query.getMany();

      // Budget hours from payroll_details.trans_budget_hours — deduped per warehouse+vendor+date.
      const budgetHourByGroupMap = new Map<string, number>();
      for (const d of details as any[]) {
        const vid = (d.vendor as any)?.id ?? d.vendor_id;
        const wid = (d.warehouse as any)?.id ?? d.warehouse_id;
        const _sd = d.schedule_date as unknown as string | Date;
        let dateIso = "";
        if (_sd != null) {
          if (typeof _sd === "string" && (_sd as string).length === 10)
            dateIso = _sd as string;
          else if (typeof _sd === "string")
            dateIso = (_sd as string).split("T")[0];
          else dateIso = formatDateToString(_sd as Date);
        }
        const key = `${vid}-${wid}-${dateIso}`;
        if (!budgetHourByGroupMap.has(key) && d.trans_budget_hours != null) {
          budgetHourByGroupMap.set(key, roundMoney(d.trans_budget_hours));
        }
      }

      const vendorMap = new Map<number, any>();
      const periodWarehouseMap = new Map<string, any>();

      for (const detail of details) {
        const vendorId = detail.vendor?.id ?? detail.vendor_id;

        const scheduleDate = detail.schedule_date
          ? formatDateToString(new Date(detail.schedule_date as any))
          : null;

        const warehouseId = detail.warehouse?.id ?? detail.warehouse_id;
        const staffId = detail.staff?.id ?? detail.staff_id;

        if (vendorId == null) {
          continue;
        }

        const actualHours = Number(detail.regular ?? 0);
        const overtimeHours = Number(detail.overtime ?? 0);
        const totalDays = Number(detail.total_day_work ?? 0);
        const workingDayId = Number(detail.working_day_id ?? 0);

        const periodStaffKey = `${vendorId}-${warehouseId ?? "no-warehouse"}-${staffId ?? `no-staff-${detail.id}`}`;

        if (!periodWarehouseMap.has(periodStaffKey)) {
          periodWarehouseMap.set(periodStaffKey, {
            vendor_id: vendorId,
            vendor_name: detail.vendor?.service_provider_name ?? null,
            vendor_code:
              detail.vendor?.vendor_code ||
              detail.vendor?.service_provider_code ||
              null,
            warehouse_id: warehouseId,
            warehouse_name: detail.warehouse?.warehouse_name ?? null,
            warehouse_code: detail.warehouse?.warehouse_code ?? null,
            warehouse_ifs: detail.warehouse?.warehouse_ifs ?? null,
            staff_id: staffId,
            staff_name: detail.staff
              ? `${detail.staff.first_name ?? ""} ${detail.staff.last_name ?? ""}`.trim()
              : null,
            staff_code: detail.staff_code ?? null,
            old_dws_code: detail.staff?.old_dws_code ?? null,
            contact_number: detail.staff?.contact_number ?? null,
            total_hours: 0,
            total_ot_hours: 0,
            total_number_of_days: 0,
            total_special_holiday_hours: 0,
            total_regular_holiday_hours: 0,
            total_lates: 0,
            _seenShifts: new Set<string>(),
          });
        }

        const periodStaff = periodWarehouseMap.get(periodStaffKey);

        periodStaff.total_hours += actualHours;
        periodStaff.total_ot_hours += overtimeHours;

        const periodShiftKey = `${staffId}-${scheduleDate ?? detail.schedule_detail_id ?? detail.id}`;
        if (!periodStaff._seenShifts.has(periodShiftKey)) {
          periodStaff._seenShifts.add(periodShiftKey);
          periodStaff.total_number_of_days += totalDays;
        }

        if (
          (
            [
              WORKING_DAY_IDS.SPECIAL_HOLIDAY,
              WORKING_DAY_IDS.REST_DAY_SPECIAL_HOLIDAY,
            ] as number[]
          ).includes(workingDayId)
        ) {
          periodStaff.total_special_holiday_hours += actualHours;
        }

        if (
          (
            [
              WORKING_DAY_IDS.REGULAR_HOLIDAY,
              WORKING_DAY_IDS.REST_DAY_REGULAR_HOLIDAY,
            ] as number[]
          ).includes(workingDayId)
        ) {
          periodStaff.total_regular_holiday_hours += actualHours;
        }

        if (!vendorMap.has(vendorId)) {
          vendorMap.set(vendorId, {
            vendor_id: vendorId,
            vendor_name: detail.vendor?.service_provider_name ?? null,
            vendor_code:
              detail.vendor?.vendor_code ||
              detail.vendor?.service_provider_code ||
              null,
            vendor_asf: detail.vendor?.asf ?? null,
            vendor_vat: detail.vendor?.vat ?? null,
            vendor_tax: detail.vendor?.tax ?? null,
            dates: [],
            _dateMap: new Map(),
          });
        }

        const vendorGroup = vendorMap.get(vendorId);

        if (!vendorGroup._dateMap.has(scheduleDate)) {
          vendorGroup._dateMap.set(scheduleDate, {
            schedule_date: scheduleDate,
            schedule_day: scheduleDate
              ? new Date(`${scheduleDate}T12:00:00`).toLocaleDateString(
                  "en-GB",
                  {
                    weekday: "long",
                    day: "2-digit",
                    month: "long",
                    year: "numeric",
                  },
                )
              : null,
            warehouses: [],
            _warehouseMap: new Map(),
          });
        }

        const dateGroup = vendorGroup._dateMap.get(scheduleDate);
        const warehouseKey = warehouseId ?? `no-warehouse-${scheduleDate}`;

        if (!dateGroup._warehouseMap.has(warehouseKey)) {
          dateGroup._warehouseMap.set(warehouseKey, {
            warehouse_id: warehouseId,
            warehouse_name: detail.warehouse?.warehouse_name ?? null,
            warehouse_code: detail.warehouse?.warehouse_code ?? null,
            warehouse_ifs: detail.warehouse?.warehouse_ifs ?? null,
            total_actual_hours: 0,
            total_hours: 0,
            total_number_of_days: 0,
            total_ot_hours: 0,
            total_special_holiday_hours: 0,
            total_regular_holiday_hours: 0,
            total_lates: 0,
            total_staff_count: 0,
            budget_hours: 0,
            staff: [],
            _staffMap: new Map(),
            _seenShifts: new Set<string>(),
          });
        }

        const warehouseGroup = dateGroup._warehouseMap.get(warehouseKey);
        const staffKey = staffId ?? `no-staff-${detail.id}`;

        if (!warehouseGroup._staffMap.has(staffKey)) {
          warehouseGroup._staffMap.set(staffKey, {
            staff_id: staffId,
            staff_name: detail.staff
              ? `${detail.staff.first_name ?? ""} ${detail.staff.last_name ?? ""}`.trim()
              : null,
            staff_code: detail.staff_code ?? null,
            old_dws_code: detail.staff?.old_dws_code ?? null,
            contact_number: detail.staff?.contact_number ?? null,
            details: [],
          });

          warehouseGroup.total_staff_count += 1;
        }

        const staffGroup = warehouseGroup._staffMap.get(staffKey);
        const scheduleDateIso = scheduleDate ?? "";
        const budgetHourKey = `${vendorId}-${warehouseId ?? ""}-${scheduleDateIso}`;
        const budgethours = budgetHourByGroupMap.get(budgetHourKey) ?? 0;

        warehouseGroup.total_actual_hours += actualHours;
        warehouseGroup.total_hours += actualHours;

        const whShiftKey = `${staffId}-${scheduleDate ?? detail.schedule_detail_id ?? detail.id}`;
        if (!warehouseGroup._seenShifts.has(whShiftKey)) {
          warehouseGroup._seenShifts.add(whShiftKey);
          warehouseGroup.total_number_of_days += totalDays;
        }
        warehouseGroup.total_ot_hours += overtimeHours;

        if (
          (
            [
              WORKING_DAY_IDS.SPECIAL_HOLIDAY,
              WORKING_DAY_IDS.REST_DAY_SPECIAL_HOLIDAY,
            ] as number[]
          ).includes(workingDayId)
        ) {
          warehouseGroup.total_special_holiday_hours += actualHours;
        }

        if (
          (
            [
              WORKING_DAY_IDS.REGULAR_HOLIDAY,
              WORKING_DAY_IDS.REST_DAY_REGULAR_HOLIDAY,
            ] as number[]
          ).includes(workingDayId)
        ) {
          warehouseGroup.total_regular_holiday_hours += actualHours;
        }

        warehouseGroup.budget_hours = budgethours;

        const effectiveDetailBillingTypeId =
          detail.billing_type_id ??
          (detail.payrollHeader as any)?.billing_type_id ??
          null;
        const detailBillingAbbr = effectiveDetailBillingTypeId
          ? BILLING_TYPE_ABBRS[
              effectiveDetailBillingTypeId as keyof typeof BILLING_TYPE_ABBRS
            ] || "ALL"
          : "ALL";

        staffGroup.details.push({
          id: detail.id,
          payroll_header_id: detail.payroll_header_id,
          billing_type_id: effectiveDetailBillingTypeId,
          billing_type_abbr: detailBillingAbbr,
          schedule_detail_id: detail.schedule_detail_id,
          schedule_date: detail.schedule_date,

          duty_start_time: detail.duty_start_time,
          duty_end_time: detail.duty_end_time,
          planned_duty_start_time: detail.planned_duty_start_time,
          planned_duty_end_time: detail.planned_duty_end_time,

          just_time_in: detail.just_time_in,
          just_time_out: detail.just_time_out,
          overtime_in: detail.overtime_in,
          overtime_out: detail.overtime_out,
          just_break_in: detail.just_break_in,
          just_break_out: detail.just_break_out,

          actual_time_in: detail.actual_time_in,
          actual_time_out: detail.actual_time_out,
          actual_break_in: detail.actual_break_in,
          actual_break_out: detail.actual_break_out,

          working_day_id: detail.working_day_id,
          status_id: detail.status_id,
          attendance_status_id: detail.attendance_status_id,

          regular: roundMoney(detail.regular),
          overtime: roundMoney(detail.overtime),
          twh: roundMoney(detail.twh),
          break: roundMoney(detail.break),

          regular_hours: detail.regular_hours ?? null,
          overtime_hours: detail.overtime_hours ?? null,
          twh_hours: detail.twh_hours ?? null,
          break_hours: detail.break_hours ?? null,

          shift_type: detail.shift_type,
          night_shift_hrs: detail.night_shift_hrs ?? null,
          night_shift: roundMoney(detail.night_shift),
          night_shift_amount: roundMoney(detail.night_shift_amount),

          regular_amount: roundMoney(detail.regular_amount),
          regular_day_amount: roundMoney(detail.regular_day_amount),
          rest_day_amount: roundMoney(detail.rest_day_amount),
          special_holiday_amount: roundMoney(detail.special_holiday_amount),
          regular_holiday_amount: roundMoney(detail.regular_holiday_amount),
          regular_holiday_off_amount: roundMoney(
            detail.regular_holiday_off_amount,
          ),
          rd_regular_holiday_amount: roundMoney(
            detail.rd_regular_holiday_amount,
          ),
          rd_special_holiday_amount: roundMoney(
            detail.rd_special_holiday_amount,
          ),
          net_amt_diser: roundMoney(detail.net_amt_diser),

          overtime_amount: roundMoney(detail.overtime_amount),
          ot_regular_amount: roundMoney(detail.ot_regular_amount),
          ot_rest_day_amount: roundMoney(detail.ot_rest_day_amount),
          ot_special_holiday_amount: roundMoney(
            detail.ot_special_holiday_amount,
          ),
          ot_regular_holiday_amount: roundMoney(
            detail.ot_regular_holiday_amount,
          ),
          ot_rd_regular_holiday_amount: roundMoney(
            detail.ot_rd_regular_holiday_amount,
          ),
          ot_rd_special_holiday_amount: roundMoney(
            detail.ot_rd_special_holiday_amount,
          ),

          salary_rate_effectivity: detail.salary_rate_effectivity,
          salary_rate: roundMoney(detail.salary_rate),
          hour_rate: roundMoney(detail.hour_rate),

          regular_day: roundMoney(detail.regular_day),
          special_holiday: roundMoney(detail.special_holiday),
          regular_holiday: roundMoney(detail.regular_holiday),
          rest_day: roundMoney(detail.rest_day),
          total_day_work: roundMoney(detail.total_day_work),

          ot_regular_day: roundMoney(detail.ot_regular_day),
          ot_special_holiday: roundMoney(detail.ot_special_holiday),
          ot_regular_holiday: roundMoney(detail.ot_regular_holiday),
          ot_rest_day: roundMoney(detail.ot_rest_day),
          total_ot_day_work: roundMoney(detail.total_ot_day_work),

          gross_pay: roundMoney(detail.gross_pay),
          thirteen_month_pay: roundMoney(detail.thirteen_month_pay),
          sss_share: roundMoney(detail.sss_share),
          pag_ibig_share: roundMoney(detail.pag_ibig_share),
          phil_health_share: roundMoney(detail.phil_health_share),
          total_govt_share: roundMoney(detail.total_govt_share),
          total_payroll: roundMoney(detail.total_payroll),

          ec_er: roundMoney(detail.ec),

          asf: roundMoney(detail.asf),
          total_asf: roundMoney(detail.total_asf),
          allowance: roundMoney(detail.allowance),
          total_allowance: roundMoney(detail.total_allowance),
          vat: roundMoney(detail.vat),
          total_with_vat: roundMoney(detail.total_with_vat),
          tax: roundMoney(detail.tax),
          net_of_tax: roundMoney(detail.net_of_tax),
          cash_bond: roundMoney(detail.cash_bond),
          total_billing: roundMoney(detail.total_billing),
        });
      }

      for (const periodStaff of periodWarehouseMap.values()) {
        periodStaff.total_hours = roundMoney(periodStaff.total_hours);
        periodStaff.total_ot_hours = roundMoney(periodStaff.total_ot_hours);
        periodStaff.total_number_of_days = roundMoney(
          periodStaff.total_number_of_days,
        );
        periodStaff.total_special_holiday_hours = roundMoney(
          periodStaff.total_special_holiday_hours,
        );
        periodStaff.total_regular_holiday_hours = roundMoney(
          periodStaff.total_regular_holiday_hours,
        );
        periodStaff.total_lates = roundMoney(
          Math.max(
            0,
            8 * periodStaff.total_number_of_days - periodStaff.total_hours,
          ),
        );
        delete periodStaff._seenShifts;
      }

      const periodTotals = Array.from(periodWarehouseMap.values());

      const vendors = Array.from(vendorMap.values()).map((vendorGroup) => {
        const dates = Array.from(vendorGroup._dateMap.values()).map(
          (dateGroup: any) => {
            const warehouses = Array.from(dateGroup._warehouseMap.values()).map(
              (warehouseGroup: any) => {
                warehouseGroup.staff = Array.from(
                  warehouseGroup._staffMap.values(),
                );

                warehouseGroup.total_actual_hours = roundMoney(
                  warehouseGroup.total_actual_hours,
                );
                warehouseGroup.total_hours = roundMoney(
                  warehouseGroup.total_hours,
                );
                warehouseGroup.total_number_of_days = roundMoney(
                  warehouseGroup.total_number_of_days,
                );
                warehouseGroup.total_ot_hours = roundMoney(
                  warehouseGroup.total_ot_hours,
                );
                warehouseGroup.total_special_holiday_hours = roundMoney(
                  warehouseGroup.total_special_holiday_hours,
                );
                warehouseGroup.total_regular_holiday_hours = roundMoney(
                  warehouseGroup.total_regular_holiday_hours,
                );
                warehouseGroup.total_lates = roundMoney(
                  Math.max(
                    0,
                    8 * warehouseGroup.total_number_of_days -
                      warehouseGroup.total_hours,
                  ),
                );
                warehouseGroup.budget_hours = roundMoney(
                  warehouseGroup.budget_hours,
                );

                delete warehouseGroup._staffMap;
                delete warehouseGroup._seenShifts;

                return warehouseGroup;
              },
            );

            dateGroup.warehouses = warehouses;
            delete dateGroup._warehouseMap;

            return dateGroup;
          },
        );

        vendorGroup.dates = dates;
        delete vendorGroup._dateMap;

        return vendorGroup;
      });

      const resolvedBillingTypeId = billingTypeId
        ? Number(billingTypeId)
        : BILLING_TYPE_IDS.ALL;
      const resolvedBillingAbbr =
        BILLING_TYPE_ABBRS[
          resolvedBillingTypeId as keyof typeof BILLING_TYPE_ABBRS
        ] || "ALL";

      return {
        billing_type_id: resolvedBillingTypeId,
        billing_type_abbr: resolvedBillingAbbr,
        date_from: dateFrom ?? null,
        date_to: dateTo ?? null,
        vendors,
        period_totals: periodTotals,
        total_details: details.length,
      };
    } catch (error) {
      throw error;
    }
  }

  // Inside StaffPayrollService:

  async exportPayrollReportToExcel(
    accessKeyId?: number,
    dateFrom?: string,
    dateTo?: string,
    vendorIds?: number[],
    locationIds?: number[],
    billingTypeId?: number,
  ): Promise<ExcelJS.Workbook> {
    const reportData = await this.generatePayrollReport(
      accessKeyId,
      dateFrom,
      dateTo,
      vendorIds,
      locationIds,
      billingTypeId,
    );

    const workbook = new ExcelJS.Workbook();
    workbook.creator = "SWP Payroll System";
    workbook.created = new Date();

    const vendors = reportData?.vendors || [];
    if (vendors.length === 0) {
      const ws = workbook.addWorksheet("No Data");
      ws.addRow(["No payroll data found for the selected criteria."]);
      return workbook;
    }

    // 1. Collect and sort all distinct dates across vendors
    const dateMap = new Map<string, string>();
    vendors.forEach((v: any) => {
      v.dates?.forEach((d: any) => {
        if (d.schedule_date) {
          dateMap.set(
            d.schedule_date,
            d.schedule_day ||
              dayjs(d.schedule_date).format("dddd").toUpperCase(),
          );
        }
      });
    });

    const allDateKeys = Array.from(dateMap.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, day]) => ({ date, day }));

    // 2. Iterate each vendor and build a sheet per warehouse
    vendors.forEach((vendor: any) => {
      const warehouseMap = new Map<number, any>();

      vendor.dates?.forEach((d: any) => {
        d.warehouses?.forEach((wh: any) => {
          if (!warehouseMap.has(wh.warehouse_id)) {
            warehouseMap.set(wh.warehouse_id, {
              warehouse_id: wh.warehouse_id,
              warehouse_name: wh.warehouse_name,
              warehouse_code: wh.warehouse_code,
              warehouse_ifs: wh.warehouse_ifs,
              staff: [],
              dailySummaries: new Map<string, any>(),
            });
          }
          const targetWh = warehouseMap.get(wh.warehouse_id);

          if (!targetWh.dailySummaries.has(d.schedule_date)) {
            targetWh.dailySummaries.set(d.schedule_date, {
              total_actual_hours: wh.total_actual_hours ?? d.total_actual_hours,
              total_staff_count: wh.total_staff_count ?? d.total_staff_count,
              total_budget_hours: wh.total_budget_hours ?? d.total_budget_hours,
            });
          }

          wh.staff?.forEach((st: any) => {
            let existingStaff = targetWh.staff.find(
              (s: any) => s.staff_id === st.staff_id,
            );
            if (!existingStaff) {
              existingStaff = {
                staff_id: st.staff_id,
                staff_name: st.staff_name,
                staff_code: st.staff_code,
                old_dws_code: st.old_dws_code,
                contact_number: st.contact_number,
                details: [],
              };
              targetWh.staff.push(existingStaff);
            }
            if (st.details) {
              existingStaff.details.push(...st.details);
            }
          });
        });
      });

      // 3. Render worksheets
      warehouseMap.forEach((warehouse: any) => {
        const cleanSheetName = (
          warehouse.warehouse_code || `Store_${warehouse.warehouse_id}`
        )
          .substring(0, 31)
          .replace(/[\\/?*[\]]/g, "");

        const ws = workbook.addWorksheet(cleanSheetName, {
          views: [{ showGridLines: true }],
        });

        const staffList: any[] = warehouse.staff || [];
        const numStaffCols = Math.max(staffList.length, 4);
        const totalCols = 2 + numStaffCols + 3;
        const cTotHours = 2 + numStaffCols; // 0-based col index + 1 for ExcelJS (1-based: cTotHours + 1)
        const cBudget = cTotHours + 1;
        const cTotStaff = cBudget + 1;

        // Helper function to set styled cells
        const setCell = (
          r: number,
          c: number,
          value: any,
          font?: Partial<ExcelJS.Font>,
          alignment?: Partial<ExcelJS.Alignment>,
          fill?: ExcelJS.FillPattern,
          border: boolean = true,
        ) => {
          const cell = ws.getCell(r, c);
          cell.value = value;
          if (font) cell.font = font;
          if (alignment) cell.alignment = alignment;
          if (fill) cell.fill = fill;
          if (border) cell.border = borderThin;
        };

        // --- ROW 1: TITLE ---
        ws.mergeCells(1, 5, 1, 7);
        setCell(
          1,
          5,
          "SWP PAYROLL REPORT",
          { name: "Arial", size: 14, bold: true },
          { horizontal: "center", vertical: "middle" },
          undefined,
          false,
        );

        // --- ROWS 3-5: METADATA 1 ---
        const fromStr = `FROM : ${dayjs(dateFrom).format("MMMM DD, YYYY").toUpperCase()}`;
        const toStr = `TO: ${dayjs(dateTo).format("MMMM DD, YYYY").toUpperCase()}`;

        setCell(
          3,
          1,
          "PERIOD COVERED:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          3,
          2,
          fromStr,
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          3,
          3,
          toStr,
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );

        setCell(
          4,
          1,
          "AGENCY & CODE:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          4,
          2,
          String(vendor.vendor_code || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          4,
          3,
          String(vendor.vendor_name || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );

        setCell(
          5,
          1,
          "SHIP TO & CODE:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          5,
          2,
          String(warehouse.warehouse_code || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          5,
          3,
          String(warehouse.warehouse_name || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );

        // --- ROWS 7-9: TABLE 1 HEADERS ---
        const rH1 = 7;
        const rH2 = 8;
        const rH3 = 9;

        setCell(
          rH1,
          2,
          "EMPLOYEE NAME:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(
          rH2,
          2,
          "ID NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(
          rH3,
          2,
          "DWS NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );

        setCell(rH1, 1, "", undefined, undefined, S_CYAN_FILL);
        setCell(rH2, 1, "", undefined, undefined, S_CYAN_FILL);
        setCell(rH3, 1, "", undefined, undefined, S_CYAN_FILL);

        for (let i = 0; i < numStaffCols; i++) {
          const col = 3 + i;
          const st = staffList[i];
          setCell(
            rH1,
            col,
            st ? st.staff_name : `DISER ${i + 1}`,
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rH2,
            col,
            st ? st.old_dws_code : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rH3,
            col,
            st ? st.contact_number || "--" : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
        }

        setCell(
          rH1,
          cTotHours + 1,
          "TOTAL ACTUAL STAFFING",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(
          rH2,
          cTotHours + 1,
          "HOURS",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(rH3, cTotHours + 1, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rH1, cTotHours + 1, rH2, cTotHours + 1);

        setCell(
          rH1,
          cBudget + 1,
          "BUDGET TOTAL STAFFING",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(
          rH2,
          cBudget + 1,
          "HOURS",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(rH3, cBudget + 1, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rH1, cBudget + 1, rH2, cBudget + 1);

        setCell(
          rH1,
          cTotStaff + 1,
          "TOTAL",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(rH2, cTotStaff + 1, "", undefined, undefined, S_CYAN_FILL);
        setCell(rH3, cTotStaff + 1, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rH1, cTotStaff + 1, rH3, cTotStaff + 1);

        // --- TABLE 1: SCHEDULE ROWS ---
        let curRow = 10;
        allDateKeys.forEach((dKey, dIdx) => {
          setCell(
            curRow,
            1,
            dIdx + 1,
            { name: "Arial", size: 8 },
            { horizontal: "center", vertical: "middle" },
          );
          setCell(
            curRow,
            2,
            dKey.day,
            { name: "Arial", size: 8 },
            { horizontal: "left", vertical: "middle" },
          );

          for (let i = 0; i < numStaffCols; i++) {
            const col = 3 + i;
            const st = staffList[i];
            const det = st?.details?.find(
              (item: any) => item.schedule_date === dKey.date,
            );

            if (det && det.duty_start_time && det.duty_end_time) {
              const tIn = dayjs(det.duty_start_time).format("h:mm A");
              const tOut = dayjs(det.duty_end_time).format("h:mm A");
              setCell(
                curRow,
                col,
                `${tIn}\n${tOut}`,
                { name: "Arial", size: 8 },
                { horizontal: "center", vertical: "middle", wrapText: true },
              );
            } else {
              setCell(
                curRow,
                col,
                "OFF",
                {
                  name: "Arial",
                  size: 8,
                  bold: true,
                  color: { argb: "FFFFFFFF" },
                },
                { horizontal: "center", vertical: "middle" },
                S_OFF_FILL,
              );
            }
          }

          const dateSummary = warehouse.dailySummaries?.get(dKey.date);
          const actualHours =
            dateSummary?.total_actual_hours !== undefined
              ? fmtHours(dateSummary.total_actual_hours)
              : "-";
          const staffCount =
            dateSummary?.total_staff_count !== undefined
              ? dateSummary.total_staff_count
              : 0;
          const budgetHours =
            dateSummary?.total_budget_hours !== undefined
              ? dateSummary.total_budget_hours
              : 0;

          setCell(
            curRow,
            cTotHours + 1,
            actualHours,
            { name: "Arial", size: 8 },
            { horizontal: "right", vertical: "middle" },
          );
          setCell(
            curRow,
            cBudget + 1,
            budgetHours,
            { name: "Arial", size: 8 },
            { horizontal: "right", vertical: "middle" },
          );
          setCell(
            curRow,
            cTotStaff + 1,
            staffCount,
            { name: "Arial", size: 8 },
            { horizontal: "center", vertical: "middle" },
          );

          curRow++;
        });

        // 3 Blank bordered rows
        for (let k = 0; k < 3; k++) {
          for (let c = 1; c <= totalCols; c++) {
            setCell(curRow, c, "", undefined, undefined, undefined, true);
          }
          curRow++;
        }
        curRow += 2; // Spacing

        // --- SECTION 2: METADATA 2 ---
        setCell(
          curRow,
          1,
          "PERIOD COVERED:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          2,
          fromStr,
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          3,
          toStr,
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        curRow++;

        setCell(
          curRow,
          1,
          "AGENCY & CODE:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          2,
          String(vendor.vendor_code || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          3,
          String(vendor.vendor_name || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        curRow++;

        setCell(
          curRow,
          1,
          "SHIP TO & CODE:",
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          2,
          String(warehouse.warehouse_code || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        setCell(
          curRow,
          3,
          String(warehouse.warehouse_name || ""),
          { name: "Arial", size: 9, bold: true },
          { vertical: "middle" },
          undefined,
          false,
        );
        curRow += 2;

        // --- TABLE 2: WORKING HOURS HEADERS ---
        const rT2_1 = curRow;
        const rT2_2 = curRow + 1;
        const rT2_3 = curRow + 2;

        setCell(
          rT2_1,
          1,
          "DISER NAME:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT2_1, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT2_1, 1, rT2_1, 2);

        setCell(
          rT2_2,
          1,
          "ID NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT2_2, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT2_2, 1, rT2_2, 2);

        setCell(
          rT2_3,
          1,
          "DWS NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT2_3, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT2_3, 1, rT2_3, 2);

        for (let i = 0; i < numStaffCols; i++) {
          const col = 3 + i;
          const st = staffList[i];
          setCell(
            rT2_1,
            col,
            st ? st.staff_name : `DISER ${i + 1}`,
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rT2_2,
            col,
            st ? st.old_dws_code : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rT2_3,
            col,
            st ? st.contact_number || "--" : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
        }

        setCell(
          rT2_1,
          cTotHours + 1,
          "TOTAL ACTUAL STAFFING",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(
          rT2_2,
          cTotHours + 1,
          "HOURS",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle", wrapText: true },
          S_CYAN_FILL,
        );
        setCell(rT2_3, cTotHours + 1, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT2_1, cTotHours + 1, rT2_3, cTotHours + 1);

        curRow += 3;

        // Table 2 Days
        allDateKeys.forEach((dKey, dIdx) => {
          setCell(
            curRow,
            1,
            dIdx + 1,
            { name: "Arial", size: 8 },
            { horizontal: "center", vertical: "middle" },
          );
          setCell(
            curRow,
            2,
            dKey.day,
            { name: "Arial", size: 8 },
            { horizontal: "left", vertical: "middle" },
          );

          let dayTot = 0;
          for (let i = 0; i < numStaffCols; i++) {
            const col = 3 + i;
            const st = staffList[i];
            const det = st?.details?.find(
              (item: any) => item.schedule_date === dKey.date,
            );
            const hrs = parseNum(det?.regular);

            if (hrs > 0) {
              setCell(
                curRow,
                col,
                hrs.toFixed(2),
                { name: "Arial", size: 8 },
                { horizontal: "center", vertical: "middle" },
              );
              dayTot += hrs;
            } else {
              setCell(
                curRow,
                col,
                "OFF",
                {
                  name: "Arial",
                  size: 8,
                  bold: true,
                  color: { argb: "FFFFFFFF" },
                },
                { horizontal: "center", vertical: "middle" },
                S_OFF_FILL,
              );
            }
          }

          setCell(
            curRow,
            cTotHours + 1,
            fmtHours(dayTot),
            { name: "Arial", size: 8 },
            { horizontal: "right", vertical: "middle" },
          );
          curRow++;
        });

        // 3 Blank rows
        for (let k = 0; k < 3; k++) {
          for (let c = 1; c <= cTotHours + 1; c++) {
            setCell(curRow, c, "", undefined, undefined, undefined, true);
          }
          curRow++;
        }
        curRow++;

        // Table 2 Summaries
        const summaryRows = [
          { label: "TOTAL HOURS", field: "regular", fmt: fmtHours },
          {
            label: "NUMBER OF DAYS",
            field: "total_day_work",
            fmt: (val: any) =>
              parseNum(val) === 0 ? "" : String(Math.round(parseNum(val))),
          },
          {
            label: "TOTAL OT HOURS",
            field: "overtime",
            fmt: fmtHours,
            green: true,
          },
          {
            label: "TOTAL SPH HOURS",
            field: "special_holiday",
            fmt: fmtHours,
            green: true,
          },
          {
            label: "TOTAL RH HOURS",
            field: "regular_holiday",
            fmt: fmtHours,
            green: true,
          },
          { label: "TOTAL LATES", field: "break", fmt: fmtHours },
        ];

        summaryRows.forEach((s) => {
          setCell(
            curRow,
            1,
            s.label,
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle" },
            s.green ? S_GREEN_FILL : undefined,
          );
          setCell(
            curRow,
            2,
            "",
            undefined,
            undefined,
            s.green ? S_GREEN_FILL : undefined,
          );
          ws.mergeCells(curRow, 1, curRow, 2);

          let rowSum = 0;
          for (let i = 0; i < numStaffCols; i++) {
            const col = 3 + i;
            const st = staffList[i];
            const sum =
              st?.details?.reduce(
                (acc: number, item: any) => acc + parseNum(item[s.field]),
                0,
              ) || 0;
            const formattedVal =
              sum > 0
                ? s.field === "total_day_work"
                  ? String(Math.round(sum))
                  : sum.toFixed(2)
                : "";
            setCell(
              curRow,
              col,
              formattedVal,
              { name: "Arial", size: 8 },
              { horizontal: "right", vertical: "middle" },
            );
            rowSum += sum;
          }

          setCell(
            curRow,
            cTotHours + 1,
            s.fmt(rowSum),
            { name: "Arial", size: 8, bold: true },
            { horizontal: "right", vertical: "middle" },
          );
          curRow++;
        });
        curRow++;

        // --- TABLE 3: RATES & BILLING CALCULATION ---
        const rT3_1 = curRow;
        const rT3_2 = curRow + 1;
        const rT3_3 = curRow + 2;

        setCell(
          rT3_1,
          1,
          "DISER NAME:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT3_1, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT3_1, 1, rT3_1, 2);

        setCell(
          rT3_2,
          1,
          "ID NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT3_2, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT3_2, 1, rT3_2, 2);

        setCell(
          rT3_3,
          1,
          "DWS NO:",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT3_3, 2, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT3_3, 1, rT3_3, 2);

        for (let i = 0; i < numStaffCols; i++) {
          const col = 3 + i;
          const st = staffList[i];
          setCell(
            rT3_1,
            col,
            st ? st.staff_name : `DISER ${i + 1}`,
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rT3_2,
            col,
            st ? st.old_dws_code : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
          setCell(
            rT3_3,
            col,
            st ? st.contact_number || "--" : "",
            { name: "Arial", size: 8.5, bold: true },
            { horizontal: "center", vertical: "middle", wrapText: true },
            S_CYAN_FILL,
          );
        }

        setCell(
          rT3_1,
          cTotHours + 1,
          "TOTAL",
          { name: "Arial", size: 8.5, bold: true },
          { horizontal: "center", vertical: "middle" },
          S_CYAN_FILL,
        );
        setCell(rT3_2, cTotHours + 1, "", undefined, undefined, S_CYAN_FILL);
        setCell(rT3_3, cTotHours + 1, "", undefined, undefined, S_CYAN_FILL);
        ws.mergeCells(rT3_1, cTotHours + 1, rT3_3, cTotHours + 1);

        curRow += 3;

        // Rate Rows
        const staffSalaryRates: number[] = staffList.map((st: any) => {
          const found = st.details?.find(
            (d: any) => parseNum(d.salary_rate) > 0,
          );
          return parseNum(
            found ? found.salary_rate : st.details?.[0]?.salary_rate,
          );
        });

        const staffHourRates: number[] = staffList.map((st: any) => {
          const found = st.details?.find((d: any) => parseNum(d.hour_rate) > 0);
          return parseNum(found ? found.hour_rate : st.details?.[0]?.hour_rate);
        });

        const nonZeroSalaryRates = staffSalaryRates.filter((r) => r > 0);
        const nonZeroHourRates = staffHourRates.filter((r) => r > 0);

        const allSalarySame =
          nonZeroSalaryRates.length > 0 &&
          nonZeroSalaryRates.every((r) => r === nonZeroSalaryRates[0]);
        const allHourSame =
          nonZeroHourRates.length > 0 &&
          nonZeroHourRates.every((r) => r === nonZeroHourRates[0]);

        // Daily Rate
        setCell(
          curRow,
          1,
          "DAILY RATE",
          { name: "Arial", size: 8, bold: true },
          { vertical: "middle" },
        );
        setCell(curRow, 2, "", undefined, undefined);
        ws.mergeCells(curRow, 1, curRow, 2);

        for (let i = 0; i < numStaffCols; i++) {
          const col = 3 + i;
          const val = allSalarySame
            ? i === 0
              ? fmtMoney(nonZeroSalaryRates[0])
              : ""
            : staffSalaryRates[i]
              ? fmtMoney(staffSalaryRates[i])
              : "-";
          setCell(
            curRow,
            col,
            val,
            { name: "Arial", size: 8 },
            { horizontal: "right", vertical: "middle" },
          );
        }
        setCell(
          curRow,
          cTotHours + 1,
          "",
          { name: "Arial", size: 8 },
          { horizontal: "right", vertical: "middle" },
        );
        curRow++;

        // Hourly Rate
        setCell(
          curRow,
          1,
          "HOURLY RATE",
          { name: "Arial", size: 8, bold: true },
          { vertical: "middle" },
        );
        setCell(curRow, 2, "", undefined, undefined);
        ws.mergeCells(curRow, 1, curRow, 2);

        for (let i = 0; i < numStaffCols; i++) {
          const col = 3 + i;
          const val = allHourSame
            ? i === 0
              ? fmtMoney(nonZeroHourRates[0])
              : ""
            : staffHourRates[i]
              ? fmtMoney(staffHourRates[i])
              : "-";
          setCell(
            curRow,
            col,
            val,
            { name: "Arial", size: 8 },
            { horizontal: "right", vertical: "middle" },
          );
        }
        setCell(
          curRow,
          cTotHours + 1,
          "",
          { name: "Arial", size: 8 },
          { horizontal: "right", vertical: "middle" },
        );
        curRow++;

        // Billing Breakdown Rows
        const billingRows = [
          { label: "BASIC RATE", field: "regular_amount" },
          { label: "13th MONTH", field: "thirteen_month_pay" },
          { label: "NET AMT-DISER", field: "gross_pay", green: true },
          { label: "SSS-EC", field: "sss_share" },
          { label: "EC-ER", field: "ec_share" },
          { label: "PHIC", field: "phil_health_share" },
          { label: "PAG-IBIG-ER", field: "pag_ibig_share" },
          { label: "TOTAL GOVT CONTRI", field: "total_govt_share" },
          { label: "TOTAL W/ GOVT CONTRI", field: "total_payroll" },
          { label: "ASF", field: "asf" },
          { label: "TOTAL W/ ASF", field: "total_asf" },
          { label: "VAT", field: "vat" },
          { label: "TOTAL W/ VAT", field: "total_with_vat" },
          { label: "TAX", field: "tax" },
          { label: "NET OF TAX", field: "net_of_tax" },
          { label: "CASH BOND", field: "cash_bond" },
          { label: "TOTAL BILLING", field: "total_billing", yellow: true },
        ];

        billingRows.forEach((item) => {
          const fill = item.yellow
            ? S_YELLOW_FILL
            : item.green
              ? S_GREEN_FILL
              : undefined;
          setCell(
            curRow,
            1,
            item.label,
            { name: "Arial", size: 8.5, bold: true },
            { vertical: "middle" },
            fill,
          );
          setCell(curRow, 2, "", undefined, undefined, fill);
          ws.mergeCells(curRow, 1, curRow, 2);

          let rowSum = 0;
          for (let i = 0; i < numStaffCols; i++) {
            const col = 3 + i;
            const st = staffList[i];
            if (!st) {
              setCell(
                curRow,
                col,
                "-",
                { name: "Arial", size: 8 },
                { horizontal: "right", vertical: "middle" },
                fill,
              );
              continue;
            }
            const sum =
              st.details?.reduce(
                (acc: number, d: any) => acc + parseNum(d[item.field]),
                0,
              ) || 0;
            setCell(
              curRow,
              col,
              fmtMoney(sum),
              { name: "Arial", size: 8 },
              { horizontal: "right", vertical: "middle" },
              fill,
            );
            rowSum += sum;
          }

          setCell(
            curRow,
            cTotHours + 1,
            fmtMoney(rowSum),
            { name: "Arial", size: 8, bold: true },
            { horizontal: "right", vertical: "middle" },
            fill,
          );
          curRow++;
        });

        // Bottom Note
        curRow++;
        setCell(
          curRow,
          1,
          "** THIS IS A SYSTEM GENERATED REPORT **",
          { name: "Arial", size: 8.5, bold: true, color: { argb: "FFFF0000" } },
          { vertical: "middle" },
          undefined,
          false,
        );

        // Column widths
        ws.columns = [
          { width: 6 },
          { width: 18 },
          ...Array(numStaffCols).fill({ width: 22 }),
          { width: 24 },
          { width: 24 },
          { width: 14 },
        ];
      });
    });

    return workbook;
  }
}
