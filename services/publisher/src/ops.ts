import { parseArgs } from "node:util";
import { CHAIN, CHAINS, loadDeployments, requireAddress, txUrl, type Deployments } from "@whistle/shared";
import { callbackProxyAbi, systemContractAbi, whistleFeedAbi, whistleRelayAbi } from "@whistle/shared/abi";
import { createWalletClient, formatEther, http, parseEther, type Address, type Hex, type PublicClient } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { makeChain } from "./chain/viem-io.js";
import { loadConfig } from "./config.js";
import { makeClients } from "./runtime.js";

const USAGE = `Usage: pnpm ops <command>

  status                                              debt and reserves of the reactive contract and both relays
  topup --target reactive|relay-base|relay-unichain --amount <native units, e.g. 10 or 0.05>
                                                      depositTo(target) on the Lasna system contract or the callback proxy
Top-ups are signed with DEPLOYER_PRIVATE_KEY.`;

type Target = "reactive" | "relay-base" | "relay-unichain";

interface TargetInfo {
  chainId: number;
  /** Contract that holds the reserves: the system contract on Lasna, the callback proxy on destinations. */
  payee: Address;
  /** Contract being funded. */
  target: Address;
  rpc: string;
  symbol: string;
}

function resolveTarget(target: Target, d: Deployments, rpc: Record<number, string>): TargetInfo {
  switch (target) {
    case "reactive":
      return {
        chainId: CHAIN.lasna,
        payee: requireAddress(d.chains["5318007"].system, "system contract"),
        target: requireAddress(d.chains["5318007"].reactive, "reactive contract"),
        rpc: rpc[CHAIN.lasna]!,
        symbol: "lREACT",
      };
    case "relay-base":
      return {
        chainId: CHAIN.baseSepolia,
        payee: requireAddress(d.chains["84532"].callbackProxy, "Base callback proxy"),
        target: requireAddress(d.chains["84532"].relay, "Base relay"),
        rpc: rpc[CHAIN.baseSepolia]!,
        symbol: "ETH",
      };
    case "relay-unichain":
      return {
        chainId: CHAIN.unichainSepolia,
        payee: requireAddress(d.chains["1301"].callbackProxy, "Unichain callback proxy"),
        target: requireAddress(d.chains["1301"].relay, "Unichain relay"),
        rpc: rpc[CHAIN.unichainSepolia]!,
        symbol: "ETH",
      };
  }
}

async function readBridge(client: PublicClient, payee: Address, target: Address): Promise<{ reserves: bigint; debt: bigint; balance: bigint }> {
  const [reserves, debt, balance] = await Promise.all([
    client.readContract({ address: payee, abi: systemContractAbi, functionName: "reserves", args: [target] }),
    client.readContract({ address: payee, abi: callbackProxyAbi, functionName: "debt", args: [target] }),
    client.getBalance({ address: target }),
  ]);
  return { reserves, debt, balance };
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);
  const { values } = parseArgs({ args: rest, options: { target: { type: "string" }, amount: { type: "string" } } });
  const config = loadConfig();
  const deployments = loadDeployments(config.DEPLOYMENTS_PATH);
  const clients = makeClients(config);
  const rpc: Record<number, string> = {
    [CHAIN.lasna]: config.LASNA_RPC,
    [CHAIN.baseSepolia]: config.BASE_SEPOLIA_RPC,
    [CHAIN.unichainSepolia]: config.UNICHAIN_SEPOLIA_RPC,
  };
  const clientFor: Record<number, PublicClient> = {
    [CHAIN.lasna]: clients.lasna,
    [CHAIN.baseSepolia]: clients.base,
    [CHAIN.unichainSepolia]: clients.unichain,
  };

  if (command === "status") {
    for (const target of ["reactive", "relay-base", "relay-unichain"] as const) {
      try {
        const info = resolveTarget(target, deployments, rpc);
        const s = await readBridge(clientFor[info.chainId]!, info.payee, info.target);
        const state = s.debt > 0n ? "INACTIVE (in debt)" : "active";
        console.log(
          `${target.padEnd(15)} ${CHAINS[info.chainId as keyof typeof CHAINS].name.padEnd(17)} ${info.target}  reserves ${formatEther(s.reserves)} ${info.symbol}  debt ${formatEther(s.debt)}  balance ${formatEther(s.balance)}  ${state}`,
        );
      } catch (err) {
        console.log(`${target.padEnd(15)} unavailable: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const feed = deployments.chains["1301"].feed;
    if (feed) {
      const [publisher, last] = await Promise.all([
        clients.unichain.readContract({ address: feed, abi: whistleFeedAbi, functionName: "publisher" }),
        clients.unichain.readContract({ address: feed, abi: whistleFeedAbi, functionName: "lastPublisherTsMs" }),
      ]);
      const balance = await clients.unichain.getBalance({ address: publisher });
      console.log(`feed            Unichain Sepolia  ${feed}  publisher ${publisher} (${formatEther(balance)} ETH)  last publisher ts ${new Date(Number(last)).toISOString()}`);
    }
    for (const [chainId, relay] of [
      [CHAIN.baseSepolia, deployments.chains["84532"].relay],
      [CHAIN.unichainSepolia, deployments.chains["1301"].relay],
    ] as const) {
      if (!relay) continue;
      const lastTick = await clientFor[chainId]!.readContract({ address: relay, abi: whistleRelayAbi, functionName: "lastAnyTickLocalMs" });
      console.log(`relay           ${CHAINS[chainId].name.padEnd(17)} last heartbeat mirrored ${lastTick === 0n ? "never" : new Date(Number(lastTick)).toISOString()}`);
    }
    return;
  }

  if (command === "topup") {
    const target = values.target as Target | undefined;
    if (target !== "reactive" && target !== "relay-base" && target !== "relay-unichain") throw new Error("--target must be reactive, relay-base or relay-unichain");
    if (!values.amount || !(Number(values.amount) > 0)) throw new Error("--amount must be a positive number");
    if (!config.DEPLOYER_PRIVATE_KEY) throw new Error("DEPLOYER_PRIVATE_KEY is not set");
    const info = resolveTarget(target, deployments, rpc);
    const account = privateKeyToAccount(config.DEPLOYER_PRIVATE_KEY as Hex);
    const chain = makeChain(info.chainId, CHAINS[info.chainId as keyof typeof CHAINS].name, info.rpc, info.symbol);
    const wallet = createWalletClient({ account, chain, transport: http(info.rpc) });
    const hash = await wallet.writeContract({
      address: info.payee,
      abi: systemContractAbi,
      functionName: "depositTo",
      args: [info.target],
      value: parseEther(values.amount),
    });
    console.log(`depositTo(${info.target}) ${values.amount} ${info.symbol} sent: ${txUrl(info.chainId as keyof typeof CHAINS, hash)}`);
    const receipt = await clientFor[info.chainId]!.waitForTransactionReceipt({ hash });
    const after = await readBridge(clientFor[info.chainId]!, info.payee, info.target);
    console.log(`${receipt.status} in block ${receipt.blockNumber}; reserves ${formatEther(after.reserves)} ${info.symbol}, debt ${formatEther(after.debt)}`);
    return;
  }

  console.log(USAGE);
  process.exitCode = command ? 1 : 0;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
