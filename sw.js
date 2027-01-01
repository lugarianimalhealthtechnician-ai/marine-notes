/* 航海笔记 Service Worker
 * 缓存策略：
 *  - 外壳（HTML/CSS/JS/图标）：Network-First（4 秒超时兜底缓存），版本升级仅清理 marine-shell-* 旧外壳缓存
 *  - 题库密文 data/*.enc：Cache-First 存加密原始字节，独立缓存名 marine-data-cache-v1（升级外壳绝不清空）
 *  - 图片密文 img-bin/*.enc：Cache-First 存加密原始字节，独立缓存名 marine-img-cache-v1；命中后在本进程解密返回真实图片流
 * 任何缓存中保存的都是密文，不存明文题目。
 */

const SHELL_CACHE = 'marine-shell-ee25e14082f600';
const DATA_CACHE = 'marine-data-cache-v1';
const IMG_CACHE = 'marine-img-cache-v1';

const CORE_PATHS = [
  './',
  './index.html',
  './css/mobile.css',
  './js/mobile-runtime.js',
  './js/v2-app.js',
  './manifest.webmanifest',
  './meta.json',
  './icons/apple-touch-icon.png',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

const scopeUrl = () => self.registration.scope;
const scopedHref = (rel) => new URL(rel, scopeUrl()).href;
const scopedPrefix = () => new URL('./', scopeUrl()).pathname;

let memRawB64 = null;
let memCryptoKey = null;

function bufToB64(bytes) {
  let bin = '';
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return self.btoa(bin);
}

function b64ToBuf(b64) {
  const bin = self.atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

function readRawKeyFromIDB() {
  return new Promise((resolve) => {
    let req;
    try { req = self.indexedDB.open('marine-notes-db', 1); } catch (e) { resolve(null); return; }
    req.onupgradeneeded = (ev) => {
      const db = ev.target.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
    };
    req.onsuccess = () => {
      const db = req.result;
      try {
        if (!db.objectStoreNames.contains('kv')) { db.close(); resolve(null); return; }
        const tx = db.transaction('kv', 'readonly');
        const g = tx.objectStore('kv').get('__raw_aes_key_b64__');
        g.onsuccess = () => { db.close(); resolve(g.result || null); };
        g.onerror = () => { db.close(); resolve(null); };
      } catch (e) { try { db.close(); } catch (_) {} resolve(null); }
    };
    req.onerror = () => resolve(null);
  });
}

async function getCryptoKey() {
  if (memCryptoKey) return memCryptoKey;
  const b64 = memRawB64 || await readRawKeyFromIDB();
  if (!b64) return null;
  try {
    const raw = b64ToBuf(b64);
    memCryptoKey = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
    memRawB64 = b64;
    return memCryptoKey;
  } catch (e) {
    return null;
  }
}

async function decryptEncBuffer(buf) {
  const key = await getCryptoKey();
  if (!key) throw new Error('no-key');
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  const iv = bytes.subarray(0, 12);
  const ct = bytes.subarray(12);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return new Uint8Array(plain);
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    await Promise.all(CORE_PATHS.map(async (p) => {
      try {
        const u = scopedHref(p);
        const resp = await fetch(u, { cache: 'reload' });
        if (resp && resp.ok) await cache.put(u, resp);
      } catch (e) { /* 单项预缓存失败不阻塞安装 */ }
    }));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => {
      // 只清理旧外壳缓存，严格保留 marine-data-cache-* 与 marine-img-cache-*
      if (k.startsWith('marine-shell-') && k !== SHELL_CACHE) return caches.delete(k);
      return Promise.resolve(false);
    }));
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const d = event.data || {};
  if (d.type === 'M_SET_KEY' && typeof d.rawB64 === 'string') {
    memRawB64 = d.rawB64;
    memCryptoKey = null;
  }
});

function fetchWithTimeout(req, ms) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  // no-cache：联网时强制向服务器重新验证，避免 Pages 默认 HTTP 缓存把旧 JS/HTML 再发回来；断网/超时自动走 catch 回退缓存
  return fetch(req, { cache: 'no-cache', signal: ctrl.signal }).finally(() => clearTimeout(t));
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const prefix = scopedPrefix();
  if (!url.pathname.startsWith(prefix)) return;

  // 1. 图片密文：Cache-First + SW 内解密为真实图片二进制
  if (url.pathname.startsWith(prefix + 'img-bin/') && url.pathname.endsWith('.enc')) {
    event.respondWith((async () => {
      try {
        const cache = await caches.open(IMG_CACHE);
        let encResp = await cache.match(req);
        if (!encResp) {
          const net = await fetch(req);
          if (net && net.status === 200) {
            try { await cache.put(req, net.clone()); } catch (e) {}
          }
          encResp = net;
        }
        if (!encResp || !encResp.ok) return new Response('', { status: 404 });
        const ab = await encResp.arrayBuffer();
        const plain = await decryptEncBuffer(ab);
        const mimeMap = { 1: 'image/png', 2: 'image/jpeg', 3: 'image/gif', 4: 'image/webp' };
        const mime = mimeMap[plain[0]] || 'image/jpeg';
        return new Response(plain.subarray(1), {
          status: 200,
          headers: { 'Content-Type': mime, 'Cache-Control': 'private, max-age=86400' }
        });
      } catch (e) {
        return new Response('locked-or-failed', { status: 503 });
      }
    })());
    return;
  }

  // 2. 题库/扩展密文：Cache-First 返回密文，由页面主线程解密
  if (url.pathname.startsWith(prefix + 'data/') && url.pathname.endsWith('.enc')) {
    event.respondWith((async () => {
      try {
        const cache = await caches.open(DATA_CACHE);
        const hit = await cache.match(req);
        if (hit) return hit;
        const net = await fetch(req);
        if (net && net.status === 200) {
          try { await cache.put(req, net.clone()); } catch (e) {}
        }
        return net;
      } catch (e) {
        return new Response('offline-miss', { status: 503 });
      }
    })());
    return;
  }

  // 3. 页面导航（index.html 等）：Network-First，断网或弱网超时回退外壳缓存
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const resp = await fetchWithTimeout(req, 4000);
        if (resp && resp.ok) {
          const cache = await caches.open(SHELL_CACHE);
          try { await cache.put(scopedHref('./index.html'), resp.clone()); } catch (e) {}
        }
        return resp;
      } catch (e) {
        const cache = await caches.open(SHELL_CACHE);
        const hit = (await cache.match(req, { ignoreSearch: true })) || (await cache.match(scopedHref('./index.html')));
        return hit || new Response('Offline', { status: 503 });
      }
    })());
    return;
  }

  // 4. 其余同源静态资源（css/js/图标/meta.json/manifest）：Network-First 回退缓存
  event.respondWith((async () => {
    const cache = await caches.open(SHELL_CACHE);
    try {
      const resp = await fetchWithTimeout(req, 4000);
      if (resp && resp.status === 200) {
        try { await cache.put(req, resp.clone()); } catch (e) {}
      }
      return resp;
    } catch (e) {
      const hit = await cache.match(req, { ignoreSearch: true });
      if (hit) return hit;
      return new Response('', { status: 503 });
    }
  })());
});
