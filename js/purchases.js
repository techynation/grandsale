import {CONFIG,isNativePaymentAddress} from "./config.js";
import {fromUnits,toUnits,saleDecimals,saleSymbol,tokenContract,writeContract} from "./contract.js";
import {wallet,allowance,approve} from "./wallet.js";
import {sendWalletTransaction} from "./transactions.js";

// Contract quote: raw sale output = raw payment amount * raw rate.
export async function quote(amount,token){
 const raw=fromUnits(amount,token.decimals);
 const rate=BigInt(token.rate||0);
 if(rate<=0n)throw new Error("This payment token does not currently have a sale rate.");
 const output=raw*rate;
 return {paymentRaw:raw.toString(),outputRaw:output.toString(),output:toUnits(output,saleDecimals)};
}
export function paymentForSaleAmount(amount,token){
 const desired=fromUnits(amount,saleDecimals);
 const rate=BigInt(token.rate||0);
 if(rate<=0n)throw new Error("This payment token does not currently have a sale rate.");
 // Round up so the requested sale-token amount is not underfunded.
 const raw=(desired+rate-1n)/rate;
 return toUnits(raw,token.decimals);
}
export function friendlyRateToRaw(value,paymentDecimals,saleTokenDecimals){
 const human=String(value).trim();
 if(!/^\d+(\.\d*)?$/.test(human)||Number(human)<=0)throw new Error("Enter a valid rate greater than zero.");
 const [whole,frac=""]=human.split(".");
 if(frac.length>saleTokenDecimals)throw new Error(`Rate supports up to ${saleTokenDecimals} decimal places.`);
 const saleRaw=BigInt(whole+frac.padEnd(saleTokenDecimals,"0"));
 const paymentScale=10n**BigInt(paymentDecimals);
 const denominator=paymentScale;
 if(saleRaw%denominator!==0n)throw new Error("This rate cannot be represented exactly with the selected token decimals.");
 return (saleRaw/denominator).toString();
}
export function rawRateToFriendly(raw,paymentDecimals,saleTokenDecimals){
 const n=BigInt(raw||0)*10n**BigInt(paymentDecimals);
 const d=10n**BigInt(saleTokenDecimals);
 const whole=n/d,rem=n%d;
 if(!rem)return whole.toString();
 return `${whole}.${rem.toString().padStart(saleTokenDecimals,"0").replace(/0+$/ ,"")}`;
}
export async function approvePayment(token,amount){if(isNativePaymentAddress(token.address))throw new Error("Native POL does not require token approval.");const raw=fromUnits(amount,token.decimals);if(raw<=0n)throw new Error("Approval amount must be greater than zero.");return approve(token,raw);}
export async function purchase(amount,token){
 if(!wallet.account||wallet.chainId!==CONFIG.chainId||!wallet.web3)throw new Error("Connect your wallet to Polygon Amoy before purchasing.");
 const q=await quote(amount,token);
 const write=writeContract(wallet.web3);
 if(isNativePaymentAddress(token.address))return sendWalletTransaction(write.methods.buyWithNative(),{from:wallet.account,value:q.paymentRaw,web3:wallet.web3,expectedChainId:wallet.chainId});
 const t=tokenContract(token.address,wallet.web3);
 const allow=BigInt(await t.methods.allowance(wallet.account,CONFIG.contract).call());
 if(allow<BigInt(q.paymentRaw))throw new Error("Insufficient allowance. Approve this payment token first.");
 return sendWalletTransaction(write.methods.buyWithToken(token.address,q.paymentRaw),{from:wallet.account,web3:wallet.web3,expectedChainId:wallet.chainId});
}
