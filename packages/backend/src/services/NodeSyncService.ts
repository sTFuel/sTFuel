import AppDataSource from '../database/data-source';
import { Address } from '../database/entities/Address';
import { EdgeNode } from '../database/entities/EdgeNode';
import { ManagedNode } from '../database/entities/ManagedNode';
import { Server } from '../database/entities/Server';
import { EdgeNodeManagerService, NodeListItem, NodeStatus } from './EdgeNodeManagerService';
import { ExternalNodeService } from './ExternalNodeService';

const normalizeAddress = (rawAddress?: string | null): string | null => {
  if (!rawAddress) return null;
  const address = rawAddress.toLowerCase();
  return address.startsWith('0x') ? address : `0x${address}`;
};

export const extractAddressFromStatus = (status: NodeStatus): string | null =>
  normalizeAddress(status.rpc?.status?.address) || normalizeAddress(status.rpc?.address);

export const extractSummaryFromStatus = (status: NodeStatus): string | null => {
  const summaryObj = status.rpc?.summary;
  if (!summaryObj) return null;
  if (typeof summaryObj.Summary === 'string') {
    return summaryObj.Summary;
  }
  return Object.values(summaryObj).find((value) => typeof value === 'string') || null;
};

const isRunning = (node: NodeListItem): boolean => node.status?.toLowerCase() === 'running';

/** Brings the database in line with what each Edge Node Manager reports. */
export class NodeSyncService {
  private manager = new EdgeNodeManagerService();
  private externalNodes = new ExternalNodeService();

  private get nodes() {
    return AppDataSource.getRepository(ManagedNode);
  }

  async syncAll(): Promise<void> {
    const servers = await AppDataSource.getRepository(Server).find();
    for (const server of servers) {
      try {
        await this.syncServer(server);
      } catch (error) {
        console.error(`Failed to sync server ${server.ipAddress}:`, error);
      }
    }
  }

  /** Updates the server's health and its nodes. Sets server.isHealthy. */
  async syncServer(server: Server): Promise<void> {
    server.isHealthy = await this.manager.checkServerHealth(server.ipAddress);
    await AppDataSource.getRepository(Server).update({ id: server.id }, { isHealthy: server.isHealthy });

    let reported: NodeListItem[] = [];
    if (server.isHealthy) {
      try {
        reported = await this.manager.listNodes(server.ipAddress);
      } catch (error) {
        // The manager is up but refused the request, for example over a wrong API
        // key. That says nothing about its nodes, so leave them as they are.
        console.error(`Failed to list nodes for server ${server.ipAddress}:`, error);
        return;
      }
    }

    for (const node of reported) {
      try {
        await this.syncNode(server, node);
      } catch (error) {
        console.error(`Failed to sync node ${node.name} on server ${server.ipAddress}:`, error);
      }
    }

    const running = new Set(reported.filter(isRunning).map((node) => node.name));
    for (const node of await this.nodes.find({ where: { serverId: server.id } })) {
      const live = running.has(node.nodeId);
      await this.nodes.update({ id: node.id }, { isRunning: live });
      await AppDataSource.getRepository(EdgeNode).update({ addressId: node.addressId }, { isLive: live });
    }
  }

  /** Links a node the database doesn't know under this server yet */
  private async syncNode(server: Server, node: NodeListItem): Promise<void> {
    if (await this.nodes.findOne({ where: { nodeId: node.name, serverId: server.id } })) return;

    const status = await this.manager.getNodeStatus(server.ipAddress, node.name);
    const address = extractAddressFromStatus(status);
    if (!address) {
      console.warn(`Unable to determine address for node ${node.name} on server ${server.ipAddress}`);
      return;
    }

    const addressRepo = AppDataSource.getRepository(Address);
    await addressRepo.createQueryBuilder().insert().values({ address }).orIgnore().execute();
    const { id: addressId } = await addressRepo.findOneOrFail({ where: { address } });

    const existing = await this.nodes.findOne({ where: { addressId }, relations: ['server'] });
    if (existing?.server && !(await this.hasMoved(existing, existing.server, node))) {
      console.warn(`Node ${address} on ${server.ipAddress} already belongs to ${existing.server.ipAddress}`);
      return;
    }

    let keystore: object | null = existing?.keystore || null;
    try {
      keystore = await this.manager.getNodeKeystore(server.ipAddress, node.name);
    } catch (error) {
      console.warn(`Failed to fetch keystore for node ${node.name}:`, error);
    }

    const details = {
      serverId: server.id,
      nodeId: node.name,
      keystore,
      summary: extractSummaryFromStatus(status) || existing?.summary || null,
      isRunning: isRunning(node),
    };
    if (!existing) {
      await this.nodes.save(this.nodes.create({ addressId, ...details }));
    } else if (!existing.server) {
      await this.externalNodes.adopt(existing, details);
    } else {
      Object.assign(existing, details, { server });
      await this.nodes.save(existing);
      console.log(`Node ${address} moved to server ${server.ipAddress}`);
    }
  }

  /**
   * A node has moved when it runs on the new server and no longer on its old
   * one. While both hold a copy, the running one counts.
   */
  private async hasMoved(existing: ManagedNode, oldServer: Server, node: NodeListItem): Promise<boolean> {
    if (!isRunning(node)) return false;
    if (!(await this.manager.checkServerHealth(oldServer.ipAddress))) return true;
    try {
      const oldNodes = await this.manager.listNodes(oldServer.ipAddress);
      return !oldNodes.some((old) => old.name === existing.nodeId && isRunning(old));
    } catch {
      return false; // can't tell, so leave the node where it is
    }
  }
}
