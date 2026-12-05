// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Script } from "forge-std/Script.sol";
import { VmSafe } from "forge-std/Vm.sol";
import { console } from "forge-std/console.sol";

/// @notice Shared plumbing for Whistle deployment scripts: chain ids, Reactive addresses pinned per chain, and typed
///         access to `deployments/testnet.json`.
/// @dev Set `DEPLOYMENTS_FILE` (a path under `../deployments`) to point a run at another file, for example a local copy.
///      Writes happen only under `--broadcast` or `--resume`, so a dry run never records simulated addresses.
abstract contract WhistleScript is Script {
    uint256 internal constant UNICHAIN_SEPOLIA = 1301;
    uint256 internal constant BASE_SEPOLIA = 84_532;
    uint256 internal constant LASNA = 5_318_007;

    address internal constant SYSTEM_CONTRACT = 0x8888888888888888888888888888888888888888;
    address internal constant BASE_SEPOLIA_CALLBACK_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;
    address internal constant UNICHAIN_SEPOLIA_CALLBACK_PROXY = 0x775c9B990ADe401060B78D0e98684eEf8d2466C1;

    string internal constant DEFAULT_DEPLOYMENTS_FILE = "../deployments/testnet.json";

    error WrongChain(uint256 expected, uint256 actual);
    error NoCallbackProxy(uint256 chainId);
    error CallbackProxyMismatch(uint256 chainId, address pinned, address recorded);
    error SystemContractMismatch(address pinned, address recorded);
    error MissingDeployment(string key);
    error NoCode(address target);

    /// @notice Callback proxy pinned for a destination chain. Never read from the deployments file.
    function _callbackProxy(uint256 chainId) internal pure returns (address) {
        if (chainId == BASE_SEPOLIA) return BASE_SEPOLIA_CALLBACK_PROXY;
        if (chainId == UNICHAIN_SEPOLIA) return UNICHAIN_SEPOLIA_CALLBACK_PROXY;
        revert NoCallbackProxy(chainId);
    }

    /// @notice Reverts unless the deployments file records the pinned callback proxy for `chainId`.
    function _assertCallbackProxy(uint256 chainId) internal view {
        address pinned = _callbackProxy(chainId);
        address recorded = _readAddress(_key(chainId, "callbackProxy"));
        if (recorded != pinned) revert CallbackProxyMismatch(chainId, pinned, recorded);
    }

    /// @notice Reverts unless the deployments file records the pinned Lasna system contract.
    function _assertSystemContract() internal view {
        address recorded = _readAddress(_key(LASNA, "system"));
        if (recorded != SYSTEM_CONTRACT) revert SystemContractMismatch(SYSTEM_CONTRACT, recorded);
    }

    function _requireChain(uint256 expected) internal view {
        if (block.chainid != expected) revert WrongChain(expected, block.chainid);
    }

    function _requireCode(address target) internal view {
        if (target.code.length == 0) revert NoCode(target);
    }

    function _deploymentsFile() internal view returns (string memory) {
        return vm.envOr("DEPLOYMENTS_FILE", string(DEFAULT_DEPLOYMENTS_FILE));
    }

    function _key(uint256 chainId, string memory field) internal pure returns (string memory) {
        return string.concat(".chains.", vm.toString(chainId), ".", field);
    }

    /// @return The address stored at `key`, or `address(0)` if the value is an empty string.
    function _readAddress(string memory key) internal view returns (address) {
        string memory value = vm.parseJsonString(vm.readFile(_deploymentsFile()), key);
        return bytes(value).length == 0 ? address(0) : vm.parseAddress(value);
    }

    function _requireAddress(string memory key) internal view returns (address value) {
        value = _readAddress(key);
        if (value == address(0)) revert MissingDeployment(key);
    }

    function _writeAddress(string memory key, address value) internal {
        _write(key, vm.toString(value));
    }

    /// @notice Records the current block as the chain's first Whistle block unless an earlier one is already recorded.
    function _recordDeployBlock(uint256 chainId) internal {
        string memory key = _key(chainId, "deployBlock");
        uint256 recorded = vm.parseJsonUint(vm.readFile(_deploymentsFile()), key);
        if (recorded == 0 || block.number < recorded) _write(key, vm.toString(block.number));
    }

    function _write(string memory key, string memory value) private {
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast) || vm.isContext(VmSafe.ForgeContext.ScriptResume);
        if (!live) {
            console.log("dry run, not recorded:", key, value);
            return;
        }
        vm.writeJson(value, _deploymentsFile(), key);
    }
}
