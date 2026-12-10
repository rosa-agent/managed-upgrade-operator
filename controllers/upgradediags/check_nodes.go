package upgradediags

import (
	"context"
	"fmt"
	"time"

	"github.com/go-logr/logr"
	upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

const (
	descNodeHealthExtended = "In-depth node health analysis. Shows all worker nodes that are cordoned or have memory, disk, or PID pressure conditions that could block workload scheduling."
	descWorkerNodeReady    = "Lists worker nodes that are not in Ready state or are SchedulingDisabled (excluding MUO-managed cordon). Unready workers with ClusterOperators that require compute can block upgrade convergence. Source: OHSS Case 10 (EOL/unready worker pools)."
)

type manuallyCordonedNodesExtendedCheck struct{}

func (c *manuallyCordonedNodesExtendedCheck) Name() string                 { return "ManuallyCordonedNodesExtended" }
func (c *manuallyCordonedNodesExtendedCheck) Description() string           { return descNodeHealthExtended }
func (c *manuallyCordonedNodesExtendedCheck) DefaultTimeout() time.Duration { return 0 }
func (c *manuallyCordonedNodesExtendedCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *manuallyCordonedNodesExtendedCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseWorkerUpgrade }
func (c *manuallyCordonedNodesExtendedCheck) Labels() map[string]string             { return map[string]string{"category": "general-health"} }
func (c *manuallyCordonedNodesExtendedCheck) IsBlocking() bool                      { return true }

func (c *manuallyCordonedNodesExtendedCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	nodes := &corev1.NodeList{}
	if err := deps.Client.List(ctx, nodes, &client.ListOptions{
		Raw: &metav1.ListOptions{LabelSelector: "node-role.kubernetes.io/worker, !node-role.kubernetes.io/infra"},
	}); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list worker nodes: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if node status cannot be listed.",
		}
	}

	var cordonedNames []string
	var allFindings []upgradev1alpha1.StructuredFinding
	for i := range nodes.Items {
		node := &nodes.Items[i]
		cr := deps.Machinery.IsNodeCordoned(node)
		if cr.IsCordoned && !deps.Machinery.IsNodeUpgrading(node) {
			cordonedNames = append(cordonedNames, node.Name)
			sf := NewFinding(fmt.Sprintf("%s: manually cordoned", node.Name)).
				WithSeverity(upgradev1alpha1.FindingSeverityHigh).
				WithOwner(upgradev1alpha1.OwnerCustomer).
				WithNode(node.Name).
				Build()
			allFindings = append(allFindings, sf)
		} else {
			allFindings = append(allFindings, NewFinding(fmt.Sprintf("%s: schedulable", node.Name)).
				WithNode(node.Name).Build())
		}
	}
	if len(cordonedNames) > 0 {
		return CheckOutput{
			Result:   upgradev1alpha1.CheckFailed,
			Summary:  fmt.Sprintf("%d manually cordoned node(s) of %d worker node(s)", len(cordonedNames), len(nodes.Items)),
			Findings: allFindings,
			Action:   "Uncordon the listed nodes before upgrading: `oc adm uncordon <node-name>`",
		}
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  fmt.Sprintf("All %d worker node(s) are schedulable", len(nodes.Items)),
		Findings: allFindings,
	}
}

type workerNodeReadinessCheck struct{}

func (c *workerNodeReadinessCheck) Name() string                 { return "WorkerNodeReadiness" }
func (c *workerNodeReadinessCheck) Description() string           { return descWorkerNodeReady }
func (c *workerNodeReadinessCheck) DefaultTimeout() time.Duration { return 0 }
func (c *workerNodeReadinessCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *workerNodeReadinessCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseWorkerUpgrade }
func (c *workerNodeReadinessCheck) Labels() map[string]string             { return map[string]string{"category": "general-health"} }
func (c *workerNodeReadinessCheck) IsBlocking() bool                      { return true }

func (c *workerNodeReadinessCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	nodes := &corev1.NodeList{}
	if err := deps.Client.List(ctx, nodes, &client.ListOptions{
		Raw: &metav1.ListOptions{LabelSelector: "node-role.kubernetes.io/worker, !node-role.kubernetes.io/infra"},
	}); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list worker nodes: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if worker nodes cannot be listed.",
		}
	}

	var unreadyNames []string
	var allFindings []upgradev1alpha1.StructuredFinding
	for i := range nodes.Items {
		node := &nodes.Items[i]
		isReady := false
		for _, cond := range node.Status.Conditions {
			if cond.Type == corev1.NodeReady && cond.Status == corev1.ConditionTrue {
				isReady = true
				break
			}
		}
		// A node cordoned by MUO during an active upgrade is expected; skip it.
		if !isReady && !deps.Machinery.IsNodeUpgrading(node) {
			reason := "NotReady"
			if node.Spec.Unschedulable {
				reason = "NotReady+SchedulingDisabled"
			}
			unreadyNames = append(unreadyNames, node.Name)
			sf := NewFinding(fmt.Sprintf("%s: %s", node.Name, reason)).
				WithSeverity(upgradev1alpha1.FindingSeverityHigh).
				WithOwner(upgradev1alpha1.OwnerCustomer).
				WithNode(node.Name).
				Build()
			allFindings = append(allFindings, sf)
		} else {
			allFindings = append(allFindings, NewFinding(fmt.Sprintf("%s: Ready", node.Name)).
				WithNode(node.Name).Build())
		}
	}

	if len(unreadyNames) > 0 {
		return CheckOutput{
			Result:   upgradev1alpha1.CheckFailed,
			Summary:  fmt.Sprintf("%d of %d worker node(s) are not Ready", len(unreadyNames), len(nodes.Items)),
			Findings: allFindings,
			Action:   "Investigate unready nodes with 'oc describe node <name>'. Unhealthy workers with compute-requiring ClusterOperators can block upgrade convergence.",
		}
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  fmt.Sprintf("All %d worker node(s) are Ready", len(nodes.Items)),
		Findings: allFindings,
	}
}

type nodeTaintsExtendedCheck struct{}

func (c *nodeTaintsExtendedCheck) Name() string                 { return "NodeUnschedulableTaintsExtended" }
func (c *nodeTaintsExtendedCheck) Description() string           { return descNodeHealthExtended }
func (c *nodeTaintsExtendedCheck) DefaultTimeout() time.Duration { return 0 }
func (c *nodeTaintsExtendedCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *nodeTaintsExtendedCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseWorkerUpgrade }
func (c *nodeTaintsExtendedCheck) Labels() map[string]string             { return map[string]string{"category": "general-health"} }
func (c *nodeTaintsExtendedCheck) IsBlocking() bool                      { return true }

func (c *nodeTaintsExtendedCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	nodes := &corev1.NodeList{}
	if err := deps.Client.List(ctx, nodes); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list nodes: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if node taint status cannot be listed.",
		}
	}
	var pressureFindings []upgradev1alpha1.StructuredFinding
	for i := range nodes.Items {
		node := &nodes.Items[i]
		if deps.Machinery.HasMemoryPressure(node) || deps.Machinery.HasDiskPressure(node) || deps.Machinery.HasPidPressure(node) {
			sf := NewFinding(fmt.Sprintf("%s: unschedulable pressure taint", node.Name)).
				WithSeverity(upgradev1alpha1.FindingSeverityMedium).
				WithOwner(upgradev1alpha1.OwnerCustomer).
				WithNode(node.Name).
				Build()
			pressureFindings = append(pressureFindings, sf)
		}
	}
	if len(pressureFindings) > 0 {
		return CheckOutput{
			Result:   upgradev1alpha1.CheckFailed,
			Summary:  fmt.Sprintf("%d node(s) with pressure taints of %d total", len(pressureFindings), len(nodes.Items)),
			Findings: pressureFindings,
			Action:   "Remove or adjust the unschedulable taints on the listed nodes before upgrading.",
		}
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  fmt.Sprintf("All %d node(s) checked: no pressure taints", len(nodes.Items)),
		Findings: []upgradev1alpha1.StructuredFinding{Infof("Checked %d node(s) for memory, disk, and PID pressure — all healthy", len(nodes.Items))},
	}
}
