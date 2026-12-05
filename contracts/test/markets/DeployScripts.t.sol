// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Test } from "forge-std/Test.sol";

import { DeployDestination, MarketsDeployer } from "../../script/DeployDestination.s.sol";
import { DeployLocal } from "../../script/DeployLocal.s.sol";
import { DeployVenueMarket } from "../../script/DeployVenueMarket.s.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { BaseClock } from "../../src/relay/BaseClock.sol";
import { BlockClock } from "../../src/relay/BlockClock.sol";
import { MockUSDC } from "../harnesses/MockUSDC.sol";

contract MillisStub {
    function timestampMillisPart() external pure returns (uint16) {
        return 400;
    }
}

/// @notice Runs the market deployment scripts in-process (no broadcast, so nothing is recorded) against a temporary
/// deployments file, with the callback proxy, USDC and BaseTime replaced by local code.
contract DeployScriptsTest is Test {
    address internal constant BASE_PROXY = 0x476F44b11F5C942c58f4c8E3d0300E5710743585;
    address internal constant UNICHAIN_PROXY = 0x775c9B990ADe401060B78D0e98684eEf8d2466C1;
    address internal constant BASE_USDC = 0x036CbD53842c5426634e7929541eC2318f3dCF7e;
    address internal constant UNICHAIN_USDC = 0x31d0220469e10c4E71834a79b1f276d740d3768F;
    address internal constant BASE_TIME = 0x4200000000000000000000000000000000000030;
    address internal constant REACTIVE = address(0xA11CE);

    string internal file;

    function setUp() public {
        vm.warp(1_764_950_400);
        file = string.concat(
            "../deployments/.markets-script-test-", vm.toString(uint256(uint160(address(this)))), ".json"
        );
        vm.etch(BASE_PROXY, hex"00");
        vm.etch(UNICHAIN_PROXY, hex"00");
        bytes memory usdcCode = address(new MockUSDC()).code;
        vm.etch(BASE_USDC, usdcCode);
        vm.etch(UNICHAIN_USDC, usdcCode);
        vm.etch(BASE_TIME, address(new MillisStub()).code);
        vm.deal(DEFAULT_SENDER, 1 ether);
    }

    function _removeFile() internal {
        if (vm.exists(file)) vm.removeFile(file);
    }

    /// @dev One sequential test: `vm.setEnv` is process-wide and test functions run in parallel, so every scenario
    /// that depends on the environment or the shared temporary file runs here, with state snapshots between them.
    function test_DeployScriptsEndToEnd() public {
        vm.setEnv("DEPLOYMENTS_FILE", file);
        vm.setEnv("RELAY_FUNDING", "1000");
        uint256 clean = vm.snapshotState();
        _deployDestinationBaseSepolia();
        vm.revertToState(clean);
        _deployDestinationUnichainSepolia();
        vm.revertToState(clean);
        _revertsWithoutReactive();
        vm.revertToState(clean);
        _revertsOnOtherChain();
        vm.revertToState(clean);
        _deployLocal();
        vm.revertToState(clean);
        _deployVenueMarket();
        vm.revertToState(clean);
        _deployLocalRefusesTestnetFile();
        _removeFile();
    }

    function test_RevertWhen_DeployLocalUnsupportedChain() public {
        DeployLocal script = new DeployLocal();
        vm.expectRevert(abi.encodeWithSelector(DeployLocal.UnsupportedChain.selector, block.chainid));
        script.run();
    }

    function _deployDestinationBaseSepolia() internal {
        _writeFile(REACTIVE, address(0));
        vm.chainId(84_532);
        MarketsDeployer.Destination memory d = new DeployDestination().run();

        assertEq(address(d.relay).balance, 1000);
        assertEq(d.relay._CALLBACK_SENDER(), REACTIVE);
        assertEq(address(d.relay._SERVICE_PROVIDER()), BASE_PROXY);
        assertEq(d.clock.nowMs(), block.timestamp * 1000 + 400);
        assertEq(address(BaseClock(address(d.clock)).BASE_TIME()), BASE_TIME);
        assertEq(d.vault.name(), "Whistle House USDC (Base Sepolia)");
        assertEq(d.vault.symbol(), "whUSDC-B");
        assertEq(d.controlVault.name(), "Whistle Control House USDC");
        assertEq(d.controlVault.symbol(), "wcUSDC-B");
        assertTrue(d.relay.isMarket(address(d.book)));
        assertTrue(d.relay.isMarket(address(d.controlBook)));
        assertTrue(d.relay.isMarket(address(d.exchange)));
        assertFalse(d.controlBook.DELAY_ENABLED());
        assertEq(address(d.book.USDC()), BASE_USDC);
        assertEq(d.relay.owner(), DEFAULT_SENDER);
        assertEq(d.book.owner(), DEFAULT_SENDER);
    }

    function _deployDestinationUnichainSepolia() internal {
        _writeFile(REACTIVE, address(0));
        vm.chainId(1301);
        MarketsDeployer.Destination memory d = new DeployDestination().run();

        assertEq(d.clock.nowMs(), block.timestamp * 1000 + 999);
        assertGt(address(BlockClock(address(d.clock))).code.length, 0);
        assertEq(d.vault.symbol(), "whUSDC-U");
        assertEq(d.vault.name(), "Whistle House USDC (Unichain Sepolia)");
        assertEq(d.controlVault.symbol(), "wcUSDC-U");
        assertEq(address(d.relay._SERVICE_PROVIDER()), UNICHAIN_PROXY);
    }

    function _revertsWithoutReactive() internal {
        _writeFile(address(0), address(0));
        vm.chainId(84_532);
        DeployDestination script = new DeployDestination();
        vm.expectRevert();
        script.run();
    }

    function _revertsOnOtherChain() internal {
        _writeFile(REACTIVE, address(0));
        vm.chainId(10);
        DeployDestination script = new DeployDestination();
        vm.expectRevert();
        script.run();
    }

    function _deployLocal() internal {
        _writeFile(address(0), address(0));
        vm.chainId(84_532);
        vm.setEnv("LOCAL_CALLBACK_PROXY", vm.toString(address(0xBEEF)));
        vm.setEnv("LOCAL_REACTIVE", vm.toString(REACTIVE));
        vm.setEnv("LOCAL_SEED_USDC", "250000000");
        (MarketsDeployer.Destination memory d, MockUSDC usdc) = new DeployLocal().run();

        assertEq(usdc.decimals(), 6);
        assertEq(d.vault.totalAssets(), 250e6);
        assertEq(d.controlVault.totalAssets(), 250e6);
        assertEq(address(d.relay._SERVICE_PROVIDER()), address(0xBEEF));
        assertEq(d.clock.nowMs(), block.timestamp * 1000 + 999);
        assertEq(usdc.balanceOf(DEFAULT_SENDER), 1_000_000e6 - 500e6);
    }

    function _deployVenueMarket() internal {
        _writeFile(REACTIVE, address(0));
        vm.chainId(84_532);
        MarketsDeployer.Destination memory d = new DeployDestination().run();
        _writeFile(REACTIVE, address(d.relay));
        vm.setEnv("VENUE_NAME", "Acme House USDC");
        vm.setEnv("VENUE_SYMBOL", "acUSDC");
        (LiquidityVault vault, WhistleBook book) = new DeployVenueMarket().run();

        assertEq(book.relay(), address(d.relay));
        assertEq(vault.book(), address(book));
        assertEq(vault.symbol(), "acUSDC");
        assertTrue(book.DELAY_ENABLED());
        assertFalse(d.relay.isMarket(address(book)));
        vm.prank(DEFAULT_SENDER);
        d.relay.registerMarket(address(book));
        assertTrue(d.relay.isMarket(address(book)));
    }

    function _deployLocalRefusesTestnetFile() internal {
        vm.chainId(1301);
        vm.setEnv("DEPLOYMENTS_FILE", "../deployments/testnet.json");
        DeployLocal script = new DeployLocal();
        vm.expectRevert(DeployLocal.RefusingTestnetFile.selector);
        script.run();
        vm.setEnv("DEPLOYMENTS_FILE", file);
    }

    function _writeFile(address reactive, address baseRelay) internal {
        string memory json = string.concat(
            '{"network":"testnet","chains":{"1301":{"usdc":"',
            vm.toString(UNICHAIN_USDC),
            '","callbackProxy":"',
            vm.toString(UNICHAIN_PROXY),
            '","feed":"","clock":"","relay":"","vault":"","book":"","exchange":"","controlVault":"","controlBook":"",',
            '"deployBlock":0},"84532":{"usdc":"',
            vm.toString(BASE_USDC),
            '","callbackProxy":"',
            vm.toString(BASE_PROXY),
            '","clock":"","relay":"',
            baseRelay == address(0) ? "" : vm.toString(baseRelay),
            '","vault":"","book":"","exchange":"","controlVault":"","controlBook":"","deployBlock":0},',
            '"5318007":{"system":"0x8888888888888888888888888888888888888888","reactive":"',
            reactive == address(0) ? "" : vm.toString(reactive),
            '","deployBlock":0}}}'
        );
        vm.writeFile(file, json);
    }
}
