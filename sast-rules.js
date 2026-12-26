'use strict';
// Small, explicit AST rule set. No source execution, no network and no general
// interprocedural data-flow claims. Direct raw-input checks plus review signals.
const RULES=Object.freeze({
 'dynamic-code':{level:'block',cwe:'CWE-95',label:'Dynamic JavaScript execution'},
 'shell-execution':{level:'block',cwe:'CWE-78',label:'Shell command execution'},
 'raw-command-input':{level:'block',cwe:'CWE-78',label:'Direct input to executable name'},
 'raw-sql-input':{level:'block',cwe:'CWE-89',label:'Direct input in SQL text'},
 'dynamic-sql':{level:'review',cwe:'CWE-89',label:'Computed SQL text'},
 'raw-html-input':{level:'block',cwe:'CWE-79',label:'Direct input in HTML sink'},
 'dynamic-html':{level:'review',cwe:'CWE-79',label:'Computed HTML sink'},
 'tls-verification-disabled':{level:'block',cwe:'CWE-295',label:'TLS verification disabled'},
 'raw-file-path':{level:'block',cwe:'CWE-22',label:'Direct input in filesystem path'},
 'raw-redirect':{level:'block',cwe:'CWE-601',label:'Direct input in redirect'},
 'prototype-write':{level:'block',cwe:'CWE-1321',label:'Explicit prototype mutation'},
 'weak-hash':{level:'review',cwe:'CWE-327',label:'Weak hash algorithm'},
 'weak-secret-randomness':{level:'review',cwe:'CWE-338',label:'Math.random for sensitive identifier'},
 'dynamic-module':{level:'review',cwe:'CWE-829',label:'Computed module path'},
 'cookie-http-only-disabled':{level:'review',cwe:'CWE-1004',label:'Cookie HttpOnly disabled'}
});
const prop=n=>n?.type==='MemberExpression'?(n.computed?n.property?.type==='Literal'?String(n.property.value):null:n.property?.name):null;
const key=n=>n?.type==='Property'?(n.computed?n.key?.type==='Literal'?String(n.key.value):null:n.key?.name??(n.key?.type==='Literal'?String(n.key.value):null)):null;
const unwrap=n=>n?.type==='ChainExpression'?n.expression:n;
const name=n=>n?.type==='Identifier'?n.name:null;
function chain(n){n=unwrap(n);if(!n)return [];if(n.type==='Identifier')return [n.name];if(n.type==='MemberExpression'){const p=prop(n),r=chain(n.object);return p&&r.length?[...r,p]:[]}return []}
const lit=n=>n?.type==='Literal'?n.value:undefined;
function staticText(n,depth=0){
 if(!n||depth>12)return false;
 if(n.type==='Literal')return typeof n.value==='string';
 if(n.type==='TemplateLiteral')return n.expressions.every(x=>staticText(x,depth+1));
 if(n.type==='BinaryExpression'&&n.operator==='+')return staticText(n.left,depth+1)&&staticText(n.right,depth+1);
 if(n.type==='ConditionalExpression')return staticText(n.consequent,depth+1)&&staticText(n.alternate,depth+1);
 return false;
}
function directSource(n){
 const a=chain(n);if(a.length<2)return false;
 if(['req','request'].includes(a[0])&&['body','query','params','headers','cookies','url','originalUrl'].includes(a[1]))return true;
 if(a[0]==='ctx'&&a[1]==='request'&&['body','query','params','headers','url'].includes(a[2]))return true;
 if(a[0]==='location'&&['href','hash','search','pathname'].includes(a[1]))return true;
 if(['window','document','globalThis'].includes(a[0])&&a[1]==='location'&&['href','hash','search','pathname'].includes(a[2]))return true;
 if(a[0]==='document'&&a[1]==='cookie')return true;
 return ['event','e','message'].includes(a[0])&&a[1]==='data';
}
function children(n){
 const out=[];for(const [k,v] of Object.entries(n||{})){if(['loc','start','end','range'].includes(k))continue;
  if(Array.isArray(v)){for(const x of v)if(x&&typeof x.type==='string')out.push(x)}
  else if(v&&typeof v.type==='string')out.push(v);
 }return out;
}
function walk(root,fn){
 const stack=[root];let count=0;while(stack.length){const n=stack.pop();if(++count>500000)throw Error('ast-limit');fn(n);const c=children(n);for(let i=c.length-1;i>=0;i--)stack.push(c[i])}
}
function loadParser(){
 const p=require('./tools/sast/node_modules/acorn');
 if(p.version!=='8.15.0')throw Error('parser-version');
 return p;
}
function analyzeSource(source,{parser=loadParser(),file=''}={}){
 let ast;const options={ecmaVersion:'latest',locations:true,allowHashBang:true};
 try{ast=parser.parse(source,{...options,sourceType:file.endsWith('.mjs')?'module':'script'})}
 catch{if(file.endsWith('.cjs')||file.endsWith('.mjs'))throw Error('parse-error');try{ast=parser.parse(source,{...options,sourceType:'module'})}catch{throw Error('parse-error')}}
 const findings=[],unique=new Set(),bindings=new Map(),writes=new Set(),imports=new Map();
 function add(rule,n){const line=n.loc?.start?.line||1,column=(n.loc?.start?.column||0)+1,identity=rule+':'+line+':'+column;if(!unique.has(identity)){unique.add(identity);findings.push({rule,line,column})}}
 function regBinding(id,init,constant){if(!id)return;if(bindings.has(id)){bindings.set(id,null);return}bindings.set(id,constant&&init?init:null)}
 function moduleName(n){
  n=unwrap(n);if(n?.type==='CallExpression'&&name(n.callee)==='require'&&typeof lit(n.arguments[0])==='string')return lit(n.arguments[0]).replace(/^node:/,'');
  return null;
 }
 // Only use unique const aliases for shallow data flow; exclude reassigned or
 // shadowed names (including parameters/catch bindings) rather than guess.
 function bindPattern(p){if(!p)return;if(p.type==='Identifier'){regBinding(p.name,null,false);return}if(p.type==='RestElement')return bindPattern(p.argument);if(p.type==='AssignmentPattern')return bindPattern(p.left);if(p.type==='ObjectPattern')for(const x of p.properties)bindPattern(x.type==='RestElement'?x.argument:x.value);if(p.type==='ArrayPattern')for(const x of p.elements)bindPattern(x)}
 walk(ast,n=>{
  if(n.type==='VariableDeclaration')for(const d of n.declarations){
   const mod=moduleName(d.init);
   if(d.id.type==='Identifier'){regBinding(d.id.name,d.init,n.kind==='const');if(mod)imports.set(d.id.name,{mod,member:null})}
   else{bindPattern(d.id);if(mod&&d.id.type==='ObjectPattern')for(const p of d.id.properties)if(p.type==='Property'&&name(p.value)&&key(p))imports.set(p.value.name,{mod,member:key(p)})}
  }
  if(n.type==='FunctionDeclaration'||n.type==='FunctionExpression'||n.type==='ArrowFunctionExpression'){if(n.id)bindPattern(n.id);for(const p of n.params)bindPattern(p)}
  if(n.type==='CatchClause')bindPattern(n.param);
  if(n.type==='AssignmentExpression'&&name(n.left))writes.add(name(n.left));if(n.type==='UpdateExpression'&&name(n.argument))writes.add(name(n.argument));
  if(n.type==='ImportDeclaration'){const mod=String(n.source.value).replace(/^node:/,'');for(const spec of n.specifiers){bindPattern(spec.local);imports.set(spec.local.name,{mod,member:spec.type==='ImportSpecifier'?spec.imported.name??spec.imported.value:null})}}
 });
 const known=(n,seen=new Set())=>{
  n=unwrap(n);if(!n||seen.size>12)return false;
  if(staticText(n))return true;
  if(n.type==='Identifier'&&bindings.get(n.name)&&!writes.has(n.name)&&!seen.has(n.name)){const s=new Set(seen);s.add(n.name);return known(bindings.get(n.name),s)}
  if(n.type==='BinaryExpression'&&n.operator==='+')return known(n.left,seen)&&known(n.right,seen);
  if(n.type==='TemplateLiteral')return n.expressions.every(x=>known(x,seen));
  if(n.type==='ConditionalExpression')return known(n.consequent,seen)&&known(n.alternate,seen);
  return false;
 };
 function raw(n,seen=new Set(),depth=0){
  n=unwrap(n);if(!n||depth>16)return false;if(directSource(n))return true;
  if(n.type==='Identifier'&&bindings.get(n.name)&&!writes.has(n.name)&&!seen.has(n.name)){const s=new Set(seen);s.add(n.name);return raw(bindings.get(n.name),s,depth+1)}
  if(n.type==='MemberExpression')return raw(n.object,seen,depth+1);
  if(n.type==='TemplateLiteral')return n.expressions.some(x=>raw(x,seen,depth+1));
  if(n.type==='BinaryExpression'||n.type==='LogicalExpression')return raw(n.left,seen,depth+1)||raw(n.right,seen,depth+1);
  if(n.type==='ConditionalExpression')return raw(n.consequent,seen,depth+1)||raw(n.alternate,seen,depth+1);
  if(n.type==='AwaitExpression')return raw(n.argument,seen,depth+1);
  if(n.type==='CallExpression'&&['String','decodeURI','decodeURIComponent','encodeURI','encodeURIComponent'].includes(name(n.callee)))return n.arguments.some(x=>raw(x,seen,depth+1));
  return false;
 }
 function called(n){
  n=unwrap(n);if(!n)return {};
  if(n.type==='Identifier'){const i=imports.get(n.name);return {member:i?.member||n.name,mod:i?.mod}}
  if(n.type==='MemberExpression'){const p=prop(n),o=unwrap(n.object),i=imports.get(name(o));return {member:p,mod:i?.mod||moduleName(o),root:name(o)}}
  return {};
 }
 function html(n,where){if(!n)return;if(raw(n))add('raw-html-input',where);else if(!known(n))add('dynamic-html',where)}
 function sql(n,where){
  if(!n)return;
  if(n.type==='ObjectExpression'){const p=n.properties.find(x=>key(x)==='text');if(!p)return;n=p.value}
  // Non-SQL permission queries use object literals with no text field.
  if(raw(n))add('raw-sql-input',where);else if(!known(n))add('dynamic-sql',where);
 }
 walk(ast,n=>{
  if(n.type==='CallExpression'||n.type==='NewExpression'){
   const c=called(n.callee),a=n.arguments||[],m=c.member;
   if((['eval','Function'].includes(m)&&(!c.mod)&&(!c.root||['window','globalThis','global','self'].includes(c.root)))||
      (['setTimeout','setInterval'].includes(m)&&typeof lit(a[0])==='string'))add('dynamic-code',n);
   if(c.mod==='child_process'){
    if(['exec','execSync'].includes(m))add('shell-execution',n);
    if(['spawn','spawnSync','execFile','execFileSync','fork'].includes(m)){
     if(raw(a[0]))add('raw-command-input',n);
     for(const arg of a)if(arg?.type==='ObjectExpression'&&arg.properties.some(p=>key(p)==='shell'&&lit(p.value)===true))add('shell-execution',n);
    }
   }
   if(m==='query'&&n.callee.type==='MemberExpression')sql(a[0],n);
   if(m==='insertAdjacentHTML')html(a[1],n);
   if(['write','writeln'].includes(m)&&c.root==='document')html(a[0],n);
   if(m==='redirect'&&raw(a[0]))add('raw-redirect',n);
   if(['fs','fs/promises'].includes(c.mod)&&['readFile','readFileSync','writeFile','writeFileSync','unlink','unlinkSync','createReadStream','createWriteStream','rm','rmSync','open','openSync','rename','renameSync','stat','statSync'].includes(m)&&raw(a[0]))add('raw-file-path',n);
   if(c.mod==='crypto'&&['createHash','createHmac'].includes(m)&&['md5','sha1','sha-1'].includes(String(lit(a[0])).toLowerCase()))add('weak-hash',n);
   if(m==='require'&&!c.root&&!known(a[0]))add('dynamic-module',n);
  }
  if(n.type==='ImportExpression'&&!known(n.source))add('dynamic-module',n);
  if(n.type==='AssignmentExpression'){
   const p=prop(n.left),a=chain(n.left);
   if(['innerHTML','outerHTML'].includes(p))html(n.right,n);
   if(p==='__proto__')add('prototype-write',n);
   if(a.join('.')==='process.env.NODE_TLS_REJECT_UNAUTHORIZED'&&['0',0].includes(lit(n.right)))add('tls-verification-disabled',n);
  }
  if(n.type==='Property'){
   if(key(n)==='rejectUnauthorized'&&lit(n.value)===false)add('tls-verification-disabled',n);
   if(key(n)==='httpOnly'&&lit(n.value)===false)add('cookie-http-only-disabled',n);
  }
  if(n.type==='VariableDeclarator'&&/token|secret|password|sessionid|nonce/i.test(name(n.id)||'')&&n.init){
   let weak=false;walk(n.init,x=>{if(x.type==='CallExpression'&&chain(x.callee).join('.')==='Math.random')weak=true});
   if(weak)add('weak-secret-randomness',n);
  }
 });
 return findings.sort((a,b)=>a.line-b.line||a.column-b.column||a.rule.localeCompare(b.rule));
}
module.exports={RULES,analyzeSource,loadParser};
