import {CONFIG} from "./config.js";
import {readWeb3,inventory,deploymentBlock} from "./contract.js";

const CACHE_KEY=`grandsale.analytics.v4.${CONFIG.contract.toLowerCase()}`;
let deploymentBlockPromise=null,analyticsPromise=null;
const timestampCache=new Map();
function safeReadCache(){try{const value=JSON.parse(localStorage.getItem(CACHE_KEY)||"null");if(value&&Number.isInteger(value.lastBlock)&&Array.isArray(value.purchaseLogs)&&Array.isArray(value.rewardLogs))return value}catch{}return null}
function safeWriteCache(value){try{if(value.purchaseLogs.length+value.rewardLogs.length>12000)return;const json=JSON.stringify(value);if(json.length<3500000)localStorage.setItem(CACHE_KEY,json)}catch(error){console.warn("Analytics cache could not be saved.",error.message)}}
async function getDeploymentBlock(){if(!deploymentBlockPromise)deploymentBlockPromise=deploymentBlock();return deploymentBlockPromise}
async function fetchLogs(from,to,topic){
 const logs=[];let cursor=from,span=CONFIG.analyticsChunk;
 while(cursor<=to){
  const end=Math.min(to,cursor+span-1);
  try{logs.push(...await readWeb3.eth.getPastLogs({fromBlock:cursor,toBlock:end,address:CONFIG.contract,topics:[topic]}));cursor=end+1}
  catch(error){if(span>250){span=Math.max(250,Math.floor(span/2));continue}throw error}
 }
 return logs;
}
async function blockTimestamp(blockNumber){
 const key=String(blockNumber);if(timestampCache.has(key))return timestampCache.get(key);
 const block=await readWeb3.eth.getBlock(blockNumber);const timestamp=Number(block.timestamp);timestampCache.set(key,timestamp);return timestamp;
}
async function mapLimit(items,limit,worker){const output=new Array(items.length);let cursor=0;const runners=Array.from({length:Math.min(limit,items.length)},async()=>{while(true){const i=cursor++;if(i>=items.length)return;output[i]=await worker(items[i],i)}});await Promise.all(runners);return output}
export async function loadAnalytics(force=false){
 if(!readWeb3?.eth)throw new Error("The Polygon Amoy read provider is not ready; analytics cannot be loaded yet.");
 if(analyticsPromise)return analyticsPromise;
 analyticsPromise=(async()=>{
  const start=await getDeploymentBlock(),latest=Number(await readWeb3.eth.getBlockNumber());
  const cached=force?null:safeReadCache();
  let purchaseLogs=cached&&cached.lastBlock>=start?cached.purchaseLogs:[];
  let rewardLogs=cached&&cached.lastBlock>=start?cached.rewardLogs:[];
  let lastScanned=cached&&cached.lastBlock>=start?Math.min(cached.lastBlock,latest):start-1;
  // Verify the cached checkpoint and rewind a short safety window to recover
  // from reorganizations or caches written by older versions without hashes.
  if(cached&&cached.lastBlock>=start){
   let checkpointValid=false;
   try{const checkpoint=await readWeb3.eth.getBlock(cached.lastBlock);checkpointValid=!!(checkpoint&&cached.lastBlockHash&&checkpoint.hash===cached.lastBlockHash)}catch{}
   if(!checkpointValid){
    timestampCache.clear();
    const rewind=Math.max(start,Math.min(cached.lastBlock,latest)-100);
    purchaseLogs=purchaseLogs.filter(log=>Number(log.blockNumber)<rewind);
    rewardLogs=rewardLogs.filter(log=>Number(log.blockNumber)<rewind);
    lastScanned=rewind-1;
   }
  }
  const from=Math.max(start,lastScanned+1);
  if(from<=latest){
   try{
    const [purchases,rewards]=await Promise.all([
     fetchLogs(from,latest,readWeb3.utils.sha3("TokenPurchased(address,uint256,uint256)")),
     fetchLogs(from,latest,readWeb3.utils.sha3("RewardGranted(address,address,uint256,uint256)"))
    ]);
    purchaseLogs=purchaseLogs.concat(purchases);rewardLogs=rewardLogs.concat(rewards);lastScanned=latest;
   }catch(error){if(!cached)throw error;console.warn("Showing cached sale analytics because the latest event range is temporarily unavailable.",error.message)}
  }
  let lastBlockHash=null;
  if(lastScanned>=start){try{lastBlockHash=(await readWeb3.eth.getBlock(lastScanned))?.hash||null}catch{}}
  safeWriteCache({lastBlock:lastScanned,lastBlockHash,purchaseLogs,rewardLogs});
  const purchases=[],rewards=[];
  for(const log of purchaseLogs){
   try{const value=readWeb3.eth.abi.decodeLog([{indexed:true,name:"buyer",type:"address"},{indexed:false,name:"tokenAmount",type:"uint256"},{indexed:false,name:"paymentAmount",type:"uint256"}],log.data,log.topics.slice(1));purchases.push({kind:"purchase",buyer:value.buyer.toLowerCase(),amount:String(value.tokenAmount),paymentAmount:String(value.paymentAmount),blockNumber:Number(log.blockNumber),logIndex:Number(log.logIndex||0),tx:log.transactionHash})}
   catch(error){console.warn("A purchase event could not be decoded.",error.message)}
  }
  for(const log of rewardLogs){
   try{const value=readWeb3.eth.abi.decodeLog([{indexed:true,name:"buyer",type:"address"},{indexed:true,name:"paymentToken",type:"address"},{indexed:false,name:"tokenAmount",type:"uint256"},{indexed:false,name:"rewardAmount",type:"uint256"}],log.data,log.topics.slice(1));const reward=BigInt(value.rewardAmount);if(reward>0n)rewards.push({kind:"reward",buyer:value.buyer.toLowerCase(),amount:reward.toString(),paymentToken:value.paymentToken,blockNumber:Number(log.blockNumber),logIndex:Number(log.logIndex||0),tx:log.transactionHash})}
   catch(error){console.warn("A reward event could not be decoded.",error.message)}
  }
  const allEvents=[...purchases,...rewards].sort((a,b)=>a.blockNumber-b.blockNumber||a.logIndex-b.logIndex),uniqueBlocks=[...new Set(allEvents.map(x=>x.blockNumber))];
  const timestampPairs=await mapLimit(uniqueBlocks,8,async block=>[block,await blockTimestamp(block)]),timestampMap=new Map(timestampPairs);
  const buyers=new Map(),daily=new Map();let distributed=0n,rewardTotal=0n;
  for(const item of allEvents){
   const amount=BigInt(item.amount),day=new Date(timestampMap.get(item.blockNumber)*1000).toISOString().slice(0,10);
   distributed+=amount;if(item.kind==="reward")rewardTotal+=amount;
   buyers.set(item.buyer,(buyers.get(item.buyer)||0n)+amount);daily.set(day,(daily.get(day)||0n)+amount);item.day=day;item.timestamp=timestampMap.get(item.blockNumber);
  }
  const current=await inventory();
  return {purchaseCount:purchases.length,rewardCount:rewards.length,rewardTotal:rewardTotal.toString(),sold:distributed.toString(),buyers:[...buyers].sort((a,b)=>a[1]>b[1]?-1:a[1]<b[1]?1:0).slice(0,10),daily:[...daily].sort((a,b)=>a[0].localeCompare(b[0])),inventory:current,parsed:allEvents};
 })();
 try{return await analyticsPromise}finally{analyticsPromise=null}
}
