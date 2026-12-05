// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

import { Ownable } from "@openzeppelin/contracts/access/Ownable.sol";
import { Pausable } from "@openzeppelin/contracts/utils/Pausable.sol";
import { Test } from "forge-std/Test.sol";

import { WhistleFeed } from "../../src/feed/WhistleFeed.sol";
import { MatchStatus, MatchTick, PlayKind } from "../../src/libraries/WhistleTypes.sol";

contract WhistleFeedTest is Test {
    uint32 internal constant MATCH = 3_869_685;
    uint32 internal constant OTHER = 3_869_686;
    bytes32 internal constant REF = keccak256("statsbomb:3869685");
    uint64 internal constant START = 1_800_000_000;

    WhistleFeed internal feed;
    address internal owner = makeAddr("owner");
    address internal publisher = makeAddr("publisher");
    address internal stranger = makeAddr("stranger");
    uint64 internal ts;

    event PublisherSet(address indexed publisher);
    event MaxDriftMsSet(uint64 maxDriftMs);
    event MatchListed(
        uint32 indexed matchId, string home, string away, uint64 kickoffMs, bytes32 sourceRef, uint32[3] preMatchOdds
    );
    event Play(
        uint32 indexed matchId,
        uint32 indexed seq,
        PlayKind kind,
        uint8 team,
        uint8 homeGoals,
        uint8 awayGoals,
        uint16 minute,
        bool open,
        MatchStatus status,
        uint64 publisherTsMs,
        bytes32 sourceRef
    );
    event Tick(uint64 publisherTsMs, MatchTick[] ticks);

    function setUp() public {
        vm.warp(START);
        ts = START * 1000;
        vm.prank(owner);
        feed = new WhistleFeed(publisher);
    }

    function test_Constructor_SetsOwnerPublisherAndDrift() public view {
        assertEq(feed.owner(), owner);
        assertEq(feed.publisher(), publisher);
        assertEq(feed.maxDriftMs(), 2_000);
        assertEq(feed.lastPublisherTsMs(), 0);
    }

    function test_RevertWhen_ConstructedWithZeroPublisher() public {
        vm.expectRevert(WhistleFeed.ZeroAddress.selector);
        new WhistleFeed(address(0));
    }

    function test_ListMatch_SetsStateAndEmits() public {
        uint64 at = _nextTs();
        vm.expectEmit(true, false, false, true, address(feed));
        emit MatchListed(MATCH, "Arsenal", "Chelsea", ts + 60_000, REF, _odds());
        vm.expectEmit(true, true, false, true, address(feed));
        emit Play(MATCH, 1, PlayKind.LISTED, 0, 0, 0, 0, true, MatchStatus.SCHEDULED, at, REF);

        vm.prank(publisher);
        feed.listMatch(MATCH, "Arsenal", "Chelsea", ts + 60_000, REF, _odds(), at);

        WhistleFeed.MatchState memory m = feed.matchState(MATCH);
        assertEq(uint8(m.status), uint8(MatchStatus.SCHEDULED));
        assertEq(m.seq, 1);
        assertTrue(m.open);
        assertEq(m.homeGoals, 0);
        assertEq(m.awayGoals, 0);
        assertEq(m.kickoffMs, ts + 60_000);
        assertEq(m.lastPublisherTsMs, at);
        assertEq(feed.lastPublisherTsMs(), at);
    }

    function test_MatchState_ReturnsNoneForUnknownMatch() public view {
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.NONE));
    }

    function test_RevertWhen_ListMatchByNonPublisher() public {
        vm.prank(stranger);
        vm.expectRevert(WhistleFeed.NotPublisher.selector);
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), _nextTs());
    }

    function test_RevertWhen_ListMatchTwice() public {
        _list(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.MatchExists.selector, MATCH));
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), at);
    }

    function test_RevertWhen_ListMatchWithOddsBelowFloor() public {
        uint32[3] memory odds = _odds();
        odds[1] = 10_099;
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadOdds.selector, MATCH));
        feed.listMatch(MATCH, "A", "B", ts, REF, odds, at);
    }

    function test_RevertWhen_ListMatchWithOddsAboveCap() public {
        uint32[3] memory odds = _odds();
        odds[2] = 10_000_001;
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadOdds.selector, MATCH));
        feed.listMatch(MATCH, "A", "B", ts, REF, odds, at);
    }

    function test_RevertWhen_Paused() public {
        vm.prank(owner);
        feed.pause();
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), at);
    }

    function test_Unpause_ResumesPublishing() public {
        vm.startPrank(owner);
        feed.pause();
        feed.unpause();
        vm.stopPrank();
        _list(MATCH);
        assertEq(feed.matchState(MATCH).seq, 1);
    }

    function test_PostPlay_IncrementsSeqAndEmits() public {
        _list(MATCH);
        _kickOff(MATCH);
        uint64 at = _nextTs();
        bytes32 ref = keccak256("goal");

        vm.expectEmit(true, true, false, true, address(feed));
        emit Play(MATCH, 3, PlayKind.GOAL, 1, 1, 0, 23, false, MatchStatus.LIVE, at, ref);
        vm.prank(publisher);
        feed.postPlay(MATCH, PlayKind.GOAL, 1, 1, 0, 23, false, at, ref);

        WhistleFeed.MatchState memory m = feed.matchState(MATCH);
        assertEq(m.seq, 3);
        assertFalse(m.open);
        assertEq(m.homeGoals, 1);
        assertEq(m.minute, 23);
        assertEq(m.lastPublisherTsMs, at);
    }

    function test_PostPlay_DerivesStatusFromKind() public {
        _list(MATCH);
        _play(MATCH, PlayKind.KICK_OFF, 0, 0, 0, true);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.LIVE));
        _play(MATCH, PlayKind.RED_CARD, 2, 0, 0, false);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.LIVE));
        _play(MATCH, PlayKind.HALF_TIME, 0, 0, 0, false);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.HALF_TIME));
        _play(MATCH, PlayKind.SECOND_HALF, 0, 0, 0, true);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.LIVE));
        _play(MATCH, PlayKind.FULL_TIME, 0, 0, 0, false);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.FINISHED));
    }

    function test_RepostFinalPlay_EmitsFinalPlayWithSameSeq() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 0, false);
        uint64 ftAt = _nextTs();
        bytes32 ftRef = keccak256("ft");
        vm.prank(publisher);
        feed.postPlay(MATCH, PlayKind.FULL_TIME, 0, 1, 0, 94, false, ftAt, ftRef);

        uint64 at = _nextTs();
        vm.expectEmit(true, true, false, true, address(feed));
        emit Play(MATCH, 4, PlayKind.FULL_TIME, 0, 1, 0, 94, false, MatchStatus.FINISHED, at, ftRef);
        vm.expectEmit(true, true, false, true, address(feed));
        emit WhistleFeed.PlayReposted(MATCH, 4, at);
        vm.prank(publisher);
        feed.repostFinalPlay(MATCH, at);

        assertEq(feed.matchState(MATCH).seq, 4);
        assertEq(feed.lastPublisherTsMs(), at);
    }

    function test_RevertWhen_RepostFinalPlayOnLiveMatch() public {
        _list(MATCH);
        _kickOff(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.NotFinal.selector, MATCH));
        feed.repostFinalPlay(MATCH, at);
    }

    function test_RevertWhen_RepostFinalPlayCallerNotPublisher() public {
        _list(MATCH);
        _play(MATCH, PlayKind.ABANDONED, 0, 0, 0, false);
        uint64 at = _nextTs();
        vm.expectRevert(WhistleFeed.NotPublisher.selector);
        feed.repostFinalPlay(MATCH, at);
    }

    function test_RevertWhen_FullTimePostedOpen() public {
        _list(MATCH);
        _kickOff(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.OpenMismatch.selector, MATCH));
        feed.postPlay(MATCH, PlayKind.FULL_TIME, 0, 0, 0, 90, true, at, REF);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.LIVE));
    }

    function test_RevertWhen_AbandonedPostedOpen() public {
        _list(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.OpenMismatch.selector, MATCH));
        feed.postPlay(MATCH, PlayKind.ABANDONED, 0, 0, 0, 0, true, at, REF);
    }

    /// @dev Every kind except the two final ones may still be posted open (the publisher decides bet start).
    function testFuzz_PostPlay_OnlyFinalKindsMustBeClosed(uint8 rawKind) public {
        PlayKind kind = PlayKind(bound(rawKind, uint8(PlayKind.KICK_OFF), uint8(PlayKind.BET_START)));
        _list(MATCH);
        _kickOff(MATCH);
        uint64 at = _nextTs();
        bool isFinal = kind == PlayKind.FULL_TIME || kind == PlayKind.ABANDONED;
        if (isFinal) vm.expectRevert(abi.encodeWithSelector(WhistleFeed.OpenMismatch.selector, MATCH));
        vm.prank(publisher);
        feed.postPlay(MATCH, kind, 0, 0, 0, 10, true, at, REF);
        if (!isFinal) assertTrue(feed.matchState(MATCH).open);
    }

    function test_PostPlay_AbandonedSetsStatus() public {
        _list(MATCH);
        _play(MATCH, PlayKind.ABANDONED, 0, 0, 0, false);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.ABANDONED));
    }

    function testFuzz_PostPlay_StatusUnchangedForInPlayKinds(uint8 rawKind) public {
        PlayKind kind = PlayKind(bound(rawKind, uint8(PlayKind.GOAL), uint8(PlayKind.VAR_DECISION)));
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, kind, 0, 0, 0, false);
        assertEq(uint8(feed.matchState(MATCH).status), uint8(MatchStatus.LIVE));
    }

    function test_PostPlay_VarDecisionMayRemoveOneHomeGoal() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 0, false);
        _play(MATCH, PlayKind.VAR_CHECK, 0, 1, 0, false);
        _play(MATCH, PlayKind.VAR_DECISION, 0, 0, 0, false);
        _play(MATCH, PlayKind.BET_START, 0, 0, 0, true);

        WhistleFeed.MatchState memory m = feed.matchState(MATCH);
        assertEq(m.homeGoals, 0);
        assertEq(m.seq, 6);
        assertTrue(m.open);
    }

    function test_PostPlay_VarDecisionMayRemoveOneAwayGoal() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 2, 0, 2, false);
        _play(MATCH, PlayKind.VAR_DECISION, 0, 0, 1, false);
        assertEq(feed.matchState(MATCH).awayGoals, 1);
    }

    function test_PostPlay_VarDecisionMayConfirmScore() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 0, false);
        _play(MATCH, PlayKind.VAR_DECISION, 0, 1, 0, false);
        assertEq(feed.matchState(MATCH).homeGoals, 1);
    }

    function test_RevertWhen_VarDecisionRemovesTwoGoals() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 2, 0, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(WhistleFeed.BadScore.selector);
        feed.postPlay(MATCH, PlayKind.VAR_DECISION, 0, 0, 0, 30, false, at, REF);
    }

    function test_RevertWhen_VarDecisionRemovesFromBothSides() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 1, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(WhistleFeed.BadScore.selector);
        feed.postPlay(MATCH, PlayKind.VAR_DECISION, 0, 0, 0, 30, false, at, REF);
    }

    function test_RevertWhen_VarDecisionRemovesOneAndAddsOne() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 0, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(WhistleFeed.BadScore.selector);
        feed.postPlay(MATCH, PlayKind.VAR_DECISION, 0, 0, 1, 30, false, at, REF);
    }

    function testFuzz_RevertWhen_GoalsDecreaseOutsideVarDecision(uint8 rawKind, bool homeSide) public {
        uint8 k = uint8(bound(rawKind, uint8(PlayKind.KICK_OFF), uint8(PlayKind.BET_START) - 1));
        if (k >= uint8(PlayKind.VAR_DECISION)) ++k;
        PlayKind kind = PlayKind(k);

        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.GOAL, 1, 1, 1, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(WhistleFeed.BadScore.selector);
        feed.postPlay(MATCH, kind, 0, homeSide ? 0 : 1, homeSide ? 1 : 0, 30, false, at, REF);
    }

    function test_RevertWhen_PostPlayByNonPublisher() public {
        _list(MATCH);
        vm.prank(stranger);
        vm.expectRevert(WhistleFeed.NotPublisher.selector);
        feed.postPlay(MATCH, PlayKind.KICK_OFF, 0, 0, 0, 0, true, _nextTs(), REF);
    }

    function test_RevertWhen_PostPlayOnUnknownMatch() public {
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.UnknownMatch.selector, MATCH));
        feed.postPlay(MATCH, PlayKind.KICK_OFF, 0, 0, 0, 0, true, at, REF);
    }

    function test_RevertWhen_PostPlayAfterFullTime() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.FULL_TIME, 0, 0, 0, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.MatchClosed.selector, MATCH));
        feed.postPlay(MATCH, PlayKind.BET_START, 0, 0, 0, 90, true, at, REF);
    }

    function test_RevertWhen_PostPlayAfterAbandoned() public {
        _list(MATCH);
        _play(MATCH, PlayKind.ABANDONED, 0, 0, 0, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.MatchClosed.selector, MATCH));
        feed.postPlay(MATCH, PlayKind.KICK_OFF, 0, 0, 0, 0, true, at, REF);
    }

    function test_RevertWhen_PostPlayIsListed() public {
        _list(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadKind.selector, PlayKind.LISTED));
        feed.postPlay(MATCH, PlayKind.LISTED, 0, 0, 0, 0, true, at, REF);
    }

    function testFuzz_RevertWhen_PostPlayTeamOutOfRange(uint8 team) public {
        team = uint8(bound(team, 3, type(uint8).max));
        _list(MATCH);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadTeam.selector, team));
        feed.postPlay(MATCH, PlayKind.KICK_OFF, team, 0, 0, 0, true, at, REF);
    }

    function test_RevertWhen_PublisherTimeDoesNotIncrease() public {
        _list(MATCH);
        uint64 last = feed.lastPublisherTsMs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.ClockNotIncreasing.selector, last, last));
        feed.postPlay(MATCH, PlayKind.KICK_OFF, 0, 0, 0, 0, true, last, REF);
    }

    function test_RevertWhen_PublisherTimeAheadOfChainBeyondDrift() public {
        uint64 at = ts + 2_001;
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.ClockDrift.selector, at, ts));
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), at);
    }

    function test_RevertWhen_PublisherTimeBehindChainBeyondDrift() public {
        vm.warp(START + 10);
        uint64 chainMs = (START + 10) * 1000;
        uint64 at = chainMs - 2_001;
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.ClockDrift.selector, at, chainMs));
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), at);
    }

    function testFuzz_PublisherTimeWithinDriftIsAccepted(uint64 offset, bool ahead) public {
        offset = uint64(bound(offset, 0, 2_000));
        vm.warp(START + 10);
        uint64 chainMs = (START + 10) * 1000;
        uint64 at = ahead ? chainMs + offset : chainMs - offset;
        vm.prank(publisher);
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), at);
        assertEq(feed.lastPublisherTsMs(), at);
    }

    function test_PublisherTimeIsGlobalAcrossMatches() public {
        _list(MATCH);
        uint64 last = feed.lastPublisherTsMs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.ClockNotIncreasing.selector, last, last));
        feed.listMatch(OTHER, "C", "D", ts, REF, _odds(), last);
    }

    function test_Tick_EmitsAndUpdatesMatchTime() public {
        _list(MATCH);
        _list(OTHER);
        _kickOff(MATCH);
        MatchTick[] memory ticks = new MatchTick[](2);
        ticks[0] = _entry(MATCH, 2, true);
        ticks[1] = _entry(OTHER, 1, true);
        uint64 at = _nextTs();

        vm.expectEmit(false, false, false, true, address(feed));
        emit Tick(at, ticks);
        vm.prank(publisher);
        feed.tick(at, ticks);

        assertEq(feed.matchState(MATCH).lastPublisherTsMs, at);
        assertEq(feed.matchState(OTHER).lastPublisherTsMs, at);
        assertEq(feed.lastPublisherTsMs(), at);
    }

    function test_Tick_AcceptsEightEntries() public {
        MatchTick[] memory ticks = new MatchTick[](8);
        for (uint32 i; i < 8; ++i) {
            _list(MATCH + i);
            ticks[i] = _entry(MATCH + i, 1, true);
        }
        uint64 at = _nextTs();
        vm.prank(publisher);
        feed.tick(at, ticks);
        assertEq(feed.lastPublisherTsMs(), at);
    }

    function test_Tick_AcceptsFinishedMatch() public {
        _list(MATCH);
        _kickOff(MATCH);
        _play(MATCH, PlayKind.FULL_TIME, 0, 0, 0, false);
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 3, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        feed.tick(at, ticks);
        assertEq(feed.matchState(MATCH).lastPublisherTsMs, at);
    }

    function test_RevertWhen_TickIsEmpty() public {
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadTickCount.selector, 0));
        feed.tick(at, new MatchTick[](0));
    }

    function test_RevertWhen_TickHasNineEntries() public {
        MatchTick[] memory ticks = new MatchTick[](9);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadTickCount.selector, 9));
        feed.tick(at, ticks);
    }

    function test_RevertWhen_TickByNonPublisher() public {
        _list(MATCH);
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 1, true);
        vm.prank(stranger);
        vm.expectRevert(WhistleFeed.NotPublisher.selector);
        feed.tick(_nextTs(), ticks);
    }

    function test_RevertWhen_TickNamesUnknownMatch() public {
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 1, true);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.UnknownMatch.selector, MATCH));
        feed.tick(at, ticks);
    }

    function testFuzz_RevertWhen_TickCarriesStaleOrFutureSeq(uint32 seq) public {
        _list(MATCH);
        _kickOff(MATCH);
        seq = uint32(bound(seq, 0, type(uint32).max - 1));
        if (seq >= 2) ++seq;
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, seq, true);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.SeqMismatch.selector, MATCH, 2, seq));
        feed.tick(at, ticks);
    }

    function test_RevertWhen_TickCarriesWrongOpen() public {
        _list(MATCH);
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 1, false);
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.OpenMismatch.selector, MATCH));
        feed.tick(at, ticks);
    }

    function test_RevertWhen_TickCarriesBadOdds() public {
        _list(MATCH);
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 1, true);
        ticks[0].fairOdds[0] = 0;
        uint64 at = _nextTs();
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.BadOdds.selector, MATCH));
        feed.tick(at, ticks);
    }

    function test_RevertWhen_TickTimeDoesNotIncrease() public {
        _list(MATCH);
        uint64 last = feed.lastPublisherTsMs();
        MatchTick[] memory ticks = new MatchTick[](1);
        ticks[0] = _entry(MATCH, 1, true);
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.ClockNotIncreasing.selector, last, last));
        feed.tick(last, ticks);
    }

    /// @dev I7: seq strictly increases per Play, and a heartbeat is only accepted with the current seq.
    function testFuzz_SeqIncreasesByOneAndTicksCarryCurrentSeq(uint8 plays) public {
        plays = uint8(bound(plays, 1, 40));
        _list(MATCH);
        _kickOff(MATCH);
        for (uint256 i; i < plays; ++i) {
            uint32 before = feed.matchState(MATCH).seq;
            bool open = i % 2 == 1;
            _play(MATCH, open ? PlayKind.BET_START : PlayKind.RED_CARD, 0, 0, 0, open);
            assertEq(feed.matchState(MATCH).seq, before + 1);

            MatchTick[] memory ticks = new MatchTick[](1);
            ticks[0] = _entry(MATCH, before, open);
            uint64 at = _nextTs();
            vm.prank(publisher);
            vm.expectRevert(abi.encodeWithSelector(WhistleFeed.SeqMismatch.selector, MATCH, before + 1, before));
            feed.tick(at, ticks);

            ticks[0].seq = before + 1;
            vm.prank(publisher);
            feed.tick(at, ticks);
        }
    }

    function test_SetPublisher_RotatesKey() public {
        address next = makeAddr("next");
        vm.expectEmit(true, false, false, false, address(feed));
        emit PublisherSet(next);
        vm.prank(owner);
        feed.setPublisher(next);
        assertEq(feed.publisher(), next);

        vm.prank(publisher);
        vm.expectRevert(WhistleFeed.NotPublisher.selector);
        feed.listMatch(MATCH, "A", "B", ts, REF, _odds(), _nextTs());
    }

    function test_RevertWhen_SetPublisherByNonOwner() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        feed.setPublisher(stranger);
    }

    function test_RevertWhen_SetPublisherToZero() public {
        vm.prank(owner);
        vm.expectRevert(WhistleFeed.ZeroAddress.selector);
        feed.setPublisher(address(0));
    }

    function testFuzz_SetMaxDriftMs_WithinBounds(uint64 v) public {
        v = uint64(bound(v, 500, 10_000));
        vm.expectEmit(false, false, false, true, address(feed));
        emit MaxDriftMsSet(v);
        vm.prank(owner);
        feed.setMaxDriftMs(v);
        assertEq(feed.maxDriftMs(), v);
    }

    function testFuzz_RevertWhen_SetMaxDriftMsOutOfBounds(uint64 v, bool high) public {
        v = high ? uint64(bound(v, 10_001, type(uint64).max)) : uint64(bound(v, 0, 499));
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(WhistleFeed.MaxDriftOutOfRange.selector, v));
        feed.setMaxDriftMs(v);
    }

    function test_RevertWhen_PauseByNonOwner() public {
        vm.prank(publisher);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, publisher));
        feed.pause();
    }

    function test_OwnershipTransferIsTwoStep() public {
        address next = makeAddr("nextOwner");
        vm.prank(owner);
        feed.transferOwnership(next);
        assertEq(feed.owner(), owner);
        assertEq(feed.pendingOwner(), next);
        vm.prank(next);
        feed.acceptOwnership();
        assertEq(feed.owner(), next);
    }

    function _list(uint32 matchId) internal {
        uint64 at = _nextTs();
        vm.prank(publisher);
        feed.listMatch(matchId, "Home", "Away", ts + 60_000, REF, _odds(), at);
    }

    function _kickOff(uint32 matchId) internal {
        _play(matchId, PlayKind.KICK_OFF, 0, 0, 0, true);
    }

    function _play(uint32 matchId, PlayKind kind, uint8 team, uint8 home, uint8 away, bool open) internal {
        uint64 at = _nextTs();
        vm.prank(publisher);
        feed.postPlay(matchId, kind, team, home, away, 10, open, at, REF);
    }

    function _entry(uint32 matchId, uint32 seq, bool open) internal pure returns (MatchTick memory t) {
        t.matchId = matchId;
        t.seq = seq;
        t.open = open;
        t.fairOdds = [uint32(21_000), uint32(34_000), uint32(36_000)];
    }

    function _odds() internal pure returns (uint32[3] memory) {
        return [uint32(20_500), uint32(35_000), uint32(38_000)];
    }

    /// @dev Advances chain time by one second and returns a publisher time 100 ms past it.
    function _nextTs() internal returns (uint64) {
        vm.warp(block.timestamp + 1);
        return uint64(block.timestamp) * 1000 + 100;
    }
}
