/**
 * Acute Insight on AWS — one stack, everything that touches patient data inside one
 * account covered by the AWS BAA. See ../../AWS.md for the setup steps.
 *
 *   Browser ─► CloudFront ─┬─► S3 (React site)
 *                          └─► /api/* ─► API Gateway ─► Lambda "api" ─► RDS PostgreSQL (private)
 *                                                          │            Bedrock (Claude), SES (email)
 *   EventBridge (hourly) ─────────────────────────────────►┘
 *   Lambda "ops" (migrations, restore, demo seed) — invoked by hand with IAM, never on the internet
 */
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CfnOutput, Duration, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import * as ec2 from 'aws-cdk-lib/aws-ec2';
import * as rds from 'aws-cdk-lib/aws-rds';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as s3 from 'aws-cdk-lib/aws-s3';
import * as s3deploy from 'aws-cdk-lib/aws-s3-deployment';
import * as secretsmanager from 'aws-cdk-lib/aws-secretsmanager';
import * as apigwv2 from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as cloudfront from 'aws-cdk-lib/aws-cloudfront';
import * as origins from 'aws-cdk-lib/aws-cloudfront-origins';
import * as acm from 'aws-cdk-lib/aws-certificatemanager';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as cloudtrail from 'aws-cdk-lib/aws-cloudtrail';
import * as guardduty from 'aws-cdk-lib/aws-guardduty';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cloudwatch from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import * as ses from 'aws-cdk-lib/aws-ses';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface AcuteInsightProps extends StackProps {
  /** e.g. acuteinsight.ai. Omit for the first deploy: the site is then served on its CloudFront address (staging). */
  domainName?: string;
  /** ACM certificate for domainName + www, in us-east-1 (CloudFront requires that region). */
  certificateArn?: string;
  /** Managed NAT gateway (~$33/mo) instead of a small NAT instance (~$4/mo). */
  natGateway?: boolean;
  /** Standby database copy in a second zone (~2× database cost). */
  multiAz?: boolean;
  /** Sender for SES email, e.g. no-reply@acuteinsight.ai. Omit to leave email off. */
  emailFrom?: string;
  /** Bedrock model / inference-profile ids. Both set → Claude runs through Bedrock. */
  bedrockChatModel?: string;
  bedrockSummaryModel?: string;
  /** Commit being deployed; shown by /api/health. */
  gitSha?: string;
  /** Gets the monthly budget warning and error alarms. */
  alertEmail?: string;
  monthlyBudgetUsd?: number;
  /** Off if the account already has GuardDuty turned on. */
  guardDuty?: boolean;
  /** Paths to the built artifacts (defaults: ../dist/lambda and ../dist/client). */
  lambdaDir?: string;
  siteDir?: string;
}

/** Content-Security-Policy and friends, set on every response by CloudFront. */
export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; frame-ancestors 'none'; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'self'; upgrade-insecure-requests";

/** The hourly jobs (mirrors src/server/lib/aws-runtime.ts CRON_PATHS). */
export const CRONS = [
  { id: 'DispatchSweep', path: '/api/dispatch/sweep', minute: '0' },
  { id: 'CompanionRun', path: '/api/companion/run', minute: '30' },
  { id: 'BillingSweep', path: '/api/practice/billing/sweep', minute: '15' },
] as const;

export class AcuteInsightStack extends Stack {
  constructor(scope: Construct, id: string, props: AcuteInsightProps = {}) {
    super(scope, id, props);

    const lambdaDir = props.lambdaDir ?? path.join(here, '../../dist/lambda');
    const siteDir = props.siteDir ?? path.join(here, '../../dist/client');
    const siteUrl = props.domainName ? `https://${props.domainName}` : undefined;

    // ─── Network ────────────────────────────────────────────────────────────
    const natInstance = props.natGateway
      ? undefined
      : ec2.NatProvider.instanceV2({
          instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.NANO),
          machineImage: ec2.MachineImage.latestAmazonLinux2023({ cpuType: ec2.AmazonLinuxCpuType.ARM_64 }),
          defaultAllowedTraffic: ec2.NatTrafficDirection.OUTBOUND_ONLY,
        });
    const vpc = new ec2.Vpc(this, 'Vpc', {
      maxAzs: 2,
      natGateways: 1,
      natGatewayProvider: natInstance ?? ec2.NatProvider.gateway(),
      subnetConfiguration: [
        { name: 'public', subnetType: ec2.SubnetType.PUBLIC, cidrMask: 24 },
        { name: 'app', subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, cidrMask: 24 },
        { name: 'db', subnetType: ec2.SubnetType.PRIVATE_ISOLATED, cidrMask: 24 },
      ],
      gatewayEndpoints: { S3: { service: ec2.GatewayVpcEndpointAwsService.S3 } },
    });
    // OUTBOUND_ONLY closes the NAT instance to the internet; traffic it forwards for the
    // private subnets must still be let in, or every call out (Secrets Manager, Bedrock,
    // Stripe) times out. Only the VPC's own range, never the internet.
    natInstance?.connections.allowFrom(ec2.Peer.ipv4(vpc.vpcCidrBlock), ec2.Port.allTraffic(), 'Forward traffic from the VPC');
    const fnSg = new ec2.SecurityGroup(this, 'FunctionSg', { vpc, description: 'Acute Insight Lambda functions', allowAllOutbound: true });
    const dbSg = new ec2.SecurityGroup(this, 'DatabaseSg', { vpc, description: 'Acute Insight database', allowAllOutbound: false });
    dbSg.addIngressRule(fnSg, ec2.Port.tcp(5432), 'Lambda functions only');

    // ─── Database ───────────────────────────────────────────────────────────
    const db = new rds.DatabaseInstance(this, 'Database', {
      engine: rds.DatabaseInstanceEngine.postgres({ version: rds.PostgresEngineVersion.VER_17 }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_ISOLATED },
      securityGroups: [dbSg],
      credentials: rds.Credentials.fromGeneratedSecret('postgres', { secretName: 'acute-insight/db-owner' }),
      databaseName: 'acute_insight',
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      multiAz: !!props.multiAz,
      publiclyAccessible: false,
      backupRetention: Duration.days(14),
      deleteAutomatedBackups: false,
      deletionProtection: true,
      removalPolicy: RemovalPolicy.SNAPSHOT,
      cloudwatchLogsExports: ['postgresql'],
      cloudwatchLogsRetention: logs.RetentionDays.ONE_YEAR,
      autoMinorVersionUpgrade: true,
      copyTagsToSnapshot: true,
    });

    // ─── Secrets ────────────────────────────────────────────────────────────
    // The app logs in as the restricted acute_app role (db/roles-and-rls.sql); the ops function's
    // `migrate` task sets this password on the role.
    const appDbSecret = new secretsmanager.Secret(this, 'AppDbSecret', {
      secretName: 'acute-insight/db-app',
      description: 'Password for the acute_app database role (the api function logs in with it)',
      generateSecretString: { secretStringTemplate: JSON.stringify({ username: 'acute_app' }), generateStringKey: 'password', excludePunctuation: true, passwordLength: 40 },
    });
    // Everything else the app reads from env (Stripe, Twilio, sign-in providers…). Fill in the console;
    // BETTER_AUTH_SECRET is generated. Any KEY set here reaches the app as process.env.KEY.
    const appSecret = new secretsmanager.Secret(this, 'AppSecret', {
      secretName: 'acute-insight/app',
      description: 'Acute Insight app settings — fill in the empty values (Stripe, Twilio, Google sign-in)',
      generateSecretString: {
        secretStringTemplate: JSON.stringify({
          STRIPE_SECRET_KEY: '',
          STRIPE_WEBHOOK_SECRET: '',
          STRIPE_INTAKE_PRICE_ID: '',
          TWILIO_ACCOUNT_SID: '',
          TWILIO_AUTH_TOKEN: '',
          TWILIO_FROM: '',
          GOOGLE_CLIENT_ID: '',
          GOOGLE_CLIENT_SECRET: '',
          PROVIDER_SCOPE: 'assigned',
          REQUIRE_MFA_CLINICIANS: 'true',
        }),
        generateStringKey: 'BETTER_AUTH_SECRET',
        excludePunctuation: true,
        passwordLength: 48,
      },
    });
    // Shared between CloudFront (sent on every /api request) and the api function (required on
    // every request) — calls that skip CloudFront are refused.
    const originVerify = new secretsmanager.Secret(this, 'OriginVerify', {
      secretName: 'acute-insight/origin-verify',
      description: 'CloudFront → API shared header; requests without it are refused',
      generateSecretString: { excludePunctuation: true, passwordLength: 40 },
    });

    // ─── Buckets ────────────────────────────────────────────────────────────
    const bucketDefaults = {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.RETAIN,
    } as const;
    const siteBucket = new s3.Bucket(this, 'Site', bucketDefaults);
    // Database dumps for restores — deleted after 30 days.
    const opsBucket = new s3.Bucket(this, 'OpsData', { ...bucketDefaults, versioned: false, lifecycleRules: [{ expiration: Duration.days(30) }] });
    // Audit trail (CloudTrail) — kept 6 years, moved to archive storage after 90 days.
    const auditBucket = new s3.Bucket(this, 'Audit', {
      ...bucketDefaults,
      lifecycleRules: [{ transitions: [{ storageClass: s3.StorageClass.GLACIER, transitionAfter: Duration.days(90) }], expiration: Duration.days(2190) }],
    });

    // ─── Functions ──────────────────────────────────────────────────────────
    const code = lambda.Code.fromAsset(lambdaDir);
    const common = {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: 'index.handler',
      code,
      vpc,
      vpcSubnets: { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      securityGroups: [fnSg],
    };
    const dbEnv = { DB_HOST: db.dbInstanceEndpointAddress, DB_PORT: db.dbInstanceEndpointPort, DB_NAME: 'acute_insight' };
    const bedrockOn = !!(props.bedrockChatModel && props.bedrockSummaryModel);

    const api = new lambda.Function(this, 'Api', {
      ...common,
      description: 'Acute Insight web API (Express) and hourly jobs',
      memorySize: 1024,
      timeout: Duration.seconds(30),
      logGroup: new logs.LogGroup(this, 'ApiLogs', { retention: logs.RetentionDays.ONE_YEAR, removalPolicy: RemovalPolicy.RETAIN }),
      environment: {
        LAMBDA_ROLE: 'api',
        NODE_ENV: 'production',
        ...dbEnv,
        APP_DB_SECRET_ARN: appDbSecret.secretArn,
        APP_SECRET_ARN: appSecret.secretArn,
        ORIGIN_VERIFY: originVerify.secretValue.unsafeUnwrap(),
        TRUST_X_REAL_IP: 'true',
        SERVER_TTS: 'polly',
        ...(props.gitSha ? { GIT_SHA: props.gitSha } : {}),
        ...(siteUrl ? { PUBLIC_BASE_URL: siteUrl, BETTER_AUTH_URL: siteUrl } : {}),
        ...(bedrockOn ? { AI_PROVIDER: 'bedrock', BEDROCK_CHAT_MODEL: props.bedrockChatModel!, BEDROCK_SUMMARY_MODEL: props.bedrockSummaryModel! } : {}),
        ...(props.emailFrom ? { EMAIL_PROVIDER: 'ses', EMAIL_FROM: props.emailFrom } : {}),
      },
    });
    appDbSecret.grantRead(api);
    appSecret.grantRead(api);

    const ops = new lambda.Function(this, 'Ops', {
      ...common,
      description: 'Acute Insight admin tasks: migrate, baseline, run-sql (restore), seed-demo, health',
      memorySize: 1024,
      timeout: Duration.minutes(10),
      logGroup: new logs.LogGroup(this, 'OpsLogs', { retention: logs.RetentionDays.ONE_YEAR, removalPolicy: RemovalPolicy.RETAIN }),
      environment: {
        LAMBDA_ROLE: 'ops',
        NODE_ENV: 'production',
        ...dbEnv,
        DB_SECRET_ARN: db.secret!.secretArn,
        APP_DB_SECRET_ARN: appDbSecret.secretArn,
        APP_SECRET_ARN: appSecret.secretArn,
        OPS_BUCKET: opsBucket.bucketName,
      },
    });
    db.secret!.grantRead(ops);
    appDbSecret.grantRead(ops);
    appSecret.grantRead(ops);
    opsBucket.grantRead(ops);

    // Ace's spoken replies (Amazon Polly — HIPAA-eligible, under the AWS BAA).
    api.addToRolePolicy(new iam.PolicyStatement({ actions: ['polly:SynthesizeSpeech'], resources: ['*'] }));
    if (bedrockOn) {
      api.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['bedrock:InvokeModel', 'bedrock:InvokeModelWithResponseStream'],
          resources: [`arn:aws:bedrock:*::foundation-model/*`, `arn:aws:bedrock:*:${this.account}:inference-profile/*`],
        }),
      );
    }
    if (props.emailFrom) {
      api.addToRolePolicy(
        new iam.PolicyStatement({
          actions: ['ses:SendEmail', 'ses:SendRawEmail'],
          resources: ['*'],
          conditions: { StringEquals: { 'ses:FromAddress': props.emailFrom } },
        }),
      );
      const domain = props.emailFrom.split('@')[1];
      if (domain) new ses.EmailIdentity(this, 'EmailIdentity', { identity: ses.Identity.domain(domain) });
    }

    // ─── API + CDN ──────────────────────────────────────────────────────────
    const httpApi = new apigwv2.HttpApi(this, 'HttpApi', {
      description: 'Acute Insight API (reached only through CloudFront)',
      defaultIntegration: new HttpLambdaIntegration('ApiIntegration', api),
    });

    const spaRewrite = new cloudfront.Function(this, 'SpaRewrite', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: 'Single-page app: paths without a file extension serve index.html',
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; if (!/\\.[A-Za-z0-9]+$/.test(r.uri)) { r.uri = '/index.html'; } return r; }",
      ),
    });
    const apiHeaders = new cloudfront.Function(this, 'ApiHeaders', {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      comment: 'Pass the site host and the viewer address to the API (it trusts them only with the origin secret)',
      code: cloudfront.FunctionCode.fromInline(
        "function handler(event) { var r = event.request; r.headers['x-forwarded-host'] = { value: r.headers.host.value }; r.headers['x-real-ip'] = { value: event.viewer.ip }; return r; }",
      ),
    });
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, 'SecurityHeaders', {
      comment: 'Acute Insight security headers',
      securityHeadersBehavior: {
        contentSecurityPolicy: { contentSecurityPolicy: CSP, override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        contentTypeOptions: { override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        strictTransportSecurity: { accessControlMaxAge: Duration.days(730), includeSubdomains: true, preload: true, override: true },
      },
      customHeadersBehavior: {
        customHeaders: [
          { header: 'Permissions-Policy', value: 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)', override: true },
          { header: 'Cross-Origin-Opener-Policy', value: 'same-origin', override: true },
        ],
      },
    });
    const apiOrigin = new origins.HttpOrigin(`${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`, {
      protocolPolicy: cloudfront.OriginProtocolPolicy.HTTPS_ONLY,
      customHeaders: { 'x-origin-verify': originVerify.secretValue.unsafeUnwrap() },
      readTimeout: Duration.seconds(30),
    });
    const apiBehavior: cloudfront.BehaviorOptions = {
      origin: apiOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
      cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
      originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
      responseHeadersPolicy: securityHeaders,
      functionAssociations: [{ function: apiHeaders, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
    };
    const domainNames = props.domainName ? [props.domainName, `www.${props.domainName}`] : undefined;
    const certificate = props.certificateArn ? acm.Certificate.fromCertificateArn(this, 'Certificate', props.certificateArn) : undefined;
    if (domainNames && !certificate) throw new Error('domainName needs certificateArn (an ACM certificate in us-east-1)');

    const cdn = new cloudfront.Distribution(this, 'Cdn', {
      comment: 'Acute Insight',
      defaultRootObject: 'index.html',
      domainNames,
      certificate,
      ...(certificate ? { minimumProtocolVersion: cloudfront.SecurityPolicyProtocol.TLS_V1_2_2021 } : {}),
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(siteBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        responseHeadersPolicy: securityHeaders,
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
      },
      additionalBehaviors: { '/api/*': apiBehavior, '/sitemap.xml': apiBehavior, '/llms.txt': apiBehavior },
    });

    // Site files: hashed assets cached for a year, everything else revalidated on every visit.
    const assets = new s3deploy.BucketDeployment(this, 'DeployAssets', {
      sources: [s3deploy.Source.asset(siteDir, { exclude: ['*', '!assets', '!assets/**'] })],
      destinationBucket: siteBucket,
      prune: false,
      cacheControl: [s3deploy.CacheControl.fromString('public, max-age=31536000, immutable')],
      memoryLimit: 512,
    });
    const pages = new s3deploy.BucketDeployment(this, 'DeployPages', {
      sources: [s3deploy.Source.asset(siteDir, { exclude: ['assets', 'assets/**'] })],
      destinationBucket: siteBucket,
      prune: false,
      cacheControl: [s3deploy.CacheControl.fromString('public, max-age=0, must-revalidate')],
      distribution: cdn,
      distributionPaths: ['/*'],
      memoryLimit: 512,
    });
    pages.node.addDependency(assets); // new pages only after the assets they point at exist

    // ─── Hourly jobs ────────────────────────────────────────────────────────
    for (const c of CRONS) {
      new events.Rule(this, `Cron${c.id}`, {
        description: `Hourly: ${c.path}`,
        schedule: events.Schedule.cron({ minute: c.minute }),
        targets: [new targets.LambdaFunction(api, { event: events.RuleTargetInput.fromObject({ source: 'acute-insight.cron', path: c.path }), retryAttempts: 0 })],
      });
    }

    // ─── Audit, threat detection, alerts ────────────────────────────────────
    new cloudtrail.Trail(this, 'Trail', {
      bucket: auditBucket,
      isMultiRegionTrail: true,
      includeGlobalServiceEvents: true,
      enableFileValidation: true,
    });
    if (props.guardDuty !== false) new guardduty.CfnDetector(this, 'GuardDuty', { enable: true });

    if (props.alertEmail) {
      const topic = new sns.Topic(this, 'Alerts', { displayName: 'Acute Insight alerts' });
      topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
      const alarm = (id: string, metric: cloudwatch.IMetric, threshold: number, what: string) =>
        new cloudwatch.Alarm(this, id, {
          metric,
          threshold,
          evaluationPeriods: 1,
          comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
          treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
          alarmDescription: what,
        }).addAlarmAction(new cwActions.SnsAction(topic));
      alarm('ApiErrors', api.metricErrors({ period: Duration.minutes(5) }), 5, 'API function errors (5+ in 5 minutes)');
      alarm('Api5xx', cdn.metric5xxErrorRate({ period: Duration.minutes(5) }), 5, 'Site 5xx rate at or above 5%');
      alarm('DbCpu', db.metricCPUUtilization({ period: Duration.minutes(15) }), 80, 'Database CPU at or above 80%');
      alarm('DbStorage', new cloudwatch.MathExpression({ expression: '-m / 1073741824', usingMetrics: { m: db.metricFreeStorageSpace() }, period: Duration.minutes(15) }), -2, 'Database free storage under 2 GB');

      new budgets.CfnBudget(this, 'Budget', {
        budget: { budgetName: 'acute-insight-monthly', budgetType: 'COST', timeUnit: 'MONTHLY', budgetLimit: { amount: props.monthlyBudgetUsd ?? 100, unit: 'USD' } },
        notificationsWithSubscribers: [
          { notification: { notificationType: 'ACTUAL', comparisonOperator: 'GREATER_THAN', threshold: 80 }, subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }] },
          { notification: { notificationType: 'FORECASTED', comparisonOperator: 'GREATER_THAN', threshold: 100 }, subscribers: [{ subscriptionType: 'EMAIL', address: props.alertEmail }] },
        ],
      });
    }

    // ─── Outputs ────────────────────────────────────────────────────────────
    new CfnOutput(this, 'SiteUrl', { value: siteUrl ?? `https://${cdn.distributionDomainName}`, description: 'Open this to test' });
    new CfnOutput(this, 'CloudFrontDomain', { value: cdn.distributionDomainName, description: 'Point the domain (CNAME / ALIAS) here at switch-over' });
    new CfnOutput(this, 'OpsFunctionName', { value: ops.functionName, description: 'Invoke for migrate / baseline / run-sql / seed-demo / health' });
    new CfnOutput(this, 'OpsBucketName', { value: opsBucket.bucketName, description: 'Upload a database dump here before run-sql' });
    new CfnOutput(this, 'AppSecretName', { value: appSecret.secretName, description: 'Fill in Stripe, Twilio and other settings here' });
    new CfnOutput(this, 'DatabaseEndpoint', { value: db.dbInstanceEndpointAddress });
  }
}
