import type { Metadata } from "next";
import { CHAIN } from "@whistle/shared";
import { CodeBlock } from "@/components/ui/code-block";
import { chainName, explorerAddress } from "@/lib/chains";
import { CONTRACTS, DEPLOY_COMMIT, LASNA } from "@/lib/deployments";

export const metadata: Metadata = { title: "Integrate" };

const INTERFACE = `interface IWhistleMarket {
    /// called by the relay on every newer Play; must not revert for valid input
    function onPlay(uint32 matchId, uint32 seq, bool open, MatchStatus status,
                    uint8 homeGoals, uint8 awayGoals, uint16 maxItems) external;

    /// permissionless: matches or voids due items under the safety rule
    function processQueue(uint32 matchId, uint16 maxItems)
        external returns (uint16 processed, uint16 remaining);

    function relay() external view returns (address);
}`;

const IS_CLEAR = `// At queue time, store the play number and your own delay.
item.seq = relay.mirror(matchId).seq;
item.queuedAtMs = relay.nowMs();
item.delayPlusSkewMs = betDelayMs + skewMs;

// In processQueue: match only on a fresh heartbeat with the same play number.
if (relay.isClear(matchId, item.seq, item.queuedAtMs, item.delayPlusSkewMs)) {
    _match(item);
} else if (relay.mirror(matchId).seq > item.seq) {
    _void(item, VoidReason.PLAY_CHANGED);
}`;

const DEPLOY = `cd contracts
VENUE_NAME="Acme House USDC" VENUE_SYMBOL=acUSDC \\
  forge script script/DeployVenueMarket.s.sol \\
  --rpc-url base_sepolia --broadcast --private-key $VENUE_PRIVATE_KEY

# then the relay owner registers your market:
cast send <relay> "registerMarket(address)" <your market> --rpc-url <rpc>`;

const ROWS: { label: string; key: "relay" | "book" | "vault" | "exchange" | "controlBook" | "controlVault" | "usdc" | "callbackProxy" | "feed" }[] = [
  { label: "Relay", key: "relay" },
  { label: "Whistle book", key: "book" },
  { label: "House vault", key: "vault" },
  { label: "Whistle exchange", key: "exchange" },
  { label: "Control book, no bet delay", key: "controlBook" },
  { label: "Control vault", key: "controlVault" },
  { label: "Feed", key: "feed" },
  { label: "Circle test USDC", key: "usdc" },
  { label: "Reactive callback proxy", key: "callbackProxy" },
];

function Address({ chainId, address }: { chainId: number; address: string | null }) {
  if (!address) return <span className="text-muted">Not deployed yet</span>;
  const href = explorerAddress(chainId, address);
  return (
    <a href={href ?? "#"} target="_blank" rel="noreferrer noopener" className="num break-all text-[0.8125rem] underline decoration-line-strong underline-offset-[3px]">
      {address}
    </a>
  );
}

export default function IntegratePage() {
  return (
    <div className="container-site flex flex-col gap-14 pt-14 pb-8 sm:pt-20">
      <header className="flex max-w-[780px] flex-col gap-5">
        <h1 className="text-[2.5rem] leading-[1.05] font-semibold tracking-tight sm:text-[3.5rem]">Add bet delay and bet stop to your market</h1>
        <p className="text-[1.1875rem] text-ink-2">
          Your market implements one interface and registers with the Whistle relay on its chain. The relay tells you when play changes and when a queued bet is safe to match. No keeper, no server.
        </p>
      </header>
      <div className="grid gap-6 lg:grid-cols-2">
        <CodeBlock title="IWhistleMarket.sol" code={INTERFACE} />
        <CodeBlock title="relay.isClear(...) in your queue" code={IS_CLEAR} />
      </div>
      <CodeBlock title="Deploy your own book and vault" code={DEPLOY} />
      <section aria-labelledby="addr-title" className="flex flex-col gap-5" data-testid="addresses">
        <h2 id="addr-title" className="text-[1.75rem] font-semibold tracking-tight">
          Addresses
        </h2>
        <div className="grid gap-6 lg:grid-cols-2">
          {[CHAIN.baseSepolia, CHAIN.unichainSepolia].map((chainId) => (
            <div key={chainId} className="overflow-x-auto rounded-[16px] border border-line">
              <table className="w-full text-left text-[0.9375rem]">
                <caption className="border-b border-line bg-wash px-4 py-2.5 text-left text-[0.875rem] font-semibold">{chainName(chainId)}</caption>
                <tbody className="divide-y divide-line">
                  {ROWS.filter((r) => r.key !== "feed" || chainId === CHAIN.unichainSepolia).map((r) => (
                    <tr key={r.key}>
                      <th scope="row" className="px-4 py-3 align-top font-normal text-ink-2">
                        {r.label}
                      </th>
                      <td className="px-4 py-3">
                        <Address chainId={chainId} address={CONTRACTS[chainId][r.key]} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
        <div className="overflow-x-auto rounded-[16px] border border-line">
          <table className="w-full text-left text-[0.9375rem]">
            <caption className="border-b border-line bg-wash px-4 py-2.5 text-left text-[0.875rem] font-semibold">{chainName(CHAIN.lasna)}</caption>
            <tbody className="divide-y divide-line">
              <tr>
                <th scope="row" className="px-4 py-3 font-normal text-ink-2">
                  Reactive contract
                </th>
                <td className="px-4 py-3">
                  <Address chainId={CHAIN.lasna} address={LASNA.reactive} />
                </td>
              </tr>
              <tr>
                <th scope="row" className="px-4 py-3 font-normal text-ink-2">
                  System contract
                </th>
                <td className="px-4 py-3">
                  <Address chainId={CHAIN.lasna} address={LASNA.system} />
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        {DEPLOY_COMMIT ? <p className="num text-[0.8125rem] text-muted">Deployed from commit {DEPLOY_COMMIT}</p> : null}
      </section>
    </div>
  );
}
