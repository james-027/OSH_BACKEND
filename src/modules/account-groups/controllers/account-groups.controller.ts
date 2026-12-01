import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Patch,
  Body,
  Param,
  Query,
  ParseIntPipe,
  UseGuards,
  Request,
  UploadedFile,
  UseInterceptors,
  BadRequestException,
} from "@nestjs/common";
import { JwtAuthGuard } from "src/guards/jwt-auth.guard";
import { PermissionsGuard } from "src/guards/permissions.guard";
import { RequirePermissions } from "src/decorators/permissions.decorator";
import { AccountGroupsService } from "../services/account-groups.service";
import { CreateAccountGroupDto } from "../dto/CreateAccountGroupDto";
import { UpdateAccountGroupDto } from "../dto/UpdateAccountGroupDto";
import { BulkChangeAccountGroupStatusDto } from "../dto/BulkChangeAccountGroupStatusDto";
import { FileInterceptor, diskStorage } from "src/adapters";
import * as XLSX from "xlsx";
import * as fs from "fs";
import {
  excelFileFilter,
  FILE_SIZE_LIMITS,
  generateTimestampFilename,
} from "src/utils/file-upload.utils";
import {
  ExcelValidationConfig,
  normalizeKeysArray,
  validateAndFormatExcelRow,
} from "src/utils/excel-validation";
import { UserAuditTrailCreateService } from "src/modules/users/services/user-audit-trail-create.service";

@Controller("account-groups")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class AccountGroupsController {
  constructor(
    private readonly accountGroupsService: AccountGroupsService,
    private readonly auditTrailService: UserAuditTrailCreateService,
  ) {}

  @Get()
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "DATA ACCESS",
  })
  async findAll(
    @Request() req,
    @Query("status_id") statusId?: string,
    @Query("main_account_group_id") mainAccountGroupId?: string,
  ) {
    const accessKeyId = req.user?.current_access_key;
    const parsedStatusId = statusId ? parseInt(statusId, 10) : undefined;
    const parsedMainAccountGroupId = mainAccountGroupId
      ? parseInt(mainAccountGroupId, 10)
      : undefined;
    return this.accountGroupsService.findAll(
      accessKeyId,
      parsedStatusId,
      parsedMainAccountGroupId,
    );
  }

  @Get(":id")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: ["DATA ACCESS", "VIEW"],
  })
  async findOne(@Param("id", ParseIntPipe) id: number, @Request() req) {
    const accessKeyId = req.user?.current_access_key;
    return this.accountGroupsService.findOne(id, accessKeyId);
  }

  @Post()
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "ADD",
  })
  async create(@Body() createDto: CreateAccountGroupDto, @Request() req) {
    const userId = req.user.id;
    const accessKeyId = createDto.access_key_id || req.user?.current_access_key;
    return this.accountGroupsService.create(createDto, userId, accessKeyId);
  }

  @Put(":id")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "EDIT",
  })
  async update(
    @Param("id", ParseIntPipe) id: number,
    @Body() updateDto: UpdateAccountGroupDto,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = updateDto.access_key_id || req.user?.current_access_key;
    return this.accountGroupsService.update(id, updateDto, userId, accessKeyId);
  }

  /**
   * Soft delete endpoint - changes status to INACTIVE
   */
  @Delete(":id")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "CANCEL",
  })
  async remove(@Param("id", ParseIntPipe) id: number, @Request() req) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    return this.accountGroupsService.remove(id, userId, accessKeyId);
  }

  @Patch(":id/toggle-status-activate")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "ACTIVATE",
  })
  async activateStatus(@Param("id", ParseIntPipe) id: number, @Request() req) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    const group = await this.accountGroupsService.findOne(id, accessKeyId);
    if (group.status_id === 1) return group;
    return this.accountGroupsService.toggleStatus(id, userId, accessKeyId);
  }

  @Patch(":id/toggle-status-deactivate")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "DEACTIVATE",
  })
  async deactivateStatus(
    @Param("id", ParseIntPipe) id: number,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    const group = await this.accountGroupsService.findOne(id, accessKeyId);
    if (group.status_id === 2) return group;
    return this.accountGroupsService.toggleStatus(id, userId, accessKeyId);
  }

  /**
   * Bulk toggle status endpoint
   */
  @Post("/change-bulk-status")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: ["ACTIVATE", "DEACTIVATE"],
  })
  async toggleBulkStatus(
    @Body() bulkDto: BulkChangeAccountGroupStatusDto,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    return this.accountGroupsService.toggleBulkStatus(
      bulkDto.ids,
      bulkDto.status_id,
      userId,
      accessKeyId,
      bulkDto.undo_reason,
    );
  }

  /**
   * Bulk upload from Excel endpoint
   */
  @Post("/upload-excel")
  @RequirePermissions({
    module: ["ACCOUNT GROUPS", "TAKE OUT STORES", "BPLUS STORES"],
    action: "ADD",
  })
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: "./uploads/account-groups",
        filename: generateTimestampFilename,
      }),
      fileFilter: excelFileFilter,
      limits: { fileSize: FILE_SIZE_LIMITS.EXCEL_8MB },
    }),
  )
  async uploadExcel(@UploadedFile() file: Express.Multer.File, @Request() req) {
    if (!file) {
      throw new BadRequestException("No file uploaded or invalid file type.");
    }

    const workbook = XLSX.read(fs.readFileSync(file.path), { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    const sheet = workbook.Sheets[sheetName];
    const rawRows: any[] = XLSX.utils.sheet_to_json(sheet, { defval: null });
    const json = normalizeKeysArray(rawRows);
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;

    const excelValidationConfig: ExcelValidationConfig = {
      requiredFields: {
        "ACCOUNT GROUP NAME": { format: "trim" },
        "ACCOUNT GROUP ABBREVIATION": { format: "trim" },
      },
      optionalFields: {
        STATUS: { format: "uppercase-trim" },
        "MAIN ACCOUNT GROUP": { format: "trim" },
        "MAIN ACCOUNT GROUP ID": { format: "trim" },
      },
    };

    const records = json.map((row, idx) => {
      const formattedRow = validateAndFormatExcelRow(
        row,
        excelValidationConfig,
      );

      let status = null;
      if (typeof formattedRow["STATUS"] === "string") {
        const s = formattedRow["STATUS"];
        if (s === "ACTIVE" || s === "INACTIVE") status = s;
      }

      return {
        account_group_name: formattedRow["ACCOUNT GROUP NAME"],
        account_group_abbr:
          formattedRow["ACCOUNT GROUP ABBREVIATION"] ||
          formattedRow["ABBREVIATION"] ||
          formattedRow["ABBR"] ||
          null,
        main_account_group:
          formattedRow["MAIN ACCOUNT GROUP"] ||
          formattedRow["MAIN ACCOUNT GROUP ID"] ||
          null,
        status,
        __rowNum__: idx + 2,
      };
    });

    await this.auditTrailService.create(
      {
        service: "AccountGroupsController",
        method: "uploadExcel",
        raw_data: JSON.stringify(records).slice(0, 65535),
        description: `Bulk upload account groups from Excel. Rows: ${records.length}`,
        status_id: 1,
      },
      userId,
    );

    return this.accountGroupsService.bulkUploadFromExcel(
      records,
      userId,
      accessKeyId,
    );
  }
}
