// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { console } from "forge-std/console.sol";

import { IWhistleRelay } from "../src/interfaces/IWhistleRelay.sol";
import { LiquidityVault } from "../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../src/markets/WhistleBook.sol";
import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Integrator kit: deploys a venue's own WhistleBook and house vault against the existing Whistle relay on
/// this chain, then prints the `registerMarket` call the relay owner must send. The broadcaster owns both contracts.
/// @dev Env: `VENUE_NAME` (share token name), `VENUE_SYMBOL` (share token symbol), optional `VENUE_RELAY` and
/// `VENUE_USDC` (default to the addresses recorded in the deployments file for this chain).
///      VENUE_NAME="Acme House USDC" VENUE_SYMBOL=acUSDC forge script script/DeployVenueMarket.s.sol \
///        --rpc-url base_sepolia --broadcast --private-key $VENUE_PRIVATE_KEY
contract DeployVenueMarket is WhistleScript {
    function run() external returns (LiquidityVault vault, WhistleBook book) {
        uint256 chainId = block.chainid;
        address relay = vm.envOr("VENUE_RELAY", address(0));
        if (relay == address(0)) relay = _requireAddress(_key(chainId, "relay"));
        address usdc = vm.envOr("VENUE_USDC", address(0));
        if (usdc == address(0)) usdc = _requireAddress(_key(chainId, "usdc"));
        _requireCode(relay);
        _requireCode(usdc);
        string memory name = vm.envString("VENUE_NAME");
        string memory symbol = vm.envString("VENUE_SYMBOL");

        vm.startBroadcast();
        vault = new LiquidityVault(IERC20(usdc), name, symbol);
        book = new WhistleBook(IWhistleRelay(relay), IERC20(usdc), vault, true);
        vault.setBook(address(book));
        vm.stopBroadcast();

        require(book.relay() == relay && vault.book() == address(book), "wiring");
        console.log("vault", address(vault));
        console.log("book", address(book));
        console.log("The relay owner registers the book with:");
        console.log(
            string.concat(
                "cast send ",
                vm.toString(relay),
                " \"registerMarket(address)\" ",
                vm.toString(address(book)),
                " --rpc-url <rpc> --private-key <relay owner key>"
            )
        );
    }
}
