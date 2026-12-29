import { Repository } from 'typeorm';
import AppDataSource from '../database/data-source';
import { HourlySnapshot } from '../database/entities/HourlySnapshot';
import { NodeManagerEvent } from '../database/entities/NodeManagerEvent';
import { StfuelEvent } from '../database/entities/StfuelEvent';
import { ContractManager } from '../contracts/contracts';
import { NodeSyncService } from './NodeSyncService';
import { ExternalNodeService } from './ExternalNodeService';

export class SnapshotService {
  private snapshotRepo: Repository<HourlySnapshot>;
  private nodeManagerEventRepo: Repository<NodeManagerEvent>;
  private stfuelEventRepo: Repository<StfuelEvent>;
  private contractManager: ContractManager;
  private nodeSyncService: NodeSyncService;
  private externalNodeService: ExternalNodeService;
  private nextSnapshotTime: number | null = null; // Unix timestamp of next snapshot

  constructor() {
    this.snapshotRepo = AppDataSource.getRepository(HourlySnapshot);
    this.nodeManagerEventRepo = AppDataSource.getRepository(NodeManagerEvent);
    this.stfuelEventRepo = AppDataSource.getRepository(StfuelEvent);
    this.contractManager = new ContractManager();
    this.nodeSyncService = new NodeSyncService();
    this.externalNodeService = new ExternalNodeService();
  }

  async checkAndCreateSnapshot(blockNumber: number, blockTimestamp: number): Promise<void> {
    // If we don't have the next snapshot time set, initialize it
    if (this.nextSnapshotTime === null) {
      await this.initializeNextSnapshotTime(blockTimestamp);
    }

    // Check if it's time for a snapshot
    if (blockTimestamp >= this.nextSnapshotTime!) {
      console.log(`Creating snapshot for block ${blockNumber} at timestamp ${blockTimestamp}`);
      
      await this.createSnapshot(blockNumber, blockTimestamp);
      
      // Set next snapshot time to next full hour
      this.setNextSnapshotTime(blockTimestamp);
    } else {
      // Optional: Log every 100 blocks to show efficiency (remove in production)
      if (blockNumber % 100 === 0) {
        console.log(`Block ${blockNumber}: Next snapshot at timestamp ${this.nextSnapshotTime}`);
      }
    }
  }

  private async initializeNextSnapshotTime(blockTimestamp: number): Promise<void> {
    const lastSnapshot = await this.getLatestSnapshot();
    
    if (lastSnapshot) {
      // Check if we're scanning historical data or live data
      const currentTime = Math.floor(Date.now() / 1000);
      const timeDiff = Math.abs(currentTime - blockTimestamp);
      
      if (timeDiff > 3600) { // More than 1 hour difference suggests historical scanning
        // For historical scanning, use the block timestamp to determine next snapshot
        console.log(`Historical scanning detected (${Math.floor(timeDiff / 3600)} hours difference), using block timestamp for snapshot timing`);
        this.setNextSnapshotTime(blockTimestamp);
      } else {
        // For live scanning, use current time to avoid getting stuck in the past
        console.log(`Live scanning detected, using current time for snapshot timing`);
        this.setNextSnapshotTime(currentTime);
      }
      console.log(`Initialized next snapshot time: ${this.nextSnapshotTime}`);
    } else {
      // No snapshots exist yet, create snapshot immediately and set next time
      console.log('No existing snapshots found, will create first snapshot on next block');
      this.nextSnapshotTime = 0; // Will trigger snapshot on next block
    }
  }

  private setNextSnapshotTime(currentTimestamp: number): void {
    // Get next full hour using Unix timestamp arithmetic
    const currentDate = new Date(currentTimestamp * 1000);
    const nextHour = new Date(currentDate);
    nextHour.setUTCHours(currentDate.getUTCHours() + 1, 0, 0, 0); // Next hour at :00:00
    
    this.nextSnapshotTime = Math.floor(nextHour.getTime() / 1000);
    console.log(`Next snapshot scheduled for timestamp: ${this.nextSnapshotTime}`);
  }

  private async createSnapshot(blockNumber: number, timestamp: number): Promise<void> {
    try {
      console.log(`Creating snapshot for block ${blockNumber} at timestamp ${timestamp}`);

      // Calculate all metrics from events
      const metrics = await this.calculateMetrics(blockNumber);

      // For TFuel backing amount, check if we're live or use CurrentNetAssets events
      let tfuelBackingAmount: bigint;
      try {
        // Check if we're at the latest block (within 10 blocks of current)
        const latestBlock = await this.contractManager.getProvider().getBlockNumber();
        const isLive = (latestBlock - blockNumber) <= 10;
        
        if (isLive) {
          // Use contract calls for live data
          try {
            tfuelBackingAmount = await this.contractManager.getTfuelBackingAmount(blockNumber, true);
          } catch (error) {
            console.warn(`Contract call failed for block ${blockNumber}, using CurrentNetAssets event`);
            tfuelBackingAmount = await this.getTfuelBackingFromCurrentNetAssets(blockNumber);
          }
        } else {
          // Use CurrentNetAssets events for historical data
          tfuelBackingAmount = await this.getTfuelBackingFromCurrentNetAssets(blockNumber);
        }
      } catch (error: any) {
        console.warn(`TFuel backing amount unavailable for block ${blockNumber}:`, error.message);
        tfuelBackingAmount = BigInt(0);
      }

      // Create snapshot
      const snapshot = new HourlySnapshot();
      snapshot.blockNumber = blockNumber.toString();
      // Store timestamp as Unix timestamp
      snapshot.snapshotTimestamp = timestamp;
      snapshot.tfuelBackingAmount = tfuelBackingAmount.toString();
      snapshot.tfuelStakedAmount = metrics.tfuelStakedAmount.toString();
      snapshot.stfuelTotalSupply = metrics.stfuelTotalSupply.toString();
      snapshot.currentHoldersCount = metrics.currentHoldersCount;
      snapshot.historicalHoldersCount = metrics.historicalHoldersCount;
      snapshot.totalReferralRewards = metrics.totalReferralRewards.toString();
      snapshot.edgeNodesCount = metrics.edgeNodesCount;
      snapshot.totalKeeperTipsPaid = metrics.totalKeeperTipsPaid.toString();

      await this.snapshotRepo.save(snapshot);
      console.log(`Snapshot created for block ${blockNumber}`);

      // Update node statuses from Edge Node Manager API
      await this.updateNodeStatuses();

    } catch (error) {
      console.error('Error creating snapshot:', error);
    }
  }

  private async calculateMetrics(blockNumber: number): Promise<{
    tfuelStakedAmount: bigint;
    stfuelTotalSupply: bigint;
    currentHoldersCount: number;
    historicalHoldersCount: number;
    totalReferralRewards: bigint;
    edgeNodesCount: number;
    totalKeeperTipsPaid: bigint;
  }> {
    try {
      // Calculate TFuel staked amount: Σ(TFuelStaked.amount) - Σ(TFuelUnstaked.amount)
      const tfuelStakedAmount = await this.calculateTfuelStakedAmount(blockNumber);

      // Calculate sTFuel total supply: + Minted.sharesOut + ReferralRewarded.rewardShares - BurnQueued.amount - BurnAndDirectRedeemed.amount
      const stfuelTotalSupply = await this.calculateStfuelTotalSupply(blockNumber);

      // Count current holders (addresses with balance > 0)
      const currentHoldersCount = await this.calculateCurrentHolders(blockNumber);

      // Count historical holders (all unique addresses that ever held sTFuel)
      const historicalHoldersCount = await this.calculateHistoricalHolders(blockNumber);

      // Sum referral rewards from ReferralRewarded events
      const totalReferralRewards = await this.calculateTotalReferralRewards(blockNumber);

      // Calculate edge nodes count: COUNT(nodes WHERE stakedTFuel > 0)
      const edgeNodesCount = await this.calculateEdgeNodesCount(blockNumber);

      // Calculate total keeper tips paid: Σ(KeeperCredited.tipPaid)
      const totalKeeperTipsPaid = await this.calculateTotalKeeperTipsPaid(blockNumber);

      return {
        tfuelStakedAmount,
        stfuelTotalSupply,
        currentHoldersCount,
        historicalHoldersCount,
        totalReferralRewards,
        edgeNodesCount,
        totalKeeperTipsPaid,
      };

    } catch (error) {
      console.error('Error calculating metrics:', error);
      return {
        tfuelStakedAmount: BigInt(0),
        stfuelTotalSupply: BigInt(0),
        currentHoldersCount: 0,
        historicalHoldersCount: 0,
        totalReferralRewards: BigInt(0),
        edgeNodesCount: 0,
        totalKeeperTipsPaid: BigInt(0),
      };
    }
  }

  private async calculateCurrentHolders(blockNumber: number): Promise<number> {
    try {
      // Get all Transfer events up to this block
      const transferEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'Transfer' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .orderBy('CAST(event.blockNumber AS bigint)', 'ASC')
        .addOrderBy('event.logIndex', 'ASC')
        .getMany();

      // Track balances for each address
      const balances: { [address: string]: bigint } = {};

      for (const event of transferEvents) {
        if (event.args && event.args.from && event.args.to && event.args.value) {
          try {
            const from = event.args.from.toString().toLowerCase();
            const to = event.args.to.toString().toLowerCase();
            const value = BigInt(event.args.value);

            // Initialize balances if not exists
            if (!balances[from]) balances[from] = BigInt(0);
            if (!balances[to]) balances[to] = BigInt(0);

            // Update balances
            balances[from] -= value;
            balances[to] += value;
          } catch (error) {
            console.warn('Failed to parse Transfer event args:', event.id, error);
          }
        }
      }

      // Count addresses with positive balance (current holders)
      let currentHoldersCount = 0;
      for (const address in balances) {
        if (balances[address] > BigInt(0)) {
          currentHoldersCount++;
        }
      }

      console.log(`Current holders calculation: ${currentHoldersCount} holders from ${Object.keys(balances).length} total addresses`);
      return currentHoldersCount;
    } catch (error) {
      console.error('Error calculating current holders:', error);
      return 0;
    }
  }

  private async calculateHistoricalHolders(blockNumber: number): Promise<number> {
    try {
      // Get all Transfer events up to this block
      const transferEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'Transfer' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      // Track all addresses that have ever held tokens
      const historicalAddresses = new Set<string>();

      for (const event of transferEvents) {
        if (event.args && event.args.from && event.args.to) {
          try {
            const from = event.args.from.toString().toLowerCase();
            const to = event.args.to.toString().toLowerCase();

            // Add both sender and receiver to historical holders, excluding the zero
            // address for minting/burning. Addresses are stored as padded topics.
            for (const holder of [from, to]) {
              if (BigInt(holder) !== BigInt(0)) {
                historicalAddresses.add(holder);
              }
            }
          } catch (error) {
            console.warn('Failed to parse Transfer event args:', event.id, error);
          }
        }
      }

      console.log(`Historical holders calculation: ${historicalAddresses.size} unique addresses`);
      return historicalAddresses.size;
    } catch (error) {
      console.error('Error calculating historical holders:', error);
      return 0;
    }
  }

  // Calculate TFuel staked amount: Σ(TFuelStaked.amount) - Σ(TFuelUnstaked.amount)
  private async calculateTfuelStakedAmount(blockNumber: number): Promise<bigint> {
    try {
      const stakedEvents = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'TFuelStaked' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      const unstakedEvents = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'TFuelUnstaked' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      let totalStaked = BigInt(0);
      
      // Sum all staked amounts
      for (const event of stakedEvents) {
        if (event.args && event.args.amount) {
          try {
            const amount = BigInt(event.args.amount);
            totalStaked += amount;
          } catch (error) {
            console.warn('Failed to parse amount from TFuelStaked event:', event.id, error);
          }
        }
      }

      // Subtract all unstaked amounts
      for (const event of unstakedEvents) {
        if (event.args && event.args.amount) {
          try {
            const amount = BigInt(event.args.amount);
            totalStaked -= amount;
          } catch (error) {
            console.warn('Failed to parse amount from TFuelUnstaked event:', event.id, error);
          }
        }
      }

      return totalStaked;
    } catch (error) {
      console.error('Error calculating TFuel staked amount:', error);
      return BigInt(0);
    }
  }

  // Calculate sTFuel total supply: + Minted.sharesOut + ReferralRewarded.rewardShares - BurnQueued.amount - BurnAndDirectRedeemed.amount
  private async calculateStfuelTotalSupply(blockNumber: number): Promise<bigint> {
    try {
      let totalSupply = BigInt(0);

      // Add Minted.sharesOut
      const mintedEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'Minted' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      for (const event of mintedEvents) {
        if (event.args && event.args.sharesOut) {
          try {
            const sharesOut = BigInt(event.args.sharesOut);
            totalSupply += sharesOut;
          } catch (error) {
            console.warn('Failed to parse sharesOut from Minted event:', event.id, error);
          }
        }
      }

      // Add ReferralRewarded.rewardShares
      const referralEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'ReferralRewarded' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      for (const event of referralEvents) {
        if (event.args && event.args.rewardShares) {
          try {
            const rewardShares = BigInt(event.args.rewardShares);
            totalSupply += rewardShares;
          } catch (error) {
            console.warn('Failed to parse rewardShares from ReferralRewarded event:', event.id, error);
          }
        }
      }

      // Subtract BurnQueued.amount
      const burnQueuedEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'BurnQueued' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      for (const event of burnQueuedEvents) {
        if (event.args && event.args.sharesBurned) {
          try {
            const sharesBurned = BigInt(event.args.sharesBurned);
            totalSupply -= sharesBurned;
          } catch (error) {
            console.warn('Failed to parse sharesBurned from BurnQueued event:', event.id, error);
          }
        }
      }

      // Subtract BurnAndDirectRedeemed.amount
      const burnAndDirectRedeemedEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'BurnAndDirectRedeemed' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      for (const event of burnAndDirectRedeemedEvents) {
        if (event.args && event.args.sharesBurned) {
          try {
            const sharesBurned = BigInt(event.args.sharesBurned);
            totalSupply -= sharesBurned;
          } catch (error) {
            console.warn('Failed to parse sharesBurned from BurnAndDirectRedeemed event:', event.id, error);
          }
        }
      }

      // Safeguard: Ensure total supply never goes below 0
      if (totalSupply < BigInt(0)) {
        console.error(`⚠️  WARNING: Calculated negative sTFuel total supply at block ${blockNumber}: ${totalSupply.toString()}`);
        console.error(`   This should not be possible. Possible causes:`);
        console.error(`   - Data inconsistency in events`);
        console.error(`   - Double counting of burn events`);
        console.error(`   - Missing mint events`);
        console.error(`   - Event processing order issues`);
        console.error(`   Returning 0 instead of negative value to prevent invalid snapshot data.`);
        return BigInt(0);
      }

      return totalSupply;
    } catch (error) {
      console.error('Error calculating sTFuel total supply:', error);
      return BigInt(0);
    }
  }

  // Calculate total referral rewards: Σ(ReferralRewarded.rewardShares)
  private async calculateTotalReferralRewards(blockNumber: number): Promise<bigint> {
    try {
      const referralEvents = await this.stfuelEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'ReferralRewarded' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      let totalReferralRewards = BigInt(0);
      for (const event of referralEvents) {
        if (event.args && event.args.rewardShares) {
          try {
            const rewardShares = BigInt(event.args.rewardShares);
            totalReferralRewards += rewardShares;
          } catch (error) {
            console.warn('Failed to parse rewardShares from ReferralRewarded event:', event.id, error);
          }
        }
      }

      return totalReferralRewards;
    } catch (error) {
      console.error('Error calculating total referral rewards:', error);
      return BigInt(0);
    }
  }

  // Calculate edge nodes count: COUNT(nodes WHERE stakedTFuel > 0)
  private async calculateEdgeNodesCount(blockNumber: number): Promise<number> {
    try {
      const stakedEvents = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'TFuelStaked' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      const unstakedEvents = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'TFuelUnstaked' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      // Track staked amounts per node
      const nodeStakedAmounts: { [node: string]: bigint } = {};

      // Process staked events
      for (const event of stakedEvents) {
        if (event.args && event.args.node && event.args.amount) {
          try {
            const node = event.args.node.toString();
            const amount = BigInt(event.args.amount);
            nodeStakedAmounts[node] = (nodeStakedAmounts[node] || BigInt(0)) + amount;
          } catch (error) {
            console.warn('Failed to parse node/amount from TFuelStaked event:', event.id, error);
          }
        }
      }

      // Process unstaked events
      for (const event of unstakedEvents) {
        if (event.args && event.args.node && event.args.amount) {
          try {
            const node = event.args.node.toString();
            const amount = BigInt(event.args.amount);
            nodeStakedAmounts[node] = (nodeStakedAmounts[node] || BigInt(0)) - amount;
          } catch (error) {
            console.warn('Failed to parse node/amount from TFuelUnstaked event:', event.id, error);
          }
        }
      }

      // Count nodes with positive staked amount
      let activeNodesCount = 0;
      for (const node in nodeStakedAmounts) {
        if (nodeStakedAmounts[node] > BigInt(0)) {
          activeNodesCount++;
        }
      }

      return activeNodesCount;
    } catch (error) {
      console.error('Error calculating edge nodes count:', error);
      return 0;
    }
  }

  // Calculate total keeper tips paid: Σ(KeeperCredited.tipPaid)
  private async calculateTotalKeeperTipsPaid(blockNumber: number): Promise<bigint> {
    try {
      const keeperPaidEvents = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'KeeperCredited' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .getMany();

      let totalKeeperTipsPaid = BigInt(0);
      for (const event of keeperPaidEvents) {
        if (event.args && event.args.tipPaid) {
          try {
            const tipPaid = BigInt(event.args.tipPaid);
            totalKeeperTipsPaid += tipPaid;
          } catch (error) {
            console.warn('Failed to parse tipPaid from KeeperCredited event:', event.id, error);
          }
        }
      }

      return totalKeeperTipsPaid;
    } catch (error) {
      console.error('Error calculating total keeper tips paid:', error);
      return BigInt(0);
    }
  }


  async getLatestSnapshot(): Promise<HourlySnapshot | null> {
    try {
      return await this.snapshotRepo
        .createQueryBuilder('snapshot')
        .orderBy('snapshot.snapshotTimestamp', 'DESC')
        .getOne();
    } catch (error) {
      console.error('Error getting latest snapshot:', error);
      return null;
    }
  }

  async getSnapshotsInRange(startTimestamp: number, endTimestamp: number): Promise<HourlySnapshot[]> {
    try {
      return await this.snapshotRepo
        .createQueryBuilder('snapshot')
        .where('snapshot.snapshotTimestamp >= :startTimestamp', { startTimestamp })
        .andWhere('snapshot.snapshotTimestamp <= :endTimestamp', { endTimestamp })
        .orderBy('snapshot.snapshotTimestamp', 'ASC')
        .getMany();
    } catch (error) {
      console.error('Error getting snapshots in range:', error);
      return [];
    }
  }

  private async getTfuelBackingFromCurrentNetAssets(blockNumber: number): Promise<bigint> {
    try {
      // For historical scanning, find the most recent CurrentNetAssets event with isExact = true
      // This ensures we get the latest available accurate net assets value
      const exactEvent = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'CurrentNetAssets' })
        .andWhere('event.args->>\'isExact\' = :isExact', { isExact: 'true' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .orderBy('CAST(event.blockNumber AS bigint)', 'DESC')
        .getOne();

      if (exactEvent && exactEvent.args && exactEvent.args.netAssets) {
        console.log(`Using most recent exact CurrentNetAssets event at block ${exactEvent.blockNumber} with netAssets: ${exactEvent.args.netAssets} for snapshot at block ${blockNumber}`);
        return BigInt(exactEvent.args.netAssets);
      }

      // If no exact event found, try to find the most recent CurrentNetAssets with isExact = false
      const approximateEvent = await this.nodeManagerEventRepo
        .createQueryBuilder('event')
        .where('event.eventName = :eventName', { eventName: 'CurrentNetAssets' })
        .andWhere('event.args->>\'isExact\' = :isExact', { isExact: 'false' })
        .andWhere('CAST(event.blockNumber AS bigint) <= :blockNumber', { blockNumber: blockNumber.toString() })
        .orderBy('CAST(event.blockNumber AS bigint)', 'DESC')
        .getOne();

      if (approximateEvent && approximateEvent.args && approximateEvent.args.netAssets) {
        console.log(`Using most recent approximate CurrentNetAssets event at block ${approximateEvent.blockNumber} with netAssets: ${approximateEvent.args.netAssets} for snapshot at block ${blockNumber}`);
        return BigInt(approximateEvent.args.netAssets);
      }

      // If no CurrentNetAssets events found at all, return 0
      console.warn(`No CurrentNetAssets events found in database for snapshot at block ${blockNumber}, using 0`);
      return BigInt(0);
    } catch (error) {
      console.error('Error getting TFuel backing from CurrentNetAssets events:', error);
      return BigInt(0);
    }
  }

  getNextSnapshotTime(): number | null {
    return this.nextSnapshotTime;
  }

  private async updateNodeStatuses(): Promise<void> {
    try {
      await this.nodeSyncService.syncAll();
      // External nodes have no server; they are checked over their own RPC
      await this.externalNodeService.refreshAll();
      console.log('Node status update completed');
    } catch (error) {
      console.error('Error updating node statuses:', error);
      // Don't throw - this shouldn't fail the snapshot creation
    }
  }
}

export default SnapshotService;
