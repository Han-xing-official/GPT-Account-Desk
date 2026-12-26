// Responses fixture. Only allow a synthetic access token and three direct prompts.
const http = require('node:http');
const fs = require('node:fs');
const server = http.createServer(async (req,res)=>{
  let body='';
  for await (const part of req) body+=part;
  const query=JSON.parse(body);
  if(req.url!=='/v1/responses'||req.method!=='POST'||!/^Bearer [\w-]+\.[\w-]+\.mock$/.test(req.headers.authorization)
    || req.headers['chatgpt-account-id']!=='workspace'||JSON.stringify(req.headers).includes('fixture-never-export')
    ||body.includes('fixture-never-export')||!query.input[0].content[0].text||query.store!==false
    ||query.stream!==true||query.model!=='gpt-6.2-sol'||query.reasoning.effort!=='low'||query.tools.length) {
    return res.writeHead(401).end();
  }
  fs.appendFileSync('requests','x');
  const text=Array.from({length:350},(_,i)=>(i*53+13)%300+1).join(', ');
  const item={id:'msg_1',type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text}]};
  const events=[
    {type:'response.created',response:{id:'resp_001',status:'in_progress'}},
    {type:'response.output_item.done',item},
    {type:'response.completed',response:{id:'resp_001',status:'completed',output:[item]}}
  ];
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  res.end(events.map(event=>'event: '+event.type+'\ndata: '+JSON.stringify(event)+'\n\n').join(''));
});
server.listen(0,'127.0.0.1',()=>{
  console.log(server.address().port);
});
process.stdin.resume();
process.stdin.on('end',()=>server.close());
