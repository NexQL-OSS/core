/**
 * What the server itself says about the open transaction of a session.
 *
 * `TransactionManager` only knows transactions that were started with NexQL's own buttons. A user can
 * also run `BEGIN` as a statement, so code that must not commit or abort somebody's work asks here.
 * PostgreSQL sends the status with every ReadyForQuery message.
 */

/** `I` idle, `T` in a transaction, `E` in a failed transaction. */
export type ServerTransactionStatus = 'I' | 'T' | 'E';

interface ProtocolClient {
  connection?: { on?: (event: string, listener: (message: { status?: string }) => void) => void };
}

const statusByClient = new WeakMap<object, { status: ServerTransactionStatus | undefined }>();

/** Starts listening. The status is known after the next statement on this client. */
export function trackTransactionStatus(client: unknown): void {
  if (typeof client !== 'object' || client === null || statusByClient.has(client)) {
    return;
  }
  const connection = (client as ProtocolClient).connection;
  if (typeof connection?.on !== 'function') {
    return;
  }
  const entry: { status: ServerTransactionStatus | undefined } = { status: undefined };
  statusByClient.set(client, entry);
  connection.on('readyForQuery', (message) => {
    entry.status = message?.status as ServerTransactionStatus | undefined;
  });
}

/** Undefined when the client is not tracked or has not run a statement yet. */
export function getServerTransactionStatus(client: unknown): ServerTransactionStatus | undefined {
  return typeof client === 'object' && client !== null ? statusByClient.get(client)?.status : undefined;
}

export function isInServerTransaction(client: unknown): boolean {
  const status = getServerTransactionStatus(client);
  return status === 'T' || status === 'E';
}
