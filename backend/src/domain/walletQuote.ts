import {ethers} from 'ethers';
import {z} from 'zod';
import {ARC_WALLET_CHAIN,ARC_WALLET_CHAIN_ID,ARC_SWAP_ADAPTER,ARC_WALLET_TOKENS,arcWalletToken,parseWalletAmount,type ArcWalletToken} from '../../../shared/arcWallet.mjs';

export class WalletFlowError extends Error{constructor(public code:string,public status=409){super(code);}}
export const walletToken=z.enum(['USDC','EURC','cirBTC']);
const address=z.string().regex(/^0x[\da-fA-F]{40}$/).refine(v=>ethers.isAddress(v)&&v.toLowerCase()!==ethers.ZeroAddress).transform(v=>v.toLowerCase());
const uint=z.string().regex(/^(?:0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n),bytes=z.string().regex(/^0x(?:[\da-fA-F]{2})*$/).max(131074);
const encodedUint=z.string().regex(/^(?:0x[\da-fA-F]{1,64}|0|[1-9][0-9]{0,77})$/).refine(v=>BigInt(v)<2n**256n).transform(v=>BigInt(v).toString());
const tokenAddress=z.string().regex(/^0x[\da-fA-F]{40}$/).refine(ethers.isAddress).transform(v=>v.toLowerCase());
export const walletIntentSchema=z.discriminatedUnion('kind',[
 z.object({kind:z.literal('SEND'),recipient:address,amount:z.string().max(80)}).strict(),
 z.object({kind:z.literal('SWAP'),tokenIn:walletToken,tokenOut:walletToken,amount:z.string().max(80),slippageBps:z.number().int().min(1).max(300)}).strict(),
]);
export type WalletIntent=z.infer<typeof walletIntentSchema>;
export type WalletCall={kind:'SEND'|'APPROVE'|'SWAP';to:string;data:string;value:'0'};
export const walletErc20=new ethers.Interface(['function transfer(address recipient,uint256 amount) returns(bool)','function approve(address spender,uint256 amount) returns(bool)','function allowance(address owner,address spender) view returns(uint256)','function balanceOf(address owner) view returns(uint256)','function decimals() view returns(uint8)','event Transfer(address indexed from,address indexed to,uint256 value)','event Approval(address indexed owner,address indexed spender,uint256 value)']);
export const walletSwapAdapter=new ethers.Interface(['function execute(((address target,bytes data,uint256 value,address tokenIn,uint256 amountToApprove,address tokenOut,uint256 minTokenOut)[] instructions,(address token,address beneficiary)[] tokens,uint256 execId,uint256 deadline,bytes metadata) params,(uint8 permitType,address token,uint256 amount,bytes permitCalldata)[] tokenInputs,bytes signature) payable']);
export function readWalletIntent(input:unknown){try{const value=walletIntentSchema.parse(input);parseWalletAmount(value.amount,value.kind==='SEND'?'USDC':value.tokenIn);if(value.kind==='SWAP'&&value.tokenIn===value.tokenOut)throw Error();return value;}catch{throw new WalletFlowError('WALLET_INTENT_INVALID',400);}}
export function walletSendCall(intent:Extract<WalletIntent,{kind:'SEND'}>,principal:string):WalletCall{const actor=address.parse(principal);if(intent.recipient===actor)throw new WalletFlowError('WALLET_RECIPIENT_IS_SENDER',400);return{kind:'SEND',to:ARC_WALLET_TOKENS.USDC.address,data:walletErc20.encodeFunctionData('transfer',[intent.recipient,parseWalletAmount(intent.amount,'USDC')]),value:'0'};}
export function swapServiceRequest(intent:Extract<WalletIntent,{kind:'SWAP'}>,principal:string){return{tokenInAddress:arcWalletToken(intent.tokenIn).address,tokenInChain:ARC_WALLET_CHAIN,tokenOutAddress:arcWalletToken(intent.tokenOut).address,tokenOutChain:ARC_WALLET_CHAIN,fromAddress:address.parse(principal),toAddress:address.parse(principal),amount:parseWalletAmount(intent.amount,intent.tokenIn).toString(),slippageBps:intent.slippageBps};}
export const dexPools=[
 ['USDC','EURC','0xb3685d16aaa06361ed28377b1319136650fa9a13'],
 ['USDC','cirBTC','0x3a393047298ab65a7425119750b6d1deb9618ed0'],
 ['EURC','cirBTC','0x8710a0128e51e4302cfb343df904b4a88d482552'],
] as const;
export function dexPoolIndex(a:ArcWalletToken,b:ArcWalletToken){
 const index=dexPools.findIndex(([x,y])=>a===x&&b===y||a===y&&b===x);
 if(index<0)throw new WalletFlowError('WALLET_SWAP_QUOTE_INVALID');
 return index;
}
const instruction=z.object({target:address,data:bytes,value:encodedUint,tokenIn:address,amountToApprove:uint,tokenOut:tokenAddress,minTokenOut:uint}).strict();
const execution=z.object({instructions:z.array(instruction).min(1).max(12),tokens:z.array(z.object({token:address,beneficiary:address}).strict()).min(1).max(6),execId:encodedUint,deadline:encodedUint,metadata:bytes.max(4098)}).strict();
const fee=z.object({token:z.string().max(64),amount:uint,decimals:z.number().int().min(0).max(18).optional(),symbol:z.string().max(16).optional(),basis:z.enum(['inputAmount','estimatedAmount']).optional()});
const serviceResponse=z.object({tokenInAddress:address,tokenInChain:z.literal(ARC_WALLET_CHAIN),tokenOutAddress:address,tokenOutChain:z.literal(ARC_WALLET_CHAIN),fromAddress:address,toAddress:address,amount:uint,stopLimit:uint,estimatedAmount:uint,fees:z.object({swap:z.array(fee).max(12).optional(),provider:z.array(fee).max(12).optional(),developer:z.array(fee).max(12).optional()}).strict().optional(),config:z.unknown().optional(),correlationId:z.unknown().optional(),transaction:z.object({signature:bytes.refine(v=>/^0x[\da-fA-F]{128}(?:[\da-fA-F]{2})?$/.test(v)),executionParams:execution,gasLimit:z.string().regex(/^(?:0x[\da-fA-F]+|[0-9]+)$/).optional()}).strict()});
export type WalletSwapQuote={chainId:5042002;principal:string;tokenIn:ArcWalletToken;tokenOut:ArcWalletToken;amount:string;estimatedOut:string;minimumOut:string;slippageBps:number;requestedAt:number;expiresAt:number;deadline:number;gasFloor:string;dexPath?:ArcWalletToken[];fees:{kind:'swap'|'provider';token:ArcWalletToken;amount:string}[];approval:WalletCall;swap:WalletCall};
/** Parse only a server-fetched service response; the client cannot supply signed route data. */
export function parseWalletSwapQuote(input:unknown,intent:Extract<WalletIntent,{kind:'SWAP'}>,principal:string,now=Date.now()):WalletSwapQuote{
 try{
  const v=serviceResponse.parse(input),request=swapServiceRequest(intent,principal),p=v.transaction.executionParams,amount=BigInt(request.amount),minimum=BigInt(v.stopLimit),estimated=BigInt(v.estimatedAmount),deadline=Number(p.deadline),tokens=Object.values(ARC_WALLET_TOKENS);
  for(const field of ['tokenInAddress','tokenOutAddress','tokenInChain','tokenOutChain','fromAddress','toAddress','amount'] as const)if(v[field]!==request[field])throw Error();
  if(!Number.isSafeInteger(now)||now<0||!Number.isSafeInteger(deadline)||deadline*1000<=now+5000||deadline*1000>now+3600000||minimum<=0n||estimated<minimum||minimum<estimated*BigInt(10000-intent.slippageBps)/10000n||p.tokens.some(t=>t.beneficiary!==request.toAddress||!tokens.some(v=>v.address===t.token))||!p.tokens.some(t=>t.token===request.tokenOutAddress)||p.instructions.some(i=>i.value!=='0'||!tokens.some(t=>t.address===i.tokenIn)||i.tokenOut!==ethers.ZeroAddress&&!tokens.some(t=>t.address===i.tokenOut)||i.target===ARC_SWAP_ADAPTER))throw Error();
  const approved=p.instructions.filter(i=>i.tokenIn===request.tokenInAddress).reduce((n,i)=>n+BigInt(i.amountToApprove),0n);if(approved>amount||approved===0n||p.instructions.filter(i=>i.tokenOut===request.tokenOutAddress).reduce((n,i)=>n+BigInt(i.minTokenOut),0n)<minimum)throw Error();
  if(v.fees?.developer?.some(f=>f.amount!=='0'))throw Error();
  const fees:WalletSwapQuote['fees']=[];for(const kind of ['swap','provider'] as const)for(const f of v.fees?.[kind]??[]){const token=tokens.find(t=>t.address===f.token.toLowerCase()||t.symbol.toLowerCase()===f.token.toLowerCase());if(!token||f.decimals!==undefined&&f.decimals!==token.decimals)throw Error();fees.push({kind,token:token.symbol,amount:f.amount});}
  for(const token of tokens){const feeSpent=p.instructions.filter(i=>i.tokenIn===token.address&&i.tokenOut===ethers.ZeroAddress).reduce((n,i)=>n+BigInt(i.amountToApprove),0n),disclosed=fees.filter(f=>f.token===token.symbol).reduce((n,f)=>n+BigInt(f.amount),0n);if(feeSpent>disclosed||p.instructions.some(i=>i.tokenOut===ethers.ZeroAddress&&i.minTokenOut!=='0'))throw Error();}
  const gasFloor=BigInt(v.transaction.gasLimit??'0');if(gasFloor<21000n||gasFloor>10000000n)throw Error();
  const data=walletSwapAdapter.encodeFunctionData('execute',[p,[{permitType:0,token:request.tokenInAddress,amount,permitCalldata:'0x'}],v.transaction.signature]);
  return{chainId:ARC_WALLET_CHAIN_ID,principal:request.fromAddress,tokenIn:intent.tokenIn,tokenOut:intent.tokenOut,amount:request.amount,estimatedOut:v.estimatedAmount,minimumOut:v.stopLimit,slippageBps:intent.slippageBps,requestedAt:now,expiresAt:Math.min(now+60000,deadline*1000),deadline,gasFloor:gasFloor.toString(),fees,approval:{kind:'APPROVE',to:request.tokenInAddress,data:walletErc20.encodeFunctionData('approve',[ARC_SWAP_ADAPTER,amount]),value:'0'},swap:{kind:'SWAP',to:ARC_SWAP_ADAPTER,data,value:'0'}};
 }catch(e){if(e instanceof WalletFlowError)throw e;throw new WalletFlowError('WALLET_SWAP_QUOTE_INVALID',503);}
}
