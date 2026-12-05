import { parseArgs } from "node:util";
import { pino } from "pino";
import { getAddress, type Address } from "viem";
import { CHAIN, loadDeployments } from "@whistle/shared";
import { DEFAULT_PORTS, installStubs, startAnvils } from "./anvil.js";
import { DeliveryHarness } from "./delivery.js";

const USAGE = `Local three-chain test harness (PRD 21.3). Test harness only: never used for evidence or the demo.

Usage:
  harness up                       start Anvil 1301 (:8545), 5318007 (:8546), 84532 (:8547) and install the stubs
  harness stubs                    install the stubs on already running chains
  harness deliver [--manifest p] [--from head|genesis]
                                   deliver feed logs to the reactive contract and its callbacks to the relays,
                                   from the current head (default; a restart does not replay history) or block 0
  harness run [--manifest p]       up + deliver

Callback proxies are read from the manifest (default deployments/local.json, written by DeployLocal.s.sol);
the testnet proxy addresses are used when the manifest has none.`;

const log = pino({ name: "harness", level: process.env.LOG_LEVEL ?? "info" });
const POLL_MS = 200;

const RPC = {
  unichain: process.env.HARNESS_UNICHAIN_RPC ?? `http://127.0.0.1:${DEFAULT_PORTS.unichain}`,
  lasna: process.env.HARNESS_LASNA_RPC ?? `http://127.0.0.1:${DEFAULT_PORTS.lasna}`,
  base: process.env.HARNESS_BASE_RPC ?? `http://127.0.0.1:${DEFAULT_PORTS.base}`,
};

const TESTNET_PROXIES: Record<number, Address> = {
  [CHAIN.unichainSepolia]: "0x775c9B990ADe401060B78D0e98684eEf8d2466C1",
  [CHAIN.baseSepolia]: "0x476F44b11F5C942c58f4c8E3d0300E5710743585",
};

function proxiesFrom(manifest: string): Record<number, Address> {
  try {
    const d = loadDeployments(manifest);
    return {
      [CHAIN.unichainSepolia]: getAddress(d.chains["1301"].callbackProxy || TESTNET_PROXIES[CHAIN.unichainSepolia] || ""),
      [CHAIN.baseSepolia]: getAddress(d.chains["84532"].callbackProxy || TESTNET_PROXIES[CHAIN.baseSepolia] || ""),
    };
  } catch {
    log.warn({ manifest }, "manifest not readable, using the testnet callback proxy addresses");
    return TESTNET_PROXIES;
  }
}

async function deliverForever(manifest: string, from: string): Promise<never> {
  const harness = new DeliveryHarness({
    lasnaRpc: RPC.lasna,
    originRpcs: { [CHAIN.unichainSepolia]: RPC.unichain, [CHAIN.baseSepolia]: RPC.base },
    destinationRpcs: { [CHAIN.unichainSepolia]: RPC.unichain, [CHAIN.baseSepolia]: RPC.base },
    proxies: proxiesFrom(manifest),
    log,
  });
  if (from === "head") await harness.skipHistory();
  log.info({ from }, "delivering (test harness only)");
  for (;;) {
    try {
      for (const r of await harness.step()) {
        log.info(
          { origin: r.originTx, reactTx: r.reactTx, reactOk: r.reactOk, callbacks: r.callbacks.map((c) => ({ chainId: c.chainId, ok: c.ok, tx: c.tx })) },
          "delivered",
        );
      }
    } catch (err) {
      log.warn({ err: String(err) }, "delivery pass failed");
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
}

async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  const { values } = parseArgs({
    args: rest,
    options: { manifest: { type: "string", default: "deployments/local.json" }, from: { type: "string", default: "head" } },
  });
  if (values.from !== "head" && values.from !== "genesis") throw new Error("--from must be head or genesis");
  if (command === "up" || command === "run") {
    const chains = await startAnvils();
    log.info({ unichain: chains.unichain.rpcUrl, lasna: chains.lasna.rpcUrl, base: chains.base.rpcUrl }, "local chains up, stubs installed");
    const stop = (): void => {
      chains.stop();
      process.exit(0);
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    if (command === "run") await deliverForever(values.manifest, values.from);
    return;
  }
  if (command === "stubs") {
    await installStubs(RPC.lasna, RPC.base);
    log.info("stubs installed");
    return;
  }
  if (command === "deliver") {
    await deliverForever(values.manifest, values.from);
    return;
  }
  console.error(USAGE);
  process.exitCode = 1;
}

main(process.argv.slice(2)).catch((err: unknown) => {
  log.error({ err: String(err) }, "harness failed");
  process.exit(1);
});
