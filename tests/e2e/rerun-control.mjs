import assert from 'node:assert/strict';

export async function submitDemoRerun(page, { keyboard = false } = {}) {
  if (keyboard) await page.tabTo('#rerun');
  // 완료 문구가 지난 요청과 같아도 현재 요청이 끝난 뒤에만 보드를 읽는다.
  await page.evaluate(() => {
    const button = document.querySelector('#rerun');
    window.rerunFinished = false;
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.oldValue === 'true') && !button.hasAttribute('aria-disabled')) {
        window.rerunFinished = true;
        observer.disconnect();
      }
    });
    observer.observe(button, { attributes: true, attributeFilter: ['aria-disabled'], attributeOldValue: true });
  });
  if (keyboard) {
    for (const type of ['keyDown', 'keyUp']) {
      await page.send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32 });
    }
  } else {
    await page.click('#rerun');
  }
  await page.waitFor(() => window.rerunFinished);
  const display = await page.evaluate(() => {
    const feedback = document.querySelector('#rerun-feedback');
    return { message: feedback.innerText, role: feedback.getAttribute('role'),
      focused: document.activeElement.id, retry: Boolean(feedback.querySelector('a')) };
  });
  assert.ok(display.message);
  assert.equal(display.retry, false, display.message);
  return display;
}
