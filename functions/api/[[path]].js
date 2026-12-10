// Cloudflare Pages Function: serves /api/*  (D1 binding: DB)
import{ctl,adminRoutes,APP_CO,getPerms,allPerms,setPerms,delPerms}from'../_ctl.js';
const J=(d,s=200,h={})=>new Response(JSON.stringify(d),{status:s,headers:{'content-type':'application/json',...h}});
const hex=b=>[...new Uint8Array(b)].map(x=>x.toString(16).padStart(2,'0')).join('');
const rnd=n=>hex(crypto.getRandomValues(new Uint8Array(n)));
async function hash(pw,salt){const k=await crypto.subtle.importKey('raw',new TextEncoder().encode(pw),'PBKDF2',false,['deriveBits']);
 return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new TextEncoder().encode(salt),iterations:100000},k,256))}
export async function onRequest({request,env}){
 const db=env.DB,q=(s,...a)=>db.prepare(s).bind(...a),m=request.method,
  p=new URL(request.url).pathname.replace(/^\/api\/?/,'').split('/').filter(Boolean),
  b=m==='GET'?{}:await request.json().catch(()=>({})),
  lg=(w,t)=>q('INSERT INTO log(ts,who,what) VALUES(?1,?2,?3)',new Date().toISOString(),w,t).run(),
  okE=e=>/^\S+@\S+\.\S+$/.test(e||''),okP=s=>(s||'').length>=8,
  url=u=>/^https?:\/\//.test(u||'')?String(u):'',
  mk=async(e,n,pw,r)=>{const s=rnd(16);await q('INSERT INTO users(email,name,hash,salt,role) VALUES(?1,?2,?3,?4,?5)',e.toLowerCase(),n.trim(),await hash(pw,s),s,r).run()},
  setAcc=async(id,l)=>{await q('DELETE FROM access WHERE user_id=?1',id).run();for(const a of l||[])if(['read','edit'].includes(a.level))await q('INSERT INTO access VALUES(?1,?2,?3)',id,+a.company_id,a.level).run()};
 try{
  const n=(await q('SELECT COUNT(*) c FROM users').first()).c;
  if(p[0]==='setup')return J({open:!n});
  if(p[0]==='signup'&&m==='POST'){
   if(n)return J({error:'Les inscriptions sont fermées. Demandez un compte à votre administrateur.'},403);
   if(!okE(b.email)||!b.name||!okP(b.password))return J({error:'Vérifiez vos informations (mot de passe : 8 caractères minimum)'},400);
   await mk(b.email,b.name,b.password,'admin');await lg(b.email,'a créé le compte administrateur');return J({ok:1})}
  if(p[0]==='login'&&m==='POST'){const em=(b.email||'').toLowerCase().slice(0,120);
   await db.prepare('CREATE TABLE IF NOT EXISTS attempts(k TEXT,ts INTEGER)').run();
   const nf=(await q('SELECT COUNT(*) c FROM attempts WHERE k=?1 AND ts>?2',em,Date.now()-6e5).first()).c;
   if(nf>=5)return J({error:'Trop de tentatives. Réessayez dans 10 minutes.'},429);
   const r=await q('SELECT * FROM users WHERE email=?1',em).first();
   if(!r||await hash(b.password||'',r.salt)!==r.hash){await q('INSERT INTO attempts VALUES(?1,?2)',em,Date.now()).run();await q('DELETE FROM attempts WHERE ts<?1',Date.now()-864e5).run();return J({error:'E-mail ou mot de passe incorrect'},401)}
   await q('DELETE FROM attempts WHERE k=?1',em).run();
   if(!r.active)return J({error:'Ce compte est désactivé. Contactez votre administrateur.'},403);
   const t=rnd(32);await q('INSERT INTO sessions VALUES(?1,?2,?3)',t,r.id,Date.now()+2592e6).run();await lg(r.email,'s\'est connecté');
   return J({ok:1},200,{'set-cookie':`sid=${t}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=2592000`})}
  const tk=/sid=([a-f0-9]+)/.exec(request.headers.get('cookie')||'')?.[1];
  if(p[0]==='logout'){if(tk)await q('DELETE FROM sessions WHERE token=?1',tk).run();return J({ok:1},200,{'set-cookie':'sid=; Max-Age=0; Path=/'})}
  const A=tk&&await q('SELECT u.id,u.email,u.name,u.role FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=?1 AND s.exp>?2 AND u.active=1',tk,Date.now()).first();
  if(!A)return J({error:'Veuillez vous connecter'},401);
  const adm=A.role==='admin';
  await q("UPDATE companies SET name='ESMB AUTOMOBILE' WHERE id=1 AND name='Entreprise Seny Mbow'").run();
  await q("INSERT OR IGNORE INTO companies(id,name,activity,kpi) VALUES(1,'ESMB AUTOMOBILE','Garage auto','[]')").run();
  const appLvl=async()=>{if(adm)return'edit';const r=await q('SELECT level FROM access WHERE user_id=?1 AND company_id=?2',A.id,APP_CO).first();if(r)return r.level;return((await q('SELECT 1 x FROM access WHERE user_id=?1',A.id).first())||await getPerms(db,A.id))?null:'edit'};
  if(p[0]==='ctl'){const lvl=await appLvl();return await ctl({db,A,adm,lvl,url:new URL(request.url),m,b})}
  if(p[0]==='me'){const r=await(adm?q("SELECT *,'edit' level FROM companies"):q('SELECT c.*,a.level FROM companies c JOIN access a ON a.company_id=c.id WHERE a.user_id=?1',A.id)).all();
   const pf=adm?null:await getPerms(db,A.id);let cs=r.results;
   const app=await appLvl();
   return J({user:A,perms:pf,app,companies:cs.map(c=>({...c,kpi:JSON.parse(c.kpi)}))})}
  if(p[0]==='password'&&m==='POST'){if(!adm)return J({error:'Le mot de passe est géré par l\'administrateur'},403);const r=await q('SELECT * FROM users WHERE id=?1',A.id).first();
   if(await hash(b.current||'',r.salt)!==r.hash)return J({error:'Le mot de passe actuel est incorrect'},400);
   if(!okP(b.next))return J({error:'Nouveau mot de passe : 8 caractères minimum'},400);
   const s=rnd(16);await q('UPDATE users SET hash=?1,salt=?2 WHERE id=?3',await hash(b.next,s),s,A.id).run();await lg(A.email,'a changé son mot de passe');return J({ok:1})}
  if(p[0]==='companies'&&m==='PUT'){const id=+p[1],l=adm?'edit':(await q('SELECT level FROM access WHERE user_id=?1 AND company_id=?2',A.id,id).first())?.level;
   if(l!=='edit')return J({error:'Vous avez un accès en lecture seule à cette entreprise'},403);
   await q('UPDATE companies SET activity=?1,kpi=?2 WHERE id=?3',String(b.activity||''),JSON.stringify((b.kpi||[]).slice(0,12)),id).run();
   if(adm&&b.name)await q('UPDATE companies SET name=?1,url=?2 WHERE id=?3',b.name,url(b.url),id).run();
   await lg(A.email,'a modifié l\'entreprise n°'+id);return J({ok:1})}
  if(!adm)return J({error:'Réservé aux administrateurs'},403);
  {const r=await adminRoutes({db,p,m,b,lg,A});if(r)return r}
  if(p[0]==='companies'&&m==='POST'){if(!b.name)return J({error:'Le nom de l\'entreprise est obligatoire'},400);
   await q('INSERT INTO companies(name,activity,url) VALUES(?1,?2,?3)',b.name,b.activity||'',url(b.url)).run();await lg(A.email,'a créé l\'entreprise '+b.name);return J({ok:1})}
  if(p[0]==='companies'&&m==='DELETE'){const id=+p[1];if(id===APP_CO)return J({error:'Cette entreprise ne peut pas être supprimée'},400);await q('DELETE FROM access WHERE company_id=?1',id).run();await q('DELETE FROM companies WHERE id=?1',id).run();await lg(A.email,'a supprimé l\'entreprise n°'+id);return J({ok:1})}
  if(p[0]==='users'&&p[2]==='reset'&&m==='POST'){const id=+p[1],np=Array.from(crypto.getRandomValues(new Uint8Array(10)),x=>'abcdefghjkmnpqrstuvwxyz23456789'[x%31]).join(''),sl=rnd(16);
   await q('UPDATE users SET hash=?1,salt=?2 WHERE id=?3',await hash(np,sl),sl,id).run();await q('DELETE FROM sessions WHERE user_id=?1',id).run();await lg(A.email,'a réinitialisé le mot de passe de l\'utilisateur n°'+id);return J({password:np})}
  if(p[0]==='users'&&p[2]==='logout'&&m==='POST'){await q('DELETE FROM sessions WHERE user_id=?1',+p[1]).run();await lg(A.email,'a déconnecté l\'utilisateur n°'+p[1]);return J({ok:1})}
  if(p[0]==='users'&&m==='GET'){const us=(await q('SELECT id,email,name,role,active FROM users ORDER BY id').all()).results,ac=(await q('SELECT * FROM access').all()).results;
   const pr=await allPerms(db);return J(us.map(x=>({...x,perms:pr[x.id]||null,access:ac.filter(a=>a.user_id===x.id)})))}
  if(p[0]==='users'&&m==='POST'){if(!okE(b.email)||!b.name||!okP(b.password))return J({error:'Un nom, un e-mail valide et un mot de passe de 8 caractères minimum sont requis'},400);
   await mk(b.email,b.name,b.password,b.role==='admin'?'admin':'member');const u=await q('SELECT id FROM users WHERE email=?1',b.email.toLowerCase()).first();
   await setAcc(u.id,b.access);await setPerms(db,u.id,b.perms);await lg(A.email,'a créé l\'utilisateur '+b.email);return J({ok:1})}
  if(p[0]==='users'&&m==='PATCH'){const id=+p[1];
   if(id!==A.id){if(['admin','member'].includes(b.role))await q('UPDATE users SET role=?1 WHERE id=?2',b.role,id).run();
    if(b.active!==undefined){await q('UPDATE users SET active=?1 WHERE id=?2',b.active?1:0,id).run();if(!b.active)await q('DELETE FROM sessions WHERE user_id=?1',id).run()}}
   if(okP(b.password)){const s=rnd(16);await q('UPDATE users SET hash=?1,salt=?2 WHERE id=?3',await hash(b.password,s),s,id).run();await q('DELETE FROM sessions WHERE user_id=?1',id).run()}
   if(Array.isArray(b.access))await setAcc(id,b.access);
   if(b.perms)await setPerms(db,id,b.perms);
   await lg(A.email,'a modifié l\'utilisateur n°'+id);return J({ok:1})}
  if(p[0]==='users'&&m==='DELETE'){const id=+p[1];if(id===A.id)return J({error:'Vous ne pouvez pas supprimer votre propre compte'},400);
   await q('DELETE FROM sessions WHERE user_id=?1',id).run();await q('DELETE FROM access WHERE user_id=?1',id).run();await q('DELETE FROM users WHERE id=?1',id).run();await delPerms(db,id);
   await lg(A.email,'a supprimé l\'utilisateur n°'+id);return J({ok:1})}
  if(p[0]==='log')return J((await q('SELECT ts,who,what FROM log ORDER BY id DESC LIMIT 100').all()).results);
  return J({error:'Introuvable'},404)
 }catch(e){const u=/UNIQUE/.test(e.message);return J({error:u?'Cet e-mail est déjà enregistré':'Erreur du serveur'},u?409:500)}}
