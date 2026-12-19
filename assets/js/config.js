export const CONFIG = Object.freeze({
  chainId: 80002, chainHex: "0x13882", chainName: "Polygon Amoy", nativeDecimals:18,
  // Polygon deprecated its old public Amoy RPC on 17 July 2026.
  rpc: "https://polygon-amoy.drpc.org",
  rpcs: [
    "https://polygon-amoy.drpc.org",
    "https://polygon-amoy-bor-rpc.publicnode.com",
    "https://polygon-amoy.gateway.tenderly.co",
    "https://polygon-amoy-public.nodies.app"
  ],
  explorer: "https://amoy.polygonscan.com",
  contract: "0x87e8401519cba4a5324c5d580a4d084aa379cd91",
  deploymentTx: "0x076713622f5f27a6a2686f7f8f7ab5ecb8019036d445e0a61450dd23a223c477",
  ownerReference: "0x632AAd3786450406a7b18F0B5F3B121cC59Fee87",
  saleTokenReference: "0x9a15aca3b949b057ff7c99df82675a4e3f4b553d",
  native: "0x0000000000000000000000000000000000000000",
  nativeSystemToken: "0x0000000000000000000000000000000000001010",
  candidates: [
    {address:"0x0000000000000000000000000000000000001010",symbol:"POL",name:"Polygon Ecosystem Token",decimals:null},
    {address:"0x108a44bd8dcffd4e22024715b8b5e03943a6380b",symbol:"TEST2",name:"TEST2 payment token",decimals:null},
    {address:"0x4e52bca64a88ac1f13b65b923216649c678cb405",symbol:"TEST3",name:"TEST3 payment token",decimals:null},
    {address:"0x12ef3cc11847c308baaf7cb19b9a69d25e496dae",symbol:"NEWTEST",name:"NEWTEST payment token",decimals:null}
  ],
  analyticsChunk: 2000, pollMs: 30000
});

export const ABI = [
 {"inputs":[{"internalType":"address","name":"_token","type":"address"}],"stateMutability":"nonpayable","type":"constructor"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"address","name":"approver","type":"address"},{"indexed":false,"internalType":"address","name":"paymentToken","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"}],"name":"Approved","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"owner","type":"address"},{"indexed":false,"internalType":"uint256","name":"paymentAmount","type":"uint256"}],"name":"FundsSecured","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"uint256","name":"minBuyToReward","type":"uint256"}],"name":"MinBuyToRewardRemoved","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"uint256","name":"minBuyToReward","type":"uint256"}],"name":"MinBuyToRewardSet","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"buyer","type":"address"},{"indexed":false,"internalType":"uint256","name":"tokenAmount","type":"uint256"}],"name":"NotEligible","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"address","name":"account","type":"address"}],"name":"Paused","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"paymentToken","type":"address"}],"name":"PaymentTokenAdded","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"paymentToken","type":"address"}],"name":"PaymentTokenRemoved","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"address","name":"paymentToken","type":"address"}],"name":"RateRemoved","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"uint256","name":"rate","type":"uint256"},{"indexed":false,"internalType":"address","name":"paymentToken","type":"address"}],"name":"RateSet","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"buyer","type":"address"},{"indexed":true,"internalType":"address","name":"paymentToken","type":"address"},{"indexed":false,"internalType":"uint256","name":"tokenAmount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"rewardAmount","type":"uint256"}],"name":"RewardGranted","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"buyer","type":"address"},{"indexed":false,"internalType":"uint256","name":"tokenAmount","type":"uint256"},{"indexed":false,"internalType":"uint256","name":"paymentAmount","type":"uint256"}],"name":"TokenPurchased","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":false,"internalType":"address","name":"account","type":"address"}],"name":"Unpaused","type":"event"},
 {"anonymous":false,"inputs":[{"indexed":true,"internalType":"address","name":"token","type":"address"},{"indexed":false,"internalType":"uint256","name":"amount","type":"uint256"},{"indexed":false,"internalType":"address","name":"owner","type":"address"}],"name":"Withdrawn","type":"event"},
 {"inputs":[{"internalType":"address","name":"","type":"address"}],"name":"paymentTokens","outputs":[{"internalType":"bool","name":"isAccepted","type":"bool"},{"internalType":"uint256","name":"rate","type":"uint256"},{"internalType":"uint256","name":"reward","type":"uint256"},{"internalType":"uint256","name":"totalRaised","type":"uint256"}],"stateMutability":"view","type":"function"},
 ...["addPaymentToken(address)","approveToken(address,uint256)","buyWithNative()","buyWithToken(address,uint256)","hasMinBuyToReward(address)","isPaymentToken(address)","minBuyToReward()","owner()","pause()","paused()","rates(address)","removeMinBuyToReward()","removePaymentToken(address)","removeRate(address)","removeReward(address)","rewards(address)","setMinBuyToReward(uint256)","setRate(address,uint256)","setReward(address,uint256)","token()","unpause()","withdraw(address,uint256)"].map(sig=>{
   const [name,args=""]=sig.slice(0,-1).split("("); const types=args?args.split(","):[];
   const inputs=types.map((type,i)=>({internalType:type,name:`arg${i}`,type}));
   const outputs=["owner","token"].includes(name)?[{internalType:"address",name:"",type:"address"}]:
     ["paused","isPaymentToken","hasMinBuyToReward"].includes(name)?[{internalType:"bool",name:"",type:"bool"}]:
     ["rates","rewards","minBuyToReward"].includes(name)?[{internalType:"uint256",name:"",type:"uint256"}]:[];
   return {inputs,name,outputs,stateMutability:name==="buyWithNative"?"payable":(["buyWithToken","approveToken","addPaymentToken","pause","removeMinBuyToReward","removePaymentToken","removeRate","removeReward","setMinBuyToReward","setRate","setReward","unpause","withdraw"].includes(name)?"nonpayable":"view"),type:"function"};
 }),
 {"inputs":[],"name":"receive","outputs":[],"stateMutability":"payable","type":"receive"}
];

export const ERC20_ABI = [
 {"constant":true,"inputs":[],"name":"decimals","outputs":[{"name":"","type":"uint8"}],"type":"function"},
 {"constant":true,"inputs":[],"name":"symbol","outputs":[{"name":"","type":"string"}],"type":"function"},
 {"constant":true,"inputs":[],"name":"name","outputs":[{"name":"","type":"string"}],"type":"function"},
 {"constant":true,"inputs":[{"name":"account","type":"address"}],"name":"balanceOf","outputs":[{"name":"","type":"uint256"}],"type":"function"},
 {"constant":true,"inputs":[{"name":"owner","type":"address"},{"name":"spender","type":"address"}],"name":"allowance","outputs":[{"name":"","type":"uint256"}],"type":"function"},
 {"constant":false,"inputs":[{"name":"spender","type":"address"},{"name":"amount","type":"uint256"}],"name":"approve","outputs":[{"name":"","type":"bool"}],"type":"function"},
 {"constant":false,"inputs":[{"name":"to","type":"address"},{"name":"value","type":"uint256"}],"name":"transfer","outputs":[{"name":"","type":"bool"}],"type":"function"}
];
export function isNativePaymentAddress(address) {
  const value = String(address || "").toLowerCase();
  return value === CONFIG.native.toLowerCase() || value === CONFIG.nativeSystemToken.toLowerCase();
}
