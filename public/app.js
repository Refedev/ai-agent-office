'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nf = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const fmt = (n) => { n = n || 0; if (n >= 1e6) return nf.format(n / 1e6) + ' Mn'; if (n >= 1e3) return nf.format(n / 1e3) + ' B'; return String(Math.round(n)); };
const money = (n) => '≈ $' + (n || 0).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hhmm = (ms) => new Date(ms).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
const jpost = (url, body) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });

let S = null;
let floorKey = '', lastTasks = '', lastTokens = '', lastFeed = '', lastProj = '', lastAgents = '', lastModels = '';
const openSteps = new Set();
let focusTask = null;

function modelList() { return (S && S.modeller && Array.isArray(S.modeller.secenekler)) ? S.modeller.secenekler : []; }
function modelInfo(id) { return modelList().find((m) => m.id === id) || null; }
function modelName(id) { const m = modelInfo(id); return m ? m.ad : (id || ''); }
function modelDesc(id) { const m = modelInfo(id); return m ? (m.tamAd + (m.aciklama ? ' — ' + m.aciklama : '')) : (id || ''); }
function modelTier(id) { const m = modelInfo(id); return m && m.sinif ? m.sinif : 'balanced'; }
function buildModelSelects(s) {
  const k = JSON.stringify(s.modeller);
  if (k === lastModels) return;
  lastModels = k;
  const sel = $('#ajModel');
  if (!sel) return;
  const cur = sel.value;
  sel.innerHTML = (s.modeller.secenekler || []).map((m) => `<option value="${esc(m.id)}" title="${esc(m.aciklama || '')}">${esc(m.tamAd || m.ad)}</option>`).join('');
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
  else if (s.modeller.varsayilan && [...sel.options].some((o) => o.value === s.modeller.varsayilan)) sel.value = s.modeller.varsayilan;
}

function entities(s) {
  const g = s.genelMudur;
  return [{ id: g.id, rol: g.rol, ekip: g.ekip, gorunum: g.gorunum, aciklama: 'Görevi okur, doğru çalışana verir.', model: g.model }, ...s.calisanlar];
}
const ent = (id) => (S ? entities(S).find((e) => e.id === id) : null);
const nameOf = (id) => (ent(id) || {}).rol || id;

// ---------- 3D ofis ----------
Office3D.init($('#view'), {
  onPick: (id) => openChat(id),
  onNotif: (nid, aid) => openNotif(nid, aid),
  onNotifDismiss: (nid) => markRead({ id: nid }),
  onSeated: (id) => jpost('/api/masada', { id }).catch(() => {}),
});
$$('.zoom button').forEach((b) => b.addEventListener('click', () => {
  const z = b.dataset.z;
  if (z === 'in') Office3D.zoom(1.2);
  else if (z === 'out') Office3D.zoom(1 / 1.2);
  else if (z === 'rl') Office3D.rotate(-1);
  else if (z === 'rr') Office3D.rotate(1);
  else Office3D.fit();
}));
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const t = e.target;
  if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
  if (document.querySelector('dialog[open]')) return;
  const k = e.key.toLowerCase();
  const step = 46;
  if (k === 'arrowleft' || k === 'a') Office3D.pan(step, 0);
  else if (k === 'arrowright' || k === 'd') Office3D.pan(-step, 0);
  else if (k === 'arrowup' || k === 'w') Office3D.pan(0, step);
  else if (k === 'arrowdown' || k === 's') Office3D.pan(0, -step);
  else if (k === 'q') Office3D.rotate(-1);
  else if (k === 'e') Office3D.rotate(1);
  else if (k === '+' || k === '=') Office3D.zoom(1.15);
  else if (k === '-' || k === '_') Office3D.zoom(1 / 1.15);
  else if (k === 'home' || k === '0') Office3D.fit();
  else return;
  e.preventDefault();
});

// ---------- Güncelleme ----------
function update(s) {
  S = s;
  $('#ofisAd').textContent = s.ofis.ad;
  const key = JSON.stringify([s.ekipler, s.genelMudur, s.calisanlar.map((w) => [w.id, w.rol, w.ekip, w.gorunum])]);
  if (key !== floorKey) { floorKey = key; Office3D.build(s); buildSelect(s); buildEkipSelect(s); }
  buildModelSelects(s);
  const pk = JSON.stringify(s.projeler);
  if (pk !== lastProj) { lastProj = pk; buildProjSelect(s); renderProjList(s); }
  let working = 0, tot = 0, cost = 0;
  const bugun = s.kullanim.bugun;
  for (const e of entities(s)) {
    const st = s.durum[e.id] || { durum: 'bosta' };
    if (st.durum === 'calisiyor' || st.durum === 'dusunuyor') working++;
    Office3D.setStatus(e.id, st);
    const a = bugun[e.id];
    const t = a ? a.input + a.output + a.cacheCreate + a.cacheRead : 0;
    tot += t; cost += a ? a.costUsd : 0;
    Office3D.setToken(e.id, fmt(t));
  }
  const pc = $('#pCalisan');
  pc.classList.toggle('on', working > 0);
  $('span', pc).textContent = `${working} ajan çalışıyor`;
  $('#pToken').textContent = `Bugün ${fmt(tot)} token`;
  $('#pTutar').textContent = money(cost);
  const warn = [];
  if (!s.agyVar) warn.push('Google Antigravity CLI (agy) bulunamadı: yalnızca Demo çalışır. Antigravity CLI kurulu değilse kur ya da ofis.config.json içindeki agyPath alanına agy.exe yolunu yaz.');
  if (s.apiAnahtariUyari) warn.push('GEMINI_API_KEY tanımlı: Google Antigravity hesabın yerine doğrudan ücretli Gemini API kullanılabilir.');
  const u = $('#uyari');
  u.hidden = !warn.length;
  u.textContent = warn.join('  ·  ');
  handleNotifs(s);
  renderAgents(s);
  renderTasks(s);
  renderTokens(s);
  renderFeed(s);
  refreshChatHeader();
}

function buildSelect(s) {
  const sel = $('#hedef');
  const cur = sel.value;
  const groups = s.ekipler.map((ek) => {
    const mem = s.calisanlar.filter((w) => w.ekip === ek.id);
    return mem.length ? `<optgroup label="${esc(ek.ad)}">${mem.map((w) => `<option value="${esc(w.id)}">${esc(w.rol)}</option>`).join('')}</optgroup>` : '';
  }).join('');
  sel.innerHTML = `<option value="otomatik">🧠 Genel müdür karar versin</option>` + groups;
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}

// ---------- Projeler ----------
function buildProjSelect(s) {
  const sel = $('#proje');
  const cur = sel.value;
  const ofis = s.projeler.ofiste.map((a) => `<option value="ofis:${esc(a)}">${esc(a)}</option>`).join('');
  const dis = s.projeler.kayitli.map((p) => `<option value="dis:${esc(p.yol)}" title="${esc(p.yol)}">${esc(p.ad)}</option>`).join('');
  sel.innerHTML = '<option value="">🆕 Yeni proje (sıfırdan)</option>' +
    (dis ? `<optgroup label="Ekli projeler">${dis}</optgroup>` : '') +
    (ofis ? `<optgroup label="Ofiste yapılanlar">${ofis}</optgroup>` : '');
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
const dlg = $('#projeDlg');
function projErr(msg) { const e = $('#projeErr'); e.hidden = !msg; e.textContent = msg || ''; }
function renderProjList(s) {
  $('#projeKayitli').innerHTML = s.projeler.kayitli.length
    ? s.projeler.kayitli.map((p) => `<div class="prow"><span class="pn">${esc(p.ad)}</span><span class="pp" title="${esc(p.yol)}">${esc(p.yol)}</span><button class="rm" data-rm="${esc(p.yol)}">Kaldır</button></div>`).join('')
    : '<p class="empty">Henüz eklenmiş proje yok.</p>';
}
async function loadSuggestions() {
  const box = $('#projeOneri');
  box.innerHTML = '<p class="empty">Taranıyor…</p>';
  try {
    const j = await (await fetch('/api/klasor-onerileri')).json();
    box.innerHTML = j.oneriler.length
      ? j.oneriler.map((p) => `<div class="prow"><span class="pn">${esc(p.ad)}</span><span class="pp" title="${esc(p.yol)}">${esc(p.yol)}</span><button data-add="${esc(p.yol)}">Ekle</button></div>`).join('')
      : '<p class="empty">Masaüstünde eklenebilecek klasör bulunamadı. Yukarıya tam yol yazabilirsin.</p>';
  } catch { box.innerHTML = '<p class="empty">Liste alınamadı.</p>'; }
}
async function addProject(yol) {
  projErr('');
  const r = await jpost('/api/proje', { yol });
  const j = await r.json();
  if (!r.ok) { projErr(j.hata || 'Eklenemedi'); return false; }
  $('#projeYol').value = '';
  loadSuggestions();
  return true;
}
$('#projeEkle').addEventListener('click', () => { projErr(''); dlg.showModal(); loadSuggestions(); });
$('#projeKapat').addEventListener('click', () => dlg.close());
$('#projeYolEkle').addEventListener('click', () => addProject($('#projeYol').value));
$('#projeYol').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addProject($('#projeYol').value); } });
dlg.addEventListener('click', async (e) => {
  const a = e.target.closest('[data-add]');
  const rm = e.target.closest('[data-rm]');
  if (a) await addProject(a.dataset.add);
  if (rm) {
    await jpost('/api/proje/sil', { yol: rm.dataset.rm });
    if ($('#proje').value === 'dis:' + rm.dataset.rm) $('#proje').value = '';
    loadSuggestions();
  }
});

// ---------- Ajanlar sekmesi ----------
const DLBL = { bosta: 'masasında', bekliyor: 'görevi alıyor', dusunuyor: 'başlıyor', calisiyor: 'çalışıyor', bitti: 'bitirdi', hata: 'hata' };
function renderAgents(s) {
  const k = JSON.stringify([s.durum, s.kullanim.bugun, s.sohbet, s.bildirimler.map((n) => n.id), s.calisanlar.map((c) => c.id + c.model), s.genelMudur.model, s.modeller]);
  if (k === lastAgents) return;
  lastAgents = k;
  const rowOf = (e) => {
    const st = s.durum[e.id] || { durum: 'bosta' };
    const a = s.kullanim.bugun[e.id];
    const tok = a ? a.input + a.output + a.cacheCreate + a.cacheRead : 0;
    const ch = s.sohbet[e.id] || {};
    const unread = s.bildirimler.filter((n) => n.agent === e.id).length;
    const sub = ((st.durum === 'calisiyor' || st.durum === 'dusunuyor') ? (st.aktivite || 'çalışıyor') : (DLBL[st.durum] || st.durum)) + (st.alt ? ` · 🤖×${st.alt}` : '');
    const badge = ch.bekleyen ? `<span class="badge" title="İzin bekliyor">🔐 ${ch.bekleyen}</span>` : unread ? `<span class="badge blue">${unread}</span>` : '';
    return `<div class="arow" data-agent="${esc(e.id)}" title="${esc(e.aciklama || '')}">
      <span class="sw" style="background:${esc(e.gorunum.shirt)}">${esc(e.rol.slice(0, 1))}</span>
      <span class="ai"><b>${esc(e.rol)}${e.tek ? ' <em class="tek" title="Küçük ve orta işi tek başına, baştan sona yapar">⭐ baştan sona</em>' : ''}</b><small>${esc(sub)}</small></span>
      <span class="ar">${badge}<span class="mchip m-tier-${esc(modelTier(e.model))}" title="${esc(modelDesc(e.model))}">${esc(modelName(e.model))}</span><br>${fmt(tok)}</span></div>`;
  };
  const all = entities(s);
  const rows = s.ekipler.map((ek) => {
    const mem = all.filter((e) => e.ekip === ek.id);
    return mem.length ? `<div class="grp-h" style="--c:${esc(ek.renk)}"><i></i>${esc(ek.ad)}</div>${mem.map(rowOf).join('')}` : '';
  }).join('');
  const opts = (cur, extra) => (s.modeller.secenekler || []).map((m) => `<option value="${esc(m.id)}"${m.id === cur ? ' selected' : ''} title="${esc(m.aciklama || '')}">${esc(m.tamAd || m.ad)}</option>`).join('') + (extra || '');
  const bar = `<div class="modelbar"><label>Tüm ajanları şu modele ayarla</label><select id="modelHepsi"><option value="">Seç…</option>${opts('')}</select><small>Varsayılan: ${esc(modelName(s.modeller.varsayilan))} · Tek tek ayarlamak için ajana tıkla.</small></div>`;
  $('#tab-ajanlar').innerHTML = bar + rows + '<button class="add-agent" id="yeniAjan">＋ Yeni ajan ekle</button>';
}
$('#tab-ajanlar').addEventListener('change', async (e) => {
  if (e.target.id !== 'modelHepsi' || !e.target.value) return;
  const m = e.target.value;
  if (!confirm(`Genel müdür dahil tüm ajanlar ${modelName(m)} modelini kullansın mı? (Tek tek yaptığın ayarlar sıfırlanır.)`)) { e.target.value = ''; return; }
  const r = await jpost('/api/model', { hepsi: m });
  if (!r.ok) alert((await r.json()).hata || 'Model değiştirilemedi');
  lastAgents = '';
});
$('#tab-ajanlar').addEventListener('click', (e) => {
  if (e.target.closest('.modelbar')) return;
  if (e.target.closest('#yeniAjan')) { openAgentDlg(); return; }
  const r = e.target.closest('[data-agent]');
  if (r) openChat(r.dataset.agent);
});

// ---------- Yeni ajan penceresi ----------
const ajanDlg = $('#ajanDlg');
function buildEkipSelect(s) {
  const sel = $('#ajEkip');
  const cur = sel.value;
  sel.innerHTML = s.ekipler.map((e) => `<option value="${esc(e.id)}">${esc(e.ad)}</option>`).join('') + '<option value="__yeni">➕ Yeni ekip / oda…</option>';
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
function openAgentDlg() {
  $('#ajanErr').hidden = true;
  $('#ajYeniEkip').hidden = $('#ajEkip').value !== '__yeni';
  ajanDlg.showModal();
  $('#ajRol').focus();
}
$('#ajEkip').addEventListener('change', () => { $('#ajYeniEkip').hidden = $('#ajEkip').value !== '__yeni'; });
$('#ajanKapat').addEventListener('click', () => ajanDlg.close());
$('#ajanIptal').addEventListener('click', () => ajanDlg.close());
$('#ajanForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#ajanErr');
  err.hidden = true;
  $('#ajanOlustur').disabled = true;
  try {
    const r = await jpost('/api/ajan', {
      rol: $('#ajRol').value, aciklama: $('#ajAcik').value, ekip: $('#ajEkip').value, model: $('#ajModel').value, yetki: $('#ajYetki').value,
      renk: $('#ajRenk').value, yeniEkipAd: $('#ajYeniAd').value, yeniEkipRenk: $('#ajYeniRenk').value,
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.hata || 'Eklenemedi');
    $('#ajRol').value = ''; $('#ajAcik').value = ''; $('#ajYeniAd').value = '';
    ajanDlg.close();
    setTab('ajanlar');
    setTimeout(() => { if (S && ent(j.id)) openChat(j.id); }, 600);
  } catch (x) { err.textContent = x.message; err.hidden = false; }
  finally { $('#ajanOlustur').disabled = false; }
});

// ---------- Görevler ----------
const DURUM = { bekliyor: 'Sırada', planlaniyor: 'Planlanıyor', calisiyor: 'Çalışıyor', bitti: 'Bitti', hata: 'Hata', durduruldu: 'Durduruldu', atlandi: 'Atlandı' };
function renderTasks(s) {
  const k = JSON.stringify(s.gorevler) + '|' + focusTask;
  if (k === lastTasks) return;
  lastTasks = k;
  const box = $('#tab-gorevler');
  if (!s.gorevler.length) {
    box.innerHTML = '<p class="empty">Henüz görev yok. Alttaki kutuya bir cümle yaz. İlk denemede “Demo”yu işaretle: token harcamaz.</p>';
    return;
  }
  box.innerHTML = s.gorevler.map((t) => {
    const running = ['bekliyor', 'planlaniyor', 'calisiyor'].includes(t.durum);
    const hedef = t.hedef === 'otomatik' ? 'Genel müdür' : nameOf(t.hedef);
    const steps = (t.adimlar || []).map((st, i) => {
      const key = `${t.id}-${i}`;
      const tok = st.token ? `${fmt(st.token.yeni)} yeni · ${fmt(st.token.onbellek)} önbellek` : '';
      const body = [
        `<p class="gorev">${esc(st.gorev)}</p>`,
        st.rapor ? `<pre>${esc(st.rapor)}</pre>` : '',
        st.hata ? `<p class="err">${esc(st.hata)}</p>` : '',
        st.sessionId ? `<code>cd calisanlar\\${esc(st.birim)} ; agy --resume ${esc(st.sessionId)}</code>` : '',
      ].join('');
      return `<details data-k="${key}" ${openSteps.has(key) ? 'open' : ''}><summary><span class="dot ${st.durum}"></span>${esc(st.rol)}<small>${esc(DURUM[st.durum] || st.durum)}${tok ? ' · ' + tok : ''}</small></summary><div class="step-b">${body}</div></details>`;
    }).join('');
    return `<article class="task ${focusTask === t.id ? 'focus' : ''}" data-task="${t.id}">
      <div class="task-h"><span class="chip ${t.durum}">${DURUM[t.durum] || t.durum}</span><span class="who">${esc(hedef)}${t.demo ? ' · demo' : ''}${t.proje ? ' · 📁 ' + esc(t.proje.ad) : ''}</span><time>${hhmm(t.olusturma)}</time></div>
      <p class="task-m">${esc(t.metin)}</p>
      ${t.plan && t.plan.ozet ? `<p class="plan">🧠 ${esc(t.plan.ozet)}</p>` : ''}
      ${t.sonuc ? `<p class="plan">${esc(t.sonuc)}</p>` : ''}
      ${steps}
      ${t.hata ? `<p class="err">${esc(t.hata)}</p>` : ''}
      ${running ? `<button class="stop" data-stop="${t.id}">Durdur</button>` : ''}
    </article>`;
  }).join('');
}

// ---------- Token ----------
function renderTokens(s) {
  const k = JSON.stringify(s.kullanim) + s.bugun;
  if (k === lastTokens) return;
  lastTokens = k;
  const all = entities(s);
  const rows = all.map((e) => {
    const a = s.kullanim.bugun[e.id] || { input: 0, output: 0, cacheCreate: 0, cacheRead: 0, costUsd: 0, runs: 0 };
    return { e, yeni: a.input + a.output + a.cacheCreate, onb: a.cacheRead, tutar: a.costUsd, runs: a.runs };
  });
  const max = Math.max(1, ...rows.map((r) => r.yeni + r.onb));
  const tot = rows.reduce((m, r) => m + r.yeni + r.onb, 0);
  const yeni = rows.reduce((m, r) => m + r.yeni, 0);
  const cost = rows.reduce((m, r) => m + r.tutar, 0);
  const list = rows.map((r) => `<div class="trow" title="${r.runs} çalışma · ${fmt(r.yeni)} yeni, ${fmt(r.onb)} önbellek">
      <span class="nm">${esc(r.e.rol)}</span><span class="num">${fmt(r.yeni + r.onb)}</span>
      <div class="bar"><i class="n" style="width:${(r.yeni / max) * 100}%"></i><i class="c" style="width:${(r.onb / max) * 100}%"></i></div></div>`).join('');
  const days = s.kullanim.gunler.map((d) => `<div class="drow"><span>${esc(d.gun)}${d.gun === s.bugun ? ' (bugün)' : ''}</span><span>${fmt(d.token)} · ${money(d.tutar)}</span></div>`).join('') || '<p class="empty">Henüz kayıt yok.</p>';
  $('#tab-token').innerHTML = `
    <div class="sum"><small>Bugün toplam</small><b>${fmt(tot)} token</b><small>${fmt(yeni)} yeni okunan/yazılan · ${money(cost)}</small></div>
    <div class="legend"><span><i style="background:#e8603c"></i>yeni</span><span><i style="background:#f2b9a6"></i>önbellek (tekrar okunan)</span></div>
    ${list}
    <h4>Son günler</h4>${days}
    <div class="note">Ofis boştayken token harcamaz; sayaç yalnızca bir ajan iş yaparken ya da sohbette yanıt verirken ilerler. Büyük sayının çoğu genelde önbellektir: Antigravity her adımda talimatlarını ve o ana kadar okuduklarını yeniden okur. Tutar, aynı işi API ile yapsaydın ödeyeceğin tahmindir; abonelikle kartından çekilmez, kullanım limitinden düşer.</div>`;
}

// ---------- Akış ----------
function renderFeed(s) {
  const k = JSON.stringify(s.akis);
  if (k === lastFeed) return;
  lastFeed = k;
  const names = Object.fromEntries(entities(s).map((e) => [e.id, e.rol]));
  const html = s.akis.slice().reverse().map((f) => `<li><time>${hhmm(f.t)}</time><b>${esc(names[f.who] || f.who)}</b><span>${esc(f.text)}</span></li>`).join('');
  $('#tab-akis').innerHTML = html ? `<ul class="feed">${html}</ul>` : '<p class="empty">Henüz hareket yok.</p>';
}

// ---------- Sekmeler ----------
function setTab(name) {
  $$('.tabs button').forEach((x) => x.classList.toggle('on', x.dataset.tab === name));
  $$('.pane').forEach((p) => p.classList.toggle('on', p.id === 'tab-' + name));
  closeChat();
}
$$('.tabs button').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));
$('#tab-gorevler').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-stop]');
  if (!b) return;
  b.disabled = true;
  await jpost(`/api/gorev/${b.dataset.stop}/durdur`);
});
$('#tab-gorevler').addEventListener('toggle', (e) => {
  const d = e.target;
  if (d.tagName !== 'DETAILS') return;
  d.open ? openSteps.add(d.dataset.k) : openSteps.delete(d.dataset.k);
}, true);

// ---------- Görev kutusu ----------
$('#gorevForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const metin = $('#metin').value.trim();
  const err = $('#formErr');
  if (!metin) return;
  $('#gonder').disabled = true;
  err.hidden = true;
  try {
    const r = await jpost('/api/gorev', { metin, hedef: $('#hedef').value, proje: $('#proje').value, demo: $('#demo').checked });
    const j = await r.json();
    if (!r.ok) throw new Error(j.hata || 'Görev verilemedi');
    $('#metin').value = '';
    setTab('gorevler');
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
  } finally {
    $('#gonder').disabled = false;
  }
});

// ---------- Sohbet ----------
const chats = new Map();
let chatId = null;
const cs = (id) => { let c = chats.get(id); if (!c) { c = { items: [], busy: false, bekleyen: [], loaded: false }; chats.set(id, c); } return c; };

function md(t) {
  return String(t).split('```').map((p, i) => {
    if (i % 2 === 1) { const nl = p.indexOf('\n'); return `<pre><code>${esc((nl >= 0 ? p.slice(nl + 1) : p).replace(/\n$/, ''))}</code></pre>`; }
    let h = esc(p);
    h = h.replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>')
      .replace(/^#{1,3}\s+(.+)$/gm, '<b>$1</b>').replace(/^\s*[-*]\s+(.+)$/gm, '• $1');
    return h.replace(/\n/g, '<br>');
  }).join('');
}
function permInfo(it) {
  const g = it.girdi || {};
  if (g.CommandLine || g.command) return g.CommandLine || g.command;
  const fp = g.Path || g.TargetFile || g.AbsolutePath || g.file_path || g.path;
  if (fp) {
    const body = g.Content || g.CodeContent || g.content || g.Replacement || g.new_string || '';
    return fp + (body ? '\n\n' + body : '');
  }
  return Object.entries(g).map(([k, v]) => `${k}: ${v}`).join('\n');
}
function itemHTML(it) {
  switch (it.k) {
    case 'kullanici': return `<div class="m u" data-id="${it.id}">${esc(it.text)}</div>`;
    case 'asistan': return `<div class="m a${it.quick ? ' quick' : ''}" data-id="${it.id}">${md(it.text) || '<span class="typing-ind">…</span>'}</div>`;
    case 'sistem': return `<div class="m s" data-id="${it.id}">${esc(it.text)}</div>`;
    case 'hata': return `<div class="m h" data-id="${it.id}">${esc(it.text)}</div>`;
    case 'arac': {
      const g = it.girdi || {};
      const cmd = g.CommandLine || g.command;
      const fp = g.Path || g.TargetFile || g.AbsolutePath || g.SearchPath || g.SearchDirectory || g.DirectoryPath || g.file_path || g.path;
      const pat = g.Pattern || g.pattern;
      const qry = g.Query || g.query;
      const url = g.Url || g.url;
      const desc = g.description || g.Role || g.TypeName;
      const prm = g.Prompt || g.prompt;
      const wr = g.Content || g.CodeContent || g.content;
      const ed = g.Replacement || g.new_string;
      const girdi = [
        cmd ? '$ ' + cmd : '',
        fp ? 'dosya: ' + fp : '',
        pat ? 'aranan: ' + pat : '', qry ? 'sorgu: ' + qry : '', url ? 'adres: ' + url : '',
        desc ? desc : '', prm ? String(prm).slice(0, 400) : '',
        wr ? '— yazılan —\n' + String(wr).slice(0, 700) : '', ed ? '— yeni —\n' + String(ed).slice(0, 500) : '',
      ].filter(Boolean).join('\n');
      const det = [girdi, it.sonuc ? '→ ' + it.sonuc : (it.sonuc === undefined && it.toolId && !it.toolId.startsWith('demo') ? '…' : '')].filter(Boolean).join('\n\n');
      return `<details class="tool" data-id="${it.id}"><summary>${esc(it.text)}${it.hata ? ' ⚠' : ''}</summary>${det ? `<pre>${esc(det)}</pre>` : ''}</details>`;
    }
    case 'gorevbas':
      return `<div class="gbas" data-id="${it.id}"><b>📋 Görev #${it.gorevId}${it.model ? ` <span class="mchip m-tier-${esc(modelTier(it.model))}">${esc(modelName(it.model))}</span>` : ''}</b><div>${esc(it.metin)}</div>${it.genel ? `<small>Genel hedef: ${esc(it.genel.slice(0, 300))}</small>` : ''}${it.proje ? `<small>Proje: ${esc(it.proje)}</small>` : ''}</div>`;
    case 'plan':
      return `<div class="gbas plan" data-id="${it.id}"><b>🗺 Plan</b>${it.ozet ? `<div>${esc(it.ozet)}</div>` : ''}<ol>${(it.adimlar || []).map((a) => `<li><b>${esc(a.rol)}:</b> ${esc(a.gorev)}</li>`).join('')}</ol></div>`;
    case 'izin': {
      const bekle = it.durum === 'bekliyor';
      return `<div class="perm" data-id="${it.id}"><b>🔐 İzin istiyor: ${esc(it.tool)}</b>${it.aciklama ? `<div>${esc(it.aciklama)}</div>` : ''}<pre>${esc(permInfo(it))}</pre>
        ${bekle ? `<div class="btns"><button class="ok" data-perm="izin" data-req="${esc(it.reqId)}">İzin ver</button>${it.hepMumkun ? `<button data-perm="hep" data-req="${esc(it.reqId)}">Bu oturumda hep izin ver</button>` : ''}<button class="no" data-perm="red" data-req="${esc(it.reqId)}">Reddet</button></div>` : `<div class="res">${esc(it.durum)}</div>`}</div>`;
    }
    case 'gorev': {
      const bekle = it.durum === 'onay bekliyor';
      return `<div class="gcard" data-id="${it.id}"><b>📋 Ekibe verilecek görev önerisi</b><div>${esc(it.metin)}</div>
        ${bekle ? `<div class="btns"><button class="ok" data-gorev="1" data-item="${it.id}">Görevi başlat</button><button data-gorev="0" data-item="${it.id}">Vazgeç</button></div>` : `<div class="res">${esc(it.durum)}${it.gorevId ? ' · görev #' + it.gorevId : ''}</div>`}</div>`;
    }
    default: return '';
  }
}
const msgsEl = () => $('#chatMsgs');
function nearBottom() { const m = msgsEl(); return m.scrollHeight - m.scrollTop - m.clientHeight < 90; }
function scrollDown() { const m = msgsEl(); m.scrollTop = m.scrollHeight; }
function renderChat() {
  const c = cs(chatId);
  msgsEl().innerHTML = c.items.length ? c.items.map(itemHTML).join('') : `<div class="m s">${esc(nameOf(chatId))} ile sohbet. İşini, sorunu ya da bir dosyayı anlat; ajan bu bilgisayarda izninle çalışır.</div>`;
  if (c.busy) msgsEl().insertAdjacentHTML('beforeend', '<div class="typing-ind" id="typingInd">● yanıtlıyor…</div>');
  scrollDown();
}
function refreshChatHeader() {
  if (!chatId || $('#chatView').hidden) return;
  const e = ent(chatId);
  if (!e) { closeChat(); return; }
  const c = cs(chatId);
  $('#chatName').textContent = e.rol;
  const sd = S.durum[chatId] || {};
  const onTask = !c.busy && sd.gorevId && ['bekliyor', 'dusunuyor', 'calisiyor'].includes(sd.durum);
  $('#chatSub').textContent = c.bekleyen.length ? '🔐 izin bekliyor' : c.busy ? '● yanıtlıyor…' : onTask ? '📋 görevde: ' + (sd.aktivite || 'çalışıyor') : (e.aciklama || '');
  $('#chatStop').hidden = !(c.busy || onTask);
  $('#chatStop').textContent = onTask ? '■ Görevi durdur' : '■ Durdur';
  $('#chatArka').hidden = !((S.sohbet && S.sohbet[chatId] && S.sohbet[chatId].arka));
  $('#chatDel').hidden = !e.dinamik;
  const ms = $('#chatModel');
  const opts = S.modeller.secenekler || [];
  const mk = e.model + '|' + opts.map((m) => m.id).join();
  if (ms.dataset.k !== mk) { ms.dataset.k = mk; ms.innerHTML = opts.map((m) => `<option value="${esc(m.id)}">${esc(m.ad)}</option>`).join(''); }
  if (document.activeElement !== ms) ms.value = e.model;
  ms.title = 'Bu ajanın modeli — ' + modelDesc(e.model);
  $('#chatSend').disabled = c.busy;
}
async function openChat(id) {
  if (!S || !ent(id)) return;
  chatId = id;
  $('#chatView').hidden = false;
  const c = cs(id);
  if ($('#hedef') && id !== S.genelMudur.id) $('#hedef').value = id;
  if (!c.loaded) {
    try {
      const j = await (await fetch('/api/sohbet/' + id)).json();
      c.items = j.gecmis; c.busy = j.busy; c.bekleyen = j.bekleyen; c.loaded = true;
    } catch { c.items = []; }
  }
  renderChat();
  refreshChatHeader();
  markRead({ agent: id, tur: 'yanit' }); markRead({ agent: id, tur: 'izin' });
  $('#chatInput').focus();
}
function closeChat() { chatId = null; $('#chatView').hidden = true; }
$('#chatBack').addEventListener('click', closeChat);
$('#chatModel').addEventListener('change', async (e) => {
  if (!chatId) return;
  const r = await jpost('/api/model', { id: chatId, model: e.target.value });
  if (!r.ok) alert((await r.json()).hata || 'Model değiştirilemedi');
  lastAgents = '';
});
$('#chatStop').addEventListener('click', () => {
  if (!chatId) return;
  const sd = (S && S.durum[chatId]) || {};
  if (!cs(chatId).busy && sd.gorevId) jpost(`/api/gorev/${sd.gorevId}/durdur`);
  else jpost(`/api/sohbet/${chatId}/durdur`);
});
$('#chatArka').addEventListener('click', async () => {
  if (!chatId) return;
  await jpost(`/api/sohbet/${chatId}/arka-kapat`);
  $('#chatArka').hidden = true;
});
$('#chatReset').addEventListener('click', async () => {
  if (!chatId) return;
  const r = await jpost(`/api/sohbet/${chatId}/sifirla`);
  if (!r.ok) alert((await r.json()).hata || 'Sıfırlanamadı');
});
$('#chatDel').addEventListener('click', async () => {
  const e = ent(chatId);
  if (!e || !confirm(`${e.rol} ofisten kaldırılsın mı? (Klasörü ve dosyaları silinmez.)`)) return;
  const r = await jpost('/api/ajan/sil', { id: chatId });
  if (r.ok) { closeChat(); lastAgents = ''; } else alert((await r.json()).hata || 'Kaldırılamadı');
});
$('#chatForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  if (!chatId) return;
  const inp = $('#chatInput');
  const metin = inp.value.trim();
  if (!metin || cs(chatId).busy) return;
  inp.value = '';
  const r = await jpost(`/api/sohbet/${chatId}/mesaj`, { metin });
  if (!r.ok) { const j = await r.json(); inp.value = metin; alert(j.hata || 'Gönderilemedi'); }
});
$('#chatInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#chatForm').requestSubmit(); }
});
msgsEl().addEventListener('click', async (e) => {
  const p = e.target.closest('[data-perm]');
  if (p) { p.closest('.btns').querySelectorAll('button').forEach((b) => (b.disabled = true)); await jpost(`/api/sohbet/${chatId}/izin`, { id: p.dataset.req, karar: p.dataset.perm }); return; }
  const g = e.target.closest('[data-gorev]');
  if (g) {
    g.closest('.btns').querySelectorAll('button').forEach((b) => (b.disabled = true));
    const r = await jpost(`/api/sohbet/${chatId}/gorev`, { itemId: Number(g.dataset.item), onay: g.dataset.gorev === '1' });
    if (r.ok && g.dataset.gorev === '1') setTimeout(() => { /* görev başladı: karakterler hareket eder */ }, 0);
    else if (!r.ok) alert((await r.json()).hata || 'Başlatılamadı');
  }
});
let deltaQ = new Map(), deltaRaf = 0;
function onChatEvent(ev) {
  const c = cs(ev.agent);
  const open = chatId === ev.agent && !$('#chatView').hidden;
  if (ev.type === 'msg') {
    if (!c.loaded) return;
    if (c.items.some((x) => x.id === ev.item.id)) return;
    c.items.push(ev.item);
    if (open) {
      const stick = nearBottom();
      $('#typingInd')?.remove();
      if (c.items.length === 1) renderChat(); else msgsEl().insertAdjacentHTML('beforeend', itemHTML(ev.item));
      if (c.busy) msgsEl().insertAdjacentHTML('beforeend', '<div class="typing-ind" id="typingInd">● yanıtlıyor…</div>');
      if (stick || ev.item.k === 'kullanici' || ev.item.k === 'izin') scrollDown();
    }
  } else if (ev.type === 'delta') {
    const it = c.items.find((x) => x.id === ev.id);
    if (!it) return;
    it.text += ev.text;
    if (open) {
      deltaQ.set(ev.id, it);
      if (!deltaRaf) deltaRaf = requestAnimationFrame(() => {
        deltaRaf = 0;
        const stick = nearBottom();
        for (const [id, x] of deltaQ) { const el = msgsEl().querySelector(`[data-id="${id}"]`); if (el) el.innerHTML = md(x.text); }
        deltaQ = new Map();
        if (stick) scrollDown();
      });
    }
  } else if (ev.type === 'upd') {
    const it = c.items.find((x) => x.id === ev.id);
    if (!it) return;
    Object.assign(it, ev.patch);
    if (open) { const el = msgsEl().querySelector(`[data-id="${ev.id}"]`); if (el) el.outerHTML = itemHTML(it); }
  } else if (ev.type === 'state') {
    c.busy = ev.busy; c.bekleyen = ev.bekleyen;
    if (open) {
      $('#typingInd')?.remove();
      if (c.busy) msgsEl().insertAdjacentHTML('beforeend', '<div class="typing-ind" id="typingInd">● yanıtlıyor…</div>');
      refreshChatHeader();
    }
  } else if (ev.type === 'reset') {
    c.items = []; c.busy = false; c.bekleyen = [];
    if (open) { renderChat(); refreshChatHeader(); }
  }
}

// ---------- Bildirimler ----------
const seenN = new Set();
let firstSync = true;
let ac = null;
function beep() {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    if (ac.state === 'suspended') ac.resume();
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = 'sine'; o.frequency.value = 880;
    g.gain.setValueAtTime(0.0001, ac.currentTime);
    g.gain.exponentialRampToValueAtTime(0.16, ac.currentTime + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, ac.currentTime + 0.35);
    o.connect(g).connect(ac.destination);
    o.start(); o.stop(ac.currentTime + 0.36);
  } catch {}
}
function markRead(body) { return jpost('/api/bildirim/oku', body).catch(() => {}); }
function chatVisible(agent) { return chatId === agent && !$('#chatView').hidden && document.visibilityState === 'visible' && document.hasFocus(); }
function notifyUser(n) {
  beep();
  if ('Notification' in window && Notification.permission === 'granted') {
    if ((n.tur === 'yanit' || n.tur === 'izin') && chatVisible(n.agent)) return;
    const nt = new Notification(nameOf(n.agent), { body: n.metin, tag: 'ofis-' + n.id, silent: true });
    nt.onclick = () => { window.focus(); openNotif(n.id, n.agent); nt.close(); };
  }
}
function handleNotifs(s) {
  const list = s.bildirimler;
  const latest = {};
  for (const n of list) latest[n.agent] = n;
  for (const e of entities(s)) Office3D.setNotif(e.id, latest[e.id] || null);
  for (const n of list) {
    if (seenN.has(n.id)) continue;
    seenN.add(n.id);
    if (!firstSync) notifyUser(n);
  }
  firstSync = false;
  for (const n of list) if ((n.tur === 'yanit' || n.tur === 'izin') && chatVisible(n.agent)) markRead({ id: n.id });
  document.title = (list.length ? `(${list.length}) ` : '') + 'Ajan Ofisi';
}
function openNotif(nid, agent) {
  const n = S && S.bildirimler.find((x) => x.id === nid);
  const aid = agent || (n && n.agent);
  if (n && (n.tur === 'bitti' || n.tur === 'hata') && n.gorevId) {
    focusTask = n.gorevId;
    const t = S.gorevler.find((x) => x.id === n.gorevId);
    if (t) (t.adimlar || []).forEach((_, i) => openSteps.add(`${t.id}-${i}`));
    lastTasks = '';
    setTab('gorevler');
    renderTasks(S);
    $(`[data-task="${n.gorevId}"]`)?.scrollIntoView({ block: 'center' });
    markRead({ id: nid });
  } else if (aid) {
    openChat(aid);
    if (nid) markRead({ id: nid });
  }
}
function bellState() {
  const b = $('#bildirimBtn');
  if (!('Notification' in window)) { b.textContent = '🔕 Bildirim desteklenmiyor'; b.disabled = true; return; }
  b.textContent = Notification.permission === 'granted' ? '🔔 Bildirimler açık' : Notification.permission === 'denied' ? '🔕 Tarayıcıda engelli' : '🔔 Bildirimleri aç';
}
$('#bildirimBtn').addEventListener('click', async () => {
  if (!('Notification' in window)) return;
  beep();
  if (Notification.permission === 'default') await Notification.requestPermission();
  else if (Notification.permission === 'granted') new Notification('Ajan Ofisi', { body: 'Bildirimler çalışıyor: görevler bitince buradan haber vereceğim.', silent: true });
  else alert('Tarayıcı bu site için bildirimleri engellemiş. Adres çubuğundaki kilit simgesinden izin verebilirsin.');
  bellState();
});
bellState();

// ---------- Bağlantı ----------
function connect() {
  const es = new EventSource('/api/akis');
  es.onmessage = (e) => { $('#pBag').hidden = true; update(JSON.parse(e.data)); };
  es.addEventListener('chat', (e) => { try { onChatEvent(JSON.parse(e.data)); } catch (x) { console.error(x); } });
  es.onerror = () => { $('#pBag').hidden = false; };
}
connect();
