import assert from 'node:assert/strict';
import { cp, mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { assertPortsClosed, loadJson } from './local-product.mjs';
import { WindowsBrowser } from './windows-browser.mjs';

export function policyCases(ctx) {
  const stack = ctx.policyStack;
  const seeded = 'policy-services';
  const skip = 'required-skipped';
  const sourcePath = join(stack.evidence, 'ev-checkout-pass.json');
  let afterRecovery, newPass;

  async function observe(id, fields, sourceChanges = {}) {
    const event = { ...ctx.demo.rerunEvents[0], eventId: 'event-' + id, evidenceId: 'ev-' + id, ...fields };
    const template = await loadJson(sourcePath);
    const { eventId, evidenceId, ...observation } = event;
    const source = { ...template, ...observation, id: evidenceId, message: '독립 검증용 합성 검사 결과', ...sourceChanges };
    await writeFile(join(stack.evidence, source.id + '.json'), JSON.stringify(source), { flag: 'wx' });
    const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', body: event, status: 201 });
    assert.deepEqual(receipt, { schemaVersion: 1, eventId, result: 'accepted' });
    return event;
  }

  async function hold(id, status, reason, attempt, evidenceId) {
    const board = await stack.board();
    const row = board.checks.find(check => check.checkId === 'checkout-flow');
    const result = { id, review: board.reviewState, status: row.status, reason: row.reason, attempt: row.attempt,
      evidenceId: row.evidenceId, history: board.history.length };
    ctx.holds.push(result);
    assert.equal(board.reviewState, 'on_hold');
    assert.equal(row.required, true);
    assert.deepEqual([row.status, row.reason, row.attempt, row.evidenceId], [status, reason, attempt, evidenceId]);
    assert.equal(row.sourceUrl, evidenceId ? '/api/evidence/' + evidenceId : null);
    return result;
  }

  async function expectHeldEvent(id, fields, sourceChanges, expected) {
    await observe(id, fields, sourceChanges);
    return hold(id, ...expected);
  }

  return [
    [seeded, [], async () => {
      // 이전 SHA만 남는 필수 검사를 만들기 위해 이 DB의 합성 시드에서 현재 결제 이벤트 한 건만 뺀다.
      stack.backendSource = join(ctx.scratch, 'policy-source');
      const examples = join(stack.backendSource, 'contracts/examples');
      await mkdir(examples, { recursive: true });
      await cp(join(ctx.source, 'backend'), join(stack.backendSource, 'backend'), { recursive: true });
      await cp(join(ctx.source, 'contracts/v1.schema.json'), join(stack.backendSource, 'contracts/v1.schema.json'));
      const seed = { ...ctx.demo, initialEvents: ctx.demo.initialEvents.filter(event =>
        event.checkId !== 'checkout-flow' || event.headSha !== ctx.demo.pr.headSha) };
      await writeFile(join(examples, 'demo.json'), JSON.stringify(seed));
      return stack.startServices();
    }],
    ['previous-sha-only', [seeded], async () => {
      const board = await stack.board();
      const checkout = board.history.filter(event => event.checkId === 'checkout-flow');
      assert.equal(checkout.length, 1);
      assert.notEqual(checkout[0].headSha, board.pr.headSha);
      assert.equal(checkout[0].status, 'passed');
      assert.equal(board.checks.find(row => row.checkId === 'unit-tests').status, 'passed');
      return hold('previous-sha-only', 'not_run', 'missing_event', null, null);
    }],
    ['policy-rerun', [seeded], async () => {
      afterRecovery = await stack.request('/api/demo/prs/42/rerun', 'Board', { method: 'POST' });
      assert.equal(afterRecovery.reviewState, 'reviewable');
      return { review: afterRecovery.reviewState, history: afterRecovery.history.length };
    }],
    ['missing-original', ['policy-rerun'], async () => {
      await rename(sourcePath, sourcePath + '.saved');
      try {
        const result = await hold('missing-original', 'unknown', 'evidence_missing', 2, null);
        await stack.request('/api/evidence/ev-checkout-pass', 'Error', { status: 404 });
        assert.deepEqual((await stack.board()).history, afterRecovery.history);
        assert.ok(!(await stack.handoff()).evidence.some(source => source.id === 'ev-checkout-pass'));
        return result;
      } finally { await rename(sourcePath + '.saved', sourcePath); }
    }],
    ['original-restored', ['policy-rerun'], async () => {
      assert.deepEqual(await stack.board(), afterRecovery);
      const source = await stack.request('/api/evidence/ev-checkout-pass', 'Evidence');
      assert.deepEqual(source, await loadJson(sourcePath));
      return { restoredId: source.id, history: afterRecovery.history.length, review: afterRecovery.reviewState };
    }],
    [skip, [seeded], () => expectHeldEvent(skip, { attempt: 4, sequence: 3, status: 'skipped' }, { executed: false },
      ['skipped', 'observed', 4, 'ev-required-skipped'])],
    ['ui-required-skipped', [skip], async () => {
      ctx.policyBrowser = new WindowsBrowser(stack);
      await ctx.policyBrowser.open();
      const page = ctx.policyBrowser.page;
      await page.send('Page.navigate', { url: stack.origin.frontend + '/?pr=42' });
      await page.waitFor(() => document.querySelector('a[data-evidence-id="ev-required-skipped"]'));
      const text = await page.evaluate(() => document.querySelector('a[data-evidence-id="ev-required-skipped"]').closest('tr').innerText);
      assert.ok(text.includes('필수') && text.includes('건너뜀'));
      assert.equal(await page.evaluate(() => document.querySelector('#review-state').innerText), '검토 보류');
      await page.capture(join(ctx.output, 'windows-required-skip.png'));
      return { check: 'checkout-flow', attempt: 4, status: '건너뜀', review: '검토 보류' };
    }],
    ...[
      ['late-lower-attempt', { attempt: 3, sequence: 99 }],
      ['late-lower-sequence', { attempt: 4, sequence: 2 }],
      ['late-previous-sha', { attempt: 99, sequence: 1, headSha: ctx.demo.initialEvents.find(e => e.headSha !== ctx.demo.pr.headSha).headSha }],
    ].map(([id, position]) => [id, [skip], () => expectHeldEvent(id,
      { ...position, observedAt: '2026-01-13T18:00:00Z' }, {}, ['skipped', 'observed', 4, 'ev-required-skipped'])]),
    ['required-not-run', [seeded], () => expectHeldEvent('required-not-run', { attempt: 5, status: 'not_run' },
      { executed: false }, ['not_run', 'observed', 5, 'ev-required-not-run'])],
    ['pass-without-execution', [seeded], () => expectHeldEvent('pass-without-execution', { attempt: 6 },
      { executed: false }, ['unknown', 'not_executed', 6, 'ev-pass-without-execution'])],
    ['workflow-success-only', [seeded], () => expectHeldEvent('workflow-success-only', { attempt: 7 },
      { kind: 'workflow_result' }, ['unknown', 'not_check_result', 7, null])],
    ['new-individual-pass', [seeded], async () => {
      newPass = await observe('verified-pass', { attempt: 8 });
      afterRecovery = await stack.board();
      assert.equal(afterRecovery.reviewState, 'reviewable');
      assert.equal(afterRecovery.checks.find(row => row.checkId === 'checkout-flow').evidenceId, newPass.evidenceId);
      assert.equal(afterRecovery.checks.find(row => row.checkId === 'report-format').status, 'failed');
      return { review: afterRecovery.reviewState, acceptedId: newPass.eventId };
    }],
    ['redelivery-twice', ['new-individual-pass'], async () => {
      for (let i = 0; i < 2; i++) {
        const receipt = await stack.request('/api/events', 'EventReceipt', { method: 'POST', body: newPass });
        assert.deepEqual(receipt, { schemaVersion: 1, eventId: newPass.eventId, result: 'duplicate' });
      }
      await stack.request('/api/events', 'Error', { method: 'POST', body: { ...newPass, status: 'failed' }, status: 409 });
      const final = await stack.board();
      assert.deepEqual(final, afterRecovery);
      assert.equal(final.history.filter(event => event.eventId === newPass.eventId).length, 1);
      return { deliveries: 3, accepted: 1, duplicates: 2, extraHistoryEntries: 0, conflictStatus: 409 };
    }],
    ['backend-restart', ['new-individual-pass'], async () => {
      await stack.stop('backend');
      await assertPortsClosed({ backend: stack.ports.backend });
      await stack.request('/api/prs/42', 'Error', { status: 502 });
      const pid = await stack.start('backend');
      assert.deepEqual(await stack.board(), afterRecovery);
      return { proxyWhileStopped: 502, newBackendPid: pid, restoredEvents: afterRecovery.history.length };
    }],
  ];
}
