# Acute Insight on AWS

Everything that touches patient data runs in one AWS account covered by the AWS BAA.
The app code is unchanged in spirit: the same Express API and React site, packaged for Lambda + CloudFront,
with Claude through Amazon Bedrock and email through Amazon SES. Vercel keeps working until DNS moves.

```
Browser ─► CloudFront ─┬─► S3 (React site)
                       └─► /api/* ─► API Gateway ─► Lambda "api" ─► RDS PostgreSQL (private)
                                                       │            Bedrock (Claude), SES (email)
EventBridge (hourly jobs) ────────────────────────────►┘
Lambda "ops" — migrations, restore, demo seed; invoked only by GitHub Actions / the console, never on the internet
```

Estimated cost at pilot volume: about **$35–65/month** (NAT instance, single database). Claude usage is extra.

## What's in the repo

| Path | What it is |
| --- | --- |
| `infra/` | AWS CDK app: the whole environment as code (`cd infra && npm test` checks its security properties) |
| `infra/bootstrap/github-deploy-role.yaml` | One-time template that lets GitHub deploy without stored AWS keys |
| `src/server/lambda-entry.ts` | Lambda handler: HTTP, hourly jobs, admin tasks |
| `src/server/lib/bedrock.ts` | Claude through Bedrock (on when `AI_PROVIDER=bedrock`) |
| `.github/workflows/deploy-aws.yml` | Actions → **Deploy to AWS** (manual) |
| `.github/workflows/restore-aws.yml` | Actions → **Restore Supabase data to AWS** (one time) |

## Setup — Will's steps, in order

**1. AWS account** (15 min)
- Create the account at aws.amazon.com with a business email. Turn on MFA for the root login right away.
- Region for everything: **US East (Ohio), us-east-2**.

**2. Sign the BAA** (2 min) — AWS console → **AWS Artifact** → Agreements → Account agreements →
**AWS Business Associate Addendum** → Accept. Do this before any real patient data is loaded.

**3. Turn on Claude in Bedrock** (5 min) — Bedrock console (us-east-2) → Model access → request
Anthropic **Claude Haiku** and **Claude Sonnet** (Anthropic asks a short use-case form). Then under
Cross-region inference, copy the two inference-profile IDs.

**4. Let GitHub deploy** (10 min)
- Open **CloudShell** (the `>_` icon in the console) and run, with your 12-digit account id:
  `npx aws-cdk@2 bootstrap aws://ACCOUNT_ID/us-east-2`
- CloudFormation → Create stack → Upload `infra/bootstrap/github-deploy-role.yaml` → name it
  `acute-insight-github` → create. Copy the **DeployRoleArn** output.
- GitHub → repo Settings → Secrets and variables → Actions → **Variables**:

| Variable | Value |
| --- | --- |
| `AWS_DEPLOY_ROLE_ARN` | the DeployRoleArn from above (required) |
| `AWS_ALERT_EMAIL` | where budget and error alerts go |
| `AWS_BEDROCK_CHAT_MODEL` | the Haiku inference-profile id |
| `AWS_BEDROCK_SUMMARY_MODEL` | the Sonnet inference-profile id |

**5. First deploy** — GitHub → Actions → **Deploy to AWS** → Run workflow → task **migrate**.
About 20 minutes the first time (the database takes longest). The run's summary shows the staging address.
Confirm the alert-subscription email AWS sends you. Don't sign up or seed the demo yet: the restore
(step 7) only loads into an empty database.

**6. Settings** — Secrets Manager → `acute-insight/app` → Retrieve → Edit. Fill in the empty values
(Stripe, Twilio, Google sign-in) with the same values Vercel has; any other Vercel environment variable
can be added here as a new key.
- **Replace the generated `BETTER_AUTH_SECRET` with the one from Vercel.** It encrypts each clinician's
  two-step-verification secret and backup codes; with a different value, restored accounts can't
  complete two-step sign-in. Do this before step 7.
- New settings apply as the function restarts (within the hour); to apply now, Lambda → the `Api`
  function → Configuration → Environment variables → Edit → Save.

**7. Move the data — on switch-over day** (after the Supabase invoices are paid). The copy is a snapshot:
anything the old site accepts after it is not carried over, so the old site must take no new data from
the restore until DNS moves. Today it is down, which already guarantees that; if it is running again by
then, pause it first (Vercel → project → Settings → Pause).
- Supabase → project → Connect → copy the **Session pooler** connection string with your password →
  GitHub → Secrets → **Actions secret** `SUPABASE_DATABASE_URL`.
- Actions → **Restore Supabase data to AWS** → type `RESTORE`. It builds the schema, loads the data in one
  transaction, and fails unless every table's row count matches.

**8. Test on the staging address** — sign in with an existing account (two-step verification should work),
then patient intake, provider inbox, `/practice`, `/demo/clinic`. To load the sales demo: Deploy to AWS
with task **seed-demo** (task_arg: your email to own it).

**9. Email** — set variable `AWS_EMAIL_FROM` (e.g. `no-reply@acuteinsight.ai`), deploy, then in the SES
console add the three DKIM CNAME records it shows to GoDaddy DNS, and request production access
(new SES accounts can only send to verified addresses).

**10. Switch over** — the same day as step 7, so the old site is never taking data the new one doesn't have.
- Certificate Manager, region **us-east-1** (CloudFront requires it) → Request → `acuteinsight.ai` and
  `www.acuteinsight.ai` → DNS validation → add the two CNAMEs at GoDaddy → wait for "Issued".
- Variables `AWS_DOMAIN_NAME=acuteinsight.ai` and `AWS_CERTIFICATE_ARN=<that certificate>` → deploy.
- DNS: GoDaddy cannot point the bare domain at CloudFront, so move DNS to **Route 53** (~$0.50/month):
  create a hosted zone for acuteinsight.ai, recreate the records, add ALIAS records for `acuteinsight.ai`
  and `www` → the CloudFront domain from the deploy summary, then change the nameservers at GoDaddy.
- Stripe and Twilio webhooks keep the same `https://acuteinsight.ai/...` addresses — nothing to change.
- Leave the old site paused. Watch the uptime check for 48 hours. After 30 quiet days, delete the Supabase project and the Vercel project.

## Admin tasks (ops function)

Run from Actions → Deploy to AWS (task input), or Lambda console → `Ops` → Test with
`{"source":"acute-insight.task","task":"<name>","arg":"<optional>"}`.

| Task | Does |
| --- | --- |
| `health` | Connects to the database and returns the time |
| `migrate` | Applies new migrations, then the roles + row-level-security script, and sets the app role's password |
| `baseline` | Marks migrations up to `arg` (a tag) as already applied — only for a database restored with its schema |
| `run-sql` | Loads a data-only dump from the ops bucket (`arg` = S3 key); refuses if accounts already exist |
| `counts` | Row count per table |
| `seed-demo` | Creates/refreshes the demo clinic; `arg` = an account email to make its owner |

## How it is locked down

- Database: private subnets only, encrypted, 14-day backups, deletion protection; only the functions can reach it.
- Two functions, least privilege: `api` logs in as the restricted `acute_app` role and cannot read the owner password; `ops` holds the owner password and has no web address.
- Every `/api` request must carry a secret header that only CloudFront adds — calling the API Gateway address directly is refused.
- CloudTrail audit trail (multi-region, validated, kept 6 years), GuardDuty threat detection, budget + error alarms.
- Same security headers as `vercel.json` (CSP, HSTS, frame-deny), set by CloudFront.

## Differences from Vercel to know about

- **Ace's replies arrive whole, not word by word.** API Gateway buffers responses, so the typing effect is lost; the content is the same. Lambda response streaming can bring it back later.
- **Cold starts:** the first request after a quiet spell takes 1–2 s longer.
- `npm run build:api` (Vercel bundle) and `npm run build:lambda` (AWS bundle) both stay; CI checks both paths.
