import * as path from 'path';
import type { AwsTokenRequest } from './awsSigner';
import type { CloudAuthContext } from './types';

/** AWS IAM sign-in for RDS and Aurora: a short-lived token takes the place of the password. */

export interface AwsIamTarget {
  host: string;
  port: number | string;
  username?: string;
  sslmode?: string;
  cloudAuth?: CloudAuthContext;
}

/** The only place that decides who may use it. Free for now; the tier is an open decision. */
export function awsIamAvailable(): boolean {
  return true;
}

export function usesAwsIam(connection: { cloudAuth?: CloudAuthContext } | undefined): boolean {
  return connection?.cloudAuth?.kind === 'aws-iam' && awsIamAvailable();
}

/** `db.abc123.eu-west-1.rds.amazonaws.com` contains the region; a custom DNS name does not. */
export function regionFromHost(host: string): string | undefined {
  return /\.([a-z]{2}(?:-[a-z]+)+-\d)\.rds\.amazonaws\.com(?:\.cn)?\.?$/i.exec(host.trim())?.[1].toLowerCase();
}

/**
 * The token is sent like a password, so the connection must be encrypted and must never fall back to
 * plain text. `disable` is refused instead of changed, because the user chose it.
 */
export function awsIamSslMode(sslmode: string | undefined): 'require' | 'verify-ca' | 'verify-full' {
  if (sslmode === 'disable') {
    throw new Error('AWS IAM sign-in needs SSL. Set the SSL mode of this connection to "require" or "verify-full".');
  }
  return sslmode === 'verify-ca' || sslmode === 'verify-full' ? sslmode : 'require';
}

type Signer = (request: AwsTokenRequest) => Promise<string>;

let signer: Signer | undefined;

/** For tests. */
export function setAwsSigner(next: Signer | undefined): void {
  signer = next;
}

function loadSigner(): Signer {
  if (!signer) {
    // Not a literal, so that the bundler leaves it alone: `dist/aws-iam.js` is a build of its own.
    const built = path.join(__dirname, 'aws-iam.js');
    signer = (require(built) as typeof import('./awsSigner')).getAuthToken;
  }
  return signer;
}

/**
 * A new token. Call it for every new database connection and never keep the result: the server checks
 * the token only when a connection opens, and refuses an old one.
 */
export async function createAwsIamToken(connection: AwsIamTarget): Promise<string> {
  const { region: chosenRegion, profile } = connection.cloudAuth ?? {};
  const region = chosenRegion || regionFromHost(connection.host);
  if (!connection.username) {
    throw new Error('AWS IAM sign-in needs a database user name.');
  }
  if (!region) {
    throw new Error(`The AWS region cannot be read from "${connection.host}". Enter it in the connection form.`);
  }
  try {
    return await loadSigner()({
      hostname: connection.host,
      port: Number(connection.port) || 5432,
      username: connection.username,
      region,
      profile: profile || undefined,
    });
  } catch (err) {
    const name = profile || process.env.AWS_PROFILE || 'default';
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(
      `AWS sign-in failed for profile "${name}": ${reason} ` +
        `If the login expired, run: aws sso login --profile ${name}`,
    );
  }
}
