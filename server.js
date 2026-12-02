'use strict';
// Ajan Ofisi sunucusu: bağımlılıksız Node.js. Google Antigravity CLI (agy acp) ile çalışır. Yalnızca 127.0.0.1 dinler.
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = __dirname;
const CFG = JSON.parse(fs.readFileSync(path.join(ROOT, 'ofis.config.json'), 'utf8'));
const PORT = Number(process.env.OFIS_PORT) || (CFG.ofis && CFG.ofis.port) || 4747;
const PUBLIC = path.join(ROOT, 'public');
const VERI = process.env.OFIS_VERI ? path.resolve(process.env.OFIS_VERI) : path.join(ROOT, 'veri');
const PROJELER = path.join(ROOT, 'projeler');
const TASKS_FILE = path.join(VERI, 'gorevler.json');
const USAGE_FILE = path.join(VERI, 'kullanim.json');
fs.mkdirSync(VERI, { recursive: true });
fs.mkdirSync(PROJELER, { recursive: true });

// ---------- Yol yardımcıları ----------
const normPath = (p) => {
  const r = path.resolve(String(p || ''));
  return process.platform === 'win32' ? r.toLowerCase() : r;
};
const inside = (child, parent) => {
  const rel = path.relative(normPath(parent), normPath(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// ---------- Modeller (Google Antigravity) ----------
function classifyModel(id, tamAd) {
  const s = String(id || '').toLowerCase();
  const label = String(tamAd || id || '');
  let sinif = 'balanced';
  let aciklama = label;
  if (s.includes('orchestrator')) {
    sinif = 'orch';
    aciklama = 'Planlayıcı + yürütücü orkestrasyon';
  } else if (s.startsWith('claude-opus')) {
    sinif = 'claude';
    aciklama = 'Claude Opus (en güçlü ortak model)';
  } else if (s.startsWith('claude-sonnet')) {
    sinif = 'claude';
    aciklama = 'Claude Sonnet (dengeli ortak model)';
  } else if (s.includes('neon')) {
    sinif = 'ultra';
    aciklama = 'En yüksek muhakeme derinliği';
  } else if (s.includes('carbon') || s.includes('3.1-pro')) {
    sinif = 'pro';
    aciklama = 'Güçlü mimari ve karmaşık işler';
  } else if (s.includes('hydrogen-low') || s.includes('hydrogen-medium') || s.includes('flash')) {
    sinif = 'fast';
    aciklama = 'Hızlı ve ekonomik günlük kodlama';
  } else if (s.includes('hydrogen') || s.includes('argon')) {
    sinif = 'balanced';
    aciklama = 'Tüm planlarda kullanılabilir dengeli model';
  }
  let ad = label
    .replace(/^Gemini\s+/i, '')
    .replace(/^Claude\s+/i, '')
    .replace(/^Orchestrator\s*\(([^)]+)\)/i, 'Orch. $1')
    .replace(/\s*\(([^)]+)\)/g, ' $1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!ad) ad = id;
  return { id, ad, tamAd: label, sinif, aciklama };
}

const FALLBACK_MODELS = [
  classifyModel('gemini-4-hydrogen-low', 'Gemini 4 Hydrogen (Low)'),
  classifyModel('gemini-4-hydrogen-medium', 'Gemini 4 Hydrogen (Medium)'),
  classifyModel('gemini-4-hydrogen-high', 'Gemini 4 Hydrogen (High)'),
  classifyModel('gemini-4-hydrogen-xhigh', 'Gemini 4 Hydrogen (XHigh)'),
  classifyModel('gemini-4-carbon-medium', 'Gemini 4 Carbon (Medium)'),
  classifyModel('gemini-4-carbon-high', 'Gemini 4 Carbon (High)'),
  classifyModel('gemini-4-neon-medium', 'Gemini 4 Neon (Medium)'),
  classifyModel('gemini-4-neon-high', 'Gemini 4 Neon (High)'),
  classifyModel('gemini-4-neon-xhigh', 'Gemini 4 Neon (XHigh)'),
  classifyModel('gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'),
  classifyModel('gemini-pro-orchestrator', 'Orchestrator (Carbon)'),
  classifyModel('claude-sonnet-5-5-medium', 'Claude Sonnet 5.5 (Medium)'),
  classifyModel('claude-opus-5-5-medium', 'Claude Opus 5.5 (Medium)'),
];

let modelCatalog = [...FALLBACK_MODELS];
const validModelId = (m) => !!m && modelCatalog.some((x) => x.id === m);

// ---------- Çalışanlar ----------
const CEO_ID = 'genel-mudur';
const PICKUP_MS = Number((CFG.ofis && CFG.ofis.gorevAlmaEnFazla) ?? 30000);
const MODEL_DEFAULT_CFG = (CFG.varsayilan && CFG.varsayilan.model) || 'gemini-4-hydrogen-high';
const TOOLS_DEFAULT = (CFG.varsayilan && CFG.varsayilan.araclar) || ['read_file', 'find_by_name', 'grep_search', 'list_dir'];
const FORBIDDEN = (CFG.yasakKlasorler || []).map((p) => normPath(path.resolve(ROOT, p)));

// Panelden eklenen ajanlar/ekipler veri klasöründe tutulur (ofis.config.json'a dokunulmaz).
const EXTRA_FILE = path.join(VERI, 'ofis-ek.json');
let extra = { ekipler: [], calisanlar: [] };
try { extra = { ekipler: [], calisanlar: [], ...JSON.parse(fs.readFileSync(EXTRA_FILE, 'utf8')) }; } catch {}
const saveExtra = () => { try { fs.writeFileSync(EXTRA_FILE, JSON.stringify(extra, null, 1)); } catch (e) { console.error('Ajan listesi yazılamadı:', e.message); } };
const allEkipler = () => [...CFG.ekipler, ...extra.ekipler];

// Model ayarları (panelden değiştirilir): veri/modeller.json
const MODELS_FILE = path.join(VERI, 'modeller.json');
let modelOv = { varsayilan: null, ajanlar: {}, ...readJson(MODELS_FILE, {}) };
if (!modelOv.ajanlar || typeof modelOv.ajanlar !== 'object') modelOv.ajanlar = {};
if (!validModelId(modelOv.varsayilan)) modelOv.varsayilan = null;
const saveModels = () => { try { fs.writeFileSync(MODELS_FILE, JSON.stringify(modelOv, null, 1)); } catch (e) { console.error('Model ayarı yazılamadı:', e.message); } };
const resolveModel = (preferred) => {
  if (validModelId(preferred)) return preferred;
  if (validModelId(modelOv.varsayilan)) return modelOv.varsayilan;
  if (validModelId(MODEL_DEFAULT_CFG)) return MODEL_DEFAULT_CFG;
  return modelCatalog[0].id;
};
const defaultModel = () => resolveModel(modelOv.varsayilan || MODEL_DEFAULT_CFG);
const ceoModel = () => resolveModel(validModelId(modelOv.ajanlar[CEO_ID]) ? modelOv.ajanlar[CEO_ID] : (CFG.genelMudur && CFG.genelMudur.model));
const fastModel = () => {
  for (const id of ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-3.8-flash-medium', 'gemini-3.6-flash-medium']) {
    if (validModelId(id)) return id;
  }
  const fast = modelCatalog.find((m) => m.sinif === 'fast');
  return fast ? fast.id : defaultModel();
};

const workers = new Map();
function rebuildWorkers() {
  workers.clear();
  const list = [...CFG.calisanlar.map((c) => ({ ...c, dinamik: false })), ...extra.calisanlar.map((c) => ({ ...c, dinamik: true }))];
  for (const c of list) {
    const folder = path.resolve(ROOT, c.klasor || path.join('calisanlar', c.id));
    if (FORBIDDEN.some((f) => inside(folder, f))) {
      console.error(`[HATA] ${c.id}: klasör yasak klasörler listesinde, atlandı.`);
      continue;
    }
    if (!fs.existsSync(path.join(folder, 'GEMINI.md')) && !fs.existsSync(path.join(folder, 'AGENTS.md'))) {
      console.error(`[UYARI] ${c.id}: ${folder} içinde GEMINI.md veya AGENTS.md yok (iş tanımı olmayan çalışan).`);
    }
    const chosenModel = validModelId(modelOv.ajanlar[c.id]) ? modelOv.ajanlar[c.id] : resolveModel(c.model || defaultModel());
    workers.set(c.id, {
      ...c,
      folder,
      model: chosenModel,
      tools: c.araclarTam ? [...(c.araclar || [])] : [...new Set([...TOOLS_DEFAULT, ...(c.araclar || [])])],
    });
  }
}
rebuildWorkers();

// ---------- Antigravity CLI yolu ----------
function findAgy() {
  const ok = (p) => { try { return !!p && fs.existsSync(p) && fs.statSync(p).isFile(); } catch { return false; } };
  if (ok(process.env.AGY_PATH)) return process.env.AGY_PATH;
  if (CFG.agyPath && CFG.agyPath !== 'auto' && ok(CFG.agyPath)) return CFG.agyPath;
  const exe = process.platform === 'win32' ? 'agy.exe' : 'agy';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && ok(path.join(dir, exe))) return path.join(dir, exe);
  }
  const home = os.homedir();
  const fixed = [
    path.join(home, '.gemini', 'bin', exe),
    path.join(home, '.local', 'bin', exe),
    path.join(home, '.antigravity', 'bin', exe),
  ];
  if (process.platform === 'win32' && process.env.LOCALAPPDATA) {
    fixed.push(
      path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity', 'bin', exe),
      path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity CLI', exe)
    );
  }
  for (const p of fixed) if (ok(p)) return p;
  return null;
}
const AGY = findAgy();

const STRIP_ENV_EXACT = new Set([
  'ANTIGRAVITY_AGENT',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_TRAJECTORY_ID',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_SOURCE_METADATA',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_LS_VERSION',
  'ANTIGRAVITY_AGENTAPI_EXE',
  'ANTIGRAVITY_VSCODE_HOST',
]);
function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (STRIP_ENV_EXACT.has(k)) delete env[k];
  }
  return env;
}

function loadLiveModels() {
  if (!AGY) return;
  let child;
  try {
    child = spawn(AGY, ['models'], { cwd: ROOT, env: cleanEnv(), stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  } catch { return; }
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => (out += d));
  child.on('close', (code) => {
    if (code !== 0 || !out.trim()) return;
    const parsed = [];
    const seen = new Set();
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const tab = line.indexOf('\t');
      let id = '', tamAd = '';
      if (tab > 0) {
        id = line.slice(0, tab).trim();
        tamAd = line.slice(tab + 1).trim();
      } else {
        const m = line.match(/^([a-z0-9][a-z0-9._-]+)\s{2,}(.+)$/i);
        if (!m) continue;
        id = m[1].trim();
        tamAd = m[2].trim();
      }
      if (!id || seen.has(id) || /\s/.test(id)) continue;
      seen.add(id);
      parsed.push(classifyModel(id, tamAd || id));
    }
    if (!parsed.length) return;
    modelCatalog = parsed;
    if (modelOv.varsayilan && !validModelId(modelOv.varsayilan)) modelOv.varsayilan = null;
    for (const [k, v] of Object.entries(modelOv.ajanlar)) {
      if (!validModelId(v)) delete modelOv.ajanlar[k];
    }
    rebuildWorkers();
    broadcastSoon();
  });
}
loadLiveModels();

// ---------- Kayıtlar ----------
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
let tasks = readJson(TASKS_FILE, []);
let usage = readJson(USAGE_FILE, { days: {} });
for (const t of tasks) {
  if (['bekliyor', 'planlaniyor', 'calisiyor'].includes(t.durum)) {
    t.durum = 'durduruldu';
    for (const s of t.adimlar || []) if (['bekliyor', 'calisiyor'].includes(s.durum)) s.durum = 'durduruldu';
  }
}
let taskSeq = tasks.reduce((m, t) => Math.max(m, t.id || 0), 0);

// ---------- Projeler: mevcut klasörlere erişim ----------
const PROJ_FILE = path.join(VERI, 'projeler.json');
let extProjects = readJson(PROJ_FILE, []).filter((p) => p && typeof p.yol === 'string' && typeof p.ad === 'string');
function saveProjects() { try { fs.writeFileSync(PROJ_FILE, JSON.stringify(extProjects, null, 1)); } catch (e) { console.error('Proje listesi yazılamadı:', e.message); } }
const DENY_RE = /[\\/](\.ssh|\.aws|\.gnupg|\.kube|\.claude|\.gemini|AppData|Windows|Program Files|Program Files \(x86\))([\\/]|$)/i;
const BROAD_RE = /^(Desktop|Documents|Downloads|Pictures|Videos|Music|Masaüstü|Belgeler|İndirilenler)$/i;
function checkProjectPath(input) {
  const raw = String(input || '').trim().replace(/^"(.*)"$/, '$1');
  if (!raw) return { hata: 'Klasör yolu boş.' };
  if (!path.isAbsolute(raw)) return { hata: 'Tam yol yaz (ör. C:\\Users\\sen\\Desktop\\projem).' };
  let real;
  try {
    if (!fs.statSync(raw).isDirectory()) return { hata: 'Bu bir klasör değil.' };
    real = fs.realpathSync(raw);
  } catch { return { hata: 'Klasör bulunamadı.' }; }
  if (path.parse(real).root.toLowerCase() === real.toLowerCase()) return { hata: 'Sürücünün kökü eklenemez.' };
  if (normPath(real) === normPath(os.homedir())) return { hata: 'Kullanıcı klasörünün tamamı eklenemez.' };
  if (normPath(path.dirname(real)) === normPath(os.homedir()) && BROAD_RE.test(path.basename(real))) return { hata: 'Bu klasör çok geniş. İçindeki tek bir projeyi ekle.' };
  if (inside(ROOT, real)) return { hata: 'Ofisin kendisi ya da üst klasörü eklenemez.' };
  if (inside(real, PROJELER)) return { hata: 'Bu klasör zaten ofisin projeler klasöründe; listede kendiliğinden görünür.' };
  if (inside(real, ROOT)) return { hata: 'Ofisin iç klasörleri eklenemez.' };
  if (DENY_RE.test(real + path.sep)) return { hata: 'Bu klasör hassas bir sistem/kimlik klasörü, eklenemez.' };
  if (FORBIDDEN.some((f) => inside(real, f))) return { hata: 'Bu klasör yasak klasörler listesinde.' };
  return { yol: real };
}
let ofisCache = { t: 0, v: [] };
function ofisProjects() {
  if (Date.now() - ofisCache.t > 2500) {
    let v = [];
    try { v = fs.readdirSync(PROJELER, { withFileTypes: true }).filter((d) => d.isDirectory() && !d.name.startsWith('.')).map((d) => d.name); } catch {}
    ofisCache = { t: Date.now(), v };
  }
  return ofisCache.v;
}
function resolveProject(sel) {
  sel = String(sel || '');
  if (!sel || sel === 'yeni') return { proje: null };
  if (sel.startsWith('ofis:')) {
    const ad = sel.slice(5);
    if (!ad || ad === '.' || ad === '..' || /[\\/:*?"<>|]/.test(ad)) return { hata: 'Geçersiz proje adı.' };
    const yol = path.join(PROJELER, ad);
    try { if (!fs.statSync(yol).isDirectory()) throw 0; } catch { return { hata: 'Proje bulunamadı: ' + ad }; }
    return { proje: { tur: 'ofis', ad, yol } };
  }
  if (sel.startsWith('dis:')) {
    const p = extProjects.find((x) => normPath(x.yol) === normPath(sel.slice(4)));
    if (!p) return { hata: 'Bu klasör kayıtlı değil. Önce "Proje ekle" ile ekle.' };
    const c = checkProjectPath(p.yol);
    if (!c.yol) return { hata: `${p.ad}: ${c.hata}` };
    return { proje: { tur: 'dis', ad: p.ad, yol: c.yol } };
  }
  return { hata: 'Bilinmeyen proje seçimi.' };
}
function folderSuggestions() {
  const bases = [...new Set([path.join(os.homedir(), 'Desktop'), path.dirname(ROOT)])];
  const out = [];
  for (const b of bases) {
    let ents = [];
    try { ents = fs.readdirSync(b, { withFileTypes: true }); } catch { continue; }
    for (const d of ents) {
      if (!d.isDirectory() || d.name.startsWith('.') || d.name === 'node_modules') continue;
      const c = checkProjectPath(path.join(b, d.name));
      if (!c.yol || extProjects.some((p) => normPath(p.yol) === normPath(c.yol))) continue;
      out.push({ ad: d.name, yol: c.yol });
    }
  }
  return out.slice(0, 80);
}

let saveTimer = null;
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks.slice(-100), null, 1));
      fs.writeFileSync(USAGE_FILE, JSON.stringify(usage));
    } catch (e) { console.error('Kayıt yazılamadı:', e.message); }
  }, 600);
}
process.on('exit', () => {
  try {
    for (const a of arka.values()) {
      if (process.platform === 'win32') require('child_process').spawnSync('taskkill', ['/pid', String(a.child.pid), '/T', '/F'], { windowsHide: true });
      else a.child.kill('SIGTERM');
    }
  } catch {}
  try { fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks.slice(-100), null, 1)); fs.writeFileSync(USAGE_FILE, JSON.stringify(usage)); } catch {}
});

function normAcpUsage(u) {
  if (!u || typeof u !== 'object') return null;
  return {
    input_tokens: u.inputTokens || u.input_tokens || 0,
    output_tokens: u.outputTokens || u.output_tokens || 0,
    cache_creation_input_tokens: u.cachedWriteTokens || u.cache_creation_input_tokens || 0,
    cache_read_input_tokens: u.cachedReadTokens || u.cache_read_input_tokens || 0,
  };
}
function estimateCostUsd(modelId, u) {
  if (!u) return 0;
  const s = String(modelId || '').toLowerCase();
  let inpRate = 0.30, outRate = 1.20, readRate = 0.03, writeRate = 0.375;
  if (s.startsWith('claude-opus')) { inpRate = 15.0; outRate = 75.0; readRate = 1.5; writeRate = 18.75; }
  else if (s.startsWith('claude-sonnet')) { inpRate = 3.0; outRate = 15.0; readRate = 0.30; writeRate = 3.75; }
  else if (s.includes('neon') || s.includes('orchestrator')) { inpRate = 2.50; outRate = 10.0; readRate = 0.25; writeRate = 3.125; }
  else if (s.includes('carbon') || s.includes('3.1-pro')) { inpRate = 1.25; outRate = 5.0; readRate = 0.125; writeRate = 1.50; }
  return (
    (u.input_tokens || 0) * inpRate +
    (u.output_tokens || 0) * outRate +
    (u.cache_read_input_tokens || 0) * readRate +
    (u.cache_creation_input_tokens || 0) * writeRate
  ) / 1e6;
}

const dayKey = (d = new Date()) => d.toLocaleDateString('sv-SE');
function addUsage(id, u, cost) {
  if (!u) return;
  const day = (usage.days[dayKey()] ||= {});
  const a = (day[id] ||= { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, costUsd: 0, runs: 0 });
  a.input += u.input_tokens || 0;
  a.output += u.output_tokens || 0;
  a.cacheCreate += u.cache_creation_input_tokens || 0;
  a.cacheRead += u.cache_read_input_tokens || 0;
  a.costUsd += cost || 0;
  a.runs += 1;
  saveSoon();
}

// ---------- Durum ve akış ----------
const status = new Map();
function setStatus(id, durum, aktivite = '', gorevId = null) {
  status.set(id, { durum, aktivite, gorevId, t: Date.now() });
  broadcastSoon();
}
function releaseLater(id, marker) {
  setTimeout(() => {
    const s = status.get(id);
    if (s && s.t === marker && (s.durum === 'bitti' || s.durum === 'hata')) setStatus(id, 'bosta');
  }, 7000);
}
function finishStatus(id, durum, aktivite, gorevId) {
  setStatus(id, durum, aktivite, gorevId);
  releaseLater(id, status.get(id).t);
}
const feed = [];
function log(who, text) {
  feed.push({ t: Date.now(), who, text });
  if (feed.length > 200) feed.shift();
  broadcastSoon();
}
const nameOf = (id) => (id === CEO_ID ? CFG.genelMudur.rol : (workers.get(id) || {}).rol || id);

// ---------- Alt ajanlar ----------
const altMap = new Map();
const isSub = (name) => name === 'invoke_subagent' || name === 'run_workflow' || name === 'Agent' || name === 'Task';
function altStart(id, toolId) { const s = altMap.get(id) || new Set(); s.add(toolId); altMap.set(id, s); broadcastSoon(); }
function altEnd(id, toolId) { const s = altMap.get(id); if (s && s.delete(toolId)) { if (!s.size) altMap.delete(id); broadcastSoon(); } }
function altClear(id) { if (altMap.delete(id)) broadcastSoon(); }

// ---------- Bildirimler ----------
let notifSeq = 0;
const notifs = [];
function notify(agent, tur, metin, extra = {}) {
  if (tur === 'izin') for (const n of notifs) if (n.agent === agent && n.tur === 'izin') n.okundu = true;
  notifs.push({ id: ++notifSeq, agent, tur, metin: String(metin).slice(0, 160), t: Date.now(), okundu: false, ...extra });
  if (notifs.length > 150) notifs.splice(0, notifs.length - 150);
  broadcastSoon();
}
function readNotifs(pred) {
  let ch = false;
  for (const n of notifs) if (!n.okundu && pred(n)) { n.okundu = true; ch = true; }
  if (ch) broadcastSoon();
}

// ---------- SSE ----------
const clients = new Set();
let bTimer = null;
function broadcastSoon() {
  if (bTimer) return;
  bTimer = setTimeout(() => {
    bTimer = null;
    const data = `data: ${JSON.stringify(snapshot())}\n\n`;
    for (const res of clients) res.write(data);
  }, 100);
}
setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 25000);

function usageView() {
  const today = dayKey();
  const days = Object.keys(usage.days).sort().slice(-7).reverse().map((g) => {
    let tok = 0, cost = 0;
    for (const a of Object.values(usage.days[g])) { tok += a.input + a.output + a.cacheCreate + a.cacheRead; cost += a.costUsd; }
    return { gun: g, token: tok, tutar: cost };
  });
  return { bugun: usage.days[today] || {}, gunler: days };
}
function publicTask(t) { return t; }
function snapshot() {
  const st = {};
  for (const id of [CEO_ID, ...workers.keys()]) st[id] = { ...(status.get(id) || { durum: 'bosta', aktivite: '' }), alt: (altMap.get(id) || new Set()).size };
  return {
    ofis: CFG.ofis,
    ekipler: allEkipler(),
    genelMudur: { id: CEO_ID, ...CFG.genelMudur, model: ceoModel() },
    modeller: { secenekler: modelCatalog, varsayilan: defaultModel() },
    calisanlar: [...workers.values()].map((w) => ({ id: w.id, rol: w.rol, ekip: w.ekip, aciklama: w.aciklama, model: w.model, gorunum: w.gorunum, araclar: w.tools, dinamik: !!w.dinamik, tek: !!w.tek })),
    bildirimler: notifs.filter((n) => !n.okundu).slice(-40),
    sohbet: chatSummary(),
    gorevAlmaSuresi: PICKUP_MS,
    durum: st,
    gorevler: tasks.slice(-40).reverse().map(publicTask),
    kullanim: usageView(),
    akis: feed.slice(-80),
    projeler: { kayitli: extProjects, ofiste: ofisProjects() },
    agyVar: !!AGY,
    apiAnahtariUyari: !!process.env.GEMINI_API_KEY,
    bugun: dayKey(),
  };
}

// ---------- Araç tanımları ve kurallar ----------
const children = new Map(); // taskId -> child
const projectRule = (proje) => proje
  ? `MEVCUT PROJE: ${proje.yol} . Görev bu projeyle ilgili; dosyaları bu klasörde oku ve düzenle. Önce README, GEMINI.md, AGENTS.md, paket/yapılandırma dosyalarına ve klasör yapısına bak; projenin dil, kütüphane ve kod düzenine uy. Yalnızca göreve ait ve kendi alanındaki dosyaları değiştir. Büyük yeniden yazım yapma. Yeni dosyalar bu klasör içinde, projenin düzenine uygun yere konur; bu klasörün dışına dosya yazma.`
  : `Bu yeni bir iştir, sıfırdan yapılır ve diske kaydedilir. Ortak projeler şu klasörde yapılır: ${PROJELER} . Görevde proje adı verilmediyse görevden türet (küçük harf, tire). Dosyaları ${path.join(PROJELER, '<proje-adi>')} altına yaz; bu klasörün dışına dosya yazma.`;
const OFFICE_RULES = (w, proje) => [
  `Sen "${CFG.ofis.ad}" ofisinde ${w.rol} olarak çalışıyorsun. Patronun ofisin sahibi.`,
  'Bulunduğun klasördeki GEMINI.md (ve varsa AGENTS.md) bu işin kurallarıdır; ona sadık kal.',
  w.tek
    ? `KAPSAM: Sen ekibinin BAŞTAN SONA çalışanısın (rolün: ${w.rol}). İşin tamamını tek oturumda kendin bitir (anlama, planlama, yazma, çalıştırma, doğrulama); işi bitirmek için gereken küçük yan parçaları (ör. basit bir form sunucusu, küçük bir görsel) da sen yap. Yalnızca büyük ve derin uzmanlık gerektiren parçaları yapma; raporda hangi çalışana verilmesi gerektiğini yaz. Aynı şeyi tekrar tekrar okuma.`
    : `KAPSAM: Yalnızca kendi uzmanlık alanındaki işi yap (rolün: ${w.rol}). Görevin başka alanlara ait parçalarını yapma; raporda bunların hangi çalışana verilmesi gerektiğini yaz. Kendi alanındaki işin tamamını (projeyi anlama, planlama, yazma, çalıştırma, doğrulama) bağımsızca, başkasından yardım beklemeden kendin yap.`,
  'ALT AJAN: Büyük ve parçalanabilir işlerde invoke_subagent aracıyla alt ajan (yardımcı) açabilirsin; küçük işlerde açma, çünkü her alt ajan token harcar. Alt ajanlara da aynı kapsam ve yasaklar geçerlidir; sonuçlarını kendin doğrula.',
  projectRule(proje),
  'Bu bir arka plan görevidir: sana soru soramazlar. En makul varsayımla işi bitir ve varsayımlarını raporda belirt.',
  'YASAK: hiçbir şeyi yayınlama, paylaşma, mesaj veya e-posta gönderme, ödeme veya sipariş yapma, canlı veritabanına yazma, mevcut dosyaları silme. Gerekirse taslağını hazırla ve raporda "onay gerekiyor" yaz.',
  'Gizli dosyaları (.env, anahtar, parola, token) okuma, değiştirme ya da rapora yazma.',
  'Bitirince kısa bir rapor yaz: ne yapıldı, dosyalar nerede (tam yol), nasıl çalıştırılır, onay bekleyen ne var. En fazla 8 satır.',
].join('\n');

function extractPath(inp) {
  if (!inp || typeof inp !== 'object') return '';
  return String(
    inp.Path || inp.TargetFile || inp.AbsolutePath || inp.file_path || inp.path ||
    inp.SearchPath || inp.SearchDirectory || inp.DirectoryPath || ''
  ).trim();
}
function extractCmd(inp) {
  if (!inp || typeof inp !== 'object') return '';
  return String(inp.CommandLine || inp.command || '').trim();
}

function describeTool(name, inp = {}) {
  const base = (p) => (p ? path.basename(String(p)) : '');
  const fp = extractPath(inp);
  switch (name) {
    case 'read_file': case 'view_file': case 'Read':
      return `📖 ${base(fp) || 'dosya'} okuyor`;
    case 'write_file': case 'write_to_file': case 'Write':
      return `✍️ ${base(fp) || 'dosya'} yazıyor`;
    case 'edit_file': case 'replace_file_content': case 'multi_replace_file_content': case 'sed_file': case 'notebook_edit': case 'Edit': case 'MultiEdit':
      return `✏️ ${base(fp) || 'dosya'} düzenliyor`;
    case 'find_by_name': case 'grep_search': case 'list_dir': case 'Glob': case 'Grep':
      return '🔎 dosyalarda arıyor';
    case 'search_web': case 'WebSearch':
      return '🌐 internette arıyor';
    case 'read_url_content': case 'WebFetch':
      return '🌐 sayfa okuyor';
    case 'run_command': case 'send_command_input': case 'Bash':
      return `⚙️ ${(extractCmd(inp) || 'komut').replace(/\s+/g, ' ').slice(0, 44)}`;
    case 'invoke_subagent': case 'Agent': case 'Task':
      return `🤖 alt ajan: ${String(inp.Role || inp.TypeName || inp.description || inp.subagent_type || 'görev').slice(0, 36)}`;
    case 'run_workflow':
      return `🤖 iş akışı: ${String(inp.Description || 'paralel görev').slice(0, 36)}`;
    case 'generate_image':
      return '🎨 görsel üretiyor';
    default:
      if (String(name).includes('browser')) return '🌐 tarayıcıyı kullanıyor';
      return `🛠 ${name}`;
  }
}

// ---------- İzin Motoru (ACP session/request_permission) ----------
const SECRET_FILE_RE = /(^|[\\/])(\.env(\..+)?|id_rsa.*|.*\.pem|.*\.key)$/i;
const SAFE_META_TOOLS = new Set([
  'command_status', 'manage_task', 'wait', 'wait_5_seconds',
  'update_focus', 'update_steps', 'finish', 'list_permissions',
]);
const WRITE_TOOLS = new Set([
  'write_file', 'write_to_file', 'edit_file', 'replace_file_content',
  'multi_replace_file_content', 'sed_file', 'notebook_edit', 'Write', 'Edit', 'MultiEdit',
]);
const READ_TOOLS = new Set([
  'read_file', 'view_file', 'list_dir', 'find_by_name', 'grep_search', 'Read', 'Glob', 'Grep',
]);
const SUBAGENT_TOOLS = new Set([
  'invoke_subagent', 'define_subagent', 'send_message', 'manage_subagents', 'run_workflow', 'Agent', 'Task',
]);

function hasTool(allowedSet, ...names) {
  return names.some((n) => allowedSet.has(n));
}

function evalAcpPermission({ toolName, input, cwd, allowedTools, allowedDirs, interactive, alwaysSet, readOnly, denyAll }) {
  if (denyAll) return 'deny';
  const inp = input || {};
  const allowed = new Set(allowedTools || []);
  const dirs = (allowedDirs || []).filter(Boolean);

  // Gizli veya yasak yol kontrolü
  const rawTarget = extractPath(inp);
  const resolvedTarget = rawTarget ? path.resolve(cwd, rawTarget) : '';
  const cmdCwd = inp.Cwd ? path.resolve(cwd, String(inp.Cwd)) : '';
  for (const p of [resolvedTarget, cmdCwd]) {
    if (!p) continue;
    if (SECRET_FILE_RE.test(p)) return 'deny';
    if (DENY_RE.test(p + path.sep)) return 'deny';
    if (FORBIDDEN.some((f) => inside(p, f))) return 'deny';
  }

  if (readOnly && (WRITE_TOOLS.has(toolName) || toolName === 'run_command' || toolName === 'send_command_input' || toolName === 'Bash' || toolName === 'generate_image' || toolName === 'notebook_execution')) {
    return 'deny';
  }

  if (SAFE_META_TOOLS.has(toolName)) return 'allow';

  if (toolName === 'run_command' || toolName === 'send_command_input' || toolName === 'Bash') {
    const cmd = extractCmd(inp);
    if (cmdCwd && dirs.length && !dirs.some((d) => inside(cmdCwd, d))) {
      return interactive ? 'ask' : 'deny';
    }
    if (cmd && !/[&|;<>`$()\n\r]/.test(cmd)) {
      const cmdLow = cmd.toLowerCase();
      for (const rule of allowed) {
        const m = /^([a-z_]+)\((.+):\*\)$/i.exec(rule);
        if (!m) continue;
        const fn = m[1].toLowerCase();
        if (fn !== 'run_command' && fn !== 'bash') continue;
        const prefix = m[2].trim().toLowerCase();
        if (cmdLow === prefix || cmdLow.startsWith(prefix + ' ')) return 'allow';
      }
    }
    const key = permKey(toolName, inp);
    if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (WRITE_TOOLS.has(toolName)) {
    const canWrite = hasTool(allowed, 'write_file', 'write_to_file', 'edit_file', 'replace_file_content', 'Write', 'Edit');
    if (canWrite && resolvedTarget && dirs.some((d) => inside(resolvedTarget, d))) return 'allow';
    const key = permKey(toolName, inp);
    if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (READ_TOOLS.has(toolName)) {
    const canRead = hasTool(allowed, 'read_file', 'view_file', 'list_dir', 'find_by_name', 'grep_search', 'Read', 'Glob', 'Grep');
    if (canRead && (!resolvedTarget || dirs.some((d) => inside(resolvedTarget, d)))) return 'allow';
    const key = permKey(toolName, inp);
    if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (toolName === 'search_web' || toolName === 'WebSearch') {
    if (hasTool(allowed, 'search_web', 'WebSearch')) return 'allow';
    const key = permKey(toolName, inp);
    if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (toolName === 'read_url_content' || toolName === 'WebFetch') {
    if (hasTool(allowed, 'read_url_content', 'WebFetch')) return 'allow';
    const key = permKey(toolName, inp);
    if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (SUBAGENT_TOOLS.has(toolName)) {
    if (hasTool(allowed, 'invoke_subagent', 'run_workflow', 'Agent', 'Task')) return 'allow';
    return interactive ? 'ask' : 'deny';
  }

  if (allowed.has(toolName)) return 'allow';
  const key = permKey(toolName, inp);
  if (interactive && key && alwaysSet && alwaysSet.has(key)) return 'allow';
  return interactive ? 'ask' : 'deny';
}

// ---------- Ortak ACP JSON-RPC Çalıştırıcısı ----------
function extractAcpToolOutput(u) {
  if (u.rawOutput !== undefined && u.rawOutput !== null) {
    if (typeof u.rawOutput === 'string') return u.rawOutput;
    if (typeof u.rawOutput.output === 'string') return u.rawOutput.output;
    if (typeof u.rawOutput.error === 'string') return u.rawOutput.error;
    try { return JSON.stringify(u.rawOutput); } catch {}
  }
  if (Array.isArray(u.content)) {
    const parts = [];
    for (const c of u.content) {
      if (c && c.type === 'text' && c.text) parts.push(c.text);
      else if (c && c.content && c.content.type === 'text' && c.content.text) parts.push(c.content.text);
    }
    if (parts.length) return parts.join('\n');
  }
  return '';
}

function runAcpTurn({
  cwd,
  model,
  promptText,
  systemPrompt = '',
  resumeSessionId = null,
  addDirs = [],
  agentId = null,
  onSpawn = null,
  onTextDelta = null,
  onToolStart = null,
  onToolEnd = null,
  onPermission = null,
}) {
  return new Promise((resolve0) => {
    if (!AGY) return resolve0({ error: 'Google Antigravity CLI (agy) bulunamadı.' });
    let fin = false;
    const resolve = (v) => { if (!fin) { fin = true; resolve0(v); } };

    const uniqueDirs = [];
    const seenDir = new Set();
    for (const d of addDirs) {
      if (!d) continue;
      const abs = path.resolve(d);
      const key = normPath(abs);
      if (seenDir.has(key) || !fs.existsSync(abs)) continue;
      seenDir.add(key);
      uniqueDirs.push(abs);
    }

    const args = ['acp', '--stdio'];
    for (const d of uniqueDirs) args.push('--add-dir', d);

    let child;
    try {
      child = spawn(AGY, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) {
      return resolve({ error: e.message });
    }

    let rpcSeq = 0;
    const pendingRpc = new Map();
    let sessionId = null;
    let err = '';
    let buf = '';
    let fullText = '';
    let lastSegment = '';
    let promptDone = false;
    let promptResult = null;
    const startedTools = new Set();
    const endedTools = new Set();
    const t0 = Date.now();

    const sendRaw = (obj) => {
      try {
        if (child.stdin.writable) child.stdin.write(JSON.stringify(obj) + '\n');
      } catch {}
    };
    const sendReq = (method, params) => new Promise((res, rej) => {
      const id = ++rpcSeq;
      pendingRpc.set(id, { res, rej });
      sendRaw({ jsonrpc: '2.0', id, method, params });
    });
    const cancelFn = () => {
      if (sessionId) sendRaw({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    };
    child._acpCancel = cancelFn;
    if (onSpawn) onSpawn(child, cancelFn);

    child.stdin.on('error', () => {});
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    child.stdout.setEncoding('utf8');

    const finishWithResult = (res) => {
      promptDone = true;
      promptResult = res || {};
      try { child.stdin.end(); } catch {}
      setTimeout(() => {
        if (child.exitCode === null && !fin) {
          if (agentId) lingerSet(agentId, child, t0);
          resolve({
            sessionId,
            text: lastSegment.trim() ? lastSegment : fullText,
            fullText,
            usage: normAcpUsage(promptResult.usage),
            stopReason: promptResult.stopReason || 'end_turn',
            err,
            error: null,
          });
        }
      }, 2500);
    };

    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        let m;
        try { m = JSON.parse(line); } catch { continue; }

        // JSON-RPC response to our request
        if (m.id !== undefined && !m.method && pendingRpc.has(m.id)) {
          const p = pendingRpc.get(m.id);
          pendingRpc.delete(m.id);
          if (m.error) p.rej(new Error(m.error.message || JSON.stringify(m.error)));
          else p.res(m.result);
          continue;
        }

        // Incoming JSON-RPC request from ACP server (permission prompt)
        if (m.method === 'session/request_permission' && m.id !== undefined) {
          const params = m.params || {};
          const tc = params.toolCall || {};
          const opts = Array.isArray(params.options) ? params.options : [];
          const allowOpt = opts.find((o) => o.kind === 'allow_once' || o.optionId === 'allow') || opts[0];
          const denyOpt = opts.find((o) => o.kind === 'reject_once' || o.optionId === 'deny') || opts[opts.length - 1];
          const allowId = (allowOpt && allowOpt.optionId) || 'allow';
          const denyId = (denyOpt && denyOpt.optionId) || 'deny';
          const reply = (allow) => {
            sendRaw({ jsonrpc: '2.0', id: m.id, result: { outcome: { outcome: 'selected', optionId: allow ? allowId : denyId } } });
          };
          if (onPermission) {
            try {
              onPermission({
                rpcId: m.id,
                toolCallId: tc.toolCallId || '',
                toolName: tc.name || 'tool',
                input: tc.rawInput || tc.args || {},
                title: tc.title || '',
                reply,
              });
            } catch { reply(false); }
          } else {
            reply(false);
          }
          continue;
        }

        // Session updates
        if (m.method === 'session/update' && m.params && m.params.update) {
          const u = m.params.update;
          if (u.sessionUpdate === 'agent_message_chunk') {
            const txt = u.content && u.content.text;
            if (txt) {
              fullText += txt;
              lastSegment += txt;
              if (onTextDelta) try { onTextDelta(txt); } catch {}
            }
          } else if (u.sessionUpdate === 'tool_call' || u.sessionUpdate === 'tool_call_update') {
            const tid = u.toolCallId || '';
            const tname = u.name || 'tool';
            const tinp = u.rawInput || u.args || {};
            if (tid && !startedTools.has(tid)) {
              startedTools.add(tid);
              lastSegment = '';
              if (onToolStart) try { onToolStart({ id: tid, name: tname, input: tinp, title: u.title || '' }); } catch {}
            }
            if ((u.status === 'completed' || u.status === 'failed') && tid && !endedTools.has(tid)) {
              endedTools.add(tid);
              const outStr = extractAcpToolOutput(u);
              if (onToolEnd) try { onToolEnd({ id: tid, name: tname, output: outStr, isError: u.status === 'failed' }); } catch {}
            }
          }
        }
      }
    });

    child.on('error', (e) => {
      for (const p of pendingRpc.values()) p.rej(e);
      pendingRpc.clear();
      resolve({ error: e.message, err, sessionId });
    });

    child.on('exit', (code) => {
      for (const p of pendingRpc.values()) p.rej(new Error(`ACP süreci kapandı (kod ${code})`));
      pendingRpc.clear();
      setTimeout(() => {
        if (promptDone) {
          resolve({
            sessionId,
            text: lastSegment.trim() ? lastSegment : fullText,
            fullText,
            usage: normAcpUsage(promptResult && promptResult.usage),
            stopReason: (promptResult && promptResult.stopReason) || 'end_turn',
            err,
            error: null,
          });
        } else {
          resolve({
            sessionId,
            error: err.trim().slice(-400) || `Antigravity ACP beklenmedik şekilde kapandı (kod ${code})`,
            err,
          });
        }
      }, 200);
    });

    (async () => {
      try {
        await sendReq('initialize', {
          protocolVersion: 1,
          clientCapabilities: {},
          clientInfo: { name: 'ai-agent-office', version: '2.0.0' },
        });
        const meta = systemPrompt ? { antigravity: { systemPrompt: { append: systemPrompt } } } : undefined;
        let ses = null;
        if (resumeSessionId) {
          try {
            ses = await sendReq('session/resume', {
              sessionId: resumeSessionId,
              cwd,
              additionalDirectories: uniqueDirs,
              mcpServers: [],
              ...(meta ? { _meta: meta } : {}),
            });
          } catch {
            ses = null;
          }
        }
        if (!ses) {
          ses = await sendReq('session/new', {
            cwd,
            additionalDirectories: uniqueDirs,
            mcpServers: [],
            ...(meta ? { _meta: meta } : {}),
          });
        }
        sessionId = ses && ses.sessionId;
        try {
          await sendReq('session/set_mode', { sessionId, modeId: 'default' });
        } catch {}
        if (model) {
          await sendReq('session/set_model', { sessionId, modelId: model });
        }
        const res = await sendReq('session/prompt', {
          sessionId,
          prompt: [{ type: 'text', text: promptText }],
        });
        finishWithResult(res);
      } catch (e) {
        try { child.stdin.end(); } catch {}
        resolve({ error: e.message || String(e), err, sessionId });
      }
    })();
  });
}

function killTree(child) {
  if (!child) return;
  try { if (child._acpCancel) child._acpCancel(); } catch {}
  if (!child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

// ---------- Arka planda açık kalan işlemler ----------
const arka = new Map();
function lingerSet(id, child, since) {
  const old = arka.get(id);
  if (old && old.child !== child) killTree(old.child);
  arka.set(id, { child, since });
  child.on('exit', () => { const a = arka.get(id); if (a && a.child === child) { arka.delete(id); try { broadcastSoon(); } catch {} } });
  try { broadcastSoon(); } catch {}
}
function killStrays(since) {
  if (process.platform !== 'win32') return;
  const script = [
    "$since=[DateTimeOffset]::FromUnixTimeMilliseconds([int64]$env:OFIS_SINCE).LocalDateTime",
    "$ports=@{}; Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { $ports[[int]$_.OwningProcess]=1 }",
    "Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne [int]$env:OFIS_SELF -and $_.CreationDate -ge $since -and $_.Name -match '^(node|python|pythonw|php|ruby|deno|bun|esbuild|npm|npx|java|dotnet)(\\.exe)?$' -and ($ports.ContainsKey([int]$_.ProcessId) -or ($_.CommandLine -and $_.CommandLine.ToLower().Contains($env:OFIS_PROJ.ToLower()))) } | ForEach-Object { taskkill /PID $_.ProcessId /T /F | Out-Null }",
  ].join('; ');
  try {
    spawn('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: 'ignore', env: { ...process.env, OFIS_SINCE: String(since), OFIS_SELF: String(process.pid), OFIS_PROJ: PROJELER } });
  } catch {}
}
function killLinger(id) {
  const a = arka.get(id);
  if (!a) return false;
  arka.delete(id);
  killTree(a.child);
  killStrays(a.since);
  try { broadcastSoon(); } catch {}
  return true;
}

// ---------- Kilit: çalışan başına sıra ----------
const locks = new Map();
async function withLock(id, fn) {
  const prev = locks.get(id) || Promise.resolve();
  let release;
  const mine = new Promise((r) => (release = r));
  locks.set(id, prev.then(() => mine));
  await prev;
  try { return await fn(); } finally { release(); }
}

// ---------- Genel müdür: plan ----------
function ceoPrompt(proje) {
  const list = [...workers.values()].map((w) => `- id: ${w.id} | rol: ${w.rol} | ekip: ${w.ekip}${w.tek ? ' | BAŞTAN SONA' : ''} | ${w.aciklama}`).join('\n');
  return [
    `Sen "${CFG.ofis.ad}" ofisinin Genel Müdürüsün. Yalnızca düşünür ve plan çıkarırsın; iş yapmazsın, dosya yazmazsın.`,
    proje
      ? `Kullanıcı mevcut bir proje seçti: ${proje.yol} . Planlamadan önce projeye kısaca göz at (README, GEMINI.md, AGENTS.md, paket/yapılandırma dosyaları, klasör yapısı; uzun dosya okuma) ve işi buna göre doğru çalışanlara böl. Her görev metninde bu proje yolunu açıkça yaz; yeni proje klasörü açtırma. Ortak sözleşme gerekiyorsa SOZLESME.md dosyasını bu proje klasörüne koydur. Gizli dosyaları (.env, anahtar) okuma.`
      : 'Kullanıcı mevcut bir proje seçmedi: bu iş sıfırdan yeni bir projedir ve çalışanlar projeler klasöründe yeni proje açar.',
    '',
    'Çalışanlar:',
    list,
    '',
    'Kurallar:',
    '- Her ekipte iki uzman ve bir "BAŞTAN SONA" çalışan vardır. TOKEN TASARRUFU İÇİN VARSAYILAN: küçük ya da orta boyutlu bir işi (ör. tanıtım sitesi + iletişim formu + admin paneli, tek bir mobil uygulama, bir araştırma raporu) TEK ADIMDA işin ağırlıklı olduğu ekibin BAŞTAN SONA çalışanına ver. O, işi tek oturumda baştan sona yapar; çalışanlar arası devir ve tekrar okuma maliyeti oluşmaz. İş başka bir alanın küçük bir parçasına da değiyorsa (ör. basit form sunucusu) yine aynı BAŞTAN SONA çalışana ver.',
    '- Uzmanlara bölmek yalnızca iş gerçekten büyükse, birden çok ekibin derin uzmanlığı gerekiyorsa (ör. karmaşık veritabanı tasarımı + büyük arayüz) ya da kullanıcı özellikle uzman istediyse yapılır. Bölerken aynı dosyaları iki çalışana verme. Araştırma ve tasarım işleri, onlara bağlı geliştirme işlerinden önce gelir.',
    '- En az adım kullan. Çoğu iş tek çalışana (genelde BAŞTAN SONA olana) gider. Zincir yalnızca bir çalışanın çıktısı diğerine gerçekten lazımsa kurulur (en fazla 6 adım).',
    '- Adımlar sırayla çalışır; sonraki çalışan öncekinin kısa raporunu görür. Bağımlılığı olan işi sona koy (ör. API sözleşmesini yazan backend, onu kullanan web/mobilden önce gelir).',
    '- Birden çok çalışan aynı projede çalışacaksa her görev metninde proje adını (küçük harf, tire) ve ortak sözleşmeyi (API uçları, veri şekilleri, dosya adları) açıkça yaz. Sözleşmeyi ilk adımda ilgili çalışan projeler/<proje>/SOZLESME.md dosyasına yazsın, sonrakiler onu okusun.',
    '- Her görev metni tek başına anlaşılır olmalı: çalışan başka hiçbir şey görmez. Hedefi, proje adını, beklenen çıktıyı ve varsa kısıtları yaz.',
    '- Yalnızca listedeki id\'leri kullan. Uygun çalışan yoksa adimlar boş dizi olsun ve ozet alanında nedenini yaz.',
    '- Yanıtın SADECE şu JSON olsun, başka hiçbir metin yazma:',
    '{"ozet":"<tek cümle>","adimlar":[{"birim":"<id>","gorev":"<net talimat>"}]}',
  ].join('\n');
}

async function planWithCeo(task) {
  if (!AGY) return { error: 'Google Antigravity CLI (agy) bulunamadı.' };
  setStatus(CEO_ID, 'dusunuyor', 'planı çıkarıyor', task.id);
  log(CEO_ID, 'görevi okuyor, plan çıkarıyor');
  const proje = task.proje || null;
  const modelId = ceoModel();
  const r = await runAcpTurn({
    cwd: ROOT,
    model: modelId,
    promptText: task.metin,
    systemPrompt: ceoPrompt(proje),
    addDirs: proje ? [proje.yol] : [],
    onSpawn: (child) => children.set(task.id, child),
    onPermission: ({ toolName, input, reply }) => {
      const decision = evalAcpPermission({
        toolName,
        input,
        cwd: ROOT,
        allowedTools: proje ? ['read_file', 'find_by_name', 'grep_search', 'list_dir'] : [],
        allowedDirs: proje ? [proje.yol] : [],
        interactive: false,
        readOnly: true,
        denyAll: !proje,
      });
      reply(decision === 'allow');
    },
  });
  children.delete(task.id);
  if (task.durdur) return { error: 'durduruldu' };
  const cu = r.usage;
  const cost = estimateCostUsd(modelId, cu);
  if (cu) addUsage(CEO_ID, cu, cost);
  task.planMaliyet = { token: tokTotal(cu), tutar: cost };
  if (r.error) return { error: String(r.error).slice(0, 400) };
  const text = String(r.text || r.fullText || '');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return { error: 'Plan JSON olarak okunamadı: ' + text.slice(0, 200) };
  let plan;
  try { plan = JSON.parse(text.slice(a, b + 1)); } catch { return { error: 'Plan JSON olarak okunamadı: ' + text.slice(0, 200) }; }
  const adimlar = (Array.isArray(plan.adimlar) ? plan.adimlar : [])
    .filter((s) => s && workers.has(s.birim) && typeof s.gorev === 'string' && s.gorev.trim())
    .slice(0, 6);
  return { ozet: String(plan.ozet || '').slice(0, 300), adimlar };
}

const tokTotal = (u) => u ? (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0;

// Görev adımlarını ajanın sohbet ekranına da yansıt
const chatLog = (id, item) => pushItem(chatOf(id), item);
const dur = (ms) => { const sn = Math.round(ms / 1000); return sn < 60 ? sn + ' sn' : Math.floor(sn / 60) + ' dk ' + (sn % 60) + ' sn'; };

// ---------- Çalışan adımı ----------
async function runWorkerStep(task, step, prevReport) {
  const w = workers.get(step.birim);
  step.durum = 'bekliyor';
  broadcastSoon();
  await withLock(w.id, async () => {
    if (task.durdur) { step.durum = 'durduruldu'; return; }
    step.durum = 'calisiyor';
    step.baslangic = Date.now();
    setStatus(w.id, 'bekliyor', 'görevi genel müdürden alıyor', task.id);
    log(w.id, 'görevi genel müdürden alıyor');
    chatLog(w.id, { k: 'gorevbas', gorevId: task.id, metin: step.gorev, genel: task.metin !== step.gorev ? task.metin : '', proje: task.proje ? task.proje.ad : '', model: w.model });
    chatLog(w.id, { k: 'sistem', text: '🚶 Görevi genel müdürden alıyor…' });
    await waitSeated(w.id);
    if (task.durdur) { step.durum = 'durduruldu'; setStatus(w.id, 'bosta'); chatLog(w.id, { k: 'sistem', text: 'Görev başlamadan durduruldu.' }); return; }
    setStatus(w.id, 'dusunuyor', 'göreve başlıyor', task.id);
    log(w.id, 'göreve başladı');
    chatLog(w.id, { k: 'sistem', text: '▶ Masasına döndü, göreve başlıyor.' });
    const prompt = [
      `GENEL HEDEF: ${task.metin}`,
      task.proje ? `PROJE: ${task.proje.ad} (${task.proje.yol})` : 'PROJE: yeni, sıfırdan',
      '',
      `SENİN GÖREVİN: ${step.gorev}`,
      prevReport ? `\nÖNCEKİ ÇALIŞANIN RAPORU (bağlam için):\n${prevReport.slice(0, 4000)}` : '',
    ].join('\n');

    const ch = chatOf(w.id);
    let curMsg = null;
    const allowedDirs = [w.folder, PROJELER, ...(task.proje ? [task.proje.yol] : [])];
    const addDirs = [PROJELER, ...(task.proje && task.proje.tur === 'dis' ? [task.proje.yol] : [])];

    const r = await runAcpTurn({
      cwd: w.folder,
      model: w.model,
      promptText: prompt,
      systemPrompt: OFFICE_RULES(w, task.proje),
      addDirs,
      agentId: w.id,
      onSpawn: (child) => children.set(task.id, child),
      onTextDelta: (txt) => {
        if (!curMsg) curMsg = pushItem(ch, { k: 'asistan', text: '' });
        curMsg.text += txt;
        chatEvent(w.id, { type: 'delta', id: curMsg.id, text: txt });
      },
      onToolStart: ({ id, name, input }) => {
        if (curMsg) { saveChatSoon(ch); curMsg = null; }
        const d = describeTool(name, input);
        setStatus(w.id, 'calisiyor', d, task.id);
        log(w.id, d);
        pushItem(ch, { k: 'arac', tool: name, toolId: id, text: d, girdi: permView(input) });
        if (isSub(name)) altStart(w.id, id);
      },
      onToolEnd: ({ id, output, isError }) => {
        altEnd(w.id, id);
        const it = [...ch.items].reverse().find((x) => x.toolId === id);
        if (it) updItem(ch, it, { sonuc: trimStr(output, 600), hata: !!isError });
      },
      onPermission: ({ toolName, input, reply }) => {
        const decision = evalAcpPermission({
          toolName,
          input,
          cwd: w.folder,
          allowedTools: w.tools,
          allowedDirs,
          interactive: false,
        });
        reply(decision === 'allow');
      },
    });
    children.delete(task.id);
    if (curMsg) { saveChatSoon(ch); curMsg = null; }
    step.bitis = Date.now();
    if (task.durdur) { step.durum = 'durduruldu'; finishStatus(w.id, 'hata', 'durduruldu', task.id); chatLog(w.id, { k: 'sistem', text: '■ Görev durduruldu.' }); return; }

    step.sessionId = r.sessionId || null;
    altClear(w.id);
    const u = r.usage;
    const cost = estimateCostUsd(w.model, u);
    if (u) {
      addUsage(w.id, u, cost);
      step.token = { yeni: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0), onbellek: u.cache_read_input_tokens || 0 };
    }
    step.tutar = cost;
    step.rapor = String(r.text || r.fullText || '').slice(0, 8000);

    if (r.error) {
      step.durum = 'hata';
      step.hata = trimStr(r.error, 500);
      chatLog(w.id, { k: 'hata', text: 'Görev hata verdi: ' + step.hata });
      finishStatus(w.id, 'hata', 'hata verdi', task.id);
      log(w.id, 'hata: ' + String(step.hata).slice(0, 140));
      notify(w.id, 'hata', 'Hata: ' + String(step.hata).replace(/\s+/g, ' ').slice(0, 100), { gorevId: task.id });
    } else {
      step.durum = 'bitti';
      const tk = step.token ? ` · ${step.token.yeni} yeni + ${step.token.onbellek} önbellek token` : '';
      chatLog(w.id, { k: 'sistem', text: `✅ Görev tamamlandı · ${dur(step.bitis - step.baslangic)}${tk}` });
      if (step.sessionId) {
        ch.sessionId = step.sessionId; saveChatSoon(ch);
        chatLog(w.id, { k: 'sistem', text: 'Bu görevin bağlamı sohbete bağlandı; aşağıdan devam sorusu yazabilirsin.' });
      }
      finishStatus(w.id, 'bitti', 'raporu hazır', task.id);
      log(w.id, 'görevi bitirdi, rapor hazır');
      notify(w.id, 'bitti', firstLine(step.rapor) || 'Görev tamamlandı, rapor hazır', { gorevId: task.id });
    }
  });
}
function firstLine(s) { return String(s || '').split('\n').map((x) => x.replace(/[`*#>]/g, '').trim()).find((x) => x) || ''; }

// ---------- Demo (token harcamaz) ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seatWaiters = new Map();
function waitSeated(id) {
  if (!clients.size) return sleep(800);
  return new Promise((resolve) => {
    const done = () => { clearTimeout(to); seatWaiters.delete(id); resolve(); };
    const to = setTimeout(done, PICKUP_MS);
    seatWaiters.set(id, done);
  });
}
async function runDemoStep(task, step) {
  const w = workers.get(step.birim);
  step.durum = 'bekliyor';
  await withLock(w.id, async () => {
    if (task.durdur) { step.durum = 'durduruldu'; return; }
    step.durum = 'calisiyor'; step.baslangic = Date.now();
    setStatus(w.id, 'bekliyor', 'görevi genel müdürden alıyor', task.id);
    log(w.id, 'demo: görevi genel müdürden alıyor');
    chatLog(w.id, { k: 'gorevbas', gorevId: task.id, metin: step.gorev, genel: '', proje: '', model: 'demo' });
    await waitSeated(w.id);
    if (task.durdur) { step.durum = 'durduruldu'; setStatus(w.id, 'bosta'); return; }
    setStatus(w.id, 'dusunuyor', 'göreve başlıyor (demo)', task.id);
    log(w.id, 'demo göreve başladı');
    chatLog(w.id, { k: 'sistem', text: '▶ Masasına döndü, göreve başlıyor (demo).' });
    for (const a of ['📖 GEMINI.md okuyor', '🔎 dosyalarda arıyor', '✍️ index.html yazıyor', '⚙️ npm test']) {
      await sleep(1700);
      if (task.durdur) break;
      setStatus(w.id, 'calisiyor', a, task.id);
      log(w.id, a);
      chatLog(w.id, { k: 'arac', tool: 'Demo', toolId: 'demo' + Date.now(), text: a, sonuc: '(demo: gerçek işlem yapılmadı)' });
    }
    step.bitis = Date.now();
    if (task.durdur) { step.durum = 'durduruldu'; finishStatus(w.id, 'hata', 'durduruldu', task.id); return; }
    step.rapor = 'DEMO: Gerçek bir iş yapılmadı ve hiç token harcanmadı. Bu yalnızca panelin akışını görmek içindir.';
    step.durum = 'bitti';
    finishStatus(w.id, 'bitti', 'raporu hazır', task.id);
    log(w.id, 'demo görevi bitirdi');
    notify(w.id, 'bitti', 'Demo görevi tamamlandı', { gorevId: task.id });
  });
}

// ---------- Görev akışı ----------
async function runTask(task) {
  try {
    if (!task.demo && !AGY) { task.durum = 'hata'; task.hata = 'Google Antigravity CLI (agy) bulunamadı. ofis.config.json içindeki agyPath alanına agy.exe yolunu yaz.'; return; }
    let adimlar;
    if (task.hedef === 'otomatik') {
      task.durum = 'planlaniyor';
      broadcastSoon();
      chatLog(CEO_ID, { k: 'gorevbas', gorevId: task.id, metin: task.metin, genel: '', proje: task.proje ? task.proje.ad : '', model: ceoModel() });
      chatLog(CEO_ID, { k: 'sistem', text: '🧠 Görevi okuyor, plan çıkarıyor…' });
      if (task.demo) {
        setStatus(CEO_ID, 'dusunuyor', 'planı çıkarıyor (demo)', task.id);
        log(CEO_ID, 'demo planı çıkarıyor');
        await sleep(2200);
        const ids = [...workers.keys()];
        const pick = ['backend-gelistirici', 'web-tasarimci'].filter((i) => workers.has(i));
        adimlar = (pick.length ? pick : ids.slice(0, 2)).map((id) => ({ birim: id, gorev: 'Demo görevi: ' + task.metin }));
        task.plan = { ozet: 'Demo planı: iş iki çalışana sırayla verildi.' };
        finishStatus(CEO_ID, 'bitti', 'plan hazır', task.id);
      } else {
        const p = await planWithCeo(task);
        if (p.error) {
          task.durum = p.error === 'durduruldu' ? 'durduruldu' : 'hata';
          task.hata = p.error;
          finishStatus(CEO_ID, 'hata', 'plan çıkmadı', task.id);
          return;
        }
        task.plan = { ozet: p.ozet };
        adimlar = p.adimlar;
        finishStatus(CEO_ID, 'bitti', 'plan hazır', task.id);
        log(CEO_ID, `plan: ${p.ozet || adimlar.map((a) => nameOf(a.birim)).join(' → ')}`);
        if (!adimlar.length) { task.durum = 'bitti'; task.sonuc = p.ozet || 'Bu iş için uygun çalışan bulunamadı.'; return; }
      }
    } else {
      adimlar = [{ birim: task.hedef, gorev: task.metin }];
    }
    task.adimlar = adimlar.map((a) => ({ birim: a.birim, rol: nameOf(a.birim), gorev: a.gorev, durum: 'bekliyor' }));
    if (task.hedef === 'otomatik') chatLog(CEO_ID, { k: 'plan', ozet: (task.plan && task.plan.ozet) || '', adimlar: task.adimlar.map((a) => ({ rol: a.rol, gorev: trimStr(a.gorev, 300) })) });
    task.durum = 'calisiyor';
    broadcastSoon();
    let prev = '';
    for (const step of task.adimlar) {
      if (task.durdur) { step.durum = 'durduruldu'; continue; }
      if (task.demo) await runDemoStep(task, step); else await runWorkerStep(task, step, prev);
      if (step.durum === 'bitti') prev = step.rapor || '';
      else { for (const s of task.adimlar) if (s.durum === 'bekliyor') s.durum = 'atlandi'; break; }
    }
    const all = task.adimlar;
    task.durum = task.durdur ? 'durduruldu' : all.every((s) => s.durum === 'bitti') ? 'bitti' : 'hata';
  } catch (e) {
    task.durum = 'hata'; task.hata = e.message;
  } finally {
    task.bitis = Date.now();
    if (task.hedef === 'otomatik') {
      const okay = task.durum === 'bitti';
      chatLog(CEO_ID, okay ? { k: 'sistem', text: `✅ Görev #${task.id} tamamlandı (${(task.adimlar || []).length} adım).` } : { k: 'hata', text: `Görev #${task.id} ${task.durum === 'durduruldu' ? 'durduruldu' : 'tamamlanamadı'}${task.hata ? ': ' + trimStr(task.hata, 300) : ''}` });
    }
    if ((task.adimlar || []).length > 1 || (task.hedef === 'otomatik' && task.durum !== 'durduruldu')) {
      if (task.durum === 'bitti') notify(CEO_ID, 'bitti', `Görev #${task.id} tamamlandı (${(task.adimlar || []).length} adım)`, { gorevId: task.id });
      else if (task.durum === 'hata') notify(CEO_ID, 'hata', `Görev #${task.id} tamamlanamadı: ${String(task.hata || 'bir adım hata verdi').slice(0, 90)}`, { gorevId: task.id });
    }
    for (const s of task.adimlar || []) { const st = status.get(s.birim); if (st && st.gorevId === task.id && st.durum === 'bekliyor') setStatus(s.birim, 'bosta'); }
    saveSoon();
    broadcastSoon();
  }
}

function createTask(metin, hedef, demo, proje) {
  const task = { id: ++taskSeq, metin, hedef, demo: !!demo, proje: proje || null, durum: 'bekliyor', olusturma: Date.now(), adimlar: [] };
  tasks.push(task);
  saveSoon();
  broadcastSoon();
  runTask(task);
  return task;
}

// ---------- Ajan ekleme (panelden) ----------
const TR_MAP = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', Ç: 'c', Ğ: 'g', İ: 'i', I: 'i', Ö: 'o', Ş: 's', Ü: 'u' };
const slug = (s) => String(s).replace(/[çğıöşüÇĞİIÖŞÜ]/g, (c) => TR_MAP[c]).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const YAZAR = ['read_file', 'write_file', 'edit_file', 'find_by_name', 'grep_search', 'list_dir', 'search_web', 'read_url_content', 'invoke_subagent'];
const YETKI = {
  okur: ['read_file', 'find_by_name', 'grep_search', 'list_dir', 'search_web', 'read_url_content', 'invoke_subagent'],
  yazar: YAZAR,
  gelistirici: [...YAZAR, 'run_command(node:*)', 'run_command(npm:*)', 'run_command(npx:*)', 'run_command(python:*)', 'run_command(py:*)', 'run_command(git status:*)', 'run_command(git diff:*)', 'run_command(git log:*)', 'run_command(git show:*)'],
};
const HEX_RE = /^#[0-9a-f]{6}$/i;
function agentMd(rol, aciklama) {
  return `# ${rol}

Sen ofisin ${rol} çalışanısın.

## Görevlerin
${aciklama}

## Nasıl çalışırsın
1. Görevi anla; gerekirse projeyi ve dosyaları incele, planla, uygula, çalıştırarak doğrula.
2. Yeni işlerde proje klasörü ofis talimatında verilir; mevcut projede orada çalış.
3. Emin olmadığın bir şeyi uydurma; raporda belirt.

## Kapsam
- Yalnızca kendi alanındaki işi yap. Görevin başka alanlara ait parçalarını yapma; raporda hangi çalışana verilmesi gerektiğini yaz.
- Kendi alanındaki işi başkasını beklemeden baştan sona sen bitir: anla, planla, yaz, çalıştır, doğrula.

## YAPMA
- Başka çalışanın klasörüne yazma. Mevcut dosyaları silme.
- Yayınlama, ödeme, e-posta veya mesaj gönderme.
- Şifre, API anahtarı veya token'ı hiçbir dosyaya yazma ve rapora koyma.

## Mevcut projede
- Görevde MEVCUT PROJE yolu verilirse orada çalış: önce README/GEMINI.md/AGENTS.md ve klasör yapısına bak, projenin düzenine uy.
- Yalnızca göreve ait ve kendi alanındaki dosyaları değiştir. Büyük yeniden yazım yapma.

## Rapor
Ne yapıldı, dosyalar nerede, nasıl çalıştırılır, onay bekleyen ne var. En fazla 8 satır.
`;
}
function setModel(b) {
  const m = String(b.model || '');
  if (b.varsayilan !== undefined) {
    if (!validModelId(b.varsayilan)) return { hata: 'Geçersiz model.' };
    modelOv.varsayilan = b.varsayilan;
  } else if (b.hepsi !== undefined) {
    if (!validModelId(b.hepsi)) return { hata: 'Geçersiz model.' };
    modelOv.varsayilan = b.hepsi;
    modelOv.ajanlar = {};
    if (CFG.genelMudur.model !== b.hepsi) modelOv.ajanlar[CEO_ID] = b.hepsi;
  } else {
    const id = String(b.id || '');
    if (id !== CEO_ID && !workers.has(id)) return { hata: 'Bilinmeyen ajan.' };
    if (m === '' || m === 'varsayilan') delete modelOv.ajanlar[id];
    else if (validModelId(m)) modelOv.ajanlar[id] = m;
    else return { hata: 'Geçersiz model.' };
  }
  saveModels(); rebuildWorkers(); broadcastSoon();
  return { ok: true };
}
function addAgent(b) {
  if (workers.size >= 40) return { hata: 'En fazla 40 ajan olabilir.' };
  const rol = String(b.rol || '').trim().replace(/\s+/g, ' ').slice(0, 40);
  if (rol.length < 2) return { hata: 'Unvan en az 2 harf olmalı.' };
  const aciklama = String(b.aciklama || '').trim().slice(0, 3000);
  if (aciklama.length < 5) return { hata: 'Bu ajanın ne iş yapacağını birkaç cümleyle yaz.' };
  const model = validModelId(b.model) ? b.model : defaultModel();
  const yetki = YETKI[b.yetki] ? b.yetki : 'yazar';
  let ekip = String(b.ekip || '');
  let yeniEkip = null;
  if (ekip === '__yeni') {
    const ad = String(b.yeniEkipAd || '').trim().slice(0, 30);
    if (ad.length < 2) return { hata: 'Yeni ekip adı en az 2 harf olmalı.' };
    let eid = slug(ad) || 'ekip', n = 2;
    const base = eid;
    while (allEkipler().some((e) => e.id === eid)) eid = base + '-' + n++;
    yeniEkip = { id: eid, ad, renk: HEX_RE.test(b.yeniEkipRenk || '') ? b.yeniEkipRenk : '#8b5cf6' };
    ekip = eid;
  } else if (!allEkipler().some((e) => e.id === ekip)) return { hata: 'Bilinmeyen ekip.' };
  let id = slug(rol) || 'ajan', n = 2;
  const base = id;
  while (id === CEO_ID || workers.has(id) || fs.existsSync(path.join(ROOT, 'calisanlar', id))) id = base + '-' + n++;
  const folder = path.join(ROOT, 'calisanlar', id);
  try {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'GEMINI.md'), agentMd(rol, aciklama));
  } catch (e) { return { hata: 'Klasör oluşturulamadı: ' + e.message }; }
  const pick = (a) => a[Math.floor(Math.random() * a.length)];
  if (yeniEkip) extra.ekipler.push(yeniEkip);
  extra.calisanlar.push({
    id, rol, ekip, aciklama: aciklama.replace(/\s+/g, ' ').slice(0, 160), model, araclarTam: true, araclar: YETKI[yetki], yetki,
    gorunum: { skin: pick(['#f4d3b4', '#f1c9a5', '#e8b98f', '#d9a679']), hair: pick(['#2d2a32', '#5b3a29', '#7a3b1e', '#b45309', '#1f2937', '#6d28d9', '#222222']), shirt: HEX_RE.test(b.renk || '') ? b.renk : pick(['#ef4444', '#14b8a6', '#6366f1', '#84cc16', '#f97316', '#0ea5e9']) },
  });
  saveExtra(); rebuildWorkers(); broadcastSoon();
  log(id, 'ofise katıldı');
  return { ok: true, id };
}
function removeAgent(id) {
  const i = extra.calisanlar.findIndex((c) => c.id === id);
  if (i < 0) return { hata: 'Yalnızca panelden eklenen ajanlar silinebilir.' };
  const [c] = extra.calisanlar.splice(i, 1);
  if (extra.ekipler.some((e) => e.id === c.ekip) && !extra.calisanlar.some((x) => x.ekip === c.ekip) && !CFG.calisanlar.some((x) => x.ekip === c.ekip)) extra.ekipler = extra.ekipler.filter((e) => e.id !== c.ekip);
  const ch = chats.get(id);
  if (ch && ch.proc) killTree(ch.proc);
  chats.delete(id); status.delete(id);
  saveExtra(); rebuildWorkers(); broadcastSoon();
  return { ok: true };
}

// ---------- Sohbet ----------
const CHAT_DIR = path.join(VERI, 'sohbet');
fs.mkdirSync(CHAT_DIR, { recursive: true });
const chats = new Map();
let permSeq = 0;
function chatOf(id) {
  let c = chats.get(id);
  if (!c) {
    const saved = readJson(path.join(CHAT_DIR, id + '.json'), {});
    c = { id, items: Array.isArray(saved.items) ? saved.items : [], sessionId: saved.sessionId || null, seq: saved.seq || 0, busy: false, proc: null, pending: new Map(), always: new Set(), cur: null, saveT: null };
    chats.set(id, c);
  }
  return c;
}
function saveChatSoon(c) {
  clearTimeout(c.saveT);
  c.saveT = setTimeout(() => { try { fs.writeFileSync(path.join(CHAT_DIR, c.id + '.json'), JSON.stringify({ sessionId: c.sessionId, seq: c.seq, items: c.items.slice(-300) })); } catch {} }, 800);
}
function chatEvent(id, payload) {
  const data = `event: chat\ndata: ${JSON.stringify({ agent: id, ...payload })}\n\n`;
  for (const res of clients) res.write(data);
}
function pushItem(c, item) {
  item.id = ++c.seq; item.t = Date.now();
  c.items.push(item);
  if (c.items.length > 400) c.items.splice(0, c.items.length - 400);
  saveChatSoon(c);
  chatEvent(c.id, { type: 'msg', item });
  return item;
}
function updItem(c, item, patch) { Object.assign(item, patch); saveChatSoon(c); chatEvent(c.id, { type: 'upd', id: item.id, patch }); }
function chatState(c) { chatEvent(c.id, { type: 'state', busy: c.busy, bekleyen: [...c.pending.values()].map((p) => p.item.id) }); broadcastSoon(); }
function chatSummary() {
  const o = {};
  for (const [id, c] of chats) o[id] = { busy: c.busy, bekleyen: c.pending.size, mesaj: c.items.length, arka: arka.has(id) };
  return o;
}
const trimStr = (s, n) => { s = String(s ?? ''); return s.length > n ? s.slice(0, n) + '…' : s; };
function permKey(tool, input) {
  input = input || {};
  if (tool === 'run_command' || tool === 'send_command_input' || tool === 'Bash') {
    const cmd = extractCmd(input);
    if (/[&|;<>`$()\n\r]/.test(cmd)) return null;
    const w = cmd.split(/\s+/)[0];
    return w ? 'run_command:' + w.toLowerCase() : null;
  }
  if (WRITE_TOOLS.has(tool)) {
    const p = extractPath(input);
    return p ? `${tool}:${path.dirname(p).toLowerCase()}` : null;
  }
  return tool;
}
function permView(input) {
  const o = {};
  for (const [k, v] of Object.entries(input || {})) o[k] = trimStr(typeof v === 'string' ? v : JSON.stringify(v), 1200);
  return o;
}
function chatPersona(id) {
  const projeler = extProjects.map((p) => `${p.ad} (${p.yol})`).join('; ') || 'yok';
  if (id === CEO_ID) {
    const list = [...workers.values()].map((w) => `- ${w.rol} (${w.id}): ${w.aciklama}`).join('\n');
    return [
      `Sen "${CFG.ofis.ad}" ofisinin Genel Müdürüsün ve şu an patronunla (kullanıcı) doğrudan konuşuyorsun. Türkçe, kısa ve net konuş.`,
      'Ekibin:', list,
      'Sorularını yanıtlar, işleri planlar, hangi çalışanın ne yapacağını anlatırsın. Dosya yazmaz, komut çalıştırmazsın; yalnızca okuyabilir ve internette arayabilirsin.',
      'Kullanıcı işi ekibe vermeni ya da başlatmanı açıkça isterse yanıtının SONUNA tam şu biçimde bir blok ekle; kullanıcı onay kartını görüp başlatır:',
      '```gorev', '{"hedef":"otomatik","metin":"<ekibe verilecek net görev metni>"}', '```',
      `Ekli projeler: ${projeler}. Gizli dosyaları (.env, anahtar, parola) okuma.`,
    ].join('\n');
  }
  const w = workers.get(id);
  return [
    `Sen "${CFG.ofis.ad}" ofisinde ${w.rol} olarak çalışıyorsun ve şu an patronunla (kullanıcı) doğrudan konuşuyorsun. Türkçe, kısa ve net konuş; gerekirse soru sorabilirsin.`,
    'Bulunduğun klasördeki GEMINI.md (ve varsa AGENTS.md) senin iş tanımındır; ona uy.',
    w.tek
      ? `KAPSAM: Sen ekibinin BAŞTAN SONA çalışanısın (rolün: ${w.rol}): işin tamamını, gereken küçük yan parçalarıyla birlikte kendin yap; yalnızca büyük ve derin uzmanlık gerektiren parçaları ilgili çalışana yönlendir.`
      : `KAPSAM: Yalnızca kendi uzmanlık alanındaki işi yap (rolün: ${w.rol}); diğerlerini ilgili çalışana yönlendir. Kendi alanındaki işi bağımsızca (anla, planla, yaz, çalıştır, doğrula) kendin yap.`,
    'Büyük ve parçalanabilir işlerde invoke_subagent aracıyla alt ajan (yardımcı) açabilirsin; küçük işlerde açma (token harcar). Alt ajanlara da aynı kapsam ve yasaklar geçerlidir.',
    'Bu bilgisayarda kullanıcının izniyle dosya okuyup yazabilir ve komut çalıştırabilirsin. İzin istemlerini kullanıcıya panel gösterir; reddedilirse nedenini sor ve alternatif öner. İzin gerektirmeyen işleri sormadan yap.',
    `Ortak projeler: ${PROJELER} . Ekli mevcut projeler: ${projeler}. Kullanıcı mevcut bir projeyi belirtirse orada çalış; sıfırdan istenen işleri ${path.join(PROJELER, '<proje-adi>')} altına kaydet.`,
    'YASAK: kullanıcıya sormadan yayınlama, mesaj/e-posta gönderme, ödeme, canlı veritabanına yazma, dosya silme. Gizli dosyaları (.env, anahtar, parola) okuma, değiştirme ya da yazdırma.',
  ].join('\n');
}
function answerPerm(c, reqId, karar) {
  const p = c.pending.get(reqId);
  if (!p) return false;
  c.pending.delete(reqId);
  if (karar === 'red') {
    p.reply(false);
    updItem(c, p.item, { durum: 'reddedildi' });
  } else {
    if (karar === 'hep' && p.key) c.always.add(p.key);
    p.reply(true);
    updItem(c, p.item, { durum: karar === 'hep' ? 'hep izin verildi' : 'izin verildi' });
  }
  readNotifs((n) => n.agent === c.id && n.tur === 'izin');
  if (c.busy) setStatus(c.id, 'calisiyor', 'çalışıyor', null);
  chatState(c);
  return true;
}
function stopChat(c) {
  c.stopped = true;
  for (const [rid] of [...c.pending]) answerPerm(c, rid, 'red');
  killTree(c.proc);
}

// Görev sürerken gelen mesaj: hızlı yanıt
async function quickStatus(c, text) {
  const id = c.id;
  let from = 0;
  for (let i = c.items.length - 1; i >= 0; i--) if (c.items[i].k === 'gorevbas') { from = i; break; }
  const lines = [];
  for (const it of c.items.slice(from, -1)) {
    if (it.quick) continue;
    if (it.k === 'gorevbas') lines.push('GÖREV: ' + trimStr(it.metin, 600));
    else if (it.k === 'plan') lines.push('PLAN: ' + trimStr(it.ozet + ' | ' + (it.adimlar || []).map((a) => a.rol + ': ' + a.gorev).join(' ; '), 500));
    else if (it.k === 'sistem') lines.push('DURUM: ' + trimStr(it.text, 160));
    else if (it.k === 'arac') lines.push('ARAÇ: ' + trimStr(it.text, 120) + (it.sonuc ? ' → ' + trimStr(String(it.sonuc).replace(/\s+/g, ' '), 100) : ''));
    else if (it.k === 'asistan') lines.push('AJAN YAZDI: ' + trimStr(it.text.replace(/\s+/g, ' '), 260));
    else if (it.k === 'hata') lines.push('HATA: ' + trimStr(it.text, 160));
  }
  const st = status.get(id) || {};
  const gb = c.items[from];
  const gecen = gb && gb.k === 'gorevbas' ? Math.round((Date.now() - gb.t) / 1000) : 0;
  const rol = nameOf(id);
  const sys = [
    `Sen "${CFG.ofis.ad}" ofisinde ${rol} olarak çalışan bir ajansın ve şu an bir görev üzerinde çalışıyorsun. Patronun görevin ortasında sana bir şey yazdı. Aşağıdaki kayıt senin şu ana kadar yaptıklarındır.`,
    'YALNIZCA şu JSON\'u döndür, başka hiçbir şey yazma: {"tur":"durum" veya "is","yanit":"..."}',
    '- "durum": patron ilerlemeyi, ne yaptığını, ne kadar kaldığını, sorunu ya da herhangi bir soruyu soruyorsa. Birinci tekil şahısla, Türkçe, kısa (en çok 6 cümle) yanıtla: nelerin bittiğini, şu an ne yaptığını ve kalan işi kabaca anlat. Kalan süreyi kesin bilemezsin; verirsen "tahminen" de ve yalnızca kayıttaki adımlara dayandır. Kayıtta olmayan bir şeyi uydurma.',
    '- "is": patron yeni bir iş, değişiklik ya da dosya işlemi istiyorsa. yanit: bu isteği şu anki görev bitince yapacağını söyleyen tek cümle (örn. "Anladım, şu anki görevi bitirince bunu yapacağım.").',
  ].join('\n');
  const user = `KAYIT (görev ${gecen} sn önce başladı; şu anki etkinlik: ${st.aktivite || 'bilinmiyor'}; durum: ${st.durum || '?'}):\n${lines.slice(-70).join('\n') || '(henüz kayıt yok)'}\n\nPATRONUN MESAJI: ${trimStr(text, 1500)}`;
  c.busy = true; chatState(c);
  let out = null;
  try {
    const mId = fastModel();
    const r = await runAcpTurn({
      cwd: ROOT,
      model: mId,
      promptText: user,
      systemPrompt: sys,
      onPermission: ({ reply }) => reply(false),
    });
    if (!r.error) {
      if (r.usage) addUsage(id, r.usage, estimateCostUsd(mId, r.usage));
      const t = String(r.text || r.fullText || '');
      const a = t.indexOf('{'), b = t.lastIndexOf('}');
      let j = null;
      if (a >= 0 && b > a) { try { j = JSON.parse(t.slice(a, b + 1)); } catch {} }
      if (j && typeof j.yanit === 'string' && j.yanit.trim()) out = { tur: j.tur === 'is' ? 'is' : 'durum', yanit: j.yanit.trim() };
      else if (t.trim()) out = { tur: 'durum', yanit: t.trim() };
    }
  } catch {}
  c.busy = false;
  if (out) pushItem(c, { k: 'asistan', text: trimStr(out.yanit, 1500), quick: true });
  chatState(c);
  return out ? out.tur : null;
}

async function chatTurn(c, text, retried) {
  const isCeo = c.id === CEO_ID;
  if (!retried) pushItem(c, { k: 'kullanici', text });
  const st = status.get(c.id);
  const onTask = !!(st && st.gorevId && ['calisiyor', 'dusunuyor', 'bekliyor'].includes(st.durum));
  let ack = false;
  if (!retried && onTask && !c.busy && AGY) {
    const r = await quickStatus(c, text);
    if (r === 'durum') return;
    ack = r === 'is';
  }
  if (!retried && st && ['calisiyor', 'dusunuyor', 'bekliyor'].includes(st.durum) && !c.busy && !ack) {
    pushItem(c, { k: 'sistem', text: 'Bu ajan şu an bir görevde. Görev bitince mesajına yanıt verecek.' });
  }
  c.busy = true; c.stopped = false;
  chatState(c);
  await withLock(c.id, async () => {
    if (c.stopped) { c.busy = false; chatState(c); return; }
    setStatus(c.id, 'dusunuyor', 'sohbet: yanıtlıyor', null);
    const w = isCeo ? null : workers.get(c.id);
    const cwd = isCeo ? ROOT : w.folder;
    const modelId = isCeo ? ceoModel() : w.model;
    const tools = isCeo ? YETKI.okur : w.tools;
    const extDirs = extProjects.filter((p) => fs.existsSync(p.yol)).map((p) => p.yol);
    const addDirs = [PROJELER, ...extDirs];
    const allowedDirs = [cwd, PROJELER, ...extDirs];
    let lastText = '';

    const r = await runAcpTurn({
      cwd,
      model: modelId,
      promptText: text,
      systemPrompt: chatPersona(c.id),
      resumeSessionId: c.sessionId,
      addDirs,
      agentId: c.id,
      onSpawn: (child) => { c.proc = child; },
      onTextDelta: (delta) => {
        if (!c.cur) c.cur = pushItem(c, { k: 'asistan', text: '' });
        c.cur.text += delta;
        lastText = c.cur.text;
        chatEvent(c.id, { type: 'delta', id: c.cur.id, text: delta });
        const sn = status.get(c.id);
        if (sn && sn.aktivite !== 'yanıt yazıyor' && !c.pending.size) setStatus(c.id, 'calisiyor', 'yanıt yazıyor', null);
      },
      onToolStart: ({ id, name, input }) => {
        if (c.cur) { saveChatSoon(c); c.cur = null; }
        const d = describeTool(name, input);
        pushItem(c, { k: 'arac', tool: name, toolId: id, text: d, girdi: permView(input) });
        if (isSub(name)) altStart(c.id, id);
        if (!c.pending.size) setStatus(c.id, 'calisiyor', d, null);
        log(c.id, 'sohbet: ' + d);
      },
      onToolEnd: ({ id, output, isError }) => {
        altEnd(c.id, id);
        const it = [...c.items].reverse().find((x) => x.toolId === id);
        if (it) updItem(c, it, { sonuc: trimStr(output, 600), hata: !!isError });
      },
      onPermission: ({ toolName, input, title, reply }) => {
        const decision = evalAcpPermission({
          toolName,
          input,
          cwd,
          allowedTools: tools,
          allowedDirs,
          interactive: true,
          alwaysSet: c.always,
          readOnly: isCeo,
        });
        if (decision === 'allow') { reply(true); return; }
        if (decision === 'deny') { reply(false); return; }
        const reqId = 'perm-' + (++permSeq);
        const key = permKey(toolName, input);
        const cmd = extractCmd(input);
        const item = pushItem(c, {
          k: 'izin',
          tool: toolName,
          aciklama: trimStr(title || '', 200),
          girdi: permView(input),
          reqId,
          durum: 'bekliyor',
          hepMumkun: !!key,
        });
        c.pending.set(reqId, { item, input, key, reply });
        setStatus(c.id, 'calisiyor', '⚠ izin bekliyor', null);
        notify(c.id, 'izin', `${nameOf(c.id)} izin istiyor: ${toolName}${cmd ? ' ' + trimStr(cmd, 50) : ''}`);
        chatState(c);
      },
    });

    c.proc = null; c.cur = null;
    altClear(c.id);
    for (const [rid, p] of [...c.pending]) { updItem(c, p.item, { durum: 'iptal edildi' }); c.pending.delete(rid); }
    readNotifs((n) => n.agent === c.id && n.tur === 'izin');
    c.busy = false;

    if (r.sessionId) c.sessionId = r.sessionId;
    if (r.usage) addUsage(c.id, r.usage, estimateCostUsd(modelId, r.usage));
    if (!lastText && r.text) lastText = r.text;

    if (c.stopped) {
      pushItem(c, { k: 'sistem', text: 'Durduruldu.' });
      finishStatus(c.id, 'hata', 'durduruldu', null);
    } else if (r.error) {
      const msg = String(r.error || 'Yanıt alınamadı.');
      pushItem(c, { k: 'hata', text: trimStr(msg, 600) });
      finishStatus(c.id, 'hata', 'yanıt verilemedi', null);
      notify(c.id, 'hata', 'Sohbet hatası: ' + trimStr(msg.replace(/\s+/g, ' '), 90));
    } else {
      finishStatus(c.id, 'bitti', 'yanıt hazır', null);
      notify(c.id, 'yanit', firstLine(lastText) || 'Yanıt hazır');
      if (isCeo) {
        const m = /```gorev\s*([\s\S]*?)```/.exec(lastText);
        if (m) {
          try {
            const g = JSON.parse(m[1]);
            const hedef = g.hedef === 'otomatik' || workers.has(g.hedef) ? g.hedef : 'otomatik';
            if (typeof g.metin === 'string' && g.metin.trim()) pushItem(c, { k: 'gorev', metin: g.metin.trim().slice(0, 4000), hedef, durum: 'onay bekliyor' });
          } catch {}
        }
      }
    }
    chatState(c);
    saveChatSoon(c);
  });
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
function hostOk(req) { return HOSTS.has(String(req.headers.host || '').toLowerCase()); }
function originOk(req) {
  const o = req.headers.origin;
  if (!o) return true;
  try { return HOSTS.has(new URL(o).host.toLowerCase()); } catch { return false; }
}
const postOk = (req) => originOk(req) && String(req.headers['content-type'] || '').includes('application/json');
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 1e6) { reject(new Error('çok büyük')); req.destroy(); } });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { reject(new Error('geçersiz JSON')); } });
  });
}

const server = http.createServer(async (req, res) => {
  if (!hostOk(req)) return send(res, 403, { hata: 'Yasak host' });
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  try {
    if (url.pathname === '/api/akis' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/durum' && req.method === 'GET') return send(res, 200, snapshot());
    if (url.pathname === '/api/gorev' && req.method === 'POST') {
      if (!originOk(req) || !String(req.headers['content-type'] || '').includes('application/json')) return send(res, 403, { hata: 'Yasak' });
      const b = await readBody(req);
      const metin = String(b.metin || '').trim();
      const hedef = String(b.hedef || 'otomatik');
      if (!metin) return send(res, 400, { hata: 'Görev metni boş.' });
      if (metin.length > 20000) return send(res, 400, { hata: 'Görev çok uzun.' });
      if (hedef !== 'otomatik' && !workers.has(hedef)) return send(res, 400, { hata: 'Bilinmeyen çalışan.' });
      if (!b.demo && !AGY) return send(res, 500, { hata: 'Google Antigravity CLI (agy) bulunamadı.' });
      const rp = resolveProject(b.proje);
      if (rp.hata) return send(res, 400, { hata: rp.hata });
      const t = createTask(metin, hedef, !!b.demo, rp.proje);
      return send(res, 200, { id: t.id });
    }
    if (url.pathname === '/api/klasor-onerileri' && req.method === 'GET') return send(res, 200, { oneriler: folderSuggestions() });
    if ((url.pathname === '/api/proje' || url.pathname === '/api/proje/sil') && req.method === 'POST') {
      if (!originOk(req) || !String(req.headers['content-type'] || '').includes('application/json')) return send(res, 403, { hata: 'Yasak' });
      const b = await readBody(req);
      if (url.pathname === '/api/proje/sil') {
        extProjects = extProjects.filter((p) => normPath(p.yol) !== normPath(b.yol || ''));
        saveProjects(); broadcastSoon();
        return send(res, 200, { ok: true });
      }
      const c = checkProjectPath(b.yol);
      if (!c.yol) return send(res, 400, { hata: c.hata });
      if (extProjects.some((p) => normPath(p.yol) === normPath(c.yol))) return send(res, 400, { hata: 'Bu klasör zaten ekli.' });
      extProjects.push({ ad: String(b.ad || path.basename(c.yol)).slice(0, 60), yol: c.yol });
      saveProjects(); broadcastSoon();
      return send(res, 200, { ok: true });
    }
    const m = url.pathname.match(/^\/api\/gorev\/(\d+)\/durdur$/);
    if (m && req.method === 'POST') {
      if (!originOk(req) || !String(req.headers['content-type'] || '').includes('application/json')) return send(res, 403, { hata: 'Yasak' });
      const t = tasks.find((x) => x.id === Number(m[1]));
      if (!t) return send(res, 404, { hata: 'Görev yok.' });
      t.durdur = true;
      killTree(children.get(t.id));
      broadcastSoon();
      return send(res, 200, { ok: true });
    }
    // ---- ajanlar ----
    if ((url.pathname === '/api/ajan' || url.pathname === '/api/ajan/sil') && req.method === 'POST') {
      if (!postOk(req)) return send(res, 403, { hata: 'Yasak' });
      const b = await readBody(req);
      const r = url.pathname === '/api/ajan' ? addAgent(b) : removeAgent(String(b.id || ''));
      return send(res, r.hata ? 400 : 200, r);
    }
    if (url.pathname === '/api/model' && req.method === 'POST') {
      if (!postOk(req)) return send(res, 403, { hata: 'Yasak' });
      const r = setModel(await readBody(req));
      return send(res, r.hata ? 400 : 200, r);
    }
    if (url.pathname === '/api/masada' && req.method === 'POST') {
      if (!postOk(req)) return send(res, 403, { hata: 'Yasak' });
      const b = await readBody(req);
      const w = seatWaiters.get(String(b.id || ''));
      if (w) w();
      return send(res, 200, { ok: true });
    }
    // ---- bildirimler ----
    if (url.pathname === '/api/bildirim/oku' && req.method === 'POST') {
      if (!postOk(req)) return send(res, 403, { hata: 'Yasak' });
      const b = await readBody(req);
      readNotifs((n) => b.hepsi === true || (b.id != null && n.id === Number(b.id)) || (b.agent && n.agent === b.agent && (!b.tur || n.tur === b.tur)));
      return send(res, 200, { ok: true });
    }
    // ---- sohbet ----
    const sm = url.pathname.match(/^\/api\/sohbet\/([a-z0-9-]+)(?:\/(mesaj|izin|durdur|sifirla|gorev|arka-kapat))?$/);
    if (sm) {
      const id = sm[1], act = sm[2];
      if (id !== CEO_ID && !workers.has(id)) return send(res, 404, { hata: 'Ajan bulunamadı.' });
      const c = chatOf(id);
      if (!act && req.method === 'GET') return send(res, 200, { gecmis: c.items.slice(-200), busy: c.busy, bekleyen: [...c.pending.values()].map((p) => p.item.id) });
      if (act && req.method === 'POST') {
        if (!postOk(req)) return send(res, 403, { hata: 'Yasak' });
        const b = await readBody(req);
        if (act === 'mesaj') {
          const metin = String(b.metin || '').trim();
          if (!metin) return send(res, 400, { hata: 'Mesaj boş.' });
          if (metin.length > 20000) return send(res, 400, { hata: 'Mesaj çok uzun.' });
          if (!AGY) return send(res, 500, { hata: 'Google Antigravity CLI (agy) bulunamadı.' });
          if (c.busy) return send(res, 409, { hata: 'Önceki mesaj hâlâ yanıtlanıyor. Bitmesini bekle ya da Durdur\'a bas.' });
          chatTurn(c, metin);
          return send(res, 200, { ok: true });
        }
        if (act === 'izin') return send(res, 200, { ok: answerPerm(c, String(b.id || ''), ['izin', 'hep', 'red'].includes(b.karar) ? b.karar : 'red') });
        if (act === 'durdur') { if (c.busy) stopChat(c); return send(res, 200, { ok: true }); }
        if (act === 'arka-kapat') return send(res, 200, { ok: killLinger(id) });
        if (act === 'sifirla') {
          if (c.busy) return send(res, 409, { hata: 'Önce yanıtı durdur.' });
          c.items = []; c.sessionId = null; c.always.clear(); saveChatSoon(c);
          chatEvent(id, { type: 'reset' });
          return send(res, 200, { ok: true });
        }
        if (act === 'gorev') {
          const it = c.items.find((x) => x.id === Number(b.itemId) && x.k === 'gorev' && x.durum === 'onay bekliyor');
          if (!it) return send(res, 400, { hata: 'Onay bekleyen görev bulunamadı.' });
          if (b.onay === false) { updItem(c, it, { durum: 'vazgeçildi' }); return send(res, 200, { ok: true }); }
          const t = createTask(it.metin, it.hedef, false, null);
          updItem(c, it, { durum: 'başlatıldı', gorevId: t.id });
          return send(res, 200, { ok: true, id: t.id });
        }
      }
    }
    // statik dosyalar
    if (req.method === 'GET') {
      const rel = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
      const file = path.resolve(PUBLIC, rel);
      if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Yasak', 'text/plain; charset=utf-8');
      if (fs.existsSync(file) && fs.statSync(file).isFile()) return send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
    }
    send(res, 404, 'Bulunamadı', 'text/plain; charset=utf-8');
  } catch (e) {
    send(res, 500, { hata: e.message });
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`Port ${PORT} dolu. Ofis zaten açık olabilir: http://localhost:${PORT}  (ya da ofis.config.json içinden portu değiştir)`);
  else console.error(e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  ${CFG.ofis.ad} açık: http://localhost:${PORT}`);
  console.log(`  Çalışan sayısı: ${workers.size}`);
  console.log(`  Antigravity (agy): ${AGY || 'BULUNAMADI (demo modu çalışır)'}`);
  if (process.env.GEMINI_API_KEY) console.log('  UYARI: GEMINI_API_KEY tanımlı. Bu durumda Google Antigravity hesabın yerine doğrudan ücretli Gemini API kullanılabilir.');
  console.log('');
});
