import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  UpdateDateColumn,
  ManyToOne,
  OneToMany,
  JoinColumn,
  Unique,
} from "typeorm";
import { Status } from "./Status";
import { User } from "./User";
import { AccessKey } from "./AccessKey";
import { Warehouse } from "./Warehouse";
import { Customer } from "./Customer";
import { MainAccountGroup } from "./MainAccountGroup";

@Entity("account_groups")
@Unique("UQ_account_group_name_access_key", [
  "account_group_name",
  "access_key_id",
])
export class AccountGroup {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 255 })
  account_group_name: string;

  @Column({ length: 50, nullable: true })
  account_group_abbr: string;

  @Column({ default: 1 })
  status_id: number;

  @Column({ nullable: true })
  access_key_id: number;

  @Column({ nullable: true })
  main_account_group_id?: number;

  @CreateDateColumn({ type: "timestamp" })
  created_at: Date;

  @UpdateDateColumn({ type: "timestamp" })
  modified_at: Date;

  @Column({ nullable: true })
  created_by: number;

  @Column({ nullable: true })
  updated_by: number;

  @ManyToOne(() => Status, { eager: false })
  @JoinColumn({ name: "status_id" })
  status: Status;

  @ManyToOne(() => User, { eager: false })
  @JoinColumn({ name: "created_by" })
  createdBy: User;

  @ManyToOne(() => User, { eager: false })
  @JoinColumn({ name: "updated_by" })
  updatedBy: User;

  @ManyToOne(() => AccessKey, { eager: false })
  @JoinColumn({ name: "access_key_id" })
  accessKey: AccessKey;

  @ManyToOne(
    () => MainAccountGroup,
    (mainAccountGroup) => mainAccountGroup.accountGroups,
    { eager: false, nullable: true },
  )
  @JoinColumn({ name: "main_account_group_id" })
  mainAccountGroup?: MainAccountGroup;

  @OneToMany(() => Warehouse, (warehouse) => warehouse.accountGroup)
  warehouses!: Warehouse[];

  @OneToMany(() => Customer, (customer) => customer.accountGroup)
  customers!: Customer[];
}
