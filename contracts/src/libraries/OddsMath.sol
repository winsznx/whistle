// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { SafeCast } from "@openzeppelin/contracts/utils/math/SafeCast.sol";

/// @title OddsMath
/// @notice Decimal odds arithmetic for Whistle markets. Odds are decimal odds x 10_000 (2.35 -> 23_500).
/// @dev Amounts that the house or a layer must lock (liabilities) round up. Amounts paid out round down.
library OddsMath {
    /// @notice Decimal odds of exactly 1.0000.
    uint32 internal constant ONE = 10_000;
    /// @notice Lowest book odds ever offered: 1.0100.
    uint32 internal constant MIN_BOOK_ODDS = 10_100;
    /// @notice Basis points denominator.
    uint32 internal constant BPS = 10_000;

    /// @notice Book odds after the house margin: `floor(fair * 10_000 / (10_000 + marginBps))`, floored at 1.0100.
    /// @param fairOdds Fair odds x 10_000.
    /// @param marginBps House margin in basis points.
    function bookOdds(uint32 fairOdds, uint16 marginBps) internal pure returns (uint32) {
        uint256 odds = uint256(fairOdds) * BPS / (uint256(BPS) + marginBps);
        // casting to 'uint32' is safe because odds <= fairOdds
        // forge-lint: disable-next-line(unsafe-typecast)
        return odds < MIN_BOOK_ODDS ? MIN_BOOK_ODDS : uint32(odds);
    }

    /// @notice What the other side must lock against a backer stake: `ceil(stake * (odds - 1))`.
    /// @param stake Backer stake in token base units.
    /// @param odds Odds x 10_000, at least 1.0000.
    function liability(uint128 stake, uint32 odds) internal pure returns (uint128) {
        uint256 num = uint256(stake) * (odds - ONE);
        return SafeCast.toUint128((num + ONE - 1) / ONE);
    }

    /// @notice Net winnings of a winning backer: `floor(stake * (odds - 1))`.
    /// @param stake Backer stake in token base units.
    /// @param odds Odds x 10_000, at least 1.0000.
    function winnings(uint128 stake, uint32 odds) internal pure returns (uint128) {
        return SafeCast.toUint128(uint256(stake) * (odds - ONE) / ONE);
    }

    /// @notice Total returned to a winning backer: `floor(stake * odds)`.
    /// @param stake Backer stake in token base units.
    /// @param odds Odds x 10_000, at least 1.0000.
    function payout(uint128 stake, uint32 odds) internal pure returns (uint128) {
        return SafeCast.toUint128(uint256(stake) * odds / ONE);
    }

    /// @notice `floor(amount * bps / 10_000)`.
    function bpsOf(uint128 amount, uint16 bps) internal pure returns (uint128) {
        return SafeCast.toUint128(uint256(amount) * bps / BPS);
    }
}
