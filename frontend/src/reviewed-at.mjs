export function isReviewedAt(value) {
  if (typeof value !== 'string') return false;
  const match = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.\d{1,6})?Z$/.exec(value);
  if (!match) return false;
  // Date가 정규화하는 2월 30일·24시도 계약 범위에서 제외한다.
  const seconds = match[1] + 'Z';
  const date = new Date(seconds);
  return Number.isFinite(date.getTime()) && date.toISOString() === match[1] + '.000Z';
}

export function canonicalReviewedAt(value) {
  if (!isReviewedAt(value) || value.startsWith('0000-')) return null;
  const [seconds, fraction = ''] = value.slice(0, -1).split('.');
  // Date는 밀리초까지만 보존하므로 비교할 때만 소수부를 여섯 자리로 맞춘다.
  return `${seconds}.${fraction.padEnd(6, '0')}Z`;
}
