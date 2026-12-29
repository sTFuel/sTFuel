import { ethers } from 'ethers';
import { QueryRunner } from 'typeorm';
import AppDataSource from '../database/data-source';
import { config } from '../config/environment';
import { EventProcessor } from '../scanner/EventProcessor';
import NormalizedEventProcessor from './NormalizedEventProcessor';

// Theta's RPC allows at most 5000 blocks per log query. Large ranges take it up to
// 20 seconds, and it gives up when several run at once.
const LOG_RANGE = 2000;
const MIN_LOG_RANGE = 100;
const CONCURRENCY = 2;
const ATTEMPTS = 5;

// Tables that are running totals of the events, and what identifies a row in them
const TOTALS = {
  users: `a.address`,
  edge_nodes: `a.address`,
  redemption_queue: `a.address || ' request ' || t."requestBlock" || '/' || t."queueIndex"`,
};
type TotalsTable = keyof typeof TOTALS;
const TABLES = Object.keys(TOTALS) as TotalsTable[];
const addressColumn = (table: TotalsTable) => (table === 'redemption_queue' ? 'userAddressId' : 'addressId');

// Row bookkeeping, and isLive, which comes from the managers and not from the chain
const IGNORED = ['id', 'addressId', 'userAddressId', 'createdAt', 'updatedAt', 'isLive'];

type StoredLog = Pick<
  ethers.Log,
  'address' | 'data' | 'topics' | 'blockNumber' | 'transactionHash' | 'transactionIndex' | 'index'
> & { timestamp: number };

export type ChainProvider = Pick<ethers.JsonRpcProvider, 'getLogs' | 'getBlock'>;

export interface Difference {
  table: TotalsTable;
  key: string;
  /** Column name to [stored, rebuilt]. A missing row counts as null. */
  changes: Record<string, [unknown, unknown]>;
}

export interface RebuildReport {
  fromBlock: number;
  toBlock: number;
  events: number;
  missingEvents: number;
  differences: Difference[];
  rebuiltSupply: string;
  applied: boolean;
}

async function withRetry<T>(what: string, operation: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await operation();
    } catch (error: any) {
      if (attempt === ATTEMPTS) throw new Error(`${what} failed: ${error.message}`);
      await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
    }
  }
}

/** Runs the tasks with limited concurrency and keeps their order */
async function pool<T, R>(items: T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await run(items[index]);
      }
    })
  );
  return results;
}

/**
 * Recalculates balances, node stakes and redemptions from the stored events or,
 * with `fromChain`, from the events on the chain, which also finds lost ones. The calculation runs in temporary tables, so without `apply` nothing in
 * the database changes and a running backend is not disturbed.
 */
export class RebuildService {
  constructor(private provider: ChainProvider, private log: (message: string) => void = console.log) {}

  async run({ apply, fromChain }: { apply: boolean; fromChain: boolean }): Promise<RebuildReport> {
    const fromBlock = config.startBlock;
    const toBlock = await this.lastScannedBlock();
    if (toBlock < fromBlock) {
      throw new Error(`The backend has only scanned up to block ${toBlock}, before START_BLOCK ${fromBlock}`);
    }

    const events = this.parse(
      fromChain ? await this.loadFromChain(fromBlock, toBlock) : await this.loadFromDatabase()
    );
    // Without this, a wrong address or network would rebuild everything to zero
    if (events.length === 0) {
      throw new Error('Found no events. Check the contract addresses, START_BLOCK and THETA_RPC_URLS.');
    }

    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    try {
      await this.createTemporaryTables(queryRunner);
      this.log(`Recalculating from ${events.length} events...`);
      const processor = new NormalizedEventProcessor();
      for (const { source, event } of events) {
        if (source === 'node_manager_events') {
          await processor.processNodeManagerEvent(event, queryRunner);
        } else {
          await processor.processStfuelEvent(event, queryRunner);
        }
      }

      const differences = await this.compare(queryRunner);
      const [{ supply }] = await queryRunner.query(
        `SELECT COALESCE(SUM("stfuelBalance"), 0)::text AS supply FROM pg_temp.users`
      );
      const missingEvents = await this.countMissing(queryRunner, events);
      if (apply) await this.apply(queryRunner, events, toBlock);

      return {
        fromBlock,
        toBlock,
        events: events.length,
        missingEvents,
        differences,
        rebuiltSupply: supply,
        applied: apply,
      };
    } finally {
      // The connection goes back to the pool, so don't leave the tables on it
      await queryRunner.query('DISCARD TEMP').catch(() => undefined);
      await queryRunner.release();
    }
  }

  private async lastScannedBlock(): Promise<number> {
    const [row] = await AppDataSource.query(`SELECT "lastBlockNumber" FROM sync_state WHERE key = 'main'`);
    return Number(row?.lastBlockNumber || 0);
  }

  private async loadFromDatabase(): Promise<StoredLog[]> {
    // The topics and data are parsed again, because older versions left some arguments out
    return AppDataSource.query(
      `SELECT "address", "data", "topics", "blockNumber"::int, "transactionHash", "transactionIndex", "logIndex" AS index, "timestamp"
       FROM (SELECT * FROM node_manager_events UNION ALL SELECT * FROM stfuel_events) events
       ORDER BY "blockNumber", "transactionIndex", "logIndex"`
    );
  }

  /** Reads the logs of a block range, in halves if the RPC can't deliver it at once */
  private async readLogs(address: string[], fromBlock: number, toBlock: number): Promise<ethers.Log[]> {
    const read = () => this.provider.getLogs({ address, fromBlock, toBlock });
    if (toBlock - fromBlock < MIN_LOG_RANGE) {
      return withRetry(`Reading logs of blocks ${fromBlock}-${toBlock}`, read);
    }
    try {
      return await read();
    } catch {
      const middle = Math.floor((fromBlock + toBlock) / 2);
      return [
        ...(await this.readLogs(address, fromBlock, middle)),
        ...(await this.readLogs(address, middle + 1, toBlock)),
      ];
    }
  }

  private async loadFromChain(fromBlock: number, toBlock: number): Promise<StoredLog[]> {
    const contracts = [config.nodeManagerAddress, config.stfuelAddress];
    if (contracts.some((address) => !ethers.isAddress(address) || address === ethers.ZeroAddress)) {
      throw new Error('NODE_MANAGER_ADDRESS and STFUEL_ADDRESS must be set');
    }

    const ranges: [number, number][] = [];
    for (let from = fromBlock; from <= toBlock; from += LOG_RANGE) {
      ranges.push([from, Math.min(from + LOG_RANGE - 1, toBlock)]);
    }
    let done = 0;
    const logs = (
      await pool(ranges, async ([from, to]) => {
        const found = await this.readLogs(contracts, from, to);
        if (++done % 20 === 0) this.log(`Read ${done} of ${ranges.length} block ranges`);
        return found;
      })
    ).flat();
    logs.sort((a, b) => a.blockNumber - b.blockNumber || a.transactionIndex - b.transactionIndex || a.index - b.index);

    const timestamps = new Map<number, number>();
    await pool([...new Set(logs.map((log) => log.blockNumber))], async (blockNumber) => {
      const block = await withRetry(`Reading block ${blockNumber}`, async () => {
        const result = await this.provider.getBlock(blockNumber);
        if (!result) throw new Error('block not found');
        return result;
      });
      timestamps.set(blockNumber, block.timestamp);
    });

    return logs.map((log) => ({
      address: log.address,
      data: log.data,
      topics: log.topics,
      blockNumber: log.blockNumber,
      transactionHash: log.transactionHash,
      transactionIndex: log.transactionIndex,
      index: log.index,
      timestamp: timestamps.get(log.blockNumber)!,
    }));
  }

  private parse(logs: StoredLog[]) {
    const parser = new EventProcessor();
    return logs.map(({ timestamp, ...log }) => {
      const isNodeManager = log.address.toLowerCase() === config.nodeManagerAddress.toLowerCase();
      const [event] = isNodeManager
        ? parser.parseNodeManagerEvents([log], timestamp)
        : parser.parseStfuelEvents([log], timestamp);
      if (!event) throw new Error(`Could not read event ${log.index} in block ${log.blockNumber}`);
      return { source: isNodeManager ? 'node_manager_events' : 'stfuel_events', event: event as any };
    });
  }

  /**
   * Temporary tables hide the real ones of the same name on this connection, so
   * the normal event processing code fills them without touching real data.
   */
  private async createTemporaryTables(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['addresses', ...TABLES]) {
      await queryRunner.query(`CREATE TEMP TABLE ${table} (LIKE public.${table} INCLUDING DEFAULTS INCLUDING INDEXES)`);
      await queryRunner.query(`CREATE TEMP SEQUENCE ${table}_rebuild_seq`);
      await queryRunner.query(
        `ALTER TABLE pg_temp.${table} ALTER COLUMN id SET DEFAULT nextval('pg_temp.${table}_rebuild_seq')`
      );
    }
  }

  private async rows(queryRunner: QueryRunner, schema: 'public' | 'pg_temp', table: TotalsTable) {
    const rows: any[] = await queryRunner.query(
      `SELECT ${TOTALS[table]} AS key, t.* FROM ${schema}.${table} t
       JOIN ${schema}.addresses a ON a.id = t."${addressColumn(table)}" ORDER BY t.id`
    );
    return new Map(rows.map(({ key, ...row }) => [key as string, row]));
  }

  private async compare(queryRunner: QueryRunner): Promise<Difference[]> {
    const differences: Difference[] = [];
    for (const table of TABLES) {
      const stored = await this.rows(queryRunner, 'public', table);
      const rebuilt = await this.rows(queryRunner, 'pg_temp', table);
      for (const key of new Set([...stored.keys(), ...rebuilt.keys()])) {
        const before = stored.get(key);
        const after = rebuilt.get(key);
        const changes: Difference['changes'] = {};
        for (const column of Object.keys(before || after)) {
          if (IGNORED.includes(column)) continue;
          const values: [unknown, unknown] = [before?.[column] ?? null, after?.[column] ?? null];
          if (values[0] !== values[1]) changes[column] = values;
        }
        if (Object.keys(changes).length > 0) differences.push({ table, key, changes });
      }
    }
    return differences;
  }

  private async countMissing(queryRunner: QueryRunner, events: { source: string; event: any }[]): Promise<number> {
    let missing = 0;
    for (const source of ['node_manager_events', 'stfuel_events']) {
      const rows = await queryRunner.query(`SELECT "blockNumber", "transactionHash", "logIndex" FROM ${source}`);
      const known = new Set(rows.map((r: any) => `${r.blockNumber}/${r.transactionHash}/${r.logIndex}`));
      missing += events.filter(
        (e) => e.source === source && !known.has(`${e.event.blockNumber}/${e.event.transactionHash}/${e.event.logIndex}`)
      ).length;
    }
    return missing;
  }

  private async apply(queryRunner: QueryRunner, events: { source: string; event: any }[], toBlock: number) {
    await queryRunner.startTransaction();
    try {
      await queryRunner.query(`LOCK TABLE public.sync_state, public.users, public.edge_nodes, public.redemption_queue IN EXCLUSIVE MODE`);
      if ((await this.lastScannedBlock()) !== toBlock) {
        throw new Error('The backend scanned new blocks during the rebuild. Stop it and run this again.');
      }

      for (const { source, event } of events) {
        await queryRunner.query(
          `INSERT INTO ${source} ("eventName", "blockNumber", "transactionHash", "transactionIndex", "logIndex", "timestamp", "address", "args", "data", "topics")
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           ON CONFLICT ("blockNumber", "transactionHash", "logIndex") DO UPDATE SET "args" = EXCLUDED."args"`,
          [
            event.eventName, event.blockNumber, event.transactionHash, event.transactionIndex, event.logIndex,
            event.timestamp, event.address, JSON.stringify(event.args), event.data, event.topics,
          ]
        );
      }

      await queryRunner.query(
        `INSERT INTO public.addresses (address) SELECT address FROM pg_temp.addresses ON CONFLICT DO NOTHING`
      );
      await queryRunner.query(
        `UPDATE pg_temp.edge_nodes t SET "isLive" = o."isLive"
         FROM public.edge_nodes o, public.addresses oa, pg_temp.addresses a
         WHERE oa.id = o."addressId" AND a.address = oa.address AND t."addressId" = a.id`
      );
      for (const table of TABLES) {
        const link = addressColumn(table);
        const columns: string[] = (
          await queryRunner.query(
            `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
            [table]
          )
        )
          .map((row: any) => row.column_name)
          .filter((name: string) => name !== 'id' && name !== link);
        const list = columns.map((name) => `"${name}"`).join(', ');
        const values = columns.map((name) => `t."${name}"`).join(', ');
        await queryRunner.query(`DELETE FROM public.${table}`);
        await queryRunner.query(
          `INSERT INTO public.${table} ("${link}", ${list})
           SELECT pa.id, ${values} FROM pg_temp.${table} t
           JOIN pg_temp.addresses ta ON ta.id = t."${link}"
           JOIN public.addresses pa ON pa.address = ta.address ORDER BY t.id`
        );
      }
      await queryRunner.commitTransaction();
    } catch (error) {
      await queryRunner.rollbackTransaction();
      throw error;
    }
  }
}
