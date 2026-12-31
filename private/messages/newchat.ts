import {type Account,type Chat,button,el,get} from "./ui.ts";
import {requestJSON as call} from "./connection.ts";

export function newChat(accounts:Map<string,Account>, selected:string, open:(chat:Chat)=>void) {
  const panel=get<HTMLDialogElement>("dialog"), sheet=el("div","","sheet");
  const heading=el("header"), form=el("form"), network=el("select"), input=el("input");
  const status=el("p"), submit=el("button");
  form.id="recipient";
  heading.append(el("strong","New chat"),button("Close",()=>panel.close(),"close"));
  network.setAttribute("aria-label","Network");
  status.setAttribute("role","status");
  for(const a of accounts.values()) network.add(new Option(a.bridge.type,a.accountID));
  if(selected) network.value=selected;
  input.autocomplete="off";
  input.autocapitalize="off";
  input.spellcheck=false;
  input.maxLength=64;
  input.required=true;
  let token="", version=0;
  function reset() {
    version++;
    token="";
    input.placeholder=network.value==="telegram"?"@username or +country code and number":"+country code and number";
    input.setAttribute("aria-label",input.placeholder);
    input.type=network.value==="telegram"?"text":"tel";
    submit.textContent="Find recipient";
    submit.disabled=!network.value;
    status.textContent=network.value?"":"Accounts unavailable. Try again.";
  }
  network.onchange=()=>{input.value="";reset();input.focus();};
  input.oninput=reset;
  reset();
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled) return;
    const account=network.value;
    const identifier=input.value.trim().replace(/[ ()-]/g,"");
    if(!/^\+[1-9]\d{5,14}$/.test(identifier) &&
       !(account==="telegram" && /^@[a-z][a-z0-9_]{3,30}[a-z0-9]$/i.test(input.value.trim()))) {
      status.textContent="Enter "+input.placeholder+".";
      return;
    }
    const current=++version, valid=()=>current===version && panel.open && form.isConnected;
    submit.disabled=true;
    status.textContent=token?"Opening…":"Looking up…";
    try {
      if(token) {
        const result=await call<{chat?:Chat}>("start",{account,token});
        if(!valid()) return;
        if(result.chat?.accountID===account) {panel.close();open(result.chat);return;}
        reset();
        status.textContent="Preview expired. Find the recipient again.";
        return;
      }
      const result=await call<{name:string;token:string}>("resolve",{account,identifier});
      if(!valid()) return;
      if(!result.token) {
        status.textContent="Couldn’t find this recipient. Check the details or try again later.";
        return;
      }
      token=result.token;
      input.blur();
      status.replaceChildren(el("strong",result.name),el("small",network.selectedOptions[0].text+" · "+identifier));
      submit.textContent="Open chat";
    } catch {
      if(valid()) status.textContent="Couldn’t reach this account. Try again.";
    } finally {
      if(valid()) submit.disabled=false;
    }
  };
  form.append(network,input,status,submit);
  sheet.append(heading,form);
  panel.classList.remove("context");
  panel.style.removeProperty("left");
  panel.style.removeProperty("top");
  panel.replaceChildren(sheet);
  panel.showModal();
  input.focus();
}
