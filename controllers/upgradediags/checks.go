package upgradediags

// registeredChecks is the ordered list of readiness checks that run against the cluster.
//
// To add a new check:
//  1. Implement ReadinessCheck in the appropriate check_<group>.go file.
//  2. Append it here — that's all.
//
// The framework (runCheck) handles timeout, panic recovery, timing, Description,
// and Owner injection automatically.
var registeredChecks = []DiagnosticsCheck{
	// ---- MUO upgrade gate (runs the exact MUO pre-upgrade health check sequence) ----
	&muoUpgradeGateCheck{},
	// ---- Upgrade eligibility ----
	&clusterVersionCheck{},
	&upgradeTargetCheck{},
	&upgradeTargetExtendedCheck{},
	&upgradeInFlightCheck{},
	&upgradeableConditionCheck{},
	&adminAcksCheck{},
	&pullSecretCheck{},
	// ---- Cluster health (extended direct checks; MUOUpgradeGate covers the MUO gate view) ----
	&clusterOperatorsExtendedCheck{},
	&criticalAlertsExtendedCheck{},
	// ---- Node readiness ----
	&workerNodeReadinessCheck{},
	&manuallyCordonedNodesExtendedCheck{},
	&nodeTaintsExtendedCheck{},
	&pendingCSRsCheck{},
	// ---- Workload / drain blockers ----
	&pdbMasterInfraExtendedCheck{},
	&pdbDrainSafetyCheck{},
	&stuckDrainingNodesCheck{},
	&stuckTerminatingPodsCheck{},
	// ---- Configuration compatibility ----
	&pausedMachineConfigPoolCheck{},
	&installedOperatorMaxVersionCheck{},
	&consolePluginReferencesCheck{},
	&clusterAutoscalerConfigCheck{},
	&upgradeConfigConsistencyCheck{},
	// ---- OCM API checks ----
	&ocmLimitedSupportCheck{},
	&ocmUpgradePolicyCheck{},
	&ocmVersionGateCheck{},
}
