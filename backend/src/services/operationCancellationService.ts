import { store } from '../db/store';
import { config } from '../config';
import { SessionService, SessionError, type SessionProof } from './sessionService';
import { OperationTrackingService } from './operationTrackingService';
import { OperationTrackingError, operationPublicDto } from '../domain/operationTracking';
import { prepareSignerCancellation, signerReservationId, SignerReservationError } from '../domain/signerReservation';
import { ResourceDeliveryService } from './resourceDeliveryService';

export class OperationCancellationError extends Error {
  constructor(public readonly code: string, public readonly status = 409) {
    super(code);
  }
}

/**
 * Safely cancels an unbroadcast non-BUY operation (PREPARED or AWAITING_SIGNATURE without txHash),
 * releasing its ACTIVE SignerReservation and any staged license keys / resource grants.
 */
export class OperationCancellationService {
  public static cancelUnsigned(
    actor: string,
    operationId: string,
    proof?: SessionProof,
    reason: 'USER_CANCELLED_UNSIGNED' | 'CIRCLE_TERMINAL_NO_TXHASH' = 'USER_CANCELLED_UNSIGNED'
  ) {
    if (!proof) throw new SessionError('AUTH_SESSION_INACTIVE', 401);
    const auth = store.readAuthState(actor, proof.key);
    SessionService.assertCommitted(proof, auth);
    const owned = OperationTrackingService.owned(actor, operationId, proof);
    if (owned.action === 'BUY') {
      throw new OperationCancellationError('BUY_REQUIRES_CHAIN_EXPIRY_PROOF', 409);
    }
    if (owned.phase === 'EXPIRED' && owned.errorCode === 'OPERATION_CANCELLED_UNSIGNED') {
      return owned;
    }
    if (!['PREPARED', 'AWAITING_SIGNATURE'].includes(owned.phase) || owned.txHash || owned.broadcastWitnesses?.length || owned.replacements?.length) {
      throw new OperationCancellationError('OPERATION_CANCEL_UNAVAILABLE', 409);
    }
    if (owned.chainId !== config.arcChainId || owned.hubAddress.toLowerCase() !== config.hubAddress.toLowerCase()) {
      throw new OperationCancellationError('OPERATION_DEPLOYMENT_CHANGED', 409);
    }

    // Release any ACTIVE signer reservation for this unsigned operation first.
    if (owned.phase === 'AWAITING_SIGNATURE') {
      try {
        store.mutateSignerReservation(
          {
            actorId: actor,
            sessionKey: proof.key,
            purpose: { kind: 'HUB_OPERATION', operationId: owned.id },
            chainId: owned.chainId,
            principal: owned.principal.toLowerCase(),
          },
          state => {
            SessionService.assertCommitted(proof, state.auth);
            const target = state.signer.target;
            if (!target) return { result: false };
            const reservationId = signerReservationId(target);
            const entry = state.signer.entries.find(e => e.record.id === reservationId);
            if (!entry || entry.record.phase === 'RELEASED') return { result: true };
            const plan = prepareSignerCancellation(state.signer, reservationId, reason);
            return { result: true, plan };
          }
        );
      } catch (error) {
        if (error instanceof SignerReservationError) {
          throw new OperationCancellationError(error.code, error.status);
        }
        throw error;
      }
    }

    // Mark the operation EXPIRED (cancelled unsigned) and release staged delivery resources if any.
    const updated = store.transaction(() => {
      const current = store.db.operations[owned.id];
      if (!current || current.userId !== actor) throw new OperationTrackingError('OPERATION_NOT_FOUND', 404);
      if (current.txHash || current.broadcastWitnesses?.length || current.replacements?.length) {
        throw new OperationCancellationError('OPERATION_CANCEL_UNAVAILABLE', 409);
      }
      if (!['PREPARED', 'AWAITING_SIGNATURE', 'EXPIRED'].includes(current.phase)) {
        throw new OperationCancellationError('OPERATION_CANCEL_UNAVAILABLE', 409);
      }
      current.phase = 'EXPIRED';
      current.errorCode = 'OPERATION_CANCELLED_UNSIGNED';
      current.updatedAt = Date.now();
      store.addAuditLog(actor, 'user', 'OPERATION_CANCELLED_UNSIGNED', {
        operationId: current.id,
        action: current.action,
        resourceId: current.resourceId,
        reason,
      }, `cancel-unsigned:${current.id}`);
      return operationPublicDto(current);
    });

    if (owned.action === 'DELIVER') {
      ResourceDeliveryService.releaseStagedResourcesForOrder(owned.resourceId, owned.id);
    }

    return updated;
  }
}
