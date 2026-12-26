import {el,type Message} from "./ui.ts";

// Preserve individual message targets, menu handlers and scroll anchors.
export function unpackAlbums(log:HTMLElement) {
  for(const group of log.querySelectorAll(".album-row")) {
    group.replaceWith(...group.querySelectorAll("article"));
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
