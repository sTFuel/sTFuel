/** Skipped unless TEST_DATABASE_URL is set. The database is wiped. */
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
let service: any;
let logs: any[];

const emit = (block: number, abi: any, address: string, event: string, args: any[]) =>
  logs.push({
    address, blockNumber: block, transactionIndex: 0, index: logs.length,
    transactionHash: zeroPadValue(toBeHex(block), 32),
    ...new Interface(abi).encodeEventLog(event, args),
  });

const tables = ['users', 'edge_nodes', 'redemption_queue', 'addresses', 'node_manager_events', 'stfuel_events'];
const dump = async () => {
  const result: any = {};
  for (const table of tables) result[table] = await db.query(`SELECT * FROM ${table} ORDER BY id`);
  return result;
};

before(async () => {
  if (!databaseUrl) return;
  assert.match(new URL(databaseUrl).pathname, /test/, 'TEST_DATABASE_URL must name a database containing "test"');
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl, NODE_ENV: 'test', START_BLOCK: '1000',
    NODE_MANAGER_ADDRESS: NODE_MANAGER, STFUEL_ADDRESS: STFUEL,
  });
  db = (await import('../src/database/data-source')).default;
  await db.initialize();
  const { RebuildService } = await import('../src/services/RebuildService');
  service = new RebuildService({
    getLogs: async ({ fromBlock, toBlock }: any) => logs.filter((l) => l.blockNumber >= fromBlock && l.blockNumber <= toBlock),
    getBlock: async (n: number) => ({ timestamp: 1_700_000_000 + n }),
  } as any, () => undefined);
});

beforeEach(async () => {
  if (!databaseUrl) return;
  await db.dropDatabase();
  await db.runMigrations();
  logs = [];
  emit(1000, nodeManagerAbi, NODE_MANAGER, 'NodeRegistered', [node, 1]);
  emit(1001, stfuelAbi, STFUEL, 'Transfer', [ZeroAddress, alice, 100]);
  emit(7000, stfuelAbi, STFUEL, 'Transfer', [alice, bob, 40]);
  emit(7001, nodeManagerAbi, NODE_MANAGER, 'TFuelStaked', [node, 5]);
  await db.query(`UPDATE sync_state SET "lastBlockNumber" = 8000`);
  // What the old scanner left: a wrong balance, a wrong stake, and no row for bob
  await db.query(`INSERT INTO addresses (address) VALUES ('${'0x' + '9'.repeat(40)}'), ('${alice}'), ('${node}')`);
  await db.query(`INSERT INTO users ("addressId", "stfuelBalance") VALUES (2, 100)`);
  await db.query(`INSERT INTO edge_nodes ("addressId", "registrationBlock", "registrationTimestamp", "nodeType", "isLive")
    VALUES (3, 1000, 1700001000, 'Tenk', false)`);
});

after(async () => {
  if (databaseUrl) await db.destroy();
});

test('a dry run reports the differences and changes nothing', options, async () => {
  const before = await dump();
  const report = await service.run({ apply: false, fromChain: true });
  assert.deepEqual(await dump(), before);

  assert.equal(report.missingEvents, 4);
  assert.equal(report.rebuiltSupply, '100');
  const find = (key: string) => report.differences.find((d: any) => d.key === key).changes;
  assert.deepEqual(find(alice).stfuelBalance, ['100', '60']);
  assert.deepEqual(find(bob).stfuelBalance, [null, '40']);
  assert.deepEqual(find(node), { totalStaked: ['0', '5'] });
});

test('applying corrects the data once and keeps the live status', options, async () => {
  assert.equal((await service.run({ apply: true, fromChain: true })).applied, true);
  const users = await db.query(
    `SELECT a.address, u."stfuelBalance" FROM users u JOIN addresses a ON a.id = u."addressId" ORDER BY 1`
  );
  assert.deepEqual(users, [{ address: alice, stfuelBalance: '60' }, { address: bob, stfuelBalance: '40' }]);
  const [edgeNode] = await db.query('SELECT * FROM edge_nodes');
  assert.equal(edgeNode.isLive, false);
  assert.equal(edgeNode.addressId, 3);

  const again = await service.run({ apply: false, fromChain: true });
  assert.equal(again.missingEvents, 0);
  assert.deepEqual(again.differences, []);
});

test('refuses to apply when the backend scanned on meanwhile', options, async () => {
  const before = await dump();
  const load = service.loadFromChain.bind(service);
  service.loadFromChain = async (...args: any[]) => {
    const events = await load(...args);
    await db.query(`UPDATE sync_state SET "lastBlockNumber" = 8001`);
    return events;
  };
  await assert.rejects(service.run({ apply: true, fromChain: true }), /scanned new blocks/);
  delete service.loadFromChain;
  assert.deepEqual(await dump(), before);
});

test('stored events are enough to correct wrong totals', options, async () => {
  await service.run({ apply: true, fromChain: true });
  await db.query(`UPDATE users SET "stfuelBalance" = 1`);
  await db.query(`UPDATE stfuel_events SET args = '{}'`);
  const report = await service.run({ apply: true, fromChain: false });
  assert.equal(report.events, 4);
  assert.equal(report.differences.length, 2);
  assert.deepEqual((await service.run({ apply: false, fromChain: true })).differences, []);
});

test('splits a block range the RPC refuses', options, async () => {
  const provider = service.provider;
  service.provider = {
    ...provider,
    getLogs: async (filter: any) => {
      if (filter.toBlock - filter.fromBlock > 600) throw new Error('502');
      return provider.getLogs(filter);
    },
  };
  assert.equal((await service.run({ apply: false, fromChain: true })).events, 4);
  service.provider = provider;
});

test('refuses to rebuild from an empty chain', options, async () => {
  logs = [];
  await assert.rejects(service.run({ apply: true, fromChain: true }), /Found no events/);
});
