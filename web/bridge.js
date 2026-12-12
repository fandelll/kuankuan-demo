// The static demo runs the same local Python rules in a private browser worker.
(() => {
  const networkFetch = window.fetch.bind(window);
  const workerURL = new URL('web/review-worker.js?rev=fast', document.baseURI);
  let worker, nextId = 0;
  const requests = new Map();
  function failAll() {
    for (const request of requests.values()) request.reject(new Error('在线案例加载失败，请刷新页面后重试。'));
    requests.clear();
    worker?.terminate();
    worker = null;
  }
  function request(path, body) {
    if (!worker) {
      worker = new Worker(workerURL);
      worker.onerror = failAll;
      worker.onmessage = ({data}) => {
        const callback = requests.get(data.id);
        if (!callback) return;
        requests.delete(data.id);
        callback.resolve(new Response(data.json, {status:data.status,headers:{'Content-Type':'application/json'}}));
      };
    }
    return new Promise((resolve,reject) => {
      const id = ++nextId;
      requests.set(id,{resolve,reject});
      worker.postMessage({id,path,body});
    });
  }
  window.addEventListener('prepare-review',()=>request('/warmup','').catch(()=>{}),{once:true});
  window.fetch = async function(input, options={}) {
    if (typeof input !== 'string' || !input.startsWith('/api/')) return networkFetch(input, options);
    if (input === '/api/status') return Response.json({configured:false});
    if (input.startsWith('/api/ground/')) return Response.json({plan:[],actions:[]});
    return request(input,options.body || '');
  };
})();
