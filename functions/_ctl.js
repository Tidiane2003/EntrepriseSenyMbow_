// Module « Devis & Factures » : stockage partagé (D1), numérotation unique, journal,
// chiffres automatiques, sauvegardes quotidiennes et exports. Authentification = session de la plateforme.
export const APP_CO = 1; // identifiant de l'entreprise qui porte le module (Entreprise Seny Mbow)
const J = (d, s = 200, h = {}) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json', ...h } });
const num = v => Number(v) || 0;
let ready = 0;

async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare('CREATE TABLE IF NOT EXISTS ctl_recs(k TEXT,id TEXT,owner TEXT,data TEXT,PRIMARY KEY(k,id))'),
    db.prepare('CREATE INDEX IF NOT EXISTS ctl_recs_owner ON ctl_recs(owner)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ctl_kv(name TEXT PRIMARY KEY,rev INTEGER DEFAULT 0,json TEXT)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ctl_log(id TEXT PRIMARY KEY,t TEXT,u TEXT,n TEXT,a TEXT,d TEXT,m REAL,dev TEXT)'),
    db.prepare('CREATE INDEX IF NOT EXISTS ctl_log_t ON ctl_log(t)'),
    db.prepare('CREATE TABLE IF NOT EXISTS ctl_backup(day TEXT PRIMARY KEY,ts TEXT,z TEXT)'),
  ]);
  ready = 1;
}

/* ---------- compression des sauvegardes ---------- */
async function gz(str) {
  const s = new Blob([str]).stream().pipeThrough(new CompressionStream('gzip'));
  const u = new Uint8Array(await new Response(s).arrayBuffer());
  let b = ''; for (let i = 0; i < u.length; i += 8192) b += String.fromCharCode(...u.subarray(i, i + 8192));
  return btoa(b);
}
async function ungz(b64) {
  const u = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  return await new Response(new Blob([u]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
}

/* ---------- données + calculs ---------- */
async function load(db) {
  const rows = (await db.prepare('SELECT k,id,owner,data FROM ctl_recs').all()).results;
  const set = await db.prepare("SELECT json FROM ctl_kv WHERE name='__set'").first();
  const S = set ? JSON.parse(set.json) : {};
  const clients = {}, docs = [];
  for (const r of rows) { const d = JSON.parse(r.data); if (r.k === 'clients') clients[r.id] = d; else if (r.k === 'docs') docs.push(d); }
  return { clients, docs, tva: S.tva ?? 18 };
}
const mode = (d, C) => d.mode || (C[d.clientId] || {}).type || 'entreprise';
function tot(d, C, tva) {
  const h = (d.lignes || []).reduce((a, l) => a + num(l.q) * num(l.pu), 0) + num(d.pf) + num(d.mo) + num(d.pfm) + num(d.mom) + num(d.pfp) + num(d.mop);
  if (mode(d, C) === 'particulier') return { h, t: 0, ttc: h };
  const t = Math.round(h * num(tva) / 100); return { h, t, ttc: h + t };
}
const paid = d => (d.paiements || []).reduce((a, p) => a + num(p.m), 0);
const fmt = n => Math.round(n).toLocaleString('fr-FR').replace(/[  ]/g, ' ');

export async function refreshKpi(db) {
  const { clients, docs, tva } = await load(db), today = new Date().toISOString().slice(0, 10), mois = today.slice(0, 7);
  const fa = docs.filter(d => d.type === 'facture' && d.statut !== 'annule');
  const facture = fa.reduce((a, d) => a + tot(d, clients, tva).ttc, 0);
  const impaye = fa.reduce((a, d) => a + tot(d, clients, tva).ttc - paid(d), 0);
  const retard = fa.filter(d => d.statut === 'emise' && d.limite < today).length;
  const attente = docs.filter(d => d.type === 'devis' && ['brouillon', 'envoye'].includes(d.statut)).length;
  const encaisse = docs.filter(d => d.type === 'facture').reduce((a, d) => a + (d.paiements || []).filter(p => String(p.date).startsWith(mois)).reduce((x, p) => x + num(p.m), 0), 0);
  const kpi = [
    { l: 'Facturé (FCFA)', v: fmt(facture) }, { l: 'Impayé (FCFA)', v: fmt(impaye) },
    { l: 'Encaissé ce mois (FCFA)', v: fmt(encaisse) }, { l: 'Factures en retard', v: String(retard) },
    { l: 'Devis en attente', v: String(attente) }, { l: 'Clients', v: String(Object.keys(clients).length) },
  ];
  await db.prepare('UPDATE companies SET kpi=?1 WHERE id=?2').bind(JSON.stringify(kpi), APP_CO).run();
}

/* ---------- sauvegardes ---------- */
async function dump(db) {
  return {
    v: 1, ts: new Date().toISOString(),
    recs: (await db.prepare('SELECT k,id,owner,data FROM ctl_recs').all()).results,
    kv: (await db.prepare('SELECT name,rev,json FROM ctl_kv').all()).results,
  };
}
async function snapshot(db) {
  const day = new Date().toISOString().slice(0, 10);
  if (await db.prepare('SELECT 1 x FROM ctl_backup WHERE day=?1').bind(day).first()) return;
  const z = await gz(JSON.stringify(await dump(db)));
  await db.batch([
    db.prepare('INSERT OR IGNORE INTO ctl_backup(day,ts,z) VALUES(?1,?2,?3)').bind(day, new Date().toISOString(), z),
    db.prepare('DELETE FROM ctl_backup WHERE day NOT IN (SELECT day FROM ctl_backup ORDER BY day DESC LIMIT 14)'),
  ]);
}
async function restore(db, o) {
  if (!o || !Array.isArray(o.recs) || !Array.isArray(o.kv)) throw new Error('Sauvegarde invalide');
  const old = {}; for (const r of (await db.prepare('SELECT name,rev FROM ctl_kv').all()).results) old[r.name] = r.rev;
  await snapshot(db).catch(() => 0);
  await db.batch([db.prepare('DELETE FROM ctl_recs'), db.prepare('DELETE FROM ctl_kv')]);
  const st = [];
  for (const r of o.recs) if (['docs', 'clients'].includes(r.k)) st.push(db.prepare('INSERT OR REPLACE INTO ctl_recs(k,id,owner,data) VALUES(?1,?2,?3,?4)').bind(r.k, String(r.id), String(r.owner || 'admin'), String(r.data)));
  for (const r of o.kv) {
    // Les compteurs ne reculent jamais ; les révisions avancent pour que chaque appareil récupère les données restaurées.
    const rev = r.name.startsWith('seq') ? Math.max(num(r.rev), old[r.name] || 0) : Math.max(num(r.rev), old[r.name] || 0) + 1;
    st.push(db.prepare('INSERT OR REPLACE INTO ctl_kv(name,rev,json) VALUES(?1,?2,?3)').bind(r.name, rev, r.json ?? ''));
  }
  for (const [n, rev] of Object.entries(old)) if (n.startsWith('seq') && !o.kv.some(r => r.name === n)) st.push(db.prepare('INSERT OR REPLACE INTO ctl_kv(name,rev,json) VALUES(?1,?2,?3)').bind(n, rev, ''));
  for (let i = 0; i < st.length; i += 40) await db.batch(st.slice(i, i + 40));
  await refreshKpi(db);
}

/* ---------- exports CSV (Excel) ---------- */
const csv = rows => '﻿' + rows.map(r => r.map(v => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(';')).join('\r\n');
async function exportCsv(db, what) {
  const { clients, docs, tva } = await load(db), cn = d => (clients[d.clientId] || {}).nom || '';
  let rows;
  if (what === 'documents') {
    rows = [['Type', 'Numéro', 'Date', 'Échéance / validité', 'Client', 'Véhicule', 'Immatriculation', 'Statut', 'Total HT', 'TVA', 'Total TTC', 'Déjà payé', 'Reste à payer']];
    docs.sort((a, b) => String(a.date).localeCompare(String(b.date))).forEach(d => { const t = tot(d, clients, tva); rows.push([d.type, d.numero, d.date, d.limite, cn(d), d.vehicule, d.imm, d.statut, t.h, t.t, t.ttc, paid(d), d.type === 'facture' && d.statut !== 'annule' ? t.ttc - paid(d) : '']); });
  } else if (what === 'clients') {
    rows = [['Nom', 'Type', 'Téléphone', 'E-mail', 'Adresse', 'NINEA']];
    Object.values(clients).forEach(c => rows.push([c.nom, c.type || 'entreprise', c.tel, c.mail, c.adr, c.ninea]));
  } else if (what === 'paiements') {
    rows = [['Date', 'Facture', 'Client', 'Mode', 'Montant (FCFA)', 'Référence', 'Encaissé par']];
    docs.filter(d => d.type === 'facture').forEach(d => (d.paiements || []).forEach(p => rows.push([p.date, d.numero, cn(d), p.mode, p.m, p.ref || '', p.by])));
    rows = [rows[0], ...rows.slice(1).sort((a, b) => String(a[0]).localeCompare(String(b[0])))];
  } else return null;
  return new Response(csv(rows), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${what}-seny-mbow-${new Date().toISOString().slice(0, 10)}.csv"` } });
}

/* ---------- routes d'administration (sauvegardes, exports) ---------- */
export async function adminRoutes({ db, p, m, b, lg, A }) {
  await init(db);
  if (p[0] === 'backups' && m === 'GET' && !p[1])
    return J((await db.prepare('SELECT day,ts,length(z) size FROM ctl_backup ORDER BY day DESC').all()).results);
  if (p[0] === 'backups' && m === 'GET' && p[1]) {
    const r = await db.prepare('SELECT z FROM ctl_backup WHERE day=?1').bind(p[1]).first();
    if (!r) return J({ error: 'Sauvegarde introuvable' }, 404);
    return new Response(await ungz(r.z), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="sauvegarde-seny-mbow-${p[1]}.json"` } });
  }
  if (p[0] === 'backup-now' && m === 'GET') {
    const d = new Date().toISOString().slice(0, 10);
    return new Response(JSON.stringify(await dump(db)), { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="sauvegarde-seny-mbow-${d}.json"` } });
  }
  if (p[0] === 'restore' && m === 'POST') {
    let o = b.data;
    if (b.day) { const r = await db.prepare('SELECT z FROM ctl_backup WHERE day=?1').bind(String(b.day)).first(); if (!r) return J({ error: 'Sauvegarde introuvable' }, 404); o = JSON.parse(await ungz(r.z)); }
    try { await restore(db, o); } catch (e) { return J({ error: e.message === 'Sauvegarde invalide' ? 'Fichier de sauvegarde invalide' : 'Restauration impossible' }, 400); }
    await lg(A.email, 'a restauré une sauvegarde' + (b.day ? ' du ' + b.day : ' depuis un fichier'));
    return J({ ok: 1 });
  }
  if (p[0] === 'export' && m === 'GET') {
    const r = await exportCsv(db, p[1]); if (r) return r;
    return J({ error: 'Export inconnu' }, 404);
  }
  return null;
}

/* ---------- API du module (compatible avec la synchronisation de l'application) ---------- */
export async function ctl({ db, A, adm, lvl, url, m, b }) {
  await init(db);
  const a = url.searchParams.get('a'), q = (s, ...x) => db.prepare(s).bind(...x);
  if (!adm && !['edit', 'read'].includes(lvl)) return J({ error: 'Accès refusé' }, 403);
  const wr = adm || lvl === 'edit';
  const kv = n => q('SELECT rev,json FROM ctl_kv WHERE name=?1', n).first();
  const kset = (n, rev, j) => q('INSERT INTO ctl_kv(name,rev,json) VALUES(?1,?2,?3) ON CONFLICT(name) DO UPDATE SET rev=?2,json=?3', n, rev, j);

  if (a === 'ping') return J({ fn: 1, v: 'plateforme', appKey: 1, store: 'strong', cfg: 1, seqInit: !!(await kv('seqinit')), keyOk: 1, authOk: 1, admin: adm });
  if (a === 'cfg') return J({ cfg: null, st: 'ok' });

  if (a === 'log' && m === 'POST') {
    if (!wr && !adm) return J({ ok: 1 });
    const st = (Array.isArray(b.events) ? b.events : []).slice(0, 50).map(e => q('INSERT OR IGNORE INTO ctl_log(id,t,u,n,a,d,m,dev) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)',
      String(e.id || '').slice(0, 40), String(e.t || new Date().toISOString()).slice(0, 30), String(e.u || ''), String(e.n || '').slice(0, 60), String(e.a || '').slice(0, 20), String(e.d || '').slice(0, 300), num(e.m), String(e.dev || '').slice(0, 20)));
    if (st.length) await db.batch(st);
    return J({ ok: 1 });
  }
  if (a === 'log') {
    if (!adm) return J({ error: 'Réservé aux administrateurs' }, 403);
    const days = Math.min(Math.max(num(url.searchParams.get('days')) || 7, 1), 366), since = new Date(Date.now() - days * 864e5).toISOString();
    const r = await q('SELECT id,t,u,n,a,d,m,dev FROM ctl_log WHERE t>=?1 ORDER BY t DESC LIMIT 1500', since).all();
    return J({ events: r.results });
  }

  if (a === 'pull') {
    let revs = {}; try { revs = JSON.parse(url.searchParams.get('revs') || '{}'); } catch { }
    const blobs = {};
    let cut = ''; if (!adm) { const pp = await getPerms(db, A.id), j = num(pp && pp.jours); if (j > 0) cut = new Date(Date.now() - j * 864e5).toISOString().slice(0, 10); }
    for (const o of (await db.prepare("SELECT name,rev FROM ctl_kv WHERE name LIKE 'own:%'").all()).results) {
      const owner = o.name.slice(4); if (o.rev <= num(revs[owner])) continue;
      const bl = { rev: o.rev, docs: {}, clients: {} };
      for (const r of (await q('SELECT k,id,data FROM ctl_recs WHERE owner=?1', owner).all()).results) {
        const dd = JSON.parse(r.data);
        if (cut && r.k === 'docs' && String(dd.date || '') < cut) continue;
        bl[r.k][r.id] = dd;
      }
      blobs[owner] = bl;
    }
    const s = await kv('__set'); if (s && s.rev > num(revs.__set)) blobs.__set = { rev: s.rev, data: JSON.parse(s.json) };
    if (adm) { const x = await kv('__adm'); if (x && x.rev > num(revs.__adm)) blobs.__adm = { rev: x.rev, ...JSON.parse(x.json) }; }
    return J({ blobs });
  }

  if (a === 'push' && m === 'POST') {
    if (!wr) return J({ error: 'Vous avez un accès en lecture seule' }, 403);
    const recs = (Array.isArray(b.recs) ? b.recs : []).filter(r => ['docs', 'clients'].includes(r.k) && r.id != null && r.data && typeof r.data === 'object').slice(0, 60);
    const had = recs.length ? await db.batch(recs.map(r => q('SELECT owner FROM ctl_recs WHERE k=?1 AND id=?2', r.k, String(r.id)))) : [];
    const st = [], owners = new Set();
    recs.forEach((r, i) => {
      const prev = had[i].results[0]?.owner, o = prev || String(r.o || 'u' + A.id).replace(/[^\w-]/g, '').slice(0, 40) || 'u' + A.id;
      owners.add(o);
      st.push(q('INSERT INTO ctl_recs(k,id,owner,data) VALUES(?1,?2,?3,?4) ON CONFLICT(k,id) DO UPDATE SET data=?4', r.k, String(r.id), o, JSON.stringify(r.data)));
    });
    const out = { ok: 1 };
    if (b.set && adm && typeof b.set === 'object') { out.setRev = num((await kv('__set'))?.rev) + 1; st.push(kset('__set', out.setRev, JSON.stringify(b.set))); }
    if (b.adm && adm && typeof b.adm === 'object') { out.admRev = num((await kv('__adm'))?.rev) + 1; st.push(kset('__adm', out.admRev, JSON.stringify(b.adm))); }
    for (const o of owners) st.push(q("INSERT INTO ctl_kv(name,rev,json) VALUES(?1,1,'') ON CONFLICT(name) DO UPDATE SET rev=rev+1", 'own:' + o));
    for (let i = 0; i < st.length; i += 40) await db.batch(st.slice(i, i + 40));
    if (recs.length || out.setRev) { await refreshKpi(db).catch(() => 0); await snapshot(db).catch(() => 0); }
    return J(out);
  }

  if (a === 'seq' && m === 'POST') {
    if (!wr) return J({ error: 'Vous avez un accès en lecture seule' }, 403);
    if (b.init) {
      if (!adm) return J({ error: 'Réservé aux administrateurs' }, 403);
      const st = Object.entries(b.floors || {}).filter(([k]) => /^(devis|facture)\d{4}$/.test(k)).map(([k, v]) =>
        q("INSERT INTO ctl_kv(name,rev,json) VALUES(?1,?2,'') ON CONFLICT(name) DO UPDATE SET rev=MAX(rev,?2)", 'seq:' + k, Math.max(0, Math.floor(num(v)))));
      st.push(q("INSERT INTO ctl_kv(name,rev,json) VALUES('seqinit',1,'') ON CONFLICT(name) DO NOTHING"));
      await db.batch(st); return J({ ok: 1 });
    }
    if (!(await kv('seqinit'))) return J({ error: 'compteur non initialisé' }, 409);
    const k = String(b.type) + String(b.year);
    if (!/^(devis|facture)\d{4}$/.test(k)) return J({ error: 'Type invalide' }, 400);
    const n = Math.min(Math.max(Math.floor(num(b.n)) || 1, 1), 20);
    const r = await q("INSERT INTO ctl_kv(name,rev,json) VALUES(?1,?2,'') ON CONFLICT(name) DO UPDATE SET rev=rev+?2 RETURNING rev", 'seq:' + k, n).first(); // atomique : jamais de doublon
    return J({ from: r.rev - n + 1, to: r.rev });
  }
  return J({ error: 'Introuvable' }, 404);
}

/* ---------- droits détaillés par utilisateur (Devis & Factures) ---------- */
const PK = ['creer', 'modifier', 'facturer', 'encaisser', 'envoyer', 'annuler', 'importer'];
const clean = o => ({ ...Object.fromEntries(PK.map(k => [k, o && o[k] ? 1 : 0])), jours: [30, 90, 365].includes(num(o && o.jours)) ? num(o.jours) : 0 });
export async function getPerms(db, id) {
  await init(db); const r = await db.prepare('SELECT json FROM ctl_kv WHERE name=?1').bind('perms:' + id).first();
  return r ? JSON.parse(r.json) : null;
}
export async function allPerms(db) {
  await init(db); const o = {};
  for (const r of (await db.prepare("SELECT name,json FROM ctl_kv WHERE name LIKE 'perms:%'").all()).results) o[r.name.slice(6)] = JSON.parse(r.json);
  return o;
}
export async function setPerms(db, id, perms) {
  await init(db);
  if (perms && typeof perms === 'object') await db.prepare("INSERT INTO ctl_kv(name,rev,json) VALUES(?1,1,?2) ON CONFLICT(name) DO UPDATE SET json=?2").bind('perms:' + id, JSON.stringify(clean(perms))).run();
}
export async function delPerms(db, id) { await init(db); await db.prepare('DELETE FROM ctl_kv WHERE name=?1').bind('perms:' + id).run(); }
