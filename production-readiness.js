'use strict';

async function databaseReady(pool,bans){
    try {
        await pool.query('SELECT 1');
        return bans.isReady();
    } catch {
        return false;
    }
}

function publicHealth(limits,checkDatabase,environment,connectedClients){
    return async (req,res)=>{
        res.set('Cache-Control','no-store');
        const budget=limits.take('health');
        if(!budget.allowed){
            res.set('Retry-After',String(Math.ceil(budget.retryAfterMs/1000)));
            return res.status(429).json({error:'try-again-later'});
        }
        const online=await checkDatabase();
        return res.status(online?200:503).json({
            service:'Nitefall',environment,status:online?'online':'degraded',
            database:online?'online':'unavailable',connectedClients:connectedClients(),
            timestamp:new Date().toISOString()
        });
    };
}

// Only the release controller can send messages on the inherited IPC channel.
// Keep a single DB check running even if a controller deadline expires first.
function installProductionReadiness(channel,applicationReady,checkDatabase,profile='production'){
    let checking=false;
    channel.on('message',async msg=>{
        if(msg?.type!==profile+'-readiness' || !Number.isSafeInteger(msg.id) || checking)return;
        checking=true;
        let ready=false;
        try {
            ready=applicationReady()&&await checkDatabase()&&applicationReady();
        } catch {
            ready=false;
        } finally {
            checking=false;
            if(channel.connected)channel.send({type:profile+'-readiness-result',id:msg.id,ready},()=>{});
        }
    });
}

module.exports={databaseReady,publicHealth,installProductionReadiness};
