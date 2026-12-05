/* 푸른숲클럽 · 일자별 참석 현황
 * 데이터 구조
 *   club:    { name }
 *   members: { [id]: { name, createdAt } }
 *   days:    { 'YYYY-MM-DD': { [memberId]: { s: 'planned'|'present'|'left', t: 'HH:MM', at: timestamp } } }
 * 기본은 이 기기(localStorage)에 저장하고, Firebase Realtime Database 주소를 연결하면
 * REST + Server-Sent Events 로 모든 회원 기기와 실시간 동기화합니다.
 */
(() => {
  'use strict';

  const LS_STATE = 'pureunsup.state.v1';
  const LS_SYNC = 'pureunsup.sync.v1';
  const DOW = ['일', '월', '화', '수', '목', '금', '토'];
  const PALETTE = ['#c8f560', '#7be0b4', '#f5c160', '#8fc7ff', '#f59fb8', '#b8a2ff', '#ffb38a', '#9ee6e0'];

  // ---------- state ----------
  let state = load(LS_STATE) || { club: { name: '푸른숲클럽' }, members: {}, days: {} };
  state.club ||= { name: '푸른숲클럽' };
  state.members ||= {};
  state.days ||= {};
  let sync = load(LS_SYNC) || { dbUrl: '', clubId: '' };

  let selected = todayKey();
  let weekStart = startOfWeek(new Date());
  let sheetStatus = 'planned';
  let picked = new Set();
  let es = null;

  function load(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } }
  function save() { localStorage.setItem(LS_STATE, JSON.stringify(state)); }

  // ---------- dates ----------
  function pad(n) { return String(n).padStart(2, '0'); }
  function keyOf(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function todayKey() { return keyOf(new Date()); }
  function parseKey(k) { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); }
  function startOfWeek(d) { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; }
  function addDays(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x; }
  function fmtLong(k) { const d = parseKey(k); return `${d.getMonth() + 1}월 ${d.getDate()}일 ${DOW[d.getDay()]}요일`; }
  function fmtTime(ts) { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }

  // 지난 날짜의 '참석중'은 '다녀감'으로 표시
  function effStatus(k, rec) {
    if (rec.s === 'present' && k < todayKey()) return 'left';
    return rec.s;
  }

  // ---------- helpers ----------
  const $ = (s) => document.querySelector(s);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function colorFor(id) { let h = 0; for (const c of id) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; }
  function initial(name) { return (name || '?').trim().slice(-2); }
  function avatar(id, name, badge, lg) {
    return `<div class="avatar${lg ? ' lg' : ''}" style="background:${colorFor(id)}">${esc(initial(name))}${badge ? '<span class="badge"></span>' : ''}</div>`;
  }
  function sortedMembers() {
    return Object.entries(state.members).map(([id, m]) => ({ id, ...m })).sort((a, b) => a.name.localeCompare(b.name, 'ko'));
  }
  function toast(msg) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), 1800);
  }

  // ---------- path-based mutations (local + remote) ----------
  function setPath(obj, path, value) {
    const parts = path.split('/').filter(Boolean);
    if (!parts.length) return value;
    let o = obj;
    for (let i = 0; i < parts.length - 1; i++) {
      if (typeof o[parts[i]] !== 'object' || o[parts[i]] === null) o[parts[i]] = {};
      o = o[parts[i]];
    }
    const last = parts[parts.length - 1];
    if (value === null || value === undefined) delete o[last]; else o[last] = value;
    return obj;
  }
  function write(path, value) {
    setPath(state, path, value);
    save();
    render();
    if (sync.dbUrl && sync.clubId) {
      fetch(remoteUrl(path), { method: value === null ? 'DELETE' : 'PUT', body: value === null ? undefined : JSON.stringify(value) })
        .then((r) => { if (!r.ok) throw new Error(r.status); })
        .catch(() => { setSyncPill('err', '저장 실패'); toast('공유 저장에 실패했어요. 연결을 확인하세요.'); });
    }
  }
  function remoteUrl(path = '') {
    return `${sync.dbUrl.replace(/\/+$/, '')}/clubs/${encodeURIComponent(sync.clubId)}${path}.json`;
  }

  // ---------- realtime sync ----------
  function setSyncPill(kind, label) {
    const p = $('#syncPill'); p.className = 'sync-pill ' + (kind || ''); p.querySelector('.label').textContent = label;
  }
  function normalizeRemote(data) {
    data = data || {};
    return { club: data.club || { name: state.club.name }, members: data.members || {}, days: data.days || {} };
  }
  async function connect(pushLocalIfEmpty) {
    if (es) { es.close(); es = null; }
    if (!sync.dbUrl || !sync.clubId) { setSyncPill('', '이 기기만'); return; }
    setSyncPill('', '연결 중…');
    try {
      const r = await fetch(remoteUrl());
      if (!r.ok) throw new Error(r.status);
      const remote = await r.json();
      if (!remote && pushLocalIfEmpty) {
        // 처음 연결하는 클럽: 이 기기의 데이터를 올립니다
        await fetch(remoteUrl(), { method: 'PUT', body: JSON.stringify(state) });
      } else {
        state = normalizeRemote(remote); save(); render();
      }
    } catch (e) {
      setSyncPill('err', '연결 실패'); toast('데이터베이스에 연결하지 못했어요.'); return;
    }
    es = new EventSource(remoteUrl());
    const onEvt = (patch) => (ev) => {
      try {
        const { path, data } = JSON.parse(ev.data);
        if (path === '/' && !patch) state = normalizeRemote(data);
        else if (patch) for (const [k, v] of Object.entries(data || {})) setPath(state, `${path}/${k}`, v);
        else setPath(state, path, data);
        state.members ||= {}; state.days ||= {}; state.club ||= { name: '푸른숲클럽' };
        save(); render();
      } catch {}
    };
    es.addEventListener('put', onEvt(false));
    es.addEventListener('patch', onEvt(true));
    es.onopen = () => setSyncPill('on', '실시간 공유');
    es.onerror = () => setSyncPill('err', '재연결 중…');
  }

  // ---------- render ----------
  function render() {
    $('#clubName').textContent = state.club.name || '푸른숲클럽';
    document.title = `${state.club.name || '푸른숲클럽'} · 오늘의 코트`;
    renderStrip();
    renderDay();
    renderMembers();
  }

  function renderStrip() {
    const tk = todayKey();
    const days = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));
    const mid = days[3];
    $('#monthLabel').textContent = `${mid.getFullYear()}년 ${mid.getMonth() + 1}월`;
    $('#dateStrip').innerHTML = days.map((d) => {
      const k = keyOf(d);
      const recs = Object.values(state.days[k] || {}).filter((r) => r && r.s);
      const marks = recs.slice(0, 3).map((r) => `<i class="${effStatus(k, r) === 'present' ? 'p' : r.s === 'planned' ? 's' : ''}"></i>`).join('');
      const cls = ['day', d.getDay() === 0 && 'sun', d.getDay() === 6 && 'sat', k === tk && 'today', k === selected && 'selected'].filter(Boolean).join(' ');
      return `<button class="${cls}" data-key="${k}"><span class="dow">${DOW[d.getDay()]}</span><span class="num">${d.getDate()}</span><span class="marks">${marks}</span></button>`;
    }).join('');
  }

  function groups(k) {
    const out = { present: [], planned: [], left: [] };
    for (const [id, rec] of Object.entries(state.days[k] || {})) {
      if (!rec || !rec.s || !state.members[id]) continue;
      out[effStatus(k, rec)]?.push({ id, name: state.members[id].name, ...rec });
    }
    out.present.sort((a, b) => (a.at || 0) - (b.at || 0));
    out.planned.sort((a, b) => (a.t || '99').localeCompare(b.t || '99') || a.name.localeCompare(b.name, 'ko'));
    out.left.sort((a, b) => (b.at || 0) - (a.at || 0));
    return out;
  }

  function renderDay() {
    const tk = todayKey();
    const isToday = selected === tk;
    const isPast = selected < tk;
    $('#heroDate').textContent = fmtLong(selected);
    $('#heroTitle').textContent = isToday ? '오늘의 코트' : isPast ? '지난 기록' : '예정된 코트';
    $('#todayBtn').style.visibility = isToday ? 'hidden' : 'visible';
    const g = groups(selected);
    $('#statPresent').textContent = g.present.length;
    $('#statPlanned').textContent = g.planned.length;
    $('#statLeft').textContent = g.left.length;
    const total = g.present.length + g.planned.length;
    $('#courtHint').textContent = total === 0 ? (isPast ? '이날은 기록이 없어요.' : '아직 등록한 회원이 없어요. 첫 번째로 등록해 보세요!')
      : `복식 기준 ${Math.floor(total / 4)}게임 가능${total % 4 ? ` · ${4 - (total % 4)}명 더 오면 한 게임 추가` : ''}`;

    const row = (p, kind) => {
      let meta = '', quick = '';
      if (kind === 'present') { meta = p.at ? `${fmtTime(p.at)} 도착` : '참석 중'; if (isToday) quick = `<button class="quick out" data-act="left" data-id="${p.id}">퇴장</button>`; }
      if (kind === 'planned') { meta = p.t ? `${p.t} 도착 예정` : '시간 미정'; if (isToday) quick = `<button class="quick" data-act="present" data-id="${p.id}">도착</button>`; }
      if (kind === 'left') { meta = p.s === 'left' && p.at ? `${fmtTime(p.at)} 퇴장` : '참석함'; }
      return `<li class="person ${kind}" data-id="${p.id}">${avatar(p.id, p.name, kind === 'present')}<div class="info"><div class="name">${esc(p.name)}</div><div class="meta">${meta}</div></div>${quick}</li>`;
    };
    const fill = (sel, arr, kind, emptyMsg) => {
      $(sel).innerHTML = arr.length ? arr.map((p) => row(p, kind)).join('') : `<li class="empty">${emptyMsg}</li>`;
    };
    fill('#listPresent', g.present, 'present', isToday ? '지금 코트에 있는 회원이 없어요' : '—');
    fill('#listPlanned', g.planned, 'planned', isPast ? '—' : '참석 예정인 회원이 없어요');
    fill('#listLeft', g.left, 'left', '—');
    $('#listPresent').closest('.list-section').style.display = isToday || g.present.length ? '' : 'none';
    $('#listLeft').closest('.list-section').style.display = g.left.length ? '' : 'none';
    $('#listPlanned').closest('.list-section').style.display = isPast && !g.planned.length ? 'none' : '';
    $('#addBtn').style.display = isPast ? 'none' : '';
  }

  function renderMembers() {
    const q = $('#memberSearch').value.trim();
    const all = sortedMembers();
    const list = q ? all.filter((m) => m.name.includes(q)) : all;
    $('#memberCount').textContent = `전체 ${all.length}명`;
    $('#memberList').innerHTML = list.length
      ? list.map((m) => `<li>${avatar(m.id, m.name)}<span class="name">${esc(m.name)}</span><button class="del" data-del="${m.id}">삭제</button></li>`).join('')
      : `<li class="empty" style="justify-content:center">${all.length ? '검색 결과가 없어요' : '아직 등록된 회원이 없어요'}</li>`;
  }

  // ---------- sheets ----------
  let openSheetEl = null;
  function openSheet(el) {
    closeSheet();
    openSheetEl = el; el.classList.add('show'); el.setAttribute('aria-hidden', 'false');
    $('#sheetBackdrop').classList.add('show');
  }
  function closeSheet() {
    if (openSheetEl) { openSheetEl.classList.remove('show'); openSheetEl.setAttribute('aria-hidden', 'true'); }
    openSheetEl = null; $('#sheetBackdrop').classList.remove('show');
  }

  function buildTimes() {
    const opts = ['<option value="">시간 미정</option>'];
    for (let h = 5; h <= 23; h++) for (const m of ['00', '30']) opts.push(`<option value="${pad(h)}:${m}">${h < 12 ? '오전' : '오후'} ${((h + 11) % 12) + 1}:${m}</option>`);
    $('#timeSelect').innerHTML = opts.join('');
  }

  function openAdd() {
    if (!Object.keys(state.members).length) { toast('먼저 회원을 추가해 주세요'); switchView('members'); return; }
    picked.clear();
    sheetStatus = selected === todayKey() ? sheetStatus : 'planned';
    $('#statusSeg').querySelector('[data-status="present"]').style.display = selected === todayKey() ? '' : 'none';
    $('#sheetDate').textContent = fmtLong(selected);
    $('#sheetSearch').value = '';
    updateSeg(); renderChips(); openSheet($('#addSheet'));
  }
  function updateSeg() {
    $('#statusSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.status === sheetStatus));
    $('#timeRow').style.display = sheetStatus === 'planned' ? '' : 'none';
  }
  function renderChips() {
    const q = $('#sheetSearch').value.trim();
    const day = state.days[selected] || {};
    const list = sortedMembers().filter((m) => !q || m.name.includes(q));
    $('#memberChips').innerHTML = list.length ? list.map((m) => {
      const taken = day[m.id] && day[m.id].s && effStatus(selected, day[m.id]) !== 'left';
      return `<button class="chip${picked.has(m.id) ? ' on' : ''}${taken ? ' taken' : ''}" data-id="${m.id}">${esc(m.name)}</button>`;
    }).join('') : '<div class="empty">검색 결과가 없어요</div>';
    $('#confirmAdd').disabled = picked.size === 0;
    $('#confirmAdd').textContent = picked.size ? `${picked.size}명 등록하기` : '등록하기';
  }

  function openPerson(id) {
    const m = state.members[id]; const rec = (state.days[selected] || {})[id];
    if (!m || !rec) return;
    const s = effStatus(selected, rec); const isToday = selected === todayKey();
    $('#psAvatar').outerHTML = `<div class="avatar lg" id="psAvatar" style="background:${colorFor(id)}">${esc(initial(m.name))}</div>`;
    $('#psName').textContent = m.name;
    $('#psStatus').textContent = `${fmtLong(selected)} · ${s === 'present' ? '코트에 있음' : s === 'planned' ? (rec.t ? `${rec.t} 예정` : '참석 예정') : '다녀감'}`;
    const acts = [];
    if (isToday && s !== 'present') acts.push(`<button class="main" data-ps="present">지금 도착</button>`);
    if (isToday && s === 'present') acts.push(`<button class="main" data-ps="left">퇴장</button>`);
    if (s !== 'planned' && selected >= todayKey()) acts.push(`<button data-ps="planned">예정으로 변경</button>`);
    if (s === 'planned') {
      acts.push(`<select id="psTime">${$('#timeSelect').innerHTML}</select>`);
    }
    acts.push(`<button class="danger" data-ps="remove">${s === 'planned' ? '참석 취소' : '기록 삭제'}</button>`);
    $('#psActions').innerHTML = acts.join('');
    const sel = $('#psTime');
    if (sel) {
      sel.value = rec.t || '';
      sel.onchange = () => write(`/days/${selected}/${id}`, { ...rec, t: sel.value || null });
    }
    $('#psActions').onclick = (e) => {
      const a = e.target.closest('[data-ps]')?.dataset.ps; if (!a) return;
      setStatus(id, a); closeSheet();
    };
    openSheet($('#personSheet'));
  }

  function setStatus(id, s, t) {
    const path = `/days/${selected}/${id}`;
    const prev = (state.days[selected] || {})[id] || {};
    if (s === 'remove') { write(path, null); toast('삭제했어요'); return; }
    const rec = { s, at: Date.now() };
    const time = t !== undefined ? t : prev.t;
    if (time) rec.t = time;
    write(path, rec);
    const name = state.members[id]?.name || '';
    toast(s === 'present' ? `${name}님 도착 🎾` : s === 'left' ? `${name}님 퇴장` : `${name}님 참석 예정`);
  }

  // ---------- views ----------
  function switchView(v) {
    document.querySelectorAll('.view').forEach((el) => el.classList.toggle('active', el.id === `view-${v}`));
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.view === v));
    window.scrollTo({ top: 0 });
  }

  function addMembers(names) {
    const existing = new Set(Object.values(state.members).map((m) => m.name));
    let n = 0;
    for (let name of names) {
      name = name.trim().replace(/\s+/g, ' ').slice(0, 20);
      if (!name || existing.has(name)) continue;
      existing.add(name);
      write(`/members/${uid()}`, { name, createdAt: Date.now() });
      n++;
    }
    return n;
  }

  // ---------- events ----------
  function bind() {
    document.querySelectorAll('.tab').forEach((t) => t.addEventListener('click', () => switchView(t.dataset.view)));
    $('#dateStrip').addEventListener('click', (e) => { const b = e.target.closest('[data-key]'); if (b) { selected = b.dataset.key; render(); } });
    $('#prevWeek').onclick = () => { weekStart = addDays(weekStart, -7); renderStrip(); };
    $('#nextWeek').onclick = () => { weekStart = addDays(weekStart, 7); renderStrip(); };
    $('#todayBtn').onclick = () => { selected = todayKey(); weekStart = startOfWeek(new Date()); render(); };

    document.querySelectorAll('.people').forEach((ul) => ul.addEventListener('click', (e) => {
      const q = e.target.closest('[data-act]');
      if (q) { e.stopPropagation(); setStatus(q.dataset.id, q.dataset.act); return; }
      const li = e.target.closest('.person'); if (li) openPerson(li.dataset.id);
    }));

    $('#addBtn').onclick = openAdd;
    $('#sheetBackdrop').onclick = closeSheet;
    $('#statusSeg').onclick = (e) => { const b = e.target.closest('[data-status]'); if (b) { sheetStatus = b.dataset.status; updateSeg(); } };
    $('#sheetSearch').oninput = renderChips;
    $('#memberChips').onclick = (e) => {
      const c = e.target.closest('.chip'); if (!c) return;
      picked.has(c.dataset.id) ? picked.delete(c.dataset.id) : picked.add(c.dataset.id);
      renderChips();
    };
    $('#confirmAdd').onclick = () => {
      const t = sheetStatus === 'planned' ? $('#timeSelect').value : undefined;
      const ids = [...picked];
      ids.forEach((id) => {
        const rec = { s: sheetStatus, at: Date.now() };
        if (t) rec.t = t;
        write(`/days/${selected}/${id}`, rec);
      });
      closeSheet();
      toast(`${ids.length}명 ${sheetStatus === 'present' ? '도착' : '참석 예정'} 등록`);
    };

    $('#addMemberForm').onsubmit = (e) => {
      e.preventDefault();
      const n = addMembers([$('#memberName').value]);
      toast(n ? '회원을 추가했어요' : '이미 있는 이름이에요');
      if (n) $('#memberName').value = '';
    };
    $('#memberSearch').oninput = renderMembers;
    $('#memberList').onclick = (e) => {
      const id = e.target.closest('[data-del]')?.dataset.del; if (!id) return;
      const name = state.members[id]?.name;
      if (!confirm(`${name}님을 회원 목록에서 삭제할까요?`)) return;
      write(`/members/${id}`, null); toast('삭제했어요');
    };
    $('#bulkBtn').onclick = () => { $('#bulkText').value = ''; openSheet($('#bulkSheet')); };
    $('#bulkConfirm').onclick = () => {
      const names = $('#bulkText').value.split(/[\n,]+/).map((s) => s.replace(/^[\d.\-)\s]+/, '').replace(/\s*(리더|공동리더|멤버)$/, ''));
      const n = addMembers(names); closeSheet(); toast(`${n}명을 추가했어요`);
    };

    $('#clubNameInput').onchange = (e) => { const v = e.target.value.trim(); if (v) write('/club/name', v); };
    $('#saveSync').onclick = () => {
      const dbUrl = $('#dbUrl').value.trim(); const clubId = $('#clubId').value.trim().replace(/[.#$\[\]\/]/g, '');
      if (!/^https:\/\//.test(dbUrl) || !clubId) { toast('주소와 클럽 코드를 확인하세요'); return; }
      sync = { dbUrl, clubId }; localStorage.setItem(LS_SYNC, JSON.stringify(sync)); connect(true);
    };
    $('#disconnectSync').onclick = () => {
      sync = { dbUrl: '', clubId: '' }; localStorage.setItem(LS_SYNC, JSON.stringify(sync));
      $('#dbUrl').value = ''; $('#clubId').value = ''; connect(); toast('공유 연결을 해제했어요');
    };
    $('#copyShare').onclick = async () => {
      let url = location.origin + location.pathname;
      if (sync.dbUrl && sync.clubId) url += `#db=${encodeURIComponent(sync.dbUrl)}&club=${encodeURIComponent(sync.clubId)}`;
      try { await navigator.clipboard.writeText(url); toast('링크를 복사했어요. 밴드에 올려주세요!'); }
      catch { prompt('이 링크를 복사하세요', url); }
    };
    $('#exportBtn').onclick = () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `pureunsup-${todayKey()}.json`; a.click();
    };
    $('#importFile').onchange = async (e) => {
      const f = e.target.files[0]; if (!f) return;
      try {
        const data = normalizeRemote(JSON.parse(await f.text()));
        state = data; save(); render();
        if (sync.dbUrl && sync.clubId) await fetch(remoteUrl(), { method: 'PUT', body: JSON.stringify(state) });
        toast('가져오기 완료');
      } catch { toast('파일을 읽지 못했어요'); }
      e.target.value = '';
    };

    // 자정이 지나면 오늘 날짜 갱신
    setInterval(() => { if (document.visibilityState === 'visible') renderDay(); }, 60_000);
  }

  // ---------- boot ----------
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    const db = h.get('db'), club = h.get('club');
    if (db && club) {
      sync = { dbUrl: db, clubId: club }; localStorage.setItem(LS_SYNC, JSON.stringify(sync));
      history.replaceState(null, '', location.pathname + location.search);
    }
  }

  readHash();
  buildTimes();
  bind();
  $('#clubNameInput').value = state.club.name || '';
  $('#dbUrl').value = sync.dbUrl; $('#clubId').value = sync.clubId;
  render();
  connect(false);
})();
