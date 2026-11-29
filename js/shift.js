// 근무 계산 로직 (화면과 분리 — 나중에 Dart로 옮기기 쉽게)
import { HOLIDAYS } from './holidays.js';

// 8일 주기: 주주휴휴야야휴휴
export const PATTERN = ['D', 'D', 'O', 'O', 'N', 'N', 'O', 'O'];

// A조 위치 기준 각 조의 차이 (회사 전체 고정)
// A 주주휴휴야야휴휴 / B 휴휴주주휴휴야야 / C 휴휴야야휴휴주주 / D 야야휴휴주주휴휴
export const JO_OFFSET = { A: 0, B: 6, C: 2, D: 4 };
export const JOS = ['A', 'B', 'C', 'D'];

// 고정 근무 타입 (커스텀 불가) — 팀 달력·대근 로직의 기준
export const FIXED_TYPES = ['D', 'N', 'O', 'V', 'E', 'H', 'T', 'R'];
// 자리 비움: 근무일에 걸리면 팀에 '대근 필요'
export const ABSENCE = new Set(['V', 'E', 'H', 'T', 'R']);
export const SHIFT_INFO = {
  D: { label: '주간', short: '주', time: '07:00~19:00', hours: 12, nightHours: 0 },
  N: { label: '야간', short: '야', time: '19:00~07:00', hours: 12, nightHours: 8 }, // 22~06시 = 야간수당 8시간
  O: { label: '휴무', short: '휴', time: '', hours: 0, nightHours: 0 },
  V: { label: '휴가', short: '휴가', time: '', hours: 0, nightHours: 0 },
  E: { label: '교육', short: '교육', time: '', hours: 0, nightHours: 0 },
  H: { label: '검진', short: '검진', time: '', hours: 0, nightHours: 0 },
  T: { label: '출장', short: '출장', time: '', hours: 0, nightHours: 0 },
  R: { label: '예비군', short: '예비군', time: '', hours: 0, nightHours: 0 },
};

// 팀별 근무 방식: '4x2' 4조 2교대 | 'weekly2' 격주 2교대(일근 D / 이근 N, 토·일·공휴일 휴무)
export const PATTERN_INFO = {
  '4x2': { name: '4조 2교대', D: { ...SHIFT_INFO.D }, N: { ...SHIFT_INFO.N } },
  weekly2: {
    name: '격주 2교대 (일근·이근)',
    D: { label: '일근', short: '일', time: '07:00~15:30', hours: 8.5, nightHours: 0 },
    N: { label: '이근', short: '이', time: '15:30~01:00', hours: 9.5, nightHours: 3 }, // 22~01시 = 야간수당 3시간
  },
};
/** 로그인한 팀의 근무 방식에 맞춰 근무 이름·시간을 바꿈 */
export function applyPattern(pattern) {
  const info = PATTERN_INFO[pattern] || PATTERN_INFO['4x2'];
  Object.assign(SHIFT_INFO.D, info.D);
  Object.assign(SHIFT_INFO.N, info.N);
}

// A조가 사이클 몇째 날인지 고를 때 쓰는 이름
export const POS_LABELS = [
  '주간 1일차', '주간 2일차', '휴무 1일차 (주간 후)', '휴무 2일차 (주간 후)',
  '야간 1일차', '야간 2일차', '휴무 1일차 (야간 후)', '휴무 2일차 (야간 후)',
];

const pad = (n) => String(n).padStart(2, '0');

/** 로컬 날짜 → 'YYYY-MM-DD' */
export function toISO(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** 'YYYY-MM-DD' → 로컬 Date (자정) */
export function fromISO(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso, n) {
  const d = fromISO(iso);
  d.setDate(d.getDate() + n);
  return toISO(d);
}

/** 두 날짜 사이 일수 (b - a). 서머타임 영향 없게 UTC로 계산 */
export function daysBetween(aIso, bIso) {
  const [ay, am, ad] = aIso.split('-').map(Number);
  const [by, bm, bd] = bIso.split('-').map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

const mod = (n, m) => ((n % m) + m) % m;

/** 기본 근무 (패턴만으로 계산) */
/** 대수리 등 '4개조 전원 일시 주간' 기간 (팀 일정에서 지정) */
export function dayPeriodOn(team, iso) {
  return (team?.day_periods || []).find((p) => p.start_date <= iso && iso <= p.end_date) || null;
}
/** 격주 2교대: 기준일이 속한 주에 A조가 a_pos=0 이면 일근(D), 1 이면 이근(N). B조는 반대. 주말·공휴일 무시한 값 */
export function weekParity(team, jo, iso) {
  const monday = (d) => addDays(d, -((fromISO(d).getDay() + 6) % 7));
  const k = daysBetween(monday(team.anchor_date), monday(iso)) / 7 + team.a_pos + (jo === 'B' || jo === 'D' ? 1 : 0);
  return mod(k, 2) === 0 ? 'D' : 'N';
}
/** 원래 근무 순서 (일시 주간 반영 전) */
export function patternShift(team, jo, iso) {
  if (team.pattern === 'weekly2') {
    const dow = fromISO(iso).getDay();
    return dow === 0 || dow === 6 || HOLIDAYS[iso] ? 'O' : weekParity(team, jo, iso);
  }
  return PATTERN[mod(team.a_pos + JO_OFFSET[jo] + daysBetween(team.anchor_date, iso), 8)];
}
/** 일시 주간 기간에는 순서는 그대로, 야간만 주간으로 (휴무는 그대로) */
export function baseShift(team, jo, iso) {
  const s = patternShift(team, jo, iso);
  return s === 'N' && jo && dayPeriodOn(team, iso) ? 'D' : s;
}

/** 근무일 기준 '오늘' — 07시 전이면 전날 근무(야간 중)로 본다 */
export function workDateNow(now = new Date()) {
  const d = new Date(now.getTime() - 7 * 3600 * 1000);
  return toISO(d);
}

/** 월 달력 칸 (앞뒤 빈칸 포함, 일요일 시작) */
export function monthGrid(year, month /* 0-11 */) {
  const first = new Date(year, month, 1);
  const days = new Date(year, month + 1, 0).getDate();
  const cells = [];
  // 첫 주·마지막 주의 앞뒤 달 날짜도 채움 (화면에서 연하게)
  for (let i = first.getDay(); i > 0; i--) cells.push(toISO(new Date(year, month, 1 - i)));
  for (let d = 1; d <= days; d++) cells.push(toISO(new Date(year, month, d)));
  for (let d = 1; cells.length % 7; d++) cells.push(toISO(new Date(year, month + 1, d)));
  return cells;
}
/** 달력에 보이는 첫날·마지막날 (앞뒤 달 포함) */
export function gridRange(year, month) {
  const g = monthGrid(year, month);
  return { first: g[0], last: g[g.length - 1] };
}

export function monthRange(year, month) {
  return {
    start: toISO(new Date(year, month, 1)),
    end: toISO(new Date(year, month + 1, 0)),
  };
}

/**
 * 실제 근무 = 변경 기록이 있으면 그것, 없으면 기본 패턴
 * override: { shift, is_cover } | undefined
 */
export function effectiveShift(team, jo, iso, override) {
  if (override) return { shift: override.shift, isCover: !!override.is_cover, changed: true };
  if (!jo) return { shift: null, isCover: false, changed: false };
  return { shift: baseShift(team, jo, iso), isCover: false, changed: false };
}

/**
 * 그 날짜의 조 (인사이동 이력)
 * history: [{ jo, effective_from }] 시작일 오름차순. 첫 이력보다 이전 날짜면 첫 조.
 */
export function joOn(history, iso) {
  if (!history || !history.length) return null;
  let jo = history[0].jo;
  for (const h of history) { if (h.effective_from <= iso) jo = h.jo; else break; }
  return jo;
}

/**
 * 기간 통계 (참고용) — joAt(iso): 그날의 조
 * overridesByDate: { 'YYYY-MM-DD': {shift, is_cover} }
 */
export function periodStats(team, joAt, startIso, endIso, overridesByDate) {
  const s = { workHours: 0, workDays: 0, day: 0, night: 0, nightHours: 0, cover: 0, coverHours: 0, vacation: 0,
    abs: { V: 0, E: 0, H: 0, T: 0, R: 0 } };
  const n = daysBetween(startIso, endIso);
  for (let i = 0; i <= n; i++) {
    const iso = addDays(startIso, i);
    const jo = joAt(iso);
    const { shift, isCover } = effectiveShift(team, jo, iso, overridesByDate[iso]);
    if (!shift) continue;
    const info = SHIFT_INFO[shift];
    if (shift === 'D' || shift === 'N') {
      s.workDays++;
      s.workHours += info.hours;
      s.nightHours += info.nightHours;
      if (shift === 'D') s.day++; else s.night++;
      if (isCover || (jo && baseShift(team, jo, iso) === 'O')) { s.cover++; s.coverHours += info.hours; }
    } else if (ABSENCE.has(shift)) {
      s.abs[shift]++;
      if (shift === 'V') s.vacation++;
    }
  }
  return s;
}

/**
 * 커스텀 '자동' 타입: 근무일이면 그 근무, 쉬는 날이면 앞뒤로 붙은 본근무(주/야)
 * 주주휴휴야야휴휴 → 휴1=주, 휴2=야, 휴3=야, 휴4=주
 */
export function autoShift(team, jo, iso) {
  const cur = baseShift(team, jo, iso);
  if (cur === 'D' || cur === 'N') return cur;
  const prv = baseShift(team, jo, addDays(iso, -1));
  if (prv === 'D' || prv === 'N') return prv;
  const nxt = baseShift(team, jo, addDays(iso, 1));
  if (nxt === 'D' || nxt === 'N') return nxt;
  return 'D';
}

/** 그날 4개 조 중 주간/야간 조 */
export function josOnDuty(team, iso) {
  const out = { D: [], N: [] };
  for (const jo of JOS) {
    const sh = baseShift(team, jo, iso);
    if (sh === 'D' || sh === 'N') out[sh].push(jo);
  }
  return out;
}

const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
export function formatDay(iso) {
  const d = fromISO(iso);
  return `${d.getMonth() + 1}/${d.getDate()} (${WEEK[d.getDay()]})`;
}
