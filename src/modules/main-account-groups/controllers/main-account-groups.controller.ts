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
import { MainAccountGroupsService } from "../services/main-account-groups.service";
import { CreateMainAccountGroupDto } from "../dto/CreateMainAccountGroupDto";
import { UpdateMainAccountGroupDto } from "../dto/UpdateMainAccountGroupDto";
import { BulkChangeMainAccountGroupStatusDto } from "../dto/BulkChangeMainAccountGroupStatusDto";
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

@Controller("main-account-groups")
@UseGuards(JwtAuthGuard, PermissionsGuard)
export class MainAccountGroupsController {
  constructor(
    private readonly mainAccountGroupsService: MainAccountGroupsService,
    private readonly auditTrailService: UserAuditTrailCreateService,
  ) {}

  @Get()
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["DATA ACCESS", "VIEW"],
  })
  async findAll(@Request() req, @Query("status_id") statusId?: string) {
    const accessKeyId = req.user?.current_access_key;
    const parsedStatusId = statusId ? parseInt(statusId, 10) : undefined;
    return this.mainAccountGroupsService.findAll(accessKeyId, parsedStatusId);
  }

  @Get(":id")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["DATA ACCESS", "VIEW"],
  })
  async findOne(@Param("id", ParseIntPipe) id: number, @Request() req) {
    const accessKeyId = req.user?.current_access_key;
    return this.mainAccountGroupsService.findOne(id, accessKeyId);
  }

  @Post()
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["ADD", "POST"],
  })
  async create(
    @Body() createDto: CreateMainAccountGroupDto,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId =
      createDto.access_key_id || req.user?.current_access_key;
    return this.mainAccountGroupsService.create(createDto, userId, accessKeyId);
  }

  @Put(":id")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: "EDIT",
  })
  async update(
    @Param("id", ParseIntPipe) id: number,
    @Body() updateDto: UpdateMainAccountGroupDto,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId =
      updateDto.access_key_id || req.user?.current_access_key;
    return this.mainAccountGroupsService.update(
      id,
      updateDto,
      userId,
      accessKeyId,
    );
  }

  /**
   * Soft delete endpoint - changes status to INACTIVE
   */
  @Delete(":id")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["CANCEL", "EDIT", "DEACTIVATE"],
  })
  async remove(@Param("id", ParseIntPipe) id: number, @Request() req) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    return this.mainAccountGroupsService.remove(id, userId, accessKeyId);
  }

  @Patch(":id/toggle-status-activate")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["ACTIVATE", "EDIT"],
  })
  async activateStatus(
    @Param("id", ParseIntPipe) id: number,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    const group = await this.mainAccountGroupsService.findOne(id, accessKeyId);
    if (group.status_id === 1) return group;
    return this.mainAccountGroupsService.toggleStatus(id, userId, accessKeyId);
  }

  @Patch(":id/toggle-status-deactivate")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["DEACTIVATE", "EDIT"],
  })
  async deactivateStatus(
    @Param("id", ParseIntPipe) id: number,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    const group = await this.mainAccountGroupsService.findOne(id, accessKeyId);
    if (group.status_id === 2) return group;
    return this.mainAccountGroupsService.toggleStatus(id, userId, accessKeyId);
  }

  /**
   * Bulk toggle status endpoint
   */
  @Post("/change-bulk-status")
  @RequirePermissions({
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["POST", "APPROVE", "EDIT"],
  })
  async toggleBulkStatus(
    @Body() bulkDto: BulkChangeMainAccountGroupStatusDto,
    @Request() req,
  ) {
    const userId = req.user.id;
    const accessKeyId = req.user?.current_access_key;
    return this.mainAccountGroupsService.toggleBulkStatus(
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
    module: [
      "MAIN ACCOUNT GROUPS",
      "ACCOUNT GROUPS",
      "TAKE OUT STORES",
      "BPLUS STORES",
    ],
    action: ["ADD", "POST"],
  })
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({
        destination: "./uploads/main-account-groups",
        filename: generateTimestampFilename,
      }),
      fileFilter: excelFileFilter,
      limits: { fileSize: FILE_SIZE_LIMITS.EXCEL_8MB },
    }),
  )
  async uploadExcel(
    @UploadedFile() file: Express.Multer.File,
    @Request() req,
  ) {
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
        "MAIN ACCOUNT GROUP NAME": { format: "trim" },
      },
      optionalFields: {
        "MAIN ACCOUNT GROUP ABBREVIATION": { format: "trim" },
        ABBREVIATION: { format: "trim" },
        ABBR: { format: "trim" },
        STATUS: { format: "uppercase-trim" },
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
        main_account_group_name: formattedRow["MAIN ACCOUNT GROUP NAME"],
        main_account_group_abbr:
          formattedRow["MAIN ACCOUNT GROUP ABBREVIATION"] ||
          formattedRow["ABBREVIATION"] ||
          formattedRow["ABBR"] ||
          null,
        status,
        __rowNum__: idx + 2,
      };
    });

    await this.auditTrailService.create(
      {
        service: "MainAccountGroupsController",
        method: "uploadExcel",
        raw_data: JSON.stringify(records).slice(0, 65535),
        description: `Bulk upload main account groups from Excel. Rows: ${records.length}`,
        status_id: 1,
      },
      userId,
    );

    return this.mainAccountGroupsService.bulkUploadFromExcel(
      records,
      userId,
      accessKeyId,
    );
  }
}
