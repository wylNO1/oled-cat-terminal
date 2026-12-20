(() => {
  "use strict";

  const canvas = document.getElementById("stage");
  const ctx = canvas.getContext("2d", { alpha: false });
  const hud = document.getElementById("hud");
  const hintEl = document.getElementById("hint");
  const btnPick = document.getElementById("btnPick");
  const btnPlay = document.getElementById("btnPlay");
  const btnLrc = document.getElementById("btnLrc");
  const btnTalk = document.getElementById("btnTalk");
  const musicFile = document.getElementById("musicFile");
  const lrcFile = document.getElementById("lrcFile");
  const audio = document.getElementById("audio");

  const PIX_W = 138;
  const PIX_H = 220;
  const pix = document.createElement("canvas");
  pix.width = PIX_W;
  pix.height = PIX_H;
  const pctx = pix.getContext("2d", { alpha: false });
  pctx.imageSmoothingEnabled = false;

  const STORE_WEATHER = "oledcat.weather";
  const STORE_SCREEN = "oledcat.screenOn";
  const HOUR_MS = 60 * 60 * 1000;

  const params = new URLSearchParams(location.search);
  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
  const q = (k) => params.get(k) || hashParams.get(k);

  const state = {
    mode: "standby",
    page: 0,
    pageX: 0,
    night: false,
    forceNight: false,
    weather: { kind: "clear", temp: 18, label: "晚风正好", source: "default" },
    squint: 0,
    hearts: [],
    blink: 0,
    nextBlink: 4.2,
    pull: 0,
    hint: "",
    hintUntil: 0,
    listening: false,
    speaking: false,
    wasPlaying: false,
    musicName: "",
    lyrics: [],
    spectrum: new Float32Array(36),
    screenOnMs: Number(localStorage.getItem(STORE_SCREEN) || 0),
    lastTick: performance.now(),
    water: false,
    bursts: [],
    nextFirework: 5,
    stars: [],
    rain: [],
    snow: [],
    longFired: false,
  };

  let W = 0, H = 0, dpr = 1;
  let analyser = null, audioCtx = null, freq = null, sourceNode = null;
  let rec = null;
  let dragging = false, dragStartX = 0, dragStartY = 0, dragDX = 0, dragDY = 0;
  let pointerDownAt = 0, petting = false, lastPetX = 0, lastPetY = 0, petDist = 0;
  let longTimer = 0;

  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition || null;

  function nowHour() {
    const forced = q("hour");
    if (forced != null && forced !== "") return Number(forced);
    return new Date().getHours();
  }

  function isNightHour() {
    const h = nowHour();
    return h >= 19 || h < 5;
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function rand(a, b) { return a + Math.random() * (b - a); }
  function safe(name) {
    return parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name)) || 0;
  }

  function setHint(text, ms) {
    state.hint = text || "";
    state.hintUntil = text ? performance.now() + (ms || 2800) : 0;
    hintEl.textContent = state.hint;
  }

  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    W = Math.max(1, window.innerWidth);
    H = Math.max(1, window.innerHeight);
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    canvas.style.width = W + "px";
    canvas.style.height = H + "px";
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function weatherFromCode(code) {
    if (code === 0) return { kind: "clear", label: "晴朗" };
    if (code <= 3) return { kind: "cloud", label: "多云" };
    if (code === 45 || code === 48) return { kind: "fog", label: "薄雾" };
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82) || code >= 95) {
      return { kind: "rain", label: "下雨" };
    }
    if ((code >= 71 && code <= 77) || code === 85 || code === 86) {
      return { kind: "snow", label: "下雪" };
    }
    return { kind: "cloud", label: "阴天" };
  }

  function applyWeather(w) {
    state.weather = w;
    seedWeatherParticles();
  }

  function seedWeatherParticles() {
    state.rain = [];
    state.snow = [];
    const kind = state.weather.kind;
    if (kind === "rain") {
      for (let i = 0; i < 48; i++) {
        state.rain.push({ x: rand(0, PIX_W), y: rand(0, PIX_H), v: rand(1.8, 3.1), l: rand(4, 7) });
      }
    } else if (kind === "snow") {
      for (let i = 0; i < 40; i++) {
        state.snow.push({ x: rand(0, PIX_W), y: rand(0, PIX_H), v: rand(0.16, 0.4), s: Math.random() < 0.35 ? 2 : 1, p: rand(0, 6) });
      }
    }
  }

  function loadCachedWeather() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORE_WEATHER) || "null");
      if (raw && raw.kind) {
        applyWeather({ kind: raw.kind, temp: raw.temp, label: raw.label || "上次天气", source: "cache" });
        return true;
      }
    } catch (_) {}
    return false;
  }

  function saveWeather(w) {
    try { localStorage.setItem(STORE_WEATHER, JSON.stringify(w)); } catch (_) {}
  }

  function getPosition() {
    return new Promise((resolve, reject) => {
      if (!navigator.geolocation) return reject(new Error("no geo"));
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        reject,
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 30 * 60 * 1000 }
      );
    });
  }

  async function refreshWeather() {
    const forced = q("weather");
    if (forced) {
      const map = {
        clear: { kind: "clear", temp: 19, label: "晴朗" },
        cloud: { kind: "cloud", temp: 16, label: "多云" },
        rain: { kind: "rain", temp: 13, label: "下雨" },
        snow: { kind: "snow", temp: -1, label: "下雪" },
        fog: { kind: "fog", temp: 11, label: "薄雾" },
      };
      applyWeather({ ...(map[forced] || map.clear), source: "preview" });
      return;
    }
    if (!loadCachedWeather()) {
      applyWeather({ kind: "clear", temp: 18, label: "晚风正好", source: "default" });
    }
    if (!navigator.onLine) return;
    try {
      const pos = await getPosition();
      const url = "https://api.open-meteo.com/v1/forecast?latitude=" +
        pos.lat.toFixed(3) + "&longitude=" + pos.lon.toFixed(3) +
        "&current=temperature_2m,weather_code&timezone=auto";
      const res = await fetch(url, { cache: "no-store" });
      if (!res.ok) throw new Error("weather http");
      const data = await res.json();
      const cur = data.current || {};
      const mapped = weatherFromCode(Number(cur.weather_code));
      const w = {
        kind: mapped.kind,
        temp: Math.round(Number(cur.temperature_2m)),
        label: mapped.label,
        source: "live",
        at: Date.now(),
      };
      applyWeather(w);
      saveWeather(w);
    } catch (_) {
      if (state.weather.source === "default") {
        applyWeather({ kind: "clear", temp: 18, label: "晚风正好", source: "default" });
      }
    }
  }

  function makeStars() {
    state.stars = [];
    for (let i = 0; i < 56; i++) {
      state.stars.push({
        x: Math.floor(rand(2, PIX_W - 2)),
        y: Math.floor(rand(3, 108)),
        a: rand(0.25, 0.8),
        tw: rand(0.35, 1.3),
        big: Math.random() < 0.12,
      });
    }
  }

  function px(x, y, c) {
    if (x < 0 || y < 0 || x >= PIX_W || y >= PIX_H) return;
    pctx.fillStyle = c;
    pctx.fillRect(x | 0, y | 0, 1, 1);
  }

  function rect(x, y, w, h, c) {
    pctx.fillStyle = c;
    pctx.fillRect(x | 0, y | 0, w, h);
  }

  function disc(cx, cy, r, c) {
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        if (x * x + y * y <= r * r) px(cx + x, cy + y, c);
      }
    }
  }

  function drawSprite(sprite, ox, oy, pal) {
    for (let y = 0; y < sprite.length; y++) {
      const row = sprite[y];
      for (let x = 0; x < row.length; x++) {
        const ch = row[x];
        if (ch === "." || ch === " ") continue;
        const col = pal[ch];
        if (col) px(ox + x, oy + y, col);
      }
    }
  }

  const CAT_PAL = {
    k: "#1a120e",
    f: "#e2c8a4",
    d: "#b08968",
    l: "#f3e2c8",
    e: "#f0c36a",
    p: "#2a1a10",
    n: "#e09088",
    i: "#f0b0a4",
    w: "#fff6ea",
  };

  const CAT_SIT = [
    "................................",
    ".......kk..............kk.......",
    "......kffk............kffk......",
    ".....kfllfk..........kfllfk.....",
    ".....kffffk..........kffffk.....",
    ".....kffffkkkkkkkkkkkkffffk.....",
    "....kffffffffffffffffffffffk....",
    "....kfffeeffffffffffeefffffk....",
    "....kffffffeennffffffffffffk....",
    ".....kffffffffffffffffffffk.....",
    "......kffffffffffffffffffk......",
    ".....kffffffffffffffffffffk.....",
    "....kffffffffffffffffffffffk....",
    "....kffkffffffffffffffffkffk....",
    "....kffffffffffffffffffffffk....",
    ".....kfffffkkkkkkkkffffffk......",
    "......kfffk........kfffk........",
    "......kdddk........kdddk........",
    ".......kkk..........kkk.........",
    "................................",
  ];

  const CAT_SQUINT = [
    "................................",
    ".......kk..............kk.......",
    "......kffk............kffk......",
    ".....kfllfk..........kfllfk.....",
    ".....kffffk..........kffffk.....",
    ".....kffffkkkkkkkkkkkkffffk.....",
    "....kffffffffffffffffffffffk....",
    "....kffkkkffffffffffkkkffffk....",
    "....kffffffeennffffffffffffk....",
    ".....kffffffffffffffffffffk.....",
    "......kffffffffffffffffffk......",
    ".....kffffffffffffffffffffk.....",
    "....kffffffffffffffffffffffk....",
    "....kffkffffffffffffffffkffk....",
    "....kffffffffffffffffffffffk....",
    ".....kfffffkkkkkkkkffffffk......",
    "......kfffk........kfffk........",
    "......kdddk........kdddk........",
    ".......kkk..........kkk.........",
    "................................",
  ];

  const UMBRELLA = [
    "..........rrrrrrrr..........",
    ".......rrrrrrrrrrrrrr.......",
    ".....rrrrwrrrrrrrrwrrrr.....",
    "....rrrrrrrrrrrrrrrrrrrr....",
    "...rrrrrrrrrrrrrrrrrrrrrr...",
    "..rrwrrrrrrwrrrrwrrrrrrwrr..",
    ".............yy.............",
    ".............yy.............",
    ".............yy.............",
    ".............yy.............",
    "............yyy.............",
  ];

  const CUP = [
    "..........",
    ".wwwwww...",
    ".w....ww..",
    ".w.aa.w.w.",
    ".w....ww..",
    ".wwwwww...",
    "..wwww....",
    "...ww.....",
  ];

  function nightNow() {
    return state.night || state.forceNight;
  }

  function drawCamp(t) {
    pctx.fillStyle = "#000";
    pctx.fillRect(0, 0, PIX_W, PIX_H);

    const night = nightNow();
    const kind = state.weather.kind;

    for (const s of state.stars) {
      if (kind === "fog") continue;
      const tw = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(t * s.tw + s.x));
      const a = Math.floor((kind === "rain" ? 50 : 70) + 110 * s.a * tw);
      const col = "rgb(" + a + "," + a + "," + Math.min(255, a + 12) + ")";
      px(s.x, s.y, col);
      if (s.big) {
        px(s.x + 1, s.y, col);
        px(s.x, s.y + 1, col);
      }
    }

    if ((kind === "clear" || night) && kind !== "rain" && kind !== "fog") {
      disc(108, 28, 9, "#e6d3a4");
      disc(104, 26, 7, "#000000");
      px(112, 24, "#fff4d2");
    }

    if (kind === "cloud" || kind === "fog" || kind === "rain") {
      const n = kind === "fog" ? 5 : 4;
      for (let i = 0; i < n; i++) {
        const cx = 8 + i * 32 + Math.sin(t * 0.08 + i) * 4;
        const cy = 18 + (i % 2) * 10;
        rect(cx, cy, 28, 5, kind === "fog" ? "#24282c" : "#1a1e22");
        rect(cx + 6, cy - 3, 16, 4, kind === "fog" ? "#2a2e32" : "#202428");
      }
    }

    // distant hills
    for (let x = 0; x < PIX_W; x++) {
      const h1 = 118 + Math.round(Math.sin(x * 0.055) * 7 + Math.sin(x * 0.02) * 4);
      for (let y = h1; y < 146; y++) px(x, y, y === h1 ? "#2a241c" : "#14110e");
    }
    for (let x = 0; x < PIX_W; x++) {
      const h2 = 132 + Math.round(Math.sin(x * 0.07 + 1.4) * 5);
      for (let y = h2; y < 150; y++) px(x, y, y === h2 ? "#32281e" : "#1a1511");
    }

    // ground
    rect(0, 148, PIX_W, PIX_H - 148, "#16110d");
    rect(0, 148, PIX_W, 2, "#3a2c20");
    for (let x = 2; x < PIX_W; x += 4) {
      const gy = 156 + ((x * 3) % 22);
      px(x, gy, "#3a2c20");
      px(x + 1, gy - 1, "#4a3828");
      px(x, gy - 2, "#5a4632");
      if (x % 8 === 0) {
        px(x + 2, gy - 3, "#6a5340");
        px(x + 1, 196 + ((x * 5) % 14), "#2c2218");
        px(x + 3, 204 + ((x * 7) % 10), "#3a2c20");
      }
    }

    drawTree(118, 96);
    drawTent(night, kind);

    const showFire = night || kind === "snow" || kind === "rain";
    if (showFire) drawPixelFire(64, 168, t, night);
    else {
      rect(58, 172, 14, 3, "#3a281c");
      px(62, 171, "#6a4030");
      px(66, 171, "#5a3428");
    }

    const catX = 78;
    const catY = 148;
    drawSprite(state.squint > 0.35 ? CAT_SQUINT : CAT_SIT, catX, catY, CAT_PAL);
    const tail = Math.sin(t * 1.5);
    px(catX + 31, catY + 14 + (tail > 0 ? 0 : 1), CAT_PAL.f);
    px(catX + 32, catY + 12 + (tail > 0.3 ? 0 : 1), CAT_PAL.d);
    px(catX + 33, catY + 10 + (tail > 0 ? 0 : 1), CAT_PAL.f);
    px(catX + 33, catY + 9, CAT_PAL.l);

    if (kind === "rain") {
      drawSprite(UMBRELLA, catX + 1, catY - 12, { r: "#c45a6a", w: "#e8a0aa", y: "#d8c4a0" });
    }
    if (kind === "snow") {
      rect(catX + 8, catY + 12, 16, 3, "#c45a72");
      px(catX + 23, catY + 14, "#c45a72");
      px(catX + 24, catY + 15, "#a84860");
    }

    if (state.water) {
      drawSprite(CUP, catX + 24, catY + 12, { w: "#f0e0c0", a: "#8ec0e0" });
      px(catX + 27, catY + 10, "#d8c8a8");
      px(catX + 28, catY + 9, "#d8c8a8");
    }

    if (kind === "rain") {
      pctx.fillStyle = "#8aa0b4";
      for (const d of state.rain) {
        d.y += d.v;
        d.x -= 0.35;
        if (d.y > PIX_H) { d.y = -6; d.x = rand(0, PIX_W); }
        if (d.x < 0) d.x += PIX_W;
        pctx.fillRect(d.x | 0, d.y | 0, 1, d.l | 0);
      }
    } else if (kind === "snow") {
      for (const f of state.snow) {
        f.y += f.v;
        f.x += Math.sin(t * 0.7 + f.p) * 0.18;
        if (f.y > PIX_H) { f.y = -2; f.x = rand(0, PIX_W); }
        px(f.x, f.y, "#e4e8ee");
        if (f.s === 2) {
          px(f.x + 1, f.y, "#c5ced6");
          px(f.x, f.y + 1, "#c5ced6");
        }
      }
      for (let x = 0; x < PIX_W; x += 3) {
        px(x, 150 + ((x * 5) % 7), "#d5dde4");
        if (x % 6 === 0) px(x + 1, 168 + ((x * 3) % 20), "#c5ced6");
      }
    }

    for (let i = state.hearts.length - 1; i >= 0; i--) {
      const h = state.hearts[i];
      h.y -= 0.32;
      h.life -= 0.012;
      h.x += Math.sin(t * 2.4 + h.p) * 0.1;
      if (h.life <= 0) state.hearts.splice(i, 1);
    }
  }

  function drawTree(x, y) {
    rect(x + 6, y + 28, 4, 28, "#4a3424");
    rect(x + 7, y + 30, 1, 24, "#6a4a32");
    disc(x + 8, y + 18, 12, "#1c3324");
    disc(x + 2, y + 24, 9, "#18301f");
    disc(x + 14, y + 24, 9, "#1a3422");
    disc(x + 8, y + 10, 8, "#24402c");
    px(x + 4, y + 16, "#3a5a40");
    px(x + 12, y + 20, "#345438");
  }

  function drawTent(night, kind) {
    for (let i = 0; i < 28; i++) {
      const w = 2 + i;
      const shade = i < 3 ? "#8a5a3c" : (i < 12 ? "#6a4330" : "#4e3224");
      rect(8 + 26 - w, 122 + i, w * 2, 1, shade);
    }
    rect(33, 122, 2, 28, "#c4a070");
    px(34, 121, "#f0d090");
    const door = night || kind === "snow" ? "#e0a060" : "#c48450";
    rect(28, 136, 10, 14, door);
    rect(30, 138, 6, 10, night || kind === "snow" ? "#f0c878" : "#e0a868");
    px(33, 142, "#fff1c4");
    rect(6, 150, 54, 3, "#2a1c14");
    px(10, 153, "#5a4030");
    px(54, 153, "#5a4030");
    px(12, 154, "#3a2a20");
    px(52, 154, "#3a2a20");
  }

  function drawPixelFire(x, y, t, night) {
    const flick = Math.sin(t * 10) * 0.5 + Math.sin(t * 16.5) * 0.5;
    rect(x - 7, y + 6, 16, 3, "#3a2418");
    rect(x - 5, y + 5, 12, 2, "#5a3824");
    px(x - 8, y + 7, "#2a1a12");
    px(x + 9, y + 7, "#2a1a12");
    const h = (night ? 9 : 7) + (flick > 0 ? 2 : 0);
    rect(x - 3, y + 5 - h, 8, h, "#a84420");
    rect(x - 1, y + 4 - h, 5, h - 1, "#e07830");
    rect(x, y + 2 - h, 3, h - 2, "#f0b050");
    px(x + 1, y - h, "#ffe0a0");
    px(x + 2, y + 1 - h, "#ffd080");
    if (flick > 0.2) px(x - 2, y + 1 - h, "#f0a040");
    if (Math.sin(t * 8) > 0.1) px(x + 3, y - 2 - h, "#f0c070");
  }

  function campLayout() {
    const safeT = safe("--safe-t");
    const top = safeT + 46;
    const bottom = 58 + safe("--safe-b");
    const scale = Math.max(2, Math.floor(Math.min(W / PIX_W, (H - top - bottom) / PIX_H)));
    const dw = PIX_W * scale;
    const dh = PIX_H * scale;
    const x = Math.round((W - dw) / 2);
    const y = Math.round(top + Math.max(0, (H - top - bottom - dh) / 2));
    return {
      scale, x, y, dw, dh,
      cat: { x: x + 78 * scale, y: y + 148 * scale, w: 34 * scale, h: 22 * scale },
      fire: { x: x + 64 * scale, y: y + 168 * scale },
    };
  }

  function drawStandby(t) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);

    const breath = 0.5 + 0.5 * Math.sin(t * 0.65);
    const driftX = Math.sin(t * 0.06) * 12 + Math.sin(t * 0.027) * 7;
    const driftY = Math.cos(t * 0.048) * 9 + Math.sin(t * 0.017) * 5;
    const cx = W / 2 + driftX;
    const cy = H * 0.42 + driftY;
    const gap = Math.min(78, W * 0.2);
    const open = state.blink > 0 ? Math.max(0.06, 1 - state.blink * 1.05) : 1;

    drawFaceHint(cx, cy, gap, breath);
    drawEye(cx - gap, cy, 1, open, breath, state.pull);
    drawEye(cx + gap, cy, -1, open, breath, state.pull);

    if (nightNow()) {
      drawNightSky(t);
      drawCampfire(W / 2, H * 0.74, t, 0.85);
      drawBursts();
    }

    const safeB = safe("--safe-b");
    ctx.fillStyle = "rgba(232, 206, 150, 0.78)";
    ctx.font = "14px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("轻触猫眼", W / 2, H - 36 - safeB);
    ctx.fillStyle = "rgba(168, 146, 112, 0.55)";
    ctx.font = "12px -apple-system, PingFang SC, sans-serif";
    ctx.fillText("它在等你", W / 2, H - 18 - safeB);
  }

  function drawFaceHint(cx, cy, gap, breath) {
    ctx.save();
    ctx.strokeStyle = "rgba(120, 92, 58, " + (0.18 + breath * 0.06) + ")";
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(cx - gap - 28, cy - 18);
    ctx.quadraticCurveTo(cx - gap - 8, cy - 52, cx - gap + 18, cy - 22);
    ctx.moveTo(cx + gap + 28, cy - 18);
    ctx.quadraticCurveTo(cx + gap + 8, cy - 52, cx + gap - 18, cy - 22);
    ctx.stroke();
    ctx.restore();

    const g = ctx.createRadialGradient(cx, cy + 8, 10, cx, cy + 8, 120);
    g.addColorStop(0, "rgba(90, 62, 28, 0.10)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(cx, cy + 10, 130, 70, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  function drawEye(x, y, dir, open, breath, pull) {
    const glowR = 72 + breath * 18 + pull * 18;
    const g = ctx.createRadialGradient(x, y, 4, x, y, glowR);
    g.addColorStop(0, "rgba(255, 220, 140, " + (0.46 + breath * 0.14) + ")");
    g.addColorStop(0.22, "rgba(230, 168, 72, 0.22)");
    g.addColorStop(0.55, "rgba(140, 84, 28, 0.08)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, glowR, 0, Math.PI * 2);
    ctx.fill();

    const ew = 38 + pull * 5;
    const eh = 16 + breath * 1.8;
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.moveTo(-ew, 1);
    ctx.quadraticCurveTo(-8, -eh * open * 1.45, ew, 0);
    ctx.quadraticCurveTo(-4, eh * open * 1.15, -ew, 1);
    ctx.closePath();
    ctx.fillStyle = "#140e08";
    ctx.fill();

    ctx.save();
    ctx.clip();
    const iris = ctx.createRadialGradient(-2, -1, 2, 0, 0, ew * 0.7);
    iris.addColorStop(0, "#ffe7a8");
    iris.addColorStop(0.45, "#e0b15a");
    iris.addColorStop(1, "#8a5a22");
    ctx.fillStyle = iris;
    ctx.beginPath();
    ctx.ellipse(0, 0, ew * 0.62, Math.max(2, eh * open * 0.95), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#120c08";
    ctx.beginPath();
    ctx.ellipse(dir * 0.4, 0, 3.4, Math.max(1.2, eh * open * 0.82), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255, 246, 220, 0.92)";
    ctx.beginPath();
    ctx.arc(dir * 7, -eh * open * 0.28, 2.1, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "rgba(232, 196, 120, 0.55)";
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(-ew + 2, 0);
    ctx.quadraticCurveTo(-6, -eh * open * 1.35, ew - 1, -1);
    ctx.stroke();

    if (open > 0.45) {
      ctx.strokeStyle = "rgba(210, 170, 100, 0.7)";
      ctx.lineWidth = 1.1;
      const lid = -eh * open * 1.15;
      for (let i = 0; i < 3; i++) {
        const lx = dir * (ew - 8 - i * 5);
        ctx.beginPath();
        ctx.moveTo(lx, lid + 4);
        ctx.lineTo(lx + dir * 3, lid - 5 - i);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  function drawNightSky(t) {
    for (let i = 0; i < 22; i++) {
      const x = (i * 79) % W;
      const y = 36 + ((i * 53) % Math.floor(H * 0.28));
      const tw = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(t * 0.7 + i));
      ctx.fillStyle = "rgba(210, 210, 220, " + (0.22 * tw) + ")";
      ctx.fillRect(x, y, 1.4, 1.4);
    }
  }

  function drawCampfire(x, y, t, scale) {
    const flick = 0.55 + 0.45 * Math.sin(t * 9.5) + 0.15 * Math.sin(t * 15);
    const glow = ctx.createRadialGradient(x, y, 4, x, y + 6, 78 * scale);
    glow.addColorStop(0, "rgba(232, 140, 54, " + (0.28 * scale) + ")");
    glow.addColorStop(0.45, "rgba(160, 72, 24, 0.10)");
    glow.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.ellipse(x, y + 10, 70 * scale, 28 * scale, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = "#3a2418";
    ctx.beginPath();
    ctx.ellipse(x - 10 * scale, y + 12 * scale, 16 * scale, 4 * scale, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(x + 10 * scale, y + 12 * scale, 16 * scale, 4 * scale, 0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#5a3824";
    ctx.fillRect(x - 14 * scale, y + 10 * scale, 28 * scale, 3 * scale);

    flame(x, y + 8 * scale, 16 * scale, (28 + flick * 10) * scale, "#a33c18", t);
    flame(x - 1, y + 6 * scale, 10 * scale, (22 + flick * 8) * scale, "#e07828", t + 1.2);
    flame(x + 1, y + 4 * scale, 6 * scale, (14 + flick * 6) * scale, "#f0c060", t + 2.1);

    for (let i = 0; i < 6; i++) {
      const a = (t * 0.7 + i * 0.17) % 1;
      ctx.fillStyle = "rgba(255, 196, 110, " + (0.35 * (1 - a)) + ")";
      ctx.fillRect(x + Math.sin(t * 3 + i) * 8 * scale, y - a * 36 * scale, 1.6, 1.6);
    }
  }

  function flame(x, y, w, h, color, t) {
    const sway = Math.sin(t * 7) * w * 0.25;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x - w, y);
    ctx.quadraticCurveTo(x - w * 0.4 + sway, y - h * 0.45, x + sway * 0.4, y - h);
    ctx.quadraticCurveTo(x + w * 0.5 + sway, y - h * 0.4, x + w, y);
    ctx.closePath();
    ctx.fill();
  }

  function tickFireworks(dt) {
    if (state.nextFirework <= 0 && state.bursts.length < 3) {
      state.bursts.push({
        x: rand(W * 0.18, W * 0.82),
        y: rand(H * 0.12, H * 0.34),
        age: 0,
        hue: Math.random() < 0.5 ? [232, 186, 96] : [214, 120, 128],
      });
      state.nextFirework = rand(4.5, 8.5);
    }
    for (let i = state.bursts.length - 1; i >= 0; i--) {
      state.bursts[i].age += dt;
      if (state.bursts[i].age > 2.2) state.bursts.splice(i, 1);
    }
  }

  function drawBursts() {
    for (const b of state.bursts) {
      const fade = Math.max(0, 1 - b.age / 2.2);
      const r = 8 + b.age * 34;
      ctx.strokeStyle = "rgba(" + b.hue[0] + "," + b.hue[1] + "," + b.hue[2] + "," + (0.62 * fade) + ")";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(b.x, b.y, r * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      for (let i = 0; i < 14; i++) {
        const a = (Math.PI * 2 * i) / 14 + b.age * 0.15;
        const px0 = b.x + Math.cos(a) * r;
        const py0 = b.y + Math.sin(a) * r + b.age * 8;
        ctx.strokeStyle = "rgba(" + b.hue[0] + "," + b.hue[1] + "," + b.hue[2] + "," + (0.28 * fade) + ")";
        ctx.beginPath();
        ctx.moveTo(px0, py0);
        ctx.lineTo(px0 - Math.cos(a) * 7, py0 - Math.sin(a) * 7);
        ctx.stroke();
        ctx.fillStyle = "rgba(" + b.hue[0] + "," + b.hue[1] + "," + b.hue[2] + "," + (0.85 * fade) + ")";
        ctx.fillRect(px0, py0, 2.2, 2.2);
      }
    }
  }

  function drawHeader(title) {
    const safeT = safe("--safe-t");
    const d = new Date();
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    ctx.fillStyle = "#8a7860";
    ctx.font = "11px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "left";
    ctx.fillText("oled://desk", 16, safeT + 22);
    ctx.textAlign = "right";
    ctx.fillStyle = "#f0d7a4";
    ctx.font = "22px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(hh + ":" + mm, W - 16, safeT + 26);
    ctx.textAlign = "center";
    ctx.fillStyle = "#8a7860";
    ctx.font = "12px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(title, W / 2, safeT + 22);
  }

  function drawPageDots() {
    const y = H - 16 - safe("--safe-b");
    for (let i = 0; i < 2; i++) {
      ctx.beginPath();
      ctx.arc(W / 2 - 8 + i * 16, y, 2.6, 0, Math.PI * 2);
      ctx.fillStyle = i === state.page ? "#e0b86a" : "#3a3228";
      ctx.fill();
    }
  }

  function drawCampPage(t) {
    drawCamp(t);
    const lay = campLayout();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(pix, lay.x, lay.y, lay.dw, lay.dh);

    if (nightNow() || state.weather.kind === "snow" || state.weather.kind === "rain") {
      drawCampfire(lay.fire.x, lay.fire.y - 6, t, Math.max(0.95, lay.scale / 2.6));
    }

    drawHearts(lay, t);

    const w = state.weather;
    const temp = (w.temp == null || Number.isNaN(w.temp)) ? "" : (w.temp + "°");
    ctx.fillStyle = "#cbb892";
    ctx.font = "14px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText((w.label || "") + (temp ? "   " + temp : ""), W / 2, Math.min(H - 42, lay.y + lay.dh + 22));

    if (nightNow()) drawBursts();
  }

  function drawHearts(lay, t) {
    for (const h of state.hearts) {
      const x = lay.x + h.x * lay.scale;
      const y = lay.y + h.y * lay.scale;
      const s = 3.2 + lay.scale * 0.35;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = Math.max(0, Math.min(1, h.life));
      ctx.fillStyle = "#e87888";
      ctx.beginPath();
      ctx.moveTo(0, s * 0.4);
      ctx.bezierCurveTo(-s, -s * 0.5, -s * 1.1, s * 0.5, 0, s * 1.3);
      ctx.bezierCurveTo(s * 1.1, s * 0.5, s, -s * 0.5, 0, s * 0.4);
      ctx.fill();
      ctx.restore();
    }
    void t;
  }

  function currentLyric(time) {
    const lines = state.lyrics;
    if (!lines.length) return { cur: "", next: "" };
    let idx = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].t <= time) idx = i;
      else break;
    }
    return {
      cur: idx >= 0 ? lines[idx].text : "",
      next: idx + 1 < lines.length ? lines[idx + 1].text : "",
    };
  }

  function updateSpectrum() {
    const bars = state.spectrum;
    if (analyser && !audio.paused) {
      analyser.getByteFrequencyData(freq);
      const step = Math.max(1, Math.floor(freq.length / bars.length));
      for (let i = 0; i < bars.length; i++) {
        let sum = 0;
        for (let j = 0; j < step; j++) sum += freq[i * step + j] || 0;
        bars[i] = lerp(bars[i], sum / step / 255, 0.32);
      }
    } else {
      const t = performance.now() / 1000;
      for (let i = 0; i < bars.length; i++) {
        const wave = 0.5 + 0.5 * Math.sin(t * 1.1 + i * 0.33);
        const idle = 0.10 + 0.16 * wave * (0.55 + 0.45 * Math.sin(t * 0.45 + i * 0.12));
        bars[i] = lerp(bars[i], idle, 0.08);
      }
    }
  }

  function drawMusicPage(t) {
    const safeT = safe("--safe-t");
    const safeB = safe("--safe-b");
    const w = state.weather;
    const online = navigator.onLine ? "在线" : "离线";

    ctx.fillStyle = "#a89070";
    ctx.font = "13px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText((w.label || "天气") + "  ·  " + online + (nightNow() ? "  ·  夜" : ""), W / 2, safeT + 56);

    ctx.strokeStyle = "rgba(201, 161, 90, 0.28)";
    ctx.beginPath();
    ctx.moveTo(W * 0.22, safeT + 74);
    ctx.lineTo(W * 0.78, safeT + 74);
    ctx.stroke();

    ctx.fillStyle = "#f0d7a4";
    ctx.font = "18px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(state.musicName || "夜的舞台", W / 2, safeT + 102);
    ctx.fillStyle = "#8a7860";
    ctx.font = "12px -apple-system, PingFang SC, sans-serif";
    ctx.fillText(state.musicName ? (audio.paused ? "已暂停" : "正在播放") : "选一首本地歌曲，灯就会亮起来", W / 2, safeT + 124);

    updateSpectrum();
    drawStageSpectrum(t);

    const ly = currentLyric(audio.currentTime || 0);
    const lyricY = H * 0.68;
    ctx.fillStyle = "#f6e6c4";
    ctx.font = "20px -apple-system, PingFang SC, sans-serif";
    wrapText(ly.cur || (state.lyrics.length ? "…" : "歌词可以稍后放上来"), W / 2, lyricY, W - 56, 26);
    ctx.fillStyle = "#8a7860";
    ctx.font = "14px -apple-system, PingFang SC, sans-serif";
    if (ly.next) wrapText(ly.next, W / 2, lyricY + 32, W - 64, 20);

    if (state.listening) {
      ctx.fillStyle = "#e0b86a";
      ctx.font = "13px -apple-system, PingFang SC, sans-serif";
      ctx.fillText("在听…", W / 2, H - 86 - safeB);
    } else if (!SpeechRec) {
      ctx.fillStyle = "#6a5e50";
      ctx.font = "11px -apple-system, PingFang SC, sans-serif";
      ctx.fillText("此浏览器暂不支持语音识别", W / 2, H - 86 - safeB);
    }

    if (nightNow()) drawBursts();
  }

  function drawStageSpectrum(t) {
    const bars = state.spectrum;
    const cx = W / 2;
    const cy = H * 0.42;
    const radius = Math.min(78, W * 0.2);

    const halo = ctx.createRadialGradient(cx, cy, 8, cx, cy, radius + 46);
    halo.addColorStop(0, "rgba(201, 161, 90, 0.10)");
    halo.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(cx, cy, radius + 46, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(201, 161, 90, 0.22)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();

    for (let i = 0; i < bars.length; i++) {
      const a = -Math.PI / 2 + (Math.PI * 2 * i) / bars.length;
      const len = 8 + bars[i] * 42;
      const x1 = cx + Math.cos(a) * (radius + 4);
      const y1 = cy + Math.sin(a) * (radius + 4);
      const x2 = cx + Math.cos(a) * (radius + 4 + len);
      const y2 = cy + Math.sin(a) * (radius + 4 + len);
      ctx.strokeStyle = "rgba(240, 200, 120, " + (0.28 + bars[i] * 0.6) + ")";
      ctx.lineWidth = 2.2;
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // floor reflection
    const base = cy + radius + 58;
    ctx.strokeStyle = "rgba(201, 161, 90, 0.16)";
    ctx.beginPath();
    ctx.moveTo(W * 0.18, base);
    ctx.lineTo(W * 0.82, base);
    ctx.stroke();
    for (let i = 0; i < bars.length; i++) {
      const h = 4 + bars[i] * 18;
      const x = W * 0.2 + (i / (bars.length - 1)) * W * 0.6;
      ctx.fillStyle = "rgba(201, 161, 90, " + (0.08 + bars[i] * 0.16) + ")";
      ctx.fillRect(x, base + 4, 3, h);
    }

    if (!state.musicName) {
      drawMiniCat(cx, cy + 6, t);
    }
  }

  function drawMiniCat(x, y, t) {
    ctx.fillStyle = "#d8c09a";
    ctx.beginPath();
    ctx.ellipse(x, y + 8, 16, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(x - 12, y - 2);
    ctx.lineTo(x - 8, y - 16);
    ctx.lineTo(x - 2, y - 4);
    ctx.moveTo(x + 12, y - 2);
    ctx.lineTo(x + 8, y - 16);
    ctx.lineTo(x + 2, y - 4);
    ctx.fill();
    ctx.fillStyle = "#e0b86a";
    ctx.beginPath();
    ctx.ellipse(x - 5, y + 4, 2.2, 3, 0, 0, Math.PI * 2);
    ctx.ellipse(x + 5, y + 4, 2.2, 3, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#d8c09a";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 14, y + 10);
    ctx.quadraticCurveTo(x + 24, y + 4 + Math.sin(t * 1.6) * 3, x + 20, y - 2);
    ctx.stroke();
  }

  function wrapText(text, x, y, maxW, lh) {
    if (!text) return;
    const chars = text.split("");
    let line = "";
    let yy = y;
    for (let i = 0; i < chars.length; i++) {
      const test = line + chars[i];
      if (ctx.measureText(test).width > maxW && line) {
        ctx.fillText(line, x, yy);
        line = chars[i];
        yy += lh;
      } else line = test;
    }
    if (line) ctx.fillText(line, x, yy);
  }

  function drawWater(t) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    drawCamp(t);
    const lay = campLayout();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(pix, lay.x, lay.y + 8, lay.dw, lay.dh);
    drawCampfire(lay.fire.x, lay.fire.y + 2, t, 0.8);
    ctx.fillStyle = "#f6e6c4";
    ctx.font = "22px -apple-system, PingFang SC, sans-serif";
    ctx.textAlign = "center";
    ctx.fillText("该喝水啦", W / 2, H * 0.16);
    ctx.fillStyle = "#cbb892";
    ctx.font = "15px -apple-system, PingFang SC, sans-serif";
    ctx.fillText("站起来走走，小猫给你倒好了", W / 2, H * 0.16 + 28);
    ctx.fillStyle = "#8a7860";
    ctx.font = "13px -apple-system, PingFang SC, sans-serif";
    ctx.fillText("轻触屏幕继续", W / 2, H - 42);
  }

  function drawMain(t) {
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, W, H);
    const offset = state.pageX;
    ctx.save();
    ctx.translate(-offset, 0);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    drawHeader("营地");
    drawCampPage(t);
    ctx.restore();

    ctx.save();
    ctx.translate(W, 0);
    ctx.beginPath();
    ctx.rect(0, 0, W, H);
    ctx.clip();
    drawHeader("音乐");
    drawMusicPage(t);
    ctx.restore();
    ctx.restore();
    drawPageDots();
  }

  function frame(now) {
    const t = now / 1000;
    const dt = Math.min(0.05, (now - state.lastTick) / 1000);
    state.lastTick = now;

    if (!document.hidden) {
      state.screenOnMs += dt * 1000;
      if ((now | 0) % 4000 < 20) {
        try { localStorage.setItem(STORE_SCREEN, String(Math.floor(state.screenOnMs))); } catch (_) {}
      }
    }

    state.night = isNightHour();
    const remindMs = q("remind") ? Number(q("remind")) * 1000 : HOUR_MS;
    if (!state.water && state.mode !== "standby" && state.screenOnMs >= remindMs) showWater();

    state.nextBlink -= dt;
    if (state.blink > 0) {
      state.blink -= dt * 5.2;
      if (state.blink < 0) state.blink = 0;
    } else if (state.nextBlink <= 0) {
      state.blink = 1;
      state.nextBlink = rand(3.4, 7.2);
    }

    if (state.squint > 0) state.squint = Math.max(0, state.squint - dt * 0.55);
    if (state.pull > 0 && state.mode !== "standby") state.pull = Math.max(0, state.pull - dt);
    if (state.mode === "standby" && state.pull > 0) {
      state.pull += dt * 2.2;
      if (state.pull >= 1) openMain();
    }

    if (!dragging) state.pageX = lerp(state.pageX, state.page * W, 0.18);

    state.nextFirework -= dt;
    if (nightNow()) tickFireworks(dt);

    if (state.hint && now > state.hintUntil) setHint("");

    if (state.water) drawWater(t);
    else if (state.mode === "standby") drawStandby(t);
    else drawMain(t);

    hud.hidden = state.mode !== "main" || state.water;
    hud.classList.toggle("music", state.page === 1 && Math.abs(state.pageX - W) < W * 0.45);

    requestAnimationFrame(frame);
  }

  function openMain(page) {
    state.mode = "main";
    state.pull = 0;
    if (page != null) {
      state.page = page;
      state.pageX = page * W;
    }
    setHint(state.page === 0 ? "摸摸小猫，左右滑动" : "", 2400);
  }

  function goStandby() {
    state.mode = "standby";
    state.water = false;
    setHint("");
  }

  function showWater() {
    state.water = true;
    state.mode = "main";
    state.screenOnMs = 0;
    try { localStorage.setItem(STORE_SCREEN, "0"); } catch (_) {}
    speakSoft("该喝水啦，站起来走走。");
  }

  function spawnHearts() {
    for (let i = 0; i < 4; i++) {
      state.hearts.push({
        x: 88 + rand(-6, 10),
        y: 146 + rand(-4, 4),
        life: rand(1.1, 1.6),
        p: rand(0, 6),
      });
    }
    state.squint = 1.4;
  }

  function hitCat(x, y) {
    const lay = campLayout();
    const c = lay.cat;
    return x >= c.x - 16 && x <= c.x + c.w + 16 && y >= c.y - 24 && y <= c.y + c.h + 16;
  }

  function onPointerDown(e) {
    const x = e.clientX, y = e.clientY;
    dragging = true;
    dragStartX = x;
    dragStartY = y;
    dragDX = 0;
    dragDY = 0;
    pointerDownAt = performance.now();
    petting = false;
    petDist = 0;
    lastPetX = x;
    lastPetY = y;
    state.longFired = false;
    clearTimeout(longTimer);
    longTimer = setTimeout(() => {
      state.longFired = true;
      if (state.water) return;
      if (state.mode === "main") goStandby();
      else state.blink = 1;
    }, 620);
    if (state.mode === "main" && state.page === 0 && hitCat(x, y)) petting = true;
    canvas.setPointerCapture && canvas.setPointerCapture(e.pointerId);
  }

  function onPointerMove(e) {
    if (!dragging) return;
    const x = e.clientX, y = e.clientY;
    dragDX = x - dragStartX;
    dragDY = y - dragStartY;
    if (Math.hypot(dragDX, dragDY) > 10) clearTimeout(longTimer);
    if (state.mode === "main" && !state.water) {
      if (Math.abs(dragDX) > Math.abs(dragDY) && Math.abs(dragDX) > 8) {
        petting = false;
        state.pageX = clamp(state.page * W - dragDX, 0, W);
      } else if (petting && state.page === 0) {
        petDist += Math.hypot(x - lastPetX, y - lastPetY);
        lastPetX = x;
        lastPetY = y;
        if (petDist > 16) {
          spawnHearts();
          petDist = 0;
        }
      }
    }
  }

  function onPointerUp(e) {
    if (!dragging) return;
    dragging = false;
    clearTimeout(longTimer);
    const dt = performance.now() - pointerDownAt;
    const x = e.clientX, y = e.clientY;
    if (state.longFired) return;
    if (state.water) {
      state.water = false;
      return;
    }
    if (state.mode === "standby") {
      if (Math.hypot(dragDX, dragDY) < 16 && dt < 500) state.pull = 0.05;
      return;
    }
    if (Math.abs(dragDX) > 48 && Math.abs(dragDX) > Math.abs(dragDY)) {
      state.page = dragDX < 0 ? 1 : 0;
      setHint(state.page === 0 ? "摸摸小猫，左右滑动" : "", 1800);
      return;
    }
    state.pageX = state.page * W;
    if (state.page === 0 && hitCat(x, y) && dt < 400 && Math.hypot(dragDX, dragDY) < 12) spawnHearts();
  }

  function parseLRC(text) {
    const lines = [];
    const re = /\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/g;
    text.split(/\r?\n/).forEach((row) => {
      const stamps = [];
      let m;
      re.lastIndex = 0;
      while ((m = re.exec(row))) {
        const ms = m[3] ? Number(m[3].padEnd(3, "0")) : 0;
        stamps.push(Number(m[1]) * 60 + Number(m[2]) + ms / 1000);
      }
      const lyric = row.replace(/\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/g, "").trim();
      stamps.forEach((stamp) => lines.push({ t: stamp, text: lyric }));
    });
    lines.sort((a, b) => a.t - b.t);
    return lines.filter((l) => l.text);
  }

  async function ensureAudioGraph() {
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      audioCtx = new AC();
    }
    if (audioCtx.state === "suspended") await audioCtx.resume();
    if (!sourceNode) {
      try {
        sourceNode = audioCtx.createMediaElementSource(audio);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 128;
        analyser.smoothingTimeConstant = 0.72;
        freq = new Uint8Array(analyser.frequencyBinCount);
        sourceNode.connect(analyser);
        analyser.connect(audioCtx.destination);
      } catch (_) {}
    }
  }

  function pauseMusicForVoice() {
    state.wasPlaying = !audio.paused && !!audio.src;
    if (!audio.paused) audio.pause();
    btnPlay.textContent = "播放";
    btnPlay.classList.remove("on");
  }

  function resumeMusicAfterVoice() {
    if (state.wasPlaying && audio.src) {
      audio.play().catch(() => {});
      btnPlay.textContent = "暂停";
      btnPlay.classList.add("on");
    }
    state.wasPlaying = false;
  }

  function speakSoft(text) {
    if (!window.speechSynthesis) return;
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = "zh-CN";
      u.rate = 0.96;
      u.pitch = 1.05;
      state.speaking = true;
      u.onend = () => {
        state.speaking = false;
        if (!state.listening) resumeMusicAfterVoice();
      };
      window.speechSynthesis.speak(u);
    } catch (_) {
      state.speaking = false;
    }
  }

  function replyFor(text) {
    const s = text || "";
    if (/天气|下雨|下雪/.test(s)) return "现在是" + state.weather.label + "，气温大约" + state.weather.temp + "度。";
    if (/时间|几点/.test(s)) {
      const d = new Date();
      return "现在是" + d.getHours() + "点" + d.getMinutes() + "分。";
    }
    if (/喝水|休息/.test(s)) return "记得喝水，站起来伸个懒腰。";
    if (/音乐|歌/.test(s)) return state.musicName ? "正在准备播放你选的歌。" : "还没有选歌，点下面的选歌就可以。";
    if (/你好|嗨|喵/.test(s)) return "喵。我在这儿。";
    return "我听到了。要不要摸摸我，或者听一首歌？";
  }

  function startTalk() {
    if (!SpeechRec) {
      setHint("这台设备的浏览器不能语音识别，可用 Siri 快捷指令。", 4200);
      speakSoft("这台设备暂时不能语音识别。");
      return;
    }
    if (state.listening) {
      try { rec && rec.stop(); } catch (_) {}
      return;
    }
    pauseMusicForVoice();
    rec = new SpeechRec();
    rec.lang = "zh-CN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    state.listening = true;
    btnTalk.classList.add("on");
    setHint("在听，请说话", 8000);
    rec.onresult = (ev) => {
      const text = ev.results && ev.results[0] && ev.results[0][0] ? ev.results[0][0].transcript : "";
      setHint(text || "没听清", 2400);
      speakSoft(replyFor(text));
    };
    rec.onerror = () => setHint("没听清，再试一次", 2400);
    rec.onend = () => {
      state.listening = false;
      btnTalk.classList.remove("on");
      if (!state.speaking) resumeMusicAfterVoice();
    };
    try { rec.start(); } catch (_) {
      state.listening = false;
      btnTalk.classList.remove("on");
      setHint("无法开始语音识别", 2400);
      resumeMusicAfterVoice();
    }
  }

  function applyAction(action) {
    if (!action) return;
    const a = String(action).toLowerCase();
    if (a === "standby") goStandby();
    else if (a === "main" || a === "open") openMain(0);
    else if (a === "camp" || a === "left") openMain(0);
    else if (a === "music" || a === "right") openMain(1);
    else if (a === "water" || a === "remind") { openMain(0); showWater(); }
    else if (a === "night") { state.forceNight = true; state.nextFirework = 0.2; openMain(0); }
    else if (a === "talk") { openMain(1); setTimeout(startTalk, 400); }
  }

  function bindUI() {
    btnPick.addEventListener("click", () => musicFile.click());
    btnLrc.addEventListener("click", () => lrcFile.click());
    btnPlay.addEventListener("click", async () => {
      if (!audio.src) {
        setHint("先选一首本地歌曲", 2200);
        return;
      }
      await ensureAudioGraph();
      if (audio.paused) {
        audio.play().catch(() => setHint("需要再点一次才能播放", 2200));
        btnPlay.textContent = "暂停";
        btnPlay.classList.add("on");
      } else {
        audio.pause();
        btnPlay.textContent = "播放";
        btnPlay.classList.remove("on");
      }
    });
    btnTalk.addEventListener("click", startTalk);

    musicFile.addEventListener("change", async () => {
      const file = musicFile.files && musicFile.files[0];
      if (!file) return;
      if (audio.src) URL.revokeObjectURL(audio.src);
      audio.src = URL.createObjectURL(file);
      state.musicName = file.name.replace(/\.[^.]+$/, "");
      await ensureAudioGraph();
      audio.play().then(() => {
        btnPlay.textContent = "暂停";
        btnPlay.classList.add("on");
      }).catch(() => setHint("已载入，点播放开始", 2200));
    });

    lrcFile.addEventListener("change", async () => {
      const file = lrcFile.files && lrcFile.files[0];
      if (!file) return;
      const text = await file.text();
      state.lyrics = parseLRC(text);
      setHint(state.lyrics.length ? "歌词已载入" : "没有读到时间轴歌词", 2200);
    });

    audio.addEventListener("ended", () => {
      btnPlay.textContent = "播放";
      btnPlay.classList.remove("on");
    });

    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    window.addEventListener("resize", resize);
    window.addEventListener("orientationchange", resize);
    document.addEventListener("visibilitychange", () => { state.lastTick = performance.now(); });
  }

  function registerSW() {
    if (!("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register(new URL("sw.js", location.href).href).catch(() => {});
  }

  function bootPreview() {
    const scene = q("scene") || q("action");
    if (q("night") === "1") state.forceNight = true;
    if (state.forceNight || isNightHour()) state.nextFirework = 0.15;
    if (scene) applyAction(scene);
    if (q("water") === "1") { openMain(0); showWater(); }
  }

  resize();
  makeStars();
  seedWeatherParticles();
  bindUI();
  refreshWeather();
  registerSW();
  bootPreview();
  if (!SpeechRec) btnTalk.title = "当前浏览器不支持语音识别";
  state.lastTick = performance.now();
  requestAnimationFrame(frame);
})();
