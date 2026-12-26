import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const source=readFileSync(new URL('../src/account-tasks.ts',import.meta.url),'utf8');
const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
const {AccountTasks}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));

test('single and batch probes share eight slots, deduplicate and release in FIFO order',async()=>{
  const pool=new AccountTasks(8);
  const order=[], release=[];
  const run=id=>pool.run(id,async()=>{
    order.push(id);
    return new Promise(resolve=>{release[id]=()=>resolve(id);});
  });
  const requests=Array.from({length:11},(_,i)=>run(i));
  assert.equal(run(3),requests[3]);
  assert.deepEqual(order,[0,1,2,3,4,5,6,7]);
  assert.equal(pool.cancelQueued(3,null),false);
  assert.equal(pool.cancelQueued(9,null),true);
  release[2]();await requests[2];
  release[1]();await requests[1];
  assert.deepEqual(order,[0,1,2,3,4,5,6,7,8,10]);
  release.forEach(done=>done());
  assert.deepEqual(await Promise.all(requests),[0,1,2,3,4,5,6,7,8,null,10]);
  assert.equal(pool.has(9),false);
});
test('quota work stays independent, failure releases the slot',async()=>{
  const probes=new AccountTasks(1),quota=new AccountTasks(1);
  let reject;
  const held=probes.run('a',()=>new Promise((_,fail)=>{reject=fail;}));
  const next=probes.run('b',async()=>2);
  assert.equal(await quota.run('a',async()=>1),1);
  reject(new Error('cancelled'));
  await assert.rejects(held);
  assert.equal(await next,2);
});

test('temporary online verification issues cannot be classified as account mismatches',async()=>{
  const source=readFileSync(new URL('../src/operation-status.ts',import.meta.url),'utf8');
  const js=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  const {reasonFor}=await import('data:text/javascript;base64,'+Buffer.from(js).toString('base64'));
  for(const [msg,reason] of [
    ['在线核对连接中断，尚未确认登录身份。','network'],
    ['在线核对服务暂时不可用，已保留原授权。','network'],
    ['在线核对请求受限，请稍后再试。','throttled'],
    ['桌面授权被拒绝，请重新授权。','denied'],
    ['身份或工作区不匹配，已停止切换。请核对目标账号。','identity']
  ]) assert.equal(reasonFor(msg),reason);
});
