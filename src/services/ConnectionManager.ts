import { awsIamSslMode, createAwsIamToken, usesAwsIam } from '../core/connection/cloudAuth/awsIam';
import { ConnectionUtils } from '../utils/connectionUtils';
import { trackTransactionStatus } from './execution/transactionStatus';
import type { Client, Pool, PoolClient, ClientConfig, PoolConfig } from 'pg';
import { loadPg } from '../lib/lazyNativeModules';
import * as vscode from 'vscode';
import * as fs from 'fs';
import * as tls from 'tls';
import { ConnectionConfig } from '../common/types';
import { SecretStorageService } from './SecretStorageService';
import { SSHService } from './SSHService';
import { SshHostKeyError, SshPassphraseError } from './ssh/sshConnect';
import { isSshBackground } from './ssh/sshContext';
import { ErrorService } from './ErrorService';
import { resolvePgPassPassword, pgPassFileDescription } from '../utils/pgPassUtils';
import { TelemetryService } from './TelemetryService';
import { debugLog, debugWarn } from '../common/logger';
import { PlatformConnectionService } from './PlatformConnectionService';
import { PoolerWarningService } from './PoolerWarningService';

export interface PoolMetrics {
  connectionId: string;
  totalConnections: number;
  idleConnections: number;
  waitingRequests: number;
  createdAt: number;
  lastActivity: number;
}

export class ConnectionManager {
  private static instance: ConnectionManager;
  private pools: Map<string, Pool> = new Map();
  private readonly pendingPools = new Map<string, Promise<Pool>>();
  private readonly backgroundPools = new WeakSet<Promise<Pool>>();
  private sessions: Map<string, Client> = new Map();
  private poolMetrics: Map<string, PoolMetrics> = new Map();

  // Configuration for pool management
  private readonly IDLE_TIMEOUT = 300000; // 5 minutes
  private readonly CLEANUP_INTERVAL = 60000; // Check every 1 minute
  private cleanupTimer?: NodeJS.Timeout;

  private constructor() {
    // Start background cleanup of idle pools
    this.startCleanupRoutine();
  }

  public static getInstance(): ConnectionManager {
    if (!ConnectionManager.instance) {
      ConnectionManager.instance = new ConnectionManager();
    }
    return ConnectionManager.instance;
  }

  /**
   * Start background cleanup routine for idle connections
   */
  private startCleanupRoutine(): void {
    this.cleanupTimer = setInterval(() => {
      this.cleanupIdlePools();
    }, this.CLEANUP_INTERVAL);
    this.cleanupTimer?.unref();
  }

  /**
   * Close idle pools that haven't been used recently
   */
  private async cleanupIdlePools(): Promise<void> {
    const now = Date.now();
    const poolsToClose: string[] = [];

    for (const [key, metrics] of this.poolMetrics.entries()) {
      if (now - metrics.lastActivity > this.IDLE_TIMEOUT && metrics.totalConnections === 0) {
        poolsToClose.push(key);
      }
    }

    for (const key of poolsToClose) {
      const pool = this.pools.get(key);
      if (pool) {
        try {
          await pool.end();
          this.pools.delete(key);
          this.poolMetrics.delete(key);
        } catch (err) {
          console.error(`Error closing idle pool ${key}:`, err);
        }
      }
    }
  }

  /**
   * Get metrics for a connection pool
   */
  public getPoolMetrics(connectionId: string): PoolMetrics | undefined {
    return this.poolMetrics.get(connectionId);
  }

  /**
   * Get all pool metrics
   */
  public getAllPoolMetrics(): PoolMetrics[] {
    return Array.from(this.poolMetrics.values());
  }

  private isSSLFailure(err: any): boolean {
    if (!err) return false;
    const msg = (err.message || '').toString().toLowerCase();
    // Common errors when server doesn't support SSL or handshake fails gracefully
    return (
      msg.includes('server does not support ssl') ||
      err.code === 'ECONNRESET' ||
      err.code === 'EPROTO'
    );
  }

  private shouldFallback(config: ConnectionConfig, err: any): boolean {
    // Never downgrade SSL in production-tagged environments.
    if (config.environment === 'production') {
      return false;
    }
    if (usesAwsIam(config)) {
      return false;
    }
    const sslMode = config.sslmode || 'prefer';
    // Only fallback if mode is prefer (or 'allow' - rare)
    // require, verify-ca, verify-full should NOT fallback
    if (sslMode !== 'prefer' && sslMode !== 'allow') {
      return false;
    }
    return this.isSSLFailure(err);
  }

  /**
   * Adds what the caller left out from the saved connection. Many callers pass only host, port, user
   * and database; without this their connections would ignore the SSL mode, certificates, SSH tunnel,
   * read-only mode and server options, and the rule that production is never downgraded to plain text.
   */
  private withSavedSettings(config: ConnectionConfig): ConnectionConfig {
    const saved = config.id ? ConnectionUtils.findConnection(config.id) : undefined;
    if (!saved) {
      return config;
    }
    const given = Object.fromEntries(Object.entries(config).filter(([, value]) => value !== undefined));
    return { ...saved, ...given } as ConnectionConfig;
  }

  /** Get a pooled client for ephemeral operations. Caller MUST release when done. */
  public async getPooledClient(requested: ConnectionConfig): Promise<PoolClient> {
    const config = this.withSavedSettings(requested);
    const telemetry = TelemetryService.getInstance();
    const key = this.getConnectionKey(config);
    const trackNewPooledConnection = !this.pools.has(key);
    let pool = await this.getOrCreatePool(config, key);

    try {
      const client = await pool.connect();
      if (trackNewPooledConnection) {
        telemetry.trackEvent('connection_opened', { connectionKind: 'pooled' });
      }

      await this.afterClientConnected(config, client, trackNewPooledConnection);

      // Apply read-only mode if configured
      if (config.readOnlyMode) {
        try {
          await client.query('SET default_transaction_read_only = ON');
        } catch (err) {
          debugWarn('Failed to set read-only mode:', err);
        }
      }

      return client;
    } catch (err: any) {
      telemetry.trackEvent('connection_error', { errorCategory: this.categorizeConnectionError(err) });
      // Handle SSL Fallback
      if (this.shouldFallback(config, err)) {
        debugWarn(`SSL connection failed for ${key}, falling back to non-SSL`, err);

        // Remove the failed pool
        if (this.pools.get(key) === pool) {
          this.pools.delete(key);
          try {
            await pool.end();
          } catch (e) {
            console.error(`Error closing failed SSL pool for ${key}:`, e);
          }
        }

        // Create non-SSL pool, or use the one a parallel caller already made
        pool = await this.getOrCreatePool(config, key, true);

        const client = await pool.connect();
        telemetry.trackEvent('connection_opened', { connectionKind: 'pooled' });

        await this.afterClientConnected(config, client, true);

        // Apply read-only mode if configured
        if (config.readOnlyMode) {
          try {
            await client.query('SET default_transaction_read_only = ON');
          } catch (err) {
            debugWarn('Failed to set read-only mode:', err);
          }
        }

        return client;
      }

      if (config.environment === 'production' && this.isSSLFailure(err)) {
        const enrichedError = new Error(
          `Production connection failed: ${err.message || 'SSL connection failed'}.\n\n` +
          `Security Alert: NexQL blocked automatic SSL downgrade on a Production environment to protect your credentials. ` +
          `If your database does not support SSL or you are using a secure SSH tunnel, please open Connection Settings, expand Advanced Options, and explicitly set SSL Mode to "Disable — No SSL".`
        );
        (enrichedError as any).code = (err as any).code;
        throw enrichedError;
      }

      throw err;
    }
  }

  /** Callers that arrive while a pool is being prepared share it; a second pool would never be closed. */
  private getOrCreatePool(config: ConnectionConfig, key: string, forceDisableSSL = false): Promise<Pool> {
    const existing = this.pools.get(key);
    if (existing) {
      return Promise.resolve(existing);
    }
    let pending = this.pendingPools.get(key);
    // Background work cannot ask about an SSH host, so whoever can must not share its failure.
    if (pending && this.backgroundPools.has(pending) && !isSshBackground()) {
      return pending.catch(() => this.getOrCreatePool(config, key, forceDisableSSL));
    }
    if (!pending) {
      pending = this.createClientConfig(config, forceDisableSSL)
        .then((clientConfig) => {
          const pool = this.createPool(clientConfig, key, config);
          this.pools.set(key, pool);
          return pool;
        })
        .finally(() => this.pendingPools.delete(key));
      this.pendingPools.set(key, pending);
      if (isSshBackground()) {
        this.backgroundPools.add(pending);
      }
    }
    return pending;
  }

  private createPool(
    clientConfig: ClientConfig,
    key: string,
    sourceConfig: ConnectionConfig,
  ): Pool {
    const host = sourceConfig.host || '';
    const poolConfig: PoolConfig = {
      ...clientConfig,
      max: 5,
      idleTimeoutMillis: 60000,
      keepAlive: host.includes('.neon.tech'),
    };
    const pool = new (loadPg().Pool)(poolConfig);
    pool.on('error', (err) => {
      console.error(`Pool error for ${key}`, err);
      // Don't show modal for background pool errors, but could log to output channel in future
    });
    return pool;
  }

  /** Get a persistent client for a session (notebooks, transactions). */
  public async getSessionClient(requested: ConnectionConfig, sessionId: string): Promise<Client> {
    const config = this.withSavedSettings(requested);
    const telemetry = TelemetryService.getInstance();
    const key = `${this.getConnectionKey(config)}:session:${sessionId}`;
    if (this.sessions.has(key)) return this.sessions.get(key)!;

    // Try default/primary config first (usually SSL)
    const clientConfig = await this.createClientConfig(config);
    let client = new (loadPg().Client)(clientConfig);

    try {
      await client.connect();
      telemetry.trackEvent('connection_opened', { connectionKind: 'session' });

      await this.afterClientConnected(config, client as unknown as PoolClient);

      // Apply read-only mode if configured
      if (config.readOnlyMode) {
        try {
          await client.query('SET default_transaction_read_only = ON');
        } catch (err) {
          debugWarn('Failed to set read-only mode:', err);
        }
      }
    } catch (err: any) {
      if (this.shouldFallback(config, err)) {
        debugWarn(`Session SSL connection failed for ${key}, falling back to non-SSL`, err);

        // Retry with SSL disabled
        const nonSSLConfig = await this.createClientConfig(config, true);
        client = new (loadPg().Client)(nonSSLConfig);
        await client.connect();
        telemetry.trackEvent('connection_opened', { connectionKind: 'session' });

        await this.afterClientConnected(config, client as unknown as PoolClient);

        // Apply read-only mode if configured
        if (config.readOnlyMode) {
          try {
            await client.query('SET default_transaction_read_only = ON');
          } catch (err) {
            debugWarn('Failed to set read-only mode:', err);
          }
        }
      } else {
        telemetry.trackEvent('connection_error', { errorCategory: this.categorizeConnectionError(err) });
        if (config.environment === 'production' && this.isSSLFailure(err)) {
          const enrichedError = new Error(
            `Production connection failed: ${err.message || 'SSL connection failed'}.\n\n` +
            `Security Alert: NexQL blocked automatic SSL downgrade on a Production environment to protect your credentials. ` +
            `If your database does not support SSL or you are using a secure SSH tunnel, please open Connection Settings, expand Advanced Options, and explicitly set SSL Mode to "Disable — No SSL".`
          );
          (enrichedError as any).code = (err as any).code;
          throw enrichedError;
        }
        throw err;
      }
    }

    trackTransactionStatus(client);
    client.on('end', () => this.sessions.delete(key));
    client.on('error', (err) => {
      telemetry.trackEvent('connection_error', { errorCategory: this.categorizeConnectionError(err) });
      console.error(`Session client error for ${key}`, err);
      ErrorService.getInstance().showError(
        `Session connection error (${config.name}): ${err.message}`,
      );
      this.sessions.delete(key);
    });
    this.sessions.set(key, client);
    return client;
  }

  public async closeSession(config: ConnectionConfig, sessionId: string): Promise<void> {
    const key = `${this.getConnectionKey(config)}:session:${sessionId}`;
    const client = this.sessions.get(key);
    if (client) {
      try {
        await client.end();
      } catch (e) {
        console.error(`Error closing session ${key}:`, e);
      }
      this.sessions.delete(key);
      TelemetryService.getInstance().trackEvent('connection_closed', { reason: 'session_end' });
    }
  }

  /** Closes one session by its client, also when the saved connection was edited since it opened. */
  public async closeSessionClient(client: Client): Promise<void> {
    for (const [key, open] of this.sessions) {
      if (open === client) {
        this.sessions.delete(key);
      }
    }
    await client.end().catch((e: unknown) => debugWarn('Error closing session:', e));
  }

  /** Close all pools and sessions for a connection */
  public async closeConnection(config: ConnectionConfig): Promise<void> {
    const baseKey = this.getConnectionKey(config);
    const pool = this.pools.get(baseKey);
    if (pool) {
      try {
        await pool.end();
      } catch (e) {
        console.error(`Error closing pool ${baseKey}`, e);
      }
      this.pools.delete(baseKey);
    }

    for (const [key, client] of this.sessions.entries()) {
      if (key.startsWith(baseKey)) {
        try {
          await client.end();
        } catch (e) {
          console.error(`Error closing session ${key}`, e);
        }
        this.sessions.delete(key);
      }
    }
  }
  /** Remove all connections for a connection ID regardless of DB */
  public async closeAllConnectionsById(connectionId: string): Promise<void> {
    const poolKeysToRemove: string[] = [];
    for (const key of this.pools.keys()) {
      if (key.startsWith(`${connectionId}:`)) {
        poolKeysToRemove.push(key);
      }
    }

    for (const key of poolKeysToRemove) {
      const pool = this.pools.get(key);
      if (pool) {
        await pool.end().catch((e) => console.error(`Error ending pool ${key}`, e));
        this.pools.delete(key);
      }
    }
    const sessionKeysToRemove: string[] = [];
    for (const key of this.sessions.keys()) {
      if (key.startsWith(`${connectionId}:`)) sessionKeysToRemove.push(key);
    }

    for (const key of sessionKeysToRemove) {
      const client = this.sessions.get(key);
      if (client) {
        await client.end().catch((e) => console.error(`Error ending session ${key}`, e));
        this.sessions.delete(key);
      }
    }

    PlatformConnectionService.getInstance().invalidateConnection(connectionId);
    debugLog(`Closed resources for ID: ${connectionId}`);
  }

  private async afterClientConnected(
    config: ConnectionConfig,
    client: PoolClient,
    showWarnings = true,
  ): Promise<void> {
    try {
      const probed = await PlatformConnectionService.getInstance().probeIfNeeded(
        config,
        client,
      );
      if (!showWarnings) {
        return;
      }
      if (probed.unsupportedVersion) {
        const major = Math.floor(probed.serverVersionNum / 10_000);
        void vscode.window.showWarningMessage(
          `PostgreSQL ${major} is below NexQL's supported minimum (12). See docs/COMPATIBILITY.md.`,
        );
      }
      void PoolerWarningService.getInstance().maybeWarn(config);
    } catch (err) {
      debugWarn('Platform connection probe failed:', err);
    }
  }

  public async closeAll(): Promise<void> {
    for (const pool of this.pools.values()) {
      await pool.end().catch((e) => console.error('Error closing pool', e));
    }
    this.pools.clear();

    for (const client of this.sessions.values()) {
      await client.end().catch((e) => console.error('Error closing session', e));
    }
    this.sessions.clear();
    TelemetryService.getInstance().trackEvent('connection_closed', { reason: 'close_all' });
  }

  private categorizeConnectionError(err: unknown): string {
    const message = String((err as any)?.message ?? err ?? '').toLowerCase();
    if (message.includes('timeout')) return 'timeout';
    if (message.includes('auth') || message.includes('password')) return 'auth';
    if (message.includes('ssl') || message.includes('certificate')) return 'ssl';
    if (message.includes('network') || message.includes('econn') || message.includes('enotfound')) return 'network';
    return 'unknown';
  }

  private getConnectionKey(config: ConnectionConfig): string {
    return `${config.id}:${config.database || 'postgres'}`;
  }

  /**
   * PostgreSQL CancelRequest on a fresh socket. Does not touch the busy session client.
   */
  public async sendCancelRequest(
    requested: ConnectionConfig,
    processId: number,
    secretKey: number,
  ): Promise<void> {
    const clientConfig = await this.createClientConfig(this.withSavedSettings(requested));
    const host = String(clientConfig.host ?? 'localhost');
    const port = typeof clientConfig.port === 'number' ? clientConfig.port : 5432;
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const Connection = require('pg/lib/connection') as new (options: { ssl?: unknown; stream?: unknown }) => {
      connect: (portOrPath: number | string, hostArg?: string) => void;
      cancel: (pid: number, key: number) => void;
      end: () => void;
      once: (event: string, cb: (...args: unknown[]) => void) => void;
    };

    await new Promise<void>((resolve, reject) => {
      const con = new Connection({ ssl: clientConfig.ssl ?? false, stream: clientConfig.stream });
      const timer = setTimeout(() => {
        try {
          con.end();
        } catch {
          // ignore
        }
        reject(new Error('Cancel request timed out'));
      }, 5000);

      const finish = (err?: Error) => {
        clearTimeout(timer);
        try {
          con.end();
        } catch {
          // ignore
        }
        if (err) {
          reject(err);
        } else {
          resolve();
        }
      };

      con.once('error', (err: unknown) => {
        finish(err instanceof Error ? err : new Error(String(err)));
      });
      con.once('connect', () => {
        try {
          con.cancel(processId, secretKey);
          finish();
        } catch (err) {
          finish(err instanceof Error ? err : new Error(String(err)));
        }
      });

      if (host.startsWith('/')) {
        con.connect(`${host}/.s.PGSQL.${port}`);
      } else {
        con.connect(port, host);
      }
    });
  }

  public async createClientConfig(
    config: ConnectionConfig,
    forceDisableSSL: boolean = false,
  ): Promise<ClientConfig> {
    const awsIam = usesAwsIam(config);
    // pg calls this for every connection it opens, also in a pool, so no token is used twice.
    let password: ClientConfig['password'] = awsIam ? () => createAwsIamToken(config) : undefined;

    // 1) Primary: password stored in VSCode SecretStorage (set during connection setup)
    if (!awsIam && config.username && config.id) {
      password = await SecretStorageService.getInstance().getPassword(config.id);
    }

    // 2) Secondary fallback: resolve from .pgpass file
    //    Only attempt this when the user has explicitly configured a username.
    //    We do NOT use the OS default username here, because that would silently
    //    resolve a wrong .pgpass entry for connections that rely on trust auth.
    if (!password && config.username) {
      const targetDb = config.database || 'postgres';
      const pgpassPwd = resolvePgPassPassword(config.host, config.port, targetDb, config.username);
      if (pgpassPwd !== undefined) {
        password = pgpassPwd;
        debugLog(
          `[ConnectionManager] Password resolved from .pgpass for ${config.username}@${config.host}:${config.port}/${targetDb}`,
        );
      } else if (targetDb !== 'postgres') {
        const fallback = resolvePgPassPassword(
          config.host,
          config.port,
          'postgres',
          config.username,
        );
        if (fallback !== undefined) {
          password = fallback;
          debugLog(
            `[ConnectionManager] Password resolved from .pgpass (postgres fallback) for ${config.username}@${config.host}:${config.port}`,
          );
        }
      }
      if (!password) {
        debugLog(
          `[ConnectionManager] No password found in SecretStorage or .pgpass for ${config.username}@${config.host}. Expected: ${pgPassFileDescription()}`,
        );
      }
    }

    // 3) Tertiary fallback: password carried directly on the config object.
    //    Used for programmatic connections (e.g. integration tests, URL-parsed configs).
    //    In normal UI-driven usage config.password is stripped before the config is
    //    persisted (see connectionStore) so this branch is a no-op in production.
    if (!password && config.password) {
      password = config.password;
    }

    let sslConfig: boolean | any = false;
    // Default to 'prefer' if empty/undefined.
    // If forceDisableSSL is true, we ignore sslmode and leave sslConfig as false.
    const sslMode = awsIam ? awsIamSslMode(config.sslmode) : config.sslmode || 'prefer';

    if ((awsIam || !forceDisableSSL) && sslMode !== 'disable') {
      sslConfig = {
        rejectUnauthorized: sslMode === 'verify-ca' || sslMode === 'verify-full',
      };
      if (sslMode === 'verify-full') {
        // For an IP address pg names no host, and Node would then check the certificate for "localhost".
        sslConfig.checkServerIdentity = (_name: string, cert: tls.PeerCertificate) =>
          tls.checkServerIdentity(config.host, cert);
      }

      if (config.sslRootCertPath) {
        try {
          sslConfig.ca = fs.readFileSync(config.sslRootCertPath).toString();
        } catch (e) {
          debugWarn('Failed to read SSL CA:', e);
        }
      }
      if (config.sslCertPath) {
        try {
          sslConfig.cert = fs.readFileSync(config.sslCertPath).toString();
        } catch (e) {
          debugWarn('Failed to read SSL Cert:', e);
        }
      }
      if (config.sslKeyPath) {
        try {
          sslConfig.key = fs.readFileSync(config.sslKeyPath).toString();
        } catch (e) {
          debugWarn('Failed to read SSL Key:', e);
        }
      }
    }

    const clientConfig: ClientConfig = {
      user: config.username || undefined,
      password: password || undefined,
      database: config.database || 'postgres',
      connectionTimeoutMillis: (config.connectTimeout || 15) * 1000,
      statement_timeout:
        config.statementTimeout ||
        vscode.workspace.getConfiguration('postgresExplorer').get<number>('queryTimeout') ||
        undefined,
      application_name: config.applicationName || 'NexQL',
      ssl: sslConfig || undefined,
      ...(config.options ? { options: config.options } : {}),
    };

    if (config.ssh && config.ssh.enabled) {
      try {
        clientConfig.stream = (await SSHService.getInstance().createPgStream(config.ssh, config.host, config.port)) as any;
      } catch (err: any) {
        // SSH errors are critical for connection creation. A changed key has its own
        // notice, and so does a question that background work could not ask.
        const noticed =
          (err instanceof SshHostKeyError && (err.reason === 'changed' || isSshBackground())) ||
          (err instanceof SshPassphraseError && isSshBackground());
        if (!noticed) {
          ErrorService.getInstance().showError(err.message);
        }
        throw err;
      }
    }
    // Over SSH this is not where pg connects, but the name it checks the certificate against.
    clientConfig.host = config.host;
    clientConfig.port = config.port;

    return clientConfig;
  }
}
