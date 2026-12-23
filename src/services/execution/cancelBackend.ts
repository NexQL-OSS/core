import type { Client } from 'pg';
import { debugWarn } from '../../common/logger';
import { ConnectionUtils } from '../../utils/connectionUtils';
import { ConnectionManager } from '../ConnectionManager';

/**
 * Stops the statement a session is running. The session itself is busy, and `pg` would queue anything
 * sent on it until the statement ends, so this always goes over another connection.
 */
export async function cancelBackend(target: {
  backendPid: number | null;
  connectionId: string;
  databaseName: string;
  client?: Client;
}): Promise<boolean> {
  const connection = ConnectionUtils.findConnection(target.connectionId);
  if (!connection) {
    throw new Error('Connection not found');
  }
  const { processID, secretKey } = (target.client ?? {}) as { processID?: number; secretKey?: number };
  if (processID && secretKey !== undefined && secretKey !== null) {
    try {
      await ConnectionManager.getInstance().sendCancelRequest(connection, processID, secretKey);
      return true;
    } catch (err) {
      debugWarn('[cancel] cancel request failed, trying pg_cancel_backend:', err);
    }
  }

  const pid = target.backendPid ?? processID;
  if (!pid) {
    debugWarn('[cancel] skipped: the backend PID is not known yet');
    return false;
  }
  const client = await ConnectionManager.getInstance().getPooledClient({
    ...connection,
    database: target.databaseName || connection.database,
  });
  try {
    const { rows } = await client.query('SELECT pg_cancel_backend($1) AS ok', [pid]);
    return rows[0]?.ok === true;
  } finally {
    client.release();
  }
}
