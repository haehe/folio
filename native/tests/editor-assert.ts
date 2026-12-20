// Run the original synchronous test bodies under the same native engine.
export const results={passed:0,failed:[] as string[]}
function test(name:string,fn:()=>unknown){
  try{if(fn() instanceof Promise)throw Error("Async assertion");results.passed++}
  catch(e){results.failed.push(name+' '+e.message)}
}
function equal(a,b,msg=''){if(!Object.is(a,b))throw Error(msg+' '+JSON.stringify(a)+' != '+JSON.stringify(b))}
function deepEqual(a,b,msg=''){
  if(a===b)return
  if(!a||!b||typeof a!=='object'||typeof b!=='object'||Array.isArray(a)!==Array.isArray(b))return equal(a,b,msg)
  const keys=Object.keys(a)
  equal(keys.length,Object.keys(b).length,msg)
  for(const k of keys){if(!Object.prototype.hasOwnProperty.call(b,k))throw Error('missing '+k);deepEqual(a[k],b[k],msg)}
}
function ok(a,msg=''){if(!a)throw Error(msg||'assertion failed')}
function notDeepEqual(a,b,msg=''){
  try{deepEqual(a,b)}catch{return}
  throw Error(msg||'unexpected equality')
}
function throws(fn,pattern){
  try{fn()}catch(e){if(pattern&&!pattern.test(e.message))throw e;return}
  throw Error("missing exception")
}
export default Object.assign(test,{notDeepEqual,throws,equal,ok,deepEqual,notEqual:(a,b,msg)=>ok(!Object.is(a,b),msg),match:(s,r,msg)=>ok(r.test(s),msg||s),doesNotMatch:(s,r,msg)=>ok(!r.test(s),msg||s),doesNotThrow:fn=>fn()})
