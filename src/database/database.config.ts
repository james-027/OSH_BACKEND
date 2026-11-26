import { TypeOrmModuleOptions } from "@nestjs/typeorm";
import { DataSourceOptions } from "typeorm";
import { User } from "../entities/User";
import { Role } from "../entities/Role";
import { Status } from "../entities/Status";
import { Theme } from "../entities/Theme";
import { Module } from "../entities/Module";
import { Action } from "../entities/Action";
import { AccessKey } from "../entities/AccessKey";
import { Location } from "../entities/Location";
import { LocationType } from "../entities/LocationType";
import { Company } from "../entities/Company";
import { RoleActionPreset } from "../entities/RoleActionPreset";
import { RoleLocationPreset } from "../entities/RoleLocationPreset";
import { RoleWarehousePreset } from "../entities/RoleWarehousePreset";
import { RoleVendorPreset } from "../entities/RoleVendorPreset";
import { UserPermissions } from "../entities/UserPermissions";
import { UserLocations } from "../entities/UserLocations";
import { UserWarehouses } from "../entities/UserWarehouses";
import { UserVendors } from "../entities/UserVendor";
import { UserLoginSession } from "../entities/UserLoginSession";
import { Region } from "../entities/Region";
import { AuditForm } from "../entities/AuditForm";
import { AuditFormCategoryTypes } from "../entities/AuditFormCategoryTypes";
import { Brand } from "../entities/Brand";
import { BrandGroup } from "../entities/BrandGroup";
import { WarehouseType } from "../entities/WarehouseType";
import { Warehouse } from "../entities/Warehouse";
import { AccountGroup } from "../entities/AccountGroup";
import { MainAccountGroup } from "../entities/MainAccountGroup";
import { WarehouseDwhLog } from "../entities/WarehouseDwhLog";
import { Segment } from "../entities/Segment";
import { Position } from "../entities/Position";
import { Employee } from "../entities/Employee";
import { WarehouseHurdle } from "../entities/WarehouseHurdle";
import { WarehouseHurdleCategory } from "../entities/WarehouseHurdleCategory";
import { WarehouseEmployee } from "../entities/WarehouseEmployee";
import { UserAuditTrail } from "../entities/UserAuditTrail";
import { ItemCategory } from "../entities/ItemCategory";
import { Item } from "../entities/Item";
import { DwhLog } from "../entities/dwhLog";
import { WarehouseRate } from "../entities/WarehouseRate";
import { SalesTransaction } from "../entities/SalesTransaction";
import { SalesBudgetTransaction } from "../entities/SalesBudgetTransaction";
import { TransactionHeader } from "../entities/TransactionHeader";
import { TransactionDetail } from "../entities/TransactionDetail";
import { EmployeeLocation } from "../entities/EmployeeLocation";
import { ActionLog } from "../entities/ActionLog";
import { Notification } from "../entities/Notification";
import { NotificationMatrix } from "../entities/NotificationMatrix";
import { NotificationMatrixRecipient } from "../entities/NotificationMatrixRecipient";
import { NotificationRecipient } from "../entities/NotificationRecipient";
import { ApiKey } from "../entities/ApiKey";
import { ApiAuthAccess } from "../entities/ApiAuthAccess";
import { ApiLogs } from "../entities/ApiLogs";
import { ReminderType } from "../entities/ReminderType";
import { RequirementType } from "../entities/RequirementType";
import { RenewalType } from "../entities/RenewalType";
import { Requirement } from "../entities/Requirement";
import { RequirementReminder } from "../entities/RequirementReminder";
import { WarehouseRequirement } from "../entities/WarehouseRequirement";
import { WarehouseRequirementDue } from "../entities/WarehouseRequirementDue";
import { WarehouseRequirementStart } from "../entities/WarehouseRequirementStart";
import { SyncLog } from "../entities/syncLog";
import { ReqTransactionHeader } from "../entities/ReqTransactionHeader";
import { ReqTransactionDetail } from "../entities/ReqTransactionDetail";
import { ReqTransactionDue } from "../entities/ReqTransactionDue";
import { System } from "../entities/System";
import { SystemAccessKey } from "../entities/SystemAccessKey";
import { TransactionSequence } from "../entities/TransactionSequence";
import { LocationHurdleCategory } from "../entities/LocationHurdleCategory";
import { LocationHurdle } from "../entities/LocationHurdle";
import { SystemDocumentation } from "../entities/SystemDocumentation";
import { Profitcenter } from "../entities/Profitcenter";
import { Supplier } from "../entities/Supplier";
import { DebitAdviceGLAccounts } from "../entities/DebitAdviceGLAccounts";
import { DebitAdviceCategory } from "../entities/DebitAdviceCategory";
import { DebitAdvice_header } from "../entities/DebitAdviceHeader";
import { DebitAdviceLine } from "../entities/DebitAdviceItems";
import { DebitAdviceGLItems } from "../entities/DebitAdviceGLItems";
import { Category } from "../entities/Category";
import { CategoryType } from "../entities/CategoryType";
import { AuditFormDetails } from "../entities/AuditFormDetails";
import { AuditFormDetailsHistory } from "../entities/AuditFormDetailsHistory";
import { Vendor } from "../entities/Vendor";
import { Staff } from "../entities/Staff";
import { StaffVendorSalary } from "../entities/StaffVendorSalary";
import { StaffBrand } from "../entities/StaffBrand";
import { StaffCategoryType } from "../entities/StaffCategoryType";
import { StaffWarehouse } from "../entities/StaffWarehouse";
import { ApprovalStagesList } from "../entities/ApprovalStagesList";
import { ApprovalMatrix } from "../entities/ApprovalMatrix";
import { ApprovalMatrixDetails } from "../entities/ApprovalMatrixDetails";
import { ApprovalMatrixLevels } from "../entities/ApprovalMatrixLevels";
import { EmailNotificationMatrix } from "../entities/EmailNotificationMatrix";
import { EmailNotificationMatrixDetails } from "../entities/EmailNotificationMatrixDetails";
import { EmailNotificationMatrixRecipients } from "../entities/EmailNotificationMatrixRecipients";
import { GLAccounts } from "../entities/GLAccounts";
import { DocumentPostingLog } from "../entities/DocumentPostingLog";
import { TransactionAttachment } from "../entities/TransactionAttachment";
import { StaffHistory } from "../entities/StaffHistory";
import { StaffTraining } from "../entities/StaffTrainings";
import { Training } from "../entities/Training";
import { StaffSalary } from "../entities/StaffSalary";
import { StaffTransfers } from "../entities/StaffTransfers";
import { EmailQueue } from "../entities/EmailQueue";
import { PosAvailability } from "../entities/PosAvailability";
import { MasterDataSyncLog } from "../entities/MasterDataSyncLog";
import { ScheduleHeader } from "../entities/ScheduleHeader";
import { ScheduleDetail } from "../entities/ScheduleDetails";
import { ScheduleHeaderHistory } from "../entities/ScheduleHeaderHistory";
import { WorkingDay } from "../entities/WorkingDay";
import { CalendarHoliday } from "../entities/CalendarHoliday";
import { LogsType } from "../entities/LogsType";
import { ActualLogsHeader } from "../entities/ActualLogsHeader";
import { ActualLogsDetail } from "../entities/ActualLogsDetail";
import { PayrollInvoice } from "../entities/PayrollInvoice";
import { PayrollDetails } from "../entities/PayrollDetails";
import { PayrollHeader } from "../entities/PayrollHeader";
import { TimeKeepingConfig } from "../entities/TimeKeepingConfig";
import { SssConfigs } from "../entities/SssConfig";
import { WarehouseBudgetHour } from "../entities/WarehouseBudgetHour";
import { WarehouseSalary } from "../entities/WarehouseSalary";
import { PayrollLog } from "../entities/PayrollLog";
import { BillingType } from "../entities/BillingType";
import { CrewHubSystem } from "../entities/CrewHubSystem";
import { LearningMaterial } from "../entities/LearningMaterial";
import { LearningMaterialType } from "../entities/LearningMaterialType";
import { Customer } from "../entities/Customer";
import { WeighInLine } from "../entities/WeighInItems";
import { WeighIn_header } from "../entities/WeighInHeader";
import { SalesTerritory } from "../entities/SalesTerritory";
import { SignatoryType } from "../entities/SignatoryTypes";
import { SignatoryDetail } from "../entities/SignatoryDetails";
import { SignatoryHeader } from "../entities/SignatoryHeader";

// All entities in one place for easy maintenance
export const entities = [
  User,
  Role,
  Status,
  Theme,
  Module,
  Action,
  AccessKey,
  Location,
  LocationType,
  Company,
  RoleActionPreset,
  RoleLocationPreset,
  RoleWarehousePreset,
  RoleVendorPreset,
  UserPermissions,
  UserLocations,
  UserWarehouses,
  UserVendors,
  UserLoginSession,
  Region,
  AuditForm,
  AuditFormCategoryTypes,
  Brand,
  BrandGroup,
  WarehouseType,
  Warehouse,
  AccountGroup,
  MainAccountGroup,
  WarehouseDwhLog,
  Segment,
  Position,
  Employee,
  WarehouseHurdle,
  WarehouseHurdleCategory,
  WarehouseEmployee,
  UserAuditTrail,
  ItemCategory,
  Item,
  DwhLog,
  WarehouseRate,
  SalesTransaction,
  SalesBudgetTransaction,
  TransactionHeader,
  TransactionDetail,
  EmployeeLocation,
  ActionLog,
  Notification,
  NotificationMatrix,
  NotificationMatrixRecipient,
  NotificationRecipient,
  ApiKey,
  ApiAuthAccess,
  ApiLogs,
  ReminderType,
  RequirementType,
  RenewalType,
  Requirement,
  RequirementReminder,
  WarehouseRequirement,
  WarehouseRequirementDue,
  WarehouseRequirementStart,
  SyncLog,
  ReqTransactionHeader,
  ReqTransactionDetail,
  ReqTransactionDue,
  System,
  SystemAccessKey,
  TransactionSequence,
  LocationHurdle,
  LocationHurdleCategory,
  SystemDocumentation,
  Category,
  CategoryType,
  AuditFormDetails,
  AuditFormDetailsHistory,
  Vendor,
  Staff,
  StaffVendorSalary,
  StaffBrand,
  StaffCategoryType,
  StaffWarehouse,
  Profitcenter,
  Supplier,
  DebitAdviceCategory,
  DebitAdviceGLAccounts,
  DebitAdvice_header,
  DebitAdviceLine,
  DebitAdviceGLItems,
  ApprovalStagesList,
  GLAccounts,
  ApprovalMatrix,
  ApprovalMatrixDetails,
  ApprovalMatrixLevels,
  EmailNotificationMatrix,
  EmailNotificationMatrixDetails,
  EmailNotificationMatrixRecipients,
  DocumentPostingLog,
  TransactionAttachment,
  StaffTraining,
  Training,
  StaffHistory,
  StaffSalary,
  StaffTransfers,
  EmailQueue,
  PosAvailability,
  MasterDataSyncLog,
  ScheduleHeader,
  ScheduleDetail,
  ScheduleHeaderHistory,
  WorkingDay,
  CalendarHoliday,
  ActualLogsDetail,
  ActualLogsHeader,
  LogsType,
  PayrollInvoice,
  PayrollDetails,
  PayrollHeader,
  TimeKeepingConfig,
  SssConfigs,
  WarehouseBudgetHour,
  WarehouseSalary,
  PayrollLog,
  BillingType,
  CrewHubSystem,
  LearningMaterial,
  LearningMaterialType,
  Customer,
  WeighInLine,
  WeighIn_header,
  SignatoryHeader,
  SignatoryType,
  SignatoryDetail,
  SalesTerritory,
];

// Base configuration shared between NestJS and TypeORM CLI
export const baseConfig = {
  type: "mysql" as const,
  host: process.env.DB_HOST || "localhost",
  port: parseInt(process.env.DB_PORT, 10) || 3306,
  username: process.env.DB_USERNAME || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_DATABASE || "xxx",
  // logging: process.env.NODE_ENV === "development",
  logging: false, // Disable SQL query logging
  entities,
};

// Configuration for NestJS TypeOrmModule
export const databaseConfig: TypeOrmModuleOptions = {
  ...baseConfig,
  synchronize: false, // Keep false to preserve existing data
  autoLoadEntities: false, // We explicitly define entities
  migrations: ["dist/migrations/**/*.js"], // Compiled JS files for runtime
  migrationsTableName: "migrations",
  migrationsRun: false, // Don't auto-run migrations on app start
};

// Configuration for TypeORM CLI (migrations)
export const migrationConfig: DataSourceOptions = {
  ...baseConfig,
  synchronize: false, // Always false for migrations
  migrations: ["src/migrations/**/*.ts"], // Source TS files for CLI
  migrationsTableName: "migrations",
};
