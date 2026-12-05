// Package upgradediags — finding_builders.go
//
// Builder chain reference:
//
//	NewFinding("message text")          // required: human-readable description
//	  .WithSeverity(FindingSeverity*)   // optional: critical|high|medium|low  — drives colour badge in UI
//	  .WithIsBlocking()                 // optional: marks THIS finding as a hard blocker (rare)
//	  .WithOwner(CheckOwner*)           // optional: customer|service-team — auto-sets ownerLabel
//	  .WithAction("fix step")           // optional: per-finding remediation shown as "⚑ …" in UI
//	  .WithPDB(namespace, name)         // optional: shorthand for AddResource("PodDisruptionBudget",…)
//	  .WithNode(name)                   // optional: shorthand for AddResource("Node",…)
//	  .WithPod(namespace, name)         // optional: shorthand for AddResource("Pod",…)
//	  .AddResource(kind, ns, name)      // optional: any k8s resource — renders as chip in UI
//	  .AddResourceWithAPIVersion(…)     // optional: same but with explicit apiVersion
//	  .WithDocumentation(url)           // optional: SOP/docs URL (not yet rendered by UI)
//	  .WithMetadata(key, value)         // optional: arbitrary key-value — available in raw JSON
//	  .Build()                          // returns upgradev1alpha1.StructuredFinding
//
// Use Infos([]string{...}) from check_helpers.go for purely informational rows where
// only Message is needed. Use this builder for anything that needs severity, owner,
// resources, or per-finding action text — those fields are silently dropped by Infos.

package upgradediags

import upgradev1alpha1 "github.com/openshift/managed-upgrade-operator/api/v1alpha1"

// FindingBuilder provides a fluent API for creating structured findings.
// See the package-level comment above for the full chain reference.
type FindingBuilder struct {
	finding upgradev1alpha1.StructuredFinding
}

// NewFinding creates a finding builder with a required message.
func NewFinding(message string) *FindingBuilder {
	return &FindingBuilder{
		finding: upgradev1alpha1.StructuredFinding{
			Message: message,
		},
	}
}

// WithSeverity sets the finding severity.
func (b *FindingBuilder) WithSeverity(severity upgradev1alpha1.FindingSeverity) *FindingBuilder {
	b.finding.Severity = severity
	return b
}

// WithIsBlocking marks this finding as a hard upgrade blocker.
func (b *FindingBuilder) WithIsBlocking() *FindingBuilder {
	b.finding.IsBlocking = true
	return b
}

// WithOwner sets who is responsible and auto-populates the user-facing ownerLabel.
func (b *FindingBuilder) WithOwner(owner upgradev1alpha1.CheckOwner) *FindingBuilder {
	b.finding.Owner = owner
	b.finding.OwnerLabel = ownerLabel(owner)
	return b
}

// WithAction sets the specific remediation step for this finding.
func (b *FindingBuilder) WithAction(action string) *FindingBuilder {
	b.finding.Action = action
	return b
}

// AddResource appends a related Kubernetes resource to this finding.
func (b *FindingBuilder) AddResource(kind, namespace, name string) *FindingBuilder {
	b.finding.Resources = append(b.finding.Resources, upgradev1alpha1.ResourceReference{
		Kind:      kind,
		Namespace: namespace,
		Name:      name,
	})
	return b
}

// AddResourceWithAPIVersion appends a related resource with an explicit API version.
func (b *FindingBuilder) AddResourceWithAPIVersion(kind, namespace, name, apiVersion string) *FindingBuilder {
	b.finding.Resources = append(b.finding.Resources, upgradev1alpha1.ResourceReference{
		Kind:       kind,
		Namespace:  namespace,
		Name:       name,
		APIVersion: apiVersion,
	})
	return b
}

// WithPDB is a convenience method for PodDisruptionBudget resources.
func (b *FindingBuilder) WithPDB(namespace, name string) *FindingBuilder {
	return b.AddResourceWithAPIVersion("PodDisruptionBudget", namespace, name, "policy/v1")
}

// WithNode is a convenience method for Node resources.
func (b *FindingBuilder) WithNode(name string) *FindingBuilder {
	return b.AddResource("Node", "", name)
}

// WithPod is a convenience method for Pod resources.
func (b *FindingBuilder) WithPod(namespace, name string) *FindingBuilder {
	return b.AddResource("Pod", namespace, name)
}

// WithDocumentation adds a documentation or SOP URL.
func (b *FindingBuilder) WithDocumentation(url string) *FindingBuilder {
	b.finding.DocumentationURL = url
	return b
}

// WithMetadata adds a metadata key-value pair for additional context.
func (b *FindingBuilder) WithMetadata(key, value string) *FindingBuilder {
	if b.finding.Metadata == nil {
		b.finding.Metadata = make(map[string]string)
	}
	b.finding.Metadata[key] = value
	return b
}

// Build returns the constructed StructuredFinding.
func (b *FindingBuilder) Build() upgradev1alpha1.StructuredFinding {
	return b.finding
}
