'use strict';
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..'),changes=[];
function edit(file,fn){
 const target=path.join(root,file),raw=fs.readFileSync(target,'utf8');
 const out=fn(raw.replace(/\r\n/g,'\n'));
 changes.push([target,raw.includes('\r\n')?out.replace(/\n/g,'\r\n'):out]);
}
function once(s,a,b){
 if(s.includes(b))return s;
 if(s.split(a).length!==2)throw Error('Missing or ambiguous update anchor: '+a.slice(0,80));
 return s.replace(a,b);
}
try{
 edit('cloudflare-beta.js',s=>{
  s=once(s,'const vars=[',String.raw`// Reserve beta.<registered-domain> for hosted beta; exact configured host is still checked.
const NAMED_HOST=/^beta\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const namedHost=host=>typeof host==='string'&&host.length<=253&&NAMED_HOST.test(host)&&!host.endsWith('.trycloudflare.com');
const vars=[`);
  s=once(s,'!HOST.test(host)||','!(HOST.test(host)||namedHost(host))||');
  s=once(s," if(req.headers['x-forwarded-host']",String.raw` // For named tunnels, cloudflared MUST validate the Access JWT (team + AUD)
 // on the exact ingress rule. This header-shape guard is not JWT validation;
 // it rejects missing/malformed assertions if the connector is misconfigured.
 if(namedHost(config.host)&&
    (typeof req.headers['cf-access-jwt-assertion']!=='string'||
    req.headers['cf-access-jwt-assertion'].length>16384||
    !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(req.headers['cf-access-jwt-assertion'])))return null;
 if(req.headers['x-forwarded-host']`);
  s=once(s,"'cookie','content-type'","'cookie','cf-access-jwt-assertion','content-type'");
  s=once(s,"  if(req.url!=='/beta'){","  const pathname=req.url.split('?')[0];\n  if(req.method==='GET'&&pathname==='/beta'&&req.url!=='/beta')return redirect('/beta');\n  if(req.url!=='/beta'){");
  s=once(s,"(req.url==='/'||req.url==='/index.html')","(pathname==='/'||pathname==='/index.html')");
  return s;
 });
 edit('public/js/app.js',s=>once(s,String.raw`function betaRelayMode(){return typeof globalThis.location?.hostname==='string'&&/^[a-z0-9-]+\.trycloudflare\.com$/.test(globalThis.location.hostname)}`,String.raw`function betaRelayMode(){return typeof globalThis.location?.hostname==='string'&&(/^[a-z0-9-]+\.trycloudflare\.com$/.test(globalThis.location.hostname)||/^beta\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(globalThis.location.hostname))}`));
 edit('.github/workflows/nitefall-regression.yml',s=>once(s,'        run: node integration/cloudflare-beta-test.cjs','        run: |\n          node integration/cloudflare-beta-test.cjs\n          node integration/cloudflare-named-test.cjs'));
 for(const [file,out] of changes)if(fs.readFileSync(file,'utf8')!==out)fs.writeFileSync(file,out);
 console.log('Named Cloudflare beta integration applied. Connector-side Access validation is required; no frontpage layout changes.');
}catch(err){console.error('Named Cloudflare update not applied:',err.message);process.exitCode=1}
