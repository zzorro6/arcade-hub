import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDriftScore, DRIFT_SCORE, stepDriftScore, type DriftEvent, type DriftSample } from './drift-score.ts';

const DT = 1 / 120;
const SLIDE: DriftSample = { slip: 0.6, speed: 25, forwardSpeed: 25, distance: 100, onRoad: true, impact: 0, damage: 0 };
const STRAIGHT: DriftSample = { slip: 0, speed: 25, forwardSpeed: 25, distance: 100, onRoad: true, impact: 0, damage: 0 };

function run(score: ReturnType<typeof createDriftScore>, sample: DriftSample, seconds: number): DriftEvent[] {
  const events: DriftEvent[] = [];
  for (let i = 0; i < Math.round(seconds / DT); i++) {
    const event = stepDriftScore(score, { ...sample, distance: sample.distance + i * 0.1 }, DT);
    if (event) events.push(event);
  }
  return events;
}

test('a slide scores, raises the multiplier, and banks after the grace period', () => {
  const score = createDriftScore();
  const sliding = run(score, SLIDE, 6);
  assert.deepEqual(sliding[0], { kind: 'start' });
  assert.deepEqual(sliding.filter((e) => e.kind === 'combo').map((e) => e.kind === 'combo' ? e.multiplier : 0), [2, 3]);
  assert.ok(score.current > 500);
  const after = run(score, STRAIGHT, DRIFT_SCORE.graceSeconds + 0.1);
  const bank = after.find((e) => e.kind === 'bank');
  assert.ok(bank && bank.kind === 'bank' && bank.points > 500 && bank.best);
  assert.equal(score.total, bank.points);
  assert.equal(score.active, false);
});

test('linking two slides inside the grace period keeps one run', () => {
  const score = createDriftScore();
  run(score, SLIDE, 1);
  assert.deepEqual(run(score, { ...STRAIGHT, distance: 112 }, DRIFT_SCORE.graceSeconds * 0.5), []);
  assert.equal(run(score, { ...SLIDE, distance: 112 }, 1).some((e) => e.kind === 'start'), false);
  assert.equal(score.total, 0);
});

test('hitting a wall loses the run', () => {
  const score = createDriftScore();
  run(score, SLIDE, 2);
  const event = stepDriftScore(score, { ...SLIDE, impact: 8 }, DT);
  assert.ok(event && event.kind === 'fail' && event.lost > 0);
  assert.equal(score.total, 0);
  assert.equal(score.current, 0);
});

test('sliding on the grass does not score', () => {
  const score = createDriftScore();
  assert.deepEqual(run(score, { ...SLIDE, onRoad: false }, 2), []);
});

test('spinning or driving backwards does not score', () => {
  const score = createDriftScore();
  assert.deepEqual(run(score, { ...SLIDE, forwardSpeed: 2 }, 2), []);
  assert.deepEqual(run(score, { ...SLIDE, forwardSpeed: -12 }, 2), []);
  assert.equal(score.total, 0);
});

test('points resume only after passing the furthest distance reached', () => {
  const score = createDriftScore();
  run(score, SLIDE, 0.5);
  const before = score.current;
  assert.deepEqual(run(score, { ...SLIDE, distance: 90 }, 0.3), []);
  assert.equal(score.current, before);
  assert.deepEqual(run(score, { ...SLIDE, distance: 100 }, 0.3), []);
  assert.equal(score.current, before);
  run(score, { ...SLIDE, distance: 106 }, 0.3);
  assert.ok(score.current > before);
});

test('damage removes a share of banked and active points', () => {
  const score = createDriftScore();
  run(score, SLIDE, 3);
  const before = score.total + score.current;
  stepDriftScore(score, { ...STRAIGHT, damage: 0.4 }, DT);
  assert.equal(Math.round(score.total + score.current), Math.round(before * 0.8));
});
