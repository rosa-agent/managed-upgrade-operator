package upgradediags

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/go-logr/logr"
	upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"
	"github.com/openshift/managed-upgrade-operator/pkg/upgraders"
)

const descMUOUpgradeGate = "Runs the exact MUO pre-upgrade health check sequence (CriticalAlerts, " +
	"ClusterOperators, ManuallyCordonedNodes, NodeUnschedulableTaints, PodDisruptionBudgets) " +
	"using the actual upgrade config parameters from this diagnostics request. " +
	"Answers: would MUO block or delay starting this upgrade right now? " +
	"Use the Extended variants of each check for per-resource details. " +
	"Important: this check tests pre-upgrade cluster health only — it does NOT validate whether " +
	"the target version exists or is reachable from the cluster's current version. " +
	"See UpgradeTarget and UpgradeTargetExtended for version graph validation. " +
	"Note: calling these functions emits MUO healthcheck metrics under the name " +
	"'upgrade-diags-preflight'; this is a known side effect pending a future refactor."

type muoUpgradeGateCheck struct{}

func (c *muoUpgradeGateCheck) Name() string                 { return "MUOUpgradeGate" }
func (c *muoUpgradeGateCheck) Description() string           { return descMUOUpgradeGate }
func (c *muoUpgradeGateCheck) DefaultTimeout() time.Duration { return 90 * time.Second }
func (c *muoUpgradeGateCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *muoUpgradeGateCheck) CheckPhase() upgradev1alpha1.CheckPhase {
	return upgradev1alpha1.CheckPhasePreChecks
}
func (c *muoUpgradeGateCheck) Labels() map[string]string {
	return map[string]string{"category": "upgrade-specific"}
}
func (c *muoUpgradeGateCheck) IsBlocking() bool { return true }

func (c *muoUpgradeGateCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	metricsClient, err := deps.MetricsClientBuilder.NewClient(deps.Client)
	if err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("failed to create metrics client: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if Prometheus cannot be reached.",
		}
	}

	uc := upgradeConfigFromDeps(deps)
	cvClient := deps.CvClientBuilder.New(deps.Client)

	// Run MUO's pre-upgrade gate sequence, collecting all failures.
	// This mirrors PreUpgradeHealthCheck (PreHealthCheckFeatureGate path) from
	// pkg/upgraders/healthcheckstep.go, with the history phase set to "New"
	// (pre-upgrade) so all failures are treated as blockers.
	type gateResult struct {
		name    string
		blocked bool
		detail  string
	}
	var gates []gateResult

	// 1. Critical alerts
	ok, err := upgraders.CriticalAlertsDefault(metricsClient, uc, logger, deps.DesiredVersion)
	if err != nil || !ok {
		detail := "critical alerts firing"
		if err != nil {
			detail = err.Error()
		}
		gates = append(gates, gateResult{"CriticalAlerts", true, detail})
	} else {
		gates = append(gates, gateResult{"CriticalAlerts", false, "no firing critical alerts"})
	}

	// 2. Cluster operators
	ok, err = upgraders.ClusterOperators(metricsClient, cvClient, uc, logger, deps.DesiredVersion)
	if err != nil || !ok {
		detail := "degraded operators detected"
		if err != nil {
			detail = err.Error()
		}
		gates = append(gates, gateResult{"ClusterOperators", true, detail})
	} else {
		gates = append(gates, gateResult{"ClusterOperators", false, "no degraded operators"})
	}

	// 3. Manually cordoned nodes
	cordonedNodes, err := upgraders.ManuallyCordonedNodes(metricsClient, deps.Machinery, deps.Client, uc, logger, deps.DesiredVersion)
	if err != nil || len(cordonedNodes) > 0 {
		detail := fmt.Sprintf("manually cordoned nodes: %s", strings.Join(cordonedNodes, ", "))
		if err != nil && len(cordonedNodes) == 0 {
			detail = err.Error()
		}
		gates = append(gates, gateResult{"ManuallyCordonedNodes", true, detail})
	} else {
		gates = append(gates, gateResult{"ManuallyCordonedNodes", false, "no manually cordoned nodes"})
	}

	// 4. Node pressure taints
	taintedNodes, err := upgraders.NodeUnschedulableTaints(metricsClient, deps.Machinery, deps.Client, uc, logger, deps.DesiredVersion)
	if err != nil || len(taintedNodes) > 0 {
		detail := fmt.Sprintf("nodes with pressure taints: %s", strings.Join(taintedNodes, ", "))
		if err != nil && len(taintedNodes) == 0 {
			detail = err.Error()
		}
		gates = append(gates, gateResult{"NodeUnschedulableTaints", true, detail})
	} else {
		gates = append(gates, gateResult{"NodeUnschedulableTaints", false, "no pressure taints on nodes"})
	}

	// 5. Pod disruption budgets (structural check + DVO metrics)
	if deps.DvoClientBuilder != nil {
		_, ok, err = upgraders.HealthCheckPDB(metricsClient, deps.Client, deps.DvoClientBuilder, uc, logger, deps.DesiredVersion)
		if err != nil || !ok {
			detail := "blocking PDB configuration or DVO metrics detected"
			if err != nil {
				detail = err.Error()
			}
			gates = append(gates, gateResult{"PodDisruptionBudgets", true, detail})
		} else {
			gates = append(gates, gateResult{"PodDisruptionBudgets", false, "no blocking PDB configuration"})
		}
	}

	// Build structured findings — one per gate.
	var findings []upgradev1alpha1.StructuredFinding
	var blocked []string
	for _, g := range gates {
		sev := upgradev1alpha1.FindingSeverityLow
		if g.blocked {
			sev = upgradev1alpha1.FindingSeverityCritical
			blocked = append(blocked, g.name)
		}
		sf := NewFinding(fmt.Sprintf("%s: %s", g.name, g.detail)).
			WithSeverity(sev).
			Build()
		findings = append(findings, sf)
	}

	if len(blocked) > 0 {
		return CheckOutput{
			Result:   upgradev1alpha1.CheckFailed,
			Summary:  fmt.Sprintf("MUO would block this upgrade: %s", strings.Join(blocked, ", ")),
			Action:   "Resolve the listed gate failures. See the Extended checks for per-resource details.",
			Findings: findings,
		}
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  "MUO pre-upgrade gates all pass — upgrade would proceed",
		Findings: findings,
	}
}
