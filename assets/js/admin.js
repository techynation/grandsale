import {CONFIG} from "./config.js";
import {contract,tokenContract,readWeb3,saleTokenAddress,saleDecimals,saleSymbol,toUnits,fromUnits,writeContract,getTokenDecimals} from "./contract.js";
import {wallet} from "./wallet.js";
import {sendWalletTransaction} from "./transactions.js";
import {friendlyRateToRaw,rawRateToFriendly} from "./purchases.js";
export async function adminCall(method,...args){
 if(!wallet.account||!wallet.web3||wallet.chainId!==CONFIG.chainId)throw new Error("Connect the owner wallet to Polygon Amoy first.");
 const currentOwner=await contract.methods.owner().call();
 if(currentOwner.toLowerCase()!==wallet.account.toLowerCase()){wallet.isOwner=false;window.dispatchEvent(new Event("grand-sale-owner-invalidated"));throw new Error("This wallet is no longer the sale owner. Owner access has been closed.")}
 wallet.isOwner=true;
 return sendWalletTransaction(writeContract(wallet.web3).methods[method](...args),{from:wallet.account,web3:wallet.web3,expectedChainId:wallet.chainId});
}
function option(value,label){const o=document.createElement("option");o.value=value;o.textContent=label;return o}
function byAddress(items,address){return items.find(x=>x.address.toLowerCase()===String(address||"").toLowerCase())}
async function settledInBatches(items,size,worker){const results=[];for(let i=0;i<items.length;i+=size)results.push(...await Promise.allSettled(items.slice(i,i+size).map(worker)));return results}
export async function populateAdmin(tokens,knownAssets=tokens){
 const list=document.getElementById("admin-payment-list");list.replaceChildren();
 if(!tokens.length){const empty=document.createElement("div");empty.className="empty-state";empty.textContent="No accepted payment tokens found.";list.append(empty)}
 for(const token of tokens){const row=document.createElement("div"),name=document.createElement("span"),address=document.createElement("code");row.className="admin-item";name.textContent=`${token.symbol} · ${token.name}`;address.textContent=token.address;address.dataset.copyAddress=token.address;address.title="Double-click or press and hold for 2 seconds to copy";row.append(name,address);list.append(row)}
 const selects={"rate-token":tokens,"reward-token":tokens,"remove-payment-token":tokens};
 for(const [id,items] of Object.entries(selects)){
  const select=document.getElementById(id),prior=select.value;select.replaceChildren(option("","Select payment token"));
  for(const token of items)select.append(option(token.address,`${token.symbol} · ${token.name}`));
  if(byAddress(items,prior))select.value=prior;
 }
 const [pausedResult,minResult]=await Promise.allSettled([contract.methods.paused().call(),contract.methods.minBuyToReward().call()]);
 if(pausedResult.status!=="fulfilled")throw new Error("The sale status could not be read.");
 const paused=!!pausedResult.value,min=minResult.status==="fulfilled"?minResult.value:null;
 document.getElementById("admin-paused").textContent=paused?"Sale is paused":"Sale is active";
 document.getElementById("pause-button").classList.toggle("hidden",paused);
 document.getElementById("unpause-button").classList.toggle("hidden",!paused);
 document.getElementById("min-buy-hint").textContent=min===null?"Current minimum is unavailable on this contract version.":`Current minimum: ${Number(toUnits(min,saleDecimals)).toLocaleString()} ${saleSymbol}`;
 await updateRateHint(tokens);updateRewardHint(tokens);
 await populateWithdraw(tokens,knownAssets);
}
async function updateRateHint(tokens){
 const address=document.getElementById("rate-token").value,t=byAddress(tokens,address);
 if(!t){document.getElementById("rate-current").textContent="Choose a payment token to view its current rate.";return}
 const friendly=rawRateToFriendly(t.rate,t.decimals,saleDecimals);
 document.getElementById("rate-current").textContent=`Current rate: ${friendly} ${saleSymbol} per 1 ${t.symbol}`;
 if(document.activeElement!==document.getElementById("rate-value"))document.getElementById("rate-value").value=friendly;
}
function updateRewardHint(tokens){
 const address=document.getElementById("reward-token").value,t=byAddress(tokens,address);
 document.getElementById("reward-current").textContent=t?`Current reward: ${t.reward||0}%`:"Choose a payment token to view its reward.";
 if(t&&document.activeElement!==document.getElementById("reward-value"))document.getElementById("reward-value").value=String(t.reward||0);
}
async function populateWithdraw(tokens,knownAssets){
 const select=document.getElementById("withdraw-token"),prior=select.value;
 select.replaceChildren(option("","Select asset to withdraw"));
 const assets=[{address:CONFIG.native,symbol:"POL",name:"Native POL balance",decimals:CONFIG.nativeDecimals,native:true},...knownAssets.filter(t=>!t.internalOnly&&t.address.toLowerCase()!==CONFIG.nativeSystemToken.toLowerCase()),{address:saleTokenAddress,symbol:saleSymbol,name:"Sale token",decimals:saleDecimals}];
 const unique=[...new Map(assets.map(a=>[a.address.toLowerCase(),a])).values()];
 const balances=await settledInBatches(unique,4,async asset=>{
  const raw=asset.native?await readWeb3.eth.getBalance(CONFIG.contract):await tokenContract(asset.address).methods.balanceOf(CONFIG.contract).call();
  return {asset,raw};
 });
 for(const result of balances){
  if(result.status!=="fulfilled"){console.warn("A treasury asset balance could not be read.",result.reason);continue}
  const {asset,raw}=result.value;if(BigInt(raw)<=0n)continue;
  select.append(option(asset.address,`${asset.symbol} · ${Number(toUnits(raw,asset.decimals)).toLocaleString(undefined,{maximumSignificantDigits:3})} available`));
 }
 if([...select.options].some(o=>o.value.toLowerCase()===String(prior).toLowerCase()))select.value=prior;
}
export function bindAdmin(refresh,tokensGetter,allAssetsGetter=tokensGetter){
 const bind=(id,method,args,after)=>document.getElementById(id).addEventListener("click",async event=>{
  const button=event.currentTarget;if(button.disabled)return;button.disabled=true;const original=button.textContent;button.textContent="Please wait…";
  try{
   const values=await args();if(!values)return;
   const labels={pause:"Pause the sale",unpause:"Resume the sale",addPaymentToken:"Add payment token",removePaymentToken:"Remove payment token",setRate:"Update payment rate",removeRate:"Remove payment rate",setMinBuyToReward:"Set reward minimum",removeMinBuyToReward:"Remove reward minimum",setReward:"Set purchase reward",removeReward:"Remove purchase reward",withdraw:"Withdraw treasury assets"};
   const feeLabel="Your wallet will estimate and display the network fee before you sign.";
   const descriptions={pause:"Temporarily stop token purchases. Existing balances and owner controls remain available.",unpause:"Resume token purchases for users.",addPaymentToken:"Register this ERC-20 token as an accepted payment method. The token must be deployed on Polygon Amoy.",removePaymentToken:"Remove this token from the sale's accepted payment methods. This does not transfer or burn tokens.",setRate:"Change how many sale tokens users receive for each unit of this payment token.",removeRate:"Remove the configured exchange rate for this payment token.",setMinBuyToReward:"Set the minimum sale-token purchase amount required for reward eligibility.",removeMinBuyToReward:"Disable the minimum-purchase threshold used for reward eligibility.",setReward:"Set the reward percentage granted for eligible purchases made with this payment token.",removeReward:"Remove the reward percentage for this payment token.",withdraw:"Transfer the selected asset from the sale contract treasury to the owner wallet."};
   const addressValue=values.find(value=>typeof value==="string"&&/^0x[a-fA-F0-9]{40}$/.test(value));
   const detailRows=[["Action",labels[method]||method]];
   if(addressValue)detailRows.push(["Payment token / asset",addressValue]);
   if(method==="setRate")detailRows.push(["New rate (raw contract units)",String(values[1])]);
   if(method==="setReward")detailRows.push(["Reward percentage",`${values[1]}%`]);
   if(method==="setMinBuyToReward")detailRows.push(["Minimum purchase (raw sale-token units)",String(values[0])]);
   if(method==="withdraw")detailRows.push(["Withdrawal amount (raw units)",String(values[1])]);
   if(method==="addPaymentToken")detailRows.push(["Registration", "Token contract verified on Polygon Amoy"]);
   detailRows.push(["Sale contract",CONFIG.contract],["Network fee",feeLabel],["Network",`${CONFIG.chainName} · ${CONFIG.chainId}`]);
   const accepted=await window.grandSalePreview({title:`Review: ${labels[method]||method}`,message:descriptions[method]||"Review this owner action. The wallet will show the final transaction request and network fee before signing.",details:detailRows,confirmLabel:"Continue to wallet"});
   if(!accepted)return;
   const receipt=await adminCall(method,...values);
   await window.grandSaleShowResult("Owner transaction confirmed",`${labels[method]||method} was confirmed on-chain.`,receipt);
   if(after)await after();window.dispatchEvent(new Event("grand-sale-refresh"));
  }
  catch(error){if(window.grandSaleShowFailure)await window.grandSaleShowFailure("Owner action not completed",error);window.dispatchEvent(new CustomEvent("grand-sale-toast",{detail:{message:error.message||"Transaction failed.",error:true}}))}
  finally{button.disabled=false;button.textContent=original}
 });
 bind("pause-button","pause",()=>[]);bind("unpause-button","unpause",()=>[]);
 bind("add-payment","addPaymentToken",async()=>{const address=document.getElementById("new-payment").value.trim();if(!Web3.utils.isAddress(address)||address.toLowerCase()===CONFIG.native.toLowerCase()||address.toLowerCase()===saleTokenAddress.toLowerCase())throw new Error("Enter a valid payment-token address.");const nativePol=address.toLowerCase()===CONFIG.nativeSystemToken.toLowerCase();if(!nativePol){const code=await readWeb3.eth.getCode(address);if(!code||code==="0x"||code==="0x0")throw new Error("No token contract was found at that address on Polygon Amoy.");await getTokenDecimals(address,readWeb3,{force:true});}return [address]},async()=>{
  const address=document.getElementById("new-payment").value.trim();try{const saved=JSON.parse(localStorage.getItem("grandsale.paymentTokens")||"[]");if(!Array.isArray(saved))throw new Error("Invalid saved token list");if(!saved.some(x=>String(x).toLowerCase()===address.toLowerCase()))saved.push(address);localStorage.setItem("grandsale.paymentTokens",JSON.stringify(saved))}catch{}
 });
 bind("remove-payment","removePaymentToken",()=>{const address=document.getElementById("remove-payment-token").value;if(!address)throw new Error("Select a payment token to remove.");return [address]});
 bind("set-rate","setRate",()=>{const address=document.getElementById("rate-token").value,token=byAddress(tokensGetter(),address);if(!token)throw new Error("Select a payment token.");return [address,friendlyRateToRaw(document.getElementById("rate-value").value,token.decimals,saleDecimals)]});
 bind("remove-rate","removeRate",()=>{const address=document.getElementById("rate-token").value;if(!address)throw new Error("Select a payment token.");return [address]});
 bind("set-min-buy","setMinBuyToReward",()=>[fromUnits(document.getElementById("min-buy").value,saleDecimals).toString()]);
 bind("remove-min-buy","removeMinBuyToReward",()=>[]);
 bind("set-reward","setReward",()=>{const address=document.getElementById("reward-token").value,value=Number(document.getElementById("reward-value").value);if(!address)throw new Error("Select a payment token.");if(!Number.isInteger(value)||value<1||value>100)throw new Error("Reward must be a whole percentage from 1 to 100.");return [address,String(value)]});
 bind("remove-reward","removeReward",()=>{const address=document.getElementById("reward-token").value;if(!address)throw new Error("Select a payment token.");return [address]});
 bind("withdraw-button","withdraw",async()=>{
  const address=document.getElementById("withdraw-token").value,value=document.getElementById("withdraw-amount").value;
  if(!address)throw new Error("Select an asset.");
  const asset=address.toLowerCase()===CONFIG.native.toLowerCase()?{decimals:CONFIG.nativeDecimals,native:true}:address.toLowerCase()===saleTokenAddress.toLowerCase()?{decimals:saleDecimals}:allAssetsGetter().find(t=>t.address.toLowerCase()===address.toLowerCase());
  if(!asset)throw new Error("Token metadata unavailable.");
  const native=address.toLowerCase()===CONFIG.native.toLowerCase();
  const decimals=native?CONFIG.nativeDecimals:address.toLowerCase()===saleTokenAddress.toLowerCase()?saleDecimals:await getTokenDecimals(address,readWeb3,{force:true});
  const raw=fromUnits(value,decimals);if(raw<=0n)throw new Error("Enter an amount greater than zero.");
  const available=native?await readWeb3.eth.getBalance(CONFIG.contract):await tokenContract(address).methods.balanceOf(CONFIG.contract).call();
  if(raw>BigInt(available))throw new Error("The sale contract does not hold enough of this asset.");
  return [address,raw.toString()];
 });
 document.getElementById("rate-token").addEventListener("change",()=>updateRateHint(tokensGetter()));
 document.getElementById("reward-token").addEventListener("change",()=>updateRewardHint(tokensGetter()));
 document.getElementById("withdraw-token").addEventListener("change",()=>document.getElementById("withdraw-amount").value="");
}
