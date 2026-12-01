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
import { AccountGroup } from "./AccountGroup";

@Entity("main_account_groups")
@Unique("UQ_main_account_group_name_access_key", [
  "main_account_group_name",
  "access_key_id",
])
export class MainAccountGroup {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ length: 255 })
  main_account_group_name: string;

  @Column({ length: 50, nullable: true })
  main_account_group_abbr: string;

  @Column({ default: 1 })
  status_id: number;

  @Column({ nullable: true })
  access_key_id: number;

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

  @OneToMany(() => AccountGroup, (accountGroup) => accountGroup.mainAccountGroup)
  accountGroups!: AccountGroup[];
}
