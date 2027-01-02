window.__YKT_M_RUN_CLIENTAPP = function clientApp() {
  'use strict';

  // ===== Data: parse each embedded block exactly once =====
  const DB = window.__YKT_M_DB;
  const IMGS = {};
  const EX = window.__YKT_M_EX;
  const MOBILE_KV = window.__YKT_M_KV;
  const LS_KEY = 'ykt_offline_state_v1';
  const LS_EXT = 'ykt_offline_ext_v1';
  const MODAL_IDS = ['settings-modal', 'mask', 'search-box', 'word-modal', 'confirm-modal', 'note-modal', 'exam-modal', 'exam-detail-modal'];
  const CARD_PAGE_SIZE = 100;
  const SEARCH_LIMIT = 300;
  const SEARCH_RENDER_LIMIT = 60;

  let saved = {};
  try {
    const parsed = JSON.parse(MOBILE_KV.getItem(LS_KEY) || '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
  } catch (e) {}

  const st = Object.assign({
    bankIdx: 0,
    mode: 'practice',
    randomOrder: false,
    showTrans: true,
    showOptTrans: true,
    showExp: true,
    fontSize: 17,
    dark: false,
    banks: {}
  }, saved);
  if (!st.banks || typeof st.banks !== 'object' || Array.isArray(st.banks)) st.banks = {};
  if (st.mode !== 'practice' && st.mode !== 'recite') st.mode = 'practice';
  st.fontSize = Math.max(13, Math.min(28, Number(st.fontSize) || 17));
  st.bankIdx = Math.max(0, Math.min(DB.banks.length - 1, Number(st.bankIdx) || 0));

  let bank = DB.banks[st.bankIdx] || DB.banks[0];
  let bs = null;
  let ses = null;
  let currentNav = 'overview';
  let cardPage = 0;
  let confirmAction = null;
  let searchTimer = 0;
  let searchTicket = 0;
  let toastTimer = 0;
  let lastFocused = null;
  const allIdsCache = {};
  const searchTextCache = {};
  const scratch = document.createElement('div');

  function $(id) { return document.getElementById(id); }
  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function stripHtml(html) {
    // Text indexing must not trigger resource loads for custom-scheme image references.
    scratch.innerHTML = String(html || '').replace(/<img\b[^>]*>/gi, ' ');
    return scratch.textContent || scratch.innerText || '';
  }
  function aKey(qid, ii, multi) { return multi ? qid + ':' + ii : qid; }
  function allIds() {
    if (!allIdsCache[bank.bankId]) allIdsCache[bank.bankId] = Object.keys(bank.questions);
    return allIdsCache[bank.bankId];
  }
  function persist() {
    try { if (typeof applyingExternalSync !== 'undefined' && applyingExternalSync) return; MOBILE_KV.setItem(LS_KEY, JSON.stringify(st)); } catch (e) {}
  }
  function bankStore(bankId) {
    if (!st.banks[bankId] || typeof st.banks[bankId] !== 'object') {
      st.banks[bankId] = { ans: {}, wrong: {}, fav: {} };
    }
    const store = st.banks[bankId];
    if (!store.ans || typeof store.ans !== 'object') store.ans = {};
    if (!store.wrong || typeof store.wrong !== 'object') store.wrong = {};
    if (!store.fav || typeof store.fav !== 'object') store.fav = {};
    return store;
  }
  bs = bankStore(bank.bankId);
  if (!st.seqPos || typeof st.seqPos !== 'object' || Array.isArray(st.seqPos)) st.seqPos = {};

  // ===== Sequential practice position memory (per bank & per scope, persisted in st.seqPos) =====
  function seqScopeMap(create) {
    const bid = bank.bankId;
    if (!st.seqPos[bid] && create) st.seqPos[bid] = {};
    return st.seqPos[bid] || null;
  }
  function seqBookmark(scopeKey) {
    if (!scopeKey) return null;
    const m = seqScopeMap(false);
    const it = m ? m[scopeKey] : null;
    if (!it || typeof it !== 'object' || typeof it.qid !== 'string') return null;
    return bank.questions[it.qid] ? it : null;
  }
  function seqSaveCurrent() {
    if (typeof applyingExternalSync !== 'undefined' && applyingExternalSync) return;
    if (!ses || ses.exam || !ses.seqKey) return;
    const qid = ses.qids[ses.idx];
    if (!qid) return;
    const m = seqScopeMap(true);
    const prev = m[ses.seqKey];
    if (prev && prev.qid === qid && prev.idx === ses.idx) return;
    m[ses.seqKey] = { qid: qid, idx: ses.idx, ts: Date.now() };
    const keys = Object.keys(m);
    if (keys.length > 300) {
      keys.map(k => ({ k: k, ts: Number((m[k] && m[k].ts) || 0) })).sort((a, b) => a.ts - b.ts).slice(0, keys.length - 300).forEach(x => { delete m[x.k]; });
    }
    persist();
  }
  function seqResumeIndex(list, scopeKey) {
    const bm = seqBookmark(scopeKey);
    if (!bm || !list.length) return 0;
    const byId = list.indexOf(bm.qid);
    if (byId >= 0) return byId;
    return Math.max(0, Math.min(list.length - 1, Number(bm.idx) || 0));
  }
  function seqResetScope(scopeKey) {
    const m = seqScopeMap(false);
    if (m) delete m[scopeKey];
    persist();
  }
  function syncSeqResumeUI(ids) {
    const btn = $('q-all');
    if (!btn) return;
    const allList = Array.isArray(ids) ? ids.filter(id => !isQHidden(id)) : allIds().filter(id => !isQHidden(id));
    const bm = seqBookmark('all');
    let posNum = 0;
    if (bm && allList.length) {
      const p = allList.indexOf(bm.qid);
      posNum = p >= 0 ? p + 1 : Math.max(1, Math.min(allList.length, Number(bm.idx) + 1 || 1));
    }
    btn.innerHTML = '<svg class="svg-icon"><use href="#i-chapters"/></svg>' + (posNum > 1 ? '继续顺序练习' : '顺序练习');
    let bar = $('seq-resume-bar');
    if (!bar) {
      const host = btn.closest('.hero-actions');
      const parent = (host && host.parentNode) || btn.parentNode;
      bar = document.createElement('div');
      bar.id = 'seq-resume-bar';
      bar.style.cssText = 'margin-top:11px;font-size:12px;color:var(--muted);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;position:relative;z-index:1';
      bar.innerHTML = '<span id="seq-resume-text"></span><button type="button" id="q-all-restart" style="background:transparent;border:0;padding:0;color:var(--brand);font-weight:600;font-size:12px;cursor:pointer;text-decoration:underline;text-underline-offset:3px">从第 1 题开始</button>';
      if (host && host.nextSibling) parent.insertBefore(bar, host.nextSibling);
      else parent.appendChild(bar);
      bar.querySelector('#q-all-restart').onclick = () => {
        const m = seqScopeMap(false);
        if (m && m.all) delete m.all;
        persist();
        startSession(allIds(), '全部顺序练习', false, { seqKey: 'all' });
        toast('已从第 1 题重新开始顺序练习（历史做题记录保留）');
      };
    }
    bar.hidden = !(posNum > 1);
    if (posNum > 1) $('seq-resume-text').textContent = '已记到第 ' + posNum + ' / ' + allList.length + ' 题，点顺序练习直接接着刷';
  }

  function hydrateImgs(el) {
    el.querySelectorAll('img[src^="ykt-img://"]').forEach(im => {
      const key = im.getAttribute('src').replace(/^ykt-img:\/\//, '');
      im.setAttribute('src', window.__YKT_IMG_URL__(key));
      im.setAttribute('loading', 'lazy');
      im.setAttribute('decoding', 'async');
    });
  }
  function resolveHtmlImgs(html) {
    return String(html || '')
      .replace(/(\bsrc\s*=\s*)(["'])ykt-img:\/\/([^"']+)\2/gi, (match, prefix, quote, key) => {
        return prefix + quote + window.__YKT_IMG_URL__(key) + quote;
      })
      .replace(/(\bsrc\s*=\s*)ykt-img:\/\/([^\s>]+)/gi, (match, prefix, key) => {
        return prefix + '"' + window.__YKT_IMG_URL__(key) + '"';
      });
  }
  function correctKey(it) {
    if (!it || !it.key) return '';
    const names = (it.opts || []).map(o => String(o.oName));
    if (names.includes(it.key)) return it.key;
    if (it.key.length === 1 && '123456'.includes(it.key)) {
      return names[parseInt(it.key, 10) - 1] || it.key;
    }
    return it.key;
  }
  function qCorrect(q) {
    const answers = (q.items || []).map(it => correctKey(it));
    return answers.join(answers.length > 1 ? ' / ' : '');
  }
  function itemHasAns(qid, ii, multi) {
    const value = bs.ans[aKey(qid, ii, multi)];
    return value !== undefined && value !== null && value !== '';
  }
  function statsOf(qids) {
    let done = 0, wrong = 0, fav = 0;
    for (const id of qids) {
      const q = bank.questions[id];
      if (!q) continue;
      const items = q.items || [];
      const multi = items.length > 1;
      let hasAns = false;
      let hasWrong = false;
      if (multi) {
        for (let ii = 0; ii < items.length; ii++) {
          if (itemHasAns(id, ii, true)) hasAns = true;
          if (bs.wrong[aKey(id, ii, true)]) hasWrong = true;
        }
      } else {
        hasAns = itemHasAns(id, 0, false);
        hasWrong = !!bs.wrong[id];
      }
      if (hasAns) done++;
      if (hasWrong) wrong++;
      if (bs.fav[id]) fav++;
    }
    return { done, wrong, fav };
  }
  function filterWrong(qids) {
    return qids.filter(id => {
      const q = bank.questions[id];
      if (!q) return false;
      const items = q.items || [];
      if (items.length > 1) return items.some((_, ii) => bs.wrong[aKey(id, ii, true)]);
      return !!bs.wrong[id];
    });
  }

  // ===== Theme and preferences =====
  function applyTheme() {
    document.documentElement.dataset.theme = st.dark ? 'dark' : 'light';
    document.documentElement.style.setProperty('--qfont', st.fontSize + 'px');
    $('theme-icon-use').setAttribute('href', st.dark ? '#i-sun' : '#i-moon');
    $('btn-dark').setAttribute('aria-pressed', st.dark ? 'true' : 'false');
    $('btn-dark').title = st.dark ? '切换到日间模式' : '切换到夜间模式';
    syncSettings();
  }
  function setSwitch(id, value) {
    $(id).setAttribute('aria-checked', value ? 'true' : 'false');
  }
  function syncSettings() {
    $('btn-mode-practice').classList.toggle('active', st.mode === 'practice');
    $('btn-mode-recite').classList.toggle('active', st.mode === 'recite');
    setSwitch('btn-rand', !!st.randomOrder);
    setSwitch('btn-trans', !!st.showTrans);
    setSwitch('btn-opttr', !!st.showOptTrans);
    $('trans-row').hidden = !bank.hasTrans;
    $('opttr-row').hidden = !bank.hasTrans;
    $('font-value').textContent = st.fontSize + ' px';
    $('btn-fminus').disabled = st.fontSize <= 13;
    $('btn-fplus').disabled = st.fontSize >= 28;
  }
  function setMode(mode) {
    st.mode = mode;
    persist();
    syncSettings();
    if (ses && !$('view-practice').hidden) renderQuestion();
  }
  function toast(message) {
    clearTimeout(toastTimer);
    $('toast').textContent = message;
    $('toast').classList.add('show');
    toastTimer = setTimeout(() => $('toast').classList.remove('show'), 2300);
  }

  // ===== Modal helpers =====
  function openModal(id) {
    lastFocused = document.activeElement;
    $(id).hidden = false;
    document.body.style.overflow = 'hidden';
  }
  function closeModal(id) {
    if (!$(id)) return;
    $(id).hidden = true;
    const anyOpen = MODAL_IDS
      .some(name => !$(name).hidden);
    if (!anyOpen) document.body.style.overflow = '';
    if (lastFocused && lastFocused.focus) {
      try { lastFocused.focus({ preventScroll: true }); } catch (e) {}
    }
  }
  function showConfirm(message, onOk, title) {
    confirmAction = onOk;
    $('confirm-title').textContent = title || '请确认';
    $('confirm-message').textContent = message;
    openModal('confirm-modal');
    setTimeout(() => $('confirm-ok').focus(), 20);
  }

  // ===== Navigation and bank switching =====
  function closeNav() {
    $('sidebar').classList.remove('open');
    $('nav-mask').classList.remove('show');
  }
  function fillBankSelects() {
    const options = DB.banks.map((b, i) =>
      `<option value="${i}"${i === st.bankIdx ? ' selected' : ''}>${esc(b.bankName)} · ${b.questionNum} 题</option>`
    ).join('');
    $('sel-bank').innerHTML = options;
    $('sel-bank-mobile').innerHTML = options;
    $('sel-bank').value = String(st.bankIdx);
    $('sel-bank-mobile').value = String(st.bankIdx);
    $('bank-mini-meta').textContent = bank.questionNum + ' 题' + (bank.hasTrans ? ' · 含译文与离线词典' : ' · 完全离线');
  }
  function requestBankSwitch(index) {
    index = Number(index);
    if (index === st.bankIdx) return;
    const switchNow = async () => {
      try { await window.__yktEnsureBankLoaded(index); } catch (e) { fillBankSelects(); toast('题库加载失败：' + (e && e.message ? e.message : e)); return; }
      st.bankIdx = index;
      bank = DB.banks[st.bankIdx];
      bs = bankStore(bank.bankId);
      ses = null;
      searchTicket++;
      persist();
      showView('home');
      currentNav = 'overview';
      renderHome();
      showHomePanel('overview');
      closeNav();
    };
    if (ses && ses.exam && !ses.submitted && Object.keys(ses.picks).length) {
      fillBankSelects();
      showConfirm('本场考试尚未交卷。切换题库会丢失本次未交卷作答，确定继续吗？', switchNow, '切换题库');
    } else switchNow();
  }
  function showView(view) {
    ['home', 'practice', 'result'].forEach(name => { $('view-' + name).hidden = name !== view; });
    document.body.classList.toggle('practice-active', view === 'practice');
    if (view !== 'practice') stopExamTimer();
    if (view === 'home') {
      const labels = { overview: '学习首页', chapters: '章节练习', catalog: '目录浏览', knowledge: '考点掌握', special: '专项与斩题', stats: '学习数据' };
      $('topbar-title').textContent = labels[currentNav] || '学习首页';
    } else if (view === 'practice') $('topbar-title').textContent = ses ? ses.title : '练习';
    else $('topbar-title').textContent = '模拟考试结果';
    window.scrollTo(0, 0);
  }
  function showHomePanel(nav) {
    currentNav = nav;
    if ($('view-home').hidden) showView('home');
    $('panel-overview').hidden = nav !== 'overview';
    $('panel-ch').hidden = nav !== 'chapters';
    $('panel-cat').hidden = nav !== 'catalog';
    for (const extraNav of ['knowledge', 'special', 'stats']) {
      const pEl = $('panel-' + extraNav);
      if (pEl) pEl.hidden = nav !== extraNav;
    }
    document.querySelectorAll('[data-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.nav === nav);
    });
    document.querySelectorAll('[data-mobile-nav]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mobileNav === nav);
    });
    if (nav === 'chapters') renderChapters();
    if (nav === 'catalog') renderCatTree();
    if (nav === 'knowledge') renderKnowledgePanel();
    if (nav === 'special') renderSpecialPanel();
    if (nav === 'stats') renderStatsPanel();
    updateV2NavCounts();
    closeNav();
    showView('home');
  }

  // ===== Home rendering =====
  function renderHome() {
    fillBankSelects();
    const ids = allIds();
    const stats = statsOf(ids);
    const wrongIds = filterWrong(ids);
    const favIds = ids.filter(id => bs.fav[id]);
    const pct = ids.length ? Math.round(stats.done * 100 / ids.length) : 0;
    $('home-bank-name').textContent = bank.bankName + ' · ' + ids.length + ' 题 · 永久离线';
    $('home-progress').style.setProperty('--progress', pct + '%');
    $('home-progress-number').innerHTML = pct + '<small>%</small>';
    $('stat-total').textContent = ids.length;
    $('stat-done').textContent = stats.done;
    $('stat-wrong').textContent = stats.wrong;
    $('stat-fav').textContent = stats.fav;
    $('nav-wrong-count').textContent = wrongIds.length;
    $('nav-fav-count').textContent = favIds.length;
    $('q-wrong').disabled = !wrongIds.length;
    $('q-fav').disabled = !favIds.length;
    $('q-wrong-desc').textContent = wrongIds.length ? wrongIds.length + ' 道错题，集中攻克薄弱点' : '暂无错题，完成练习后自动归集';
    $('q-fav-desc').textContent = favIds.length ? favIds.length + ' 道收藏题，随时回顾' : '收藏值得多看一遍的题';
    $('cat-tree').innerHTML = '';
    renderCatalogSelect();
    if (currentNav === 'chapters') renderChapters();
    if (currentNav === 'catalog') renderCatTree();
    syncSeqResumeUI(ids);
    applyTheme();
  }
  function renderChapters() {
    const keyword = ($('chapter-filter').value || '').trim().toLowerCase();
    const rows = bank.chapters.map((chapter, index) => ({ chapter, index }))
      .filter(row => !keyword || String(row.chapter.name).toLowerCase().includes(keyword));
    if (!rows.length) {
      $('ch-list').innerHTML = '<div class="empty"><svg class="svg-icon"><use href="#i-search"/></svg><div>' +
        (bank.chapters.length ? '没有匹配的章节' : '本套题库没有章节入口，请使用目录浏览') + '</div></div>';
      return;
    }
    $('ch-list').innerHTML = rows.map(row => {
      const c = row.chapter;
      const cs = statsOf(c.qids);
      const pct = c.count ? Math.round(cs.done * 100 / c.count) : 0;
      const chKey = 'ch:' + String(c.id != null ? c.id : row.index);
      const bm = seqBookmark(chKey);
      let lastTxt = '';
      if (bm) {
        const vis = c.qids.filter(id => !isQHidden(id));
        const vi = vis.indexOf(bm.qid);
        if (vi >= 0) lastTxt = ' · 上次刷到第 ' + (vi + 1) + ' 题';
      }
      return `<button class="chapter-row" data-ch="${row.index}"><div><div class="chapter-name">${esc(c.name)}</div><div class="chapter-meta">共 ${c.count} 题 · 已练 ${cs.done} · 错题 ${cs.wrong}${lastTxt}</div></div><div class="chapter-progress"><div class="bar"><i style="width:${pct}%"></i></div><span class="chapter-pct">${pct}%</span></div><svg class="svg-icon chapter-arrow"><use href="#i-arrow"/></svg></button>`;
    }).join('');
    $('ch-list').querySelectorAll('[data-ch]').forEach(el => {
      el.onclick = () => {
        const idx = Number(el.dataset.ch);
        const c = bank.chapters[idx];
        startSession(c.qids, c.name, false, { seqKey: 'ch:' + String(c.id != null ? c.id : idx) });
      };
    });
  }
  function renderCatalogSelect() {
    const old = $('sel-cat').value;
    $('sel-cat').innerHTML = bank.catalogs.map((c, i) =>
      `<option value="${i}">${esc(c.name || c.type)}</option>`).join('');
    if (old && Number(old) < bank.catalogs.length) $('sel-cat').value = old;
  }
  function renderCatTree() {
    const index = Number($('sel-cat').value) || 0;
    const cat = bank.catalogs[index];
    if (!cat) {
      $('cat-tree').innerHTML = '<div class="empty">本套题库暂无目录数据</div>';
      return;
    }
    function nodeHtml(node, top) {
      const hasKids = node.children && node.children.some(c => c.count > 0);
      if (node.count <= 0 && !hasKids) return '';
      const qids = cat.qmap[node.id] || [];
      const row = `<div class="tree-row"><span class="tree-name">${esc(node.name)}</span><span class="tree-cnt">${node.count} 题</span>${qids.length ? `<button class="mini-btn" data-catq="${esc(node.id)}">练此节</button>` : ''}</div>`;
      if (hasKids) {
        return `<details class="tree-node"${top ? ' open' : ''}><summary>${row}</summary><div class="tree-kids">${node.children.map(c => nodeHtml(c, false)).join('')}</div></details>`;
      }
      return `<div class="tree-leaf">${row}</div>`;
    }
    $('cat-tree').innerHTML = cat.tree.map(n => nodeHtml(n, true)).join('') || '<div class="empty">目录为空</div>';
    $('cat-tree').querySelectorAll('[data-catq]').forEach(btn => {
      btn.onclick = ev => {
        ev.preventDefault();
        ev.stopPropagation();
        const qids = cat.qmap[btn.dataset.catq] || [];
        startSession(qids, (cat.name || '目录') + ' · 章节练习', false, { seqKey: 'cat:' + index + ':' + String(btn.dataset.catq) });
      };
    });
  }

  // ===== Practice and exam sessions =====
  function startSession(qids, title, randomOrder, opts) {
    opts = opts || {};
    const srcQids = Array.isArray(qids) ? qids : [];
    const list0 = opts.includeHidden ? srcQids.slice() : srcQids.filter(id => !isQHidden(id));
    if (!list0.length) {
      toast(opts.includeHidden ? '这组题目暂时为空' : '这组题目为空（可能已全部斩题，可在「专项与斩题」恢复）');
      return;
    }
    const list = (randomOrder || st.randomOrder) ? shuffle(list0.slice()) : list0.slice();
    ses = { qids: list, idx: 0, title, exam: false, picks: {}, startTime: Date.now(), submitted: false, kind: opts.kind || '', fromWrong: opts.fromWrong ? '1' : '0' };
    let resumedPos = -1;
    if (opts.seqKey && !ses.exam) {
      ses.seqKey = opts.seqKey;
      const bm = seqBookmark(opts.seqKey);
      if (bm) {
        const ri = seqResumeIndex(list, opts.seqKey);
        ses.idx = ri;
        if (list[ri] === bm.qid) resumedPos = ri;
      }
    }
    stopExamTimer();
    showView('practice');
    renderQuestion();
    if (resumedPos >= 0 && opts.silentResume !== true) {
      toast('已接着上次的位置：第 ' + (resumedPos + 1) + ' / ' + list.length + ' 题');
    }
  }
  function startExam() {
    const ids = allIds();
    showConfirm('将从本题库随机抽取 160 题（不足则取全部）。交卷前可自由修改答案，交卷后统一判分并汇总错题。', () => {
      const pool = shuffle(ids.filter(id => !isQHidden(id)));
      const list = pool.slice(0, Math.min(160, pool.length));
      ses = { qids: list, idx: 0, title: bank.bankName + ' · 模拟考试', exam: true, examKind: 'quick', picks: {}, startTime: Date.now(), submitted: false };
      startExamClock();
      showView('practice');
      renderQuestion();
    }, '开始模拟考试');
  }
  function currentAnswer(qid, ii, multi) {
    if (ses.exam) return ses.picks[aKey(qid, ii, multi)] || '';
    if (st.mode === 'recite') return '';
    return bs.ans[aKey(qid, ii, multi)] || '';
  }
  function expBlockFor(qid, it, ii, multi) {
    const key = correctKey(it);
    const answer = currentAnswer(qid, ii, multi);
    const show = st.mode === 'recite' || ses.submitted || (!ses.exam && answer !== '');
    if (!show) return '';
    const right = answer === key;
    let status = '参考答案';
    if (st.mode !== 'recite') status = right ? '回答正确' : '回答错误';
    const your = (!right && answer && answer !== '（未答）') ? ` <span class="muted">（你的选择：${esc(answer)}）</span>` : '';
    const unanswered = ses.exam && ses.submitted && (!answer || answer === '（未答）') ? ' <span class="muted">（本题未答）</span>' : '';
    return `<div class="exp-box"><div class="exp-head${!right && st.mode !== 'recite' ? ' bad' : ''}"><span class="${right || st.mode === 'recite' ? 'ok-text' : 'bad-text'}">${status}</span> · 正确答案：<b class="ok-text">${esc(key)}</b>${your}${unanswered}</div>${it.resolve ? `<div class="exp-content">${it.resolve}</div>` : ''}</div>`;
  }
  function renderQuestion() {
    if (!ses) return;
    const qid = ses.qids[ses.idx];
    const q = bank.questions[qid];
    if (!q) {
      toast('这道题的数据不存在');
      showView('home');
      renderHome();
      return;
    }
    const items = (q.items && q.items.length) ? q.items : [{ opts: [], key: '' }];
    const multi = items.length > 1;
    const favOn = !!bs.fav[qid];
    $('p-title').textContent = ses.title;
    $('p-pos').textContent = (ses.idx + 1) + ' / ' + ses.qids.length;
    $('p-mode-badge').textContent = ses.exam ? (ses.submitted ? '考试回顾' : '模拟考试') : (st.mode === 'recite' ? '背题模式' : '做题模式');
    $('p-mode-badge').classList.toggle('success', ses.exam && ses.submitted);
    updatePracticeHeaderBadges(qid);
    $('p-fav').classList.toggle('on', favOn);
    $('p-fav').querySelector('span').textContent = favOn ? '已收藏' : '收藏';
    $('p-fav').setAttribute('aria-pressed', favOn ? 'true' : 'false');
    $('session-progress-bar').style.width = ((ses.idx + 1) * 100 / ses.qids.length) + '%';
    seqSaveCurrent();

    let html = '';
    if (q.content) html += `<div class="q-stem">${q.content}</div>`;
    if (st.showTrans && q.trans) html += `<div class="q-trans">${q.trans}</div>`;
    if (multi) html += `<div class="material-note"><svg class="svg-icon"><use href="#i-info"/></svg>本材料共 ${items.length} 小题，每题独立作答，互不影响。</div>`;

    items.forEach((it, ii) => {
      const key = correctKey(it);
      const answer = currentAnswer(qid, ii, multi);
      html += '<section class="sub-block">';
      if (multi) html += `<div class="sub-title">第 ${ii + 1} 小题 / 共 ${items.length} 题</div>`;
      if (multi && it.ask) html += `<div class="q-ask">${it.ask}</div>`;
      else if (!multi && it.ask && !q.content) html += `<div class="q-ask">${it.ask}</div>`;
      if (st.showTrans && it.askTrans) html += `<div class="q-trans">${it.askTrans}</div>`;
      const hideErrOpt = st.mode === 'recite' && !ses.exam && !!(ext.settings && ext.settings.hideErrorOption);
      html += `<div class="opts" data-itemidx="${ii}">` + (it.opts || []).map((o, oi) => {
        const oname = String(o.oName || String.fromCharCode(65 + oi));
        if (hideErrOpt && key !== oname) return '';
        const correct = key === oname;
        const chosen = answer === oname;
        let cls = '';
        if (st.mode === 'recite') cls = correct ? 'right' : '';
        else if (ses.exam) {
          // Never add correctness classes or answer metadata before submission.
          if (ses.submitted) cls = correct ? 'right' : (chosen ? 'wrong' : 'dim');
          else cls = chosen ? 'picked' : '';
        } else if (answer !== '') cls = correct ? 'right' : (chosen ? 'wrong' : 'dim');
        const locked = !ses.exam && st.mode !== 'recite' && answer !== '';
        if (locked) cls += ' locked';
        const optTrans = st.showOptTrans && o.oTranslation ? `<div class="opt-trans">${o.oTranslation}</div>` : '';
        return `<div class="opt ${cls}" role="button" tabindex="0" aria-pressed="${chosen ? 'true' : 'false'}" data-opt="${esc(oname)}" data-ii="${ii}"><span class="opt-tag">${esc(oname)}</span><div class="opt-txt">${o.oText || ''}${optTrans}</div></div>`;
      }).join('') + '</div>';
      html += expBlockFor(qid, it, ii, multi) + '</section>';
    });
    if (!ses.exam && st.mode === 'recite') html += '<div class="recite-hint">背题模式 · 点击任意选项进入下一题</div>';
    $('q-card').innerHTML = resolveHtmlImgs(html);
    hydrateImgs($('q-card'));
    $('exp-area').innerHTML = ses.exam && !ses.submitted
      ? '<div class="exp-hint">本场考试交卷前可修改选项；正确答案与解析将在交卷后统一显示。</div>' : '';
    $('p-prev').disabled = ses.idx === 0;
    $('p-next').innerHTML = ses.idx === ses.qids.length - 1
      ? (ses.exam && !ses.submitted ? '交卷并查看成绩<svg class="svg-icon"><use href="#i-check"/></svg>' : '已到最后一题')
      : '下一题<svg class="svg-icon"><use href="#i-arrow"/></svg>';
    $('p-cardbtn').innerHTML = `<svg class="svg-icon"><use href="#i-card"/></svg>${ses.exam && !ses.submitted ? '答题卡 / 交卷' : '答题卡'}`;
    updatePracticeAside(items);
    renderPracticeExtras();
    updateExamTimerUI();
  }
  function updatePracticeAside() {
    let done = 0;
    for (const id of ses.qids) {
      const q = bank.questions[id];
      const items = q.items || [];
      const multi = items.length > 1;
      const complete = items.length > 0 && items.every((_, ii) => {
        if (ses.exam) return !!ses.picks[aKey(id, ii, multi)];
        if (st.mode === 'recite') return false;
        return itemHasAns(id, ii, multi);
      });
      if (complete) done++;
    }
    $('aside-pos').textContent = (ses.idx + 1) + ' / ' + ses.qids.length;
    $('aside-done').textContent = done;
    $('aside-done-label').textContent = ses.exam ? '已答完整题' : '已作答整题';
    $('aside-mode').textContent = ses.exam ? (ses.submitted ? '回顾' : '考试') : (st.mode === 'recite' ? '背题' : '做题');
    $('aside-tip').textContent = ses.exam && !ses.submitted
      ? '答题卡仅标记已答与未答，交卷前不会显示任何正误信息。'
      : '材料题各小题独立作答。点击蓝色英文单词可打开离线词典。';
  }
  function chooseOption(ii, opt) {
    if (!ses || ses.reviewOnly) return;
    if (st.mode === 'recite' && !ses.exam) { nextQ(); return; }
    const qid = ses.qids[ses.idx];
    const q = bank.questions[qid];
    const items = q.items || [];
    const multi = items.length > 1;
    const key = aKey(qid, ii, multi);
    if (ses.exam) {
      if (ses.submitted) return;
      ses.picks[key] = opt;
      renderQuestion();
      return;
    }
    const prev = bs.ans[key];
    const canRetry = !!bs.wrong[key] || ses.kind === 'wrong' || ses.kind === 'wbook' || ses.fromWrong === '1' || ses.fromWrong === true;
    if (prev === opt && !canRetry) return;
    if (prev && prev !== '（未答）' && !canRetry) return;
    bs.ans[key] = opt;
    const ok = opt === correctKey(items[ii]);
    if (!ok) bs.wrong[key] = 1;
    else delete bs.wrong[key];
    persist();
    recordPracticeAnswer(qid, ii, opt, ok, prev);
    renderQuestion();
    maybeAutoRemoveWrongAfterRender(qid, ii, key, ok);
  }
  function nextQ() {
    if (!ses) return;
    if (ses.idx < ses.qids.length - 1) {
      ses.idx++;
      renderQuestion();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } else if (ses.exam && !ses.submitted) submitExam();
    else toast('已经是最后一题');
  }
  function prevQ() {
    if (ses && ses.idx > 0) {
      ses.idx--;
      renderQuestion();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }
  function isItemRight(qid, ii) {
    const q = bank.questions[qid];
    const it = q.items[ii] || q.items[0];
    const multi = q.items.length > 1;
    return (ses.picks[aKey(qid, ii, multi)] || '') === correctKey(it);
  }
  function isQAllRight(qid) {
    const q = bank.questions[qid];
    for (let ii = 0; ii < q.items.length; ii++) if (!isItemRight(qid, ii)) return false;
    return true;
  }

  // ===== Exam submission: no practice-store writes until confirmation =====
  function submitExam() {
    if (!ses || !ses.exam || ses.submitted) return;
    let unans = 0;
    for (const qid of ses.qids) {
      const q = bank.questions[qid];
      const multi = q.items.length > 1;
      for (let ii = 0; ii < q.items.length; ii++) {
        if (!ses.picks[aKey(qid, ii, multi)]) unans++;
      }
    }
    if (unans > 0) {
      showConfirm('还有 ' + unans + ' 个小题未作答。未答题将计入错误并纳入错题，确定交卷吗？', finalizeExam, '确认交卷');
    } else {
      showConfirm('已完成全部作答。交卷后将统一判分并显示正确答案与解析。', finalizeExam, '确认交卷');
    }
  }
  function finalizeExam() {
    stopExamTimer();
    closeModal('mask');
    ses.submitted = true;
    let totalItems = 0, unans = 0, rightItems = 0, allRightQs = 0;
    for (const qid of ses.qids) {
      const q = bank.questions[qid];
      const multi = q.items.length > 1;
      if (isQAllRight(qid)) allRightQs++;
      for (let ii = 0; ii < q.items.length; ii++) {
        totalItems++;
        const key = aKey(qid, ii, multi);
        const pick = ses.picks[key] || '（未答）';
        if (pick === '（未答）') unans++;
        const ok = pick === correctKey(q.items[ii]);
        if (ok) rightItems++;
        // Merge actual exam picks into practice history. An unanswered random exam item
        // must not overwrite an existing practice answer; only new unanswered keys are stored.
        if (pick !== '（未答）' || !bs.ans[key]) {
          bs.ans[key] = pick;
          if (ok) delete bs.wrong[key]; else bs.wrong[key] = 1;
        }
      }
    }
    persist();
    const score = totalItems ? Math.round(1000 * rightItems / totalItems) / 10 : 0;
    const elapsed = Math.max(0, Date.now() - ses.startTime);
    ses.result = { totalItems, unans, rightItems, allRightQs, score, elapsed, examQids: ses.qids.slice() };
    const itemStats = [];
    for (const qid of ses.qids) {
      const q = bank.questions[qid];
      if (!q) continue;
      const multi = q.items.length > 1;
      for (let ii = 0; ii < q.items.length; ii++) {
        const key = aKey(qid, ii, multi);
        const pk = ses.picks[key];
        itemStats.push({ qid, ii, answered: !!(pk && pk !== '（未答）'), ok: pk === correctKey(q.items[ii]) });
      }
    }
    afterExamScored(itemStats);
    renderResult();
  }
  function durationText(ms) {
    const seconds = Math.max(0, Math.round(ms / 1000));
    if (seconds < 60) return seconds + ' 秒';
    return Math.floor(seconds / 60) + ' 分 ' + (seconds % 60) + ' 秒';
  }
  function renderResult() {
    const r = ses.result;
    $('res-box').innerHTML = `<div class="eyebrow">EXAM COMPLETE</div><h1 class="section-title" style="margin-top:10px">本场考试已完成</h1><div class="result-score">${r.score}<small> 分</small></div><p class="result-message">得分率按独立小题计算，共 ${r.examQids.length} 道整题 / ${r.totalItems} 个小题</p><div class="result-stats"><div class="result-stat"><b class="ok-text">${r.rightItems}</b><span>小题答对</span></div><div class="result-stat"><b>${r.allRightQs}</b><span>整题全对</span></div><div class="result-stat"><b class="bad-text">${r.unans}</b><span>未答小题</span></div><div class="result-stat"><b style="font-size:15px">${durationText(r.elapsed)}</b><span>本场用时</span></div></div><div class="result-actions"><button class="btn primary" id="res-review">逐题回顾解析</button><button class="btn danger" id="res-wrong"${r.rightItems === r.totalItems ? ' disabled' : ''}>只看本次错题</button><button class="btn" id="res-home">返回首页</button><button class="btn" id="res-history">历史考试档案</button></div>`;
    showView('result');
    $('res-review').onclick = () => {
      ses.qids = r.examQids.slice();
      ses.idx = 0;
      ses.title = bank.bankName + ' · 考试逐题回顾';
      showView('practice');
      renderQuestion();
    };
    $('res-wrong').onclick = () => {
      const wrongIds = r.examQids.filter(id => !isQAllRight(id));
      if (!wrongIds.length) { toast('本次考试没有错题'); return; }
      ses.qids = wrongIds;
      ses.idx = 0;
      ses.title = '本次考试 · 错题回顾';
      showView('practice');
      renderQuestion();
    };
    $('res-home').onclick = () => { showView('home'); renderHome(); showHomePanel('overview'); };
    applyOfficialResultUI();
  }

  // ===== Answer sheet, rendered 100 cells at a time =====
  function openCard() {
    if (!ses) return;
    cardPage = Math.floor(ses.idx / CARD_PAGE_SIZE);
    renderAnswerCard();
    openModal('mask');
  }
  function renderAnswerCard() {
    const pageCount = Math.max(1, Math.ceil(ses.qids.length / CARD_PAGE_SIZE));
    cardPage = Math.max(0, Math.min(pageCount - 1, cardPage));
    const start = cardPage * CARD_PAGE_SIZE;
    const pageIds = ses.qids.slice(start, start + CARD_PAGE_SIZE);
    const preExam = ses.exam && !ses.submitted;
    const cells = pageIds.map((id, offset) => {
      const i = start + offset;
      const q = bank.questions[id];
      const multi = q.items.length > 1;
      let cls = '';
      if (ses.exam) {
        if (ses.submitted) cls = isQAllRight(id) ? 'ok' : 'bad';
        else if (q.items.some((_, ii) => ses.picks[aKey(id, ii, multi)])) cls = 'done';
      } else if (st.mode === 'practice') {
        if (filterWrong([id]).length) cls = 'bad';
        else if (q.items.length && q.items.every((_, ii) => itemHasAns(id, ii, multi))) cls = 'ok';
      }
      if (i === ses.idx) cls += ' cur';
      return `<button class="grid-cell ${cls}" data-gi="${i}" aria-label="跳到第 ${i + 1} 题">${i + 1}</button>`;
    }).join('');
    const legend = preExam
      ? '<span class="lg done">已作答</span><span class="lg">未作答</span><span class="lg">外框为当前题</span>'
      : '<span class="lg ok">已做对</span><span class="lg bad">有做错</span><span class="lg done">已作答</span><span class="lg">外框为当前题</span>';
    $('sheet-body').innerHTML = `<div class="dialog-head"><h2 class="dialog-title">答题卡</h2><button class="icon-btn dialog-close" id="sheet-close" aria-label="关闭"><svg class="svg-icon"><use href="#i-close"/></svg></button></div><div class="sheet-meta">${esc(ses.title)} · 共 ${ses.qids.length} 道整题</div><div class="legend">${legend}</div><div class="grid">${cells}</div><div class="sheet-pager"><button class="btn" id="sheet-prev"${cardPage === 0 ? ' disabled' : ''}>上一页</button><button class="text-btn" id="sheet-current">跳至当前题</button><span class="sheet-page-label">${cardPage + 1} / ${pageCount} 页</span><button class="btn" id="sheet-next"${cardPage >= pageCount - 1 ? ' disabled' : ''}>下一页</button></div>${preExam ? '<button class="btn primary wide" id="sheet-submit" style="margin-top:18px">确认交卷</button>' : ''}`;
    $('sheet-close').onclick = () => closeModal('mask');
    $('sheet-prev').onclick = () => { cardPage--; renderAnswerCard(); };
    $('sheet-next').onclick = () => { cardPage++; renderAnswerCard(); };
    $('sheet-current').onclick = () => { cardPage = Math.floor(ses.idx / CARD_PAGE_SIZE); renderAnswerCard(); };
    $('sheet-body').querySelectorAll('[data-gi]').forEach(cell => {
      cell.onclick = () => {
        ses.idx = Number(cell.dataset.gi);
        closeModal('mask');
        renderQuestion();
        window.scrollTo(0, 0);
      };
    });
    if ($('sheet-submit')) $('sheet-submit').onclick = () => { closeModal('mask'); submitExam(); };
  }

  // ===== Offline dictionary =====
  function lookupDict(raw) {
    const dict = bank.dict || {};
    let word = String(raw || '').toLowerCase().trim().replace(/^[^a-z]+|[^a-z]+$/g, '');
    if (!word) return { word: raw, entry: null };
    const candidates = [word];
    if (word.endsWith("'s")) candidates.push(word.slice(0, -2));
    if (word.endsWith('ies')) candidates.push(word.slice(0, -3) + 'y');
    if (word.endsWith('es')) candidates.push(word.slice(0, -2));
    if (word.endsWith('s') && word.length > 3) candidates.push(word.slice(0, -1));
    if (word.endsWith('ing')) candidates.push(word.slice(0, -3), word.slice(0, -3) + 'e', word.slice(0, -4));
    if (word.endsWith('ed')) candidates.push(word.slice(0, -1), word.slice(0, -2), word.slice(0, -3) + 'e');
    for (const candidate of candidates) if (dict[candidate]) return { word: candidate, entry: dict[candidate] };
    return { word, entry: null };
  }
  function wordEntryHtml(word, entry) {
    if (!entry) return `<div class="word-tr">暂未收录“${esc(word)}”的词义</div>`;
    const phonetic = entry.p ? '/' + String(entry.p).replace(/^\/|\/$/g, '') + '/' : '';
    const homophone = entry.c ? `<span class="homophone">谐音 ${esc(entry.c)}</span>` : '';
    return `<div class="word-phon">${esc(phonetic)}${homophone}</div><div class="word-tr">${esc(entry.t)}</div>`;
  }
  function showWord(raw) {
    const result = lookupDict(raw);
    $('word-card').innerHTML = `<div class="dialog-head"><div class="eyebrow">OFFLINE DICTIONARY</div><button class="icon-btn dialog-close" id="word-close" aria-label="关闭"><svg class="svg-icon"><use href="#i-close"/></svg></button></div><div class="word-title">${esc(raw)}</div>${wordEntryHtml(result.word, result.entry)}<button class="btn wide" id="word-done">关闭词典</button>`;
    openModal('word-modal');
    $('word-close').onclick = $('word-done').onclick = () => closeModal('word-modal');
  }

  // ===== Debounced, chunked search with escaped summaries =====
  function openSearch() {
    closeNav();
    openModal('search-box');
    setTimeout(() => $('search-input').focus(), 30);
  }
  function searchText(qid) {
    const cache = searchTextCache[bank.bankId] || (searchTextCache[bank.bankId] = {});
    if (cache[qid] !== undefined) return cache[qid];
    const q = bank.questions[qid];
    const parts = [stripHtml(q.content), stripHtml(q.trans || '')];
    for (const it of q.items || []) {
      parts.push(stripHtml(it.ask || ''), stripHtml(it.askTrans || ''), stripHtml(it.resolve || ''));
      for (const o of it.opts || []) parts.push(stripHtml(o.oText || ''), stripHtml(o.oTranslation || ''));
    }
    cache[qid] = parts.join(' ').toLowerCase();
    return cache[qid];
  }
  function scheduleSearch() {
    clearTimeout(searchTimer);
    // Invalidate old results immediately so a fast click cannot open a previous query's hit.
    searchTicket++;
    const raw = $('search-input').value.trim();
    $('search-res').innerHTML = raw
      ? '<div class="res-tip">正在检索“' + esc(raw) + '”…</div>'
      : '<div class="empty"><svg class="svg-icon"><use href="#i-search"/></svg><div>输入关键词，在当前题库中查找</div></div>';
    searchTimer = setTimeout(runSearch, 260);
  }
  function runSearch() {
    const raw = $('search-input').value.trim();
    const ticket = ++searchTicket;
    if (!raw) {
      $('search-res').innerHTML = '<div class="empty"><svg class="svg-icon"><use href="#i-search"/></svg><div>输入关键词，在当前题库中查找</div></div>';
      return;
    }
    let dictHtml = '';
    if (/^[A-Za-z'\-]+$/.test(raw)) {
      const result = lookupDict(raw);
      dictHtml = `<div class="search-dict"><div class="eyebrow">OFFLINE DICTIONARY</div><div class="word-title" style="font-size:23px;margin-top:5px">${esc(result.word)}</div>${wordEntryHtml(result.word, result.entry)}</div>`;
    }
    $('search-res').innerHTML = dictHtml + '<div class="res-tip">正在当前题库中检索…</div>';
    const keywords = raw.toLowerCase().split(/\s+/);
    const ids = allIds();
    const hits = [];
    let cursor = 0;
    const bankId = bank.bankId;
    function chunk() {
      if (ticket !== searchTicket || bankId !== bank.bankId) return;
      const end = Math.min(ids.length, cursor + 100);
      for (; cursor < end; cursor++) {
        const id = ids[cursor];
        const text = searchText(id);
        if (keywords.every(keyword => text.includes(keyword))) hits.push(id);
        if (hits.length >= SEARCH_LIMIT) break;
      }
      if (cursor < ids.length && hits.length < SEARCH_LIMIT) setTimeout(chunk, 0);
      else renderSearchResults(dictHtml, hits);
    }
    chunk();
  }
  function renderSearchResults(dictHtml, hits) {
    const tip = `找到相关题目 ${hits.length} 条${hits.length >= SEARCH_LIMIT ? '（最多保留前 ' + SEARCH_LIMIT + ' 条）' : ''}` +
      (hits.length ? ' · <a id="search-all">练习这些题目</a>' : '');
    const list = hits.slice(0, SEARCH_RENDER_LIMIT).map((id, i) => {
      const q = bank.questions[id];
      const qText = stripHtml(q.content) || stripHtml(q.items[0] && q.items[0].ask || '');
      const trans = q.trans ? stripHtml(q.trans).slice(0, 80) : '';
      return `<button class="search-item" data-si="${i}">${esc(qText.slice(0, 110))}${trans ? `<span class="search-trans">${esc(trans)}</span>` : ''}<span class="search-answer">正确答案：${esc(qCorrect(q))}</span></button>`;
    }).join('');
    $('search-res').innerHTML = dictHtml + `<div class="res-tip">${tip}${hits.length > SEARCH_RENDER_LIMIT ? ' · 当前显示前 ' + SEARCH_RENDER_LIMIT + ' 条' : ''}</div>` +
      (list || '<div class="empty">没有找到匹配题目，换个关键词试试</div>');
    if ($('search-all')) $('search-all').onclick = () => {
      closeModal('search-box');
      startSession(hits, '搜索结果练习', false);
    };
    $('search-res').querySelectorAll('[data-si]').forEach(el => {
      el.onclick = () => {
        closeModal('search-box');
        startSession(hits, '搜索结果练习', false);
        ses.idx = Number(el.dataset.si);
        renderQuestion();
      };
    });
  }

  // ===== Event wiring =====
  $('sel-bank').onchange = ev => requestBankSwitch(ev.target.value);
  $('sel-bank-mobile').onchange = ev => requestBankSwitch(ev.target.value);
  $('sel-cat').onchange = renderCatTree;
  $('chapter-filter').oninput = renderChapters;
  $('q-all').onclick = () => startSession(allIds(), '全部顺序练习', false, { seqKey: 'all' });
  $('q-rand').onclick = () => startSession(allIds(), '全部随机练习', true);
  $('q-exam').onclick = startExam;
  $('q-wrong').onclick = () => startSession(filterWrong(allIds()), '错题重练', false, { kind: 'wrong', fromWrong: true });
  $('q-fav').onclick = () => startSession(allIds().filter(id => bs.fav[id]), '收藏练习', false);
  $('q-clear').onclick = () => {
    showConfirm('将清空本题库在本离线网页中的做题、错题和收藏记录，其他题库不受影响。此操作无法撤销。', () => {
      st.banks[bank.bankId] = { ans: {}, wrong: {}, fav: {} };
      bs = st.banks[bank.bankId];
      ses = null;
      if (st.seqPos) delete st.seqPos[bank.bankId];
      persist();
      closeModal('settings-modal');
      showView('home');
      renderHome();
      showHomePanel('overview');
      toast('本套题库的练习记录已清空');
    }, '清空本套练习记录');
  };
  document.querySelectorAll('[data-nav]').forEach(btn => {
    btn.onclick = () => {
      const nav = btn.dataset.nav;
      if (nav === 'wrong') {
        const ids = filterWrong(allIds());
        closeNav();
        if (ids.length) startSession(ids, '错题重练', false, { kind: 'wrong', fromWrong: true }); else toast('当前没有错题');
      } else if (nav === 'fav') {
        const ids = allIds().filter(id => bs.fav[id]);
        closeNav();
        if (ids.length) startSession(ids, '收藏练习', false); else toast('当前没有收藏题');
      } else showHomePanel(nav);
    };
  });
  document.querySelectorAll('[data-mobile-nav]').forEach(btn => {
    btn.onclick = () => btn.dataset.mobileNav === 'search' ? openSearch() : showHomePanel(btn.dataset.mobileNav);
  });
  $('btn-menu').onclick = () => { $('sidebar').classList.add('open'); $('nav-mask').classList.add('show'); };
  $('nav-mask').onclick = closeNav;
  $('side-search').onclick = openSearch;
  $('btn-search').onclick = openSearch;
  $('btn-settings').onclick = () => { syncSettings(); openModal('settings-modal'); };
  $('btn-dark').onclick = () => { st.dark = !st.dark; persist(); applyTheme(); };
  $('btn-mode-practice').onclick = () => setMode('practice');
  $('btn-mode-recite').onclick = () => setMode('recite');
  $('btn-rand').onclick = () => { st.randomOrder = !st.randomOrder; persist(); syncSettings(); };
  $('btn-trans').onclick = () => {
    st.showTrans = !st.showTrans; persist(); syncSettings();
    if (ses && !$('view-practice').hidden) renderQuestion();
  };
  $('btn-opttr').onclick = () => {
    st.showOptTrans = !st.showOptTrans; persist(); syncSettings();
    if (ses && !$('view-practice').hidden) renderQuestion();
  };
  $('btn-fminus').onclick = () => { st.fontSize = Math.max(13, st.fontSize - 1); persist(); applyTheme(); };
  $('btn-fplus').onclick = () => { st.fontSize = Math.min(28, st.fontSize + 1); persist(); applyTheme(); };
  $('p-prev').onclick = prevQ;
  $('p-next').onclick = nextQ;
  $('p-cardbtn').onclick = openCard;
  $('aside-card').onclick = openCard;
  $('p-fav').onclick = () => {
    if (!ses) return;
    const id = ses.qids[ses.idx];
    if (bs.fav[id]) delete bs.fav[id]; else bs.fav[id] = 1;
    persist();
    renderQuestion();
  };
  $('p-back').onclick = () => {
    const goHome = () => { showView('home'); renderHome(); showHomePanel('overview'); };
    if (ses && ses.exam && !ses.submitted && Object.keys(ses.picks).length) {
      showConfirm('考试尚未交卷，返回首页将丢失本次未交卷作答。确定返回吗？', goHome, '离开本场考试');
    } else goHome();
  };

  // Capture dictionary links before option handlers; stopImmediatePropagation is intentional.
  $('q-card').addEventListener('click', ev => {
    const a = ev.target && ev.target.closest ? ev.target.closest('a') : null;
    if (a) {
      ev.preventDefault();
      ev.stopPropagation();
      ev.stopImmediatePropagation();
      showWord(a.textContent || '');
    }
  }, true);
  $('q-card').addEventListener('click', ev => {
    const option = ev.target && ev.target.closest ? ev.target.closest('.opt') : null;
    if (!option || !$('q-card').contains(option)) return;
    if (ev.target.closest && ev.target.closest('a')) return;
    chooseOption(Number(option.dataset.ii), option.dataset.opt);
  });
  $('q-card').addEventListener('keydown', ev => {
    if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('opt')) {
      ev.preventDefault();
      chooseOption(Number(ev.target.dataset.ii), ev.target.dataset.opt);
    }
  });

  $('search-input').oninput = scheduleSearch;
  $('search-close').onclick = () => { searchTicket++; closeModal('search-box'); };
  document.querySelectorAll('[data-close]').forEach(btn => { btn.onclick = () => closeModal(btn.dataset.close); });
  $('confirm-cancel').onclick = () => { confirmAction = null; closeModal('confirm-modal'); };
  $('confirm-ok').onclick = () => {
    const action = confirmAction;
    confirmAction = null;
    closeModal('confirm-modal');
    if (action) action();
  };
  MODAL_IDS.forEach(id => {
    $(id).addEventListener('click', ev => { if (ev.target === $(id)) closeModal(id); });
  });
  document.addEventListener('keydown', ev => {
    if (ev.key === 'Escape') {
      const open = MODAL_IDS.find(id => $(id) && !$(id).hidden);
      if (open) { closeModal(open); return; }
      closeNav();
    }
    const modalOpen = MODAL_IDS.some(id => !$(id).hidden);
    if (modalOpen || !ses || $('view-practice').hidden) return;
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.key === 'ArrowRight') nextQ();
    if (ev.key === 'ArrowLeft') prevQ();
  });


  // ================= V2 扩展模块（全部位于 clientApp 内部，自包含，纯离线） =================
  let ext = loadExt();
  let dataStamp = 0;
  let simOpenQid = '';
  let knState = { tab: 'rank', scope: 'all', kw: '', only80: false };
  let trendMode = 'q';
  let hideKw = '';
  let exDetailId = '';
  let exDetailWrongOnly = false;
  let examTimer = null;
  let lastTickAt = Date.now();
  const knotQCache = {};

  function bumpDataStamp() { dataStamp++; }
  function todayLocalKey(ts) {
    const d = new Date(ts || Date.now());
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + m + '-' + day;
  }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    const mm = String(m).padStart(2, '0'), ss = String(s).padStart(2, '0');
    return (h > 0 ? h + ':' : '') + mm + ':' + ss;
  }
  function fmtShortDateTime(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return (d.getMonth() + 1) + '-' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }
  function typeNameZh(t) {
    return { '1': '单选题', '2': '判断题', '3': '材料题' }[String(t)] || ('题型' + t);
  }
  function defaultExt() {
    return { v: 2, settings: { autoRemoveWrong: false, autoRemoveN: 1, hideErrorOption: false }, banks: {}, daily: {}, exams: [] };
  }
  function loadExt() {
    const base = defaultExt();
    try {
      const raw = MOBILE_KV.getItem(LS_EXT);
      if (!raw) return base;
      const j = JSON.parse(raw);
      if (!j || typeof j !== 'object') return base;
      if (j.settings && typeof j.settings === 'object') {
        if (typeof j.settings.autoRemoveWrong === 'boolean') base.settings.autoRemoveWrong = j.settings.autoRemoveWrong;
        if ([1, 2, 3].indexOf(Number(j.settings.autoRemoveN)) >= 0) base.settings.autoRemoveN = Number(j.settings.autoRemoveN);
        if (typeof j.settings.hideErrorOption === 'boolean') base.settings.hideErrorOption = j.settings.hideErrorOption;
      }
      if (j.banks && typeof j.banks === 'object') base.banks = j.banks;
      if (j.daily && typeof j.daily === 'object') base.daily = j.daily;
      if (Array.isArray(j.exams)) base.exams = j.exams.filter(r => r && typeof r === 'object' && Array.isArray(r.qids)).slice(0, 60);
    } catch (e) {}
    return base;
  }
  function bankExt(bid) {
    const id = bid || bank.bankId;
    if (!ext.banks[id] || typeof ext.banks[id] !== 'object') ext.banks[id] = {};
    const eb = ext.banks[id];
    if (!eb.notes || typeof eb.notes !== 'object') eb.notes = {};
    if (!eb.hide || typeof eb.hide !== 'object') eb.hide = {};
    if (!eb.wbook || typeof eb.wbook !== 'object') eb.wbook = {};
    return eb;
  }
  function persistExt(silent) {
    try {
      if (typeof applyingExternalSync !== 'undefined' && applyingExternalSync) return true;
      const s = JSON.stringify(ext);
      if (s.length > 4800000) {
        if (!silent) toast('本地扩展数据接近浏览器 5MB 上限，请先删除部分笔记图片或在「学习数据」导出备份');
        return false;
      }
      MOBILE_KV.setItem(LS_EXT, s);
      return true;
    } catch (e) {
      if (!silent) toast('浏览器本地存储空间不足，本次保存未能写入。建议在「学习数据」导出备份后清理笔记图片');
      return false;
    }
  }
  function isQHidden(qid) {
    const b = ext.banks[bank.bankId];
    return !!(b && b.hide && b.hide[qid]);
  }
  function wholeQResult(qid) {
    // 按原模块 B（calculateQuestionAnswerResult）由小题选项推导整题 answerResult：
    // 任一已答小题错误 => '2'；全部小题已答且无错 => '1'；部分作答无错 => null（未完成）
    const q = bank.questions[qid];
    if (!q) return null;
    const multi = q.items.length > 1;
    let allAns = true;
    for (let ii = 0; ii < q.items.length; ii++) {
      const v = bs.ans[aKey(qid, ii, multi)];
      if (!v || v === '（未答）') { allAns = false; continue; }
      if (v !== correctKey(q.items[ii])) return '2';
    }
    return allAns ? '1' : null;
  }
  function cleanSimHtml(html) {
    return resolveHtmlImgs(String(html || '').replace(/<\/?a\b[^>]*>/gi, ''));
  }
  function getSimList(qid) {
    const arr = (EX.sim && EX.sim[qid]) ? EX.sim[qid] : [];
    return arr.filter(id => id && id !== qid && bank.questions[id]);
  }
  function getKnowBank() {
    return (EX.know && EX.know[bank.bankId]) || { sections: {}, knots: {}, qk: {} };
  }
  function getKnotQMap() {
    const bid = bank.bankId;
    if (knotQCache[bid]) return knotQCache[bid];
    const kn = getKnowBank();
    const map = {};
    for (const kid of Object.keys(kn.knots)) map[kid] = [];
    for (const qid of Object.keys(bank.questions)) {
      const ks = kn.qk[qid];
      if (!ks) continue;
      for (const kid of ks) if (map[kid]) map[kid].push(qid);
    }
    knotQCache[bid] = map;
    return map;
  }

  // ---------- 每日统计（原模块 Ae / bba4 口径：按作答小题次累加 questionNum/correctNum/wrongNum，不去重） ----------
  function addDaily(bid, entries, secTotal) {
    if (!entries.length && !secTotal) return;
    const dbank = ext.daily[bid] || (ext.daily[bid] = {});
    const dk = todayLocalKey();
    const row = dbank[dk] || (dbank[dk] = { q: 0, c: 0, w: 0, t: 0 });
    for (const e of entries) {
      row.q += 1;
      if (e.ok) row.c += 1; else row.w += 1;
    }
    row.t += Math.max(0, Math.round(secTotal || 0));
  }
  function recordPracticeAnswer(qid, ii, opt, ok, prev) {
    const eb = bankExt(bank.bankId);
    if (ok) {
      if (eb.wbook[qid]) eb.wbook[qid].streak = (eb.wbook[qid].streak || 0) + 1;
    } else {
      const rec = eb.wbook[qid] || { w: 0, last: 0, streak: 0 };
      rec.w = (rec.w || 0) + 1;
      rec.last = Date.now();
      rec.streak = 0;
      eb.wbook[qid] = rec;
    }
    addDaily(bank.bankId, [{ ok }], 0);
    bumpDataStamp();
    persistExt();
  }
  function maybeAutoRemoveWrongAfterRender(qid, ii, key, ok) {
    if (!ok || !ses || ses.exam) return;
    const fromWrong = ses.kind === 'wrong' || ses.fromWrong === '1';
    if (!fromWrong || !ext.settings.autoRemoveWrong) return;
    const needN = Math.max(1, Number(ext.settings.autoRemoveN) || 1);
    const eb = bankExt(bank.bankId);
    const streak = (eb.wbook[qid] && eb.wbook[qid].streak) || 1;
    if (streak >= needN) {
      // 原规则：开关开启且来自错题来源练习，答对后 removeQuestionWrong 移出
      delete eb.wbook[qid];
      delete bs.wrong[key];
      persist();
      persistExt(true);
      renderQuestion();
      toast('答对已达条件，已从错题本移出');
    } else {
      // 连续答对 N 次（>1 为离线自定扩展）：未达标前保留当前错题标记
      bs.wrong[key] = 1;
      persist();
      toast('连续答对 ' + streak + '/' + needN + ' 次后自动移出');
    }
  }

  // ---------- 计时器与官方全真模拟组卷/判分 ----------
  function stopExamTimer() {
    if (examTimer) { clearInterval(examTimer); examTimer = null; }
  }
  function startExamClock() {
    stopExamTimer();
    lastTickAt = Date.now();
    examTimer = setInterval(updateExamTimerUI, 1000);
  }
  function updateExamTimerUI() {
    const el = $('p-timer');
    if (!el) return;
    if (!ses || !ses.exam || ses.submitted || $('view-practice').hidden) { el.hidden = true; return; }
    const elapsed = Math.floor((Date.now() - ses.startTime) / 1000);
    if (ses.rule && Number(ses.rule.totalTimeMin) > 0) {
      const totalSec = Number(ses.rule.totalTimeMin) * 60;
      const rem = totalSec - elapsed;
      el.hidden = false;
      el.textContent = '剩余 ' + fmtClock(rem);
      el.classList.toggle('amber', rem <= 300);
      if (rem <= 0 && !ses.submitted) {
        toast('考试时间到，已自动交卷');
        finalizeExam(true);
      }
    } else {
      el.hidden = false;
      el.textContent = '用时 ' + fmtClock(elapsed);
      el.classList.remove('amber');
    }
  }
  function wholeUnanswered(qid) {
    return wholeQResult(qid) === null;
  }
  function getExamObjectList(exData) {
    return (exData && exData.objects && exData.objects.length) ? exData.objects : [{ objectId: '', objectName: '默认适用对象', ruleId: exData ? exData.curRule : null }];
  }
  function matchInnerRules(exData, ruleId, qCategory) {
    const cat = String(qCategory || '1');
    const outer = (exData.rules || []).find(r => String(r.ruleId) === String(ruleId)) || (exData.rules && exData.rules[0]);
    if (!outer) return { outer: null, parts: [] };
    const inner = Array.isArray(outer.ruleList) ? outer.ruleList : [];
    const parts = inner.filter(p => String(p.questionCategory == null ? '1' : p.questionCategory) === cat);
    return { outer, parts: parts.length ? parts : (inner.length ? [inner[0]] : []) };
  }
  function getObjectPool(bid, objectId, cat) {
    const pool = [];
    const objIds = EX.objIds || {};
    const qcat = (EX.qcat && EX.qcat[bid]) || {};
    for (const qid of Object.keys(bank.questions)) {
      if (isQHidden(qid)) continue;
      const oids = objIds[qid];
      if (objectId != null && objectId !== '' && oids && oids.indexOf('#' + objectId + '#') < 0) continue;
      const c = qcat[qid] || '1';
      if (cat && c !== String(cat)) continue;
      pool.push(qid);
    }
    return pool;
  }
  // 原 le + ce + fe + me（模块 c2ed 1103–1286）离线等价移植：
  // 优先按 exam_random_rule 的 knotId(navType=3 考点) minNum/maxNum 配额抽题，未做题优先、已做题补足，不足时从同题型剩余池补齐。
  function buildOfficialQids(parts, exData, objectId, pool) {
    const bid = bank.bankId;
    const knQMap = getKnotQMap();
    const poolSet = new Set(pool);
    const rrEntry = exData.randomRules ? exData.randomRules[String(objectId)] : null;
    const useBlueprint = !!(rrEntry && rrEntry.ruleType === '1' && Array.isArray(rrEntry.list) && rrEntry.list.length);
    const rrList = useBlueprint ? rrEntry.list : [];
    const qTypeOf = {};
    for (const qid of pool) qTypeOf[qid] = String(bank.questions[qid].type || '1');
    const poolByType = {};
    for (const qid of pool) {
      const t = qTypeOf[qid];
      if (!poolByType[t]) poolByType[t] = [];
      poolByType[t].push(qid);
    }
    const used = new Set();
    const out = [];
    for (const part of parts) {
      const items = Array.isArray(part.ruleitemList) ? part.ruleitemList : [];
      for (const ri of items) {
        const qt = String(ri.questionType);
        const want = Number(ri.ritemNum) || 0;
        if (want <= 0) continue;
        let chosen = [];
        if (useBlueprint) {
          // 构建该题型的考点分桶与长度映射
          const typeAll = poolByType[qt] || [];
          const typeInPool = new Set(typeAll);
          const rrs = rrList.filter(s => String(s.questionType) === qt);
          const buckets = {}, lenMap = {};
          for (const s of rrs) {
            const kid = String(s.navId);
            if (buckets[kid]) continue;
            const arr = (knQMap[kid] || []).filter(id => typeInPool.has(id));
            buckets[kid] = arr;
            lenMap[kid] = arr.length;
          }
          const rItemTarget = want;
          const countMap = {};
          let doneFlag = false;
          for (let pass = 0; pass < 10; pass++) {
            for (const k in countMap) delete countMap[k];
            const shuffledRrs = shuffle(rrs.slice());
            for (const s of shuffledRrs) {
              if (doneFlag) break;
              const l = lenMap[s.navId] || 0;
              let n = Math.round(Math.random() * (Number(s.maxNum) - Number(s.minNum)) + Number(s.minNum));
              if (!Number.isFinite(n)) n = 0;
              if (n < 0) n = 0;
              if (n > l) n = l;
              let a = 0;
              for (const kk in countMap) a += countMap[kk];
              if (a >= rItemTarget) { doneFlag = true; break; }
              if (a + n >= rItemTarget) { n = rItemTarget - a; countMap[s.navId] = n; doneFlag = true; break; }
              countMap[s.navId] = n;
            }
            if (rItemTarget <= 0) break;
          }
          chosen = [];
          for (const kid of Object.keys(countMap)) {
            const targetK = countMap[kid];
            if (!targetK) continue;
            const cand0 = shuffle((buckets[kid] || []).filter(id => !used.has(id)));
            const un = [], dn = [];
            for (const id of cand0) (wholeUnanswered(id) ? un : dn).push(id);
            const cand = un.concat(dn);
            let got = 0;
            for (const id of cand) {
              if (used.has(id)) continue;
              chosen.push(id); used.add(id); got++;
              if (got >= targetK) break;
            }
          }
        }
        // 配额未满足或未启用蓝图：按原 me/fe 规则（未做优先、随机抽取、不足从同题型剩余池补齐）补足到 want
        if (chosen.length < want) {
          const rem = (poolByType[qt] || []).filter(id => !used.has(id));
          const remShuf = shuffle(rem);
          const un2 = [], dn2 = [];
          for (const id of remShuf) (wholeUnanswered(id) ? un2 : dn2).push(id);
          const cand2 = un2.concat(dn2);
          for (const id of cand2) {
            if (chosen.length >= want) break;
            chosen.push(id); used.add(id);
          }
        }
        out.push.apply(out, chosen.slice(0, want));
      }
    }
    return out;
  }

  function startOfficialExam(objectId, ruleId) {
    const exData = (EX.exam && EX.exam[bank.bankId]) || {};
    const obj = getExamObjectList(exData).find(o => String(o.objectId) === String(objectId)) || { objectId: objectId || '', objectName: '默认适用对象', ruleId };
    const effRuleId = ruleId != null ? ruleId : obj.ruleId;
    const mr = matchInnerRules(exData, effRuleId, '1');
    const outer = mr.outer;
    if (!outer || !mr.parts.length) { toast('本地未找到该题库的官方组卷规则'); return; }
    const pool = getObjectPool(bank.bankId, obj.objectId, '1');
    const qids = buildOfficialQids(mr.parts, exData, obj.objectId, pool);
    if (!qids.length) { toast('可抽题目为空（可能已全部斩题），无法组卷'); return; }
    const totalScore = mr.parts.reduce((s, p) => s + (parseFloat(p.totalScore) || 0), 0) || 100;
    const passScore = mr.parts.length === 1 && mr.parts[0].passScore != null ? parseFloat(mr.parts[0].passScore) : (mr.parts.reduce((s, p) => s + (parseFloat(p.passScore) || 0), 0));
    const totalTimeMin = Number(outer.totalTime) || 0;
    const ruleItems = [];
    mr.parts.forEach(p => { (p.ruleitemList || []).forEach(ri => ruleItems.push(ri)); });
    ses = {
      qids: qids,
      idx: 0,
      title: (obj.objectName ? obj.objectName + ' · ' : '') + (outer.ruleName || '官方规则模拟'),
      exam: true,
      examKind: 'official',
      picks: {},
      startTime: Date.now(),
      submitted: false,
      rule: {
        ruleId: outer.ruleId,
        ruleName: outer.ruleName || '模拟考试',
        objectId: obj.objectId,
        objectName: obj.objectName,
        totalTimeMin: totalTimeMin,
        totalScore: totalScore,
        passScore: passScore,
        ruleItems: ruleItems
      }
    };
    closeModal('exam-modal');
    stopExamTimer();
    startExamClock();
    showView('practice');
    renderQuestion();
    toast('已按官方规则组卷：' + qids.length + ' 道大题，满分 ' + totalScore + ' 分，及格 ' + passScore + ' 分');
  }

  function afterExamScored(allItemsList, auto) {
    const bid = bank.bankId;
    const eb = bankExt(bid);
    const dailyArr = [];
    for (const it of allItemsList) {
      if (!it.answered) continue;
      const q = bank.questions[it.qid];
      const qid = it.qid;
      if (it.ok) {
        if (eb.wbook[qid]) eb.wbook[qid].streak = (eb.wbook[qid].streak || 0) + 1;
      } else {
        const rec = eb.wbook[qid] || { w: 0, last: 0, streak: 0 };
        rec.w = (rec.w || 0) + 1; rec.last = Date.now(); rec.streak = 0;
        eb.wbook[qid] = rec;
      }
      dailyArr.push({ ok: it.ok });
    }
    addDaily(bid, dailyArr, 0);

    let score = ses.result.score, passScore = 60, totalScore = 100, examResult = score >= 60 ? '1' : '2', mustFail = false;
    let qWrongNum = 0, qCorrectNum = 0;
    const scores = {};
    const perQ = {};
    if (ses.examKind === 'official' && ses.rule) {
      score = 0; // 官方卷严格按 ruleItem singleScore 从 0 累加，不叠用 V1 百分制得分
      totalScore = ses.rule.totalScore || 100;
      passScore = Number(ses.rule.passScore) || 0;
      const sMap = {};
      (ses.rule.ruleItems || []).forEach(ri => { sMap[String(ri.questionType)] = parseFloat(ri.singleScore); });
      // 按大题统计 n（有答错小题）/ t（有未答小题）/ 全对，完全对齐原 submitPaper(be) 计分逻辑
      for (const qid of ses.qids) {
        const q = bank.questions[qid];
        if (!q) continue;
        const multi = q.items.length > 1;
        let hadWrong = false, hadUn = false;
        for (let ii = 0; ii < q.items.length; ii++) {
          const k = aKey(qid, ii, multi);
          const pick = ses.picks[k];
          const unit = Number.isFinite(sMap[String(q.type)]) ? sMap[String(q.type)] : 0;
          let s = 0;
          if (!pick || pick === '（未答）') { hadUn = true; }
          else if (pick === correctKey(q.items[ii])) { s = unit; } else { hadWrong = true; }
          scores[k] = s;
          score += s;
        }
        if (hadWrong) qWrongNum++;
        if (!hadWrong && !hadUn) qCorrectNum++;
        if ((hadWrong || hadUn) && EX.must && EX.must[qid]) mustFail = true;
      }
      // 与原 submitPaper(be) 一致：d.score = 原始累加分 o，不做四舍五入；examResult = o < passScore ? '2' : '1'（附必对题否决）
      examResult = (score >= passScore && !mustFail) ? '1' : '2';
      ses.result.score = score;
      ses.result.official = {
        totalScore: totalScore, passScore: passScore, examResult: examResult, mustFail: mustFail,
        wrongNum: qWrongNum, correctNum: qCorrectNum, ruleName: ses.rule.ruleName,
        objectName: ses.rule.objectName, totalTimeMin: ses.rule.totalTimeMin
      };
    } else {
      // V1 快速随机 160 题：保留百分制得分率，另按大题全对统计供档案展示；60 分及格线仅作自定参考
      for (const qid of ses.qids) { if (isQAllRight(qid)) qCorrectNum++; else qWrongNum++; }
    }
    const now = Date.now();
    const cleanPicks = {};
    for (const k of Object.keys(ses.picks)) if (ses.picks[k]) cleanPicks[k] = ses.picks[k];
    const rec = {
      examId: 'e' + now.toString(36) + Math.random().toString(36).slice(2, 7),
      bankId: bid,
      examKind: ses.examKind || 'quick',
      title: ses.title,
      objectId: ses.rule ? ses.rule.objectId : '',
      objectName: ses.rule ? ses.rule.objectName : '',
      ruleId: ses.rule ? ses.rule.ruleId : '',
      ruleName: ses.examKind === 'official' && ses.rule ? ses.rule.ruleName : '随机 160 题（快速模拟）',
      score: ses.result.score,
      totalScore: totalScore,
      passScore: passScore,
      examResult: examResult,
      mustFail: mustFail,
      wrongNum: qWrongNum,
      correctNum: qCorrectNum,
      questionNum: ses.qids.length,
      totalItems: ses.result.totalItems,
      rightItems: ses.result.rightItems,
      unans: ses.result.unans,
      takeTime: Math.max(0, Math.round((ses.result.elapsed || 0) / 1000)),
      examTime: ses.startTime,
      submitTime: now,
      qids: ses.qids.slice(),
      picks: cleanPicks,
      scores: scores,
      rule: ses.rule || null
    };
    ext.exams.unshift(rec);
    if (ext.exams.length > 50) ext.exams = ext.exams.slice(0, 50);
    if (!persistExt(true)) {
      ext.exams = ext.exams.slice(0, 12);
      if (!persistExt(true)) toast('考试记录已保留在当前页面，但本地存储空间不足，建议导出学习数据备份');
    }
    bumpDataStamp();
  }

  function applyOfficialResultUI() {
    const histBtn = $('res-history');
    if (histBtn) histBtn.onclick = () => { showView('home'); showHomePanel('stats'); setTimeout(() => { const t = $('exam-history-anchor'); if (t) t.scrollIntoView({ block: 'start' }); }, 30); };
    const o = ses && ses.result && ses.result.official;
    if (!o || !$('res-box')) return;
    const scoreEl = $('res-box').querySelector('.result-score');
    if (scoreEl) scoreEl.innerHTML = esc(ses.result.score) + '<small> / ' + esc(o.totalScore) + '</small>';
    const pass = o.examResult === '1';
    const msg = $('res-box').querySelector('.result-message');
    if (msg) {
      msg.innerHTML = '<div style="margin-bottom:8px"><span class="badge ' + (pass ? 'success' : 'danger') + '">' + (pass ? '考试合格' : '考试未合格') + '</span> <span class="badge">满分 ' + esc(o.totalScore) + ' 分 · 及格 ' + esc(o.passScore) + ' 分</span></div>' +
        esc(o.ruleName || '官方规则模拟') + (o.objectName ? ' · ' + esc(o.objectName) : '') +
        '<br><span style="font-size:12px;color:var(--muted)">全对大题 ' + o.correctNum + ' 道 · 答错大题 ' + o.wrongNum + ' 道（另有未答小题按未答计 0 分；各小题按题型分值精确累加）' + (o.mustFail ? '；触发必对题未答对一票否决' : '') + '</span>';
    }
  }

  // ---------- 做题页顶部徽标与扩展展示区（严格防泄题） ----------
  function updatePracticeHeaderBadges(qid) {
    const kb = $('p-kind-badge');
    if (kb) {
      const kindMap = { similar: '相似题组', wrong: '错题重练', hidden: '斩题专项', open3: '公开题库专项', sprint: '精选冲刺专项', note: '带笔记题', know: '考点专项', undone: '未做题专项', done: '已做题专项', examWrong: '考试错题重练' };
      const t = kindMap[ses.kind] || '';
      kb.hidden = !t;
      kb.textContent = t;
    }
    const hb = $('p-hide-badge');
    if (hb) { const h = isQHidden(qid); hb.hidden = !h; }
  }

  function renderPracticeExtras() {
    const box = $('q-extras'), row = $('q-tool-row');
    if (!box || !row) return;
    if (!ses || $('view-practice').hidden) { row.hidden = true; box.innerHTML = ''; return; }
    const qid = ses.qids[ses.idx], q = bank.questions[qid];
    if (!qid || !q) { row.hidden = true; box.innerHTML = ''; return; }
    const preExam = ses.exam && !ses.submitted;
    row.hidden = preExam;
    if (preExam) { box.innerHTML = ''; return; }

    const multi = q.items.length > 1;
    const eb = bankExt(bank.bankId);
    const note = eb.notes[qid];
    const hasNote = !!(note && ((note.text && note.text.trim()) || (note.imgs && note.imgs.length)));
    $('qt-note').classList.toggle('on', hasNote);
    const hiddenQ = !!eb.hide[qid];
    $('qt-hide').classList.toggle('warn', !hiddenQ);
    $('qt-hide').classList.toggle('on', hiddenQ);
    $('qt-hide-label').textContent = hiddenQ ? '恢复' : '斩题';
    const simList = getSimList(qid);
    const simBtn = $('qt-sim');
    simBtn.hidden = !simList.length || ses.kind === 'similar';
    simBtn.classList.toggle('on', simOpenQid === qid);
    $('qt-sim-label').textContent = '相似题(' + simList.length + ')';
    const hasWrongMark = !!eb.wbook[qid] || q.items.some((_, ii) => !!bs.wrong[aKey(qid, ii, multi)]);
    $('qt-remove-wrong').hidden = !hasWrongMark;

    const answeredAny = st.mode === 'recite' || ses.submitted || q.items.some((_, ii) => {
      const v = bs.ans[aKey(qid, ii, multi)];
      return !!v && v !== '（未答）';
    });
    const noteCardHtml = (note && ((note.text && note.text.trim()) || (note.imgs && note.imgs.length)))
      ? '<div class="q-note-card" id="q-note-card"><div class="q-know-head"><span>我的笔记</span><span class="v2-muted">' + esc(fmtShortDateTime(note.updatedAt)) + ' <button class="mini-btn" type="button" data-qex="edit-note">编辑</button></span></div><div class="q-note-text">' + esc(note.text || '').replace(/\n/g, '<br>') + '</div>' + ((note.imgs || []).filter(src => typeof src === 'string' && src.indexOf('data:image/') === 0).map(src => '<img src="' + esc(src) + '" alt="笔记图片">').join('') ? '<div class="q-note-imgs">' + (note.imgs || []).filter(src => typeof src === 'string' && src.indexOf('data:image/') === 0).map(src => '<img src="' + esc(src) + '" alt="笔记图片">').join('') + '</div>' : '') + '</div>'
      : '';
    if (!answeredAny) {
      box.innerHTML = noteCardHtml + '<div class="q-soft-tip">作答本题后可查看所属考点、全网答错率与相似题对比（与原程序解析展示后加载规则一致）。记录心得可随时点上方「笔记」。</div>';
      return;
    }

    const parts = [];
    if (noteCardHtml) parts.push(noteCardHtml);

    const kn = getKnowBank();
    const qkids = (kn.qk[qid] || []).filter(kid => kn.knots[kid]);
    if (qkids.length) {
      const kmap = getKnotQMap();
      let inner = '';
      for (const kid of qkids) {
        const knot = kn.knots[kid];
        const list = kmap[kid] || [];
        const s = calcKnotStat(kid, list);
        const secName = (kn.sections && kn.sections[knot.p]) || '';
        inner += '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:1px dashed var(--line)">' +
          '<div style="min-width:0;flex:1"><div style="font-weight:650;font-size:13px">' + esc(knot.n) + '</div><div class="v2-muted">' + (secName ? esc(secName) + ' · ' : '') + '考点共 ' + s.questionNum + ' 题 · 已练 ' + s.doNum + ' · 正确率 ' + (s.doNum ? s.correctRatio + '%' : '—') + '</div></div>' +
          '<div class="v2-actions"><button class="mini-btn" type="button" data-qex-know="' + esc(kid) + '">练本考点</button></div></div>';
      }
      parts.push('<div class="q-know-card"><div class="q-know-head"><span>所属考点（本地映射）</span></div>' + inner + '<div class="v2-muted" style="font-size:11px;margin-top:6px">原文字讲义存于在线 PDF / 接口，本地未缓存正文，不展示假讲义。</div></div>');
    }

    const chips = [];
    const rates = (EX.rates && EX.rates[qid]) || [];
    q.items.forEach((it, ii) => {
      const r = Number(rates[ii]) || 0;
      if (r > 0) chips.push('<span class="meta-chip">' + (multi ? '小题 ' + (ii + 1) + ' · ' : '') + '全网答错率 ' + r + '%</span>');
    });
    if (eb.wbook[qid] && eb.wbook[qid].w > 0) chips.push('<span class="meta-chip amber">累计答错 ' + eb.wbook[qid].w + ' 次</span>');
    if (multi) chips.push('<span class="meta-chip">材料题共 ' + q.items.length + ' 小题，独立判分</span>');
    if (chips.length) parts.push('<div class="q-meta-chips">' + chips.join('') + '</div>');

    if (simOpenQid === qid && simList.length) parts.push(renderSimilarBox(qid, simList));
    box.innerHTML = parts.join('');
    try { hydrateImgs(box); } catch (e) {}
  }

  function renderSimilarBox(qid, simList) {
    const eb = bankExt(bank.bankId);
    const openQids = simList.filter(id => !eb.hide[id]);
    let html = '<div class="sim-box" id="sim-box"><div class="sim-head"><div><b style="font-size:14px">相似题目推荐</b> <span class="badge brand">关联 ' + simList.length + ' 道题</span></div><span class="v2-muted">对比正确答案，或一键开启相似题组练习</span></div>';
    simList.forEach((sid, idx) => {
      const sq = bank.questions[sid];
      const sMulti = sq.items.length > 1;
      const stemTxt = stripHtml(sq.content).trim();
      html += '<div class="sim-card" data-sim-card="' + esc(sid) + '"><div class="sim-card-head"><span>相似题 ' + (idx + 1) + ' · ' + esc(typeNameZh(sq.type)) + (eb.hide[sid] ? ' · 已斩题' : '') + '</span><button class="mini-btn" type="button" data-sim-one="' + esc(sid) + '">单独练这道</button></div>' +
        (stemTxt ? '<div class="sim-stem">' + cleanSimHtml(sq.content) + '</div>' : '');
      sq.items.forEach((it, ii) => {
        if (sMulti && it.ask) html += '<div class="sim-ask">' + (ii + 1) + '. ' + cleanSimHtml(it.ask) + '</div>';
        html += it.opts.map(o => {
          const on = String(o.oName);
          const isRight = on === correctKey(it);
          return '<div class="sim-opt' + (isRight ? ' sim-right' : '') + '">' + esc(on) + '. ' + cleanSimHtml(o.oText) + (isRight ? '（正确答案）' : '') + '</div>';
        }).join('');
      });
      html += '</div>';
    });
    html += '<div class="sim-foot"><span class="v2-muted">' + (openQids.length ? '练习范围已自动排除已斩题' : '这组相似题已全部斩题，可在下方恢复或单独练习') + '</span><div class="v2-actions"><button class="btn primary" type="button" data-qex="sim-practice"' + (openQids.length ? '' : ' disabled') + '>练习这组相似题（' + openQids.length + '）</button><button class="btn" type="button" data-qex="sim-close">收起</button></div></div></div>';
    return html;
  }

  // ---------- 笔记弹窗与本地存储 ----------
  let noteDraftImgs = [];
  let noteTargetQid = '';
  function currentPracticeQid() { return ses ? ses.qids[ses.idx] : ''; }
  function openNoteEditor(qid) {
    qid = qid || currentPracticeQid();
    if (!qid || !bank.questions[qid]) { toast('请先进入一道题目'); return; }
    if (ses && ses.exam && !ses.submitted) { toast('模拟考试交卷后可查看和编写笔记'); return; }
    noteTargetQid = qid;
    const eb = bankExt(bank.bankId);
    const n = eb.notes[qid] || { text: '', imgs: [] };
    noteDraftImgs = (n.imgs || []).slice();
    $('note-input').value = n.text || '';
    $('note-del').hidden = !eb.notes[qid];
    $('note-target-tip').textContent = '所属题目：' + (stripHtml(bank.questions[qid].content).slice(0, 60) || '材料题').trim() + (bank.questions[qid].items.length > 1 ? '（材料题笔记按整题保存，适用于全部小题）' : '');
    renderNoteDraftImgs();
    openModal('note-modal');
  }
  function renderNoteDraftImgs() {
    $('note-imgs-prev').innerHTML = noteDraftImgs.map((src, i) =>
      '<div class="note-thumb"><img src="' + esc(src) + '" alt="笔记附图"><button type="button" data-rm-nimg="' + i + '" aria-label="移除图片">×</button></div>').join('');
  }
  function compressNoteImage(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error('读取图片失败'));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error('图片解码失败'));
        img.onload = () => {
          const maxSide = 900;
          let w = img.width, h = img.height;
          const scale = Math.min(1, maxSide / Math.max(w, h));
          w = Math.max(1, Math.round(w * scale)); h = Math.max(1, Math.round(h * scale));
          const cv = document.createElement('canvas');
          cv.width = w; cv.height = h;
          cv.getContext('2d').drawImage(img, 0, 0, w, h);
          let out = '';
          for (const q of [0.78, 0.65, 0.5, 0.4]) {
            out = cv.toDataURL('image/jpeg', q);
            if (out.length <= 145000) break;
          }
          if (out.length > 165000) { reject(new Error('图片压缩后仍偏大，请换一张小图')); return; }
          resolve(out);
        };
        img.src = String(reader.result);
      };
      reader.readAsDataURL(file);
    });
  }
  function saveCurrentNote() {
    const qid = noteTargetQid;
    if (!qid) return;
    const text = $('note-input').value.trim();
    const eb = bankExt(bank.bankId);
    const prev = eb.notes[qid];
    if (!text && !noteDraftImgs.length) {
      if (prev) delete eb.notes[qid];
      if (persistExt()) { closeModal('note-modal'); renderPracticeExtras(); toast('笔记已清除'); }
      else if (prev) eb.notes[qid] = prev;
      return;
    }
    eb.notes[qid] = { text: text, imgs: noteDraftImgs.slice(), updatedAt: Date.now() };
    if (persistExt()) {
      closeModal('note-modal');
      renderPracticeExtras();
      toast('笔记已保存到本机离线存储');
    } else if (prev) eb.notes[qid] = prev;
    else delete eb.notes[qid];
  }

  // ---------- 斩题 ----------
  function toggleCurrentHide() {
    const qid = currentPracticeQid();
    if (!qid) return;
    if (ses && ses.exam && !ses.submitted) return;
    const eb = bankExt(bank.bankId);
    if (eb.hide[qid]) { delete eb.hide[qid]; toast('已恢复斩题，普通练习将重新出现'); }
    else { eb.hide[qid] = 1; toast('已斩题（隐藏），新开启的普通练习与模拟考不再出现'); }
    bumpDataStamp();
    persistExt();
    renderQuestion();
  }

  // ---------- 考点掌握度（原模块 b675 + 1804 口径） ----------
  function calcKnotStat(kid, qidsInScope) {
    let doNum = 0, undoNum = 0, correctNum = 0;
    for (const qid of qidsInScope) {
      const r = wholeQResult(qid);
      if (r === '1') { doNum++; correctNum++; }
      else if (r === '2') doNum++;
      else undoNum++;
    }
    const questionNum = qidsInScope.length;
    const correctRatio = doNum > 0 ? parseFloat((correctNum / doNum * 100).toFixed(2)) : 0;
    return { kid, questionNum, doNum, undoNum, correctNum, correctRatio };
  }
  function computeAllKnotStats() {
    const kn = getKnowBank();
    const kqMap = getKnotQMap();
    let scopeSet = null;
    if (knState.scope !== 'all') {
      const ch = (bank.chapters || []).find(c => String(c.id) === String(knState.scope));
      if (ch) scopeSet = new Set(ch.qids);
    }
    const list = [];
    for (const kid of Object.keys(kn.knots)) {
      const raw = kqMap[kid] || [];
      const qids = raw.filter(id => !isQHidden(id) && (!scopeSet || scopeSet.has(id)));
      if (!qids.length) continue;
      list.push(calcKnotStat(kid, qids));
    }
    return list;
  }
  function filterKnotTab(stats, tab) {
    switch (tab) {
      case 'undo': return stats.filter(s => s.doNum === 0);
      case 'part': return stats.filter(s => s.doNum > 0 && s.undoNum > 0);
      case 'done': return stats.filter(s => s.doNum > 0 && s.undoNum === 0);
      case 'bad': return stats.filter(s => s.doNum > 0 && s.undoNum === 0 && s.correctRatio <= 80);
      case 'all': return stats;
      case 'rank': default: return stats.filter(s => s.doNum > 0);
    }
  }
  function renderKnowledgePanel() {
    if (!$('panel-knowledge')) return;
    const kn = getKnowBank();
    const scopeSel = $('kn-scope');
    if (scopeSel) {
      const curVal = knState.scope;
      const chapters = bank.chapters || [];
      scopeSel.innerHTML = '<option value="all">范围：全题库（排除已斩题）</option>' + chapters.map(c => '<option value="' + esc(c.id) + '">' + esc(c.name) + '（' + c.count + '）</option>').join('');
      if (curVal !== 'all' && !chapters.some(c => String(c.id) === String(curVal))) knState.scope = 'all';
      scopeSel.value = knState.scope;
    }
    const stats = computeAllKnotStats();
    const nUndo = stats.filter(s => s.doNum === 0).length;
    const nPart = stats.filter(s => s.doNum > 0 && s.undoNum > 0).length;
    const nDone = stats.filter(s => s.doNum > 0 && s.undoNum === 0).length;
    const nBad = stats.filter(s => s.doNum > 0 && s.undoNum === 0 && s.correctRatio <= 80).length;
    const nAll = stats.length;
    const progress = nAll ? Math.round(nDone / nAll * 1000) / 10 : 0;
    $('kn-kv').innerHTML =
      '<div class="kv-box"><div class="kv-label">本地考点总数</div><div class="kv-value">' + nAll + '<small> 个</small></div></div>' +
      '<div class="kv-box"><div class="kv-label">练完覆盖率</div><div class="kv-value">' + progress + '<small>%</small></div></div>' +
      '<div class="kv-box"><div class="kv-label">未练习 / 未熟练掌握</div><div class="kv-value" style="font-size:18px">' + nUndo + ' <small>/</small> ' + nPart + '</div></div>' +
      '<div class="kv-box"><div class="kv-label">掌握差（练完且 ≤80%）</div><div class="kv-value ' + (nBad ? 'bad' : 'good') + '">' + nBad + '<small> 个</small></div></div>';

    const tabs = [
      ['rank', '薄弱排行'], ['undo', '未练习 ' + nUndo], ['part', '未熟练掌握 ' + nPart],
      ['done', '已掌握 ' + nDone], ['bad', '掌握差 ' + nBad], ['all', '全部 ' + nAll]
    ];
    $('kn-tabs').innerHTML = tabs.map(([k, label]) => '<button type="button" class="pill' + (knState.tab === k ? ' active' : '') + '" data-kntab="' + k + '">' + esc(label) + '</button>').join('');
    $('kn-only80').hidden = knState.tab !== 'rank';
    $('kn-only80').classList.toggle('active', knState.only80);
    $('kn-only80').classList.toggle('on', knState.only80);
    $('kn-only80').textContent = knState.only80 ? '已限定 ≤80%' : '只看 ≤80%';

    let list = filterKnotTab(stats, knState.tab);
    const kw = knState.kw.trim().toLowerCase();
    if (kw) list = list.filter(s => (kn.knots[s.kid].n || '').toLowerCase().indexOf(kw) >= 0);
    if (knState.tab === 'rank' && knState.only80) list = list.filter(s => s.correctRatio <= 80);

    let html = '';
    if (!list.length) {
      html = '<div class="empty"><div>' + (knState.tab === 'rank' || knState.tab === 'bad' ? '当前还没有符合条件的薄弱考点，先去刷几组题再来查看掌握度变化吧。' : '没有符合筛选条件的考点') + '</div></div>';
      $('kn-list').innerHTML = html;
      return;
    }
    if (knState.tab === 'rank') {
      list.sort((a, b) => (a.correctRatio - b.correctRatio) || ((a.questionNum - a.correctNum) - (b.questionNum - b.correctNum)));
      html = '<div style="padding:12px 20px 6px" class="v2-muted">自定排序视图：按已练考点正确率从低到高排列（剩余按错题量排序），最多显示前 300 个；点「掌握差」查看原程序口径分类。</div>';
      html += list.slice(0, 300).map((s, i) => knotRowHtml(s, kn, '#' + (i + 1), true)).join('');
      $('kn-list').innerHTML = html;
      return;
    }
    // 原程序树形结构：parentId 挂到 navType='2' 章节下
    const bySec = {};
    for (const s of list) {
      const pid = (kn.knots[s.kid] && kn.knots[s.kid].p) || '_other';
      if (!bySec[pid]) bySec[pid] = [];
      bySec[pid].push(s);
    }
    html = '<div class="v2-tree-details" style="padding-top:8px;padding-bottom:12px">';
    for (const pid of Object.keys(bySec)) {
      const secName = (kn.sections && kn.sections[pid]) || (pid === '_other' ? '未分组考点' : pid);
      html += '<details class="tree-node" open><summary>' + esc(secName) + '<span class="tree-cnt">' + bySec[pid].length + ' 个考点</span></summary><div class="v2-knot-leaf">' +
        bySec[pid].map(s => knotRowHtml(s, kn, '', false)).join('') + '</div></details>';
    }
    html += '</div>';
    $('kn-list').innerHTML = html;
  }
  function knotRowHtml(s, kn, prefixLabel, showRank) {
    const knot = kn.knots[s.kid];
    const pctW = s.doNum ? Math.max(2, Math.min(100, s.correctRatio)) : 0;
    const ratioCls = s.doNum === 0 ? '' : (s.correctRatio <= 80 ? 'danger' : (s.correctRatio >= 90 ? 'success' : 'brand'));
    return '<div class="v2-item kn-row" data-knotid="' + esc(s.kid) + '" data-do="' + s.doNum + '" data-undo="' + s.undoNum + '" data-ratio="' + s.correctRatio + '" data-num="' + s.questionNum + '">' +
      '<div class="v2-item-main"><div class="v2-item-name">' + (showRank && prefixLabel ? '<span class="badge" style="margin-right:6px">' + esc(prefixLabel) + '</span>' : '') + esc(knot.n) + '</div>' +
      '<div class="v2-item-meta"><span>题数 ' + s.questionNum + '</span><span>已练 ' + s.doNum + '</span><span>未练 ' + s.undoNum + '</span>' + (s.doNum ? '<span>正确率 ' + s.correctRatio + '%</span>' : '<span>未练习</span>') + '</div></div>' +
      '<div class="v2-item-side">' + (s.doNum ? '<span class="badge ' + ratioCls + '">' + s.correctRatio + '%</span>' : '') + '<div class="bar" style="width:76px"><i style="width:' + pctW + '%"></i></div><div class="v2-actions"><button class="mini-btn" type="button" data-know-prac="' + esc(s.kid) + '">练习</button><button class="mini-btn" type="button" data-know-wrong="' + esc(s.kid) + '">练错题</button></div></div></div>';
  }
  function practiceKnot(kid, wrongOnly) {
    const kqMap = getKnotQMap();
    let qids = (kqMap[kid] || []).filter(id => !isQHidden(id));
    if (wrongOnly) {
      qids = qids.filter(qid => {
        const q = bank.questions[qid], multi = q.items.length > 1;
        return q.items.some((_, ii) => !!bs.wrong[aKey(qid, ii, multi)]) || wholeQResult(qid) === '2';
      });
    }
    const kn = getKnowBank();
    if (!qids.length) { toast(wrongOnly ? '该考点暂无错题' : '该考点题目均已斩题或为空'); return; }
    startSession(qids, '考点练习 · ' + (kn.knots[kid] ? kn.knots[kid].n : ''), false, { kind: 'know' });
  }

  // ---------- 专项与斩题面板 ----------
  function specialQidsByItem(itemId) {
    const list = (EX.items && EX.items[bank.bankId]) || [];
    const found = list.find(it => String(it.id) === String(itemId));
    return found ? found.qids : [];
  }
  function renderSpecialPanel() {
    if (!$('panel-special')) return;
    const eb = bankExt(bank.bankId);
    // 官方本地专项列表
    const spList = (EX.items && EX.items[bank.bankId]) || [];
    $('sp-official-list').innerHTML = spList.length ? '<div class="v2-sp-grid">' + spList.map(it => {
      const nonHidden = it.qids.filter(id => !isQHidden(id)).length;
      const stt = statsOf(it.qids.filter(id => !isQHidden(id)));
      const typeLabel = it.type === 'sprint' ? '精选冲刺' : '第3版公开题库';
      return '<div class="v2-sp-card sp-item" data-special-type="' + esc(it.type) + '"><div class="v2-sp-top"><div class="v2-sp-name">' + esc(typeLabel) + '</div><span class="badge brand">' + nonHidden + ' 题可练</span></div><div class="v2-muted">' + (it.sub ? esc(it.sub) + ' · ' : '') + '已练 ' + stt.done + ' 题，本地题库直接读取</div><div class="bar"><i style="width:' + (nonHidden ? Math.round(stt.done / nonHidden * 100) : 0) + '%"></i></div><div class="v2-sp-acts"><button class="btn primary btn-xs" type="button" data-sp-prac="' + esc(it.id) + '">顺序练习</button><button class="btn btn-xs" type="button" data-sp-rand="' + esc(it.id) + '">未做优先随机</button></div></div>';
    }).join('') + '</div>' : '<div class="v2-muted">本地未找到公开题库/精选冲刺映射数据。</div>';

    const ids = allIds();
    const undoneN = ids.filter(id => !isQHidden(id) && wholeQResult(id) === null).length;
    const doneN = ids.filter(id => !isQHidden(id) && wholeQResult(id) !== null).length;
    const noteQids = Object.keys(eb.notes).filter(id => bank.questions[id] && eb.notes[id] && ((eb.notes[id].text && eb.notes[id].text.trim()) || (eb.notes[id].imgs && eb.notes[id].imgs.length)));
    const wbookQids = Object.keys(eb.wbook).filter(id => bank.questions[id] && eb.wbook[id] && eb.wbook[id].w > 0);
    const hfQids = wbookQids.filter(id => eb.wbook[id].w > 2);
    const todayStr = todayLocalKey();
    const todayWQids = wbookQids.filter(id => eb.wbook[id].last && todayLocalKey(eb.wbook[id].last) === todayStr);
    $('sp-count-undone').textContent = undoneN + ' 题可练（按整题完成口径）';
    $('sp-count-done').textContent = doneN + ' 题已做（按整题完成口径）';
    $('sp-count-notes').textContent = noteQids.length + ' 道题有笔记';
    $('sp-count-hfw').textContent = hfQids.length + ' 题累计答错 ≥3 次';
    $('sp-count-todayw').textContent = todayWQids.length + ' 题今天答错过';
    $('sp-count-wbook').textContent = wbookQids.length + ' 题在错题本（原 wrongNum 口径）';
    $('sp-count-v1wrong').textContent = filterWrong(ids).length + ' 题未消除错题标记（V1 口径）';

    const st = ext.settings;
    $('sw-auto-remove').setAttribute('aria-checked', st.autoRemoveWrong ? 'true' : 'false');
    $('rem-n-seg').querySelectorAll('[data-removen]').forEach(b => b.classList.toggle('active', Number(b.dataset.removen) === Number(st.autoRemoveN)));
    $('sw-hide-err').setAttribute('aria-checked', ext.settings.hideErrorOption ? 'true' : 'false');
    $('hide-count').textContent = Object.keys(eb.hide).length + ' 题';
    $('btn-clear-hide').disabled = Object.keys(eb.hide).length === 0;
    $('btn-prac-hide').disabled = Object.keys(eb.hide).length === 0;
    renderHideList();
  }
  function renderHideList() {
    const eb = bankExt(bank.bankId);
    let qids = Object.keys(eb.hide).filter(id => bank.questions[id]);
    const kw = hideKw.trim().toLowerCase();
    if (kw) qids = qids.filter(id => stripHtml(bank.questions[id].content).toLowerCase().indexOf(kw) >= 0);
    const total = qids.length;
    const show = qids.slice(0, 80);
    if (!show.length) {
      $('hide-list').innerHTML = '<div class="empty" style="padding:24px 16px">' + (Object.keys(eb.hide).length ? '没有匹配关键词的斩题' : '暂未斩题。在做题页点上方「斩题」可隐藏不熟练或不想重复看的题目。') + '</div>';
      return;
    }
    $('hide-list').innerHTML = show.map(qid =>
      '<div class="v2-item"><div class="v2-item-main"><div class="v2-item-name">' + esc(stripHtml(bank.questions[qid].content).slice(0, 95) || '材料题') + '</div><div class="v2-item-meta">整题斩题标记（含全部小题）</div></div><div class="v2-actions"><button class="mini-btn" type="button" data-prac-hidden-one="' + esc(qid) + '">单练</button><button class="btn soft btn-xs" type="button" data-unhide="' + esc(qid) + '">恢复斩题</button></div></div>').join('') +
      (total > 80 ? '<div class="v2-muted" style="padding:12px 20px">仅显示前 80 道匹配结果（共 ' + total + ' 道），可用上方搜索缩小范围。</div>' : '');
  }

  // ---------- 学习数据与历史考试档案面板 ----------
  async function renderStatsPanel() {
    try { await window.__yktEnsureAllBanksLoaded(); } catch (e) {}
    if (!$('panel-stats')) return;
    const dbank = ext.daily[bank.bankId] || {};
    const tk = todayLocalKey();
    const today = dbank[tk] || { q: 0, c: 0, w: 0, t: 0 };
    let totalQ = 0, activeDays = 0, weekQ = 0;
    const now = new Date();
    const monday = new Date(now); monday.setHours(0, 0, 0, 0); monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
    const mondayKey = todayLocalKey(monday.getTime());
    for (const dk of Object.keys(dbank)) {
      const r = dbank[dk];
      totalQ += r.q || 0;
      if ((r.q || 0) > 0) activeDays++;
      if (dk >= mondayKey) weekQ += r.q || 0;
    }
    let contDays = 0;
    const probe = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (!dbank[todayLocalKey(probe.getTime())] || !dbank[todayLocalKey(probe.getTime())].q) probe.setDate(probe.getDate() - 1);
    while (dbank[todayLocalKey(probe.getTime())] && dbank[todayLocalKey(probe.getTime())].q > 0) { contDays++; probe.setDate(probe.getDate() - 1); }
    const todayRate = today.q > 0 ? Math.round(today.c / today.q * 1000) / 10 : 0;
    $('st-today-q').innerHTML = today.q + '<small> 次</small>';
    $('st-today-rate').innerHTML = todayRate + '<small>%</small>';
    $('st-total-q').innerHTML = totalQ + '<small> 次</small>';
    $('st-days').innerHTML = activeDays + '<small> 天</small>';
    $('st-subline').textContent = '今日正确率 ' + (today.q ? todayRate + '%' : '—') + ' · 今日刷题时长约 ' + Math.ceil(today.t / 60) + ' 分钟 · 本周刷题 ' + weekQ + ' 次 · 连续学习 ' + contDays + ' 天';

    renderTrend(dbank);
    $('bank-progress-list').innerHTML = DB.banks.map(b => {
      const bsB = st.banks[b.bankId] || { ans: {} };
      let doneQ = 0;
      const ids = Object.keys(b.questions);
      for (const qid of ids) {
        const q = b.questions[qid], multi = q.items.length > 1;
        let has = false;
        for (let ii = 0; ii < q.items.length; ii++) {
          const v = bsB.ans[aKey(qid, ii, multi)];
          if (v && v !== '（未答）') { has = true; break; }
        }
        if (has) doneQ++;
      }
      const pct = ids.length ? Math.round(doneQ / ids.length * 1000) / 10 : 0;
      return '<div class="v2-item"><div class="v2-item-main"><div class="v2-item-name">' + esc(b.bankName.replace(/^通关题-/, '')) + '</div><div class="v2-item-meta"><span>共 ' + ids.length + ' 题</span><span>已练 ' + doneQ + ' 题</span></div></div><div class="v2-item-side"><div class="bar" style="width:120px"><i style="width:' + pct + '%"></i></div><span class="chapter-pct" style="width:44px">' + pct + '%</span></div></div>';
    }).join('');

    const exData = (EX.exam && EX.exam[bank.bankId]) || {};
    $('exam-rule-hint').textContent = (exData.rules && exData.rules.length)
      ? '本地官方规则已就绪：按题库 ruleList 题型/分值/及格线/限时组卷（例如本库规则及格线以弹窗显示为准），自动排除斩题。'
      : '本地未找到 ruleList 规则，可使用快速随机模拟。';
    renderExamHistoryList();
  }
  function renderTrend(dbank) {
    dbank = dbank || ext.daily[bank.bankId] || {};
    document.querySelectorAll('#trend-tabs [data-trend]').forEach(b => b.classList.toggle('active', b.dataset.trend === trendMode));
    const days = [];
    const base = new Date(); base.setHours(12, 0, 0, 0);
    for (let i = 6; i >= 0; i--) {
      const d = new Date(base.getTime() - i * 86400000);
      days.push({ key: todayLocalKey(d.getTime()), label: (d.getMonth() + 1) + '/' + d.getDate() });
    }
    const vals = days.map(d => {
      const r = dbank[d.key] || { q: 0, w: 0, c: 0, t: 0 };
      if (trendMode === 'q') return r.q || 0;
      if (trendMode === 'wrong') return r.q > 0 ? parseFloat((100 * (r.w || 0) / r.q).toFixed(2)) : 0; // 原 wrongRatio 口径
      return r.t > 0 ? Math.ceil(r.t / 60) : 0; // 原 Math.ceil(takeTime/60) 分钟口径
    });
    const maxV = Math.max(1, ...vals);
    const barWrap = $('trend-bars');
    barWrap.className = 'trend-chart';
    barWrap.innerHTML = days.map((d, i) => {
      const v = vals[i];
      const h = trendMode === 'wrong' ? Math.min(100, v) : (v > 0 ? Math.max(4, Math.round(v / maxV * 100)) : 0);
      const txt = trendMode === 'wrong' ? (dbank[d.key] && dbank[d.key].q ? v + '%' : '0%') : (trendMode === 'time' ? v + 'm' : v);
      return '<div class="trend-col' + (i === 6 ? ' today' : '') + '" data-day="' + d.key + '" data-val="' + v + '"><div class="trend-val">' + txt + '</div><div class="trend-bar-track"><div class="trend-bar" style="height:' + h + '%"></div></div></div>';
    }).join('');
    $('trend-days').innerHTML = days.map(d => '<span>' + d.label + '</span>').join('');
    $('trend-days').className = 'trend-days';
  }
  function currentBankExams() {
    return ext.exams.filter(r => r && r.bankId === bank.bankId);
  }
  function renderExamHistoryList() {
    const list = currentBankExams();
    const passN = list.filter(r => r.examResult === '1').length;
    const avg = list.length ? Math.round(list.reduce((s, r) => s + (Number(r.score) || 0), 0) / list.length * 10) / 10 : 0;
    $('exam-summary-line').textContent = list.length ? '本套共考 ' + list.length + ' 次 · 合格 ' + passN + ' 次 · 平均得分 ' + avg + '（自定按全部场次平均）' : '还没有本套考试档案，交卷一场模拟考试后会自动保存在这里。';
    $('exam-history-list').innerHTML = list.length ? list.map(r => {
      const pass = r.examResult === '1';
      const badge = r.examKind === 'official'
        ? '<span class="badge ' + (pass ? 'success' : 'danger') + '">' + (pass ? '合格' : '未合格') + '</span>'
        : '<span class="badge">随机卷</span>';
      const retryWrong = examWrongQids(r);
      return '<div class="exh-row v2-item" data-examid="' + esc(r.examId) + '"><div class="v2-item-main"><div class="v2-item-name">' + esc(r.ruleName || r.title) + ' <span class="exh-score ' + (r.examKind === 'official' ? (pass ? 'pass' : 'fail') : '') + '">' + esc(r.score) + '</span><span class="v2-muted">分</span></div><div class="v2-item-meta"><span>' + esc(fmtShortDateTime(r.submitTime)) + '</span><span>用时 ' + fmtClock(r.takeTime) + '</span><span>' + r.questionNum + ' 大题</span><span>小题对 ' + r.rightItems + '/' + r.totalItems + '</span>' + (r.mustFail ? '<span class="exd-wrong">必对题未过</span>' : '') + '</div></div><div class="v2-item-side">' + badge + '<div class="v2-actions"><button class="btn btn-xs" type="button" data-exh-detail="' + esc(r.examId) + '">详情复盘</button><button class="btn soft btn-xs" type="button" data-exh-retry="' + esc(r.examId) + '"' + (retryWrong.length ? '' : ' disabled') + '>重练错题(' + retryWrong.length + ')</button></div></div></div>';
    }).join('') : '';
  }
  function examWrongQids(rec) {
    const out = [];
    for (const qid of rec.qids || []) {
      const q = bank.questions[qid];
      if (!q) continue;
      const multi = q.items.length > 1;
      let ok = true;
      for (let ii = 0; ii < q.items.length; ii++) {
        const p = rec.picks && rec.picks[aKey(qid, ii, multi)];
        if (!p || p !== correctKey(q.items[ii])) { ok = false; break; }
      }
      if (!ok) out.push(qid);
    }
    return out;
  }
  function findExamRec(examId) { return ext.exams.find(r => r.examId === examId); }

  function openExamDetail(examId, wrongOnly) {
    const rec = findExamRec(examId);
    if (!rec) return;
    exDetailId = examId;
    exDetailWrongOnly = !!wrongOnly;
    const pass = rec.examResult === '1';
    const wrongSet = new Set(examWrongQids(rec));
    const showQids = (rec.qids || []).filter(qid => bank.questions[qid] && (!wrongOnly || wrongSet.has(qid)));
    let html = '<div class="exm-info" style="margin-top:0"><div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:6px"><span class="badge ' + (pass ? 'success' : 'danger') + '">' + (rec.examKind === 'official' ? (pass ? '合格' : '未合格') : '快速随机卷') + '</span><b style="font-size:17px">' + esc(rec.score) + ' / ' + esc(rec.totalScore) + ' 分</b><span class="v2-muted">及格参考线 ' + esc(rec.passScore) + ' 分</span></div><div>' + esc(rec.ruleName) + (rec.objectName ? ' · ' + esc(rec.objectName) : '') + '</div><div class="v2-muted">交卷时间 ' + esc(fmtShortDateTime(rec.submitTime)) + ' · 用时 ' + fmtClock(rec.takeTime) + ' · 小题作答对 ' + rec.rightItems + '/' + rec.totalItems + '，未答 ' + rec.unans + ' 小题 · 全对大题 ' + rec.correctNum + ' 道' + (rec.mustFail ? ' · <span class="exd-wrong">触发必对题一票否决</span>' : '') + '</div></div>';
    html += '<div class="v2-toolbar" style="padding:12px 0 4px;border-bottom:0;background:transparent"><button class="pill' + (!exDetailWrongOnly ? ' active' : '') + '" type="button" data-exd-wo="0">全部大题（' + (rec.qids || []).length + '）</button><button class="pill' + (exDetailWrongOnly ? ' active' : '') + '" type="button" data-exd-wo="1">只看错题/未答（' + wrongSet.size + '）</button></div>';
    html += '<div style="margin-top:8px;max-height:46vh;overflow:auto;padding-right:4px">';
    if (!showQids.length) html += '<div class="empty">本组无错题，全部答对！</div>';
    showQids.forEach((qid, i) => {
      const q = bank.questions[qid], multi = q.items.length > 1;
      const allRight = !wrongSet.has(qid);
      const answers = q.items.map((it, ii) => {
        const p = (rec.picks && rec.picks[aKey(qid, ii, multi)]) || '';
        const ck = correctKey(it);
        const good = p === ck;
        const scTxt = rec.scores && rec.scores[aKey(qid, ii, multi)] !== undefined ? '（得 ' + rec.scores[aKey(qid, ii, multi)] + ' 分）' : '';
        return '<span class="' + (good ? 'exd-right' : 'exd-wrong') + '">' + (multi ? '小题' + (ii + 1) + ' ' : '') + '你的答案 ' + (p || '未答') + ' / 正确 ' + ck + scTxt + '</span>';
      }).join('');
      html += '<div class="exd-item"><div class="exd-item-top"><span>大题 ' + (i + 1) + ' · ' + esc(typeNameZh(q.type)) + '</span><span class="badge ' + (allRight ? 'success' : 'danger') + '">' + (allRight ? '全对' : '有错或未答') + '</span></div><div>' + esc(stripHtml(q.content || (q.items[0] && q.items[0].ask)).slice(0, 120) || '（题干见解析回顾）') + '</div><div class="exd-ans">' + answers + '</div></div>';
    });
    html += '</div>';
    $('exd-body').innerHTML = html;
    const rw = wrongSet.size;
    $('exd-retry').disabled = rw === 0;
    $('exd-retry').textContent = '重练本场错题（' + rw + '）';
    openModal('exam-detail-modal');
  }
  function retryExamRecord(examId) {
    const rec = findExamRec(examId);
    if (!rec) return;
    const qids = examWrongQids(rec).filter(id => !isQHidden(id));
    if (!qids.length) { toast('没有可重练的错题（可能已斩题）'); return; }
    closeModal('exam-detail-modal');
    startSession(qids, (rec.ruleName || '考试') + ' · 错题重练', false, { kind: 'examWrong', fromWrong: true });
  }
  function reviewExamRecord(examId) {
    const rec = findExamRec(examId);
    if (!rec) return;
    const qids = (rec.qids || []).filter(id => bank.questions[id]);
    if (!qids.length) { toast('该考试题目不在当前题库中'); return; }
    closeModal('exam-detail-modal');
    ses = {
      qids: qids.slice(), idx: 0, title: (rec.ruleName || '历史考试') + ' · 交卷回顾', exam: true,
      examKind: rec.examKind, submitted: true, reviewOnly: true,
      picks: Object.assign({}, rec.picks || {}), startTime: rec.examTime || Date.now(),
      rule: rec.rule || null,
      result: {
        totalItems: rec.totalItems, unans: rec.unans, rightItems: rec.rightItems, allRightQs: rec.correctNum,
        score: rec.score, elapsed: (Number(rec.takeTime) || 0) * 1000, examQids: qids.slice(),
        official: rec.examKind === 'official' ? { totalScore: rec.totalScore, passScore: rec.passScore, examResult: rec.examResult, mustFail: rec.mustFail, wrongNum: rec.wrongNum, correctNum: rec.correctNum, ruleName: rec.ruleName, objectName: rec.objectName, totalTimeMin: rec.rule ? rec.rule.totalTimeMin : 0 } : null
      }
    };
    stopExamTimer();
    showView('practice');
    renderQuestion();
  }

  // ---------- 官方模拟组卷弹窗 ----------
  let exModalState = { objectId: '', ruleId: '' };
  function openOfficialExamModal() {
    const exData = (EX.exam && EX.exam[bank.bankId]) || {};
    if (!exData.rules || !exData.rules.length) { toast('本地未找到该题库官方组卷规则，请使用首页快速模拟'); return; }
    const objs = getExamObjectList(exData);
    let curObj = objs.find(o => String(o.objectId) === String(exData.curObj)) || objs[0];
    exModalState.objectId = String(curObj.objectId);
    const objRuleId = curObj.ruleId || exData.curRule;
    const matched = matchInnerRules(exData, objRuleId, '1');
    exModalState.ruleId = matched.outer ? matched.outer.ruleId : exData.rules[0].ruleId;
    $('exm-obj').innerHTML = objs.map(o => '<option value="' + esc(o.objectId) + '">' + esc(o.objectName) + '</option>').join('');
    $('exm-obj').value = exModalState.objectId;
    $('exm-rule').innerHTML = exData.rules.map(r => '<option value="' + esc(r.ruleId) + '">' + esc(r.ruleName || ('规则 ' + r.ruleId)) + '</option>').join('');
    $('exm-rule').value = exModalState.ruleId;
    renderExamModalInfo();
    openModal('exam-modal');
  }
  function renderExamModalInfo() {
    const exData = (EX.exam && EX.exam[bank.bankId]) || {};
    const mr = matchInnerRules(exData, exModalState.ruleId, '1');
    const outer = mr.outer;
    if (!outer) { $('exm-info').textContent = '未找到规则详情'; return; }
    const totalNum = mr.parts.reduce((s, p) => s + (Number(p.totalNum) || 0), 0);
    const totalScore = mr.parts.reduce((s, p) => s + (parseFloat(p.totalScore) || 0), 0);
    const passScore = mr.parts[0] ? mr.parts[0].passScore : 0;
    const pool = getObjectPool(bank.bankId, exModalState.objectId, '1');
    const rows = [];
    mr.parts.forEach(p => (p.ruleitemList || []).forEach(ri => {
      rows.push('<div>' + esc(typeNameZh(ri.questionType)) + '：抽 ' + esc(ri.ritemNum) + ' 大题 × 每小题 ' + esc(ri.singleScore) + ' 分' + (ri.ritemName ? '（' + esc(ri.ritemName) + '）' : '') + '</div>');
    }));
    $('exm-info').innerHTML = '<div style="font-weight:700;color:var(--brand)">满分 ' + esc(totalScore) + ' 分 · 及格 ' + esc(passScore) + ' 分 · 限时 ' + esc(outer.totalTime || 0) + ' 分钟</div>' +
      '<div>官方题量大题合计：' + esc(totalNum) + ' 道大题（材料题按小题计分、大题计数） · 当前范围可选题池：' + pool.length + ' 大题（已排除斩题）</div>' + rows.join('') +
      '<div class="v2-muted" style="margin-top:8px">抽题规则：按本地考点配额表（exam_random_rule）配额并优先抽取未做题，不足时从同题型剩余题补齐（模块 le/ce/me/fe）。<br>说明：本地 exam_paper 为 0 行，未缓存在线套卷，本考试为本地随机组卷，不做假套卷。若试卷含 isMustRight=\'Y\' 必对题，答错或未答将一票否决（当前 5 套库本地值均为 N）。</div>';
  }

  // ---------- 本地学习数据导出 / 导入备份 ----------
  function exportAllData() {
    if (window.__YKT_M_EXPORT && window.__YKT_M_EXPORT()) return;
    try {
      const payload = {
        app: 'ykt-offline-backup', version: 2, exportedAt: new Date().toISOString(),
        state: JSON.parse(MOBILE_KV.getItem(LS_KEY) || '{}'),
        ext: ext
      };
      const blob = new Blob([JSON.stringify(payload)], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const d = new Date();
      a.download = '船员易考通_学习数据备份_' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.json';
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 3000);
      toast('已生成学习数据备份文件（含 V1 进度与 V2 扩展数据）');
    } catch (e) { toast('导出备份失败：' + e.message); }
  }
  function handleImportFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const j = JSON.parse(String(reader.result || ''));
        if (!j || j.app !== 'ykt-offline-backup' || !j.state || typeof j.state !== 'object' || !j.state.banks || typeof j.state.banks !== 'object') {
          toast('备份文件格式不正确，未做任何修改');
          return;
        }
        showConfirm('将用备份文件覆盖本浏览器的全部练习进度、笔记、斩题与考试档案，恢复后页面会重新加载。确定继续吗？', () => {
          try {
            if (window.__YKT_M_BEFORE_IMPORT) window.__YKT_M_BEFORE_IMPORT();
            MOBILE_KV.setItem(LS_KEY, JSON.stringify(j.state));
            MOBILE_KV.setItem(LS_EXT, JSON.stringify(j.ext || defaultExt()));
            toast('恢复成功，正在重新加载…');
            Promise.resolve(window.__YKT_M_FLUSH ? window.__YKT_M_FLUSH() : null).then(() => location.reload());
          } catch (e) { toast('恢复失败（可能超出本地存储容量）：' + e.message); }
        }, '恢复学习数据');
      } catch (e) { toast('无法解析备份文件：' + e.message); }
    };
    reader.readAsText(file, 'utf-8');
  }

  // ---------- 事件绑定（容器事件委托，只绑定一次） ----------
  function bindV2Events() {
    // 题库切换时清理计时器与相似题展开状态
    const origSelBankHandler = $('sel-bank').onchange;
    if (origSelBankHandler) {
      $('sel-bank').onchange = function (ev) {
        simOpenQid = '';
        stopExamTimer();
        return origSelBankHandler.call(this, ev);
      };
    }
    const mb = $('sel-bank-mobile');
    if (mb && mb.onchange) {
      const oldMb = mb.onchange;
      mb.onchange = function (ev) { simOpenQid = ''; stopExamTimer(); return oldMb.call(this, ev); };
    }

    $('qt-note').onclick = () => openNoteEditor();
    $('qt-hide').onclick = toggleCurrentHide;
    $('qt-sim').onclick = () => { const qid = currentPracticeQid(); simOpenQid = (simOpenQid === qid) ? '' : qid; renderPracticeExtras(); };
    $('qt-remove-wrong').onclick = () => {
      const qid = currentPracticeQid();
      if (!qid || !bank.questions[qid]) return;
      const eb = bankExt(bank.bankId);
      delete eb.wbook[qid];
      const q = bank.questions[qid], multi = q.items.length > 1;
      q.items.forEach((_, ii) => { delete bs.wrong[aKey(qid, ii, multi)]; });
      persist(); persistExt(); bumpDataStamp();
      renderQuestion();
      toast('已手动移出错题记录');
    };
    $('q-extras').addEventListener('click', (ev) => {
      const btn = ev.target.closest('button');
      if (!btn) return;
      if (btn.dataset.qex === 'edit-note') { openNoteEditor(); return; }
      if (btn.dataset.qex === 'sim-close') { simOpenQid = ''; renderPracticeExtras(); return; }
      if (btn.dataset.qex === 'sim-practice') {
        const qid = currentPracticeQid();
        const list = getSimList(qid).filter(id => !isQHidden(id));
        if (list.length) { simOpenQid = ''; startSession(list, '相似题举一反三练习（' + list.length + ' 题）', false, { kind: 'similar' }); }
        return;
      }
      if (btn.dataset.qexKnow) { practiceKnot(btn.dataset.qexKnow, false); return; }
      if (btn.dataset.simOne) { startSession([btn.dataset.simOne], '相似题单项练习', false, { kind: 'similar' }); return; }
    });

    // 考点面板
    $('kn-scope').onchange = () => { knState.scope = $('kn-scope').value; renderKnowledgePanel(); };
    $('kn-kw').addEventListener('input', () => { knState.kw = $('kn-kw').value; renderKnowledgePanel(); });
    $('kn-tabs').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-kntab]');
      if (!b) return;
      knState.tab = b.dataset.kntab;
      renderKnowledgePanel();
    });
    $('kn-only80').onclick = () => { knState.only80 = !knState.only80; renderKnowledgePanel(); };
    $('panel-knowledge').addEventListener('click', (ev) => {
      const prac = ev.target.closest('[data-know-prac]');
      if (prac) { practiceKnot(prac.dataset.knowPrac, false); return; }
      const wr = ev.target.closest('[data-know-wrong]');
      if (wr) { practiceKnot(wr.dataset.knowWrong, true); return; }
    });

    // 专项与斩题面板
    $('sp-official-list').addEventListener('click', (ev) => {
      const b1 = ev.target.closest('[data-sp-prac]');
      if (b1) {
        const listEl = (EX.items[bank.bankId] || []).find(x => String(x.id) === String(b1.dataset.spPrac));
        startSession(specialQidsByItem(b1.dataset.spPrac), (listEl && listEl.type === 'sprint' ? '精选冲刺' : '第3版公开题库') + ' · 顺序练习', false, { kind: (listEl && listEl.type === 'sprint') ? 'sprint' : 'open3', seqKey: 'sp:' + String(b1.dataset.spPrac) });
        return;
      }
      const b2 = ev.target.closest('[data-sp-rand]');
      if (b2) {
        // 原 c2ed toRandomExercise：未做题与已做题分别随机打乱后，未做排前、已做排后
        const list = specialQidsByItem(b2.dataset.spRand).filter(id => !isQHidden(id));
        const un = shuffle(list.filter(id => wholeUnanswered(id))), dn = shuffle(list.filter(id => !wholeUnanswered(id)));
        const merged = un.concat(dn);
        startSession(merged, (b2.closest('.sp-item').dataset.specialType === 'sprint' ? '精选冲刺' : '公开题库') + ' · 未做优先随机', false, { kind: b2.closest('.sp-item').dataset.specialType });
      }
    });
    $('sp-undone').onclick = () => startSession(allIds().filter(id => wholeQResult(id) === null), '未做题专项练习', false, { kind: 'undone' });
    $('sp-done').onclick = () => startSession(allIds().filter(id => wholeQResult(id) !== null), '已做题专项练习', false, { kind: 'done' });
    $('sp-notes').onclick = () => {
      const eb = bankExt(bank.bankId);
      const list = Object.keys(eb.notes).filter(id => bank.questions[id] && eb.notes[id] && ((eb.notes[id].text && eb.notes[id].text.trim()) || (eb.notes[id].imgs && eb.notes[id].imgs.length)));
      if (!list.length) { toast('当前题库还没有笔记，做题时点上方「笔记」即可添加'); return; }
      startSession(list, '只看带笔记的题（' + list.length + '）', false, { kind: 'note' });
    };
    $('sp-hf-wrong').onclick = () => {
      const eb = bankExt(bank.bankId);
      const list = Object.keys(eb.wbook).filter(id => bank.questions[id] && eb.wbook[id].w > 2).sort((a, b) => eb.wbook[b].w - eb.wbook[a].w);
      if (!list.length) { toast('暂无累计答错 ≥3 次的高频错题'); return; }
      startSession(list, '高频错题（错 ≥3 次）', false, { kind: 'wrong', fromWrong: true });
    };
    $('sp-today-wrong').onclick = () => {
      const eb = bankExt(bank.bankId);
      const td = todayLocalKey();
      const list = Object.keys(eb.wbook).filter(id => bank.questions[id] && eb.wbook[id].last && todayLocalKey(eb.wbook[id].last) === td);
      if (!list.length) { toast('今天还没有答错的题'); return; }
      startSession(list, '今日错题（' + list.length + '）', false, { kind: 'wrong', fromWrong: true });
    };
    $('sp-wbook').onclick = () => {
      const eb = bankExt(bank.bankId);
      const list = Object.keys(eb.wbook).filter(id => bank.questions[id] && eb.wbook[id].w > 0).sort((a, b) => (eb.wbook[b].w - eb.wbook[a].w) || ((eb.wbook[b].last || 0) - (eb.wbook[a].last || 0)));
      if (!list.length) { toast('错题本为空'); return; }
      startSession(list, '错题本练习（历史累计）', false, { kind: 'wrong', fromWrong: true });
    };
    $('sp-wrong').onclick = () => startSession(filterWrong(allIds()), '错题重练', false, { kind: 'wrong', fromWrong: true });
    $('sw-auto-remove').onclick = () => { ext.settings.autoRemoveWrong = !ext.settings.autoRemoveWrong; persistExt(); renderSpecialPanel(); };
    $('sw-hide-err').onclick = () => { ext.settings.hideErrorOption = !ext.settings.hideErrorOption; persistExt(); renderSpecialPanel(); };
    $('rem-n-seg').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-removen]');
      if (!b) return;
      ext.settings.autoRemoveN = Number(b.dataset.removen) || 1;
      persistExt();
      renderSpecialPanel();
    });
    $('hide-kw').addEventListener('input', () => { hideKw = $('hide-kw').value; renderHideList(); });
    $('hide-list').addEventListener('click', (ev) => {
      const u = ev.target.closest('[data-unhide]');
      if (u) {
        const eb = bankExt(bank.bankId);
        delete eb.hide[u.dataset.unhide];
        bumpDataStamp(); persistExt(); renderSpecialPanel();
        toast('已恢复斩题');
        return;
      }
      const p1 = ev.target.closest('[data-prac-hidden-one]');
      if (p1) startSession([p1.dataset.pracHiddenOne], '斩题单题练习', false, { includeHidden: true, kind: 'hidden' });
    });
    $('btn-clear-hide').onclick = () => {
      const n = Object.keys(bankExt(bank.bankId).hide).length;
      if (!n) return;
      showConfirm('确定恢复当前题库的 ' + n + ' 道斩题吗？恢复后普通练习与模拟考会重新抽到它们。', () => {
        bankExt(bank.bankId).hide = {};
        bumpDataStamp(); persistExt(); renderSpecialPanel(); toast('已全部恢复斩题');
      }, '全部恢复斩题');
    };
    $('btn-prac-hide').onclick = () => {
      const list = Object.keys(bankExt(bank.bankId).hide).filter(id => bank.questions[id]);
      startSession(list, '斩题库练习（显式查看）', false, { includeHidden: true, kind: 'hidden' });
    };

    // 学习数据面板
    $('trend-tabs').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-trend]');
      if (!b) return;
      trendMode = b.dataset.trend;
      renderTrend();
    });
    $('btn-open-official-exam').onclick = openOfficialExamModal;
    $('btn-quick-exam2').onclick = () => startExam();
    $('exam-history-list').addEventListener('click', (ev) => {
      const d = ev.target.closest('[data-exh-detail]');
      if (d) { openExamDetail(d.dataset.exhDetail, false); return; }
      const r = ev.target.closest('[data-exh-retry]');
      if (r && !r.disabled) retryExamRecord(r.dataset.exhRetry);
    });
    $('btn-export-data').onclick = exportAllData;
    $('btn-import-data').onclick = () => $('import-file-input').click();
    $('import-file-input').addEventListener('change', (ev) => {
      const f = ev.target.files && ev.target.files[0];
      handleImportFile(f);
      ev.target.value = '';
    });

    // 笔记弹窗
    $('note-save').onclick = saveCurrentNote;
    $('note-del').onclick = () => {
      showConfirm('确定删除这道题的全部笔记内容吗？', () => {
        const eb = bankExt(bank.bankId);
        const prev = eb.notes[noteTargetQid];
        delete eb.notes[noteTargetQid];
        if (persistExt()) { closeModal('note-modal'); renderPracticeExtras(); toast('笔记已删除'); }
        else if (prev) eb.notes[noteTargetQid] = prev;
      }, '删除笔记');
    };
    $('note-file-btn').onclick = () => $('note-file').click();
    $('note-file').addEventListener('change', async (ev) => {
      const files = Array.from(ev.target.files || []);
      ev.target.value = '';
      for (const f of files) {
        if (noteDraftImgs.length >= 2) { toast('每道笔记最多保存 2 张图片，以控制本地存储占用'); break; }
        try {
          const dataUri = await compressNoteImage(f);
          noteDraftImgs.push(dataUri);
        } catch (err) { toast(err.message || '图片处理失败'); }
      }
      renderNoteDraftImgs();
    });
    $('note-imgs-prev').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-rm-nimg]');
      if (!b) return;
      noteDraftImgs.splice(Number(b.dataset.rmNimg), 1);
      renderNoteDraftImgs();
    });

    // 官方组卷弹窗
    $('exm-obj').addEventListener('change', () => {
      exModalState.objectId = $('exm-obj').value;
      const exData = (EX.exam && EX.exam[bank.bankId]) || {};
      const obj = getExamObjectList(exData).find(o => String(o.objectId) === String(exModalState.objectId));
      if (obj && obj.ruleId != null) {
        const m = matchInnerRules(exData, obj.ruleId, '1');
        if (m.outer) { exModalState.ruleId = m.outer.ruleId; $('exm-rule').value = exModalState.ruleId; }
      }
      renderExamModalInfo();
    });
    $('exm-rule').addEventListener('change', () => { exModalState.ruleId = $('exm-rule').value; renderExamModalInfo(); });
    $('exm-start').onclick = () => startOfficialExam(exModalState.objectId, exModalState.ruleId);

    // 考试详情弹窗
    $('exd-body').addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-exd-wo]');
      if (!b) return;
      openExamDetail(exDetailId, b.dataset.exdWo === '1');
    });
    $('exd-retry').onclick = () => retryExamRecord(exDetailId);
    $('exd-review').onclick = () => reviewExamRecord(exDetailId);

    // 供自动化测试与排障读取只读状态快照（不修改数据）
    window.__yktV2Debug = {
      getState: () => {
        const vn = ['home', 'practice', 'result'].find(n => { const el = $('view-' + n); return el && !el.hidden; }) || 'home';
        return { bankId: bank.bankId, view: vn, ses: ses ? { qids: ses.qids.slice(), idx: ses.idx, exam: ses.exam, submitted: ses.submitted, examKind: ses.examKind, kind: ses.kind, result: ses.result || null } : null };
      },
      getExt: () => JSON.parse(JSON.stringify(ext)),
      isHidden: id => isQHidden(id)
    };
  }
  function updateV2NavCounts() {
    try {
      const eb = bankExt(bank.bankId);
      const hc = $('nav-hide-count');
      if (hc) hc.textContent = String(Object.keys(eb.hide).length);
      const kc = $('nav-know-count');
      if (kc) {
        const stats = computeAllKnotStats();
        kc.textContent = String(stats.filter(s => s.doNum > 0 && s.undoNum === 0 && s.correctRatio <= 80).length);
      }
    } catch (e) {}
  }


  // ===== 多窗口实时数据互通（同一浏览器默认配置下，普通标签页与 --app 桌面窗口共用本地存储） =====
  let applyingExternalSync = false;
  function refreshFromOtherWindow() {
    applyingExternalSync = true;
    try {
      bs = bankStore(bank.bankId);
      updateV2NavCounts();
      const modalOpen = MODAL_IDS.some(id => $(id) && !$(id).hidden);
      const activeTag = document.activeElement ? document.activeElement.tagName : '';
      if (modalOpen || /INPUT|TEXTAREA|SELECT/.test(activeTag)) return; // 正在弹窗编辑或输入文字时不打断
      if (!$('view-practice').hidden && ses) {
        if (ses.exam && !ses.submitted) return; // 未交卷模拟考只合并后台数据，不重绘当前试卷
        renderQuestion();
      } else if (!$('view-home').hidden) {
        renderHome();
        showHomePanel(currentNav);
      }
    } catch (e) {
    } finally {
      applyingExternalSync = false;
    }
  }
  window.addEventListener('storage', (ev) => {
    if (!ev || !ev.key || !ev.newValue) return;
    try {
      if (ev.key === LS_KEY) {
        const next = JSON.parse(ev.newValue);
        if (!next || typeof next !== 'object' || !next.banks) return;
        const keepIdx = st.bankIdx;
        const keepMode = st.mode;
        Object.keys(st).forEach(k => { delete st[k]; });
        Object.assign(st, next);
        st.bankIdx = keepIdx; // 各窗口保持当前所在题库，不随另一窗口切科而跳走
        st.mode = keepMode;
        refreshFromOtherWindow();
      } else if (ev.key === LS_EXT) {
        ext = loadExt();
        refreshFromOtherWindow();
      }
    } catch (e) {}
  });

  // ===== Initial render =====
  bindV2Events();
  renderHome();
  showHomePanel('overview');
};
