import { runRegression } from './evaluate.ts';

const report = runRegression();
if (process.argv.includes('--json')) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log('SYNTHETIC FIXTURE · actual service vs independent expected outcomes');
  for (const check of report.checks) {
    console.log(`\n${check.pass ? 'PASS' : 'FAIL'}  ${check.title}`);
    for (const step of check.steps) {
      console.log(`  ${step.pass ? '✓' : '✗'} ${step.input}`);
      console.log(`    actual:   ${step.actual.reply} [reservation=${step.actual.reservation ?? 'none'}]`);
      if (!step.pass) console.log(`    expected: ${step.expected.reply} [reservation=${step.expected.reservation ?? 'none'}]`);
    }
  }
  console.log(`\n${report.passedChecks}/${report.totalChecks} scenario checks passed.`);
}
if (process.argv.includes('--assert') && !report.passed) process.exitCode = 1;
