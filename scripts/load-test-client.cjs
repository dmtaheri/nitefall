'use strict';
// Small text-only Engine.IO v4 / Socket.IO protocol client; not a general
// WebSocket traffic generator. The destination is a freshly allocated local
// test port supplied over IPC by our own child server.
const {performance}=require('node:perf_hooks');
class TestClient {
 constructor({port,key,id,WebSocketClass=globalThis.WebSocket,onEvent=()=>{}}){
  if(!Number.isInteger(port)||port<1024||[3000,3001].includes(port)||!/^[a-f0-9]{64}$/.test(key))throw Error('Invalid test target');
  this.url='ws://127.0.0.1:'+port+'/socket.io/?EIO=4&transport=websocket';this.key=key;this.id=id;this.WS=WebSocketClass;this.onEvent=onEvent;
  this.seq=0;this.requestId=0;this.matchId=null;this.joinAt=null;this.connected=false;this.pending=new Map();this.ws=null;
 }
 connect(){
  return new Promise(resolve=>{
   let finished=false;const start=performance.now();
   const done=ok=>{if(finished)return;finished=true;clearTimeout(timer);resolve({ok,ms:performance.now()-start})};
   const timer=setTimeout(()=>{this.close();done(false)},5000);
   try{const ws=this.ws=new this.WS(this.url);
    ws.addEventListener('message',ev=>{if(this.ws!==ws)return;try{
     const msg=ev.data;if(typeof msg!=='string')return;
     if(msg[0]==='0'){ws.send('40'+JSON.stringify({key:this.key,id:this.id}));return}
     if(msg==='2'){ws.send('3');return}
     if(msg.startsWith('40')){this.connected=true;done(true);return}
     if(msg.startsWith('44')||msg==='41'||msg==='1'){this.close();done(false);return}
     if(msg.startsWith('43')){const m=/^43(\d+)(\[.*\])$/.exec(msg);if(!m)return;const p=this.pending.get(Number(m[1]));if(p){const data=JSON.parse(m[2]);p.finish(data[0])}return}
     if(msg.startsWith('42')){const [event,data]=JSON.parse(msg.slice(2));if(event==='match:found')this.matchId=data.matchId;if(event==='match:ended'&&this.matchId===data.matchId)this.matchId=null;this.onEvent(event,data,this);return}
    }catch{this.close();done(false)}});
    ws.addEventListener('error',()=>done(false));
    ws.addEventListener('close',()=>{if(this.ws===ws){this.connected=false;this.matchId=null;this.finishPending()}done(false)});
   }catch{done(false)}
  })
 }
 emit(event,data){if(this.connected&&this.ws?.readyState===1)this.ws.send('42'+JSON.stringify([event,data]))}
 ack(event,data){
  if(!this.connected||this.ws?.readyState!==1)return Promise.resolve({status:'disconnected',ms:null});
  return new Promise(resolve=>{
   const id=++this.seq,start=performance.now();
   const finish=result=>{if(!this.pending.delete(id))return;clearTimeout(timer);resolve({status:result?.status||'invalid-ack',ms:performance.now()-start})};
   const timer=setTimeout(()=>finish({status:'timeout'}),2500);
   this.pending.set(id,{finish});try{this.ws.send('42'+id+JSON.stringify([event,data]))}catch{finish({status:'disconnected'})}
  })
 }
 finishPending(){for(const p of this.pending.values())p.finish({status:'disconnected'})}
 close(){this.connected=false;this.matchId=null;this.joinAt=null;this.finishPending();try{this.ws?.close()}catch{}}
}
module.exports={TestClient};
