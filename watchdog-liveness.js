'use strict';
const {timingSafeEqual}=require('node:crypto');
function createLiveness(token){
    // Only enabled for a supervisor-launched child. No DB work or private data.
    const enabled=typeof token==='string'&&/^[a-f0-9]{64}$/.test(token);
    return (req,res,next)=>{
        if(!enabled||req.method!=='GET'||req.url!=='/api/watchdog-liveness')return next();
        const supplied=req.headers['x-nitefall-watchdog'];
        if(req.socket.remoteAddress!=='127.0.0.1'||req.headers.host!=='127.0.0.1:3000'||
            typeof supplied!=='string'||!/^[a-f0-9]{64}$/.test(supplied)||
            !timingSafeEqual(Buffer.from(supplied),Buffer.from(token)))return next();
        res.setHeader('Cache-Control','no-store');return res.status(204).end();
    };
}
module.exports={createLiveness};
