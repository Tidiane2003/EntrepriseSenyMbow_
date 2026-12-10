CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY AUTOINCREMENT,email TEXT UNIQUE NOT NULL,name TEXT NOT NULL,hash TEXT NOT NULL,salt TEXT NOT NULL,role TEXT NOT NULL DEFAULT 'member',active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS companies(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT NOT NULL,activity TEXT DEFAULT '',url TEXT DEFAULT '',kpi TEXT DEFAULT '[]');
CREATE TABLE IF NOT EXISTS access(user_id INTEGER,company_id INTEGER,level TEXT NOT NULL,PRIMARY KEY(user_id,company_id));
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY,user_id INTEGER,exp INTEGER);
CREATE TABLE IF NOT EXISTS log(id INTEGER PRIMARY KEY AUTOINCREMENT,ts TEXT,who TEXT,what TEXT);
INSERT OR IGNORE INTO companies(id,name,activity,kpi) VALUES(1,'Entreprise Seny Mbow','Garage auto','[{"l":"Facturé (FCFA)","v":"0"},{"l":"Impayé (FCFA)","v":"0"},{"l":"Devis en attente","v":"0"}]');

-- Module Devis & Factures (créées aussi automatiquement au premier usage)
CREATE TABLE IF NOT EXISTS ctl_recs(k TEXT,id TEXT,owner TEXT,data TEXT,PRIMARY KEY(k,id));
CREATE INDEX IF NOT EXISTS ctl_recs_owner ON ctl_recs(owner);
CREATE TABLE IF NOT EXISTS ctl_kv(name TEXT PRIMARY KEY,rev INTEGER DEFAULT 0,json TEXT);
CREATE TABLE IF NOT EXISTS ctl_log(id TEXT PRIMARY KEY,t TEXT,u TEXT,n TEXT,a TEXT,d TEXT,m REAL,dev TEXT);
CREATE INDEX IF NOT EXISTS ctl_log_t ON ctl_log(t);
CREATE TABLE IF NOT EXISTS ctl_backup(day TEXT PRIMARY KEY,ts TEXT,z TEXT);
CREATE TABLE IF NOT EXISTS attempts(k TEXT,ts INTEGER);
