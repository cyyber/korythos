import { MethodNotFoundError } from "../errors";
import { rpcAddress, validateParams } from "../input";
import { KorythosNode } from "../node";
import {
  getRpcTransaction,
  numberToRpcQuantity,
  RpcTransactionOutput,
} from "../output";

// tslint:disable only-korythos-error

// The transactions of the pool, as a go-qrl node shows them: the ones that
// wait to be mined, by the nonce they have, and the ones that are queued
// behind a nonce that is missing. The local network takes no transaction
// with a nonce above the next one, so none is ever queued.
interface PoolOf<T> {
  pending: T;
  queued: T;
}

type ByNonce<T> = Record<string, T>;
type BySender<T> = Record<string, ByNonce<T>>;

interface PoolTransaction {
  transaction: any;
  sender: string;
}

export class TxPoolModule {
  constructor(private readonly _node: KorythosNode) {}

  public async processRequest(
    method: string,
    params: any[] = []
  ): Promise<any> {
    switch (method) {
      case "txpool_content":
        return this._contentAction(...this._contentParams(params));

      case "txpool_contentFrom":
        return this._contentFromAction(...this._contentFromParams(params));

      case "txpool_inspect":
        return this._inspectAction(...this._inspectParams(params));

      case "txpool_status":
        return this._statusAction(...this._statusParams(params));
    }

    throw MethodNotFoundError.of(method);
  }

  // txpool_content

  private _contentParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _contentAction(): Promise<
    PoolOf<BySender<RpcTransactionOutput>>
  > {
    const pending: BySender<RpcTransactionOutput> = {};
    for (const { transaction, sender } of await this._getPool()) {
      pending[sender] = pending[sender] ?? {};
      pending[sender][nonceKey(transaction)] = toRpc(transaction, sender);
    }
    return { pending, queued: {} };
  }

  // txpool_contentFrom

  private _contentFromParams(params: any[]): [Uint8Array] {
    return validateParams(params, rpcAddress);
  }

  private async _contentFromAction(
    address: Uint8Array
  ): Promise<PoolOf<ByNonce<RpcTransactionOutput>>> {
    const wanted = Buffer.from(address).toString("hex");
    const pending: ByNonce<RpcTransactionOutput> = {};
    for (const { transaction, sender } of await this._getPool()) {
      if (sender.slice(1).toLowerCase() === wanted) {
        pending[nonceKey(transaction)] = toRpc(transaction, sender);
      }
    }
    return { pending, queued: {} };
  }

  // txpool_inspect

  private _inspectParams(params: any[]): [] {
    return validateParams(params);
  }

  // A line a transaction: who it is for, what it sends, and the most it
  // pays for its gas.
  private async _inspectAction(): Promise<PoolOf<BySender<string>>> {
    const pending: BySender<string> = {};
    for (const { transaction, sender } of await this._getPool()) {
      const target =
        transaction.to === undefined
          ? "contract creation"
          : transaction.to.toString();
      pending[sender] = pending[sender] ?? {};
      pending[sender][
        nonceKey(transaction)
      ] = `${target}: ${transaction.value} planck + ${transaction.gasLimit} gas × ${transaction.gasFeeCap} planck`;
    }
    return { pending, queued: {} };
  }

  // txpool_status

  private _statusParams(params: any[]): [] {
    return validateParams(params);
  }

  private async _statusAction(): Promise<PoolOf<string>> {
    return {
      pending: numberToRpcQuantity((await this._getPool()).length),
      queued: numberToRpcQuantity(0),
    };
  }

  private async _getPool(): Promise<PoolTransaction[]> {
    const transactions = await this._node.getPendingTransactions();
    return Promise.all(
      transactions.map(async (transaction) => {
        const indexed = await this._node.getIndexedTransactionByHash(
          transaction.hash()
        );
        return { transaction, sender: String(indexed?.sender) };
      })
    );
  }
}

// go-qrl names a transaction of an account by its nonce in decimal digits.
function nonceKey(transaction: any): string {
  return String(transaction.nonce);
}

function toRpc(transaction: any, sender: string): RpcTransactionOutput {
  return getRpcTransaction(transaction, undefined, undefined, false, {
    toString: () => sender,
  });
}
