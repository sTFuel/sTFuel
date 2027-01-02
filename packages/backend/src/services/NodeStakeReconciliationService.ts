import fetch from 'node-fetch';
import { IsNull, Not } from 'typeorm';
import AppDataSource from '../database/data-source';
import { ManagedNode } from '../database/entities/ManagedNode';
import { config } from '../config/environment';
import { ContractManager } from '../contracts/contracts';

/**
 * Reconciles what the NodeManager contract believes it has staked on each edge
 * node against the node's actual stake on the Theta base layer.
 *
 * The NodeManager only tracks its own deposits. Edge-node staking on Theta is
 * open to anyone, so a node can hold stake from sources other than the
 * NodeManager. Because each node has a fixed capacity, such extra stake eats
 * into the room the NodeManager still expects to have; the next automatic stake
 * into that node would then be rejected by the base layer and revert. This
 * service surfaces that mismatch so an admin can pause staking and deactivate
 * the affected node before it blocks deposits and redemptions.
 */

export type NodeStakeStatus = 'ok' | 'outside_stake' | 'at_risk' | 'unknown';

/** Capacity in whole TFuel for each on-chain NodeType (1..5); 0 = None/unknown. */
const CAPACITY_TFUEL_BY_TYPE: Record<number, bigint> = {
  1: 10_000n,
  2: 50_000n,
  3: 100_000n,
  4: 200_000n,
  5: 500_000n,
};

export const capacityForNodeType = (nodeType: number): bigint =>
  (CAPACITY_TFUEL_BY_TYPE[nodeType] ?? 0n) * 10n ** 18n;

/** One stake record on an edge node, as returned by the Theta explorer. */
export interface HolderStakeRecord {
  source: string;
  amount: string; // wei
  withdrawn?: boolean;
}

export interface NodeStakeEvaluationInput {
  nodeType: number;
  /** NodeManager's own view of what it has staked on this node (wei). */
  stakedTFuel: bigint;
  /** NodeManager's own view of what it has in cooldown on this node (wei). */
  unstakingAmount: bigint;
  /** All current (not-yet-returned) stake records on the node, from the chain. */
  holderRecords: HolderStakeRecord[];
  nodeManagerAddress: string;
}

export interface NodeStakeEvaluation {
  capacity: bigint;
  /** What the NodeManager thinks it holds here. */
  expectedStake: bigint;
  /** Total stake on the node across every source (counted toward the cap). */
  onChainStake: bigint;
  /** Stake on the node from sources other than the NodeManager. */
  outsideStake: bigint;
  status: NodeStakeStatus;
}

/**
 * Pure comparison of the NodeManager's view against the chain. No network or
 * database access, so it can be unit-tested directly.
 */
export const evaluateNodeStake = (input: NodeStakeEvaluationInput): NodeStakeEvaluation => {
  const manager = input.nodeManagerAddress.toLowerCase();
  const capacity = capacityForNodeType(input.nodeType);
  const expectedStake = input.stakedTFuel + input.unstakingAmount;

  // Only non-withdrawn stake counts toward the base-layer capacity.
  const active = input.holderRecords.filter((r) => r.withdrawn !== true);
  let onChainStake = 0n;
  let outsideStake = 0n;
  for (const record of active) {
    const amount = BigInt(record.amount);
    onChainStake += amount;
    if ((record.source || '').toLowerCase() !== manager) outsideStake += amount;
  }

  let status: NodeStakeStatus;
  if (input.nodeType < 1 || input.nodeType > 5) {
    status = 'unknown';
  } else if (outsideStake === 0n) {
    status = 'ok';
  } else {
    // Room the NodeManager still believes it can fill on this node.
    const headroomExpected = capacity > expectedStake ? capacity - expectedStake : 0n;
    // Room the base layer will actually accept before hitting the cap.
    const headroomActual = capacity > onChainStake ? capacity - onChainStake : 0n;
    // If the manager could try to stake more than the chain will take, the next
    // stake into this node reverts.
    status = headroomActual < headroomExpected ? 'at_risk' : 'outside_stake';
  }

  return { capacity, expectedStake, onChainStake, outsideStake, status };
};

export interface NodeStakeRow {
  id: number;
  nodeId: string;
  address: string;
  isExternal: boolean;
  nodeType: number;
  isActive: boolean;
  capacity: string;
  expectedStake: string;
  onChainStake: string;
  outsideStake: string;
  status: NodeStakeStatus;
  error?: string;
}

export interface StakeReconciliationResult {
  nodeManagerAddress: string;
  stakingPaused: boolean | null;
  /** True if at least one node is flagged at_risk. */
  hasRisk: boolean;
  nodes: NodeStakeRow[];
  generatedAt: string;
}

type HolderRecordsFetcher = (address: string) => Promise<HolderStakeRecord[]>;

/** Reads the current edge-node stake records from the Theta explorer. */
export const fetchHolderRecordsFromExplorer =
  (explorerApiUrl: string): HolderRecordsFetcher =>
  async (address: string): Promise<HolderStakeRecord[]> => {
    const base = explorerApiUrl.replace(/\/+$/, '');
    const url = `${base}/api/stake/${address}?types[]=eenp`;
    const response = await fetch(url, { signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw new Error(`Explorer returned HTTP ${response.status}`);
    const data = (await response.json()) as {
      body?: { holderRecords?: HolderStakeRecord[] };
    };
    return data.body?.holderRecords ?? [];
  };

export class NodeStakeReconciliationService {
  private contractManager: ContractManager;
  private fetchHolderRecords: HolderRecordsFetcher;
  private nodeManagerAddress: string;

  constructor(options?: {
    contractManager?: ContractManager;
    fetchHolderRecords?: HolderRecordsFetcher;
    explorerApiUrl?: string;
    nodeManagerAddress?: string;
  }) {
    this.contractManager = options?.contractManager ?? new ContractManager();
    this.fetchHolderRecords =
      options?.fetchHolderRecords ??
      fetchHolderRecordsFromExplorer(options?.explorerApiUrl ?? config.thetaExplorerApiUrl);
    this.nodeManagerAddress = options?.nodeManagerAddress ?? config.nodeManagerAddress;
  }

  private get nodes() {
    return AppDataSource.getRepository(ManagedNode);
  }

  /** Every managed and external node that has a known address. */
  private async listNodes(): Promise<ManagedNode[]> {
    return this.nodes.find({
      where: { addressId: Not(IsNull()) },
      relations: ['address'],
      order: { id: 'ASC' },
    });
  }

  private async readStakingPaused(): Promise<boolean | null> {
    try {
      return await this.contractManager.getNodeManagerContract().stakingPaused();
    } catch (error) {
      console.warn('Failed to read stakingPaused:', error);
      return null;
    }
  }

  private async evaluateOne(node: ManagedNode): Promise<NodeStakeRow> {
    const address = node.address?.address ?? '';
    const base: NodeStakeRow = {
      id: node.id,
      nodeId: node.nodeId,
      address,
      isExternal: node.serverId === null,
      nodeType: 0,
      isActive: false,
      capacity: '0',
      expectedStake: '0',
      onChainStake: '0',
      outsideStake: '0',
      status: 'unknown',
    };

    if (!address) return { ...base, error: 'Node has no address' };

    try {
      const contract = this.contractManager.getNodeManagerContract();
      const info = await contract.getNodeInfo(address);
      // getNodeInfo returns: node, nodeType, isActive, stakedTFuel, unstakingAmount, cooldownBlockEnd, bucket
      const nodeType = Number(info[1]);
      const isActive = Boolean(info[2]);
      const stakedTFuel = BigInt(info[3]);
      const unstakingAmount = BigInt(info[4]);

      const holderRecords = await this.fetchHolderRecords(address);
      const evaluation = evaluateNodeStake({
        nodeType,
        stakedTFuel,
        unstakingAmount,
        holderRecords,
        nodeManagerAddress: this.nodeManagerAddress,
      });

      return {
        ...base,
        nodeType,
        isActive,
        capacity: evaluation.capacity.toString(),
        expectedStake: evaluation.expectedStake.toString(),
        onChainStake: evaluation.onChainStake.toString(),
        outsideStake: evaluation.outsideStake.toString(),
        status: evaluation.status,
      };
    } catch (error: any) {
      return { ...base, error: error?.message || 'Failed to read node stake' };
    }
  }

  async reconcile(): Promise<StakeReconciliationResult> {
    const [nodes, stakingPaused] = await Promise.all([this.listNodes(), this.readStakingPaused()]);
    const rows = await Promise.all(nodes.map((node) => this.evaluateOne(node)));
    return {
      nodeManagerAddress: this.nodeManagerAddress,
      stakingPaused,
      hasRisk: rows.some((row) => row.status === 'at_risk'),
      nodes: rows,
      generatedAt: new Date().toISOString(),
    };
  }
}

export default NodeStakeReconciliationService;
