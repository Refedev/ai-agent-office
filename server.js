'use strict';
// Ajan Ofisi sunucusu: bağımlılıksız Node.js. Yalnızca 127.0.0.1 dinler.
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

// ---------- Çalışanlar ----------
const CEO_ID = 'genel-mudur';
const PICKUP_MS = Number((CFG.ofis && CFG.ofis.gorevAlmaEnFazla) ?? 30000); // karakterin görevi alıp masasına oturmasını en fazla bu kadar bekle (ms)
const MODEL_DEFAULT = (CFG.varsayilan && CFG.varsayilan.model) || 'sonnet';
const TOOLS_DEFAULT = (CFG.varsayilan && CFG.varsayilan.araclar) || ['Read', 'Glob', 'Grep'];
const FORBIDDEN = (CFG.yasakKlasorler || []).map((p) => path.resolve(ROOT, p).toLowerCase());

// Panelden eklenen ajanlar/ekipler veri klasöründe tutulur (ofis.config.json'a dokunulmaz).
const EXTRA_FILE = path.join(VERI, 'ofis-ek.json');
let extra = { ekipler: [], calisanlar: [] };
try { extra = { ekipler: [], calisanlar: [], ...JSON.parse(fs.readFileSync(EXTRA_FILE, 'utf8')) }; } catch {}
const saveExtra = () => { try { fs.writeFileSync(EXTRA_FILE, JSON.stringify(extra, null, 1)); } catch (e) { console.error('Ajan listesi yazılamadı:', e.message); } };
const allEkipler = () => [...CFG.ekipler, ...extra.ekipler];

// Model ayarları (panelden değiştirilir): veri/modeller.json -> { varsayilan: 'sonnet'|null, ajanlar: { <id>: 'opus' } }
const MODELS = ['haiku', 'sonnet', 'opus'];
const MODELS_FILE = path.join(VERI, 'modeller.json');
let modelOv = { varsayilan: null, ajanlar: {}, ...readJson(MODELS_FILE, {}) };
if (!modelOv.ajanlar || typeof modelOv.ajanlar !== 'object') modelOv.ajanlar = {};
if (!MODELS.includes(modelOv.varsayilan)) modelOv.varsayilan = null;
const saveModels = () => { try { fs.writeFileSync(MODELS_FILE, JSON.stringify(modelOv, null, 1)); } catch (e) { console.error('Model ayarı yazılamadı:', e.message); } };
const defaultModel = () => modelOv.varsayilan || MODEL_DEFAULT;
const ceoModel = () => (MODELS.includes(modelOv.ajanlar[CEO_ID]) ? modelOv.ajanlar[CEO_ID] : (CFG.genelMudur.model || defaultModel()));

const workers = new Map();
function rebuildWorkers() {
  workers.clear();
  const list = [...CFG.calisanlar.map((c) => ({ ...c, dinamik: false })), ...extra.calisanlar.map((c) => ({ ...c, dinamik: true }))];
  for (const c of list) {
    const folder = path.resolve(ROOT, c.klasor || path.join('calisanlar', c.id));
    if (FORBIDDEN.some((f) => folder.toLowerCase().startsWith(f))) {
      console.error(`[HATA] ${c.id}: klasör yasak klasörler listesinde, atlandı.`);
      continue;
    }
    if (!fs.existsSync(path.join(folder, 'CLAUDE.md'))) {
      console.error(`[UYARI] ${c.id}: ${folder} içinde CLAUDE.md yok (iş tanımı olmayan çalışan).`);
    }
    workers.set(c.id, {
      ...c,
      folder,
      model: MODELS.includes(modelOv.ajanlar[c.id]) ? modelOv.ajanlar[c.id] : (c.model || defaultModel()),
      tools: c.araclarTam ? [...(c.araclar || [])] : [...new Set([...TOOLS_DEFAULT, ...(c.araclar || [])])],
    });
  }
}
rebuildWorkers();

// ---------- Claude yolu ----------
function findClaude() {
  const ok = (p) => p && fs.existsSync(p) && fs.statSync(p).isFile();
  if (ok(process.env.CLAUDE_PATH)) return process.env.CLAUDE_PATH;
  if (CFG.claudePath && CFG.claudePath !== 'auto' && ok(CFG.claudePath)) return CFG.claudePath;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && ok(path.join(dir, exe))) return path.join(dir, exe);
  }
  const home = os.homedir();
  const fixed = [path.join(home, '.local', 'bin', exe), path.join(home, '.claude', 'local', exe)];
  for (const p of fixed) if (ok(p)) return p;
  // Claude masaüstü uygulamasının getirdiği sürüm
  const bases = [];
  if (process.env.LOCALAPPDATA) bases.push(path.join(process.env.LOCALAPPDATA, 'Claude-Data'));
  if (process.env.APPDATA) bases.push(path.join(process.env.APPDATA, 'Claude'));
  let best = null;
  const kids = (d) => { try { return fs.readdirSync(d).map((n) => path.join(d, n)); } catch { return []; } };
  for (const b of bases) {
    for (const a of kids(b)) {
      const cc = path.join(a, 'claude-code');
      for (const v of kids(cc)) {
        for (const h of [v, ...kids(v)]) {
          const p = path.join(h, exe);
          if (ok(p)) {
            const m = fs.statSync(p).mtimeMs;
            if (!best || m > best.m) best = { p, m };
          }
        }
      }
    }
  }
  return best ? best.p : null;
}
const CLAUDE = findClaude();

function cleanEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) {
    if (k === 'CLAUDECODE') delete env[k];
    else if (k.startsWith('CLAUDE_CODE_') && !/OAUTH_TOKEN|USE_BEDROCK|USE_VERTEX|USE_FOUNDRY/.test(k)) delete env[k];
  }
  return env;
}

// ---------- Kayıtlar ----------
function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
let tasks = readJson(TASKS_FILE, []);
let usage = readJson(USAGE_FILE, { days: {} });
// Önceki oturumdan yarım kalan görevleri kapat
for (const t of tasks) {
  if (['bekliyor', 'planlaniyor', 'calisiyor'].includes(t.durum)) {
    t.durum = 'durduruldu';
    for (const s of t.adimlar || []) if (['bekliyor', 'calisiyor'].includes(s.durum)) s.durum = 'durduruldu';
  }
}
let taskSeq = tasks.reduce((m, t) => Math.max(m, t.id || 0), 0);

// ---------- Projeler: mevcut klasörlere erişim ----------
// Ofiste yapılanlar (projeler/) kendiliğinden listelenir. Başka yerdeki projeler yalnızca sen panelden eklersen açılır.
const PROJ_FILE = path.join(VERI, 'projeler.json');
let extProjects = readJson(PROJ_FILE, []).filter((p) => p && typeof p.yol === 'string' && typeof p.ad === 'string');
function saveProjects() { try { fs.writeFileSync(PROJ_FILE, JSON.stringify(extProjects, null, 1)); } catch (e) { console.error('Proje listesi yazılamadı:', e.message); } }
const inside = (child, parent) => { const rel = path.relative(parent, child); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
const DENY_RE = /[\\/](\.ssh|\.aws|\.gnupg|\.kube|\.claude|AppData|Windows|Program Files|Program Files \(x86\))([\\/]|$)/i;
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
  if (real.toLowerCase() === os.homedir().toLowerCase()) return { hata: 'Kullanıcı klasörünün tamamı eklenemez.' };
  if (path.dirname(real).toLowerCase() === os.homedir().toLowerCase() && BROAD_RE.test(path.basename(real))) return { hata: 'Bu klasör çok geniş. İçindeki tek bir projeyi ekle.' };
  if (inside(ROOT, real)) return { hata: 'Ofisin kendisi ya da üst klasörü eklenemez.' };
  if (inside(real, PROJELER)) return { hata: 'Bu klasör zaten ofisin projeler klasöründe; listede kendiliğinden görünür.' };
  if (inside(real, ROOT)) return { hata: 'Ofisin iç klasörleri eklenemez.' };
  if (DENY_RE.test(real + path.sep)) return { hata: 'Bu klasör hassas bir sistem/kimlik klasörü, eklenemez.' };
  if (FORBIDDEN.some((f) => real.toLowerCase().startsWith(f))) return { hata: 'Bu klasör yasak klasörler listesinde.' };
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
    const p = extProjects.find((x) => x.yol.toLowerCase() === sel.slice(4).toLowerCase());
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
      if (!c.yol || extProjects.some((p) => p.yol.toLowerCase() === c.yol.toLowerCase())) continue;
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
process.on('exit', () => { try { for (const a of arka.values()) require('child_process').spawnSync('taskkill', ['/pid', String(a.child.pid), '/T', '/F'], { windowsHide: true }); } catch {} try { fs.writeFileSync(TASKS_FILE, JSON.stringify(tasks.slice(-100), null, 1)); fs.writeFileSync(USAGE_FILE, JSON.stringify(usage)); } catch {} });

// Alt ajanların token'ı yalnızca modelUsage içinde toplanır (usage ana ajanı sayar); doğru toplam için onu kullan.
function normUsage(res) {
  const mu = res && res.modelUsage;
  if (mu && typeof mu === 'object') {
    let i = 0, o = 0, cc = 0, cr = 0;
    for (const m of Object.values(mu)) { i += m.inputTokens || 0; o += m.outputTokens || 0; cc += m.cacheCreationInputTokens || 0; cr += m.cacheReadInputTokens || 0; }
    if (i + o + cc + cr > 0) return { input_tokens: i, output_tokens: o, cache_creation_input_tokens: cc, cache_read_input_tokens: cr };
  }
  return (res && res.usage) || null;
}

const dayKey = (d = new Date()) => d.toLocaleDateString('sv-SE');
function addUsage(id, u, cost) {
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
const status = new Map(); // id -> {durum, aktivite, gorevId}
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

// ---------- Alt ajanlar: bir ajan Agent aracıyla yardımcı açınca panelde görünür ----------
const altMap = new Map(); // ajan id -> Set(toolId)
const isSub = (name) => name === 'Agent' || name === 'Task';
function altStart(id, toolId) { const s = altMap.get(id) || new Set(); s.add(toolId); altMap.set(id, s); broadcastSoon(); }
function altEnd(id, toolId) { const s = altMap.get(id); if (s && s.delete(toolId)) { if (!s.size) altMap.delete(id); broadcastSoon(); } }
function altClear(id) { if (altMap.delete(id)) broadcastSoon(); }

// ---------- Bildirimler (karakterin üstünde kutu + tarayıcı bildirimi) ----------
let notifSeq = 0;
const notifs = [];
function notify(agent, tur, metin, extra = {}) {
  // Aynı ajanın aynı türdeki okunmamış izin bildirimi tekrarlanmasın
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
    modeller: { secenekler: MODELS, varsayilan: defaultModel() },
    calisanlar: [...workers.values()].map((w) => ({ id: w.id, rol: w.rol, ekip: w.ekip, aciklama: w.aciklama, model: w.model, gorunum: w.gorunum, araclar: w.tools, dinamik: !!w.dinamik, tek: !!w.tek })),
    bildirimler: notifs.filter((n) => !n.okundu).slice(-40),
    sohbet: chatSummary(),
    gorevAlmaSuresi: PICKUP_MS,
    durum: st,
    gorevler: tasks.slice(-40).reverse().map(publicTask),
    kullanim: usageView(),
    akis: feed.slice(-80),
    projeler: { kayitli: extProjects, ofiste: ofisProjects() },
    claudeVar: !!CLAUDE,
    apiAnahtariUyari: !!process.env.ANTHROPIC_API_KEY,
    bugun: dayKey(),
  };
}

// ---------- Claude çağrıları ----------
const children = new Map(); // taskId -> child
// Gizli dosyalar: Read aracıyla okunamaz (Bash ile dolaşma ihtimaline karşı kurallar da bunu yasaklar)
const DENY_READ = ['Read(**/.env)', 'Read(**/.env.*)', 'Read(**/*.pem)', 'Read(**/*.key)', 'Read(**/id_rsa*)'];
const projectRule = (proje) => proje
  ? `MEVCUT PROJE: ${proje.yol} . Görev bu projeyle ilgili; dosyaları bu klasörde oku ve düzenle. Önce README, CLAUDE.md, paket/yapılandırma dosyalarına ve klasör yapısına bak; projenin dil, kütüphane ve kod düzenine uy. Yalnızca göreve ait ve kendi alanındaki dosyaları değiştir. Büyük yeniden yazım yapma. Yeni dosyalar bu klasör içinde, projenin düzenine uygun yere konur; bu klasörün dışına dosya yazma.`
  : `Bu yeni bir iştir, sıfırdan yapılır ve diske kaydedilir. Ortak projeler şu klasörde yapılır: ${PROJELER} . Görevde proje adı verilmediyse görevden türet (küçük harf, tire). Dosyaları ${path.join(PROJELER, '<proje-adi>')} altına yaz; bu klasörün dışına dosya yazma.`;
const OFFICE_RULES = (w, proje) => [
  `Sen "${CFG.ofis.ad}" ofisinde ${w.rol} olarak çalışıyorsun. Patronun ofisin sahibi.`,
  'Bulunduğun klasördeki CLAUDE.md bu işin kurallarıdır; ona sadık kal.',
  w.tek
    ? `KAPSAM: Sen ekibinin BAŞTAN SONA çalışanısın (rolün: ${w.rol}). İşin tamamını tek oturumda kendin bitir (anlama, planlama, yazma, çalıştırma, doğrulama); işi bitirmek için gereken küçük yan parçaları (ör. basit bir form sunucusu, küçük bir görsel) da sen yap. Yalnızca büyük ve derin uzmanlık gerektiren parçaları yapma; raporda hangi çalışana verilmesi gerektiğini yaz. Aynı şeyi tekrar tekrar okuma.`
    : `KAPSAM: Yalnızca kendi uzmanlık alanındaki işi yap (rolün: ${w.rol}). Görevin başka alanlara ait parçalarını yapma; raporda bunların hangi çalışana verilmesi gerektiğini yaz. Kendi alanındaki işin tamamını (projeyi anlama, planlama, yazma, çalıştırma, doğrulama) bağımsızca, başkasından yardım beklemeden kendin yap.`,
  'ALT AJAN: Büyük ve parçalanabilir işlerde Agent aracıyla alt ajan (yardımcı) açabilirsin; küçük işlerde açma, çünkü her alt ajan token harcar. Alt ajanlara da aynı kapsam ve yasaklar geçerlidir; sonuçlarını kendin doğrula.',
  projectRule(proje),
  'Bu bir arka plan görevidir: sana soru soramazlar. En makul varsayımla işi bitir ve varsayımlarını raporda belirt.',
  'YASAK: hiçbir şeyi yayınlama, paylaşma, mesaj veya e-posta gönderme, ödeme veya sipariş yapma, canlı veritabanına yazma, mevcut dosyaları silme. Gerekirse taslağını hazırla ve raporda "onay gerekiyor" yaz.',
  'Gizli dosyaları (.env, anahtar, parola, token) okuma, değiştirme ya da rapora yazma.',
  'Bitirince kısa bir rapor yaz: ne yapıldı, dosyalar nerede (tam yol), nasıl çalıştırılır, onay bekleyen ne var. En fazla 8 satır.',
].join('\n');

// Satır satır olay (stream-json) dinleyen çalıştırıcı
function runStream(args, stdinText, cwd, taskId, onEvent, agentId) {
  return new Promise((resolve0) => {
    let fin = false;
    const resolve = (v) => { if (!fin) { fin = true; resolve0(v); } };
    let child;
    try {
      child = spawn(CLAUDE, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (e) { return resolve({ error: e.message }); }
    children.set(taskId, child);
    let err = '', buf = '', result = null, session = null;
    const t0 = Date.now();
    child.on('error', (e) => { children.delete(taskId); resolve({ error: e.message }); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText, 'utf8');
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    child.stdout.on('data', (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line) continue;
        let ev;
        try { ev = JSON.parse(line); } catch { continue; }
        if (ev.session_id) session = ev.session_id;
        if (ev.type === 'result') {
          result = ev;
          // Ajan arka planda sunucu açık bıraktıysa claude süreci çıkmaz; görev bitmiş sayılır, süreç 'arka plan' olarak kaydedilir.
          setTimeout(() => { if (child.exitCode === null && !fin) { lingerSet(agentId || taskId, child, t0); children.delete(taskId); resolve({ code: null, err, result, session }); } }, 3000);
        }
        try { onEvent(ev); } catch (e) { console.error('olay hatası', e.message); }
      }
    });
    // 'close' yerine 'exit': ajan arka planda bir sunucu başlatıp açık bırakırsa (ör. "siteyi çalıştır") borular kapanmaz, 'close' hiç gelmez ve görev bitmez.
    child.on('exit', (code) => setTimeout(() => { children.delete(taskId); resolve({ code, err, result, session }); }, 400));
  });
}

function killTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill('SIGTERM');
}

// ---------- Arka planda açık kalan işlemler (ajanın başlattığı dev sunucuları vb.) ----------
const arka = new Map(); // ajanId -> { child, since }
function lingerSet(id, child, since) {
  const old = arka.get(id);
  if (old && old.child !== child) killTree(old.child);
  arka.set(id, { child, since });
  child.on('exit', () => { const a = arka.get(id); if (a && a.child === child) { arka.delete(id); try { broadcastSoon(); } catch {} } });
  try { broadcastSoon(); } catch {}
}
// claude süreci öldürülünce onun başlattığı sunucular (ağacı kopuk) ayakta kalır: o süre aralığında açılmış, bir portu dinleyen veya proje klasöründe çalışan süreçleri de kapat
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

function describeTool(b) {
  const inp = b.input || {};
  const base = (p) => (p ? path.basename(String(p)) : '');
  switch (b.name) {
    case 'Read': return `📖 ${base(inp.file_path)} okuyor`;
    case 'Write': return `✍️ ${base(inp.file_path)} yazıyor`;
    case 'Edit': case 'MultiEdit': return `✏️ ${base(inp.file_path)} düzenliyor`;
    case 'Glob': case 'Grep': return '🔎 dosyalarda arıyor';
    case 'WebSearch': return '🌐 internette arıyor';
    case 'WebFetch': return '🌐 sayfa okuyor';
    case 'Bash': return `⚙️ ${String(inp.command || 'komut').replace(/\s+/g, ' ').slice(0, 44)}`;
    case 'Agent': case 'Task': return `🤖 alt ajan: ${String(inp.description || inp.subagent_type || 'görev').slice(0, 36)}`;
    default: return `🛠 ${b.name}`;
  }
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
      ? `Kullanıcı mevcut bir proje seçti: ${proje.yol} . Planlamadan önce projeye kısaca göz at (README, paket/yapılandırma dosyaları, klasör yapısı; uzun dosya okuma) ve işi buna göre doğru çalışanlara böl. Her görev metninde bu proje yolunu açıkça yaz; yeni proje klasörü açtırma. Ortak sözleşme gerekiyorsa SOZLESME.md dosyasını bu proje klasörüne koydur. Gizli dosyaları (.env, anahtar) okuma.`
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
  if (!CLAUDE) return { error: 'Claude Code bulunamadı.' };
  setStatus(CEO_ID, 'dusunuyor', 'planı çıkarıyor', task.id);
  log(CEO_ID, 'görevi okuyor, plan çıkarıyor');
  const proje = task.proje || null;
  const args = [
    '-p', '--output-format', 'json', '--model', ceoModel(),
    '--tools', proje ? 'Read,Glob,Grep' : '', '--no-session-persistence',
    ...(proje ? ['--allowedTools', 'Read', 'Glob', 'Grep', '--disallowedTools', ...DENY_READ, '--add-dir', proje.yol] : []),
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--system-prompt', ceoPrompt(proje),
  ];
  const r = await spawnClaudeJson(args, task.metin, ROOT, task.id);
  if (task.durdur) return { error: 'durduruldu' };
  if (r.error) return { error: r.error };
  const res = r.result;
  if (!res) return { error: 'Genel müdürden yanıt alınamadı. ' + (r.err || '').slice(-300) };
  const cu = normUsage(res);
  if (cu) addUsage(CEO_ID, cu, res.total_cost_usd);
  task.planMaliyet = { token: tokTotal(cu), tutar: res.total_cost_usd || 0 };
  if (res.is_error) return { error: String(res.result || 'Genel müdür hata verdi').slice(0, 400) };
  const text = String(res.result || '');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  let plan;
  try { plan = JSON.parse(text.slice(a, b + 1)); } catch { return { error: 'Plan JSON olarak okunamadı: ' + text.slice(0, 200) }; }
  const adimlar = (Array.isArray(plan.adimlar) ? plan.adimlar : [])
    .filter((s) => s && workers.has(s.birim) && typeof s.gorev === 'string' && s.gorev.trim())
    .slice(0, 6);
  return { ozet: String(plan.ozet || '').slice(0, 300), adimlar };
}

function spawnClaudeJson(args, stdinText, cwd, taskId) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(CLAUDE, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { return resolve({ error: e.message }); }
    children.set(taskId, child);
    let out = '', err = '';
    child.on('error', (e) => { children.delete(taskId); resolve({ error: e.message }); });
    child.stdin.on('error', () => {});
    child.stdin.end(stdinText, 'utf8');
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    child.on('close', () => {
      children.delete(taskId);
      let result = null;
      try {
        const j = JSON.parse(out);
        result = Array.isArray(j) ? j.find((x) => x.type === 'result') : j;
      } catch {}
      resolve({ result, err, out });
    });
  });
}

const tokTotal = (u) => u ? (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0) : 0;

// Görev adımlarını ajanın sohbet ekranına da yansıt (sohbette görülen akışın aynısı: araçlar, çıktılar, metinler)
const chatLog = (id, item) => pushItem(chatOf(id), item);
function mirrorToolUse(id, b) {
  return chatLog(id, { k: 'arac', tool: b.name, toolId: b.id, text: describeTool(b), girdi: permView(b.input) });
}
function mirrorToolResult(id, b) {
  const ch = chatOf(id);
  const it = [...ch.items].reverse().find((x) => x.toolId === b.tool_use_id);
  if (it) updItem(ch, it, { sonuc: trimStr(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 600), hata: !!b.is_error });
}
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
    // Karakter genel müdürün yanına gidip görevi alır, masasına döner; iş ondan sonra başlar.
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
    const args = [
      '-p', '--output-format', 'stream-json', '--verbose',
      '--model', w.model,
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ...w.tools,
      '--disallowedTools', ...DENY_READ,
      '--add-dir', PROJELER, ...(task.proje && task.proje.tur === 'dis' ? [task.proje.yol] : []),
      '--append-system-prompt', OFFICE_RULES(w, task.proje),
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    ];
    const r = await runStream(args, prompt, w.folder, task.id, (ev) => {
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        for (const b of ev.message.content) {
          if (b.type === 'tool_use') {
            const d = describeTool(b);
            setStatus(w.id, 'calisiyor', d, task.id);
            log(w.id, d);
            mirrorToolUse(w.id, b);
            if (isSub(b.name)) altStart(w.id, b.id);
          } else if (b.type === 'text' && b.text && b.text.trim()) {
            chatLog(w.id, { k: 'asistan', text: b.text });
          }
        }
      } else if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content)) {
        for (const b of ev.message.content) if (b.type === 'tool_result') { altEnd(w.id, b.tool_use_id); mirrorToolResult(w.id, b); }
      }
    }, w.id);
    step.bitis = Date.now();
    if (task.durdur) { step.durum = 'durduruldu'; finishStatus(w.id, 'hata', 'durduruldu', task.id); chatLog(w.id, { k: 'sistem', text: '■ Görev durduruldu.' }); return; }
    if (r.error) {
      step.durum = 'hata'; step.hata = r.error;
      chatLog(w.id, { k: 'hata', text: 'Başlatılamadı: ' + trimStr(r.error, 400) });
      finishStatus(w.id, 'hata', 'başlatılamadı', task.id);
      log(w.id, 'başlatılamadı: ' + r.error);
      return;
    }
    const res = r.result;
    step.sessionId = r.session || (res && res.session_id) || null;
    altClear(w.id);
    if (res) {
      const u = normUsage(res);
      if (u) {
        addUsage(w.id, u, res.total_cost_usd);
        step.token = { yeni: (u.input_tokens || 0) + (u.output_tokens || 0) + (u.cache_creation_input_tokens || 0), onbellek: u.cache_read_input_tokens || 0 };
      }
      step.tutar = res.total_cost_usd || 0;
      step.rapor = String(res.result || '').slice(0, 8000);
    }
    if (!res || res.is_error) {
      step.durum = 'hata';
      step.hata = (res && String(res.result || '')) || (r.err || '').slice(-400) || `çıkış kodu ${r.code}`;
      chatLog(w.id, { k: 'hata', text: 'Görev hata verdi: ' + trimStr(step.hata, 500) });
      finishStatus(w.id, 'hata', 'hata verdi', task.id);
      log(w.id, 'hata: ' + String(step.hata).slice(0, 140));
      notify(w.id, 'hata', 'Hata: ' + String(step.hata).replace(/\s+/g, ' ').slice(0, 100), { gorevId: task.id });
    } else {
      step.durum = 'bitti';
      const tk = step.token ? ` · ${step.token.yeni} yeni + ${step.token.onbellek} önbellek token` : '';
      chatLog(w.id, { k: 'sistem', text: `✅ Görev tamamlandı · ${dur(step.bitis - step.baslangic)}${tk}` });
      // Görevin oturumunu sohbete bağla: ajana "şunu neden yaptın / devam et" diye yazınca yaptığı işi hatırlar
      if (step.sessionId) {
        const ch = chatOf(w.id);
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

// Karakter genel müdürden görevi alıp masasına oturunca panel haber verir; iş ondan sonra başlar.
// Panel açık değilse ya da haber gelmezse en fazla PICKUP_MS beklenir.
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
    for (const a of ['📖 CLAUDE.md okuyor', '🔎 dosyalarda arıyor', '✍️ index.html yazıyor', '⚙️ npm test']) {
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
    if (!task.demo && !CLAUDE) { task.durum = 'hata'; task.hata = 'Claude Code bulunamadı. ofis.config.json içindeki claudePath alanına claude.exe yolunu yaz.'; return; }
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
const YAZAR = ['Read', 'Write', 'Edit', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Agent'];
const YETKI = {
  okur: ['Read', 'Glob', 'Grep', 'WebSearch', 'WebFetch', 'Agent'],
  yazar: YAZAR,
  gelistirici: [...YAZAR, 'Bash(node:*)', 'Bash(npm:*)', 'Bash(npx:*)', 'Bash(python:*)', 'Bash(py:*)', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)', 'Bash(git show:*)'],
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
- Görevde MEVCUT PROJE yolu verilirse orada çalış: önce README/CLAUDE.md ve klasör yapısına bak, projenin düzenine uy.
- Yalnızca göreve ait ve kendi alanındaki dosyaları değiştir. Büyük yeniden yazım yapma.

## Rapor
Ne yapıldı, dosyalar nerede, nasıl çalıştırılır, onay bekleyen ne var. En fazla 8 satır.
`;
}
function setModel(b) {
  const m = String(b.model || '');
  if (b.varsayilan !== undefined) {
    // Yeni varsayılan: tek tek ayarlanmamış ajanlar bunu kullanır
    if (!MODELS.includes(b.varsayilan)) return { hata: 'Geçersiz model.' };
    modelOv.varsayilan = b.varsayilan;
  } else if (b.hepsi !== undefined) {
    if (!MODELS.includes(b.hepsi)) return { hata: 'Geçersiz model.' };
    modelOv.varsayilan = b.hepsi;
    modelOv.ajanlar = {}; // hepsi aynı olsun: tek tek ayarlar silinir
    if (CFG.genelMudur.model !== b.hepsi) modelOv.ajanlar[CEO_ID] = b.hepsi;
  } else {
    const id = String(b.id || '');
    if (id !== CEO_ID && !workers.has(id)) return { hata: 'Bilinmeyen ajan.' };
    if (m === '' || m === 'varsayilan') delete modelOv.ajanlar[id];
    else if (MODELS.includes(m)) modelOv.ajanlar[id] = m;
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
  const model = ['sonnet', 'opus', 'haiku'].includes(b.model) ? b.model : MODEL_DEFAULT;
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
    fs.writeFileSync(path.join(folder, 'CLAUDE.md'), agentMd(rol, aciklama));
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

// ---------- Sohbet: ajanlarla Claude ekranı gibi konuşma ----------
const CHAT_DIR = path.join(VERI, 'sohbet');
fs.mkdirSync(CHAT_DIR, { recursive: true });
const chats = new Map();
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
  if (tool === 'Bash') {
    const cmd = String(input.command || '').trim();
    if (/[&|;<>`$()\n]/.test(cmd)) return null;
    const w = cmd.split(/\s+/)[0];
    return w ? 'Bash:' + w.toLowerCase() : null;
  }
  if (tool === 'Write' || tool === 'Edit' || tool === 'MultiEdit') return input.file_path ? `${tool}:${path.dirname(String(input.file_path)).toLowerCase()}` : null;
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
    'Bulunduğun klasördeki CLAUDE.md senin iş tanımındır; ona uy.',
    w.tek
      ? `KAPSAM: Sen ekibinin BAŞTAN SONA çalışanısın (rolün: ${w.rol}): işin tamamını, gereken küçük yan parçalarıyla birlikte kendin yap; yalnızca büyük ve derin uzmanlık gerektiren parçaları ilgili çalışana yönlendir.`
      : `KAPSAM: Yalnızca kendi uzmanlık alanındaki işi yap (rolün: ${w.rol}); diğerlerini ilgili çalışana yönlendir. Kendi alanındaki işi bağımsızca (anla, planla, yaz, çalıştır, doğrula) kendin yap.`,
    'Büyük ve parçalanabilir işlerde Agent aracıyla alt ajan (yardımcı) açabilirsin; küçük işlerde açma (token harcar). Alt ajanlara da aynı kapsam ve yasaklar geçerlidir.',
    'Bu bilgisayarda kullanıcının izniyle dosya okuyup yazabilir ve komut çalıştırabilirsin. İzin istemlerini kullanıcıya panel gösterir; reddedilirse nedenini sor ve alternatif öner. İzin gerektirmeyen işleri sormadan yap.',
    `Ortak projeler: ${PROJELER} . Ekli mevcut projeler: ${projeler}. Kullanıcı mevcut bir projeyi belirtirse orada çalış; sıfırdan istenen işleri ${path.join(PROJELER, '<proje-adi>')} altına kaydet.`,
    'YASAK: kullanıcıya sormadan yayınlama, mesaj/e-posta gönderme, ödeme, canlı veritabanına yazma, dosya silme. Gizli dosyaları (.env, anahtar, parola) okuma, değiştirme ya da yazdırma.',
  ].join('\n');
}
function chatArgs(c) {
  const isCeo = c.id === CEO_ID;
  const w = isCeo ? null : workers.get(c.id);
  const tools = isCeo ? YETKI.okur : w.tools;
  const dirs = [PROJELER, ...extProjects.filter((p) => fs.existsSync(p.yol)).map((p) => p.yol)];
  return {
    cwd: isCeo ? ROOT : w.folder,
    args: [
      '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
      '--permission-prompt-tool', 'stdio',
      '--model', isCeo ? ceoModel() : w.model,
      '--permission-mode', 'acceptEdits',
      '--allowedTools', ...tools,
      '--disallowedTools', ...DENY_READ,
      '--add-dir', ...dirs,
      '--append-system-prompt', chatPersona(c.id),
      '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
      ...(c.sessionId ? ['--resume', c.sessionId] : []),
    ],
  };
}
function sendControl(c, requestId, response) {
  if (!c.proc || !c.proc.stdin.writable) return;
  c.proc.stdin.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: requestId, response } }) + '\n');
}
function answerPerm(c, reqId, karar) {
  const p = c.pending.get(reqId);
  if (!p) return false;
  c.pending.delete(reqId);
  if (karar === 'red') {
    sendControl(c, reqId, { behavior: 'deny', message: 'Kullanıcı bu işlemi reddetti.' });
    updItem(c, p.item, { durum: 'reddedildi' });
  } else {
    if (karar === 'hep' && p.key) c.always.add(p.key);
    sendControl(c, reqId, { behavior: 'allow', updatedInput: p.input });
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

// Görev sürerken gelen mesaj: ajan görevden kopmaz; kısa bir Haiku çağrısı, ajanın şu ana kadarki kayıtlarına bakarak anında yanıt verir.
// Dönüş: 'durum' (soru yanıtlandı), 'is' (yeni iş isteniyor: görev bitince yapılacak), null (yanıt alınamadı)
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
    const args = ['-p', '--output-format', 'json', '--model', 'haiku', '--tools', '', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--system-prompt', sys];
    const r = await spawnClaudeJson(args, user, ROOT, 'quick-' + id);
    const res = r.result;
    if (res && !res.is_error) {
      const u = normUsage(res);
      if (u) addUsage(id, u, res.total_cost_usd);
      const t = String(res.result || '');
      const a = t.indexOf('{'), b = t.lastIndexOf('}');
      let j = null;
      try { j = JSON.parse(t.slice(a, b + 1)); } catch {}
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
  if (!retried && onTask && !c.busy && CLAUDE) {
    const r = await quickStatus(c, text);
    if (r === 'durum') return;
    ack = r === 'is';
  }
  if (!retried && st && ['calisiyor', 'dusunuyor', 'bekliyor'].includes(st.durum) && !c.busy && !ack) pushItem(c, { k: 'sistem', text: 'Bu ajan şu an bir görevde. Görev bitince mesajına yanıt verecek.' });
  c.busy = true; c.stopped = false;
  chatState(c);
  let retry = false;
  await withLock(c.id, async () => {
    if (c.stopped) { c.busy = false; chatState(c); return; }
    setStatus(c.id, 'dusunuyor', 'sohbet: yanıtlıyor', null);
    const { cwd, args } = chatArgs(c);
    let child, err = '', buf = '', result = null, lastText = '', finishTurn = null;
    const t0 = Date.now();
    const streamed = new Set();
    try { child = spawn(CLAUDE, args, { cwd, env: cleanEnv(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { pushItem(c, { k: 'hata', text: 'Başlatılamadı: ' + e.message }); c.busy = false; chatState(c); return; }
    c.proc = child;
    child.stdin.on('error', () => {});
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n');
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => { err += d; if (err.length > 20000) err = err.slice(-20000); });
    const onEvent = (ev) => {
      if (ev.session_id && ev.type === 'system') c.sessionId = ev.session_id;
      if (ev.type === 'stream_event' && ev.event) {
        const e = ev.event;
        if (e.type === 'message_start' && e.message) streamed.delete(e.message.id);
        if (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'text') {
          c.cur = pushItem(c, { k: 'asistan', text: '' });
        } else if (e.type === 'content_block_delta' && e.delta && e.delta.type === 'text_delta' && c.cur) {
          c.cur.text += e.delta.text; lastText = c.cur.text;
          chatEvent(c.id, { type: 'delta', id: c.cur.id, text: e.delta.text });
          const sn = status.get(c.id);
          if (sn && sn.aktivite !== 'yanıt yazıyor') setStatus(c.id, 'calisiyor', 'yanıt yazıyor', null);
        } else if (e.type === 'content_block_stop') { if (c.cur) { saveChatSoon(c); c.cur = null; } }
        return;
      }
      if (ev.type === 'assistant' && ev.message && Array.isArray(ev.message.content)) {
        const mid = ev.message.id;
        for (const b of ev.message.content) {
          if (b.type === 'tool_use') {
            const d = describeTool(b);
            pushItem(c, { k: 'arac', tool: b.name, toolId: b.id, text: d, girdi: permView(b.input) });
            if (isSub(b.name)) altStart(c.id, b.id);
            if (!c.pending.size) setStatus(c.id, 'calisiyor', d, null);
            log(c.id, 'sohbet: ' + d);
          } else if (b.type === 'text' && b.text && !(c.sawDelta && c.sawDelta.has(mid)) && !c.items.some((it) => it.k === 'asistan' && it.text === b.text && Date.now() - it.t < 20000)) {
            pushItem(c, { k: 'asistan', text: b.text }); lastText = b.text;
          }
        }
        return;
      }
      if (ev.type === 'user' && ev.message && Array.isArray(ev.message.content)) {
        for (const b of ev.message.content) {
          if (b.type === 'tool_result') {
            altEnd(c.id, b.tool_use_id);
            const it = [...c.items].reverse().find((x) => x.toolId === b.tool_use_id);
            if (it) updItem(c, it, { sonuc: trimStr(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 600), hata: !!b.is_error });
          }
        }
        return;
      }
      if (ev.type === 'control_request' && ev.request && ev.request.subtype === 'can_use_tool') {
        const r = ev.request;
        const key = permKey(r.tool_name, r.input);
        if (key && c.always.has(key)) { sendControl(c, ev.request_id, { behavior: 'allow', updatedInput: r.input }); return; }
        const item = pushItem(c, { k: 'izin', tool: r.tool_name, aciklama: trimStr(r.description || '', 200), girdi: permView(r.input), reqId: ev.request_id, durum: 'bekliyor', hepMumkun: !!key });
        c.pending.set(ev.request_id, { item, input: r.input, key });
        setStatus(c.id, 'calisiyor', '⚠ izin bekliyor', null);
        notify(c.id, 'izin', `${nameOf(c.id)} izin istiyor: ${r.tool_name}${r.input && r.input.command ? ' ' + trimStr(r.input.command, 50) : ''}`);
        chatState(c);
        return;
      }
      if (ev.type === 'control_cancel_request' && c.pending.has(ev.request_id)) {
        const p = c.pending.get(ev.request_id); c.pending.delete(ev.request_id); updItem(c, p.item, { durum: 'iptal edildi' }); chatState(c); return;
      }
      if (ev.type === 'result') {
        result = ev;
        if (ev.session_id) c.sessionId = ev.session_id;
        const cuu = normUsage(ev);
        if (cuu) addUsage(c.id, cuu, ev.total_cost_usd);
        try { child.stdin.end(); } catch {}
        // Ajan arka planda sunucu açık bıraktıysa claude süreci çıkmaz; yanıt bitmiş sayılır, süreç 'arka plan' olarak kaydedilir.
        setTimeout(() => { if (child.exitCode === null && finishTurn) { lingerSet(c.id, child, t0); finishTurn(); } }, 2500);
      }
    };
    // text_delta alındığında sawDelta işaretle (yinelenen asistan metnini engeller)
    c.sawDelta = new Set();
    const origOnEvent = onEvent;
    child.stdout.on('data', (d) => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.type === 'stream_event' && ev.event && ev.event.type === 'message_start' && ev.event.message) c.sawDelta.add(ev.event.message.id);
        try { origOnEvent(ev); } catch (e) { console.error('sohbet olay hatası', e.message); }
      }
    });
    await new Promise((resolve) => {
      let d = false; const done = () => { if (!d) { d = true; resolve(); } };
      finishTurn = done;
      child.on('exit', () => setTimeout(done, 400)).on('error', (e) => { err += e.message; done(); });
    });
    c.proc = null; c.cur = null;
    altClear(c.id);
    for (const [rid, p] of [...c.pending]) { updItem(c, p.item, { durum: 'iptal edildi' }); c.pending.delete(rid); }
    readNotifs((n) => n.agent === c.id && n.tur === 'izin');
    c.busy = false;
    if (c.stopped) {
      pushItem(c, { k: 'sistem', text: 'Durduruldu.' });
      finishStatus(c.id, 'hata', 'durduruldu', null);
    } else if (!result || result.is_error) {
      const msg = (result && String(result.result || '')) || err.slice(-400) || 'Yanıt alınamadı.';
      if (!retried && c.sessionId && /no conversation found|session/i.test(msg + err)) { c.sessionId = null; retry = true; return; }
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
  // Eski oturum bulunamadıysa kilit bırakıldıktan sonra yeni oturumla bir kez daha dene
  if (retry) return chatTurn(c, text, true);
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
      if (!b.demo && !CLAUDE) return send(res, 500, { hata: 'Claude Code bulunamadı.' });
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
        extProjects = extProjects.filter((p) => p.yol.toLowerCase() !== String(b.yol || '').toLowerCase());
        saveProjects(); broadcastSoon();
        return send(res, 200, { ok: true });
      }
      const c = checkProjectPath(b.yol);
      if (!c.yol) return send(res, 400, { hata: c.hata });
      if (extProjects.some((p) => p.yol.toLowerCase() === c.yol.toLowerCase())) return send(res, 400, { hata: 'Bu klasör zaten ekli.' });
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
          if (!CLAUDE) return send(res, 500, { hata: 'Claude Code bulunamadı.' });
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
  console.log(`  Claude: ${CLAUDE || 'BULUNAMADI (demo modu çalışır)'}`);
  if (process.env.ANTHROPIC_API_KEY) console.log('  UYARI: ANTHROPIC_API_KEY tanımlı. Bu durumda abonelik değil, ücretli API kullanılabilir.');
  console.log('');
});
