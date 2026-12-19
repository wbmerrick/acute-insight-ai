import { describe, it, expect, beforeAll } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { App } from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
import { AcuteInsightStack, CRONS, type AcuteInsightProps } from '../lib/acute-insight-stack.js';

let lambdaDir: string;
let siteDir: string;

beforeAll(() => {
  const root = mkdtempSync(join(tmpdir(), 'ai-infra-'));
  lambdaDir = join(root, 'lambda');
  siteDir = join(root, 'site');
  mkdirSync(lambdaDir);
  mkdirSync(join(siteDir, 'assets'), { recursive: true });
  writeFileSync(join(lambdaDir, 'index.mjs'), 'export const handler = async () => ({});');
  writeFileSync(join(siteDir, 'index.html'), '<!doctype html>');
  writeFileSync(join(siteDir, 'assets', 'app.js'), '');
});

function synth(props: Partial<AcuteInsightProps> = {}) {
  const app = new App();
  const stack = new AcuteInsightStack(app, 'Test', { env: { account: '123456789012', region: 'us-east-2' }, lambdaDir, siteDir, ...props });
  return Template.fromStack(stack);
}

const fnByRole = (t: Template, role: 'api' | 'ops') => {
  const fns = t.findResources('AWS::Lambda::Function', { Properties: { Environment: { Variables: { LAMBDA_ROLE: role } } } });
  const entries = Object.entries(fns);
  expect(entries).toHaveLength(1);
  return entries[0];
};

describe('database', () => {
  it('is private, encrypted, backed up and protected from deletion', () => {
    synth().hasResourceProperties('AWS::RDS::DBInstance', {
      Engine: 'postgres',
      DBInstanceClass: 'db.t4g.micro',
      PubliclyAccessible: false,
      StorageEncrypted: true,
      DeletionProtection: true,
      BackupRetentionPeriod: 14,
      MultiAZ: false,
    });
  });
  it('accepts connections only from the functions', () => {
    const t = synth();
    t.resourceCountIs('AWS::EC2::SecurityGroupIngress', 1);
    t.hasResourceProperties('AWS::EC2::SecurityGroupIngress', { IpProtocol: 'tcp', FromPort: 5432, ToPort: 5432, SourceSecurityGroupId: Match.anyValue() });
  });
  it('Multi-AZ is a switch', () => {
    synth({ multiAz: true }).hasResourceProperties('AWS::RDS::DBInstance', { MultiAZ: true });
  });
});

describe('least privilege between the two functions', () => {
  it('the api function never gets the database owner secret', () => {
    const [, api] = fnByRole(synth(), 'api');
    const vars = (api as { Properties: { Environment: { Variables: Record<string, unknown> } } }).Properties.Environment.Variables;
    expect(vars.DB_SECRET_ARN).toBeUndefined();
    expect(vars.APP_DB_SECRET_ARN).toBeDefined();
    expect(vars.ORIGIN_VERIFY).toBeDefined();
    expect(vars.TRUST_X_REAL_IP).toBe('true');
  });
  it('the ops function holds the owner secret and has no HTTP route', () => {
    const t = synth();
    const [opsId, ops] = fnByRole(t, 'ops');
    expect((ops as { Properties: { Environment: { Variables: Record<string, unknown> } } }).Properties.Environment.Variables.DB_SECRET_ARN).toBeDefined();
    const integrations = t.findResources('AWS::ApiGatewayV2::Integration');
    expect(JSON.stringify(integrations)).not.toContain(opsId);
  });
  it('both functions run inside the VPC on Node 22 / arm64', () => {
    const t = synth();
    for (const role of ['api', 'ops'] as const) {
      const [, fn] = fnByRole(t, role);
      const p = (fn as { Properties: Record<string, unknown> }).Properties;
      expect(p.Runtime).toBe('nodejs22.x');
      expect(p.Architectures).toEqual(['arm64']);
      expect(p.VpcConfig).toBeDefined();
    }
  });
});

describe('edge', () => {
  it('every bucket blocks public access and requires TLS', () => {
    const t = synth();
    const buckets = t.findResources('AWS::S3::Bucket');
    expect(Object.keys(buckets).length).toBe(3);
    for (const b of Object.values(buckets)) {
      expect((b as { Properties: { PublicAccessBlockConfiguration: unknown } }).Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true,
      });
    }
    t.hasResourceProperties('AWS::S3::BucketPolicy', {
      PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Effect: 'Deny', Condition: { Bool: { 'aws:SecureTransport': 'false' } } })]) },
    });
  });
  it('API traffic goes through CloudFront with the origin secret, uncached', () => {
    const t = synth();
    const dist = Object.values(t.findResources('AWS::CloudFront::Distribution'))[0] as { Properties: { DistributionConfig: { CacheBehaviors: { PathPattern: string; CachePolicyId: string }[]; Origins: { OriginCustomHeaders?: { HeaderName: string }[] }[] } } };
    const cfg = dist.Properties.DistributionConfig;
    expect(cfg.CacheBehaviors.map((b) => b.PathPattern).sort()).toEqual(['/api/*', '/llms.txt', '/sitemap.xml']);
    expect(new Set(cfg.CacheBehaviors.map((b) => b.CachePolicyId)).size).toBe(1); // all CACHING_DISABLED
    expect(cfg.Origins.some((o) => o.OriginCustomHeaders?.some((h) => h.HeaderName === 'x-origin-verify'))).toBe(true);
  });
  it('sends the security headers (CSP, frame-deny, HSTS)', () => {
    synth().hasResourceProperties('AWS::CloudFront::ResponseHeadersPolicy', {
      ResponseHeadersPolicyConfig: {
        SecurityHeadersConfig: Match.objectLike({
          ContentSecurityPolicy: Match.objectLike({ ContentSecurityPolicy: Match.stringLikeRegexp("frame-ancestors 'none'") }),
          FrameOptions: Match.objectLike({ FrameOption: 'DENY' }),
          StrictTransportSecurity: Match.objectLike({ AccessControlMaxAgeSec: 63072000, Preload: true }),
        }),
      },
    });
  });
  it('the API can speak through Polly and has it switched on', () => {
    const t = synth();
    t.hasResourceProperties('AWS::IAM::Policy', { PolicyDocument: { Statement: Match.arrayWith([Match.objectLike({ Action: 'polly:SynthesizeSpeech' })]) } });
    t.hasResourceProperties('AWS::Lambda::Function', { Environment: { Variables: Match.objectLike({ LAMBDA_ROLE: 'api', SERVER_TTS: 'polly' }) } });
  });
  it('a custom domain requires a certificate', () => {
    expect(() => synth({ domainName: 'acuteinsight.ai' })).toThrow(/certificateArn/);
    synth({ domainName: 'acuteinsight.ai', certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/x' }).hasResourceProperties('AWS::CloudFront::Distribution', {
      DistributionConfig: Match.objectLike({ Aliases: ['acuteinsight.ai', 'www.acuteinsight.ai'] }),
    });
  });
});

describe('jobs, audit, options', () => {
  it('schedules the three hourly jobs against the api function', () => {
    const t = synth();
    t.resourceCountIs('AWS::Events::Rule', CRONS.length);
    for (const c of CRONS) {
      t.hasResourceProperties('AWS::Events::Rule', {
        ScheduleExpression: `cron(${c.minute} * * * ? *)`,
        Targets: [Match.objectLike({ Input: JSON.stringify({ source: 'acute-insight.cron', path: c.path }) })],
      });
    }
  });
  it('keeps a validated multi-region audit trail and turns on GuardDuty', () => {
    const t = synth();
    t.hasResourceProperties('AWS::CloudTrail::Trail', { IsMultiRegionTrail: true, EnableLogFileValidation: true });
    t.resourceCountIs('AWS::GuardDuty::Detector', 1);
    synth({ guardDuty: false }).resourceCountIs('AWS::GuardDuty::Detector', 0);
  });
  it('NAT instance by default, managed gateway on request', () => {
    const t = synth();
    t.resourceCountIs('AWS::EC2::NatGateway', 0);
    // The NAT instance must accept traffic from inside the VPC (and only from there), or private functions can't reach AWS APIs.
    const natSgs = Object.values(t.findResources('AWS::EC2::SecurityGroup')).filter((g) => JSON.stringify(g).includes('NatSecurityGroup') || JSON.stringify(g).toLowerCase().includes('nat'));
    expect(natSgs.length).toBeGreaterThan(0);
    const ingress = natSgs.flatMap((g) => ((g as { Properties: { SecurityGroupIngress?: { CidrIp?: unknown; IpProtocol: string }[] } }).Properties.SecurityGroupIngress ?? []));
    expect(ingress.some((r) => r.IpProtocol === '-1' && JSON.stringify(r.CidrIp).includes('CidrBlock'))).toBe(true);
    expect(JSON.stringify(ingress)).not.toContain('0.0.0.0/0');
    synth({ natGateway: true }).resourceCountIs('AWS::EC2::NatGateway', 1);
  });
  it('Bedrock and SES permissions only when configured', () => {
    expect(JSON.stringify(synth().findResources('AWS::IAM::Policy'))).not.toMatch(/bedrock:|ses:SendEmail/);
    const t = synth({ bedrockChatModel: 'c', bedrockSummaryModel: 's', emailFrom: 'no-reply@acuteinsight.ai' });
    const policies = JSON.stringify(t.findResources('AWS::IAM::Policy'));
    expect(policies).toContain('bedrock:InvokeModelWithResponseStream');
    expect(policies).toContain('ses:FromAddress');
    t.resourceCountIs('AWS::SES::EmailIdentity', 1);
  });
  it('alerts and a monthly budget when an email is given', () => {
    const t = synth({ alertEmail: 'alerts@example.com', monthlyBudgetUsd: 75 });
    t.resourceCountIs('AWS::CloudWatch::Alarm', 4);
    t.hasResourceProperties('AWS::Budgets::Budget', { Budget: Match.objectLike({ BudgetLimit: { Amount: 75, Unit: 'USD' } }) });
  });
});
