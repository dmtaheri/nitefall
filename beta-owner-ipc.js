'use strict';

// Managed beta children may initialize only after the parent records their PID.
function waitForBetaOwner(channel,type,timeout=10000){
    return new Promise((resolve,reject)=>{
        if(!channel.connected){reject(Error('beta-owner-disconnected'));return;}
        const timer=setTimeout(()=>finish(false),timeout);
        const receive=msg=>{if(msg?.type===type)finish(true);};
        const disconnected=()=>finish(false);
        function finish(ok){
            clearTimeout(timer);
            channel.off('message',receive);
            channel.off('disconnect',disconnected);
            if(ok)resolve();
            else reject(Error('beta-owner-not-confirmed'));
        }
        channel.on('message',receive);
        channel.once('disconnect',disconnected);
    });
}

module.exports={waitForBetaOwner};
