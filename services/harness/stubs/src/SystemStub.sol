// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice Local harness stand-in for the Reactive system contract at 0x8888...8888 (runtime code set with
/// `anvil_setCode`). It records subscriptions and callback requests as events so the TypeScript delivery process can
/// read them from receipts. Test harness only: never used for evidence or the demo.
contract SystemStub {
    struct CallbackConfiguration_V_1_0 {
        uint256 chainId;
        address recipient;
        uint64 gasLimit;
        bytes payload;
    }

    event Subscribed(
        address indexed reactive,
        uint256 chainId,
        address origin,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event Unsubscribed(
        address indexed reactive,
        uint256 chainId,
        address origin,
        uint256 topic0,
        uint256 topic1,
        uint256 topic2,
        uint256 topic3
    );
    event CallbackRequested(
        address indexed reactive, uint256 indexed chainId, address indexed recipient, uint64 gasLimit, bytes payload
    );

    function subscribe(uint256 chainId, address origin, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external
    {
        emit Subscribed(msg.sender, chainId, origin, topic0, topic1, topic2, topic3);
    }

    function unsubscribe(uint256 chainId, address origin, uint256 topic0, uint256 topic1, uint256 topic2, uint256 topic3)
        external
    {
        emit Unsubscribed(msg.sender, chainId, origin, topic0, topic1, topic2, topic3);
    }

    function requestCallbackV_1_0(CallbackConfiguration_V_1_0 memory config) external {
        emit CallbackRequested(msg.sender, config.chainId, config.recipient, config.gasLimit, config.payload);
    }

    function requestCallback(uint8, bytes memory config) external {
        CallbackConfiguration_V_1_0 memory c = abi.decode(config, (CallbackConfiguration_V_1_0));
        emit CallbackRequested(msg.sender, c.chainId, c.recipient, c.gasLimit, c.payload);
    }

    function debt(address) external pure returns (uint256) {
        return 0;
    }

    function reserves(address) external pure returns (uint256) {
        return 0;
    }

    function depositTo(address) external payable { }

    receive() external payable { }
}
