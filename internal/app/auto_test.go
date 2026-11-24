package app

import (
	"bytes"
	"context"
	"errors"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"gitlab.com/rogs/tkt/internal/apperr"
	"gitlab.com/rogs/tkt/internal/config"
	"gitlab.com/rogs/tkt/internal/gitx"
	"gitlab.com/rogs/tkt/internal/lock"
	"gitlab.com/rogs/tkt/internal/output"
)

func TestAutoStepTable(t *testing.T) {
	open := Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: -1}
	with := func(f Facts, edit func(*Facts)) Facts { edit(&f); return f }
	pause := func(why string) autoAct { return autoAct{Kind: actPause, Stop: why} }
	cases := []struct {
		f    Facts
		p    AutoPolicy
		m    autoMemory
		want autoAct
	}{
		{Facts{ID: "ACM-1", Agent: "working", Stage: "start"}, AutoPolicy{}, autoMemory{}, autoAct{Kind: actWait}},
		{Facts{ID: "ACM-1", Agent: "idle", Background: true}, AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		{Facts{ID: "ACM-1", Agent: "blocked"}, AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{Facts{ID: "ACM-1", Agent: "idle", LastStatus: "AWAITING_APPROVAL"}, AutoPolicy{}, autoMemory{}, pause(StopPlan)},
		{Facts{ID: "ACM-1", Agent: "idle", LastStatus: "AWAITING_APPROVAL"}, AutoPolicy{ApprovePlan: true}, autoMemory{}, autoAct{Kind: actApprove}},
		{Facts{ID: "ACM-1", Agent: "idle", LastStatus: "AWAITING_APPROVAL"}, AutoPolicy{ApprovePlan: true}, autoMemory{Last: "approve:@"}, pause(StopNoProgress)},
		{Facts{ID: "ACM-1", Agent: "idle", LastStatus: "BLOCKED"}, AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{Facts{ID: "ACM-1", Agent: "idle"}, AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{Facts{ID: "ACM-1", Agent: "idle", LastStatus: "READY_FOR_REVIEW"}, AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{Facts{ID: "ACM-1"}, AutoPolicy{}, autoMemory{}, pause(StopAgentMissing)},
		{Facts{ID: "ACM-1", Agent: "idle", Launch: "not_ready"}, AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{Facts{ID: "ACM-1", Launch: "launching"}, AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		{Facts{ID: "ACM-1", Agent: "unknown"}, AutoPolicy{}, autoMemory{}, pause(StopUnknown)},
		{with(open, func(f *Facts) { f.Checks = "pending" }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		{with(open, func(f *Facts) { f.BotWait = time.Hour }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		// With a bot, tkt auto never reviews: the bot in CI does.
		{with(open, func(f *Facts) { f.BotWait, f.Waited = time.Hour, time.Hour }), AutoPolicy{}, autoMemory{}, pause(StopBotSilent)},
		{open, AutoPolicy{}, autoMemory{}, autoAct{Kind: actRun, Stage: "review"}},
		// A head only the bot cleared gets review-pr before the steps, since
		// finish-ticket merges on its verdict; with that verdict, it is yours.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "CLEAR", true }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actRun, Stage: "review"}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.ReviewReady = "CLEAR", true, true }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopReadyForHuman}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "FINDINGS", true }), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 1}, autoAct{Kind: actRun, Stage: "address"}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "FINDINGS", true }), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 2}, pause(StopRoundLimit)},
		// Findings you accepted get no fix: the head is ready for you, or
		// for verify-pr where agent verification is on.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.Accepted = "FINDINGS", true, true }), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 2}, autoAct{Kind: actStop, Stop: StopReadyForHuman}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.Accepted, f.AgentVerify = "FINDINGS", true, true, true }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actRun, Stage: "verify"}},
		// A failed sync goes to a fresh session in a split, which spends a
		// round: sync-fix, or resolve for a conflict. The loop polls while
		// it works, since it waits on the ticket's own pane.
		{with(open, func(f *Facts) { f.SyncFail = "failed" }), AutoPolicy{MaxRounds: 2}, autoMemory{}, autoAct{Kind: actRun, Stage: "sync-fix"}},
		{with(open, func(f *Facts) { f.SyncFail = "conflict" }), AutoPolicy{MaxRounds: 2}, autoMemory{}, autoAct{Kind: actRun, Stage: "resolve"}},
		{with(open, func(f *Facts) { f.SyncFail = "failed" }), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 2}, pause(StopRoundLimit)},
		{with(open, func(f *Facts) { f.Fix = "working" }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		// With CI review on, the loop waits for the bot and never reviews.
		{with(open, func(f *Facts) { f.CIReview = true }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actPoll}},
		{with(open, func(f *Facts) {
			f.CIReview, f.Verdict, f.AtHead, f.ReviewReady, f.Yolo = true, "CLEAR", true, true, true
		}), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actRun, Stage: "verify"}},
		{with(open, func(f *Facts) { f.Fix, f.FixStatus = "idle", "BLOCKED" }), AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		// A moved base that merges clean is tkt sync's, with no agent and
		// no round, even past the round limit; a conflict needs resolve.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "STALE_BASE", true }), AutoPolicy{MaxRounds: 5}, autoMemory{}, autoAct{Kind: actSync}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.BaseMerge = "STALE_BASE", true, "clean" }), AutoPolicy{MaxRounds: 1}, autoMemory{Rounds: 1}, autoAct{Kind: actSync}},
		{with(open, func(f *Facts) { f.Mergeable, f.BaseMerge = "CONFLICTING", "clean" }), AutoPolicy{MaxRounds: 5}, autoMemory{}, autoAct{Kind: actSync}},
		{with(open, func(f *Facts) { f.Mergeable = "CONFLICTING" }), AutoPolicy{MaxRounds: 5}, autoMemory{}, autoAct{Kind: actRun, Stage: "resolve"}},
		{with(open, func(f *Facts) { f.BaseMerge = "conflict" }), AutoPolicy{MaxRounds: 5}, autoMemory{}, autoAct{Kind: actRun, Stage: "resolve"}},
		{with(open, func(f *Facts) { f.BaseMerge = "conflict" }), AutoPolicy{MaxRounds: 1}, autoMemory{Rounds: 1}, pause(StopRoundLimit)},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "STALE_BASE", true }), AutoPolicy{MaxRounds: 5}, autoMemory{Last: "sync:@h1"}, pause(StopNoProgress)},
		{with(open, func(f *Facts) { f.Checks = "fail" }), AutoPolicy{MaxRounds: 5}, autoMemory{}, autoAct{Kind: actRun, Stage: "ci"}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "READY_FOR_HUMAN", true }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopReadyForHuman}},
		// A yolo loop merges on its own: the autonomous merge, and its own
		// order once a sync carried it; steps verify-pr could not run pause
		// it. After the merge it waits for finish-ticket, which reports
		// a failure of the checks on the base.
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.Yolo, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, true, "PASSED", true
		}), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actMerge}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.Yolo, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, true, "PASSED", true
		}), AutoPolicy{Yolo: true}, autoMemory{Last: "merge:@h1"}, pause(StopNoProgress)},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.MergeSteps, f.MergeHead, f.MergeBy = "READY_FOR_HUMAN", true, true, "1", "h0", "autonomous"
		}), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actMerge}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.MergeSteps, f.MergeHead = "READY_FOR_HUMAN", true, true, "1", "h0"
		}), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actStop, Stop: StopMergeOrdered}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.Yolo, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, true, "INCOMPLETE", true
		}), AutoPolicy{Yolo: true}, autoMemory{}, pause(StopNeedsYou)},
		{with(open, func(f *Facts) { f.PRState, f.Agent = "MERGED", "working" }), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actWait}},
		{with(open, func(f *Facts) { f.PRState, f.LastStatus = "MERGED", "BLOCKED_POST_MERGE" }), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actStop, Stop: StopPostMergeFailed}},
		{with(open, func(f *Facts) { f.PRState, f.LastStatus = "MERGED", "DONE" }), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actStop, Stop: StopMerged}},
		// With agent verification on, a clean head gets verify-pr, which
		// spends no round; a failed step is a fix round; a report that
		// passed, or could not run every step, ends the loop for you.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.AgentVerify = "READY_FOR_HUMAN", true, true }), AutoPolicy{MaxRounds: 1}, autoMemory{Rounds: 1}, autoAct{Kind: actRun, Stage: "verify"}},
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.AgentVerify = "READY_FOR_HUMAN", true, true }), AutoPolicy{}, autoMemory{Last: "run:verify@h1"}, pause(StopNoProgress)},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.AgentVerify, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, "FAILED", true
		}), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 1}, autoAct{Kind: actRun, Stage: "address"}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.AgentVerify, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, "FAILED", true
		}), AutoPolicy{MaxRounds: 2}, autoMemory{Rounds: 2}, pause(StopRoundLimit)},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.AgentVerify, f.Verification, f.VerifyHeld = "CLEAR", true, true, true, "PASSED", true
		}), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopReadyForHuman}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.AgentVerify, f.Verification, f.VerifyHeld = "READY_FOR_HUMAN", true, true, "INCOMPLETE", true
		}), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopReadyForHuman}},
		// A yolo loop's own order waits its turn in the merge queue; any
		// other order is yours, and tkt watch carries it out.
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.MergeSteps, f.MergeBy, f.QueuePlace, f.QueueAhead = "READY_FOR_HUMAN", true, true, "1", "autonomous", 2, "ACM-7"
		}), AutoPolicy{Yolo: true}, autoMemory{}, autoAct{Kind: actPoll}},
		{with(open, func(f *Facts) {
			f.Verdict, f.AtHead, f.ReviewReady, f.MergeSteps, f.QueuePlace, f.QueueAhead = "READY_FOR_HUMAN", true, true, "1", 2, "ACM-7"
		}), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopMergeOrdered}},
		// A merge order is yours: tkt auto leaves it to tkt watch.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.ReviewReady, f.MergeSteps = "READY_FOR_HUMAN", true, true, "1" }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopMergeOrdered}},
		{with(open, func(f *Facts) { f.LastStatus = "AWAITING_POST_APPROVAL" }), AutoPolicy{}, autoMemory{}, pause(StopNeedsYou)},
		{with(open, func(f *Facts) { f.PRState = "MERGED" }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopMerged}},
		{with(open, func(f *Facts) { f.PRState = "CLOSED" }), AutoPolicy{}, autoMemory{}, autoAct{Kind: actStop, Stop: StopClosed}},
		// Right after the loop's own sync, the forge may still show the old
		// head: the loop waits for it instead of calling the sync useless.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead, f.ForgeLag = "STALE_BASE", true, true }), AutoPolicy{MaxRounds: 5}, autoMemory{Last: "sync:@h1"}, autoAct{Kind: actPoll}},
		// A ticket on hold pauses the loop, whatever its next step.
		{with(open, func(f *Facts) { f.Hold, f.Checks = true, "fail" }), AutoPolicy{MaxRounds: 5}, autoMemory{}, pause(StopHold)},
		{Facts{ID: "ACM-1", Agent: "working", Stage: "work", Hold: true}, AutoPolicy{}, autoMemory{}, pause(StopHold)},
		// address answered every finding without a new head: running it
		// again on the same head would change nothing.
		{with(open, func(f *Facts) { f.Verdict, f.AtHead = "FINDINGS", true }), AutoPolicy{MaxRounds: 5}, autoMemory{Last: "run:address@h1"}, pause(StopNoProgress)},
	}
	for _, tc := range cases {
		if got := autoStep(NextStep(tc.f), tc.f, tc.p, tc.m); got != tc.want {
			t.Errorf("%+v %+v %+v: got %+v, want %+v", tc.f, tc.p, tc.m, got, tc.want)
		}
	}
}

// simWorld is a ticket that moves as a script says: each agent turn and
// each poll applies the next change.
type simWorld struct {
	f       Facts
	started bool
	wanted  bool
	turns   []func(*Facts)
	polls   []func(*Facts)
	acts    []string
	mem     autoMemory
	stops   []string
	pauses  []string
	looks   int
	// slot is whether the loop holds a slot; slots counts the takes.
	slot  bool
	slots int
	// flip, when set, changes the facts on the confirming look.
	flip     func(*Facts)
	forgeErr int
	// failSync makes that many syncs fail, as with changes in the worktree.
	failSync int
	// fixSync makes that many syncs fail in a way a fresh session fixes, as
	// a push a hook refused; unseen keeps that failure from the next look.
	fixSync int
	unseen  bool
	resumes int
	// hold is what the status pages report; incidents records each time the
	// loop starts and stops waiting for one to end.
	hold      string
	incidents []bool
	// replaceAt is the look before which tkt is replaced, or 0 for never.
	replaceAt int
	// goneAt is the look at which the worktree is gone, or 0 for never.
	goneAt int
}

const simPoll = 30 * time.Second

func (w *simWorld) look(_ context.Context, fetch bool) (autoView, error) {
	w.looks++
	if w.forgeErr > 0 {
		w.forgeErr--
		return autoView{}, errForge{errors.New("HTTP 502")}
	}
	if fetch && w.flip != nil {
		w.flip(&w.f)
		w.flip = nil
	}
	if w.goneAt > 0 && w.looks >= w.goneAt {
		return autoView{Gone: true}, nil
	}
	n := NextStep(w.f)
	return autoView{Facts: w.f, Next: n, Phase: PhaseOf(w.f, n), Pane: "w1:p10", Started: w.started, Wanted: w.wanted, Hold: w.hold}, nil
}

func (w *simWorld) waitAgent(context.Context, string) error {
	if len(w.turns) == 0 {
		return errors.New("the script has no turn left")
	}
	w.turns[0](&w.f)
	w.turns = w.turns[1:]
	return nil
}

func (w *simWorld) sleep(_ context.Context, d time.Duration) error {
	if d == simPoll {
		if len(w.polls) == 0 {
			return errors.New("the script has no poll left")
		}
		w.polls[0](&w.f)
		w.polls = w.polls[1:]
	}
	return nil
}

func (w *simWorld) act(_ context.Context, a autoAct) error {
	if a.Kind == actSync {
		if w.failSync > 0 {
			w.failSync--
			return errStep{error: errors.New("ACM-1 has uncommitted changes"), stop: StopSyncFailed}
		}
		if w.fixSync > 0 {
			w.fixSync--
			if !w.unseen {
				w.f.SyncFail = syncFailure
			}
			return errStep{error: errors.New("git push to origin failed"), handover: true}
		}
		w.acts = append(w.acts, "sync")
		w.f.Head, w.f.Verdict, w.f.AtHead, w.f.Checks = "h2", "", false, "pending"
		return nil
	}
	name := a.Kind
	if a.Stage != "" {
		name += ":" + a.Stage
	}
	w.acts = append(w.acts, name)
	w.f.Agent = "working"
	switch a.Kind {
	case actStart:
		w.started, w.f.Stage = true, "start"
	case actApprove:
		w.f.Stage = "work"
	default:
		w.f.Stage = a.Stage
	}
	return nil
}

func (w *simWorld) remember(m autoMemory, _ ...string)      { w.mem = m }
func (w *simWorld) stopped(stop string, _ autoView)         { w.stops = append(w.stops, stop) }
func (w *simWorld) paused(why string, _ autoView, _ string) { w.pauses = append(w.pauses, why) }
func (w *simWorld) resumed()                                { w.resumes++ }
func (w *simWorld) dropSlot()                               { w.slot = false }
func (w *simWorld) waitIncident(on bool, _ string)          { w.incidents = append(w.incidents, on) }
func (w *simWorld) now() time.Time                          { return time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC) }

func (w *simWorld) replaced() bool { return w.replaceAt > 0 && w.looks >= w.replaceAt-1 && !w.slot }

func (w *simWorld) holdSlot(context.Context) (bool, error) {
	if !w.slot {
		w.slot = true
		w.slots++
	}
	return false, nil
}

func idle(status string) func(*Facts) {
	return func(f *Facts) { f.Agent, f.LastStatus = "idle", status }
}

// pushed is an agent turn that ends with a new head and pending checks.
func pushed(head string) func(*Facts) {
	return func(f *Facts) {
		f.Agent, f.LastStatus = "idle", "READY_FOR_REVIEW"
		f.PRState, f.Head, f.Checks, f.AtHead, f.Waited = "OPEN", head, "pending", false, 0
	}
}

func verdict(v string) func(*Facts) {
	return func(f *Facts) { f.Agent, f.Verdict, f.AtHead = "idle", v, true }
}

// reviewed is review-pr's turn that clears the head.
func reviewed(f *Facts) {
	f.Agent, f.LastStatus, f.Verdict, f.AtHead, f.ReviewReady = "idle", "READY_FOR_HUMAN", "READY_FOR_HUMAN", true, true
}

func TestAutoLoopDrivesToReadyForHuman(t *testing.T) {
	w := &simWorld{
		f:      Facts{ID: "ACM-1", Behind: -1, BotWait: 15 * time.Minute},
		wanted: true,
		turns: []func(*Facts){
			idle("AWAITING_APPROVAL"), // the plan
			pushed("h1"),              // work-ticket opens the pull request
			pushed("h2"),              // address after the bot's findings
			reviewed,                  // review-pr after the bot's CLEAR
		},
		polls: []func(*Facts){
			func(f *Facts) { f.Checks = "ok" }, // CI passes on h1
			verdict("FINDINGS"),                // the bot reviews h1
			func(f *Facts) { f.Checks = "ok" }, // CI passes on h2
			verdict("CLEAR"),                   // the bot clears h2
		},
	}
	res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{ApprovePlan: true, MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{"start", "approve", "run:address", "run:review"}
	if !slices.Equal(w.acts, want) {
		t.Errorf("acts: %v, want %v", w.acts, want)
	}
	if res.Stop != StopReadyForHuman || res.Rounds != 1 || len(res.Steps) != 4 || !slices.Equal(w.stops, []string{StopReadyForHuman}) {
		t.Errorf("result: %+v, stops %v", res, w.stops)
	}
	// A slot counts an agent at work: one from the start through the plan's
	// approval, given up while the loop waits for CI and the bot, one
	// more for address, and one for review-pr.
	if w.slots != 3 || w.slot {
		t.Errorf("slots taken %d, held at the end %v", w.slots, w.slot)
	}
}

// While a status page reports an incident, the loop sets no agent to work
// and spends no round: the fix waits until the incident ends, while a
// clean sync, which needs no agent, goes on.
func TestAutoLoopWaitsOutAnIncident(t *testing.T) {
	w := &simWorld{
		f:      Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "fail", Head: "h1", Behind: -1, BotWait: time.Hour},
		wanted: true, started: true,
		hold:  "GitHub: Actions major outage",
		turns: []func(*Facts){pushed("h2")},
	}
	w.polls = []func(*Facts){
		func(*Facts) {},                    // still down: no ci run, no round
		func(*Facts) { w.hold = "" },       // the incident ends
		func(f *Facts) { f.Checks = "ok" }, // CI passes on the fix
		verdict("READY_FOR_HUMAN"),
	}
	res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false)
	if err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(w.acts, []string{"run:ci"}) || res.Rounds != 1 || res.Stop != StopReadyForHuman {
		t.Errorf("acts %v, result %+v", w.acts, res)
	}
	if !slices.Equal(w.incidents, []bool{true, false}) || len(w.pauses) != 0 {
		t.Errorf("incident waits %v, pauses %v", w.incidents, w.pauses)
	}

	// --once says what it waits for, and why.
	w = &simWorld{f: Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "fail", Head: "h1", Behind: -1}, started: true, hold: "GitHub: Actions major outage"}
	res, err = autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Did != nil || res.Wait != WaitIncident || res.Hold != "GitHub: Actions major outage" || len(w.acts) != 0 || len(w.incidents) != 0 {
		t.Errorf("once: %+v %v, acts %v", res, err, w.acts)
	}

	// A clean sync needs no agent, so it goes on during the incident.
	w = &simWorld{f: Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: 2, Verdict: "STALE_BASE", AtHead: true, BaseMerge: "clean", BotWait: time.Hour}, started: true, hold: "GitHub: Actions major outage"}
	res, err = autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Did == nil || res.Did.Action != actSync || !slices.Equal(w.acts, []string{"sync"}) {
		t.Errorf("sync: %+v %v, acts %v", res, err, w.acts)
	}

	// A ticket that has not started waits to start.
	w = &simWorld{f: Facts{ID: "ACM-2", Behind: -1}, hold: "GitHub: Actions major outage"}
	res, err = autoLoop(context.Background(), w, "ACM-2", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Wait != WaitIncident || len(w.acts) != 0 {
		t.Errorf("start: %+v %v, acts %v", res, err, w.acts)
	}
}

func TestAutoLoopReviewsWithoutABot(t *testing.T) {
	w := &simWorld{
		f:       Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", LastStatus: "READY_FOR_REVIEW", Head: "h1", Checks: "ok", Behind: -1},
		started: true, wanted: true,
		turns: []func(*Facts){verdict("READY_FOR_HUMAN")},
	}
	res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false)
	if err != nil || res.Stop != StopReadyForHuman || !slices.Equal(w.acts, []string{"run:review"}) {
		t.Errorf("%+v %v %v", res, err, w.acts)
	}
}

func TestAutoLoopPausesForYou(t *testing.T) {
	plan := Facts{ID: "ACM-1", Agent: "idle", LastStatus: "AWAITING_APPROVAL", Behind: -1, BotWait: time.Hour}
	t.Run("a question, then on by itself", func(t *testing.T) {
		w := &simWorld{f: Facts{ID: "ACM-1", Agent: "blocked", Stage: "start", Behind: -1}, started: true, wanted: true,
			polls: []func(*Facts){
				func(*Facts) {},                         // still asking
				func(f *Facts) { f.Agent = "working" },  // you answered in its tab
				func(f *Facts) { f.PRState = "MERGED" }, // merged
			},
			turns: []func(*Facts){idle("AWAITING_APPROVAL")}}
		res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{ApprovePlan: true}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err == nil || !slices.Equal(w.pauses, []string{StopNeedsYou}) {
			t.Fatalf("%+v %v pauses %v", res, err, w.pauses)
		}
		// After the answer the plan came, and auto approved it.
		if !slices.Equal(w.acts, []string{"approve"}) {
			t.Errorf("acts: %v", w.acts)
		}
	})
	t.Run("a plan without approve-plan", func(t *testing.T) {
		w := &simWorld{f: plan, started: true, wanted: true, polls: []func(*Facts){
			func(*Facts) {},
			func(f *Facts) { f.Agent, f.Stage = "working", "work" }, // you approved it
		}, turns: []func(*Facts){pushed("h1")}}
		_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err == nil || !slices.Equal(w.pauses, []string{StopPlan}) || len(w.acts) != 0 {
			t.Errorf("%v pauses %v acts %v", err, w.pauses, w.acts)
		}
	})
	t.Run("round limit", func(t *testing.T) {
		w := &simWorld{f: Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: -1, Verdict: "FINDINGS", AtHead: true, BotWait: time.Hour},
			started: true, wanted: true, turns: []func(*Facts){pushed("h2")}, polls: []func(*Facts){
				func(f *Facts) { f.Checks = "ok" }, verdict("FINDINGS"),
			}}
		_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 1}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err == nil || !slices.Equal(w.pauses, []string{StopRoundLimit}) || !slices.Equal(w.acts, []string{"run:address"}) || w.slot {
			t.Errorf("%v pauses %v acts %v slot %v", err, w.pauses, w.acts, w.slot)
		}
	})
	t.Run("the decision changed before acting", func(t *testing.T) {
		w := &simWorld{f: plan, started: true, wanted: true, flip: func(f *Facts) { f.Agent = "blocked" }}
		_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{ApprovePlan: true}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err == nil || !slices.Equal(w.pauses, []string{StopNeedsYou}) || len(w.acts) != 0 {
			t.Errorf("%v pauses %v acts %v", err, w.pauses, w.acts)
		}
	})
}

func TestAutoLoopStops(t *testing.T) {
	merged := Facts{ID: "ACM-1", PRState: "MERGED", Agent: "idle", Behind: -1}
	t.Run("stopped", func(t *testing.T) {
		w := &simWorld{f: merged, started: true}
		res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err != nil || res.Stop != StopStopped {
			t.Errorf("%+v %v", res, err)
		}
	})
	t.Run("the worktree is gone", func(t *testing.T) {
		// The agent works when the worktree goes, as when tkt drop closes
		// its tab: the loop ends rather than drive a ticket nobody has.
		w := &simWorld{f: Facts{ID: "ACM-1", Agent: "working", Stage: "work", Behind: -1}, started: true, wanted: true, goneAt: 2, turns: []func(*Facts){idle("")}}
		res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false)
		if err != nil || res.Stop != StopRemoved || !slices.Equal(w.stops, []string{StopRemoved}) || len(w.acts) > 0 {
			t.Errorf("%+v %v stops %v acts %v", res, err, w.stops, w.acts)
		}
	})
	t.Run("the forge recovers", func(t *testing.T) {
		w := &simWorld{f: merged, started: true, wanted: true, forgeErr: maxForgeFailures - 1, polls: make([]func(*Facts), maxForgeFailures)}
		for i := range w.polls {
			w.polls[i] = func(*Facts) {}
		}
		if res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false); err != nil || res.Stop != StopMerged {
			t.Errorf("%+v %v", res, err)
		}
	})
	t.Run("the forge keeps failing", func(t *testing.T) {
		w := &simWorld{f: merged, started: true, wanted: true, forgeErr: maxForgeFailures, polls: make([]func(*Facts), maxForgeFailures)}
		for i := range w.polls {
			w.polls[i] = func(*Facts) {}
		}
		var fe errForge
		if _, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false); !errors.As(err, &fe) {
			t.Errorf("error: %v", err)
		}
	})
}

func TestAutoLoopOnce(t *testing.T) {
	w := &simWorld{f: Facts{ID: "ACM-1", Agent: "idle", LastStatus: "AWAITING_APPROVAL", Behind: -1}, started: true}
	res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{ApprovePlan: true}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Did == nil || res.Did.Action != actApprove || !slices.Equal(w.acts, []string{"approve"}) || w.slots != 0 {
		t.Errorf("approve: %+v %v", res, err)
	}
	w = &simWorld{f: Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "pending", Behind: -1}, started: true}
	res, err = autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Did != nil || res.Wait != ReasonCIPending || len(w.stops) != 0 {
		t.Errorf("wait: %+v %v", res, err)
	}
	w = &simWorld{f: Facts{ID: "ACM-1", Agent: "blocked", Behind: -1}, started: true}
	res, err = autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Stop != StopNeedsYou || len(w.stops) != 0 || len(w.pauses) != 0 {
		t.Errorf("pause: %+v %v", res, err)
	}
}

func TestAutoSlots(t *testing.T) {
	common := t.TempDir()
	held, err := lock.Try(common, "slot-0")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cfg := config.Config{Auto: config.Auto{MaxParallel: 1}}
	c := &Ctx{App: &App{UI: &output.UI{Err: &bytes.Buffer{}}, Now: time.Now}, Ctx: ctx, Repo: gitx.Repo{Common: common}, Cfg: cfg}
	w := &ctxWorld{c: c, id: "ACM-2"}
	done := make(chan error, 1)
	go func() {
		waited, err := w.holdSlot(ctx)
		if err == nil && !waited {
			err = errors.New("did not say it waited")
		}
		done <- err
	}()
	select {
	case err := <-done:
		t.Fatalf("took a slot while the only one is held: %v", err)
	case <-time.After(300 * time.Millisecond):
	}
	held.Close()
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("never took the freed slot")
	}
	w.dropSlot()
	if _, err := lock.Try(common, "slot-0"); err != nil {
		t.Errorf("the slot stays held after dropSlot: %v", err)
	}
	// While it waited, a ticket with no worktree showed in queued/.
	if entries, _ := os.ReadDir(queuedDir(common)); len(entries) != 0 {
		t.Errorf("queued/ keeps %v after the slot came", entries)
	}
}

// A ticket with no worktree yet shows in tkt ls while its loop waits, with
// what it waits for: a slot, or an incident to end.
func TestQueuedTicketsSayWhatTheyWaitFor(t *testing.T) {
	common := t.TempDir()
	running, err := lock.Try(common, "ACM-3.auto")
	if err != nil {
		t.Fatal(err)
	}
	defer running.Close()
	c := &Ctx{App: &App{UI: &output.UI{Err: &bytes.Buffer{}}, Now: time.Now}, Ctx: context.Background(), Repo: gitx.Repo{Common: common}}
	w := &ctxWorld{c: c, id: "ACM-3", mode: autoPlan}
	w.queue(WaitIncident)
	if rows := c.queuedTickets(); len(rows) != 1 || rows[0].Next.Reason != ReasonIncident || rows[0].Auto.Waiting != WaitIncident || !rows[0].Auto.ApprovePlan {
		t.Errorf("waiting for an incident: %+v", rows)
	}
	w.queue("slot")
	if rows := c.queuedTickets(); len(rows) != 1 || rows[0].Next.Reason != ReasonAwaitingSlot || rows[0].Auto.Waiting != "slot" {
		t.Errorf("waiting for a slot: %+v", rows)
	}
}

// A sync that cannot happen for now pauses the loop once, with no round
// spent, and the loop tries it again at each look until it works.
func TestAutoLoopRetriesASyncThatFails(t *testing.T) {
	w := &simWorld{
		f:       Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: 2, Verdict: "STALE_BASE", AtHead: true, BotWait: time.Hour},
		started: true, wanted: true, failSync: 2,
		polls: []func(*Facts){
			func(*Facts) {}, func(*Facts) {}, // two failed tries
			func(f *Facts) { f.Checks = "ok" },      // CI passes on the merge
			func(f *Facts) { f.PRState = "MERGED" }, // and it merges
		},
	}
	_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false)
	if err != nil && !strings.Contains(err.Error(), "the script has no poll left") {
		t.Fatal(err)
	}
	if !slices.Equal(w.pauses, []string{StopSyncFailed}) || !slices.Equal(w.acts, []string{"sync"}) || w.resumes != 1 || w.mem.Rounds != 0 {
		t.Errorf("pauses %v, acts %v, resumes %d, rounds %d", w.pauses, w.acts, w.resumes, w.mem.Rounds)
	}
	// One step that tkt auto --once cannot take reports why.
	w = &simWorld{f: Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: 2, Verdict: "STALE_BASE", AtHead: true}, started: true, failSync: 1}
	if _, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, true, false); err == nil || !strings.Contains(err.Error(), "uncommitted changes") {
		t.Errorf("--once: %v", err)
	}
}

// A sync that fails in a way a fresh session fixes, such as a push a hook
// refused, goes to sync-fix at a look that comes at once, as tkt sync starts
// that session itself: --once takes the fix as its one step, and a loop
// spends a round on it. The scripts give no poll, so a poll fails the run.
func TestAutoLoopHandsAFailedSyncOver(t *testing.T) {
	ctx := context.Background()
	base := Facts{ID: "ACM-1", PRState: "OPEN", Agent: "idle", Checks: "ok", Head: "h1", Behind: 2, Verdict: "STALE_BASE", AtHead: true, BotWait: time.Hour}
	w := &simWorld{f: base, started: true, fixSync: 1}
	res, err := autoLoop(ctx, w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, true, false)
	if err != nil || res.Did == nil || res.Did.Action != actRun || res.Did.Stage != "sync-fix" || res.Did.Reason != ReasonSyncFailed || res.Rounds != 1 {
		t.Fatalf("--once: %+v %v", res, err)
	}
	if !slices.Equal(w.acts, []string{"run:sync-fix"}) {
		t.Errorf("--once acts %v", w.acts)
	}

	// A loop goes on once the fix pushed.
	w = &simWorld{f: base, started: true, wanted: true, fixSync: 1,
		turns: []func(*Facts){func(f *Facts) { pushed("h2")(f); f.SyncFail = "" }},
		polls: []func(*Facts){func(f *Facts) { f.PRState = "MERGED" }}}
	if _, err := autoLoop(ctx, w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(w.acts, []string{"run:sync-fix"}) || w.mem.Rounds != 1 || len(w.pauses) != 0 || !slices.Equal(w.stops, []string{StopMerged}) {
		t.Errorf("loop acts %v rounds %d pauses %v stops %v", w.acts, w.mem.Rounds, w.pauses, w.stops)
	}

	// At the round limit, the fix waits for you.
	w = &simWorld{f: base, started: true, fixSync: 1}
	if res, err := autoLoop(ctx, w, "ACM-1", AutoPolicy{MaxRounds: 1}, autoMemory{Rounds: 1}, autoCarry{}, simPoll, true, false); err != nil || res.Stop != StopRoundLimit {
		t.Errorf("round limit: %+v %v", res, err)
	}

	// A look that does not see the failure gets no second sync from --once,
	// which reports the failure, and a loop's comes only after its poll.
	w = &simWorld{f: base, started: true, fixSync: 1, unseen: true}
	if _, err := autoLoop(ctx, w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, true, false); err == nil || !strings.Contains(err.Error(), "git push to origin failed") || len(w.acts) != 0 {
		t.Errorf("unseen --once: %v acts %v", err, w.acts)
	}
	w = &simWorld{f: base, started: true, wanted: true, fixSync: 1, unseen: true,
		polls: []func(*Facts){func(*Facts) {}, func(f *Facts) { f.PRState = "MERGED" }}}
	if _, err := autoLoop(ctx, w, "ACM-1", AutoPolicy{MaxRounds: 5}, autoMemory{}, autoCarry{}, simPoll, false, false); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(w.acts, []string{"sync"}) || len(w.polls) != 0 {
		t.Errorf("unseen loop acts %v polls left %d", w.acts, len(w.polls))
	}
}

func TestAutoLoopRestartsOnANewTkt(t *testing.T) {
	asking := Facts{ID: "ACM-1", Agent: "blocked", Stage: "start", Behind: -1}
	t.Run("a pause carries over without a second notification", func(t *testing.T) {
		w := &simWorld{f: asking, started: true, wanted: true, replaceAt: 2, polls: []func(*Facts){func(*Facts) {}}}
		_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false)
		var rs errRestart
		if !errors.As(err, &rs) || rs.carry.PausedOn == "" || !slices.Equal(w.pauses, []string{StopNeedsYou}) {
			t.Fatalf("%v carry %+v pauses %v", err, rs.carry, w.pauses)
		}
		// The new loop sees the same question, notifies nothing, and goes on
		// once you answered.
		next := &simWorld{f: asking, started: true, wanted: true, polls: []func(*Facts){
			func(*Facts) {},
			func(f *Facts) { f.PRState = "MERGED" },
		}}
		if _, err := autoLoop(context.Background(), next, "ACM-1", AutoPolicy{}, autoMemory{}, rs.carry, simPoll, false, false); err != nil {
			t.Fatal(err)
		}
		if len(next.pauses) != 0 || next.resumes != 1 || !slices.Equal(next.stops, []string{StopMerged}) {
			t.Errorf("pauses %v resumes %d stops %v", next.pauses, next.resumes, next.stops)
		}
	})
	t.Run("not while its agent holds a slot", func(t *testing.T) {
		// tkt is replaced once the loop has started the ticket.
		w := &simWorld{f: Facts{ID: "ACM-1", Behind: -1}, wanted: true, replaceAt: 2,
			turns: []func(*Facts){idle("AWAITING_APPROVAL")}, polls: []func(*Facts){func(*Facts) {}}}
		_, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, false, false)
		var rs errRestart
		// It starts the ticket, waits out the agent, and restarts only once
		// the plan pauses it and the slot is free.
		if !errors.As(err, &rs) || !slices.Equal(w.acts, []string{"start"}) || !slices.Equal(w.pauses, []string{StopPlan}) {
			t.Errorf("%v acts %v pauses %v", err, w.acts, w.pauses)
		}
	})
	t.Run("never with --once", func(t *testing.T) {
		w := &simWorld{f: asking, started: true, replaceAt: 1}
		if res, err := autoLoop(context.Background(), w, "ACM-1", AutoPolicy{}, autoMemory{}, autoCarry{}, simPoll, true, false); err != nil || res.Stop != StopNeedsYou {
			t.Errorf("%+v %v", res, err)
		}
	})
}

// A sync that waits for its turn to push is tried again at the next look,
// with no pause: the turn comes by itself.
func TestAutoSyncStepErr(t *testing.T) {
	busy := syncStepErr(apperr.New(apperr.SyncPushBusy, "ACM-1 waits for a push slot"))
	var se errStep
	if !errors.As(busy, &se) || se.stop != "" {
		t.Errorf("busy push: %#v", busy)
	}
	// A conflict, and a failure after the fetch that tkt sync kept, go to a
	// fresh session at a look that comes at once.
	for _, err := range []error{apperr.New(apperr.SyncConflict, "conflicts"), apperr.New(apperr.GitFailed, "git push to origin failed").With("sync_log", "sync.log")} {
		if !errors.As(syncStepErr(err), &se) || !se.handover || se.stop != "" {
			t.Errorf("%v: %#v", err, se)
		}
	}
	if !errors.As(syncStepErr(apperr.New(apperr.WorktreeDirty, "dirty")), &se) || se.stop != StopSyncFailed {
		t.Errorf("a dirty worktree pauses for you: %#v", se)
	}
}

func TestAutoTabLabelNamesTheMode(t *testing.T) {
	for _, c := range []struct{ label, mode, want string }{
		{"ACM-12 (claude)", autoOn, "ACM-12 (claude, auto)"},
		{"ACM-12 (claude)", autoPlan, "ACM-12 (claude, auto-plan)"},
		{"ACM-12 (claude)", autoYolo, "ACM-12 (claude, yolo)"},
		{"ACM-12", autoPlan, "ACM-12 (auto-plan)"},
	} {
		if got := autoTabLabel(c.label, c.mode); got != c.want {
			t.Errorf("autoTabLabel(%q, %q) = %q, want %q", c.label, c.mode, got, c.want)
		}
	}
}

// A loop tkt watch starts under a service gets herdr's variables from
// watch's App, since the process has none, and refuses to run without them.
// One started in a pane keeps its workspace, and leaves the pane, the tab
// and a ticket's TMPDIR behind.
func TestAutoEnv(t *testing.T) {
	getenv := func(env map[string]string) func(string) string { return func(k string) string { return env[k] } }
	service := map[string]string{"HERDR_ENV": "1", "HERDR_WORKSPACE_ID": "w2"}
	got := autoEnv([]string{"PATH=/bin", "HOME=/home/dev"}, getenv(service))
	if want := []string{"PATH=/bin", "HOME=/home/dev", "HERDR_ENV=1", "HERDR_WORKSPACE_ID=w2"}; !slices.Equal(got, want) {
		t.Errorf("under a service: %q, want %q", got, want)
	}
	pane := map[string]string{"HERDR_ENV": "1", "HERDR_WORKSPACE_ID": "w1", "HERDR_PANE_ID": "w1:p3", "HERDR_TAB_ID": "w1:t2"}
	got = autoEnv([]string{"PATH=/bin", "HERDR_ENV=1", "HERDR_WORKSPACE_ID=w1", "HERDR_PANE_ID=w1:p3", "HERDR_TAB_ID=w1:t2", "TMPDIR=/tmp/tkt-acme-app-ACM-1-123"}, getenv(pane))
	if want := []string{"PATH=/bin", "TMPDIR=/tmp", "HERDR_ENV=1", "HERDR_WORKSPACE_ID=w1"}; !slices.Equal(got, want) {
		t.Errorf("in a pane: %q, want %q", got, want)
	}
}
