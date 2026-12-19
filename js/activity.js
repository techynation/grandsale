import {CONFIG} from "./config.js";
export function short(address){return address?`${address.slice(0,6)}…${address.slice(-4)}`:"—"}
export function txLink(hash,label="View transaction ↗"){
 const link=document.createElement("a");link.href=`${CONFIG.explorer}/tx/${encodeURIComponent(hash)}`;link.target="_blank";link.rel="noopener noreferrer";link.textContent=label;return link;
}

export function collapseTransactionEvents(items){
 const byTx=new Map(),rewards=new Map();
 for(const item of items){
  const key=String(item.tx||`${item.blockNumber}:${item.logIndex}`);
  if(item.name==="RewardGranted")rewards.set(key,item.values?.rewardAmount||"0");
  if(!byTx.has(key)){byTx.set(key,{...item});continue}
  const current=byTx.get(key);
  if(item.name==="TokenPurchased"&&current.name!=="TokenPurchased")byTx.set(key,{...item});
  else if(item.source==="sale"&&current.source==="token")byTx.set(key,{...item});
  else if(item.source==="token"&&current.source==="sale")continue;
 }
 for(const [key,item] of byTx){if(item.name==="TokenPurchased"&&rewards.has(key))item.rewardRaw=rewards.get(key)}
 return [...byTx.values()].sort((a,b)=>Number(b.blockNumber||0)-Number(a.blockNumber||0)||Number(b.logIndex||0)-Number(a.logIndex||0));
}
export function renderActivity(target,items,empty="No activity found."){
 const host=document.getElementById(target);if(!host)return;host.replaceChildren();
 if(!items.length){const state=document.createElement("div");state.className="empty-state";state.textContent=empty;host.append(state);return}
 for(const item of items){
  const row=document.createElement("div"),body=document.createElement("div"),title=document.createElement("b"),detail=document.createElement("span"),action=document.createElement("div");
  row.className="activity-item";title.textContent=item.title||"Contract activity";detail.textContent=item.detail||short(item.tx);body.append(title,document.createElement("br"),detail);if(item.timestamp||item.at){const time=document.createElement("small");time.className="activity-time";time.textContent=new Date((item.timestamp||Math.floor(item.at/1000))*1000).toLocaleString();body.append(document.createElement("br"),time)}action.append(txLink(item.tx));row.append(body,action);host.append(row);
 }
}
