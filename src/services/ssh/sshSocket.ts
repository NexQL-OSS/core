import { Duplex } from 'stream';

/**
 * What `pg` needs from a network socket, over an SSH channel. A plain channel
 * has no `connect`, `setNoDelay` or `setKeepAlive`, and `pg` calls all of them.
 */
export class SshSocket extends Duplex {
  private channel: Duplex | undefined;

  constructor(private readonly open: () => Promise<Duplex>) {
    super({ allowHalfOpen: true });
  }

  /** The address `pg` passes is ignored: the channel already leads to the database. */
  connect(): this {
    this.open().then(
      (channel) => {
        if (this.destroyed) {
          channel.destroy();
          return;
        }
        this.channel = channel;
        channel.on('data', (chunk: Buffer) => {
          if (!this.push(chunk)) {
            channel.pause();
          }
        });
        channel.once('end', () => this.push(null));
        channel.on('error', (err: Error) => this.destroy(err));
        channel.once('close', () => this.destroy());
        this.emit('connect');
      },
      (err: Error) => this.destroy(err),
    );
    return this;
  }

  setNoDelay(): this {
    return this;
  }

  setKeepAlive(): this {
    return this;
  }

  ref(): this {
    return this;
  }

  unref(): this {
    return this;
  }

  override _read(): void {
    this.channel?.resume();
  }

  override _write(chunk: Buffer, encoding: BufferEncoding, callback: (err?: Error | null) => void): void {
    if (!this.channel) {
      callback(new Error('The SSH connection is not open.'));
      return;
    }
    this.channel.write(chunk, encoding, callback);
  }

  override _final(callback: () => void): void {
    this.channel?.end();
    callback();
  }

  override _destroy(err: Error | null, callback: (err?: Error | null) => void): void {
    this.channel?.destroy();
    callback(err);
  }
}
