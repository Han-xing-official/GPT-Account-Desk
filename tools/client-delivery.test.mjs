import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {join,resolve} from 'node:path';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync} from 'node:fs';
import {archive,compare,describe,plan,snapshot,verify} from './client-delivery.mjs';

function fixture(t) {
  const qa=resolve('.qa');
  mkdirSync(qa,{recursive:true});
  const root=mkdtempSync(join(qa,'delivery-test-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
  const write=(file,content)=>writeFileSync(join(root,file),content);
  git('init','-q','-b','main');
  git('config','core.autocrlf','false');
  git('config','commit.gpgsign','false');
  mkdirSync(join(root,'src'));
  write('src/a.ts','baseline\n');
  write('src/notes.ts','retire\n');
  git('add','src');
  git('-c','user.name=Fixture','-c','user.email=fixture@example.test','commit','-qm','baseline');
  write('src/a.ts','staged\n');
  git('add','src/a.ts');
  write('src/a.ts','integration\n');
  write('src/new.ts','untagged\n');
  rmSync(join(root,'src/notes.ts'));
  const target=join(root,'target.exe');
  const dir=join(root,'.qa','client-delivery');
  write('target.exe','installed');
  const installed=createHash('sha256').update('installed').digest('hex').toUpperCase();
  const initial=describe(root,snapshot(root,dir));
  writeFileSync(join(dir,installed+'.json'),JSON.stringify({...initial,hash:installed}));
  return {root,dir,installed,initial,target,git,write};
}

test('snapshot replays additions, edits and removals without changing the real index',t=>{
  const {root,dir,initial,git}=fixture(t);
  assert.deepEqual(Object.keys(initial.inherited).sort(),['src/a.ts','src/new.ts','src/notes.ts']);
  archive(root,dir,initial);
  assert.equal(git('show',':src/a.ts'),'staged');
  assert.match(readFileSync(join(dir,initial.tree+'.patch'),'utf8'),/integration/);
  assert.deepEqual(snapshot(root,dir),{head:initial.head,tree:initial.tree});
});

test('a new baseline cannot silently discard inherited work or reuse a different review',t=>{
  const {root,dir,installed,initial,write}=fixture(t);
  mkdirSync(join(root,'tools'));
  write('tools/mock.mjs','fixture');
  assert.equal(describe(root,snapshot(root,dir)).productHash,initial.productHash);
  write('src/unrelated.ts','independent');
  assert.notEqual(describe(root,snapshot(root,dir)).productHash,initial.productHash);
  assert.deepEqual(plan(root,dir,installed).changed,[]);
  write('src/a.ts','baseline\n');
  write('src/notes.ts','retire\n');
  rmSync(join(root,'src/new.ts'));
  assert.deepEqual(compare(root,initial,snapshot(root,dir)).sort(),['src/a.ts','src/new.ts','src/notes.ts']);
  let review;
  assert.throws(()=>plan(root,dir,installed),e=>!!(review=e.message.match(/-ReviewedDelta ([A-F0-9]+)/)?.[1]));
  assert.equal(plan(root,dir,installed,review).reviewed,review);
  write('src/a.ts','different');
  assert.throws(()=>plan(root,dir,installed,review),/ReviewedDelta/);
  assert.throws(()=>plan(root,dir,'B'.repeat(64),review),/ReviewedDelta/);
});

test('source, installed image, and checkout are rechecked independently', t=>{
  const {root,dir,target,installed,write,git}=fixture(t);
  const pending=plan(root,dir,installed);
  verify(root,dir,pending,target);
  write('src/b.ts','other developer');
  assert.throws(()=>verify(root,dir,pending,target),/源码/);
  write('target.exe','independent release');
  assert.throws(()=>verify(root,dir,pending,target),/安装程序/);
  git('switch','-qc','old-branch');
  assert.throws(()=>plan(root,dir,installed),/main/);
  assert.throws(()=>verify(root,dir,pending,target),/main/);
});

test('a verified receipt is tied to the installed bytes, and changing the destination fails closed',t=>{
  const {root,dir,installed,target,write,initial}=fixture(t);
  const script=resolve('tools/client-delivery.mjs');
  const run=(...args)=>execFileSync(process.execPath,[script,...args],{cwd:root,encoding:'utf8',stdio:'pipe'});
  assert.equal(JSON.parse(run('status',target)).productMatches,true);
  run('begin',target);
  const next=createHash('sha256').update('next').digest('hex').toUpperCase();
  run('verify',target,next);
  assert.throws(()=>run('record',target,'Fixture'),/安装文件/);
  write('target.exe','next');
  run('record',target,'Fixture');
  const receipt=JSON.parse(readFileSync(join(dir,next+'.json'),'utf8'));
  assert.equal(receipt.installed,installed);
  assert.equal(receipt.hash,next);
  assert.equal(receipt.tree,initial.tree);
  assert.deepEqual(receipt.scenarios,['Fixture']);
  assert.deepEqual(JSON.parse(run('status',target)).needsReview,[]);
});
