import {el,type Message} from "./ui.ts";

// Preserve individual message targets, menu handlers and scroll anchors.
export function unpackAlbums(log:HTMLElement) {
  for(const group of log.querySelectorAll(".album-row")) {
    const photos=group.querySelectorAll("article");
    for(const photo of photos) {
      photo.style.removeProperty("--share");
      photo.style.removeProperty("--frame");
    }
    group.replaceWith(...photos);
  }
}

export function arrangeAlbums(log:HTMLElement,messages:Message[]) {
  const byId=new Map(messages.map(m=>[m.id,m]));
  let run:HTMLElement[]=[];
  let last:Message|undefined;
  const flush=()=>{
    if(run.length>1) {
      const row=el("div","","album-row"),grid=el("div","","album");
      row.classList.toggle("mine",!!last?.isSender);
      row.setAttribute("role","group");
      row.setAttribute("aria-label","Photos");
      run[0].before(row);
      row.append(grid);
      // Pair adjacent photos at the same height. Bound the split so the
      // smaller photo still has room for its timestamp on narrow phones.
      const ratios=run.map(node=>{
        const file=byId.get(node.dataset.id!)?.attachments?.[0];
        return file?.width && file.height ? Math.min(2,Math.max(.75,file.width/file.height)) : 1;
      });
      const lead=run.length%2;
      if(lead) run[0].style.setProperty("--frame",String(Math.max(1.25,ratios[0])));
      for(let i=lead;i<run.length;i+=2) {
        const sum=ratios[i]+ratios[i+1];
        const left=Math.min(.63,Math.max(.37,ratios[i]/sum));
        for(const j of [i,i+1]) {
          const share=j===i?left:1-left;
          run[j].style.setProperty("--share",String(share));
          run[j].style.setProperty("--frame",String(share*sum));
        }
      }
      grid.append(...run);
    }
    run=[];
    last=undefined;
  };
  for(const node of Array.from(log.children)) {
    const m=node instanceof HTMLElement && byId.get(node.dataset.id || "");
    if(!m || !(node instanceof HTMLElement) || !node.querySelector(".visual .photo") ||
        m.attachments?.[0].type!=="image" || m.linkedMessageID || m.text || m.reactions?.length || m.status==="failed") {
      flush();continue;
    }
    if(last && (last.isSender!==m.isSender || (!m.isSender && (!m.senderID || m.senderID!==last.senderID)) ||
        Date.parse(m.timestamp)-Date.parse(last.timestamp)>60000 || run.length>=10)) flush();
    run.push(node);
    last=m;
  }
  flush();
}
