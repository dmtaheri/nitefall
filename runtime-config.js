'use strict';
const path=require('node:path');
const os=require('node:os');
const profiles=Object.freeze({
    development:Object.freeze({name:'development',publicPort:3000,adminPort:3001,dbPort:5432,dataFolder:'Nitefall',cookie:'nitefall_session',adminCookie:'nitefall_admin',allowTunnel:true,allowOverride:true}),
    production:Object.freeze({name:'production',publicPort:3100,adminPort:3101,dbPort:55432,dataFolder:'Nitefall-Production',cookie:'nitefall_prod_session',adminCookie:'nitefall_prod_admin',allowTunnel:false,allowOverride:false})
});
const fail=()=>Object.assign(Error('Invalid Nitefall environment configuration'),{code:'configuration-error'});
function profileFor(env=process.env){
    const name=env.NITEFALL_ENV===undefined?'development':env.NITEFALL_ENV;
    if(!Object.hasOwn(profiles,name))throw fail();
    if(env.NODE_ENV==='production'&&name!=='production')throw fail();
    return profiles[name];
}
function runtimeDirectory(...parts){
    const base=process.env.LOCALAPPDATA||path.join(os.homedir(),'.local','share');
    return path.join(base,profileFor().dataFolder,...parts);
}
function readRuntimeConfig(env=process.env){
    const p=profileFor(env);
    require('./cloudflare-beta').betaConfig(env);
    const port=env.PGPORT===undefined?'5432':env.PGPORT;
    if(env.PGHOST!=='127.0.0.1'||env.PGDATABASE!=='nitefall'||env.PGUSER!=='nitefall_app'||
        port!==String(p.dbPort)||typeof env.PGPASSWORD!=='string'||!env.PGPASSWORD)throw fail();
    // The existing Windows watchdog is explicitly development only.
    if(p.name==='production'&&(env.NITEFALL_WATCHDOG_TOKEN||env.NODE_ENV!=='production'||
        typeof env.NITEFALL_ADMIN_PASSWORD!=='string'||env.NITEFALL_ADMIN_PASSWORD.length<16||env.NITEFALL_ADMIN_PASSWORD.length>128||
        typeof env.NITEFALL_ADMIN_DB_PASSWORD!=='string'||env.NITEFALL_ADMIN_DB_PASSWORD.length<16||
        env.PGPASSWORD.length<16||new Set([env.PGPASSWORD,env.NITEFALL_ADMIN_DB_PASSWORD,env.NITEFALL_ADMIN_PASSWORD]).size!==3))throw fail();
    const db=Object.freeze({host:'127.0.0.1',database:'nitefall',port:p.dbPort,user:'nitefall_app',password:env.PGPASSWORD,ssl:false,options:'-c timezone=UTC'});
    return Object.freeze({...p,db});
}
async function assertDatabaseIdentity(pool,profile,role='nitefall_app'){
    try{
        const {rows}=await pool.query("SELECT current_database() AS db,current_user AS role,inet_server_port() AS port,environment FROM nitefall.environment_identity WHERE singleton=true");
        const row=rows[0];
        if(rows.length!==1||row.db!=='nitefall'||row.role!==role||row.port!==profile.dbPort||row.environment!==profile.name)throw fail();
    }catch{throw Object.assign(Error('Database environment identity mismatch or missing'),{code:'configuration-error'})}
}
module.exports={profileFor,readRuntimeConfig,runtimeDirectory,assertDatabaseIdentity};
