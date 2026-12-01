import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  ManyToOne,
  JoinColumn,
  CreateDateColumn,
  UpdateDateColumn,
  Unique,
  OneToMany,
} from "typeorm";
import { WarehouseType } from "./WarehouseType";
import { Location } from "./Location";
import { Segment } from "./Segment";
import { Status } from "./Status";
import { User } from "./User";
import { AccessKey } from "./AccessKey";
import { WarehouseRequirement } from "./WarehouseRequirement";
import { ReqTransactionHeader } from "./ReqTransactionHeader";
import { PosAvailability } from "./PosAvailability";
import { Profitcenter } from "./Profitcenter";
import { SalesTerritory } from "./SalesTerritory";
import { UserWarehouses } from "./UserWarehouses";
import { RoleWarehousePreset } from "./RoleWarehousePreset";
import { Brand } from "./Brand";
import { AccountGroup } from "./AccountGroup";

@Entity("warehouses")
@Unique("UQ_warehouse_name_ifs_code", [
  "warehouse_name",
  "warehouse_ifs",
  "warehouse_code",
])
export class Warehouse {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 255 })
  warehouse_name: string;

  @Column({ length: 100 })
  warehouse_ifs: string;

  @Column({ length: 100 })
  warehouse_code: string;

  @Column()
  warehouse_type_id: number;

  @Column()
  location_id: number;

  @Column()
  segment_id: number;

  @Column({ length: 255 })
  address: string;

  @Column({ default: 1 })
  status_id: number;

  @Column({ nullable: true })
  created_by: number;

  @Column({ nullable: true })
  updated_by: number;

  @Column({ nullable: true })
  access_key_id: number;

  @Column({ default: 8 })
  rem_status_id: number;

  @Column({ nullable: true })
  pos_availability_id: number;

  @Column({ nullable: true })
  profit_center_id: number;

  @Column({ nullable: true })
  sales_territory_id: number;

  @Column({ nullable: true })
  account_group_id: number;

  @Column({ type: "decimal", precision: 10, scale: 2, default: 0 })
  allowance: number;

  @CreateDateColumn({ type: "timestamp" })
  created_at: Date;

  @UpdateDateColumn({ type: "timestamp" })
  modified_at: Date;

  @Column({ type: "date", nullable: true })
  start_operation: Date;

  @Column({ type: "date", nullable: true })
  end_operation: Date;

  @Column({ type: "time", nullable: true })
  starting_time: string;

  @Column({ type: "time", nullable: true })
  ending_time: string;

  @Column({ type: "decimal", precision: 10, scale: 2, nullable: true })
  allowed_geofence: number;

  @Column({ type: "boolean", nullable: true, default: false })
  restrict_geofence: boolean | number;

  @Column({
    type: "decimal",
    precision: 10,
    scale: 6,
    nullable: true,
  })
  latitude: number;

  @Column({
    type: "decimal",
    precision: 10,
    scale: 6,
    nullable: true,
  })
  longitude: number;

  @ManyToOne(() => WarehouseType, { eager: false })
  @JoinColumn({ name: "warehouse_type_id" })
  warehouseType: WarehouseType;

  @ManyToOne(() => PosAvailability, { eager: false })
  @JoinColumn({ name: "pos_availability_id" })
  posAvailability: PosAvailability;

  @ManyToOne(() => Location, { eager: false })
  @JoinColumn({ name: "location_id" })
  location: Location;

  @ManyToOne(() => Segment, { eager: false })
  @JoinColumn({ name: "segment_id" })
  segment: Segment;

  @ManyToOne(() => Status, { eager: false })
  @JoinColumn({ name: "status_id" })
  status: Status;

  @ManyToOne(() => Status, {
    eager: false,
    onDelete: "RESTRICT",
    onUpdate: "CASCADE",
  })
  @JoinColumn({ name: "rem_status_id" })
  remStatus: Status;

  @ManyToOne(() => User, { eager: false })
  @JoinColumn({ name: "created_by" })
  createdBy: User;

  @ManyToOne(() => User, { eager: false })
  @JoinColumn({ name: "updated_by" })
  updatedBy: User;

  @ManyToOne(() => AccessKey, { eager: false })
  @JoinColumn({ name: "access_key_id" })
  accessKey: AccessKey;

  @ManyToOne(() => Profitcenter, { eager: false })
  @JoinColumn({ name: "profit_center_id" })
  profitCenter: Profitcenter;

  @ManyToOne(() => SalesTerritory, { eager: false })
  @JoinColumn({ name: "sales_territory_id" })
  salesTerritory: SalesTerritory;

  @ManyToOne(() => AccountGroup, (accountGroup) => accountGroup.warehouses, {
    eager: false,
    nullable: true,
    onDelete: "RESTRICT",
    onUpdate: "CASCADE",
  })
  @JoinColumn({ name: "account_group_id" })
  accountGroup: AccountGroup;

  @OneToMany(
    () => WarehouseRequirement,
    (warehouseRequirement) => warehouseRequirement.warehouse,
  )
  warehouseRequirements!: WarehouseRequirement[];

  @OneToMany(
    () => ReqTransactionHeader,
    (reqTransactionHeader) => reqTransactionHeader.warehouse,
  )
  reqTransactionHeaders!: ReqTransactionHeader[];

  @OneToMany(() => UserWarehouses, (userWarehouses) => userWarehouses.warehouse)
  userWarehouses!: UserWarehouses[];

  @OneToMany(
    () => RoleWarehousePreset,
    (roleWarehousePreset) => roleWarehousePreset.warehouse,
  )
  roleWarehousePresets!: RoleWarehousePreset[];
}
