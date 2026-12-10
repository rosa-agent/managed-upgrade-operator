package upgradediags

import (
	"context"
	"fmt"
	"time"

	"github.com/go-logr/logr"
	upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

const (
	prometheusRetries   = 3
	defaultCheckTimeout = 30 * time.Second
)

var prometheusRetryBase = 2 * time.Second

// ownerLabel returns the user-facing label for a CheckOwner value.
// Shared by runCheck and FindingBuilder so the mapping stays in one place.
func ownerLabel(o upgradev1alpha1.CheckOwner) string {
	switch o {
	case upgradev1alpha1.OwnerCustomer:
		return "Cluster owner action required"
	case upgradev1alpha1.OwnerServiceTeam:
		return "OpenShift action required"
	default:
		return ""
	}
}

// Infof creates a minimal informational StructuredFinding from a format string.
// Use for simple advisory messages that do not need severity, owner, or resources.
func Infof(format string, args ...any) upgradev1alpha1.StructuredFinding {
	return upgradev1alpha1.StructuredFinding{Message: fmt.Sprintf(format, args...)}
}

// Infos converts a slice of plain strings into informational StructuredFindings,
// setting only the Message field on each. Use this for purely informational rows
// where severity, owner, resources, and action are not needed.
//
// If you need any of those fields, use the builder in finding_builders.go:
//
//	NewFinding(msg).WithSeverity(...).WithOwner(...).WithAction(...).Build()
//
// Fields silently lost when using Infos: Severity, IsBlocking, Owner, OwnerLabel,
// Action, Resources, DocumentationURL, Metadata.
func Infos(msgs []string) []upgradev1alpha1.StructuredFinding {
	out := make([]upgradev1alpha1.StructuredFinding, len(msgs))
	for i, m := range msgs {
		out[i] = upgradev1alpha1.StructuredFinding{Message: m}
	}
	return out
}

// maxSeverity returns the highest severity found among a slice of findings.
func maxSeverity(findings []upgradev1alpha1.StructuredFinding) upgradev1alpha1.FindingSeverity {
	order := map[upgradev1alpha1.FindingSeverity]int{
		upgradev1alpha1.FindingSeverityCritical: 4,
		upgradev1alpha1.FindingSeverityHigh:     3,
		upgradev1alpha1.FindingSeverityMedium:   2,
		upgradev1alpha1.FindingSeverityLow:      1,
	}
	var best upgradev1alpha1.FindingSeverity
	bestRank := 0
	for _, f := range findings {
		if r := order[f.Severity]; r > bestRank {
			bestRank = r
			best = f.Severity
		}
	}
	return best
}

// resolveCheckTimeout returns the timeout to apply to a single check.
// Priority (highest to lowest):
//  1. spec.CheckTimeouts[name]  — explicit per-check override; always enforced when present
//  2. check.DefaultTimeout()    — the check's own declared default (may be 0 = "inherit")
//  3. spec.DefaultCheckTimeoutSeconds — global fallback for checks with no declared default
//  4. defaultCheckTimeout constant  — ultimate safety net; every check runs with a finite timeout
func resolveCheckTimeout(check DiagnosticsCheck, spec upgradev1alpha1.UpgradeDiagsCheckSpec) time.Duration {
	// User-provided per-check override always wins — validated > 0 at request time.
	if secs, ok := spec.CheckTimeouts[check.Name()]; ok && secs > 0 {
		return time.Duration(secs) * time.Second
	}
	// Check's own declared default, if non-zero.
	if d := check.DefaultTimeout(); d > 0 {
		return d
	}
	// Global spec default inherits for checks that declare DefaultTimeout() == 0.
	if spec.DefaultCheckTimeoutSeconds > 0 {
		return time.Duration(spec.DefaultCheckTimeoutSeconds) * time.Second
	}
	// Ultimate fallback: the kubebuilder default=30 ensures this is rarely reached,
	// but it guarantees every check always has a finite deadline.
	return defaultCheckTimeout
}

// runCheck executes a DiagnosticsCheck with timeout, panic recovery, timing, and
// framework-level field injection. Check authors only need to return a CheckOutput.
func runCheck(check DiagnosticsCheck, ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) (r upgradev1alpha1.DiagsCheckResult) {
	start := metav1.Now()
	checkCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	defer func() {
		if p := recover(); p != nil {
			end := metav1.Now()
			r = upgradev1alpha1.DiagsCheckResult{
				Name:           check.Name(),
				Description:    check.Description(),
				Result:         upgradev1alpha1.CheckResultError,
				IsBlocking:     true,
				Owner:          upgradev1alpha1.OwnerServiceTeam,
				OwnerLabel:     ownerLabel(upgradev1alpha1.OwnerServiceTeam),
				Action:         "Contact OpenShift support — this check panicked unexpectedly.",
				CheckPhase:     check.CheckPhase(),
				Labels:         check.Labels(),
				TimeoutSeconds: int32(timeout.Seconds()),
				StartedAt:      &start,
				CompletedAt:    &end,
				Error:          fmt.Sprintf("check panicked: %v", p),
			}
		}
	}()

	output := check.Run(checkCtx, deps, logger, timeout)
	end := metav1.Now()

	owner := output.Owner
	if owner == "" {
		owner = check.DefaultOwner()
	}

	r = upgradev1alpha1.DiagsCheckResult{
		Name:           check.Name(),
		Description:    check.Description(),
		Result:         output.Result,
		CheckPhase:     check.CheckPhase(),
		Labels:         check.Labels(),
		TimeoutSeconds: int32(timeout.Seconds()),
		StartedAt:      &start,
		CompletedAt:    &end,
		Summary:        output.Summary,
		Action:         output.Action,
		Findings:       output.Findings,
		MaxSeverity:    maxSeverity(output.Findings),
	}

	// Framework rules:
	// - Error results are always service-team owned.
	// - IsBlocking only true when check declares it and result is Failed.
	// - Owner/OwnerLabel cleared on Passed/Skipped results.
	switch output.Result {
	case upgradev1alpha1.CheckResultError:
		r.Owner = upgradev1alpha1.OwnerServiceTeam
		r.OwnerLabel = ownerLabel(upgradev1alpha1.OwnerServiceTeam)
		r.Error = output.Error
		if r.Error == "" {
			r.Error = "check returned an error result without an error message"
		}
		r.IsBlocking = true
	case upgradev1alpha1.CheckFailed:
		r.Owner = owner
		r.OwnerLabel = ownerLabel(owner)
		r.IsBlocking = check.IsBlocking()
	case upgradev1alpha1.CheckResultWarning:
		r.Owner = owner
		r.OwnerLabel = ownerLabel(owner)
	}
	// Passed and Skipped: Owner/OwnerLabel and IsBlocking stay zero values.

	return r
}

func timedOutResult(check DiagnosticsCheck, timeout time.Duration) upgradev1alpha1.DiagsCheckResult {
	return upgradev1alpha1.DiagsCheckResult{
		Name:           check.Name(),
		Description:    check.Description(),
		Result:         upgradev1alpha1.CheckResultTimedOut,
		IsBlocking:     true,
		Owner:          upgradev1alpha1.OwnerServiceTeam,
		OwnerLabel:     ownerLabel(upgradev1alpha1.OwnerServiceTeam),
		Action:         "Increase spec.overallTimeoutSeconds or reduce the number of checks.",
		CheckPhase:     check.CheckPhase(),
		Labels:         check.Labels(),
		TimeoutSeconds: int32(timeout.Seconds()),
	}
}

func skippedResult(check DiagnosticsCheck, timeout time.Duration) upgradev1alpha1.DiagsCheckResult {
	return upgradev1alpha1.DiagsCheckResult{
		Name:           check.Name(),
		Description:    check.Description(),
		Result:         upgradev1alpha1.CheckResultSkipped,
		CheckPhase:     check.CheckPhase(),
		Labels:         check.Labels(),
		TimeoutSeconds: int32(timeout.Seconds()),
	}
}

// upgradeConfigFromDeps builds an UpgradeConfig from the diags request's actual spec
// values so wrapped upgrader functions receive real version/channel/timeout data.
// The CR name "upgrade-diags-preflight" is distinct from real upgrade CR names so
// any metric side effects from the wrapped functions are filterable.
// NOTE: These functions emit Prometheus metrics as a side effect; a future follow-up
// should add a no-emit option so diagnostics runs do not pollute operational metrics.
func upgradeConfigFromDeps(deps CheckDependencies) *upgradev1alpha1.UpgradeConfig {
	version := deps.DesiredVersion
	return &upgradev1alpha1.UpgradeConfig{
		ObjectMeta: metav1.ObjectMeta{Name: "upgrade-diags-preflight"},
		Spec: upgradev1alpha1.UpgradeConfigSpec{
			Desired:              upgradev1alpha1.Update{Version: version, Channel: deps.DesiredChannel},
			PDBForceDrainTimeout: deps.PDBForceDrainTimeout,
		},
		Status: upgradev1alpha1.UpgradeConfigStatus{
			History: upgradev1alpha1.UpgradeHistories{
				{Version: version, Phase: upgradev1alpha1.UpgradePhaseNew},
			},
		},
	}
}
