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
