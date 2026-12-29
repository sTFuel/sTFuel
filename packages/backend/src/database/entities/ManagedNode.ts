import { Entity, PrimaryGeneratedColumn, Column, CreateDateColumn, UpdateDateColumn, ManyToOne, JoinColumn, Index } from 'typeorm';
import { Address } from './Address';
import { Server } from './Server';

@Entity('managed_nodes')
@Index(['addressId'], { unique: true })
@Index(['serverId'])
@Index(['isRunning'])
export class ManagedNode {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ unique: true })
  addressId: number;

  @ManyToOne(() => Address)
  @JoinColumn({ name: 'addressId' })
  address: Address;

  /** null for external nodes, which no Edge Node Manager controls */
  @Column({ type: 'int', nullable: true })
  serverId: number | null;

  @ManyToOne(() => Server, { nullable: true })
  @JoinColumn({ name: 'serverId' })
  server: Server | null;

  @Column()
  nodeId: string;

  @Column({ type: 'jsonb', nullable: true })
  keystore: object | null;

  @Column({ type: 'text', nullable: true })
  summary: string | null;

  /** Edge node RPC used to monitor external nodes; managed nodes are checked through their server */
  @Column({ type: 'text', nullable: true })
  rpcUrl: string | null;

  @Column({ default: false })
  isRunning: boolean;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}

