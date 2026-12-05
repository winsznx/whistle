// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { console } from "forge-std/console.sol";

import { WhistleScript } from "./base/WhistleScript.sol";

/// @notice Reserve accounting shared by the Lasna system contract and the callback proxies.
interface IReactiveReserves {
    function depositTo(address contract_) external payable;
    function debt(address contract_) external view returns (uint256);
    function reserves(address contract_) external view returns (uint256);
}

/// @notice Tops up Reactive reserves with `FUND_AMOUNT` wei (step 9). On Lasna it deposits for WhistleReactive at the
///         system contract; on Base Sepolia or Unichain Sepolia it deposits for that chain's relay at the pinned
///         callback proxy. A deposit pays any debt first, then adds to reserves.
/// @dev forge script script/Fund.s.sol --rpc-url <lasna|base_sepolia|unichain_sepolia> --broadcast \
///      --private-key $DEPLOYER_PRIVATE_KEY
contract Fund is WhistleScript {
    error NothingToFund();

    function run() external {
        (IReactiveReserves payee, address target) = _route();
        uint256 amount = vm.envUint("FUND_AMOUNT");
        if (amount == 0) revert NothingToFund();
        _requireCode(address(payee));
        _requireCode(target);

        console.log("chain", block.chainid);
        console.log("target", target);
        console.log("debt before", payee.debt(target));
        console.log("reserves before", payee.reserves(target));

        vm.broadcast();
        payee.depositTo{ value: amount }(target);

        console.log("debt after", payee.debt(target));
        console.log("reserves after", payee.reserves(target));
    }

    function _route() private view returns (IReactiveReserves payee, address target) {
        if (block.chainid == LASNA) {
            _assertSystemContract();
            return (IReactiveReserves(SYSTEM_CONTRACT), _requireAddress(_key(LASNA, "reactive")));
        }
        _assertCallbackProxy(block.chainid);
        return (IReactiveReserves(_callbackProxy(block.chainid)), _requireAddress(_key(block.chainid, "relay")));
    }
}
