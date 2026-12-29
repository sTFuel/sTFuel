/**
 * Moves nodes between Edge Node Managers against a real, disposable PostgreSQL
 * database. Skipped unless TEST_DATABASE_URL is set.
 */
import 'reflect-metadata';
import assert from 'node:assert/strict';
import http from 'node:http';
import { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { parseServerAddress, serverBaseUrl } from '../src/services/serverAddress';

const databaseUrl = process.env.TEST_DATABASE_URL;
const options = { skip: databaseUrl ? false : 'TEST_DATABASE_URL is not set' };

const wallet = '0x' + 'a'.repeat(40);

let db: any;
let sync: any;
let entities: any;
let api: http.Server;
let oldManager: ReturnType<typeof createManager>;
let newManager: ReturnType<typeof createManager>;

const listen = (server: http.Server) =>
  new Promise<string>((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve(`127.0.0.1:${(server.address() as AddressInfo).port}`))
  );

function createManager() {
  const state = { up: true, authorized: true, host: '', nodes: [] as { name: string; address: string; status: string }[] };
  const server = http.createServer((req, res) => {
    const send = (code: number, body: object) => {
      res.writeHead(code, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (!state.up) return send(503, {});
    if (req.url === '/health') return send(200, {});
    if (!state.authorized) return send(401, { error: 'Invalid API key' });
    if (req.url === '/nodes') return send(200, { nodes: state.nodes });
    const node = state.nodes.find(({ name }) => req.url!.startsWith(`/nodes/${name}/`));
    if (!node) return send(404, {});
    return send(200, req.url!.endsWith('/status') ? { rpc: { address: node.address } } : { address: node.address });
  });
  return { state, server };
}

const post = async (path: string, body: object = {}) => {
  const { port } = api.address() as AddressInfo;
  const response = await fetch(`http://127.0.0.1:${port}/api/admin${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-session': 'test-session' },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
};
const nodes = () => db.getRepository(entities.ManagedNode).find({ order: { id: 'ASC' } });

before(async () => {
  if (!databaseUrl) return;
  assert.match(new URL(databaseUrl).pathname, /test/, 'TEST_DATABASE_URL must name a database containing "test"');
  Object.assign(process.env, { DATABASE_URL: databaseUrl, NODE_ENV: 'test' });
  db = (await import('../src/database/data-source')).default;
  await db.initialize();
  entities = {
    ...(await import('../src/database/entities/ManagedNode')),
    ...(await import('../src/database/entities/AdminUser')),
    ...(await import('../src/database/entities/AdminSession')),
  };
  sync = new (await import('../src/services/NodeSyncService')).NodeSyncService();
  oldManager = createManager();
  newManager = createManager();
  oldManager.state.host = await listen(oldManager.server);
  newManager.state.host = await listen(newManager.server);

  const { default: express } = await import('express');
  const { default: cookieParser } = await import('cookie-parser');
  const app = express();
  app.use(cookieParser(), express.json());
  app.use('/api/admin', (await import('../src/api/adminRoutes')).default);
  api = http.createServer(app);
  await listen(api);
});

beforeEach(async () => {
  if (!databaseUrl) return;
  await db.dropDatabase();
  await db.runMigrations();
  const user = await db.getRepository(entities.AdminUser).save({ username: 'test', passwordHash: 'unused' });
  await db.getRepository(entities.AdminSession).save({
    adminUserId: user.id,
    sessionToken: 'test-session',
    expiresAt: new Date(Date.now() + 3_600_000),
  });
  Object.assign(oldManager.state, { up: true, authorized: true, nodes: [{ name: 'node-001', address: wallet, status: 'running' }] });
  Object.assign(newManager.state, { up: true, authorized: true, nodes: [] });
});

after(async () => {
  if (!databaseUrl) return;
  [api, oldManager.server, newManager.server].forEach((server) => server.close());
  await db.destroy();
});

test('server addresses may be a host, a port or an https URL', () => {
  assert.equal(parseServerAddress(' 10.0.0.1 '), '10.0.0.1');
  assert.equal(parseServerAddress('http://10.0.0.1:3000/'), '10.0.0.1:3000');
  assert.equal(parseServerAddress('https://nodes.example.com/'), 'https://nodes.example.com');
  for (const bad of ['', undefined, 'ftp://x', 'host/path', 'user:pw@host', 'a b']) {
    assert.throws(() => parseServerAddress(bad), String(bad));
  }
  assert.equal(serverBaseUrl('10.0.0.1'), 'http://10.0.0.1');
  assert.equal(serverBaseUrl('https://nodes.example.com'), 'https://nodes.example.com');
});

test('changing the address keeps the server and its nodes', options, async () => {
  const added = await post('/servers', { ipAddress: oldManager.state.host, maxEdgeNodes: 5 });
  assert.equal(added.status, 201);
  assert.equal(added.body.managedNodes[0].isRunning, true);

  oldManager.state.up = false;
  newManager.state.nodes = oldManager.state.nodes;
  const moved = await post(`/servers/${added.body.id}`, { ipAddress: newManager.state.host });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.ipAddress, newManager.state.host);
  assert.equal(moved.body.maxEdgeNodes, 5);
  assert.equal(moved.body.managedNodes[0].id, added.body.managedNodes[0].id);
  assert.equal(moved.body.managedNodes[0].isRunning, true);
});

test('an address without a manager is refused', options, async () => {
  const added = await post('/servers', { ipAddress: oldManager.state.host, maxEdgeNodes: 5 });
  newManager.state.up = false;
  const moved = await post(`/servers/${added.body.id}`, { ipAddress: newManager.state.host });
  assert.equal(moved.status, 400);
  const taken = await post(`/servers/${added.body.id}`, { maxEdgeNodes: 0 });
  assert.equal(taken.status, 400);
});

test('a node follows its wallet to a second server once it stopped on the first', options, async () => {
  const first = await post('/servers', { ipAddress: oldManager.state.host, maxEdgeNodes: 5 });
  newManager.state.nodes = [{ name: 'renamed', address: wallet, status: 'running' }];
  const second = await post('/servers', { ipAddress: newManager.state.host, maxEdgeNodes: 5 });
  let [node, ...others] = await nodes();
  assert.equal(node.serverId, first.body.id, 'still runs on the first server');

  oldManager.state.nodes[0].status = 'stopped';
  await sync.syncAll();
  await sync.syncAll(); // and it doesn't bounce back
  [node, ...others] = await nodes();
  assert.equal(others.length, 0);
  assert.equal(node.serverId, second.body.id);
  assert.equal(node.nodeId, 'renamed');
  assert.equal(node.isRunning, true);
});

test('two servers may use the same node names', options, async () => {
  await post('/servers', { ipAddress: oldManager.state.host, maxEdgeNodes: 5 });
  newManager.state.nodes = [{ name: 'node-001', address: '0x' + 'b'.repeat(40), status: 'running' }];
  await post('/servers', { ipAddress: newManager.state.host, maxEdgeNodes: 5 });
  assert.equal((await nodes()).length, 2);
});

test('nodes count as down when the server is, but not over a wrong API key', options, async () => {
  await post('/servers', { ipAddress: oldManager.state.host, maxEdgeNodes: 5 });
  oldManager.state.authorized = false;
  await sync.syncAll();
  assert.equal((await nodes())[0].isRunning, true);
  oldManager.state.up = false;
  await sync.syncAll();
  assert.equal((await nodes())[0].isRunning, false);
});
