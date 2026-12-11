#!/usr/bin/env python3
"""請君入甕手冊：把「未加密的手冊頁」加密成網站用的 index.html（密碼門頁）。

用法（在自己的 Mac 上）：
    python3 加密打包.py                  # 自動找同資料夾裡的 index_未加密*.html
    python3 加密打包.py 某個手冊.html     # 指定要加密的檔案

會請你輸入網站密碼（打字時畫面不會顯示）。也可以先設環境變數 HANDBOOK_SITE_PASSWORD。
密碼不會印出來、不會寫進任何檔案。

先用你輸入的密碼去解開「目前網站上」的手冊，解得開才繼續，避免打錯字把網站鎖成新密碼。
輸出：同資料夾裡的 網站/index.html 和 網站/version.json（直接取代 GitHub 上的同名檔）。
密碼門的樣子和目前網站一樣，<head> 裡已經接好 pwa.js（安裝、離線、背景播放等功能）。

需要 Python 的 cryptography 套件（之前的 encrypt_page.py 也用它）；沒有的話先跑：
    python3 -m pip install --user cryptography
"""
from __future__ import annotations

import argparse
import base64
import getpass
import hashlib
import json
import os
import re
import secrets
import sys
import time
import urllib.request
from pathlib import Path

ITERATIONS = 200000
LIVE_URL = "https://phoenix20836-prog.github.io/qjrw-handbook/index.html"

GATE_TEMPLATE = r"""<!DOCTYPE html>
<html lang="zh-Hant">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="robots" content="noindex, nofollow, noarchive">
<meta name="referrer" content="no-referrer">
<meta name="theme-color" content="#120f0c">
<meta http-equiv="Cache-Control" content="no-cache">
<meta name="gate-build" content="__BUILD__">
<title>請君入甕</title>
<link rel="manifest" href="manifest.webmanifest">
<link rel="apple-touch-icon" href="icons/apple-touch-icon.png">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="請君入甕">
<script src="pwa.js"></script>
<style>
  :root {
    --bg: #120f0c;
    --card: #1c1814;
    --ink: #f3ead9;
    --muted: #b8a789;
    --line: #3a3228;
    --gold: #d7b07a;
    --gold-ink: #1a140e;
    --err: #e3a39a;
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    min-height: 100%;
    background: var(--bg);
    color: var(--ink);
    font-family: "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", system-ui, sans-serif;
  }
  body {
    min-height: 100dvh;
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 32px 20px;
  }
  main { width: 100%; max-width: 360px; }
  h1 {
    margin: 0 0 8px;
    font-size: 1.7rem;
    font-weight: 650;
    letter-spacing: 0.14em;
    text-align: center;
  }
  .hint {
    margin: 0 0 28px;
    text-align: center;
    color: var(--muted);
    font-size: 0.95rem;
  }
  form { display: grid; gap: 12px; }
  input[type="password"] {
    width: 100%;
    padding: 14px 14px;
    font-size: 16px;
    border: 1px solid var(--line);
    border-radius: 10px;
    background: #14110e;
    color: var(--ink);
    outline: none;
  }
  input[type="password"]:focus { border-color: var(--gold); }
  button {
    width: 100%;
    padding: 14px;
    font-size: 16px;
    font-weight: 650;
    letter-spacing: 0.08em;
    border: 0;
    border-radius: 10px;
    background: var(--gold);
    color: var(--gold-ink);
  }
  button:active { transform: scale(0.99); }
  #err {
    margin: 14px 0 0;
    text-align: center;
    color: var(--err);
    font-size: 0.95rem;
    min-height: 1.3em;
  }
  #err[hidden] { display: none; }
</style>
</head>
<body>
  <main>
    <h1>請君入甕</h1>
    <p class="hint">請輸入密碼後進入手冊</p>
    <form id="gate" autocomplete="on">
      <input id="pw" type="password" name="password" autocomplete="current-password" required autofocus>
      <button type="submit">進入</button>
    </form>
    <p id="err" hidden>密碼錯誤</p>
  </main>
  <script type="application/json" id="payload">__PAYLOAD__</script>
  <script>
  (function () {
    var STORAGE_KEY = "qjrw-handbook.pass";
    var err = document.getElementById("err");
    var input = document.getElementById("pw");
    var payload = JSON.parse(document.getElementById("payload").textContent);

    // 防舊快取：GitHub Pages 會讓瀏覽器快取 index.html 約 10 分鐘。
    // 這裡用不快取的小檔 version.json 比對建置編號，較新就換成帶參數的新網址重載一次
    //（sessionStorage 防止無限重載；不動密碼的 sessionStorage 鍵）。
    try {
      var BUILD = (document.querySelector('meta[name="gate-build"]') || {}).content || "";
      fetch("version.json?t=" + Date.now(), { cache: "no-store" })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (v) {
          if (!v || !v.build || !BUILD || String(v.build) <= BUILD) return;
          var k = "qjrw-gate-reloaded";
          if (sessionStorage.getItem(k) === String(v.build)) return;
          sessionStorage.setItem(k, String(v.build));
          location.replace(location.pathname + "?_v=" + encodeURIComponent(v.build) + location.hash);
        })
        .catch(function () {});
    } catch (e) {}

    function b64(s) {
      var bin = atob(s);
      var out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }

    function showError() {
      err.hidden = false;
      input.value = "";
      input.focus();
    }

    async function deriveKey(password) {
      var base = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(password),
        "PBKDF2",
        false,
        ["deriveKey"]
      );
      return crypto.subtle.deriveKey(
        {
          name: "PBKDF2",
          salt: b64(payload.salt),
          iterations: payload.iterations,
          hash: "SHA-256"
        },
        base,
        { name: "AES-GCM", length: 256 },
        false,
        ["decrypt"]
      );
    }

    async function unlock(password, quiet) {
      try {
        var key = await deriveKey(password);
        var plain = await crypto.subtle.decrypt(
          { name: "AES-GCM", iv: b64(payload.iv) },
          key,
          b64(payload.data)
        );
        var html = new TextDecoder("utf-8", { fatal: true }).decode(plain);
        try { sessionStorage.setItem(STORAGE_KEY, password); } catch (e) {}
        document.open();
        document.write(html);
        document.close();
      } catch (e) {
        if (!quiet) showError();
        try { sessionStorage.removeItem(STORAGE_KEY); } catch (e2) {}
      }
    }

    document.getElementById("gate").addEventListener("submit", function (ev) {
      ev.preventDefault();
      err.hidden = true;
      unlock(input.value, false);
    });

    try {
      var saved = sessionStorage.getItem(STORAGE_KEY);
      if (saved) unlock(saved, true);
    } catch (e) {}
  })();
  </script>
</body>
</html>
"""


def _b64e(b: bytes) -> str:
    return base64.b64encode(b).decode("ascii")


def _key(password: str, salt: bytes, iterations: int) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations, dklen=32)


def check_password(password: str, gate_html: str) -> bool:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    m = re.search(r'<script type="application/json" id="payload">([^<]*)</script>', gate_html)
    if not m:
        raise SystemExit("讀不到目前網站的加密內容，無法檢查密碼。")
    p = json.loads(m.group(1))
    key = _key(password, base64.b64decode(p["salt"]), int(p.get("iterations") or ITERATIONS))
    try:
        AESGCM(key).decrypt(base64.b64decode(p["iv"]), base64.b64decode(p["data"]), None)
        return True
    except Exception:
        return False


def encrypt(plaintext: bytes, password: str) -> dict:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    salt = secrets.token_bytes(16)
    iv = secrets.token_bytes(12)
    data = AESGCM(_key(password, salt, ITERATIONS)).encrypt(iv, plaintext, None)
    return {"v": 1, "kdf": "PBKDF2-SHA256", "cipher": "AES-GCM", "iterations": ITERATIONS,
            "salt": _b64e(salt), "iv": _b64e(iv), "data": _b64e(data)}


def main() -> int:
    ap = argparse.ArgumentParser(description="加密請君入甕手冊")
    ap.add_argument("input", nargs="?", help="未加密的手冊 html（預設：同資料夾的 index_未加密*.html）")
    ap.add_argument("--out", help="輸出資料夾（預設：輸入檔旁邊的 網站/）")
    ap.add_argument("--check-against", help="用這個密碼門檔檢查密碼（預設：目前網站）")
    args = ap.parse_args()

    try:
        import cryptography  # noqa: F401
    except ImportError:
        print("缺少 cryptography 套件，請先跑：python3 -m pip install --user cryptography", file=sys.stderr)
        return 1

    here = Path(__file__).resolve().parent
    if args.input:
        src = Path(args.input).expanduser().resolve()
    else:
        cands = sorted(here.glob("index_未加密*.html"))
        if not cands:
            print("找不到要加密的檔案（同資料夾裡的 index_未加密*.html）。", file=sys.stderr)
            return 1
        src = cands[-1]
    plain = src.read_bytes()
    text = plain.decode("utf-8")
    if 'id="p_act10"' not in text or "<title>請君入甕</title>" not in text:
        print(f"{src.name} 看起來不是請君入甕的手冊頁，停止。", file=sys.stderr)
        return 1

    password = os.environ.get("HANDBOOK_SITE_PASSWORD") or getpass.getpass("請輸入網站密碼（畫面不會顯示）：")
    if not password:
        print("沒有輸入密碼。", file=sys.stderr)
        return 1

    if args.check_against:
        gate = Path(args.check_against).read_text(encoding="utf-8")
    else:
        try:
            req = urllib.request.Request(LIVE_URL + "?t=" + str(int(time.time())), headers={"Cache-Control": "no-cache"})
            gate = urllib.request.urlopen(req, timeout=30).read().decode("utf-8")
        except Exception as e:
            print(f"連不到目前網站（{e}），改成請你再輸入一次密碼確認。", file=sys.stderr)
            again = os.environ.get("HANDBOOK_SITE_PASSWORD") or getpass.getpass("再輸入一次密碼：")
            if again != password:
                print("兩次密碼不一樣，停止。", file=sys.stderr)
                return 1
            gate = None
    if gate is not None and not check_password(password, gate):
        print("這個密碼解不開目前網站，可能打錯了。沒有產生任何檔案。", file=sys.stderr)
        return 1

    build = time.strftime("%Y%m%d%H%M%S")
    payload = json.dumps(encrypt(plain, password), separators=(",", ":"))
    html = GATE_TEMPLATE.replace("__BUILD__", build).replace("__PAYLOAD__", payload)
    mver = re.search(r'name="handbook-version" content="([^"]+)"', text)
    out = Path(args.out).expanduser().resolve() if args.out else src.parent / "網站"
    out.mkdir(parents=True, exist_ok=True)
    (out / "index.html").write_text(html, encoding="utf-8")
    (out / "version.json").write_text(
        json.dumps({"build": build, "ver": mver.group(1) if mver else ""}, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"完成：{out / 'index.html'}（{len(html)} bytes）和 version.json，密碼正確。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
