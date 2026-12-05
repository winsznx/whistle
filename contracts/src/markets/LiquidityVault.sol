// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable, Ownable2Step } from "@openzeppelin/contracts/access/Ownable2Step.sol";
import { ERC20 } from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { ERC4626 } from "@openzeppelin/contracts/token/ERC20/extensions/ERC4626.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";

import { IHouseBook } from "../interfaces/IHouseBook.sol";

/// @title LiquidityVault
/// @notice ERC-4626 house vault that takes the other side of one book's bets. Liability for open bets is reserved
/// and cannot be withdrawn.
/// @dev The share price is marked to resolved results: `totalAssets()` adds losing stakes the book still holds and
/// subtracts winnings not yet claimed, both for matches the book has resolved. Settling and claiming then move cash
/// without moving the share price, so nobody gains by depositing or redeeming between a result and its settlement.
/// Withdrawals stay limited by cash on hand: `freeAssets() = balance - reserved`.
contract LiquidityVault is ERC4626, Ownable2Step {
    using SafeERC20 for IERC20;

    /// @notice The only book allowed to reserve, release, pay out and collect. Set once.
    address public book;
    /// @notice Liability currently held back for open bets.
    uint256 public reserved;

    event BookSet(address book);
    event Reserved(uint256 amount, uint256 total);
    event Released(uint256 amount, uint256 total);
    event Paid(address indexed to, uint256 amount);
    event Collected(uint256 amount);

    error OnlyBook();
    error BookAlreadySet();
    error InsufficientFree();
    error ZeroAddress();

    modifier onlyBook() {
        if (msg.sender != book) revert OnlyBook();
        _;
    }

    /// @param asset_ Settlement token (Circle testnet USDC).
    /// @param name_ Share token name, for example `Whistle House USDC (Base Sepolia)`.
    /// @param symbol_ Share token symbol, for example `whUSDC-B`.
    constructor(IERC20 asset_, string memory name_, string memory symbol_)
        ERC4626(asset_)
        ERC20(name_, symbol_)
        Ownable(msg.sender)
    { }

    /// @notice Bind the book. Callable once by the owner.
    /// @param b The book contract.
    function setBook(address b) external onlyOwner {
        if (book != address(0)) revert BookAlreadySet();
        if (b == address(0)) revert ZeroAddress();
        book = b;
        emit BookSet(b);
    }

    /// @notice Hold back `a` of free assets as liability for a new bet.
    /// @param a Liability in asset units.
    function reserve(uint256 a) external onlyBook {
        if (freeAssets() < a) revert InsufficientFree();
        uint256 total = reserved + a;
        reserved = total;
        emit Reserved(a, total);
    }

    /// @notice Return `a` of reserved liability to free assets.
    /// @param a Liability in asset units.
    function release(uint256 a) external onlyBook {
        uint256 total = reserved - a;
        reserved = total;
        emit Released(a, total);
    }

    /// @notice Release `a` of reserved liability and transfer it to `to`.
    /// @param to Recipient.
    /// @param a Amount in asset units.
    function payout(address to, uint256 a) external onlyBook {
        uint256 total = reserved - a;
        reserved = total;
        emit Released(a, total);
        emit Paid(to, a);
        IERC20(asset()).safeTransfer(to, a);
    }

    /// @notice Pull `a` from the book into the vault (losing stakes).
    /// @param a Amount in asset units.
    function collect(uint256 a) external onlyBook {
        emit Collected(a);
        IERC20(asset()).safeTransferFrom(msg.sender, address(this), a);
    }

    /// @notice Cash in the vault not reserved for open bets. Withdrawals and new liability are limited by it.
    function freeAssets() public view returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        return cash > reserved ? cash - reserved : 0;
    }

    /// @notice Cash plus losing stakes the book still holds for resolved matches, minus winnings owed on them.
    /// @dev Winnings owed are part of `reserved`, which never exceeds cash, so the result cannot underflow.
    function totalAssets() public view override returns (uint256) {
        uint256 cash = IERC20(asset()).balanceOf(address(this));
        address b = book;
        if (b == address(0)) return cash;
        (uint256 toCollect, uint256 toPay) = IHouseBook(b).pendingSettlement();
        return cash + toCollect - toPay;
    }

    /// @inheritdoc ERC4626
    function maxWithdraw(address owner) public view override returns (uint256) {
        return Math.min(super.maxWithdraw(owner), freeAssets());
    }

    /// @inheritdoc ERC4626
    function maxRedeem(address owner) public view override returns (uint256) {
        return Math.min(super.maxRedeem(owner), _convertToShares(freeAssets(), Math.Rounding.Floor));
    }

    function _decimalsOffset() internal pure override returns (uint8) {
        return 6;
    }
}
