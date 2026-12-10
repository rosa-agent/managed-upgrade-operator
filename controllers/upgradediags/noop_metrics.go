package upgradediags

import (
	"time"

	"github.com/openshift/managed-upgrade-operator/pkg/metrics"
)

// noopMetrics implements metrics.Metrics with all emit methods as no-ops.
// Used by MUOUpgradeGate to call wrapped upgrader functions without polluting
// operational Prometheus metrics with diagnostics-run side effects.
// Read methods (IsAlertFiring, QueryAlerts, etc.) return zero values and are
// never called on this struct — those checks build a real client independently.
//
// Maintenance note: if a new method is added to metrics.Metrics this file will
// fail to compile. The intended fix is to add a matching no-op stub:
//
//	func (n *noopMetrics) NewMethodName(args...) { }                             // emit-only
//	func (n *noopMetrics) NewMethodName(args...) (T, error) { return zero, nil } // read
//
// The scope of this change is intentionally narrow: noopMetrics is only ever
// instantiated inside MUOUpgradeGate.Run(). That check runs within the
// upgradediags controller — isolated from the main upgrade reconciler — and
// is wrapped by runCheck()'s panic-recovery defer, so the blast radius of any
// issue here is intended to be limited to that single check result. Review the
// new method's purpose before stubbing it out: if it is a read/query method
// that the wrapped upgrader functions actually call, a zero-value return may
// affect MUOUpgradeGate's output and should be noted.
type noopMetrics struct{}

func (n *noopMetrics) UpdateMetricValidationFailed(_ string)                        {}
func (n *noopMetrics) UpdateMetricValidationSucceeded(_ string)                     {}
func (n *noopMetrics) UpdateMetricHealthcheckSucceeded(_, _, _, _ string)           {}
func (n *noopMetrics) UpdateMetricHealthcheckFailed(_, _, _, _ string)              {}
func (n *noopMetrics) UpdateMetricScalingFailed(_ string)                           {}
func (n *noopMetrics) UpdateMetricScalingSucceeded(_ string)                        {}
func (n *noopMetrics) UpdateMetricUpgradeWindowNotBreached(_ string)                {}
func (n *noopMetrics) UpdatemetricUpgradeNotificationFailed(_, _ string)            {}
func (n *noopMetrics) UpdatemetricUpgradeNotificationSucceeded(_, _ string)         {}
func (n *noopMetrics) UpdateMetricUpgradeConfigSyncTimestamp(_ string, _ time.Time) {}
func (n *noopMetrics) UpdateMetricUpgradeWindowBreached(_ string)                   {}
func (n *noopMetrics) UpdateMetricUpgradeStartedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricUpgradeCompletedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricControlplaneUpgradeStartedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricControlplaneUpgradeCompletedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricWorkernodeUpgradeStartedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricWorkernodeUpgradeCompletedTimestamp(_, _, _ string, _ time.Time) {
}
func (n *noopMetrics) UpdateMetricUpgradeControlPlaneTimeout(_, _ string) {}
func (n *noopMetrics) ResetMetricUpgradeControlPlaneTimeout(_, _ string)  {}
func (n *noopMetrics) UpdateMetricUpgradeWorkerTimeout(_, _ string)       {}
func (n *noopMetrics) ResetMetricUpgradeWorkerTimeout(_, _ string)        {}
func (n *noopMetrics) UpdateMetricNodeDrainFailed(_ string)               {}
func (n *noopMetrics) ResetMetricNodeDrainFailed(_ string)                {}
func (n *noopMetrics) ResetAllMetricNodeDrainFailed()                     {}
func (n *noopMetrics) ResetFailureMetrics()                               {}
func (n *noopMetrics) ResetEphemeralMetrics()                             {}
func (n *noopMetrics) UpdateMetricNotificationEventSent(_, _, _ string)   {}
func (n *noopMetrics) UpdateMetricUpgradeResult(_, _, _, _ string, _ []string) {}

func (n *noopMetrics) AlertsFromUpgrade(_, _ time.Time) ([]string, error) { return nil, nil }
func (n *noopMetrics) IsAlertFiring(_ string, _, _ []string) (bool, error) { return false, nil }
func (n *noopMetrics) IsMetricNotificationEventSentSet(_, _, _ string) (bool, error) {
	return false, nil
}
func (n *noopMetrics) IsClusterVersionAtVersion(_ string) (bool, error) { return false, nil }
func (n *noopMetrics) Query(_ string) (*metrics.AlertResponse, error)   { return nil, nil }
func (n *noopMetrics) QueryAlerts() ([]metrics.PrometheusAlertInfo, error) {
	return nil, nil
}
