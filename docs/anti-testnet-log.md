# Nhật ký hoàn thiện Testnet (`anti/testnet-completion`)

- **Thư mục làm việc cô lập:** `E:/apps/group-deal-anti` (clone độc lập từ repo gốc `E:/apps/group-deal`, giữ nguyên tuyệt đối repo gốc, không sao chép `.env`, database vận hành, `local-preservation/` hay private evidence).
- **Nhánh phát triển:** `anti/testnet-completion`
- **Commit gốc (baseline trước khi chỉnh sửa):** `f7bd3724ca1b4bc8c2f5a58fbb408600b6b76b41` (`codex/arc-candidate`, ngày 28/11/2026)
- **Tài liệu review chi tiết (đủ `file:line`):** [docs/anti-testnet-review-2026-12-12.md](./anti-testnet-review-2026-12-12.md)
- **Phạm vi:** Chỉ tập trung hoàn thiện **Arc Testnet** (`chainId: 5042002`, `testnet.groupdeal.tech`). Không đụng vào `codex/mainnet`, không mở khóa `groupdeal.tech`, không chạm dữ liệu VPS hay production.

---

## 1. Tóm tắt kết quả review repo gốc tại `f7bd372`

Đối chiếu từ review toàn diện 5 trục (Bảo mật, Logic & Kế toán, Vận hành & Hạ tầng, Hiệu năng & Tối ưu, Giao diện UX/UI/i18n/A11y):

- **Đối chiếu 2 lỗi đã ghi nhận trước đây (`24/10/2026`):**
  - `F1` (bộ lọc hoạt động ví hai vai trò buyer/seller): **Đã sửa** ở repo gốc (`rowPersistence.ts:1596-1603`, `workspaceView.ts:25`).
  - `F2` (múi giờ social link): **Đã sửa ở `SellerIdentityPanel.tsx`**, nhưng vẫn còn lệch múi giờ hiển thị ở 16+ component khác và lỗi parse ngày duyệt quyền (`validUntil`) theo múi giờ cục bộ trình duyệt tại `RightsReview.tsx:37` & `DemoOperationsPanel.tsx:33`.
- **Các nhóm vấn đề trọng yếu cần xử lý trên nhánh này:**
  1. **Bảo mật (`HIGH` / `MEDIUM`):** Thiếu `trust proxy` sau Nginx gây DoS đăng nhập toàn sàn (30 req khóa Circle 1h / ví EVM & Admin 10p); `demoOperations` kiểm `user.loginMethod` thay vì `sessionProof.record.loginMethod` và vượt kiểm soát operator; thiếu chặn `ADMIN` realm trên `/api/bridge/*` và cờ `/i` trong `authRoutes`; chiếm đoạt `userId` (`usr_*`) làm seller username; lỗ hổng DoS upload 42,7 MB/req (`resources`) + trần 32 MB toàn sàn không GC (`productImages`) + CRC32 đồng bộ trên `GET /api/product-images/:id`; thiếu `X-Frame-Options`/CSP và khóa `/api/` trên cổng bảo trì `groupdeal.tech`.
  2. **Logic vòng đời & Deadlock ví:** Thiếu hoàn toàn luồng `finalizeCampaign` (và `cancelDraftCampaign`) khiến chiến dịch kết thúc theo giờ chưa bán hết bị treo trong app; `SignerReservation` có trần cứng 64 giao dịch trọn đời/ví, thiếu hủy/hết hạn cho non-BUY `AWAITING_SIGNATURE` và lỗi retry `REQUESTED`/dropped-tx; rò rỉ vĩnh viễn `licenseInventory` (`RESERVED -> AVAILABLE`); chênh trần duyệt Circle `1.000 USDC` chưa kiểm trước `/ready`; lỗi ảnh tương đối/slug/format giá ở `PublicSellerProfile` và `resolvePublicSellerId` phân biệt hoa thường; seller tự mua/tự viết review.
  3. **Vận hành & Độ tin cậy:** Bão ghi `fsync` mỗi 5 giây khi rảnh (`WebhookService.processQueue` gọi `store.save()` vô điều kiện → 17.280 lượt/ngày); thiếu `PRAGMA busy_timeout` và `store.close()` khi thoát; hardcode `https://groupdeal.tech` trong `config/hosted/start.cjs` và `expectedSource`/`heldCount === 95` trong backup scripts; trần backup hex 256 MB vỡ chỉ sau 3 file 16 MB; Nginx đặt `Cache-Control: no-store` toàn cục; `groupdeal-cert-renewal.sh` thiếu `testnet.groupdeal.tech`; `hosted_alerts.cjs` tự khóa vĩnh viễn sau 1 lỗi SMTP; `RECONCILIATION_STALE` báo giả liên tục; thiếu WS reconnect ở `IndexerService`.
  4. **Hiệu năng & Tối ưu:** Bão RPC N+1 của `ReconciliationService` mỗi 30 giây (`4C + 2O` call tuần tự); `checkLegacyWriter()` băm SHA-256 `app_state` trên mọi query (90 chỗ gọi); `auditLogs` lưu thành 1 ô JSON mảng O(N²); thiếu expression index cho 6 collection nóng và thiếu TTL sweeper; nhân 2–4× RAM do binary blob nằm trong JSON; Frontend initial JS `784 KiB` (`ethers`, `FundingModal`, `viem/chains` 517 KiB), double fetch catalog, 2 timer `250ms` chạy mãi, re-render toàn cây 2 lần/10s do thiếu `useMemo`, ảnh `groupdeal-home-banner.png` (`1,68 MB`) & `@fontsource-variable/plus-jakarta-sans` không dùng, font `Be Vietnam Pro` định dạng TTF (`481 KiB`).
  5. **Giao diện UX / A11y / i18n:** 4 lỗi P0 gồm spinner `TxTrackerModal` đứng yên (`animate-spin` không có CSS), mất credential Circle sau reload không có `<WalletCircleAuth />` tại chỗ ở checkout, nút `Fund USDC` biến mất sau khi đăng nhập & thiếu trên `/wallet`, chọn `OTHER_USDC → CCTP` dẫn vào ngõ cụt; số gas 18 số lẻ thô; banner mobile `<=600px` tràn/cắt; rò chuỗi lỗi tiếng Việt sang tiếng Anh; lỗi WCAG (`document.title`, trùng `<h1>`, nút `<44px`, `prefers-reduced-motion: 0.01ms !important`, 80/95 key chết ở `i18n.ts`).

---

## 2. Kế hoạch thực thi theo từng đợt (Testnet Completion)

| Đợt | Trọng tâm | Trạng thái | Commit |
| --- | --- | --- | --- |
| **Đợt 0** | Khởi tạo clone độc lập `E:/apps/group-deal-anti`, nhánh `anti/testnet-completion`, thiết lập nhật ký theo dõi | **HOÀN TẤT** | *(commit khởi tạo)* |
| **Đợt 1A** | **Bảo mật & Vận hành cấp bách:** `trust proxy` + tách bucket admin, chặn `ADMIN` trên `/api/bridge/*`, `/i` `authRoutes`, khóa chiếm `userId` làm username + `.toLowerCase()` alias, siết `demoOperations` & `sessionProof` ở `sellerRoutes`, tắt bão `fsync` 5s + re-entrancy guard + `busy_timeout` + `store.close()`, gỡ hardcode `start.cjs` & backup scripts, vá Nginx (bảo trì `/api/`, `X-Frame-Options`/CSP, cache static/ảnh, cert hook Testnet) | **HOÀN TẤT** | *(cập nhật sau commit)* |
| **Đợt 1B** | **Logic vòng đời & Chống deadlock ví:** Luồng `finalizeCampaign` (Backend + Circle policy + UI/fallback) & `cancelDraftCampaign`, gỡ trần 64 tx & cho phép giải phóng non-BUY `AWAITING_SIGNATURE` / retry `REQUESTED` / dropped-tx expiry, đồng bộ trần duyệt Circle & kiểm hạn `userToken`, giải phóng `licenseInventory`, sửa timezone `RightsReview`/`DemoOperationsPanel` & 16+ màn hình, sửa `PublicSellerProfile` & tìm kiếm danh mục VI/EN | Chờ thực thi | — |
| **Đợt 1C** | **4 lỗi UX P0 & Rõ ràng checkout:** CSS `.animate-spin`, nhúng `<WalletCircleAuth />` trong checkout/publish/order action, sửa hiển thị nút `Fund USDC` / Faucet trên header + `/wallet` + modal thiếu phí, khóa `OTHER_USDC/CCTP`, định dạng gọn số gas 18 số lẻ + nhãn Bước 1/2 → 2/2, sửa rò chuỗi lỗi VI/EN & tràn banner mobile | Chờ thực thi | — |
| **Đợt 2A** | **Độ bền dữ liệu, Backup & RPC:** Tách binary blob khỏi RAM/JSON + streaming binary SQLite backup (phá trần 256 MB) + quota/GC + bỏ CRC32 trên `GET` ảnh, chuyển `auditLogs` sang bảng append-only, bỏ `checkLegacyWriter()` từng query, thêm 6 expression index + TTL sweeper, tối ưu `ReconciliationService` (Multicall3/dung sai block) & WS reconnect cho `IndexerService` | Chờ thực thi | — |
| **Đợt 2B** | **Tối ưu Frontend, UX Onboarding & A11y:** Xóa `groupdeal-home-banner.png` & `plus-jakarta-sans`, chuyển `Be Vietnam Pro` sang WOFF2, lazy-load `FundingModal`/`AuthModal`/`AdminWorkspace`/`ethers`/`viem/chains/baseSepolia`, sửa double fetch catalog + 2 timer `250ms` + `useMemo` + pause polling khi ẩn tab; Seller Readiness Checklist & gỡ `<ProductStudio />` lồng lặp, phân nhóm Operator sidebar, chặn seller tự review, sửa `document.title` / duplicate `<h1>` / touch target `>=44px` / `prefers-reduced-motion` | Chờ thực thi | — |
| **Đợt 2C** | **Giám sát, Systemd & Tối ưu CI:** Commit `groupdeal-testnet.service`, sửa `hosted_alerts.cjs` không tự khóa sau 1 lỗi SMTP, thêm probe nghiệp vụ thật cho `testnet.groupdeal.tech`, bật cache + gộp `tsc` trong CI, dọn 80 key chết `i18n.ts` & CSS thừa | Chờ thực thi | — |

---

## 3. Nhật ký chi tiết các thay đổi đã thực hiện

*(Mỗi đợt hoàn tất sẽ ghi rõ: danh sách thay đổi, file ảnh hưởng, lệnh kiểm thử đã chạy, kết quả PASS/FAIL/SKIP và mã commit tương ứng.)*

### 2026-12-12 — Đợt 0: Thiết lập môi trường phát triển cô lập & bàn giao review
- **Thực hiện:**
  - Clone sạch từ `E:/apps/group-deal` (`codex/arc-candidate @ f7bd372`) sang `E:/apps/group-deal-anti` (1.410 file được track; không sao chép `.env`, database, `local-preservation/`, hay `reports/evidence/`).
  - Trỏ `origin` về `https://github.com/tanka420/group-deal.git`.
  - Tạo nhánh phát triển riêng `anti/testnet-completion` tách biệt hoàn toàn với `codex/arc-candidate` và `codex/mainnet`.
  - Cập nhật `AGENTS.md` trong checkout mới để khóa root làm việc là `E:/apps/group-deal-anti` (tránh chỉnh nhầm `E:/apps/group-deal`).
  - Lưu đầy đủ kết quả review chi tiết (`file:line`) vào `docs/anti-testnet-review-2026-12-12.md` và tài liệu theo dõi tiến độ `docs/anti-testnet-log.md`.
- **Kiểm chứng:** `git status -sb`, `git remote -v`, `git push -u origin anti/testnet-completion`, xác nhận repo gốc `E:/apps/group-deal` không thay đổi.

### 2026-12-12 — Đợt 1A: Bảo mật & Vận hành cấp bách
- **Các thay đổi chính:**
  - **Proxy, Rate-limit & Security Headers:** Thêm `config.trustProxyHops` (`TRUST_PROXY_HOPS`, mặc định `1` trên production/Arc Testnet, `0` ở local dev), đặt `app.disable("x-powered-by")` và `app.set("trust proxy", config.trustProxyHops)` tại `backend/src/index.ts`; tách bucket rate-limit `/api/admin-auth` khỏi `/api/auth` (`admin-wallet-login-*`); thêm per-IP rate-limit cho `POST /api/faucet/usdc` và `POST /api/orders/authorize`; thêm `Content-Security-Policy: default-src 'none'; sandbox` khi tải grant ở `deliveryRoutes.ts`.
  - **Ranh giới phiên & `demoOperations`:** Bắt buộc kiểm tra `sessionProof.record.loginMethod === 'CIRCLE_EMAIL'` và `realm !== 'ADMIN'` trong `canReviewDemoRights` (`demoOperations.ts`, `demoOperationsRoutes.ts`, `productService.ts`); tách audit role thành `demo_reviewer` thay vì `operator`; trả cờ `capabilities.demoOperationsReviewer` qua `/api/auth/me` để `AccountPage`/`DemoOperationsPanel` chỉ mount khi được cấp quyền và lọc `evidenceRefs` bằng `cleanHttpsEvidenceUrl`. Chặn `ADMIN` realm (403) ở `bridgeRoutes.ts` & `bridgeTransferRegistry.ts`; dùng `/i` và `.toLowerCase()` cho mọi guard đường dẫn ở `authRoutes.ts`; truyền `req.sessionProof` vào `DeliveryService.fulfillOrder` ở `sellerRoutes.ts`.
  - **Chống chiếm `userId` làm Seller Username & Alias:** Chặn tiền tố `usr_` ở `sellerIdentity.ts` và chặn trùng `users.id` (không phân biệt hoa thường) ngay trong `mutateSellerIdentity`; hạ chữ thường (`.toLowerCase()`) ở `resolvePublicSellerId` và áp dụng giải mã alias tại `GET /api/v1/sellers/:id` & `/campaigns`.
  - **SQLite, Workers & Shutdown:** Thêm `PRAGMA busy_timeout = 5000` ở `store.ts`; xóa `store.save()` vô điều kiện ở `WebhookService.processQueue()` và thoát sớm `commitSnapshot()` khi không có delta (chỉ giữ read-only `checkLegacyWriter()`); thêm re-entrancy guard cho các interval worker + gọi `store.close()` khi thoát & bắt `unhandledRejection`/`uncaughtException` ở `index.ts`; bổ sung CAS `marker.revision === this.revision` trong `mutateWalletFlow` (`walletFlowService.ts` trả 409); đồng bộ bảng `unique_users` bằng SQL `json_extract` (không `JSON.parse` trường private) trong các scoped auth mutations.
  - **Gỡ hardcode & Vá Nginx:** Gỡ hardcode `https://groupdeal.tech`, commit cũ và `heldCount === 95` ở `config/hosted/start.cjs`, `scripts/hosted_backup.cjs`, `scripts/hosted_offhost_backup.cjs`; cập nhật `config/nginx/groupdeal.tech.conf` (gác bảo trì `/api/` & `/health`, `X-Forwarded-For $remote_addr`, `X-Frame-Options: DENY`, `Referrer-Policy`, CSP, cache `immutable` cho `/assets/*` & `/api/product-images/*`, giữ nguyên iframe `/widget`), bổ sung `config/nginx/testnet.groupdeal.tech.conf` và thêm `testnet.groupdeal.tech` vào `config/nginx/groupdeal-cert-renewal.sh`.
- **File thay đổi:** `backend/src/config.ts`, `backend/src/index.ts`, `backend/src/domain/demoOperations.ts`, `backend/src/domain/sellerIdentity.ts`, `backend/src/routes/authRoutes.ts`, `backend/src/routes/bridgeRoutes.ts`, `backend/src/routes/deliveryRoutes.ts`, `backend/src/routes/demoOperationsRoutes.ts`, `backend/src/routes/faucetRoutes.ts`, `backend/src/routes/orderRoutes.ts`, `backend/src/routes/publicRoutes.ts`, `backend/src/routes/sellerRoutes.ts`, `backend/src/services/bridgeTransferRegistry.ts`, `backend/src/services/productService.ts`, `backend/src/services/publicSellerIdentity.ts`, `backend/src/services/walletFlowService.ts`, `backend/src/services/webhookService.ts`, `backend/src/db/store.ts`, `backend/src/db/rowPersistence.ts`, `backend/test/batch_1a_security_ops.test.ts`, `frontend/src/context/AuthContext.tsx`, `frontend/src/pages/AccountPage.tsx`, `frontend/src/components/DemoOperationsPanel.tsx`, `config/hosted/start.cjs`, `scripts/hosted_backup.cjs`, `scripts/hosted_offhost_backup.cjs`, `config/nginx/groupdeal.tech.conf`, `config/nginx/groupdeal-api-response-headers.conf`, `config/nginx/testnet.groupdeal.tech.conf`, `config/nginx/groupdeal-cert-renewal.sh`.
- **Kiểm thử đã chạy & kết quả (PASS 100%):**
  - `npm --prefix backend run typecheck` & `npm --prefix backend run build` — **PASS**
  - `npm --prefix frontend run typecheck` & `npm --prefix frontend run build` — **PASS**
  - `backend/test/batch_1a_security_ops.test.ts` — **PASS**
  - `scripts/run_demo_operations_checks.cjs` — **PASS**
  - `node --test scripts/hosted_backup.test.cjs scripts/hosted_offhost_backup.test.cjs` — **PASS (28/28)**
  - `transactional_store`, `webhook_durability`, `public_seller` (36 cases), `public_api`, `admin_session`, `auth_security`, `wallet_service` (37 cases), `workspace_pagination`, `bridge_*` (6 suites), `circle_auth_authority` (48 cases), `circle_identity`, `circle_wallet_authority` (46 cases), `notification_durability` (10 groups), `seller_profile` (8 groups), `session_management_authority` (36 cases), `wallet_authority` (44 cases), `wallet_identity_regression` — **PASS**
