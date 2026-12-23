/**
 * How a connection signs in when it does not use a password. Only `aws-iam` does something today.
 * Tokens are never stored.
 */
export type CloudAuthKind = 'aws-iam' | 'azure-ad' | 'gcp-iam' | 'none';

export interface CloudAuthContext {
  kind: CloudAuthKind;
  /** AWS profile name. Empty: the one the AWS tools would use. */
  profile?: string;
  /** AWS region, for hosts whose name does not contain it. */
  region?: string;
}
