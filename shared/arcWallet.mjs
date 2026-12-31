// Relay Testnet depository. Accept only depositNative(sender, orderId).
export const NATIVE_DEPOSIT='0x5feab8db4534f9f7e2669bb260c57a01ad1c12e3';
export function nativeCall(p){
 const networks=['Ethereum_Sepolia','Base_Sepolia'];
 if(!networks.includes(p.network)||!networks.includes(p.destination)||p.network===p.destination||
    !/^0x[0-9a-f]{40}$/.test(p.sender)||!/^0x[0-9a-f]{64}$/.test(p.orderId)||!BigInt(p.orderId)||
    !/^[1-9][0-9]{0,35}$/.test(p.amount))throw Error('BRIDGE_NATIVE_INVALID');
 return {to:NATIVE_DEPOSIT,value:'0x'+BigInt(p.amount).toString(16),data:'0x49290c1c'+p.sender.slice(2).padStart(64,'0')+p.orderId.slice(2)};
}

// Uniswap v3 SwapRouter02 and QuoterV2 on the three Sepolia networks.
// Use a deadline-bound multicall, wrap native input and unwrap output directly to the signer.
export const ETH_ROUTES=Object.freeze({
 Ethereum_Sepolia:Object.freeze({router:'0x3bfa4769fb09eefc5a80d6e87c3b9c650f7ae48e',quoter:'0xed1f6473345f45b75f8179591dd5ba1888cf2fb3',weth:'0xfff9976782d46cc05630d1f6ebab18b2324d6b14'}),
 Base_Sepolia:Object.freeze({router:'0x94cc0aac535ccdb3c01d6787d6413c739ae12bc4',quoter:'0xc5290058841028f1614f3a6f0f5816cad0df5e27',weth:'0x4200000000000000000000000000000000000006'}),
 Arbitrum_Sepolia:Object.freeze({router:'0x101f443b4d1b059569d643917553c771e1b9663e',quoter:'0x2779a0cc1c3e0e44d2542ec3e79e3864ae93ef0b',weth:'0x980b62da83eff3d4576c647993b0c1d7faf17c73'}),
});
export const ETH_ABI=Object.freeze([
 'function approve(address,uint256)',
 'function exactInputSingle((address,address,uint24,address,uint256,uint256,uint160)) payable returns(uint256)',
 'function multicall(uint256,bytes[]) payable returns(bytes[])',
 'function unwrapWETH9(uint256,address) payable',
 'function refundETH() payable',
]);
export function ethSwapCall(abi,usdc,q){
 const route=Object.hasOwn(ETH_ROUTES,q.network)&&ETH_ROUTES[q.network];
 if(!route||![100,500,3000,10000].includes(q.fee)||!['ETH','USDC'].includes(q.input)||
    !['approve','swap'].includes(q.kind)||BigInt(q.amount)<=0n||BigInt(q.expected)<=0n||
    BigInt(q.minimum)!==(BigInt(q.expected)*99n+99n)/100n)throw Error('BRIDGE_SWAP_INVALID');
 const {router,weth}=route,eth=q.input==='ETH',encode=(name,args)=>abi.encodeFunctionData(name,args);
 if(q.kind==='approve'){
  if(eth)throw Error('BRIDGE_SWAP_INVALID');
  return {to:usdc.toLowerCase(),data:encode('approve',[router,q.amount]),value:'0x0'};
 }
 const swap=encode('exactInputSingle',[[eth?weth:usdc,eth?usdc:weth,q.fee,eth?q.sender:router,q.amount,q.minimum,0]]);
 const settle=eth?encode('refundETH',[]):encode('unwrapWETH9',[q.minimum,q.sender]);
 return {to:router,data:encode('multicall',[q.deadline,[swap,settle]]),value:eth?'0x'+BigInt(q.amount).toString(16):'0x0'};
}

/** Arc Testnet only. Token addresses: docs.arc.io/arc/references/contract-addresses. */
export const ARC_WALLET_CHAIN_ID=5042002;
export const ARC_WALLET_CHAIN='Arc_Testnet';
export const ARC_DEX_ROUTER='0xe27d5d256b370604f1ff060fb489c6a8e3f8a6d9';
export const ARC_DEX_SWAP_ABI='function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to,uint256 deadline) returns(uint256[] amounts)';
export function arcDexMinimum(estimated,bps){
 if(estimated<=0n||!Number.isInteger(bps)||bps<1||bps>300)throw Error('WALLET_SWAP_QUOTE_INVALID');
 return (estimated*BigInt(10000-bps)+9999n)/10000n;
}
export function arcDexArguments(q){
 const path=q.dexPath;
 if(!Array.isArray(path)||path.length<2||path.length>3||new Set(path).size!==path.length||
    path[0]!==q.tokenIn||path.at(-1)!==q.tokenOut||q.minimumOut!==arcDexMinimum(BigInt(q.estimatedOut),q.slippageBps).toString()||
    !Number.isSafeInteger(q.providerDeadline)||q.providerDeadline!==Math.floor(q.requestedAt/1000)+300)throw Error('WALLET_SWAP_QUOTE_INVALID');
 return [q.amount,q.minimumOut,path.map(symbol=>arcWalletToken(symbol).address),q.principal,q.providerDeadline];
}
export const ARC_SWAP_ADAPTER='0xbbd70b01a1cabc96d5b7b129ae1aaabdf50dd40b';
export const ARC_WALLET_TOKENS=Object.freeze({
 USDC:Object.freeze({symbol:'USDC',address:'0x3600000000000000000000000000000000000000',decimals:6}),
 EURC:Object.freeze({symbol:'EURC',address:'0x89b50855aa3be2f677cd6303cec089b5f319d72a',decimals:6}),
 cirBTC:Object.freeze({symbol:'cirBTC',address:'0xf0c4a4ce82a5746abaad9425360ab04fbba432bf',decimals:8}),
});
export function arcWalletToken(symbol){const token=Object.hasOwn(ARC_WALLET_TOKENS,symbol)?ARC_WALLET_TOKENS[symbol]:undefined;if(!token)throw Error('WALLET_TOKEN_UNSUPPORTED');return token;}
export function parseWalletAmount(value,symbol){const token=arcWalletToken(symbol);if(typeof value!=='string'||value.length>80||! /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value))throw Error('WALLET_AMOUNT_INVALID');const [whole,fraction='']=value.split('.');if(fraction.length>token.decimals)throw Error('WALLET_AMOUNT_PRECISION');const amount=BigInt(whole)*10n**BigInt(token.decimals)+BigInt(fraction.padEnd(token.decimals,'0'));if(amount<=0n||amount>=2n**256n)throw Error('WALLET_AMOUNT_INVALID');return amount;}
export function formatWalletAmount(value,symbol){const token=arcWalletToken(symbol);if(typeof value!=='bigint'||value<0n||value>=2n**256n)throw Error('WALLET_AMOUNT_INVALID');const divisor=10n**BigInt(token.decimals),fraction=(value%divisor).toString().padStart(token.decimals,'0').replace(/0+$/,'');return (value/divisor).toString()+(fraction?'.'+fraction:'');}
