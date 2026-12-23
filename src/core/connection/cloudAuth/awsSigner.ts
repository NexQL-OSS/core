/**
 * The AWS SDK part, built as its own file (`dist/aws-iam.js`) and loaded when the first IAM connection
 * opens, so that other users do not pay for it at start-up.
 */
import { Signer } from '@aws-sdk/rds-signer';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

export interface AwsTokenRequest {
  hostname: string;
  port: number;
  username: string;
  region: string;
  /** Undefined: the profile the AWS tools would use (`AWS_PROFILE`, else `default`). */
  profile?: string;
}

/** Signed on this machine. Only finding the credentials can need the network, for example with SSO. */
export function getAuthToken({ profile, ...target }: AwsTokenRequest): Promise<string> {
  // Read the files again every time: `aws sso login` in a terminal must help without a reload.
  const credentials = fromNodeProviderChain({ profile, ignoreCache: true, clientConfig: { region: target.region } });
  return new Signer({ ...target, credentials }).getAuthToken();
}
