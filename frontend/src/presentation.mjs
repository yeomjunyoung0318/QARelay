import { evidencePath } from './api.mjs';

export function element(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export const checkStates = new Map([
  ['passed', ['통과', 'success']],
  ['failed', ['실패', 'danger']],
  ['skipped', ['건너뜀', 'secondary']],
  ['not_run', ['미실행', 'secondary']],
  ['environment_blocked', ['환경 차단', 'warning']],
  ['pending', ['진행 중', 'info']],
  ['unknown', ['미확인', 'secondary']],
]);

const reviewStates = new Map([
  ['on_hold', ['검토 보류', 'warning']],
  ['reviewable', ['검토 가능', 'success']],
]);

function badge([label, tone], extra = '') {
  return element('span',
    `badge status-badge bg-${tone}-subtle text-${tone}-emphasis border border-${tone}-subtle ${extra}`,
    label);
}

export function checkBadge(state) {
  return badge(checkStates.get(state) ?? checkStates.get('unknown'));
}

export function reviewBadge(state) {
  return badge(reviewStates.get(state) ?? ['판정 미확인', 'secondary'], 'fs-6');
}

export function evidenceLink(id, sourceUrl) {
  const path = evidencePath(id);
  if (!path || sourceUrl !== path) return element('span', 'text-body-secondary', '원본 없음');
  const anchor = element('a', 'font-monospace small link-offset-2', id);
  anchor.href = path;
  anchor.dataset.evidenceId = id;
  anchor.setAttribute('aria-label', `원본 근거 ${id}`);
  return anchor;
}

export function formatUtc(timestamp) {
  return timestamp.replace('T', ' ').replace(/Z$/, ' UTC');
}

export function commitSha(sha) {
  const value = element('span', 'font-monospace');
  for (const part of sha.match(/.{1,8}/g) ?? []) {
    if (value.hasChildNodes()) value.append(document.createElement('wbr'));
    value.append(part);
  }
  return value;
}

export function viewTitle(text) {
  const title = element('h2', 'h5 fw-semibold mb-0', text);
  title.id = 'view-title';
  return title;
}

export function facts(entries) {
  const list = element('dl', 'row gy-2 mb-0 small');
  for (const [label, content] of entries) {
    list.append(element('dt', 'col-sm-4 text-body-secondary', label),
      element('dd', 'col-sm-8 mb-0', content));
  }
  return list;
}
