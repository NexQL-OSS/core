import { expect } from 'chai';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { parseCloudAuth } from '../../core/connection/cloudAuth';
import { awsIamSslMode, createAwsIamToken, regionFromHost, setAwsSigner } from '../../core/connection/cloudAuth/awsIam';
import { getAuthToken } from '../../core/connection/cloudAuth/awsSigner';

describe('AWS IAM', () => {
  const HOST = 'db.abc123.eu-west-1.rds.amazonaws.com';
  const saved = { ...process.env };
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexql-aws-'));
    for (const key of Object.keys(process.env)) {
      if (key.startsWith('AWS_')) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, {
      AWS_CONFIG_FILE: path.join(dir, 'config'),
      AWS_SHARED_CREDENTIALS_FILE: path.join(dir, 'credentials'),
      AWS_EC2_METADATA_DISABLED: 'true',
    });
    setAwsSigner(getAuthToken);
  });
  afterEach(() => {
    setAwsSigner(undefined);
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) {
        delete process.env[key];
      }
    }
    Object.assign(process.env, saved);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const writeProfile = (key: string): void =>
    fs.writeFileSync(path.join(dir, 'credentials'), `[work]\naws_access_key_id = ${key}\naws_secret_access_key = s\n`);

  it('reads the region from RDS and Aurora host names only', () => {
    expect(regionFromHost(HOST)).to.equal('eu-west-1');
    expect(regionFromHost('c.cluster-ro-x.us-gov-west-1.rds.amazonaws.com')).to.equal('us-gov-west-1');
    expect(regionFromHost('db.x.cn-north-1.rds.amazonaws.com.cn')).to.equal('cn-north-1');
    expect(regionFromHost('db.example.com')).to.equal(undefined);
    expect(regionFromHost('x.eu-west-1.rds.amazonaws.com.evil.example')).to.equal(undefined);
  });

  it('always uses SSL', () => {
    expect([undefined, 'prefer', 'allow', 'require', 'verify-ca', 'verify-full'].map(awsIamSslMode)).to.deep.equal([
      'require', 'require', 'require', 'require', 'verify-ca', 'verify-full',
    ]);
    expect(() => awsIamSslMode('disable')).to.throw('needs SSL');
  });

  it('signs for the host, port, user and region with the chosen profile, read again each time', async () => {
    const connection = { host: HOST, port: 5432, username: 'app user', cloudAuth: { kind: 'aws-iam' as const, profile: 'work' } };
    for (const key of ['AKIAFIRST', 'AKIASECOND']) {
      writeProfile(key);
      const url = new URL(`https://${await createAwsIamToken(connection)}`);
      expect(url.host).to.equal(`${HOST}:5432`);
      expect(url.searchParams.get('Action')).to.equal('connect');
      expect(url.searchParams.get('DBUser')).to.equal('app user');
      expect(url.searchParams.get('X-Amz-Credential')).to.match(new RegExp(`^${key}/\\d{8}/eu-west-1/rds-db/aws4_request$`));
      expect(url.searchParams.get('X-Amz-Expires')).to.equal('900');
    }
  });

  it('names the profile and the way to log in again when there are no valid credentials', async () => {
    const error = await createAwsIamToken({ host: HOST, port: 5432, username: 'u', cloudAuth: { kind: 'aws-iam', profile: 'gone' } })
      .then(() => undefined, (e: Error) => e);
    expect(error?.message).to.contain('"gone"').and.contain('aws sso login --profile gone');
  });

  it('asks for a region and a user when they are missing', async () => {
    const run = (c: object) => createAwsIamToken({ host: 'db.example.com', port: 1, cloudAuth: { kind: 'aws-iam' }, ...c }).then(() => '', (e: Error) => e.message);
    expect(await run({ username: 'u' })).to.contain('region');
    expect(await run({})).to.contain('user name');
  });

  it('keeps profile and region from the form, and nothing else', () => {
    expect(parseCloudAuth({ kind: 'aws-iam', profile: ' work ', region: '', token: 'x' })).to.deep.equal({ kind: 'aws-iam', profile: 'work' });
  });
});
