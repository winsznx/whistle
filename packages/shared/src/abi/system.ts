/**
 * Hand-written from Reactive-Network/system-smart-contracts @ 72710d2b (src/omni/base/AbstractProxiedPayableBridge.sol,
 * src/omni/SystemContract.sol, src/omni/CallbackProxy.sol). `depositTo`, `reserves` and `debt` exist on both the Lasna
 * system contract (0x8888...8888) and every destination callback proxy. `getCallbacks` exists only on the system contract.
 */
const payableBridgeAbi = [
  {
    type: "function",
    name: "depositTo",
    stateMutability: "payable",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [],
  },
  {
    type: "function",
    name: "reserves",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "reserves_", type: "uint256" }],
  },
  {
    type: "function",
    name: "debt",
    stateMutability: "view",
    inputs: [{ name: "contract_", type: "address" }],
    outputs: [{ name: "debt_", type: "uint256" }],
  },
  {
    type: "error",
    name: "InDebt",
    inputs: [
      { name: "contract_", type: "address" },
      { name: "debt_", type: "uint256" },
    ],
  },
  { type: "error", name: "NotAuthorized", inputs: [] },
] as const;

export const systemContractAbi = [
  ...payableBridgeAbi,
  {
    type: "function",
    name: "getCallbacks",
    stateMutability: "view",
    inputs: [{ name: "rvmTxHash_", type: "uint256" }],
    outputs: [
      {
        name: "callbacks_",
        type: "tuple[]",
        components: [
          { name: "block_number", type: "uint256" },
          { name: "rvm_id", type: "address" },
          { name: "callback_ix", type: "uint256" },
          { name: "dest_chain_id", type: "uint256" },
          { name: "dest_txhash", type: "uint256" },
          { name: "err", type: "bytes" },
        ],
      },
    ],
  },
  {
    type: "event",
    name: "CallbackPosted",
    anonymous: false,
    inputs: [
      { name: "blockNumber_", type: "uint256", indexed: true },
      { name: "reactiveContract_", type: "address", indexed: true },
      { name: "rvmTxHash_", type: "uint256", indexed: true },
      { name: "callbackIx_", type: "uint256", indexed: false },
      { name: "destChainId_", type: "uint256", indexed: false },
      { name: "destTxHash_", type: "uint256", indexed: false },
      { name: "err", type: "bytes", indexed: false },
    ],
  },
] as const;

export const callbackProxyAbi = [
  ...payableBridgeAbi,
  {
    type: "event",
    name: "CallbackFailure",
    anonymous: false,
    inputs: [
      { name: "target_", type: "address", indexed: true },
      { name: "payload_", type: "bytes", indexed: false },
    ],
  },
  {
    type: "error",
    name: "InsufficientGas",
    inputs: [
      { name: "remaining_", type: "uint256" },
      { name: "required_", type: "uint256" },
    ],
  },
  { type: "error", name: "NotAContract", inputs: [{ name: "target_", type: "address" }] },
] as const;
