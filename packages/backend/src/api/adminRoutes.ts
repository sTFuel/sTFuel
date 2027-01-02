import { Router, Request, Response } from 'express';
import AppDataSource from '../database/data-source';
import { Server } from '../database/entities/Server';
import { ManagedNode } from '../database/entities/ManagedNode';
import { Address } from '../database/entities/Address';
import { AdminAuthService } from '../services/AdminAuthService';
import { EdgeNodeManagerService, NodeStatus } from '../services/EdgeNodeManagerService';
import { NodeSyncService, extractAddressFromStatus, extractSummaryFromStatus } from '../services/NodeSyncService';
import { parseServerAddress } from '../services/serverAddress';
import { ExternalNodeService } from '../services/ExternalNodeService';
import { ExternalNodeError } from '../services/nodeSummary';
import { NodeStakeReconciliationService } from '../services/NodeStakeReconciliationService';
import { adminAuthMiddleware, AuthenticatedRequest } from '../middleware/adminAuth';

const router = Router();
const adminAuthService = new AdminAuthService();
const edgeNodeManagerService = new EdgeNodeManagerService();
const externalNodeService = new ExternalNodeService();
const nodeSyncService = new NodeSyncService();

// Created lazily so importing this module (e.g. in tests) does not open an RPC
// connection before the environment is configured.
let nodeStakeReconciliationService: NodeStakeReconciliationService | null = null;
const getNodeStakeReconciliationService = (): NodeStakeReconciliationService => {
  if (!nodeStakeReconciliationService) {
    nodeStakeReconciliationService = new NodeStakeReconciliationService();
  }
  return nodeStakeReconciliationService;
};

const EXTERNAL_NODE_MESSAGE = 'External nodes are not controlled through the manager';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const fetchNodeStatusWithRetry = async (
  server: Server,
  nodeName: string,
  retries: number = 5,
  delayMs: number = 2000
): Promise<NodeStatus | null> => {
  for (let attempt = 0; attempt < retries; attempt++) {
    try {
      const status = await edgeNodeManagerService.getNodeStatus(server.ipAddress, nodeName);
      const address = extractAddressFromStatus(status);
      if (address) {
        return status;
      }
    } catch (error) {
      console.warn(
        `Attempt ${attempt + 1} to fetch status for node ${nodeName} on ${server.ipAddress} failed:`,
        error
      );
    }
    await sleep(delayMs);
  }
  return null;
};

const toServerView = async (serverId: number) => {
  const server = await AppDataSource.getRepository(Server).findOneOrFail({
    where: { id: serverId },
    relations: ['managedNodes', 'managedNodes.address'],
  });
  return {
    id: server.id,
    ipAddress: server.ipAddress,
    isHealthy: server.isHealthy,
    maxEdgeNodes: server.maxEdgeNodes,
    currentNodeCount: server.managedNodes.length,
    managedNodes: server.managedNodes.map((node) => ({
      id: node.id,
      nodeId: node.nodeId,
      address: node.address?.address,
      summary: node.summary,
      isRunning: node.isRunning,
    })),
    createdAt: server.createdAt,
    updatedAt: server.updatedAt,
  };
};

// Login endpoint (no auth required)
router.post('/login', async (req: Request, res: Response) => {
  try {
    const { username, password } = req.body;

    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const { sessionToken, expiresAt } = await adminAuthService.login(username, password);

    // Set session cookie
    // Use 'none' for cross-site requests (frontend on different domain)
    // 'none' requires secure: true
    const isProduction = process.env.NODE_ENV === 'production';
    const isHttps = req.protocol === 'https' || req.get('x-forwarded-proto') === 'https';
    
    res.cookie('adminSession', sessionToken, {
      httpOnly: true,
      secure: isHttps, // Must be true for sameSite: 'none', and when using HTTPS
      sameSite: isProduction && isHttps ? 'none' : 'lax', // 'none' for cross-site HTTPS, 'lax' for same-site
      expires: expiresAt,
      path: '/',
    });

    // Also return token in response for cross-site cookie issues
    // Frontend can store in localStorage and send as header
    res.json({ success: true, expiresAt, sessionToken });
  } catch (error: any) {
    res.status(401).json({ error: error.message || 'Login failed' });
  }
});

// Logout endpoint (no auth required - just clears session)
router.post('/logout', async (req: Request, res: Response) => {
  try {
    const sessionToken = req.cookies?.adminSession || req.headers['x-admin-session'] as string;
    if (sessionToken) {
      try {
        await adminAuthService.logout(sessionToken);
      } catch (error) {
        // Ignore errors if session doesn't exist
        console.log('Session already invalid or expired');
      }
    }

    res.clearCookie('adminSession');
    res.json({ success: true });
  } catch (error: any) {
    res.status(500).json({ error: error.message || 'Logout failed' });
  }
});

// Get all servers with node information
router.get('/servers', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const servers = await AppDataSource.getRepository(Server).find({ order: { id: 'ASC' } });
    res.json({ servers: await Promise.all(servers.map((server) => toServerView(server.id))) });
  } catch (error: any) {
    console.error('Error fetching servers:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch servers' });
  }
});

// Compare each node's stake on the Theta base layer against what the
// NodeManager contract expects to hold there, so an admin can spot a node that
// holds stake from an outside source before it blocks automatic staking.
router.get('/nodes/stake-check', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const result = await getNodeStakeReconciliationService().reconcile();
    res.json(result);
  } catch (error: any) {
    console.error('Error reconciling node stake:', error);
    res.status(500).json({ error: error.message || 'Failed to reconcile node stake' });
  }
});

// Add new server
router.post('/servers', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { maxEdgeNodes } = req.body;

    if (!req.body.ipAddress || !maxEdgeNodes) {
      res.status(400).json({ error: 'ipAddress and maxEdgeNodes are required' });
      return;
    }

    if (!Number.isInteger(maxEdgeNodes) || maxEdgeNodes <= 0) {
      res.status(400).json({ error: 'maxEdgeNodes must be a positive integer' });
      return;
    }

    let ipAddress: string;
    try {
      ipAddress = parseServerAddress(req.body.ipAddress);
    } catch (error: any) {
      res.status(400).json({ error: error.message });
      return;
    }

    // Check if server already exists
    const serverRepo = AppDataSource.getRepository(Server);
    const existing = await serverRepo.findOne({ where: { ipAddress } });
    if (existing) {
      res.status(400).json({ error: 'Server with this IP address already exists' });
      return;
    }

    const server = await serverRepo.save(serverRepo.create({ ipAddress, maxEdgeNodes }));

    // Checks the server's health and links the nodes it already runs
    await nodeSyncService.syncServer(server);

    res.status(201).json(await toServerView(server.id));
  } catch (error: any) {
    console.error('Error creating server:', error);
    res.status(500).json({ error: error.message || 'Failed to create server' });
  }
});

// Change a server's address or capacity, for example after moving its manager
// to a new machine. POST, because the CORS setup allows only GET and POST.
router.post('/servers/:id', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const serverRepo = AppDataSource.getRepository(Server);
    const server = await serverRepo.findOne({ where: { id: parseInt(req.params.id) } });
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    const { maxEdgeNodes } = req.body;
    if (maxEdgeNodes !== undefined) {
      if (!Number.isInteger(maxEdgeNodes) || maxEdgeNodes <= 0) {
        res.status(400).json({ error: 'maxEdgeNodes must be a positive integer' });
        return;
      }
      server.maxEdgeNodes = maxEdgeNodes;
    }

    if (req.body.ipAddress !== undefined) {
      let ipAddress: string;
      try {
        ipAddress = parseServerAddress(req.body.ipAddress);
      } catch (error: any) {
        res.status(400).json({ error: error.message });
        return;
      }

      if (ipAddress !== server.ipAddress) {
        if (await serverRepo.findOne({ where: { ipAddress } })) {
          res.status(400).json({ error: 'Another server already uses this address' });
          return;
        }
        if (!(await edgeNodeManagerService.checkServerHealth(ipAddress))) {
          res.status(400).json({ error: `No Edge Node Manager answers at ${ipAddress}` });
          return;
        }
        server.ipAddress = ipAddress;
      }
    }

    await serverRepo.save(server);
    await nodeSyncService.syncServer(server);
    res.json(await toServerView(server.id));
  } catch (error: any) {
    console.error('Error updating server:', error);
    res.status(500).json({ error: error.message || 'Failed to update server' });
  }
});

// Create new node on server
router.post('/nodes', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const { serverId, name, keystore } = req.body;

    if (!serverId || !name) {
      res.status(400).json({ error: 'serverId and name are required' });
      return;
    }

    const serverRepo = AppDataSource.getRepository(Server);
    const managedNodeRepo = AppDataSource.getRepository(ManagedNode);
    const addressRepo = AppDataSource.getRepository(Address);

    // Check if server exists
    const server = await serverRepo.findOne({ where: { id: serverId } });
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    // Check if server is healthy
    if (!server.isHealthy) {
      res.status(400).json({ error: 'Server is not healthy' });
      return;
    }

    // Check if max nodes reached
    const nodeCount = await managedNodeRepo.count({ where: { serverId: server.id } });
    if (nodeCount >= server.maxEdgeNodes) {
      res.status(400).json({ error: `Maximum number of nodes (${server.maxEdgeNodes}) reached for this server` });
      return;
    }

    // Create node on the server
    let nodeResponse;
    try {
      nodeResponse = await edgeNodeManagerService.createNode(server.ipAddress, name, keystore);
    } catch (error: any) {
      res.status(500).json({ error: `Failed to create node on server: ${error.message}` });
      return;
    }

    const nodeName = nodeResponse?.name || name;

    const nodeStatus =
      (await fetchNodeStatusWithRetry(server, nodeName)) ||
      (await edgeNodeManagerService.getNodeStatus(server.ipAddress, nodeName));

    const normalizedAddress = extractAddressFromStatus(nodeStatus);
    if (!normalizedAddress) {
      res.status(500).json({ error: 'Unable to determine node address from server response' });
      return;
    }

    let addressEntity =
      (await addressRepo.findOne({ where: { address: normalizedAddress } })) ||
      addressRepo.create({ address: normalizedAddress });

    if (!addressEntity.id) {
      addressEntity = await addressRepo.save(addressEntity);
    }

    const existingByNode = await managedNodeRepo.findOne({
      where: { nodeId: nodeName, serverId: server.id },
    });
    const existingByAddress = await managedNodeRepo.findOne({ where: { addressId: addressEntity.id } });

    if (existingByNode || (existingByAddress && existingByAddress.serverId !== null)) {
      res.status(400).json({ error: 'A managed node with this address or node name already exists' });
      return;
    }

    const summary = extractSummaryFromStatus(nodeStatus);

    // Determine if node is running from status
    const containerStatus = nodeStatus?.container?.status?.toLowerCase();
    const metadataStatus = nodeStatus?.metadata?.status?.toLowerCase();
    const isRunning = containerStatus === 'running' || metadataStatus === 'running';

    // Get keystore if not provided
    let nodeKeystore = keystore;
    if (!nodeKeystore) {
      try {
        nodeKeystore = await edgeNodeManagerService.getNodeKeystore(server.ipAddress, nodeName);
      } catch (error) {
        console.warn('Failed to fetch keystore:', error);
      }
    }

    // An external node with this address becomes managed
    if (existingByAddress) {
      await externalNodeService.adopt(existingByAddress, {
        serverId: server.id,
        nodeId: nodeName,
        keystore: nodeKeystore || null,
        summary,
        isRunning,
      });
      const adopted = await managedNodeRepo.findOneOrFail({ where: { id: existingByAddress.id } });
      res.status(201).json({
        id: adopted.id,
        addressId: adopted.addressId,
        serverId: adopted.serverId,
        nodeId: adopted.nodeId,
        address: addressEntity.address,
        summary: adopted.summary,
        isRunning: adopted.isRunning,
        createdAt: adopted.createdAt,
        updatedAt: adopted.updatedAt,
      });
      return;
    }

    // Create managed node record
    const managedNode = managedNodeRepo.create({
      addressId: addressEntity.id,
      serverId: server.id,
      nodeId: nodeName,
      keystore: nodeKeystore || null,
      summary: summary || null,
      isRunning: isRunning,
    });

    const savedNode = await managedNodeRepo.save(managedNode);

    res.status(201).json({
      id: savedNode.id,
      addressId: savedNode.addressId,
      serverId: savedNode.serverId,
      nodeId: savedNode.nodeId,
      address: addressEntity.address,
      summary: savedNode.summary,
      isRunning: savedNode.isRunning,
      createdAt: savedNode.createdAt,
      updatedAt: savedNode.updatedAt,
    });
  } catch (error: any) {
    console.error('Error creating node:', error);
    res.status(500).json({ error: error.message || 'Failed to create node' });
  }
});

const handleExternalNodeRequest =
  (action: string, handler: (req: AuthenticatedRequest, res: Response) => Promise<void>) =>
  async (req: AuthenticatedRequest, res: Response) => {
    try {
      await handler(req, res);
    } catch (error: any) {
      if (error instanceof ExternalNodeError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      console.error(`Failed to ${action} external node:`, error);
      res.status(500).json({ error: `Failed to ${action} external node` });
    }
  };

// External nodes: tracked by sTFuel, not controlled by any manager.
// GET and POST only, because those are the methods the CORS setup allows.
router.get(
  '/external-nodes',
  adminAuthMiddleware,
  handleExternalNodeRequest('list', async (_req, res) => {
    res.json({ nodes: await externalNodeService.list() });
  })
);

router.post(
  '/external-nodes',
  adminAuthMiddleware,
  handleExternalNodeRequest('add', async (req, res) => {
    res.status(201).json(await externalNodeService.create(req.body));
  })
);

router.post(
  '/external-nodes/:id',
  adminAuthMiddleware,
  handleExternalNodeRequest('update', async (req, res) => {
    res.json(await externalNodeService.update(Number(req.params.id), req.body));
  })
);

router.post(
  '/external-nodes/:id/remove',
  adminAuthMiddleware,
  handleExternalNodeRequest('remove', async (req, res) => {
    await externalNodeService.remove(Number(req.params.id));
    res.json({ success: true });
  })
);

router.post(
  '/external-nodes/:id/refresh',
  adminAuthMiddleware,
  handleExternalNodeRequest('refresh', async (req, res) => {
    res.json(await externalNodeService.refresh(Number(req.params.id)));
  })
);

// Start node
router.post('/nodes/:id/start', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const nodeId = parseInt(req.params.id);
    const managedNodeRepo = AppDataSource.getRepository(ManagedNode);
    const serverRepo = AppDataSource.getRepository(Server);

    const node = await managedNodeRepo.findOne({
      where: { id: nodeId },
      relations: ['server'],
    });

    if (!node) {
      res.status(404).json({ error: 'Node not found' });
      return;
    }

    if (!node.server) {
      res.status(400).json({ error: EXTERNAL_NODE_MESSAGE });
      return;
    }

    if (!node.server.isHealthy) {
      res.status(400).json({ error: 'Server is not healthy' });
      return;
    }

    await edgeNodeManagerService.startNode(node.server.ipAddress, node.nodeId);

    // Update isRunning status
    node.isRunning = true;
    await managedNodeRepo.save(node);

    res.json({ success: true, message: 'Node started successfully' });
  } catch (error: any) {
    console.error('Error starting node:', error);
    res.status(500).json({ error: error.message || 'Failed to start node' });
  }
});

// Stop node
router.post('/nodes/:id/stop', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const nodeId = parseInt(req.params.id);
    const managedNodeRepo = AppDataSource.getRepository(ManagedNode);
    const serverRepo = AppDataSource.getRepository(Server);

    const node = await managedNodeRepo.findOne({
      where: { id: nodeId },
      relations: ['server'],
    });

    if (!node) {
      res.status(404).json({ error: 'Node not found' });
      return;
    }

    if (!node.server) {
      res.status(400).json({ error: EXTERNAL_NODE_MESSAGE });
      return;
    }

    if (!node.server.isHealthy) {
      res.status(400).json({ error: 'Server is not healthy' });
      return;
    }

    await edgeNodeManagerService.stopNode(node.server.ipAddress, node.nodeId);

    // Update isRunning status
    node.isRunning = false;
    await managedNodeRepo.save(node);

    res.json({ success: true, message: 'Node stopped successfully' });
  } catch (error: any) {
    console.error('Error stopping node:', error);
    res.status(500).json({ error: error.message || 'Failed to stop node' });
  }
});

// Set node fee
router.post('/nodes/:id/set-fee', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const nodeId = parseInt(req.params.id);
    const { rewardWallet, splitFee } = req.body;

    // Validate inputs
    if (!rewardWallet || typeof rewardWallet !== 'string') {
      res.status(400).json({ error: 'rewardWallet is required and must be a string' });
      return;
    }

    // Validate address format (0x followed by 40 hex characters)
    const addressRegex = /^0x[a-fA-F0-9]{40}$/;
    if (!addressRegex.test(rewardWallet)) {
      res.status(400).json({ error: 'Invalid rewardWallet address format' });
      return;
    }

    if (splitFee === undefined || splitFee === null || typeof splitFee !== 'number') {
      res.status(400).json({ error: 'splitFee is required and must be a number' });
      return;
    }

    if (!Number.isInteger(splitFee) || splitFee < 0 || splitFee > 1000) {
      res.status(400).json({ error: 'splitFee must be an integer between 0 and 1000 (0-10%)' });
      return;
    }

    const managedNodeRepo = AppDataSource.getRepository(ManagedNode);
    const serverRepo = AppDataSource.getRepository(Server);

    const node = await managedNodeRepo.findOne({
      where: { id: nodeId },
      relations: ['server'],
    });

    if (!node) {
      res.status(404).json({ error: 'Node not found' });
      return;
    }

    if (!node.server) {
      res.status(400).json({ error: EXTERNAL_NODE_MESSAGE });
      return;
    }

    if (!node.server.isHealthy) {
      res.status(400).json({ error: 'Server is not healthy' });
      return;
    }

    try {
      const response = await edgeNodeManagerService.setRewardDistribution(
        node.server.ipAddress,
        node.nodeId,
        rewardWallet,
        splitFee
      );

      // Check if the response indicates success or failure
      if (response.success === false) {
        res.status(400).json({
          success: false,
          error: response.error || 'Failed to set reward distribution',
        });
        return;
      }

      // Success response
      res.json({
        success: true,
        transactionHash: response.transactionHash,
        message: response.message || 'Reward distribution set successfully',
      });
    } catch (error: any) {
      // Handle API errors (including insufficient TFuel)
      const errorMessage = error.message || 'Failed to set reward distribution';
      
      // Try to parse error message for insufficient TFuel
      if (errorMessage.includes('Insufficient TFuel')) {
        res.status(400).json({
          success: false,
          error: errorMessage,
        });
      } else {
        console.error('Error setting reward distribution:', error);
        res.status(500).json({
          success: false,
          error: errorMessage,
        });
      }
    }
  } catch (error: any) {
    console.error('Error setting node fee:', error);
    res.status(500).json({ error: error.message || 'Failed to set node fee' });
  }
});

// Refresh server status and node statuses
router.post('/servers/:id/refresh', adminAuthMiddleware, async (req: AuthenticatedRequest, res: Response) => {
  try {
    const server = await AppDataSource.getRepository(Server).findOne({
      where: { id: parseInt(req.params.id) },
    });
    if (!server) {
      res.status(404).json({ error: 'Server not found' });
      return;
    }

    await nodeSyncService.syncServer(server);
    res.json(await toServerView(server.id));
  } catch (error: any) {
    console.error('Error refreshing server:', error);
    res.status(500).json({ error: error.message || 'Failed to refresh server' });
  }
});

export default router;

