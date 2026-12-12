import { useState } from "react";
import { useAuth } from "../context/AuthContext";
import { useWeb3 } from "../context/Web3Context";
import { useDealLanguage } from "./DealPresentation";
import {
  TransactionOperation,
  operationRequest,
  requireReadyOperation,
  requireProjected,
  broadcastCheckpoint,
  checkpointKey,
  observeBroadcast,
} from "../services/transactionOperations";
import { errorMessage, messageText, type UiMessage, uiMessage } from "../utils/uiMessage";

interface CampaignLifecycleActionProps {
  campaignId: string;
  action: "FINALIZE" | "CANCEL_DRAFT";
  principal?: string;
  compact?: boolean;
  onCompleted?: () => void;
}

export function CampaignLifecycleAction({
  campaignId,
  action,
  principal,
  compact = false,
  onCompleted,
}: CampaignLifecycleActionProps) {
  const { user, token } = useAuth();
  const { account, preflightPreparedOperation, broadcastPreparedOperation } = useWeb3();
  const { language, text } = useDealLanguage();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<UiMessage | null>(null);
  const [done, setDone] = useState(false);

  const label =
    action === "FINALIZE"
      ? text("Chốt chiến dịch trên Arc", "Finalize campaign on Arc")
      : text("Hủy chiến dịch (chưa có đơn)", "Cancel campaign (no orders)");

  const wrongWallet =
    Boolean(principal && account && principal.toLowerCase() !== account.toLowerCase());

  const run = async () => {
    if (!user || !token || !account || busy) return;
    setBusy(true);
    setError(null);
    try {
      const endpoint =
        action === "FINALIZE"
          ? `/api/transactions/campaigns/${encodeURIComponent(campaignId)}/finalize/prepare`
          : `/api/transactions/campaigns/${encodeURIComponent(campaignId)}/cancel/prepare`;
      const prepared = await operationRequest<{ operation: TransactionOperation }>(token, endpoint, {
        idempotencyKey: `${action.toLowerCase()}:${campaignId}:${crypto.randomUUID()}`,
      });
      const op = prepared.operation;
      await preflightPreparedOperation(op);
      const readyRes = await operationRequest<{ operation: TransactionOperation }>(
        token,
        `/api/transactions/${encodeURIComponent(op.id)}/ready`,
        {}
      );
      const readyOp = requireReadyOperation(readyRes, op);
      const { txHash } = await broadcastPreparedOperation(readyOp, async (hash) => {
        broadcastCheckpoint(user.id, op, hash);
        await operationRequest(token, `/api/transactions/${encodeURIComponent(op.id)}/submit`, { txHash: hash });
        await observeBroadcast(token, op.id, hash);
      });
      const recovered = await operationRequest<{ operation: TransactionOperation }>(
        token,
        `/api/transactions/${encodeURIComponent(op.id)}/recover`,
        { txHash }
      );
      requireProjected(recovered, op, txHash);
      localStorage.removeItem(checkpointKey(user.id, op.id));
      setDone(true);
      onCompleted?.();
    } catch (e) {
      setError(
        errorMessage(
          e,
          action === "FINALIZE"
            ? uiMessage(
                "Chưa thể chốt chiến dịch. Kiểm tra lại lịch sử giao dịch hoặc thử lại sau khi hết giờ.",
                "Could not finalize campaign. Check transaction history or retry after the deal ends."
              )
            : uiMessage(
                "Chưa thể hủy chiến dịch. Kiểm tra lại ví payout và lịch sử giao dịch.",
                "Could not cancel campaign. Check payout wallet and transaction history."
              )
        )
      );
    } finally {
      setBusy(false);
    }
  };

  if (!user || !token || !account) return null;

  return (
    <div className={compact ? "campaign-lifecycle-compact" : "ui-stack"}>
      <button
        type="button"
        className={compact ? "btn btn-sm btn-secondary" : "btn btn-secondary"}
        disabled={busy || done || wrongWallet}
        title={
          wrongWallet
            ? text("Kết nối đúng ví payout để thực hiện", "Connect the matching payout wallet")
            : label
        }
        onClick={() => void run()}
      >
        {busy
          ? text("Đang xử lý…", "Processing…")
          : done
            ? action === "FINALIZE"
              ? text("Đã chốt chiến dịch", "Campaign finalized")
              : text("Đã hủy chiến dịch", "Campaign cancelled")
            : label}
      </button>
      {error && (
        <p role="alert" className="notice notice-error">
          {messageText(error, language)}
        </p>
      )}
    </div>
  );
}
