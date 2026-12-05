// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

/// @notice What a `LiquidityVault` reads from its book to mark its share price to settled results.
interface IHouseBook {
    /// @notice Money that will move between the book and the vault for matches already resolved.
    /// @return toCollect Losing stakes of resolved matches still held by the book, owed to the vault.
    /// @return toPay Winnings of resolved matches still reserved in the vault, owed to winners who have not claimed.
    function pendingSettlement() external view returns (uint256 toCollect, uint256 toPay);
}
