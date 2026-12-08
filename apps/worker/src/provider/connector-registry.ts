import {
  type BankConnector,
  type ConnectionReader,
  type ConnectionRef,
  type ConnectorCapabilities,
  ProviderError,
} from './connector.js';

/** A reader bound to one connection, with the capabilities of its connector. */
export interface BoundReader {
  reader: ConnectionReader;
  capabilities: ConnectorCapabilities;
}

/**
 * Connectors by provider id. The sync resolves each connection through `Connection.provider`,
 * so adding a bank is registering one more connector (docs/connectors.md).
 */
export class ConnectorRegistry {
  private readonly connectors = new Map<string, BankConnector>();

  constructor(connectors: readonly BankConnector[] = []) {
    for (const connector of connectors) this.register(connector);
  }

  register(connector: BankConnector): void {
    if (this.connectors.has(connector.provider)) {
      throw new Error(`Connector already registered: ${connector.provider}`);
    }
    if (connector.capabilities.bills && connector.capabilities.bills.refreshHours <= 0) {
      throw new Error(`Connector ${connector.provider}: bills.refreshHours must be positive`);
    }
    this.connectors.set(connector.provider, connector);
  }

  get providers(): string[] {
    return [...this.connectors.keys()];
  }

  /** Throws a non-retryable PROVIDER_NOT_CONFIGURED for a provider this worker cannot read. */
  reader(connection: ConnectionRef): BoundReader {
    const connector = this.connectors.get(connection.provider);
    if (!connector) {
      throw new ProviderError(
        'PROVIDER_NOT_CONFIGURED',
        false,
        `No connector for provider ${connection.provider}`,
      );
    }
    return { reader: connector.reader(connection), capabilities: connector.capabilities };
  }
}
