import { randomUUID } from 'crypto';
import type { Client } from 'pg';
import * as vscode from 'vscode';
import type { PostgresMetadata } from '../../common/types';
import { ConnectionManager } from '../../services/ConnectionManager';
import { QueryExecutionService } from '../../services/QueryExecutionService';
import { getServerTransactionStatus } from '../../services/execution/transactionStatus';
import type { ExecuteQueryRequest, QueryExecutionOutput } from '../../services/execution/queryExecutionTypes';
import { ConnectionUtils } from '../../utils/connectionUtils';
import type { SqlFileConnection } from '../../lib/sqlFileRegistry';

export type RunOutcome = 'done' | 'failed' | 'cancelled' | 'lost';

export interface RunRequest {
  sql: string;
  fullDataset?: boolean;
  runAll?: boolean;
  onOutput(output: QueryExecutionOutput, replace: boolean): void | Promise<void>;
}

/** SQLSTATEs and messages that mean the session is gone, with everything that belonged to it. */
function isConnectionLoss(error: { errorCode?: string; error?: string }): boolean {
  return error.errorCode
    ? /^(08|57P0[123])/.test(error.errorCode)
    : /connection terminated|ECONNRESET|EPIPE|not queryable|connection ended/i.test(error.error ?? '');
}

/**
 * One database session for one SQL document: its connection, the open transaction and the running
 * query. Used for `.sql` files and by Query Studio. Safety checks are not here but in
 * `QueryExecutionService`, so that no caller can miss them.
 */
export class SqlFileSession implements vscode.Disposable {
  /** Not the file URI: a renamed file keeps its session and its open transaction. */
  readonly id = `sqlfile:${randomUUID()}`;
  private running = false;
  private client: Client | undefined;
  private lost = false;
  private readonly changed = new vscode.EventEmitter<void>();
  /** Running, transaction or connection state changed. */
  readonly onDidChange = this.changed.event;

  constructor(
    readonly target: SqlFileConnection,
    private readonly source: 'sqlFile' | 'queryStudio' = 'sqlFile',
    private readonly extraMetadata: () => Partial<PostgresMetadata> = () => ({}),
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /** Asked from the server's own answers, so it also knows a typed BEGIN or COMMIT. */
  get transaction(): 'T' | 'E' | undefined {
    const status = this.client ? getServerTransactionStatus(this.client) : undefined;
    return status === 'T' || status === 'E' ? status : undefined;
  }

  async run(request: RunRequest): Promise<RunOutcome> {
    if (this.running) {
      throw new Error('A query is already running in this file.');
    }
    this.running = true;
    this.lost = false;
    this.changed.fire();
    let connectionLost = false;
    try {
      const connection = ConnectionUtils.findConnection(this.target.connectionId);
      const metadata = {
        ...this.extraMetadata(),
        connectionId: this.target.connectionId,
        databaseName: this.target.database,
        host: connection?.host,
        port: connection?.port,
      } as PostgresMetadata;
      const execute: ExecuteQueryRequest = {
        sessionKey: this.id,
        executionKey: this.id,
        sql: request.sql,
        metadata,
        // Exactly this connection. The default would also accept another one with the same host.
        metadataDocument: { connectionId: this.target.connectionId },
        options: { source: this.source, fullDataset: request.fullDataset, runAll: request.runAll, paging: false },
      };
      const result = await QueryExecutionService.getInstance().executeQuery(execute, {
        onExecutionState: (state) => {
          if (state.isExecuting) {
            this.track();
          }
        },
        onOutput: async (output, replace) => {
          connectionLost ||= output.kind === 'error' && isConnectionLoss(output.data);
          await request.onOutput(output, replace === true);
        },
      });
      if (connectionLost) {
        return 'lost';
      }
      return result.cancelled ? 'cancelled' : result.success ? 'done' : 'failed';
    } finally {
      this.running = false;
      this.changed.fire();
    }
  }

  async cancel(): Promise<void> {
    await QueryExecutionService.cancelInFlight(this.id);
  }

  /** Remembers the client of this run, to see its transaction state and to notice when it ends. */
  private track(): void {
    const client = QueryExecutionService.getInFlightMap().get(this.id)?.client;
    if (!client || client === this.client) {
      return;
    }
    this.client = client;
    client.once('end', () => {
      if (this.client === client) {
        this.lost = this.transaction !== undefined;
        this.client = undefined;
        this.changed.fire();
      }
    });
  }

  /** True once when the connection ended while a transaction was open. */
  takeLostTransaction(): boolean {
    const lost = this.lost;
    this.lost = false;
    return lost;
  }

  async endTransaction(command: 'COMMIT' | 'ROLLBACK'): Promise<void> {
    if (this.running) {
      throw new Error('Wait for the running query, or cancel it first.');
    }
    if (!this.client || !this.transaction) {
      return;
    }
    this.running = true;
    this.changed.fire();
    try {
      // COMMIT of a failed transaction rolls back without an error; say so instead of "committed".
      if (command === 'COMMIT' && this.transaction === 'E') {
        throw new Error('The transaction has failed and can only be rolled back.');
      }
      await this.client.query(command);
    } finally {
      this.running = false;
      this.changed.fire();
    }
  }

  /** Reads more rows of a statement that ran before. The caller checks that it only reads. */
  async query(sql: string): Promise<{ rows: any[]; columns: string[] }> {
    if (this.running || !this.client) {
      throw new Error(this.running ? 'A query is running in this file.' : 'The connection is closed. Run the query again.');
    }
    this.running = true;
    this.changed.fire();
    try {
      const result = await this.client.query(sql);
      return { rows: result.rows, columns: result.fields.map((f) => f.name) };
    } finally {
      this.running = false;
      this.changed.fire();
    }
  }

  /** Closes the database session. The server rolls back what is still open. */
  async close(): Promise<void> {
    if (this.running) {
      await this.cancel();
    }
    const client = this.client;
    this.client = undefined;
    this.lost = false;
    if (client) {
      await ConnectionManager.getInstance().closeSessionClient(client);
    }
    this.changed.fire();
  }

  dispose(): void {
    void this.close();
    this.changed.dispose();
  }
}
