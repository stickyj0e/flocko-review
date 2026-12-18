// Flocko Review — carnet de reviews d'albums (catalogue MusicBrainz, pochettes Cover Art Archive).
// Tout est stocké dans le navigateur (localStorage). Sauvegarde / restauration en JSON en bas du catalogue.
{
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = 'flocko-review-site-v1';
const VIEWS = ['catalogue','journal','classement','a-ecouter','favoris'];
const MB = 'https://musicbrainz.org/ws/2/';
const CAA = id => `https://coverartarchive.org/release-group/${id}/front-250`;

let reviews = {};
let view = 'catalogue', openId = null, lastQuery = '', results = null, searching = false, searchErr = '';
let busy = '', toastT;

/* ---------- utils ---------- */
const toast = t => { const e = $('toast'); e.textContent = t; e.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => e.style.display = 'none', 1800); };
const hash = s => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };
function cover(r, small) {
  const h = hash(r.title + '|' + r.artist), a = h % 360, b = (a + 40 + (h >> 9) % 120) % 360;
  const st = `background-image:linear-gradient(${135 + (h >> 3) % 90}deg,hsl(${a} 70% 45%),hsl(${b} 75% 30%))`;
  const img = r.mbid ? `<img src="${CAA(encodeURIComponent(r.mbid))}" alt="" loading="lazy" onerror="this.remove()">` : '';
  return `<div class="cov" style="${st}">${small ? '' : `<b>${esc(r.title)}</b>`}${img}</div>`;
}
const fr = n => String(n).replace('.', ',');
function parseNote(v) {
  v = String(v).trim().replace(',', '.');
  if (v === '') return { ok: true, val: null };
  const n = Number(v);
  if (!isFinite(n) || n < 0 || n > 20 || Math.round(n * 4) !== n * 4) return { ok: false };
  return { ok: true, val: n };
}
function stats(r) {
  const tr = r.tracks || [];
  if (r.imp && r.imp.round != null) return { n: null, total: null, round: r.imp.round, exact: r.imp.exact ?? r.imp.round, imp: true };
  const rated = tr.filter(t => !t.nn && t.note != null);
  const n = rated.length;
  if (!n) return { n, total: tr.length, round: null, exact: null };
  const q = rated.reduce((s, t) => s + Math.round(t.note * 4), 0); // somme en quarts de point
  const round = Math.floor((20 * q + 4 * n) / (8 * n)) / 10;       // arrondi au dixième, 5 vers le haut, calcul entier
  return { n, total: tr.length, round, exact: q / (4 * n) };
}
const fmtExact = x => fr(Number(x.toFixed(6)));
const fmtRound = x => fr(x.toFixed(1));
function avgText(r, s) {
  if (s.imp) return `${r.imp.exact != null ? `exacte ${fmtExact(r.imp.exact)}<br>` : ''}moyenne d'origine (import)`;
  const missing = r.tracks.filter(t => !t.nn && t.note == null).length;
  return `${s.exact != null ? `exacte ${fmtExact(s.exact)}<br>` : ''}${s.n} son${s.n > 1 ? 's' : ''} noté${s.n > 1 ? 's' : ''} sur ${s.total}${missing ? ` · ${missing} sans note` : ''}`;
}
const frDate = d => { // "2001-06-18" -> "18/06/2001"
  if (!d) return '';
  const p = d.split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : p.length === 2 ? `${p[1]}/${p[0]}` : p[0];
};
const credit = ac => (ac || []).map(a => (a.name || a.artist?.name || '') + (a.joinphrase || '')).join('');
const fmtLen = ms => ms ? `${Math.floor(ms / 60000)}:${String(Math.round(ms / 1000) % 60).padStart(2, '0')}` : '';

/* ---------- stockage ---------- */
function load() { try { const v = localStorage.getItem(LS); return v ? JSON.parse(v) : null; } catch { return null; } }
function persist() { try { localStorage.setItem(LS, JSON.stringify(reviews)); } catch { toast('Stockage plein ou bloqué'); } }
function save(r) { r.updatedAt = Date.now(); reviews[r.id] = r; persist(); }
function remove(id) { delete reviews[id]; persist(); }

/* ---------- MusicBrainz (1 requête / seconde max) ---------- */
let mbChain = Promise.resolve(), mbLast = 0;
function mb(path) {
  const run = async () => {
    const wait = Math.max(0, mbLast + 1100 - Date.now());
    if (wait) await new Promise(r => setTimeout(r, wait));
    mbLast = Date.now();
    let res = await fetch(MB + path + (path.includes('?') ? '&' : '?') + 'fmt=json', { headers: { Accept: 'application/json' } });
    if (res.status === 503) { await new Promise(r => setTimeout(r, 1600)); mbLast = Date.now(); res = await fetch(MB + path + (path.includes('?') ? '&' : '?') + 'fmt=json'); }
    if (!res.ok) throw new Error('MusicBrainz a répondu ' + res.status);
    return res.json();
  };
  const p = mbChain.then(run, run);
  mbChain = p.catch(() => {});
  return p;
}
const luc = s => String(s).replace(/([+\-&|!(){}\[\]^"~*?:\\\/])/g, '\\$1');
const rgOut = g => ({ mbid: g.id, title: g.title, artist: credit(g['artist-credit']), date: g['first-release-date'] || '',
  type: [g['primary-type'], ...(g['secondary-types'] || [])].filter(Boolean).join(' · ') });

async function doSearch(q) {
  lastQuery = q; searchErr = ''; results = null; searching = true; render();
  try {
    const [rg, ar] = await Promise.all([
      mb(`release-group?limit=30&query=${encodeURIComponent(q)}`),
      mb(`artist?limit=6&query=${encodeURIComponent(q)}`)]);
    const albums = (rg['release-groups'] || []).filter(g => !/Single/.test(g['primary-type'] || '') || (g.score >= 95)).map(rgOut);
    const artists = (ar.artists || []).filter(a => a.score >= 80).slice(0, 5).map(a => ({ id: a.id, name: a.name, dis: a.disambiguation || '' }));
    results = { albums, artists };
  } catch (e) { searchErr = 'Recherche impossible : ' + (e.message || 'réseau') + '. Réessaie dans un instant.'; }
  searching = false; render();
}
async function artistAlbums(id, name) {
  lastQuery = name; searchErr = ''; results = null; searching = true; render();
  try {
    const d = await mb(`release-group?artist=${encodeURIComponent(id)}&type=album|ep&inc=artist-credits&limit=100`);
    const albums = (d['release-groups'] || []).map(rgOut).sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999'));
    results = { albums, artists: [], artist: name };
  } catch (e) { searchErr = 'Discographie impossible à charger : ' + (e.message || 'réseau'); }
  searching = false; render();
}
const fmtRank = f => ({ 'Digital Media': 0, CD: 1, Vinyl: 2, '12" Vinyl': 2 }[f] ?? 3);
async function editions(r) {
  const d = await mb(`release?release-group=${encodeURIComponent(r.mbid)}&inc=media&limit=100`);
  return (d.releases || []).map(x => ({ id: x.id, title: x.title, date: x.date || '', country: x.country || '', status: x.status || '',
    format: [...new Set((x.media || []).map(m => m.format).filter(Boolean))].join(' + '),
    count: (x.media || []).reduce((s, m) => s + (m['track-count'] || 0), 0), dis: x.disambiguation || '' }))
    .sort((a, b) => (a.status === 'Official' ? 0 : 1) - (b.status === 'Official' ? 0 : 1)
      || (a.date || '9999').localeCompare(b.date || '9999')
      || fmtRank(a.format) - fmtRank(b.format));
}
async function loadEdition(r, relId) {
  const d = await mb(`release/${encodeURIComponent(relId)}?inc=recordings`);
  const list = [];
  (d.media || []).forEach(m => (m.tracks || []).forEach(t => list.push({ name: t.title, len: t.length || t.recording?.length || null })));
  const old = new Map(r.tracks.map(t => [t.name.toLowerCase(), t]));
  r.tracks = list.map(t => { const o = old.get(t.name.toLowerCase()); return o ? { ...o, len: t.len } : { name: t.name, len: t.len, note: null, nn: false, fav: false, com: '' }; });
  r.release = relId;
}
async function autoTracks(r) {
  busy = 'mb'; r._err = ''; drawSheet();
  try {
    const eds = await editions(r);
    r._eds = eds;
    if (eds.length && !r.tracks.length) { await loadEdition(r, eds[0].id); }
    if (!r.sortie && r.date) r.sortie = frDate(r.date);
    if (r.status) save(r);
  } catch (e) { r._err = 'Tracklist impossible à charger : ' + (e.message || 'réseau'); }
  busy = ''; drawSheet();
}
// Retrouve les albums importés sur MusicBrainz pour afficher leur pochette.
let resolving = false;
async function resolveImports() {
  if (resolving) return; resolving = true;
  const todo = Object.values(reviews).filter(r => !r.mbid && !r.mbTried).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  for (const r of todo) {
    try {
      const q = `releasegroup:"${luc(r.title)}" AND artist:"${luc(r.artist)}"`;
      const d = await mb(`release-group?limit=3&query=${encodeURIComponent(q)}`);
      const g = (d['release-groups'] || [])[0];
      r.mbTried = true;
      if (g && g.score >= 90) { r.mbid = g.id; r.date = r.date || g['first-release-date'] || ''; }
      if (reviews[r.id]) { reviews[r.id] = r; persist(); }
      if (!openId) render();
    } catch { break; }
  }
  resolving = false;
}

/* ---------- vues ---------- */
const done = () => Object.values(reviews).filter(r => r.status === 'reviewee');
const findByMbid = id => reviews['mb_' + id] || Object.values(reviews).find(r => r.mbid === id);
function renderCount() {
  const d = done().length, w = Object.values(reviews).filter(r => r.status === 'a_ecouter').length;
  $('count').innerHTML = `${d} album${d > 1 ? 's' : ''} noté${d > 1 ? 's' : ''}<br>${w} à écouter`;
}
const badge = r => { const s = stats(r); return r && r.status === 'reviewee' && s.round != null ? `<span class="score">${fmtRound(s.round)}</span>` : ''; };
function card(r, opts = {}) {
  return `<button class="alb" data-open="${esc(r.id)}">${cover(r).replace(/<\/div>$/, badge(r) + '</div>')}
  <div class="t">${esc(r.title)}</div><div class="a">${esc(r.artist)}${opts.prop && r.propose ? ` · ${esc(r.propose)}` : ''}</div></button>`;
}
function vCatalogue() {
  let h = `<form class="search" id="sf"><input id="q" type="search" placeholder="Un album, un artiste…" value="${esc(lastQuery)}" autocomplete="off" aria-label="Rechercher dans le catalogue"><button>Chercher</button></form>
  <p class="note">Catalogue MusicBrainz : des millions d'albums, avec pochettes et tracklists. Recherche seulement, rien ne se lance.</p>`;
  if (searching) h += `<p class="msg">Recherche…</p>`;
  if (searchErr) h += `<p class="msg err">${esc(searchErr)}</p>`;
  if (results) {
    if (results.artists.length) h += `<div class="chips">${results.artists.map(a => `<button class="chip" data-artist="${esc(a.id)}" data-aname="${esc(a.name)}">${esc(a.name)}${a.dis ? ` <span class="type">(${esc(a.dis)})</span>` : ''}</button>`).join('')}</div>`;
    if (results.artist) h += `<h2 class="sec">Discographie · ${esc(results.artist)}</h2>`;
    h += results.albums.length ? `<div class="grid">${results.albums.map((a, i) => {
      const r = findByMbid(a.mbid);
      return `<button class="alb" data-res="${i}">${cover(a).replace(/<\/div>$/, (r ? badge(r) : '') + '</div>')}<div class="t">${esc(a.title)}</div><div class="a">${esc(a.artist)}</div><div class="type">${esc([a.type, a.date.slice(0, 4)].filter(Boolean).join(' · '))}</div></button>`;
    }).join('')}</div>` : `<p class="msg">Rien trouvé pour « ${esc(lastQuery)} ».</p>`;
  }
  const recent = done().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 12);
  h += `<h2 class="sec">Derniers albums touchés</h2>`;
  h += recent.length ? `<div class="grid">${recent.map(r => card(r)).join('')}</div>` : `<div class="empty"><h2>Ton carnet est vide</h2><p>Cherche un album au-dessus, ouvre-le et note chaque son sur 20. Mets tes favoris, écris ton avis, puis copie le bloc pour Stickyreview.</p></div>`;
  h += `<div class="foot">Tes reviews sont gardées dans ce navigateur. Fais une sauvegarde de temps en temps, et restaure-la sur un autre appareil.
    <div class="tools"><button id="b-exp">Sauvegarder (fichier)</button><button id="b-expcp">Copier la sauvegarde</button><button id="b-imp">Restaurer</button></div></div>`;
  return h;
}
function vJournal() {
  const l = done().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  if (!l.length) return `<div class="empty"><h2>Aucune review</h2><p>Tes albums notés apparaîtront ici, du plus récent au plus ancien.</p></div>`;
  return `<h2 class="sec">Journal · ${l.length} albums</h2><div class="grid">${l.map(r => card(r, { prop: true })).join('')}</div>`;
}
function vTop() {
  const l = done().map(r => ({ r, s: stats(r) })).filter(x => x.s.exact != null)
    .sort((a, b) => b.s.exact - a.s.exact || (a.r.createdAt || 0) - (b.r.createdAt || 0));
  if (!l.length) return `<div class="empty"><h2>Pas encore de classement</h2><p>Classement sur la moyenne exacte. À égalité, l'album reviewé en premier passe devant.</p></div>`;
  return `<h2 class="sec">Classement général</h2><p class="note">Trié sur la moyenne exacte. À égalité, l'album reviewé en premier passe devant. ≈ = pas de moyenne exacte connue.</p>` +
    l.map((x, i) => `<button class="rowb" data-open="${esc(x.r.id)}"><div class="row"><span class="rk">${i + 1}</span>${cover(x.r, 1)}<span><b>${esc(x.r.title)}</b><br><span style="color:var(--mute)">${esc(x.r.artist)}</span></span><span style="text-align:right"><span class="big">${fmtRound(x.s.round)}</span><br><span style="color:var(--mute);font-size:13px">${x.s.imp && x.r.imp.exact == null ? '≈' : fmtExact(x.s.exact)}</span></span></div></button>`).join('');
}
function vWatch() {
  const l = Object.values(reviews).filter(r => r.status === 'a_ecouter').sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  if (!l.length) return `<div class="empty"><h2>Rien à écouter</h2><p>Un abonné te propose un album en commentaire ? Ouvre-le dans le catalogue, mets « À écouter » et note qui l'a proposé.</p></div>`;
  return `<h2 class="sec">À écouter · ${l.length}</h2><div class="grid">${l.map(r => card(r, { prop: true })).join('')}</div>`;
}
function vFav() {
  const l = [];
  done().forEach(r => (r.tracks || []).forEach(t => { if (t.fav) l.push({ r, t }); }));
  l.sort((a, b) => (b.t.note ?? -1) - (a.t.note ?? -1));
  if (!l.length) return `<div class="empty"><h2>Pas encore de sons ★</h2><p>Les morceaux étoilés de toutes tes reviews se rangent ici, du mieux noté au moins bien.</p></div>`;
  return `<h2 class="sec">Sons ★ · ${l.length}</h2>` + l.map(x => `<button class="rowb" data-open="${esc(x.r.id)}"><div class="row" style="grid-template-columns:56px minmax(0,1fr) auto">${cover(x.r, 1)}<span><b>${esc(x.t.name)}</b><br><span style="color:var(--mute);font-size:14px">${esc(x.r.artist)} · ${esc(x.r.title)}</span></span><span class="big">${x.t.note != null && !x.t.nn ? fr(x.t.note) : '–'}</span></div></button>`).join('');
}
function render() {
  renderCount();
  document.querySelectorAll('#nav a').forEach(a => a.toggleAttribute('aria-current', a.getAttribute('href') === '#' + view));
  $('main').innerHTML = ({ catalogue: vCatalogue, journal: vJournal, classement: vTop, 'a-ecouter': vWatch, favoris: vFav }[view] || vCatalogue)();
}

/* ---------- fiche album ---------- */
function newReview(a) {
  return { id: 'mb_' + a.mbid, mbid: a.mbid, title: a.title, artist: a.artist, date: a.date, type: a.type, status: '', propose: '', sortie: '', avis: '', tracks: [], createdAt: Date.now(), updatedAt: Date.now() };
}
function openAlbum(r) {
  if (!reviews[r.id]) reviews[r.id] = r; // en mémoire, sauvegardé au premier changement
  openId = r.id; $('sheet').classList.add('on'); document.body.style.overflow = 'hidden'; drawSheet(); $('sheet').scrollTop = 0;
  if (r.mbid && !r.tracks.length) autoTracks(r);
}
function closeSheet() {
  const r = reviews[openId];
  if (r && !r.status && !r.touched) delete reviews[openId];
  openId = null; $('sheet').classList.remove('on'); document.body.style.overflow = ''; render();
}
function drawSheet() {
  const r = reviews[openId]; if (!r) return;
  const s = stats(r);
  const q = encodeURIComponent(`${r.artist} ${r.title}`);
  let h = `<div class="hero">${cover(r)}<div><h2>${esc(r.title)}</h2><div class="ar hand">${esc(r.artist)}</div>
    <div class="links">${r.mbid ? `<a href="https://musicbrainz.org/release-group/${esc(encodeURIComponent(r.mbid))}" target="_blank" rel="noopener">MusicBrainz</a>` : ''}<a href="https://music.youtube.com/search?q=${q}" target="_blank" rel="noopener">YouTube Music</a><a href="https://open.spotify.com/search/${q}" target="_blank" rel="noopener">Spotify</a></div>
    <div class="avg"><span class="m">${s.round != null ? fmtRound(s.round) : '–'}</span><span class="x">${avgText(r, s)}</span></div></div></div>
  <div class="status"><button data-st="reviewee" aria-pressed="${r.status === 'reviewee'}">Reviewé</button><button data-st="a_ecouter" aria-pressed="${r.status === 'a_ecouter'}">À écouter</button></div>
  <div class="fields">
    <div><label for="f-prop">Proposé par</label><input id="f-prop" data-f="propose" placeholder="@pseudo" value="${esc(r.propose)}"></div>
    <div><label for="f-sortie">Date de sortie</label><input id="f-sortie" data-f="sortie" placeholder="${esc(frDate(r.date) || 'jj/mm/aaaa')}" value="${esc(r.sortie)}"></div>
  </div>
  ${r.imp ? `<p class="msg">Review importée de ta liste : la moyenne est celle d'origine${r.imp.exact == null ? ' (pas de moyenne exacte, ordre approximatif dans le classement)' : ''} et seuls les favoris sont connus.${r.infos ? `<br>Infos : ${esc(r.infos)}` : ''}<br><button class="chip" id="b-recalc" style="margin-top:8px">Recalculer avec mes notes</button></p>` : ''}
  <h3 class="sec" style="margin-top:6px">Notes /20</h3>
  <div class="tools">
    ${r.mbid ? `<button class="pri" id="b-eds" ${busy ? 'disabled' : ''}>${busy === 'mb' ? 'Chargement…' : 'Changer d\'édition'}</button>` : `<button class="pri" id="b-find" ${busy ? 'disabled' : ''}>${busy === 'find' ? 'Recherche…' : 'Trouver sur MusicBrainz'}</button>`}
    <button id="b-paste">Coller une tracklist</button><button id="b-add">+ Son</button>
  </div>
  <div id="paste"><textarea id="pastex" placeholder="Un titre par ligne (numéros et durées enlevés tout seuls)"></textarea><div class="tools"><button class="pri" id="b-pok">Remplacer la liste</button></div></div>`;
  if (r._showEds && r._eds) h += `<div class="eds">${r._eds.map(e => `<button data-ed="${esc(e.id)}" aria-pressed="${r.release === e.id}">${esc(e.title)}${e.dis ? ` (${esc(e.dis)})` : ''} · ${esc(e.date || 'date ?')} ${esc(e.country)} · ${esc(e.format || '?')} · ${e.count} titres${e.status && e.status !== 'Official' ? ` · ${esc(e.status)}` : ''}</button>`).join('')}</div>`;
  if (busy === 'mb') h += `<p class="msg">Je charge la tracklist depuis MusicBrainz…</p>`;
  if (r._err) h += `<p class="msg err">${esc(r._err)}</p>`;
  if (!r.tracks.length && !busy) h += `<p class="msg">Pas encore de sons. ${r.mbid ? 'Choisis une édition, colle' : 'Trouve l\'album sur MusicBrainz, colle'} la tracklist, ou ajoute les sons un par un.</p>`;
  h += r.tracks.map((t, i) => `<div class="trk" data-i="${i}"><div class="tl">
    <span class="n">${i + 1}</span>
    <button class="nmb nm" data-more="${i}">${esc(t.name)}${t.len ? ` <span class="type">${fmtLen(t.len)}</span>` : ''}</button>
    <input id="note-${i}" inputmode="decimal" aria-label="Note de ${esc(t.name)}" placeholder="${t.nn ? '–' : '/20'}" value="${t.nn ? '' : t.note != null ? fr(t.note) : ''}" ${t.nn ? 'disabled' : ''} data-note="${i}">
    <button class="ib${t.nn ? ' nn' : ''}" data-nn="${i}" aria-label="Non noté" aria-pressed="${!!t.nn}">–</button>
    <button class="ib${t.fav ? ' on' : ''}" data-fav="${i}" aria-label="Favori" aria-pressed="${!!t.fav}">★</button></div>
    <div class="more"><input id="name-${i}" data-name="${i}" value="${esc(t.name)}" aria-label="Titre"><div class="mv"><button data-up="${i}" aria-label="Monter">↑</button><button data-dn="${i}" aria-label="Descendre">↓</button><button data-del="${i}" aria-label="Supprimer">✕</button></div>
    <textarea id="com-${i}" data-com="${i}" style="grid-column:1/-1;min-height:60px" placeholder="Commentaire privé (jamais copié)">${esc(t.com)}</textarea></div></div>`).join('');
  h += `<h3 class="sec">Avis</h3><textarea id="f-avis" data-f="avis" placeholder="Ton avis, comme tu l'écris">${esc(r.avis)}</textarea>
  <h3 class="sec">Bloc à copier</h3><pre id="blk">${esc(block(r))}</pre>
  ${r.status ? `<button class="danger" id="b-del">Supprimer cet album du carnet</button>` : ''}`;
  $('sbody').innerHTML = h;
}
function block(r) {
  const s = stats(r);
  const L = ['STICKYREVIEW', `Album : ${r.title}`, `Artiste : ${r.artist}`, `Date de sortie : ${r.sortie || frDate(r.date) || '?'}`, `Proposé par : ${r.propose || ''}`, '', 'Notes :'];
  r.tracks.forEach((t, i) => L.push(`${i + 1}. ${t.name} : ${t.nn ? '– (non noté)' : t.note != null ? fr(t.note) : '?'}${t.fav ? ' ★' : ''}`));
  L.push('');
  if (s.imp) L.push(`Moyenne : ${fmtRound(s.round)}${r.imp.exact != null ? ` (exacte : ${fmtExact(r.imp.exact)})` : ''} (import, seuls les favoris sont listés)`);
  else L.push(s.n ? `Moyenne : ${fmtRound(s.round)} (exacte : ${fmtExact(s.exact)} ; ${s.n} son${s.n > 1 ? 's' : ''} noté${s.n > 1 ? 's' : ''} sur ${s.total})` : 'Moyenne : ?');
  const f = r.tracks.filter(t => t.fav).map(t => `${t.name} (${t.nn || t.note == null ? '–' : fr(t.note)})`);
  L.push(`Favoris : ${f.length ? f.join(' ; ') : 'aucun'}`, '', 'Avis :', r.avis || '');
  return L.join('\n');
}
function refreshTop() {
  const r = reviews[openId]; if (!r) return; const s = stats(r);
  const a = document.querySelector('.avg');
  if (a) a.innerHTML = `<span class="m">${s.round != null ? fmtRound(s.round) : '–'}</span><span class="x">${avgText(r, s)}</span>`;
  $('blk').textContent = block(r);
}
function parsePaste(txt) {
  return txt.split('\n').map(l => l.trim()
    .replace(/^\s*(\d+\s*[.)\-–:]?\s+|\d+\.\s*)/, '')
    .replace(/\s+\(?\d{1,2}:\d{2}\)?\s*$/, '')
    .trim()).filter(Boolean);
}

/* ---------- sauvegarde ---------- */
const backup = () => JSON.stringify({ app: 'flocko-review', version: 1, saved: Date.now(), reviews: Object.values(reviews).filter(r => r.status) }, null, 1);
function merge(list) {
  let n = 0;
  for (const r of list) { if (!r || !r.id) continue; const o = reviews[r.id]; if (!o || (r.updatedAt || 0) > (o.updatedAt || 0)) { reviews[r.id] = r; n++; } }
  persist(); return n;
}

/* ---------- événements ---------- */
addEventListener('hashchange', () => { const h = location.hash.slice(1); if (VIEWS.includes(h)) { view = h; if (openId) closeSheet(); render(); } });
$('main').addEventListener('submit', e => { if (e.target.id === 'sf') { e.preventDefault(); const q = $('q').value.trim(); if (q) doSearch(q); } });
$('main').addEventListener('click', async e => {
  const o = e.target.closest('[data-open]'); if (o) { openAlbum(reviews[o.dataset.open]); return; }
  const rs = e.target.closest('[data-res]'); if (rs) { const a = results.albums[+rs.dataset.res]; openAlbum(findByMbid(a.mbid) || newReview(a)); return; }
  const ar = e.target.closest('[data-artist]'); if (ar) { artistAlbums(ar.dataset.artist, ar.dataset.aname); return; }
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'b-exp') {
    const blob = new Blob([backup()], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
    const d = new Date(); a.download = `flocko-review-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}.json`;
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  } else if (b.id === 'b-expcp') {
    try { await navigator.clipboard.writeText(backup()); toast('Sauvegarde copiée'); } catch { toast('Copie impossible'); }
  } else if (b.id === 'b-imp') $('impfile').click();
});
$('impfile').addEventListener('change', async e => {
  const f = e.target.files[0]; if (!f) return;
  try { const d = JSON.parse(await f.text()); const n = merge(d.reviews || Object.values(d)); toast(`${n} album${n > 1 ? 's' : ''} restauré${n > 1 ? 's' : ''}`); render(); resolveImports(); }
  catch { toast('Fichier pas reconnu'); }
  e.target.value = '';
});
$('close').onclick = closeSheet;
addEventListener('keydown', e => { if (e.key === 'Escape' && openId) closeSheet(); });
$('cp').onclick = async () => {
  const r = reviews[openId]; if (!r) return;
  try { await navigator.clipboard.writeText(block(r)); toast('Bloc copié'); }
  catch { const sel = getSelection(), rg = document.createRange(); rg.selectNodeContents($('blk')); sel.removeAllRanges(); sel.addRange(rg); toast('Sélectionné : fais Copier'); }
};
$('sbody').addEventListener('input', e => {
  const r = reviews[openId]; if (!r) return; const d = e.target.dataset;
  if (d.f) r[d.f] = e.target.value;
  else if (d.note != null) { const p = parseNote(e.target.value); e.target.classList.toggle('bad', !p.ok); if (!p.ok) return; r.tracks[+d.note].note = p.val; if (!r.status) { r.status = 'reviewee'; r.reviewedAt = Date.now(); } }
  else if (d.name != null) { r.tracks[+d.name].name = e.target.value; e.target.closest('.trk').querySelector('.nm').firstChild.textContent = e.target.value; }
  else if (d.com != null) r.tracks[+d.com].com = e.target.value;
  else return;
  r.touched = true; save(r); refreshTop();
});
$('sbody').addEventListener('click', async e => {
  const r = reviews[openId]; if (!r) return; const b = e.target.closest('button'); if (!b) return; const d = b.dataset;
  const ch = () => { r.touched = true; save(r); drawSheet(); };
  const reopen = i => document.querySelector(`.trk[data-i="${i}"]`)?.classList.add('open');
  if (d.st) { r.status = r.status === d.st ? '' : d.st; if (r.status === 'reviewee' && !r.reviewedAt) r.reviewedAt = Date.now(); ch(); }
  else if (d.nn) { const t = r.tracks[+d.nn]; t.nn = !t.nn; if (t.nn) t.note = null; ch(); }
  else if (d.fav) { const t = r.tracks[+d.fav]; t.fav = !t.fav; ch(); }
  else if (d.more) b.closest('.trk').classList.toggle('open');
  else if (d.up) { const i = +d.up; if (i > 0) { [r.tracks[i - 1], r.tracks[i]] = [r.tracks[i], r.tracks[i - 1]]; ch(); reopen(i - 1); } }
  else if (d.dn) { const i = +d.dn; if (i < r.tracks.length - 1) { [r.tracks[i + 1], r.tracks[i]] = [r.tracks[i], r.tracks[i + 1]]; ch(); reopen(i + 1); } }
  else if (d.del) { r.tracks.splice(+d.del, 1); ch(); }
  else if (d.ed) {
    busy = 'mb'; r._showEds = false; drawSheet();
    try { const keep = r.tracks; r.tracks = keep; await loadEdition(r, d.ed); r.touched = true; save(r); } catch (err) { r._err = 'Édition impossible à charger : ' + (err.message || 'réseau'); }
    busy = ''; drawSheet();
  }
  else if (b.id === 'b-eds') {
    if (r._eds) { r._showEds = !r._showEds; drawSheet(); return; }
    busy = 'mb'; drawSheet();
    try { r._eds = await editions(r); r._showEds = true; } catch (err) { r._err = 'Éditions impossibles à charger : ' + (err.message || 'réseau'); }
    busy = ''; drawSheet();
  }
  else if (b.id === 'b-find') {
    busy = 'find'; drawSheet();
    try {
      const q = `releasegroup:"${luc(r.title)}" AND artist:"${luc(r.artist)}"`;
      const res = await mb(`release-group?limit=1&query=${encodeURIComponent(q)}`);
      const g = (res['release-groups'] || [])[0];
      if (g && g.score >= 70) { r.mbid = g.id; r.date = r.date || g['first-release-date'] || ''; save(r); busy = ''; if (!r.tracks.length || r.imp) { r._eds = await editions(r); r._showEds = true; } }
      else r._err = 'Pas trouvé sur MusicBrainz. Colle la tracklist ou ajoute les sons à la main.';
    } catch (err) { r._err = 'Recherche impossible : ' + (err.message || 'réseau'); }
    busy = ''; drawSheet();
  }
  else if (b.id === 'b-add') { r.tracks.push({ name: 'Nouveau son', note: null, nn: false, fav: false, com: '' }); ch(); reopen(r.tracks.length - 1); }
  else if (b.id === 'b-paste') $('paste').classList.toggle('on');
  else if (b.id === 'b-pok') { const l = parsePaste($('pastex').value); if (!l.length) return; const old = new Map(r.tracks.map(t => [t.name.toLowerCase(), t])); r.tracks = l.map(n => old.get(n.toLowerCase()) || { name: n, note: null, nn: false, fav: false, com: '' }); ch(); }
  else if (b.id === 'b-recalc') { if (d.sure) { delete r.imp; ch(); } else { d.sure = 1; b.textContent = 'Sûr ? La moyenne viendra de tes notes son par son'; } }
  else if (b.id === 'b-del') { if (d.sure) { remove(r.id); openId = null; $('sheet').classList.remove('on'); document.body.style.overflow = ''; render(); toast('Supprimé'); } else { d.sure = 1; b.textContent = 'Appuie encore pour confirmer'; } }
});

/* ---------- démarrage ---------- */
(async () => {
  const h0 = location.hash.slice(1); if (VIEWS.includes(h0)) view = h0;
  const stored = load();
  if (stored) reviews = stored;
  else {
    try { const seed = await (await fetch('seed.json')).json(); seed.forEach(r => reviews[r.id] = r); persist(); } catch { reviews = {}; }
  }
  render();
  resolveImports();
})();
}
