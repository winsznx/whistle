// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { console } from "forge-std/console.sol";

import { WhistleFeed } from "../src/feed/WhistleFeed.sol";
import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Deploys WhistleFeed on Unichain Sepolia (step 1 of the deployment order) and records it.
/// @dev The broadcaster becomes the owner. The publisher is `PUBLISHER_ADDRESS`, or the address of
///      `PUBLISHER_PRIVATE_KEY` when that is unset.
///      forge script script/DeployFeed.s.sol --rpc-url unichain_sepolia --broadcast --private-key $DEPLOYER_PRIVATE_KEY
contract DeployFeed is WhistleScript {
    function run() external returns (WhistleFeed feed) {
        _requireChain(UNICHAIN_SEPOLIA);
        address publisher = vm.envOr("PUBLISHER_ADDRESS", address(0));
        if (publisher == address(0)) publisher = vm.addr(vm.envUint("PUBLISHER_PRIVATE_KEY"));

        vm.startBroadcast();
        feed = new WhistleFeed(publisher);
        vm.stopBroadcast();

        require(feed.publisher() == publisher, "publisher not set");
        _writeAddress(_key(UNICHAIN_SEPOLIA, "feed"), address(feed));
        _recordDeployBlock(UNICHAIN_SEPOLIA);

        console.log("WhistleFeed", address(feed));
        console.log("publisher", publisher);
        console.log("owner", feed.owner());
    }
}
