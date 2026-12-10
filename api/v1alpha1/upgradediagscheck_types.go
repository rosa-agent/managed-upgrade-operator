package v1alpha1

import (
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// UpgradeDiagsCheckSpec defines the target upgrade to run diagnostics for.
// It embeds UpgradeConfigSpec so that all UpgradeConfig fields (type, desired version,
// PDBForceDrainTimeout, etc.) are inherited automatically.
type UpgradeDiagsCheckSpec struct {
	UpgradeConfigSpec `json:",inline"`

	// DefaultCheckTimeoutSeconds is the per-check timeout fallback used when a check
	// does not declare its own timeout. Defaults to 30 seconds.
	// +kubebuilder:validation:Optional
	// +kubebuilder:default=30
	DefaultCheckTimeoutSeconds int32 `json:"defaultCheckTimeoutSeconds,omitempty"`

	// OverallTimeoutSeconds is the maximum total wall-clock time allowed for all checks
	// to complete. If this deadline is reached, any checks that have not yet started are
	// recorded with Result=TimedOut. Checks already running receive a cancelled context
	// and are recorded as Result=Error. When 0 (default), there is no overall deadline.
	// +kubebuilder:validation:Optional
	OverallTimeoutSeconds int32 `json:"overallTimeoutSeconds,omitempty"`

	// Checks is an optional allowlist of check names to run. When empty, all checks run.
	// Checks not in this list are recorded with Result=Skipped.
	// +kubebuilder:validation:Optional
	Checks []string `json:"checks,omitempty"`

	// ChecksToSkip is an optional denylist of check names to skip. Skipped checks are
	// recorded with Result=Skipped. Takes precedence over Checks: a check listed in
	// both Checks and ChecksToSkip is skipped.
	// +kubebuilder:validation:Optional
	ChecksToSkip []string `json:"checksToSkip,omitempty"`

	// CheckTimeouts overrides the timeout for specific named checks.
	// Keys are check names (e.g. "PodDisruptionBudgets"); values are timeout seconds.
	// A per-check override takes priority over DefaultCheckTimeoutSeconds and the
	// check's own declared default timeout.
	// +kubebuilder:validation:Optional
	CheckTimeouts map[string]int32 `json:"checkTimeouts,omitempty"`
}

// CheckPhase identifies which upgrade lifecycle phase a check most directly validates.
// UIs use this to correlate findings with the upgrade phase where they manifest,
// so new checks are automatically mapped without requiring any UI changes.
// +kubebuilder:validation:Enum={"pre-checks","control-plane","operators","worker-upgrade"}
type CheckPhase string

const (
	CheckPhasePreChecks     CheckPhase = "pre-checks"
	CheckPhaseControlPlane  CheckPhase = "control-plane"
	CheckPhaseOperators     CheckPhase = "operators"
	CheckPhaseWorkerUpgrade CheckPhase = "worker-upgrade"
)

// CheckOwner identifies who is responsible for resolving a failed or errored check.
// +kubebuilder:validation:Enum={"customer","service-team"}
type CheckOwner string

const (
	// OwnerCustomer means the cluster owner must take action to resolve this check.
	OwnerCustomer CheckOwner = "customer"
	// OwnerServiceTeam means the OpenShift platform team must investigate.
	OwnerServiceTeam CheckOwner = "service-team"
)

// CheckResult is the top-level health verdict for a diagnostics check.
// +kubebuilder:validation:Enum={"Passed","Warning","Failed","Error","Skipped","TimedOut","Unknown"}
type CheckResult string

const (
	// CheckPassed means the cluster is healthy for this check dimension.
	CheckPassed CheckResult = "Passed"
	// CheckResultWarning means the check completed and the cluster can proceed, but the consumer
	// should be aware of a non-blocking condition.
	CheckResultWarning CheckResult = "Warning"
	// CheckFailed means the cluster has a health issue that may block an upgrade.
	CheckFailed CheckResult = "Failed"
	// CheckResultError means the check could not determine cluster health (infrastructure/transient failure).
	CheckResultError CheckResult = "Error"
	// CheckResultSkipped means the check was not run (excluded by the Checks allowlist).
	CheckResultSkipped CheckResult = "Skipped"
	// CheckResultTimedOut means the check never started because the overall run deadline was exceeded.
	CheckResultTimedOut CheckResult = "TimedOut"
	// CheckResultUnknown is the initial state before a check has run.
	CheckResultUnknown CheckResult = "Unknown"
)

// FindingSeverity indicates the priority/impact of a structured finding.
// +kubebuilder:validation:Enum={"critical","high","medium","low"}
type FindingSeverity string

const (
	// FindingSeverityCritical means the upgrade will likely fail or cause an outage.
	FindingSeverityCritical FindingSeverity = "critical"
	// FindingSeverityHigh means significant risk; should be addressed before upgrade.
	FindingSeverityHigh FindingSeverity = "high"
	// FindingSeverityMedium means moderate risk; monitor during upgrade.
	FindingSeverityMedium FindingSeverity = "medium"
	// FindingSeverityLow means minor issue; informational only.
	FindingSeverityLow FindingSeverity = "low"
)

// ResourceReference identifies a specific Kubernetes resource related to a finding.
type ResourceReference struct {
	// Kind is the Kubernetes resource kind (e.g., "PodDisruptionBudget").
	Kind string `json:"kind"`

	// Namespace is the resource namespace (empty for cluster-scoped resources).
	// +kubebuilder:validation:Optional
	Namespace string `json:"namespace,omitempty"`

	// Name is the resource name.
	Name string `json:"name"`

	// APIVersion is the resource API version (e.g., "policy/v1").
	// +kubebuilder:validation:Optional
	APIVersion string `json:"apiVersion,omitempty"`
}

// StructuredFinding provides rich, structured information about a specific issue.
// UIs should prefer this over raw string messages.
//
// Field reference:
//
//	Field            Type                  UI rendering                                 When to set
//	───────────────  ────────────────────  ───────────────────────────────────────────  ────────────────────────────────────────
//	Message          string (required)     Main finding text in the finding card        Always — this is the finding
//	Severity         FindingSeverity       Color-coded badge left of the message        Any finding the UI should visually triage
//	                                         critical/high → red                        (omit for purely informational rows)
//	                                         medium        → yellow
//	                                         low           → blue
//	IsBlocking       bool                  Marks this finding as a hard blocker         Only when this single finding alone blocks
//	                                       (independent of the check-level result)      the upgrade (rare — prefer check result)
//	Owner            CheckOwner            Owner pill in the finding card               Whenever ownership differs per-finding
//	                                         customer      → yellow "Admin action…"     (if all findings share the check owner,
//	                                         service-team  → blue  "OpenShift…"         leave blank and let the check default apply)
//	OwnerLabel       string                Override text for the owner pill             Only if neither default label fits
//	Action           string                Italicised "⚑ …" line below the message     Per-finding remediation; prefer this over
//	                                                                                    duplicating the check-level Action text
//	Resources        []ResourceReference   Monospace resource chip (kind/ns/name)       Any finding tied to a specific k8s object
//	DocumentationURL string                (reserved — not yet rendered by UI)          SOP or docs URL for future deep-link
//	Metadata         map[string]string     Not rendered directly — available in raw     Structured context for programmatic
//	                                       JSON and for future UI consumers             consumers: tier, gracePeriod, etc.
//
// Builder: use check_helpers.NewFinding(msg).WithSeverity(...).WithOwner(...).Build() in
// controllers/upgradediags. For simple informational rows, Infos([]string{...}) is a
// shorthand that sets only Message — use the builder whenever you want any other field.
type StructuredFinding struct {
	// Message is the human-readable description of this finding (required).
	Message string `json:"message"`

	// Severity indicates the priority/impact of this specific finding.
	// +kubebuilder:validation:Optional
	Severity FindingSeverity `json:"severity,omitempty"`

	// IsBlocking indicates this specific finding is a hard blocker for the upgrade.
	// +kubebuilder:validation:Optional
	IsBlocking bool `json:"isBlocking,omitempty"`

	// Owner identifies who is responsible for resolving THIS finding.
	// Overrides the check-level Owner when present.
	// +kubebuilder:validation:Optional
	Owner CheckOwner `json:"owner,omitempty"`

	// OwnerLabel is the user-facing text for this finding's owner.
	// +kubebuilder:validation:Optional
	OwnerLabel string `json:"ownerLabel,omitempty"`

	// Action is the specific remediation step for THIS finding.
	// +kubebuilder:validation:Optional
	Action string `json:"action,omitempty"`

	// Resources identifies the Kubernetes resources this finding relates to.
	// +kubebuilder:validation:Optional
	Resources []ResourceReference `json:"resources,omitempty"`

	// DocumentationURL provides a link to relevant docs or SOPs.
	// +kubebuilder:validation:Optional
	DocumentationURL string `json:"documentationURL,omitempty"`

	// Metadata provides additional structured context as key-value pairs.
	// +kubebuilder:validation:Optional
	Metadata map[string]string `json:"metadata,omitempty"`
}

// DiagsCheckResult holds the flat result for a single diagnostics check.
type DiagsCheckResult struct {
	// Name identifies the check (e.g. "CriticalAlerts", "ClusterOperators").
	Name string `json:"name"`

	// Description is a human-readable explanation of what this check validates and why it matters.
	// +kubebuilder:validation:Optional
	Description string `json:"description,omitempty"`

	// Result is the health verdict: Passed, Warning, Failed, Error, Skipped, or TimedOut.
	Result CheckResult `json:"result"`

	// IsBlocking is true when this check is a hard upgrade blocker (check.IsBlocking() && result==Failed).
	// Informational/advisory checks that fail set this to false.
	IsBlocking bool `json:"isBlocking"`

	// Owner identifies who is responsible for resolving this check when it fails or errors.
	// +kubebuilder:validation:Optional
	Owner CheckOwner `json:"owner,omitempty"`

	// OwnerLabel is the user-facing display text for who is responsible (e.g., "Admin action required").
	// If present, UIs should display this instead of translating the Owner field.
	// +kubebuilder:validation:Optional
	OwnerLabel string `json:"ownerLabel,omitempty"`

	// Action is the recommended next step when Result is Failed or Error.
	// +kubebuilder:validation:Optional
	Action string `json:"action,omitempty"`

	// CheckPhase identifies which upgrade phase this check most directly validates.
	// +kubebuilder:validation:Optional
	CheckPhase CheckPhase `json:"checkPhase,omitempty"`

	// TimeoutSeconds is the timeout that was applied to this check.
	TimeoutSeconds int32 `json:"timeoutSeconds"`

	// StartedAt is when this individual check began executing.
	// +kubebuilder:validation:Optional
	StartedAt *metav1.Time `json:"startedAt,omitempty"`

	// CompletedAt is when this individual check finished executing.
	// +kubebuilder:validation:Optional
	CompletedAt *metav1.Time `json:"completedAt,omitempty"`

	// Summary is a concise human-readable explanation of what the check found.
	// +kubebuilder:validation:Optional
	Summary string `json:"summary,omitempty"`

	// Error contains the reason a check could not run (Result=Error only).
	// +kubebuilder:validation:Optional
	Error string `json:"error,omitempty"`

	// MaxSeverity is the highest severity among this check's findings, computed by the framework.
	// +kubebuilder:validation:Optional
	MaxSeverity FindingSeverity `json:"maxSeverity,omitempty"`

	// Findings provides rich, machine-readable per-finding details.
	// +kubebuilder:validation:Optional
	Findings []StructuredFinding `json:"findings,omitempty"`

	// Labels is the key-value metadata returned by the check's Labels() method.
	// Well-known key: "category" ("general-health" | "upgrade-specific").
	// +kubebuilder:validation:Optional
	Labels map[string]string `json:"labels,omitempty"`
}

const (
	// DiagsCompleteCondition is True when all checks have finished running.
	// The Reason field carries the outcome: Passed, Warning, or Failed.
	// Use with: oc wait --for=condition=Complete --timeout=5m udc/<name>
	DiagsCompleteCondition = "Complete"
)

// UpgradeDiagsCheckStatus reports the outcome of all diagnostics checks.
type UpgradeDiagsCheckStatus struct {
	// ClusterInfraName is the cluster's infrastructure name (Infrastructure.status.infrastructureName).
	// Populated at run time so results are unambiguously tied to the cluster that produced them.
	// +kubebuilder:validation:Optional
	ClusterInfraName string `json:"clusterInfraName,omitempty"`

	// APIServerURL is the cluster's API server URL (Infrastructure.status.apiServerURL).
	// +kubebuilder:validation:Optional
	APIServerURL string `json:"apiServerURL,omitempty"`

	// TargetMatchesCurrent is true when the requested target version matches the cluster's
	// currently running version. Set by the framework so UIs do not need to inspect check names.
	// +kubebuilder:validation:Optional
	TargetMatchesCurrent bool `json:"targetMatchesCurrent,omitempty"`

	// +kubebuilder:validation:Optional
	StartedAt *metav1.Time `json:"startedAt,omitempty"`
	// +kubebuilder:validation:Optional
	CompletedAt *metav1.Time `json:"completedAt,omitempty"`

	// OverallResult is the top-level verdict once all checks are complete.
	// +kubebuilder:validation:Optional
	OverallResult CheckResult `json:"overallResult,omitempty"`

	// +kubebuilder:validation:Optional
	ChecksPassed int `json:"checksPassed,omitempty"`
	// +kubebuilder:validation:Optional
	ChecksWarned int `json:"checksWarned,omitempty"`
	// +kubebuilder:validation:Optional
	ChecksFailed int `json:"checksFailed,omitempty"`
	// +kubebuilder:validation:Optional
	ChecksErrored int `json:"checksErrored,omitempty"`
	// +kubebuilder:validation:Optional
	ChecksSkipped int `json:"checksSkipped,omitempty"`

	// Conditions exposes the run state as standard Kubernetes conditions.
	// +kubebuilder:validation:Optional
	// +listType=map
	// +listMapKey=type
	Conditions []metav1.Condition `json:"conditions,omitempty"`

	// +kubebuilder:validation:Optional
	Checks []DiagsCheckResult `json:"checks,omitempty"`
}

// +kubebuilder:object:root=true
// +kubebuilder:subresource:status
// +kubebuilder:resource:path=upgradediagschecks,scope=Namespaced,shortName=udc
// +kubebuilder:printcolumn:name="version",type="string",JSONPath=".spec.desired.version"
// +kubebuilder:printcolumn:name="channel",type="string",JSONPath=".spec.desired.channel"
// +kubebuilder:printcolumn:name="type",type="string",JSONPath=".spec.type"
// +kubebuilder:printcolumn:name="status",type="string",JSONPath=".status.overallResult",description="Overall check result"
// +kubebuilder:printcolumn:name="passed",type="integer",JSONPath=".status.checksPassed"
// +kubebuilder:printcolumn:name="warned",type="integer",JSONPath=".status.checksWarned"
// +kubebuilder:printcolumn:name="failed",type="integer",JSONPath=".status.checksFailed"
// +kubebuilder:printcolumn:name="completed",type="string",JSONPath=".status.completedAt"

// UpgradeDiagsCheck is the Schema for on-demand cluster upgrade diagnostics checks.
// Creating one runs pre-upgrade health checks without scheduling or starting an upgrade.
type UpgradeDiagsCheck struct {
	metav1.TypeMeta   `json:",inline"`
	metav1.ObjectMeta `json:"metadata,omitempty"`

	Spec   UpgradeDiagsCheckSpec   `json:"spec,omitempty"`
	Status UpgradeDiagsCheckStatus `json:"status,omitempty"`
}

// +kubebuilder:object:root=true

// UpgradeDiagsCheckList contains a list of UpgradeDiagsCheck.
type UpgradeDiagsCheckList struct {
	metav1.TypeMeta `json:",inline"`
	metav1.ListMeta `json:"metadata,omitempty"`
	Items           []UpgradeDiagsCheck `json:"items"`
}

func init() {
	SchemeBuilder.Register(&UpgradeDiagsCheck{}, &UpgradeDiagsCheckList{})
}
