// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { IPayable } from "@reactive/src/interfaces/IPayable.sol";
import { console } from "forge-std/console.sol";

import { IClock } from "../src/interfaces/IClock.sol";
import { IWhistleRelay } from "../src/interfaces/IWhistleRelay.sol";
import { LiquidityVault } from "../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../src/markets/WhistleBook.sol";
import { WhistleExchange } from "../src/markets/WhistleExchange.sol";
import { BaseClock } from "../src/relay/BaseClock.sol";
import { BlockClock } from "../src/relay/BlockClock.sol";
import { WhistleRelay } from "../src/relay/WhistleRelay.sol";
import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Relay, vaults, books and exchange for one destination chain, shared by the testnet and local scripts.
abstract contract MarketsDeployer is WhistleScript {
    struct Destination {
        IClock clock;
        WhistleRelay relay;
        LiquidityVault vault;
        WhistleBook book;
        LiquidityVault controlVault;
        WhistleBook controlBook;
        WhistleExchange exchange;
    }

    address internal constant BASE_SEPOLIA_USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address internal constant UNICHAIN_SEPOLIA_USDC = 0x31d0220469e10c4E71834a79b1f276d740d3768F;

    error UsdcMismatch(uint256 chainId, address pinned, address recorded);
    error WiringCheckFailed(string what);

    /// @dev Must run inside a broadcast. Deploys the relay with `funding` wei, two vault and book pairs and the
    /// exchange, binds each vault to its book and registers the three markets with the relay.
    function _deployDestination(
        IClock clock,
        address callbackProxy,
        address reactive,
        IERC20 usdc,
        uint256 funding,
        string memory chainName,
        string memory suffix
    ) internal returns (Destination memory d) {
        d.clock = clock;
        d.relay = new WhistleRelay{ value: funding }(IPayable(payable(callbackProxy)), reactive, clock);
        IWhistleRelay relay = IWhistleRelay(address(d.relay));

        d.vault = new LiquidityVault(
            usdc, string.concat("Whistle House USDC (", chainName, ")"), string.concat("whUSDC-", suffix)
        );
        d.book = new WhistleBook(relay, usdc, d.vault, true);
        d.vault.setBook(address(d.book));

        d.controlVault = new LiquidityVault(usdc, "Whistle Control House USDC", string.concat("wcUSDC-", suffix));
        d.controlBook = new WhistleBook(relay, usdc, d.controlVault, false);
        d.controlVault.setBook(address(d.controlBook));

        d.exchange = new WhistleExchange(relay, usdc);

        d.relay.registerMarket(address(d.book));
        d.relay.registerMarket(address(d.controlBook));
        d.relay.registerMarket(address(d.exchange));
    }

    /// @dev Reads every wiring getter back and reverts on the first mismatch.
    function _checkDestination(Destination memory d, address callbackProxy, address reactive, IERC20 usdc)
        internal
        view
    {
        if (address(d.relay._SERVICE_PROVIDER()) != callbackProxy) revert WiringCheckFailed("relay proxy");
        if (d.relay._CALLBACK_SENDER() != reactive) revert WiringCheckFailed("relay reactive");
        if (address(d.relay.CLOCK()) != address(d.clock)) revert WiringCheckFailed("relay clock");
        if (d.vault.book() != address(d.book) || d.controlVault.book() != address(d.controlBook)) {
            revert WiringCheckFailed("vault book");
        }
        if (d.vault.asset() != address(usdc) || d.controlVault.asset() != address(usdc)) {
            revert WiringCheckFailed("vault asset");
        }
        if (!d.book.DELAY_ENABLED() || d.controlBook.DELAY_ENABLED()) revert WiringCheckFailed("delay flags");
        address[3] memory markets = [address(d.book), address(d.controlBook), address(d.exchange)];
        for (uint256 i; i < markets.length; ++i) {
            if (!d.relay.isMarket(markets[i])) revert WiringCheckFailed("market registered");
            if (WhistleBook(markets[i]).relay() != address(d.relay)) revert WiringCheckFailed("market relay");
        }
        uint256 nowSec = d.clock.nowMs() / 1000;
        // the clock is checked against the chain's own timestamp, which is the point of this comparison
        // forge-lint: disable-next-line(block-timestamp)
        if (nowSec != block.timestamp) revert WiringCheckFailed("clock seconds");
    }

    function _recordDestination(uint256 chainId, Destination memory d) internal {
        _writeAddress(_key(chainId, "clock"), address(d.clock));
        _writeAddress(_key(chainId, "relay"), address(d.relay));
        _writeAddress(_key(chainId, "vault"), address(d.vault));
        _writeAddress(_key(chainId, "book"), address(d.book));
        _writeAddress(_key(chainId, "controlVault"), address(d.controlVault));
        _writeAddress(_key(chainId, "controlBook"), address(d.controlBook));
        _writeAddress(_key(chainId, "exchange"), address(d.exchange));
        _recordDeployBlock(chainId);
    }

    function _logDestination(Destination memory d) internal pure {
        console.log("clock", address(d.clock));
        console.log("relay", address(d.relay));
        console.log("vault", address(d.vault));
        console.log("book", address(d.book));
        console.log("controlVault", address(d.controlVault));
        console.log("controlBook", address(d.controlBook));
        console.log("exchange", address(d.exchange));
    }

    function _pinnedUsdc(uint256 chainId) internal pure returns (address) {
        return chainId == BASE_SEPOLIA ? BASE_SEPOLIA_USDC : UNICHAIN_SEPOLIA_USDC;
    }

    function _chainName(uint256 chainId) internal pure returns (string memory) {
        return chainId == BASE_SEPOLIA ? "Base Sepolia" : "Unichain Sepolia";
    }

    function _suffix(uint256 chainId) internal pure returns (string memory) {
        return chainId == BASE_SEPOLIA ? "B" : "U";
    }
}

/// @notice Steps 3 to 7 of the deployment order on Base Sepolia (84532) or Unichain Sepolia (1301): clock, relay
/// (funded with `RELAY_FUNDING` wei), Whistle vault and book, control vault and book, exchange, `setBook` and
/// `registerMarket` for all three markets. Records every address in `deployments/testnet.json`.
/// @dev Needs the reactive contract recorded under chain 5318007. The callback proxy and USDC are pinned per chain and
/// must match the deployments file.
///      RELAY_FUNDING=20000000000000000 forge script script/DeployDestination.s.sol --rpc-url base_sepolia \
///        --broadcast --private-key $DEPLOYER_PRIVATE_KEY
contract DeployDestination is MarketsDeployer {
    function run() external returns (Destination memory d) {
        uint256 chainId = block.chainid;
        address callbackProxy = _callbackProxy(chainId);
        _assertCallbackProxy(chainId);
        address recordedUsdc = _requireAddress(_key(chainId, "usdc"));
        if (recordedUsdc != _pinnedUsdc(chainId)) revert UsdcMismatch(chainId, _pinnedUsdc(chainId), recordedUsdc);
        _requireCode(callbackProxy);
        _requireCode(recordedUsdc);
        address reactive = _requireAddress(_key(LASNA, "reactive"));
        uint256 funding = vm.envOr("RELAY_FUNDING", uint256(0));
        IERC20 usdc = IERC20(recordedUsdc);

        vm.startBroadcast();
        IClock clock = chainId == BASE_SEPOLIA ? IClock(address(new BaseClock())) : IClock(address(new BlockClock()));
        d = _deployDestination(clock, callbackProxy, reactive, usdc, funding, _chainName(chainId), _suffix(chainId));
        vm.stopBroadcast();

        _checkDestination(d, callbackProxy, reactive, usdc);
        _recordDestination(chainId, d);
        _logDestination(d);
        console.log("relay funding (wei)", funding);
    }
}
