// Keep the camera in CSS pixels. Pinch, wheel and buttons all zoom around a
// screen point, so changing scale never moves the note under the pointer.
type Point = { x:number; y:number };
export function gestures(canvas: HTMLCanvasElement, scene: {
  hit(p:Point,touch:boolean):number;
  hover(id:number):void;
  select(id:number):void;
  selected():number;
  open(id:number):void;
  drag(id:number,p:Point):void;
  release():void;
  pan(dx:number,dy:number):void;
  zoom(factor:number,p?:Point):void;
}) {
  const pointers = new Map<number,Point>();
  let start:Point, target = 0, moving = false;
  let hold:number|undefined, held=false;
  const point = (e:MouseEvent) => {
    const rect = canvas.getBoundingClientRect();
    return {x:e.clientX-rect.left,y:e.clientY-rect.top};
  };
  const distance = (a:Point,b:Point) => Math.hypot(a.x-b.x,a.y-b.y);
  function hover(id:number) {
    scene.hover(id);
    canvas.style.cursor = moving ? "grabbing" : id ? "pointer" : "grab";
  }
  function down(e:PointerEvent) {
    if (e.button !== 0 || pointers.size >= 2) return;
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
    pointers.set(e.pointerId,start);
    moving = pointers.size > 1;
    if (moving) scene.release();
    target = moving ? 0 : scene.hit(start,e.pointerType==="touch");
    hover(target);
    held=false;
    clearTimeout(hold);
    if (target && e.pointerType==="touch") hold=window.setTimeout(()=>{ held=true;scene.select(target) },500);
  }
  function move(e:PointerEvent) {
    const p = point(e), prev = pointers.get(e.pointerId);
    if (!prev) {
      if (!pointers.size && e.pointerType!=="touch") hover(scene.hit(p,false));
      return;
    }
    if (!moving && distance(p,start)<4) return;
    clearTimeout(hold);
    moving = true;
    pointers.set(e.pointerId,p);
    if (pointers.size === 2) {
      const anchor = [...pointers.values()].find(other=>other!==p)!;
      scene.zoom(distance(p,anchor)/Math.max(1,distance(prev,anchor)),anchor);
    } else if (target) scene.drag(target,p);
    else scene.pan(p.x-prev.x,p.y-prev.y);
    hover(target);
  }
  function up(e:PointerEvent) {
    if (!pointers.delete(e.pointerId) || pointers.size) return;
    clearTimeout(hold);
    if (!moving && !held && e.type==="pointerup") {
      if (target && (e.pointerType==="mouse" || target===scene.selected())) scene.open(target);
      else scene.select(target);
    }
    scene.release();
    moving = false;
    hover(e.pointerType==="mouse" ? scene.hit(point(e),false) : 0);
  }
  function wheel(e:WheelEvent) {
    e.preventDefault();
    const delta = e.deltaY * (e.deltaMode ? 16 : 1);
    scene.zoom(2 ** (-delta*(e.ctrlKey ? 0.018 : 0.002)),point(e));
  }
  function context(e:MouseEvent) {
    e.preventDefault();
    if (!held) scene.select(scene.hit(point(e),false));
  }
  function key(e:KeyboardEvent) {
    if (e.target!==canvas && e.target!==document.body) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const step=e.shiftKey ? 100 : 40;
    switch (e.key) {
      case "+": case "=": scene.zoom(1.3); break;
      case "-": case "_": scene.zoom(1/1.3); break;
      case "ArrowLeft": scene.pan(step,0); break;
      case "ArrowRight": scene.pan(-step,0); break;
      case "ArrowUp": scene.pan(0,step); break;
      case "ArrowDown": scene.pan(0,-step); break;
      default: return;
    }
    e.preventDefault();
  }
  const controller = new AbortController();
  const options = {signal:controller.signal};
  canvas.addEventListener("pointerdown",down,options);
  canvas.addEventListener("pointermove",move,options);
  canvas.addEventListener("pointerleave",()=>{if (!pointers.size) hover(0)},options);
  canvas.addEventListener("pointerup",up,options);
  canvas.addEventListener("lostpointercapture",up,options);
  canvas.addEventListener("pointercancel",up,options);
  canvas.addEventListener("contextmenu",context,options);
  window.addEventListener("keydown",key,options);
  canvas.addEventListener("wheel",wheel,{...options,passive:false});
  hover(0);
  return ()=>{ clearTimeout(hold);controller.abort() };
}
