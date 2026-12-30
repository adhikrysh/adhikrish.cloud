// Compiled as a standalone deferred script. Do not inspect or persist field
// contents here. Each app can veto a reload until its own work is safe.
(() => {
  const current=Number((document.currentScript as HTMLScriptElement).dataset.version);
  let checking=false, pending=false, loading=false, composing=false;
  let timer=0, idleAt=0;
  function activity() { idleAt=performance.now()+1500; }
  for(const event of ["pointerdown","keydown","input","wheel","touchmove"]) {
    document.addEventListener(event,activity,{capture:true,passive:true});
  }
  document.addEventListener("compositionstart",()=>{composing=true;});
  document.addEventListener("compositionend",()=>{composing=false;activity();});

  function apply() {
    clearTimeout(timer);
    if(!pending || loading || document.hidden || !navigator.onLine) return;
    if(composing || performance.now()<idleAt ||
      document.querySelector("input:focus,textarea:focus,select:focus,[contenteditable]:focus,dialog[open],[data-block-update]") ||
      Array.from(document.querySelectorAll<HTMLInputElement>("input[type=search]")).some(input=>input.value) ||
      !document.dispatchEvent(new Event("beforeappupdate",{cancelable:true}))) {
      timer=window.setTimeout(apply,1500);
      return;
    }
    loading=true;
    location.reload();
  }
  async function check() {
    if(document.hidden || loading || checking || !navigator.onLine) return;
    activity();
    if(pending) return apply();
    checking=true;
    try {
      const r=await fetch("/version.txt",{cache:"no-store",redirect:"error",signal:AbortSignal.timeout(5000)});
      if(!r.ok) return;
      const next=(await r.text()).trim();
      if(/^\d+$/.test(next) && Number.isSafeInteger(Number(next)) && Number(next)>current) {
        pending=true;
        apply();
      }
    } catch { /* offline or signed out: leave this page intact */ }
    finally { checking=false; }
  }
  document.addEventListener("visibilitychange",check);
  window.addEventListener("pageshow",e=>{if(e.persisted) void check();});
  window.addEventListener("online",check);
})();
