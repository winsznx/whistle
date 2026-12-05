// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { console } from "forge-std/console.sol";

import { IClock } from "../src/interfaces/IClock.sol";
import { BlockClock } from "../src/relay/BlockClock.sol";
import { MockUSDC } from "../test/harnesses/MockUSDC.sol";
import { MarketsDeployer } from "./DeployDestination.s.sol";

/// @notice Local three-chain harness only: on an Anvil chain started with `--chain-id 84532` or `--chain-id 1301`,
/// deploys a 6-decimal MockUSDC with permit, a BlockClock, the relay and every market, then mints USDC to the
/// broadcaster and seeds both vaults. Never used for evidence or the demo.
/// @dev Env: `DEPLOYMENTS_FILE` (required, a copy of testnet.json under ../deployments, never testnet.json itself),
/// `LOCAL_CALLBACK_PROXY` (the address the harness impersonates as the callback proxy), `LOCAL_REACTIVE` (the reactive
/// contract on the local Lasna chain), optional `RELAY_FUNDING` and `LOCAL_SEED_USDC` (default 1,000 USDC per vault).
/// BaseTime does not exist on Anvil, so both chains use BlockClock.
///      DEPLOYMENTS_FILE=../deployments/local.json LOCAL_CALLBACK_PROXY=0x... LOCAL_REACTIVE=0x... \
///        forge script script/DeployLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --private-key $KEY
contract DeployLocal is MarketsDeployer {
    error UnsupportedChain(uint256 chainId);
    error RefusingTestnetFile();

    function run() external returns (Destination memory d, MockUSDC usdc) {
        uint256 chainId = block.chainid;
        if (chainId != BASE_SEPOLIA && chainId != UNICHAIN_SEPOLIA) revert UnsupportedChain(chainId);
        if (keccak256(bytes(_deploymentsFile())) == keccak256(bytes(DEFAULT_DEPLOYMENTS_FILE))) {
            revert RefusingTestnetFile();
        }
        address callbackProxy = vm.envAddress("LOCAL_CALLBACK_PROXY");
        address reactive = vm.envAddress("LOCAL_REACTIVE");
        uint256 funding = vm.envOr("RELAY_FUNDING", uint256(0));
        uint256 seed = vm.envOr("LOCAL_SEED_USDC", uint256(1000e6));

        vm.startBroadcast();
        (, address deployer,) = vm.readCallers();
        usdc = new MockUSDC();
        IClock clock = IClock(address(new BlockClock()));
        d = _deployDestination(clock, callbackProxy, reactive, usdc, funding, _chainName(chainId), _suffix(chainId));
        usdc.mint(deployer, 1_000_000e6);
        usdc.approve(address(d.vault), seed);
        usdc.approve(address(d.controlVault), seed);
        d.vault.deposit(seed, deployer);
        d.controlVault.deposit(seed, deployer);
        vm.stopBroadcast();

        _checkDestination(d, callbackProxy, reactive, usdc);
        _writeAddress(_key(chainId, "usdc"), address(usdc));
        _writeAddress(_key(chainId, "callbackProxy"), callbackProxy);
        _recordDestination(chainId, d);
        _logDestination(d);
        console.log("usdc", address(usdc));
    }
}
