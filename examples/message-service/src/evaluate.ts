import { freshState, handleMessage } from './message-service.ts';
import { SCENARIOS } from './reference.ts';
import type { MessageHandler, MessageResult, Observation, RegressionReport, Scenario, ScenarioResult } from './types.ts';

export function compareObservation(id: string, input: string, actual: MessageResult, expected: MessageResult): Observation {
  const mismatches: Observation['mismatches'] = [];
  if (actual.reply !== expected.reply) mismatches.push('reply');
  if (actual.reservation !== expected.reservation) mismatches.push('reservation');
  return { id, input, actual: { ...actual }, expected: { ...expected }, pass: mismatches.length === 0, mismatches };
}

export function runScenario(scenario: Scenario, handler: MessageHandler = handleMessage): ScenarioResult {
  let state = freshState();
  const steps = scenario.steps.map((step, index) => {
    const actual = handler(state, step.message);
    state = { reservation: actual.reservation };
    return compareObservation(`${scenario.id}:${index + 1}`, step.message, actual, step.expected);
  });
  return { id: scenario.id, title: scenario.title, steps, pass: steps.every(step => step.pass) };
}

/** Runs actual service on fresh state for every contract scenario. No state is patched or bypassed. */
export function runRegression(handler: MessageHandler = handleMessage): RegressionReport {
  const checks = SCENARIOS.map(scenario => runScenario(scenario, handler));
  const passedChecks = checks.filter(check => check.pass).length;
  return {
    mode: 'synthetic_fixture',
    passed: passedChecks === checks.length,
    checks,
    passedChecks,
    totalChecks: checks.length,
  };
}
