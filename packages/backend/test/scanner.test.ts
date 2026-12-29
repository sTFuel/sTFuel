/**
 * Feeds made-up blocks through the scanner into a real, disposable PostgreSQL
 * database. Skipped unless TEST_DATABASE_URL is set.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Interface, ZeroAddress, zeroPadValue, toBeHex } from 'ethers';
import nodeManagerAbi from '../src/contracts/nodeManager.abi.json';
import stfuelAbi from '../src/contracts/stfuel.abi.json';

const databaseUrl = process.env.TEST_DATABASE_URL;
const options = { skip: databaseUrl ? false : 'TEST_DATABASE_URL is not set' };

const NODE_MANAGER = '0x' + '1'.repeat(40);
const STFUEL = '0x' + '2'.repeat(40);
const alice = '0x' + 'a'.repeat(40);
const bob = '0x' + 'b'.repeat(40);
const node = '0x' + 'c'.repeat(40);

let db: any;
let modules: any;
let blocks: Map<number, any[]>;

const emit = (block: number, abi: any, address: string, event: string, args: any[]) => {
  const logs = blocks.get(block) || [];
  const { data, topics } = new Interface(abi).encodeEventLog(event, args);
  logs.push({
    address,
    data,
    topics,
    blockNumber: block,
    transactionHash: zeroPadValue(toBeHex(block), 32),
    transactionIndex: 0,
    index: logs.length,
  });
  blocks.set(block, logs);
};
const stfuel = (block: number, event: string, ...args: any[]) => emit(block, stfuelAbi, STFUEL, event, args);
const nodeManager = (block: number, event: string, ...args: any[]) =>
  emit(block, nodeManagerAbi, NODE_MANAGER, event, args);

const createScanner = () => {
  const scanner = new modules.BlockScanner() as any;
  scanner.provider = {
    getBlock: async (n: number) => ({ number: n, timestamp: 1_700_000_000 + n }),
    getLogs: async ({ fromBlock, toBlock }: any) =>
      [...blocks].filter(([n]) => n >= fromBlock && n <= toBlock).flatMap(([, logs]) => logs),
  };
  scanner.sleep = async () => undefined;
  scanner.snapshotService = { checkAndCreateSnapshot: async () => undefined };
  return scanner;
};

const user = async (address: string) =>
  (
    await db.query(
      `SELECT u.* FROM users u JOIN addresses a ON a.id = u."addressId" WHERE a.address = $1`,
      [address]
    )
  )[0];

before(async () => {
  if (!databaseUrl) return;
  assert.match(new URL(databaseUrl).pathname, /test/, 'TEST_DATABASE_URL must name a database containing "test"');
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl,
    NODE_ENV: 'test',
    NODE_MANAGER_ADDRESS: NODE_MANAGER,
    STFUEL_ADDRESS: STFUEL,
    START_BLOCK: '1000',
  });
  db = (await import('../src/database/data-source')).default;
  await db.initialize();
  modules = {
    ...(await import('../src/scanner/BlockScanner')),
    ...(await import('../src/services/SnapshotService')),
    ...(await import('../src/graphql/resolvers')),
  };
});

beforeEach(async () => {
  if (!databaseUrl) return;
  blocks = new Map();
  await db.dropDatabase();
  await db.runMigrations();
});

after(async () => {
  if (databaseUrl) await db.destroy();
});

test('a new database starts at START_BLOCK', options, async () => {
  const scanner = createScanner();
  await scanner.initializeSyncState();
  assert.equal(scanner.currentBlockNumber, 1000);
});

test('a restart continues with the block that was next', options, async () => {
  const scanner = createScanner();
  scanner.currentBlockNumber = 1200;
  await scanner.updateSyncState(1199);
  await scanner.stop();

  const restarted = createScanner();
  await restarted.initializeSyncState();
  assert.equal(restarted.currentBlockNumber, 1200);
});

test('a batch adds up balances and stakes across its blocks', options, async () => {
  nodeManager(1000, 'NodeRegistered', node, 2);
  for (let block = 1001; block < 1010; block++) {
    stfuel(block, 'Transfer', ZeroAddress, alice, 100);
    nodeManager(block, 'TFuelStaked', node, 5);
  }
  await createScanner().scanBlocksInParallel(1000, 10);

  assert.equal((await user(alice)).stfuelBalance, '900');
  assert.equal(await user(ZeroAddress), undefined);
  const [edgeNode] = await db.query('SELECT * FROM edge_nodes');
  assert.equal(edgeNode.totalStaked, '45');
});

test('scanning blocks again changes nothing', options, async () => {
  stfuel(1000, 'Transfer', ZeroAddress, alice, 100);
  stfuel(1001, 'Transfer', alice, bob, 40);
  await createScanner().scanBlocksInParallel(1000, 1);
  // The batch was interrupted after its first block and runs again
  await createScanner().scanBlocksInParallel(1000, 2);
  await createScanner().scanBlock(1001);

  assert.equal((await user(alice)).stfuelBalance, '60');
  assert.equal((await user(bob)).stfuelBalance, '40');
});

test('a block the RPC does not have yet is not skipped', options, async () => {
  const scanner = createScanner();
  scanner.provider.getBlock = async () => null;
  await assert.rejects(scanner.scanBlock(1000), /block not found/);
});

test('a database error rolls the block back instead of losing its events', options, async () => {
  stfuel(1000, 'Transfer', ZeroAddress, alice, 100);
  await db.query('ALTER TABLE users ADD CONSTRAINT broken CHECK ("stfuelBalance" < 0)');
  await assert.rejects(createScanner().scanBlock(1000));
  assert.equal((await db.query('SELECT * FROM stfuel_events')).length, 0);

  await db.query('ALTER TABLE users DROP CONSTRAINT broken');
  await createScanner().scanBlock(1000);
  assert.equal((await user(alice)).stfuelBalance, '100');
});

test('faulty nodes are marked and recover', options, async () => {
  nodeManager(1000, 'NodeRegistered', node, 1);
  nodeManager(1001, 'NodeMarkedAsFaulty', node, 5);
  await createScanner().scanBlocksInParallel(1000, 2);
  assert.equal((await db.query('SELECT * FROM edge_nodes'))[0].isFaulty, true);

  nodeManager(1002, 'FaultyNodeRecovered', node, 5);
  await createScanner().scanBlock(1002);
  assert.equal((await db.query('SELECT * FROM edge_nodes'))[0].isFaulty, false);
});

test('claiming at the head of the queue settles the redemption', options, async () => {
  stfuel(1000, 'Transfer', ZeroAddress, alice, 100);
  stfuel(1001, 'BurnQueued', alice, 50, 49, 29801, 1, 0);
  stfuel(1002, 'Claimed', alice, 49, 0);
  await createScanner().scanBlocksInParallel(1000, 3);
  const [redemption] = await db.query('SELECT * FROM redemption_queue');
  assert.equal(redemption.status, 'credited');
  assert.equal(redemption.creditedBlock, '1002');
});

test('snapshot metrics count holders and keeper tips', options, async () => {
  stfuel(1000, 'Transfer', ZeroAddress, alice, 100);
  stfuel(1001, 'Transfer', alice, bob, 100);
  nodeManager(1002, 'KeeperCredited', bob, 7, 9);
  await createScanner().scanBlocksInParallel(1000, 3);
  const metrics = await new modules.SnapshotService().calculateMetrics(1002);
  assert.equal(metrics.currentHoldersCount, 1);
  assert.equal(metrics.historicalHoldersCount, 2);
  assert.equal(metrics.totalKeeperTipsPaid, 7n);
});

test('paging through a list returns every row once', options, async () => {
  for (let block = 1000; block < 1005; block++) {
    stfuel(block, 'Transfer', ZeroAddress, '0x' + `${block}`.repeat(10), block === 1002 ? 900 : block);
    nodeManager(block, 'NodeRegistered', '0x' + `${block}`.repeat(10), 1);
  }
  await createScanner().scanBlocksInParallel(1000, 5);
  await db.query(`INSERT INTO hourly_snapshots ("blockNumber","snapshotTimestamp","tfuelBackingAmount","tfuelStakedAmount","stfuelTotalSupply","currentHoldersCount","historicalHoldersCount","totalReferralRewards","edgeNodesCount")
    SELECT n, 5000 - n, 0, 0, 0, 0, 0, 0, 0 FROM generate_series(1, 5) n`);
  await db.query(`INSERT INTO redemption_queue ("userAddressId","requestBlock","requestTimestamp","stfuelAmountBurned","tfuelAmountExpected","keepersTipFee","unlockBlockNumber","queueIndex")
    SELECT (SELECT min(id) FROM addresses), 100 - n, 0, 0, 0, 0, 0, n FROM generate_series(1, 5) n`);

  for (const list of ['stfuelEvents', 'nodeManagerEvents', 'edgeNodes', 'users', 'hourlySnapshots', 'redemptionQueue']) {
    const seen: string[] = [];
    let after: string | undefined;
    for (let page = 0; page < 3; page++) {
      const result = await modules.resolvers.Query[list](null, { first: 2, after });
      if (list !== 'users') assert.equal(result.totalCount, 5, list);
      seen.push(...result.edges.map((edge: any) => edge.cursor));
      after = result.pageInfo.endCursor;
    }
    assert.equal(seen.length, 5, list);
    assert.equal(new Set(seen).size, 5, list);
  }
});
