import {CONFIG,ABI,ERC20_ABI} from "./config.js";
export let readWeb3, contract, saleToken, saleTokenAddress, saleDecimals=null, saleSymbol="TEST", saleName="Sale token";
const DECIMALS_CACHE_KEY="grandsale.tokenDecimals.v1";
function decimalsCache(){try{const value=JSON.parse(localStorage.getItem(DECIMALS_CACHE_KEY)||"{}");return value&&typeof value==="object"?value:{}}catch{return {}}}
function saveDecimalsCache(cache){try{localStorage.setItem(DECIMALS_CACHE_KEY,JSON.stringify(cache))}catch{}}
function validDecimals(value){const n=Number(value);if(!Number.isInteger(n)||n<0||n>36)throw new Error("The token returned invalid decimal precision.");return n}
export async function getTokenDecimals(address,web3=readWeb3,{force=false}={}){
 if(!web3)throw new Error("The on-chain token metadata provider is unavailable.");
 if(!Web3.utils.isAddress(address))throw new Error("Cannot load decimals for an invalid token address.");
 const chain=Number(await web3.eth.getChainId()),key=`${chain}:${address.toLowerCase()}`,cache=decimalsCache();
 if(!force&&Number.isInteger(cache[key])&&cache[key]>=0&&cache[key]<=36)return cache[key];
 const value=validDecimals(await new web3.eth.Contract(ERC20_ABI,address).methods.decimals().call());
 cache[key]=value;saveDecimalsCache(cache);return value;
}
let discoveredTokenAddresses=null,discoveredTokenAt=0,tokenRowsCache=null,tokenRowsAt=0,discoveryPromise=null;

// Web3.js 1.x callback provider with bounded RPC failover.
class FailoverRpcProvider {
  constructor(urls){
    this.urls=[...new Set((urls||[]).filter(Boolean))];
    if(!this.urls.length) throw new Error("No Polygon Amoy RPC endpoints are configured.");
    this.activeIndex=0;
    this.timeoutMs=5000;
  }
  async requestRpc(payload){
    const errors=[];
    for(let offset=0;offset<this.urls.length;offset++){
      const index=(this.activeIndex+offset)%this.urls.length,url=this.urls[index];
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),this.timeoutMs);
      try{
        const response=await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(payload),cache:"no-store",signal:controller.signal});
        if(!response.ok) throw new Error(`HTTP ${response.status}`);
        const body=await response.json();
        if(!body||typeof body!=="object"||(!("result" in body)&&!("error" in body)))throw new Error("Invalid JSON-RPC response");
        const rpcError=body.error;
        const retryable=rpcError&&(rpcError.code===-32005||rpcError.code===-32603||/rate.?limit|temporar|unavailable|timeout|internal error|busy/i.test(rpcError.message||""));
        if(retryable)throw new Error(rpcError.message||"RPC provider temporarily unavailable");
        this.activeIndex=index;
        return body;
      }catch(error){errors.push(`${url}: ${error.name==="AbortError"?"request timed out":error.message||error}`)}
      finally{clearTimeout(timer)}
    }
    throw new Error("Polygon Amoy is taking too long to respond. Please retry in a moment. "+errors.join(" | "));
  }
  send(payload,callback){this.requestRpc(payload).then(result=>callback(null,result),error=>callback(error))}
  sendAsync(payload,callback){this.send(payload,callback)}
  supportsSubscriptions(){return false}
}

export async function initRead(){
  readWeb3=new Web3(new FailoverRpcProvider(CONFIG.rpcs||[CONFIG.rpc]));
  const chain=Number(await readWeb3.eth.getChainId());
  if(chain!==CONFIG.chainId)throw new Error(`The configured read service is on chain ${chain}, not ${CONFIG.chainName} (${CONFIG.chainId}).`);
  // The configured GrandSale deployment is trusted; do not gate initialization on bytecode or deployment-receipt verification.
  contract=new readWeb3.eth.Contract(ABI,CONFIG.contract);
  const required=["owner","token","paused","minBuyToReward","rates","rewards","buyWithToken","buyWithNative"];
  for(const name of required)if(!contract.methods[name])throw new Error(`The configured ABI is missing the required ${name} method.`);
  saleTokenAddress=await contract.methods.token().call();
  if(!Web3.utils.isAddress(saleTokenAddress))throw new Error("The sale contract returned an invalid sale-token address.");
  if(CONFIG.saleTokenReference&&saleTokenAddress.toLowerCase()!==CONFIG.saleTokenReference.toLowerCase())throw new Error("The live GrandSale contract points to a different sale token than the configured deployment reference. Purchases have been disabled to prevent incorrect estimates.");
  saleToken=new readWeb3.eth.Contract(ERC20_ABI,saleTokenAddress);
  const [decimals,symbol,name]=await Promise.allSettled([getTokenDecimals(saleTokenAddress,readWeb3,{force:true}),saleToken.methods.symbol().call(),saleToken.methods.name().call()]);
  if(decimals.status!=="fulfilled")throw new Error("Unable to verify the sale token's on-chain decimal precision. Amount calculations and transactions are disabled until it can be read.");
  saleDecimals=decimals.value;
  if(symbol.status==="fulfilled"&&symbol.value)saleSymbol=String(symbol.value);
  if(name.status==="fulfilled"&&name.value)saleName=String(name.value);
  return {contract,saleToken};
}
export async function refreshSaleTokenMetadata(){
 if(!saleToken)throw new Error("The sale-token contract is not initialized.");
 const [name,symbol,decimals]=await Promise.allSettled([saleToken.methods.name().call(),saleToken.methods.symbol().call(),getTokenDecimals(saleTokenAddress,readWeb3,{force:true})]);
 if(name.status==="fulfilled"&&String(name.value).trim())saleName=String(name.value);
 if(symbol.status==="fulfilled"&&String(symbol.value).trim())saleSymbol=String(symbol.value);
 if(decimals.status==="fulfilled")saleDecimals=decimals.value;
 if(name.status!=="fulfilled"||symbol.status!=="fulfilled"||decimals.status!=="fulfilled")throw new Error("One or more sale-token metadata fields could not be refreshed.");
 return {name:saleName,symbol:saleSymbol,decimals:saleDecimals};
}
export function tokenContract(address,web3=readWeb3){if(!web3)throw new Error("The network connection is not ready.");return new web3.eth.Contract(ERC20_ABI,address)}
export function writeContract(web3){if(!web3)throw new Error("Connect a wallet before submitting a transaction.");return new web3.eth.Contract(ABI,CONFIG.contract)}

function readRemembered(){
  const values=[];
  for(const key of ["grandsale.paymentTokens","grandsale.discoveredPaymentTokens"]){
    try{const parsed=JSON.parse(localStorage.getItem(key)||"[]");if(Array.isArray(parsed))values.push(...parsed)}catch{}
  }
  return [...new Set(values.filter(a=>typeof a==="string"&&Web3.utils.isAddress(a)))];
}
async function discoverTokenAddresses(force=false,includeHistory=true){
  const remembered=readRemembered();
  if(includeHistory&&discoveredTokenAddresses===null&&!force){
    try{const cached=JSON.parse(localStorage.getItem("grandsale.discoveredPaymentTokens")||"null");if(Array.isArray(cached))discoveredTokenAddresses=cached.filter(a=>typeof a==="string"&&Web3.utils.isAddress(a))}catch{}
    if(discoveredTokenAddresses!==null)discoveredTokenAt=Date.now();
  }
  if(includeHistory&&(discoveredTokenAddresses===null||force||Date.now()-discoveredTokenAt>300000)){
    if(!discoveryPromise){
      discoveryPromise=(async()=>{
        try{
          const receipt=await readWeb3.eth.getTransactionReceipt(CONFIG.deploymentTx);
          if(!receipt)throw new Error("Deployment receipt is unavailable; historical token discovery was deferred.");
          const start=Number(receipt.blockNumber),latest=Number(await readWeb3.eth.getBlockNumber()),events=[];
          let cursor=start,span=2000;
          while(cursor<=latest){
            const end=Math.min(latest,cursor+span-1);
            try{events.push(...await contract.getPastEvents("PaymentTokenAdded",{fromBlock:cursor,toBlock:end}));cursor=end+1}
            catch(error){if(span>250){span=Math.max(250,Math.floor(span/2));continue}throw error}
          }
          discoveredTokenAddresses=events.map(e=>e.returnValues.paymentToken).filter(a=>typeof a==="string"&&Web3.utils.isAddress(a));
          try{localStorage.setItem("grandsale.discoveredPaymentTokens",JSON.stringify(discoveredTokenAddresses))}catch{}
        }catch(e){discoveredTokenAddresses=discoveredTokenAddresses||[];console.warn("Payment-token history is temporarily unavailable; using known token addresses.",e.message)}
        discoveredTokenAt=Date.now();
      })().finally(()=>{discoveryPromise=null});
    }
    await discoveryPromise;
  }
  const discovered=includeHistory?(discoveredTokenAddresses||[]):(discoveredTokenAddresses||[]);
  return [...new Set([...CONFIG.candidates.map(x=>x.address),...remembered,...discovered].filter(a=>Web3.utils.isAddress(a)).map(a=>a.toLowerCase()))];
}
async function mapLimit(items,limit,worker){const output=new Array(items.length);let cursor=0;await Promise.all(Array.from({length:Math.min(limit,items.length)},async()=>{while(true){const i=cursor++;if(i>=items.length)return;output[i]=await worker(items[i],i)}}));return output}
async function inspectToken(address){
  const candidate=CONFIG.candidates.find(x=>x.address.toLowerCase()===address.toLowerCase())||{address,symbol:"TOKEN",name:"Payment token",decimals:null};
  const native=address.toLowerCase()===CONFIG.native.toLowerCase();
  let accepted=false,acceptedKnown=false,rate=null,reward=null,totalRaised=null,stateFailures=[];
  try{
    try{accepted=!!(await contract.methods.isPaymentToken(address).call());acceptedKnown=true;if(accepted){const [r,w]=await Promise.allSettled([contract.methods.rates(address).call(),contract.methods.rewards(address).call()]);if(r.status==="fulfilled")rate=r.value;else stateFailures.push("rate");if(w.status==="fulfilled")reward=w.value;else stateFailures.push("reward");}}
    catch{const legacy=await contract.methods.paymentTokens(address).call();accepted=!!(legacy.isAccepted??legacy[0]);acceptedKnown=true;rate=legacy.rate??legacy[1]??"0";reward=legacy.reward??legacy[2]??"0";totalRaised=legacy.totalRaised??legacy[3]??"0";}
  }catch(error){return {...candidate,address,acceptedKnown:false,metadataError:error.message,metaFailures:["payment settings"]}}
  if(native)return {...candidate,address,decimals:null,symbol:"POL",name:"Native POL sentinel (internal only)",accepted,acceptedKnown,rate,reward,totalRaised,metaFailures:["native decimals are protocol-defined; use the configured chain native precision"],stateFailures,internalOnly:true};
  if(address.toLowerCase()===CONFIG.nativeSystemToken.toLowerCase())return {...candidate,address,decimals:CONFIG.nativeDecimals,symbol:"POL",name:"Native POL",accepted,acceptedKnown,rate,reward,totalRaised,metaFailures:[],stateFailures,native:true};
  try{
    const code=await readWeb3.eth.getCode(address);if(!code||code==="0x"||code==="0x0")return {...candidate,address,accepted,acceptedKnown,metadataError:"No deployed token contract exists at this address on Polygon Amoy.",metaFailures:["token contract"]};
    const t=tokenContract(address),meta=await Promise.allSettled([getTokenDecimals(address,readWeb3),t.methods.symbol().call(),t.methods.name().call()]);
    const metaFailures=[];let decimals=null,symbol=null,name=null;
    if(meta[0].status==="fulfilled")decimals=meta[0].value;else metaFailures.push("decimals");
    if(meta[1].status==="fulfilled"&&String(meta[1].value).trim())symbol=String(meta[1].value);else metaFailures.push("symbol");
    if(meta[2].status==="fulfilled"&&String(meta[2].value).trim())name=String(meta[2].value);else metaFailures.push("name");
    return {...candidate,address,decimals,symbol,name,accepted,acceptedKnown,rate,reward,totalRaised,metaFailures,stateFailures,metadataError:metaFailures.length?`Unable to refresh ${metaFailures.join(", ")}.`:null};
  }catch(error){return {...candidate,address,accepted,acceptedKnown,rate:rate??"0",reward:reward??"0",totalRaised:totalRaised??"0",metadataError:error.message,metaFailures:["token metadata"]}}
}
export async function getKnownPaymentAssets(force=false,includeHistory=true){
  const addresses=await discoverTokenAddresses(force,includeHistory);
  return mapLimit(addresses,3,inspectToken);
}
export async function getPaymentTokens(force=false){
  if(!force&&tokenRowsCache&&Date.now()-tokenRowsAt<45000)return tokenRowsCache;
  const rows=await getKnownPaymentAssets(force);
  tokenRowsCache=rows.filter(x=>x.accepted&&!x.metadataError&&!x.internalOnly);tokenRowsAt=Date.now();
  return tokenRowsCache;
}
export function invalidatePaymentTokenCache(){tokenRowsCache=null;tokenRowsAt=0;discoveredTokenAt=0;discoveredTokenAddresses=null}
export function fmt(raw,dec=18){try{return Number(toUnits(raw,dec)).toLocaleString(undefined,{maximumSignificantDigits:3})}catch{return "—"}}
export function fromUnits(value,decimals){const input=String(value).trim();if(!/^\d+(\.\d*)?$/.test(input))throw new Error("Enter a valid amount.");const [a,b=""]=input.split(".");if(b.length>decimals)throw new Error(`Maximum ${decimals} decimal places.`);return BigInt(a+((b+"0".repeat(decimals)).slice(0,decimals)))}
export function toUnits(raw,decimals){const n=BigInt(String(raw)),base=10n**BigInt(decimals),whole=n/base,fraction=(n%base).toString().padStart(decimals,"0").replace(/0+$/ ,"");return fraction?`${whole}.${fraction}`:String(whole)}
export async function inventory(){return saleToken.methods.balanceOf(CONFIG.contract).call()}
export async function saleState(){const [paused,owner,min]=await Promise.all([contract.methods.paused().call(),contract.methods.owner().call(),contract.methods.minBuyToReward().call()]);return {paused,owner,min}}
export async function deploymentBlock(){if(!readWeb3?.eth)throw new Error("The Polygon Amoy read provider is not initialized yet. Analytics will retry when the connection is ready.");const receipt=await readWeb3.eth.getTransactionReceipt(CONFIG.deploymentTx);if(!receipt)throw new Error("Deployment transaction receipt unavailable; analytics cannot safely determine the deployment block.");return Number(receipt.blockNumber)}
