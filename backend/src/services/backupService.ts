import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import * as zlib from "zlib";
import { store, DatabaseSchema, TransactionalStore } from "../db/store";
import { config } from "../config";
import { encryptionKey } from "../utils/crypto";

export interface BackupEnvelope {
  version: number;
  keyId?: string;
  timestamp: number;
  checksum: string;
  compression?: "gzip";
  encoding?: "hex" | "base64";
  ivHex: string;
  authTagHex: string;
  encryptedDataHex?: string;
  encryptedDataBase64?: string;
}

export class BackupService {
  private static metadataAAD(envelope:Pick<BackupEnvelope,'version'|'keyId'|'timestamp'|'checksum'|'compression'|'encoding'>):Buffer {
    if (envelope.version === 4) {
      return Buffer.from('groupdeal:backup:v4:'+JSON.stringify([envelope.version,envelope.keyId,envelope.timestamp,envelope.checksum,envelope.compression||'gzip']));
    }
    if (envelope.compression || envelope.encoding) {
      return Buffer.from('groupdeal:backup:v3:'+JSON.stringify([envelope.version,envelope.keyId,envelope.timestamp,envelope.checksum,envelope.compression||null,envelope.encoding||null]));
    }
    return Buffer.from('groupdeal:backup:v3:'+JSON.stringify([envelope.version,envelope.keyId,envelope.timestamp,envelope.checksum]));
  }
  private static getBackupDir(source:TransactionalStore,customDir?: string): string {
    const dir = customDir || path.join(source.storageDirectory, "backups");
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true,mode:0o700 });
    }
    return dir;
  }

  private static deriveKey(): Buffer {
    return crypto.scryptSync(config.legacyEncryptionKey, "groupdeal-backup-salt-2026", 32);
  }

  /**
   * Create encrypted AES-256-GCM backup of entire database store
   */
  public static createEncryptedBackup(customDir?: string,source:TransactionalStore=store): {
    backupPath: string;
    checksum: string;
    timestamp: number;
  } {
    const dir = this.getBackupDir(source,customDir);
    const timestamp = Date.now();
    const backupPath = path.join(dir, `backup_${timestamp}_${crypto.randomUUID()}.enc`);

    const plainData = JSON.stringify(
      source.snapshot(),
      (_k, v) => (typeof v === "bigint" ? v.toString() : v)
    );

    // Compute cryptographic integrity checksum of canonical UTF-8 JSON
    const checksum = crypto.createHash("sha256").update(plainData).digest("hex");

    // Compress before AES-256-GCM encryption and encode as base64 (v3+gzip) to break the 256 MB hex ceiling (~8-12x smaller)
    const compressed = zlib.gzipSync(Buffer.from(plainData, "utf8"), { level: 6 });
    const maxEnvelopeBytes = Number(process.env.BACKUP_MAX_ENVELOPE_BYTES || 256 * 1024 * 1024);
    if (Math.ceil((compressed.length * 4) / 3) + 16384 > maxEnvelopeBytes) {
      throw new Error("Backup exceeds the supported envelope size");
    }

    // AES-256-GCM authenticated encryption
    const key = encryptionKey(config.masterEncryptionKeyId);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    cipher.setAAD(this.metadataAAD({version:3,keyId:config.masterEncryptionKeyId,timestamp,checksum,compression:"gzip",encoding:"base64"}));

    const encrypted = Buffer.concat([cipher.update(compressed), cipher.final()]);
    const authTag = cipher.getAuthTag();

    const envelope: BackupEnvelope = {
      version: 3,
      keyId: config.masterEncryptionKeyId,
      timestamp,
      checksum,
      compression: "gzip",
      encoding: "base64",
      ivHex: iv.toString("hex"),
      authTagHex: authTag.toString("hex"),
      encryptedDataBase64: encrypted.toString("base64"),
    };

    const descriptor=fs.openSync(backupPath,'wx',0o600);
    try{fs.writeFileSync(descriptor,JSON.stringify(envelope,null,2),{encoding:'utf8'});fs.fsyncSync(descriptor);}finally{fs.closeSync(descriptor);}

    source.addAuditLog("system", "operator", "BACKUP_CREATED", {
      backupPath,
      timestamp,
      checksum,
    });

    return { backupPath, checksum, timestamp };
  }

  /**
   * Read and authenticate a backup without opening or mutating the active store.
   */
  public static readEncryptedBackup(backupPath:string):{data:DatabaseSchema;timestamp:number;checksum:string;envelopeVersion:number;metadataAuthenticated:boolean;keyId:string} {
    if (!fs.existsSync(backupPath)) {
      throw new Error(`Backup file not found at: ${backupPath}`);
    }

    const maxReadBytes = Number(process.env.BACKUP_MAX_ENVELOPE_BYTES || 256 * 1024 * 1024);
    if(fs.statSync(backupPath).size>maxReadBytes)throw new Error("Backup exceeds the supported read size");
    const envelopeRaw = fs.readFileSync(backupPath, "utf8");
    const envelope: BackupEnvelope = JSON.parse(envelopeRaw);

    if (![1,2,3,4].includes(envelope.version)) throw new Error("Unsupported backup envelope version");
    if(!Number.isSafeInteger(envelope.timestamp)||envelope.timestamp<0||envelope.timestamp>8640000000000000||!/^[a-f0-9]{64}$/.test(envelope.checksum)||!/^[a-f0-9]{24}$/.test(envelope.ivHex)||!/^[a-f0-9]{32}$/.test(envelope.authTagHex))throw new Error("Malformed backup envelope");
    const isCompressedBase64 = envelope.version === 4 || (envelope.version === 3 && (envelope.compression === "gzip" || envelope.encoding === "base64" || envelope.encryptedDataBase64 !== undefined));
    if (isCompressedBase64) {
      if (envelope.compression !== "gzip" || envelope.encoding !== "base64" || typeof envelope.encryptedDataBase64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(envelope.encryptedDataBase64)) throw new Error("Malformed backup envelope");
    } else if (typeof envelope.encryptedDataHex !== "string" || !/^(?:[a-f0-9]{2})+$/.test(envelope.encryptedDataHex)) {
      throw new Error("Malformed backup envelope");
    }
    const key = envelope.version === 1 ? this.deriveKey() : encryptionKey(envelope.keyId!);
    const iv = Buffer.from(envelope.ivHex, "hex");
    const authTag = Buffer.from(envelope.authTagHex, "hex");
    const encrypted = isCompressedBase64 ? Buffer.from(envelope.encryptedDataBase64!, "base64") : Buffer.from(envelope.encryptedDataHex!, "hex");

    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    if (envelope.version === 2) decipher.setAAD(Buffer.from(`groupdeal:backup:v2:${envelope.keyId}`));
    if (envelope.version === 3 || envelope.version === 4) decipher.setAAD(this.metadataAAD(envelope));
    decipher.setAuthTag(authTag);

    const rawPlain = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    const decrypted = (isCompressedBase64 ? zlib.gunzipSync(rawPlain) : rawPlain).toString("utf8");

    // Verify cryptographic integrity checksum
    const computedChecksum = crypto.createHash("sha256").update(decrypted).digest("hex");
    if (computedChecksum !== envelope.checksum) {
      throw new Error(
        `[BACKUP CORRUPTION] Integrity check failed! Expected ${envelope.checksum}, computed ${computedChecksum}`
      );
    }

    const parsed: DatabaseSchema = JSON.parse(decrypted);
    if(!parsed||typeof parsed!=="object"||!Array.isArray(parsed.auditLogs)||!parsed.syncState||!parsed.migrationState)throw new Error("Backup database metadata is incomplete");
    const validateKeys=(value:unknown):void=>{if(value&&typeof value==="object")for(const [key,item] of Object.entries(value)){if(["__proto__","prototype","constructor"].includes(key))throw new Error("Unsafe backup record key");validateKeys(item);}};
    validateKeys(parsed);
    return {data:parsed,timestamp:envelope.timestamp,checksum:envelope.checksum,envelopeVersion:envelope.version,metadataAuthenticated:envelope.version>=3,keyId:envelope.version===1?'legacy':envelope.keyId!};
  }

  /** Restore drills produce a separate candidate. Promotion is an explicit operating procedure. */
  public static restoreEncryptedBackup(backupPath:string,target:TransactionalStore=store):{restored:boolean;timestamp:number;checksum:string} {
    if(!target.isIsolated)throw new Error("SHADOW_REQUIRED: restore into a separate database, verify it and prepare a reviewed cutover");
    const decoded=this.readEncryptedBackup(backupPath);
    target.initializeRecoverySnapshot(decoded.data);

    target.addAuditLog("system", "operator", "BACKUP_RESTORED", {
      backupPath,
      timestamp: decoded.timestamp,
      checksum: decoded.checksum,
    });

    return {
      restored: true,
      timestamp: decoded.timestamp,
      checksum: decoded.checksum,
    };
  }

  /**
   * Prune backups older than specified retention days
   */
  public static pruneBackups(maxRetentionDays = 30, customDir?: string,source:TransactionalStore=store): number {
    const dir = this.getBackupDir(source,customDir);
    const files = fs.readdirSync(dir);
    const cutoff = Date.now() - maxRetentionDays * 86400000;
    let pruned = 0;

    for (const f of files) {
      if (f.startsWith("backup_") && f.endsWith(".enc")) {
        const fullPath = path.join(dir, f);
        const stats = fs.statSync(fullPath);
        if (stats.mtimeMs < cutoff) {
          fs.unlinkSync(fullPath);
          pruned++;
        }
      }
    }
    return pruned;
  }

  /**
   * Prune startup-backups directory to retain only the most recent `keepCount` backups.
   */
  public static pruneStartupBackups(startupDir: string, keepCount = 5): number {
    if (!fs.existsSync(startupDir)) return 0;
    const entries = fs
      .readdirSync(startupDir)
      .filter((f) => f.startsWith("backup_") && f.endsWith(".enc"))
      .map((f) => {
        const fullPath = path.join(startupDir, f);
        return { fullPath, mtimeMs: fs.statSync(fullPath).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let pruned = 0;
    for (const old of entries.slice(Math.max(1, keepCount))) {
      try {
        fs.unlinkSync(old.fullPath);
        pruned++;
      } catch {
        // ignore concurrent unlink
      }
    }
    return pruned;
  }
}
