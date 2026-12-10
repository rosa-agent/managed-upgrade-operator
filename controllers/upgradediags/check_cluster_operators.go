package upgradediags

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/go-logr/logr"
	configv1 "github.com/openshift/api/config/v1"
	upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"
)

const (
	descClusterOperatorsExtended = "Comprehensive cluster operator health check. Lists all operators with available/degraded conditions and detailed status messages."
)

type clusterOperatorsExtendedCheck struct{}

func (c *clusterOperatorsExtendedCheck) Name() string                 { return "ClusterOperatorsExtended" }
func (c *clusterOperatorsExtendedCheck) Description() string           { return descClusterOperatorsExtended }
func (c *clusterOperatorsExtendedCheck) DefaultTimeout() time.Duration { return 0 }
func (c *clusterOperatorsExtendedCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *clusterOperatorsExtendedCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseOperators }
func (c *clusterOperatorsExtendedCheck) Labels() map[string]string { return map[string]string{"category": "general-health"} }
func (c *clusterOperatorsExtendedCheck) IsBlocking() bool                    { return true }

func (c *clusterOperatorsExtendedCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	var findings []string
	coList := &configv1.ClusterOperatorList{}
	if err := deps.Client.List(ctx, coList); err == nil {
		for _, co := range coList.Items {
			availStatus, degradedStatus := "Unknown", "Unknown"
			for _, cond := range co.Status.Conditions {
				if cond.Type == configv1.OperatorAvailable {
					availStatus = string(cond.Status)
				}
				if cond.Type == configv1.OperatorDegraded {
					degradedStatus = string(cond.Status)
				}
			}
			findings = append(findings, fmt.Sprintf("%s: Available=%s, Degraded=%s", co.Name, availStatus, degradedStatus))
		}
	}

	cvClient := deps.CvClientBuilder.New(deps.Client)
	degraded, err := cvClient.HasDegradedOperators()
	if err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to fetch cluster operator status: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if cluster operator status cannot be listed.",
		}
	}
	if len(degraded.Degraded) > 0 {
		return CheckOutput{
			Result:   upgradev1alpha1.CheckFailed,
			Summary:  fmt.Sprintf("%d degraded operator(s): %s", len(degraded.Degraded), strings.Join(degraded.Degraded, ", ")),
			Findings: Infos(degraded.Degraded),
			Action:   "Investigate the listed degraded operators. Check pod logs and events in their namespaces.",
		}
	}
	summary := "No degraded operators detected"
	if len(coList.Items) > 0 {
		summary = fmt.Sprintf("All %d cluster operators healthy", len(coList.Items))
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  summary,
		Findings: Infos(findings),
	}
}
