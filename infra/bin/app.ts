#!/usr/bin/env node
/**
 * cdk deploy entry. Settings come from cdk.json "context" or -c key=value on the command line:
 *   domainName, certificateArn, natGateway, multiAz, emailFrom,
 *   bedrockChatModel, bedrockSummaryModel, alertEmail, monthlyBudgetUsd, guardDuty
 */
import { App } from 'aws-cdk-lib';
import { AcuteInsightStack } from '../lib/acute-insight-stack.js';

const app = new App();
const ctx = (k: string): string | undefined => {
  const v = app.node.tryGetContext(k);
  return v === undefined || v === null || v === '' ? undefined : String(v);
};
const flag = (k: string, dflt: boolean) => (ctx(k) === undefined ? dflt : ctx(k) === 'true');

new AcuteInsightStack(app, 'AcuteInsight', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'us-east-2' },
  description: 'Acute Insight AI — HIPAA workload (see AWS.md)',
  domainName: ctx('domainName'),
  certificateArn: ctx('certificateArn'),
  natGateway: flag('natGateway', false),
  multiAz: flag('multiAz', false),
  emailFrom: ctx('emailFrom'),
  bedrockChatModel: ctx('bedrockChatModel'),
  bedrockSummaryModel: ctx('bedrockSummaryModel'),
  alertEmail: ctx('alertEmail'),
  gitSha: ctx('gitSha'),
  monthlyBudgetUsd: ctx('monthlyBudgetUsd') ? Number(ctx('monthlyBudgetUsd')) : undefined,
  guardDuty: flag('guardDuty', true),
  tags: { app: 'acute-insight', data: 'phi' },
});
