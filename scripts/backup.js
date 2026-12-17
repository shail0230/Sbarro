require('dotenv').config();
const fs=require('node:fs');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const source=path.resolve(process.env.DB_PATH||path.join(__dirname,'..','data','campaign.sqlite'));
if(!fs.existsSync(source)){console.error('Campaign database not found: '+source);process.exit(1);}
const folder=path.resolve(process.env.BACKUP_DIR||path.join(path.dirname(source),'backups'));
fs.mkdirSync(folder,{recursive:true,mode:0o700});
if(process.platform!=='win32') fs.chmodSync(folder,0o700);
const stamp=new Date().toISOString().replace(/[:.]/g,'-');
const target=path.join(folder,'campaign-'+stamp+'.sqlite');
const db=new DatabaseSync(source,{readOnly:true});
try { fs.writeFileSync(target,db.serialize(),{flag:'wx',mode:0o600}); if(process.platform!=='win32') fs.chmodSync(target,0o600); console.log('Backup created: '+target); }
finally { db.close(); }
