// One shared Windows installation. Only the primary main checkout can deliver.
// A private Git index captures uncommitted and new client files without staging them.
import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const product = ['.cargo','src','src-tauri','index.html','package.json','package-lock.json','tsconfig.json','vite.config.ts'];
const inputs = [...product,'tools'];
const digest = data => createHash('sha256').update(data).digest('hex').toUpperCase();
const read = path => JSON.parse(readFileSync(path,'utf8').replace(/^\uFEFF/,''));
function save(path, data) {
  const temp = path+'.'+randomUUID();
  writeFileSync(temp, JSON.stringify(data,null,2)+'\n',{flag:'wx'});
  renameSync(temp,path);
}
function git(root, args, index) {
  const env = {...process.env};
  delete env.GIT_INDEX_FILE;
  if(index) env.GIT_INDEX_FILE = index;
  return execFileSync('git',args,{cwd:root,env,encoding:'utf8',maxBuffer:64*1024*1024});
}
function assertPrimary(root) {
  const main = git(root,['worktree','list','--porcelain','-z']).split('\0')[0].slice('worktree '.length);
  if(realpathSync(main)!==realpathSync(root) || git(root,['branch','--show-current']).trim()!=='main') {
    throw Error('共享客户端仅由主工作区的 main 交付。其他工作树请用 Build -SkipDeploy。');
  }
}
export function snapshot(root, dir) {
  mkdirSync(dir,{recursive:true});
  const head = git(root,['rev-parse','HEAD']).trim();
  const index = join(dir,randomUUID()+'.index');
  try {
    git(root,['read-tree',head],index);
    const paths = inputs.filter(name=>existsSync(join(root,name)) || git(root,['ls-tree',head,'--',name]).trim());
    git(root,['-c','core.safecrlf=false','add','-A','--',...paths],index);
    const tree = git(root,['write-tree'],index).trim();
    if(head!==git(root,['rev-parse','HEAD']).trim())throw Error('读取期间基线已变化，请重新验收。');
    return {head,tree};
  } finally {
    rmSync(index,{force:true});
  }
}

function files(root,tree) {
  const paths = git(root,['ls-tree','-rz',tree,'--',...inputs]).split('\0').filter(Boolean);
  return new Map(paths.map(s=>[s.slice(s.indexOf('\t')+1),s.slice(0,s.indexOf('\t'))]));
}
export function describe(root, state) {
  const base = files(root,state.head);
  const current = files(root,state.tree);
  const inherited = {};
  for(const path of new Set([...base.keys(),...current.keys()])) {
    if(current.get(path)!==base.get(path))inherited[path]=current.get(path)??null;
  }
  const productHash=digest(JSON.stringify([...current].filter(([path])=>!path.startsWith('tools/'))));
  return {...state,productHash,inherited};
}

export function compare(root, previous, current) {
  if(!previous)return ['未找到当前程序的交付记录，先核对其来源及需要保留的工作。'];
  const reasons=[];
  if(previous.head!==current.head) {
    try {git(root,['merge-base','--is-ancestor',previous.head,current.head]);}
    catch {reasons.push('当前基线不包含上次交付的提交 '+previous.head);}
  }
  const next=files(root,current.tree);
  for(const [path,blob] of Object.entries(previous.inherited)) {
    if((next.get(path)??null)!==blob)reasons.push(path);
  }
  return reasons;
}

export function archive(root,dir,state) {
  const patch=join(dir,state.tree+'.patch');
  git(root,['diff','--no-ext-diff','--no-textconv','--binary','--output='+patch,state.head,state.tree,'--',...inputs]);
  const index=join(dir,randomUUID()+'.index');
  try {
    git(root,['read-tree',state.head],index);
    if(readFileSync(patch).length)git(root,['apply','--cached','--whitespace=nowarn',patch],index);
    if(git(root,['write-tree'],index).trim()!==state.tree)throw Error('源码快照无法重放，已停止交付。');
  } finally {rmSync(index,{force:true});}
}

export function plan(root,dir,installed,review) {
  assertPrimary(root);
  const state=snapshot(root,dir);
  const path=join(dir,installed+'.json');
  const previous=existsSync(path)?read(path):null;
  if(previous && previous.hash!==installed)throw Error('交付记录与安装文件不匹配。');
  const changed=compare(root,previous,state);
  const key=digest(JSON.stringify([installed,state,previous?.tree])).slice(0,16);
  if(changed.length && key!==review) {
    throw Error('请先核对上次交付中未提交的改动及其与当前基线的差异。\n'+changed.join('\n')+
      '\n上次快照 '+(previous?.tree??'未知')+'，当前 '+state.tree+
      '\n确认已整合后使用 -ReviewedDelta '+key+' 重跑。该值只适用于这对构建。');
  }
  archive(root,dir,state);
  return {...describe(root,state),installed,reviewed:changed.length?key:null,changed};
}
export function verify(root,dir,pending,target) {
  assertPrimary(root);
  if(digest(readFileSync(target))!==pending.installed)throw Error('安装程序已变化，保留当前版本。');
  const end=snapshot(root,dir);
  if(end.head!==pending.head || end.tree!==pending.tree)throw Error('构建或验收期间源码发生变化，未交付。请重新整合并验收。');
}

function run([command,target,value]) {
  const root=process.cwd();
  assertPrimary(root);
  const dir=join(root,'.qa','client-delivery');
  const hash=digest(readFileSync(target));
  const record=join(dir,hash+'.json');
  const pending=join(dir,'pending.json');
  if(command==='status') {
    const prior=existsSync(record)?read(record):null;
    const current=describe(root,snapshot(root,dir));
    const paths=compare(root,prior,current);
    console.log(JSON.stringify({installed:hash,accepted:prior?.tree??null,head:current.head,current:current.tree,
      productMatches:prior?.productHash ? prior.productHash===current.productHash : null,
      scenarios:prior?.scenarios??[],testedAt:prior?.testedAt??null,
      knownFailures:prior?.knownFailures??[],needsReview:paths},null,2));
  } else if(command==='begin') {
    const proposal=plan(root,dir,hash,value);
    save(pending,proposal);
    console.log('Source snapshot '+proposal.tree);
  } else if(command==='verify') {
    const proposal=read(pending);
    verify(root,dir,proposal,target);
    if(!/^[A-F0-9]{64}$/.test(value))throw Error('候选程序哈希无效。');
    save(pending,{...proposal,hash:value,testedAt:new Date().toISOString()});
  } else if(command==='record') {
    const proposal=read(pending);
    if(!proposal.testedAt || proposal.hash!==hash)throw Error('安装文件与通过验收的程序不一致。');
    const result={...proposal,scenarios:value.split(',')};
    if(existsSync(record))save(join(dir,hash+'-'+randomUUID()+'.json'),read(record));
    save(record,result);
    rmSync(pending);
    console.log('Delivery receipt '+record);
  } else throw Error('Unknown delivery operation');
}
if(process.argv[1] && pathToFileURL(resolve(process.argv[1])).href===import.meta.url) {
  try {run(process.argv.slice(2));}
  catch(error){console.error(error.message);process.exitCode=1;}
}
