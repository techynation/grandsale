import {CONFIG,isNativePaymentAddress} from "./config.js";
import {tokenContract,contract,readWeb3} from "./contract.js";
import {sendWalletTransaction} from "./transactions.js";
export const wallet={web3:null,account:null,chainId:null,isOwner:false};
let listenersBound=false;
export function chainLabel(id){const names={1:"Ethereum Mainnet",5:"Goerli",10:"Optimism",56:"BNB Smart Chain",137:"Polygon",80001:"Polygon Mumbai",80002:"Polygon Amoy",8453:"Base",42161:"Arbitrum One",11155111:"Sepolia"};return names[Number(id)]||`Unsupported network · Chain ${id??"—"}`}
export async function connectWallet(){
 if(!window.ethereum)throw new Error("MetaMask or a compatible wallet was not detected. Install or enable your wallet, then reload this page.");
 let accounts;
 try{accounts=await window.ethereum.request({method:"eth_requestAccounts"})}
 catch(error){if(/extension context invalidated|context invalidated/i.test(error?.message||""))throw new Error("The wallet extension context expired. Reload this dApp tab, unlock MetaMask, then connect again.");throw error}
 if(!accounts?.length)throw new Error("No wallet account was returned.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function changeWallet(){
 if(!window.ethereum)throw new Error("No injected wallet was found.");
 // MetaMask owns account selection. Re-requesting eth_accounts permission opens
 // its account chooser; the dApp must never attempt to select or derive accounts.
 try{await window.ethereum.request({method:"wallet_requestPermissions",params:[{eth_accounts:{}}]})}
 catch(error){if(error.code!==-32601)throw error;await window.ethereum.request({method:"eth_requestAccounts"})}
 const accounts=await window.ethereum.request({method:"eth_accounts"});if(!accounts?.length)throw new Error("No wallet account was selected. Choose an account in your wallet and retry.");
 wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;return wallet.account;
}
export async function addSaleNetwork(){
 if(!window.ethereum)throw new Error("Install or enable a compatible wallet before adding Polygon Amoy.");
 await window.ethereum.request({method:"wallet_addEthereumChain",params:[{chainId:CONFIG.chainHex,chainName:CONFIG.chainName,nativeCurrency:{name:"POL",symbol:"POL",decimals:CONFIG.nativeDecimals},rpcUrls:CONFIG.rpcs||[CONFIG.rpc],blockExplorerUrls:[CONFIG.explorer]}]});
 return true;
}
export async function switchToSaleNetwork(){
 if(!window.ethereum)throw new Error("Connect a compatible wallet first.");
 try{await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]})}
 catch(error){
  if(error.code!==4902)throw error;
  await addSaleNetwork();
  // Adding a chain does not guarantee that the wallet switched to it.
  await window.ethereum.request({method:"wallet_switchEthereumChain",params:[{chainId:CONFIG.chainHex}]});
 }
 const actual=Number(await window.ethereum.request({method:"eth_chainId"}));
 if(actual!==CONFIG.chainId)throw new Error(`Your wallet is still connected to chain ${actual}. Please select Polygon Amoy and retry.`);
 wallet.chainId=actual;wallet.web3=new Web3(window.ethereum);return true;
}
export async function verifyOwner(){
 let result=false;
 if(wallet.account&&wallet.chainId===CONFIG.chainId&&contract){
  try{const owner=await contract.methods.owner().call();result=owner.toLowerCase()===wallet.account.toLowerCase()}catch{result=false}
 }
 wallet.isOwner=result;
 return result;
}
export function resetWallet(){wallet.account=null;wallet.chainId=null;wallet.isOwner=false;wallet.web3=null}
export function bindWalletEvents(onChange){
 if(!window.ethereum||typeof window.ethereum.on!=="function"||listenersBound)return;
 listenersBound=true;
 window.ethereum.on("accountsChanged",async accounts=>{
  try{
   if(!accounts?.length)resetWallet();
   else{wallet.account=accounts[0];wallet.chainId=Number(await window.ethereum.request({method:"eth_chainId"}));wallet.web3=new Web3(window.ethereum);wallet.isOwner=false}
   await onChange("account");
  }catch(error){console.warn("Wallet account change could not be processed.",error)}
 });
 window.ethereum.on("chainChanged",async id=>{
  try{wallet.chainId=Number(id);wallet.web3=new Web3(window.ethereum);wallet.isOwner=false;await onChange("chain")}
  catch(error){console.warn("Wallet network change could not be processed.",error)}
 });
}
export async function paymentBalance(token){
 if(!wallet.account)throw new Error("Connect your wallet to view balances.");
 if(wallet.chainId!==CONFIG.chainId)throw new Error(`Switch your wallet to ${CONFIG.chainName} to view this balance.`);
 if(!readWeb3)throw new Error("The Polygon Amoy balance service is not ready.");
 if(isNativePaymentAddress(token.address))return readWeb3.eth.getBalance(wallet.account);
 return tokenContract(token.address,readWeb3).methods.balanceOf(wallet.account).call();
}
export async function allowance(token){
 if(isNativePaymentAddress(token.address))return null;
 if(!wallet.account||wallet.chainId!==CONFIG.chainId)throw new Error("Connect to Polygon Amoy to check token approval.");
 return tokenContract(token.address,readWeb3).methods.allowance(wallet.account,CONFIG.contract).call();
}
export async function approve(token,amount){
 if(isNativePaymentAddress(token.address))throw new Error("Native POL does not require ERC-20 approval.");
 if(!wallet.account||wallet.chainId!==CONFIG.chainId||!wallet.web3)throw new Error("Connect your wallet to Polygon Amoy before approving tokens.");
 const instance=tokenContract(token.address,wallet.web3);
 const sendOptions={from:wallet.account,web3:wallet.web3,expectedChainId:wallet.chainId,fallbackGas:150000};
 const sendApprove=value=>sendWalletTransaction(instance.methods.approve(CONFIG.contract,value.toString()),sendOptions);
 try{return await sendApprove(amount)}
 catch(error){
  const message=String(error?.message||"");
  if(!/non.?zero.{0,30}allowance|allowance.{0,30}non.?zero|zero first|must reset/i.test(message))throw error;
  const current=BigInt(await instance.methods.allowance(wallet.account,CONFIG.contract).call());
  if(current===0n)throw error;
  await sendApprove(0n);
  return sendApprove(amount);
 }
}