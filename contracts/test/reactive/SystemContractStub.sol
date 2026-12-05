// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { ISystemContract } from "@reactive/src/interfaces/ISystemContract.sol";

/// @notice Stand-in for the Lasna system contract, etched at 0x8888...8888 in unit tests. Mirrors the real contract's
///         observable behaviour for subscriptions and V_1_0 callback requests (one event with the encoded config).
contract SystemContractStub {
    event Subscribe(
        address indexed subscriber,
        uint256 chainId,
        address contractAddress,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event CallbackRequest(
        uint256 indexed chainId,
        address indexed sender,
        address indexed recipient,
        ISystemContract.CallbackVersion version,
        bytes config
    );

    function subscribe(
        uint256 chainId,
        address contract_,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    ) external {
        emit Subscribe(msg.sender, chainId, contract_, topic0, topic1, topic2, topic3);
    }

    // forge-lint: disable-next-line(mixed-case-function)
    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory config) external {
        emit CallbackRequest(
            config.chainId, msg.sender, config.recipient, ISystemContract.CallbackVersion.V_1_0, abi.encode(config)
        );
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    receive() external payable { }
}
