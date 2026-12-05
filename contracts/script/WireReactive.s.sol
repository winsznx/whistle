// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { console } from "forge-std/console.sol";

import { WhistleReactive } from "../src/reactive/WhistleReactive.sol";
import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Points WhistleReactive at the relays on Base Sepolia and Unichain Sepolia (step 8). Idempotent.
/// @dev Run after DeployDestination has recorded both relays.
///      forge script script/WireReactive.s.sol --rpc-url lasna --broadcast --private-key $DEPLOYER_PRIVATE_KEY
contract WireReactive is WhistleScript {
    function run() external {
        _requireChain(LASNA);
        WhistleReactive rc = WhistleReactive(payable(_requireAddress(_key(LASNA, "reactive"))));
        _requireCode(address(rc));

        uint256[2] memory destinations = [BASE_SEPOLIA, UNICHAIN_SEPOLIA];
        for (uint256 i; i < destinations.length; ++i) {
            uint256 chainId = destinations[i];
            _assertCallbackProxy(chainId);
            address relay = _requireAddress(_key(chainId, "relay"));

            if (rc.relayOf(chainId) == relay) {
                console.log("relay already set", chainId, relay);
                continue;
            }
            vm.broadcast();
            rc.setRelay(chainId, relay);
            require(rc.relayOf(chainId) == relay, "relay not set");
            console.log("relay set", chainId, relay);
        }
    }
}
