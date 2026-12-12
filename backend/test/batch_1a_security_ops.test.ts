import assert from 'node:assert/strict';
import express from 'express';
import { ethers } from 'ethers';
import { config } from '../src/config';
import { store } from '../src/db/store';
import { SessionService } from '../src/services/sessionService';
import { AuthService } from '../src/services/authService';
import { ProductService } from '../src/services/productService';
import { SellerIdentityService } from '../src/services/sellerIdentityService';
import { resolvePublicSellerId } from '../src/services/publicSellerIdentity';
import { authRouter } from '../src/routes/authRoutes';
import { demoOperationsRouter } from '../src/routes/demoOperationsRoutes';
import { createBridgeRouter } from '../src/routes/bridgeRoutes';
import { publicRouter } from '../src/routes/publicRoutes';

async function main() {
  assert.ok(store.isIsolated, 'Test must run against an isolated store');

  // 1. PRAGMA busy_timeout = 5000 and idle store.save() does not bump storage_revision
  const sqlite = (store as any).sqlite;
  const timeoutRow = sqlite.prepare('PRAGMA busy_timeout').get() as { timeout?: number; busy_timeout?: number };
  assert.equal(timeoutRow.timeout ?? timeoutRow.busy_timeout, 5000, 'PRAGMA busy_timeout must be 5000');

  const revBefore = (sqlite.prepare('SELECT revision FROM storage_revision WHERE id=1').get() as { revision: number }).revision;
  store.save();
  store.save();
  const revAfter = (sqlite.prepare('SELECT revision FROM storage_revision WHERE id=1').get() as { revision: number }).revision;
  assert.equal(revAfter, revBefore, 'Idle store.save() must not bump storage_revision');
  console.log('PASS PRAGMA busy_timeout=5000 and zero idle fsync bump');

  // 2. Scoped wallet auth syncs unique_users table
  const wallet = ethers.Wallet.createRandom();
  const chal = AuthService.issueWalletLoginChallenge(wallet.address, 'http://localhost:5173');
  const sig = await wallet.signMessage(chal.challengeMessage);
  const login = AuthService.verifyWalletLogin(wallet.address, sig, chal.challengeMessage, chal.nonce);
  const uniqueRow = sqlite.prepare('SELECT user_id, wallet FROM unique_users WHERE user_id = ?').get(login.user.id) as { user_id: string; wallet: string } | undefined;
  assert.equal(uniqueRow?.user_id, login.user.id);
  assert.equal(uniqueRow?.wallet, wallet.address.toLowerCase());
  console.log('PASS unique_users synced on scoped wallet registration');

  // 3. Username squatting prevention (usr_* prefix and existing userId collision) + case-insensitive alias resolution
  store.transaction(() => {
    store.db.users['collision_target'] = {
      id: 'collision_target',
      email: 'target@example.test',
      roles: ['buyer'],
      activeWallet: null,
      createdAt: Date.now(),
    };
  });
  const sellerProof = SessionService.authenticate(login.token);
  assert.throws(() => SellerIdentityService.username(sellerProof, { username: 'usr_123456', expectedRevision: 0 }));
  assert.throws(() => SellerIdentityService.username(sellerProof, { username: 'collision_target', expectedRevision: 0 }), /SELLER_USERNAME_UNAVAILABLE/);
  const setRes = SellerIdentityService.username(sellerProof, { username: 'my_valid_shop', expectedRevision: 0 });
  assert.equal(setRes.identity.username, 'my_valid_shop');
  assert.equal(resolvePublicSellerId('MY_VALID_SHOP'), login.user.id);
  assert.equal(resolvePublicSellerId('my_valid_shop'), login.user.id);
  console.log('PASS seller username blocks usr_* and existing userId, resolves alias case-insensitively');

  // 4. Demo operations session loginMethod check, demo_reviewer audit role, and /api/auth/me capability flag
  const prevChainId = config.arcChainId;
  const prevAppUrl = config.publicAppUrl;
  const prevEmails = process.env.TESTNET_DEMO_REVIEWER_EMAILS;
  Object.assign(config, { arcChainId: 5042002, publicAppUrl: 'https://testnet.groupdeal.tech' });
  process.env.TESTNET_DEMO_REVIEWER_EMAILS = 'demo-reviewer@example.test';
  try {
    store.transaction(() => {
      store.db.users['demo_rev'] = {
        id: 'demo_rev',
        email: 'demo-reviewer@example.test',
        emailVerified: true,
        loginMethod: 'CIRCLE_EMAIL',
        roles: ['buyer'],
        activeWallet: null,
        createdAt: Date.now(),
      };
      store.db.users['demo_seller'] = {
        id: 'demo_seller',
        email: 'demo-seller@example.test',
        emailVerified: true,
        loginMethod: 'CIRCLE_EMAIL',
        roles: ['buyer', 'seller'],
        activeWallet: null,
        createdAt: Date.now(),
      };
      store.db.users['admin_op'] = {
        id: 'admin_op',
        email: 'admin-op@example.test',
        roles: ['buyer', 'operator'],
        activeWallet: config.operatorAddress,
        createdAt: Date.now(),
      };
    });

    const circleToken = SessionService.issue(store.db.users['demo_rev'], 'CIRCLE_EMAIL');
    const evmSessionForCircleUser = SessionService.issue(store.db.users['demo_rev'], 'EVM_WALLET');
    const adminToken = SessionService.issue(store.db.users['admin_op'], 'EVM_WALLET', 'ADMIN');

    const product = ProductService.createVersion('demo_seller', {
      title: 'Demo Audit Fixture',
      description: 'Fixture product',
      category: 'software',
      vendor: 'Fixture',
      thumbnailUrl: 'https://example.test/cover.png',
      media: [],
      requirements: [],
      supportPolicy: 'Policy',
      license: { edition: 'Std', seatsPerUnit: 1, usageScope: 'PERSONAL', durationDays: null, activationWindowDays: 30, regions: ['Worldwide'], transferable: false, supportDays: 30, usageTerms: 'Terms' },
    });
    const rights = ProductService.submitRights('demo_seller', product.version.id, {
      declaration: 'OWNER',
      declarationText: 'Owner fixture',
      evidenceRefs: ['https://example.test/proof'],
    });

    const app = express();
    app.use(express.json());
    app.use('/api/auth', authRouter);
    app.use('/api/admin-auth', authRouter);
    app.use('/api/demo-operations', demoOperationsRouter);
    app.use('/api/bridge', createBridgeRouter({ database: store, origins: ['http://localhost:5173'] }));
    app.use('/api/v1', publicRouter);
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>(r => server.once('listening', r));
    const base = 'http://127.0.0.1:' + (server.address() as any).port;

    try {
      // EVM session for Circle user must be denied on demo-operations and not get capability flag
      const meEvm = await (await fetch(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + evmSessionForCircleUser } })).json() as any;
      assert.equal(meEvm.capabilities?.demoOperationsReviewer, undefined);
      const deniedEvm = await fetch(base + '/api/demo-operations/rights', { headers: { Authorization: 'Bearer ' + evmSessionForCircleUser } });
      assert.equal(deniedEvm.status, 403);

      // Circle session gets capability flag and can review with role='demo_reviewer'
      const meCircle = await (await fetch(base + '/api/auth/me', { headers: { Authorization: 'Bearer ' + circleToken } })).json() as any;
      assert.equal(meCircle.capabilities?.demoOperationsReviewer, true);
      const revRes = await fetch(base + '/api/demo-operations/rights/' + rights.id + '/review', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + circleToken, 'Content-Type': 'application/json' },
        body: JSON.stringify({ decision: 'APPROVED', reason: 'Checked', validUntil: Math.floor(Date.now() / 1000) + 86400 }),
      });
      assert.equal(revRes.status, 200);
      const latestAudit = store.db.auditLogs.find(a => a.action === 'RIGHTS_REVIEWED' && a.details?.rightsId === rights.id);
      assert.equal(latestAudit?.role, 'demo_reviewer');

      // ADMIN realm session blocked on /api/bridge/*
      const bridgeAdmin = await fetch(base + '/api/bridge/current?recipient=0x0000000000000000000000000000000000000001', {
        headers: { Authorization: 'Bearer ' + adminToken, Origin: 'http://localhost:5173' },
      });
      assert.equal(bridgeAdmin.status, 403);

      // Case-insensitive path guard on /api/auth/Operator/Enrollment
      const caseBypass = await fetch(base + '/api/auth/Operator/Enrollment', {
        headers: { Authorization: 'Bearer ' + circleToken },
      });
      assert.equal(caseBypass.status, 403);

      console.log('PASS demoOperations sessionMethod/audit role, ADMIN bridge block, and case-insensitive authRoutes');
    } finally {
      await new Promise<void>(r => server.close(() => r()));
    }
  } finally {
    Object.assign(config, { arcChainId: prevChainId, publicAppUrl: prevAppUrl });
    if (prevEmails === undefined) delete process.env.TESTNET_DEMO_REVIEWER_EMAILS;
    else process.env.TESTNET_DEMO_REVIEWER_EMAILS = prevEmails;
  }

  console.log('ALL BATCH 1A CHECKS PASSED');
}

main().catch(e => {
  console.error(e);
  process.exitCode = 1;
}).finally(() => {
  try { store.close(); } catch {}
});
