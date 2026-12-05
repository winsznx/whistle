import { spawn, type ChildProcess } from "node:child_process";
import { createTestClient, http } from "viem";
import { BASE_TIME_PREDEPLOY, CHAIN, SYSTEM_CONTRACT } from "@whistle/shared";
import { BASE_TIME_STUB_RUNTIME, SYSTEM_STUB_RUNTIME } from "./stubs.js";

export interface AnvilChain {
  chainId: number;
  port: number;
  rpcUrl: string;
}

export interface AnvilSet {
  unichain: AnvilChain;
  lasna: AnvilChain;
  base: AnvilChain;
  stop: () => void;
}

/** Default local ports, matching `scripts/local-up.sh`: 8545 Unichain Sepolia, 8546 Lasna, 8547 Base Sepolia. */
export const DEFAULT_PORTS = { unichain: 8545, lasna: 8546, base: 8547 } as const;

async function waitReady(rpcUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const res = await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_chainId", params: [] }),
      });
      if (res.ok) return;
    } catch {
      if (Date.now() > deadline) throw new Error(`anvil at ${rpcUrl} did not start`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function startAnvil(chainId: number, port: number, anvilBin: string): ChildProcess {
  return spawn(anvilBin, ["--chain-id", String(chainId), "--port", String(port), "--host", "127.0.0.1", "--silent"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
}

/**
 * Sets the harness stubs: the system contract stand-in at 0x8888...8888 on the Lasna chain and the BaseTime stand-in at
 * 0x4200...0030 on the Base chain. Must run before the reactive contract is deployed (its constructor subscribes).
 */
export async function installStubs(lasnaRpc: string, baseRpc: string): Promise<void> {
  const lasna = createTestClient({ mode: "anvil", transport: http(lasnaRpc) });
  await lasna.setCode({ address: SYSTEM_CONTRACT, bytecode: SYSTEM_STUB_RUNTIME });
  await lasna.setBalance({ address: SYSTEM_CONTRACT, value: 10n ** 24n });
  const base = createTestClient({ mode: "anvil", transport: http(baseRpc) });
  await base.setCode({ address: BASE_TIME_PREDEPLOY, bytecode: BASE_TIME_STUB_RUNTIME });
}

/** Starts the three local chains of PRD 21.3 (chain ids 1301, 5318007, 84532) and installs the stubs. */
export async function startAnvils(ports: { unichain: number; lasna: number; base: number } = DEFAULT_PORTS, anvilBin = "anvil"): Promise<AnvilSet> {
  const specs = [
    { key: "unichain", chainId: CHAIN.unichainSepolia, port: ports.unichain },
    { key: "lasna", chainId: CHAIN.lasna, port: ports.lasna },
    { key: "base", chainId: CHAIN.baseSepolia, port: ports.base },
  ] as const;
  const procs = specs.map((s) => startAnvil(s.chainId, s.port, anvilBin));
  const stop = (): void => {
    for (const p of procs) p.kill("SIGTERM");
  };
  try {
    const chains = specs.map((s) => ({ chainId: s.chainId, port: s.port, rpcUrl: `http://127.0.0.1:${s.port}` }));
    await Promise.all(chains.map((c) => waitReady(c.rpcUrl, 15_000)));
    const [unichain, lasna, base] = chains;
    if (!unichain || !lasna || !base) throw new Error("anvil start failed");
    await installStubs(lasna.rpcUrl, base.rpcUrl);
    return { unichain, lasna, base, stop };
  } catch (err) {
    stop();
    throw err;
  }
}
