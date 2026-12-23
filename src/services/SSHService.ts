import type { Client } from 'ssh2';
import * as os from 'os';
import * as path from 'path';
import type { Duplex, Stream } from 'stream';
import { KnownHostsStore } from './ssh/knownHosts';
import { SshHostKeyError, SshPassphraseError } from './ssh/sshConnect';
import { SshSocket } from './ssh/sshSocket';
import {
  connectSsh,
  forwardOut,
  openLocalForward,
  type LocalForward,
  type SSHConfig,
  type SshEnvironment,
} from './ssh/sshConnect';

export type { SSHConfig, SshHop } from './ssh/sshConnect';

/** Without {@link SSHService.configure} nobody can be asked, so an unknown host or a locked key file is refused. */
const REFUSE_ALL: SshEnvironment['prompts'] = {
  confirmUnknownHostKey: async () => false,
  offerUnknownHostKey: () => undefined,
  reportChangedHostKey: () => undefined,
  reportPassphraseNeeded: () => undefined,
  askPassphrase: async () => undefined,
  getSavedPassphrase: async () => undefined,
  savePassphrase: async () => undefined,
  forgetPassphrase: async () => undefined,
};

export class SSHService {
  private static instance: SSHService;
  private environment: SshEnvironment = {
    knownHosts: new KnownHostsStore(undefined, [path.join(os.homedir(), '.ssh', 'known_hosts')]),
    prompts: REFUSE_ALL,
  };

  private constructor() { }

  public static getInstance(): SSHService {
    if (!SSHService.instance) {
      SSHService.instance = new SSHService();
    }
    return SSHService.instance;
  }

  /** Called once at activation. */
  public configure(environment: SshEnvironment): void {
    this.environment = environment;
  }

  /** The known hosts in use, for the command that forgets one. */
  public get knownHosts(): KnownHostsStore {
    return this.environment.knownHosts;
  }

  /** A stream to the database through SSH. The SSH connection ends with the stream. */
  public async createStream(
    sshConfig: SSHConfig,
    dbHost: string,
    dbPort: number,
    clientFactory?: () => Client
  ): Promise<Stream> {
    const conn = await connectSsh(sshConfig, clientFactory ? { ...this.environment, clientFactory } : this.environment);
    try {
      const stream = await forwardOut(conn, dbHost, dbPort);
      stream.on('close', () => {
        conn.end();
      });
      return stream;
    } catch (err) {
      conn.end();
      throw err;
    }
  }

  /**
   * The `stream` option for `pg`. The first SSH connection is opened here, so a
   * question about the host key or passphrase does not run into pg's connection
   * timeout. Every further client of a pool gets its own.
   */
  public async createPgStream(sshConfig: SSHConfig, dbHost: string, dbPort: number): Promise<() => Duplex> {
    const open = async (): Promise<Duplex> => {
      try {
        return (await this.createStream(sshConfig, dbHost, dbPort)) as Duplex;
      } catch (err) {
        const message = `SSH Connection failed: ${err instanceof Error ? err.message : String(err)}`;
        // Callers tell these apart to avoid a second notice.
        if (err instanceof SshHostKeyError) {
          throw new SshHostKeyError(message, err.reason);
        }
        throw err instanceof SshPassphraseError ? new SshPassphraseError(message) : new Error(message);
      }
    };
    let first: Duplex | undefined = await open();
    return () => {
      const ready = first && !first.destroyed ? first : undefined;
      first = undefined;
      return new SshSocket(ready ? async () => ready : open);
    };
  }

  /** A port on 127.0.0.1 that leads to the database, for programs that cannot use a stream. */
  public openForward(
    sshConfig: SSHConfig,
    dbHost: string,
    dbPort: number,
    options: { lazy?: boolean; onError?: (err: Error) => void } = {}
  ): Promise<LocalForward> {
    return openLocalForward(() => connectSsh(sshConfig, this.environment), dbHost, dbPort, options);
  }
}
