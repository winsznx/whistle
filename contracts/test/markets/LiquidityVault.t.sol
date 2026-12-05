// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ERC4626 } from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import { Outcome } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { MarketsFixture } from "../harnesses/MarketsFixture.sol";

contract LiquidityVaultTest is MarketsFixture {
    LiquidityVault internal bare;

    function setUp() public override {
        super.setUp();
        bare = new LiquidityVault(usdc, "Whistle House USDC (Unichain Sepolia)", "whUSDC-U");
        bare.setBook(address(this));
        _deposit(bare, lp, 100e6);
        usdc.mint(address(this), 1000e6);
        usdc.approve(address(bare), type(uint256).max);
    }

    function test_F05_AC1_AssetIsSixDecimalUsdc() public view {
        assertEq(vault.asset(), address(usdc));
        assertEq(usdc.decimals(), 6);
        assertEq(vault.decimals(), 12);
        assertEq(vault.name(), "Whistle House USDC (Base Sepolia)");
        assertEq(vault.symbol(), "whUSDC-B");
        assertEq(bare.symbol(), "whUSDC-U");
    }

    function test_F05_AC2_MaxWithdrawAndRedeemCappedByFree() public {
        bare.reserve(60e6);
        assertEq(bare.freeAssets(), 40e6);
        assertEq(bare.maxWithdraw(lp), 40e6);
        assertEq(bare.convertToAssets(bare.maxRedeem(lp)), 40e6);

        vm.expectRevert(
            abi.encodeWithSelector(ERC4626.ERC4626ExceededMaxWithdraw.selector, lp, 40e6 + 1, uint256(40e6))
        );
        vm.prank(lp);
        bare.withdraw(40e6 + 1, lp, lp);

        uint256 shares = bare.maxRedeem(lp);
        vm.prank(lp);
        bare.redeem(shares, lp, lp);
        assertGe(usdc.balanceOf(address(bare)), bare.reserved());
        assertEq(bare.maxWithdraw(lp), 0);
    }

    function test_F05_AC2_MaxWithdrawIsOwnBalanceWhenFreeIsLarger() public {
        _deposit(bare, alice, 10e6);
        bare.reserve(5e6);
        assertEq(bare.maxWithdraw(alice), 10e6);
        assertEq(bare.maxRedeem(alice), bare.balanceOf(alice));
    }

    function test_F05_AC2_BookBetLimitsLpWithdrawal() public {
        _kickOff();
        vm.prank(alice);
        book.placeBet(MATCH, Outcome.HOME, 5e6, 0);
        assertEq(vault.reserved(), 6_407_500);
        assertEq(vault.maxWithdraw(lp), SEED - 6_407_500);
    }

    function test_RevertWhen_F05_AC3_NotBook() public {
        vm.startPrank(alice);
        vm.expectRevert(LiquidityVault.OnlyBook.selector);
        bare.reserve(1);
        vm.expectRevert(LiquidityVault.OnlyBook.selector);
        bare.release(1);
        vm.expectRevert(LiquidityVault.OnlyBook.selector);
        bare.payout(alice, 1);
        vm.expectRevert(LiquidityVault.OnlyBook.selector);
        bare.collect(1);
        vm.stopPrank();
    }

    function test_F05_AC3_BookReserveReleasePayoutCollect() public {
        vm.expectEmit(address(bare));
        emit LiquidityVault.Reserved(30e6, 30e6);
        bare.reserve(30e6);

        vm.expectEmit(address(bare));
        emit LiquidityVault.Released(10e6, 20e6);
        bare.release(10e6);

        vm.expectEmit(address(bare));
        emit LiquidityVault.Released(5e6, 15e6);
        vm.expectEmit(address(bare));
        emit LiquidityVault.Paid(bob, 5e6);
        uint256 bobBefore = usdc.balanceOf(bob);
        bare.payout(bob, 5e6);
        assertEq(usdc.balanceOf(bob), bobBefore + 5e6);
        assertEq(bare.reserved(), 15e6);
        assertEq(bare.totalAssets(), 95e6);

        vm.expectEmit(address(bare));
        emit LiquidityVault.Collected(7e6);
        bare.collect(7e6);
        assertEq(bare.totalAssets(), 102e6);
    }

    function test_RevertWhen_F05_AC3_ReserveAboveFree() public {
        bare.reserve(100e6);
        vm.expectRevert(LiquidityVault.InsufficientFree.selector);
        bare.reserve(1);
    }

    function test_F05_AC4_InflationAttackUnprofitable() public {
        LiquidityVault fresh = new LiquidityVault(usdc, "Fresh", "F");
        address attacker = makeAddr("attacker");
        _deposit(fresh, attacker, 1);
        usdc.mint(attacker, 1000e6);
        vm.prank(attacker);
        assertTrue(usdc.transfer(address(fresh), 1000e6));

        _deposit(fresh, alice, 1000e6);
        assertGt(fresh.balanceOf(alice), 0);
        assertGe(fresh.previewRedeem(fresh.balanceOf(alice)), 999.99e6);
        assertLt(fresh.previewRedeem(fresh.balanceOf(attacker)), 1000e6);
    }

    function testFuzz_F05_AC5_SolventAfterReserveAndWithdraw(uint256 reserveAmt, uint256 withdrawAmt) public {
        reserveAmt = bound(reserveAmt, 0, 100e6);
        bare.reserve(reserveAmt);
        withdrawAmt = bound(withdrawAmt, 0, bare.maxWithdraw(lp));
        vm.prank(lp);
        bare.withdraw(withdrawAmt, lp, lp);
        assertGe(usdc.balanceOf(address(bare)), bare.reserved());
        assertEq(bare.freeAssets(), 100e6 - reserveAmt - withdrawAmt);
    }

    function test_RevertWhen_SetBookTwice() public {
        vm.expectRevert(LiquidityVault.BookAlreadySet.selector);
        bare.setBook(alice);
    }

    function test_RevertWhen_SetBookZero() public {
        LiquidityVault fresh = new LiquidityVault(usdc, "Fresh", "F");
        vm.expectRevert(LiquidityVault.ZeroAddress.selector);
        fresh.setBook(address(0));
    }

    function test_RevertWhen_SetBookNotOwner() public {
        LiquidityVault fresh = new LiquidityVault(usdc, "Fresh", "F");
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        fresh.setBook(alice);
    }

    function test_SetBookEmits() public {
        LiquidityVault fresh = new LiquidityVault(usdc, "Fresh", "F");
        vm.expectEmit(address(fresh));
        emit LiquidityVault.BookSet(alice);
        fresh.setBook(alice);
        assertEq(fresh.book(), alice);
    }

    function test_FreeAssetsZeroWhenFullyReserved() public {
        bare.reserve(100e6);
        assertEq(bare.freeAssets(), 0);
        assertEq(bare.maxWithdraw(lp), 0);
        assertEq(bare.maxRedeem(lp), 0);
    }
}
