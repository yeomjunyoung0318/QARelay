const positiveDigits = /^[1-9]\d*$/;
const nativeDecimalWidth = Math.ceil(Math.log10(Number.MAX_VALUE));

export class CheckRankFormatError extends Error {}

export function isPositiveRank(value) {
  return typeof value === 'string' ? positiveDigits.test(value) : Number.isSafeInteger(value) && value > 0;
}

export function positiveIntegerText(value, context, { keepNotation = false } = {}) {
  if (typeof value !== 'number') return null;
  const source = context?.source;
  if (!source) return isPositiveRank(value) ? String(value) : null;
  if (positiveDigits.test(source)) return source;

  // 지수·소수 표기는 반올림된 Number 대신 원문의 소수점 위치로 정수인지 확인한다.
  const [coefficient, exponent = '0'] = source.toLowerCase().split('e');
  const [whole, fraction = ''] = coefficient.split('.');
  const digits = whole + fraction;
  const point = whole.length + Number(exponent);
  if (whole.startsWith('-') || point <= 0 || !/[1-9]/.test(digits) || /[1-9]/.test(digits.slice(point))) return null;
  if (Number.isSafeInteger(value)) return String(value);
  if (keepNotation) return source;

  // 십진 정수 토큰에는 길이 제한이 없다. 지수로 생략한 0만 입력 크기와 기본 숫자 폭 이내에서 펼친다.
  const padding = Math.max(0, point - digits.length);
  if (padding > source.length + nativeDecimalWidth) return null;
  const integer = digits.slice(0, point).replace(/^0+/, '');
  return integer + '0'.repeat(padding);
}

export function reviveCheckRank(key, value, context) {
  if (key !== 'attempt' && key !== 'sequence') return value;
  if (key === 'attempt' && value === null) return null;
  const digits = positiveIntegerText(value, context);
  if (digits === null) throw new CheckRankFormatError('검사 시도·순번의 정확한 십진 정수 표기를 확인할 수 없습니다.');
  return Number.isSafeInteger(value) ? value : digits;
}

export function compareRanksDescending(left, right) {
  const a = String(left), b = String(right);
  if (a.length !== b.length) return b.length - a.length;
  if (a === b) return 0;
  return a < b ? 1 : -1;
}
