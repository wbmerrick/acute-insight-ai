/**
 * Seed (or reset) the sales demo practice.
 *
 *   DATABASE_URL=… npm run demo:seed
 *   DATABASE_URL=… npm run demo:seed -- --owner you@example.com   # also make an existing account its owner
 *
 * On AWS, invoke the ops function with { "source": "acute-insight.task", "task": "seed-demo", "arg": "<owner email>" }.
 */
import { seedDemo } from '../src/server/lib/demo-seed';
import { DEMO_PRACTICE_NAME, DEMO_PRACTICE_SLUG } from '../src/server/lib/demo';

async function main() {
  const ownerIdx = process.argv.indexOf('--owner');
  const r = await seedDemo(ownerIdx > -1 ? process.argv[ownerIdx + 1] : undefined);
  console.log(`Demo practice "${DEMO_PRACTICE_NAME}" (id ${r.practiceId}): ${r.patients} patients, ${r.intakes} sample intakes (replaced ${r.replaced}).${r.owner ? ` Owner: ${r.owner}.` : ''}`);
  console.log(`Public demo: /demo/clinic · Demo intake link: /p/${DEMO_PRACTICE_SLUG}`);
  process.exit(0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
