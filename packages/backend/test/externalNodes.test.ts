/**
 * Runs the external node flow through the admin API against a real, disposable
 * PostgreSQL database. Skipped unless TEST_DATABASE_URL is set.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';

const databaseUrl = process.env.TEST_DATABASE_URL;
const options = { skip: databaseUrl ? false : 'TEST_DATABASE_URL is not set' };

const addressOf = (byte: string) => '0x' + byte.repeat(20);
const summaryOf = (byte: string) => addressOf(byte) + '11'.repeat(241);

let db: any;
let entities: any;
let api: http.Server;
let fake: http.Server;
let fakeUrl: string;
let serverHost: string;
let token: string;

// Plays both an external edge node (POST /rpc) and an Edge Node Manager
let rpcAddress = addressOf('aa');
let rpcUp = true;
let rpcHeaders: http.IncomingHttpHeaders = {};
let managerNodes: { name: string; address: string }[] = [];

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port))
  );

const call = async (path: string, body?: object) => {
  const { port } = api.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/admin${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'x-admin-session': token },
    body: body && JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};

const isLive = async (address: string) => {
  const row = await db
    .getRepository(entities.EdgeNode)
    .findOne({ where: { address: { address } }, relations: ['address'] });
  return row.isLive;
};

const register = async (address: string) => {
  const entity = await db.getRepository(entities.Address).findOneByOrFail({ address });
  await db
    .getRepository(entities.EdgeNode)
    .save({ addressId: entity.id, registrationBlock: '1', registrationTimestamp: 1 });
};

before(async () => {
  if (!databaseUrl) return;
  // The database is wiped below, so refuse anything that is not clearly a test database
  assert.match(new URL(databaseUrl).pathname, /test/, 'TEST_DATABASE_URL must name a database containing "test"');
  process.env.DATABASE_URL = databaseUrl;
  process.env.EDGE_NODE_MANAGER_API_KEY = 'manager-secret';
  process.env.NODE_ENV = 'test';

  fake = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', () => {
      const send = (value: unknown) => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify(value));
      };
      if (req.url === '/rpc') {
        rpcHeaders = req.headers;
        if (!rpcUp) {
          res.statusCode = 503;
          return res.end();
        }
        const { method } = JSON.parse(raw);
        return send({
          result:
            method === 'edgecore.GetStatus'
              ? { address: rpcAddress }
              : { Summary: rpcAddress + '11'.repeat(241) },
        });
      }
      if (req.url === '/nodes') {
        return send({ nodes: managerNodes.map(({ name }) => ({ name, status: 'running' })) });
      }
      const status = req.url?.match(/^\/nodes\/([^/]+)\/status$/);
      const node = managerNodes.find(({ name }) => name === status?.[1]);
      if (node) return send({ rpc: { address: node.address } });
      return send({});
    });
  });
  const port = await listen(fake);
  fakeUrl = `http://127.0.0.1:${port}`;
  serverHost = `127.0.0.1:${port}`;

  const { default: dataSource } = await import('../src/database/data-source');
  db = dataSource;
  await db.initialize();
  await db.dropDatabase();
  await db.runMigrations();
  entities = {
    ...(await import('../src/database/entities/Address')),
    ...(await import('../src/database/entities/EdgeNode')),
    ...(await import('../src/database/entities/AdminUser')),
    ...(await import('../src/database/entities/AdminSession')),
  };

  const user = await db
    .getRepository(entities.AdminUser)
    .save({ username: 'test', passwordHash: 'unused' });
  token = 'test-session';
  await db.getRepository(entities.AdminSession).save({
    adminUserId: user.id,
    sessionToken: token,
    expiresAt: new Date(Date.now() + 3_600_000),
  });

  const { default: express } = await import('express');
  const { default: cookieParser } = await import('cookie-parser');
  const { default: routes } = await import('../src/api/adminRoutes');
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api/admin', routes);
  api = http.createServer(app);
  await listen(api);
});

after(async () => {
  if (!databaseUrl) return;
  api.close();
  fake.close();
  await db.destroy();
});

test('requires an admin session', options, async () => {
  const valid = token;
  token = 'wrong';
  assert.equal((await call('/external-nodes')).status, 401);
  token = valid;
});

test('adds a node from its RPC URL without leaking the manager key', options, async () => {
  const { status, body } = await call('/external-nodes', { name: 'partner', rpcUrl: fakeUrl });
  assert.equal(status, 201);
  assert.equal(body.address, addressOf('aa'));
  assert.equal(body.summary, summaryOf('aa'));
  assert.equal(body.isRunning, true);
  assert.equal(rpcHeaders['x-api-key'], undefined);

  const duplicate = await call('/external-nodes', { name: 'again', summary: summaryOf('aa') });
  assert.equal(duplicate.status, 409);
});

test('adds a node from its summary alone, with an unknown running state', options, async () => {
  const { status, body } = await call('/external-nodes', { name: 'bare', summary: summaryOf('bb') });
  assert.equal(status, 201);
  assert.equal(body.address, addressOf('bb'));
  assert.equal(body.isRunning, null);
});

test('rejects a summary of another address and a node without identity', options, async () => {
  const mismatch = await call('/external-nodes', {
    name: 'x',
    address: addressOf('cc'),
    summary: summaryOf('dd'),
  });
  assert.equal(mismatch.status, 400);
  assert.equal((await call('/external-nodes', { name: 'x' })).status, 400);
});

test('the hourly check follows monitored nodes and leaves unmonitored ones alone', options, async () => {
  await register(addressOf('aa'));
  await register(addressOf('bb'));
  const { SnapshotService } = await import('../src/services/SnapshotService');
  const hourly = () => (new SnapshotService() as any).updateNodeStatuses();

  rpcUp = false;
  await hourly();
  assert.equal(await isLive(addressOf('aa')), false);
  assert.equal(await isLive(addressOf('bb')), true);

  rpcUp = true;
  await hourly();
  assert.equal(await isLive(addressOf('aa')), true);

  rpcAddress = addressOf('ee');
  await hourly();
  assert.equal(await isLive(addressOf('aa')), false);
  rpcAddress = addressOf('aa');
});

test('refuses manager actions on external nodes', options, async () => {
  const [node] = (await call('/external-nodes')).body.nodes;
  for (const action of ['start', 'stop']) {
    const { status, body } = await call(`/nodes/${node.id}/${action}`, {});
    assert.equal(status, 400);
    assert.match(body.error, /not controlled through the manager/);
  }
  const fee = await call(`/nodes/${node.id}/set-fee`, { rewardWallet: addressOf('11'), splitFee: 1 });
  assert.equal(fee.status, 400);
});

test('edits a node, and removes it only once it is inactive', options, async () => {
  const node = (await call('/external-nodes')).body.nodes.find((n: any) => n.nodeId === 'bare');
  const renamed = await call(`/external-nodes/${node.id}`, { name: 'renamed' });
  assert.equal(renamed.body.nodeId, 'renamed');
  assert.equal(renamed.body.summary, node.summary);

  assert.equal((await call(`/external-nodes/${node.id}/remove`, {})).status, 409);
  await db.query(`UPDATE edge_nodes SET "isActive" = false`);
  assert.equal((await call(`/external-nodes/${node.id}/remove`, {})).status, 200);
  assert.equal((await call(`/external-nodes/${node.id}/remove`, {})).status, 404);
});

test('a node that shows up on a manager becomes managed and keeps its record', options, async () => {
  const [external] = (await call('/external-nodes')).body.nodes;
  managerNodes = [{ name: 'node-001', address: addressOf('aa') }];
  const added = await call('/servers', { ipAddress: serverHost, maxEdgeNodes: 5 });
  assert.equal(added.status, 201);
  assert.equal(added.body.managedNodes.length, 1);
  assert.equal(added.body.managedNodes[0].id, external.id);
  assert.equal(added.body.managedNodes[0].nodeId, 'node-001');
  assert.equal(added.body.managedNodes[0].summary, summaryOf('aa'));
  assert.deepEqual((await call('/external-nodes')).body.nodes, []);
  assert.equal((await call(`/external-nodes/${external.id}/remove`, {})).status, 404);
});
