import fetch from 'node-fetch';
import { config } from '../config/environment';
import { serverBaseUrl } from './serverAddress';

// Without a limit, a server that was switched off blocks the block scanner
const READ_TIMEOUT_MS = 15_000;
const ACTION_TIMEOUT_MS = 60_000;

export interface NodeStatus {
  container?: {
    id?: string;
    name?: string;
    status?: string;
    ports?: Record<string, string>;
  };
  rpc?: {
    status?: {
      address?: string;
      chain_id?: string;
      peer_id?: string;
      current_height?: string;
      current_time?: string;
    };
    summary?: Record<string, string>;
    address?: string;
  };
  metadata?: {
    name?: string;
    port?: number;
    status?: string;
    keystorePath?: string;
    createdAt?: string;
    updatedAt?: string;
    containerId?: string;
    containerName?: string;
  };
}

export interface NodeListItem {
  name: string;
  port?: number;
  status?: string;
  keystorePath?: string;
  createdAt?: string;
  updatedAt?: string;
  containerId?: string;
  containerName?: string;
}

export interface CreateNodeResponse {
  name: string;
  status?: string;
}

export class EdgeNodeManagerService {
  private apiKey: string;

  constructor() {
    this.apiKey = config.edgeNodeManagerApiKey || '';
  }

  private async makeRequest(
    ipAddress: string,
    method: string,
    endpoint: string,
    body?: any
  ): Promise<any> {
    const url = `${serverBaseUrl(ipAddress)}${endpoint}`;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (this.apiKey) {
      headers['x-api-key'] = this.apiKey;
    }

    const response = await fetch(url, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(method === 'GET' ? READ_TIMEOUT_MS : ACTION_TIMEOUT_MS),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Edge Node Manager API error: ${response.status} ${errorText}`);
    }

    return response.json();
  }

  async checkServerHealth(ipAddress: string): Promise<boolean> {
    try {
      const headers: Record<string, string> = {};
      if (this.apiKey) {
        headers['x-api-key'] = this.apiKey;
      }

      const response = await fetch(`${serverBaseUrl(ipAddress)}/health`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(5000), // 5 second timeout
      });

      return response.ok;
    } catch (error) {
      return false;
    }
  }

  async createNode(
    ipAddress: string,
    name: string,
    keystore?: object
  ): Promise<CreateNodeResponse> {
    const endpoint = keystore ? '/nodes/new-with-keystore' : '/nodes/new';
    const body = keystore
      ? { name, keystore }
      : { name };

    return this.makeRequest(ipAddress, 'POST', endpoint, body);
  }

  async getNodeStatus(ipAddress: string, nodeId: string): Promise<NodeStatus> {
    const response = await this.makeRequest(ipAddress, 'GET', `/nodes/${nodeId}/status`);
    return response;
  }

  async startNode(ipAddress: string, nodeId: string): Promise<void> {
    await this.makeRequest(ipAddress, 'POST', `/nodes/${nodeId}/start`);
  }

  async stopNode(ipAddress: string, nodeId: string): Promise<void> {
    await this.makeRequest(ipAddress, 'POST', `/nodes/${nodeId}/stop`);
  }

  async getNodeKeystore(ipAddress: string, nodeId: string): Promise<object> {
    return this.makeRequest(ipAddress, 'GET', `/nodes/${nodeId}/keystore`);
  }

  async listNodes(ipAddress: string): Promise<NodeListItem[]> {
    const response = await this.makeRequest(ipAddress, 'GET', '/nodes');
    return response.nodes || [];
  }

  async setRewardDistribution(
    ipAddress: string,
    nodeName: string,
    rewardWallet: string,
    splitFee: number
  ): Promise<any> {
    return this.makeRequest(
      ipAddress,
      'POST',
      `/nodes/${nodeName}/stake-reward-distribution`,
      {
        rewardWallet,
        splitFee,
      }
    );
  }
}

