import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ethers } from 'ethers';
import { store, TransactionalStore } from '../src/db/store';
import { config } from '../src/config';
import { AuthService } from '../src/services/authService';
import { SessionRegistry, SessionService } from '../src/services/sessionService';
import { SignerReservationRegistry } from '../src/services/signerReservationRegistry';
import { OperationPreparationService } from '../src/services/operationPreparationService';
import { OperationCancellationService, OperationCancellationError } from '../src/services/operationCancellationService';
import { CircleWalletService } from '../src/services/circleWalletService';
import { CIRCLE_MAX_APPROVAL_BASE_UNITS } from '../src/domain/circleTransactionPolicy';
import { OrderReviewService } from '../src/services/orderReviewService';
import { pagePublicCampaigns } from '../src/services/publicPagination';
import { WalletFlowService } from '../src/services/walletFlowService';
import { createWalletFlow } from '../src/domain/walletFlow';
import { encryptionKey } from '../src/utils/crypto';
import {
  prepareSignerAcquisition,
  readSignerReservation,
  resolveSignerOwner,
  signerReservationId,
} from '../src/domain/signerReservation';
import { HUB_ABI } from '../src/contracts/hubAbi';
import { ResourceDeliveryService } from '../src/services/resourceDeliveryService';

const initial = store.snapshot();
const hub = new ethers.Interface(HUB_ABI);
const usdc = new ethers.Interface(['function approve(address,uint256)']);
let cases = 0;

function reset() {
  const next = structuredClone(initial);
  if (store.db.signerReservations) next.signerReservations = structuredClone(store.db.signerReservations);
  store.replace(next);
}

async function check(name: string, fn: () => Promise<void> | void) {
  reset();
  await fn();
  cases++;
  console.log(`PASS ${name}`);
}

async function main() {
  assert.ok(store.isIsolated, 'Test must run in isolated local-check-temp store');

  await check('FINALIZE_AND_CANCEL_DRAFT_PREPARATION_AND_CIRCLE_POLICY', () => {
    const sellerWallet = ethers.Wallet.createRandom().address;
    const buyerWallet = ethers.Wallet.createRandom().address;
    const seller = AuthService.createCircleSession('seller-1b@example.test', 'circle-seller-1b', {
      walletId: 'wallet-seller-1b',
      address: sellerWallet,
      blockchain: 'ARC-TESTNET',
    });
    const buyer = AuthService.createCircleSession('buyer-1b@example.test', 'circle-buyer-1b', {
      walletId: 'wallet-buyer-1b',
      address: buyerWallet,
      blockchain: 'ARC-TESTNET',
    });
    store.transaction(() => {
      store.db.users[seller.user.id].roles = ['buyer', 'seller'];
      store.db.campaigns.camp_ended = {
        id: 'camp_ended',
        onchainCampaignId: 77,
        chainId: config.arcChainId,
        hubAddress: config.hubAddress.toLowerCase(),
        sellerId: seller.user.id,
        sellerPayoutWallet: sellerWallet,
        title: 'Ended Deal',
        description: 'Ready for finalize',
        category: 'dev-tools',
        thumbnailUrl: '',
        status: 'ACTIVE',
        visibility: 'PUBLIC',
        metric: 'BUYER_COUNT',
        tiers: [{ threshold: 1, price: '1000000' }],
        currentUnlockedTier: 0,
        maxPerAccount: 1,
        inventoryLimit: 10,
        durationSeconds: 3600,
        deliverySlaSeconds: 86400,
        earlyRebateEnabled: false,
        earlySlotsCount: 0,
        earlyRebateAmount: '0',
        earlyRebateBps: 0,
        platformFeeBps: 0,
        termsHash: ethers.id('ended-terms'),
        startTime: Math.floor(Date.now() / 1000) - 7200,
        endTime: Math.floor(Date.now() / 1000) - 60,
        totalBuyerCount: 1,
        totalUnitsCommitted: 1,
        totalGrossCommitted: '1000000',
        deliveryMethod: 'LICENSE_KEY',
        deliveryContentTemplate: '',
        dryRunDeliveryVerified: true,
        amendments: [],
      } as any;
      store.db.campaigns.camp_cancel = {
        ...store.db.campaigns.camp_ended,
        id: 'camp_cancel',
        onchainCampaignId: 78,
        status: 'PUBLISHED',
        endTime: Math.floor(Date.now() / 1000) + 3600,
        totalBuyerCount: 0,
        totalUnitsCommitted: 0,
        totalGrossCommitted: '0',
      } as any;
    });

    const buyerProof = SessionService.authenticate(buyer.token);
    const sellerProof = SessionService.authenticate(seller.token);

    // Anyone (buyer) can prepare FINALIZE on ended campaign
    const fin = OperationPreparationService.finalizeCampaign(
      buyer.user.id,
      'camp_ended',
      'finalize:test-1',
      buyerProof
    );
    assert.equal(fin.action, 'FINALIZE');
    assert.equal(fin.expectedFunction, 'finalizeCampaign');
    assert.equal(fin.expectedEvent, 'CampaignFinalized');

    // Reserve op and validate Circle FINALIZE_CAMPAIGN policy
    store.transaction(() => {
      store.db.operations[fin.id].phase = 'AWAITING_SIGNATURE';
    });
    assert.doesNotThrow(() =>
      CircleWalletService.validateTransactionPolicy(
        config.hubAddress,
        fin.calldata,
        { type: 'FINALIZE_CAMPAIGN', campaignId: '77' },
        buyer.user.id,
        buyerProof
      )
    );

    // Buyer CANNOT prepare CANCEL_DRAFT
    assert.throws(() =>
      OperationPreparationService.cancelDraftCampaign(
        buyer.user.id,
        'camp_cancel',
        'cancel:buyer-denied',
        buyerProof
      )
    );

    // Seller CAN prepare CANCEL_DRAFT on 0-order PUBLISHED campaign
    const cancelOp = OperationPreparationService.cancelDraftCampaign(
      seller.user.id,
      'camp_cancel',
      'cancel:seller-1',
      sellerProof
    );
    assert.equal(cancelOp.action, 'CANCEL_DRAFT');
    assert.equal(cancelOp.expectedFunction, 'cancelDraftCampaign');
    assert.equal(cancelOp.expectedEvent, 'CampaignStatusChanged');
    store.transaction(() => {
      store.db.operations[cancelOp.id].phase = 'AWAITING_SIGNATURE';
    });
    assert.doesNotThrow(() =>
      CircleWalletService.validateTransactionPolicy(
        config.hubAddress,
        cancelOp.calldata,
        { type: 'CANCEL_DRAFT_CAMPAIGN', campaignId: '78' },
        seller.user.id,
        sellerProof
      )
    );
  });

  await check('SIGNER_RESERVATION_EXCEEDS_64_RELEASED_WITHOUT_DEADLOCK', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groupdeal-1b-heavy-'));
    const wallet = ethers.Wallet.createRandom().address.toLowerCase();
    const now = Date.now();
    const db = new TransactionalStore(dir);
    let op71Id = '';
    try {
      db.db.users.heavy = { id: 'heavy', email: 'heavy@example.test', roles: ['buyer'], activeWallet: wallet, createdAt: now };
      const op71: any = {
        id: `op_${crypto.randomUUID()}`,
        userId: 'heavy',
        action: 'FINALIZE',
        resourceId: 'camp_71',
        chainId: 5042002,
        hubAddress: config.hubAddress.toLowerCase(),
        principal: wallet,
        idempotencyKey: 'heavy:fixture:71',
        payloadHash: ethers.id('heavy:71'),
        calldata: hub.encodeFunctionData('finalizeCampaign', [71]),
        intentId: 'intent:71',
        expectedFunction: 'finalizeCampaign',
        expectedEvent: 'CampaignFinalized',
        expectedEventArgs: { campaignId: 71 },
        phase: 'PREPARED',
        createdAt: now,
        updatedAt: now,
      };
      op71Id = op71.id;
      db.db.operations[op71Id] = op71;
      for (let i = 0; i < 70; i++) {
        const opId = `op_${crypto.randomUUID()}`;
        db.db.operations[opId] = {
          id: opId,
          userId: 'heavy',
          action: 'FINALIZE',
          resourceId: `camp_${i + 1}`,
          chainId: 5042002,
          hubAddress: config.hubAddress.toLowerCase(),
          principal: wallet,
          idempotencyKey: `heavy:fixture:${i}`,
          payloadHash: ethers.id(`heavy:${i}`),
          calldata: hub.encodeFunctionData('finalizeCampaign', [i + 1]),
          intentId: `intent:${i}`,
          expectedFunction: 'finalizeCampaign',
          expectedEvent: 'CampaignFinalized',
          expectedEventArgs: { campaignId: i + 1 },
          phase: 'PROJECTED',
          txHash: ethers.id(`tx:${i}`),
          createdAt: now - 100000 + i,
          updatedAt: now - 90000 + i,
        } as any;
      }
      db.save();
    } finally {
      db.close();
    }
    // Insert 70 RELEASED historical signerReservations directly into SQLite before reopening store
    const sql = new DatabaseSync(path.join(dir, 'groupdeal.sqlite'));
    try {
      const insert = sql.prepare('INSERT INTO domain_records(collection,record_key,record_json) VALUES(?,?,?)');
      const ops = sql.prepare("SELECT record_key,record_json FROM domain_records WHERE collection='operations'").all() as any[];
      let idx = 0;
      for (const row of ops) {
        const op = JSON.parse(row.record_json);
        if (op.id === op71Id) continue;
        const owner = resolveSignerOwner({ kind: 'HUB_OPERATION', operationId: op.id }, op)!;
        const resId = signerReservationId(owner);
        const rec = readSignerReservation({
          version: 1,
          id: resId,
          accountId: 'heavy',
          chainId: 5042002,
          principal: wallet,
          purpose: owner.purpose,
          bindingHash: owner.bindingHash,
          createdAt: now - 100000 + idx,
          revision: 1,
          phase: 'RELEASED',
          completion: {
            hash: op.txHash,
            nonce: String(idx++),
            blockNumber: '0x64',
            blockHash: ethers.id('b100'),
            finalizedBlock: { number: '0xc8', hash: ethers.id('b200') },
            receiptStatus: 1,
            checkedAt: now - 90000 + idx,
          },
        });
        insert.run('signerReservations', resId, JSON.stringify(rec));
      }
    } finally {
      sql.close();
    }
    const reopened = new TransactionalStore(dir);
    try {
      const sessions = new SessionRegistry(reopened);
      const proof = sessions.authenticate(sessions.issue(reopened.db.users.heavy, 'EVM_WALLET'));
      const selection = {
        actorId: 'heavy',
        sessionKey: proof.key,
        purpose: { kind: 'HUB_OPERATION' as const, operationId: op71Id },
        chainId: 5042002,
        principal: wallet,
      };
      const signerState = reopened.mutateSignerReservation(selection, s => ({ result: s.signer }));
      assert.equal(signerState.entries.length, 1, 'Only the single latest completed released reservation should load for sequential nonce continuity (not all 70)');
      const latest = signerState.entries[0].record;
      assert.equal(latest.completion?.nonce, '69');
      const latestOwner = signerState.entries[0].owner!;
      const latestHub = (latestOwner.hub ?? latestOwner.call)!;
      const plan = await prepareSignerAcquisition(signerState, proof.claims.authRecoveryContext, (async (_chainId: any, method: string, params: unknown[]) => {
        if (method === 'eth_chainId') return '0x4cef52';
        if (method === 'eth_getBlockByNumber') {
          const tag = params[0];
          if (tag === 'finalized') return { number: '0xc8', hash: ethers.id('b200') };
          if (tag === '0xc8') return { number: '0xc8', hash: ethers.id('b200') };
          if (tag === '0x64') return { number: '0x64', hash: ethers.id('b100') };
          return { number: '0xc8', hash: ethers.id('b200') };
        }
        if (method === 'eth_getTransactionByHash') return { hash: latest.completion!.hash, chainId: '0x4cef52', from: wallet, to: latestHub.to, input: latestHub.calldata, value: '0x0', nonce: '0x45', blockNumber: '0x64', blockHash: ethers.id('b100'), transactionIndex: '0x0' };
        if (method === 'eth_getTransactionReceipt') return { transactionHash: latest.completion!.hash, from: wallet, to: latestHub.to, status: '0x1', blockNumber: '0x64', blockHash: ethers.id('b100'), transactionIndex: '0x0', logs: [] };
        if (method === 'eth_getTransactionCount') return '0x46';
        throw new Error('UNEXPECTED_RPC_' + method);
      }) as any, true);
      assert.equal(plan.record.phase, 'ACTIVE');
    } finally {
      reopened.close();
    }
  });

  await check('CANCEL_UNSIGNED_RELEASES_SIGNER_AND_STAGED_LICENSE_KEYS', async () => {
    const sellerWallet = ethers.Wallet.createRandom().address.toLowerCase();
    const seller = AuthService.createCircleSession('cancel-1b@example.test', 'circle-cancel-1b', {
      walletId: 'wallet-cancel-1b',
      address: sellerWallet,
      blockchain: 'ARC-TESTNET',
    });
    const proof = SessionService.authenticate(seller.token);
    const opId = `op_${crypto.randomUUID()}`;
    const buyOpId = `op_${crypto.randomUUID()}`;
    const now = Date.now();
    store.transaction(() => {
      const deliverOp: any = {
        id: opId,
        userId: seller.user.id,
        action: 'DELIVER',
        resourceId: 'ord_stage_1',
        chainId: config.arcChainId,
        hubAddress: config.hubAddress.toLowerCase(),
        principal: sellerWallet,
        idempotencyKey: 'deliver:cancel-test',
        payloadHash: ethers.id('deliver:cancel'),
        calldata: hub.encodeFunctionData('recordDelivery', [1, 1, ethers.id('proof')]),
        intentId: 'intent:deliver-cancel',
        expectedFunction: 'recordDelivery',
        expectedEvent: 'DeliveryRecorded',
        expectedEventArgs: { campaignId: 1, orderId: 1, proofHash: ethers.id('proof') },
        phase: 'PREPARED',
        createdAt: now,
        updatedAt: now,
      };
      store.db.operations[opId] = deliverOp;
      store.db.resourceGrants.grant_staged_1 = {
        id: 'grant_staged_1',
        orderId: 'ord_stage_1',
        unitIndex: 0,
        buyerAccountId: 'buyer_x',
        buyerPrincipal: ethers.Wallet.createRandom().address,
        productVersionId: 'pv_1',
        licenseVersionId: 'lv_1',
        resourceId: 'res_1',
        licenseKeyId: 'key_1',
        seatsPerUnit: 1,
        state: 'STAGED',
        createdAt: now,
      } as any;
      store.db.licenseInventory.key_1 = {
        id: 'key_1',
        sellerId: seller.user.id,
        productVersionId: 'pv_1',
        resourceId: 'res_1',
        keyEncrypted: 'enc',
        keyFingerprint: 'a'.repeat(64),
        status: 'RESERVED',
        orderId: 'ord_stage_1',
        operationId: opId,
        createdAt: now,
      } as any;
      store.db.operations[buyOpId] = {
        ...deliverOp,
        id: buyOpId,
        idempotencyKey: 'buy:cancel-test',
        intentId: 'intent:buy-cancel',
        action: 'BUY',
        resourceId: 'camp_1',
        calldata: hub.encodeFunctionData('finalizeCampaign', [1]),
        expectedFunction: 'commitToBuy',
        expectedEvent: 'CommitmentMade',
      };
    });
    // Acquire real SignerReservation via SignerReservationRegistry then move op to AWAITING_SIGNATURE
    await new SignerReservationRegistry(store).acquire(
      proof,
      { purpose: { kind: 'HUB_OPERATION', operationId: opId }, chainId: config.arcChainId, principal: sellerWallet },
      async () => { throw new Error('NO_RPC'); }
    );
    store.transaction(() => {
      store.db.operations[opId].phase = 'AWAITING_SIGNATURE';
    });

    // BUY must refuse unsigned cancellation
    assert.throws(
      () => OperationCancellationService.cancelUnsigned(seller.user.id, buyOpId, proof),
      (e: unknown) => e instanceof OperationCancellationError && e.code === 'BUY_REQUIRES_CHAIN_EXPIRY_PROOF'
    );

    // DELIVER unsigned cancellation succeeds, releases SignerReservation & license key
    const cancelled = OperationCancellationService.cancelUnsigned(seller.user.id, opId, proof);
    assert.equal(cancelled.phase, 'EXPIRED');
    assert.equal(store.db.resourceGrants.grant_staged_1.state, 'CANCELLED');
    assert.equal(store.db.licenseInventory.key_1.status, 'AVAILABLE');
    assert.equal(store.db.licenseInventory.key_1.orderId, undefined);
    const activeRes = Object.values(store.db.signerReservations || {}).filter(r => r.phase !== 'RELEASED');
    assert.equal(activeRes.length, 0);
  });

  await check('WALLET_FLOW_CANCEL_UNSIGNED_RELEASES_SIGNER', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'groupdeal-1b-wflow-'));
    const wallet = ethers.Wallet.createRandom().address.toLowerCase();
    const recipient = ethers.Wallet.createRandom().address.toLowerCase();
    const now = Date.now();
    const db = new TransactionalStore(dir);
    let flowId = '';
    let stepId = '';
    let token = '';
    let signingRecord: any;
    try {
      db.db.users.wf = { id: 'wf', email: 'wf@example.test', roles: ['buyer'], activeWallet: wallet, createdAt: now };
      db.db.userByWallet[wallet] = 'wf';
      db.save();
      const sessions = new SessionRegistry(db);
      token = sessions.issue(db.db.users.wf, 'EVM_WALLET');
      const proof = sessions.authenticate(token);
      const erc20 = new ethers.Interface(['function transfer(address,uint256)']);
      const sendCall = {
        kind: 'SEND' as const,
        to: '0x3600000000000000000000000000000000000000',
        data: erc20.encodeFunctionData('transfer', [recipient, 1_000_000n]),
        value: '0' as const,
        fee: { gasLimit: '65000', maxFeePerGas: '1000000000', maxNetworkFee: '65000000000000' },
      };
      const record = createWalletFlow(
        'wf',
        crypto.randomUUID(),
        { kind: 'SEND', recipient, amount: '1' },
        {
          version: 1,
          kind: 'SEND',
          chainId: 5042002,
          principal: wallet,
          tokenIn: 'USDC',
          tokenOut: 'USDC',
          amount: '1000000',
          recipient,
          estimatedOut: '1000000',
          minimumOut: '1000000',
          slippageBps: 0,
          requestedAt: now - 1000,
          expiresAt: now + 59000,
          fees: [],
          calls: [sendCall],
        },
        proof.claims.authRecoveryContext,
        encryptionKey(config.masterEncryptionKeyId),
        config.masterEncryptionKeyId
      );
      signingRecord = structuredClone(record);
      signingRecord.steps[0].state = 'SIGNING';
      signingRecord.steps[0].nonce = '0';
      signingRecord.steps[0].readyAt = now;
      signingRecord.revision = 1;
      flowId = signingRecord.id;
      stepId = signingRecord.steps[0].id;
    } finally {
      db.close();
    }
    const sql = new DatabaseSync(path.join(dir, 'groupdeal.sqlite'));
    try {
      sql.prepare('INSERT INTO domain_records(collection,record_key,record_json) VALUES(?,?,?)').run('walletFlows', flowId, JSON.stringify(signingRecord));
      const owner = resolveSignerOwner({ kind: 'WALLET_WRITE', operationId: flowId, writeId: stepId }, signingRecord)!;
      const resId = signerReservationId(owner);
      const res = readSignerReservation({
        version: 1,
        id: resId,
        accountId: 'wf',
        chainId: 5042002,
        principal: wallet,
        purpose: owner.purpose,
        bindingHash: owner.bindingHash,
        createdAt: now,
        revision: 0,
        phase: 'ACTIVE',
      });
      sql.prepare('INSERT INTO domain_records(collection,record_key,record_json) VALUES(?,?,?)').run('signerReservations', resId, JSON.stringify(res));
    } finally {
      sql.close();
    }
    const reopened = new TransactionalStore(dir);
    try {
      const sessions = new SessionRegistry(reopened);
      const proof = sessions.authenticate(token);
      const wf = new WalletFlowService(reopened);
      const cancelled = await wf.cancelUnsigned(proof, flowId, stepId, { revision: 1 });
      assert.equal(cancelled.steps[0].state, 'CANCELLED');
      const activeRes = Object.values(reopened.db.signerReservations || {}).filter(r => r.phase !== 'RELEASED');
      assert.equal(activeRes.length, 0);
    } finally {
      reopened.close();
    }
  });

  await check('CIRCLE_MAX_APPROVAL_DEFAULT_AND_POLICY', () => {
    assert.ok(CIRCLE_MAX_APPROVAL_BASE_UNITS >= 100_000_000_000n, 'Default Circle max approval should be >= 100,000 USDC');
    const fiveThousandUsdc = '5000000000';
    const callOk = usdc.encodeFunctionData('approve', [config.hubAddress, BigInt(fiveThousandUsdc)]);
    assert.doesNotThrow(() =>
      CircleWalletService.validateTransactionPolicy(config.usdcAddress, callOk, {
        type: 'USDC_APPROVE',
        amount: fiveThousandUsdc,
      })
    );
    const overCap = (CIRCLE_MAX_APPROVAL_BASE_UNITS + 1n).toString();
    const callTooHigh = usdc.encodeFunctionData('approve', [config.hubAddress, BigInt(overCap)]);
    assert.throws(() =>
      CircleWalletService.validateTransactionPolicy(config.usdcAddress, callTooHigh, {
        type: 'USDC_APPROVE',
        amount: overCap,
      })
    );
  });

  await check('SELLER_CANNOT_SELF_REVIEW_OWN_ORDER', () => {
    const sellerWallet = ethers.Wallet.createRandom().address;
    const seller = AuthService.createCircleSession('selfrev-1b@example.test', 'circle-selfrev-1b', {
      walletId: 'wallet-selfrev-1b',
      address: sellerWallet,
      blockchain: 'ARC-TESTNET',
    });
    const proof = SessionService.authenticate(seller.token);
    store.transaction(() => {
      store.db.campaigns.camp_self = {
        id: 'camp_self',
        onchainCampaignId: 91,
        chainId: config.arcChainId,
        hubAddress: config.hubAddress.toLowerCase(),
        sellerId: seller.user.id,
        sellerPayoutWallet: sellerWallet,
        status: 'FINALIZED',
        title: 'Self Deal',
      } as any;
      store.db.orders.ord_self = {
        id: 'ord_self',
        onchainOrderId: 91,
        chainId: config.arcChainId,
        hubAddress: config.hubAddress.toLowerCase(),
        campaignId: 'camp_self',
        buyerAccountId: seller.user.id,
        buyerPrincipal: sellerWallet,
        deliveryStatus: 'CONFIRMED',
      } as any;
    });
    assert.throws(
      () => OrderReviewService.submit(proof, 'ord_self', { score: 5, comment: 'Great product!' }),
      (e: any) => e?.status === 403 && e?.code === 'ORDER_REVIEW_FORBIDDEN'
    );
  });

  await check('CATALOG_SEARCH_MATCHES_VI_AND_EN_CATEGORY_LABELS', () => {
    const sellerWallet = ethers.Wallet.createRandom().address;
    const sample: any = {
      id: 'camp_cat_1',
      onchainCampaignId: 99,
      chainId: config.arcChainId,
      hubAddress: config.hubAddress.toLowerCase(),
      sellerId: 'seller_cat_1',
      sellerPayoutWallet: sellerWallet,
      title: 'Minimal Tool',
      description: 'Fast utility',
      category: 'ui-design',
      status: 'ACTIVE',
      visibility: 'PUBLIC',
      metric: 'BUYER_COUNT',
      createdAt: 1000,
      startTime: 1000,
      endTime: Math.floor(Date.now() / 1000) + 3600,
      maxPerAccount: 1,
      inventoryLimit: 10,
      durationSeconds: 3600,
      deliverySlaSeconds: 86400,
      earlyRebateEnabled: false,
      earlySlotsCount: 0,
      earlyRebateAmount: '0',
      earlyRebateBps: 0,
      platformFeeBps: 0,
      termsHash: ethers.id('cat-terms'),
      tiers: [{ threshold: 1, price: '1000000' }],
      currentUnlockedTier: 0,
      totalBuyerCount: 1,
      totalUnitsCommitted: 1,
      totalGrossCommitted: '1000000',
      deliveryMethod: 'LICENSE_KEY',
      deliveryContentTemplate: '',
      dryRunDeliveryVerified: true,
      amendments: [],
    };
    store.transaction(() => {
      store.db.campaigns.camp_cat_1 = sample;
    });
    const byVi = pagePublicCampaigns([sample], { q: 'Thiết kế' });
    assert.equal(byVi.selected.length, 1);
    const byEn = pagePublicCampaigns([sample], { q: 'Design' });
    assert.equal(byEn.selected.length, 1);
  });

  // Also ensure ResourceDeliveryService.releaseStagedResourcesForCampaign releases campaign keys
  await check('RELEASE_STAGED_RESOURCES_FOR_CAMPAIGN', () => {
    const now = Date.now();
    store.transaction(() => {
      store.db.orders.ord_c1 = { id: 'ord_c1', campaignId: 'camp_c1' } as any;
      store.db.resourceGrants.g_c1 = { id: 'g_c1', orderId: 'ord_c1', state: 'STAGED', createdAt: now } as any;
      store.db.licenseInventory.k_c1 = {
        id: 'k_c1',
        status: 'RESERVED',
        orderId: 'ord_c1',
        operationId: 'op_c1',
      } as any;
    });
    const released = ResourceDeliveryService.releaseStagedResourcesForCampaign('camp_c1');
    assert.equal(released, 1);
    assert.equal(store.db.resourceGrants.g_c1.state, 'CANCELLED');
    assert.equal(store.db.licenseInventory.k_c1.status, 'AVAILABLE');
  });

  console.log(`ALL ${cases} Batch 1B lifecycle & deadlock checks PASSED`);
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
