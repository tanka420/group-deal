# Review Toàn Diện GroupDeal Testnet (Baseline `f7bd372`)

- **Ngày review:** 12/12/2026
- **Nguồn đã đối chiếu:** Repo gốc `codex/arc-candidate` tại commit `f7bd3724ca1b4bc8c2f5a58fbb408600b6b76b41` (toàn bộ 5 phân hệ: `contracts`, `shared`, `backend`, `frontend`, `sdk`, `integrations`, `config`, `scripts`, `.github`).
- **Tài liệu theo dõi tiến độ:** [anti-testnet-log.md](./anti-testnet-log.md)
- **Phương pháp:** Đọc trực tiếp mã nguồn, kiểm đo kích thước asset/bundle/CSS thực tế, tính toán độ tương phản WCAG 2.1, chạy `impeccable detect --json`, đối chiếu lại lỗi lịch sử `F1`/`F2` từ review `24/10/2026`. Không đọc `.env`/secret và không chạy tác vụ ghi lên VPS/RPC live.

---

## 1. Tóm tắt mức độ sẵn sàng & 5 quyết định kiến trúc đã chốt

| Trục đánh giá | Mức tại `f7bd372` | Điểm mạnh cần giữ | Rủi ro lớn nhất cần xử lý |
| --- | --- | --- | --- |
| **1. Bảo mật** | Tốt ở lõi, **4 lỗi High** | SSRF webhook pin IP + chặn IPv6-mapped, HMAC constant-time, JWT `HS256` pin, không có XSS sink, OAuth PKCE `S256` | Thiếu `trust proxy` (DoS đăng nhập toàn sàn), `demoOperations` vượt 4 lớp operator, DoS upload/media/CRC32, contract V1 trên Testnet |
| **2. Logic & Kế toán** | Chặt ở on-chain, **3 bẫy deadlock/lifecycle** | Bảo toàn USDC chuẩn, pull-claim O(1), **F1 đã sửa** (`rowPersistence.ts:1596`, `workspaceView.ts:25`) | Thiếu luồng `finalizeCampaign`, `SignerReservation` khóa chết ví (trần 64 tx + non-BUY bỏ dở), chiếm `userId` làm username, rò rỉ license key |
| **3. Vận hành & Hạ tầng** | Nhiều lớp bảo vệ, **cấu hình cứng & lệch** | Startup manifest/reconciliation guard, backup mã hóa + OneDrive offhost, systemd sandboxing | Trần backup 256 MB vỡ sau 3 file 16 MB, hardcode `heldCount === 95` & `groupdeal.tech`, Nginx chặn cache static/ảnh, alert tự khóa sau 1 lỗi SMTP |
| **4. Hiệu năng & Tối ưu** | **Nhiều điểm nghẽn khi tăng tải** | Route-level `React.lazy`, demo cover đã nén JPEG 96% | Bão `fsync` 5s (17.280 lượt/ngày), đối soát RPC N+1 mỗi 30s, 2–4× RAM binary blob, `auditLogs` O(N²), initial JS `784 KiB` + 2 timer 250ms + re-render 2 lần/10s |
| **5. Giao diện, UX & i18n** | Thiết kế Buyer gọn (**23/40** UX, **11/20** kỹ thuật) | Màu `DESIGN.md` đạt WCAG AA (4,77–15,56:1), hướng Product Shelf rõ, `/policies/help` đầy đủ | 4 lỗi UX P0 (spinner `animate-spin` đóng băng, nút `Fund USDC` biến mất sau login, Circle reload kẹt checkout, `OTHER_USDC/CCTP` ngõ cụt), banner mobile tràn, 16+ nơi lệch múi giờ |

### 5 quyết định định hướng cho nhánh `anti/testnet-completion`
1. **Giữ SQLite (`node:sqlite`), không đổi sang PostgreSQL:** vá 5 điểm nghẽn tại chỗ (bão `fsync` 5s, `busy_timeout`, `auditLogs` append-only, tách binary blob ra ngoài RAM/JSON + backup streaming, 6 expression index + TTL sweeper).
2. **Giữ Hub V1 trên Testnet trong đợt này** (không redeploy contract Testnet để giữ nguyên lịch sử và tương thích triển khai hiện hành; các cải tiến governance cho V2.1/V3 ghi riêng).
3. **Siết chặt `demoOperations` (`TESTNET_DEMO_REVIEWER_EMAILS`):** kiểm `req.sessionProof.record.loginMethod === 'CIRCLE_EMAIL'`, ẩn khỏi `/account` user thường, lọc `cleanHttpsEvidenceUrl`, tắt trên VPS sau demo.
4. **Đóng ngõ cụt Bridge chưa hoàn thiện ở Checkout:** vô hiệu hóa chọn `OTHER_USDC → CCTP`, ẩn form Bridge chết khi không có journal cũ, đổi `import('viem/chains')` sang `viem/chains/definitions/baseSepolia` (hoặc gỡ hẳn `viem`/`@circle-fin/app-kit` nếu không còn bridge cũ cần khôi phục).
5. **Giữ nguyên nguyên tắc `DESIGN.md` (overlay banner, không viết lại toàn bộ 23 CSS một lúc):** sửa dứt điểm lỗi tràn mobile/1101–1320px và các lỗi P0/P1 UX/A11y/CSS trước, tinh gọn CSS/scripts theo đợt 2B/2C.

---

## 2. Chi tiết phát hiện Bảo mật (Security)

### Đợt 1A (P0/P1 — Sửa ngay)
1. **[HIGH] DoS đăng nhập toàn sàn do thiếu Express `trust proxy` sau Nginx**
   - Vị trí: [backend/src/index.ts](../backend/src/index.ts) (`:38-55`), [backend/src/middleware/publicRateLimit.ts](../backend/src/middleware/publicRateLimit.ts) (`:4-17`), [backend/src/domain/circleAuthentication.ts](../backend/src/domain/circleAuthentication.ts) (`:25-28`), [backend/src/domain/walletAuthentication.ts](../backend/src/domain/walletAuthentication.ts) (`:17-22`), [backend/src/services/contactService.ts](../backend/src/services/contactService.ts) (`:22-24`), [config/nginx/groupdeal.tech.conf](../config/nginx/groupdeal.tech.conf) (`:42-45`).
   - Vấn đề: Mọi `req.ip` sau Nginx đều là `127.0.0.1` → 30 POST ẩn danh vào `/api/circle/email/token` khóa đăng nhập Circle toàn sàn 1 giờ; 30 POST vào `/api/auth/wallet/login/challenge` khóa toàn bộ đăng nhập EVM lẫn Admin Operator 10 phút (dùng chung bucket).
   - Hướng sửa: Nginx đặt `proxy_set_header X-Forwarded-For $remote_addr;`, Express đặt `app.set("trust proxy", 1)` (hoặc đọc số hop cấu hình, tuyệt đối không đặt `true`), tách bucket rate-limit `/api/admin-auth/` khỏi `/api/auth/`.
2. **[HIGH] `demoOperations` (`TESTNET_DEMO_REVIEWER_EMAILS`) vượt 4 lớp bảo vệ Operator & lỗi kiểm tra phương thức phiên**
   - Vị trí: [backend/src/routes/demoOperationsRoutes.ts](../backend/src/routes/demoOperationsRoutes.ts) (`:10-32`), [backend/src/domain/demoOperations.ts](../backend/src/domain/demoOperations.ts) (`:3-8`), [backend/src/services/productService.ts](../backend/src/services/productService.ts) (`:88-128`), [frontend/src/components/DemoOperationsPanel.tsx](../frontend/src/components/DemoOperationsPanel.tsx) (`:11-38`).
   - Vấn đề: `canReviewDemoRights` kiểm `user?.loginMethod === 'CIRCLE_EMAIL'` thay vì `req.sessionProof.record.loginMethod` (nên phiên đăng nhập bằng ví EVM liên kết cùng tài khoản vẫn có quyền duyệt); audit ghi `role: 'operator'`; frontend gọi `GET /api/demo-operations/rights` trên `/account` của mọi user Circle email gây lỗi 403 liên tục và render `evidenceRefs` không qua `cleanHttpsEvidenceUrl`.
   - Hướng sửa: Kiểm `req.sessionProof.record.loginMethod === 'CIRCLE_EMAIL'`, ghi audit role riêng (không mạo danh `operator`), trả cờ capability trong `/api/auth/me` để frontend chỉ mount khi được cấp quyền, lọc `evidenceRefs` bằng `cleanHttpsEvidenceUrl`.
3. **[MEDIUM] Lọt ranh giới `ADMIN` realm trên `/api/bridge/*` và regex phân biệt hoa thường ở `/api/auth/*`**
   - Vị trí: [backend/src/routes/bridgeRoutes.ts](../backend/src/routes/bridgeRoutes.ts) (`:26`), [backend/src/services/bridgeTransferRegistry.ts](../backend/src/services/bridgeTransferRegistry.ts) (`:13`), [backend/src/routes/authRoutes.ts](../backend/src/routes/authRoutes.ts) (`:24,108`).
   - Hướng sửa: Từ chối `proof.record.realm === 'ADMIN'` (403) trong `bridgeRoutes` và `BridgeTransferRegistry`; thêm `/i` và `.toLowerCase()` cho các regex đường dẫn trong `authRoutes`.
4. **[MEDIUM] Cổng bảo trì Nginx `groupdeal.tech` để hở `/api/` & `/health` + thiếu `X-Frame-Options`/CSP**
   - Vị trí: [config/nginx/groupdeal.tech.conf](../config/nginx/groupdeal.tech.conf) (`:16-71`), [config/nginx/groupdeal-api-response-headers.conf](../config/nginx/groupdeal-api-response-headers.conf), [config/nginx/groupdeal-cert-renewal.sh](../config/nginx/groupdeal-cert-renewal.sh) (`:5`).
   - Hướng sửa: Gác `if (-f /var/www/groupdeal/maintenance/ENABLED) { return 503; }` cho `location ^~ /api/` trên apex `groupdeal.tech`; thêm `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, và `Content-Security-Policy` (`frame-ancestors 'none'; base-uri 'none'; object-src 'none'`) cho SPA HTML (giữ riêng `frame-ancestors *` của `/api/v1/campaigns/*/widget`); tách `testnet.groupdeal.tech.conf` sạch trong `config/nginx/` và thêm `testnet.groupdeal.tech` vào `groupdeal-cert-renewal.sh`; khôi phục `Cache-Control: public, max-age=31536000, immutable` cho `/assets/*` và `/api/product-images/*`.
5. **[LOW] Quên truyền `req.sessionProof` ở `sellerRoutes.ts:49`, thiếu sandbox CSP tải grant, `x-powered-by`, username squatting**
   - Vị trí: [backend/src/routes/sellerRoutes.ts](../backend/src/routes/sellerRoutes.ts) (`:49-54`), [backend/src/routes/deliveryRoutes.ts](../backend/src/routes/deliveryRoutes.ts) (`:64`), [backend/src/index.ts](../backend/src/index.ts) (`:38`), [backend/src/routes/sellerIdentityRoutes.ts](../backend/src/routes/sellerIdentityRoutes.ts) (`:19-33`), [backend/src/routes/faucetRoutes.ts](../backend/src/routes/faucetRoutes.ts) (`:15-29`).
   - Hướng sửa: Truyền `req.sessionProof` vào `DeliveryService.fulfillOrder`; thêm `Content-Security-Policy: default-src 'none'; sandbox` cho grant download; gọi `app.disable('x-powered-by')`; thêm per-IP rate limit cho `/api/faucet/usdc` và `/api/orders/authorize`.

### Đợt 2A (Hardening lưu trữ & mã hóa)
6. **[HIGH] DoS cạn đĩa 42,7 MB/req (`resources`), khóa vĩnh viễn media quota 32 MB (`productImages`), & CRC32 CPU DoS (`GET /api/product-images/:id`)**
   - Vị trí: [backend/src/routes/deliveryRoutes.ts](../backend/src/routes/deliveryRoutes.ts) (`:31-33`), [backend/src/services/resourceMutationService.ts](../backend/src/services/resourceMutationService.ts) (`:26-36`), [backend/src/services/productMediaService.ts](../backend/src/services/productMediaService.ts) (`:12-28`), [backend/src/domain/productMedia.ts](../backend/src/domain/productMedia.ts) (`:6`).
   - Hướng sửa: Thêm `assertNewBusinessAction(account, 'SELLER')`, quota per-seller/global + rate limit cho upload `resources`; thay trần 32 MB toàn sàn không GC bằng quota per-seller + GC ảnh không còn tham chiếu; bỏ vòng lặp JS `crc32` đồng bộ trên `GET /api/product-images/:id` (đã có SHA-256) và hỗ trợ `If-None-Match` → `304`.
7. **[Hardening] Mã hóa [backend/src/utils/crypto.ts](../backend/src/utils/crypto.ts):** dùng `Object.hasOwn(config.previousEncryptionKeys, keyId)`, tách khóa dẫn xuất HMAC download link khỏi khóa AES-GCM, và bind AAD theo `recordId` cho bản ghi mới.

### Ghi nhận riêng về Smart Contracts (giữ tham chiếu cho V2.1/V3, không redeploy Testnet đợt này)
- V1 đang chạy Testnet ([GroupDealHub.sol](../contracts/contracts/GroupDealHub.sol) `:781-793`): `_calculateRebate` không chặn `earlyValue <= min(finalPrice, lockedPrice)` (đã được `campaignEditorService` hạn chế off-chain).
- Cả V1 & V2 ([GroupDealHub.sol](../contracts/contracts/GroupDealHub.sol) `:61-115`): `setOperatorAddress` & `acceptSecurityAuthority` chưa kiểm lại `operator != securityAuthority`, `owner` chưa bị chặn trùng `securityAuthority`, dùng `Ownable` 1 bước thay vì `Ownable2Step`.

---

## 3. Chi tiết phát hiện Logic & Kế toán

1. **[CRITICAL — Đợt 1B] Thiếu hoàn toàn luồng gọi `finalizeCampaign` (và `cancelDraftCampaign`)**
   - Vị trí: [GroupDealHub.sol](../contracts/contracts/GroupDealHub.sol) (`:347-376`), [operationPreparationService.ts](../backend/src/services/operationPreparationService.ts) (`:156-175`), [circleTransactionPolicy.ts](../backend/src/domain/circleTransactionPolicy.ts) (`:41-52`), [fallbackAction.ts](../frontend/src/services/fallbackAction.ts) (`:9-11`).
   - Vấn đề: Mọi chiến dịch kết thúc theo thời gian `endTime` mà chưa sold-out không thể chốt trong app → kẹt giao hàng, kẹt SLA, kẹt claim.
   - Hướng sửa: Bổ sung action `FINALIZE` (và `CANCEL_DRAFT` cho seller khi chưa có cam kết) vào operation preparation/readiness/verification/completion, allowlist trong `circleTransactionPolicy`, nút trên Seller/Buyer/Deal detail UI và `fallback.html`.
2. **[CRITICAL — Đợt 1B] 3 bẫy deadlock ví trong `SignerReservation`**
   - Vị trí: [backend/src/db/rowPersistence.ts](../backend/src/db/rowPersistence.ts) (`:970-980`), [backend/src/domain/signerReservation.ts](../backend/src/domain/signerReservation.ts) (`:58-166`), [backend/src/services/operationReadinessService.ts](../backend/src/services/operationReadinessService.ts) (`:37`), [backend/src/services/buyExpiryService.ts](../backend/src/services/buyExpiryService.ts) (`:54-71`), [frontend/src/context/Web3Context.tsx](../frontend/src/context/Web3Context.tsx) (`:581`).
   - Vấn đề:
     - (a) Trần cứng **64 giao dịch trọn đời/ví** (`LIMIT 65` đọc cả `RELEASED`/`PROJECTED` → `409 SIGNER_HISTORY_REVIEW_REQUIRED`) + gọi lại 10–18 RPC/tx lịch sử vượt ngân sách 25s (`503 SIGNER_READ_BUDGET_EXHAUSTED`).
     - (b) Non-BUY `AWAITING_SIGNATURE` (`PUBLISH`, `DELIVER`, `CONFIRM`, `DISPUTE`, `BREACH`, `SETTLE`, `RESOLVE`, `BUYER_CLAIM`, `SELLER_CLAIM`) và `WalletFlow` `SIGNING` không có đường hủy/hết hạn nếu user Reject ví hoặc để Circle challenge `EXPIRED`/`FAILED` → khóa ví vĩnh viễn (`409 SIGNER_RESERVATION_UNRESOLVED`).
     - (c) `BUY` có `txHash` bị rớt khỏi mempool chuyển `EXPIRED` nhưng `signerReservation` từ chối giải phóng.
   - Hướng sửa: Chỉ truy vấn reservation `ACTIVE` và operation chưa kết thúc (bỏ kiểm tra lại lịch sử đã `PROJECTED`/`RELEASED`); thêm endpoint giải phóng/hết hạn an toàn cho non-BUY khi chưa có `txHash` trên chain (hoặc Circle challenge đã terminal `EXPIRED`/`FAILED`/`DENIED` không có `txHash`); xử lý thả reservation an toàn khi dropped-tx buy đã hết hạn và nonce chưa dùng trên chain.
3. **[HIGH — Đợt 1A] Chiếm `userId` (`usr_*`) làm Seller Username & lỗi alias phân biệt hoa thường**
   - Vị trí: [backend/src/services/authService.ts](../backend/src/services/authService.ts) (`:31`), [backend/src/domain/sellerIdentity.ts](../backend/src/domain/sellerIdentity.ts) (`:7-8`), [backend/src/services/sellerIdentityService.ts](../backend/src/services/sellerIdentityService.ts) (`:63-71`), [backend/src/services/publicSellerIdentity.ts](../backend/src/services/publicSellerIdentity.ts) (`:5-14`), [backend/src/routes/publicRoutes.ts](../backend/src/routes/publicRoutes.ts) (`:17-20`).
   - Hướng sửa: Chặn tiền tố `usr_` / `user_` trong `reserved` và kiểm tra không trùng `users.id` đang tồn tại; hạ chữ thường (`.toLowerCase()`) trong `resolvePublicSellerId`; hỗ trợ giải mã alias ngay tại `/api/v1/sellers/:id` và `/campaigns`.
4. **[MEDIUM–HIGH — Đợt 1B] Circle edge cases sau `833ada6` & bẫy trần duyệt `1.000 USDC`**
   - Vị trí: [frontend/src/context/Web3Context.tsx](../frontend/src/context/Web3Context.tsx) (`:240-243,537-578,615-631`), [frontend/src/pages/CampaignDetailPage.tsx](../frontend/src/pages/CampaignDetailPage.tsx) (`:167-169`), [backend/src/domain/circleTransactionPolicy.ts](../backend/src/domain/circleTransactionPolicy.ts) (`:8,97`), [backend/src/domain/circleStatus.ts](../backend/src/domain/circleStatus.ts) (`:20`), [backend/src/routes/operationRoutes.ts](../backend/src/routes/operationRoutes.ts) (`:72-75`).
   - Hướng sửa: Cho phép `continueCircleOperation` xử lý lại `REQUESTED` (timeout 20s) và cho `BUY` tra cứu Circle status trước khi gọi `/expire`; kiểm tra trần duyệt Circle trước khi vào `/ready` (hoặc nâng/đồng bộ hạn mức hợp lý); kiểm tra hạn `exp` 60 phút của `userToken` ở preflight; truyền `req.sessionProof` vào `BuyExpiryService.expire`.
5. **[MEDIUM — Đợt 1B] Rò rỉ vĩnh viễn kho License Key**
   - Vị trí: [backend/src/services/operationPreparationService.ts](../backend/src/services/operationPreparationService.ts) (`:180-194`), [backend/src/services/resourceDeliveryService.ts](../backend/src/services/resourceDeliveryService.ts) (`:45-48`).
   - Hướng sửa: Thêm chuyển trạng thái giải phóng `RESERVED -> AVAILABLE` (và hủy grant `STAGED`) khi đơn chuyển `BREACHED_REFUNDED`, campaign bị `CANCELLED`, hoặc quá SLA không còn giao được.
6. **[MEDIUM — Đợt 1B] Múi giờ parse dữ liệu sai & 16+ nơi hiển thị lệch TZ + `PublicSellerProfile` + Tìm kiếm danh mục + Tự đánh giá**
   - Vị trí: [RightsReview.tsx](../frontend/src/components/RightsReview.tsx) (`:37,70`), [DemoOperationsPanel.tsx](../frontend/src/components/DemoOperationsPanel.tsx) (`:33`), 16 component dùng `toLocaleString()` không `timeZone`; [PublicSellerProfile.tsx](../frontend/src/pages/PublicSellerProfile.tsx) (`:38`), [publicSeller.ts](../frontend/src/services/publicSeller.ts) (`:27`); [publicPagination.ts](../backend/src/services/publicPagination.ts) (`:44-53`); [marketplace.mjs](../shared/marketplace.mjs) (`:25-33`); [orderReviewService.ts](../backend/src/services/orderReviewService.ts) (`:11-26`); [referenceModel.ts](../backend/src/accounting/referenceModel.ts) (`:143-169`).
   - Hướng sửa: Parse `validUntil` tường minh theo `+07:00` (hoặc UTC chuẩn); thống nhất 1 hàm `dateTime` (`Asia/Ho_Chi_Minh` + hậu tố rõ hoặc local nhất quán); cho phép ảnh tương đối, canonical `/deals/<slug>` và format giá sạch ở `PublicSellerProfile`; sửa tìm kiếm danh mục đối chiếu cả nhãn VI/EN; chặn `buyerAccountId === campaign.sellerId` gửi review.

---

## 4. Chi tiết Vận hành & Hiệu năng (Operations & Performance)

### Đợt 1A (Cấp bách)
1. **Bão ghi `fsync` 5 giây khi server rảnh:** [backend/src/services/webhookService.ts](../backend/src/services/webhookService.ts) (`:74`) gọi `store.save()` vô điều kiện → [rowPersistence.ts](../backend/src/db/rowPersistence.ts) (`:2005-2067`) serialize toàn DB và luôn bump `storage_revision` + `COMMIT` (`synchronous=FULL`) dù `changed.length === 0`.
   - *Sửa:* Xóa `store.save()` vô điều kiện, thoát sớm `commitSnapshot()` khi không có delta, thêm re-entrancy lock cho `WebhookService.processQueue()` & `NotificationService.processEmailOutbox()`.
2. **SQLite locking & shutdown:** [store.ts](../backend/src/db/store.ts) (`:584,803`) thiếu `PRAGMA busy_timeout = 5000`; [index.ts](../backend/src/index.ts) (`:293`) không gọi `store.close()` ở chế độ thường và thiếu handler `unhandledRejection`/`uncaughtException`; `mutateWalletFlow` ([rowPersistence.ts](../backend/src/db/rowPersistence.ts) `:211,229`) thiếu CAS check `marker.revision === this.revision`; `unique_users` không đồng bộ trong scoped auth mutations.
3. **Hardcode triển khai & backup:** [config/hosted/start.cjs](../config/hosted/start.cjs) (`:1`) khóa cứng `https://groupdeal.tech` & commit cũ; [scripts/hosted_backup.cjs](../scripts/hosted_backup.cjs) (`:3,43,57`) & [scripts/hosted_offhost_backup.cjs](../scripts/hosted_offhost_backup.cjs) (`:45`) khóa cứng `expectedSource = '4b5af760...'` và `heldCount !== 95`.

### Đợt 2A & 2C (Chịu tải, Backup, Giám sát & CI)
4. **Trần backup 256 MB vỡ sau 3 file 16 MB & nhân 2–4× RAM:** [backupService.ts](../backend/src/services/backupService.ts) (`:46-52`), [recoveryApplication.ts](../backend/src/services/recoveryApplication.ts) (`:148`). Tách binary blob (`resources`, `productImages`, `supportAttachments`) khỏi JSON/RAM; chuyển backup sang SQLite binary + gzip + AES-GCM streaming; dọn `startup-backups/` và tăng lịch lưu local từ 3 giờ lên 24h + 7 ngày.
5. **Bão RPC N+1 của `ReconciliationService` mỗi 30s & false-positive `RECONCILIATION_STALE`:** [reconciliationService.ts](../backend/src/services/reconciliationService.ts) (`:41-154`), [operationalHealth.ts](../backend/src/services/operationalHealth.ts) (`:20-22`). Tái sử dụng `ArcReadProvider`, dùng `Set` thay `Array.includes`, gom lệnh bằng Multicall3/batching, thêm dung sai block lag và log lỗi ngay khi `DISCREPANCY_DETECTED`.
6. **`auditLogs` O(N²), `checkLegacyWriter()` 90 chỗ gọi, thiếu 6 index & TTL sweeper:** Tách `auditLogs` sang bảng append-only, kiểm `app_state` 1 lần lúc boot, thêm expression index cho `notifications`, `orders`, `campaigns`, `emailOutbox`, `webhookQueue`, `walletFlows`, thêm cache `.prepare()`, và worker TTL dọn challenge/session/rate-limit hết hạn.
7. **`IndexerService` resilient:** [indexerService.ts](../backend/src/services/indexerService.ts) (`:55-153`) thêm WS auto-reconnect, adaptive `rangeSize` khi `getLogs` lỗi, startup retry, và không mặc định `arcWsUrl` sang Arc Testnet khi chain `31337`.
8. **Giám sát, Alert & CI:** Commit `groupdeal-testnet.service` vào `scripts/systemd/`; sửa [hosted_alerts.cjs](../scripts/hosted_alerts.cjs) (`:28,53`) bỏ tự khóa `REVIEW_REQUIRED` sau 1 lỗi SMTP; trỏ probe sang `testnet.groupdeal.tech` kèm kiểm tra indexer/reconciliation/DLQ; bật cache + gộp 36 lần `tsc` + chia job song song trong [.github/workflows/local-candidate.yml](../.github/workflows/local-candidate.yml).

---

## 5. Chi tiết Giao diện, UX, Hiệu năng Frontend & A11y

### Đợt 1C (4 lỗi UX P0 + Sửa lỗi hiển thị ngay)
1. **[P0] Spinner `TxTrackerModal` đứng yên:** [TxTrackerModal.tsx](../frontend/src/components/TxTrackerModal.tsx) (`:64`) dùng `animate-spin` không có CSS → định nghĩa `@keyframes ui-spin` + `.animate-spin` trong [product-theme.css](../frontend/src/styles/product-theme.css).
2. **[P0] Circle reload kẹt checkout:** Nhúng `<WalletCircleAuth />` ngay trong [PreTxModal.tsx](../frontend/src/components/PreTxModal.tsx) (và `ManagedOrderAction` / `SellerCreateDeal` publish) giống mẫu [WalletFlowReview.tsx](../frontend/src/components/WalletFlowReview.tsx) (`:74`).
3. **[P0] Nút `Fund USDC` đặt ngược:** [Header.tsx](../frontend/src/components/Header.tsx) (`:151`), [WalletPage.tsx](../frontend/src/pages/WalletPage.tsx) (`:55-62`), [WalletReceive.tsx](../frontend/src/components/WalletReceive.tsx), [CircleFeeReviewModal.tsx](../frontend/src/components/CircleFeeReviewModal.tsx), [ExternalFeeReviewModal.tsx](../frontend/src/components/ExternalFeeReviewModal.tsx) — hiện nút `Fund USDC` / Testnet Faucet khi đã đăng nhập, đặt trực tiếp trên `/wallet` và bên trong thông báo thiếu phí.
4. **[P0] Khóa ngõ cụt `OTHER_USDC → CCTP`:** [PreTxModal.tsx](../frontend/src/components/PreTxModal.tsx) (`:68`) vô hiệu hóa tương tự swap; ẩn form Bridge chết trong [FundingModal.tsx](../frontend/src/components/FundingModal.tsx) (`:310-328`) khi không có journal cũ.
5. **[P1] Số gas 18 số lẻ thô, rò chuỗi lỗi VI→EN & banner mobile:** Định dạng gọn gas (`<=6` chữ số thập phân, giữ giá trị đủ trong `<details>`); gắn nhãn `Bước 1/2 (Duyệt USDC)` → `Bước 2/2 (Cam kết mua)`; bọc [Header.tsx](../frontend/src/components/Header.tsx) (`:357`) và sửa [uiMessage.ts](../frontend/src/utils/uiMessage.ts) (`:37`) để không lọt tiếng Việt cứng sang tiếng Anh; sửa overflow `.home-hero-copy` ở `<=600px` và `1101–1320px` trong [storefront.css](../frontend/src/styles/storefront.css) (`:272-319`).

### Đợt 2B (Tối ưu Bundle/Runtime + UX Onboarding + A11y + Dọn dẹp)
6. **Cắt bundle & asset rác:** Xóa `frontend/public/images/groupdeal-home-banner.png` (`1,68 MB`, 0 tham chiếu), gỡ `@fontsource-variable/plus-jakarta-sans` (0 import) + `Plus-Jakarta-Sans-OFL.txt`; chuyển 4 font `Be Vietnam Pro` sang WOFF2 (`481 KiB → ~90 KiB`); thêm `fetchPriority="high"` cho `marketplace-banner.jpg`; đổi `import('viem/chains')` (`517 KiB`) sang `viem/chains/definitions/baseSepolia` ([bridgeFeeReview.ts](../frontend/src/services/bridgeFeeReview.ts) `:42`); tách `ethers` khỏi [catalog.ts](../frontend/src/services/catalog.ts) (`:1`), lazy-load `FundingModal`, `AuthModal`, `SellerRegisterModal`, `AdminWorkspace`.
7. **Sửa lỗi runtime & re-render:** Sửa double `/api/v1/catalog` fetch ở [HomePage.tsx](../frontend/src/pages/HomePage.tsx) (`:15-24`) & [ExplorePage.tsx](../frontend/src/pages/ExplorePage.tsx) (`:30-34`); chỉ chạy 2 timer `250ms` trong [Web3Context.tsx](../frontend/src/context/Web3Context.tsx) (`:124,130`) khi mở modal phí; bọc `useMemo` cho `Web3Context`, `AuthContext`, `LanguageContext`; tạm dừng polling `10s`/`15s`/`30s` khi `document.visibilityState !== 'visible'`; gom 1 `useNotificationInbox` dùng chung.
8. **UX Workspace, A11y & CSS/i18n:**
   - Gỡ `<ProductStudio />` nhúng lặp ở Step 0 của [SellerCreateDeal.tsx](../frontend/src/components/SellerCreateDeal.tsx) (`:253`), thêm **Seller Readiness Checklist** 3 bước; thu gọn `PreTxModal` & khung Solidity trong `BuyerDashboard` vào `<details>`; phân 3–4 nhóm cho 13 mục [OperatorWorkspaceNavigation.tsx](../frontend/src/components/OperatorWorkspaceNavigation.tsx) với icon riêng biệt; thêm empty state CTA ở [OrderList.tsx](../frontend/src/components/OrderList.tsx) (`:38`); ẩn mobile sticky dock trên deal đã kết thúc.
   - Cập nhật `document.title` theo route; sửa duplicate `<h1>` (`/seller/create`, `/admin/access`) và nhảy cấp heading; nâng kích thước nút icon bảng & link footer lên `>=44px`; focus tiêu đề modal khi mở; thay quy tắc `prefers-reduced-motion` `0.01ms !important` ([index.css](../frontend/src/index.css) `:806-808`); bỏ thanh cuộn 4px trong suốt; giới hạn `max-width: 72ch` cho nội dung đọc ở [page-layout.css](../frontend/src/styles/page-layout.css); sửa 2 cảnh báo `side-tab` của `impeccable detect`; xóa 80/95 key chết trong [i18n.ts](../frontend/src/utils/i18n.ts) và gộp CSS thừa (`home.css`, 5 khối `:root`, `!important` war, 90+ inline styles).
