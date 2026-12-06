const crypto=require('crypto');const db=require('./db');const S=process.env.SESSION_SECRET;const ids=JSON.parse(process.argv[2]);const out={};
(async()=>{await db.init();for(const [k,id] of Object.entries(ids)){await db.saveUser({id,username:'t'+id.slice(-4),globalName:null,avatar:null,inGuild:true,nick:null,roles:[],boundAt:new Date().toISOString(),lastLogin:new Date().toISOString()});
const b=Buffer.from(JSON.stringify({id,exp:Date.now()+36e5})).toString('base64url');out[k]=b+'.'+crypto.createHmac('sha256',S).update(b).digest('base64url')}
if(db.flush)await db.flush();require('fs').writeFileSync(process.argv[3],JSON.stringify(out));process.exit(0)})();
