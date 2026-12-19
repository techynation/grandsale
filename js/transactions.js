/**
 * Wallet-native transaction pipeline.
 *
 * Do not pre-estimate gas or override fee fields here. The connected wallet
 * must simulate the exact request it will sign and choose its own gas/fee
 * parameters. This mirrors the working legacy dApp's .send({ from }) flow,
 * while retaining chain checks, receipt validation, and transaction-hash
 * recovery when receipt polling fails after broadcast.
 */
import { CONFIG } from "./config.js";

function isTransientRpcError(error) {
  const status = Number(error?.status || error?.statusCode || error?.response?.status || 0);
  if ([408, 425, 429].includes(status) || status >= 500) return true;
  const code = Number(error?.code);
  if ([-32005, -32603].includes(code)) return true;
  const message = [error?.message, error?.cause?.message, error?.data?.message]
    .filter(Boolean).join(" ").toLowerCase();
  return /timeout|timed out|aborted|network error|failed to fetch|fetch failed|connection reset|socket hang up|gateway|temporarily unavailable|rate.?limit|\b(408|429|5\d\d)\b/.test(message);
}

function isRevertError(error) {
  if (!error) return false;
  const message = [error?.message, error?.cause?.message, error?.data?.message, error?.reason]
    .filter(Boolean).join(" ").toLowerCase();
  if (/revert|invalid opcode|insufficient|out of gas|execution failed|execution reverted/i.test(message)) return true;
  if (error?.code === 3 || error?.data?.code === 3) return true;
  return false;
}

function isUserRejection(error) {
  if (!error) return false;
  if (error?.code === 4001) return true;
  return /user rejected|user denied|rejected the request|denied transaction/i.test(error?.message || "");
}

function attachTransactionDetails(error, hash) {
  const original = error instanceof Error ? error : new Error(String(error || "Unknown wallet error"));
  const transactionHash = hash || original.transactionHash || original.receipt?.transactionHash || null;
  const reason = original?.cause?.message || original?.data?.message || original?.reason || original?.message || "Unknown wallet error";
  const wrapped = new Error(transactionHash
    ? `Transaction ${transactionHash} was submitted, but confirmation could not be verified. ${reason}`
    : reason);
  wrapped.name = original.name || "TransactionError";
  wrapped.code = original.code;
  wrapped.cause = original;
  wrapped.transactionHash = transactionHash;
  wrapped.submitted = !!transactionHash;
  wrapped.explorerUrl = transactionHash ? `${CONFIG.explorer}/tx/${transactionHash}` : null;
  return wrapped;
}

function normalizeError(error, hash) {
  const original = error instanceof Error ? error : new Error(String(error || "Unknown wallet error"));
  if (isUserRejection(original)) {
    const rejected = new Error("You rejected the transaction in your wallet.");
    rejected.name = "TransactionRejectedError";
    rejected.code = original.code;
    rejected.transactionHash = hash || original.transactionHash || null;
    rejected.submitted = !!rejected.transactionHash;
    rejected.explorerUrl = rejected.transactionHash ? `${CONFIG.explorer}/tx/${rejected.transactionHash}` : null;
    return rejected;
  }
  if (original?.transactionHash && original?.explorerUrl) return original;
  return attachTransactionDetails(original, hash);
}

/**
 * Retained as a compatibility export for callers that need transaction
 * readiness information. Gas is intentionally delegated to the wallet.
 */
export async function estimateWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, ...tx } = options;
  if (!tx.from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) {
    throw new Error(`Wallet network state is not ${CONFIG.chainName}. Switch networks before retrying.`);
  }
  try {
    const chainId = Number(await web3.eth.getChainId());
    if (chainId !== CONFIG.chainId) {
      throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
    }
  } catch (error) {
    if (!isTransientRpcError(error)) throw error;
    console.warn("Wallet chain read is temporarily unavailable; the wallet will validate the active chain when signing.", error?.message || error);
  }
  return { gas: null, walletEstimate: true, feeWei: null };
}

async function executeSend(method, tx, from, extra) {
  return new Promise((resolve, reject) => {
    let transactionHash = null;
    try {
      const pending = method.send({ ...tx, from, ...extra });
      if (pending && typeof pending.on === "function") {
        pending.on("transactionHash", hash => { if (hash) transactionHash = hash; });
        pending.on("receipt", receipt => {
          if (receipt?.transactionHash) transactionHash = receipt.transactionHash;
        });
      }
      Promise.resolve(pending).then(
        receipt => resolve({ receipt, transactionHash: receipt?.transactionHash || transactionHash }),
        error => reject({ error, transactionHash })
      );
    } catch (error) {
      reject({ error, transactionHash });
    }
  });
}

function validateReceipt(receipt, transactionHash) {
  if (!receipt || !transactionHash) {
    throw attachTransactionDetails(new Error("The wallet did not return a transaction receipt or transaction hash."), transactionHash);
  }
  if (receipt.status === false || receipt.status === "0x0" || receipt.status === 0) {
    throw attachTransactionDetails(new Error(`Transaction ${transactionHash} was mined but reverted.`), transactionHash);
  }
  if (!receipt.transactionHash) receipt.transactionHash = transactionHash;
  return receipt;
}

export async function sendWalletTransaction(method, options = {}) {
  const { web3, expectedChainId = CONFIG.chainId, fallbackGas = 500000, ...tx } = options;
  const from = tx.from;
  if (!from) throw new Error("The connected wallet address is unavailable.");
  if (!web3) throw new Error("The connected wallet transaction provider is unavailable.");
  if (Number(expectedChainId) !== CONFIG.chainId) {
    throw new Error(`Wallet network state is not ${CONFIG.chainName}. Switch networks before retrying.`);
  }

  // Verify the provider's live chain when possible. A transient RPC read
  // failure is not allowed to prevent the wallet from validating the request.
  try {
    const chainId = Number(await web3.eth.getChainId());
    if (chainId !== CONFIG.chainId) {
      throw new Error(`Wallet network changed to chain ${chainId}. Switch back to ${CONFIG.chainName} before retrying.`);
    }
  } catch (error) {
    if (!isTransientRpcError(error)) throw error;
    console.warn("Wallet chain read failed temporarily; delegating final chain validation to the wallet.", error?.message || error);
  }

  try {
    const { receipt, transactionHash } = await executeSend(method, tx, from, {});
    return validateReceipt(receipt, transactionHash);
  } catch (caught) {
    const err = caught.error;
    const hash = caught.transactionHash;
    if (hash) throw normalizeError(err, hash);
    if (isUserRejection(err)) throw normalizeError(err, null);
    if (isRevertError(err)) throw normalizeError(err, null);
    if (fallbackGas > 0) {
      console.warn("Preflight gas estimate failed transiently; retrying with explicit gas.", err?.message || err);
      try {
        const { receipt, transactionHash } = await executeSend(method, tx, from, { gas: fallbackGas });
        return validateReceipt(receipt, transactionHash);
      } catch (caught2) {
        throw normalizeError(caught2.error, caught2.transactionHash || null);
      }
    }
    throw normalizeError(err, null);
  }
}