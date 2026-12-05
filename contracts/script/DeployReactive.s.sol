// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { console } from "forge-std/console.sol";

import { WhistleReactive } from "../src/reactive/WhistleReactive.sol";
import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Deploys WhistleReactive on Lasna (step 2), subscribed to the recorded feed and funded with
///         `REACTIVE_FUNDING` wei of lREACT through the payable constructor.
/// @dev forge script script/DeployReactive.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY
contract DeployReactive is WhistleScript {
    function run() external returns (WhistleReactive rc) {
        _requireChain(LASNA);
        _assertSystemContract();
        _requireCode(SYSTEM_CONTRACT);
        address feed = _requireAddress(_key(UNICHAIN_SEPOLIA, "feed"));
        uint256 funding = vm.envUint("REACTIVE_FUNDING");

        vm.startBroadcast();
        rc = new WhistleReactive{ value: funding }(UNICHAIN_SEPOLIA, feed);
        vm.stopBroadcast();

        require(rc.FEED() == feed && rc.FEED_CHAIN_ID() == UNICHAIN_SEPOLIA, "feed not set");
        require(address(rc).balance >= funding, "funding not received");
        _writeAddress(_key(LASNA, "reactive"), address(rc));
        _recordDeployBlock(LASNA);

        console.log("WhistleReactive", address(rc));
        console.log("feed", feed);
        console.log("funding (wei)", funding);
    }
}
