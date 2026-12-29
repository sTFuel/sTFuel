import fetch from 'node-fetch';
import { IsNull } from 'typeorm';
import AppDataSource from '../database/data-source';
import { Address } from '../database/entities/Address';
import { EdgeNode } from '../database/entities/EdgeNode';
import { ManagedNode } from '../database/entities/ManagedNode';
import { ExternalNodeError, parseAddress, parseRpcUrl, parseSummary } from './nodeSummary';

const RPC_TIMEOUT_MS = 5000;
const RPC_MAX_RESPONSE_BYTES = 256 * 1024;

export interface ExternalNodeInput {
  name?: unknown;
  address?: unknown;
  summary?: unknown;
  rpcUrl?: unknown;
}

export interface ExternalNodeView {
  id: number;
  nodeId: string;
  address?: string;
  summary: string | null;
  rpcUrl: string | null;
  /** null when the node has no RPC URL, so its state cannot be checked */
  isRunning: boolean | null;
  createdAt: Date;
  updatedAt: Date;
}

const optionalString = (value: unknown, field: string): string | null => {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw new ExternalNodeError(`${field} must be a string`);
  }
  return value.trim() || null;
};

/**
 * Tracks edge nodes that run outside of any Edge Node Manager. They are stored
 * as managed_nodes rows without a server. sTFuel can register, stake to and
 * monitor them, but cannot start, stop or reconfigure them.
 */
export class ExternalNodeService {
  private get nodes() {
    return AppDataSource.getRepository(ManagedNode);
  }

  async list(): Promise<ExternalNodeView[]> {
    const nodes = await this.nodes.find({
      where: { serverId: IsNull() },
      relations: ['address'],
      order: { id: 'ASC' },
    });
    return nodes.map(this.toView);
  }

  async create(input: ExternalNodeInput): Promise<ExternalNodeView> {
    const name = this.parseName(input.name);
    const rpcInput = optionalString(input.rpcUrl, 'rpcUrl');
    const rpcUrl = rpcInput ? parseRpcUrl(rpcInput) : null;
    const addressInput = optionalString(input.address, 'address');
    const givenAddress = addressInput ? parseAddress(addressInput) : null;

    let summaryInput = optionalString(input.summary, 'summary');
    if (!summaryInput && rpcUrl) {
      summaryInput = await this.fetchSummary(rpcUrl).catch((error) => {
        // With an address the node can be added now and get its summary later
        if (givenAddress) return null;
        throw error;
      });
    }
    const parsed = summaryInput ? parseSummary(summaryInput) : null;
    if (parsed && givenAddress && parsed.address !== givenAddress) {
      throw new ExternalNodeError('Summary belongs to a different node address');
    }
    const address = givenAddress || parsed?.address;
    if (!address) {
      throw new ExternalNodeError(
        'Provide the node summary or address, or an RPC URL the summary can be read from'
      );
    }

    const addressRepo = AppDataSource.getRepository(Address);
    await addressRepo
      .createQueryBuilder()
      .insert()
      .values({ address })
      .orIgnore()
      .execute();
    const addressEntity = await addressRepo.findOneOrFail({ where: { address } });

    const existing = await this.nodes.findOne({
      where: { addressId: addressEntity.id },
      relations: ['server'],
    });
    if (existing) {
      throw new ExternalNodeError(
        existing.server
          ? `This node is already managed on server ${existing.server.ipAddress}`
          : 'This external node has already been added',
        409
      );
    }

    const node = await this.nodes.save(
      this.nodes.create({
        addressId: addressEntity.id,
        serverId: null,
        nodeId: name,
        keystore: null,
        summary: parsed?.summary || null,
        rpcUrl,
      })
    );
    return this.refresh(node.id);
  }

  async update(id: number, input: ExternalNodeInput): Promise<ExternalNodeView> {
    const node = await this.findExternal(id);

    if (input.address !== undefined) {
      throw new ExternalNodeError('The address of an external node cannot be changed');
    }
    if (input.name !== undefined) {
      node.nodeId = this.parseName(input.name);
    }
    if (input.rpcUrl !== undefined) {
      const rpcInput = optionalString(input.rpcUrl, 'rpcUrl');
      node.rpcUrl = rpcInput ? parseRpcUrl(rpcInput) : null;
    }
    if (input.summary !== undefined) {
      const summaryInput = optionalString(input.summary, 'summary');
      const parsed = summaryInput ? parseSummary(summaryInput) : null;
      if (parsed && parsed.address !== node.address.address.toLowerCase()) {
        throw new ExternalNodeError('Summary belongs to a different node address');
      }
      node.summary = parsed?.summary || null;
    }

    await this.nodes.save(node);
    return this.refresh(id);
  }

  /** Stops tracking the node. This changes nothing on the node or in the contract. */
  async remove(id: number): Promise<void> {
    const node = await this.findExternal(id);
    const edgeNode = await AppDataSource.getRepository(EdgeNode).findOne({
      where: { addressId: node.addressId },
    });
    if (edgeNode?.isActive) {
      throw new ExternalNodeError(
        'This node is still active in the contract. Deactivate it before removing it.',
        409
      );
    }
    await this.nodes.delete({ id: node.id, serverId: IsNull() });
  }

  /** Checks one node over RPC and stores the result */
  async refresh(id: number): Promise<ExternalNodeView> {
    const node = await this.findExternal(id);
    const isRunning = node.rpcUrl
      ? await this.isNodeRunning(node.rpcUrl, node.address.address)
      : false;

    // Conditional update: a manager may have taken the node over during the check
    const result = await this.nodes.update({ id, serverId: IsNull() }, { isRunning });
    if (!result.affected) {
      throw new ExternalNodeError('External node not found', 404);
    }

    // Without an RPC URL the state is unknown, so the public live flag is left alone
    if (node.rpcUrl) {
      await AppDataSource.getRepository(EdgeNode).update(
        { addressId: node.addressId },
        { isLive: isRunning }
      );
    }
    return this.toView({ ...node, isRunning });
  }

  async refreshAll(): Promise<void> {
    const nodes = await this.nodes.find({ where: { serverId: IsNull() } });
    await Promise.all(
      nodes
        .filter((node) => node.rpcUrl)
        .map((node) =>
          this.refresh(node.id).catch((error) =>
            console.error(`Error refreshing external node ${node.nodeId}:`, error)
          )
        )
    );
  }

  /**
   * Turns an external node into a managed one when a manager reports its
   * address, for example after its keystore was moved to a managed server.
   * Returns false when the node already belongs to a server.
   */
  async adopt(
    node: ManagedNode,
    managed: Pick<ManagedNode, 'nodeId' | 'keystore' | 'summary' | 'isRunning'> & { serverId: number }
  ): Promise<boolean> {
    if (node.serverId !== null) return false;

    const { summary, ...rest } = managed;
    const result = await this.nodes
      .createQueryBuilder()
      .update()
      .set({ ...rest, rpcUrl: null, summary: summary || node.summary })
      .where('id = :id AND "serverId" IS NULL', { id: node.id })
      .execute();
    if (!result.affected) return false;

    console.log(`External node ${node.nodeId} is now managed as ${managed.nodeId}`);
    return true;
  }

  private async findExternal(id: number): Promise<ManagedNode> {
    const node = Number.isInteger(id)
      ? await this.nodes.findOne({ where: { id, serverId: IsNull() }, relations: ['address'] })
      : null;
    if (!node) {
      throw new ExternalNodeError('External node not found', 404);
    }
    return node;
  }

  private parseName(value: unknown): string {
    const name = optionalString(value, 'name');
    if (!name) throw new ExternalNodeError('name is required');
    if (name.length > 100) throw new ExternalNodeError('name must be at most 100 characters');
    return name;
  }

  private async fetchSummary(rpcUrl: string): Promise<string> {
    let summary: unknown;
    try {
      const result = await this.callRpc(rpcUrl, 'edgecore.GetEdgeNodeSummary');
      summary =
        typeof result === 'string'
          ? result
          : result?.Summary || Object.values(result || {}).find((v) => typeof v === 'string');
    } catch (error: any) {
      throw new ExternalNodeError(
        `Could not read the summary from the RPC URL (${error.message}). Paste the summary instead.`
      );
    }
    if (typeof summary !== 'string') {
      throw new ExternalNodeError('The RPC URL returned no summary. Paste the summary instead.');
    }
    return summary;
  }

  private async isNodeRunning(rpcUrl: string, address: string): Promise<boolean> {
    try {
      const status = await this.callRpc(rpcUrl, 'edgecore.GetStatus');
      if (!status) return false;
      const reported = typeof status.address === 'string' ? status.address.toLowerCase() : null;
      if (reported && reported.replace(/^0x/, '') !== address.toLowerCase().replace(/^0x/, '')) {
        console.warn(`RPC ${rpcUrl} answers for ${reported}, expected ${address}`);
        return false;
      }
      return true;
    } catch (error: any) {
      console.warn(`External node ${address} did not answer: ${error.message}`);
      return false;
    }
  }

  /** The manager API key is never sent here: external nodes are not ours */
  private async callRpc(rpcUrl: string, method: string): Promise<any> {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params: [], id: 1 }),
      redirect: 'error',
      size: RPC_MAX_RESPONSE_BYTES,
      signal: AbortSignal.timeout(RPC_TIMEOUT_MS) as any,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data: any = await response.json();
    if (data?.error) throw new Error(data.error.message || 'RPC error');
    return data?.result;
  }

  private toView = (node: ManagedNode): ExternalNodeView => ({
    id: node.id,
    nodeId: node.nodeId,
    address: node.address?.address,
    summary: node.summary,
    rpcUrl: node.rpcUrl,
    isRunning: node.rpcUrl ? node.isRunning : null,
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
  });
}
