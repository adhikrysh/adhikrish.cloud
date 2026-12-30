// Classic worker, deliberately no fetch handler, storage or authenticated requests.
type PushWindow={url:string; focus:()=>Promise<unknown>; postMessage:(message:unknown,transfer:Transferable[])=>void};
type WorkerEvent={waitUntil:(work:Promise<unknown>)=>void};
const worker=self as unknown as {
  skipWaiting:()=>Promise<void>;
  addEventListener(type:"install",listen:(e:WorkerEvent)=>void):void;
  registration:ServiceWorkerRegistration;
  clients:{
    matchAll:(options:{type:"window";includeUncontrolled:true})=>Promise<PushWindow[]>;
    openWindow:(url:string)=>Promise<unknown>;
  };
  addEventListener(type:"push",listen:(e:WorkerEvent & {data?:{json():unknown}})=>void):void;
  addEventListener(type:"notificationclick",listen:(e:WorkerEvent & {notification:Notification})=>void):void;
};

function pushToken(data:unknown) {
  const token=(data as {token?:unknown}|null)?.token;
  return typeof token==="string" && /^[a-f0-9]{32}$/.test(token)?token:undefined;
}
worker.addEventListener("install",e=>e.waitUntil(worker.skipWaiting()));
worker.addEventListener("push",e=>{
  let payload:{token?:string;title?:string;body?:string;test?:boolean}={};
  try {payload=e.data?.json() ?? {};} catch { /* Even malformed pushes need a visible notification. */ }
  const token=pushToken(payload);
  const title=payload.test?"Messages":token && typeof payload.title==="string"?payload.title:"New message";
  const body=payload.test?"Priority notifications are on.":token && typeof payload.body==="string"?payload.body:"";
  e.waitUntil(worker.registration.showNotification(title,{body,tag:token,data:token?{token}:{}}));
});

async function openNotification(token?:string) {
  const windows=await worker.clients.matchAll({type:"window",includeUncontrolled:true});
  const tab=windows.find(w=>{
    const url=new URL(w.url);
    return url.origin===location.origin && (url.pathname==="/" || url.pathname==="/index.html");
  });
  if(tab) {
    try {
      await tab.focus();
      if(!token) return;
      // An old tab, Access login, or suspended page may have no listener.
      const {port1,port2}=new MessageChannel();
      const handled=await new Promise<boolean>(resolve=>{
        const timer=setTimeout(()=>resolve(false),1200);
        port1.onmessage=e=>{clearTimeout(timer);resolve(e.data?.handled===true);};
        tab.postMessage({type:"notification",token},[port2]);
      });
      port1.close();
      if(handled) return;
    } catch { /* The tab may have closed. */ }
  }
  await worker.clients.openWindow(token?"/?notification="+token:"/");
}
worker.addEventListener("notificationclick",e=>{
  e.notification.close();
  e.waitUntil(openNotification(pushToken(e.notification.data)));
});
