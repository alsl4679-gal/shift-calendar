import { createClient } from '../vendor/supabase.js';
import { SUPABASE_URL, SUPABASE_KEY, LOGIN_DOMAIN, COMPANY_ANCHOR, DEFAULT_FACTORY } from './config.js';
import * as S from './shift.js';
import { HOLIDAYS } from './holidays.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
});

const $app = document.getElementById('app');
const $sheet = document.getElementById('sheet-root');
const $toast = document.getElementById('toast-root');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayISO = () => S.toISO(new Date());
const nowYM = () => { const d = new Date(); return { y: d.getFullYear(), m: d.getMonth() }; };
const BANS = ['가열', '압연·냉각', '시험'];
const VAC_TYPES = ['연차', '병가', '경조', '공가', '기타'];
const MEMO_COLORS = ['#40a35a', '#228be6', '#7950f2', '#e64980', '#e03131', '#f76707', '#fab005', '#495057'];

const state = {
  user: null, me: null, team: null, isOperator: false, family: false, events: [], members: [], memberMap: new Map(), joHist: new Map(), customTypes: new Map(),
  tab: 'mine', ym: nowYM(),
  infoYm: (() => { try { return localStorage.getItem('statMode') === 'pay' ? payYM() : nowYM(); } catch { return nowYM(); } })(),
  overrides: new Map(), requests: [], upcoming: [], volunteers: new Map(), notes: new Map(), nearReqs: [],
  polls: [], pollVotes: new Map(), coverCounts: new Map(), myAssigned: [],
  yearOverrides: null, channel: null, openSheet: null, installPrompt: null,
};

const okey = (uid, iso) => `${uid}|${iso}`;
const memberName = (uid) => state.memberMap.get(uid)?.display_name ?? '(나간 사람)';
const isAdmin = () => state.me?.role === 'admin';
/** 파트장: 모든 조 승인·조 변경 (운영자가 지정) */
const isPart = () => !!state.me?.is_part;
const isSuper = () => state.isOperator || isPart();
const joAt = (uid, iso) => S.joOn(state.joHist.get(uid), iso);
const curJo = (member) => (member ? joAt(member.user_id, todayISO()) : null);
const joLabel = (jo) => (jo ? `${jo}조` : '조 미설정');
const activeMembers = () => state.members.filter((m) => m.status !== 'pending');
/** 교대 근무자 (파트장 제외) — 근무 현황·대근 집계용 */
const shiftMembers = () => activeMembers().filter((m) => !m.is_part);
const pendingMembers = () => state.members.filter((m) => m.status === 'pending');
/** 주임은 자기 조만, 파트장·운영자는 전체 */
const memberJo = (mm) => curJo(mm) ?? mm.jo ?? null;
const myPendingList = () => (isAdmin() || isSuper() ? pendingMembers().filter((mm) => canManageMember(mm)) : []);
const canManageMember = (mm) => isSuper() || (isAdmin() && !mm.is_part && !!curJo(state.me) && memberJo(mm) === curJo(state.me));
/** 칸 머리: 날짜(왼쪽) + 공휴일 이름(오른쪽) */
function cellHead(iso, dow, extra = '') {
  const h = HOLIDAYS[iso];
  return `<span class="cell-head"><span class="dnum ${h || dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}">${+iso.slice(8)}</span>${
    h ? `<span class="hname">${h}</span>` : ''}${extra}</span>`;
}
const installDismissed = () => { try { return localStorage.getItem('installDismissed') === '1'; } catch { return false; } };
const holidayTag = (iso) => (HOLIDAYS[iso] ? ` <span class="holiday-tag">${HOLIDAYS[iso]}</span>` : '');
/** 일시 주간 선택: 'apply' | 'keep' | undefined(미결정) */
const periodChoice = (uid, eid) => state.periodChoices?.get(`${uid}:${eid}`);
const teamCache = new Map();
/** 사람별로 볼 팀 설정: 그 사람이 '반영'한 일시 주간 기간만 포함 (결정 전·그대로 = 원래 근무) */
function teamFor(uid) {
  if (!state.team) return state.team;
  if (!teamCache.has(uid)) {
    teamCache.set(uid, { ...state.team, day_periods: (state.team.day_periods || []).filter((p) => periodChoice(uid, p.id) === 'apply') });
  }
  return teamCache.get(uid);
}
function shiftOf(member, iso) {
  const jo = joAt(member.user_id, iso);
  const ov = state.overrides.get(okey(member.user_id, iso));
  const s = S.effectiveShift(teamFor(member.user_id), jo, iso, ov);
  // 대근 = 확정된 대근 + 원래 쉬는 날 근무 (인원부족 대근·직접 입력)
  const extra = s.isCover || (!!ov && !!jo && (s.shift === 'D' || s.shift === 'N') && S.baseShift(teamFor(member.user_id), jo, iso) === 'O');
  return { ...s, jo, extra };
}
/** 조별 정원 (팀 설정, 없으면 인원부족 표시 안 함) */
const crewSize = () => state.team?.crew_size || 0;
/** 그날 주간·야간 실제 인원과 부족 수 (파트장 제외) */
function staffing(iso) {
  const n = crewSize();
  if (!n || S.dayPeriodOn(state.team, iso)) return null;
  const c = { D: 0, N: 0 };
  for (const mem of shiftMembers()) { const k = shiftOf(mem, iso).shift; if (k === 'D' || k === 'N') c[k]++; }
  return { c, D: Math.max(0, n - c.D), N: Math.max(0, n - c.N) };
}

// ---------- 공통 UI ----------
const ICONS = {
  cal: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/></svg>',
  team: '<svg viewBox="0 0 24 24"><circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17" cy="9" r="2.6"/><path d="M15.5 14.2c3 .2 5.5 2.6 5.5 5.8"/></svg>',
  me: '<svg viewBox="0 0 24 24"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/></svg>',
  prev: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  next: '<svg viewBox="0 0 24 24"><path d="M9 5l7 7-7 7"/></svg>',
};

let toastTimer = null;
function toast(msg, action = null, ms = 4000) {
  clearTimeout(toastTimer);
  $toast.innerHTML = `<div class="toast" role="status"><span>${esc(msg)}</span>${
    action ? `<button class="toast-btn">${esc(action.label)}</button>` : ''}</div>`;
  if (action) $toast.querySelector('.toast-btn').onclick = () => { $toast.innerHTML = ''; action.fn(); };
  toastTimer = setTimeout(() => { $toast.innerHTML = ''; }, ms);
}
function toastErr(e) {
  console.error(e);
  toast(translateErr(e?.message || String(e)), null, 5000);
}
function translateErr(m) {
  const map = [
    [/Invalid login credentials/i, '직번 또는 비밀번호가 틀렸습니다'],
    [/User already registered|already been registered/i, '이미 가입된 직번입니다. 로그인해 주세요'],
    [/Password should be at least/i, '비밀번호는 6자 이상이어야 합니다'],
    [/Email not confirmed/i, '이메일 인증이 아직 안 됐습니다. 메일함을 확인해 주세요'],
    [/rate limit|too many/i, '요청이 많습니다. 잠시 후 다시 시도해 주세요'],
    [/Failed to fetch|NetworkError|Load failed/i, '인터넷 연결을 확인해 주세요'],
    [/valid email/i, '이메일 형식을 확인해 주세요'],
  ];
  for (const [re, t] of map) if (re.test(m)) return t;
  return m;
}

function confirmModal(text, okLabel = '확인') {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    wrap.innerHTML = `<div class="modal"><p>${esc(text)}</p><div class="row-btns">
      <button class="btn ghost" data-r="0">취소</button><button class="btn primary" data-r="1">${esc(okLabel)}</button></div></div>`;
    wrap.onclick = (e) => {
      const r = e.target.closest('[data-r]');
      if (r || e.target === wrap) { wrap.remove(); resolve(r?.dataset.r === '1'); }
    };
    document.body.appendChild(wrap);
  });
}

/** 선택 창: 'ok' | 'cancel' | 'later' | null(바깥 눌러 닫음 = 나중에) */
function choiceModal({ title, text, ok, cancel, later = null, note = '' }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'modal-back';
    wrap.innerHTML = `<div class="modal">${title ? `<h4 class="modal-title">${esc(title)}</h4>` : ''}<p>${esc(text)}</p>
      ${note ? `<p class="muted small-note">${esc(note)}</p>` : ''}
      <div class="stack"><button class="btn primary block" data-r="ok">${esc(ok)}</button><button class="btn ghost block" data-r="cancel">${esc(cancel)}</button>
        ${later ? `<button class="link-btn later-btn" data-r="later">${esc(later)}</button>` : ''}</div></div>`;
    wrap.onclick = (e) => {
      const r = e.target.closest('[data-r]');
      if (r || e.target === wrap) { wrap.remove(); resolve(r ? r.dataset.r : null); }
    };
    document.body.appendChild(wrap);
  });
}

function openSheet(html, meta) {
  state.openSheet = meta;
  $sheet.innerHTML = `<div class="sheet-back"></div><div class="sheet" role="dialog"><div class="grab"></div>${html}</div>`;
  $sheet.querySelector('.sheet-back').onclick = closeSheet;
  document.body.classList.add('sheet-open');
  requestAnimationFrame(() => $sheet.classList.add('open'));
  const el = $sheet.querySelector('.sheet');
  bindSheetDrag(el);
  return el;
}
function closeSheet() {
  state.openSheet = null;
  $sheet.classList.remove('open');
  $sheet.innerHTML = '';
  document.body.classList.remove('sheet-open');
}
/** 하단 카드: 내용이 맨 위일 때 아래로 끌어서 닫기 (일반 앱처럼) */
function bindSheetDrag(el) {
  let y0 = null; let dy = 0; let dragging = false; let t0 = 0;
  const back = () => $sheet.querySelector('.sheet-back');
  el.addEventListener('touchstart', (e) => {
    if (e.touches.length !== 1) { y0 = null; return; }
    y0 = e.touches[0].clientY; dy = 0; dragging = false; t0 = Date.now();
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (y0 === null) return;
    const d = e.touches[0].clientY - y0;
    if (!dragging) {
      if (el.scrollTop > 0 || d < 0) { y0 = null; return; } // 위로 밀거나 내용이 스크롤된 상태면 그냥 스크롤
      if (d === 0) return;
      dragging = true;
    }
    e.preventDefault();
    dy = Math.max(0, d);
    el.style.transition = 'none';
    el.style.transform = `translateY(${dy}px)`;
    if (back()) back().style.opacity = String(Math.max(0.15, 1 - dy / 350));
  }, { passive: false });
  const end = () => {
    if (y0 === null) return;
    y0 = null;
    if (!dragging) return;
    dragging = false;
    const speed = dy / Math.max(1, Date.now() - t0); // px/ms
    el.style.transition = '';
    if (dy > 100 || (dy > 30 && speed > 0.4)) {
      el.style.transform = 'translateY(100%)';
      if (back()) back().style.opacity = '0';
      setTimeout(() => { if ($sheet.contains(el)) closeSheet(); }, 180);
    } else {
      el.style.transform = '';
      if (back()) back().style.opacity = '';
    }
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
}

function busy(on) {
  document.body.classList.toggle('busy', on);
}
async function withBusy(fn) {
  busy(true);
  try { return await fn(); } finally { busy(false); }
}

function textOn(hex) {
  const n = parseInt(hex.slice(1), 16);
  const lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.62 ? '#2d2d2d' : '#ffffff';
}
function shiftBadge(shift, isCover = false, extra = '', custom = null) {
  if (custom) return `<span class="badge ${extra}" style="background:${custom.color};color:${textOn(custom.color)}">${esc(custom.name)}</span>`;
  if (!shift) return `<span class="badge s-O ${extra}">-</span>`;
  const info = S.SHIFT_INFO[shift];
  return `<span class="badge s-${shift}${isCover ? ' cover' : ''} ${extra}">${isCover ? '대근' : info.short}</span>`;
}
const baseLabel = (b) => (b === 'AUTO' ? '자동 (앞뒤 근무)' : S.SHIFT_INFO[b].label);
const baseShort = (b) => (b === 'AUTO' ? '자동' : S.SHIFT_INFO[b].short);
/** 메모 줄 + 색 */
function memoItems(note) {
  return (note?.memo || '').split('\n').map((t, i) => ({ t, c: note?.memo_colors?.[i] || MEMO_COLORS[0] })).filter((x) => x.t.trim());
}
/** 내 달력 칸: 첫 메모 띠 (메모 색), 더 있으면 아래에 ⁝ */
function memoBar(note) {
  const items = memoItems(note);
  if (!items.length) return '';
  const c = items[0].c;
  return `<span class="memo-bar" style="background:${c};color:${textOn(c)}"><span class="mtxt">${esc(items[0].t)}</span></span>${
    items.length > 1 ? `<span class="memo-more" style="--mc:${items[1].c}" title="메모 ${items.length}개"><i></i><i></i><i></i></span>` : ''}`;
}
/** 내 달력용: 그날 내 커스텀 타입 (팀 달력에는 쓰지 않음) */
function myCustom(iso) {
  const ov = state.overrides.get(okey(state.user.id, iso));
  return ov?.custom_type_id ? state.customTypes.get(ov.custom_type_id) || null : null;
}
/** 내 정보 집계 기준: 'cal' 달력(1일~말일) | 'pay' 15일 마감(16일~다음 달 15일) */
const statMode = () => { try { return localStorage.getItem('statMode') === 'pay' ? 'pay' : 'cal'; } catch { return 'cal'; } };
/** 15일 마감: 이 날짜가 속한 정산 달 (16일부터는 다음 달) */
function payYM(iso = todayISO()) {
  const d = S.fromISO(iso);
  const dt = new Date(d.getFullYear(), d.getMonth() + (d.getDate() >= 16 ? 1 : 0), 1);
  return { y: dt.getFullYear(), m: dt.getMonth() };
}
const payRange = (y, m) => ({ start: S.toISO(new Date(y, m - 1, 16)), end: S.toISO(new Date(y, m, 15)) });
function monthNav(ym, action, label = null) {
  return `<div class="month-nav">
    <button class="icon-btn" data-action="${action}" data-d="-1" aria-label="이전 달">${ICONS.prev}</button>
    <h2>${label ?? `${ym.y}년 ${ym.m + 1}월`}</h2>
    <button class="icon-btn" data-action="${action}" data-d="1" aria-label="다음 달">${ICONS.next}</button>
    <button class="chip-btn" data-action="${action}" data-d="0">오늘</button>
  </div>`;
}
const WEEK_HEAD = '<div class="week-head">' + ['일', '월', '화', '수', '목', '금', '토']
  .map((d, i) => `<span class="${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${d}</span>`).join('') + '</div>';

// ---------- 시작 ----------
async function boot() {
  registerSW();
  try { navigator.storage?.persist?.(); } catch { /* 지원 안 하면 무시 */ }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); state.installPrompt = e; });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.family) { loadFamily(); return; }
    if (document.visibilityState !== 'visible' || !state.team) return;
    if (!state.channel && state.user) { retryOnline(); return; } // 저장본(오프라인)으로 보던 중이면 다시 연결
    if (state.me?.status === 'pending') afterLogin().catch(() => {});
    else refresh({ team: true, quiet: true });
  });
  sb.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') { clearSnapshots(); syncBadge(null); teardown(); state.user = null; if (getFamilyToken()) renderFamily(); else renderAuth(); }
  });
  try {
    const params = new URLSearchParams(location.search);
    if (params.get('family')) return claimFamily(params.get('family'));
    if (params.get('fv')) { setFamilyToken(params.get('fv')); return renderFamily(); }
    // 저장된 마지막 화면이 있으면 네트워크를 기다리지 않고 바로 보여 줌
    const stored = peekStoredUser();
    let fromSnap = false;
    if (stored && loadSnapshot(stored.id)) {
      state.user = stored;
      fromSnap = true;
      renderApp();
      syncBadge('loading');
    }
    try {
      const { data: { session } } = await sb.auth.getSession();
      if (!session) { syncBadge(null); teardown(); return getFamilyToken() ? renderFamily() : renderAuth(); }
      state.user = session.user;
      if (fromSnap) state.ym = nowYM(); // 받아 올 때는 이번 달로
      await afterLogin();
      syncBadge(null);
    } catch (e) {
      if (fromSnap) { syncBadge('offline', state.snapAt); return; } // 저장본으로 계속 보기
      throw e;
    }
  } catch (e) {
    renderFatal(e);
  }
}

// ---------- 마지막 화면 저장: 켤 때 바로 보여 주고, 뒤에서 새로 받아 바꿈 ----------
const SNAP_VER = 1;
const snapKey = (uid) => `snap:${uid}`;
const ents = (m) => (m ? [...m.entries()] : []);
function saveSnapshot() {
  if (!state.user || !state.team || !state.me) return;
  try {
    localStorage.setItem(snapKey(state.user.id), JSON.stringify({
      v: SNAP_VER, at: Date.now(), uid: state.user.id, ym: state.ym, isOperator: state.isOperator,
      me: state.me, team: state.team, members: state.members, joHist: ents(state.joHist), customTypes: ents(state.customTypes),
      periodChoices: ents(state.periodChoices), overrides: ents(state.overrides), requests: state.requests, upcoming: state.upcoming,
      volunteers: ents(state.volunteers), notes: ents(state.notes), events: state.events, nearReqs: state.nearReqs,
      polls: state.polls, pollVotes: ents(state.pollVotes), coverCounts: ents(state.coverCounts), coverDays: state.coverCounts?.days || [],
      myAssigned: state.myAssigned,
    }));
  } catch { /* 저장 공간 부족 등은 무시 */ }
}
function loadSnapshot(uid) {
  try {
    const s = JSON.parse(localStorage.getItem(snapKey(uid)) || 'null');
    if (!s || s.v !== SNAP_VER || s.uid !== uid || !s.team || !s.me) return false;
    Object.assign(state, {
      ym: s.ym, isOperator: s.isOperator, me: s.me, team: s.team, members: s.members,
      memberMap: new Map(s.members.map((m) => [m.user_id, m])), joHist: new Map(s.joHist), customTypes: new Map(s.customTypes),
      periodChoices: new Map(s.periodChoices), overrides: new Map(s.overrides), requests: s.requests, upcoming: s.upcoming,
      volunteers: new Map(s.volunteers), notes: new Map(s.notes), events: s.events, nearReqs: s.nearReqs,
      polls: s.polls || [], pollVotes: new Map(s.pollVotes), myAssigned: s.myAssigned || [],
    });
    state.coverCounts = new Map(s.coverCounts); state.coverCounts.days = s.coverDays || [];
    teamCache.clear();
    S.applyPattern(state.team?.pattern);
    state.snapAt = s.at;
    return true;
  } catch { return false; }
}
function clearSnapshots() {
  try { Object.keys(localStorage).filter((k) => k.startsWith('snap:') || k.startsWith('famsnap:')).forEach((k) => localStorage.removeItem(k)); } catch { /* 무시 */ }
}
/** 위쪽 작은 상태 표시: 업데이트 중 / 오프라인 */
function syncBadge(mode, at) {
  document.querySelector('.sync-badge')?.remove();
  if (!mode) return;
  const el = document.createElement('div');
  el.className = `sync-badge ${mode}`;
  const t = at ? new Date(at) : null;
  el.textContent = mode === 'loading' ? '업데이트 중…'
    : `오프라인 · ${t ? `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}` : ''} 기준`;
  document.body.appendChild(el);
}
/** 저장된 로그인 정보에서 사용자만 빨리 꺼냄 (네트워크 없이) */
function peekStoredUser() {
  try {
    const k = Object.keys(localStorage).find((x) => /^sb-.*-auth-token$/.test(x));
    return k ? JSON.parse(localStorage.getItem(k))?.user || null : null;
  } catch { return null; }
}

/** 오프라인 저장본으로 보던 중 신호가 돌아오면 다시 받아 옴 */
async function retryOnline() {
  if (state.family || !state.user || state.channel) return;
  syncBadge('loading');
  try {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) return;
    state.user = session.user;
    await afterLogin();
    syncBadge(null);
  } catch { syncBadge('offline', state.snapAt); }
}
window.addEventListener('online', () => retryOnline());

async function afterLogin() {
  // 내 정보 + 운영자 여부를 함께 받고(왕복 1번), 팀 + 이번 달을 함께 받음(왕복 1번)
  const [meR, isOp] = await Promise.all([
    sb.from('members').select('*').eq('user_id', state.user.id).maybeSingle(),
    sb.rpc('is_operator').then((r) => !!r.data, () => false),
  ]);
  if (meR.error) throw meR.error;
  if (!meR.data) return renderOnboarding();
  state.me = meR.data;
  state.isOperator = isOp;
  await loadTeamAndMonth();
  if (!state.me) return renderOnboarding();
  if (state.me.status === 'pending') return renderPending();
  if (!curJo(state.me)) return renderJoSetup();
  subscribe();
  renderApp();
}

function teardown() {
  if (state.channel) { sb.removeChannel(state.channel); state.channel = null; }
  Object.assign(state, { me: null, team: null, members: [], memberMap: new Map(), joHist: new Map(), yearOverrides: null });
  famListHtml = '';
  closeSheet();
}

function renderFatal(e) {
  console.error(e);
  $app.innerHTML = `<div class="center-screen"><h1>불러오지 못했어요</h1>
    <p class="muted">${esc(translateErr(e?.message || String(e)))}</p>
    <button class="btn primary" onclick="location.reload()">다시 시도</button></div>`;
}

// ---------- 데이터 ----------
// 팀/달 데이터는 각각 "가장 마지막에 요청한 것"만 반영 → 겹친 요청(저장 + 실시간, 빠른 넘기기)이 옛 데이터로 덮어쓰지 않음
let teamGen = 0;
let monthGen = 0;
const allOk = (rs) => { for (const r of rs) if (r.error) throw r.error; return rs.map((r) => r.data); };

function fetchTeam(tid) {
  return Promise.all([
    sb.from('teams').select('*').eq('id', tid).maybeSingle(),
    sb.from('members').select('*').eq('team_id', tid).order('display_name'),
    sb.from('member_jo_history').select('user_id,jo,effective_from').eq('team_id', tid).order('effective_from'),
    sb.from('custom_types').select('*').eq('user_id', state.user.id).order('sort').order('created_at'),
    sb.from('team_events').select('id,title,start_date,end_date,updated_at').eq('team_id', tid).eq('all_day_shift', true).order('start_date'),
    sb.from('period_choices').select('user_id,event_id,choice').eq('team_id', tid),
  ]).then(allOk);
}
function applyTeam([team, members, hist, customs, periods, choices]) {
  const joHist = new Map();
  for (const h of hist) {
    if (!joHist.has(h.user_id)) joHist.set(h.user_id, []);
    joHist.get(h.user_id).push(h);
  }
  const memberMap = new Map(members.map((m) => [m.user_id, m]));
  Object.assign(state, {
    periodChoices: new Map(choices.map((c) => [`${c.user_id}:${c.event_id}`, c.choice])),
    customTypes: new Map(customs.map((c) => [c.id, c])),
    joHist, members, memberMap,
    team: team ? { ...team, day_periods: periods } : null,
    me: memberMap.get(state.user.id) || null,
  });
  teamCache.clear();
  S.applyPattern(team?.pattern);
}

const pollsQuery = (tid) => sb.from('polls').select('*, poll_votes(poll_id,user_id,option_idx)').eq('team_id', tid)
  .or(`closed.eq.false,created_at.gte.${S.addDays(todayISO(), -30)}`).order('created_at', { ascending: false }).limit(30);
/** 투표 목록에 묶여 온 투표 결과를 따로 떼어 냄 */
function splitPolls(rows) {
  const votes = new Map();
  const polls = (rows || []).map(({ poll_votes: pv, ...p }) => { if (pv?.length) votes.set(p.id, pv); return p; });
  return { polls, votes };
}

/** 보이는 달에 필요한 것을 한 번에(왕복 1번) 받음 */
async function fetchMonth(tid) {
  const { y, m } = state.ym;
  const { first, last } = S.gridRange(y, m);
  const from = S.addDays(first, -1);
  const to = S.addDays(last, 1);
  const wd = S.workDateNow();
  const wd1 = S.addDays(wd, 1);
  const per = coverPeriod(todayISO());
  // 오늘·내일이 보이는 범위 안이면(대부분) 따로 받지 않고 달 데이터에서 골라 씀
  const nearIn = wd >= from && wd1 <= to;
  const skip = Promise.resolve({ data: null });
  const [ov, mine, rq, nt, up, ev, near, asg, polls, cc] = allOk(await Promise.all([
    sb.from('day_overrides').select('*').eq('team_id', tid).gte('work_date', from).lte('work_date', to),
    nearIn ? skip : sb.from('day_overrides').select('*').eq('user_id', state.user.id).gte('work_date', wd).lte('work_date', wd1),
    sb.from('cover_requests').select('*, cover_volunteers(*)').eq('team_id', tid).neq('status', 'cancelled')
      .gte('work_date', from).lte('work_date', to),
    sb.from('personal_notes').select('*').eq('user_id', state.user.id).gte('work_date', from).lte('work_date', to),
    sb.from('cover_requests').select('*, cover_volunteers(*)').eq('team_id', tid).eq('status', 'open')
      .gte('work_date', todayISO()).order('work_date').limit(30),
    sb.from('team_events').select('*').eq('team_id', tid).lte('start_date', to).gte('end_date', from).order('start_date'),
    nearIn ? skip : sb.from('cover_requests').select('*').eq('team_id', tid).neq('status', 'cancelled').gte('work_date', wd).lte('work_date', wd1),
    sb.from('cover_requests').select('*').eq('team_id', tid).eq('filled_by', state.user.id).eq('status', 'assigned').gte('work_date', wd).order('work_date'),
    pollsQuery(tid),
    sb.from('day_overrides').select('user_id,work_date,shift,is_cover').eq('team_id', tid).in('shift', ['D', 'N'])
      .gte('work_date', per.start).lte('work_date', per.end),
  ]));
  return { wd, wd1, ov, mine, rq, nt, up, ev, near, asg, polls, cc };
}
/** 받은 달 데이터를 한꺼번에 반영 (중간에 끼어들 틈 없음) */
function applyMonth(d) {
  const volunteers = new Map();
  const strip = (rows) => rows.map(({ cover_volunteers: cv, ...r }) => { if (cv?.length && !volunteers.has(r.id)) volunteers.set(r.id, cv); return r; });
  const requests = strip(d.rq);
  const upcoming = strip(d.up);
  const { polls, votes } = splitPolls(d.polls);
  Object.assign(state, {
    overrides: new Map([...d.ov, ...(d.mine || [])].map((o) => [okey(o.user_id, o.work_date), o])),
    requests, upcoming, volunteers, polls, pollVotes: votes,
    notes: new Map(d.nt.map((n) => [n.work_date, n])),
    events: d.ev,
    nearReqs: d.near ?? requests.filter((r) => r.work_date >= d.wd && r.work_date <= d.wd1),
    myAssigned: d.asg,
    coverCounts: coverCountsFrom(d.cc),
  });
}

let snapTimer = null;
/** 화면을 다 그린 뒤 저장 (빠르게 넘길 때는 마지막 것만) */
function queueSnapshot() { clearTimeout(snapTimer); snapTimer = setTimeout(saveSnapshot, 400); }

async function loadMonth() {
  const gen = ++monthGen;
  const d = await fetchMonth(state.team.id);
  if (gen !== monthGen) return; // 더 최근 요청이 있으면 버림
  applyMonth(d);
  queueSnapshot();
}
/** 팀 정보와 달 데이터를 동시에 받음 */
async function loadTeamAndMonth() {
  const tg = ++teamGen;
  const mg = ++monthGen;
  const tid = state.me.team_id;
  const [td, md] = await Promise.all([fetchTeam(tid), fetchMonth(tid)]);
  if (tg === teamGen) applyTeam(td);
  if (mg === monthGen && state.me && state.me.status !== 'pending' && state.team) {
    applyMonth(md);
    queueSnapshot();
  }
}

async function loadYear(y) {
  const { data, error } = await sb.from('day_overrides').select('work_date,shift,is_cover')
    .eq('user_id', state.user.id).gte('work_date', `${y - 1}-12-16`).lte('work_date', `${y}-12-31`);
  if (error) throw error;
  state.yearOverrides = { year: y, map: Object.fromEntries(data.map((o) => [o.work_date, o])) };
}

async function refresh({ team = false, quiet = false } = {}) {
  try {
    if (team) await loadTeamAndMonth(); else await loadMonth();
    if (!state.me) {
      teardown();
      toast('팀에서 나와졌습니다');
      return renderOnboarding();
    }
    if (state.me.status === 'pending') { teardown(); return afterLogin(); }
    if (!curJo(state.me)) return renderJoSetup();
    state.yearStale = true;
    renderApp();
    syncBadge(null);
    if (state.openSheet?.type === 'team') openTeamSheet(state.openSheet.iso);
    else if (state.openSheet?.type === 'poll') openPollSheet(state.openSheet.id);
  } catch (e) {
    if (!quiet) toastErr(e);
  }
}

// ---------- 실시간 ----------
let rtTimer = null;
let rtMembers = false;
let rtToasts = [];
let rtPending = null;
let rtPoll = null;
let rtMine = null;
let rtAssigned = null;
let rtAccepted = null;
let rtSelfAccept = null;
function subscribe() {
  if (state.channel) sb.removeChannel(state.channel);
  const ch = sb.channel(`team-${state.team.id}`);
  for (const table of ['day_overrides', 'cover_requests', 'cover_volunteers', 'members', 'member_jo_history', 'team_events', 'polls', 'poll_votes', 'period_choices']) {
    ch.on('postgres_changes', { event: '*', schema: 'public', table }, onRealtime);
  }
  ch.subscribe();
  state.channel = ch;
}
function onRealtime(p) {
  if (['members', 'member_jo_history', 'team_events', 'period_choices'].includes(p.table)) rtMembers = true;
  if (p.table === 'members' && p.eventType === 'INSERT' && p.new?.status === 'pending'
      && (isSuper() || (isAdmin() && p.new.jo && p.new.jo === curJo(state.me)))) rtPending = p.new;
  if (p.table === 'cover_requests' && p.eventType === 'UPDATE' && p.new?.status === 'filled' && p.new.filled_by === state.user.id
      && p.new.id !== rtSelfAccept) rtMine = p.new;
  if (p.table === 'cover_requests' && p.eventType === 'UPDATE' && p.new?.status === 'assigned' && p.new.filled_by === state.user.id) rtAssigned = p.new;
  if (p.table === 'cover_requests' && p.eventType === 'UPDATE' && p.new?.status === 'filled' && p.new.assigned_by === state.user.id
      && p.new.filled_by !== state.user.id) rtAccepted = p.new;
  if (p.table === 'polls' && p.eventType === 'INSERT' && p.new?.created_by !== state.user.id
      && (!p.new.target_jo || p.new.target_jo === curJo(state.me))) rtPoll = p.new;
  const n = p.new;
  if (p.table === 'cover_requests' && n && n.team_id === state.team?.id && n.status === 'open'
      && n.requester_id !== state.user.id
      && (p.eventType === 'INSERT' || (p.eventType === 'UPDATE' && n.created_at === n.updated_at))) {
    rtToasts.push(n);
  }
  clearTimeout(rtTimer);
  rtTimer = setTimeout(async () => {
    const team = rtMembers; rtMembers = false;
    const toasts = rtToasts; rtToasts = [];
    await refresh({ team, quiet: true });
    if (rtAssigned) {
      const c = rtAssigned; rtAssigned = null;
      toast(`📋 ${S.formatDay(c.work_date)} ${S.SHIFT_INFO[c.shift].label} 대근에 지정됐어요. 확인해 주세요`, { label: '확인하기', fn: () => { state.tab = 'mine'; closeSheet(); renderApp(); } }, 10000);
      return;
    }
    if (rtAccepted) {
      const c = rtAccepted; rtAccepted = null;
      toast(`✅ ${memberName(c.filled_by)}님이 ${S.formatDay(c.work_date)} ${S.SHIFT_INFO[c.shift].label} 대근을 확인했어요`, { label: '보기', fn: () => goTeamDay(c.work_date) }, 7000);
      return;
    }
    if (rtMine) {
      const c = rtMine; rtMine = null;
      toast(`✅ ${S.formatDay(c.work_date)} ${S.SHIFT_INFO[c.shift].label} 대근이 확정됐어요`, { label: '보기', fn: () => goTeamDay(c.work_date) }, 8000);
      return;
    }
    if (rtPoll) {
      const pl = rtPoll; rtPoll = null;
      toast(`🗳 새 투표: ${pl.title}`, { label: '투표하기', fn: () => { state.tab = 'team'; renderApp(); openPollSheet(pl.id); } }, 8000);
      return;
    }
    if (rtPending) {
      const pm = rtPending; rtPending = null;
      toast(`${pm.display_name}님이 가입 승인을 기다려요`, { label: '보기', fn: () => { state.tab = 'info'; closeSheet(); renderApp(); } }, 8000);
      return;
    }
    const r = toasts[toasts.length - 1];
    if (r?.kind === 'shortage') {
      if (isAdmin() || isSuper()) toast(`${S.formatDay(r.work_date)} ${S.SHIFT_INFO[r.shift].label} 인원부족 대근 지원이 들어왔어요`, { label: '보기', fn: () => goTeamDay(r.work_date) }, 7000);
      return;
    }
    if (r) {
      toast(`${memberName(r.requester_id)}님 ${S.formatDay(r.work_date)} ${S.SHIFT_INFO[r.shift].label} 휴가 — 대근 필요`,
        { label: '보기', fn: () => goTeamDay(r.work_date) }, 7000);
    }
  }, 400);
}

async function goTeamDay(iso) {
  const d = S.fromISO(iso);
  state.tab = 'team';
  if (d.getFullYear() !== state.ym.y || d.getMonth() !== state.ym.m) {
    state.ym = { y: d.getFullYear(), m: d.getMonth() };
    await withBusy(loadMonth).catch(toastErr);
  }
  renderApp();
  openTeamSheet(iso);
}

// ---------- 로그인 · 가입 (직번 + 비밀번호) ----------
function posOptions(selected = 0) {
  return S.POS_LABELS.map((l, i) => `<option value="${i}" ${i === selected ? 'selected' : ''}>${l}</option>`).join('');
}
const EMP_RE = /^[A-Za-z0-9]{3,20}$/;
const empEmail = (emp) => `${emp.trim().toLowerCase()}@${LOGIN_DOMAIN}`;
const empOf = (user) => (user?.email || '').split('@')[0];

function previewFor(team) {
  const t = todayISO();
  const duty = S.josOnDuty(team, t);
  return `오늘(${S.formatDay(t)}) 주간 <b>${duty.D.join('')}조</b> · 야간 <b>${duty.N.join('')}조</b>`;
}
function joSelect(name, selected = 'A') {
  return `<div class="jo-pick">${S.JOS.map((j) => `<label><input type="radio" name="${name}" value="${j}" ${j === selected ? 'checked' : ''}><span>${j}조</span></label>`).join('')}</div>`;
}
function banField(value = '') {
  const isCustom = value && !BANS.includes(value);
  return `<label>반<select name="ban">${BANS.map((b) => `<option ${b === value ? 'selected' : ''}>${b}</option>`).join('')}
      <option value="__custom" ${isCustom ? 'selected' : ''}>직접 입력</option></select></label>
    <label class="ban-custom ${isCustom ? '' : 'hidden'}">반 이름<input name="ban_custom" maxlength="20" value="${isCustom ? esc(value) : ''}"></label>`;
}
function wireBanField(root) {
  const sel = root.querySelector('select[name=ban]');
  sel.onchange = () => root.querySelector('.ban-custom').classList.toggle('hidden', sel.value !== '__custom');
}
const banValue = (f) => (f.get('ban') === '__custom' ? (f.get('ban_custom') || '').trim() : f.get('ban'));

const empFields = `
  <label>직번<input name="emp" maxlength="20" autocomplete="username" autocapitalize="off" spellcheck="false" placeholder="사번(직번)" required></label>`;
const pwFields = `
  <label>비밀번호 <small class="muted">6자 이상</small><input name="password" type="password" minlength="6" autocomplete="new-password" required></label>
  <label>비밀번호 확인<input name="password2" type="password" minlength="6" autocomplete="new-password" required></label>`;
const teamFields = (factory = DEFAULT_FACTORY, ban = '압연·냉각') => `
  <label>공장<input name="factory" maxlength="40" value="${esc(factory)}" required></label>
  ${banField(ban)}`;

function authShell(inner, small = false) {
  return `<div class="auth">
    <div class="brand ${small ? 'small' : ''}"><img src="icons/icon-192.png" alt=""><h1>교대달력</h1>
      <p class="muted">광고 없는 우리 반 교대 근무표</p></div>
    ${isSamsung() && !isStandalone() ? `<div class="note warn samsung-note">삼성 인터넷에서는 홈 화면 추가가 잘 안 돼요. <b>크롬에서 열어</b> 로그인·가입해 주세요.
      <a class="btn primary block" href="${chromeIntentUrl()}">크롬으로 열기</a></div>` : ''}${inner}</div>`;
}

/** 새 계정 만들기 (직번 → 내부 주소) */
async function signUpEmp(f) {
  const emp = (f.get('emp') || '').trim();
  if (!EMP_RE.test(emp)) throw new Error('직번은 영문·숫자 3~20자로 입력해 주세요');
  if (f.get('password') !== f.get('password2')) throw new Error('비밀번호가 서로 다릅니다');
  const { data, error } = await sb.auth.signUp({
    email: empEmail(emp), password: f.get('password'),
    options: { data: { emp_no: emp, display_name: (f.get('name') || '').trim() } },
  });
  if (error) throw error;
  try { localStorage.setItem('lastEmp', emp); } catch { /* 무시 */ }
  if (!data.session) throw new Error('가입은 됐지만 로그인되지 않았습니다. 관리자에게 Supabase 이메일 인증 설정을 확인해 달라고 해 주세요');
  state.user = data.user;
}

function renderAuth(mode = 'login', ctx = {}) {
  if (mode === 'login') {
    $app.innerHTML = authShell(`
      <form id="f" class="card form">
        ${empFields}
        <label>비밀번호<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="btn primary block">로그인</button>
      </form>
      <button class="btn ghost block" data-go="join">처음이에요 · 초대 코드로 가입</button>
      <p class="muted center small-note">비밀번호를 잊으면 팀 관리자에게 문의하세요.</p>`);
  } else if (mode === 'join') {
    $app.innerHTML = authShell(`
      <h3 class="step">1/2 · 초대 코드 확인</h3>
      <form id="f" class="card form">
        <label>초대 코드 <small class="muted">팀 관리자에게 받은 6자리</small>
          <input name="code" maxlength="6" autocapitalize="characters" autocomplete="off" spellcheck="false" placeholder="예: YX2LFP" value="${esc(ctx.code || '')}" required></label>
        <button class="btn primary block">다음</button>
      </form>
      <button class="link-btn" data-go="login">← 로그인으로</button>`, true);
  } else if (mode === 'join2') {
    $app.innerHTML = authShell(`
      <h3 class="step">2/2 · 내 정보</h3>
      <div class="team-badge">${esc(ctx.team.factory)} · ${esc(ctx.team.ban)}반${ctx.team.kind === 'admin' ? ' · 관리자' : ''}</div>
      ${ctx.team.kind === 'admin' ? '<p class="note">관리자 초대 코드예요. 가입하면 승인 없이 바로 이 반의 관리자가 됩니다. (1회용)</p>' : ''}
      <form id="f" class="card form">
        ${empFields}
        <label>이름 <small class="muted">팀원에게 보이는 이름</small><input name="name" maxlength="20" required></label>
        ${pwFields}
        <div class="field"><span class="field-label">내 조 <em>그 조 주임이 가입을 승인해요</em></span>
          <div class="jo-pick">${S.JOS.map((j, i) => `<label><input type="radio" name="jo" value="${j}" ${i === 0 ? 'required' : ''}><span>${j}조</span></label>`).join('')}</div></div>
        <p class="note">인사이동으로 조가 바뀌면 파트장이 바꿔 줄 수 있어요.</p>
        <button class="btn primary block">가입하기</button>
      </form>
      <button class="link-btn" data-go="join">← 초대 코드 다시 입력</button>`, true);
  }
  $app.querySelectorAll('[data-go]').forEach((b) => { b.onclick = () => renderAuth(b.dataset.go, ctx); });
  if (mode === 'login') {
    try { const last = localStorage.getItem('lastEmp'); if (last) $app.querySelector('input[name=emp]').value = last; } catch { /* 무시 */ }
    $app.querySelector('.auth')?.insertAdjacentHTML('beforeend', `<p class="note fam-hint">👨‍👩‍👧 <b>가족 보기 링크로 들어왔는데 이 화면이 보이나요?</b>
      로그인하지 마세요. 근무자에게 새 링크를 받아 ${/iphone|ipad/i.test(navigator.userAgent) ? 'Safari' : '크롬'}에서 열고,
      그 화면에서 홈 화면에 추가해 주세요.</p>`);
  }

  const form = $app.querySelector('#f');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    await withBusy(async () => {
      try {
        if (mode === 'login') {
          const emp = (f.get('emp') || '').trim();
          const { data, error } = await sb.auth.signInWithPassword({ email: empEmail(emp), password: f.get('password') });
          if (error) throw error;
          try { localStorage.setItem('lastEmp', emp); } catch { /* 무시 */ }
          state.user = data.user;
          await afterLogin();
        } else if (mode === 'join') {
          const code = (f.get('code') || '').trim().toUpperCase();
          const { data, error } = await sb.rpc('check_invite_code', { p_code: code });
          if (error) throw error;
          if (!data) return toast('초대 코드를 찾을 수 없습니다. 다시 확인해 주세요');
          renderAuth('join2', { code, team: data });
        } else if (mode === 'join2') {
          if (!f.get('jo')) return toast('내 조를 골라 주세요');
          await signUpEmp(f);
          const { error } = await sb.rpc('join_team', { p_code: ctx.code, p_display_name: f.get('name'), p_jo: f.get('jo') });
          if (error) throw error;
          await afterLogin();
          toast(ctx.team.kind === 'admin' ? '관리자로 가입했어요' : `가입 신청을 보냈어요. ${f.get('jo')}조 주임의 승인을 기다려 주세요`, null, 6000);
        }
      } catch (err) {
        toastErr(err);
        // 가입은 됐는데 팀 참여에서 실패한 경우 → 로그인 상태이므로 팀 설정 화면으로
        if (state.user && mode === 'join2') {
          try { await afterLogin(); } catch { /* 화면 유지 */ }
        }
      }
    });
  };
}

// ---------- 승인 대기 ----------
function renderPending() {
  $app.innerHTML = authShell(`
    <h3 class="step">가입 승인 대기 중</h3>
    <div class="team-badge">${esc(state.team?.factory_name || '')} · ${esc(state.team?.ban_name || '')}반</div>
    <div class="card form">
      <p>관리자(주임)가 승인하면 바로 쓸 수 있어요.<br><span class="muted">직번 ${esc(empOf(state.user))} · ${esc(state.me.display_name)}</span></p>
      <button class="btn primary block" data-recheck>승인됐는지 다시 확인</button>
    </div>
    <button class="link-btn" data-cancel>가입 신청 취소</button>
    <button class="link-btn" data-action="logout">로그아웃</button>`, true);
  $app.querySelector('[data-recheck]').onclick = () => withBusy(async () => {
    try {
      await afterLogin();
      if (state.me?.status === 'pending') toast('아직 승인 전이에요');
    } catch (e) { toastErr(e); }
  });
  $app.querySelector('[data-cancel]').onclick = async () => {
    if (!(await confirmModal('가입 신청을 취소할까요?', '취소하기'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('leave_team');
        if (error) throw error;
        teardown(); renderOnboarding(); toast('가입 신청을 취소했어요');
      } catch (e) { toastErr(e); }
    });
  };
}

// ---------- 조 첫 설정 ----------
function renderJoSetup() {
  const t = todayISO();
  $app.innerHTML = authShell(`
    <h3 class="step">내 조 설정</h3>
    <div class="team-badge">${esc(state.team.factory_name)} · ${esc(state.team.ban_name)}반</div>
    <form id="f" class="card form">
      <div class="field"><span class="field-label">지금 내 조</span>${joSelect('jo', '')}</div>
      <p class="note">${previewFor(state.team)}<br>인사이동이 생기면 <b>내 정보 → 조 변경</b>에서 "언제부터"와 함께 바꾸면 돼요. 이전 근무 기록은 그대로 남습니다.</p>
      <button class="btn primary block">시작하기</button>
    </form>
    <button class="link-btn" data-action="logout">로그아웃</button>`, true);
  const form = $app.querySelector('#f');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const jo = new FormData(form).get('jo');
    if (!jo) return toast('조를 선택해 주세요');
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('set_member_jo', { p_user: null, p_jo: jo, p_from: t });
        if (error) throw error;
        await afterLogin();
        toast(`${jo}조로 설정했어요`);
      } catch (err) { toastErr(err); }
    });
  };
}

// ---------- 로그인은 됐는데 팀이 없을 때 (팀을 나갔거나 가입 도중 끊긴 경우) ----------
function renderOnboarding() {
  const meta = state.user?.user_metadata || {};
  $app.innerHTML = `<div class="auth">
    <div class="brand small"><h1>팀 설정</h1><p class="muted">직번 ${esc(empOf(state.user))} · 아직 소속된 팀이 없어요</p></div>
    <form id="ob-form" class="card form">
      <label>초대 코드<input name="code" maxlength="6" autocapitalize="characters" placeholder="예: YX2LFP" required></label>
      <label>이름 (팀에 보이는 이름)<input name="name" maxlength="20" value="${esc(meta.display_name || '')}" required></label>
      <button class="btn primary block">참여하기</button>
    </form>
    <button class="link-btn" data-action="logout">로그아웃</button>
  </div>`;
  const form = $app.querySelector('#ob-form');
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('join_team', { p_code: f.get('code'), p_display_name: f.get('name'), p_jo: null });
        if (error) throw error;
        await afterLogin();
        toast('가입 신청을 보냈어요. 관리자 승인을 기다려 주세요');
      } catch (err) { toastErr(err); }
    });
  };
}

// ---------- 달력 넘기기 (옆으로 밀기) ----------
let slideDir = 0;
const slideCls = () => (slideDir > 0 ? 'slide-next' : slideDir < 0 ? 'slide-prev' : '');
let swipeStart = null;
async function shiftMonth(d) {
  slideDir = d;
  try {
    if (state.family) {
      const dt = new Date(fam.ym.y, fam.ym.m + d, 1); fam.ym = { y: dt.getFullYear(), m: dt.getMonth() };
      await loadFamily();
    } else {
      const dt = new Date(state.ym.y, state.ym.m + d, 1); state.ym = { y: dt.getFullYear(), m: dt.getMonth() };
      await withBusy(loadMonth).catch(toastErr);
      renderApp();
    }
  } finally { slideDir = 0; }
}

// ---------- 앱 화면 ----------
function renderApp() {
  if (!state.team || !state.me) return;
  const openCount = state.upcoming.length;
  const body = state.tab === 'mine' ? viewMine() : state.tab === 'team' ? viewTeam() : viewInfoShell();
  $app.innerHTML = `<main class="view">${body}</main>
    <nav class="tabbar">
      <button class="${state.tab === 'mine' ? 'on' : ''}" data-tab="mine">${ICONS.cal}<span>내 달력</span></button>
      <button class="${state.tab === 'team' ? 'on' : ''}" data-tab="team">${ICONS.team}<span>팀 달력</span>
        ${openCount ? `<i class="dot-count">${openCount}</i>` : ''}</button>
      <button class="${state.tab === 'info' ? 'on' : ''}" data-tab="info">${ICONS.me}<span>내 정보</span>
        ${myPendingList().length ? `<i class="dot-count">${myPendingList().length}</i>` : ''}</button>
    </nav>`;
  if (state.tab === 'info') fillInfo();
  if (state.tab === 'mine') setTimeout(checkPeriodNotice, 300);
}

// ---------- 팀 일정(일시 주간): 내 근무에 반영할지 묻기 ----------
let periodNoticeBusy = false;
const periodSnoozed = new Set(); // '나중에': 앱을 다시 열 때까지 묻지 않음
/** 그 기간 내 원래 야간 날짜 (반영하면 주간으로 바뀌는 날) */
function myNightDays(p) {
  const days = [];
  for (let d = p.start_date; d <= p.end_date; d = S.addDays(d, 1)) {
    const jo = joAt(state.user.id, d);
    if (jo && S.patternShift(state.team, jo, d) === 'N') days.push(d);
  }
  return days;
}
async function checkPeriodNotice() {
  if (periodNoticeBusy || state.family || state.tab !== 'mine' || state.openSheet || !state.me || state.me.is_part) return;
  if (document.querySelector('.modal-back')) return;
  const t = todayISO();
  for (const p of state.team?.day_periods || []) {
    if (p.end_date < t || periodChoice(state.user.id, p.id) || periodSnoozed.has(p.id)) continue;
    const days = myNightDays(p);
    if (!days.length) continue;
    periodNoticeBusy = true;
    try {
      const r = await choiceModal({
        title: '🏭 팀 일정이 바뀌었어요',
        text: `"${p.title}" (${md(p.start_date)}~${md(p.end_date)}) 기간에 야간조도 주간으로 근무해요. 반영하면 내 야간 ${days.length}일이 주간으로 바뀌어요.`,
        note: '결정하기 전까지는 원래 근무(야간)로 보여요. 나중에 그날을 눌러 바꿀 수도 있어요.',
        ok: '반영하기', cancel: '내 달력은 그대로 (야간 유지)', later: '나중에 결정할게요',
      });
      if (r === 'ok' || r === 'cancel') await setPeriodChoice(p, r === 'ok' ? 'apply' : 'keep');
      else periodSnoozed.add(p.id);
    } finally { periodNoticeBusy = false; }
    return; // 한 번에 하나씩
  }
}
async function setPeriodChoice(p, choice, { reopen = null } = {}) {
  await withBusy(async () => {
    try {
      const { error } = await sb.rpc('set_period_choice', { p_event: p.id, p_choice: choice });
      if (error) throw error;
      await loadTeamAndMonth(); renderApp();
      if (reopen) openMineSheet(reopen);
      toast(choice === 'apply' ? `"${p.title}" 일시 주간을 내 달력에 반영했어요` : '내 달력은 원래 근무(야간) 그대로예요', null, 5000);
    } catch (e) { toastErr(e); }
  });
}


$app.addEventListener('touchstart', (e) => {
  const onCal = e.target.closest('.grid') && (state.family || state.tab === 'mine' || state.tab === 'team');
  swipeStart = onCal && e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now() } : null;
}, { passive: true });
$app.addEventListener('touchend', (e) => {
  if (!swipeStart || document.querySelector('.sheet-back')) { swipeStart = null; return; }
  const t = e.changedTouches[0];
  const dx = t.clientX - swipeStart.x; const dy = t.clientY - swipeStart.y; const dt = Date.now() - swipeStart.t;
  swipeStart = null;
  // 옆으로 충분히, 세로보다 확실히 길게, 빠르게 밀었을 때만
  if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(dy) * 1.5 || dt > 700) return;
  shiftMonth(dx < 0 ? 1 : -1);
}, { passive: true });

$app.addEventListener('click', async (e) => {
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    state.tab = tabBtn.dataset.tab;
    closeSheet();
    renderApp();
    window.scrollTo(0, 0);
    return;
  }
  const fday = e.target.closest('[data-fday]');
  if (fday) { openFamilyDay(fday.dataset.fday); return; }
  const a = e.target.closest('[data-action]');
  if (!a) return;
  const act = a.dataset.action;
  if (act === 'fmonth') {
    const d = +a.dataset.d;
    if (d === 0) fam.ym = nowYM();
    else { const dt = new Date(fam.ym.y, fam.ym.m + d, 1); fam.ym = { y: dt.getFullYear(), m: dt.getMonth() }; }
    await loadFamily();
    return;
  }
  if (act === 'family-unlink') { familyUnlink(); return; }
  if (act === 'family-link' || act === 'family-revoke' || act === 'family-cancel') { familyAction(act, a.dataset.id); return; }
  if (act === 'month' || act === 'info-month') {
    const key = act === 'month' ? 'ym' : 'infoYm';
    const d = +a.dataset.d;
    if (d === 0) state[key] = act === 'info-month' && statMode() === 'pay' ? payYM() : nowYM();
    else {
      const dt = new Date(state[key].y, state[key].m + d, 1);
      state[key] = { y: dt.getFullYear(), m: dt.getMonth() };
    }
    if (act === 'month') await withBusy(loadMonth).catch(toastErr);
    renderApp();
  } else if (act === 'mine-day') openMineSheet(a.dataset.iso);
  else if (act === 'team-day') openTeamSheet(a.dataset.iso);
  else if (act === 'goto-req') goTeamDay(a.dataset.iso);
  else if (act === 'copy-code') shareCode();
  else if (act === 'edit-profile') openProfileSheet();
  else if (act === 'change-jo') openJoSheet(a.dataset.uid);
  else if (act === 'custom-types') openCustomTypesSheet(null);
  else if (act === 'operator') openOperatorSheet();
  else if (act === 'events') openEventsSheet();
  else if (act === 'poll') openPollSheet(a.dataset.id);
  else if (act === 'cover-stats') openCoverStatsSheet();
  else if (act === 'accept-cover') reqAction('accept', a.dataset.id, null, a.dataset.iso, { reopen: false });
  else if (act === 'stat-mode') {
    try { localStorage.setItem('statMode', a.dataset.mode); } catch { /* 무시 */ }
    state.infoYm = a.dataset.mode === 'pay' ? payYM() : nowYM();
    renderApp();
  }
  else if (act === 'poll-new') openPollEditSheet();
  else if (act === 'poll-past') openPollListSheet();
  else if (act === 'approve' || act === 'reject') {
    const mm = state.memberMap.get(a.dataset.uid);
    if (act === 'reject' && !(await confirmModal(`${mm?.display_name}님의 가입 신청을 거절할까요?`, '거절'))) return;
    await withBusy(async () => {
      try {
        const { error } = act === 'approve'
          ? await sb.rpc('approve_member', { p_user: a.dataset.uid })
          : await sb.rpc('remove_member', { p_user: a.dataset.uid });
        if (error) throw error;
        await refresh({ team: true });
        toast(act === 'approve' ? `${mm?.display_name}님을 승인했어요` : '거절했어요');
      } catch (e) { toastErr(e); }
    });
  }
  else if (act === 'team-settings') openTeamSettingsSheet();
  else if (act === 'member') openMemberSheet(a.dataset.uid);
  else if (act === 'install') installApp();
  else if (act === 'install-guide') {
    if (state.installPrompt) installApp();
    else openSheet(`<h3>📲 홈 화면에 앱 추가</h3>${installGuide()}<div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>`, { type: 'install' })
      .querySelector('[data-close]').onclick = closeSheet;
  } else if (act === 'install-dismiss') {
    try { localStorage.setItem('installDismissed', '1'); } catch { /* 무시 */ }
    if (state.family) drawFamily(); else renderApp();
  }
  else if (act === 'logout-others') {
    if (!(await confirmModal('이 폰을 뺀 나머지 기기에서 내 계정을 로그아웃할까요? 가족 보기 연결은 그대로예요.', '로그아웃'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.auth.signOut({ scope: 'others' });
        if (error) throw error;
        toast('다른 기기를 로그아웃했어요. 이미 열려 있던 화면은 길어야 1시간 안에 끊겨요', null, 7000);
      } catch (e) { toastErr(e); }
    });
  }
  else if (act === 'logout') { if (await confirmModal('로그아웃할까요?', '로그아웃')) sb.auth.signOut(); }
  else if (act === 'leave') leaveTeam();
});

// ---------- 탭 1: 내 달력 ----------
/** 오늘·내일 카드: 내 근무조에 들어오는 대근 / 내 휴가의 대근자 */
function coverInfo(iso, s) {
  if (state.team?.pattern === 'weekly2') return { html: '' }; // 격주 2교대(혼자 쓰는 팀)는 대근 정보 없음
  const reqs = state.nearReqs.filter((r) => r.work_date === iso);
  const nm = (uid) => (uid === state.user.id ? '나' : esc(memberName(uid)));
  if (S.ABSENCE.has(s.shift)) {
    const r = reqs.find((x) => x.requester_id === state.user.id);
    if (!r) return { html: '' };
    return { link: true, html: `<span class="tc-h">내 자리 대근</span>${r.status === 'filled'
      ? `<span class="tc-row filled"><b>${nm(r.filled_by)}</b></span>` : '<span class="tc-row open">구하는 중</span>'}` };
  }
  if (s.shift !== 'D' && s.shift !== 'N') return { html: '' };
  const list = reqs.filter((r) => r.shift === s.shift && r.requester_id !== state.user.id)
    .sort((a, b) => (a.status === 'filled') - (b.status === 'filled'));
  if (!list.length) return { html: '<span class="tc-none">대근 없음</span>' };
  return { link: true, html: `<span class="tc-h">대근 ${list.length}</span>${list.slice(0, 2).map((r) => (r.status === 'assigned'
    ? `<span class="tc-row open"><b>${nm(r.filled_by)}</b><small>확인 대기</small></span>`
    : r.status === 'filled'
    ? `<span class="tc-row filled"><b>${nm(r.filled_by)}</b><small>←${r.kind === 'shortage' ? '인원부족' : nm(r.requester_id)}</small></span>`
    : r.kind === 'shortage' ? '<span class="tc-row open"><b>인원부족</b><small>지원 대기</small></span>'
      : `<span class="tc-row open"><b>${nm(r.requester_id)}</b><small>자리 비어요</small></span>`)).join('')}${list.length > 2 ? `<small class="muted">외 ${list.length - 2}건</small>` : ''}` };
}

function viewMine() {
  const { y, m } = state.ym;
  const wd = S.workDateNow();
  const t0 = shiftOf(state.me, wd);
  const t1 = shiftOf(state.me, S.addDays(wd, 1));
  const today = todayISO();
  const ymKey = `${y}-${String(m + 1).padStart(2, '0')}`;
  const rows6 = S.monthGrid(y, m).length === 42;
  const cells = S.monthGrid(y, m).map((iso) => {
    const s = shiftOf(state.me, iso);
    const note = state.notes.get(iso);
    const dow = S.fromISO(iso).getDay();
    return `<button class="cell ${iso === today ? 'today' : ''} ${s.changed ? 'changed' : ''} ${iso.slice(0, 7) !== ymKey ? 'out' : ''}" data-action="mine-day" data-iso="${iso}">
      ${cellHead(iso, dow)}
      ${shiftBadge(s.shift, s.extra, '', myCustom(iso))}
      ${eventBars(iso, memoItems(note).length > 0, rows6)}
      ${memoBar(note)}
    </button>`;
  }).join('');
  const card = (label, s, iso) => {
    const c = coverInfo(iso, s);
    return `<div class="today-item" ${c.link ? `data-action="goto-req" data-iso="${iso}"` : ''}>
      <span class="muted">${label}</span>
      <div class="ti-row">${shiftBadge(s.shift, s.extra, 'lg', myCustom(iso))}<div class="ti-cover">${c.html}</div></div>
      <span class="t-time">${s.shift ? (S.SHIFT_INFO[s.shift].time || (S.ABSENCE.has(s.shift) ? S.SHIFT_INFO[s.shift].label : '쉬는 날')) : ''}</span></div>`;
  };
  return `<header class="top"><div><h1>${esc(state.me.display_name)} <small>${joLabel(curJo(state.me))}</small></h1>
      <p class="muted">${esc(state.team.factory_name)} · ${esc(state.team.ban_name)}반</p></div></header>
    ${installBanner()}
    ${state.myAssigned.length ? `<section class="assign-banner"><h4>📋 확인할 대근 ${state.myAssigned.length}건</h4>${state.myAssigned.map((r) => `<div class="assign-row">
      <span><b>${S.formatDay(r.work_date)} ${S.SHIFT_INFO[r.shift].label}</b> <small>${r.kind === 'shortage' ? '인원부족' : `${esc(memberName(r.requester_id))} 자리`} · ${esc(memberName(r.assigned_by))} 지정</small></span>
      <button class="btn primary sm" data-action="accept-cover" data-id="${r.id}" data-iso="${r.work_date}">확인</button></div>`).join('')}</section>` : ''}
    <section class="today-card">${card(`오늘 ${S.formatDay(wd)}`, t0, wd)}${card('내일', t1, S.addDays(wd, 1))}</section>
    ${monthNav(state.ym, 'month')}
    ${WEEK_HEAD}
    <div class="grid mine rows-${S.monthGrid(y, m).length / 7} ${slideCls()}">${cells}</div>`;
}

function openMineSheet(iso) {
  const me = state.me;
  const ov = state.overrides.get(okey(me.user_id, iso));
  const jo = joAt(me.user_id, iso);
  const base = S.baseShift(teamFor(me.user_id), jo, iso);
  const period = S.dayPeriodOn(state.team, iso);
  const periodNight = !!jo && S.patternShift(state.team, jo, iso) === 'N';
  const cur = { shift: ov ? ov.shift : base, custom: ov?.custom_type_id || null };
  const note = state.notes.get(iso) || null;
  let sel = { ...cur };
  let vtype = note?.vacation_type || '';
  let memos = memoItems(note);
  if (!memos.length) memos = [{ t: '', c: MEMO_COLORS[0] }];
  let palFor = -1;

  const draw = () => {
    const customs = [...state.customTypes.values()];
    const selCustom = sel.custom ? state.customTypes.get(sel.custom) : null;
    const isBase = sel.shift === base && !sel.custom;
    const needsCover = S.ABSENCE.has(sel.shift) && (base === 'D' || base === 'N');
    const noteText = (selCustom
      ? `"${esc(selCustom.name)}"은 내 달력에만 보이고, 팀 달력에는 "${S.SHIFT_INFO[sel.shift].label}"(으)로 표시돼요.`
      : '근무 변경은 팀 달력에 바로 공유됩니다.')
      + (needsCover ? ' 저장하면 팀에 "대근 필요"가 올라가요.' : '');
    const sh = openSheet(`
      <h3>${S.formatDay(iso)}${holidayTag(iso)}</h3>
      ${eventsLine(iso)}
      ${period && periodNight ? `<div class="period-line">🏭 일시 주간 기간 · <b>${periodChoice(me.user_id, period.id) === 'apply' ? '내 달력에 반영함' : periodChoice(me.user_id, period.id) === 'keep' ? '반영 안 함 (야간 유지)' : '아직 결정 안 함 (야간)'}</b>
        <button class="chip-btn" data-pchoice="${periodChoice(me.user_id, period.id) === 'apply' ? 'keep' : 'apply'}">${periodChoice(me.user_id, period.id) === 'apply' ? '반영 취소' : '반영하기'}</button></div>` : ''}
      <p class="muted">${jo}조 · 원래 근무: ${S.SHIFT_INFO[base].label}${ov ? ` → 지금: ${ov.is_cover ? '대근 ' : ''}${S.SHIFT_INFO[ov.shift].label}` : ''}</p>
      ${ov?.is_cover ? '<p class="note warn">대근이 확정된 날이에요. 근무를 바꾸면 대근이 취소되고 다시 "대근 필요"로 돌아갑니다.</p>' : ''}
      <div class="sub-label">근무 <em>고정 타입 · 팀에 그대로 공유</em></div>
      <div class="shift-pick">${S.FIXED_TYPES.map((k) => `<button class="s-${k} ${!sel.custom && sel.shift === k ? 'on' : ''}" data-s="${k}">
        ${S.SHIFT_INFO[k].label}${k === base ? '<small>원래</small>' : ''}</button>`).join('')}</div>
      <div class="sub-label">내 근무 타입 <em>나만 보는 이름표</em><button class="link-btn inline" data-edit-types>편집</button></div>
      <div class="chips">${customs.length ? customs.map((c) => `<button class="chip custom ${sel.custom === c.id ? 'on' : ''}" data-c="${c.id}"
          style="--c:${c.color};--cf:${textOn(c.color)}">${esc(c.name)} <small>${baseShort(c.base_shift)}</small></button>`).join('')
        : '<span class="muted small-note">아직 없어요. 편집에서 만들 수 있어요 (예: 교대지정휴무).</span>'}</div>
      ${selCustom && selCustom.base_shift === 'AUTO' && base === 'O' ? `<p class="auto-line">→ 앞뒤 근무 기준으로 <b>${S.SHIFT_INFO[sel.shift].label}</b>에 들어가요
        <button class="link-btn inline2" data-flip>${sel.shift === 'D' ? '야간' : '주간'}으로 바꾸기</button></p>` : ''}
      ${!isBase ? `<button class="link-btn" data-reset>원래 근무(${S.SHIFT_INFO[base].label})로 되돌리기</button>` : ''}
      ${sel.shift === 'V' ? `<div class="field"><span class="field-label">휴가 종류 <em>나만 보기</em></span>
        <div class="chips">${VAC_TYPES.map((v) => `<button class="chip ${vtype === v ? 'on' : ''}" data-v="${v}">${v}</button>`).join('')}</div></div>` : ''}
      <div class="field"><span class="field-label">메모 <em>나만 보기 · 달력엔 첫 메모, 더 있으면 ⁝</em></span>
        <div class="memo-list">${memos.map((m, i) => `<div class="memo-item"><button class="memo-color" data-mcol="${i}" style="background:${m.c}" aria-label="메모 색"></button>
          <input data-memo="${i}" maxlength="80" value="${esc(m.t)}" placeholder="${i === 0 ? '예: 병원 예약 10시' : '메모 추가'}"><button class="x-btn" data-mdel="${i}" aria-label="메모 삭제">✕</button></div>
          ${palFor === i ? `<div class="memo-pal">${MEMO_COLORS.map((c) => `<button class="${c === m.c ? 'on' : ''}" data-mpick="${c}" style="background:${c}"></button>`).join('')}
            <label class="memo-pick" style="background:${MEMO_COLORS.includes(m.c) ? '#fff' : m.c}">🎨<input type="color" value="${m.c}" data-mpicker></label></div>` : ''}`).join('')}</div>
        ${memos.length < 5 ? '<button class="link-btn" data-madd>+ 메모 추가</button>' : ''}</div>
      <p class="note">${noteText}</p>
      <div class="row-btns"><button class="btn ghost" data-close>닫기</button><button class="btn primary" data-save>저장</button></div>
    `, { type: 'mine', iso });
    const keep = () => { memos = [...sh.querySelectorAll('[data-memo]')].map((el, i) => ({ t: el.value, c: memos[i]?.c || MEMO_COLORS[0] })); };
    sh.querySelector('[data-madd]')?.addEventListener('click', () => {
      keep(); memos.push({ t: '', c: memos[memos.length - 1]?.c || MEMO_COLORS[0] }); palFor = -1; draw();
      sh.querySelector(`[data-memo="${memos.length - 1}"]`)?.focus();
    });
    sh.querySelectorAll('[data-mdel]').forEach((b) => {
      b.onclick = () => { keep(); memos.splice(+b.dataset.mdel, 1); if (!memos.length) memos = [{ t: '', c: MEMO_COLORS[0] }]; palFor = -1; draw(); };
    });
    sh.querySelectorAll('[data-mcol]').forEach((b) => { b.onclick = () => { keep(); palFor = palFor === +b.dataset.mcol ? -1 : +b.dataset.mcol; draw(); }; });
    sh.querySelectorAll('[data-mpick]').forEach((b) => { b.onclick = () => { keep(); memos[palFor].c = b.dataset.mpick; palFor = -1; draw(); }; });
    sh.querySelector('[data-mpicker]')?.addEventListener('change', (e) => { keep(); memos[palFor].c = e.target.value; palFor = -1; draw(); });
    sh.querySelectorAll('[data-s]').forEach((b) => { b.onclick = () => { keep(); sel = { shift: b.dataset.s, custom: null }; draw(); }; });
    sh.querySelectorAll('[data-c]').forEach((b) => {
      b.onclick = () => {
        keep();
        const c = state.customTypes.get(b.dataset.c);
        const sh2 = c.base_shift === 'AUTO' ? S.autoShift(teamFor(me.user_id), jo, iso) : c.base_shift;
        sel = sel.custom === c.id ? { shift: base, custom: null } : { shift: sh2, custom: c.id };
        draw();
      };
    });
    sh.querySelectorAll('[data-v]').forEach((b) => { b.onclick = () => { keep(); vtype = vtype === b.dataset.v ? '' : b.dataset.v; draw(); }; });
    sh.querySelector('[data-reset]')?.addEventListener('click', () => { keep(); sel = { shift: base, custom: null }; draw(); });
    sh.querySelector('[data-flip]')?.addEventListener('click', () => { keep(); sel = { ...sel, shift: sel.shift === 'D' ? 'N' : 'D' }; draw(); });
    sh.querySelector('[data-edit-types]').onclick = () => openCustomTypesSheet(iso);
    sh.querySelector('[data-close]').onclick = closeSheet;
    sh.querySelector('[data-pchoice]')?.addEventListener('click', (e) => setPeriodChoice(period, e.currentTarget.dataset.pchoice, { reopen: iso }));
    sh.querySelector('[data-save]').onclick = () => {
      keep();
      const kept = memos.map((x) => ({ t: x.t.trim(), c: x.c })).filter((x) => x.t);
      saveMine({ iso, base, cur, ov, note, sel, vtype, memo: kept.map((x) => x.t).join('\n'), colors: kept.map((x) => x.c) });
    };
  };
  draw();
}

async function saveMine({ iso, base, cur, ov, note, sel, vtype, memo, colors = [] }) {
  const shiftChanged = sel.shift !== cur.shift || (sel.custom || null) !== (cur.custom || null);
  if (ov?.is_cover && shiftChanged && !(await confirmModal('확정된 대근이 취소됩니다. 계속할까요?', '계속'))) return;
  const newVt = sel.shift === 'V' ? (vtype || null) : null;
  const newMemo = memo.trim() || null;
  const newColors = newMemo ? colors : null;
  const noteChanged = (note?.memo || null) !== newMemo || (note?.vacation_type || null) !== newVt
    || JSON.stringify(note?.memo_colors || null) !== JSON.stringify(newColors);
  if (!shiftChanged && !noteChanged) return closeSheet();
  await withBusy(async () => {
    try {
      // 근무 바꾸기와 메모 저장은 서로 상관없어서 동시에 보냄
      const [, row] = await Promise.all([
        shiftChanged && sb.rpc('set_my_shift', {
          p_date: iso, p_shift: sel.shift === base && !sel.custom ? null : sel.shift, p_custom: sel.custom || null,
        }).then(({ error }) => { if (error) throw error; }),
        noteChanged && writeNote(iso, newMemo, newVt, newColors),
      ]);
      closeSheet();
      if (shiftChanged) await loadMonth();
      else { // 메모만 바뀜: 바로 화면에 반영하고, 맞춰 보기는 뒤에서
        if (row) state.notes.set(iso, row); else state.notes.delete(iso);
        loadMonth().then(renderApp, () => {});
      }
      renderApp();
      const label = sel.custom ? state.customTypes.get(sel.custom)?.name : S.SHIFT_INFO[sel.shift].label;
      const canUndo = shiftChanged && !ov?.is_cover;
      toast(shiftChanged ? `${S.formatDay(iso)} ${label}(으)로 바꿨어요` : '메모를 저장했어요',
        canUndo ? { label: '되돌리기', fn: () => undoMine(iso, { shift: ov?.shift ?? null, custom: ov?.custom_type_id ?? null }, note) } : null, 6000);
    } catch (e) { toastErr(e); }
  });
}

/** 메모 저장(지우기) → 저장된 행(지웠으면 null) */
async function writeNote(iso, memo, vt, colors = null) {
  if (memo || vt) {
    const { data, error } = await sb.from('personal_notes').upsert(
      { user_id: state.user.id, work_date: iso, memo, vacation_type: vt, memo_colors: memo ? colors : null, updated_at: new Date().toISOString() },
      { onConflict: 'user_id,work_date' }).select().maybeSingle();
    if (error) throw error;
    return data;
  }
  const { error } = await sb.from('personal_notes').delete().eq('user_id', state.user.id).eq('work_date', iso);
  if (error) throw error;
  return null;
}

async function undoMine(iso, prev, prevNote) {
  await withBusy(async () => {
    try {
      const custom = prev.custom && state.customTypes.has(prev.custom) ? prev.custom : null;
      await Promise.all([
        sb.rpc('set_my_shift', { p_date: iso, p_shift: prev.shift, p_custom: custom }).then(({ error }) => { if (error) throw error; }),
        writeNote(iso, prevNote?.memo || null, prevNote?.vacation_type || null, prevNote?.memo_colors || null),
      ]);
      await loadMonth();
      renderApp();
      toast('되돌렸어요');
    } catch (e) { toastErr(e); }
  });
}

// ---------- 내 근무 타입 (커스텀) ----------
const PALETTE = [
  '#e8590c', '#f76707', '#fab005', '#ffd43b', '#ff9f80', '#fa5252', '#e64980', '#f06595',
  '#be4bdb', '#7950f2', '#4c6ef5', '#228be6', '#15aabf', '#12b886', '#40c057', '#82c91e',
  '#a0522d', '#868e96', '#495057', '#212529',
];
/** 색 고르기: 팔레트 20색 + 직접 고르기(🎨, RGB) */
function colorField(color0) {
  const inPalette = PALETTE.includes(color0);
  const custom = inPalette ? '#3b5bdb' : color0;
  return `<div class="field"><span class="field-label">색</span><div class="swatches">${PALETTE.map((c) => `<label>
    <input type="radio" name="color" value="${c}" ${c === color0 ? 'checked' : ''}><span style="background:${c}"></span></label>`).join('')}
    <label class="picker" title="직접 고르기"><input type="radio" name="color" value="${custom}" ${!inPalette ? 'checked' : ''} data-custom-radio>
      <span style="background:${custom}">🎨</span><input type="color" value="${custom}" data-picker aria-label="색 직접 고르기"></label>
  </div></div>`;
}
function wireColorPicker(root) {
  const picker = root.querySelector('[data-picker]');
  const radio = root.querySelector('[data-custom-radio]');
  if (!picker) return;
  picker.addEventListener('input', () => {
    radio.value = picker.value;
    radio.checked = true;
    radio.nextElementSibling.style.background = picker.value;
  });
}

async function reloadCustomTypes() {
  const { data, error } = await sb.from('custom_types').select('*').eq('user_id', state.user.id).order('sort').order('created_at');
  if (error) throw error;
  state.customTypes = new Map(data.map((c) => [c.id, c]));
}

function openCustomTypesSheet(returnIso, editId = null) {
  const list = [...state.customTypes.values()];
  const editing = editId ? state.customTypes.get(editId) : null;
  const color0 = editing?.color || PALETTE[list.length % PALETTE.length];
  const sh = openSheet(`
    <h3>내 근무 타입</h3>
    <p class="muted small-note">내 달력에서만 보이는 이름표예요. 팀 달력과 대근 계산에는 고른 <b>기준 근무</b>로 들어갑니다.
      대근용 타입은 <b>자동</b>을 고르면 쉬는 날 앞뒤 근무에 맞춰 주간/야간이 정해져요.</p>
    ${list.length ? `<ul class="ctype-list">${list.map((c) => `<li>
      ${shiftBadge(null, false, '', c)} <span class="muted">기준: ${baseLabel(c.base_shift)}</span>
      <span class="ctype-actions"><button class="btn ghost sm" data-edit="${c.id}">수정</button>
      <button class="btn danger-ghost sm" data-del="${c.id}">삭제</button></span></li>`).join('')}</ul>` : ''}
    <form id="ctf" class="form ctype-form">
      <h4>${editing ? `"${esc(editing.name)}" 수정` : '새 타입 추가'}</h4>
      <label>이름 <small class="muted">최대 6자</small><input name="name" maxlength="6" value="${esc(editing?.name || '')}" placeholder="예: 교대지정휴무" required></label>
      <label>기준 근무 <small class="muted">팀 달력에 이렇게 보여요</small><select name="base">
        <option value="AUTO" ${(editing?.base_shift || 'AUTO') === 'AUTO' ? 'selected' : ''}>자동 — 근무일은 그 근무, 쉬는 날은 앞뒤 근무(주/야) · 대근용</option>
        ${S.FIXED_TYPES.map((k) => `<option value="${k}" ${editing?.base_shift === k ? 'selected' : ''}>${S.SHIFT_INFO[k].label}</option>`).join('')}
      </select></label>
      ${colorField(color0)}
      ${editing ? '<p class="note">기준 근무를 바꾸면 앞으로 고르는 날부터 적용돼요. 이미 지정한 날은 그대로예요.</p>' : ''}
      <div class="row-btns"><button type="button" class="btn ghost" data-back>${returnIso ? '돌아가기' : '닫기'}</button>
        <button class="btn primary">${editing ? '수정 저장' : '추가'}</button></div>
    </form>`, { type: 'custom' });
  wireColorPicker(sh);
  const back = () => { if (returnIso) openMineSheet(returnIso); else closeSheet(); };
  sh.querySelector('[data-back]').onclick = back;
  sh.querySelectorAll('[data-edit]').forEach((b) => { b.onclick = () => openCustomTypesSheet(returnIso, b.dataset.edit); });
  sh.querySelectorAll('[data-del]').forEach((b) => {
    b.onclick = async () => {
      const c = state.customTypes.get(b.dataset.del);
      if (!(await confirmModal(`"${c.name}" 타입을 삭제할까요? 이 타입을 쓴 날은 그날 들어간 근무(주간·야간 등)로 남아요.`, '삭제'))) return;
      await withBusy(async () => {
        try {
          const { error } = await sb.from('custom_types').delete().eq('id', c.id);
          if (error) throw error;
          await reloadCustomTypes();
          await loadMonth();
          renderApp();
          openCustomTypesSheet(returnIso);
        } catch (e) { toastErr(e); }
      });
    };
  });
  sh.querySelector('#ctf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const row = { name: f.get('name').trim(), base_shift: f.get('base'), color: f.get('color') };
    if (!row.name) return toast('이름을 입력해 주세요');
    await withBusy(async () => {
      try {
        const { error } = editing
          ? await sb.from('custom_types').update(row).eq('id', editing.id)
          : await sb.from('custom_types').insert({ ...row, user_id: state.user.id, sort: list.length });
        if (error) throw error;
        await reloadCustomTypes();
        renderApp();
        toast(editing ? '수정했어요' : `"${row.name}" 타입을 만들었어요`);
        openCustomTypesSheet(returnIso);
      } catch (err) { toastErr(err); }
    });
  };
}

// ---------- 팀 공통 일정 (대수리 등) ----------
const canSchedule = () => state.isOperator || !!state.me?.can_schedule;
const eventsOn = (iso) => state.events.filter((e) => e.start_date <= iso && iso <= e.end_date);
const md = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8)}`;
/** 내 달력 칸: 일정 띠 (시작일·일요일·1일에만 이름) */
const evDays = (e) => S.daysBetween(e.start_date, e.end_date);
/** 그날 일정을 짧은 것부터 (하루짜리 회식 등이 긴 대수리에 가려지지 않게) */
const eventsByShort = (iso) => eventsOn(iso).sort((a, b) => evDays(a) - evDays(b) || a.start_date.localeCompare(b.start_date));
/** 내 달력 칸: 일정마다 띠 한 줄씩 (긴 일정이 위에서 이어짐, 메모가 있으면 1줄만), 긴 이름은 … */
function eventBars(iso, hasMemo, rows6 = false) {
  const evs = eventsOn(iso).sort((a, b) => evDays(b) - evDays(a) || a.start_date.localeCompare(b.start_date));
  if (!evs.length) return '';
  const max = hasMemo || rows6 ? 1 : 2; // 6주짜리 달은 칸이 낮아 1줄
  const show = evs.length <= max ? evs : (max === 1 ? [eventsByShort(iso)[0]] : evs.slice(0, max));
  const more = evs.length - show.length;
  return show.map((e, i) => {
    const title = evDays(e) === 0 || iso === e.start_date || S.fromISO(iso).getDay() === 0 || iso.slice(8) === '01';
    return `<span class="event-bar${iso === e.start_date ? ' s' : ''}${iso === e.end_date ? ' e' : ''}${hasMemo ? ' wm' : ''}" style="background:${e.color};color:${textOn(e.color)}">
      <span class="etxt">${title ? esc(e.title) : ''}</span>${i === show.length - 1 && more ? `<b class="emore">+${more}</b>` : ''}</span>`;
  }).join('');
}
/** 팀 달력 칸: 아래쪽 색 줄 — 일정마다 한 줄씩 쌓음 (긴 일정이 맨 아래, 최대 3줄) */
function eventStrip(iso) {
  const evs = eventsByShort(iso).reverse().slice(0, 3);
  return evs.map((e, i) => `<i class="ev-strip" style="background:${e.color};bottom:${i * 4}px" title="${esc(e.title)}"></i>`).join('');
}
/** 날짜 시트 위쪽: 그날의 팀 일정 */
function eventsLine(iso) {
  const evs = eventsOn(iso);
  return evs.length ? `<div class="ev-lines">${evs.map((e) => `<div class="ev-line"><i style="background:${e.color}"></i>
    <b>${esc(e.title)}</b>${state.team?.day_periods?.some((p) => p.id === e.id) ? ' <span class="tag allday">일시 주간</span>' : ''} <span class="muted">${md(e.start_date)}${e.end_date !== e.start_date ? `~${md(e.end_date)}` : ''}</span>
    ${e.note ? `<div class="muted small-note">${esc(e.note)}</div>` : ''}</div>`).join('')}</div>` : '';
}

async function openEventsSheet(editId = null) {
  let list = [];
  try {
    const { data, error } = await sb.from('team_events').select('*').gte('end_date', S.addDays(todayISO(), -31)).order('start_date');
    if (error) throw error;
    list = data;
  } catch (e) { return toastErr(e); }
  const editing = editId ? list.find((x) => x.id === editId) : null;
  const t = todayISO();
  const color0 = editing?.color || PALETTE[0];
  const sh = openSheet(`
    <h3>🏭 팀 일정</h3>
    <p class="muted small-note">대수리처럼 반 전체에 해당하는 일정이에요. 팀원 모두의 내 달력·팀 달력에 표시돼요.</p>
    ${list.length ? `<ul class="ctype-list">${list.map((e) => `<li>
      <span class="ev-dot" style="background:${e.color}"></span><span><b>${esc(e.title)}</b>${e.all_day_shift ? ' <span class="tag allday">일시 주간</span>' : ''}
      <small class="muted">${md(e.start_date)}${e.end_date !== e.start_date ? `~${md(e.end_date)}` : ''}</small></span>
      ${canSchedule() ? `<span class="ctype-actions"><button class="btn ghost sm" data-eedit="${e.id}">수정</button>
      <button class="btn danger-ghost sm" data-edel="${e.id}">삭제</button></span>` : ''}</li>`).join('')}</ul>` : '<p class="muted small-note">등록된 일정이 없어요.</p>'}
    ${canSchedule() ? `<form id="evf" class="form ctype-form">
      <h4>${editing ? `"${esc(editing.title)}" 수정` : '새 일정'}</h4>
      <label>이름 <small class="muted">최대 20자</small><input name="title" maxlength="20" value="${esc(editing?.title || '')}" placeholder="예: 대수리" required></label>
      <div class="two-col"><label>시작<input type="date" name="start" value="${editing?.start_date || t}" required></label>
        <label>끝<input type="date" name="end" value="${editing?.end_date || t}" required></label></div>
      <label>메모 <small class="muted">선택</small><input name="note" maxlength="300" value="${esc(editing?.note || '')}" placeholder="예: 공장 가동 중지, 설비 정비"></label>
      <div class="allday-box">
        <label class="check-row"><input type="checkbox" name="allday" ${editing?.all_day_shift ? 'checked' : ''}> <b>이 기간 일시 주간 (야간조도 주간 근무)</b></label>
        <p class="muted small-note">4조 2교대 순서는 그대로, 야간 근무만 주간(07~19)으로 바뀌어요. 쉬는 날은 그대로 쉬고, 휴가를 내도 대근 요청은 생기지 않아요.</p>
      </div>
      ${colorField(color0)}
      <div class="row-btns"><button type="button" class="btn ghost" data-close>닫기</button><button class="btn primary">${editing ? '수정 저장' : '추가'}</button></div>
    </form>` : '<div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>'}`, { type: 'events' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  wireColorPicker(sh);
  sh.querySelectorAll('[data-eedit]').forEach((b) => { b.onclick = () => openEventsSheet(b.dataset.eedit); });
  sh.querySelectorAll('[data-edel]').forEach((b) => {
    b.onclick = async () => {
      const e = list.find((x) => x.id === b.dataset.edel);
      if (!(await confirmModal(`"${e.title}" 일정을 삭제할까요? 팀원 모두의 달력에서 사라져요.`, '삭제'))) return;
      await withBusy(async () => {
        try {
          const { error } = await sb.rpc('delete_team_event', { p_id: e.id });
          if (error) throw error;
          await loadTeamAndMonth(); renderApp(); await openEventsSheet();
          toast('일정을 삭제했어요');
        } catch (err) { toastErr(err); }
      });
    };
  });
  sh.querySelector('#evf')?.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    if (f.get('end') < f.get('start')) return toast('끝나는 날이 시작일보다 빨라요');
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('save_team_event', {
          p_id: editing?.id || null, p_title: f.get('title'), p_start: f.get('start'), p_end: f.get('end'),
          p_color: f.get('color'), p_note: f.get('note'),
          p_all_day: f.get('allday') === 'on', p_off_weekends: false,
        });
        if (error) throw error;
        await loadTeamAndMonth(); renderApp(); await openEventsSheet();
        toast(editing ? '일정을 수정했어요' : '팀 일정을 추가했어요');
      } catch (err) { toastErr(err); }
    });
  });
}

// ---------- 대근 집계 (16일 ~ 다음 달 15일) ----------
function coverPeriod(iso, shift = 0) {
  const d = S.fromISO(iso);
  const m = d.getMonth() - (d.getDate() < 16 ? 1 : 0) + shift;
  return { start: S.toISO(new Date(d.getFullYear(), m, 16)), end: S.toISO(new Date(d.getFullYear(), m + 1, 15)) };
}
/** 앱에서 확정된 대근 + 쉬는 날 근무로 직접 입력한 것(압대 등) */
async function loadCoverCounts(per) {
  const { data, error } = await sb.from('day_overrides').select('user_id,work_date,shift,is_cover')
    .eq('team_id', state.team.id).in('shift', ['D', 'N']).gte('work_date', per.start).lte('work_date', per.end);
  if (error) throw error;
  return coverCountsFrom(data);
}
function coverCountsFrom(data) {
  const map = new Map();
  map.days = [];
  for (const o of data || []) {
    const jo = joAt(o.user_id, o.work_date);
    if (!o.is_cover && (!jo || S.baseShift(teamFor(o.user_id), jo, o.work_date) !== 'O')) continue;
    map.days.push(o);
    const r = map.get(o.user_id) || { n: 0, d: 0, nt: 0, app: 0 };
    r.n++; if (o.shift === 'D') r.d++; else r.nt++; if (o.is_cover) r.app++;
    map.set(o.user_id, r);
  }
  return map;
}
async function openCoverStatsSheet(shift = 0, jo = '', view = 'list') {
  const per = coverPeriod(todayISO(), shift);
  let counts;
  try { counts = shift === 0 ? state.coverCounts : await loadCoverCounts(per); } catch (e) { return toastErr(e); }
  const rows = shiftMembers().filter((mm) => !jo || curJo(mm) === jo)
    .map((mm) => ({ mm, c: counts.get(mm.user_id) || { n: 0, d: 0, nt: 0, app: 0 } }))
    .sort((a, b) => b.c.n - a.c.n || a.mm.display_name.localeCompare(b.mm.display_name, 'ko'));
  const max = Math.max(1, ...rows.map((r) => r.c.n));
  const total = rows.reduce((t, r) => t + r.c.n, 0);
  const avg = rows.length ? (total / rows.length).toFixed(1) : '0';
  const sh = openSheet(`
    <h3>📊 대근 집계</h3>
    <div class="month-nav"><button class="icon-btn" data-cs="-1" aria-label="이전 기간">${ICONS.prev}</button>
      <h2 class="cs-period">${md(per.start)} ~ ${md(per.end)}</h2>
      <button class="icon-btn" data-cs="1" aria-label="다음 기간">${ICONS.next}</button>
      ${shift ? '<button class="chip-btn" data-cs="0">이번</button>' : ''}</div>
    <div class="chips">${['', ...S.JOS].map((j) => `<button class="chip ${j === jo ? 'on' : ''}" data-csjo="${j}">${j ? `${j}조` : '전체'}</button>`).join('')}</div>
    <div class="seg sm"><button class="${view === 'list' ? 'on' : ''}" data-csview="list">사람별</button><button class="${view === 'cal' ? 'on' : ''}" data-csview="cal">달력</button></div>
    <p class="muted small-note">합계 ${total}회 · 1인 평균 ${avg}회${view === 'list' ? ' · 많은 순' : ' · 날짜를 누르면 그날 팀 달력'}</p>
    ${view === 'list' ? `<div class="cs-list">${rows.map(({ mm, c }) => `<div class="cs-row ${mm.user_id === state.user.id ? 'me' : ''}">
      <span class="cs-name">${esc(mm.display_name)} <small>${curJo(mm) ?? ''}</small></span>
      <span class="po-bar"><i style="width:${Math.round((c.n / max) * 100)}%"></i></span>
      <span class="cs-n"><span><b>${c.n}</b>회</span>${c.n ? `<small>주${c.d}·야${c.nt}</small>` : ''}</span></div>`).join('')}</div>`
      : coverCalendar(per, (counts.days || []).filter((o) => { const mm = state.memberMap.get(o.user_id); return mm && !mm.is_part && (!jo || curJo(mm) === jo); }))}
    <p class="note">앱에서 확정된 대근 + 쉬는 날 근무로 직접 입력한 것을 함께 셉니다.</p>
    <div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>`, { type: 'coverStats' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelectorAll('[data-cs]').forEach((b) => { b.onclick = () => openCoverStatsSheet(+b.dataset.cs === 0 ? 0 : shift + +b.dataset.cs, jo, view); });
  sh.querySelectorAll('[data-csjo]').forEach((b) => { b.onclick = () => openCoverStatsSheet(shift, b.dataset.csjo, view); });
  sh.querySelectorAll('[data-csview]').forEach((b) => { b.onclick = () => openCoverStatsSheet(shift, jo, b.dataset.csview); });
  sh.querySelectorAll('[data-csday]').forEach((b) => { b.onclick = () => { closeSheet(); goTeamDay(b.dataset.csday); }; });
}
/** 집계 기간(16일~15일) 달력: 날짜마다 대근한 사람 */
function coverCalendar(per, days) {
  const byDay = new Map();
  for (const o of days) { if (!byDay.has(o.work_date)) byDay.set(o.work_date, []); byDay.get(o.work_date).push(o); }
  const first = S.addDays(per.start, -S.fromISO(per.start).getDay());
  const n = S.daysBetween(first, per.end);
  const cells = [];
  for (let i = 0; i <= n + (6 - S.fromISO(per.end).getDay()); i++) {
    const iso = S.addDays(first, i);
    if (iso < per.start || iso > per.end) { cells.push('<span class="cc-cell empty"></span>'); continue; }
    const list = (byDay.get(iso) || []).sort((a, b) => a.shift.localeCompare(b.shift));
    const d = S.fromISO(iso);
    const label = d.getDate() === 1 || iso === per.start ? `${d.getMonth() + 1}/${d.getDate()}` : d.getDate();
    cells.push(`<button class="cc-cell ${iso === todayISO() ? 'today' : ''}" data-csday="${iso}">
      <span class="cc-d ${HOLIDAYS[iso] || d.getDay() === 0 ? 'sun' : d.getDay() === 6 ? 'sat' : ''}">${label}</span>
      ${list.slice(0, 3).map((o) => `<span class="cc-name s-${o.shift}">${esc(memberName(o.user_id))}</span>`).join('')}
      ${list.length > 3 ? `<span class="cc-more">+${list.length - 3}</span>` : ''}</button>`);
  }
  return `${WEEK_HEAD}<div class="cc-grid">${cells.join('')}</div>
    <p class="legend"><span class="cc-name s-D inline">주간</span> <span class="cc-name s-N inline">야간</span> 대근</p>`;
}

// ---------- 투표 (회식 참석 조사 등) ----------
const pollVotes = (id) => state.pollVotes.get(id) || [];
const pollOpen = (p) => !p.closed && (!p.deadline || p.deadline >= todayISO());
const pollTargets = (p) => activeMembers().filter((mm) => !p.target_jo || (!mm.is_part && curJo(mm) === p.target_jo));
const pollEligible = (p) => !p.target_jo || curJo(state.me) === p.target_jo;
const canManagePoll = (p) => p.created_by === state.user.id || isAdmin() || state.isOperator;
const myPick = (p) => pollVotes(p.id).filter((v) => v.user_id === state.user.id).map((v) => v.option_idx);
function pollSummary(p) {
  const votes = pollVotes(p.id);
  const voters = new Set(votes.map((v) => v.user_id));
  const targets = pollTargets(p);
  return {
    counts: p.options.map((_, i) => votes.filter((v) => v.option_idx === i).length),
    voters, targets, missing: targets.filter((mm) => !voters.has(mm.user_id)),
  };
}

async function loadPolls() {
  const { data, error } = await pollsQuery(state.team.id);
  if (error) throw error;
  const { polls, votes } = splitPolls(data);
  state.polls = polls;
  state.pollVotes = votes;
}

/** 팀 달력 위: 진행 중인 투표 */
function pollSection() {
  const open = state.polls.filter(pollOpen);
  const past = state.polls.length - open.length;
  const items = open.map((p) => {
    const s = pollSummary(p);
    const mine = myPick(p);
    const st = !pollEligible(p) ? `<span class="poll-st">${p.target_jo}조 대상</span>`
      : mine.length ? `<span class="poll-st done">✓ ${esc(mine.map((i) => p.options[i]).join(', '))}</span>`
        : '<span class="poll-st todo">미응답</span>';
    return `<button class="poll-chip ${pollEligible(p) && !mine.length ? 'todo' : ''}" data-action="poll" data-id="${p.id}">
      <span class="pc-top"><b>${esc(p.title)}</b>${st}</span>
      <small class="muted">${p.options.map((o, i) => `${esc(o)} ${s.counts[i]}`).join(' · ')}${s.missing.length ? ` · 미응답 ${s.missing.length}` : ''}</small></button>`;
  }).join('');
  return `<section class="ev-section"><div class="ev-head"><h4>🗳 투표</h4><span class="ev-btns">
      ${past ? `<button class="chip-btn" data-action="poll-past">지난 ${past}</button>` : ''}
      <button class="chip-btn" data-action="poll-new">+ 새 투표</button></span></div>
    ${items ? `<div class="req-list">${items}</div>` : ''}</section>`;
}
/** 날짜 시트: 그날로 잡힌 투표 */
function pollsLine(iso) {
  const ps = state.polls.filter((p) => p.event_date === iso);
  return ps.length ? `<div class="ev-lines">${ps.map((p) => {
    const s = pollSummary(p);
    return `<button class="ev-line poll-line" data-pid="${p.id}">🗳 <b>${esc(p.title)}</b>
      <span class="muted">${p.options.map((o, i) => `${esc(o)} ${s.counts[i]}`).join(' · ')} · 미응답 ${s.missing.length}</span></button>`;
  }).join('')}</div>` : '';
}

function openPollSheet(id) {
  const p = state.polls.find((x) => x.id === id);
  if (!p) { closeSheet(); toast('삭제된 투표예요'); return; }
  const s = pollSummary(p);
  const votes = pollVotes(p.id);
  const mine = new Set(myPick(p));
  const open = pollOpen(p);
  const can = open && pollEligible(p);
  const most = Math.max(1, ...s.counts);
  const names = (ids) => ids.map((u) => {
    const mm = state.memberMap.get(u);
    return `<span class="pname">${esc(mm?.display_name ?? '(나간 사람)')}${!p.target_jo && mm && curJo(mm) ? `<small>${curJo(mm)}</small>` : ''}</span>`;
  }).join('');
  const meta = [p.target_jo ? `${p.target_jo}조 대상` : '반 전체', p.event_date ? `📅 ${S.formatDay(p.event_date)}` : '',
    p.deadline ? `마감 ${md(p.deadline)}까지` : '', p.multi ? '여러 개 선택' : '', `만든 사람 ${memberName(p.created_by)}`].filter(Boolean).join(' · ');
  const help = !open ? '마감된 투표예요.' : !pollEligible(p) ? `${p.target_jo}조 대상이라 결과만 볼 수 있어요.`
    : p.multi ? '여러 개 고를 수 있어요. 누르면 바로 반영돼요.' : '누르면 바로 반영돼요. 다시 누르면 취소돼요.';
  const sh = openSheet(`
    <h3>🗳 ${esc(p.title)} ${open ? '' : '<span class="tag">마감</span>'}</h3>
    <p class="muted small-note">${esc(meta)}</p>
    ${p.note ? `<p class="poll-note">${esc(p.note)}</p>` : ''}
    <div class="poll-opts">${p.options.map((o, i) => {
      const ids = votes.filter((v) => v.option_idx === i).map((v) => v.user_id);
      return `<button class="poll-opt ${mine.has(i) ? 'on' : ''}" data-opt="${i}" ${can ? '' : 'disabled'}>
        <span class="po-top"><span class="po-check">${mine.has(i) ? '✓' : ''}</span><b>${esc(o)}</b><span class="po-n">${ids.length}명</span></span>
        <span class="po-bar"><i style="width:${Math.round((ids.length / most) * 100)}%"></i></span>
        ${ids.length ? `<span class="po-names">${names(ids)}</span>` : ''}</button>`;
    }).join('')}</div>
    <p class="muted small-note">${help}</p>
    ${s.missing.length ? `<div class="poll-missing"><div class="ev-head"><h4>미응답 ${s.missing.length}명 <small class="muted">/ 대상 ${s.targets.length}명</small></h4>
        <button class="chip-btn" data-pshare>명단 보내기</button></div>
        <div class="po-names">${names(s.missing.map((mm) => mm.user_id))}</div></div>`
      : `<p class="muted small-note">대상 ${s.targets.length}명 모두 응답했어요 🎉</p>`}
    ${canManagePoll(p) ? `<div class="row-btns"><button class="btn ghost sm" data-pedit>수정</button>
      <button class="btn ghost sm" data-pclose>${p.closed ? '다시 열기' : '마감'}</button>
      <button class="btn danger-ghost sm" data-pdel>삭제</button></div>` : ''}
    <div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>`, { type: 'poll', id });
  sh.querySelector('[data-close]').onclick = closeSheet;
  const after = async (msg) => { await loadPolls(); renderApp(); openPollSheet(p.id); if (msg) toast(msg); };
  sh.querySelectorAll('[data-opt]').forEach((b) => {
    b.onclick = () => withBusy(async () => {
      const i = +b.dataset.opt;
      const next = p.multi ? (mine.has(i) ? [...mine].filter((x) => x !== i) : [...mine, i]) : (mine.has(i) ? [] : [i]);
      try {
        const { error } = await sb.rpc('vote_poll', { p_poll: p.id, p_options: next });
        if (error) throw error;
        await after();
      } catch (e) { toastErr(e); }
    });
  });
  sh.querySelector('[data-pshare]')?.addEventListener('click', async () => {
    const text = `[${p.title}] 아직 투표 안 하신 분: ${s.missing.map((mm) => mm.display_name).join(', ')}\n앱 팀 달력에서 투표해 주세요!`;
    try {
      if (navigator.share) await navigator.share({ text });
      else { await navigator.clipboard.writeText(text); toast('명단을 복사했어요. 단톡방에 붙여 넣으세요'); }
    } catch { /* 공유 취소 */ }
  });
  sh.querySelector('[data-pedit]')?.addEventListener('click', () => openPollEditSheet(p.id));
  sh.querySelector('[data-pclose]')?.addEventListener('click', () => withBusy(async () => {
    try {
      const { error } = await sb.rpc('close_poll', { p_poll: p.id, p_closed: !p.closed });
      if (error) throw error;
      await after(p.closed ? '투표를 다시 열었어요' : '투표를 마감했어요');
    } catch (e) { toastErr(e); }
  }));
  sh.querySelector('[data-pdel]')?.addEventListener('click', async () => {
    if (!(await confirmModal(`"${p.title}" 투표를 삭제할까요? 결과도 함께 사라져요.`, '삭제'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('delete_poll', { p_poll: p.id });
        if (error) throw error;
        await loadPolls(); renderApp(); closeSheet(); toast('투표를 삭제했어요');
      } catch (e) { toastErr(e); }
    });
  });
}

function openPollEditSheet(editId = null) {
  const p = editId ? state.polls.find((x) => x.id === editId) : null;
  const locked = !!p && pollVotes(p.id).length > 0;
  const optRow = (o = '') => `<div class="memo-item"><input data-opt-in maxlength="20" value="${esc(o)}" placeholder="항목" ${locked ? 'disabled' : ''}>
    ${locked ? '' : '<button type="button" class="x-btn" data-odel aria-label="항목 삭제">✕</button>'}</div>`;
  const sh = openSheet(`
    <h3>🗳 ${p ? '투표 수정' : '새 투표'}</h3>
    <form id="pf" class="form">
      <label>제목 <small class="muted">최대 40자</small><input name="title" maxlength="40" required value="${esc(p?.title || '')}" placeholder="예: 12월 송년회 참석 조사"></label>
      <div class="field"><span class="field-label">항목 <em>2~6개</em></span>
        <div class="memo-list" id="popts">${(p ? p.options : ['참석', '불참']).map(optRow).join('')}</div>
        ${locked ? '<p class="note">이미 투표한 사람이 있어 항목은 바꿀 수 없어요.</p>' : '<button type="button" class="link-btn" data-oadd>+ 항목 추가</button>'}</div>
      <label class="check-row"><input type="checkbox" name="multi" ${p?.multi ? 'checked' : ''} ${locked ? 'disabled' : ''}> 여러 개 고르기 <small class="muted">날짜 정하기 등</small></label>
      <label>대상<select name="target"><option value="">반 전체</option>${S.JOS.map((j) => `<option value="${j}" ${p?.target_jo === j ? 'selected' : ''}>${j}조만</option>`).join('')}</select></label>
      <div class="two-col"><label>날짜 <small class="muted">선택</small><input type="date" name="event_date" value="${p?.event_date || ''}"></label>
        <label>마감일 <small class="muted">선택</small><input type="date" name="deadline" value="${p?.deadline || ''}"></label></div>
      <label>메모 <small class="muted">선택</small><input name="note" maxlength="300" value="${esc(p?.note || '')}" placeholder="예: 장소 ○○식당 · 회비 3만원"></label>
      <p class="note">날짜를 넣으면 팀 달력 그날을 눌렀을 때도 보여요.</p>
      <div class="row-btns"><button type="button" class="btn ghost" data-back>${p ? '돌아가기' : '닫기'}</button><button class="btn primary">${p ? '수정 저장' : '투표 올리기'}</button></div>
    </form>`, { type: 'pollEdit' });
  const list = sh.querySelector('#popts');
  sh.querySelector('[data-back]').onclick = () => (p ? openPollSheet(p.id) : closeSheet());
  sh.querySelector('[data-oadd]')?.addEventListener('click', () => {
    if (list.children.length >= 6) return toast('항목은 최대 6개예요');
    list.insertAdjacentHTML('beforeend', optRow());
    list.lastElementChild.querySelector('input').focus();
  });
  list.addEventListener('click', (e) => {
    const b = e.target.closest('[data-odel]');
    if (!b) return;
    if (list.children.length <= 2) return toast('항목은 2개 이상 필요해요');
    b.parentElement.remove();
  });
  sh.querySelector('#pf').onsubmit = async (ev) => {
    ev.preventDefault();
    const f = new FormData(ev.target);
    const options = locked ? p.options : [...list.querySelectorAll('[data-opt-in]')].map((i) => i.value.trim()).filter(Boolean);
    if (options.length < 2) return toast('항목을 2개 이상 적어 주세요');
    if (new Set(options).size !== options.length) return toast('같은 항목이 두 번 있어요');
    await withBusy(async () => {
      try {
        const { data, error } = await sb.rpc('save_poll', {
          p_id: p?.id || null, p_title: f.get('title'), p_options: options,
          p_multi: locked ? p.multi : f.get('multi') === 'on', p_target_jo: f.get('target') || null,
          p_event_date: f.get('event_date') || null, p_deadline: f.get('deadline') || null, p_note: f.get('note'),
        });
        if (error) throw error;
        await loadPolls(); renderApp(); openPollSheet(data);
        toast(p ? '투표를 수정했어요' : '투표를 올렸어요. 팀원에게 알림이 가요');
      } catch (e) { toastErr(e); }
    });
  };
}

function openPollListSheet() {
  const past = state.polls.filter((p) => !pollOpen(p));
  const sh = openSheet(`<h3>🗳 지난 투표 <small class="muted">최근 30일</small></h3>
    ${past.length ? `<div class="poll-past">${past.map((p) => {
      const s = pollSummary(p);
      return `<button class="poll-chip" data-pid="${p.id}"><span class="pc-top"><b>${esc(p.title)}</b><span class="poll-st">마감</span></span>
        <small class="muted">${p.options.map((o, i) => `${esc(o)} ${s.counts[i]}`).join(' · ')}</small></button>`;
    }).join('')}</div>` : '<p class="muted small-note">지난 투표가 없어요.</p>'}
    <div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>`, { type: 'pollList' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelectorAll('[data-pid]').forEach((b) => { b.onclick = () => openPollSheet(b.dataset.pid); });
}

// ---------- 탭 2: 팀 달력 ----------
function dayRequests(iso) {
  return state.requests.filter((r) => r.work_date === iso);
}

function viewTeam() {
  const { y, m } = state.ym;
  const today = todayISO();
  const ymKey = `${y}-${String(m + 1).padStart(2, '0')}`;
  const cells = S.monthGrid(y, m).map((iso) => {
    const duty = S.josOnDuty(state.team, iso);
    const reqs = dayRequests(iso);
    const open = reqs.filter((r) => r.status === 'open').length;
    const filled = reqs.filter((r) => r.status === 'filled').length;
    const assigned = reqs.filter((r) => r.status === 'assigned').length;
    const st = staffing(iso);
    const mine = shiftOf(state.me, iso);
    const dow = S.fromISO(iso).getDay();
    return `<button class="cell tcell ${iso === today ? 'today' : ''} ${iso.slice(0, 7) !== ymKey ? 'out' : ''}" data-action="team-day" data-iso="${iso}">
      ${cellHead(iso, dow, mine.shift === 'D' || mine.shift === 'N' ? `<i class="me-dot s-${mine.shift}"></i>` : '')}
      ${S.dayPeriodOn(state.team, iso)
        ? `<span class="duty">${duty.D.map((j) => `<i class="d${S.patternShift(state.team, j, iso) === 'N' ? ' conv' : ''}">${j}</i>`).join('')}</span>`
        : `<span class="duty"><i class="d${st?.D ? ' short' : ''}"${st?.D ? ` data-s="-${st.D}"` : ''}>${duty.D.join('')}</i><i class="n${st?.N ? ' short' : ''}"${st?.N ? ` data-s="-${st.N}"` : ''}>${duty.N.join('')}</i></span>`}
      ${open ? `<span class="pill open">대근${open}</span>` : assigned ? `<span class="pill assigned">지정${assigned}</span>` : filled ? `<span class="pill filled">확정${filled}</span>` : ''}
      ${eventStrip(iso)}
    </button>`;
  }).join('');
  const up = state.upcoming.slice(0, 8).map((r) => `<button class="req-chip" data-action="goto-req" data-iso="${r.work_date}">
      <b>${S.formatDay(r.work_date)}</b> ${S.SHIFT_INFO[r.shift].label} · ${r.kind === 'shortage' ? '인원부족' : esc(memberName(r.requester_id))}
      <span class="muted">지원 ${(state.volunteers.get(r.id) || []).length}</span></button>`).join('');
  return `<header class="top"><div><h1>팀 달력</h1>
      <p class="muted">${esc(state.team.factory_name)} · ${esc(state.team.ban_name)}반 · ${activeMembers().length}명</p></div>
      <span class="live" title="실시간 연결">● 실시간</span></header>
    <section class="ev-section"><div class="ev-head"><h4>🏭 팀 일정</h4>
      <button class="chip-btn" data-action="events">${canSchedule() ? '+ 관리' : '전체 보기'}</button></div>
      ${state.events.length ? `<div class="req-list">${state.events.map((e) => `<span class="ev-chip" style="border-color:${e.color}">
        <i style="background:${e.color}"></i>${esc(e.title)} <small>${md(e.start_date)}${e.end_date !== e.start_date ? `~${md(e.end_date)}` : ''}</small></span>`).join('')}</div>`
        : '<p class="muted small-note">이번 달 팀 일정이 없어요.</p>'}</section>
    ${pollSection()}
    <section class="upcoming"><div class="ev-head"><h4 class="${up ? 'open-h' : 'muted-h'}">${up ? `대근 필요 ${state.upcoming.length}건` : '대근이 필요한 휴가가 없어요'}</h4>
      ${isAdmin() || isSuper() ? '<button class="chip-btn" data-action="cover-stats">📊 대근 집계</button>' : ''}</div>
      ${up ? `<div class="req-list">${up}</div>` : ''}</section>
    ${monthNav(state.ym, 'month')}
    ${WEEK_HEAD}
    <div class="grid team ${slideCls()}">${cells}</div>
    <p class="legend"><span class="duty inline"><i class="d"></i></span>${S.SHIFT_INFO.D.label} 조 <span class="duty inline"><i class="n"></i></span>${S.SHIFT_INFO.N.label} 조
      ${state.team.day_periods.some((p) => p.start_date <= S.monthRange(y, m).end && p.end_date >= S.monthRange(y, m).start) ? '<span class="duty inline"><i class="d conv"></i></span>야간조 일시 주간' : ''}
      <span class="pill open">대근</span>필요 <span class="pill assigned">지정</span>확인 대기 <span class="pill filled">확정</span>완료 <i class="me-dot split inline"></i>내 근무
      ${crewSize() ? `<span class="duty inline"><i class="d short" data-s="-1"></i></span>인원부족 (정원 ${crewSize()}명)` : ''}</p>`;
}

function openTeamSheet(iso) {
  const groups = { D: [], N: [], O: [], A: [] };
  for (const mem of shiftMembers()) {
    const s = shiftOf(mem, iso);
    if (!s.shift) continue;
    groups[S.ABSENCE.has(s.shift) ? 'A' : s.shift].push({ mem, ...s });
  }
  const reqs = dayRequests(iso);
  const myShift = shiftOf(state.me, iso).shift;
  const prevMine = shiftOf(state.me, S.addDays(iso, -1)).shift;
  const nextMine = shiftOf(state.me, S.addDays(iso, 1)).shift;

  const statusTag = (r) => (r.status === 'assigned'
    ? `<span class="tag assigned">지정 · ${esc(memberName(r.filled_by))} 확인 대기</span>`
    : `<span class="tag filled">대근 확정 · ${esc(memberName(r.filled_by))}</span>`);
  const reqCard = (r) => {
    const vols = state.volunteers.get(r.id) || [];
    const short = r.kind === 'shortage';
    const mineReq = !short && r.requester_id === state.user.id;
    const dutyJo = short ? S.josOnDuty(state.team, iso)[r.shift]?.[0] : null;
    // 인원부족: 그 근무 조 주임·파트장·운영자 / 휴가: 등록자·관리자
    const canManage = short ? (isSuper() || (isAdmin() && curJo(state.me) === dutyJo)) : (mineReq || isAdmin());
    // 직접 지정: 인원부족은 그 근무 조 주임, 휴가 대근은 관리자 (휴가 본인은 지정 불가)
    const canAssign = short ? canManage : (isAdmin() || isSuper());
    const iVol = vols.some((v) => v.user_id === state.user.id);
    let actions = '';
    if (r.status === 'open') {
      if (!mineReq) {
        if (iVol) actions += `<button class="btn ghost sm" data-req="unvol" data-id="${r.id}">지원 취소</button>`;
        else if (myShift === 'O' && !(short && isPart())) {
          const warn = (r.shift === 'D' && prevMine === 'N') ? '전날 야간 근무 직후예요'
            : (r.shift === 'N' && nextMine === 'D') ? '다음 날 주간 근무가 이어져요' : '';
          actions += `<button class="btn primary sm" data-req="vol" data-id="${r.id}">대근 지원</button>${warn ? `<span class="warn-text">${warn}</span>` : ''}`;
        } else actions += '<span class="muted">그날 근무가 있어 지원할 수 없어요</span>';
      }
      if (canAssign) actions += `<button class="btn ghost sm" data-assign="${r.id}">대근자 지정</button>`;
    } else if (r.status === 'assigned') {
      if (r.filled_by === state.user.id) actions += `<button class="btn primary sm" data-req="accept" data-id="${r.id}">확인</button><span class="warn-text">${esc(memberName(r.assigned_by))} 주임이 지정했어요</span>`;
      if (canAssign) actions += `<button class="btn ghost sm" data-req="cancelassign" data-id="${r.id}">지정 취소</button>`;
    } else if (r.status === 'filled' && (canManage || r.filled_by === state.user.id)) {
      actions += `<button class="btn ghost sm" data-req="unconfirm" data-id="${r.id}">확정 취소</button>`;
    }
    const volList = vols.length ? `<ul class="vols">${vols.map((v) => {
      const mm = state.memberMap.get(v.user_id);
      const confirmBtn = r.status === 'open' && canManage
        ? `<button class="btn primary sm" data-req="confirm" data-id="${r.id}" data-uid="${v.user_id}">${vols.length === 1 ? '승인' : '이 사람으로'}</button>` : '';
      const cnt = canManage ? (state.coverCounts.get(v.user_id)?.n ?? 0) : null;
      return `<li><span>${esc(mm?.display_name ?? '(나간 사람)')} <small>${joAt(v.user_id, iso) ?? ''}조${cnt !== null ? ` · 이번 기간 대근 ${cnt}회` : ''}</small></span>${confirmBtn}</li>`;
    }).join('')}</ul>` : (r.status === 'open' ? '<p class="muted small-note">아직 지원자가 없어요</p>' : '');
    const pickHint = r.status === 'open' && vols.length ? (canManage
      ? `<p class="muted small-note">${vols.length === 1 ? '지원자를 승인하면 대근이 확정돼요.' : `지원자 ${vols.length}명 중 넣을 사람을 골라 주세요.`}</p>`
      : `<p class="muted small-note">${short ? `${dutyJo}조 주임이` : '휴가 등록자나 관리자가'} 확정해요.</p>`) : '';
    if (short) {
      return `<div class="req-card short ${r.status}">
        <div class="req-head"><b>인원부족</b> <small>${dutyJo ?? ''}조</small> <span class="tag s-${r.shift}">${S.SHIFT_INFO[r.shift].label}</span>
          ${r.status === 'open' ? '<span class="tag open">지원 받는 중</span>' : statusTag(r)}</div>
        ${r.status === 'open' ? volList + pickHint : ''}
        ${actions ? `<div class="req-actions">${actions}</div>` : ''}
      </div>`;
    }
    const req = state.memberMap.get(r.requester_id);
    const absShift = state.overrides.get(okey(r.requester_id, iso))?.shift;
    const absLabel = S.ABSENCE.has(absShift) ? S.SHIFT_INFO[absShift].label : '휴가';
    return `<div class="req-card ${r.status}">
      <div class="req-head"><b>${esc(req?.display_name ?? '(나간 사람)')}</b> <small>${joAt(r.requester_id, iso) ?? ''}조</small>
        <span class="tag s-${r.shift}">${S.SHIFT_INFO[r.shift].label}</span><span class="tag s-${S.ABSENCE.has(absShift) ? absShift : 'V'}">${absLabel}</span>
        ${r.status === 'open' ? '<span class="tag open">대근 필요</span>' : statusTag(r)}</div>
      ${r.status === 'open' ? volList + pickHint : ''}
      ${actions ? `<div class="req-actions">${actions}</div>` : ''}
    </div>`;
  };
  const absReqs = reqs.filter((r) => r.kind !== 'shortage');
  const shortReqs = (k) => reqs.filter((r) => r.kind === 'shortage' && r.shift === k);

  const byJo = (list) => {
    const rows = S.JOS.map((jo) => {
      const ps = list.filter((x) => x.jo === jo && !x.extra);
      if (!ps.length) return '';
      return `<div class="jo-row"><span class="jo-tag">${jo}조</span>${ps.map((x) => `<span class="person ${x.mem.user_id === state.user.id ? 'me' : ''}">
        ${esc(x.mem.display_name)}${x.changed ? '<em>변경</em>' : ''}</span>`).join('')}</div>`;
    }).join('');
    const covers = list.filter((x) => x.extra);
    const coverRow = covers.length ? `<div class="jo-row cover-row"><span class="jo-tag cover">대근</span>${covers.map((x) => `<span class="person cover ${x.mem.user_id === state.user.id ? 'me' : ''}">
      ${esc(x.mem.display_name)}<small>${x.jo ?? ''}조</small></span>`).join('')}</div>` : '';
    return rows + coverRow || '<p class="muted small-note">없음</p>';
  };
  const st = staffing(iso);
  const canFill = !isPart() && myShift === 'O' && iso >= S.workDateNow();
  const shiftHead = (k) => {
    const cnt = groups[k].length;
    if (!st) return `<small class="muted">${cnt}명</small>`;
    return `<small class="muted">${cnt}/${crewSize()}명</small>${st[k] ? ` <span class="tag short">${st[k]}명 부족</span>` : ''}`;
  };
  const fillBtn = (k) => {
    const cards = shortReqs(k).map(reqCard).join('');
    // 이미 진행 중(지원 받는 중·지정)인 인원부족이 있으면 그 카드에서 처리
    if (!st?.[k] || shortReqs(k).some((r) => r.status === 'open' || r.status === 'assigned')) return cards;
    const canAssignShort = iso >= S.workDateNow() && (isSuper() || (isAdmin() && curJo(state.me) === duty[k]?.[0]));
    const warn = (k === 'D' && prevMine === 'N') ? '전날 야간 근무 직후예요' : (k === 'N' && nextMine === 'D') ? '다음 날 주간 근무가 이어져요' : '';
    const btns = (canFill ? `<button class="btn primary sm" data-fill="${k}">${S.SHIFT_INFO[k].label} 인원부족 대근 지원</button>` : '')
      + (canAssignShort ? `<button class="btn ghost sm" data-assign-short="${k}">대근자 지정</button>` : '');
    return btns ? `${cards}<div class="req-actions">${btns}${canFill && warn ? `<span class="warn-text">${warn}</span>` : ''}</div>` : cards;
  };

  const reqUserIds = new Set(absReqs.map((r) => r.requester_id));
  const otherVac = groups.A.filter((x) => !reqUserIds.has(x.mem.user_id));
  const duty = S.josOnDuty(state.team, iso);

  const sh = openSheet(`
    <h3>${S.formatDay(iso)}${holidayTag(iso)} <small class="muted">${S.dayPeriodOn(state.team, iso) ? `일시 주간 · 주간 ${duty.D.join('·')}조 (야간 없음)` : `주간 ${duty.D.join('')}조 · 야간 ${duty.N.join('')}조`}</small></h3>
    ${eventsLine(iso)}
    ${S.dayPeriodOn(state.team, iso) && groups.N.length ? '<p class="muted small-note">야간에 보이는 사람은 일시 주간을 아직 반영하지 않았거나 "그대로"를 고른 사람이에요.</p>' : ''}
    ${pollsLine(iso)}
    ${absReqs.length || otherVac.length ? `<section class="sec"><h4>자리 비움 · 대근</h4>
      ${absReqs.map(reqCard).join('')}
      ${otherVac.map((x) => `<div class="req-card plain"><b>${esc(x.mem.display_name)}</b> <small>${x.jo ?? ''}조</small> <span class="tag s-${x.shift}">${S.SHIFT_INFO[x.shift].label}</span> <span class="muted">쉬는 날이라 대근 불필요</span></div>`).join('')}
    </section>` : ''}
    <section class="sec"><h4>${shiftBadge('D')} ${S.SHIFT_INFO.D.label} ${S.SHIFT_INFO.D.time} ${shiftHead('D')}</h4>${byJo(groups.D)}${fillBtn('D')}</section>
    <section class="sec"><h4>${shiftBadge('N')} ${S.SHIFT_INFO.N.label} ${S.SHIFT_INFO.N.time} ${shiftHead('N')}</h4>${byJo(groups.N)}${fillBtn('N')}</section>
    <details class="sec"><summary><h4>${shiftBadge('O')} 휴무 <small class="muted">${groups.O.length}명</small></h4></summary>${byJo(groups.O)}</details>
    <div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>
  `, { type: 'team', iso });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelectorAll('[data-req]').forEach((b) => { b.onclick = () => reqAction(b.dataset.req, b.dataset.id, b.dataset.uid, iso); });
  sh.querySelectorAll('[data-pid]').forEach((b) => { b.onclick = () => openPollSheet(b.dataset.pid); });
  sh.querySelectorAll('[data-assign]').forEach((b) => {
    b.onclick = () => { const r = reqs.find((x) => x.id === b.dataset.assign); openAssignSheet(iso, r.shift, r); };
  });
  sh.querySelectorAll('[data-assign-short]').forEach((b) => { b.onclick = () => openAssignSheet(iso, b.dataset.assignShort, null); });
  sh.querySelectorAll('[data-fill]').forEach((b) => {
    b.onclick = async () => {
      const k = b.dataset.fill;
      if (!(await confirmModal(`${S.formatDay(iso)} ${S.SHIFT_INFO[k].label} 인원부족 대근에 지원할까요? 그 조 주임이 확정하면 내 달력에 "대근"으로 들어가요.`, '지원'))) return;
      await withBusy(async () => {
        try {
          const { error } = await sb.rpc('volunteer_shortage', { p_date: iso, p_shift: k });
          if (error) throw error;
          await loadMonth(); renderApp(); openTeamSheet(iso);
          toast('지원했어요. 주임이 확정하면 알려 드려요');
        } catch (e) { toastErr(e); }
      });
    };
  });
}

/** 대근자 지정: 그날 쉬는 반원을 이번 기간 대근 적은 순으로 */
function openAssignSheet(iso, shift, r) {
  const vols = new Set((r ? state.volunteers.get(r.id) || [] : []).map((v) => v.user_id));
  const list = shiftMembers().filter((mm) => mm.user_id !== r?.requester_id && shiftOf(mm, iso).shift === 'O')
    .map((mm) => ({ mm, n: state.coverCounts.get(mm.user_id)?.n ?? 0, vol: vols.has(mm.user_id) }))
    .sort((a, b) => b.vol - a.vol || a.n - b.n || a.mm.display_name.localeCompare(b.mm.display_name, 'ko'));
  const prev = S.addDays(iso, -1); const next = S.addDays(iso, 1);
  const sh = openSheet(`<h3>대근자 지정 <small class="muted">${S.formatDay(iso)} ${S.SHIFT_INFO[shift].label}</small></h3>
    <p class="muted small-note">${r?.kind === 'absence' || (r && r.requester_id) ? `${esc(memberName(r.requester_id))} 자리 · ` : '인원부족 · '}그날 쉬는 사람만 보여요. 이번 기간 대근 적은 순.</p>
    <p class="note">지원자나 <b>나 자신</b>을 고르면 바로 확정되고, 지원 안 한 사람을 고르면 그 사람이 <b>확인</b>을 눌러야 확정돼요.</p>
    ${list.length ? `<div class="assign-list">${list.map(({ mm, n, vol }) => {
      const p = shiftOf(mm, prev).shift; const nx = shiftOf(mm, next).shift;
      const warn = (shift === 'D' && p === 'N') ? '전날 야간' : (shift === 'N' && nx === 'D') ? '다음 날 주간' : '';
      return `<button class="assign-item" data-pick="${mm.user_id}"><span><b>${esc(mm.display_name)}</b> <small>${curJo(mm) ?? ''}조</small>
        ${mm.user_id === state.user.id ? '<em class="vol-tag">나</em>' : ''}${vol ? '<em class="vol-tag">지원함</em>' : ''}${warn ? `<em class="warn-tag">${warn}</em>` : ''}</span><span class="muted">대근 ${n}회</span></button>`;
    }).join('')}</div>` : '<p class="muted small-note">그날 쉬는 반원이 없어요.</p>'}
    <div class="row-btns"><button class="btn ghost block" data-back>돌아가기</button></div>`, { type: 'assign' });
  sh.querySelector('[data-back]').onclick = () => openTeamSheet(iso);
  sh.querySelectorAll('[data-pick]').forEach((b) => {
    b.onclick = async () => {
      const uid = b.dataset.pick; const self = uid === state.user.id; const vol = vols.has(uid) || self;
      const msg = self ? '내가 이 대근을 맡을까요? 바로 확정되고 내 달력에 "대근"으로 들어가요.'
        : vol ? `지원자 ${memberName(uid)}님으로 대근을 확정할까요?` : `${memberName(uid)}님을 대근자로 지정할까요? 그분이 확인을 누르면 확정돼요.`;
      if (!(await confirmModal(msg, vol ? '확정' : '지정'))) return;
      await withBusy(async () => {
        try {
          const { data, error } = r ? await sb.rpc('assign_cover', { p_request: r.id, p_user: uid })
            : await sb.rpc('assign_shortage', { p_date: iso, p_shift: shift, p_user: uid });
          if (error) throw error;
          await loadMonth(); renderApp(); openTeamSheet(iso);
          toast(data === 'filled' ? (self ? '내 대근으로 확정했어요' : `${memberName(uid)}님으로 확정했어요`) : `${memberName(uid)}님에게 지정했어요. 확인을 기다려요`);
        } catch (e) { toastErr(e); }
      });
    };
  });
}

async function reqAction(kind, id, uid, iso, { reopen = true } = {}) {
  if (kind === 'unconfirm' && !(await confirmModal('대근 확정을 취소할까요? 다시 "대근 필요"로 바뀝니다.', '확정 취소'))) return;
  if (kind === 'accept' && !(await confirmModal(`${S.formatDay(iso)} 대근을 확인할까요? 내 달력에 "대근"으로 들어가요.`, '확인'))) return;
  if (kind === 'cancelassign' && !(await confirmModal('지정을 취소할까요? 다시 "대근 필요"로 돌아가요.', '지정 취소'))) return;
  if (kind === 'confirm' && !(await confirmModal(`${memberName(uid)}님으로 대근을 확정할까요? 그분 달력에도 바로 "대근"으로 들어갑니다.`, '확정'))) return;
  const call = {
    vol: () => sb.rpc('volunteer_cover', { p_request: id }),
    unvol: () => sb.rpc('unvolunteer_cover', { p_request: id }),
    confirm: () => sb.rpc('confirm_cover', { p_request: id, p_user: uid }),
    unconfirm: () => sb.rpc('unconfirm_cover', { p_request: id }),
    accept: () => sb.rpc('accept_cover', { p_request: id }),
    cancelassign: () => sb.rpc('cancel_assignment', { p_request: id }),
  }[kind];
  if (kind === 'accept') rtSelfAccept = id;
  await withBusy(async () => {
    try {
      const { error } = await call();
      if (error) throw error;
      await loadMonth();
      renderApp();
      if (reopen) openTeamSheet(iso);
      toast({ vol: '대근 지원했어요', unvol: '지원을 취소했어요', confirm: '대근을 확정했어요', unconfirm: '확정을 취소했어요',
        accept: '대근을 확인했어요. 내 달력에 들어갔어요', cancelassign: '지정을 취소했어요' }[kind]);
    } catch (e) { toastErr(e); }
  });
}

// ---------- 탭 3: 내 정보 ----------
function viewInfoShell() {
  return '<div id="info-root"><div class="loading">불러오는 중…</div></div>';
}

async function fillInfo() {
  const root = document.getElementById('info-root');
  const { y, m } = state.infoYm;
  try {
    const yo = state.yearOverrides;
    if (!yo || yo.year !== y) await loadYear(y);
    else if (state.yearStale) { // 기존 숫자를 먼저 보여 주고 뒤에서 갱신
      state.yearStale = false;
      loadYear(y).then(() => { if (state.tab === 'info' && state.infoYm.y === y) fillInfo(); }, () => {});
    }
  } catch (e) { root.innerHTML = `<p class="muted">${esc(translateErr(e.message))}</p>`; return; }
  if (state.tab !== 'info') return;
  const map = state.yearOverrides.map;
  const pay = statMode() === 'pay';
  const { start, end } = pay ? payRange(y, m) : S.monthRange(y, m);
  const myJoAt = (iso) => joAt(state.user.id, iso);
  const myTeam = teamFor(state.user.id);
  const ms = S.periodStats(myTeam, myJoAt, start, end, map);
  const ys = pay ? S.periodStats(myTeam, myJoAt, `${y - 1}-12-16`, `${y}-12-15`, map)
    : S.periodStats(myTeam, myJoAt, `${y}-01-01`, `${y}-12-31`, map);
  const absTotal = ['V', 'E', 'H', 'T', 'R'].reduce((t, k) => t + ms.abs[k], 0);
  const absTile = `<div class="tile"><span class="muted">비근무</span><b>${absTotal}<small>일</small></b>
    <span class="abs-grid">${['V', 'E', 'H', 'R', 'T'].map((k) => `<span class="${ms.abs[k] ? '' : 'zero'}">${S.SHIFT_INFO[k].label} <b>${ms.abs[k]}</b></span>`).join('')}</span></div>`;
  const yearTile = `<div class="tile"><span class="muted">${y}년 누적${pay ? ` <small>(${y - 1}.12.16~12.15)</small>` : ''}</span>
    <span class="year-line">휴가 <b>${ys.vacation}</b>일</span><span class="year-line">대근 <b>${ys.cover}</b>회</span></div>`;
  const tile = (label, val, unit = '', sub = '') => `<div class="tile"><span class="muted">${label}</span><b>${val}<small>${unit}</small></b>${sub ? `<span class="sub">${sub}</span>` : ''}</div>`;

  const personBtn = (mm) => `<button class="person ${mm.user_id === state.user.id ? 'me' : ''}"
      ${(isAdmin() || isSuper()) && mm.user_id !== state.user.id ? `data-action="member" data-uid="${mm.user_id}"` : 'disabled'}>
      ${esc(mm.display_name)}${!mm.is_part && mm.role === 'admin' ? '<em>관리자</em>' : ''}${mm.can_schedule ? '<em>일정</em>' : ''}</button>`;
  const parts = activeMembers().filter((mm) => mm.is_part);
  const memberRows = (parts.length ? `<div class="jo-row part-row"><span class="jo-tag part">파트장</span>${parts.map(personBtn).join('')}</div>` : '')
    + [...S.JOS, null].map((jo) => {
      const ps = shiftMembers().filter((mm) => curJo(mm) === jo);
      return ps.length ? `<div class="jo-row"><span class="jo-tag">${jo ? `${jo}조` : '미설정'}</span>${ps.map(personBtn).join('')}</div>` : '';
    }).join('');

  const myPending = myPendingList();
  const install = isStandalone() ? '' : `<section class="card install-card" id="install"><h4>📲 홈 화면에 앱 추가</h4>${installGuide()}</section>`;

  root.innerHTML = `
    <header class="top"><div><h1>${esc(state.me.display_name)} <small>${joLabel(curJo(state.me))}</small></h1>
      <p class="muted">직번 ${esc(empOf(state.user))} · ${esc(state.team.factory_name)} · ${esc(state.team.ban_name)}반 ${isPart() ? '· 파트장' : isAdmin() ? '· 관리자' : ''}</p></div>
      <button class="chip-btn" data-action="edit-profile">수정</button></header>
    <section class="card jo-card">
      <div><h4>내 조 · ${joLabel(curJo(state.me))}</h4><p class="muted small-note">${joHistoryText(state.user.id)}</p></div>
      <button class="btn ghost sm" data-action="change-jo" data-uid="${state.user.id}">조 변경</button>
    </section>
    <div class="seg"><button class="${pay ? '' : 'on'}" data-action="stat-mode" data-mode="cal">달력 기준<small>1일~말일</small></button>
      <button class="${pay ? 'on' : ''}" data-action="stat-mode" data-mode="pay">15일 마감<small>16일~다음 달 15일</small></button></div>
    ${monthNav(state.infoYm, 'info-month', pay ? `${m + 1}월 정산 <small>${md(start)}~${md(end)}</small>` : null)}
    <div class="tiles">
      ${tile('총 근무', ms.workHours, '시간', `${ms.workDays}일`)}
      ${tile(`${S.SHIFT_INFO.D.label} / ${S.SHIFT_INFO.N.label}`, `${ms.day} / ${ms.night}`, '회')}
      ${tile('야간 시간 (22~06시)', ms.nightHours, '시간')}
      ${tile('대근', ms.cover, '회', `${ms.coverHours}시간`)}
      ${absTile}
      ${yearTile}
    </div>
    <p class="note">근무표 기준 <b>참고용</b> 계산입니다 (${S.SHIFT_INFO.D.label} ${S.SHIFT_INFO.D.time} ${S.SHIFT_INFO.D.hours}시간, ${S.SHIFT_INFO.N.label} ${S.SHIFT_INFO.N.time} ${S.SHIFT_INFO.N.hours}시간 · 야간수당 22~06시). 연장근무·실제 급여와 다를 수 있어요. 대근은 확정된 대근 + 쉬는 날 근무를 셉니다.</p>

    ${install}
    <section class="card">
      <h4>👨‍👩‍👧 가족 공유 <small class="muted">보기 전용</small></h4>
      <p class="muted small-note">가족이 로그인 없이 <b>내 근무 달력만</b> 볼 수 있어요. 메모·휴가 사유·팀원 정보는 안 보여요.
        링크는 <b>1회용</b> — 처음 연 기기 1대만 연결되고, 3일 안에 안 열면 만료돼요.</p>
      <div id="fam-list" class="fam-list">${famListHtml || '<span class="muted small-note">불러오는 중…</span>'}</div>
      <button class="btn primary block" data-action="family-link">가족 공유 링크 만들기</button>
    </section>
    <section class="card">
      <h4>팀 초대 코드</h4>
      <div class="code-row"><code class="invite">${esc(state.team.invite_code)}</code>
        <button class="btn primary sm" data-action="copy-code">공유</button></div>
      <p class="muted small-note">같은 공장·같은 반 동료에게만 보내 주세요.</p>
    </section>
    ${myPending.length ? `<section class="card pending-card"><h4>가입 승인 대기 ${myPending.length}명</h4>
      <p class="muted small-note">${isSuper() ? '모든 조의 신청을 승인할 수 있어요.' : `${curJo(state.me)}조 신청만 보여요.`} 같은 반 동료가 맞는지 이름을 확인해 주세요.</p>
      ${myPending.map((mm) => `<div class="pending-row"><span><b>${esc(mm.display_name)}</b> <small class="jo-tag">${memberJo(mm) ? `${memberJo(mm)}조` : '조 미선택'}</small>
        <small class="muted">신청 ${S.formatDay(S.toISO(new Date(mm.created_at)))}</small></span>
        <span><button class="btn ghost sm" data-action="reject" data-uid="${mm.user_id}">거절</button>
        <button class="btn primary sm" data-action="approve" data-uid="${mm.user_id}">승인</button></span></div>`).join('')}
    </section>` : ''}
    <section class="card"><h4>팀원 ${activeMembers().length}명 ${isAdmin() || isSuper() ? '<small class="muted">이름을 누르면 관리</small>' : ''}</h4>${memberRows}</section>
    ${state.isOperator ? '<button class="btn primary block" data-action="operator">운영자 메뉴 (전체 팀 · 관리자 초대)</button>' : ''}
    <button class="btn ghost block" data-action="custom-types">내 근무 타입 관리 (커스텀)</button>
    ${isAdmin() ? '<button class="btn ghost block" data-action="team-settings">팀 설정 (공장·반·근무 기준)</button>' : ''}
    <button class="btn ghost block" data-action="logout-others">다른 기기 모두 로그아웃</button>
    <div class="row-btns"><button class="btn ghost" data-action="logout">로그아웃</button>
      <button class="btn danger-ghost" data-action="leave">팀 나가기</button></div>
    <p class="muted center small-note">교대달력 · 광고 없음</p>`;
  loadFamilyList();
}

async function shareCode() {
  const text = `교대달력 ${state.team.factory_name} ${state.team.ban_name}반 초대 코드: ${state.team.invite_code}\n${location.origin}${location.pathname}`;
  try {
    if (navigator.share) await navigator.share({ title: '교대달력 초대', text });
    else { await navigator.clipboard.writeText(text); toast('초대 문구를 복사했어요'); }
  } catch (e) { if (e?.name !== 'AbortError') toast('복사하지 못했어요. 코드를 직접 알려 주세요'); }
}

async function installApp() {
  const p = state.installPrompt;
  if (!p) return;
  p.prompt();
  await p.userChoice.catch(() => null);
  state.installPrompt = null;
  renderApp();
}

function openProfileSheet() {
  const sh = openSheet(`<h3>내 정보 수정</h3>
    <form class="form" id="pf">
      <label>이름<input name="name" maxlength="20" value="${esc(state.me.display_name)}" required></label>
      <p class="note">조는 <b>조 변경</b>에서 바꿔 주세요 (적용 시작일과 함께 기록돼요).</p>
      <div class="row-btns"><button type="button" class="btn ghost" data-close>취소</button><button class="btn primary">저장</button></div>
    </form>`, { type: 'profile' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelector('#pf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('update_my_profile', { p_display_name: f.get('name') });
        if (error) throw error;
        closeSheet();
        await refresh({ team: true });
        toast('저장했어요');
      } catch (err) { toastErr(err); }
    });
  };
}

function openTeamSettingsSheet() {
  const t = todayISO();
  const w2 = state.team.pattern === 'weekly2';
  const curPos = w2 ? (S.weekParity(state.team, 'A', t) === 'D' ? 0 : 1)
    : ((state.team.a_pos + S.daysBetween(state.team.anchor_date, t)) % 8 + 8) % 8;
  const sh = openSheet(`<h3>팀 설정</h3>
    <form class="form" id="tf">
      <label>공장 이름<input name="factory" maxlength="40" value="${esc(state.team.factory_name)}" required></label>
      ${banField(state.team.ban_name)}
      ${w2 ? `<label>근무 기준 보정 <small class="muted">격주 2교대 · 이번 주 A조 근무</small><select name="apos">
          <option value="0" ${curPos === 0 ? 'selected' : ''}>일근</option><option value="1" ${curPos === 1 ? 'selected' : ''}>이근</option></select></label>`
        : `<label>근무 기준 보정 <small class="muted">평소엔 바꿀 필요 없음 · 오늘 A조 근무</small><select name="apos">${posOptions(curPos)}</select></label>
      <p class="note preview">${previewFor({ anchor_date: t, a_pos: curPos })}</p>`}
      <label>조별 정원 <small class="muted">비워 두면 인원부족 표시 안 함</small>
        <input type="number" name="crew" min="1" max="30" inputmode="numeric" value="${state.team.crew_size ?? ''}" placeholder="예: 8"></label>
      <p class="note">지금 앱 가입 인원: ${S.JOS.map((j) => `${j}조 ${shiftMembers().filter((mm) => curJo(mm) === j).length}명`).join(' · ')}<br>
        <b>조원이 모두 가입한 뒤에</b> 켜 주세요. 가입 안 한 사람은 빈자리로 계산돼요.</p>
      <div class="row-btns"><button type="button" class="btn ghost" data-newcode>초대 코드 새로 만들기</button></div>
      <div class="row-btns"><button type="button" class="btn ghost" data-close>취소</button><button class="btn primary">저장</button></div>
    </form>`, { type: 'settings' });
  const form = sh.querySelector('#tf');
  wireBanField(form);
  const sel = form.querySelector('select[name=apos]');
  if (!w2) sel.onchange = () => { form.querySelector('.preview').innerHTML = previewFor({ anchor_date: t, a_pos: +sel.value }); };
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelector('[data-newcode]').onclick = async () => {
    if (!(await confirmModal('초대 코드를 새로 만들까요? 기존 코드로는 더 이상 참여할 수 없어요.', '새로 만들기'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('regenerate_invite_code');
        if (error) throw error;
        closeSheet();
        await refresh({ team: true });
        toast('새 초대 코드를 만들었어요');
      } catch (err) { toastErr(err); }
    });
  };
  form.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    const ban = banValue(f);
    if (!ban) return toast('반 이름을 입력해 주세요');
    if (+f.get('apos') !== curPos && !(await confirmModal('근무 기준을 바꾸면 팀 전체 근무표가 바뀝니다. 계속할까요?', '변경'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('update_team_settings', {
          p_factory: f.get('factory'), p_ban: ban, p_anchor: t, p_a_pos: +f.get('apos'),
        });
        if (error) throw error;
        const crew = f.get('crew') ? +f.get('crew') : null;
        if (crew !== (state.team.crew_size ?? null)) {
          const r = await sb.rpc('set_crew_size', { p_size: crew });
          if (r.error) throw r.error;
        }
        closeSheet();
        await refresh({ team: true });
        toast('팀 설정을 저장했어요');
      } catch (err) { toastErr(err); }
    });
  };
}

function joHistoryText(uid) {
  const h = state.joHist.get(uid) || [];
  if (!h.length) return '조가 아직 설정되지 않았어요';
  return h.map((x, i) => {
    const from = x.effective_from <= '2000-01-01' ? '처음' : S.formatDay(x.effective_from).split(' ')[0];
    const next = h[i + 1];
    const to = next ? `~${S.formatDay(S.addDays(next.effective_from, -1)).split(' ')[0]}` : '~현재';
    return `${x.jo}조 ${from}${to}`;
  }).join(' → ');
}

function openJoSheet(uid) {
  const mm = state.memberMap.get(uid);
  if (!mm) return;
  const self = uid === state.user.id;
  const t = todayISO();
  const cur = curJo(mm);
  const sh = openSheet(`<h3>${self ? '내 조 변경' : `${esc(mm.display_name)} 조 변경`}</h3>
    <p class="muted small-note">지금: ${joLabel(cur)} · ${joHistoryText(uid)}</p>
    <form class="form" id="jf">
      <div class="field"><span class="field-label">새 조</span>${joSelect('jo', '')}</div>
      <label>언제부터<input type="date" name="from" value="${t}" required></label>
      <p class="note">이 날부터 새 조 근무표가 적용돼요. <b>이전 근무 기록은 그대로</b> 남습니다.
        이 날 이후의 휴가·대근은 새 근무에 맞게 자동 정리돼요 (예: 새 조로 근무일이 된 날의 대근은 해제).</p>
      <div class="row-btns"><button type="button" class="btn ghost" data-close>취소</button><button class="btn primary">변경</button></div>
    </form>`, { type: 'jo' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelector('#jf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const jo = f.get('jo');
    const from = f.get('from');
    if (!jo) return toast('새 조를 선택해 주세요');
    if (!(await confirmModal(`${S.formatDay(from)}부터 ${jo}조로 바꿀까요?`, '변경'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('set_member_jo', { p_user: self ? null : uid, p_jo: jo, p_from: from });
        if (error) throw error;
        closeSheet();
        await refresh({ team: true });
        toast(`${S.formatDay(from)}부터 ${jo}조로 바꿨어요`);
      } catch (err) { toastErr(err); }
    });
  };
}

// ---------- 운영자 메뉴 ----------
// 격주 2교대(일근·이근) 팀 만들기 — DB(team_pattern_weekly2) 적용 후 true 로
const WEEKLY2_ENABLED = false;

async function openOperatorSheet() {
  let teams = [];
  try {
    const { data, error } = await sb.rpc('op_teams');
    if (error) throw error;
    teams = data || [];
  } catch (e) { return toastErr(e); }
  const appUrl = `${location.origin}${location.pathname}`;
  const sh = openSheet(`
    <h3>운영자 메뉴</h3>
    <p class="muted small-note">관리자 초대 코드는 <b>1회용</b>이에요. 받은 사람이 가입하면 바로 그 반의 관리자가 되고, 코드는 사라집니다.</p>
    ${teams.map((t) => `<div class="op-team">
      <div class="op-head"><b>${esc(t.factory_name)} · ${esc(t.ban_name)}반</b>
        <span class="muted">${t.active_count}명${t.pending_count ? ` · 대기 ${t.pending_count}` : ''}</span></div>
      <p class="muted small-note">관리자: ${esc(t.admins || '없음')}</p>
      <div class="op-codes">
        <span>일반 초대 <code>${esc(t.invite_code)}</code></span>
        <span>관리자 초대 ${t.admin_invite_code ? `<code class="admin">${esc(t.admin_invite_code)}</code>` : '<em class="muted">없음</em>'}</span>
      </div>
      <div class="row-btns">
        <button class="btn ghost sm" data-newadmin="${t.id}">${t.admin_invite_code ? '관리자 코드 재발급' : '관리자 코드 발급'}</button>
        ${t.admin_invite_code ? `<button class="btn primary sm" data-shareadmin="${t.id}">관리자 코드 공유</button>` : ''}
      </div></div>`).join('')}
    <form id="opf" class="form ctype-form">
      <h4>새 팀(반) 만들기</h4>
      <p class="muted small-note">운영자는 새 팀에 들어가지 않아요. 만든 뒤 관리자 초대 코드를 그 반 주임에게 보내 주세요.</p>
      ${teamFields()}
      ${WEEKLY2_ENABLED ? `<label>근무 방식<select name="pattern">
        <option value="4x2">4조 2교대 (주주휴휴야야휴휴 · 주간 07~19 / 야간 19~07)</option>
        <option value="weekly2">격주 2교대 (일근 07:00~15:30 / 이근 15:30~01:00 · 토·일·공휴일 휴무)</option></select></label>
      <div class="w2-fields hidden"><label>이번 주 A조 근무<select name="w2"><option value="0">일근</option><option value="1">이근</option></select></label>
        <p class="note">혼자 쓰는 분은 가입할 때 <b>A조</b>를 고르면 돼요. 한 주씩 일근·이근이 번갈아 나와요.</p></div>` : ''}
      <div class="row-btns"><button type="button" class="btn ghost" data-close>닫기</button><button class="btn primary">팀 만들기</button></div>
    </form>`, { type: 'operator' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  wireBanField(sh.querySelector('#opf'));
  sh.querySelector('#opf select[name=pattern]')?.addEventListener('change', (e) => sh.querySelector('.w2-fields').classList.toggle('hidden', e.target.value !== 'weekly2'));
  const share = async (t, code) => {
    const text = `교대달력 ${t.factory_name} ${t.ban_name}반 관리자 초대 코드: ${code}\n(1회용 · 이 코드로 가입하면 바로 관리자가 됩니다)\n${appUrl}`;
    try {
      if (navigator.share) await navigator.share({ title: '교대달력 관리자 초대', text });
      else { await navigator.clipboard.writeText(text); toast('관리자 초대 문구를 복사했어요'); }
    } catch (e) { if (e?.name !== 'AbortError') toast('복사하지 못했어요. 코드를 직접 알려 주세요'); }
  };
  sh.querySelectorAll('[data-shareadmin]').forEach((b) => {
    b.onclick = () => { const t = teams.find((x) => x.id === b.dataset.shareadmin); share(t, t.admin_invite_code); };
  });
  sh.querySelectorAll('[data-newadmin]').forEach((b) => {
    b.onclick = async () => {
      const t = teams.find((x) => x.id === b.dataset.newadmin);
      if (t.admin_invite_code && !(await confirmModal('새로 발급하면 이전 관리자 코드는 쓸 수 없게 돼요. 계속할까요?', '재발급'))) return;
      await withBusy(async () => {
        try {
          const { error } = await sb.rpc('op_new_admin_code', { p_team: t.id });
          if (error) throw error;
          await openOperatorSheet();
          toast('관리자 초대 코드를 발급했어요');
        } catch (e) { toastErr(e); }
      });
    };
  });
  sh.querySelector('#opf').onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const ban = banValue(f);
    if (!ban) return toast('반 이름을 입력해 주세요');
    await withBusy(async () => {
      try {
        const w2 = WEEKLY2_ENABLED && f.get('pattern') === 'weekly2';
        const args = {
          p_factory: f.get('factory'), p_ban: ban,
          p_anchor: w2 ? todayISO() : COMPANY_ANCHOR.anchor_date, p_a_pos: w2 ? +f.get('w2') : COMPANY_ANCHOR.a_pos,
        };
        if (w2) args.p_pattern = 'weekly2'; // 격주 2교대 DB 적용 전에는 보내지 않음
        const { error } = await sb.rpc('op_create_team', args);
        if (error) throw error;
        await openOperatorSheet();
        toast(`${ban}반을 만들었어요. 관리자 코드를 주임에게 보내 주세요`, null, 6000);
      } catch (err) { toastErr(err); }
    });
  };
}

function openMemberSheet(uid) {
  const mm = state.memberMap.get(uid);
  if (!mm) return;
  const canRemove = canManageMember(mm);
  const canRole = isAdmin() && (!mm.is_part || state.isOperator);
  const sh = openSheet(`<h3>${esc(mm.display_name)} <small class="muted">${joLabel(curJo(mm))}${mm.is_part ? ' · 파트장' : ''}</small></h3>
    <p class="muted small-note">${joHistoryText(uid)}</p>
    ${!isSuper() ? `<p class="note">조 변경은 파트장만 할 수 있어요.${canRemove ? '' : ' 다른 조 반원이라 내보내기도 파트장만 할 수 있어요.'}</p>` : ''}
    <div class="stack">
      ${isSuper() ? '<button class="btn ghost block" data-jo>조 변경 (인사이동)</button>' : ''}
      ${state.isOperator ? `<button class="btn ghost block" data-part>${mm.is_part ? '파트장 해제' : '파트장 지정 (모든 조 승인 · 조 변경)'}</button>` : ''}
      ${isAdmin() || state.isOperator ? `<button class="btn ghost block" data-sched>${mm.can_schedule ? '팀 일정 관리 권한 회수' : '팀 일정 관리 권한 주기 (대수리 등 공통 일정)'}</button>` : ''}
      ${isAdmin() && !isPart() && mm.role !== 'admin' ? '<button class="btn primary block" data-transfer>관리자 넘기기 (나는 일반 팀원이 됨)</button>' : ''}
      ${canRole ? `<button class="btn ghost block" data-role>${mm.role === 'admin' ? '관리자 해제' : '관리자 추가 지정 (나도 관리자 유지)'}</button>` : ''}
      ${canRemove ? '<button class="btn danger-ghost block" data-remove>팀에서 내보내기</button>' : ''}
      <button class="btn ghost block" data-close>닫기</button>
    </div>`, { type: 'member' });
  sh.querySelector('[data-close]').onclick = closeSheet;
  sh.querySelector('[data-jo]')?.addEventListener('click', () => openJoSheet(uid));
  sh.querySelector('[data-part]')?.addEventListener('click', async () => {
    if (!mm.is_part && !(await confirmModal(`${mm.display_name}님을 파트장으로 지정할까요? 모든 조의 가입 승인과 조 변경을 할 수 있게 돼요.`, '지정'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('set_part_leader', { p_user: uid, p_allow: !mm.is_part });
        if (error) throw error;
        closeSheet(); await refresh({ team: true });
        toast(mm.is_part ? '파트장을 해제했어요' : `${mm.display_name}님이 파트장이 됐어요`);
      } catch (e) { toastErr(e); }
    });
  });
  sh.querySelector('[data-sched]')?.addEventListener('click', () => withBusy(async () => {
    try {
      const { error } = await sb.rpc('set_schedule_permission', { p_user: uid, p_allow: !mm.can_schedule });
      if (error) throw error;
      closeSheet(); await refresh({ team: true });
      toast(mm.can_schedule ? '일정 관리 권한을 회수했어요' : `${mm.display_name}님에게 팀 일정 관리 권한을 줬어요`);
    } catch (e) { toastErr(e); }
  }));
  sh.querySelector('[data-transfer]')?.addEventListener('click', async () => {
    if (!(await confirmModal(`${mm.display_name}님에게 관리자를 넘길까요? 나는 일반 팀원이 되고, 되돌리려면 새 관리자가 다시 지정해 줘야 해요.`, '넘기기'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('transfer_admin', { p_user: uid });
        if (error) throw error;
        closeSheet(); await refresh({ team: true }); toast(`${mm.display_name}님이 관리자가 됐어요`);
      } catch (e) { toastErr(e); }
    });
  });
  sh.querySelector('[data-role]')?.addEventListener('click', () => withBusy(async () => {
    try {
      const { error } = await sb.rpc('set_member_role', { p_user: uid, p_role: mm.role === 'admin' ? 'member' : 'admin' });
      if (error) throw error;
      closeSheet(); await refresh({ team: true }); toast('권한을 바꿨어요');
    } catch (e) { toastErr(e); }
  }));
  sh.querySelector('[data-remove]')?.addEventListener('click', async () => {
    if (!(await confirmModal(`${mm.display_name}님을 내보낼까요? 그분이 맡은 대근은 다시 "대근 필요"로 바뀝니다.`, '내보내기'))) return;
    await withBusy(async () => {
      try {
        const { error } = await sb.rpc('remove_member', { p_user: uid });
        if (error) throw error;
        closeSheet(); await refresh({ team: true }); toast('내보냈어요');
      } catch (e) { toastErr(e); }
    });
  });
}

async function leaveTeam() {
  if (!(await confirmModal('팀에서 나갈까요? 내 근무 변경·휴가 기록이 모두 삭제됩니다.', '나가기'))) return;
  await withBusy(async () => {
    try {
      const { error } = await sb.rpc('leave_team');
      if (error) throw error;
      teardown();
      renderOnboarding();
      toast('팀에서 나왔어요');
    } catch (e) { toastErr(e); }
  });
}

// ---------- 가족 보기 (로그인 없이 · 보기 전용) ----------
const FAM_KEY = 'familyViewer';
const fam = { ym: nowYM(), data: null, timer: null, loadedAt: null };
const getFamilyToken = () => { try { return localStorage.getItem(FAM_KEY); } catch { return null; } };
const setFamilyToken = (t) => { try { localStorage.setItem(FAM_KEY, t); } catch { /* 무시 */ } };
/** 이 기기에서 이미 연결한 1회용 링크 → 보기 토큰 (홈 화면 아이콘이 처음 링크 주소를 기억해도 바로 열리게) */
const FAM_LINKS = 'familyLinks';
const famLinks = () => { try { return JSON.parse(localStorage.getItem(FAM_LINKS) || '{}'); } catch { return {}; } };
const rememberFamLink = (link, viewer) => { try { localStorage.setItem(FAM_LINKS, JSON.stringify({ ...famLinks(), [link]: viewer })); } catch { /* 무시 */ } };
const inAppBrowser = () => /KAKAOTALK|NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent);
function deviceLabel() {
  const ua = navigator.userAgent;
  const os = /iphone|ipad/i.test(ua) ? '아이폰' : /android/i.test(ua) ? '안드로이드' : 'PC';
  const br = /SamsungBrowser/i.test(ua) ? '삼성 인터넷' : /CriOS|Chrome/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari' : '';
  return `${os} ${br}`.trim();
}

async function claimFamily(link) {
  // 이미 이 기기에서 연결한 링크면 묻지 않고 바로 달력
  const known = famLinks()[link];
  if (known) { setFamilyToken(known); return renderFamily(); }
  const existing = getFamilyToken();
  if (inAppBrowser()) {
    const isIOS = /iphone|ipad/i.test(navigator.userAgent);
    $app.innerHTML = authShell(`<h3 class="step">가족 달력 연결</h3>
      <div class="card form"><p class="note warn">이 링크는 <b>한 번만</b> 연결돼요. 카카오톡 안에서 열면 나중에 다른 브라우저나 홈 화면으로 옮길 수 없어서, 아직 연결하지 않았어요.</p>
      <p>화면의 <b>⋮(또는 ⋯) 메뉴</b> → <b>${isIOS ? 'Safari로 열기' : '다른 브라우저로 열기'}</b>를 눌러 주세요. 그 브라우저에서 연결됩니다.</p></div>`, true);
    return;
  }
  $app.innerHTML = authShell(`<h3 class="step">가족 근무 달력</h3>
    <div class="card form"><p>가족이 보낸 <b>보기 전용</b> 근무 달력이에요. 로그인은 필요 없어요.</p>
      <p class="note">이 링크는 <b>한 번만</b> 연결돼요. 앞으로 이 폰에서 볼 거라면 아래 버튼을 눌러 주세요.</p>
      <button class="btn primary block" data-claim>이 기기에서 달력 보기</button></div>`, true);
  // 버튼 확인은 미리보기(메신저가 몰래 여는 것)로 링크가 먼저 쓰이는 걸 막기 위함 — 이미 연결된 기기는 건너뜀
  if (!existing) await new Promise((resolve) => { $app.querySelector('[data-claim]').onclick = resolve; });
  $app.innerHTML = '<div class="center-screen"><div class="spinner"></div></div>';
  try {
    const { data, error } = await sb.rpc('claim_family_link', { p_token: link, p_label: deviceLabel() });
    if (error) throw error;
    setFamilyToken(data.viewer_token);
    rememberFamLink(link, data.viewer_token);
    history.replaceState(null, '', `${location.pathname}?fv=${data.viewer_token}`);
    await renderFamily();
    toast(`${data.name}님 근무 달력에 연결됐어요. ${/iphone|ipad/i.test(navigator.userAgent) ? '이 화면에서 공유 → 홈 화면에 추가' : '홈 화면에 추가'}해 두면 편해요`, null, 8000);
  } catch (e) {
    // 이미 쓴 링크인데 이 기기에 연결이 있으면(홈 화면 아이콘 등) 그냥 그 달력을 보여 줌
    if (existing) { rememberFamLink(link, existing); setFamilyToken(existing); return renderFamily(); }
    $app.innerHTML = authShell(`<h3 class="step">연결할 수 없어요</h3>
      <p class="note warn">${esc(translateErr(e.message || String(e)))}</p>
      ${getFamilyToken() ? '<button class="btn primary block" data-open>이 기기에 이미 연결된 달력 열기</button>' : ''}`, true);
    $app.querySelector('[data-open]')?.addEventListener('click', () => renderFamily());
  }
}

async function renderFamily() {
  state.family = true;
  const token = getFamilyToken();
  // 홈 화면 바로가기가 이 주소(보기 토큰 포함)로 만들어지게 — 아이폰은 홈 화면 앱 저장소가 Safari와 따로라서
  document.querySelector('link[rel=manifest]')?.remove();
  if (new URLSearchParams(location.search).get('fv') !== token) history.replaceState(null, '', `${location.pathname}?fv=${token}`);
  clearInterval(fam.timer);
  fam.timer = setInterval(() => { if (document.visibilityState === 'visible') loadFamily(); }, 60000);
  // 저장된 마지막 화면이 있으면 바로 그리고, 뒤에서 새로 받음
  let snap = null;
  try { snap = JSON.parse(localStorage.getItem(`famsnap:${token}`) || 'null'); } catch { /* 무시 */ }
  if (snap?.data && !fam.data) {
    fam.data = snap.data; fam.ym = snap.ym; fam.loadedAt = new Date(snap.at);
    drawFamily(); syncBadge('loading');
  } else {
    $app.innerHTML = '<div class="center-screen"><div class="spinner"></div></div>';
  }
  const ok = await loadFamily();
  syncBadge(ok === false && snap?.data ? 'offline' : null, snap?.at);
}

async function familyFetch(from, to) {
  const { data, error } = await sb.rpc('family_view', { p_viewer: getFamilyToken(), p_from: from, p_to: to });
  if (error) throw error;
  return data;
}

async function loadFamily() {
  const { y, m } = fam.ym;
  const wd = S.workDateNow();
  try {
    const g = S.gridRange(y, m);
    const data = await familyFetch(S.addDays(g.first, -1), S.addDays(g.last, 1));
    if (wd < S.addDays(g.first, -1) || S.addDays(wd, 1) > S.addDays(g.last, 1)) {
      const extra = await familyFetch(wd, S.addDays(wd, 1));
      data.overrides = [...data.overrides, ...extra.overrides];
    }
    fam.data = data;
    fam.loadedAt = new Date();
    try { localStorage.setItem(`famsnap:${getFamilyToken()}`, JSON.stringify({ at: Date.now(), ym: fam.ym, data })); } catch { /* 무시 */ }
    drawFamily();
  } catch (e) {
    const msg = translateErr(e.message || String(e));
    if (/연결이 끊겼|팀에 없어/.test(msg)) {
      clearInterval(fam.timer);
      $app.innerHTML = authShell(`<h3 class="step">볼 수 없어요</h3><p class="note warn">${esc(msg)}</p>
        <button class="btn ghost block" data-unlink>이 기기의 연결 정보 지우기</button>`, true);
      $app.querySelector('[data-unlink]').onclick = familyUnlink;
      try { localStorage.removeItem(`famsnap:${getFamilyToken()}`); } catch { /* 무시 */ }
    } else if (!fam.data) toast(msg);
    return false;
  }
}

function familyShift(iso) {
  const d = fam.data;
  const ov = d.overrides.find((o) => o.work_date === iso);
  return S.effectiveShift({ anchor_date: d.anchor_date, a_pos: d.a_pos, pattern: d.pattern || '4x2', day_periods: d.day_periods || [] }, S.joOn(d.jo_history, iso), iso, ov);
}

function drawFamily() {
  const d = fam.data;
  S.applyPattern(d.pattern);
  const { y, m } = fam.ym;
  const wd = S.workDateNow();
  const today = todayISO();
  const grid = S.monthGrid(y, m);
  const ymKey = `${y}-${String(m + 1).padStart(2, '0')}`;
  const cells = grid.map((iso) => {
    const s = familyShift(iso);
    return `<button class="cell ${iso === today ? 'today' : ''} ${iso.slice(0, 7) !== ymKey ? 'out' : ''}" data-fday="${iso}">${cellHead(iso, S.fromISO(iso).getDay())}${shiftBadge(s.shift, s.isCover)}</button>`;
  }).join('');
  const card = (label, iso) => {
    const s = familyShift(iso);
    return `<div class="today-item"><span class="muted">${label}</span>${shiftBadge(s.shift, s.isCover, 'lg')}
      <span class="t-time">${s.shift ? (S.SHIFT_INFO[s.shift].time || (S.ABSENCE.has(s.shift) ? S.SHIFT_INFO[s.shift].label : '쉬는 날')) : ''}</span></div>`;
  };
  const hhmm = fam.loadedAt ? `${String(fam.loadedAt.getHours()).padStart(2, '0')}:${String(fam.loadedAt.getMinutes()).padStart(2, '0')}` : '';
  $app.innerHTML = `<main class="view family">
    <header class="top"><div><h1>${esc(d.name)}님 <small>근무 달력</small></h1>
      <p class="muted">가족 보기 · ${esc(d.factory)} ${esc(d.ban)}반</p></div><span class="live">● 자동 갱신</span></header>
    ${installBanner()}
    <section class="today-card">${card(`오늘 ${S.formatDay(wd)}`, wd)}${card('내일', S.addDays(wd, 1))}</section>
    ${monthNav(fam.ym, 'fmonth')}
    ${WEEK_HEAD}
    <div class="grid mine rows-${grid.length / 7} ${slideCls()}">${cells}</div>
    <p class="muted center small-note">마지막 업데이트 ${hhmm} · 열어 두면 1분마다 새로고침
      <br><button class="link-btn" data-action="family-unlink">이 기기 연결 해제</button></p>
  </main>`;
}

function openFamilyDay(iso) {
  const s = familyShift(iso);
  const info = s.shift ? S.SHIFT_INFO[s.shift] : null;
  const sh = openSheet(`<h3>${S.formatDay(iso)}${holidayTag(iso)}</h3>
    <div class="fam-day">${shiftBadge(s.shift, s.isCover, 'lg')}
      <div><b>${s.isCover ? `대근 (${info.label})` : info ? info.label : '-'}</b><br><span class="muted">${info?.time || (S.ABSENCE.has(s.shift) ? '자리 비움' : '쉬는 날')}</span></div></div>
    <div class="row-btns"><button class="btn ghost block" data-close>닫기</button></div>`, { type: 'family' });
  sh.querySelector('[data-close]').onclick = closeSheet;
}

async function familyUnlink() {
  if (!(await confirmModal('이 기기에서 가족 달력 연결을 해제할까요? 다시 보려면 새 링크가 필요해요.', '해제'))) return;
  try { localStorage.removeItem(FAM_KEY); } catch { /* 무시 */ }
  clearInterval(fam.timer);
  state.family = false;
  history.replaceState(null, '', location.pathname);
  renderAuth();
}

// ---------- 근무자: 가족 공유 관리 ----------
let famListHtml = ''; // 다시 그릴 때 깜빡이지 않게 마지막 목록을 기억
async function loadFamilyList() {
  const el = document.getElementById('fam-list');
  if (!el) return;
  const { data, error } = await sb.rpc('list_family_viewers');
  if (error) { el.innerHTML = `<p class="muted small-note">${esc(translateErr(error.message))}</p>`; return; }
  const day = (t) => S.formatDay(S.toISO(new Date(t))).split(' ')[0];
  const viewers = data?.viewers || [];
  el.innerHTML = (viewers.length ? viewers.map((v) => `<div class="fam-row">
      <span>📱 ${esc(v.device_label || '기기')} <small class="muted">연결 ${day(v.created_at)}${v.last_seen_at ? ` · 최근 ${day(v.last_seen_at)}` : ''}</small></span>
      <button class="btn danger-ghost sm" data-action="family-revoke" data-id="${v.id}">끊기</button></div>`).join('')
    : '<p class="muted small-note">연결된 가족 기기가 없어요.</p>')
    + (data?.pending_links ? `<p class="small-note">아직 안 열린 링크 ${data.pending_links}개
      <button class="link-btn inline2" data-action="family-cancel">모두 취소</button></p>` : '');
  famListHtml = el.innerHTML;
}

async function familyAction(act, id) {
  // 확인 창은 로딩 막 밖에서 먼저 (안에서 열면 로딩 막에 가려 멈춘 것처럼 보임)
  if (act === 'family-revoke' && !(await confirmModal('이 기기의 연결을 끊을까요? 그 기기에서는 더 이상 내 달력을 볼 수 없어요.', '끊기'))) return;
  await withBusy(async () => {
    try {
      if (act === 'family-link') {
        const { data, error } = await sb.rpc('create_family_link');
        if (error) throw error;
        const url = `${location.origin}${location.pathname}?family=${data}`;
        const text = `${state.me.display_name}님의 교대 근무 달력(가족용)이에요.\n※ 1회용 링크: 처음 연 기기 1대에서만 열려요 (3일 안에).\n※ 카카오톡에서 받았다면 '다른 브라우저로 열기'로 열어 주세요.\n${url}`;
        try {
          if (navigator.share) await navigator.share({ title: '근무 달력 (가족용)', text });
          else { await navigator.clipboard.writeText(text); toast('가족 공유 링크를 복사했어요'); }
        } catch (e) { if (e?.name !== 'AbortError') { toast('공유하지 못했어요. 링크를 다시 만들어 주세요'); } }
      } else if (act === 'family-revoke') {
        const { error } = await sb.rpc('revoke_family_viewer', { p_id: id });
        if (error) throw error;
        toast('연결을 끊었어요');
      } else if (act === 'family-cancel') {
        const { error } = await sb.rpc('cancel_family_links');
        if (error) throw error;
        toast('안 열린 링크를 취소했어요');
      }
      await loadFamilyList();
    } catch (e) { toastErr(e); }
  });
}

// ---------- 홈 화면 추가 안내 ----------
function isStandalone() {
  return window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
}
const isSamsung = () => /SamsungBrowser/i.test(navigator.userAgent);
/** 지금 주소 그대로 크롬에서 열기 (크롬이 없으면 Play 스토어로 이동) */
function chromeIntentUrl() {
  const u = new URL(location.href);
  return `intent://${u.host}${u.pathname}${u.search}#Intent;scheme=https;package=com.android.chrome;end`;
}
function installBanner() {
  if (isStandalone() || installDismissed()) return '';
  if (isSamsung()) {
    return `<div class="install-banner"><span>📲 삼성 인터넷에선 홈 화면 추가가 잘 안 돼요. 크롬에서 추가해 주세요</span>
      <a class="chip-btn" href="${chromeIntentUrl()}">크롬으로 열기</a><button class="x-btn" data-action="install-dismiss" aria-label="닫기">✕</button></div>`;
  }
  return `<div class="install-banner"><span>📲 홈 화면에 추가하면 앱처럼 바로 열 수 있어요</span>
      <button class="chip-btn" data-action="install-guide">방법 보기</button><button class="x-btn" data-action="install-dismiss" aria-label="닫기">✕</button></div>`;
}
function installGuide() {
  const ua = navigator.userAgent;
  const isIOS = /iphone|ipad|ipod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (/KAKAOTALK/i.test(ua)) {
    return `<p class="note warn">카카오톡 안에서는 앱으로 추가할 수 없어요. 화면의 <b>⋮(또는 ⋯) 메뉴</b> →
      <b>${isIOS ? 'Safari로 열기' : '다른 브라우저로 열기'}</b>를 누른 뒤, 거기서 다시 추가해 주세요.</p>`;
  }
  if (/NAVER\(inapp|Instagram|FBAN|FBAV|Line\//i.test(ua)) {
    return '<p class="note warn">앱 안의 브라우저에서는 추가할 수 없어요. 메뉴에서 <b>다른 브라우저로 열기</b>를 눌러 주세요.</p>';
  }
  if (state.installPrompt) return '<button class="btn primary block" data-action="install">홈 화면에 설치</button>';
  if (isIOS) {
    return /CriOS/i.test(ua)
      ? '<p>주소창 오른쪽 <b>공유 버튼</b> → <b>홈 화면에 추가</b>를 누르세요.</p>'
      : '<p>Safari 아래쪽 <b>공유 버튼(□↑)</b> → 아래로 내려서 <b>홈 화면에 추가</b>를 누르세요.</p>';
  }
  if (isSamsung()) {
    return `<p class="note warn">삼성 인터넷은 홈 화면 추가가 잘 안 될 수 있어요. <b>크롬에서 열어서</b> 추가해 주세요.</p>
      <a class="btn primary block" href="${chromeIntentUrl()}">크롬으로 열기</a>
      <p class="muted small-note">크롬에서는 직번으로 한 번 더 로그인해야 해요. 크롬에서 ⋮ 메뉴 → <b>홈 화면에 추가</b>(또는 앱 설치).</p>`;
  }
  return '<p>Chrome 오른쪽 위 <b>⋮ 메뉴</b> → <b>홈 화면에 추가</b> (또는 <b>앱 설치</b>)를 누르세요.</p>';
}

// ---------- PWA ----------
function registerSW() {
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 등록 실패', e));
    // 새 버전 파일을 다 받으면 알려 줌 (다음에 켤 때 자동으로 새 버전)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (hadController) toast('새 버전이 있어요', { label: '새로고침', fn: () => location.reload() }, 12000);
    });
  }
}

// 아이폰 Safari는 user-scalable=no 를 무시 → 두 손가락 확대 제스처를 직접 막음
['gesturestart', 'gesturechange'].forEach((t) => document.addEventListener(t, (e) => e.preventDefault(), { passive: false }));
document.addEventListener('touchmove', (e) => { if (e.touches.length > 1) e.preventDefault(); }, { passive: false });

boot();
