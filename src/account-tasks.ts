// Separate queues for independent resources. Concurrent callers share the same
// promise for a given account. Queued work can be cancelled before IPC starts.
export class AccountTasks<T> {
  private running = 0;
  private pending = new Map<string, Promise<T>>();
  private queue = new Map<string, {start:()=>void; finish:(value:T)=>void}>();
  private limit:number;
  constructor(limit:number) {
    if (!Number.isSafeInteger(limit) || limit<1) throw new RangeError('Invalid task limit');
    this.limit=limit;
  }
  has(id:string){return this.pending.has(id);}
  cancelQueued(id:string, value:T){
    const next=this.queue.get(id);
    if(!next)return false;
    this.queue.delete(id);
    this.pending.delete(id);
    next.finish(value);
    return true;
  }
  private pump(){
    while(this.running<this.limit && this.queue.size){
      const [id,entry]=this.queue.entries().next().value!;
      this.queue.delete(id);
      this.running++;
      entry.start();
    }
  }
  run(id:string,work:()=>Promise<T>):Promise<T>{
    const existing=this.pending.get(id);
    if(existing)return existing;
    const result=new Promise<T>((resolve,reject)=>{
      this.queue.set(id,{finish:resolve,start:()=>{
        void (async()=>{
          try{resolve(await work());}catch(e){reject(e);}
          finally{this.pending.delete(id);this.running--;this.pump();}
        })();
      }});
    });
    this.pending.set(id,result);
    this.pump();
    return result;
  }
}
