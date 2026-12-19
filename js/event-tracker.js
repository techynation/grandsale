import {CONFIG,ABI} from "./config.js";
import {readWeb3,deploymentBlock} from "./contract.js";

const KEY=`grandsale.chain-events.v2.${CONFIG.contract.toLowerCase()}`;
const REWIND=100,MAX_EVENTS=12000;
let syncPromise=null,lastSyncAt=0;
const timestampCache=new Map();
const eventAbi=ABI.filter(x=>x.type==="event");
function readCache(){try{const v=JSON.parse(localStorage.getItem(KEY)||"null");if(v&&Number.isInteger(v.lastBlock)&&Array.isArray(v.events))return v}catch{}return {lastBlock:0,lastBlockHash:null,events:[]}}
function writeCache(v){try{localStorage.setItem(KEY,JSON.stringify({...v,events:v.events.slice(-MAX_EVENTS)}))}catch(e){console.warn("On-chain activity cache could not be persisted.",e?.message||e)}}
const addrTopic=a=>`0x${String(a).toLowerCase().replace(/^0x/,"").padStart(64,"0")}`;
function decodeGrandSale(log){
 const abi=eventAbi.find(x=>{try{return readWeb3.eth.abi.encodeEventSignature(x).toLowerCase()===log.topics[0].toLowerCase()}catch{return false}});
 if(!abi)return null;
 try{const values=readWeb3.eth.abi.decodeLog(abi.inputs,log.data,log.topics.slice(1));return {name:abi.name,values:Object.fromEntries(abi.inputs.map(i=>[i.name,String(values[i.name])]))}}catch{return null}
}
function eventLabel(name,v){
 const a=v.paymentToken||v.token||"",who=v.buyer||v.owner||v.account||"";
 const map={
  PaymentTokenAdded:["Payment method added",`Payment token ${a} was accepted by the sale.`],
  PaymentTokenRemoved:["Payment method removed",`Payment token ${a} was removed from new purchases.`],
  RateSet:["Payment rate updated",`Rate ${v.rate} configured for ${a}.`],RateRemoved:["Payment rate removed",`Rate removed for ${a}.`],
  RewardSet:["Purchase reward updated",`${v.reward}% reward configured for ${a}.`],RewardRemoved:["Purchase reward removed",`Reward removed for ${a}.`],
  MinBuyToRewardSet:["Reward threshold updated",`Minimum purchase set to ${v.minBuyToReward} raw sale-token units.`],MinBuyToRewardRemoved:["Reward threshold removed","The minimum purchase threshold was removed."],
  TokenPurchased:["Token purchased",`${who} purchased ${v.tokenAmount} raw sale-token units.`],RewardGranted:["Purchase reward granted",`${who} received ${v.rewardAmount} raw reward units.`],
  NotEligible:["Reward not applicable",`${who} did not meet the reward eligibility threshold.`],FundsSecured:["Payment secured",`${v.paymentAmount} raw payment units secured for ${who}.`],
  Withdrawn:["Treasury withdrawal",`${v.amount} raw units of ${v.token} withdrawn by ${v.owner}.`],Paused:["Sale paused",`Sale paused by ${who}.`],Unpaused:["Sale resumed",`Sale resumed by ${who}.`],Approved:["Contract token approval",`${v.approver} approved ${v.amount} raw units of ${v.paymentToken}.`]
 };
 return map[name]||[name,`${who||a||"Contract"} · ${name}`];
}
async function scanRange(from,to){
 const topics=eventAbi.map(x=>readWeb3.eth.abi.encodeEventSignature(x));let cursor=from,span=CONFIG.analyticsChunk||2000,logs=[];
 while(cursor<=to){const end=Math.min(to,cursor+span-1);
  try{logs.push(...await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address:CONFIG.contract,topics:[topics]}));cursor=end+1}
  catch(error){if(span>250){span=Math.max(250,Math.floor(span/2));continue}for(const topic of topics)logs.push(...await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address:CONFIG.contract,topics:[topic]}));cursor=end+1}
 }
 return logs;
}
async function syncGrandSale(){
 const cache=readCache(),start=await deploymentBlock(),latest=Number(await readWeb3.eth.getBlockNumber()),safeHead=Math.min(Number(cache.lastBlock||0),latest);
 let from=Math.max(start,cache.lastBlock?safeHead-REWIND:start);
 if(cache.lastBlock>=start&&cache.lastBlock<=latest&&cache.lastBlockHash){try{const block=await readWeb3.eth.getBlock(cache.lastBlock);if(!block||block.hash!==cache.lastBlockHash)from=Math.max(start,safeHead-REWIND)}catch{from=Math.max(start,safeHead-REWIND)}}
 let events=cache.events.filter(x=>Number(x.blockNumber)<from);
 if(from<=latest){const logs=await scanRange(from,latest),dedupe=new Map(events.map(x=>[`${x.tx}:${x.logIndex}`,x]));
  for(const log of logs){const decoded=decodeGrandSale(log);if(!decoded)continue;const [title,detail]=eventLabel(decoded.name,decoded.values);dedupe.set(`${log.transactionHash}:${log.logIndex}`,{source:"sale",name:decoded.name,values:decoded.values,title,detail,tx:log.transactionHash,blockNumber:Number(log.blockNumber),logIndex:Number(log.logIndex||0),address:CONFIG.contract})}
  events=[...dedupe.values()];
 }
 let lastBlockHash=null;if(latest>=start){const b=await readWeb3.eth.getBlock(latest);lastBlockHash=b?.hash||null}
 writeCache({lastBlock:latest,lastBlockHash,events});return events;
}
async function scanTokenActivity(account,tokenAddresses,start,to,tokenCache){
 if(!account||start>to)return {events:tokenCache.events||[],checkpoints:tokenCache.checkpoints||{}};
 const accountTopic=addrTopic(account),transferTopic="0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef",approvalTopic=readWeb3.utils.sha3("Approval(address,address,uint256)");
 let allEvents=Array.isArray(tokenCache.events)?tokenCache.events.slice():[];const checkpoints={...(tokenCache.checkpoints||{})};
 for(const address of [...new Set(tokenAddresses.filter(Boolean).map(x=>x.toLowerCase()))]){
  const checkpoint=checkpoints[address]||{},safeHead=Math.min(Number(checkpoint.lastBlock||0),to);let from=Math.max(start,checkpoint.lastBlock?safeHead-REWIND:start);if(checkpoint.lastBlock&&checkpoint.lastBlockHash&&Number(checkpoint.lastBlock)<=to){try{const b=await readWeb3.eth.getBlock(checkpoint.lastBlock);if(!b||b.hash!==checkpoint.lastBlockHash)from=Math.max(start,safeHead-REWIND)}catch{from=Math.max(start,safeHead-REWIND)}}else if(Number(checkpoint.lastBlock)>to)from=Math.max(start,safeHead-REWIND);const retained=allEvents.filter(x=>x.address!==address||Number(x.blockNumber)<from),fresh=[];
  const queries=[{kind:"transfer-out",topics:[transferTopic,accountTopic]},{kind:"transfer-in",topics:[transferTopic,null,accountTopic]},{kind:"approval",topics:[approvalTopic,accountTopic]}];let addressFailed=false;
  for(const q of queries){let cursor=from,span=CONFIG.analyticsChunk||2000;
   while(cursor<=to){const end=Math.min(to,cursor+span-1);try{const logs=await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address,topics:q.topics});for(const log of logs){let inputs,name,title,detail;
      if(q.kind.startsWith("transfer")){name="Transfer";inputs=[{indexed:true,name:"from",type:"address"},{indexed:true,name:"to",type:"address"},{indexed:false,name:"value",type:"uint256"}];}
      else{name="Approval";inputs=[{indexed:true,name:"owner",type:"address"},{indexed:true,name:"spender",type:"address"},{indexed:false,name:"value",type:"uint256"}]}
      try{const v=readWeb3.eth.abi.decodeLog(inputs,log.data,log.topics.slice(1));if(name==="Transfer"){title="Token transfer";detail=`${v.from} → ${v.to} · ${v.value} raw units`}else{title="Token approval";detail=`${v.owner} approved ${v.spender} · ${v.value} raw units`}
       fresh.push({source:"token",name,title,detail,values:Object.fromEntries(Object.entries(v).map(([k,val])=>[k,String(val)])),tx:log.transactionHash,blockNumber:Number(log.blockNumber),logIndex:Number(log.logIndex||0),address});}catch{}}
     cursor=end+1}catch(error){if(span>250){span=Math.max(250,Math.floor(span/2));continue}console.warn(`Token activity scan failed for ${address}.`,error?.message||error);addressFailed=true;break}}
   if(addressFailed)break;
  }
  if(!addressFailed){const dedup=new Map([...retained,...fresh].map(x=>[`${x.tx}:${x.logIndex}:${x.address}`,x]));allEvents=[...dedup.values()].slice(-MAX_EVENTS);let hash=null;try{hash=(await readWeb3.eth.getBlock(to))?.hash||null}catch{}checkpoints[address]={lastBlock:to,lastBlockHash:hash}}
 }
 return {events:allEvents,checkpoints};
}
async function withTimestamps(items){const recent=items.slice(0,40),blocks=[...new Set(recent.map(x=>x.blockNumber))],missing=blocks.filter(n=>!timestampCache.has(n));const pairs=await Promise.all(missing.map(async n=>{try{const b=await readWeb3.eth.getBlock(n);return [n,Number(b.timestamp)]}catch{return [n,null]}}));for(const [n,t] of pairs)timestampCache.set(n,t);while(timestampCache.size>500)timestampCache.delete(timestampCache.keys().next().value);return items.map((x,i)=>i<40?({...x,timestamp:timestampCache.get(x.blockNumber)}):x)}
export async function syncOnChainActivity({account=null,tokenAddresses=[]}={}){
 if(syncPromise)return syncPromise;
 syncPromise=(async()=>{
  const events=await syncGrandSale(),cache=readCache();
  if(account&&tokenAddresses.length){
   const tokenKey=`${KEY}.wallet.${account.toLowerCase()}`,tokenCache=(()=>{try{return JSON.parse(localStorage.getItem(tokenKey)||"null")}catch{return null}})()||{events:[],checkpoints:{}};
   const start=await deploymentBlock(),to=Number(cache.lastBlock),tokenResult=await scanTokenActivity(account,tokenAddresses,start,to,tokenCache),tokenEvents=tokenResult.events;
   try{localStorage.setItem(tokenKey,JSON.stringify({events:tokenEvents,checkpoints:tokenResult.checkpoints}))}catch{}
   const merged=new Map(events.map(x=>[`${x.tx}:${x.logIndex}:${x.source}`,x]));for(const x of tokenEvents)merged.set(`${x.tx}:${x.logIndex}:${x.source}`,x);
   return withTimestamps([...merged.values()].sort((a,b)=>b.blockNumber-a.blockNumber||b.logIndex-a.logIndex));
  }
  return withTimestamps([...events].sort((a,b)=>b.blockNumber-a.blockNumber||b.logIndex-a.logIndex));
 })();
 try{return await syncPromise}finally{syncPromise=null;lastSyncAt=Date.now()}
}
export function eventTrackerLastSync(){return lastSyncAt}
