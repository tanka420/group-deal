import {config} from '../config';
/** Email operations grants are limited to verified Circle email sessions on Arc Testnet. */
export function canReviewDemoRights(
 user: {email?:unknown;emailVerified?:unknown;loginMethod?:unknown}|undefined,
 session?: {loginMethod?:unknown;realm?:unknown}
): boolean {
 const emails = (process.env.TESTNET_DEMO_REVIEWER_EMAILS ?? '').split(',').map(value => value.trim().toLowerCase()).filter(Boolean);
 const sessionMethod = session !== undefined ? session.loginMethod : user?.loginMethod;
 return config.arcChainId === 5042002 && config.publicAppUrl === 'https://testnet.groupdeal.tech'
  && session?.realm !== 'ADMIN'
  && sessionMethod === 'CIRCLE_EMAIL' && user?.emailVerified === true
  && typeof user.email === 'string' && emails.includes(user.email.toLowerCase());
}
