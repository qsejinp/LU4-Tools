// LU4 Tools 실행 중인 사람 세기 (Cloudflare Worker + D1)  - made by DoZ
// 프로그램이 5분마다 /ping 으로 무작위 번호를 보내면, 최근 10분 안에 보낸 번호를 "지금 실행 중"으로 셉니다.
// 저장하는 것: 무작위 번호, 프로그램 종류, 버전, 캐릭터 이름(게임 창을 여러 개 켜면 여러 개), 그 PC에서 쓴 이름 기록, 처음/마지막 신호 시각, 날짜별 쓴 시간,
//   같은 집 PC를 묶기 위한 '집 구분 번호'(프로그램이 집 공유기 번호를 되돌리기 어렵게 바꿔 보낸 값을, 서버가 비밀키와 한 번 더 섞은 12글자.
//   공유기 번호와 접속 주소(IP)는 저장하지 않음)
// 캐릭터 이름은 /json?key=비밀키 로만 볼 수 있음(비밀키는 Cloudflare의 Secret 변수 VIEW_KEY)

const APPS = { chat: '채팅번역', meter: '사냥지표', patch: '한글패치' };
const LIVE_SEC = 600;              // 10분 안에 신호가 오면 실행 중
const KST = 9 * 3600;              // 한국 시간 기준으로 "오늘"
let ready = false;

async function init(db) {
  if (ready) return;
  await db.prepare(
    'CREATE TABLE IF NOT EXISTS pings (id TEXT NOT NULL, app TEXT NOT NULL, ver TEXT, first INTEGER, last INTEGER, PRIMARY KEY (id, app))'
  ).run();
  try { await db.prepare('ALTER TABLE pings ADD COLUMN name TEXT').run(); } catch (e) { /* 이미 있음 */ }
  // 한글패치 프로그램이 알려 주는 게임 버전(gv)과, 올려 둔 패치가 맞는 게임 버전(pv)
  try { await db.prepare('ALTER TABLE pings ADD COLUMN gv INTEGER').run(); } catch (e) { /* 이미 있음 */ }
  try { await db.prepare('ALTER TABLE pings ADD COLUMN pv INTEGER').run(); } catch (e) { /* 이미 있음 */ }
  // pd: 그 PC에 들어 있는 패치 내용 버전(한글패치 프로그램이 알림). perPcVer
  try { await db.prepare('ALTER TABLE pings ADD COLUMN pd TEXT').run(); } catch (e) { /* 이미 있음 */ }
  // 날짜별 사용 기록(한국 시간 날짜 번호): 어제/이번 주를 세기 위함
  await db.prepare('CREATE TABLE IF NOT EXISTS days (id TEXT NOT NULL, app TEXT NOT NULL, d INTEGER NOT NULL, PRIMARY KEY (id, app, d))').run();
  // 처음 한 번: 예전 기록(처음/마지막 신호 날짜)으로 채워 둠
  // 차단한 PC(고유 번호): 한글패치를 새로 받거나 다시 넣지 못하게
  await db.prepare('CREATE TABLE IF NOT EXISTS blocks (id TEXT PRIMARY KEY, t INTEGER)').run();
  // 한 사람의 PC 여러 대(집·회사)를 한 줄로 합쳐 보기 위한 표시. minePc
  await db.prepare('CREATE TABLE IF NOT EXISTS mine (id TEXT PRIMARY KEY, t INTEGER)').run();
  // 같은 집 묶기용 구분 번호 / PC별로 쓴 캐릭터 이름 기록
  try { await db.prepare('ALTER TABLE pings ADD COLUMN net TEXT').run(); } catch (e) { /* 이미 있음 */ }
  await db.prepare('CREATE TABLE IF NOT EXISTS names (id TEXT NOT NULL, name TEXT NOT NULL, last INTEGER, PRIMARY KEY (id, name))').run();
  // 접속 시간 통계: PC별 마지막 신호/이번 접속 시작 시각(seen), PC·날짜별 쓴 시간(초)(use)
  await db.prepare('CREATE TABLE IF NOT EXISTS seen (id TEXT PRIMARY KEY, last INTEGER, since INTEGER)').run();
  // 캐릭터별 쓴 시간(초): 가장 오래 쓴 이름을 그 PC의 대표 이름으로 보여 줌
  try { await db.prepare('ALTER TABLE names ADD COLUMN sec INTEGER DEFAULT 0').run(); } catch (e) { /* 이미 있음 */ }
  await db.prepare('CREATE TABLE IF NOT EXISTS use (id TEXT NOT NULL, d INTEGER NOT NULL, sec INTEGER NOT NULL, PRIMARY KEY (id, d))').run();
  // 지운 이름 목록: 예전 버전 프로그램이 짐작한 이름을 계속 다시 보내도 되살아나지 않게 함
  await db.prepare('CREATE TABLE IF NOT EXISTS delnames (id TEXT NOT NULL, name TEXT NOT NULL, t INTEGER, PRIMARY KEY (id, name))').run();
  // 같은 집 묶기: 공유기 기준 값(home). 예전에 접속 주소로 만들던 값(net)은 지움
  try { await db.prepare('ALTER TABLE pings ADD COLUMN home TEXT').run(); } catch (e) { /* 이미 있음 */ }
  // 혈맹원 명단 고침(추가·삭제): GitHub의 기본 명단에 더하거나 뺌. del=1 이면 명단에서 뺌. clanEdit
  await db.prepare('CREATE TABLE IF NOT EXISTS clan (k TEXT PRIMARY KEY, name TEXT NOT NULL, del INTEGER DEFAULT 0, t INTEGER)').run();
  // 같은 집 직접 묶기(공유기 값이 다르거나 없는 PC용): id -> 묶음 이름. houseSet
  await db.prepare('CREATE TABLE IF NOT EXISTS house (id TEXT PRIMARY KEY, g TEXT NOT NULL, t INTEGER)').run();
  // 디스코드 아이디 직접 입력(dname): PC 번호 -> 그 사람의 디스코드 아이디. 현황 프로그램에서 적어 넣음
  await db.prepare('CREATE TABLE IF NOT EXISTS dname (id TEXT PRIMARY KEY, d TEXT NOT NULL, t INTEGER)').run();
  // shareBoard: 디스코드 공유 캐릭터 현황판. 이름·직업·레벨과 '누가 언제부터 쓰는지'만 저장(계정 ID/비밀번호는 저장하지 않음)
  await db.prepare('CREATE TABLE IF NOT EXISTS share (k TEXT PRIMARY KEY, name TEXT NOT NULL, job TEXT, lv INTEGER, ord INTEGER, by TEXT, byid TEXT, t INTEGER)').run();
  // 읽는 줄 수 줄이기(rowSave): 날짜·마지막 신호 시각으로 바로 찾게 색인을 둠 -> 표 전체를 훑지 않음
  for (const sql of ['CREATE INDEX IF NOT EXISTS days_d ON days (d, app, id)', 'CREATE INDEX IF NOT EXISTS pings_last ON pings (last)', 'CREATE INDEX IF NOT EXISTS use_d ON use (d)', 'CREATE INDEX IF NOT EXISTS seen_last ON seen (last)', KV_SQL]) {
    try { await db.prepare(sql).run(); } catch (e) { /* 색인이 없어도 돌아감 */ }
  }
  ready = true;
}

// 계산해 둔 결과를 잠깐 보관(rowSave): 같은 화면을 30초마다 다시 열어도 표를 다시 읽지 않게. 서버 메모리 + kv 표(1줄 읽기)
const KV_SQL = 'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT, t INTEGER)';
const MEMO = new Map();
async function memo(db, k, ttl, now, fn) {
  const m = MEMO.get(k);
  if (m && now - m.t < ttl && now >= m.t) return m.v;
  try {
    const r = await db.prepare('SELECT v, t FROM kv WHERE k = ?1').bind(k).first();
    if (r && now - r.t < ttl && now >= r.t) { const v = JSON.parse(r.v); MEMO.set(k, { v, t: r.t }); return v; }
  } catch (e) { /* 보관 표를 못 읽으면 그냥 새로 계산 */ }
  const v = await fn();
  MEMO.set(k, { v, t: now });
  try { await db.prepare('INSERT OR REPLACE INTO kv (k, v, t) VALUES (?1, ?2, ?3)').bind(k, JSON.stringify(v), now).run(); } catch (e) {}
  return v;
}
// 관리(차단·이름 지우기 등)를 한 직후에는 보관해 둔 화면을 버림 -> 바로 반영
async function memoBust(db) {
  for (const k of [...MEMO.keys()]) if (k.startsWith('data:')) MEMO.delete(k);
  try { await db.prepare("DELETE FROM kv WHERE k LIKE 'data:%'").run(); } catch (e) {}
}

// 혈맹원 명단: GitHub의 기본 명단 + 서버에서 추가한 이름 - 서버에서 뺀 이름
const clanKey = n => String(n).trim().toLowerCase();
async function clanList(env) {
  let base = [];
  try {
    const cr = await fetch('https://raw.githubusercontent.com/qsejinp/LU4-Tools/main/clan_members.txt', { cf: { cacheTtl: 300 } });
    if (cr.ok) base = (await cr.text()).split(/\r?\n/).map(x => x.replace(/^\uFEFF/, '').trim()).filter(x => /^[A-Za-z0-9_]{2,24}$/.test(x));
  } catch (e) { /* 못 받으면 서버에 추가한 이름만 */ }
  const ed = (await env.DB.prepare('SELECT k, name, del, t FROM clan ORDER BY t').all()).results || [];
  const m = new Map(); for (const n of base) m.set(clanKey(n), n);
  for (const e of ed) { if (e.del) m.delete(e.k); else m.set(e.k, e.name); }
  return { list: [...m.values()], base: base.length, edits: ed.map(e => ({ name: e.name, del: e.del ? 1 : 0, t: e.t })) };
}

// 개인 상점 글자(Private Store - Sell 등)를 이름으로 잘못 읽은 것
const NOT_NAME = /privat|store|packag|^(sell|buy|sale)$/i;
const NAME_RE = /^[A-Za-z0-9_\uAC00-\uD7A3]{2,24}$/;
const HIST_SEC = 30 * 86400;       // PC별 이름 기록은 30일 동안 보여 줌
async function homeCode(h, env) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(h + '|' + (env.VIEW_KEY || 'lu4-live')));
  return [...new Uint8Array(buf)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
}
async function netCode(req, env) {
  const ip = req.headers.get('CF-Connecting-IP') || '';
  if (!ip) return '';
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(ip + '|' + (env.VIEW_KEY || 'lu4-live')));
  return [...new Uint8Array(buf)].slice(0, 6).map(b => b.toString(16).padStart(2, '0')).join('');
}

function esc(s) { return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }

// ---- 디스코드 공유 캐릭터 현황판(shareBoard) ----
const SHARE_SEED = [['oWCo', '워크', 52], ['oUUo', '블댄', 52], ['ZIC', '오버', 62], ['WITH', '소싱', 59]];
// 붙여 넣을 때 딸려 온 공백·줄바꿈·따옴표를 떼고 읽음
const dEnv = (env, k) => String(env[k] || '').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
const hexBuf = h => new Uint8Array((h.match(/.{2}/g) || []).map(x => parseInt(x, 16)));
async function discordOk(req, body, pub) {
  const sig = req.headers.get('x-signature-ed25519') || '', ts = req.headers.get('x-signature-timestamp') || '';
  if (!pub || !/^[0-9a-f]{128}$/i.test(sig) || !ts) return false;
  const data = new TextEncoder().encode(ts + body);
  for (const alg of [{ name: 'Ed25519' }, { name: 'NODE-ED25519', namedCurve: 'NODE-ED25519' }]) {
    try {
      const key = await crypto.subtle.importKey('raw', hexBuf(pub), alg, false, ['verify']);
      return await crypto.subtle.verify(alg.name, key, hexBuf(sig), data);
    } catch (e) { /* 다음 방식으로 */ }
  }
  return false;
}
// 분류(grp): 버퍼 / 가무 / 기타. 따로 정하지 않으면 직업 이름으로 정함
const SHARE_GRP = { '워크': '버퍼', '도미': '버퍼', '오버': '버퍼', '프로핏': '버퍼', '프로': '버퍼', '비숍': '버퍼', '엘더': '버퍼', '실엘': '버퍼', '블댄': '가무', '소싱': '가무' };
// 묶음 제목 옆에 붙는 설명
const SHARE_NOTE = { '가무': '블댄 소싱 가무 동일합니다' };
const grpOf = r => (r.grp && String(r.grp).trim()) || SHARE_GRP[String(r.job || '').trim()] || '기타';
async function shareRows(db) {
  try { await db.prepare('ALTER TABLE share ADD COLUMN grp TEXT').run(); } catch (e) { /* 이미 있음 */ }
  const q = 'SELECT k, name, job, lv, ord, by, byid, t, grp FROM share ORDER BY ord, name';
  let rows = (await db.prepare(q).all()).results || [];
  if (!rows.length) {
    let i = 0;
    for (const [n, j, l] of SHARE_SEED) await db.prepare('INSERT OR IGNORE INTO share (k, name, job, lv, ord) VALUES (?1, ?2, ?3, ?4, ?5)').bind(n.toLowerCase(), n, j, l, i++).run();
    rows = (await db.prepare(q).all()).results || [];
  }
  return rows;
}
// 분류 순서: 버퍼, 가무, 그다음은 처음 나온 순서
function shareGroups(rows) {
  const m = new Map([['버퍼', []], ['가무', []]]);
  for (const r of rows) { const g = grpOf(r); if (!m.has(g)) m.set(g, []); m.get(g).push(r); }
  return [...m].filter(([, v]) => v.length);
}
const mdSafe = x => String(x || '').replace(/[\\`*_~|<>@#]/g, '').slice(0, 32);
// 테두리 상자 모양(boxBoard): 디스코드 새 구성 요소(Components V2)로 그림. 상자 안에 캐릭터마다 한 줄, 오른쪽에 버튼.
// 한 글에 구성 요소 40개까지라 캐릭터가 11개를 넘으면 예전 카드 모양으로 그림
function shareBox(rows) {
  const used = rows.filter(r => r.by).length;
  const tag = r => r.job ? `${mdSafe(r.job)}(${mdSafe(r.name)})` : mdSafe(r.name);
  const inner = [{ type: 10, content: `## 공유 캐릭터 현황\n-# 전체 ${rows.length} · 사용중 ${used} · 사용가능 ${rows.length - used}` }];
  // 간격(airy): 묶음 사이는 큰 여백의 줄, 글과 버튼 사이는 줄 없는 작은 여백
  for (const [g, list] of shareGroups(rows)) {
    inner.push({ type: 14, divider: true, spacing: 2 });
    inner.push({ type: 10, content: `### ${mdSafe(g)}${SHARE_NOTE[g] ? ' (' + SHARE_NOTE[g] + ')' : ''}` });
    // 캐릭터마다 글 조각을 따로 둬서 줄 사이가 벌어지게 하고, 버튼 위에는 큰 여백을 둠
    for (const r of list) inner.push({ type: 10, content: `${r.by ? '🔴' : '🟢'} **${tag(r)}**${r.lv ? ' · Lv.' + r.lv : ''} — ${r.by ? `사용중 · ${mdSafe(r.by)} · <t:${r.t}:R>` : '사용가능'}` });
    inner.push({ type: 14, divider: false, spacing: 2 });
    for (let x = 0; x < list.length; x += 4) {
      inner.push({ type: 1, components: list.slice(x, x + 4).map(r => ({ type: 2, style: r.by ? 4 : 3, label: (tag(r) + (r.by ? ' 사용중' : ' 사용하기')).slice(0, 80), custom_id: 'sh:' + r.k })) });
    }
  }
  inner.push({ type: 14, divider: true, spacing: 2 });
  inner.push({ type: 10, content: '-# 쓰기 전에 초록 [사용하기]를 누르세요. 다 쓰면 빨간 [사용중]을 눌러 풀어 주세요. (본인만 풀 수 있어요)' });
  return { flags: 32768, components: [{ type: 17, accent_color: used ? 0xE67E22 : 0x2ECC71, components: inner }], allowed_mentions: { parse: [] } };
}
const SHARE_LOG_SQL = 'CREATE TABLE IF NOT EXISTS share_log (id INTEGER PRIMARY KEY AUTOINCREMENT, k TEXT, name TEXT, job TEXT, by TEXT, byid TEXT, t0 INTEGER, t1 INTEGER, forced INTEGER)';
const durKo = sec => { const m = Math.max(1, Math.round(sec / 60)), h = Math.floor(m / 60); return h ? `${h}시간${m % 60 ? ' ' + (m % 60) + '분' : ''}` : `${m}분`; };
// 사용현황: 최근 N일 동안 캐릭터별·사람별 사용 횟수와 시간, 최근 기록, 지금 쓰는 중인 것
async function shareStats(db, days, now) {
  await db.prepare(SHARE_LOG_SQL).run();
  const since = now - days * 86400;
  const logs = (await db.prepare('SELECT k, name, job, by, t0, t1, forced FROM share_log WHERE t1 >= ?1 ORDER BY t1 DESC LIMIT 500').bind(since).all()).results || [];
  const rows = await shareRows(db);
  const tagOf = r => r.job ? `${mdSafe(r.job)}(${mdSafe(r.name)})` : mdSafe(r.name);
  const sum = keyFn => { const m = new Map(); for (const l of logs) { const k = keyFn(l), o = m.get(k) || { n: 0, s: 0 }; o.n++; o.s += Math.max(0, l.t1 - Math.max(l.t0, since)); m.set(k, o); } return [...m].sort((a, b) => b[1].s - a[1].s); };
  const out = [`**공유판 사용현황 · 최근 ${days}일**`];
  const live = rows.filter(r => r.by);
  out.push('', '__지금 사용중__', ...(live.length ? live.map(r => `🔴 ${tagOf(r)} · ${mdSafe(r.by)} · <t:${r.t}:R>`) : ['없음']));
  if (!logs.length) { out.push('', '아직 끝난 사용 기록이 없어요. 기록은 [사용중]을 눌러 풀 때 남아요.'); return out.join('\n'); }
  out.push('', '__캐릭터별__', ...sum(tagOf).map(([k, o]) => `${k} · ${o.n}회 · ${durKo(o.s)}`));
  out.push('', '__사람별__', ...sum(l => mdSafe(l.by)).slice(0, 15).map(([k, o]) => `${k} · ${o.n}회 · ${durKo(o.s)}`));
  out.push('', '__최근 기록__', ...logs.slice(0, 10).map(l => `<t:${l.t0}:d> <t:${l.t0}:t>~<t:${l.t1}:t> · ${tagOf(l)} · ${mdSafe(l.by)} · ${durKo(l.t1 - l.t0)}${l.forced ? ' (관리자가 풂)' : ''}`));
  return out.join('\n').slice(0, 1900);
}
// 디스코드 아이디 표(duser): 사용자 번호 -> 아이디(@handle). 버튼을 누를 때 적어 두고, 웹 현황에서 이름 옆에 보여 줌
const DUSER_SQL = 'CREATE TABLE IF NOT EXISTS duser (id TEXT PRIMARY KEY, u TEXT, t INTEGER)';
async function duserPut(db, id, u, now) {
  if (!id || !u) return;
  const q = 'INSERT INTO duser (id, u, t) VALUES (?1, ?2, ?3) ON CONFLICT(id) DO UPDATE SET u = excluded.u, t = excluded.t';
  try { await db.prepare(q).bind(id, u, now).run(); }
  catch (e) { try { await db.prepare(DUSER_SQL).run(); await db.prepare(q).bind(id, u, now).run(); } catch (e2) { /* 아이디 표는 없어도 현황판은 돌아감 */ } }
}
// 번호 목록의 아이디를 찾음. 표에 없는 번호(이 기능 전에 남은 기록)는 디스코드에 물어서 채움(한 번에 8명까지, 봇 토큰 사용)
async function duserMap(db, env, ids, now) {
  const m = new Map(); ids = [...new Set(ids.filter(x => /^\d{15,22}$/.test(x || '')))];
  if (!ids.length) return m;
  try {
    await db.prepare(DUSER_SQL).run();
    for (const r of ((await db.prepare('SELECT id, u FROM duser').all()).results || [])) m.set(r.id, r.u);
    const token = dEnv(env, 'DISCORD_BOT_TOKEN');
    if (token) for (const id of ids.filter(x => !m.has(x)).slice(0, 8)) {
      try {
        const r = await fetch('https://discord.com/api/v10/users/' + id, { headers: { authorization: 'Bot ' + token } });
        if (r.ok) { const j = await r.json(); if (j && j.username) { m.set(id, String(j.username)); await duserPut(db, id, String(j.username), now); } }
      } catch (e) { /* 다음에 다시 */ }
    }
  } catch (e) { /* 아이디 없이 이름만 보여 줌 */ }
  return m;
}
// 웹에서 보는 공유판 현황(shareWeb): /share?key=보기키 . 지금 상태 + 최근 N일 사용 기록. 디스코드 없이 봄
async function sharePage(db, days, now, keyQ, env) {
  await db.prepare(SHARE_LOG_SQL).run();
  const rows = shareGroups(await shareRows(db)).flatMap(([g, v]) => v.map(r => ({ ...r, g })));
  const since = now - days * 86400;
  const logs = (await db.prepare('SELECT k, name, job, by, byid, t0, t1, forced FROM share_log WHERE t1 >= ?1 ORDER BY t1 DESC LIMIT 1000').bind(since).all()).results || [];
  const du = await duserMap(db, env || {}, [...rows.map(r => r.byid), ...logs.map(l => l.byid)], now);
  // 사용자 칸: 이름 + 디스코드 아이디(@handle). 아이디를 모르면 이름만
  const who = (by, id) => esc(by || '') + (du.get(id) ? ` <span class="sub">@${esc(du.get(id))}</span>` : '');
  const tagOf = r => r.job ? `${r.job}(${r.name})` : r.name;
  const kst = t => { const d = new Date((t + 9 * 3600) * 1000), p = n => String(n).padStart(2, '0'); return `${d.getUTCMonth() + 1}/${d.getUTCDate()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`; };
  const sum = keyFn => { const m = new Map(); for (const l of logs) { const k = keyFn(l), o = m.get(k) || { n: 0, s: 0 }; o.n++; o.s += Math.max(0, l.t1 - Math.max(l.t0, since)); m.set(k, o); } return [...m].sort((a, b) => b[1].s - a[1].s); };
  const tb = (head, body) => `<table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${body.join('') || `<tr><td colspan="${head.length}" class="sub">기록이 없어요</td></tr>`}</table>`;
  const used = rows.filter(r => r.by).length;
  const dayLinks = [1, 7, 30, 90].map(d => d === days ? `<b>${d}일</b>` : `<a href="/share?key=${encodeURIComponent(keyQ)}&days=${d}">${d}일</a>`).join(' · ');
  const html = `<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>공유 캐릭터 현황</title>
<style>body{font-family:system-ui,'Malgun Gothic',sans-serif;background:#16181d;color:#e8e8e8;max-width:760px;margin:24px auto;padding:0 16px}
h1{font-size:20px}h2{font-size:15px;color:#aaa;margin:26px 0 4px;font-weight:normal}table{width:100%;border-collapse:collapse;margin:6px 0}td,th{padding:9px 8px;border-bottom:1px solid #333;text-align:left;font-size:14px}
th{color:#aaa;font-weight:normal;font-size:13px}.sub{color:#999;font-size:13px}.on{color:#ff8f7a;font-weight:600}.off{color:#6fd36f}a{color:#7cc4ff}td.r,th.r{text-align:right;white-space:nowrap}.sc{overflow-x:auto}</style></head><body>
<h1>공유 캐릭터 현황</h1>
<p class="sub">전체 ${rows.length} · 사용중 ${used} · 사용가능 ${rows.length - used} · ${kst(now)} 기준 (새로고침하면 최신)</p>
<div class="sc">${tb(['분류', '캐릭터', '레벨', '상태', '사용자', '시작'], rows.map(r => `<tr><td>${esc(r.g)}</td><td>${esc(tagOf(r))}</td><td>${r.lv || ''}</td><td class="${r.by ? 'on' : 'off'}">${r.by ? '사용중' : '사용가능'}</td><td>${who(r.by, r.byid)}</td><td>${r.by ? kst(r.t) + ' (' + durKo(now - r.t) + ' 전)' : ''}</td></tr>`))}</div>
<h2>사용 기록 · 최근 ${days}일 &nbsp; <span class="sub">${dayLinks}</span></h2>
<h2>캐릭터별</h2>${tb(['캐릭터', '<span>횟수</span>', '사용 시간'], sum(tagOf).map(([k, o]) => `<tr><td>${esc(k)}</td><td>${o.n}회</td><td>${durKo(o.s)}</td></tr>`))}
<h2>사람별</h2>${tb(['사용자', '횟수', '사용 시간'], sum(l => (l.by || '') + '\u0001' + (l.byid || '')).map(([k, o]) => `<tr><td>${who(...k.split('\u0001'))}</td><td>${o.n}회</td><td>${durKo(o.s)}</td></tr>`))}
<h2>최근 기록 (${Math.min(logs.length, 50)}건)</h2><div class="sc">${tb(['시작', '끝', '캐릭터', '사용자', '시간'], logs.slice(0, 50).map(l => `<tr><td>${kst(l.t0)}</td><td>${kst(l.t1)}</td><td>${esc(tagOf(l))}</td><td>${who(l.by, l.byid)}${l.forced ? ' <span class="sub">(관리자가 풂)</span>' : ''}</td><td>${durKo(l.t1 - l.t0)}</td></tr>`))}</div>
<p class="sub">기록은 디스코드 현황판에서 [사용중]을 눌러 풀 때 한 건씩 남아요.</p></body></html>`;
  return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
}
// 구성 요소 수(한 글에 40개까지)
const compCount = c => 1 + ((c.components || []).reduce((n, x) => n + compCount(x), 0)) + (c.accessory ? 1 : 0);
function shareMsg(rows, box) {
  if (box && rows.length) { const b = shareBox(rows); if (b.components.reduce((n, x) => n + compCount(x), 0) <= 40) return b; }
  // 깔끔한 카드 모양(embed): 캐릭터마다 칸 하나. 초록 = 사용가능(쓸 수 있음), 빨강 = 사용 중. 버튼 색도 같은 뜻
  const used = rows.filter(r => r.by).length;
  // 직업을 앞에, 캐릭터 이름을 괄호에: "블댄(oUUo)"
  const tag = r => r.job ? `${mdSafe(r.job)}(${mdSafe(r.name)})` : mdSafe(r.name);
  rows = shareGroups(rows).flatMap(([, v]) => v);
  const fields = rows.slice(0, 24).map(r => ({
    name: (r.by ? '🔴 ' : '🟢 ') + tag(r),
    value: (r.lv ? 'Lv.' + r.lv + '\n' : '') + (r.by ? `**사용중** · ${mdSafe(r.by)}\n<t:${r.t}:R>` : '사용가능'),
    inline: true
  }));
  const comps = [];
  rows.slice(0, 25).forEach((r, i) => {
    if (i % 4 === 0) comps.push({ type: 1, components: [] });
    comps[comps.length - 1].components.push({ type: 2, style: r.by ? 4 : 3, label: (tag(r) + (r.by ? ' 사용중' : ' 사용하기')).slice(0, 80), custom_id: 'sh:' + r.k });
  });
  return {
    content: '',
    embeds: [{
      title: '공유 캐릭터 현황',
      description: rows.length ? `전체 ${rows.length} · 사용중 ${used} · 사용가능 ${rows.length - used}` : '등록된 캐릭터가 없어요.',
      color: used ? 0xE67E22 : 0x2ECC71,
      fields,
      footer: { text: '쓰기 전에 초록 [사용하기]를 누르세요. 다 쓰면 빨간 [사용중]을 눌러 풀어 주세요.' }
    }],
    components: comps, allowed_mentions: { parse: [] }
  };
}
const dJson = o => new Response(JSON.stringify(o), { headers: { 'content-type': 'application/json' } });
const dWho = i => { const m = i.member || {}, u = m.user || i.user || {}; return { name: m.nick || u.global_name || u.username || '누군가', id: String(u.id || ''), u: String(u.username || '') }; };
async function discordHandle(req, env, now) {
  const body = await req.text();
  if (!(await discordOk(req, body, dEnv(env, 'DISCORD_PUBLIC_KEY')))) return new Response('bad signature', { status: 401 });
  let i; try { i = JSON.parse(body); } catch (e) { return new Response('bad', { status: 400 }); }
  if (i.type === 1) return dJson({ type: 1 });
  const db = env.DB;
  await db.prepare('CREATE TABLE IF NOT EXISTS share (k TEXT PRIMARY KEY, name TEXT NOT NULL, job TEXT, lv INTEGER, ord INTEGER, by TEXT, byid TEXT, t INTEGER)').run();
  if (i.type === 3) {   // 버튼 누름
    const k = String((i.data && i.data.custom_id) || '').replace(/^sh:/, '');
    const row = await db.prepare('SELECT k, name, job, by, byid, t FROM share WHERE k = ?1').bind(k).first();
    if (row) {
      const w = dWho(i);
      if (row.by) {
        // ownerOnly: 쓰는 중인 캐릭터는 [사용하기]를 누른 본인만 풀 수 있음. 서버 관리 권한이 있는 사람은 대신 풀 수 있음(끄는 걸 잊었을 때)
        let admin = false; try { admin = (BigInt((i.member && i.member.permissions) || '0') & 0x20n) !== 0n; } catch (e) { /* 권한 값 없음 */ }
        if (row.byid && row.byid !== w.id && !admin) return dJson({ type: 4, data: { content: `지금 **${mdSafe(row.by)}** 님이 사용 중이에요. 쓰는 사람 본인만 풀 수 있어요.`, flags: 64, allowed_mentions: { parse: [] } } });
        await db.prepare('UPDATE share SET by = NULL, byid = NULL, t = NULL WHERE k = ?1').bind(k).run();
        // shareLog: 다 쓴 기록을 남김(누가 어떤 캐릭터를 언제부터 언제까지). /공유판 사용현황 에서 봄
        await db.prepare(SHARE_LOG_SQL).run();
        await db.prepare('INSERT INTO share_log (k, name, job, by, byid, t0, t1, forced) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)')
          .bind(k, row.name, row.job || '', row.by, row.byid || '', row.t || now, now, (row.byid && row.byid !== w.id) ? 1 : 0).run();
      }
      else { await db.prepare('UPDATE share SET by = ?2, byid = ?3, t = ?4 WHERE k = ?1').bind(k, w.name, w.id, now).run(); await duserPut(db, w.id, w.u, now); }
    }
    // 버튼이 달린 글이 상자 모양(V2)이면 상자로, 예전 글이면 예전 모양 그대로 고쳐 씀(한 번 V2가 아닌 글은 V2로 못 바꿈)
    const isBox = !!(((i.message && i.message.flags) || 0) & 32768);
    return dJson({ type: 7, data: shareMsg(await shareRows(db), isBox) });
  }
  if (i.type === 2) {   // /공유판 명령 (서버 관리 권한이 있는 사람만 보이게 등록함)
    const sub = ((i.data && i.data.options) || [])[0] || {}, opt = {};
    for (const o of (sub.options || [])) opt[o.name] = o.value;
    const eph = t => dJson({ type: 4, data: { content: t, flags: 64 } });
    if (sub.name === '추가') {
      const n = String(opt['이름'] || '').trim().slice(0, 24);
      if (!n) return eph('이름을 적어 주세요.');
      const mx = (await db.prepare('SELECT MAX(ord) m FROM share').first()) || {};
      await shareRows(db);
      await db.prepare('INSERT INTO share (k, name, job, lv, ord, grp) VALUES (?1, ?2, ?3, ?4, ?5, ?6) ON CONFLICT(k) DO UPDATE SET name = ?2, job = ?3, lv = ?4, grp = ?6')
        .bind(n.toLowerCase(), n, String(opt['직업'] || '').slice(0, 16), parseInt(opt['레벨'] || 0, 10) || 0, (mx.m == null ? 0 : mx.m + 1), String(opt['분류'] || '').trim().slice(0, 12) || null).run();
      return eph(`'${mdSafe(n)}' 을(를) 넣었어요. 현황판 글의 버튼을 아무거나 한 번 누르면 목록이 새로 그려져요. (새 글이 필요하면 /공유판 보기)`);
    }
    if (sub.name === '사용현황') {
      const days = Math.min(90, Math.max(1, parseInt(opt['일수'] || 7, 10) || 7));
      return dJson({ type: 4, data: { content: await shareStats(db, days, now), flags: opt['공개'] ? 0 : 64, allowed_mentions: { parse: [] } } });
    }
    if (sub.name === '삭제') {
      const n = String(opt['이름'] || '').trim().toLowerCase();
      const r = await db.prepare('DELETE FROM share WHERE k = ?1').bind(n).run();
      return eph(r.meta && r.meta.changes ? '뺐어요. 현황판 글의 버튼을 한 번 누르면 목록이 새로 그려져요.' : '그 이름은 목록에 없어요.');
    }
    return dJson({ type: 4, data: shareMsg(await shareRows(db), true) });   // 보기: 현황판 글 올리기(상자 모양)
  }
  return dJson({ type: 4, data: { content: '알 수 없는 요청이에요.', flags: 64 } });
}
async function discordSetup(env) {
  const appId = dEnv(env, 'DISCORD_APP_ID'), token = dEnv(env, 'DISCORD_BOT_TOKEN');
  if (!appId || !token) return new Response('DISCORD_APP_ID / DISCORD_BOT_TOKEN 값이 없어요', { status: 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  const cmd = [{
    name: '공유판', description: '공유 캐릭터 현황판', default_member_permissions: '32', dm_permission: false,
    options: [
      { type: 1, name: '보기', description: '현황판 글을 이 채널에 올려요' },
      { type: 1, name: '추가', description: '공유 캐릭터를 넣거나 직업·레벨을 고쳐요', options: [
        { type: 3, name: '이름', description: '캐릭터 이름', required: true },
        { type: 3, name: '직업', description: '직업', required: false },
        { type: 4, name: '레벨', description: '레벨', required: false },
        { type: 3, name: '분류', description: '버퍼 / 가무 등 묶음 이름 (비우면 직업으로 정함)', required: false }] },
      { type: 1, name: '사용현황', description: '누가 어떤 캐릭터를 얼마나 썼는지 보여 줘요', options: [
        { type: 4, name: '일수', description: '최근 며칠 (기본 7일, 최대 90일)', required: false },
        { type: 5, name: '공개', description: '채널에 모두 보이게 올릴지 (기본: 나만 보기)', required: false }] },
      { type: 1, name: '삭제', description: '공유 캐릭터를 빼요', options: [{ type: 3, name: '이름', description: '캐릭터 이름', required: true }] }
    ]
  }];
  const r = await fetch(`https://discord.com/api/v10/applications/${appId}/commands`, {
    method: 'PUT', headers: { 'content-type': 'application/json', authorization: 'Bot ' + token }, body: JSON.stringify(cmd)
  });
  return new Response(r.ok ? '명령을 등록했어요. 디스코드에서 /공유판 보기 를 써 보세요.' : ('등록 실패 ' + r.status + ': ' + (await r.text()).slice(0, 300)), { status: r.ok ? 200 : 500, headers: { 'content-type': 'text/plain; charset=utf-8' } });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const now = Math.floor(Date.now() / 1000);
    // 디스코드 공유 캐릭터 현황판: 버튼·명령은 디스코드가 서명해서 보냄(다른 곳에서 온 요청은 거절).
    // 디스코드는 3초 안에 답을 받아야 해서, 표를 여러 개 만드는 init 보다 먼저 처리함(fastDiscord)
    if (url.pathname === '/discord' && req.method === 'POST') return discordHandle(req, env, now);
    await init(env.DB);

    if (url.pathname === '/share') {
      const k = url.searchParams.get('key') || '';
      const ok = (env.VIEW_KEY && k === env.VIEW_KEY) || (env.READ_KEY && env.READ_KEY.length >= 8 && k === env.READ_KEY);
      if (!ok) return new Response('no', { status: 403 });
      return sharePage(env.DB, Math.min(90, Math.max(1, parseInt(url.searchParams.get('days') || '7', 10) || 7)), now, k, env);
    }
    // 설정 점검: 값 자체는 보여 주지 않고 '있는지'와 길이·모양만 알려 줌
    if (url.pathname === '/discord-check') {
      const a = dEnv(env, 'DISCORD_APP_ID'), k = dEnv(env, 'DISCORD_PUBLIC_KEY'), t = dEnv(env, 'DISCORD_BOT_TOKEN');
      const line = (n, v, ok, hint) => n + ': ' + (v ? (ok ? '정상 (' + v.length + '자)' : '모양이 이상해요 (' + v.length + '자) → ' + hint) : '없음 → Cloudflare Settings > Variables and Secrets 에 이 이름으로 넣어 주세요');
      const txt = ['새 코드: 올라가 있음 (읽기 절약 판 2)',
        line('DISCORD_APP_ID', a, /^\d{17,20}$/.test(a), '숫자 17~20자리여야 해요 (General Information 의 Application ID)'),
        line('DISCORD_PUBLIC_KEY', k, /^[0-9a-f]{64}$/i.test(k), '영문·숫자 64자여야 해요 (General Information 의 Public Key)'),
        line('DISCORD_BOT_TOKEN', t, t.length >= 50 && t.split('.').length === 3, '점(.)으로 나뉜 세 부분의 긴 글자여야 해요 (Bot 메뉴의 Token)')].join('\n');
      return new Response(txt, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/discord-setup') {
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY) return new Response('no', { status: 403 });
      return discordSetup(env);
    }

    if (['/block', '/clanset', '/house', '/dname', '/mine', '/delname', '/delpc'].includes(url.pathname) && env.VIEW_KEY && url.searchParams.get('key') === env.VIEW_KEY) await memoBust(env.DB);
    const isBlocked = async id => !!(await env.DB.prepare('SELECT 1 x FROM blocks WHERE id = ?1').bind(id).first());
    // 프로그램이 "이 PC가 차단됐는지" 물어봄
    if (url.pathname === '/check') {
      const id = url.searchParams.get('id') || '';
      const b = /^[a-f0-9]{16,40}$/.test(id) && await isBlocked(id);
      return new Response(b ? 'blocked' : 'ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 차단/해제 (비밀키 필요): /block?key=…&id=…&on=1 또는 0
    if (url.pathname === '/block') {
      const id = url.searchParams.get('id') || '';
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[a-f0-9]{16,40}$/.test(id)) return new Response('no', { status: 403 });
      if (url.searchParams.get('on') === '0') await env.DB.prepare('DELETE FROM blocks WHERE id = ?1').bind(id).run();
      else await env.DB.prepare('INSERT OR REPLACE INTO blocks (id, t) VALUES (?1, ?2)').bind(id, now).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 내 PC 합치기 표시/해제 (비밀키 필요): /mine?key=…&id=…&on=1 | 0 | clear(모두 풀기)
    // 혈맹원 명단(누구나 받을 수 있음: 이름만 있음). 채팅번역이 10분마다 받아 감
    if (url.pathname === '/clan') {
      const c = await clanList(env);
      return new Response(c.list.join('\n') + '\n', { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
    }
    // 혈맹원 추가·삭제(비밀키 필요): /clanset?key=…&n=이름&on=1(추가) | 0(삭제) | clear(고친 기록 지움 = 기본 명단대로)
    if (url.pathname === '/clanset') {
      const n = (url.searchParams.get('n') || '').trim(), on = url.searchParams.get('on');
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[A-Za-z0-9_]{2,24}$/.test(n)) return new Response('no', { status: 403 });
      if (on === 'clear') await env.DB.prepare('DELETE FROM clan WHERE k = ?1').bind(clanKey(n)).run();
      else await env.DB.prepare('INSERT OR REPLACE INTO clan (k, name, del, t) VALUES (?1, ?2, ?3, ?4)').bind(clanKey(n), n, on === '0' ? 1 : 0, now).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 같은 집 직접 묶기(비밀키 필요): /house?key=…&id=A&with=B (A와 B를 같은 집으로) | &id=A&on=0 (A의 묶기 풀기)
    if (url.pathname === '/house') {
      const id = url.searchParams.get('id') || '', w = url.searchParams.get('with') || '', on = url.searchParams.get('on');
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[a-f0-9]{16,40}$/.test(id)) return new Response('no', { status: 403 });
      if (on === '0') { await env.DB.prepare('DELETE FROM house WHERE id = ?1').bind(id).run(); return new Response('ok', { headers: { 'cache-control': 'no-store' } }); }
      if (!/^[a-f0-9]{16,40}$/.test(w) || w === id) return new Response('no', { status: 403 });
      const cur = (await env.DB.prepare('SELECT id, g FROM house WHERE id IN (?1, ?2)').bind(id, w).all()).results || [];
      const g = (cur.find(r => r.id === w) || cur.find(r => r.id === id) || {}).g || ('m:' + w);
      for (const x of [id, w]) await env.DB.prepare('INSERT OR REPLACE INTO house (id, g, t) VALUES (?1, ?2, ?3)').bind(x, g, now).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 디스코드 아이디 적기(비밀키 필요): /dname?key=…&id=PC번호&d=아이디 . d 가 비면 지움
    if (url.pathname === '/dname') {
      // id 는 하나 또는 쉼표로 여럿(합쳐진 줄의 PC 전부)
      const ids = (url.searchParams.get('id') || '').split(',').filter(x => x).slice(0, 20);
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !ids.length || !ids.every(x => /^[a-f0-9]{16,40}$/.test(x))) return new Response('no', { status: 403 });
      const d = String(url.searchParams.get('d') || '').replace(/[\u0000-\u001f<>]/g, '').trim().replace(/^@+/, '').slice(0, 40);
      for (const id of ids) {
        if (!d) await env.DB.prepare('DELETE FROM dname WHERE id = ?1').bind(id).run();
        else await env.DB.prepare('INSERT OR REPLACE INTO dname (id, d, t) VALUES (?1, ?2, ?3)').bind(id, d, now).run();
      }
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/mine') {
      const id = url.searchParams.get('id') || '', on = url.searchParams.get('on');
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[a-f0-9]{16,40}$/.test(id)) return new Response('no', { status: 403 });
      if (on === 'clear') await env.DB.prepare('DELETE FROM mine').run();
      else if (on === '0') await env.DB.prepare('DELETE FROM mine WHERE id = ?1').bind(id).run();
      else await env.DB.prepare('INSERT OR REPLACE INTO mine (id, t) VALUES (?1, ?2)').bind(id, now).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 잘못 기록된 캐릭터 이름 지우기 (비밀키 필요): /delname?key=…&id=…&n=이름
    if (url.pathname === '/delname') {
      const id = url.searchParams.get('id') || '', n = (url.searchParams.get('n') || '').trim();
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[a-f0-9]{16,40}$/.test(id) || !/^[A-Za-z0-9_\uAC00-\uD7A3]{1,24}$/.test(n)) return new Response('no', { status: 403 });
      await env.DB.prepare('DELETE FROM names WHERE id = ?1 AND LOWER(name) = LOWER(?2)').bind(id, n).run();
      await env.DB.prepare('INSERT OR REPLACE INTO delnames (id, name, t) VALUES (?1, ?2, ?3)').bind(id, n.toLowerCase(), now).run();
      // 지금 이름으로 올라가 있으면 거기서도 뺌(게임 창 여러 개면 'A, B' 꼴)
      const prs = (await env.DB.prepare("SELECT app, COALESCE(name, '') name FROM pings WHERE id = ?1").bind(id).all()).results || [];
      for (const r of prs) {
        const left = String(r.name).split(', ').filter(x => x && x.toLowerCase() !== n.toLowerCase()).join(', ');
        if (left !== r.name) await env.DB.prepare('UPDATE pings SET name = ?3 WHERE id = ?1 AND app = ?2').bind(id, r.app, left).run();
      }
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 통계에서 PC 한 대(한 줄)의 기록을 모두 지우기 (비밀키 필요): /delpc?key=…&id=…
    // 접속 시간·캐릭터 기록을 지움. 프로그램 사용 횟수(오늘/전체 몇 명)는 그대로 둠. 그 PC가 다시 켜지면 0부터 새로 쌓임
    if (url.pathname === '/delpc') {
      const id = url.searchParams.get('id') || '';
      if (!env.VIEW_KEY || url.searchParams.get('key') !== env.VIEW_KEY || !/^[a-f0-9]{16,40}$/.test(id)) return new Response('no', { status: 403 });
      for (const t of ['use', 'seen', 'names', 'delnames']) await env.DB.prepare('DELETE FROM ' + t + ' WHERE id = ?1').bind(id).run();
      await env.DB.prepare("UPDATE pings SET name = '' WHERE id = ?1").bind(id).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }
    // 프로그램이 보내는 신호
    if (url.pathname === '/ping') {
      const id = url.searchParams.get('id') || '';
      const app = url.searchParams.get('app') || '';
      const ver = url.searchParams.get('v') || '';
      let name = (url.searchParams.get('n') || '').trim();
      if (!NAME_RE.test(name) || NOT_NAME.test(name)) name = '';
      // 게임 창을 여러 개 켠 PC: ns=이름1,이름2 (최대 4개) -> "이름1, 이름2"로 저장
      const names = (url.searchParams.get('ns') || '').split(',').map(x => x.trim()).filter(x => NAME_RE.test(x) && !NOT_NAME.test(x)).slice(0, 4);
      if (names.length > 1) name = names.join(', ');
      else if (names.length === 1 && !name) name = names[0];
      const num = k => { const v = url.searchParams.get(k) || ''; return /^\d{1,6}$/.test(v) ? parseInt(v, 10) : 0; };
      const gv = num('g'), pv = num('pg');
      const pdRaw = url.searchParams.get('pd') || ''; const pd = /^[0-9A-Za-z.\-]{1,24}$/.test(pdRaw) ? pdRaw : '';
      // x=1: 프로그램이 '아직 확실한 이름이 없음'을 알림 -> 예전에 짐작으로 올라간 이름을 지움
      const clr = (url.searchParams.get('x') === '1' && !name) ? 1 : 0;
      if (!/^[a-f0-9]{16,40}$/.test(id) || !(app in APPS) || (ver && !/^\d{8}\.\d{4}$/.test(ver))) {
        return new Response('bad', { status: 400 });
      }
      // 지운 이름: '확실한 이름만 보내는' 새 버전(20261128.2100 이상)이 보내면 진짜 캐릭터로 보고 다시 받음. 예전 버전이 보내면 무시
      if (name) {
        try {
          const dn = (await env.DB.prepare('SELECT name FROM delnames WHERE id = ?1').bind(id).all()).results || [];
          if (dn.length) {
            const dset = new Set(dn.map(d => d.name)), isNew = ver >= '20261128.2100', keep = [];
            for (const x of name.split(', ')) {
              if (!dset.has(x.toLowerCase())) keep.push(x);
              else if (isNew) { keep.push(x); await env.DB.prepare('DELETE FROM delnames WHERE id = ?1 AND name = ?2').bind(id, x.toLowerCase()).run(); }
            }
            name = keep.join(', ');
          }
        } catch (e) { /* 목록을 못 읽으면 그대로 진행 */ }
      }
      await env.DB.prepare(
        'INSERT INTO pings (id, app, ver, first, last, name, gv, pv) VALUES (?1, ?2, ?3, ?4, ?4, ?5, ?6, ?7) ' +
        "ON CONFLICT (id, app) DO UPDATE SET ver = ?3, last = ?4, name = CASE WHEN ?8 = 1 THEN '' WHEN ?5 <> '' THEN ?5 ELSE name END, gv = CASE WHEN ?6 > 0 THEN ?6 ELSE gv END, pv = CASE WHEN ?7 > 0 THEN ?7 ELSE pv END"
      ).bind(id, app, ver, now, name, gv, pv, clr).run();
      if (pd) await env.DB.prepare('UPDATE pings SET pd = ?3 WHERE id = ?1 AND app = ?2').bind(id, app, pd).run();
      try {
        // 같은 집 묶기: 프로그램이 보낸 '공유기 값'(h)을 비밀키와 한 번 더 섞어 저장. 접속 주소(IP)는 쓰지도 저장하지도 않음
        const hv = (url.searchParams.get('h') || '').toLowerCase();
        if (/^[a-f0-9]{16}$/.test(hv)) await env.DB.prepare('UPDATE pings SET home = ?1 WHERE id = ?2').bind(await homeCode(hv, env), id).run();
        for (const nm of (name ? name.split(', ') : [])) await env.DB.prepare('INSERT INTO names (id, name, last) VALUES (?1, ?2, ?3) ON CONFLICT (id, name) DO UPDATE SET last = ?3').bind(id, nm, now).run();
      } catch (e) { /* 기록 실패는 무시 */ }
      // 접속 시간: 앞 신호가 10분 안이면 그 사이 시간을 오늘 쓴 시간에 더함(프로그램 여러 개가 보내도 겹치지 않음). 아니면 새 접속 시작
      try {
        const sn = await env.DB.prepare('SELECT last, since FROM seen WHERE id = ?1').bind(id).first();
        if (sn && now - sn.last <= LIVE_SEC) {
          const add = Math.max(0, now - sn.last);
          if (add > 0) await env.DB.prepare('INSERT INTO use (id, d, sec) VALUES (?1, ?2, ?3) ON CONFLICT (id, d) DO UPDATE SET sec = sec + ?3').bind(id, Math.floor((now + KST) / 86400), add).run();
          await env.DB.prepare('UPDATE seen SET last = ?2 WHERE id = ?1').bind(id, now).run();
          // 지금 접속한 캐릭터(게임 창이 여러 개면 각각)에 같은 시간을 더함
          if (add > 0) for (const nm of (name ? name.split(', ') : [])) await env.DB.prepare('UPDATE names SET sec = COALESCE(sec, 0) + ?3 WHERE id = ?1 AND name = ?2').bind(id, nm, add).run();
        } else {
          await env.DB.prepare('INSERT INTO seen (id, last, since) VALUES (?1, ?2, ?2) ON CONFLICT (id) DO UPDATE SET last = ?2, since = ?2').bind(id, now).run();
        }
      } catch (e) { /* 통계 실패는 무시 */ }
      await env.DB.prepare('INSERT OR IGNORE INTO days (id, app, d) VALUES (?1, ?2, ?3)').bind(id, app, Math.floor((now + KST) / 86400)).run();
      return new Response('ok', { headers: { 'cache-control': 'no-store' } });
    }

    // 숫자만 (JSON)
    // rowSave: 계산 결과를 20초 보관(열람 권한별로 따로). 지금 접속 중인 것은 매번 새로 읽고, 오늘 숫자는 5분, 무거운 합계(어제·이번 주·전체·누적 시간·이름 목록)는 15분 보관
    const key = url.searchParams.get('key') || '';
    // 보기 전용 키(READ_KEY): 웹 화면만 열림. 차단·삭제·합치기(/block /delname /delpc /mine)와 /json 은 안 됨 -> 다른 사람에게 줘도 보기만 가능. readOnlyKey
    const readOnly = !!(env.READ_KEY && env.READ_KEY.length >= 8 && key === env.READ_KEY && env.READ_KEY !== env.VIEW_KEY && url.pathname !== '/json');
    const fullKey = !!(env.VIEW_KEY && key === env.VIEW_KEY);
    const slow = (k, fn) => memo(env.DB, 'slow:' + k, 900, now, fn);
    const pack = await memo(env.DB, 'data:' + (fullKey ? 'full' : readOnly ? 'ro' : 'pub'), 20, now, async () => {
    const dToday = Math.floor((now + KST) / 86400);
    const dWeek = dToday - ((dToday + 3) % 7);   // 이번 주 월요일(한국 시간)
    const q = async (sql, ...a) => (await env.DB.prepare(sql).bind(...a).all()).results;
    // 지금 켜져 있는 것(최근 10분 신호)은 한 번만 읽어서 여러 숫자를 여기서 셈(liveOnce)
    const lv = await q("SELECT id, app, ver, pd, COALESCE(name, '') name, COALESCE(home, '') home, last FROM pings WHERE last >= ?1 ORDER BY id, app", now - LIVE_SEC);
    const cnt = (rows, keyOf, mk) => { const m = new Map(); for (const r of rows) { const k = keyOf(r); if (!m.has(k)) m.set(k, mk(r)); m.get(k).n++; } return [...m.values()]; };
    const live = cnt(lv, r => r.app, r => ({ app: r.app, n: 0 }));
    const mid = (k, fn) => memo(env.DB, 'mid:' + k, 300, now, fn);   // 오늘·어제 숫자는 5분 보관
    const today = await mid('today' + dToday, () => q('SELECT app, COUNT(*) n FROM days WHERE d = ?1 GROUP BY app', dToday));
    const yday = await slow('yday' + dToday, () => q('SELECT app, COUNT(*) n FROM days WHERE d = ?1 GROUP BY app', dToday - 1));
    const week = await slow('week' + dWeek, () => q('SELECT app, COUNT(DISTINCT id) n FROM days WHERE d >= ?1 GROUP BY app', dWeek));
    const total = await slow('total', () => q('SELECT app, COUNT(*) n FROM pings GROUP BY app'));
    const people = [{ n: new Set(lv.map(r => r.id)).size }];
    const vers = cnt(lv, r => r.app + '|' + (r.ver || ''), r => ({ app: r.app, ver: r.ver, n: 0 })).sort((x, y) => (String(y.ver || '') < String(x.ver || '') ? -1 : String(y.ver || '') > String(x.ver || '') ? 1 : 0) || (x.app < y.app ? -1 : x.app > y.app ? 1 : 0));
    // 최근 3일 안에 켠 PC 전체의 '마지막으로 켰을 때' 버전(꺼져 있는 PC 포함). versRecent
    const versRecent = await slow('versRecent', () => q('SELECT app, ver, COUNT(*) n, MAX(last) last FROM pings WHERE last >= ?1 GROUP BY app, ver ORDER BY app DESC, ver DESC', now - 3 * 86400));
    const pick = (rows, app) => (rows.find(r => r.app === app) || { n: 0 }).n;
    const data = {};
    for (const a in APPS) data[a] = { live: pick(live, a), today: pick(today, a), yday: pick(yday, a), week: pick(week, a), total: pick(total, a) };
    data.livePeople = people[0] ? people[0].n : 0;
    // 게임 버전: 최근 7일 동안 한글패치 프로그램이 알려 준 값 중 가장 높은 것 / 올려 둔 패치가 맞는 게임 버전
    const gm = await slow('gm', () => q("SELECT MAX(gv) g, MAX(pv) p FROM pings WHERE app = 'patch' AND last >= ?1", now - 7 * 86400));
    data.game = { ver: (gm[0] && gm[0].g) || 0, patchFor: (gm[0] && gm[0].p) || 0 };
    data.game.updated = data.game.ver > 0 && data.game.patchFor > 0 && data.game.ver !== data.game.patchFor;
    // 캐릭터 이름 목록: 비밀키가 맞을 때만
    if (fullKey || readOnly) {
      // 같은 PC가 프로그램마다 이름을 따로 보냄 -> 가장 긴 것(여러 캐릭터가 적힌 것)을 씀
      // 같은 집: 직접 묶은 것(house 표)이 있으면 그것, 없으면 공유기 값. nh = 공유기 값이 없음(자동으로는 못 묶음), hm = 직접 묶음
      const man = {}; for (const r of await q('SELECT id, g FROM house')) man[r.id] = r.g;
      const dn = {}; for (const r of await q('SELECT id, d FROM dname')) dn[r.id] = r.d;
      const byId = new Map();
      for (const r of lv) { let u = byId.get(r.id); if (!u) { u = { id: r.id, nm: [], ap: [], last: 0, net: '' }; byId.set(r.id, u); } u.nm.push(r.name); u.ap.push(r.app); if (r.last > u.last) u.last = r.last; if (r.home > u.net) u.net = r.home; }
      const us = [...byId.values()].map(u => ({ id: u.id, names: u.nm.join('|'), apps: u.ap.join(','), last: u.last, net: u.net }))
        .map(u => ({ ...u, nh: u.net ? 0 : 1, hm: man[u.id] ? 1 : 0, net: man[u.id] || u.net || '', name: String(u.names || '').split('|').sort((x, y) => y.length - x.length)[0] || '' }))
        .sort((x, y) => x.name.localeCompare(y.name));
      const bl = await q("SELECT b.id id, COALESCE((SELECT MAX(COALESCE(p.name, '')) FROM pings p WHERE p.id = b.id), '') name FROM blocks b ORDER BY b.t");
      const bset = new Set(bl.map(b => b.id));
      // PC별로 예전에 쓴 이름(최근 30일, 지금 쓰는 이름 제외, 최근 순 8개까지)
      // 쓴 시간이 많은 이름부터(시간 기록이 없던 예전 이름은 최근 순)
      const hs = await slow('names', () => q('SELECT id, name, COALESCE(sec, 0) sec FROM names WHERE last >= ?1 ORDER BY COALESCE(sec, 0) DESC, last DESC', now - HIST_SEC));
      const hist = {};
      const chars = {};   // PC별 캐릭터 목록 [{ n: 이름, s: 쓴 시간(초) }], 시간 많은 순 -> 첫 번째가 대표 이름
      for (const h of hs) { if (NOT_NAME.test(h.name)) continue; (hist[h.id] = hist[h.id] || []).push(h.name); (chars[h.id] = chars[h.id] || []).push({ n: h.name, s: h.sec }); }
      // 접속 시간 통계
      // 접속 기록: 전체는 15분 보관, 지금 켜져 있는 PC 것만 새로 읽어 덮어씀
      const seenRows = await slow('seen', () => q('SELECT id, last, since FROM seen'));
      const seen = {}; for (const r of seenRows) seen[r.id] = r;
      for (const r of await q('SELECT id, last, since FROM seen WHERE last >= ?1', now - LIVE_SEC - 300)) seen[r.id] = r;
      const useTot = await slow('useTot', () => q('SELECT id, SUM(sec) t, COUNT(*) dn, MIN(d) d0 FROM use GROUP BY id'));
      const tot = {}; for (const r of useTot) tot[r.id] = r;
      const useDay = await q('SELECT id, sec FROM use WHERE d = ?1', dToday);
      const day = {}; for (const r of useDay) day[r.id] = r.sec;
      const allNames = await slow('allNames', () => q("SELECT id, GROUP_CONCAT(COALESCE(name, ''), '|') names, MAX(COALESCE(home, '')) net FROM pings GROUP BY id"));
      const netOf = {}, nhOf = {}; for (const r of allNames) { netOf[r.id] = man[r.id] || r.net || ''; nhOf[r.id] = r.net ? 0 : 1; }   // 같은 집 묶기용(웹 통계 표의 '집' 칸). houseCol
      const nameOf = {}; for (const r of allNames) nameOf[r.id] = String(r.names || '').split('|').sort((x, y) => y.length - x.length)[0].split(', ').filter(x => x && !NOT_NAME.test(x));
      const liveSet = new Set(us.map(u => u.id));
      data.stats = {
        from: useTot.length ? (Math.min(...useTot.map(r => r.d0)) * 86400 - KST) : 0,
        rows: useTot.map(r => ({ id: r.id, d: dn[r.id] || '', net: netOf[r.id] || '', nh: nhOf[r.id] ? 1 : 0, hm: man[r.id] ? 1 : 0, on: nameOf[r.id] || [], past: (hist[r.id] || []).filter(x => !(nameOf[r.id] || []).some(y => y.toLowerCase() === x.toLowerCase())).slice(0, 8),
          chars: (chars[r.id] || []).slice(0, 9), total: r.t, today: day[r.id] || 0, days: r.dn, last: (seen[r.id] || {}).last || 0, live: liveSet.has(r.id) })).sort((x, y) => y.total - x.total).slice(0, 300)
      };
      // PC별 프로그램 버전(앱마다)과 패치 내용 버전
      const vrs = lv;
      const verOf = {}, pdOf = {}; for (const r of vrs) { (verOf[r.id] = verOf[r.id] || {})[r.app] = r.ver || ''; if (r.app === 'patch' && r.pd) pdOf[r.id] = r.pd; }
      data.users = us.map(u => {
        const cur = String(u.name || '').split(', ').filter(x => x && !NOT_NAME.test(x));
        const low = new Set(cur.map(x => x.toLowerCase()));
        return { id: u.id, d: dn[u.id] || '', name: cur.join(', ') || '(이름 확인 전)', on: cur, past: (hist[u.id] || []).filter(x => !low.has(x.toLowerCase())).slice(0, 8),
          chars: (chars[u.id] || []).slice(0, 9), vers: verOf[u.id] || {}, pd: pdOf[u.id] || '', net: u.net || '', nh: u.nh, hm: u.hm, since: (seen[u.id] || {}).since || 0, today: day[u.id] || 0, total: (tot[u.id] || {}).t || 0, apps: String(u.apps || '').split(',').filter(a => a in APPS), ago: now - u.last, blocked: bset.has(u.id) };
      });
      if (!readOnly) { const cl = await clanList(env); data.clan = cl.list; data.clanEdits = cl.edits; }
      data.blocked = bl.map(b => ({ id: b.id, name: b.name || '(이름 확인 전)' }));
      // 내 PC 합치기: 표시한 PC가 2대 이상이면 통계·현황에서 한 줄로(시간은 더하고, 접속일은 겹치는 날을 한 번만 셈)
      const mineIds = (await q('SELECT id FROM mine')).map(r => r.id);
      data.mine = mineIds;
      const mset = new Set(mineIds);
      const uniq = a => { const seenL = new Set(), o = []; for (const x of a) { const k = String(x).toLowerCase(); if (x && !seenL.has(k)) { seenL.add(k); o.push(x); } } return o; };
      const mergeChars = list => { const cm = new Map(); for (const m of list) for (const c of (m.chars || [])) if (c && c.n) cm.set(c.n, (cm.get(c.n) || 0) + (c.s || 0)); return [...cm].map(([n, s]) => ({ n, s })).sort((a, b) => b.s - a.s).slice(0, 9); };
      // 여러 줄을 한 줄로 합치는 공통 함수(mergeFn): 내 PC 합치기에 씀
      const idsOf = m => (m.ids && m.ids.length) ? m.ids : [m.id];
      const mergeStat = async (mr, flag) => {
        mr = [...mr].sort((a, b) => b.total - a.total);
        const ids = [...new Set(mr.flatMap(idsOf))];
        // 지금 접속 중인 PC가 있으면 '지금 캐릭터'는 그 PC들 것만. 꺼져 있는 PC의 이름은 '다른 캐릭터'로
        const liveM = mr.filter(m => m.live), offOn = liveM.length ? mr.filter(m => !m.live).flatMap(m => m.on || []) : [];
        const on = uniq((liveM.length ? liveM : mr).flatMap(m => m.on || [])), lowOn = new Set(on.map(x => x.toLowerCase()));
        const dd = await q('SELECT COUNT(DISTINCT d) n FROM use WHERE id IN (' + ids.map((_, i) => '?' + (i + 1)).join(',') + ')', ...ids);
        return { id: mr[0].id, d: (mr.find(m => m.d) || {}).d || '', ids, net: mr[0].net || '', nets: [...new Set(mr.flatMap(m => (m.nets && m.nets.length) ? m.nets : [m.net]).filter(x => x))], nh: mr.every(m => m.nh) ? 1 : 0, hm: mr.some(m => m.hm) ? 1 : 0,
          on, past: uniq([...offOn, ...mr.flatMap(m => m.past || [])]).filter(x => !lowOn.has(x.toLowerCase())).slice(0, 8), chars: mergeChars(mr),
          total: mr.reduce((x, m) => x + m.total, 0), today: mr.reduce((x, m) => x + m.today, 0), days: (dd[0] && dd[0].n) || Math.max(...mr.map(m => m.days)), last: Math.max(...mr.map(m => m.last || 0)), live: mr.some(m => m.live), ...flag };
      };
      const mergeUser = (mu, flag) => {
        mu = [...mu].sort((a, b) => (a.since || 9e15) - (b.since || 9e15));
        const on = uniq(mu.flatMap(m => m.on || [])), lowOn = new Set(on.map(x => x.toLowerCase())), p0 = mu[0];
        return { id: p0.id, d: (mu.find(m => m.d) || {}).d || '', ids: [...new Set(mu.flatMap(idsOf))], name: on.join(', ') || '(이름 확인 전)', on, past: uniq(mu.flatMap(m => m.past || [])).filter(x => !lowOn.has(x.toLowerCase())).slice(0, 8), chars: mergeChars(mu),
          vers: p0.vers, pd: p0.pd, net: p0.net, nh: p0.nh, hm: p0.hm, since: p0.since || 0, today: mu.reduce((x, m) => x + m.today, 0), total: mu.reduce((x, m) => x + m.total, 0),
          apps: [...new Set(mu.flatMap(m => m.apps))], ago: Math.min(...mu.map(m => m.ago)), blocked: mu.some(m => m.blocked), ...flag };
      };
      const mr = data.stats.rows.filter(r => mset.has(r.id));
      if (mr.length >= 2) data.stats.rows = [...data.stats.rows.filter(r => !mset.has(r.id)), await mergeStat(mr, { merged: true })].sort((x, y) => y.total - x.total);
      const mu = data.users.filter(u => mset.has(u.id));
      if (mu.length >= 2) data.users = [...data.users.filter(u => !mset.has(u.id)), mergeUser(mu, { merged: true })];
    }
    return { data, versRecent, vers };
    });
    const data = pack.data, versRecent = pack.versRecent, vers = pack.vers;

    if (url.pathname === '/json') {
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }

    // 비밀키로 열었을 때만: 통계 표(휴대폰에서도 볼 수 있게). 혈원 명단은 GitHub에서 받아 색·순서에 씀
    let statHtml = '';
    if (data.stats) {
      let clan = new Set();
      try {
for (const t of (await clanList(env)).list) clan.add(t.toLowerCase().replace(/[il1|]/g, 'l').replace(/0/g, 'o'));
      } catch (e) { /* 명단을 못 받으면 모두 같은 색 */ }
      const isClan = n => clan.has(String(n).toLowerCase().replace(/[il1|]/g, 'l').replace(/0/g, 'o'));
      const fmt = s => { let m = Math.floor(s / 60); if (m < 1) return '1분 미만'; if (m < 60) return m + '분'; let h = Math.floor(m / 60); m %= 60; if (h < 24) return h + '시간' + (m ? ' ' + m + '분' : ''); const d = Math.floor(h / 24); h %= 24; return d + '일' + (h ? ' ' + h + '시간' : ''); };
      const kst = t => { const d = new Date((t + KST) * 1000); const z = x => String(x).padStart(2, '0'); return z(d.getUTCMonth() + 1) + '-' + z(d.getUTCDate()) + ' ' + z(d.getUTCHours()) + ':' + z(d.getUTCMinutes()); };
      const recs = data.stats.rows.map(r => {
        const cs = (r.chars || []).filter(c => c && c.n);
        let rep = (r.on || []).join(', '), others = (r.past || []);
        // liveRep: 지금 접속 중이면 대표 = 지금 하고 있는 캐릭터(현황 창과 같게). 접속 중이 아니면 가장 오래 쓴 캐릭터
        const onNow = (r.live && (r.on || []).length) ? r.on : null;
        if (onNow) { const lo = new Set(onNow.map(x => String(x).toLowerCase())); rep = onNow.join(', '); others = [...new Set([...cs.map(c => c.n), ...(r.past || [])])].filter(x => !lo.has(String(x).toLowerCase())); }
        else if (cs.length && cs[0].s > 0) { rep = cs[0].n; others = cs.slice(1).map(c => c.n); }
        const all = [...(r.on || []), ...(r.past || []), ...cs.map(c => c.n)];
        const rank = !all.length ? 2 : (!clan.size || all.some(isClan)) ? 0 : 1;
        return { d: r.d || '', nh: r.nh, nets: (r.nets && r.nets.length) ? r.nets : (r.net ? [r.net] : []), rep: rep || '(이름 확인 전)', others: others.join(', '), rank, today: r.today, total: r.total, days: r.days, last: r.live ? 9e15 : r.last, live: r.live, lastTxt: r.live ? '지금' : (r.last ? kst(r.last) : '-') };
      }).sort((a, b) => a.rank - b.rank || b.total - a.total || a.rep.localeCompare(b.rep));
      // houseNo: '같은 집' 칸은 집1 컴1, 집1 컴2 … 로 보여 줌
      // 같은 집(같은 공유기) PC 묶기: 2대 이상인 집에 번호를 주고, 기본 순서에서 같은 집끼리 붙여서 보여 줌
      const hk = {}, hmem = [];
      for (const r of recs) { let g = -1; for (const n of r.nets) if (n in hk) { g = hk[n]; break; } if (g < 0) { g = hmem.length; hmem.push([]); } for (const n of r.nets) hk[n] = g; r.g = r.nets.length ? g : -1; if (r.g >= 0) hmem[g].push(r); }
      let hn = 0; const hno = {};
      const ordered = [], done = new Set();
      for (const r of recs) { if (done.has(r)) continue; const grp = (r.g >= 0 && hmem[r.g].length >= 2) ? hmem[r.g] : [r]; if (grp.length >= 2) hno[r.g] = ++hn; for (const m of grp) { done.add(m); ordered.push(m); } }
      for (const r of ordered) { const n = (r.g >= 0 && hno[r.g]) || 0; r.house = n; r.houseTxt = n ? '집' + n + ' 컴' + (hmem[r.g].indexOf(r) + 1) : (r.nh ? '값 없음' : ''); }
      recs.length = 0; for (const r of ordered) recs.push(r);
      // 같은 디스코드 아이디끼리 붙여 놓기(dAdj): 줄은 그대로 두고, 기본 순서에서 아이디가 같은 줄을 첫 줄 바로 아래로 모음 -> 표에서 디스코드 칸만 하나로 합쳐 보임
      { const dk = r => String(r.d || '').trim().toLowerCase(), seenD = new Set(), o2 = [];
        for (const r of recs) { const k = dk(r); if (!k) { o2.push(r); continue; } if (seenD.has(k)) continue; seenD.add(k); for (const m of recs) if (dk(m) === k) o2.push(m); }
        recs.length = 0; for (const r of o2) recs.push(r); }
      // 이름마다 색을 따로: 혈원 흰색, 비혈원 주황색(명단을 못 받았으면 모두 흰색), 이름 확인 전은 흐리게
      const nm = t => String(t || '').split(', ').filter(x => x).map(x => `<span class="${x === '(이름 확인 전)' ? 'nx' : (!clan.size || isClan(x)) ? 'nc' : 'no'}">${esc(x)}</span>`).join('<span class="nx">, </span>');
      const sumT = recs.reduce((x, r) => x + r.total, 0), sumD = recs.reduce((x, r) => x + r.today, 0);
      const trs = recs.map((r, i) => `<tr class="r${r.rank}" data-v="${i + 1}|${esc(String(r.d || '').toLowerCase())}|${esc(r.rep.toLowerCase())}|${esc(r.others.toLowerCase())}|${r.today}|${r.total}|${r.days}|${r.last}|${r.house ? r.house * 100 + hmem[r.g].indexOf(r) : 999999}"><td>${i + 1}</td><td class="l dc">${r.d ? '@' + esc(r.d) : ''}</td><td class="l">${r.live ? '<span class="on">●</span> ' : ''}${nm(r.rep)}</td><td class="l o">${nm(r.others)}</td><td>${r.today > 0 ? fmt(r.today) : '-'}</td><td>${fmt(r.total)}</td><td>${r.days}일</td><td>${r.lastTxt}</td><td class="hs ${r.house ? 'h' + r.house % 6 : 'hn'}">${r.houseTxt}</td></tr>`).join('');
      statHtml = `<h1 style="margin-top:28px">사용 통계</h1>
<p class="sub">기록 시작 ${data.stats.from ? kst(data.stats.from).slice(0, 5) : '-'} · PC ${recs.length}대 · 오늘 합계 ${fmt(sumD)} · 전체 합계 ${fmt(sumT)}<br>이름 색: 흰색 = 혈원, 주황색 = 비혈원 · <span class="on">●</span> = 지금 접속 중 · 같은 집 = 같은 공유기를 쓰는 PC 묶음(값 없음 = 공유기 값을 못 읽은 PC) · 현재 캐릭터 = 접속 중이면 지금 하는 캐릭터, 아니면 가장 오래 쓴 캐릭터 · 디스코드 = 현황 프로그램에서 직접 적은 아이디(같은 아이디는 칸을 합쳐 보여 줌) · 칸 제목을 누르면 정렬 (NO = 기본 순서)</p>
<div class="sc"><table id="st"><thead><tr><th>NO</th><th title="현황 프로그램에서 직접 적은 디스코드 아이디">디스코드</th><th title="접속 중이면 지금 하는 캐릭터, 아니면 가장 오래 한 캐릭터">현재 캐릭터(대표)</th><th>다른 캐릭터</th><th>오늘</th><th>전체</th><th>접속일</th><th>마지막 접속</th><th>같은 집</th></tr></thead><tbody>${trs}</tbody></table></div>
<script>(function(){var t=document.getElementById('st'),b=t.tBodies[0],hs=t.tHead.rows[0].cells,cur=0,desc=false,names=[];for(var i=0;i<hs.length;i++)names.push(hs[i].textContent);
function mg(){var rs=b.rows,i=0;for(var k=0;k<rs.length;k++){rs[k].cells[1].rowSpan=1;rs[k].cells[1].style.display='';}while(i<rs.length){var v=rs[i].getAttribute('data-v').split('|')[1],j=i+1;if(v){while(j<rs.length&&rs[j].getAttribute('data-v').split('|')[1]===v)j++;if(j-i>1){rs[i].cells[1].rowSpan=j-i;for(var m=i+1;m<j;m++)rs[m].cells[1].style.display='none';}}i=j;}}
function go(c){if(cur===c)desc=!desc;else{cur=c;desc=c>=4;}var rs=[].slice.call(b.rows);rs.sort(function(x,y){var a=x.getAttribute('data-v').split('|'),d=y.getAttribute('data-v').split('|'),p=a[c],q=d[c],r;if(c>=1&&c<=3)r=p<q?-1:p>q?1:0;else r=parseFloat(p)-parseFloat(q);if(desc)r=-r;if(c===1&&!p!==!q)r=p?-1:1;return r||(parseFloat(a[0])-parseFloat(d[0]));});rs.forEach(function(r){b.appendChild(r);});mg();for(var i=0;i<hs.length;i++)hs[i].textContent=names[i]+(i===c?(desc?' ▼':' ▲'):'');}
for(var i=0;i<hs.length;i++)(function(i){hs[i].style.cursor='pointer';hs[i].onclick=function(){go(i);};})(i);hs[0].textContent=names[0]+' ▲';mg();})();</script>`;
    }

    // 보기 좋은 페이지 (1분마다 새로고침)
    const rows = Object.keys(APPS).map(a =>
      `<tr><td>${APPS[a]}</td><td class="big">${data[a].live}</td><td>${data[a].today}</td><td>${data[a].yday}</td><td>${data[a].week}</td><td>${data[a].total}</td></tr>`).join('');
    const agoTxt = t => { const m = Math.max(0, Math.floor((now - t) / 60)); return m < 6 ? '지금 켜짐' : m < 60 ? m + '분 전' : m < 1440 ? Math.floor(m / 60) + '시간 전' : Math.floor(m / 1440) + '일 전'; };
    const vrows3 = versRecent.map(v => `<li>${esc(APPS[v.app] || v.app)} ${esc(v.ver || '?')} : ${v.n}대 <span class="sub">(가장 최근 ${agoTxt(v.last)})</span></li>`).join('') || '<li>없음</li>';
    // 지금 배포된 최신 버전(GitHub에 올려 둔 값). relList
    const raw = 'https://raw.githubusercontent.com/qsejinp/LU4-Tools/main/';
    const getTxt = async f => { try { const r = await fetch(raw + f, { cf: { cacheTtl: 120 } }); return r.ok ? (await r.text()).replace(/^\uFEFF/, '') : ''; } catch (e) { return ''; } };
    const [mf, mfb, vp, vm, vc] = await Promise.all(['patch/manifest.txt', 'patch_bc/manifest.txt', 'LU4_KoreanPatch_version.txt', 'LU4_GrindMeter_version.txt', 'LU4_ChatTranslate_version.txt'].map(getTxt));
    const verOfMf = t => ((/^ver=(\S+)/m.exec(t) || [])[1] || '');
    const rel = [['한글패치 내용', verOfMf(mf)], ['한글패치 내용(방송용)', verOfMf(mfb)], ['한글패치 프로그램', vp.trim()], ['사냥지표', vm.trim()], ['채팅번역', vc.trim()]];
    const relRows = rel.map(r => `<li>${esc(r[0])} : ${esc(/^[0-9A-Za-z.\-]{1,24}$/.test(r[1]) ? r[1] : '확인 못 함')}</li>`).join('');
    const vrows = vers.map(v => `<li>${esc(APPS[v.app] || v.app)} ${esc(v.ver || '?')} : ${v.n}명</li>`).join('') || '<li>없음</li>';
    const html = `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="refresh" content="${data.stats ? 300 : 60}"><meta name="referrer" content="no-referrer"><meta name="robots" content="noindex"><title>LU4 Tools 사용자</title>
<style>body{font-family:system-ui,'Malgun Gothic',sans-serif;background:#16181d;color:#e8e8e8;max-width:${data.stats ? 900 : 560}px;margin:24px auto;padding:0 16px}
h1{font-size:20px}table{width:100%;border-collapse:collapse;margin:12px 0}td,th{padding:10px;border-bottom:1px solid #333;text-align:center}
th{color:#aaa;font-weight:normal;font-size:13px}td:first-child{text-align:left}.big{font-size:26px;font-weight:bold;color:#6fd36f}
.sub{color:#999;font-size:13px}.dc{color:#8ea1e1;font-size:13px;white-space:nowrap;vertical-align:middle}ul{color:#bbb;font-size:14px}
.sc{overflow-x:auto}#st{font-size:13px;min-width:640px}#st td,#st th{padding:7px 6px;white-space:nowrap}#st td,#st th{border-right:1px solid #333}#st td:last-child,#st th:last-child{border-right:0}#st{border:1px solid #333}#st td.l{text-align:left}#st td.o{white-space:normal;min-width:150px;color:inherit;opacity:.85}
#st tr.r2 td{color:#888}.nc{color:#e8e8e8}.no{color:#f5a546}.nx{color:#888}.on{color:#6fd36f}#st td.hs{font-size:12px}.h1{color:#7cc4ff}.h2{color:#ffd166}.h3{color:#c79bff}.h4{color:#6fd3b0}.h5{color:#ff9e9e}.h0{color:#b8d46f}.hn{color:#777}</style></head><body>
<h1>LU4 Tools 사용 현황</h1>
<p>지금 실행 중인 사람: <b style="font-size:22px;color:#6fd36f">${data.livePeople}명</b> <span class="sub">(두 프로그램 합쳐서, 같은 PC는 1명)</span></p>
<table><tr><th>프로그램</th><th>지금</th><th>오늘</th><th>어제</th><th>이번 주</th><th>전체</th></tr>${rows}</table>
${data.game.ver ? `<p class="sub" style="${data.game.updated ? 'color:#ff7a6a;font-weight:bold' : ''}">${data.game.updated ? '게임이 업데이트됨! ' : ''}게임 버전 ${data.game.ver} · 한글패치는 ${data.game.patchFor || '?'}용</p>` : ''}
<p class="sub">지금 = 최근 10분 안에 신호가 온 PC · 오늘/어제/이번 주(월요일부터) = 한국 시간 기준 · 1분마다 자동 새로고침</p>
<p class="sub">현재 최신 버전 (배포된 것)</p><ul>${relRows}</ul>
<p class="sub">실행 중인 버전</p><ul>${vrows}</ul>
<p class="sub">최근 3일 안에 켠 PC 전체의 버전 (꺼져 있는 PC는 마지막으로 켰을 때 버전)</p><ul>${vrows3}</ul>
${statHtml}
<p class="sub">made by DoZ</p></body></html>`;
    return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
  }
};
