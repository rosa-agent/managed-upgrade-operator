package upgradediags

import (
	"context"
	"fmt"
	"strings"
	"time"

	"github.com/go-logr/logr"
	upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"sigs.k8s.io/controller-runtime/pkg/client"
)

const (
	descPDBMasterInfra = "Identifies PodDisruptionBudgets that could block master or infra node drain during an upgrade. Scans two sources: (1) pods currently running on master/infra nodes, and (2) DaemonSet pod templates that tolerate master/infra taints and will always be present on those nodes. Only flags PDBs that are restrictive (MaxUnavailable=0 or MinAvailable=100%) and are confirmed to cover workloads on those nodes."
	descPDBDrainSafety = "Surfaces per-PDB status.currentHealthy, status.desiredHealthy, and status.disruptionsAllowed to identify PDBs that will block node drain during upgrade. Applies the MCS-252 four-case safety predicate: a PDB with disruptionsAllowed=0 and currentHealthy>0 will stall drain until PDBForceDrainTimeout expires; a PDB with currentHealthy=0 is protecting no pods and is safe to bypass. Also scans DVO metrics for structurally invalid PDB configurations that DVO has flagged. Control-plane PDBs (openshift-etcd, openshift-kube-apiserver, etc.) are classified as OpenShift platform-owned; all others are cluster owner-managed. Source: MCS-252/253 (control-plane drain safety) and ROSAENG-66714."
)

type pdbMasterInfraExtendedCheck struct{}

func (c *pdbMasterInfraExtendedCheck) Name() string                 { return "PodDisruptionBudgetsMasterInfraExtended" }
func (c *pdbMasterInfraExtendedCheck) Description() string           { return descPDBMasterInfra }
func (c *pdbMasterInfraExtendedCheck) DefaultTimeout() time.Duration { return 60 * time.Second }
func (c *pdbMasterInfraExtendedCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *pdbMasterInfraExtendedCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseWorkerUpgrade }
func (c *pdbMasterInfraExtendedCheck) Labels() map[string]string             { return map[string]string{"category": "upgrade-specific"} }
func (c *pdbMasterInfraExtendedCheck) IsBlocking() bool                      { return true }

func (c *pdbMasterInfraExtendedCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	nodeList := &corev1.NodeList{}
	if err := deps.Client.List(ctx, nodeList); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list nodes: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if node listing fails.",
		}
	}

	masterInfraNames := map[string]string{}
	for _, node := range nodeList.Items {
		_, isMaster := node.Labels["node-role.kubernetes.io/master"]
		_, isControlPlane := node.Labels["node-role.kubernetes.io/control-plane"]
		if isMaster || isControlPlane {
			masterInfraNames[node.Name] = "master"
		} else if _, ok := node.Labels["node-role.kubernetes.io/infra"]; ok {
			masterInfraNames[node.Name] = "infra"
		}
	}

	// Source 1: pods currently running on master/infra nodes.
	podList := &corev1.PodList{}
	if err := deps.Client.List(ctx, podList); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list pods: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if pod listing fails.",
		}
	}
	masterInfraPods := []corev1.Pod{}
	for _, pod := range podList.Items {
		if _, ok := masterInfraNames[pod.Spec.NodeName]; ok {
			masterInfraPods = append(masterInfraPods, pod)
		}
	}

	// Source 2: DaemonSet pod templates that tolerate master/infra taints.
	// DaemonSets with these tolerations will always place pods on master/infra
	// nodes regardless of whether pods are currently running.
	dsList := &appsv1.DaemonSetList{}
	if err := deps.Client.List(ctx, dsList); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list DaemonSets: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if DaemonSet listing fails.",
		}
	}

	pdbList := &policyv1.PodDisruptionBudgetList{}
	if err := deps.Client.List(ctx, pdbList); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list PodDisruptionBudgets: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if PDB listing fails.",
		}
	}

	// Track PDBs already flagged to avoid duplicate findings.
	flagged := map[string]bool{}
	var blockingFindings, allFindings []upgradev1alpha1.StructuredFinding

	for _, pdb := range pdbList.Items {
		key := fmt.Sprintf("%s/%s", pdb.Namespace, pdb.Name)

		// Check running pods on master/infra nodes.
		if covered := pdbCoveredMasterInfraPods(pdb, masterInfraPods, masterInfraNames); len(covered) > 0 {
			flagged[key] = true
			if reason := pdbViolation(pdb); reason != "" {
				msg := fmt.Sprintf("%s: covers %d running pods on master/infra nodes (%s)", key, len(covered), reason)
				sf := NewFinding(msg).
					WithSeverity(upgradev1alpha1.FindingSeverityMedium).
					WithOwner(upgradev1alpha1.OwnerCustomer).
					WithPDB(pdb.Namespace, pdb.Name).
					Build()
				blockingFindings = append(blockingFindings, sf)
				allFindings = append(allFindings, sf)
			} else {
				sf := NewFinding(fmt.Sprintf("%s: ok (%d running pods on master/infra)", key, len(covered))).
					WithPDB(pdb.Namespace, pdb.Name).
					Build()
				allFindings = append(allFindings, sf)
			}
			continue
		}

		// Check DaemonSets that target master/infra nodes.
		if ds, matched := pdbMatchesMasterInfraDS(pdb, dsList.Items); matched {
			flagged[key] = true
			if reason := pdbViolation(pdb); reason != "" {
				msg := fmt.Sprintf("%s: covers DaemonSet %s/%s targeting master/infra nodes (%s)", key, ds.Namespace, ds.Name, reason)
				sf := NewFinding(msg).
					WithSeverity(upgradev1alpha1.FindingSeverityMedium).
					WithOwner(upgradev1alpha1.OwnerCustomer).
					WithPDB(pdb.Namespace, pdb.Name).
					Build()
				blockingFindings = append(blockingFindings, sf)
				allFindings = append(allFindings, sf)
			} else {
				sf := NewFinding(fmt.Sprintf("%s: ok (covers DaemonSet %s/%s targeting master/infra)", key, ds.Namespace, ds.Name)).
					WithPDB(pdb.Namespace, pdb.Name).
					Build()
				allFindings = append(allFindings, sf)
			}
		}
	}

	_ = flagged
	if len(blockingFindings) > 0 {
		return CheckOutput{
			// Warning, not Failed: MUO does not gate upgrade start on master/infra
			// PDB state. A restrictive PDB here will cause the control-plane drain
			// to stall until PDBForceDrainTimeout, delaying the upgrade rather than
			// preventing it from starting. Use PodDisruptionBudgets for the
			// authoritative MUO pre-upgrade gate.
			Result:   upgradev1alpha1.CheckResultWarning,
			Summary:  fmt.Sprintf("Found %d restrictive PDB(s) that may delay drain of %d master/infra node(s) during upgrade", len(blockingFindings), len(masterInfraNames)),
			Findings: allFindings,
			Action:   "Consider adjusting the listed PodDisruptionBudgets to allow node drains, or move workloads off master/infra nodes to avoid upgrade delays.",
		}
	}
	summary := fmt.Sprintf("Checked PDBs against %d master/infra node(s): none blocking", len(masterInfraNames))
	if len(masterInfraNames) == 0 {
		summary = "No master/infra nodes found"
	}
	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  summary,
		Findings: allFindings,
	}
}

func pdbViolation(pdb policyv1.PodDisruptionBudget) string {
	if pdb.Spec.MaxUnavailable != nil {
		switch pdb.Spec.MaxUnavailable.Type {
		case intstr.Int:
			if pdb.Spec.MaxUnavailable.IntVal == 0 {
				return "MaxUnavailable=0"
			}
		case intstr.String:
			if pdb.Spec.MaxUnavailable.StrVal == "0%" {
				return "MaxUnavailable=0%"
			}
		}
	}
	if pdb.Spec.MinAvailable != nil && pdb.Spec.MinAvailable.Type == intstr.String {
		if pdb.Spec.MinAvailable.StrVal == "100%" {
			return "MinAvailable=100%"
		}
	}
	return ""
}

func pdbCoveredMasterInfraPods(pdb policyv1.PodDisruptionBudget, pods []corev1.Pod, nodeRoles map[string]string) []corev1.Pod {
	if pdb.Spec.Selector == nil {
		return nil
	}
	var covered []corev1.Pod
	for _, pod := range pods {
		if pod.Namespace != pdb.Namespace {
			continue
		}
		if _, onMasterInfra := nodeRoles[pod.Spec.NodeName]; !onMasterInfra {
			continue
		}
		if podMatchesPDBSelector(pod, pdb) {
			covered = append(covered, pod)
		}
	}
	return covered
}

func podMatchesPDBSelector(pod corev1.Pod, pdb policyv1.PodDisruptionBudget) bool {
	if pdb.Spec.Selector == nil {
		return false
	}
	for k, v := range pdb.Spec.Selector.MatchLabels {
		if pod.Labels[k] != v {
			return false
		}
	}
	return true
}

// pdbMatchesMasterInfraDS returns the first DaemonSet whose pod template is covered
// by the PDB's selector and whose pod template tolerates master or infra taints.
func pdbMatchesMasterInfraDS(pdb policyv1.PodDisruptionBudget, dsList []appsv1.DaemonSet) (appsv1.DaemonSet, bool) {
	if pdb.Spec.Selector == nil {
		return appsv1.DaemonSet{}, false
	}
	for _, ds := range dsList {
		if ds.Namespace != pdb.Namespace {
			continue
		}
		if !dsToleratsMasterOrInfra(ds) {
			continue
		}
		if dsMatchesPDBSelector(ds, pdb) {
			return ds, true
		}
	}
	return appsv1.DaemonSet{}, false
}

func dsToleratsMasterOrInfra(ds appsv1.DaemonSet) bool {
	for _, t := range ds.Spec.Template.Spec.Tolerations {
		if t.Key == "node-role.kubernetes.io/master" || t.Key == "node-role.kubernetes.io/infra" {
			return true
		}
		// A wildcard toleration (key="", operator=Exists) covers all taints including master/infra.
		if t.Key == "" && t.Operator == corev1.TolerationOpExists {
			return true
		}
	}
	return false
}

func dsMatchesPDBSelector(ds appsv1.DaemonSet, pdb policyv1.PodDisruptionBudget) bool {
	if pdb.Spec.Selector == nil {
		return false
	}
	podLabels := ds.Spec.Template.Labels
	for k, v := range pdb.Spec.Selector.MatchLabels {
		if podLabels[k] != v {
			return false
		}
	}
	return true
}

// --- PodDisruptionBudgetsDrainSafety ---

// NamespaceTier classifies a namespace by node affinity for upgrade impact.
// The tier determines ownership and whether PDBForceDrainTimeout applies.
type NamespaceTier string

const (
	// TierControlPlane: master/control-plane nodes. CVO manages upgrade sequencing;
	// PDBForceDrainTimeout does NOT apply — these drains are CVO-controlled.
	TierControlPlane NamespaceTier = "control-plane"
	// TierPlatform: infra nodes hosting Red Hat day-2 platform workloads.
	// PDBForceDrainTimeout applies. PDBs are Red Hat-owned.
	TierPlatform NamespaceTier = "platform"
	// TierCustomer: worker nodes. PDBForceDrainTimeout applies. PDBs are customer-owned.
	TierCustomer NamespaceTier = "customer"
)

// nsTier maps well-known OpenShift namespaces to their node tier.
// Namespaces not listed default to TierCustomer.
var nsTier = map[string]NamespaceTier{
	// Control-plane components: master nodes, CVO-managed upgrade sequencing.
	"openshift-etcd":                    TierControlPlane,
	"openshift-kube-apiserver":          TierControlPlane,
	"openshift-kube-controller-manager": TierControlPlane,
	"openshift-kube-scheduler":          TierControlPlane,
	// Platform components: infra nodes, Red Hat day-2 workloads.
	"openshift-monitoring":              TierPlatform,
	"openshift-user-workload-monitoring": TierPlatform,
	"openshift-ingress":                 TierPlatform,
	"openshift-image-registry":          TierPlatform,
	"openshift-logging":                 TierPlatform,
}

func namespaceTier(ns string) NamespaceTier {
	if t, ok := nsTier[ns]; ok {
		return t
	}
	return TierCustomer
}

type pdbDrainSafetyCheck struct{}

func (c *pdbDrainSafetyCheck) Name() string                 { return "PodDisruptionBudgetsDrainSafety" }
func (c *pdbDrainSafetyCheck) Description() string           { return descPDBDrainSafety }
func (c *pdbDrainSafetyCheck) DefaultTimeout() time.Duration { return 60 * time.Second }
func (c *pdbDrainSafetyCheck) DefaultOwner() upgradev1alpha1.CheckOwner {
	return upgradev1alpha1.OwnerCustomer
}
func (c *pdbDrainSafetyCheck) CheckPhase() upgradev1alpha1.CheckPhase { return upgradev1alpha1.CheckPhaseWorkerUpgrade }
func (c *pdbDrainSafetyCheck) Labels() map[string]string             { return map[string]string{"category": "upgrade-specific"} }
func (c *pdbDrainSafetyCheck) IsBlocking() bool                      { return true }

func (c *pdbDrainSafetyCheck) Run(ctx context.Context, deps CheckDependencies, logger logr.Logger, timeout time.Duration) CheckOutput {
	pdbList := &policyv1.PodDisruptionBudgetList{}
	if err := deps.Client.List(ctx, pdbList); err != nil {
		return CheckOutput{
			Result: upgradev1alpha1.CheckResultError,
			Error:  fmt.Sprintf("unable to list PodDisruptionBudgets: %v", err),
			Owner:  upgradev1alpha1.OwnerServiceTeam,
			Action: "Contact OpenShift support if PDB listing fails.",
		}
	}

	var blockingStructured []upgradev1alpha1.StructuredFinding
	var allStructured []upgradev1alpha1.StructuredFinding
	hasServiceTeamBlocker := false

	// PDBForceDrainTimeout in seconds; 0 means unset — use a conservative default for Case B analysis.
	drainTimeoutS := int64(deps.PDBForceDrainTimeout) * 60
	if drainTimeoutS == 0 {
		drainTimeoutS = 1200 // 20 min conservative default
	}

	for _, pdb := range pdbList.Items {
		key := fmt.Sprintf("%s/%s", pdb.Namespace, pdb.Name)
		currentHealthy := pdb.Status.CurrentHealthy
		desiredHealthy := pdb.Status.DesiredHealthy
		allowed := pdb.Status.DisruptionsAllowed
		tier := namespaceTier(pdb.Namespace)

		owner := upgradev1alpha1.OwnerCustomer
		ownerShort := "cluster-owner"
		if tier == TierControlPlane || tier == TierPlatform {
			owner = upgradev1alpha1.OwnerServiceTeam
			ownerShort = "openshift"
		}

		uhepStr := describeUHEP(pdb.Spec.UnhealthyPodEvictionPolicy)

		switch {
		case allowed == 0 && currentHealthy > 0:
			// Case A — MCS-252: PDB is protecting live healthy pods; drain stalls until PDBForceDrainTimeout.
			if owner == upgradev1alpha1.OwnerServiceTeam {
				hasServiceTeamBlocker = true
			}
			msg := fmt.Sprintf("%s [tier=%s owner=%s]: BLOCKING DRAIN — disruptionsAllowed=0 currentHealthy=%d desiredHealthy=%d %s",
				key, tier, ownerShort, currentHealthy, desiredHealthy, uhepStr)
			sf := NewFinding(msg).
				WithSeverity(upgradev1alpha1.FindingSeverityCritical).
				WithOwner(owner).
				WithPDB(pdb.Namespace, pdb.Name).
				WithMetadata("tier", string(tier)).
				WithMetadata("disruptionsAllowed", "0").
				WithMetadata("currentHealthy", fmt.Sprintf("%d", currentHealthy)).
				WithMetadata("desiredHealthy", fmt.Sprintf("%d", desiredHealthy)).
				Build()
			blockingStructured = append(blockingStructured, sf)
			allStructured = append(allStructured, sf)

		case allowed == 1 && currentHealthy == desiredHealthy && desiredHealthy > 0:
			// Case B — predictive cascade: evicting one pod immediately sets disruptionsAllowed=0.
			// If that pod's terminationGracePeriodSeconds exceeds PDBForceDrainTimeout, drain stalls.
			gracePeriodS, coveredPods := maxGracePeriodSeconds(ctx, deps.Client, pdb)
			willCascade := gracePeriodS > drainTimeoutS
			sev := upgradev1alpha1.FindingSeverityLow
			riskNote := "within drain timeout"
			if willCascade {
				sev = upgradev1alpha1.FindingSeverityMedium
				riskNote = fmt.Sprintf("terminationGracePeriodSeconds=%ds exceeds drainTimeout=%ds — cascade risk", gracePeriodS, drainTimeoutS)
			}
			msg := fmt.Sprintf("%s [tier=%s]: predictive cascade — disruptionsAllowed=1 currentHealthy=%d/%d coveredPods=%d %s %s",
				key, tier, currentHealthy, desiredHealthy, coveredPods, riskNote, uhepStr)
			sf := NewFinding(msg).
				WithSeverity(sev).
				WithOwner(owner).
				WithPDB(pdb.Namespace, pdb.Name).
				WithMetadata("tier", string(tier)).
				WithMetadata("disruptionsAllowed", "1").
				WithMetadata("currentHealthy", fmt.Sprintf("%d", currentHealthy)).
				WithMetadata("desiredHealthy", fmt.Sprintf("%d", desiredHealthy)).
				WithMetadata("terminationGracePeriodSeconds", fmt.Sprintf("%d", gracePeriodS)).
				WithMetadata("pdbForceDrainTimeoutSeconds", fmt.Sprintf("%d", drainTimeoutS)).
				WithMetadata("drainTimeoutRisk", riskNote).
				Build()
			if willCascade {
				blockingStructured = append(blockingStructured, sf)
			}
			allStructured = append(allStructured, sf)

		case allowed == 0 && currentHealthy == 0:
			// Case C — MCS-252: PDB blocks on paper but no healthy pods — safe to drain past.
			msg := fmt.Sprintf("%s: disruptionsAllowed=0 currentHealthy=0 — safe (no pods to protect) %s", key, uhepStr)
			sf := NewFinding(msg).
				WithSeverity(upgradev1alpha1.FindingSeverityLow).
				WithPDB(pdb.Namespace, pdb.Name).
				WithMetadata("tier", string(tier)).
				WithMetadata("disruptionsAllowed", "0").
				WithMetadata("currentHealthy", "0").
				Build()
			allStructured = append(allStructured, sf)

		default:
			// Case D — safe.
			msg := fmt.Sprintf("%s [tier=%s]: disruptionsAllowed=%d currentHealthy=%d desiredHealthy=%d %s — ok",
				key, tier, allowed, currentHealthy, desiredHealthy, uhepStr)
			sf := NewFinding(msg).
				WithPDB(pdb.Namespace, pdb.Name).
				WithMetadata("tier", string(tier)).
				WithMetadata("disruptionsAllowed", fmt.Sprintf("%d", allowed)).
				WithMetadata("currentHealthy", fmt.Sprintf("%d", currentHealthy)).
				WithMetadata("desiredHealthy", fmt.Sprintf("%d", desiredHealthy)).
				Build()
			allStructured = append(allStructured, sf)
		}
	}

	// DVO metric scan — surfaces structurally invalid PDB configurations flagged by the
	// Deployment Validation Operator (the same source HealthCheckPDB used previously).
	// Run after the per-PDB loop so DVO findings appear alongside status-based findings.
	if deps.DvoClientBuilder != nil {
		if dvoClient, err := deps.DvoClientBuilder.New(deps.Client); err == nil {
			if dvoMetrics, err := dvoClient.GetMetrics(); err == nil {
				for _, m := range dvoMetrics {
					ms := string(m)
					if strings.Contains(ms, "deployment_validation_operator_pdb_min_available") ||
						strings.Contains(ms, "deployment_validation_operator_pdb_max_available") {
						sf := NewFinding("DVO flagged a structurally invalid PDB configuration (pdb_min_available or pdb_max_available metric active)").
							WithSeverity(upgradev1alpha1.FindingSeverityHigh).
							WithOwner(upgradev1alpha1.OwnerCustomer).
							WithMetadata("source", "dvo").
							Build()
						blockingStructured = append(blockingStructured, sf)
						allStructured = append(allStructured, sf)
						break
					}
				}
			}
		}
	}

	if len(blockingStructured) > 0 {
		owner := upgradev1alpha1.OwnerCustomer
		if hasServiceTeamBlocker {
			owner = upgradev1alpha1.OwnerServiceTeam
		}
		return CheckOutput{
			Result:   upgradev1alpha1.CheckResultWarning,
			Summary:  fmt.Sprintf("%d PDB(s) will stall node drain (disruptionsAllowed=0, currentHealthy>0) or are structurally invalid", len(blockingStructured)),
			Owner:    owner,
			Action:   "MUO will wait up to PDBForceDrainTimeout minutes before force-draining. For cluster owner-managed PDBs: coordinate with the workload owner to scale up pods or relax the PDB. For OpenShift platform PDBs (control-plane/platform): contact OpenShift support.",
			Findings: allStructured,
		}
	}

	return CheckOutput{
		Result:   upgradev1alpha1.CheckPassed,
		Summary:  fmt.Sprintf("All %d PDB(s) allow node drain (disruptionsAllowed>0 or currentHealthy=0)", len(pdbList.Items)),
		Findings: allStructured,
	}
}

// maxGracePeriodSeconds returns the maximum terminationGracePeriodSeconds across all pods
// matched by the PDB's selector, and the count of matched pods.
// Returns (0, 0) if the selector is nil, the pod list fails, or no pods match.
func maxGracePeriodSeconds(ctx context.Context, c client.Client, pdb policyv1.PodDisruptionBudget) (int64, int) {
	if pdb.Spec.Selector == nil {
		return 0, 0
	}
	podList := &corev1.PodList{}
	if err := c.List(ctx, podList, client.InNamespace(pdb.Namespace)); err != nil {
		return 0, 0
	}
	var maxGrace int64
	count := 0
	for _, pod := range podList.Items {
		if !podMatchesPDBSelector(pod, pdb) {
			continue
		}
		count++
		g := int64(30) // kubernetes default terminationGracePeriodSeconds
		if pod.Spec.TerminationGracePeriodSeconds != nil {
			g = *pod.Spec.TerminationGracePeriodSeconds
		}
		if g > maxGrace {
			maxGrace = g
		}
	}
	return maxGrace, count
}

