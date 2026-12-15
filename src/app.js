// 🧳 出遊規劃 第 1 步（開車版）
// 程式放 GitHub Pages（公開）：這裡不寫任何金鑰、帳號、個人資料。
// Gemini 金鑰、家的地址、存起來的行程、今天用了幾次、查過的座標，全部只存在這支手機的 localStorage（key 都是 "tripapp.v1" 開頭，集中寫在 K）。
// AI 用使用者自己的 Gemini 免費金鑰，做法照公車 App 的 ai.js（AI_MODELS 輪流試、429 讀要等幾秒）。
// 0.4：結果頁改成「上地圖、下面板」；Gemini 改串流（一行一個 JSON），AI 一邊想，面板和地圖一邊一站一站出來。
// 畫面上的地圖用 Leaflet（工廠放在 vendor/leaflet/）＋OpenStreetMap 圖磚，座標背後用 Nominatim 校正，都不用金鑰。
// 導航、搜尋一律開 Google 地圖網址（不用 Google Maps API）；連結一律 window.open(網址, "_blank")。
"use strict";
const VERSION = "0.5";   // 改版一定要加，sw.js 的 CACHE 一起改（同版本號手機不會更新）




/* ===== 設定值 ===== */
const K = {                         // localStorage 的 key（只存在手機）
  key: "tripapp.v1.gemKey",            // Gemini 金鑰
  home: "tripapp.v1.home",             // 家的地址（或 GPS 座標）
  trips: "tripapp.v1.trips",           // 存起來的行程（最多 MAX_TRIPS 份）
  usage: "tripapp.v1.usage",           // 今天呼叫 Gemini 幾次 {day, n}
  geo: "tripapp.v1.geo",               // Nominatim 查過的座標 {名稱: [緯度, 經度] 或 null（查不到）}，最多 GEO_MAX 筆
};
const MAX_TRIPS = 20;
const AI_PER_DAY = 30;
const AI_MODELS = ["gemini-3.5-flash", "gemini-flash-lite-latest", "gemini-3.5-flash-lite"];   // 前面的忙線或下架就換下一個
// 0.3：0.2 的 gemini-flash-latest 一次要 108～179 秒（使用者說很慢）；gemini-3.5-flash 思考調到 minimal 約 6 秒、店名一樣有
const AI_THINK = {"gemini-3.5-flash": {thinkingLevel: "minimal"}};
// 0.4：改用串流（SSE），回一段畫一段
const AI_API = m => `https://generativelanguage.googleapis.com/v1beta/models/${m}:streamGenerateContent?alt=sse`;




const STYLES = ["熱門景點", "美食", "親子", "自然風景", "老街／歷史", "購物", "輕鬆不趕"];
const BUDGETS = ["不限", "省錢", "普通", "寬鬆"];
const TYPES = {"景點": "🏞️", "早餐": "🥐", "午餐": "🍱", "晚餐": "🍽️", "住宿": "🛏️"};
const MEALS = ["早餐", "午餐", "晚餐"];
const COST_ROWS = [["tickets", "🎟️ 門票"], ["food", "🍴 吃飯"], ["lodging", "🛏️ 住宿"], ["fuel", "⛽ 油錢"], ["tolls", "🛣️ 過路費"]];




/* 地圖（Leaflet ＋ OpenStreetMap，不用金鑰） */
const OSM_TILES = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const OSM_ATTR = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';
const NOMINATIM = q => "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=tw&q=" + encodeURIComponent(q);
const GEO_MAX = 500;        // 座標快取最多幾筆
const GEO_FAR_KM = 8;       // 查到的點離 AI 給的超過這麼遠就不用（可能查到同名的別處；0.4 測試 30 公里時店名常對到別處的同名店，工廠改 8）
const GEO_GAP_MS = 1100;    // Nominatim 規定一秒最多查 1 次
const DAY_COLORS = ["#1a73e8", "#e8710a", "#9334e6", "#0b8043", "#d93025", "#00838f", "#795548"];   // 每天一個顏色
const FIRST_MS = 12000;    // 工廠加（0.4）：前面的模型 12 秒內沒開始回就換下一個
const DEF_START = "09:00";  // 每天出發時間預設
const dayColor = i => DAY_COLORS[i % DAY_COLORS.length];




/* ===== 小工具 ===== */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00"); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const num = (v, d = 0) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 0 ? n : d; };
const money = n => n.toLocaleString("zh-TW");
const openUrl = url => window.open(url, "_blank");
const sleep = ms => new Promise(r => setTimeout(r, ms));






function load(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function save(k, v) { localStorage.setItem(k, JSON.stringify(v)); }
const getKey = () => load(K.key, "");
const getHome = () => load(K.home, "");
const getTrips = () => { const t = load(K.trips, []); return Array.isArray(t) ? t : []; };




let toastTimer = 0;
function toast(t) {
  const el = $("#toast"); el.textContent = t; el.classList.add("on");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("on"), 2200);
}




function usage() { const u = load(K.usage, {}); return u.day === today() ? u.n || 0 : 0; }
function takeUsage() {   // 一天最多呼叫幾次（用使用者自己的免費額度）
  const n = usage();
  if (n >= AI_PER_DAY) return false;
  save(K.usage, {day: today(), n: n + 1});
  return true;
}








/* ===== 換頁（Android 返回鍵也能用） ===== */
const S = {view: "home", form: null, step: 0, maxStep: 0, plan: null, savedId: null, day: 0, err: null, busy: false, waitTimer: 0, abort: null, cut: "", lastNew: ""};




function show(view) {
  if (view !== "result" && S.abort) { S.abort.abort(); S.abort = null; }   // 排到一半按返回：停掉 AI
  S.view = view;
  document.querySelectorAll(".view").forEach(v => { v.hidden = v.dataset.view !== view; });
  if (view === "result") renderResult(true);
  else ({home: renderHome, settings: renderSettings, plan: renderPlan})[view]();
  const sc = document.querySelector(`.view[data-view="${view}"] .scroll`);
  if (sc) sc.scrollTop = 0;
  if (view === "result") setTimeout(() => mapResize(true), 0);
}
function go(view) { history.pushState({view}, ""); show(view); }
function back() { if (history.state && history.state.view && history.state.view !== "home") history.back(); else show("home"); }
window.addEventListener("popstate", e => show((e.state && e.state.view) || "home"));








/* ===== 首頁 ===== */
function renderHome() {
  const trips = getTrips();
  let h = "";
  if (!getKey()) h += `<div class="note">先到右上角 ⚙️ 設定輸入 Gemini 金鑰，才能開始規劃。</div>`;
  h += `<button class="btn block newbtn press" data-act="new">＋ 新的規劃</button>`;
  h += `<div class="label"><span>存過的行程</span><span>${trips.length} / ${MAX_TRIPS}</span></div>`;
  if (!trips.length) {
    h += `<div class="empty"><div class="big">🗺️</div><b>還沒有存過的行程</b><p>規劃完按「💾 存起來」，就會列在這裡。</p></div>`;
  } else {
    h += `<div class="list">` + trips.map(t => {
      const f = t.form || {};
      const when = f.dateMode === "date" && f.date ? f.date : "日期未定";
      return `<div class="card tripitem"><button class="open press" data-act="open" data-id="${esc(t.id)}">` +
        `<b>${esc(t.plan?.title || f.dest || "行程")}</b><span>${esc(f.dest)}・${esc(when)}・${num(f.days, 1)} 天・${num(f.people, 1)} 人</span></button>` +
        `<button class="delbtn press" data-act="del" data-id="${esc(t.id)}" aria-label="刪除">🗑️</button></div>`;
    }).join("") + `</div>`;
  }
  $("#home-body").innerHTML = h;
}




/* ===== 設定 ===== */
function renderSettings() {
  const key = getKey();
  $("#set-body").innerHTML =
    `<div class="card"><h3>🤖 Gemini 金鑰</h3>` +
    `<p class="muted small">只存在這支手機，不會上傳。到 aistudio.google.com「Get API key」免費申請。今天規劃了 ${usage()} 次（一天最多 ${AI_PER_DAY} 次）。</p>` +
    `<p>${key ? `目前的金鑰：<b class="num">•••• ${esc(key.slice(-4))}</b>` : `<span class="muted">還沒輸入金鑰</span>`}</p>` +
    `<div class="field"><input type="password" id="gem-key" autocomplete="off" placeholder="${key ? "要換金鑰才貼新的" : "貼上金鑰"}"></div>` +
    `<div class="acts"><button class="btn press" data-act="savekey">存起來</button><button class="btn ghost press" data-act="testkey">測試金鑰</button></div>` +
    `<div class="msg" id="key-msg">測試金鑰不會用掉每天的規劃次數。</div></div>` +




    `<div class="card"><h3>🏠 家的地址</h3><p class="muted small">新的規劃會從這裡出發（每次也可以改）。只存在這支手機。</p>` +
    `<div class="field"><input type="text" id="home-addr" autocomplete="off" placeholder="例如：桃園市中壢區中正路 100 號" value="${esc(getHome())}"></div>` +
    `<div class="acts"><button class="btn press" data-act="savehome">存起來</button><button class="btn ghost press" data-act="gps">📍 用目前位置</button></div>` +
    `<div class="msg" id="home-msg"></div></div>`;
}




async function testKey() {
  const typed = $("#gem-key").value.trim(), key = typed || getKey(), out = $("#key-msg");
  if (!key) { out.textContent = "先把金鑰貼進上面的格子。"; return; }
  out.textContent = "測試中…";
  try {   // 只列模型清單，不叫 Gemini 回答，不吃每天的次數（跟公車 App 一樣）
    const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", {headers: {"x-goog-api-key": key}});
    out.textContent = r.ok ? (typed ? "✅ 金鑰可以用！記得按「存起來」。" : "✅ 目前存的金鑰可以用。")
      : r.status === 400 ? "❌ 金鑰不對：重新複製一次，前後不要多空白。"
      : r.status === 403 ? "❌ 這把金鑰沒有開 Gemini 權限，或已經被停用：到 aistudio.google.com/apikey 換一把。"
      : r.status === 429 ? "⏳ 金鑰是對的，但現在查太頻繁，等一下再試。"
      : `❓ Gemini 回了 ${r.status}，等一下再試。`;
  } catch (e) {
    out.textContent = "📶 連不到 Gemini：看看有沒有網路。";
  }
}




function useGps() {
  const out = $("#home-msg");
  if (!navigator.geolocation) { out.textContent = "這支手機不能抓位置，請直接打地址。"; return; }
  out.textContent = "抓位置中…";
  navigator.geolocation.getCurrentPosition(p => {
    const v = `${p.coords.latitude.toFixed(5)},${p.coords.longitude.toFixed(5)}`;
    $("#home-addr").value = v; save(K.home, v);
    out.textContent = "✅ 已經把目前位置（座標）存成家。";
  }, e => {
    out.textContent = e.code === 1 ? "❌ 沒有位置權限：到手機設定允許這個 App 使用位置，或直接打地址。" : "❌ 抓不到位置，請到空曠的地方再試，或直接打地址。";
  }, {enableHighAccuracy: true, timeout: 15000, maximumAge: 60000});
}




/* ===== 新的規劃（一步一張卡片） ===== */
function newForm() {
  return {dest: "", dateMode: "", date: "", days: 2, people: 2, styles: [], extra: "", budget: "", origin: getHome()};
}
const STEPS = [
  {t: "① 去哪裡", sum: f => f.dest},
  {t: "② 什麼時候", sum: f => `${f.dateMode === "date" ? f.date : "還沒決定"}・${f.days} 天・${f.people} 人`},
  {t: "③ 想怎麼玩", sum: f => [f.styles.join("、"), f.extra].filter(Boolean).join("；") || "都可以"},
  {t: "④ 預算", sum: f => f.budget},
];




function renderPlan() {
  const f = S.form, cur = S.step;
  let h = "";
  STEPS.forEach((st, i) => {
    if (i !== cur && i < S.maxStep) {
      h += `<div class="qdone"><span class="v"><i>✔</i><small>${st.t.slice(2)}</small>${esc(st.sum(f))}</span>` +
        `<button class="btn ghost sm press" data-act="edit" data-i="${i}">修改</button></div>`;
    } else if (i === cur) {
      h += `<div class="card q">` + qBody(i) + `</div>`;
    } else {
      h += `<div class="qwait">${st.t}</div>`;
    }
  });
  const ready = cur >= STEPS.length;
  h += `<div class="startbox"><label class="flabel" for="origin">🏠 出發地（預設是設定裡的家，可以改）</label>` +
    `<div class="field"><input type="text" id="origin" autocomplete="off" placeholder="例如：桃園市中壢區中正路 100 號" value="${esc(f.origin)}"></div>` +
    `<button class="btn block press" data-act="start" style="margin-top:12px" ${ready ? "" : "disabled"}>開始規劃</button>` +
    (ready ? "" : `<div class="cap">四題都答完就可以開始規劃</div>`) + `</div>`;
  $("#plan-body").innerHTML = h;
  const first = document.querySelector("#plan-body .card.q input[type=text], #plan-body .card.q textarea");
  if (first && cur === 0) first.focus();
}




function qBody(i) {
  const f = S.form;
  if (i === 0) {
    return `<h3>① 去哪裡</h3><div class="field"><input type="text" id="q-dest" autocomplete="off" enterkeyhint="next" placeholder="例如：小人國、宜蘭、台南" value="${esc(f.dest)}"></div>` +
      `<div class="acts"><button class="btn press" data-act="next">下一步</button></div>`;
  }
  if (i === 1) {
    const isDate = f.dateMode === "date";
    return `<h3>② 什麼時候</h3>` +
      `<div class="seg"><button data-act="datemode" data-v="none" aria-pressed="${f.dateMode === "none"}">還沒決定</button>` +
      `<button data-act="datemode" data-v="date" aria-pressed="${isDate}">指定日期</button></div>` +
      (isDate ? `<label class="flabel" for="q-date">出發日期</label><div class="field"><input type="date" id="q-date" min="${today()}" value="${esc(f.date)}"></div>` : "") +
      stepper("天數", "days", f.days, 1, 7, "天") + stepper("幾個人", "people", f.people, 1, 20, "人") +
      `<div class="acts"><button class="btn press" data-act="next">下一步</button></div>`;
  }
  if (i === 2) {
    return `<h3>③ 想怎麼玩<small>可以多選</small></h3><div class="chips">` +
      STYLES.map(s => `<button class="chip press" data-act="style" data-v="${esc(s)}" aria-pressed="${f.styles.includes(s)}">${esc(s)}</button>`).join("") +
      `</div><label class="flabel" for="q-extra">還有什麼要補充</label>` +
      `<div class="field area"><textarea id="q-extra" rows="2" maxlength="300" placeholder="例如：有長輩不能走太多、想吃海鮮">${esc(f.extra)}</textarea></div>` +
      `<div class="acts"><button class="btn press" data-act="next">下一步</button></div>`;
  }
  return `<h3>④ 預算</h3><div class="seg">` +
    BUDGETS.map(b => `<button data-act="budget" data-v="${esc(b)}" aria-pressed="${f.budget === b}">${esc(b)}</button>`).join("") + `</div>`;
}




function stepper(label, field, v, min, max, unit) {
  return `<div class="stepper"><span>${label}</span><span class="n">` +
    `<button class="press" data-act="step" data-f="${field}" data-d="-1" ${v <= min ? "disabled" : ""} aria-label="少一">−</button>` +
    `<b>${v}</b><button class="press" data-act="step" data-f="${field}" data-d="1" ${v >= max ? "disabled" : ""} aria-label="多一">＋</button>` +
    `<span class="muted">${unit}</span></span></div>`;
}




function keepTyped() {   // 重畫前把正在打的字收起來
  const f = S.form; if (!f) return;
  const g = id => { const el = document.getElementById(id); return el ? el.value : null; };
  if (g("q-dest") != null) f.dest = g("q-dest").trim();
  if (g("q-date") != null) f.date = g("q-date");
  if (g("q-extra") != null) f.extra = g("q-extra").trim();
  if (g("origin") != null) f.origin = g("origin").trim();
}




function nextStep() {
  keepTyped();
  const f = S.form, i = S.step;
  if (i === 0 && !f.dest) { toast("先寫要去哪裡"); return; }
  if (i === 1) {
    if (!f.dateMode) { toast("選「還沒決定」或「指定日期」"); return; }
    if (f.dateMode === "date" && !f.date) { toast("選一個出發日期"); return; }
  }
  S.step = S.editing ? Math.max(S.maxStep, i + 1) : i + 1;   // 修改完回到還沒答的那題
  S.maxStep = Math.max(S.maxStep, S.step);
  S.editing = false;
  renderPlan();
}






/* ===== 呼叫 Gemini（串流：一行一個 JSON，收到一行畫一行） ===== */
const SYSTEM = [
  "你是台灣的自駕（開車）出遊規劃助手。只回 JSON Lines（一行一個 JSON 物件），不要任何其他文字。全部用繁體中文。",
  "一定要遵守：",
  "1. 不知道的不要編。不確定存在的店家、景點不要寫。",
  "1-1. 吃飯的站（早餐／午餐／晚餐）一定要寫具體店名：選在地知名、開很多年的老店或名店（你很確定真的存在、還在營業），店要在前後兩個景點附近、順路；不要寫「地區＋類型」這種沒有店名的寫法。",
  "1-2. 每個吃飯的站另外在 alt 給 1 家附近的備選店名（同樣要確定存在）；景點、住宿的 alt 留空字串。",
  "2. 你知道的門票、營業時間可能已經舊了：門票只給價格範圍，不要寫具體營業時間；在 notes 提醒以官網為準。",
  "3. 評分不要假裝有星等：不要寫幾顆星、幾分、網友評價。",
  "4. 住宿只給區域和每晚價位範圍，不要寫旅館名稱，不要假裝有即時房價。",
  "5. name 寫 Google 地圖搜得到的正式名稱（景點全名、店家全名），不要加括號說明。",
  "6. 每天的站照時間順序排；不是最後一天的話，那天最後一站是住宿（type=住宿，name 寫住宿區域，例如「礁溪溫泉區 住宿」）；最後一天不要住宿；只有 1 天就完全不要住宿。",
  "7. 開車分鐘是一般路況的估計，寫整數；金額單位新台幣元、整數，給 min～max 範圍，總人數的花費。",
  "8. why 一句話，25 字以內。",
  "9. 每一站都要給 lat、lng（WGS84 十進位度數，大約位置就好，小數 4 位）。",
  "",
  "輸出格式：JSON Lines。一個物件一定寫在同一行，寫完換行；不要 [ ]、不要 ```、不要逗號接下一行、不要其他文字。",
  "每行都有 k 欄位表示種類，照下面的順序輸出：",
  '{"k":"title","title":"行程名稱（12 字以內）"}',
  '{"k":"stop","day":1,"name":"名稱","type":"景點|早餐|午餐|晚餐|住宿","stay_min":建議停留分鐘,"why":"一句為什麼去（吃飯寫招牌菜）","alt":"吃飯的備選店名，其他留空","drive_min":從上一站開過來的分鐘（每天第 1 站：第 1 天填從出發地，之後填從前一晚住宿）,"lat":緯度,"lng":經度}',
  "（stop 一站一行：先第 1 天全部的站，照時間順序，再第 2 天…）",
  '{"k":"home","from_home_min":從出發地開到第 1 天第 1 站的分鐘,"to_home_min":最後一天最後一站開回出發地的分鐘}',
  '{"k":"lodging","area":"建議住的區域","price_min":每晚最低,"price_max":每晚最高,"why":"一句為什麼住這區"}（只有 1 天就不要這行）',
  '{"k":"costs","tickets":{"min":0,"max":0,"note":"說明"},"food":{...},"lodging":{...},"fuel":{...},"tolls":{...},"total":{"min":0,"max":0}}',
  '{"k":"notes","notes":["提醒，最多 3 條"]}',
].join("\n");




function userPrompt(f) {
  return [
    `目的地：${f.dest}`,
    `出發地（家）：${f.origin}`,
    `日期：${f.dateMode === "date" ? f.date + " 出發" : "還沒決定"}`,
    `天數：${f.days} 天`,
    `人數：${f.people} 人`,
    `想怎麼玩：${f.styles.join("、") || "都可以"}`,
    `補充：${f.extra || "沒有"}`,
    `預算：${f.budget}`,
    `交通：自己開車（一般小客車）。請規劃 ${f.days} 天的行程。`,
  ].join("\n");
}




function blankPlan() {   // 行程的樣子（存檔也是這個樣子，0.3 的舊存檔少了 lat/lng、start）
  return {title: "", fromHome: -1, toHome: -1, days: [], lodging: null, costs: null, notes: [], start: []};
}
const stopCount = P => P ? P.days.reduce((a, d) => a + (d && d.stops ? d.stops.length : 0), 0) : 0;
const inTw = (lat, lng) => Number.isFinite(lat) && Number.isFinite(lng) && lat > 20.5 && lat < 27 && lng > 117.5 && lng < 123;




function addItem(P, o, maxDay) {   // 收到 AI 的一行（已經是物件）就放進行程；看不懂回 false
  if (!o || typeof o !== "object") return false;
  const k = String(o.k || "").trim().toLowerCase();
  if (k === "title") { const t = String(o.title || o.text || "").trim(); if (t) P.title = t.slice(0, 30); return !!t; }
  if (k === "stop") {
    const name = String(o.name || "").trim(); if (!name) return false;
    const di = Math.min(Math.max(num(o.day, 1), 1), maxDay) - 1;
    while (P.days.length <= di) P.days.push({stops: []});
    const s = {name, type: TYPES[o.type] ? o.type : "景點", stay: num(o.stay_min), why: String(o.why || ""), alt: String(o.alt || "").trim(), drive: num(o.drive_min, -1)};
    const lat = Number(o.lat), lng = Number(o.lng);
    if (inTw(lat, lng)) { s.lat = Math.round(lat * 1e5) / 1e5; s.lng = Math.round(lng * 1e5) / 1e5; }
    P.days[di].stops.push(s);
    S.lastNew = di + "-" + (P.days[di].stops.length - 1);
    return true;
  }
  if (k === "home") {
    if (o.from_home_min != null) P.fromHome = num(o.from_home_min, -1);
    if (o.to_home_min != null) P.toHome = num(o.to_home_min, -1);
    return true;
  }
  if (k === "lodging") {
    if (!o.area) return false;
    P.lodging = {area: String(o.area), min: num(o.price_min), max: num(o.price_max), why: String(o.why || "")};
    return true;
  }
  if (k === "costs") {
    const range = c => ({min: num(c?.min), max: Math.max(num(c?.min), num(c?.max)), note: String(c?.note || "")});
    const costs = {};
    COST_ROWS.forEach(([c]) => { costs[c] = range(o[c]); });
    costs.total = {min: COST_ROWS.reduce((a, [c]) => a + costs[c].min, 0), max: COST_ROWS.reduce((a, [c]) => a + costs[c].max, 0)};
    P.costs = costs;
    return true;
  }
  if (k === "notes") {
    const arr = Array.isArray(o.notes) ? o.notes : o.text ? [o.text] : [];
    P.notes = P.notes.concat(arr.map(String)).slice(0, 5);
    return arr.length > 0;
  }
  return false;   // 不認得的種類：跳過
}




function parseLine(line) {   // 一行文字 → 物件陣列（看不懂就是空陣列）
  let t = line.trim().replace(/^```(json)?/i, "").replace(/```$/, "").trim().replace(/,$/, "");
  if (!t) return [];
  if (t[0] !== "{" && t[0] !== "[") { const i = t.indexOf("{"); if (i < 0) return []; t = t.slice(i); }
  try { const j = JSON.parse(t); return Array.isArray(j) ? j : [j]; } catch (e) { return []; }
}




function allObjects(text) {   // 備用：AI 沒照「一行一個」寫（例如排成好幾行），就把全文裡每個最外層的 { } 撈出來
  const out = [];
  let depth = 0, start = -1, inStr = false, escp = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (escp) escp = false; else if (c === "\\") escp = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth === 0) start = i; depth++; }
    else if (c === "}" && depth > 0) { depth--; if (depth === 0) { try { out.push(JSON.parse(text.slice(start, i + 1))); } catch (e) { /* 跳過 */ } } }
  }
  return out;
}




async function readSse(r, onText) {   // 讀 Gemini 的 SSE：每個「data: {…}」拿出文字交給 onText；回傳 finishReason
  let fin = "", buf = "", data = [];
  const flush = () => {
    if (!data.length) return;
    const raw = data.join("\n"); data = [];
    let j; try { j = JSON.parse(raw); } catch (e) { return; }
    if (j.error) throw new Error(j.error.message || "AI 回了錯誤");
    const c = (j.candidates || [])[0] || {};
    const t = (c.content?.parts || []).filter(p => !p.thought).map(p => p.text || "").join("");
    if (t) onText(t);
    if (c.finishReason) fin = c.finishReason;
  };
  const feed = chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      let line = buf.slice(0, i); buf = buf.slice(i + 1);
      if (line.endsWith("\r")) line = line.slice(0, -1);
      if (!line) flush(); else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
    }
  };
  if (r.body && r.body.getReader) {
    const rd = r.body.getReader(), dec = new TextDecoder();
    for (;;) { const {done, value} = await rd.read(); if (done) break; feed(dec.decode(value, {stream: true})); }
    feed(dec.decode());
  } else {
    feed(await r.text());   // 舊的 WebView 不能一段一段讀：整份收完再畫
  }
  feed("\n"); flush();
  return fin;
}




async function gemini(f, signal, onChange) {   // 一個模型一個模型試；有排出站就算成功（S.plan 一邊收一邊長）
  const key = getKey();
  if (!key) throw Object.assign(new Error("還沒輸入 Gemini 金鑰：先到 ⚙️ 設定輸入。"), {needKey: true});
  const bodyFor = m => JSON.stringify({
    systemInstruction: {parts: [{text: SYSTEM}]},
    contents: [{role: "user", parts: [{text: userPrompt(f)}]}],
    generationConfig: Object.assign({temperature: 0.4, maxOutputTokens: 6000},
      AI_THINK[m] ? {thinkingConfig: AI_THINK[m]} : {}),
  });
  let last = "", wait = 0;
  for (const m of AI_MODELS) {
    S.plan = blankPlan(); S.cut = ""; S.lastNew = "";
    let text = "", line = "";
    const take = ln => { let ch = false; parseLine(ln).forEach(o => { if (addItem(S.plan, o, f.days)) ch = true; }); if (ch) onChange(); };
    // 工廠加（0.4）：gemini-3.5-flash 有時要等 90 幾秒才吐第一個字（同時 lite 只要 1 秒）→ 前面的模型 FIRST_MS 內沒開始回就放棄、換下一個
    const ctl = new AbortController(), isLastModel = m === AI_MODELS[AI_MODELS.length - 1];
    let slow = false, timer = 0;
    const onOuter = () => ctl.abort();
    if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener("abort", onOuter); }
    if (!isLastModel) timer = setTimeout(() => { slow = true; ctl.abort(); }, FIRST_MS);
    try {
      const r = await fetch(AI_API(m), {method: "POST", headers: {"x-goog-api-key": key, "Content-Type": "application/json"}, body: bodyFor(m), signal: ctl.signal});
      if (!r.ok) {
        last = "HTTP " + r.status;
        // 429 要等幾秒（Retry-After 標頭，或回應裡的 RetryInfo.retryDelay「37s」），沒有就 60 秒 → 再試一次的按鈕倒數
        if (r.status === 429) {
          let s = +r.headers.get("Retry-After") || 0;
          if (!s) try { s = Math.ceil(parseFloat(JSON.stringify(await r.json()).match(/"retryDelay":"([\d.]+)s"/)?.[1]) || 0); } catch (e) { /* 沒寫 */ }
          wait = Math.max(wait, s || 60);
        }
        if ([404, 429, 500, 503].includes(r.status)) continue;
        if (r.status === 400 || r.status === 403) throw Object.assign(new Error("Gemini 金鑰不對或沒開權限：到 ⚙️ 設定重新輸入。"), {needKey: true});
        break;
      }
      const fin = await readSse(r, t => {
        clearTimeout(timer);
        text += t; line += t;
        let i;
        while ((i = line.indexOf("\n")) >= 0) { take(line.slice(0, i)); line = line.slice(i + 1); }
      });
      if (line.trim()) take(line);
      if (!stopCount(S.plan) && text.trim()) {   // 一行一個沒成功：整份再撈一次
        S.plan = blankPlan();
        allObjects(text).forEach(o => addItem(S.plan, o, f.days));
        if (stopCount(S.plan)) onChange();
      }
      if (stopCount(S.plan)) { if (fin === "MAX_TOKENS") S.cut = "太長"; return; }
      last = fin === "MAX_TOKENS" ? "太長" : text.trim() ? "格式不對" : "回了空白";
    } catch (e) {
      if (slow && !(signal && signal.aborted) && !stopCount(S.plan)) { last = "太慢"; continue; }   // 等太久：換下一個模型
      if (e.needKey || e.name === "AbortError") throw e;
      if (stopCount(S.plan)) { S.cut = "斷了"; return; }   // 回到一半斷線：留下已經排好的
      last = e.message;
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onOuter);
    }
  }
  throw Object.assign(new Error(
    wait ? `額度暫時用完（${wait} 秒）`
    : last === "太長" ? "AI 回的行程太長被截斷了（天數多時比較容易發生），再試一次，或把天數減少。"
    : last === "格式不對" || last === "回了空白" ? "AI 回的內容讀不懂，再試一次。"
    : /Failed to fetch|NetworkError|Load failed/i.test(last) ? "連不到 Gemini：看看有沒有網路。"
    : `AI 現在連不上（${last || "原因不明"}），等一下再試。`), {wait});
}




function finishPlan(P) {   // 排完：拿掉沒有站的天，補上每天出發時間
  P.days = P.days.filter(d => d && d.stops && d.stops.length);
  P.start = P.days.map((_, i) => (Array.isArray(P.start) && P.start[i]) || DEF_START);
}




async function startPlan() {
  keepTyped();
  const f = S.form;
  if (!f.origin) { toast("寫一下出發地"); return; }
  if (S.busy) return;
  S.plan = null; S.savedId = null; S.day = 0; S.err = null; S.cut = "";
  if (S.view !== "result") go("result"); else renderResult(true);
  if (!takeUsage()) {
    S.err = {msg: `今天已經規劃 ${AI_PER_DAY} 次了（一天最多 ${AI_PER_DAY} 次，免得把免費額度用光），明天再來。`, noRetry: true};
    renderResult(true); return;
  }
  const ac = new AbortController();
  S.abort = ac; S.busy = true; S.plan = blankPlan(); renderResult(true);
  try {
    await gemini(f, ac.signal, () => { if (S.view === "result" && S.abort === ac) renderResult(true); });
  } catch (e) {
    if (ac.signal.aborted) { if (S.abort === ac) S.abort = null; S.busy = false; S.plan = null; return; }   // 使用者按了返回
    S.err = {msg: e.message, needKey: !!e.needKey, wait: e.wait || 0};
    S.plan = null;
  }
  if (S.abort === ac) S.abort = null;
  S.busy = false;
  if (S.plan) {
    finishPlan(S.plan);
    if (S.cut === "太長") toast("行程太長，後面沒排完；可以把天數減少再排一次");
    else if (S.cut === "斷了") toast("AI 回到一半斷線，只排到這裡");
  }
  if (S.view === "result") renderResult(true);
  if (S.plan) geoFix(S.plan);
}




/* ===== 結果頁 ===== */
const mapSearch = q => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
function mapDir(origin, dest, points) {
  // 0.2：手機的 Google 地圖 App 不吃 api=1 的 waypoints（中繼點不見）→ 改用地圖自己分享多站路線的格式 /maps/dir/起點/站1/站2/…/終點（最多 10 個點）
  const all = [origin, ...points, dest].filter(Boolean);
  const pick = all.length <= 10 ? all : [...all.slice(0, 9), all[all.length - 1]];
  return "https://www.google.com/maps/dir/" + pick.map(x => encodeURIComponent(String(x).replace(/\//g, " "))).join("/") + "/";
}
const mins = n => n >= 60 ? `${Math.floor(n / 60)} 小時${n % 60 ? ` ${n % 60} 分` : ""}` : `${n} 分鐘`;
const drive = n => n >= 0 ? `<div class="drive">🚗 約 ${mins(n)}</div>` : "";
const rangeTxt = c => c.max <= 0 ? "0 元" : c.min === c.max ? `${money(c.min)} 元` : `${money(c.min)}～${money(c.max)} 元`;




function dayNav(i) {   // 這天全部導航：起點＝家或前一晚住宿，終點＝這天最後一站（最後一天回家）
  const P = S.plan, f = S.form, stops = P.days[i].stops.map(s => s.name);
  const prev = i > 0 ? P.days[i - 1].stops : null;
  const origin = i === 0 ? f.origin : prev[prev.length - 1].name;
  const lastDay = i === P.days.length - 1;
  const dest = lastDay ? f.origin : stops[stops.length - 1];
  const points = lastDay ? stops : stops.slice(0, -1);
  return mapDir(origin, dest, points);
}




function hotelLinks(area) {
  const f = S.form, q = encodeURIComponent(area), nights = Math.max(1, f.days - 1);
  const dated = f.dateMode === "date" && f.date;
  const cin = dated ? f.date : "", cout = dated ? addDays(f.date, nights) : "";
  return {
    booking: `https://www.booking.com/searchresults.zh-tw.html?ss=${q}&group_adults=${f.people}&no_rooms=1` + (dated ? `&checkin=${cin}&checkout=${cout}` : ""),
    agoda: `https://www.agoda.com/zh-tw/search?textToSearch=${q}&adults=${f.people}&rooms=1` + (dated ? `&checkIn=${cin}&los=${nights}` : ""),
    google: `https://www.google.com/travel/hotels?q=${encodeURIComponent(area + " 住宿")}`,
  };
}








/* ===== 地圖（Leaflet ＋ OpenStreetMap） ===== */
const M = {map: null, layer: null, markers: {}, count: 0, loading: false};
const pos = s => s.glat != null ? [s.glat, s.glng] : s.lat != null ? [s.lat, s.lng] : null;   // 先用 Nominatim 校正過的，沒有就用 AI 給的




function loadLeaflet() {   // vendor/leaflet/leaflet.js 第一次沒載到（沒網路）：有網路時再載一次
  if (window.L || M.loading) return;
  M.loading = true;
  const sc = document.createElement("script");
  sc.src = "vendor/leaflet/leaflet.js";
  sc.onload = () => { M.loading = false; if (S.view === "result") mapResize(true); };
  sc.onerror = () => { M.loading = false; sc.remove(); };
  document.head.appendChild(sc);
}




function ensureMap() {   // 沒網路或 Leaflet 沒載到：地圖區顯示「地圖要有網路」，其他照常
  const off = $("#mapoff");
  if (!window.L || navigator.onLine === false) {
    off.hidden = false;
    if (!window.L && navigator.onLine !== false) loadLeaflet();
    return null;
  }
  off.hidden = true;
  if (!M.map) {
    M.map = L.map("map", {zoomControl: true, attributionControl: true}).setView([23.7, 120.9], 7);
    M.map.attributionControl.setPrefix(false);
    L.tileLayer(OSM_TILES, {maxZoom: 19, attribution: OSM_ATTR, referrerPolicy: "strict-origin-when-cross-origin"}).addTo(M.map);
    M.layer = L.layerGroup().addTo(M.map);
  }
  return M.map;
}




function drawMap(fit) {   // 排的時候畫全部的天；結果頁只畫目前那一天。點跟點之間用虛線，每天一個顏色
  const map = ensureMap(); if (!map) return;
  M.layer.clearLayers(); M.markers = {}; M.count = 0;
  const P = S.plan; if (!P) return;
  const cur = Math.min(S.day, Math.max(0, P.days.length - 1)), pts = [];
  P.days.forEach((d, di) => {
    if (!d || !d.stops || (!S.busy && di !== cur)) return;
    const color = dayColor(di), line = [];
    d.stops.forEach((s, i) => {
      const p = pos(s); if (!p) return;
      line.push(p); pts.push(p);
      const mk = L.marker(p, {
        icon: L.divIcon({className: "pin", html: `<span style="background:${color}">${i + 1}</span>`, iconSize: [30, 30], iconAnchor: [15, 15]}),
        title: s.name, keyboard: false, riseOnHover: true,
      }).addTo(M.layer);
      mk.on("click", () => focusCard(di, i));
      M.markers[di + "-" + i] = mk;
    });
    if (line.length > 1) L.polyline(line, {color, weight: 3, opacity: .9, dashArray: "6 8", interactive: false}).addTo(M.layer);
  });
  M.count = pts.length;
  if (fit && pts.length) {
    if (pts.length === 1) map.setView(pts[0], Math.max(map.getZoom(), 13));
    else map.fitBounds(pts, {padding: [36, 36], maxZoom: 15});
  }
}




function mapResize(fit) {   // 畫面大小變了（換頁、拉面板、轉向）要叫 Leaflet 重新量
  if (S.view !== "result") return;
  const map = ensureMap();
  if (map) map.invalidateSize({pan: false});
  drawMap(fit);
}
window.addEventListener("online", () => { if (S.view === "result") mapResize(true); geoPump(); });
window.addEventListener("offline", () => { if (S.view === "result") ensureMap(); });
window.addEventListener("resize", () => { clearTimeout(M.rt); M.rt = setTimeout(() => { if (M.map && S.view === "result") M.map.invalidateSize({pan: false}); }, 150); });




function flashEl(el) { if (!el) return; el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }




function focusStop(di, i) {   // 點卡片：地圖移到那一點
  const s = S.plan?.days[di]?.stops[i]; if (!s) return;
  flashEl(document.getElementById(`stop-${di}-${i}`) || document.getElementById(`row-${di}-${i}`));
  const p = pos(s);
  if (!M.map || !p) { if (!p && M.map) toast("這一站還沒有位置"); return; }
  const rb = $("#rbody"), mh = $("#mapbox").offsetHeight;
  if (innerWidth < 720 && mh < rb.clientHeight * .25) setMapH(.4);   // 面板拉太高看不到地圖：放回一半
  M.map.flyTo(p, Math.max(M.map.getZoom(), 14), {duration: .6});
  const el = M.markers[di + "-" + i]?.getElement();
  if (el) { el.classList.add("on"); setTimeout(() => el.classList.remove("on"), 1400); }
}




function focusCard(di, i) {   // 點地圖上的點：面板捲到那張卡片
  const el = document.getElementById(`stop-${di}-${i}`) || document.getElementById(`row-${di}-${i}`);
  const sc = $("#res-scroll"); if (!el || !sc) return;
  const top = sc.scrollTop + el.getBoundingClientRect().top - sc.getBoundingClientRect().top - 12;
  sc.scrollTo({top: Math.max(0, top), behavior: "smooth"});
  flashEl(el);
}




/* 面板往上拉／往下拉（Fold8 摺起來才有；打開是左右並排） */
function setMapH(r) {   // r＝地圖佔的比例
  $("#rbody").style.setProperty("--maph", (r * 100).toFixed(1) + "%");
  setTimeout(() => M.map && M.map.invalidateSize({pan: false}), 280);
}
(function panelDrag() {
  const grab = $("#grab"), rb = $("#rbody"), mb = $("#mapbox");
  let on = false, moved = false, y0 = 0, h0 = 0, raf = 0;
  grab.addEventListener("pointerdown", e => {
    if (innerWidth >= 720) return;
    on = true; moved = false; y0 = e.clientY; h0 = mb.offsetHeight;
    grab.setPointerCapture(e.pointerId); rb.classList.add("dragging");
  });
  grab.addEventListener("pointermove", e => {
    if (!on) return;
    const dy = e.clientY - y0, H = rb.clientHeight;
    if (Math.abs(dy) > 5) moved = true;
    const h = Math.min(H * .72, Math.max(H * .08, h0 + dy));
    rb.style.setProperty("--maph", (h / H * 100).toFixed(1) + "%");
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; M.map && M.map.invalidateSize({pan: false}); });
  });
  const end = () => {
    if (!on) return;
    on = false; rb.classList.remove("dragging");
    const r = mb.offsetHeight / rb.clientHeight;
    if (!moved) { setMapH(r > .25 ? .08 : .4); return; }   // 點一下：拉上去／放回來
    setMapH([.08, .4, .72].reduce((a, b) => Math.abs(b - r) < Math.abs(a - r) ? b : a));
  };
  grab.addEventListener("pointerup", end);
  grab.addEventListener("pointercancel", end);
})();




/* ===== 座標校正（Nominatim：一秒最多 1 次、查過的存起來） ===== */
const G = {q: [], busy: false, last: 0, dirty: null};
function geoCache() { const c = load(K.geo, {}); return c && typeof c === "object" && !Array.isArray(c) ? c : {}; }
function geoPut(name, v) {
  const c = geoCache();
  delete c[name]; c[name] = v;   // 放到最後面（最新）
  const ks = Object.keys(c);
  ks.slice(0, Math.max(0, ks.length - GEO_MAX)).forEach(k => delete c[k]);   // 超過 500 筆刪最舊的
  try { save(K.geo, c); } catch (e) { /* 手機空間不夠就不存 */ }
}
const geoName = s => s.type === "住宿" ? s.name.replace(/\s*住宿$/, "").trim() || s.name : s.name;
function km(a, b) {
  const r = x => x * Math.PI / 180, dLat = r(b[0] - a[0]), dLng = r(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a[0])) * Math.cos(r(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}
function applyGeo(s, hit) {   // hit＝[緯度, 經度] 或 null；用了回 true
  if (!Array.isArray(hit) || !inTw(hit[0], hit[1])) return false;   // 查不到：留 AI 的位置
  if (s.lat != null && km([s.lat, s.lng], hit) > GEO_FAR_KM) return false;   // 離 AI 給的太遠：可能是同名的別處
  s.glat = hit[0]; s.glng = hit[1];
  return true;
}




function geoFix(P) {   // 畫完以後背後查；舊存檔沒有 lat/lng 也在這裡補
  const c = geoCache();
  let changed = false;
  P.days.forEach(d => d.stops.forEach(s => {
    if (s.glat != null) return;
    const nm = geoName(s);
    if (Object.prototype.hasOwnProperty.call(c, nm)) { if (applyGeo(s, c[nm])) changed = true; return; }
    if (!G.q.some(j => j.s === s)) G.q.push({s, nm, P});
  }));
  if (changed) geoChanged(P);
  geoPump();
}




async function geoPump() {   // 排隊一個一個查
  if (G.busy) return;
  G.busy = true;
  while (G.q.length && navigator.onLine !== false) {
    const job = G.q.shift(), c = geoCache();
    if (Object.prototype.hasOwnProperty.call(c, job.nm)) { if (applyGeo(job.s, c[job.nm])) geoChanged(job.P); continue; }
    const w = G.last + GEO_GAP_MS - Date.now();
    if (w > 0) await sleep(w);
    G.last = Date.now();
    try {
      const r = await fetch(NOMINATIM(job.nm), {referrerPolicy: "strict-origin-when-cross-origin"});
      if (!r.ok) continue;   // 忙線或被擋：這次先不查，留 AI 的位置
      const j = await r.json(), hit = Array.isArray(j) && j[0] ? [Number(j[0].lat), Number(j[0].lon)] : null;
      const ok = hit && inTw(hit[0], hit[1]);
      geoPut(job.nm, ok ? [Math.round(hit[0] * 1e5) / 1e5, Math.round(hit[1] * 1e5) / 1e5] : null);
      if (ok && applyGeo(job.s, geoCache()[job.nm])) geoChanged(job.P);
    } catch (e) {
      G.q.unshift(job);   // 網路斷了：放回去，有網路再查
      break;
    }
  }
  G.busy = false;
  if (G.dirty) { const P = G.dirty; G.dirty = null; keepSaved(P); }
}




function geoChanged(P) {   // 有點換了位置：重畫地圖；原本這天沒有點的話順便移過去
  G.dirty = P;
  if (P !== S.plan || S.busy || S.view !== "result") return;
  const before = M.count;
  drawMap(false);
  if (!before && M.count) drawMap(true);
}




function keepSaved(P) {   // 存過的行程：校正好的座標、改過的出發時間一起存回去（下次打開不用再查）
  if (!S.savedId || P !== S.plan) return;
  const trips = getTrips(), t = trips.find(x => x.id === S.savedId);
  if (!t) return;
  t.plan = P;
  try { save(K.trips, trips); } catch (e) { /* 空間不夠就算了 */ }
}




/* 每站的時間：第一站從當天出發時間算（預設 09:00），改了出發時間就重算，不用再問 AI */
const hm = t => { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ""); return m ? +m[1] * 60 + +m[2] : hm(DEF_START); };
const clock = n => { n = ((Math.round(n) % 1440) + 1440) % 1440; return `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`; };
const startOf = (P, d) => Array.isArray(P.start) && /^\d{1,2}:\d{2}$/.test(P.start[d] || "") ? P.start[d] : DEF_START;
function dayTimes(P, d) {
  let t = hm(startOf(P, d));
  return P.days[d].stops.map((s, i) => {
    const dr = i === 0 && d === 0 && P.fromHome >= 0 ? P.fromHome : s.drive;
    const a = t + Math.max(0, dr), b = a + (s.type === "住宿" ? 0 : s.stay);
    t = b;
    return {a, b};
  });
}
function setStart(v) {
  const P = S.plan; if (!P || !/^\d{1,2}:\d{2}$/.test(v)) return;
  if (!Array.isArray(P.start)) P.start = [];
  P.start[S.day] = v;
  keepSaved(P);
  renderResult(false);
}




function renderLive(box) {   // AI 一邊想，面板一邊一站一站出來（不讓人對著空白畫面等）
  const P = S.plan, f = S.form;
  $("#res-title").textContent = P && P.title ? P.title : "規劃中";
  const n = stopCount(P);
  let h = `<div class="ptitle"><b>排每一天</b><span>${esc(f.dest)}・${f.days} 天・AI 一邊想一邊排</span></div>`;
  (P ? P.days : []).forEach((d, di) => {
    if (!d || !d.stops.length) return;
    const color = dayColor(di);
    h += `<div class="dayh"><i style="background:${color}"></i>第 ${di + 1} 天・${d.stops.length} 站</div><div class="srows">` +
      d.stops.map((s, i) => `<div class="srow${S.lastNew === `${di}-${i}` ? " new" : ""}" id="row-${di}-${i}" data-act="focus" data-d="${di}" data-i="${i}">` +
        `<span class="no" style="background:${color}">${i + 1}</span><span class="ic">${TYPES[s.type]}</span><span class="nm">${esc(s.name)}</span></div>`).join("") + `</div>`;
  });
  h += `<div class="srow thinking"><span class="spin"></span>${n ? "正在想下一站…" : "正在想第一站…"}</div>`;
  box.innerHTML = h;
  const sc = $("#res-scroll");
  sc.scrollTop = sc.scrollHeight;   // 新的一站一直看得到
}




function renderResult(fit) {
  const box = $("#res-body"), P = S.plan, f = S.form;
  clearInterval(S.waitTimer);
  if (S.busy) { renderLive(box); drawMap(true); return; }
  if (S.err) {
    $("#res-title").textContent = "沒有規劃成功";
    box.innerHTML = `<div class="empty"><div class="big">😵</div><b>沒有規劃成功</b><p>${esc(S.err.msg)}</p><div class="btns">` +
      (S.err.needKey ? `<button class="btn press" data-act="go-settings">到 ⚙️ 設定</button>`
        : S.err.noRetry ? "" : `<button class="btn press" data-act="retry" id="retry-btn">再試一次</button>`) +
      `<button class="btn ghost press" data-act="replan">回去修改</button></div></div>`;
    if (S.err.wait > 0) countdown(S.err.wait);
    drawMap(false);
    return;
  }
  if (!P || !P.days.length) { box.innerHTML = ""; drawMap(false); return; }




  $("#res-title").textContent = P.title || f.dest;
  const n = P.days.length, d = Math.min(S.day, n - 1), stops = P.days[d].stops, times = dayTimes(P, d);
  S.day = d;
  let h = "";
  if (n > 1) h += `<div class="seg daytabs">` + P.days.map((_, i) => `<button data-act="day" data-i="${i}" aria-pressed="${i === d}">第 ${i + 1} 天</button>`).join("") + `</div>`;
  h += `<div class="dstart"><label for="dstart">🕘 ${n > 1 ? `第 ${d + 1} 天` : "這天"}出發時間</label>` +
    `<input type="time" id="dstart" class="num" value="${esc(startOf(P, d))}" step="300"></div>`;
  h += `<button class="btn block navall press" data-act="url" data-u="${esc(dayNav(d))}">🧭 這天全部導航</button>`;
  h += `<div class="endpt">${d === 0 ? "🏠 從家出發" : "🛏️ 從前一晚住宿出發"}</div>`;
  stops.forEach((s, i) => {
    const dr = i === 0 && d === 0 && P.fromHome >= 0 ? P.fromHome : s.drive, tm = times[i];
    h += drive(dr);
    h += `<div class="card stopc${s.type === "住宿" ? " lodge" : ""}" id="stop-${d}-${i}" data-act="focus" data-d="${d}" data-i="${i}">` +
      `<span class="no" style="background:${dayColor(d)}">${i + 1}</span>` +
      `<div class="nm"><span class="ic">${TYPES[s.type]}</span>${esc(s.name)}</div>` +
      `<div class="time num">${s.type === "住宿" ? `約 ${clock(tm.a)} 到` : `${clock(tm.a)}～${clock(tm.b)}`}</div>` +
      `<div class="meta">${esc(s.type)}${s.type !== "住宿" && s.stay > 0 ? `・建議停留約 ${mins(s.stay)}` : ""}</div>` +
      `<div class="why">${esc(s.why)}</div>` +
      (s.alt ? `<div class="meta">備選：${esc(s.alt)}</div>` : "") +
      `<div class="acts"><button class="btn ghost sm press" data-act="url" data-u="${esc(mapSearch(s.name))}">🗺️ 地圖</button>` +
      (s.alt ? `<button class="btn ghost sm press" data-act="url" data-u="${esc(mapSearch(s.alt))}">🗺️ 備選</button>` : "") +
      (MEALS.includes(s.type) ? `<button class="btn ghost sm press" data-act="url" data-u="${esc(mapSearch((i > 0 ? stops[i - 1].name : s.name) + " 附近 美食"))}">🍴 附近找吃的</button>` : "") +
      `</div></div>`;
  });
  if (d === n - 1) h += drive(P.toHome) + `<div class="endpt">🏠 回到家</div>`;




  if (P.lodging) {
    const L = hotelLinks(P.lodging.area);
    h += `<div class="label"><span>🛏️ 住宿建議</span></div><div class="card"><h3>${esc(P.lodging.area)}</h3>` +
      (P.lodging.max > 0 ? `<p>每晚約 <b class="num">${esc(rangeTxt(P.lodging))}</b>（估計，不是即時房價）</p>` : "") +
      (P.lodging.why ? `<p class="muted small">${esc(P.lodging.why)}</p>` : "") +
      `<div class="acts"><button class="btn ghost sm press" data-act="url" data-u="${esc(L.booking)}">Booking</button>` +
      `<button class="btn ghost sm press" data-act="url" data-u="${esc(L.agoda)}">Agoda</button>` +
      `<button class="btn ghost sm press" data-act="url" data-u="${esc(L.google)}">Google 飯店</button></div></div>`;
  }
  if (P.costs) {
    h += `<div class="label"><span>💰 花費估算（${f.people} 人、${n} 天）</span></div><div class="card"><table class="costs">` +
      COST_ROWS.map(([k, t]) => `<tr><td>${t}${P.costs[k].note ? `<small>${esc(P.costs[k].note)}</small>` : ""}</td><td>${esc(rangeTxt(P.costs[k]))}</td></tr>`).join("") +
      `<tr class="total"><td>合計</td><td>${esc(rangeTxt(P.costs.total))}</td></tr></table>` +
      `<div class="grayline">門票、營業時間、價格請到官網確認</div></div>`;
  }
  if (P.notes.length) h += `<div class="label"><span>📝 提醒</span></div><div class="card"><ul class="notes">${P.notes.map(t => `<li>${esc(t)}</li>`).join("")}</ul></div>`;
  h += `<div class="resacts"><button class="btn press" data-act="savetrip" ${S.savedId ? "disabled" : ""}>${S.savedId ? "✔ 已存" : "💾 存起來"}</button>` +
    `<button class="btn ghost press" data-act="replan">🔄 重新規劃</button></div>`;




  box.innerHTML = h;
  drawMap(fit);
}




function countdown(sec) {   // 429：再試一次的按鈕倒數
  let left = sec;
  const tick = () => {
    const b = $("#retry-btn"); if (!b) { clearInterval(S.waitTimer); return; }
    if (left <= 0) { b.disabled = false; b.textContent = "再試一次"; clearInterval(S.waitTimer); return; }
    b.disabled = true; b.textContent = `再試一次（${left} 秒）`; left--;
  };
  tick(); S.waitTimer = setInterval(tick, 1000);
}




function saveTrip() {
  if (!S.plan || S.savedId) return;
  const trips = getTrips();
  if (trips.length >= MAX_TRIPS) { toast(`最多存 ${MAX_TRIPS} 份，先到首頁刪掉一份`); return; }
  const id = "t" + Date.now().toString(36);
  trips.unshift({id, savedAt: Date.now(), form: S.form, plan: S.plan});
  try { save(K.trips, trips); } catch (e) { toast("手機空間不夠，存不起來"); return; }
  S.savedId = id; renderResult(false); toast("💾 存起來了");
}




function openTrip(t) {   // 存過的行程（0.3 的舊存檔也能開：沒有 lat/lng 就背後用 Nominatim 補）
  const P = Object.assign(blankPlan(), t.plan || {});
  P.days = (Array.isArray(P.days) ? P.days : []).filter(d => d && Array.isArray(d.stops) && d.stops.length);
  P.notes = Array.isArray(P.notes) ? P.notes : [];
  finishPlan(P);
  S.form = Object.assign(newForm(), t.form); S.plan = P; S.savedId = t.id; S.day = 0; S.err = null; S.busy = false;
  go("result");
  geoFix(P);
}




/* ===== 按鈕 ===== */
document.addEventListener("click", e => {
  const link = e.target.closest(".leaflet-container a[href^='http']");   // 地圖右下角「© OpenStreetMap」的連結：用外面的瀏覽器開，不要把 App 換掉
  if (link) { e.preventDefault(); openUrl(link.href); return; }
  const b = e.target.closest("[data-act]"); if (!b || b.disabled) return;
  const a = b.dataset.act, f = S.form;
  switch (a) {
    case "back": back(); break;
    case "go-settings": go("settings"); break;
    case "new": S.form = newForm(); S.step = 0; S.maxStep = 0; S.editing = false; go("plan"); break;
    case "open": {
      const t = getTrips().find(x => x.id === b.dataset.id); if (!t) return;
      openTrip(t); break;
    }
    case "del": {
      const t = getTrips().find(x => x.id === b.dataset.id); if (!t) return;
      if (!confirm(`刪掉「${t.plan?.title || t.form?.dest || "行程"}」？`)) return;
      save(K.trips, getTrips().filter(x => x.id !== t.id)); renderHome(); toast("刪掉了"); break;
    }
    case "savekey": {
      const v = $("#gem-key").value.trim();
      if (!v) { $("#key-msg").textContent = "先把金鑰貼進上面的格子。"; return; }
      save(K.key, v); renderSettings(); $("#key-msg").textContent = "✅ 存起來了。"; break;
    }
    case "testkey": testKey(); break;
    case "savehome": save(K.home, $("#home-addr").value.trim()); $("#home-msg").textContent = "✅ 存起來了。"; break;
    case "gps": useGps(); break;
    case "next": nextStep(); break;
    case "edit": keepTyped(); S.step = +b.dataset.i; S.editing = true; renderPlan(); break;
    case "datemode": keepTyped(); f.dateMode = b.dataset.v; if (f.dateMode === "date" && !f.date) f.date = addDays(today(), 7); renderPlan(); break;
    case "step": {
      keepTyped();
      const k = b.dataset.f, lim = k === "days" ? [1, 7] : [1, 20];
      f[k] = Math.min(lim[1], Math.max(lim[0], f[k] + +b.dataset.d)); renderPlan(); break;
    }
    case "style": {
      keepTyped();
      const v = b.dataset.v; f.styles = f.styles.includes(v) ? f.styles.filter(x => x !== v) : STYLES.filter(s => s === v || f.styles.includes(s));
      renderPlan(); break;
    }
    case "budget": keepTyped(); f.budget = b.dataset.v; S.step = S.maxStep = STEPS.length; S.editing = false; renderPlan(); break;
    case "start": startPlan(); break;
    case "retry": startPlan(); break;
    case "replan": {
      keepTyped(); S.plan = null; S.err = null; S.savedId = null; S.step = S.maxStep = STEPS.length; S.editing = false;
      if (history.state?.view === "result") history.replaceState({view: "plan"}, ""); show("plan"); break;
    }
    case "day": S.day = +b.dataset.i; renderResult(true); $("#res-scroll").scrollTop = 0; break;
    case "focus": focusStop(+b.dataset.d, +b.dataset.i); break;
    case "url": openUrl(b.dataset.u); break;
    case "savetrip": saveTrip(); break;
  }
});
document.addEventListener("change", e => {   // 結果頁改出發時間：重算每站時間
  if (e.target.id === "dstart") setStart(e.target.value);
});
document.addEventListener("keydown", e => {   // 去哪裡那格按 Enter = 下一步
  if (e.key === "Enter" && e.target.id === "q-dest") { e.preventDefault(); nextStep(); }
});




history.replaceState({view: "home"}, "");
show("home");
$("#ver").textContent = `開車版・${VERSION}` + (location.pathname.includes("/beta/") ? "・測試版" : "");




/* ===== 工廠加的 ===== */
// 裝在 App 外殼裡時，window.open 改叫外殼用手機的 App 開（Google 地圖、瀏覽器）；一般瀏覽器照舊
if (window.TripBridge) window.open = url => { window.TripBridge.open(String(url)); return null; };
// 鍵盤收起、畫面大小改變時，把被瀏覽器捲走的外框拉回原位（公車手機版 1.22 同一個問題）
function fixShift() {
  if (window.scrollY) window.scrollTo(0, 0);
  for (const el of [document.documentElement, document.body, ...document.querySelectorAll(".app, .screen, .view")])
    if (el.scrollTop || el.scrollLeft) { el.scrollTop = 0; el.scrollLeft = 0; }
}
window.visualViewport?.addEventListener("resize", () => setTimeout(fixShift, 50));
document.addEventListener("focusout", () => setTimeout(fixShift, 300));
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
