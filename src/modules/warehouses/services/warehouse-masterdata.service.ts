import { Injectable, Logger } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import axios from "axios";
import { Repository, DataSource } from "typeorm";

import { Warehouse } from "src/entities/Warehouse";
import { Location } from "src/entities/Location";

@Injectable()
export class WarehouseMasterDataService {
  private readonly logger = new Logger(WarehouseMasterDataService.name);

  constructor(
    @InjectRepository(Warehouse)
    private readonly warehouseRepository: Repository<Warehouse>,
    @InjectRepository(Location)
    private readonly locationRepository: Repository<Location>,
    private readonly dataSource: DataSource,
  ) {}

  /** Normalize a value for comparison: null/undefined → "", trimmed string. */
  private norm(value: unknown): string {
    return (value ?? "").toString().trim();
  }

  async syncWarehouses(batchSize?: number) {
    const result = {
      inserted: 0,
      updated: 0,
      skipped: 0,
      skippedInvalidGroup: 0,
      skippedLocation: 0,
      errors: 0,
    };

    try {
      // -----------------------------------------
      // STEP 1: Fetch data from external API
      // -----------------------------------------
      const requestBody = {
        userid: process.env.BOS_USER,
        jwt: process.env.BOS_JWT,
      };

      const response = await axios.post(
        `${process.env.BOS_Master_Server}/master/syncwarehousestoctgi-osh.php`,
        requestBody,
        {
          headers: {
            "Content-Type": "application/json",
          },
        },
      );

      if (response.data?.success === false) {
        throw new Error(response.data?.message || "Failed to fetch warehouses.");
      }

      const rawPayload = response.data?.data || response.data;
      const apiWarehouses = Array.isArray(rawPayload?.warehouses)
        ? rawPayload.warehouses
        : [];

      if (apiWarehouses.length === 0) {
        this.logger.warn("No warehouse records returned.");
        return result;
      }

      this.logger.log(`Retrieved ${apiWarehouses.length} warehouse records.`);

      // -----------------------------------------
      // STEP 2: Load lookup tables & existing warehouses ONCE
      // -----------------------------------------
      const warehouseTypes: { id: number; warehouse_type_abbr: string }[] =
        await this.dataSource.query(
          `SELECT id, warehouse_type_abbr FROM warehouse_types WHERE status_id = 1`,
        );

      const typeMap = new Map<string, number>();
      warehouseTypes.forEach((type) => {
        const abbr = this.norm(type.warehouse_type_abbr).toUpperCase();
        if (abbr) {
          typeMap.set(abbr, type.id);
        }
      });

      const existingLocations = await this.locationRepository.find({
        select: ["id", "location_name", "location_abbr"],
      });

      const locationNameMap = new Map<string, number>();
      const locationAbbrMap = new Map<string, number>();

      existingLocations.forEach((loc) => {
        const name = this.norm(loc.location_name).toUpperCase();
        const abbr = this.norm(loc.location_abbr).toUpperCase();

        if (name) {
          locationNameMap.set(name, loc.id);
        }
        if (abbr) {
          locationAbbrMap.set(abbr, loc.id);
        }
      });

      const existingWarehouses = await this.warehouseRepository.find();

      const warehouseMap = new Map<string, Warehouse>(
        existingWarehouses
          .filter((item) => this.norm(item.warehouse_code))
          .map((item) => [
            this.norm(item.warehouse_code).toUpperCase(),
            item,
          ]),
      );

      // -----------------------------------------
      // STEP 3: Prepare batch arrays
      // -----------------------------------------
      const inserts: Warehouse[] = [];
      const updates: Warehouse[] = [];
      const updatedIds = new Set<number>();
      const insertedCodes = new Set<string>();
      const updatedLog: string[] = [];
      const insertedLog: string[] = [];

      for (const item of apiWarehouses) {
        try {
          const warehouseCode = this.norm(item.warehouse ?? item.WAREHOUSE);
          const normalizedCode = warehouseCode.toUpperCase();
          const warehouseName = this.norm(
            item.warehousename ?? item.WAREHOUSENAME,
          );
          const warehouseIfs = this.norm(
            item.u_profitcenter ?? item.U_PROFITCENTER,
          );
          const statusId = Number(item.u_status ?? item.U_STATUS) || 1;

          if (!warehouseCode) {
            result.skipped++;
            continue;
          }

          // Validate warehouse_type_id from u_group
          const groupAbbr = this.norm(item.u_group ?? item.U_GROUP).toUpperCase();
          const warehouseTypeId = typeMap.get(groupAbbr);

          if (!warehouseTypeId) {
            result.skippedInvalidGroup++;
            result.skipped++;
            continue;
          }

          // Validate location_id: check location_name first, then fallback to location_abbr
          const rawRegion = this.norm(item.u_region ?? item.U_REGION);
          const isEmptyRegion =
            !rawRegion || rawRegion.toUpperCase() === "NULL";
          const normalizedRegion = isEmptyRegion
            ? "NOT APPLICABLE"
            : rawRegion.toUpperCase();

          const locationId =
            locationNameMap.get(normalizedRegion) ??
            locationAbbrMap.get(normalizedRegion);

          if (!locationId) {
            this.logger.error(
              `Location not found for region: ${normalizedRegion}`,
            );
            result.skippedLocation++;
            result.skipped++;
            continue;
          }

          // Match by warehouse_code
          const existing = warehouseMap.get(normalizedCode);

          if (existing) {
            const changes: string[] = [];

            if (this.norm(existing.warehouse_code) !== warehouseCode) {
              changes.push(
                `warehouse_code: "${existing.warehouse_code}" -> "${warehouseCode}"`,
              );
              existing.warehouse_code = warehouseCode;
            }

            if (this.norm(existing.warehouse_name) !== warehouseName) {
              changes.push(
                `warehouse_name: "${existing.warehouse_name}" -> "${warehouseName}"`,
              );
              existing.warehouse_name = warehouseName;
            }

            if (this.norm(existing.warehouse_ifs) !== warehouseIfs) {
              changes.push(
                `warehouse_ifs: "${existing.warehouse_ifs}" -> "${warehouseIfs}"`,
              );
              existing.warehouse_ifs = warehouseIfs;
            }

            if (Number(existing.warehouse_type_id) !== warehouseTypeId) {
              changes.push(
                `warehouse_type_id: "${existing.warehouse_type_id}" -> "${warehouseTypeId}"`,
              );
              existing.warehouse_type_id = warehouseTypeId;
            }

            if (Number(existing.location_id) !== locationId) {
              changes.push(
                `location_id: "${existing.location_id}" -> "${locationId}"`,
              );
              existing.location_id = locationId;
            }

            if (Number(existing.status_id) !== statusId) {
              changes.push(
                `status_id: "${existing.status_id}" -> "${statusId}"`,
              );
              existing.status_id = statusId;
            }

            if (changes.length > 0) {
              if (!updatedIds.has(existing.id)) {
                existing.modified_at = new Date();
                updates.push(existing);
                updatedIds.add(existing.id);
                updatedLog.push(
                  `Warehouse ${existing.id} (${existing.warehouse_code}) changed: ${changes.join(", ")}`,
                );
                result.updated++;
              }
            } else {
              result.skipped++;
            }
          } else {
            // Prevent duplicate inserts from the same API payload
            if (insertedCodes.has(normalizedCode)) {
              result.skipped++;
              continue;
            }

            insertedCodes.add(normalizedCode);
            inserts.push(
              this.warehouseRepository.create({
                warehouse_name: warehouseName,
                warehouse_ifs: warehouseIfs,
                warehouse_code: warehouseCode,
                warehouse_type_id: warehouseTypeId,
                location_id: locationId,
                segment_id: 11,
                address: "",
                status_id: statusId,
                created_by: null,
                updated_by: null,
                access_key_id: 2,
                rem_status_id: 8,
                pos_availability_id: null,
                allowance: 0,
                created_at: new Date(),
                modified_at: new Date(),
                start_operation: null,
                end_operation: null,
                starting_time: null,
                ending_time: null,
                latitude: null,
              }),
            );

            insertedLog.push(`${warehouseCode} (${warehouseName})`);
            result.inserted++;
          }
        } catch (err) {
          result.errors++;
          this.logger.error(
            `Failed processing warehouse ${item?.warehouse ?? item?.WAREHOUSE}: ${
              err instanceof Error ? err.message : String(err)
            }`,
          );
        }
      }

      // Get all warehouse codes returned from BOS
      const bosWarehouseCodes = new Set(
        apiWarehouses
          .map((row) => this.norm(row.warehouse ?? row.WAREHOUSE).toUpperCase())
          .filter((code) => !!code),
      );

      // Mark OSH records that no longer exist in BOS as Inactive (status_id = 14)
      for (const existing of existingWarehouses) {
        const existsInBos = bosWarehouseCodes.has(
          this.norm(existing.warehouse_code).toUpperCase(),
        );

        if (!existsInBos && Number(existing.status_id) !== 14) {
          const previousStatus = existing.status_id;
          existing.status_id = 14;
          existing.modified_at = new Date();

          if (!updatedIds.has(existing.id)) {
            updates.push(existing);
            updatedIds.add(existing.id);
            updatedLog.push(
              `Warehouse ${existing.id} (${existing.warehouse_code}) changed: status_id: "${previousStatus}" -> "14"`,
            );
            result.updated++;
          }
        }
      }

      // -----------------------------------------
      // STEP 4: Save changes to OSH database
      // -----------------------------------------
      if (inserts.length > 0) {
        await this.warehouseRepository.save(inserts, {
          chunk: batchSize || 1000,
        });
      }

      if (updates.length > 0) {
        await this.warehouseRepository.save(updates, {
          chunk: batchSize || 1000,
        });
      }

      this.logger.log(
        `Warehouse Updated (${updatedLog.length}):` +
          (updatedLog.length
            ? "\n" + updatedLog.map((line) => `  - ${line}`).join("\n")
            : " none"),
      );

      this.logger.log(
        `Warehouse Inserted (${insertedLog.length}):` +
          (insertedLog.length
            ? "\n" + insertedLog.map((code) => `  - ${code}`).join("\n")
            : " none"),
      );

      return result;
    } catch (error) {
      this.logger.error(
        `Warehouse sync failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );

      return result;
    }
  }

  async findAll() {
    return this.warehouseRepository
      .createQueryBuilder("warehouse")
      .innerJoin("warehouse.warehouseType", "warehouseType")
      .select([
        "warehouse.warehouse_name",
        "warehouse.warehouse_ifs",
        "warehouse.warehouse_code",
        "warehouse.warehouse_type_id",
      ])
      .where("warehouseType.warehouse_type_abbr IN (:...abbrs)", {
        abbrs: ["CG", "IBG"],
      })
      .orderBy("warehouse.id", "ASC")
      .getMany();
  }
}
