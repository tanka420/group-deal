import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { config } from "../src/config";
import { store } from "../src/db/store";
import { LegacyWriterConflict } from "../src/db/rowPersistence";
import {
  encryptionKey,
  downloadHmacKey,
  encryptEntitlement,
  decryptEntitlement,
  computeTermsHash,
} from "../src/utils/crypto";
import { BackupService } from "../src/services/backupService";
import { gcUnreferencedProductImages } from "../src/services/productMediaService";
import {
  ResourceMutationService,
  resourceMutationFailure,
} from "../src/services/resourceMutationService";
import { operationalHealth } from "../src/services/operationalHealth";

async function main() {
  let passed = 0;
  const check = async (name: string, fn: () => void | Promise<void>) => {
    await fn();
    passed++;
    console.log(`✔ ${name}`);
  };

  await check("crypto: encryptionKey blocks prototype properties and separates HMAC key", () => {
    for (const bad of ["__proto__", "toString", "constructor", "valueOf"]) {
      assert.throws(() => encryptionKey(bad), /Encryption key version is unavailable/);
    }
    const encKey = encryptionKey(config.masterEncryptionKeyId);
    const hmacKey = downloadHmacKey(config.masterEncryptionKeyId);
    assert.equal(encKey.length, 32);
    assert.equal(hmacKey.length, 32);
    assert.notDeepEqual(encKey, hmacKey);
  });

  await check("crypto: v3 AAD binding enforces context while preserving v2 backwards compatibility", () => {
    const v2Cipher = encryptEntitlement("secret-v2");
    assert.ok(v2Cipher.startsWith("v2:"));
    assert.equal(decryptEntitlement(v2Cipher), "secret-v2");

    const v3Cipher = encryptEntitlement("secret-v3", undefined, "order:42");
    assert.ok(v3Cipher.startsWith("v3:"));
    assert.equal(decryptEntitlement(v3Cipher, undefined, "order:42"), "secret-v3");
    assert.throws(() => decryptEntitlement(v3Cipher, undefined, "order:43"));
    assert.throws(() => decryptEntitlement(v3Cipher));
  });

  await check("backup: Envelope v3+gzip+base64 round-trips, detects tampering, and prunes startup backups", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gd-2a-backup-"));
    try {
      const created = BackupService.createEncryptedBackup(dir);
      const raw = fs.readFileSync(created.backupPath, "utf8");
      const parsed = JSON.parse(raw);
      assert.equal(parsed.version, 3);
      assert.equal(parsed.compression, "gzip");
      assert.equal(parsed.encoding, "base64");
      assert.equal(typeof parsed.encryptedDataBase64, "string");

      const restored = BackupService.readEncryptedBackup(created.backupPath);
      assert.equal(typeof restored.data.users, "object");

      // Tamper keyId in AAD -> must fail
      const tamperedPath = path.join(dir, "tampered.enc");
      fs.writeFileSync(tamperedPath, JSON.stringify({ ...parsed, keyId: "tampered-key" }));
      assert.throws(() => BackupService.readEncryptedBackup(tamperedPath));

      // Prune startup backups keeps newest N only
      const startupDir = path.join(dir, "startup-backups");
      fs.mkdirSync(startupDir, { recursive: true });
      for (let i = 1; i <= 7; i++) {
        const fp = path.join(startupDir, `backup_000${i}.enc`);
        fs.writeFileSync(fp, "{}");
        const t = new Date(Date.now() - (10 - i) * 1000);
        fs.utimesSync(fp, t, t);
      }
      fs.writeFileSync(path.join(startupDir, "keep-me.txt"), "note");
      const pruned = BackupService.pruneStartupBackups(startupDir, 3);
      assert.equal(pruned, 4);
      const remaining = fs.readdirSync(startupDir).sort();
      assert.deepEqual(remaining, [
        "backup_0005.enc",
        "backup_0006.enc",
        "backup_0007.enc",
        "keep-me.txt",
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  await check("sqlite: hot expression indexes exist and data_version detects external legacy writes", () => {
    const dbPath = path.join(store.storageDirectory, "groupdeal.sqlite");
    const raw = new DatabaseSync(dbPath);
    try {
      const indexes = (
        raw
          .prepare("SELECT name FROM sqlite_master WHERE type='index'")
          .all() as { name: string }[]
      ).map((r) => r.name);
      for (const idx of [
        "idx_notifications_user_created",
        "idx_orders_buyer",
        "idx_orders_campaign",
        "idx_campaigns_seller_status",
        "idx_email_outbox_status_next",
        "idx_webhook_queue_status_next",
        "idx_wallet_flows_account_created",
        "idx_signer_res_scope_phase",
      ]) {
        assert.ok(indexes.includes(idx), `Missing index ${idx}`);
      }

      // Warm up data_version cache with two reads
      store.readOperationalState(Date.now());
      store.readOperationalState(Date.now());

      // External connection modifies app_state -> must immediately throw LegacyWriterConflict
      const oldRow = raw.prepare("SELECT state_json, updated_at FROM app_state WHERE id=1").get() as
        | { state_json: string; updated_at: number }
        | undefined;
      raw
        .prepare("INSERT OR REPLACE INTO app_state(id, state_json, updated_at) VALUES(1, '{}', 999999)")
        .run();
      try {
        assert.throws(() => store.readOperationalState(Date.now()), LegacyWriterConflict);
      } finally {
        if (oldRow) {
          raw
            .prepare("INSERT OR REPLACE INTO app_state(id, state_json, updated_at) VALUES(1, ?, ?)")
            .run(oldRow.state_json, oldRow.updated_at);
        } else {
          raw.prepare("DELETE FROM app_state WHERE id=1").run();
        }
      }
      // After restoring, reads succeed again
      store.readOperationalState(Date.now());
    } finally {
      raw.close();
    }
  });

  await check("sqlite: pruneExpiredTransientRecords deletes only expired records and keeps active blocks", () => {
    const now = Date.now();
    store.transaction(() => {
      store.db.walletChallenges["wc_expired"] = {
        userId: "u1",
        action: "WALLET_LOGIN",
        walletAddress: "0x0000000000000000000000000000000000000001",
        message: "m",
        expiresAt: now - 10_000,
        nonce: "n1",
        chainId: config.arcChainId,
        origin: "http://localhost:5173",
      };
      store.db.walletChallenges["wc_active"] = {
        userId: "u1",
        action: "WALLET_LOGIN",
        walletAddress: "0x0000000000000000000000000000000000000001",
        message: "m",
        expiresAt: now + 60_000,
        nonce: "n2",
        chainId: config.arcChainId,
        origin: "http://localhost:5173",
      };
      store.db.rateLimits["rl_stale"] = {
        windowStartedAt: now - 100_000_000,
        count: 2,
        lastAttemptAt: now - 90_000_000,
      };
      store.db.rateLimits["rl_blocked"] = {
        windowStartedAt: now - 100_000_000,
        count: 10,
        lastAttemptAt: now - 90_000_000,
        blockedUntil: now + 60_000,
      };
      store.db.authSessions["sess_old"] = {
        id: "s1",
        userId: "u1",
        kind: "MANAGED",
        loginMethod: "CIRCLE_EMAIL",
        issuedAt: now - 20 * 86_400_000,
        expiresAt: now - 10 * 86_400_000,
        createdAt: now - 20 * 86_400_000,
        lastActivityAt: now - 20 * 86_400_000,
        state: "REVOKED",
      };
    });
    const res = store.pruneExpiredTransientRecords(now);
    assert.ok(res.pruned >= 3);
    assert.equal(store.db.walletChallenges["wc_expired"], undefined);
    assert.ok(store.db.walletChallenges["wc_active"]);
    assert.equal(store.db.rateLimits["rl_stale"], undefined);
    assert.ok(store.db.rateLimits["rl_blocked"]);
    assert.equal(store.db.authSessions["sess_old"], undefined);
  });

  await check("productMedia: gcUnreferencedProductImages removes only old unreferenced images", () => {
    const now = Date.now();
    const refId = "img_" + "a".repeat(64);
    const oldOrphanId = "img_" + "b".repeat(64);
    const newOrphanId = "img_" + "c".repeat(64);
    store.transaction(() => {
      store.db.productImages ||= {};
      store.db.productImages[refId] = {
        id: refId,
        sellerId: "seller_1",
        mimeType: "image/png",
        byteLength: 10,
        width: 1,
        height: 1,
        sha256: "a".repeat(64),
        dataBase64: "AAAA",
        createdAt: now - 172_800_000,
      };
      store.db.productImages[oldOrphanId] = {
        id: oldOrphanId,
        sellerId: "seller_1",
        mimeType: "image/png",
        byteLength: 10,
        width: 1,
        height: 1,
        sha256: "b".repeat(64),
        dataBase64: "AAAA",
        createdAt: now - 172_800_000,
      };
      store.db.productImages[newOrphanId] = {
        id: newOrphanId,
        sellerId: "seller_1",
        mimeType: "image/png",
        byteLength: 10,
        width: 1,
        height: 1,
        sha256: "c".repeat(64),
        dataBase64: "AAAA",
        createdAt: now - 1000,
      };
      store.db.productVersions["pv_gc_1"] = {
        id: "pv_gc_1",
        productId: "p_gc_1",
        sellerId: "seller_1",
        version: 1,
        title: "GC Test",
        description: "desc",
        category: "Software",
        vendor: "Vendor",
        thumbnailUrl: `/api/product-images/${refId}`,
        media: [],
        requirements: [],
        supportPolicy: "",
        licenseVersionId: "lv_gc_1",
        contentHash: "0x" + "1".repeat(64),
        createdAt: now,
      };
    });
    const removed = gcUnreferencedProductImages(86_400_000);
    assert.equal(removed, 1);
    assert.ok(store.db.productImages?.[refId]);
    assert.equal(store.db.productImages?.[oldOrphanId], undefined);
    assert.ok(store.db.productImages?.[newOrphanId]);
  });

  await check("resourceMutation: blocks restricted seller and enforces seller quota (413)", () => {
    const now = Date.now();
    const sellerId = "usr_res_quota_seller";
    const licenseContent = {
      edition: "Pro",
      seatsPerUnit: 1,
      usageScope: "COMMERCIAL" as const,
      durationDays: 365,
      activationWindowDays: 30,
      regions: ["GLOBAL"],
      transferable: false,
      supportDays: 30,
      usageTerms: "Standard commercial software license terms.",
    };
    const licenseHash = computeTermsHash({ schema: "GroupDealLicenseV1", ...licenseContent });
    const productContent = {
      title: "Quota Test Product",
      description: "Valid description for quota testing in batch 2A.",
      category: "Software",
      vendor: "QuotaVendor",
      thumbnailUrl: "https://example.com/thumb.png",
      media: [],
      requirements: ["None"],
      supportPolicy: "Email support",
    };
    const versionHash = computeTermsHash({
      schema: "GroupDealProductV1",
      ...productContent,
      licenseContentHash: licenseHash,
    });

    store.transaction(() => {
      store.db.users[sellerId] = {
        id: sellerId,
        email: "quota-seller@example.com",
        createdAt: now,
        roles: ["buyer", "seller"],
        activeWallet: "0x0000000000000000000000000000000000000099",
        accountAccess: {
          version: 1,
          revision: 1,
          restricted: true,
          sellerEnabled: true,
          updatedAt: now,
          updatedBy: "op_1",
          reason: "Under compliance review",
        },
      };
      store.db.products["prod_q1"] = {
        id: "prod_q1",
        sellerId,
        status: "DRAFT",
        latestVersionId: "pv_q1",
        createdAt: now,
      };
      store.db.licenseVersions["lv_q1"] = {
        id: "lv_q1",
        productId: "prod_q1",
        ...licenseContent,
        contentHash: licenseHash,
        createdAt: now,
      };
      store.db.productVersions["pv_q1"] = {
        id: "pv_q1",
        productId: "prod_q1",
        sellerId,
        version: 1,
        ...productContent,
        licenseVersionId: "lv_q1",
        contentHash: versionHash,
        createdAt: now,
      };
    });

    let errRestricted: any;
    try {
      ResourceMutationService.upload(
        sellerId,
        "pv_q1",
        "guide.txt",
        "text/plain",
        Buffer.from("hello world"),
        { commandId: "cmd_restricted_1" }
      );
    } catch (e) {
      errRestricted = e;
    }
    assert.ok(errRestricted);
    let capturedStatus = 0;
    let capturedBody: any = null;
    const mockRes = {
      status(code: number) {
        capturedStatus = code;
        return { json(body: any) { capturedBody = body; } };
      },
    };
    resourceMutationFailure(mockRes, errRestricted);
    assert.equal(capturedStatus, 403);
    assert.equal(capturedBody.error, "ACCOUNT_NEW_ACTIONS_RESTRICTED");

    // Unrestrict seller and seed 64 MB existing resources to trigger 413 quota
    store.transaction(() => {
      store.db.users[sellerId].accountAccess!.restricted = false;
      store.db.resources["res_huge_seed"] = {
        id: "res_huge_seed",
        sellerId,
        productVersionId: "pv_q1",
        fileName: "big.zip",
        mimeType: "application/zip",
        sha256: "f".repeat(64),
        byteLength: 64 * 1024 * 1024,
        encryptedPayload: "v2:dummy",
        createdAt: now,
      };
    });

    let errQuota: any;
    try {
      ResourceMutationService.upload(
        sellerId,
        "pv_q1",
        "guide2.txt",
        "text/plain",
        Buffer.from("overflow byte"),
        { commandId: "cmd_quota_exceeded_1" }
      );
    } catch (e) {
      errQuota = e;
    }
    assert.ok(errQuota);
    resourceMutationFailure(mockRes, errQuota);
    assert.equal(capturedStatus, 413);
    assert.equal(capturedBody.error, "RESOURCE_QUOTA_EXCEEDED");
  });

  await check("operationalHealth: respects reconciliationStaleToleranceBlocks", () => {
    const now = Date.now();
    const blockHash = "0x" + "ab".repeat(32);
    const storage: any = {
      revision: 1,
      sync: { lastIndexedBlock: 100, lastIndexedBlockHash: blockHash, lastSyncTimestamp: now },
      email: { counts: { QUEUED: 0, PROCESSING: 0, SENT: 0, RETRY: 0, DLQ: 0, CANCELLED: 0 }, overdueCount: 0, expiredLeases: 0, unknownCount: 0, invalidScheduleCount: 0 },
      webhook: { counts: { QUEUED: 0, PROCESSING: 0, COMPLETED: 0, FAILED: 0, DLQ: 0 }, overdueCount: 0, expiredLeases: 0, unknownCount: 0, invalidScheduleCount: 0 },
    };
    const indexer: any = {
      running: true,
      attempts: 1,
      failures: 0,
      consecutiveFailures: 0,
      headBlock: 103,
      headObservedAt: now - 1000,
      lastAttemptAt: now - 1000,
      lastSuccessAt: now - 1000,
    };
    const rec: any = {
      latest: {
        observedAt: now - 1000,
        status: "HEALTHY",
        severity: "NONE",
        blockNumber: 100,
        blockHash,
        projectionBlock: 100,
        headBlockNumber: 102,
        completeProof: true,
        discrepancyCount: 0,
      },
      unresolvedDiscrepancy: false,
    };

    const origTolerance = config.reconciliationStaleToleranceBlocks;
    try {
      (config as any).reconciliationStaleToleranceBlocks = 0;
      const strictView = operationalHealth(storage, indexer, rec, now);
      assert.ok(strictView.alerts.some((a) => a.code === "RECONCILIATION_STALE"));

      (config as any).reconciliationStaleToleranceBlocks = 5;
      const tolerantView = operationalHealth(storage, indexer, rec, now);
      assert.ok(!tolerantView.alerts.some((a) => a.code === "RECONCILIATION_STALE"));
    } finally {
      (config as any).reconciliationStaleToleranceBlocks = origTolerance;
    }
  });

  console.log(`\nALL ${passed} BATCH 2A TESTS PASSED`);
}

main().catch((err) => {
  console.error("BATCH 2A TEST FAILED:", err);
  process.exit(1);
});
