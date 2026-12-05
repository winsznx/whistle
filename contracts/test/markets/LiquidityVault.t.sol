// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { ERC4626 } from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";

import { IHouseBook } from "../../src/interfaces/IHouseBook.sol";
import { OddsMath } from "../../src/libraries/OddsMath.sol";
import { Outcome } from "../../src/libraries/WhistleTypes.sol";
import { LiquidityVault } from "../../src/markets/LiquidityVault.sol";
import { WhistleBook } from "../../src/markets/WhistleBook.sol";
import { MarketsFixture } from "../harnesses/MarketsFixture.sol";

/// @dev The test contract is the book of `bare`, so it answers `pendingSettlement` with values the tests set.
contract LiquidityVaultTest is MarketsFixture, IHouseBook {
    LiquidityVault internal bare;
    uint256 internal markCollect;
    uint256 internal markPay;

    function setUp() public override {
        super.setUp();
        bare = new LiquidityVault(usdc, "Whistle House USDC (Unichain Sepolia)", "whUSDC-U");
        bare.setBook(address(this));
        _deposit(bare, lp, 100e6);
        usdc.mint(address(this), 1000e6);
        usdc.approve(address(bare), type(uint256).max);
    }

    function pendingSettlement() external view returns (uint256, uint256) {
        return (markCollect, markPay);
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

    // ---------------------------------------------------------------- M1: share price marked to resolved results

    function test_M1_TotalAssetsAddsPendingCollectAndSubtractsPendingPayout() public {
        bare.reserve(30e6);
        markCollect = 7e6;
        markPay = 20e6;
        assertEq(bare.totalAssets(), 100e6 + 7e6 - 20e6);
        assertEq(bare.freeAssets(), 70e6, "free assets stay cash minus reserved");
        assertLe(bare.maxWithdraw(lp), 70e6);
        assertApproxEqAbs(bare.maxWithdraw(lp), 70e6, 1);
    }

    function test_M1_MaxWithdrawStillCappedByCashWhenPendingCollectIsLarge() public {
        bare.reserve(90e6);
        markCollect = 50e6;
        assertEq(bare.totalAssets(), 150e6);
        uint256 max = bare.maxWithdraw(lp);
        assertLe(max, 10e6);
        assertApproxEqAbs(max, 10e6, 1);
        vm.prank(lp);
        bare.withdraw(max, lp, lp);
        assertGe(usdc.balanceOf(address(bare)), bare.reserved());
    }

    function test_M1_TotalAssetsIsCashBeforeBookIsSet() public {
        LiquidityVault fresh = new LiquidityVault(usdc, "Fresh", "F");
        _deposit(fresh, alice, 3e6);
        assertEq(fresh.totalAssets(), 3e6);
    }

    /// @dev Exploit 1: an LP redeems after FULL_TIME is mirrored but before the winner claims. Unmarked, the LP left
    /// with a full 1,000 USDC and the remaining LP paid the whole win.
    function test_M1_RedeemAfterResultBeforeClaimDodgesNoLoss() public {
        address lp2 = makeAddr("lp2");
        _deposit(vault, lp2, SEED);
        _kickOff();
        uint256 id = _bet(alice, 5e6);
        _advanceAndTick(DELAY_PLUS_SKEW);
        _fullTime(1, 0);
        uint128 win = OddsMath.winnings(5e6, book.getBet(id).odds);
        assertEq(uint8(book.getBet(id).state), uint8(WhistleBook.BetState.WON));
        assertEq(book.pendingPayout(), win);
        assertEq(vault.totalAssets(), usdc.balanceOf(address(vault)) - win);

        uint256 shares = vault.balanceOf(lp2);
        assertEq(shares, vault.balanceOf(lp));
        vm.prank(lp2);
        uint256 got = vault.redeem(shares, lp2, lp2);

        uint256[] memory ids = new uint256[](1);
        ids[0] = id;
        vm.prank(alice);
        book.claim(ids);
        uint256 stayerValue = vault.previewRedeem(vault.balanceOf(lp));

        assertLe(got, stayerValue, "redeemer must not do better than the LP who stayed");
        assertApproxEqAbs(got, SEED - win / 2, 1);
        assertApproxEqAbs(stayerValue, SEED - win / 2, 1);
    }

    /// @dev Exploit 2: deposit after a result the house won, settle the losing stakes into the vault, redeem.
    /// Unmarked, the attacker took half of the losing stake from the existing LP.
    function test_M1_DepositSettleRedeemIsNotProfitable() public {
        _kickOff();
        vm.prank(alice);
        book.placeBet(MATCH, Outcome.AWAY, 5e6, 0);
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(1, 0);
        assertEq(book.pendingCollect(), 5e6);
        assertEq(usdc.balanceOf(address(book)), 5e6);

        address attacker = makeAddr("attacker");
        _deposit(vault, attacker, SEED);
        book.settleMatched(MATCH, 25);
        assertEq(book.pendingCollect(), 0);
        assertEq(usdc.balanceOf(address(book)), 0);

        uint256 shares = vault.balanceOf(attacker);
        vm.prank(attacker);
        uint256 got = vault.redeem(shares, attacker, attacker);
        assertLe(got, SEED, "attacker must not profit");
        assertApproxEqAbs(vault.previewRedeem(vault.balanceOf(lp)), SEED + 5e6, 1);
    }

    /// @dev Settling and claiming move cash between the book, the vault and winners but never the share price.
    function testFuzz_M1_SettleAndClaimsNeverMoveSharePrice(
        uint8 n,
        uint256 seed,
        uint8 homeGoals,
        uint8 awayGoals,
        bool claimBeforeSettle
    ) public {
        n = uint8(bound(n, 1, 8));
        homeGoals = uint8(bound(homeGoals, 0, 5));
        awayGoals = uint8(bound(awayGoals, 0, 5));
        _kickOff();
        address[] memory bettors = new address[](n);
        uint256[] memory ids = new uint256[](n);
        for (uint256 i; i < n; ++i) {
            bettors[i] = _account(i);
            uint256 r = uint256(keccak256(abi.encode(seed, i)));
            uint128 stake = uint128(bound(r >> 8, 0.5e6, 2e6));
            vm.prank(bettors[i]);
            ids[i] = book.placeBet(MATCH, Outcome(r % 3), stake, 0);
        }
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);

        uint256 before = vault.totalAssets();
        _fullTime(homeGoals, awayGoals);
        uint256 marked = vault.totalAssets();
        uint256 supply = vault.totalSupply();

        if (claimBeforeSettle) _claimWinners(bettors, ids, marked);
        book.settleMatched(MATCH, 25);
        assertEq(vault.totalAssets(), marked);
        _claimWinners(bettors, ids, marked);

        assertEq(vault.totalSupply(), supply);
        assertEq(book.pendingCollect(), 0);
        assertEq(book.pendingPayout(), 0);
        assertEq(vault.reserved(), 0);
        assertEq(usdc.balanceOf(address(vault)), marked);
        assertEq(usdc.balanceOf(address(book)), 0);
        assertLe(marked, before + 16e6);
    }

    function test_M1_AbandonedMatchNeverMovesSharePrice() public {
        _kickOff();
        _bet(alice, 5e6);
        _advanceAndTick(DELAY_PLUS_SKEW);
        uint256 before = vault.totalAssets();
        _abandon();
        book.settleMatched(MATCH, 25);
        assertEq(vault.totalAssets(), before);
        assertEq(book.pendingCollect(), 0);
        assertEq(book.pendingPayout(), 0);
        assertEq(vault.reserved(), 0);
    }

    function test_M1_PendingSettlementReportsBothSides() public {
        _kickOff();
        uint256 homeBet = _bet(alice, 4e6);
        vm.prank(bob);
        book.placeBet(MATCH, Outcome.DRAW, 3e6, 0);
        _advanceAndTick(DELAY_PLUS_SKEW);
        relay.setMaxItemsPerCall(0);
        _fullTime(2, 0);
        (uint256 toCollect, uint256 toPay) = book.pendingSettlement();
        assertEq(toCollect, 3e6);
        assertEq(toPay, OddsMath.winnings(4e6, book.getBet(homeBet).odds));
    }

    function _claimWinners(address[] memory bettors, uint256[] memory ids, uint256 marked) internal {
        for (uint256 i; i < ids.length; ++i) {
            WhistleBook.Bet memory b = book.getBet(ids[i]);
            bool won = b.state == WhistleBook.BetState.WON
                || (b.state == WhistleBook.BetState.MATCHED && b.outcome == book.result(MATCH));
            if (!won) continue;
            uint256[] memory one = new uint256[](1);
            one[0] = ids[i];
            vm.prank(bettors[i]);
            book.claim(one);
            assertEq(vault.totalAssets(), marked);
        }
    }
}
