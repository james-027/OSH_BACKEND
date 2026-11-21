import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  Repository,
  DataSource,
  In,
  Not,
  EntityManager,
  LessThanOrEqual,
  MoreThanOrEqual,
  Between,
} from "typeorm";
import { UsersService } from "../../users/services/users.service";
import { UserAuditTrailCreateService } from "../../users/services/user-audit-trail-create.service";

import { ScheduleDetail } from "src/entities/ScheduleDetails";
import { ScheduleHeader } from "src/entities/ScheduleHeader";
import { Staff } from "src/entities/Staff";
import { StaffWarehouse } from "src/entities/StaffWarehouse";
import { CreateScheduleHeaderDto } from "src/modules/staff-attendance/dto/CreateStaffSchedulingDto";
import { UpdateScheduleHeaderDto } from "src/modules/staff-attendance/dto/UpdateStaffSchedulingDto";
import { BulkAttendanceStatusDto } from "../dto/BulkAttendanceStatusDto";
import { ResponseMapperService } from "../../../services/response-mapper.service";
import { SSEEventEmitterHelper } from "../../sse/services/sse-event-emitter.helper";
import { NotificationPublisherService } from "src/modules/notifications/services/notification-publisher.service";
import logger from "../../../config/logger";
import {
  STATUS_IDS,
  ACTION_IDS,
  WORKING_DAY_IDS,
  STATUS_NAMES,
  NOTIFICATION_EVENTS,
} from "src/constants/customConstants";
import { ActionLogsService } from "src/modules/actions/services/action-logs.service";
import { Warehouse } from "src/entities/Warehouse";
import { ScheduleHeaderHistory } from "src/entities/ScheduleHeaderHistory";
import * as XLSX from "xlsx";
import { TimeKeepingConfig } from "src/entities/TimeKeepingConfig";
import { ActualLogsDetail } from "src/entities/ActualLogsDetail";
import { PayrollDetails } from "src/entities/PayrollDetails";
import { Location } from "src/entities/Location";
import { CommonUtilitiesService } from "../../../services/common-utilities.service";

const dayjs = require("dayjs");
const utc = require("dayjs/plugin/utc");
const customParseFormat = require("dayjs/plugin/customParseFormat");

dayjs.extend(utc);
dayjs.extend(customParseFormat);

@Injectable()
export class StaffAttendanceService {
  constructor(
    @InjectRepository(ScheduleDetail)
    private scheduleDetailRepository: Repository<ScheduleDetail>,
    @InjectRepository(ScheduleHeader)
    private scheduleHeaderRepository: Repository<ScheduleHeader>,
    @InjectRepository(Warehouse)
    private warehouseRepository: Repository<Warehouse>,
    @InjectRepository(Location)
    private locationRepository: Repository<Location>,
    @InjectRepository(StaffWarehouse)
    private staffWarehouseRepository: Repository<StaffWarehouse>,
    @InjectRepository(Staff)
    private staffRepository: Repository<Staff>,
    @InjectRepository(TimeKeepingConfig)
    private timeKeepingRepository: Repository<TimeKeepingConfig>,
    @InjectRepository(ActualLogsDetail)
    private actualLogsDetailRepository: Repository<ActualLogsDetail>,
    private usersService: UsersService,
    private actionLogsService: ActionLogsService,
    private userAuditTrailCreateService: UserAuditTrailCreateService,
    private responseMapperService: ResponseMapperService,
    private sseEventEmitter: SSEEventEmitterHelper,
    private commonUtilitiesService: CommonUtilitiesService,
    private readonly notificationPublisher: NotificationPublisherService,
    private readonly dataSource: DataSource,
  ) {}

  private readonly module_name = "STAFF ATTENDANCE";

  async findAll(
    statusId?: number[],
    accessKeyId?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (accessKeyId !== undefined) {
        where.access_key_id = accessKeyId;
      }

      if (userId && roleId) {
        const allowedLocationIds =
          await this.commonUtilitiesService.getUserAllowedLocationIds(
            userId,
            roleId,
            accessKeyId,
          );
        where.details = {
          location_id: In(allowedLocationIds),
        };
      }

      const scheduleHeaders = await this.scheduleHeaderRepository.find({
        where,
        order: {
          id: "DESC",
        },
        relations: [
          "createdBy",
          "updatedBy",
          "details",
          "details.location",
          "details.attendanceStatus",
          "details.vendor",
        ],
      });

      const filteredHeaders =
        statusId !== undefined
          ? scheduleHeaders
              .map((header) => ({
                ...header,
                details:
                  header.details?.filter((detail) =>
                    statusId.includes(detail.attendance_status_id),
                  ) ?? [],
              }))
              .filter((header) => header.details.length > 0)
          : scheduleHeaders;

      // Collect all detail IDs across all filtered headers
      const allDetailIds: number[] = [];
      for (const header of filteredHeaders) {
        if (header.details) {
          for (const d of header.details) {
            if (d.id) {
              allDetailIds.push(d.id);
            }
          }
        }
      }

      // Batch fetch connected posted payrolls in one query
      const connectedPayrollsMap =
        await this.fetchConnectedPayrollsMap(allDetailIds);

      const mappedHeaders =
        this.responseMapperService.mapEntitiesToResponse(filteredHeaders);

      return mappedHeaders.map((mappedHeader, index) => {
        const originalHeader = filteredHeaders[index];
        const details = originalHeader.details ?? [];
        const firstDetail = details[0];
        const detailCount = details.length;

        const billingMetrics = this.computeScheduleBillingMetrics(details);

        // Aggregate unique connected payrolls for this schedule header
        const headerPayrollsMap = new Map<
          number,
          {
            id: number;
            invoice: string;
            billing_type_id: number;
            status_id: number;
          }
        >();

        for (const detail of details) {
          const detailPayrolls = connectedPayrollsMap.get(detail.id) || [];
          for (const p of detailPayrolls) {
            if (!headerPayrollsMap.has(p.id)) {
              headerPayrollsMap.set(p.id, p);
            }
          }
        }

        const connectedPayrolls = Array.from(headerPayrollsMap.values());
        const payrollInvoices = connectedPayrolls.map((p) => p.invoice);
        const payrollInvoiceStr = payrollInvoices.join(", ") || null;

        return {
          ...mappedHeader,
          entry_no: detailCount,
          attendance_status_id: firstDetail?.attendance_status_id,
          location_name: firstDetail?.location?.location_name ?? null,
          vendor_name: firstDetail?.vendor?.service_provider_name ?? null,
          status_name: firstDetail?.attendanceStatus?.status_name ?? null,
          payroll_invoice: payrollInvoiceStr,
          payroll_invoices: payrollInvoices,
          connected_payrolls: connectedPayrolls,
          regular_billed_count: billingMetrics.regular_billed_count,
          premium_billed_count: billingMetrics.premium_billed_count,
          ot_billed_count: billingMetrics.ot_billed_count,
          nd_billed_count: billingMetrics.nd_billed_count,
          fully_billed_count: billingMetrics.fully_billed_count,
          unbilled_count: billingMetrics.unbilled_count,
          billing_breakdown: billingMetrics.billing_breakdown,
        };
      });
    } catch (error) {
      console.error("Error fetching staff schedule:", error);

      throw new Error("Failed to fetch staff schedule");
    }
  }

  /**
   * Batch fetches connected posted payrolls for a collection of scheduleDetailIds.
   * Only includes ACTIVE details under POSTED payroll headers with a valid payroll_invoice.
   * Deduplicates detail IDs and chunks queries to avoid SQL limits.
   * Returns a Map of scheduleDetailId -> Array<{ id: number; invoice: string; billing_type_id: number; status_id: number }>.
   */
  public async fetchConnectedPayrollsMap(scheduleDetailIds: number[]): Promise<
    Map<
      number,
      Array<{
        id: number;
        invoice: string;
        billing_type_id: number;
        status_id: number;
      }>
    >
  > {
    const detailPayrollsMap = new Map<
      number,
      Array<{
        id: number;
        invoice: string;
        billing_type_id: number;
        status_id: number;
      }>
    >();

    if (!scheduleDetailIds || scheduleDetailIds.length === 0) {
      return detailPayrollsMap;
    }

    const uniqueDetailIds = Array.from(
      new Set(scheduleDetailIds.filter(Boolean)),
    );
    if (uniqueDetailIds.length === 0) {
      return detailPayrollsMap;
    }

    const chunkSize = 1000;
    const rawResults: Array<{
      schedule_detail_id: number | string;
      payroll_header_id: number | string;
      payroll_invoice: string;
      billing_type_id: number | string;
      status_id: number | string;
    }> = [];

    for (let i = 0; i < uniqueDetailIds.length; i += chunkSize) {
      const chunk = uniqueDetailIds.slice(i, i + chunkSize);
      const rows = await this.dataSource
        .getRepository(PayrollDetails)
        .createQueryBuilder("pd")
        .innerJoin("pd.payrollHeader", "ph")
        .where("pd.schedule_detail_id IN (:...detailIds)", {
          detailIds: chunk,
        })
        .andWhere("pd.status_id = :activeStatus", {
          activeStatus: STATUS_IDS.ACTIVE,
        })
        .andWhere("ph.status_id = :postedStatus", {
          postedStatus: STATUS_IDS.POSTED,
        })
        .andWhere("ph.payroll_invoice IS NOT NULL")
        .andWhere("ph.payroll_invoice != ''")
        .select([
          "pd.schedule_detail_id AS schedule_detail_id",
          "ph.id AS payroll_header_id",
          "ph.payroll_invoice AS payroll_invoice",
          "ph.billing_type_id AS billing_type_id",
          "ph.status_id AS status_id",
        ])
        .getRawMany();

      rawResults.push(...rows);
    }

    for (const row of rawResults) {
      const detailId = Number(row.schedule_detail_id);
      const payrollItem = {
        id: Number(row.payroll_header_id),
        invoice: String(row.payroll_invoice).trim(),
        billing_type_id: Number(row.billing_type_id),
        status_id: Number(row.status_id),
      };

      if (!detailPayrollsMap.has(detailId)) {
        detailPayrollsMap.set(detailId, []);
      }
      const existing = detailPayrollsMap.get(detailId)!;
      if (!existing.some((e) => e.id === payrollItem.id)) {
        existing.push(payrollItem);
      }
    }

    return detailPayrollsMap;
  }

  /**
   * Pre-aggregates billing metrics for a collection of ScheduleDetail records.
   * Computes regular, overtime/premium, and night-diff billed counts,
   * fully-billed counts, and provides a structured breakdown for frontend tooltips.
   * Observes DRY and optimization (single-pass O(N) evaluation).
   */
  public computeScheduleBillingMetrics(details: ScheduleDetail[] = []) {
    let regularBilled = 0;
    let regularEligible = 0;

    let premiumBilled = 0;
    let premiumEligible = 0;

    let ndBilled = 0;
    let ndEligible = 0;

    let fullyBilled = 0;

    for (let i = 0; i < details.length; i++) {
      const d = details[i];

      const isRegularDay =
        Number(d.working_day_id) === WORKING_DAY_IDS.REGULAR_DAY;
      const hasRegHours = Number(d.regular) > 0;
      const hasOtHours = Number(d.overtime) > 0;
      const hasNdHours = Number(d.night_shift) > 0;

      // 1. Regular eligibility & billed status
      const isRegEligible = isRegularDay && hasRegHours;
      if (isRegEligible) {
        regularEligible++;
        if (d.is_regular_billed) regularBilled++;
      }

      // 2. Premium eligibility & billed status (covers OT and holiday regular hours)
      const isPremiumEligible = (!isRegularDay && hasRegHours) || hasOtHours;
      if (isPremiumEligible) {
        premiumEligible++;
        if (d.is_premium_billed) premiumBilled++;
      }

      // 3. Night Differential eligibility & billed status
      const isNdEligible = hasNdHours;
      if (isNdEligible) {
        ndEligible++;
        if (d.is_nd_billed) ndBilled++;
      }

      // 4. Fully Billed Check (all applicable non-zero hours billed)
      const regDone = !isRegEligible || Boolean(d.is_regular_billed);
      const premiumDone = !isPremiumEligible || Boolean(d.is_premium_billed);
      const ndDone = !isNdEligible || Boolean(d.is_nd_billed);

      if (
        regDone &&
        premiumDone &&
        ndDone &&
        (isRegEligible || isPremiumEligible || isNdEligible)
      ) {
        fullyBilled++;
      }
    }

    const totalEntries = details.length;
    const unbilledCount = Math.max(0, totalEntries - fullyBilled);

    return {
      regular_billed_count: regularBilled,
      premium_billed_count: premiumBilled,
      ot_billed_count: premiumBilled,
      nd_billed_count: ndBilled,
      fully_billed_count: fullyBilled,
      unbilled_count: unbilledCount,
      billing_breakdown: {
        regular: {
          billed: regularBilled,
          unbilled: Math.max(0, regularEligible - regularBilled),
          total: regularEligible,
        },
        premium: {
          billed: premiumBilled,
          unbilled: Math.max(0, premiumEligible - premiumBilled),
          total: premiumEligible,
        },
        ot: {
          billed: premiumBilled,
          unbilled: Math.max(0, premiumEligible - premiumBilled),
          total: premiumEligible,
        },
        nd: {
          billed: ndBilled,
          unbilled: Math.max(0, ndEligible - ndBilled),
          total: ndEligible,
        },
      },
    };
  }

  async findScheduleHeaderDetails(
    scheduleHeaderId?: number,
    accessKeyId?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {};

      if (scheduleHeaderId !== undefined) {
        where.schedule_header_id = scheduleHeaderId;
      }

      if (accessKeyId !== undefined) {
        where.scheduleHeader = {
          access_key_id: accessKeyId,
        };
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
        if (allowedWarehouseIds.length > 0) {
          where.warehouse_id = In(allowedWarehouseIds);
        }
        if (allowedVendorIds.length > 0) {
          where.vendor_id = In(allowedVendorIds);
        }
      }
      const scheduleDetail = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "vendor",
          "location",
          "warehouse",
          "status",
          "createdBy",
          "updatedBy",
        ],
        order: {
          id: "ASC",
        },
      });

      const detailIds = scheduleDetail.map((d) => d.id).filter(Boolean);
      const connectedPayrollsMap =
        await this.fetchConnectedPayrollsMap(detailIds);

      const mappedDetails =
        this.responseMapperService.mapEntitiesToResponse(scheduleDetail);

      return mappedDetails.map((mappedItem, idx) => {
        const dId = scheduleDetail[idx]?.id;
        const connected = connectedPayrollsMap.get(dId) || [];
        const invoices = connected.map((c) => c.invoice);
        return {
          ...mappedItem,
          payroll_invoice: invoices.join(", ") || null,
          payroll_invoices: invoices,
          connected_payrolls: connected,
        };
      });
    } catch (error) {
      console.error("Error fetching staff schedule:", error);
      throw new Error("Failed to fetch staff schedule");
    }
  }

  async findAllScheduleDetails(
    accessKeyId?: number,
    statusId?: number,
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {
        attendance_status_id: In([statusId]),
      };

      if (accessKeyId !== undefined) {
        where.scheduleHeader = {
          access_key_id: accessKeyId,
        };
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
        if (allowedWarehouseIds.length > 0) {
          where.warehouse_id = In(allowedWarehouseIds);
        }
        if (allowedVendorIds.length > 0) {
          where.vendor_id = In(allowedVendorIds);
        }
      }

      const scheduleDetail = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "vendor",
          "location",
          "warehouse",
          "status",
          "createdBy",
          "updatedBy",
          "actualLogsDetail",
        ],
        order: {
          overtime: "DESC",
          ot_clearing_approved: "DESC",
          scheduleHeader: {
            schedule_date: "DESC",
          },
          id: "ASC",
        },
      });

      const detailIds = scheduleDetail.map((d) => d.id).filter(Boolean);
      const connectedPayrollsMap =
        await this.fetchConnectedPayrollsMap(detailIds);

      const mappedDetails =
        this.responseMapperService.mapEntitiesToResponse(scheduleDetail);

      return mappedDetails.map((mappedItem, idx) => {
        const dId = scheduleDetail[idx]?.id;
        const connected = connectedPayrollsMap.get(dId) || [];
        const invoices = connected.map((c) => c.invoice);
        return {
          ...mappedItem,
          payroll_invoice: invoices.join(", ") || null,
          payroll_invoices: invoices,
          connected_payrolls: connected,
        };
      });
    } catch (error) {
      console.error("Error fetching staff schedule:", error);
      throw new Error("Failed to fetch staff schedule");
    }
  }

  async generateAttendanceReport(
    accessKeyId?: number,
    dateFrom?: string,
    dateTo?: string,
    vendorIds?: number[],
    locationIds?: number[],
    statusIds?: number[],
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      const where: any = {
        attendance_status_id: In(statusIds),
      };

      // Filter by access key through ScheduleHeader
      if (accessKeyId !== undefined) {
        where.scheduleHeader = {
          access_key_id: accessKeyId,
        };
      }

      // Filter by schedule date from ScheduleHeader
      if (dateFrom || dateTo) {
        where.scheduleHeader = {
          ...(where.scheduleHeader || {}),
        };

        if (dateFrom) {
          where.scheduleHeader.schedule_date = MoreThanOrEqual(dateFrom);
        }

        if (dateTo) {
          where.scheduleHeader.schedule_date = LessThanOrEqual(dateTo);
        }

        // Apply both date filters together
        if (dateFrom && dateTo) {
          where.scheduleHeader.schedule_date = Between(dateFrom, dateTo);
        }
      }

      // Filter by vendor from ScheduleDetail
      if (vendorIds && vendorIds.length > 0) {
        where.vendor_id = In(vendorIds);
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

      const scheduleDetail = await this.scheduleDetailRepository.find({
        where,
        relations: [
          "scheduleHeader",
          "staff",
          "vendor",
          "location",
          "warehouse",
          "status",
          "createdBy",
          "updatedBy",
          "actualLogsDetail",
          "workingDays",
        ],
        order: {
          overtime: "DESC",
          scheduleHeader: {
            schedule_date: "DESC",
          },
          id: "ASC",
        },
      });

      return this.responseMapperService.mapEntitiesToResponse(scheduleDetail);
    } catch (error) {
      console.error("Error generating attendance report:", error);
      throw new Error("Failed to generate attendance report");
    }
  }

  async generateComplianceAttendanceReport(
    accessKeyId?: number,
    dateFrom?: string,
    dateTo?: string,
    vendorIds?: number[],
    locationIds?: number[],
    userId?: number,
    roleId?: number,
  ): Promise<any[]> {
    try {
      // 1. Apply allowed-location and allowed-vendor permissions.
      let effectiveLocationIds = locationIds;
      let effectiveVendorIds = vendorIds;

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
          effectiveLocationIds = locationIds?.length
            ? locationIds.filter((id) => allowedLocationIds.includes(id))
            : allowedLocationIds;

          if (!effectiveLocationIds.length) {
            return [];
          }
        }

        if (allowedVendorIds.length > 0) {
          effectiveVendorIds = vendorIds?.length
            ? vendorIds.filter((id) => allowedVendorIds.includes(id))
            : allowedVendorIds;

          if (!effectiveVendorIds.length) {
            return [];
          }
        }
      }

      // 2. Get expected store assignments.
      const staffWarehouseWhere: any = {};

      if (effectiveVendorIds?.length) {
        staffWarehouseWhere.vendor_id = In(effectiveVendorIds);
      }

      if (effectiveLocationIds?.length) {
        staffWarehouseWhere.location_id = In(effectiveLocationIds);
      }

      if (accessKeyId !== undefined) {
        staffWarehouseWhere.warehouse = {
          access_key_id: accessKeyId,
        };
      }

      const staffWarehouses = await this.staffWarehouseRepository.find({
        where: staffWarehouseWhere,
        relations: ["location", "warehouse", "vendor"],
      });

      // 3. Build ScheduleHeader filters.
      const scheduleHeaderWhere: any = {};

      if (accessKeyId !== undefined) {
        scheduleHeaderWhere.access_key_id = accessKeyId;
      }

      if (dateFrom && dateTo) {
        scheduleHeaderWhere.schedule_date = Between(dateFrom, dateTo);
      } else if (dateFrom) {
        scheduleHeaderWhere.schedule_date = MoreThanOrEqual(dateFrom);
      } else if (dateTo) {
        scheduleHeaderWhere.schedule_date = LessThanOrEqual(dateTo);
      }

      // 4. Get schedules for the selected date range.
      const scheduleWhere: any = {
        scheduleHeader: scheduleHeaderWhere,
      };

      if (vendorIds?.length) {
        scheduleWhere.vendor_id = In(vendorIds);
      }

      if (effectiveLocationIds?.length) {
        scheduleWhere.location_id = In(effectiveLocationIds);
      }

      const scheduledDetails = await this.scheduleDetailRepository.find({
        where: scheduleWhere,
        select: {
          id: true,
          location_id: true,
          vendor_id: true,
          warehouse_id: true,
        },
        relations: ["scheduleHeader"],
      });

      // 5. Build a set of scheduled stores by date.
      const scheduledStoreKeys = new Set(
        scheduledDetails.map((detail) => {
          const scheduleDate = detail.scheduleHeader?.schedule_date;

          const formattedDate = scheduleDate
            ? scheduleDate instanceof Date
              ? scheduleDate.toISOString().slice(0, 10)
              : String(scheduleDate).slice(0, 10)
            : "";

          return [
            formattedDate,
            detail.location_id,
            detail.vendor_id,
            detail.warehouse_id,
          ].join("-");
        }),
      );

      // 6. Generate dates within the selected range.
      const dates: string[] = [];

      if (dateFrom && dateTo) {
        const currentDate = new Date(`${dateFrom}T00:00:00Z`);
        const endDate = new Date(`${dateTo}T00:00:00Z`);

        while (currentDate <= endDate) {
          dates.push(currentDate.toISOString().slice(0, 10));
          currentDate.setUTCDate(currentDate.getUTCDate() + 1);
        }
      } else if (dateFrom || dateTo) {
        // If only one boundary is supplied, check only that date.
        dates.push((dateFrom || dateTo)!);
      }

      // 7. Find stores without schedules.
      const missingStores: any[] = [];

      for (const date of dates) {
        for (const assignment of staffWarehouses) {
          const key = [
            date,
            assignment.location_id,
            assignment.vendor_id,
            assignment.warehouse_id,
          ].join("-");

          if (!scheduledStoreKeys.has(key)) {
            missingStores.push({
              schedule_date: date,
              store: {
                warehouse_id: assignment.warehouse_id,
                warehouse: assignment.warehouse,
                vendor_id: assignment.vendor_id,
                vendor: assignment.vendor,
                location_id: assignment.location_id,
                location: assignment.location,
              },
              attendance_status: "NO SCHEDULE",
            });
          }
        }
      }

      // 8. Return only stores without schedules.
      return missingStores;
    } catch (error) {
      console.error("Error generating compliance attendance report:", error);

      throw new Error("Failed to generate compliance attendance report");
    }
  }

  async findOne(id: number): Promise<any> {
    try {
      const scheduleDetail = await this.scheduleHeaderRepository.findOne({
        where: { id },
        relations: [
          "status",
          "createdBy",
          "updatedBy",
          "details",
          "details.location",
        ],
      });

      if (!scheduleDetail) {
        throw new NotFoundException(`Staff Scheduling with ID ${id} not found`);
      }

      return this.responseMapperService.mapEntityToResponse(scheduleDetail);
    } catch (error) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      console.error("Error fetching staff scheduling:", error);
      throw new Error("Failed to fetch staff scheduling");
    }
  }

  async create(
    createScheduleDto: CreateScheduleHeaderDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    try {
      const createdByUser = await this.usersService.findUserById(userId);

      if (!createdByUser) {
        throw new BadRequestException("Authenticated user not found");
      }

      const staffIds = [
        ...new Set(createScheduleDto.details.map((detail) => detail.staff_id)),
      ];
      const staffList = await this.staffRepository.find({
        where: {
          id: In(staffIds),
        },
      });

      const staffMap = new Map<number, any>(
        staffList.map((staff) => [staff.id, staff]),
      );

      // Verify all staff IDs exist
      for (const detail of createScheduleDto.details) {
        if (!staffMap.has(detail.staff_id)) {
          throw new BadRequestException(
            `Staff with ID ${detail.staff_id} not found`,
          );
        }
      }

      const existingSchedules = await this.scheduleDetailRepository.find({
        where: {
          staff_id: In(staffIds),
          scheduleHeader: {
            status_id: Not(STATUS_IDS.CANCELLED),
          },
        },

        relations: ["scheduleHeader", "warehouse"],
      });

      for (
        let lineIndex = 0;
        lineIndex < createScheduleDto.details.length;
        lineIndex++
      ) {
        const detail = createScheduleDto.details[lineIndex];

        const requestedStart = new Date(detail.duty_start_time);
        const requestedEnd = new Date(detail.duty_end_time);

        // Validate requested duty time

        if (isNaN(requestedStart.getTime()) || isNaN(requestedEnd.getTime())) {
          const staff = staffMap.get(detail.staff_id);

          const staffName =
            staff?.first_name && staff?.last_name
              ? `${staff.first_name} ${staff.last_name}`
              : staff?.staff_code || `Staff ${detail.staff_id}`;

          throw new BadRequestException(`Invalid duty time for ${staffName}.`);
        }

        if (requestedStart >= requestedEnd) {
          const staff = staffMap.get(detail.staff_id);

          const staffName =
            staff?.first_name && staff?.last_name
              ? `${staff.first_name} ${staff.last_name}`
              : staff?.staff_code || `Staff ${detail.staff_id}`;

          throw new BadRequestException(
            `Invalid duty time for staff ${staffName}: ` +
              `duty start time must be earlier than duty end time.`,
          );
        }

        // Get existing schedules for this staff

        const staffExistingSchedules = existingSchedules.filter(
          (existing) => existing.staff_id === detail.staff_id,
        );

        // Check actual duty date/time overlap

        for (const existing of staffExistingSchedules) {
          const existingStart = new Date(existing.duty_start_time);
          const existingEnd = new Date(existing.duty_end_time);

          if (isNaN(existingStart.getTime()) || isNaN(existingEnd.getTime())) {
            continue;
          }

          const hasConflict =
            requestedStart < existingEnd && requestedEnd > existingStart;

          if (hasConflict) {
            const staff = staffMap.get(detail.staff_id);

            const staffName =
              staff?.first_name && staff?.last_name
                ? `${staff.first_name} ${staff.last_name}`.toUpperCase()
                : (
                    staff?.staff_code || `Staff ${detail.staff_id}`
                  ).toUpperCase();

            const storeName =
              existing.warehouse?.warehouse_name ||
              `OUTLET #${existing.warehouse_id}`;

            const scheduleNo =
              existing.scheduleHeader?.id ||
              existing.schedule_header_id ||
              existing.id;

            // Use the ACTUAL existing duty date
            const formattedDate = dayjs(existing.duty_start_time).format(
              "MM/DD/YYYY",
            );

            const formattedTimeRange = `${dayjs(
              existing.duty_start_time,
            ).format("MM/DD/YYYY hh:mm A")} - ${dayjs(
              existing.duty_end_time,
            ).format("MM/DD/YYYY hh:mm A")}`;

            throw new BadRequestException(
              JSON.stringify({
                type: "SCHEDULE_CONFLICT",
                title: "Conflict of Duty Hours",
                description:
                  "Schedule already exists for the selected duty date and time.",
                outlet: storeName,
                crew: staffName,
                schedule_no: scheduleNo,
                scheduled_date: formattedDate,
                scheduled_time: formattedTimeRange,
                error_line: lineIndex + 1,
                message:
                  `Conflict of Duty Hours: Schedule already exists ` +
                  `for ${staffName} on ${formattedDate}.`,
              }),
            );
          }
        }
      }

      for (let i = 0; i < createScheduleDto.details.length; i++) {
        const currentDetail = createScheduleDto.details[i];

        const currentStart = new Date(currentDetail.duty_start_time);
        const currentEnd = new Date(currentDetail.duty_end_time);

        if (isNaN(currentStart.getTime()) || isNaN(currentEnd.getTime())) {
          continue;
        }

        for (let j = i + 1; j < createScheduleDto.details.length; j++) {
          const nextDetail = createScheduleDto.details[j];

          // Only compare schedules belonging to the same staff
          if (currentDetail.staff_id !== nextDetail.staff_id) {
            continue;
          }

          const nextStart = new Date(nextDetail.duty_start_time);
          const nextEnd = new Date(nextDetail.duty_end_time);

          if (isNaN(nextStart.getTime()) || isNaN(nextEnd.getTime())) {
            continue;
          }

          const hasConflict = currentStart < nextEnd && currentEnd > nextStart;

          if (hasConflict) {
            const staff = staffMap.get(currentDetail.staff_id);

            const staffName =
              staff?.first_name && staff?.last_name
                ? `${staff.first_name} ${staff.last_name}`.toUpperCase()
                : (
                    staff?.staff_code || `Staff ${currentDetail.staff_id}`
                  ).toUpperCase();

            const formattedDate = dayjs(currentDetail.duty_start_time).format(
              "MM/DD/YYYY",
            );

            const formattedTimeRange = `${dayjs(
              currentDetail.duty_start_time,
            ).format("MM/DD/YYYY hh:mm A")} - ${dayjs(
              currentDetail.duty_end_time,
            ).format("MM/DD/YYYY hh:mm A")}`;

            throw new BadRequestException(
              JSON.stringify({
                type: "SCHEDULE_CONFLICT",

                title: "Conflict of Duty Hours",

                subtitle:
                  "Multiple schedule entries for the same staff have overlapping duty hours.",

                outlet: `Excel Row #${i + 3} & Row #${j + 3}`,

                crew: staffName,

                schedule_no: "New Entry",

                scheduled_date: formattedDate,

                scheduled_time: formattedTimeRange,

                error_line: j + 1,

                message:
                  `Conflict of Duty Hours: Multiple schedule entries ` +
                  `for ${staffName} have overlapping duty hours.`,
              }),
            );
          }
        }
      }

      const savedHeader =
        await this.scheduleHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            const entryCount = createScheduleDto.details?.length || 0;

            const newScheduleHeader = transactionalEntityManager.create(
              ScheduleHeader,
              {
                schedule_date: createScheduleDto.schedule_date,
                entry_no: entryCount,
                reason: createScheduleDto.reason,
                shifting_day: createScheduleDto.shifting_day,
                status_id: STATUS_IDS.PENDING,
                access_key_id: accessKeyId,
                created_by: userId,
                updated_by: userId,
              },
            );

            const savedHeaderRecord = await transactionalEntityManager.save(
              ScheduleHeader,
              newScheduleHeader,
            );

            const scheduleHeaderHistory = transactionalEntityManager.create(
              ScheduleHeaderHistory,
              {
                schedule_header_id: savedHeaderRecord.id,
                schedule_date: savedHeaderRecord.schedule_date,
                entry_no: savedHeaderRecord.entry_no,
                reason: savedHeaderRecord.reason,
                shifting_day: savedHeaderRecord.shifting_day,
                status_id: savedHeaderRecord.status_id,
                created_by: userId,
                updated_by: userId,
              },
            );

            await transactionalEntityManager.save(
              ScheduleHeaderHistory,
              scheduleHeaderHistory,
            );

            const detailsToSave: ScheduleDetail[] = [];

            const scheduleDate = new Date(createScheduleDto.schedule_date);

            // Keep track of staff already added in this new schedule.
            // non-overlapping duties in the same request.
            const staffAlreadyAdded = new Set<number>();

            for (const detail of createScheduleDto.details) {
              const staff = staffMap.get(detail.staff_id);

              const requestedStart = new Date(detail.duty_start_time);
              const requestedEnd = new Date(detail.duty_end_time);

              const isNightShift = this.checkIfNightShift(
                requestedEnd,
                scheduleDate,
                requestedStart,
              );

              // Check if this staff already has another duty
              // on the same schedule date.
              const hasExistingDuty = await this.checkDutyCount(
                transactionalEntityManager,
                detail.staff_id,
                scheduleDate,
              );

              // If the staff already has a duty in the database,
              const multipleDuty =
                hasExistingDuty || staffAlreadyAdded.has(detail.staff_id)
                  ? 1
                  : 0;

              const scheduleDetail = transactionalEntityManager.create(
                ScheduleDetail,
                {
                  schedule_header_id: savedHeaderRecord.id,
                  staff_id: detail.staff_id,
                  actual_logs_id: detail.actual_logs_id,
                  staff_code: staff.staff_code || staff.code,
                  vendor_id: staff.vendor_id,
                  location_id: staff.location_id,
                  warehouse_id: detail.warehouse_id,
                  remarks: detail.remarks,
                  duty_start_time: detail.duty_start_time,
                  duty_end_time: detail.duty_end_time,
                  operational_start_time: detail.operational_start_time,
                  operational_end_time: detail.operational_end_time,
                  diff_outlet: detail.diff_outlet,
                  add_ot: detail.add_ot,
                  starting_time: detail.starting_time,
                  ending_time: detail.ending_time,
                  working_day_id: detail.working_day_id,
                  shift_type: isNightShift,
                  multiple_duty: multipleDuty,
                  status_id: STATUS_IDS.ACTIVE,
                  access_key_id: accessKeyId,
                  created_by: userId,
                  updated_by: userId,
                },
              );

              detailsToSave.push(scheduleDetail);

              // Mark this staff as already added to this new schedule.
              staffAlreadyAdded.add(detail.staff_id);
            }

            await transactionalEntityManager.save(
              ScheduleDetail,
              detailsToSave,
            );

            return savedHeaderRecord;
          },
        );

      await this.userAuditTrailCreateService.create(
        {
          service: "StaffAttendanceService",
          method: "create",
          raw_data: JSON.stringify(savedHeader),
          description: `Created schedule entry with ${savedHeader.entry_no} details`,
          status_id: 1,
        },
        userId,
      );

      const scheduleWithRelations = await this.scheduleHeaderRepository.findOne(
        {
          where: {
            id: savedHeader.id,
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

      if (!scheduleWithRelations) {
        throw new Error("Failed to retrieve created staff schedule");
      }

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: savedHeader.id,
          action_id: ACTION_IDS.ADD,
          description: `Add Schedule`,
          raw_data: JSON.stringify({
            savedHeader,
          }),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for Create Schedule:", err);
      }

      const response = this.responseMapperService.mapEntityToResponse(
        scheduleWithRelations,
      );

      try {
        this.sseEventEmitter.emitCreate(
          "staff_scheduling",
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

      logger.error("Failed to create staff scheduling:", error);
      throw new Error("Failed to create staff scheduling");
    }
  }

  async update(
    id: number,
    updateScheduleDto: UpdateScheduleHeaderDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    try {
      const updatedByUser = await this.usersService.findUserById(userId);

      if (!updatedByUser) {
        throw new BadRequestException("Authenticated user not found");
      }

      // Get the schedule header to retrieve its access_key_id.
      const existingScheduleHeader =
        await this.scheduleHeaderRepository.findOne({
          where: { id },
        });

      if (!existingScheduleHeader) {
        throw new NotFoundException(`Schedule Header ${id} not found`);
      }

      // Get the timekeeping configuration for this schedule header.
      const timeKeepingConfig = await this.timeKeepingRepository.findOne({
        where: {
          access_key_id: existingScheduleHeader.access_key_id,
        },
      });

      const fullDutyAutoBreak =
        Number(timeKeepingConfig?.full_duty_auto_break) || 0;

      const scheduleDetailIds = updateScheduleDto.id || [];

      let existingScheduleDetails;

      if (scheduleDetailIds.length > 0) {
        existingScheduleDetails = await this.scheduleDetailRepository.find({
          where: {
            id: In(scheduleDetailIds),
            schedule_header_id: id,
          },
          relations: ["scheduleHeader", "actualLogsDetail", "staff"],
        });

        if (existingScheduleDetails.length !== scheduleDetailIds.length) {
          const foundIds = existingScheduleDetails.map((detail) => detail.id);

          const invalidIds = scheduleDetailIds.filter(
            (detailId) => !foundIds.includes(detailId),
          );

          throw new BadRequestException(
            `The following Schedule Detail IDs do not belong to Schedule Header ${id}: ${invalidIds.join(", ")}`,
          );
        }
      } else {
        existingScheduleDetails = await this.scheduleDetailRepository.find({
          where: {
            schedule_header_id: id,
          },
        });

        for (const scheduleDetail of existingScheduleDetails) {
          scheduleDetail.attendance_status_id = STATUS_IDS.VALIDATED;
          scheduleDetail.updated_by = userId;
          scheduleDetail.cron_computed = false;
        }
      }

      const details = updateScheduleDto.details || [];

      if (scheduleDetailIds.length > 0) {
        for (const scheduleDetail of existingScheduleDetails) {
          const updateDetail = details.find(
            (detail) => detail.id === scheduleDetail.id,
          );

          if (!updateDetail) {
            continue;
          }

          let actualLogsDetail = scheduleDetail.actualLogsDetail;

          // Handle overtime clearing independently of justification logs.
          if (updateDetail.is_ot_clearing === true) {
            scheduleDetail.overtime_in = null;
            scheduleDetail.overtime_out = null;
            scheduleDetail.overtime = 0;
            scheduleDetail.ot_clearing_approved = true;
          } else if (updateDetail.is_ot_clearing === false) {
            actualLogsDetail = scheduleDetail.actual_logs_detail_id
              ? await this.actualLogsDetailRepository.findOne({
                  where: {
                    id: scheduleDetail.actual_logs_detail_id,
                    status_id: STATUS_IDS.ACTIVE
                  },
                })
              : null;

            scheduleDetail.overtime_in = actualLogsDetail?.overtime_in ?? null;

            scheduleDetail.overtime_out =
              actualLogsDetail?.overtime_out ?? null;

            scheduleDetail.overtime = actualLogsDetail?.overtime ?? 0;
            scheduleDetail.ot_clearing_approved = false;
          }

          let dutyScheduleAutomaticallyUpdated = false;

          // Update justification time in only when a non-null value is provided.
          if (updateDetail.just_time_in != null) {
            const justTimeIn = new Date(updateDetail.just_time_in);

            scheduleDetail.just_time_in = justTimeIn;
            scheduleDetail.duty_start_time = justTimeIn;

            dutyScheduleAutomaticallyUpdated = true;
          }

          // Update justification break out only when a non-null value is provided.
          if (updateDetail.just_break_out != null) {
            scheduleDetail.just_break_out = new Date(
              updateDetail.just_break_out,
            );
          }

          // Update justification break in only when a non-null value is provided.
          if (updateDetail.just_break_in != null) {
            scheduleDetail.just_break_in = new Date(updateDetail.just_break_in);
          }

          // Update justification time out only when a non-null value is provided.
          if (updateDetail.just_time_out != null) {
            const justTimeOut = new Date(updateDetail.just_time_out);

            scheduleDetail.just_time_out = justTimeOut;
            scheduleDetail.duty_end_time = justTimeOut;

            dutyScheduleAutomaticallyUpdated = true;
          }

          // Calculate regular and overtime when justification times are updated.
          if (
            dutyScheduleAutomaticallyUpdated &&
            scheduleDetail.just_time_in &&
            scheduleDetail.just_time_out
          ) {
            const timeIn = new Date(scheduleDetail.just_time_in);
            const timeOut = new Date(scheduleDetail.just_time_out);

            if (
              !Number.isNaN(timeIn.getTime()) &&
              !Number.isNaN(timeOut.getTime()) &&
              timeOut.getTime() >= timeIn.getTime()
            ) {
              const totalMinutes = Math.round(
                (timeOut.getTime() - timeIn.getTime()) / (1000 * 60),
              );

              const breakOut = scheduleDetail.just_break_out
                ? new Date(scheduleDetail.just_break_out)
                : null;

              const breakIn = scheduleDetail.just_break_in
                ? new Date(scheduleDetail.just_break_in)
                : null;

              const hasCompleteBreakLogs =
                !!breakOut &&
                !!breakIn &&
                !Number.isNaN(breakOut.getTime()) &&
                !Number.isNaN(breakIn.getTime()) &&
                breakIn.getTime() >= breakOut.getTime();

              let breakMinutes = 0;

              if (hasCompleteBreakLogs) {
                // Use the actual break duration when both break logs exist.
                breakMinutes = Math.round(
                  (breakIn.getTime() - breakOut.getTime()) / (1000 * 60),
                );
              } else {
                // Otherwise, use the configured automatic break deduction.
                breakMinutes = Math.max(fullDutyAutoBreak, 0);
              }

              const workingMinutes = Math.max(totalMinutes - breakMinutes, 0);

              // First 8 hours are regular; the excess is overtime.
              const regularMinutes = Math.min(workingMinutes, 8 * 60);

              const overtimeMinutes = Math.max(workingMinutes - 8 * 60, 0);

              // Decimal hour values.
              scheduleDetail.regular = Number((regularMinutes / 60).toFixed(2));

              scheduleDetail.overtime = Number(
                (overtimeMinutes / 60).toFixed(2),
              );

              // Convert minutes to HH:mm:ss.
              const formatHours = (minutes: number): string => {
                const hours = Math.floor(minutes / 60);
                const remainingMinutes = minutes % 60;

                return `${String(hours).padStart(2, "0")}:${String(
                  remainingMinutes,
                ).padStart(2, "0")}:00`;
              };

              scheduleDetail.regular_hours = formatHours(regularMinutes);

              scheduleDetail.overtime_hours = formatHours(overtimeMinutes);
            }
          }

          // Update system remarks only when justification time in/out is updated.
          if (dutyScheduleAutomaticallyUpdated) {
            scheduleDetail.system_remarks =
              "AUTO UPDATE DUTY SCHED BASED ON JUSTIFICATION";
          }

          if (updateDetail.working_day_id !== undefined) {
            scheduleDetail.working_day_id = updateDetail.working_day_id;
          }

          if (updateDetail.remarks !== undefined) {
            scheduleDetail.remarks = updateDetail.remarks;
          }

          scheduleDetail.updated_by = userId;
          scheduleDetail.attendance_status_id = STATUS_IDS.VALIDATED;
          scheduleDetail.add_ot = updateDetail.add_ot;
          scheduleDetail.is_not_for_premium_pay =
            updateDetail.is_not_for_premium_pay;
          scheduleDetail.cron_computed = false;
        }
      }

      const savedDetails = await this.scheduleDetailRepository.save(
        existingScheduleDetails,
      );

      await this.scheduleHeaderRepository.update(id, {
        attendance_status_id: STATUS_IDS.VALIDATED,
        updated_by: userId,
      });

      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Scheduling Services",
          method: "update",
          raw_data: JSON.stringify(savedDetails),
          description:
            scheduleDetailIds.length > 0
              ? `Updated Schedule Details: ${scheduleDetailIds.join(", ")}`
              : `Validated all Schedule Details under Schedule Header: ${id}`,
          status_id: 1,
        },
        userId,
      );

      try {
        await this.actionLogsService.logAction({
          module_name: this.module_name,
          ref_id: id,
          action_id: ACTION_IDS.EDIT,
          description: "Update Schedule",
          raw_data: JSON.stringify(savedDetails),
          created_by: userId,
        });
      } catch (err) {
        logger.error("Action log failed for Update Schedule:", err);
      }

      const scheduleHeader = await this.scheduleHeaderRepository.findOne({
        where: { id },
        relations: ["status", "createdBy", "updatedBy"],
      });

      if (!scheduleHeader) {
        throw new NotFoundException(`Schedule Header ${id} not found`);
      }

      const response =
        this.responseMapperService.mapEntityToResponse(scheduleHeader);

      try {
        this.sseEventEmitter.emitUpdate(
          "staff_scheduling",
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

      return {
        schedule_header: response,
        schedule_details: savedDetails,
      };
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to update staff attendance:", error);

      throw new Error("Failed to update staff attendance");
    }
  }

  async postSchedule(
    updateScheduleDto: UpdateScheduleHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const scheduleIds = updateScheduleDto.id;

      if (!scheduleIds?.length) {
        throw new BadRequestException(
          "At least one Schedule Header ID is required.",
        );
      }

      // 1. Sort IDs to prevent database deadlocks during pessimistic locking
      const sortedScheduleIds = [...new Set(scheduleIds)].sort((a, b) => a - b);

      const scheduleHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(sortedScheduleIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = scheduleHeaders.map((schedule) => schedule.id);

      const missingIds = sortedScheduleIds.filter(
        (scheduleId) => !foundIds.includes(scheduleId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Schedule Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const updatedScheduleHeaders =
        await this.scheduleHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            // STEP 0: PESSIMISTIC LOCK ON HEADERS (Concurrency & Race Condition guard)
            const lockedHeaders = await transactionalEntityManager.find(
              ScheduleHeader,
              {
                where: { id: In(sortedScheduleIds) },
                lock: { mode: "pessimistic_write" },
              },
            );

            // Guard: check if already posted
            const alreadyPosted = lockedHeaders.filter(
              (h) => h.status_id === STATUS_IDS.POSTED,
            );
            if (alreadyPosted.length > 0) {
              const postedIds = alreadyPosted.map((h) => `#${h.id}`).join(", ");
              throw new BadRequestException(
                `Cannot post schedule. Schedule Header(s) [${postedIds}] are already posted.`,
              );
            }

            await transactionalEntityManager.update(
              ScheduleHeader,
              {
                id: In(sortedScheduleIds),
              },
              {
                status_id: STATUS_IDS.POSTED,
                attendance_status_id: STATUS_IDS.PENDING,
                updated_by: userId,
                modified_at: new Date(),
              },
            );

            return transactionalEntityManager.find(ScheduleHeader, {
              where: {
                id: In(sortedScheduleIds),
              },
              relations: ["status", "createdBy", "updatedBy"],
            });
          },
        );

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Scheduling Services",
          method: "postSchedule",
          raw_data: JSON.stringify(updatedScheduleHeaders),
          description: `Posted Schedule Headers: ${scheduleIds.join(", ")}`,
          status_id: 1,
        },
        userId,
      );

      const responses = updatedScheduleHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      try {
        for (const schedule of updatedScheduleHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: schedule.id,
            action_id: ACTION_IDS.POST,
            description: `Post Schedule`,
            raw_data: JSON.stringify(schedule),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for Post Schedule:", err);
      }

      // SSE Events
      for (const response of responses) {
        try {
          this.sseEventEmitter.emitUpdate(
            "staff_scheduling",
            response.id,
            response,
          );
          this.sseEventEmitter.emitUpdate(
            "staff_attedance",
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

      logger.error("Failed to post schedule headers:", error);

      throw new Error("Failed to post schedule headers");
    }
  }

  async revertSchedule(
    updateScheduleDto: UpdateScheduleHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const scheduleIds = updateScheduleDto.id;

      if (!scheduleIds?.length) {
        throw new BadRequestException(
          "At least one Schedule Header ID is required.",
        );
      }

      const scheduleHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(scheduleIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = scheduleHeaders.map((schedule) => schedule.id);

      const missingIds = scheduleIds.filter(
        (scheduleId) => !foundIds.includes(scheduleId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Schedule Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      await this.scheduleHeaderRepository.update(
        {
          id: In(scheduleIds),
        },
        {
          status_id: STATUS_IDS.PENDING,
          attendance_status_id: null,
          reason: updateScheduleDto.reason,
          updated_by: userId,
          modified_at: new Date(),
        },
      );

      // Retrieve updated schedules
      const updatedScheduleHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(scheduleIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Scheduling Services",
          method: "postSchedule",
          raw_data: JSON.stringify(updatedScheduleHeaders),
          description: `Posted Schedule Headers: ${scheduleIds.join(", ")}`,
          status_id: 1,
        },
        userId,
      );

      const responses = updatedScheduleHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      try {
        for (const schedule of updatedScheduleHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: schedule.id,
            action_id: ACTION_IDS.REVERT,
            description: `Revert Schedule Reason: ${updateScheduleDto.reason}`,
            raw_data: JSON.stringify(schedule),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for Post Schedule:", err);
      }

      // SSE Events
      for (const response of responses) {
        try {
          this.sseEventEmitter.emitUpdate(
            "staff_scheduling",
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

      logger.error("Failed to revert schedule headers:", error);

      throw new Error("Failed to revert schedule headers");
    }
  }

  async cancelSchedule(
    updateScheduleDto: UpdateScheduleHeaderDto,
    userId: number,
  ): Promise<any> {
    try {
      const scheduleIds = updateScheduleDto.id;

      if (!scheduleIds?.length) {
        throw new BadRequestException(
          "At least one Schedule Header ID is required.",
        );
      }

      // 1. Sort IDs to prevent database deadlocks during pessimistic locking
      const sortedScheduleIds = [...new Set(scheduleIds)].sort((a, b) => a - b);

      const scheduleHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(sortedScheduleIds),
        },
        relations: ["status", "createdBy", "updatedBy"],
      });

      const foundIds = scheduleHeaders.map((schedule) => schedule.id);

      const missingIds = sortedScheduleIds.filter(
        (scheduleId) => !foundIds.includes(scheduleId),
      );

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Schedule Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const updatedScheduleHeaders =
        await this.scheduleHeaderRepository.manager.transaction(
          async (transactionalEntityManager) => {
            // STEP 0: PESSIMISTIC LOCK ON HEADERS (Concurrency & Race Condition guard)
            const lockedHeaders = await transactionalEntityManager.find(
              ScheduleHeader,
              {
                where: { id: In(sortedScheduleIds) },
                lock: { mode: "pessimistic_write" },
              },
            );

            // Guard: check if already cancelled
            const alreadyCancelled = lockedHeaders.filter(
              (h) => h.status_id === STATUS_IDS.CANCELLED,
            );
            if (alreadyCancelled.length > 0) {
              const cancelledIds = alreadyCancelled
                .map((h) => `#${h.id}`)
                .join(", ");
              throw new BadRequestException(
                `Cannot cancel schedule. Schedule Header(s) [${cancelledIds}] are already cancelled.`,
              );
            }

            await transactionalEntityManager.update(
              ScheduleHeader,
              {
                id: In(sortedScheduleIds),
              },
              {
                status_id: STATUS_IDS.CANCELLED,
                attendance_status_id: null,
                reason: updateScheduleDto.reason,
                updated_by: userId,
                modified_at: new Date(),
              },
            );

            return transactionalEntityManager.find(ScheduleHeader, {
              where: {
                id: In(sortedScheduleIds),
              },
              relations: ["status", "createdBy", "updatedBy"],
            });
          },
        );

      // Audit trail
      await this.userAuditTrailCreateService.create(
        {
          service: "Staff Scheduling Services",
          method: "cancelSchedule",
          raw_data: JSON.stringify(updatedScheduleHeaders),
          description: `Posted Schedule Headers: ${scheduleIds.join(", ")}`,
          status_id: 1,
        },
        userId,
      );

      const responses = updatedScheduleHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      try {
        for (const schedule of updatedScheduleHeaders) {
          await this.actionLogsService.logAction({
            module_name: this.module_name,
            ref_id: schedule.id,
            action_id: ACTION_IDS.CANCEL,
            description: `Cancel Schedule Reason: ${updateScheduleDto.reason}`,
            raw_data: JSON.stringify(schedule),
            created_by: userId,
          });
        }
      } catch (err) {
        logger.error("Action log failed for Cancel Schedule:", err);
      }

      // SSE Events
      for (const response of responses) {
        try {
          this.sseEventEmitter.emitUpdate(
            "staff_scheduling",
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

      logger.error("Failed to cancel schedule headers:", error);

      throw new Error("Failed to cancel schedule headers");
    }
  }

  async bulkUpdateStatus(
    bulkStatusDto: BulkAttendanceStatusDto,
    userId: number,
    accessKeyId?: number,
  ): Promise<any> {
    try {
      const { id: rawIds, status_id: targetStatusId, remarks } = bulkStatusDto;

      if (!rawIds || !rawIds.length) {
        throw new BadRequestException(
          "At least one Schedule Header ID is required.",
        );
      }

      // Deduplicate IDs
      const scheduleIds = Array.from(new Set(rawIds.map(Number)));

      // Allowed lifecycle statuses for bulk transition
      const allowedStatusIds: number[] = [
        STATUS_IDS.PENDING, // 3
        STATUS_IDS.FOR_REVIEW, // 42
        STATUS_IDS.VALIDATED, // 40
      ];

      if (!allowedStatusIds.includes(targetStatusId)) {
        throw new BadRequestException(
          `Invalid target status_id: ${targetStatusId}. Allowed statuses: PENDING (${STATUS_IDS.PENDING}), FOR_REVIEW (${STATUS_IDS.FOR_REVIEW}), VALIDATED (${STATUS_IDS.VALIDATED}).`,
        );
      }

      // Progression hierarchy order: PENDING (1) -> FOR_REVIEW (2) -> VALIDATED (3)
      const STATUS_ORDER: Record<number, number> = {
        [STATUS_IDS.PENDING]: 1,
        [STATUS_IDS.FOR_REVIEW]: 2,
        [STATUS_IDS.VALIDATED]: 3,
        [STATUS_IDS.COMPUTED]: 4,
      };

      const targetOrder = STATUS_ORDER[targetStatusId];
      const targetStatusName =
        STATUS_NAMES[targetStatusId] || `Status ${targetStatusId}`;

      // Fetch existing Schedule Headers with details to determine effective status
      const existingHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(scheduleIds),
        },
        relations: ["details"],
      });

      // Helper to determine the effective current attendance status of a schedule header
      const getEffectiveStatusId = (header: ScheduleHeader): number => {
        const detailStatuses = (header.details || [])
          .map((d) => d.attendance_status_id)
          .filter((id): id is number => id != null);

        if (detailStatuses.some((status) => status === STATUS_IDS.COMPUTED)) {
          return STATUS_IDS.COMPUTED;
        }

        return detailStatuses[0] ?? header.attendance_status_id;
      };

      const foundIds = new Set(existingHeaders.map((h) => h.id));
      const missingIds = scheduleIds.filter((id) => !foundIds.has(id));

      if (missingIds.length > 0) {
        throw new NotFoundException(
          `Schedule Header(s) with ID(s) ${missingIds.join(", ")} not found`,
        );
      }

      const cleanedRemarks = remarks?.trim() || "";

      // Validate transitions and business rules across all records
      for (const header of existingHeaders) {
        // Disallow transitions on cancelled schedule headers
        if (header.status_id === STATUS_IDS.CANCELLED) {
          throw new BadRequestException(
            `Cannot change attendance status for cancelled Schedule Header #${header.id}.`,
          );
        }

        const currentStatusId = getEffectiveStatusId(header);

        // Ensure current status is one of the supported lifecycle statuses
        if (!currentStatusId || !STATUS_ORDER[currentStatusId]) {
          throw new BadRequestException(
            `Schedule Header #${header.id} has invalid current attendance status (${currentStatusId}). Only PENDING (${STATUS_IDS.PENDING}), FOR_REVIEW (${STATUS_IDS.FOR_REVIEW}), VALIDATED (${STATUS_IDS.VALIDATED}), and COMPUTED (${STATUS_IDS.COMPUTED}) can be transitioned.`,
          );
        }

        const currentOrder = STATUS_ORDER[currentStatusId];
        const currentStatusName =
          STATUS_NAMES[currentStatusId] || `Status ${currentStatusId}`;

        // Identity check: same status
        if (currentStatusId === targetStatusId) {
          throw new BadRequestException(
            `Schedule Header #${header.id} is already in '${targetStatusName}' status.`,
          );
        }

        // Backward revert check: remarks are mandatory on reversal transitions
        const isBackwardRevert = targetOrder < currentOrder;
        if (isBackwardRevert && !cleanedRemarks) {
          throw new BadRequestException(
            `Remarks are mandatory when reverting attendance status backwards (from ${currentStatusName} to ${targetStatusName}) for Schedule Header #${header.id}.`,
          );
        }
      }

      const now = new Date();

      // Separate computed headers (which require payroll team to revert connected payroll first)
      // from direct attendance transitions (which can be updated immediately).
      const computedHeaders = existingHeaders.filter(
        (h) => getEffectiveStatusId(h) === STATUS_IDS.COMPUTED,
      );
      const directUpdateHeaders = existingHeaders.filter(
        (h) => getEffectiveStatusId(h) !== STATUS_IDS.COMPUTED,
      );
      const directUpdateHeaderIds = directUpdateHeaders.map((h) => h.id);

      // Execute updates inside an atomic database transaction
      await this.dataSource.transaction(async (manager) => {
        // 1. Direct Attendance Transitions: update header and details
        if (directUpdateHeaderIds.length > 0) {
          await manager.update(
            ScheduleHeader,
            {
              id: In(directUpdateHeaderIds),
            },
            {
              attendance_status_id: targetStatusId,
              attendance_updated_by: userId,
              attendance_reason: cleanedRemarks || undefined,
              attendance_ts: now,
              updated_by: userId,
              modified_at: now,
            },
          );

          const detailUpdatePayload: any = {
            attendance_status_id: targetStatusId,
            updated_by: userId,
            modified_at: now,
          };
          if (cleanedRemarks) {
            detailUpdatePayload.remarks = cleanedRemarks;
          }

          await manager.update(
            ScheduleDetail,
            {
              schedule_header_id: In(directUpdateHeaderIds),
            },
            detailUpdatePayload,
          );
        }

        // 2. Computed Attendance Reversal Requests:
        // Do NOT change schedule_details status directly because they are tied to computed payroll!
        // Record the reversal request reason on the header while waiting for Payroll team action.
        if (computedHeaders.length > 0) {
          const computedHeaderIds = computedHeaders.map((h) => h.id);
          await manager.update(
            ScheduleHeader,
            {
              id: In(computedHeaderIds),
            },
            {
              attendance_reason: cleanedRemarks || undefined,
              attendance_updated_by: userId,
              attendance_ts: now,
              updated_by: userId,
              modified_at: now,
            },
          );
        }
      });

      // 3. Batch Action Logs (concise recording, optimized single batch query)
      try {
        const actionLogs = existingHeaders.map((header) => {
          const currentStatusId = getEffectiveStatusId(header);
          const currentStatusName =
            STATUS_NAMES[currentStatusId] || `Status ${currentStatusId}`;
          const isBackwardRevert = targetOrder < STATUS_ORDER[currentStatusId];
          const actionId = isBackwardRevert
            ? ACTION_IDS.REVERT
            : targetStatusId === STATUS_IDS.VALIDATED
              ? ACTION_IDS.APPROVE
              : ACTION_IDS.EDIT;

          const descAction = isBackwardRevert ? "Revert" : "Transition";
          const isComputedReversal = currentStatusId === STATUS_IDS.COMPUTED;
          const description = isComputedReversal
            ? `Request Attendance Reversal: ${currentStatusName} -> ${targetStatusName}. Remarks: ${cleanedRemarks || "None"}`
            : `${descAction} Attendance Status: ${currentStatusName} -> ${targetStatusName}${
                cleanedRemarks ? `. Remarks: ${cleanedRemarks}` : ""
              }`;

          return {
            ref_id: header.id,
            action_id: actionId,
            description,
            raw_data: JSON.stringify({
              previous_status_id: currentStatusId,
              new_status_id: targetStatusId,
              remarks: cleanedRemarks || null,
              reversal_requested_to_payroll: isComputedReversal,
            }),
            created_by: userId,
          };
        });

        await this.actionLogsService.logActionBatch(
          this.module_name,
          actionLogs,
        );
      } catch (err) {
        logger.error(
          "Action log batch failed for bulk attendance status:",
          err,
        );
      }

      // 4. Audit Trail (concise summary log)
      try {
        await this.userAuditTrailCreateService.create(
          {
            service: "Staff Attendance Services",
            method: "bulkUpdateStatus",
            raw_data: JSON.stringify({
              schedule_header_ids: scheduleIds,
              target_status_id: targetStatusId,
              remarks: cleanedRemarks || null,
              has_computed_reversals: computedHeaders.length > 0,
            }),
            description: `Bulk attendance status request for Schedule Headers [${scheduleIds.join(
              ", ",
            )}] to ${targetStatusName}`,
            status_id: 1,
          },
          userId,
        );
      } catch (err) {
        logger.error("Audit trail failed for bulk attendance status:", err);
      }

      // 5. Dynamic In-App Notifications: Notify Payroll Team with redirect to Payroll Module
      try {
        for (const header of computedHeaders) {
          const detailIds = (header.details || [])
            .map((d) => d.id)
            .filter((id): id is number => id != null);

          const connectedMap = await this.fetchConnectedPayrollsMap(detailIds);
          const connectedPayrollsList: Array<{ id: number; invoice: string }> =
            [];

          for (const did of detailIds) {
            const payList = connectedMap.get(did) || [];
            for (const p of payList) {
              if (!connectedPayrollsList.some((cp) => cp.id === p.id)) {
                connectedPayrollsList.push(p);
              }
            }
          }

          const payrollInvoicesStr =
            connectedPayrollsList
              .map((p) => p.invoice)
              .filter(Boolean)
              .join(", ") || "N/A";
          const primaryInvoice = connectedPayrollsList[0]?.invoice || "";

          // Action URL redirects the Payroll Team directly into the Payroll Module
          const actionUrl = primaryInvoice
            ? `/staff-payroll?invoice=${primaryInvoice}`
            : `/staff-payroll`;

          const locationIds = Array.from(
            new Set(
              (header.details || [])
                .map((d) => d.location_id)
                .filter((locId): locId is number => locId != null && locId > 0),
            ),
          );

          const payrollIds = connectedPayrollsList
            .map((p) => p.id)
            .filter((id): id is number => id != null && !isNaN(id));

          this.notificationPublisher.publish({
            eventCode: NOTIFICATION_EVENTS.ATTENDANCE_REVERSAL_REQUEST,
            creatorId: userId,
            accessKeyId: header.access_key_id || accessKeyId,
            locationIds,
            source: {
              module: this.module_name,
              refId: header.id,
              status: {
                from: STATUS_NAMES[STATUS_IDS.COMPUTED],
                to: STATUS_NAMES[STATUS_IDS.VALIDATED],
              },
              remarks: cleanedRemarks,
            },
            destination: {
              module: "STAFF PAYROLL", // Route auto-resolved to "/staff-payroll" from Module Registry
              refIds: payrollIds,
              referenceNo: primaryInvoice || undefined,
              statusId: STATUS_IDS.POSTED,
              filterParams: {
                source_schedule_id: header.id,
              },
            },
            fallbackTitle: `Attendance Reversal Requested - Schedule #${header.id}`,
            fallbackDescription: `Reversal requested for Schedule #${header.id} (Connected Payroll Invoice: ${payrollInvoicesStr}). Remarks: ${cleanedRemarks || "No remarks provided"}`,
            fallbackActionUrl: actionUrl,
          });
        }

        // Also notify on normal backward reverts (e.g. Validated -> For Review) if configured
        const nonComputedReverts = directUpdateHeaders.filter(
          (header) => targetOrder < STATUS_ORDER[getEffectiveStatusId(header)],
        );

        for (const header of nonComputedReverts) {
          const currentStatusId = getEffectiveStatusId(header);
          const prevStatusName =
            STATUS_NAMES[currentStatusId] || `Status ${currentStatusId}`;

          const locationIds = Array.from(
            new Set(
              (header.details || [])
                .map((d) => d.location_id)
                .filter((locId): locId is number => locId != null && locId > 0),
            ),
          );

          this.notificationPublisher.publish({
            eventCode: NOTIFICATION_EVENTS.ATTENDANCE_REVERSAL_REQUEST,
            creatorId: userId,
            accessKeyId: header.access_key_id || accessKeyId,
            locationIds,
            source: {
              module: this.module_name,
              refId: header.id,
              status: {
                from: prevStatusName,
                to: targetStatusName,
              },
              remarks: cleanedRemarks,
            },
            destination: {
              module: this.module_name,
              route: `/staff-attendance?header_id=${header.id}`,
              refIds: [header.id],
              statusId: targetStatusId,
              filterParams: {
                header_id: header.id,
              },
            },
            fallbackTitle: `Attendance Reversal Requested - Schedule #${header.id}`,
            fallbackDescription: `Reversal requested for Schedule #${header.id} (${prevStatusName} -> ${targetStatusName}). Remarks: ${cleanedRemarks || "No remarks provided"}`,
            fallbackActionUrl: `/staff-attendance?header_id=${header.id}`,
          });
        }
      } catch (err) {
        logger.error(
          "Failed to trigger attendance reversal notifications:",
          err,
        );
      }

      // 6. Fetch updated schedule headers for mapped response & SSE broadcast
      const updatedScheduleHeaders = await this.scheduleHeaderRepository.find({
        where: {
          id: In(scheduleIds),
        },
        relations: [
          "status",
          "createdBy",
          "updatedBy",
          "details",
          "details.attendanceStatus",
          "details.location",
          "details.vendor",
        ],
      });

      const responses = updatedScheduleHeaders.map((schedule) =>
        this.responseMapperService.mapEntityToResponse(schedule),
      );

      // 6. SSE Real-time Broadcast
      try {
        this.sseEventEmitter.emitUpdate("staff_attendance", 0);
        this.sseEventEmitter.emitUpdate("staff_scheduling", 0);
      } catch (err) {
        logger.error("SSE event failed for bulk attendance status:", err);
      }

      return responses;
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof BadRequestException
      ) {
        throw error;
      }

      logger.error("Failed to bulk update attendance status:", error);
      throw new Error("Failed to bulk update attendance status");
    }
  }

  async findOneHistory(ref_id: number) {
    return this.actionLogsService.findPerModuleRefID(this.module_name, ref_id);
  }

  async uploadExcel(
    file: Express.Multer.File,
    schedule_date: string,
    userId: number,
    accessKeyId?: number,
    roleId?: number,
  ) {
    const workbook = XLSX.readFile(file.path);
    const sheet = workbook.Sheets[workbook.SheetNames[0]];

    const headers = [
      "ifs_code",
      "store",
      "staff_code",
      "staff_name",
      "duty_start_date",
      "duty_start_time",
      "duty_end_date",
      "duty_end_time",
      "remarks",
      "working_day",
    ];

    if (!schedule_date || String(schedule_date).trim() === "") {
      throw new BadRequestException("Schedule date is required.");
    }

    const scheduleDate = String(schedule_date).substring(0, 10);

    const rows: Record<string, any>[] = XLSX.utils.sheet_to_json(sheet, {
      header: headers,
      dateNF: "yyyy-mm-dd",
      range: 2,
      raw: false,
      defval: null,
    });

    const success = [];
    const errors = [];

    if (!rows.length) {
      throw new BadRequestException("Excel file contains no schedule entries.");
    }

    const requiredFields = [
      "ifs_code",
      "store",
      "staff_code",
      "staff_name",
      "duty_start_date",
      "duty_start_time",
      "duty_end_date",
      "duty_end_time",
      "working_day",
    ];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      const missingFields = requiredFields.filter(
        (field) =>
          row[field] === null ||
          row[field] === undefined ||
          String(row[field]).trim() === "",
      );

      if (missingFields.length > 0) {
        errors.push({
          row: i + 3,
          error: `Missing required field(s): ${missingFields.join(", ")}`,
        });
      }
    }

    const staffCodes = [
      ...new Set(rows.map((row) => String(row.staff_code).trim())),
    ];

    const staffList = await this.staffRepository.find({
      where: {
        staff_code: In(staffCodes),
      },
    });

    const staffMap = new Map(
      staffList.map((staff) => [String(staff.staff_code).trim(), staff]),
    );

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      const staffCode = String(row.staff_code).trim();
      const staff = staffMap.get(staffCode);

      if (!staff) {
        errors.push({
          row: i + 3,
          error: `Staff with Staff Code '${staffCode}' not found`,
        });
      }
    }

    const warehouseNames = [
      ...new Set(rows.map((row) => String(row.store).trim())),
    ];
    const ifsCodes = [
      ...new Set(rows.map((row) => String(row.ifs_code).trim())),
    ];

    const warehouseList = await this.warehouseRepository.find({
      where: {
        warehouse_name: In(warehouseNames),
        warehouse_ifs: In(ifsCodes),
      },
    });

    const warehouseMap = new Map(
      warehouseList.map((warehouse) => [
        String(warehouse.warehouse_name).trim(),
        warehouse,
      ]),
    );

    let allowedWarehouseIds: number[] = [];
    if (userId && roleId) {
      allowedWarehouseIds =
        await this.commonUtilitiesService.getUserAllowedWarehouseIds(
          userId,
          roleId,
          accessKeyId,
        );
    }

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      const warehouseName = String(row.store).trim();

      const ifsCode = String(row.ifs_code).trim();
      const warehouse = warehouseMap.get(ifsCode);

      if (!warehouse) {
        errors.push({
          row: i + 3,
          error: `Warehouse '${warehouseName}' not found`,
        });
      } else if (
        allowedWarehouseIds.length > 0 &&
        !allowedWarehouseIds.includes(warehouse.id)
      ) {
        errors.push({
          row: i + 3,
          error: `User not allowed to upload for warehouse '${warehouseName}'`,
        });
      }
    }
    const staffIds = staffList.map((staff) => staff.id);
    const warehouseIds = warehouseList.map((warehouse) => warehouse.id);

    const approvedStaffWarehouses =
      staffIds.length > 0 && warehouseIds.length > 0
        ? await this.staffWarehouseRepository
            .createQueryBuilder("sw")
            .where("sw.staff_id IN (:...staffIds)", {
              staffIds,
            })
            .andWhere("sw.warehouse_id IN (:...warehouseIds)", {
              warehouseIds,
            })
            .andWhere("sw.approval_status_id = :approvedStatus", {
              approvedStatus: STATUS_IDS.APPROVED,
            })
            .andWhere("sw.effectivity_date <= :scheduleDate", {
              scheduleDate,
            })
            .andWhere("(sw.end_date IS NULL OR sw.end_date >= :scheduleDate)", {
              scheduleDate,
            })
            .getMany()
        : [];

    // Exact STAFF + WAREHOUSE combination
    const staffWarehouseMap = new Map(
      approvedStaffWarehouses.map((assignment) => [
        `${assignment.staff_id}-${assignment.warehouse_id}`,
        assignment,
      ]),
    );

    const validRows = new Set<number>();

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];

      const staffCode = String(row.staff_code).trim();
      const warehouseName = String(row.store).trim();

      const staff = staffMap.get(staffCode);
      const warehouse = warehouseMap.get(warehouseName);

      // Already invalid from previous validation
      if (!staff || !warehouse) {
        continue;
      }

      const assignmentKey = `${staff.id}-${warehouse.id}`;

      const staffWarehouse = staffWarehouseMap.get(assignmentKey);

      if (!staffWarehouse) {
        const staffName =
          staff.first_name && staff.last_name
            ? `${staff.first_name} ${staff.last_name}`
            : staffCode;

        errors.push({
          row: i + 3,
          error:
            `Staff '${staffName}' (${staffCode}) cannot be scheduled ` +
            `at warehouse '${warehouseName}' for schedule date ` +
            `'${scheduleDate}'. The staff must have an APPROVED ` +
            `Staff Warehouse assignment that is effective on the schedule date.`,
        });

        continue;
      }

      // This row passed StaffWarehouse validation
      validRows.add(i);
    }

    const details = [];

    // Keep track of the exact Excel row for success response
    const detailRows = new Map<number, number>();

    for (let i = 0; i < rows.length; i++) {
      // Skip rows that failed StaffWarehouse validation
      if (!validRows.has(i)) {
        continue;
      }

      const row = rows[i];

      const staffCode = String(row.staff_code).trim();
      const warehouseName = String(row.store).trim();

      const staff = staffMap.get(staffCode);
      const warehouse = warehouseMap.get(warehouseName);

      if (!staff || !warehouse) {
        continue;
      }

      // DUTY START

      const dutyStartTime = this.combineExcelDateTime(
        row.duty_start_date,
        row.duty_start_time,
      );

      // DUTY END
      const dutyEndTime = this.combineExcelDateTime(
        row.duty_end_date,
        row.duty_end_time,
      );

      if (!dutyStartTime || !dutyEndTime) {
        errors.push({
          row: i + 3,
          error:
            `Invalid duty start/end date or time ` +
            `for Staff Code '${staffCode}'.`,
        });

        continue;
      }

      // DUTY TIME COMPARISON

      if (dutyStartTime >= dutyEndTime) {
        const staffName =
          staff.first_name && staff.last_name
            ? `${staff.first_name} ${staff.last_name}`
            : staffCode;

        errors.push({
          row: i + 3,
          error:
            `Invalid duty time for ${staffName}: ` +
            `duty start time must be earlier than duty end time.`,
        });

        continue;
      }

      // ADD VALID DETAIL
      details.push({
        staff_id: staff.id,
        staff_code: staff.staff_code,
        warehouse_id: warehouse.id,
        remarks: row.remarks ? String(row.remarks).trim() : null,
        duty_start_time: dutyStartTime,
        duty_end_time: dutyEndTime,
        operational_start_time: null,
        operational_end_time: null,
        diff_outlet: null,
        add_ot: null,
        starting_time: null,
        ending_time: null,
        working_day_id: row.working_day,
        pos_logs_id: null,
      });

      // Remember which Excel row created this detail
      detailRows.set(details.length - 1, i);
    }

    if (!details.length) {
      return {
        inserted_count: 0,
        updated_count: 0,
        inserted_row_numbers: [],
        updated_row_numbers: [],
        success: [],
        errors,
      };
    }

    for (let detailIndex = 0; detailIndex < details.length; detailIndex++) {
      const rowIndex = detailRows.get(detailIndex);

      if (rowIndex === undefined) {
        continue;
      }

      const row = rows[rowIndex];

      const detail = details[detailIndex];

      const createScheduleDto: CreateScheduleHeaderDto = {
        schedule_date: scheduleDate,
        entry_no: 1,
        reason: null,
        shifting_day: null,
        details: [detail],
      };

      try {
        const result = await this.create(
          createScheduleDto,
          userId,
          accessKeyId,
        );

        const staffCode = String(row.staff_code).trim();
        const warehouseName = String(row.store).trim();
        const staff = staffMap.get(staffCode);

        success.push({
          row: rowIndex + 3,
          action: "inserted",
          message: "Schedule created successfully",
          data: {
            staff_name: staff
              ? `${staff.first_name} ${staff.last_name}`
              : staffCode,
            staff_code: staffCode,
            warehouse: {
              warehouse_name: warehouseName,
            },
            duty_start_date: row.duty_start_date,
            duty_start_time: row.duty_start_time,
            duty_end_date: row.duty_end_date,
            duty_end_time: row.duty_end_time,
            working_day: row.working_day,
            schedule_header_id: result.id,
          },
        });
      } catch (error) {
        let errorMessage = "Failed to create schedule";

        if (error instanceof BadRequestException) {
          const response = error.getResponse();

          if (typeof response === "string") {
            errorMessage = response;
          } else if (
            typeof response === "object" &&
            response !== null &&
            "message" in response
          ) {
            const message = (response as any).message;

            if (Array.isArray(message)) {
              errorMessage = message.join(", ");
            } else {
              errorMessage = String(message);
            }
          }
        } else if (error instanceof Error) {
          errorMessage = error.message;
        }

        try {
          const parsed = JSON.parse(errorMessage);

          if (parsed?.type === "SCHEDULE_CONFLICT") {
            errorMessage = parsed.message || errorMessage;

            errors.push({
              row: rowIndex + 3,
              error: errorMessage,
              conflict: parsed,
            });
          } else {
            errors.push({
              row: rowIndex + 3,
              error: errorMessage,
            });
          }
        } catch {
          errors.push({
            row: rowIndex + 3,
            error: errorMessage,
          });
        }
      }
    }

    return {
      inserted_count: success.filter((s) => s.action === "inserted").length,
      updated_count: 0,
      inserted_row_numbers: success
        .filter((s) => s.action === "inserted")
        .map((s) => s.row),
      updated_row_numbers: [],
      success,
      errors,
    };
  }

  private combineExcelDateTime(dateValue: any, timeValue: any): Date | null {
    if (
      dateValue === null ||
      dateValue === undefined ||
      timeValue === null ||
      timeValue === undefined
    ) {
      return null;
    }

    let year: number;
    let month: number;
    let day: number;

    if (typeof dateValue === "number") {
      // Excel serial date
      const parsedDate = XLSX.SSF.parse_date_code(dateValue);

      if (!parsedDate) {
        return null;
      }

      year = parsedDate.y;
      month = parsedDate.m;
      day = parsedDate.d;
    } else {
      const rawDateStr = String(dateValue).trim();

      const slashMatch = rawDateStr.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);

      const dashMatch = rawDateStr.match(/^(\d{1,2})-(\d{1,2})-(\d{4})$/);

      const isoMatch = rawDateStr.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);

      if (slashMatch) {
        month = Number(slashMatch[1]);
        day = Number(slashMatch[2]);
        year = Number(slashMatch[3]);
      } else if (dashMatch) {
        month = Number(dashMatch[1]);
        day = Number(dashMatch[2]);
        year = Number(dashMatch[3]);
      } else if (isoMatch) {
        year = Number(isoMatch[1]);
        month = Number(isoMatch[2]);
        day = Number(isoMatch[3]);
      } else {
        return null;
      }

      if (month < 1 || month > 12 || day < 1 || day > 31) {
        return null;
      }

      const testDate = new Date(year, month - 1, day);

      if (
        testDate.getFullYear() !== year ||
        testDate.getMonth() !== month - 1 ||
        testDate.getDate() !== day
      ) {
        return null;
      }
    }
    let hours: number;
    let minutes: number;
    let seconds: number;

    if (typeof timeValue === "number") {
      // Excel time serial
      const parsedTime = XLSX.SSF.parse_date_code(timeValue);

      if (!parsedTime) {
        return null;
      }

      hours = parsedTime.H;
      minutes = parsedTime.M;
      seconds = parsedTime.S;
    } else {
      const timeString = String(timeValue).trim();

      const timeMatch = timeString.match(
        /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?$/i,
      );

      if (!timeMatch) {
        return null;
      }

      hours = Number(timeMatch[1]);
      minutes = Number(timeMatch[2]);
      seconds = Number(timeMatch[3] || 0);

      const meridiem = timeMatch[4]?.toUpperCase();

      if (meridiem) {
        // 12-hour format
        if (hours < 1 || hours > 12) {
          return null;
        }

        if (meridiem === "AM" && hours === 12) {
          hours = 0;
        }

        if (meridiem === "PM" && hours !== 12) {
          hours += 12;
        }
      } else {
        // 24-hour format
        if (hours < 0 || hours > 23) {
          return null;
        }
      }
    }

    if (
      hours < 0 ||
      hours > 23 ||
      minutes < 0 ||
      minutes > 59 ||
      seconds < 0 ||
      seconds > 59
    ) {
      return null;
    }

    const resultDate = new Date(
      year,
      month - 1,
      day,
      hours,
      minutes,
      seconds,
      0,
    );

    if (isNaN(resultDate.getTime())) {
      return null;
    }

    return resultDate;
  }

  private checkIfNightShift(
    endTime: Date,
    scheduleDate: Date,
    startTime: Date,
  ): number {
    const schedDate = dayjs(scheduleDate).format("YYYY-MM-DD");

    const start = dayjs(startTime);
    const end = dayjs(endTime);

    const nightShiftTrigger = dayjs(`${schedDate} 17:00:00`);
    const nightShiftStart = dayjs(`${schedDate} 22:00:00`);

    const midnightShiftStart = dayjs(`${schedDate} 00:00:00`);
    const nightShiftEnd = dayjs(`${schedDate} 06:00:00`);

    const firstShiftStart = dayjs(`${schedDate} 06:00:00`);
    const firstShiftEnd = dayjs(`${schedDate} 14:00:00`);

    const secondShiftStart = dayjs(`${schedDate} 14:00:00`);
    const secondShiftEnd = dayjs(`${schedDate} 22:00:00`);

    // 1 = NIGHT SHIFT
    if (
      (start.isSame(nightShiftTrigger) || start.isAfter(nightShiftTrigger)) &&
      end.isAfter(nightShiftStart)
    ) {
      return 1;
    }

    // 00:00 - 05:59
    else if (
      (start.isSame(midnightShiftStart) || start.isAfter(midnightShiftStart)) &&
      start.isBefore(nightShiftEnd)
    ) {
      // 2 = EARLY FIRST SHIFT
      if (end.isSame(firstShiftEnd) || end.isAfter(firstShiftEnd)) {
        return 2;
      }

      // 1 = NIGHT SHIFT
      return 1;
    }

    // 06:00 - 13:59
    else if (
      (start.isSame(firstShiftStart) || start.isAfter(firstShiftStart)) &&
      start.isBefore(firstShiftEnd)
    ) {
      return 2;
    }

    // 14:00 - 22:00
    else if (
      (start.isSame(secondShiftStart) || start.isAfter(secondShiftStart)) &&
      (start.isSame(secondShiftEnd) || start.isBefore(secondShiftEnd))
    ) {
      return 3;
    }

    return 0;
  }

  private async checkDutyCount(
    transactionalEntityManager: EntityManager,
    staffId: number,
    scheduleDate: Date,
    excludeScheduleHeaderId?: number,
  ): Promise<boolean> {
    const query = transactionalEntityManager
      .getRepository(ScheduleDetail)
      .createQueryBuilder("detail")
      .innerJoin("detail.scheduleHeader", "header")
      .where("detail.staff_id = :staffId", { staffId })
      .andWhere("header.schedule_date = :scheduleDate", { scheduleDate })
      .andWhere("header.status_id != :cancelledStatusId", {
        cancelledStatusId: STATUS_IDS.CANCELLED,
      });

    if (excludeScheduleHeaderId) {
      query.andWhere("header.id != :excludeScheduleHeaderId", {
        excludeScheduleHeaderId,
      });
    }

    const existingRecord = await query.getOne();

    return !!existingRecord;
  }
}
