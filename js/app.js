import {CONFIG,ABI,isNativePaymentAddress} from "./config.js";
import {initRead,contract,saleToken,saleTokenAddress,saleDecimals,saleSymbol,getKnownPaymentAssets,refreshSaleTokenMetadata,inventory,toUnits,fromUnits,readWeb3,tokenContract,writeContract} from "./contract.js";
import {wallet,connectWallet,changeWallet,switchToSaleNetwork,verifyOwner,bindWalletEvents,resetWallet,paymentBalance,allowance,chainLabel,addSaleNetwork} from "./wallet.js";
import {quote,paymentForSaleAmount,purchase,approvePayment,rawRateToFriendly} from "./purchases.js";
import {loadAnalytics} from "./analytics.js";
import {syncOnChainActivity} from "./event-tracker.js";
import {renderSalesChart} from "./charts.js";
import {renderActivity,short,collapseTransactionEvents} from "./activity.js";
import {populateAdmin,bindAdmin} from "./admin.js";
import {sendWalletTransaction} from "./transactions.js";
let tokens=[],knownAssets=[],selected=null,analytics=null,refreshTimer=null,ownerCheckSeq=0,readReady=false,refreshing=false,refreshQueued=false,salePaused=null,saleInventoryRaw=null,minRewardRaw=null,balanceRefreshSeq=0,lastAdminRefresh=0,walletEventVersion=0,chartLoadPromise=null,web3LoadPromise=null,estimateSeq=0;
const balances=new Map(),tokenReadFailures=new Map(),readFailureCounts=new Map();
const trackedTokenAddresses=()=>[saleTokenAddress,...knownAssets.map(x=>x.address)].filter(a=>a&&a.toLowerCase()!==CONFIG.native.toLowerCase());
let lastHandledEventKey="",lastEventPoll=0,liveLogSubscriptions=[];
const $=id=>document.getElementById(id);
const fmt=(value)=>{
 const input=String(value??"0").replace(/,/g,"").trim();if(!/^-?\d+(?:\.\d+)?$/.test(input))return "—";
 const negative=input.startsWith("-"),plain=negative?input.slice(1):input,[whole,frac=""]=plain.split("."),digits=whole+frac;
 let first=0;while(first<digits.length&&digits[first]==="0")first++;
 if(first===digits.length)return "0";
 const keep=first+3;let kept=digits.slice(first,keep),round=digits[keep]>="5";
 let rounded=BigInt(kept||"0")+(round?1n:0n),out=rounded.toString();
 const decimalPos=whole.length,shift=out.length-kept.length;const point=decimalPos-first+shift;
 if(point<=0)out="0."+"0".repeat(-point)+out;else if(point>=out.length)out=out+"0".repeat(point-out.length);else out=out.slice(0,point)+"."+out.slice(point);
 if(out.includes("."))out=out.replace(/0+$/ ,"").replace(/\.$/,"");
 const [intPart,decPart=""]=out.split("."),grouped=intPart.replace(/\B(?=(\d{3})+(?!\d))/g,",");
 return (negative?"-":"")+grouped+(decPart?"."+decPart:"");
};
async function settledInBatches(items,batchSize,worker){const results=[];for(let i=0;i<items.length;i+=batchSize)results.push(...await Promise.allSettled(items.slice(i,i+batchSize).map(worker)));return results;}
function updateReadHealth(ids,key,success){
 const count=success?0:(readFailureCounts.get(key)||0)+1;readFailureCounts.set(key,count);
 for(const id of ids){const el=$(id);if(!el)continue;el.querySelector(`[data-health-key="${key}"]`)?.remove();if(count>=3){const dot=document.createElement("i");dot.className="fetch-warning-dot";dot.dataset.healthKey=key;dot.title="Recent refresh attempts have not completed successfully.";el.append(dot)}}
}
function toast(msg,error=false){const n=document.createElement("div");n.className="toast"+(error?" error":"");n.textContent=msg;$("toast-region").append(n);setTimeout(()=>n.remove(),5000)}
function formatActivityItem(item){
 const v=item.values||{},asset=knownAssets.find(t=>t.address.toLowerCase()===String(item.address||v.paymentToken||v.token||"").toLowerCase())|| (String(item.address||"").toLowerCase()===String(saleTokenAddress||"").toLowerCase()?{decimals:saleDecimals,symbol:saleSymbol}:null);
 if(item.name==="TokenPurchased"){const reward=item.rewardRaw?` · Reward ${fmt(toUnits(item.rewardRaw,saleDecimals),3)} ${saleSymbol}`:"";return {...item,title:"Token purchased",detail:`${short(v.buyer)} · ${fmt(toUnits(v.tokenAmount,saleDecimals),3)} ${saleSymbol}${reward}`};}
 if(item.name==="RewardGranted")return {...item,title:"Purchase reward granted",detail:`${short(v.buyer)} · ${fmt(toUnits(v.rewardAmount,saleDecimals),3)} ${saleSymbol}`};
 if(item.name==="Transfer"&&asset)return {...item,title:"Token transfer",detail:`${short(v.from)} → ${short(v.to)} · ${fmt(toUnits(v.value,asset.decimals),3)} ${asset.symbol}`};
 if(item.name==="Approval"&&asset)return {...item,title:"Token approval",detail:`${short(v.owner)} approved ${short(v.spender)} · ${fmt(toUnits(v.value,asset.decimals),3)} ${asset.symbol}`};
 if(item.name==="PaymentTokenAdded"||item.name==="PaymentTokenRemoved")return {...item,detail:`${short(v.paymentToken)} · ${item.detail}`};
 return item;
}
function userActivityKey(account=wallet.account){return account?`grandsale.activity.${CONFIG.contract.toLowerCase()}.${account.toLowerCase()}`:null}
async function renderUserActivity(){const key=userActivityKey();if(!key){renderActivity("user-activity",[],"Connect your wallet to view recent activity.");return}let local=[];try{const saved=JSON.parse(localStorage.getItem(key)||"[]");if(Array.isArray(saved))local=saved}catch{}try{const chainItems=await syncOnChainActivity({account:wallet.account,tokenAddresses:trackedTokenAddresses()});const account=wallet.account.toLowerCase();const confirmed=chainItems.filter(x=>{const v=x.values||{};return [v.buyer,v.owner,v.account,v.approver,v.from,v.to].some(a=>String(a||"").toLowerCase()===account)});const items=collapseTransactionEvents([...confirmed,...local]).slice(0,30).map(formatActivityItem);renderActivity("user-activity",items,"No on-chain activity found for this wallet yet.")}catch(error){console.warn("Wallet activity refresh failed.",error);renderActivity("user-activity",local.slice(-20).reverse(),"On-chain activity is temporarily unavailable.")}}
function recordUserActivity(item,account=wallet.account){const key=userActivityKey(account);if(!key||!item?.tx)return;try{const existing=JSON.parse(localStorage.getItem(key)||"[]"),items=Array.isArray(existing)?existing:[];items.push({...item,at:Date.now()});localStorage.setItem(key,JSON.stringify(items.slice(-25)))}catch{}renderUserActivity()}
function showNotice(msg){$("notice").textContent=msg;$("notice").classList.remove("hidden")}
function clearNotice(){$("notice").classList.add("hidden")}
function previewModal({title,message,details=[],confirmLabel="Continue"}){
 return new Promise(resolve=>{
  const modal=$("preview-modal"),heading=$("preview-title"),copy=$("preview-message"),rows=$("preview-details"),confirm=$("preview-confirm"),cancel=$("preview-cancel");
  if(modal.parentElement!==document.body)document.body.append(modal);
  heading.textContent=title;copy.textContent=message;rows.replaceChildren();
  details.forEach(([label,value])=>{const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="preview-detail";key.textContent=label;val.textContent=String(value);row.append(key,val);rows.append(row)});
  confirm.textContent=confirmLabel;confirm.classList.remove("button-primary","button-outline","button-danger");confirm.classList.add("button-success");cancel.classList.remove("button-outline","button-primary","button-success");cancel.classList.add("button-danger");modal.classList.remove("hidden");modal.setAttribute("aria-hidden","false");
  const finish=value=>{modal.classList.add("hidden");modal.setAttribute("aria-hidden","true");confirm.removeEventListener("click",yes);cancel.removeEventListener("click",no);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve(value)};
  const yes=()=>finish(true),no=()=>finish(false),outside=e=>{if(e.target===modal)no()},escape=e=>{if(e.key==="Escape")no()};
  confirm.addEventListener("click",yes);cancel.addEventListener("click",no);modal.addEventListener("click",outside);document.addEventListener("keydown",escape);
 });
}
function showTxResult(title,message,receipt){
 const hash=typeof receipt==="string"?receipt:receipt?.transactionHash;
 if(!hash)return Promise.resolve();
 const url=`${CONFIG.explorer}/tx/${hash}`;
 return new Promise(resolve=>{
  const modal=$("preview-modal"),heading=$("preview-title"),copy=$("preview-message"),rows=$("preview-details"),confirm=$("preview-confirm"),cancel=$("preview-cancel");
  heading.textContent=title;copy.textContent=message;rows.replaceChildren();
  const rowsData=[["Transaction hash",hash],["Status","Confirmed on-chain"]];if(receipt&&typeof receipt==="object"&&receipt.blockNumber!==undefined)rowsData.push(["Block",String(receipt.blockNumber)]);if(receipt&&typeof receipt==="object"&&receipt.gasUsed!==undefined)rowsData.push(["Gas used",String(receipt.gasUsed)]);
  for(const [label,value] of rowsData){const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="preview-detail";key.textContent=label;val.textContent=value;row.append(key,val);rows.append(row)}
  const link=document.createElement("a");link.className="preview-explorer-link";link.href=url;link.target="_blank";link.rel="noopener noreferrer";link.textContent="View transaction on PolygonScan ↗";rows.append(link);
  confirm.textContent="Close";confirm.classList.remove("button-primary","button-outline","button-danger");confirm.classList.add("button-success");cancel.classList.add("hidden");modal.classList.remove("hidden");modal.setAttribute("aria-hidden","false");
  const finish=()=>{modal.classList.add("hidden");modal.setAttribute("aria-hidden","true");cancel.classList.remove("hidden");confirm.removeEventListener("click",finish);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve()};
  const outside=e=>{if(e.target===modal)finish()},escape=e=>{if(e.key==="Escape")finish()};confirm.addEventListener("click",finish);modal.addEventListener("click",outside);document.addEventListener("keydown",escape);
 });
}
async function showTxFailure(title,errorOrMessage){
 const error=errorOrMessage instanceof Error?errorOrMessage:null,message=error?.message||String(errorOrMessage||"Transaction was not confirmed."),hash=error?.transactionHash||error?.cause?.transactionHash||null;
 const modal=$("preview-modal"),heading=$("preview-title"),copy=$("preview-message"),rows=$("preview-details"),confirm=$("preview-confirm"),cancel=$("preview-cancel");
 if(modal.parentElement!==document.body)document.body.append(modal);
 heading.textContent=title;copy.textContent=message;rows.replaceChildren();
 const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="preview-detail";key.textContent="Status";val.textContent=hash?"Submitted · Confirmation not yet verified":"Not submitted or not confirmed";row.append(key,val);rows.append(row);
 if(hash){const txRow=document.createElement("div"),txKey=document.createElement("span"),txValue=document.createElement("b");txRow.className="preview-detail";txKey.textContent="Transaction hash";txValue.textContent=hash;rows.append(txRow);txRow.append(txKey,txValue);const link=document.createElement("a");link.className="preview-explorer-link";link.href=`${CONFIG.explorer}/tx/${hash}`;link.target="_blank";link.rel="noopener noreferrer";link.textContent="View submitted transaction on PolygonScan ↗";rows.append(link)}
 confirm.textContent="Close";confirm.classList.remove("button-primary","button-outline","button-danger");confirm.classList.add("button-success");cancel.classList.add("hidden");modal.classList.remove("hidden");modal.setAttribute("aria-hidden","false");
 await new Promise(resolve=>{const finish=()=>{modal.classList.add("hidden");modal.setAttribute("aria-hidden","true");cancel.classList.remove("hidden");confirm.removeEventListener("click",finish);modal.removeEventListener("click",outside);document.removeEventListener("keydown",escape);resolve()};const outside=e=>{if(e.target===modal)finish()};const escape=e=>{if(e.key==="Escape")finish()};confirm.addEventListener("click",finish);modal.addEventListener("click",outside);document.addEventListener("keydown",escape)});
}
window.grandSalePreview=previewModal;
window.grandSaleShowResult=showTxResult;
window.grandSaleShowFailure=showTxFailure;
function networkUI(){const label=chainLabel(wallet.chainId);$("connected-chain").textContent=wallet.account?label:"Polygon Amoy";$("connected-chain-id").textContent=`Chain ID ${wallet.account?wallet.chainId:CONFIG.chainId}`;$("connected-chain").title=wallet.account?`Connected network · Chain ID ${wallet.chainId}`:"Sale network · Polygon Amoy · Chain ID 80002";$("sidebar-network").textContent=wallet.account?label:"Polygon Amoy";$("chain-chip").classList.toggle("unsupported",!!wallet.account&&wallet.chainId!==CONFIG.chainId);$("switch-chain").classList.toggle("hidden",!wallet.account||wallet.chainId===CONFIG.chainId);$("change-wallet").classList.toggle("hidden",!wallet.account);$("disconnect-wallet").classList.toggle("hidden",!wallet.account);$("wallet-button").textContent=wallet.account?short(wallet.account):"Connect wallet";$("wallet-button").dataset.copyAddress=wallet.account||""}
function showView(name){if(name==="admin"&&!wallet.isOwner)name="user";document.querySelectorAll(".view").forEach(v=>v.classList.add("hidden"));$("view-"+name).classList.remove("hidden");document.querySelectorAll(".nav-link").forEach(b=>b.classList.toggle("active",b.dataset.view===name));$("page-title").textContent=({user:"Buy tokens",overview:"Sale overview",admin:"Admin workspace"})[name]}
function setOwnerNav(){document.querySelector(".admin-nav").classList.toggle("hidden",!wallet.isOwner);networkUI();if(!wallet.isOwner&&document.querySelector(".nav-link.active")?.dataset.view==="admin")showView("user")}
async function checkOwnerRace(){const seq=++ownerCheckSeq,account=wallet.account,chain=wallet.chainId;const result=await verifyOwner();if(seq!==ownerCheckSeq||account!==wallet.account||chain!==wallet.chainId)return false;setOwnerNav();return result}
async function refreshSale(){
 const results=await Promise.allSettled([contract.methods.paused().call(),inventory(),contract.methods.minBuyToReward().call(),refreshSaleTokenMetadata()]);
 if(results[0].status==="fulfilled")salePaused=!!results[0].value;else console.warn("Sale pause status refresh failed.",results[0].reason);
 if(results[1].status==="fulfilled")saleInventoryRaw=BigInt(results[1].value);else console.warn("Sale inventory refresh failed.",results[1].reason);
 if(results[2].status==="fulfilled")minRewardRaw=BigInt(results[2].value||0);else console.warn("Reward threshold refresh failed.",results[2].reason);
 updateReadHealth(["sale-status","sale-state"],"sale-status",results[0].status==="fulfilled");
 updateReadHealth(["inventory","overview-inventory"],"sale-inventory",results[1].status==="fulfilled");
 updateReadHealth(["sale-state"],"reward-threshold",results[2].status==="fulfilled");
 updateReadHealth(["sale-symbol-label","receive-symbol"],"sale-token-metadata",results[3].status==="fulfilled");
 const bal=saleInventoryRaw===null?"—":fmt(toUnits(saleInventoryRaw,saleDecimals));
 const min=minRewardRaw===null?"—":fmt(toUnits(minRewardRaw,saleDecimals));
 $("sale-status").textContent=salePaused===null?"Sale status unavailable":salePaused?"Sale paused":"Sale active";
 $("sale-status").classList.toggle("paused",salePaused===true);
 $("sale-state").textContent=salePaused===null?"—":salePaused?"Paused":"Active";
 $("inventory").textContent=saleInventoryRaw===null?"—":`${bal} ${saleSymbol}`;
 $("overview-inventory").textContent=saleInventoryRaw===null?"—":`${bal} ${saleSymbol}`;
 $("contract-short").textContent=short(CONFIG.contract);$("contract-short").dataset.copyAddress=CONFIG.contract;
 $("token-short").textContent=short(saleTokenAddress);$("token-short").dataset.copyAddress=saleTokenAddress;
 $("sale-symbol-label").textContent=saleSymbol;
 $("receive-symbol").textContent=saleSymbol;
 await updateEstimate(false);
}
async function refreshSaleWalletBalance(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){if(!wallet.account||!$("sale-wallet-balance").dataset.verified)$("sale-wallet-balance").textContent="Connect on Polygon Amoy";return}
 const account=wallet.account.toLowerCase();
 if($("sale-wallet-balance").dataset.account!==account){$("sale-wallet-balance").textContent="—";$("sale-wallet-balance").dataset.verified=""}
 try{const raw=await saleToken.methods.balanceOf(account).call();if(wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;$("sale-wallet-balance").textContent=`${fmt(toUnits(raw,saleDecimals))} ${saleSymbol}`;$("sale-wallet-balance").dataset.verified="true";$("sale-wallet-balance").dataset.account=account}
 catch(error){if($("sale-wallet-balance").dataset.account!==account)$("sale-wallet-balance").textContent="Balance unavailable";console.warn("Sale-token balance refresh failed; retaining the last verified value.",error?.message||error)}
}
async function addSaleTokenToWallet(){if(!wallet.account||!window.ethereum)throw new Error("Connect your wallet first.");const symbol=saleSymbol,decimals=saleDecimals;await window.ethereum.request({method:"wallet_watchAsset",params:{type:"ERC20",options:{address:saleTokenAddress,symbol,decimals}}});toast(`${symbol} token added to wallet.`)}
async function sendSaleTokens(){
 const button=$("send-tokens");if(button.disabled)return;const original=button.textContent;button.disabled=true;button.textContent="Confirm in wallet…";
 try{
  if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");
  const account=wallet.account,to=$("send-recipient").value.trim(),amount=$("send-amount").value;
  if(!Web3.utils.isAddress(to)||to.toLowerCase()==="0x0000000000000000000000000000000000000000")throw new Error("Enter a valid recipient wallet address.");
  const raw=fromUnits(amount,saleDecimals);if(raw<=0n)throw new Error("Enter an amount greater than zero.");
  const bal=BigInt(await saleToken.methods.balanceOf(wallet.account).call());if(raw>bal)throw new Error("Insufficient sale-token balance.");
  const feeLabel="Your wallet will estimate and display the network fee before you sign.";
  const accepted=await previewModal({title:"Review token transfer",message:"Verify the recipient and amount. Blockchain transfers are generally irreversible.",details:[["Token",saleSymbol],["Amount",`${fmt(amount)} ${saleSymbol}`],["Recipient",to],["Network fee",feeLabel],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to wallet"});if(!accepted)return;
  const txToken=tokenContract(saleTokenAddress,wallet.web3),receipt=await sendWalletTransaction(txToken.methods.transfer(to,raw.toString()),{from:wallet.account,web3:wallet.web3,expectedChainId:wallet.chainId});
  recordUserActivity({tx:receipt.transactionHash,title:"Sale tokens transferred",detail:`${fmt(amount)} ${saleSymbol} to ${short(to)}`},account);
  await showTxResult("Transfer confirmed",`${fmt(amount)} ${saleSymbol} was sent to ${short(to)}.`,receipt);
  $("send-amount").value="";await refreshSaleWalletBalance();await updatePaymentState(true);
 }catch(error){await showTxFailure("Transfer not completed",error);toast(error.message||"Token transfer failed.",true)}
 finally{button.disabled=false;button.textContent=original}
}
async function refreshPaymentTokens(force=false,includeHistory=false){
 const previous=$("payment-token").value||selected?.address,fetched=await getKnownPaymentAssets(force,includeHistory),freshByAddress=new Map(fetched.map(t=>[t.address.toLowerCase(),t])),merged=new Map();
 for(const prior of knownAssets){const key=prior.address.toLowerCase(),fresh=freshByAddress.get(key);if(!fresh){const failures=(tokenReadFailures.get(key)||0)+1;tokenReadFailures.set(key,failures);merged.set(key,{...prior,fetchFailures:failures});continue}
  const failed=!!fresh.metadataError||!!fresh.stateFailures?.length;const next={...prior,...fresh,fetchFailures:failed?(tokenReadFailures.get(key)||0)+1:0};
  for(const field of ["decimals","symbol","name","rate","reward","totalRaised"])if(fresh[field]===null||fresh[field]===undefined||fresh[field]==="")next[field]=prior[field];
  if(!fresh.acceptedKnown)next.accepted=prior.accepted;else next.accepted=fresh.accepted;
  tokenReadFailures.set(key,next.fetchFailures);merged.set(key,next);
 }
 for(const [key,fresh] of freshByAddress){if(merged.has(key))continue;const failures=(fresh.metadataError||fresh.stateFailures?.length)?1:0;merged.set(key,{...fresh,fetchFailures:failures});tokenReadFailures.set(key,failures)}
 const nativeAddress=CONFIG.native.toLowerCase(),byAddress=[...merged.values()].sort((a,b)=>Number(b.address.toLowerCase()===nativeAddress)-Number(a.address.toLowerCase()===nativeAddress));
 const seenAddresses=new Set();knownAssets=[];for(const token of byAddress){const address=token.address.toLowerCase();if(token.internalOnly||address===nativeAddress||seenAddresses.has(address))continue;seenAddresses.add(address);knownAssets.push(token)}
 tokens=knownAssets.filter(t=>t.address.toLowerCase()!==CONFIG.native.toLowerCase()&&t.address.toLowerCase()!==String(saleTokenAddress||"").toLowerCase()&&t.accepted===true&&Number.isInteger(t.decimals)&&!!t.symbol&&t.rate!==null&&t.rate!==undefined&&t.reward!==null&&t.reward!==undefined);
 const sel=$("payment-token");sel.replaceChildren();for(const t of tokens)sel.add(new Option(`${t.symbol} · ${t.name}`,t.address));
 const checkSelect=$("payment-token-check"),checkPrior=checkSelect?.value;if(checkSelect){checkSelect.replaceChildren(new Option("Select payment token",""));for(const t of tokens)checkSelect.add(new Option(`${t.symbol} · ${t.name}`,t.address));if(tokens.some(t=>t.address.toLowerCase()===String(checkPrior||"").toLowerCase()))checkSelect.value=checkPrior}
 selected=tokens.find(t=>t.address.toLowerCase()===String(previous||"").toLowerCase())||tokens[0]||null;if(selected)sel.value=selected.address;
 if(!selected){sel.add(new Option("No payment methods currently available",""));$("pay-amount").value="";$("receive-amount").value="";$("allowance-row").classList.add("hidden");$("buy-button").disabled=true;$("buy-button").textContent="No payment methods available";await updateEstimate(false);renderPaymentBalanceList();return}
 if(previous&&previous.toLowerCase()!==selected.address.toLowerCase()){$("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value="0"}
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;await updateEstimate(false);renderPaymentBalanceList();
}
function selectedToken(){const address=$("payment-token").value;return tokens.find(t=>t.address.toLowerCase()===address.toLowerCase())||selected}
function balanceEntry(token){return balances.get(token.address.toLowerCase())||null}
function maxSpendableRaw(token){const entry=balanceEntry(token);if(!entry||entry.raw===null)return 0n;const raw=entry.raw;if(isNativePaymentAddress(token.address)){const reserve=10n**16n;return raw>reserve?raw-reserve:0n}return raw}
function balanceTokens(){
 const assets=[...knownAssets.filter(t=>t.address.toLowerCase()!==String(saleTokenAddress||"").toLowerCase()&&!t.internalOnly&&t.address.toLowerCase()!==CONFIG.native.toLowerCase()),...tokens,{address:saleTokenAddress,symbol:saleSymbol,name:"Sale token",decimals:saleDecimals,accepted:null,isSaleToken:true}];
 const ordered=assets.filter(t=>Number.isInteger(t.decimals)&&t.decimals>=0&&t.decimals<=36).sort((a,b)=>Number(b.address.toLowerCase()===CONFIG.native.toLowerCase())-Number(a.address.toLowerCase()===CONFIG.native.toLowerCase()));const addresses=new Set(),unique=[];for(const token of ordered){const address=token.address.toLowerCase();if(addresses.has(address))continue;addresses.add(address);unique.push(token)}return unique;
}
async function refreshAllPaymentBalances(){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)return;
 const account=wallet.account.toLowerCase(),seq=++balanceRefreshSeq,assets=balanceTokens();
 let results=await settledInBatches(assets,4,async t=>({raw:BigInt(await paymentBalance(t))}));
 const failedIndices=results.map((r,i)=>r.status==="rejected"?i:-1).filter(i=>i>=0);
 if(failedIndices.length){
  await new Promise(r=>setTimeout(r,800));
  const retry=await settledInBatches(failedIndices.map(i=>assets[i]),2,async t=>({raw:BigInt(await paymentBalance(t))}));
  retry.forEach((r,j)=>{results[failedIndices[j]]=r});
 }
 if(seq!==balanceRefreshSeq||wallet.account?.toLowerCase()!==account||wallet.chainId!==CONFIG.chainId)return;
 let changed=false;
 results.forEach((result,index)=>{
  const key=assets[index].address.toLowerCase(),prior=balances.get(key);
  if(result.status==="fulfilled"){
   balances.set(key,{raw:result.value.raw,error:null,updatedAt:Date.now(),failures:0});changed=true;
  }else if(prior&&prior.raw!==null){
   // Keep the last verified balance visible until a newer read succeeds.
   balances.set(key,{...prior,error:result.reason?.message||"Refresh temporarily unavailable",failures:(prior.failures||0)+1});
  }else{
   balances.set(key,{raw:null,error:result.reason?.message||"Balance request failed",updatedAt:prior?.updatedAt||null,failures:(prior?.failures||0)+1});
  }
 });
 renderPaymentBalanceList();
}
function renderPaymentBalanceList(){
 const host=$("payment-balance-list");if(!host)return;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId){host.textContent="Connect on Polygon Amoy to view your wallet balances.";return}
 host.replaceChildren();
 const table=document.createElement("table");table.className="wallet-balance-table";
 const head=document.createElement("thead"),headRow=document.createElement("tr");
 ["Asset","Wallet balance","Sale status"].forEach(label=>{const th=document.createElement("th");th.textContent=label;headRow.append(th)});head.append(headRow);table.append(head);
 const body=document.createElement("tbody"),showZero=$("show-zero-balances")?.checked===true;let visible=0;
 balanceTokens().forEach(token=>{const entry=balanceEntry(token);if(entry?.raw===0n&&!showZero)return;const tr=document.createElement("tr"),asset=document.createElement("td"),amount=document.createElement("td"),status=document.createElement("td"),symbol=document.createElement("b"),name=document.createElement("small"),pill=document.createElement("span");
 symbol.textContent=token.symbol;name.textContent=token.name;asset.append(symbol,name);if((entry?.failures||0)>=3||(token.fetchFailures||0)>=3){const indicator=document.createElement("i");indicator.className="fetch-warning-dot";indicator.title="Recent refresh attempts have not completed successfully.";asset.append(indicator)}
 amount.textContent=!entry||entry.raw===null?"Unavailable":fmt(toUnits(entry.raw,token.decimals),3);
 pill.className=token.accepted===false?"asset-status inactive":"asset-status";pill.textContent=token.isSaleToken?"Sale token":token.accepted===true?"Accepted":token.accepted===false?"Not accepted":"—";status.append(pill);
 if(entry?.error)tr.title=entry.error;tr.append(asset,amount,status);body.append(tr);visible++});
 if(!visible){const tr=document.createElement("tr"),td=document.createElement("td");td.colSpan=3;td.className="balance-empty";td.textContent="No non-zero balances found. Enable ‘Show zero balances’ to display every recognized asset.";tr.append(td);body.append(tr)}
 table.append(body);host.append(table);
}
async function updatePaymentState(refreshBalance=true){
 selected=selectedToken();if(!selected)return;
 $("pay-symbol").textContent=selected.symbol;$("receive-symbol").textContent=saleSymbol;
 const balanceButton=$("payment-balance"),maxButton=$("max-button"),slider=$("amount-slider");
 const supported=!!wallet.account&&wallet.chainId===CONFIG.chainId;
 if(supported){
  // Do not replace a valid displayed balance with a loading placeholder.
  if(refreshBalance||!balanceEntry(selected))await refreshAllPaymentBalances();
  const entry=balanceEntry(selected);
  if(!entry||entry.raw===null){
   balanceButton.textContent="Balance unavailable · Retry";balanceButton.dataset.balanceError=entry?.error||"Balance could not be loaded.";
   balanceButton.dataset.max="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
   $("slider-max-label").textContent="Balance could not be loaded";
  }else{
   const raw=entry.raw,display=toUnits(raw,selected.decimals),spendable=maxSpendableRaw(selected);
   balanceButton.textContent=`Balance: ${fmt(display)} ${selected.symbol}`;
   balanceButton.dataset.max=toUnits(spendable,selected.decimals);balanceButton.dataset.balanceError="";
   maxButton.disabled=spendable<=0n;slider.disabled=spendable<=0n;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=spendable<=0n);
   $("slider-max-label").textContent=`100% · ${fmt(toUnits(spendable,selected.decimals))} ${selected.symbol}`;
  }
 }else{
  balanceButton.textContent=wallet.account?"Switch to Polygon Amoy":"Connect wallet";
  balanceButton.dataset.max="";balanceButton.dataset.balanceError="";maxButton.disabled=true;slider.disabled=true;document.querySelectorAll("[data-percent]").forEach(button=>button.disabled=true);
  $("slider-max-label").textContent="Connect on Polygon Amoy to view your balance";
  $("allowance-row").classList.add("hidden");renderPaymentBalanceList();
 }
 await updateEstimate(false);await updateAllowanceUI();
}
function syncSlider(){
 if(!selected||!wallet.account||wallet.chainId!==CONFIG.chainId)return;
 try{const max=maxSpendableRaw(selected),amount=fromUnits($("pay-amount").value||"0",selected.decimals);let step=max>0n?(amount*1000n+max/2n)/max:0n;if(step<0n)step=0n;if(step>1000n)step=1000n;$("amount-slider").value=step.toString()}
 catch{$("amount-slider").value="0"}
}
async function updateEstimate(updateReverse=true){
 const seq=++estimateSeq,token=selected,amount=$("pay-amount").value;
 if(!token){$("estimated-output").textContent=`— ${saleSymbol}`;$("buy-button").disabled=true;return}
 if(!amount||Number(amount)<=0){if(updateReverse)$("receive-amount").value="";$("estimated-output").textContent=`— ${saleSymbol}`;$("reward-estimate").textContent="Enter a payment amount to calculate any eligible reward.";$("buy-button").disabled=true;$("buy-button").textContent="Enter an amount";syncSlider();return}
 if(salePaused===null||saleInventoryRaw===null){
  $("estimated-output").textContent="Checking sale status…";
  $("reward-estimate").textContent="Sale state is being verified. Please wait a moment.";
  $("buy-button").disabled=true;$("buy-button").textContent="Checking sale status…";
  if(updateReverse)$("receive-amount").value="";
  syncSlider();return;
 }
 try{
  const q=await quote(amount,token),base=BigInt(q.outputRaw),rewardPercent=BigInt(token.reward||0);
  const eligible=minRewardRaw!==null&&minRewardRaw>0n&&base>=minRewardRaw&&rewardPercent>0n;
  const rewardRaw=eligible?(base*rewardPercent)/100n:0n,totalRaw=base+rewardRaw,total=toUnits(totalRaw,saleDecimals),reward=toUnits(rewardRaw,saleDecimals);
  if(seq!==estimateSeq||selected?.address.toLowerCase()!==token.address.toLowerCase()||$("pay-amount").value!==amount)return;
  if(updateReverse)$("receive-amount").value=total;
  $("estimated-output").textContent=eligible?`${fmt(q.output)} + ${fmt(reward)} ${saleSymbol} reward`:`${fmt(q.output)} ${saleSymbol}`;
  $("reward-estimate").textContent=eligible?`Eligible reward: +${fmt(reward)} ${saleSymbol} (${rewardPercent}% of the ${saleSymbol} purchase). Total estimated: ${fmt(total)} ${saleSymbol}.`:(minRewardRaw===null?"Reward threshold is not yet available. Reward eligibility will be calculated once the sale state refreshes.":(rewardPercent>0n&&minRewardRaw>0n?`Reward starts at ${fmt(toUnits(minRewardRaw,saleDecimals))} ${saleSymbol} purchased. Current purchase is below the threshold.`:"No reward is currently configured for this payment method."));
  const supported=wallet.account&&wallet.chainId===CONFIG.chainId,entry=balanceEntry(token),balanceReady=!!entry&&entry.raw!==null,withinBalance=balanceReady&&BigInt(q.paymentRaw)<=maxSpendableRaw(token),enoughInventory=totalRaw>0n&&totalRaw<=saleInventoryRaw;
  $("buy-button").disabled=!supported||!balanceReady||!withinBalance||!enoughInventory||salePaused;
  $("buy-button").textContent=!supported?"Switch network to buy":salePaused?"Sale is paused":!balanceReady?"Balance unavailable":!withinBalance?"Insufficient balance":!enoughInventory?"Insufficient sale inventory":`Buy ${saleSymbol}`;
  syncSlider();
 }catch(e){if(seq!==estimateSeq||selected?.address.toLowerCase()!==token.address.toLowerCase()||$("pay-amount").value!==amount)return;$("estimated-output").textContent=e.message;$("reward-estimate").textContent="The estimate is unavailable.";$("buy-button").disabled=true;$("buy-button").textContent="Rate unavailable"}
}
async function updateAllowanceUI(){
 const row=$("allowance-row"),button=$("approve-button"),token=selected,account=wallet.account,amount=$("pay-amount").value;
 const native=!!token&&isNativePaymentAddress(token.address);
 if(!token||native||!account||wallet.chainId!==CONFIG.chainId){row.classList.add("hidden");if($("approval-amount"))$("approval-amount").value="";return}
 row.classList.remove("hidden");$("approval-symbol").textContent=token.symbol;button.disabled=false;
 const readAllowance=async()=>BigInt(await allowance(token));
 try{
  let approved;
  try{approved=await readAllowance()}
  catch(firstError){
   await new Promise(r=>setTimeout(r,800));
   approved=await readAllowance();
  }
  if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase()||wallet.chainId!==CONFIG.chainId)return;
  $("approval-status").textContent=`Current allowance: ${fmt(toUnits(approved,token.decimals))} ${token.symbol}. This approval is independent of the purchase amount.`;
  if(amount){
   const needed=BigInt(fromUnits(amount,token.decimals))>approved;
   if(needed){$("buy-button").disabled=true;$("buy-button").textContent="Approve payment token first"}
  }
 }catch(error){
  if(selected?.address.toLowerCase()!==token.address.toLowerCase()||wallet.account?.toLowerCase()!==account.toLowerCase())return;
  $("approval-status").textContent="Current allowance could not be read. Approval can still be submitted; purchase remains disabled until allowance is verified.";
  if(amount){$("buy-button").disabled=true;$("buy-button").textContent="Check token approval"}
  console.warn("Token approval status is unavailable after retry.",error);
 }
}
async function paymentInputChanged(){if(!selected)return;await updateEstimate(true);syncSlider();await updateAllowanceUI()}
async function receiveInputChanged(){
 if(!selected)return;const value=$("receive-amount").value;
 if(!value||Number(value)<=0){$("pay-amount").value="";$("amount-slider").value="0";await updateEstimate(false);await updateAllowanceUI();return}
 try{
  const target=fromUnits(value,saleDecimals),pct=BigInt(selected.reward||0);let baseTarget=target;
  if(pct>0n&&minRewardRaw!==null&&minRewardRaw>0n){const candidate=(target*100n)/(100n+pct);if(candidate>=minRewardRaw)baseTarget=candidate}
  const baseAmount=toUnits(baseTarget,saleDecimals);$("pay-amount").value=paymentForSaleAmount(baseAmount,selected);
  await updateEstimate(false);syncSlider();await updateAllowanceUI();
 }catch(e){$("estimated-output").textContent=e.message;$("buy-button").disabled=true}
}
async function connect(){try{await ensureWeb3Library();bindWalletEvents(walletChanged);await connectWallet();clearNotice();await onWalletReady();toast("Wallet connected.")}catch(e){toast(e.message||"Wallet connection failed.",true)}}
async function onWalletReady(){
 startOptionalLiveEventSubscription();
 networkUI();if(!readReady)return;
 if(wallet.chainId!==CONFIG.chainId){showNotice(`Your wallet is connected to ${chainLabel(wallet.chainId)}. Switch to Polygon Amoy to purchase tokens or manage the sale.`);$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");await checkOwnerRace();renderPaymentBalanceList();return}
 clearNotice();$("wallet-prompt").classList.add("hidden");$("purchase-form").classList.remove("hidden");renderUserActivity();
 await checkOwnerRace();if(selected)await updatePaymentState(true);else{await refreshAllPaymentBalances();renderPaymentBalanceList()}await refreshSaleWalletBalance();if(wallet.isOwner)await refreshAdmin();
}
async function walletChanged(){
 stopOptionalLiveEventSubscription();
 walletEventVersion++;ownerCheckSeq++;balanceRefreshSeq++;balances.clear();networkUI();
 if(!wallet.account){resetWallet();setOwnerNav();$("wallet-prompt").classList.remove("hidden");$("purchase-form").classList.add("hidden");$("payment-balance").textContent="Connect wallet";$("sale-wallet-balance").textContent="Connect wallet";$("sale-wallet-balance").dataset.account="";$("sale-wallet-balance").dataset.verified="";renderPaymentBalanceList();renderUserActivity();clearNotice();return}
 if(!readReady){networkUI();return}
 await onWalletReady();
}
async function switchChain(){try{await switchToSaleNetwork();await onWalletReady();toast("Connected to Polygon Amoy.")}catch(e){toast(e.message||"Unable to switch network.",true)}}
async function changeAccount(){
 try{
  await ensureWeb3Library();
  const exposed=await window.ethereum.request({method:"eth_accounts"}).catch(()=>[]);
  const accounts=Array.isArray(exposed)&&exposed.length?exposed:[wallet.account].filter(Boolean);
  const accepted=await previewModal({title:"Switch connected account",message:"Choose an account in your wallet. MetaMask will open its account selector; confirm the account change there.",details:accounts.map((address,index)=>[`Wallet account ${index+1}`,address]),confirmLabel:"Open wallet selector"});
  if(!accepted)return;
  await changeWallet();await onWalletReady();toast("Wallet account changed.");
 }catch(e){toast(e.message||"Unable to change wallet.",true)}
}
async function ensureWeb3Library(){
 if(window.Web3)return true;
 if(!web3LoadPromise){
  web3LoadPromise=(async()=>{
   const sources=["https://cdn.jsdelivr.net/npm/web3@1.10.4/dist/web3.min.js","https://unpkg.com/web3@1.10.4/dist/web3.min.js"];
   for(const src of sources){
    try{await new Promise((resolve,reject)=>{const script=document.createElement("script");script.src=src;script.async=true;script.onload=resolve;script.onerror=()=>reject(new Error("Web3 library source unavailable"));document.head.append(script)});if(window.Web3)return true}
    catch(error){console.warn("Trying the alternate wallet library source.",error.message)}
   }
   throw new Error("The wallet connection service could not be loaded. Check your internet connection and reload the page.");
  })().catch(error=>{web3LoadPromise=null;throw error});
 }
 return web3LoadPromise;
}
async function ensureChartLibrary(){
 if(window.Chart)return true;
 if(!chartLoadPromise){
  chartLoadPromise=new Promise((resolve,reject)=>{
   const script=document.createElement("script");script.src="https://cdn.jsdelivr.net/npm/chart.js@4.4.7/dist/chart.umd.min.js";script.async=true;
   script.onload=()=>resolve(true);script.onerror=()=>reject(new Error("The chart could not be loaded."));document.head.append(script);
  }).catch(error=>{chartLoadPromise=null;throw error});
 }
 return chartLoadPromise;
}
async function refreshAnalytics(){
 if(!readReady||!readWeb3){const host=$("public-activity");if(host)host.textContent="Sale analytics will be available when the Polygon Amoy read connection is ready.";return}
 try{
  analytics=await loadAnalytics();
  $("total-purchases").textContent=analytics.purchaseCount.toLocaleString();
  $("total-distributed").textContent=`${fmt(toUnits(analytics.sold,saleDecimals),3)} ${saleSymbol}`;
  $("unique-buyers").textContent=analytics.buyers.length?new Set(analytics.parsed.map(x=>x.buyer)).size.toLocaleString():"0";
  try{await ensureChartLibrary();renderSalesChart(analytics.daily,saleDecimals,saleSymbol)}catch(error){console.warn("The sales chart is unavailable; summary data is still shown.",error)}
  $("payment-usage").textContent="Payment method breakdown is not currently available.";
  const top=$("top-buyers");top.replaceChildren();
  analytics.buyers.forEach(([address,value],index)=>{const row=document.createElement("div"),label=document.createElement("span"),amount=document.createElement("b");row.className="table-row";label.textContent=`${index+1}. ${short(address)}`;amount.textContent=`${fmt(toUnits(value,saleDecimals),3)} ${saleSymbol}`;row.append(label,amount);top.append(row)});
  if(!analytics.buyers.length)top.textContent="No purchases indexed yet.";
  const activityByTx=new Map();for(const item of analytics.parsed){const current=activityByTx.get(item.tx);if(item.kind==="purchase"){activityByTx.set(item.tx,{tx:item.tx,title:"Token purchased",detail:`${short(item.buyer)} · ${fmt(toUnits(item.amount,saleDecimals),3)} ${saleSymbol}`,timestamp:item.timestamp})}else if(current){current.detail+=` · Reward ${fmt(toUnits(item.amount,saleDecimals),3)} ${saleSymbol}`}else activityByTx.set(item.tx,{tx:item.tx,title:"Purchase reward received",detail:`${short(item.buyer)} · ${fmt(toUnits(item.amount,saleDecimals),3)} ${saleSymbol}`,timestamp:item.timestamp})}
  renderActivity("public-activity",[...activityByTx.values()].slice(-15).reverse(),"No confirmed purchases found.");
 }catch(e){console.warn("Analytics are temporarily unavailable.",e);$("public-activity").textContent="Sale analytics are temporarily unavailable. Please try again."}
}
async function checkPaymentTokenDetails(){
 const address=$("payment-token-check").value,host=$("payment-token-info");if(!address){host.textContent="Select a payment token first.";return}
 const token=tokens.find(item=>item.address.toLowerCase()===address.toLowerCase());if(!token){host.textContent="This token is not currently accepted by the sale.";return}
 try{
  const accepted=!!(await contract.methods.isPaymentToken(address).call());
  if(!accepted){host.textContent="This token is not currently accepted by the sale.";return}
  const rate=rawRateToFriendly(token.rate,token.decimals,saleDecimals),reward=Number(token.reward||0),raised=token.totalRaised?fmt(toUnits(token.totalRaised,token.decimals)):"Unavailable";
  host.replaceChildren();
  const rows=[["Token",`${token.name} (${token.symbol})`],["Contract address",token.address],["Accepted", "Yes"],["Rate",`${rate} ${saleSymbol} per 1 ${token.symbol}`],["Reward",`${reward}%`],["Total raised",`${raised} ${token.symbol}`]];
  for(const [label,value] of rows){const row=document.createElement("div"),key=document.createElement("span"),val=document.createElement("b");row.className="token-check-row";key.textContent=label;val.textContent=String(value);row.append(key,val);host.append(row)}
 }catch(error){host.textContent=`Could not read the current on-chain token settings: ${error.message||error}`}
}
async function disconnectLocalWallet(){resetWallet();await walletChanged();toast("Disconnected from this dApp. Wallet permissions were not changed.")}
async function refreshAdmin(){
 if(!wallet.isOwner||wallet.chainId!==CONFIG.chainId)return;
 if(!await verifyOwner()){setOwnerNav();return}
 try{await populateAdmin(tokens,knownAssets)}catch(error){$("admin-paused").textContent="Some owner settings are unavailable";console.warn("Admin settings could not be fully loaded.",error)}
 try{const events=await syncOnChainActivity({account:wallet.account,tokenAddresses:trackedTokenAddresses()});renderActivity("admin-events",collapseTransactionEvents(events).slice(0,30).map(formatActivityItem),"No recent sale activity found.")}
 catch(e){console.warn("Admin activity could not be loaded.",e)}
}
async function buy(){
 try{
  if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect your wallet to Polygon Amoy first.");
  const token=selected,account=wallet.account;if(!token)throw new Error("Choose a payment method first.");
  if(salePaused===null)throw new Error("Sale status is not yet available. Wait a moment and retry.");
  if(saleInventoryRaw===null)throw new Error("Sale inventory is not yet available. Wait a moment and retry.");
  const amount=$("pay-amount").value,q=await quote(amount,token),baseRaw=BigInt(q.outputRaw),pct=BigInt(token.reward||0),rewardRaw=(minRewardRaw!==null&&minRewardRaw>0n&&baseRaw>=minRewardRaw&&pct>0n)?baseRaw*pct/100n:0n,totalRaw=baseRaw+rewardRaw,totalOut=toUnits(totalRaw,saleDecimals);
  if(salePaused)throw new Error("The sale is currently paused.");
  if(totalRaw>saleInventoryRaw)throw new Error("The sale does not have enough tokens available for this purchase and its estimated reward.");
  if(BigInt(q.paymentRaw)>maxSpendableRaw(token))throw new Error("Insufficient balance after reserving native POL for gas.");
  const approved=isNativePaymentAddress(token.address)?null:BigInt(await allowance(token));
  if(approved!==null&&approved<BigInt(q.paymentRaw))throw new Error("Approve this payment token before purchasing.");
  
  const feeLabel="Your wallet will estimate and display the network fee before you sign.";
  const accepted=await previewModal({title:"Review purchase",message:"Check the purchase details before continuing to your wallet.",details:[["You pay",`${fmt(amount)} ${token.symbol}`],["Purchase amount",`${fmt(q.output)} ${saleSymbol}`],["Estimated reward",rewardRaw>0n?`+${fmt(toUnits(rewardRaw,saleDecimals))} ${saleSymbol}`:"Not eligible"],["Total estimated",`${fmt(totalOut)} ${saleSymbol}`],["Network fee",feeLabel],["Payment token",token.address],["Sale contract",CONFIG.contract],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to wallet"});
  if(!accepted)return;
  $("buy-button").disabled=true;$("buy-button").textContent="Confirm in wallet…";
  const receipt=await purchase(amount,token);
  recordUserActivity({tx:receipt.transactionHash,title:"Purchase confirmed",detail:`${fmt(amount)} ${token.symbol} → ${fmt(totalOut)} ${saleSymbol} (includes estimated reward)`},account);
  await showTxResult("Purchase confirmed",`You paid ${fmt(amount)} ${token.symbol}. Estimated purchase plus reward: ${fmt(totalOut)} ${saleSymbol}. The on-chain receipt is authoritative.`,receipt);
  $("pay-amount").value="";$("receive-amount").value="";$("amount-slider").value=0;await refreshSale();await refreshSaleWalletBalance();await refreshPaymentTokens();await updatePaymentState(true);
  if(analytics||document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(error=>console.warn("Analytics refresh failed after purchase.",error));
 }catch(e){await showTxFailure("Purchase not completed",e);toast(e.message||"Purchase failed.",true)}finally{await updateEstimate(false);await updateAllowanceUI()}
}
async function approveCurrent(){
 const button=$("approve-button");try{
  const token=selected,account=wallet.account,amount=$("approval-amount").value.trim();
  if(!token)throw new Error("Choose an ERC-20 payment token first.");
  if(isNativePaymentAddress(token.address))throw new Error("Native POL does not use ERC-20 approval. No approval transaction is needed.");
  if(!account||wallet.chainId!==CONFIG.chainId||!wallet.web3)throw new Error(`Connect your wallet to ${CONFIG.chainName} before approving tokens.`);
  if(!amount)throw new Error("Enter an approval amount or use MAX for an unlimited allowance.");
  const raw=fromUnits(amount,token.decimals);if(raw<=0n)throw new Error("Approval amount must be greater than zero.");
  if(raw>((1n<<256n)-1n))throw new Error("Approval amount exceeds the ERC-20 uint256 limit.");
  const feeLabel="MetaMask will estimate and display the network fee before you sign.";
  const unlimited=raw===((1n<<256n)-1n),approvalDisplay=unlimited?`Unlimited (${token.symbol})`:`${fmt(amount)} ${token.symbol}`;
  const accepted=await previewModal({title:"Review token approval",message:"This sets a reusable ERC-20 allowance for the sale contract. It is independent of your current purchase amount and can be used for later purchases until spent or changed.",details:[["Token",`${token.symbol} · ${token.address}`],["Approval amount",approvalDisplay],["Spender",CONFIG.contract],["Allowance type",unlimited?"Unlimited (uint256 max)":"Specified amount"],["Network fee",feeLabel],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]],confirmLabel:"Continue to MetaMask"});
  if(!accepted)return;
  if(wallet.account?.toLowerCase()!==account?.toLowerCase()||wallet.chainId!==CONFIG.chainId||selected?.address.toLowerCase()!==token.address.toLowerCase())throw new Error("Your wallet, network, or selected payment token changed. Review the approval again before submitting.");
  button.disabled=true;button.textContent="Confirm in wallet…";
  const receipt=await approvePayment(token,amount);
  recordUserActivity({tx:receipt.transactionHash,title:"Payment token approved",detail:`${unlimited?"Unlimited":fmt(amount)} ${token.symbol} allowance set for the sale`},account);
  await showTxResult("Approval confirmed",`${unlimited?"Unlimited":fmt(amount)} ${token.symbol} allowance is set for the sale contract.`,receipt);
  $("approval-amount").value="";await refreshPaymentTokens();await updatePaymentState(true);
 }catch(e){await showTxFailure("Approval not completed",e);toast(e.message||"Approval failed.",true)}finally{button.disabled=false;button.textContent="Approve allowance"}
}
function isEditableTarget(target){return !!target?.closest?.('input,textarea,select,[contenteditable="true"],[role="textbox"]')}
function addressElementFromTarget(target){
 if(!target||isEditableTarget(target))return null;
 const el=target.nodeType===Node.TEXT_NODE?target.parentElement:target;
 if(!el)return null;
 const explicit=el.closest?.('[data-copy-address]');if(explicit&&/^0x[a-fA-F0-9]{40}$/.test(explicit.dataset.copyAddress||""))return explicit;
 let current=el;
 for(let depth=0;current&&current!==document.body&&depth<5;depth++,current=current.parentElement){
  if(current.matches?.('button,a,input,textarea,select,[contenteditable="true"]'))continue;
  const direct=[...current.childNodes].filter(n=>n.nodeType===Node.TEXT_NODE).map(n=>n.textContent).join(" ");
  const found=direct.match(/0x[a-fA-F0-9]{40}/);if(found){current.dataset.copyAddress=found[0];return current}
 }
 return null;
}
async function copyAddressElement(el){const address=el?.dataset.copyAddress;if(!/^0x[a-fA-F0-9]{40}$/.test(address||""))return false;
 try{await navigator.clipboard.writeText(address);toast("Address copied to clipboard.");return true}
 catch{const field=document.createElement("textarea");field.value=address;field.setAttribute("readonly","");field.style.position="fixed";field.style.opacity="0";document.body.append(field);field.select();let ok=false;try{ok=document.execCommand("copy")}catch{}field.remove();if(ok)toast("Address copied to clipboard.");else toast("Clipboard access is unavailable.",true);return ok}
}
function bindAddressCopy(){
 let holdTimer=null,holdTarget=null,held=false;
 const clearHold=()=>{if(holdTimer)clearTimeout(holdTimer);holdTimer=null;holdTarget=null};
 document.addEventListener("pointerdown",event=>{if(event.button!==0||isEditableTarget(event.target))return;const el=addressElementFromTarget(event.target);if(!el)return;clearHold();holdTarget=el;held=false;holdTimer=setTimeout(()=>{held=true;copyAddressElement(el);},2000)});
 ["pointerup","pointercancel","pointerleave"].forEach(name=>document.addEventListener(name,clearHold,true));
 document.addEventListener("dblclick",event=>{if(isEditableTarget(event.target))return;const el=addressElementFromTarget(event.target);if(!el||el.matches("button,a"))return;event.preventDefault();copyAddressElement(el)});
 document.addEventListener("contextmenu",event=>{if(addressElementFromTarget(event.target))event.preventDefault()});
 document.addEventListener("click",event=>{if(held){event.preventDefault();event.stopPropagation();held=false}},true);
}
function bindInfoTips(){
 let active=null,closeTimer=null;
 const close=()=>{if(active)active.classList.remove("tip-open");active=null;if(closeTimer)clearTimeout(closeTimer);closeTimer=null};
 document.addEventListener("click",event=>{
  const tip=event.target.closest?.(".info-tip");
  if(tip){event.preventDefault();event.stopPropagation();if(active===tip){close();return}close();active=tip;const rect=tip.getBoundingClientRect(),width=Math.min(260,window.innerWidth-24),left=Math.max(12,Math.min(window.innerWidth-width-12,rect.left+rect.width/2-width/2)),top=Math.max(12,rect.top-112);tip.style.setProperty("--tip-left",`${left}px`);tip.style.setProperty("--tip-top",`${top}px`);tip.classList.add("tip-open");closeTimer=setTimeout(close,60000);return}
  if(active&&!event.target.closest?.(".info-tip"))close();
 });
 document.addEventListener("keydown",event=>{if(event.key==="Escape")close()});
}


function startOptionalLiveEventSubscription(){
 if(liveLogSubscriptions.length||!window.ethereum||wallet.chainId!==CONFIG.chainId)return;
 try{
  const providerWeb3=new Web3(window.ethereum),provider=providerWeb3.currentProvider;
  // Injected wallet providers commonly expose HTTP-only RPC and cannot keep
  // eth_subscribe sockets alive. Do not probe unsupported subscriptions; the
  // persistent historical poller remains the fallback and source of truth.
  if(typeof provider?.supportsSubscriptions==="function"&&!provider.supportsSubscriptions())return;
  if(provider?.supportsSubscriptions===false)return;
  const contractTopics=ABI.filter(x=>x.type==="event").map(x=>providerWeb3.eth.abi.encodeEventSignature(x)),tokenTopics=[Web3.utils.sha3("Transfer(address,address,uint256)"),Web3.utils.sha3("Approval(address,address,uint256)")];
  const subscribe=filter=>{try{const sub=providerWeb3.eth.subscribe("logs",filter);liveLogSubscriptions.push(sub);sub.on("data",()=>refreshOnChainActivity().catch(error=>console.warn("Live event refresh failed; polling will recover it.",error)));sub.on("error",error=>{try{sub.unsubscribe()}catch{}liveLogSubscriptions=liveLogSubscriptions.filter(x=>x!==sub);if(!/unsupported|not supported|method not found|http client error|websocket|subscription/i.test(error?.message||""))console.warn("Live event stream interrupted; historical polling remains active.",error?.message||error)})}catch(error){if(!/unsupported|not supported|method not found|http client error|websocket|subscription/i.test(error?.message||""))console.warn("Live event stream unavailable; historical polling remains active.",error?.message||error)}};
  subscribe({address:CONFIG.contract,topics:[contractTopics]});for(const address of trackedTokenAddresses())subscribe({address,topics:[tokenTopics]});
 }catch(error){if(!/unsupported|not supported|method not found|http client error|websocket|subscription/i.test(error?.message||""))console.warn("Live event stream unavailable; historical polling remains active.",error?.message||error)}
}
function stopOptionalLiveEventSubscription(){for(const sub of liveLogSubscriptions){try{sub.unsubscribe()}catch{}}liveLogSubscriptions=[]}

async function refreshOnChainActivity(){
 const events=await syncOnChainActivity({account:wallet.account,tokenAddresses:trackedTokenAddresses()});
 const newest=events[0],key=newest?`${newest.blockNumber}:${newest.logIndex}:${newest.tx}`:"";
 if(key&&key!==lastHandledEventKey){const latestBlock=Number(newest.blockNumber),lastBlock=Number(lastHandledEventKey.split(":")[0]||0);if(latestBlock<lastBlock){await refreshSale();await refreshPaymentTokens(true,true);if(wallet.account&&wallet.chainId===CONFIG.chainId){await refreshAllPaymentBalances();await updatePaymentState(true)}if(wallet.isOwner)await refreshAdmin()}
  else{const relevant=events.filter(x=>Number(x.blockNumber)>=lastBlock);const names=new Set(relevant.map(x=>x.name));
   if(["PaymentTokenAdded","PaymentTokenRemoved","RateSet","RateRemoved","RewardSet","RewardRemoved","MinBuyToRewardSet","MinBuyToRewardRemoved"].some(x=>names.has(x))){await refreshSale();await refreshPaymentTokens(true,true);stopOptionalLiveEventSubscription();startOptionalLiveEventSubscription();if(wallet.account&&wallet.chainId===CONFIG.chainId)await updatePaymentState(true);if(wallet.isOwner)await refreshAdmin()}
   else if(["TokenPurchased","RewardGranted","NotEligible","FundsSecured","Withdrawn","Paused","Unpaused","Transfer","Approval","Approved"].some(x=>names.has(x))){await refreshSale();if(wallet.account&&wallet.chainId===CONFIG.chainId){await refreshAllPaymentBalances();await refreshSaleWalletBalance();await updatePaymentState(false)}if(wallet.isOwner)await refreshAdmin()}
  }
  if(wallet.account)await renderUserActivity();if(document.querySelector(".nav-link.active")?.dataset.view==="overview")await refreshAnalytics();lastHandledEventKey=key;
 }
 if(wallet.isOwner&&document.querySelector(".nav-link.active")?.dataset.view==="admin")renderActivity("admin-events",collapseTransactionEvents(events).slice(0,30).map(formatActivityItem),"No recent sale activity found.");
}

function bindUI(){bindAddressCopy();bindInfoTips();document.querySelectorAll(".nav-link").forEach(b=>b.addEventListener("click",()=>{showView(b.dataset.view);if(b.dataset.view==="overview"&&readReady)refreshAnalytics()}));$("wallet-button").addEventListener("click",()=>wallet.account?changeAccount():connect());$("connect-inline").addEventListener("click",connect);$("switch-chain").addEventListener("click",switchChain);$("add-amoy-network").addEventListener("click",async()=>{try{await addSaleNetwork();toast("Polygon Amoy has been added to your wallet. Use Switch to Amoy to connect to it.")}catch(error){toast(error.message||"Unable to add Polygon Amoy.",true)}});$("show-zero-balances").addEventListener("change",renderPaymentBalanceList);$("change-wallet").addEventListener("click",changeAccount);$("disconnect-wallet").addEventListener("click",disconnectLocalWallet);$("check-payment-token").addEventListener("click",checkPaymentTokenDetails);$("payment-token-check").addEventListener("change",()=>{$("payment-token-info").textContent="Select Check token to load the latest on-chain settings."});$("payment-token").addEventListener("change",async()=>{selected=selectedToken();$("pay-amount").value="";$("receive-amount").value="";$("approval-amount").value="";$("amount-slider").value=0;await updatePaymentState(true)});$("pay-amount").addEventListener("input",paymentInputChanged);$("receive-amount").addEventListener("input",receiveInputChanged);$("amount-slider").addEventListener("input",async()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt($("amount-slider").value)/1000n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";await paymentInputChanged()});$("payment-balance").addEventListener("click",async()=>{if($("payment-balance").dataset.balanceError){await updatePaymentState(true);return}if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});$("max-button").addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;$("pay-amount").value=toUnits(maxSpendableRaw(selected),selected.decimals);paymentInputChanged()});document.querySelectorAll("[data-percent]").forEach(b=>b.addEventListener("click",()=>{if(!selected||!balanceEntry(selected)||balanceEntry(selected).raw===null)return;const max=maxSpendableRaw(selected);const raw=max*BigInt(b.dataset.percent)/100n;$("pay-amount").value=raw?toUnits(raw,selected.decimals):"";$("amount-slider").value=String(Number(b.dataset.percent)*10);paymentInputChanged()}));$("buy-button").addEventListener("click",buy);$("approve-button").addEventListener("click",approveCurrent);$("approval-max").addEventListener("click",()=>{if(!selected||isNativePaymentAddress(selected.address))return;$("approval-amount").value=toUnits((1n<<256n)-1n,selected.decimals)});$("add-sale-token").addEventListener("click",()=>addSaleTokenToWallet().catch(e=>toast(e.message,true)));$("send-tokens").addEventListener("click",sendSaleTokens);$("refresh-analytics").addEventListener("click",refreshAnalytics);$("refresh-activity").addEventListener("click",async()=>{await renderUserActivity();if(wallet.account)await updatePaymentState(true)});$("refresh-admin-events").addEventListener("click",refreshAdmin);bindAdmin(refreshAdmin,()=>tokens,()=>knownAssets)}
async function boot(){
 bindUI();
 window.addEventListener("grand-sale-toast",event=>{const detail=event.detail||{};toast(detail.message||"",!!detail.error)});
 window.addEventListener("grand-sale-owner-invalidated",()=>setOwnerNav());
 window.addEventListener("grand-sale-refresh",async()=>{
  if(!readReady)return;
  if(refreshing){refreshQueued=true;return}
  refreshing=true;
  try{await Promise.all([refreshSale(),refreshPaymentTokens(true)]);if(wallet.account&&wallet.chainId===CONFIG.chainId){await updatePaymentState(true);if(wallet.isOwner){await refreshAdmin();lastAdminRefresh=Date.now()}}}
  catch(error){console.warn("Post-transaction refresh failed.",error)}finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 });
 $("contract-link").href=`${CONFIG.explorer}/address/${CONFIG.contract}`;
 $("contract-link").textContent="View contract on Polygonscan ↗";
 networkUI();
 try{await ensureWeb3Library()}catch(error){showNotice(error.message);const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);return}
 // Attach wallet listeners immediately so account/network changes are never missed
 // while the public RPC and contract metadata are initializing.
 bindWalletEvents(walletChanged);
 let walletBootstrap=Promise.resolve();
 if(window.ethereum){
  walletBootstrap=(async()=>{
   const version=walletEventVersion;
   try{
    const [accounts,chain]=await Promise.all([window.ethereum.request({method:"eth_accounts"}),window.ethereum.request({method:"eth_chainId"})]);
    if(version!==walletEventVersion)return;
    wallet.chainId=Number(chain);
    if(accounts?.length){wallet.account=accounts[0];wallet.web3=new Web3(window.ethereum)}
    networkUI();
   }catch(error){console.warn("Wallet state could not be restored automatically.",error)}
  })();
 }
 try{
  await Promise.all([initRead(),walletBootstrap]);
  readReady=true;
  try{await Promise.all([refreshSale(),refreshPaymentTokens()])}
  catch(refreshError){console.warn("Initial data refresh failed; UI will continue with available data.",refreshError)}
  refreshOnChainActivity().then(()=>{lastEventPoll=Date.now()}).catch(error=>console.warn("Initial on-chain activity sync is temporarily unavailable.",error));
  if(wallet.account)await onWalletReady();else{networkUI();renderPaymentBalanceList()}
  // Analytics is deliberately non-blocking: it can scan years of events and must
  // never hold the purchase interface behind a full-history query.
  setTimeout(async()=>{try{await refreshPaymentTokens(false,true);if(wallet.account&&wallet.chainId===CONFIG.chainId)await updatePaymentState(true)}catch(error){console.warn("Additional payment methods could not be discovered yet.",error)}},350);
 }catch(error){
  console.error("GrandSale initialization failed.",error);
  showNotice(`GrandSale could not finish connecting to Polygon Amoy: ${error.message}`);
  $("sale-status").textContent="Connection unavailable";
  $("inventory").textContent="Temporarily unavailable";
  $("sale-state").textContent="Unavailable";
  const retry=document.createElement("button");retry.type="button";retry.className="button button-outline button-small";retry.textContent="Retry";retry.addEventListener("click",()=>location.reload());$("notice").append(" ",retry);
 }
 let lastPoll=0;
 refreshTimer=setInterval(async()=>{
  if(document.hidden||refreshing||!readReady)return;
  refreshing=true;
  try{
   await refreshSale();
   if(Date.now()-lastEventPoll>45000){await refreshOnChainActivity();lastEventPoll=Date.now()}
   if(Date.now()-lastPoll>90000){await refreshPaymentTokens(false,true);lastPoll=Date.now()}
   if(wallet.account&&wallet.chainId===CONFIG.chainId){await checkOwnerRace();await updatePaymentState(true);await refreshSaleWalletBalance();if(wallet.isOwner&&Date.now()-lastAdminRefresh>90000){await refreshAdmin();lastAdminRefresh=Date.now()}}
  }catch(error){console.warn("Background refresh failed.",error)}
  finally{refreshing=false;if(refreshQueued){refreshQueued=false;window.dispatchEvent(new Event("grand-sale-refresh"))}}
 },CONFIG.pollMs);
 document.addEventListener("visibilitychange",()=>{if(!document.hidden&&readReady){refreshSale().catch(e=>console.warn(e));refreshOnChainActivity().catch(e=>console.warn("Activity sync failed.",e));if(wallet.account&&wallet.chainId===CONFIG.chainId){checkOwnerRace().catch(e=>console.warn(e));updatePaymentState(true).catch(e=>console.warn(e));refreshSaleWalletBalance().catch(e=>console.warn(e))}if(analytics&&document.querySelector(".nav-link.active")?.dataset.view==="overview")refreshAnalytics().catch(e=>console.warn(e))}});
}
boot();