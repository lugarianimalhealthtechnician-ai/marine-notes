/* 航海笔记 · 移动端运行时（独立模块，不修改 V1/V2 原文件）
 * 职责：
 *  1. IndexedDB 持久化两份学习状态（同步内存 KV + 时间戳合并 localStorage 镜像），解决 iOS localStorage ~5MB 限制与写盘时机问题
 *  2. 口令 PBKDF2-SHA256(600k) 派生 AES-256-GCM 密钥；密钥原始字节仅存本机 IndexedDB，供断网重进免口令与 SW 图片解密
 *  3. 分科题目包懒加载：DB.banks[i] 初始为轻壳，切科/统计时按需拉取并解密填入
 *  4. 离线包下载管理（题库密文 + 图片密文，限速并发、进度显示、暂停）与备份导出/导入/回滚
 */
(function () {
  'use strict';

  var LS_KEY = 'ykt_offline_state_v1';
  var LS_EXT = 'ykt_offline_ext_v1';
  var KEY_IDB = '__raw_aes_key_b64__';
  var PRE_IMPORT_IDB = '__pre_import_backup_v1__';
  var DATA_CACHE_NAME = 'marine-data-cache-v1';
  var IMG_CACHE_NAME = 'marine-img-cache-v1';

  var META = null;
  var AES_KEY = null;
  var RAW_KEY_B64 = null;
  var SW_REG = null;
  var MDB = { banks: [] };
  window.__YKT_M_DB = MDB;
  window.__YKT_M_KV = null;

  var MEM = {};
  var MEM_TS = {};
  var pendingWrites = [];
  var bankObjByIdx = {};
  var bankLoadPromiseByIdx = {};
  var imgUrlsCacheByIdx = {};
  var downloadedBankIds = null;

  /* ---------------- 工具函数 ---------------- */
  function $(id) { return document.getElementById(id); }
  function b64ToBytes(b64) {
    var bin = atob(b64);
    var arr = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }
  function bytesToB64(bytes) {
    var arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    var bin = '';
    for (var i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
    return btoa(bin);
  }
  function resolveUrl(rel) {
    return new URL(rel, document.baseURI).href;
  }
  function bankEncUrl(bankId) { return resolveUrl('./data/banks/' + encodeURIComponent(bankId) + '.enc'); }
  function imgEncUrl(key) { return resolveUrl('./img-bin/' + encodeURIComponent(key) + '.enc'); }
  window.__YKT_IMG_URL__ = imgEncUrl;

  /* ---------------- IndexedDB 封装 ---------------- */
  var dbPromise = null;
  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise(function (resolve, reject) {
      var req = indexedDB.open('marine-notes-db', 1);
      req.onupgradeneeded = function (ev) {
        var db = ev.target.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = function () {
        var db = req.result;
        db.onversionchange = function () { db.close(); };
        resolve(db);
      };
      req.onerror = function () { reject(req.error || new Error('IndexedDB 打开失败')); };
    });
    return dbPromise;
  }
  function idbGet(key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('kv', 'readonly');
          var g = tx.objectStore('kv').get(key);
          g.onsuccess = function () { resolve(g.result !== undefined ? g.result : null); };
          g.onerror = function () { resolve(null); };
        } catch (e) { resolve(null); }
      });
    });
  }
  function idbSet(key, val) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        try {
          var tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').put(val, key);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { reject(tx.error || new Error('写入失败')); };
          tx.onabort = function () { reject(tx.error || new Error('写入中止')); };
        } catch (e) { reject(e); }
      });
    });
  }
  function idbDel(key) {
    return openDB().then(function (db) {
      return new Promise(function (resolve) {
        try {
          var tx = db.transaction('kv', 'readwrite');
          tx.objectStore('kv').delete(key);
          tx.oncomplete = function () { resolve(true); };
          tx.onerror = function () { resolve(false); };
        } catch (e) { resolve(false); }
      });
    });
  }

  /* ---------------- 同步内存 KV + 异步落盘 IndexedDB ---------------- */
  function hydrateKV() {
    var keys = [LS_KEY, LS_EXT];
    return Promise.all(keys.map(function (k) {
      return Promise.all([idbGet(k), idbGet('__m_ts_' + k)]).then(function (r) {
        var idbVal = r[0], idbTs = Number(r[1] || 0);
        var lsVal = null, lsTs = 0;
        try {
          lsVal = localStorage.getItem(k);
          lsTs = Number(localStorage.getItem('__m_ts_' + k) || 0);
        } catch (e) {}
        if (idbVal !== null && idbVal !== undefined && (idbTs >= lsTs || lsVal === null || lsVal === undefined)) {
          MEM[k] = idbVal; MEM_TS[k] = idbTs;
          try { localStorage.setItem(k, idbVal); localStorage.setItem('__m_ts_' + k, String(idbTs)); } catch (e) {}
        } else if (lsVal !== null && lsVal !== undefined) {
          MEM[k] = lsVal; MEM_TS[k] = lsTs;
          var p = Promise.all([idbSet(k, lsVal), idbSet('__m_ts_' + k, lsTs)]).catch(function () {});
          pendingWrites.push(p);
        }
      });
    })).then(function () {
      var p = Promise.all(pendingWrites).catch(function () {});
      return p;
    });
  }

  window.__YKT_M_KV = {
    getItem: function (k) {
      return Object.prototype.hasOwnProperty.call(MEM, k) ? MEM[k] : null;
    },
    setItem: function (k, v) {
      var s = String(v);
      MEM[k] = s;
      var ts = Date.now();
      MEM_TS[k] = ts;
      try {
        localStorage.setItem(k, s);
        localStorage.setItem('__m_ts_' + k, String(ts));
      } catch (e) { /* iOS 配额不足时忽略，IDB 为主存储 */ }
      var p = Promise.all([idbSet(k, s), idbSet('__m_ts_' + k, ts)]).catch(function () {});
      pendingWrites.push(p);
      p.finally(function () {
        var idx = pendingWrites.indexOf(p);
        if (idx >= 0) pendingWrites.splice(idx, 1);
      });
    }
  };

  function flushKV() {
    return Promise.all(pendingWrites.slice()).then(function () {
      if (pendingWrites.length) return Promise.all(pendingWrites.slice());
    });
  }
  window.__YKT_M_FLUSH = flushKV;

  window.__YKT_M_BEFORE_IMPORT = function () {
    var snap = {
      ts: Date.now(),
      state: window.__YKT_M_KV.getItem(LS_KEY),
      ext: window.__YKT_M_KV.getItem(LS_EXT)
    };
    // 同步尽量先写 localStorage 兜底，并同步触发 IDB 写入
    try { localStorage.setItem('__m_pre_import_snap', JSON.stringify(snap)); } catch (e) {}
    idbSet(PRE_IMPORT_IDB, snap).then(function () { refreshPackUI(); });
  };

  /* ---------------- WebCrypto 口令派生与解密 ---------------- */
  function deriveKeyFromPassword(password, saltB64, iterations) {
    var salt = b64ToBytes(saltB64);
    var enc = new TextEncoder();
    return crypto.subtle.importKey('raw', enc.encode(password), { name: 'PBKDF2' }, false, ['deriveKey'])
      .then(function (baseKey) {
        return crypto.subtle.deriveKey(
          { name: 'PBKDF2', salt: salt, iterations: iterations || 600000, hash: 'SHA-256' },
          baseKey,
          { name: 'AES-GCM', length: 256 },
          true,
          ['encrypt', 'decrypt']
        );
      });
  }
  function decryptBytesWithKey(key, bufLike) {
    var bytes = bufLike instanceof Uint8Array ? bufLike : new Uint8Array(bufLike);
    var iv = bytes.subarray(0, 12);
    var ct = bytes.subarray(12);
    return crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv }, key, ct);
  }
  function fetchEncArray(url) {
    return fetch(url).then(function (r) {
      if (!r || !r.ok) throw new Error('资源请求失败 (HTTP ' + (r ? r.status : 0) + ')');
      return r.arrayBuffer();
    });
  }

  /* ---------------- Service Worker 管理 ---------------- */
  function pushKeyToSW() {
    if (!RAW_KEY_B64 || !('serviceWorker' in navigator)) return;
    var msg = { type: 'M_SET_KEY', rawB64: RAW_KEY_B64 };
    try { if (navigator.serviceWorker.controller) navigator.serviceWorker.controller.postMessage(msg); } catch (e) {}
    if (SW_REG) {
      [SW_REG.active, SW_REG.waiting, SW_REG.installing].forEach(function (w) {
        try { if (w) w.postMessage(msg); } catch (e) {}
      });
    }
  }

  /* ---------------- 外壳热更新：联网检查新 SW，接管后平滑刷新一次（不清题库/图片缓存与进度） ---------------- */
  var swUpdateWatchBound = false;
  var lastSwUpdateCheck = 0;
  function bindSWUpdateWatcher(reg) {
    if (swUpdateWatchBound || !reg || !('serviceWorker' in navigator)) return;
    swUpdateWatchBound = true;
    var hadControllerAtBind = !!navigator.serviceWorker.controller;
    var initialClaimDone = hadControllerAtBind;
    var reloadScheduled = false;

    function requestSmoothReload() {
      if (reloadScheduled) return;
      try {
        var lastTs = Number(sessionStorage.getItem('__m_sw_reload_ts__') || 0);
        if (Date.now() - lastTs < 90000) return; // 90 秒内最多因 SW 升级自动刷新一次，防循环
      } catch (e) {}
      reloadScheduled = true;
      var doReload = function () {
        try { sessionStorage.setItem('__m_sw_reload_ts__', String(Date.now())); } catch (e) {}
        location.reload();
      };
      // 若正在未交卷模拟考中则不打扰，新外壳已写入缓存，下次冷启动自然生效
      try {
        if (window.__yktV2Debug && window.__yktV2Debug.getState) {
          var cur = window.__yktV2Debug.getState();
          if (cur && cur.ses && cur.ses.exam && !cur.ses.submitted) {
            try { showToast('新版本已就绪，本次考试结束后自动生效'); } catch (e) {}
            reloadScheduled = false;
            return;
          }
        }
      } catch (e) {}
      try { showToast('已自动更新到最新版本，正在刷新…'); } catch (e) {}
      var done = false;
      var finish = function () { if (!done) { done = true; doReload(); } };
      setTimeout(finish, 1200);
      try {
        if (window.__YKT_M_FLUSH) Promise.resolve(window.__YKT_M_FLUSH()).then(finish, finish);
        else setTimeout(finish, 150);
      } catch (e) { finish(); }
    }

    navigator.serviceWorker.addEventListener('controllerchange', function () {
      pushKeyToSW();
      // 首次安装时从“无 controller”变为“有 controller”属于初次接管，不触发刷新；之后每次换代接管才平滑刷新
      if (!initialClaimDone) { initialClaimDone = true; hadControllerAtBind = true; return; }
      hadControllerAtBind = true;
      requestSmoothReload();
    });

    var kickUpdate = function (force) {
      var now = Date.now();
      if (!force && now - lastSwUpdateCheck < 60000) return;
      lastSwUpdateCheck = now;
      try { reg.update().catch(function () {}); } catch (e) {}
    };
    reg.addEventListener('updatefound', function () {
      var nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', function () {
        if (nw.state === 'activated') pushKeyToSW();
      });
    });
    // 切回前台或恢复联网时主动拉一次 sw.js 更新检查（60 秒节流）
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') kickUpdate(false);
    });
    window.addEventListener('online', function () { kickUpdate(true); });
    setTimeout(function () { kickUpdate(true); }, 2500);
  }

  var swCtrlWaitPromise = null;
  function ensureSWControl() {
    if (!('serviceWorker' in navigator)) return Promise.resolve(false);
    if (swCtrlWaitPromise) return swCtrlWaitPromise;
    swCtrlWaitPromise = (async function () {
      try {
        SW_REG = await navigator.serviceWorker.register('./sw.js');
        bindSWUpdateWatcher(SW_REG);
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise(function (_, rej) { setTimeout(function () { rej(new Error('sw-ready-timeout')); }, 10000); })
        ]);
        pushKeyToSW();
        if (navigator.serviceWorker.controller) return true;
        await new Promise(function (resolve) {
          var done = false;
          var t = setTimeout(function () { if (!done) { done = true; resolve(); } }, 10000);
          navigator.serviceWorker.addEventListener('controllerchange', function () {
            if (!done) { done = true; clearTimeout(t); resolve(); }
          });
        });
        pushKeyToSW();
        return !!navigator.serviceWorker.controller;
      } catch (e) {
        return false;
      } finally {
        setTimeout(function () { swCtrlWaitPromise = null; }, 1000);
      }
    })();
    return swCtrlWaitPromise;
  }

  /* ---------------- 图片兜底显示（未下载配图时友好提示） ---------------- */
  window.__YKT_IMG_ERR__ = function (im, key) {
    if (!im) return;
    if (!im.dataset.mRetried) {
      im.dataset.mRetried = '1';
      pushKeyToSW();
      setTimeout(function () {
        im.src = imgEncUrl(key);
      }, 650);
      return;
    }
    im.classList.add('m-img-missing');
    im.alt = '此配图尚未下载到本机（联网后可在「离线包与备份」下载本科配图）';
    im.title = im.alt;
  };

  /* ---------------- 分科题目包加载与解密 ---------------- */
  function loadBankObjByIndex(index) {
    if (bankObjByIdx[index] && bankObjByIdx[index].__mLoaded) return Promise.resolve(bankObjByIdx[index]);
    if (bankLoadPromiseByIdx[index]) return bankLoadPromiseByIdx[index];
    var bid = META.banks[index].bankId;
    bankLoadPromiseByIdx[index] = fetchEncArray(bankEncUrl(bid))
      .then(function (ab) { return decryptBytesWithKey(AES_KEY, ab); })
      .then(function (plainBuf) {
        var text = new TextDecoder('utf-8').decode(plainBuf);
        var obj = JSON.parse(text);
        text = null;
        obj.__mLoaded = true;
        bankObjByIdx[index] = obj;
        MDB.banks[index] = obj;
        return obj;
      })
      .finally(function () { delete bankLoadPromiseByIdx[index]; });
    return bankLoadPromiseByIdx[index];
  }

  window.__yktEnsureBankLoaded = function (index) {
    if (MDB.banks[index] && MDB.banks[index].__mLoaded) return Promise.resolve(MDB.banks[index]);
    return loadBankObjByIndex(index);
  };
  window.__yktEnsureAllBanksLoaded = function () {
    var chain = Promise.resolve();
    for (var i = 0; i < META.banks.length; i++) {
      (function (idx) { chain = chain.then(function () { return loadBankObjByIndex(idx); }); })(i);
    }
    return chain;
  };

  /* ---------------- 备份导出（兼容 PC V2 JSON，优先调 iOS 系统分享） ---------------- */
  function buildBackupPayload() {
    var extLive = null;
    try { if (window.__yktV2Debug && window.__yktV2Debug.getExt) extLive = window.__yktV2Debug.getExt(); } catch (e) {}
    if (!extLive) {
      try { extLive = JSON.parse(window.__YKT_M_KV.getItem(LS_EXT) || 'null'); } catch (e) {}
    }
    var stObj = {};
    try { stObj = JSON.parse(window.__YKT_M_KV.getItem(LS_KEY) || '{}'); } catch (e) {}
    return {
      app: 'ykt-offline-backup',
      version: 2,
      exportedAt: new Date().toISOString(),
      state: stObj,
      ext: extLive
    };
  }

  function exportMobileBackup() {
    flushKV().then(function () {
      var payload = buildBackupPayload();
      var d = new Date();
      var fname = '航海笔记_学习数据备份_' + d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0') + '.json';
      var text = JSON.stringify(payload);
      var file = null;
      try { file = new File([text], fname, { type: 'application/json' }); } catch (e) {}
      if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share({ files: [file], title: '学习数据备份' })
          .then(function () { idbSet('__last_backup_ts__', Date.now()); showToast('已分享学习备份'); })
          .catch(function (err) { if (err && err.name !== 'AbortError') fallbackDownload(text, fname); });
      } else {
        fallbackDownload(text, fname);
        idbSet('__last_backup_ts__', Date.now());
      }
    });
    return true;
  }
  function fallbackDownload(text, fname) {
    var blob = new Blob([text], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = fname;
    document.body.appendChild(a); a.click();
    setTimeout(function () { try { document.body.removeChild(a); URL.revokeObjectURL(url); } catch (e) {} }, 3000);
    showToast('已导出学习数据备份文件');
  }
  window.__YKT_M_EXPORT = exportMobileBackup;

  function showToast(msg) {
    var t = $('toast');
    if (t) {
      t.textContent = msg; t.classList.add('show');
      clearTimeout(showToast._timer);
      showToast._timer = setTimeout(function () { t.classList.remove('show'); }, 3200);
    }
  }

  /* ---------------- 离线包与图片下载管理 ---------------- */
  var downloadJob = null;

  function getCachedSets() {
    if (!('caches' in window)) return Promise.resolve({ data: new Set(), img: new Set() });
    return Promise.all([
      caches.open(DATA_CACHE_NAME).then(function (c) { return c.keys(); }),
      caches.open(IMG_CACHE_NAME).then(function (c) { return c.keys(); })
    ]).then(function (arr) {
      var d = new Set(), im = new Set();
      arr[0].forEach(function (r) { d.add(r.url); });
      arr[1].forEach(function (r) { im.add(r.url); });
      return { data: d, img: im };
    });
  }

  function getBankImgUrls(index) {
    if (imgUrlsCacheByIdx[index]) return Promise.resolve(imgUrlsCacheByIdx[index]);
    return loadBankObjByIndex(index).then(function (obj) {
      var keys = Array.isArray(obj._imgKeys) ? obj._imgKeys : [];
      var urls = keys.map(function (k) { return imgEncUrl(k); });
      imgUrlsCacheByIdx[index] = urls;
      return urls;
    });
  }

  function startDownloadTask(taskName, units, totalLabel, labelForDone) {
    if (downloadJob) { showToast('已有下载任务在进行中，可先暂停再继续'); return; }
    var jobObj = { paused: false };
    downloadJob = jobObj;
    var idx = 0, doneCount = 0, failCount = 0, completedUnits = 0;
    var CONC = 4;

    var ui = ensurePackModal();
    var bar = ui.querySelector('#m-dl-bar');
    var txt = ui.querySelector('#m-dl-text');
    var btnAll = ui.querySelector('#m-btn-dl-all');
    if (btnAll) btnAll.disabled = true;

    function updateUi(extraMsg) {
      var pct = totalLabel > 0 ? Math.min(100, Math.round((doneCount + completedUnits * 0) / totalLabel * 100)) : 0;
      if (bar) bar.style.width = pct + '%';
      if (txt) txt.textContent = taskName + '：已完成 ' + doneCount + '/' + totalLabel + '（' + pct + '%）' + (failCount ? '，未成功 ' + failCount + ' 项' : '') + (jobObj.paused ? ' · 已暂停' : '') + (extraMsg || '');
      refreshCacheCountsOnly();
    }

    function fetchOneWithRetry(url) {
      var tries = 0;
      function once() {
        return fetch(url).then(function (r) {
          if (!r || !r.ok) throw new Error('HTTP ' + (r ? r.status : 0));
          // 确认 SW 已完成缓存写入：由于 SW 内 cache.put 在响应前已 await，响应到达即已入缓存
          return true;
        }).catch(function (err) {
          tries++;
          if (tries < 2) return new Promise(function (res) { setTimeout(res, 800); }).then(once);
          throw err;
        });
      }
      return once();
    }

    // units: 数组，元素 { type:'bank', index, url } 或 { type:'img', url }
    function worker() {
      if (jobObj.paused) return Promise.resolve();
      if (idx >= units.length) return Promise.resolve();
      var u = units[idx++];
      return fetchOneWithRetry(u.url).then(function () {
        doneCount++;
      }).catch(function () {
        failCount++;
      }).then(function () {
        if (u.type === 'bank') { completedUnits++; refreshCacheCountsOnly(); }
        if (doneCount % 5 === 0 || doneCount === units.length) updateUi();
        return worker();
      });
    }

    var workers = [];
    for (var w = 0; w < CONC; w++) workers.push(worker());
    updateUi(' · 准备中…');
    Promise.all(workers).then(function () {
      downloadJob = null;
      if (btnAll) btnAll.disabled = false;
      if (jobObj.paused) {
        if (txt) txt.textContent = taskName + ' 已暂停：已完成 ' + doneCount + '/' + totalLabel + ' 项（再次点击下载会自动跳过已缓存部分继续补下）。';
        refreshCacheCountsOnly();
        return;
      }
      if (!failCount && bar) bar.style.width = '100%';
      if (txt) {
        txt.textContent = failCount === 0
          ? taskName + ' 全部下载完成！现在断网也能刷这些题和看图了。'
          : taskName + ' 下载结束，有 ' + failCount + ' 项未完成（网络不稳定时可再点一次继续补下，已下载的不会重下）。';
      }
      refreshPackUI();
      refreshCacheCountsOnly();
    });
  }

  function pauseDownload() {
    if (downloadJob) {
      downloadJob.paused = true;
      var txt = document.querySelector('#m-dl-text');
      if (txt) txt.textContent = '已暂停后续下载（已下载到手机的部分不会丢失，可点按钮继续补下）。';
      downloadJob = null;
      var btnAll = document.querySelector('#m-btn-dl-all');
      if (btnAll) btnAll.disabled = false;
    }
  }

  /* ---------------- 离线包管理弹窗与入口 ---------------- */
  var packModalBuilt = false;

  function ensurePackModal() {
    var exist = $('m-pack-modal');
    if (exist) return exist;
    var div = document.createElement('div');
    div.id = 'm-pack-modal';
    div.className = 'modal-layer';
    div.style.display = 'none';
    div.innerHTML =
      '<div class="dialog m-pack-dialog" role="dialog" aria-modal="true" aria-label="离线题库与备份">' +
        '<div class="v2-card-head" style="margin-bottom:4px"><h2 class="v2-card-title">离线题库与备份</h2><button class="btn ghost" type="button" id="m-pack-close" style="padding:5px 12px;font-size:12px">关闭</button></div>' +
        '<div class="m-pack-status">' +
          '<div class="m-pack-stat"><div class="m-pack-stat-val" id="m-stat-net">检测中</div><div class="m-pack-stat-lbl">当前网络</div></div>' +
          '<div class="m-pack-stat"><div class="m-pack-stat-val" id="m-stat-banks">0 / 5</div><div class="m-pack-stat-lbl">题目包已缓存</div></div>' +
          '<div class="m-pack-stat"><div class="m-pack-stat-val" id="m-stat-imgs">0</div><div class="m-pack-stat-lbl">配图已缓存（共 1849 张）</div></div>' +
        '</div>' +
        '<div class="v2-actions" style="flex-wrap:wrap">' +
          '<button class="btn" type="button" id="m-btn-dl-all">一键缓存全部 5 科（题目+全部配图）</button>' +
          '<button class="btn soft" type="button" id="m-btn-dl-pause">暂停下载</button>' +
        '</div>' +
        '<div class="m-progress-track"><div class="m-progress-bar" id="m-dl-bar"></div></div>' +
        '<div class="v2-muted" id="m-dl-text" style="font-size:12px;margin-top:8px">提示：在 Wi-Fi 环境下一次性缓存全部内容，之后上船断网也能用全部功能。</div>' +
        '<div class="m-pack-sec-title">分科缓存（可按需只下载当前学的科目）</div>' +
        '<div id="m-bank-rows"></div>' +
        '<div class="m-pack-sec-title">学习进度互传（手机 ↔ 电脑）</div>' +
        '<div class="v2-actions" style="flex-wrap:wrap">' +
          '<button class="btn" type="button" id="m-btn-share-backup">分享 / 导出学习备份</button>' +
          '<button class="btn soft" type="button" id="m-btn-pick-import">从备份文件恢复</button>' +
          '<button class="btn soft" type="button" id="m-btn-undo-import" style="display:none">撤销上次恢复（还原覆盖前数据）</button>' +
        '</div>' +
        '<div class="m-pack-note">' +
          '1. 与电脑版完全互通：电脑端「导出全部学习数据」生成的 JSON 可直接发微信/AirDrop 到手机恢复；手机备份也可拿回电脑恢复。<br>' +
          '2. 苹果手机务必只从桌面「航海笔记」图标进入刷题：桌面图标与 Safari 网页标签页的数据空间是分开的。<br>' +
          '3. 题库在服务器、传输中和手机缓存里全部是密文，只在解锁后在你手机内存里解密。首次联网输一次口令后，本机记住解锁状态，以后断网打开不用再输。<br>' +
          '4. 真机 Safari 底部若未显示「分享」，点右上角「…」或在分享面板里找到「添加到主屏幕」。' +
        '</div>' +
        '<div class="v2-actions" style="margin-top:12px;justify-content:flex-end">' +
          '<button class="btn ghost" type="button" id="m-btn-clear-key" style="font-size:12px">清除本机免密状态（下次需重输口令）</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(div);
    packModalBuilt = true;

    div.querySelector('#m-pack-close').onclick = function () { div.style.display = 'none'; };
    div.addEventListener('click', function (e) { if (e.target === div) div.style.display = 'none'; });
    div.querySelector('#m-btn-dl-all').onclick = startDownloadAll;
    div.querySelector('#m-btn-dl-pause').onclick = pauseDownload;
    div.querySelector('#m-btn-share-backup').onclick = exportMobileBackup;
    div.querySelector('#m-btn-pick-import').onclick = function () {
      var inp = $('import-file-input');
      if (inp) inp.click();
    };
    div.querySelector('#m-btn-undo-import').onclick = function () {
      Promise.all([idbGet(PRE_IMPORT_IDB), idbGet('__m_pre_import_snap')]).then(function (arr) {
        var snap = arr[0];
        if (!snap && arr[1]) { try { snap = JSON.parse(arr[1]); } catch (e) {} }
        if (!snap || !snap.state) { showToast('未找到可还原的导入前快照'); return; }
        window.__YKT_M_KV.setItem(LS_KEY, snap.state);
        window.__YKT_M_KV.setItem(LS_EXT, snap.ext || '');
        return flushKV().then(function () { location.reload(); });
      });
    };
    div.querySelector('#m-btn-clear-key').onclick = function () {
      if (!window.confirm('清除后，本机下次打开需要重新输入离线口令（学习进度和笔记会保留，不会删除）。确定清除吗？')) return;
      idbDel(KEY_IDB).then(function () { location.reload(); });
    };
    buildBankRows(div);
    return div;
  }

  function buildBankRows(div) {
    if (!META || div.querySelector('#m-bank-rows').childNodes.length) return;
    var wrap = div.querySelector('#m-bank-rows');
    META.banks.forEach(function (b, index) {
      var row = document.createElement('div');
      row.className = 'm-pack-row';
      row.setAttribute('data-bidx', String(index));
      var left = document.createElement('div');
      var nm = document.createElement('div'); nm.className = 'm-pack-row-name'; nm.textContent = b.bankName;
      var mt = document.createElement('div'); mt.className = 'm-pack-row-meta'; mt.setAttribute('data-meta-idx', String(index)); mt.textContent = b.questionNum + ' 题 · 正在检查缓存…';
      left.appendChild(nm); left.appendChild(mt);
      var btns = document.createElement('div'); btns.className = 'm-pack-row-btns';
      var btnT = document.createElement('button'); btnT.className = 'btn soft'; btnT.type = 'button'; btnT.textContent = '缓存题目';
      btnT.onclick = function () {
        startDownloadTask('「' + b.bankName + '」题目包', [{ type: 'bank', url: bankEncUrl(b.bankId), index: index }], 1, '题目包');
      };
      var btnI = document.createElement('button'); btnI.className = 'btn'; btnI.type = 'button'; btnI.textContent = '缓存配图';
      btnI.onclick = function () {
        if (downloadJob) { showToast('已有下载任务在进行中'); return; }
        getBankImgUrls(index).then(function (urls) {
          if (!urls.length) { showToast('本科无配图'); return; }
          var units = urls.map(function (u) { return { type: 'img', url: u }; });
          startDownloadTask('「' + b.bankName + '」配图', units, units.length, '配图');
        });
      };
      btns.appendChild(btnT); btns.appendChild(btnI);
      row.appendChild(left); row.appendChild(btns);
      wrap.appendChild(row);
    });
  }

  function startDownloadAll() {
    if (downloadJob) { showToast('下载已在进行中'); return; }
    showToast('正在准备全量离线包清单…');
    window.__yktEnsureAllBanksLoaded().then(function () {
      var chain = Promise.resolve([]);
      for (var i = 0; i < META.banks.length; i++) {
        (function (idx) {
          chain = chain.then(function (acc) { return getBankImgUrls(idx).then(function (u) { return acc.concat(u); }); });
        })(i);
      }
      return chain.then(function (allImgUrls) {
        var units = [];
        META.banks.forEach(function (b, idx) {
          units.push({ type: 'bank', index: idx, url: bankEncUrl(b.bankId) });
        });
        allImgUrls.forEach(function (u) { units.push({ type: 'img', url: u }); });
        // 总进度单位按图片+题库合计计：1 个题目包约等于一组图（为直观起见，总进度用任务步数，显示时单独说明）
        var totalSteps = units.length;
        startDownloadTask('全部 5 科离线包', units, totalSteps, '项目');
      });
    }).catch(function (e) { showToast('准备下载清单失败：' + e.message); });
  }

  var cachedSetsSnapshot = null;
  function refreshCacheCountsOnly() {
    if (!META) return;
    getCachedSets().then(function (s) {
      cachedSetsSnapshot = s;
      applyCachedCountsToDom(s);
    });
  }

  function applyCachedCountsToDom(s) {
    if (!META) return;
    var cachedBanks = 0;
    META.banks.forEach(function (b, i) {
      if (s.data.has(bankEncUrl(b.bankId))) cachedBanks++;
    });
    var stB = $('m-stat-banks');
    if (stB) stB.textContent = cachedBanks + ' / ' + META.banks.length;
    var stI = $('m-stat-imgs');
    if (stI) {
      // 若已算过各科图片映射，统计去重总数；否则用缓存总数（本应用图片只来自题库包，但总数上限 1849）
      stI.textContent = String(Math.min(1849, s.img.size));
    }
    META.banks.forEach(function (b, i) {
      var el = document.querySelector('[data-meta-idx="' + i + '"]');
      if (!el) return;
      var tOk = s.data.has(bankEncUrl(b.bankId));
      if (imgUrlsCacheByIdx[i] && cachedSetsSnapshot) {
        var urls = imgUrlsCacheByIdx[i];
        var cnt = 0;
        for (var k = 0; k < urls.length; k++) if (s.img.has(urls[k])) cnt++;
        el.textContent = b.questionNum + ' 题 · 题目包' + (tOk ? '已缓存' : '未缓存') + ' · 配图 ' + cnt + '/' + urls.length + (cnt === urls.length && urls.length > 0 ? '（已全部缓存）' : '');
      } else {
        el.textContent = b.questionNum + ' 题 · 题目包' + (tOk ? '已缓存' : '未缓存') + ' · 配图数检查中…';
      }
    });
    // 首页横幅已移除（此处保留空值保护，兼容任何残留的 DOM）
    var bannerSub = $('m-home-cache-sub');
    var dot = $('m-home-dot');
    if (bannerSub) {
      var totalImgs = Object.keys(imgUrlsCacheByIdx).length === META.banks.length ? 1849 : null;
      if (cachedBanks === META.banks.length && s.img.size >= 1840) {
        bannerSub.textContent = '全部 5 套题库与全部 1849 张配图已缓存到本机，当前可完全离线使用。';
        if (dot) dot.classList.add('ok');
      } else {
        bannerSub.textContent = '已缓存 ' + cachedBanks + '/5 套题目包，约 ' + s.img.size + '/1849 张配图。建议在 Wi-Fi 下点右侧按钮一次性缓存全部。';
        if (dot) dot.classList.remove('ok');
      }
    }
  }

  function refreshPackUI() {
    if (!packModalBuilt || !META) return;
    var netEl = $('m-stat-net');
    if (netEl) netEl.textContent = navigator.onLine ? '已联网' : '离线中';
    // 预先算出图片 URL 映射（只触发一次轻量解析），使各科目显示精确配图缓存数
    var needLoad = [];
    for (var i = 0; i < META.banks.length; i++) if (!imgUrlsCacheByIdx[i]) needLoad.push(i);
    var p = Promise.resolve();
    needLoad.forEach(function (i) { p = p.then(function () { return getBankImgUrls(i).catch(function () {}); }); });
    p.then(function () {
      return idbGet(PRE_IMPORT_IDB).then(function (snap) {
        var btnU = $('m-btn-undo-import');
        if (btnU) btnU.style.display = snap ? '' : 'none';
        refreshCacheCountsOnly();
      });
    });
  }

  function openPackModal() {
    var m = ensurePackModal();
    m.style.display = 'flex';
    refreshPackUI();
  }
  window.__yktOpenPackModal = openPackModal;

  /* ---------------- 向工作台注入入口按钮 ---------------- */
  function injectEntries() {
    // 1. 侧栏导航按钮（电脑宽屏与手机抽屉共用侧栏）
    var sideNav = document.querySelector('.side-nav');
    if (sideNav && !$('m-nav-pack')) {
      var btn = document.createElement('button');
      btn.id = 'm-nav-pack';
      btn.type = 'button';
      btn.className = 'nav-item';
      btn.innerHTML = '<svg class="svg-icon"><use href="#i-card"/></svg><span>离线包与备份</span>';
      btn.onclick = function (e) { e.preventDefault(); e.stopPropagation(); closeMobileDrawerIfAny(); openPackModal(); };
      sideNav.appendChild(btn);
    }
    // 2. 首页不再放“离线题库与手机备份”横幅（避免占首页版面）；若旧页面热替换 DOM 残留则顺手移除
    var oldBanner = $('m-offline-banner');
    if (oldBanner && oldBanner.parentNode) oldBanner.parentNode.removeChild(oldBanner);

    // 2b. 在学习设置弹窗里提供「离线包与备份」入口（放在清空记录按钮上方）
    var clearBtn = $('q-clear');
    if (clearBtn && !$('m-btn-pack-in-settings')) {
      var grp = document.createElement('div');
      grp.className = 'setting-group';
      grp.id = 'm-settings-pack-group';
      grp.innerHTML =
        '<div class="switch-row">' +
          '<div class="switch-copy"><b>离线题库与手机备份</b><span>下载 5 科离线包与配图，导出或恢复学习进度</span></div>' +
          '<button type="button" class="btn soft" id="m-btn-pack-in-settings">管理</button>' +
        '</div>';
      clearBtn.parentNode.parentNode.insertBefore(grp, clearBtn.parentNode);
      grp.querySelector('#m-btn-pack-in-settings').onclick = function () {
        var closeBtn = document.querySelector('#settings-modal [data-close="settings-modal"]');
        if (closeBtn) closeBtn.click(); else if ($('settings-modal')) $('settings-modal').hidden = true;
        openPackModal();
      };
    }
    // 3. 统计页「学习数据本地备份」卡片上方加提示按钮，方便用户顺手找到
    var exportBtn = $('btn-export-data');
    if (exportBtn && !$('m-btn-open-pack-in-stats')) {
      var b2 = document.createElement('button');
      b2.id = 'm-btn-open-pack-in-stats';
      b2.type = 'button'; b2.className = 'btn soft';
      b2.textContent = '缓存离线题库 / 手机互传说明';
      b2.onclick = openPackModal;
      exportBtn.parentNode.insertBefore(b2, exportBtn);
    }
    refreshPackUI();
  }

  function closeMobileDrawerIfAny() {
    try {
      var sb = $('sidebar');
      if (sb && sb.classList.contains('open')) sb.classList.remove('open');
      var mk = $('nav-mask');
      if (mk) mk.classList.remove('show');
    } catch (e) {}
  }

  /* ---------------- 图片错误全局委托兜底（处理 innerHTML 中的图片） ---------------- */
  document.addEventListener('error', function (ev) {
    var t = ev.target;
    if (t && t.tagName === 'IMG' && t.src && t.src.indexOf('/img-bin/') >= 0) {
      var m = t.src.match(/\/img-bin\/([^/?]+)\.enc/);
      if (m) window.__YKT_IMG_ERR__(t, decodeURIComponent(m[1]));
    }
  }, true);

  /* ---------------- 启动与解锁流程 ---------------- */
  var appBooted = false;
  var clientAppFn = null;

  function prepareDBShells() {
    MDB.banks = META.banks.map(function (s) {
      return { bankId: s.bankId, bankName: s.bankName, questionNum: s.questionNum, hasTrans: !!s.hasTrans, questions: {} };
    });
  }

  function bootIntoApp(key, rawB64) {
    if (appBooted) return Promise.resolve();
    appBooted = true;
    AES_KEY = key;
    RAW_KEY_B64 = rawB64;

    var stIdx = 0;
    try {
      var s = JSON.parse(window.__YKT_M_KV.getItem(LS_KEY) || '{}');
      if (typeof s.bankIdx === 'number' && s.bankIdx >= 0 && s.bankIdx < META.banks.length) stIdx = s.bankIdx;
    } catch (e) {}

    var progEl = $('m-lock-progress');
    if (progEl) progEl.textContent = '正在准备本地题库与离线解密组件…';

    return ensureSWControl()
      .then(function (okCtrl) {
        pushKeyToSW();
        if (!okCtrl) console.warn('SW 尚未取得页面控制权，部分图片首次加载可能受限');
        if ('storage' in navigator && navigator.storage && navigator.storage.persist) {
          try { navigator.storage.persist(); } catch (e) {}
        }
        return fetchEncArray(resolveUrl('./data/ex.enc')).then(function (ab) {
          return decryptBytesWithKey(AES_KEY, ab);
        });
      })
      .then(function (plainBuf) {
        var exText = new TextDecoder('utf-8').decode(plainBuf);
        window.__YKT_M_EX = JSON.parse(exText);
        exText = null;
        prepareDBShells();
        if (progEl) progEl.textContent = '正在加载当前科目题库…';
        return loadBankObjByIndex(stIdx);
      })
      .then(function () {
        pushKeyToSW();
        if (!clientAppFn && window.__YKT_M_RUN_CLIENTAPP) clientAppFn = window.__YKT_M_RUN_CLIENTAPP;
        clientAppFn();
        document.body.classList.remove('m-locked');
        document.body.classList.add('m-unlocked');
        var lock = $('m-lock');
        if (lock) lock.style.display = 'none';
        injectEntries();
        // 联网状态下后台空闲预载其余 4 科文字题库（约 28MB），让切科和学习数据页秒开；配图不强制后台下
        setTimeout(function () {
          try {
            var c = navigator.connection || {};
            if (navigator.onLine && !c.saveData) window.__yktEnsureAllBanksLoaded().catch(function () {});
          } catch (e) {}
        }, 5000);
        // 7 天未导出提醒一次
        idbGet('__last_backup_ts__').then(function (ts) {
          if (Date.now() - Number(ts || 0) > 7 * 86400000) {
            setTimeout(function () { showToast('小提示：可在「离线包与备份」定期分享备份学习进度到微信/文件'); }, 6000);
          }
        });
        if (!window.navigator.standalone && !window.matchMedia('(display-mode: standalone)').matches) {
          console.info('提示：建议通过 Safari「分享 → 添加到主屏幕」安装后，从主屏幕图标使用。');
        }
      })
      .catch(function (err) {
        appBooted = false;
        console.error('启动失败', err);
        var errEl = $('m-lock-err');
        if (errEl) errEl.textContent = '加载题库失败：' + (err && err.message ? err.message : String(err)) + '（若处于离线状态，请确认已联网完成首次解锁并缓存题库）';
        var btn = $('m-unlock-btn');
        if (btn) { btn.disabled = false; btn.textContent = '重试解锁'; }
      });
  }

  function initLockUI() {
    document.body.classList.add('m-locked');
    var lockHtml =
      '<div class="m-lock-card">' +
        '<div class="m-lock-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="2.2"/><path d="M12 7.2V21"/><path d="M5 12H2c0 5 4.5 9 10 9s10-4 10-9h-3"/><path d="M8 11h8"/></svg></div>' +
        '<h1>航海笔记</h1>' +
        '<p class="m-lock-sub">个人离线学习工作台 · 加密存储 · 断网可用</p>' +
        '<form id="m-unlock-form" autocomplete="off">' +
          '<label class="m-lock-label" for="m-pass-input">离线解锁口令</label>' +
          '<div class="m-lock-input-wrap">' +
            '<input id="m-pass-input" type="password" autocapitalize="off" autocorrect="off" spellcheck="false" autocomplete="off" placeholder="输入 12 位离线口令">' +
            '<button type="button" class="m-btn-eye" id="m-eye-btn">显示</button>' +
          '</div>' +
          '<button type="submit" class="m-btn-unlock" id="m-unlock-btn">解锁进入</button>' +
        '</form>' +
        '<div class="m-lock-err" id="m-lock-err" role="alert"></div>' +
        '<div class="m-lock-progress" id="m-lock-progress"></div>' +
        '<div class="m-lock-tip">口令仅在本机用于派生解密密钥，不会上传到网络。首次输入正确后，手机会记住解锁状态——之后开飞行模式从主屏幕打开也不用再输口令。</div>' +
      '</div>';
    var lockEl = $('m-lock');
    if (lockEl) lockEl.innerHTML = lockHtml;
    var inp = $('m-pass-input');
    var eye = $('m-eye-btn');
    if (eye) eye.onclick = function () {
      var isPw = inp.type === 'password';
      inp.type = isPw ? 'text' : 'password';
      eye.textContent = isPw ? '隐藏' : '显示';
    };
    var form = $('m-unlock-form');
    if (form) form.onsubmit = function (e) {
      e.preventDefault();
      var pass = inp.value || '';
      if (!pass) { $('m-lock-err').textContent = '请输入离线口令'; return; }
      var btn = $('m-unlock-btn');
      var errEl = $('m-lock-err');
      var progEl = $('m-lock-progress');
      btn.disabled = true; btn.textContent = '验证中…';
      errEl.textContent = ''; progEl.textContent = '正在派生密钥（安全计算约需 1 秒）…';
      deriveKeyFromPassword(pass, META.saltB64, META.iterations)
        .then(function (key) {
          return fetchEncArray(resolveUrl('./data/check.enc'))
            .then(function (ab) { return decryptBytesWithKey(key, ab); })
            .then(function (plain) {
              var txt = new TextDecoder().decode(plain);
              if (txt.indexOf('marine-notes-check') < 0) throw new Error('bad-check');
              return crypto.subtle.exportKey('raw', key).then(function (rawBuf) {
                var b64 = bytesToB64(rawBuf);
                return idbSet(KEY_IDB, b64).then(function () { return { key: key, b64: b64 }; });
              });
            });
        })
        .then(function (r) {
          inp.value = '';
          return bootIntoApp(r.key, r.b64);
        })
        .catch(function (err) {
          btn.disabled = false; btn.textContent = '解锁进入';
          progEl.textContent = '';
          if (err && (err.name === 'OperationError' || err.message === 'bad-check')) {
            errEl.textContent = '口令不正确，请核对字母大小写后重试。';
          } else {
            errEl.textContent = '无法验证口令：' + (err && err.message ? err.message : String(err)) + '（请确认当前已联网或离线缓存完好）';
          }
        });
    };
  }

  /* ---------------- 总入口 ---------------- */
  function main() {
    // 暴露给测试读取缓存与状态的小工具（只读，不泄露口令）
    window.__mDebug = {
      isUnlocked: function () { return document.body.classList.contains('m-unlocked'); },
      openPackModal: openPackModal,
      refreshCacheCounts: getCachedSets,
      bankEncUrl: bankEncUrl,
      imgEncUrl: imgEncUrl
    };

    ensureSWControl(); // 提前注册并预缓存外壳

    fetch(resolveUrl('./meta.json'), { cache: 'no-cache' })
      .then(function (r) { return r.json(); })
      .then(function (m) {
        META = m;
        window.__M_PUBLIC_META = m;
        initLockUI();
        return hydrateKV();
      })
      .then(function () {
        // 解锁页也应用已有暗色偏好
        try {
          var st = JSON.parse(window.__YKT_M_KV.getItem(LS_KEY) || '{}');
          if (st && st.dark) document.documentElement.setAttribute('data-theme', 'dark');
        } catch (e) {}
        return idbGet(KEY_IDB);
      })
      .then(function (savedB64) {
        if (!savedB64) return; // 停留在口令输入页
        var btn = $('m-unlock-btn');
        if (btn) { btn.disabled = true; btn.textContent = '正在免密恢复…'; }
        var progEl = $('m-lock-progress');
        if (progEl) progEl.textContent = '检测到本机已记住解锁状态，正在直接打开…';
        crypto.subtle.importKey('raw', b64ToBytes(savedB64), { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
          .then(function (key) {
            return fetchEncArray(resolveUrl('./data/check.enc'))
              .then(function (ab) { return decryptBytesWithKey(key, ab); })
              .then(function (plain) {
                var txt = new TextDecoder().decode(plain);
                if (txt.indexOf('marine-notes-check') < 0) throw new Error('bad-check');
                return bootIntoApp(key, savedB64);
              });
          })
          .catch(function () {
            // 保存的密钥失效（例如重新换口令打包），清理后让用户重输
            return idbDel(KEY_IDB).then(function () {
              if (btn) { btn.disabled = false; btn.textContent = '解锁进入'; }
              if (progEl) progEl.textContent = '';
              var errEl = $('m-lock-err');
              if (errEl) errEl.textContent = '离线密钥需要重新验证，请输入一次口令即可恢复。';
            });
          });
      })
      .catch(function (e) {
        console.error('初始化失败', e);
        var errEl = $('m-lock-err');
        if (errEl) errEl.textContent = '初始化失败：' + (e && e.message ? e.message : String(e));
      });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', main);
  else main();
})();
