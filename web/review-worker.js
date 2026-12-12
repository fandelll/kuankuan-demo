const primaryCDN = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';
let ready, queue = Promise.resolve();
async function start(){
  async function runtimeFrom(cdn){
    importScripts(cdn+'pyodide.js');
    const py=await loadPyodide({indexURL:cdn});
    await py.loadPackage(['sqlite3','hashlib','ssl']);
    return py;
  }
  const [py,archive]=await Promise.all([
    runtimeFrom(primaryCDN).catch(()=>runtimeFrom('https://fastly.jsdelivr.net/pyodide/v0.27.7/full/')),
    fetch(new URL('runtime.zip',self.location.href)).then(r=>{if(!r.ok)throw Error('案例组件下载失败');return r.arrayBuffer()})
  ]);
  py.unpackArchive(archive,'zip',{extractDir:'/work'});
  py.FS.mkdirTree('/work/assets');
  await Promise.all(['izzue-original.jpg','pack-base.webp','pack-hero.webp','sling-base.webp','sling-hero.webp'].map(async name=>{
    const r=await fetch(new URL('../runtime/assets/'+name,self.location.href));
    if(!r.ok)throw Error('案例图片下载失败');
    py.FS.writeFile('/work/assets/'+name,new Uint8Array(await r.arrayBuffer()));
  }));
  py.FS.mkdirTree('/sessions');
  py.FS.mount(py.FS.filesystems.IDBFS,{},'/sessions');
  await sync(py,true);
  py.runPython(`import os,sys,json
sys.path.insert(0,'/work')
os.environ['PAGE_AGENT_DB']='/sessions/review.sqlite'
import app
def dispatch(path,body):
    if path=='/api/run':
        payload=json.loads(body)
        if payload.get('mode')=='model':
            raise ValueError('在线案例使用本地规则。真实模型可在本机连接。')
        return json.dumps(app.change(payload),ensure_ascii=False)
    if path.startswith('/api/run/'):
        rid=path.split('/')[-1]
        rev,state=app.load(rid)
        return json.dumps(app.view(rid,rev,state),ensure_ascii=False)
    raise ValueError('找不到该操作')`);
  return py;
}
function sync(py,populate){return new Promise((resolve,reject)=>py.FS.syncfs(populate,e=>e?reject(e):resolve()))}
self.onmessage=({data})=>{queue=queue.then(async()=>{
  let py,handler;
  try{
    py=await (ready ||= start());
    if(data.path==='/warmup'){postMessage({id:data.id,status:200,json:'{}'});return}
    handler=py.globals.get('dispatch');
    const json=handler(data.path,data.body);
    if(data.path==='/api/run')await sync(py,false);
    postMessage({id:data.id,status:200,json});
  }catch(e){
    if(!py)ready=null;
    const detail=String(e.message||e).trim().split('\n').pop();
    postMessage({id:data.id,status:data.path.startsWith('/api/run/')?404:400,json:JSON.stringify({error:detail})});
  }finally{handler?.destroy()}
})};
