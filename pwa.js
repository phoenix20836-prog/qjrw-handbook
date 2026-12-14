/* 請君入甕手冊：小程序（PWA）功能
 *
 * 只要在 index.html 的 <head> 裡有一行 <script src="pwa.js"></script> 就會啟用：
 * - 註冊 service worker（離線、更新提示）
 * - 解鎖後（密碼門用 document.write 換掉整頁）自動重新掛上這些功能
 * - 音樂：播放時在背景整首存到裝置、預載目前這一幕和下一幕的音樂
 * - 鎖屏 / 通知列的播放控制（Media Session）
 * - 左下角的 ♪ 小按鈕：查看與下載全部音樂（連同素材圖片）
 * - 播放面板裡的拖拉進度條
 * - 明亮 / 暗色一鍵切換（手冊本身是暗色或亮色都可以）
 * - 防誤觸返回：不小心滑到「返回」時先關掉打開的面板，否則提示「再滑一次離開」
 * - 終幕（C本第三幕）補上三個結局音頻的按鈕：簽書會配樂、來賓返場演繹、最終謝幕
 * - 播放列改成精簡版面，頁面底部會自動留出播放列的高度，最下面的按鈕不會被擋住
 * - 右下角的小圓鈕：按一下回最上面，再按一下回到剛剛看到的段落
 *
 * 這份是請君入甕自己的，和流氓手冊的 pwa.js 互不影響：快取名稱、儲存鍵、元素 id 都不同。
 * 兩本手冊在同一個 github.io 網域下，快取和 localStorage 是共用空間，所以名稱一定要分開。
 *
 * 不碰密碼門的邏輯，也不讀取或保存密碼。
 */
(function () {
  'use strict';
  if (window.__qjPwa) return;
  window.__qjPwa = true;

  var AUDIO_CACHE = 'qjrw-audio-v1';     // 必須和 sw.js 一致
  var RUNTIME_CACHE = 'qjrw-runtime-v1'; // 必須和 sw.js 一致
  var APP_TITLE = '請君入甕';
  var THEME_KEY = 'qjrw-handbook.theme';
  var AUDIO_RE = /(?:\.\/)?(?:音樂|%E9%9F%B3%E6%A8%82)\/[^"'`<>\n\r]*?\.(?:mp3|m4a|wav|aac|ogg|flac)/gi;
  // 素材圖片（人物裝造、道具、結局掛布等）與背景圖，「下載全部」時一起存，離線也看得到。
  var IMAGE_RE = /(?:\.\/)?(?:素材|%E7%B4%A0%E6%9D%90|人物裝造|%E4%BA%BA%E7%89%A9%E8%A3%9D%E9%80%A0|結局卡|%E7%B5%90%E5%B1%80%E5%8D%A1|背景|%E8%83%8C%E6%99%AF)[^"'`<>\s()]*?\.(?:jpe?g|png|webp|gif)/gi;
  var BASE = new URL('./', (document.currentScript && document.currentScript.src) || location.href).href;

  var reg = null;
  var updateReady = false;
  var manifestPromise = null;
  var inflight = new Map();
  var hooked = new WeakSet();
  var current = null;
  var lastPos = 0;

  // ---------------- 啟動 ----------------

  registerServiceWorker();
  patchHistory();
  trackBlobAudio();
  patchDocumentClose();
  patchDocumentWrite();
  patchMediaPlay();
  whenReady(initDocument);

  function whenReady(fn) {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', fn, { once: true });
    } else {
      setTimeout(fn, 0);
    }
  }

  // 密碼門解鎖時用 document.open/write/close 換掉整頁，
  // 這會清掉 window/document 上的事件，所以在 close 之後重新掛一次。
  function patchDocumentClose() {
    var proto = Document.prototype;
    var orig = proto.close;
    proto.close = function () {
      var r = orig.apply(this, arguments);
      if (this === document) {
        // 先套用色系，避免解鎖後閃一下錯的顏色。
        nativeDarkCache = null;
        injectStyles();
        applyTheme();
        whenReady(initDocument);
      }
      return r;
    };
  }

  function isUnlocked() {
    return !document.getElementById('gate');
  }

  function initDocument() {
    wantedCache = null;
    nativeDarkCache = null;
    ensureHeadTags();
    injectStyles();
    window.addEventListener('online', refreshPanel);
    window.addEventListener('offline', refreshPanel);
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible') checkForUpdate();
    });
    // 這本手冊切換各幕時不會觸發 hashchange（用 replaceState 改網址），所以看分頁按鈕的點擊。
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.tabs button[data-id], .tabs [data-id]') : null;
      if (b) setTimeout(preloadAround, 60);
    }, true);
    document.addEventListener('play', function (e) {
      var t = e.target;
      if (t instanceof HTMLMediaElement && !hooked.has(t)) { hookMedia(t); onPlay(t); }
    }, true);
    if (updateReady) showUpdateToast();
    if (!isUnlocked()) return;
    Array.prototype.forEach.call(document.querySelectorAll('audio, video'), hookMedia);
    injectOfflineButton();
    installBackGuard();
    applyTheme();
    injectThemeButton();
    setTimeout(injectThemeButton, 1500);
    initPlayerLayout();
    injectTopButton();
    preloadAround();
    // 有些內容是腳本稍後才產生，晚一點再預載一次。
    setTimeout(preloadAround, 1500);
  }

  function ensureHeadTags() {
    var head = document.head || document.getElementsByTagName('head')[0];
    if (!head) return;
    function add(tag, attrs, selector) {
      if (head.querySelector(selector)) return;
      var el = document.createElement(tag);
      Object.keys(attrs).forEach(function (k) { el.setAttribute(k, attrs[k]); });
      head.appendChild(el);
    }
    add('link', { rel: 'manifest', href: BASE + 'manifest.webmanifest' }, 'link[rel="manifest"]');
    add('link', { rel: 'apple-touch-icon', href: BASE + 'icons/apple-touch-icon.png' }, 'link[rel="apple-touch-icon"]');
    add('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }, 'meta[name="apple-mobile-web-app-capable"]');
    add('meta', { name: 'mobile-web-app-capable', content: 'yes' }, 'meta[name="mobile-web-app-capable"]');
    add('meta', { name: 'apple-mobile-web-app-title', content: APP_TITLE }, 'meta[name="apple-mobile-web-app-title"]');
  }

  // ---------------- Service worker 與更新提示 ----------------

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    var sw = navigator.serviceWorker;
    sw.register(BASE + 'sw.js', { scope: BASE, updateViaCache: 'none' }).then(function (r) {
      reg = r;
      if (r.waiting && sw.controller) markUpdate();
      r.addEventListener('updatefound', function () {
        var nw = r.installing;
        if (!nw) return;
        nw.addEventListener('statechange', function () {
          if (nw.state === 'installed' && sw.controller) markUpdate();
        });
      });
    }).catch(function () {});

    sw.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'update-available') markUpdate();
    });

    var reloading = false;
    var hadController = !!sw.controller;
    sw.addEventListener('controllerchange', function () {
      // 第一次安裝時不重新整理；只有使用者按了「更新」換新版本時才重新整理。
      if (!hadController) { hadController = true; return; }
      if (reloading) return;
      reloading = true;
      location.reload();
    });

    setInterval(checkForUpdate, 10 * 60 * 1000);
  }

  function checkForUpdate() {
    if (!navigator.onLine) return;
    if (reg) reg.update().catch(function () {});
    var c = navigator.serviceWorker && navigator.serviceWorker.controller;
    if (c) c.postMessage({ type: 'check-update' });
  }

  function markUpdate() {
    updateReady = true;
    showUpdateToast();
  }

  function applyUpdate() {
    if (reg && reg.waiting) {
      reg.waiting.postMessage({ type: 'skip-waiting' });
      // controllerchange 會重新整理；保險起見幾秒後也重新整理。
      setTimeout(function () { location.reload(); }, 3000);
    } else {
      location.reload();
    }
  }

  function showUpdateToast() {
    if (!document.body || document.getElementById('qj-update')) return;
    var box = document.createElement('div');
    box.id = 'qj-update';
    box.setAttribute('role', 'status');
    box.innerHTML = '<span>手冊有新版本</span><button type="button" data-a="go">更新</button><button type="button" data-a="later" aria-label="稍後">稍後</button>';
    box.addEventListener('click', function (e) {
      var a = e.target && e.target.getAttribute('data-a');
      if (a === 'go') applyUpdate();
      if (a === 'later') box.remove();
    });
    document.body.appendChild(box);
  }

  // ---------------- 音樂與圖片快取 ----------------

  function normalize(u) {
    try {
      var url = new URL(u, document.baseURI || BASE);
      if (url.origin !== location.origin) return null;
      return url.origin + url.pathname;
    } catch (e) { return null; }
  }

  // 這本手冊預載完會改用 blob: 網址播放。記下 blob: 網址原本是哪個音檔，
  // 鎖屏曲名、「播過的歌存進裝置」才找得到原檔。
  var blobSrc = new Map();
  function trackBlobAudio() {
    try {
      var fromResponse = new WeakMap();
      var origBlob = Response.prototype.blob;
      Response.prototype.blob = function () {
        var u = this.url;
        return origBlob.apply(this, arguments).then(function (b) {
          if (u && b && typeof b === 'object') fromResponse.set(b, u);
          return b;
        });
      };
      var origCreate = URL.createObjectURL;
      URL.createObjectURL = function (b) {
        var o = origCreate.apply(URL, arguments);
        try {
          var u = b && typeof b === 'object' ? fromResponse.get(b) : null;
          if (u && isAudioUrl(u)) blobSrc.set(o, u);
        } catch (e) {}
        return o;
      };
    } catch (e) {}
  }

  function srcOf(el) {
    var s = (el && (el.currentSrc || el.src)) || '';
    return (s.indexOf('blob:') === 0 && blobSrc.get(s)) || s;
  }

  function isAudioUrl(u) {
    var n = u && normalize(u);
    return !!n && /\.(mp3|m4a|wav|aac|ogg|flac)$/i.test(n);
  }

  function loadManifest() {
    if (!manifestPromise) {
      manifestPromise = fetch(BASE + 'audio-manifest.json').then(function (r) {
        return r.ok ? r.json() : { files: [] };
      }).then(function (m) {
        var map = new Map();
        (m.files || []).forEach(function (f) {
          var n = normalize(BASE + f.path);
          if (n) map.set(n, f.bytes);
        });
        return map;
      }).catch(function () { return new Map(); });
    }
    return manifestPromise;
  }

  function scanText(re, text, out) {
    if (!text) return;
    var m;
    re.lastIndex = 0;
    while ((m = re.exec(text))) {
      var n = normalize(m[0]);
      if (n) out.add(n);
    }
  }

  // 找出某個區塊（或整份文件）用到的音樂網址。
  function collectAudio(root, includeScripts) {
    var out = new Set();
    if (!root) return out;
    var els = root.getElementsByTagName('*');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if ((el.tagName === 'AUDIO' || el.tagName === 'SOURCE') && el.src && isAudioUrl(el.src)) out.add(normalize(el.src));
      var attrs = el.attributes;
      for (var j = 0; j < attrs.length; j++) scanText(AUDIO_RE, attrs[j].value, out);
    }
    if (includeScripts) {
      Array.prototype.forEach.call(document.scripts, function (s) { if (!s.src) scanText(AUDIO_RE, s.textContent, out); });
    }
    return out;
  }

  // 手冊裡用到的同網域圖片（素材、人物裝造、背景）。
  function collectImages() {
    var out = new Set();
    var root = document.documentElement;
    if (!root) return out;
    var els = root.getElementsByTagName('*');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.id && el.id.indexOf('qj-') === 0) continue;
      if (el.tagName === 'IMG' && el.getAttribute('src') && !/^data:/i.test(el.getAttribute('src'))) {
        var n = normalize(el.getAttribute('src'));
        if (n && /\.(jpe?g|png|webp|gif|svg)$/i.test(n) && n.indexOf(BASE) === 0 && n.indexOf(BASE + 'icons/') !== 0) out.add(n);
      }
      var attrs = el.attributes;
      for (var j = 0; j < attrs.length; j++) scanText(IMAGE_RE, attrs[j].value, out);
      if (el.tagName === 'STYLE') scanText(IMAGE_RE, el.textContent, out);
    }
    Array.prototype.forEach.call(document.scripts, function (s) { if (!s.src) scanText(IMAGE_RE, s.textContent, out); });
    return out;
  }

  function cacheOpen(name) {
    return ('caches' in window) ? caches.open(name || AUDIO_CACHE) : Promise.reject(new Error('no-cache-api'));
  }

  function isCached(url) {
    return cacheOpen().then(function (c) { return c.match(url); }).then(function (r) { return !!r; }).catch(function () { return false; });
  }

  // 整首下載存進裝置（同一首同時只下載一次）。
  function cacheAudio(url) {
    if (inflight.has(url)) return inflight.get(url);
    var p = cacheOpen().then(function (cache) {
      return cache.match(url).then(function (hit) {
        if (hit) return 'cached';
        return fetch(url, { cache: 'no-store' }).then(function (res) {
          if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status);
          return cache.put(url, res).then(function () { return 'saved'; });
        });
      });
    });
    p = p.finally(function () { inflight.delete(url); });
    inflight.set(url, p);
    return p;
  }

  // 圖片存進 runtime 快取（service worker 之後離線時從這裡拿）。
  function cacheImage(url) {
    return cacheOpen(RUNTIME_CACHE).then(function (cache) {
      return cache.match(url).then(function (hit) {
        if (hit) return 'cached';
        return fetch(url, { cache: 'no-cache' }).then(function (res) {
          if (!res.ok || res.status !== 200) throw new Error('HTTP ' + res.status);
          return cache.put(url, res).then(function () { return 'saved'; });
        });
      });
    });
  }

  function warm(urls) {
    urls = Array.from(urls);
    var i = 0;
    function next() {
      if (i >= urls.length) return Promise.resolve();
      var u = urls[i++];
      return cacheAudio(u).catch(function () {}).then(next);
    }
    return next();
  }

  // 目前顯示的那一幕（這本手冊的每一幕是 <section class="pane" id="p_act3">）。
  function currentPane() {
    var on = document.querySelector('.pane.on');
    if (on) return on;
    var id = decodeURIComponent((location.hash || '').slice(1));
    return id ? (document.getElementById('p_' + id) || document.getElementById(id)) : null;
  }

  // 預載目前這一幕和下一幕的音樂。「下一幕」照頁面上的順序找下一個幕（A/B/C 本也適用）。
  function preloadAround() {
    if (!isUnlocked() || !navigator.onLine) return;
    var panes = Array.prototype.slice.call(document.querySelectorAll('.pane[id^="p_act"]'));
    var cur = currentPane();
    var list = [];
    // 頁面自己會預載目前這一幕（存在記憶體，也會經過 service worker 存進裝置），
    // 這裡只補下一幕，避免同一首抓兩次。
    var pageHasOwn = typeof window.preloadForAct === 'function';
    if (cur) {
      if (!pageHasOwn) list.push(cur);
      var idx = panes.indexOf(cur);
      if (idx >= 0 && panes[idx + 1]) list.push(panes[idx + 1]);
      else if (idx < 0 && panes[0]) list.push(panes[0]); // 在前言、道具等頁時，先備第一幕
    } else if (panes.length) {
      list = pageHasOwn ? panes.slice(0, 1) : panes.slice(0, 2);
    }
    var urls = new Set();
    list.forEach(function (el) { collectAudio(el, false).forEach(function (u) { urls.add(u); }); });
    // 目前這一幕頁面自己在抓（含「下一幕讀本歌」），這裡不重抓。
    if (pageHasOwn && cur) collectAudio(cur, false).forEach(function (u) { urls.delete(u); });
    if (urls.size === 0) return;
    loadManifest().then(function (map) {
      var want = Array.from(urls).filter(function (u) { return map.size === 0 || map.has(u); });
      return warm(want);
    }).then(refreshPanel);
  }

  // ---------------- 防誤觸返回（Android 側滑返回、瀏覽器返回鍵） ----------------
  // 在目前這頁上面多放一筆「保護用」的瀏覽紀錄。不小心返回時只會退回這筆：
  // 有打開的面板就先關掉；沒有的話提示「再滑一次離開」，2 秒內再返回一次才真的離開。
  // Chrome 會略過「沒有使用者操作就加上的紀錄」，所以保護紀錄是在使用者點畫面時才補上。
  //
  // 這本手冊切換各幕時用 history.replaceState(null, '', '#actN') 改網址，會把保護記號洗掉，
  // 所以這裡把記號保留下來，並記住最新的網址，退回保護紀錄時把網址改回目前這一幕。

  var guardArmed = false;
  var exitTimer = 0;
  var latestHref = location.href;

  function patchHistory() {
    try {
      var H = History.prototype;
      var origReplace = H.replaceState;
      var origPush = H.pushState;
      H.replaceState = function (state, title, url) {
        var cur = this.state;
        if (cur && typeof cur === 'object' && (cur.qjGuard || cur.qjBase) && (state === null || state === undefined || typeof state === 'object')) {
          var merged = {};
          if (state) for (var k in state) if (Object.prototype.hasOwnProperty.call(state, k)) merged[k] = state[k];
          if (cur.qjGuard) merged.qjGuard = 1;
          if (cur.qjBase) merged.qjBase = 1;
          state = merged;
        }
        var r = origReplace.call(this, state, title, url);
        latestHref = location.href;
        return r;
      };
      H.pushState = function () {
        var r = origPush.apply(this, arguments);
        latestHref = location.href;
        return r;
      };
    } catch (e) {}
  }

  function installBackGuard() {
    if (window.__qjBackGuardDoc === document) return;
    window.__qjBackGuardDoc = document;
    latestHref = location.href;
    // 重新整理後如果停在保護紀錄上，就不用再放一次。
    guardArmed = !!(history.state && history.state.qjGuard);
    ['pointerdown', 'touchstart', 'keydown'].forEach(function (t) {
      document.addEventListener(t, armBackGuard, { capture: true, passive: true });
    });
    window.addEventListener('popstate', onBackGuardPop);
    markHScroll();
    setTimeout(markHScroll, 1500);
    armBackGuard();
  }

  // 左右捲動的列（例如各幕的分頁列）滑到底時，不要把手勢傳給瀏覽器變成「上一頁」。
  function markHScroll() {
    if (!document.body) return;
    var all = document.body.getElementsByTagName('*');
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.hasAttribute('data-qj-hscroll')) continue;
      var ox = getComputedStyle(el).overflowX;
      if (ox === 'auto' || ox === 'scroll') el.setAttribute('data-qj-hscroll', '');
    }
  }

  function armBackGuard() {
    if (guardArmed || !isUnlocked()) return;
    try {
      var st = history.state && typeof history.state === 'object' ? history.state : {};
      var base = {};
      for (var k in st) if (Object.prototype.hasOwnProperty.call(st, k) && k !== 'qjGuard') base[k] = st[k];
      base.qjBase = 1;
      history.replaceState(base, '', location.href);
      history.pushState({ qjGuard: 1 }, '', location.href);
      guardArmed = true;
    } catch (e) {}
  }

  function onBackGuardPop(e) {
    var st = e.state;
    if (!st || !st.qjBase) return;
    guardArmed = false;
    // 退回的那筆紀錄可能還是舊的一幕的網址，改回目前看的這一幕（重新整理時才會開在對的地方）。
    if (latestHref && latestHref !== location.href) {
      try { history.replaceState(st, '', latestHref); } catch (err) {}
    }
    if (closeTopOverlay()) {
      armBackGuard();
      return;
    }
    showBackToast('再滑一次離開');
    clearTimeout(exitTimer);
    // 2 秒沒有再返回，就把保護紀錄放回去（之後點一下畫面也會放回去）。
    exitTimer = setTimeout(function () { if (!guardArmed) armBackGuard(); }, 2000);
  }

  function isShown(el) {
    if (!el || el.hidden || !el.isConnected) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }

  var CLOSE_TEXT = /^(✕|✖|×|x|X|⨯|關閉|关闭|返回|收合|close|done|完成)$/i;

  function findCloseButton(box) {
    var btns = box.querySelectorAll('button, [role="button"], a, .close, [class*="close"]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var t = (b.textContent || '').replace(/\s+/g, '');
      var label = (b.getAttribute('aria-label') || b.getAttribute('title') || '');
      if (CLOSE_TEXT.test(t) || /關閉|关闭|close/i.test(label) || /(^|[\s_-])close([\s_-]|$)/i.test(b.className || '')) return b;
    }
    return null;
  }

  // 找畫面上最上層、打開著的彈出視窗或面板，關掉它。關掉了就回傳 true。
  function closeTopOverlay() {
    var mine = document.getElementById('qj-panel');
    if (mine) { mine.remove(); return true; }
    var player = findPlayerPanel();
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var cands = [];
    Array.prototype.forEach.call(document.querySelectorAll('dialog[open], [aria-modal="true"], [role="dialog"], [role="alertdialog"]'), function (el) {
      if (isShown(el)) cands.push({ el: el, z: 1e9 });
    });
    var all = document.body ? document.body.getElementsByTagName('*') : [];
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      if (el.id && el.id.indexOf('qj-') === 0) continue;
      var cs = getComputedStyle(el);
      if (cs.position !== 'fixed') continue;
      if (player && (el === player || el.contains(player) || player.contains(el))) continue;
      if (!isShown(el)) continue;
      var r = el.getBoundingClientRect();
      // 只看蓋住大半個畫面的（彈出視窗、側邊面板），不碰頂部列、播放面板這種長條。
      if (r.width * r.height < vw * vh * 0.35 || r.height < vh * 0.4) continue;
      cands.push({ el: el, z: parseInt(cs.zIndex, 10) || 0 });
    }
    cands.sort(function (a, b) { return b.z - a.z; });
    for (var j = 0; j < cands.length; j++) {
      var box = cands[j].el;
      var btn = findCloseButton(box);
      if (btn) { btn.click(); return true; }
      if (box.tagName === 'DIALOG' && typeof box.close === 'function') { box.close(); return true; }
      // 沒有關閉鈕：試試 Esc。
      var ev = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
      box.dispatchEvent(new KeyboardEvent('keydown', ev));
      document.dispatchEvent(new KeyboardEvent('keydown', ev));
      if (!isShown(box)) return true;
    }
    // 這本手冊的「⚙ 設定」是頂部下方展開的一塊（不是彈出視窗），打開時也先收起來。
    var settings = document.getElementById('settings');
    if (settings && settings.classList.contains('on')) {
      var bSet = document.getElementById('bSet');
      if (bSet) bSet.click(); else settings.classList.remove('on');
      if (settings.classList.contains('on')) settings.classList.remove('on');
      return true;
    }
    return false;
  }

  function showBackToast(text) {
    if (!document.body) return;
    var t = document.getElementById('qj-toast');
    if (!t) {
      t = document.createElement('div');
      t.id = 'qj-toast';
      t.setAttribute('role', 'status');
      document.body.appendChild(t);
    }
    t.textContent = text;
    t.classList.add('qj-on');
    clearTimeout(t.__h);
    t.__h = setTimeout(function () { t.classList.remove('qj-on'); }, 2000);
  }

  // ---------------- 播放：背景播放、鎖屏控制 ----------------

  function patchMediaPlay() {
    var proto = HTMLMediaElement.prototype;
    var orig = proto.play;
    proto.play = function () {
      hookMedia(this);
      return orig.apply(this, arguments);
    };
  }

  function hookMedia(el) {
    if (!el || !(el instanceof HTMLMediaElement) || hooked.has(el)) return;
    hooked.add(el);
    el.addEventListener('play', function () { onPlay(el); });
    el.addEventListener('pause', function () { if (el === current) setState('paused'); });
    el.addEventListener('ended', function () { if (el === current) setState('none'); });
    el.addEventListener('timeupdate', function () {
      if (el !== current) {
        // 音效播完後，進度條和鎖屏回到還在播的音樂。
        if (el.paused || !isMusic(el) || (current && !current.paused && isMusic(current))) return;
        current = el;
        setMetadata(el, srcOf(el));
        setState('playing');
      }
      updateSeekBar();
      var now = Date.now();
      if (now - lastPos > 4000) { lastPos = now; updatePosition(el); }
    });
    el.addEventListener('loadedmetadata', function () { if (el === current) { updatePosition(el); updateSeekBar(); } });
    el.addEventListener('durationchange', function () { if (el === current) updateSeekBar(); });
    el.addEventListener('seeked', function () { if (el === current) updateSeekBar(); });
    el.addEventListener('emptied', function () { if (el === current) updateSeekBar(); });
  }

  // 音樂（音樂/ 資料夾裡、走背景音樂軌的，或長度超過 30 秒的）才接管進度條和鎖屏，短音效不搶。
  function isMusic(el) {
    if (el && el.id === 'sfx') return isFinite(el.duration) && el.duration > 30;
    if (el && (el.id === 'au' || el.id === 'au2')) return true;
    var src = srcOf(el);
    var n = normalize(src);
    if (n && n.indexOf(BASE + '%E9%9F%B3%E6%A8%82/') === 0) return true;
    return isFinite(el.duration) && el.duration > 30;
  }

  function onPlay(el) {
    if (!(el instanceof HTMLMediaElement)) return;
    if (current && current !== el && !current.paused && !isMusic(el)) return;
    current = el;
    showSeekBar();
    var src = srcOf(el);
    if (src && isAudioUrl(src)) {
      var n = normalize(src);
      isCached(n).then(function (hit) { if (!hit && navigator.onLine) cacheAudio(n).then(refreshPanel, function () {}); });
    }
    setMetadata(el, src);
    // 播放面板上的曲名是頁面稍後才寫上去的，等一下再更新一次鎖屏資訊。
    setTimeout(function () { if (el === current) setMetadata(el, srcOf(el)); }, 400);
    setState('playing');
    updatePosition(el);
  }

  function titleFrom(src) {
    try {
      var name = decodeURIComponent(new URL(src, BASE).pathname.split('/').pop() || '');
      return name.replace(/\.[^.]+$/, '') || APP_TITLE;
    } catch (e) { return APP_TITLE; }
  }

  // 鎖屏上的曲名：用播放面板上顯示的曲名（#pname），沒有就用檔名。
  function trackTitle(el, src) {
    if (el && el.id !== 'sfx') {
      var p = document.getElementById('pname');
      var t = p ? (p.textContent || '').replace(/\s+/g, ' ').trim() : '';
      if (t && !/尚未播放/.test(t)) return t.slice(0, 80);
    }
    return titleFrom(src);
  }

  // 用目前這一幕的標題當「專輯」名稱。
  function sectionTitle() {
    var el = currentPane();
    var h = el && el.querySelector('h2, h1, h3');
    var t = (h ? h.textContent : '').replace(/\s+/g, ' ').trim();
    return t ? t.slice(0, 60) : (document.title || APP_TITLE);
  }

  function pageButton(id) {
    var b = document.getElementById(id);
    return b && !b.disabled ? b : null;
  }

  function setMetadata(el, src) {
    if (!('mediaSession' in navigator)) return;
    var ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: trackTitle(el, src),
        artist: APP_TITLE,
        album: sectionTitle(),
        artwork: [
          { src: BASE + 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: BASE + 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }
        ]
      });
    } catch (e) {}
    function act(name, fn) { try { ms.setActionHandler(name, fn); } catch (e) {} }
    // 播放 / 暫停優先按手冊自己的「▶ 播放 / ⏸ 暫停」，面板狀態才會跟著更新（也會喚醒手冊的音量控制）。
    act('play', function () {
      if (!current || !current.paused) return;
      var b = pageButton('bPause');
      if (b && /播放/.test(b.textContent || '')) b.click(); else current.play().catch(function () {});
      setTimeout(function () { if (current && current.paused) current.play().catch(function () {}); }, 300);
    });
    act('pause', function () {
      if (!current || current.paused) return;
      var b = pageButton('bPause');
      if (b && /暫停/.test(b.textContent || '')) b.click(); else current.pause();
      setTimeout(function () { if (current && !current.paused) current.pause(); }, 300);
    });
    act('stop', function () { if (current) { current.pause(); current.currentTime = 0; setState('none'); } });
    act('seekbackward', function (d) { if (current) current.currentTime = Math.max(0, current.currentTime - ((d && d.seekOffset) || 10)); });
    act('seekforward', function (d) { if (current) current.currentTime = Math.min(current.duration || Infinity, current.currentTime + ((d && d.seekOffset) || 10)); });
    act('seekto', function (d) {
      if (!current || !d || d.seekTime == null) return;
      if (d.fastSeek && current.fastSeek) current.fastSeek(d.seekTime); else current.currentTime = d.seekTime;
    });
    // 「下一首」對應手冊自己的「⏭ 淡出接下一首」按鈕（要你按了才會換，不會自動接歌）。
    act('previoustrack', null);
    act('nexttrack', pageButton('bNext') ? function () { var b = pageButton('bNext'); if (b) b.click(); } : null);
  }

  function setState(s) {
    if ('mediaSession' in navigator) {
      try { navigator.mediaSession.playbackState = s; } catch (e) {}
    }
  }

  function updatePosition(el) {
    if (!('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    var d = el.duration;
    if (!isFinite(d) || d <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: d,
        playbackRate: el.playbackRate || 1,
        position: Math.min(Math.max(0, el.currentTime), d)
      });
    } catch (e) {}
  }

  // ---------------- 頁面裡的拖拉進度條 ----------------
  // 手冊的播放器在加密內容裡，這裡從外面找到底部播放面板（#pbar，或有「淡出停止」「單曲循環」等按鈕的那塊），
  // 在音量滑桿那一列上方插入進度條；找不到面板時改成畫面底部的一條浮動進度條。

  var seekBar = null;
  var seeking = false;

  function fmt(t) {
    if (!isFinite(t) || t < 0) return '--:--';
    t = Math.floor(t);
    var m = Math.floor(t / 60);
    var sec = t % 60;
    return m + ':' + (sec < 10 ? '0' : '') + sec;
  }

  function buildSeekBar() {
    var bar = document.createElement('div');
    bar.id = 'qj-seek';
    bar.innerHTML = '<span class="qj-t" data-k="cur">0:00</span>' +
      '<input type="range" min="0" max="1000" step="1" value="0" aria-label="播放進度">' +
      '<span class="qj-t" data-k="dur">--:--</span>';
    var input = bar.querySelector('input');
    function preview() {
      var d = current && current.duration;
      if (isFinite(d)) bar.querySelector('[data-k="cur"]').textContent = fmt(input.value / 1000 * d);
    }
    function start() { seeking = true; }
    function commit() {
      var d = current && current.duration;
      if (current && isFinite(d) && d > 0) {
        var t = Math.min(d, Math.max(0, input.value / 1000 * d));
        if (current.fastSeek && Math.abs(t - current.currentTime) > 5) current.fastSeek(t); else current.currentTime = t;
      }
      seeking = false;
      updateSeekBar();
    }
    input.addEventListener('pointerdown', start);
    input.addEventListener('touchstart', start, { passive: true });
    input.addEventListener('input', function () { seeking = true; preview(); });
    input.addEventListener('change', commit);
    return bar;
  }

  function panelRange(root) {
    var list = root.querySelectorAll('input[type="range"]');
    for (var i = 0; i < list.length; i++) if (!list[i].closest('#qj-seek')) return list[i];
    return null;
  }

  // 找到手冊底部的播放面板。
  function findPlayerPanel() {
    var pbar = document.getElementById('pbar');
    if (pbar) return pbar;
    var keys = ['淡出停止', '單曲循環', '淡出接下一首', '停音效'];
    var hit = null;
    var cands = document.querySelectorAll('button, [role="button"], a, label, span, div');
    for (var i = 0; i < cands.length && !hit; i++) {
      var el = cands[i];
      if (el.closest('#qj-panel, #qj-seek')) continue;
      if (el.children.length > 3) continue;
      var t = (el.textContent || '').trim();
      for (var k = 0; k < keys.length; k++) if (t.indexOf(keys[k]) >= 0 && t.length < 20) { hit = el; break; }
    }
    if (!hit) return null;
    var panel = null;
    var withRange = null;
    for (var a = hit.parentElement; a && a !== document.body; a = a.parentElement) {
      if (!withRange && panelRange(a)) withRange = a;
      var pos = getComputedStyle(a).position;
      if (pos === 'fixed' || pos === 'sticky') { panel = a; break; }
    }
    return panel || withRange || hit.parentElement;
  }

  function placeSeekBar() {
    if (!seekBar) seekBar = buildSeekBar();
    var panel = findPlayerPanel();
    if (panel) {
      seekBar.className = 'qj-in-panel';
      var range = panelRange(panel);
      var row = range;
      while (row && row.parentElement !== panel) row = row.parentElement;
      if (seekBar.parentElement === panel && (!row || seekBar.nextSibling === row)) return;
      if (row) panel.insertBefore(seekBar, row); else panel.appendChild(seekBar);
      var accent = range ? getComputedStyle(range).accentColor : '';
      if (accent && accent !== 'auto') seekBar.style.setProperty('--qj-accent', accent);
    } else if (seekBar.parentElement !== document.body || seekBar.className !== 'qj-float') {
      seekBar.className = 'qj-float';
      document.body.appendChild(seekBar);
    }
  }

  function showSeekBar() {
    if (!isUnlocked() || !document.body) return;
    // 播放面板通常在按下播放後才出現，等它畫好再放。
    placeSeekBar();
    setTimeout(function () { placeSeekBar(); updateSeekBar(); }, 300);
    updateSeekBar();
  }

  function updateSeekBar() {
    if (!seekBar) return;
    var el = current;
    var has = el && !el.ended && srcOf(el);
    seekBar.hidden = !has;
    if (!has || seeking) return;
    if (!seekBar.isConnected) placeSeekBar();
    var d = el.duration;
    var input = seekBar.querySelector('input');
    input.disabled = !isFinite(d) || d <= 0;
    input.value = isFinite(d) && d > 0 ? Math.round(el.currentTime / d * 1000) : 0;
    input.style.setProperty('--qj-p', (input.value / 10) + '%');
    seekBar.querySelector('[data-k="cur"]').textContent = fmt(el.currentTime);
    seekBar.querySelector('[data-k="dur"]').textContent = fmt(d);
  }

  // ---------------- 終幕的三個結局音頻 ----------------
  // 手冊內容是加密的，改內容要重新加密一次。這三顆按鈕改成在解鎖的那一刻、
  // 內容寫進頁面之前補進去，手冊自己的播放程式會把它們當成原本就有的按鈕（預載、播放、淡出都一樣）。
  // 之後如果手冊重新產生時已經有這三顆（找得到 data-n="來賓返場演繹"），這裡就不會再加。
  var ENDING_PANE = 'p_act10';
  var ENDING_HEAD = '【返場演繹】';
  var SIGN_SONG = 'A Broken Heart Heals with Time';

  function patchDocumentWrite() {
    var proto = Document.prototype;
    var orig = proto.write;
    if (!orig) return;
    proto.write = function () {
      var args = Array.prototype.slice.call(arguments);
      if (this === document && typeof args[0] === 'string') {
        try { args[0] = addEndingCues(args[0]); } catch (e) {}
      }
      return orig.apply(this, args);
    };
  }

  function addEndingCues(html) {
    var at = html.indexOf('id="' + ENDING_PANE + '"');
    if (at < 0) return html;
    var end = html.indexOf('</section>', at);
    if (end < 0) return html;
    var pane = html.slice(at, end);
    if (pane.indexOf(ENDING_HEAD) < 0 || pane.indexOf('data-n="來賓返場演繹"') >= 0) return html;

    var ver = (pane.match(/\.mp3\?v=([\w.-]+)"/) || [])[1];
    var q = ver ? '?v=' + ver : '';
    var act = (pane.match(/data-a="(\d+)"/) || [])[1] || '10';
    function fileOf(name) {
      var m = pane.match(new RegExp('data-n="' + name + '" data-f="([^"]+)"'));
      return m ? m[1] : '音樂/' + encodeURIComponent(name) + '.mp3' + q;
    }
    function btn(ch, name, file, title, label) {
      return '<button class="mp" data-ch="' + ch + '" data-a="' + act + '" data-n="' + name + '" data-f="' + file + '" title="' + title + '">' + label + '</button>';
    }
    var fSign = fileOf(SIGN_SONG);       // 簽書會配樂就是這首，手冊裡已經有
    var fGuest = fileOf('來賓返場演繹');
    var fFinal = fileOf('結尾_最終謝幕'); // 手冊裡已經有，只是按鈕沒寫名字
    var tSign = '簽書會配樂《' + SIGN_SONG + '》';
    var tFinal = '最終謝幕：你還有什麼想對支持你的讀者朋友們說的嗎';

    // 1) 【返場演繹】標題下面放一排「結局音頻」。
    var headAt = pane.indexOf(ENDING_HEAD + '</div>');
    if (headAt >= 0) {
      var cut = headAt + (ENDING_HEAD + '</div>').length;
      var row = '<div class="qj-endcues"><span class="ml">結局音頻</span>' +
        btn('m', SIGN_SONG, fSign, tSign, '▶ 簽書會配樂') +
        btn('m', '來賓返場演繹', fGuest, '來賓返場演繹', '▶ 來賓返場演繹') +
        btn('s', '最終謝幕', fFinal, tFinal, '▶ 最終謝幕') + '</div>';
      pane = pane.slice(0, cut) + row + pane.slice(cut);
    }

    // 2) 原本沒寫名字的「▶ 音效」小按鈕，補上名字。
    pane = pane.replace(/(data-n="結尾_最終謝幕"[^>]*>)▶ 音效(<\/button>)/, '$1▶ 音效：最終謝幕$2');

    // 3) 這一幕最上面的清單也補上：環節 BGM 加「來賓返場演繹」、音效加「最終謝幕」，
    //    《A Broken Heart Heals with Time》標明它就是簽書會配樂。
    var sfxAt = pane.indexOf('<span class="ml">音效</span>');
    if (sfxAt >= 0) {
      var sfxClose = pane.indexOf('</div>', sfxAt);
      if (sfxClose >= 0) pane = pane.slice(0, sfxClose) + btn('s', '最終謝幕', fFinal, tFinal, '▶ 音效：最終謝幕') + pane.slice(sfxClose);
      var bgmClose = pane.lastIndexOf('</div>', sfxAt);
      var bgmAt = pane.indexOf('<span class="ml">環節 BGM</span>');
      if (bgmAt >= 0 && bgmClose > bgmAt) {
        pane = pane.slice(0, bgmClose) + btn('m', '來賓返場演繹', fGuest, '來賓返場演繹', '▶ 音頻：來賓返場演繹') + pane.slice(bgmClose);
        var top = pane.slice(0, bgmClose).replace('>▶ 音樂：' + SIGN_SONG + '</button>', '>▶ 音樂：' + SIGN_SONG + '（簽書會配樂）</button>');
        pane = top + pane.slice(bgmClose);
      }
    }
    return html.slice(0, at) + pane + html.slice(end);
  }

  // ---------------- 播放列版面 ----------------
  // 播放列是固定在畫面底部的。原本頁面底部只留 150px，播放列打開後比這個高，
  // 一幕最下面的「讀本 cue／下一幕讀本歌」就被蓋住。這裡把播放列的實際高度記在 --qj-pbar-h，
  // 頁面底部的留白、左右兩顆小圓鈕和提示訊息都跟著它走（樣式在 injectStyles）。
  var lastBarH = -1;

  function initPlayerLayout() {
    lastBarH = -1;
    document.documentElement.setAttribute('data-qj-app', '1');
    var bar = document.getElementById('pbar');
    if (bar && !bar.__qjLayout) {
      bar.__qjLayout = true;
      try { if (window.ResizeObserver) new ResizeObserver(syncBarHeight).observe(bar); } catch (e) {}
      try { if (window.MutationObserver) new MutationObserver(syncBarHeight).observe(bar, { attributes: true, attributeFilter: ['class', 'style', 'hidden'] }); } catch (e) {}
      window.addEventListener('resize', syncBarHeight);
      window.addEventListener('orientationchange', function () { setTimeout(syncBarHeight, 300); });
    }
    syncBarHeight();
    setTimeout(syncBarHeight, 600);
  }

  function syncBarHeight() {
    var bar = document.getElementById('pbar');
    var h = 0;
    if (bar && isShown(bar)) h = Math.ceil(bar.getBoundingClientRect().height);
    if (h === lastBarH) return;
    lastBarH = h;
    document.documentElement.style.setProperty('--qj-pbar-h', h + 'px');
  }

  // ---------------- 回最上面／回到剛剛的段落 ----------------
  // 右下角的小圓鈕。第一下：記住現在看到的段落，捲到最上面（箭頭變成 ↓）。
  // 第二下：回到剛剛那個段落。記的是「段落本身」而不是捲動距離，所以中間展開、收合或改字體大小也回得去。
  // 自己捲回原來的位置、或切到別的幕，記憶就清掉，按鈕變回 ↑。
  var topMemo = null;

  function injectTopButton() {
    if (!isUnlocked() || !document.body || document.getElementById('qj-top-btn')) return;
    stopScrollAnim();
    scrollCancelBound = false;
    topMemo = null;
    var b = document.createElement('button');
    b.id = 'qj-top-btn';
    b.type = 'button';
    b.addEventListener('click', onTopButton);
    document.body.appendChild(b);
    window.addEventListener('scroll', onTopScroll, { passive: true });
    document.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('.tabs button') : null;
      if (t) { topMemo = null; setTimeout(refreshTopButton, 80); }
    }, true);
    refreshTopButton();
  }

  function pageY() {
    return window.pageYOffset || document.documentElement.scrollTop || (document.body && document.body.scrollTop) || 0;
  }

  var scrollAnimId = 0;
  var scrollCancelBound = false;

  function stopScrollAnim() {
    if (scrollAnimId) {
      cancelAnimationFrame(scrollAnimId);
      scrollAnimId = 0;
    }
  }

  function jumpY(y) {
    try { window.scrollTo({ top: y, behavior: 'instant' }); } catch (e) { window.scrollTo(0, y); }
  }

  function scrollToY(y) {
    stopScrollAnim();
    var start = pageY();
    var dist = y - start;
    var calm = false;
    try { calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}
    if (calm || Math.abs(dist) < 4 || typeof requestAnimationFrame !== 'function') {
      jumpY(y);
      return;
    }
    if (!scrollCancelBound) {
      scrollCancelBound = true;
      window.addEventListener('touchstart', stopScrollAnim, { passive: true });
      window.addEventListener('wheel', stopScrollAnim, { passive: true });
      window.addEventListener('keydown', stopScrollAnim, { passive: true });
    }
    // 固定在 80–160ms 內完成，即使長段落也能瞬間滾到位，同時保留方向感。
    var dur = Math.min(160, Math.max(80, Math.round(Math.abs(dist) / 50)));
    var getNow = (typeof performance !== 'undefined' && performance.now) ? function () { return performance.now(); } : Date.now;
    var t0 = getNow();
    function step() {
      var p = Math.min(1, Math.max(0, (getNow() - t0) / dur));
      var eased = 1 - Math.pow(1 - p, 3);
      jumpY(Math.round(start + dist * eased));
      if (p < 1) {
        scrollAnimId = requestAnimationFrame(step);
      } else {
        scrollAnimId = 0;
      }
    }
    scrollAnimId = requestAnimationFrame(step);
  }

  // 找出現在畫面最上面（頂部列下面）的那個段落。
  function findAnchor() {
    var pane = currentPane();
    if (!pane || !document.elementFromPoint) return null;
    var head = document.querySelector('header');
    var vh = window.innerHeight || document.documentElement.clientHeight;
    var vw = window.innerWidth || document.documentElement.clientWidth;
    var y0 = 0;
    if (head) { var hr = head.getBoundingClientRect(); if (hr.bottom > 0 && hr.bottom < vh * 0.7) y0 = hr.bottom; }
    var xs = [0.5, 0.3, 0.7, 0.15, 0.85];
    for (var dy = 10; dy <= 170; dy += 20) {
      for (var i = 0; i < xs.length; i++) {
        var el = document.elementFromPoint(vw * xs[i], y0 + dy);
        if (!el || el === pane || !pane.contains(el)) continue;
        if (el.closest('#pbar, [id^="qj-"]')) continue;
        var block = el.closest('p, li, summary, h2, h3, h4, tr, .stage, .bkt-h, .mg, .readcue, .card, .chips, div, details') || el;
        if (block === pane || !pane.contains(block)) block = el;
        var r = block.getBoundingClientRect();
        if (r.height > vh * 1.5) continue; // 點到的是整塊外框（兩段之間的空隙），換一個點再找
        return { el: block, offset: r.top };
      }
    }
    return null;
  }

  function onTopButton(e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var y = pageY();
    var pane = currentPane();
    if (topMemo && topMemo.pane !== pane) topMemo = null;
    if (topMemo) {
      var m = topMemo;
      topMemo = null;
      var target = m.y;
      if (m.el && m.el.isConnected && isShown(m.el)) target = y + m.el.getBoundingClientRect().top - m.offset;
      scrollToY(Math.max(0, Math.round(target)));
    } else if (y > 40) {
      var a = findAnchor();
      topMemo = { y: y, el: a ? a.el : null, offset: a ? a.offset : 0, pane: pane, armed: false };
      scrollToY(0);
    } else {
      showBackToast('已經在最上面了');
    }
    refreshTopButton();
  }

  function onTopScroll() {
    var m = topMemo;
    if (m) {
      var y = pageY();
      // 先等捲動離開原來的位置（armed），之後如果自己又捲回原處，就不用再記了。
      if (!m.armed) { if (y < m.y - Math.min(200, m.y / 2)) m.armed = true; }
      else if (y >= m.y - 30) topMemo = null;
    }
    refreshTopButton();
  }

  function refreshTopButton() {
    var b = document.getElementById('qj-top-btn');
    if (!b) return;
    var state = topMemo ? 'back' : (pageY() > 40 ? 'top' : 'idle');
    if (b.getAttribute('data-state') === state) return;
    b.setAttribute('data-state', state);
    b.textContent = state === 'back' ? '↓' : '↑';
    var label = state === 'back' ? '回到剛剛看到的段落' : '回到最上面';
    b.title = label;
    b.setAttribute('aria-label', label);
  }

  // ---------------- 明亮 / 暗色一鍵切換 ----------------
  // 手冊的配色寫在加密內容裡。這本手冊可能本來就是暗色（黑金古風），也可能是亮色，
  // 所以先看手冊原本的色系：和你選的一樣就照原樣顯示，不一樣才用「反轉亮度、保留色相」的濾鏡翻過來，
  // 圖片和影片再反轉回來保持原色。選擇記在這台裝置上；
  // 第一次：原本是暗色的手冊維持暗色；原本是亮色的手冊依照手機系統的深色模式。

  var lightThemeColor = null;
  var nativeDarkCache = null;

  function savedTheme() {
    try { return localStorage.getItem(THEME_KEY); } catch (e) { return null; }
  }

  function systemDark() {
    return !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
  }

  function luminance(c) {
    return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
  }

  // 手冊本身是不是暗色版面。
  function nativeIsDark() {
    if (nativeDarkCache !== null) return nativeDarkCache;
    var root = document.documentElement;
    var dark = false;
    if (root.classList.contains('theme-inkgold')) {
      dark = true;
    } else if (document.body) {
      var rcs = getComputedStyle(root);
      if (rcs.colorScheme === 'dark') {
        dark = true;
      } else {
        var c = parseColor(getComputedStyle(document.body).backgroundColor);
        if (!c || c.a < 0.5) c = parseColor(rcs.backgroundColor);
        // 底色是用 CSS 變數寫的而讀不到時，直接看頁面的底色變數。
        if (!c || c.a < 0.5) c = parseColor((rcs.getPropertyValue('--bg') || rcs.getPropertyValue('--ink') || '').trim());
        if (c && c.a >= 0.5) dark = luminance(c) < 0.35;
        else {
          var txt = parseColor(getComputedStyle(document.body).color);
          dark = !!(txt && luminance(txt) > 0.7); // 沒有底色但字是亮的 → 暗色版面
        }
      }
    }
    if (isUnlocked() && document.body) nativeDarkCache = dark;
    return dark;
  }

  function currentTheme() {
    var t = savedTheme();
    if (t === 'dark' || t === 'light') return t;
    if (nativeIsDark()) return 'dark';
    return systemDark() ? 'dark' : 'light';
  }

  var filteredNow = false;

  function applyTheme() {
    if (!isUnlocked()) return;
    var root = document.documentElement;
    var nativeDark = nativeIsDark();
    var dark = currentTheme() === 'dark';
    filteredNow = dark !== nativeDark;
    root.setAttribute('data-qj-theme', dark ? 'dark' : 'light');
    if (filteredNow) root.setAttribute('data-qj-filter', nativeDark ? 'from-dark' : 'from-light');
    else root.removeAttribute('data-qj-filter');
    // 頁面本來就是暗色（請君入甕的黑金古風）時，暗色版照原本設計：角色色和選中角色的
    // 發光框都是頁面自己的，這裡只讓選中角色的台詞框再浮起來一點（見樣式）。
    // 只有「淺色頁面用濾鏡翻成暗色」時才重新調台詞框的顏色。
    if (dark && filteredNow) startDarkTuning(); else stopDarkTuning();
    var meta = document.querySelector('meta[name="theme-color"]');
    if (!meta && document.head) {
      meta = document.createElement('meta');
      meta.setAttribute('name', 'theme-color');
      meta.setAttribute('data-qj-orig', '');
      document.head.appendChild(meta);
    }
    if (meta) {
      if (lightThemeColor === null || !meta.hasAttribute('data-qj-orig')) {
        if (!meta.hasAttribute('data-qj-orig')) meta.setAttribute('data-qj-orig', meta.getAttribute('content') || '');
        lightThemeColor = meta.getAttribute('data-qj-orig');
      }
      var orig = lightThemeColor || '';
      var color;
      if (nativeDark) color = dark ? (orig || '#120f0c') : '#f3ede2';
      else color = dark ? '#141012' : (orig || '#fbeef3');
      meta.setAttribute('content', color);
    }
    var btn = document.getElementById('qj-theme-btn');
    if (btn) {
      btn.textContent = dark ? '☀ 明亮' : '☾ 暗色';
      btn.setAttribute('aria-label', dark ? '切換成明亮版' : '切換成暗色版');
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    }
  }

  // ---------------- 暗色版：讓台詞框看得出是誰的 ----------------
  // 暗色版時，只調整「左邊有角色色條」的台詞 / 動作框：底色換成該角色顏色的深色版，
  // 左色條和邊框調亮；目前選中的角色（「我是…」）的台詞框變成凸起的立體卡片。
  // 用濾鏡翻成暗色時，灰色小字也調亮。頁面底色、頂部和按鈕不變。
  // 下面的顏色寫的是「畫面上看到的」顏色；用濾鏡翻成暗色時，out() 會先換成反轉前的顏色。

  var tuneObserver = null;
  var tuneTimer = null;
  var tuning = false;

  function parseColor(str) {
    var hx = /^\s*#([0-9a-f]{3,8})\s*$/i.exec(str || '');
    if (hx) {
      var h = hx[1];
      if (h.length <= 4) h = h.split('').map(function (ch) { return ch + ch; }).join('');
      return { r: parseInt(h.slice(0, 2), 16) / 255, g: parseInt(h.slice(2, 4), 16) / 255, b: parseInt(h.slice(4, 6), 16) / 255, a: h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1 };
    }
    var m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/.exec(str || '');
    if (!m) return null;
    var a = m[4] === undefined ? 1 : (m[4].slice(-1) === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4]));
    return { r: +m[1] / 255, g: +m[2] / 255, b: +m[3] / 255, a: a };
  }

  function toHsl(c) {
    var max = Math.max(c.r, c.g, c.b);
    var min = Math.min(c.r, c.g, c.b);
    var l = (max + min) / 2;
    var h = 0;
    var s = 0;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === c.r) h = (c.g - c.b) / d + (c.g < c.b ? 6 : 0);
      else if (max === c.g) h = (c.b - c.r) / d + 2;
      else h = (c.r - c.g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s, l: l, a: c.a };
  }

  function hsl(h, s, l, a) {
    return 'hsla(' + Math.round(h) + ', ' + Math.round(s * 100) + '%, ' + Math.round(l * 100) + '%, ' + (a == null ? 1 : a) + ')';
  }

  // 畫面上要看到的顏色 → 實際要寫的顏色（濾鏡翻轉時亮度要倒過來）。
  function out(h, s, l, a) {
    return hsl(h, s, filteredNow ? 1 - l : l, a);
  }
  function light(a) { return filteredNow ? 'rgba(0,0,0,' + a + ')' : 'rgba(255,255,255,' + a + ')'; }
  function shade(a) { return filteredNow ? 'rgba(255,255,255,' + a + ')' : 'rgba(0,0,0,' + a + ')'; }

  // 台詞 / 動作框的辨識方式：左邊有一條彩色粗邊（角色色條）。
  function speakerHue(cs, el) {
    if (cs.borderLeftStyle === 'none' || cs.borderLeftStyle === 'hidden') return null;
    if ((parseFloat(cs.borderLeftWidth) || 0) < 3) return null;
    var c = parseColor(cs.borderLeftColor);
    // 有些瀏覽器拿不到 var(--c) 算出來的顏色，就直接讀框上的 --c（角色色）。
    if (!c && el) c = parseColor(((el.style && el.style.getPropertyValue('--c')) || cs.getPropertyValue('--c') || '').trim());
    if (!c || c.a < 0.3) return null;
    if (chromaOf(c) < 0.15) return null;
    return toHsl(c);
  }

  var BORDER_SIDES = ['top', 'right', 'bottom'];
  var selHue = null;
  var useMeClass = false;

  function colorOf(cs) {
    var bg = parseColor(cs.backgroundColor);
    if (bg && bg.a >= 0.3) return bg;
    var stop = (cs.backgroundImage || '').match(/rgba?\([^)]*\)|#[0-9a-f]{3,8}\b/i);
    return stop ? parseColor(stop[0]) : null;
  }

  function chromaOf(c) {
    return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b);
  }

  // 目前選中的角色色相。這本手冊選中的角色按鈕會加上 class="on"，顏色在 --c；
  // 找不到時才用「我是…」按鈕中顏色最飽和的那個。沒有選中就回傳 null。
  function selectedRoleHue() {
    var on = document.querySelector('.roles button.on[data-r], .roles button.on');
    if (on) {
      var v = parseColor((getComputedStyle(on).getPropertyValue('--c') || on.style.getPropertyValue('--c') || '').trim());
      if (!v) v = colorOf(getComputedStyle(on));
      if (v && chromaOf(v) > 0.05) return toHsl(v).h;
    }
    if (document.querySelector('.roles button[data-r]')) return null; // 有角色列但沒選
    var best = null;
    var bestChroma = 0.2;
    var list = document.querySelectorAll('button, [role="button"], a, div, span');
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.children.length > 2) continue;
      var t = (el.textContent || '').replace(/\s+/g, '');
      if (t.indexOf('我是') !== 0 || t.length > 8) continue;
      var c = colorOf(getComputedStyle(el));
      if (!c) continue;
      var ch = chromaOf(c);
      var pressed = el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true';
      if (pressed) ch += 1;
      if (ch > bestChroma) { bestChroma = ch; best = toHsl(c).h; }
    }
    return best;
  }

  function selectionKey() {
    var on = document.querySelector('.roles button.on');
    return on ? (on.getAttribute('data-r') || on.textContent || '1') : String(selHue);
  }

  function hueDiff(a, b) {
    var d = Math.abs(a - b) % 360;
    return d > 180 ? 360 - d : d;
  }

  function untuneElement(el) {
    if (el.hasAttribute('data-qj-bg')) {
      el.style.removeProperty('background-color');
      el.style.removeProperty('background-image');
      el.style.removeProperty('border-left-color');
      el.style.removeProperty('box-shadow');
      el.style.removeProperty('transform');
      BORDER_SIDES.forEach(function (side) { el.style.removeProperty('border-' + side + '-color'); });
      el.removeAttribute('data-qj-bg');
    }
    if (el.hasAttribute('data-qj-fg')) {
      el.style.removeProperty('color');
      el.removeAttribute('data-qj-fg');
    }
  }

  function isSelected(el, hue) {
    if (useMeClass) return el.classList.contains('me');
    return selHue !== null && hueDiff(hue.h, selHue) < 30;
  }

  function tuneElement(el) {
    if (el.closest('#qj-panel, #qj-update, #qj-offline-btn, #qj-top-btn, #qj-seek, #qj-toast')) return;
    var tag = el.tagName;
    if (tag === 'IMG' || tag === 'VIDEO' || tag === 'CANVAS' || tag === 'SVG' || tag === 'svg' || tag === 'SCRIPT' || tag === 'STYLE') return;
    var cs = getComputedStyle(el);
    var hue = speakerHue(cs, el);
    if (hue && !el.style.getPropertyValue('background-color')) {
      var sat = Math.max(hue.s, 0.55);
      // 畫面上：底色亮 22%（看得出色相的深色框），左色條亮 64%（明亮醒目），其他三邊亮 42%。
      el.style.setProperty('background-color', out(hue.h, sat, 0.22, 1), 'important');
      if (/gradient/.test(cs.backgroundImage || '')) el.style.setProperty('background-image', 'none', 'important');
      el.style.setProperty('border-left-color', out(hue.h, Math.max(hue.s, 0.7), 0.64, 1), 'important');
      BORDER_SIDES.forEach(function (side) {
        if ((parseFloat(cs['border' + side.charAt(0).toUpperCase() + side.slice(1) + 'Width']) || 0) > 0) {
          el.style.setProperty('border-' + side + '-color', out(hue.h, sat, 0.42, 1), 'important');
        }
      });
      el.setAttribute('data-qj-bg', 'box');
      // 選中角色的台詞框：凸起的立體卡片。
      if (isSelected(el, hue)) {
        el.style.setProperty('background-color', out(hue.h, Math.min(1, sat + 0.1), 0.28, 1), 'important');
        el.style.setProperty('box-shadow', [
          '0 10px 24px ' + out(hue.h, 0.7, 0.65, 0.55), // 同色系的柔光，讓框浮起來
          '0 3px 0 ' + out(hue.h, 0.7, 0.7, 0.6),       // 底下一圈亮邊（厚度感）
          'inset 0 2px 0 ' + light(0.3),                 // 上緣亮光
          'inset 0 -3px 0 ' + shade(0.4)                 // 下緣暗邊
        ].join(', '), 'important');
        el.style.setProperty('transform', 'translateY(-2px)', 'important');
        el.setAttribute('data-qj-bg', 'raised');
      }
    }
    // 用濾鏡翻成暗色時，灰色字（反轉後太暗）：調深一點，反轉後就變亮。手冊本來就是暗色時不動它的字色。
    if (!filteredNow) return;
    var fg = parseColor(cs.color);
    if (fg && !el.style.getPropertyValue('color')) {
      var f = toHsl(fg);
      var parent = el.parentElement ? getComputedStyle(el.parentElement).color : '';
      if (f.s < 0.18 && f.l > 0.42 && f.l < 0.75 && parent !== cs.color) {
        el.style.setProperty('color', hsl(f.h, f.s, 0.3, f.a), 'important');
        el.setAttribute('data-qj-fg', '1');
      }
    }
  }

  function tuneTree(root) {
    if (!root || root.nodeType !== 1) return;
    tuning = true;
    selHue = selectedRoleHue();
    useMeClass = !!document.querySelector('.card.me');
    try {
      var all = [root].concat(Array.prototype.slice.call(root.getElementsByTagName('*')));
      all.forEach(untuneElement);
      all.forEach(tuneElement);
    } finally {
      tuning = false;
    }
  }

  var lastSelKey = null;

  function startDarkTuning() {
    if (!document.body) return;
    // 每次切換都整頁重算（濾鏡開關會改變要寫的顏色）。
    tuneTree(document.body);
    lastSelKey = selectionKey();
    if (tuneObserver || !window.MutationObserver) return;
    var pending = new Set();
    tuneObserver = new MutationObserver(function (records) {
      if (tuning) return;
      records.forEach(function (r) {
        if (r.type === 'attributes') {
          if (r.attributeName === 'class') pending.add(r.target);
        } else {
          r.addedNodes.forEach(function (n) { if (n.nodeType === 1) pending.add(n); });
        }
      });
      if (!pending.size) return;
      clearTimeout(tuneTimer);
      tuneTimer = setTimeout(function () {
        var list = Array.from(pending);
        pending.clear();
        if (document.documentElement.getAttribute('data-qj-theme') !== 'dark') return;
        var key = selectionKey();
        if (key !== lastSelKey) { lastSelKey = key; list = [document.body]; }
        list.forEach(function (n) { if (n.isConnected) tuneTree(n); });
        tuneObserver.takeRecords();
      }, 30);
    });
    tuneObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
  }

  function stopDarkTuning() {
    if (tuneObserver) { tuneObserver.disconnect(); tuneObserver = null; }
    clearTimeout(tuneTimer);
    if (!document.body) return;
    Array.prototype.forEach.call(document.querySelectorAll('[data-qj-bg], [data-qj-fg]'), untuneElement);
  }

  function toggleTheme() {
    var next = currentTheme() === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    applyTheme();
  }

  if (window.matchMedia) {
    try {
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        if (!savedTheme()) applyTheme();
      });
    } catch (e) {}
  }

  // 在上方「⚙ 設定」按鈕前面放一個同樣樣式的切換按鈕。
  function injectThemeButton() {
    if (!isUnlocked() || !document.body || document.getElementById('qj-theme-btn')) return;
    var target = document.getElementById('bSet');
    if (!target) {
      var list = document.querySelectorAll('button, [role="button"], a');
      for (var i = 0; i < list.length; i++) {
        var el = list[i];
        if (el.closest('#qj-panel, #qj-seek, #qj-update')) continue;
        var t = (el.textContent || '').replace(/\s+/g, '');
        if (t.length <= 6 && (t.indexOf('設定') >= 0 || t.indexOf('收起') >= 0)) { target = el; break; }
      }
    }
    if (!target) return; // 找不到就只放在 ♪ 面板裡
    var b = document.createElement('button');
    b.type = 'button';
    b.id = 'qj-theme-btn';
    if (target.className && typeof target.className === 'string') b.className = target.className;
    b.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();
      toggleTheme();
    });
    target.parentNode.insertBefore(b, target);
    applyTheme();
  }

  // ---------------- 樣式 ----------------

  function injectStyles() {
    if (!document.head || document.getElementById('qj-pwa-style')) return;
    var st = document.createElement('style');
    st.id = 'qj-pwa-style';
    var F = 'html[data-qj-filter]';
    st.textContent = [
      '#qj-update{position:fixed;left:50%;transform:translateX(-50%);bottom:calc(16px + env(safe-area-inset-bottom));z-index:2147483646;display:flex;gap:10px;align-items:center;padding:10px 12px 10px 16px;border-radius:12px;background:#221c14;color:#ede3cf;border:1px solid #c9a45c;box-shadow:0 6px 24px rgba(0,0,0,.5);font:15px/1.3 "PingFang TC","Noto Sans TC",system-ui,sans-serif;white-space:nowrap}',
      '#qj-update button{border:0;border-radius:8px;padding:7px 12px;font:inherit;font-weight:650;background:#c9a45c;color:#1a1510}',
      '#qj-update button[data-a="later"]{background:transparent;color:#b8a789;padding:7px 6px}',
      '#qj-toast{position:fixed;left:50%;bottom:calc(84px + env(safe-area-inset-bottom));bottom:calc(max(var(--qj-pbar-h,0px),env(safe-area-inset-bottom,0px)) + 64px);transform:translate(-50%,8px);z-index:2147483646;padding:9px 16px;border-radius:999px;background:rgba(26,21,16,.92);color:#ede3cf;font:15px/1.3 "PingFang TC","Noto Sans TC",system-ui,sans-serif;pointer-events:none;opacity:0;transition:opacity .18s,transform .18s;white-space:nowrap}',
      '#qj-toast.qj-on{opacity:1;transform:translate(-50%,0)}',
      'html,body{overscroll-behavior:none}',
      '[data-qj-hscroll]{overscroll-behavior-x:contain}',
      '#qj-offline-btn{position:fixed;left:calc(10px + env(safe-area-inset-left));bottom:calc(10px + env(safe-area-inset-bottom));bottom:calc(max(var(--qj-pbar-h,0px),env(safe-area-inset-bottom,0px)) + 10px);z-index:2147483645;width:34px;height:34px;border-radius:50%;border:1px solid #5a4a32;background:rgba(26,21,16,.85);color:#c9a45c;font:16px/1 system-ui,sans-serif;opacity:.6;padding:0}',
      '#qj-offline-btn[data-off="1"]{color:#e3a39a;opacity:.9}',
      '#qj-panel{position:fixed;inset:auto 0 0 0;z-index:2147483647;max-width:440px;margin:0 auto;padding:18px 18px calc(18px + env(safe-area-inset-bottom));background:#1c1814;color:#ede3cf;border:1px solid #5a4a32;border-radius:16px 16px 0 0;box-shadow:0 -8px 30px rgba(0,0,0,.6);font:15px/1.5 "PingFang TC","Noto Sans TC",system-ui,sans-serif}',
      '#qj-panel h2{margin:0 0 8px;font-size:17px;font-weight:650;letter-spacing:.06em}',
      '#qj-panel p{margin:6px 0;color:#b8a789}',
      '#qj-panel .qj-bar{height:6px;border-radius:3px;background:#3a3228;overflow:hidden;margin:10px 0}',
      '#qj-panel .qj-bar i{display:block;height:100%;width:0;background:#c9a45c;transition:width .2s}',
      '#qj-panel .qj-row{display:flex;gap:8px;flex-wrap:wrap;margin-top:12px}',
      '#qj-panel button{flex:1 1 auto;border:0;border-radius:10px;padding:11px 12px;font:inherit;font-weight:650;background:#c9a45c;color:#1a1510}',
      '#qj-panel button.qj-sub{background:#2a231b;color:#ede3cf;border:1px solid #5a4a32}',
      '#qj-panel button:disabled{opacity:.5}',
      '#qj-seek{display:flex;align-items:center;gap:10px;box-sizing:border-box;font:600 14px/1 "PingFang TC","Noto Sans TC",system-ui,sans-serif;font-variant-numeric:tabular-nums;color:inherit;--qj-accent:#c9a45c}',
      '#qj-seek[hidden]{display:none}',
      '#qj-seek.qj-in-panel{width:100%;flex:1 0 100%;padding:8px 2px 4px}',
      '#qj-seek.qj-float{position:fixed;left:calc(52px + env(safe-area-inset-left));right:calc(10px + env(safe-area-inset-right));bottom:calc(10px + env(safe-area-inset-bottom));z-index:2147483644;padding:8px 12px;border-radius:12px;background:rgba(26,21,16,.92);color:#ede3cf;box-shadow:0 4px 16px rgba(0,0,0,.3)}',
      '#qj-seek .qj-t{min-width:3.2em;text-align:center;opacity:.8}',
      '#qj-seek input{flex:1;min-width:0;height:28px;margin:0;accent-color:var(--qj-accent);touch-action:none}',
      '#qj-seek input:disabled{opacity:.4}',
      // 濾鏡翻轉：整頁反轉亮度、保留色相；圖片、影片和小程序自己的面板再翻回來保持原色。
      F + '{filter:invert(1) hue-rotate(180deg)}',
      'html[data-qj-filter="from-light"]{background:#fff}',
      'html[data-qj-filter="from-dark"]{background:#14110e}',
      [' img', ' video', ' picture', ' canvas', ' iframe', ' #bgimg', ' #qj-update', ' #qj-toast', ' #qj-panel', ' #qj-offline-btn', ' #qj-top-btn'].map(function (s) { return F + s; }).join(',') + '{filter:invert(1) hue-rotate(180deg)}',
      F + ' picture img{filter:none}',
      // 原生暗色版：選中角色的台詞框往上浮、底下加陰影（不動頁面配色）。
      'html[data-qj-theme="dark"]:not([data-qj-filter]) .card.me{transform:translateY(-2px);filter:drop-shadow(0 6px 8px rgba(0,0,0,.6));position:relative;z-index:1}',
      'html[data-qj-theme="dark"] [data-qj-bg]{transition:box-shadow .2s ease,transform .2s ease}',
      '#qj-theme-btn{white-space:nowrap}',
      // 終幕「結局音頻」那一排
      '.qj-endcues{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin:8px 0 10px}',
      // 右下角：回最上面／回到剛剛的段落
      '#qj-top-btn{position:fixed;right:calc(10px + env(safe-area-inset-right));bottom:calc(10px + env(safe-area-inset-bottom));bottom:calc(max(var(--qj-pbar-h,0px),env(safe-area-inset-bottom,0px)) + 10px);z-index:2147483645;width:38px;height:38px;border-radius:50%;border:1px solid #c9a45c;background:rgba(26,21,16,.9);color:#e8c45e;font:700 19px/1 system-ui,sans-serif;padding:0;opacity:.85;box-shadow:0 3px 10px rgba(0,0,0,.45);transition:opacity .15s,background .15s,color .15s;-webkit-tap-highlight-color:transparent;touch-action:manipulation}',
      '#qj-top-btn[data-state="idle"]{opacity:.35}',
      '#qj-top-btn[data-state="back"]{background:#c9a45c;color:#1a1510;border-color:#f0d58a;opacity:1}',
      // 頁面底部留白跟著播放列的高度走：播放列多高，最下面就多留多少，再加上兩顆小圓鈕的位置。
      'html[data-qj-app] body{padding-bottom:222px;padding-bottom:calc(var(--qj-pbar-h,0px) + 72px + env(safe-area-inset-bottom,0px))}',
      'html #toast{bottom:calc(var(--qj-pbar-h,0px) + 64px)}',
      // 播放列精簡版面：歌名＋隱藏／關閉、進度條、五顆控制鈕排一列、狀態＋音量。
      'html #pbar.show{display:grid;grid-template-columns:minmax(0,1fr) auto auto;align-items:center;gap:6px 8px;padding-top:8px;padding-bottom:calc(8px + env(safe-area-inset-bottom,0px))}',
      'html #pbar .pr{display:contents}',
      'html #pbar .pl{grid-column:1;grid-row:1;min-width:0;text-align:left;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;white-space:normal;word-break:break-word;line-height:1.3;font-weight:600}',
      'html #pbar #bHide{grid-column:2;grid-row:1}',
      'html #pbar #bClose{grid-column:3;grid-row:1}',
      'html #pbar #qj-seek.qj-in-panel{grid-column:1/-1;grid-row:2;width:auto;padding:0 2px}',
      'html #pbar .pc{grid-column:1/-1;grid-row:3;display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1.15fr) minmax(0,1.6fr) minmax(0,1fr);gap:6px}',
      'html #pbar .pc button{width:100%;min-width:0;box-sizing:border-box;min-height:38px;padding:3px 2px;gap:2px;font-size:12px;font-size:clamp(11px,3.2vw,13px);line-height:1.25;white-space:normal;word-break:keep-all;text-align:center}',
      'html #pbar #pst{grid-column:1;grid-row:4;min-width:0;font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;opacity:.85}',
      'html #pbar #vol{grid-column:2/-1;grid-row:4;width:128px;max-width:40vw;justify-self:end;margin:0}',
      // 按「▼ 隱藏」之後只剩一列：歌名、狀態、展開。
      'html #pbar.mini #qj-seek{display:none}',
      'html #pbar.mini #pst{grid-column:2;grid-row:1;max-width:9em}',
      'html #pbar.mini #bHide{grid-column:3;grid-row:1}'
    ].join('\n');
    document.head.appendChild(st);
  }

  // ---------------- 離線面板 ----------------

  function injectOfflineButton() {
    if (!document.body || document.getElementById('qj-offline-btn')) return;
    var b = document.createElement('button');
    b.id = 'qj-offline-btn';
    b.type = 'button';
    b.title = '離線與音樂';
    b.setAttribute('aria-label', '離線與音樂');
    b.textContent = '♪';
    b.addEventListener('click', togglePanel);
    document.body.appendChild(b);
    refreshPanel();
  }

  var downloading = false;

  function togglePanel() {
    var p = document.getElementById('qj-panel');
    if (p) { p.remove(); return; }
    p = document.createElement('div');
    p.id = 'qj-panel';
    p.innerHTML = '<h2>離線與音樂</h2>' +
      '<p data-k="net"></p><p data-k="count">計算中…</p>' +
      '<div class="qj-bar"><i></i></div>' +
      '<p data-k="img"></p>' +
      '<p data-k="tip"></p>' +
      '<div class="qj-row">' +
      '<button type="button" data-a="all">下載全部音樂</button>' +
      '<button type="button" class="qj-sub" data-a="theme">切換明亮 / 暗色</button>' +
      '<button type="button" class="qj-sub" data-a="clear">清除已存音樂</button>' +
      '<button type="button" class="qj-sub" data-a="close">關閉</button></div>';
    p.addEventListener('click', function (e) {
      var a = e.target && e.target.getAttribute('data-a');
      if (a === 'close') p.remove();
      if (a === 'all') downloadAll();
      if (a === 'clear') clearAudio();
      if (a === 'theme') toggleTheme();
    });
    document.body.appendChild(p);
    refreshPanel();
  }

  function isIOS() {
    return /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  }

  function isStandalone() {
    return (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
  }

  function mb(n) { return (n / 1048576).toFixed(n > 104857600 ? 0 : 1) + ' MB'; }

  // 手冊用到的音樂；找不到連結時改用整個資料夾的清單。
  var wantedCache = null;
  function wantedAudio() {
    if (wantedCache) return wantedCache;
    wantedCache = loadManifest().then(function (map) {
      var found = Array.from(collectAudio(document.documentElement, true));
      var list = map.size ? found.filter(function (u) { return map.has(u); }) : found;
      var fromFolder = false;
      if (list.length === 0 && map.size) { list = Array.from(map.keys()); fromFolder = true; }
      var total = list.reduce(function (s, u) { return s + (map.get(u) || 0); }, 0);
      return { list: list, total: total, map: map, fromFolder: fromFolder };
    });
    return wantedCache;
  }

  function refreshPanel() {
    var btn = document.getElementById('qj-offline-btn');
    if (btn) btn.setAttribute('data-off', navigator.onLine ? '0' : '1');
    var p = document.getElementById('qj-panel');
    if (!p) return;
    p.querySelector('[data-k="net"]').textContent = navigator.onLine ? '目前有網路。' : '目前離線：只能播放已存在裝置上的音樂。';
    var tip = '';
    if (isIOS() && !isStandalone()) tip = 'iPhone / iPad：先用 Safari 的「分享 → 加入主畫面」，再從主畫面打開下載，背景播放和保存都比較穩定。';
    p.querySelector('[data-k="tip"]').textContent = tip;
    var imgs = Array.from(collectImages());
    cacheOpen(RUNTIME_CACHE).then(function (c) { return c.keys(); }).catch(function () { return []; }).then(function (keys) {
      var have = new Set(keys.map(function (r) { return normalize(r.url); }));
      var n = imgs.filter(function (u) { return have.has(u); }).length;
      var el = p.querySelector('[data-k="img"]');
      if (el) el.textContent = imgs.length ? '素材圖片 ' + imgs.length + ' 張，已存 ' + n + ' 張（「下載全部」會一起存）。' : '';
    });
    wantedAudio().then(function (w) {
      return cacheOpen().then(function (c) { return c.keys(); }).catch(function () { return []; }).then(function (keys) {
        var have = new Set(keys.map(function (r) { return normalize(r.url); }));
        var done = w.list.filter(function (u) { return have.has(u); });
        var doneBytes = done.reduce(function (s, u) { return s + (w.map.get(u) || 0); }, 0);
        var head = w.fromFolder ? '找不到手冊內的音樂連結，改用「音樂」資料夾全部 ' : '這本手冊用到 ';
        var line = head + w.list.length + ' 首' + (w.total ? '（約 ' + mb(w.total) + '）' : '') +
          '，已存在裝置上 ' + done.length + ' 首' + (doneBytes ? '（' + mb(doneBytes) + '）' : '') + '。';
        p.querySelector('[data-k="count"]').textContent = line;
        p.querySelector('.qj-bar i').style.width = (w.list.length ? Math.round(done.length / w.list.length * 100) : 0) + '%';
        var all = p.querySelector('[data-a="all"]');
        all.disabled = downloading || !navigator.onLine || done.length === w.list.length;
        all.textContent = downloading ? '下載中…' : (done.length === w.list.length && w.list.length ? '已全部下載' : '下載全部音樂');
        if (navigator.storage && navigator.storage.estimate) {
          navigator.storage.estimate().then(function (e) {
            if (!e || !e.quota) return;
            var free = e.quota - (e.usage || 0);
            var el = p.querySelector('[data-k="count"]');
            if (el && el.textContent.indexOf('可用空間') < 0) el.textContent += ' 這個 App 還可用的空間約 ' + mb(free) + '。';
          });
        }
      });
    });
  }

  function downloadAll() {
    if (downloading) return;
    downloading = true;
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(function () {});
    refreshPanel();
    wantedAudio().then(function (w) {
      var failed = 0;
      var full = false;
      var i = 0;
      function step() {
        if (i >= w.list.length || full) return Promise.resolve();
        var u = w.list[i++];
        return cacheAudio(u).catch(function (e) {
          failed++;
          if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e)))) full = true;
        }).then(function () { refreshPanel(); return step(); });
      }
      var imgs = Array.from(collectImages());
      var k = 0;
      function imgStep() {
        if (k >= imgs.length || full) return Promise.resolve();
        var u = imgs[k++];
        return cacheImage(u).catch(function (e) {
          failed++;
          if (e && (e.name === 'QuotaExceededError' || /quota/i.test(String(e)))) full = true;
        }).then(imgStep);
      }
      return Promise.all([step(), step()]).then(imgStep).then(function () {
        downloading = false;
        refreshPanel();
        var p = document.getElementById('qj-panel');
        if (!p) return;
        var t = p.querySelector('[data-k="tip"]');
        if (full) t.textContent = '裝置空間不夠，沒能全部存下。可以先清除再只存需要的幾幕，或空出空間後再試。';
        else if (failed) t.textContent = failed + ' 個檔案沒下載成功，可以等網路穩定後再按一次。';
        else t.textContent = '全部存好了，沒有網路也能播放。';
      });
    });
  }

  function clearAudio() {
    if (!confirm('要刪除已存在這台裝置上的音樂嗎？之後播放會重新從網路下載。')) return;
    if ('caches' in window) caches.delete(AUDIO_CACHE).then(refreshPanel);
  }
})();

/* ---- 道具亮燈外掛（2026-12-14）：劇本寫了誰負責的道具，選那個角色就亮；補上清單漏掉的道具。 ---- */
(function () {
  'use strict';
  var PROPOWN = /* PROPOWN:BEGIN */true/* PROPOWN:END */;
  // 各劇本的道具補充（網站.json「道具補充」）：{"act1": {"負責": {"字串": "角色"}, "加": ["道具（角色）"]}}
  var PROPADD = /* PROPADD:BEGIN */{"act1": {"負責": {"香爐": "皇甫炎"}, "加": ["簪花（無憂）", "補藥（無憂）", "水果或小吃（皇甫炎）", "大氅（卓惟言）", "刀（卓惟言）", "裝無尾花的香囊（無憂）", "三枚銅錢手鏈（無憂）"]}, "act2": {"負責": {"15張小線索卡": "卓惟言＋無憂"}, "加": ["劍（卓惟言）", "羽林司腰牌（卓惟言）"]}, "act3": {"負責": {"2張庚帖": "卓惟言", "6張畫像": "皇甫炎", "凌少禹畫像": "皇甫炎", "6個錦囊": "無憂", "6張空白小卡": "無憂"}, "加": ["筆（無憂）", "白玉簪等簪子（無憂）", "髮飾（無憂）", "玉哨（無憂）", "兩顆黑芝麻湯圓（皇甫炎）", "蒙眼布（皇甫炎）", "司瑤本內夾的麥小萌信"]}, "act4": {"加": ["回信後的祈願錦囊（無憂）", "凌少禹心建人選話術（皇甫炎）"]}, "act5": {"負責": {"赤華清夜開場話術": "皇甫炎", "赤華審問小劇場": "皇甫炎", "清夜審問小劇場": "皇甫炎", "景澄告白話術": "皇甫炎", "赤華錦囊": "皇甫炎", "清夜錦囊": "皇甫炎"}, "加": ["蘇婉清自盡用髮簪（無憂）"]}, "act6": {"負責": {"8個酒杯": "卓惟言＋皇甫炎"}, "加": ["酒（卓惟言）", "兄長最後一封家書（皇甫炎）", "鏡子＋遮布（皇甫炎）", "第二封信（皇甫炎）", "上酒用黑袍（皇甫炎）", "步婉凝的眼罩", "皇帝賜的藥"]}, "act7": {"負責": {"8張系統大卡": "皇甫炎", "涼州軍卷軸": "無憂", "凌少禹話術": "無憂"}, "加": ["黑袍（無憂）", "眼罩（皇甫炎）", "刀（卓惟言）", "手槍（皇甫炎）", "面具＋黑袍（皇甫炎）"]}, "act8": {"負責": {"永昌城新城地圖": "皇甫炎", "凌少禹談判大卡": "卓惟言", "步婉凝談判大卡": "卓惟言", "景澄談判大卡": "無憂"}, "加": ["空白紙張＋版夾（皇甫炎）", "斷掉的白玉簪（無憂）", "黑袍（無憂）", "牧兒用劍（皇甫炎）", "永昌城執筆道具（無憂＋皇甫炎）"]}, "act9": {"負責": {"赤華登基小劇場": "無憂", "清夜登基小劇場": "無憂", "清夜輸出大卡": "無憂", "皇甫炎真實資訊": "卓惟言", "玉璽": "皇甫炎"}, "加": ["芝麻湯圓（皇甫炎）", "手槍（皇甫炎）", "面具＋臉上「囚」字（皇甫炎）", "仙女棒（卓惟言）", "黑袍（卓惟言）", "回現代結局（卓惟言）", "尋人傳單（皇甫炎）", "DLC換裝衣服（皇甫炎）"]}, "act10": {"負責": {"頭紗": "卓惟言", "西裝": "無憂", "步婉凝小劇場": "皇甫炎"}, "加": ["日式立柱（卓惟言）", "無憂結局掛布（皇甫炎＋卓惟言）", "楚雲錚的簪子（卓惟言）", "紅蓋頭（卓惟言）", "花瓣", "結局大卡（皇甫炎）", "黑袍（皇甫炎）", "司瑤輸出大卡", "儺戲面具（無憂）", "木犀花（卓惟言）", "簽名紙筆（皇甫炎）"]}}/* PROPADD:END */;
  var PREP_VERB = '(?:準備|負責|提供|保管|攜帶|帶上|帶來|帶入|帶|拿出|拿|發放|發給|發|給出|交給|收回|佈置|布置|擺放|放置|擺|放|操作|控制|持有|手持|出示)';
  var propHooked = false;

  function roleNames() {
    var out = [];
    Array.prototype.forEach.call(document.querySelectorAll('.roles button[data-r]'), function (b) {
      var r = (b.getAttribute('data-r') || '').trim();
      if (r && out.indexOf(r) < 0) out.push(r);
    });
    return out;
  }
  function roleColor(name) {
    var cards = document.querySelectorAll('.card[data-r]');
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].getAttribute('data-r') !== name) continue;
      var c = cards[i].style.getPropertyValue('--c');
      if (c) return { c: c.trim(), ct: (cards[i].style.getPropertyValue('--ct') || '').trim() };
    }
    return null;
  }
  function escRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function propOwners(text, roles) {
    var t = (text || '').replace(/\s+/g, '');
    var hit = [];
    roles.forEach(function (r) {
      var R = escRe(r);
      var res = [
        new RegExp('[（(【\\[]' + '[^）)】\\]]{0,6}' + R + '[^）)】\\]]{0,8}[）)】\\]]'),   // （梵音準備）（梵音）【梵音】
        new RegExp('(?:由|請|給|交由|讓)' + R),                                               // 由梵音…
        new RegExp(R + '(?:[、,，和與及&＆／/]' + '[^\\s，,。；;：:]{1,6}){0,3}(?:自己|親自|本人|先|提前|會|要|來|去)?' + PREP_VERB),   // 梵音準備／梵音、蘭辭負責／奧丁自己拿著
        new RegExp(PREP_VERB + '(?:人|者|角色)?[：:]\\s*[^；;。]*' + R),                      // 準備：梵音
        new RegExp('^' + R + '[：:]')                                                         // 梵音：xxx
      ];
      if (res.some(function (re) { return re.test(t); })) hit.push(r);
    });
    return hit;
  }
  function propRoots() {
    var out = [];
    Array.prototype.forEach.call(document.querySelectorAll('ul.items, ul.props-list:not(.rooms-list)'), function (ul) {
      var h = ul.previousElementSibling;
      var isProp = ul.closest('.sum-props, #p_props') ||
        (h && /^H[2-4]$/.test(h.tagName) && /道具/.test(h.textContent || '')) ||
        (ul.parentElement && ul.parentElement.classList.contains('rm') && /道具/.test(ul.parentElement.textContent || ''));
      if (isProp) out.push(ul);
    });
    return out;
  }
  function propListIn(pane) {
    var ul = pane.querySelector('.sum-props ul.items, .sum-props ul.props-list:not(.rooms-list)');
    if (ul) return ul;
    var hs = pane.querySelectorAll('h2,h3,h4');
    for (var i = 0; i < hs.length; i++) {
      if (hs[i].textContent.indexOf('道具') < 0) continue;
      var n = hs[i].nextElementSibling;
      if (n && n.tagName === 'UL' && (n.classList.contains('items') || n.classList.contains('props-list'))) return n;
      ul = document.createElement('ul');
      ul.className = 'items';
      if (n && n.classList && n.classList.contains('mu') && /沒有明寫/.test(n.textContent)) n.parentNode.replaceChild(ul, n);
      else hs[i].parentNode.insertBefore(ul, hs[i].nextSibling);
      return ul;
    }
    return null;
  }
  function applyPropAdd() {
    if (!PROPADD) return;
    Object.keys(PROPADD).forEach(function (key) {
      var cfg = PROPADD[key] || {};
      var pane = document.getElementById('p_' + key);
      if (!pane || pane.hasAttribute('data-lm-propadd')) return;
      pane.setAttribute('data-lm-propadd', '');
      var ul = propListIn(pane);
      if (!ul) return;
      var who = cfg['負責'] || {};
      Object.keys(who).forEach(function (needle) {
        Array.prototype.forEach.call(ul.querySelectorAll('li'), function (li) {
          if (li.classList.contains('g') || li.hasAttribute('data-r') || li.querySelector('.lm-prop-who')) return;
          if (li.textContent.indexOf(needle) < 0) return;
          var sp = document.createElement('span');
          sp.className = 'lm-prop-who';
          sp.textContent = '（' + who[needle] + '）';
          li.appendChild(sp);
        });
      });
      var add = cfg['加'] || [];
      if (!add.length) return;
      var g = document.createElement('li');
      g.className = 'g lm-prop-add';
      g.textContent = '劇本內文補充';
      ul.appendChild(g);
      add.forEach(function (t) {
        var li = document.createElement('li');
        li.className = 'lm-prop-add';
        li.textContent = t;
        ul.appendChild(li);
      });
    });
  }
  function markPropOwners() {
    applyPropAdd();
    if (!PROPOWN) return;
    var roles = roleNames();
    if (!roles.length) return;
    propRoots().forEach(function (ul) {
      var groupOwners = [];
      Array.prototype.forEach.call(ul.children, function (li) {
        if (li.tagName !== 'LI') return;
        if (li.classList.contains('g')) {
          groupOwners = propOwners(li.textContent, roles);
          return;
        }
        if (li.hasAttribute('data-r') && !li.hasAttribute('data-lm-prop')) return; // 頁面自己標的
        var sum = li.querySelector('summary');
        var own = propOwners(sum ? sum.textContent : li.textContent, roles);
        if (!own.length) own = groupOwners;
        if (!own.length) return;
        li.setAttribute('data-r', own.join('＋'));
        li.setAttribute('data-lm-prop', '');
        li.classList.add('lm-prop-own');
        var col = roleColor(own[0]);
        if (col) { li.style.setProperty('--c', col.c); if (col.ct) li.style.setProperty('--ct', col.ct); }
      });
    });
    applyPropMe();
    if (propHooked) return;
    propHooked = true;
    document.addEventListener('click', function (e) {
      var b = e.target && e.target.closest && e.target.closest('.roles button');
      if (b) setTimeout(applyPropMe, 0);
    });
  }
  function applyPropMe() {
    var on = document.querySelector('.roles button.on');
    var me = on ? on.getAttribute('data-r') || '' : '';
    Array.prototype.forEach.call(document.querySelectorAll('li[data-lm-prop]'), function (li) {
      var parts = (li.getAttribute('data-r') || '').split(/[＋+]/).filter(Boolean);
      var mine = !!me && parts.indexOf(me) >= 0;
      li.classList.toggle('me', mine);
      li.classList.toggle('dim', !!me && !mine);
      if (mine) {
        var col = roleColor(me);
        if (col) { li.style.setProperty('--c', col.c); if (col.ct) li.style.setProperty('--ct', col.ct); }
      }
    });
  }
  function injectPropStyles() {
    if (document.getElementById('lm-prop-style')) return;
    var st = document.createElement('style');
    st.id = 'lm-prop-style';
    st.textContent = [
    '.lm-prop-who{font-weight:600;white-space:nowrap}',
    'li.lm-prop-own{list-style:none;margin:0 0 6px;padding:6px 10px;border:1px solid var(--bb,#EBD3DB);border-left:5px solid var(--c);border-radius:6px;background:var(--ct,transparent);transition:background .15s,border-color .15s,opacity .15s}',
    'li.lm-prop-own.me{background:linear-gradient(180deg,color-mix(in srgb,var(--c) 20%,#fff) 0%,color-mix(in srgb,var(--c) 42%,#fff) 100%);border:2px solid var(--c);border-left-width:6px;padding:5px 9px;font-weight:700;color:#2A1B21;opacity:1;transform:translateY(-2px);box-shadow:inset 0 1px 0 rgba(255,255,255,.85),0 3px 0 color-mix(in srgb,var(--c) 62%,#5a3a46),0 8px 16px rgba(80,40,55,.22)}',
    'li.lm-prop-own.dim{opacity:.55}'
    ].join('\n');
    (document.head || document.documentElement).appendChild(st);
  }

  var tries = 0;
  function tick() {
    if (document.querySelector('.roles button[data-r]') && document.querySelector('section.pane')) {
      injectPropStyles();
      markPropOwners();
      return;
    }
    if (++tries < 600) setTimeout(tick, 500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', tick); else tick();
  window.addEventListener('pageshow', function () { tries = 0; tick(); });
})();
